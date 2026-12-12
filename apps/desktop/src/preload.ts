import { contextBridge, ipcRenderer } from 'electron';

// 界面能从桌面壳拿到的只有两样：平台，和 Host 的地址加令牌。
// 其余一切都通过 Host 的命令、查询、事件。
contextBridge.exposeInMainWorld('amotask', {
  platform: process.platform,
  host: () => ipcRenderer.invoke('amotask:host'),
});
