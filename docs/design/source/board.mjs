// 看板，以及盖在看板上的对话框（新任务、新任务的更多选项）。

const TASKS = {
  todo: [
    { project: 'web-app', agent: '未指派', title: '订单导出支持 CSV 分片下载', status: '待办', tone: 'idle' },
    { project: 'api-server', agent: 'Codex', title: '升级 ESLint 到 9 并修掉新报的告警', status: '排队中 · 等设备上线', tone: 'idle', dev: 'S' },
  ],
  doing: [
    { project: 'web-app', agent: 'Claude Code', title: '登录失败时增加重试与退避', branch: 'task/142-login-retry', status: '等你批准', tone: 'wait', dev: 'A', wait: '想运行 npm test -- auth' },
    { project: 'web-app', agent: 'Claude Code', title: '修复图片上传在 Windows 上的路径问题', branch: 'task/139-upload-path', status: '等你回答', tone: 'wait', dev: 'W', wait: '上传目录要不要统一存成正斜杠？' },
    { project: 'web-app', agent: 'Codex', title: '把设置页迁移到新的表单组件', branch: 'task/140-settings-form', status: '进行中 · 12 分钟', tone: 'run', dev: 'B' },
  ],
  review: [
    { project: 'api-server', agent: 'Claude Code', title: '为 API 客户端补充单元测试', branch: 'task/137-client-tests', status: '+182 −12 · 6 个文件', tone: 'review', dev: 'S' },
    { project: 'web-app', agent: 'Codex', title: '清理已废弃的 feature flag', branch: 'task/136-drop-flags', status: '+24 −310 · 14 个文件', tone: 'review', dev: 'A' },
  ],
  done: [
    { project: 'web-app', agent: 'Claude Code', title: '接入错误上报 SDK', status: '已合并 · 工作区已清理', tone: 'done', dev: 'A' },
    { project: 'docs', agent: 'Claude Code', title: '补充本地开发指南', status: '已开 PR #58', tone: 'done', dev: 'B' },
  ],
};

// 还没加入组织时只有本机的任务
const PERSONAL = {
  todo: [TASKS.todo[0]],
  doing: [TASKS.doing[0]],
  review: [TASKS.review[1]],
  done: [TASKS.done[0], TASKS.done[1]],
};

function card(K, t, personal) {
  const { T } = K;
  const tone = {
    idle: [T.text3, K.ring(T.text3)], run: [T.accentText, K.dot(T.accentText)], wait: [T.amber, K.dot(T.amber)],
    review: [T.text2, K.dot(T.text2)], done: [T.green, K.dot(T.greenDot)],
  }[t.tone];
  const waiting = t.tone === 'wait';
  const d = t.dev && !personal ? K.devs[t.dev] : null;
  return `<a href="${K.link(t.tone === 'review' ? 'review' : 'task')}" style="display: flex; flex-direction: column; gap: 8px; padding: 12px; border-radius: ${T.rCard}px; background: ${T.surface}; border: 1px solid ${waiting ? T.amberLine : T.line}; color: ${T.text}; text-decoration: none">
<div style="display: flex; align-items: center; justify-content: space-between; gap: 8px; color: ${T.text3}; font-size: ${T.fs2}px"><span style="display: inline-flex; align-items: center; gap: 5px">${K.ic('folder', 13)}${t.project}</span><span>${t.agent}</span></div>
<div style="font-weight: 600; line-height: 19px">${t.title}</div>
${t.branch ? `<div style="display: flex; align-items: center; gap: 5px; min-width: 0; color: ${T.text3}; font-family: ${T.mono}; font-size: 11.5px">${K.ic('branch', 13)}<span style="overflow: hidden; text-overflow: ellipsis; white-space: nowrap">${t.branch}</span></div>` : ''}
<div style="display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 4px 8px; font-size: ${T.fs2}px"><span style="display: inline-flex; align-items: center; gap: 6px; color: ${tone[0]}">${tone[1]}${t.status}</span>${d ? `<span style="display: inline-flex; align-items: center; gap: 5px; color: ${T.text3}">${K.ic(d.icon, 13)}${d.name}</span>` : ''}</div>
${waiting ? `<div style="margin: 2px -12px -12px; padding: 8px 12px; border-top: 1px solid ${T.amberLine}; border-radius: 0 0 ${T.rCard - 1}px ${T.rCard - 1}px; background: ${T.amberSoft}; color: ${T.amber}; font-size: ${T.fs2}px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap">${t.wait}</div>` : ''}
</a>`;
}

function column(K, name, list, personal, extra = '') {
  const { T } = K;
  return `<section style="flex: 1 1 220px; min-width: 0; display: flex; flex-direction: column; gap: 8px">
<div style="display: flex; align-items: center; gap: 8px; height: 28px; padding: 0 4px"><h2 style="margin: 0; font-size: ${T.fs}px; font-weight: 600">${name}</h2><span style="color: ${T.text3}; font-size: ${T.fs2}px">${list.length}</span><span style="flex: 1"></span>${extra}</div>
${list.map((t) => card(K, t, personal)).join('\n')}
</section>`;
}

