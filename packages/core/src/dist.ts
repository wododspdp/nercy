import type { Rng } from './rng.js';

/**
 * Распределения времени. exponential нужен для маркова (M/M/1, Erlang C, база Кингмана),
 * lognormal — базовое игровое (mean+CV), deterministic — вырожденный случай.
 */
export type Dist =
  | { kind: 'exponential'; mean: number }
  | { kind: 'lognormal'; mean: number; cv: number }
  /**
   * Калькулятор 11.11: гамма по среднему и cv — форма «как в калькуляторах очередей». При cv = 1 это
   * РОВНО экспонента (Эрланг C/A, M/M/c точны), при cv = 1/√k — Эрланг-k, при cv = 0 — ровно `mean`.
   * Логнормаль той же пары mean+cv — другая форма (меньше коротких, длиннее хвост): ожидание в очереди
   * отличается (замер: M/M/3 ρ=0.73 — на 12% ниже Эрланга), поэтому форма выбирается явно, а не молча.
   */
  | { kind: 'gamma'; mean: number; cv: number }
  /**
   * Б-51: Вейбулл по среднему и cv (форма k — из cv, масштаб — из среднего). Частая форма времени ремонта,
   * наладки, «до отказа»: при cv = 1 ровно экспонента, при cv < 1 хвост легче, при cv > 1 (k < 1) — тяжёлый
   * хвост и толпа коротких. Один розыгрыш ГСЧ (обратная функция).
   */
  | { kind: 'weibull'; mean: number; cv: number }
  /**
   * Б-507: ЭМПИРИЧЕСКАЯ форма времени по квантилям журнала. `points` — `[q, x]` от q = 0 до q = 1, обратная
   * функция — линейная интерполяция (как у сдвига `EmpiricalDist`). Точки задают ФОРМУ, `mean` — масштаб:
   * разыгранное x умножается на mean / (среднее точек). Так рычаг «работа на 20% быстрее» (`mean·k`) остаётся
   * рычагом, а хвост журнала (доля > 12 ч) не подменяется хвостом логнормали. Носитель ограничен
   * [x₀, x_max]·масштаб — дальше максимума журнала время не выходит. Один розыгрыш ГСЧ.
   */
  | { kind: 'quantiles'; mean: number; points: Array<[number, number]> }
  | { kind: 'deterministic'; mean: number };

/** Гамма(форма a ≥ 1, масштаб 1) — Марсалья–Цанг; детерминированна при том же ГСЧ. */
function gammaUnit(a: number, rng: Rng): number {
  const d = a - 1 / 3;
  const c = 1 / Math.sqrt(9 * d);
  for (;;) {
    const x = standardNormal(rng);
    const t = 1 + c * x;
    if (t <= 0) continue;
    const v = t * t * t;
    const u = rng();
    if (u < 1 - 0.0331 * x * x * x * x) return d * v;
    if (Math.log(u) < 0.5 * x * x + d * (1 - v + Math.log(v))) return d * v;
  }
}

/** Стандартная нормаль по Box-Muller (детерминированно, 2 draw'а). */
function standardNormal(rng: Rng): number {
  let u1 = rng();
  const u2 = rng();
  if (u1 < 1e-12) u1 = 1e-12;
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
}

/* ── Б-51: Вейбулл по среднему и cv ─────────────────────────────────── */

const LANCZOS = [676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7];
/** ln Γ(x) при x > 0 (Ланцош, g = 7) — та же формула, что в подборе формы (`fit-dist.ts`) */
export function lnGammaFn(x: number): number {
  const z = x - 1;
  let a = 0.99999999999980993;
  const t = z + 7.5;
  for (let i = 0; i < 8; i++) a += LANCZOS[i]! / (z + i + 1);
  return 0.5 * Math.log(2 * Math.PI) + (z + 0.5) * Math.log(t) - t + Math.log(a);
}

