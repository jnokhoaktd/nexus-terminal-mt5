import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';

// The data hub (FastAPI) runs on :8000 by default. In dev we proxy /api, /ws and /webhook
// so the terminal can use same-origin relative URLs; in production set VITE_HUB_URL.
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, '.', '');
  const hub = env.VITE_HUB_PROXY_TARGET || 'http://127.0.0.1:8000';
  return {
    plugins: [react()],
    server: {
      port: 5173,
      host: true,
      proxy: {
        '/api': { target: hub, changeOrigin: true },
        '/webhook': { target: hub, changeOrigin: true },
        '/ws': { target: hub.replace(/^http/, 'ws'), ws: true, changeOrigin: true },
      },
    },
    build: {
      target: 'es2020',
      chunkSizeWarningLimit: 1800,
      rollupOptions: {
        output: {
          manualChunks: {
            three: ['three'],
            vendor: ['react', 'react-dom', 'framer-motion', 'zustand'],
          },
        },
      },
    },
  };
});
