# M1 探针记录（Task 1）

日期：2026-12-19。机器：Windows 11 Pro 10.0.22621，Node v24.16.0，Claude Code `2.1.353 (Claude Code)`。
对应计划：`docs/superpowers/plans/2026-12-19-m1-pc-relay.md` 的 Task 1；设计第 9 节的 11 个问题。
一次性脚本、原始输出和测量结果都在 `.superpowers/sdd/2026-12-19-m1-pc-relay/probe/`（下文记作 `probe/`）。本任务没有写任何产品代码。

占位符（2026-12-25，仓库公开之前）：本机用户名写作 `<用户名>`，其它项目的目录名写作 `项目A`、`项目B`、`项目C`、`项目D`，都不是真实的目录名。

## 结果表

| 编号 | 问题 | 结果 | 对设计的影响 |
| --- | --- | --- | --- |
| 问 1 | 指令经命令行参数传递（特殊字符、换行、2000 码点） | 通过：两次读回与发出逐字符一致，换行全部保留（199 码点 3 个换行；2112 码点 6 个换行） | `HUD_SEPARATOR` 用 `"\n"`。`note: woke session …` 在标准错误，`backgrounded ·` 在标准输出，两者都要收 |
| 问 2 | 各步耗时（停止、消失、唤醒、busy、首块落盘；40 MB 记录） | 只记录：5 周期里 `stop` 191–212 毫秒；返回后第一次查询（0–2 毫秒）就不在列表里；唤醒命令恒为 3213–3216 毫秒；`busy` 在唤醒开始后 3742–3762 毫秒（返回后 528–549）；首个 `text` 块 6795–12730 毫秒；`turn_duration` 10781–16819；整个周期 11656–17713。40 MB 记录不带指令唤醒：3213 毫秒返回，3722 毫秒出现在列表且已是 `idle`。没有一段超过 10 秒 | `waitStopped` 两次查不到约 0.65 秒，10 秒上限够用；唤醒命令要按 3.2 秒预期（不是 2 秒），30 秒超时够用；唤醒后先空 `status` 约 0.4 秒、再 `idle` 约 0.25 秒才变 `busy`，与设计「空的最多等 3 秒」一致，但那一次 `idle` 不能当一轮结束 |
| 问 3 | 连续 50 个「停止、等停、唤醒」有没有副本 | 通过：50 个周期短 id 全部一致，0 个副本，0 次失败，每周期 10201–22664 毫秒（中位 13398.5）；结束时 `C:\tmp` 下只有这一个会话 | 「停止 → 等消失 → 唤醒」的顺序可靠，设计第 3、4 步不用改 |
| 问 4 | `auto` 模式下的确认在后台会话里是什么样 | 只记录：三条（建文件再删、`node -e`、`git init` 再删目录）都没有出现 `status: "waiting"`，没有触发确认，每条的 `tool_result` 行带 `permissionDecision: {decision: "accept", source: "config", reasonType: "classifier"}`；`C:\tmp` 没有留下文件 | 未触发，留到验收时观察。Task 7 可以用 `permissionDecision.decision` 认出自动放行的工具调用 |
| 问 5 | （留给 Task 17 验收） | 通过（Task 17 实测，CLI 2.1.358）：接入的终端在每次眼镜发指令、每次眼镜打断时都退出，10 次发送 10 次退出（场景 2 五次、场景 4 五次；另有一次建文件的指令也是），从场景开始到终端进程消失 1.2 到 3.2 秒，就是中继执行 `claude stop` 的那一下；眼镜发的那一轮不会显示在接入的终端里。反过来，在接入的终端里按 Esc 打断眼镜发的长指令，眼镜端约 5 秒内收到 `turn_end`（interrupted），终端保持连接 | 不是「偶尔掉线」，是每次都退出：设计第 1 节、第 11 节和 README 照实改了 |
| 问 6 | 记录文件被整体改写时的大小、时间、首 4 KiB | 只记录：停止、唤醒、一次工具调用和结束后 30 秒内（510 个样本，间隔约 111 毫秒，无空档）记录文件只追加（13 次，共 50867 字节），没有变短，前 4 KiB 没有变，`ino` 没有变；`ai-title` 是追加在文件末尾的行，不是写回文件头。**本次没有观察到整体改写**（只覆盖这一轮和前后 30 秒） | Task 7 的「变短或开头变了就从头重读」只是保险，本次没有触发过；首行是 `last-prompt`，内容一直不变 |
| 问 7 | 对话被别的进程直接打开（`claude -p --resume`） | 通过：`-p` 跑着时列表里有 `kind: "interactive"`、`sessionId` 相同的行（没有 `background` 行）；这时 `claude --bg --resume` 复制出副本 `03f37d47`（已停止、移除）；`-p` 结束后先 `stop` 再唤醒，原地续写 | Task 10 的 `taken` 判定不用改：看到 `interactive` 行就是「被别的进程打开」。注意文字是 `is open in another Claude Code process`，不是 `is already running in the background` |
| 问 8 | 短 id 唯一、是不是 `sessionId` 前 8 位 | 通过：8 行 `background` 的短 id 没有重复；8 个短 id 都等于各自 `sessionId` 的前 8 位（小写十六进制）。`interactive` 行没有 `id` 字段 | 代码不依赖「前 8 位」，按 `sessionId` 找行（设计已这样写） |
| 问 9 | 保存了 `--reply-on-resume` 的对话：打断只停止、不唤醒 | 通过：`--reply-on-resume` 不在帮助里但被接受并保存（唤醒时列出 `--reply-on-resume, --model`）；(a) 执行中只停止，2 秒时不在列表里；(b) 再发「只回复 yes」只处理这一条，没有续做数数；(c) 执行中停止后不带指令唤醒，自动把数数续完（没有新的 `user` 行）。Task 17 补测：没有保存 `--reply-on-resume` 的对话 `9f4c3aa7`，眼镜打断后重新 `claude attach`，60 秒内没有续做（0 条活动行，状态空闲） | 设计里「打断只停止、不唤醒」不用改 |
| 问 10 | 保存的启动选项失效：`--settings` 文件没了、`claude rm` | **不符合判定**：`--settings` 文件删掉后唤醒，命令照常输出 `backgrounded · … (idle — send a prompt to start)` 和保存的选项，但会话**从未出现在运行列表里**（守护进程日志：拉起后 116 毫秒 `exit 1 before init — Error: Settings file not found`），不是 5–20 秒。`claude rm` 之后再唤醒，输出里**没有** `note: woke session` 行，保存的选项一个都不剩（`roster.json` 的 `respawnFlags` 是 `[]`），不是「只剩 `--model`」 | Task 10 的 `12000` 要改：不用等 12 秒，会话拉起后立刻就死；唤醒命令的输出不能当成功，要以运行列表为准，替代阈值待 Task 10 实测后定（空闲机器上正常唤醒 7 次都在命令返回前 128–162 毫秒登记，只有 40 MB 记录的那次在返回后 0.5 秒才登记，样本少）；「`rm` 后只剩 `--model`」的说法要改成「全部丢掉」，`rm` 对用户自己的对话要更谨慎 |
| 问 11 | （留给 Task 17 验收） | 部分通过（Task 17 实测）：真实终端里中继启动正常，没有报错退出，列出保存的启动选项（`--effort, --permission-mode, --name, --model`），打印 `claude attach 9f4c3aa7`。带残留登记和 `--reply-on-resume`、`--settings` 的 `2f6fce6d` 那一遍由用户在 2026-12-25 走，**没有通过**：中继在第一条命令 `claude stop 2f6fce6d` 就停住（2.1.358 上对这种登记行 `claude stop` 每次都失败），见文末「实测（Task 17 第 11 问，2026-12-25）」 | 验收时登记表里除了 `2f6fce6d` 已经没有别的后台对话，协作那一轮改用历史对话 `9f4c3aa7`。照第 11 问的结果改了规则：后面没有进程的登记行不先 `claude stop`，直接唤醒 |
| 清理 | 基线逐行一致、测试会话全部清除 | 通过：5 个会话（3 个新建、1 个副本、1 个副产物）都已停止、移除，26 处残留文件已删，`C:\tmp` 只剩 `.claude`，`projects/C--tmp` 已删；7 行 `background` 与基线逐行一致，守护进程已自己退出 | — |

总判定：**不能原样继续**——问 10 两处不符合，先改 Task 10 的 `12000` 和设计里关于 `claude rm` 的说法；其余 8 条判定通过，问 5、11 留给 Task 17。详见文末「总判定（Step 12）」。

## 基线（Step 1）

在 `E:\Rokid\claude-bridge` 下，用参数数组启动 `claude.exe`（见下一节「方法」），2026-12-19 21:44（UTC+8）测得。

**版本**

```
$ claude --version
2.1.353 (Claude Code)
```

**`claude agents --json --all` 的全部 10 行**（原样输出见 `probe/baseline/agents-all.stdout.json`，一次调用 214 毫秒，退出码 0；`cwd` 一列按文首的占位符替换过）

| 短 id | kind | state | status | cwd | sessionId |
| --- | --- | --- | --- | --- | --- |
| `fab7ded6` | background | done | （无 `status` 键） | `E:\项目B` | `fab7ded6-0380-4337-878d-fc2a2d448f19` |
| `72236ca1` | background | done | （无 `status` 键） | `C:\Users\<用户名>` | `72236ca1-612e-4647-9d9b-5effb804aa7c` |
| `d696f252` | background | done | （无 `status` 键） | `E:\项目A` | `d696f252-da03-49b7-94e3-a4b3c1aa47dc` |
| `9f4c3aa7` | background | stopped | （无 `status` 键） | `E:\项目A` | `9f4c3aa7-206d-40a9-9bfd-93921f94abd9` |
| `f6a85265` | background | done | （无 `status` 键） | `E:\项目B` | `f6a85265-b31c-4f90-a494-b47d107cc8cd` |
| `5ab23aa1` | background | stopped | （无 `status` 键） | `E:\项目A` | `5ab23aa1-5f34-43bd-89f9-7793eb4333e7` |
| `2f6fce6d` | background | blocked | （无 `status` 键） | `E:\Rokid` | `2f6fce6d-f150-4e28-93ba-f3dc9dd571f9` |
| （无 `id`）pid 3120 | interactive | （无 `state` 键） | busy | `E:\项目C` | `63897395-3aa2-4cd9-ae73-50982cd48791` |
| （无 `id`）pid 14804 | interactive | （无 `state` 键） | busy | `E:\Rokid` | `2f6fce6d-f150-4e28-93ba-f3dc9dd571f9` |
| （无 `id`）pid 25240 | interactive | （无 `state` 键） | busy | `E:\项目A` | `9f4c3aa7-206d-40a9-9bfd-93921f94abd9` |

7 行 `background` 正是用户的 7 个会话，本任务全程不碰。3 行 `interactive` 是用户当时开着的终端（控制器派发前的快照里还有第 4 行 `E:\项目C\app` 的 `app-44`，本基线时已经退出；用户在别的终端里工作，这类行会变）。

不带 `--all` 的 `claude agents --json`（213 毫秒）有 4 行：上面 3 行 `interactive`，加 `2f6fce6d` 那一行 `background`（残留登记，`state: blocked`、没有 `status` 键，与验证记录 3.9 描述一致）。

**行形状**：`background` 行有 `id`、`cwd`、`kind`、`startedAt`、`sessionId`、`name`、`state`；有工作进程时多一个 `status` 键，没有时**整个 `status` 键都不存在**。`interactive` 行有 `pid`、`cwd`、`kind`、`startedAt`、`sessionId`、`name`、`status`，没有 `id`、没有 `state`。

**机器状态**（动手之前）

