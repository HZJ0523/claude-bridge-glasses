// 实测（Task 16）：真的 claude CLI、真的 Claude，经中继跑测试客户端的 6 个场景（设计 6.10 的 1 到 6）。
// 只在 CLAUDE_BRIDGE_LIVE=1 时运行（npm run test:live），npm test 里整组跳过。
// 规矩（计划 Global Constraints「用到真 CLI 的任务」）：
//   - 对话只在 CLAUDE_BRIDGE_LIVE_CWD（默认 C:\tmp，本机已被 Claude Code 信任）下新建，提示词只有回几个字、数数、建一个文件；
//   - 开始前记一次运行列表的基线，清理之后再记一次，逐行比（只比身份字段）；
//   - 只清理这一次新建的对话：清理前核对完整 id 是 UUID、不在基线里；核对不过就不清理，让测试失败；
//   - 输出里不出现用户的内容：不打印标题和基线；中继终端上 claude agents 的输出（全部会话的列表，带名字）不转发；
//   - 环境变量、~/.claude/jobs、~/.claude/settings.json 不碰；中继只绑回环地址、端口 0。
// 中继由 main 自己驱动（不是 node src/main.ts）：isTTY 为假，onSigint 由测试记下来、测试自己调它让中继退出。
// 通不过时：实测自己的问题（等待、时序、断言）改实测再跑；产品代码的问题不改产品代码，把现象记进报告。

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rmdir, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { runScenario, type MockArgs } from "../client/mock-client.ts";
import { parseAgents, type AgentsRow } from "../src/claude/agents.ts";
import { resolveClaudeExe, runnerFor, type Runner } from "../src/claude/cli.ts";
import { generateToken, PROJECT_ROOT } from "../src/config.ts";
import { main, type MainDeps, type MainIO } from "../src/main.ts";
import { listConversations, listRecentDirs } from "../src/picker.ts";
import { readState } from "../src/store.ts";
import { baselineRegistry, cleanupScratchSession } from "./helpers/scratch.ts";
import { sleep, waitFor } from "./helpers/wait.ts";

const LIVE_CWD = process.env.CLAUDE_BRIDGE_LIVE_CWD ?? "C:\\tmp";
const SCENARIO_TIMEOUT_MS = 180_000; // 每个场景给真 CLI 的上限（唤醒命令约 3.2 秒，一轮 10 到 40 秒）
const PICKER_LIMIT_MS = 5000;
const LISTEN_TIMEOUT_MS = 90_000; // 自检两条命令各 30 秒上限，再加监听
const STATE_TIMEOUT_MS = 30_000;
const EXIT_TIMEOUT_MS = 60_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SHORT_ID = /^[0-9a-f]{8}$/;

// 实测自己的一行小结
const say = (line: string): void => { process.stdout.write(`实测：${line}\n`); };
const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));
const clockPrefix = /^\[\d\d:\d\d:\d\d\] /;

// 读一次运行列表（cwd 是实测的工作目录）
async function readList(run: Runner, args: string[]): Promise<AgentsRow[]> {
  const result = await run(args, LIVE_CWD);
  if (result.timedOut || result.code !== 0) throw new Error(`claude ${args.join(" ")} 没有成功结束`);
  return parseAgents(result.stdout);
}

// 等 state.json 里出现对话的完整 id 和短 id
async function waitSessionId(dir: string, timeoutMs: number): Promise<{ sessionId: string; shortId: string }> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const state = await readState(dir);
    if (state !== null && state.sessionId !== "" && state.shortId !== "") return { sessionId: state.sessionId, shortId: state.shortId };
    if (Date.now() >= deadline) throw new Error(`${timeoutMs} 毫秒内 state.json 里没有出现对话的 id`);
    await sleep(100);
  }
}

// 基线和清理后的列表不一样时，报出差在哪几行（身份字段：id、sessionId、kind、cwd；基线的行里本来就没有名字）
function registryDiff(before: string[], after: string[]): string | null {
  const onlyBefore = before.filter((line) => !after.includes(line));
  const onlyAfter = after.filter((line) => !before.includes(line));
  if (onlyBefore.length === 0 && onlyAfter.length === 0) return null;
  return `运行列表和基线不一致。只在基线里：${JSON.stringify(onlyBefore)}；只在清理后：${JSON.stringify(onlyAfter)}`;
}

