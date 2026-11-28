/**
 * MEASUREMENT of run-length diagnostics on the live engine.
 *
 * ── The requirement ──────────────────────────────────────────────────────────
 * "On a network with ρ=0.95 the auto-diagnostics requires a warm-up several times the default and
 *  SAYS so." — this must be MEASURED and shown as a NUMBER.
 *
 * ── External anchors (no lock compares a function with itself) ───────────────
 *
 *  · JACKSON'S THEOREM. A tandem of M/M/1 in equilibrium is a product of independent
 *    M/M/1, so the mean number in the NETWORK equals n·ρ/(1−ρ). For 3 stations at
 *    ρ=0.95 this is exactly 57.0 — a number in NO way obtained from the code under test.
 *    Against it we measure where the transient ends: the
 *    "GROUND ANCHOR" test shows that at the end of the DEFAULT warm-up the network
 *    is still 19 % BELOW this steady state (with SE 2 %, i.e. ~9 SE).
 *
 *  · A NEGATIVE CONTROL on THE SAME network at ρ=0.5. This is essential: if
 *    the control stood on an overloaded network, any threshold would trip and "the diagnostics
 *    fired" would mean nothing. Here the topology, the metric and the code are the same —
 *    ONLY the utilization differs, and the diagnostics must say "the warm-up is enough".
 *
 *  · LITTLE'S LAW as an external theorem: on a drained network L=λW; at ρ→1 on
 *    a finite window it breaks. We check that the module SAYS so.
 *
 *  Everything is measured on FIVE seeds: a single seed masks a dishonest tolerance.
 */
import { describe, it, expect } from 'vitest';
import { tandemNet, mm1Net, simulate, type NetworkCfg } from '@ops/core';
import { mm1 } from '@ops/analytic';
import {
  diagnoseWarmup, diagnoseWarmupSandbox, sequentialRunLength, batchMeansRunLength,
  seriesToObservable, checkLittle, LITTLE_TOLERANCE, METRIC_DENOMINATOR,
} from './run-length.js';
import { defaultSandboxNet, type SandboxNet } from './sandbox.js';

/** The trainer's default run — what the requirement compares against (see `sandbox-store.ts`). */
const DEFAULT_WARMUP = 1_000;

const SEEDS = [42, 7, 1234, 999, 20_260_805] as const;

/** A tandem of n M/M/1 stations, each with utilization rho. */
function tandem(rho: number, n: number): NetworkCfg {
  return tandemNet(
    { kind: 'exponential', mean: 1 / rho },
    Array.from({ length: n }, () => ({ kind: 'exponential', mean: 1 } as const)),
  );
}

/** Jackson's theorem: L of the whole chain = n · ρ/(1−ρ). An external anchor. */
function jacksonL(rho: number, n: number): number {
  return n * mm1(rho, 1).L;
}

function median(xs: readonly number[]): number {
  const a = [...xs].sort((p, q) => p - q);
  return a.length % 2 === 1 ? a[(a.length - 1) / 2]! : (a[a.length / 2 - 1]! + a[a.length / 2]!) / 2;
}

/* ═══════════════════════════════════════════════════════════════════════════
   0. folding the telemetry
   ═══════════════════════════════════════════════════════════════════════════ */

describe('seriesToObservable', () => {
  it('складывает станции внутри бакета и сортирует по времени', () => {
    const pts = [
      { t: 10, dt: 10, node: 'B', qLen: 1, busy: 0.5 },
      { t: 0, dt: 10, node: 'A', qLen: 2, busy: 0.9 },
      { t: 10, dt: 10, node: 'A', qLen: 3, busy: 0.8 },
      { t: 0, dt: 10, node: 'B', qLen: 4, busy: 0.1 },
    ] as never;
    const sys = seriesToObservable(pts, 'inSystem');
    expect(sys.t).toEqual([0, 10]);
    expect(sys.y[0]).toBeCloseTo(2 + 0.9 + 4 + 0.1, 10);
    expect(sys.y[1]).toBeCloseTo(3 + 0.8 + 1 + 0.5, 10);
    const q = seriesToObservable(pts, 'queue');
    expect(q.y).toEqual([6, 4]);
  });

  it('пустая телеметрия — пустой ряд, а не падение', () => {
    expect(seriesToObservable([], 'inSystem')).toEqual({ t: [], y: [] });
  });
});