/** cv Вейбулла при форме k: cv² = Γ(1+2/k)/Γ(1+1/k)² − 1 (строго убывает по k) */
export function weibullCv(k: number): number {
  const l1 = lnGammaFn(1 + 1 / k);
  const l2 = lnGammaFn(1 + 2 / k);
  return Math.sqrt(Math.max(0, Math.exp(l2 - 2 * l1) - 1));
}

/** границы формы k: cv(0,05) ≈ 4·10⁵, cv(10⁵) ≈ 1,3·10⁻⁵ — шире любого осмысленного разброса */
export const WEIBULL_K_LO = 0.05;
export const WEIBULL_K_HI = 1e5;
const weibullK = new Map<number, number>();
/**
 * Форма k Вейбулла по cv — бисекцией по ln k (cv(k) монотонна). Кэш по cv: в прогоне у шага одно cv,
 * а бисекция на каждый розыгрыш съела бы время. cv вне [cv(k_hi), cv(k_lo)] — громкий отказ, не «ближайшее».
 */
export function weibullShapeFromCv(cv: number): number {
  const hit = weibullK.get(cv);
  if (hit !== undefined) return hit;
  if (!(Number.isFinite(cv) && cv > 0)) throw new Error(`Вейбулл: cv должен быть конечным > 0, получено ${cv}`);
  if (cv > weibullCv(WEIBULL_K_LO) || cv < weibullCv(WEIBULL_K_HI)) throw new Error(`Вейбулл: cv ${cv} вне доступного диапазона формы`);
  let lo = Math.log(WEIBULL_K_LO);
  let hi = Math.log(WEIBULL_K_HI);
  for (let i = 0; i < 200; i++) {
    const m = (lo + hi) / 2;
    if (weibullCv(Math.exp(m)) > cv) lo = m; else hi = m;
    if (hi - lo <= 1e-13) break;
  }
  const k = Math.exp((lo + hi) / 2);
  if (weibullK.size > 4096) weibullK.clear();
  weibullK.set(cv, k);
  return k;
}

/* ── Б-507: эмпирическая форма по квантилям ─────────────────────────── */

/** Среднее и cv кусочно-линейной обратной функции: E X = Σ Δq·(x₀+x₁)/2, E X² = Σ Δq·(x₀²+x₀x₁+x₁²)/3 */
export function quantilePointsMoments(points: ReadonlyArray<readonly [number, number]>): { mean: number; cv: number } {
  let m1 = 0;
  let m2 = 0;
  for (let i = 1; i < points.length; i++) {
    const [q0, x0] = points[i - 1]!;
    const [q1, x1] = points[i]!;
    const dq = q1 - q0;
    m1 += (dq * (x0 + x1)) / 2;
    m2 += (dq * (x0 * x0 + x0 * x1 + x1 * x1)) / 3;
  }
  const v = Math.max(0, m2 - m1 * m1);
  return { mean: m1, cv: m1 > 0 ? Math.sqrt(v) / m1 : 0 };
}

/** Значение кусочно-линейной обратной функции в u ∈ [0, 1] (без масштаба). */
export function quantilePointsAt(points: ReadonlyArray<readonly [number, number]>, u: number): number {
  for (let i = 1; i < points.length; i++) {
    const [q1, x1] = points[i]!;
    if (u <= q1) {
      const [q0, x0] = points[i - 1]!;
      return x0 + ((u - q0) / (q1 - q0)) * (x1 - x0);
    }
  }
  return points[points.length - 1]![1];
}

/**
 * Проверка точек эмпирической формы ВРЕМЕНИ: ≥ 2 точки, q строго растёт от 0 до 1, x не убывает, x₀ ≥ 0,
 * среднее > 0. Возвращает причину или undefined.
 */
