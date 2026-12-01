/**
 * Build dos pacotes para o npm: `dist/` com JS + .d.ts (na ordem das dependências), licenças e,
 * na CLI, os templates do `vibe create`. No repositório os pacotes seguem exportando o `src/` em
 * TypeScript; o `publishConfig` de cada package.json troca para o `dist/` na hora do `pnpm publish`.
 */
import { cpSync, existsSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

const root = new URL('..', import.meta.url).pathname;
const ORDER = ['core', '2d', '3d', 'web', 'net', 'p2p', 'renderer-2d', 'renderer-3d', 'cli'];
const TEMPLATES = ['platformer-2d', 'arena-3d', 'shooter-2d-pvp'];
const SKIP = new Set(['node_modules', 'dist', '.vite', '.vibe']);
const tsc = join(root, 'node_modules', '.bin', 'tsc');

for (const p of ORDER) {
  const dir = join(root, 'packages', p);
  rmSync(join(dir, 'dist'), { recursive: true, force: true });
  execFileSync(tsc, ['-p', join(dir, 'tsconfig.build.json')], { stdio: 'inherit' });
  for (const f of ['LICENSE-MIT', 'LICENSE-APACHE']) cpSync(join(root, f), join(dir, f));
  console.log(`built @vibe-engine/${p}`);
}
const out = join(root, 'packages', 'cli', 'templates');
rmSync(out, { recursive: true, force: true });
for (const t of TEMPLATES) {
  if (!existsSync(join(root, 'templates', t))) continue;
  cpSync(join(root, 'templates', t), join(out, t), { recursive: true, filter: (src) => !SKIP.has(src.split(/[\\/]/).pop()!) });
}
console.log(`templates → packages/cli/templates (${TEMPLATES.join(', ')})`);
