/**
 * Thin CLI: buildVault() → docs/reference/vault/ (the vault directory is wiped
 * ENTIRELY before writing — only it, nothing around it). Run:
 *   pnpm --filter @ops/tasks export:obsidian
 */
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildVault } from '../src/reference/obsidian.js';

const here = dirname(fileURLToPath(import.meta.url));
const vaultDir = join(here, '..', '..', '..', 'docs', 'reference', 'vault');

rmSync(vaultDir, { recursive: true, force: true });

const vault = buildVault();
for (const [rel, content] of vault) {
  const abs = join(vaultDir, rel.split('/').join(sep));
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, content, 'utf8');
}

console.log(`Obsidian vault: ${vault.size} файлов → ${vaultDir}`);
