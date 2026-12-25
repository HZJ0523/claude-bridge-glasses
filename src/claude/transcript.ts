// 会话记录（~/.claude/projects/<目录>/<sessionId>.jsonl）的解析、读取与跟读：全工程唯一认得这份文件格式的地方。
// 文件可能有几百 MB、单行也可能很大，所以一律流式读或只读末尾一段，不整份读进内存。
// 这里只取出用户看得见的文字和几个状态字段；记录里的其它内容（请求体、环境、路径）不带出去。

import { createHash } from "node:crypto";
import { createReadStream, existsSync, readdirSync, statSync, type Dirent } from "node:fs";
import fs from "node:fs";
import { open, type FileHandle } from "node:fs/promises";
import { createInterface } from "node:readline";
import path from "node:path";
import type { TurnOrigin } from "../protocol.ts";

// 眼镜发来的提示前面加的两行说明，原文照抄。HUD_SEPARATOR 是探针问 1 的结果：换行在命令行上原样传到了会话里。
export const HUD_PREFIX = "（这条消息来自智能眼镜的语音遥控，可能有识别错误。请用用户的语言、纯文本回答，尽量不超过 300 字，\n不用表格和代码块；不要使用 AskUserQuestion 或弹窗提问，需要我确认或选择时，直接在回复里用一句话问。）";
export const HUD_SEPARATOR: string = "\n";
// 末尾窗口 1 MiB：真实记录里单行就有超过 256 KiB 的（user 行到 334 KB，attachment 行到 299 KB）。
export const META_READ_BYTES = 1_048_576;
export const LAST_USER_READ_BYTES = 4_194_304;
// 接入的终端里按 Esc 之后 Claude Code 补记的用户行：文字就是这一句（打断工具调用时结尾多一个 for tool use），没有 origin、不是谁输入的指令（2026-12-24 实测）。
// 中继自己 claude stop 不写这一行
const INTERRUPT_MARKER = /^\[Request interrupted by user(?: for tool use)?\]$/;

// 没有 ai-title 时标题是第一条用户文字（去掉 HUD 前缀和开头的块、压成一行）的前这么多个码点。
const TITLE_CODE_POINTS = 30;
// 第一条用户文字去掉开头的块之后什么都不剩、里面也没有 <command-name> 时的标题
const NO_DISPLAY_TITLE = "（没有可显示的标题）";
// 用户文字开头的一个块：<名字>…</名字>，名字只有字母和连字符，连同前后的空白（见 stripHarnessBlocks）
const LEADING_BLOCK = /^\s*<([A-Za-z-]+)>[\s\S]*?<\/\1>\s*/;

export type ParsedBlock =
  | { kind: "user_text"; uuid: string; text: string; origin: string | null; sidechain: boolean }
  | { kind: "user_interrupt"; uuid: string }
  | { kind: "tool_result"; uuid: string; interrupted: boolean }
  | { kind: "assistant_text"; uuid: string; sidechain: boolean; stopReason: string | null; apiError: boolean; text: string }
  | { kind: "assistant_tool"; uuid: string; sidechain: boolean; name: string; input: unknown }
  | { kind: "turn_duration"; uuid: string };

export interface ConversationMeta { cwd: string | null; title: string | null; humanUsed: boolean }

type AssistantText = Extract<ParsedBlock, { kind: "assistant_text" }>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// 一行记录解析成对象；不是合法 JSON 或不是对象就 null。
function jsonObject(line: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(line);
    return isRecord(value) ? value : null;
  } catch {
    return null;
  }
}

function isTextItem(item: unknown): item is { type: "text"; text: string } {
  return isRecord(item) && item.type === "text" && typeof item.text === "string";
}

// content 里的文字：字符串就是它本身；数组就取其中 text 项的文字；其它情况是空串。
function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.filter(isTextItem).map((item) => item.text).join("\n");
}