export function quantilePointsProblem(points: unknown): string | undefined {
  const fin = (x: unknown): boolean => typeof x === 'number' && Number.isFinite(x);
  if (!Array.isArray(points) || points.length < 2) return 'нужны хотя бы две точки [q, x]';
  for (let i = 0; i < points.length; i++) {
    const pt = points[i] as unknown;
    if (!Array.isArray(pt) || pt.length !== 2 || !fin(pt[0]) || !fin(pt[1])) return `точка ${i} должна быть парой конечных чисел [q, x]`;
    if (i > 0) {
      const prev = points[i - 1] as [number, number];
      if (!(pt[0] > prev[0])) return `q должен строго возрастать (точка ${i}: ${pt[0]} после ${prev[0]})`;
      if (pt[1] < prev[1]) return `x не может убывать (точка ${i}: ${pt[1]} после ${prev[1]})`;
    }
  }
  const p = points as Array<[number, number]>;
  if (p[0]![0] !== 0) return `первая точка должна быть q = 0 (минимум), получено q = ${p[0]![0]}`;
  if (p[p.length - 1]![0] !== 1) return `последняя точка должна быть q = 1 (максимум), получено q = ${p[p.length - 1]![0]}`;
  if (p[0]![1] < 0) return `время не бывает отрицательным: x при q = 0 равен ${p[0]![1]}`;
  if (!(quantilePointsMoments(p).mean > 0)) return 'среднее точек равно 0 — масштабировать нечего';
  return undefined;
}

/** Б-51/Б-507: проверка распределения ВРЕМЕНИ из файла (вид, среднее ≥ 0, cv, точки). Причина или undefined. */
export function timeDistProblem(d: unknown, opts: { allowZeroMean?: boolean } = {}): string | undefined {
  if (typeof d !== 'object' || d === null || Array.isArray(d)) return 'распределение — объект {kind, mean, …}';
  const o = d as Record<string, unknown>;
  const k = o['kind'];
  if (k !== 'exponential' && k !== 'lognormal' && k !== 'gamma' && k !== 'weibull' && k !== 'quantiles' && k !== 'deterministic') return `неизвестный вид «${String(k)}»`;
  const m = o['mean'];
  if (!(typeof m === 'number' && Number.isFinite(m) && (opts.allowZeroMean === true ? m >= 0 : m > 0))) return `среднее ${String(m)} — нужно конечное ${opts.allowZeroMean === true ? '≥ 0' : '> 0'}`;
  if (k === 'lognormal' || k === 'gamma' || k === 'weibull') {
    const cv = o['cv'];
    if (!(typeof cv === 'number' && Number.isFinite(cv) && cv >= 0)) return `cv ${String(cv)} — нужно конечное ≥ 0`;
    if (k === 'weibull' && cv > 0 && (cv > weibullCv(WEIBULL_K_LO) || cv < weibullCv(WEIBULL_K_HI))) return `cv ${cv} вне диапазона формы Вейбулла`;
  }
  if (k === 'quantiles') return quantilePointsProblem(o['points']);
  return undefined;
}

const quantMean = new WeakMap<object, number>();

export function sample(d: Dist, rng: Rng): number {
  // jidoka: неизвестный kind раньше молча возвращал undefined → NaN-время события
  // → «симуляция прошла» с нулевым потоком. Останавливаемся громко.
  switch (d.kind) {
    default:
      throw new Error(`sample: неизвестное распределение ${JSON.stringify(d)}`);
    case 'deterministic':
      return d.mean;
    case 'exponential': {
      // mean = 1/rate; inverse-CDF
      let u = rng();
      if (u >= 1) u = 1 - 1e-12;
      return -Math.log(1 - u) * d.mean;
    }
    case 'lognormal': {
      if (d.cv <= 0) return d.mean;
      const s2 = Math.log(1 + d.cv * d.cv);
      const mu = Math.log(d.mean) - s2 / 2;
      const sigma = Math.sqrt(s2);
      return Math.exp(mu + sigma * standardNormal(rng));
    }
    case 'gamma': {
      if (d.cv <= 0) return d.mean;
      const k = 1 / (d.cv * d.cv);
      // ревью 192f5fe №6: cv ≲ 1e-154 → k = ∞ → ∞·0 = NaN; при k > 1e12 разброс < 1e-6 среднего — это ровно mean
      if (!(k <= 1e12)) return d.mean;
      const scale = d.mean / k;
      // форма < 1: X(k) = X(k+1) · U^(1/k) (Марсалья–Цанг) — иначе алгоритм неприменим
      if (k < 1) return gammaUnit(k + 1, rng) * Math.pow(rng(), 1 / k) * scale;
      return gammaUnit(k, rng) * scale;
    }
    case 'weibull': {
      if (d.cv <= 0) return d.mean;
      const k = weibullShapeFromCv(d.cv);
      const lam = d.mean / Math.exp(lnGammaFn(1 + 1 / k));
      let u = rng();
      if (u >= 1) u = 1 - 1e-12;
      return lam * Math.pow(-Math.log(1 - u), 1 / k);
    }
    case 'quantiles': {
      let pm = quantMean.get(d.points);
      if (pm === undefined) {
        pm = quantilePointsMoments(d.points).mean;
        quantMean.set(d.points, pm);
      }
      return quantilePointsAt(d.points, rng()) * (d.mean / pm);
    }
  }
}

