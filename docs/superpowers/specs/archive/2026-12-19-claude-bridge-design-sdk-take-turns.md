# claude-bridge 设计：用 Rokid Glasses 2 语音遥控电脑上的 Claude Code

- 日期：2026-12-19（当日第二版：按用户要求把「眼镜上逐条审批」改为「与电脑前完全同权限、同配置」）
- 状态：终稿，已过两轮独立审阅（2026-12-19），待用户确认
- 当日验证后更新：用户已回答第 13 节第 1、2 问，答案记在该节。后台会话的验证结果见 `docs/spike-background-sessions-2026-12-19.md`，第 3、5、9、11、13 节据此更新。
- **更正（当日稍后）**：验证记录的第一版有三条结论是错的，已在记录里更正。实际是：`claude attach` 之后在终端里输入，写进同一个后台会话；普通对话不能被接入，但退出后可以转成后台会话；终端里 `claude --resume` 不换会话 id。第 13 节第 3 问需要用户重新选择，选定后本文再做一次完整修订。本文第 6 节仍然按「Agent SDK 加轮流使用」写的。
- 占位符（2026-12-25，仓库公开之前）：电脑的局域网地址写作 `192.168.1.x` 和 `<电脑地址>`
- 工程位置：`E:\Rokid\claude-bridge\`（独立于 `docs/`、`notes/`、`_tools/`，不影响知识库工具）
- 相关知识库资料：`notes/18-forum-synthesis.md`（真机避坑）、`notes/_forum-qa/extra-06.md`（2026-12-19 新帖提炼）、`docs/aiui/latest/zh/`（AIUI 官方文档镜像）

## 1. 目的

用户戴着 Rokid Glasses 2，人不在电脑前时，用语音给电脑上的 Claude Code 下指令，在眼镜 HUD 上看它在做什么和最终回复，能随时打断。目标场景是在家或办公室里走动时继续手头的编码任务。

**核心要求（用户 2026-12-19 明确提出）**：通过眼镜控制的是一个「最大权限」的 Claude Code，就像在电脑前操作一样。远程会话的权限模式、插件、hooks、MCP 服务器、CLAUDE.md 都与在电脑前使用时完全相同，中继不因为它来自眼镜而降权。与电脑前的区别只有三点：输入是语音转写的文字而不是键盘输入；输出显示在 480×352 的单绿屏上；需要用户点选的提问改为写在回复里、由用户用语音回答。

## 2. 目标、非目标、反目标

### 2.1 目标（v1 = M0–M4）

| 编号 | 目标 |
| --- | --- |
| G1 | 眼镜上说出指令，看到转写文字，确认后发给 Claude Code |
| G2 | 眼镜上看到 Claude 正在做什么（每步一行摘要、已运行多久）和本轮最终回复 |
| G3 | 远程会话与电脑前的 Claude Code 同权限、同配置：同样的权限模式，加载同样的插件、hooks、MCP 服务器和 CLAUDE.md，子任务不禁用 |
| G4 | 能在眼镜上打断正在执行的任务 |
| G5 | 断线、退出智能体、中继重启之后能继续同一个 Claude Code 会话 |
| G6 | 输入防护：连接必须带 token；指令必须先看到转写再发送，误识别、误触不会直接变成指令 |

M5 追加目标：眼镜桌面常驻状态小组件（HUD Widget）。

### 2.2 非目标（v1 不做）

- 在眼镜上逐条审批工具调用（第一版草案的设计，用户要求不做）。
- 出门在外、跨网络使用；把中继暴露到公网。
- 语音朗读回复（TTS）。
- 多个用户、多台电脑、多个并行会话。
- 在眼镜上编辑文字、看代码差异、看图片。
- 手机 App、CXR-L / CXR-M / 裸机路线。
- 流式逐字输出到眼镜（v1 只在每轮结束时发最终回复）。

### 2.3 反目标（即使功能跑通也算失败）

- 眼镜端发出的指令没有经过 token 鉴权就能到达 Claude Code。
- token、接入点密钥出现在日志、文档或聊天记录里。
- 中继修改用户的权限设置文件，或替用户放宽平台在任何模式下都不会自动批准的操作。
- 一次误触或一次误识别未经确认就变成发给 Claude Code 的指令。

## 3. 已核实的事实与约束

### 3.1 电脑端（2026-12-19 实测与查文档）

| 事实 | 来源 |
| --- | --- |
| Windows 11 Pro 10.0.22621；Node v24.16.0；npm 12.2.3；git 2.56.1.windows.1 | 本机 |
| Node v24.16.0 能直接运行 `.ts`（本机实测 `ts-probe.ts` 输出正常）。限制：只支持可擦除语法（不能写 `enum`、参数属性）；`import` 必须带 `.ts` 后缀；类型导入必须写 `type`；不支持 `.tsx`；ESM 需 `"type": "module"`；运行时不做类型检查 | Node 24 文档 `Modules: TypeScript > Type stripping` |
| Claude Code CLI 2.1.353；`--input-format`、`--output-format`、`--include-partial-messages`、`--permission-mode`、`--permission-prompt-tool`、`--resume`、`--allowedTools` 均在 | `claude --version`、`claude --help` |
| Agent SDK `@anthropic-ai/claude-agent-sdk` 最新 0.3.353，要求 Node >= 18.14.0；文档写 SDK v0.3.257 绑定 Claude Code v2.1.257，据此 0.3.353 应绑定 2.1.353（装好后核对） | npm registry、Agent SDK 文档 |
| SDK（V1 接口）：`query({ prompt, options })`；流式输入把 `prompt` 换成产出 `SDKUserMessage` 的异步生成器；`canUseTool(toolName, input, { signal, suggestions })` 返回 `{ behavior: "allow", updatedInput }` 或 `{ behavior: "deny", message }`；`interrupt()` 仅流式输入可用；`resume: <session_id>`；`session_id` 在每条消息上都有；`systemPrompt: { type: "preset", preset: "claude_code", append }`；`includePartialMessages`；`cwd`；`env` 不设则子进程继承中继的环境，设了则整体替换 | Agent SDK 文档（TypeScript） |
| `settingSources` 省略时加载与 CLI 相同的文件配置（user、project、local）；`permissionMode` 省略时跟随配置文件里的 `permissions.defaultMode`，都没有才是 `default` | Agent SDK 文档 `typescript` |
| 权限模式：`default`（需要批准且无允许规则的调用进 `canUseTool`，没有回调即拒绝）、`acceptEdits`、`plan`、`dontAsk`、`auto`（由模型分类器逐个审核 shell 命令、网络请求等操作）、`bypassPermissions`（不询问直接运行，少数任何模式都不会自动批准的调用仍进 `canUseTool`） | Agent SDK 文档 `permissions`、`agent-loop` |
| `AskUserQuestion` 以及声明了需要用户交互的 MCP 工具，在任何模式下都会落到 `canUseTool`，即使有允许规则；`dontAsk` 模式下直接拒绝 | Agent SDK 文档 `permissions` |
| `ws` 最新 8.23.4 | npm registry |
| 电脑当前网络：以太网 `192.168.1.x/24`（另有 WSL `172.21.112.1/20`、Hyper-V `172.22.32.1/20` 虚拟网卡） | `Get-NetIPAddress` |
| 代理 `HTTP_PROXY`、`HTTPS_PROXY` = `http://127.0.0.1:10808` 设在用户级环境变量，普通终端启动的进程会继承 | 环境变量 |
| **用户在电脑前的权限配置**：`~/.claude/settings.json` 里 `permissions.defaultMode` 为 `"auto"`，`skipDangerousModePermissionPrompt` 为 `true`；当前这个交互会话的 `permissionMode` 也是 `"auto"`（会话记录里 1056 条都是 `auto`）。也就是说「像在电脑前操作」= `auto` 模式：Claude Code 自己执行绝大多数操作，分类器不放心的操作会在回复里问用户 | `settings.json`（只读了权限相关键）、本会话记录 |
| **模型与接入点配置在 `settings.json` 的 `env` 块里**：`ANTHROPIC_BASE_URL=https://open.bigmodel.cn/api/anthropic`、`ANTHROPIC_AUTH_TOKEN`（密钥）、`ANTHROPIC_MODEL=glm-5.4[1m]` 及一组 `ANTHROPIC_DEFAULT_*_MODEL`。这些变量不在操作系统用户级或机器级环境变量里，是 Claude Code 启动时从配置文件注入的 | `settings.json`（密钥未抄录） |
| 用户配置里还有 `hooks`、`enabledPlugins`（superpowers、caveman、多份 LSP、playwright、feature-dev 等）、`model`、`defaultShell` 等 | 同上 |
| Claude Code 的后台会话（`claude --bg`、`claude attach`、`claude stop`、`claude --bg --resume`）可以被无界面程序驱动和打断，运行在 `auto` 模式并加载用户配置。`claude attach <短 id>` 是完整的终端界面，在接入的终端里输入，写进同一个后台会话；外面发的指令和回复，接入的终端会跟着显示。限制：同一时间只能一个终端接入；眼镜每发一条指令，会话要停掉再唤醒；停止后必须等它完全停止再唤醒，否则会复制出副本 | `docs/spike-background-sessions-2026-12-19.md` 第 3.1–3.3 节（2026-12-19 实测，CLI 2.1.353） |
| 终端里正开着的普通对话接不上。它退出后，`claude --bg --resume <完整 id>` 把它变成后台会话，id 不变，之后可以 `claude attach`。`claude agents --json --all` 的 `status` 能区分执行中（`busy`）、空闲（`idle`）、等用户点选（`waiting`）和已停止（空） | 同上第 3.4、3.6 节 |
| 无界面流式引擎（Agent SDK 底下用的那一个）用 `--resume <完整 id>` 能接续终端里已经退出的对话，会话 id 不变，`permissionMode` 为 `auto`，插件、MCP 服务器、hooks 都在。终端里 `claude --resume <完整 id>` 也是 id 不变 | 同上第 3.5 节 |
| `--append-system-prompt` 存在，但系统提示在一个对话里只记录一次，续写时追加的文字不生效 | 同上第 3.7 节；`claude --help` 的 `--system-prompt-snapshot` |

