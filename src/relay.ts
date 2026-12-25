// WebSocket 中继：眼镜端连上来，第一帧 hello 带 token 鉴权；之后把 Bridge 的事件广播给所有鉴权过的连接，
// 把客户端的 prompt、interrupt、ping 交给 Bridge。这里不碰 claude、不碰文件；审计只记来源地址、指令 id 和结果，
// 不记 token，也不记帧内容（畸形帧里可能带着 token）。

import { createServer, type Server } from "node:http";
import { WebSocket, WebSocketServer, type RawData } from "ws";
import { CLOSE_BAD_FRAME, CLOSE_UNAUTHORIZED, FRAME_MAX_BYTES, PROTOCOL_VERSION, FrameError, encodeFrame, parseClientFrame, type ClientFrame, type ErrorCode, type RelayFrame, type SessionInfo } from "./protocol.ts";
import { tokenMatches } from "./config.ts";
import type { AuditLog } from "./store.ts";
import { FATAL_NOTICE, type Bridge, type BridgeEvent } from "./bridge.ts";
import { SessionError } from "./claude/session.ts";

export const UNEXPECTED_FAILURE_MESSAGE = "这次操作没有完成，原因不明。请重试；反复出现时请到电脑前查看";

const RATE_LIMITED_MESSAGE = "指令发得太快，隔一秒再发";
const REPEATED_HELLO_MESSAGE = "已经打过招呼了，不用再发 hello";
const CLOSE_GOING_AWAY = 1001;

export interface RelayOptions {
  host: string;
  port: number;
  token: string;
  bridge: Bridge;
  audit: AuditLog;
  version: string;
  projectRoot: string;
  helloTimeoutMs?: number; // 默认 5000
  promptMinIntervalMs?: number; // 默认 1000
  closeTimeoutMs?: number; // 关连接时等对方回关闭帧的时间。默认 1000
  onClients?: (count: number) => void; // 客户端数变化时调用。main 用它开关状态轮询
  onFatal?: (error: string) => void; // bridge 报 fatal 时调用
  onError?: (message: string) => void; // bridge 的 prompt、interrupt 以 SessionError 以外的错误失败时调用（终端打印用）
  onAuditError?: (message: string) => void; // 一条审计写不进去（磁盘满了、目录被删了）时调用，带错误的消息（终端打印用）
}

// 一条连接。authed：hello 验过；lastPromptAt：最近一条通过了限速检查的 prompt 的时刻。
interface Connection {
  readonly ws: WebSocket;
  readonly address: string;
  authed: boolean;
  lastPromptAt?: number;
  helloTimer?: NodeJS.Timeout;
  closeTimer?: NodeJS.Timeout; // 以关闭码关掉之后等对方回关闭帧的时间
}

export class Relay {
  private readonly opts: RelayOptions;
  private readonly helloTimeoutMs: number;
  private readonly promptMinIntervalMs: number;
  private readonly closeTimeoutMs: number;
  private readonly http: Server;
  private readonly server: WebSocketServer;
  private readonly connections = new Set<Connection>();
  private readonly unsubscribe: () => void;
  private stopped = false; // fatal 之后、close() 之后不再向任何连接发帧
  private declare session: SessionInfo; // main 在 listen() 之前用 setSession 给；没有时不带

  constructor(opts: RelayOptions) {
    this.opts = opts;
    this.helloTimeoutMs = opts.helloTimeoutMs ?? 5000;
    this.promptMinIntervalMs = opts.promptMinIntervalMs ?? 1000;
    this.closeTimeoutMs = opts.closeTimeoutMs ?? 1000;
    // http 服务器自己建：只连上、没发升级请求的 TCP 连接 ws 看不见，退出时只能由它来断（closeAllConnections）。
    // 不是升级请求的 HTTP 请求照 ws 的做法回 426。
    this.http = createServer((req, res) => {
      res.writeHead(426, { Connection: "Upgrade", Upgrade: "websocket" });
      res.end();
    });
    this.server = new WebSocketServer({ server: this.http, maxPayload: FRAME_MAX_BYTES });
    this.server.on("connection", (ws, request) => this.onConnection(ws, request.socket.remoteAddress ?? ""));
    // ws 把 HTTP 服务器的 error 转发到 WebSocketServer 上；这里没有 error 监听的话，绑定失败（端口被占）会作为没人处理的事件抛出来，
    // 中继挂在 HTTP 服务器上的监听根本执行不到。所以常驻一个记 note，listen() 等的也是 WebSocketServer 上的事件。
    this.server.on("error", (err) => this.record("note", { text: `服务器出错：${err.message}` }));
    this.unsubscribe = opts.bridge.on((event) => this.onBridgeEvent(event));
  }

  // 绑定失败（端口被占）时拒绝，错误信息里带地址和端口；返回实际端口（传 0 时由系统分配）。
  async listen(): Promise<number> {
    const { host, port } = this.opts;
    await new Promise<void>((resolve, reject) => {
      const onListening = (): void => {
        this.server.off("error", onError);
        resolve();
      };
      const onError = (err: Error): void => {
        this.server.off("listening", onListening);
        reject(new Error(`无法监听 ${host}:${port}：${err.message}`));
      };
      this.server.once("listening", onListening);
      this.server.once("error", onError);
      this.http.listen({ host, port });
    });
    const address = this.server.address();
    return address !== null && typeof address === "object" ? address.port : port;
  }