// 用户消息的来源（human、task-notification……）：只看行顶层的 origin.kind，不看 message 里面的。
function originKind(record: Record<string, unknown>): string | null {
  return isRecord(record.origin) && typeof record.origin.kind === "string" ? record.origin.kind : null;
}

function isMissingFile(err: unknown): boolean {
  return err instanceof Error && "code" in err && err.code === "ENOENT";
}

// 是不是普通文件；读不了（没有权限之类）按不是处理，和列目录出错时一样不当成错误。
function isRegularFile(file: string): boolean {
  try {
    return statSync(file).isFile();
  } catch {
    return false;
  }
}

export function withHudPrefix(prompt: string): string {
  return HUD_PREFIX + HUD_SEPARATOR + prompt;
}

// 文字以 HUD_PREFIX 开头（前面可以有空白）就是眼镜发来的。
export function isGlassesMessage(text: string): boolean {
  return text.trimStart().startsWith(HUD_PREFIX);
}

// 去掉 HUD_PREFIX 和它后面紧跟的空白；没有前缀的文字原样返回。
export function stripHudPrefix(text: string): string {
  const start = text.trimStart();
  if (!start.startsWith(HUD_PREFIX)) return text;
  return start.slice(HUD_PREFIX.length).replace(/^\s+/, "");
}

// Claude Code 自己写在用户文字开头的块：斜杠命令那一行是 <local-command-caveat>、<command-message>、<command-name>、<command-args>，
// 电脑上输入的一行前面也可能先有一个或几个 <task-notification>（2026-12-24 实测：state 帧的 turn.prompt 以 <task-notification> 开头）。
// 开头连续的这种 <名字>…</名字>（名字只有字母和连字符）连同前后的空白一起去掉，直到开头不再是这种块；返回剩下的文字，可能是空串
export function stripHarnessBlocks(text: string): string {
  for (;;) {
    const rest = text.replace(LEADING_BLOCK, "");
    if (rest === text) return text;
    text = rest;
  }
}

// 第一条用户文字去掉开头的块之后什么都不剩时的标题：其中第一个 <command-name> 的内容（斜杠命令那一行）写成「斜杠命令 /名字」；没有它就没有可显示的标题
function slashCommandTitle(text: string): string {
  const name = /<command-name>([\s\S]*?)<\/command-name>/.exec(text)?.[1]?.trim();
  return name ? `斜杠命令 ${name}` : NO_DISPLAY_TITLE;
}

/**
 * 找 <home>/.claude/projects 下各目录顶层的 <sessionId>.jsonl（会话目录下 subagents/ 里的不算）。
 * 返回第一个找到的绝对路径，没有就 null。会话 id 里带路径分隔符的不找。
 * 注释里不能写 projects 目录的通配写法：其中的星号紧跟斜杠会提前结束这段注释。
 */
export function findTranscriptFile(home: string, sessionId: string): string | null {
  if (sessionId.includes("/") || sessionId.includes("\\")) return null;
  const projects = path.join(home, ".claude", "projects");
  let entries: Dirent[];
  try {
    entries = readdirSync(projects, { withFileTypes: true });
  } catch {
    return null; // 目录不存在或读不了：当作没有
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const candidate = path.resolve(projects, entry.name, `${sessionId}.jsonl`);
    if (isRegularFile(candidate)) return candidate;
  }
  return null;
}

/**
 * 把一行记录（不带换行）变成小块。只认这几类：用户文字、终端里按 Esc 的标记、工具结果、助手文字、工具调用、一轮的时长；
 * 用户行的 content 是数组时，tool_result 按项的顺序各成一块，text 项的文字合成一条 user_text 放在最后。
 * 其它类型、不合法的 JSON、认得的类型但没有字符串 uuid 或字段对不上的，一律返回 []，不抛。
 */
