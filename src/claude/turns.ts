// 把查到的状态和跟读到的块变成 ClaudeEvent：纯逻辑，没有 I/O、没有计时器，时间由调用方传进来。只被 bg-session.ts 使用。
// 一轮从 turn_start 到 turn_end 的每一条路径都在这里：
//   开轮：中继自己发的指令（noteGlassesTurn）、记录里的用户文字（电脑上开始的一轮；等确认期间来的会先收掉旧的一轮）、
//         查到 busy 或 waiting 而没有已知的一轮（onStatus 认领；记录刚报过上一轮结束的 END_QUIET_MS 内不认领）；
//   收轮：记录里的 turn_duration（ok）或接口出错的助手消息（error）、中继自己停的（interrupted，noteRelayStop，立刻）、
//         接入的终端里按 Esc 的标记（interrupted，立刻）、
//         状态离开 busy（interrupted）、连续两次不在列表或 status 一直为空（error）——这三种先等跟读确认（endGraceMs），
//         记录在宽限之内报上真正的结束就以记录为准。记录报的结束（turn_duration、接口出错、Esc 标记）之后 END_QUIET_MS 内 busy / waiting 不认领新一轮。
// 没有一轮进行着的时候，除了开新一轮的用户文字，什么都不产生事件。

import { clampText, type TurnOrigin } from "../protocol.ts";
import type { SessionStatus } from "./agents.ts";
import {
  RESUME_PROMPT_LABEL, SETTINGS_LOST_MESSAGE, VANISHED_ERROR, WAITING_FALLBACK_QUESTION, WORKTREE_SETTINGS_LOST_MESSAGE,
  WORKTREE_VANISHED_ERROR, type ClaudeEvent,
} from "./session.ts";
import {
  findQuestion, isGlassesMessage, singleLine, stripHarnessBlocks, stripHudPrefix, summarizeToolUse,
  type ParsedBlock,
} from "./transcript.ts";

// 一次查状态的结果：列表里的状态；"absent" 是连续两次都不在列表里；"failed" 是读列表失败了两次。
export type StatusInput = { status: SessionStatus; shortId: string | null } | "absent" | "failed";

// 中继自己唤醒之后的这段时间内，status 是 idle 不算一轮结束：刚唤醒的对话先空约 0.4 秒、再 idle 约 0.25 秒才变 busy。
const WAKE_QUIET_MS = 5000;
// 记录报上一轮结束（Esc 标记、turn_duration、接口出错的助手消息）之后的这段时间内，busy / waiting 不认领一轮（见 onStatus）：
// 查状态的那次读取可能在记录写下结束之前就发出去了，带回来的是翻转之前的 busy；认领就多出一轮空的，下一次 idle 再按打断收掉（2026-12-24 复审复现）。
// 时长和 WAKE_QUIET_MS 一样。中继自己停的不算：轮询在动作进行中不查，和动作重叠的那次读取作废（见 BgSession.pollLoop）
const END_QUIET_MS = WAKE_QUIET_MS;
// 一轮开着却迟迟等不到记录里的用户消息：这么久之后补一条 turn_prompt，内容是 RESUME_PROMPT_LABEL（接续上一轮时记录里不会有新的用户消息）。
const PROMPT_WAIT_MS = 5000;
// 电脑上那一轮的指令原文显示前 100 个码点；活动行的文字压成一行、截到 60 个码点。
const PROMPT_CODE_POINTS = 100;
const ACTIVITY_CODE_POINTS = 60;
// 停止之后 Claude Code 补记的那句，不是任何一轮的内容。
const NO_RESPONSE_TEXT = "No response requested.";

// 电脑上那一轮的指令原文：去掉 HUD 前缀和 Claude Code 加在用户文字开头的块（斜杠命令、task-notification），显示前 PROMPT_CODE_POINTS 个码点；
// 去完什么都不剩（只有块的斜杠命令行）就是 null：当作还没读到指令原文，过一阵由 labelLatePrompt 补「接续上一轮」，终端和眼镜说的一样
function promptOf(text: string): string | null {
  const shown = clampText(stripHarnessBlocks(stripHudPrefix(text)), PROMPT_CODE_POINTS).text;
  return shown === "" ? null : shown;
}

interface Turn {
  origin: TurnOrigin;
  prompt: string | null;      // null：还没读到指令原文（或者那条用户文字只有块，去完什么都不剩）
  startedAt: number;
  endTexts: string[];         // 这一轮里 stopReason 是 end_turn 的助手文字
  lastText: string | null;    // 这一轮最后一个助手文字
  question: string | null;    // 这一轮里最后一个 AskUserQuestion 的问题
}

type TurnEnd = Extract<ClaudeEvent, { type: "turn_end" }>;

