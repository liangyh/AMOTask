// 生成 project/ 下的全部画板和 canvas.json。用法：node build.mjs
import fs from 'node:fs';
import path from 'node:path';
import { makeKit, page, fileOf } from './lib.mjs';
import { board, newTask, newTaskMore } from './board.mjs';
import { welcome, orgNew, orgJoin } from './onboarding.mjs';
import { task, review } from './task.mjs';
import { inbox, devices, devicesCss } from './more.mjs';
import { settings, settingsSize } from './settings.mjs';
import { sheets } from './sheets.mjs';

const root = path.join(import.meta.dirname, 'project');
fs.mkdirSync(root, { recursive: true });

const W = 1280;
const GAP = 80;
const ROW_GAP = 420; // 行间留出放大标题的位置
const boards = {};
const order = [];
const notes = {};

const screens = [
  { key: 'welcome', name: '首次启动', render: welcome },
  { key: 'board', name: '看板', render: board },
  { key: 'newtask', name: '新任务', render: newTask },
  { key: 'newtaskmore', name: '新任务 · 选了 worktree', render: newTaskMore },
  { key: 'task', name: '任务 · 对话', render: task },
  { key: 'review', name: '任务 · 改动与收尾', render: review },
  { key: 'inbox', name: '需要你', render: inbox },
  { key: 'devices', name: '设备与成员', render: devices, css: devicesCss },
  { key: 'orgnew', name: '创建组织', render: orgNew },
  { key: 'orgjoin', name: '加入组织', render: orgJoin },
  { key: 'settings', name: '设置', render: settings, size: settingsSize },
];

function emit(file, title, body, T, { x, y, w, h, fill = true, interactive = false, radius, extraCss }) {
  fs.writeFileSync(path.join(root, `${file}.dc.html`), page({ title, body, w, h, T, extraCss }));
  boards[`${file}.dc.html`] = { x, y, w, h, title, ...(fill ? { expand: 'fill' } : {}), ...(interactive ? { is_interactive: true } : {}), ...(radius ? { radius } : {}) };
  order.push(`${file}.dc.html`);
}

const rowW = screens.length * (W + GAP) - GAP;
const rows = [
  ['mac', 'dark', 'macOS · 深色', 832, 10],
  ['mac', 'light', 'macOS · 浅色', 832, 10],
  ['win', 'dark', 'Windows · 深色', 880, 8],
  ['win', 'light', 'Windows · 浅色', 880, 8],
];

let y = 0;
for (const [platform, mode, label, h, radius] of rows) {
  const K = makeKit(platform, mode);
  notes[`row-${platform}-${mode}`] = { x: 0, y: y - 300, text: label, kind: 'title1', maxW: rowW };
  screens.forEach((s, i) => {
    const size = s.size ? s.size(K.mac) : {};
    emit(fileOf(platform, mode, s.key), `${s.name} · ${label.replace(' · ', ' ')}`, s.render(K), K.T, { x: i * (W + GAP), y, w: W, h, interactive: size.fill !== false, radius, extraCss: s.css, ...size });
  });
  y += h + ROW_GAP;
}

notes['row-base'] = { x: 0, y: y - 300, text: '设计基础与双平台规则', kind: 'title1', maxW: rowW };
let sx = 0;
for (const sheet of sheets) {
  const K = makeKit('mac', 'dark');
  emit(sheet.file, sheet.title, sheet.render(K, makeKit), K.T, { x: sx, y, w: sheet.w, h: sheet.h, fill: sheet.fill !== false, extraCss: sheet.css });
  sx += sheet.w + GAP;
}

const canvas = {
  v: 3,
  createdOnFiles: { v: 1, at: '2026-12-12T08:00:00Z' },
  title: 'AMOTask 界面设计（macOS 与 Windows）',
  launch: { view: 'canvas' },
  pages: [],
  boards,
  order,
  notes,
  designSystems: [],
};
fs.writeFileSync(path.join(root, 'canvas.json'), JSON.stringify(canvas, null, 1));
console.log(`${order.length} 张画板`);
