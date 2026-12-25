// 中继核心：消费 ClaudeSession 的事件，维护给眼镜看的快照（轮次、进行中的那一轮、最近回复、活动行、待回答的问题、提示），
// 把会话事件、眼镜的指令和打断翻译成 BridgeEvent 发给订阅方（中继自己的终端、WebSocket 中继）。
// 这里不跑命令、不碰文件、不读网络；唯一的计时器是活动行的限速窗口。

import { clampText, REPLY_MAX_CHARS, type Activity, type ActivityKind, type ActivitySource, type Phase, type Snapshot, type TurnOrigin } from "./protocol.ts";
import { BUSY_MESSAGE, SessionError, type ClaudeEvent, type ClaudeSession } from "./claude/session.ts";

export const FATAL_NOTICE = "中继暂时无法驱动 Claude Code，请到电脑前查看";
export const INTERRUPTED_NOTICE = "已打断。下一条指令会继续这个对话";
export const RESUMED_NOTICE = "中继重启过，上一次任务可能已中断";
export const EXITING_MESSAGE = "中继正在退出，这条指令没有发出"; // 退出开始之后、fatal 之后收到 prompt 时的错误文字

export interface BridgeOptions {
  activityWindowMs?: number; // 默认 2000
  dedupMs?: number; // 默认 60000
  // 启动时快照里 lastReply 的来源（设计 6.9）；main 用 Task 6 的 readLastReply 取
  initialLastReply?: { text: string; origin: TurnOrigin };
}

export type BridgeEvent =
  | { type: "session"; sessionId: string; shortId: string; savedOptions: string[] }
  | { type: "turn_start"; turn: number; origin: TurnOrigin; prompt: string } // 中继自己的终端用它打印这一轮是谁发起的
  | { type: "snapshot"; state: Snapshot }
  | { type: "activity"; activity: Activity }
  | { type: "reply"; turn: number; origin: TurnOrigin; text: string; truncated: boolean; fullText: string } // text 是发给眼镜的（超过 REPLY_MAX_CHARS 截断，设计 6.7）；fullText 是没截断的全文，只进审计，不发给客户端
  | { type: "turn_end"; turn: number; origin: TurnOrigin; status: "ok" | "interrupted" | "error"; error?: string }
  | { type: "fatal"; error: string };

type TurnStatus = "ok" | "interrupted" | "error";

// 开着的那一轮。unreported：这一轮是 Bridge 为某条指令自己开的，会话还没用 turn_start 报过它。
interface OpenTurn {
  n: number;
  origin: TurnOrigin;
  prompt: string;
  startedAt: number;
  unreported: boolean;
}

export class Bridge {
  private readonly session: ClaudeSession;
  private readonly activityWindowMs: number;
  private readonly dedupMs: number;
  private readonly handlers: ((event: BridgeEvent) => void)[] = [];
  private readonly seenIds = new Map<string, number>(); // prompt 的 id → session.send 成功的时刻
  private phase: Phase = "idle";
  private turnCount = 0; // 中继启动后开过的轮数
  private snapshotKey: string;
  private sending = false; // 一条指令的 session.send 还没返回
  private sendDone: Promise<void> = Promise.resolve();
  private answering = false; // 正在发的这条指令是在回答点选（发指令时 phase 是 waiting）
  private stopped = false; // shutdown 返回之后不再发事件
  private exiting = false; // shutdown 一被调用（不是等它返回）就置位：之后 prompt、interrupt 不再碰会话
  private dead = false; // 收到 fatal 之后不再处理会话的事件

  // declare：快照里没有的可选字段不留这个属性（不带 declare 的字段声明会变成值为 undefined 的自有属性）。
  private declare turn?: OpenTurn;
  private declare lastReply?: Snapshot["lastReply"];
  private declare lastActivity?: Activity;
  private declare pendingQuestion?: string;
  private declare notice?: string;
  private declare activitySentAt?: number; // 这一轮里最近一条发出去的活动行的时刻
  private declare activityTimer?: NodeJS.Timeout;