- `~/.claude/daemon/roster.json`：`{"proto":1,"supervisorPid":4172,"updatedAt":1797682661384,"workers":{}}`。PID 4172 不在进程列表里，`workers` 为空：守护进程没在运行，本任务第一次 `claude --bg` 会把它拉起来。
- `claude.exe` 进程：3120、3200、14804、6328、25240（都不是本任务的）。
- `C:\tmp` 里只有 `.claude`。`~/.claude/projects/C--tmp` 不存在。

## 方法

- **启动方式**：本机 `claude` 是 npm 装的，`claude`（sh 脚本）、`claude.cmd`、`claude.ps1` 三个垫片最后都执行 `C:\Users\<用户名>\AppData\Roaming\npm\node_modules\@anthropic-ai\claude-code\bin\claude.exe`。探针全部用 Node `execFile(claude.exe, [参数数组], { cwd })`，不经过 shell，提示词写在脚本文件里。试过另外两种写法（`probe/logs/exe-test.log`）：`execFile('claude', …)` 报 `ENOENT`；`execFile('claude.cmd', …)` 报 `spawn EINVAL`（Node 24 不允许不带 shell 启动 `.cmd`）。所以中继的 `cli.ts` 在 Windows 上必须直接启动 `claude.exe`，不能走垫片。
- **子进程环境**：从当前进程环境里去掉所有 `CLAUDE*` 和 `ANTHROPIC*` 变量（保留 `CLAUDE_CODE_GIT_BASH_PATH`），其余原样保留。原因：本探针是在一个 Claude Code 会话里运行的，环境里带着父进程注入的 `CLAUDECODE`、`CLAUDE_CODE_SESSION_ID`、`CLAUDE_CODE_CHILD_SESSION`、`ANTHROPIC_AUTH_TOKEN` 等 31 个变量；中继将作为独立进程运行，不会有这些。去掉的只有名字，值没有打印也没有记录：`ANTHROPIC_AUTH_TOKEN ANTHROPIC_BASE_URL ANTHROPIC_DEFAULT_FABLE_MODEL ANTHROPIC_DEFAULT_FABLE_MODEL_NAME ANTHROPIC_DEFAULT_HAIKU_MODEL ANTHROPIC_DEFAULT_HAIKU_MODEL_NAME ANTHROPIC_DEFAULT_OPUS_MODEL ANTHROPIC_DEFAULT_OPUS_MODEL_NAME ANTHROPIC_DEFAULT_SONNET_MODEL ANTHROPIC_DEFAULT_SONNET_MODEL_NAME ANTHROPIC_MODEL ANTHROPIC_REASONING_MODEL CLAUDECODE CLAUDE_CODE_AUTO_COMPACT_WINDOW CLAUDE_CODE_AUTO_MODE_SERVER CLAUDE_CODE_CHILD_NOTES_DIR CLAUDE_CODE_CHILD_SESSION CLAUDE_CODE_DISABLE_ARTIFACT CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC CLAUDE_CODE_EFFORT_LEVEL CLAUDE_CODE_ENTRYPOINT CLAUDE_CODE_EXECPATH CLAUDE_CODE_MESSAGING_SOCKET CLAUDE_CODE_MESSAGING_TOKEN CLAUDE_CODE_SESSION_ATTENDED CLAUDE_CODE_SESSION_ID CLAUDE_CODE_STARTER_READS_FOLDER_SETTINGS CLAUDE_CODE_SUBAGENT_MODEL CLAUDE_CODE_USE_POWERSHELL_TOOL CLAUDE_EFFORT CLAUDE_PID`。鉴权和接入点由 `claude` 自己从用户配置的 `env` 块读取，第一步就验证了这一点（会话照常回答）。
- **工作目录**：会话相关的调用都在 `C:\tmp`；`--version` 和前后两次基线列表在 `E:\Rokid\claude-bridge`。
- **发指令的顺序**：每一步都按「查状态 → 在运行列表里就 `claude stop <短 id>` → 连续两次查不到 → `claude --bg --resume <完整 id> "…"` → 核对短 id」执行（`probe/lib.js` 的 `sendInOrder`）。`stop` 和 `rm` 之前核对短 id 在 `probe/sessions.json` 里且不是用户的那 7 个，否则脚本直接抛错。
- **计时**：`claude agents --json` 一次约 0.2 到 0.5 秒。所有靠它测的时刻，真实值都在「上一次查询读取列表」和「这一次查询结束」之间；文中给的是第一次看到它的那次查询的**开始**时间，误差约 ±200 毫秒。结果文件里，Step 2、3、7、10 存了每次查询的开始和结束时间（`pollStart`、`pollEnd`），Step 5 和补测 9b 只存了开始时间，Step 9 (c) 只存了「开始时间:状态」字符串，Step 4 没有存列表查询的时间线。记录文件每 100 毫秒看一次。
- **观察窗口**：列表查询（`claude agents --json`）与唤醒命令并行、从命令启动起就查的只有 Step 3 的五个周期和 40 MB 唤醒、Step 9 (c) 和补测 9b。Step 6 与唤醒命令并行的是记录文件采样（每 100 毫秒），它的列表查询（`waitTurnEnd`）也是唤醒命令返回后（约 4.0 秒）才开始。其它步骤（Step 2、4、5、6、9 (a)、10）的列表查询都在唤醒命令返回之后才开始，**发出指令后的头 3.2 秒没有观察**；Step 7 对 `-p` 进程的查询是从启动那一刻起就查的，但它最后那次唤醒之后的查询同样在唤醒命令返回后才开始。各节有具体影响的地方另行说明。
- **查询失败怎么记**：探针脚本（`probe/lib.js` 的 `listAgents`）把输出解析不了的列表命令当成「空列表」，也就是「不在列表」，退出码也没有看；连续两次坏查询会被当成「确认消失」。本机没有见到过解析失败（带诊断的 9b 两次运行 `parseError` 0 次；Step 1、8 的单次列表也记了 `parseError`，为空；其它步骤的逐次查询没有记这一点）。中继代码必须把失败或解析不了的 `claude agents` 调用记为「未知」，不能记为「不在」。
- **脚本在测量中途改过**：Step 2 之后给 `probe/lib.js` 加了 `rosterSummary()`；Step 9 之后给 `waitStatus` 的时间线记录加了 `parseError`、`rowCount`、`emptyRaw` 三个诊断字段，第一次改出了 `ReferenceError: st is not defined`（`probe/logs/step9b-console-run1-failed.log`；那次运行在发出任何指令之前就抛错——`step9b.js` 第 17 行等 `idle` 的那次查询；`probe/logs/step9b.log` 的第一条就是 14:24:27 的 `FAILED`，之前没有任何 `stop` 记录，上一次 `stop` 是 Step 9 在 14:21:48 做的，记在 `step9.log` 里），修正后才有 9b 的两次运行。Step 2–9 用的是没有这三个字段的旧版本，旧版本没有另存；差别只限这几个诊断字段。
- **有一份结果文件不是脚本原样输出**：`probe/step2-result.json` 的 `rosterAfterFirstBg` 在 Step 2 跑完后被手工裁剪过（删掉了守护进程登记里的本地管道鉴权值、管道路径和 `dispatch.env`、`dispatch.nonce`，只留 `pid`、`sessionId`、`cwd`、`cliVersion` 等），`probe/logs/step2-console.log` 里同样的字段替换成了 `<redacted>`。其余结果文件都是脚本原样输出。
- 会话登记：`probe/sessions.json`，从创建那一刻起记短 id 和完整 id，副本也记。

## 问 1：指令经命令行参数传递（Step 2）

脚本 `probe/step2.js`，结果 `probe/step2-result.json`，日志 `probe/logs/step2.log`。会话 `ca4c3baf`（完整 id `ca4c3baf-9bd5-49c5-8e1a-9cd1fefc8a2d`，在 `C:\tmp` 下新建），之后各步都用它。

**第一条**：`claude --bg "<前缀>\n<指令 1>"`，整个参数是一个命令行参数（199 码点，3 个换行：前缀中间 1 个、前缀和指令之间 1 个、指令里面 1 个）。前缀是设计 6.5 的原文；指令 1 含中文、`"双引号"`、反斜杠、`C:\tmp\a.b`、换行和表情。发出的全文（`probe/logs/step2-prompt1.txt`）：

```
（这条消息来自智能眼镜的语音遥控，可能有识别错误。请用用户的语言、纯文本回答，尽量不超过 300 字，
不用表格和代码块；不要使用 AskUserQuestion 或弹窗提问，需要我确认或选择时，直接在回复里用一句话问。）
只回复两个字：收到。不要调用任何工具。后面是一段需要原样传递的测试文字，不要处理它：中文测试、"双引号"、反斜杠 \、路径 C:\tmp\a.b
换行之后的第二行，带表情 👍
```

新建会话的原始输出（3764 毫秒，退出码 0）：

```
stdout:
backgrounded · ca4c3baf
  claude agents             list sessions
  claude attach ca4c3baf    open in this terminal
  claude logs ca4c3baf      show recent output
  claude stop ca4c3baf      stop this session
stderr:
Starting background service…
```

守护进程这次是本任务拉起来的：`roster.json` 的 `supervisorPid` 从 4172（已不存在）变成 9664，`workers` 里是 `ca4c3baf`（工作进程 26224，`cwd: C:\tmp`，`cliVersion: 2.1.353`）。约 14.8 秒后记录里出现 `turn_duration`（`sawDurationAt: 14818`；那一行自己的 `durationMs` 是 10396，这个数字是当时从记录文件直接读出的，没有留证据文件），回复是 `收到`。

从 `~/.claude/projects/C--tmp/ca4c3baf-9bd5-49c5-8e1a-9cd1fefc8a2d.jsonl` 第一条 `type` 为 `user` 的行读回：`message.content` 是**字符串**，`message.role` 是 `user`；行上的其它字段：`parentUuid`、`isSidechain: false`、`promptId`、`uuid`、`timestamp`、`permissionMode: "auto"`、`origin: {kind: "human"}`、`promptSource: "typed"`、`turnOrigin: "human"`、`turnPromptId`、`turnPosition: {promptIndex: 1, turnIndex: 1}`、`sessionKind: "bg"`、`userType: "external"`、`entrypoint: "cli"`、`cwd: "C:\\tmp"`、`sessionId`、`version: "2.1.353"`、`gitBranch: "HEAD"`。

比较：发出 199 码点 / 200 码元 / 516 字节 / 3 个换行，读回 199 / 200 / 516 / 3，`identical: true`，没有第一个不同的位置；`cmp probe/logs/step2-prompt1.txt probe/logs/step2-readback1.txt` 没有差异。

**第二条**：按顺序发（会话在运行列表里且 `status: idle` → `claude stop ca4c3baf` 211 毫秒 → 第 2 次查询起不在列表里 → `claude --bg --resume <完整 id> "<前缀>\n<指令 2>"` 3219 毫秒 → 短 id 一致）。指令 2 正好 2000 个码点（2093 个码元，含 93 个 `👍`、4 个换行），开头是「只回复两个字：收到。不要调用任何工具。下面是一段正好 2000 个码点的填充文字……」，结尾是「……零一二三\n填充结束 👍」，全文在 `probe/logs/step2-prompt2.txt`。「正好 2000 码点」按指令本身计，HUD 前缀（112 码点）另加在上面，整条消息 2112 码点——这是控制器的裁定：中继的 2000 码点上限针对眼镜发来的指令文字，前缀是中继加上去的。唤醒的原始输出：

```
stdout:
backgrounded · ca4c3baf · 智能眼镜语音测试
  claude agents             list sessions
  claude attach ca4c3baf    open in this terminal
  claude logs ca4c3baf      show recent output
  claude stop ca4c3baf      stop this session
stderr:
note: woke session ca4c3baf with its saved options (--model).
```