export function parseLine(line: string): ParsedBlock[] {
  const record = jsonObject(line);
  if (record === null || typeof record.uuid !== "string") return [];
  const { type, uuid } = record;
  const sidechain = record.isSidechain === true;
  const message = isRecord(record.message) ? record.message : null;
  if (type === "user") {
    if (message === null) return [];
    // 整行文字就是那句标记：单独成一块，不当用户文字（标题、最后一条用户文字、开一轮都不认它）
    if (INTERRUPT_MARKER.test(textOf(message.content))) return [{ kind: "user_interrupt", uuid }];
    const origin = originKind(record);
    const { content } = message;
    if (typeof content === "string") return [{ kind: "user_text", uuid, text: content, origin, sidechain }];
    if (!Array.isArray(content)) return [];
    const blocks: ParsedBlock[] = [];
    const texts: string[] = [];
    for (const item of content) {
      if (!isRecord(item)) continue;
      if (item.type === "tool_result") {
        blocks.push({ kind: "tool_result", uuid, interrupted: textOf(item.content).startsWith("[Tool call interrupted") });
      } else if (item.type === "text") {
        if (typeof item.text !== "string") return []; // 字段对不上：整行跳过
        texts.push(item.text);
      }
    }
    if (texts.length > 0) blocks.push({ kind: "user_text", uuid, text: texts.join("\n"), origin, sidechain });
    return blocks;
  }
  if (type === "assistant") {
    if (message === null) return [];
    const stopReason = typeof message.stop_reason === "string" ? message.stop_reason : null;
    const apiError = record.isApiErrorMessage === true;
    const { content } = message;
    const textBlock = (text: string): ParsedBlock => ({ kind: "assistant_text", uuid, sidechain, stopReason, apiError, text });
    if (typeof content === "string") return [textBlock(content)];
    if (!Array.isArray(content)) return [];
    const blocks: ParsedBlock[] = [];
    for (const item of content) {
      if (!isRecord(item)) continue;
      if (item.type === "text") {
        if (typeof item.text !== "string") return []; // 字段对不上：整行跳过
        blocks.push(textBlock(item.text));
      } else if (item.type === "tool_use") {
        if (typeof item.name !== "string") return [];
        blocks.push({ kind: "assistant_tool", uuid, sidechain, name: item.name, input: item.input ?? null });
      }
    }
    return blocks;
  }
  if (type === "system" && record.subtype === "turn_duration") return [{ kind: "turn_duration", uuid }];
  return [];
}

/**
 * 顺着文件流式读：cwd 是最后见到的字符串 cwd；标题是最后一条 ai-title 行的 aiTitle，整个文件都没有就取第一条用户文字去掉 HUD 前缀、
 * 去掉开头的块、压成一行后的前 30 个码点（第一条消息是眼镜发的时，标题是用户说的话，不是前缀）；
 * 块后面什么都不剩时是「斜杠命令 /名字」（见 slashCommandTitle）。humanUsed 在见到第一条 origin.kind 是 human 的用户消息后为真。
 * 三项都知道了就可以不等文件读完。文件还不存在时三项都是空值。
 */
export async function readMeta(path: string): Promise<ConversationMeta> {
  const input = createReadStream(path, { encoding: "utf8" });
  const lines = createInterface({ input, crlfDelay: Infinity });
  const meta: ConversationMeta = { cwd: null, title: null, humanUsed: false };
  let firstUserText: string | null = null;
  try {
    for await (const line of lines) {
      const record = jsonObject(line);
      if (record === null) continue;
      if (typeof record.cwd === "string") meta.cwd = record.cwd;
      if (record.type === "ai-title" && typeof record.aiTitle === "string") meta.title = record.aiTitle;
      if (record.type === "user") {
        if (originKind(record) === "human") meta.humanUsed = true;
        if (firstUserText === null) {
          for (const block of parseLine(line)) {
            if (block.kind === "user_text") {
              firstUserText = block.text;
              break;
            }
          }
        }
      }
      if (meta.cwd !== null && meta.title !== null && meta.humanUsed) break;
    }
  } catch (err) {
    if (isMissingFile(err)) return { cwd: null, title: null, humanUsed: false };
    throw err;
  } finally {
    lines.close();
    input.destroy();
  }
  if (meta.title === null && firstUserText !== null) {
    const shown = stripHarnessBlocks(stripHudPrefix(firstUserText));
    meta.title = shown === "" ? slashCommandTitle(firstUserText) : singleLine(shown, TITLE_CODE_POINTS);
  }
  return meta;
}

