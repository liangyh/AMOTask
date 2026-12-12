// 托盘和菜单栏、设计基础、双平台规则。
import { devicesCss } from './more.mjs';

function tray(K, makeKit) {
  const panel = (P) => {
    const T = P.T;
    const clip = 'overflow: hidden; text-overflow: ellipsis; white-space: nowrap';
    const head = (text, n, color) => `<div style="display: flex; align-items: center; gap: 6px; padding: 10px 12px 4px; color: ${T.text3}; font-size: ${T.fs3}px; font-weight: 600">${text}<span style="color: ${color || T.text3}">${n}</span></div>`;
    const waitRow = (title, sub, action) => `<div style="display: flex; align-items: center; gap: 10px; padding: 6px 12px"><div style="flex: 1; min-width: 0; display: flex; flex-direction: column"><span style="font-weight: 600; ${clip}">${title}</span><span style="color: ${T.amber}; font-size: ${T.fs2}px; ${clip}">${sub}</span></div>${P.btn(action, { small: true, kind: 'primary' })}</div>`;
    const runRow = (title, meta) => `<div style="display: flex; align-items: center; gap: 8px; padding: 6px 12px">${P.dot(T.accentText)}<span style="flex: 1; min-width: 0; ${clip}">${title}</span><span style="color: ${T.text3}; font-size: ${T.fs2}px; white-space: nowrap">${meta}</span></div>`;
    return `<div style="width: 340px; border-radius: ${P.mac ? 12 : 8}px; background: ${T.surface}; border: 1px solid ${T.line}; box-shadow: 0 16px 40px rgba(0,0,0,0.5); color: ${T.text}; font-family: ${T.font}; font-size: ${T.fs}px; line-height: 20px; overflow: hidden">
${head('需要你', 2, T.amber)}
${waitRow('登录失败时增加重试与退避', '想运行 npm test -- auth', '批准')}
${waitRow('修复图片上传在 Windows 上的路径问题', '上传目录要不要统一存成正斜杠？', '回答')}
<div style="height: 1px; margin-top: 6px; background: ${T.line}"></div>
${head('进行中', 1)}
${runRow('把设置页迁移到新的表单组件', `${P.other.name} · 12 分钟`)}
<div style="display: flex; align-items: center; gap: 8px; margin-top: 6px; padding: 8px; border-top: 1px solid ${T.line}; background: ${P.mac ? 'transparent' : T.chrome}">${P.btn('打开 AMOTask', { small: true, kind: 'ghost', key: 'O' })}<span style="flex: 1"></span>${P.btn('新任务', { small: true, icon: 'plus' })}</div>
</div>`;
  };
  const glyph = (P, size) => `<span style="position: relative; display: inline-flex; align-items: center; justify-content: center; width: ${size}px; height: ${size - 4}px; border-radius: 5px; background: ${P.T.sel}; color: ${P.T.text}">${P.ic('spark', 14)}<span aria-hidden="true" style="position: absolute; right: 2px; top: 1px; width: 7px; height: 7px; border-radius: 50%; background: ${P.T.amberSolid}"></span></span>`;
  const M = makeKit('mac');
  const Wn = makeKit('win');
  const cap = (text, P) => `<h2 style="margin: 0; color: #B4B8C1; font-family: ${P.T.font}; font-size: 13px; font-weight: 600">${text}</h2>`;
  return `<div style="width: 1040px; height: 500px; box-sizing: border-box; display: flex; gap: 40px; padding: 36px 40px; background: #141518">
<div style="flex: 1; display: flex; flex-direction: column; gap: 14px">
${cap('macOS：菜单栏图标，点开是弹出面板', M)}
<div style="display: flex; align-items: center; justify-content: flex-end; height: 28px; padding: 0 12px; border-radius: 8px; background: ${M.T.chrome}">${glyph(M, 30)}</div>
<div style="display: flex; justify-content: flex-end">${panel(M)}</div>
</div>
<div style="flex: 1; display: flex; flex-direction: column; gap: 14px">
${cap('Windows：托盘图标，点开是浮出面板', Wn)}
<div style="flex: 1; display: flex; flex-direction: column; justify-content: flex-end; align-items: flex-end; gap: 10px">
${panel(Wn)}
<div style="align-self: stretch; display: flex; align-items: center; justify-content: flex-end; height: 44px; padding: 0 12px; border-radius: 8px; background: ${Wn.T.chrome}">${glyph(Wn, 32)}</div>
</div>
</div>
</div>`;
}

