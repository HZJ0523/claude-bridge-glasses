// 后台会话：全工程唯一执行 claude 命令的地方。查运行列表、唤醒、停止、跟读会话记录、周期查状态的接线都在这里；
// 把查到的状态和跟读到的块变成事件的纯逻辑在 turns.ts。
// 安全边界：只执行 --version、--help、agents --json、agents --json --all、stop <短 id>、rm <副本的短 id>、--bg …；
// 唤醒永不带选项参数；rm 只对 claude 意外复制或新建出来的会话执行（--worktree 建的对话连这个也不 rm），短 id 只取自刚执行完那条命令的输出；
// 完整会话 id 只来自启动时的选择或列表行的 sessionId；每次调用都显式给 cwd。

import {
  classify, FormatError, missingSubcommands, parseAgents, parseVersionOutput, parseWakeOutput, shortIdOf,
  type AgentsRow, type SessionStatus,
} from "./agents.ts";
import { COMMAND_TIMEOUT_MS, type Runner, type RunResult } from "./cli.ts";
import {
  ANSWER_PREFIX, BUSY_MESSAGE, SessionError, TAKEN_MESSAGE, TAKEN_NOTICE, WAKE_DEAD_MESSAGE,
  createEvents, type ClaudeEvent, type ClaudeSession,
} from "./session.ts";
import { HUD_SEPARATOR, findTranscriptFile, readLastUserText, tailTranscript, withHudPrefix } from "./transcript.ts";
import { TurnMachine, fillShortId, wakeDeadHint, type StatusInput } from "./turns.ts";

export interface BgDeps {
  run: Runner;
  cwd: string;            // 对话所在目录
  home: string;           // 用户主目录，用来找 ~/.claude/projects
  onCommand?: (result: RunResult) => void;    // 每执行一条 claude 命令调用一次（审计和终端打印用）
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  waitPollMs?: number;       // waitStopped 的间隔，默认 300
  pollIdleMs?: number;       // 默认 3000
  pollBusyMs?: number;       // 默认 1500
  tailIntervalMs?: number;   // 默认 400
  settleMs?: number;         // 唤醒之后确认对话在运行列表里的窗口，默认 3000
  endGraceMs?: number;       // 查状态说一轮结束了之后，先等这么久让跟读把真正的结束报上来，默认 2000
  emptyStatusWaitMs?: number; // 列表里有它、status 为空：最多再查这么久才回答 unknown，默认 3000（产品代码不设，测试用它缩短）
}
// noWorker：列表里有它、status 为空或没有 status 键（没有 worker 的登记行），queryStatus 等满之后回答的 unknown 才为真；其它回答都是假
export interface StatusView { status: SessionStatus; shortId: string | null; noWorker: boolean }
export interface SelfCheck { ok: boolean; version: string | null; problems: string[] }
export interface WakeInfo { shortId: string; savedOptions: string[] }

// 列表里有它、status 为空：最多再查这么久，之后还空就按残留登记处理
const DEFAULT_EMPTY_STATUS_WAIT_MS = 3000;
// waitStopped 最多等这么久
const STOP_WAIT_MS = 10_000;
// 会话记录文件还不存在时，每隔这么久再找一次
const FIND_FILE_INTERVAL_MS = 2000;
// 周期查状态连续失败这么多次才算 fatal
const FAILED_POLLS_LIMIT = 3;

const DEFAULT_WAIT_POLL_MS = 300;
const DEFAULT_POLL_IDLE_MS = 3000;
const DEFAULT_POLL_BUSY_MS = 1500;
const DEFAULT_TAIL_INTERVAL_MS = 400;
const DEFAULT_SETTLE_MS = 3000;
const DEFAULT_END_GRACE_MS = 2000;

