/**
 * П5.3 — ПОДБОР ФОРМЫ ВРЕМЕНИ ПО ВЫБОРКЕ: экспонента, гамма, логнормаль, Вейбулл (+ константа).
 *
 * Зачем отдельно от `log-map.ts: fitDistribution`: тот подбор (exp/логнормаль/константа по KS) зафиксирован
 * OCEL-экзаменом — его выход не меняем. Здесь — полный набор кандидатов и проверка хвоста.
 *
 *  - параметры — оценки максимального правдоподобия (МП): у экспоненты среднее; у логнормали μ, σ по логарифмам;
 *    у гаммы форма k — Ньютоном по ln k − ψ(k) = ln x̄ − mean(ln x) (старт — приближение Минки), масштаб x̄/k;
 *    у Вейбулла форма k — бисекцией монотонного уравнения МП, масштаб — из k;
 *  - критерий выбора — AIC = 2·(число параметров) − 2·ln L (решение Р5-3 по умолчанию); при равенстве — меньший KS;
 *  - у каждого кандидата KS и «не отвергается при α = 0,05» (критическое 1,358/√n; параметры оценены по той же
 *    выборке, поэтому проверка МЯГКАЯ — Лиллиефорс строже). Лучший по AIC не значит подходящий — это поле `fits`;
 *  - ХВОСТ: эмпирический p99/среднее против экспоненты (ln 100 ≈ 4,61): «лёгкий» (< 0,8 от экспоненты),
 *    «как у экспоненты», «тяжёлый» (> 1,25). При n < 100 p99 по выборке ненадёжен — вердикт по p95 (ln 20).
 *    Отдельно — насколько выбранная форма занижает p99 журнала (занижение > 15% — предупреждение).
 * Нули (длительность 0) в непрерывные формы не входят — исключаются с пометкой; отрицательные — отказ.
 */
import { normInv } from '@ops/analytic';
import { ksCritical } from './log-map.js';

export type ShapeKind = 'deterministic' | 'exponential' | 'gamma' | 'lognormal' | 'weibull';
export const SHAPE_LABEL: Record<ShapeKind, string> = {
  deterministic: 'константа', exponential: 'экспонента', gamma: 'гамма', lognormal: 'логнормаль', weibull: 'Вейбулл',
};
export const FIT_MIN_N = 20;
/** порог вердикта «тяжёлый» / «лёгкий» хвост — отношение к экспоненте с тем же средним */
export const TAIL_HEAVY = 1.25;
export const TAIL_LIGHT = 0.8;
/** занижение p99 журнала выбранной формой, после которого — предупреждение (%) */
export const TAIL_UNDER_PCT = 15;
/** меньше наблюдений — хвост по p95, а не по p99 */
export const TAIL_P99_MIN_N = 100;

export interface ShapeFit {
  kind: ShapeKind;
  /** параметры формы: exp {mean}; gamma {k, theta}; lognormal {mu, sigma}; weibull {k, lambda}; константа {value} */
  params: Record<string, number>;
  mean: number;
  cv: number;
  /** число оцененных параметров */
  nParams: number;
  logLik: number;
  aic: number;
  /** Колмогоров–Смирнов: max |F_эмп − F_формы| */
  ks: number;
  /** KS ниже критического (α = 0,05) — форма не отвергается */
  fits: boolean;
  cdf: (x: number) => number;
  quantile: (p: number) => number;
}

export interface TailCheck {
  /** по какому квантилю вердикт (p99 при n ≥ 100, иначе p95) */
  by: 'p95' | 'p99';
  empP95: number;
  empP99: number;
  mean: number;
  /** (эмп. квантиль / среднее) / (тот же у экспоненты) */
  ratio: number;
  verdict: 'лёгкий' | 'как у экспоненты' | 'тяжёлый';
  /** p99 выбранной формы и его отличие от p99 журнала, % */
  fittedP99: number;
  p99GapPct: number;
  underestimates: boolean;
}

