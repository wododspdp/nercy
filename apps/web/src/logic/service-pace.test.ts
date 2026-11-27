/**
 * П2 шаг 2.2 — время шага от времени суток (`servicePace`).
 *
 * Известные ответы (принцип 4):
 *   • темп 1 круглые сутки — прогон бит-в-бит тот же, что без поля (x·1 === x, ГСЧ не тянется);
 *   • темп f круглые сутки при ровном времени (cv = 0) — бит-в-бит то же, что serviceMean·f (0,1·2 === 0,2 в IEEE);
 *   • при почти пустой системе время в системе ≈ средний темп, взвешенный приходами: ступени 1 и 2 по 12 ч при ровном
 *     потоке → 0,1·1,5 = 0,15.
 * Возобновлённая после вытеснения заявка второй раз не умножается — замок в ядре (preemption) остаётся зелёным.
 */
import { describe, it, expect } from 'vitest';
import { simulate, paceAt } from '@ops/core';
import { toNetworkCfg, validateSandbox, exportSandbox, importSandbox, SANDBOX_SINK, type SandboxNet } from './sandbox.js';
import { checkPackageShape } from '../contract/validate.js';
import { migrate } from '../contract/migrate.js';

const one = (over: Partial<SandboxNet['stations'][number]> = {}, lambda = 0.5): SandboxNet => ({
  source: { lambda, cv: 1, shape: 'gamma' },
  stations: [{ id: 'S', serviceMean: 0.1, serviceCv: 1, shape: 'gamma', servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }], ...over }],
});
const run = (n: SandboxNet, seed = 7) => simulate(toNetworkCfg(n), { seed, warmup: 100, horizon: 20_000 });
const errors = (n: SandboxNet): string[] => validateSandbox(n).filter((i) => i.severity === 'error').map((i) => i.text);

describe('П2.2: темп шага по времени суток', () => {
  it('темп 1 круглые сутки — прогон бит-в-бит без поля', () => {
    const base = run(one());
    const paced = run(one({ servicePace: { period: 24, steps: [{ until: 24, factor: 1 }] } }));
    expect(paced).toEqual(base);
  });

  it('темп 2 при ровном времени = serviceMean × 2 бит-в-бит', () => {
    const a = run(one({ serviceCv: 0, shape: undefined, servicePace: { period: 24, steps: [{ until: 24, factor: 2 }] } }));
    const b = run(one({ serviceCv: 0, shape: undefined, serviceMean: 0.2 }));
    expect(a).toEqual(b);
  });

  it('ступени 1 и 2 по полсуток, почти пустая система: время в системе ≈ 0,15 (±3%)', () => {
    const n = one({ serviceCv: 0, shape: undefined, servicePace: { period: 24, steps: [{ until: 12, factor: 1 }, { until: 24, factor: 2 }] } }, 0.05);
    for (const seed of [3, 9]) {
      const lead = simulate(toNetworkCfg(n), { seed, warmup: 100, horizon: 400_000 }).leadMean;
      expect(Math.abs(lead - 0.15) / 0.15, `lead ${lead.toFixed(4)}`).toBeLessThan(0.03);
    }
    // контроль: та же сеть без темпа — 0,1 (замок видит разницу, а не шум)
    const flat = simulate(toNetworkCfg(one({ serviceCv: 0, shape: undefined }, 0.05)), { seed: 3, warmup: 100, horizon: 400_000 }).leadMean;
    expect(Math.abs(flat - 0.1) / 0.1).toBeLessThan(0.03);
  }, 120_000);

  it('множитель по моменту: по циклу, за последней ступенью — 1', () => {
    const p = { period: 24, steps: [{ until: 9, factor: 1 }, { until: 18, factor: 1.5 }] };
    expect(paceAt(p, 8.99)).toBe(1);
    expect(paceAt(p, 9)).toBe(1.5);
    expect(paceAt(p, 17.99)).toBe(1.5);
    expect(paceAt(p, 20)).toBe(1);
    expect(paceAt(p, 24 + 10)).toBe(1.5);
    expect(paceAt({ steps: [{ until: 5, factor: 3 }] }, 6)).toBe(1);
  });

  it('проверка: множитель > 0, моменты растут, не позже периода', () => {
    const bad = (steps: Array<{ until: number; factor: number }>, period?: number) => errors(one({ servicePace: { steps, ...(period !== undefined ? { period } : {}) } })).join();
    expect(bad([{ until: 24, factor: 0 }], 24)).toMatch(/множитель 0/);
    expect(bad([{ until: 10, factor: 1 }, { until: 10, factor: 2 }], 24)).toMatch(/строго расти/);
    expect(bad([{ until: 30, factor: 1 }], 24)).toMatch(/позже периода/);
    expect(bad([{ until: 24, factor: 1.2 }], 24)).toBe('');
  });

  it('файл и пакет: поле переживает круг и проходит схему контракта', () => {
    const n = one({ servicePace: { period: 24, steps: [{ until: 17, factor: 1 }, { until: 21, factor: 1.2 }] } });
    const back = importSandbox(exportSandbox(n)).net;
    expect(back.stations[0]!.servicePace).toEqual(n.stations[0]!.servicePace);
    const pkg = migrate(JSON.parse(exportSandbox(n)), { packageId: 'pace', createdAt: '2026-11-21T00:00:00Z' });
    expect(checkPackageShape(pkg).ok).toBe(true);
    const broken = structuredClone(pkg) as unknown as { model: { stations: Array<{ servicePace: { steps: Array<Record<string, unknown>> } }> } };
    broken.model.stations[0]!.servicePace.steps[0]!['speed'] = 2;
    expect(checkPackageShape(broken).ok).toBe(false);
  });
});