// 用户看得见、固定文字里没有的几句
const TAKEN_AT_START_MESSAGE = "这条对话还开在终端里，不是用 attach 接入的。先在那里输入 /exit，再启动中继";
const COPY_AGAIN_MESSAGE = "唤醒时 claude 又复制了一份副本，重试之后还是这样：这条对话此刻还开在终端里。请先在那里输入 /exit，再从眼镜重发";
const OTHER_SESSION_MESSAGE = "唤醒时 claude 新建了另一个会话，已经把它停掉并移除。请重试；反复出现时请到电脑前查看";
// 对话是用 --worktree 建的：复制或新建出来的那个会话只停不掉（rm 会删掉工作树），提示里改说这一句
const COPY_NOT_REMOVED_NOTE = (shortId: string): string => `唤醒时复制出来的那个副本（${shortId}）已经停掉，但没有移除：它是用 --worktree 建的，不要对它执行 claude rm（rm 会删掉工作树）。请到电脑前清理`;
const OTHER_NOT_REMOVED_MESSAGE = (shortId: string): string => `唤醒时 claude 新建了另一个会话（${shortId}），已经把它停掉，但没有移除：它是用 --worktree 建的，不要对它执行 claude rm（rm 会删掉工作树）。请到电脑前清理`;
// 两种拒绝（目录没被信任、用户主目录）在眼镜上是同一句：主目录一次只信任一个会话，接受信任提示也不能从那里启动后台会话，所以叫用户换项目目录
const NOT_TRUSTED_MESSAGE = "Claude Code 不肯从这个目录启动后台会话：目录还没有被信任，或者它是用户主目录。主目录不能用于中继，换一个项目目录；其它目录先在里面运行一次 claude，完成信任确认，再启动中继";
const NO_SHORT_ID_MESSAGE = "唤醒命令的输出里没有读到短 id，无法确认对话是否起来。请重试；反复出现时请到电脑前查看";
const NO_ROW_SHORT_ID_MESSAGE = "运行列表里有这条对话，却读不到它的短 id。请到电脑前执行 claude agents --json 查看";
const NOT_STOPPED_MESSAGE = "执行 claude stop 之后，对话没有在 10 秒内停下来。请到电脑前查看之后重试";
const SEE_DESKTOP = "请到电脑前查看";
const RETRY_SEE_DESKTOP = "请重试；反复出现时请到电脑前查看";
const NO_EXE_MESSAGE = "找不到 claude 可执行文件。用 --claude-path 指定 claude.exe 的完整路径";

const defaultSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const clock = (deps: BgDeps): number => (deps.now ?? Date.now)();
const pause = (deps: BgDeps, ms: number): Promise<void> => (deps.sleep ?? defaultSleep)(ms);
const waitPollMs = (deps: BgDeps): number => deps.waitPollMs ?? DEFAULT_WAIT_POLL_MS;
const pollIdleMs = (deps: BgDeps): number => deps.pollIdleMs ?? DEFAULT_POLL_IDLE_MS;
const pollBusyMs = (deps: BgDeps): number => deps.pollBusyMs ?? DEFAULT_POLL_BUSY_MS;
const timeoutSeconds = COMMAND_TIMEOUT_MS / 1000;
const hasStatus = (row: AgentsRow): boolean => row.status !== null && row.status !== "";
const inList = (rows: AgentsRow[], sessionId: string): boolean => rows.some((row) => row.sessionId === sessionId);
const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

// 执行一条命令并交给 onCommand（启动不了时 run 拒绝，这里跟着拒绝）。
async function exec(deps: BgDeps, args: string[]): Promise<RunResult> {
  const result = await deps.run(args, deps.cwd);
  deps.onCommand?.(result);
  return result;
}

// 读一次运行列表。退出码不是 0、超时、输出不是合法 JSON、字段对不上都算失败，隔 waitPollMs 重试一次，再失败才抛出去：
// FormatError 的消息写明是哪一种失败；run 拒绝（启动不了）原样抛。
async function readList(deps: BgDeps, args: string[] = ["agents", "--json"]): Promise<AgentsRow[]> {
  try {
    return await readListOnce(deps, args);
  } catch {
    await pause(deps, waitPollMs(deps));
    return readListOnce(deps, args);
  }
}

// 读一次运行列表，不重试；main 在选择器之前读列表也用它
export async function readListOnce(deps: BgDeps, args: string[]): Promise<AgentsRow[]> {
  const result = await exec(deps, args);
  if (result.timedOut) throw new FormatError(`claude agents 超过 ${timeoutSeconds} 秒没有返回`);
  if (result.code !== 0) throw new FormatError(`claude agents 的退出码是 ${result.code}`);
  return parseAgents(result.stdout);
}

// 这个会话在列表里，而且它的行上 status 都是空的（没有 interactive 行，也不认得别的值）
function statusIsEmpty(rows: AgentsRow[], sessionId: string): boolean {
  const own = rows.filter((row) => row.sessionId === sessionId);
  return own.length > 0 && own.every((row) => row.kind === "background" && !hasStatus(row));
}

