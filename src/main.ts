// 入口：读配置、自检 claude、在终端里选目录和对话、把对话放到后台，再把审计、会话、Bridge、中继接起来；
// 在中继自己的终端上逐行打印发生的事、维护 state.json，Ctrl+C 或 fatal 时收尾。进程退出码由 main 返回。
// 这里不解析 claude 的输出、不自己读会话记录的内容（标题、权限模式、初始回复都用现成的函数取）；
// 唤醒命令原始输出里那行 note（带着保存选项的值）不打印、不进审计；token 只在本次生成时打印，配置了的不打印。

import { createRequire } from "node:module";
import { homedir } from "node:os";
import { createInterface } from "node:readline";
import { VERIFIED_CLI_VERSION } from "./claude/agents.ts";
import { BgSession, putInBackground, readListOnce, selfCheck, type BgDeps } from "./claude/bg-session.ts";
import { resolveClaudeExe, runnerFor, type Runner, type RunResult } from "./claude/cli.ts";
import { RESUME_PROMPT_LABEL, SessionError } from "./claude/session.ts";
import { findTranscriptFile, readLastMessageInfo, readLastReply, readMeta } from "./claude/transcript.ts";
import { Bridge, RESUMED_NOTICE, type BridgeEvent } from "./bridge.ts";
import { ConfigError, PROJECT_ROOT, generateToken, listIPv4, loadConfig, type BridgeConfig } from "./config.ts";
import { chooseConversation, chooseDirectory, cleaned, listConversations, listRecentDirs } from "./picker.ts";
import { DEFAULT_HOST, DEFAULT_PORT, type Phase, type SessionInfo } from "./protocol.ts";
import { Relay } from "./relay.ts";
import { AuditLog, readState, writeState, type SavedState } from "./store.ts";

export interface MainIO { isTTY: boolean; write(text: string): void; readLine(): Promise<string> }
export interface MainDeps {
  env: NodeJS.ProcessEnv; home: string; projectRoot: string; run: Runner;
  onSigint?(handler: () => void): void;      // 不给就不处理 Ctrl+C（测试里由测试自己触发退出）
}

export const USAGE = [
  "用法：node src/main.ts [选项]（也可以用环境变量 CLAUDE_BRIDGE_* 和 <项目目录>/bridge.config.json）",
  `  --host <地址>          监听地址，默认 ${DEFAULT_HOST}`,
  `  --port <端口>          监听端口，默认 ${DEFAULT_PORT}`,
  "  --token <token>        固定 token（64 位十六进制，npm run token 生成）；不给就每次启动生成一个并打印",
  "  --cwd <目录>           对话所在的目录",
  "  --session <id|new>     对话的完整 id，或者 new（新对话）",
  "  --claude-path <路径>   claude 可执行文件的路径",
  "  --state-dir <目录>     state.json 和 audit.jsonl 所在的目录",
  "在终端里启动时，没给的 --cwd 和 --session 由列表选择；标准输入不是终端时两者必须都给。",
].join("\n");

const { version: VERSION } = createRequire(import.meta.url)("../package.json") as { version: string };

const NO_TITLE = "（无标题）";
const NEW_CONVERSATION = "新对话";
const NEW_CONVERSATION_LINE = "新对话在第一条指令到达时创建，创建之后会在这里打印接入命令";
const ATTACH_HEADER = "在电脑前接着用，另开一个终端执行：";
const TOKEN_HEADER = "本次使用的 token（没有配置固定 token，每次启动都会变）：";
// 一条命令的输出最多打印这么多码点
const OUTPUT_MAX_CHARS = 2000;
const PHASE_TEXT: Record<Phase, string> = { idle: "空闲", working: "运行中", waiting: "等待点选" };
// 唤醒命令的备注行带着保存选项的值（--settings 的值是放着密钥的文件路径）：打印和审计前整行去掉。写得宽一点，格式稍有变化也不漏
const WAKE_NOTE = /woke session|saved options/;

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function clockText(): string {
  const d = new Date();
  const two = (n: number): string => String(n).padStart(2, "0");
  return `[${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}] `;
}

// 一条命令的输出（标准输出和标准错误按行合起来）：去掉唤醒备注行和空行。多行由 log 压成一行
function outputOf(result: RunResult): string {
  return [...result.stdout.split(/\r?\n/), ...result.stderr.split(/\r?\n/)]
    .filter((line) => line !== "" && !WAKE_NOTE.test(line))
    .join("\n");
}

