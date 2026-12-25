// 中继核心与 Claude Code 之间的边界：核心只认 ClaudeSession，不直接碰 claude 命令。
// 这里放事件类型、会话接口、这一层的错误、事件队列，以及给用户看的固定文字。

import type { ActivityKind, ActivitySource, ErrorCode, TurnOrigin } from "../protocol.ts";

export type ClaudeEvent =
  | { type: "session"; sessionId: string; shortId: string; resumed: boolean; savedOptions?: string[] }
  | { type: "turn_start"; origin: TurnOrigin; prompt: string }
  | { type: "turn_prompt"; prompt: string }
  | { type: "activity"; source: ActivitySource; kind: ActivityKind; tool?: string; text: string }
  | { type: "waiting"; question: string }
  | { type: "turn_end"; status: "ok" | "interrupted" | "error"; reply?: string; error?: string }
  | { type: "fatal"; error: string };

export interface ClaudeSession {
  send(text: string): Promise<void>;
  interrupt(): Promise<void>;
  close(): Promise<void>;
  readonly events: AsyncIterable<ClaudeEvent>;
}

// 这一层出的错：code 是发给眼镜端的错误码，notice 是要给用户看的补充说明。
export class SessionError extends Error {
  code: ErrorCode;
  // declare：没给 notice 时不留这个属性（不带 declare 的字段声明会变成值为 undefined 的自有属性）。
  declare notice?: string;

  constructor(code: ErrorCode, message: string, notice?: string) {
    super(message);
    this.name = "SessionError";
    this.code = code;
    if (notice !== undefined) this.notice = notice;
  }
}

export interface EventSource<T> {
  push(value: T): void;
  fail(error: Error): void;
  readonly iterable: AsyncIterable<T>;
}

// 等着的 next() 的收尾：有值就 resolve，源失败了就 reject。
interface Waiter<T> {
  resolve(result: IteratorResult<T>): void;
  reject(error: Error): void;
}

/**
 * 一个消费者的事件队列：没人来取时先攒着（没有上限），有 next() 等着时 push 直接交给它，顺序不变。
 * fail(error) 之后：攒下的值先发完，迭代再以这个错误结束；之后 push 不起作用，再 fail 也忽略。
 * 消费方提前收手（对迭代器调 return()，或者从 for await 里 break）就关掉这个源：之后的 push 一律丢弃。
 */
export function createEvents<T>(): EventSource<T> {
  const backlog: T[] = [];
  const waiters: Waiter<T>[] = [];
  let failure: Error | undefined;
  let closed = false;
  const end = (): IteratorResult<T> => ({ value: undefined, done: true });

  const settle = (): void => {
    while (waiters.length > 0 && (backlog.length > 0 || failure !== undefined)) {
      const waiter = waiters.shift()!;
      if (backlog.length > 0) waiter.resolve({ value: backlog.shift()!, done: false });
      else waiter.reject(failure!);
    }
  };

  return {
    push(value: T): void {
      if (closed || failure !== undefined) return;
      backlog.push(value);
      settle();
    },
    fail(error: Error): void {
      if (closed || failure !== undefined) return;
      failure = error;
      settle();
    },
    iterable: {
      [Symbol.asyncIterator](): AsyncIterator<T> {
        return {
          next(): Promise<IteratorResult<T>> {
            if (closed) return Promise.resolve(end());
            return new Promise<IteratorResult<T>>((resolve, reject) => {
              waiters.push({ resolve, reject });
              settle();
            });
          },
          return(): Promise<IteratorResult<T>> {
            closed = true;
            backlog.length = 0;
            for (const waiter of waiters.splice(0)) waiter.resolve(end());
            return Promise.resolve(end());
          },
        };
      },
    },
  };
}

// 给用户看的固定文字
export const TAKEN_MESSAGE = "这个对话正开在终端里。请在那里输入 /exit，再从眼镜重发。";
export const BUSY_MESSAGE = "电脑上正在执行一轮，等它结束或者先打断。";
export const TAKEN_NOTICE = "这个对话正开在终端里，不是用 attach 接入的。请在那里输入 /exit；以后用 claude attach <短 id> 接入。";
export const ANSWER_PREFIX = "请把下面这句当作我对上一个问题的回答。";
export const WAITING_FALLBACK_QUESTION = "Claude 在等你确认，可以到电脑前处理，或者说出你的决定";
export const VANISHED_ERROR = "对话自己退出了。下一条指令会试着重新接上；反复出现时，在这台电脑上执行 claude rm <短 id>，再重启中继（rm 之后这条对话保存的启动选项会全部丢掉，它改为按当前配置运行）";
export const WAKE_DEAD_MESSAGE = "唤醒命令报告成功，但对话没有出现在运行列表里。请重试";
export const SETTINGS_LOST_MESSAGE = "这条对话保存的后台启动选项失效了，它起不来。在这台电脑上执行 claude rm <短 id>，再重新启动中继：它会按当前配置重新登记，对话内容不受影响。注意：rm 之后这条对话保存的启动选项就全部丢掉了，它改为按当前配置运行";
export const RESUME_PROMPT_LABEL = "接续上一轮";
// 用 --worktree 建的对话：claude rm 会删掉它的工作树，所以提示里不能让人执行 rm（设计 6.4 失败表第三行）。
export const WORKTREE_SETTINGS_LOST_MESSAGE = "这条对话保存的后台启动选项失效了，它起不来。它是用 --worktree 建的，不能执行 claude rm（rm 会删掉它的工作树）。请到电脑前查看";
export const WORKTREE_VANISHED_ERROR = "对话自己退出了。下一条指令会试着重新接上；它是用 --worktree 建的，不要对它执行 claude rm（rm 会删掉它的工作树）。反复出现时请到电脑前查看";