export interface ShapeReport {
  n: number;
  /** исключены из подбора непрерывных форм (длительность 0) */
  zeros: number;
  best: ShapeFit;
  /** все кандидаты по возрастанию AIC */
  candidates: ShapeFit[];
  tail: TailCheck;
  notes: string[];
}

/* ── спецфункции ─────────────────────────────────────────────────────── */

const LANCZOS = [676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7];
/** ln Γ(x) при x > 0 (Ланцош, g = 7; отражения нет — аргументы подбора всегда положительны) */
export function lnGamma(x: number): number {
  const z = x - 1;
  let a = 0.99999999999980993;
  const t = z + 7.5;
  for (let i = 0; i < 8; i++) a += LANCZOS[i]! / (z + i + 1);
  return 0.5 * Math.log(2 * Math.PI) + (z + 0.5) * Math.log(t) - t + Math.log(a);
}

export function digamma(x: number): number {
  let r = 0;
  while (x < 6) { r -= 1 / x; x += 1; }
  const f = 1 / (x * x);
  return r + Math.log(x) - 0.5 / x - f * (1 / 12 - f * (1 / 120 - f * (1 / 252 - f * (1 / 240 - f / 132))));
}

export function trigamma(x: number): number {
  let r = 0;
  while (x < 6) { r += 1 / (x * x); x += 1; }
  const f = 1 / (x * x);
  return r + 1 / x + f / 2 + (f / x) * (1 / 6 - f * (1 / 30 - f * (1 / 42 - f / 30)));
}

/** регуляризованная нижняя неполная гамма P(a, x) — ряд при x < a + 1, иначе цепная дробь (Numerical Recipes) */
export function gammaP(a: number, x: number): number {
  if (x <= 0) return 0;
  const gln = lnGamma(a);
  if (x < a + 1) {
    let ap = a; let sum = 1 / a; let del = sum;
    for (let n = 0; n < 1000; n++) { ap += 1; del *= x / ap; sum += del; if (Math.abs(del) < Math.abs(sum) * 1e-15) break; }
    return Math.min(1, sum * Math.exp(-x + a * Math.log(x) - gln));
  }
  let b = x + 1 - a; let c = 1 / 1e-300; let d = 1 / b; let h = d;
  for (let i = 1; i < 1000; i++) {
    const an = -i * (i - a);
    b += 2;
    d = an * d + b; if (Math.abs(d) < 1e-300) d = 1e-300;
    c = b + an / c; if (Math.abs(c) < 1e-300) c = 1e-300;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < 1e-15) break;
  }
  return Math.max(0, 1 - Math.exp(-x + a * Math.log(x) - gln) * h);
}

function erf(x: number): number {
  // Абрамовиц–Стеган 7.1.26, погрешность < 1.5e-7 (та же, что в log-map.ts)
  const s = Math.sign(x); const a = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * a);
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-a * a);
  return s * y;
}

/** квантиль по монотонной CDF бисекцией на [0, hi] (hi растёт, пока CDF(hi) < p) */
function invertCdf(cdf: (x: number) => number, p: number, scale: number): number {
  let lo = 0; let hi = Math.max(scale, 1e-12);
  for (let i = 0; i < 200 && cdf(hi) < p; i++) hi *= 2;
  for (let i = 0; i < 200; i++) { const m = (lo + hi) / 2; if (cdf(m) < p) lo = m; else hi = m; if (hi - lo <= 1e-12 * hi) break; }
  return (lo + hi) / 2;
}

/** эмпирический квантиль (тип 7, как `quantileUnsorted`) по отсортированной выборке */
export function empQuantile(sorted: readonly number[], p: number): number {
  const h = (sorted.length - 1) * p;
  const lo = Math.floor(h);
  return sorted[lo]! + (h - lo) * ((sorted[Math.min(lo + 1, sorted.length - 1)]!) - sorted[lo]!);
}

function ksStat(sorted: readonly number[], cdf: (x: number) => number): number {
  const n = sorted.length;
  let d = 0;
  for (let i = 0; i < n; i++) { const f = cdf(sorted[i]!); d = Math.max(d, Math.abs(f - i / n), Math.abs((i + 1) / n - f)); }
  return d;
}