function foundations(K, makeKit) {
  const T = K.T;
  const M = makeKit('mac');
  const Wn = makeKit('win');
  const ML = makeKit('mac', 'light');
  const WL = makeKit('win', 'light');
  const sem = (P) => [['强调', P.T.accent], ['强调文字', P.T.accentText], ['等你', P.T.amber], ['完成和在线', P.T.green], ['失败和删除', P.T.red]];
  const txt = (P) => [['主要', P.T.text], ['次要', P.T.text2], ['辅助', P.T.text3]];
  const h2 = (text) => `<h2 style="margin: 0; font-size: 17px; font-weight: 600">${text}</h2>`;
  const card = (inner, style = '') => `<div style="box-sizing: border-box; padding: 16px; border-radius: 10px; background: ${T.surface}; border: 1px solid ${T.line}; ${style}">${inner}</div>`;
  const grid = (min, inner) => `<div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(min(${min}px, 100%), 1fr)); gap: 16px">${inner}</div>`;
  const principle = (title, text) => card(`<h3 style="margin: 0 0 6px; font-size: 14px; font-weight: 600">${title}</h3><p style="margin: 0; color: ${T.text2}; text-wrap: pretty">${text}</p>`);

  const sw = (name, hex) => `<div style="display: flex; flex-direction: column; gap: 4px; flex: 0 0 112px"><div style="height: 44px; border-radius: 8px; background: ${hex}; border: 1px solid ${T.line}"></div><span style="font-size: 12px">${name}</span><span style="font-family: ${T.mono}; font-size: 11.5px; color: ${T.text3}">${hex}</span></div>`;
  const swRow = (label, items) => `<div style="display: flex; flex-wrap: wrap; gap: 12px 24px"><h3 style="flex: 0 0 120px; margin: 0; padding-top: 12px; font-size: 13px; font-weight: 600; color: ${T.text2}">${label}</h3><div style="flex: 1 1 400px; display: flex; flex-wrap: wrap; gap: 12px">${items.map(([n, h]) => sw(n, h)).join('')}</div></div>`;
  const neutrals = (P) => [['窗口', P.T.window], ['侧栏和标题栏', P.T.chrome], ['卡片', P.T.surface], ['浮起', P.T.raised], ['分隔线', P.T.line], ['输入框', P.T.field]];

  const typeCard = (P, name) => {
    const t = P.T;
    const line = (sample, spec, style) => `<div style="display: flex; align-items: baseline; justify-content: space-between; gap: 16px; padding: 7px 0; border-top: 1px solid ${T.line}"><span style="min-width: 0; ${style}">${sample}</span><span style="flex: none; color: ${T.text3}; font-family: ${T.mono}; font-size: 11.5px">${spec}</span></div>`;
    return card(`<h3 style="margin: 0 0 4px; font-size: 14px; font-weight: 600">${name}</h3><p style="margin: 0 0 10px; color: ${T.text3}; font-family: ${T.mono}; font-size: 11.5px; line-height: 17px">${t.font}</p><div style="font-family: ${t.font}">
${line('登录失败时增加重试与退避', '标题 15 / 600', 'font-size: 15px; font-weight: 600')}
${line('重试已经加好：最多 3 次', `正文 ${t.fs} / 400`, `font-size: ${t.fs}px`)}
${line('MacBook Pro · 2 分钟前', '辅助 12 / 400', `font-size: 12px; color: ${T.text2}`)}
${line('项目', `标签 ${t.fs3} / 600`, `font-size: ${t.fs3}px; font-weight: 600; color: ${T.text2}`)}
${line('task/142-login-retry', '代码 12 等宽', `font-family: ${t.mono}; font-size: 12px`)}
</div>`);
  };

  const compCard = (P, name) => {
    const t = P.T;
    const row = (inner) => `<div style="display: flex; flex-wrap: wrap; align-items: center; gap: 8px">${inner}</div>`;
    return `<div style="box-sizing: border-box; display: flex; flex-direction: column; gap: 14px; padding: 16px; border-radius: 10px; background: ${t.window}; border: 1px solid ${t.line}; color: ${t.text}; font-family: ${t.font}; font-size: ${t.fs}px; line-height: 20px">
<h3 style="margin: 0; font-size: 14px; font-weight: 600">${name}</h3>
${row(`${P.btn('批准', { kind: 'primary', key: 'enter' })}${P.btn('取消')}${P.btn('拒绝并说明…', { kind: 'ghost' })}${P.btn('丢弃', { kind: 'danger', icon: 'trash' })}`)}
${row(`${P.chip('进行中', 'accent')}${P.chip('等你批准', 'amber')}${P.chip('待审阅', 'neutral')}${P.chip('完成', 'green')}${P.chip('失败', 'red')}`)}
${row(`${P.seg(['看板', '列表'], 0)}${P.popup('每次询问', { icon: 'shield' })}`)}
${row(P.search('260px'))}
<div style="display: flex; flex-direction: column; gap: 2px; width: 232px; max-width: 100%; box-sizing: border-box; padding: 6px; border-radius: 8px; background: ${t.chrome}">${P.navItem('bell', '需要你', { badge: 4 })}${P.navItem('board', '看板', { active: true })}${P.navItem('folder', 'web-app', { count: 6 })}</div>
</div>`;
  };

  return `<div style="min-height: 100vh; box-sizing: border-box; padding: 40px; background: ${T.window}; color: ${T.text}; font-family: ${T.font}; font-size: 13px; line-height: 20px; color-scheme: dark">
<div style="max-width: 1200px; margin: 0 auto; display: flex; flex-direction: column; gap: 28px">
<div style="display: flex; flex-direction: column; gap: 6px"><h1 style="margin: 0; font-size: 28px; line-height: 36px; font-weight: 600">设计基础</h1><p style="margin: 0; color: ${T.text2}">深色和浅色各一套，默认跟随系统外观，也可以在设置里固定成其中一种。两个平台共用语义色和布局，中性色、字体、控件尺寸各自贴近系统。</p></div>
${grid(300, `${principle('等你的事最显眼', '琥珀色只用在需要人处理的地方：待批准、待回答、角标。别的地方不用它。')}${principle('对话是主角', '任务页把宽度留给对话。改动、终端、信息是标签页，不常驻。')}${principle('跟着系统走', '窗口控制、侧栏、对话框按钮顺序、快捷键，各用各平台的习惯。')}`)}
<div style="display: flex; flex-direction: column; gap: 16px">${h2('颜色')}
${swRow('macOS 深色', neutrals(M))}
${swRow('Windows 深色', neutrals(Wn))}
${swRow('深色下的文字', txt(M))}
${swRow('深色下的语义色', sem(M))}
<div style="height: 1px; background: ${T.line}"></div>
${swRow('macOS 浅色', neutrals(ML))}
${swRow('Windows 浅色', neutrals(WL))}
${swRow('浅色下的文字', txt(ML))}
${swRow('浅色下的语义色', sem(ML))}
</div>
<div style="display: flex; flex-direction: column; gap: 16px">${h2('字体')}${grid(420, `${typeCard(M, 'macOS')}${typeCard(Wn, 'Windows')}`)}</div>
<div style="display: flex; flex-direction: column; gap: 16px">${h2('组件')}${grid(420, `${compCard(M, 'macOS')}${compCard(Wn, 'Windows')}`)}</div>
</div>
</div>`;
}