/* ══════════════ Ф25: нестационарная интенсивность λ(t) ══════════════ */

/**
 * Ступень расписания: интенсивность `rate` действует на полуинтервале
 * [предыдущий `until`, `until`). Для первой ступени левая граница — 0.
 */
export interface RateStep {
  /** правая граница ступени (строго возрастает по массиву) */
  until: number;
  /** интенсивность λ на ступени, ≥ 0 */
  rate: number;
}

/**
 * Профиль интенсивности во времени. Кусочно-постоянный (расписание) или волна.
 *
 * ⚠ `after` — ЯВНЫЙ выбор, а не умолчание «как-нибудь»: молчаливое «а дальше?»
 * в расписании — это ровно тот тип дыры, на котором в проекте уже горели
 * (метрика считалась по окну, которого нет). Значение по умолчанию `'zero'`
 * означает «рабочий день кончился, приходов больше нет».
 */
export type RateProfile =
  | {
      kind: 'piecewise';
      steps: RateStep[];
      /**
       * Что после последнего `until`:
       *  `'zero'`   — приходов больше нет (ПО УМОЛЧАНИЮ);
       *  `'hold'`   — держится λ последней ступени («…дальше λ=8»);
       *  `'repeat'` — расписание циклится с периодом = последний `until`.
       */
      after?: 'zero' | 'hold' | 'repeat';
    }
  | {
      /** λ(t) = base + amp·sin(2π·t/period + phase); требуется amp ≤ base (иначе λ<0) */
      kind: 'sinusoid';
      base: number;
      amp: number;
      period: number;
      /** фаза в радианах, по умолчанию 0 */
      phase?: number;
    };

/** Неоднородный пуассоновский поток (NSPP) как спецификация источника. */
export interface NsppSpec {
  kind: 'nspp';
  profile: RateProfile;
}

/** Что умеет источник: стационарное межприходное распределение ИЛИ λ(t). */
export type ArrivalSpec = Dist | NsppSpec;

/**
 * Проверка профиля. Громкая (jidoka): кривой профиль даёт не «странные числа»,
 * а зависший или пустой прогон, и это надо ловить на входе.
 */
