import { defineConfig } from 'vite';

export default defineConfig({
  server: {
    proxy: {
      // In production this path is served by functions/api/stations.ts (Cloudflare Pages Function).
      '/api/stations': {
        target: 'https://prop.kc2g.com',
        changeOrigin: true,
        rewrite: () => '/api/stations.json',
      },
    },
  },
  worker: { format: 'es' },
  build: { target: 'es2022', sourcemap: true },
});
