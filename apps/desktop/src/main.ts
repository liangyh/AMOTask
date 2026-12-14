import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, nativeTheme, Notification, powerMonitor, screen, shell, Tray } from 'electron';
import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { delimiter, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { HostClient, type HostAddress } from '@amotask/protocol';
import { defaultDataDir, locateHost, readHostFile } from '@amotask/protocol/node';
import { TRAY_MAC_1X, TRAY_MAC_2X, TRAY_WIN } from './trayIcon';

// 桌面壳：只负责窗口、托盘，和找到（或拉起）Host。业务逻辑都在 Host 里。
// Host 是独立进程，跟随应用、不跟随窗口：关掉窗口（应用还在托盘里）任务照常进行；
// 退出应用时把自己拉起的 Host 一起停掉，有任务在进行时先问（见 docs/decisions.md D20）。
// 应用崩溃时 Host 不跟着崩，正在跑的任务不受影响。

const here = import.meta.dirname;
const mac = process.platform === 'darwin';
// 开发时数据放在仓库的 .data 里，不碰正式的数据目录
const dataDir = resolve(process.env.AMOTASK_DATA_DIR ?? (app.isPackaged ? defaultDataDir() : join(here, '..', '..', '..', '.data')));
// 桌面壳自己的数据（Chromium 的缓存、外观和托盘的设置）放在数据目录下的 shell 里：
// 不然正式版里它默认的目录和 Host 的数据目录是同一个文件夹，会混在一起；
// 特意指定了数据目录（开发、测试）时也跟着分开，这样它和正常打开的那个互不干扰，可以同时开着
app.setPath('userData', join(dataDir, 'shell'));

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
let notify = true; // 有事等人处理时发系统通知
let checkUpdates = true; // 正式版定时去看有没有新版本
function loadPrefs() {
  try {
    const p = JSON.parse(readFileSync(prefsFile(), 'utf8')) as { keepInTray?: boolean; notify?: boolean; checkUpdates?: boolean };
    if (typeof p.keepInTray === 'boolean') keepInTray = p.keepInTray;
    if (typeof p.notify === 'boolean') notify = p.notify;
    if (typeof p.checkUpdates === 'boolean') checkUpdates = p.checkUpdates;
  } catch {
    // 没存过就用默认的：留在托盘
  }
}
function savePrefs() {
  try {
    writeFileSync(prefsFile(), JSON.stringify({ keepInTray, notify, checkUpdates }));
  } catch {
    // 存不下来不影响这一次
  }
}

let win: BrowserWindow | null = null;
let settingsWin: BrowserWindow | null = null;
let trayWin: BrowserWindow | null = null; // 托盘弹出面板
let hostAddr: HostAddress | null = null;
let stopWatching: (() => void) | null = null; // 托盘盯着 Host 的那条连接；重启 Host 时换一条
// 构建号：这个应用自带的 Host 文件算出来的。正在跑的 Host 是更新之前起的，构建号就对不上
const build = createHash('sha256').update(readFileSync(join(here, 'host.mjs'))).digest('hex').slice(0, 12);
const hostOutdated = () => readHostFile(dataDir)?.build !== build;
let tray: Tray | null = null;
let waiting = 0; // 有几个任务在等人处理

// 新版本提示：只在正式版里查。去 GitHub 上看最新发布的版本（只是一次普通的网页请求，不带任何个人信息），
// 比现在的新就告诉界面，人点了才打开下载页。还没有签名证书，mac 上没法自动安装更新，所以只提示
const RELEASES_API = 'https://api.github.com/repos/liangyh/AMOTask/releases/latest';
let update: { version: string; current: string; url: string } | null = null;
// 比版本号：主.次.修订逐个比；相同时正式版比预发布版新
function newer(a: string, b: string): boolean {
  const parse = (v: string) => {
    const [core = '', pre] = v.split('-', 2);
    return { nums: core.split('.').map((n) => Number(n) || 0), pre: !!pre };
  };
  const x = parse(a);
  const y = parse(b);
  for (let i = 0; i < 3; i++) if ((x.nums[i] ?? 0) !== (y.nums[i] ?? 0)) return (x.nums[i] ?? 0) > (y.nums[i] ?? 0);
  return !x.pre && y.pre;
}
async function checkUpdate() {
  if (!app.isPackaged || !checkUpdates) return;
  try {
    const r = await fetch(RELEASES_API, { headers: { accept: 'application/vnd.github+json', 'user-agent': `AMOTask/${app.getVersion()}` }, signal: AbortSignal.timeout(15_000) });
    if (!r.ok) return;
    const j = (await r.json()) as { tag_name?: unknown; html_url?: unknown };
    const version = typeof j.tag_name === 'string' ? j.tag_name.replace(/^v/, '') : '';
    const url = typeof j.html_url === 'string' && j.html_url.startsWith('https://github.com/') ? j.html_url : '';
    if (!version || !url || !newer(version, app.getVersion())) return;
    update = { version, current: app.getVersion(), url };
    for (const w of [win, settingsWin]) w?.webContents.send('amotask:update', update);
  } catch {
    // 没网、GitHub 连不上：下次再查
  }
}

// 把窗口叫到前面；窗口关掉了就重新开一个
function showWindow(): BrowserWindow | null {
  if (!win && hostAddr) createWindow(hostAddr);
  if (win?.isMinimized()) win.restore();
  win?.show();
  win?.focus();
  return win;
}

// 把窗口叫到前面并打开某个任务（点了系统通知）
function openTask(taskId: string) {
  const w = showWindow();
  if (!w) return;
  const send = () => w.webContents.send('amotask:openTask', taskId);
  if (w.webContents.isLoading()) w.webContents.once('did-finish-load', send);
  else send();
}

// 系统通知，照设计稿的双平台规则：有事等人处理时通知，带「批准」和「打开」。窗口正在前台时不发。
const shown = new Set<Notification>(); // 通知对象要留着引用，不然被回收以后点了没反应
function popup(title: string, body: string, onClick: () => void, approve?: () => void) {
  if (!notify || !Notification.isSupported() || win?.isFocused()) return;
  // mac 上通知要是「提醒」样式才显示按钮：打包配置里把 NSUserNotificationAlertStyle 设成了 alert（横幅样式不显示按钮，0.1.0 实测）
  const n = new Notification({ title, body, ...(approve ? { actions: [{ type: 'button' as const, text: '批准' }] } : {}) });
  n.on('click', () => {
    shown.delete(n);
    onClick();
  });
  n.on('action', () => {
    shown.delete(n);
    approve?.();
  });
  n.on('close', () => shown.delete(n));
  shown.add(n);
  n.show();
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
// 在主窗口里弹出新建任务；窗口是刚开的话，等界面加载完再让它弹
function newTaskInMain() {
  const w = showWindow();
  if (!w) return;
  const ask = () => w.webContents.send('amotask:newTask');
  if (w.webContents.isLoading()) w.webContents.once('did-finish-load', ask);
  else ask();
}

// 托盘弹出面板，照设计稿：点托盘图标弹出来（mac 在菜单栏图标下面，Windows 在任务栏上面），点到别处就收起
const TRAY_W = 360;
function positionTray(height: number) {
  if (!tray || !trayWin) return;
  const b = tray.getBounds();
  const area = screen.getDisplayNearestPoint({ x: b.x, y: b.y }).workArea;
  let x = Math.round(b.x + b.width / 2 - TRAY_W / 2);
  x = Math.max(area.x + 8, Math.min(x, area.x + area.width - TRAY_W - 8));
  // 托盘在屏幕上半部分（mac 菜单栏、顶部任务栏）就往下弹，不然往上弹
  const below = b.y < area.y + area.height / 2;
  const y = below ? Math.round(b.y + b.height + 4) : Math.round(b.y - height - 4);
  trayWin.setBounds({ x, y: Math.max(area.y, y), width: TRAY_W, height });
}
function toggleTrayPanel() {
  if (!hostAddr) return;
  if (trayWin?.isVisible()) return trayWin.hide();
  if (!trayWin) {
    trayWin = new BrowserWindow({
      width: TRAY_W,
      height: 260,
      show: false,
      frame: false,
      transparent: true,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      hasShadow: true,
      webPreferences: { preload: join(here, 'preload.cjs'), contextIsolation: true, sandbox: true },
    });
    trayWin.on('blur', () => trayWin?.hide());
    trayWin.on('closed', () => (trayWin = null));
    guardLinks(trayWin, hostAddr);
    void trayWin.loadURL(`${hostAddr.url}/?window=tray`);
    trayWin.once('ready-to-show', () => {
      positionTray(trayWin!.getBounds().height);
      trayWin?.show();
    });
    return;
  }
  positionTray(trayWin.getBounds().height);
  trayWin.show();
  trayWin.focus();
}

function trayMenu() {
  return Menu.buildFromTemplate([
      { label: '打开 AMOTask', click: () => void showWindow() },
      { label: '新任务', click: () => newTaskInMain() },
      { type: 'separator' },
      { label: waiting ? `${waiting} 个任务在等你处理` : '没有任务在等你', enabled: false },
      { type: 'separator' },
      // 退出应用会把 Host 一起停掉；有任务在进行时先问（before-quit 里）
      { label: '退出 AMOTask', click: () => app.quit() },
  ]);
}
function refreshTray() {
  if (!tray) return;
  tray.setToolTip(waiting ? `AMOTask：${waiting} 个任务在等你处理` : 'AMOTask');
  if (mac) tray.setTitle(waiting ? ` ${waiting}` : '');
}
function createTray() {
  if (tray) return;
  tray = new Tray(trayImage());
  // 单击弹出面板；右键是菜单（打开窗口、新任务、退出）
  tray.on('click', () => toggleTrayPanel());
  tray.on('right-click', () => tray?.popUpContextMenu(trayMenu()));
  refreshTray();
}
function destroyTray() {
  trayWin?.destroy();
  trayWin = null;
  tray?.destroy();
  tray = null;
}
// 等你处理的任务数：以托盘的身份连上 Host，任务一有变化就重新数一遍
function watchWaiting(addr: HostAddress): () => void {
  const client = new HostClient(addr, 'tray');
  const count = async (): Promise<number | null> => {
    try {
      const r = await client.query('task.list', {});
      // 组织里别的设备上轮到我答的审批和提问、别人派来等我接受的任务，也算在等我（Host 是旧版本时没有这两个查询）
      const [remote, incoming] = await Promise.all([
        client.query('org.pending', {}).then((x) => x.data.length, () => 0),
        client.query('org.incoming', {}).then((x) => x.data.length, () => 0),
      ]);
      waiting = r.data.filter((t) => t.status === 'needs_input').length + remote + incoming;
      refreshTray();
      return r.seq;
    } catch {
      return null; // Host 暂时连不上
    }
  };
  // 哪些事要发通知：要批准、要回答、做完了等审阅
  const notifyFor = async (e: { type: string; payload: unknown }) => {
    if (!notify) return;
    const p = e.payload as { taskId?: string; itemId?: string; to?: string };
    if (!p.taskId) return;
    const wanted = e.type === 'approval.requested' || e.type === 'question.asked' || (e.type === 'task.statusChanged' && p.to === 'in_review');
    if (!wanted) return;
    try {
      const task = (await client.query('task.get', { taskId: p.taskId })).data;
      if (!task) return;
      if (e.type === 'task.statusChanged') return popup(`「${task.title}」做完了`, '等你审阅改动', () => openTask(task.id));
      const pending = (await client.query('session.pending', {})).data.find((x) => x.item.id === p.itemId);
      if (!pending) return;
      const item = pending.item;
      if (item.kind === 'approval') {
        popup(`「${task.title}」在等你批准`, `${item.title} ${item.command}`.trim(), () => openTask(task.id), () => {
          void client.command('approval.respond', { sessionId: item.sessionId, itemId: item.id, decision: 'approve' });
        });
      } else if (item.kind === 'question') {
        popup(`「${task.title}」在等你回答`, item.questions[0]?.question ?? '', () => openTask(task.id));
      }
    } catch {
      // 查不到就不发了
    }
  };
  // 组织里的事也发通知：别人派来任务等我接受；别的设备上轮到我批准或回答；我派出去的任务做完了。
  // 每件事只提一次：记下已经提过的。刚连上时已经在等的不算新的
  const told = new Set<string>();
  let primed = false;
  const notifyOrg = async (e: { type: string; payload: unknown }) => {
    try {
      if (e.type === 'org.incomingChanged') {
        for (const x of (await client.query('org.incoming', {})).data) {
          if (told.has(x.taskId)) continue;
          told.add(x.taskId);
          if (primed) popup(`${x.from.name} 给这台电脑派了一个任务`, `「${x.title}」等你接受`, () => showWindow());
        }
      } else if (e.type === 'org.pendingChanged') {
        const [pending, tasks] = await Promise.all([client.query('org.pending', {}), client.query('org.tasks', {})]);
        for (const p of pending.data) {
          if (told.has(p.item.id)) continue;
          told.add(p.item.id);
          const title = tasks.data.find((t) => t.task.id === p.taskId)?.task.title ?? '';
          if (!primed) continue;
          if (p.item.kind === 'approval') {
            const item = p.item;
            popup(`「${title}」在等你批准`, `${item.title} ${item.command}`.trim(), () => openTask(p.taskId), () => {
              void client.command('org.relay', { deviceId: p.deviceId, type: 'approval.respond', payload: { sessionId: item.sessionId, itemId: item.id, decision: 'approve' } });
            });
          } else if (p.item.kind === 'question') popup(`「${title}」在等你回答`, p.item.questions[0]?.question ?? '', () => openTask(p.taskId));
        }
      } else if (e.type === 'org.taskChanged') {
        const { task } = e.payload as { task: { task: { id: string; title: string; status: string }; deviceId: string; createdBy: string } };
        const key = `review:${task.task.id}`;
        if (task.task.status !== 'in_review') return void told.delete(key);
        if (told.has(key)) return;
        told.add(key);
        const me = (await client.query('org.state', {})).data.me;
        if (primed && me && task.createdBy === me.memberId && task.deviceId !== me.deviceId) popup(`「${task.task.title}」做完了`, '在别的设备上，等你审阅改动', () => openTask(task.task.id));
      }
    } catch {
      // 查不到就不发了
    }
  };
  let unsubscribe: (() => void) | null = null;
  let stopped = false;
  // 先数一遍，再从那个时刻开始听事件；第一次没连上就过一会儿再试，不从头重放
  const watch = async () => {
    if (stopped) return;
    const seq = await count();
    if (seq === null) return void setTimeout(() => void watch(), 3000);
    if (stopped) return;
    // 现在已经在等的先记下，不当成新来的
    await notifyOrg({ type: 'org.incomingChanged', payload: {} });
    await notifyOrg({ type: 'org.pendingChanged', payload: {} });
    primed = true;
    unsubscribe = client.subscribe(seq, (e) => {
      if (e.type.startsWith('task.') || e.type === 'org.pendingChanged' || e.type === 'org.incomingChanged') void count();
      void notifyFor(e);
      if (e.type.startsWith('org.')) void notifyOrg(e);
    });
  };
  void watch();
  return () => {
    stopped = true;
    unsubscribe?.();
  };
}

// 从访达、程序坞或开机启动打开时，mac 只给应用一个最短的 PATH（/usr/bin:/bin:/usr/sbin:/sbin），
// Homebrew、nvm 装的 gh、node、npm 都不在里面：Host 找不到 gh，agent 跑的命令和 setup 脚本里的 npm 也找不到。
// 所以像 VS Code 一样，启动时用人自己的登录 shell 读一次完整的 PATH，再交给 Host（Host 和它拉起的一切都继承）。
// 读不到（shell 配置卡住、超时）就把常见的安装位置补上。Windows 上应用本来就拿得到完整的 PATH，不用做
async function fixPath(): Promise<void> {
  if (process.platform === 'win32') return;
  const shellPath = process.env.SHELL || '/bin/zsh';
  const mark = '__AMOTASK_PATH__';
  const read = await new Promise<string | null>((resolvePath) => {
    execFile(
      shellPath,
      ['-ilc', `printf '${mark}%s${mark}' "$PATH"`],
      // 这个变量让人在 shell 配置里能认出这次启动，跳过耗时的东西
      { timeout: 10_000, env: { ...process.env, AMOTASK_RESOLVING_SHELL_ENV: '1' } },
      (err, stdout) => {
        const m = new RegExp(`${mark}(.*?)${mark}`, 's').exec(stdout ?? '');
        resolvePath(err && !m ? null : m?.[1]?.trim() || null);
      },
    );
  });
  const common = [join(homedir(), '.local', 'bin'), '/opt/homebrew/bin', '/opt/homebrew/sbin', '/usr/local/bin'];
  const parts = [...(read ? read.split(delimiter) : []), ...(process.env.PATH ?? '').split(delimiter), ...common].filter(Boolean);
  process.env.PATH = [...new Set(parts)].join(delimiter);
  if (!read) console.warn('[shell] 没能从登录 shell 读到 PATH，补上了常见的安装位置');
}

async function ensureHost(): Promise<HostAddress> {
  const running = await locateHost(dataDir);
  if (running) return running;
  // 用 Electron 自带的 Node 跑 Host，不用另带一份 Node
  spawn(process.execPath, [join(here, 'host.mjs'), '--data', dataDir, '--ui', join(here, 'ui')], {
    // AMOTASK_LAUNCHED_BY：写进 host.json，退出应用时只停自己拉起的 Host，在终端里起的不管
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', AMOTASK_BUILD: build, AMOTASK_LAUNCHED_BY: 'desktop' },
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

// 请 Host 停下（和命令行的 stop 一样），等它退出；10 秒还没退出，就结束它的进程
async function stopHost() {
  const old = readHostFile(dataDir);
  if (hostAddr) await fetch(`${hostAddr.url}/api/shutdown`, { method: 'POST', headers: { authorization: `Bearer ${hostAddr.token}` } }).catch(() => {});
  const gone = async () => {
    for (let i = 0; i < 50; i++) {
      if (!(await locateHost(dataDir))) return true;
      await new Promise((r) => setTimeout(r, 200));
    }
    return false;
  };
  if (!(await gone()) && old) {
    try {
      process.kill(old.pid);
    } catch {
      // 进程已经不在了
    }
    await gone();
  }
}

// 换成这个应用自带的 Host：停掉旧的，再拉起新的，窗口都重新连。
// 正在跑的 agent 会被打断；Host 起来后，会话标成中断，在任务里发一条消息就能接着聊。只在人点了「重启 Host」时做
async function restartHost() {
  await stopHost();
  stopWatching?.();
  hostAddr = await ensureHost();
  stopWatching = watchWaiting(hostAddr);
  void win?.loadURL(`${hostAddr.url}/`);
  void settingsWin?.loadURL(`${hostAddr.url}/?window=settings`);
  trayWin?.destroy(); // 下次点托盘时按新地址重新建
  trayWin = null;
}

// 退出应用：把自己拉起的 Host 一起停掉。有任务在进行时先问，说清楚会打断什么。
// 在终端里起的 Host 不是这个应用拉起的，照旧留着；关机、注销时不弹框，系统会结束所有进程
const ACTIVE = ['queued', 'preparing', 'running', 'needs_input', 'finishing'];
let quitReady = false; // 问过了、Host 也停了：接下来真的退出
let quitAsking = false; // 正在问或正在停 Host，再按一次退出不重复来
let systemShutdown = false;
async function quitWithHost() {
  const addr = hostAddr;
  if (!addr) return;
  const client = new HostClient(addr, 'tray');
  const active = await client.query('task.list', {}).then((r) => r.data.filter((t) => ACTIVE.includes(t.status)), () => []);
  // 这台电脑是组织的主机、还有别的设备连着：退出后它们就同步不了了，也要先说清楚
  const others = await client.query('org.state', {}).then((r) => (r.data.isHost ? r.data.devices.filter((d) => d.online && d.id !== r.data.me?.deviceId).length : 0), () => 0);
  if (active.length || others) {
    const hostNote = others ? `这台电脑是组织的主机，还有 ${others} 台设备连着：退出后它们同步不了组织任务，也收不到新派的任务，直到你再打开 AMOTask（它们各自电脑上的任务不受影响）。` : '';
    const r = await dialog.showMessageBox({
      type: 'warning',
      message: active.length ? `有 ${active.length} 个任务在进行，确定退出吗？` : '这台电脑是组织的主机，确定退出吗？',
      detail: [active.length ? '退出 AMOTask 会把后台的 Host 一起停掉：这些任务会停在现在这一步，等你批准或回答的也会取消。下次打开后，在任务里发一条消息就能接着聊。' : '', hostNote].filter(Boolean).join('\n\n'),
      buttons: ['退出', '取消'],
      defaultId: 0,
      cancelId: 1,
    });
    if (r.response !== 0) return;
  }
  // 先收起窗口，免得停 Host 的这一两秒里界面显示「连不上 Host」
  for (const w of [win, settingsWin, trayWin]) w?.hide();
  stopWatching?.();
  await stopHost();
  quitReady = true;
  app.quit();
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

// Windows 上要有应用 ID，系统通知才会显示，点了也才找得回这个应用
if (process.platform === 'win32') app.setAppUserModelId('com.amotask.app');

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
  // 托盘面板里点的按钮
  ipcMain.handle('amotask:showMain', () => {
    trayWin?.hide();
    showWindow();
  });
  ipcMain.handle('amotask:openTaskFromTray', (_e, taskId: unknown) => {
    trayWin?.hide();
    if (typeof taskId === 'string') openTask(taskId);
  });
  ipcMain.handle('amotask:newTaskFromTray', () => {
    trayWin?.hide();
    newTaskInMain();
  });
  ipcMain.handle('amotask:hideTray', () => trayWin?.hide());
  ipcMain.handle('amotask:trayResize', (_e, height: unknown) => {
    if (typeof height === 'number' && height > 40 && height < 900) positionTray(Math.round(height));
  });
  ipcMain.handle('amotask:revealDataDir', () => shell.openPath(dataDir));
  // 正在跑的 Host 是不是旧版本（应用更新过、Host 还是之前起的那个）
  ipcMain.handle('amotask:hostStatus', () => ({ outdated: hostOutdated() }));
  ipcMain.handle('amotask:restartHost', () => restartHost());
  // 有没有新版本；打开下载页（只认 GitHub 上的发布页）
  ipcMain.handle('amotask:updateStatus', () => update);
  ipcMain.handle('amotask:openUpdate', () => {
    if (update?.url.startsWith('https://github.com/')) void shell.openExternal(update.url);
  });
  // 开机启动只在装好的正式版里能设：开发时设了，系统会把开发用的 Electron 登记成开机启动
  ipcMain.handle('amotask:getShellPrefs', () => ({ openAtLogin: app.isPackaged && app.getLoginItemSettings().openAtLogin, canOpenAtLogin: app.isPackaged, keepInTray, notify, checkUpdates, canCheckUpdates: app.isPackaged }));
  ipcMain.handle('amotask:setShellPref', (_e, key: unknown, value: unknown) => {
    if (typeof value !== 'boolean') return;
    if (key === 'openAtLogin' && app.isPackaged) app.setLoginItemSettings({ openAtLogin: value });
    if (key === 'notify') {
      notify = value;
      savePrefs();
    }
    if (key === 'checkUpdates') {
      checkUpdates = value;
      savePrefs();
      if (value) void checkUpdate();
      else update = null;
    }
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

  app.on('before-quit', (e) => {
    if (quitReady || systemShutdown) return;
    if (quitAsking) return e.preventDefault();
    if (!hostAddr || readHostFile(dataDir)?.launchedBy !== 'desktop') return;
    e.preventDefault();
    quitAsking = true;
    void quitWithHost().finally(() => (quitAsking = false));
  });

  void app.whenReady().then(async () => {
    powerMonitor.on('shutdown', () => (systemShutdown = true));
    loadTheme();
    loadPrefs();
    setMenu();
    // 正式版才需要：从终端起的开发版已经有完整的 PATH
    if (app.isPackaged) await fixPath();
    try {
      hostAddr = await ensureHost();
      createWindow(hostAddr);
      stopWatching = watchWaiting(hostAddr);
      // 托盘建不起来（比如有的 Linux 桌面没有托盘）不该挡住应用
      if (keepInTray) {
        try {
          createTray();
          // 记下图标在屏幕上的位置：菜单栏图标太多时，mac 会把它挤到刘海后面看不见，位置能看出来。
          // 刚建好时系统还没排好位置（读出来是 0），等一会儿再读
          setTimeout(() => console.log('[tray] 托盘已建好，位置', JSON.stringify(tray?.getBounds()), '屏幕', JSON.stringify(screen.getPrimaryDisplay().bounds)), 3000);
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
    // 启动一会儿后查一次新版本，之后每 6 小时查一次
    setTimeout(() => void checkUpdate(), 10_000).unref();
    setInterval(() => void checkUpdate(), 6 * 3600_000).unref();
  });

  // 关掉所有窗口：应用留在托盘里（mac 上还留在程序坞），从托盘菜单里可以重新打开窗口或退出，Host 照常运行。
  // 设置里选了不留在托盘、或者托盘没建起来时，除 mac 外直接退出，免得留下一个没有入口的进程；退出就会走上面停 Host 的流程。
  app.on('window-all-closed', () => {
    if (!mac && !tray) app.quit();
  });
}
