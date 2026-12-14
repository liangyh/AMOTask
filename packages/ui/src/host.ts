import { HostClient, type HostAddress } from '@amotask/protocol';

// 界面怎么找到 Host：在桌面壳里问 preload；在浏览器里（开发、预览）从地址的 # 后面取令牌。
// 界面只通过这个客户端和 Host 打交道：发命令、查询、订阅事件。

// 只有桌面壳才有的设置：开机启动、关掉窗口后留在托盘
export interface ShellPrefs { openAtLogin: boolean; canOpenAtLogin: boolean; keepInTray: boolean; notify: boolean; checkUpdates: boolean; canCheckUpdates: boolean }
export interface UpdateInfo { version: string; current: string; url: string }

declare global {
  interface Window {
    amotask?: {
      platform: string;
      host(): Promise<HostAddress>;
      pickFolder?(): Promise<string | null>;
      setTheme?(source: 'system' | 'light' | 'dark'): Promise<void>;
      onNewTask?(cb: () => void): void;
      onOpenTask?(cb: (taskId: string) => void): void;
      // 托盘面板用：打开主窗口、在主窗口里打开任务或新建任务、按内容调高度、收起面板
      showMain?(): Promise<void>;
      openTaskFromTray?(taskId: string): Promise<void>;
      newTaskFromTray?(): Promise<void>;
      trayResize?(height: number): Promise<void>;
      hideTray?(): Promise<void>;
      openSettings?(): Promise<void>; // mac：设置是单独的窗口
      revealDataDir?(): Promise<void>; // 在访达或资源管理器里打开数据目录
      hostStatus?(): Promise<{ outdated: boolean }>; // 正在跑的 Host 是不是旧版本
      restartHost?(): Promise<void>; // 换成应用自带的 Host，窗口会重新加载
      updateStatus?(): Promise<UpdateInfo | null>; // 有没有新版本（正式版才查）
      openUpdate?(): Promise<void>; // 打开新版本的下载页
      onUpdate?(cb: (u: UpdateInfo) => void): void;
      getShellPrefs?(): Promise<ShellPrefs>;
      setShellPref?<K extends keyof ShellPrefs>(key: K, value: ShellPrefs[K]): Promise<void>;
    };
  }
}

// 在浏览器里（开发、预览）可以用 ?platform=win 或 ?platform=mac 看另一个平台的样子
const forced = new URLSearchParams(location.search).get('platform');
export const isMac = window.amotask ? window.amotask.platform === 'darwin' : forced ? forced === 'mac' : /Mac/i.test(navigator.userAgent);
export const inShell = !!window.amotask;
// 快捷键提示按平台写
const KEYS = isMac
  ? { enter: '⌘↩', send: '↩', newline: '⌃↩', N: '⌘N', K: '⌘K', O: '⌘O', comma: '⌘,', esc: 'esc' }
  : { enter: 'Ctrl+Enter', send: 'Enter', newline: 'Ctrl+Enter', N: 'Ctrl+N', K: 'Ctrl+K', O: 'Ctrl+O', comma: 'Ctrl+,', esc: 'Esc' };
// send、newline：对话输入框里回车直接发送，Ctrl+回车换行（D27）；enter 是别处「确认」用的组合键
export const keyHint = (k: keyof typeof KEYS) => KEYS[k];

let client: Promise<HostClient> | null = null;

export function host(): Promise<HostClient> {
  client ??= (async () => {
    let addr: HostAddress;
    if (window.amotask) addr = await window.amotask.host();
    else {
      const token = new URLSearchParams(location.hash.slice(1)).get('token') ?? '';
      const url = new URLSearchParams(location.search).get('host') ?? location.origin;
      addr = { url, token };
    }
    return new HostClient(addr, 'app');
  })();
  return client;
}
