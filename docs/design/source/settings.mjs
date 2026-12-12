// 设置页。macOS 是独立的设置窗口，Windows 是主窗口里的一页。
// 两边都有「外观」：跟随系统（默认）、浅色、深色。

// 小缩略图：一个迷你窗口，kind 是 light / dark / auto（左浅右深）
function thumb(K, kind, selected) {
  const { T } = K;
  const pal = { light: ['#FFFFFF', '#E9EBEF', '#D5D8DE'], dark: ['#1C1D20', '#2B2D31', '#42454C'] };
  const mini = ([bg, side, bar]) => `<span style="flex: 1; display: flex; background: ${bg}"><span style="width: 30%; background: ${side}"></span><span style="flex: 1; display: flex; flex-direction: column; gap: 4px; padding: 7px 6px"><span style="width: 70%; height: 5px; border-radius: 3px; background: ${bar}"></span><span style="flex: 1; border-radius: 3px; background: ${side}"></span></span></span>`;
  const inner = kind === 'auto' ? `${mini(pal.light)}${mini(pal.dark)}` : mini(pal[kind]);
  return `<span aria-hidden="true" style="display: flex; width: 108px; height: 68px; box-sizing: border-box; border-radius: 9px; border: 2px solid ${selected ? T.accentText : T.line}; overflow: hidden">${inner}</span>`;
}

function macWindow(K) {
  const { T } = K;
  const lights = ['#FF5F57', '#FEBC2E', '#28C840'].map((c) => `<span style="width: 12px; height: 12px; border-radius: 50%; background: ${c}"></span>`).join('');
  const tab = (icon, label, on) => `<button type="button" aria-pressed="${on}" style="display: flex; flex-direction: column; align-items: center; gap: 3px; min-width: 64px; padding: 6px 8px 5px; border: 0; border-radius: 6px; background: ${on ? T.sel : 'transparent'}; color: ${on ? T.accentText : T.text2}; font-family: inherit; font-size: 11px; cursor: pointer">${K.ic(icon, 20)}<span>${label}</span></button>`;
  const row = (label, control, top) => `<div style="display: flex; gap: 14px; align-items: ${top ? 'flex-start' : 'center'}"><span style="flex: 0 0 150px; text-align: right; color: ${T.text2}${top ? '; padding-top: 2px' : ''}">${label}</span><div style="flex: 1; min-width: 0">${control}</div></div>`;
  const pick = (kind, label, checked) => `<label style="display: flex; flex-direction: column; align-items: center; gap: 6px; cursor: pointer">${thumb(K, kind, checked)}<span style="display: inline-flex; align-items: center; gap: 6px"><input type="radio" name="appearance"${checked ? ' checked' : ''} style="margin: 0; accent-color: ${T.accent}">${label}</span></label>`;
  const tick = (text, checked) => `<label style="display: inline-flex; align-items: center; gap: 8px; cursor: pointer"><input type="checkbox"${checked ? ' checked' : ''} style="margin: 0; accent-color: ${T.accent}"><span>${text}</span></label>`;

  return `<div style="width: 760px; height: 480px; box-sizing: border-box; display: flex; flex-direction: column; background: ${T.window}; color: ${T.text}; font-family: ${T.font}; font-size: ${T.fs}px; line-height: 20px; color-scheme: ${T.scheme}">
<div style="flex: none; padding-bottom: 8px; background: ${T.chrome}; border-bottom: 1px solid ${T.line}">
<div style="position: relative; display: flex; align-items: center; justify-content: center; height: 38px"><div aria-hidden="true" style="position: absolute; left: 13px; top: 13px; display: flex; gap: 8px">${lights}</div><h1 style="margin: 0; font-size: 13px; font-weight: 600">通用</h1></div>
<div style="display: flex; justify-content: center; gap: 4px">${tab('gear', '通用', true)}${tab('spark', 'Agent', false)}${tab('branch', '工作区', false)}${tab('bell', '通知', false)}${tab('users', '账号', false)}</div>
</div>
<div style="flex: 1; display: flex; flex-direction: column; gap: 18px; padding: 26px 56px 0 24px">
${row('外观', `<div style="display: flex; flex-direction: column; gap: 8px"><div style="display: flex; gap: 16px">${pick('auto', '跟随系统', true)}${pick('light', '浅色', false)}${pick('dark', '深色', false)}</div><span style="color: ${T.text3}; font-size: ${T.fs2}px">跟随系统时，macOS 切换浅色或深色，AMOTask 立即跟着变。</span></div>`, true)}
<div style="height: 1px; margin-left: 164px; background: ${T.line}"></div>
${row('语言', K.popup('简体中文'))}
${row('启动', tick('登录时打开 AMOTask', false))}
${row('关闭窗口后', tick('在菜单栏保留图标，Host 继续运行', true))}
${row('数据目录', `<div style="display: flex; flex-wrap: wrap; align-items: center; gap: 10px">${K.mono('~/.amotask', T.text2)}${K.btn('更改…', { small: true })}</div>`)}
</div>
</div>`;
}