export function validateRateProfile(p: RateProfile): void {
  if (p.kind === 'sinusoid') {
    if (!(Number.isFinite(p.period) && p.period > 0)) {
      throw new Error(`rateProfile: sinusoid.period должен быть конечным > 0, получено ${p.period}`);
    }
    if (!(Number.isFinite(p.base) && p.base >= 0)) {
      throw new Error(`rateProfile: sinusoid.base должен быть конечным ≥ 0, получено ${p.base}`);
    }
    if (!(Number.isFinite(p.amp) && p.amp >= 0)) {
      throw new Error(`rateProfile: sinusoid.amp должен быть конечным ≥ 0, получено ${p.amp}`);
    }
    // клампить λ к нулю молча нельзя: это меняет среднюю интенсивность и ломает
    // сверку «число прибытий ≈ интеграл λ», не сказав об этом ни слова
    if (p.amp > p.base) {
      throw new Error(`rateProfile: sinusoid amp=${p.amp} > base=${p.base} → λ(t) уходит в минус; урежь амплитуду`);
    }
    if (!(p.base + p.amp > 0)) throw new Error('rateProfile: sinusoid тождественно нулевой — источник не породит ничего');
    if (p.phase !== undefined && !Number.isFinite(p.phase)) {
      throw new Error(`rateProfile: sinusoid.phase должен быть конечным, получено ${p.phase}`);
    }
    return;
  }
  const { steps } = p;
  if (steps.length === 0) throw new Error('rateProfile: piecewise.steps пуст');
  let prev = 0;
  let maxRate = 0;
  for (let i = 0; i < steps.length; i++) {
    const s = steps[i]!;
    if (!(Number.isFinite(s.until) && s.until > prev)) {
      throw new Error(`rateProfile: piecewise.steps[${i}].until=${s.until} должен быть конечным и строго больше ${prev}`);
    }
    if (!(Number.isFinite(s.rate) && s.rate >= 0)) {
      throw new Error(`rateProfile: piecewise.steps[${i}].rate=${s.rate} должен быть конечным ≥ 0`);
    }
    prev = s.until;
    if (s.rate > maxRate) maxRate = s.rate;
  }
  if (maxRate <= 0) throw new Error('rateProfile: все ступени нулевые — источник не породит ничего');
}

/** Мгновенная интенсивность λ(t). */
export function rateAt(p: RateProfile, t: number): number {
  if (!(t >= 0)) throw new Error(`rateAt: время ${t} вне [0, ∞)`);
  if (p.kind === 'sinusoid') {
    return p.base + p.amp * Math.sin((2 * Math.PI * t) / p.period + (p.phase ?? 0));
  }
  const steps = p.steps;
  const last = steps[steps.length - 1]!;
  let x = t;
  if (t >= last.until) {
    const after = p.after ?? 'zero';
    if (after === 'zero') return 0;
    if (after === 'hold') return last.rate;
    x = t % last.until; // 'repeat'
  }
  for (const s of steps) if (x < s.until) return s.rate;
  return last.rate; // недостижимо при x < last.until, оставлено ради тотальности
}

/**
 * Мажоранта на отрезке: пара `{ rate, until }` такая, что λ(s) ≤ rate для всех
 * s ∈ [t, until). `until` может быть `Infinity`.
 *
 * Для кусочно-постоянного профиля мажоранта ТОЧНА (равна λ на ступени) —
 * поэтому прореживание там не отбраковывает ни одной точки, и при одной
 * ступени поток совпадает с обычным экспоненциальным ДРО-В-ДРО.
 */
export function rateMajorantAt(p: RateProfile, t: number): { rate: number; until: number } {
  if (p.kind === 'sinusoid') {
    // глобальная мажоранта: эффективность прореживания = base/(base+amp) ≥ 0.5,
    // т.к. валидация требует amp ≤ base. Кусочная мажоранта дала бы больше,
    // но и больше кода для поиска максимума синуса на подотрезке
    return { rate: p.base + p.amp, until: Number.POSITIVE_INFINITY };
  }
  const steps = p.steps;
  const last = steps[steps.length - 1]!;
  const period = last.until;
  let base = 0;
  let x = t;
  if (t >= period) {
    const after = p.after ?? 'zero';
    if (after === 'zero') return { rate: 0, until: Number.POSITIVE_INFINITY };
    if (after === 'hold') return { rate: last.rate, until: Number.POSITIVE_INFINITY };
    const k = Math.floor(t / period);
    base = k * period;
    x = t - base;
  }
  for (const s of steps) if (x < s.until) return { rate: s.rate, until: base + s.until };
  return { rate: last.rate, until: base + period };
}

