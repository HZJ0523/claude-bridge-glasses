import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { sleep, waitFor } from "./helpers/wait.ts";
import { runScenario } from "../client/mock-client.ts";
import { FakeSession } from "../src/claude/fake-session.ts";
import { Bridge } from "../src/bridge.ts";
import { Relay } from "../src/relay.ts";
import { AuditLog } from "../src/store.ts";
import type { Runner } from "../src/claude/cli.ts";

const TOKEN = "a".repeat(64);

async function startRelay(t: TestContext, info: { id: string; title: string; cwd: string; running: boolean } = { id: "500cdf9a", title: "示例对话", cwd: "C:\\tmp", running: true }) {          // 一个用假会话的中继；每一轮由测试自己演完
  const session = new FakeSession();
  const bridge = new Bridge(session);
  await bridge.start();
  const dir = await mkdtemp(path.join(tmpdir(), "cb-mock-"));
  // promptMinIntervalMs: 0 —— 假会话几毫秒就走完一轮，场景 4 的两条指令会落在限速窗口里（细则最后一条）
  const relay = new Relay({ host: "127.0.0.1", port: 0, token: TOKEN, bridge, audit: new AuditLog(dir), version: "0.1.0", projectRoot: dir, promptMinIntervalMs: 0 });
  const port = await relay.listen();
  // after 钩子按登记的顺序执行：先关中继（关的时候还要写一条 disconnect 审计），再删目录
  t.after(() => relay.close());
  t.after(() => rm(dir, { recursive: true, force: true }));
  relay.setSession(info);
  return { session, args: { url: `ws://127.0.0.1:${port}`, token: TOKEN, scenario: "", timeoutMs: 2000 } };
}

test("mock-client: scenarios 1 and 2 pass against a scripted session", async (t) => {
  const { session, args } = await startRelay(t);
  assert.match(await runScenario({ ...args, scenario: "1" }), /场景 1：ok/);
  const running = runScenario({ ...args, scenario: "2" });
  await waitFor(() => session.sent.length === 1);
  session.emit({ type: "turn_end", status: "ok", reply: "就绪" });
  assert.match(await running, /场景 2：ok/);
});

test("mock-client: scenario 1 accepts a new conversation that does not exist yet", async (t) => {
  const { session, args } = await startRelay(t, { id: "", title: "新对话", cwd: "C:\\tmp", running: false });   // 新对话：第一条指令到达之前
  assert.match(await runScenario({ ...args, scenario: "1" }), /场景 1：ok/);
  assert.equal(session.sent.length, 0);                            // 只连接，不发指令
  session.emit({ type: "turn_start", origin: "terminal", prompt: "" });   // 对话还没建，却有一轮开着：不对
  await assert.rejects(runScenario({ ...args, scenario: "1" }), /idle/);
});

test("mock-client: a missing reply makes the scenario fail", async (t) => {
  const { session, args } = await startRelay(t);
  await assert.rejects(runScenario({ ...args, scenario: "2" }), /turn_end/);
  assert.equal(session.sent.length, 1);
});

test("mock-client: all skips the scenarios that need a real conversation and says so", async (t) => {
  const { session, args } = await startRelay(t);
  const running = runScenario({ ...args, scenario: "all" });
  await waitFor(() => session.sent.length === 1);           // 场景 2 的那一条指令
  session.emit({ type: "turn_end", status: "ok", reply: "就绪" });
  const summary = await running;
  assert.match(summary, /场景 6：ok/);
  for (const n of [3, 4, 5]) assert.match(summary, new RegExp(`场景 ${n}：跳过`));
});

const ID = "500cdf9a-7461-41ae-aeb4-73d79b3cc2a5";
const SID = "500cdf9a";
const ROW = JSON.stringify({ id: SID, sessionId: ID, cwd: "C:\\tmp", kind: "background", name: null, status: "idle", state: null });
const answer = (cmdArgs: string[], stdout: string) => ({ args: cmdArgs, cwd: "C:\\tmp", code: 0, stdout, stderr: "", timedOut: false, ms: 1 });

