import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { PROJECT_ROOT, ConfigError, generateToken, listIPv4, loadConfig, tokenMatches } from "../src/config.ts";

test("config: defaults", () => {
  const c = loadConfig([], {}, "C:/proj");
  assert.equal(c.host, "0.0.0.0");
  assert.equal(c.port, 8787);
  assert.equal(c.claudePath, "claude");
  assert.equal(c.stateDir, path.join("C:/proj", ".claude-bridge"));
  assert.equal(c.token, undefined);
});

test("config: argv beats env beats file beats defaults", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "cb-config-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(path.join(root, "bridge.config.json"), JSON.stringify({ port: 9000, token: "file-token" }));
  const c = loadConfig(["--port", "9002"], { CLAUDE_BRIDGE_PORT: "9001", CLAUDE_BRIDGE_HOST: "127.0.0.1" }, root);
  assert.deepEqual([c.port, c.host, c.token], [9002, "127.0.0.1", "file-token"]);
  assert.equal(loadConfig([], {}, root).port, 9000);
  assert.equal(loadConfig([], { CLAUDE_BRIDGE_PORT: "9001" }, root).port, 9001);
  await writeFile(path.join(root, "bridge.config.json"), "\uFEFF" + JSON.stringify({ port: 9003 }));
  assert.equal(loadConfig([], {}, root).port, 9003); // 文件开头带 BOM 也能读
});

test("config: rejects bad values", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "cb-config-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const cases: string[][] = [["--port", "abc"], ["--port", "65536"], ["--session", "2f6fce6d"], ["--session", "NEW"],
    ["--cwd", path.join(root, "nope")], ["--foo", "bar"], ["--token", ""],
    ["--host", ""], ["--claude-path", ""], ["--state-dir", ""]];
  for (const argv of cases) assert.throws(() => loadConfig(argv, {}, root), ConfigError, argv.join(" "));
  assert.throws(() => loadConfig([], { CLAUDE_BRIDGE_STATE_DIR: "" }, root), ConfigError);
  // 参数值位置上的 --abc 不算"不认识的参数"；位置参数的值不进消息；几种错误的消息各不相同
  const message = (argv: string[]) => { try { loadConfig(argv, {}, root); return ""; } catch (e) { return e instanceof ConfigError ? e.message : ""; } };
  assert.equal(message(["--foo", "bar"]), "不认识的参数 --foo");
  const missingValue = message(["--token", "--abc"]);
  assert.doesNotMatch(missingValue, /--abc/);
  assert.notEqual(message(["bar"]), missingValue);
  assert.doesNotMatch(message(["SECRET"]), /SECRET/);
  await writeFile(path.join(root, "bridge.config.json"), "{");
  assert.throws(() => loadConfig([], {}, root), ConfigError);
});

test("config: session accepts new or a lowercase uuid", () => {
  assert.equal(loadConfig(["--session", "new"], {}, "C:/proj").session, "new");
  assert.equal(loadConfig(["--session", "500cdf9a-7461-41ae-aeb4-73d79b3cc2a5"], {}, "C:/proj").session, "500cdf9a-7461-41ae-aeb4-73d79b3cc2a5");
});

test("config: token helpers", () => {
  const a = generateToken();
  assert.match(a, /^[0-9a-f]{64}$/);
  assert.notEqual(a, generateToken());
  assert.equal(tokenMatches(a, a), true);
  assert.equal(tokenMatches(a, a.slice(0, 63) + (a.endsWith("0") ? "1" : "0")), false);
  assert.equal(tokenMatches(a, "short"), false);
  assert.equal(tokenMatches("", ""), false);
  assert.equal(tokenMatches("", "x"), false);
});

test("config: listIPv4 skips loopback entries", () => {
  const fake: Parameters<typeof listIPv4>[0] = { Ethernet: [{ address: "192.0.2.10", netmask: "255.255.255.0", family: "IPv4", mac: "00", internal: false, cidr: "x" }],
    Loopback: [{ address: "127.0.0.1", netmask: "255.0.0.0", family: "IPv4", mac: "00", internal: true, cidr: "x" }] };
  assert.deepEqual(listIPv4(fake), ["192.0.2.10"]);
});

test("token script prints one 64 character line", async () => {
  const { stdout, stderr } = await promisify(execFile)(process.execPath, ["src/token.ts"], { cwd: PROJECT_ROOT });
  assert.match(stdout.trim(), /^[0-9a-f]{64}$/);
  assert.equal(stderr, "");
});

test("token module prints nothing when imported", async () => {
  const { stdout, stderr } = await promisify(execFile)(process.execPath, ["--input-type=module", "-e", "await import('./src/token.ts')"], { cwd: PROJECT_ROOT });
  assert.equal(stdout, "");
  assert.equal(stderr, "");
});
