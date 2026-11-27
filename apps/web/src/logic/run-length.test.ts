/**
 * Ф51-Б2 — ЗАМЕР блока на живом движке.
 *
 * ── DoD блока (дословно) ─────────────────────────────────────────────────────
 * «На сети с ρ=0.95 автодиагностика требует warmup в разы больше дефолтного и
 *  ГОВОРИТ об этом.» — это надо ЗАМЕРИТЬ и показать ЧИСЛОМ.
 *
 * ── Внешние якоря (ни один замок не сверяет функцию сама с собой) ────────────
 *
 *  · ТЕОРЕМА ДЖЕКСОНА. Тандем M/M/1 в равновесии — произведение независимых
 *    M/M/1, поэтому среднее число в СЕТИ равно n·ρ/(1−ρ). Для 3 станций при
 *    ρ=0.95 это ровно 57.0 — число, которое НИКАК не получено из кода блока.
 *    Против него меряется, где кончается переходный процесс: тест
 *    «ГРУНТ-ЯКОРЬ» показывает, что в момент окончания ДЕФОЛТНОГО прогрева сеть
 *    ещё на 19 % НИЖЕ этого стационара (при SE 2 %, то есть ~9 SE).
 *
 *  · ОТРИЦАТЕЛЬНЫЙ КОНТРОЛЬ на ТОЙ ЖЕ сети при ρ=0.5. Это принципиально: если бы
 *    контроль стоял на перегруженной сети, любой порог бился бы и «диагностика
 *    сработала» ничего не значило бы. Здесь топология, метрика и код те же —
 *    отличается ТОЛЬКО загрузка, и диагностика обязана сказать «прогрева хватает».
 *
 *  · ЗАКОН ЛИТТЛА как внешняя теорема: на дренированной сети L=λW, при ρ→1 на
 *    конечном окне — рвётся. Проверяется, что модуль об этом ГОВОРИТ.
 *
 *  Всё меряется на ПЯТИ сидах: один сид маскирует нечестный допуск.
 */
import { describe, it, expect } from 'vitest';
import { tandemNet, mm1Net, simulate, type NetworkCfg } from '@ops/core';
import { mm1 } from '@ops/analytic';
import {
  diagnoseWarmup, diagnoseWarmupSandbox, sequentialRunLength, batchMeansRunLength,
  seriesToObservable, checkLittle, LITTLE_TOLERANCE, METRIC_DENOMINATOR,
} from './run-length.js';
import { defaultSandboxNet, type SandboxNet } from './sandbox.js';

/** Дефолт прогона тренажёра — то, с чем сравнивает DoD (см. `sandbox-store.ts`). */
const DEFAULT_WARMUP = 1_000;

const SEEDS = [42, 7, 1234, 999, 20_260_805] as const;

/** Тандем из n станций M/M/1, каждая с загрузкой rho. */
function tandem(rho: number, n: number): NetworkCfg {
  return tandemNet(
    { kind: 'exponential', mean: 1 / rho },
    Array.from({ length: n }, () => ({ kind: 'exponential', mean: 1 } as const)),
  );
}

/** Теорема Джексона: L всей цепи = n · ρ/(1−ρ). Внешний якорь. */
function jacksonL(rho: number, n: number): number {
  return n * mm1(rho, 1).L;
}

function median(xs: readonly number[]): number {
  const a = [...xs].sort((p, q) => p - q);
  return a.length % 2 === 1 ? a[(a.length - 1) / 2]! : (a[a.length / 2 - 1]! + a[a.length / 2]!) / 2;
}

