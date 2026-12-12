# 界面设计

AMOTask 在 macOS 和 Windows 上的整套界面设计。源文件、截图都在这个目录里，不依赖任何在线工具。

## 目录

| 目录 | 内容 |
|---|---|
| `source/` | 设计的源头：生成画板的脚本（`*.mjs`）和生成出来的画板（`project/*.dc.html`，共 47 张） |
| `foundations/` | 设计基础的截图：颜色和字体、双平台规则、托盘面板 |
| `macos/` | macOS 各个界面的截图，深色和浅色 |
| `windows/` | Windows 各个界面的截图，深色和浅色 |

截图只是为了方便看（GitHub 不渲染 HTML）。要改设计，改 `source/` 里的脚本，再重新生成。

## 设计方向

这几条是用户定的（见 [决策记录](../decisions.md)），改设计时不能违反：

- **深色专业**：像开发工具，不像网页。同时有浅色，默认跟随系统。
- **两个平台各自贴近原生**：macOS 用红绿灯、⌘ 快捷键、主按钮在右；Windows 用系统标题栏按钮、Ctrl 快捷键、主按钮在左。具体规则见 `foundations/Platform.png`。
- **任务页对话占满**：改动、终端这些收进标签页。
- **琥珀色只用在「等你处理」上**，别处不用。

## 画板清单

文件名的规律：macOS 的没有前缀，Windows 的以 `Win` 开头；浅色的以 `Light` 结尾。下表给的是深色截图，把文件名加上 `Light` 就是浅色。

| 界面 | macOS | Windows |
|---|---|---|
| 首次启动 | [Welcome](macos/Welcome.png) | [WinWelcome](windows/WinWelcome.png) |
| 看板 | [Main](macos/Main.png) | [WinBoard](windows/WinBoard.png) |
| 新任务 | [NewTask](macos/NewTask.png) | [WinNewTask](windows/WinNewTask.png) |
| 新任务 · 更多选项 | [NewTaskMore](macos/NewTaskMore.png) | [WinNewTaskMore](windows/WinNewTaskMore.png) |
| 任务 · 对话 | [Task](macos/Task.png) | [WinTask](windows/WinTask.png) |
| 任务 · 改动与收尾 | [Review](macos/Review.png) | [WinReview](windows/WinReview.png) |
| 需要你 | [Inbox](macos/Inbox.png) | [WinInbox](windows/WinInbox.png) |
| 设备与成员 | [Devices](macos/Devices.png) | [WinDevices](windows/WinDevices.png) |
| 创建组织 | [OrgNew](macos/OrgNew.png) | [WinOrgNew](windows/WinOrgNew.png) |
| 加入组织 | [OrgJoin](macos/OrgJoin.png) | [WinOrgJoin](windows/WinOrgJoin.png) |
| 设置 | [Settings](macos/Settings.png) | [WinSettings](windows/WinSettings.png) |

设计基础：[颜色、字体和控件](foundations/Foundations.png)、[双平台规则](foundations/Platform.png)、[托盘面板](foundations/Tray.png)。

## 怎么重新生成

在仓库根目录：

```bash
node docs/design/source/build.mjs
```

```bash
npx electron docs/design/source/shots.mjs
```

第一条按脚本重新生成全部画板和 `project/canvas.json`；第二条把每张画板截成 PNG，放到上面三个目录里。

脚本的分工：`lib.mjs` 是颜色、字体和公共控件；`board.mjs`、`task.mjs`、`onboarding.mjs`、`more.mjs`、`settings.mjs` 各画一组界面；`sheets.mjs` 画设计基础；`build.mjs` 把它们按「四行（两个平台 × 深浅色）乘十一个界面」排出来。

画板里引用的 `./support.js` 是在线设计画布的运行时，仓库里没有。不带它，画板在浏览器里照样能正常显示。

## 设计稿和现在的实现不一样的地方

设计稿是 2026-12-12 上午画的，之后产品上又定了几件事，实现跟着改了，设计稿还没有同步。以实现和[决策记录](../decisions.md)为准。

| 界面 | 设计稿 | 现在的实现 |
|---|---|---|
| 新任务 | 写一句需求，下面一行字显示「和上次一样：本机 · Claude Code · Worktree · 每次询问」，按钮是「创建并开始」 | 只起标题；必须明确选在哪里干活（没有默认值）；选了 worktree 可以选基线分支；按钮是「创建」，进任务页发出第一条需求才开始 |
| 首次启动 | 检测 git、Claude Code、Codex 和登录状态，列出最近用过的仓库让人选 | 检测 git 和各个 agent 装没装；不检测登录状态，也不列最近的仓库，由人添加项目 |
| 看板 | 有看板和列表两种视图、搜索框、按项目/成员/设备筛选、组织切换、设备列表、「需要你」入口 | 只有看板四列；卡片多了分支；「完成」一列多了「全部归档」；侧栏多了「已归档」和「设置」 |
| 任务 · 对话 | 四个标签页（对话、改动、终端、信息）；输入框里可以切模型和权限模式、加附件 | 两个标签页（对话、改动）；右上角是「打开目录」「在终端打开」；多了放弃任务、改标题、会话断开后接着聊 |
| 任务 · 改动与收尾 | 四种收尾（合并、推送并开 PR、只保留分支、丢弃）；行内批注；清理项可以单独勾选；显示测试结果 | 三种收尾（没有开 PR）；没有行内批注；清理不能单独勾选；多了「让 agent 起草」提交说明 |
| 设置 | 五个分页（通用、Agent、工作区、通知、账号）；有语言、开机启动、改数据目录 | 一页：外观、新任务默认用的 agent、环境检测、这台设备的信息（只读） |
| 托盘 | 点开是一个面板，列出等你处理的事，可以直接批准或回答 | 系统菜单：打开窗口、新任务、有几个任务在等你、退出 |
| 需要你、设备与成员、创建组织、加入组织 | 已设计 | 还没有实现（M2、M3） |

设计稿里没有、实现里有的：放弃任务的确认框、已归档列表、工具调用折叠、agent 回复的 Markdown 渲染。
