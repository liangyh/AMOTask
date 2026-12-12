import { contextBridge, ipcRenderer } from 'electron';

// 界面能从桌面壳拿到的只有五样：平台、Host 的地址加令牌、选文件夹的对话框、让窗口的外观跟着界面的设置走、托盘菜单里点了「新任务」的通知。
// 其余一切都通过 Host 的命令、查询、事件。
contextBridge.exposeInMainWorld('amotask', {
  platform: process.platform,
  host: () => ipcRenderer.invoke('amotask:host'),
  // 选项目文件夹要用系统的对话框，这是界面唯一需要桌面壳帮忙的操作
  pickFolder: () => ipcRenderer.invoke('amotask:pickFolder'),
  // 外观设成浅色或深色时，窗口按钮、系统对话框这些系统画的部分也要跟着变
  setTheme: (source: 'system' | 'light' | 'dark') => ipcRenderer.invoke('amotask:setTheme', source),
  // 托盘菜单里点了「新任务」
  onNewTask: (cb: () => void) => {
    ipcRenderer.on('amotask:newTask', () => cb());
  },
});
