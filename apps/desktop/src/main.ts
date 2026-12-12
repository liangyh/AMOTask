import { app, BrowserWindow, dialog, ipcMain, nativeTheme, shell } from 'electron';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import type { HostAddress } from '@amotask/protocol';
import { defaultDataDir, locateHost } from '@amotask/protocol/node';

// 桌面壳：只负责窗口，和找到（或拉起）Host。业务逻辑都在 Host 里。
// Host 是独立进程，所以关掉窗口、退出应用，正在跑的会话都不受影响。

const here = import.meta.dirname;
const mac = process.platform === 'darwin';
// 开发时数据放在仓库的 .data 里，不碰正式的数据目录
const dataDir = process.env.AMOTASK_DATA_DIR ?? (app.isPackaged ? defaultDataDir() : join(here, '..', '..', '..', '.data'));

let win: BrowserWindow | null = null;
let hostAddr: HostAddress | null = null;

async function ensureHost(): Promise<HostAddress> {
  const running = await locateHost(dataDir);
  if (running) return running;
  // 用 Electron 自带的 Node 跑 Host，不用另带一份 Node
  spawn(process.execPath, [join(here, 'host.mjs'), '--data', dataDir, '--ui', join(here, 'ui')], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  }).unref();
  for (let i = 0; i < 50; i++) {
    await new Promise((r) => setTimeout(r, 200));
    const addr = await locateHost(dataDir);
    if (addr) return addr;
  }
  throw new Error(`Host 没能在 10 秒内启动（数据目录 ${dataDir}）`);
}

const windowButtons = () => ({ color: '#00000000', symbolColor: nativeTheme.shouldUseDarkColors ? '#F3F3F3' : '#1A1A1A', height: 52 });

function createWindow(addr: HostAddress) {
  win = new BrowserWindow({
    width: 1280,
    height: 832,
    minWidth: 880,
    minHeight: 560,
    show: false,
    backgroundColor: nativeTheme.shouldUseDarkColors ? (mac ? '#1C1D20' : '#272727') : mac ? '#FFFFFF' : '#F9F9F9',
    // mac：红绿灯嵌在侧栏左上角；Windows：系统画右上角的窗口按钮，其余标题栏由界面自己画
    ...(mac ? { titleBarStyle: 'hiddenInset' as const, trafficLightPosition: { x: 19, y: 19 } } : { titleBarStyle: 'hidden' as const, titleBarOverlay: windowButtons() }),
    webPreferences: { preload: join(here, 'preload.cjs'), contextIsolation: true, sandbox: true },
  });
  win.once('ready-to-show', () => win?.show());
  win.on('closed', () => (win = null));
  // 界面里的外部链接交给系统浏览器，窗口本身不离开 Host 的地址
  win.webContents.setWindowOpenHandler(({ url }) => {
    // 只把 http 和 https 交给系统打开：对话里的链接是 agent 生成的，别的协议可能会拉起本机的其他程序
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith(addr.url)) e.preventDefault();
  });
  void win.loadURL(`${addr.url}/`);
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => {
    if (win?.isMinimized()) win.restore();
    win?.focus();
  });
  ipcMain.handle('amotask:host', () => hostAddr);
  ipcMain.handle('amotask:pickFolder', async () => {
    if (!win) return null;
    const r = await dialog.showOpenDialog(win, { title: '选择项目文件夹', properties: ['openDirectory'] });
    return r.canceled ? null : (r.filePaths[0] ?? null);
  });
  // 系统切换深浅色时，Windows 上窗口按钮的颜色跟着换；界面本身靠 CSS 自动跟随
  nativeTheme.on('updated', () => {
    if (!mac) win?.setTitleBarOverlay(windowButtons());
  });

  void app.whenReady().then(async () => {
    try {
      hostAddr = await ensureHost();
      createWindow(hostAddr);
    } catch (e) {
      console.error(e);
      app.quit();
    }
    app.on('activate', () => {
      if (!win && hostAddr) createWindow(hostAddr);
    });
  });

  // 关掉所有窗口：mac 上应用留着，其他平台退出应用。两种情况 Host 都继续运行。
  app.on('window-all-closed', () => {
    if (!mac) app.quit();
  });
}