/* ═══════════════════════════════════════════════════════════════════════════
   1. the requirement: a network with ρ=0.95
   ═══════════════════════════════════════════════════════════════════════════ */

describe('DoD Ф51-Б2: сеть с ρ=0.95', () => {
  it('ГРУНТ-ЯКОРЬ (Джексон) — в конце ДЕФОЛТНОГО прогрева сеть ещё далеко под стационаром', () => {
    const rho = 0.95;
    const n = 3;
    const horizon = 8_000;
    const bucket = 250;
    const R = 200;
    const net = tandem(rho, n);
    const points = horizon / bucket;
    const acc = new Array<number>(points).fill(0);
    const acc2 = new Array<number>(points).fill(0);
    for (let r = 0; r < R; r++) {
      const res = simulate(net, { seed: 777, replication: r, warmup: 0, horizon, telemetry: { bucket } });
      const { y } = seriesToObservable(res.series ?? [], 'inSystem');
      for (let i = 0; i < Math.min(points, y.length); i++) {
        acc[i]! += y[i]!;
        acc2[i]! += y[i]! * y[i]!;
      }
    }
    const L = jacksonL(rho, n); // 57.0 — an EXTERNAL number, not from the code under test
    expect(L).toBeCloseTo(57, 6);
    const at = (t: number): { rel: number; se: number } => {
      const i = t / bucket;
      const m = acc[i]! / R;
      const se = Math.sqrt(Math.max(0, acc2[i]! / R - m * m) / R);
      return { rel: m / L - 1, se: se / L };
    };
    const atDefault = at(DEFAULT_WARMUP);
    const atTwice = at(2 * DEFAULT_WARMUP);
    const atThrice = at(3 * DEFAULT_WARMUP);
    // eslint-disable-next-line no-console
    console.log(
      `[грунт-якорь Джексон L=${L.toFixed(1)}, R=${R}] на t=${DEFAULT_WARMUP} сеть на ` +
        `${(atDefault.rel * 100).toFixed(1)} % ± ${(atDefault.se * 100).toFixed(1)} ниже стационара ` +
        `(${Math.abs(atDefault.rel / atDefault.se).toFixed(1)} SE); ` +
        `на t=${2 * DEFAULT_WARMUP}: ${(atTwice.rel * 100).toFixed(1)} % ± ${(atTwice.se * 100).toFixed(1)}; ` +
        `на t=${3 * DEFAULT_WARMUP}: ${(atThrice.rel * 100).toFixed(1)} % ± ${(atThrice.se * 100).toFixed(1)}`,
    );
    // at the boundary of the default warm-up the lag is SYSTEMATIC and large
    expect(atDefault.rel).toBeLessThan(-0.10);
    expect(Math.abs(atDefault.rel / atDefault.se)).toBeGreaterThan(4);
    // and by 2–3 defaults it is already within the noise — i.e. the real ramp-up
    // ends SOMEWHERE BETWEEN 2× and 3× the default, and this is not "the diagnostics decided so"
    expect(Math.abs(atThrice.rel)).toBeLessThan(Math.abs(atDefault.rel) / 2);
  }, 120_000);

  it('ДИАГНОСТИКА ТРЕБУЕТ БОЛЬШЕ дефолта и ГОВОРИТ об этом — 5 сидов', () => {
    const net = tandem(0.95, 3);
    const recs: number[] = [];
    const ratios: number[] = [];
    let saidNotEnough = 0;
    for (const seed of SEEDS) {
      const d = diagnoseWarmup(net, { seed, R: 16, horizon: 30_000, configuredWarmup: DEFAULT_WARMUP });
      recs.push(d.recommendedWarmup);
      ratios.push(d.advice.ratio);
      if (!d.advice.enough && d.advice.text.includes('НЕ ХВАТАЕТ')) saidNotEnough++;
    }
    // eslint-disable-next-line no-console
    console.log(
      `[DoD ρ=0.95] рекомендация по 5 сидам: ${recs.map((x) => Math.round(x)).join(', ')} ` +
        `при дефолте ${DEFAULT_WARMUP}; медиана ${median(recs).toFixed(0)} = ` +
        `${(median(recs) / DEFAULT_WARMUP).toFixed(1)}× дефолта; ` +
        `сказала «НЕ ХВАТАЕТ» в ${saidNotEnough}/5 сидов`,
    );
    // 1. requires MORE than the default on EVERY seed
    for (const r of recs) expect(r).toBeGreaterThan(DEFAULT_WARMUP);
    // 2. "several times" — the median is at least double, consistent with the ground anchor above
    expect(median(recs) / DEFAULT_WARMUP).toBeGreaterThanOrEqual(2);
    // 3. SAYS so in words instead of keeping silent
    expect(saidNotEnough).toBe(5);
    // 4. and the "how many times" number is in the text
    const d0 = diagnoseWarmup(net, { seed: SEEDS[0], R: 16, horizon: 30_000, configuredWarmup: DEFAULT_WARMUP });
    expect(d0.advice.text).toContain(d0.advice.ratio.toFixed(1));
    expect(d0.lines.join('\n')).toContain('СМЕЩЕНИЕ');
  }, 300_000);

  it('ОТРИЦАТЕЛЬНЫЙ КОНТРОЛЬ ρ=0.5 — ТА ЖЕ сеть, тот же код: «прогрева хватает»', () => {
    const net = tandem(0.5, 3);
    const recs: number[] = [];
    let saidEnough = 0;
    for (const seed of SEEDS) {
      const d = diagnoseWarmup(net, { seed, R: 16, horizon: 12_000, configuredWarmup: DEFAULT_WARMUP });
      recs.push(d.recommendedWarmup);
      if (d.advice.enough && d.advice.text.includes('хватает')) saidEnough++;
    }
    // eslint-disable-next-line no-console
    console.log(
      `[контроль ρ=0.5] рекомендация по 5 сидам: ${recs.map((x) => Math.round(x)).join(', ')} ` +
        `при дефолте ${DEFAULT_WARMUP}; сказала «хватает» в ${saidEnough}/5`,
    );
    for (const r of recs) expect(r).toBeLessThan(DEFAULT_WARMUP);
    expect(saidEnough).toBe(5);
  }, 120_000);

  it('РАЗЛИЧАЮЩАЯ СИЛА числом: во сколько раз ρ=0.95 требовательнее ρ=0.5', () => {
    const hi: number[] = [];
    const lo: number[] = [];
    for (const seed of SEEDS) {
      hi.push(diagnoseWarmup(tandem(0.95, 3), { seed, R: 16, horizon: 30_000, configuredWarmup: DEFAULT_WARMUP })
        .recommendedWarmup);
      lo.push(diagnoseWarmup(tandem(0.5, 3), { seed, R: 16, horizon: 12_000, configuredWarmup: DEFAULT_WARMUP })
        .recommendedWarmup);
    }
    const ratio = median(hi) / Math.max(median(lo), 1e-9);
    // eslint-disable-next-line no-console
    console.log(
      `[различающая сила] медиана ρ=0.95 ${median(hi).toFixed(0)} против ρ=0.5 ${median(lo).toFixed(0)} — ` +
        `в ${ratio.toFixed(0)} раз. Диагностика не «всегда требует больше»: на лёгкой сети она молчит.`,
    );
    expect(ratio).toBeGreaterThan(5);
  }, 300_000);
});