**由最后三行得出的约束**：

1. 远程会话要「与电脑前一样」，就必须加载用户配置（不设 `settingSources`），并跟随 `permissions.defaultMode`（不设 `permissionMode`）。
2. 加载了用户配置，Claude Code 启动时就会自己应用 `env` 块，中继不需要、也不应该自己去读那个 `env` 块。这一点要在 M1 探针里用「干净终端环境」验证（见第 9 节）。
3. 中继如果是在一个 Claude Code 会话里被启动的（例如由 Claude 代为运行测试），它的环境里会带着那个会话的 `ANTHROPIC_*` 和会话专属变量，探针必须先把这些去掉，才能模拟普通终端。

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
| A. 官方 Agent SDK（进程内） | 中继在自己的 Node 进程里调 `query()`，流式输入做多轮；打断用 `interrupt()`；续接用 `resume` | 多一个依赖；Claude Code 版本跟 SDK 走。换来不用手写协议解析，出错点少 | **用户选定** |
| B. 无头 CLI + 自写控制协议 | 中继拉起 `claude -p --input-format stream-json --output-format stream-json --verbose`，自己解析流式控制协议 | 只依赖本机 CLI；但协议解析和进程管理都要手写 | 不选 |
| C. 官方 Remote Control | `claude remote-control` + Claude 手机 App 或浏览器 | 零开发，但客户端是手机或浏览器，不是眼镜 | 不选 |
| D. 社区项目 `43/3394` | 眼镜 + Node 中继 + WebSocket + 本地 whisper | 非官方，用户规则排除 | 不选 |

### 4.2 远程会话的权限模式

| 方案 | 效果 | 结论 |
| --- | --- | --- |
| 跟随电脑前配置 | 不设 `permissionMode` 和 `settingSources`：权限模式跟随 `permissions.defaultMode`（本机为 `auto`），加载全部插件、hooks、MCP 服务器和 CLAUDE.md | **选定**（用户要求「像在电脑前操作一样」） |
| 降权 + 眼镜审批 | `permissionMode: "default"`、`settingSources: []`，每个需要权限的调用在眼镜上批准 | 不选（用户明确不要） |
| 完全跳过权限 | 配置 `permissionMode: "bypassPermissions"`：连 `auto` 模式的分类器审核也不要 | 作为配置项保留，默认不用，是否启用由用户定（第 13 节第 2 问） |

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