// 「保存的启动选项」那一行和它的说明。options 为 null：这条对话本来就在后台运行，选项要到下次唤醒才看得到；没有选项时不打印说明
function savedOptionsLines(shortId: string, options: string[] | null): string[] {
  if (options === null) return ["保存的启动选项：下次唤醒时才能看到"];
  if (options.length === 0) return ["保存的启动选项：无"];
  const hint = options.includes("--worktree")
    ? "这条对话是用 --worktree 建的，不要对它执行 claude rm（rm 会删掉它的工作树）。"
    : `这条对话在后台按它保存的选项运行，可能与当前的配置文件不同。想让它按当前配置运行：在这条对话停止时执行 claude rm ${shortId}，再重启中继。`;
  return [`保存的启动选项：${options.join(", ")}`, `  ${hint}`];
}

// 接入命令那两行；新对话还没有创建（没有短 id）时换成那一句说明
function attachLines(shortId: string): string[] {
  return shortId === "" ? [NEW_CONVERSATION_LINE] : [ATTACH_HEADER, `  claude attach ${shortId}`];
}

// 「监听：」行：绑定在 0.0.0.0 上时每个非回环 IPv4 一行，一个都没有就 127.0.0.1；绑定在别的地址上就那一行
function listenLines(host: string, port: number): string[] {
  const hosts = host === "0.0.0.0" ? listIPv4() : [host];
  if (hosts.length === 0) hosts.push("127.0.0.1");
  return hosts.map((address) => `监听：ws://${address}:${port}`);
}

// 标题：记录里没有标题、文件读不了（正被占用之类）都是「（无标题）」，不让一份记录挡住启动
async function titleOf(file: string): Promise<string> {
  try {
    return (await readMeta(file)).title ?? NO_TITLE;
  } catch {
    return NO_TITLE;
  }
}

// 终端里缺的目录和对话由列表选择：先目录，再在选中的目录里读运行列表（各读一次，不重试）、列对话
async function choose(io: MainIO, home: string, cwd: string | undefined, session: string | undefined, run: Runner, lastSessionId: string | null): Promise<{ cwd: string; session: string }> {
  const now = Date.now();
  const dir = cwd ?? (await chooseDirectory(io, await listRecentDirs(home, now))).cwd;
  if (session !== undefined) return { cwd: dir, session };
  const deps: BgDeps = { run, cwd: dir, home };
  const rows = { running: await readListOnce(deps, ["agents", "--json"]), all: await readListOnce(deps, ["agents", "--json", "--all"]) };
  const pick = await chooseConversation(io, await listConversations(home, dir, now, rows), lastSessionId);
  return { cwd: dir, session: pick === "new" ? "new" : pick.sessionId };
}

/** 进程退出码：2 配置错误、非终端启动却没同时给 cwd 和 session；1 自检、放到后台、选择前的列表读取、目录选择、fatal 或运行中出错；0 正常退出。 */
export async function main(argv: string[], io: MainIO, deps: MainDeps): Promise<number> {
  try {
    return await start(argv, io, deps);
  } catch (err) {
    io.write(`出错：${cleaned(messageOf(err))}\n`);
    return 1;
  }
}

