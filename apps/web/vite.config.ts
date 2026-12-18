import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// In dev, /api is proxied to the local API server (npm run dev:api). In production CloudFront routes
// /api/* to API Gateway, so the app never hard-codes a backend URL.
export default defineConfig({
  plugins: [react()],
  server: { port: 5173, proxy: { '/api': { target: 'http://localhost:8787', changeOrigin: true } } },
  build: { sourcemap: true, chunkSizeWarningLimit: 900 },
});