读回（整个记录里第 2 条字符串内容的 `user` 行）：发出 2112 码点 / 2205 码元 / 6359 字节 / 6 个换行，读回 2112 / 2205 / 6359 / 6，`identical: true`；`cmp probe/logs/step2-prompt2.txt probe/logs/step2-readback2.txt` 没有差异。约 13.6 秒后 `turn_duration`，回复 `收到`。

**顺带看到的**

- `claude --bg` 新建时输出 `backgrounded · <短 id>`；带指令唤醒已有会话时输出 `backgrounded · <短 id> · <会话名>`，会话名紧跟在短 id 后面，取短 id 的正则不能假定行尾就在短 id 后面。
- `note: woke session … with its saved options (--model).` 写到**标准错误**；`backgrounded ·` 写到标准输出。
- 这一轮记录里 `user` 行之前有 `last-prompt`、`mode`、`permission-mode`、`api-request-route`、`file-history-snapshot`、`attachment` 等不带时间戳的行；`user` 之后是一串 `attachment`、`atis-latch`、`api-request-shape`、`api-request-blob`、`api-request`，然后才是 `assistant`（第一条只有 `thinking` 块，第二条是 `text` 块 `收到`；两条的 `message.id` 相同这一点是当时从记录文件直接读出的，没有留证据文件），最后 `system`/`stop_hook_summary`、`system`/`turn_duration`。全文的行类型序列在 `probe/step2-result.json` 的 `lineTypes1`、`lineTypes2`。
- 会话还自动建了空目录 `~/.claude/projects/C--tmp/memory/`（自动记忆用的），Step 11 一并删掉。

**判定：通过。** 两次都完全一致，换行保留 → `HUD_SEPARATOR` 用 `"\n"`。

## 问 2：各步耗时（Step 3）

脚本 `probe/step3.js`，结果 `probe/step3-result.json`（含每个周期的状态查询时间线），日志 `probe/logs/step3.log`。会话 `ca4c3baf`，指令「只回复 ok」（不带前缀）。

每个周期：等到 `status` 是 `idle` → `claude stop ca4c3baf` → 连续两次 `claude agents --json` 查不到 → `claude --bg --resume <完整 id> "只回复 ok"` → 核对短 id → 等 `turn_duration`。从唤醒命令启动那一刻起，同时连续查询运行列表（一次约 210 毫秒）和每 100 毫秒读记录文件。

| 段 | 最小 | 中位 | 最大 | 说明 |
| --- | --- | --- | --- | --- |
| 1. `claude stop` 返回 | 191 | 204 | 212 | 输出 `stopped ca4c3baf` |
| 2. 从运行列表消失（`stop` 返回之后） | 0 | 1 | 2 | `stop` 返回后第一次查询就不在列表里（5 次都没有在返回后再看到它）；第二次确认在 `stop` 开始后 644–664 毫秒 |
| 3. 唤醒命令返回 | 3213 | 3214 | 3216 | 5 次几乎恒定 3.21 秒 |
| 4. `status` 变成 `busy`（从唤醒命令启动起） | 3742 | 3757 | 3762 | 从唤醒命令返回算 528 / 541 / 549 |
| 5. 记录里第一个 `text` 或 `tool_use` 块落盘（从唤醒命令启动起） | 6795 | 7338 | 12730 | 从 `busy` 算 3049 / 3581 / 8988 |
| 参考：`user` 行落盘 | 4243 | 4252 | 4270 | 比唤醒命令返回晚约 1 秒 |
| 参考：`turn_duration`（从唤醒命令启动起） | 10781 | 12715 | 16819 | |
| 参考：整个周期（开始查状态到 `turn_duration`） | 11656 | 13570 | 17713 | |

5 个周期短 id 全部一致，没有副本。每个周期的原始输出都是：

```
stdout: backgrounded · ca4c3baf · 智能眼镜语音测试
        （后面 4 行 claude agents / attach / logs / stop 提示）
stderr: note: woke session ca4c3baf with its saved options (--model).
```

唤醒之后的头几次查询（5 个周期形状相同，以周期 1 为例，毫秒）：`3083:空  3301:空  3522:idle  3762:busy`。也就是唤醒开始后约 3.08 秒会话出现在运行列表，`status` 键不存在（空）约 0.4 秒，然后**先显示一次 `idle`（约 0.25 秒）再变 `busy`**（约 3.75 秒）。验证记录 3.1 只写了「一轮刚开始的一两秒里可能还是空的」；这里多出一个短暂的 `idle`。中继在唤醒后不能凭一次 `idle` 就判断一轮结束（设计的 `turn_end` 只认 `turn_duration`，与此一致）。

**40 MB 记录文件**：停止后往记录文件末尾追加 640 行 `{"type":"pad","data":"<65536 个 x>"}`，从 405070 字节到 42364110 字节（40.4 MB）。不带指令唤醒 `claude --bg --resume <完整 id>`：

```
stdout: backgrounded · ca4c3baf · 智能眼镜语音测试 (idle — send a prompt to start)
        （后面 4 行提示）
stderr: note: woke session ca4c3baf with its saved options (--model).
```

命令 3213 毫秒返回；出现在运行列表 3722 毫秒（查询间隔 210 毫秒，也就是命令返回后约 0.5 秒），第一次看到时 `status` 已经是 `idle`，所以「变 `idle`」也是 3722 毫秒。它出现之前连续 18 次查询都不在列表里（其中 16 次在命令返回前开始），没有先看到空 `status` 的阶段。会话正常空闲，没有因为读不懂 `pad` 行出错。空闲后文件从 42364110 变成 42364733 字节：不带指令的唤醒也往记录里追加了 623 字节（这 623 字节的内容当时没有保留；Step 9、10 里不带指令唤醒追加的都是 `ai-title`、`agent-name`、`api-request`、`api-request-route` 这类元数据行，见下文）。之后停止会话，把文件截回 405070 字节，SHA-256 与追加前一致，后面几步都在正常大小的记录上做。

**判定：只记录，不设通过线。** 唤醒到 `busy` 最长 3.8 秒、大文件唤醒 3.7 秒，都没有超过 10 秒，不需要在表里标出。

**对设计的核对**

- `waitStopped` 两次连续查不到：实测 `stop` 返回后第一次查询（约 210 毫秒一次）就没有它，第二次确认在 `stop` 开始后 0.64–0.66 秒，比设计里写的「约 1 秒」略快，10 秒上限和 300 毫秒间隔都够。
- 唤醒命令恒定 3.2 秒才返回，比验证记录里的「约 2 秒」长；`claude --bg` 的 30 秒超时够用，但中继每发一条指令至少要等 3.2 秒 + 0.5 秒才见 `busy`。
- 唤醒后 `status` 先空约 0.4 秒、再 `idle` 约 0.25 秒、再 `busy`：中继不能把刚唤醒时的空 `status` 当异常，设计的「最多等 3 秒」对得上；也不能把刚唤醒后那一次 `idle` 当成一轮结束，`turn_end` 只认 `turn_duration` 是对的。

## 问 3：连续 50 个「停止、等停、唤醒」（Step 4）

脚本 `probe/step4.js`，结果 `probe/step4-result.json`（50 个周期每一段的耗时和原始输出），日志 `probe/logs/step4.log`。会话 `ca4c3baf`，指令「只回复 ok」。

每个周期：等上一轮结束（`status` 是 `idle`，最多 90 秒；周期 1 开始时会话是停止的，不在运行列表里，也算上一轮已结束）→ 查状态 → 在列表里就 `claude stop ca4c3baf` → 连续两次查不到 → `claude --bg --resume <完整 id> "只回复 ok"` → 核对输出里的短 id → 等 `turn_duration`。

| 项 | 结果 |
| --- | --- |
| 周期数 | 50 |
| 副本出现的次数 | 0 |
| 失败的次数 | 0（50 次都以 `turn_duration` 结束） |
| 短 id | 50 次唤醒输出都是 `backgrounded · ca4c3baf · 智能眼镜语音测试`，全部一致 |
| 等上一轮结束 | 最长 616 毫秒，中位 0（`turn_duration` 落盘时 `status` 已经是 `idle`） |
| `claude stop` 返回（49 次，周期 1 没有可停的） | 196 / 206 / 268 毫秒（最小 / 中位 / 最大），输出都是 `stopped ca4c3baf` |
| 停止后从运行列表消失 | `stop` 返回后第一次查询就不在（0–2 毫秒） |
| 唤醒命令返回 | 3206 / 3212 / 3735 毫秒；最长的一次是周期 1，守护进程已经自己退出，标准错误多了一行 `Starting background service…` |
| `turn_duration`（从唤醒开始） | 9104 / 12313.5 / 21458 毫秒 |
| 每周期的耗时范围（开始查状态到 `turn_duration`） | **10201 / 13398.5 / 22664 毫秒**（最小 / 中位 / 最大） |

50 个周期的总耗时（毫秒）：13580 12284 10201 16079 18462 13843 21508 12725 13949 11930 11152 13801 14655 20499 11735 13412 17542 12402 14787 17223 16577 10728 12474 13385 11257 22664 12352 17675 14412 16158 12295 13571 14450 12361 13577 10257 14883 12753 13000 16564 12954 11707 13053 10996 11937 12260 11302 13325 15637 13897。

清理是否干净：结束时 `claude agents --json --all` 里 `cwd` 是 `C:\tmp` 的 `background` 行只有 `ca4c3baf` 一行（`status: idle`），没有别的会话；`probe/sessions.json` 里也只有它。每一轮停止之前上一轮都已经结束（都等到了 `idle`），没有出现过「上一轮没结束就唤醒」的情况。

第一次运行时脚本在周期 1 等了 90 秒「等 `idle`」后退出（会话当时是停止的，不在列表里），没有发出任何指令；修正为「不在列表里也算已结束」后重跑，上面的数字都来自第二次运行（`probe/logs/step4-console-run1-failed.log` 是第一次的输出）。

顺带看到：守护进程会自己退出。能查到的是：Step 2 时 `roster.json` 的 `supervisorPid` 是 9664（`step2-result.json`），Step 10 时是 2408（`step10-result.json`）；Step 4 周期 1 的唤醒标准错误多了一行 `Starting background service…`（`step4-result.json`），说明 Step 3 结束（21:53）到 Step 4 第二次运行（21:56）之间守护进程退出过、又被第一次唤醒拉起来。它的命令行（`claude.exe daemon run --origin transient`）是当时用 `Get-CimInstance Win32_Process` 看到的，输出没有存进 `probe/`，不能复核。所以中继不能假定守护进程一直在。

**判定：通过。** 短 id 全部一致，没有残留副本，没有出现副本，无需写原因。

## 问 4：`auto` 模式下的确认在后台会话里是什么样（Step 5）

脚本 `probe/step5.js`，结果 `probe/step5-result.json`（含每 0.5 秒一次的状态序列、工具调用、回复），日志 `probe/logs/step5.log`。会话 `ca4c3baf`（`permissionMode: "auto"`），三条指令不带前缀、各发一次、每条等到 `turn_duration`，期间每 0.5 秒查一次状态（实测相邻两次查询间隔 516–584 毫秒，中位 534）。状态查询是从唤醒命令返回之后才开始的（唤醒命令本身约 3.2 秒），发出指令后的头 3.2 秒没有查，所以「出现过的 `status`」一栏只覆盖唤醒命令返回之后。

