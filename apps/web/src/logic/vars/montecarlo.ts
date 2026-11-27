/**
 * МОНТЕ-КАРЛО: три точки → выборка → P50/P90. Детерминированно по seed.
 *
 * Распределение трёх точек — треугольное: min = min(best,worst), мода = typical,
 * max = max(best,worst). Направление «худшего» не угадываем: для затрат худшее —
 * большее, для выручки — меньшее; P50/P90 — перцентили ПО ВОЗРАСТАНИЮ значения.
 *
 * КВАНТИЛЬ (метод): выборка сортируется по возрастанию, h = (m−1)·p, где m — число
 * УСПЕШНЫХ выборок; значение = x[⌊h⌋] + (h−⌊h⌋)·(x[⌊h⌋+1] − x[⌊h⌋]) — линейная
 * интерполяция между порядковыми статистиками (Hyndman–Fan тип 7, умолчание R и
 * numpy). Нет ни одной успешной выборки → p50/p90/mean = NaN (смотри failed).
 */
import type { Range3, VarError } from './types';

/** ГСЧ mulberry32: 32-битное состояние, период 2³², равномерно в [0,1). */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function isErr(v: unknown): v is VarError {
  return typeof v === 'object' && v !== null && typeof (v as VarError).code === 'string';
}

/** Проверка трёх точек: конечные, typical ∈ [min,max]. */
export function checkRange3(r: Range3): VarError | null {
  if (![r.best, r.typical, r.worst].every(Number.isFinite)) {
    return { code: 'domain', message: `три точки не конечны: ${r.best}/${r.typical}/${r.worst}` };
  }
  const a = Math.min(r.best, r.worst);
  const b = Math.max(r.best, r.worst);
  if (r.typical < a || r.typical > b) {
    return { code: 'domain', message: `типичное ${r.typical} вне [${a}, ${b}]` };
  }
  return null;
}

/**
 * Одна выборка треугольного распределения обратной функцией распределения.
 * Все три равны → это число (rnd всё равно вызывается ровно один раз — поток
 * случайных чисел не сдвигается от вырожденных входов).
 */
export function sampleRange3(r: Range3, rnd: () => number): number | VarError {
  const u = rnd();
  const bad = checkRange3(r);
  if (bad) return bad;
  const a = Math.min(r.best, r.worst);
  const b = Math.max(r.best, r.worst);
  const c = r.typical;
  if (a === b) return a;
  const fc = (c - a) / (b - a);
  return u < fc ? a + Math.sqrt(u * (b - a) * (c - a)) : b - Math.sqrt((1 - u) * (b - a) * (b - c));
}

/** Аналитический квантиль треугольного распределения (для сверки выборки). */
export function triangularQuantile(r: Range3, p: number): number {
  const a = Math.min(r.best, r.worst);
  const b = Math.max(r.best, r.worst);
  const c = r.typical;
  if (a === b) return a;
  const fc = (c - a) / (b - a);
  return p < fc ? a + Math.sqrt(p * (b - a) * (c - a)) : b - Math.sqrt((1 - p) * (b - a) * (b - c));
}

/** Квантиль тип 7 по ОТСОРТИРОВАННОМУ массиву. */
export function quantileSorted(xs: number[], p: number): number {
  if (xs.length === 0) return NaN;
  const h = (xs.length - 1) * p;
  const lo = Math.floor(h);
  const hi = Math.min(lo + 1, xs.length - 1);
  return xs[lo] + (h - lo) * (xs[hi] - xs[lo]);
}

export interface MonteCarloResult {
  p50: number;
  p90: number;
  mean: number;
  /** сколько выборок сделано всего */
  n: number;
  /** сколько из них дали ошибку (входа или f) */
  failed: number;
}

export interface MonteCarloOpts {
  n?: number;
  seed: number;
}

/**
 * Прогон f по n выборкам входов. Входы тянутся в порядке ОТСОРТИРОВАННЫХ имён —
 * результат не зависит от порядка ключей объекта. Число на входе — константа
 * (случайное число на него не тратится). Ошибка выборки входа, ошибка f или
 * не-конечный результат → выборка засчитывается в failed и в квантили не идёт.
 */
export function monteCarlo(
  inputs: Record<string, Range3 | number>,
  f: (x: Record<string, number>) => number | VarError,
  opts: MonteCarloOpts,
): MonteCarloResult {
  const xs = sampleMonteCarloInputs(inputs, opts);
  return summarizeMonteCarlo(xs.map((x) => (x === null ? null : f(x))));
}

/**
 * Фаза 5а: выборки входов ОТДЕЛЬНО от вычисления — ровно тот же поток ГСЧ, что
 * у `monteCarlo` (имена по сортировке, число — без случайного). Выборка с
 * ошибкой входа — `null`. Вычислять выборки можно где угодно (воркеры, по
 * кускам): свод `summarizeMonteCarlo` по индексам даёт тот же результат до бита.
 */
export function sampleMonteCarloInputs(
  inputs: Record<string, Range3 | number>,
  opts: MonteCarloOpts,
): Array<Record<string, number> | null> {
  const n = opts.n ?? 5000;
  const rnd = mulberry32(opts.seed);
  const names = Object.keys(inputs).sort();
  const out: Array<Record<string, number> | null> = [];
  for (let i = 0; i < n; i++) {
    const x: Record<string, number> = {};
    let bad = false;
    for (const name of names) {
      const inp = inputs[name];
      if (typeof inp === 'number') {
        x[name] = inp;
        continue;
      }
      const v = sampleRange3(inp, rnd);
      if (isErr(v)) bad = true;
      else x[name] = v;
    }
    out.push(bad ? null : x);
  }
  return out;
}

/** Свод выборок в порядке индексов: ошибка/не-конечное/null → failed. */
export function summarizeMonteCarlo(ys: ReadonlyArray<number | VarError | null>): MonteCarloResult {
  const ok: number[] = [];
  let failed = 0;
  for (const y of ys) {
    if (y === null || isErr(y) || !Number.isFinite(y)) {
      failed++;
      continue;
    }
    ok.push(y);
  }
  ok.sort((p, q) => p - q);
  const mean = ok.length ? ok.reduce((s, v) => s + v, 0) / ok.length : NaN;
  return { p50: quantileSorted(ok, 0.5), p90: quantileSorted(ok, 0.9), mean, n: ys.length, failed };
}

/**
 * Сумма по реестру методом Монте-Карло: P50/P90 СУММЫ, а не сумма P90 статей.
 * Худшие сценарии статей не наступают все разом, поэтому P90 суммы ≤ сумме
 * худших (max(best,worst)). Для сравнения отдаются sumTypical и sumWorst.
 */
export function sumP50P90(
  items: Array<Range3 | number>,
  opts: { n?: number; seed?: number } = {},
): MonteCarloResult & { sumTypical: number; sumWorst: number } {
  const inputs: Record<string, Range3 | number> = {};
  // имена с ведущими нулями: сортировка по имени = порядок в реестре
  const w = String(items.length).length;
  items.forEach((it, i) => {
    inputs[`i${String(i).padStart(w, '0')}`] = it;
  });
  const res = monteCarlo(
    inputs,
    (x) => Object.values(x).reduce((s, v) => s + v, 0),
    { n: opts.n, seed: opts.seed ?? 1 },
  );
  let sumTypical = 0;
  let sumWorst = 0;
  for (const it of items) {
    if (typeof it === 'number') {
      sumTypical += it;
      sumWorst += it;
    } else {
      sumTypical += it.typical;
      sumWorst += Math.max(it.best, it.worst);
    }
  }
  return { ...res, sumTypical, sumWorst };
}
