# 安装 AMOTask

给想直接用、不想从源码运行的同事看的。从源码运行见 [README](../README.md) 的「运行」。

## 装之前

- **git**：mac 上没装的话，第一次在终端里运行 `git` 会提示安装；Windows 从 [git-scm.com](https://git-scm.com) 装。
- **至少一个 agent**：[Claude Code](https://docs.claude.com/en/docs/claude-code) 或 [Codex](https://developers.openai.com/codex)。装好后在终端里登录一次（`claude` 或 `codex login`）。
- 不需要注册、登录 AMOTask，也不需要部署服务器。

## 下载

到 [GitHub Releases](https://github.com/liangyh/AMOTask/releases) 下载最新的版本：

| 电脑 | 下载哪个 |
|---|---|
| Apple 芯片的 Mac（M1 及以后） | `AMOTask-版本号-mac-arm64.dmg` |
| Intel 芯片的 Mac | `AMOTask-版本号-mac-x64.dmg` |
| Windows（64 位） | `AMOTask-版本号-windows-setup.exe` |

不确定 Mac 是哪种芯片：点左上角苹果菜单 →「关于本机」，看「芯片」那一行。

## 为什么第一次打开会被系统拦下

AMOTask 还没有买苹果和微软的开发者证书，安装包没有正式签名，系统认不出是谁做的，第一次打开时会拦一下。放行一次以后就正常了。

### mac

1. 打开下载的 dmg，把 AMOTask 拖进「应用程序」文件夹。
2. 在「应用程序」里双击 AMOTask。系统会提示无法验证它是否包含恶意软件，点「完成」（不要点「移到废纸篓」）。
3. 打开「系统设置」→「隐私与安全性」，往下翻到「安全性」，会看到一行说 AMOTask 已被阻止，点旁边的「仍要打开」，输入开机密码确认。
4. 再双击一次 AMOTask，在弹出的确认框里点「打开」。之后就和普通应用一样了。

如果提示的是「AMOTask 已损坏，无法打开」，在「终端」里运行下面这行（去掉系统给下载文件加的隔离标记），再从第 2 步开始：

```bash
xattr -dr com.apple.quarantine /Applications/AMOTask.app
```

### Windows

1. 双击下载的 `setup.exe`。
2. 如果出现蓝色的「Windows 已保护你的电脑」，点「更多信息」，再点「仍要运行」。
3. 安装是给当前用户装的，不需要管理员权限。装好后会自动打开。

## 数据放在哪

| 系统 | 位置 |
|---|---|
| mac | `~/Library/Application Support/AMOTask` |
| Windows | `%LOCALAPPDATA%\AMOTask` |

任务、对话记录、项目设置、任务的 worktree 都在这里。设置页的「数据」里可以直接打开这个文件夹。

## 更新

有新版本时，窗口顶上会提示「AMOTask x.y.z 发布了」，点「去下载」打开下载页。还没有签名证书，没法自动安装，要自己下载装一遍：

1. 先退出 AMOTask：托盘图标右键 →「退出 AMOTask」（mac 也可以按 ⌘Q）。退出时会一起停掉后台的 Host，有任务在进行时会先问你。
2. 照上面的步骤装新版本，覆盖旧的就行。数据都在，不会丢。

不想收到提示，可以在设置里关掉「有新版本时提醒我」。查新版本只是去 GitHub 看一眼最新的版本号，不带任何个人信息。

## 卸载

- mac：退出 AMOTask，把「应用程序」里的 AMOTask 拖进废纸篓。
- Windows：「设置」→「应用」里找到 AMOTask，卸载。

卸载不会删数据。不要了的话，按上面「数据放在哪」的位置手动删掉那个文件夹。任务留下的分支在各自的项目仓库里，要删请自己删。
