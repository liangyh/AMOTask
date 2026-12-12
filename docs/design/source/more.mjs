// 「需要你」和「设备与成员」。

export function inbox(K) {
  const { T } = K;
  const meta = (icon, device, agent, when) => `<span style="display: inline-flex; align-items: center; gap: 5px; color: ${T.text3}; font-size: ${T.fs2}px; white-space: nowrap">${icon ? K.ic(icon, 13) : ''}${[device, agent, when].filter(Boolean).join(' · ')}</span>`;
  const item = ({ chip, tone, title, href, m, content, actions, urgent }) => `<article style="border: 1px solid ${urgent ? T.amberLine : T.line}; border-radius: ${T.rCard}px; background: ${T.surface}">
<div style="display: flex; flex-wrap: wrap; align-items: center; gap: 6px 10px; padding: 10px 12px">${K.chip(chip, tone)}<a href="${href}" style="flex: 1 1 240px; min-width: 0; color: ${T.text}; font-weight: 600; text-decoration: none">${title}</a>${m}</div>
<div style="display: flex; flex-direction: column; gap: 10px; padding: 0 12px 12px">${content}<div style="display: flex; flex-wrap: wrap; align-items: center; gap: 8px">${actions}</div></div>
</article>`;
  const pre = (code) => `<pre style="margin: 0; padding: 9px 12px; border-radius: ${T.rCtrl}px; background: ${T.field}; border: 1px solid ${T.line}; font-family: ${T.mono}; font-size: 12.5px; line-height: 18px; white-space: pre-wrap">${code}</pre>`;
  const open = (label, screen) => `<a href="${K.link(screen)}" style="display: inline-flex; align-items: center; gap: 4px; margin-left: auto; color: ${T.accentText}; font-size: ${T.fs2}px; text-decoration: none; white-space: nowrap">${label}${K.ic('right', 13)}</a>`;

  const items = [
    item({ chip: '待批准', tone: 'amber', urgent: true, title: '登录失败时增加重试与退避', href: K.link('task'), m: meta(K.local.icon, K.local.name, 'Claude Code', '2 分钟前'),
      content: pre('npm test -- auth'),
      actions: `${K.btn('批准', { kind: 'primary', key: 'enter' })}${K.btn('本次会话总是允许 npm test')}${K.btn('拒绝并说明…', { kind: 'ghost' })}${open('打开任务', 'task')}` }),
    item({ chip: '待回答', tone: 'amber', urgent: true, title: '修复图片上传在 Windows 上的路径问题', href: K.link('task'), m: meta('monitor', '工位 PC', 'Claude Code', '8 分钟前'),
      content: `<p style="margin: 0; text-wrap: pretty">上传目录要不要统一存成正斜杠？现在 Windows 上存的是反斜杠，换到 macOS 上读不出来。</p>`,
      actions: `${K.btn('统一存正斜杠（推荐）')}${K.btn('保持原样，读的时候转换')}${K.btn('写下你的答案…', { kind: 'ghost' })}${open('打开任务', 'task')}` }),
    item({ chip: '接单请求', tone: 'accent', title: '周衡想在「工位 PC」上运行一个任务', href: '#', m: meta('', '', '', '5 分钟前'),
      content: `<div style="display: flex; flex-direction: column; gap: 4px"><span>升级 ESLint 到 9 并修掉新报的告警</span><span style="display: inline-flex; flex-wrap: wrap; align-items: center; gap: 4px 12px; color: ${T.text3}; font-size: ${T.fs2}px"><span style="display: inline-flex; align-items: center; gap: 5px">${K.ic('folder', 13)}api-server</span><span>Codex</span><span style="display: inline-flex; align-items: center; gap: 5px">${K.ic('shield', 13)}每次询问</span><span>会用这台设备上你的 Codex 登录</span></span></div>`,
      actions: `${K.btn('接受', { kind: 'primary' })}${K.btn('拒绝')}` }),
    item({ chip: '待审阅', tone: 'neutral', title: '为 API 客户端补充单元测试', href: K.link('review'), m: meta('server', '构建服务器', 'Claude Code', '25 分钟前'),
      content: `<span style="font-size: ${T.fs2}px"><span style="color: ${T.green}">+182</span> <span style="color: ${T.red}">−12</span><span style="color: ${T.text3}">　6 个文件 · 测试通过 · 分支已推送</span></span>`,
      actions: `${K.btn('查看改动', { href: K.link('review') })}` }),
  ];

  const left = `<h1 style="margin: 0; font-size: 15px; font-weight: 600; white-space: nowrap">需要你</h1><span style="color: ${T.text3}; font-size: ${T.fs2}px; white-space: nowrap">4 件事，最久的等了 25 分钟</span>`;
  const body = `<div style="flex: 1; display: flex; justify-content: center; padding: 16px 20px 24px"><div style="width: 100%; max-width: 820px; display: flex; flex-direction: column; gap: 12px">${items.join('\n')}</div></div>`;
  return K.shell({ active: 'inbox', left, body });
}

