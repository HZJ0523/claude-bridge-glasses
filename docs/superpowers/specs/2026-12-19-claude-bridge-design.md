# claude-bridge 设计：用 Rokid Glasses 2 语音遥控电脑上的 Claude Code（共用后台会话）

- 日期：2026-12-19
- 版本：第五版。第一版草案在眼镜上逐条审批；第二版改为与电脑前同权限、同配置；第三版按「终端和眼镜轮流用」修订到一半时，重做的验证表明共用做得到；第四版按用户的选择定为「共用后台会话」；第五版并入同日晚间补充验证的结果（3.1 表里标着「补充验证」的行），改了启动、打断、跟读记录和选择器四处。
- 状态：用户已于 2026-12-19 批准。第四版过过一轮独立审阅（2026-12-19，审阅提出的问题都已写进本文）。第五版只改了补充验证直接涉及的几处，没有再做独立审阅。实施计划：`docs/superpowers/plans/2026-12-19-m1-pc-relay.md`（只覆盖 M1），写计划时对本文做了四处小澄清，都已在文中：线上一轮开始用 `state` 帧表示（6.7、6.10）；`ClaudeEvent` 多一条 `turn_prompt`（6.5）；`.gitignore` 多一项 `bridge.config.json`（6.2）；字符数按 Unicode 码点计（6.6）
- **2026-12-20 修订（探针之后）**：M1 探针（`docs/m1-spike.md`）跑完，第 10 问与本文原来的假设不符，另有三处需要加固。改了六处，用户 2026-12-20 批准：每次唤醒之后确认对话出现在运行列表里（最多 3 秒），取代原来的「保存了 `--settings` 时多看 12 秒」；`claude rm` 的提示写明代价；Windows 上直接启动 `claude.exe`；「不在运行列表」以连续两次查询为准；读运行列表失败先重试再算 `fatal`；中继自己唤醒后 5 秒内 `idle` 不算一轮结束。3.1 里标着「探针」的行都来自这份记录。
- **2026-12-20 修订（按真实记录核对）**：Task 6 的审查提出几处「只看 diff 核实不了」的记录格式，控制方用只读脚本核对了本机 `E:\Rokid` 目录下 42 份真实记录的结构（只看行类型、字段名和大小，没有读消息内容；3.1 里标着「核对」的行）。两处数字和写法与真实文件不符，按核对结果改了，都是实现细节，没有另外问用户：`welcome` 里的 `permissionMode` 改取记录末尾最后一条带 `permissionMode` 的行（`permission-mode` 元数据行也算），读末尾的范围从 256 KiB 放大到 1 MiB；`model` 取最后一条不是接口出错消息的助手行。同时发现实施计划漏了 6.9「快照的初始内容」，已补进计划（Task 6 的 `readLastReply`、Task 11 的 `initialLastReply`、Task 15 的接线）。
- **2026-12-20 修订（Task 10 实现时发现）**：两处，都是实现细节，没有另外问用户，已报告。其一，6.5 查状态那张表之后加了「一轮结束要等跟读确认」：查状态说一轮结束了，先等最多 2 秒让跟读把真正的结束报上来，否则大约每四轮有一轮正常结束被报成「已打断」。其二，用 `--worktree` 建的对话（保存的选项里有 `--worktree`）：6.4 失败表第三行和 6.5 查状态表最后一行的提示换成不含 `claude rm` 的句子，因为 `rm` 会删掉它的工作树；这样的对话意外复制或新建出来的会话也只停掉、不 `rm`。
- **2026-12-21 修订（Task 10 审查之后）**：四处，都是加固和实现细节，没有另外问用户，已报告。其一，6.5 第 5 步「出现别的短 id」：停掉并移除之前，先到运行列表里核对那个短 id 那一行的 `sessionId` 确实不是选中的对话，中继对选中的对话永不执行 `rm`。其二，中继自己发出指令的那条用户消息可能在唤醒确认之前就被跟读到：这段时间跟读到的用户文字不当成一轮的开始，仍然先发 `session` 再发 `turn_start`。其三，「一轮结束要等跟读确认」的宽限期间记录里出现新的用户消息时，旧的一轮按等确认的那个结果收掉，新的一轮照常开始；宽限的代价一句写准了（最多约 3.5 秒）。其四，中继启动时对话已经停在对话框上：也先按进行中处理，眼镜上显示「等待回答」。
- **2026-12-21 修订（Task 11 派发之前）**：两处，都是实现细节，没有另外问用户，已报告。6.9 补了「提示（`notice`）的去留」：提示在一轮结束时清掉再按结果设，眼镜的指令发出去之后也清掉，一轮开始不清（重启后认领到的那一轮还开着时，重启的提示要一直显示）。6.5「回答点选」写明：停在对话框上的那一轮不留「已打断」的提示。
- **2026-12-24 修订（Task 16 实测之后）**：两处，都是实现细节和数据，没有另外问用户，已报告。其一，6.7 `welcome` 里的 `session`：新对话的第一条指令到达之前对话还不存在，这时 `id` 是空字符串、`title` 是「新对话」、`running` 是 `false`（实测发现测试客户端的场景 1 在这里和入口对不上，定下来）。其二，自检的已验证版本从 2.1.353 改成 2.1.357：实测的 6 个场景在 2.1.357 上通过（`docs/m1-spike.md`），2026-12-19 的探针和按真实记录做的核实是在 2.1.353 上做的。
- **2026-12-24 修订（Task 17 验收之后）**：四处，都是实测结果和照它改掉的文字，没有另外问用户，已报告。其一，第 1 节第 4 条和第 11 节风险表里关于接入的终端的说法：验收实测（CLI 2.1.358）眼镜每发一条指令、每次打断，中继先停掉会话，接入的终端每次都退出（10 次发送 10 次退出，1 到 3 秒），不是「偶尔掉线」；接入的终端不会跟着显示眼镜发的那一轮，重新接入后那一轮在历史里。3.1 表里「四次里一次」是 2.1.353 上探针的记录，保留不动。其二，补三条实测：在接入的终端里按 Esc 打断眼镜发的轮次，眼镜端约 5 秒内收到 `turn_end`（`interrupted`），终端保持连接；没有保存 `--reply-on-resume` 的对话，眼镜打断后重新 `claude attach`，60 秒内没有续做被打断的那一轮；用户主目录下的对话不能用，Claude Code 对主目录只按单次会话信任。其三，6.4 失败表里目录没被信任那一行的提示改成一句话覆盖两种拒绝，并且这句提示优先于「命令没成功结束」（Claude Code 拒绝时退出码是 1；原来的顺序让眼镜收到「请重试」）。其四，验证版本是 2.1.358：Task 16 实测之后 CLI 又自己更新了一次，实测的 6 个场景在 2.1.358 上通过。第 11 问里 `2f6fce6d` 的那一遍留给用户在开发会话结束后自己走。
- **2026-12-25 修订（全项目最终审查之后）**：七处，都是实现细节和照代码改正的文字，没有另外问用户，已报告。其一，6.5：有人在终端里按 Esc 时，Claude Code 往记录里写一行 `[Request interrupted by user]`，跟读把它当成单独的一种块（`user_interrupt`）：它永远不开新一轮，有一轮开着就立刻按「被打断」收掉。此前它被当成电脑前输入的文字，会凭空多出一轮，还会吞掉紧接着输入的指令。其二，6.5：记录报告一轮结束之后的 5 秒内（`END_QUIET_MS`，和唤醒后的静默一样长），查到 `busy`、`waiting` 不认领新一轮，电脑前输入的文字照常开一轮；此前一次还在路上的状态查询带着旧状态回来，会认领出一轮空的。中继自己停掉对话之后不走这条静默（动作期间不发查询，动作期间返回的查询作废）。其三，6.7：审计日志记回复的全文（桥的 `reply` 事件多一个只给审计用的 `fullText`，发给眼镜的帧不变），此前只记了截到 600 字的那一份。其四，6.9：审计写入失败不再让中继崩溃，也不再跳过处理器的后半段，终端上只打印一次。其五，中继自己的终端不再打印成功的 `agents` 查询（仍然审计），失败的照旧打印。其六，选择器的标题和电脑前一轮的指令去掉开头的系统块（`<task-notification>`、`<local-command-caveat>`、`<command-name>` 等，`stripHarnessBlocks`）；去掉后什么都没剩下的，按「指令原文没读到」处理。其七，README：启动时的提示是三种（多的一种是目录没被信任，中继打印后退出，眼镜收不到）、带提示的快照先于错误帧到达、打断只停不唤醒、压缩上下文时眼镜端收不到任何东西。
- **2026-12-25 修订（仓库公开之前）**：按用户的选择，把文档里的本机用户名路径、电脑的局域网地址和其它项目的目录名换成占位符（`<用户名>`、`192.168.1.x`、`<电脑地址>`、`项目A`、`项目B`），没有别的改动。地址本来就要按实际的网络填。
- **2026-12-25 修订（第 11 问验收之后）**：一处规则，实测结果，已报告用户。用户自己走第 11 问时，中继在第一条命令就停住：2.1.358 上，对话因为接口出错停在 `blocked`、之后进程没了（重启电脑之后就是这样）的登记行，在后台服务没运行时 `claude stop` 每次都失败（`couldn't confirm … was stopped`，退出码 1）；2.1.353 上它能清掉这种行，设计原先据此规定「先停掉再唤醒」。改成：后面没有进程的登记行（选择器里的「状态不明」）不执行 `claude stop`，直接唤醒；实测直接唤醒短 id 和保存的启动选项都不变、不产生副本。已停止的对话和 `status` 是中继不认识的值的行照旧先停掉。6.4 第 4 步、6.5 第 3 步、3.1 和第 11 节的风险表照此修改。
- 工程位置：`E:\Rokid\claude-bridge\`（独立于 `docs/`、`notes/`、`_tools/`，不影响知识库工具）
- 相关知识库资料：`notes/18-forum-synthesis.md`（真机避坑）、`notes/_forum-qa/extra-06.md`（2026-12-19 新帖提炼）、`docs/aiui/latest/zh/`（AIUI 官方文档镜像）
- 验证记录：`docs/spike-background-sessions-2026-12-19.md`（CLI 2.1.353 实测；第 0 节列了对记录第一版的更正）
- 后备设计：`archive/2026-12-19-claude-bridge-design-sdk-take-turns.md`（Agent SDK 加终端和眼镜轮流使用）。本文这条路走不通时退回它。

## 1. 目的

用户戴着 Rokid Glasses 2，人不在电脑前时，用语音给电脑上的 Claude Code 下指令，在眼镜 HUD 上看它在做什么和最终回复，能随时打断。目标场景是在家或办公室里走动时继续手头的编码任务。

**核心要求（用户 2026-12-19 明确提出）**：通过眼镜控制的是一个「最大权限」的 Claude Code，就像在电脑前操作一样。这个 Claude Code 的权限模式、插件、hooks、MCP 服务器、CLAUDE.md 都与在电脑前使用时完全相同，中继不因为它来自眼镜而降权。与电脑前的区别只有三点：输入是语音转写的文字而不是键盘输入；输出显示在 480×352 的单绿屏上；需要用户点选的提问改为写在回复里、由用户用语音回答。

**使用方式（用户 2026-12-19 选定）**：同一个对话由终端和眼镜共用，这个对话是 Claude Code 的后台会话。

1. 在电脑上启动中继，选一个目录，选一条对话（或者选「新对话」）。中继把这条对话变成后台会话，并在屏幕上打印 `claude attach <短 id>`。
2. 在电脑前，执行这条命令。看到的就是平时的终端界面，历史都在，照常输入。离开电脑前不用退出，对话留在后台。
3. 在外面，用眼镜给同一个对话发指令、看进度、打断。打断之后对话停在停止状态，下一条指令再把它唤醒。
4. 两边都能发，内容写进同一份会话记录：终端里输入的轮次，眼镜上看得到；眼镜发的轮次写进同一份记录。眼镜每发一条指令，中继都要先停掉会话再唤醒；每次打断只停掉会话，不唤醒。两种情况下接入的终端都会退出（2026-12-24 验收实测），回到电脑前要重新执行第 2 步那条命令，眼镜发的轮次在历史里。

## 2. 目标、非目标、反目标

### 2.1 目标（v1 = M0–M4）

| 编号 | 目标 |
| --- | --- |
| G1 | 眼镜上说出指令，看到转写文字，确认后发给 Claude Code |
| G2 | 眼镜上看到 Claude 正在做什么（每步一行摘要、已运行多久）和本轮最终回复 |
| G3 | 这个 Claude Code 与电脑前的完全同权限、同配置：同样的权限模式，加载同样的插件、hooks、MCP 服务器和 CLAUDE.md，子任务不禁用 |
| G4 | 能在眼镜上打断正在执行的任务 |
| G5 | 断线、退出智能体、中继重启之后，对话还在，能接着用 |
| G6 | 输入防护：连接必须带 token；指令必须先看到转写再发送，误识别、误触不会直接变成指令 |
| G7 | 终端和眼镜共用同一个对话：两边都能发指令；一边的轮次另一边看得到；能接续终端里已有的对话；电脑前就是平时的终端界面 |

M5 追加目标：眼镜桌面常驻状态小组件（HUD Widget）。

### 2.2 非目标（v1 不做）

- 在眼镜上逐条审批工具调用（第一版草案的设计，用户要求不做）。
- 出门在外、跨网络使用；把中继暴露到公网。
- 语音朗读回复（TTS）。
- 多个用户、多台电脑、多个并行对话。
- 在眼镜上编辑文字、看代码差异、看图片。
- 在眼镜上选目录、切换对话。v1 这些在电脑上中继启动时做。
- 自动回收空闲的后台会话。
- 手机 App、CXR-L / CXR-M / 裸机路线。
- 流式逐字输出到眼镜（v1 只在每轮结束时发最终回复）。

### 2.3 反目标（即使功能跑通也算失败）

- 眼镜端发出的指令没有经过 token 鉴权就能到达 Claude Code。
- token、接入点密钥出现在日志、文档或聊天记录里。
- 中继修改用户的权限设置文件，或者给 `claude` 传任何放宽权限的参数。
- 中继对一个不是用户选中的对话执行了停止、移除或者续写。
- 一次误触或一次误识别未经确认就变成发给 Claude Code 的指令。

## 3. 已核实的事实与约束

### 3.1 电脑端（2026-12-19 实测与查文档）

| 事实 | 来源 |
| --- | --- |
| Windows 11 Pro 10.0.22621；Node v24.16.0；npm 12.2.3；git 2.56.1.windows.1 | 本机 |
| Node v24.16.0 能直接运行 `.ts`（本机实测 `ts-probe.ts` 输出正常）。限制：只支持可擦除语法（不能写 `enum`、参数属性）；`import` 必须带 `.ts` 后缀；类型导入必须写 `type`；不支持 `.tsx`；ESM 需 `"type": "module"`；运行时不做类型检查 | Node 24 文档 `Modules: TypeScript > Type stripping` |
| Claude Code CLI 2.1.353。子命令和参数 `--bg`、`attach`、`agents`、`stop`、`rm`、`logs`、`--resume`、`--append-system-prompt`、`--system-prompt-snapshot` 都在。`claude.exe` 位于 `C:\Users\<用户名>\AppData\Roaming\npm\node_modules\@anthropic-ai\claude-code\bin\claude.exe`。`PATH` 上只有 `claude`（sh 脚本）和 `claude.cmd` 两个垫片，没有 `claude.exe`；Node 不经 shell 启动 `claude` 报 `ENOENT`，启动 `claude.cmd` 报 `spawn EINVAL`，所以要直接启动上面这个 `claude.exe`（探针） | `claude --version`、`claude --help`；探针记录「方法」 |
| 后台会话可以被无界面程序驱动和打断，运行在 `auto` 模式并加载用户配置（从没有 `ANTHROPIC_*` 变量的干净环境启动） | 验证记录 3.1、3.2 |
| `claude attach <短 id>` 是完整的终端界面。在接入的终端里输入，写进同一个后台会话；外面发的指令和回复，接入的终端会跟着显示。限制：同一时间只能一个终端接入；停止后必须等它完全停止再唤醒，否则会复制出副本；接入的终端在外面的停止加唤醒之后偶尔会掉线（四次里一次） | 验证记录 3.3 |
| `claude agents --json` 列出的条目有三类：有进程在跑的后台会话；各终端里的交互会话（程序拉起的无头 `claude -p` 进程也是一行 `kind: "interactive"`）；以及没有进程、但登记状态不是「已结束」的残留条目（下一行）。加 `--all` 还列出已结束的后台会话。`status`：`busy` 是一轮正在执行，`idle` 是空闲，`waiting` 是停在对话框上等人点选；刚唤醒的一两秒里可能是空的。没有工作进程的行根本没有 `status` 这个键（`--all` 里已结束的会话也是这样）。`interactive` 行没有 `id`、没有 `state`，只有 `pid`。一次调用约 0.2 到 0.5 秒。这个命令不启动守护进程，守护进程没在运行时也能用；唤醒时会自动把它拉起来；守护进程空闲一段时间会自己退出。`state` 不能单独用来判断（刚唤醒的空闲会话和接口出错后的空闲都见过 `blocked`） | 验证记录 3.1、3.8；探针记录「基线」 |
| **补充验证**：对话在后台因为接口出错停在 `blocked`，之后进程没了（退出、崩溃、重启），它的登记条目还留在列表里，`status` 一直是空的。本机 `E:\Rokid` 下当前这条对话（`2f6fce6d`）就是这样，它 2026-12-11 用斜杠命令转到后台，接口连接断开后停住。`claude stop <短 id>` 能清掉它（输出 `stopped`，0.4 秒后离开列表），之后照常续写（2.1.353）。**2.1.358 上不再如此（2026-12-25 实测）**：后台服务没在运行时（它在上一个会话停止 5 秒后自己退出），`claude stop` 对这种没有进程的 `blocked` 行每次都失败，打印 `couldn't confirm <短 id> was stopped — the background service may be restarting. Try again in a moment.`、退出码 1，这一行不变；直接 `claude --bg --resume <完整 id>`（不带指令或带指令）可以唤醒它，短 id 和保存的启动选项都不变，不产生副本。`done`、`stopped` 的行 `claude stop` 照常成功。进程没了而登记状态还是「执行中」的，只在 `--all` 里，`state: "failed"`，不带选项唤醒可以原地救活 | 验证记录 3.9 |
| `claude stop` 约 0.2 秒返回，但对话要到约 1 秒后才从运行列表里消失。在那之前唤醒会复制出一个副本 | 验证记录 3.1 |
| 唤醒已有对话用的是它自己保存的启动选项，输出 `note: woke session <短 id> with its saved options (--model).`。带选项参数去唤醒会复制出一个副本：`note: background session 500cdf9a keeps its own saved options, so the flags you passed started a copy as 24ffa854. Without flags, the same command continues 500cdf9a itself.` 用 `claude --bg "指令"` 新建的对话只保存 `--model`；用斜杠命令转到后台的对话保存 `--reply-on-resume --settings <临时目录里的文件> --effort max --permission-mode auto --model opus`。本机 `E:\Rokid` 的 `2f6fce6d` 和 `E:\项目B` 的 `f6a85265` 是后一种 | 验证记录 3.9 |
| **补充验证**：保存了 `--reply-on-resume` 的对话，一轮被打断之后不带指令唤醒，会接着把被打断的那一轮做完（`status` 变 `busy`，记录里没有新的用户消息）。带着新指令唤醒只处理新指令，被打断的是文字输出还是执行中的工具调用都一样。没有这个选项的对话，不带指令唤醒后是空闲 | 验证记录 3.9 |
| **补充验证**：保存的 `--settings` 指向的文件不在了，唤醒命令照常打印成功，对话却起不来。补充验证时看到的是约 10 秒后从运行列表里消失；探针里守护进程日志是拉起后 116 毫秒 `exit 1 before init — Error: Settings file not found`，唤醒命令返回之后的 90 秒里它从没出现在运行列表里（命令返回之前的约 3.2 秒没有观察）。所以不能靠唤醒命令的输出判断成功，要查运行列表。`claude rm <短 id>` 输出 `removed <短 id>`，只移除登记条目，对话记录保留；之后唤醒会重新登记，但保存的选项**一个都不剩**（登记里的 `respawnFlags` 是空的，输出里也没有 `note: woke session` 行），对话按当前配置运行。帮助文字写明它会删除会话的工作树 | 验证记录 3.9；探针记录问 10；`claude --help` |
| **探针**：指令作为一个命令行参数传给 `claude --bg`（中文、`"双引号"`、反斜杠、`C:\tmp\a.b`、换行、表情，以及正好 2000 码点的一条），从记录里读回的 `message.content` 与发出的逐字符一致，换行全部保留。`--reply-on-resume` 不在帮助文字里，但被接受并保存 | 探针记录问 1、问 9 |
| **探针**：`claude stop` 约 0.2 秒返回；返回后第一次查运行列表（约 210 毫秒一次）对话就已经不在了，连续两次确认在 `stop` 开始后约 0.65 秒。唤醒命令恒定约 3.2 秒才返回。带指令唤醒之后，对话大约在命令返回的时候出现在运行列表里：`status` 先是空的约 0.4 秒，再是 `idle` 约 0.25 秒，才变 `busy`（命令返回后约 0.53 秒）；记录里的用户消息在命令返回后约 1 秒落盘，第一个内容块 3 到 9 秒。记录文件 40 MB 时不带指令唤醒没有明显变慢（3.7 秒出现在列表里） | 探针记录问 2 |
| **探针**：连续 50 次「停止、等它从列表里消失、带指令唤醒」，短 id 全部一致，没有副本，没有失败；每个周期 10 到 23 秒，几乎全是模型回答的时间 | 探针记录问 3 |
| **探针**：运行列表抖动过一次：对话唤醒后第一次出现在列表里，下一次查询里没有它，再下一次又有了。当时没有记录列表输出是否合法，原因没有查明（登记一时为空，或者输出一时读不出来，都有可能）；重做两次没有复现 | 探针记录问 9 |
| **探针**：`note: woke session <短 id> with its saved options (…)` 写到标准错误；`backgrounded · <短 id>` 写到标准输出，唤醒已有对话时短 id 后面还跟着会话名，不带指令唤醒时还跟着 `(idle — send a prompt to start)`。对话被别的进程直接打开时（终端，或者 `claude -p`）去唤醒，提示是 `note: session <短 id> is open in another Claude Code process, so this started a copy as <短 id>. The original conversation is unchanged.`；那个进程退出之后先 `claude stop` 再唤醒，原地续写 | 探针记录问 1、问 7 |
| **探针**：短 id 在 `--all` 的 8 行 `background` 里没有重复，每个都等于它 `sessionId` 的前 8 位（代码不依赖这一点）。`auto` 模式下，建文件再删、`node -e`、`git init` 再删目录三条指令都没有触发确认，`tool_result` 行带 `permissionDecision: {decision: "accept", source: "config", reasonType: "classifier"}`。一轮之内和结束后 30 秒（510 个样本，间隔约 111 毫秒）记录文件只追加、没有变短、前 4 KiB 没有变，`ai-title` 是追加在文件末尾的行：没有观察到整体改写。Claude Code 自己会为后台对话拉起一次无头的「会话摘要」调用，在同一个目录下留下另一份记录文件（见过一次，`entrypoint` 是 `sdk-cli`，从不出现在运行列表里） | 探针记录问 4、问 6、问 8 |
| **补充验证**：一轮因为接口出错结束时，会话记录里没有 `turn_duration`，只有一条 `assistant` 行：`isApiErrorMessage: true`、`stop_reason: "stop_sequence"`、文字是 `API Error: …`。此前它自动重试约 10 次、约 3 分钟。结束后的状态是 `status: "idle"`、`state: "blocked"`。记录里还有大量别的类型的行（`api-request`、`attachment`、`ai-title` 等） | 验证记录 3.9 |
| **补充验证**：用户消息行上 `origin.kind` 见到 `human`（人输入的和中继经命令行发出的都是）、`task-notification`（后台任务完成的通知）、`peer`（别的会话发来的消息）。近 30 天的 274 份对话记录里，绝大多数是程序拉起的无头调用和 hooks 产生的，一条 `human` 都没有（`E:\Rokid` 下 41 份里只有 2 份有）。很多对话的第一条用户消息上没有 `origin`，真正的对话后面才有 `human` | 验证记录 3.9 |
| **核对**：真实的记录文件里（`E:\Rokid` 下 42 份，150 MB 的那份也在内），`system` 行都带字符串 `uuid`；`ai-title` 行只有 `type`、`aiTitle`、`sessionId` 三个字段，没有 `uuid`；人工用过的对话里会反复追加不带时间戳的 `{"type":"permission-mode","permissionMode":…}` 行，最后一条离文件末尾不到 9 KB。带 `permissionMode` 的 `user` 行离文件末尾中位数约 340 KB（315 KB 到 951 KB），只读末尾 256 KiB 的话 42 份里只有 1 份读得到。单行可以很大：`user` 行到 334 KB、`attachment` 行到 299 KB、助手行到 109 KB。顶层文件里没有 `isSidechain` 为真的行（子任务的消息在别的文件里）；`user` 行的内容要么是字符串，要么是只含 `tool_result` 或只含 `text` 的数组。接口出错的助手行上 `model` 是 `<synthetic>` | 控制方核对（2026-12-20），M1 账本 |
| 终端里正开着的普通对话接不上，它在列表里是一行 `kind: "interactive"`，带着它自己的会话 id。有终端用 `attach` 接入后台会话时，列表里没有这样的行。普通对话退出之后，`claude --bg --resume <完整 id>` 把它变成后台会话，id 不变，之后可以 `claude attach` | 验证记录 3.3、3.4 |
| 工作目录必须已被 Claude Code 信任，否则 `claude --bg` 报 `Workspace not trusted…`。信任按目录精确匹配，子目录不继承 | 验证记录 3.1 |
| `attach`、`logs`、`stop`、`rm` 只认短 id 或会话名；`--resume` 必须用完整的小写 UUID，传短 id 或者不存在的 id 会新建一个会话或者副本而不报错 | 验证记录 3.1 |
| 会话记录文件 `~/.claude/projects/<目录编码>/<sessionId>.jsonl` 逐行写入用户消息、助手消息、`tool_use`、`tool_result`。每轮正常结束时有一条 `system` 行，`subtype` 是 `turn_duration`。被停止打断的那一轮没有这条标记 | 验证记录 3.1、3.2 |
| `--append-system-prompt` 存在，但系统提示在一个对话里只记录一次，续写时追加的文字不生效 | 验证记录 3.7；`claude --help` 的 `--system-prompt-snapshot` |
| `ws` 最新 8.23.4 | npm registry |
| 电脑当前网络：以太网 `192.168.1.x/24`（另有 WSL `172.21.112.1/20`、Hyper-V `172.22.32.1/20` 虚拟网卡） | `Get-NetIPAddress` |
| 代理 `HTTP_PROXY`、`HTTPS_PROXY` = `http://127.0.0.1:10808` 设在用户级环境变量，普通终端启动的进程会继承 | 环境变量 |
| **用户在电脑前的权限配置**：`~/.claude/settings.json` 里 `permissions.defaultMode` 为 `"auto"`，`skipDangerousModePermissionPrompt` 为 `true`；当前这个交互会话的 `permissionMode` 也是 `"auto"`。也就是说「像在电脑前操作」= `auto` 模式：Claude Code 自己执行绝大多数操作，分类器不放心的操作会问用户 | `settings.json`（只读了权限相关键）、本会话记录 |
| **模型与接入点配置在 `settings.json` 的 `env` 块里**：`ANTHROPIC_BASE_URL=https://open.bigmodel.cn/api/anthropic`、`ANTHROPIC_AUTH_TOKEN`（密钥）、`ANTHROPIC_MODEL=glm-5.4[1m]` 及一组 `ANTHROPIC_DEFAULT_*_MODEL`。这些变量不在操作系统用户级或机器级环境变量里，是 Claude Code 启动时从配置文件注入的 | `settings.json`（密钥未抄录） |
| 用户配置里还有 `hooks`、`enabledPlugins`（superpowers、caveman、多份 LSP、playwright、feature-dev 等）、`model`、`defaultShell`、`tui` 等 | 同上 |

