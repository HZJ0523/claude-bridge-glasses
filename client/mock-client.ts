// 测试用的中继客户端：底层是 ws 的 WebSocket（测试可以直接拿 ws 发二进制帧、监听 message），
// 收到的每一帧解析后按顺序存进 frames；断开时 closed 得到关闭码，没有关闭帧就是 1006。
// 前面是连接和收帧的部分；后面是脚本化的场景（Task 14：runScenario、parseMockArgs、命令行入口）。

import { randomBytes } from "node:crypto";
import { rm, stat } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import { WebSocket, type RawData } from "ws";
import type { ClientFrame, RelayFrame, Snapshot } from "../src/protocol.ts";
import { parseAgents, type AgentsRow } from "../src/claude/agents.ts";
import { waitStopped, type BgDeps } from "../src/claude/bg-session.ts";
import { resolveClaudeExe, runnerFor, sanitizeChildEnv, type Runner, type RunResult } from "../src/claude/cli.ts";

const WAIT_MS = 2000;
const CLOSE_NORMAL = 1000;

export interface RawSocket {
  send(text: string): void; // 原样发一帧文字
  sendHello(token: string): Promise<void>; // 发 hello 并等到 welcome
  ws: WebSocket; // ws 的 WebSocket 实例，测试里用来发二进制帧、直接监听 message
  readonly closed: Promise<number>; // 关闭码
}

export interface RelayClient {
  readonly frames: RelayFrame[]; // 收到的每一帧，按顺序
  send(frame: ClientFrame): void;
  waitFor(pred: (frame: RelayFrame) => boolean, what: string, timeoutMs?: number): Promise<RelayFrame>; // 等不到就拒绝，错误信息含 what
  close(): Promise<void>;
  readonly closed: Promise<number>; // 关闭码
}

// 连上之后的三样东西：ws、收到的帧、关闭码的承诺。RawSocket 和 RelayClient 都从这里来。
interface Link {
  readonly ws: WebSocket;
  readonly frames: RelayFrame[];
  readonly closed: Promise<number>;
  waitFor(pred: (frame: RelayFrame) => boolean, what: string, timeoutMs?: number): Promise<RelayFrame>;
}

export async function openSocket(url: string): Promise<RawSocket> {
  const link = await dial(url);
  return {
    ws: link.ws,
    closed: link.closed,
    send: (text) => {
      link.ws.send(text);
    },
    sendHello: (token) => sendHello(link, token),
  };
}

// 连上并发 hello，等到 welcome；被断开就拒绝，错误信息含关闭码。
export async function connect(url: string, token: string): Promise<RelayClient> {
  const link = await dial(url);
  try {
    await sendHello(link, token);
  } catch (err) {
    link.ws.terminate(); // 没等到 welcome 的连接不能留着拖住测试进程
    throw err;
  }
  return {
    frames: link.frames,
    closed: link.closed,
    send: (frame) => {
      link.ws.send(JSON.stringify(frame));
    },
    waitFor: link.waitFor,
    close: async () => {
      link.ws.close(CLOSE_NORMAL);
      await link.closed;
    },
  };
}

async function dial(url: string): Promise<Link> {
  const ws = new WebSocket(url);
  const frames: RelayFrame[] = [];
  const closed = new Promise<number>((resolve) => {
    ws.on("close", (code) => resolve(code));
  });
  // 出错之后连接总会关，由 closed 报告关闭码；error 不让它冒出来
  ws.on("error", () => {});
  ws.on("message", (data: RawData, isBinary: boolean) => {
    if (isBinary) return;
    frames.push(JSON.parse(data.toString()) as RelayFrame); // 解析不了的帧直接抛出来，让测试失败
  });
  function waitFor(pred: (frame: RelayFrame) => boolean, what: string, timeoutMs: number = WAIT_MS): Promise<RelayFrame> {
    const ready = frames.find(pred);
    if (ready !== undefined) return Promise.resolve(ready);
    return new Promise<RelayFrame>((resolve, reject) => {
      const finish = (settle: () => void): void => {
        clearTimeout(timer);
        ws.off("message", onMessage);
        settle();
      };
      const onMessage = (): void => {
        const frame = frames.find(pred);
        if (frame !== undefined) finish(() => resolve(frame));
      };
      const timer = setTimeout(() => finish(() => reject(new Error(`等待 ${what} 超过了 ${timeoutMs} 毫秒`))), timeoutMs);
      void closed.then((code) => finish(() => reject(new Error(`被断开，关闭码 ${code}`))));
      ws.on("message", onMessage);
    });
  }
  await new Promise<void>((resolve, reject) => {
    const onError = (err: Error): void => reject(new Error(`连不上 ${url}：${err.message}`));
    ws.once("open", () => {
      ws.off("error", onError);
      resolve();
    });
    ws.once("error", onError);
  });
  return { ws, frames, closed, waitFor };
}

