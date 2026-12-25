// 配置：命令行参数 > 环境变量 CLAUDE_BRIDGE_* > <projectRoot>/bridge.config.json > 默认值。
// 另含 token 的生成与比较、本机非回环 IPv4 地址的列举。

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { networkInterfaces, type NetworkInterfaceInfo } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { DEFAULT_HOST, DEFAULT_PORT } from "./protocol.ts";

export const PROJECT_ROOT = fileURLToPath(new URL("../", import.meta.url));

export interface BridgeConfig {
  host: string;
  port: number;
  token?: string;
  cwd?: string;
  session?: string;
  claudePath: string;
  stateDir: string;
}

// 错误消息只说哪一项不对，不回显值：值可能是 token。
export class ConfigError extends Error {}

const CONFIG_FILE = "bridge.config.json";
const DEFAULT_CLAUDE_PATH = "claude";
const SESSION_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const CLI_OPTIONS = {
  host: { type: "string" },
  port: { type: "string" },
  token: { type: "string" },
  cwd: { type: "string" },
  session: { type: "string" },
  "claude-path": { type: "string" },
  "state-dir": { type: "string" },
} as const;

// 命令行参数名、环境变量名到 BridgeConfig 键的对应；配置文件的键就是 BridgeConfig 的键。
const CLI_KEYS: Record<string, keyof BridgeConfig> = {
  host: "host",
  port: "port",
  token: "token",
  cwd: "cwd",
  session: "session",
  "claude-path": "claudePath",
  "state-dir": "stateDir",
};
const ENV_KEYS: Record<string, keyof BridgeConfig> = {
  CLAUDE_BRIDGE_HOST: "host",
  CLAUDE_BRIDGE_PORT: "port",
  CLAUDE_BRIDGE_TOKEN: "token",
  CLAUDE_BRIDGE_CWD: "cwd",
  CLAUDE_BRIDGE_SESSION: "session",
  CLAUDE_BRIDGE_CLAUDE_PATH: "claudePath",
  CLAUDE_BRIDGE_STATE_DIR: "stateDir",
};
const STRING_KEYS = ["host", "token", "cwd", "session", "claudePath", "stateDir"] as const;

// 各来源给出的、尚未按值校验的配置；字符串键在读来源时已保证是字符串。
type RawConfig = Partial<Omit<BridgeConfig, "port">> & { port?: string | number };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parsePort(value: string | number): number {
  const text = String(value).trim();
  const port = text === "" ? NaN : Number(text);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new ConfigError("port 必须是 0 到 65535 的整数");
  return port;
}

function parseSession(value: string): string {
  if (value !== "new" && !SESSION_UUID.test(value)) throw new ConfigError("session 只能是 new 或小写 UUID");
  return value;
}

// 给了值但去掉首尾空白后是空的：不能用（port、cwd、session 另有各自的校验）。
function nonBlank(key: keyof BridgeConfig, value: string): string {
  if (value.trim() === "") throw new ConfigError(`${key} 不能是空的`);
  return value;
}

function existingDir(value: string): string {
  let isDirectory = false;
  try {
    isDirectory = statSync(value).isDirectory();
  } catch {
    // 不存在或无法访问，按不是目录处理
  }
  if (!isDirectory) throw new ConfigError("cwd 必须是已存在的目录");
  return value;
}

// 选项名：去掉前导 -、只取 = 前面的部分。值永远不进错误消息。
function optionName(arg: string): string {
  return arg.replace(/^-+/, "").split("=")[0];
}

// 按 parseArgs 的错误码给消息。不转发 Node 的消息：它会回显参数值，可能是 token。
function describeArgvError(argv: string[], err: unknown): string {
  const code = err instanceof Error && "code" in err ? err.code : undefined;
  switch (code) {
    case "ERR_PARSE_ARGS_UNKNOWN_OPTION": {
      // parseArgs 在选项位置遇到不认识的选项才报这个码，所以这里找到的第一个就是它。
      const option = argv.find((arg) => arg.startsWith("-") && !(optionName(arg) in CLI_OPTIONS))?.split("=")[0];
      return option === undefined ? "不认识的参数" : `不认识的参数 ${option}`;
    }
    case "ERR_PARSE_ARGS_INVALID_OPTION_VALUE":
      return "命令行参数缺少值，或以 - 开头的值没有写成 --参数=值";
    case "ERR_PARSE_ARGS_UNEXPECTED_POSITIONAL":
      return "不接受位置参数";
    default:
      return "命令行参数不合法";
  }
}

