import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    // The one origin the API's CORS list allows in development. Not Vite's
    // usual 5173: another project on this machine serves that port, and the
    // browser would reach it instead of this app.
    port: 5190,
    strictPort: true,
    // The API is reached through this proxy, so the app and the API share an
    // origin: the refresh cookie (path /api/v1/auth) is then set and sent
    // exactly as it will be in production, behind one domain.
    proxy: {
      '/api': { target: 'http://127.0.0.1:3001', changeOrigin: false },
    },
  },
  // Bundled when the server starts, not discovered on first use: a late
  // discovery makes Vite reload the page, which loses whatever was being typed.
  optimizeDeps: {
    include: ['react', 'react-dom', 'react-dom/client', 'react-router', '@tanstack/react-query', 'openapi-fetch'],
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    // Outside a browser a relative URL has no base, so tests name one.
    env: { VITE_API_ORIGIN: 'http://api.test' },
    exclude: ['e2e/**', 'node_modules/**'],
    // A long form typed key by key takes a few seconds alone, and several
    // test files run at once on a busy machine: the default 5s is too tight.
    testTimeout: 15_000,
  },
});
