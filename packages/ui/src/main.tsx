import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import './index.css';
import { isMac } from './host';
import { applyAppearance } from './prefs';

document.documentElement.dataset.platform = isMac ? 'mac' : 'win';
if (window.amotask) document.documentElement.dataset.shell = 'electron';
// 渲染之前就把深浅色定下来，免得先闪一下另一套颜色
applyAppearance();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
