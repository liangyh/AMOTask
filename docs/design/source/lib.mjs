// 设计稿生成器的公共部分：主题、图标、基础组件、窗口外壳。
// 每个界面按平台（mac / win）和明暗（dark / light）各生成一份静态 .dc.html。

export const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const SHARED = {
  dark: {
    accent: '#3A69D9', onAccent: '#FFFFFF', accentText: '#8FB0FF', accentSoft: '#22304F',
    amber: '#F5B94A', amberSoft: '#3A2E14', amberLine: '#7A5E22', amberSolid: '#F5B94A', onAmber: '#1C1D20',
    green: '#5FCF94', greenDot: '#3FB97A', greenSoft: '#1B3326',
    red: '#F2867B', redSoft: '#3A2222',
    addBg: '#1D3327', delBg: '#3B2424', scrim: 'rgba(0,0,0,0.55)', scheme: 'dark',
  },
  light: {
    accent: '#2F5BD0', onAccent: '#FFFFFF', accentText: '#2F5BD0', accentSoft: '#E8EEFF',
    amber: '#8A5200', amberSoft: '#FFF3D6', amberLine: '#E3C06B', amberSolid: '#8A5200', onAmber: '#FFFFFF',
    green: '#1F7A4D', greenDot: '#2E9E63', greenSoft: '#E6F4EC',
    red: '#C0362C', redSoft: '#FCEBE9',
    addBg: '#E6F4EC', delBg: '#FCEBE9', scrim: 'rgba(20,22,28,0.35)', scheme: 'light',
  },
};

const NEUTRAL = {
  mac: {
    dark: { window: '#1C1D20', chrome: '#25262A', surface: '#26272B', raised: '#2F3136', line: '#34363C', field: '#17181B', text: '#ECEDEF', text2: '#B4B8C1', text3: '#979DA8', sel: '#34363C' },
    light: { window: '#FFFFFF', chrome: '#F0F1F3', surface: '#F6F7F9', raised: '#FFFFFF', line: '#DFE1E6', field: '#FFFFFF', text: '#1B1D21', text2: '#4E5460', text3: '#666D7A', sel: '#E1E3E8' },
  },
  win: {
    dark: { window: '#272727', chrome: '#202020', surface: '#2D2D2D', raised: '#353535', line: '#3D3D3D', field: '#1F1F1F', text: '#F3F3F3', text2: '#C8C8C8', text3: '#A3A3A3', sel: '#333333' },
    light: { window: '#F9F9F9', chrome: '#F3F3F3', surface: '#FFFFFF', raised: '#FFFFFF', line: '#E0E0E0', field: '#FFFFFF', text: '#1A1A1A', text2: '#4A4A4A', text3: '#666666', sel: '#E6E6E6' },
  },
};

