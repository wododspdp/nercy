import { describe, it, expect } from 'vitest';
import {
  chiSquareQuantile, chiSquareCdf, poissonRateCi, estimateArrivalRate, estimateServiceTime,
  estimateCvCi, bootstrapCi, interarrivals,
  checkStationarity, checkBurstiness, checkCensoring, checkThinData,
} from './inference.js';

/**
 * Локальный ГСЧ: `@ops/analytic` не может импортировать `@ops/core` (core зависит
 * от analytic — вышел бы цикл). mulberry32 повторён здесь ТОЛЬКО для тестов.
 */
function rng32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Экспоненциальная выборка с ИЗВЕСТНОЙ интенсивностью — истина генератора. */
function expSample(rng: () => number, rate: number): number {
  return -Math.log(1 - rng()) / rate;
}

/** Пуассоновский поток на окне [0,T): моменты поступления. */
function poissonArrivals(rng: () => number, lambda: number, T: number): number[] {
  const out: number[] = [];
  let t = expSample(rng, lambda);
  while (t < T) {
    out.push(t);
    t += expSample(rng, lambda);
  }
  return out;
}

/* ─────────────── А. Внешние якоря: сверка с таблицами, не с собой ─────────────── */

describe('χ² и точный пуассоновский интервал — против справочных значений', () => {
  it('квантили χ² совпадают с таблицей', () => {
    // классические табличные значения (двусторонние 95%)
    expect(chiSquareQuantile(0.975, 2)).toBeCloseTo(7.3778, 3);
    expect(chiSquareQuantile(0.025, 20)).toBeCloseTo(9.5908, 3);
    expect(chiSquareQuantile(0.975, 22)).toBeCloseTo(36.7807, 3);
    expect(chiSquareQuantile(0.95, 1)).toBeCloseTo(3.8415, 3);
  });

  it('CDF и квантиль обратны друг другу', () => {
    for (const df of [1, 5, 20, 77]) {
      for (const p of [0.01, 0.25, 0.5, 0.9, 0.99]) {
        expect(chiSquareCdf(chiSquareQuantile(p, df), df)).toBeCloseTo(p, 6);
      }
    }
  });

  it('интервал Garwood при N=10, T=1 даёт справочные (4.795, 18.390)', () => {
    const ci = poissonRateCi(10, 1);
    expect(ci.lo).toBeCloseTo(4.795, 2);
    expect(ci.hi).toBeCloseTo(18.390, 2);
  });

  it('при нуле событий нижняя граница РОВНО 0, а верхняя конечна', () => {
    // нормальное приближение здесь дало бы отрицательную интенсивность
    const ci = poissonRateCi(0, 10);
    expect(ci.lo).toBe(0);
    expect(ci.hi).toBeCloseTo(3.6889 / 10, 4); // χ²_0.975(2)/2 = 3.6889
  });
});

/* ─────────────── Б. Покрытие: главный DoD фазы ───────────────
 *
 * Анти-циркулярность: истину знает ГЕНЕРАТОР, оценщик её не видит и не может
 * подсмотреть. Тест, сверяющий оценку с оценкой, доказал бы только то, что
 * функция согласна сама с собой.
 */