async function start(argv: string[], io: MainIO, deps: MainDeps): Promise<number> {
  // 启动时打印的那一块不带时间；开始监听之后（running）的每一行以 [时:分:秒] 开头。所有来自会话记录的文字打印前都过 cleaned
  let running = false;
  const log = (text: string, max = Number.POSITIVE_INFINITY): void => {
    io.write(`${running ? clockText() : ""}${cleaned(text, max)}\n`);
  };
  const writeLines = (lines: string[]): void => { for (const line of lines) io.write(`${line}\n`); };

  // 1. 配置
  let config: BridgeConfig;
  try {
    config = loadConfig(argv, deps.env, deps.projectRoot);
  } catch (err) {
    if (!(err instanceof ConfigError)) throw err;
    log(`配置错误：${err.message}`);
    writeLines(USAGE.split("\n"));
    return 2;
  }

  // 每一条 claude 命令（自检、放到后台、运行期间）都从这里走：都进审计；唤醒备注行不进去。
  // 横幅之前（自检、放进后台那几条）终端上只打印失败的（超时、退出码不是 0）：成功的结论已经写在横幅前面；
  // 横幅之后除了成功的 agents（周期查状态，客户端连着时约每 3 秒一次）照常打印：设计 6.9 要的是状态变化，不是每条命令
  const audit = new AuditLog(config.stateDir);
  // 审计写不进去（磁盘满了、目录被删了）不能让中继崩，也不能跳过处理器的后半段：终端上说一次原因，之后不再说（周期查状态每几秒就写一条）
  let auditFailed = false;
  const reportAuditFailure = (message: string): void => {
    if (auditFailed) return;
    auditFailed = true;
    log(`审计日志写不进去：${message}`);
  };
  const auditWrite = (kind: string, data: Record<string, unknown>): void => {
    try {
      audit.append(kind, data);
    } catch (err) {
      reportAuditFailure(messageOf(err));
    }
  };
  let wakes = 0;
  const run: Runner = async (args, cwd) => {
    const result = await deps.run(args, cwd);
    if (args[0] === "--bg") wakes += 1;
    const output = outputOf(result);
    auditWrite("command", { args, code: result.code, timedOut: result.timedOut, ms: result.ms, output });
    if (result.timedOut || result.code !== 0 || (running && args[0] !== "agents")) {
      log(`命令：claude ${args.join(" ")}`);
      if (output !== "") log(`  ${output}`, OUTPUT_MAX_CHARS);
    }
    return result;
  };

  // 2. 自检
  const check = await selfCheck(run, deps.projectRoot);
  if (!check.ok) {
    for (const problem of check.problems) log(problem);
    return 1;
  }
  if (check.version !== VERIFIED_CLI_VERSION) log(`提醒：claude 的版本是 ${check.version}，行为只在 ${VERIFIED_CLI_VERSION} 上验证过`);
  const previous = await readState(config.stateDir);

  // 3. 目录和对话
  if (!io.isTTY && (config.cwd === undefined || config.session === undefined)) {
    writeLines(USAGE.split("\n"));
    return 2;
  }
  let target: { cwd: string; session: string };
  try {
    target = await choose(io, deps.home, config.cwd, config.session, run, previous?.sessionId ?? null);
  } catch (err) {
    log(messageOf(err));
    return 1;
  }
  const { cwd, session } = target;

  // 4. 已有的对话放到后台；记下短 id 和保存选项
  let shortId = "";
  let savedOptions: string[] | null = null;
  if (session !== "new") {
    const before = wakes;
    try {
      const info = await putInBackground({ run, cwd, home: deps.home }, session);
      shortId = info.shortId;
      if (wakes > before) savedOptions = info.savedOptions; // 没有唤醒过（本来就在后台运行）：选项要到下次唤醒才看得到
    } catch (err) {
      if (!(err instanceof SessionError)) throw err;
      log(err.message);
      return 1;
    }
  }

  // 5. 标题、权限模式、模型、上一轮的回复
  const file = session === "new" ? null : findTranscriptFile(deps.home, session);
  const title = session === "new" ? NEW_CONVERSATION : file === null ? NO_TITLE : await titleOf(file);
  const lastInfo = file === null ? {} : await readLastMessageInfo(file);
  const lastReply = file === null ? null : await readLastReply(file);

  // 6. token：配置了就用配置的（不打印）；没有就生成，并且要打印
  const token = config.token ?? generateToken();

  // 状态文件的内容：每轮开始、结束，以及对话换了（新对话创建）时重写。写入排成一对，前一次写完才写下一次
  const current: SavedState = { cwd, sessionId: session === "new" ? "" : session, shortId, title, savedAt: new Date().toISOString(), turnInProgress: false };
  let writes: Promise<void> = Promise.resolve();
  const saveState = (): Promise<void> => {
    current.savedAt = new Date().toISOString();
    const snapshot = { ...current };
    writes = writes.then(() => writeState(config.stateDir, snapshot)).catch((err: unknown) => { log(`写 state.json 失败：${messageOf(err)}`); });
    return writes;
  };
  const sessionInfo = (): SessionInfo => ({ id: current.shortId, title: current.title, cwd, running: current.shortId !== "", ...lastInfo });

  // 7. 会话、Bridge、中继
  const bgSession = new BgSession({ run, cwd, home: deps.home }, session === "new" ? null : session, session === "new" ? undefined : { shortId, savedOptions: savedOptions ?? [] });
  const bridge = new Bridge(bgSession, lastReply === null ? {} : { initialLastReply: lastReply });
  const done = Promise.withResolvers<number>();
  let exiting = false;
  const showAttach = (): void => { for (const line of attachLines(current.shortId)) log(line); };
  // 退出只做一次：steps 收掉中继自己开着的那一轮和跟读、关服务器；之后把状态落盘、再打印一次接入命令。steps 抛出（最后一次打断失败）也照样退出
  const finish = async (code: number, steps: () => Promise<void>): Promise<void> => {
    if (exiting) return;
    exiting = true;
    try {
      await steps();
    } catch (err) {
      log(`退出时出错：${messageOf(err)}`);
    }
    await saveState();
    showAttach();
    done.resolve(code);
  };
  const relay = new Relay({
    host: config.host, port: config.port, token, bridge, audit, version: VERSION, projectRoot: deps.projectRoot,
    onClients: (count) => bgSession.setPolling(count > 0),
    onError: (message) => log(`出错：${message}`),
    onAuditError: reportAuditFailure,
    // fatal：发到一半的指令和它开出来的那一轮也在这里收掉
    onFatal: (error) => {
      log(`出错：${error}`);
      void finish(1, async () => { await relay.close(); await bridge.shutdown(); });
    },
  });
  let shownPhase: Phase = "idle";
  bridge.on((event) => {
    const { type, ...data } = event;
    // 回复的审计条目带全文（设计 6.7）；帧里和终端上是截断的
    auditWrite(type, event.type === "reply" ? { turn: event.turn, origin: event.origin, text: event.fullText, truncated: event.truncated } : data);
    switch (event.type) {
      case "session":
        // 每一条眼镜指令发出之前都会来一次：只在对话换了（新对话创建）时才重写状态、打印接入命令
        if (event.sessionId === current.sessionId) break;
        current.sessionId = event.sessionId;
        current.shortId = event.shortId;
        // 这段异步处理的错误要接住：不然是一个没人处理的拒绝（Node 24 下进程直接退出）
        void (async () => {
          const transcript = findTranscriptFile(deps.home, event.sessionId);
          current.title = transcript === null ? NO_TITLE : await titleOf(transcript);
          relay.setSession(sessionInfo());
          await saveState();
          if (event.savedOptions.length > 0) for (const line of savedOptionsLines(event.shortId, event.savedOptions)) log(line);
          showAttach();
        })().catch((err: unknown) => { log(`出错：${messageOf(err)}`); });
        break;
      case "turn_start":
        current.turnInProgress = true;
        log(event.origin === "glasses" ? `眼镜发指令 #${event.turn}：${event.prompt}` : `电脑上开始一轮 #${event.turn}：${event.prompt === "" ? RESUME_PROMPT_LABEL : event.prompt}`);
        void saveState();
        break;
      case "snapshot":
        if (event.state.phase !== shownPhase) {
          shownPhase = event.state.phase;
          log(`状态：${PHASE_TEXT[event.state.phase]}`);
        }
        break;
      case "activity":
        log(`活动：${event.activity.tool === undefined ? "" : `${event.activity.tool}：`}${event.activity.text}`);
        break;
      case "reply":
        log(`回复 #${event.turn}：${event.text}`);
        break;
      case "turn_end":
        current.turnInProgress = false;
        log(`一轮结束 #${event.turn}：${event.status}${event.error === undefined ? "" : `：${event.error}`}`);
        void saveState();
        break;
      case "fatal":
        break; // 原因由中继的 onFatal 打印
    }
  });

  // 会话建好之后启动失败（最常见的是端口已被占用，listen() 拒绝）：把已经建起来的东西收掉再返回 1。
  // 顺序同退出：先 bridge.shutdown()（它关掉会话，跟读的定时器随之停掉），再 relay.close()；两者都幂等。不收的话跟读的定时器留着，进程退不出去
  const tearDown = async (): Promise<void> => {
    try {
      await bridge.shutdown();
    } catch (err) {
      log(`退出时出错：${messageOf(err)}`);
    }
    await relay.close();
  };
  try {
    const port = await relay.listen();
    relay.setSession(sessionInfo()); // 紧跟 listen()：否则这段时间里连上的客户端拿到的 welcome 里没有对话
    // 11. Ctrl+C：开始监听之后才交给 onSigint（之前由 Node 默认处理）；退出只做一次。
    // 紧跟 listen() 注册、中间不 await：监听一出来 Ctrl+C 就得有人接
    deps.onSigint?.(() => { void finish(0, async () => { await bridge.shutdown(); await relay.close(); }); });

    // 启动信息
    io.write(`claude-bridge ${VERSION}\n`);
    log(`工作目录：${cwd}`);
    if (session === "new") {
      log(`对话：${NEW_CONVERSATION}`);
    } else {
      log(`对话：${shortId} · ${title}`);
      for (const line of savedOptionsLines(shortId, savedOptions)) log(line);
    }
    writeLines(listenLines(config.host, port));
    if (config.token === undefined) writeLines([TOKEN_HEADER, `  ${token}`]);
    io.write("\n");
    writeLines(attachLines(current.shortId));
    running = true;

    // 9. 上次停下的那一刻有回合在跑，而且就是现在这条对话：提示眼镜（新对话、换了别的对话都不带）。
    // 紧跟横幅、中间不 await 别的：第一个客户端的 welcome 里就得带着它。Ctrl+C 已经开始退出（exiting）就不再 start
    if (!exiting) await bridge.start(previous?.turnInProgress === true && previous.sessionId === current.sessionId ? { notice: RESUMED_NOTICE } : undefined);

    // 8. 状态文件（新对话创建之后才写）
    if (session !== "new") await saveState();

    // 10. 运行期间：终端打印和审计在上面 bridge.on 里，直到退出
    return await done.promise;
  } catch (err) {
    await tearDown();
    throw err;
  }
}

