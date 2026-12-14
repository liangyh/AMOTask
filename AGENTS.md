# 给 AI 的协作规则

这份文件写给在这个仓库里干活的 AI（Claude Code、Codex 或别的）。它说明这是什么项目、哪些规则不能破、怎么验证。人也可以读。

## 这是什么

AMOTask：跨 Windows 和 macOS 的多任务编排桌面应用。在应用里建任务，交给本机的 AI agent（现在是 Claude Code 和 Codex）处理，对话、审批、提问都在任务里完成；每个任务可以在独立的 worktree 里干活，做完合并并清理。以后要支持多人、多设备，把任务派给指定的设备。

动手之前先读这几份：

| 文档 | 内容 |
|---|---|
| [docs/architecture.md](docs/architecture.md) | 技术架构：三层结构、命令驱动、模块划分、各项功能的设计 |
| [docs/decisions.md](docs/decisions.md) | 产品决策记录：定了什么、谁定的、为什么 |
| [docs/roadmap.md](docs/roadmap.md) | 里程碑和进度：做完了什么、接下来做什么 |
| [docs/backlog.md](docs/backlog.md) | 没验证的、已知的缺口、技术债 |
| [docs/design/README.md](docs/design/README.md) | 界面设计的索引，以及设计稿和实现的出入 |

## 语言

- 和人交流、写文档、写代码注释、写提交信息，都用简体中文。
- 代码里的标识符、命令、文件路径、专有名词保持原文。
- 给人看的界面文字和报错要说人话：说清楚发生了什么、接下来能做什么，不要只给错误码。

## 常用命令

需要 Node 24 或更新的版本。包管理用 npm workspaces，不要换成 pnpm 或 yarn。

| 命令 | 作用 |
|---|---|
| `npm run verify` | 类型检查、依赖规则、测试、构建，全跑一遍。**改完代码必须跑，全过才算完** |
| `npm run typecheck` | 只做类型检查 |
| `npm test` | 只跑测试 |
| `npm run check:deps` | 只检查包之间的依赖方向 |
| `npm run desktop` | 构建并启动桌面应用（开发时数据在仓库的 `.data/` 里） |
| `npm run host` | 只启动 Host，用浏览器打开它打印的地址 |
| `npm run cli -- <子命令>` | 命令行：`status`、`cmd`、`query`、`watch`、`demo`、`stop` |

## 架构上不能破的规则

这些规则由 `scripts/check-deps.mjs` 和测试把关，但不要等检查报错才想起来。完整说明在 architecture.md §5.4。

1. **依赖方向只有一个**：`protocol` ← `kernel` ← `modules` ← `transports` ← `host`。`ui`、`cli`、`desktop` 只依赖 `protocol`。`hub`（组织服务）只依赖 `protocol` 和 `kernel`，由 `host` 装配进来；功能模块不认识它。
2. **界面不碰业务逻辑**。界面只做三件事：发命令、做查询、收事件。界面自己不改状态，不读写文件，不调 git。
3. **功能模块之间不互相调用**，也不互相 import。跨模块的流程全部写在 `run` 模块里：它听事件、查公开的查询、发命令。
4. **改状态的只有命令**；查询只读；发生过的事都是事件，事件只追加、带序号。
5. **新增一条命令、事件或查询，只在 `packages/protocol/src/messages.ts` 里加定义**，类型和校验都从那里推导。
6. **agent 的差异全部收在适配器后面**（`packages/agent-adapters`）。别的地方不能出现「如果是 Claude 就……」。适配器用 `capabilities` 声明自己支持什么，界面和 Host 按声明办事。
7. **git 一律直接调系统的 `git`**（不经过 shell，带超时），不用 git 库。行为要和人在终端里看到的一致。
8. **Host 不依赖 Electron**，要能无界面运行。

## 产品上不能破的规则

这些是用户定的，来龙去脉在 [docs/decisions.md](docs/decisions.md)。改到相关的地方时先去读。