describe('покрытие 95%-интервалов на 200 независимых сидах', () => {
  const SEEDS = 200;

  // Замер 2026-07-28: λ 99.0%, τ 95.0%, cv 92.0%. Полосы закреплены ПО ЗАМЕРУ.
  // λ покрывает выше номинала не по ошибке: точный интервал Garwood консервативен
  // на дискретном распределении — это его известное свойство, а не подгонка.
  it('λ: интервал накрывает истину (замер 99.0%, точный интервал консервативен)', () => {
    const TRUE_LAMBDA = 1.4;
    const T = 100;
    let hits = 0;
    for (let s = 0; s < SEEDS; s++) {
      const arrivals = poissonArrivals(rng32(1000 + s), TRUE_LAMBDA, T);
      const est = estimateArrivalRate(arrivals, { from: 0, to: T });
      if (est.ci.lo <= TRUE_LAMBDA && TRUE_LAMBDA <= est.ci.hi) hits++;
    }
    const coverage = hits / SEEDS;
    // eslint-disable-next-line no-console
    console.log(`   [покрытие λ] ${hits}/${SEEDS} = ${(coverage * 100).toFixed(1)}%`);
    expect(coverage).toBeGreaterThanOrEqual(0.93);
    expect(coverage).toBeLessThanOrEqual(0.99);
  });

  it('τ: t-интервал накрывает истинное среднее (замер 95.0%)', () => {
    const TRUE_MEAN = 0.8;
    const N = 60;
    let hits = 0;
    for (let s = 0; s < SEEDS; s++) {
      const rng = rng32(2000 + s);
      const xs = Array.from({ length: N }, () => expSample(rng, 1 / TRUE_MEAN));
      const est = estimateServiceTime(xs);
      if (est.ci.lo <= TRUE_MEAN && TRUE_MEAN <= est.ci.hi) hits++;
    }
    const coverage = hits / SEEDS;
    // eslint-disable-next-line no-console
    console.log(`   [покрытие τ] ${hits}/${SEEDS} = ${(coverage * 100).toFixed(1)}%`);
    // на экспоненциальных данных t-интервал недопокрывает (скошенность) — полоса
    // закреплена ПО ЗАМЕРУ, а не по номиналу 95%
    expect(coverage).toBeGreaterThanOrEqual(0.88);
    expect(coverage).toBeLessThanOrEqual(0.99);
  });

  it('cv: бутстрап-интервал накрывает истинный cv=1 (замер 92.0% — недопокрытие метода)', () => {
    const N = 200;
    let hits = 0;
    for (let s = 0; s < SEEDS; s++) {
      const rng = rng32(3000 + s);
      const xs = Array.from({ length: N }, () => expSample(rng, 1));
      const est = estimateCvCi(xs, rng32(9000 + s), { resamples: 400 });
      if (est.ci.lo <= 1 && 1 <= est.ci.hi) hits++;
    }
    const coverage = hits / SEEDS;
    // eslint-disable-next-line no-console
    console.log(`   [покрытие cv] ${hits}/${SEEDS} = ${(coverage * 100).toFixed(1)}%`);
    // перцентильный бутстрап на скошенных данных недопокрывает — это известное
    // свойство метода, а не баг; полоса по замеру
    expect(coverage).toBeGreaterThanOrEqual(0.85);
    expect(coverage).toBeLessThanOrEqual(0.99);
  });
});

/* ─────────────── В. Смещение окна ─────────────── */

describe('окно наблюдения', () => {
  it('без заданного окна λ считается по N−1 промежуткам, а не по N событиям', () => {
    // 6 событий, ровно по 1 единице времени между ними: t=0..5, T=5
    const arrivals = [0, 1, 2, 3, 4, 5];
    const est = estimateArrivalRate(arrivals);
    expect(est.windowGiven).toBe(false);
    expect(est.window).toBe(5);
    // истина: 1 событие на единицу времени. N/T дало бы 6/5 = 1.2 (+20%)
    expect(est.value).toBeCloseTo(1.0, 10);
  });

  it('на малой выборке наивное N/T завышает λ, а наша оценка — нет', () => {
    const TRUE_LAMBDA = 2;
    const T = 5;
    let naiveBias = 0;
    let ourBias = 0;
    const R = 300;
    for (let s = 0; s < R; s++) {
      const arrivals = poissonArrivals(rng32(4000 + s), TRUE_LAMBDA, T);
      if (arrivals.length < 2) continue;
      const span = arrivals[arrivals.length - 1]! - arrivals[0]!;
      naiveBias += arrivals.length / span - TRUE_LAMBDA;
      ourBias += estimateArrivalRate(arrivals).value - TRUE_LAMBDA;
    }
    // eslint-disable-next-line no-console
    console.log(`   [смещение λ] наивное N/T: ${(naiveBias / R).toFixed(3)}, наше: ${(ourBias / R).toFixed(3)}`);
    expect(Math.abs(ourBias / R)).toBeLessThan(Math.abs(naiveBias / R));
  });

  it('заданное окно уважается: события в углу окна не сжимают T', () => {
    const arrivals = [10, 10.5, 11];
    const est = estimateArrivalRate(arrivals, { from: 0, to: 100 });
    expect(est.windowGiven).toBe(true);
    expect(est.value).toBeCloseTo(3 / 100, 10);
  });
});

