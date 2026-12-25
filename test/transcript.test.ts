import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { HUD_PREFIX, META_READ_BYTES, findQuestion, findTranscriptFile, isGlassesMessage, parseLine, readLastMessageInfo, readLastReply, readLastUserText, readMeta, singleLine, stripHarnessBlocks, stripHudPrefix, summarizeToolUse, withHudPrefix, type ParsedBlock } from "../src/claude/transcript.ts";

const SAMPLE = new URL("fixtures/transcript-sample.jsonl", import.meta.url);
const SAMPLE_PATH = fileURLToPath(SAMPLE);
const ID = "500cdf9a-7461-41ae-aeb4-73d79b3cc2a5";

const sampleBlocks = async (): Promise<ParsedBlock[]> =>
  (await readFile(SAMPLE, "utf8")).split("\n").filter(Boolean).flatMap(parseLine);

async function tempDir(t: TestContext): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "cb-transcript-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

// 在 dir 里写一个记录文件，返回它的路径。
async function writeIn(dir: string, name: string, text: string): Promise<string> {
  const file = path.join(dir, name);
  await writeFile(file, text);
  return file;
}

// 超过 bytes 字节的填充：每行是一条无关的 api-request 记录。
function padding(bytes: number): string {
  const line = `{"type":"api-request","uuid":"r-0","pad":"${"x".repeat(2000)}"}\n`;
  return line.repeat(Math.ceil(bytes / line.length) + 1);
}

// 样本之外、测试里要追加的几行。
// 接口出错的助手行：真实记录里它的 model 是 <synthetic>。
const API_ERROR_LINE = '{"parentUuid":"u-5","isSidechain":false,"type":"assistant","uuid":"a-9","isApiErrorMessage":true,"message":{"role":"assistant","model":"<synthetic>","stop_reason":"stop_sequence","content":[{"type":"text","text":"API Error: 502 Bad Gateway."}]}}\n';
// 眼镜发起的一轮：带 HUD 前缀的用户行、end_turn 的助手行、turn_duration 行。
const GLASSES_TURN = (reply: string): string =>
  `{"parentUuid":null,"isSidechain":false,"type":"user","uuid":"u-7","timestamp":"2026-12-19T12:08:00.000Z","cwd":"C:\\\\tmp","origin":{"kind":"human"},"message":{"role":"user","content":${JSON.stringify(withHudPrefix("再说一遍"))}},"permissionMode":"auto"}\n`
  + `{"parentUuid":"u-7","isSidechain":false,"type":"assistant","uuid":"a-7","timestamp":"2026-12-19T12:08:01.000Z","message":{"role":"assistant","model":"glm-5.4[1m]","stop_reason":"end_turn","content":[{"type":"text","text":${JSON.stringify(reply)}}]}}\n`
  + '{"type":"system","subtype":"turn_duration","uuid":"s-3","durationMs":1500}\n';

test("transcript: parseLine maps the known line types and skips the rest", async () => {
  const blocks = (await readFile(SAMPLE, "utf8")).split("\n").filter(Boolean).flatMap(parseLine);
  assert.deepEqual(blocks.map((b) => b.kind), ["user_text", "assistant_tool", "tool_result", "assistant_text", "turn_duration",
    "user_text", "assistant_text", "tool_result", "assistant_text", "assistant_text", "user_text", "assistant_tool", "user_interrupt"]);
  assert.deepEqual(blocks[0], { kind: "user_text", uuid: "u-1", text: "列出当前目录", origin: "human", sidechain: false });
  assert.deepEqual(blocks[6], { kind: "assistant_text", uuid: "a-3", sidechain: false, stopReason: "stop_sequence", apiError: true, text: "API Error: 502 Bad Gateway." });
  assert.deepEqual(blocks[7], { kind: "tool_result", uuid: "u-4", interrupted: true });
  assert.equal(blocks[9].kind === "assistant_text" && blocks[9].sidechain, true);
  assert.deepEqual(blocks[11], { kind: "assistant_tool", uuid: "a-6", sidechain: false, name: "AskUserQuestion", input: { questions: [{ question: "茶还是咖啡？", header: "饮料", options: [] }] } });
  // 样本最后一行：接入的终端里按了 Esc 之后 Claude Code 写的那一行（2026-12-24 实测的形状：content 只有一项文字，没有 origin，带 interruptedMessageId）
  assert.deepEqual(blocks[12], { kind: "user_interrupt", uuid: "u-6" });
  assert.deepEqual(parseLine("not json"), []);
  assert.deepEqual(parseLine('{"type":"attachment"}'), []);
  assert.deepEqual(parseLine('{"type":"assistant","uuid":"x","message":{}}'), []);   // 类型认得，形状不对：跳过，不抛
  // 写到一半的最后一行（文件末尾还没有换行）也是跳过
  assert.deepEqual(parseLine('{"type":"user","uuid":"u-9","message":{"role":"user","con'), []);
});

