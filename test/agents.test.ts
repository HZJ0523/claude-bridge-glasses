import test from "node:test";
import assert from "node:assert/strict";
import { FormatError, classify, missingSubcommands, parseAgents, parseVersionOutput, parseWakeOutput, shortIdOf, type AgentsRow } from "../src/claude/agents.ts";

const ID = "500cdf9a-7461-41ae-aeb4-73d79b3cc2a5";
const row = (o: Partial<AgentsRow>): AgentsRow => ({ id: null, sessionId: ID, cwd: "C:\\tmp", kind: "background", name: null, status: null, state: null, ...o });

test("agents: parses the real listing shape", () => {
  const raw = JSON.stringify([row({ id: ID.slice(0, 8), status: "busy", state: "working", name: "继续还是停止提问" }),
    row({ id: ID, kind: "interactive", status: "busy" })]);
  const rows = parseAgents(raw);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].id, "500cdf9a");
  // 探针记下的真实形状：没有工作进程的行没有 status 键；interactive 行有 pid，没有 id、没有 state
  const real = parseAgents('[{"id":"500cdf9a","cwd":"C:\\\\tmp","kind":"background","startedAt":1,"sessionId":"' + ID + '","name":"继续还是停止提问","state":"blocked"},'
    + '{"pid":14804,"cwd":"C:\\\\tmp","kind":"interactive","startedAt":1,"sessionId":"' + ID + '","name":"tmp-b3","status":"busy"}]');
  assert.deepEqual(real.map((r) => [r.id, r.status, r.state]), [["500cdf9a", null, "blocked"], [null, "busy", null]]);
  for (const bad of ["", "not json", "{}", '[{"id":"x"}]', '[{"sessionId":"s","cwd":"c","kind":"robot"}]', '[{"sessionId":"s","cwd":"c","kind":"Background"}]']) {
    assert.throws(() => parseAgents(bad), FormatError, bad);
  }
  // 抛出的是 FormatError，消息只说哪里不对、不回显输出（输出里可能有会话名和路径）
  const marker = "Zq7markerQx9";
  for (const bad of ["not json " + marker, '[{"sessionId":"' + marker + '"}]']) {
    assert.throws(() => parseAgents(bad), (err: unknown) => err instanceof FormatError && err.name === "FormatError" && !err.message.includes(marker));
  }
  // 不认识的字段丢掉，一行正好七个键；id 不是字符串按 null
  const kept = parseAgents('[{"sessionId":"s","cwd":"c","kind":"background","id":7,"pid":14804,"startedAt":1}]')[0];
  assert.deepEqual(Object.keys(kept).sort(), ["cwd", "id", "kind", "name", "sessionId", "state", "status"]);
  assert.equal(kept.id, null);
});

test("agents: classify follows the status table", () => {
  assert.equal(classify([], ID), "stopped");
  assert.equal(classify([row({ id: "500cdf9a", status: "busy" })], ID), "busy");
  assert.equal(classify([row({ id: "500cdf9a", status: "working" })], ID), "busy");
  assert.equal(classify([row({ id: "500cdf9a", status: "idle", state: "blocked" })], ID), "idle");   // 接口出错后的空闲
  assert.equal(classify([row({ id: "500cdf9a", status: "done" })], ID), "idle");
  assert.equal(classify([row({ id: "500cdf9a", status: "waiting" })], ID), "waiting");
  assert.equal(classify([row({ id: "500cdf9a", status: "", state: "blocked" })], ID), "unknown");     // 残留登记
  assert.equal(classify([row({ id: "500cdf9a" })], ID), "unknown");                                 // 没有 status 键，同上
  assert.equal(classify([row({ id: "500cdf9a" }), row({ id: ID, kind: "interactive", status: "busy" })], ID), "taken");
  // 同一会话有多行 background 时每一行都算，取最忙的
  assert.equal(classify([row({ status: null }), row({ status: "busy" })], ID), "busy");
  assert.equal(classify([row({ status: "idle" }), row({ status: "waiting" })], ID), "waiting");
  assert.equal(classify([row({ status: "unknown-value" }), row({ status: "done" })], ID), "idle");
});

test("agents: shortIdOf only trusts a background row", () => {
  assert.equal(shortIdOf([row({ id: "500cdf9a" })], ID), "500cdf9a");
  assert.equal(shortIdOf([row({ kind: "interactive", id: "nope" })], ID), null);
  assert.equal(shortIdOf([], ID), null);
});