  constructor(session: ClaudeSession, opts: BridgeOptions = {}) {
    this.session = session;
    this.activityWindowMs = opts.activityWindowMs ?? 2000;
    this.dedupMs = opts.dedupMs ?? 60000;
    if (opts.initialLastReply !== undefined) {
      const { text, truncated } = clampText(opts.initialLastReply.text, REPLY_MAX_CHARS);
      this.lastReply = { turn: 0, origin: opts.initialLastReply.origin, text, truncated };
    }
    this.snapshotKey = this.keyOf();
  }

  on(handler: (event: BridgeEvent) => void): () => void {
    this.handlers.push(handler);
    return () => {
      const i = this.handlers.indexOf(handler);
      if (i >= 0) this.handlers.splice(i, 1);
    };
  }

  // 每次现算；turnElapsedMs 用 Date.now()。
  get state(): Snapshot {
    const snapshot: Snapshot = { phase: this.phase, turnElapsedMs: 0 };
    const turn = this.turn;
    if (turn !== undefined) {
      snapshot.turn = { n: turn.n, origin: turn.origin, prompt: turn.prompt };
      snapshot.turnElapsedMs = Date.now() - turn.startedAt;
    }
    if (this.lastActivity !== undefined) snapshot.lastActivity = { ...this.lastActivity };
    if (this.lastReply !== undefined) snapshot.lastReply = { ...this.lastReply };
    if (this.pendingQuestion !== undefined) snapshot.pendingQuestion = this.pendingQuestion;
    if (this.notice !== undefined) snapshot.notice = this.notice;
    return snapshot;
  }

  // 设置或清除提示；变了就发一次 snapshot。
  setNotice(notice: string | undefined): void {
    this.notice = notice;
    this.flush();
  }

  async start(initial?: { notice?: string }): Promise<void> {
    if (initial?.notice !== undefined) this.setNotice(initial.notice);
    void this.consume();
  }

  async prompt(id: string, text: string): Promise<void> {
    // 退出开始或者 fatal 之后：直接拒绝，不调 session.send（否则这条指令会在没人看着的情况下在后台跑起来）
    if (this.exiting || this.dead) throw new SessionError("session_unavailable", EXITING_MESSAGE);
    // 去重在 busy 之前：同一个 id 在 dedupMs 内直接受理，不再往下做
    const seenAt = this.seenIds.get(id);
    if (seenAt !== undefined && Date.now() - seenAt < this.dedupMs) return;
    // 一条指令的 send 还没返回时另一条按 busy 拒绝；waiting 时照常往下做（回答点选）
    if (this.sending || this.phase === "working") throw new SessionError("busy", BUSY_MESSAGE);

    this.answering = this.phase === "waiting";
    const before = this.turn; // 发指令之前开着的那一轮
    const done = Promise.withResolvers<void>();
    this.sendDone = done.promise;
    this.sending = true;
    try {
      await this.session.send(text);
      // send 成功返回：此刻开着的是发指令之前那一轮，或者没有一轮——这一轮由 Bridge 自己开；
      // 发指令期间已经换成了新的一轮（会话在 send 返回之前就报了 turn_start）——那就是这一轮，不再开。
      if (this.turn === undefined || this.turn === before) {
        if (this.turn !== undefined) this.closeTurn("interrupted");
        this.openTurn("glasses", text).unreported = true;
      }
      this.seenIds.set(id, Date.now());
      this.notice = undefined; // 「下一条指令会继续这个对话」已经做到了
      this.phase = "working";
    } catch (err) {
      // session.send 抛出的 SessionError 原样往外抛；它的 notice 写进快照
      if (err instanceof SessionError && err.notice !== undefined) this.notice = err.notice;
      throw err;
    } finally {
      this.sending = false;
      this.answering = false;
      done.resolve();
      this.flush();
    }
  }

