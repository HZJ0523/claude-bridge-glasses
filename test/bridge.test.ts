import test from "node:test";
import assert from "node:assert/strict";
import { settle, sleep } from "./helpers/wait.ts";
import { FakeSession } from "../src/claude/fake-session.ts";
import { SessionError, BUSY_MESSAGE, type ClaudeEvent } from "../src/claude/session.ts";
import { EXITING_MESSAGE, FATAL_NOTICE, INTERRUPTED_NOTICE, RESUMED_NOTICE, Bridge, type BridgeEvent, type BridgeOptions } from "../src/bridge.ts";

function setup(opts: BridgeOptions = {}) {
  const session = new FakeSession();
  const bridge = new Bridge(session, opts);
  const events: BridgeEvent[] = [];
  bridge.on((e) => events.push(e));
  return { session, bridge, events };
}
const turnStarts = (events: BridgeEvent[]) => events.filter((e) => e.type === "turn_start");
const turnEnds = (events: BridgeEvent[]) => events.filter((e) => e.type === "turn_end");

test("bridge: a prompt opens a glasses turn, then the session's events reach the client", async () => {
  const { session, bridge, events } = setup();
  await bridge.start();
  await bridge.prompt("p1", "你好");
  assert.deepEqual(session.sent, ["你好"]);
  const { turnElapsedMs, ...rest } = bridge.state;
  assert.deepEqual(rest, { phase: "working", turn: { n: 1, origin: "glasses", prompt: "你好" } });
  assert.ok(turnElapsedMs >= 0);
  session.emit({ type: "turn_end", status: "ok", reply: "done" });
  await settle();
  assert.equal(bridge.state.phase, "idle");
  assert.deepEqual(bridge.state.lastReply, { turn: 1, origin: "glasses", text: "done", truncated: false });
  assert.deepEqual(events.filter((e) => e.type === "turn_end").map((e) => e.type === "turn_end" && e.status), ["ok"]);
});

test("bridge: the snapshot starts with the last reply read from the transcript", async () => {
  const plain = setup();
  assert.equal(plain.bridge.state.lastReply, undefined);
  const seeded = setup({ initialLastReply: { text: "上次的回复", origin: "terminal" } });
  assert.deepEqual(seeded.bridge.state.lastReply, { turn: 0, origin: "terminal", text: "上次的回复", truncated: false });
  await seeded.bridge.start();
  await seeded.bridge.prompt("p1", "再来");
  assert.equal(seeded.bridge.state.turn?.n, 1);       // 轮次计数仍从 1 开始
});

test("bridge: prompts are refused while working and duplicates are dropped", async () => {
  const { session, bridge } = setup();
  await bridge.start();
  await bridge.prompt("p1", "第一条");
  await assert.rejects(bridge.prompt("p2", "第二条"), (e: unknown) => e instanceof SessionError && e.code === "busy" && e.message === BUSY_MESSAGE);
  session.emit({ type: "turn_end", status: "ok" });
  await settle();
  await bridge.prompt("p1", "第一条");            // 60 秒内同一个 id
  assert.equal(session.sent.length, 1);
});

test("bridge: a turn seen in the snapshot carries the prompt that arrives later", async () => {
  const { session, bridge } = setup();
  await bridge.start();
  session.emit({ type: "turn_start", origin: "terminal", prompt: "" });
  await settle();
  assert.deepEqual(bridge.state.turn, { n: 1, origin: "terminal", prompt: "" });
  session.emit({ type: "turn_prompt", prompt: "列出当前目录" });
  await settle();
  assert.deepEqual(bridge.state.turn, { n: 1, origin: "terminal", prompt: "列出当前目录" });
});

test("bridge: activity is throttled to one per window while the snapshot keeps the latest", async () => {
  const { session, bridge, events } = setup({ activityWindowMs: 80 });
  await bridge.start();
  await bridge.prompt("p", "x");
  for (const text of ["1", "2", "3", "4", "5"]) session.emit({ type: "activity", source: "main", kind: "text", text });
  await settle();
  await sleep(150);
  await settle();
  const sent = events.filter((e) => e.type === "activity").map((e) => e.type === "activity" && e.activity.text);
  assert.deepEqual(sent, ["1", "5"]);
  assert.equal(bridge.state.lastActivity?.text, "5");
  assert.equal(events.filter((e) => e.type === "snapshot").length, 1);   // 开轮那一次；活动行本身不发 snapshot
});