/**
 * 查一次状态：不在列表要两次才算；status 为空或没有 status 键最多再查 emptyStatusWaitMs（默认 3000 毫秒），之后还空返回 unknown，noWorker 为真
 * （没有 worker 的登记行）；其它回答 noWorker 都为假，包括 status 是不认识的值的 unknown；读不出来隔 waitPollMs 重试一次。
 */
export async function queryStatus(deps: BgDeps, sessionId: string): Promise<StatusView> {
  let absent = 0;
  let emptySince: number | null = null;
  for (;;) {
    const rows = await readList(deps);
    if (!inList(rows, sessionId)) {
      absent += 1;
      if (absent >= 2) return { status: "stopped", shortId: null, noWorker: false };
    } else {
      absent = 0;
      const status = classify(rows, sessionId);
      const shortId = shortIdOf(rows, sessionId);
      if (status !== "unknown") return { status, shortId, noWorker: false };
      if (!statusIsEmpty(rows, sessionId)) return { status, shortId, noWorker: false }; // 不是空，是不认识的值：不用等
      const now = clock(deps);
      if (emptySince === null) emptySince = now;
      if (now - emptySince >= (deps.emptyStatusWaitMs ?? DEFAULT_EMPTY_STATUS_WAIT_MS)) return { status, shortId, noWorker: true };
    }
    await pause(deps, waitPollMs(deps));
  }
}

/** 等对话完全停止：每 waitPollMs 查一次，连续两次列表里没有它才算停止；最多等 10 秒。读列表失败的那一次不算「不在」。 */
export async function waitStopped(deps: BgDeps, sessionId: string): Promise<boolean> {
  const deadline = clock(deps) + STOP_WAIT_MS;
  let absent = 0;
  for (;;) {
    absent = inList(await readList(deps), sessionId) ? 0 : absent + 1;
    if (absent >= 2) return true;
    if (clock(deps) >= deadline) return false;
    await pause(deps, waitPollMs(deps));
  }
}

// 唤醒命令返回之后的窗口（settleMs）：pick 从列表里取到结果就返回；没取到就隔 waitPollMs 再查，查到窗口结束为止（不提前判死）。
async function settle<T>(deps: BgDeps, pick: (rows: AgentsRow[]) => T | null): Promise<T | null> {
  const deadline = clock(deps) + (deps.settleMs ?? DEFAULT_SETTLE_MS);
  for (;;) {
    const found = pick(await readList(deps));
    if (found !== null) return found;
    if (clock(deps) >= deadline) return null;
    await pause(deps, waitPollMs(deps));
  }
}

/** 唤醒命令返回之后调用：窗口里运行列表出现 sessionId 相等的 background 行、status 不为空才是 true。 */
export function confirmWoken(deps: BgDeps, sessionId: string): Promise<boolean> {
  const found = settle(deps, (rows) => (rows.some((row) => row.kind === "background" && row.sessionId === sessionId && hasStatus(row)) ? true : null));
  return found.then((ok) => ok !== null);
}

// 新对话：按唤醒输出里的短 id 在运行列表里找到那一行，带回完整的会话 id。
function confirmWokenByShortId(deps: BgDeps, shortId: string): Promise<string | null> {
  return settle(deps, (rows) => rows.find((row) => row.kind === "background" && row.id === shortId && hasStatus(row))?.sessionId ?? null);
}

// 命令必须正常结束：超时或退出码不是 0 都回 session_unavailable。
function mustSucceed(result: RunResult, label: string, advice: string): void {
  if (result.timedOut) throw new SessionError("session_unavailable", `${label} 超过 ${timeoutSeconds} 秒没有返回。${advice}`);
  if (result.code !== 0) throw new SessionError("session_unavailable", `${label} 没有成功结束（退出码 ${result.code}）。${advice}`);
}

// claude stop <短 id>，然后等它完全停止；10 秒内没停下来回 session_unavailable。
async function stopSession(deps: BgDeps, shortId: string, sessionId: string): Promise<void> {
  mustSucceed(await exec(deps, ["stop", shortId]), "claude stop", SEE_DESKTOP);
  if (!(await waitStopped(deps, sessionId))) throw new SessionError("session_unavailable", NOT_STOPPED_MESSAGE);
}