// 审计日志的一行，压掉不能打印的部分：claude agents 的输出是全部会话的列表，带名字
function auditLine(line: string): string {
  let parsed: { kind: string; data: { args?: string[]; output?: string } };
  try {
    parsed = JSON.parse(line) as typeof parsed;
  } catch {
    return "（不是合法 JSON 的一行）";
  }
  if (parsed.kind === "command" && parsed.data?.args?.[0] === "agents" && parsed.data.output !== undefined) {
    return JSON.stringify({ ...parsed, data: { ...parsed.data, output: "（略：运行列表里有会话的名字）" } });
  }
  return line;
}

// 最多等 ms：thing 和计时器谁先落定算谁；计时器落定之后清掉，不留着把测试进程拖住
async function withDeadline<T>(thing: Promise<T>, ms: number): Promise<T | "timeout"> {
  let expire: (value: "timeout") => void = () => {};
  const expired = new Promise<"timeout">((resolve) => { expire = resolve; });
  const timer = setTimeout(() => expire("timeout"), ms);
  try {
    return await Promise.race([thing, expired]);
  } finally {
    clearTimeout(timer);
  }
}

// state.json 里没有、列表里却有：按 cwd 和基线找出这一次新建的对话（只在 state.json 没写出来时用；id 取自列表行）。
// printed：中继自己打印过这一行的短 id（`backgrounded · <短 id>` 或 `claude attach <短 id>`）才算实测自己的；没打印过的不认领（调用方记进 problems）
function scratchFromList(baseline: string[], rows: AgentsRow[], relayLines: string[]): { sessionId: string; shortId: string; printed: boolean } | null {
  const own = rows.filter((row) => row.kind === "background" && row.cwd === LIVE_CWD && !baseline.some((line) => line.includes(row.sessionId)));
  if (own.length !== 1 || own[0].id === null) return null;
  const { id, sessionId } = own[0];
  const printed = relayLines.some((line) => line.includes(`backgrounded · ${id}`) || line.includes(`claude attach ${id}`));
  return { sessionId, shortId: id, printed };
}

// 用 rmdir 删一个空目录：只删得掉空的，用户放在里面的东西删不掉。ENOENT（本来就没有）和 ENOTEMPTY（里面有东西）不算问题，返回 null；别的错误返回一句说明
async function rmdirIfEmpty(dir: string): Promise<string | null> {
  try {
    await rmdir(dir);
    return null;
  } catch (err) {
    const code = err instanceof Error && "code" in err ? err.code : undefined;
    return code === "ENOENT" || code === "ENOTEMPTY" ? null : `rmdir ${dir} 失败：${messageOf(err)}`;
  }
}