const ICONS = {
  board: '<rect x="2" y="2.5" width="3.5" height="11" rx="1"/><rect x="6.25" y="2.5" width="3.5" height="7.5" rx="1"/><rect x="10.5" y="2.5" width="3.5" height="9.5" rx="1"/>',
  bell: '<path d="M4 11V7a4 4 0 0 1 8 0v4l1 1.5H3L4 11Z"/><path d="M6.5 14h3"/>',
  monitor: '<rect x="2" y="3" width="12" height="8" rx="1.5"/><path d="M6 13.5h4M8 11v2.5"/>',
  laptop: '<rect x="3" y="3.5" width="10" height="7" rx="1"/><path d="M1.5 12.5h13"/>',
  server: '<rect x="2.5" y="3" width="11" height="4" rx="1"/><rect x="2.5" y="9" width="11" height="4" rx="1"/><path d="M5 5h.01M5 11h.01"/>',
  folder: '<path d="M2 4.5A1.5 1.5 0 0 1 3.5 3h2.6l1.4 1.5h5A1.5 1.5 0 0 1 14 6v5.5a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 11.5v-7Z"/>',
  branch: '<circle cx="4.5" cy="3.5" r="1.5"/><circle cx="4.5" cy="12.5" r="1.5"/><circle cx="11.5" cy="5.5" r="1.5"/><path d="M4.5 5v6M11.5 7c0 2.6-3.2 2.4-5.6 3.3"/>',
  plus: '<path d="M8 3v10M3 8h10"/>',
  search: '<circle cx="7" cy="7" r="4.25"/><path d="m10.2 10.2 3.3 3.3"/>',
  gear: '<circle cx="8" cy="8" r="2"/><path d="M8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2M3.4 3.4l1.4 1.4M11.2 11.2l1.4 1.4M3.4 12.6l1.4-1.4M11.2 4.8l1.4-1.4"/>',
  down: '<path d="m4 6 4 4 4-4"/>',
  right: '<path d="m6 4 4 4-4 4"/>',
  left: '<path d="m10 4-4 4 4 4"/>',
  updown: '<path d="m5 6 3-3 3 3M5 10l3 3 3-3"/>',
  check: '<path d="m3.5 8.5 3 3 6-7"/>',
  x: '<path d="m4 4 8 8M12 4l-8 8"/>',
  terminal: '<rect x="2" y="3" width="12" height="10" rx="1.5"/><path d="m5 6.5 2 1.5-2 1.5M8.5 10H11"/>',
  file: '<path d="M4 2.5h5l3 3v8H4v-11Z"/><path d="M9 2.5v3h3"/>',
  users: '<circle cx="6" cy="6" r="2.25"/><path d="M2 13c.4-2.2 2-3.5 4-3.5s3.6 1.3 4 3.5"/><path d="M10.5 4a2 2 0 0 1 0 4M12 10c1.2.5 1.8 1.5 2 3"/>',
  merge: '<circle cx="4.5" cy="3.5" r="1.5"/><circle cx="4.5" cy="12.5" r="1.5"/><circle cx="11.5" cy="9" r="1.5"/><path d="M4.5 5v6M4.5 5c0 3 3 4 5.5 4"/>',
  trash: '<path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.5 8.5h6l.5-8.5"/>',
  up: '<path d="M8 13V3M4 7l4-4 4 4"/>',
  clip: '<path d="M11.5 7.5 7 12a2.5 2.5 0 0 1-3.5-3.5L8.5 3.5a1.75 1.75 0 0 1 2.5 2.5L6.2 10.8"/>',
  shield: '<path d="M8 2 3 4v4c0 3 2.2 5 5 6 2.8-1 5-3 5-6V4L8 2Z"/>',
  spark: '<path d="M8 2.5 9.3 6.7 13.5 8l-4.2 1.3L8 13.5 6.7 9.3 2.5 8l4.2-1.3L8 2.5Z"/>',
  dots: '<path d="M3.5 8h.01M8 8h.01M12.5 8h.01" stroke-width="2"/>',
  pr: '<circle cx="4.5" cy="3.5" r="1.5"/><circle cx="4.5" cy="12.5" r="1.5"/><circle cx="11.5" cy="12.5" r="1.5"/><path d="M4.5 5v6M11.5 11V6.5a2 2 0 0 0-2-2H8M9.5 3 8 4.5 9.5 6"/>',
  question: '<circle cx="8" cy="8" r="5.75"/><path d="M6.2 6.4a1.9 1.9 0 0 1 3.7.5c0 1.3-1.9 1.6-1.9 2.8M8 11.7h.01"/>',
  comment: '<path d="M2.5 4A1.5 1.5 0 0 1 4 2.5h8A1.5 1.5 0 0 1 13.5 4v5.5A1.5 1.5 0 0 1 12 11H7l-3 2.5V11A1.5 1.5 0 0 1 2.5 9.5V4Z"/>',
  inboxIn: '<path d="M8 2.5v6M5.5 6 8 8.5 10.5 6"/><path d="M2.5 9.5v2A1.5 1.5 0 0 0 4 13h8a1.5 1.5 0 0 0 1.5-1.5v-2"/>',
};

