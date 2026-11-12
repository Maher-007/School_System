/**
 * The admin dashboard, as an app of its own: `npm run dev:admin` serves it at
 * http://localhost:5191 and `npm run build:admin` builds it into dist-admin/,
 * apart from the school's website (vite.config.ts: port 5190, dist/). Both
 * are built from src/, and each bundles only what its own entry imports.
 */

import { existsSync, renameSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { resolve } from 'node:path';
import { mergeConfig, type Plugin } from 'vite';
import website from './vite.config';

/** The dashboard's page is admin.html: served at every address of the app,
 * and built as dist-admin/index.html. */
function adminPage(): Plugin {
  let outDir = '';
  return {
    name: 'admin-page',
    configResolved(config) {
      outDir = resolve(config.root, config.build.outDir);
    },
    configureServer(server) {
      server.middlewares.use((req: IncomingMessage, _res: ServerResponse, next: () => void) => {
        const url = req.url ?? '/';
        const home = url === '/' || url.startsWith('/?') || url === '/index.html';
        // Any address a browser navigates to is a page of the app (the
        // router decides which); the API and the files are left alone.
        const page = req.headers.accept?.includes('text/html') && !url.startsWith('/api');
        if (req.method === 'GET' && (home || page)) req.url = '/admin.html';
        next();
      });
    },
    writeBundle() {
      const page = resolve(outDir, 'admin.html');
      if (existsSync(page)) renameSync(page, resolve(outDir, 'index.html'));
    },
  };
}

export default mergeConfig(website, {
  plugins: [adminPage()],
  // Its own origin, which the API's CORS list names alongside the website's.
  server: { port: 5191 },
  preview: { port: 5191 },
  build: {
    outDir: 'dist-admin',
    rollupOptions: { input: resolve(__dirname, 'admin.html') },
  },
});
