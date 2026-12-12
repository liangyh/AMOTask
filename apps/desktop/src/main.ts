import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, nativeTheme, shell, Tray } from 'electron';
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { HostClient, type HostAddress } from '@amotask/protocol';
import { defaultDataDir, locateHost } from '@amotask/protocol/node';
import { TRAY_MAC_1X, TRAY_MAC_2X, TRAY_WIN } from './trayIcon';

// 桌面壳：只负责窗口、托盘，和找到（或拉起）Host。业务逻辑都在 Host 里。
// Host 是独立进程，所以关掉窗口、退出应用，正在跑的会话都不受影响。

const here = import.meta.dirname;
const mac = process.platform === 'darwin';
// 开发时数据放在仓库的 .data 里，不碰正式的数据目录
const dataDir = resolve(process.env.AMOTASK_DATA_DIR ?? (app.isPackaged ? defaultDataDir() : join(here, '..', '..', '..', '.data')));
// 特意指定了数据目录（开发、测试）时，桌面壳自己的数据也跟着分开，这样它和正常打开的那个互不干扰，可以同时开着
if (process.env.AMOTASK_DATA_DIR) app.setPath('userData', join(dataDir, 'shell'));

// 外观的选择记在桌面壳这边一份，下次启动时窗口一出来就是对的颜色
const themeFile = () => join(app.getPath('userData'), 'appearance.json');
const THEMES = ['system', 'light', 'dark'] as const;
function loadTheme() {
  try {
    const source = (JSON.parse(readFileSync(themeFile(), 'utf8')) as { source?: string }).source;
    if (THEMES.includes(source as (typeof THEMES)[number])) nativeTheme.themeSource = source as (typeof THEMES)[number];
  } catch {
    // 没存过就跟随系统
  }
}

// 桌面壳自己的设置：关掉窗口后留不留在托盘（菜单栏）。开机启动由系统记着，不存在这里。
const prefsFile = () => join(app.getPath('userData'), 'prefs.json');
let keepInTray = true;
function loadPrefs() {
  try {
    const p = JSON.parse(readFileSync(prefsFile(), 'utf8')) as { keepInTray?: boolean };
    if (typeof p.keepInTray === 'boolean') keepInTray = p.keepInTray;
  } catch {
    // 没存过就用默认的：留在托盘
  }
}
function savePrefs() {
  try {
    writeFileSync(prefsFile(), JSON.stringify({ keepInTray }));
  } catch {
    // 存不下来不影响这一次
  }
}

let win: BrowserWindow | null = null;
let settingsWin: BrowserWindow | null = null;
let hostAddr: HostAddress | null = null;
let tray: Tray | null = null;
let waiting = 0; // 有几个任务在等人处理

// 把窗口叫到前面；窗口关掉了就重新开一个
function showWindow(): BrowserWindow | null {
  if (!win && hostAddr) createWindow(hostAddr);
  if (win?.isMinimized()) win.restore();
  win?.show();
  win?.focus();
  return win;
}

