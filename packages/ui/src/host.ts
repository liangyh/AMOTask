import { HostClient, type HostAddress } from '@amotask/protocol';

// 界面怎么找到 Host：在桌面壳里问 preload；在浏览器里（开发、预览）从地址的 # 后面取令牌。
// 界面只通过这个客户端和 Host 打交道：发命令、查询、订阅事件。

declare global {
  interface Window {
    amotask?: {
      platform: string;
      host(): Promise<HostAddress>;
      pickFolder?(): Promise<string | null>;
      setTheme?(source: 'system' | 'light' | 'dark'): Promise<void>;
      onNewTask?(cb: () => void): void;
    };
  }
}

export const isMac = window.amotask ? window.amotask.platform === 'darwin' : /Mac/i.test(navigator.userAgent);
export const inShell = !!window.amotask;
// 快捷键提示按平台写
export const keyHint = (k: 'enter' | 'N') => (isMac ? { enter: '⌘↩', N: '⌘N' }[k] : { enter: 'Ctrl+Enter', N: 'Ctrl+N' }[k]);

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