/**
 * 只读文件末尾至多 maxBytes 字节（不足就整份读），按 \n 切成行。从文件中间开始读时第一行可能被截断，丢掉。
 * 文件不存在时返回 null。
 */
async function readTailLines(file: string, maxBytes: number): Promise<string[] | null> {
  const handle = await open(file, "r").catch((err: unknown) => {
    if (isMissingFile(err)) return null;
    throw err;
  });
  if (handle === null) return null;
  try {
    const size = (await handle.stat()).size;
    const offset = Math.max(0, size - maxBytes);
    const buffer = Buffer.alloc(size - offset);
    let filled = 0;
    while (filled < buffer.length) {
      const { bytesRead } = await handle.read(buffer, filled, buffer.length - filled, offset + filled);
      if (bytesRead === 0) break;
      filled += bytesRead;
    }
    const lines = buffer.toString("utf8", 0, filled).split("\n");
    if (offset > 0) lines.shift();
    return lines;
  } finally {
    await handle.close();
  }
}

/**
 * 只看文件最后 META_READ_BYTES 字节：permissionMode 是最后一条带字符串 permissionMode 的行的值，不分类型
 * （真实文件里带权限模式的 user 行离末尾中位数约 340 KB，permission-mode 元数据行就在末尾附近，所以两类都算）；
 * model 是最后一条不是接口出错消息（isApiErrorMessage 不为真）的助手行的 message.model，接口出错的行上 model 是 <synthetic>。
 * 没见到的键不出现。文件不存在时没有键。
 */
export async function readLastMessageInfo(path: string): Promise<{ permissionMode?: string; model?: string }> {
  const lines = await readTailLines(path, META_READ_BYTES);
  let permissionMode: string | undefined;
  let model: string | undefined;
  for (const line of lines ?? []) {
    const record = jsonObject(line);
    if (record === null) continue;
    if (typeof record.permissionMode === "string") permissionMode = record.permissionMode;
    if (record.type === "assistant" && record.isApiErrorMessage !== true && isRecord(record.message) && typeof record.message.model === "string") {
      model = record.message.model;
    }
  }
  return {
    ...(permissionMode === undefined ? {} : { permissionMode }),
    ...(model === undefined ? {} : { model }),
  };
}

/**
 * 启动时快照里 lastReply 的来源（设计 6.9）：在同一个末尾窗口里找最后一个 turn_duration，也就是最后一轮正常结束的对话。
 * 回复是它前面、上一个 turn_duration 之后那些 stopReason 为 end_turn 的 assistant_text 用 \n\n 连起来的文字，
 * 一条都没有就取这一段里最后一个 assistant_text。它前面最后一条 user_text 带 HUD 前缀时来源是 glasses，否则是 terminal。
 * 窗口里没有 turn_duration、或那一段里没有任何 assistant_text，返回 null。文件不存在也是 null。
 */
export async function readLastReply(path: string): Promise<{ text: string; origin: TurnOrigin } | null> {
  const lines = await readTailLines(path, META_READ_BYTES);
  let reply: { text: string; origin: TurnOrigin } | null = null;
  let turnTexts: AssistantText[] = []; // 这一段里的 assistant_text
  let lastUserText: string | null = null;
  for (const line of lines ?? []) {
    for (const block of parseLine(line)) {
      if (block.kind === "assistant_text") {
        turnTexts.push(block);
      } else if (block.kind === "user_text") {
        lastUserText = block.text;
      } else if (block.kind === "turn_duration") {
        // 每一个 turn_duration 都结算一次：这一段没有助手文字就是 null，不保留前一段的回复。
        const ended = turnTexts.filter((b) => b.stopReason === "end_turn");
        const chosen = ended.length > 0 ? ended : turnTexts.slice(-1);
        reply = chosen.length === 0 ? null : { text: chosen.map((b) => b.text).join("\n\n"), origin: isGlassesMessage(lastUserText ?? "") ? "glasses" : "terminal" };
        turnTexts = [];
      }
    }
  }
  return reply;
}