// 停掉 claude 意外复制或新建出来的那个会话，移除它（remove 为真）。短 id 只来自刚执行完的唤醒命令的输出，只对它执行 rm；
// 对话是用 --worktree 建的时只停不移除（rm 会删掉工作树），留给用户到电脑前清理。
async function stopAccidental(deps: BgDeps, shortId: string, remove: boolean): Promise<void> {
  mustSucceed(await exec(deps, ["stop", shortId]), "claude stop", SEE_DESKTOP);
  if (remove) mustSucceed(await exec(deps, ["rm", shortId]), "claude rm", SEE_DESKTOP);
}

type WakeCheck =
  | { kind: "copy"; copyId: string; savedOptions: string[] }
  | { kind: "other"; printedId: string; sessionId: string; savedOptions: string[] }
  | { kind: "ok"; printedId: string | null; savedOptions: string[] };

// 核对唤醒命令的输出（标准输出和标准错误拼起来）：超时、目录没被信任、没成功结束、复制了副本、打印了别的短 id。
// 目录没被信任先于退出码判断：真的 CLI 拒绝时只打印那一句、退出码是 1，先看退出码的话眼镜上只会看到「请重试」。
// picked 是已有的对话（新对话没有）；打印出来的短 id 和它的短 id 不一样才是「别的短 id」。
function inspectWake(result: RunResult, picked: { sessionId: string; shortId: string | null } | null): WakeCheck {
  if (result.timedOut) throw new SessionError("session_unavailable", `唤醒命令超过 ${timeoutSeconds} 秒没有返回。${RETRY_SEE_DESKTOP}`);
  const wake = parseWakeOutput(result.stdout + result.stderr);
  if (wake.notTrusted) throw new SessionError("session_unavailable", NOT_TRUSTED_MESSAGE);
  if (result.code !== 0) throw new SessionError("session_unavailable", `唤醒命令没有成功结束（退出码 ${result.code}）。${RETRY_SEE_DESKTOP}`);
  if (wake.copyId !== null) return { kind: "copy", copyId: wake.copyId, savedOptions: wake.savedOptions };
  if (picked !== null && wake.printedId !== null && picked.shortId !== null && wake.printedId !== picked.shortId) {
    return { kind: "other", printedId: wake.printedId, sessionId: picked.sessionId, savedOptions: wake.savedOptions };
  }
  return { kind: "ok", printedId: wake.printedId, savedOptions: wake.savedOptions };
}

// 「打印了别的短 id」先核对再动手（putInBackground 和 send 共用）：读一次运行列表，按打印出来的短 id 找 background 行。
// 它的 sessionId 不是选中的对话：claude 新建的会话，停掉移除（remove 为假时只停），返回 "accidental"，调用方回错误。
// 是选中的对话（它重新登记之后换了短 id），或者列表里找不到这一行（只停、不 rm）：返回 "continue"，调用方记下打印出来的短 id，
// 当作正常唤醒往下走，由确认窗口决定。中继对选中的对话永不执行 rm。
async function resolvePrintedId(deps: BgDeps, printedId: string, sessionId: string, remove: boolean): Promise<"accidental" | "continue"> {
  const row = (await readList(deps)).find((candidate) => candidate.kind === "background" && candidate.id === printedId);
  if (row !== undefined && row.sessionId !== sessionId) {
    await stopAccidental(deps, printedId, remove);
    return "accidental";
  }
  if (row === undefined) await stopAccidental(deps, printedId, false);
  return "continue";
}

// 副本的提示：移除了就是原来那一句；--worktree 建的只停没移除，再说一句到电脑前清理。
function copyMessage(base: string, copyId: string, remove: boolean): string {
  return remove ? base : `${base}。${COPY_NOT_REMOVED_NOTE(copyId)}`;
}

// 新建出来的另一个会话的提示：移除了，或者（--worktree 建的）只停没移除。
function otherSessionMessage(printedId: string, remove: boolean): string {
  return remove ? OTHER_SESSION_MESSAGE : OTHER_NOT_REMOVED_MESSAGE(printedId);
}

/**
 * 设计 6.4 第 4 步：把选中的已有对话放到后台。只查一次列表（不在列表才按两次才算再查一次）：
 * taken 抛 session_unavailable；busy、idle、waiting 什么都不执行；stopped、以及 status 是不认识的值的 unknown，有短 id 就先停掉；
 * 列表里有它但 status 为空或没有 status 键（没有 worker 的登记行）不停：claude stop 对它每次都失败（2026-12-25 实测），直接唤醒；
 * 然后都 --bg --resume <完整 id>（不带指令、不带选项），再核对输出和运行列表（唤醒时复制了副本就是安全网）。失败抛 SessionError。
 */