  setSession(info: SessionInfo): void {
    this.session = info;
  }

  // 鉴权过的连接数
  get clientCount(): number {
    let count = 0;
    for (const conn of this.connections) {
      if (conn.authed) count += 1;
    }
    return count;
  }

  // 给每个还开着的连接发 1001 并关掉它们，关服务器，退订 bridge；连接和服务器都关完了才返回。再调一次没有副作用。
  async close(): Promise<void> {
    this.unsubscribe();
    this.stopped = true;
    this.server.close(); // 退掉升级处理，之后不再接受 WebSocket 连接（ws 不关我们传给它的 http 服务器）
    const pending = [...this.connections].map((conn) => new Promise<void>((resolve) => conn.ws.once("close", () => resolve())));
    for (const conn of this.connections) this.closeWith(conn, CLOSE_GOING_AWAY);
    const serverClosed = new Promise<void>((resolve) => this.http.close(() => resolve()));
    // http 服务器会等每一条 TCP 连接，包括没发升级请求的；过了 closeTimeoutMs 一律断掉
    const force = setTimeout(() => this.http.closeAllConnections(), this.closeTimeoutMs);
    await Promise.all([serverClosed, ...pending]);
    clearTimeout(force);
  }

  private onConnection(ws: WebSocket, address: string): void {
    const conn: Connection = { ws, address, authed: false };
    this.connections.add(conn);
    this.record("client", { event: "connect", address });
    ws.on("error", (err) => this.record("note", { text: `连接出错：${err.message}` }));
    ws.on("close", () => this.onClose(conn));
    if (this.stopped) {
      this.closeWith(conn, CLOSE_GOING_AWAY); // 中继停下之后（fatal、close()）新来的连接：立刻以 1001 关掉，不留着一条什么都收不到的连接
      return;
    }
    ws.on("message", (data, isBinary) => this.onMessage(conn, data, isBinary));
    conn.helloTimer = setTimeout(() => this.refuse(conn), this.helloTimeoutMs);
  }

  private onClose(conn: Connection): void {
    clearTimeout(conn.helloTimer);
    clearTimeout(conn.closeTimer);
    this.connections.delete(conn);
    this.record("client", { event: "disconnect", address: conn.address });
    if (conn.authed) this.opts.onClients?.(this.clientCount);
  }

  private onMessage(conn: Connection, data: RawData, isBinary: boolean): void {
    if (conn.ws.readyState !== WebSocket.OPEN) return; // 已经在关：后面的帧不处理
    if (isBinary) {
      if (conn.authed) this.closeWith(conn, CLOSE_BAD_FRAME);
      else this.refuse(conn);
      return;
    }
    let frame: ClientFrame;
    try {
      frame = parseClientFrame(data.toString());
    } catch (err) {
      if (!conn.authed) {
        this.refuse(conn); // 鉴权通过之前：解析不了的帧一律按鉴权失败处理
      } else if (err instanceof FrameError && err.kind === "unknown_type") {
        this.replyError(conn, "bad_request", err.message);
      } else {
        this.closeWith(conn, CLOSE_BAD_FRAME);
      }
      return;
    }
    if (!conn.authed) {
      this.authenticate(conn, frame);
      return;
    }
    switch (frame.type) {
      case "hello":
        this.replyError(conn, "bad_request", REPEATED_HELLO_MESSAGE);
        break;
      case "prompt":
        void this.onPrompt(conn, frame.id, frame.text);
        break;
      case "interrupt":
        void this.onInterrupt(conn);
        break;
      case "ping":
        this.send(conn, { v: PROTOCOL_VERSION, type: "pong", nonce: frame.nonce });
        break;
    }
  }

  // 第一帧必须是 hello 且 token 正确；不是这样就不解释原因，直接按鉴权失败关掉。
  private authenticate(conn: Connection, frame: ClientFrame): void {
    if (frame.type !== "hello" || !tokenMatches(this.opts.token, frame.token)) {
      this.refuse(conn);
      return;
    }
    clearTimeout(conn.helloTimer);
    conn.helloTimer = undefined;
    conn.authed = true;
    const welcome: RelayFrame = {
      v: PROTOCOL_VERSION,
      type: "welcome",
      state: this.opts.bridge.state,
      session: this.session,
      server: { version: this.opts.version, cwd: this.opts.projectRoot },
    };
    this.send(conn, welcome);
    this.opts.onClients?.(this.clientCount);
  }

  // 鉴权失败：只记来源地址和时间，以 CLOSE_UNAUTHORIZED 关闭。
  private refuse(conn: Connection): void {
    this.record("client", { event: "auth_fail", address: conn.address });
    this.closeWith(conn, CLOSE_UNAUTHORIZED);
  }

