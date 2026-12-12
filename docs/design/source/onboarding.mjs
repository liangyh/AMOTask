// 首次启动、创建组织、加入组织。
import { boardParts, dialog, order } from './board.mjs';

// ---------- 首次启动：只做检测，检测到就能直接用 ----------
export function welcome(K) {
  const { T, mac } = K;
  const ok = `<span style="display: flex; color: ${T.green}">${K.ic('check', 16)}</span>`;
  const miss = `<span style="display: flex; color: ${T.text3}">${K.ring(T.text3)}</span>`;
  const check = (mark, name, detail, action = '', first) => `<div style="display: flex; flex-wrap: wrap; align-items: center; gap: 4px 10px; min-height: ${mac ? 36 : 40}px; padding: 4px 12px; border-top: ${first ? '0' : `1px solid ${T.line}`}"><span style="display: flex; width: 16px; justify-content: center">${mark}</span><span style="font-weight: 600">${name}</span><span style="flex: 1 1 200px; min-width: 0; color: ${T.text3}; font-size: ${T.fs2}px">${detail}</span>${action}</div>`;
  const repo = (name, path, branch, checked, first) => `<label style="display: flex; align-items: center; gap: 10px; min-height: ${mac ? 36 : 40}px; padding: 0 12px; border-top: ${first ? '0' : `1px solid ${T.line}`}; background: ${checked ? T.accentSoft : 'transparent'}; cursor: pointer"><input type="radio" name="repo"${checked ? ' checked' : ''} style="margin: 0; accent-color: ${T.accent}"><span style="display: flex; color: ${T.text3}">${K.ic('folder')}</span><span style="font-weight: ${checked ? 600 : 400}">${name}</span><span style="flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: ${checked ? T.text2 : T.text3}; font-family: ${T.mono}; font-size: 12px">${path}</span><span style="display: inline-flex; align-items: center; gap: 4px; color: ${checked ? T.text2 : T.text3}; font-size: ${T.fs2}px">${K.ic('branch', 13)}${branch}</span></label>`;
  const box = (inner) => `<div style="border: 1px solid ${T.line}; border-radius: ${T.rCard}px; background: ${T.surface}; overflow: hidden">${inner}</div>`;
  const h2 = (text, hint) => `<div style="display: flex; align-items: baseline; justify-content: space-between; gap: 12px; margin-bottom: 8px"><h2 style="margin: 0; font-size: ${T.fs}px; font-weight: 600">${text}</h2>${hint ? `<span style="color: ${T.text3}; font-size: ${T.fs2}px">${hint}</span>` : ''}</div>`;
  const home = mac ? '~/code' : 'D:\\code';
  const sep = mac ? '/' : '\\';

  const body = `<div style="flex: 1; display: flex; justify-content: center; align-items: center; padding: 24px 24px ${mac ? 76 : 44}px">
<div style="width: 100%; max-width: 620px; display: flex; flex-direction: column; gap: 24px">
<div style="display: flex; flex-direction: column; gap: 6px"><h1 style="margin: 0; font-size: 24px; line-height: 32px; font-weight: 600">可以开始了</h1><p style="margin: 0; color: ${T.text2}">这台电脑上需要的东西都找到了。不用注册，也不用连服务器。</p></div>
<div>${h2('这台电脑上有')}${box(`${check(ok, 'Git', '2.47', '', true)}${check(ok, 'Claude Code', '已登录，用你现有的订阅')}${check(miss, 'Codex', '没找到。不影响使用，想用时再装', K.btn('怎么安装', { small: true, kind: 'ghost' }))}`)}</div>
<div>${h2('先在哪个项目里干活', '来自 Claude Code 最近打开过的仓库')}${box(`${repo('web-app', `${home}${sep}web-app`, 'main', true, true)}${repo('api-server', `${home}${sep}api-server`, 'main')}${repo('docs', `${home}${sep}docs`, 'main')}`)}<div style="margin-top: 8px">${K.btn('选别的文件夹…', { small: true, kind: 'ghost', icon: 'folder' })}</div></div>
<div style="display: flex; flex-wrap: wrap; align-items: center; gap: 12px">${K.btn('开始使用', { kind: 'primary', key: 'enter', href: K.link('board') })}<span style="flex: 1 1 240px; min-width: 0; color: ${T.text3}; font-size: ${T.fs2}px">想和同事一起用？进去以后随时可以创建或加入组织。</span></div>
</div>
</div>`;
  return K.bare(body);
}