function winPage(K) {
  const { T } = K;
  const group = (text) => `<h2 style="margin: 12px 0 0; font-size: ${T.fs}px; font-weight: 600">${text}</h2>`;
  const card = (icon, title, desc, control, extra = '') => `<div style="border: 1px solid ${T.line}; border-radius: ${T.rCtrl}px; background: ${T.surface}"><div style="display: flex; flex-wrap: wrap; align-items: center; gap: 8px 16px; min-height: 64px; box-sizing: border-box; padding: 10px 16px"><span style="display: flex; color: ${T.text2}">${K.ic(icon, 18)}</span><div style="flex: 1 1 260px; min-width: 0; display: flex; flex-direction: column"><span>${title}</span><span style="color: ${T.text3}; font-size: ${T.fs2}px">${desc}</span></div>${control}</div>${extra}</div>`;
  const radio = (text, checked) => `<label style="display: flex; align-items: center; gap: 10px; min-height: 36px; padding: 0 16px 0 50px; border-top: 1px solid ${T.line}; cursor: pointer"><input type="radio" name="theme"${checked ? ' checked' : ''} style="margin: 0; accent-color: ${T.accent}"><span>${text}</span></label>`;
  const toggle = (on) => `<span style="display: inline-flex; align-items: center; gap: 10px"><span>${on ? '开' : '关'}</span><button type="button" role="switch" aria-checked="${on}" aria-label="开机时启动" style="position: relative; width: 40px; height: 20px; padding: 0; border-radius: 10px; border: 1px solid ${on ? T.accent : T.text3}; background: ${on ? T.accent : 'transparent'}; cursor: pointer"><span style="position: absolute; top: 3px; ${on ? 'right' : 'left'}: 3px; width: 12px; height: 12px; border-radius: 50%; background: ${on ? T.onAccent : T.text2}"></span></button></span>`;

  const left = `<h1 style="margin: 0; font-size: 15px; font-weight: 600; white-space: nowrap">设置</h1>`;
  const body = `<div style="flex: 1; padding: 8px 20px 24px"><div style="max-width: 820px; display: flex; flex-direction: column; gap: 6px">
${group('外观')}
${card('monitor', '应用主题', '跟随系统时，Windows 切换浅色或深色模式，AMOTask 立即跟着变', `<span style="color: ${T.text2}">跟随系统</span>`, `${radio('跟随系统', true)}${radio('浅色', false)}${radio('深色', false)}`)}
${group('常规')}
${card('comment', '语言', '界面显示的语言', K.popup('简体中文'))}
${card('up', '开机时启动', '登录 Windows 后自动打开 AMOTask', toggle(false))}
${card('x', '关闭窗口时', 'Host 会继续运行，任务不会中断', K.popup('保留在托盘'))}
${group('数据')}
${card('folder', '数据目录', K.mono('%LOCALAPPDATA%\\AMOTask'), K.btn('更改…'))}
</div></div>`;
  return K.shell({ active: 'settings', left, body });
}

export const settings = (K) => (K.mac ? macWindow(K) : winPage(K));
export const settingsSize = (mac) => (mac ? { w: 760, h: 480, fill: false } : {});