  async interrupt(): Promise<void> {
    if (this.exiting || this.dead) return; // 退出开始或者 fatal 之后：直接返回
    if (this.sending) await this.sendDone; // 有指令正在发：等它返回
    if (this.turn === undefined) return; // 空闲（或者那条指令没发出去）：忽略
    await this.interruptOpenTurn();
  }

  // 眼镜发起的那一轮还开着就先打断（电脑上发起的不动），然后 session.close()；返回之后不再发任何事件。
  // 有指令正在发：和 interrupt 一样先等它返回——发出去的那一轮是眼镜发起的，退出之前要打断它。
  async shutdown(): Promise<void> {
    this.exiting = true; // 第一个 await 之前就关闸
    if (this.sending) await this.sendDone;
    try {
      try {
        if (this.turn?.origin === "glasses") await this.interruptOpenTurn();
      } finally {
        await this.session.close();
      }
    } finally {
      this.stopped = true;
      this.resetActivityWindow();
    }
  }

  // 调 session.interrupt()；返回时这一轮还开着（会话没有报结束），由 Bridge 自己按 interrupted 收掉。
  private async interruptOpenTurn(): Promise<void> {
    await this.session.interrupt();
    if (this.turn !== undefined) this.closeTurn("interrupted");
    this.flush();
  }

  // 会话事件的消费者：来自会话的一切状态只在这里改（prompt、interrupt 只补「会话没报」的那部分）。
  private async consume(): Promise<void> {
    try {
      for await (const event of this.session.events) {
        if (this.stopped) break;
        this.handle(event);
        if (this.dead) break;
      }
    } catch (err) {
      // 事件流以错误结束：按 fatal 处理，不让它变成没人处理的拒绝
      this.fatal(err instanceof Error ? err.message : String(err));
    }
  }

  private handle(event: ClaudeEvent): void {
    switch (event.type) {
      case "session":
        this.emit({ type: "session", sessionId: event.sessionId, shortId: event.shortId, savedOptions: event.savedOptions ?? [] });
        return;
      case "turn_start":
        this.onTurnStart(event);
        break;
      case "turn_prompt":
        if (this.turn !== undefined) this.turn.prompt = event.prompt;
        break;
      case "activity":
        this.onActivity(event);
        break;
      case "waiting":
        if (this.turn !== undefined) {
          this.pendingQuestion = event.question;
          this.phase = "waiting";
        }
        break;
      case "turn_end":
        if (this.turn !== undefined) this.closeTurn(event.status, event);
        break;
      case "fatal":
        this.fatal(event.error);
        return;
    }
    this.flush();
  }

  // 提示设成 FATAL_NOTICE，只发 fatal 事件（不发 snapshot，订阅方自己取 bridge.state），之后不再处理会话的事件；
  // 留着晚点发的活动行也清掉，fatal 之后不会再有一条发出去。
  private fatal(error: string): void {
    this.notice = FATAL_NOTICE;
    this.dead = true;
    this.resetActivityWindow();
    this.emit({ type: "fatal", error });
  }

  private onTurnStart(event: { origin: TurnOrigin; prompt: string }): void {
    const open = this.turn;
    // 会话报上来的就是 Bridge 为某条指令自己开的那一轮：不新开
    if (open !== undefined && open.unreported && event.origin === "glasses" && event.prompt === open.prompt) {
      open.unreported = false;
      return;
    }
    // 换一轮之前会话一定先发 turn_end；没发就由这里把旧的按 interrupted 收掉
    if (open !== undefined) this.closeTurn("interrupted");
    this.openTurn(event.origin, event.prompt);
  }

  private openTurn(origin: TurnOrigin, prompt: string): OpenTurn {
    this.turnCount += 1;
    this.turn = { n: this.turnCount, origin, prompt, startedAt: Date.now(), unreported: false };
    this.pendingQuestion = undefined;
    this.phase = "working";
    this.emit({ type: "turn_start", turn: this.turnCount, origin, prompt });
    return this.turn;
  }

