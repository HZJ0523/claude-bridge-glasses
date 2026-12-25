// 启动时手选目录和对话的终端问答（设计 6.4 第 2、3 步）：先列出近 30 天用过 Claude Code 的目录，再列出所选目录里人工用过的对话，问用户要驱动哪一条。
// 数据来自 <home>/.claude/projects 下各项目文件夹顶层的会话记录：只看文件修改时间和 Task 6 的 readMeta 取到的 cwd、标题、是否人工用过，这里不解析记录。
// 状态只看一眼传进来的 claude agents 列表，不查第二次也不等。终端的输入输出都经 PickerIO，这里不碰 readline 和 process.stdin。

import type { Dirent } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import path from "node:path";
import type { AgentsRow } from "./claude/agents.ts";
import { readMeta, singleLine, type ConversationMeta } from "./claude/transcript.ts";

export const RECENT_DAYS = 30;
export const MAX_CONVERSATIONS = 10;

export interface DirInfo { cwd: string; lastActive: number } // lastActive 是毫秒时间戳
export interface ConversationInfo {
  sessionId: string; shortId: string; title: string; lastActive: number;
  status: "taken" | "running" | "unknown" | "stopped"; // running：列表里有它且 status 不为空
}
export interface PickerIO { write(text: string): void; readLine(): Promise<string> }

const DAY = 86_400_000;
const TITLE_CODE_POINTS = 40; // 列表里标题最多显示这么多个码点
const IDENTIFY_TRIES = 3; // 认一个文件夹属于哪个目录时，最多从新到旧试这么多个文件
const MARKER = "  ← 回车"; // 默认那一行的末尾标记，只标一处
// 终端控制字符（C0、DEL、C1）和双向控制符：标题和 cwd 来自会话记录，打印之前去掉，免得它们改写终端上的列表。
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g;

const STATUS_TEXT: Record<ConversationInfo["status"], string> = {
  taken: "在终端里打开",
  running: "后台运行中",
  unknown: "状态不明",
  stopped: "已停止",
};

interface TranscriptFile { file: string; mtimeMs: number }

// <home>/.claude/projects 下的项目文件夹；目录不存在或读不了就是没有。
async function projectFolders(home: string): Promise<string[]> {
  const projects = path.join(home, ".claude", "projects");
  try {
    const entries = await readdir(projects, { withFileTypes: true });
    return entries.filter((entry) => entry.isDirectory()).map((entry) => path.join(projects, entry.name));
  } catch {
    return [];
  }
}

// 文件夹顶层修改时间不早于 since 的 .jsonl 文件，最近的在前；文件夹或文件读不了按没有处理。子任务的记录在下一层，自然不看。
async function recentTranscripts(folder: string, since: number): Promise<TranscriptFile[]> {
  let entries: Dirent[];
  try {
    entries = await readdir(folder, { withFileTypes: true });
  } catch {
    return [];
  }
  const found: TranscriptFile[] = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".jsonl")) continue;
    const file = path.join(folder, entry.name);
    const info = await stat(file).catch(() => null);
    if (info !== null && info.mtimeMs >= since) found.push({ file, mtimeMs: info.mtimeMs });
  }
  return found.sort((a, b) => b.mtimeMs - a.mtimeMs);
}

// readMeta 的结果；文件读不了（正被别的进程占用之类）按没有处理，不让一条记录挡住整个中继启动。
async function metaOf(file: string): Promise<ConversationMeta | null> {
  try {
    return await readMeta(file);
  } catch {
    return null;
  }
}

/**
 * 认一个文件夹属于哪个目录：按修改时间从新到旧试 recent 里的文件，最多 IDENTIFY_TRIES 个，第一个读出非空 cwd 的说了算；
 * 读出错、cwd 是 null 或空串都算读不到；都读不到就 null。
 */
async function folderCwd(recent: TranscriptFile[]): Promise<string | null> {
  for (const item of recent.slice(0, IDENTIFY_TRIES)) {
    const cwd = (await metaOf(item.file))?.cwd;
    if (cwd) return cwd;
  }
  return null;
}

/**
 * 近 RECENT_DAYS 天用过 Claude Code 的目录，按最近活动从新到旧。
 * 每个项目文件夹用 folderCwd 认目录（平时只读 30 天内最近的那份顶层记录）；三个都读不到 cwd 的文件夹不列；
 * 几个文件夹对应同一个 cwd 时合成一条，活动时间取最新的。lastActive 是文件的修改时间。
 */
export async function listRecentDirs(home: string, now: number): Promise<DirInfo[]> {
  const since = now - RECENT_DAYS * DAY;
  const lastActive = new Map<string, number>();
  for (const folder of await projectFolders(home)) {
    const recent = await recentTranscripts(folder, since);
    const newest = recent[0];
    if (newest === undefined) continue;
    const cwd = await folderCwd(recent);
    if (cwd === null) continue;
    lastActive.set(cwd, Math.max(lastActive.get(cwd) ?? 0, newest.mtimeMs));
  }
  return [...lastActive].map(([cwd, at]) => ({ cwd, lastActive: at })).sort((a, b) => b.lastActive - a.lastActive);
}

/**
 * cwd 这个目录近 RECENT_DAYS 天人工用过的对话（readMeta 的 humanUsed），按最近活动从新到旧，最多 MAX_CONVERSATIONS 条。
 * 文件夹用和 listRecentDirs 同样的办法认（folderCwd）。状态只看一眼 rows，按设计 6.4 第 3 步那张表的顺序判断，不做「连查 3 秒」。
 */