/** Максимум λ по всему профилю (глобальная мажоранта). */
export function maxRate(p: RateProfile): number {
  if (p.kind === 'sinusoid') return p.base + p.amp;
  let m = 0;
  for (const s of p.steps) if (s.rate > m) m = s.rate;
  if ((p.after ?? 'zero') === 'zero') return m; // хвост нулевой, максимум не растёт
  return m;
}

/** ∫₀ˣ λ(s)ds — ЗАКРЫТАЯ форма, без численного интегрирования. */
function cumulativeRate(p: RateProfile, x: number): number {
  if (p.kind === 'sinusoid') {
    const w = (2 * Math.PI) / p.period;
    const ph = p.phase ?? 0;
    return p.base * x + (p.amp / w) * (Math.cos(ph) - Math.cos(w * x + ph));
  }
  const steps = p.steps;
  const last = steps[steps.length - 1]!;
  const period = last.until;
  /** ∫ по одному циклу до y ∈ [0, period] */
  const within = (y: number): number => {
    let acc = 0;
    let prev = 0;
    for (const s of steps) {
      const hi = Math.min(y, s.until);
      if (hi > prev) acc += (hi - prev) * s.rate;
      if (y <= s.until) break;
      prev = s.until;
    }
    return acc;
  };
  if (x <= period) return within(x);
  const full = within(period);
  const after = p.after ?? 'zero';
  if (after === 'zero') return full;
  if (after === 'hold') return full + (x - period) * last.rate;
  const k = Math.floor(x / period);
  return k * full + within(x - k * period);
}

/**
 * Λ(a,b) = ∫ₐᵇ λ(t)dt — ОЖИДАЕМОЕ число прибытий на интервале.
 * Это независимый от генератора маршрут: прореживание интеграл не считает,
 * поэтому сверка «сколько пришло» против Λ реально что-то проверяет.
 */
export function integratedRate(p: RateProfile, a: number, b: number): number {
  if (!(a >= 0) || !(b >= a)) throw new Error(`integratedRate: требуется 0 ≤ a ≤ b, получено a=${a}, b=${b}`);
  return cumulativeRate(p, b) - cumulativeRate(p, a);
}

/** Средняя интенсивность λ̄ на окне [a,b]. */
export function meanRate(p: RateProfile, a: number, b: number): number {
  if (!(b > a)) throw new Error(`meanRate: требуется b > a, получено a=${a}, b=${b}`);
  return integratedRate(p, a, b) / (b - a);
}

/** Предохранитель от зацикливания прореживания (отказы + переходы по ступеням). */
export const THINNING_STEP_BUDGET = 1_000_000;

/**
 * Следующий момент прибытия НЕОДНОРОДНОГО пуассоновского потока, метод
 * прореживания (Lewis & Shedler, 1979) с КУСОЧНОЙ мажорантой.
 *
 * Почему не «взять Exp со средним 1/λ(t) прямо сейчас»: это порождает процесс
 * восстановления, а не пуассоновский. Он совпадает с NSPP только там, где λ
 * постоянна, и систематически врёт на переходах — число прибытий перестаёт
 * быть пуассоновским со средним Λ(a,b), а именно на этом стоит вся сверка.
 *
 * Почему прореживание, а не обращение Λ⁻¹: Λ⁻¹ надо выводить и кодить заново
 * под КАЖДЫЙ вид профиля, а мажоранта нужна одна. При этом здесь взята не
 * глобальная мажоранта (у неё эффективность λ̄/λmax — для профиля «5/25/5»
 * это 40 %), а кусочная: на ступени она совпадает с λ, и отбраковки нет вовсе.
 *
 * Экспонента берётся НЕ по кусочкам, а «квотой» E ~ Exp(1), которую съедает
 * интеграл мажоранты. Это ровно тот же процесс (свойство отсутствия памяти),
 * но один розыгрыш `rngExp` на кандидата независимо от числа пересечённых
 * границ — иначе редкий поток на частом расписании выжирал бы предохранитель.
 *
 * Возвращает `Infinity`, если прибытий больше не будет (расписание кончилось).
 */