export async function putInBackground(deps: BgDeps, sessionId: string): Promise<WakeInfo> {
  let rows = await readList(deps);
  let status = classify(rows, sessionId);
  if (status === "stopped") {
    rows = await readList(deps);
    status = classify(rows, sessionId);
  }
  if (status === "taken") throw new SessionError("session_unavailable", TAKEN_AT_START_MESSAGE);
  if (status === "busy" || status === "idle" || status === "waiting") {
    const shortId = shortIdOf(rows, sessionId);
    if (shortId === null) throw new SessionError("session_unavailable", NO_ROW_SHORT_ID_MESSAGE);
    return { shortId, savedOptions: [] };
  }
  let known = shortIdOf(rows, sessionId);
  if (known === null) known = shortIdOf(await readList(deps, ["agents", "--json", "--all"]), sessionId); // 已停止的对话：短 id 到 --all 里找
  if (known !== null && !statusIsEmpty(rows, sessionId)) await stopSession(deps, known, sessionId); // 没有 worker 的登记行不停：直接唤醒
  const check = inspectWake(await exec(deps, ["--bg", "--resume", sessionId]), { sessionId, shortId: known });
  const remove = !check.savedOptions.includes("--worktree"); // --worktree 建的：rm 会删掉工作树，只停不移除
  switch (check.kind) {
    case "copy":
      await stopAccidental(deps, check.copyId, remove);
      throw new SessionError("session_unavailable", copyMessage(TAKEN_AT_START_MESSAGE, check.copyId, remove));
    case "other":
      if ((await resolvePrintedId(deps, check.printedId, sessionId, remove)) === "accidental") {
        throw new SessionError("session_unavailable", otherSessionMessage(check.printedId, remove));
      }
      known = check.printedId; // 选中的对话换了短 id，或者列表里还没有它：按打印出来的短 id 往下走
      break;
    default:
      break;
  }
  if (!(await confirmWoken(deps, sessionId))) {
    throw new SessionError("session_unavailable", wakeDeadHint((name) => check.savedOptions.includes(name), check.printedId ?? known) ?? WAKE_DEAD_MESSAGE);
  }
  const shortId = check.printedId ?? known;
  if (shortId === null) throw new SessionError("session_unavailable", NO_SHORT_ID_MESSAGE);
  return { shortId, savedOptions: check.savedOptions };
}

/** 自检：--version 和 --help（都用 cwd）。version 读不到是 null；problems 每一条写明发生了什么、该做什么；ok 只在 problems 为空时为真。不比对版本，那由调用方提醒。 */
export async function selfCheck(run: Runner, cwd: string): Promise<SelfCheck> {
  const problems: string[] = [];
  const add = (problem: string): void => { if (!problems.includes(problem)) problems.push(problem); };
  // 跑一条自检命令：启动不了、超时、退出码不是 0 都记一条问题并返回 null
  const attempt = async (args: string[], label: string): Promise<RunResult | null> => {
    let result: RunResult;
    try {
      result = await run(args, cwd);
    } catch {
      add(NO_EXE_MESSAGE);
      return null;
    }
    if (result.timedOut) {
      add(`${label} 超过 ${timeoutSeconds} 秒没有返回。请到电脑前运行它查看`);
      return null;
    }
    if (result.code !== 0) {
      add(`${label} 的退出码是 ${result.code}。请到电脑前运行它查看`);
      return null;
    }
    return result;
  };
  let version: string | null = null;
  const versionResult = await attempt(["--version"], "claude --version");
  if (versionResult !== null) {
    version = parseVersionOutput(versionResult.stdout);
    if (version === null) add("claude --version 的输出里没有读到版本号。请到电脑前运行 claude --version 查看");
  }
  const helpResult = await attempt(["--help"], "claude --help");
  if (helpResult !== null) {
    const missing = missingSubcommands(helpResult.stdout);
    if (missing.length > 0) add(`claude --help 里没有列出 ${missing.join("、")}。这个版本的 Claude Code 不支持后台会话，请升级 claude`);
  }
  return { ok: problems.length === 0, version, problems };
}