/* ── МП-оценки ───────────────────────────────────────────────────────── */

/** МП-форма гаммы: ln k − ψ(k) = s, s = ln x̄ − mean(ln x) > 0 */
export function gammaShapeMle(s: number): number {
  let k = (3 - s + Math.sqrt((s - 3) ** 2 + 24 * s)) / (12 * s);
  for (let i = 0; i < 100; i++) {
    const f = Math.log(k) - digamma(k) - s;
    const step = f / (1 / k - trigamma(k));
    let next = k - step;
    if (!(next > 0)) next = k / 2;
    if (Math.abs(next - k) <= 1e-12 * k) { k = next; break; }
    k = next;
  }
  return k;
}

/** МП-форма Вейбулла: Σyᵏ ln y / Σyᵏ − 1/k − mean(ln y) = 0 (y — выборка, делённая на среднее геометрическое) */
export function weibullShapeMle(ys: readonly number[]): number {
  const lnY = ys.map(Math.log);
  const mlny = lnY.reduce((a, b) => a + b, 0) / ys.length;
  const g = (k: number) => {
    let s0 = 0; let s1 = 0;
    for (let i = 0; i < ys.length; i++) { const w = Math.exp(k * lnY[i]!); s0 += w; s1 += w * lnY[i]!; }
    return s1 / s0 - 1 / k - mlny;
  };
  let lo = 1e-3; let hi = 1;
  while (g(hi) < 0 && hi < 1e4) hi *= 2;
  for (let i = 0; i < 200; i++) { const m = (lo + hi) / 2; if (g(m) < 0) lo = m; else hi = m; if (hi - lo <= 1e-12 * hi) break; }
  return (lo + hi) / 2;
}

/* ── подбор ──────────────────────────────────────────────────────────── */