// 从文件末尾向前至多读 LAST_USER_READ_BYTES 字节，取最后一条不是子任务的用户文字；没有就 null。文件不存在也是 null。
export async function readLastUserText(path: string): Promise<string | null> {
  const lines = await readTailLines(path, LAST_USER_READ_BYTES);
  let text: string | null = null;
  for (const line of lines ?? []) {
    for (const block of parseLine(line)) {
      if (block.kind === "user_text" && !block.sidechain) text = block.text;
    }
  }
  return text;
}

// 给界面上看的一行工具摘要：Bash 取 command 的第一行；其它工具取 input 的 JSON（不是对象或数组就 String），做不了就空串。
export function summarizeToolUse(name: string, input: unknown): string {
  try {
    if (name === "Bash" && isRecord(input) && typeof input.command === "string") return input.command.split(/\r?\n/, 1)[0];
    return typeof input === "object" && input !== null ? JSON.stringify(input) : String(input);
  } catch {
    return "";
  }
}

// 连续的空白压成一个空格、去掉首尾空白；超过 max 个码点就截到 max - 1 个再加 "…"（总长不超过 max）。
export function singleLine(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  const points = Array.from(flat);
  if (points.length <= max) return flat;
  return points.slice(0, Math.max(max - 1, 0)).join("") + "…";
}

// 最后一个不是子任务的 AskUserQuestion 调用：它的问题（input.questions[].question）用空格连起来。
// 没有这样的调用、或从它里面取不到问题文字，都是 null，让调用方用自己的兜底文字。
export function findQuestion(blocks: ParsedBlock[]): string | null {
  const block = blocks.findLast((b) => b.kind === "assistant_tool" && !b.sidechain && b.name === "AskUserQuestion");
  if (block === undefined || block.kind !== "assistant_tool") return null;
  const questions = isRecord(block.input) && Array.isArray(block.input.questions) ? block.input.questions : [];
  const texts = questions.filter(isRecord).map((question) => question.question).filter((question): question is string => typeof question === "string");
  return texts.length === 0 ? null : texts.join(" ");
}

export interface TailEvent { blocks: ParsedBlock[]; rewritten: boolean }
export interface TailerOptions { onBlocks: (event: TailEvent) => void; intervalMs?: number /* 默认 400 */; missingIntervalMs?: number /* 默认 2000 */ }

// 每次检查比对哈希的文件开头字节数；见过的 uuid 的上限，满了从最旧的丢。
const HEAD_BYTES = 4096;
const SEEN_LIMIT = 20000;

// 跟读的阶段：start 刚开始跟、还没看过文件；waiting 文件还不存在；lost 跟过的文件不见了；following 正在跟。
type TailPhase = "start" | "waiting" | "lost" | "following";

// 一段字节的摘要（十六进制）：只用来发现文件被改写，不带出这个文件。
const digest = (bytes: Buffer): string => createHash("sha1").update(bytes).digest("hex");

// 系统读写出错：错误对象带字符串 code（ENOENT、EBUSY、EPERM、EACCES……）。只有这种才跳过、下一次再试。
function isSystemError(err: unknown): boolean {
  return err instanceof Error && "code" in err && typeof err.code === "string";
}

/**
 * 从 file 的 start 读到 end（不含），按 \n 切成完整的行逐行交给 onLine，返回最后一个换行之后的位置（没换行的末尾不算）。
 * 一块一块地读：内存里只有当前这一块和还没结束的那一行，整个文件从不整份读进来。
 * 读流通过 node:fs 默认导出上的 createReadStream 建，测试才能用它换成会出错或很慢的替身。
 */
