import { contextBridge, ipcRenderer } from 'electron';

// 界面能从桌面壳拿到的只有这几样：平台、Host 的地址加令牌、选文件夹的对话框、让窗口的外观跟着界面的设置走、
// 托盘菜单里点了「新任务」的通知、打开设置窗口和数据目录、桌面壳自己的两个设置。业务上的事都走 Host。
// 其余一切都通过 Host 的命令、查询、事件。
contextBridge.exposeInMainWorld('amotask', {
  platform: process.platform,
  host: () => ipcRenderer.invoke('amotask:host'),
  // 选项目文件夹要用系统的对话框，这是界面唯一需要桌面壳帮忙的操作
  pickFolder: () => ipcRenderer.invoke('amotask:pickFolder'),
  // 外观设成浅色或深色时，窗口按钮、系统对话框这些系统画的部分也要跟着变
  setTheme: (source: 'system' | 'light' | 'dark') => ipcRenderer.invoke('amotask:setTheme', source),
  // mac 的设置是单独的窗口
  openSettings: () => ipcRenderer.invoke('amotask:openSettings'),
  // 在访达或资源管理器里打开数据目录
  revealDataDir: () => ipcRenderer.invoke('amotask:revealDataDir'),
  // 正在跑的 Host 是不是旧版本；换成这个应用自带的版本
  hostStatus: () => ipcRenderer.invoke('amotask:hostStatus'),
  restartHost: () => ipcRenderer.invoke('amotask:restartHost'),
  // 有没有新版本（正式版才查）；打开下载页；查到新版本时通知
  updateStatus: () => ipcRenderer.invoke('amotask:updateStatus'),
  openUpdate: () => ipcRenderer.invoke('amotask:openUpdate'),
  onUpdate: (cb: (u: { version: string; current: string; url: string }) => void) => {
    ipcRenderer.on('amotask:update', (_e, u: { version: string; current: string; url: string }) => cb(u));
  },
  // 桌面壳自己的设置：开机启动、关掉窗口后留不留在托盘、发不发通知、查不查新版本
  getShellPrefs: () => ipcRenderer.invoke('amotask:getShellPrefs'),
  setShellPref: (key: string, value: boolean) => ipcRenderer.invoke('amotask:setShellPref', key, value),
  // 点了系统通知：打开那个任务
  onOpenTask: (cb: (taskId: string) => void) => {
    ipcRenderer.on('amotask:openTask', (_e, taskId: string) => cb(taskId));
  },
  // 托盘面板
  showMain: () => ipcRenderer.invoke('amotask:showMain'),
  openTaskFromTray: (taskId: string) => ipcRenderer.invoke('amotask:openTaskFromTray', taskId),
  newTaskFromTray: () => ipcRenderer.invoke('amotask:newTaskFromTray'),
  trayResize: (height: number) => ipcRenderer.invoke('amotask:trayResize', height),
  hideTray: () => ipcRenderer.invoke('amotask:hideTray'),
  // 托盘菜单里点了「新任务」
  onNewTask: (cb: () => void) => {
    ipcRenderer.on('amotask:newTask', () => cb());
  },
});
