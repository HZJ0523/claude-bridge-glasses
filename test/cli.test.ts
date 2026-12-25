import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { resolveClaudeExe, runCommand, runnerFor, sanitizeChildEnv } from "../src/claude/cli.ts";

const ECHO = fileURLToPath(new URL("fake-cli/echo-args.mjs", import.meta.url));
const HANG = fileURLToPath(new URL("fake-cli/hang.mjs", import.meta.url));
const ID = "500cdf9a-7461-41ae-aeb4-73d79b3cc2a5";

test("cli: arguments arrive exactly as sent, without a shell", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "cb-cli-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const text = '只回复两个字：收到。含 "双引号" 反斜杠 \\ 路径 C:\\tmp\\a.b 换行\n第二行 表情 👍 ' + "长".repeat(2000);
  const r = await runCommand(process.execPath, [ECHO, "--bg", "--resume", ID, text], dir, {}, 10_000);
  assert.equal(r.code, 7);
  assert.equal(r.stderr, "echo-stderr\n");
  assert.deepEqual(JSON.parse(r.stdout).args, ["--bg", "--resume", ID, text]);
  assert.equal(r.cwd, dir);
  assert.equal(r.timedOut, false);
});

test("cli: sanitizeChildEnv drops Claude and provider variables, keeps the rest", () => {
  const input = { PATH: "p", HTTP_PROXY: "http://127.0.0.1:10808", CLAUDECODE: "1", claudecode: "1",
    CLAUDE_CODE_SESSION_ID: "s", Claude_Code_Session_Id: "s", CLAUDE_CODE_GIT_BASH_PATH: "bash", ANTHROPIC_MODEL: "m", ANTHROPIC_AUTH_TOKEN: "x" };
  const snapshot = { ...input };
  const env = sanitizeChildEnv(input);
  assert.deepEqual(env, { PATH: "p", HTTP_PROXY: "http://127.0.0.1:10808", CLAUDE_CODE_GIT_BASH_PATH: "bash" }); // 名字不分大小写
  assert.deepEqual(input, snapshot); // 不改传入的对象
});

test("cli: runnerFor starts the child with a sanitized environment", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "cb-cli-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const run = runnerFor(process.execPath, { CLAUDECODE: "1", PATH: "p", ANTHROPIC_MODEL: "m", claude_code_session_id: "s" });
  const { env }: { env: string[] } = JSON.parse((await run([ECHO], dir)).stdout);
  const names = env.map((name) => name.toUpperCase());
  assert.ok(names.includes("PATH"));
  for (const dropped of ["CLAUDECODE", "ANTHROPIC_MODEL", "CLAUDE_CODE_SESSION_ID"]) assert.ok(!names.includes(dropped), dropped);
});

test("cli: a command that hangs is killed at the timeout", async () => {
  const r = await runCommand(process.execPath, [HANG], process.cwd(), {}, 300);
  assert.equal(r.timedOut, true);
  assert.equal(r.code, null);
});

test("cli: a missing executable rejects", async () => {
  await assert.rejects(runCommand("definitely-not-a-claude-binary-xyz", ["--version"], process.cwd(), {}), /ENOENT/);
});

test("cli: resolveClaudeExe finds the real claude.exe on Windows", { skip: process.platform !== "win32" }, async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "cb-exe-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const pkg = path.join(dir, "node_modules", "@anthropic-ai", "claude-code", "bin");
  const native = path.join(dir, "native");
  await mkdir(pkg, { recursive: true });
  await mkdir(native);
  const real = path.join(pkg, "claude.exe");
  await writeFile(real, "");
  await writeFile(path.join(dir, "claude.cmd"), "");
  await writeFile(path.join(dir, "claude"), "");  // npm 的 sh 垫片：不带扩展名，Node 启动不了
  await writeFile(path.join(native, "claude.exe"), "");
  assert.equal(resolveClaudeExe("claude", { PATH: dir }), real);                        // npm 全局安装：垫片旁边的包里
  assert.equal(resolveClaudeExe("claude", { Path: dir }), real);                        // PATH 的键名不分大小写
  assert.equal(resolveClaudeExe("claude", { PATH: native }), path.join(native, "claude.exe"));   // PATH 上直接有 claude.exe
  assert.equal(resolveClaudeExe("claude", { PATH: path.join(dir, "empty") }), "claude");  // 找不到：原样返回
  assert.equal(resolveClaudeExe(real, { PATH: dir }), real);                             // 已经是带目录的路径
});
