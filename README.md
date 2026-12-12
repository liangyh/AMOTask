# AMOTask

跨 Windows 和 macOS 的多任务编排平台：在应用里提任务，交给本机的 AI agent 处理，对话和审批都在任务里完成。

设计文档：[docs/architecture.md](docs/architecture.md)。

## 现在到哪了

M0（地基）：命令总线、事件日志、三个功能模块（task、session、run）、本机接口、界面和桌面壳已经连通。
agent 目前是一个内置的假 agent，按固定剧本走一遍「说话 → 用工具 → 请求批准 → 收尾」，不调用任何模型。
真的 Claude Code 接入、worktree、组织和组网分别在 M1 到 M3。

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
npm run cli -- demo --data .data     # 建任务、批准、等到待审阅
npm run cli -- watch --data .data    # 持续看事件
npm run cli -- stop --data .data
```

## 常用命令

| 命令 | 作用 |
|---|---|
| `npm run verify` | 类型检查、依赖规则检查、测试、构建 |
| `npm test` | 只跑测试 |
| `npm run check:deps` | 只查依赖规则 |
| `npm run package` | 打安装包到 `release/`（目前不签名） |

## 结构

```
apps/desktop          桌面壳（Electron）：窗口，找到或拉起 Host
packages/protocol     命令、事件、查询的定义，和入口用的最小客户端
packages/kernel       命令总线、事件日志、数据库
packages/modules      功能模块：task、session、run
packages/agent-adapters  agent 的统一接口和假 agent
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