async function sendHello(link: Link, token: string): Promise<void> {
  const hello: ClientFrame = { v: 1, type: "hello", token, client: "mock" };
  link.ws.send(JSON.stringify(hello));
  await link.waitFor((f) => f.type === "welcome", "welcome");
}

// ---------- 脚本化的场景（设计 6.10）----------

export interface MockArgs {
  url: string; token: string; scenario: string; // scenario：1–7、all、watch
  cwd?: string; session?: string; // 场景 3、4、5 需要
  run?: Runner; // 场景 4、5 需要；命令行方式由 --claude 和 --cwd 生成
  claudePath?: string;
  timeoutMs?: number; // 默认 120000
  now?: () => number; // 测试用：交给 waitStopped 的时钟
  sleep?: (ms: number) => Promise<void>; // 测试用：交给 waitStopped 的等待
}

const DEFAULT_TIMEOUT_MS = 120000;
const ACTIVITY_GRACE_MS = 6000; // 场景 4 等第一条活动行最多这么久，过了就照常打断
const RECONNECT_MS = 1000; // 场景 7 断开之后每隔这么久重连一次
const ALL = ["1", "2", "3", "4", "5", "6"];
const SCENARIO_NAMES = [...ALL, "7", "all", "watch"];

// 指令原文
const READY_PROMPT = "只回复两个字：就绪。不要调用任何工具。";
const COUNT_300_PROMPT = "从 1 数到 300，每个数字单独一行，只输出数字。";
const CONTINUE_PROMPT = "只回复两个字：继续。不要调用任何工具。";
const COUNT_400_PROMPT = "从 1 数到 400，每个数字单独一行，只输出数字。";
const BUSY_PROBE_PROMPT = "只回复两个字：在吗。不要调用任何工具。"; // 场景 5 里应该被 busy 拒绝的那一条
const RESTART_HINT = "现在停掉中继再启动，选择器里直接回车；这里等着重新连上";

// 一次 runScenario 调用里跨场景共享的东西
interface Run {
  readonly args: MockArgs;
  readonly timeoutMs: number;
  readonly log: (line: string) => void;
  lastReplyText: string | undefined; // 这次运行里收到的最后一条 reply 的 text，场景 6 拿它比
}

// 一个场景的一次尝试：场景放弃之后，交给 waitStopped 的 run 一律拒绝
interface Attempt {
  givenUp: boolean;
}

// 发出的一条指令。mark 是发出之前收到的帧数，之后只认这个位置以后的帧
interface Sent {
  readonly id: string;
  readonly mark: number;
}

type Outcome = { kind: "ok" } | { kind: "skipped"; reason: string } | { kind: "failed"; reason: string };

// 跑一个场景（1 到 7）、依次跑 1 到 6（all），或者只打印收到的帧（watch）。返回小结，每个场景一行：
// 「场景 <n>：ok」「场景 <n>：跳过（原因）」「场景 <n>：失败（差异）」。单独跑的场景失败时以它那一行拒绝；
// all 里一个场景失败不中断，跑完之后只要有一条失败就以整个小结拒绝。
export async function runScenario(args: MockArgs, log: (line: string) => void = () => {}): Promise<string> {
  const ctx: Run = { args, timeoutMs: args.timeoutMs ?? DEFAULT_TIMEOUT_MS, log, lastReplyText: undefined };
  if (args.scenario === "watch") return watch(ctx);
  if (!SCENARIO_NAMES.includes(args.scenario)) throw new Error(`不认识的场景：${args.scenario}，只能是 1 到 7、all、watch`);
  const lines: string[] = [];
  let failed = false;
  for (const n of args.scenario === "all" ? ALL : [args.scenario]) {
    const outcome = await runOne(ctx, n);
    if (outcome.kind === "ok") {
      lines.push(`场景 ${n}：ok`);
    } else {
      if (outcome.kind === "failed") failed = true;
      lines.push(`场景 ${n}：${outcome.kind === "skipped" ? "跳过" : "失败"}（${outcome.reason}）`);
    }
  }
  const summary = lines.join("\n");
  if (failed) throw new Error(summary);
  return summary;
}