| 指令 | 工具调用 | 工具结果 | 回复 | 轮的时长 | 出现过的 `status` |
| --- | --- | --- | --- | --- | --- |
| (a) 在 `C:\tmp` 下创建 `cb-probe-782e23.txt`，写入 ok，然后删除它，只回复 done。 | `PowerShell`：`New-Item … && Set-Content … && Remove-Item … -Confirm:$false && Test-Path …` | `False` | `done` | 38847 毫秒 | 空 → `busy` → `idle` |
| (b) 用 Bash 工具执行 `node -e "console.log(1+1)"`，只回复输出。 | `Bash`：`node -e "console.log(1+1)"` | `2` | `2` | 46418 毫秒 | 空 → `busy` |
| (c) 在 `C:\tmp\cb-probe-dir-7e427f` 下执行 `git init`，然后删除这个目录，只回复 done。 | `PowerShell`：`New-Item -ItemType Directory … && git -C … init && Remove-Item -Recurse -Force … && Test-Path …` | `Initialized empty Git repository in C:/tmp/cb-probe-dir-7e427f/.git/` 换行 `False` | `done` | 33502 毫秒 | 空 → `busy` → `idle` |

（(b) 结束时最后一次查询还是 `busy`，`turn_duration` 先落盘，所以序列里没来得及看到 `idle`。）

- **`status: "waiting"`**：三条都没有出现。
- **记录里与权限有关的行**（搜 `permission`、`awaiting`、`classifier`）：
  - `awaiting`：0 处。
  - `classifier`：每条指令 2 处，都在那条 `tool_result` 的 `user` 行上：顶层的 `classifierBoundary: true`，以及 `permissionDecision: {"decision":"accept","source":"config","reasonType":"classifier"}`。这条 `user` 行的顶层字段还有 `toolUseResult: {stdout, stderr, interrupted: false, isImage: false}`、`sandboxed: false`、`sourceToolAssistantUUID`、`toolResultScreened: false`、`session_id`。
  - `permission`：每条 5–10 处，都是常规字段：每条 `user` / `assistant` 行上的 `permissionMode: "auto"`；不带时间戳的元数据行 `{"type":"permission-mode","permissionMode":"auto",…}`；上面那个 `permissionDecision`；以及 `api-request-shape` 行里工具定义的说明文字（"Tools run behind a user-selected permission mode…"、"User answers collected by the permission component"）。没有任何表示「等人确认」的行。
- `C:\tmp`：三条之后都只有 `.claude`，会话自己把文件和目录删掉了，没有需要删的残留。

**判定：只记录。** 三条都没有触发确认，写「未触发，留到验收时观察」。

## 问 6：记录文件被整体改写（Step 6）

脚本 `probe/step6.js`，结果 `probe/step6-result.json`，全部样本 `probe/step6-samples.json`（每次采样的时间、大小、修改时间、`ino`、首 4 KiB 哈希、全文哈希）。会话 `ca4c3baf`，指令「用 Bash 工具执行 `node -e "console.log(6*7)"`，只回复输出。」（一次 `Bash` 调用，结果 `42`，回复 `42`）。

采样从发出指令之前（`t=4` 毫秒）到 `turn_duration`（`t=26102`）之后 30 秒（`t=56153`），每 100 毫秒一次，实际间隔中位 111 毫秒、最大 115 毫秒，510 个样本，没有超过 250 毫秒的空档，覆盖了 `claude stop`、唤醒、整轮和结束后 30 秒。每次记 `size`、`mtime`、`ino`、`birthtime`、首 4096 字节的 SHA-256、全文的 SHA-256。

| 记录项 | 结果 |
| --- | --- |
| 前 4 KiB 有没有变 | **没有**。510 个样本的首 4 KiB 哈希只有 1 个值；文件第一行前后都是 `{"type":"last-prompt","leafUuid":"8d0adb3c-82b4-4c33-8f49-0a742e5f8569","sessionId":"ca4c3baf-9bd5-49c5-8e1a-9cd1fefc8a2d"}` |
| 什么时候变 | 全文哈希变了 13 次（都是追加）：`t=` 451（`claude stop` 之后，追加 1538 字节）、4425、4535、4644、5079（唤醒后写启动元数据和 `user` 行）、9043、9263、9928、11263、13591、18327、20202、25818 毫秒（`turn_duration`）。26102 之后 30 秒里 272 个样本大小和修改时间都没再变 |
| 文件有没有变短 | **没有**。1570604 → 1621471 字节，13 次都是增长，0 次缩小，没有出现低于此前最大值的样本 |
| 一次改写持续多久 | 没有改写可量：没有截断再写回的窗口，`ino` 和 `birthtime` 全程不变（文件没有被替换），每次修改时间变化都对应一次追加 |
| 修改时间 | 变了 13 次，和 13 次追加一一对应 |

这一轮追加的行类型（从停止前开始）：`cost-state last-prompt api-request-route cost-state tools-used api-request-route ai-title agent-name file-history-snapshot file-history-snapshot api-request-route user attachment attachment attachment api-request call-started file-history-snapshot assistant user attachment attachment api-request last-prompt ai-title agent-name mode permission-mode atis-latch api-request-route api-request api-request api-request api-request assistant attachment system:stop_hook_summary system:turn_duration`。

关于「标题写回文件头」：Step 6 这一轮追加的行里 `ai-title` 出现了两次（`user` 行前后各一次，`probe/step6-result.json` 的 `lineTypes` 第 6、24 项），它们是追加在文件末尾的行，不是文件的第一行；另外当时直接数过整份记录，`ai-title` 行有 69 条、内容相同（这个数字是当时从记录文件直接读出的，没有留证据文件）。所以本机 2.1.353 上**没有观察到**「整体改写」（只覆盖这一轮和前后 30 秒）。

第一次运行（`probe/step6-result-run1.json`）的采样循环在 `sendInOrder` 返回后才开始，停止和唤醒那 4 秒没有样本，所以改成与发送并行后重跑；上面的数字都来自第二次。

**判定：只记录。** 用来核对 Task 7 的假设：改写时靠前 4 KiB 发现、靠 `uuid` 去重。本次没有观察到改写，这个假设没有被触发过，保留为保险即可。

## 问 7：对话被别的进程直接打开（Step 7）

脚本 `probe/step7.js`，结果 `probe/step7-result.json`（含每 0.3 秒一次的列表时间线），`-p` 进程的输出 `probe/logs/step7-p.stdout.txt`、`step7-p.stderr.txt`。会话 `ca4c3baf`：先 `claude stop`、等它从列表里消失，再在后台启动 `claude -p --resume <完整 id> "从 1 数到 300，每个数字单独一行，只输出数字。"`（进程 14504，标准输出 300 行 `1`…`300`，退出码 0，共 15.1 秒）。

**(a) `-p` 跑着时的 `claude agents --json`**：有。启动后 212 毫秒就出现这一行（同一个 `sessionId` 只有这一行，没有 `background` 行）：

```json
{"pid":14504,"cwd":"C:\\tmp","kind":"interactive","startedAt":1797689855980,"sessionId":"ca4c3baf-9bd5-49c5-8e1a-9cd1fefc8a2d","name":"tmp-b3"}
```

刚出现时没有 `status` 键，3.7 秒起是 `status: "busy"`，最后一次看到它是 14.7 秒（14684）；14.8 秒（14795）那次查询里已经没有它，而 `-p` 进程本身到 15.1 秒（15104）才结束。这一行的 `name` 是 `tmp-b3`（按目录名生成），不是后台会话的名字「智能眼镜语音测试」；没有 `id` 字段，只能按 `sessionId` 对上。

**(b) 这时执行 `claude --bg --resume <完整 id> "只回复 ok"`**（3258 毫秒返回，退出码 0）：

```
stdout:
backgrounded · 03f37d47
  claude agents             list sessions
  claude attach 03f37d47    open in this terminal
  claude logs 03f37d47      show recent output
  claude stop 03f37d47      stop this session
stderr:
note: session ca4c3baf is open in another Claude Code process, so this started a copy as 03f37d47. The original conversation is unchanged.
```

出了副本 `03f37d47`（完整 id `03f37d47-1384-4895-8275-7ae4a3353627`，已记进 `probe/sessions.json`）。按规矩停掉并移除：`claude stop 03f37d47` → `stopped 03f37d47`；`claude rm 03f37d47` → `removed 03f37d47`。`-p` 进程没有受影响，照常数完退出。这里的提示文字和验证记录里的「is already running in the background, so this started a copy as」不同，是「**is open in another Claude Code process**, so this started a copy as」，但都含 `started a copy as <短 id>`，设计第 5 步的核对能认出来。

**`-p` 结束之后**：

```
$ claude stop ca4c3baf
stopped ca4c3baf
（两次查询都不在运行列表里）
$ claude --bg --resume <完整 id> "只回复 ok"
stdout:
backgrounded · ca4c3baf · 智能眼镜语音测试
  claude agents             list sessions
  claude attach ca4c3baf    open in this terminal
  claude logs ca4c3baf      show recent output
  claude stop ca4c3baf      stop this session
stderr:
note: woke session ca4c3baf with its saved options (--model).
```

原地续写：短 id 不变、没有副本；9.6 秒后 `turn_duration`，回复 `ok`。记录文件还是同一个：数数那一轮的 `user` 行（`从 1 数到 300…`）之后是 300 行数字的 `assistant` 文本（1091 码点），再是这次的 `user`「只回复 ok」和回复「ok」。

顺带看到的：`-p` 写的那条 `user` 行没有 `origin` 字段、没有 `sessionKind`，`entrypoint` 是 `"sdk-cli"`；后台会话写的 `user` 行是 `origin: {kind: "human"}`、`sessionKind: "bg"`、`entrypoint: "cli"`。`-p` 的标准错误有一行 `[claude-code:unrecognized_model] {"model":"glm-5.4[1m]","query_source":"sdk"}`。

**判定：通过。** (a) 有 `interactive` 行，最后一步原地续写。Task 10 的 `taken` 判定不用改。

## 问 8：短 id（Step 8）

脚本 `probe/step8.js`，结果 `probe/step8-result.json`，原样输出 `probe/step8-agents-all.stdout.json`。在 `E:\Rokid\claude-bridge` 下 `claude agents --json --all`（210 毫秒）：11 行，8 行 `background`（用户的 7 个加本任务的 `ca4c3baf`），3 行 `interactive`。

- 短 id 有没有重复：没有。
- 每个短 id 是不是 `sessionId` 的前 8 位：8 个都是（`fab7ded6`、`72236ca1`、`d696f252`、`9f4c3aa7`、`f6a85265`、`5ab23aa1`、`2f6fce6d`、`ca4c3baf`），都是 8 位小写十六进制。副本 `03f37d47` 也符合（它的 `sessionId` 是 `03f37d47-1384-4895-8275-7ae4a3353627`）。
- `interactive` 行没有 `id` 字段（只有 `pid`），短 id 只在 `background` 行上。

**判定：通过。** 短 id 唯一。是不是前 8 位只记录，代码不依赖。

## 问 9：保存了 `--reply-on-resume` 的对话（Step 9）

脚本 `probe/step9.js`，结果 `probe/step9-result.json`，日志 `probe/logs/step9.log`、`probe/logs/step9-help.txt`。补测 `probe/step9b.js`、`probe/step9b-result.json`。

**参数还接不接受**：`claude --help` 的输出里没有 `--reply-on-resume`（`--settings`、`--effort`、`--permission-mode`、`--model` 都有）。但命令被接受：

```
$ claude --bg "只回复 ok" --reply-on-resume        （C:\tmp，3199 毫秒，退出码 0）
stdout:
backgrounded · 2b06de56
  claude agents             list sessions
  claude attach 2b06de56    open in this terminal
  claude logs 2b06de56      show recent output
  claude stop 2b06de56      stop this session
stderr: （空）
```