test("transcript: parseLine covers the remaining shapes", () => {
  // 行尾的 \r 要容忍
  assert.deepEqual(parseLine('{"type":"system","subtype":"turn_duration","uuid":"s-3"}\r'), [{ kind: "turn_duration", uuid: "s-3" }]);
  // 认得的类型没有字符串 uuid：跳过
  assert.deepEqual(parseLine('{"type":"system","subtype":"turn_duration"}'), []);
  assert.deepEqual(parseLine('{"type":"user","uuid":7,"message":{"content":"x"}}'), []);
  // 不是对象
  assert.deepEqual(parseLine("[1,2]"), []);
  assert.deepEqual(parseLine(""), []);
  // 用户行的 content 是数组：tool_result 按项的顺序各成一块，text 项合并成一条 user_text，放在最后
  assert.deepEqual(parseLine('{"type":"user","uuid":"u-6","message":{"content":[{"type":"text","text":"第一段"},{"type":"tool_result","tool_use_id":"t","content":"ok"},{"type":"text","text":"第二段"}]}}'),
    [{ kind: "tool_result", uuid: "u-6", interrupted: false }, { kind: "user_text", uuid: "u-6", text: "第一段\n第二段", origin: null, sidechain: false }]);
  // 助手行的 content 是字符串：一条 assistant_text；thinking 之类的项跳过；tool_use 没有 input 时按 null
  assert.deepEqual(parseLine('{"type":"assistant","uuid":"a-7","isSidechain":true,"message":{"content":"直接回了一句"}}'),
    [{ kind: "assistant_text", uuid: "a-7", sidechain: true, stopReason: null, apiError: false, text: "直接回了一句" }]);
  assert.deepEqual(parseLine('{"type":"assistant","uuid":"a-8","message":{"stop_reason":"tool_use","content":[{"type":"thinking","thinking":"…"},{"type":"tool_use","id":"t","name":"TodoWrite"}]}}'),
    [{ kind: "assistant_tool", uuid: "a-8", sidechain: false, name: "TodoWrite", input: null }]);
  // 文本项的 text 不是字符串：形状不对，整行跳过（用户行和助手行一样）
  assert.deepEqual(parseLine('{"type":"assistant","uuid":"a-9","message":{"content":[{"type":"text","text":1}]}}'), []);
  assert.deepEqual(parseLine('{"type":"user","uuid":"u-6","message":{"content":[{"type":"text","text":1}]}}'), []);
  // origin 只看行顶层：只在 message 里面的不算
  assert.deepEqual(parseLine('{"type":"user","uuid":"u-8","message":{"role":"user","content":"x","origin":{"kind":"human"}}}'),
    [{ kind: "user_text", uuid: "u-8", text: "x", origin: null, sidechain: false }]);
});

