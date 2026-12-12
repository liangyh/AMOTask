import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App, SettingsApp } from './App';
import { TrayPanel } from './TrayPanel';
import './index.css';
import { isMac } from './host';
import { applyAppearance } from './prefs';

document.documentElement.dataset.platform = isMac ? 'mac' : 'win';
if (window.amotask) document.documentElement.dataset.shell = 'electron';
// 渲染之前就把深浅色定下来，免得先闪一下另一套颜色
applyAppearance();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {/* mac 的设置是单独的窗口，桌面壳用 ?window=settings 打开同一个页面 */}
    {/* 托盘面板也是：?window=tray */}
    {{ settings: <SettingsApp />, tray: <TrayPanel /> }[new URLSearchParams(location.search).get('window') ?? ''] ?? <App />}
  </StrictMode>,
);