test("bridge: an interrupted turn sets the notice and sends no reply; an error turn shows the error", async () => {
  const { session, bridge, events } = setup();
  await bridge.start();
  await bridge.prompt("p", "x");
  await bridge.interrupt();
  assert.equal(session.interrupts, 1);
  session.emit({ type: "turn_end", status: "interrupted" });
  await settle();
  assert.equal(bridge.state.phase, "idle");
  assert.equal(bridge.state.notice, INTERRUPTED_NOTICE);
  assert.equal(events.some((e) => e.type === "reply"), false);
  await bridge.prompt("p2", "y");
  assert.equal(bridge.state.notice, undefined);            // 指令发出去了，「已打断」的提示就不用了
  session.emit({ type: "turn_end", status: "error", error: "API Error: 502 Bad Gateway." });
  await settle();
  assert.equal(bridge.state.notice, "API Error: 502 Bad Gateway.");
});

test("bridge: start notice and fatal", async () => {
  const { session, bridge } = setup();
  await bridge.start({ notice: RESUMED_NOTICE });
  assert.equal(bridge.state.notice, RESUMED_NOTICE);
  session.emit({ type: "fatal", error: "claude agents --json 的输出看不懂" });
  await settle();
  assert.equal(bridge.state.notice, FATAL_NOTICE);
});

test("bridge: interrupt waits for an in-flight prompt", async () => {
  const { session, bridge, events } = setup();
  await bridge.start();
  let release = (): void => {};
  session.setSend(() => new Promise<void>((resolve) => { release = resolve; }));
  const sending = bridge.prompt("p", "慢");
  const stopping = bridge.interrupt();          // 发指令还没完成就要求打断
  await sleep(20);
  assert.equal(session.interrupts, 0);          // 还没轮到它
  release();
  await Promise.all([sending, stopping]);
  assert.equal(session.interrupts, 1);
  await settle();
  assert.equal(turnStarts(events).length, 1);
  assert.equal(events.filter((e) => e.type === "turn_end").length, 1);
  assert.equal(bridge.state.phase, "idle");
});

test("bridge: a question shows in the snapshot, and a voice answer starts a new turn without the interrupted notice", async () => {
  const { session, bridge, events } = setup();
  await bridge.start();
  await bridge.prompt("p", "删掉临时文件");
  session.emit({ type: "waiting", question: "删除哪一个？" });
  await settle();
  const { turnElapsedMs, ...rest } = bridge.state;
  assert.ok(turnElapsedMs >= 0);
  assert.deepEqual(rest, { phase: "waiting", turn: { n: 1, origin: "glasses", prompt: "删掉临时文件" }, pendingQuestion: "删除哪一个？" });
  await bridge.prompt("a1", "全部");                      // waiting 时不拒
  assert.deepEqual(session.sent, ["删掉临时文件", "全部"]);
  assert.deepEqual(bridge.state.turn, { n: 2, origin: "glasses", prompt: "全部" });
  assert.equal(bridge.state.phase, "working");
  assert.equal(bridge.state.pendingQuestion, undefined);
  assert.equal(bridge.state.notice, undefined);           // 回答点选不是打断
  assert.deepEqual(turnEnds(events).map((e) => e.type === "turn_end" && e.status), ["interrupted"]);
});

// 真会话（Task 10 的 BgSession）把中继自己的发指令、打断也用事件报上来。这里冒充它：事件在 send 返回之前到（late 为假），或者之后到（late 为真）。
class ReportingSession extends FakeSession {
  late = false;
  private report(event: ClaudeEvent): void {
    if (this.late) setImmediate(() => this.emit(event));
    else this.emit(event);
  }
  override send(text: string): Promise<void> {
    return super.send(text).then(() => { this.report({ type: "turn_start", origin: "glasses", prompt: text }); });
  }
  override async interrupt(): Promise<void> {
    await super.interrupt();
    this.report({ type: "turn_end", status: "interrupted" });
  }
}

