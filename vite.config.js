import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));

// 构建产物直接输出到 public/，由后端 sirv 提供服务（后端零改动）
export default defineConfig({
  root: path.join(ROOT, 'web'),
  plugins: [vue()],
  build: {
    outDir: path.join(ROOT, 'public'),
    emptyOutDir: true,
    assetsDir: 'assets',
    sourcemap: false,
  },
  server: {
    port: 5173,
    proxy: {
      '/api': 'http://localhost:27149',
      '/music': 'http://localhost:27149',
      '/rest': 'http://localhost:27149',
    },
  },
});