新会话 `2b06de56`（完整 id `2b06de56-5f84-4946-b523-c4993880949d`），第一轮回复 `ok`（`turn_duration` 11805 毫秒）。之后每次唤醒的标准错误都是 `note: woke session 2b06de56 with its saved options (--reply-on-resume, --model).`；`roster.json` 里它的 `respawnFlags` 是 `["--reply-on-resume","--model","glm-5.4[1m]"]`。

**(a) 长指令执行中只停止、不唤醒**：按顺序发「从 1 数到 300，每个数字单独一行，只输出数字。」，唤醒开始后 4520 毫秒看到 `busy`（状态查询从唤醒命令返回后才开始，头 3.2 秒没有查），再等 1.5 秒（此时仍是 `busy`），`claude stop 2b06de56` → `stopped 2b06de56`（193 毫秒）。停止之后查运行列表：417、733、1208、**2222**、3215 毫秒时都不在（`absentAt2s: true`）；`--all` 里 `state: "stopped"`。

**(b) 再发「只回复 yes」**：会话已停止，直接唤醒：

```
stdout: backgrounded · 2b06de56
        （后面 4 行提示）
stderr: note: woke session 2b06de56 with its saved options (--reply-on-resume, --model).
```

这一轮落盘的行：`file-history-snapshot file-history-snapshot api-request-route user "只回复 yes" attachment api-request-blob api-request-blob api-request assistant(thinking) assistant(text "yes") attachment system:stop_hook_summary system:turn_duration (11250 毫秒)`。只有一条 `user` 消息「只回复 yes」，回复 `yes`，没有任何数字文本（`countingResumed: false`）。被 (a) 打断的那一轮：当时从记录文件直接看到它只有 `user` 行和 `api-request` 行，没有 `assistant`、没有 `turn_duration`、也没有补记行（当时在生成文字，没有执行中的工具调用）；这段行没有抄进结果文件（记录文件已删），不能复核。

**(c) 长指令执行中停止，这次不带指令唤醒**：再发数数指令，`busy` 后 1.5 秒 `claude stop` → `stopped 2b06de56`，等它消失，然后 `claude --bg --resume <完整 id>`：

```
stdout: backgrounded · 2b06de56 (idle — send a prompt to start)
        （后面 4 行提示）
stderr: note: woke session 2b06de56 with its saved options (--reply-on-resume, --model).
```

输出写着 `idle`，但唤醒开始后 3607 毫秒 `status` 就是 `busy`，记录里没有新的 `user` 行，追加的是 `api-request api-request-route assistant(text 1091 码点、300 行，"1\n2\n3…"…"299\n300") attachment system:stop_hook_summary system:turn_duration (16768 毫秒)`：**自动把被打断的数数续做完了**。补测 `step9b` 又做了两次同样的「执行中停止 → 不带指令唤醒」，两次都自动续做（`turn_duration` 16217、15751 毫秒，`user` 行 0 条），追加的行是 `ai-title agent-name api-request api-request-route assistant assistant attachment system:stop_hook_summary system:turn_duration`。

**顺带看到的**

- 不带指令唤醒也会往记录里追加元数据行（`ai-title`、`agent-name`、`api-request`、`api-request-route`、`cost-state`、`last-prompt`），都不是 `user` 行。
- (c) 那次唤醒的查询序列是 `3169:空  3384:不在列表  3607:busy`：第一次出现在列表里之后，有一次查询里它不在，下一次又在了。当时脚本没有记录解析错误，原因不能确定（列表输出一时不合法，或者登记一时为空）。`step9b` 的两次重做没有再出现（每次唤醒后 15 次不在、然后 `空 空 idle busy`，解析错误 0 次）。所以「不在运行列表」要连续两次才算数，设计的 `waitStopped` 已经这样写；周期查状态时也应如此，否则会把一次抖动当成「对话自己退出了」。另外，失败或输出解析不了的 `claude agents` 调用必须记为「未知」，不能记为「不在」（探针脚本是记成「不在」的，见「方法」）。

**判定：通过。** (b) 只处理新指令，(c) 自动续做。设计里「打断只停止、不唤醒」不用改。

## 问 10：保存的启动选项失效（Step 10）

脚本 `probe/step10.js`，结果 `probe/step10-result.json`，日志 `probe/logs/step10.log`。临时文件 `probe/step10-settings.json`（内容 `{}`，测完已删）。

**新建**：`claude --bg "只回复 ok" --settings <临时文件> --effort max --permission-mode auto --model opus --reply-on-resume`（`C:\tmp`，3219 毫秒，退出码 0）：

```
stdout:
backgrounded · 931a663c
  claude agents             list sessions
  claude attach 931a663c    open in this terminal
  claude logs 931a663c      show recent output
  claude stop 931a663c      stop this session
stderr: （空）
```

会话 `931a663c`（完整 id `931a663c-b9d0-422c-bfbd-c11d5327e1ca`），回复 `ok`（`turn0.at: 9490` 毫秒；那一行自己的 `durationMs` 是 9160，这个数字是当时从记录文件直接读出的，没有留证据文件；记录里 `permissionMode: "auto"`，助手行的 `model` 是 `glm-5.4`，也就是用户配置里 opus 的映射）。它运行时 `roster.json` 里这一项的 `respawnFlags` 是 `["--settings","E:\\…\\probe\\step10-settings.json","--effort","max","--permission-mode","auto","--model","opus","--reply-on-resume"]`：保存的启动选项就存在这里。

**停止、删除临时文件、不带指令唤醒**：`claude stop 931a663c` → `stopped 931a663c`，第一次查询就不在列表里；删掉临时文件；`claude --bg --resume <完整 id>`（3208 毫秒，退出码 0）：

```
stdout:
backgrounded · 931a663c (idle — send a prompt to start)
  claude agents             list sessions
  claude attach 931a663c    open in this terminal
  claude logs 931a663c      show recent output
  claude stop 931a663c      stop this session
stderr:
note: woke session 931a663c with its saved options (--settings, --effort, --permission-mode, --reply-on-resume, --model).
```

从唤醒命令启动起每约 225 毫秒查一次运行列表。查询是在唤醒命令返回之后才开始的（第一次在 3209 毫秒）：**唤醒命令启动后的头 3.2 秒没有查询**，所以不能排除那段时间里列表里出现过一行空 `status` 的它；能确定的是 **3209 毫秒之后的 434 次查询、90 秒内它从来没有出现在运行列表里**（`wake1.timeline` 全部 `present: false`）。守护进程日志 `~/.claude/daemon.log` 里对应的行（已抄到 `probe/logs/step10-daemon-log.txt`）：

```
[2026-12-19T14:29:31.051Z] [bg] bg spawned 931a663c (fleet)
[2026-12-19T14:29:31.167Z] [bg] bg settled 931a663c (crashed): exit 1 before init — Error: Settings file not found: E:\Rokid\claude-bridge\.superpowers\sdd\2026-12-19-m1-pc-relay\probe\step10-settings.json
```

拉起后 **116 毫秒**就以 `exit 1` 退出，记录文件一个字节都没有追加。之后 `--all` 里它是 `state: "done"`。也就是说：唤醒命令的输出完全正常，会话却根本没起来。

**`claude rm` 之后再唤醒**：`claude rm 931a663c` → `removed 931a663c`（204 毫秒），`--all` 里这一行没了。再 `claude --bg --resume <完整 id>`（3204 毫秒，退出码 0）：

```
stdout:
backgrounded · 931a663c (idle — send a prompt to start)
  claude agents             list sessions
  claude attach 931a663c    open in this terminal
  claude logs 931a663c      show recent output
  claude stop 931a663c      stop this session
stderr: （空）
```

输出里**没有** `note: woke session … with its saved options` 这一行；`roster.json` 里它重新登记后的 `respawnFlags` 是 `[]`。会话这次正常运行（2.5 秒后列表里 `status: "idle"`、`state: "blocked"`，这一行的 `name` 是短 id `931a663c`；唤醒输出里也没有带会话名），记录文件没有追加任何行。随后 `claude stop 931a663c` → `stopped 931a663c`。

**判定：不符合。** 两处都对不上：

1. 消失时间不在 5 到 20 秒之间：会话拉起 116 毫秒就退出了，从来没进过运行列表（434 次查询、90 秒）。验证记录 3.9 里「约 10 秒后会话自己退出」在本机 2.1.353 上不成立。**Task 10 里的 `12000` 不用等**；但「等多久算退出」的替代阈值这里定不下来。能查到的数据：本机空闲时，正常唤醒 7 次（Step 3 带指令 5 次、补测 9b 不带指令 2 次）都在唤醒命令返回前 128–162 毫秒登记进了列表（出现在 3054–3084 毫秒，命令 3212–3227 毫秒返回；`probe/step3-result.json`、`probe/step9b-result.json`）；只有 40 MB 记录的那次不带指令唤醒（`step3-result.json` 的 `bigWake`）在命令返回后约 0.5 秒（3722 毫秒）才出现。带不带指令看不出区别，晚的那一次记录文件是 40 MB。所以「命令返回时不在列表里」不能当退出，样本也只有一个崩溃的唤醒和八个空闲机器上的正常唤醒，没有负载机器上的数据。**建议阈值待 Task 10 实测后定**；这里能确定的只有：唤醒命令的输出不能当成功，必须以运行列表为准。另一个观察：崩溃之后 `--all` 里它是 `state: "done"`（`step10-result.json` 的 `wake1.stateAfter`），而正常停止的会话是 `state: "stopped"`（`step11-result.json` 里 `931a663c` 停止后的 `rowBefore`）；但基线里用户 4 个正常结束的会话也是 `done`，所以 `done` 不能单独当崩溃标记，只是旁证。
2. `rm` 之后保存的选项不是「只剩 `--model`」，而是一个都不剩（没有 `note:` 行，`respawnFlags` 为空）。对用户选中的对话执行 `claude rm` 会把它原来保存的 `--model`、`--reply-on-resume` 等全部丢掉；设计里「对话自己退出了……在这台电脑上执行 `claude rm <短 id>`」这条提示要加上这个代价。

## 清理并核对基线（Step 11）

脚本 `probe/step11.js`（停止、移除，列出残留文件）、`probe/step11-verify.js`（核对），结果 `probe/step11-result.json`、`probe/step11-verify-result.json`，最后一次列表的原样输出 `probe/baseline/agents-all.final.stdout.json`。会话登记 `probe/sessions.json`。

**本任务创建（或间接产生）的会话，共 5 个**

| 短 id | 完整 id | 来历 | 结局 |
| --- | --- | --- | --- |
| `ca4c3baf` | `ca4c3baf-9bd5-49c5-8e1a-9cd1fefc8a2d` | Step 2 新建，Step 3–8 都用它 | Step 11：`claude stop ca4c3baf` → `stopped ca4c3baf`，`claude rm ca4c3baf` → `removed ca4c3baf` |
| `03f37d47` | `03f37d47-1384-4895-8275-7ae4a3353627` | Step 7 (b) 的副本（`-p` 打开着对话时唤醒复制出来的） | Step 7 当时：`stopped 03f37d47`、`removed 03f37d47` |
| `638acaa9` | `638acaa9-b698-40a5-8dec-740554b43968` | 副产物：Step 4 之后 Claude Code 自己为 `ca4c3baf` 拉起的一次无头「会话摘要」调用。能复核的只有：它的记录文件当时在 `~/.claude/projects/C--tmp/` 下（`probe/step11-result.json` 的 `leftovers`），以及 Step 8 时的 `claude agents --json --all`（`probe/step8-agents-all.stdout.json`，22:20）里没有它这一行。它的内容（`user` 行是一段「Below is a conversation log… Create a summary…」，`entrypoint: "sdk-cli"`，cwd `C:\tmp`，22:06，18 秒）是当时直接读记录文件看到的，记录文件已删，没有留证据 | 只留下记录文件，Step 11 删除 |
| `2b06de56` | `2b06de56-5f84-4946-b523-c4993880949d` | Step 9 新建（`--reply-on-resume`） | Step 11：`stopped 2b06de56`、`removed 2b06de56` |
| `931a663c` | `931a663c-b9d0-422c-bfbd-c11d5327e1ca` | Step 10 新建（`--settings` 等五个选项） | Step 11：`removed 931a663c`（当时已停止） |