/* ═══════════════════════════════════════════════════════════════════════════
   2. Little's law on a finite window
   ═══════════════════════════════════════════════════════════════════════════ */

describe('Закон Литтла: сходится на дренированной, рвётся при ρ→1', () => {
  it('ρ=0.5 — L=λW держится, и это сказано', () => {
    const r = simulate(mm1Net({ kind: 'exponential', mean: 2 }, { kind: 'exponential', mean: 1 }), {
      seed: 42, replication: 0, warmup: 1_000, horizon: 40_000,
    });
    const c = checkLittle(r);
    // eslint-disable-next-line no-console
    console.log(`[Литтл ρ=0.5] L=${c.L.toFixed(3)} λW=${c.lambdaW.toFixed(3)} разрыв ${(c.gap * 100).toFixed(2)} %`);
    expect(c.holds).toBe(true);
    expect(Math.abs(c.gap)).toBeLessThanOrEqual(LITTLE_TOLERANCE);
    expect(c.text).toContain('дренируется');
  });

  it('разрыв растёт с загрузкой и ВСЕГДА в сторону, которую предсказывает теория', () => {
    // THE SIGN is predicted OUTSIDE the code: jobs still in the system at the horizon are included
    // in L (the time average) and NOT included in W (the average over completed ones). So W
    // is UNDERSTATED and λW must be LESS than L. We check exactly this, not "they differ somehow".
    const scene = (rho: number, n: number, H: number): { mean: number; broke: number; neg: number } => {
      const gaps: number[] = [];
      let broke = 0;
      for (const seed of SEEDS) {
        const c = checkLittle(simulate(tandem(rho, n), { seed, replication: 0, warmup: 0, horizon: H }));
        gaps.push(c.gap);
        if (!c.holds) broke++;
      }
      return {
        mean: gaps.reduce((a, b) => a + b, 0) / gaps.length,
        broke,
        neg: gaps.filter((g) => g < 0).length,
      };
    };
    const light = scene(0.5, 6, 600);
    const mid = scene(0.8, 6, 600);
    const heavy = scene(0.99, 6, 600);
    // eslint-disable-next-line no-console
    console.log(
      `[Литтл, лестница по загрузке, окно 600, 6 станций, 5 сидов] ` +
        `ρ=0.5: ${(light.mean * 100).toFixed(1)} % | ρ=0.8: ${(mid.mean * 100).toFixed(1)} % | ` +
        `ρ=0.99: ${(heavy.mean * 100).toFixed(1)} % (превысил допуск ` +
        `${(LITTLE_TOLERANCE * 100).toFixed(0)} % в ${heavy.broke}/5 сидов против ${light.broke}/5 на лёгкой)`,
    );
    // the sign is ALWAYS the predicted one: λW is below L
    expect(heavy.neg).toBe(5);
    // the gap grows monotonically with utilization
    expect(Math.abs(heavy.mean)).toBeGreaterThan(Math.abs(mid.mean));
    expect(Math.abs(mid.mean)).toBeGreaterThan(Math.abs(light.mean));
    // and by an order of magnitude: not "the noise is slightly noisier"
    expect(Math.abs(heavy.mean)).toBeGreaterThan(3 * Math.abs(light.mean));
    // on a light network the tolerance is NOT broken even once — the guard is not "always red"
    expect(light.broke).toBe(0);
    expect(heavy.broke).toBeGreaterThanOrEqual(1);
  }, 120_000);

  it('когда разрыв пробил допуск — текст НАЗЫВАЕТ причину и оба знаменателя числами', () => {
    // the scene is chosen by the measurement above: ρ=0.99, 4 stations, window 400
    let broken: ReturnType<typeof checkLittle> | null = null;
    for (const seed of SEEDS) {
      const c = checkLittle(simulate(tandem(0.99, 4), { seed, replication: 0, warmup: 0, horizon: 400 }));
      if (!c.holds) { broken = c; break; }
    }
    expect(broken).not.toBeNull();
    expect(broken!.text).toContain('ЛИТТЛ НЕ СХОДИТСЯ');
    expect(broken!.text).toContain('ЗАВЕРШЁННЫМ');
    expect(broken!.text).toContain('дренирован');
    expect(broken!.text).toContain(String(broken!.completed));
    expect(broken!.text).toContain(String(broken!.arrived));
  }, 60_000);
});

