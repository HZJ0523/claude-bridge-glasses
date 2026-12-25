// 测试用的假会话：不碰 claude，只记下 send、interrupt、close 的调用；事件由测试用 emit、fail 放进事件流。

import { createEvents, type ClaudeEvent, type ClaudeSession, type EventSource } from "./session.ts";

export class FakeSession implements ClaudeSession {
  readonly sent: string[] = [];
  interrupts = 0;
  closed = false;
  readonly events: AsyncIterable<ClaudeEvent>;
  private sendFn: ((text: string) => Promise<void>) | undefined;
  private readonly source: EventSource<ClaudeEvent>;

  constructor() {
    this.source = createEvents<ClaudeEvent>();
    this.events = this.source.iterable;
  }

  // 把一个事件放进事件流。
  emit(event: ClaudeEvent): void {
    this.source.push(event);
  }

  // 让事件流以这个错误结束。
  fail(error: Error): void {
    this.source.fail(error);
  }

  // 换掉 send 的行为；不设时 send 立刻成功。
  setSend(fn: (text: string) => Promise<void>): void {
    this.sendFn = fn;
  }

  // 调用的当下就记下 text，不等 sendFn 的承诺落定。
  send(text: string): Promise<void> {
    this.sent.push(text);
    return this.sendFn === undefined ? Promise.resolve() : this.sendFn(text);
  }

  async interrupt(): Promise<void> {
    this.interrupts += 1;
  }

  async close(): Promise<void> {
    this.closed = true;
  }
}