**由以上得出的约束**：

1. 后台会话由 `claude` 自己启动。权限模式、插件、hooks、模型都按用户配置来，中继不给 `claude` 传任何改权限的参数。配置文件的 `env` 块也由 `claude` 自己应用（已验证）。
2. 中继启动 `claude` 时给它一个干净的环境，相当于从普通终端启动。如果中继是在一个 Claude Code 会话里被启动的（例如由 Claude 代为运行测试），它的环境里会带着那个会话的 `ANTHROPIC_*` 和会话专属变量，要先去掉。
3. 这些命令的输出文字、会话记录文件的格式、`claude agents --json` 的字段，都是 Claude Code 的内部实现，升级之后可能变。它们全部收在 `src/claude/` 一个目录里，别处不出现。
4. 中继只认完整的会话 id。每一条会改变状态的命令执行之后，都要核对它输出里的短 id 是不是预期的那个。
5. 中继唤醒对话时只执行 `claude --bg --resume <完整 id>` 或 `claude --bg --resume <完整 id> "指令"`，不传任何选项参数。权限模式、模型、插件都由用户配置和这条对话自己保存的选项决定。
6. 跟读会话记录时只认 6.5 表里列出的行类型和字段，其余的行一律跳过。
7. 每次唤醒之后以运行列表为准，确认对话真的起来了；唤醒命令的输出不能当成功的依据（探针）。「不在运行列表」以连续两次查询为准。
8. 唤醒命令的输出要同时看标准输出和标准错误。

