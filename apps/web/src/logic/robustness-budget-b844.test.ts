/**
 * U3-П12 (Б-844): замок «после первого невлезшего угла пар — новых углов этого варианта не считаем» (`pairsCut` в
 * `robustness.ts`). Выживший мутант U2-П8: «после невлезшего пробовать следующие» — в сцене `robustness-budget.test.ts`
 * углы одной цены (вилка потока узкая), невлезший угол = невлезут и следующие. Здесь поток с ШИРОКОЙ вилкой: угол
 * с потоком на краю дороже угла без потока — следующий угол дешевле и влез бы. Стоимость угла (`estimateEventCount`)
 * пропорциональна потоку, cv на неё не влияют.
 */
import { describe, it, expect } from 'vitest';
import { SANDBOX_SINK, estimateEventCount, type SandboxNet } from './sandbox.js';
import { verdictFlips } from './robustness.js';

const P = {
  // поток — самая широкая вилка (первой в очереди): углы с ним — (λ, cv), (λ, cv обслуживания); без него — (cv, cv)
  'source.lambda': { tag: 'assumed' as const, lo: 0.15, hi: 0.45 },
  'source.cv': { tag: 'assumed' as const, lo: 0.9, hi: 1.1 },
  'S1.serviceCv': { tag: 'assumed' as const, lo: 0.9, hi: 1.1 },
};
const mm = (servers: number, tau: number): SandboxNet => ({
  source: { lambda: 0.3, cv: 1, route: 'S1' },
  stations: [{ id: 'S1', serviceMean: tau, serviceCv: 1, servers, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
  params: P,
});
const FCFG = { seed: 5, R: 8, warmup: 300, horizon: 4000, metric: 'leadMean' as const };
const specsOf = () => [
  { id: 'v0', label: 'как есть', net: mm(1, 1), baseline: true },
  { id: 'v1', label: 'два медленных', net: mm(2, 1.7) },
];
const costAt = (lambda: number): number => specsOf().reduce((t, s) => t + estimateEventCount({ ...s.net, source: { ...s.net.source, lambda } }, FCFG.horizon, FCFG.R), 0);

describe('🔴 Б-844: после невлезшего угла новые углы варианта не считаются, даже если следующий дешевле', () => {
  it('сцена: вариант «хуже», поток не переворачивает в одиночку; угол с потоком на краю дороже угла без потока', () => {
    const full = verdictFlips(specsOf(), { ...FCFG, jointEventBudget: Infinity });
    expect(full.checks.filter((c) => c.flips)).toEqual([]);
    expect(full.pairs!.checked).toBe(3);
    // к перевороту «хуже» — разность к нулю: поток вверх (база проседает сильнее) — угол дороже угла без потока
    expect(costAt(P['source.lambda'].hi)).toBeGreaterThan(1.2 * costAt(0.3));
  }, 120_000);

  it('доля пар между ценой угла без потока и с потоком: первый угол не влез — остальные «не проверено» (не 1 из 3)', () => {
    const cBase = costAt(0.3);
    const cHi = costAt(P['source.lambda'].hi);
    // доля пар одного варианта = бюджет / 2; посередине между дешёвым и дорогим углом
    const budget = 2 * ((cBase + cHi) / 2);
    const rep = verdictFlips(specsOf(), { ...FCFG, jointEventBudget: budget });
    expect(rep.pairs!.checked).toBe(0);
    expect(rep.pairs!.skipped).toBe(3);
    expect(rep.pairs!.skippedBy).toEqual([{ variantId: 'v1', variantLabel: 'два медленных', skipped: 3 }]);
  }, 120_000);
});
