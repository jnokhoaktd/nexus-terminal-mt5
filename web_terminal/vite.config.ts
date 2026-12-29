import { defineConfig, loadEnv, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

/**
 * Emits `/runtime-config.js` into the production bundle so static SEO pages under
 * `public/insights/` automatically know the live Cloudflare Tunnel / Data Hub URL
 * configured via `VITE_HUB_URL` on Cloudflare Pages.
 */
function runtimeConfigPlugin(hubUrl: string): Plugin {
  const cleanUrl = hubUrl.trim().replace(/\/$/, '');
  const body = `window.__NEXUS_HUB_URL__ = ${JSON.stringify(cleanUrl)};\n`;
  return {
    name: 'nexus-runtime-config',
    configureServer(server) {
      server.middlewares.use('/runtime-config.js', (_req, res) => {
        res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
        res.end(body);
      });
    },
    generateBundle() {
      this.emitFile({
        type: 'asset',
        fileName: 'runtime-config.js',
        source: body,
      });
    },
  };
}

// The data hub (FastAPI) runs on :8000 by default. In dev we proxy /api, /ws and /webhook
// so the terminal can use same-origin relative URLs; in production set VITE_HUB_URL.
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, '.', '');
  const proxyTarget = env.VITE_HUB_PROXY_TARGET || 'http://127.0.0.1:8000';
  const publicHubUrl = env.VITE_HUB_URL || '';
  return {
    plugins: [react(), runtimeConfigPlugin(publicHubUrl)],
    server: {
      port: 5173,
      host: true,
      proxy: {
        '/api': { target: proxyTarget, changeOrigin: true },
        '/webhook': { target: proxyTarget, changeOrigin: true },
        '/ws': { target: proxyTarget.replace(/^http/, 'ws'), ws: true, changeOrigin: true },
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
