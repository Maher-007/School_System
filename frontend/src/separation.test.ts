/**
 * The school's website never imports from the admin dashboard's folder. What
 * both apps use lives in src/ and admin/ imports it from there, so no
 * administrator's page can end up bundled with the website. (The test helper
 * renders both apps, and is the one exception.)
 */

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const SRC = dirname(fileURLToPath(import.meta.url));
const ADMIN = resolve(SRC, '..', 'admin');

function files(folder: string): string[] {
  return readdirSync(folder).flatMap((name) => {
    const path = join(folder, name);
    return statSync(path).isDirectory() ? files(path) : /\.tsx?$/.test(name) ? [path] : [];
  });
}

it('has nothing in src/ importing from admin/', () => {
  const crossings = files(SRC)
    .filter((path) => !/\.test\.tsx?$/.test(path) && !relative(SRC, path).startsWith('test'))
    .flatMap((path) =>
      [...readFileSync(path, 'utf8').matchAll(/from\s+['"](\.{1,2}\/[^'"]+)['"]/g)]
        .map((match) => resolve(dirname(path), match[1]!))
        .filter((target) => target.startsWith(ADMIN))
        .map((target) => `${relative(SRC, path)} → ${relative(SRC, target)}`),
    );
  expect(crossings).toEqual([]);
});

it('finds the admin dashboard where it is expected', () => {
  expect(files(ADMIN).map((path) => relative(ADMIN, path).replace(/\\/g, '/'))).toContain('router.tsx');
});