### 3.2 眼镜端（AIUI 官方文档 + 论坛，官方文档 2026-12-19 同步核对 0 差异）

| 事实 | 来源 |
| --- | --- |
| 设备：Rokid Glasses 2，Android 14，固件 `1.31.012-20261211-180201`；有线直连 ADB 可用 | 本机记录 |
| AIUI 提供 `WebSocket`（`new WebSocket(url, protocols?)`、`wx.connectSocket`）；没有局域网发现、广播或点对点 API；访问已知地址，并在实际运行环境验证可达性 | `docs/aiui/latest/zh/3-api/network/websocket.md`、`0-guide/basic/network/lan.md` |
| `onNetworkStatus`：`transport` 为 `direct` 时用设备网络，为 `proxy` 时经代理连接；连接方式切换可能中断正在进行的 WebSocket，要监听关闭事件并重连；网络请求经蓝牙链路转发时连接类型可为 `'bluetooth'` | `1-framework/open-agent-format/page-events.md`、`3-api/navigator.md` |
| 页面级按键事件 `onKeyDown` / `onKeyUp`，读 `event.code`；`keyup` 的默认行为：`Backspace` 返回、`ArrowUp` / `ArrowDown` 滚动根视图、`Enter` 进入导航模式或激活当前目标；在 `onKeyUp` 里 `event.preventDefault()` 才能接管 | `page-events.md` |
| `onVoiceWakeup(event)` 在语音唤醒或触控唤醒时触发，`event.keyword` 可为 `'乐奇'`、`'Hi Rokid'` 或触控唤醒 `'clickAiAssist'` | `page-events.md` |
| `SpeechRecognition.start()` 必须由用户交互触发；安静环境常既不报错也不出结果；Web 预览宿主没有语音识别（`Host capability speech.getRecognitionCapabilities is not configured on Web host`） | 官方语音文档、`43/4018` |
| ADB 直装（`aix install`）不经手机 App 账号态，ASR 会报 token 缺失；正式路径是「构建与提审 → AIX 打包 → Rokid AI App 更新眼镜资源包」 | `notes/18` §1.5、`43/3796`、`23/3778` |
| 真机手势是复合键序列：轻拍发 `GlobalHook` 后宿主可能补发 `Enter`（时序有 1ms、470–600ms、500–660ms 三种说法）；滑动以 `GlobalHook` 开头，100–300ms 后连发双方向键，收尾常补发 `Enter` / `GlobalHook`；双击在宿主层直接退出会话、不可拦截 | `notes/18` §1.2 |
| 论坛各帖对 `GlobalHook`、`bindtap`、`view` 焦点的处理互相矛盾；已上架应用 `44/4028` 提审 15 次、前 6 次败在交互，靠 adb 抓真机按键序列才稳定 | `notes/_forum-qa/extra-06.md` 第 5 节 |
| 显示：可用视口 480×352，单绿 `#40ff5e`，纯黑即透明；真机忽略 `white-space: nowrap` 与 `text-overflow: ellipsis`；同页多个 `ink:for` 易黑屏；`setData` 有成本 | `notes/18` §1.1 |
| Widget：在 `app.json` 的 `widgets` 数组声明（`path`、`family` `"1x1"` / `"1x2"`、`placement` `"persistent"` 默认 / `"overlay"`、`displayName`、`description`）；生命周期只有 `onCreate` / `onAttach` / `onDetach` / `onDestroy`；没有路由 | `1-framework/open-agent-format/widget.md`、`3-api/framework/widget.md` |

### 3.3 网络约束

- 眼镜和电脑必须在同一局域网。电脑现在是 `192.168.1.x/24`，之前眼镜在 `192.168.5.x`，接眼镜前要先让眼镜连到当前这个网。
- 两端都是 DHCP，电脑换网或重新分配地址后眼镜就连不上，必须解决地址固定问题（见 7.1）。
- 眼镜的网络可能走设备 Wi-Fi（`direct`），也可能经手机蓝牙转发（`proxy`）；后者要求手机也在同一局域网。`ws://<局域网地址>` 在真机上能否连通必须实测。
- Windows 防火墙默认拦入站连接，要为端口加放行规则。

## 4. 备选方案与选择

### 4.1 中继怎么接 Claude Code

| 方案 | 做法 | 取舍 | 结论 |
| --- | --- | --- | --- |
| A. 后台会话（CLI） | 中继调用 `claude --bg`、`claude stop`、`claude --bg --resume`，跟读会话记录文件，用 `claude agents --json` 查状态 | 终端可以用 `claude attach` 共用同一个对话，而且是真正的终端界面。代价是靠 CLI 的内部行为，升级后可能变；眼镜每发一条指令，会话要停掉再唤醒 | **用户选定** |
| B. 官方 Agent SDK（进程内） | 中继在自己的 Node 进程里调 `query()`，流式输入做多轮 | 事件有类型，打断干净，不依赖内部格式。但会话由中继自己持有，终端接入不了，只能终端和眼镜轮流用 | 后备，见存档 |
| C. 无头 CLI 流式模式 | 中继拉起 `claude -p --input-format stream-json --output-format stream-json --verbose`，自己解析 | 同样不能和终端共用，还要手写协议解析 | 不选 |
| D. 官方 Remote Control | `claude remote-control` + Claude 手机 App 或浏览器 | 零开发，但客户端是手机或浏览器，不是眼镜；而且要求 claude.ai 订阅，不支持自定义接入点 | 不选 |
| E. 社区项目 `43/3394` | 眼镜 + Node 中继 + WebSocket + 本地 whisper | 非官方，用户规则排除 | 不选 |

### 4.2 远程会话的权限模式

| 方案 | 效果 | 结论 |
| --- | --- | --- |
| 跟随电脑前配置 | 后台会话由 `claude` 按用户配置启动，权限模式就是用户平时用的那个（本机为 `auto`），加载全部插件、hooks、MCP 服务器和 CLAUDE.md | **选定**（用户要求「像在电脑前操作一样」） |
| 降权 + 眼镜审批 | 换一个权限较低的会话，每个需要权限的调用在眼镜上批准 | 不选（用户明确不要） |
| 完全跳过权限 | 给 `claude` 传跳过权限检查的参数 | 不提供。那不是「和电脑前一样」 |

### 4.3 眼镜上的语音入口（M2 真机探针后定）

| 方案 | 做法 | 取舍 |
| --- | --- | --- |
| A. 页面内 `SpeechRecognition`（默认） | 轻触开始听，转写显示，确认后发送；多轮不需要唤醒词 | 要自己管超时、`onend`、权限（`RECORD_AUDIO`）；受镜腿输入仲裁影响 |
| B. 对话层路由 | 宿主做 ASR 和意图，经 `schema.data` → `onLoad(query)` 把原话传给页面 | 不用录音权限和按键仲裁；但每句都要带「乐奇」唤醒词，`lifetime: "cut"` 下不能采集媒体，中间多一层路由模型可能改写原话 |

### 4.4 网络通道

| 方案 | 适用 | 取舍 |
| --- | --- | --- |
| 局域网 `ws://` + token（v1） | 家里或办公室同一网段 | 明文，局域网内可被嗅探；地址要固定 |
| 隧道 + `wss://` + token（以后） | 出门在外 | 依赖外网，中继暴露面变大，需要更强的限流和鉴权；仅作 `ws://` 被固件拦截时的后备 |

### 4.5 电脑前怎么参与同一个对话

用户最初的想法是「接上终端里已经打开的某个对话，这样电脑上能发指令，眼镜上也能，两者同步」。

| 方案 | 效果 | 结论 |
| --- | --- | --- |
| 共用后台会话 | 终端和眼镜同时用同一个对话，两边都能发指令，内容同步。电脑前就是平时那个终端界面 | **用户选定** |
| 终端和眼镜轮流用 | 对话在终端和中继之间交接，中继用 Agent SDK | 不能同时用。用户曾在一条错误的验证结论下选过它，结论更正后改选共用 |
| 电脑端本地网页 | 眼镜和网页同时用中继里的同一个会话 | 电脑前用网页而不是终端界面，不选 |

## 5. 总体结构

```
电脑终端                         Rokid Glasses 2                 电脑（Windows，Node.js 24）
┌───────────────────────┐       ┌───────────────────┐          ┌──────────────────────────────────┐
│ claude attach <短 id> │       │ AIUI 页面（.ink）   │          │ claude-bridge 中继                │
│ 平时的终端界面         │       │  语音 → 转写 → 确认 │─────────▶│  ├─ WebSocket 服务（token 鉴权）   │
│ 看历史、输入           │       │  活动行 / 回复显示  │◀─────────│  ├─ 核心（bridge）：轮次、快照      │
└───────────┬───────────┘       │  打断              │  JSON 帧 │  └─ 后台会话封装（ClaudeSession）   │
            │ 接入               └───────────────────┘          │       ├─ claude.exe：--bg、stop、    │
            ▼                                                  │       │     --resume、agents --json      │
┌───────────────────────────────────────────────┐               │       └─ 会话记录文件（跟读）         │
│ Claude Code 后台会话（同一个对话）               │◀──────────────│                                   │
│ 会话记录 ~/.claude/projects/<目录编码>/<id>.jsonl │  发指令、打断、读记录 └──────────────────────────────────┘
└───────────────────────────────────────────────┘               测试客户端（mock-client.ts）────────▶
```

- **终端不连中继。** 终端和眼镜各自直接面对同一个后台会话：终端经 `claude attach`，眼镜经中继。两边同步靠的是「只有一份会话记录」。
- **中继是有状态的服务端**：它记住这个对话的状态（是否在执行一轮、这一轮是谁发起的、最近的回复），眼镜只是瘦客户端。眼镜断线、被双击退出、息屏都不影响电脑上的任务；重新连上后拿到完整快照。
- **只管一个对话**：v1 一台电脑、一个工作目录、一条对话。
- **这个 Claude Code 就是「电脑前的那个 Claude Code」**：同一个配置目录 `~/.claude`，同一套权限与插件。中继只做四件事：把眼镜的指令发进这个对话、把每一步活动和最终回复送出去、把电脑上输入的轮次也送出去、响应打断。
- **核心与传输解耦**：`bridge` 只依赖 `ClaudeSession` 接口和事件输出，测试时换成脚本化的假会话，不联网、不调模型。

## 6. 电脑端详细设计（M1 要建的部分）

### 6.1 语言、运行与依赖

- 全工程 TypeScript。Node 直接运行 `.ts`，不设编译步骤；只用可擦除语法。
- 类型检查单独跑 `tsc --noEmit`；测试用 Node 自带的 `node --test`。
- `package.json`：`"type": "module"`。
- 依赖：
  - 运行：`ws`
  - 开发：`typescript`、`@types/node`、`@types/ws`
- 不依赖 Agent SDK。
- 启动 `claude` 时不经过 shell。Windows 上 Node 启动不了 `claude` 和 `claude.cmd` 两个垫片（3.1），要直接启动 `claude.exe`。可执行文件按这个顺序找（`cli.ts` 的 `resolveClaudeExe`）：配置的 `claudePath` 本身（只在它带扩展名时才算：npm 的目录里有一个没有扩展名的 sh 垫片 `claude`，Node 启动不了它）→ `PATH` 上每个目录里的 `claude.exe` → `PATH` 上有 `claude.cmd` 的目录下的 `node_modules\@anthropic-ai\claude-code\bin\claude.exe`。`PATH` 的键名不分大小写。都没有时原样使用配置值，由自检报错，并提示用 `--claude-path` 指定 `claude.exe` 的完整路径。
- `tsconfig.json` 要点：`module` / `moduleResolution` 用 Node 的 Next 系设置、`allowImportingTsExtensions`、`verbatimModuleSyntax`、`erasableSyntaxOnly`、`noEmit`。