## 5. 总体结构

```
Rokid Glasses 2                     电脑（Windows，Node.js 24）
┌──────────────────────┐           ┌─────────────────────────────────────┐
│ AIUI 页面（.ink）     │  ws://    │ claude-bridge 中继                   │
│  语音 → 转写 → 确认    │──────────▶│  ├─ WebSocket 服务（ws，token 鉴权）  │
│  活动行 / 回复显示     │◀──────────│  ├─ 核心（bridge）：会话、轮次、快照    │
│  打断                │  JSON 帧  │  │   （不依赖 ws 和 SDK，可单测）        │
└──────────────────────┘           │  └─ Claude 会话封装 ──▶ @anthropic-ai/ │
                                   │        （ClaudeSession）  claude-agent- │
测试客户端（mock-client.ts）────────▶│                         sdk ──▶ Claude │
                                   │                               Code 子进程│
                                   └─────────────────────────────────────┘
```

- **中继是有状态的服务端**：持有唯一的 Claude Code 会话；眼镜只是瘦客户端。眼镜断线、被双击退出、息屏都不影响电脑上的任务；重新连上后拿到完整快照。
- **只建一个逻辑会话**：v1 一台电脑、一个工作目录、一条会话线。
- **远程会话等于「电脑前的那个 Claude Code」**：同一个配置目录 `~/.claude`，同一套权限与插件。中继只做三件事：把文字指令排进会话、把每步活动和最终回复送出去、响应打断。
- **核心与传输解耦**：`bridge` 只依赖 `ClaudeSession` 接口和事件输出，测试时换成脚本化的假会话，不联网、不调模型。
- **与终端的关系**：还没定。终端里正开着的普通对话接不上；它退出之后可以按会话 id 接续，也可以转成后台会话再接入（已验证，见 3.1）。电脑前怎么参与同一个对话有三条路（共用后台会话、终端和眼镜轮流用、电脑端本地网页），见第 13 节第 3 问。本节以下和第 6 节暂按「Agent SDK 加轮流使用」写。

## 6. 电脑端详细设计（M1 要建的部分）

### 6.1 语言、运行与依赖

- 全工程 TypeScript。Node 直接运行 `.ts`，不设编译步骤；只用可擦除语法。
- 类型检查单独跑 `tsc --noEmit`；测试用 Node 自带的 `node --test`。
- `package.json`：`"type": "module"`。
- 依赖：
  - 运行：`@anthropic-ai/claude-agent-sdk`、`ws`
  - 开发：`typescript`、`@types/node`、`@types/ws`
- `tsconfig.json` 要点：`module` / `moduleResolution` 用 Node 的 Next 系设置、`allowImportingTsExtensions`、`verbatimModuleSyntax`、`erasableSyntaxOnly`、`noEmit`。

### 6.2 目录结构

```
claude-bridge/
├─ package.json
├─ tsconfig.json
├─ .gitignore                 # node_modules/、.claude-bridge/、glasses/**/config.js
├─ README.md
├─ bridge.config.example.json
├─ docs/superpowers/specs/2026-12-19-claude-bridge-design.md   # 本文
├─ docs/m1-spike.md           # M1 第一步的协议探针记录
├─ src/
│  ├─ protocol.ts             # 消息类型、校验、常量
│  ├─ config.ts               # 配置读取与优先级
│  ├─ bridge.ts               # 核心：会话、轮次、快照、事件分发
│  ├─ relay.ts                # WebSocket 服务、鉴权、客户端管理、帧路由
│  ├─ claude/session.ts       # ClaudeSession 接口与事件类型
│  ├─ claude/child-env.ts     # 给子进程的环境：清理当前会话专属变量
│  ├─ claude/sdk-session.ts   # 基于 Agent SDK 的实现
│  ├─ claude/fake-session.ts  # 测试用脚本化假会话
│  ├─ store.ts                # state.json 与 audit.jsonl
│  └─ main.ts                 # 入口
├─ client/
│  └─ mock-client.ts          # 模拟眼镜的脚本化客户端
└─ test/
   ├─ protocol.test.ts
   ├─ bridge.test.ts          # 核心 + 假会话
   ├─ relay.test.ts           # 真 WebSocket + 假会话
   └─ live.test.ts            # 真 SDK + 真 Claude（显式开启才跑）
glasses/                      # M2 起才建：AIUI 工程
```

工程内 `git init`，不自动提交（用户要求时才提交）。

### 6.3 配置

优先级：命令行参数 > 环境变量 `CLAUDE_BRIDGE_*` > `bridge.config.json` > 默认值。

| 键 | 默认 | 说明 |
| --- | --- | --- |
| `host` | `0.0.0.0` | 监听地址。启动时列出所有非回环 IPv4，供用户给眼镜配置 |
| `port` | `8787` | 监听端口 |
| `token` | 无则每次启动随机生成并打印 | 客户端鉴权令牌；眼镜端要固定令牌时用 `npm run token` 生成一次写进配置 |
| `cwd` | **必填** | 远程 Claude Code 会话的工作目录 |
| `permissionMode` | `settings` | `settings`：不传该选项，跟随配置文件的 `permissions.defaultMode`（本机为 `auto`）；也可显式填 `auto`、`default`、`acceptEdits`、`plan`、`bypassPermissions` |
| `idleTimeoutMs` | `1800000` | 无指令多久后关闭 Claude 会话（保留会话 ID 供续接） |
| `stateDir` | `<工程>/.claude-bridge` | `state.json`、`audit.jsonl` 所在目录 |

启动时打印（终端）：监听地址列表、端口、工作目录、生效的权限模式来源、令牌本身（仅在未配置时）。

### 6.4 Claude 会话封装

**接口**（`src/claude/session.ts`）：

```ts
export type ClaudeEvent =
  | { type: "session"; sessionId: string; resumed: boolean }
  | { type: "activity"; source: "main" | "subagent"; kind: "text" | "tool"; tool?: string; text: string }
  | { type: "turn_end"; status: "ok" | "interrupted" | "error"; reply?: string; error?: string }
  | { type: "fatal"; error: string };

export interface ClaudeSession {
  send(text: string): void;          // 排入一轮用户消息
  interrupt(): Promise<void>;
  close(): Promise<void>;            // 正常收尾，之后可凭 session id 续接
  readonly events: AsyncIterable<ClaudeEvent>;
}
```

