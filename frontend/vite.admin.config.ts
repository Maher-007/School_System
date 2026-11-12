/**
 * The admin dashboard: an app of its own, in its own folder (admin/).
 * `npm run dev:admin` serves it at http://localhost:5191 and the build puts it
 * in dist-admin/, apart from the school's website (src/, vite.config.ts: port
 * 5190, dist/). What both apps use lives in src/ and is imported from there;
 * nothing in src/ imports from admin/, so no administrator's page ships with
 * the website.
 */

import { resolve } from 'node:path';
import { mergeConfig } from 'vite';
import website from './vite.config';

export default mergeConfig(website, {
  root: resolve(__dirname, 'admin'),
  // Shared with the website, at the frontend's top: .env files, and the
  // installed packages' cache (its own, so the two servers can run at once).
  envDir: __dirname,
  cacheDir: resolve(__dirname, 'node_modules/.vite-admin'),
  // Its own origin, which the API's CORS list names alongside the website's.
  server: { port: 5191 },
  preview: { port: 5191 },
  build: { outDir: resolve(__dirname, 'dist-admin'), emptyOutDir: true },
});
