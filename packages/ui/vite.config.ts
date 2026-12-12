import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// 界面是纯静态产物：由 Host 当静态文件提供，或由桌面壳加载。
// base 用相对路径，这样放在任何地址下都能打开。
export default defineConfig({
  base: './',
  plugins: [react(), tailwindcss()],
  build: { outDir: 'dist', emptyOutDir: true },
});