export function boardParts(K, o = {}) {
  const { T } = K;
  const personal = o.personal || false;
  const data = personal ? PERSONAL : TASKS;
  const left = `<h1 style="margin: 0; font-size: 15px; font-weight: 600; white-space: nowrap">看板</h1>${K.seg(['看板', '列表'], 0)}`;
  const right = K.btn('新任务', { kind: 'primary', icon: 'plus', key: 'N', href: K.link('newtask') });
  const filters = personal
    ? K.popup('全部项目', { small: true, icon: 'folder' })
    : `${K.popup('全部项目', { small: true, icon: 'folder' })}${K.popup('所有成员', { small: true, icon: 'users' })}${K.popup('所有设备', { small: true, icon: 'laptop' })}`;
  const sub = `<div style="display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 10px ${K.mac ? 16 : 20}px 0">${filters}<span style="flex: 1"></span><span style="display: inline-flex; align-items: center; gap: 6px; color: ${T.amber}; font-size: ${T.fs2}px">${K.dot(T.amber)}${personal ? 1 : 2} 个任务在等你</span></div>`;
  const addBtn = `<button type="button" aria-label="在待办里新建任务" style="display: inline-flex; align-items: center; justify-content: center; width: 24px; height: 24px; padding: 0; border: 0; border-radius: ${T.rCtrl}px; background: transparent; color: ${T.text3}; cursor: pointer">${K.ic('plus', 14)}</button>`;
  const body = `<div style="display: flex; flex-wrap: wrap; align-items: flex-start; gap: 12px; padding: 12px ${K.mac ? 16 : 20}px 20px">
${column(K, '待办', data.todo, personal, addBtn)}
${column(K, '进行中', data.doing, personal)}
${column(K, '待审阅', data.review, personal)}
${column(K, '完成', data.done, personal)}
</div>`;
  return { active: 'board', personal, left, right, sub, body };
}

export const board = (K) => K.shell(boardParts(K));

// 盖在窗口上的对话框。footer 是底部那一行（左边的说明加右边的按钮）。
export function dialog(K, { id, title, body, footer, width = 620, head = '' }) {
  const { T, mac } = K;
  return `<div style="position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; padding: 24px; box-sizing: border-box; background: ${T.scrim}"><div role="dialog" aria-modal="true" aria-labelledby="${id}" style="position: relative; width: ${width}px; max-width: 100%; box-sizing: border-box; border-radius: ${mac ? 12 : 8}px; background: ${mac ? T.surface : T.window}; border: 1px solid ${T.line}; box-shadow: ${T.shadow}; overflow: hidden">
<div style="display: flex; flex-direction: column; gap: 16px; padding: ${mac ? '18px 20px 16px' : '24px 24px 20px'}">
<div style="display: flex; align-items: center; justify-content: space-between; gap: 12px"><h1 id="${id}" style="margin: 0; font-size: ${mac ? 15 : 20}px; font-weight: 600">${title}</h1>${head}</div>
${body}
</div>
<div style="display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: ${mac ? '12px 20px 16px' : '16px 24px'}; border-top: 1px solid ${T.line}; background: ${mac ? 'transparent' : T.chrome}">${footer}</div>
</div></div>`;
}

// 按钮顺序跟平台走：mac 主按钮在最右，Windows 主按钮在左、取消在右
export const order = (K, primary, cancel) => (K.mac ? `${cancel}${primary}` : `${primary}${cancel}`);

const NEED = '登录接口偶发 502。给登录请求加重试：最多 3 次，指数退避，只对网络错误和 5xx 重试。补上单元测试。';
const label = (K, text, hint) => `<div style="display: flex; align-items: baseline; justify-content: space-between; gap: 8px; margin-bottom: 6px"><span style="font-size: ${K.T.fs2}px; font-weight: 600; color: ${K.T.text2}">${text}</span>${hint ? `<span style="font-size: ${K.T.fs2}px; color: ${K.T.text3}">${hint}</span>` : ''}</div>`;
const need = (K, rows) => `<textarea aria-label="要做什么" rows="${rows}" placeholder="要做什么？写清楚目标和验收标准" style="display: block; width: 100%; box-sizing: border-box; padding: 8px 10px; border-radius: ${K.T.rCtrl}px; border: 1px solid ${K.T.accentText}; background: ${K.T.field}; color: ${K.T.text}; font-family: inherit; font-size: ${K.T.fs}px; line-height: 20px; resize: none; outline: 0">${NEED}</textarea>`;
const taskFooter = (K) => `<span style="flex: 1 1 200px; min-width: 0; display: inline-flex; align-items: center; gap: 6px; color: ${K.T.text3}; font-size: ${K.T.fs2}px">${K.ic('branch', 13)}将创建分支 ${K.mono('task/143-login-retry')}</span>${order(K, K.btn('创建并开始', { kind: 'primary', key: 'enter', href: K.link('task') }), K.btn('取消', { key: 'esc', href: K.link('board') }))}`;