### 6.2 目录结构

```
claude-bridge/
├─ package.json
├─ tsconfig.json
├─ .gitignore                 # node_modules/、.claude-bridge/、glasses/**/config.js、bridge.config.json（里面有 token）
├─ README.md
├─ bridge.config.example.json
├─ docs/
│  ├─ superpowers/specs/2026-12-19-claude-bridge-design.md   # 本文
│  ├─ superpowers/specs/archive/…-sdk-take-turns.md          # 后备设计
│  ├─ spike-background-sessions-2026-12-19.md                # 验证记录
│  └─ m1-spike.md            # M1 第一步的探针记录
├─ src/
│  ├─ protocol.ts             # 消息类型、校验、常量
│  ├─ config.ts               # 配置读取与优先级
│  ├─ picker.ts               # 列出近 30 天的目录和人工用过的对话，交互选择
│  ├─ bridge.ts               # 核心：轮次、快照、事件分发
│  ├─ relay.ts                # WebSocket 服务、鉴权、客户端管理、帧路由
│  ├─ store.ts                # state.json 与 audit.jsonl
│  ├─ main.ts                 # 入口：自检、选择、启动
│  └─ claude/
│     ├─ session.ts           # ClaudeSession 接口与事件类型
│     ├─ cli.ts               # 启动 claude.exe：参数数组、干净环境、超时、输出核对
│     ├─ agents.ts            # claude agents --json（运行列表）和 --all（全部）的解析、waitStopped
│     ├─ transcript.ts        # 会话记录文件：定位、跟读、解析
│     ├─ bg-session.ts        # 后台会话实现
│     └─ fake-session.ts      # 测试用脚本化假会话
├─ test/
│  ├─ fake-cli/               # 冒充 claude.exe 的脚本，按脚本回答
│  ├─ protocol.test.ts
│  ├─ transcript.test.ts
│  ├─ cli.test.ts
│  ├─ bridge.test.ts          # 核心 + 假会话
│  ├─ relay.test.ts           # 真 WebSocket + 假会话
│  └─ live.test.ts            # 真 CLI + 真 Claude（显式开启才跑）
├─ client/
│  └─ mock-client.ts          # 模拟眼镜的脚本化客户端
└─ glasses/                   # M2 起才建：AIUI 工程
```

工程内 `git init`，不自动提交（用户要求时才提交）。

### 6.3 配置

优先级：命令行参数 > 环境变量 `CLAUDE_BRIDGE_*` > `bridge.config.json` > 默认值。

| 键 | 默认 | 说明 |
| --- | --- | --- |
| `host` | `0.0.0.0` | 监听地址。启动时列出所有非回环 IPv4，供用户给眼镜配置 |
| `port` | `8787` | 监听端口 |
| `token` | 无则每次启动随机生成并打印 | 客户端鉴权令牌；眼镜端要固定令牌时用 `npm run token` 生成一次写进配置 |
| `cwd` | 启动时选择 | 这个对话所在的工作目录。非交互启动时必填 |
| `session` | 启动时选择 | `new`（新对话）或者一条已有对话的完整会话 id。非交互启动时必填 |
| `claudePath` | `claude` | `claude` 可执行文件。Windows 上按 6.1 的顺序找到真正的 `claude.exe`；自动找不到时，在这里写 `claude.exe` 的完整路径 |
| `stateDir` | `<工程>/.claude-bridge` | `state.json`、`audit.jsonl` 所在目录 |

标准输入不是终端（例如由脚本启动），而且没有同时给出 `cwd` 和 `session` 时，打印用法并以退出码 2 退出。

### 6.4 启动：自检、选择、把对话放到后台

1. **自检。** 运行 `claude --version` 和 `claude --help`。找不到可执行文件（提示里写明用 `--claude-path` 指定 `claude.exe` 的完整路径），或者帮助文字里没有 `--bg`、`attach`、`agents`，就打印原因并退出。版本不是 2.1.357 时打印一句提醒（行为只在这个版本上验证过），不阻止运行。
2. **选目录。** 交互启动时列出近 30 天运行过 Claude Code 的目录，按最近活动时间排序，用户选一个。
3. **选对话。** 列出该目录近 30 天**人工用过**的对话，最多 10 条，按最近修改时间排序。「人工用过」指整份记录里至少有一条 `type: "user"` 行的 `origin.kind` 是 `"human"`（人在终端里输入的和中继发的都是这个标记）。hooks 和程序拉起的无头调用产生的会话没有这样的消息，不列：它们数量很多（本机 `E:\Rokid` 下近 30 天 41 份记录里只有 2 份是人工用过的），列出来会把真正的对话挤出前 10 条。不能只看第一条用户消息，很多对话第一条上没有 `origin`。每条显示最近活动时间、8 位短 id、标题和状态。状态按下面的顺序判断，命中即止：

   | 顺序 | 列表里看到的情况 | 显示 |
   | --- | --- | --- |
   | 1 | 有一行 `kind: "interactive"`，它的 `sessionId` 就是这条对话 | 在终端里打开 |
   | 2 | 有一行 `kind: "background"`，它的 `sessionId` 是这条对话，`status` 不为空 | 后台运行中 |
   | 3 | 有一行 `kind: "background"`，它的 `sessionId` 是这条对话，连查 3 秒 `status` 都是空的 | 状态不明 |
   | 4 | 不带 `--all` 的运行列表里没有它（`--all` 里能看到它，`state` 是 `stopped`、`done` 或 `failed`；或者 `--all` 里也没有） | 已停止 |

   这张表只用来显示，查一次就够。真正要据此行动的地方（下面第 4 步、6.5 的发指令）都按「连续两次查询都没有它」再确认。

   「状态不明」就是 3.1 说的残留登记：后面没有进程。它和「已停止」一样被唤醒，只是不先 `claude stop`（见下面第 4 步）。

   默认选中上次用的那条对话（`state.json` 里有记录时），没有就选最近的一条。最后一项是「新对话」。

   目录和对话的数据来自 `~/.claude/projects/*/*.jsonl`：只看顶层文件，用文件修改时间判断是否在 30 天内，`cwd` 从记录行里读（目录名对非 ASCII 路径是有损编码，不能用）。标题取记录里的 `aiTitle`，没有就取第一条用户消息的前 30 个字。判断「人工用过」要把记录从头读到位，找到第一条 `human` 的用户消息就可以停。选中的 `cwd` 原样交给 `claude`，不做路径规范化。
4. **把选中的对话放到后台。** 选中的是已有对话时：

   - 「在终端里打开」：提示「这条对话还开在终端里，不是用 attach 接入的。先在那里输入 /exit，再启动中继」，退出。
   - 「后台运行中」：什么都不做，直接用。电脑上如果正有一轮在跑，照常跑。
   - 「已停止」：在 `--all` 的列表里找得到它的行时，先执行 `claude stop <短 id>`（它照样输出 `stopped`），然后 `waitStopped`；再执行 `claude --bg --resume <完整 id>`（不带指令，不带选项）。
   - 「状态不明」（后面没有进程的残留登记），或者列表里那一行的 `status` 是空的：不执行 `claude stop`，直接 `claude --bg --resume <完整 id>`（不带指令，不带选项）。2.1.358 上对这种行 `claude stop` 每次都失败（3.1），直接唤醒实测短 id 和保存的启动选项都不变、不产生副本（M1 探针记录，2026-12-25）。唤醒输出里出现 `copy as` 时照旧停掉并移除副本（`--worktree` 建的只停不移除），再按「在终端里打开」报错。代价：这一条只读一次运行列表，中继启动时恰好有别处正在唤醒这条对话（`status` 只空 0.4 秒左右）也会被当成残留登记；唤醒出副本时中继停掉并移除副本、按「在终端里打开」报错退出，这句提示在这种情况下不准确（重启中继就好）。发指令那条路径等满 3 秒才判定，碰不到这个窗口。

   唤醒之后核对其输出和运行列表（唤醒命令返回后最多再查 3 秒），任一种失败就退出：

   | 现象 | 含义 | 处理 |
   | --- | --- | --- |
   | 输出里有 `copy as <短 id>` | 唤醒的那一刻这个对话还开在某个终端里，`claude` 复制了一份副本 | 停掉并移除那个副本，提示先在终端里 /exit，退出 |
   | 输出里有 `Workspace not trusted` | 这个目录没有被 Claude Code 信任，或者它是用户主目录 | 提示「Claude Code 不肯从这个目录启动后台会话：目录还没有被信任，或者它是用户主目录。主目录不能用于中继，换一个项目目录；其它目录先在里面运行一次 claude，完成信任确认，再启动中继」，退出。Claude Code 拒绝时退出码是 1：这一行优先于「命令没成功结束」那一行 |
   | 唤醒命令返回后 3 秒内，运行列表里一直没有 `sessionId` 相等的 `background` 行；或者出现过，但到这 3 秒结束 `status` 一直是空的 | 唤醒没有成功：命令的输出看起来是成功的，对话却没有起来（起来了又立刻退出）。最常见的原因是这条对话保存的启动选项用不了，例如 `--settings` 指向的临时文件已经被清掉（探针） | 保存的选项里有 `--settings`：提示「这条对话保存的后台启动选项失效了，它起不来。在这台电脑上执行 `claude rm <短 id>`，再重新启动中继：它会按当前配置重新登记，对话内容不受影响。注意：`rm` 之后这条对话保存的启动选项就全部丢掉了，它改为按当前配置运行。」退出。`rm` 还会删除会话的工作树，所以这条对话是用 `--worktree` 建的时不能这样处理，只提示用户到电脑前查看。保存的选项里没有 `--settings`：提示「唤醒命令报告成功，但对话没有出现在运行列表里」，打印 `claude` 的原始输出，退出 |
   | 读运行列表失败（命令失败、超时、输出不是合法 JSON），隔 300 毫秒重试一次仍然失败 | `claude` 的行为对不上（6.9） | 按 `fatal` 处理 |

   输出里有 `note: woke session <短 id> with its saved options (…)` 时，把括号里的选项名打印在中继自己的屏幕上，并加一句说明：这条对话在后台按它保存的选项运行，可能与当前的配置文件不同；要让它按当前配置运行，在这条对话停止时执行 `claude rm <短 id>`，再重启中继。`rm` 的代价：这条对话保存的启动选项会全部丢掉（探针），它改为按当前配置运行。只打印选项名，不打印选项的值（`--settings` 的值是文件路径，文件里有密钥）。

   放好之后，对话处于「在运行、空闲、这一轮还没发过指令」的状态，等第一条眼镜指令。

5. **打印。** 监听地址列表、端口、工作目录、选中的对话（短 id 和标题）、保存的启动选项（如果有，见上一条），然后是：

   ```
   在电脑前接着用，另开一个终端执行：
     claude attach <短 id>
   ```

   选「新对话」时打印「新对话在第一条指令到达时创建，创建之后会在这里打印接入命令」。最后打印令牌本身（仅在未配置时）。

### 6.5 Claude 会话封装

**接口**（`src/claude/session.ts`）：

```ts
export type ClaudeEvent =
  | { type: "session"; sessionId: string; shortId: string; resumed: boolean; savedOptions?: string[] }   // savedOptions：唤醒输出里列出的保存选项名，只有名字
  | { type: "turn_start"; origin: "glasses" | "terminal"; prompt: string }   // prompt 为空字符串表示还没读到指令原文
  | { type: "turn_prompt"; prompt: string }   // 给已经开始的那一轮补上指令原文
  | { type: "activity"; source: "main" | "subagent"; kind: "text" | "tool"; tool?: string; text: string }
  | { type: "waiting"; question: string }
  | { type: "turn_end"; status: "ok" | "interrupted" | "error"; reply?: string; error?: string }
  | { type: "fatal"; error: string };

export interface ClaudeSession {
  send(text: string): Promise<void>;   // 失败时 reject，错误对象带错误码
  interrupt(): Promise<void>;
  close(): Promise<void>;              // 中继不再跟读；后台会话本身不动
  readonly events: AsyncIterable<ClaudeEvent>;
}
```

**启动 `claude` 的方式**（`cli.ts`）：

- 用参数数组启动可执行文件，不经过 shell。工作目录是对话所在的目录。
- 环境用 `sanitizeChildEnv(process.env)`：去掉 `CLAUDECODE`、`CLAUDE_CODE_*`（保留机器级和用户级的 `CLAUDE_CODE_GIT_BASH_PATH`）和 `ANTHROPIC_*`，其余原样保留（代理 `HTTP_PROXY` / `HTTPS_PROXY` 是用户级环境变量）。
- Windows 上不弹出窗口。每条命令 30 秒超时。
- 捕获标准输出和标准错误的文字，交给调用方核对。

**查状态**（`agents.ts`）：运行 `claude agents --json`（不带 `--all`），解析成列表，按完整的 `sessionId` 找行，不靠「短 id 是前 8 位」这个假设。同一时间可能找到 `interactive` 行和 `background` 行两行（这条对话在终端里直接打开，同时还留着后台登记）：`interactive` 行优先。已停止的对话要取它的短 id 时，才用 `--all`。读运行列表失败（命令失败、超时、输出不是合法 JSON、字段和 3.1 记录的形状对不上）：隔 300 毫秒重试一次，仍然失败才按 `fatal` 处理；周期查状态时要连续 3 次失败才算。失败的那一次不算「不在列表里」。「不在运行列表里」本身也以连续两次查询都没有它为准（探针见过一次单次抖动）。

