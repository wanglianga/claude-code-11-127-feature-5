import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

// 浏览器字形工作台：固定端口，host 对容器暴露
export default defineConfig({
  plugins: [react()],
  server: {
    host: '0.0.0.0',
    port: 8000,
  },
  test: {
    globals: true,
    environment: 'node',
    include: ['src/**/*.test.{ts,tsx}'],
  },
});