export function nextArrivalTime(p: RateProfile, from: number, rngExp: Rng, rngAcc: Rng): number {
  let t = from;
  const periodic = p.kind === 'piecewise' && (p.after ?? 'zero') === 'repeat';
  const period = periodic ? (p as { steps: RateStep[] }).steps[(p as { steps: RateStep[] }).steps.length - 1]!.until : 0;
  const cycleIntegral = periodic ? integratedRate(p, 0, period) : 0;

  for (let guard = 0; guard < THINNING_STEP_BUDGET; guard++) {
    // ── квота мажорантного процесса: 1 розыгрыш на кандидата
    let u = rngExp();
    if (u >= 1) u = 1 - 1e-12;
    let e = -Math.log(1 - u);

    // перемотка целыми циклами: ∫ мажоранты за период не зависит от фазы,
    // поэтому редкий поток на частом расписании не гоняет границы по одной
    if (periodic && cycleIntegral > 0 && e > cycleIntegral) {
      const k = Math.floor(e / cycleIntegral);
      t += k * period;
      e -= k * cycleIntegral;
    }

    let cand = Number.NaN;
    for (let inner = 0; inner < THINNING_STEP_BUDGET; inner++) {
      const m = rateMajorantAt(p, t);
      if (m.rate > 0) {
        const capacity = m.rate * (m.until - t);
        if (e < capacity) {
          const c = t + e / m.rate;
          if (c < m.until) {
            cand = c;
            break;
          }
          // округление вынесло кандидата ровно на границу — считаем переходом
        }
        e -= capacity;
      } else if (!Number.isFinite(m.until)) {
        return Number.POSITIVE_INFINITY; // расписание кончилось насовсем
      }
      if (!(m.until > t)) {
        throw new Error(`nextArrivalTime: расписание не двигает время вперёд в t=${t} (потеря точности?)`);
      }
      t = m.until;
    }
    if (!Number.isFinite(cand)) {
      throw new Error(`nextArrivalTime: не нашёл кандидата за ${THINNING_STEP_BUDGET} шагов от t=${from}`);
    }

    // ── отбраковка: принять с вероятностью λ(cand)/M
    const m = rateMajorantAt(p, cand);
    const lam = rateAt(p, cand);
    // на кусочно-постоянном профиле мажоранта ТОЧНА → розыгрыш не делается вовсе,
    // и поток дро-в-дро совпадает с обычным экспоненциальным источником
    if (lam >= m.rate || rngAcc() * m.rate < lam) return cand;
    t = cand;
  }
  throw new Error(`nextArrivalTime: предохранитель ${THINNING_STEP_BUDGET} исчерпан от t=${from}`);
}

/** Квадрат коэффициента вариации распределения (для сверки с Кингманом). */
export function cvSquared(d: Dist): number {
  switch (d.kind) {
    case 'deterministic':
      return 0;
    case 'exponential':
      return 1;
    case 'lognormal':
    case 'gamma':
    case 'weibull':
      return d.cv * d.cv;
    case 'quantiles':
      return quantilePointsMoments(d.points).cv ** 2;
  }
}

export function distMean(d: Dist): number {
  return d.mean;
}

/* ══════════════ Приход по записи: распределение СДВИГА (может быть < 0) ══════════════ */

/**
 * Эмпирическое распределение по квантилям: точки `[q, x]`, q строго растёт от 0 до 1
 * включительно, x не убывает; обратная функция распределения — ЛИНЕЙНАЯ интерполяция.
 *
 * Почему этот вид, а не «нормальное со сдвигом»:
 *  1) носитель ОГРАНИЧЕН снизу (`x` при q=0). Движку это нужно: ранний приход A = T + L < T
 *     происходит РАНЬШЕ плана, а время назад не идёт — событие плана заводится заранее, в
 *     T + min L. У нормального распределения min L = −∞, завести его заранее нельзя;
 *  2) это прямой формат замера: «раньше плана >1 ч 2%, медиана +1,2 ч, позже >3 ч 22%» —
 *     точки (0.02, −1), (0.5, 1.2), (0.78, 3); хвосты задаёт человек явно;
 *  3) проверяется точно: квантиль q_i выборки сходится ровно к x_i, без численного интеграла.
 */