| 查到的结果 | 含义 |
| --- | --- |
| 有一行 `kind: "interactive"`，它的 `sessionId` 就是这个对话 | 被一个 Claude Code 进程直接打开着（终端，或者程序拉起的无头调用），不是用 `attach` 接入的 |
| 连续两次查询列表里都没有这个对话 | 已停止 |
| 列表里有它，`status` 是 `busy` | 一轮正在执行 |
| 列表里有它，`status` 是 `idle` | 空闲。`state` 是 `blocked` 时表示上一轮因为接口出错没有完成，照样按空闲处理 |
| 列表里有它，`status` 是 `waiting` | 停在对话框上等人点选 |
| 列表里有它，`status` 是空的 | 状态还没定（刚唤醒，或者一轮刚开始）。再查，最多等 3 秒。3 秒后还是空的，就是没有进程的残留登记（3.1），按「已停止」处理 |

**等待完全停止**（`waitStopped`）：不带 `--all` 查询，每 300 毫秒一次，直到连续两次列表里没有这个对话。实测从执行 `claude stop` 到它消失约 1 秒（2.1.353 上清掉残留登记更快；2.1.358 上不再对没有进程的残留登记执行 `claude stop`，见 6.4 第 4 步）。最多等 10 秒，超时算失败。不能用「`status` 为空」来判断：刚唤醒的对话、刚开始的一轮、残留登记，`status` 都是空的。读列表失败的那一次不算「不在」。

**发指令**（`send`）。中继里同一时间只做一件会改变状态的事（发指令、打断、放到后台排成一队）：

1. 查状态。有一行 `kind: "interactive"`，它的 `sessionId` 就是这个对话：回错误 `session_unavailable`，提示写成「这个对话正开在终端里。请在那里输入 /exit，再从眼镜重发。」
2. `status` 是 `busy`：回错误 `busy`。不去打断电脑上正在跑的那一轮。
3. 这个对话还在运行列表里、后面有进程（`idle`、`waiting`，或者 `status` 是中继不认识的值）：`claude stop <短 id>`，然后 `waitStopped`。失败回错误 `session_unavailable`。它不在运行列表里（已停止；连续两次查询都没有它才算）时跳过这一步；`status` 连续 3 秒是空的（后面没有进程的残留登记）时也跳过这一步，直接带指令唤醒：2.1.358 上对这种行 `claude stop` 每次都失败，直接唤醒实测不产生副本（6.4 第 4 步）。
4. `claude --bg --resume <完整 id> "<HUD 前缀><指令>"`。不带任何选项参数。
5. 核对输出和运行列表：
   - 出现 `backgrounded · <短 id>`（在标准输出里；短 id 后面可能还跟着会话名和 `(idle — send a prompt to start)`），短 id 等于预期的：输出没有问题，接着查运行列表。
   - 唤醒命令返回后最多再查 3 秒，运行列表里要出现 `sessionId` 相等的 `background` 行（不带 `--all`）。出现了、`status` 不为空：成功。出现了但 `status` 是空的：继续等到这 3 秒结束。到窗口结束一直没有出现，或者 `status` 一直是空的：对话没有起来（探针：命令的输出是成功的，对话却拉起后立刻退出），回错误 `session_unavailable`。保存的选项里有 `--settings` 时，提示文字同 6.4 那张表的第 3 行（含 `claude rm <短 id>` 和它的代价）；没有时写「唤醒命令报告成功，但对话没有出现在运行列表里。请重试」。这一轮不算开始。
   - 出现 `copy as <短 id>`：`claude stop` 加 `claude rm` 那个副本，等它移除，回到第 3 步重来一次。再失败回错误 `session_unavailable`。
   - 出现别的短 id：说明 `claude` 新建了一个会话。停掉并移除之前先读一次运行列表，找这个短 id 那一行：它的 `sessionId` 不是选中的对话，才是新建的会话，停掉并移除，回错误 `session_unavailable`；`sessionId` 就是选中的对话，说明这条对话重新登记之后换了短 id，记住新的短 id，按正常唤醒继续；列表里找不到这一行，只停掉、不 `rm`，也按正常唤醒继续（接下来由运行列表的确认窗口决定）。中继对选中的对话永不执行 `rm`（6.6）。
6. 成功后发出 `turn_start`（`origin: "glasses"`）。
7. 唤醒命令执行之前到 `turn_start` 发出之间，跟读可能先读到中继自己那条用户消息：它不当成一轮的开始（第 6 步仍然在 `session` 之后），这一轮以第 6 步为准。发指令失败时这条消息也不留下一轮。

新对话的第一条指令：`claude --bg "<HUD 前缀><指令>"`（工作目录是选中的目录）。从输出里取短 id，再到 `claude agents --json` 的运行列表里按这个短 id 找到 `sessionId`，记下来。之后都按已有对话处理。

**打断**（`interrupt`）：只有 `claude stop <短 id>` 和 `waitStopped`，**不唤醒**。原因是有的对话保存了 `--reply-on-resume`（用斜杠命令转到后台的对话就是这样，本机 `E:\Rokid` 下当前这条就是），打断之后不带指令唤醒，它会接着把被打断的那一轮做完。打断之后对话停在停止状态：眼镜上的下一条指令把它唤醒，只处理新指令（文字输出和执行中的工具调用两种情况都验证过）。代价是接入的终端在停止时会退出，回到电脑前要重新 `claude attach <短 id>`。然后发出 `turn_end`（`status: "interrupted"`），`notice` 写「已打断。下一条指令会继续这个对话」。

**回答点选**：状态是 `waiting` 时，眼镜发来的 `prompt` 走正常的发指令流程（第 2 步不拦 `waiting`），指令前面加上一行「请把下面这句当作我对上一个问题的回答。」。停止会话会结束那个对话框，被打断的工具调用在会话记录里记成「结果未知」；Claude 在新的一轮里读到用户的回答。停在对话框上的那一轮按被打断收掉（`turn_end` 照发），但这是回答，不是打断：眼镜上不留「已打断」的提示。

**跟读会话记录**（`transcript.ts`）：

- 文件位置：按完整的会话 id 在 `~/.claude/projects/*/` 下找 `<sessionId>.jsonl`。文件还不存在（新对话还没说过话）时，每 2 秒看一次。
- 从文件末尾开始跟，只处理新增的行。文件变短，或者开头的内容变了（标题写回文件头时会整体改写），就从头重读一遍，按每行的 `uuid` 去重。
- 行到事件的映射（跳过 `isSidechain` 之外没有内容的行）：

  | 记录里的行 | 事件 |
  | --- | --- |
  | `type: "user"`，内容是字符串 | 一轮的开始。不是中继自己发出的，就是电脑上发生的：发 `turn_start`（`origin: "terminal"`，`prompt` 取这条消息的前 100 个字）。这条消息的 `origin.kind` 是 `task-notification` 或 `peer` 时也一样：它是后台任务完成的通知，或者别的会话发来的消息 |
  | `type: "assistant"`，内容块是 `tool_use` | `activity`（`kind: "tool"`，工具名加一行摘要；`Bash` 的摘要取命令的第一行并截到 60 字符） |
  | `type: "assistant"`，内容块是 `text`，这一条的 `stopReason` 是 `end_turn` | 这轮的最终回复；同时是 `activity`（`kind: "text"`） |
  | `type: "assistant"`，其它 `text` 块（动手前的一句话说明） | `activity`（`kind: "text"`，截到一行 60 字符） |
  | `type: "assistant"`，`isApiErrorMessage` 为真 | 这一轮因为接口出错结束，后面不会有 `turn_duration`：发 `turn_end`（`status: "error"`，`error` 取这条消息的文字） |
  | `type: "system"`，`subtype: "turn_duration"` | 这轮正常结束：发 `turn_end`（`status: "ok"`，回复取这轮里 `end_turn` 的那些 `text` 块拼起来；没有就取这轮最后一个 `text` 块） |
  | `type: "user"`，内容块是 `tool_result`，文字以 `[Tool call interrupted` 开头；以及紧跟在它后面的那句 `No response requested.` | 上一次停止留下的补记，不是新一轮的内容。不发事件 |
  | `type: "user"`，内容块是 `tool_result`，其它情况 | 不发事件，只用来判断进度 |

  `isSidechain` 为真的行是子任务内部的消息，发 `activity` 时 `source: "subagent"`。

  记录里还有许多别的类型的行（不带时间戳的元数据，以及 `attachment`、`api-request`、`file-history-snapshot` 等）。解析器只认本表列出的类型和字段，其余一律跳过。类型认得而字段的形状对不上时，跳过这一行并记日志，不按 `fatal` 处理。
- 一轮开始之后 30 秒内记录文件没有任何新行，不代表卡住（hooks 和首个内容块完成之前的消息还没落盘）。是否还在执行以查状态为准。
- 活动行限速：一轮里每 2 秒最多向客户端发 1 条 `activity`；期间新到的只保留最新一条，到窗口开启时再发。快照里的 `lastActivity` 始终是最新一条。

**查状态的节奏**：有眼镜客户端连着，或者中继自己发出的一轮还没结束时才查。空闲时每 3 秒一次，`busy` 时每 1.5 秒一次。查到的情况这样用：

| 查到的变化 | 处理 |
| --- | --- |
| `status` 变成 `busy`，而当前没有已知的进行中的一轮 | 电脑上有人开始了一轮。先按进行中处理（`phase: "working"`，`origin: "terminal"`），等记录里出现那条用户消息再补上指令原文。也可能是这条对话在别处被唤醒，接着做之前被打断的一轮（它保存了 `--reply-on-resume` 时会这样）：这时记录里不会出现新的用户消息，指令原文写「接续上一轮」 |
| `status` 离开 `busy`，当前有一轮进行中，却没见到 `turn_duration`，也不是中继自己停的 | 这一轮在电脑上被打断了（接入的终端里按了 esc）。发 `turn_end`（`status: "interrupted"`）。记录里出现了带 `isApiErrorMessage` 的助手消息时，已经按出错结束过了，不再处理 |
| `status` 是 `waiting` | `phase: "waiting"`。`tool_use AskUserQuestion` 的 `input.questions` 里的 `question` 拼起来作为 `pendingQuestion`；记录里找不到问题时写「Claude 在等你确认，可以到电脑前处理，或者说出你的决定」。当前没有已知的一轮（中继启动时对话已经停在对话框上）：先像上一行 `busy` 那样按进行中处理，再发 `waiting`；问题那一行早于跟读的起点，所以显示的是那句兜底文字 |
| `status` 是空的 | 状态还没定。按上一次已知的状态显示，不当作空闲，也不当作忙碌。连续 3 秒都是空的，就是残留登记，按下面第三行处理 |
| 中继自己唤醒之后的 5 秒内，`status` 是 `idle` | 不作数。刚唤醒的对话会先空约 0.4 秒、再 `idle` 约 0.25 秒才变 `busy`（探针）。5 秒之后再按下面各行处理 |
| 这一次查状态读列表失败（命令失败、超时、不是合法 JSON） | 这一次不作数，等下一次；连续 3 次失败才算 `fatal`（6.9） |
| 连续两次查状态这个对话都不在运行列表里，或者它的 `status` 连续 3 秒是空的，而当前有一轮进行中，也不是中继自己停的 | 发 `turn_end`（`status: "error"`），`phase` 回到 `idle`。`notice` 写「对话自己退出了。下一条指令会试着重新接上；反复出现时，在这台电脑上执行 `claude rm <短 id>`，再重启中继」 |

**一轮结束要等跟读确认**（2026-12-20 补，Task 10 实现时发现）：上表第二行和最后一行说的「查状态表明一轮结束了」，先不立刻处理，最多等 2 秒，让跟读把记录里的真正结束（`turn_duration`，或者接口出错的那一行）报上来；2 秒后这一轮还开着，才按那一行处理。原因：一轮正常结束时，`status` 变成 `idle` 和记录里写下 `turn_duration` 几乎同时发生，跟读每 400 毫秒才看一次文件，周期查状态可能先看到 `idle`。不等的话，大约每四轮就有一轮正常结束被报成「已打断」，回复也丢了。宽限期间记录里出现新的用户消息（电脑上打断之后马上又输入了一轮）：等确认的那一轮先按查状态说的结果收掉，新的一轮照常开始，不能因为旧的一轮还开着就把这条消息吞掉。代价：在电脑上按 esc 打断的一轮，眼镜上最多晚约 3.5 秒看到「已打断」（2 秒宽限，加上一次查状态的间隔）。

**HUD 前缀**：眼镜发来的每条指令，前面加一行固定的说明，一起作为一条用户消息发出。原文大致如下，施工时可以微调措辞：

```
（这条消息来自智能眼镜的语音遥控，可能有识别错误。请用用户的语言、纯文本回答，尽量不超过 300 字，
不用表格和代码块；不要使用 AskUserQuestion 或弹窗提问，需要我确认或选择时，直接在回复里用一句话问。）
```

前缀和指令之间换一行；探针第 1 问表明换行传不过去时，改用空格分隔。从记录里读回用户消息时（显示指令原文、写审计日志），把开头这段前缀去掉。在电脑前看历史时，会看到这些带前缀的消息，正好说明那一轮是眼镜发的。

### 6.6 权限与安全

**权限**：中继不改变 Claude Code 的权限。这个对话用哪个权限模式、加载哪些插件，由用户配置和这条对话自己保存的选项决定（本机为 `auto`）。

**这条对话保存的启动选项**：在后台唤醒一条对话时，`claude` 用的是这条对话自己保存的选项，中继不给它传任何选项。用斜杠命令转到后台的对话会保存 `--permission-mode`、`--model`、`--effort`，有的还保存 `--reply-on-resume` 和一份 `--settings` 快照（临时目录里的文件，内容是当时的接入点和密钥）。所以这样的对话在后台运行时，可能和电脑前直接 `claude --resume` 打开时不一样，例如配置文件里的模型改了，它还是保存时的那个。中继不读、不记 `~/.claude/jobs/` 下的登记文件和那份快照，只在启动时把 `claude` 打印的选项名给用户看（6.4）。想让它按当前配置运行，由用户在那条对话停止时自己执行 `claude rm <短 id>`。代价：`rm` 之后这条对话保存的启动选项全部丢掉（探针），它改为按当前配置运行。