  // 以 code 关闭这条连接；hello 计时器一并清掉（对方不回关闭帧时 close 事件要等 30 秒，不能让计时器再记一条 auth_fail）。
  // ws 自己要等 30 秒才放弃不回关闭帧的对方；Ctrl+C 等不了这么久（眼镜没电或者出了范围时对方就不会回），过了 closeTimeoutMs 直接 terminate。
  // 已经在关的连接不重复关，也不重复起计时器。
  private closeWith(conn: Connection, code: number): void {
    clearTimeout(conn.helloTimer);
    conn.helloTimer = undefined;
    if (conn.closeTimer !== undefined) return;
    conn.ws.close(code);
    conn.closeTimer = setTimeout(() => conn.ws.terminate(), this.closeTimeoutMs);
  }

  private async onPrompt(conn: Connection, id: string, text: string): Promise<void> {
    const now = Date.now();
    if (conn.lastPromptAt !== undefined && now - conn.lastPromptAt < this.promptMinIntervalMs) {
      this.replyError(conn, "rate_limited", RATE_LIMITED_MESSAGE, id); // 被限速的不记审计，也不更新时刻
      return;
    }
    conn.lastPromptAt = now;
    const result = await this.dispatch(conn, "prompt", id, () => this.opts.bridge.prompt(id, text));
    this.record("prompt", { id, result });
  }

  private async onInterrupt(conn: Connection): Promise<void> {
    const result = await this.dispatch(conn, "interrupt", undefined, () => this.opts.bridge.interrupt());
    this.record("interrupt", { by: "client", result });
  }

  // 调 bridge 的 prompt / interrupt。SessionError 变成 error 帧（code、message，prompt 的带 refId）；
  // 别的错误不能变成没人处理的拒绝：回 session_unavailable，原因进审计和终端，这条连接和别的连接照常处理。
  private async dispatch(conn: Connection, kind: "prompt" | "interrupt", refId: string | undefined, run: () => Promise<void>): Promise<string> {
    try {
      await run();
      return "ok";
    } catch (err) {
      if (err instanceof SessionError) {
        this.replyError(conn, err.code, err.message, refId);
        return err.code;
      }
      const message = err instanceof Error ? err.message : String(err);
      this.replyError(conn, "session_unavailable", UNEXPECTED_FAILURE_MESSAGE, refId);
      this.opts.onError?.(message); // 先给终端，再写审计：审计写不进去（磁盘满了）时终端上也还能看到原因
      this.record("note", { text: `${kind} 以 SessionError 以外的错误失败：${message}` });
      return "session_unavailable";
    }
  }

  private replyError(conn: Connection, code: ErrorCode, message: string, refId?: string): void {
    const frame: RelayFrame = { v: PROTOCOL_VERSION, type: "error", code, message, ...(refId === undefined ? {} : { refId }) };
    this.send(conn, frame);
  }

  // 写一条审计。写不进去（磁盘满了、目录被删了）不能让处理器抛出没人接的异常：接住，错误的消息交给 onAuditError，处理器照常往下做
  private record(kind: string, data: Record<string, unknown>): void {
    try {
      this.opts.audit.append(kind, data);
    } catch (err) {
      this.opts.onAuditError?.(err instanceof Error ? err.message : String(err));
    }
  }

  // 给一条连接发帧。中继停下之后不再发；连接不在 OPEN 状态（正在关闭）也跳过。
  private send(conn: Connection, frame: RelayFrame): void {
    if (this.stopped || conn.ws.readyState !== WebSocket.OPEN) return;
    conn.ws.send(encodeFrame(frame));
  }

  // 只向鉴权过、还在 OPEN 状态的连接发。
  private broadcast(frame: RelayFrame): void {
    for (const conn of this.connections) {
      if (conn.authed) this.send(conn, frame);
    }
  }

  private onBridgeEvent(event: BridgeEvent): void {
    switch (event.type) {
      case "snapshot":
        this.broadcast({ v: PROTOCOL_VERSION, type: "state", state: event.state });
        break;
      case "activity":
        this.broadcast({ v: PROTOCOL_VERSION, type: "activity", ...event.activity });
        break;
      case "reply":
        // 帧只带协议定义的字段（设计 6.7）：事件上的 fullText 只进审计，不发给客户端
        this.broadcast({ v: PROTOCOL_VERSION, type: "reply", turn: event.turn, origin: event.origin, text: event.text, truncated: event.truncated });
        break;
      case "turn_end":
        this.broadcast({ ...event, v: PROTOCOL_VERSION });
        break;
      case "fatal":
        this.onFatal(event.error);
        break;
      // session、turn_start 是给中继自己的终端的，不发给客户端
    }
  }

  // 先广播一帧 state（提示是 FATAL_NOTICE），再把所有连接以 1001 关闭，最后调一次 onFatal；之后不再发帧。
  private onFatal(error: string): void {
    if (this.stopped) return;
    this.broadcast({ v: PROTOCOL_VERSION, type: "state", state: { ...this.opts.bridge.state, notice: FATAL_NOTICE } });
    this.stopped = true;
    for (const conn of this.connections) this.closeWith(conn, CLOSE_GOING_AWAY);
    this.opts.onFatal?.(error);
  }
}
