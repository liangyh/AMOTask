# AMOTask

跨 Windows 和 macOS 的多任务编排平台：在应用里提任务，交给本机的 AI agent 处理，对话和审批都在任务里完成。

文档：

- [docs/architecture.md](docs/architecture.md)：技术架构
- [docs/roadmap.md](docs/roadmap.md)：里程碑和开发进度
- [docs/decisions.md](docs/decisions.md)：产品决策记录
- [docs/backlog.md](docs/backlog.md)：待办和技术债
- [docs/design/README.md](docs/design/README.md)：界面设计（源文件和截图）
- [AGENTS.md](AGENTS.md)：给 AI 的协作规则

## 现在到哪了

M0（地基）做完了：命令总线、事件日志、功能模块、本机接口、界面和桌面壳已经连通。

M1（单机闭环）的功能做完了，Windows 真机还没验证。完整的进度见 [docs/roadmap.md](docs/roadmap.md)。现在能做的：

- 已接入真的 Claude Code 和 Codex。用本机装好的 agent 和你现有的登录，流式输出、审批、提问都在任务里完成。
- 新建任务时只起一个标题，不会发给 agent。任务建好后停在「待办」；进了任务页，写下具体需求发出去，agent 才开始干活。
- 任务要选一个项目（本机的一个目录），并且必须明确选在哪里干活，不选建不了任务：
  - 独立的 worktree：给任务新建一个分支和一个独立的工作目录（放在数据目录下，不在仓库里），agent 在里面干活，你的项目目录不受影响。项目得是 git 仓库。
  - 直接在项目目录里：不建分支，agent 直接改项目目录里的文件。

  两种方式下，改文件、跑命令之前都会先问你。
- 任务页的「改动」里能看到任务改了哪些文件和每个文件的 diff。任务到了待审阅，可以在那里收尾：用 worktree 的任务可以合并进原来的分支、只保留分支、或丢弃，worktree 随后清理掉，合并有冲突或主工作区不干净时不会动你的主工作区；直接在项目目录里干活的任务只需要标记完成。
- 会话断开了也能接着聊：Host 重启或 agent 进程退出之后，在任务里再发一条消息就会重新连上。Claude Code 和 Codex 会接上原来的对话；演示 agent 不支持接续，会重新开始并明说。
- agent 的回复按 Markdown 显示（列表、代码块、表格等）。Claude Code 和 Codex 干活途中都可以直接补充要求，它会在下一步看到。
- 没结束的任务可以放弃：agent 被停掉，用 worktree 的任务连分支和改动一起删掉（放弃前会说清楚），直接在项目目录里干活的不会撤销已经改的文件。已完成或已取消的任务可以归档，从看板上收起来。
- 用 worktree 的任务可以选从哪个分支开始；看板卡片上显示任务的分支。任务页右上角可以打开任务的目录，或开一个终端停在那里。收尾时可以让 agent 起草提交信息。
- 设置页：外观（跟随系统、浅色、深色）、新任务默认用的 agent，以及这台设备和环境的检测结果。第一次打开有欢迎页，说明检测到了什么。
- 桌面应用有托盘：关掉窗口应用还在。单击托盘弹出一个小面板，能看到在等你的事和正在跑的任务，审批可以直接在面板里批准；右键是菜单。关掉窗口任务照常进行；退出应用会把后台的 Host 一起停掉，有任务在进行时会先问你。
- 归档的任务在侧栏「已归档」里能看到，也能放回看板。任务标题可以改。一长串连着的工具调用会折起来，只留最后两步。
- 界面按设计稿做：macOS 和 Windows 各自的标题栏、侧栏和控件样子不一样；看板可以搜索任务、按项目筛选；卡片上能看到进行了多久、改了多少、在等你批准什么。mac 的设置在应用菜单里（⌘,），是单独的窗口。
- 审批时可以选「本次会话内总是允许」，同类操作在这次会话里不再问。放行什么由 agent 给出，卡片上写得清楚；只在这次会话里生效，不会改你的 Claude Code 或 Codex 设置。
- 侧栏「需要你」把所有等你批准、等你回答、等你审阅的事放在一页里，按等了多久排，能直接处理。窗口不在前台时有系统通知（设置里可以关）。看板可以切成列表。
- 第一次打开会检测 Claude Code 和 Codex 登没登录，并列出它们最近打开过的仓库，选一个就能开始。
- 任务页的「终端」里可以在任务目录下跑一次性的命令（比如 `npm test`、`git status`），看输出和退出码。要交互的程序还是用「在系统终端里打开」。
- 收尾时可以推送并开 PR：推送任务分支，装了 `gh` 就直接开 PR，没装就给一个去网页上开的链接（只认 GitHub）。
- 在「改动」的 diff 上可以逐行写批注，攒好了一次发回给 agent。
- 输入框里可以切模型和权限模式（各家不一样：Claude Code 有每次询问、自动允许改文件、只做计划；Codex 有每次询问、工作目录里自动干活、只读），可以附上图片（点回形针或直接粘贴）。
- 项目设置（侧栏项目上的齿轮）：给用 worktree 的任务写 setup 脚本（比如 `npm install`）和要复制过去的被 git 忽略的文件（比如 `.env`，项目里的 `.worktreeinclude` 也认），开始前会 `git fetch` 看本地分支是不是落后了。准备时任务页显示每一步的进度，可以取消。
- 合并有冲突时，收尾面板列出冲突的文件，点一下就把情况整理好交给 agent 去解决。
- 后台的 Host 和应用版本对不上时（比如应用崩溃后留下的、在终端里起的），界面顶上会提示，点「重启 Host」就换成新的。Host 的日志在数据目录的 `logs/host.log`。
- 项目设置里可以给项目指定默认的 agent 和基线分支，新建任务时预先选好；输入框里可以切思考强度。
- 项目可以从 AMOTask 里移除（不动磁盘上的文件）；已归档的任务可以彻底删除，连同对话记录和附上的图片。
- 任务卡住或想换人做时，可以在输入框下面的 agent 下拉里换个 agent 接着做：在同一个工作区里，交接的话自动写好，前面的对话留着。
- 还没做：完整的内嵌终端、分支模式。