for (const late of [false, true]) {
  test(`bridge: a session that reports the relay's own turn and stop is not counted twice (events ${late ? "after" : "before"} send returns)`, async () => {
    const session = new ReportingSession();
    session.late = late;
    const bridge = new Bridge(session);
    const events: BridgeEvent[] = [];
    bridge.on((e) => events.push(e));
    await bridge.start();
    await bridge.prompt("p1", "你好");
    await settle();
    assert.deepEqual(bridge.state.turn, { n: 1, origin: "glasses", prompt: "你好" });
    assert.equal(turnStarts(events).length, 1);
    session.emit({ type: "turn_end", status: "ok", reply: "好" });
    await settle();
    await bridge.prompt("p2", "再来");
    await settle();
    assert.deepEqual(bridge.state.turn, { n: 2, origin: "glasses", prompt: "再来" });
    assert.equal(turnStarts(events).length, 2);
    await bridge.interrupt();
    await settle();
    assert.equal(bridge.state.phase, "idle");
    assert.deepEqual(turnEnds(events).map((e) => e.type === "turn_end" && e.status), ["ok", "interrupted"]);   // 第一轮正常结束、第二轮被打断：各发一次
    assert.equal(bridge.state.notice, INTERRUPTED_NOTICE);
  });
}

test("bridge: answering a dialog with a session that reports the stopped turn and the new one", async () => {
  const { session, bridge, events } = setup();
  await bridge.start();
  await bridge.prompt("p", "删掉临时文件");
  session.emit({ type: "waiting", question: "删除哪一个？" });
  await settle();
  session.setSend((text) => {
    // 真会话的顺序：先报停在对话框上那一轮的结束，唤醒并确认之后才报新的一轮（send 已经返回）
    session.emit({ type: "turn_end", status: "interrupted" });
    setImmediate(() => session.emit({ type: "turn_start", origin: "glasses", prompt: text }));
    return Promise.resolve();
  });
  await bridge.prompt("a1", "全部");
  await settle();
  await settle();
  assert.deepEqual(bridge.state.turn, { n: 2, origin: "glasses", prompt: "全部" });
  assert.equal(bridge.state.phase, "working");
  assert.equal(bridge.state.notice, undefined);
  assert.equal(turnStarts(events).length, 2);
  assert.deepEqual(turnEnds(events).map((e) => e.type === "turn_end" && e.status), ["interrupted"]);
});

test("bridge: a turn that starts keeps the notice, a turn that ends well clears it", async () => {
  const { session, bridge } = setup();
  await bridge.start({ notice: RESUMED_NOTICE });
  session.emit({ type: "turn_start", origin: "glasses", prompt: "接着做" });      // 中继重启之后认领到的那一轮
  await settle();
  assert.equal(bridge.state.phase, "working");
  assert.equal(bridge.state.notice, RESUMED_NOTICE);
  session.emit({ type: "turn_end", status: "ok", reply: "做完了" });
  await settle();
  assert.equal(bridge.state.notice, undefined);
});

test("bridge: a failed prompt shows the session's notice, and the same id can be retried", async () => {
  const { session, bridge } = setup();
  await bridge.start();
  session.setSend(() => Promise.reject(new SessionError("session_unavailable", "这个对话正开在终端里。", "先在电脑上输入 /exit")));
  await assert.rejects(bridge.prompt("p1", "你好"), (e: unknown) => e instanceof SessionError && e.code === "session_unavailable");
  assert.equal(bridge.state.phase, "idle");
  assert.equal(bridge.state.notice, "先在电脑上输入 /exit");
  session.setSend(() => Promise.resolve());
  await bridge.prompt("p1", "你好");                      // 上一次没发出去：同一个 id 不算重复
  assert.deepEqual(session.sent, ["你好", "你好"]);
  assert.equal(bridge.state.notice, undefined);
  assert.equal(bridge.state.phase, "working");
});

test("bridge: a turn that ends well without any text sends no reply and keeps the previous one", async () => {
  const { session, bridge, events } = setup({ initialLastReply: { text: "上次的回复", origin: "terminal" } });
  await bridge.start();
  await bridge.prompt("p", "只调用工具");
  session.emit({ type: "turn_end", status: "ok" });      // 没有 reply
  await settle();
  assert.equal(bridge.state.phase, "idle");
  assert.equal(events.some((e) => e.type === "reply"), false);
  assert.equal(bridge.state.lastReply?.text, "上次的回复");
});