**SDK 实现**（`sdk-session.ts`）：

- `prompt` 传入一个队列式异步生成器：有消息就产出 `{ type: "user", message: { role: "user", content: text }, parent_tool_use_id: null }`，没有就等待，`close()` 时结束。
- `options`：
  - `cwd`：配置的工作目录。
  - `resume`：仅当状态文件里有同一 `cwd` 的会话 ID 时传入。
  - 不设 `permissionMode`（除非配置里显式给了）、不设 `settingSources`：于是与命令行启动完全一致，加载 user / project / local 配置，权限模式跟随 `permissions.defaultMode`，`env` 块由 Claude Code 自己应用。
  - 不设 `allowedTools`、`disallowedTools`：工具可用性与电脑前一致。
  - `systemPrompt: { type: "preset", preset: "claude_code", append: HUD_PROMPT }`，`HUD_PROMPT` 见下。
  - `canUseTool`：只做兜底拒绝，见 6.5。
  - `includePartialMessages: false`。
  - `env`：`sanitizeChildEnv(process.env)`。当配置了 `permissionMode: "bypassPermissions"` 时按文档要求由 SDK 自行传相应参数，探针里验证。
- 事件映射：
  - 初始化消息里的 `session_id` → `session` 事件；核心负责落盘。初始化消息里的权限模式、模型、MCP 服务器、插件等信息写进审计日志的第一条，用来确认「确实和电脑前一样」。
  - 助手消息里的内容块 → `activity` 事件，分两种：`tool_use` 块是 `kind: "tool"`（工具名 + 一行摘要；`Bash` 的摘要取命令的第一行并截到 60 字符），文本块是 `kind: "text"`（Claude 说的话，例如「动手前的一句话说明」，截到一行 60 字符）。主会话的消息 `source: "main"`；带 `parent_tool_use_id` 的子任务内部消息 `source: "subagent"`。都只供了解进度，不用于审批。
  - 活动行限速：一轮里每 2 秒最多向客户端发 1 条 `activity`；期间新到的只保留最新一条，到窗口开启时再发。快照里的 `lastActivity` 始终是最新一条。
  - 每轮的 `result` 消息 → `turn_end`：`subtype === "success"` 且非错误为 `ok`，回复取 `result` 字段的文本，为空时取本轮助手消息里的文本块拼接，仍为空则不带 `reply`；被打断为 `interrupted`；其余为 `error` 并带错误文本。
  - 迭代器意外结束或子进程退出 → `fatal`。

**HUD_PROMPT**（追加到 Claude Code 预设系统提示之后；原文大致如下，施工时可微调措辞）：

```
用户正在通过 Rokid Glasses 2 智能眼镜遥控你。他的消息来自语音识别，可能有识别错误；
他只能在 480×352 的单绿色小屏幕上看文字，一屏约 280 字。请遵守：
1. 最终回复用用户的语言，纯文本，尽量不超过 300 字；不用表格和 Markdown 代码块，除非用户明确要求。
2. 不要使用 AskUserQuestion（用户在小屏上无法点选）。需要用户确认或选择时，把问题写成一句话
   放进最终回复，等用户下一轮回答。
3. 你执行的每一步，用户只能看到一行摘要；动手之前先用一句话说明你要做什么。
4. 用户的指令如果有明显的识别错误或歧义，先问清楚再做。
```

### 6.5 权限与安全

**权限**：中继不改变 Claude Code 的权限。会话用哪个权限模式、加载哪些插件，完全由用户配置决定（本机为 `auto`）。

**`canUseTool` 的处理**（到达这个回调的调用，都是平台不会自动执行的）：

| 到达回调的调用 | 处理 | 返回给 Claude 的消息 |
| --- | --- | --- |
| `AskUserQuestion`，或声明了需要用户交互的 MCP 工具 | 拒绝 | 「用户在眼镜端无法点选。请把需要确认的内容写成一句话放进最终回复，等用户下一轮回答。」 |
| 其他（`auto` 的确认若落到回调，或显式配置 `bypassPermissions` 时） | 按下面的「语音确认」后备处理；后备未启用时拒绝 | 未启用后备时：「此操作无法从眼镜端批准。请换一种做法，或提示用户到电脑前处理。」 |

`auto` 模式下分类器不放心的操作，Claude 按它平时的方式在回复里问用户；这个回复照常显示在眼镜上，用户用语音回答即可，不需要专门的审批流程。

**后备（仅当探针第 6 问的答案是「这类操作落到 `canUseTool`」时才做）**：那意味着在 SDK 会话里，分类器要求用户确认的调用会挂起等回调。此时不能一律拒绝（否则用户语音答了「可以」，Claude 重试还会被拦，眼镜端永远放行不了），也不能用 `setPermissionMode` 临时提权（那会超出用户在电脑前的权限）。做法是「语音确认」：

1. 回调到达 → 核心进入 `phase: "waiting_answer"`，向客户端发 `question` 消息（`requestId`、`title`、`body`），快照的 `state.question` 同步更新。`title` / `body` 的内容就是工具名加一行摘要；`Bash` 显示完整命令（超过 200 字符时不等待回答，直接拒绝并提示到电脑前处理）。
2. 用户在眼镜上轻触「说话」，说出的下一句作为 `prompt` 发来。中继把它当作对这个问题的回答：去掉首尾空白和标点后，等于「可以 / 好的 / 好 / 行 / 同意 / 确认 / 确定 / 执行 / 是 / 没问题 / yes / ok」之一（允许后面带语气词）→ 回调返回允许，用原输入；其他任何内容 → 回调返回拒绝，消息就是用户的原话，让 Claude 按用户的意见调整。
3. 10 分钟没有回答 → 拒绝（「用户没有回答」）。用户打断 → 拒绝（「已被用户打断」）。
4. 回答发出后会话继续，`phase` 回到 `working`。`waiting_answer` 期间来的 `prompt` 都按回答处理，不当作新指令。

这条后备只是把「电脑前在对话里确认」搬到语音上，不增加任何权限。探针确认走的是「回复里问用户」时，这部分不建，协议里也不出现 `question` 和 `waiting_answer`。

