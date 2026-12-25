import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { FakeCli, type FakeRow } from "./helpers/fake-cli.ts";
import { BgSession, putInBackground, queryStatus, selfCheck, type BgDeps } from "../src/claude/bg-session.ts";
import type { Runner } from "../src/claude/cli.ts";
import {
  ANSWER_PREFIX, RESUME_PROMPT_LABEL, SessionError, TAKEN_MESSAGE, WAITING_FALLBACK_QUESTION, WAKE_DEAD_MESSAGE,
  WORKTREE_SETTINGS_LOST_MESSAGE, WORKTREE_VANISHED_ERROR, type ClaudeEvent, type ClaudeSession,
} from "../src/claude/session.ts";
import { HUD_PREFIX, withHudPrefix } from "../src/claude/transcript.ts";
import { sleep, waitFor } from "./helpers/wait.ts";

const ID = "500cdf9a-7461-41ae-aeb4-73d79b3cc2a5";
const SID = "500cdf9a";
const row = (o: Partial<FakeRow> = {}): FakeRow => ({ id: SID, sessionId: ID, cwd: "C:\\tmp", kind: "background", name: null, status: null, state: null, listed: false, ...o });
const fast = (cli: FakeCli, home: string, cwd = "C:\\tmp"): BgDeps => ({ run: cli.run, cwd, home, waitPollMs: 10, pollIdleMs: 20, pollBusyMs: 20, tailIntervalMs: 10, settleMs: 60, endGraceMs: 60, emptyStatusWaitMs: 30 });
const argsOf = (cli: FakeCli) => cli.calls.map((c) => c.args);

// 每个测试自己的临时主目录，结束时整个删掉
async function home(t: TestContext): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "cb-bg-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

const SAMPLE = new URL("fixtures/transcript-sample.jsonl", import.meta.url);
const sample = async (): Promise<string[]> => (await readFile(SAMPLE, "utf8")).split("\n").filter((line) => line !== "");
const userLine = (uuid: string, text: string): string => JSON.stringify({ type: "user", uuid, isSidechain: false, origin: { kind: "human" }, message: { role: "user", content: text } });
// 接入的终端里按 Esc 之后 Claude Code 写的那一行（2026-12-24 实测的形状）：content 只有一项文字、没有 origin、带 interruptedMessageId，前一行是助手消息
const interruptLine = (uuid: string, interrupted: string): string => JSON.stringify({
  parentUuid: interrupted, isSidechain: false, type: "user", uuid, rowSource: "console", interruptedMessageId: interrupted,
  session_id: ID, sessionKind: "main", userType: "external", entrypoint: "cli", cwd: "C:\\tmp", sessionId: ID, version: "2.1.358",
  message: { role: "user", content: [{ type: "text", text: "[Request interrupted by user]" }] },
});
const isSessionError = (e: unknown, code: string): e is SessionError => e instanceof SessionError && e.code === code;

// 收集会话发出的事件；事件队列先攒着，所以开始收之前发出的事件也不会丢
function collect(session: ClaudeSession): ClaudeEvent[] {
  const events: ClaudeEvent[] = [];
  void (async () => { for await (const event of session.events) events.push(event); })();
  return events;
}
const types = (events: ClaudeEvent[]): string[] => events.map((e) => e.type);
// 等到第 n 个这种事件出现（默认第 1 个）并返回它
async function until<K extends ClaudeEvent["type"]>(events: ClaudeEvent[], type: K, n = 1, timeoutMs = 2000): Promise<Extract<ClaudeEvent, { type: K }>> {
  const matching = (): ClaudeEvent[] => events.filter((e) => e.type === type);
  await waitFor(() => matching().length >= n, timeoutMs);
  return matching()[n - 1] as Extract<ClaudeEvent, { type: K }>;
}
const same = (a: string[], b: string[]): boolean => JSON.stringify(a) === JSON.stringify(b);
// 真的 CLI 拒绝不被信任的目录时（2026-12-24 实测）：唤醒命令只打印那一句、退出码 1。项目目录从没被信任过；主目录一次只信任一个会话
const NOT_TRUSTED_PROJECT_DIR = "Workspace not trusted. Run `claude` in D:\\demo\\untrusted once and accept the trust prompt, then retry.";
const NOT_TRUSTED_HOME_DIR = "Workspace not trusted. The home directory is trusted one session at a time — start this from an interactive terminal there, or from a project directory.";
// 两种拒绝在眼镜上是同一句：主目录不能用于中继，其它目录先信任再启动
const NOT_TRUSTED_MESSAGE = "Claude Code 不肯从这个目录启动后台会话：目录还没有被信任，或者它是用户主目录。主目录不能用于中继，换一个项目目录；其它目录先在里面运行一次 claude，完成信任确认，再启动中继";
const wakeRefused = (cli: FakeCli, sentence: string): Runner => async (args, cwd) => {
  const result = await cli.run(args, cwd);
  return args[0] === "--bg" ? { ...result, code: 1, stdout: "", stderr: `${sentence}\n` } : result;
};

// 2026-12-25 实测（CLI 2.1.358）：接口出错停下的对话保持 blocked，后台服务重启之后这一行还在、却没有 worker（没有 status 键）；
// claude stop 对它每次都失败（退出码 1），不带指令直接 --bg --resume 就能唤醒它
test("bg-session: putInBackground wakes a worker-less registry row directly", async (t) => {
  const h = await home(t);
  const cli = new FakeCli(h);
  cli.rows = [row({ listed: true, status: null, state: "blocked", savedOptions: ["--model"] })];
  const info = await putInBackground(fast(cli, h), ID);
  assert.deepEqual(info, { shortId: SID, savedOptions: ["--model"] });
  assert.equal(argsOf(cli).some((a) => a[0] === "stop"), false);
  assert.deepEqual(argsOf(cli), [["agents", "--json"], ["--bg", "--resume", ID], ["agents", "--json"]]);
});

test("bg-session: putInBackground still stops a row whose status word it does not recognise", async (t) => {
  const h = await home(t);
  const cli = new FakeCli(h);
  cli.rows = [row({ listed: true, status: "paused" })];
  assert.deepEqual(await putInBackground(fast(cli, h), ID), { shortId: SID, savedOptions: [] });
  assert.deepEqual(argsOf(cli), [["agents", "--json"], ["stop", SID], ["agents", "--json"], ["agents", "--json"], ["--bg", "--resume", ID], ["agents", "--json"]]);   // 先停掉、等它从列表里消失，才唤醒
});

test("bg-session: putInBackground on a row whose worker is only starting removes the copy the wake makes", async (t) => {
  const h = await home(t);
  const cli = new FakeCli(h);
  cli.rows = [row({ listed: true, status: "" })];                // status 键在、值还空：worker 正在起来；没有先停它，唤醒就复制了一份
  await assert.rejects(putInBackground(fast(cli, h), ID), (e: unknown) => e instanceof SessionError && e.code === "session_unavailable" && e.message.includes("/exit"));
  assert.deepEqual(argsOf(cli), [["agents", "--json"], ["--bg", "--resume", ID], ["stop", "c0ffee01"], ["rm", "c0ffee01"]]);   // 副本停掉、移除；对 SID 没有执行过 stop
});

