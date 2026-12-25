// 解析 claude 命令输出的纯函数，不启动任何进程：全工程唯一认得 Claude Code 输出格式的地方。
// 会话列表（claude agents --json）、唤醒后台会话时打印的短 id 和备注（claude --bg …）、版本、帮助里列出的子命令。
// 错误消息只说哪里不对，不回显输出本身：输出里可能有会话名和路径。

// 自检对照的版本：行为只在这个版本上验证过。
export const VERIFIED_CLI_VERSION = "2.1.358";

// 输出格式对不上时抛这个；name 写死成类名，日志里认得出是格式问题。
export class FormatError extends Error {
  name = "FormatError";
}

export interface AgentsRow {
  id: string | null;
  sessionId: string;
  cwd: string;
  kind: "background" | "interactive";
  name: string | null;
  status: string | null;
  state: string | null;
}

export type SessionStatus = "taken" | "stopped" | "busy" | "idle" | "waiting" | "unknown";

export interface WakeResult {
  printedId: string | null;
  copyId: string | null;
  savedOptions: string[];
  notTrusted: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isKind(value: unknown): value is AgentsRow["kind"] {
  return value === "background" || value === "interactive";
}

// 缺了或不是字符串一律按 null。
function stringOrNull(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

/**
 * 解析 claude agents --json 的输出：一个 JSON 数组，空数组合法（没有会话）。
 * 每一行都要有字符串的 sessionId、cwd，kind 只能是 background 或 interactive，否则抛 FormatError。
 * id、name、status、state 缺了或不是字符串按 null；其它字段丢掉。
 */
export function parseAgents(raw: string): AgentsRow[] {
  let value: unknown;
  try {
    value = JSON.parse(raw.trim());
  } catch {
    throw new FormatError("claude agents 的输出不是合法的 JSON");
  }
  if (!Array.isArray(value)) throw new FormatError("claude agents 的输出不是 JSON 数组");
  const items: unknown[] = value;
  return items.map((item, index) => {
    const n = index + 1;
    if (!isRecord(item)) throw new FormatError(`claude agents 的第 ${n} 行不是对象`);
    const { sessionId, cwd, kind } = item;
    if (typeof sessionId !== "string") throw new FormatError(`claude agents 的第 ${n} 行的 sessionId 必须是字符串`);
    if (typeof cwd !== "string") throw new FormatError(`claude agents 的第 ${n} 行的 cwd 必须是字符串`);
    if (!isKind(kind)) throw new FormatError(`claude agents 的第 ${n} 行的 kind 只能是 background 或 interactive`);
    return {
      id: stringOrNull(item.id),
      sessionId,
      cwd,
      kind,
      name: stringOrNull(item.name),
      status: stringOrNull(item.status),
      state: stringOrNull(item.state),
    };
  });
}

/**
 * 按设计 6.5 的表判断一个会话的状态，顺序不能换：
 * 有同 sessionId 的 interactive 行 → taken（不管它的 status 是什么）；
 * 否则看这个会话所有 background 行的 status，取最忙的：有 busy、working → busy；有 waiting、blocked → waiting；有 idle、done → idle；
 * 都不是（包括没有 status 键的残留登记）→ unknown；没有这个会话的行 → stopped。
 */
export function classify(rows: AgentsRow[], sessionId: string): SessionStatus {
  const own = rows.filter((row) => row.sessionId === sessionId);
  if (own.length === 0) return "stopped";
  if (own.some((row) => row.kind === "interactive")) return "taken";
  const statuses = own.filter((row) => row.kind === "background").map((row) => row.status);
  if (statuses.some((status) => status === "busy" || status === "working")) return "busy";
  if (statuses.some((status) => status === "waiting" || status === "blocked")) return "waiting";
  if (statuses.some((status) => status === "idle" || status === "done")) return "idle";
  return "unknown";
}

// 这个会话的短 id：只认 background 行的 id；没有这样的行或 id 为空就 null。
export function shortIdOf(rows: AgentsRow[], sessionId: string): string | null {
  return rows.find((row) => row.kind === "background" && row.sessionId === sessionId)?.id ?? null;
}

// 正则第一个捕获组；没匹配到就 null。
function firstMatch(pattern: RegExp, text: string): string | null {
  return pattern.exec(text)?.[1] ?? null;
}

// 括号里逗号分开的每一项只留名字：去掉首尾空白后的第一个词，而且必须是 --xxx 的形式，其它丢掉。
// 值不带出来：值可能是放着密钥的设置文件路径，而这些名字会显示在眼镜界面上。
function savedOptionNames(list: string): string[] {
  return list.split(",").map((item) => item.trim().split(/\s+/)[0]).filter((name) => /^--[\w-]+$/.test(name));
}

/**
 * 解析 claude --bg … 的输出：标准输出（backgrounded · <短 id>）和标准错误（note: …）由调用方拼成一段文字。
 * printedId 是 backgrounded · 后面的 8 位小写十六进制；copyId 是 "copy as <id>" 或 "copy of that conversation as <id>" 里的 id；
 * 短 id 正好 8 位，后面不能再跟十六进制字符。savedOptions 是 "with its saved options (…)" 括号里逗号分开的选项名（只有名字）；
 * 输出里有 Workspace not trusted 时 notTrusted 为真。
 */
export function parseWakeOutput(out: string): WakeResult {
  // · 是 U+00B7（MIDDLE DOT），前后各一个空格，照 2.1.353 的真实输出。
  const saved = /with its saved options \(([^)]*)\)/.exec(out)?.[1];
  return {
    printedId: firstMatch(/backgrounded · ([0-9a-f]{8})(?![0-9a-f])/, out),
    copyId: firstMatch(/copy (?:of that conversation )?as ([0-9a-f]{8})(?![0-9a-f])/, out),
    savedOptions: saved === undefined ? [] : savedOptionNames(saved),
    notTrusted: out.includes("Workspace not trusted"),
  };
}

// 第一个单独站在一行开头（前面可以有空白）的 major.minor.patch 版本号；前面有别的字的不算（例如 "Update available: 2.1.360"），没有就 null。
export function parseVersionOutput(out: string): string | null {
  return /^\s*(\d+\.\d+\.\d+)/m.exec(out)?.[1] ?? null;
}

// 自检要找的三项，按这个顺序报缺。只有列在一行开头的才算有（前面可以有缩进），句子里提到的不算。
// --bg 是选项：后面不能再跟字母、数字或 -（--background、--bg-foo 都不算 --bg）。
// attach、agents 是子命令：后面必须紧跟空白、< 或 [（attachment、attach-foo 都不算 attach）。
const SUBCOMMANDS: [name: string, pattern: RegExp][] = [
  ["--bg", /^\s*--bg(?![\w-])/m],
  ["attach", /^\s*attach(?=[\s<[])/m],
  ["agents", /^\s*agents(?=[\s<[])/m],
];

// 帮助文字里没有列出的那几项：--bg、attach、agents。
export function missingSubcommands(helpText: string): string[] {
  return SUBCOMMANDS.filter(([, pattern]) => !pattern.test(helpText)).map(([name]) => name);
}
