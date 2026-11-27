/**
 * People in dynamics: the steady state by the exact formula (vacancy share μD/(1+μD), output over tenure — the integral
 * of the ramp-up with weight e^{−μτ}), the Monte Carlo trajectory → the steady state, the staffing steps are accepted by the core.
 */
import { describe, it, expect } from 'vitest';
import { simulate, type NetworkCfg } from '@ops/core';
import { validateStaff, staffStationary, staffPath, rampAt, rampIntegral, tenureOutput, STAFF_KIND, type StaffSpec, type StaffRamp } from './staff-dynamics.js';

const base = (over: Partial<StaffSpec> = {}): StaffSpec => ({
  kind: STAFF_KIND, positions: 20, attrition: { rate: 0.05 }, hiring: { mean: 4 }, rampUp: { time: 6 },
  absence: { vacation: 0.08, sick: 0.04 }, overtime: 0.1, ...over,
});
/** numeric ∫_0^∞ r(τ)e^{−μτ}dτ (trapezoids on a fine grid up to 60/μ) */
const numericTenure = (r: StaffRamp, mu: number): number => {
  const H = 60 / mu; const n = 400_000; const h = H / n; let s = 0;
  for (let i = 0; i <= n; i++) { const t = i * h; s += (i === 0 || i === n ? 0.5 : 1) * rampAt(r, t) * Math.exp(-mu * t); }
  return s * h;
};
const rel = (a: number, b: number) => Math.abs(a - b) / Math.abs(b);

describe('П7 люди: разгон', () => {
  it('производительность: линейно от r0 до 1 за T; ступенька — r0 до T; после T — 1', () => {
    expect(rampAt({ time: 4 }, 1)).toBe(0.25);
    expect(rampAt({ time: 4, start: 0.2 }, 2)).toBeCloseTo(0.6, 14);
    expect(rampAt({ time: 4, shape: 'step', start: 0.3 }, 3.9)).toBe(0.3);
    expect(rampAt({ time: 4 }, 4)).toBe(1);
    expect(rampAt({ time: 0 }, 0)).toBe(1);
  });

  it('интеграл разгона: линейно t²/(2T) до T и t − T/2 после; с r0; ступенька; без разгона — t', () => {
    expect(rampIntegral({ time: 4 }, 2)).toBeCloseTo(0.5, 14);
    expect(rampIntegral({ time: 4 }, 10)).toBeCloseTo(8, 14);
    expect(rampIntegral({ time: 4, start: 0.5 }, 4)).toBeCloseTo(0.5 * 4 + 0.5 * 2, 14);
    expect(rampIntegral({ time: 4, shape: 'step', start: 0.25 }, 6)).toBeCloseTo(1 + 2, 14);
    expect(rampIntegral({ time: 0 }, 3)).toBe(3);
    expect(rampIntegral({ time: 4 }, 0)).toBe(0);
    expect(rampIntegral({ time: 4 }, -1)).toBe(0);
  });

  it('выработка за стаж E∫_0^X r = ∫ r·e^{−μτ} — закрытая форма равна численному интегралу', () => {
    for (const r of [{ time: 6 }, { time: 6, start: 0.3 }, { time: 6, shape: 'step' as const }, { time: 6, shape: 'step' as const, start: 0.4 }, { time: 0.5 }]) {
      // a step has a jump at T: trapezoids err by O(h) — the tolerance is wider than for a smooth line
      const tol = 'shape' in r ? 2e-4 : 1e-6;
      for (const mu of [0.05, 0.5]) expect(rel(tenureOutput(r, mu), numericTenure(r, mu)), JSON.stringify(r) + mu).toBeLessThan(tol);
    }
    expect(tenureOutput({ time: 0 }, 0.1)).toBeCloseTo(10, 12);
  });
});

describe('П7 люди: стационар', () => {
  it('доля вакантных μD/(1+μD), вакансии, занятые, наймы', () => {
    const s = staffStationary(base());
    expect(s.vacancyShare).toBeCloseTo(0.2 / 1.2, 14);
    expect(s.vacancies).toBeCloseTo(20 * 0.2 / 1.2, 12);
    expect(s.employed).toBeCloseTo(20 / 1.2, 12);
    expect(s.hiresPerTime).toBeCloseTo(20 * 0.05 / 1.2, 14);
  });

  it('эффективная = N·μ·E∫r/(1+μD)·(1−a)·(1+o); разложение сходится в эффективную', () => {
    const s = staffStationary(base());
    const L = (1 - Math.exp(-0.05 * 6)) / (0.05 * 0.05 * 6);
    expect(s.rampEfficiency).toBeCloseTo(0.05 * L, 14);
    expect(s.effective).toBeCloseTo(20 * 0.05 * L / 1.2 * (1 - 0.12) * 1.1, 12);
    const w = s.waterfall;
    expect(w.nominal - w.vacancies - w.ramp - w.absence + w.overtime).toBeCloseTo(w.effective, 12);
    expect(s.rampLossPerHire).toBeCloseTo(1 / 0.05 - L, 12);
    expect(s.absenceShare).toBeCloseTo(0.12, 14);
    expect(s.overtime).toBe(0.1);
  });

  it('малая текучка: потеря на наём → T/2 (линейно), T·(1−r0) у ступеньки', () => {
    expect(staffStationary(base({ attrition: { rate: 1e-6 } })).rampLossPerHire).toBeCloseTo(3, 4);
    expect(staffStationary(base({ attrition: { rate: 1e-6 }, rampUp: { time: 6, shape: 'step', start: 0.5 } })).rampLossPerHire).toBeCloseTo(3, 4);
  });

  it('без текучки: эффективная = N(1−a)(1+o), вакансий нет; без отсутствий и переработок — N', () => {
    const s = staffStationary(base({ attrition: { rate: 0 } }));
    expect(s.vacancies).toBe(0);
    expect(s.effective).toBeCloseTo(20 * 0.88 * 1.1, 12);
    expect(s.rampLossPerHire).toBeCloseTo(3, 14);
    const plain = staffStationary({ kind: STAFF_KIND, positions: 7, attrition: { rate: 0 }, hiring: { mean: 2 }, rampUp: { time: 0 } });
    expect(plain.effective).toBe(7);
  });
});

