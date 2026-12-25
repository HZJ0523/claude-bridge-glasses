import test from "node:test";
import assert from "node:assert/strict";
import { FakeSession } from "../src/claude/fake-session.ts";
import { SessionError, createEvents, type ClaudeEvent } from "../src/claude/session.ts";

test("session: events pushed earlier are delivered in order, and fail() ends the iterator with that error", async () => {
  const src = createEvents<number>();
  src.push(1); src.push(2);
  const iterator = src.iterable[Symbol.asyncIterator]();
  assert.deepEqual(await iterator.next(), { value: 1, done: false });
  assert.deepEqual(await iterator.next(), { value: 2, done: false });
  const pending = iterator.next();            // 还没有第三个：先等着
  src.push(3);
  assert.deepEqual(await pending, { value: 3, done: false });
  const end = iterator.next();
  src.fail(new Error("boom"));
  await assert.rejects(end, /boom/);
});

test("session: FakeSession records sends and interrupts and forwards emitted events", async () => {
  const s = new FakeSession();
  let release = (): void => {};
  s.setSend(() => new Promise<void>((resolve) => { release = resolve; }));
  const p = s.send("你好");
  assert.deepEqual(s.sent, ["你好"]);
  release();
  await p;
  await s.interrupt();
  s.emit({ type: "turn_start", origin: "glasses", prompt: "你好" });
  const next = await s.events[Symbol.asyncIterator]().next();
  assert.deepEqual(next.value, { type: "turn_start", origin: "glasses", prompt: "你好" });
  assert.equal(s.interrupts, 1);
  assert.equal(s.closed, false);
  assert.equal(new SessionError("busy", "x").code, "busy");
  await s.close();
  assert.equal(s.closed, true);
});

test("session: createEvents keeps queued values before failing, stays ended, and closes on an early stop", async () => {
  const src = createEvents<number>();
  src.push(1); src.push(2);
  src.fail(new Error("late"));
  const iterator = src.iterable[Symbol.asyncIterator]();
  assert.deepEqual(await iterator.next(), { value: 1, done: false });
  assert.deepEqual(await iterator.next(), { value: 2, done: false });
  await assert.rejects(iterator.next(), /late/);      // 排着的值先交出去，再以错误结束
  src.push(3);                                        // 失败之后 push 不起作用
  const again = src.iterable[Symbol.asyncIterator]();
  await assert.rejects(again.next(), /late/);         // 结束之后再迭代，还是这个错误

  const other = createEvents<number>();
  other.push(7);
  const it = other.iterable[Symbol.asyncIterator]();
  assert.deepEqual(await it.next(), { value: 7, done: false });
  const hanging = it.next();
  await it.return?.();                                // 提前停止：来源关闭
  assert.deepEqual(await hanging, { value: undefined, done: true });
  other.push(8);                                      // 关闭之后 push 不起作用
  assert.deepEqual(await it.next(), { value: undefined, done: true });
});