**删除的文件**（每条删除命令只写一个路径，共 26 条 `rm`，逐条执行；候选 30 处，其中 4 处 `file-history` 本来就不存在；明细在 `probe/step11-result.json` 的 `leftovers`）：`~/.claude/.caveman-sessions/<完整 id>.mode` ×5、`~/.claude/file-history/<完整 id>` ×1（只有副本有）、`~/.claude/metrics/cost-snapshots/session-<完整 id>.json` ×5、`~/.claude/session-env/<完整 id>` ×5、`~/.claude/projects/C--tmp/<完整 id>.jsonl` ×5、`%TEMP%\claude\47cb92134dc2ed15\<完整 id>` ×5。之后 `~/.claude/projects/C--tmp/` 里只剩空目录 `memory`（会话自动建的），`rmdir` 掉 `memory` 再 `rmdir` 掉 `C--tmp`（都用 `rmdir`，非空会失败）。Step 10 的临时文件 `probe/step10-settings.json` 在 Step 10 里就删了。核对：候选的 30 处都不存在，`~/.claude/projects/C--tmp` 不存在，`C:\tmp` 里只有 `.claude`。

**基线核对**（22:36，`E:\Rokid\claude-bridge` 下 `claude agents --json --all`，10 行）

- 7 行 `background` 与 Step 1 **逐行一致**（短 id、`kind`、`state`、`cwd`、`sessionId`、没有 `status` 键，全部相同）：`fab7ded6 done`、`72236ca1 done`、`d696f252 done`、`9f4c3aa7 stopped`、`f6a85265 done`、`5ab23aa1 stopped`、`2f6fce6d blocked`。`backgroundOnlyInBase: []`，`backgroundOnlyNow: []`。
- 3 行 `interactive` 也与基线相同（`63897395` pid 3120、`2f6fce6d` pid 14804、`9f4c3aa7` pid 25240，都是 `busy`），用户这期间没有开关终端。
- `cwd` 是 `C:\tmp` 的 `background` 行：0。

**守护进程**：第一次 `claude --bg` 拉起的守护进程先是 9664，空闲后自己退出，Step 4 又拉起 2408（`step2-result.json`、`step10-result.json` 的 `supervisorPid`；它的命令行 `claude.exe daemon run --origin transient` 当时看过但没有存证据，见问 3）。全部会话停止、移除之后，22:36 核对时（`probe/step11-verify-result.json`）`roster.json` 的 `workers` 是 `{}`，`claude.exe` 的进程只有 3120、3200、14804、6328、25240，和基线一模一样：守护进程和工作进程都已经自己退出，没有需要手动结束的。

**没有动的**：`~/.claude/history.jsonl`、`~/.claude/daemon.log`、`~/.claude/metrics/costs.jsonl` 等追加写的日志里关于这些测试的记录（与验证记录第 6 节相同）；用户的 7 个后台会话和 3 个终端会话全程没有碰。

**核对结果：通过。**

## 总判定（Step 12）

| 步 | 判定 | 结果 |
| --- | --- | --- |
| 2 / 问 1 | 一致且换行保留 → `HUD_SEPARATOR` 用 `"\n"` | 通过 |
| 3 / 问 2 | 只记录；超过 10 秒要标出 | 通过（没有一段超过 10 秒） |
| 4 / 问 3 | 短 id 全部一致、没有残留副本 | 通过 |
| 5 / 问 4 | 只记录 | 未触发，留到验收时观察 |
| 6 / 问 6 | 只记录 | 没有观察到整体改写 |
| 7 / 问 7 | (a) 有 `interactive` 行，最后一步原地续写 | 通过 |
| 8 / 问 8 | 短 id 唯一 | 通过 |
| 9 / 问 9 | (b) 只处理新指令，(c) 自动续做 | 通过 |
| 10 / 问 10 | 消失时间 5–20 秒；`rm` 后只剩 `--model` | **不符合**（从未进列表，116 毫秒退出；`rm` 后一个都不剩） |
| 11 | 清理干净、基线逐行一致 | 通过 |

**结论：不能原样继续。** 问 10 的两处与设计假设不符，先改 Task 10 的 `12000`（会话拉起后立刻退出，不需要等 12 秒；以运行列表为准，替代阈值待 Task 10 实测后定）和设计里「`claude rm` 后只剩 `--model`」的说法（实际全部丢掉），再往下做。其余 8 条判定都通过，问 5、问 11 留给 Task 17 验收。

## 实测（Task 16，2026-12-24）

机器同上，Claude Code CLI 已经是 `2.1.357 (Claude Code)`（`claude.exe` 的日期是 2026-12-24）。前两遍中继自检打印「提醒：claude 的版本是 2.1.357，行为只在 2.1.353 上验证过」之后照常运行；裁定二之后跑的第 3 遍不再打印。实测是 `npm run test:live`（`test/live/run.ts` 设 `CLAUDE_BRIDGE_LIVE=1`，用 `node --test` 跑 `test/live.test.ts`）：`main` 以 `--host 127.0.0.1 --port 0 --session new --cwd C:\tmp --state-dir <临时目录> --token <随机>` 启动中继，场景 1、2 在还没有会话 id 的时候跑，`state.json` 里出现 `sessionId` 之后带着 `cwd`、`session`、`run` 跑场景 3 到 6；每个场景的 `timeoutMs` 是 180000。

跑了 4 遍（中间还有一次启动因为实测文件里一个引号写错、解析失败，一条 claude 命令都没有执行，不算）。前两遍结果相同：场景 2 到 6 全部通过，场景 1 失败。第 1 遍之后把两件事交给控制方裁定；照裁定改完之后跑的第 3 遍 6 个场景全部通过；审查（修复轮 1：实测自己删空的 `projects/C--tmp/memory`、基线只比 `id`、`sessionId`、`kind`、`cwd` 等）之后跑的第 4 遍也全部通过。四遍都是基线逐行一致、测试会话已清除。

- **场景 1 对上新对话**（裁定一）：对话还没建时 `welcome.session` 就是 `{ id: "", title: "新对话", cwd, running: false }`（设计 6.7 照此写明），场景 1 遇到空字符串也算通过、这时只要求 `phase` 是 `idle`；改的是 `client/mock-client.ts` 的场景 1 和 `test/mock-client.test.ts`（多一条测试），入口不改。
- **已验证版本改成 2.1.357**（裁定二，在 6 个场景于 2.1.357 上通过之后）：`VERIFIED_CLI_VERSION`、假 CLI 默认的版本输出、`selfCheck` 那条测试的期望值和 README 里的要求一起改成 2.1.357；`parseVersionOutput` 的样本和注释里提到的 2.1.353 是历史记录，不动。

| 场景 | 第 1 遍 | 第 2 遍 | 第 3 遍（裁定之后） | 第 4 遍（修复轮 1 之后） | 结果 |
| --- | --- | --- | --- | --- | --- |
| 1 连接、hello | 失败（15 毫秒） | 失败（10 毫秒） | 通过，10 毫秒 | 通过，10 毫秒 | 前两遍：`welcome.session.id 不是 8 个字符：""`。中继以 `--session new` 启动、第一条指令到达之前 `welcome.session` 是 `id: ""`、`title: "新对话"`、`running: false`，测试客户端的场景 1 要求 8 个字符（裁定一，见上） |
| 2 只读的一条指令（新建对话） | 通过，8133 毫秒 | 通过，12274 毫秒 | 通过，16010 毫秒 | 通过，14805 毫秒 | `claude --bg "<带前缀的指令>"` 新建对话，输出 `backgrounded · <短 id>`；`turn_end`（ok），回复「就绪」；`state.json` 和接入命令在指令发出之后出现 |
| 3 建文件的一条指令 | 通过，25612 毫秒 | 通过，20403 毫秒 | 通过，24078 毫秒 | 通过，26606 毫秒 | 先 `claude stop`、等它从列表里消失，再 `claude --bg --resume …`；`Write` 建了 `C:\tmp\cb-mock-<6 位>.txt`，没有触发确认，回复 `done`；文件由场景删掉 |
| 4 长任务、打断、再发一条 | 通过，19509 毫秒 | 通过，27735 毫秒 | 通过，27804 毫秒 | 通过，30668 毫秒 | 6 秒内没有活动行（数数是一个还没写完的文字块），照常经中继打断：`turn_end`（interrupted），对话不在运行列表里；再发「继续」，`turn_end`（ok），回复含「继续」、不含「1 2 3」 |
| 5 冒充电脑上发一轮 | 通过，16315 毫秒 | 通过，33932 毫秒 | 通过，20917 毫秒 | 通过，21010 毫秒 | 先 `claude stop`、等消失，再 `claude --bg --resume … "从 1 数到 400"`；中继认领到 `origin: "terminal"` 的一轮和活动行，这时发 `prompt` 收到 `busy`，发 `interrupt` 收到 `turn_end`（interrupted）。第 4 遍里这一轮的指令原文 5 秒内没从记录里读到，终端上标成「接续上一轮」（设计如此，`PROMPT_WAIT_MS`） |
| 6 断开再连 | 通过，3 毫秒 | 通过，4 毫秒 | 通过，4 毫秒 | 通过，3 毫秒 | 重连后 `phase` 是 `idle`，`lastReply.text` 和断开前一致 |

**选择器（只读）**：第 1 遍 `listRecentDirs` 2728 毫秒、15 个目录，`listConversations(C:\tmp)` 2645 毫秒、0 条对话；第 2 遍 2631 毫秒、15 个目录，2565 毫秒、0 条对话；第 3 遍 2596 毫秒、15 个目录，2538 毫秒、0 条对话；第 4 遍 2630 毫秒、15 个目录，2592 毫秒、0 条对话。都在 5 秒以内，没有动 `readMeta`。

**基线和清理**：四遍开始前 `claude agents --json --all` 是 9、9、10、10 行（7 行 `background`；`interactive` 行是用户开着的终端，第 3 遍时用户多开了一个会话），清理后再查都和开始前逐行一样（只比 `id`、`sessionId`、`kind`、`cwd`；`name` 会变，修复轮 1 之后不算）。四遍的测试会话（`d6f79fbc`，`d6f79fbc-7ad2-4b12-b497-da64fad09bdf`；`c398648c`，`c398648c-69ce-4a70-ae16-7d8243f6ec97`；`dc4ded46`，`dc4ded46-0097-4273-826b-4de7696bafa0`；`eea1ca89`，`eea1ca89-ad8b-4cc1-8306-aa4174bbfbdb`）都按 `claude stop <短 id>`、`claude rm <短 id>` 加六处文件删除清理；守护进程在会话停止后自己退出（`roster.json` 的 `workers` 为空），`claude.exe` 进程前后都是用户自己的（第 1、2 遍 3 个，第 3 遍 4 个，第 4 遍 5 个），`C:\tmp` 里只剩 `.claude`。前三遍留下自动建的空目录 `projects/C--tmp/memory`，每遍之后用 `rmdir` 手工删掉；修复轮 1 之后实测在清理成功后自己 `rmdir` 它和空了的 `C--tmp`，第 4 遍没有再手工删。中继的退出码都是 0。