describe('П7 люди: траектория', () => {
  const spec = base({ path: { horizon: 600, step: 20, runs: 300 } });

  it('Монте-Карло после переходного периода → стационар формулы (занятые и эффективная)', () => {
    const p = staffPath(spec, 3);
    const s = staffStationary(spec);
    const tail = p.series.filter((x) => x.from >= 200);
    const empl = tail.reduce((a, x) => a + x.employed, 0) / tail.length;
    const eff = tail.reduce((a, x) => a + x.effective, 0) / tail.length;
    expect(rel(empl, s.employed)).toBeLessThan(0.01);
    expect(rel(eff, s.effective)).toBeLessThan(0.01);
    // at the start everyone is in place and ramped up: the first step is above the steady state
    expect(p.series[0]!.employed).toBeGreaterThan(s.employed);
  });

  it('доля вакантных не зависит от формы срока найма (ровно vs разброс 2)', () => {
    const s = staffStationary(spec);
    for (const cv of [0, 2]) {
      const p = staffPath({ ...spec, hiring: { mean: 4, cv } }, 5);
      const tail = p.series.filter((x) => x.from >= 200);
      expect(rel(tail.reduce((a, x) => a + x.employed, 0) / tail.length, s.employed), `cv ${cv}`).toBeLessThan(0.01);
    }
  });

  it('без текучки — ровно N(1−a)(1+o) на каждой ступени, одна ступень staffing', () => {
    const p = staffPath({ ...spec, attrition: { rate: 0 }, path: { horizon: 50, step: 7, runs: 2 } }, 1);
    for (const x of p.series) expect(x.effective).toBeCloseTo(20 * 0.88 * 1.1, 10);
    expect(p.series.length).toBe(8);
    expect(p.series[7]!.to).toBe(50);
    expect(p.staffing.steps).toEqual([{ until: 50, servers: 19 }]);
    expect(staffPath({ ...spec, attrition: { rate: 0 }, path: { horizon: 50, step: 7, runs: 2, rounding: 'floor' } }, 1).staffing.steps).toEqual([{ until: 50, servers: 19 }]);
  });

  it('округление: 10,5 человека — round 11, floor 10', () => {
    const half = { kind: STAFF_KIND, positions: 10, attrition: { rate: 0 }, hiring: { mean: 1 }, rampUp: { time: 0 }, overtime: 0.05 } as StaffSpec;
    expect(staffPath({ ...half, path: { horizon: 10, step: 10, runs: 1 } }, 1).staffing.steps).toEqual([{ until: 10, servers: 11 }]);
    expect(staffPath({ ...half, path: { horizon: 10, step: 10, runs: 1, rounding: 'floor' } }, 1).staffing.steps).toEqual([{ until: 10, servers: 10 }]);
  });

  it('округление: floor ≤ round; соседние одинаковые ступени склеены; последняя — на горизонте', () => {
    const r = staffPath(spec, 3);
    const f = staffPath({ ...spec, path: { ...spec.path!, rounding: 'floor' } }, 3);
    const at = (st: Array<{ until: number; servers: number }>, t: number) => st.find((x) => x.until > t)!.servers;
    for (const x of r.series) expect(at(f.staffing.steps, x.from)).toBeLessThanOrEqual(at(r.staffing.steps, x.from));
    for (let i = 1; i < r.staffing.steps.length; i++) expect(r.staffing.steps[i]!.servers).not.toBe(r.staffing.steps[i - 1]!.servers);
    expect(r.staffing.steps.at(-1)!.until).toBe(600);
    expect(r.serversMax).toBe(Math.max(...r.staffing.steps.map((x) => x.servers)));
    expect(rel(r.meanEffective, r.series.reduce((a, x) => a + x.effective, 0) / r.series.length)).toBeLessThan(1e-12);
  });

  it('ступени принимает ядро: serversMean шага = среднее ступеней по окну', () => {
    const p = staffPath({ ...spec, path: { horizon: 600, step: 50, runs: 50 } }, 2);
    const net: NetworkCfg = { nodes: [
      { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 0.2 }, route: 'S' },
      { id: 'S', kind: 'station', servers: p.serversMax, staffing: p.staffing, service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
      { id: 'SINK', kind: 'sink' },
    ] };
    const r = simulate(net, { seed: 1, warmup: 0, horizon: 600 });
    let prev = 0; let area = 0;
    for (const st of p.staffing.steps) { area += (st.until - prev) * st.servers; prev = st.until; }
    expect(r.stations[0]!.serversMean).toBeCloseTo(area / 600, 9);
  });

  it('тот же сид — бит-в-бит; другой — другое', () => {
    const s2 = { ...spec, path: { horizon: 200, step: 10, runs: 20 } };
    expect(JSON.stringify(staffPath(s2, 9))).toBe(JSON.stringify(staffPath(s2, 9)));
    expect(JSON.stringify(staffPath(s2, 10))).not.toBe(JSON.stringify(staffPath(s2, 9)));
  });
});