**等用户点选的操作**：`AskUserQuestion` 这类对话框在后台会话里会停住等点选（已验证，状态是 `waiting`）。眼镜上显示问题原文，有两条路：到电脑前在接入的终端里点选；或者用语音说出回答，中继按 6.5 的「回答点选」发出去。HUD 前缀要求 Claude 不要用弹窗提问，把问题写进回复，所以这条路径是兜底。

**这条通道的真实风险**：中继是一个能驱动「与电脑前同权限的 Claude Code」的局域网入口。拿到 token 的人就能让它在电脑上做事。所以：

- token 至少 32 字节随机数（`npm run token` 生成 64 位十六进制）；比较时先各自做 SHA-256 再用 `crypto.timingSafeEqual`。
- 连接后 5 秒内第一帧必须是 `hello` 且 token 正确，否则以关闭码 4401 断开。鉴权失败的连接不进入任何业务逻辑，并记审计日志（只记来源地址和时间）。
- token 和环境变量里的密钥不写任何日志。
- 入站帧上限 16 KiB（`ws` 的 `maxPayload`）；`prompt.text` 去首尾空白后 1–2000 字符（按 Unicode 码点计），不含 NUL 字符。
- 同一客户端两次 `prompt` 间隔至少 1 秒；相同 `id` 的 `prompt` 60 秒内只处理一次。
- 电脑上正有一轮在执行时收到 `prompt`：回错误 `busy`，不排队，也不打断（要换指令先打断）。
- **中继只动用户选中的那一个对话。** 所有命令里的会话 id 都来自启动时的选择，或者来自 `claude agents --json` 里按短 id 查到的 `sessionId`。唯一例外是 `claude` 意外新建或复制出来的会话：只停掉并移除输出里点名的那个，而且只在刚执行完那条命令的几秒之内。
- 用户指令经参数数组交给 `claude.exe`，不经过 shell。
- 中继执行的 `claude` 命令只有这几种：`--version`、`--help`、`agents --json`（取已停止对话的短 id 时加 `--all`）、`stop`、`--bg`、`--bg --resume`。`rm` 只用来移除 `claude` 意外复制或新建出来的会话；对用户选中的那条对话，中继从不执行 `rm`。
- 眼镜端「确认再发」是语音输入唯一的闸门（见 7.4 的安全不变量）。
- v1 只在可信的家用或办公网络使用；`ws://` 是明文。

**已知的一个竞争窗口**：中继查到空闲、执行 `claude stop` 之间大约有 1 秒。如果用户恰好在电脑上按下回车开始一轮，这一轮会被停掉（会话记录里记成「结果未知」，终端上显示 `Interrupted`）。v1 接受这个窗口，写进 README。

### 6.7 通信协议

WebSocket 上每个文本帧是一个 JSON 对象，都带 `"v": 1`。未知字段忽略，未知 `type` 回错误。字段校验失败 → 关闭码 4402。

**客户端 → 中继**

| type | 字段 | 含义 |
| --- | --- | --- |
| `hello` | `token`、`client`（`"glasses"` / `"mock"` / `"other"`） | 必须是第一帧 |
| `prompt` | `id`、`text` | 发起一轮用户消息 |
| `interrupt` | — | 打断当前轮次（不管是眼镜发的还是电脑上输入的） |
| `ping` | `nonce` | 探活 |

**中继 → 客户端**

| type | 字段 | 含义 |
| --- | --- | --- |
| `welcome` | `state`、`session`（`id`、`title`、`cwd`、`running`、`permissionMode`、`model`）、`server`（`version`、`cwd`） | 鉴权通过后立即发送，含完整快照。`session.id` 是 8 位短 id；选了「新对话」时，第一条指令到达之前对话还不存在，这时 `session.id` 是空字符串、`title` 是「新对话」、`running` 是 `false`，客户端据此显示「新对话，等第一条指令」；`permissionMode` 和 `model` 取自会话记录的末尾（最近约 1 MiB）：权限模式取最后一条带 `permissionMode` 的行，`permission-mode` 元数据行也算；模型取最后一条不是接口出错消息的助手行。读不到就不带 |
| `state` | `state` | 状态变化时广播。`state` 含 `phase`（`idle` / `working` / `waiting`）、`turn`（进行中时才有：`n`、`origin`（`glasses` / `terminal`）、`prompt`）、`turnElapsedMs`、`lastActivity`、`lastReply`、`pendingQuestion`（仅 `waiting`）、`notice`（可选，一段需要用户知道的提示） |
| `activity` | `turn`、`source`（`main` / `subagent`）、`kind`（`text` / `tool`）、`tool`、`text` | Claude 的一句话或一步工具调用；已限速，见 6.5 |
| `reply` | `turn`、`origin`、`text`、`truncated` | 本轮最终回复；超过 600 字符截断并标 `truncated: true`，全文在审计日志里 |
| `turn_end` | `turn`、`origin`、`status`（`ok` / `interrupted` / `error`）、`error` | 一轮结束 |
| `error` | `code`、`message`、`refId` | 请求处理失败：`busy`、`bad_request`、`rate_limited`、`session_unavailable` |
| `pong` | `nonce` | 应答 `ping` |

### 6.8 状态与持久化（`store.ts`）

- `state.json`：`{ cwd, sessionId, shortId, title, savedAt, turnInProgress }`。选中和创建对话之后写入；每轮开始置 `turnInProgress: true`，结束置 `false`。下次启动时，选择器用它把上次那条对话排在默认位置。中继启动时如果发现 `turnInProgress: true`，在快照的 `notice` 里放「中继重启过，上一次任务可能已中断」。
- `audit.jsonl`：每行一条 JSON，记录时间、方向、类型、要点（指令原文、每步活动、每轮结果、鉴权失败的来源地址），以及中继执行过的每一条 `claude` 命令和它的输出。超过 5 MB 轮转为 `audit.jsonl.1`。不记录 token 与任何环境变量。
- 两者都在 `stateDir`，已加入 `.gitignore`。

### 6.9 生命周期与错误处理

- **启动**：自检 → 选目录和对话 → 把对话放到后台 → 打印接入命令 → 开始监听。对话已经在后台运行时不去动它：电脑上如果正有一轮在跑，照常跑。
- **快照的初始内容**：读完会话记录的最后约 1 MiB，把最近一轮正常结束的那一轮的最终回复放进 `lastReply`（轮次记 0，发起方按那一轮的用户消息带不带 HUD 前缀判断），重连的眼镜能看到最近说过什么。
- **眼镜发指令**：按 6.5 的发指令流程。成功后 `phase: "working"`，`origin: "glasses"`。
- **电脑上开始一轮**：查状态发现 `busy`，或者记录里出现新的用户消息。`phase: "working"`，`origin: "terminal"`。之后的活动行和最终回复照常发给眼镜。
- **一轮结束**：记录里出现 `turn_duration` → `turn_end`（`ok`），发 `reply`，`phase: "idle"`。出现带 `isApiErrorMessage` 的助手消息 → `turn_end`（`error`），`phase: "idle"`。
- **打断**：`working` 或 `waiting` 时收到 `interrupt` → 调 `session.interrupt()`（只停止，不唤醒）。空闲时收到 → 忽略。电脑上输入的那一轮也可以从眼镜打断。已知限制（2026-12-25，留到以后改）：这一步不看登记行有没有进程，一律执行 `claude stop`；登记行是没有进程的 `blocked` 行时（6.4 第 4 步那一种，只有中继运行中后台服务被结束才会出现），`claude stop` 会失败，眼镜上收到「claude stop 没有成功结束（退出码 1）。请到电脑前查看」。
- **提示（`notice`）的去留**：一轮结束时先清掉，再按这一轮的结果设——被打断是「已打断。下一条指令会继续这个对话」，出错是错误的文字，正常结束不留。眼镜的指令发出去之后也清掉（那句话说的下一条指令已经发出去了）。一轮开始不清：中继重启后认领到的那一轮还开着时，「中继重启过，上一次任务可能已中断」要一直显示到这一轮结束。
- **对话被别处停掉了**（连续两次查状态它都不在运行列表里，而且不是中继停的）：`phase: "idle"`。下一条指令到达时，发指令流程的第 4 步会把它唤醒。如果有人用 `claude rm` 把它从列表里移除了，结果一样：它的会话记录还在，第 4 步照样把它唤醒。
- **唤醒之后对话没有起来**（唤醒命令报成功，3 秒内运行列表里没有它，或者它的 `status` 一直是空的）：回错误 `session_unavailable`，`notice` 里写明原因和对策（6.5 第 5 步）；这一轮不算开始，中继不退出。启动时遇到这种情况（6.4）则提示后退出。
- **对话在终端里被直接打开**：发指令时回 `session_unavailable`，并在 `notice` 里写「这个对话正开在终端里，不是用 attach 接入的。请在那里输入 /exit；以后用 claude attach <短 id> 接入。」
- **`claude` 的行为对不上**（输出文字变了、JSON 字段变了）：按 `fatal` 处理。读运行列表的失败先隔 300 毫秒重试一次（周期查状态时要连续 3 次失败），仍然失败才算；偶发的一次失败不让中继退出（探针见过一次抖动）。中继在自己的终端上打印发生了什么，眼镜上显示「中继暂时无法驱动 Claude Code，请到电脑前查看」，然后中继退出。
- **中继自己的终端**：启动信息之后逐行打印：查到的状态变化、每一轮是谁发起的和指令原文、活动行、最终回复、执行过的 `claude` 命令及其输出。用户离开电脑前看一眼就知道接的是哪条对话。
- **正常退出**（Ctrl+C）：眼镜发起的那一轮还在跑就先打断；电脑上发起的不动。后台会话本身不停，留给终端用。关闭所有连接，最后再打印一次 `claude attach <短 id>`。
- **心跳**：中继不主动断开沉默的连接（AIUI 运行时是否自动应答协议级 ping 未知）。客户端可发应用层 `ping` 自行探活。

### 6.10 模拟眼镜的测试客户端（`client/mock-client.ts`）

命令行指定地址、token 和场景名。场景是脚本化的：

1. 连接、`hello`，校验收到 `welcome`。
2. 发第 1 条指令（只读任务），等待 `turn_end`（`ok`）和 `reply`。
3. 发第 2 条指令（要在临时目录里创建一个文件），期间应收到 `activity`；结束后确认文件确实被创建——证明这个 Claude Code 和电脑前一样直接执行、不需要审批。
4. 发第 3 条指令（长任务），几秒后发 `interrupt`，确认 `turn_end` 为 `interrupted`，对话不在运行列表里（只停止，不唤醒）。再发一条短指令，确认对话被唤醒，并且只处理这条新指令。
5. 「别处开始一轮」：测试代码绕过中继，冒充电脑上的那个人发一轮：对话在运行就先 `claude stop`，等它从运行列表里消失，再 `claude --bg --resume <完整 id> "长任务"`。不能直接对一个运行中的对话执行带指令的唤醒，那样会复制出一个副本。确认客户端收到 `state`（`phase: "working"`，`turn.origin: "terminal"`，也就是一轮从电脑上开始）和活动行；这时发 `prompt`，确认收到错误 `busy`；再发 `interrupt`，确认这一轮被停掉。
6. 断开再重连，确认 `welcome` 里的快照与当前状态一致，`lastReply` 是最近一条回复。
7. 停掉中继再启动，确认选择器默认选中的是同一条对话，`welcome.session.id` 不变。

每一步核对预期消息序列，全部符合退出码 0，否则打印差异、退出码 1。同一个客户端既对着假会话跑（自动测试），也对着真 CLI 跑（显式开启）。

## 7. 眼镜端设计（M2–M4；以真机探针结果为准）

### 7.1 工程与地址配置

- AIUI 工程放 `claude-bridge/glasses/`：`app.json`（单页 `pages/index/index`，权限 `RECORD_AUDIO`）、`AGENTS.md`、`pages/index/index.ink`、`src/config.js`、`src/protocol.js`。`protocol.js` 的消息类型与电脑端 `protocol.ts` 一一对应。
- **地址固定**：在路由器上给电脑做 DHCP 保留（地址固定，下面记作 `<电脑地址>`），把 `ws://<电脑地址>:8787` 和一次生成的固定 token 写进眼镜端 `config.js`。真实 `config.js` 不入库，仓库里放 `config.example.js`。
- 交付走官方路径：AIUI Studio 导入 → 构建与提审 → AIX 打包 → Rokid AI App「设置 → 开发者 → AIUI → 更新眼镜资源包」→ 「乐奇，打开 <名称>」。原因见 3.2（ASR 依赖手机 App 账号态）。`aix` CLI + 有线 ADB 只用于快速看界面。

### 7.2 页面状态机

```
disconnected ──连接成功──▶ idle ──轻触──▶ listening ──识别结束──▶ confirm ──轻触──▶ sending ──▶ working
    ▲                      │  │                │                     │  │                    │
    │                      │  │◀──没听到声音────┘                     │  └─上滑：取消──────────┘│
    │                      │  └────────上滑：取消─────────────────────┘                        │
    │                      │                        ▲                     下滑：重说              │
    │                      └──轻触：回到空闲── reply ◀─────────────────────轮次结束─────────────┘
    │                                                │
    └──────────────连接断开───────────────────────────┘

working ──Claude 提问，等人点选──▶ waiting ──轻触「说话」，说出回答并发送──▶ working
                                      │
                                      └──上滑：先不管，回到空闲──▶ idle
```