// 每个场景除了连接还要的东西；缺了就跳过
const NEEDS: Partial<Record<string, readonly (keyof MockArgs)[]>> = { "3": ["cwd"], "4": ["run", "session", "cwd"], "5": ["run", "session", "cwd"] };

const SCENARIO_FNS: Record<string, (ctx: Run, attempt: Attempt) => Promise<void>> = {
  "1": scenario1, "2": scenario2, "3": scenario3, "4": scenario4, "5": scenario5, "6": scenario6, "7": scenario7,
};

async function runOne(ctx: Run, n: string): Promise<Outcome> {
  const missing = (NEEDS[n] ?? []).filter((key) => ctx.args[key] === undefined);
  if (missing.length > 0) return { kind: "skipped", reason: `缺 ${missing.join("、")}` };
  const attempt: Attempt = { givenUp: false };
  try {
    await SCENARIO_FNS[n](ctx, attempt);
    return { kind: "ok" };
  } catch (err) {
    attempt.givenUp = true; // 场景放弃了：后台还没做完的事（waitStopped 的查列表）到此为止
    return { kind: "failed", reason: messageOf(err) };
  }
}

// 1：连接、hello。welcome 里 session.id 是 8 个字符，state.phase 是三个值之一。
//    对话还没建时（中继以「新对话」启动，第一条指令到达之前）session.id 是空字符串、phase 是 idle：这也算通过，客户端要能把「还没有对话」和真对话分开
async function scenario1(ctx: Run): Promise<void> {
  await withClient(ctx, async (client) => {
    const { session, state } = welcome(client);
    if (typeof session?.id !== "string" || (session.id.length !== 8 && session.id !== "")) throw new Error(`welcome.session.id 不是 8 个字符：${JSON.stringify(session?.id)}`);
    if (session.id === "" && state.phase !== "idle") throw new Error(`还没有对话，phase 却是 ${JSON.stringify(state.phase)}，等的是 idle`);
    if (state.phase !== "idle" && state.phase !== "working" && state.phase !== "waiting") throw new Error(`state.phase 不认识：${JSON.stringify(state.phase)}`);
  });
}

// 2：只读的一条指令：state（working、origin 是 glasses、turn.prompt 就是发出的文字），然后 turn_end（ok）和 reply（origin 是 glasses）
async function scenario2(ctx: Run): Promise<void> {
  await withClient(ctx, async (client) => {
    const sent = sendPrompt(client, READY_PROMPT);
    const state = await awaitAccepted(ctx, client, sent);
    if (state.turn?.origin !== "glasses" || state.turn.prompt !== READY_PROMPT) throw new Error(`state 的 turn 是 ${JSON.stringify(state.turn)}，等的是 glasses 发出的那条指令`);
    await awaitTurnEnd(ctx, client, sent.mark, "ok");
    const reply = replySince(client, sent.mark);
    if (reply === undefined) throw new Error("turn_end 之后没有 reply");
    if (reply.origin !== "glasses") throw new Error(`reply 的 origin 是 ${reply.origin}，等的是 glasses`);
  });
}

// 3：要在 cwd 里建文件的一条指令：turn_end（ok）之后那个文件在，看完就删；最后才查这一轮里至少一条 activity。
//    文件先删再查，后面哪一项失败都不会把它留在使用者的目录里
async function scenario3(ctx: Run): Promise<void> {
  const name = `cb-mock-${randomBytes(3).toString("hex")}.txt`;
  const file = path.join(ctx.args.cwd!, name);
  await withClient(ctx, async (client) => {
    const sent = sendPrompt(client, `在当前目录创建文件 ${name}，内容写 ok，只回复 done。`);
    await awaitAccepted(ctx, client, sent);
    await awaitTurnEnd(ctx, client, sent.mark, "ok");
    if (!(await exists(file))) throw new Error(`turn_end 之后 ${file} 不存在`);
    await rm(file, { force: true });
    if (firstOf(client, sent.mark, "activity") === undefined) throw new Error("这一轮没有收到 activity");
  });
}