/* ═══════════════════════════════════════════════════════════════════════════
   3. sequential stopping on the engine
   ═══════════════════════════════════════════════════════════════════════════ */

describe('Последовательная остановка на движке', () => {
  it('ОСТАНАВЛИВАЕТСЯ по достигнутой полуширине — и делает ровно R прогонов', () => {
    const r = sequentialRunLength(tandem(0.6, 2), {
      seed: 42, warmup: 1_000, horizon: 12_000, metric: 'leadMean', targetRelative: 0.05, maxR: 100,
    });
    // eslint-disable-next-line no-console
    console.log(
      `[последовательная] R=${r.R}, среднее ${r.mean.toFixed(3)}, полуширина ±${r.halfWidth.toFixed(3)} ` +
        `(${(r.relative * 100).toFixed(2)} % при цели 5 %)`,
    );
    expect(r.achieved).toBe(true);
    expect(r.relative).toBeLessThanOrEqual(0.05);
    expect(r.runs).toBe(r.R);
    expect(r.R).toBeLessThan(100);
    expect(r.lines.join('\n')).toContain(METRIC_DENOMINATOR.leadMean);
  }, 120_000);

  it('ЧЕСТНЫЙ ОТКАЗ на недостижимой точности: «не достигнута за R=…», а не тихое среднее', () => {
    const r = sequentialRunLength(tandem(0.95, 2), {
      seed: 42, warmup: 2_000, horizon: 12_000, metric: 'leadP95', targetRelative: 0.001, maxR: 25,
    });
    // eslint-disable-next-line no-console
    console.log(
      `[отказ на движке] R=${r.R}, среднее ${r.mean.toFixed(2)}, полуширина ±${r.halfWidth.toFixed(2)} ` +
        `(${(r.relative * 100).toFixed(1)} % при цели 0.1 %), нужно ≈${r.projectedR} репликаций`,
    );
    expect(r.achieved).toBe(false);
    expect(r.R).toBe(25);
    expect(r.refusal).toBeDefined();
    expect(r.refusal!).toContain('НЕ ДОСТИГНУТА');
    expect(r.projectedR).not.toBeNull();
    expect(r.projectedR!).toBeGreaterThan(25);
    expect(r.lines.join('\n')).toContain('Сравнивать варианты по нему нельзя');
  }, 120_000);

  it('ТА ЖЕ сеть с достижимой целью — отказа НЕТ (контроль: отказ не «всегда»)', () => {
    const r = sequentialRunLength(tandem(0.95, 2), {
      seed: 42, warmup: 2_000, horizon: 12_000, metric: 'leadP95', targetRelative: 0.25, maxR: 25,
    });
    expect(r.achieved).toBe(true);
    expect(r.refusal).toBeUndefined();
    expect(r.R).toBeLessThan(25);
  }, 120_000);

  it('знаменатель метрики назван вслух в отчёте', () => {
    expect(METRIC_DENOMINATOR.leadP95).toContain('ЗАВЕРШЁННЫМ');
    expect(METRIC_DENOMINATOR.Lsystem).toContain('время-среднее');
    const r = sequentialRunLength(tandem(0.6, 1), {
      seed: 1, warmup: 500, horizon: 4_000, metric: 'leadP95', targetRelative: 0.5, maxR: 10,
    });
    expect(r.denominator).toContain('граница, а не мера');
  }, 60_000);
});

