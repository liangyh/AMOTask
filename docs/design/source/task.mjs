// 任务页：对话占满，改动、终端、信息是标签页。

function head(K, { statusText, statusTone }) {
  const { T, mac } = K;
  const back = mac ? `<a href="${K.link('board')}" aria-label="回到看板" style="display: inline-flex; align-items: center; justify-content: center; width: 28px; height: 28px; border-radius: 6px; color: ${T.text2}; text-decoration: none; flex: none">${K.ic('left')}</a>` : '';
  const left = `${back}<h1 style="margin: 0; min-width: 0; font-size: 15px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap">登录失败时增加重试与退避</h1>${K.chip(statusText, statusTone)}`;
  const right = K.iconBtn('dots', '更多操作');
  return { left, right, back: mac ? undefined : K.link('board') };
}

function tabs(K, active) {
  const { T, mac } = K;
  const pad = mac ? 16 : 20;
  const tab = (key, label, href, count) => {
    const on = key === active;
    return `<a href="${href}"${on ? ' aria-current="page"' : ''} style="display: inline-flex; align-items: center; gap: 6px; height: ${mac ? 36 : 40}px; box-sizing: border-box; border-bottom: 2px solid ${on ? T.accentText : 'transparent'}; color: ${on ? T.text : T.text2}; font-weight: ${on ? 600 : 400}; text-decoration: none; white-space: nowrap">${label}${count ? `<span style="display: inline-flex; align-items: center; height: 16px; padding: 0 5px; border-radius: 8px; background: ${T.bubble}; color: ${T.text2}; font-size: 11px; font-weight: 500; line-height: 1">${count}</span>` : ''}</a>`;
  };
  return `<div style="display: flex; flex-wrap: wrap; align-items: center; gap: 0 20px; padding: 0 ${pad}px; border-bottom: 1px solid ${T.line}">
${tab('chat', '对话', K.link('task'))}${tab('diff', '改动', K.link('review'), 4)}${tab('term', '终端', '#')}${tab('info', '信息', '#')}
<span style="flex: 1"></span>
<span style="display: inline-flex; align-items: center; gap: 6px; color: ${T.text3}; font-size: ${T.fs2}px; white-space: nowrap">${K.ic('branch', 13)}${K.mono('task/142-login-retry', T.text2)}<span>来自</span>${K.mono('main', T.text2)}</span>
<span style="display: inline-flex; align-items: center; gap: 5px; color: ${T.text3}; font-size: ${T.fs2}px; white-space: nowrap">${K.ic(K.local.icon, 13)}${K.local.name}</span>
</div>`;
}