test("bridge: a reply over 600 code points is clamped in the event and the snapshot, and the event also carries the full text", async () => {
  const { session, bridge, events } = setup();
  await bridge.start();
  await bridge.prompt("p", "长篇大论");
  const full = "字".repeat(700);
  session.emit({ type: "turn_end", status: "ok", reply: full });
  await settle();
  const long = events.find((e) => e.type === "reply");
  assert.equal(long?.type === "reply" && long.text, "字".repeat(600));     // 发给眼镜的文字（设计 6.7）
  assert.equal(long?.type === "reply" && long.truncated, true);
  assert.equal(long?.type === "reply" && long.fullText, full);           // 全文只给审计
  assert.deepEqual(bridge.state.lastReply, { turn: 1, origin: "glasses", text: "字".repeat(600), truncated: true });
  await bridge.prompt("p2", "短一点");
  session.emit({ type: "turn_end", status: "ok", reply: "短回复" });
  await settle();
  assert.deepEqual(events.filter((e) => e.type === "reply")[1], { type: "reply", turn: 2, origin: "glasses", text: "短回复", truncated: false, fullText: "短回复" });
});

test("bridge: shutdown waits for an in-flight prompt, interrupts a glasses turn and always closes the session", async () => {
  const { session, bridge, events } = setup();
  await bridge.start();
  let release = (): void => {};
  session.setSend(() => new Promise<void>((resolve) => { release = resolve; }));
  const sending = bridge.prompt("p", "慢");
  const stopping = bridge.shutdown();                    // 指令还在发就要退出
  await sleep(20);
  assert.equal(session.interrupts, 0);
  assert.equal(session.closed, false);
  release();
  await Promise.all([sending, stopping]);
  assert.equal(session.interrupts, 1);
  assert.equal(session.closed, true);
  session.emit({ type: "turn_start", origin: "terminal", prompt: "太晚了" });
  await settle();
  assert.equal(bridge.state.phase, "idle");              // shutdown 返回之后不再处理任何事件
  assert.equal(turnStarts(events).length, 1);
});

test("bridge: a session stream that fails is fatal", async () => {
  const { session, bridge, events } = setup();
  await bridge.start();
  session.fail(new Error("读不下去了"));
  await settle();
  assert.equal(bridge.state.notice, FATAL_NOTICE);
  assert.equal(events.some((e) => e.type === "fatal" && e.error === "读不下去了"), true);
});

test("bridge: a subscriber that throws affects neither the other subscribers nor the state", async () => {
  const { session, bridge } = setup();
  const events: BridgeEvent[] = [];
  const broken = (e: BridgeEvent): void => { if (e.type !== "fatal") throw new Error("订阅方自己的毛病"); };
  bridge.on(broken);
  bridge.on((e) => events.push(e));
  await bridge.start();
  await bridge.prompt("p", "你好");
  session.emit({ type: "activity", source: "main", kind: "text", text: "第一步" });
  session.emit({ type: "turn_end", status: "ok", reply: "好了" });
  await settle();
  assert.equal(bridge.state.phase, "idle");
  assert.deepEqual(events.map((e) => e.type), ["turn_start", "snapshot", "activity", "reply", "turn_end", "snapshot"]);
  assert.equal(events.some((e) => e.type === "fatal"), false);
});

test("bridge: after fatal, or once shutdown has started, a prompt never reaches the session", async () => {
  const dead = setup();
  await dead.bridge.start();
  dead.session.emit({ type: "fatal", error: "看不懂" });
  await settle();
  await assert.rejects(dead.bridge.prompt("p1", "你好"), (e: unknown) => e instanceof SessionError && e.code === "session_unavailable" && e.message === EXITING_MESSAGE);
  assert.deepEqual(dead.session.sent, []);

  const { session, bridge } = setup();
  await bridge.start();
  const stopping = bridge.shutdown();                    // 退出已经开始，还没返回
  await assert.rejects(bridge.prompt("p1", "你好"), (e: unknown) => e instanceof SessionError && e.code === "session_unavailable" && e.message === EXITING_MESSAGE);
  await bridge.interrupt();
  assert.deepEqual(session.sent, []);
  assert.equal(session.interrupts, 0);
  await stopping;
});

test("bridge: nothing follows a fatal, not even an activity line that was waiting for its window", async () => {
  const { session, bridge, events } = setup({ activityWindowMs: 60 });
  await bridge.start();
  await bridge.prompt("p", "你好");
  session.emit({ type: "activity", source: "main", kind: "text", text: "第一步" });
  session.emit({ type: "activity", source: "main", kind: "text", text: "第二步" });   // 窗口没开：留着晚点发
  session.emit({ type: "fatal", error: "看不懂" });
  await sleep(120);
  assert.deepEqual(events.filter((e) => e.type === "activity").map((e) => e.type === "activity" && e.activity.text), ["第一步"]);
  assert.equal(events.at(-1)?.type, "fatal");
});