- **任务在哪里干活，必须由人明确选**（D9）。不给默认值，不记上次的选择，不替人换方式。由此推出的做法（这句是 AI 的理解，不是用户原话）：凡是会决定 agent 是否直接改用户文件的选项，都按这个标准来。
- **新建任务只起标题，不发给 agent**（D10）。agent 第一次收到内容，是发起人在任务里发出第一条需求的时候。
- **装上就能用**（D8）。单机使用不需要注册、登录、部署服务器。新功能不能引入必填的前置设置。
- **不动用户没让动的东西**。合并冲突、主工作区不干净或不在基线分支上时，停下来说明原因，不替人切分支、不强行合并、不改主工作区的索引。
- **破坏性的操作先说清楚后果再让人确认**。比如放弃任务会删掉 worktree 和里面的改动，确认框里要写明。
- **界面方向**（D5、D6、D31）：深色专业，同时有浅色、默认跟随系统；macOS 和 Windows 各自贴近原生；任务页对话一直在中间，改动、终端、信息在右边的面板里；琥珀色只用在「等你处理」上。
- **agent 生成的内容不全信**。显示成 Markdown 时不渲染原始 HTML，链接只认 http 和 https，图片不加载。
- **设备的主人说了算**（D23、D25）。别人经组织派来的任务、转来的命令，让不让在这台设备上执行由这台设备的策略决定，默认只有主人自己能派；策略只能在这台设备上改。agent 的登录留在执行任务的设备上，组织服务不接触任何模型账号，也不存代码。

## 怎么干活

- **先看再改**。改一个模块之前读它的测试，测试说明了它该有的行为。
- **每个行为变化都要有测试**。测试放在 `packages/testkit/src`，用真的 Host、真的 git 仓库（临时目录里现建的），agent 用按剧本走的替身，不调用模型。
- **测试要能在 Windows 上过**。别假设路径分隔符和换行符；测试里的临时仓库要关掉 `core.autocrlf`。
- **界面改动要实际看一眼**。启动测试用的 Host（`.claude/launch.json` 里的 `amotask-host-test`，数据在 `.data-test/`，和正在用的数据分开），在浏览器里走一遍，不要只靠类型检查。
- **组网的改动用两个测试 Host 看**。`amotask-host-test` 和 `amotask-host-test2`（数据在 `.data-test2/`）都带 `--org-local`：组织服务只监听回环地址，不在局域网里广播，也不会弹系统的防火墙提示。一个创建组织，另一个加入。别把真实的项目加进测试 Host，用临时目录里现建的仓库。
- **会花钱或有副作用的验证，先说再做**。用真的 Claude Code 或 Codex 验证会消耗用户的订阅额度；打开终端、弹窗口会打扰到正在用电脑的人。
- **如实说明验证到了哪一步**。没验证的写进 [docs/backlog.md](docs/backlog.md) 的「做了但没验证过的」，不要说成做完了。
- **做完一项功能，更新 [docs/roadmap.md](docs/roadmap.md)**；产品上有新的决定，在 [docs/decisions.md](docs/decisions.md) 末尾加一条，写明是谁定的。
- **提交和推送都等人说了再做**。提交信息用中文，格式是 `类型: 做了什么`（`feat`、`fix`、`test`、`docs`、`ci`），正文用列表说明改了什么、为什么。目前直接提交在 `main` 上。
- **不要把本机路径、账号、令牌写进仓库**。仓库是公开的。

## 目录

```
apps/desktop/          Electron 桌面壳：窗口、托盘、拉起 Host
packages/protocol/     命令、事件、查询的定义（所有包共用）
packages/kernel/       命令总线、事件日志、数据库
packages/modules/      功能模块：device、project、task、session、workspace、terminal、run、org
packages/agent-adapters/  各家 agent 的适配器：claude、fake（演示用）
packages/transports/   本机 HTTP 和 WebSocket 接口；设备连组织主机的连接和局域网发现
packages/hub/          组织服务（Hub）：成员、设备、邀请码、组织任务板、转发、审计。创建组织的那台设备的 Host 在同一个进程里启动它
packages/host/         把上面的装配成 Host 进程
packages/ui/           React 界面
packages/cli/          amotask 命令行
packages/testkit/      测试用的 Host 和全部测试
docs/                  架构、决策、进度、待办、设计
scripts/               构建、依赖检查、版本号
```