test("transcript: the Esc marker is a block of its own, never user text", () => {
  // 打断工具调用的那一种：结尾多一个 for tool use
  assert.deepEqual(parseLine('{"type":"user","uuid":"u-9","isSidechain":false,"interruptedMessageId":"a-6","message":{"role":"user","content":[{"type":"text","text":"[Request interrupted by user for tool use]"}]}}'),
    [{ kind: "user_interrupt", uuid: "u-9" }]);
  // content 是字符串的写法也是它
  assert.deepEqual(parseLine('{"type":"user","uuid":"u-9","message":{"role":"user","content":"[Request interrupted by user]"}}'), [{ kind: "user_interrupt", uuid: "u-9" }]);
  // 只是提到这句话的用户文字照旧是用户文字：开头是它、后面还有别的，或者夹在中间
  const mention = (text: string): string => JSON.stringify({ type: "user", uuid: "u-9", origin: { kind: "human" }, message: { role: "user", content: text } });
  assert.deepEqual(parseLine(mention("[Request interrupted by user] 之后请继续")), [{ kind: "user_text", uuid: "u-9", text: "[Request interrupted by user] 之后请继续", origin: "human", sidechain: false }]);
  assert.deepEqual(parseLine(mention("请继续 [Request interrupted by user]")), [{ kind: "user_text", uuid: "u-9", text: "请继续 [Request interrupted by user]", origin: "human", sidechain: false }]);
});

test("transcript: HUD prefix round trip", () => {
  assert.equal(withHudPrefix("你好"), HUD_PREFIX + "\n" + "你好");
  assert.equal(stripHudPrefix(withHudPrefix("你好")), "你好");
  assert.equal(isGlassesMessage(withHudPrefix("你好")), true);
  assert.equal(isGlassesMessage("你好"), false);
  // 前后的空白一起去掉；没有前缀的文字原样返回
  assert.equal(stripHudPrefix("  " + HUD_PREFIX + "\n\n  你好  \n"), "你好  \n");
  assert.equal(stripHudPrefix("  你好  "), "  你好  ");
  assert.equal(isGlassesMessage("  " + withHudPrefix("你好")), true);
  assert.equal(isGlassesMessage(HUD_PREFIX.slice(0, 20)), false);   // 只是开头的一部分不算
});

// 两种开头带着块的用户文字：斜杠命令那一行（Claude Code 自己写的，块后面什么都没有），和电脑上输入的一行前面的两个 task-notification（2026-12-24 实测）
const SLASH_COMMAND_LINE = "<local-command-caveat>Note: The user typed /caveman:ultracave. Follow that command exactly as written.\n\n</local-command-caveat>\n<command-message>caveman:ultracave</command-message>\n<command-name>/caveman:ultracave</command-name>\n<command-args></command-args>";
const NOTIFIED_LINE = "<task-notification>后台任务 1 已完成</task-notification>\n<task-notification>后台任务 2 已完成</task-notification>\n\n列出文件\n第二行";

test("transcript: leading harness blocks are dropped from a user text", () => {
  assert.equal(stripHarnessBlocks(SLASH_COMMAND_LINE), "");                 // 斜杠命令那一行：块后面什么都没有
  assert.equal(stripHarnessBlocks(NOTIFIED_LINE), "列出文件\n第二行");        // 两个块连同前后的空白一起去掉
  assert.equal(stripHarnessBlocks("列出当前目录"), "列出当前目录");           // 开头不是这种块：原样
  assert.equal(stripHarnessBlocks("请看 <task-notification>x</task-notification>"), "请看 <task-notification>x</task-notification>");   // 夹在中间的不动
  assert.equal(stripHarnessBlocks(""), "");
});