// 托盘：窗口关了应用还在这里。菜单里能打开窗口、新建任务、看有几个任务在等你。
function trayImage() {
  if (!mac) return nativeImage.createFromBuffer(Buffer.from(TRAY_WIN, 'base64'));
  // mac 用模板图：系统按菜单栏的深浅自己着色
  const img = nativeImage.createEmpty();
  img.addRepresentation({ scaleFactor: 1, buffer: Buffer.from(TRAY_MAC_1X, 'base64') });
  img.addRepresentation({ scaleFactor: 2, buffer: Buffer.from(TRAY_MAC_2X, 'base64') });
  img.setTemplateImage(true);
  return img;
}
function refreshTray() {
  if (!tray) return;
  tray.setToolTip(waiting ? `AMOTask：${waiting} 个任务在等你处理` : 'AMOTask');
  if (mac) tray.setTitle(waiting ? ` ${waiting}` : '');
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: '打开 AMOTask', click: () => void showWindow() },
      {
        label: '新任务',
        click: () => {
          const w = showWindow();
          if (!w) return;
          // 窗口是刚开的话，等界面加载完再让它弹出新建任务
          const ask = () => w.webContents.send('amotask:newTask');
          if (w.webContents.isLoading()) w.webContents.once('did-finish-load', ask);
          else ask();
        },
      },
      { type: 'separator' },
      { label: waiting ? `${waiting} 个任务在等你处理` : '没有任务在等你', enabled: false },
      { type: 'separator' },
      // 退出的只是窗口和托盘。Host 是独立进程，正在跑的任务不受影响。
      { label: '退出 AMOTask', click: () => app.quit() },
    ]),
  );
}
function createTray() {
  if (tray) return;
  tray = new Tray(trayImage());
  // Windows 上单击托盘图标直接打开窗口；mac 上单击是弹菜单
  if (!mac) tray.on('click', () => void showWindow());
  refreshTray();
}
function destroyTray() {
  tray?.destroy();
  tray = null;
}
// 等你处理的任务数：以托盘的身份连上 Host，任务一有变化就重新数一遍
function watchWaiting(addr: HostAddress) {
  const client = new HostClient(addr, 'tray');
  const count = async (): Promise<number | null> => {
    try {
      const r = await client.query('task.list', {});
      waiting = r.data.filter((t) => t.status === 'needs_input').length;
      refreshTray();
      return r.seq;
    } catch {
      return null; // Host 暂时连不上
    }
  };
  // 先数一遍，再从那个时刻开始听事件；第一次没连上就过一会儿再试，不从头重放
  const watch = async () => {
    const seq = await count();
    if (seq === null) return void setTimeout(() => void watch(), 3000);
    client.subscribe(seq, (e) => void (e.type.startsWith('task.') && count()));
  };
  void watch();
}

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

// Windows 的标题栏高 44（见设计稿的「双平台规则」），系统在右上角画最小化、最大化、关闭
const windowButtons = () => ({ color: '#00000000', symbolColor: nativeTheme.shouldUseDarkColors ? '#F3F3F3' : '#1A1A1A', height: 44 });
const windowBackground = () => (nativeTheme.shouldUseDarkColors ? (mac ? '#1C1D20' : '#202020') : mac ? '#FFFFFF' : '#F3F3F3');

function createWindow(addr: HostAddress) {
  win = new BrowserWindow({
    width: 1280,
    height: 832,
    minWidth: 880,
    minHeight: 560,
    show: false,
    backgroundColor: windowBackground(),
    // mac：红绿灯嵌在侧栏左上角；Windows：系统画右上角的窗口按钮，其余标题栏由界面自己画
    ...(mac ? { titleBarStyle: 'hiddenInset' as const, trafficLightPosition: { x: 19, y: 19 } } : { titleBarStyle: 'hidden' as const, titleBarOverlay: windowButtons() }),
    webPreferences: { preload: join(here, 'preload.cjs'), contextIsolation: true, sandbox: true },
  });
  win.once('ready-to-show', () => win?.show());
  win.on('closed', () => (win = null));
  guardLinks(win, addr);
  void win.loadURL(`${addr.url}/`);
}

// 外部链接交给系统浏览器（只认 http 和 https：对话里的链接是 agent 生成的，别的协议可能会拉起本机的其他程序），窗口本身不离开 Host 的地址
function guardLinks(w: BrowserWindow, addr: HostAddress) {
  w.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  w.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith(addr.url)) e.preventDefault();
  });
}

// mac 的设置是单独的窗口（见设计稿）：从应用菜单的「设置…」或 ⌘, 打开，只开一个
function openSettingsWindow() {
  if (!hostAddr) return;
  if (settingsWin) return settingsWin.focus();
  settingsWin = new BrowserWindow({
    width: 760,
    height: 480,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    show: false,
    title: '设置',
    backgroundColor: windowBackground(),
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 13, y: 13 },
    webPreferences: { preload: join(here, 'preload.cjs'), contextIsolation: true, sandbox: true },
  });
  settingsWin.once('ready-to-show', () => settingsWin?.show());
  settingsWin.on('closed', () => (settingsWin = null));
  guardLinks(settingsWin, hostAddr);
  void settingsWin.loadURL(`${hostAddr.url}/?window=settings`);
}