const RULES = [
  ['窗口控制', '红绿灯在左上，嵌在整高的侧栏里', '最小化、最大化、关闭在右上；标题栏高 44'],
  ['标题栏内容', '不显示应用名，工具栏和标题栏合一', '应用图标和名称在左，搜索居中，子页面有返回箭头'],
  ['侧栏', '半透明材质，从窗口顶到底；选中项是灰底', 'Mica 底；选中项左侧有强调色短条；内容区是左上圆角的浮层'],
  ['搜索', '工具栏右侧，⌘K', '标题栏中间，Ctrl+K'],
  ['设置入口', '应用菜单里的「设置…」，⌘,，独立窗口', '侧栏底部的「设置」，Ctrl+,，在主窗口里打开'],
  ['常用快捷键', '⌘N 新任务，⌘↩ 批准或发送，esc 取消', 'Ctrl+N 新任务，Ctrl+Enter 批准或发送，Esc 取消'],
  ['对话框按钮', '主按钮在最右，取消在它左边', '主按钮在左，取消在最右；按钮区有底色'],
  ['下拉控件', '弹出按钮，上下双箭头', '组合框，向下单箭头'],
  ['关闭窗口', '应用留在程序坞和菜单栏，Host 继续运行', '应用留在托盘，Host 继续运行'],
  ['常驻入口', '菜单栏图标，点开是弹出面板', '托盘图标，点开是浮出面板'],
  ['系统通知', '通知中心，带「批准」「打开」两个操作', 'Windows 通知，带同样的两个操作'],
  ['字体', 'SF Pro 加苹方，正文 13', 'Segoe UI Variable 加微软雅黑，正文 14'],
  ['等宽字体', 'SF Mono', 'Cascadia Mono'],
  ['控件高度', '按钮和输入框 28，导航行 28', '按钮和输入框 32，导航行 36'],
  ['圆角', '控件 6，卡片 10，对话框 12', '控件 4，卡片 8，对话框 8'],
  ['路径写法', '~/.amotask/worktrees/web-app/142', '%LOCALAPPDATA%\\AMOTask\\worktrees\\web-app\\142'],
  ['外观', '设置里三选一：跟随系统（默认）、浅色、深色。系统切换外观时立即跟着变', '同样三选一，默认跟随系统。跟随的是 Windows 的应用模式'],
];