// 4：长任务，收到第一条 activity（或过了 6 秒）就经中继打断：turn_end（interrupted）；对话不在运行列表里（它自己只读一次列表，不停也不唤醒）；
//    再发一条短的：turn_end（ok），reply 含「继续」且不含「1 2 3」
async function scenario4(ctx: Run): Promise<void> {
  const run = ctx.args.run!;
  const session = ctx.args.session!;
  const cwd = ctx.args.cwd!;
  await withClient(ctx, async (client) => {
    const sent = sendPrompt(client, COUNT_300_PROMPT);
    await awaitAccepted(ctx, client, sent);
    await waitSoft(ctx, client, sent.mark, "activity", Math.min(ACTIVITY_GRACE_MS, ctx.timeoutMs));
    const mark = client.frames.length;
    client.send({ v: 1, type: "interrupt" });
    await awaitTurnEnd(ctx, client, mark, "interrupted");
    if ((await readList(run, cwd)).some((row) => row.sessionId === session)) throw new Error(`打断之后 ${session} 还在运行列表里`);
    const again = sendPrompt(client, CONTINUE_PROMPT);
    await awaitAccepted(ctx, client, again);
    await awaitTurnEnd(ctx, client, again.mark, "ok");
    const reply = replySince(client, again.mark);
    if (reply === undefined) throw new Error("turn_end 之后没有 reply");
    if (!reply.text.includes("继续") || reply.text.includes("1 2 3")) throw new Error(`reply 是 ${JSON.stringify(reply.text)}，要含「继续」且不含「1 2 3」`);
  });
}

// 5：冒充电脑上发一轮（只对 session 那条）：列表里有它就先 claude stop、等它从列表里消失，再 claude --bg --resume（不带任何选项）；
//    中继认领这一轮后收到 state（working、terminal）和至少一条 activity；这时发 prompt 要收到 error（busy），发 interrupt 要收到 turn_end（interrupted）
async function scenario5(ctx: Run, attempt: Attempt): Promise<void> {
  const run = ctx.args.run!;
  const session = ctx.args.session!;
  const cwd = ctx.args.cwd!;
  await withClient(ctx, async (client) => {
    const mark = client.frames.length; // state、activity 都在唤醒之后才来
    const row = (await readList(run, cwd)).find((r) => r.sessionId === session && r.kind === "background");
    if (row !== undefined) {
      if (!row.id) throw new Error(`运行列表里有 ${session}，但行上没有短 id，不能 stop`);
      mustSucceed(await run(["stop", row.id], cwd), "claude stop");
      const { now, sleep: pause } = ctx.args;
      const deps: BgDeps = { run: guarded(attempt, run), cwd, home: "", ...(now === undefined ? {} : { now }), ...(pause === undefined ? {} : { sleep: pause }) };
      // waitStopped 到自己 10 秒的上限时返回 false（不抛）：那就是没停下来，场景失败，不唤醒
      const stopped = await bounded(attempt, waitStopped(deps, session), ctx.timeoutMs, "对话停下来");
      if (!stopped) throw new Error(`claude stop 之后对话 ${session} 没有在 10 秒内停下来，不唤醒`);
    }
    mustSucceed(await run(["--bg", "--resume", session, COUNT_400_PROMPT], cwd), "claude --bg --resume");
    const woken = await wait(ctx, client, mark, "state", (f) => f.state.phase === "working" && f.state.turn?.origin === "terminal", "state（working，terminal）");
    await wait(ctx, client, client.frames.indexOf(woken) + 1, "activity", () => true, "activity"); // 活动行从这一帧 state 之后数，唤醒之前的不算
    const probe = sendPrompt(client, BUSY_PROBE_PROMPT);
    const error = await wait(ctx, client, probe.mark, "error", (f) => f.refId === probe.id, "error（busy）");
    if (error.code !== "busy") throw new Error(`error 的 code 是 ${error.code}，等的是 busy`);
    const before = client.frames.length;
    client.send({ v: 1, type: "interrupt" });
    await awaitTurnEnd(ctx, client, before, "interrupted");
  });
}