**这条通道的真实风险**：中继是一个能驱动「与电脑前同权限的 Claude Code」的局域网入口。拿到 token 的人就能让它在电脑上做事。所以：

- token 至少 32 字节随机数（`npm run token` 生成 64 位十六进制）；比较时先各自做 SHA-256 再用 `crypto.timingSafeEqual`。
- 连接后 5 秒内第一帧必须是 `hello` 且 token 正确，否则以关闭码 4401 断开。鉴权失败的连接不进入任何业务逻辑，并记审计日志（只记来源地址和时间）。
- token 和环境变量里的密钥不写任何日志。
- 入站帧上限 16 KiB（`ws` 的 `maxPayload`）；`prompt.text` 去首尾空白后 1–2000 字符。
- 同一客户端两次 `prompt` 间隔至少 1 秒；相同 `id` 的 `prompt` 60 秒内只处理一次。
- 任务进行中收到 `prompt` → 返回错误 `busy`，不排队（要换指令先打断）。
- 眼镜端「确认再发」是语音输入唯一的闸门（见 7.3 的安全不变量）。
- v1 只在可信的家用或办公网络使用；`ws://` 是明文。

### 6.6 通信协议

WebSocket 上每个文本帧是一个 JSON 对象，都带 `"v": 1`。未知字段忽略，未知 `type` 回错误。字段校验失败 → 关闭码 4402。

**客户端 → 中继**

| type | 字段 | 含义 |
| --- | --- | --- |
| `hello` | `token`、`client`（`"glasses"` / `"mock"` / `"other"`） | 必须是第一帧 |
| `prompt` | `id`、`text` | 发起一轮用户消息 |
| `interrupt` | — | 打断当前轮次 |
| `ping` | `nonce` | 探活 |

**中继 → 客户端**

| type | 字段 | 含义 |
| --- | --- | --- |
| `welcome` | `state`、`session`（`active`、`resumed`、`permissionMode`、`model`）、`server`（`version`、`cwd`） | 鉴权通过后立即发送，含完整快照 |
| `state` | `state` | 状态变化时广播。`state` 含 `phase`（`idle` / `working`；仅后备方案多一个 `waiting_answer`）、`turn`、`turnElapsedMs`、`lastActivity`、`lastReply` |
| `activity` | `source`（`main` / `subagent`）、`kind`（`text` / `tool`）、`tool`、`text` | Claude 的一句话或一步工具调用；已限速，见 6.4 |
| `question`（仅后备） | `requestId`、`title`、`body` | 仅当探针第 6 问为「落到 `canUseTool`」时才有，见 6.5 的后备 |
| `reply` | `turn`、`text`、`truncated` | 本轮最终回复；超过 600 字符截断并标 `truncated: true`，全文在审计日志里 |
| `turn_end` | `turn`、`status`（`ok` / `interrupted` / `error`）、`error` | 一轮结束 |
| `error` | `code`、`message`、`refId` | 请求处理失败（`busy`、`bad_request`、`rate_limited`…） |
| `pong` | `nonce` | 应答 `ping` |

### 6.7 状态与持久化（`store.ts`）

- `state.json`：`{ cwd, sessionId, savedAt, turnInProgress }`。
  - 拿到 `session_id` 后立即写入；每轮开始置 `turnInProgress: true`，结束置 `false`。
  - 中继启动时若发现 `turnInProgress: true`，说明上次在任务中途退出：在快照的 `lastReply` 里放一条提示「中继重启，上一次任务已中断」，并照常允许凭会话 ID 续接。
- `audit.jsonl`：每行一条 JSON，记录时间、方向、类型、要点（指令原文、每步活动、每轮结果、鉴权失败的来源地址）。超过 5 MB 轮转为 `audit.jsonl.1`。不记录 token 与任何环境变量。
- 两者都在 `stateDir`，已加入 `.gitignore`。

### 6.8 生命周期与错误处理

- **懒启动**：中继启动不创建 Claude 会话；第一条 `prompt` 到达才启动。
- **续接**：启动会话时状态文件里有同一 `cwd` 的会话 ID 就传 `resume`。续接失败（会话 ID 失效）→ 记日志，清掉 ID，以新会话重试一次。
- **空闲回收**：`idleTimeoutMs` 内没有新指令 → `close()` 会话；下一条指令再按上一条规则启动。
- **客户端断开**：不影响 Claude 会话；期间的状态变化进入快照，重连时由 `welcome` 带回。内存里保留最近 3 条回复供快照使用。
- **打断**：`working` 时收到 `interrupt` → 调 `session.interrupt()`。空闲时收到 → 忽略。
- **会话崩溃**（`fatal`）：置为 `idle`，丢弃当前会话对象，保留会话 ID；广播 `turn_end`（`status: "error"`）；下一条指令重新启动并续接。
- **正常退出**（Ctrl+C）：有任务在跑先打断，`close()` 会话，最多等 5 秒，然后关闭所有连接并退出。
- **心跳**：中继不主动断开沉默的连接（AIUI 运行时是否自动应答协议级 ping 未知）。客户端可发应用层 `ping` 自行探活。

### 6.9 模拟眼镜的测试客户端（`client/mock-client.ts`）

命令行指定地址、token 和场景名。场景是脚本化的：

1. 连接、`hello`，校验收到 `welcome`。
2. 发第 1 条指令（只读任务），等待 `turn_end`（`ok`）和 `reply`。
3. 发第 2 条指令（要在临时目录里创建一个文件），期间应收到 `activity`；结束后确认文件确实被创建——证明远程会话和电脑前一样直接执行、不需要审批。
4. 发第 3 条指令（长任务），几秒后发 `interrupt`，确认 `turn_end` 为 `interrupted`。
5. 断开再重连，确认 `welcome` 里的快照与当前状态一致。

每一步核对预期消息序列，全部符合退出码 0，否则打印差异、退出码 1。同一个客户端既对着假会话跑（自动测试），也对着真 SDK 跑（显式开启）。

## 7. 眼镜端设计（M2–M4；以真机探针结果为准）

### 7.1 工程与地址配置