// 应用菜单。mac 上照系统的习惯：应用名下面有「设置…」；Windows 没有菜单栏，标题栏由界面自己画
function setMenu() {
  if (!mac) return Menu.setApplicationMenu(null);
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      {
        label: app.name,
        submenu: [
          { role: 'about', label: '关于 AMOTask' },
          { type: 'separator' },
          { label: '设置…', accelerator: 'Cmd+,', click: () => openSettingsWindow() },
          { type: 'separator' },
          { role: 'hide', label: '隐藏 AMOTask' },
          { role: 'hideOthers', label: '隐藏其他' },
          { role: 'unhide', label: '全部显示' },
          { type: 'separator' },
          { role: 'quit', label: '退出 AMOTask' },
        ],
      },
      {
        label: '编辑',
        submenu: [
          { role: 'undo', label: '撤销' },
          { role: 'redo', label: '重做' },
          { type: 'separator' },
          { role: 'cut', label: '剪切' },
          { role: 'copy', label: '拷贝' },
          { role: 'paste', label: '粘贴' },
          { role: 'selectAll', label: '全选' },
        ],
      },
      {
        label: '显示',
        submenu: [
          { role: 'reload', label: '重新载入' },
          { role: 'toggleDevTools', label: '开发者工具' },
          { type: 'separator' },
          { role: 'resetZoom', label: '实际大小' },
          { role: 'zoomIn', label: '放大' },
          { role: 'zoomOut', label: '缩小' },
          { type: 'separator' },
          { role: 'togglefullscreen', label: '进入全屏' },
        ],
      },
      { label: '窗口', role: 'window', submenu: [{ role: 'minimize', label: '最小化' }, { role: 'zoom', label: '缩放' }, { role: 'close', label: '关闭窗口' }] },
    ]),
  );
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => void showWindow());
  ipcMain.handle('amotask:host', () => hostAddr);
  ipcMain.handle('amotask:pickFolder', async () => {
    if (!win) return null;
    const r = await dialog.showOpenDialog(win, { title: '选择项目文件夹', properties: ['openDirectory'] });
    return r.canceled ? null : (r.filePaths[0] ?? null);
  });
  ipcMain.handle('amotask:setTheme', (_e, source: unknown) => {
    if (!THEMES.includes(source as (typeof THEMES)[number])) return;
    nativeTheme.themeSource = source as (typeof THEMES)[number];
    try {
      writeFileSync(themeFile(), JSON.stringify({ source }));
    } catch {
      // 存不下来不影响这一次
    }
  });
  ipcMain.handle('amotask:openSettings', () => openSettingsWindow());
  ipcMain.handle('amotask:revealDataDir', () => shell.openPath(dataDir));
  // 开机启动只在装好的正式版里能设：开发时设了，系统会把开发用的 Electron 登记成开机启动
  ipcMain.handle('amotask:getShellPrefs', () => ({ openAtLogin: app.isPackaged && app.getLoginItemSettings().openAtLogin, canOpenAtLogin: app.isPackaged, keepInTray }));
  ipcMain.handle('amotask:setShellPref', (_e, key: unknown, value: unknown) => {
    if (typeof value !== 'boolean') return;
    if (key === 'openAtLogin' && app.isPackaged) app.setLoginItemSettings({ openAtLogin: value });
    if (key === 'keepInTray') {
      keepInTray = value;
      savePrefs();
      if (value) createTray();
      else destroyTray();
    }
  });
  // 系统切换深浅色时，Windows 上窗口按钮的颜色跟着换；界面本身靠 CSS 自动跟随
  nativeTheme.on('updated', () => {
    if (!mac) win?.setTitleBarOverlay(windowButtons());
  });

  void app.whenReady().then(async () => {
    loadTheme();
    loadPrefs();
    setMenu();
    try {
      hostAddr = await ensureHost();
      createWindow(hostAddr);
      watchWaiting(hostAddr);
      // 托盘建不起来（比如有的 Linux 桌面没有托盘）不该挡住应用
      if (keepInTray) {
        try {
          createTray();
          console.log('[tray] 托盘已建好');
        } catch (e) {
          console.error('[tray] 托盘没建起来', e);
        }
      }
    } catch (e) {
      console.error(e);
      app.quit();
    }
    app.on('activate', () => {
      if (!win && hostAddr) createWindow(hostAddr);
    });
  });

  // 关掉所有窗口：应用留在托盘里（mac 上还留在程序坞），从托盘菜单里可以重新打开窗口或退出。
  // 设置里选了不留在托盘、或者托盘没建起来时，除 mac 外直接退出，免得留下一个没有入口的进程。不管哪种情况 Host 都继续运行。
  app.on('window-all-closed', () => {
    if (!mac && !tray) app.quit();
  });
}