// 查状态说开着的一轮结束了：先记下等确认，过了 endGraceMs 还开着才按它结束（见「一轮结束要等跟读确认」）
interface PendingEnd { since: number; end: TurnEnd }

// 固定文字里的 <短 id> 换成真实的短 id（只用来显示）
export function fillShortId(text: string, shortId: string | null): string {
  return text.replaceAll("<短 id>", shortId ?? "（短 id 未知）");
}

// 唤醒报告成功、对话却没起来时的提示文字：--worktree 建的对话不能让人执行 claude rm；有 --settings 才提示 claude rm；否则没有。
export function wakeDeadHint(has: (name: string) => boolean, shortId: string | null): string | undefined {
  if (has("--worktree")) return WORKTREE_SETTINGS_LOST_MESSAGE;
  if (has("--settings")) return fillShortId(SETTINGS_LOST_MESSAGE, shortId);
  return undefined;
}

export class TurnMachine {
  private turn: Turn | null = null;
  private pendingEnd: PendingEnd | null = null;
  private shortIdValue: string | null;
  private readonly savedOptions = new Set<string>();
  private seedText: string | null;
  private everOpened = false;
  private wokenAt: number | null = null;
  private endedAt: number | null = null; // 记录报上一轮结束的时刻（见 END_QUIET_MS）；开新一轮就作废
  private lastStatus: SessionStatus | null = null;
  private readonly endGraceMs: number;
  private waking = false; // 中继正在唤醒对话：这段时间跟读到的用户文字不当成一轮的开始

  constructor(init: { shortId: string | null; savedOptions?: string[]; lastUserText?: string | null; endGraceMs: number }) {
    this.shortIdValue = init.shortId;
    for (const name of init.savedOptions ?? []) this.savedOptions.add(name);
    this.seedText = init.lastUserText ?? null;
    this.endGraceMs = init.endGraceMs;
  }

  get turnOpen(): boolean { return this.turn !== null; }
  get shortId(): string | null { return this.shortIdValue; }

  setShortId(id: string): void { this.shortIdValue = id; }

  // 唤醒命令执行之前置位，noteGlassesTurn 开出这一轮或者 send 失败时清掉（副本重试期间保持置位）：
  // 真的 CLI 唤醒之后 status 先空约 0.4 秒、再 idle 约 0.25 秒才变 busy，唤醒命令返回之后还要再查一次运行列表才确认，
  // 中继自己那条用户消息在这段时间里就可能被跟读到；置位期间 onBlocks 忽略 user_text，事件顺序始终是先 session 后 turn_start。
  setWaking(on: boolean): void { this.waking = on; }

  // 记下来的保存选项里有没有这一个（--worktree 的副本不能 rm）
  hasSavedOption(name: string): boolean { return this.savedOptions.has(name); }

  // 唤醒输出里看到的保存选项名：之后判断该用哪一句提示文字靠它。
  noteSavedOptions(names: string[]): void {
    for (const name of names) this.savedOptions.add(name);
  }

  // 开始跟读时读到的最后一条用户文字：只用来认领构造时已经在跑的那一轮，开过一轮之后就作废。
  setSeedText(text: string | null): void {
    if (!this.everOpened) this.seedText = text;
  }

  // 唤醒报告成功、对话却没起来时的提示，按记下来的保存选项名挑那一句。
  wakeDeadHint(): string | undefined {
    return wakeDeadHint((name) => this.savedOptions.has(name), this.shortIdValue);
  }

  // 中继自己停了会话（打断，或者发指令前的 stop）：开着的一轮按被打断收掉。
  noteRelayStop(): ClaudeEvent[] {
    const events: ClaudeEvent[] = [];
    if (this.turn !== null) this.closeTurn({ type: "turn_end", status: "interrupted" }, events);
    return events;
  }

  // 中继自己唤醒并发了一条指令：之前还开着的一轮先按被打断收掉，再开一轮眼镜发来的。
  noteGlassesTurn(prompt: string, now: number, shortId: string | null): ClaudeEvent[] {
    const events: ClaudeEvent[] = [];
    if (this.turn !== null) this.closeTurn({ type: "turn_end", status: "interrupted" }, events);
    this.waking = false;
    this.wokenAt = now;
    if (shortId !== null) this.shortIdValue = shortId;
    this.openTurn("glasses", prompt, now, events);
    return events;
  }

