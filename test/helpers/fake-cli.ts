// 测试用的 claude 替身：按收到的参数回答，不启动任何进程。运行列表放在 rows 里，会话记录写进 <home>/.claude/projects 下的真实文件。
// 短 id 是 8 位十六进制（parseWakeOutput 只认这种）：副本 c0ffee01，新对话 0feeb001。测试通过改 rows、dropListings、badListings、neverLists 摆出各种局面。
// listed 为真、status 为 null 的行是没有 worker 的登记行（2026-12-25 实测：接口出错停下的对话保持 blocked，后台服务重启之后这一行还在、没有 status 键）：
// claude stop 对 blocked 的这种行每次都失败，唤醒它不打副本、打印它自己的短 id；status 键在（哪怕值是空串）就算有 worker。

import { randomUUID } from "node:crypto";
import { appendFile, mkdir } from "node:fs/promises";
import path from "node:path";
import type { AgentsRow } from "../../src/claude/agents.ts";
import type { Runner, RunResult } from "../../src/claude/cli.ts";

export type FakeRow = AgentsRow & { listed: boolean; savedOptions?: string[] };

const DEFAULT_HELP = [
  "Usage: claude [options] [command] [prompt]",
  "Commands:",
  "  attach <id|name>             Attach to a background session",
  "  agents [options]             List sessions",
  "Options:",
  "  --bg, --background           Start in the background",
  "  --resume [sessionId]         Resume a conversation",
  "  --version                    Print the version",
].join("\n");
const COPY_ID = "c0ffee01";
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export class FakeCli {
  rows: FakeRow[] = [];
  calls: Array<{ args: string[]; cwd: string }> = [];
  agentsOutput: string | null = null;          // 设了就用它代替列表的 JSON（测 fatal）
  hangOn: ((args: string[]) => boolean) | null = null;   // 命中就像真的超时那样回答
  stopLagMs = 0;
  neverLists = false;                          // 唤醒命令照常报告成功，但这一行永远不进运行列表
  dropListings = 0;                            // 接下来这么多次 agents --json 输出 []
  badListings = 0;                             // 接下来这么多次 agents --json 输出 <html>、退出码 1
  newSessionId = "0feeb001-0000-4000-8000-000000000001";
  wakeStatusDelayMs = 5;                       // 唤醒之后 status 保持为空这么久再置 busy（真的 CLI 约 400 毫秒）
  listGate: Promise<void> | null = null;       // 设了：每次 agents --json 都先等它落定再回答
  wakeAs: { id: string; sessionId: string | null } | null = null;   // 唤醒已有对话时冒充另一种结果（见 wake）
  private pending = 0;
  helpText: string | null = null;              // 设了就用它代替默认的帮助文字
  versionOutput: string | null = null;         // 设了就用它代替默认的版本输出
  readonly run: Runner;
  private readonly home: string;

  constructor(home: string) {
    this.home = home;
    this.run = (args, cwd) => this.execute(args, cwd);
  }

  // 此刻正在等 listGate 的 agents --json 有几次
  get pendingListings(): number { return this.pending; }

  // 这条对话的记录文件：<home>/.claude/projects/<cwd 里 A–Z a–z 0–9 之外的字符都换成 ->/<sessionId>.jsonl
  transcriptPath(sessionId: string): string {
    const cwd = this.rows.find((row) => row.sessionId === sessionId)?.cwd ?? "C:\\tmp";
    return path.join(this.home, ".claude", "projects", cwd.replace(/[^A-Za-z0-9]/g, "-"), `${sessionId}.jsonl`);
  }

  async appendTranscript(sessionId: string, lines: string[]): Promise<void> {
    const file = this.transcriptPath(sessionId);
    await mkdir(path.dirname(file), { recursive: true });
    await appendFile(file, lines.join("\n") + "\n", "utf8");
  }

  setStatus(sessionId: string, status: string): void {
    for (const row of this.rows) if (row.sessionId === sessionId) row.status = status;
  }

  private async execute(args: string[], cwd: string): Promise<RunResult> {
    this.calls.push({ args, cwd });
    if (this.hangOn?.(args)) {
      await sleep(5);   // 真的 runCommand 超时时就是这样结束的：resolve，不 reject
      return { args, cwd, code: null, stdout: "", stderr: "", timedOut: true, ms: 5 };
    }
    const done = (code: number, stdout = "", stderr = ""): RunResult => ({ args, cwd, code, stdout, stderr, timedOut: false, ms: 0 });
    if (args[0] === "--version") return done(0, this.versionOutput ?? "2.1.358 (claude-code)\n");
    if (args[0] === "--help") return done(0, this.helpText ?? DEFAULT_HELP);
    if (args[0] === "agents" && args[1] === "--json") {
      const gate = this.listGate;
      if (gate !== null) {
        this.pending += 1;
        try { await gate; } finally { this.pending -= 1; }
      }
      if (args.includes("--all")) return done(0, listJson(this.rows));
      if (this.badListings > 0) { this.badListings -= 1; return done(1, "<html>"); }
      if (this.dropListings > 0) { this.dropListings -= 1; return done(0, "[]"); }
      return done(0, this.agentsOutput ?? listJson(this.rows.filter((row) => row.listed)));
    }
    if (args[0] === "stop") {
      const shortId = args[1];
      await sleep(this.stopLagMs);
      const row = this.rows.find((r) => r.kind === "background" && r.id === shortId);
      // 没有 worker 的 blocked 行（后台服务不在时残留的登记）：真的 CLI 每次都这样拒绝，这一行原样留着
      if (row !== undefined && row.status === null && row.state === "blocked") {
        return done(1, "", `couldn't confirm ${shortId} was stopped — the background service may be restarting. Try again in a moment.\n`);
      }
      if (row) row.listed = false;
      return done(0, `stopped · ${shortId}\n`);
    }
    if (args[0] === "rm") {
      const shortId = args[1];
      this.rows = this.rows.filter((r) => r.id !== shortId);
      return done(0, `removed ${shortId}\n`);
    }
    if (args[0] === "--bg") return this.wake(args, cwd, done);
    return done(64, "", `unexpected args: ${JSON.stringify(args)}\n`);
  }

  // --bg --resume <完整 id> [ "<文字>" ]、--bg "<文字>"。这一行 listed 为真而且 status 键存在（值可以还是空串）：有 worker，claude 复制一份副本；
  // 不在列表里，或者 listed 为真却没有 status 键（没有 worker 的登记行）：直接唤醒它，打印它自己的短 id。
  private async wake(args: string[], cwd: string, done: (code: number, stdout?: string, stderr?: string) => RunResult): Promise<RunResult> {
    const resume = args[1] === "--resume";
    const sessionId = resume ? args[2] : this.newSessionId;
    const text = resume ? args[3] ?? null : args[1];
    let row = this.rows.find((r) => r.sessionId === sessionId && r.kind === "background");
    if (row === undefined) {
      row = { id: sessionId.slice(0, 8), sessionId, cwd, kind: "background", name: null, status: null, state: null, listed: false };
      this.rows.push(row);
    }
    if (row.listed && row.status !== null) {
      this.rows.push({ ...row, id: COPY_ID, status: "busy", listed: true });
      return done(0, `backgrounded · ${COPY_ID}\n`,
        `note: session ${row.id} is already running in the background, so this started a copy as ${COPY_ID}. \`claude attach ${row.id}\` opens the original.\n`);
    }
    const stdout = `backgrounded · ${row.id}\n`;
    // 备注照真实输出：命令打印它，之后对话有没有留在运行列表是另一回事
    const stderr = row.savedOptions?.length ? `note: woke session ${row.id} with its saved options (${row.savedOptions.join(", ")}).\n` : "";
    if (this.neverLists) return done(0, stdout, stderr);
    // 冒充另一种结果：打印别的短 id；列表里放的是它那一行（sessionId 为 null 时什么都不放），原来那一行不动
    if (resume && this.wakeAs !== null) {
      if (this.wakeAs.sessionId !== null) {
        const standIn: FakeRow = { id: this.wakeAs.id, sessionId: this.wakeAs.sessionId, cwd, kind: "background", name: null, status: "", state: null, listed: true };
        this.rows.push(standIn);
        setTimeout(() => { standIn.status = "busy"; }, this.wakeStatusDelayMs);
      }
      if (text !== null) await this.appendTranscript(sessionId, [userLine(cwd, text)]);
      return done(0, `backgrounded · ${this.wakeAs.id}\n`, stderr);
    }
    row.listed = true;
    const woken = row;
    if (text === null) {
      woken.status = "idle";
    } else {
      woken.status = "";   // 真实情况：先空约 0.4 秒、短暂 idle，才变 busy
      setTimeout(() => { woken.status = "busy"; }, this.wakeStatusDelayMs);
      await this.appendTranscript(sessionId, [userLine(cwd, text)]);
    }
    return done(0, stdout, stderr);
  }
}

// 真实列表的形状：status 只在它是字符串时才写出来（空串写成 ""；null 表示没有这个键）
function listJson(rows: FakeRow[]): string {
  return JSON.stringify(rows.map((row) => ({
    id: row.id,
    cwd: row.cwd,
    kind: row.kind,
    startedAt: row.listed ? "2026-12-19T12:00:00.000Z" : null,
    sessionId: row.sessionId,
    name: row.name,
    state: row.state,
    ...(typeof row.status === "string" ? { status: row.status } : {}),
  })));
}

// --bg … "<文字>" 追加的那条用户文字行：content 是字符串，不是子任务，来源是人工
function userLine(cwd: string, text: string): string {
  return JSON.stringify({
    parentUuid: null, isSidechain: false, type: "user", uuid: randomUUID(),
    timestamp: new Date().toISOString(), cwd, origin: { kind: "human" },
    message: { role: "user", content: text },
  });
}
