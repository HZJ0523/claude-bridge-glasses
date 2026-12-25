// 启动 claude 的那一层：全工程唯一启动子进程的地方。
// 参数用数组传、不经 shell；子进程环境先清洗；到时间结束子进程；Windows 上找到真正的 claude.exe。

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";

export const COMMAND_TIMEOUT_MS = 30_000;

export interface RunResult {
  args: string[];
  cwd: string;
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  ms: number;
}

export type Runner = (args: string[], cwd: string) => Promise<RunResult>;

// 不交给子进程的变量：CLAUDECODE、CLAUDE_CODE_*（保留 CLAUDE_CODE_GIT_BASH_PATH）、ANTHROPIC_*。
// Windows 的环境变量名不分大小写，所以按大写比较。
function isDropped(name: string): boolean {
  const upper = name.toUpperCase();
  return upper === "CLAUDECODE"
    || upper.startsWith("ANTHROPIC_")
    || (upper.startsWith("CLAUDE_CODE_") && upper !== "CLAUDE_CODE_GIT_BASH_PATH");
}

export function sanitizeChildEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const result: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(env)) {
    if (!isDropped(name)) result[name] = value;
  }
  return result;
}

/**
 * 启动 exe 并收齐标准输出、标准错误。到 timeoutMs 结束子进程并立即 resolve（不等 close）：
 * timedOut 为真、code 为 null，stdout、stderr 是到那时收到的内容。正常结束等 close，输出是完整的。
 * 启动不了（例如可执行文件不存在）时 reject。
 */
export function runCommand(
  exe: string,
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv = process.env,
  timeoutMs: number = COMMAND_TIMEOUT_MS,
): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const started = performance.now();
    const child = spawn(exe, args, { cwd, env, windowsHide: true, shell: false, stdio: ["ignore", "pipe", "pipe"] });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let timedOut = false;
    const finish = (code: number | null) => {
      resolve({
        args,
        cwd,
        code,
        stdout: Buffer.concat(stdout).toString("utf8"),
        stderr: Buffer.concat(stderr).toString("utf8"),
        timedOut,
        ms: Math.round(performance.now() - started),
      });
    };
    // 不等 close：免得还有进程占着管道时，调用方永远等下去。
    // 先 resolve 再 kill：kill 失败会同步发 error，不能让它抢先 reject。
    const timer = setTimeout(() => {
      timedOut = true;
      finish(null);
      child.kill();
    }, timeoutMs);
    child.stdout.on("data", (chunk: Buffer) => { stdout.push(chunk); });
    child.stderr.on("data", (chunk: Buffer) => { stderr.push(chunk); });
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      finish(code);
    });
  });
}

// 固定可执行文件：每次运行都用 sanitizeChildEnv 清洗后的 env。
export function runnerFor(exe: string, env: NodeJS.ProcessEnv = process.env): Runner {
  return (args, cwd) => runCommand(exe, args, cwd, sanitizeChildEnv(env));
}

// PATH 的键名大小写不定（PowerShell 启动时是 Path，Git Bash 启动时是 PATH），不分大小写地取第一个。
function pathValue(env: NodeJS.ProcessEnv): string | undefined {
  const key = Object.keys(env).find((name) => name.toLowerCase() === "path");
  return key === undefined ? undefined : env[key];
}

// Windows 上 Node 启动不了 claude.cmd 垫片，要找到真正的 claude.exe。找不到时原样返回，留给自检去报。
export function resolveClaudeExe(configured: string, env: NodeJS.ProcessEnv = process.env): string {
  if (process.platform !== "win32") return configured;
  if (configured.includes("/") || configured.includes("\\")) return configured; // 已带目录：文件存在与否留给自检去报
  const names = ["claude.exe", path.join("node_modules", "@anthropic-ai", "claude-code", "bin", "claude.exe")];
  // 不带扩展名的 configured（例如默认的 claude）正是 npm 的 sh 垫片，Windows 启动不了，不当候选。
  if (path.extname(configured) !== "") names.unshift(configured);
  for (const dir of (pathValue(env) ?? "").split(path.delimiter)) {
    if (dir === "") continue; // PATH 里空的一段不是目录
    for (const name of names) {
      const candidate = path.join(dir, name);
      if (existsSync(candidate)) return candidate;
    }
  }
  return configured;
}