另外内置了一个演示 agent，按固定剧本走一遍，不调用任何模型，没装任何 agent 时也能把流程走通。

组织和组网（M3）做了第一版，还没有在两台真电脑之间验证过：

- 任何一台电脑点「创建组织」就成为主机，别的电脑在局域网里搜到它（别的网段上的也找），填名字发出申请，所有者或管理员批准后加入（搜不到可以手动填地址）。不需要另外部署服务器，也不需要账号。
- 新任务可以选「在哪台设备上做」：任务建在那台电脑上，用它自己的 agent 登录、项目目录和 git。你在自己的电脑上看对话、批准、回答、看改动、合并，用的是同一个任务页。
- 每台设备的主人决定谁能给它派任务（默认组织里的成员都能派，来了要主人点接受）、哪些项目、审批谁能答。别人派来的任务用的是主人自己的模型账号，加入时界面会说明。
- 主机或那台电脑不在线时，任务排队，上线后送达；每台电脑上自己的任务不受影响。
- 派发、审批、收尾、策略修改都有审计记录。

怎么用见 [docs/install.md](docs/install.md) 的「几台电脑一起用」。

## 下载安装

不想从源码运行的话，到 [GitHub Releases](https://github.com/liangyh/AMOTask/releases) 下载安装包。安装包还没有正式签名，第一次打开要在系统里放行一次，步骤见 [docs/install.md](docs/install.md)。

## 运行

需要 Node 24 或更新的版本。

```bash
npm install
npm run desktop        # 构建并打开桌面应用（首次运行会下载 Electron）
```

不开界面也能跑同一条流程：

```bash
npm run host           # 启动 Host，数据放在 .data/
npm run build:cli
npm run cli -- demo --data .data --agent fake                      # 用演示 agent 走一遍
npm run cli -- demo --data .data --agent claude --project <目录>   # 用真的 Claude Code，会消耗你的额度
npm run cli -- watch --data .data    # 持续看事件
npm run cli -- stop --data .data
```

## 常用命令

| 命令 | 作用 |
|---|---|
| `npm run verify` | 类型检查、依赖规则检查、测试、构建 |
| `npm test` | 只跑测试 |
| `npm run check:deps` | 只查依赖规则 |
| `npm run package` | 打安装包到 `release/`：mac 出 Apple 芯片的 dmg（不出 Intel 的），Windows 出安装程序。还没有证书，mac 用临时签名；第一次打包会下载对应的 Electron |
| `npm run release:version -- 0.1.0` | 改版本号（根目录、桌面应用、锁文件） |

## 发布

平时推送和 PR 只跑检查，不打包。只有推送版本号 tag 才会打包，并发布到 GitHub Releases。

tag 必须是 `v<主>.<次>.<修订>`（预发布可加后缀，如 `v1.0.0-beta.1`），而且要和 `package.json` 里的版本号一致，否则不打包。

```bash
npm run release:version -- 0.1.0
```

```bash
git commit -am "chore: 发布 v0.1.0"
```

```bash
git tag v0.1.0
```

```bash
git push origin main v0.1.0
```

## 结构

```
apps/desktop          桌面壳（Electron）：窗口，找到或拉起 Host
packages/protocol     命令、事件、查询的定义，和入口用的最小客户端
packages/kernel       命令总线、事件日志、数据库
packages/modules      功能模块：project、task、session、run
packages/agent-adapters  agent 的统一接口；Claude Code、Codex 适配器和演示 agent
packages/transports   本机接口：HTTP 加 WebSocket
packages/host         把上面这些装配成 Host 进程
packages/ui           界面（React），只依赖 protocol
packages/cli          命令行，只依赖 protocol
packages/testkit      测试用的 Host 和整条流程的测试
```

## 两条规则

- **界面只发命令、读状态。** 改动状态的操作都是一条命令，从界面、命令行发出来走同一条总线。
- **模块之间不直接调用。** 要协作就发命令或订阅事件，跨模块的流程写在 run 模块里。

包之间允许谁依赖谁写在 [scripts/check-deps.mjs](scripts/check-deps.mjs) 里，`npm run verify` 会检查。