describe("live：真的 claude CLI 上跑测试客户端的 6 个场景（npm run test:live）", { skip: process.env.CLAUDE_BRIDGE_LIVE !== "1" }, () => {
  it("6 个场景全部通过，基线逐行一致，只清理这一次新建的对话", async () => {
    const home = homedir();
    const exe = resolveClaudeExe(process.env.CLAUDE_BRIDGE_LIVE_CLAUDE ?? "claude");
    const run = runnerFor(exe);
    const problems: string[] = [];
    const version = await run(["--version"], process.cwd());
    say(`claude 可执行文件：${exe}`);
    say(`claude --version：${(version.stdout.trim().split(/\r?\n/)[0] ?? "").trim()}`);

    // 1. 选择器（只读）
    const dirsStarted = performance.now();
    const dirs = await listRecentDirs(home, Date.now());
    const dirsMs = Math.round(performance.now() - dirsStarted);
    const rows = { running: await readList(run, ["agents", "--json"]), all: await readList(run, ["agents", "--json", "--all"]) };
    const convStarted = performance.now();
    const convos = await listConversations(home, LIVE_CWD, Date.now(), rows);
    const convMs = Math.round(performance.now() - convStarted);
    say(`选择器（只读）：listRecentDirs ${dirsMs} 毫秒、${dirs.length} 个目录；listConversations(${LIVE_CWD}) ${convMs} 毫秒、${convos.length} 条对话`);
    assert.ok(dirsMs <= PICKER_LIMIT_MS && convMs <= PICKER_LIMIT_MS, `选择器超过了 ${PICKER_LIMIT_MS} 毫秒：目录 ${dirsMs}，对话 ${convMs}。停下来报告，不去改 readMeta`);

    // 2. 基线
    const baseline = await baselineRegistry(exe);
    say(`基线：${baseline.length} 行（只在断言里用，不打印）`);

    // 3. 中继：中继的终端输出收进 lines，同时照原样打进测试的输出；只有 claude agents 的输出不转发（那是全部会话的列表，带名字）
    const lines: string[] = [];
    let afterAgentsCommand = false; // 上一行是「命令：claude agents …」：紧跟的那一行是它的输出
    const io: MainIO = {
      isTTY: false,
      write: (text) => {
        lines.push(text);
        const body = text.replace(/\n$/, "").replace(clockPrefix, "");
        if (body.startsWith("命令：claude agents")) {
          afterAgentsCommand = true;
          process.stdout.write(`${text.replace(/\n$/, "")}（输出略）\n`);
          return;
        }
        // main 把一条命令的输出压成一行、紧跟在命令那一行后面打印（开头没有缩进）；运行列表的输出里有全部会话的名字
        const agentsOutput = afterAgentsCommand && body.includes("\"sessionId\"");
        afterAgentsCommand = false;
        if (agentsOutput) {
          process.stdout.write("  （运行列表的输出略）\n");
          return;
        }
        process.stdout.write(text);
      },
      readLine: async () => { throw new Error("实测不进选择器"); },
    };
    // 新建的对话会自动建 <home>/.claude/projects/<工作目录编码>/（目录名是工作目录里 A–Z a–z 0–9 之外的字符都换成 -）：
    // 记下它现在在不在，清理之后只删实测自己建出来的那一个空目录树
    const projectFolder = path.join(home, ".claude", "projects", LIVE_CWD.replace(/[^A-Za-z0-9]/g, "-"));
    const projectFolderExisted = existsSync(projectFolder);
    const token = generateToken();
    const stateDir = await mkdtemp(path.join(tmpdir(), "cb-live-"));
    let sigint = (): void => {}; // 中继监听之后由 main 交来的处理函数；没交来之前是空的
    const deps: MainDeps = { env: {}, home, projectRoot: PROJECT_ROOT, run, onSigint: (handler) => { sigint = handler; } };
    const argv = ["--host", "127.0.0.1", "--port", "0", "--session", "new", "--cwd", LIVE_CWD, "--state-dir", stateDir, "--token", token];
    say(`启动中继：main([--host 127.0.0.1 --port 0 --session new --cwd ${LIVE_CWD} --state-dir <临时目录> --token <实测自己生成的>])`);
    const running = main(argv, io, deps);
    let sessionId = "";
    let shortId = "";
    let idShapeOk = false;
    let inBaseline = false;
    try {
      // 等它打印「监听：」；监听之前就退出（自检不过、端口被占）直接报出来
      let listenSeen = false;
      await Promise.race([
        waitFor(() => { listenSeen = lines.some((line) => line.startsWith("监听：")); return listenSeen; }, LISTEN_TIMEOUT_MS),
        running.then((code) => { if (listenSeen) return new Promise<never>(() => {}); throw new Error(`中继在监听之前就退出了，退出码 ${code}`); }),
      ]);
      const url = lines.find((line) => line.startsWith("监听："))!.slice("监听：".length).trim();
      say(`中继在监听：${url}`);
      // 一个场景：打印小结和耗时；失败记进 problems，接着跑后面的
      const scenario = async (n: string, extra: Partial<MockArgs> = {}): Promise<void> => {
        const started = performance.now();
        let text: string;
        try {
          text = await runScenario({ url, token, scenario: n, timeoutMs: SCENARIO_TIMEOUT_MS, ...extra }, say);
        } catch (err) {
          text = messageOf(err);
          problems.push(text);
        }
        say(`${text}（${Math.round(performance.now() - started)} 毫秒）`);
      };
      // 4. 场景 1、2：场景 2 的那条指令新建对话，所以不带 session
      await scenario("1");
      await scenario("2");
      // 5. 等 state.json 里出现对话的 id；没等到就到列表里按 cwd 找（中继打印过它的短 id 才认）
      let ids: { sessionId: string; shortId: string } | null = null;
      try {
        ids = await waitSessionId(stateDir, STATE_TIMEOUT_MS);
      } catch (err) {
        say(`${messageOf(err)}；到运行列表里按工作目录找`);
        const found = scratchFromList(baseline, await readList(run, ["agents", "--json", "--all"]), lines);
        if (found !== null && !found.printed) {
          problems.push(`运行列表里有一行工作目录是 ${LIVE_CWD}、不在基线里的 background 行（短 id ${found.shortId}），中继没有打印过它：不认领、不清理`);
        } else if (found !== null) {
          ids = { sessionId: found.sessionId, shortId: found.shortId };
        }
      }
      if (ids === null) {
        say("没有找到这一次新建的对话，场景 3 到 6 跳过");
      } else {
        sessionId = ids.sessionId;
        shortId = ids.shortId;
        idShapeOk = UUID.test(sessionId) && SHORT_ID.test(shortId);
        inBaseline = baseline.some((line) => line.includes(sessionId));
        say(`新对话：短 id ${shortId}，完整 id ${sessionId}`);
        if (!idShapeOk) problems.push(`新对话的 id 形状不对：短 id ${JSON.stringify(shortId)}，完整 id ${JSON.stringify(sessionId)}`);
        if (inBaseline) problems.push("新对话的 id 在基线里");
        // 6. 场景 3 到 6
        for (const n of ["3", "4", "5", "6"]) await scenario(n, { cwd: LIVE_CWD, session: sessionId, run });
      }
    } finally {
      // 7. 不管成败：先让中继退出，再清理
      sigint();
      const exit = await withDeadline(running, EXIT_TIMEOUT_MS);
      if (exit === "timeout") problems.push(`中继在 ${EXIT_TIMEOUT_MS} 毫秒内没有退出`);
      else if (exit !== 0) problems.push(`中继的退出码是 ${exit}`);
      say(exit === "timeout" ? "中继没有退出" : `中继退出，退出码 ${exit}`);
      if (sessionId === "") {
        say("没有对话 id，不清理");
      } else if (!idShapeOk || inBaseline) {
        say("id 的形状不对，或者它在基线里：不清理");
      } else {
        try {
          await cleanupScratchSession(exe, home, tmpdir(), shortId, sessionId);
          say(`已清理：claude stop ${shortId}、claude rm ${shortId}，带完整 id 的文件和目录已删`);
          // 新建的对话会自动建一个空的 <projects>/<工作目录编码>/memory：实测开始前这个目录不存在时，删掉它，再删空了的上一级（rmdir 只删得掉空目录）
          if (!projectFolderExisted) {
            for (const dir of [path.join(projectFolder, "memory"), projectFolder]) {
              const problem = await rmdirIfEmpty(dir);
              if (problem !== null) problems.push(problem);
            }
            say(`${projectFolder}（和它里面的 memory）实测后已删`);
          }
        } catch (err) {
          problems.push(messageOf(err));
        }
      }
      // 有问题就把审计日志里可以打印的行打出来（claude agents 的输出略）
      if (problems.length > 0) {
        const audit = await readFile(path.join(stateDir, "audit.jsonl"), "utf8").catch(() => "");
        for (const line of audit.split("\n")) if (line !== "") say(`审计：${auditLine(line)}`);
      }
      // 删临时状态目录出错也不跳过下面的基线比对：记下，照常往下
      await rm(stateDir, { recursive: true, force: true }).catch((err: unknown) => { problems.push(`删除临时目录失败：${messageOf(err)}`); });
    }
    // 最后断言基线和清理后的列表一致
    const after = await baselineRegistry(exe);
    say(`清理后的列表：${after.length} 行`);
    const diff = registryDiff(baseline, after);
    if (diff !== null) problems.push(diff);
    assert.deepEqual(problems, []);
  });
});
