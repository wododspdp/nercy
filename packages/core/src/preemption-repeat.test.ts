import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { simulate, type NetworkCfg, type RunCfg, type StationCfg } from './sim.js';
import type { Dist } from './dist.js';
import { preemptiveResumeWq, cobhamWq, type PriorityClass } from '@ops/analytic';

/**
 * PREEMPTION WITH RESTART (`preemption: 'repeat'`) and the COST OF AN INTERRUPTION
 * (`preemptionSetup`, metric `preemptLost`).
 *
 * The discipline is preemptive-repeat-IDENTICAL: an interrupted item starts THE SAME amount
 * of work over again. Known answers:
 *   • the high class sees no lower ones under either resume or repeat → Wq_hi = the formula
 *     `preemptiveResumeWq` (M/G/1 of its own class only);
 *   • the lower class is exponential (m), interruptions are Poisson (λ_H): server time per
 *     item under identical = E[(e^{λ_H·S} − 1)/λ_H] = m/(1 − λ_H·m). Hence
 *     ρ = ρ_H + λ_L·m/(1 − λ_H·m) (while for resume and repeat-different — ρ_H + λ_L·m:
 *     the test DISTINGUISHES identical from "a fresh sample");
 *   • the loss `preemptLost` / window = λ_L·(m/(1 − λ_H·m) − m);
 *   • accounting identity: ρ = useful load + preemptLost/window (with the setup penalty too);
 *   • repeat ≥ resume in the lower class's Wq — on every seed.
 *
 * The scene is non-degenerate: the high class is lognormal with cv = 2 (the Wq_hi formula sees E[S²]),
 * the lower one is exponential (otherwise the repeat load formula has no closed form).
 */
const LH = 0.3; const TH = 0.5; const CVH = 2;
const LL = 0.2; const ML = 1.5;
const RHO_USEFUL = LH * TH + LL * ML; // 0.45
const LOST_RATE = LL * (ML / (1 - LH * ML) - ML); // ≈ 0.2455
const RHO_REPEAT = RHO_USEFUL + LOST_RATE; // ≈ 0.6955

const CLASSES: PriorityClass[] = [
  { id: 'hi', lambda: LH, meanService: TH, cv: CVH, priority: 1 },
  { id: 'lo', lambda: LL, meanService: ML, cv: 1, priority: 2 },
];

function scene(
  st: Partial<StationCfg> = {},
  lo: Dist = { kind: 'exponential', mean: ML },
  hi: Dist = { kind: 'lognormal', mean: TH, cv: CVH },
): NetworkCfg {
  return {
    nodes: [
      {
        id: 'SRC', kind: 'source',
        interarrival: { kind: 'exponential', mean: 1 / (LH + LL) },
        route: 'S',
        classes: [
          { id: 'hi', share: LH, priority: 1, service: hi },
          { id: 'lo', share: LL, priority: 2, service: lo },
        ],
      },
      { id: 'S', kind: 'station', servers: 1, service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }], ...st } as StationCfg,
      { id: 'SINK', kind: 'sink' },
    ],
  };
}

const SEEDS = [1, 2, 3, 4, 5];
const HORIZON = 300_000;
const WARM = HORIZON * 0.1;
const WINDOW = HORIZON - WARM;
const runOf = (st: Partial<StationCfg>, seed: number) => simulate(scene(st), { seed, warmup: WARM, horizon: HORIZON }).stations[0]!;
const avg = (xs: number[]): number => xs.reduce((a, b) => a + b, 0) / xs.length;

const RES = SEEDS.map((s) => runOf({ preemption: 'resume' }, s));
const REP = SEEDS.map((s) => runOf({ preemption: 'repeat' }, s));
const SETUP = 0.2;
const REP_SU = SEEDS.map((s) => runOf({ preemption: 'repeat', preemptionSetup: SETUP }, s));
const RES_SU = SEEDS.map((s) => runOf({ preemption: 'resume', preemptionSetup: SETUP }, s));
const fHi = preemptiveResumeWq(CLASSES).classes.find((c) => c.id === 'hi')!.Wq;
const rel = (a: number, b: number): number => Math.abs(a - b) / b;

describe('П2.4 repeat: высокий класс — по формуле M/M/1 с вытесняющим приоритетом', () => {
  const hiRep = avg(REP.map((m) => m.byClass![0]!.Wq));
  const hiRes = avg(RES.map((m) => m.byClass![0]!.Wq));
  it(`Wq_hi: repeat ${hiRep.toFixed(4)}, resume ${hiRes.toFixed(4)}, формула ${fHi.toFixed(4)} (±5%)`, () => {
    expect(rel(hiRep, fHi)).toBeLessThan(0.05);
    expect(rel(hiRes, fHi)).toBeLessThan(0.05);
  });
  it('замок умеет краснеть: невытесняющая формула (Кобхэм) для высокого класса промахивается > 50%', () => {
    const cob = cobhamWq(CLASSES).classes.find((c) => c.id === 'hi')!.Wq;
    expect(rel(hiRep, cob)).toBeGreaterThan(0.5);
  });
});

