/**
 * Universality cases (docs/cases/clinic, autoservice, restaurant): ops-architect on NON-rental businesses.
 *
 * The lock: (1) the package of each case matches the contract schema and passes `ops validate` (code 0, `ok`); (2) `ops run` on a seed
 * is deterministic — two runs with one seed match bit for bit, another seed gives another result; (3) the outputs recorded
 * in the case (`out/run.json`, seed 1, R = 5) are reproduced by the same CLI bit for bit — the case README and GAPS quote their numbers.
 *
 * What the test does NOT prove: that the case numbers are right for real businesses — they are all assumptions (see the case README).
 */
import { describe, it, expect } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkPackageShape } from './validate.js';
import { opsMain } from '../cli/ops-run.js';

const CASES = fileURLToPath(new URL('../../../../docs/cases/', import.meta.url)).replace(/[\\/]$/, '');
const NAMES = ['clinic', 'autoservice', 'restaurant'] as const;

interface Envelope { status: string; code: number; errors: Array<{ code: string }>; meta: Record<string, unknown>; result?: Record<string, unknown> }

async function cli(argv: string[]): Promise<{ code: number; stdout: string }> {
  let stdout = '';
  const code = await opsMain(argv, () => {}, (t) => { stdout += t; });
  return { code, stdout };
}

const readJson = (p: string): Envelope => JSON.parse(readFileSync(p, 'utf8')) as Envelope;

describe('кейсы универсальности: клиника, автосервис, ресторан', () => {
  for (const name of NAMES) {
    const model = join(CASES, name, 'model.json');

    it(`${name}: пакет по схеме и ops validate → ok`, async () => {
      expect(checkPackageShape(JSON.parse(readFileSync(model, 'utf8'))).ok).toBe(true);
      const { code, stdout } = await cli(['validate', model]);
      const env = JSON.parse(stdout) as Envelope;
      expect(env.errors, JSON.stringify(env.errors)).toEqual([]);
      expect([code, env.status]).toEqual([0, 'ok']);
      expect(env.meta['input']).toBe('package');
    });

    it(`${name}: ops run детерминирован на сиде`, async () => {
      const out = mkdtempSync(join(tmpdir(), `ops-case-${name}-`));
      try {
        const run = async (seed: string, f: string): Promise<Envelope> => {
          const { code } = await cli(['run', model, '--R', '2', '--seed', seed, '--warmup', '100', '--horizon', '600', '--out', join(out, f)]);
          expect(code).toBe(0);
          return readJson(join(out, f));
        };
        const a = await run('7', 'a.json');
        const b = await run('7', 'b.json');
        const c = await run('8', 'c.json');
        expect(a.status).toBe('ok');
        expect(b.result).toEqual(a.result);
        expect(c.result!['leadP95']).not.toBe(a.result!['leadP95']);
      } finally {
        rmSync(out, { recursive: true, force: true });
      }
    }, 120_000);

    it(`${name}: out/run.json кейса воспроизводится (сид 1, R = 5)`, async () => {
      const out = mkdtempSync(join(tmpdir(), `ops-case-${name}-`));
      try {
        const { code } = await cli(['run', model, '--R', '5', '--seed', '1', '--out', join(out, 'run.json')]);
        expect(code).toBe(0);
        const fresh = readJson(join(out, 'run.json'));
        const saved = readJson(join(CASES, name, 'out', 'run.json'));
        expect(fresh.meta['netHash']).toBe(saved.meta['netHash']);
        expect(fresh.result).toEqual(saved.result);
      } finally {
        rmSync(out, { recursive: true, force: true });
      }
    }, 300_000);
  }
});
