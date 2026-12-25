// 测试辅助：纯计时、让已排队的异步处理跑完、等条件成立。

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// 让已经排队的异步处理跑完（微任务、一轮事件循环）；不等子进程的 close。
export function settle(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

// 每隔 stepMs 检查一次 cond，直到成立；超过 timeoutMs 抛错。
export async function waitFor(cond: () => boolean, timeoutMs = 2000, stepMs = 10): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!cond()) {
    if (Date.now() >= deadline) throw new Error(`等待条件成立超过了 ${timeoutMs} 毫秒`);
    await sleep(stepMs);
  }
}
