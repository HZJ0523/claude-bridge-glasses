// 中继在两次运行之间留下的两个文件：state.json（上次的目录与对话、停下的那一刻是否有回合在跑）和
// audit.jsonl（一行一个事件，给用户在桌前核对眼镜让电脑做了什么）。
// 审计日志是全工程唯一一处把任意数据落盘的地方，所以写入前去掉名为 token、authorization、env 的属性。

import { appendFileSync, mkdirSync, renameSync, statSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";

export const AUDIT_ROTATE_BYTES = 5_242_880;

export interface SavedState {
  cwd: string;
  sessionId: string;
  shortId: string;
  title: string;
  savedAt: string;
  turnInProgress: boolean;
}

const STATE_FILE = "state.json";
const AUDIT_FILE = "audit.jsonl";

// 设计的安全边界：token 和环境变量不进任何日志。按键名去掉，不看值。
const SECRET_KEYS = new Set(["token", "authorization", "env"]);

// 原型是 Object.prototype 或 null 的对象；Date、类实例之类不算。
function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

// 只有"文件不存在"才当成还没有这个文件；别的文件系统错误照常抛给调用方，不吞。
function isMissing(err: unknown): boolean {
  return err instanceof Error && "code" in err && err.code === "ENOENT";
}

function isSavedState(value: unknown): value is SavedState {
  if (!isPlainObject(value)) return false;
  return typeof value.cwd === "string" && typeof value.sessionId === "string" && typeof value.shortId === "string"
    && typeof value.title === "string" && typeof value.savedAt === "string" && typeof value.turnInProgress === "boolean";
}

/**
 * 读 <dir>/state.json。文件不存在、不是合法的 JSON、或者六个字段里有缺的或类型不对的，返回 null；
 * 别的键忽略，返回的对象只有这六个字段。
 */
export async function readState(dir: string): Promise<SavedState | null> {
  let text: string;
  try {
    text = await readFile(path.join(dir, STATE_FILE), "utf8");
  } catch (err) {
    if (isMissing(err)) return null;
    throw err;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isSavedState(parsed)) return null;
  const { cwd, sessionId, shortId, title, savedAt, turnInProgress } = parsed;
  return { cwd, sessionId, shortId, title, savedAt, turnInProgress };
}

// 目录不存在就建。先写 state.json.tmp 再改名覆盖 state.json：每轮开始、结束都会重写，写到一半断电也不能留下半截文件。
export async function writeState(dir: string, state: SavedState): Promise<void> {
  await mkdir(dir, { recursive: true });
  const tmp = path.join(dir, STATE_FILE + ".tmp");
  await writeFile(tmp, JSON.stringify(state), "utf8");
  await rename(tmp, path.join(dir, STATE_FILE));
}

// JSON.stringify 的替换函数：它走到的每一层（嵌套对象、数组、类实例、toJSON 返回的对象）上，
// 名为 token、authorization、env 的键都去掉（返回 undefined 的键不写进去）。只影响写出去的文本，不改调用方的对象。
function omitSecrets(key: string, value: unknown): unknown {
  return SECRET_KEYS.has(key) ? undefined : value;
}

export class AuditLog {
  readonly path: string;

  constructor(dir: string) {
    mkdirSync(dir, { recursive: true });
    this.path = path.join(dir, AUDIT_FILE);
  }

  // 一行是 JSON.stringify({ t, kind, data }, omitSecrets) 加一个换行，UTF-8；大小按字节算。
  // 追加之前先看大小：文件不为空，而且加上这一行会超过 AUDIT_ROTATE_BYTES，就先把 audit.jsonl 改名成 audit.jsonl.1（覆盖旧的），再写进新的文件。
  // 一行自己就超过上限的，照常写进新文件，不反复轮转。
  append(kind: string, data: Record<string, unknown>): void {
    const line = JSON.stringify({ t: new Date().toISOString(), kind, data }, omitSecrets) + "\n";
    let size = 0;
    try {
      size = statSync(this.path).size;
    } catch (err) {
      if (!isMissing(err)) throw err; // 文件还不存在：没有可轮转的
    }
    if (size > 0 && size + Buffer.byteLength(line) > AUDIT_ROTATE_BYTES) renameSync(this.path, this.path + ".1");
    appendFileSync(this.path, line, "utf8");
  }
}
