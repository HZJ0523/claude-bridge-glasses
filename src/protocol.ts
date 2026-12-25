// 眼镜端 ↔ 中继的帧协议：常量、类型、入站帧校验、出站帧编码。

export const PROTOCOL_VERSION = 1;
export const DEFAULT_HOST = "0.0.0.0";
export const DEFAULT_PORT = 8787;
export const PROMPT_MAX_CHARS = 2000;
export const REPLY_MAX_CHARS = 600;
export const FRAME_MAX_BYTES = 16384;
export const CLOSE_UNAUTHORIZED = 4401;
export const CLOSE_BAD_FRAME = 4402;

export type ClientKind = "glasses" | "mock" | "other";
export type ErrorCode = "busy" | "bad_request" | "rate_limited" | "session_unavailable";
export type TurnOrigin = "glasses" | "terminal";
export type Phase = "idle" | "working" | "waiting";
export type ActivitySource = "main" | "subagent";
export type ActivityKind = "text" | "tool";

export interface Activity {
  turn: number;
  source: ActivitySource;
  kind: ActivityKind;
  tool?: string;
  text: string;
}

export interface Snapshot {
  phase: Phase;
  turn?: { n: number; origin: TurnOrigin; prompt: string };
  turnElapsedMs: number;
  lastActivity?: Activity;
  lastReply?: { turn: number; origin: TurnOrigin; text: string; truncated: boolean };
  pendingQuestion?: string;
  notice?: string;
}

export interface SessionInfo {
  id: string;
  title: string;
  cwd: string;
  running: boolean;
  permissionMode?: string;
  model?: string;
}

export type ClientFrame =
  | { v: 1; type: "hello"; token: string; client: ClientKind }
  | { v: 1; type: "prompt"; id: string; text: string }
  | { v: 1; type: "interrupt" }
  | { v: 1; type: "ping"; nonce: string };

export type RelayFrame =
  | { v: 1; type: "welcome"; state: Snapshot; session: SessionInfo; server: { version: string; cwd: string } }
  | { v: 1; type: "state"; state: Snapshot }
  | ({ v: 1; type: "activity" } & Activity)
  | { v: 1; type: "reply"; turn: number; origin: TurnOrigin; text: string; truncated: boolean }
  | { v: 1; type: "turn_end"; turn: number; origin: TurnOrigin; status: "ok" | "interrupted" | "error"; error?: string }
  | { v: 1; type: "error"; code: ErrorCode; message: string; refId?: string }
  | { v: 1; type: "pong"; nonce: string };

export class FrameError extends Error {
  kind: "shape" | "unknown_type";

  constructor(message: string, kind: "shape" | "unknown_type") {
    super(message);
    this.kind = kind;
  }
}

const PROMPT_ID_MAX_CHARS = 128;

function shapeError(message: string): FrameError {
  return new FrameError(message, "shape");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function isClientKind(value: unknown): value is ClientKind {
  return value === "glasses" || value === "mock" || value === "other";
}

/**
 * 解析并校验眼镜端发来的一帧文本，只保留已知字段。
 * 校验失败抛 FrameError（kind "shape"）；type 不认识抛 FrameError（kind "unknown_type"）。
 * 错误消息里不回显帧内容：畸形帧可能带着 token。
 */
export function parseClientFrame(raw: string): ClientFrame {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw shapeError("帧不是合法的 JSON");
  }
  if (!isRecord(value)) throw shapeError("帧必须是 JSON 对象");
  if (value.v !== PROTOCOL_VERSION) throw shapeError(`协议版本 v 必须是 ${PROTOCOL_VERSION}`);
  const { type } = value;
  if (typeof type !== "string") throw shapeError("帧的 type 必须是字符串");

  switch (type) {
    case "hello": {
      const { token, client } = value;
      if (!isNonEmptyString(token)) throw shapeError("hello.token 必须是非空字符串");
      if (!isClientKind(client)) throw shapeError("hello.client 只能是 glasses、mock 或 other");
      return { v: 1, type: "hello", token, client };
    }
    case "prompt": {
      const { id, text } = value;
      if (typeof id !== "string" || id.length === 0 || id.length > PROMPT_ID_MAX_CHARS) {
        throw shapeError(`prompt.id 必须是 1 到 ${PROMPT_ID_MAX_CHARS} 字符的字符串`);
      }
      if (typeof text !== "string") throw shapeError("prompt.text 必须是字符串");
      const trimmed = text.trim();
      if (trimmed.includes("\u0000")) throw shapeError("prompt.text 不能包含空字符");
      const length = Array.from(trimmed).length;
      if (length === 0 || length > PROMPT_MAX_CHARS) {
        throw shapeError(`prompt.text 去掉首尾空白后必须是 1 到 ${PROMPT_MAX_CHARS} 个码点`);
      }
      return { v: 1, type: "prompt", id, text: trimmed };
    }
    case "interrupt":
      return { v: 1, type: "interrupt" };
    case "ping": {
      const { nonce } = value;
      if (!isNonEmptyString(nonce)) throw shapeError("ping.nonce 必须是非空字符串");
      return { v: 1, type: "ping", nonce };
    }
    default:
      throw new FrameError("不认识的帧类型", "unknown_type");
  }
}

// 序列化出站帧，v 固定写成 PROTOCOL_VERSION。
export function encodeFrame(frame: RelayFrame): string {
  return JSON.stringify({ ...frame, v: PROTOCOL_VERSION });
}

// 按码点（不是 UTF-16 码元）截断到 max 个码点。
export function clampText(text: string, max: number): { text: string; truncated: boolean } {
  const codePoints = Array.from(text);
  if (codePoints.length <= max) return { text, truncated: false };
  return { text: codePoints.slice(0, max).join(""), truncated: true };
}