describe('П2.4 repeat: работа ДЕЙСТВИТЕЛЬНО переделывается (identical, а не новый сэмпл)', () => {
  const rRep = avg(REP.map((m) => m.rho));
  const rRes = avg(RES.map((m) => m.rho));
  it(`ρ repeat ${rRep.toFixed(4)} против формулы ${RHO_REPEAT.toFixed(4)}; resume ${rRes.toFixed(4)} против ${RHO_USEFUL}`, () => {
    expect(Math.abs(rRep - RHO_REPEAT)).toBeLessThan(0.01);
    expect(Math.abs(rRes - RHO_USEFUL)).toBeLessThan(0.01);
  });

  const lost = avg(REP.map((m) => m.preemptLost!)) / WINDOW;
  it(`потеря на перезапусках ${lost.toFixed(4)} в ед. времени против формулы ${LOST_RATE.toFixed(4)} (±4%)`, () => {
    expect(rel(lost, LOST_RATE)).toBeLessThan(0.04);
  });

  it('тождество учёта: ρ = полезная загрузка + потеря/окно (repeat, repeat + переналадка, resume + переналадка)', () => {
    for (const set of [REP, REP_SU, RES_SU]) {
      const r = avg(set.map((m) => m.rho));
      const l = avg(set.map((m) => m.preemptLost!)) / WINDOW;
      expect(Math.abs(r - (RHO_USEFUL + l)), `ρ ${r} vs ${RHO_USEFUL} + ${l}`).toBeLessThan(0.006);
    }
  });

  it('repeat ≥ resume по Wq низшего класса — на КАЖДОМ сиде', () => {
    SEEDS.forEach((_, i) => {
      const a = REP[i]!.byClass![1]!.Wq;
      const b = RES[i]!.byClass![1]!.Wq;
      expect(a, `сид ${SEEDS[i]}: repeat ${a} resume ${b}`).toBeGreaterThan(b);
    });
  });

  it('Σ по классам = served станции: перезапуск не заводит вторую строку ожидания', () => {
    for (const m of REP) expect(m.byClass![0]!.served + m.byClass![1]!.served).toBe(m.served);
  });
});

describe('П2.4 цена прерывания временем (preemptionSetup)', () => {
  it('resume + переналадка: потеря = переналадка × число прерываний (с точностью до краёв окна)', () => {
    for (const m of RES_SU) {
      expect(m.preemptions!).toBeGreaterThan(1_000);
      expect(Math.abs(m.preemptLost! - SETUP * m.preemptions!)).toBeLessThan(SETUP * 5);
    }
  });

  it('у resume без переналадки потеря — 0 работы, а поля в метриках нет вовсе', () => {
    for (const m of RES) expect(Object.prototype.hasOwnProperty.call(m, 'preemptLost')).toBe(false);
    for (const m of REP) expect(Object.prototype.hasOwnProperty.call(m, 'preemptLost')).toBe(true);
  });

  it('переналадка 0 = resume бит-в-бит (кроме самого поля preemptLost = 0)', () => {
    const run: RunCfg = { seed: 11, warmup: 100, horizon: 20_000 };
    const a = simulate(scene({ preemption: 'resume' }), run);
    const b = simulate(scene({ preemption: 'resume', preemptionSetup: 0 }), run);
    for (const s of b.stations) {
      expect(s.preemptLost).toBe(0);
      delete (s as { preemptLost?: number }).preemptLost;
    }
    expect(b).toEqual(a);
  });
});

describe('П2.4 repeat × темп по времени суток: перезапуск умножается ЗАНОВО', () => {
  it('ровная работа 1 × темп 2 = ровная работа 2 без темпа — бит-в-бит', () => {
    const run: RunCfg = { seed: 5, warmup: 100, horizon: 30_000 };
    const det = (mean: number): Dist => ({ kind: 'deterministic', mean });
    // even times for BOTH classes: 0.5·2 === 1 and 1·2 === 2 in IEEE — the scenes must coincide entirely
    const a = simulate(scene({ preemption: 'repeat', servicePace: { period: 24, steps: [{ until: 24, factor: 2 }] } }, det(1), det(0.5)), run);
    const b = simulate(scene({ preemption: 'repeat' }, det(2), det(1)), run);
    expect(a.stations[0]!.preemptions).toBeGreaterThan(100);
    expect(a.stations[0]!.preemptLost).toBeGreaterThan(0);
    expect(a).toEqual(b);
  });
});

describe('П2.4 проверки громкие, на старте', () => {
  const run: RunCfg = { seed: 1, warmup: 0, horizon: 100 };
  it('переналадка без вытеснения — ошибка', () => {
    expect(() => simulate(scene({ preemptionSetup: 1 }), run)).toThrow(/без preemption/);
  });
  it('переналадка < 0 или не число — ошибка', () => {
    expect(() => simulate(scene({ preemption: 'repeat', preemptionSetup: -1 }), run)).toThrow(/≥ 0/);
    expect(() => simulate(scene({ preemption: 'resume', preemptionSetup: Number.NaN }), run)).toThrow(/≥ 0/);
    expect(() => simulate(scene({ preemption: 'resume', preemptionSetup: Number.POSITIVE_INFINITY }), run)).toThrow(/≥ 0/);
  });
  it('repeat на пуле людей — та же граница, что у resume', () => {
    const net = scene({ preemption: 'repeat', staffedBy: 'pool' } as Partial<StationCfg>);
    (net as { resources?: unknown }).resources = [{ id: 'p', skills: { S: 1 } }];
    expect(() => simulate(net, run)).toThrow(/пулом исполнителей/);
  });
});

describe('П2.4 сеть с resume без нового поля — отпечаток прежний', () => {
  /** the sha was taken from the engine before `repeat` was added, on this same scene — by direct comparison with the old module. */
  const fp = (r: unknown): string => createHash('sha256').update(JSON.stringify(r)).digest('hex');
  it('resume, 2 класса, seed 4242', () => {
    expect(fp(simulate(scene({ preemption: 'resume' }), { seed: 4242, warmup: 500, horizon: 20_000 })))
      .toBe('91eaf72d63c5b4f9b01ee6c5f7078de5409e1c4470e75ff83a6058fe3ccd7235');
  });
});