export function fitShapes(xs: readonly number[]): ShapeReport {
  const v = xs.filter((x) => Number.isFinite(x));
  if (v.some((x) => x < 0)) throw new Error('подбор формы: отрицательное время в выборке');
  if (v.length < FIT_MIN_N) throw new Error(`подбор формы: ${v.length} наблюдений — нужно ≥ ${FIT_MIN_N}`);
  const n = v.length;
  const sorted = [...v].sort((a, b) => a - b);
  const mean = v.reduce((a, b) => a + b, 0) / n;
  const notes: string[] = [];
  const crit = ksCritical(n);
  const allSame = sorted[n - 1]! - sorted[0]! <= 1e-9 * Math.max(1, Math.abs(mean));
  const empP95 = empQuantile(sorted, 0.95);
  const empP99 = empQuantile(sorted, 0.99);
  const tailOf = (best: ShapeFit): TailCheck => {
    const by: 'p95' | 'p99' = n >= TAIL_P99_MIN_N ? 'p99' : 'p95';
    const ratio = mean > 0 ? ((by === 'p99' ? empP99 : empP95) / mean) / Math.log(by === 'p99' ? 100 : 20) : NaN;
    const verdict = !(ratio > TAIL_LIGHT) ? 'лёгкий' : ratio > TAIL_HEAVY ? 'тяжёлый' : 'как у экспоненты';
    const fittedP99 = best.quantile(0.99);
    const p99GapPct = empP99 > 0 ? (fittedP99 / empP99 - 1) * 100 : 0;
    return { by, empP95, empP99, mean, ratio, verdict, fittedP99, p99GapPct, underestimates: p99GapPct < -TAIL_UNDER_PCT };
  };

  if (allSame) {
    const c = sorted[0]!;
    const det: ShapeFit = { kind: 'deterministic', params: { value: mean }, mean, cv: 0, nParams: 1, logLik: Infinity, aic: -Infinity, ks: 0, fits: true, cdf: (x) => (x < c ? 0 : 1), quantile: () => c };
    notes.push('все значения одинаковы — константа; непрерывные формы не подбираются');
    return { n, zeros: 0, best: det, candidates: [det], tail: tailOf(det), notes };
  }

  const pos = v.filter((x) => x > 0);
  const zeros = n - pos.length;
  if (zeros > 0) notes.push(`${zeros} нулевых длительностей не вошли в подбор непрерывных форм (у них плотность в нуле не определена)`);
  if (pos.length < FIT_MIN_N) throw new Error(`подбор формы: положительных значений ${pos.length} — нужно ≥ ${FIT_MIN_N}`);
  const m = pos.length;
  const ps = [...pos].sort((a, b) => a - b);
  const pmean = pos.reduce((a, b) => a + b, 0) / m;
  const lnx = pos.map(Math.log);
  const sumLn = lnx.reduce((a, b) => a + b, 0);
  const mln = sumLn / m;
  const out: ShapeFit[] = [];
  const add = (kind: ShapeKind, params: Record<string, number>, fmean: number, cv: number, nParams: number, logLik: number, cdf: (x: number) => number, quantile: (p: number) => number) => {
    const ks = ksStat(ps, cdf);
    out.push({ kind, params, mean: fmean, cv, nParams, logLik, aic: 2 * nParams - 2 * logLik, ks, fits: ks < crit, cdf, quantile });
  };

  // экспонента
  add('exponential', { mean: pmean }, pmean, 1, 1, -m * Math.log(pmean) - m, (x) => (x <= 0 ? 0 : 1 - Math.exp(-x / pmean)), (p) => -pmean * Math.log(1 - p));

  // логнормаль
  const sd = Math.sqrt(lnx.reduce((a, b) => a + (b - mln) ** 2, 0) / m);
  if (sd > 0) {
    add('lognormal', { mu: mln, sigma: sd }, Math.exp(mln + sd * sd / 2), Math.sqrt(Math.exp(sd * sd) - 1), 2,
      -sumLn - m * Math.log(sd) - (m / 2) * Math.log(2 * Math.PI) - m / 2,
      (x) => (x <= 0 ? 0 : 0.5 * (1 + erf((Math.log(x) - mln) / (sd * Math.SQRT2)))),
      (p) => Math.exp(mln + sd * normInv(p)));
  }

  // гамма
  const s = Math.log(pmean) - mln;
  if (s > 0) {
    const k = gammaShapeMle(s);
    const th = pmean / k;
    add('gamma', { k, theta: th }, pmean, 1 / Math.sqrt(k), 2,
      (k - 1) * sumLn - (m * pmean) / th - m * k * Math.log(th) - m * lnGamma(k),
      (x) => gammaP(k, x / th), (p) => invertCdf((x) => gammaP(k, x / th), p, pmean));
  }

  // Вейбулл (в масштабе среднего геометрического — без переполнения xᵏ)
  const gm = Math.exp(mln);
  const k = weibullShapeMle(pos.map((x) => x / gm));
  let sk = 0;
  for (const x of pos) sk += Math.pow(x / gm, k);
  const lam = gm * Math.pow(sk / m, 1 / k);
  let sumPow = 0;
  for (const x of pos) sumPow += Math.pow(x / lam, k);
  const g1 = Math.exp(lnGamma(1 + 1 / k));
  const g2 = Math.exp(lnGamma(1 + 2 / k));
  add('weibull', { k, lambda: lam }, lam * g1, Math.sqrt(Math.max(0, g2 / (g1 * g1) - 1)), 2,
    m * Math.log(k) - m * k * Math.log(lam) + (k - 1) * sumLn - sumPow,
    (x) => (x <= 0 ? 0 : 1 - Math.exp(-Math.pow(x / lam, k))), (p) => lam * Math.pow(-Math.log(1 - p), 1 / k));

  out.sort((a, b) => (a.aic - b.aic) || (a.ks - b.ks));
  const best = out[0]!;
  if (!best.fits) notes.push(`лучшая по AIC форма «${SHAPE_LABEL[best.kind]}» всё же отвергается KS (${best.ks.toFixed(3)} ≥ ${crit.toFixed(3)}) — ни одна форма из набора не описывает выборку; смотрите график и таблицу квантилей`);
  if (best.kind === 'weibull' && best.params['k']! < 1) notes.push(`Вейбулл с формой k = ${best.params['k']!.toFixed(2)} < 1 — хвост тяжелее экспоненты`);
  // Б-51: движок знает Вейбулла (shape: weibull по среднему и cv) — форма переносится в схему командой ops apply-fit
  if (best.kind === 'weibull') notes.push('Вейбулл переносится в схему: ops apply-fit (shape: weibull, среднее и cv шага)');
  const tail = tailOf(best);
  if (tail.verdict === 'тяжёлый') notes.push(`тяжёлый хвост: ${tail.by} журнала в ${(tail.ratio).toFixed(2)} раза дальше от среднего, чем у экспоненты — среднее и p95 модели чувствительны к редким долгим случаям`);
  if (tail.underestimates) notes.push(`выбранная форма занижает хвост: p99 формы ${+tail.fittedP99.toPrecision(3)} против ${+tail.empP99.toPrecision(3)} в журнале (${tail.p99GapPct.toFixed(0)}%)`);
  // Б-507: когда параметрика не держит хвост или отвергается — есть форма по квантилям журнала
  if ((tail.underestimates || !best.fits) && n >= EMP_MIN_N) notes.push('форма по квантилям журнала сохраняет хвост как в данных: ops apply-fit --shape quantiles');
  if (n < TAIL_P99_MIN_N) notes.push(`наблюдений ${n} < ${TAIL_P99_MIN_N}: хвост оценён по p95, p99 по выборке ненадёжен`);
  return { n, zeros, best, candidates: out, tail, notes };
}