- AIUI 工程放 `claude-bridge/glasses/`：`app.json`（单页 `pages/index/index`，权限 `RECORD_AUDIO`）、`AGENTS.md`、`pages/index/index.ink`、`src/config.js`、`src/protocol.js`。`protocol.js` 的消息类型与电脑端 `protocol.ts` 一一对应。
- **地址固定**：在路由器上给电脑做 DHCP 保留（地址固定，下面记作 `<电脑地址>`），把 `ws://<电脑地址>:8787` 和一次生成的固定 token 写进眼镜端 `config.js`。真实 `config.js` 不入库，仓库里放 `config.example.js`。
- 交付走官方路径：AIUI Studio 导入 → 构建与提审 → AIX 打包 → Rokid AI App「设置 → 开发者 → AIUI → 更新眼镜资源包」→ 「乐奇，打开 <名称>」。原因见 3.2（ASR 依赖手机 App 账号态）。`aix` CLI + 有线 ADB 只用于快速看界面。

### 7.2 页面状态机

```
disconnected ──连接成功──▶ idle ──轻触──▶ listening ──识别结束──▶ confirm ──轻触──▶ sending ──▶ working
    ▲                      ▲  │                │                     │  │                    │
    │                      │  │◀──没听到声音────┘                     │  └─上滑：取消──────────┘│
    │                      │  └────────上滑：取消─────────────────────┘                        │
    │                      │                        ▲                     下滑：重说              │
    │                      └──轻触：回到空闲── reply ◀─────────────────────轮次结束────────────┘
    │                                                │
    └──────────────连接断开───────────────────────────┘
```

`working` 期间轻触 = 打断。`reply` 是 Claude 的最终回复；如果回复里是 Claude 在问用户问题（`auto` 模式下分类器不放心的操作），照常读完，再轻触「说话」用语音回答。

仅后备方案多一个状态 `waiting_answer`：屏幕与「回复里带问题」一样，标题改为「Claude 在等你确认」，下面显示它要做的操作；轻触「说话」回答，肯定则执行，否则按你的意见调整。

**各状态的屏幕**（480×352，单绿；示意）：

```
idle                      confirm                        working
┌────────────────────┐   ┌────────────────────┐         ┌────────────────────┐
│ Claude 桥 · 已连接  │   │ 要发送：            │         │ 运行中 · 12 秒      │
│ 空闲                │   │ “帮我看看 README    │         │ ▸ Bash: npm test    │
│                    │   │  有没有错别字，改掉” │         │                    │
│                    │   │                    │         │                    │
│ 轻触  说话          │   │ 轻触 发送           │         │ 轻触  打断          │
└────────────────────┘   │ 下滑 重说 上滑 取消  │         └────────────────────┘
                         └────────────────────┘
listening                          reply
┌────────────────────┐            ┌────────────────────┐   ┌────────────────────┐
│ 正在听…             │            │ 回复 · 1/2          │   │ 连接断开            │
│                    │            │ 测试 12 个，1 个失败 │   │ 3 秒后重试          │
│                    │            │ 在 test_parse.py。   │   │ ws://<电脑地址>     │
│                    │            │ 要我修吗？           │   │                    │
│ 轻触  结束          │            │ 上滑/下滑 翻页      │   │ 轻触 立即重试       │
└────────────────────┘            │ 轻触 说话/回到空闲   │   └────────────────────┘
                                  └────────────────────┘
```

### 7.3 输入映射（M2 第一步用真机键序校准后才能定稿）

| 状态 | 轻触 | 下滑 | 上滑 |
| --- | --- | --- | --- |
| `idle` | 开始听 | — | — |
| `listening` | 结束并识别 | 取消 | 取消 |
| `confirm` | 发送 | 重说 | 取消 |
| `sending` / `working` | 打断 | — | — |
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

- 入口：`idle` 轻触后创建识别器并 `start()`（满足「必须由用户交互触发」）。
- 配置：`lang = 'zh-CN'`、`continuous = false`、`interimResults = false`、`maxAlternatives = 1`。
- 兜底：10 秒超时按空结果处理；`onend` 时仍在听按空结果处理；`onerror` 按错误码给出提示（`not-allowed` / `service-not-allowed` → 麦克风权限；`network` → 网络异常；`audio-capture` → 麦克风被占用；其他 → 识别失败）；空结果回到 `idle` 并提示「没听到，请再说」；`onHide` / `onUnload` 中止识别；回调带代次校验。
- 转写先上屏（`confirm`），用户确认后才发 `prompt`。这是语音输入下唯一能挡住识别错误的一道关，相当于在电脑前「看清自己敲的字再回车」；远程会话权限与电脑前相同，所以这道关默认保留。眼镜端 `config.js` 里有 `confirmBeforeSend`（默认 `true`），设为 `false` 时听完直接发。
- 转写里的英文标识符容易错，所以 `confirm` 状态必须能一眼看全，超出一屏时缩小字号或分成两页。
- 路径 B（对话层路由）作为 A 在真机上不可用或体验太差时的后备。

### 7.5 显示

- 按 `notes/18` §1.1：写死 `px`，不用百分比和视口单位；纯黑底；只用 `#40ff5e` 的透明度阶梯分层；状态用形状加文字双编码；长文本在 JS 里按像素宽预折行；每页控制在约 280 字符以内，列表不用多个 `ink:for`。
- 活动行只显示最近一条（Claude 的一句话，或工具名 + 摘要；子任务里的步骤带「子任务」前缀），上方是已运行时间；完整过程在电脑上的审计日志里。
- `setData` 只在内容变化时调用；计时（已运行秒数）每秒最多一次 `setData`。

### 7.6 连接管理

- 启动即连接；`onNetworkStatus` 变化或连接关闭 → 指数退避重连（1、2、4、8、16、30 秒封顶）；每次连上后以 `welcome` 快照覆盖本地状态。
- 应用层 `ping` 每 20 秒一次，10 秒没收到 `pong` 视为断开并重连。
- `onUnload` 关闭连接；重进页面重新连接，任务状态不丢（在中继上）。

## 8. HUD Widget（M5，排在 M4 之后）

- **常驻 `1x2` 状态条**：作为中继的另一个独立客户端，在 `onAttach()` 时连接、`onDetach()` 时暂停，显示两态：`idle`（「Claude · 空闲」）与 `working`（「Claude · 运行中 12 秒 ▸ Bash: npm test」）。任务结束回到空闲时用形状加短促闪烁提醒一次。
- **`overlay` 进度层**：页面在任务进行中用 `window.open('widgets/progress/index', '_widget')` 打开，轮次结束 `window.close()`。
- 做之前先在真机验证四件事：Widget 实际尺寸与 `interactive`；Widget 里 `WebSocket` 是否可用（不可用则退成 `onAttach()` 后定时 `fetch` 轮询一个 HTTP 状态接口）；点按能否进入完整页面；论坛没有 Glasses 2 的 Widget 实测帖可参考。
- 智能体被退出后页面脚本不再运行，只能靠常驻 Widget 自己的连接显示状态。

