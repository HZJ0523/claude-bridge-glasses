import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { AUDIT_ROTATE_BYTES, AuditLog, readState, writeState, type SavedState } from "../src/store.ts";

const ID = "500cdf9a-7461-41ae-aeb4-73d79b3cc2a5";
const STATE: SavedState = { cwd: "C:\\tmp", sessionId: ID, shortId: "500cdf9a", title: "示例对话", savedAt: "2026-12-19T12:00:00.000Z", turnInProgress: false };

test("store: state round trip", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "cb-store-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  assert.equal(await readState(dir), null);
  await writeState(dir, STATE);
  assert.deepEqual(await readState(dir), STATE);
  await writeFile(path.join(dir, "state.json"), "{");
  assert.equal(await readState(dir), null);
  // 目录不存在就建；第二次写是改名覆盖上一次的
  const fresh = path.join(dir, "fresh");
  await writeState(fresh, STATE);
  await writeState(fresh, { ...STATE, turnInProgress: true });
  assert.deepEqual(await readState(fresh), { ...STATE, turnInProgress: true });
});

test("store: audit lines are JSON and never carry a token", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "cb-store-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const log = new AuditLog(dir);
  log.append("client", { event: "auth_fail", address: "192.0.2.20" });
  log.append("cmd", { args: ["stop", "500cdf9a"], cwd: "C:\\tmp", code: 0, stdout: "stopped · 500cdf9a\n", stderr: "", ms: 180, timedOut: false });
  log.append("note", { token: "abc", nested: { token: "def", env: { A: "1" }, keep: 1 } });   // 这几个键在哪一层都不落盘
  const lines = (await readFile(log.path, "utf8")).trim().split("\n").map((l) => JSON.parse(l));
  assert.deepEqual(lines.map((l: { kind: string }) => l.kind), ["client", "cmd", "note"]);
  assert.match(lines[0].t, /^\d{4}-\d{2}-\d{2}T/);
  assert.deepEqual(lines[2].data, { nested: { keep: 1 } });
  assert.equal(JSON.stringify(lines).includes("token"), false);
  log.append("note", { holder: new (class { token = "from-class"; keep = 2 })(), withJson: { toJSON: () => ({ token: "from-tojson", keep: 3 }) } });   // 类实例和 toJSON 返回的对象也一样
  const again = (await readFile(log.path, "utf8")).trim().split("\n").map((l) => JSON.parse(l));
  assert.deepEqual(again[3].data, { holder: { keep: 2 }, withJson: { keep: 3 } });
  const mine = { token: "mine", keep: 4 };
  log.append("note", mine);
  assert.deepEqual(mine, { token: "mine", keep: 4 });            // 调用方的对象不被改动
  // 构造时目录不存在就建
  const nested = new AuditLog(path.join(dir, "fresh"));
  nested.append("note", { ok: true });
  assert.equal((await readFile(nested.path, "utf8")).trim().split("\n").length, 1);
});

test("store: audit rotates at 5 MB", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "cb-store-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const log = new AuditLog(dir);
  await writeFile(log.path + ".1", "old\n");                      // 上一次轮转留下的文件要被覆盖
  const chunk = "x".repeat(1024 * 1024);
  for (let i = 0; i < 6; i++) log.append("note", { chunk });
  assert.equal((await readFile(log.path + ".1", "utf8")).trim().split("\n").length, 4);   // 第 5 行加上去会超过上限：先轮转
  assert.equal((await readFile(log.path + ".1", "utf8")).includes("old"), false);        // 旧的 .1 被覆盖
  assert.equal((await readFile(log.path, "utf8")).trim().split("\n").length, 2);
  assert.ok((await stat(log.path)).size < AUDIT_ROTATE_BYTES);
});