/* ═══════════════════════════════════════════════════════════════════════════
   4. batch means on one long run
   ═══════════════════════════════════════════════════════════════════════════ */

describe('Батч-средние на одном длинном прогоне', () => {
  it('поправка растёт по мере того, как бакеты становятся автокоррелированными', () => {
    // A LOCK against decoration: if the correction were a "just in case" constant,
    // it would not depend on the resolution of the series. It does: the finer the bucket, the
    // more strongly neighbours are correlated and the more the naive s/√n lies.
    const rows: string[] = [];
    const infl: number[] = [];
    for (const points of [400, 1_000, 2_000, 4_000]) {
      const r = batchMeansRunLength(tandem(0.8, 2), { seed: 42, warmup: 2_000, horizon: 60_000, points });
      infl.push(r.batch.inflation);
      rows.push(
        `бакет ${r.bucket.toFixed(0)}: поправка ×${r.batch.inflation.toFixed(2)} ` +
          `(r₁ сырого ${r.batch.lag1Raw.toFixed(2)}, батч ${r.batch.batchesPerCorrTime.toFixed(0)}× t_corr)`,
      );
      expect(r.batch.batches).toBe(20);
    }
    // eslint-disable-next-line no-console
    console.log(`[батч-средние на движке, тандем ρ=0.8] ${rows.join(' | ')}`);
    // the correction grows monotonically as the bucket gets finer
    for (let i = 1; i < infl.length; i++) expect(infl[i]!).toBeGreaterThan(infl[i - 1]!);
    // on a fine bucket the naive formula is off at least twofold
    expect(infl[infl.length - 1]!).toBeGreaterThan(2);
    // on a coarse one it is almost right, and the correction shows that honestly
    expect(infl[0]!).toBeLessThan(1.2);
    const one = batchMeansRunLength(tandem(0.8, 2), { seed: 42, warmup: 2_000, horizon: 60_000, points: 2_000 });
    expect(one.lines.join('\n')).toContain('время-среднее');
  }, 300_000);

  it('короткое окно — ОТКАЗ с числом, а не интервал из воздуха', () => {
    const r = batchMeansRunLength(tandem(0.6, 1), { seed: 42, warmup: 0, horizon: 1_000, points: 100 });
    expect(r.batch.batches).toBe(0);
    expect(r.batch.warning).toBeDefined();
  });

  it('пустое окно — отказ, а не деление на ноль', () => {
    const r = batchMeansRunLength(tandem(0.6, 1), { seed: 42, warmup: 5_000, horizon: 5_000 });
    expect(r.refusal).toBeDefined();
    expect(r.lines[0]).toContain('⛔');
  });
});