/* ─────────────── Г. Бутстрап не теряет данные молча ─────────────── */

describe('бутстрап', () => {
  it('непосчитавшиеся пересборки НЕ подменяются нулём', () => {
    // статистика, которая на трети пересборок даёт NaN
    const xs = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
    let call = 0;
    const flaky = (s: readonly number[]): number => {
      call++;
      return call % 3 === 0 ? NaN : s[0]!;
    };
    const ci = bootstrapCi(xs, flaky, rng32(5), { resamples: 300 });
    // все значения — из xs, то есть ≥1. Если бы NaN превращался в 0,
    // нижний перцентиль уехал бы в 0 и интервал стал шире правды
    expect(ci.lo).toBeGreaterThanOrEqual(1);
  });

  it('детерминирован при одном seed', () => {
    const xs = Array.from({ length: 50 }, (_, i) => i + 1);
    const a = bootstrapCi(xs, (s) => s.reduce((p, c) => p + c, 0) / s.length, rng32(7), { resamples: 200 });
    const b = bootstrapCi(xs, (s) => s.reduce((p, c) => p + c, 0) / s.length, rng32(7), { resamples: 200 });
    expect(a).toEqual(b);
  });
});

/* ─────────────── Д. Jidoka: детектор обязан и срабатывать, и молчать ─────────────── */

describe('диагностика данных', () => {
  it('стационарность: на ровном потоке МОЛЧИТ', () => {
    const arrivals = poissonArrivals(rng32(11), 2, 200);
    expect(checkStationarity(arrivals, { from: 0, to: 200 })).toBeNull();
  });

  it('стационарность: на потоке, меняющем λ вдвое посередине, СРАБАТЫВАЕТ', () => {
    const a = poissonArrivals(rng32(12), 1, 100);
    const b = poissonArrivals(rng32(13), 4, 100).map((t) => t + 100);
    const d = checkStationarity([...a, ...b], { from: 0, to: 200 });
    expect(d).not.toBeNull();
    expect(d?.code).toBe('nonstationary');
    expect(d?.level).toBe('stop');
  });

  it('пачечность: на пуассоновском потоке МОЛЧИТ', () => {
    const arrivals = poissonArrivals(rng32(14), 3, 300);
    expect(checkBurstiness(arrivals, rng32(99))).toBeNull();
  });

  it('пачечность: на пачках СРАБАТЫВАЕТ', () => {
    // пачки по 5 заявок вплотную, между пачками большая пауза → cv ≫ 1
    const arrivals: number[] = [];
    let t = 0;
    for (let p = 0; p < 40; p++) {
      for (let k = 0; k < 5; k++) arrivals.push(t + k * 0.01);
      t += 10;
    }
    const d = checkBurstiness(arrivals, rng32(100));
    expect(d?.code).toBe('bursty');
    expect(d?.detail).toBeGreaterThan(1);
  });

  it('цензурирование: незавершённые заявки не прячутся', () => {
    expect(checkCensoring(100, 0)).toBeNull();
    const d = checkCensoring(80, 20);
    expect(d?.code).toBe('censored');
    expect(d?.level).toBe('stop'); // 20% — не «предупреждение», а стоп
    expect(d?.detail).toBeCloseTo(0.2, 10);
  });

  it('мало данных: интервал шире оценки — это стоп, а не украшение', () => {
    const wide = { value: 1, ci: { lo: 0.2, hi: 2.5 }, n: 4 };
    expect(checkThinData(wide, 'λ')?.level).toBe('stop');
    const tight = { value: 1, ci: { lo: 0.95, hi: 1.05 }, n: 500 };
    expect(checkThinData(tight, 'λ')).toBeNull();
  });
});

describe('межприбытийные интервалы', () => {
  it('считаются по возрастанию времени, независимо от порядка в файле', () => {
    expect(interarrivals([5, 1, 3])).toEqual([2, 2]);
  });
});
