/**
 * Статистические оценки и стандартные ошибки (для estimate-режима и задачника, Ф9).
 * Точные закрытые формы; эталоны для проверки оценок игрока.
 */

export function mean(xs: readonly number[]): number {
  if (xs.length === 0) return NaN;
  let s = 0;
  for (const x of xs) s += x;
  return s / xs.length;
}

/** Выборочная дисперсия (несмещённая, делитель n−1). */
export function sampleVariance(xs: readonly number[]): number {
  const n = xs.length;
  if (n < 2) return NaN;
  const m = mean(xs);
  let s = 0;
  for (const x of xs) s += (x - m) * (x - m);
  return s / (n - 1);
}

export function sampleSd(xs: readonly number[]): number {
  return Math.sqrt(sampleVariance(xs));
}

/** SE среднего: s / sqrt(n). */
export function seMean(xs: readonly number[]): number {
  const n = xs.length;
  if (n < 2) return NaN;
  return sampleSd(xs) / Math.sqrt(n);
}

/** Оценка CV = s / x̄. */
export function estimateCv(xs: readonly number[]): number {
  return sampleSd(xs) / mean(xs);
}

/**
 * SE оценки CV (дельта-метод, приближённо для не слишком тяжёлых хвостов):
 *   SE(ĈV) ≈ CV · sqrt( 1/(2(n−1)) + CV²/n ).
 * Показывает, что CV требует БОЛЬШЕ данных, чем среднее.
 */
export function seCv(xs: readonly number[]): number {
  const n = xs.length;
  if (n < 2) return NaN;
  const cv = estimateCv(xs);
  return cv * Math.sqrt(1 / (2 * (n - 1)) + (cv * cv) / n);
}

export interface Interval {
  lo: number;
  hi: number;
}

/**
 * Доверительный интервал вокруг оценки: θ̂ ± z·SE.
 * z=2 (≈95% для нормального приближения) по умолчанию — согласовано с
 * ESTIMATE-классом допусков (tolerance.checkEstimate, тот же z).
 */
export function confidenceInterval(thetaHat: number, se: number, z = 2): Interval {
  const half = z * Math.abs(se);
  return { lo: thetaHat - half, hi: thetaHat + half };
}

/**
 * Двусторонние критические значения t (уровень 95%, t_{0.975, df}) — таблица
 * Стьюдента (внешний якорь). Для df>30 → z=1.959964 (нормальное приближение).
 * Держим только 95%: это дефолт CI и согласуется с z=2 (≈95%) в остальном коде.
 */
const T_CRIT_95: readonly number[] = [
  NaN,     // df=0 (нет)
  12.7062, 4.3027, 3.1824, 2.7764, 2.5706, 2.4469, 2.3646, 2.3060, 2.2622, 2.2281,
  2.2010, 2.1788, 2.1604, 2.1448, 2.1314, 2.1199, 2.1098, 2.1009, 2.0930, 2.0860,
  2.0796, 2.0739, 2.0687, 2.0639, 2.0595, 2.0555, 2.0518, 2.0484, 2.0452, 2.0423,
];

/** Критическое t (двустороннее 95%) по числу степеней свободы df=n−1. */
export function tCritical95(df: number): number {
  if (df < 1) return NaN;
  if (df <= 30) return T_CRIT_95[df]!;
  return 1.959964; // df>30 → нормальное приближение
}

/**
 * Доверительный интервал на СРЕДНЕМ по МАЛОЙ выборке (t-распределение):
 * x̄ ± t_{0.975, n−1}·SE. При n>31 сходится к z-версии confidenceInterval.
 * Для малых n t-интервал ШИРЕ z-интервала (учёт неопределённости оценки s).
 */
export function confidenceIntervalT(xs: readonly number[]): Interval {
  const n = xs.length;
  const m = mean(xs);
  const se = seMean(xs);
  const t = tCritical95(n - 1);
  const half = t * se;
  return { lo: m - half, hi: m + half };
}