export interface EmpiricalDist {
  kind: 'empirical';
  points: Array<[number, number]>;
}

/**
 * Распределение сдвига: обычное `Dist` (deterministic — любого знака, exponential/lognormal — ≥ 0)
 * или эмпирическое по квантилям. Отдельный тип, а не новый вид в `Dist`: `Dist` — это ВРЕМЕНА
 * (обслуживание, межприход), и отрицательное время там — ошибка, которую терять нельзя.
 */
export type ShiftDist = Dist | EmpiricalDist;

/** Проверка сдвига. Громкая: кривое распределение даёт не «странные числа», а ложный показатель. */
export function validateShiftDist(d: ShiftDist): void {
  const fin = (x: unknown): boolean => typeof x === 'number' && Number.isFinite(x);
  switch (d?.kind) {
    case 'deterministic':
      if (!fin(d.mean)) throw new Error(`сдвиг deterministic: mean должен быть конечным числом, получено ${d.mean}`);
      return;
    case 'exponential':
      if (!(fin(d.mean) && d.mean > 0)) throw new Error(`сдвиг exponential: mean должен быть > 0, получено ${d.mean}`);
      return;
    case 'lognormal':
      if (!(fin(d.mean) && d.mean > 0)) throw new Error(`сдвиг lognormal: mean должен быть > 0, получено ${d.mean}`);
      if (!(fin(d.cv) && d.cv >= 0)) throw new Error(`сдвиг lognormal: cv должен быть ≥ 0, получено ${d.cv}`);
      return;
    case 'empirical': {
      const p = d.points;
      if (!Array.isArray(p) || p.length < 2) throw new Error('сдвиг empirical: нужны хотя бы две точки [q, x]');
      for (let i = 0; i < p.length; i++) {
        const pt = p[i];
        if (!Array.isArray(pt) || pt.length !== 2 || !fin(pt[0]) || !fin(pt[1])) {
          throw new Error(`сдвиг empirical: точка ${i} должна быть парой конечных чисел [q, x]`);
        }
        if (i > 0) {
          if (!(pt[0] > p[i - 1]![0])) throw new Error(`сдвиг empirical: q должен строго возрастать (точка ${i}: ${pt[0]} после ${p[i - 1]![0]})`);
          if (pt[1] < p[i - 1]![1]) throw new Error(`сдвиг empirical: x не может убывать (точка ${i}: ${pt[1]} после ${p[i - 1]![1]})`);
        }
      }
      if (p[0]![0] !== 0) throw new Error(`сдвиг empirical: первая точка должна быть q=0 (минимум сдвига), получено q=${p[0]![0]}`);
      if (p[p.length - 1]![0] !== 1) throw new Error(`сдвиг empirical: последняя точка должна быть q=1 (максимум сдвига), получено q=${p[p.length - 1]![0]}`);
      return;
    }
    default:
      throw new Error(`сдвиг: неизвестное распределение ${JSON.stringify(d)}`);
  }
}

/** Нижняя граница носителя сдвига (до неё движок заводит событие плана заранее). */
export function shiftDistMin(d: ShiftDist): number {
  if (d.kind === 'empirical') return d.points[0]![1];
  if (d.kind === 'deterministic') return d.mean;
  return 0;
}

/** Розыгрыш сдвига. empirical — ровно одно обращение к ГСЧ (обратная функция). */
export function sampleShift(d: ShiftDist, rng: Rng): number {
  if (d.kind !== 'empirical') return sample(d, rng);
  return quantilePointsAt(d.points, rng());
}