export function task(K) {
  const { T, mac } = K;
  const toolRow = (icon, verb, target, meta, first) => `<div style="display: flex; align-items: center; gap: 8px; min-height: 30px; padding: 0 10px; border-top: ${first ? '0' : `1px solid ${T.line}`}; font-size: ${T.fs2}px"><span style="display: flex; color: ${T.text3}">${K.ic(icon, 14)}</span><span style="color: ${T.text2}; white-space: nowrap">${verb}</span><span style="flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-family: ${T.mono}; color: ${T.text}">${target}</span>${meta ? `<span style="color: ${T.text3}; white-space: nowrap">${meta}</span>` : ''}<span style="display: flex; color: ${T.green}">${K.ic('check', 14)}</span></div>`;
  const tools = (rows) => `<div style="border: 1px solid ${T.line}; border-radius: ${T.rCard}px; overflow: hidden">${rows.join('')}</div>`;
  const say = (text) => `<p style="margin: 0; text-wrap: pretty">${text}</p>`;

  const approval = `<section aria-label="等你批准" style="border: 1px solid ${T.amberLine}; border-radius: ${T.rCard}px; background: ${T.surface}; overflow: hidden">
<div style="display: flex; align-items: center; gap: 8px; padding: 8px 12px; background: ${T.amberSoft}; color: ${T.amber}; font-size: ${T.fs2}px"><span style="display: inline-flex; align-items: center; gap: 6px; font-weight: 600">${K.ic('shield', 14)}等你批准</span><span>Claude 想运行一条命令</span></div>
<div style="display: flex; flex-direction: column; gap: 10px; padding: 12px">
<pre style="margin: 0; padding: 9px 12px; border-radius: ${T.rCtrl}px; background: ${T.field}; border: 1px solid ${T.line}; font-family: ${T.mono}; font-size: 12.5px; line-height: 18px; white-space: pre-wrap">npm test -- auth</pre>
<div style="color: ${T.text3}; font-size: ${T.fs2}px">在这个任务的 worktree 里执行：${K.mono(K.path('worktrees/web-app/142'), T.text2)}</div>
<div style="display: flex; flex-wrap: wrap; align-items: center; gap: 8px">${K.btn('批准', { kind: 'primary', key: 'enter' })}${K.btn('本次会话总是允许 npm test')}${K.btn('拒绝并说明…', { kind: 'ghost' })}</div>
</div>
</section>`;

  const answered = `<div style="display: flex; gap: 10px; padding: 10px 12px; border: 1px solid ${T.line}; border-radius: ${T.rCard}px; background: ${T.surface}"><span style="display: flex; margin-top: 2px; color: ${T.text3}">${K.ic('question', 15)}</span><div style="display: flex; flex-direction: column; gap: 2px; min-width: 0"><span style="color: ${T.text2}">429（限流）要不要也重试？</span><span><span style="color: ${T.text3}; font-size: ${T.fs2}px">你的回答　</span>不重试，只重试网络错误和 5xx</span></div></div>`;

  const composer = `<div style="display: flex; flex-direction: column; gap: 8px; padding: 10px 12px; border: 1px solid ${T.line}; border-radius: ${T.rCard + 2}px; background: ${T.field}">
<textarea aria-label="给 Claude 的消息" rows="2" placeholder="Claude 在等你批准上面的命令。也可以直接补充要求…" style="display: block; width: 100%; box-sizing: border-box; padding: 0; border: 0; outline: 0; background: transparent; color: ${T.text}; font-family: inherit; font-size: ${T.fs}px; line-height: 20px; resize: none"></textarea>
<div style="display: flex; flex-wrap: wrap; align-items: center; gap: 6px">${K.iconBtn('clip', '添加附件')}${K.popup('Opus', { small: true, icon: 'spark' })}${K.popup('每次询问', { small: true, icon: 'shield' })}<span style="flex: 1"></span><span style="color: ${T.text3}; font-size: ${T.fs3}px; white-space: nowrap">${K.kbd('enter')} 发送</span>${K.iconBtn('up', '发送', { fill: T.bubble, color: T.text3 })}</div>
</div>`;

  const body = `<div style="flex: 1; display: flex; justify-content: center; padding: 16px 20px 0">
<div style="width: 100%; max-width: 760px; display: flex; flex-direction: column; gap: 14px">
<div style="align-self: flex-end; max-width: 560px; padding: 10px 12px; border-radius: 12px; background: ${T.bubble}">登录接口偶发 502。给登录请求加重试：最多 3 次，指数退避，只对网络错误和 5xx 重试。补上单元测试。</div>
<div style="display: flex; flex-direction: column; gap: 4px"><span style="display: inline-flex; align-items: center; gap: 6px; color: ${T.text3}; font-size: ${T.fs2}px">${K.ic('spark', 13)}Claude Code · Opus</span>${say('我先看一下现在的登录请求是怎么发的。')}</div>
${tools([toolRow('file', '读取', 'src/auth/login.ts', '', true), toolRow('search', '搜索', 'fetchWithTimeout', '6 处')])}
${answered}
${tools([toolRow('file', '编辑', 'src/auth/login.ts', '+38 −6', true), toolRow('file', '新建', 'src/auth/retry.ts', '+52')])}
${say('重试已经加好：最多 3 次，间隔 0.5 秒、1 秒、2 秒，只对网络错误和 5xx 生效。接下来跑一遍认证相关的测试，确认没有破坏现有行为。')}
${approval}
</div>
</div>
<div style="display: flex; justify-content: center; padding: 12px 20px 16px"><div style="width: 100%; max-width: 760px">${composer}</div></div>`;

  const h = head(K, { statusText: '等你批准', statusTone: 'amber' });
  return K.shell({ active: 'board', left: h.left, right: h.right, back: h.back, sub: tabs(K, 'chat'), body });
}