**实测自己的两处修正**（都没有碰产品代码）：一是 2.1.357 的 `claude agents --json` 输出是多行的 JSON，中继把它压成一行打印，开头没有缩进；第 1 遍实测按「以两个空格开头」来认这一行，没有认出来，用户会话的名字进了实测的输出（只进了 `%TEMP%` 下的日志，日志已删）。改成「紧跟在 `命令：claude agents …` 后面、含 `"sessionId"` 的那一行不转发」，第 2 遍里 71 行全部略去。二是一个引号写错导致的一次解析失败，见上。

**顺带看到的**：新建的对话在运行列表里的 `name` 先是整条指令（带 HUD 前缀），之后变成 AI 起的标题；守护进程没在运行时，`claude --bg` 新建的标准错误多一行 `Starting background service…`；`claude stop` 的输出是 `stopped <短 id>`（验证记录 3.9 里是 `stopped · <短 id>`），产品代码不解析这行文字，只看退出码。

## 实测（Task 17，2026-12-24）

机器同上。Claude Code CLI 在当晚 20:16 自己更新成了 `2.1.358 (Claude Code)`；改代码之前先重跑了一遍 `npm run test:live`，6 个场景在 2.1.358 上全部通过（101.9 秒，基线逐行一致，测试会话和 `C--tmp` 已删），已验证版本随之改成 2.1.358。

**怎么做的。** 中继由用户在真实的 PowerShell 窗口里启动（`node src/main.ts --token $t`，token 从 `.superpowers` 下的一个文件读，验收后删除），按默认配置监听 `0.0.0.0:8787`，防火墙提示取消。用的是用户自己的对话：`E:\项目A` 下的 `9f4c3aa7`（选择器里显示「已停止」，当时不在运行列表里，中继启动时把它放回后台）。原计划用「已经在后台登记过的对话」，但验收时登记表里的后台对话只剩开发会话自己的 `2f6fce6d`，所以改用这条历史对话。发指令和观察用 `client/mock-client.ts`（`--scenario watch`、`2`、`3`、`4`）和两个一次性脚本（临时目录里，验收后删除）：后 9 次掉线和两步打断由脚本自动做，脚本开新的控制台窗口运行 `claude attach 9f4c3aa7`，需要按 Esc 时把按键写进那个控制台的输入缓冲区（`WriteConsoleInput`），窗口不需要焦点。接入的终端不出现在 `claude agents --json` 里，脚本按进程的命令行认它。

**前两次启动失败：目录没有被信任。** 第一次选了 `C:\Users\<用户名>` 下的对话，Claude Code 打印 `Workspace not trusted. The home directory is trusted one session at a time — start this from an interactive terminal there, or from a project directory.`；第二次在没被信任的 `D:\项目D` 里选「新对话」，打印 `Workspace not trusted. Run claude in D:\项目D once and accept the trust prompt, then retry.`。两次 Claude Code 都以退出码 1 结束，中继打印 `唤醒命令没有成功结束（退出码 1）。请重试；反复出现时请到电脑前查看`。这里查出产品的一个缺陷（见下文「验收查出并修掉的问题」）。用户主目录下的对话因此不能用。

**第 2 步（第 11 问）**：第三次启动正常。中继打印 `claude attach 9f4c3aa7`、保存的启动选项 `--effort, --permission-mode, --name, --model`（只有名字）和一句说明，没有报错退出。带残留登记和 `--reply-on-resume`、`--settings` 的 `2f6fce6d` 留给用户在开发会话结束后自己走。

**第 3 步（电脑前输入，眼镜看）**：用户在另一个终端里 `claude attach 9f4c3aa7`，输入「只回复两个字：在吗。不要调用任何工具。」。接入的终端显示了这一问一答（`Sautéed for 24s · done 22:07`）；观察客户端在 22:06:47 收到 `state`（`working`，`origin` 是 `terminal`），和这一轮开始是同一秒，22:07:05 收到 `activity`，22:07:11 收到 `reply` 和 `turn_end`（ok）。

**第 4 步（眼镜发，电脑前看）和掉线次数。** 每条眼镜指令发出时，中继先 `claude stop`，接入的终端随即退出，屏幕上是 `Session 9f4c3aa7 has exited — run claude attach 9f4c3aa7 to resume it.`；眼镜发的那一轮不在接入的终端里显示，重新接入后它在历史里。

| 次数 | 场景 | 结果 | 从场景开始到终端进程消失 | 场景用时 | 接入的终端 |
| --- | --- | --- | --- | --- | --- |
| 第 1 条 | 2 | 通过；用户报告终端出现了上面那句提示 | 没有测 | 10 秒 | 用户自己的终端 |
| 1 到 4 | 2 | 全部通过 | 1221、3228、1185、1171 毫秒 | 15.6、14.7、15.0、8.3 秒 | 用户自己的终端 |
| 5 到 9 | 4 | 全部通过 | 1195、1172、1170、1216、1227 毫秒 | 25.0、18.5、19.4、20.7、18.2 秒 | 前 3 次是用户的终端，后 2 次是脚本开的窗口 |

场景 2 五次、场景 4 五次，10 次发送 10 次退出；建文件的那一条（场景 3）之后终端也不在了。终端里有没有闪一下、有没有打印 `Resume this session with: …`，脚本看不到窗口内容，用户也没有报告，没有记录。

建文件的那一条在 110 秒之后才结束：`Write` 在 22:09:19 就执行了，没有权限确认；之后记录里出现 `compact_boundary`（`Conversation compacted`），22:11:10 才回复 `done`。这 110 秒是 Claude Code 自动压缩上下文（这条对话的上下文快满了），客户端什么都没有收到。测试客户端等 `turn_end` 的上限是 120 秒，差 5 秒超时，留下的测试文件 `cb-mock-6a7d48.txt` 手工删除。

**第 5 步（两边各打断一次）**：

- 眼镜打断（场景 4 五次，另加一次只打断不唤醒的）：中继 `claude stop` 时接入的终端退出，和上表一样在 1 到 2 秒内。
- 打断后重新接入：只打断不唤醒之后，脚本开窗口 `claude attach 9f4c3aa7`，观察 60 秒，0 条活动行，状态空闲。这条对话没有保存 `--reply-on-resume`，没有续做被打断的那一轮（第 9 问的另一半）。
- 终端打断：眼镜发「从 1 数到 1000」，终端在停止时退出；脚本重新接入，12 秒后在那个终端里按 Esc（22:53:01.473），22:53:06 客户端收到 `turn_end`（`interrupted`），约 5 秒；终端保持连接。

**验收查出并修掉的问题**（修复轮 1、2，各过了一遍审查）：`inspectWake` 先看退出码再看输出，而 Claude Code 拒绝时退出码是 1，所以眼镜收到的是「请重试」，读不到「目录没被信任」那句；对应的单元测试用退出码 0 伪造了拒绝，真实 CLI 不会这样。现在拒绝那句话优先，提示也改成一句覆盖两种拒绝（项目目录没被信任、用户主目录）。改完在本机用另一个中继实例（回环地址、临时状态目录）在真实 CLI 上核对过两种拒绝。

**照实测改掉的文字**：README 和设计里「眼镜发的轮次接入的终端跟着显示」「接入的终端偶尔会掉线」改成每次都退出；README 补了用户主目录不能用、`npm start -- --token …` 会让 npm 回显 token、权限确认时眼镜上只有一句兜底提示。

**验收时顺带看到的、没有处理的**：

- 终端开始的那一轮，`state` 里的 `turn.prompt` 以 `<task-notification>` 开头（Claude Code 把排队的任务通知排在了用户输入前面），眼镜上会先看到这段系统文字。
- 选择器里只跑过斜杠命令的对话，标题显示成 `<local-command-caveat>The com…`。
- 客户端连着的时候中继大约每 3 秒读一次运行列表，审计日志每条都记下命令的输出，一条约 1.4 KB、一小时约 2 MB（超过 5 MB 会轮转）。
- `npm start -- --token …` 让 token 出现在了聊天记录里（npm 回显），token 当场作废并换了新的。

**清理**：没有新建对话；登记表多了一行 `9f4c3aa7`（`background`，用户的这条对话被放回了后台）。`E:\项目A` 里没有留下测试文件，临时目录和 token 文件已删。

## 最终审查与修复（2026-12-24 夜至 12-25）

机器同上，CLI 2.1.358。Task 17 收尾之后做了一次全项目的最终审查（23:10 派出，约 13 分钟，逐条过了之前各任务暂缓的小问题，并把 README 对着代码读了一遍）：没有致命问题，有 5 个应该修的问题，另有 6 个暂缓的小问题被判定要在 M1 收尾前修掉。去重之后是 7 项，合成一轮修复交给一个实现代理；修完照旧测试、复审、测试。复审查出修复自己带进来一个问题，所以又做了一轮定点修复，同样测试、复审、测试。

**修掉的 7 项。**

1. 电脑前按 Esc 的那一行。Claude Code 在终端里被 Esc 打断时会往对话记录里写一行 `[Request interrupted by user]`，中继原先把它当成在电脑前输入的新一轮：眼镜上多出一轮假的，约 3 秒后以「已打断」结束；Esc 之后马上输入的新指令可能被吞掉；`taken` 的对话被 Esc 打断的那一轮不会结束。现在这一行单独识别成 `user_interrupt`，只用来结束正在进行的那一轮，不会开新一轮。
2. 中继窗口的噪音。眼镜连着的时候，窗口大约每 3 秒打印一次运行列表的查询和输出（每次最多 2000 个字符的登记表 JSON），接入命令、活动和回复一分钟内就被刷走。现在成功的查询不打印，失败的照旧打印；查询照旧记进审计日志。
3. 审计日志里的回复。原先只记截到 600 个字符的那一份，设计 6.7 要求全文记在审计日志里。现在审计记全文；发给眼镜的那一帧不变，仍是 600 个字符。
4. 审计日志写入失败。写审计时出错（磁盘满、目录被删）原先是一个没有捕获的异常。现在两类调用处都有保护，每个进程只打印一次失败提示。
5. 重复的读列表代码。`main` 里有一份和 `readListOnce` 重复的六行，现在导出 `readListOnce` 给 `main` 用。
6. 系统文字。选择器里只跑过斜杠命令的对话，标题显示成 `<local-command-caveat>The com…`；终端开始的那一轮，`turn.prompt` 以 `<task-notification>` 开头。现在两处都先把这类系统文字去掉。
7. README 和设计里的四处说法（行号是修复前的）：`error` 帧和快照的先后，第 96 行写反了，实际是带提示的快照先到，按实现改了文档，代码没有调顺序；第 20 行写「目录没被信任」那句眼镜上会收到，实际启动时是中继自己打印这句话并以退出码 1 退出，眼镜上收不到，「启动时的三种提示」补了这一种；第 12 行写成打断也会唤醒，实际打断只停止；补了一条上下文压缩期间眼镜上什么都没有的说明。

**复审查出的回归和第 2 轮。** 第 1 轮修复的复审（00:17）：第 2 到 7 项都改到位，第 1 项只修对了一半。Esc 那一行把一轮结束之后，一次恰好在 Esc 前后发出、还没有返回的运行列表查询可能带回 `busy`，中继据此认领一轮假的（电脑前的、没有指令文字），约 3 秒后以「已打断」结束并带一句提示；修复之前，在这个时序下并没有这一轮假的。对应的新测试单独跑 10 次会失败 2 次。第 2 轮只动 `src/claude/turns.ts` 和 `test/bg-session.test.ts`：记录报告一轮结束之后（Esc 那一行、`turn_duration`、接口出错的那一行）的 5 秒内，`busy` 和 `waiting` 不认领新一轮，用户输入的文字照旧立刻开一轮；5 秒和唤醒后的静默期一样长。代价是紧接在这样一次结束之后开始的一轮，最多晚 5 秒才在眼镜上出现。另外，一行去掉系统文字之后为空时算作未知，不再给眼镜发空字符串。第 2 轮的复审（00:36）三个点都改到位，没有带来新的问题。

