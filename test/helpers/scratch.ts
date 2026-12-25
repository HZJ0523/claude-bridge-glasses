// 实测（Task 16）用的两件事：记运行列表的基线、清理实测自己新建的那一个对话。只有 test/live.test.ts 用到。
// 安全边界：基线每一行只取身份字段（id、sessionId、kind、cwd），结果只在断言里用，不打印；
// cleanupScratchSession 自己核对 id 的形状，删的每一个路径的最后一段都带着那个完整 id，不删它上层的目录；
// 这里的 claude 命令只有 agents --json --all、stop <短 id>、rm <短 id>，都经 runnerFor（子进程环境清洗过），cwd 是当前进程的目录。

import { readdir, rm } from "node:fs/promises";
import path from "node:path";
import { parseAgents, type AgentsRow } from "../../src/claude/agents.ts";
import { COMMAND_TIMEOUT_MS, runnerFor } from "../../src/claude/cli.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SHORT_ID = /^[0-9a-f]{8}$/;

// 一行的身份：id、sessionId、kind、cwd 压成一行文字。status、state、pid 不取：用户自己的会话几分钟里会变；
// name 也不取：新会话的名字先是它的第一条指令，之后才换成 AI 起的标题，实测的这两分钟里就可能变。副本或残留照样多出一行
function identity(row: AgentsRow): string {
  return JSON.stringify([row.id, row.sessionId, row.kind, row.cwd]);
}

/** claude agents --json --all 的每一行（身份字段压成一行文字），排好序。超时、退出码不是 0、输出不是合法 JSON 都抛错。 */
export async function baselineRegistry(exe: string): Promise<string[]> {
  const result = await runnerFor(exe)(["agents", "--json", "--all"], process.cwd());
  if (result.timedOut) throw new Error(`claude agents --json --all 超过 ${COMMAND_TIMEOUT_MS / 1000} 秒没有返回`);
  if (result.code !== 0) throw new Error(`claude agents --json --all 的退出码是 ${result.code}`);
  return parseAgents(result.stdout).map(identity).sort();
}

/**
 * 清理实测自己新建的那个对话：claude stop <短 id>、claude rm <短 id>，再删名字里带完整 id 的那几处文件和目录。
 * 先核对形状：完整 id 必须是 UUID、短 id 必须是 8 位小写十六进制，否则什么都不做、抛错（它不在基线里这一点由调用方核对）。
 * 删的每一个路径的最后一段都带着完整 id；记录文件按文件名在 projects 下各目录顶层找（不写死目录名）；
 * 临时目录的 claude 下只删各子目录里的 <完整 id>，不删那些子目录本身。
 * 命令失败、删除失败都继续做完剩下的，最后把问题合在一个 Error 里抛出。
 */
export async function cleanupScratchSession(exe: string, home: string, tempDir: string, shortId: string, sessionId: string): Promise<void> {
  if (!UUID.test(sessionId)) throw new Error(`不清理：完整 id 不是 UUID：${JSON.stringify(sessionId)}`);
  if (!SHORT_ID.test(shortId)) throw new Error(`不清理：短 id 不是 8 位十六进制：${JSON.stringify(shortId)}`);
  const problems: string[] = [];
  const run = runnerFor(exe);
  for (const args of [["stop", shortId], ["rm", shortId]] as const) {
    const result = await run([...args], process.cwd());
    if (result.timedOut) problems.push(`claude ${args[0]} 超过 ${COMMAND_TIMEOUT_MS / 1000} 秒没有返回`);
    else if (result.code !== 0) problems.push(`claude ${args[0]} 的退出码是 ${result.code}`);
  }
  const targets = [
    path.join(home, ".claude", ".caveman-sessions", `${sessionId}.mode`),
    path.join(home, ".claude", "file-history", sessionId),
    path.join(home, ".claude", "metrics", "cost-snapshots", `session-${sessionId}.json`),
    path.join(home, ".claude", "session-env", sessionId),
  ];
  // 记录文件：<home>/.claude/projects 下各目录顶层的 <完整 id>.jsonl
  const projects = path.join(home, ".claude", "projects");
  for (const entry of await readdir(projects, { withFileTypes: true }).catch(() => [])) {
    if (entry.isDirectory()) targets.push(path.join(projects, entry.name, `${sessionId}.jsonl`));
  }
  // <tempDir>/claude 下各子目录里的 <完整 id>（只看目录：直接放在它下面的普通文件不算）
  const scratchRoot = path.join(tempDir, "claude");
  for (const entry of await readdir(scratchRoot, { withFileTypes: true }).catch(() => [])) {
    if (entry.isDirectory()) targets.push(path.join(scratchRoot, entry.name, sessionId));
  }
  for (const target of targets) {
    if (!path.basename(target).includes(sessionId)) throw new Error(`不删：路径的最后一段里没有完整 id：${target}`);
    try {
      await rm(target, { recursive: true, force: true });
    } catch (err) {
      problems.push(`删除 ${target} 失败：${err instanceof Error ? err.message : String(err)}`);
    }
  }
  if (problems.length > 0) throw new Error(problems.join("；"));
}