test("agents: parseWakeOutput reads every note seen during the spike", () => {
  assert.deepEqual(parseWakeOutput("backgrounded · 500cdf9a · 继续还是停止提问\n"),
    { printedId: "500cdf9a", copyId: null, savedOptions: [], notTrusted: false });
  assert.deepEqual(parseWakeOutput("note: woke session 9bf15cf1 with its saved options (--settings, --effort, --permission-mode, --reply-on-resume, --model).\nbackgrounded · 9bf15cf1 (idle — send a prompt to start)\n").savedOptions,
    ["--settings", "--effort", "--permission-mode", "--reply-on-resume", "--model"]);
  const already = parseWakeOutput("note: session d4a0b71d is already running in the background, so this started a copy as e3ef76dc. `claude attach d4a0b71d` opens the original.\nbackgrounded · e3ef76dc\n");
  assert.deepEqual([already.printedId, already.copyId], ["e3ef76dc", "e3ef76dc"]);
  const flags = parseWakeOutput("note: background session 500cdf9a keeps its own saved options, so the flags you passed started a copy as 24ffa854. Without flags, the same command continues 500cdf9a itself.\nbackgrounded · 24ffa854\n");
  assert.equal(flags.copyId, "24ffa854");
  assert.equal(parseWakeOutput("note: started a copy of that conversation as 4638964e.\nbackgrounded · 4638964e\n").copyId, "4638964e");
  assert.equal(parseWakeOutput("Error: Workspace not trusted: C:\\tmp\\sub\n").notTrusted, true);
  assert.equal(parseWakeOutput("something else entirely\n").printedId, null);
  // 探针记下的真实输出：对话被别的进程直接打开时的提示；会话名和 (idle — …) 跟在短 id 后面
  const open = parseWakeOutput("note: session 500cdf9a is open in another Claude Code process, so this started a copy as 03f37d47. The original conversation is unchanged.\nbackgrounded · 03f37d47\n");
  assert.deepEqual([open.printedId, open.copyId], ["03f37d47", "03f37d47"]);
  assert.equal(parseWakeOutput("backgrounded · 500cdf9a · 智能眼镜语音测试 (idle — send a prompt to start)\n").printedId, "500cdf9a");
  // savedOptions 只有名字：值可能是放着密钥的设置文件路径，不能带出来；不是 --xxx 形式的项丢掉
  assert.deepEqual(parseWakeOutput("note: woke session 500cdf9a with its saved options (--settings C:\\a,b.json, --model glm-5.4[1m], --).").savedOptions, ["--settings", "--model"]);
  // 备注里的副本 id 和 backgrounded · 后面的 id 可以不一样，各取各的
  const differs = parseWakeOutput("note: session d4a0b71d is already running in the background, so this started a copy as e3ef76dc. `claude attach d4a0b71d` opens the original.\nbackgrounded · a1b2c3d4\n");
  assert.deepEqual([differs.printedId, differs.copyId], ["a1b2c3d4", "e3ef76dc"]);
  // 短 id 后面不能再跟十六进制字符：正好 8 位
  assert.equal(parseWakeOutput("backgrounded · abcdef0123456789\n").printedId, null);
  assert.equal(parseWakeOutput("note: started a copy as abcdef0123456789.\n").copyId, null);
  // Windows 的 \r\n 换行解析结果相同
  const lf = "note: woke session 9bf15cf1 with its saved options (--settings, --effort).\nbackgrounded · 9bf15cf1 (idle — send a prompt to start)\n";
  assert.deepEqual(parseWakeOutput(lf.replace(/\n/g, "\r\n")), parseWakeOutput(lf));
});

test("agents: version and help checks", () => {
  assert.equal(parseVersionOutput("2.1.353 (claude-code)\n"), "2.1.353");
  assert.equal(parseVersionOutput("unknown\n"), null);
  // 只认单独站在一行开头的版本号：前面有别的字的（例如更新提示）不算
  assert.equal(parseVersionOutput("Update available: 2.1.360 (current: 2.1.353)\n2.1.353 (Claude Code)\n"), "2.1.353");
  assert.equal(parseVersionOutput("Update available: 2.1.360 (current: 2.1.353)\n"), null);
  const help = "  --bg, --background   Start the session in the background\n  -r, --resume [value]\n  attach <id|name>      Open a background session\n  agents [options]      Manage background agents\n";
  assert.deepEqual(missingSubcommands(help), []);
  assert.deepEqual(missingSubcommands("--resume [value]\n"), ["--bg", "attach", "agents"]);
  // 只有列在一行开头的才算有：句子里提到的、--background、--bg-foo 都不算 --bg；attachment 不算 attach
  const rest = "  attach <id|name>      Open a background session\n  agents [options]      Manage background agents\n";
  assert.deepEqual(missingSubcommands("        `claude --bg` prints and `claude agents` lists\n" + rest), ["--bg"]);
  assert.deepEqual(missingSubcommands("  --background         Start the session in the background\n" + rest), ["--bg"]);
  assert.deepEqual(missingSubcommands("  --bg-foo             Whatever\n" + rest), ["--bg"]);
  assert.deepEqual(missingSubcommands("  --bg, --background   Start the session in the background\n  attachment <file>    Not the command\n  agents [options]      Manage background agents\n"), ["attach"]);
});