// ---------- 新任务：只写一句需求，其余沿用上次的选择 ----------
export function newTask(K) {
  const { T } = K;
  const more = `<a href="${K.link('newtaskmore')}" style="display: inline-flex; align-items: center; gap: 4px; color: ${T.accentText}; font-size: ${T.fs2}px; text-decoration: none; white-space: nowrap">更多选项${K.ic('down', 13)}</a>`;
  const body = `${need(K, 4)}
<div style="display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px">${K.popup('web-app', { icon: 'folder' })}<span style="flex: 1 1 220px; min-width: 0; color: ${T.text3}; font-size: ${T.fs2}px">和上次一样：本机 · Claude Code · Worktree · 每次询问</span>${more}</div>`;
  return K.shell({ ...boardParts(K), overlay: dialog(K, { id: 'nt-title', title: '新任务', body, footer: taskFooter(K), width: 600 }) });
}

// ---------- 新任务：展开更多选项 ----------
export function newTaskMore(K) {
  const { T, mac } = K;
  const field = (text, control) => `<div style="flex: 1 1 200px; min-width: 0">${label(K, text)}${control}</div>`;
  const mode = (name, desc, checked) => `<label style="flex: 1 1 150px; display: flex; gap: 8px; padding: 10px; border-radius: ${T.rCtrl + 2}px; border: 1px solid ${checked ? T.accentText : T.line}; background: ${checked ? T.accentSoft : 'transparent'}; cursor: pointer"><input type="radio" name="mode"${checked ? ' checked' : ''} style="margin: 3px 0 0; accent-color: ${T.accent}"><span style="display: flex; flex-direction: column; gap: 2px"><span style="font-weight: 600">${name}</span><span style="font-size: ${T.fs2}px; color: ${T.text2}; line-height: 17px">${desc}</span></span></label>`;
  const device = (icon, name, meta, state, o = {}) => `<label style="display: flex; align-items: center; gap: 10px; min-height: ${mac ? 36 : 40}px; padding: 0 10px; border-top: ${o.first ? '0' : `1px solid ${T.line}`}; cursor: ${o.disabled ? 'not-allowed' : 'pointer'}"><input type="radio" name="device"${o.checked ? ' checked' : ''}${o.disabled ? ' disabled' : ''} style="margin: 0; accent-color: ${T.accent}"><span style="display: flex; color: ${T.text3}">${K.ic(icon)}</span><span style="flex: 1; min-width: 0; color: ${o.disabled ? T.text3 : T.text}">${name}<span style="color: ${T.text3}; font-size: ${T.fs2}px">　${meta}</span></span>${state}</label>`;
  const online = `<span style="display: inline-flex; align-items: center; gap: 6px; color: ${T.green}; font-size: ${T.fs2}px">${K.dot(T.greenDot)}在线</span>`;
  const offline = `<span style="display: inline-flex; align-items: center; gap: 6px; color: ${T.text3}; font-size: ${T.fs2}px">${K.ring(T.text3)}离线，上线后开始</span>`;
  const notReady = `<span style="color: ${T.text3}; font-size: ${T.fs2}px">没配置 web-app</span>`;
  const fold = `<a href="${K.link('newtask')}" style="display: inline-flex; align-items: center; gap: 4px; color: ${T.accentText}; font-size: ${T.fs2}px; text-decoration: none; white-space: nowrap">收起选项</a>`;

  const body = `${need(K, 3)}
<div style="display: flex; flex-wrap: wrap; gap: 12px">${field('项目', K.popup('web-app', { block: true, icon: 'folder' }))}${field('从哪个分支开始', K.popup('main', { block: true, icon: 'branch' }))}</div>
<div style="display: flex; flex-wrap: wrap; gap: 12px">${field('Agent', K.popup('Claude Code · Opus', { block: true, icon: 'spark' }))}${field('权限', K.popup('每次询问', { block: true, icon: 'shield' }))}</div>
<div>${label(K, '工作区')}<div style="display: flex; flex-wrap: wrap; gap: 8px">${mode('Worktree', '独立目录，可以和别的任务并行', true)}${mode('分支', '在主工作区里切分支', false)}${mode('原地', '不隔离，直接改', false)}</div></div>
<div>${label(K, '在哪台设备上执行', '这些选择会记住，下次直接沿用')}<div style="border: 1px solid ${T.line}; border-radius: ${T.rCtrl + 2}px; overflow: hidden">
${device(K.local.icon, K.local.name, `本机 · ${K.local.os}`, online, { checked: true, first: true })}
${device(K.other.icon, K.other.name, `${K.other.os} · 1 个任务在跑`, online)}
${device('server', '构建服务器', 'Mac mini · 共享', offline)}
${device('laptop', '林夏的 MacBook', 'macOS', notReady, { disabled: true })}
</div></div>`;
  return K.shell({ ...boardParts(K), overlay: dialog(K, { id: 'ntm-title', title: '新任务', body, footer: taskFooter(K), head: fold }) });
}