export class BgSession implements ClaudeSession {
  private readonly deps: BgDeps;
  private readonly source = createEvents<ClaudeEvent>();
  private readonly machine: TurnMachine;
  private readonly init: Promise<void>;
  private sessionIdValue: string | null;
  private queue: Promise<void> = Promise.resolve();
  private actionsInFlight = 0;
  private closed = false;
  private dead = false;
  private polling = false;
  private pollRunning = false;
  private failedPolls = 0;
  private tailer: { stop(): void } | null = null;
  private tailStart: Promise<void> | null = null;
  private findTimer: NodeJS.Timeout | null = null;
  private gapTimer: NodeJS.Timeout | null = null;   // 轮询间隔的计时器（默认 sleep 时）；close() 清掉它
  private gapDone: (() => void) | null = null;      // 结束当前这次轮询间隔的等待；close() 用它把轮询循环叫醒
  readonly events: AsyncIterable<ClaudeEvent>;

  constructor(deps: BgDeps, sessionId: string | null, init?: { shortId: string | null; savedOptions?: string[] }) {
    this.deps = deps;
    this.sessionIdValue = sessionId;
    this.machine = new TurnMachine({
      shortId: init?.shortId ?? null,
      savedOptions: init?.savedOptions,
      endGraceMs: deps.endGraceMs ?? DEFAULT_END_GRACE_MS,
    });
    this.events = this.source.iterable;
    if (sessionId === null) {
      this.init = Promise.resolve();
    } else {
      this.ensureTail(); // 找记录文件、读最后一条用户文字、开始跟读：排在一个初始化任务里
      this.init = this.tailStart ?? Promise.resolve();
    }
  }

  get sessionId(): string | null { return this.sessionIdValue; }
  get shortId(): string | null { return this.machine.shortId; }

  send(text: string): Promise<void> {
    return this.enqueue(() => this.doSend(text));
  }

  interrupt(): Promise<void> {
    return this.enqueue(() => this.doInterrupt());
  }

  // 停跟读、停轮询，不碰后台会话。轮询循环正等在两次查询之间：把它叫醒、清掉那次等待的计时器，循环回到开头的条件就退出，
  // 不留定时器把进程留在后台（不然 Ctrl+C 之后中继要晚到 3 秒才退得出去）
  async close(): Promise<void> {
    this.closed = true;
    this.tailer?.stop();
    this.tailer = null;
    if (this.findTimer !== null) clearTimeout(this.findTimer);
    this.findTimer = null;
    this.wakePolls();
  }

  // 轮询之间等 ms。默认的 sleep 把计时器记下来，wakePolls 能清掉它并提前结束这次等待；
  // 测试注入的 sleep 取消不了，只让循环等的这个承诺先结束（那个定时器到点时再结束已经结束过的，不起作用）
  private waitGap(ms: number): Promise<void> {
    const done = Promise.withResolvers<void>();
    const finish = (): void => {
      this.gapTimer = null;
      this.gapDone = null;
      done.resolve();
    };
    this.gapDone = finish;
    const injected = this.deps.sleep;
    if (injected === undefined) this.gapTimer = setTimeout(finish, ms);
    else void injected(ms).then(finish, finish);
    return done.promise;
  }

  private wakePolls(): void {
    if (this.gapTimer !== null) clearTimeout(this.gapTimer);
    this.gapDone?.();
  }

  // on 为真，或者中继自己发出的一轮还没结束时，才轮询状态
  setPolling(on: boolean): void {
    this.polling = on;
    if (on) this.kickPolls();
  }

  // send、interrupt 排成一对：同一时间只做一件会改变状态的事；前一件失败不影响后一件。
  private enqueue(task: () => Promise<void>): Promise<void> {
    const run = async (): Promise<void> => {
      this.actionsInFlight += 1;
      try {
        await task();
      } finally {
        this.actionsInFlight -= 1;
      }
    };
    const result = this.queue.then(run, run);
    this.queue = result.then(() => undefined, () => undefined);
    return result;
  }

  private emit(events: ClaudeEvent[]): void {
    for (const event of events) this.source.push(event);
  }

  /** 设计 6.5「发指令」的六步。副本回到第 3 步重来一次；其余失败都抛 SessionError，这一轮不算开始。 */
  private async doSend(text: string): Promise<void> {
    try {
      await this.sendSteps(text);
    } finally {
      // 以任何错误结束都不留标志（成功时 noteGlassesTurn 已经清掉）
      this.machine.setWaking(false);
    }
  }