const NAMES = {
  mac: { board: 'Main', newtask: 'NewTask', task: 'Task', review: 'Review', inbox: 'Inbox', devices: 'Devices', settings: 'Settings', welcome: 'Welcome', newtaskmore: 'NewTaskMore', orgnew: 'OrgNew', orgjoin: 'OrgJoin' },
  win: { board: 'WinBoard', newtask: 'WinNewTask', task: 'WinTask', review: 'WinReview', inbox: 'WinInbox', devices: 'WinDevices', settings: 'WinSettings', welcome: 'WinWelcome', newtaskmore: 'WinNewTaskMore', orgnew: 'WinOrgNew', orgjoin: 'WinOrgJoin' },
};
// 浅色版的文件名在后面加 Light
export const fileOf = (platform, mode, screen) => `${NAMES[platform][screen]}${mode === 'light' ? 'Light' : ''}`;

export function makeKit(platform, mode = 'dark') {
  const mac = platform === 'mac';
  const T = {
    ...SHARED[mode], ...NEUTRAL[platform][mode],
    font: mac
      ? "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'PingFang SC', 'Helvetica Neue', sans-serif"
      : "'Segoe UI Variable Text', 'Segoe UI', 'Microsoft YaHei UI', 'Microsoft YaHei', sans-serif",
    mono: mac ? "'SF Mono', ui-monospace, Menlo, monospace" : "'Cascadia Mono', Consolas, 'Courier New', monospace",
    fs: mac ? 13 : 14, fs2: 12, fs3: mac ? 11 : 12,
    rCtrl: mac ? 6 : 4, rCard: mac ? 10 : 8,
    navH: mac ? 28 : 36, ctrlH: mac ? 28 : 32,
  };
  // 浅色下「浮起」和窗口都是白色，气泡和小标记需要一个能看出来的底色
  T.bubble = mode === 'dark' ? T.raised : mac ? '#ECEEF2' : '#EBEBEB';
  T.shadow = mode === 'dark' ? '0 24px 60px rgba(0,0,0,0.45)' : '0 24px 60px rgba(20,22,28,0.18)';

  // 每个平台的画板都从那台电脑的视角画：本机排第一，路径用那个系统的写法
  const DEV = { M: { name: 'MacBook Pro', icon: 'laptop', os: 'macOS' }, W: { name: '工位 PC', icon: 'monitor', os: 'Windows 11' }, S: { name: '构建服务器', icon: 'server', os: 'Mac mini · 共享' } };
  const local = mac ? DEV.M : DEV.W;
  const other = mac ? DEV.W : DEV.M;
  const devs = { A: local, B: other, W: DEV.W, M: DEV.M, S: DEV.S };
  const path = (p) => (mac ? `~/.amotask/${p}` : `%LOCALAPPDATA%\\AMOTask\\${p.replace(/\//g, '\\')}`);

  const ic = (name, size = 16) => `<svg aria-hidden="true" width="${size}" height="${size}" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" style="flex: none">${ICONS[name]}</svg>`;

  const KEYS = mac
    ? { K: '⌘K', N: '⌘N', enter: '⌘↩', comma: '⌘,', O: '⌘O', esc: 'esc' }
    : { K: 'Ctrl+K', N: 'Ctrl+N', enter: 'Ctrl+Enter', comma: 'Ctrl+,', O: 'Ctrl+O', esc: 'Esc' };
  const kbd = (k) => KEYS[k];

  const link = (screen) => `${fileOf(platform, mode, screen)}.dc.html`;

  const btn = (label, o = {}) => {
    const { kind = 'secondary', icon, key, small, href, grow } = o;
    const h = small ? T.ctrlH - 4 : T.ctrlH;
    const look = {
      primary: `background: ${T.accent}; color: ${T.onAccent}; border: 1px solid ${T.accent}`,
      secondary: `background: ${T.raised}; color: ${T.text}; border: 1px solid ${T.line}`,
      ghost: `background: transparent; color: ${T.text2}; border: 1px solid transparent`,
      danger: `background: transparent; color: ${T.red}; border: 1px solid ${T.line}`,
    }[kind];
    const st = `display: inline-flex; align-items: center; justify-content: center; gap: 6px; height: ${h}px; padding: 0 ${small ? 8 : 12}px; border-radius: ${T.rCtrl}px; font-family: inherit; font-size: ${small ? T.fs2 : T.fs}px; font-weight: 500; line-height: 1; white-space: nowrap; cursor: pointer; box-sizing: border-box; text-decoration: none; ${grow ? 'flex: 1; ' : ''}${look}`;
    const inner = `${icon ? ic(icon, 14) : ''}<span>${label}</span>${key ? `<span style="font-size: ${T.fs3}px; font-weight: 400">${kbd(key)}</span>` : ''}`;
    return href ? `<a href="${href}" style="${st}">${inner}</a>` : `<button type="button" style="${st}">${inner}</button>`;
  };

  const iconBtn = (icon, label, o = {}) => `<button type="button" aria-label="${label}" style="display: inline-flex; align-items: center; justify-content: center; width: ${T.ctrlH}px; height: ${T.ctrlH}px; padding: 0; border: 0; border-radius: ${T.rCtrl}px; background: ${o.fill || 'transparent'}; color: ${o.color || T.text2}; cursor: pointer; flex: none">${ic(icon)}</button>`;

  // 下拉按钮：mac 是上下双箭头的弹出按钮，Windows 是单个向下箭头的组合框
  const popup = (label, o = {}) => `<button type="button" aria-haspopup="listbox" style="display: ${o.block ? 'flex' : 'inline-flex'}; align-items: center; justify-content: space-between; gap: 8px; height: ${o.small ? T.ctrlH - 4 : T.ctrlH}px; padding: 0 ${mac ? 6 : 10}px 0 10px; border-radius: ${T.rCtrl}px; border: 1px solid ${T.line}; background: ${T.raised}; color: ${T.text}; font-family: inherit; font-size: ${o.small ? T.fs2 : T.fs}px; white-space: nowrap; cursor: pointer; box-sizing: border-box; ${o.block ? 'width: 100%; ' : ''}"><span style="display: inline-flex; align-items: center; gap: 6px; min-width: 0">${o.icon ? `<span style="display: flex; color: ${T.text3}">${ic(o.icon, 14)}</span>` : ''}<span style="overflow: hidden; text-overflow: ellipsis">${label}</span></span><span style="display: flex; color: ${T.text3}">${ic(mac ? 'updown' : 'down', 14)}</span></button>`;

  const TONES = () => ({ neutral: [T.bubble, T.text2], amber: [T.amberSoft, T.amber], green: [T.greenSoft, T.green], accent: [T.accentSoft, T.accentText], red: [T.redSoft, T.red] });
  const chip = (text, tone = 'neutral', icon) => {
    const [bg, fg] = TONES()[tone];
    return `<span style="display: inline-flex; align-items: center; gap: 4px; height: 20px; padding: 0 8px; border-radius: 10px; background: ${bg}; color: ${fg}; font-size: ${T.fs2}px; font-weight: 500; line-height: 1; white-space: nowrap; flex: none">${icon ? ic(icon, 12) : ''}${text}</span>`;
  };

  const dot = (color) => `<span aria-hidden="true" style="width: 8px; height: 8px; border-radius: 50%; background: ${color}; flex: none"></span>`;
  const ring = (color) => `<span aria-hidden="true" style="width: 8px; height: 8px; border-radius: 50%; border: 1.5px solid ${color}; box-sizing: border-box; flex: none"></span>`;
  const mono = (text, color) => `<span style="font-family: ${T.mono}; font-size: 12px${color ? `; color: ${color}` : ''}">${text}</span>`;

  const seg = (items, active) => `<div role="group" style="display: inline-flex; padding: 2px; gap: 2px; border-radius: ${T.rCtrl + 1}px; background: ${T.field}; border: 1px solid ${T.line}">${items.map((it, i) => `<button type="button" aria-pressed="${i === active}" style="height: ${T.ctrlH - 6}px; padding: 0 10px; border: 0; border-radius: ${T.rCtrl - 1}px; background: ${i === active ? T.raised : 'transparent'}; color: ${i === active ? T.text : T.text2}; font-family: inherit; font-size: ${T.fs2}px; font-weight: 500; cursor: pointer">${it}</button>`).join('')}</div>`;

  const search = (width) => `<label style="display: flex; align-items: center; gap: 6px; height: ${T.ctrlH}px; width: ${width}; max-width: 100%; padding: 0 8px; box-sizing: border-box; border-radius: ${T.rCtrl}px; background: ${T.field}; border: 1px solid ${T.line}; color: ${T.text3}">${ic('search', 14)}<input type="search" aria-label="搜索任务或会话" placeholder="搜索任务或会话" style="flex: 1; min-width: 0; background: transparent; border: 0; outline: 0; color: ${T.text}; font-family: inherit; font-size: ${T.fs}px; padding: 0"><span style="font-size: ${T.fs3}px; white-space: nowrap">${kbd('K')}</span></label>`;

  // ---------- 侧栏 ----------
  const navItem = (icon, label, o = {}) => {
    const a = o.active;
    const pill = !mac && a ? `<span aria-hidden="true" style="position: absolute; left: 0; top: 50%; width: 3px; height: 16px; margin-top: -8px; border-radius: 2px; background: ${T.accentText}"></span>` : '';
    return `<a href="${o.href || '#'}"${a ? ' aria-current="page"' : ''} style="position: relative; display: flex; align-items: center; gap: 8px; height: ${T.navH}px; padding: 0 ${mac ? 8 : 12}px; border-radius: ${T.rCtrl}px; color: ${a ? T.text : T.text2}; background: ${a ? T.sel : 'transparent'}; text-decoration: none; flex: none">${pill}<span style="display: flex; color: ${a ? T.accentText : T.text3}">${ic(icon)}</span><span style="flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap">${label}</span>${o.badge ? `<span style="min-width: 18px; height: 18px; padding: 0 5px; box-sizing: border-box; border-radius: 9px; background: ${T.amberSolid}; color: ${T.onAmber}; font-size: 11px; font-weight: 600; line-height: 1; display: inline-flex; align-items: center; justify-content: center">${o.badge}</span>` : ''}${o.count ? `<span style="color: ${a ? T.text2 : T.text3}; font-size: ${T.fs2}px">${o.count}</span>` : ''}${o.trail || ''}</a>`;
  };
  const navLabel = (text, action) => `<div style="display: flex; align-items: center; justify-content: space-between; height: 24px; margin-top: 12px; padding: 0 ${mac ? 8 : 12}px; color: ${T.text3}; font-size: ${T.fs3}px; font-weight: 600; flex: none"><span>${text}</span>${action || ''}</div>`;
  const tinyPlus = (label) => `<button type="button" aria-label="${label}" style="display: inline-flex; align-items: center; justify-content: center; width: 20px; height: 20px; padding: 0; border: 0; border-radius: 4px; background: transparent; color: ${T.text3}; cursor: pointer">${ic('plus', 13)}</button>`;

  // personal：还没加入任何组织时的侧栏，只有本机的东西，底部有创建或加入组织的入口
  const sidebar = (active, personal) => {
    const orgBtn = (mark, name) => `<button type="button" aria-haspopup="menu" style="display: flex; align-items: center; gap: 8px; height: ${T.navH + 6}px; margin-bottom: 6px; padding: 0 ${mac ? 8 : 12}px; border: 0; border-radius: ${T.rCtrl}px; background: transparent; color: ${T.text}; font-family: inherit; font-size: ${T.fs}px; font-weight: 600; text-align: left; cursor: pointer; flex: none">${mark}<span style="flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap">${name}</span><span style="display: flex; color: ${T.text3}">${ic(mac ? 'updown' : 'down', 14)}</span></button>`;
    const markBase = 'display: inline-flex; align-items: center; justify-content: center; width: 20px; height: 20px; border-radius: 5px; flex: none';
    const user = (role) => `<div style="display: flex; align-items: center; gap: 8px; height: ${T.navH + 8}px; padding: 0 ${mac ? 8 : 12}px; flex: none"><span aria-hidden="true" style="display: inline-flex; align-items: center; justify-content: center; width: 22px; height: 22px; border-radius: 50%; background: ${T.raised}; border: 1px solid ${T.line}; color: ${T.text2}; font-size: 11px; font-weight: 600; flex: none">屿</span><span style="flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: ${T.text2}">陈屿</span>${role ? `<span style="color: ${T.text3}; font-size: ${T.fs2}px">${role}</span>` : ''}</div>`;
    const gear = mac ? '' : navItem('gear', '设置', { href: link('settings'), active: active === 'settings' });
    const spacer = `<div style="flex: 1 1 12px"></div>`;
    if (personal) {
      // personal === 'created'：组织刚建好，还只有这一台设备
      const created = personal === 'created';
      return [
        created
          ? orgBtn(`<span aria-hidden="true" style="${markBase}; background: ${T.accent}; color: ${T.onAccent}; font-size: 11px; font-weight: 700">星</span>`, '星图工作室')
          : orgBtn(`<span aria-hidden="true" style="${markBase}; background: ${T.bubble}; color: ${T.text2}">${ic(local.icon, 13)}</span>`, '只在本机'),
        navItem('bell', '需要你', { badge: 1 }),
        navItem('board', '看板', { active: active === 'board' }),
        navLabel('项目', tinyPlus('添加项目')),
        navItem('folder', 'web-app', { count: 3 }),
        navItem('folder', 'docs', { count: 1 }),
        spacer,
        created ? '' : `<a href="${link('orgjoin')}" style="display: flex; align-items: flex-start; gap: 8px; margin-bottom: 6px; padding: 8px ${mac ? 8 : 12}px; border: 1px dashed ${T.line}; border-radius: ${T.rCtrl + 2}px; color: ${T.text2}; font-size: ${T.fs2}px; line-height: 17px; text-decoration: none; flex: none"><span style="display: flex; margin-top: 1px; color: ${T.text3}">${ic('users', 14)}</span><span>创建或加入组织，把任务派给别的设备</span></a>`,
        gear,
        user(created ? '管理员' : ''),
      ].join('\n');
    }
    return [
      orgBtn(`<span aria-hidden="true" style="${markBase}; background: ${T.accent}; color: ${T.onAccent}; font-size: 11px; font-weight: 700">星</span>`, '星图工作室'),
      navItem('bell', '需要你', { href: link('inbox'), active: active === 'inbox', badge: 4 }),
      navItem('board', '看板', { href: link('board'), active: active === 'board' }),
      navItem('users', '设备与成员', { href: link('devices'), active: active === 'devices' }),
      navLabel('项目', tinyPlus('添加项目')),
      navItem('folder', 'web-app', { count: 6 }),
      navItem('folder', 'api-server', { count: 2 }),
      navItem('folder', 'docs', { count: 1 }),
      navLabel('设备'),
      navItem(local.icon, `${local.name}（本机）`, { trail: dot(T.greenDot) }),
      navItem(other.icon, other.name, { trail: dot(T.greenDot) }),
      navItem('server', '构建服务器', { trail: ring(T.text3) }),
      spacer,
      gear,
      user('管理员'),
    ].join('\n');
  };

  // ---------- 窗口外壳 ----------
  // left / right 是工具栏左右两部分；sub 是工具栏下面的一行（标签页、筛选）；overlay 是盖在整个窗口上的层。
  const shell = ({ active, personal, left, right = '', sub = '', body, overlay = '', back }) => {
    const rootBase = `position: relative; min-height: 100vh; box-sizing: border-box; color: ${T.text}; font-family: ${T.font}; font-size: ${T.fs}px; line-height: 20px; color-scheme: ${T.scheme}`;
    const header = `<header style="display: flex; flex-wrap: wrap; align-items: center; gap: 10px; min-height: ${mac ? 52 : 56}px; box-sizing: border-box; padding: 8px ${mac ? 16 : 20}px; border-bottom: 1px solid ${T.line}"><div style="display: flex; align-items: center; gap: 10px; min-width: 0; flex: 1 1 240px">${left}</div><div style="display: flex; align-items: center; gap: 8px">${mac ? search('220px') : ''}${right}</div></header>`;
    if (mac) {
      const lights = ['#FF5F57', '#FEBC2E', '#28C840'].map((c) => `<span style="width: 12px; height: 12px; border-radius: 50%; background: ${c}"></span>`).join('');
      return `<div style="${rootBase}; display: flex; flex-wrap: wrap; background: ${T.window}">
<nav aria-label="主导航" style="flex: 1 1 232px; box-sizing: border-box; display: flex; flex-direction: column; gap: 2px; padding: 0 10px 10px; background: ${T.chrome}; border-right: 1px solid ${T.line}">
<div aria-hidden="true" style="display: flex; align-items: center; gap: 8px; height: 52px; padding-left: 9px; flex: none">${lights}</div>
${sidebar(active, personal)}
</nav>
<main style="flex: 999 1 560px; min-width: 0; display: flex; flex-direction: column">
${header}
${sub}
${body}
</main>
${overlay}
</div>`;
    }
    const cap = (path, label) => `<button type="button" aria-label="${label}" style="display: inline-flex; align-items: center; justify-content: center; width: 46px; height: 44px; padding: 0; border: 0; background: transparent; color: ${T.text}; cursor: pointer"><svg aria-hidden="true" width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" stroke-width="1">${path}</svg></button>`;
    return `<div style="${rootBase}; display: flex; flex-direction: column; background: ${T.chrome}">
<div style="display: flex; align-items: center; height: 44px; flex: none">
<div style="display: flex; align-items: center; gap: 10px; flex: 1 1 0; min-width: 0; padding-left: ${back ? 4 : 16}px">${back ? `<a href="${back}" aria-label="返回" style="display: inline-flex; align-items: center; justify-content: center; width: 40px; height: 36px; border-radius: 4px; color: ${T.text}; text-decoration: none">${ic('left')}</a>` : ''}<span aria-hidden="true" style="display: inline-flex; align-items: center; justify-content: center; width: 16px; height: 16px; border-radius: 4px; background: ${T.accent}; color: ${T.onAccent}">${ic('spark', 11)}</span><span style="font-size: 12px; white-space: nowrap">AMOTask</span></div>
<div style="flex: 0 1 380px; min-width: 0">${search('100%')}</div>
<div style="display: flex; justify-content: flex-end; flex: 1 1 0">${cap('<path d="M0 5h10"/>', '最小化')}${cap('<rect x="0.5" y="0.5" width="9" height="9"/>', '最大化')}${cap('<path d="m0 0 10 10M10 0 0 10"/>', '关闭')}</div>
</div>
<div style="flex: 1; display: flex; flex-wrap: wrap">
<nav aria-label="主导航" style="flex: 1 1 232px; box-sizing: border-box; display: flex; flex-direction: column; gap: 2px; padding: 4px 6px 8px">
${sidebar(active, personal)}
</nav>
<main style="flex: 999 1 560px; min-width: 0; display: flex; flex-direction: column; background: ${T.window}; border-top: 1px solid ${T.line}; border-left: 1px solid ${T.line}; border-top-left-radius: 8px">
${header}
${sub}
${body}
</main>
</div>
${overlay}
</div>`;
  };

  // 没有侧栏的窗口，首次启动时用
  const bare = (body) => {
    const rootBase = `position: relative; min-height: 100vh; box-sizing: border-box; display: flex; flex-direction: column; color: ${T.text}; font-family: ${T.font}; font-size: ${T.fs}px; line-height: 20px; color-scheme: ${T.scheme}`;
    if (mac) {
      const lights = ['#FF5F57', '#FEBC2E', '#28C840'].map((c) => `<span style="width: 12px; height: 12px; border-radius: 50%; background: ${c}"></span>`).join('');
      return `<div style="${rootBase}; background: ${T.window}">
<div aria-hidden="true" style="display: flex; align-items: center; gap: 8px; height: 52px; padding-left: 19px; flex: none">${lights}</div>
${body}
</div>`;
    }
    const cap = (path, label) => `<button type="button" aria-label="${label}" style="display: inline-flex; align-items: center; justify-content: center; width: 46px; height: 44px; padding: 0; border: 0; background: transparent; color: ${T.text}; cursor: pointer"><svg aria-hidden="true" width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" stroke-width="1">${path}</svg></button>`;
    return `<div style="${rootBase}; background: ${T.chrome}">
<div style="display: flex; align-items: center; justify-content: space-between; height: 44px; flex: none"><div style="display: flex; align-items: center; gap: 10px; padding-left: 16px"><span aria-hidden="true" style="display: inline-flex; align-items: center; justify-content: center; width: 16px; height: 16px; border-radius: 4px; background: ${T.accent}; color: ${T.onAccent}">${ic('spark', 11)}</span><span style="font-size: 12px; white-space: nowrap">AMOTask</span></div><div style="display: flex">${cap('<path d="M0 5h10"/>', '最小化')}${cap('<rect x="0.5" y="0.5" width="9" height="9"/>', '最大化')}${cap('<path d="m0 0 10 10M10 0 0 10"/>', '关闭')}</div></div>
<main style="flex: 1; display: flex; flex-direction: column; background: ${T.window}; border-top: 1px solid ${T.line}">
${body}
</main>
</div>`;
  };

  // 带标签的单行输入框
  const input = (label, value, o = {}) => `<label style="display: flex; flex-direction: column; gap: 6px; ${o.grow ? 'flex: 1 1 200px; min-width: 0' : ''}"><span style="font-size: ${T.fs2}px; font-weight: 600; color: ${T.text2}">${label}</span><input type="text" value="${esc(value)}"${o.placeholder ? ` placeholder="${esc(o.placeholder)}"` : ''} style="width: 100%; height: ${T.ctrlH + 4}px; box-sizing: border-box; padding: 0 10px; border-radius: ${T.rCtrl}px; border: 1px solid ${o.focus ? T.accentText : T.line}; background: ${T.field}; color: ${T.text}; font-family: ${o.mono ? T.mono : 'inherit'}; font-size: ${o.mono ? 15 : T.fs}px; letter-spacing: ${o.mono ? '0.08em' : 'normal'}; outline: 0"></label>`;

  return { T, mac, platform, mode, local, other, devs, path, ic, kbd, link, btn, iconBtn, popup, chip, dot, ring, mono, seg, search, shell, bare, input, navItem };
}

// 一个画板文件。body 里不能出现双花括号（那是模板占位符的写法）。
export function page({ title, body, w, h, T, extraCss = '' }) {
  if (/\{\{|\}\}/.test(body)) throw new Error(`「${title}」的正文里出现了双花括号`);
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<title>${esc(title)}</title>
<script src="./support.js"></script>
</head>
<body>
<x-dc>
<helmet>
<style>
body{margin:0}
a{color:${T.accentText}}a:hover{color:${T.text}}
input::placeholder,textarea::placeholder{color:${T.text3};opacity:1}
${extraCss}</style>
</helmet>
${body}
</x-dc>
<script type="text/x-dc" data-dc-script data-props='{"$preview":{"width":${w},"height":${h}}}'>
class Component extends DCLogic {
renderVals() {
return {};
}
}
</script>
</body>
</html>
`;
}
