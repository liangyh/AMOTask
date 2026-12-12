import { contextBridge, ipcRenderer } from 'electron';

// 界面能从桌面壳拿到的只有三样：平台、Host 的地址加令牌、选文件夹的对话框。
// 其余一切都通过 Host 的命令、查询、事件。
contextBridge.exposeInMainWorld('amotask', {
  platform: process.platform,
  host: () => ipcRenderer.invoke('amotask:host'),
  // 选项目文件夹要用系统的对话框，这是界面唯一需要桌面壳帮忙的操作
  pickFolder: () => ipcRenderer.invoke('amotask:pickFolder'),
});
