import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { AgentsRow } from "../src/claude/agents.ts";
import { MAX_CONVERSATIONS, chooseConversation, chooseDirectory, listConversations, listRecentDirs, type ConversationInfo, type PickerIO } from "../src/picker.ts";

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 19, 12);
const id = (n: number) => `${String(n).padStart(8, "0")}-0000-4000-8000-000000000001`;

async function makeHome(t: TestContext): Promise<string> {
  const home = await mkdtemp(path.join(tmpdir(), "cb-picker-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  return home;
}
async function put(home: string, dir: string, sessionId: string, cwd: string, human: boolean, ageDays: number): Promise<void> {
  const folder = path.join(home, ".claude", "projects", dir);
  await mkdir(folder, { recursive: true });
  const lines = [
    JSON.stringify({ type: "ai-title", aiTitle: `标题 ${sessionId.slice(0, 8)}` }),
    JSON.stringify({ type: "user", isSidechain: false, uuid: "u1", ...(human ? { origin: { kind: "human" } } : {}), cwd, message: { role: "user", content: "你好" } }),
  ];
  const file = path.join(folder, `${sessionId}.jsonl`);
  await writeFile(file, lines.join("\n") + "\n");
  const when = new Date(NOW - ageDays * DAY);
  await utimes(file, when, when);
}
function io(answers: string[]): PickerIO & { out: string[] } {
  const out: string[] = [];
  let i = 0;
  return { out, write: (text) => { out.push(text); }, readLine: async () => answers[i++] ?? "" };
}
const row = (sessionId: string, o: Partial<AgentsRow> = {}): AgentsRow =>
  ({ id: sessionId.slice(0, 8), sessionId, cwd: "C:\\tmp", kind: "background", name: null, status: null, state: null, ...o });

test("picker: directories active in the last 30 days, newest first", async (t) => {
  const home = await makeHome(t);
  await put(home, "E--Rokid", id(1), "E:\\Rokid", true, 1);
  await put(home, "E--demo", id(2), "E:\\demo", true, 2);
  await put(home, "E--demo", id(3), "E:\\demo", true, 40);            // 太早，不算
  await put(home, "E--tmp", id(4), "E:\\tmp", true, 3);
  const cwdless = path.join(home, ".claude", "projects", "E--tmp", `${id(5)}.jsonl`);   // 这个文件夹最新的文件读不到 cwd
  await writeFile(cwdless, JSON.stringify({ type: "summary", summary: "没有目录" }) + "\n");
  const recent = new Date(NOW - 0.5 * DAY);
  await utimes(cwdless, recent, recent);
  const dirs = await listRecentDirs(home, NOW);
  assert.deepEqual(dirs.map((d) => d.cwd), ["E:\\tmp", "E:\\Rokid", "E:\\demo"]);   // E:\tmp 靠下一个最近的文件认出来
  assert.ok(Math.abs(dirs[0].lastActive - (NOW - 0.5 * DAY)) < 1000);
  assert.ok(Math.abs(dirs[1].lastActive - (NOW - DAY)) < 1000);
  assert.ok(Math.abs(dirs[2].lastActive - (NOW - 2 * DAY)) < 1000);
});

test("picker: only human-used conversations of one directory, newest first, at most 10, with a status", async (t) => {
  const home = await makeHome(t);
  await put(home, "E--Rokid", id(1), "E:\\Rokid", false, 0.1);                 // hook 产生的，不列
  for (let n = 2; n <= 14; n++) await put(home, "E--Rokid", id(n), "E:\\Rokid", true, n / 10);
  await put(home, "E--demo", id(15), "E:\\demo", true, 0.01);      // 别的目录
  const all = [row(id(3), { state: "stopped" }), row(id(4), { state: "done" })];
  const running: AgentsRow[] = [row(id(2), { status: "idle" }), row(id(5)), { ...row(id(6), { status: "busy" }), kind: "interactive", id: null }];
  const list = await listConversations(home, "E:\\Rokid", NOW, { running, all });
  assert.equal(list.length, MAX_CONVERSATIONS);
  assert.deepEqual(list.slice(0, 6).map((c) => [c.sessionId.slice(0, 8), c.status]),
    [["00000002", "running"], ["00000003", "stopped"], ["00000004", "stopped"], ["00000005", "unknown"], ["00000006", "taken"], ["00000007", "stopped"]]);
  assert.equal(list[0].title, "标题 00000002");
});

test("picker: chooseConversation takes Enter as the default, 0 as new, and re-asks on a bad number", async () => {
  const convos: ConversationInfo[] = [
    { sessionId: "a", shortId: "a", title: "a", lastActive: 2, status: "stopped" },
    { sessionId: "b", shortId: "b", title: "b", lastActive: 1, status: "running" },
  ];
  assert.deepEqual(await chooseConversation(io([""]), convos, "b"), { sessionId: "b" });        // 回车：上次用的那条
  assert.deepEqual(await chooseConversation(io([""]), convos, null), { sessionId: "a" });      // 没有上次用的：第一条
  assert.deepEqual(await chooseConversation(io(["0"]), convos, "a"), "new");
  assert.deepEqual(await chooseConversation(io(["7", "2"]), convos, "a"), { sessionId: "b" });  // 7 不认识，重新问
  const seen = io([""]);
  await chooseConversation(seen, convos, "b");
  assert.equal(seen.out.join("\n").split("← 回车").length - 1, 1);                           // 默认的那一行有标记，只标一处
  const none = io([""]);
  assert.equal(await chooseConversation(none, [], null), "new");                       // 一条对话都没有：回车就是新对话
  assert.deepEqual(none.out.join("").split("\n").filter((l) => /^\d/.test(l)), ["0) 新对话  ← 回车"]);   // 没有表头，只有这一行
});

test("picker: titles are cleaned before they reach the terminal", async (t) => {
  const home = await makeHome(t);
  await put(home, "E--Rokid", id(1), "E:\\Rokid", true, 1);
  const file = path.join(home, ".claude", "projects", "E--Rokid", `${id(1)}.jsonl`);
  const title = "\u001b[31m红\u001b[0m\u0007\u202e第一行\n第二行";                     // 颜色、响铃、反向、换行
  await writeFile(file, [
    JSON.stringify({ type: "ai-title", aiTitle: title }),
    JSON.stringify({ type: "user", isSidechain: false, uuid: "u1", origin: { kind: "human" }, cwd: "E:\\Rokid", message: { role: "user", content: "你好" } }),
  ].join("\n") + "\n");
  const when = new Date(NOW - DAY);
  await utimes(file, when, when);
  const convos = await listConversations(home, "E:\\Rokid", NOW, { running: [], all: [] });
  const picked = io([""]);
  assert.deepEqual(await chooseConversation(picked, convos, null), { sessionId: id(1) });
  const lines = picked.out.join("").split("\n");
  assert.equal(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/.test(lines.join("")), false);   // 没有控制字符，也没有双向控制符
  assert.equal(lines.filter((l) => l.includes("红")).length, 1);          // 标题里的换行没有多出一行
  assert.equal(lines.filter((l) => l.includes("第二行")).length, 1);
});

test("picker: a conversation whose first user line is a slash command shows the command as its title", async (t) => {
  const home = await makeHome(t);
  // 没有 ai-title 的记录：第一条用户文字是 firstLine（人输入的），第二条是「你好」
  const write = async (sessionId: string, firstLine: string, ageDays: number): Promise<void> => {
    const file = path.join(home, ".claude", "projects", "E--demo", `${sessionId}.jsonl`);
    await mkdir(path.dirname(file), { recursive: true });
    const user = (content: string): string => JSON.stringify({ type: "user", isSidechain: false, uuid: "u1", origin: { kind: "human" }, cwd: "E:\\demo", message: { role: "user", content } });
    await writeFile(file, [user(firstLine), user("你好")].join("\n") + "\n");
    const when = new Date(NOW - ageDays * DAY);
    await utimes(file, when, when);
  };
  // Claude Code 自己写的斜杠命令那一行：开头的块后面什么都没有
  await write(id(1), "<local-command-caveat>Note: The user typed /caveman:ultracave.</local-command-caveat>\n<command-message>caveman:ultracave</command-message>\n<command-name>/caveman:ultracave</command-name>\n<command-args></command-args>", 1);
  // 电脑上输入的一行，前面先有两个 task-notification：标题是用户说的话
  await write(id(2), "<task-notification>后台任务 1 已完成</task-notification>\n<task-notification>后台任务 2 已完成</task-notification>\n\n列出文件", 2);
  const list = await listConversations(home, "E:\\demo", NOW, { running: [], all: [] });
  assert.deepEqual(list.map((c) => [c.sessionId.slice(0, 8), c.title]), [["00000001", "斜杠命令 /caveman:ultracave"], ["00000002", "列出文件"]]);
  const picked = io(["1"]);
  assert.deepEqual(await chooseConversation(picked, list, null), { sessionId: id(1) });
  assert.equal(picked.out.join("").includes("斜杠命令 /caveman:ultracave"), true);   // 列表里显示的就是它
  assert.equal(picked.out.join("").includes("local-command-caveat"), false);
});

test("picker: chooseDirectory re-asks on bad input, and refuses when there is nothing to choose", async () => {
  const dirs = [{ cwd: "E:\\Rokid", lastActive: 1 }];
  assert.deepEqual(await chooseDirectory(io(["9", "1"]), dirs), dirs[0]);
  await assert.rejects(chooseDirectory(io([]), []), /没有找到/);
});
