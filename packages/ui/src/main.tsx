import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import './index.css';
import { isMac } from './host';

document.documentElement.dataset.platform = isMac ? 'mac' : 'win';
if (window.amotask) document.documentElement.dataset.shell = 'electron';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
