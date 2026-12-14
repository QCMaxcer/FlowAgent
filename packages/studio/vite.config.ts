import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react()],
  // `fa studio` serves dist/ itself; the proxy is only for `vite` during development.
  server: { proxy: { '/api': { target: 'http://127.0.0.1:4318', changeOrigin: true } } },
});