async function scanLines(file: string, start: number, end: number, onLine: (line: string) => void): Promise<number> {
  if (end <= start) return start;
  const input = fs.createReadStream(file, { start, end: end - 1 });
  let offset = start;        // 当前这一块第一个字节在文件里的位置
  let after = start;         // 最后一个交给 onLine 的换行之后的位置
  let held: Buffer[] = [];   // 还没见到换行的那一行的开头部分
  try {
    for await (const chunk of input) {
      const block: Buffer = chunk;
      let from = 0;
      let nl = block.indexOf(0x0a, from);
      while (nl !== -1) {
        held.push(block.subarray(from, nl));
        onLine(Buffer.concat(held).toString("utf8"));
        held = [];
        from = nl + 1;
        after = offset + from;
        nl = block.indexOf(0x0a, from);
      }
      if (from < block.length) held.push(block.subarray(from));
      offset += block.length;
    }
  } finally {
    input.destroy();
  }
  return after;
}

/**
 * 跟读会话记录：定时器轮询（不用 fs.watch，Windows 上别的进程改写文件时它不可靠），每次检查把新出现的完整行解析成块，
 * 合成一批交给 onBlocks。记三个状态：已读到的字节位置、文件开头 4 KiB 的哈希、见过的 uuid（有上限的集合）。
 * - 开始跟时文件已存在：先从头流式读一遍，只把 uuid 记进集合、什么都不交，然后从末尾跟，只交新增的完整行；
 *   文件还不存在：每 missingIntervalMs 看一次，出现后从头读一遍交出去（rewritten 为 false）。
 * - 开头 4 KiB 的哈希变了，或者文件比已读的位置短（跟过的文件不见了再出现也一样）：从头重读，见过的 uuid 不再交，
 *   这一批带 rewritten: true，没有新块也交（调用方由此知道文件被改写过）。平常的检查没有新块就不交。
 *   哈希按上次比过的字节数比：文件只是变长（还不到 4 KiB）不算改写。
 * - 最后一段没有换行的内容先留着，位置停在最后一个换行；每次检查只读上次位置到文件末尾；检查之间不重叠。
 * - 系统读写出错（文件正被替换、被占用）这一次什么都不交、状态也不改（这一次见到的 uuid 读完整段成功才记），下一次再看；
 *   其它异常和 onBlocks 抛出的异常是毛病，照常抛出，不在这里接。
 * - stop() 之后不再调用 onBlocks（正在跑的那次检查也不交），不留计时器；可以多次调用。
 */
