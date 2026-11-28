/**
 * The run event gate (`validateSandbox`) counts visits THROUGH roads. Before: `visitRatios` did not pass
 * a road — steps behind a road were zero in the budget, and the freeze gate underestimated (it must overestimate). The previous count (without
 * the option) is bit for bit as before: the precision ceilings and the combination budget rest on it.
 */
import { describe, it, expect } from 'vitest';
import { estimateEventCount, validateSandbox, visitRatios, SANDBOX_SINK, type SandboxNet } from './sandbox.js';

/** intake → road → processing → exit; and the same network without a road (a direct edge) */
const withRoad = (): SandboxNet => ({
  source: { lambda: 2, cv: 1, route: 'IN' },
  stations: [
    { id: 'IN', serviceMean: 0.2, serviceCv: 1, servers: 1, out: [{ to: 'ROAD', prob: 1 }] },
    { id: 'WORK', serviceMean: 0.3, serviceCv: 1, servers: 1, out: [{ to: 'BACK', prob: 0.25 }, { to: SANDBOX_SINK, prob: 0.75 }] },
    { id: 'BACK', serviceMean: 0.1, serviceCv: 1, servers: 1, out: [{ to: 'WORK', prob: 1 }] },
  ],
  transits: [{ id: 'ROAD', meanTime: 1, cv: 0.5, out: [{ to: 'WORK', prob: 1 }] }],
});
const direct = (): SandboxNet => {
  const n = withRoad();
  n.stations[0]!.out = [{ to: 'WORK', prob: 1 }];
  delete n.transits;
  return n;
};

describe('🔴 Б-864: бюджет событий проходит дорогу', () => {
  it('визиты через дорогу: шаги за ней — как без дороги (петля переделки тоже), у дороги — свой визит', () => {
    const v = visitRatios(withRoad(), { throughTransits: true });
    const d = visitRatios(direct());
    expect(v['WORK']).toBeCloseTo(d['WORK']!, 12);
    expect(v['WORK']).toBeCloseTo(4 / 3, 12);
    expect(v['BACK']).toBeCloseTo(1 / 3, 12);
    expect(v['ROAD']).toBeCloseTo(1, 12);
    // without the option — as before: zeros behind the road (ρ and loops rest on this)
    const old = visitRatios(withRoad());
    expect(old['WORK']).toBe(0);
    expect('ROAD' in old).toBe(false);
  });

  it('оценка через дорогу = оценка без дороги + визиты дороги; прежний счёт не изменился', () => {
    const H = 1000;
    const through = estimateEventCount(withRoad(), H, 3, { throughTransits: true });
    const noRoad = estimateEventCount(direct(), H, 3);
    // λ·H·(1 + ΣV)·R: without a road ΣV = 1 + 4/3 + 1/3; a road adds its own visit (1)
    expect(noRoad).toBeCloseTo(2 * H * (1 + 1 + 4 / 3 + 1 / 3) * 3, 6);
    expect(through).toBeCloseTo(noRoad + 2 * H * 1 * 3, 6);
    // the previous count: IN only (steps behind the road are zero) — bit for bit the previous formula
    expect(estimateEventCount(withRoad(), H, 3)).toBe(2 * H * (1 + 1) * 3);
    // a network without roads — the option changes nothing (bit for bit)
    expect(estimateEventCount(direct(), H, 3, { throughTransits: true })).toBe(noRoad);
  });

  it('гейт прогона отказывает сети, которую прежний счёт пропускал (бюджет между старой и новой оценкой)', () => {
    const H = 1000;
    const oldN = estimateEventCount(withRoad(), H, 1);
    const newN = estimateEventCount(withRoad(), H, 1, { throughTransits: true });
    expect(newN).toBeGreaterThan(oldN * 2);
    const budget = Math.round((oldN + newN) / 2);
    const errs = validateSandbox(withRoad(), { horizon: H, replications: 1, eventBudget: budget }).filter((i) => i.severity === 'error');
    expect(errs.map((i) => i.text).join(' | ')).toMatch(/слишком тяжёлая/);
    expect(validateSandbox(withRoad(), { horizon: H, replications: 1, eventBudget: Math.ceil(newN) + 1 }).filter((i) => i.severity === 'error')).toEqual([]);
  });
});