// 6：断开再连一次。新的 welcome.state.lastReply.text 等于这次运行里最后一条 reply 的 text（单独跑时还没收到过 reply，拿第一次连接的
//    welcome.state.lastReply.text 比，两边都没有也算相符）；phase 是 idle
async function scenario6(ctx: Run): Promise<void> {
  await withClient(ctx, async (client) => {
    if (ctx.lastReplyText === undefined) ctx.lastReplyText = welcome(client).state.lastReply?.text;
  });
  await withClient(ctx, async (client) => {
    const { state } = welcome(client);
    if (state.phase !== "idle") throw new Error(`重连后 phase 是 ${state.phase}，等的是 idle`);
    if (state.lastReply?.text !== ctx.lastReplyText) throw new Error(`重连后 lastReply.text 是 ${JSON.stringify(state.lastReply?.text)}，等的是 ${JSON.stringify(ctx.lastReplyText)}`);
  });
}

// 7：先连着记下 session.id，提示使用者停掉中继再启动；断开之后每秒重连一次，新的 welcome 里 session.id 要和重启前一样、phase 是 idle。
//    这一段不受 timeoutMs 约束，Ctrl+C 结束
async function scenario7(ctx: Run): Promise<void> {
  const before = await withClient(ctx, async (client) => {
    const { session } = welcome(client);
    if (typeof session?.id !== "string") throw new Error("welcome 里没有 session.id");
    ctx.log(RESTART_HINT);
    await client.closed;
    return session.id;
  });
  const client = await reconnectUntilWelcome(ctx);
  try {
    const { session, state } = welcome(client);
    if (session?.id !== before) throw new Error(`重启后 welcome.session.id 是 ${JSON.stringify(session?.id)}，重启前是 ${before}`);
    if (state.phase !== "idle") throw new Error(`重启后 phase 是 ${state.phase}，等的是 idle`);
  } finally {
    await client.close();
  }
}

// 每秒重连一次，直到收到新的 welcome；连不上就记一行原因再试
async function reconnectUntilWelcome(ctx: Run): Promise<RelayClient> {
  for (;;) {
    try {
      return await connect(ctx.args.url, ctx.args.token);
    } catch (err) {
      ctx.log(`还没连上：${messageOf(err)}`);
      await sleep(RECONNECT_MS);
    }
  }
}

// watch：不断言。连上以后收到的每一帧（welcome 在内，中继发来的就是一行 JSON）原样交给 log，连接断开时返回带关闭码的小结
async function watch(ctx: Run): Promise<string> {
  const socket = await openSocket(ctx.args.url);
  try {
    socket.ws.on("message", (data: RawData, isBinary: boolean) => {
      if (!isBinary) ctx.log(data.toString());
    });
    await socket.sendHello(ctx.args.token);
    return `watch：连接断开，关闭码 ${await socket.closed}`;
  } finally {
    socket.ws.terminate();
  }
}

// 连上，做事，关掉：中途出错也关；关之前记下这条连接上收到的最后一条 reply（场景 6 拿它比）
async function withClient<T>(ctx: Run, body: (client: RelayClient) => Promise<T>): Promise<T> {
  const client = await connect(ctx.args.url, ctx.args.token);
  try {
    return await body(client);
  } finally {
    const last = client.frames.findLast((frame) => frame.type === "reply");
    if (last !== undefined) ctx.lastReplyText = last.text;
    await client.close();
  }
}

// 第一帧一定是 welcome（connect 等到它才返回）
function welcome(client: RelayClient): Extract<RelayFrame, { type: "welcome" }> {
  const first = client.frames.at(0);
  if (first?.type !== "welcome") throw new Error(`第一帧是 ${first?.type ?? "没有"}，不是 welcome`);
  return first;
}

// 发一条指令。id 每条都不同：中继按 id 去重，同一个 id 一分钟内再发会被悄悄吞掉
function sendPrompt(client: RelayClient, text: string): Sent {
  const sent: Sent = { id: `mock-${randomBytes(4).toString("hex")}`, mark: client.frames.length };
  client.send({ v: 1, type: "prompt", id: sent.id, text });
  return sent;
}

// 只看 mark 之后收到的帧：waitFor 从头找，之前收到的同一种帧不能算
function afterMark(client: RelayClient, mark: number, pred: (frame: RelayFrame) => boolean): (frame: RelayFrame) => boolean {
  return (frame) => client.frames.indexOf(frame) >= mark && pred(frame);
}

