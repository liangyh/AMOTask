// 只属于这台设备上这个界面的偏好，记在本机，不经过 Host：上次选的项目和 agent、外观。

export const remember = {
  get: (k: string) => localStorage.getItem(`amotask.${k}`) ?? '',
  set: (k: string, v: string) => localStorage.setItem(`amotask.${k}`, v),
};

export type Appearance = 'system' | 'light' | 'dark';
const systemLight = window.matchMedia('(prefers-color-scheme: light)');

export const getAppearance = (): Appearance => {
  const v = remember.get('appearance');
  return v === 'light' || v === 'dark' ? v : 'system';
};

// 把外观落到页面上：根节点的 data-theme 决定用哪套颜色（见 index.css）。
// 在桌面壳里顺带告诉它，窗口按钮和系统对话框这些系统画的部分才会跟着变。
export function applyAppearance(a: Appearance = getAppearance()): void {
  const light = a === 'light' || (a === 'system' && systemLight.matches);
  document.documentElement.dataset.theme = light ? 'light' : 'dark';
  void window.amotask?.setTheme?.(a);
}

export function setAppearance(a: Appearance): void {
  remember.set('appearance', a);
  applyAppearance(a);
}

// 选的是跟随系统时，系统一切换，界面立刻跟着变
systemLight.addEventListener('change', () => applyAppearance());

// 设置是另一个窗口时（mac），那边改了外观，这边也跟着变：同一个来源的 localStorage 一改，别的窗口会收到 storage 事件
window.addEventListener('storage', (e) => {
  if (e.key === 'amotask.appearance') applyAppearance();
});
