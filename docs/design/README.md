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
- **任务页对话在中间，别的在右边**（2026-12-14 改的，D31；原来是「对话占满，改动、终端收进标签页」，画板还是原来的样子）：对话一直显示、居中；改动、终端、信息在右边的面板里，面板能拖宽、能收起。
- **琥珀色只用在「等你处理」上**，别处不用。

## 画板清单

文件名的规律：macOS 的没有前缀，Windows 的以 `Win` 开头；浅色的以 `Light` 结尾。下表给的是深色截图，把文件名加上 `Light` 就是浅色。

| 界面 | macOS | Windows |
|---|---|---|
| 首次启动 | [Welcome](macos/Welcome.png) | [WinWelcome](windows/WinWelcome.png) |
| 看板 | [Main](macos/Main.png) | [WinBoard](windows/WinBoard.png) |
| 新任务 | [NewTask](macos/NewTask.png) | [WinNewTask](windows/WinNewTask.png) |
| 新任务 · 选了 worktree | [NewTaskMore](macos/NewTaskMore.png) | [WinNewTaskMore](windows/WinNewTaskMore.png) |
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

2026-12-12 下午按设计稿把界面重做了一遍：外壳（mac 的侧栏和工具栏、Windows 的标题栏和浮起的内容区）、看板、任务页、改动与收尾、新任务对话框、设置、首次启动，结构、尺寸和配色都照这里的画板。「新任务」两张画板已经改成后来定的流程（只起标题、必须选在哪里干活，见[决策记录](../decisions.md) D9、D10）。

当天晚上的第二轮补上了设计稿里单机能做的功能：「需要你」页、看板的列表视图、托盘弹出面板、系统通知、首次启动检测登录状态和最近用过的仓库、终端标签页、推送并开 PR、改动行批注、输入框里切模型和权限、附加图片（[决策记录](../decisions.md) D14）。

2026-12-14 做了 M3（组织和设备）的第一版：侧栏的组织和设备、设备与成员页、创建组织、加入组织都照这里的画板。剩下的出入见下表，以实现和决策记录为准。

之后又补上了几处：任务编号和看得懂的分支名（`task/142-login-retry`）、路径里的家目录缩成 `~`、对话里 agent 名字后面显示在用的模型、收尾时可以删除远端分支、搜索也搜会话内容。

| 界面 | 设计稿有、现在没有的 | 原因 |
|---|---|---|
| 任务页 | 对话占满；改动、终端、信息是标签页，点了把对话换掉 | 2026-12-14 用户定的（D31）：对话一直在中间，改动、终端、信息在右边的面板里。画板没有跟着改 |
| 侧栏和看板 | 侧栏列着项目和设备，看板顶上有标题、看板/列表切换、「新任务」按钮和一行筛选；卡片上项目、agent、分支各占一行 | 2026-12-15 用户要求重排（D35）：侧栏分三段、「新任务」在侧栏顶上、不列设备、项目多了收起来；看板顶上只有两个页签；卡片三行。画板没有跟着改 |
| 对话输入框 | 带边框的下拉排在输入框底下，主按钮写着字 | 2026-12-15 用户定的（D34）：照 agent 桌面端的样子，一个大圆角的框，选项不带边框收在框里底下一行，圆形的发送按钮，设备、项目、分支贴在上沿。画板没有跟着改 |
| 侧栏 | 在几个组织之间切换 | 一台设备只能在一个组织里。组织名、设备列表（带在线状态）、最底下的名字和角色都有了（2026-12-14，M3） |
| 看板 | 按成员筛选 | 能按设备筛选。卡片 2026-12-14 按用户的要求重做了（D30），和设计稿不一样了：名字、主人、进度、项目和 agent、worktree 和分支名，等你处理的审批和提问直接在卡片上答 |
| 任务 · 对话 | 完整的终端；附件不限于图片 | 终端标签页现在只能跑一次性的命令（没有 PTY，不能交互），要交互的用「在系统终端里打开」；完整的终端和 M2 的终端兜底一起做（D14）。附件只支持图片，因为 agent 只认图片 |
| 任务 · 改动与收尾 | 测试结果 | 还没做。开 PR 只认 GitHub |
| 设置 | mac 的工作区、账号两个分页；语言 | 那几项还没有可设的东西；语言等英文语言包做好再加。通知开关放在「通用」里 |
| 托盘 | 在面板里直接回答提问 | 提问点「回答」会打开主窗口里的任务；批准可以直接在面板里点 |
| 设备与成员 | 「组织」名下的共享设备；指定成员用的是标签加「添加」 | 2026-12-14 做了（M3）。还没有团队共享的服务器；指定成员用的是勾选列表。多了「审计」分页、「加我的另一台设备」 |
| 托盘 | 别的设备上等你处理的事 | 托盘上的数字算上了，面板里还不显示 |

mac 的侧栏底部也放了「设置」（设计稿里 mac 只在应用菜单里有），点了打开同一个设置窗口，见[决策记录](../decisions.md) D15。

实现里有、设计稿里没有的：别人派来的任务在「需要你」里的接受卡片、别的设备上的任务还没送到时的说明和撤回、主机不在线时顶上的提示、退出和解散组织的确认框、已归档页、放弃任务的确认框、任务页的「更多操作」菜单（改标题、打开目录、在终端里打开、归档、放弃）、信息标签页的内容、工具调用折叠、agent 回复的 Markdown 渲染、提交说明「让 agent 起草」、合并后可以留着分支、托盘的右键菜单、没装 gh 时给一个去网页上开 PR 的链接。