test("transcript: findTranscriptFile", async (t) => {
  const home = await tempDir(t);
  assert.equal(findTranscriptFile(home, ID), null);                                             // 连 projects 目录都没有
  const projects = path.join(home, ".claude", "projects");
  // 子目录里的不算：会话目录下的子任务记录不是要找的文件
  const nested = path.join(projects, "E--Rokid", ID, "subagents", "x.jsonl");
  const flat = path.join(projects, ID, "subagents", "x.jsonl");
  await mkdir(path.dirname(nested), { recursive: true });
  await mkdir(path.dirname(flat), { recursive: true });
  await writeFile(nested, "");
  await writeFile(flat, "");
  assert.equal(findTranscriptFile(home, ID), null);
  const file = path.join(projects, "E--Rokid", `${ID}.jsonl`);
  await writeFile(file, "");
  assert.equal(findTranscriptFile(home, ID), file);                                             // 绝对路径
  assert.equal(path.isAbsolute(findTranscriptFile(home, ID) ?? ""), true);
  assert.equal(findTranscriptFile(home, "00000000-0000-0000-0000-000000000000"), null);
  // 会话 id 里带路径分隔符：不找
  assert.equal(findTranscriptFile(home, `${ID}/../${ID}`), null);
  assert.equal(findTranscriptFile(home, `..\\${ID}`), null);
});

test("transcript: readMeta", async (t) => {
  assert.deepEqual(await readMeta(SAMPLE_PATH), { cwd: "C:\\tmp", title: "示例对话", humanUsed: true });
  const dir = await tempDir(t);
  // 去掉两条 origin 的副本：没有人的消息
  const noOrigin = path.join(dir, "no-origin.jsonl");
  await writeFile(noOrigin, (await readFile(SAMPLE, "utf8")).replaceAll('"origin":{"kind":"human"},', ""));
  assert.deepEqual(await readMeta(noOrigin), { cwd: "C:\\tmp", title: "示例对话", humanUsed: false });
  // 没有 ai-title：标题是第一条用户文字去掉 HUD 前缀、压成一行后的前 30 个码点。第一条消息是眼镜发的：标题是用户说的话，不是前缀
  const noAiTitle = (firstUserText: string): Promise<string> =>
    readFile(SAMPLE, "utf8").then((text) => text.replace('{"type":"ai-title","aiTitle":"示例对话"}\n', "")
      .replace('"content":"列出当前目录"', () => `"content":${JSON.stringify(firstUserText)}`));
  const glassesFirst = path.join(dir, "glasses-first.jsonl");
  await writeFile(glassesFirst, await noAiTitle(withHudPrefix("列出\n当前目录  吧")));
  assert.equal((await readMeta(glassesFirst)).title, "列出 当前目录 吧");
  const longFirst = path.join(dir, "long-first.jsonl");
  await writeFile(longFirst, await noAiTitle("汉".repeat(40)));
  const title = (await readMeta(longFirst)).title;
  assert.equal(title, "汉".repeat(29) + "…");
  assert.equal(Array.from(title ?? "").length, 30);
  // 第一条用户文字是斜杠命令那一行：块去掉后什么都不剩，标题是「斜杠命令 /名字」；前面的 task-notification 去掉后是用户说的话
  const commandFirst = path.join(dir, "command-first.jsonl");
  await writeFile(commandFirst, await noAiTitle(SLASH_COMMAND_LINE));
  assert.equal((await readMeta(commandFirst)).title, "斜杠命令 /caveman:ultracave");
  const notifiedFirst = path.join(dir, "notified-first.jsonl");
  await writeFile(notifiedFirst, await noAiTitle(NOTIFIED_LINE));
  assert.equal((await readMeta(notifiedFirst)).title, "列出文件 第二行");
  // 块后面什么都没有、里面也没有 command-name：没有可显示的标题
  const bareFirst = path.join(dir, "bare-first.jsonl");
  await writeFile(bareFirst, await noAiTitle("<command-message>clear</command-message>\n"));
  assert.equal((await readMeta(bareFirst)).title, "（没有可显示的标题）");
  // 文件还没有：全是空值
  assert.deepEqual(await readMeta(path.join(dir, "not-there-yet.jsonl")), { cwd: null, title: null, humanUsed: false });
});