// ---------- 创建组织：这台电脑成为主机，给出邀请码 ----------
export function orgNew(K) {
  const { T } = K;
  const body = `<p style="margin: 0; color: ${T.text2}">把邀请码发给同事。同一个局域网里的设备会自动发现这个组织，输入邀请码就能加入。</p>
<div style="display: flex; flex-wrap: wrap; align-items: center; gap: 12px; padding: 14px 16px; border-radius: ${T.rCard}px; border: 1px solid ${T.line}; background: ${T.field}"><div style="flex: 1 1 200px; min-width: 0; display: flex; flex-direction: column; gap: 2px"><span style="color: ${T.text3}; font-size: ${T.fs2}px">邀请码</span><span style="font-family: ${T.mono}; font-size: 26px; line-height: 34px; font-weight: 600; letter-spacing: 0.08em">KQ7M-2XTP</span></div>${K.btn('复制', { icon: 'file' })}</div>
<span style="margin-top: -8px; color: ${T.text3}; font-size: ${T.fs2}px">24 小时内有效，最多用 5 次。可以在「设备与成员 › 邀请」里重新生成。</span>
<div style="display: flex; gap: 10px; padding: 10px 12px; border-radius: ${T.rCard - 2}px; border: 1px solid ${T.line}; background: ${K.mac ? T.window : T.surface}; color: ${T.text2}; font-size: ${T.fs2}px; line-height: 18px"><span style="display: flex; margin-top: 2px; color: ${T.text3}">${K.ic(K.local.icon, 14)}</span><span>这台电脑是组织的主机。它开着的时候，其他设备才能同步和接收任务；它关机时，每个人自己电脑上的任务照常。以后可以在设置里把主机挪到服务器上。</span></div>`;
  const footer = `<span style="flex: 1 1 200px; min-width: 0; display: inline-flex; align-items: center; gap: 6px; color: ${T.text3}; font-size: ${T.fs2}px">${K.dot(T.greenDot)}已加入 1 台设备：${K.local.name}（本机）</span>${K.btn('完成', { kind: 'primary', href: K.link('devices') })}`;
  return K.shell({ ...boardParts(K, { personal: 'created' }), overlay: dialog(K, { id: 'on-title', title: '「星图工作室」已创建', body, footer, width: 520 }) });
}

// ---------- 加入组织：局域网自动发现，输入邀请码和名字 ----------
export function orgJoin(K) {
  const { T, mac } = K;
  const found = `<label style="display: flex; align-items: center; gap: 10px; min-height: ${mac ? 44 : 48}px; padding: 0 12px; border: 1px solid ${T.accentText}; border-radius: ${T.rCtrl + 2}px; background: ${T.accentSoft}; cursor: pointer"><input type="radio" name="org" checked style="margin: 0; accent-color: ${T.accent}"><span aria-hidden="true" style="display: inline-flex; align-items: center; justify-content: center; width: 22px; height: 22px; border-radius: 6px; background: ${T.accent}; color: ${T.onAccent}; font-size: 12px; font-weight: 700; flex: none">星</span><span style="flex: 1; min-width: 0; display: flex; flex-direction: column"><span style="font-weight: 600">星图工作室</span><span style="color: ${T.text2}; font-size: ${T.fs2}px">主机是周衡的 MacBook · 3 名成员</span></span></label>`;
  const head = (text) => `<span style="font-size: ${T.fs2}px; font-weight: 600; color: ${T.text2}">${text}</span>`;
  const body = `<div style="display: flex; flex-direction: column; gap: 6px">${head('在这个网络里找到 1 个组织')}${found}</div>
<div style="display: flex; flex-wrap: wrap; gap: 12px">${K.input('邀请码', 'KQ7M-2XTP', { grow: true, mono: true, focus: true })}${K.input('你的名字', '陈屿', { grow: true })}</div>
<a href="#" style="align-self: flex-start; color: ${T.accentText}; font-size: ${T.fs2}px; text-decoration: none">不在同一个网络？手动填主机地址</a>`;
  const footer = `<span style="flex: 1 1 200px; min-width: 0; color: ${T.text3}; font-size: ${T.fs2}px">加入后，这台电脑会登记为「${K.local.name}」，默认只有你能给它派任务。</span>${order(K, K.btn('加入', { kind: 'primary', key: 'enter', href: K.link('board') }), K.btn('取消', { key: 'esc' }))}`;
  const create = `<a href="${K.link('orgnew')}" style="color: ${T.accentText}; font-size: ${T.fs2}px; text-decoration: none; white-space: nowrap">改为创建新组织</a>`;
  return K.shell({ ...boardParts(K, { personal: true }), overlay: dialog(K, { id: 'oj-title', title: '加入组织', body, footer, width: 520, head: create }) });
}