// 命令行：node src/main.ts [选项]
if (import.meta.main) {
  const argv = process.argv.slice(2);
  // 终端输入：行事件一直监听，收到的行先排队；readLine() 有排队的就取一行，没有就等下一行——两个问题之间（选了目录之后要先跑两条 claude 命令）
  // 多按的回车不会丢，列表出来之后就被下一个问题取走。输入关闭（Ctrl+D）时等着的 readLine() 以错误结束，main 打印原因、返回 1。
  // 两个问题之间没有等着的 readLine()，这时关闭没人知道：所以记一个「已关闭」，关闭之后再调 readLine() 也立刻以同一句结束，不会一直等
  const INPUT_CLOSED = "标准输入已经关闭，没法再读你的选择";
  const input = createInterface({ input: process.stdin });
  const typed: string[] = [];
  const waiting: Array<{ resolve(line: string): void; reject(err: Error): void }> = [];
  let closed = false;
  input.on("line", (line) => {
    const next = waiting.shift();
    if (next !== undefined) next.resolve(line);
    else typed.push(line);
  });
  input.on("close", () => {
    closed = true;
    for (const next of waiting.splice(0)) next.reject(new Error(INPUT_CLOSED));
  });
  const io: MainIO = {
    isTTY: process.stdin.isTTY ?? false,
    write: (text) => process.stdout.write(text),
    readLine: (): Promise<string> => {
      if (closed) return Promise.reject(new Error(INPUT_CLOSED));
      const line = typed.shift();
      if (line !== undefined) return Promise.resolve(line);
      return new Promise<string>((resolve, reject) => { waiting.push({ resolve, reject }); });
    },
  };
  // 可执行文件由配置里的 claudePath 决定，而配置在 main 里才读：这里按同样的参数先读一次，只取 claudePath。
  // 配置有错时 main 的第 1 步会打印原因并返回 2，这里建好的 run 用不上
  let claudePath = "claude";
  try {
    claudePath = loadConfig(argv, process.env, PROJECT_ROOT).claudePath;
  } catch (err) {
    if (!(err instanceof ConfigError)) throw err;
  }
  main(argv, io, { env: process.env, home: homedir(), projectRoot: PROJECT_ROOT, run: runnerFor(resolveClaudeExe(claudePath)), onSigint: (handler) => process.once("SIGINT", handler) })
    .then((code) => { input.close(); process.exitCode = code; });
}