test("transcript: readLastMessageInfo and readLastUserText", async (t) => {
  assert.deepEqual(await readLastMessageInfo(SAMPLE_PATH), { permissionMode: "auto", model: "glm-5.4[1m]" });
  assert.equal(await readLastUserText(SAMPLE_PATH), "Task notification: background task finished");
  const dir = await tempDir(t);
  const sample = await readFile(SAMPLE, "utf8");
  // permissionMode 取窗口里最后一条带它的行，不分类型：末尾的 permission-mode 元数据行也算
  assert.deepEqual(await readLastMessageInfo(await writeIn(dir, "mode.jsonl", `${sample}{"type":"permission-mode","permissionMode":"plan","sessionId":"${ID}"}\n`)),
    { permissionMode: "plan", model: "glm-5.4[1m]" });
  // model 跳过接口出错的助手行
  assert.deepEqual(await readLastMessageInfo(await writeIn(dir, "synthetic.jsonl", sample + API_ERROR_LINE)), { permissionMode: "auto", model: "glm-5.4[1m]" });
  // 窗口里只有接口出错的助手行：没有 model
  assert.deepEqual(await readLastMessageInfo(await writeIn(dir, "only-error.jsonl", API_ERROR_LINE)), {});
  // 文件比末尾窗口大：只看末尾，开头那行被截断的也要跳过
  const big = await writeIn(dir, "big.jsonl", padding(META_READ_BYTES) + sample);
  assert.ok((await stat(big)).size > META_READ_BYTES);
  assert.deepEqual(await readLastMessageInfo(big), { permissionMode: "auto", model: "glm-5.4[1m]" });
  assert.equal(await readLastUserText(big), "Task notification: background task finished");
  // 什么都没找到时没有键；文件还没有时也是
  const bare = await writeIn(dir, "bare.jsonl", '{"type":"mode","mode":"bg"}\n');
  assert.deepEqual(await readLastMessageInfo(bare), {});
  assert.equal(await readLastUserText(bare), null);
  // 子任务里的用户文字不算：跳过它取前面那条
  const sidechain = await writeIn(dir, "sidechain.jsonl", `${sample}{"parentUuid":null,"isSidechain":true,"type":"user","uuid":"u-7","message":{"role":"user","content":"子任务的提示"}}\n`);
  assert.equal(await readLastUserText(sidechain), "Task notification: background task finished");
  const missing = path.join(dir, "not-there-yet.jsonl");
  assert.deepEqual(await readLastMessageInfo(missing), {});
  assert.equal(await readLastUserText(missing), null);
});