  private async sendSteps(text: string): Promise<void> {
    for (let attempt = 0; ; attempt += 1) {
      const id = this.sessionIdValue;
      // 第 1 步：查状态（新对话还没有会话 id，跳过）
      let answering = false;
      if (id !== null) {
        const view = await queryStatus(this.deps, id);
        if (view.shortId !== null) this.machine.setShortId(view.shortId);
        if (view.status === "taken") {
          const shown = view.shortId ?? this.machine.shortId ?? id.slice(0, 8); // 前 8 位只用来显示
          throw new SessionError("session_unavailable", TAKEN_MESSAGE, fillShortId(TAKEN_NOTICE, shown));
        }
        if (view.status === "busy") throw new SessionError("busy", BUSY_MESSAGE);
        answering = view.status === "waiting";
        // 第 3 步：还在运行列表里（idle、waiting、残留登记）就先停掉；已停止时跳过。没有 worker 的登记行（noWorker）也不停：claude stop 对它每次都失败，指令直接唤醒它
        if (view.status !== "stopped" && !view.noWorker) {
          const shortId = view.shortId ?? this.machine.shortId;
          if (shortId === null) throw new SessionError("session_unavailable", NO_ROW_SHORT_ID_MESSAGE);
          await stopSession(this.deps, shortId, id);
          this.emit(this.machine.noteRelayStop()); // 停在对话框上的一轮：按被打断收掉
        }
      }
      // 第 4 步：唤醒，永不带选项参数。回答点选时，用户原话前面加一行。
      const prompt = answering ? `${ANSWER_PREFIX}${HUD_SEPARATOR}${text}` : text;
      const args = id === null ? ["--bg", withHudPrefix(prompt)] : ["--bg", "--resume", id, withHudPrefix(prompt)];
      this.machine.setWaking(true); // 唤醒期间跟读到的用户文字不当成一轮的开始（副本重试期间保持置位）
      const check = inspectWake(await exec(this.deps, args), id === null ? null : { sessionId: id, shortId: this.machine.shortId });
      // 意外复制或新建出来的会话：记下来的保存选项里有 --worktree 时只停不 rm（rm 会删掉工作树）
      const removeAccidental = (savedOptions: string[]): boolean => !this.machine.hasSavedOption("--worktree") && !savedOptions.includes("--worktree");
      if (check.kind === "copy") {
        await stopAccidental(this.deps, check.copyId, removeAccidental(check.savedOptions));
        if (attempt > 0) throw new SessionError("session_unavailable", copyMessage(COPY_AGAIN_MESSAGE, check.copyId, removeAccidental(check.savedOptions)));
        continue; // 回到第 3 步重来一次
      }
      if (check.kind === "other") {
        const remove = removeAccidental(check.savedOptions);
        if ((await resolvePrintedId(this.deps, check.printedId, check.sessionId, remove)) === "accidental") {
          throw new SessionError("session_unavailable", otherSessionMessage(check.printedId, remove));
        }
        // 选中的对话换了短 id，或者列表里还没有它：当作正常唤醒，下面记下打印出来的短 id
      }
      // 第 5 步：核对运行列表。新对话同时按短 id 取完整的会话 id。
      this.machine.noteSavedOptions(check.savedOptions);
      if (check.printedId !== null) this.machine.setShortId(check.printedId); // 短 id 来自唤醒输出；起不来的提示里要写它
      let newId: string | null;
      if (id === null) {
        if (check.printedId === null) throw new SessionError("session_unavailable", NO_SHORT_ID_MESSAGE);
        newId = await confirmWokenByShortId(this.deps, check.printedId);
      } else {
        newId = (await confirmWoken(this.deps, id)) ? id : null;
      }
      if (newId === null) throw new SessionError("session_unavailable", WAKE_DEAD_MESSAGE, this.machine.wakeDeadHint());
      const shortId = check.printedId ?? this.machine.shortId;
      if (shortId === null) throw new SessionError("session_unavailable", NO_SHORT_ID_MESSAGE);
      // 第 6 步：先发 session，再开一轮
      this.sessionIdValue = newId;
      this.ensureTail();
      this.emit([{ type: "session", sessionId: newId, shortId, resumed: id !== null, ...(check.savedOptions.length > 0 ? { savedOptions: check.savedOptions } : {}) }]);
      this.emit(this.machine.noteGlassesTurn(text, clock(this.deps), shortId));
      this.kickPolls(); // 中继自己的一轮开着时也要查状态
      return;
    }
  }