`working` 期间轻触 = 打断。这一轮是眼镜发的还是电脑上输入的，屏幕上有标注（见 7.5）。`reply` 是 Claude 的最终回复；如果回复里是 Claude 在问用户问题，照常读完，再轻触「说话」用语音回答。

`waiting` 表示后台会话停在了一个对话框上（例如 `AskUserQuestion`）。电脑前接入的终端里能看到这个对话框。眼镜上显示问题原文；可以到电脑前点选，也可以轻触「说话」，说出的内容作为回答发给 Claude。

**各状态的屏幕**（480×352，单绿；示意）：

```
idle                      confirm                        working
┌────────────────────┐   ┌────────────────────┐         ┌────────────────────┐
│ Claude 桥 · 已连接  │   │ 要发送：            │         │ 运行中 · 12 秒      │
│ 对话：支付模块重构   │   │ “帮我看看 README    │         │ ▸ Bash: npm test    │
│ 空闲                │   │  有没有错别字，改掉” │         │                    │
│                    │   │                    │         │                    │
│                    │   │ 轻触 发送           │         │ 轻触  打断          │
│ 轻触  说话          │   │ 下滑 重说 上滑 取消  │         └────────────────────┘
└────────────────────┘   └────────────────────┘
listening                          reply
┌────────────────────┐            ┌────────────────────┐   ┌────────────────────┐
│ 正在听…             │            │ 回复 · 1/2          │   │ 连接断开            │
│                    │            │ 测试 12 个，1 个失败 │   │ 3 秒后重试          │
│                    │            │ 在 test_parse.py。   │   │ ws://<电脑地址>     │
│                    │            │ 要我修吗？           │   │                    │
│ 轻触  结束          │            │ 上滑/下滑 翻页      │   │ 轻触 立即重试       │
└────────────────────┘            │ 轻触 说话/回到空闲   │   └────────────────────┘
                                  └────────────────────┘
waiting
┌────────────────────┐
│ Claude 在等你回答    │
│ 用哪种方式重试？     │
│                     │
│ 轻触 说出回答        │
│ 上滑 先不管          │
└────────────────────┘
```

### 7.3 输入映射（M2 第一步用真机键序校准后才能定稿）

| 状态 | 轻触 | 下滑 | 上滑 |
| --- | --- | --- | --- |
| `idle` | 开始听 | — | — |
| `listening` | 结束并识别 | 取消 | 取消 |
| `confirm` | 发送 | 重说 | 取消 |
| `sending` / `working` | 打断 | — | — |
| `waiting` | 开始听（说出回答） | — | 回到空闲（先不回答） |
| `reply` | 回到空闲并开始听（回答 Claude 的提问） | 下一页 | 上一页 |
| `disconnected` | 立即重试 | — | — |

- 双击由宿主处理（退出智能体），页面不依赖它。
- **安全不变量**：「发送」是唯一会让电脑上发生事情的眼镜端动作，只能由无歧义的输入触发。任何被过滤、被去重或判不准的输入，一律按「不动作」或「取消」处理，绝不能落到「发送」上。误判的危险方向是「想取消却变成发送」，所以宁可少响应，不可错响应。「打断」误触的代价小（最多是停掉一次任务，再说一句即可）。
- **输入映射的后备顺序**（M2 探针证明单次轻触与滑动、补发键分不开时启用）：
  1. 两段式确认：第一次轻触只进入待确认态，屏幕显示「3 秒内再轻触一次 = 发送」；第二次轻触必须距第一次至少 800ms（避开轻拍后 470–660ms 的补发 `Enter`）且在 3 秒窗口内；超时或收到其他输入 → 按取消处理。
  2. 长按：只有探针证明长按在 AIUI 页面里稳定可得、且不与宿主的长按行为冲突时，才考虑把发送放到长按上。
- 「取消」「重说」绑在滑动上，这些动作误触的代价小。
- 候选实现两条，探针后二选一：
  - 官方 `onVoiceWakeup` 的触控唤醒（`event.keyword === 'clickAiAssist'`）作为「轻触」的来源，`onKeyUp` 里处理方向键并在需要时 `preventDefault()`。
  - 论坛共识做法：`onKeyDown` 记意图、`onKeyUp` 执行并 `preventDefault()`；`GlobalHook` 只记时间不触发动作；轻拍延迟 260–500ms 判定；方向键配对 180–200ms 去重；滑动后 350–900ms 屏蔽窗；确认后 900–1000ms 去重；页面载入后 400–800ms 忽略幽灵键。
- M2 第一步：页面打印 `[InputTrace] down/up code=… dt=…ms`，配合 `adb shell getevent -l` 抓一轮真机键序（轻触、双击、长按、前滑、后滑各 10 次），据此定稿。

### 7.4 语音输入（路径 A，默认）

- 入口：`idle` 轻触后创建识别器并 `start()`（满足「必须由用户交互触发」）；`waiting` 轻触同样开始听，听到的内容作为回答。
- 配置：`lang = 'zh-CN'`、`continuous = false`、`interimResults = false`、`maxAlternatives = 1`。
- 兜底：10 秒超时按空结果处理；`onend` 时仍在听按空结果处理；`onerror` 按错误码给出提示（`not-allowed` / `service-not-allowed` → 麦克风权限；`network` → 网络异常；`audio-capture` → 麦克风被占用；其他 → 识别失败）；空结果回到 `idle` 并提示「没听到，请再说」；`onHide` / `onUnload` 中止识别；回调带代次校验。
- 转写先上屏（`confirm`），用户确认后才发 `prompt`。这是语音输入下唯一能挡住识别错误的一道关，相当于在电脑前「看清自己敲的字再回车」；这个 Claude Code 权限与电脑前相同，所以这道关默认保留。眼镜端 `config.js` 里有 `confirmBeforeSend`（默认 `true`），设为 `false` 时听完直接发。
- 转写里的英文标识符容易错，所以 `confirm` 状态必须能一眼看全，超出一屏时缩小字号或分成两页。
- 路径 B（对话层路由）作为 A 在真机上不可用或体验太差时的后备。

### 7.5 显示

- 按 `notes/18` §1.1：写死 `px`，不用百分比和视口单位；纯黑底；只用 `#40ff5e` 的透明度阶梯分层；状态用形状加文字双编码；长文本在 JS 里按像素宽预折行；每页控制在约 280 字符以内，列表不用多个 `ink:for`。
- 空闲屏第二行显示当前对话的标题（`session.title`），让你知道接的是哪一条。
- 活动行只显示最近一条（Claude 的一句话，或工具名 + 摘要；子任务里的步骤带「子任务」前缀），上方是已运行时间。这一轮是电脑上输入的，标题写「电脑上输入 · 运行中 12 秒」；是眼镜发的，写「运行中 · 12 秒」。完整过程在电脑上的审计日志里。
- `setData` 只在内容变化时调用；计时（已运行秒数）每秒最多一次 `setData`。
- `notice` 有内容时显示在空闲屏的底部，下一次状态变化时清掉。

### 7.6 连接管理

- 启动即连接；`onNetworkStatus` 变化或连接关闭 → 指数退避重连（1、2、4、8、16、30 秒封顶）；每次连上后以 `welcome` 快照覆盖本地状态。
- 应用层 `ping` 每 20 秒一次，10 秒没收到 `pong` 视为断开并重连。
- `onUnload` 关闭连接；重进页面重新连接，任务状态不丢（在中继上）。
- 收到错误 `busy`：提示「电脑上正在执行一轮，等它结束或者轻触打断」，回到空闲。
- 收到错误 `session_unavailable`：把随消息带来的说明显示出来，提示回电脑处理。

## 8. HUD Widget（M5，排在 M4 之后）

- **常驻 `1x2` 状态条**：作为中继的另一个独立客户端，在 `onAttach()` 时连接、`onDetach()` 时暂停，显示两态：`idle`（「Claude · 空闲」）与 `working` 或 `waiting`（「Claude · 运行中 12 秒 ▸ Bash: npm test」「Claude · 在等你回答」）。任务结束回到空闲时用形状加短促闪烁提醒一次。
- **`overlay` 进度层**：页面在任务进行中用 `window.open('widgets/progress/index', '_widget')` 打开，轮次结束 `window.close()`。
- 做之前先在真机验证四件事：Widget 实际尺寸与 `interactive`；Widget 里 `WebSocket` 是否可用（不可用则退成 `onAttach()` 后定时 `fetch` 轮询一个 HTTP 状态接口）；点按能否进入完整页面；论坛没有 Glasses 2 的 Widget 实测帖可参考。
- 智能体被退出后页面脚本不再运行，只能靠常驻 Widget 自己的连接显示状态。

## 9. 测试策略

| 层次 | 内容 | 是否联网 / 调模型 |
| --- | --- | --- |
| 类型检查 | `tsc --noEmit` | 否 |
| 单元测试 | 协议校验；子进程环境的清理；配置优先级；`agents` 输出的解析（含格式不对时报错、`status` 为空的残留登记、同时有 `interactive` 行和 `background` 行）；唤醒输出里保存的选项名；会话记录的解析（一轮的开始和结束、最终回复、被打断的一轮、接口出错的一轮、停止后补记的那两行、子任务消息、未知类型的行被跳过、文件被整体改写后的去重）；「人工用过」的判定；活动行的摘要与截断；HUD 前缀的添加和剥离 | 否 |
| 命令行测试 | 用一个把收到的参数原样打印出来的替身程序代替 `claude.exe`，验证各种指令（中文、双引号、反斜杠、换行、表情、2000 字符）到达时和发出时一致；验证每一条 `--bg --resume` 都不带选项参数；验证输出核对逻辑（正常、出现副本、出现别的短 id、超时） | 否 |
| 核心测试 | 用假会话驱动 `bridge`：眼镜发的轮次、电脑上输入的轮次、活动行转发与限速、打断（只停止不唤醒，下一条指令照常）、忙碌时发指令被拒、重复 `id`、`waiting` 及语音回答、接口出错的一轮、没有进程的残留登记不先停止、直接唤醒、对话消失后恢复、重启后发现未完成的轮次 | 否 |
| 端到端测试 | 真 WebSocket 服务（临时端口）+ 假会话 + `mock-client.ts`：错误 token 被断开、首帧不是 `hello`、断线重连拿到一致快照、两个客户端同时在线都收到同样的消息 | 否 |
| 实测（显式开启） | 真 CLI + 真 Claude，在临时目录里跑 6.10 的 1–7 场景；断言文件确实被创建、打断确实生效、电脑上输入的轮次确实出现在客户端上 | 是，消耗模型额度 |

**真实终端的配合**：`claude attach` 需要真实终端，自动化测试里用「绕过中继，按 6.10 第 5 条的顺序发一轮」来冒充电脑上输入的一轮。接入的终端在中继发指令和打断之后的表现（是否闪一下、是否掉线、掉线后重新 `claude attach` 是否正常），由用户在真实终端里按 README 的清单走一遍，作为 M1 的验收项。

M1 的第一步是一次探针，结果写进 `docs/m1-spike.md`。要回答的问题：

1. 指令经命令行参数传给 `claude --bg`，含中文、双引号、反斜杠、换行、表情、2000 个字符时，是否原样到达？HUD 前缀和指令之间能否换行？
2. 发一条指令各步的耗时：停止、等待、唤醒、`status` 变成 `busy`、第一个内容块落盘。记录文件几十 MB 的长对话，唤醒要多久？
3. 「停止、等停、唤醒」连续 50 次，会不会出现副本；出现时清理逻辑是否正确。
4. `auto` 模式下分类器要求确认的操作，在后台会话里是对话框（`status: "waiting"`）还是写进回复。只验证了 `AskUserQuestion` 是对话框。
5. 接入的终端在中继发指令、打断之后的掉线频率。这一项要用户在真实终端里配合。
6. 会话记录文件被整体改写（标题写回文件头）时，跟读是否丢行或重行。
7. 对话在终端里被直接打开（不是 `attach`）时，中继能否识别并拒绝发送；`/exit` 之后下一条指令能否自动把它放回后台。
8. 短 id 的分配规则：中继不依赖「短 id 是会话 id 的前 8 位」，但要确认按短 id 找到的行是唯一的。
9. 保存了 `--reply-on-resume` 的对话：在中继里走一遍「发指令、打断、再发指令」，确认打断后对话停在停止状态，再发指令只处理新指令。打断之后到电脑前 `claude attach`，看它会不会接着做被打断的那一轮（推测会）。
10. 保存的启动选项失效的全部表现：这次只看到「`--settings` 的文件没了，唤醒后约 10 秒自己退出，命令本身不报错」。确认 `claude rm <短 id>` 之后重新登记能恢复。
11. 本机 `E:\Rokid` 下当前这条对话（它留着一条残留登记，还保存着 `--reply-on-resume` 和 `--settings` 快照）：它在终端里退出之后，由中继启动，确认残留登记被清掉、唤醒成功、`claude attach` 能接上。这一条只能由用户在自己的终端里配合。

**探针结果（2026-12-19，`docs/m1-spike.md`）**：第 1、2、3、7、8、9 问符合预期。第 4 问三条指令都没有触发确认，留到验收时观察。第 6 问没有观察到整体改写，跟读时的「变短或开头变了就从头重读」留作保险。第 10 问不符合预期：保存的 `--settings` 文件没了之后，对话拉起来立刻退出，从不出现在运行列表；`claude rm` 之后保存的选项全部丢失。本文已按结果修订（3.1、6.1、6.4、6.5、6.6、6.9、11、12），用户 2026-12-20 批准。第 5、11 问留给验收。

任何一项不符合预期，先改设计再继续。

## 10. 里程碑与验收标准