function parseArgv(argv: string[]) {
  try {
    return parseArgs({ args: argv, options: CLI_OPTIONS }).values;
  } catch (err) {
    throw new ConfigError(describeArgvError(argv, err));
  }
}

function readArgv(argv: string[]): RawConfig {
  const raw: RawConfig = {};
  for (const [name, value] of Object.entries(parseArgv(argv))) {
    if (value !== undefined) raw[CLI_KEYS[name]] = value;
  }
  return raw;
}

function readEnv(env: NodeJS.ProcessEnv): RawConfig {
  const raw: RawConfig = {};
  for (const [name, key] of Object.entries(ENV_KEYS)) {
    if (env[name] !== undefined) raw[key] = env[name];
  }
  return raw;
}

function readFileConfig(projectRoot: string): RawConfig {
  const file = path.join(projectRoot, CONFIG_FILE);
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (err) {
    if (err instanceof Error && "code" in err && err.code === "ENOENT") return {}; // 没有配置文件不是错误
    throw new ConfigError(`无法读取配置文件 ${file}`);
  }
  let parsed: unknown;
  try {
    // 去掉记事本会在文件开头写的 BOM
    parsed = JSON.parse(text.startsWith("\uFEFF") ? text.slice(1) : text);
  } catch {
    throw new ConfigError(`配置文件 ${file} 不是合法的 JSON`);
  }
  if (!isRecord(parsed)) throw new ConfigError(`配置文件 ${file} 必须是 JSON 对象`);

  const raw: RawConfig = {};
  for (const key of STRING_KEYS) {
    const value = parsed[key];
    if (value === undefined) continue;
    if (typeof value !== "string") throw new ConfigError(`配置文件的 ${key} 必须是字符串`);
    raw[key] = value;
  }
  const { port } = parsed;
  if (port !== undefined && typeof port !== "number" && typeof port !== "string") {
    throw new ConfigError("配置文件的 port 必须是数字或字符串");
  }
  raw.port = port;
  return raw;
}

/**
 * 合并三个来源并校验。不认识的参数抛 ConfigError；
 * 不认识的 CLAUDE_BRIDGE_* 变量和配置文件里不认识的键被忽略。
 */
export function loadConfig(argv: string[], env: NodeJS.ProcessEnv, projectRoot: string = PROJECT_ROOT): BridgeConfig {
  const merged: RawConfig = { ...readFileConfig(projectRoot), ...readEnv(env), ...readArgv(argv) };
  return {
    host: nonBlank("host", merged.host ?? DEFAULT_HOST),
    port: parsePort(merged.port ?? DEFAULT_PORT),
    claudePath: nonBlank("claudePath", merged.claudePath ?? DEFAULT_CLAUDE_PATH),
    stateDir: nonBlank("stateDir", merged.stateDir ?? path.join(projectRoot, ".claude-bridge")),
    ...(merged.token === undefined ? {} : { token: nonBlank("token", merged.token) }),
    ...(merged.cwd === undefined ? {} : { cwd: existingDir(merged.cwd) }),
    ...(merged.session === undefined ? {} : { session: parseSession(merged.session) }),
  };
}

// 32 字节随机数，写成 64 位小写十六进制。
export function generateToken(): string {
  return randomBytes(32).toString("hex");
}

// 先各自 SHA-256 再定长比较：比较时间与 token 内容和长度无关。expected 为空时一律不匹配。
export function tokenMatches(expected: string, given: string): boolean {
  if (expected === "") return false;
  return timingSafeEqual(createHash("sha256").update(expected).digest(), createHash("sha256").update(given).digest());
}

// 本机所有非回环的 IPv4 地址。
export function listIPv4(interfaces: NodeJS.Dict<NetworkInterfaceInfo[]> = networkInterfaces()): string[] {
  const result: string[] = [];
  for (const entries of Object.values(interfaces)) {
    for (const entry of entries ?? []) {
      if (entry.family === "IPv4" && !entry.internal) result.push(entry.address);
    }
  }
  return result;
}