/* ── Б-507: эмпирическая форма (квантили журнала) ───────────────────── */

/** меньше наблюдений — эмпирическая форма не строится: хвост был бы случайным максимумом пары записей */
export const EMP_MIN_N = 50;
/** сетка квантилей; 0 и 1 — минимум и максимум журнала (носитель формы) */
export const EMP_GRID = [0, 0.05, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 0.95, 0.975, 0.99, 1] as const;
/** при n ≥ 1000 хвост гуще: добавлены 0,995 и 0,999 */
export const EMP_GRID_TAIL_N = 1000;

/**
 * Точки `[q, x]` эмпирической формы по выборке: квантили типа 7 на сетке `EMP_GRID` (6 значащих цифр).
 * Отказ с причиной: мало наблюдений, отрицательное время, все значения одинаковы (это константа, а не форма).
 */
export function empiricalPoints(xs: readonly number[]): { points: Array<[number, number]> } | { refused: string } {
  const v = xs.filter((x) => Number.isFinite(x));
  if (v.some((x) => x < 0)) return { refused: 'отрицательное время в выборке' };
  if (v.length < EMP_MIN_N) return { refused: `${v.length} наблюдений — для формы по квантилям нужно ≥ ${EMP_MIN_N} (иначе хвост — случайный максимум)` };
  const sorted = [...v].sort((a, b) => a - b);
  if (sorted[sorted.length - 1]! - sorted[0]! <= 1e-9 * Math.max(1, Math.abs(sorted[0]!))) return { refused: 'все значения одинаковы — это константа, а не форма' };
  const grid: number[] = [...EMP_GRID];
  if (v.length >= EMP_GRID_TAIL_N) grid.splice(grid.indexOf(0.99) + 1, 0, 0.995, 0.999);
  const points: Array<[number, number]> = [];
  for (const q of grid) {
    const x = +empQuantile(sorted, q).toPrecision(6);
    // x не убывает по построению; округление может дать равные соседние — это законно (плоский участок)
    points.push([q, Math.max(x, points.length > 0 ? points[points.length - 1]![1] : x)]);
  }
  return { points };
}

/** Квантили «данные против подобранного» для таблицы отчёта. */
export const QQ_PROBS = [0.1, 0.25, 0.5, 0.75, 0.9, 0.95, 0.99] as const;
export function qqTable(xs: readonly number[], fit: ShapeFit): Array<{ p: number; data: number; fitted: number }> {
  const sorted = xs.filter(Number.isFinite).sort((a, b) => a - b);
  return QQ_PROBS.map((p) => ({ p, data: empQuantile(sorted, p), fitted: fit.quantile(p) }));
}
