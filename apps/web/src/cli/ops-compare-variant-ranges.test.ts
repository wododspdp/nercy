/**
 * `ops compare --variant-ranges` — the "does the conclusion hold" check also covers ranges of numbers that the BASE
 * does not have (introduced by the variant): agent numbers from `ops agent-step --variant-out` (marks with a range on
 * `S.agent.*`). The input is a real agent-step variant (the same support line as in `agent-step.test.ts`: the
 * escalation edge 0.6 flips the verdict). Without the flag the variant's numbers are not checked.
 */
import { describe, it, expect } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { opsMain } from './ops-run.js';
import { exportSandbox, SANDBOX_SINK, type SandboxNet } from '../logic/sandbox.js';

const support: SandboxNet = {
  source: { lambda: 3, cv: 1 },
  stations: [{ id: 'S', label: 'Ответ клиенту', serviceMean: 0.6, serviceCv: 0.8, servers: 2, rate: 30, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
  costs: { revenuePerUnit: 50 },
};
async function cli(argv: string[]): Promise<{ code: number; doc: any }> {
  const out: string[] = [];
  const code = await opsMain(argv, () => {}, (s) => out.push(s));
  return { code, doc: JSON.parse(out.join('')) };
}

describe('U3-П13 (Б-741): compare проверяет вилки чисел варианта', () => {
  it('вариант агента с вилкой эскалации: с --variant-ranges — число проверено, вердикт меняется на краю; без флага — числа нет', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cmp-vr-'));
    try {
      const base = join(dir, 'base.json');
      const variant = join(dir, 'agent.json');
      writeFileSync(base, exportSandbox(support));
      const a = await cli(['agent-step', base, '--step', 'S', '--speed', '3', '--escalate', '0.2', '--handoff', '0.05', '--cost', '0.5', '--people', '1',
        '--cv', '0.8', '--range', 'escalate=0.05..0.6', '--range', 'cv=0.5..1.2', '--variant-out', variant, '--R', '3', '--seed', '5', '--warmup', '20', '--horizon', '300']);
      expect(a.code, JSON.stringify(a.doc.errors)).toBe(0);
      const run = ['--R', '5', '--seed', '5', '--warmup', '20', '--horizon', '1500'];
      const plain = await cli(['compare', base, variant, ...run]);
      expect(plain.code, JSON.stringify(plain.doc.errors)).toBe(0);
      expect(plain.doc.result.robustness.checked).not.toContain('S.agent.escalateShare');
      const r = await cli(['compare', base, variant, ...run, '--variant-ranges']);
      expect(r.code, JSON.stringify(r.doc.errors)).toBe(0);
      const rb = r.doc.result.robustness;
      expect(rb.checked).toContain('S.agent.escalateShare');
      expect(rb.checked).toContain('S.serviceCv'); // the number exists in the base without a range — the agent's range is checked anyway
      expect(rb.holds).toBe(false);
      expect(rb.holdsIf.join('\n')).toMatch(/S\.agent\.escalateShare ≤/);
      // the flag belongs to compare only
      const bad = await cli(['run', base, '--variant-ranges']);
      expect(bad.code).toBe(2);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, 180_000);
});