| 里程碑 | 内容 | 验收 |
| --- | --- | --- |
| M1 | 电脑端：协议、核心、中继、后台会话封装、会话记录跟读、自检、选择、放到后台、假会话、假 CLI、mock 客户端、测试、README | `npm run typecheck`、`npm test` 全绿；实测场景全绿；`docs/m1-spike.md` 各问题都有答案；用户在真实终端里按清单走一遍共用：接入后输入一轮，眼镜端（mock 客户端）看得到；眼镜发一轮，终端里看得到；两边各打断一次；用的是一条保存了 `--reply-on-resume` 的对话 |
| M0 | 同网：眼镜连到 `192.168.1.x`，防火墙放行，地址固定 | 中继日志里看到来自眼镜的连接；记下 `onNetworkStatus` 的 `transport` |
| M2 | AIUI 页面上真机：探针 + 最小页面 | 真机键序记录在案且输入映射定稿；`ws://` 可达；ASR 转写上屏；断线自动重连 |
| M3 | 完整语音回路 | 真机上走通「说 → 确认 → 执行 → 回复」「打断」「电脑上输入的轮次在眼镜上可见」各 5 次无卡死 |
| M4 | 加固：重连、token、超时、异常提示、README | 断网、息屏、退出重进、中继重启四种情况下状态都能恢复 |
| M5 | HUD Widget | 常驻状态条两态正确；进行中的叠加层能开关 |

先做 M1（不依赖眼镜），再做 M0、M2。

## 11. 风险与未决项

| 风险 | 影响 | 对策 |
| --- | --- | --- |
| 中继靠 Claude Code 的内部行为驱动：命令输出的文字、会话记录的格式、`claude agents --json` 的字段 | Claude Code 升级后中继可能失效，而且可能失效得不对（例如悄悄新建会话） | 这些都收在 `src/claude/`；启动自检；每条命令之后核对短 id；M1 探针在升级后重跑；失效时退到存档的 Agent SDK 设计 |
| `claude stop` 返回时会话未必已经完全停止（约晚 1 秒） | 紧接着唤醒会复制出一个副本 | 等它从不带 `--all` 的运行列表里消失再唤醒；输出里出现 `copy as` 就停掉并移除副本，重来一次 |
| 刚唤醒的对话和刚开始的一轮，`status` 是空的 | 把它当成「已停止」就会去唤醒一个运行中的对话，结果复制出副本 | 以在不在运行列表里为准；`status` 为空时再查，最多等 3 秒。3 秒后还是空的，就是本表后面说的残留登记，按已停止处理 |
| 传错或不存在的会话 id 不报错，而是新建会话 | 眼镜的指令发到了一个空对话上，用户不知道 | 中继只用从 `claude agents --json` 取到的完整 id；每次核对输出的短 id；对不上就停掉新会话并报错 |
| 唤醒时带了选项参数 | `claude` 复制出一个副本，指令发到了副本上 | 中继从不传选项参数；输出里出现 `copy as` 就停掉并移除副本，报错 |
| 运行列表里有残留登记：对话在后台因为接口出错停住，之后进程没了 | 把它当成在运行：放到后台那一步被跳过，或者一直等不到它变空闲 | `status` 连续 3 秒为空就按残留处理；对它不执行 `claude stop`，直接唤醒（2.1.353 上 `claude stop` 能清掉它；2.1.358 上每次都失败，直接唤醒实测不产生副本） |
| 对话保存了 `--reply-on-resume`（用斜杠命令转到后台的对话） | 打断之后如果不带指令唤醒，它会接着做被打断的那一轮 | 打断只停止、不唤醒；带指令唤醒只处理新指令（已验证） |
| 对话保存的启动选项失效，例如 `--settings` 指向的临时文件被清掉 | 唤醒命令报成功，对话却起不来（拉起后立刻退出，从不出现在运行列表） | 每次唤醒之后查 3 秒运行列表，不以命令的输出为准；没起来就回 `session_unavailable`，提示 `claude rm <短 id>` 并写明它的代价（探针） |
| 运行列表单次抖动（探针见过一次：某次查询里对话不在；列表输出也可能偶尔读不出来） | 把一次抖动当成「对话自己退出了」而结束一轮；或者读列表失败一次就让中继 `fatal` 退出 | 「不在列表」以连续两次查询为准；读列表失败隔 300 毫秒重试一次，周期查状态时连续 3 次失败才算 `fatal` |
| 唤醒之后短暂的 `idle`（探针：先空约 0.4 秒，再 `idle` 约 0.25 秒，才变 `busy`） | 把它当成一轮被打断 | 中继自己唤醒后 5 秒内，`idle` 不作数 |
| 对话保存的启动选项和当前配置不一样 | 后台里的这条对话用的模型、接入点、权限模式是保存时的，不是配置文件里现在的 | 启动时把保存的选项名打给用户看，并说明怎么重置；中继自己不去改 |
| 一轮因为接口出错结束 | 记录里没有 `turn_duration`，中继会以为它还在跑 | 把带 `isApiErrorMessage` 的助手消息当作这一轮的结束，状态 `error` |
| 对话记录里绝大多数是 hooks 和无头调用产生的会话 | 选择器里真正的对话被挤出列表，默认选错 | 只列人工用过的对话（至少一条 `origin.kind` 为 `human` 的用户消息） |
| 接入的终端在中继停止会话之后退出（2026-12-24 验收实测：每次都退出，10 次发送 10 次退出，1 到 3 秒；探针在 2.1.353 上见到的是四次里一次） | 电脑前的人每发一条眼镜指令、每次眼镜打断之后都要重新接入 | 中继屏幕上一直显示着 `claude attach <短 id>`；README 里写明。退出时终端打印 `Session <短 id> has exited — run claude attach <短 id> to resume it.`，照它做。终端有时会自己打印 `Resume this session with: claude --resume <完整 id>`，不要用这条，它会把对话变成终端里直接打开的会话，眼镜就发不了指令；要用 `claude attach` |
| 中继查到空闲到执行停止之间约 1 秒的竞争窗口 | 电脑上刚按下回车的那一轮被停掉 | 写进 README；事后在终端和会话记录里能看到这一轮标着 `Interrupted` |
| 对话框（`AskUserQuestion`、权限确认）把后台会话停住 | 眼镜上看起来像卡住 | 查状态能识别 `waiting`，眼镜上显示问题原文；可以语音回答或到电脑前点选；HUD 前缀要求 Claude 不用弹窗提问。2026-12-24 核对代码：问题原文只对 `AskUserQuestion` 读得到，权限确认时眼镜上是一句兜底提示，验收时没有触发过权限确认 |
| `auto` 模式的确认在后台会话里是对话框还是文字 | 影响眼镜上怎么回答 | 探针第 4 问的三条指令（建文件再删、`node -e`、`git init` 再删目录）都没有触发确认；验收时再观察 |
| 指令经命令行参数传递，长度或特殊字符可能出问题 | 指令被截断或变形 | 探针第 1 问；上限 2000 字符；用参数数组，不经过 shell |
| 每条眼镜指令都要停掉再唤醒会话 | 发指令后多等几秒；担心记录长了更久 | 探针第 2 问：唤醒命令 3.2 秒，之后约 0.5 秒变 `busy`，第一个内容块 3 到 9 秒；40 MB 的记录没有明显变慢。README 写明 |
| 查状态要不停启动 `claude.exe` | 占一点处理器 | 只在有人连着时查；空闲 3 秒一次，忙时 1.5 秒一次 |
| 中继是驱动「与电脑前同权限的 Claude Code」的局域网入口 | token 泄露等于把电脑交给局域网内的人 | 强随机 token、首帧鉴权、密钥不落日志；v1 只在可信网络；以后要出门用再上 `wss://` |
| 语音识别对文件名、英文标识符不准，而这个 Claude Code 权限很大 | 一句识别错的指令被直接执行 | 确认再发（默认开）；有歧义先问；一键打断；每步活动行可见 |
| 真机上 `ws://<局域网地址>` 被运行时限制，或网络走手机代理 | 眼镜连不上中继 | M0 先验证；后备是隧道 + `wss://`（4.4） |
| 镜腿手势键序与论坛说法不一致 | 轻触 / 滑动误判 | M2 第一步抓键序；输入映射集中在一个模块；发送动作的安全不变量 |
| 眼镜端 token 与地址是写死在包里的 | 换网、换 token 要重新打包 | 路由器 DHCP 保留；配置集中在一个文件 |
| 加载全部插件和 hooks 后每一轮更慢、更耗额度 | 体验下降 | 与电脑前一致是用户的明确要求，这里不做取舍；README 里写明这一点 |
| 实测会消耗模型额度 | 费用 | 实测显式开启；默认测试不联网 |

## 12. 我替你做的决定（都可以改）

1. 语言与依赖：全 TypeScript，Node 直接运行；依赖只有 `ws`。不用 Agent SDK。
2. 对话是后台会话，终端用 `claude attach` 共用。Agent SDK 加轮流使用的设计存档，作为这条路走不通时的后备。
3. 同权限、同配置：后台会话由 `claude` 按你的配置启动，中继不给它传任何权限参数，也不传别的选项参数。已有的对话按它自己保存的启动选项唤醒，中继启动时把这些选项名打给你看。
4. 选目录、选对话在电脑上中继启动时做。只列人工用过的对话（记录里至少有一条用户消息的 `origin.kind` 是 `"human"`），因为 hooks 和无头调用产生的会话占了绝大多数。默认选中上次用的那条，没有就选最近的一条；最后一项是「新对话」。
5. 中继启动时把选中的对话放到后台，并打印 `claude attach <短 id>`。对话已经健康地在后台运行就不动它；已停止的先 `claude stop` 再不带指令唤醒；残留登记（后面没有进程）不先停止，直接唤醒。目录没被 Claude Code 信任、对话还开在终端里、唤醒没有成功、对话保存的启动选项失效，这几种情况都提示原因后退出。
6. 「在运行」的判据：对话在不带 `--all` 的 `claude agents --json` 列表里，并且 `status` 不是空的（刚唤醒的 3 秒内除外）。`status` 一直是空的是残留登记，按已停止处理。
7. 眼镜每发一条指令的流程：电脑上有一轮在跑就回「忙」，不打断；对话在运行列表里、后面有进程时就先停止，等它从列表里消失，再带指令唤醒；后面没有进程的（残留登记）直接带指令唤醒。每一步都核对输出的短 id。唤醒时不传任何选项参数。
8. 打断只做停止，不唤醒。因为保存了 `--reply-on-resume` 的对话一唤醒就会接着做被打断的那一轮。代价是接入的终端会退出，要重新 `claude attach <短 id>`。
9. HUD 的说明写在每条眼镜指令的开头，因为续写时追加的系统提示不生效。在电脑前看历史时，会看到这些带说明的消息。
10. 电脑上输入的轮次，眼镜上也看得到，标着「电脑上输入」，同样可以从眼镜打断。后台任务完成的通知、别的会话发来的消息引起的轮次，也算在这一类里。
11. 中继不自动回收空闲的后台会话；退出中继时也不停它，留给终端用。
12. 保留「先看转写再发送」（眼镜端 `confirmBeforeSend`，默认 `true`）。理由：这个 Claude Code 权限与电脑前相同，这是唯一能挡住识别错误的关卡。
13. 数值：端口 8787；回复超过 600 字符截断；`prompt` 上限 2000 字符；帧上限 16 KiB；两次指令至少间隔 1 秒；查状态空闲 3 秒一次、忙时 1.5 秒一次；停止之后最多等 10 秒；刚唤醒时 `status` 为空最多等 3 秒；每次唤醒之后最多再查 3 秒，对话必须出现在运行列表里。
14. 一个中继只管一个目录、一条对话。
15. v1 不做流式逐字输出，只发每步活动行和每轮的最终回复。
16. 地址固定用路由器 DHCP 保留 + 眼镜端写死配置。
17. 工程名 `claude-bridge`，放 `E:\Rokid\claude-bridge\`；工程内 `git init` 但不自动提交。
18. 审计日志记录指令、每步活动、结果，以及中继执行过的每一条 `claude` 命令和输出，保存在本机。
19. 「发送」只能由无歧义的输入触发；单次轻触分不清时改用两段式确认（第一次轻触进入待确认态，第二次轻触距第一次至少 800ms 且在 3 秒内）。
20. 眼镜上显示 Claude 说的话和子任务里的步骤，不只是工具调用；活动行每 2 秒最多一条、只留最新。理由：权限与电脑前相同，你必须看得到它正在做什么。
21. （2026-12-20，探针之后，用户批准）每次唤醒之后以运行列表为准确认对话起来了，不信唤醒命令的输出；「不在运行列表」以连续两次查询为准；读运行列表失败先隔 300 毫秒重试一次，周期查状态时连续 3 次失败才算 `fatal`；中继自己唤醒后 5 秒内 `idle` 不算一轮结束；Windows 上直接启动 `claude.exe` 并自动找到它，找不到时提示用 `--claude-path` 指定；提示 `claude rm <短 id>` 时写明它会丢掉这条对话保存的全部启动选项。

## 13. 已经定下来的事

1. **远程会话在哪个目录工作**（用户 2026-12-19）：在近 30 天电脑上运行过 Claude Code 的目录里选一个，和电脑一样。
2. **「最大权限」指什么**（用户 2026-12-19）：和电脑一样，也就是跟随电脑前配置的 `auto` 模式。
3. **电脑前怎么参与同一个对话**（用户 2026-12-19，在验证更正之后重新选）：共用后台会话。能同时用，电脑前是真正的终端界面。

## 14. 留给施工者决定

- 文件内部的具体拆分与函数命名，只要守住 6.2 的模块边界和 3.1 的第 3 条约束。
- 测试用例的写法与断言细节。
- HUD 前缀的具体措辞。
- 日志格式（审计日志的字段除外）。
- 错误消息的措辞（错误码的取值要和 6.7 一致）。
- 选择器在终端里的具体排版。
- 会话记录解析对各类行的容错方式，只要 6.5 表里的映射成立。