  // 收掉开着的那一轮。这条指令是在回答点选时不留「已打断」的提示。
  private closeTurn(status: TurnStatus, detail: { reply?: string; error?: string } = {}): void {
    const turn = this.turn!;
    this.turn = undefined;
    this.pendingQuestion = undefined;
    this.phase = "idle";
    this.resetActivityWindow();
    // 一轮结束时先清掉提示，再按结果设
    this.notice = undefined;
    // ok 却没有带 reply（这一轮一个文字块都没有）：不发 reply，lastReply 保持上一次的
    if (status === "ok" && detail.reply !== undefined) {
      const { text, truncated } = clampText(detail.reply, REPLY_MAX_CHARS);
      this.lastReply = { turn: turn.n, origin: turn.origin, text, truncated };
      this.emit({ type: "reply", turn: turn.n, origin: turn.origin, text, truncated, fullText: detail.reply });
    } else if (status === "interrupted") {
      if (!this.answering) this.notice = INTERRUPTED_NOTICE;
    } else if (detail.error !== undefined) {
      this.notice = detail.error;
    }
    const end: Extract<BridgeEvent, { type: "turn_end" }> = { type: "turn_end", turn: turn.n, origin: turn.origin, status };
    if (detail.error !== undefined) end.error = detail.error;
    this.emit(end);
  }

  // 快照里始终是最新一条；发往客户端的按窗口限速：窗口开着立刻发，没开只留最新的一条，窗口一开就发。
  private onActivity(event: { source: ActivitySource; kind: ActivityKind; tool?: string; text: string }): void {
    const turn = this.turn;
    if (turn === undefined) return;
    const activity: Activity = { turn: turn.n, source: event.source, kind: event.kind, text: event.text };
    if (event.tool !== undefined) activity.tool = event.tool;
    this.lastActivity = activity;
    const now = Date.now();
    if (this.activitySentAt === undefined || now - this.activitySentAt >= this.activityWindowMs) {
      this.sendActivity(now);
      return;
    }
    if (this.activityTimer === undefined) {
      this.activityTimer = setTimeout(() => this.sendActivity(Date.now()), this.activitySentAt + this.activityWindowMs - now);
    }
  }

  private sendActivity(now: number): void {
    clearTimeout(this.activityTimer);
    this.activityTimer = undefined;
    this.activitySentAt = now;
    // 带的是副本（和 state 一样），订阅方改不了 Bridge 里的状态
    if (this.lastActivity !== undefined) this.emit({ type: "activity", activity: { ...this.lastActivity } });
  }

  // 一轮结束时还没发出去的活动行不再发；新一轮的窗口重新开始
  private resetActivityWindow(): void {
    clearTimeout(this.activityTimer);
    this.activityTimer = undefined;
    this.activitySentAt = undefined;
  }

  // 快照里除 turnElapsedMs、lastActivity 以外的部分；它变了才发 snapshot。
  private keyOf(): string {
    const { turnElapsedMs, lastActivity, ...rest } = this.state;
    return JSON.stringify(rest);
  }

  private flush(): void {
    const key = this.keyOf();
    if (key === this.snapshotKey) return;
    this.snapshotKey = key;
    this.emit({ type: "snapshot", state: this.state });
  }

  // 每个订阅方单独调用：它抛错只跳过它这一条，别的订阅方照常收到这一条和后面的事件，Bridge 的状态照常往前走。
  private emit(event: BridgeEvent): void {
    if (this.stopped) return;
    for (const handler of [...this.handlers]) {
      try {
        handler(event);
      } catch {
        // 订阅方自己的毛病（终端写不出去、某个连接断了）不能被报成会话出错，更不能把进程带崩
      }
    }
  }
}
