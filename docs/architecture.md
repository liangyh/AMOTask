# AMOTask 技术方案：选型、架构与功能拆分

> 状态：草案 v0.1（2026-12-12）。待确认的决定见 [§9](#9-待确认的决定)。

## 1. 目标与边界

AMOTask 是一个跨 Windows 和 macOS 的多任务编排平台，要做到五件事：

1. 在 app 里提任务需求，交给本机的 AI agent（Claude Code、Codex 等）处理。
2. 和 agent 的对话、agent 的提问和审批请求，都直接出现在任务项里。
3. 每个任务在独立的分支或 git worktree 里工作。
4. 任务完成后可以选择提交、合并，并清理分支或 worktree。
5. 多人协作：建立组织，多台设备加入工作网络，下达任务时指定由哪台设备执行。

第一版不做的事：云端托管沙箱、内置代码编辑器和浏览器、覆盖几十种 agent、移动端。这些在架构上留了位置（见 §7 的 M4），但不进前三个里程碑。

## 2. 结论

- **不 fork Orca，也不把 Orca 当运行时依赖；自研一个三层架构：App、Host、Hub。** Orca 已经覆盖需求 1–4 和需求 5 的一半（单人多设备），缺的是组织、多用户、任务派发和权限。这些恰好要改它的核心模型，而它的体量让 fork 维护不起（§3）。
- **技术栈统一用 TypeScript：Electron + React 做桌面端，独立的 Node 常驻进程做设备上的执行节点，Node + WebSocket 做组织服务器。** agent 生态（Claude Agent SDK、Codex app-server、ACP）都是 Node 优先，Orca 和 AMO Studio 也都是这套栈，能直接借鉴。
- **新开仓库，不在 AMO Studio 上直接改，但把它验证过的模块搬过来。** 可搬的有 Host 进程模型、协议和事件模型、Codex 和 Claude 的接入、审批和提问模型、远程会话协议。AMO Studio 没有的三块要新做：worktree 生命周期、组织和权限、完整的双平台支持（§3.4）。
- **功能逻辑和视图分离，功能模块只由命令驱动。** 界面只发命令、读状态；桌面界面、命令行、Hub 转来的远程操作、agent 的工具走同一条命令总线；底层按功能拆成互不直接调用的模块（§5.4）。
- **装上就能用，是硬指标。** 单机使用不需要账号、不需要服务器；首次启动自动检测本机的 git、agent 和最近用过的仓库；新建任务只需要起个标题、选项目、选在哪里干活（§5.11）。
- **团队功能不需要另外部署服务器。** Hub 内嵌在应用里：任何一台设备点「创建组织」就成为主机，局域网里的其他设备搜到它、发出申请，批准后加入。团队大了再把 Hub 挪到独立服务器上（§5.7）。
- **跨成员派发有一个要先确认的前提：任务用的是执行设备主人的模型账号。** AMO Studio 做远程会话时的结论是个人订阅不能给别人用。已定（D23）：先支持「派给自己的设备」和「派给团队共享服务器」，派给别人的个人设备默认关闭、设备主人可以打开（§5.8）。

## 3. 底层选择：Orca、AMO Studio 还是自研

### 3.1 Orca 的实际情况

[stablyai/orca](https://github.com/stablyai/orca) 是 MIT 许可的 Electron 应用（Electron 45、React 19、zustand、Tailwind 4、xterm、node-pty、`@anthropic-ai/claude-agent-sdk`），带一个 Node 守护进程 orcad、一套 `orca` 命令行、移动端和一个云端中继。对照五条需求：

| 需求 | Orca 现状 | 差距 |
|---|---|---|
| 1. app 内提任务给本机 agent | 有。创建 worktree 时选 agent，支持三十多种 CLI agent | 以「工作区」为中心，没有独立的任务对象和看板 |
| 2. 对话在任务项里 | 有结构化聊天（Chat UI），含提问卡片和权限审批 | 对话挂在工作区的标签页上，不在任务上 |
| 3. 每任务独立分支/worktree | 有，这是它的核心模型 | 无 |
| 4. 合并、提交、清理 | 有。提交、推送、开 PR、删除 worktree 连带分支、未合并分支保留复查 | 无 |
| 5. 组织、多设备、指定设备执行 | 部分。Remote Orca Server 可以把另一台电脑配对成执行端，创建工作区时用「Run on」选机器 | 没有组织、成员、角色；配对是点对点的，配对链接等于整个运行时的访问权（文档原话是「像密码一样对待」），不适合多人之间互相派任务 |

其他相关事实：

- **体量**：GitHub 语言统计里 TypeScript 约 200 MB，`src/main` 下两百多个模块，每天发版。
- **远程能力是 beta**：官方建议只在 Tailscale 或局域网里用；`orca serve` 的服务化安装还不支持 Windows，Windows 机器当执行端要一直开着桌面窗口。
- **云端中继只负责手机和桌面的配对转发**，不是组织服务器。
- **插件系统是 Alpha**（Host API 1.x）：能列出和创建工作区、启动和恢复 agent、读终端最近 2000 行文本、订阅 agent 状态变化；`agent.listSessions` 明确不给对话内容。

### 3.2 三条路线对比

| | A. fork Orca | B. Orca 当运行时，自己做插件 + Hub | C. 自研三层（推荐） |
|---|---|---|---|
| 做法 | 在 Orca 代码里加组织、任务、派发 | 每台设备装 Orca，自己写一个 Orca 插件做任务板，再写 Hub | App + Host + Hub 全部自己写，借鉴 Orca 的设计和 AMO Studio 的实现 |
| 起步速度 | 快，需求 1–4 现成 | 最快，只写任务板和 Hub | 最慢，需求 1–4 要自己实现 |
| 需求 2（对话在任务里） | 能做，要改聊天模块 | **做不到**：插件拿不到对话内容，用户得跳到 Orca 的聊天标签页 | 能做，是核心设计 |
| 需求 5（组织、派发、权限） | 要改主机身份、工作区归属、配对信任这些核心模型 | Hub 能做，但执行端的信任还是 Orca 的点对点配对 | 从一开始按组织和最小权限设计 |
| 长期维护 | **最重**：每天要合并上游，或者冻结 fork 后自己跟进各 agent CLI 的变化 | 中等：依赖一个 Alpha 阶段的插件接口，用户要装两个软件 | 自己掌控，代码量小 |
| 团队要理解的代码 | 整个 Orca | 插件接口 + 自己的代码 | 只有自己的代码 |

选 C 的理由是：这个项目和 Orca 的差异点（组织、任务、派发、权限）正好是横切核心模型的部分，而和 Orca 相同的部分（worktree 生命周期、agent 对话）是有成熟做法可抄的、范围清楚的工作。

如果只有一两个人开发，并且能接受对话在 Orca 窗口里进行，路线 B 是最快拿到可用原型的办法，可以当作备选。

### 3.3 从 Orca 借什么

只借设计，不借代码：

- **worktree 生命周期**：创建在后台进行、带进度和取消；`.worktreeinclude` 把被 gitignore 的文件（如 `.env`）带进新 worktree；项目级的 setup 脚本；删除时连带分支，git 因为有未合并提交而拒绝删除的分支进「保留分支」清单让人复查。
- **「Run on」**：创建任务时选执行位置，候选项里区分「就绪」和「这台设备还没配置该项目」。
- **Run、Task、Dispatch 的拆分**：任务和「任务在某台设备上的一次执行」分开，重试或换设备时不丢任务本身。
- **审批的先答为准**：发起人和设备主人都能答，第一个答案生效，重复同一答案成功，不同答案报冲突。
- **Chat 和 CLI 两种形态**：结构化对话是默认，终端是任何 CLI agent 的兜底。

### 3.4 从 AMO Studio 借什么

AMO Studio（`AgentMonitorOverlay`，MIT，14 个包，TypeScript 约 18 万行）和本项目同栈：Electron 44、React 19、Node 24、`node:sqlite`、vitest 和 Playwright。它已有的和本项目要的对比：

| 本项目需要 | AMO Studio 现状 |
|---|---|
| 任务看板、任务内对话、审批和提问 | 有，是它的主体 |
| Host 常驻，关窗口不断会话 | 有 |
| Codex、Claude 接入 | 有，另有一种通过 ACP 接入 |
| 给 agent 的任务工具（MCP） | 有，约 65 个 |
| 把任务放到另一台设备上执行 | 有原型（远程会话）：执行机主动连出到中转服务器，另一台设备远程建任务、对话、审批。限定「你自己的设备」；两台真电脑之间还没实测 |
| 每任务独立分支或 worktree，合并和清理 | **没有，而且是有意不做**：它的规则是分支和合并由人决定，Studio 不碰 |
| 组织、成员、权限 | **没有**，只有账号加设备配对 |
| macOS | 能从源码运行，适配改动还没提交；登录、「在终端打开」、打包只有 Windows 版 |

不在 AMO Studio 仓库上直接改，原因有三个：

- 平台判断散在三十多个文件里，登录加密用 DPAPI，打包脚本只出 Windows 版，补齐双平台要动的面很大；
- 「Studio 不建分支、不合并」是它的产品决定，和本项目的核心需求相反；
- 相当一部分代码是本项目不需要的：画布、便签、Reviewer、平台安装器、中转聊天、协作白板。

所以新开仓库，按模块搬。路径相对 `AgentMonitorOverlay/studio/packages/`：

| 搬什么 | 来源 | 要点 |
|---|---|---|
| Host 进程模型 | `host/src/host-process.ts`、`app/src/host-link.ts` | 用 Electron 自带的可执行文件加 `ELECTRON_RUN_AS_NODE=1`、detached 拉起，不用另带一份 Node；锁文件保证每个数据目录只有一个 Host；`host.json` 加令牌做发现和鉴权；探活时进程还在只是忙就不替换 |
| 协议和事件模型 | `protocol/src/entities.ts`、`api.ts`、`questions.ts` | 会话内容是一个 item 流，审批和提问也是 item；事件带全局递增序号，重连时按 `since` 补齐；路由键有类型约束 |
| 适配器接口 | `host/src/runtime/runtime.ts` | `SessionRuntimeApi` 加按 runtime 分发的路由器，能力差异用可选方法表达 |
| Codex 接入 | `host/src/runtime/codex/` | app-server 的启动和接管、事件归一化、审批 |
| Claude 接入 | `host/src/runtime/claude/` | `query()`、`canUseTool` 审批、消息归一化 |
| MCP 注入和会话身份 | `host/src/mcp/` | Codex 走 Host 的 HTTP 端点加每个会话的身份请求头，Claude 走 SDK 进程内的 MCP 服务 |
| 远程协议 | `protocol/src/remote.ts`、`relay/src/devices-protocol.ts`、`host/src/features/remote/` | Hub 派发的蓝本：执行机主动连出，命令带编号去重，事件按序号补齐，审批先到先得；远程任务在查看端是一个 `remote` runtime，复用同一个任务页 |
| 接入时踩过的坑 | `studio/spikes/RESULTS.md`、`docs/protocol-session-spike-2026-10-12.md` | 见 §5.5 的注意事项 |

界面上可以照搬的交互：对话里的审批卡片和提问卡片、「需要你」汇总、Focus 悬浮窗。

它已经定下的约束，本项目照用：数据不放在程序文件夹里；重启 Host 必须由人点，不能在有会话运行时自动重启；登录凭据不通过环境变量传（环境变量会传给 agent 跑的命令）；密钥放系统凭据库。

## 4. 技术选型

| 层 | 选型 | 理由和备选 |
|---|---|---|
| 语言与工程 | TypeScript、Node 24 LTS、npm workspaces | 三层共用类型；Orca 和 AMO Studio 都是 Node 24。用 npm 自带的 workspaces，不要求额外安装包管理器 |
| 桌面壳 | Electron + electron-vite + electron-builder | 备选 Tauri。不选的原因：执行节点反正要一个 Node 进程（Claude Agent SDK、node-pty 都是 Node 的），Tauri 省下的体积意义不大，还多一门 Rust |
| 界面 | React 19、Tailwind 4 + shadcn/ui、zustand | 和 Orca 同一套，组件和交互可以对照。和 Host 的同步用「快照加事件归并」，AMO Studio 的 `useHostState` 是现成的做法 |
| 对话渲染 | react-markdown + shiki；diff 用 Monaco DiffEditor | 备选 `@pierre/diffs`（Orca 在用） |
| 终端兜底 | node-pty + xterm.js | Windows 上走 ConPTY。AMO Studio 没有内嵌终端，开的是外部终端窗口，只支持 Windows，这块要新做 |
| Host（执行节点） | 独立进程，用 Electron 自带的可执行文件以 `ELECTRON_RUN_AS_NODE=1` 运行；只绑回环地址，HTTP 接口加 WebSocket 事件流，zod 校验 | 不放进 Electron 主进程：窗口关闭、app 更新都不该打断会话；同一份代码还要能用普通 Node 无界面运行。接口形式和 AMO Studio 一致，方便搬代码 |
| 本机存储 | Node 24 内置的 `node:sqlite`，WAL 模式 | 没有原生模块要编译，AMO Studio 的 Host 和中转服务都在用。会话事件是追加写的日志，SQLite 合适 |
| Agent 接入 | Claude：`@anthropic-ai/claude-agent-sdk`；Codex：`codex app-server`（JSON-RPC）；其他：ACP（`@agentclientprotocol/sdk`）；兜底：PTY | 见 §5.5。首批只做 Claude 和 Codex |
| Git | 直接调系统的 `git`（`execFile`），PR 用 `gh` | 不用 libgit2 或 isomorphic-git：worktree、合并这些行为要和用户在终端里看到的完全一致 |
| Hub（组织服务） | Node 24 + Fastify + `ws` + `node:sqlite`，做成一个包，默认内嵌在某台设备的 Host 进程里运行 | 不用另外部署服务器，也不依赖 Docker 和外部数据库。同一个包也能用命令行在服务器上单独运行，数据是一个 SQLite 文件，可以直接搬过去。实际只用了 `node:http` 和 `ws`，没用 Fastify；单独运行的命令行还没做（§5.9.1） |
| 设备连 Hub | 设备主动发起的出站 WSS 长连接；局域网里用 mDNS 自动发现主机 | 除主机外的设备不用开端口。发现不了时可以手动填主机地址，所以跨网段和公网部署是同一套。实际用的是 `ws://` 加自己的握手和逐帧加密、UDP 发现（广播，加上把附近的网段挨个地址问一遍），原因见 §5.9.1 |
| 身份 | 每台设备一对 Ed25519 密钥，加入时只填名字、等人批准，不设密码 | 原来设想的是邀请码，2026-12-14 改成申请加批准（D27）：设备第一次连上时记下主机的公钥，两边显示同一个核对码。Hub 独立部署到公网时再启用密码或单点登录 |
| 密钥存放 | Electron `safeStorage`（macOS 钥匙串、Windows DPAPI） | 无界面 Host 用系统凭据库的命令行接口 |
| 测试 | vitest、Playwright（驱动 Electron） | testkit 里放假 agent、假 Hub、临时 git 仓库 |
| CI 与发布 | GitHub Actions（windows-latest、macos-latest 矩阵）；推送版本号 tag 时打包发布到 GitHub Releases | 现在没有证书：mac 用临时签名，应用里只提示新版本、不自动安装（D24）。买了证书后再上 Developer ID 签名和公证、Windows 代码签名、electron-updater 自动更新 |

## 5. 架构设计

### 5.1 三层

```mermaid
flowchart LR
  subgraph DeviceA["设备 A（Windows 或 macOS）"]
    UI["App<br/>Electron + React"]
    subgraph HostA["Host（常驻进程）"]
      TE["任务引擎"]
      WS["工作区管理<br/>worktree / 分支"]
      AR["Agent 运行时<br/>Claude / Codex / ACP / PTY"]
      DB[("SQLite<br/>事件日志")]
      HL["Hub 连接"]
    end
    UI <-->|"本机 HTTP<br/>加 WS 事件流"| TE
    TE --> WS
    TE --> AR
    TE --> DB
    TE <--> HL
    AR --> CLI["本机 agent CLI<br/>用户自己的登录"]
    WS --> GIT["本机 git 仓库"]
  end
  subgraph HubS["Hub（内嵌在某台设备的 Host 里，或独立部署）"]
    API["账号 / 组织 / 设备 / 任务"]
    RT["路由与在线状态"]
    ES[("事件存储")]
  end
  HL <-->|"出站 WSS"| RT
  HostB["设备 B 的 Host"] <-->|"出站 WSS"| RT
  HostC["无界面 Host<br/>团队服务器"] <-->|"出站 WSS"| RT
```

- **App**：纯视图。只连本机的 Host，只做发命令和显示状态两件事，不直接连 Hub，也不持有任何凭据。
- **Host**：每台设备一个。拥有这台设备上的项目、工作区、agent 会话和本机数据库；执行派给这台设备的任务；代表这台设备连 Hub。可以不带界面运行（`amotask host`），用于团队服务器。
- **Hub**：每个组织一个。管成员、设备、组织任务板；在设备之间路由指令和会话事件；保存会话事件，让不在线的设备的任务历史也能被查看。它不是一台必须另外部署的服务器：默认内嵌在创建组织的那台设备的 Host 里，图里把它单独画出来只是为了说清职责。

App 只连 Host 的好处是界面只有一个数据来源，断网时组织任务有本机缓存可看。以后的网页端和移动端直接连 Hub，所以 Hub 的接口要自己完整，不依赖 Host 转述。

### 5.2 领域模型

| 对象 | 含义 | 归属 |
|---|---|---|
| Org、Member | 组织和成员，成员有角色（所有者、管理员、成员） | Hub |
| Device | 一台入网设备：主人、平台、已装的 agent、已配置的项目、设备策略、在线状态 | Hub（策略由设备主人改） |
| Project | 一个代码仓库。组织层面用规范化后的 git remote 地址标识，每台设备各自记录本地路径 | Hub + 各设备 |
| Task | 一件事：标题、需求、项目、状态、发起人、指定设备 | 组织任务在 Hub，个人任务在本机 |
| Run | 任务在某台设备上的一次执行：工作区模式、分支名、worktree 路径、基线提交 | 执行设备 |
| Session | Run 里的一次 agent 对话。一个 Run 可以有多个（换模型、分支对话） | 执行设备 |
| Event | 会话里的一条事件，只追加，每个会话内有递增序号 | 执行设备，镜像到 Hub |

Task 和 Run 分开，是为了任务可以重试、可以换一台设备重新执行，而任务本身的讨论和历史不丢。

### 5.3 任务状态

```mermaid
stateDiagram-v2
    state "待办" as backlog
    state "排队中" as queued
    state "准备中" as preparing
    state "进行中" as running
    state "等待你" as needs_input
    state "待审阅" as in_review
    state "收尾中" as finishing
    state "完成" as done
    state "出错停下" as failed
    state "已取消" as cancelled

    [*] --> backlog
    backlog --> queued: 派发到设备
    queued --> preparing: 设备接受
    queued --> cancelled: 取消
    preparing --> running: 工作区就绪
    preparing --> failed: 建工作区失败
    running --> needs_input: 审批或提问
    needs_input --> running: 已答复
    needs_input --> in_review: 人让它停下
    running --> in_review: agent 完成
    running --> failed: 会话出错
    in_review --> running: 追加要求
    in_review --> finishing: 选择收尾方式
    finishing --> in_review: 合并冲突
    finishing --> done
    preparing --> backlog: 取消准备
    failed --> queued: 没开始成的重试
    failed --> running: 接着做（会话重新接上）
    done --> queued: 重新打开（新对话）
    cancelled --> backlog: 重新开始
```

只有人能让任务结束（D36）：「完成」是人收尾过的，「已取消」是人放弃的。「出错停下」不是结局——没开始成的（工作区没准备好）留在待办、可以重试，做到一半断了的留在进行中、可以接着做。结束了的也能拿回来：完成的重新打开（`run.reopen`：重建工作区、开一个新对话，不带之前的内容），已取消的重新开始（`run.restart`：回到待办，从头做）。重新打开没准备成或者取消了准备，任务回到完成（`preparing → done`）。

「等待你」是整个产品里最重要的状态：看板卡片、托盘图标、系统通知和「需要你」汇总页都由它驱动。

### 5.4 命令驱动与模块划分

功能逻辑和视图分开，是这套架构的硬约束：

- **视图只做两件事**：把状态画出来，把用户的操作变成命令发出去。界面里不写业务规则，不直接调 git，不直接碰 agent。
- **所有改动状态的操作都是命令**。命令是一条带类型的数据（`task.create`、`approval.respond`），不是函数调用。同一条命令从桌面界面、托盘、命令行、Hub 转来的远程操作、agent 的 MCP 工具发出来，走的是同一条路。
- **功能模块只由命令驱动，只通过事件对外说话**。模块之间不互相读对方的表。

#### 三种消息

| 种类 | 含义 | 命名 | 例子 |
|---|---|---|---|
| 命令 | 想让系统做一件事，可能被拒绝 | `模块.动词` | `task.create`、`run.dispatch`、`session.send`、`approval.respond`、`workspace.finish` |
| 事件 | 已经发生的事实，只追加，带序号 | `模块.过去式` | `task.created`、`run.statusChanged`、`session.itemAppended`、`approval.requested` |
| 查询 | 读当前状态，不改任何东西 | `模块.名词` | `task.list`、`session.items`、`inbox.pending` |

```mermaid
flowchart LR
  subgraph Entry["入口：只发命令、只读状态"]
    V1["桌面界面"]
    V2["托盘和菜单栏"]
    V3["命令行"]
    V4["Hub 转来的远程操作"]
    V5["agent 的 MCP 工具"]
  end
  BUS["命令总线<br/>校验、权限、去重、审计"]
  subgraph Mods["功能模块"]
    M1["task"]
    M2["run"]
    M3["workspace"]
    M4["session"]
    M5["device"]
  end
  LOG[("事件日志")]
  RM["读模型<br/>看板、需要你、会话内容"]
  Entry -->|"命令"| BUS
  BUS --> Mods
  Mods -->|"事件"| LOG
  LOG --> RM
  RM -->|"查询和订阅"| Entry
```

#### 命令的统一外形

```ts
interface Command<T = unknown> {
  id: string       // 发起方生成；总线按它去重，重复送达不重复执行
  type: string     // 例如 'task.create'
  payload: T       // 用 zod schema 校验
  actor: Actor     // 谁发的：成员、设备、agent 会话、定时任务
  origin: 'app' | 'tray' | 'cli' | 'hub' | 'mcp' | 'automation'
}

type CommandResult =
  | { ok: true; data?: unknown }
  | { ok: false; code: string; message: string }
```

命令的返回值只表示「接受了」或「被拒绝及原因」。之后的进展全部通过事件报告，界面不靠等命令返回来更新。

命令的内容会记进命令记录。又大又不必留底的内容（比如附上的图片）在命令定义里标 `secretPayload`，命令记录里只存空的内容；图片本身由模块存成数据目录下的文件，发消息时只带编号。

命令总线按固定顺序处理每条命令：校验 payload → 检查权限 → 按 `id` 去重 → 交给所属模块的处理函数 → 记审计。权限检查集中在这一处，§5.8 的规则都在这里执行：看 `actor` 是谁、设备策略是否允许、这个 `origin` 能发哪些命令。例如 `mcp` 来的命令只允许写进度这一小组；`hub` 来的命令受设备策略约束。

输入框按任务和会话保留发送中的请求。没能确认送达时，不自动重发；人在同一窗口原样重试，沿用原命令号和已上传的图片编号。编辑草稿、收到明确拒绝或开始新一轮后，再发使用新命令号。远端任务每次重试都发一条新的 `org.relay`，避免重复读到本机缓存的离线错误；`deliveryId` 保持不变，由执行设备的命令总线去重。

#### 功能模块

| 模块 | 负责 | 接受的命令（举例） | 发出的事件（举例） |
|---|---|---|---|
| `project` | 项目登记、仓库探测、项目配置（含新建任务时预先选的 agent 和基线分支） | `project.add`、`project.configure`、`project.remove` | `project.added`、`project.updated`、`project.removed` |
| `task` | 任务和看板的状态机 | `task.create`、`task.update`、`task.move`、`task.archive`、`task.delete` | `task.created`、`task.statusChanged`、`task.deleted` |
| `run` | 一次执行的编排：排队、并发上限，把准备工作区、启动会话、收尾串起来；移除项目、彻底删除任务这类跨模块的流程也在这里 | `run.dispatch`、`run.accept`、`run.cancel`、`run.retry`、`run.removeProject`、`run.deleteTask` | `run.statusChanged` |
| `workspace` | worktree 和分支的创建、对比、提交、合并、清理（§5.6） | `workspace.prepare`、`workspace.finish`、`workspace.cleanup` | `workspace.ready`、`workspace.finished`、`workspace.finishFailed` |
| `session` | agent 会话：适配器、会话内容、审批、提问、切模型、权限和思考强度、附上的图片（§5.5） | `session.start`、`session.send`、`session.interrupt`、`session.configure`、`session.purge`、`approval.respond`、`question.answer`、`attachment.add` | `session.itemAppended`、`approval.requested`、`question.asked`、`session.turnCompleted` |
| `terminal` | 在任务目录里跑一次性的命令（已实现；完整的终端以后用 PTY 适配器） | `terminal.run`、`terminal.kill` | `terminal.started`、`terminal.exited` |
| `inbox` | 「需要你」：从别的模块的事件里汇总出等人处理的事 | 无，只读 | `inbox.changed` |
| `device` | 本机设备身份、能力上报、设备策略 | `device.setPolicy`、`device.rename` | `device.policyChanged` |
| `org` | 组织、成员、设备策略，以及和 Hub 的同步、派发和转发（已实现，§5.9.1；设备策略也在这里，不在 `device`） | `org.create`、`org.join`、`org.cancelJoin`、`org.resolveRequest`、`org.leave`、`org.setPolicy`、`org.dispatch`、`org.accept`、`org.relay` | `org.changed`、`org.taskChanged`、`org.remoteEvent` |
| `notify` | 系统通知、托盘角标 | 无，只订阅事件 | 无 |
| `settings`、`env` | 设置；探测 git 和各 agent CLI 的安装和登录状态 | `settings.set`、`env.check` | `env.checked` |

功能模块之外还有两层，都不含业务规则：

- **内核**：命令总线、事件日志、数据库、子进程管理。
- **入口适配**：本机接口（HTTP 加 WebSocket，只监听回环地址，带本机令牌）、Hub 连接、命令行、MCP 服务。它们只负责把外面的请求翻译成命令和查询，把事件推出去。

#### 依赖规则

- `protocol` 定义全部命令、事件、查询的 schema，不依赖任何包。
- 视图只依赖 `protocol`。
- 模块只依赖 `protocol` 和内核，不依赖入口适配，不知道界面存在。
- 模块之间不直接互相调用，也不读对方的表。要协作就发命令或订阅事件；确实需要同步读的，走对方公开的查询。
- 跨包引用走公开入口，不用相对路径绕过依赖表。`testkit` 的 `.test.ts` 可以通过开发依赖 `@amotask/ui/workbench` 测试不需要浏览器的工作台逻辑，测试 Host 本身不依赖界面。`scripts/check-deps.mjs` 和配套测试检查这些边界。

#### 跨模块的流程

一个任务从派发到完成要经过好几个模块，这条线由 `run` 模块编排，其他模块互不知道：

1. 收到 `run.dispatch`，设备接受后发 `workspace.prepare`；
2. 收到 `workspace.ready`，发 `session.start`；
3. 收到 `session.turnCompleted` 且 agent 已完成，发 `task.move` 把任务移到待审阅；
4. 人选了收尾方式，发 `workspace.finish`；
5. 收到 `workspace.finished`，发 `task.move` 把任务移到完成。

所以 `workspace` 不知道 agent，`session` 不知道 git。

#### 这样做的结果

- **远程派发不是另一套机制**。Hub 把成员发的命令转给目标设备的总线，`origin` 标成 `hub`。远程建任务、远程对话、远程审批和本机操作是同一批命令。
- **agent 的工具不是后门**。MCP 工具只把调用转成命令，能发哪些由清单限定。
- **模块可以不开界面测试**：发命令，断言事件。
- **换界面不动逻辑**。以后的网页端和移动端只要会发命令、会订阅。

### 5.5 Agent 适配层

所有 agent 都接到同一个接口后面，任务引擎和界面只认归一化后的事件：

```ts
interface AgentAdapter {
  readonly id: string                               // 'claude' | 'codex' | 'acp:<名字>' | 'pty'
  readonly capabilities: AgentCapabilities          // 这个 agent 支持什么：提问、恢复会话、中途插话、是否必须有项目目录
  probe(): Promise<AgentAvailability>               // 是否安装、版本、登录状态、可用模型
  start(opts: StartOptions): Promise<AgentSession>  // cwd 指向任务的工作区；可带 resume
}

interface AgentSession {
  readonly sessionRef: string                       // agent 自己的会话 id，恢复时用
  readonly events: AsyncIterable<AgentEvent>
  send(input: UserInput): Promise<void>             // 生成中也可以追加消息
  respond(requestId: string, answer: ApprovalDecision | QuestionAnswer): Promise<void>
  interrupt(): Promise<void>
  dispose(): Promise<void>
}
```

归一化事件的种类：消息增量和完成、思考、工具调用的开始、更新和结果、审批请求、提问、文件改动汇总、一轮结束（含用量）、错误。

各家 agent 能做的事不一样，所以适配器要声明自己的能力，界面按声明显示功能，不假设都有。接一种新的 agent 只需要写一个适配器并在 Host 里登记，会话模块、命令、界面都不用动。实际的接口定义以 `packages/agent-adapters/src/types.ts` 为准。

三种接入方式对应的原生机制：

| | Claude Agent SDK | Codex app-server | ACP |
|---|---|---|---|
| 流式输出 | `query()` 返回的消息流 | `turn/start` 之后的通知 | `session/update` 通知 |
| 审批 | `canUseTool` 回调 | `item/commandExecution/requestApproval`、`item/fileChange/requestApproval`、`item/permissions/requestApproval` | `session/request_permission` |
| 提问 | `AskUserQuestion` 工具（也走 `canUseTool`） | `item/tool/requestUserInput`（实验接口） | — |
| 插话 | 往输入流里再推一条消息 | `turn/steer` | — |
| 工作目录 | `cwd` 选项 | 开线程时指定 | 开会话时指定 |
| 恢复 | `resume` 传会话 id | `thread/resume` 传线程 id | 取决于 agent 是否支持 |
| 模型列表 | `supportedModels()` | `model/list`，默认的是 `config/read` 里的 `model` | — |

远程任务在查看端也是一个适配器（`remote`）：它把另一台设备上的会话事件转成同样的归一化事件，所以远程任务和本机任务用同一个任务页。这是 AMO Studio 远程会话的做法。（M3 实际没有这样做：远程任务还是用同一个任务页，但直接显示主机转来的事件，不在本机再建一份会话，见 §5.9.1。）

注意事项，前四条是 AMO Studio 接入时踩出来的：

- **Claude 必须显式传 `permissionMode: "default"`**。不传时 CLI 默认是 auto，由分类器代人审批，审批卡片不会出现。
- **同一个会话同一时刻只能有一个写者**。Host 和终端里的 CLI 同时写同一个会话，两家都会悄悄丢数据。「在终端打开」要么共享同一个服务进程（Codex 的 `--remote`），要么交接后界面变只读、终端关闭再收回（Claude）。
- **Codex 的 app-server 现在和 Claude 一样跟着 Host 走**（已实现）：每个会话起一个 `codex app-server` 子进程，通过 stdio 说 JSON-RPC；Host 退出时 stdio 断开，它自己退出。Host 重启后下一条消息用 `thread/resume` 接上原来的线程，接不上就重新开一个并明说。原来设想的「app-server 比 Host 活得久、新 Host 接管」没做，记在 backlog 里。
- **断开的会话，发一条消息就接上**（已实现）。会话没有在跑的 agent 进程时（Host 重启过、进程退出了、上次没启动成），`session.send` 会重新起一个 agent，还是同一个会话、同一份会话内容。agent 声明了 `resume` 并且之前报过自己的会话编号，就用它接上原来的对话；否则重新开始，并在会话里明说它不记得前面的内容。任务跟着从「失败」或「待审阅」回到「进行中」。任务收尾时会话被标成 `closed`，之后不能再发。
- **「本次会话内总是允许」由 agent 自己说放行什么**（已实现）。适配器在审批事件里带一句 `always` 说明，界面才显示这个按钮。Claude 这边用的是 SDK 给的放行建议，原样交回但把生效范围改成只在这次会话里，不写进用户或项目的设置文件；建议里有看不懂的、或会放开太多的内容（比如切到跳过权限的模式），就不提供这个选项。
- **干活途中插话**（已实现）。适配器声明了 `steer` 的 agent，在它干活途中也能发消息；界面按这个声明决定输入框能不能用，Host 也按它把关。实测 Claude Code 会把途中收到的消息并进当前这一轮，只有一次回合结束，所以不需要额外处理回合。agent 在等审批或提问时不能插话，要先处理它。
- **agent 的回复按 Markdown 显示，但不全信**。内容是 agent 生成的：不渲染原始 HTML，链接只认 http 和 https（桌面壳也只把这两种交给系统打开），图片不加载、只显示成文字。
- **需要人批准的 MCP 工具要显式标成要询问**。Codex 的 auto 模式对声明为非破坏性的工具不征求批准。
- **Codex 也要把审批方式写明**（已实现）。和 Claude 一样不跟随用户自己的 Codex 配置（那可能是自动放行、或交给 `auto_review` 子 agent 审）：开线程时明确传 `approvalPolicy`、`sandbox` 和 `approvalsReviewer: "user"`。默认的「每次询问」是 `untrusted` 加 `workspace-write` 沙箱；不提供 `danger-full-access` 或 `never`。
- **权限模式的名字由适配器给**（已实现）。各家的模式不是一回事（Claude 的「自动允许改文件」和 Codex 的「工作目录里自动干活」放开的东西不同），所以 `capabilities.permissionModes` 是带名字和说明的列表，界面照着显示，不在界面里认模式的 id。
- Codex 只能在两轮之间换模型和权限，中途换的下一轮开始时生效；换回「默认」时要把 Codex 配置里的模型明确交回去，否则线程会一直用上次选的。Codex 的拒绝不带理由，人写了理由就用 `turn/steer` 作为插话告诉它。
- 用 npm 装的 `codex` 是一个 node 脚本。从桌面应用拉起的 Host 的 PATH 里往往没有 node，所以适配器认出是 node 脚本时用 Host 自己的运行时（`process.execPath`）去跑它；Windows 上的 `codex.cmd` 也是这样绕过 shell。
- Claude Agent SDK 默认用本机 Claude Code 的登录，不需要用户另外配置 key。用 `pathToClaudeCodeExecutable` 指向用户装的 `claude`，不把它的二进制打进安装包：SDK 是 Anthropic 的专有许可，AMO Studio 和 Orca 都不随包分发。
- Codex app-server 的方法名随版本变化，以所装版本生成的 schema 为准（`codex app-server generate-ts --out <目录>`）。现在的适配器按 0.162.1 写，没有按版本分支；接口变了会以「Codex 返回了错误」的形式出现在会话里。
- ACP 目前有 v1 和 v2 两版协议，行为有差别（例如 v2 里一轮结束改由状态通知报告）。它的价值是一个适配器覆盖 Gemini CLI、Copilot、Cursor 等多种 agent。
- **Antigravity 走 ACP**（已实现，D26）：每个会话起一个 `agy acp` 子进程，说协议第 1 版；`acp.ts` 是通用的 ACP 客户端，`antigravity.ts` 只管找 `agy`、探测登录、列模型和权限模式。登录了没有、能选哪些模型都以会话为准（D32）：`agy login --status` 说没登录时，`acp.ts` 的 `probeAcp` 在临时目录里开一个空会话确认（不发消息），模型列表取会话报的 `model` 设置项；真的会话开起来时通过 `onSetup` 把最新的模型列表交给适配器。客户端不声明读写文件和终端的能力，agent 用自己的工具干活、按自己的审批走。模式、模型、思考强度优先用会话设置项（`session/set_config_option`，按 category 或 id 认 `mode`、`model`、`thought_level`），agent 只报老的 `modes`、`models` 时用 `session/set_mode`、`session/set_model`。恢复优先用 `session/resume`，没有就用 `session/load`，load 时重放的旧对话丢掉不显示。`session/request_permission` 批准选 `allow_once`、拒绝选 `reject_once`；中断发 `session/cancel`，并按协议把等着的审批答成 `cancelled`。ACP 不能在一轮当中插话，拒绝也不带理由。
- PTY 适配器不产生结构化事件，任务页里直接显示终端。它保证任何 CLI agent 都能用。

### 5.6 工作区与 Git 生命周期

每个 Run 有一种工作区模式：

| 模式 | 做法 | 适用 |
|---|---|---|
| worktree | `git worktree add -b task/<编号>-<短名> <路径> <基线>` | 多个任务并行，互不影响 |
| 分支 | 在主工作区里切到新分支 | 不想多占磁盘；同一个仓库同时只能有一个这样的任务，且要求主工作区干净 |
| 原地 | 不隔离，直接在当前目录工作 | 不是 git 仓库的文件夹，或很小的改动 |

用哪种模式没有默认值，由人在新建任务时明确选（§5.11）。

worktree 放在仓库外面的统一目录下（`<数据目录>/worktrees/<项目>/<任务编号>`），不放进仓库里，避免被工具当成仓库内容扫描。

任务编号是这台设备上从 1 往上数的（已实现）。短名取标题里的英文和数字，太长在单词边界截断；标题是中文时只用编号（`task/12`）。同名的分支或目录已经有了（比如换过数据目录、编号又从头数），后面加上任务 id 的前几位。M3 跨设备派发时编号要改成组织范围内唯一，到时再定。

生命周期：

1. **准备**：`git fetch`，从基线创建分支和 worktree；按项目里的 `.worktreeinclude` 复制被忽略的文件；运行项目配置里的 setup 脚本。整个过程在后台，任务页显示进度，可以取消。
2. **工作**：agent 会话的 `cwd` 指向工作区。
3. **审阅**：对比基线显示改动。可以在改动行上写批注，一起发回给 agent。
4. **收尾**，四选一：
   - 提交并合并进基线分支（merge、squash 或 rebase 后快进）；
   - 提交、推送并开 PR；
   - 只保留分支；
   - 丢弃。
5. **清理**：`git worktree remove`，`git branch -d`。git 因为有未合并提交而拒绝删除的分支不强删，进「保留分支」清单由人决定。

两个要提前定的细节：

- **本地合并在哪做**。基线分支如果正被主工作区检出，git 不允许从别的 worktree 改它，所以合并必须在主工作区里执行，并要求主工作区干净。不满足时不要去动用户的主工作区，改为提示走 PR，或者等干净后再合并。
- **冲突**（已实现）。合并冲突时先记下冲突的文件（`workspace.finishFailed` 带上 `conflicts`，命令错误码是 `conflict`），再把主工作区恢复原样，任务回到「待审阅」。收尾面板列出冲突的文件，提供「让 agent 解决冲突」的按钮，把冲突信息整理成一条消息发回会话。

Windows 上的已知坑：删除 worktree 前要先结束它下面的所有子进程（agent、终端、dev server），否则文件被占用删不掉；打开 `core.longpaths`；路径大小写和换行符按仓库自己的设置，不要自作主张改。

**收尾的顺序。** 界面只发一条 `run.finish`，`run` 模块按下面的顺序发命令：

1. `task.move` → 收尾中；
2. `workspace.finish`：只决定改动的去向（提交、合并），不删任何东西。失败（冲突、主工作区不干净、不在基线分支上）时任务回到待审阅，工作区和 agent 进程都原样留着，可以接着让 agent 解决；
3. `session.close`：结束 agent 进程；
4. `workspace.cleanup`：删 worktree，合并或丢弃时连分支一起删。到这一步改动已经有了去向，所以可以强制删；删不掉的目录不算失败，报给界面让人手动处理；
5. `task.move` → 完成（丢弃时是已取消）。

先合并、后结束 agent，是为了冲突时还能让 agent 接着干；先结束 agent、后清理，是为了目录能删掉。

**放弃任务。** 还没结束的任务（待办、进行中、等人、待审阅、失败）都可以放弃，界面发一条 `run.cancel`：结束任务的所有会话（停掉 agent，还在等人的审批和提问标为已取消）→ 工作区还在的话按「丢弃」处理并清理 → 任务标为已取消。用 worktree 的任务，改动不保留；直接在项目目录里干活的任务，已经改过的文件留在原地，不会被撤销。界面在确认框里把这两种后果分别说清楚。被停掉的 agent 之后再吐的事件一律不算数，不会把已结束的会话和任务状态改回去。

**提交信息可以让 agent 起草。** 收尾面板里点「让 agent 起草」，`run` 模块就在任务的会话里问 agent 一句（问的话和回答都留在对话里），等这一轮结束，把 agent 最后说的那段话作为草稿发出来（`run.commitDrafted`），界面填进提交说明，人可以再改。

**归档。** 已完成或已取消的任务可以归档（`task.archive`）：只是不在看板和任务列表里显示，记录都留着。没结束的任务不能归档，要先放弃，免得把还占着 worktree 的任务藏起来。

**现在做到哪了。** 已经有：worktree 模式和原地模式，用哪种由人在建任务时明确选（§5.11）；建任务时选基线分支；看改动：worktree 模式对比开始时的提交，没提交和没跟踪的文件也算；原地模式在 git 仓库里也能看，只看还没提交的（对比现在的 `HEAD`），和 `git status` 一致，开始前就有的未提交改动也在里面、提交了的不在（D33）。算的时候不往项目的 `.git` 里写任何东西：索引复制一份到临时目录，没跟踪的文件只在这份索引里登记（`git add -N`），git 要写的对象也引到临时目录，算完删掉；合并（squash 或 merge）、推送并开 PR、只保留分支、丢弃；清理，合并后可以删远端分支；行内批注。

准备 worktree 分四步（已实现），每一步发 `workspace.progress`，任务页显示进度，可以用 `workspace.cancelPrepare` 取消：

1. `git fetch origin <基线>`：只更新远端引用，不动本地分支（主工作区可能正检出着它）。本地落后时提醒，任务照样从本地的分支开始；连不上远端也只提醒。项目设置里可以关掉。
2. `git worktree add -b <分支> <路径> <本地基线>`。
3. 复制被 git 忽略的文件：清单是项目里的 `.worktreeinclude` 加上项目设置里写的，写法和 `.gitignore` 一样。用 `git ls-files --others --ignored --exclude-from` 找出符合清单的，再用 `git check-ignore` 只留下真的被忽略的，异步复制。
4. 在 worktree 里用用户的 shell 跑项目设置里的 setup 脚本，带上 `AMOTASK_PROJECT_PATH`、`AMOTASK_WORKSPACE_PATH`、`AMOTASK_BRANCH`。没跑成功不挡着任务；超过 20 分钟停掉。输出只留最后 64KB。

取消时停掉正在跑的 git 或脚本，删掉建了一半的 worktree 和分支，任务回到待办。准备这段不排在 `run` 模块的事件队列里，免得一个任务的 setup 让别的任务的状态变化跟着等。项目设置只存在 AMOTask 的数据库里，不往项目目录里写东西；原地模式不做这四步。

还没做：分支模式、rebase 合并。项目的默认基线和默认 agent 已经做了（记在项目设置里，界面新建任务时预先选好，D21）。

**Host 重启之后**（已实现）。正在跑的会话标成中断，任务跟着变成失败，发一条消息能接上（§5.5）。停在半路上的：排队中、准备中的任务回到待办，`workspace` 模块按 `workspace_prep` 里记下的路径删掉建了一半的 worktree 和分支；收尾中的，改动还没处理就回到待审阅，已经处理了就把清理做完、标成完成，分支一律留着。

### 5.7 组织、设备和派发

#### 创建和加入组织

不需要部署服务器，也不需要注册账号：

1. **创建**。任何一台设备在应用里点「创建组织」，填组织名。这台设备的 Host 启动内嵌的 Hub，成为这个组织的**主机**。
2. **申请加入**。其他设备打开「加入组织」。局域网里的组织会被找到并列出来（包括别的网段上的），选中后填自己的名字，发出申请。搜不到时，手动填主机地址。
3. **批准**。组织的所有者或管理员在「设备与成员 › 申请」里批准或拒绝。是自己的另一台设备的话，任何成员都可以把它认到自己名下。
4. **登记**。申请时 Host 生成设备密钥，连同平台、已装的 agent、已配置的项目一起交给 Hub；批准后 Hub 登记这台设备，它自己连上来。

申请的设备第一次连上时记下主机的公钥，之后只认这一把；两边各显示一个由双方公钥算出的核对码，批准的人可以和申请的人对一下。连接全程加密。原来设想的是邀请码（做过一版），用户试用后改成了现在这样（D27）；它不如邀请码严，见 backlog。

#### 主机不在线时

主机是一台普通电脑，会关机、会睡眠。这时候：

- 每台设备的本机功能照常，自己给自己派任务不受影响；
- 组织任务板显示上次同步的内容，只读；
- 派给别的设备的任务在本机排队，主机回来后发出；
- 正在别的设备上执行的任务继续执行，事件攒在那台设备上，主机回来后补传。

#### 把 Hub 挪到服务器

团队大了，或者不想依赖某个人的电脑，可以把 Hub 挪到一台常开的机器上：在服务器上运行 `amotask hub`，把主机上的 Hub 数据文件拷过去，在应用里把主机地址改成服务器。各设备的密钥和已有的任务历史都保留。

#### 派发

```mermaid
sequenceDiagram
    participant U as 发起人的 App
    participant H as Hub
    participant D as 目标设备的 Host
    participant A as Agent
    U->>H: 创建任务（项目、需求、目标设备、agent、工作区模式）
    H->>H: 检查成员权限和设备策略
    H-->>D: 派发（设备离线则排队）
    D->>D: 接受（自动或人工，按设备策略）
    D->>D: git fetch，创建分支和 worktree
    D->>A: 启动会话，cwd 指向工作区
    A-->>D: 流式事件
    D-->>H: 事件上行（按序号续传）
    H-->>U: 实时推送
    A->>D: 请求审批或提问
    D-->>H: 等待你
    H-->>U: 审批卡片
    U->>H: 决定
    H-->>D: 决定
    D->>A: 继续
    A-->>D: 完成
    D->>D: 统计改动，提交并推送分支
    D-->>H: 待审阅
    U->>H: 合并、开 PR 或丢弃
    H-->>D: 收尾指令
    D->>D: 合并，清理 worktree 和分支
```

图里发起人的每一步操作（创建任务、答审批、选收尾方式）都是 §5.4 的命令。Hub 只做两件事：检查权限，把命令转给目标设备的命令总线。它不是另一套远程接口。

创建任务时选设备的规则：候选列表显示在线状态，并区分「这台设备已配置该项目」和「还没配置」；没配置的设备不能选，除非设备策略允许自动克隆到托管目录。

代码怎么到另一台设备：靠 git remote，不靠 Hub。执行设备从 remote 拉基线，完成后把任务分支推到 remote；其他人审阅时看 Hub 转来的改动摘要，或者直接看 PR。

### 5.8 安全模型

把任务派给别人的设备，等于在别人的机器上执行代码。这是本项目和 Orca 的配对模型差别最大的地方，规则如下：

1. **设备主人说了算**。每台设备有一份策略：谁可以派任务（只有自己、指定成员、全组织）、哪些项目可以被派、允许的最高权限模式、收到任务是自动接受还是要人点、并发上限。
2. **默认值是用户定的**（D27、D28；最早是默认只有主人自己能派）：组织里的成员都能派、全部项目、agent 提供的权限模式都能用（跳过所有审批的模式 agent 本来就不提供）；别人派来的任务要主人点接受、同时最多跑 2 个、审批发起人和主人都能答。主人可以收紧成只有自己或指定成员、只能用「每次询问」。团队共享的服务器由管理员设策略。
3. **审批谁来答**。默认发起人和设备主人都能答，先答为准；设备策略可以收紧成只有设备主人能答。远程发起的任务不允许使用「跳过所有审批」的权限模式，除非设备策略明确放开。
4. **agent 的登录留在设备上**。Hub 不接触任何模型订阅或 API key。
5. **任务用的是执行设备主人的模型账号**。派给别人的设备，消耗的是对方的订阅。AMO Studio 做远程会话时的结论是个人订阅不能给别人用，所以它只允许配对自己的设备，并写明以后要开放给同事只走 API key 渠道。本项目按设备分三类：
   - 自己的设备：不限；
   - 团队共享的服务器：用团队账号或 API key；
   - 别人的个人设备：默认不可派，设备主人可以在设备策略里打开（已定，见 decisions.md D23）。打开时界面说明会消耗主人自己的账号，并建议这台设备改用 API key 渠道。

   具体以所用订阅的条款为准，开放跨成员派发前要确认。Claude Agent SDK 的文档对第三方产品使用 claude.ai 登录有限制，见 D23。
6. **代码不经过 Hub**。Hub 只转发和保存会话事件、改动摘要；是否上传 diff 正文是组织级开关，默认只在请求时由设备临时提供。
7. **设备身份**。设备用 Ed25519 密钥向 Hub 认证，入网要所有者或管理员批准，可以单独吊销。Hub 令牌存在系统凭据库里，不通过环境变量传给 agent 跑的命令。
8. **审计**。派发、审批决定、收尾操作、策略修改都记审计日志。

### 5.9 数据和同步

不用 CRDT。规则只有三条：

- 组织任务的元数据（标题、状态、指派）以 Hub 为准，Host 缓存一份供离线查看。
- 执行状态和会话事件以执行设备为准，单向追加到 Hub。Host 本机有待发队列，断线重连后按序号补发。
- 个人任务只在本机，不上传。

Hub 下发给设备的指令都带编号，设备按编号去重，重复送达不会重复执行。

### 5.9.1 组网现在做到哪了

2026-12-14 做了第一版（M3），在同一台电脑上用几个 Host 走通了；两台真电脑之间还没试过（见 [backlog.md](backlog.md)）。下面是实际的做法，和上面几节的设想不一样的地方单独列出来。

**包和模块**

- `packages/hub`：组织服务。一个 SQLite 文件（数据目录下的 `hub.db`）存成员、设备、加入申请、组织任务板、会话内容的副本和审计记录；一个 HTTP 服务只接受 WebSocket 升级（`/hub/link`）；一个 UDP 端口应答局域网发现。它只依赖 `protocol` 和 `kernel`。
- `packages/modules/src/org`：这台设备和组织的关系。创建、申请加入（发出后隔几秒问一次结果）、处理别人的申请、退出；上报能力和策略；把主机转来的派发和命令交给本机的命令总线；把组织任务的事件往主机传；把对别的设备的操作经主机转过去。
- `packages/transports/src/hub-link.ts`：设备连主机的这一头（握手、加密、重连、请求和应答配对）和局域网发现的客户端。
- `packages/protocol/src/link.ts`、`secure.ts`：设备和 Hub 之间的消息、核对码和加密的算法。`secure.ts` 只在 Node 里用，从 `@amotask/protocol/node` 引。
- `host` 把它们装起来：`org` 模块要启动、创建、销毁 Hub 时调 host 给它的接口，自己不认识 `hub` 包；命令总线的权限检查（`policy`）交给 `org` 模块的设备策略。

**申请加入和连接**

- 每台设备、每个 Hub 一对 Ed25519 密钥。设备的密钥放在数据目录的 `device-key.json`（只有本人能读），还没有放进系统凭据库。
- 申请加入（D27，代替了原来的邀请码和 SRP 配对）：还没加入的设备连上主机，握手时主机亮出公钥并用它给握手内容签名，设备验签名、记下这把公钥；设备也用自己的私钥签名，证明申请里写的公钥是它的。之后在加密的信道里发一条请求：申请（名字、设备公钥、上报的能力）、问结果、或者撤回，主机答完就断开。同一台设备重复发就是问结果，所以申请的设备隔几秒连一次，直到批准（拿到成员和设备编号，转成平时的连接）或者被拒绝。主机上同时最多留 30 个等批准的申请，7 天没人处理的清掉。
- 核对码：6 位数字，由主机的公钥和申请设备的公钥算出来，申请的设备和批准的人两边都显示。有人在中间冒充其中一方的话，两边的数对不上。它不强制核对，位数也短，比原来「两边都得知道邀请码」弱，见 backlog。批准时可以选「作为新成员」（所有者和管理员）或「是我的另一台设备」（任何成员，只能认到自己名下，申请里填的名字不算数）。
- 平时的连接：设备主动连出去（`ws://`），每次用一次性的 X25519 密钥交换，两边各用身份私钥给握手内容签名（设备据此认出主机，主机据此认出设备），导出的密钥用 AES-256-GCM 给每一帧加密，帧带计数器，被改过、重放、乱序的都会被拒绝。没有用 TLS：自签名证书在桌面应用自带的 Node 里不好生成和校验；用到的算法都是 `node:crypto` 现成的。
- 局域网发现没有用 mDNS：往广播地址发一个 UDP 包，创建了组织的设备应答组织名、所有者的名字、主机名和端口。广播过不了路由器，所以界面上搜索时还会把这台电脑每个内网地址所在的 /16 挨个问一遍（同一个包，直接发到每个地址；只问 10.x、172.16–31.x、192.168.x，VPN 和虚拟网卡不算；每 15 毫秒发 512 个，六万多个地址两秒左右发完），别的网段上的组织也找得到。搜不到时手动填主机地址。连着几次连不上主机时，设备会再找一遍，主机换了地址也能接上（还是要对得上加入时记下的公钥）。

**任务怎么到另一台设备**

- 派发（`org.dispatch`）在目标设备上建一个只有标题的任务，和本机新建任务一样不发给 agent（D10），在哪里干活同样必须明确选（D9）。任务编号由发起的设备生成，送到之前它就在组织任务板上：`outbox`（主机不在线，记在发起的设备上）→ `queued`（目标设备不在线，在主机上排队）→ `pending`（等设备主人点接受）→ `delivered`，或 `rejected`。
- 送到之后，它就是目标设备上的一个普通任务，那台设备的主人在自己的界面上照常操作。发起人对它做的事（发第一条需求、发消息、批准、回答、收尾、放弃）是同一批命令，包在 `org.relay` 里经主机转到目标设备的命令总线，入口是 `hub`、身份是发起的成员；能转哪些命令列在 `ORIGIN_ALLOWED.hub` 里。
- 目标设备把组织任务的事件（它本机事件日志里的原样）按序号传给主机，主机记下传到了哪，断线重连后接着传。主机用这些事件维护组织任务板和一份会话内容，再把原始事件转给正在看这个任务的设备。
- **没有用 §5.5 说的 `remote` 适配器。** 查看端不在本机再建一份任务和会话，而是直接显示主机转来的事件和主机上存的内容：界面的任务页对别的设备上的任务用 `RemoteClient`（同样的 `command`、`query`，底下是 `org.relay` 和 `org.remoteQuery`）。这样组织里任何成员看到的都是同一份，执行设备的主人在本机操作也不会和远程的状态对不上。
- 会话内容和任务状态在主机上有副本；代码不经过主机：改动列表和 diff 是查看时现向执行设备要的（`org.remoteQuery`），那台设备不在线就看不了。

**设备策略**（`org.setPolicy`，只能在这台设备上改）

谁可以派（只有主人、指定成员、全组织）、别人可以派哪些项目、别人派来的任务能不能用「每次询问」以外的权限模式、收到别人派来的任务要不要主人点接受、别人派来的任务同时最多跑几个、审批和提问是发起人和主人都能答还是只有主人能答。默认是最小的：只有主人自己（从他的其他设备）能派。主人自己从另一台设备派来的任务不受这些限制。检查在目标设备的命令总线上做，主机也会按设备上报的策略先查一遍，为的是给出明白的理由。别的设备只能操作组织派到这台设备上的任务，而且只有发起人、协作成员和设备主人能操作；本机自己的任务别人看不到。

**协作成员**（D40，`org.addParticipant`、`org.removeParticipant`）

- 组织任务（`OrgTask`）上有一份 `participants`（成员编号）。协作成员能发的命令是固定的一组：`session.send`、`session.interrupt`、`session.configure`、`approval.respond`、`question.answer`、`run.switchAgent`；别的命令（开始、重新打开、收尾、放弃、归档、改名）在执行设备的命令总线上被策略检查拦下。
- 加减走一条单独的路，不是转发命令：界面发给本机的 org 模块 → 主机（查发的人是不是发起人、设备主人，或者是协作成员自己要退出；任务送到了没有）→ 执行设备（按派发策略决定让不让加，记进 `org_local.participants`）→ 主机改任务板、记审计、通知所有设备。名单在执行设备上那份是把关用的，主机上那份是给界面和「轮到谁答」用的。
- 发起人加人按执行设备的派发策略（能给这台设备派任务的人才行）；设备主人自己加不受限。审批和提问谁能答，协作成员和发起人一样看 `approvals` 那一项。
- 成员不在组织里了（被移除、最后一台设备退出），主机把他从所有任务的协作成员里拿掉。
- 用户消息（`Item` 的 `user`）带 `by`：经主机从别的设备发来的记发的那个成员，在执行设备上发的不记。第一条需求经 `run.start` → `session.start` 的 `by` 带过去。界面据此在不是我说的话上写名字；发给 agent 的内容不变。

改策略的命令（`org.setPolicy`）只带要改的那几项，没带的保持原样；它的校验不能补默认值（`DevicePolicyPatchSchema`），不然每改一项别的项都被默认值盖掉。界面上是改完点「保存」，把整份策略一起交上去。

成员跟着设备走：一个成员的最后一台设备被移出或自己退出后，这个成员也一并移除（所有者除外，主机不能移除）。

**同一台设备重新加入原组织**（D39）

- 退出或被移除后，本机清空组织任务板、收件和待发队列，保留已接任务的来源和会话索引。`org_active` 只取组织编号、主机公钥、执行设备编号都与当前身份相符的记录。没有加入或加入别的组织时，原任务仍能在本机操作，但不会向别的组织上传，也不接受它的远程操作。
- 重新获批时不复用旧身份。同步时执行端报出原组织派到本机的任务编号，Hub 只把同一设备公钥名下、原设备已退出且本机确实接过的单改挂到新编号上。任务编号、发起人不变。执行端从最早缺失的事件接着传；主机按每批任务原来已收的序号去重，避免补旧单时让新单倒退或重复记审计。
- 如果旧版退出时已经清掉来源，主机提供同一公钥用过的设备编号。执行端核对原组织、原设备、主机上已送达的单和本机派发建单事件，从本机日志重建索引后再同步。不能只凭同名成员、同名电脑或主机发来的任务编号认领本机任务。

**执行设备退出之后归档它的单子**（D41，`org.shelve`）

- 执行设备退出或被移出后，它的单子还在任务板上，指着一个已经不在设备名单里的编号，命令转不过去。界面按「任务的设备不在名单里」认出这种情况（`deviceGone`），不显示成等人处理。
- `org.shelve` 只改主机上的任务板：把任务标成归档，并在 `OrgTask.shelved` 里记下谁、什么时候做的；放回时清掉。能做的是发起人、所有者、管理员；设备还在组织里时主机拒绝（那种情况照常把 `task.archive` 转给执行设备）。任务的状态、对话副本都不动。
- 同一台设备重新加入、接回任务时（D39），主机顺手清掉 `shelved` 和归档标记，单子回到任务板。

**主机不在线时**

本机功能照常；组织任务板是上次同步的内容；派给别的设备的任务记在本机（`outbox`），主机回来后发出；对别的设备上的任务的其他操作会失败并说明主机不在线；执行设备上的事件本来就在它的事件日志里，主机回来后从上次的位置补传。

**审计**

主机记下：创建组织、加入申请和批准或拒绝、移除设备和成员、改角色、改策略、派发、撤回、拒绝，加减协作成员、归档和放回执行设备已退出的单子，以及转发的开始、审批、回答、收尾、放弃、换 agent、归档。在执行设备上直接做的审批和收尾也会记（从传上来的事件里认出来），记在设备主人名下。日常的对话消息不记。组织里的成员都能看。

**还没做的**

团队共享的服务器（无界面 Host、单独运行 Hub、把 Hub 挪走）；任务编号在组织范围内唯一；给别的设备上的任务附图片、换 agent、选基线分支；托盘面板里显示别的设备上的事；退出应用后 Host 留在后台。细节见 [backlog.md](backlog.md)。

### 5.10 仓库结构

```
AMOTask/
  apps/
    desktop/          Electron 主进程、preload、打包配置
  packages/
    protocol/         命令、事件、查询的 zod schema（三层共用，不依赖任何包）
    kernel/           命令总线、事件日志、数据库、子进程管理
    modules/          功能模块，一个模块一个目录：
                      project、task、run、workspace、session、terminal、inbox、device、org、notify、settings
    agent-adapters/   claude、codex、acp、pty（session 模块使用）
    transports/       入口适配：本机 HTTP 和 WebSocket、Hub 连接、MCP 服务
    hub/              组织服务：成员、设备、组织任务板、路由、事件存储
    host/             把内核、模块、入口适配装配成 Host 进程；创建组织后在同一进程里启动 hub
    ui/               React 界面，只依赖 protocol
    cli/              amotask 命令行：无界面 Host、单独运行 Hub、设备入网、环境检查
    testkit/          假 agent、假 Hub、临时 git 仓库
  docs/
```

包之间的依赖方向只有一个：`protocol` ← `kernel` ← `modules` ← `transports` ← `host`。`ui` 和 `cli` 只依赖 `protocol`。`hub` 只依赖 `protocol` 和 `kernel`，不依赖任何功能模块，所以既能内嵌在 Host 里，也能单独运行。`host` 不依赖 Electron，保证能无界面运行。

### 5.10.1 Host 的生命周期、版本和日志

- **跟随应用，不跟随窗口**（已实现，D20）。Host 还是单独的进程（用 Electron 自带的 Node、`detached` 拉起），所以关掉窗口、应用崩溃都不打断正在跑的任务。退出应用时（托盘的「退出」、⌘Q、Windows 上关窗且设置成不留在托盘），桌面壳把自己拉起的 Host 一起停掉：先查有没有在进行的任务（排队中、准备中、进行中、等你处理、收尾中），有就弹框说清楚会打断什么，人确认了再停。是不是自己拉起的看 `host.json` 里的 `launchedBy: "desktop"`（拉起时通过环境变量交给 Host）；在终端里起的 Host 没有这个标记，退出应用不管它。关机、注销时不弹框。以后要这台电脑不开窗口也接任务（M3、M4 的无界面 Host）时，再加「退出后留在后台」的选项。

- **版本**（已实现）。桌面壳用自带的 `host.mjs` 算一个构建号，拉起 Host 时通过环境变量交给它，Host 写进 `host.json`。桌面壳启动时如果发现正在跑的 Host 构建号对不上（应用更新过、Host 还是之前起的），界面顶上提示，由人点「重启 Host」：请旧的停下，等它退出，按现在的版本拉起来，窗口重新连。不自动重启，有任务在跑时写清楚会打断什么。
- **日志**（已实现）。Host 把 `console` 的输出和没接住的错误写到数据目录的 `logs/host.log`，超过 5MB 滚动，最多留三份。

### 5.11 装上就能用

三条规则，新功能不能违反：

- **单机不需要任何前置设置**。不注册、不登录、不部署。首次启动只做检测：
  - 找 git、Claude Code、Codex，检查是否已登录；
  - 从 Claude Code 和 Codex 的本机会话记录里找出最近用过的仓库，列出来让人选一个；
  - 都找到就直接进看板。缺哪一项只提示那一项，并且不拦着人先用已有的。

  现在做到的：第一次打开（没有项目也没有任务）显示欢迎页，列出 git 和各个 agent 检测到没有，缺的只说那一项，然后引导添加第一个项目；同样的检测结果在「设置 → 环境」里随时能看。登录状态和最近用过的仓库还没有检测。
- **新建任务只需要一个标题**。必填的是标题、项目，和「在哪里干活」。agent、权限、执行设备都有默认值：第一次用内置默认（本机、每次询问、检测到的第一个 agent），之后沿用上次的选择。这些收在「更多选项」里，对话框里用一行字显示当前会用什么。
- **新建时不发给 agent，需求在任务里提**（用户在 2026-12-12 定的）。新建对话框里只起标题，任务建好后停在「待办」，agent 这时什么都没收到，工作区也还没建。进了任务页，发起人在对话框里写下具体需求，发出去的这第一条消息才触发开始：`run.start` 按顺序记下需求、排队、准备工作区、启动 agent 会话，这条需求就是会话里的第一条消息。这样做是为了把「登记一件事」和「把活交给 agent」分开：标题可以随手记，需求可以想清楚再写。`task.create` 仍然接受直接带需求（命令行、以后的派发），那种情况默认立刻开始。
- **选了 worktree，可以再选从哪个分支开始**。默认是项目目录现在所在的分支，可以换成别的本地分支；项目的分支是每次现查的（`project.git`），不存。合并时目标就是这个基线分支，项目目录不在这个分支上时不合并，也不替人切分支，只说明原因。
- **「在哪里干活」是唯一没有默认值的选项**（用户在 2026-12-12 定的）。选了项目就必须在「独立的 worktree」和「直接在项目目录里」之间明确选一个：对话框里用一整块醒目的提醒，不预选、不记上次的选择；没选就点创建，提示创建失败。Host 这边同样把关：`task.create` 带了项目却没带 `workspaceMode` 会被拒绝，所以命令行和以后的 Hub 也绕不过去。系统也不替人换方式：选了 worktree 却建不了（不是 git 仓库、还没有提交），任务失败并说明原因，不会悄悄改成直接在目录里干活。这样做的理由是，agent 会不会直接改项目目录里的文件，后果差别太大，不能让人在不知情的情况下被默认值决定。
- **团队功能不引入新的安装步骤**。创建组织是应用里的一个按钮，加入组织是搜到它、填名字、等批准（§5.7）。

衡量标准：从装好应用到第一个任务开始执行，不离开应用，不超过三次点击加一句需求。

## 6. 功能拆分

优先级：P0 是 M1 单机闭环必需，P1 是 M2–M3，P2 是 M4 及以后。

### A. 桌面壳与基础

| 功能 | 优先级 |
|---|---|
| 窗口、托盘常驻、单实例 | P0 |
| App 启动和守护 Host；Host 独立于窗口存活，退出应用时一起停掉（D20） | P0 |
| 设置页：数据目录、默认 agent（工作区模式没有默认值，见 §5.11） | P0 |
| 外观：跟随系统（默认）、浅色、深色三选一；跟随系统时，系统切换外观界面立即跟着变 | P0 |
| 系统通知；托盘图标显示「等待你」数量 | P1 |
| 首次启动：自动检测 git、Claude Code、Codex 和最近用过的仓库，检测到就直接可用，缺什么只提示那一项 | P0 |
| 环境检查页：git、各 agent CLI 的安装和登录状态 | P1 |
| 自动更新（有会话运行时不自动重启 Host） | P1 |
| 中英文界面 | P2 |

### B. 项目

| 功能 | 优先级 |
|---|---|
| 添加本地仓库，识别基线分支和 remote | P0 |
| 项目配置文件：setup 脚本、`.worktreeinclude`、默认 agent、默认基线 | P1 |
| 非 git 文件夹作为项目（只能用原地模式） | P2 |

### C. 任务

| 功能 | 优先级 |
|---|---|
| 新建任务：只起标题、选项目、明确选在哪里干活（worktree 或直接在项目目录里，必选，没有默认值）；agent、权限、设备沿用上次的选择，收在「更多选项」里。建好后停在待办，不发给 agent；发起人在任务里发出第一条具体需求时才开始 | P0 |
| 看板：待办、进行中、待审阅、完成；卡片显示状态、分支、是否在等人 | P0 |
| 任务页：对话、改动、终端、Git 操作条 | P0 |
| 「需要你」汇总：所有待审批、待回答的事 | P1 |
| 筛选和搜索；按项目、成员、设备 | P1 |
| 任务依赖、排队、并发上限 | P2 |
| 提示词模板 | P2 |

### D. Agent 会话

| 功能 | 优先级 |
|---|---|
| Claude 适配器 | P0 |
| 对话界面：markdown、流式、工具调用折叠、生成中追加消息、中断 | P0 |
| 审批卡片：批准、拒绝、本次会话内总是允许 | P0 |
| 提问卡片：选项或自由回答 | P0 |
| 模型、思考强度、权限模式切换 | P1 |
| Codex 适配器 | P1 |
| 会话恢复：Host 重启后标记中断，发一条消息即可接着聊（已提前做了） | P1 |
| 换个 agent 接着做：同一个任务、同一个工作区里换 agent，交接的话自动写好（已做，`run.switchAgent`；D22，不做一个任务多个会话） | P1 |
| 终端兜底（PTY 适配器） | P1 |
| 附件：图片、文件引用 | P2 |
| ACP 适配器 | P2 |

### E. 工作区与 Git

| 功能 | 优先级 |
|---|---|
| worktree 模式：创建、进度、取消、失败重试 | P0 |
| 改动查看：文件列表、diff、对比基线 | P0 |
| 提交（agent 起草提交信息） | P0 |
| 合并进基线；清理 worktree 和分支 | P0 |
| 丢弃任务 | P0 |
| 分支模式、原地模式 | P1 |
| 推送并开 PR | P1 |
| 冲突时交回 agent 解决 | P1 |
| 改动行批注，一起发回会话 | P1 |
| 保留分支清单；工作区资源总览和批量清理 | P2 |

### F. 组织与网络

| 功能 | 优先级 |
|---|---|
| 内嵌 Hub：任何一台设备创建组织后成为主机 | P1 |
| 加入组织：局域网里搜到（含别的网段），填名字申请，所有者或管理员批准；搜不到时手动填地址 | P1 |
| 主机不在线时本机照常、派发排队、回来后补传 | P1 |
| 设备入网、在线状态、能力上报（agent、项目） | P1 |
| 组织任务板：成员都能看到组织任务 | P1 |
| 派发到指定设备；设备离线时排队 | P1 |
| 远程对话：实时看别的设备上的会话，发消息，答审批和提问 | P1 |
| 设备策略：谁能派、哪些项目、最高权限、接单方式 | P1 |
| 审计日志 | P1 |
| 角色和权限细化 | P2 |
| 任务协作成员：把组织成员加进任务一起对话、答审批 | P1 |
| 任务评论、@ 成员 | P2 |
| 无界面 Host，作为系统服务安装 | P2 |
| 把 Hub 挪到独立服务器 | P2 |
| 网页端、移动端（直连 Hub） | P2 |

### G. 编排进阶

| 功能 | 优先级 |
|---|---|
| 给 agent 的 MCP 工具：读任务、写进度和交接 | P1 |
| 定时任务 | P2 |

不做 agent 拆子任务和协调者任务（一个 agent 拆分工作、派给多个 agent、汇总结果），见 D22。

## 7. 里程碑

每个里程碑的完成标准都是「在 Windows 和 macOS 上各跑通一遍」。

| 里程碑 | 内容 | 完成标准 |
|---|---|---|
| **M0 地基** | monorepo、`protocol`、内核（命令总线和事件日志）、一个走通的模块、App 壳、testkit 里的假 agent、依赖检查测试、双平台 CI 出安装包 | 两个平台都能安装打开；界面只通过命令和假 agent 对话；不开界面也能用命令跑通同一条流程 |
| **M1 单机闭环** | 项目、任务看板、Claude 适配器、对话和审批和提问、worktree 创建、改动查看、提交、合并、清理 | 一个人在一台电脑上完成「提需求 → 对话 → 审阅 → 合并 → 清理」 |
| **M2 单机完善** | Codex、会话恢复、终端兜底、通知和「需要你」、分支模式、PR、环境检查、签名和自动更新 | 可以给团队内部日常使用 |
| **M3 组织与组网** | 内嵌 Hub、创建和加入组织、设备入网、组织任务板、派发、远程对话和审批、设备策略、审计 | A 电脑下任务指定 B 电脑执行，A 实时对话、审批并完成合并 |
| **M4 协作与编排** | 权限细化、评论、任务依赖和队列、无界面 Host、ACP、网页端和移动端（不做 agent 拆子任务，D22） | 按需排期 |

做到哪了记在 [roadmap.md](roadmap.md)，不在这里重复。M1 里有两项挪到了 M2（内嵌终端、创建 worktree 时的进度和取消），原因见 [decisions.md](decisions.md) D12。

M1 和 M3 是两个最大的里程碑。M3 开始前，`protocol` 里的事件模型要已经稳定，因为 Hub 存的就是这些事件。为此 M1 里就按「事件只追加、带序号、可续传」来写会话存储，即使当时只有本机在用。

## 8. 风险

| 风险 | 应对 |
|---|---|
| agent 的接口变化快（Claude Agent SDK、Codex app-server 都在频繁发版） | 全部隔离在适配层后面；启动时探测版本；testkit 里用录制的事件流做回放测试 |
| Windows 上清理 worktree 失败（文件占用、长路径） | 清理前结束工作区下的所有子进程；失败时保留并可重试；打开 `core.longpaths` |
| 远程执行的安全问题 | 设备主人说了算，别人派来的任务默认要主人点接受；远程任务不能跳过审批；全程审计 |
| 跨成员派发可能违反模型订阅的条款 | 先只做自己的设备和团队共享服务器；派给别人的个人设备默认关闭，主人打开时说明会消耗自己的账号（§5.8 第 5 条）；对外发布或开放前向 Anthropic 确认 |
| 远程协议还没在两台真电脑之间验证过（AMO Studio 的远程会话只在本机两个实例间测过） | M3 的完成标准就是一台 Windows 和一台 Mac 之间实测 |
| Windows 上安全软件误报（AMO Studio 的 PowerShell 编码命令曾被报成木马） | 不用 `-EncodedCommand`；能用 Node 接口做的不调 PowerShell；安装包签名 |
| Host 重启打断正在跑的会话 | 会话可恢复；更新需要重启 Host 时由人点，有会话在跑时不自动重启 |
| 双平台签名和公证的成本 | M0 就把签名流程跑通，不留到发布前 |
| 主机是一台会关机的个人电脑 | 单机功能不依赖 Hub；主机不在线时本机照常、组织任务只读、派发排队；可以把 Hub 挪到常开的服务器 |
| 局域网发现不了主机（公司网络常屏蔽 mDNS，Windows 首次监听会弹防火墙提示） | 保留手动填主机地址；创建组织时说明防火墙提示要点允许 |
| 同步逻辑变复杂 | 坚持 §5.9 的单向权威规则，不引入双向合并 |

## 9. 待确认的决定

已经定下来的产品决定记在 [decisions.md](decisions.md)。下面是还开着的，和当时的建议。

| 决定 | 建议 |
|---|---|
| Hub 部署在哪 | 已定（2026-12-12）：默认内嵌在创建组织的那台设备里，不另外部署；以后可以挪到服务器 |
| 是直接复用 AMO Studio 的代码，还是只借鉴设计 | 按 §3.4 的清单搬模块（同栈、MIT），搬的时候去掉 Windows 专属写法 |
| 跨成员派发用谁的模型账号 | 已定（2026-12-14，D23）：用执行设备主人的账号，agent 和登录都留在那台设备上；派给别人的个人设备默认关闭，设备主人可以打开；对外发布或开放跨成员派发前确认订阅条款 |
| 首批支持哪些 agent | Claude Code 和 Codex |
| AMOTask 是 AMO 系列的一员（共用 AMO 平台的账号和更新），还是独立产品 | 独立产品，账号在自己的 Hub 上；以后需要再接 AMO 平台 |
| 远程任务的审批默认由谁答 | 照建议做了（2026-12-14，D25）：发起人和设备主人都能答，先答为准；设备主人可以在策略里收紧成只有自己能答。这是 AI 按建议定的，用户还没看过 |

## 参考

- Orca：[仓库](https://github.com/stablyai/orca)、[运行方式](https://orca.dev/docs/ways-to-run)、[Remote Orca Servers](https://orca.dev/docs/remote-servers)、[Worktrees](https://orca.dev/docs/model/worktrees)、[Orchestration](https://orca.dev/docs/cli/orchestration)、[插件 Host API](https://github.com/stablyai/orca/blob/main/docs/reference/plugin-host-api.md)
- Claude Agent SDK：[TypeScript 参考](https://code.claude.com/docs/en/agent-sdk/typescript)
- Codex：[App Server](https://developers.openai.com/codex/app-server)
- ACP：[协议概览](https://agentclientprotocol.com/protocol/overview.md)、[TypeScript SDK](https://github.com/agentclientprotocol/typescript-sdk)
- AMO Studio：`AgentMonitorOverlay` 仓库的 `README.md`、`AGENTS.md`、`studio/plans/done/remote-session.md`、`studio/plans/host-structure.md`、`studio/plans/macos.md`、`studio/spikes/RESULTS.md`