  /**
   * 一次查状态的结果（周期查状态，或者发了指令之后）。没有一轮进行着时 busy 或 waiting 会认领一轮（waiting 认领之后照样发 waiting）；
   * 记录刚报过上一轮结束的 END_QUIET_MS 内不认领：翻转之前发出去的那次读取带回来的 busy 不是新的一轮。
   * 一轮开着时：waiting 发 waiting（每次进入 waiting 发一次）；idle 在中继自己唤醒 5 秒内不作数，否则是被打断；
   * absent（连续两次不在列表）和 unknown（status 空了 3 秒的残留登记）是对话自己退出，error 里带提示。
   * 后几种不立刻结束：先等跟读确认（endGraceMs），记录在宽限之内报上真正的结束就以记录为准。
   */
  onStatus(input: StatusInput, now: number): ClaudeEvent[] {
    const events: ClaudeEvent[] = [];
    this.settlePendingEnd(now, events);
    this.labelLatePrompt(now, events);
    if (input === "failed" || this.turn === null && input === "absent") return events;
    if (input === "absent") {
      this.deferEnd({ type: "turn_end", status: "error", error: this.vanishedError() }, now);
      return events;
    }
    if (input.shortId !== null) this.shortIdValue = input.shortId;
    // 没有已知的一轮而查到 busy 或 waiting（电脑上开始了一轮，或者中继启动时对话已经停在对话框上）：先认领一轮。
    // 记录刚报过上一轮结束的那一小段里不认领：那次的 busy 多半是翻转之前读到的，不是新的一轮（用户文字来了照常开一轮）
    if (this.turn === null && (input.status === "busy" || input.status === "waiting") && !this.withinEndQuiet(now)) this.openAdoptedTurn(now, events);
    const previous = this.lastStatus; // 刚认领的一轮：openTurn 把它置成了 null
    this.lastStatus = input.status;
    const turn = this.turn;
    if (turn === null) return events;
    switch (input.status) {
      case "idle":
        if (!this.withinWakeQuiet(now)) this.deferEnd({ type: "turn_end", status: "interrupted" }, now);
        break;
      case "unknown":
        // queryStatus 已经等满 3 秒才报 unknown，这里就是「status 连续 3 秒是空的」
        this.deferEnd({ type: "turn_end", status: "error", error: this.vanishedError() }, now);
        break;
      case "waiting":
        // 认领来的那一轮问题那一行早于跟读的起点，显示的是兜底文字
        if (previous !== "waiting") events.push({ type: "waiting", question: turn.question ?? WAITING_FALLBACK_QUESTION });
        break;
      default:
        break; // busy、taken：开着的一轮照旧
    }
    return events;
  }

  /** 跟读到的块。用户文字开一轮或补指令原文；助手文字和工具调用是活动行；turn_duration、接口出错和终端里按 Esc 的标记收轮（立刻，不等确认）；工具结果不产生事件。 */
  onBlocks(blocks: ParsedBlock[], now: number): ClaudeEvent[] {
    const events: ClaudeEvent[] = [];
    this.settlePendingEnd(now, events);
    this.labelLatePrompt(now, events);
    for (const block of blocks) {
      const turn = this.turn;
      switch (block.kind) {
        case "user_text": {
          if (block.sidechain || this.waking) break; // 子任务内部的消息；唤醒期间中继自己那条用户消息（这一轮还没开出来）
          const prompt = promptOf(block.text); // null：这条用户文字只有块，去完什么都不剩
          // 等确认期间来了新的用户消息（电脑上打断之后马上又输入了一轮）：旧的一轮按查状态说的结果收掉，再按这条文字开新一轮，不能吞掉它
          if (this.turn !== null && this.pendingEnd !== null) this.closeTurn(this.pendingEnd.end, events);
          if (this.turn === null) {
            this.openTurn(isGlassesMessage(block.text) ? "glasses" : "terminal", prompt, now, events);
          } else if (prompt !== null && this.turn.prompt === null) {
            this.turn.prompt = prompt; // 电脑上开始的一轮：指令原文到了
            events.push({ type: "turn_prompt", prompt });
          }
          break;
        }
        case "user_interrupt": {
          // 接入的终端里按了 Esc：这行就是记录里真正的结束，开着的一轮立刻按被打断收掉，不等确认；没有一轮时它不开一轮
          if (turn !== null) this.closeTurnByTranscript({ type: "turn_end", status: "interrupted" }, now, events);
          break;
        }
        case "assistant_tool": {
          if (turn === null) break;
          events.push({
            type: "activity", source: block.sidechain ? "subagent" : "main", kind: "tool", tool: block.name,
            text: singleLine(summarizeToolUse(block.name, block.input), ACTIVITY_CODE_POINTS),
          });
          if (block.name === "AskUserQuestion" && !block.sidechain) {
            turn.question = findQuestion([block]);
            // 查状态可能先一步看到 waiting、用了兜底文字：问题到了再发一次带问题的
            if (this.lastStatus === "waiting" && turn.question !== null) events.push({ type: "waiting", question: turn.question });
          }
          break;
        }
        case "assistant_text": {
          if (turn === null || block.text === NO_RESPONSE_TEXT) break;
          if (block.apiError) {
            this.closeTurnByTranscript({ type: "turn_end", status: "error", error: block.text }, now, events);
            break;
          }
          turn.lastText = block.text;
          if (block.stopReason === "end_turn") turn.endTexts.push(block.text);
          events.push({ type: "activity", source: block.sidechain ? "subagent" : "main", kind: "text", text: singleLine(block.text, ACTIVITY_CODE_POINTS) });
          break;
        }
        case "turn_duration": {
          if (turn === null) break;
          // 最终回复：这一轮里 end_turn 的助手文字用 \n\n 连接；一条都没有，取这一轮最后一个助手文字
          const reply = turn.endTexts.length > 0 ? turn.endTexts.join("\n\n") : turn.lastText;
          this.closeTurnByTranscript({ type: "turn_end", status: "ok", ...(reply === null ? {} : { reply }) }, now, events);
          break;
        }
        case "tool_result":
          break; // 只用来判断进度；停止之后补记的「结果未知」也在其中
      }
    }
    return events;
  }