## 9. 测试策略

| 层次 | 内容 | 是否联网 / 调模型 |
| --- | --- | --- |
| 类型检查 | `tsc --noEmit` | 否 |
| 单元测试 | 协议校验；子进程环境的清理；配置优先级；活动行的摘要与截断（启用后备时再加肯定回答的匹配） | 否 |
| 核心测试 | 用假会话驱动 `bridge`：3 轮对话、活动行转发与限速（文本块、工具块、子任务）、打断、任务中发指令被拒、重复 `id`、会话崩溃后重启并续接、启动时发现未完成的轮次；启用后备时再加「语音确认」的肯定 / 否定 / 超时 / 打断 | 否 |
| 端到端测试 | 真 WebSocket 服务（临时端口）+ 假会话 + `mock-client.ts`：错误 token 被断开、首帧不是 `hello`、断线重连拿到一致快照、两个客户端同时在线都收到同样的消息 | 否 |
| 实测（显式开启） | 真 SDK + 真 Claude，在临时目录里跑 6.9 的场景；断言文件确实被创建、打断确实生效 | 是，消耗模型额度 |

M1 的第一步是一次协议探针，结果写进 `docs/m1-spike.md`。探针必须在「干净终端环境」下跑：把中继进程环境里的 `ANTHROPIC_*`、`CLAUDECODE`、`CLAUDE_CODE_*`（保留 `CLAUDE_CODE_GIT_BASH_PATH`）都去掉，模拟用户从普通终端启动中继。要回答的问题：

1. 不设 `permissionMode` 和 `settingSources` 时，会话是否确实运行在 `auto` 模式？初始化消息里是否能看到与电脑前相同的插件、hooks、MCP 服务器和 CLAUDE.md 已加载？
2. 仅靠用户配置（中继环境里没有 `ANTHROPIC_*`）能否正常鉴权和调用？也就是配置文件的 `env` 块是否被子进程自行应用。
3. 流式输入下每轮是否以一条 `result` 消息结束，且子进程在两轮之间保持可用？
4. 空闲 10 分钟后下一轮是否正常？
5. 中继重启后 `resume` 是否接上？
6. `AskUserQuestion` 是否进 `canUseTool`？`auto` 模式下分类器不放心的操作，Claude 是在回复里问用户，还是会话会挂起等待？
7. 配置 `permissionMode: "bypassPermissions"` 时 SDK 是否需要额外参数才能启动？少数任何模式都不会自动批准的操作是否进 `canUseTool`？（仅在用户选择该模式时才需要回答。）
8. 接续一条由终端里的 Claude Code 创建、已经退出的对话：SDK 的 `resume` 是否在同一个会话 id 下继续？本机 CLI 2.1.353 的流式模式已经验证可行（见 `docs/spike-background-sessions-2026-12-19.md` 第 3.5 节），SDK 自带的 CLI 版本要再确认一次。
9. 中继创建的会话，用户在终端里用 `claude --resume <完整 id>` 能否接着写？（本机 CLI 2.1.353 的终端续写已验证 id 不变，见验证记录第 3.5 节；SDK 创建的会话还要实测。）

任何一项不符合预期，先改设计再继续。

## 10. 里程碑与验收标准

| 里程碑 | 内容 | 验收 |
| --- | --- | --- |
| M1 | 电脑端：协议、核心、中继、假会话、mock 客户端、测试、README | `npm run typecheck`、`npm test` 全绿；实测场景全绿；`docs/m1-spike.md` 各问题都有答案 |
| M0 | 同网：眼镜连到 `192.168.1.x`，防火墙放行，地址固定 | 中继日志里看到来自眼镜的连接；记下 `onNetworkStatus` 的 `transport` |
| M2 | AIUI 页面上真机：探针 + 最小页面 | 真机键序记录在案且输入映射定稿；`ws://` 可达；ASR 转写上屏；断线自动重连 |
| M3 | 完整语音回路 | 真机上走通「说 → 确认 → 执行 → 回复」「打断」「回答 Claude 的提问」各 5 次无卡死 |
| M4 | 加固：重连、token、超时、异常提示、README | 断网、息屏、退出重进、中继重启四种情况下状态都能恢复 |
| M5 | HUD Widget | 常驻状态条两态正确；进行中的叠加层能开关 |

先做 M1（不依赖眼镜），再做 M0、M2。

## 11. 风险与未决项

| 风险 | 影响 | 对策 |
| --- | --- | --- |
| 中继是驱动「与电脑前同权限的 Claude Code」的局域网入口 | token 泄露等于把电脑交给局域网内的人 | 强随机 token、首帧鉴权、密钥不落日志；v1 只在可信网络；以后要出门用再上 `wss://` |
| 语音识别对文件名、英文标识符不准，而远程会话权限很大 | 一句识别错的指令被直接执行 | 确认再发（默认开）；HUD_PROMPT 要求有歧义先问；一键打断；每步活动行可见 |
| SDK 0.3.353 绑定的 CLI 与自定义接入点（BigModel 兼容端点）配合有问题 | 远程会话调不通 | M1 第一步探针；不通则改用方案 B |
| 配置文件的 `env` 块不会被子进程自行应用 | 从普通终端启动时远程会话没有接入点 | 探针第 2 问；若不成立，中继再补「读 `env` 块并显式传入」的兜底 |
| 探针发现 `auto` 模式的确认在 SDK 会话里落到 `canUseTool` | 一律拒绝会让眼镜端永远放行不了这类操作 | 按 6.5 的「语音确认」后备实现；不临时提权 |
| `auto` 模式依赖模型分类器，远程会话的行为可能随模型而变 | 偶尔被拦或被问 | 与电脑前一致，不额外处理；记录在 README |
| 流式输入下子进程长时间空闲后的行为未知 | 下一条指令丢失或挂起 | 探针验证；已有 30 分钟空闲回收；异常时 `fatal` → 重启并续接 |
| 选了「终端和眼镜轮流用」 | 不能同时用；用户在电脑前用终端界面时，眼镜这边发不了指令 | 改选「共用后台会话」可以同时用，代价见第 13 节第 3 问 |
| 共用后台会话时，中继靠 CLI 的内部行为驱动（命令输出文字、会话记录格式、`claude agents --json` 的字段） | Claude Code 升级后中继可能失效 | 这些都收在 `ClaudeSession` 的一个实现里；每次都核对命令输出的短 id；失效时退到 Agent SDK 加轮流使用 |
| 真机上 `ws://<局域网地址>` 被运行时限制，或网络走手机代理 | 眼镜连不上中继 | M0 先验证；后备是隧道 + `wss://`（4.4） |
| 镜腿手势键序与论坛说法不一致 | 轻触 / 滑动误判 | M2 第一步抓键序；输入映射集中在一个模块；发送动作的安全不变量 |
| 眼镜端 token 与地址是写死在包里的 | 换网、换 token 要重新打包 | 路由器 DHCP 保留；配置集中在一个文件 |
| 加载全部插件和 hooks 后每一轮更慢、更耗额度 | 体验下降 | 与电脑前一致是用户的明确要求，这里不做取舍；README 里写明这一点 |
| 实测会消耗模型额度 | 费用 | 实测显式开启；默认测试不联网 |

