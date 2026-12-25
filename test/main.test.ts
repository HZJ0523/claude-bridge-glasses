import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { chmod, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { createServer, type AddressInfo } from "node:net";
import path from "node:path";
import { sleep, waitFor } from "./helpers/wait.ts";
import { connect } from "../client/mock-client.ts";
import { FakeCli, type FakeRow } from "./helpers/fake-cli.ts";
import { HUD_PREFIX } from "../src/claude/transcript.ts";
import { RESUMED_NOTICE } from "../src/bridge.ts";
import { readState, writeState } from "../src/store.ts";
import { main, type MainDeps, type MainIO } from "../src/main.ts";

const ID = "500cdf9a-7461-41ae-aeb4-73d79b3cc2a5";
const SID = "500cdf9a";
const row = (o: Partial<FakeRow> = {}): FakeRow => ({ id: SID, sessionId: ID, cwd: "C:\\tmp", kind: "background", name: null, status: null, state: null, listed: false, ...o });
const TITLE_LINE = JSON.stringify({ type: "ai-title", aiTitle: "示例对话" });
const USER_LINE = JSON.stringify({ type: "user", isSidechain: false, uuid: "u1", cwd: "C:\\tmp", origin: { kind: "human" }, message: { role: "user", content: "你好" }, permissionMode: "auto" });
const listenUrl = (lines: string[]) => lines.find((l) => l.startsWith("监听："))!.slice("监听：".length).trim();

type Harness = Awaited<ReturnType<typeof harness>>;
async function harness(t: TestContext, argv: string[], env: NodeJS.ProcessEnv = {}) {
  const home = await mkdtemp(path.join(tmpdir(), "cb-main-"));
  const root = await mkdtemp(path.join(tmpdir(), "cb-main-root-"));
  const stopRelay: Array<() => Promise<void>> = [];
  // after 钩子按登记的顺序执行：先关这个测试启动的中继（断言失败时也关，不然测试进程退不出去），再删目录
  t.after(async () => { for (const stop of stopRelay) await stop(); });
  t.after(() => rm(home, { recursive: true, force: true }));
  t.after(() => rm(root, { recursive: true, force: true }));
  const cli = new FakeCli(home);
  const lines: string[] = [];
  const stateDir = path.join(root, "state");
  const io: MainIO = { isTTY: false, write: (s) => { lines.push(s); }, readLine: async () => "" };
  const deps: MainDeps = { env, home, projectRoot: root, run: cli.run };
  const base = ["--host", "127.0.0.1", "--port", "0", "--state-dir", stateDir];
  return {
    cli, lines, stateDir, base, stopRelay,
    argv: [...base, "--cwd", tmpdir(), ...argv],   // cwd 和 session 都给了，所以不会进入选择器
    io, deps, text: () => lines.join("\n"),
  };
}
function startStoppable(h: Harness, argv: string[] = h.argv, io: MainIO = h.io) {   // 启动一个会被 Ctrl+C 结束的中继
  let sigint = (): void => {};
  const running = main(argv, io, { ...h.deps, onSigint: (handler) => { sigint = handler; } });
  h.stopRelay.push(async () => { sigint(); await running.catch(() => {}); });
  return { running, stop: () => sigint() };
}

test("main: non-interactive start needs cwd and session", async (t) => {
  const h = await harness(t, []);
  const code = await main(h.base, h.io, h.deps);   // 没给 --cwd 和 --session
  assert.equal(code, 2);
  assert.match(h.text(), /--cwd/);
});

test("main: a terminal start picks the directory and the conversation through the picker", async (t) => {
  const h = await harness(t, []);
  h.cli.rows = [row({ savedOptions: ["--model"] })];
  await h.cli.appendTranscript(ID, [TITLE_LINE, USER_LINE]);
  const { running, stop } = startStoppable(h, [...h.base, "--token", "e".repeat(64)], { ...h.io, isTTY: true });
  await waitFor(() => h.lines.some((l) => l.startsWith("监听：")));
  assert.match(h.text(), /工作目录：C:\\tmp/);                     // 每次都直接回车：第一个目录
  const c = await connect(listenUrl(h.lines), "e".repeat(64));
  assert.equal(c.frames[0].type === "welcome" && c.frames[0].session.id, SID);   // 第一条对话
  await c.close();
  stop();
  assert.equal(await running, 0);
});

test("main: a failed self-check exits 1 before touching any conversation", async (t) => {
  const h = await harness(t, ["--session", ID]);
  h.cli.helpText = "--resume [value]\n";                // 帮助文字里没有需要的子命令
  assert.equal(await main(h.argv, h.io, h.deps), 1);
  assert.match(h.text(), /attach/);
  assert.equal(h.cli.calls.some((c) => c.args[0] === "--bg"), false);
});

test("main: an unverified version only warns", async (t) => {
  const h = await harness(t, ["--session", ID]);
  h.cli.versionOutput = "2.1.340 (claude-code)\n";
  h.cli.rows = [row({ savedOptions: ["--model"] })];
  await h.cli.appendTranscript(ID, [TITLE_LINE, USER_LINE]);
  const { running, stop } = startStoppable(h);
  await waitFor(() => h.lines.some((l) => l.startsWith("监听：")));
  assert.match(h.text(), /2\.1\.340/);
  stop();
  assert.equal(await running, 0);
});

test("main: puts a stopped conversation in the background and prints the attach command", async (t) => {
  const h = await harness(t, ["--session", ID, "--token", "b".repeat(64)]);
  h.cli.rows = [row({ savedOptions: ["--settings", "--model"] })];
  const dirtyTitle = JSON.stringify({ type: "ai-title", aiTitle: "\u001b[31m示例对话\u001b[0m\u202e" });   // 标题来自会话记录，可能带着终端控制字符
  await h.cli.appendTranscript(ID, [dirtyTitle, USER_LINE]);
  await writeState(h.stateDir, { cwd: tmpdir(), sessionId: "00000000-0000-4000-8000-000000000000", shortId: "00000000", title: "别的对话", savedAt: new Date().toISOString(), turnInProgress: true });   // 上次没结束的是另一条对话
  const { running, stop } = startStoppable(h);
  await waitFor(() => h.lines.some((l) => l.startsWith("监听：")));
  assert.match(h.text(), /保存的启动选项：--settings, --model/);
  assert.match(h.text(), /claude rm 500cdf9a/);
  assert.equal(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/.test(h.text().split("\n").join(" ")), false);   // 打印之前清洗过（行尾的换行不算）
  assert.equal(h.lines.some((l) => l.includes("b".repeat(64))), false);      // 配置了 token 就不打印
  assert.equal(h.text().includes("with its saved options"), false);          // 唤醒命令原始输出里的那行 note 不打印（只打印选项名，设计 6.4）
  assert.equal((await readFile(path.join(h.stateDir, "audit.jsonl"), "utf8")).includes("with its saved options"), false);   // 也不进审计
  const c = await connect(listenUrl(h.lines), "b".repeat(64));
  const hello = c.frames[0];
  assert.equal(hello.type === "welcome" && hello.session.id, SID);
  assert.equal(hello.type === "welcome" && hello.session.permissionMode, "auto");
  assert.equal(hello.type === "welcome" && hello.state.notice, undefined);   // 上次没结束的是另一条对话：不带「中继重启过」的提示
  await c.close();
  stop();
  assert.equal(await running, 0);
  assert.equal(h.lines.filter((l) => l.includes(`claude attach ${SID}`)).length, 2);   // 启动一次，退出一次
});

test("main: a conversation open elsewhere, or stale saved options, exits 1 with the reason", async (t) => {
  const taken = await harness(t, ["--session", ID]);
  taken.cli.rows = [row({ listed: true }), { ...row({ listed: true, status: "busy" }), kind: "interactive", id: null }];
  assert.equal(await main(taken.argv, taken.io, taken.deps), 1);
  assert.match(taken.text(), /\/exit/);
  const gone = await harness(t, ["--session", ID]);
  gone.cli.rows = [row({ savedOptions: ["--settings", "--model"] })];
  gone.cli.neverLists = true;     // 唤醒命令报成功，对话却从不出现在运行列表（探针问 10）
  assert.equal(await main(gone.argv, gone.io, gone.deps), 1);
  assert.match(gone.text(), /claude rm 500cdf9a/);
});

test("main: a new conversation is created by the first prompt, then the attach command and the state are written", async (t) => {
  const h = await harness(t, ["--session", "new", "--token", "c".repeat(64)]);
  const { running, stop } = startStoppable(h);
  await waitFor(() => h.lines.some((l) => l.includes("新对话在第一条指令到达时创建")));
  const c = await connect(listenUrl(h.lines), "c".repeat(64));
  assert.equal(h.cli.calls.some((x) => x.args[0] === "--bg"), false);         // 第一条指令之前不新建
  c.send({ v: 1, type: "prompt", id: "p1", text: "你好" });
  await waitFor(() => h.lines.some((l) => l.includes("claude attach 0feeb001")));
  const created = h.cli.calls.find((x) => x.args[0] === "--bg");
  assert.deepEqual([created?.args.length, created?.args[1].startsWith(HUD_PREFIX)], [2, true]);   // --bg "<带前缀的指令>"，没有别的参数
  assert.equal(h.cli.calls.some((x) => x.args[0] === "--bg" && x.args[1] === "--resume"), false);
  assert.equal((await readState(h.stateDir))?.sessionId, "0feeb001-0000-4000-8000-000000000001");
  const again = await connect(listenUrl(h.lines), "c".repeat(64));
  assert.equal(again.frames[0].type === "welcome" && again.frames[0].session.id, "0feeb001");   // 之后连上的客户端也拿得到它
  await again.close();
  stop();
  assert.equal(await running, 0);
});

test("main: a previous unfinished turn shows the resume notice, and a generated token is printed", async (t) => {
  const h = await harness(t, ["--session", ID]);
  h.cli.rows = [row({ savedOptions: ["--model"] })];
  await h.cli.appendTranscript(ID, [TITLE_LINE, USER_LINE]);
  await writeState(h.stateDir, { cwd: tmpdir(), sessionId: ID, shortId: SID, title: "示例对话", savedAt: new Date().toISOString(), turnInProgress: true });
  const { running, stop } = startStoppable(h);
  await waitFor(() => h.lines.some((l) => l.startsWith("监听：")));
  const token = h.lines.find((l) => /^[0-9a-f]{64}$/.test(l.trim()))!.trim();
  const c = await connect(listenUrl(h.lines), token);
  assert.equal(c.frames[0].type === "welcome" && c.frames[0].state.notice, RESUMED_NOTICE);
  stop();
  assert.equal(await running, 0);
});

test("main: Ctrl+C interrupts a glasses turn and leaves the conversation stopped", async (t) => {
  const h = await harness(t, ["--session", ID, "--token", "d".repeat(64)]);
  h.cli.rows = [row({ savedOptions: ["--model"] })];
  await h.cli.appendTranscript(ID, [TITLE_LINE, USER_LINE]);
  const { running, stop } = startStoppable(h);
  await waitFor(() => h.lines.some((l) => l.startsWith("监听：")));
  const c = await connect(listenUrl(h.lines), "d".repeat(64));
  c.send({ v: 1, type: "prompt", id: "p1", text: "数到一百" });
  await c.waitFor((f) => f.type === "state" && f.state.phase === "working", "working");
  stop();
  assert.equal(await running, 0);
  const lastStop = h.cli.calls.findLastIndex((x) => x.args[0] === "stop");
  assert.ok(lastStop >= 0);
  assert.equal(h.cli.calls.slice(lastStop).some((x) => x.args[0] === "--bg"), false);   // 只停止，不唤醒
  assert.equal(h.lines.filter((l) => l.includes(`claude attach ${SID}`)).length, 2);
  assert.equal((await readState(h.stateDir))?.turnInProgress, false);   // 退出之前那一轮已经记成结束了
});

test("main: a port that is already taken exits 1 and leaves nothing running", async (t) => {
  const h = await harness(t, ["--session", ID]);
  const blocker = createServer();                                   // 先占住一个端口
  await new Promise<void>((resolve) => blocker.listen(0, "127.0.0.1", resolve));
  const { port } = blocker.address() as AddressInfo;
  t.after(() => new Promise<void>((resolve) => blocker.close(() => resolve())));
  h.cli.rows = [row({ savedOptions: ["--model"] })];
  await h.cli.appendTranscript(ID, [TITLE_LINE, USER_LINE]);
  const { running } = startStoppable(h, ["--host", "127.0.0.1", "--port", String(port), "--state-dir", h.stateDir, "--cwd", tmpdir(), "--session", ID]);
  assert.equal(await running, 1);                                   // 端口被占用：再次启动同一个中继时最常见的错
  await sleep(100);                                                 // 让收尾跑完
  assert.equal(process.getActiveResourcesInfo().includes("Timeout"), false);   // 会话的跟读已经停了，进程能自己退出
});

// 记录里一轮的正常结束：end_turn 的助手行、turn_duration 行
const replyLines = (text: string): string[] => [
  JSON.stringify({ type: "assistant", uuid: "a-r1", message: { role: "assistant", model: "m", stop_reason: "end_turn", content: [{ type: "text", text }] } }),
  JSON.stringify({ type: "system", subtype: "turn_duration", uuid: "s-r1" }),
];
const auditEntries = async (h: Harness): Promise<Array<{ kind: string; data: Record<string, unknown> }>> =>
  (await readFile(path.join(h.stateDir, "audit.jsonl"), "utf8")).trim().split("\n").map((l) => JSON.parse(l) as { kind: string; data: Record<string, unknown> });

test("main: a reply over 600 code points is clamped on the wire and on the terminal, and audited in full", async (t) => {
  const h = await harness(t, ["--session", ID, "--token", "e".repeat(64)]);
  h.cli.rows = [row({ savedOptions: ["--model"] })];
  await h.cli.appendTranscript(ID, [TITLE_LINE, USER_LINE]);
  const { running, stop } = startStoppable(h);
  await waitFor(() => h.lines.some((l) => l.startsWith("监听：")));
  const c = await connect(listenUrl(h.lines), "e".repeat(64));
  c.send({ v: 1, type: "prompt", id: "p1", text: "长篇大论" });
  await c.waitFor((f) => f.type === "state" && f.state.phase === "working", "working");
  const full = "字".repeat(700);
  await h.cli.appendTranscript(ID, replyLines(full));
  const frame = await c.waitFor((f) => f.type === "reply", "reply");
  assert.equal(frame.type === "reply" && Array.from(frame.text).length, 600);
  assert.equal(frame.type === "reply" && frame.truncated, true);
  const printed = h.lines.find((l) => l.includes("回复 #1：")) ?? "";
  assert.equal(Array.from(printed.slice(printed.indexOf("回复 #1：") + "回复 #1：".length).trim()).length, 600);
  const entries = (await auditEntries(h)).filter((e) => e.kind === "reply");
  assert.equal(entries.length, 1);                                  // 一条回复一条审计
  assert.deepEqual(entries[0].data, { turn: 1, origin: "glasses", text: full, truncated: true });   // 审计里是全文
  await c.close();
  stop();
  assert.equal(await running, 0);
});

test("main: a successful status poll is not printed, a failing one still is", async (t) => {
  const h = await harness(t, ["--session", ID, "--token", "f".repeat(64)]);
  h.cli.rows = [row({ savedOptions: ["--model"] })];
  await h.cli.appendTranscript(ID, [TITLE_LINE, USER_LINE]);
  const { running, stop } = startStoppable(h);
  await waitFor(() => h.lines.some((l) => l.startsWith("监听：")));
  const polls = (): number => h.cli.calls.filter((x) => x.args[0] === "agents").length;
  const before = polls();
  h.cli.badListings = 1;                                             // 连上后的第一次周期查状态失败（退出码 1），隔 300 毫秒重读成功
  const c = await connect(listenUrl(h.lines), "f".repeat(64));
  await waitFor(() => polls() >= before + 2);                        // 失败一次、重读成功一次
  await sleep(50);
  const printed = h.lines.filter((l) => l.includes("agents --json"));
  assert.equal(printed.length, 1);                                   // 只有失败的那一次上了终端
  assert.ok(h.lines[h.lines.indexOf(printed[0]) + 1].endsWith(" <html>\n"));   // 紧跟着那条命令的输出
  assert.equal(h.lines.some((l) => l.includes("sessionId")), false);  // 运行列表的 JSON 不上终端
  const audited = async (): Promise<number> => (await auditEntries(h)).filter((e) => e.kind === "command" && (e.data.args as string[])[0] === "agents").length;
  assert.equal(await audited(), polls());                            // 成功的也进审计：执行过几次就记几条
  c.send({ v: 1, type: "prompt", id: "p1", text: "数到一百" });
  await waitFor(() => h.lines.some((l) => l.includes("命令：claude --bg")));   // 其它命令照常打印
  await waitFor(() => polls() >= before + 4);                        // 这一轮开着时还在查
  await sleep(50);
  assert.equal(h.lines.filter((l) => l.includes("agents --json")).length, 1);
  await c.close();
  stop();
  assert.equal(await running, 0);
  assert.equal(await audited(), polls());                            // 退出之后对账：执行过的每一条 agents 都在审计里
});

test("main: a failing audit write neither crashes the relay nor stops a prompt, and the terminal says it once", async (t) => {
  const h = await harness(t, ["--session", ID, "--token", "a".repeat(64)]);
  h.cli.rows = [row({ savedOptions: ["--model"] })];
  await h.cli.appendTranscript(ID, [TITLE_LINE, USER_LINE]);
  const { running, stop } = startStoppable(h);
  await waitFor(() => h.lines.some((l) => l.startsWith("监听：")));
  const c = await connect(listenUrl(h.lines), "a".repeat(64));
  await rm(h.stateDir, { recursive: true, force: true });            // 审计目录被删了：之后每一条都写不进去
  const polls = (): number => h.cli.calls.filter((x) => x.args[0] === "agents").length;
  const seen = polls();
  c.send({ v: 1, type: "prompt", id: "p1", text: "数到一百" });
  await c.waitFor((f) => f.type === "state" && f.state.phase === "working", "working");   // 这一轮照常开始
  await waitFor(() => polls() >= seen + 3, 4000);                    // 之后还在查状态（每一条命令、每一个事件都写审计、都失败）
  await sleep(100);
  const warned = h.lines.filter((l) => l.includes("审计日志写不进去"));
  assert.equal(warned.length, 1);                                     // 只说一次
  assert.match(warned[0], /ENOENT/);
  assert.equal(h.lines.some((l) => l.includes("出错")), false);       // 没有 fatal，也没有别的出错
  c.send({ v: 1, type: "ping", nonce: "还活着" });
  await c.waitFor((f) => f.type === "pong", "pong");                  // 中继还在
  await c.close();
  stop();
  assert.equal(await running, 0);
});

test("main: a failing audit write does not skip the rest of the handler: the state is written and the attach command printed", async (t) => {
  const h = await harness(t, ["--session", "new", "--token", "b".repeat(64)]);
  const { running, stop } = startStoppable(h);
  await waitFor(() => h.lines.some((l) => l.includes("新对话在第一条指令到达时创建")));
  await chmod(path.join(h.stateDir, "audit.jsonl"), 0o444);          // 审计文件只读：之后每一条都写不进去（EPERM），目录还在
  const c = await connect(listenUrl(h.lines), "b".repeat(64));
  c.send({ v: 1, type: "prompt", id: "p1", text: "数到一百" });
  await waitFor(() => h.lines.some((l) => l.includes("claude attach 0feeb001")));   // 新对话建起来：接入命令照常打印
  await c.waitFor((f) => f.type === "state" && f.state.phase === "working", "working");
  await h.cli.appendTranscript(h.cli.newSessionId, replyLines("数完了"));
  await c.waitFor((f) => f.type === "reply", "reply");               // 回复那条审计写不进去，这一轮照常结束
  await c.waitFor((f) => f.type === "turn_end", "turn_end");
  let state = await readState(h.stateDir);
  for (let i = 0; i < 50 && state?.turnInProgress !== false; i += 1) { await sleep(20); state = await readState(h.stateDir); }
  assert.deepEqual([state?.sessionId, state?.turnInProgress], ["0feeb001-0000-4000-8000-000000000001", false]);   // state.json 照常写
  const warned = h.lines.filter((l) => l.includes("审计日志写不进去"));
  assert.equal(warned.length, 1);
  assert.match(warned[0], /EPERM/);
  assert.equal(h.lines.some((l) => l.includes("出错")), false);
  await c.close();
  stop();
  assert.equal(await running, 0);
  assert.equal(h.lines.filter((l) => l.includes("claude attach 0feeb001")).length, 2);   // 退出时再打印一次
});