describe('П7 люди: проверка входа', () => {
  const codes = (x: unknown) => { const v = validateStaff(x); return v.ok ? [] : v.issues.map((i) => `${i.code} ${i.path}`); };
  it('годный вход проходит', () => {
    expect(validateStaff(base({ path: { horizon: 10, step: 1, runs: 3, rounding: 'floor' } })).ok).toBe(true);
    expect(validateStaff({ kind: STAFF_KIND, positions: 1, attrition: { rate: 0 }, hiring: { mean: 0 }, rampUp: { time: 0 } }).ok).toBe(true);
  });
  it('каждое нарушение — свой код и путь', () => {
    expect(codes(5)).toEqual(['E_STAFF_SHAPE /']);
    expect(codes({ ...base(), kind: 'x' })).toEqual(['E_STAFF_SHAPE /kind']);
    expect(codes(base({ positions: 0 }))).toEqual(['E_STAFF_RANGE /positions']);
    expect(codes(base({ positions: 2.5 }))).toEqual(['E_STAFF_RANGE /positions']);
    expect(codes(base({ attrition: { rate: -1 } }))).toEqual(['E_STAFF_RANGE /attrition/rate']);
    expect(codes(base({ hiring: { mean: -1 } }))).toEqual(['E_STAFF_RANGE /hiring/mean']);
    expect(codes(base({ hiring: { mean: 1, cv: -1 } }))).toEqual(['E_STAFF_RANGE /hiring/cv']);
    expect(codes({ ...base(), rampUp: undefined })).toEqual(['E_STAFF_SHAPE /rampUp']);
    expect(codes(base({ rampUp: { time: -1 } }))).toEqual(['E_STAFF_RANGE /rampUp/time']);
    expect(codes(base({ rampUp: { time: 1, shape: 'exp' as never } }))).toEqual(['E_STAFF_RANGE /rampUp/shape']);
    expect(codes(base({ rampUp: { time: 1, start: 1.5 } }))).toEqual(['E_STAFF_RANGE /rampUp/start']);
    expect(codes(base({ absence: { vacation: 1 } }))).toEqual(['E_STAFF_RANGE /absence/vacation', 'E_STAFF_ABSENCE /absence']);
    expect(codes(base({ absence: { vacation: 0.6, sick: 0.5 } }))).toEqual(['E_STAFF_ABSENCE /absence']);
    expect(codes(base({ absence: 3 as never }))).toEqual(['E_STAFF_SHAPE /absence']);
    expect(codes(base({ overtime: -0.1 }))).toEqual(['E_STAFF_RANGE /overtime']);
    expect(codes(base({ path: { horizon: 0, step: 1 } }))).toEqual(['E_STAFF_RANGE /path/horizon']);
    expect(codes(base({ path: { horizon: 10, step: 11 } }))).toEqual(['E_STAFF_RANGE /path/step']);
    expect(codes(base({ path: { horizon: 10, step: 0 } }))).toEqual(['E_STAFF_RANGE /path/step']);
    expect(codes(base({ path: { horizon: 100_001, step: 10 } }))).toEqual(['E_STAFF_GRID /path/step']);
    expect(codes(base({ path: { horizon: 10, step: 1, runs: 0 } }))).toEqual(['E_STAFF_RANGE /path/runs']);
    expect(codes(base({ path: { horizon: 10, step: 1, rounding: 'up' as never } }))).toEqual(['E_STAFF_RANGE /path/rounding']);
    expect(codes({ ...base(), marks: [] })).toEqual(['E_STAFF_SHAPE /marks']);
    expect(codes({ ...base(), marks: { '/positions': { status: 1 } } })).toEqual(['E_STAFF_SHAPE /marks/~1positions']);
    expect(codes({ ...base(), marks: { '/positions': { status: 'замер' } } })).toEqual([]);
  });
});