/* ═══════════════════════════════════════════════════════════════════════════
   0. свёртка телеметрии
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
   1. DoD: сеть с ρ=0.95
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
    const L = jacksonL(rho, n); // 57.0 — ВНЕШНЕЕ число, не из кода блока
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
    // на границе дефолтного прогрева отставание СИСТЕМАТИЧЕСКОЕ и большое
    expect(atDefault.rel).toBeLessThan(-0.10);
    expect(Math.abs(atDefault.rel / atDefault.se)).toBeGreaterThan(4);
    // а к 2–3 дефолтам оно уже в пределах шума — то есть настоящий разгон
    // кончается ГДЕ-ТО МЕЖДУ 2× и 3× дефолта, и это не «диагностика так решила»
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
    // 1. требует БОЛЬШЕ дефолта на КАЖДОМ сиде
    for (const r of recs) expect(r).toBeGreaterThan(DEFAULT_WARMUP);
    // 2. «в разы» — медиана минимум вдвое, и это согласуется с грунт-якорем выше
    expect(median(recs) / DEFAULT_WARMUP).toBeGreaterThanOrEqual(2);
    // 3. ГОВОРИТ об этом словами, а не молчит
    expect(saidNotEnough).toBe(5);
    // 4. и число «во сколько раз» есть в тексте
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
   2. закон Литтла на конечном окне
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
    // ЗНАК предсказан ВНЕ кода: заявки, ещё сидящие в системе к горизонту, входят
    // в L (время-среднее) и НЕ входят в W (среднее по завершённым). Значит W
    // ЗАНИЖЕН, и λW должен быть МЕНЬШЕ L. Проверяем именно это, а не «абы разошлись».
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
    // знак — ВСЕГДА тот, что предсказан: λW ниже L
    expect(heavy.neg).toBe(5);
    // разрыв монотонно растёт с загрузкой
    expect(Math.abs(heavy.mean)).toBeGreaterThan(Math.abs(mid.mean));
    expect(Math.abs(mid.mean)).toBeGreaterThan(Math.abs(light.mean));
    // и на порядок величины: не «шум чуть шумнее»
    expect(Math.abs(heavy.mean)).toBeGreaterThan(3 * Math.abs(light.mean));
    // на лёгкой сети допуск НЕ пробивается ни разу — гард не «всегда красный»
    expect(light.broke).toBe(0);
    expect(heavy.broke).toBeGreaterThanOrEqual(1);
  }, 120_000);

  it('когда разрыв пробил допуск — текст НАЗЫВАЕТ причину и оба знаменателя числами', () => {
    // сцена выбрана замером выше: ρ=0.99, 4 станции, окно 400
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
   3. последовательная остановка на движке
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
   4. батч-средние на одном длинном прогоне
   ═══════════════════════════════════════════════════════════════════════════ */

describe('Батч-средние на одном длинном прогоне', () => {
  it('поправка растёт по мере того, как бакеты становятся автокоррелированными', () => {
    // ЗАМОК против декорации: если бы поправка была константой «на всякий случай»,
    // она не зависела бы от разрешения ряда. Она зависит: чем мельче бакет, тем
    // сильнее соседи связаны и тем больше врёт наивная s/√n.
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
    // монотонный рост поправки с измельчением бакета
    for (let i = 1; i < infl.length; i++) expect(infl[i]!).toBeGreaterThan(infl[i - 1]!);
    // на мелком бакете наивная формула врёт минимум вдвое
    expect(infl[infl.length - 1]!).toBeGreaterThan(2);
    // на крупном — почти не врёт, и поправка это честно показывает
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
   5. отказы диагностики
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
    // висячее ребро в несуществующий узел — ошибка валидатора, а не предупреждение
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
    // ρ=0.99 на КОРОТКОМ пилоте: разгон заведомо длиннее четверти окна
    const d = diagnoseWarmup(tandem(0.99, 3), { seed: 42, R: 8, horizon: 8_000, configuredWarmup: 1_000 });
    // eslint-disable-next-line no-console
    console.log(
      `[короткий пилот ρ=0.99] вердикт ${d.verdict}, рекомендация ${d.recommendedWarmup.toFixed(0)} ` +
        `из горизонта 8000; ${d.lines[d.lines.length - 1]}`,
    );
    const all = d.lines.join('\n');
    // либо «не вышла на режим», либо «прогрев съедает пилот» — но НЕ бодрое молчание
    expect(all.includes('ГОРИЗОНТ') || all.includes('ВЕРХНЯЯ ГРАНИЦА')).toBe(true);
  }, 120_000);
});