export const devicesCss = `.t{border-collapse:separate;border-spacing:0;overflow:clip}
.t tbody tr:last-child td,.t tbody tr:last-child th{border-bottom:0}
`;

export function devices(K) {
  const { T, mac } = K;
  const pad = mac ? 16 : 20;
  const tab = (label, count, on) => `<a href="#"${on ? ' aria-current="page"' : ''} style="display: inline-flex; align-items: center; gap: 6px; height: ${mac ? 36 : 40}px; box-sizing: border-box; border-bottom: 2px solid ${on ? T.accentText : 'transparent'}; color: ${on ? T.text : T.text2}; font-weight: ${on ? 600 : 400}; text-decoration: none; white-space: nowrap">${label}<span style="display: inline-flex; align-items: center; height: 16px; padding: 0 5px; border-radius: 8px; background: ${T.bubble}; color: ${T.text2}; font-size: 11px; font-weight: 500; line-height: 1">${count}</span></a>`;
  const sub = `<div style="display: flex; flex-wrap: wrap; align-items: center; gap: 0 20px; padding: 0 ${pad}px; border-bottom: 1px solid ${T.line}">${tab('设备', 4, true)}${tab('成员', 3)}${tab('邀请', 1)}</div>`;

  const cellBase = (sel) => `padding: 9px 10px; border-bottom: 1px solid ${T.line}; text-align: left; vertical-align: middle; font-weight: 400; background: ${sel ? T.accentSoft : 'transparent'}`;
  const th = (text, width) => `<th scope="col" style="width: ${width}%; padding: 8px 10px; border-bottom: 1px solid ${T.line}; text-align: left; color: ${T.text3}; font-size: ${T.fs2}px; font-weight: 600">${text}</th>`;
  const two = (a, b, color, mark, sel) => `<div style="display: flex; flex-direction: column"><span style="display: inline-flex; align-items: center; gap: 6px; color: ${color}">${mark}${a}</span><span style="color: ${sel ? T.text2 : T.text3}; font-size: ${T.fs2}px">${b}</span></div>`;
  const on = (b, sel) => two('在线', b, T.green, K.dot(T.greenDot), sel);
  const off = (b) => two('离线', b, T.text3, K.ring(T.text3));
  const lines = (...xs) => `<div style="display: flex; flex-direction: column">${xs.map((x) => `<span>${x}</span>`).join('')}</div>`;
  const row = (icon, name, os, owner, state, agents, projects, who, sel) => `<tr>
<th scope="row" style="${cellBase(sel)}"><div style="display: flex; align-items: center; gap: 10px"><span style="display: flex; color: ${T.text3}">${K.ic(icon)}</span><div style="display: flex; flex-direction: column; min-width: 0"><span style="font-weight: 600">${name}</span><span style="color: ${sel ? T.text2 : T.text3}; font-size: ${T.fs2}px">${os}</span></div></div></th>
<td style="${cellBase(sel)}">${owner}</td>
<td style="${cellBase(sel)}">${state}</td>
<td style="${cellBase(sel)}">${agents}</td>
<td style="${cellBase(sel)}">${projects}</td>
<td style="${cellBase(sel)}">${who}</td>
</tr>`;

  const table = `<table class="t" style="width: 100%; border: 1px solid ${T.line}; border-radius: ${T.rCard}px; font-size: ${T.fs}px">
<thead><tr>${th('设备', 27)}${th('主人', 10)}${th('状态', 16)}${th('Agent', 17)}${th('可派项目', 16)}${th('谁可以派', 14)}</tr></thead>
<tbody>
${row('laptop', 'MacBook Pro', mac ? '本机 · macOS' : 'macOS', '陈屿', on('1 个任务'), lines('Claude Code', 'Codex'), '全部', '只有我')}
${row('monitor', '工位 PC', mac ? 'Windows 11' : '本机 · Windows 11', '陈屿', on('2 个任务', true), lines('Claude Code', 'Codex'), lines('web-app', 'api-server'), '指定成员', true)}
${row('server', '构建服务器', 'Mac mini · 共享', '组织', off('2 小时前'), 'Claude Code', '全部', '全组织')}
${row('laptop', '林夏的 MacBook', 'macOS', '林夏', on('空闲'), 'Claude Code', 'docs', '只有主人')}
</tbody>
</table>`;

  const small = (text) => `<h3 style="margin: 0 0 6px; font-size: ${T.fs2}px; font-weight: 600; color: ${T.text2}">${text}</h3>`;
  const radio = (text, checked) => `<label style="display: flex; align-items: center; gap: 8px; min-height: 26px; cursor: pointer"><input type="radio" name="who"${checked ? ' checked' : ''} style="margin: 0; accent-color: ${T.accent}"><span>${text}</span></label>`;
  const tick = (text, checked) => `<label style="display: flex; align-items: center; gap: 8px; min-height: 26px; cursor: pointer"><input type="checkbox"${checked ? ' checked' : ''} style="margin: 0; accent-color: ${T.accent}"><span>${text}</span></label>`;
  const person = (name) => `<span style="display: inline-flex; align-items: center; gap: 4px; height: 22px; padding: 0 4px 0 8px; border-radius: 11px; background: ${T.raised}; border: 1px solid ${T.line}; font-size: ${T.fs2}px">${name}<button type="button" aria-label="移除${name}" style="display: inline-flex; align-items: center; justify-content: center; width: 16px; height: 16px; padding: 0; border: 0; border-radius: 50%; background: transparent; color: ${T.text3}; cursor: pointer">${K.ic('x', 11)}</button></span>`;

  const policy = `<aside aria-label="派发策略" style="flex: 1 1 300px; box-sizing: border-box; display: flex; flex-direction: column; gap: 14px; padding: 16px; border-left: 1px solid ${T.line}">
<div><h2 style="margin: 0; font-size: ${T.fs}px; font-weight: 600">工位 PC 的派发策略</h2><span style="color: ${T.text3}; font-size: ${T.fs2}px">只有设备主人能改</span></div>
<div>${small('谁可以给这台设备派任务')}${radio('只有我', false)}${radio('指定成员', true)}<div style="display: flex; flex-wrap: wrap; align-items: center; gap: 6px; padding: 2px 0 4px 21px">${person('周衡')}${K.btn('添加', { small: true, icon: 'plus', kind: 'ghost' })}</div>${radio('全组织', false)}</div>
<div>${small('可以派哪些项目')}${tick('web-app', true)}${tick('api-server', true)}${tick('docs', false)}</div>
<div>${small('别人派来的任务最高用什么权限')}${K.popup('每次询问', { block: true, icon: 'shield' })}</div>
<div>${small('收到任务时')}${K.popup('需要我点接受', { block: true })}</div>
<div>${small('同时运行')}${K.popup('最多 2 个任务', { block: true })}</div>
<div style="display: flex; gap: 8px; padding: 10px; border-radius: ${T.rCard - 2}px; background: ${T.surface}; border: 1px solid ${T.line}; color: ${T.text2}; font-size: ${T.fs2}px; line-height: 18px"><span style="display: flex; margin-top: 2px; color: ${T.text3}">${K.ic('shield', 14)}</span><span>别人派来的任务会用这台设备上你的 Claude Code 和 Codex 登录。</span></div>
</aside>`;

  const left = `<h1 style="margin: 0; font-size: 15px; font-weight: 600; white-space: nowrap">设备与成员</h1>`;
  const right = K.btn('邀请成员', { kind: 'primary', icon: 'plus' });
  const body = `<div style="flex: 1; display: flex; flex-wrap: wrap">
<div style="flex: 999 1 560px; min-width: 0; box-sizing: border-box; padding: 16px ${pad}px; overflow-x: auto">${table}</div>
${policy}
</div>`;
  return K.shell({ active: 'devices', left, right, sub, body });
}