test("transcript: readLastReply", async (t) => {
  assert.deepEqual(await readLastReply(SAMPLE_PATH), { text: "目录里只有 a.txt", origin: "terminal" });
  const dir = await tempDir(t);
  const sample = await readFile(SAMPLE, "utf8");
  // 眼镜发起的一轮在最后：回复是这一轮的，来源是 glasses
  assert.deepEqual(await readLastReply(await writeIn(dir, "glasses.jsonl", sample + GLASSES_TURN("好，再说一遍。"))),
    { text: "好，再说一遍。", origin: "glasses" });
  // 一轮里有几条 end_turn 的文字：用空行连起来
  const joined = '{"type":"user","uuid":"u-7","message":{"content":"问"}}\n'
    + '{"type":"assistant","uuid":"a-7","message":{"stop_reason":"end_turn","content":[{"type":"text","text":"第一段"}]}}\n'
    + '{"type":"assistant","uuid":"a-8","message":{"stop_reason":"end_turn","content":[{"type":"text","text":"第二段"}]}}\n'
    + '{"type":"system","subtype":"turn_duration","uuid":"s-3","durationMs":1}\n';
  assert.deepEqual(await readLastReply(await writeIn(dir, "joined.jsonl", joined)), { text: "第一段\n\n第二段", origin: "terminal" });
  // 一条 end_turn 都没有：取这一段里最后一条助手文字
  const fallback = '{"type":"user","uuid":"u-7","message":{"content":"问"}}\n'
    + '{"type":"assistant","uuid":"a-7","message":{"stop_reason":"tool_use","content":[{"type":"text","text":"先看看"}]}}\n'
    + '{"type":"assistant","uuid":"a-8","message":{"stop_reason":"stop_sequence","content":[{"type":"text","text":"被打断了"}]}}\n'
    + '{"type":"system","subtype":"turn_duration","uuid":"s-3","durationMs":1}\n';
  assert.deepEqual(await readLastReply(await writeIn(dir, "fallback.jsonl", fallback)), { text: "被打断了", origin: "terminal" });
  // 有 turn_duration 但那一段里没有助手文字：null
  assert.equal(await readLastReply(await writeIn(dir, "empty-turn.jsonl", '{"type":"mode","mode":"bg"}\n{"type":"system","subtype":"turn_duration","uuid":"s-2","durationMs":3000}\n')), null);
  // 最后一个 turn_duration 关着的那一段没有助手文字：也是 null，不保留前一段的回复
  const emptyLast = '{"type":"user","uuid":"u-7","message":{"content":"问"}}\n'
    + '{"type":"assistant","uuid":"a-7","message":{"stop_reason":"end_turn","content":[{"type":"text","text":"A"}]}}\n'
    + '{"type":"system","subtype":"turn_duration","uuid":"s-3","durationMs":1}\n'
    + '{"type":"system","subtype":"turn_duration","uuid":"s-4","durationMs":1}\n';
  assert.equal(await readLastReply(await writeIn(dir, "empty-last.jsonl", emptyLast)), null);
  // 没有 turn_duration 的文件：null。接口出错的那一轮（样本第 10 到 13 行）没有 turn_duration，也只有 null
  assert.equal(await readLastReply(await writeIn(dir, "mode.jsonl", '{"type":"mode","mode":"bg"}\n')), null);
  assert.equal(await readLastReply(await writeIn(dir, "error-turn.jsonl", `${sample.split("\n").slice(9, 13).join("\n")}\n`)), null);
  // 文件不存在：null
  assert.equal(await readLastReply(path.join(dir, "not-there-yet.jsonl")), null);
});

test("transcript: summaries", async () => {
  assert.equal(summarizeToolUse("Bash", { command: "npm test\n--silent" }), "npm test");
  assert.equal(summarizeToolUse("Bash", { command: "dir\r\n/w"}), "dir");
  assert.equal(summarizeToolUse("Read", { file_path: "C:\\tmp\\a.ts" }), '{"file_path":"C:\\\\tmp\\\\a.ts"}');
  assert.equal(summarizeToolUse("Glob", ["a", 1]), '["a",1]');
  assert.equal(summarizeToolUse("Whatever", "plain"), "plain");
  assert.equal(summarizeToolUse("Whatever", undefined), "undefined");
  const loop: Record<string, unknown> = {};
  loop.self = loop;
  assert.equal(summarizeToolUse("Whatever", loop), "");
  assert.equal(singleLine("a\nb   c", 3), "a …");
  assert.equal(singleLine("abcdef", 6), "abcdef");
  assert.equal(singleLine("  汉字\t表意  ", 3), "汉字…");   // 截到 max - 1 个码点再加 "…"
  assert.equal(singleLine("  x  ", 3), "x");
  const blocks = await sampleBlocks();
  assert.equal(findQuestion(blocks), "茶还是咖啡？");
  assert.equal(findQuestion(blocks.slice(0, 10)), null);
  // 最后一个 AskUserQuestion 里取不到问题文字：null，让调用方用自己的兜底文字
  const noText = parseLine('{"type":"assistant","uuid":"a-10","message":{"content":[{"type":"tool_use","id":"t","name":"AskUserQuestion","input":{"questions":[{"header":"饮料","options":[]}]}}]}}');
  assert.equal(findQuestion([...blocks, ...noText]), null);
});
