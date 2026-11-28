import { describe, it, expect } from 'vitest';
import { PREDICT_TASKS } from '@ops/tasks';
import { fullConfig } from '@ops/solver';
import { analyticTruth, checkWorksheet, gradePredict, type Worksheet } from './predict.js';
import type { RunSummary } from './summary.js';

const mm1 = PREDICT_TASKS.find((t) => t.id === 'p1-mm1-gateway')!;
const cfg = fullConfig(mm1);

describe('analyticTruth: эталон из @ops/analytic (M/M/1 ρ=0.8)', () => {
  const truth = analyticTruth(mm1, cfg);
  it('фокусная станция = GATE (predictStationId)', () => {
    expect(truth.station).toBe('GATE');
  });
  it('ρ=0.8, Wq=ρ/(μ−λ)=4, CT=Wq+τ=5, L=λ·CT=4 (ручной)', () => {
    expect(truth.rho).toBeCloseTo(0.8, 6);
    expect(truth.wq).toBeCloseTo(4, 6);
    expect(truth.ct).toBeCloseTo(5, 6);
    expect(truth.l).toBeCloseTo(4, 6);
  });
  it('Little держится: L = λ·CT', () => {
    expect(truth.l).toBeCloseTo(mm1.demand.lambda * truth.ct, 9);
  });
});

// a fake DES summary: p95=6, SD=0.5 (sim tolerance: max(±10%, 2·0.5=1.0) → band ±1.0)
function fakeSummary(p95: number, sd: number): RunSummary {
  return {
    kind: 'visible', pass: true, passRate: 1, p95, p95Sd: sd, p95Ci: { lo: p95 - sd, hi: p95 + sd }, replications: 5, slo: 20,
    cost: 0, budget: 100, withinBudget: true, stations: [], bottleneck: null,
  };
}

describe('checkWorksheet: степ-чек + грейд', () => {
  const truth = analyticTruth(mm1, cfg);
  const s = fakeSummary(6, 0.5);

  it('точный прогноз → все шаги ok, firstDivergent=null, 🟢', () => {
    const pred: Worksheet = { rho: 0.8, wq: 4, ct: 5, l: 4, p95: 6 };
    const chk = checkWorksheet(pred, truth, s.p95, s.p95Sd);
    expect(chk.verdicts.every((v) => v.ok)).toBe(true);
    expect(chk.firstDivergent).toBeNull();
    expect(chk.grade).toBe('🟢');
  });

  it('неверный ρ → firstDivergent=rho, грейд 🔴 (корневой шаг)', () => {
    const pred: Worksheet = { rho: 0.5, wq: 4, ct: 5, l: 4, p95: 6 };
    const chk = checkWorksheet(pred, truth, s.p95, s.p95Sd);
    expect(chk.firstDivergent).toBe('rho');
    expect(chk.grade).toBe('🔴');
  });

  it('разошёлся только CT → firstDivergent=ct, грейд 🟡 (поздний шаг)', () => {
    const pred: Worksheet = { rho: 0.8, wq: 4, ct: 9, l: 4, p95: 6 };
    const chk = checkWorksheet(pred, truth, s.p95, s.p95Sd);
    expect(chk.firstDivergent).toBe('ct');
    expect(chk.grade).toBe('🟡');
  });

  it('p95 по sim-допуску: 6.8 в полосе ±1.0 (2·SD) → ok', () => {
    const pred: Worksheet = { rho: 0.8, wq: 4, ct: 5, l: 4, p95: 6.8 };
    const chk = checkWorksheet(pred, truth, s.p95, s.p95Sd);
    expect(chk.verdicts.find((v) => v.step === 'p95')!.ok).toBe(true);
  });

  it('p95 вне sim-полосы (9.0) → firstDivergent=p95, 🟡', () => {
    const pred: Worksheet = { rho: 0.8, wq: 4, ct: 5, l: 4, p95: 9.0 };
    const chk = checkWorksheet(pred, truth, s.p95, s.p95Sd);
    expect(chk.firstDivergent).toBe('p95');
    expect(chk.grade).toBe('🟡');
  });

  it('первый разрыв важнее последующих: неверны и ρ, и p95 → 🔴 по ρ', () => {
    const pred: Worksheet = { rho: 0.3, wq: 4, ct: 5, l: 4, p95: 100 };
    const chk = checkWorksheet(pred, truth, s.p95, s.p95Sd);
    expect(chk.firstDivergent).toBe('rho');
    expect(chk.grade).toBe('🔴');
  });
});

describe('нестабильная система (ρ≥1): нефинитный эталон CT/L → шаг НЕ проходит', () => {
  it('checkWorksheet с ct=∞ помечает CT неверным при любом конечном прогнозе', () => {
    const unstable = { station: 'X', rho: 1.2, wq: Infinity, ct: Infinity, l: Infinity };
    const pred: Worksheet = { rho: 1.2, wq: 100, ct: 100, l: 100, p95: 100 };
    const chk = checkWorksheet(pred, unstable, 100, 5);
    // rho is finite and exact → ok; wq/ct/l = ∞ → NOT ok (no false pass via ∞≤∞)
    expect(chk.verdicts.find((v) => v.step === 'rho')!.ok).toBe(true);
    expect(chk.verdicts.find((v) => v.step === 'wq')!.ok).toBe(false);
    expect(chk.verdicts.find((v) => v.step === 'ct')!.ok).toBe(false);
    expect(chk.firstDivergent).toBe('wq');
  });
});

describe('gradePredict: границы', () => {
  it('null→🟢, rho/wq→🔴, ct/l/p95→🟡', () => {
    expect(gradePredict(null)).toBe('🟢');
    expect(gradePredict('rho')).toBe('🔴');
    expect(gradePredict('wq')).toBe('🔴');
    expect(gradePredict('ct')).toBe('🟡');
    expect(gradePredict('l')).toBe('🟡');
    expect(gradePredict('p95')).toBe('🟡');
  });
});