  // 打断：只有 stop 和 waitStopped，不唤醒（有的对话保存了 --reply-on-resume，不带指令唤醒会把被打断的那一轮接着做完）。
  // 新对话还没发过第一条指令时什么都没有，不用停。
  private async doInterrupt(): Promise<void> {
    const id = this.sessionIdValue;
    const shortId = this.machine.shortId;
    if (id === null || shortId === null) return;
    await stopSession(this.deps, shortId, id);
    this.emit(this.machine.noteRelayStop());
  }

  // 跟读从拿到会话 id 起一直跑到 close()。记录文件还不存在时每隔 2 秒再找一次。
  private ensureTail(): void {
    const id = this.sessionIdValue;
    if (id === null || this.closed || this.tailer !== null || this.tailStart !== null) return;
    // 这里的错误只会是读记录文件的毛病：初始化任务不把它抛给没人等的地方，认领不到就当没有
    this.tailStart = this.startTail(id).catch(() => undefined).finally(() => { this.tailStart = null; });
  }

  private async startTail(id: string): Promise<void> {
    const file = findTranscriptFile(this.deps.home, id);
    if (file === null) {
      if (this.findTimer === null && !this.closed) {
        this.findTimer = setTimeout(() => { this.findTimer = null; this.ensureTail(); }, FIND_FILE_INTERVAL_MS);
      }
      return;
    }
    // 最后一条用户文字先读到手，第一次查到 busy 才认领得对；读不到就当没有
    const lastUserText = await readLastUserText(file).catch(() => null);
    if (this.closed || this.tailer !== null) return;
    this.machine.setSeedText(lastUserText);
    this.tailer = tailTranscript(file, {
      onBlocks: (event) => this.emit(this.machine.onBlocks(event.blocks, clock(this.deps))),
      intervalMs: this.deps.tailIntervalMs ?? DEFAULT_TAIL_INTERVAL_MS,
    });
  }

  private kickPolls(): void {
    if (!this.pollRunning && !this.closed && !this.dead) void this.pollLoop();
  }

  // 周期查状态：客户端连着（setPolling(true)）或中继自己的一轮还没结束时才跑，一次只查一个，下一个在上一个结束之后
  // pollIdleMs（上次是 busy 或一轮开着时 pollBusyMs）再开始。会改变状态的事（send、interrupt）进行时不查，那时由它们自己读列表。
  // 查到的结果交给状态机：状态视图、"absent"（连续两次不在列表）、"failed"（读列表失败了两次）；连续 3 次失败发一次 fatal，然后停到 close()。
  // 动作进行中回来的查询结果作废后回到开头的条件重新判断：打断、发指令失败之后没有别的地方会重启轮询，在这里退出的话这个客户端连着期间电脑上的那一轮就再也报不上来。
  // 查状态说一轮结束了的时候状态机先等跟读确认（endGraceMs）：那一轮还开着，所以这里照旧按忙时的间隔查，宽限一过它就在下一次查询时结束。
  private async pollLoop(): Promise<void> {
    this.pollRunning = true;
    try {
      await this.init;
      while (!this.closed && !this.dead && (this.polling || this.machine.turnOpen)) {
        const id = this.sessionIdValue;
        if (id === null || this.actionsInFlight > 0) {
          await this.waitGap(pollBusyMs(this.deps));
          continue;
        }
        let input: StatusInput;
        let busy = false;
        let failure = "";
        try {
          const view = await queryStatus(this.deps, id);
          if (this.closed) break;
          if (this.actionsInFlight > 0) continue; // 查的中间有人开始动会话了：这一次结果作废，回到开头重新判断（只是暂停，不是退出）
          busy = view.status === "busy";
          input = view.status === "stopped" ? "absent" : view;
          this.failedPolls = 0;
        } catch (err) {
          if (this.closed) break;
          if (this.actionsInFlight > 0) continue; // 失败的那一次也一样作废，不计入连续失败
          input = "failed";
          failure = messageOf(err);
          this.failedPolls += 1;
        }
        if (input === "failed") {
          if (this.failedPolls >= FAILED_POLLS_LIMIT) {
            this.emit([{ type: "fatal", error: `连续 ${FAILED_POLLS_LIMIT} 次读不到 claude 的运行列表（${failure}）。请到电脑前查看 claude agents --json 能否正常运行` }]);
            this.dead = true;
            break;
          }
        } else {
          this.emit(this.machine.onStatus(input, clock(this.deps)));
        }
        await this.waitGap(busy || this.machine.turnOpen ? pollBusyMs(this.deps) : pollIdleMs(this.deps));
      }
    } finally {
      this.pollRunning = false;
    }
  }
}