/** Квантиль по линейной интерполяции (тип R-7, как в NumPy default). */
export function quantile(sorted: readonly number[], q: number): number {
  const n = sorted.length;
  if (n === 0) return NaN;
  if (n === 1) return sorted[0]!;
  const pos = (n - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  const frac = pos - lo;
  return sorted[lo]! * (1 - frac) + sorted[hi]! * frac;
}

/** Сортирует копию и возвращает квантиль. */
export function quantileUnsorted(xs: readonly number[], q: number): number {
  return quantile([...xs].sort((a, b) => a - b), q);
}

// ── Ф15: примитивы пула механик (истина-эталон) ──────────────────────────────

/** Дробные ранги с усреднением связок (1-based). */
export function ranks(xs: readonly number[]): number[] {
  const idx = xs.map((v, i) => ({ v, i })).sort((a, b) => a.v - b.v);
  const r = new Array<number>(xs.length);
  let k = 0;
  while (k < idx.length) {
    let j = k;
    while (j + 1 < idx.length && idx[j + 1]!.v === idx[k]!.v) j++;
    const avg = (k + j) / 2 + 1; // средний ранг для связки [k..j]
    for (let t = k; t <= j; t++) r[idx[t]!.i] = avg;
    k = j + 1;
  }
  return r;
}

/** Корреляция Спирмена (Пирсон на рангах, усреднение связок). Диапазон [-1,1]. */
export function spearman(x: readonly number[], y: readonly number[]): number {
  if (x.length !== y.length) throw new Error('spearman: длины не совпадают');
  const n = x.length;
  if (n < 2) return NaN;
  const rx = ranks(x), ry = ranks(y);
  const mx = mean(rx), my = mean(ry);
  let num = 0, dx = 0, dy = 0;
  for (let i = 0; i < n; i++) {
    const ax = rx[i]! - mx, ay = ry[i]! - my;
    num += ax * ay; dx += ax * ax; dy += ay * ay;
  }
  if (dx === 0 || dy === 0) return 0; // нет разброса рангов
  return num / Math.sqrt(dx * dy);
}

/** Brier score для бинарных исходов: mean((p−outcome)²). 0 = идеал, 0.25 = «монетка». */
export function brierScore(probs: readonly number[], outcomes: readonly (0 | 1 | boolean)[]): number {
  if (probs.length !== outcomes.length) throw new Error('brier: длины не совпадают');
  if (probs.length === 0) return NaN;
  let s = 0;
  for (let i = 0; i < probs.length; i++) {
    const o = outcomes[i] === true ? 1 : outcomes[i] === false ? 0 : (outcomes[i] as number);
    s += (probs[i]! - o) * (probs[i]! - o);
  }
  return s / probs.length;
}

export interface CalibrationVerdict {
  hits: number;
  n: number;
  coverage: number;
  nominal: number;
  /** CI Уилсона для доли покрытия (не схлопывается при p̂=0 или 1). */
  ciLo: number;
  ciHi: number;
  /** ok ⇔ номинал попадает в CI покрытия. */
  ok: boolean;
}

/**
 * Калибровка интервалов: попадает ли НОМИНАЛ (напр. 0.8) в CI наблюдённого
 * покрытия hits/n. Интервал УИЛСОНА (score) — в отличие от Wald не вырождается
 * при p̂=1 (все попал → всё равно есть неопределённость) и строже к переуверенности
 * снизу. z=2 ≈ 95%. При n=8 полоса прохождения ≈5/8..8/8, центрирована на 0.8.
 */
export function calibration(hits: number, n: number, nominal: number, z = 2): CalibrationVerdict {
  if (n <= 0) throw new Error('calibration: n должно быть > 0');
  const p = hits / n;
  const z2 = z * z;
  const denom = 1 + z2 / n;
  const center = (p + z2 / (2 * n)) / denom;
  const half = (z / denom) * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n));
  const ciLo = Math.max(0, center - half), ciHi = Math.min(1, center + half);
  return { hits, n, coverage: p, nominal, ciLo, ciHi, ok: nominal >= ciLo && nominal <= ciHi };
}