  // 查到 busy 而没有已知的一轮：电脑上有人开始了一轮，或者这条对话在别处被唤醒接着做被打断的一轮。
  // 构造时读到的最后一条用户文字只在这里用一次；读不到就先开一轮空指令的，等记录里的用户消息再补。
  private openAdoptedTurn(now: number, events: ClaudeEvent[]): void {
    const seed = this.seedText;
    if (seed !== null) this.openTurn(isGlassesMessage(seed) ? "glasses" : "terminal", promptOf(seed), now, events);
    else this.openTurn("terminal", null, now, events);
  }

  private openTurn(origin: TurnOrigin, prompt: string | null, now: number, events: ClaudeEvent[]): void {
    this.turn = { origin, prompt, startedAt: now, endTexts: [], lastText: null, question: null };
    this.seedText = null;
    this.everOpened = true;
    this.lastStatus = null;
    this.endedAt = null; // 新的一轮开着，上一次结束不用再提防
    events.push({ type: "turn_start", origin, prompt: prompt ?? "" });
  }

  private closeTurn(end: TurnEnd, events: ClaudeEvent[]): void {
    if (this.turn === null) return;
    this.turn = null;
    this.pendingEnd = null;
    this.lastStatus = null;
    events.push(end);
  }

  // 记录报上一轮结束（Esc 标记、turn_duration、接口出错的助手消息）：收掉它，并记下时刻，之后 END_QUIET_MS 内 busy / waiting 不认领一轮
  private closeTurnByTranscript(end: TurnEnd, now: number, events: ClaudeEvent[]): void {
    this.endedAt = now;
    this.closeTurn(end, events);
  }

  // 查状态说这一轮结束了：先记下等确认。已经在等时，后来的查状态说它退出得更彻底（error）就按那个结束。
  private deferEnd(end: TurnEnd, now: number): void {
    if (this.pendingEnd === null) this.pendingEnd = { since: now, end };
    else if (end.status === "error") this.pendingEnd.end = end;
  }

  // 每次输入先看：等确认的结束已经过了 endGraceMs，这一轮还开着，就按查状态说的结束。
  // 跟读在宽限之内报上真正的结束时已经走 closeTurn 了，这里不会再碰到它。
  private settlePendingEnd(now: number, events: ClaudeEvent[]): void {
    const pending = this.pendingEnd;
    if (pending === null || this.turn === null || now - pending.since < this.endGraceMs) return;
    this.closeTurn(pending.end, events);
  }

  // 一轮开着、指令原文还不知道，过了 PROMPT_WAIT_MS：补一条 turn_prompt，内容是「接续上一轮」。
  private labelLatePrompt(now: number, events: ClaudeEvent[]): void {
    const turn = this.turn;
    if (turn === null || turn.prompt !== null || now - turn.startedAt < PROMPT_WAIT_MS) return;
    turn.prompt = RESUME_PROMPT_LABEL;
    events.push({ type: "turn_prompt", prompt: RESUME_PROMPT_LABEL });
  }

  private withinWakeQuiet(now: number): boolean {
    return this.wokenAt !== null && now - this.wokenAt < WAKE_QUIET_MS;
  }

  private withinEndQuiet(now: number): boolean {
    return this.endedAt !== null && now - this.endedAt < END_QUIET_MS;
  }

  // 对话自己退出时的 error 文字：--worktree 建的对话不能让人执行 claude rm。
  private vanishedError(): string {
    return fillShortId(this.savedOptions.has("--worktree") ? WORKTREE_VANISHED_ERROR : VANISHED_ERROR, this.shortIdValue);
  }
}