test("mock-client: scenario 4 interrupts through the relay and only reads the list itself", async (t) => {
  const { session, args } = await startRelay(t);
  const calls: string[][] = [];
  const run: Runner = async (cmdArgs) => { calls.push(cmdArgs); return answer(cmdArgs, "[]"); };
  const running = runScenario({ ...args, scenario: "4", session: ID, run, cwd: "C:\\tmp" });
  await waitFor(() => session.sent.length === 1);
  session.emit({ type: "activity", source: "main", kind: "text", text: "1" });
  await waitFor(() => session.interrupts === 1);                 // 场景发了 interrupt；中继只停止
  await waitFor(() => session.sent.length === 2);                 // 核对过列表之后才发下一条
  session.emit({ type: "turn_end", status: "ok", reply: "继续" });
  assert.match(await running, /场景 4：ok/);
  assert.deepEqual(calls, [["agents", "--json"]]);                // 它自己只读了一次列表：没有 stop，没有唤醒
});

test("mock-client: scenario 5 stops a listed conversation before waking it, and never wakes one that does not stop", async (t) => {
  const { session, args } = await startRelay(t);
  const calls: string[][] = [];
  let listed = true;
  const run: Runner = async (cmdArgs) => {
    calls.push(cmdArgs);
    const stdout = cmdArgs[0] === "stop" ? `stopped · ${SID}` : cmdArgs[0] === "--bg" ? `backgrounded · ${SID}` : listed ? `[${ROW}]` : "[]";
    if (cmdArgs[0] === "stop") listed = false;
    return answer(cmdArgs, stdout);
  };
  const running = runScenario({ ...args, scenario: "5", session: ID, run, cwd: "C:\\tmp" });
  await waitFor(() => calls.some((c) => c[0] === "--bg"));       // 先查、再停、等它从列表里消失，最后才唤醒
  session.emit({ type: "turn_start", origin: "terminal", prompt: "" });   // 中继认领到电脑上的那一轮
  session.emit({ type: "activity", source: "main", kind: "text", text: "1" });   // 场景要等到至少一条活动行才往下走
  await waitFor(() => session.interrupts === 1);                  // 场景收尾：把这一轮停掉
  assert.match(await running, /场景 5：ok/);
  assert.deepEqual(calls.map((c) => c.slice(0, 2)), [["agents", "--json"], ["stop", SID], ["agents", "--json"], ["agents", "--json"], ["--bg", "--resume"]]);

  calls.length = 0;
  const stubborn: Runner = async (cmdArgs) => { calls.push(cmdArgs); return answer(cmdArgs, `[${ROW}]`); };   // 停了也还在列表里
  await assert.rejects(runScenario({ ...args, scenario: "5", session: ID, run: stubborn, cwd: "C:\\tmp", timeoutMs: 500 }), /停下来|超时/);
  const atGiveUp = calls.length;
  await sleep(400);
  assert.equal(calls.length, atGiveUp);                            // 场景放弃之后没有谁还在后台查列表
  assert.equal(calls.some((c) => c[0] === "--bg"), false);         // 停不下来就不唤醒

  calls.length = 0;
  let tick = 0;                                                    // 时钟每走一步就是 10 秒：waitStopped 自己的上限先到
  await assert.rejects(runScenario({ ...args, scenario: "5", session: ID, run: stubborn, cwd: "C:\\tmp", now: () => (tick++) * 10_000, sleep: async () => {} }), /停下来/);
  assert.equal(calls.some((c) => c[0] === "--bg"), false);         // waitStopped 说「没停下来」：同样不唤醒
});

test("mock-client: scenario 3 removes its file even when the activity check fails", async (t) => {
  const { session, args } = await startRelay(t);
  const dir = await mkdtemp(path.join(tmpdir(), "cb-mock-dir-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const running = runScenario({ ...args, scenario: "3", cwd: dir });
  await waitFor(() => session.sent.length === 1);
  const name = /cb-mock-[0-9a-z]{6}\.txt/.exec(session.sent[0])![0];
  await writeFile(path.join(dir, name), "ok");
  session.emit({ type: "turn_end", status: "ok", reply: "done" });      // 没有 activity：这一项检查要失败
  await assert.rejects(running, /活动|activity/);
  assert.deepEqual(await readdir(dir), []);                             // 文件已经删掉
});