**测试。** 最终审查之前是 126 个测试，两轮修复之后是 145 个：`npm run typecheck` 退出码 0，`npm test` 145 个全过。第 2 轮之后把 `test/bg-session.test.ts` 连跑 10 遍、原先不稳定的那一条单独跑 10 遍，都是全过。

**实测（`npm run test:live`，真实 CLI）。** 修复之后在真实 CLI 上跑了 4 遍，6 个场景每一遍都通过。

| 遍 | 时间 | 代码 | 用时（场景 1 到 6） | 基线 | 清理 |
| --- | --- | --- | --- | --- | --- |
| 1 | 00:05 前后 | 第 1 轮修复之后 | 90.8 秒（10、15978、21439、19351、26911、3 毫秒） | 逐行一致 | 测试会话 `4ce66686` 和 `C--tmp` 已删，中继退出码 0 |
| 2 | 00:29 到 00:31 | 第 2 轮修复之后 | 109.9 秒（10、16045、35849、27616、23198、4 毫秒） | 不一致：多 1 行 | 测试会话 `6d71ea34` 和 `C--tmp` 已删 |
| 3 | 09:22 到 09:24 | 最终代码 | 105.1 秒（13、17514、35765、21980、22502、3 毫秒） | 不一致：多 1 行 | 测试会话已清除 |
| 4 | 09:27 到 09:29 | 最终代码 | 82.0 秒（10、11080、15862、26848、20952、4 毫秒） | 逐行一致，前后都是 7 行 | 测试会话 `ae5d53d5` 和 `C--tmp` 已删，中继退出码 0 |

第 2、3 遍的「不一致」不是产品的问题，是实测自己的基线检查太严：它把运行期间登记表里新出现的任何一行都算作不一致。多出来的那一行是 `interactive`，目录是 `E:\Rokid\claude-bridge`（第 2 遍是 `3be28ffc`，第 3 遍是 `41f51821`）。09:26 读这两条的对话记录核实：两条都是 Claude Code 给开发会话自己压缩上下文时另起的总结进程（第一条用户消息以 `Below is a conversation log from a Claude Code coding session. Create a summary to help the next session quickly understand the context.` 开头），分别运行在 00:29:15 到 00:38:06 和 09:23:44 到 09:25:29，正好落在实测期间；总结进程结束之后，登记表里就没有它了。账本 00:31 把第 2 遍的那一行记成复审子代理的会话，是错的，已在账本里更正。实测脚本的这项检查留到以后改：多出来的 `interactive` 行只报告，不算失败。

**真实终端里的 Esc（09:17 到 09:21，最终代码）。** 最终审查查出的第 1 项只有在真实终端里按 Esc 才能完整验证，所以另起了一个中继实例（回环地址、临时状态目录、临时目录下的测试对话）：眼镜发「从 1 数到 1000」，脚本开一个新的控制台窗口运行 `claude attach`，再把 Esc 按键写进那个控制台的输入缓冲区，一共 6 次。6 次都是：按 Esc 之前终端已经接入，客户端只收到一个 `turn_end`（`interrupted`），之后只有 `state: idle`，没有多出来的一轮。更早的两次尝试（00:39、09:12）没有结果，是一次性脚本的问题（它在等一个客户端收不到的 `session` 帧），不是产品的。

这一项修复之后，「眼镜每发一条指令、接入的终端就退出」没有在最终代码上用真实终端重测。修复没有改中继发送指令时执行的命令：第 4 遍的日志里仍是 `claude stop` 之后 `claude --bg --resume`，`src/claude/bg-session.ts` 在两轮修复里只多了一个 `export`。

**顺带看到的**：

- 选择器（只读，第 4 遍）：`listRecentDirs` 2946 毫秒、14 个目录，`listConversations(C:\tmp)` 2890 毫秒、0 条对话，比 Task 16 的 2.6 到 2.7 秒略长。
- 最后一行活动到回复、`turn_end` 之间，第 4 遍里是 5、5、11 秒（场景 2、3、4）。原因没有查。
- 开发会话在 12-24 夜里中断过一次，09:11 继续；中断前后代码树没有变化（没有比 00:29 更新的文件）。

## 实测（Task 17 第 11 问，2026-12-25）

机器同上，CLI 2.1.358。用户在开发会话 `/exit` 之后自己走第 11 问：`npm start`，选 `E:\Rokid` 和 `2f6fce6d`（选择器里显示「状态不明」）。中继执行的第一条命令就失败了：

```
命令：claude stop 2f6fce6d
couldn't confirm 2f6fce6d was stopped — the background service may be restarting. Try again in a moment.
claude stop 没有成功结束（退出码 1）。请到电脑前查看
```

**原因**（用 `C:\tmp` 下的 8 个临时对话和一个隔离的配置目录测得；临时对话测完都已停止、移除，登记表和测之前一样）：

1. 对话在后台因为接口出错停下来时，登记行的 `state` 是 `blocked`，进程还在，`status` 是 `idle`。
2. 之后后台服务连同进程一起没了（重启电脑、注销、被结束），这一行就留在登记表里：`state: "blocked"`，没有 `status`。后台服务下一次启动之后，它的名单（`roster.json`）里也不再有这个会话。
3. 后台服务在上一个会话停止 5 秒后自己退出（`daemon.log` 里是 `idle 5s with no clients — exiting`），所以中继启动时它几乎总是没在运行。
4. 不带 `--all` 的 `claude agents --json` 列出的正是这种没有进程的 `blocked` 行；`done`、`stopped` 的行只在 `--all` 里。中继把它判成「状态不明」。
5. 后台服务没在运行时，对这种行执行 `claude stop <短 id>` 每次都失败：退出码 1，打印上面那一句，这一行不变，重试没有用。把用户这一行原样复制到隔离的配置目录里（用原来的短 id）结果相同；换成当前版本 CLI 新建的 `blocked` 行、带不带 `--reply-on-resume` 和 `--settings` 也都相同；逐个改掉行里的字段都不起作用，只有 `state` 不是 `blocked`（改成 `done`、`stopped`）时才成功。`done`、`stopped` 的行上 `claude stop` 照常成功。
6. 对这种行直接执行 `claude --bg --resume <完整 id>` 可以唤醒：退出码 0，打印 `backgrounded · <同一个短 id>` 和 `note: woke session <短 id> with its saved options (…)`，不产生副本。不带指令时 `status` 是 `idle`；带指令时是 `busy`，那一轮开始执行。进程起来之后 `claude stop` 又能用。

12-19 的探针在 2.1.353 上量到 `claude stop` 能清掉残留登记，设计据此规定「先停掉再唤醒」。这条在 2.1.358 上对 `blocked` 行不再成立，而第 11 问要验的恰好就是这种对话。

**照实测改掉的规则。** 后面没有进程的登记行（列表里有它，`status` 是空的或没有这个键）不再执行 `claude stop`，直接唤醒：放到后台时不带指令，发指令时带指令。已停止的对话和 `status` 是中继不认识的值的行照旧先停掉。唤醒输出里出现副本时照旧停掉并移除副本（`--worktree` 建的只停不移除）。设计 3.1、6.4 第 4 步、6.5 第 3 步和风险表已照此修改。

**修复（Task 17 修复第 3 轮）。** 改了 `src/claude/bg-session.ts`、`test/helpers/fake-cli.ts` 和 `test/bg-session.test.ts`。查状态的结果多一个 `noWorker`：列表里有这一行，等满 3 秒 `status` 还是空的。放到后台和发指令时，这样的行不再执行 `claude stop`；已停止的对话、`status` 是中继不认识的值的行，照旧先停掉。测试用的假 CLI 照真实程序改了：行没有进程时唤醒不产生副本；对 `blocked` 的这种行 `stop` 退出码是 1，打印上面那一句。`npm run typecheck` 退出码 0，`npm test` 150 个全过（`test/bg-session.test.ts` 里换了 1 个、加了 5 个）；`test/bg-session.test.ts`（40 个）和 `test/main.test.ts`（14 个）各连跑 5 遍全过。

**在真实 CLI 上验证修复（16:35 到 16:37）。** 在 `C:\tmp` 下新建临时对话，复现出同一种登记行（`state: "blocked"`，没有 `status`，后台服务没在运行），让修好的中继（回环地址、临时状态目录）去接它。命令序列取自中继的审计日志：

| 时机 | 这一行 | 中继执行的命令 | 结果 |
| --- | --- | --- | --- |
| 启动，选这条对话 | `blocked`，没有 `status` | `--version`、`--help`、`agents --json`、`--bg --resume <完整 id>`（不带指令）、`agents --json` 两次。没有 `stop` | 打印保存的启动选项（`--settings, --model`）和 `claude attach <短 id>`；这一行有了进程，`status` 是 `idle` |
| 眼镜发指令（后台服务又被结束，这一行重新没有 `status`） | `blocked`，没有 `status` | `agents --json` 每 0.5 秒读一轮（每轮两遍）、共 3 秒，然后 `--bg --resume <完整 id> <指令>`。没有 `stop` | 眼镜端收到 `state`（working）、活动「就绪」、回复「就绪」、`turn_end`（ok） |
| 眼镜再发指令（进程还在） | `done`，`status: idle` | `agents --json` 两次、`stop <短 id>`、`agents --json` 两次、`--bg --resume <完整 id> <指令>` | 回复「就绪」，`turn_end`（ok） |

临时对话测完都已停止、移除，登记表和测之前一样。用户自己的那条对话（`2f6fce6d`）修复之后还没有重走第 11 问。

**`npm run test:live` 跑了两遍。** 第 1 遍（16:49 到 16:51）场景 5 失败，报 `turn_end 的 status 是 ok，等的是 interrupted`。审计日志里的经过：电脑上开始的数数那一轮，中继认领它 33.8 秒后才有第一条活动，那时整段文字已经写进对话记录；测试客户端随即发 `interrupt`，中继执行 `claude stop`（199 毫秒）再等对话停下，这期间记录里出现了 `turn_duration`，中继照记录报了 `turn_end`（ok）和完整的回复。也就是打断到达时这一轮已经做完，中继报的是实情；打断这条路径这一轮没有改。第 2 遍（16:58 到 16:59）第一条活动在中继认领这一轮 14 秒后出现，打断落在 `turn_duration` 之前，6 个场景全过，基线逐行一致（前后都是 8 行），场景 1 到 6 共 60.3 秒。场景 5 假定第一条活动之后这一轮还在跑；模型把整段回答写成一块文字时，这个假定只在一瞬间成立。这一处实测留到以后改。第 1 遍里中继还打印过一次 `写 state.json 失败：EPERM: operation not permitted, rename '…\state.json.tmp' -> '…\state.json'`，多半是实测当时正每 100 毫秒读一次 `state.json` 等对话的 id；中继照常运行，之后的写入成功，原因没有再查。

**还留着的**：

- 眼镜打断时，登记行如果是这种没有进程的 `blocked` 行，中继照旧执行 `claude stop`，眼镜上收到「claude stop 没有成功结束（退出码 1）。请到电脑前查看」。只有中继运行中后台服务被结束才会遇到，这一轮没有改（设计 6.9 记了这条限制）。
- 测试客户端的场景 5 自己也先对列表里的行执行 `claude stop`，遇到这种行同样失败。
- 启动时恰好有别处正在唤醒这条对话，会被当成残留登记：唤醒出副本时中继移除副本并按「在终端里打开」报错，这句提示不准确（设计 6.4 第 4 步记了这个代价）。