export function tailTranscript(path: string, opts: TailerOptions): { stop(): void } {
  const intervalMs = opts.intervalMs ?? 400;
  const missingIntervalMs = opts.missingIntervalMs ?? 2000;
  const head = Buffer.allocUnsafe(HEAD_BYTES); // 每次检查读文件开头用；检查不重叠，所以可以共用
  // 开始跟的这一刻文件在不在要同步看一眼：之后第一次检查落在文件出现之前还是之后是说不准的，而两种情况的交法不同。
  let phase: TailPhase = existsSync(path) ? "start" : "waiting";
  let position = 0;                      // 已读到的位置：最后一个完整行的换行之后
  let headHash: string | null = null;    // 上次比对的文件开头的哈希；null 表示手上没有这份文件
  let headBytes = HEAD_BYTES;            // 上次哈希覆盖的字节数
  const seen = new Set<string>();
  let stopped = false;
  let timer: NodeJS.Timeout | null = null;

  // uuid 第一次见到才返回 true；集合满了先丢最旧的（Set 按插入顺序迭代）。
  function firstSeen(uuid: string): boolean {
    if (seen.has(uuid)) return false;
    seen.add(uuid);
    if (seen.size > SEEN_LIMIT) {
      const oldest = seen.values().next().value;
      if (oldest !== undefined) seen.delete(oldest);
    }
    return true;
  }

  // 一次检查里读文件的部分。结果都是新值，读完、关好句柄才返回；中途出错就抛出去，由 check 决定跳过还是照常抛。
  async function inspect(handle: FileHandle): Promise<{ position: number; headHash: string; headBytes: number; staged: Set<string>; event: TailEvent | null }> {
    // 这一次新看到的 uuid 先记在这里，整段读成功才并进 seen；中途出错下一次重读同一段时，这些行才不会被当成已经交出去的。
    const staged = new Set<string>();
    const fresh: ParsedBlock[] = [];
    // 一行的 uuid 见过（或者在这一次里已经收下）就跳过；不然收下它的块。一行可以有几块，共用这个 uuid。
    const collect = (line: string): void => {
      const blocks = parseLine(line);
      if (blocks.length === 0) return;
      const { uuid } = blocks[0];
      if (seen.has(uuid) || staged.has(uuid)) return;
      staged.add(uuid);
      fresh.push(...blocks);
    };
    try {
      const size = (await handle.stat()).size;
      const { bytesRead } = await handle.read(head, 0, HEAD_BYTES, 0);
      const prefix = head.subarray(0, bytesRead);
      const headChanged = headHash === null || bytesRead < headBytes || digest(prefix.subarray(0, headBytes)) !== headHash;
      // 平常的一次（正在跟、开头没变、没变短）只读新增的部分；其它情况（改写或截短、重新出现、刚开始跟）从头读一遍，见过的块靠 uuid 去重。
      const ordinary = phase === "following" && !headChanged && size >= position;
      const reached = await scanLines(path, ordinary ? position : 0, size, collect);
      let event: TailEvent | null = null;
      if (ordinary || phase === "waiting") {
        // 文件本来还不存在：出现后交出去的不算改写；两种情况没有新块都不交
        if (fresh.length > 0) event = { blocks: fresh, rewritten: false };
      } else if (phase !== "start") {
        // 开始跟时已有的内容只记 uuid、不交；改写过的没有新块也交，让调用方知道文件被改写过
        event = { blocks: fresh, rewritten: true };
      }
      return { position: reached, headHash: digest(prefix), headBytes: bytesRead, staged, event };
    } finally {
      await handle.close();
    }
  }

  async function check(): Promise<void> {
    timer = null;
    if (stopped) return;
    let event: TailEvent | null = null;
    try {
      const handle = await open(path, "r").catch((err: unknown) => {
        if (isMissingFile(err)) return null;
        throw err;
      });
      if (handle === null) {
        // 文件不在：等它出现。跟过的文件不见了也回到这种状态，再出现时按重读处理。
        position = 0;
        headHash = null;
        if (phase === "following") phase = "lost";
        else if (phase === "start") phase = "waiting";
      } else {
        const outcome = await inspect(handle);
        // 读整段成功、句柄也关好了才改状态：这一次见到的 uuid 并进集合，位置和哈希换成新值。
        for (const uuid of outcome.staged) firstSeen(uuid);
        position = outcome.position;
        headHash = outcome.headHash;
        headBytes = outcome.headBytes;
        phase = "following";
        event = outcome.event;
      }
    } catch (err) {
      // 只有系统读写出错（文件正被替换、被占用）才跳过这一次、下一次再看；别的异常是毛病，照常抛出。
      if (!isSystemError(err)) throw err;
    }
    if (stopped) return;
    if (event !== null) opts.onBlocks(event);
    if (stopped) return;
    timer = setTimeout(() => { void check(); }, phase === "waiting" || phase === "lost" ? missingIntervalMs : intervalMs);
  }

  function stop(): void {
    stopped = true;
    if (timer !== null) clearTimeout(timer);
    timer = null;
  }

  timer = setTimeout(() => { void check(); }, 0);
  return { stop };
}
