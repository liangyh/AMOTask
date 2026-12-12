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

// 新任务对话框按后来定的两条画（docs/decisions.md D9、D10）：只起标题，不发给 agent；在哪里干活必须由人明确选，没有默认值。
const label = (K, text) => `<div style="margin-bottom: 6px; font-size: ${K.T.fs2}px; font-weight: 600; color: ${K.T.text2}">${text}</div>`;
const titleBox = (K) => `<div style="display: flex; flex-direction: column; gap: 6px"><input type="text" aria-label="任务标题" value="登录失败时增加重试与退避" style="display: block; width: 100%; height: ${K.T.ctrlH + 8}px; box-sizing: border-box; padding: 0 10px; border-radius: ${K.T.rCtrl}px; border: 1px solid ${K.T.accentText}; background: ${K.T.field}; color: ${K.T.text}; font-family: inherit; font-size: ${K.T.fs}px; outline: 0"><span style="color: ${K.T.text3}; font-size: ${K.T.fs2}px">这里只起标题，不会发给 agent。建好后进任务页写下具体需求，再开始。</span></div>`;
const pickers = (K) => `<div style="display: flex; flex-wrap: wrap; gap: 12px"><div style="flex: 1 1 200px; min-width: 0">${label(K, '项目')}<div style="display: flex; align-items: center; gap: 6px"><div style="flex: 1; min-width: 0">${K.popup('web-app', { block: true, icon: 'folder' })}</div>${K.btn('添加', { kind: 'ghost', icon: 'plus' })}</div></div><div style="flex: 1 1 200px; min-width: 0">${label(K, 'Agent')}${K.popup('Claude Code', { block: true, icon: 'spark' })}</div></div>`;
// chosen：还没选时是 null，整块用琥珀色提醒
const where = (K, chosen) => {
  const { T } = K;
  const mode = (id, name, desc) => `<label style="flex: 1 1 200px; min-width: 0; display: flex; gap: 8px; padding: 10px; border-radius: ${T.rCtrl + 2}px; border: 1px solid ${chosen === id ? T.accentText : T.line}; background: ${chosen === id ? T.accentSoft : T.surface}; cursor: pointer"><input type="radio" name="mode"${chosen === id ? ' checked' : ''} style="margin: 3px 0 0; accent-color: ${T.accent}"><span style="display: flex; flex-direction: column; gap: 2px"><span style="font-weight: 600">${name}</span><span style="font-size: ${T.fs2}px; color: ${T.text2}; line-height: 17px">${desc}</span></span></label>`;
  const legendColor = chosen ? T.text2 : T.amber;
  return `<fieldset style="margin: 0; min-width: 0; display: flex; flex-direction: column; gap: 8px; padding: 6px 12px 12px; border-radius: ${T.rCtrl + 2}px; border: 2px solid ${chosen ? T.line : T.amberLine}; background: ${chosen ? 'transparent' : T.amberSoft}">
<legend style="padding: 0 4px; font-size: ${T.fs2}px; font-weight: 600; color: ${legendColor}">在哪里干活（必选）</legend>
${chosen ? '' : `<p style="margin: 0; font-size: ${T.fs2}px; font-weight: 500; color: ${T.amber}">必须选一种，不选建不了任务。这决定 Claude Code 会不会直接改你项目目录里的文件。</p>`}
<div style="display: flex; flex-wrap: wrap; gap: 8px">${mode('worktree', '独立的 worktree', '新建一个任务分支和一个独立的目录，agent 在那里面改，项目目录不受影响。做完再决定合并、只保留分支还是丢弃。')}${mode('inplace', '直接在项目目录里', '不建分支，直接改项目目录里的文件。改动立刻生效，不能一键丢弃；多个任务同时改这个目录会互相影响。')}</div>
${chosen === 'worktree' ? `<div style="display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding-top: 4px"><span style="font-size: ${T.fs2}px; font-weight: 600; color: ${T.text2}">从哪个分支开始</span>${K.popup('main', { small: true, icon: 'branch' })}</div>` : ''}
</fieldset>`;
};
const taskFooter = (K, chosen) => `<span style="flex: 1 1 200px; min-width: 0; display: inline-flex; align-items: center; gap: 6px; color: ${K.T.text3}; font-size: ${K.T.fs2}px">${chosen === 'worktree' ? `${K.ic('branch', 13)}将新建任务分支，从 ${K.mono('main')} 开始` : ''}</span>${order(K, K.btn('创建', { kind: 'primary', key: 'enter', href: K.link('task') }), K.btn('取消', { key: 'esc', href: K.link('board') }))}`;

// ---------- 新任务：刚打开，还没选在哪里干活 ----------
export function newTask(K) {
  const body = `${titleBox(K)}\n${pickers(K)}\n${where(K, null)}`;
  return K.shell({ ...boardParts(K), overlay: dialog(K, { id: 'nt-title', title: '新任务', body, footer: taskFooter(K, null), width: 600 }) });
}

// ---------- 新任务：选了独立的 worktree，再选从哪个分支开始 ----------
export function newTaskMore(K) {
  const body = `${titleBox(K)}\n${pickers(K)}\n${where(K, 'worktree')}`;
  return K.shell({ ...boardParts(K), overlay: dialog(K, { id: 'ntm-title', title: '新任务', body, footer: taskFooter(K, 'worktree'), width: 600 }) });
}