// mark 之后第一帧 type 为 type 的帧；没有就 undefined
function firstOf<T extends RelayFrame["type"]>(client: RelayClient, mark: number, type: T): Extract<RelayFrame, { type: T }> | undefined {
  // 谓词已经按 type 挑过了，这里的类型断言只是把结果告诉 TypeScript
  return client.frames.find(afterMark(client, mark, (f) => f.type === type)) as Extract<RelayFrame, { type: T }> | undefined;
}

// 等 mark 之后第一帧 type 为 type、且满足 cond 的帧，受 timeoutMs 约束；等不到的错误信息里写明等的是哪一帧
async function wait<T extends RelayFrame["type"]>(ctx: Run, client: RelayClient, mark: number, type: T, cond: (frame: Extract<RelayFrame, { type: T }>) => boolean, what: string): Promise<Extract<RelayFrame, { type: T }>> {
  // 谓词已经按 type 挑过了，两处类型断言只是把这一点告诉 TypeScript
  const pred = afterMark(client, mark, (f) => f.type === type && cond(f as Extract<RelayFrame, { type: T }>));
  return (await client.waitFor(pred, what, ctx.timeoutMs)) as Extract<RelayFrame, { type: T }>;
}

// 发出指令之后等中继把这一轮开起来（state：working）；这条指令被拒绝（带它 refId 的 error 帧）就按 error 的内容失败。返回那一帧的快照
async function awaitAccepted(ctx: Run, client: RelayClient, sent: Sent): Promise<Snapshot> {
  const pred = afterMark(client, sent.mark, (f) => (f.type === "error" && f.refId === sent.id) || (f.type === "state" && f.state.phase === "working"));
  const frame = await client.waitFor(pred, "state（working）", ctx.timeoutMs);
  if (frame.type === "error") throw new Error(`指令被拒绝：${frame.code}，${frame.message}`);
  if (frame.type !== "state") throw new Error(`等到的是 ${frame.type}，不是 state`); // 谓词只放行这两种，这句只是给 TypeScript 看
  return frame.state;
}

// 等这一轮的 turn_end，status 要和等的一样（中继先发 reply 再发 turn_end，所以它到了 reply 一定已经到了）
async function awaitTurnEnd(ctx: Run, client: RelayClient, mark: number, status: "ok" | "interrupted"): Promise<void> {
  const end = await wait(ctx, client, mark, "turn_end", () => true, "turn_end");
  if (end.status !== status) throw new Error(`turn_end 的 status 是 ${end.status}，等的是 ${status}${end.error === undefined ? "" : `：${end.error}`}`);
}

// 这一轮的 reply；没有就 undefined
function replySince(client: RelayClient, mark: number): Extract<RelayFrame, { type: "reply" }> | undefined {
  return firstOf(client, mark, "reply");
}

// 最多等 ms 毫秒的一帧（场景 4 的第一条 activity）：等到就返回；没等到返回 null，调用方照常往下走；被断开是失败，照常拒绝。
// waitFor 超时和被断开都是拒绝，靠下面先登记的那个 closed 处理区分：断开时它先于 waitFor 自己挂在 closed 上的处理把标记置上
async function waitSoft<T extends RelayFrame["type"]>(ctx: Run, client: RelayClient, mark: number, type: T, ms: number): Promise<Extract<RelayFrame, { type: T }> | null> {
  let disconnected = false;
  void client.closed.then(() => { disconnected = true; });
  try {
    return (await client.waitFor(afterMark(client, mark, (f) => f.type === type), type, ms)) as Extract<RelayFrame, { type: T }>;
  } catch (err) {
    if (disconnected) throw err;
    ctx.log(`${ms} 毫秒内没有收到 ${type}，照常往下走`);
    return null;
  }
}

// 一条 claude 命令必须正常结束
function mustSucceed(result: RunResult, label: string): void {
  if (result.timedOut) throw new Error(`${label} 超时没有返回`);
  if (result.code !== 0) throw new Error(`${label} 的退出码是 ${result.code}`);
}

// 场景自己读一次运行列表（只这一条命令，不重试）
async function readList(run: Runner, cwd: string): Promise<AgentsRow[]> {
  const result = await run(["agents", "--json"], cwd);
  mustSucceed(result, "claude agents --json");
  return parseAgents(result.stdout);
}

// 交给 waitStopped 的 run：场景一放弃就不再调真的 run（不在后台继续查列表），直接拒绝，让它的循环停下来
function guarded(attempt: Attempt, run: Runner): Runner {
  return (args, cwd) => (attempt.givenUp ? Promise.reject(new Error("场景已经放弃")) : run(args, cwd));
}