export async function listConversations(home: string, cwd: string, now: number, rows: { running: AgentsRow[]; all: AgentsRow[] }): Promise<ConversationInfo[]> {
  const since = now - RECENT_DAYS * DAY;
  const used: (TranscriptFile & { meta: ConversationMeta })[] = [];
  for (const folder of await projectFolders(home)) {
    const recent = await recentTranscripts(folder, since);
    if (recent[0] === undefined || (await folderCwd(recent)) !== cwd) continue;
    for (const item of recent) {
      const meta = await metaOf(item.file);
      if (meta?.humanUsed) used.push({ ...item, meta });
    }
  }
  used.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return used.slice(0, MAX_CONVERSATIONS).map((item) => {
    const sessionId = path.basename(item.file, ".jsonl");
    return {
      sessionId,
      shortId: shortIdOf(rows, sessionId),
      title: item.meta.title ?? "（无标题）",
      lastActive: item.mtimeMs,
      status: statusOf(rows, sessionId),
    };
  });
}

// 只用来显示：行上有 id 就用它（先看运行列表再看全部），没有就取会话 id 的前 8 位。
function shortIdOf(rows: { running: AgentsRow[]; all: AgentsRow[] }, sessionId: string): string {
  return [...rows.running, ...rows.all].find((row) => row.sessionId === sessionId && row.id !== null)?.id ?? sessionId.slice(0, 8);
}

// 状态，按这个顺序判断，命中即止：
// running 或 all 里有 kind 是 interactive 的同会话行 → taken；running 里有 status 不为空的 background 行 → running；
// running 里有它的 background 行而 status 为空 → unknown；其余（只在 all 里，或者两处都没有）→ stopped。
function statusOf(rows: { running: AgentsRow[]; all: AgentsRow[] }, sessionId: string): ConversationInfo["status"] {
  if ([...rows.running, ...rows.all].some((row) => row.sessionId === sessionId && row.kind === "interactive")) return "taken";
  const background = rows.running.filter((row) => row.sessionId === sessionId && row.kind === "background");
  if (background.some((row) => row.status !== null && row.status !== "")) return "running";
  if (background.length > 0) return "unknown";
  return "stopped";
}

// 毫秒时间戳写成当地时间的 月-日 时:分，各项补零成两位。
function timeText(ms: number): string {
  const d = new Date(ms);
  const two = (n: number): string => String(n).padStart(2, "0");
  return `${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
}

// 打印之前清洗来自会话记录的文字：去掉控制字符和双向控制符，再压成一行；超过 max 个码点就截断（默认不截）。
export function cleaned(text: string, max = Number.POSITIVE_INFINITY): string {
  return singleLine(text.replace(CONTROL_CHARS, ""), max);
}

// 对话那一行：序号) 月-日 时:分  短id  状态  标题；是回车会选的默认那条时末尾加标记。标题清洗过、最多 40 个码点。
function conversationLine(n: number, convo: ConversationInfo, isDefault: boolean): string {
  const end = isDefault ? MARKER : "";
  return `${n}) ${timeText(convo.lastActive)}  ${convo.shortId}  ${STATUS_TEXT[convo.status]}  ${cleaned(convo.title, TITLE_CODE_POINTS)}${end}`;
}

// 问一个序号。回车返回 null（选默认那条）；数字必须在 0..count 里，0 只在 allowZero 时算数；不认识的输入（非数字、超出范围）就再问一遍，不退出。
async function askNumber(io: PickerIO, count: number, prompt: string, allowZero: boolean): Promise<number | null> {
  for (;;) {
    io.write(prompt);
    const answer = (await io.readLine()).trim();
    if (answer === "") return null;
    const n = /^\d+$/.test(answer) ? Number(answer) : NaN;
    if ((allowZero && n === 0) || (n >= 1 && n <= count)) return n;
    io.write(`不认识「${answer}」，请输入列表里的序号。\n`);
  }
}

/** 列出目录让用户选一个，回车选第一条（最近的）；没有 0。一个目录都没有时不进入问答，直接拒绝。 */
export async function chooseDirectory(io: PickerIO, dirs: DirInfo[]): Promise<DirInfo> {
  if (dirs.length === 0) throw new Error("最近 30 天没有找到 Claude Code 用过的目录");
  io.write("最近 30 天用过 Claude Code 的目录：\n");
  dirs.forEach((dir, i) => io.write(`${i + 1}) ${timeText(dir.lastActive)}  ${cleaned(dir.cwd)}${i === 0 ? MARKER : ""}\n`));
  const n = await askNumber(io, dirs.length, "选哪个目录？输入序号，回车选带标记的那条：", false);
  return dirs[(n ?? 1) - 1];
}

/**
 * 列出对话让用户选一条。默认是上次用的那条（lastSessionId 在列表里），没有就第一条；回车选默认，0 是新对话。
 * 一条对话都没有时不打印表头，只显示「0) 新对话」，回车也是新对话。
 */
export async function chooseConversation(io: PickerIO, convos: ConversationInfo[], lastSessionId: string | null): Promise<{ sessionId: string } | "new"> {
  const last = lastSessionId === null ? -1 : convos.findIndex((convo) => convo.sessionId === lastSessionId);
  const defaultIndex = last >= 0 ? last : 0;
  if (convos.length > 0) io.write("最近 30 天人工用过的对话：\n");
  convos.forEach((convo, i) => io.write(conversationLine(i + 1, convo, i === defaultIndex) + "\n"));
  io.write(`0) 新对话${convos.length === 0 ? MARKER : ""}\n`);
  const n = await askNumber(io, convos.length, "选哪个对话？输入序号，0 是新对话，回车选带标记的那条：", true);
  if (n === 0 || convos.length === 0) return "new";
  if (n === null) return { sessionId: convos[defaultIndex].sessionId };
  return { sessionId: convos[n - 1].sessionId };
}