## 12. 我替你做的决定（都可以改）

1. 语言与依赖：全 TypeScript，Node 直接运行；依赖只有 Agent SDK 和 `ws`。
2. 远程会话与电脑前完全同配置：不设 `permissionMode` 和 `settingSources`，跟随 `permissions.defaultMode`（本机 `auto`），加载全部插件、hooks、MCP 服务器和 CLAUDE.md；不禁用子任务。要连 `auto` 的分类器审核也不要，把 `permissionMode` 配成 `bypassPermissions`。
3. 保留「先看转写再发送」（眼镜端 `confirmBeforeSend`，默认 `true`）。理由：远程会话权限与电脑前相同，这是唯一能挡住识别错误的关卡，相当于在电脑前看清自己敲的字再回车。
4. `AskUserQuestion` 和任何模式都不会自动批准的操作，中继一律拒绝并让 Claude 改用文字提问。
5. 数值：端口 8787；空闲回收 30 分钟；回复超过 600 字符截断；`prompt` 上限 2000 字符；帧上限 16 KiB；两次指令至少间隔 1 秒。
6. 一个中继只管一个工作目录、一条会话；任务进行中不接受新指令，要先打断。
7. v1 不做流式逐字输出，只发每步活动行和每轮的最终回复。
8. 地址固定用路由器 DHCP 保留 + 眼镜端写死配置。
9. 工程名 `claude-bridge`，放 `E:\Rokid\claude-bridge\`；工程内 `git init` 但不自动提交。
10. 审计日志记录指令、每步活动和结果，保存在本机。
11. 「发送」只能由无歧义的输入触发；单次轻触分不清时改用两段式确认（第一次轻触进入待确认态，第二次轻触距第一次至少 800ms 且在 3 秒内）。
12. 眼镜上显示 Claude 说的话和子任务里的步骤，不只是工具调用；活动行每 2 秒最多一条、只留最新。理由：权限与电脑前相同，你必须看得到它正在做什么。
13. 如果 `auto` 模式的确认在远程会话里落到审批回调，用「语音确认」解决：你说的下一句是肯定就执行，否则按你的原话拒绝。不临时提权，也不要求你回电脑前。

## 13. 需要你定的事

1. **远程会话在哪个目录工作（`cwd`）？** 已定（用户 2026-12-19）：在近 30 天电脑上运行过 Claude Code 的目录里选一个，和电脑一样。据此要改的地方：中继启动时扫描 `~/.claude/projects/*/*.jsonl`，从每条会话记录里取 `cwd` 和最近修改时间，列出近 30 天的目录（本机当时有 14 个）供选择；配置项 `cwd` 变成可选，不填就出这个列表。

2. **「最大权限」是指和电脑前一样的 `auto` 模式，还是连 `auto` 的审核也不要？** 已定（用户 2026-12-19）：和电脑一样，也就是跟随电脑前配置的 `auto` 模式。`bypassPermissions` 保留为可选配置，默认不用。

3. **电脑前怎么参与同一个对话？** 需要重新选。你 2026-12-19 先选了「终端和眼镜轮流用」，那是按我当时的验证结论做的决定，而那条结论（`claude attach` 只能旁观）后来查明是测试脚本出错，已经更正，见 `docs/spike-background-sessions-2026-12-19.md` 第 0 节。更正后的事实是：你最初的想法，接上同一个对话、电脑和眼镜都能发指令、两边同步，做得到，条件是这个对话是后台会话。三条路：

   | 做法 | 效果 | 代价 |
   | --- | --- | --- |
   | 共用后台会话 | 对话是后台会话。电脑前 `claude attach <短 id>`，就是平时的终端界面；眼镜经中继发指令和打断。两边写同一个会话，接入的终端跟着显示眼镜发的轮次，眼镜也读得到终端里输入的轮次。终端里的普通对话退出后，转成后台会话再接入 | 中继靠 `claude stop`、`claude --bg --resume`、会话记录文件和 `claude agents --json` 驱动，不用 Agent SDK；这些都是 CLI 的内部行为，升级后可能变。眼镜每发一条指令，会话停掉再唤醒，接入的终端闪一下，偶尔会掉线要重新 `claude attach`。同一时间只能一个终端接入。眼镜发指令时如果电脑上正有一轮在跑，中继回「忙」，不打断 |
   | 终端和眼镜轮流用 | 对话在终端和中继之间交接，中继用 Agent SDK | 不能同时用；每次切换要在电脑上多一步 |
   | 电脑端本地网页 | 眼镜和网页同时用中继里的同一个会话 | 多做一个网页；电脑前用网页而不是终端界面 |

## 14. 留给施工者决定

- 文件内部的具体拆分与函数命名，只要守住 6.2 的模块边界。
- 测试用例的写法与断言细节。
- `HUD_PROMPT` 的具体措辞。
- 日志格式（审计日志的字段除外）。
- 错误码的命名，只要与 6.6 列出的一致。