test("bg-session: putInBackground looks up a stopped conversation, leaves a healthy one alone, refuses a taken one", async (t) => {
  const home = await mkdtemp(path.join(tmpdir(), "cb-bg-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const cli = new FakeCli(home);
  cli.rows = [row()];
  await putInBackground(fast(cli, home), ID);
  assert.deepEqual(argsOf(cli).slice(0, 5), [["agents", "--json"], ["agents", "--json"], ["agents", "--json", "--all"], ["stop", SID], ["agents", "--json"]]);   // 连续两次不在列表，才去 --all 里找短 id
  cli.calls.length = 0;
  cli.rows = [row({ listed: true, status: "idle" })];
  assert.deepEqual(await putInBackground(fast(cli, home), ID), { shortId: SID, savedOptions: [] });
  assert.deepEqual(argsOf(cli), [["agents", "--json"]]);
  cli.rows.push(row({ id: ID, kind: "interactive", status: "busy", listed: true }));
  await assert.rejects(putInBackground(fast(cli, home), ID),
    (e: unknown) => e instanceof SessionError && e.code === "session_unavailable" && e.message.includes("/exit"));
});

test("bg-session: queryStatus tells a worker-less registry row from an unrecognised status word", async (t) => {
  const h = await home(t);
  const cli = new FakeCli(h);
  cli.rows = [row({ listed: true, status: null, state: "blocked" })];
  assert.deepEqual(await queryStatus(fast(cli, h), ID), { status: "unknown", shortId: SID, noWorker: true });   // 等满 emptyStatusWaitMs 才回答
  cli.rows = [row({ listed: true, status: "paused" })];
  assert.deepEqual(await queryStatus(fast(cli, h), ID), { status: "unknown", shortId: SID, noWorker: false });
});

test("bg-session: putInBackground names the untrusted directory from the refusal sentence, whatever the exit code", async (t) => {
  const home = await mkdtemp(path.join(tmpdir(), "cb-bg-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const cli = new FakeCli(home);
  cli.rows = [row()];                                              // 启动时选中的已停止的对话：先到 --all 里找短 id、停掉，再唤醒
  await assert.rejects(putInBackground({ ...fast(cli, home), run: wakeRefused(cli, NOT_TRUSTED_HOME_DIR) }, ID),
    (e: unknown) => isSessionError(e, "session_unavailable") && e.message === NOT_TRUSTED_MESSAGE);
  assert.deepEqual(argsOf(cli), [["agents", "--json"], ["agents", "--json"], ["agents", "--json", "--all"], ["stop", SID], ["agents", "--json"], ["agents", "--json"], ["--bg", "--resume", ID]]);   // 停掉是唤醒之前路径要做的；拒绝之后没有再执行任何命令，没有 rm
});

test("bg-session: a copy made during wake is stopped and removed, then the wake is retried once", async (t) => {
  const h = await home(t);
  const cli = new FakeCli(h);
  cli.rows = [row({ listed: true, status: "idle" })];
  cli.dropListings = 2;                              // 头两次读列表都空：第 3 步以为它已停止，不去 stop；唤醒那一刻它其实还在列表里
  const session = new BgSession(fast(cli, h), ID);
  t.after(() => session.close());
  const events = collect(session);
  await session.send("你好");
  const args = argsOf(cli);
  const lastWake = args.findLastIndex((a) => a[0] === "--bg");
  assert.ok(args.some((a) => same(a, ["stop", "c0ffee01"])));
  const rmAt = args.findIndex((a) => same(a, ["rm", "c0ffee01"]));
  assert.ok(rmAt >= 0 && rmAt < lastWake);                                           // 移除副本之后又唤醒了一次
  assert.deepEqual(args.filter((a) => a[0] === "rm"), [["rm", "c0ffee01"]]);            // rm 只对副本执行过
  assert.deepEqual(args.filter((a) => a[0] === "--bg"), [["--bg", "--resume", ID, withHudPrefix("你好")], ["--bg", "--resume", ID, withHudPrefix("你好")]]);
  assert.deepEqual(types(events).slice(0, 2), ["session", "turn_start"]);
});

test("bg-session: a wake whose session never shows up is refused, with the right hint", async (t) => {
  const h = await home(t);
  const cli = new FakeCli(h);
  cli.neverLists = true;
  // 对话已停止、保存选项含 --settings：send 的 message 是 WAKE_DEAD_MESSAGE，notice 提示 claude rm
  cli.rows = [row({ savedOptions: ["--settings"] })];
  let session = new BgSession(fast(cli, h), ID);
  t.after(() => session.close());
  let events = collect(session);
  await assert.rejects(session.send("你好"), (e: unknown) => isSessionError(e, "session_unavailable") && e.message === WAKE_DEAD_MESSAGE && e.notice?.includes("claude rm 500cdf9a") === true);
  assert.deepEqual(types(events), []);
  await session.close();
  // 同样的条件下 putInBackground 的 message 里就有 claude rm
  await assert.rejects(putInBackground(fast(cli, h), ID),
    (e: unknown) => isSessionError(e, "session_unavailable") && e.message.includes("claude rm 500cdf9a"));
  // 保存选项只有 --model：send 的拒绝不带 notice，putInBackground 的 message 是 WAKE_DEAD_MESSAGE
  cli.rows = [row({ savedOptions: ["--model"] })];
  session = new BgSession(fast(cli, h), ID);
  t.after(() => session.close());
  events = collect(session);
  await assert.rejects(session.send("你好"), (e: unknown) => isSessionError(e, "session_unavailable") && e.message === WAKE_DEAD_MESSAGE && e.notice === undefined);
  assert.deepEqual(types(events), []);
  await session.close();
  await assert.rejects(putInBackground(fast(cli, h), ID),
    (e: unknown) => isSessionError(e, "session_unavailable") && e.message === WAKE_DEAD_MESSAGE);
  assert.equal(argsOf(cli).some((a) => a[0] === "rm"), false);                         // 四种情况下都没有对 SID 执行 rm
});

test("bg-session: wake failures", async (t) => {
  const h = await home(t);
  // 副本重试后还是副本
  let cli = new FakeCli(h);
  cli.rows = [row({ listed: true, status: "idle" })];
  cli.dropListings = 4;
  let session = new BgSession(fast(cli, h), ID);
  t.after(() => session.close());
  await assert.rejects(session.send("你好"), (e: unknown) => isSessionError(e, "session_unavailable") && e.message.includes("/exit"));
  assert.deepEqual(argsOf(cli).filter((a) => a[0] === "rm"), [["rm", "c0ffee01"], ["rm", "c0ffee01"]]);
  await session.close();
  // 目录没有被 Claude Code 信任：真的 CLI 打印那一句、退出码 1，说的要是 NOT_TRUSTED_MESSAGE 那一句（原文相等），不是「请重试」
  cli = new FakeCli(h);
  cli.rows = [row({ listed: true, status: "idle" })];
  const base = fast(cli, h);
  session = new BgSession({ ...base, run: wakeRefused(cli, NOT_TRUSTED_PROJECT_DIR) }, ID);
  t.after(() => session.close());
  await assert.rejects(session.send("你好"), (e: unknown) => isSessionError(e, "session_unavailable") && e.message === NOT_TRUSTED_MESSAGE);
  assert.equal(argsOf(cli).filter((a) => a[0] === "--bg").length, 1);
});

test("bg-session: send follows the six steps and emits session then turn_start", async (t) => {
  const h = await home(t);
  const cli = new FakeCli(h);
  cli.rows = [row({ listed: true, status: "idle" })];
  const session = new BgSession(fast(cli, h), ID);
  t.after(() => session.close());
  const events = collect(session);
  await session.send("你好");
  let args = argsOf(cli);
  assert.deepEqual(args.slice(0, 5), [["agents", "--json"], ["stop", SID], ["agents", "--json"], ["agents", "--json"], ["--bg", "--resume", ID, withHudPrefix("你好")]]);
  assert.equal(args.slice(5).every((a) => same(a, ["agents", "--json"])), true);   // 替身唤醒后 status 先空后 busy，confirmWoken 查到不为空才停
  assert.ok(args.length - 5 >= 1 && args.length - 5 <= 2);
  const sent = args[4][3];
  assert.ok(sent.startsWith(HUD_PREFIX));
  assert.equal(sent, withHudPrefix("你好"));
  assert.deepEqual(events.slice(0, 2), [{ type: "session", sessionId: ID, shortId: SID, resumed: true }, { type: "turn_start", origin: "glasses", prompt: "你好" }]);
  // 从已停止的对话发指令：没有 stop，唤醒命令之前只有 agents --json
  cli.rows[0].listed = false;
  cli.calls.length = 0;
  await session.send("再来");
  args = argsOf(cli);
  const wake = args.findIndex((a) => a[0] === "--bg");
  assert.equal(args.some((a) => a[0] === "stop"), false);
  assert.equal(args.slice(0, wake).every((a) => same(a, ["agents", "--json"])), true);
  assert.deepEqual(args[wake], ["--bg", "--resume", ID, withHudPrefix("再来")]);
});

test("bg-session: send wakes a worker-less registry row directly, without stop", async (t) => {
  const h = await home(t);
  const cli = new FakeCli(h);
  cli.rows = [row({ listed: true, status: null, state: "blocked" })];
  const session = new BgSession(fast(cli, h), ID);
  t.after(() => session.close());
  const events = collect(session);
  await session.send("你好");
  const args = argsOf(cli);
  assert.equal(args.some((a) => a[0] === "stop"), false);         // claude stop 对没有 worker 的行每次都失败：不停，指令直接唤醒它
  assert.deepEqual(args.find((a) => a[0] === "--bg"), ["--bg", "--resume", ID, withHudPrefix("你好")]);
  assert.deepEqual(events.slice(0, 2), [{ type: "session", sessionId: ID, shortId: SID, resumed: true }, { type: "turn_start", origin: "glasses", prompt: "你好" }]);
  await sleep(100);                                               // 替身的这一轮自己不会结束
  assert.equal(types(events).includes("turn_end"), false);
});

test("bg-session: the fake CLI refuses stop on a worker-less blocked row and wakes it under its own id", async (t) => {
  const h = await home(t);
  const cli = new FakeCli(h);
  cli.rows = [row({ listed: true, status: null, state: "blocked" })];
  const refused = await cli.run(["stop", SID], "C:\\tmp");
  assert.deepEqual([refused.code, refused.stdout, refused.stderr], [1, "", `couldn't confirm ${SID} was stopped — the background service may be restarting. Try again in a moment.\n`]);   // 2026-12-25 实测的那一句
  assert.equal(cli.rows[0].listed, true);                         // 这一行原样留着
  cli.rows = [row({ listed: true, status: null, state: "done" })];
  const stopped = await cli.run(["stop", SID], "C:\\tmp");
  assert.deepEqual([stopped.code, cli.rows[0].listed], [0, false]);   // done、stopped 的行：同一个命令成功
  cli.rows = [row({ listed: true, status: null, state: "blocked" })];
  const woken = await cli.run(["--bg", "--resume", ID], "C:\\tmp");
  assert.deepEqual([woken.code, woken.stdout], [0, `backgrounded · ${SID}\n`]);   // 打印它自己的短 id
  assert.deepEqual(cli.rows.map((r) => r.id), [SID]);             // 没有副本
});

test("bg-session: the first prompt of a new conversation creates it", async (t) => {
  const h = await home(t);
  const cli = new FakeCli(h);
  const session = new BgSession(fast(cli, h), null);
  t.after(() => session.close());
  const events = collect(session);
  await session.send("你好");
  const args = argsOf(cli);
  assert.deepEqual(args[0], ["--bg", withHudPrefix("你好")]);
  assert.equal(args.slice(1).every((a) => same(a, ["agents", "--json"])) && args.length >= 2, true);
  assert.equal(session.sessionId, cli.newSessionId);
  assert.equal(session.shortId, "0feeb001");
  assert.deepEqual(events.slice(0, 2), [{ type: "session", sessionId: cli.newSessionId, shortId: "0feeb001", resumed: false }, { type: "turn_start", origin: "glasses", prompt: "你好" }]);
});

test("bg-session: send refuses taken and busy, and answers a dialog", async (t) => {
  const h = await home(t);
  const cli = new FakeCli(h);
  cli.rows = [row({ listed: true, status: "busy", kind: "interactive" })];
  const session = new BgSession(fast(cli, h), ID);
  t.after(() => session.close());
  await assert.rejects(session.send("你好"), (e: unknown) => isSessionError(e, "session_unavailable") && e.message === TAKEN_MESSAGE && e.notice?.includes("claude attach") === true);
  assert.equal(argsOf(cli).some((a) => a[0] === "stop"), false);
  cli.calls.length = 0;
  cli.rows = [row({ listed: true, status: "busy" })];
  await assert.rejects(session.send("你好"), (e: unknown) => isSessionError(e, "busy"));
  assert.equal(argsOf(cli).some((a) => a[0] === "stop"), false);
  cli.calls.length = 0;
  cli.rows = [row({ listed: true, status: "waiting" })];
  await session.send("茶");
  const sent = argsOf(cli).find((a) => a[0] === "--bg")?.[3] ?? "";
  assert.equal(sent, withHudPrefix(`${ANSWER_PREFIX}\n茶`));
});

test("bg-session: interrupt only stops", async (t) => {
  const h = await home(t);
  const cli = new FakeCli(h);
  cli.rows = [row({ listed: true, status: "idle" })];
  const session = new BgSession(fast(cli, h), ID);
  t.after(() => session.close());
  const events = collect(session);
  await session.send("你好");
  cli.calls.length = 0;
  await session.interrupt();
  const after = argsOf(cli);
  assert.deepEqual(after[0], ["stop", SID]);
  assert.equal(after.slice(1).every((a) => same(a, ["agents", "--json"])), true);
  assert.equal(after.some((a) => a[0] === "--bg"), false);
  await until(events, "turn_end");
  assert.deepEqual(events.slice(-1), [{ type: "turn_end", status: "interrupted" }]);
});

test("bg-session: transcript lines become events", async (t) => {
  const h = await home(t);
  const cli = new FakeCli(h);
  const lines = await sample();
  await cli.appendTranscript(ID, lines.slice(0, 2));                // 标题、模式：从它们后面开始跟读
  const session = new BgSession(fast(cli, h), ID);
  t.after(() => session.close());
  const events = collect(session);
  await sleep(30);
  await cli.appendTranscript(ID, lines.slice(2, 8));                // 电脑上的一轮：用户文字、Bash、工具结果、最终回复、时长
  await until(events, "turn_end");
  assert.deepEqual(types(events), ["turn_start", "activity", "activity", "turn_end"]);
  assert.deepEqual(events[0], { type: "turn_start", origin: "terminal", prompt: "列出当前目录" });
  assert.deepEqual(events[1], { type: "activity", source: "main", kind: "tool", tool: "Bash", text: "ls -la" });
  assert.deepEqual(events[3], { type: "turn_end", status: "ok", reply: "目录里只有 a.txt" });
  await cli.appendTranscript(ID, lines.slice(9, 13));               // 接口出错的一轮，加上停止之后补记的两行
  const end = await until(events, "turn_end", 2);
  assert.equal(end.status, "error");
  assert.ok(end.error?.startsWith("API Error"));
  await sleep(30);
  assert.deepEqual(types(events).slice(4), ["turn_start", "turn_end"]);   // 「结果未知」的工具结果和 No response requested. 不产生任何事件
});

test("bg-session: status changes reconcile turns", async (t) => {
  const h = await home(t);
  const cli = new FakeCli(h);
  const lines = await sample();
  await cli.appendTranscript(ID, lines.slice(0, 2));
  cli.rows = [row({ listed: true, status: "idle" })];
  const session = new BgSession(fast(cli, h), ID);
  t.after(() => session.close());
  const events = collect(session);
  session.setPolling(true);
  // busy 而记录里还没有用户消息：先开一轮空指令的，用户消息到了再补
  cli.setStatus(ID, "busy");
  assert.deepEqual(await until(events, "turn_start"), { type: "turn_start", origin: "terminal", prompt: "" });
  await cli.appendTranscript(ID, [userLine("u-t1", "电脑上让它列目录")]);
  assert.deepEqual(await until(events, "turn_prompt"), { type: "turn_prompt", prompt: "电脑上让它列目录" });
  // waiting：问题取记录里的（先让跟读读到这条提问，再变 waiting）
  await cli.appendTranscript(ID, [lines[15]]);                      // AskUserQuestion：茶还是咖啡？
  await sleep(30);
  cli.setStatus(ID, "waiting");
  assert.deepEqual(await until(events, "waiting"), { type: "waiting", question: "茶还是咖啡？" });
  // 一轮进行中从 busy 变 idle：被打断
  cli.setStatus(ID, "busy");
  await sleep(80);
  cli.setStatus(ID, "idle");
  assert.deepEqual(await until(events, "turn_end"), { type: "turn_end", status: "interrupted" });
  // 新的一轮、记录里没有问题：兜底文字
  cli.setStatus(ID, "busy");
  await until(events, "turn_start", 2);
  cli.setStatus(ID, "waiting");
  assert.deepEqual(await until(events, "waiting", 2), { type: "waiting", question: WAITING_FALLBACK_QUESTION });
  // 一轮进行中连续两次轮询都不在列表里
  cli.setStatus(ID, "busy");
  await sleep(80);
  cli.rows[0].listed = false;
  const end = await until(events, "turn_end", 2);
  assert.equal(end.status, "error");
  assert.ok(end.error?.includes("claude rm 500cdf9a"));
});

test("bg-session: adopts a running glasses turn at start", async (t) => {
  const h = await home(t);
  const cli = new FakeCli(h);
  const lines = await sample();
  await cli.appendTranscript(ID, [...lines.slice(0, 2), userLine("u-a1", withHudPrefix("列出文件"))]);
  cli.rows = [row({ listed: true, status: "busy" })];
  const session = new BgSession(fast(cli, h), ID);
  t.after(() => session.close());
  const events = collect(session);
  session.setPolling(true);
  const first = await until(events, "turn_start");
  assert.equal(events[0], first);
  assert.deepEqual(first, { type: "turn_start", origin: "glasses", prompt: "列出文件" });
});

test("bg-session: send rejects when a command times out", async (t) => {
  const h = await home(t);
  const cli = new FakeCli(h);
  cli.rows = [row({ listed: true, status: "idle" })];
  const session = new BgSession(fast(cli, h), ID);
  t.after(() => session.close());
  const events = collect(session);
  cli.hangOn = (args) => args[0] === "--bg";
  await assert.rejects(session.send("你好"), (e: unknown) => isSessionError(e, "session_unavailable"));
  assert.deepEqual(types(events), []);
  cli.hangOn = null;
  await session.send("你好");
  assert.deepEqual(types(events), ["session", "turn_start"]);
});

test("bg-session: one absent poll does not end a turn, two in a row do", async (t) => {
  const h = await home(t);
  const cli = new FakeCli(h);
  cli.rows = [row({ listed: true, status: "idle" })];
  const session = new BgSession(fast(cli, h), ID);
  t.after(() => session.close());
  const events = collect(session);
  await session.send("你好");
  session.setPolling(true);
  await sleep(60);
  cli.dropListings = 1;                                             // 单次抖动
  await sleep(120);                                                 // 几个轮询周期
  assert.equal(types(events).includes("turn_end"), false);
  cli.rows[0].listed = false;
  const end = await until(events, "turn_end");
  assert.equal(end.status, "error");
  assert.ok(end.error?.includes("claude rm 500cdf9a"));
});

test("bg-session: an unreadable list is retried, and only repeated failure is fatal", async (t) => {
  const h = await home(t);
  const cli = new FakeCli(h);
  cli.rows = [row({ listed: true, status: "idle" })];
  const session = new BgSession(fast(cli, h), ID);
  t.after(() => session.close());
  const events = collect(session);
  cli.badListings = 1;
  await session.send("你好");
  assert.deepEqual(argsOf(cli).slice(0, 2), [["agents", "--json"], ["agents", "--json"]]);
  session.setPolling(true);
  await sleep(60);
  cli.badListings = 1;
  await sleep(120);
  assert.equal(types(events).includes("fatal"), false);
  cli.agentsOutput = "<html>";
  const fatal = await until(events, "fatal");
  assert.ok(fatal.error.includes("JSON"));
  const count = argsOf(cli).length;
  await sleep(100);
  assert.equal(argsOf(cli).length, count);                          // fatal 之后轮询停了
});

test("bg-session: polling runs only while a client is connected or a glasses turn is open", async (t) => {
  const h = await home(t);
  const cli = new FakeCli(h);
  const lines = await sample();
  await cli.appendTranscript(ID, lines.slice(0, 2));
  cli.rows = [row({ listed: true, status: "idle" })];
  const session = new BgSession(fast(cli, h), ID);
  t.after(() => session.close());
  const events = collect(session);
  session.setPolling(false);
  await sleep(100);
  assert.equal(argsOf(cli).length, 0);
  session.setPolling(true);
  await waitFor(() => argsOf(cli).length >= 2, 100);
  session.setPolling(false);
  await session.send("你好");
  const during = argsOf(cli).length;
  await sleep(100);
  assert.ok(argsOf(cli).length > during);                           // 这一轮结束之前仍然在查
  await cli.appendTranscript(ID, [lines[5], lines[7]]);             // 最终回复、turn_duration
  await until(events, "turn_end");
  await sleep(100);
  const after = argsOf(cli).length;
  await sleep(100);
  assert.equal(argsOf(cli).length, after);                          // turn_end 之后就停了
});

test("bg-session: a --worktree conversation gets hints without claude rm", async (t) => {
  const h = await home(t);
  const cli = new FakeCli(h);
  cli.neverLists = true;
  cli.rows = [row({ savedOptions: ["--worktree"] })];
  let session = new BgSession(fast(cli, h), ID);
  t.after(() => session.close());
  await assert.rejects(session.send("你好"), (e: unknown) => isSessionError(e, "session_unavailable") && e.notice === WORKTREE_SETTINGS_LOST_MESSAGE);
  await session.close();
  cli.neverLists = false;
  cli.rows = [row({ listed: true, status: "idle", savedOptions: ["--worktree"] })];
  session = new BgSession(fast(cli, h), ID);
  t.after(() => session.close());
  const events = collect(session);
  await session.send("你好");
  session.setPolling(true);
  await sleep(60);
  cli.rows[0].listed = false;
  const end = await until(events, "turn_end");                     // 过了 endGraceMs 才按查状态结束
  assert.equal(end.status, "error");
  assert.equal(end.error, WORKTREE_VANISHED_ERROR);
  // 唤醒时出现副本：只 stop，不 rm（rm 会删掉工作树）
  await session.close();
  cli.calls.length = 0;
  cli.rows = [row({ listed: true, status: "idle", savedOptions: ["--worktree"] })];
  cli.dropListings = 2;
  session = new BgSession(fast(cli, h), ID, { shortId: SID, savedOptions: ["--worktree"] });
  t.after(() => session.close());
  await session.send("你好");
  const args = argsOf(cli);
  assert.ok(args.some((a) => same(a, ["stop", "c0ffee01"])));
  assert.deepEqual(args.filter((a) => a[0] === "rm"), []);
  assert.equal(session.shortId, SID);
});

test("bg-session: a normal end is not reported as interrupted when idle is seen first", async (t) => {
  const h = await home(t);
  const cli = new FakeCli(h);
  const lines = await sample();
  await cli.appendTranscript(ID, lines.slice(0, 2));
  cli.rows = [row({ listed: true, status: "idle" })];
  // 中继自己唤醒后 5 秒内 idle 本来就不作数：发完指令把时钟拨过这 5 秒，再看周期查状态先于跟读看到 idle 的情形
  let offset = 0;
  const clock = (): number => Date.now() + offset;
  let session = new BgSession({ ...fast(cli, h), endGraceMs: 200, now: clock }, ID);
  t.after(() => session.close());
  let events = collect(session);
  await session.send("你好");
  offset = 6000;
  let before = argsOf(cli).length;
  cli.setStatus(ID, "idle");
  await waitFor(() => argsOf(cli).length > before);                // 有一次查询读到了 idle
  assert.equal(events.some((e) => e.type === "turn_end"), false);  // 先不结束，等跟读确认
  await cli.appendTranscript(ID, [lines[5], lines[7]]);            // end_turn 的助手行、turn_duration，都在宽限之内
  assert.deepEqual(await until(events, "turn_end"), { type: "turn_end", status: "ok", reply: "目录里只有 a.txt" });
  await sleep(100);
  assert.deepEqual(events.filter((e) => e.type === "turn_end").map((e) => e.type === "turn_end" && e.status), ["ok"]);
  // 对照：置 idle 之后什么都不追加，查到的当下不结束，过了 endGraceMs（60）才收到 interrupted
  await session.close();
  await sleep(30);                                                 // 上一个会话的轮询停下
  cli.rows = [row({ listed: true, status: "idle" })];
  offset = 0;
  session = new BgSession({ ...fast(cli, h), now: clock }, ID);
  t.after(() => session.close());
  events = collect(session);
  await session.send("你好");
  offset = 6000;
  before = argsOf(cli).length;
  cli.setStatus(ID, "idle");
  await waitFor(() => argsOf(cli).length > before);
  const readAt = Date.now();                                       // 读到 idle 之后不到 10 毫秒（waitFor 的步长）
  assert.equal(events.some((e) => e.type === "turn_end"), false);  // 查到的当下不结束
  const late = await until(events, "turn_end");
  assert.equal(late.status, "interrupted");
  assert.ok(Date.now() - readAt >= 50);                            // 过了宽限才来：扣掉 waitFor 的步长
});

test("bg-session: selfCheck reads the version and names what is missing", async (t) => {
  const h = await home(t);
  const good = new FakeCli(h);
  assert.deepEqual(await selfCheck(good.run, h), { ok: true, version: "2.1.358", problems: [] });
  const bad = new FakeCli(h);
  bad.versionOutput = "no version here\n";
  bad.helpText = "Usage: claude\n  attach <id|name>\n  agents [options]\n";   // 去掉了 --bg 那一行
  const result = await selfCheck(bad.run, h);
  assert.equal(result.ok, false);
  assert.equal(result.version, null);
  assert.equal(result.problems.length, 2);
  assert.ok(result.problems.some((p) => p.includes("--bg")));
  assert.ok(result.problems.some((p) => p.includes("版本")));
  assert.equal(result.problems.some((p) => p.includes("attach") || p.includes("agents")), false);
  bad.hangOn = (args) => args[0] === "--help";
  const slow = await selfCheck(bad.run, h);
  assert.equal(slow.problems.some((p) => p.includes("claude --help") && p.includes("30 秒")), true);
  const missing: Runner = () => Promise.reject(Object.assign(new Error("spawn claude ENOENT"), { code: "ENOENT" }));
  const gone = await selfCheck(missing, h);
  assert.deepEqual(gone.problems, ["找不到 claude 可执行文件。用 --claude-path 指定 claude.exe 的完整路径"]);
});

// 列表读取的闸门：放行之前每次 agents --json 都等着
function gate(): { promise: Promise<void>; open: () => void } {
  const held = Promise.withResolvers<void>();
  return { promise: held.promise, open: () => held.resolve() };
}
const listings = (cli: FakeCli): number => argsOf(cli).filter((a) => same(a, ["agents", "--json"])).length;

test("bg-session: polling continues after an interrupt and after a failed send that overlap a read", async (t) => {
  const h = await home(t);
  const cli = new FakeCli(h);
  const lines = await sample();
  await cli.appendTranscript(ID, lines.slice(0, 2));
  cli.rows = [row({ listed: true, status: "idle" })];
  const session = new BgSession(fast(cli, h), ID);
  t.after(() => session.close());
  await session.send("你好");
  session.setPolling(true);
  // 打断：周期查状态正卡在读列表上，打断自己的 waitStopped 也要读列表
  let held = gate();
  cli.listGate = held.promise;
  await waitFor(() => cli.pendingListings > 0);
  const interrupting = session.interrupt();
  await waitFor(() => cli.pendingListings >= 2);
  held.open();
  await interrupting;
  await sleep(100);
  const afterInterrupt = listings(cli);
  await sleep(100);
  assert.ok(listings(cli) > afterInterrupt);                      // 打断之后轮询还在查
  // 发指令失败（没有一轮、对话 busy）：同样卡在一次读上
  cli.rows = [row({ listed: true, status: "busy" })];
  held = gate();
  cli.listGate = held.promise;
  await waitFor(() => cli.pendingListings > 0);
  const sending = session.send("你好");
  await waitFor(() => cli.pendingListings >= 2);
  held.open();
  await assert.rejects(sending, (e: unknown) => isSessionError(e, "busy"));
  await sleep(100);
  const afterSend = listings(cli);
  await sleep(100);
  assert.ok(listings(cli) > afterSend);                           // 发指令失败之后轮询还在查
});

test("bg-session: the relay's own user line read during the wake does not open a turn before session", async (t) => {
  const h = await home(t);
  const cli = new FakeCli(h);
  const lines = await sample();
  await cli.appendTranscript(ID, lines.slice(0, 2));              // 跟读从构造起就在跑
  cli.rows = [row({ listed: true, status: "idle" })];
  cli.wakeStatusDelayMs = 200;                                    // 真的 CLI：唤醒之后 status 先空好一会儿
  const session = new BgSession({ ...fast(cli, h), settleMs: 1500 }, ID);
  t.after(() => session.close());
  const events = collect(session);
  await sleep(30);                                                // 跟读的第一遍扫完
  await session.send("你好");
  await sleep(50);
  assert.deepEqual(events.slice(0, 2), [{ type: "session", sessionId: ID, shortId: SID, resumed: true }, { type: "turn_start", origin: "glasses", prompt: "你好" }]);
  assert.deepEqual(types(events), ["session", "turn_start"]);     // 前后没有 turn_end，也没有第二个 turn_start 或 turn_prompt
});

test("bg-session: a printed short id that is not the expected one is checked against the list before rm", async (t) => {
  const h = await home(t);
  const cli = new FakeCli(h);
  // 其一：选中的对话重新登记之后换了短 id → 记下新的短 id，当作正常唤醒
  cli.rows = [row()];
  cli.wakeAs = { id: "0feeb001", sessionId: ID };
  let session = new BgSession(fast(cli, h), ID, { shortId: SID });
  t.after(() => session.close());
  await session.send("你好");
  assert.deepEqual(argsOf(cli).filter((a) => a[0] === "rm"), []);
  assert.equal(session.shortId, "0feeb001");
  await session.close();
  // 其二：别的会话 → stop、rm，send 拒绝；对 SID 没有执行过 rm
  cli.calls.length = 0;
  cli.rows = [row()];
  cli.wakeAs = { id: "c0ffee01", sessionId: cli.newSessionId };
  session = new BgSession(fast(cli, h), ID, { shortId: SID });
  t.after(() => session.close());
  await assert.rejects(session.send("你好"), (e: unknown) => isSessionError(e, "session_unavailable"));
  let args = argsOf(cli);
  assert.ok(args.some((a) => same(a, ["stop", "c0ffee01"])) && args.some((a) => same(a, ["rm", "c0ffee01"])));
  assert.equal(args.some((a) => a[0] === "rm" && a[1] === SID), false);
  await session.close();
  // 其三：列表里找不到这一行 → 只 stop、不 rm，确认窗口决定（这里起不来）
  cli.calls.length = 0;
  cli.rows = [row()];
  cli.wakeAs = { id: "c0ffee01", sessionId: null };
  session = new BgSession(fast(cli, h), ID, { shortId: SID });
  t.after(() => session.close());
  await assert.rejects(session.send("你好"), (e: unknown) => isSessionError(e, "session_unavailable"));
  args = argsOf(cli);
  assert.ok(args.some((a) => same(a, ["stop", "c0ffee01"])));
  assert.deepEqual(args.filter((a) => a[0] === "rm"), []);
  await session.close();
  // putInBackground 的同一个分支（已停止的对话，短 id 取自 --all）
  cli.calls.length = 0;
  cli.rows = [row()];
  cli.wakeAs = { id: "0feeb001", sessionId: ID };
  assert.deepEqual(await putInBackground(fast(cli, h), ID), { shortId: "0feeb001", savedOptions: [] });
  assert.deepEqual(argsOf(cli).filter((a) => a[0] === "rm"), []);
  cli.calls.length = 0;
  cli.rows = [row()];
  cli.wakeAs = { id: "c0ffee01", sessionId: cli.newSessionId };
  await assert.rejects(putInBackground(fast(cli, h), ID), (e: unknown) => isSessionError(e, "session_unavailable"));
  args = argsOf(cli);
  assert.ok(args.some((a) => same(a, ["rm", "c0ffee01"])));
  assert.equal(args.some((a) => a[0] === "rm" && a[1] === SID), false);
  cli.calls.length = 0;
  cli.rows = [row()];
  cli.wakeAs = { id: "c0ffee01", sessionId: null };
  await assert.rejects(putInBackground(fast(cli, h), ID), (e: unknown) => isSessionError(e, "session_unavailable"));
  args = argsOf(cli);
  assert.ok(args.some((a) => same(a, ["stop", "c0ffee01"])));
  assert.deepEqual(args.filter((a) => a[0] === "rm"), []);
});

test("bg-session: a desk prompt inside the grace opens the new turn instead of being swallowed", async (t) => {
  const h = await home(t);
  const cli = new FakeCli(h);
  const lines = await sample();
  await cli.appendTranscript(ID, lines.slice(0, 2));
  cli.rows = [row({ listed: true, status: "idle" })];
  const session = new BgSession({ ...fast(cli, h), endGraceMs: 400 }, ID);
  t.after(() => session.close());
  const events = collect(session);
  session.setPolling(true);
  cli.setStatus(ID, "busy");                                      // 电脑上开始了一轮，指令原文还没到
  await until(events, "turn_start");
  const before = argsOf(cli).length;
  cli.setStatus(ID, "idle");                                      // 被打断了
  await waitFor(() => argsOf(cli).length > before);               // 周期查状态看到了，开始等确认
  await cli.appendTranscript(ID, [lines[11], lines[12], userLine("u-t9", "再来一次，换个办法")]);   // 结果未知的工具结果、No response requested.、新的用户消息
  assert.deepEqual(await until(events, "turn_end"), { type: "turn_end", status: "interrupted" });
  assert.deepEqual(await until(events, "turn_start", 2), { type: "turn_start", origin: "terminal", prompt: "再来一次，换个办法" });
  await sleep(450);                                               // 过了宽限
  assert.equal(events.some((e) => e.type === "turn_prompt" && e.prompt === RESUME_PROMPT_LABEL), false);
});

test("bg-session: a conversation already waiting at start is shown as waiting", async (t) => {
  const h = await home(t);
  const cli = new FakeCli(h);
  const lines = await sample();
  await cli.appendTranscript(ID, [...lines.slice(0, 2), userLine("u-w1", "帮我订杯饮料")]);
  cli.rows = [row({ listed: true, status: "waiting" })];
  const session = new BgSession(fast(cli, h), ID, { shortId: SID });
  t.after(() => session.close());
  const events = collect(session);
  session.setPolling(true);
  assert.deepEqual(await until(events, "turn_start"), { type: "turn_start", origin: "terminal", prompt: "帮我订杯饮料" });
  assert.deepEqual(await until(events, "waiting"), { type: "waiting", question: WAITING_FALLBACK_QUESTION });
  assert.deepEqual(types(events), ["turn_start", "waiting"]);
});

test("bg-session: close() wakes the poll loop out of its pause and clears the timer, so nothing of the session keeps the process alive", async (t) => {
  const h = await home(t);
  const timeouts = (): number => process.getActiveResourcesInfo().filter((r) => r === "Timeout").length;
  await waitFor(() => timeouts() === 0, 5000);                          // 前面的测试留下的计时器（最长 20 毫秒）先到期，断言才只看这个会话的
  const cli = new FakeCli(h);
  cli.rows = [row({ listed: true, status: "idle" })];
  const session = new BgSession({ ...fast(cli, h), pollIdleMs: 2000 }, ID);   // 默认的 sleep；空闲时隔 2 秒再查
  t.after(() => session.close());
  session.setPolling(true);
  await waitFor(() => argsOf(cli).some((a) => a[0] === "agents"));     // 第一次查状态已经发出
  await sleep(20);                                                      // 查完，循环进入间隔的等待（计时器 2 秒）
  await session.close();
  await sleep(20);                                                      // 让循环从等待里回来、退出
  assert.equal(timeouts(), 0);                                          // 间隔的计时器清掉了（记录文件还没有时的那个 2 秒重试计时器也一样）
});

test("bg-session: the Esc marker closes the open turn once when a poll saw idle first, and opens no turn of its own", async (t) => {
  const h = await home(t);
  const cli = new FakeCli(h);
  const lines = await sample();
  await cli.appendTranscript(ID, lines.slice(0, 2));
  cli.rows = [row({ listed: true, status: "idle" })];
  const session = new BgSession({ ...fast(cli, h), endGraceMs: 400 }, ID);
  t.after(() => session.close());
  const events = collect(session);
  session.setPolling(true);
  cli.setStatus(ID, "busy");                                      // 电脑上开始了一轮
  await until(events, "turn_start");
  await cli.appendTranscript(ID, [userLine("u-i1", "电脑上让它列目录")]);
  await until(events, "turn_prompt");
  const before = argsOf(cli).length;
  cli.setStatus(ID, "idle");                                      // 接入的终端里按了 Esc：周期查状态先看到 idle，开始等跟读确认
  await waitFor(() => argsOf(cli).length > before);
  await cli.appendTranscript(ID, [interruptLine("u-i2", "a-i1")]);   // 记录里的标记随后才到
  assert.deepEqual(await until(events, "turn_end"), { type: "turn_end", status: "interrupted" });
  await sleep(450);                                               // 过了宽限
  assert.deepEqual(types(events), ["turn_start", "turn_prompt", "turn_end"]);   // 只结束一次；标记不是指令，不开一轮
});

test("bg-session: the Esc marker ends the turn at once, and the idle polls that follow add nothing", async (t) => {
  const h = await home(t);
  const cli = new FakeCli(h);
  const lines = await sample();
  await cli.appendTranscript(ID, lines.slice(0, 2));
  cli.rows = [row({ listed: true, status: "busy" })];
  const session = new BgSession({ ...fast(cli, h), endGraceMs: 400 }, ID);
  t.after(() => session.close());
  const events = collect(session);
  session.setPolling(true);
  await until(events, "turn_start");                              // 认领到电脑上的一轮
  await cli.appendTranscript(ID, [userLine("u-i3", "电脑上让它列目录"), interruptLine("u-i4", "a-i3")]);
  assert.deepEqual(await until(events, "turn_prompt"), { type: "turn_prompt", prompt: "电脑上让它列目录" });
  assert.deepEqual(await until(events, "turn_end"), { type: "turn_end", status: "interrupted" });   // 等到的是立刻的那一次，不是宽限之后按查状态收掉的
  const before = argsOf(cli).length;
  cli.setStatus(ID, "idle");                                      // 查状态这才看到 idle
  await waitFor(() => argsOf(cli).length > before);
  await sleep(450);
  assert.deepEqual(types(events), ["turn_start", "turn_prompt", "turn_end"]);
});

// 标记之后状态还是 busy 的那一段时间（2026-12-24 复审复现）：标记收掉一轮，翻转之前发出去的那次查状态带回来 busy，没有一轮开着
const listingsOf = (cli: FakeCli): number => argsOf(cli).filter((a) => same(a, ["agents", "--json"])).length;

test("bg-session: a busy read that lags behind the Esc marker adopts nothing, and the idle after it ends nothing", async (t) => {
  const h = await home(t);
  const cli = new FakeCli(h);
  const lines = await sample();
  await cli.appendTranscript(ID, lines.slice(0, 2));
  cli.rows = [row({ listed: true, status: "busy" })];
  const session = new BgSession({ ...fast(cli, h), endGraceMs: 400 }, ID);
  t.after(() => session.close());
  const events = collect(session);
  session.setPolling(true);
  await until(events, "turn_start");
  await cli.appendTranscript(ID, [userLine("u-q1", "电脑上让它列目录"), interruptLine("u-q2", "a-q1")]);
  await until(events, "turn_end");
  const seen = listingsOf(cli);
  await waitFor(() => listingsOf(cli) >= seen + 2);                // 之后至少两次读到 busy，都没有一轮开着
  assert.deepEqual(types(events), ["turn_start", "turn_prompt", "turn_end"]);   // 没有多出一轮「接续上一轮」的空一轮
  cli.setStatus(ID, "idle");
  await sleep(450);                                               // 过了宽限
  assert.deepEqual(types(events), ["turn_start", "turn_prompt", "turn_end"]);   // idle 什么都不收：一次 turn_end，没有第二个 turn_start
});

test("bg-session: a desk prompt typed inside the quiet window after the Esc marker still opens its turn at once", async (t) => {
  const h = await home(t);
  const cli = new FakeCli(h);
  const lines = await sample();
  await cli.appendTranscript(ID, lines.slice(0, 2));
  cli.rows = [row({ listed: true, status: "busy" })];
  const session = new BgSession(fast(cli, h), ID);
  t.after(() => session.close());
  const events = collect(session);
  session.setPolling(true);
  await until(events, "turn_start");
  await cli.appendTranscript(ID, [userLine("u-q3", "电脑上让它列目录"), interruptLine("u-q4", "a-q3")]);
  await until(events, "turn_end");
  const seen = listingsOf(cli);
  await waitFor(() => listingsOf(cli) >= seen + 1);                // 窗口之内查到过 busy，没有认领
  await cli.appendTranscript(ID, [userLine("u-q5", "换个办法再来")]);
  assert.deepEqual(await until(events, "turn_start", 2), { type: "turn_start", origin: "terminal", prompt: "换个办法再来" });   // 用户文字照常开一轮，带指令原文
  assert.equal(events.some((e) => e.type === "turn_prompt" && e.prompt === "换个办法再来"), false);
});

test("bg-session: busy adopts a turn again once the quiet window after the Esc marker is over", async (t) => {
  const h = await home(t);
  const cli = new FakeCli(h);
  const lines = await sample();
  await cli.appendTranscript(ID, lines.slice(0, 2));
  cli.rows = [row({ listed: true, status: "busy" })];
  let offset = 0;
  const clock = (): number => Date.now() + offset;
  const session = new BgSession({ ...fast(cli, h), now: clock }, ID);
  t.after(() => session.close());
  const events = collect(session);
  session.setPolling(true);
  await until(events, "turn_start");
  await cli.appendTranscript(ID, [userLine("u-q6", "电脑上让它列目录"), interruptLine("u-q7", "a-q6")]);
  await until(events, "turn_end");
  const seen = listingsOf(cli);
  await waitFor(() => listingsOf(cli) >= seen + 1);
  assert.equal(events.filter((e) => e.type === "turn_start").length, 1);   // 窗口之内不认领
  offset = 6000;                                                 // 窗口过了（时长同 WAKE_QUIET_MS）
  assert.deepEqual(await until(events, "turn_start", 2), { type: "turn_start", origin: "terminal", prompt: "" });   // 照旧认领，指令原文等记录来补
});

test("bg-session: a desk line that is nothing but harness blocks counts as an unknown prompt and gets the late label", async (t) => {
  const h = await home(t);
  const cli = new FakeCli(h);
  const lines = await sample();
  await cli.appendTranscript(ID, lines.slice(0, 2));
  cli.rows = [row({ listed: true, status: "idle" })];
  let offset = 0;
  const session = new BgSession({ ...fast(cli, h), now: () => Date.now() + offset }, ID);
  t.after(() => session.close());
  const events = collect(session);
  await sleep(30);
  await cli.appendTranscript(ID, [userLine("u-q8", "<command-message>caveman:ultracave</command-message>\n<command-name>/caveman:ultracave</command-name>\n<command-args></command-args>")]);
  assert.deepEqual(await until(events, "turn_start"), { type: "turn_start", origin: "terminal", prompt: "" });
  offset = 6000;                                                 // 过了 PROMPT_WAIT_MS
  await cli.appendTranscript(ID, [lines[5]]);                     // 随便一块新内容：每次输入都先看要不要补标签
  assert.deepEqual(await until(events, "turn_prompt"), { type: "turn_prompt", prompt: RESUME_PROMPT_LABEL });   // 终端和眼镜都写「接续上一轮」
});

test("bg-session: a desk prompt typed right after the Esc opens the next turn with its own text", async (t) => {
  const h = await home(t);
  const cli = new FakeCli(h);
  const lines = await sample();
  await cli.appendTranscript(ID, lines.slice(0, 2));
  cli.rows = [row({ listed: true, status: "idle" })];
  const session = new BgSession({ ...fast(cli, h), endGraceMs: 2000, tailIntervalMs: 100 }, ID);   // 跟读慢一点：两行同一批到
  t.after(() => session.close());
  const events = collect(session);
  session.setPolling(true);
  cli.setStatus(ID, "busy");
  await until(events, "turn_start");
  await cli.appendTranscript(ID, [userLine("u-i5", "电脑上让它列目录")]);
  await until(events, "turn_prompt");
  // 其一：查状态先看到 idle（等确认），标记和新的用户文字同一批到
  let before = argsOf(cli).length;
  cli.setStatus(ID, "idle");
  await waitFor(() => argsOf(cli).length > before);
  cli.setStatus(ID, "busy");                                      // 新的一轮马上开始
  await cli.appendTranscript(ID, [interruptLine("u-i6", "a-i5"), userLine("u-i7", "换个办法再来")]);
  assert.deepEqual(await until(events, "turn_end"), { type: "turn_end", status: "interrupted" });
  assert.deepEqual(await until(events, "turn_start", 2), { type: "turn_start", origin: "terminal", prompt: "换个办法再来" });
  // 其二：标记先到一批，新的用户文字晚一批；中间状态是 idle
  before = argsOf(cli).length;
  cli.setStatus(ID, "idle");
  await waitFor(() => argsOf(cli).length > before);
  await cli.appendTranscript(ID, [interruptLine("u-i8", "a-i7")]);
  assert.deepEqual(await until(events, "turn_end", 2), { type: "turn_end", status: "interrupted" });
  await cli.appendTranscript(ID, [userLine("u-i9", "第三次")]);
  assert.deepEqual(await until(events, "turn_start", 3), { type: "turn_start", origin: "terminal", prompt: "第三次" });
  await sleep(100);
  assert.deepEqual(types(events), ["turn_start", "turn_prompt", "turn_end", "turn_start", "turn_end", "turn_start"]);
});

test("bg-session: in a conversation taken in a terminal, the Esc marker still closes the open turn", async (t) => {
  const h = await home(t);
  const cli = new FakeCli(h);
  const lines = await sample();
  await cli.appendTranscript(ID, [...lines.slice(0, 2), userLine("u-i10", "电脑上让它列目录")]);
  cli.rows = [row({ listed: true, status: "busy" })];
  const session = new BgSession(fast(cli, h), ID);
  t.after(() => session.close());
  const events = collect(session);
  session.setPolling(true);
  assert.deepEqual(await until(events, "turn_start"), { type: "turn_start", origin: "terminal", prompt: "电脑上让它列目录" });
  cli.rows.push({ ...row({ listed: true, status: "busy" }), kind: "interactive", id: null });   // 有人在终端里直接打开了这条对话
  await sleep(100);
  assert.deepEqual(types(events), ["turn_start"]);                  // taken：查状态不动开着的一轮
  await cli.appendTranscript(ID, [interruptLine("u-i11", "a-i10")]);
  assert.deepEqual(await until(events, "turn_end"), { type: "turn_end", status: "interrupted" });
});

test("bg-session: a desk line that carries task-notification blocks shows the typed text as its prompt", async (t) => {
  const h = await home(t);
  const cli = new FakeCli(h);
  const lines = await sample();
  // 电脑上输入的一行，前面先有两个 task-notification（2026-12-24 实测：state 帧的 turn.prompt 以 <task-notification> 开头）
  const notified = "<task-notification>后台任务 1 已完成</task-notification>\n<task-notification>后台任务 2 已完成</task-notification>\n\n列出文件";
  await cli.appendTranscript(ID, lines.slice(0, 2));
  cli.rows = [row({ listed: true, status: "idle" })];
  let session = new BgSession(fast(cli, h), ID);
  t.after(() => session.close());
  let events = collect(session);
  await sleep(30);                                                 // 跟读的第一遍扫完
  await cli.appendTranscript(ID, [userLine("u-n1", notified)]);
  assert.deepEqual(await until(events, "turn_start"), { type: "turn_start", origin: "terminal", prompt: "列出文件" });
  await session.close();
  await sleep(30);                                                 // 上一个会话的跟读停下
  // 认领构造时已经在跑的那一轮：指令原文是最后一条用户文字，同样去掉前面的块
  await cli.appendTranscript(ID, [userLine("u-n2", notified)]);
  cli.rows = [row({ listed: true, status: "busy" })];
  session = new BgSession(fast(cli, h), ID);
  t.after(() => session.close());
  events = collect(session);
  session.setPolling(true);
  assert.deepEqual(await until(events, "turn_start"), { type: "turn_start", origin: "terminal", prompt: "列出文件" });
});
