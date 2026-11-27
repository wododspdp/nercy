/**
 * Calibration against a measurement. The judge is a KNOWN truth: the measurement is taken from the same model at τ* = 1.0
 * on different random numbers. The assumption τ is fitted within its range; the measurement is not touched;
 * the search never leaves the range — if nothing in the range matches, the answer is "mismatch, hit the bound".
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { simulate, type RunResult } from '@ops/core';
import { calibrate, freeParams, metricOf, parseCalibration, type RunReps } from './calibration.js';
import { exportSandbox, importSandbox, hashableNet, toNetworkCfg, SANDBOX_SINK, type SandboxNet } from './sandbox.js';

const R = 8;
const run: RunReps = async (net) => {
  const cfg = toNetworkCfg(net);
  const reps: RunResult[] = [];
  // the same random numbers at every search step: seed and replication number are fixed
  for (let r = 0; r < R; r++) reps.push(simulate(cfg, { seed: 20261106, replication: r, warmup: 500, horizon: 20500 }));
  return reps;
};

/*
 * The "measurement" is the same model at a KNOWN τ* = 1.0 but on DIFFERENT random numbers (seed 999, like
 * an independent log). The M/M/1 formula cannot be used here: the sandbox source is a lognormal
 * stream (G/G/1), and "τ = 1.0 from the formula" would match the model only by chance (in a live run
 * the model at τ = 0.6 gives Wq 0.17, while the M/M/1 formula gives 0.257).
 */
const TRUE_TAU = 1.0;
let TARGET = NaN;
beforeAll(async () => {
  const cfg = toNetworkCfg({ ...net(), stations: [{ ...net().stations[0]!, serviceMean: TRUE_TAU }] });
  let s = 0;
  for (let r = 0; r < R; r++) s += simulate(cfg, { seed: 999, replication: r, warmup: 500, horizon: 20500 }).stations[0]!.Wq;
  TARGET = s / R;
});