// ---------- 改动与收尾 ----------
const DIFF = [
  ['', '', '@', '@@ -12,9 +12,14 @@ export async function login'],
  [12, 12, ' ', 'export async function login(creds: Credentials) {'],
  [13, '', '-', "  const res = await fetchWithTimeout('/api/login', {"],
  [14, '', '-', "    method: 'POST',"],
  [15, '', '-', '    body: JSON.stringify(creds),'],
  [16, '', '-', '  })'],
  ['', 13, '+', '  const res = await withRetry('],
  ['', 14, '+', "    () => fetchWithTimeout('/api/login', {"],
  ['', 15, '+', "      method: 'POST',"],
  ['', 16, '+', '      body: JSON.stringify(creds),'],
  ['', 17, '+', '    }),'],
  ['', 18, '+', '    { retries: 3, baseDelayMs: 500 },', 'note'],
  ['', 19, '+', '  )'],
  [17, 20, ' ', '  if (!res.ok) throw new LoginError(res.status)'],
  [18, 21, ' ', '  return res.json()'],
  [19, 22, ' ', '}'],
];

export function review(K) {
  const { T, mac } = K;
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const ln = (n) => `<span style="width: 34px; padding-right: 8px; text-align: right; color: ${T.text3}; flex: none">${n}</span>`;
  const note = `<div style="display: flex; align-items: flex-start; gap: 8px; margin: 6px 12px 8px 100px; padding: 8px 10px; border-radius: ${T.rCard - 2}px; border: 1px solid ${T.line}; background: ${T.raised}; font-family: ${T.font}; font-size: ${T.fs2}px; line-height: 18px; white-space: normal"><span style="display: flex; margin-top: 2px; color: ${T.text3}">${K.ic('comment', 14)}</span><span style="flex: 1; min-width: 0">退避基数做成可配置的，默认 500 毫秒。</span>${K.chip('待发回', 'accent')}</div>`;
  const row = ([a, b, sign, code, extra]) => {
    if (sign === '@') return `<div style="padding: 2px 12px; background: ${T.surface}; color: ${T.text3}">${esc(code)}</div>`;
    const bg = sign === '+' ? T.addBg : sign === '-' ? T.delBg : 'transparent';
    const fg = sign === '+' ? T.green : sign === '-' ? T.red : T.text3;
    return `<div style="display: flex; background: ${bg}">${ln(a)}${ln(b)}<span style="width: 16px; text-align: center; color: ${fg}; flex: none">${sign === ' ' ? '' : sign === '-' ? '−' : '+'}</span><span style="white-space: pre; padding-right: 12px">${esc(code)}</span></div>${extra ? note : ''}`;
  };

  const file = (name, stat, on, isNew) => `<a href="#"${on ? ' aria-current="true"' : ''} style="display: flex; align-items: center; gap: 8px; min-height: ${mac ? 28 : 32}px; padding: 0 8px; border-radius: ${T.rCtrl}px; background: ${on ? T.sel : 'transparent'}; color: ${on ? T.text : T.text2}; text-decoration: none; font-size: ${T.fs2}px"><span style="display: flex; color: ${T.text3}">${K.ic('file', 14)}</span><span style="flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap">${name}</span>${isNew ? `<span style="color: ${T.green}">新</span>` : ''}<span style="color: ${on ? T.text2 : T.text3}; white-space: nowrap">${stat}</span></a>`;

  const kv = (k, v) => `<div style="display: flex; align-items: baseline; gap: 10px; min-height: 24px"><span style="width: 44px; flex: none; color: ${T.text3}; font-size: ${T.fs2}px">${k}</span><span style="min-width: 0">${v}</span></div>`;
  const opt = (name, desc, checked, first) => `<label style="display: flex; gap: 10px; padding: 8px 10px; border-top: ${first ? '0' : `1px solid ${T.line}`}; background: ${checked ? T.accentSoft : 'transparent'}; cursor: pointer"><input type="radio" name="finish"${checked ? ' checked' : ''} style="margin: 3px 0 0; accent-color: ${T.accent}"><span style="display: flex; flex-direction: column; min-width: 0"><span style="font-weight: ${checked ? 600 : 400}">${name}</span><span style="color: ${checked ? T.text2 : T.text3}; font-size: ${T.fs2}px; line-height: 17px">${desc}</span></span></label>`;
  const tick = (text, checked) => `<label style="display: flex; align-items: center; gap: 8px; min-height: 24px; cursor: pointer"><input type="checkbox"${checked ? ' checked' : ''} style="margin: 0; accent-color: ${T.accent}"><span style="min-width: 0">${text}</span></label>`;
  const small = (text) => `<h3 style="margin: 0 0 6px; font-size: ${T.fs2}px; font-weight: 600; color: ${T.text2}">${text}</h3>`;

  const body = `<div style="flex: 1; display: flex; flex-wrap: wrap">
<div style="flex: 1 1 200px; box-sizing: border-box; display: flex; flex-direction: column; gap: 2px; padding: 12px 8px; border-right: 1px solid ${T.line}">
<div style="padding: 0 8px 6px; color: ${T.text3}; font-size: ${T.fs2}px">4 个文件　<span style="color: ${T.green}">+142</span> <span style="color: ${T.red}">−6</span></div>
${file('src/auth/login.ts', '+38 −6', true)}${file('src/auth/retry.ts', '+52', false, true)}${file('src/auth/retry.test.ts', '+47', false, true)}${file('src/auth/errors.ts', '+5')}
</div>
<div style="flex: 999 1 420px; min-width: 0; display: flex; flex-direction: column">
<div style="display: flex; flex-wrap: wrap; align-items: center; gap: 8px; min-height: 40px; padding: 4px 12px; border-bottom: 1px solid ${T.line}">${K.mono('src/auth/login.ts')}<span style="font-size: ${T.fs2}px"><span style="color: ${T.green}">+38</span> <span style="color: ${T.red}">−6</span></span><span style="flex: 1"></span>${K.btn('把 1 条批注发回给 Claude', { small: true, icon: 'comment' })}</div>
<div style="overflow-x: auto; padding: 8px 0; font-family: ${T.mono}; font-size: 12px; line-height: 20px">${DIFF.map(row).join('')}</div>
</div>
<aside aria-label="收尾" style="flex: 1 1 290px; box-sizing: border-box; display: flex; flex-direction: column; gap: 14px; padding: 16px; border-left: 1px solid ${T.line}">
<h2 style="margin: 0; font-size: ${T.fs}px; font-weight: 600">收尾</h2>
<div style="display: flex; flex-direction: column; padding: 6px 10px; border-radius: ${T.rCard - 2}px; background: ${T.surface}; border: 1px solid ${T.line}">
${kv('分支', K.mono('task/142-login-retry'))}${kv('基线', `${K.mono('main')}<span style="color: ${T.text3}; font-size: ${T.fs2}px">　没有新提交</span>`)}${kv('提交', '2 次，还没推送')}${kv('测试', `<span style="display: inline-flex; align-items: center; gap: 5px; color: ${T.green}">${K.ic('check', 14)}npm test 通过</span>`)}
</div>
<div style="border: 1px solid ${T.line}; border-radius: ${T.rCard - 2}px; overflow: hidden">
${opt('合并进 main', '主工作区是干净的，可以直接合并', true, true)}${opt('推送并开 PR', '推到 origin，用 gh 开 PR')}${opt('只保留分支', '不合并，删掉 worktree')}${opt('丢弃', '删掉 worktree 和分支，改动不保留')}
</div>
<div>${small('合并方式')}${K.popup('Squash 合并', { block: true })}</div>
<div>${small('合并后清理')}${tick('删除 worktree', true)}${tick(`删除分支 ${K.mono('task/142-login-retry')}`, true)}${tick('删除远端分支', false)}</div>
${K.btn('合并并清理', { kind: 'primary', icon: 'merge' })}
</aside>
</div>`;

  const h = head(K, { statusText: '待审阅', statusTone: 'accent' });
  return K.shell({ active: 'board', left: h.left, right: h.right, back: h.back, sub: tabs(K, 'diff'), body });
}
