// 把 project/ 下的每张画板截成 PNG，按平台放到 ../foundations、../macos、../windows。
// 用法（在仓库根目录）：npx electron docs/design/source/shots.mjs
// 截图是给人和 AI 快速看的；改设计要改这里的生成脚本，再重新生成画板和截图。
import { app, BrowserWindow } from 'electron';
import fs from 'node:fs';
import path from 'node:path';

const here = import.meta.dirname;
const project = path.join(here, 'project');
const { boards } = JSON.parse(fs.readFileSync(path.join(project, 'canvas.json'), 'utf8'));
const SHEETS = ['Foundations', 'Platform', 'Tray']; // 设计基础那一行

// 每截完一张就关掉那个窗口。没有窗口时 Electron 默认会退出应用，这里拦住，等全部截完再退
app.on('window-all-closed', () => {});

// 不能在最外层 await whenReady()：Electron 要等这个文件执行完才会就绪，会互相等住
app.whenReady().then(async () => {
  for (const [file, b] of Object.entries(boards)) {
    const name = file.replace('.dc.html', '');
    const dir = path.join(here, '..', SHEETS.includes(name) ? 'foundations' : name.startsWith('Win') ? 'windows' : 'macos');
    fs.mkdirSync(dir, { recursive: true });
    // 不显示窗口，在后台画
    const win = new BrowserWindow({ show: false, width: b.w, height: b.h, useContentSize: true, webPreferences: { offscreen: true } });
    await win.loadFile(path.join(project, file));
    await new Promise((r) => setTimeout(r, 300));
    const image = await win.webContents.capturePage();
    fs.writeFileSync(path.join(dir, `${name}.png`), image.toPNG());
    win.destroy();
    console.log(`${name}.png ${image.getSize().width}x${image.getSize().height}`);
  }
  app.exit(0);
});
// 万一卡住，不要一直挂着
setTimeout(() => {
  console.error('两分钟还没截完，退出');
  app.exit(1);
}, 120_000);