function net(lo = 0.5, hi = 1.5, tag: 'assumed' | 'measured' = 'assumed'): SandboxNet {
  return {
    source: { lambda: 0.5, cv: 1 },
    stations: [{ id: 'S', serviceMean: 0.6, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
    params: { 'S.serviceMean': { tag, lo, hi, source: 'со слов старшего' } },
    calibration: [{ metric: 'S.wq', target: Number.isFinite(TARGET) ? TARGET : 1, tol: 0.02, source: 'замер журнала, 3 мес.' }],
  };
}

describe('У11: калибровка по замеру', () => {
  it('замер той же модели при τ* = 1.0 (другие случайные числа) → калибровка находит τ ≈ 1.0 в вилке; база и подгонка в отчёте', async () => {
    const rep = await calibrate(net(), run);
    expect(rep.status).toBe('matched');
    const p = rep.params[0]!;
    expect(p.base).toBe(0.6);
    expect(Math.abs(p.fitted - TRUE_TAU)).toBeLessThan(0.06);
    expect(p.atBound).toBeNull();
    const t = rep.targets[0]!;
    expect(t.base.mean).toBeLessThan(TARGET / 2); // at τ = 0.6 the model is far from the measurement
    expect(t.matched).toBe(true);
    expect(rep.net!.stations[0]!.serviceMean).toBe(p.fitted);
    expect(rep.net!.params!['S.serviceMean']!.source).toMatch(/подогнано калибровкой к S\.wq=/);
    expect(rep.net!.params!['S.serviceMean']!.tag).toBe('assumed');
  });

  it('вилка не дотягивает до замера — «расхождение», τ упёрся в верхний край и НЕ вышел за него', async () => {
    const rep = await calibrate(net(0.5, 0.8), run);
    expect(rep.status).toBe('partial');
    expect(rep.params[0]!.fitted).toBe(0.8);
    expect(rep.params[0]!.atBound).toBe('hi');
    expect(rep.targets[0]!.matched).toBe(false);
  });

  it('замер не подгоняется: число с меткой «замер» — отказ «подгонять нечего»', async () => {
    const rep = await calibrate(net(0.5, 1.5, 'measured'), run);
    expect(rep.status).toBe('refused');
    expect(rep.reason).toMatch(/подгонять нечего/);
    expect(freeParams(net(0.5, 1.5, 'measured'))).toEqual([]);
  });

  it('опечатка в станции цели — отказ до поиска; без целей — отказ', async () => {
    const typo = net(); typo.calibration = [{ metric: 'X.wq', target: 1 }];
    expect((await calibrate(typo, run)).reason).toMatch(/«X\.wq» не найден/);
    const none = net(); delete none.calibration;
    expect((await calibrate(none, run)).reason).toMatch(/целей калибровки нет/);
  });

  it('бюджет прогонов соблюдается; один и тот же вход — тот же результат (общие случайные числа)', async () => {
    const a = await calibrate(net(), run, { budget: 6 });
    expect(a.evals).toBeLessThanOrEqual(6);
    const b = await calibrate(net(), run, { budget: 6 });
    expect(b.params[0]!.fitted).toBe(a.params[0]!.fitted);
  });

  it('цели калибровки: импорт/экспорт без потерь, битые названы; в хэш плана не входят', () => {
    const n = net();
    expect(importSandbox(exportSandbox(n)).net.calibration).toEqual(n.calibration);
    const w: string[] = [];
    expect(parseCalibration([{ metric: 'S.speed', target: 1 }, { metric: 'leadP95', target: 'x' }, { metric: 'leadP95', target: 9, tol: 0.5 }], w)).toEqual([{ metric: 'leadP95', target: 9, tol: 0.5 }]);
    expect(w).toHaveLength(2);
    const other = net(); other.calibration = [{ metric: 'leadP95', target: 3 }];
    expect(JSON.stringify(hashableNet(other))).toBe(JSON.stringify(hashableNet(net())));
  });

  it('ревью HIGH: приборы — целые и строго в вилке; нецелая вилка без целого — не подгоняется, сказано', async () => {
    const srv = (lo: number, hi: number): SandboxNet => ({
      source: { lambda: 1.5, cv: 1 },
      stations: [{ id: 'S', serviceMean: 1, serviceCv: 1, servers: 2, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
      params: { 'S.servers': { tag: 'assumed', lo, hi } },
      calibration: [{ metric: 'S.rho', target: 0.2, tol: 0.01 }],
    });
    const none = await calibrate(srv(1.2, 1.4), run);
    expect(none.status).toBe('refused');
    expect(none.warnings!.join(' ')).toMatch(/нет ни одного целого числа приборов/);
    const rep = await calibrate(srv(1.6, 3.4), run);
    const fitted = rep.params[0]!.fitted;
    expect(Number.isInteger(fitted)).toBe(true);
    expect(fitted).toBeGreaterThanOrEqual(2);
    expect(fitted).toBeLessThanOrEqual(3);
  });

  it('ревью MED: R < 5 — предупреждение, что «совпало» почти ничего не значит', async () => {
    const run2: RunReps = async (n) => (await run(n)).slice(0, 2);
    const rep = await calibrate(net(), run2, { budget: 4 });
    expect(rep.warnings!.join(' ')).toMatch(/репликаций 2 — 95% ДИ очень широк/);
  });

  it('ревью MED: показатель не определён (ρ станции общего пула) — отказ с причиной, бюджет не сжигается', async () => {
    const pool: SandboxNet = {
      source: { lambda: 0.5, cv: 1 },
      stations: [
        { id: 'A', serviceMean: 0.6, serviceCv: 1, servers: 1, staffedBy: 'pool', out: [{ to: 'B', prob: 1 }] },
        { id: 'B', serviceMean: 0.6, serviceCv: 1, servers: 1, staffedBy: 'pool', out: [{ to: SANDBOX_SINK, prob: 1 }] },
      ],
      resources: [{ id: 'R1', skills: { A: 1, B: 1 } }, { id: 'R2', skills: { A: 1, B: 1 } }],
      params: { 'A.serviceMean': { tag: 'assumed', lo: 0.3, hi: 1 } },
      calibration: [{ metric: 'A.rho', target: 0.5 }],
    };
    const rep = await calibrate(pool, run);
    expect(rep.status).toBe('refused');
    expect(rep.reason).toMatch(/«A\.rho» в этой модели не определён/);
    expect(rep.evals).toBe(0);
  });

  it('ревью MED: совпавшая цель не теряется ради другой (сначала больше совпавших, потом ошибка)', async () => {
    // a deterministic "model": p50 = 10τ, p95 = 50τ; p50 matches for τ ∈ [0.9; 1.1], p95 = 100 is unreachable without losing p50
    const fake: RunReps = async (n) => {
      const tau = n.stations[0]!.serviceMean;
      return Array.from({ length: 6 }, () => ({ leadP50: 10 * tau, leadP95: 50 * tau, throughput: 0, stations: [] }) as unknown as RunResult);
    };
    const two: SandboxNet = { ...net(), calibration: [{ metric: 'leadP50', target: 10, tol: 1 }, { metric: 'leadP95', target: 100 }] };
    two.stations = [{ ...two.stations[0]!, serviceMean: 1 }];
    const rep = await calibrate(two, fake);
    expect(rep.targets[0]!.matched).toBe(true);
    expect(rep.status).toBe('partial');
  });

  it('показатели: leadP95, throughput, rho станции читаются из репликации', async () => {
    const [r0] = await run(net());
    expect(metricOf(r0!, 'leadP95')).toBe(r0!.leadP95);
    expect(metricOf(r0!, 'throughput')).toBe(r0!.throughput);
    expect(metricOf(r0!, 'S.rho')).toBe(r0!.stations[0]!.rho);
  });
});
