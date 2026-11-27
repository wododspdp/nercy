/**
 * U3-П13 (Б-741): `ops compare --variant-ranges` — «держится ли вывод» проверяет и вилки чисел, которых в БАЗЕ нет
 * (их ввёл вариант): числа агента из `ops agent-step --variant-out` (метки с вилкой на `S.agent.*`). Вход — настоящий
 * вариант agent-step (та же линия поддержки, что в `agent-step.test.ts`: край эскалации 0,6 переворачивает вердикт).
 * Без флага — как раньше: чисел варианта в проверке нет.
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
      expect(rb.checked).toContain('S.serviceCv'); // ревью M2: число есть в базе без вилки — вилка агента всё равно проверена
      expect(rb.holds).toBe(false);
      expect(rb.holdsIf.join('\n')).toMatch(/S\.agent\.escalateShare ≤/);
      // флаг — только у compare
      const bad = await cli(['run', base, '--variant-ranges']);
      expect(bad.code).toBe(2);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, 180_000);
});
