// 实测的入口（npm run test:live）：设 CLAUDE_BRIDGE_LIVE=1，用 node --test 跑 test/live.test.ts，退出码照搬。
// 不经这个入口（npm test）时那个文件整组跳过。实测会启动真的 claude、消耗模型额度，只手动运行。

import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const TEST_FILE = fileURLToPath(new URL("../live.test.ts", import.meta.url));

if (import.meta.main) {
  const result = spawnSync(process.execPath, ["--test", TEST_FILE], { stdio: "inherit", env: { ...process.env, CLAUDE_BRIDGE_LIVE: "1" } });
  if (result.error !== undefined) process.stderr.write(`实测没有跑起来：${result.error.message}\n`);
  process.exitCode = result.status ?? 1;
}
