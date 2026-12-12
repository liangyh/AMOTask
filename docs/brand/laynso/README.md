# Laynso · 并轨　品牌交付提案 v1.0

2026-12-12。主推 C「石墨银青」。Laynso 读作 Lane-so；中文名「并轨」待确认。此次仅交付设计，不代表产品已经改名或更换图标。

![品牌预览](preview.png)

## 先打开哪一份

- **评审**：看 [品牌手册原稿](Laynso-Brand-Guide.html) 或交付包里的 `Laynso-Brand-Guide.pdf`。第 2–3 页讲品牌故事与文案，第 4–7 页讲图形、色彩和尺寸，第 8 页是两个平台的静态示意，第 9 页是发布核对清单。
- **改文案**：交付包里的 `Laynso-Brand-Copy.docx` 包含可编辑的品牌故事、官网中英文首屏、发布说明、常见问题、产品内提示。最后一节为内部核对项，不随官网正文发布。
- **改设计**：在矢量工具中打开 `assets/svg/` 里的文件。文字已转成路径。改图形时一并检查小尺寸版本、组合、ICNS、ICO 与 PNG 切图，不要只改其中一份。
- **查选色过程**：[三组配色对照](palette-review.png) 仅用于评审。素材目录只保留 C 方案，避免误用旧版。

## 工程选图

| 场景 | 文件 | 使用规则 |
| --- | --- | --- |
| 官网、欢迎页 | [浅底组合](assets/svg/lockup.svg)、[深底组合](assets/svg/lockup-dark.svg) | 宽度不小于 120 px，四周各留至少图形高度的 1/4。组合内的图形与文字不要拆开重排。 |
| 窄栏或图形按钮 | [浅底图形](assets/svg/mark.svg)、[深底图形](assets/svg/mark-dark.svg) | 24 px 起用标准版。16–23 px 用 `mark-small.svg` 或 `mark-small-dark.svg`。若图形是唯一名称，提供可访问名称 Laynso。 |
| 单色与反白 | 文件名带 `-ink`、`-white` 的图形和组合 | 墨黑或纯白，无渐变。字标单独使用时选 `wordmark.svg` 或 `wordmark-white.svg`。 |
| 透明位图 | `assets/png/`、`assets/ui/` | 前者是大图，后者提供 16、20、24、32、48、64 px 的浅底、深底和白色版。 |
| macOS 应用 | [ICNS](assets/macos/Laynso.icns)、[1024 px 图标](assets/macos/app-1024.png) | 用与 macOS 对应的底板，保留透明外边距。菜单栏使用 `trayTemplate.png` 与 `trayTemplate@2x.png` 的单色模板，不使用彩色应用图标。 |
| Windows 应用 | [ICO](assets/windows/Laynso.ico)、[1024 px 图标](assets/windows/app-1024.png) | ICO 含 16、20、24、32、40、48、64、128、256 px 九档。托盘可选 `tray-16.png`、`tray-20.png`、`tray-24.png`、`tray-32.png`。 |
| 带底应用图标母版 | `assets/svg/app-mac.svg`、`assets/svg/app-win.svg` | 已提供 16、20、24 px 的简化造型母版 `app-*-small.svg`。32 px 及以上用标准版。不要再套一层背景。 |

深底使用石墨黑 `#0B101C`、冷银 `#C8D5ED` 与脉冲青 `#48E9E3`；白底将内核改用深青 `#006B72`。内核不是状态灯。界面的主操作继续用蓝色，琥珀色仅提示「等你处理」。完整参数见 [颜色与尺寸](assets/brand-tokens.json)，`colors` 是平面品牌色，`icon` 用于桌面图标，`ui` 记录产品界面基准。

## 更新与验收

1. 解压后保留 HTML 与 `assets/` 的相对位置。原稿离线可读，无需安装依赖。可编辑 HTML 中各个 `section`，修改后用浏览器打印为 PDF，按 CSS 页面尺寸、无边距、开启背景图形、关闭浏览器页眉和页脚。Word 文案与 HTML 是独立编辑稿，修改后同步两个版本。
2. 品牌故事以单机流程为准。选择独立 Git 工作区时，任务可以隔离进行；用户也可明确选择直接改项目目录。创建标题不启动 AI，第一条需求才启动。不要把多设备派发或团队协作作为现有功能宣传。产品依据为仓库的 `docs/decisions.md`（D5、D6、D8–D10）、`docs/roadmap.md`（M1–M3）与 `docs/design/README.md`。
3. 上线前确认中文名、英文名、商标和域名。接入资源后，在 macOS 和 Windows 真机上分别检查安装、深浅主题、显示缩放、启动器、标题栏和托盘。核对旧版本升级后数据位置不变，再另行决定是否迁移包名和 CLI。此交付包不包含应用代码、安装程序或商标核查结论。