function platform(K) {
  const T = K.T;
  const cell = `padding: 10px 14px; border-bottom: 1px solid ${T.line}; text-align: left; vertical-align: top`;
  const th = (text, width) => `<th scope="col" style="width: ${width}%; padding: 10px 14px; border-bottom: 1px solid ${T.line}; background: ${T.surface}; text-align: left; font-size: 13px; font-weight: 600">${text}</th>`;
  const rows = RULES.map(([k, m, w]) => `<tr><th scope="row" style="${cell}; color: ${T.text2}; font-weight: 600">${k}</th><td style="${cell}">${m}</td><td style="${cell}">${w}</td></tr>`).join('\n');
  return `<div style="min-height: 100vh; box-sizing: border-box; padding: 40px; background: ${T.window}; color: ${T.text}; font-family: ${T.font}; font-size: 13px; line-height: 20px; color-scheme: dark">
<div style="max-width: 1200px; margin: 0 auto; display: flex; flex-direction: column; gap: 20px">
<div style="display: flex; flex-direction: column; gap: 6px"><h1 style="margin: 0; font-size: 28px; line-height: 36px; font-weight: 600">双平台规则</h1><p style="margin: 0; color: ${T.text2}">同一个界面在两个系统上哪里不一样。没列出来的地方两边相同。</p></div>
<div style="overflow-x: auto"><table class="t" style="width: 100%; min-width: 640px; border: 1px solid ${T.line}; border-radius: 10px">
<thead><tr>${th('项目', 16)}${th('macOS', 42)}${th('Windows', 42)}</tr></thead>
<tbody>
${rows}
</tbody>
</table></div>
</div>
</div>`;
}

export const sheets = [
  { file: 'Foundations', title: '设计基础', render: foundations, w: 1280, h: 2000 },
  { file: 'Platform', title: '双平台规则', render: platform, w: 1280, h: 904, css: devicesCss },
  { file: 'Tray', title: '菜单栏和托盘', render: tray, w: 1040, h: 500, fill: false },
];