/* ═══════════════════════════════════════════════════════════════════════════
   5. diagnostics refusals
   ═══════════════════════════════════════════════════════════════════════════ */

describe('Отказы диагностики', () => {
  it('нулевой горизонт — отказ с текстом, а не NaN на экране', () => {
    const d = diagnoseWarmup(tandem(0.5, 1), { seed: 1, R: 2, horizon: 0, configuredWarmup: 1_000 });
    expect(d.refusal).toBeDefined();
    expect(d.lines[0]).toContain('⛔');
    expect(d.verdict).toBe('too-short');
  });

  it('невалидная сеть конструктора — отказ ВАЛИДАТОРА, а не падение движка', () => {
    const net: SandboxNet = defaultSandboxNet();
    // a dangling edge to a non-existent node is a validator error, not a warning
    const st = net.stations[0]!;
    (st as { out: Array<{ to: string; prob: number }> }).out = [{ to: 'НЕТ-ТАКОГО', prob: 1 }];
    const d = diagnoseWarmupSandbox(net, { seed: 1, R: 2, horizon: 5_000, configuredWarmup: 1_000 });
    expect(d.refusal).toBeDefined();
    expect(d.refusal!).toContain('невалидна');
  });

  it('валидная сеть конструктора проходит — отказ не «всегда»', () => {
    const d = diagnoseWarmupSandbox(defaultSandboxNet(), {
      seed: 1, R: 4, horizon: 8_000, configuredWarmup: 1_000,
    });
    expect(d.refusal).toBeUndefined();
    expect(d.lines.length).toBeGreaterThan(3);
    expect(d.observable).toContain('время-среднее');
  }, 60_000);

  it('предупреждает, когда рекомендованный прогрев съедает пилот', () => {
    // ρ=0.99 on a SHORT pilot: the ramp-up is certainly longer than a quarter of the window
    const d = diagnoseWarmup(tandem(0.99, 3), { seed: 42, R: 8, horizon: 8_000, configuredWarmup: 1_000 });
    // eslint-disable-next-line no-console
    console.log(
      `[короткий пилот ρ=0.99] вердикт ${d.verdict}, рекомендация ${d.recommendedWarmup.toFixed(0)} ` +
        `из горизонта 8000; ${d.lines[d.lines.length - 1]}`,
    );
    const all = d.lines.join('\n');
    // either "did not reach steady state" or "the warm-up eats the pilot" — but NOT cheerful silence
    expect(all.includes('ГОРИЗОНТ') || all.includes('ВЕРХНЯЯ ГРАНИЦА')).toBe(true);
  }, 120_000);
});