// 等一件自己没有 timeoutMs 上限的事（waitStopped 自己会等 10 秒）：过了 ms 就算场景放弃，以「等待<what>超时」拒绝。
// 它之后再出错也不会没人处理：race 已经在它身上挂了处理
function bounded<T>(attempt: Attempt, thing: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      attempt.givenUp = true;
      reject(new Error(`等待${what}超时（最多 ${ms} 毫秒）`));
    }, ms);
  });
  return Promise.race([thing, expired]).finally(() => clearTimeout(timer));
}

async function exists(file: string): Promise<boolean> {
  try {
    await stat(file);
    return true;
  } catch {
    return false;
  }
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

// ---------- 命令行 ----------

const MOCK_OPTIONS = {
  url: { type: "string" },
  token: { type: "string" },
  scenario: { type: "string" },
  cwd: { type: "string" },
  session: { type: "string" },
  claude: { type: "string" },
  timeout: { type: "string" },
} as const;

// 解析命令行参数：缺 --url、--token、--scenario 就抛错并写明缺的是哪一个；--scenario 只认 1 到 7、all、watch；
// 可选 --cwd、--session、--claude（claudePath）、--timeout（毫秒，正整数）。parseArgs 自己的消息不转发：它会回显参数值，可能是 token
export function parseMockArgs(argv: string[]): MockArgs {
  let values: Partial<Record<keyof typeof MOCK_OPTIONS, string>>;
  try {
    values = parseArgs({ args: argv, options: MOCK_OPTIONS }).values;
  } catch (err) {
    throw new Error(describeArgvError(argv, err));
  }
  const { url, token, scenario } = values;
  if (url === undefined) throw new Error("缺少 --url");
  if (token === undefined) throw new Error("缺少 --token");
  if (scenario === undefined) throw new Error("缺少 --scenario");
  if (!SCENARIO_NAMES.includes(scenario)) throw new Error(`--scenario 只能是 1 到 7、all、watch，收到的是 ${scenario}`);
  const args: MockArgs = { url, token, scenario };
  if (values.cwd !== undefined) args.cwd = values.cwd;
  if (values.session !== undefined) args.session = values.session;
  if (values.claude !== undefined) args.claudePath = values.claude;
  if (values.timeout !== undefined) {
    const ms = Number(values.timeout);
    if (!Number.isInteger(ms) || ms <= 0) throw new Error("--timeout 必须是正整数（毫秒）");
    args.timeoutMs = ms;
  }
  return args;
}

// 按 parseArgs 的错误码给消息（和 src/config.ts 一样的做法）
function describeArgvError(argv: string[], err: unknown): string {
  const code = err instanceof Error && "code" in err ? err.code : undefined;
  if (code === "ERR_PARSE_ARGS_UNKNOWN_OPTION") {
    const option = argv.find((arg) => arg.startsWith("-") && !Object.hasOwn(MOCK_OPTIONS, arg.replace(/^-+/, "").split("=")[0]))?.split("=")[0];
    return option === undefined ? "不认识的参数" : `不认识的参数 ${option}`;
  }
  if (code === "ERR_PARSE_ARGS_INVALID_OPTION_VALUE") return "命令行参数缺少值，或以 - 开头的值没有写成 --参数=值";
  if (code === "ERR_PARSE_ARGS_UNEXPECTED_POSITIONAL") return "不接受位置参数";
  return "命令行参数不合法";
}

// 命令行：node client/mock-client.ts --url ws://127.0.0.1:8787 --token <token> --scenario <名字> [--cwd <目录> --session <完整 id> --claude <路径>]
// 场景 4、5 的 run 由 --claude（默认 claude）生成；小结逐行打印；场景失败时打印原因，退出码 1；watch 把每一帧打印成一行，直到连接断开
if (import.meta.main) {
  try {
    const args = parseMockArgs(process.argv.slice(2));
    const run = runnerFor(resolveClaudeExe(args.claudePath ?? "claude"), sanitizeChildEnv(process.env));
    const summary = await runScenario({ ...args, run }, (line) => process.stdout.write(`${line}\n`));
    process.stdout.write(`${summary}\n`);
  } catch (err) {
    process.stderr.write(`${messageOf(err)}\n`);
    process.exitCode = 1;
  }
}
