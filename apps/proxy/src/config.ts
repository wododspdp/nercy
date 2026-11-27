import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

/**
 * Loads .env by hand (no dependencies): apps/proxy/.env → process.env,
 * without overwriting variables that are already set. The secret comes only from env/the file, never from code.
 */
function loadEnv(): void {
  const here = dirname(fileURLToPath(import.meta.url));
  const envPath = join(here, '..', '.env');
  if (!existsSync(envPath)) return;
  for (const line of readFileSync(envPath, 'utf8').split('\n')) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    const eq = t.indexOf('=');
    if (eq < 0) continue;
    const key = t.slice(0, eq).trim();
    let val = t.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (process.env[key] === undefined) process.env[key] = val;
  }
}
loadEnv();

export const CONFIG = {
  get apiKey(): string | undefined {
    return process.env['ANTHROPIC_API_KEY'];
  },
  model: process.env['LLM_MODEL'] ?? 'claude-sonnet-5',
  port: Number(process.env['PORT'] ?? 8790),
};
