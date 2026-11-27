/**
 * Ф40 — оценка параметров модели ИЗ ЗАМЕРОВ пользователя (блок A «поворот на инструмент»).
 *
 * Здесь живёт обратная задача. Весь остальной `analytic` отвечает на вопрос
 * «дано λ и τ — какая будет очередь». Этот модуль отвечает на обратный:
 * «дан лог — какие у системы λ, τ, cv, и НАСКОЛЬКО МЫ В ЭТОМ УВЕРЕНЫ».
 *
 * Правило фазы (docs/plans/phase40-import.md §1): оценка без интервала — выдумка
 * с видом факта. λ̂=1.23 по 180 наблюдениям выглядит измерением, но при другом
 * дне замера будет 1.05 или 1.44. Поэтому наружу всегда выходит тройка
 * «значение + интервал + n», и ни одна функция не возвращает голое число.
 *
 * Зависимостей нет намеренно: `@ops/core` зависит от `@ops/analytic`, поэтому
 * обратный импорт замкнул бы цикл. ГСЧ для бутстрапа принимаем параметром —
 * детерминизм обеспечивает вызывающий (mulberry32 из core).
 */
import { mean, sampleSd, quantile, tCritical95, seMean, type Interval } from './stats.js';

/** Оценка с интервалом. `n` — на скольких наблюдениях построена (без него интервал не читается). */
export interface Estimate {
  value: number;
  ci: Interval;
  n: number;
}

/* ──────────────────── неполная гамма и квантиль χ² ────────────────────
 *
 * Нужны для ТОЧНОГО интервала пуассоновской интенсивности. Нормальное
 * приближение λ̂ ± 2·√N/T при малых N даёт отрицательную нижнюю границу
 * (N=3 → нижняя граница −0.46 событий в единицу времени), а отрицательной
 * интенсивности не бывает. Поэтому считаем через χ², как Garwood.
 */

/** ln Γ(x), аппроксимация Ланцоша (g=7, n=9). Точность ~1e-15 на нужном диапазоне. */
function lnGamma(x: number): number {
  const g = 7;
  const c = [
    0.99999999999980993, 676.5203681218851, -1259.1392167224028,
    771.32342877765313, -176.61502916214059, 12.507343278686905,
    -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7,
  ];
  if (x < 0.5) {
    // формула отражения: Γ(x)Γ(1−x) = π/sin(πx)
    return Math.log(Math.PI / Math.sin(Math.PI * x)) - lnGamma(1 - x);
  }
  const z = x - 1;
  let a = c[0]!;
  const t = z + g + 0.5;
  for (let i = 1; i < g + 2; i++) a += c[i]! / (z + i);
  return 0.5 * Math.log(2 * Math.PI) + (z + 0.5) * Math.log(t) - t + Math.log(a);
}

/**
 * Регуляризованная нижняя неполная гамма P(a,x) = γ(a,x)/Γ(a).
 * Ряд при x < a+1, непрерывная дробь иначе (Numerical Recipes, gser/gcf).
 */
function regularizedGammaP(a: number, x: number): number {
  if (x < 0 || a <= 0) return NaN;
  if (x === 0) return 0;
  if (x < a + 1) {
    // разложение в ряд
    let ap = a;
    let sum = 1 / a;
    let del = sum;
    for (let i = 0; i < 500; i++) {
      ap += 1;
      del *= x / ap;
      sum += del;
      if (Math.abs(del) < Math.abs(sum) * 1e-15) break;
    }
    return sum * Math.exp(-x + a * Math.log(x) - lnGamma(a));
  }
  // непрерывная дробь для Q(a,x), затем P = 1 − Q
  const tiny = 1e-300;
  let b = x + 1 - a;
  let c = 1 / tiny;
  let d = 1 / b;
  let h = d;
  for (let i = 1; i <= 500; i++) {
    const an = -i * (i - a);
    b += 2;
    d = an * d + b;
    if (Math.abs(d) < tiny) d = tiny;
    c = b + an / c;
    if (Math.abs(c) < tiny) c = tiny;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < 1e-15) break;
  }
  const q = Math.exp(-x + a * Math.log(x) - lnGamma(a)) * h;
  return 1 - q;
}

/** CDF распределения χ² с df степенями свободы. */
export function chiSquareCdf(x: number, df: number): number {
  if (df <= 0) return NaN;
  if (x <= 0) return 0;
  return regularizedGammaP(df / 2, x / 2);
}

/**
 * Квантиль χ²: такое x, что CDF(x, df) = p. Бисекция — CDF монотонна,
 * а скорость здесь никого не волнует (вызовов единицы, не миллионы).
 */
export function chiSquareQuantile(p: number, df: number): number {
  if (df <= 0 || p < 0 || p > 1) return NaN;
  if (p === 0) return 0;
  if (p === 1) return Infinity;
  // раздвигаем верхнюю границу, пока не перекроем p
  let hi = Math.max(df, 1);
  while (chiSquareCdf(hi, df) < p && hi < 1e12) hi *= 2;
  let lo = 0;
  for (let i = 0; i < 200; i++) {
    const mid = (lo + hi) / 2;
    if (chiSquareCdf(mid, df) < p) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

/* ──────────────────── интенсивность потока λ ──────────────────── */

/**
 * ТОЧНЫЙ интервал пуассоновской интенсивности (Garwood 1936) по числу событий
 * `count` за время наблюдения `window`:
 *   lo = χ²_{α/2}(2N) / (2T),   hi = χ²_{1−α/2}(2N+2) / (2T).
 *
 * При N=0 нижняя граница честно равна нулю — «ни одного события» не означает
 * «интенсивность нулевая», означает «верхняя граница вот такая».
 *
 * Пруф по таблицам: N=10, T=1 → (4.795, 18.390) — совпадает со справочными
 * значениями точного пуассоновского интервала.
 */
export function poissonRateCi(count: number, window: number, level = 0.95): Interval {
  if (window <= 0 || count < 0) return { lo: NaN, hi: NaN };
  const alpha = 1 - level;
  const lo = count === 0 ? 0 : chiSquareQuantile(alpha / 2, 2 * count) / (2 * window);
  const hi = chiSquareQuantile(1 - alpha / 2, 2 * count + 2) / (2 * window);
  return { lo, hi };
}

export interface RateEstimate extends Estimate {
  /** длительность окна наблюдения, по которому считалось */
  window: number;
  /** окно задано пользователем (true) или выведено из первого и последнего события */
  windowGiven: boolean;
}

/**
 * Интенсивность входящего потока по меткам поступления.
 *
 * ⚠ Тонкость, которая тихо завышает λ на десятки процентов. Если окно
 * наблюдения не задано, соблазнительно взять T = t_max − t_min и λ̂ = N/T.
 * Это СМЕЩЕНО: окно ужато ровно до крайних событий, то есть до отрезка, на
 * концах которого события заведомо есть. Несмещённая оценка в этом случае —
 * (N−1)/(t_max − t_min): между N событиями ровно N−1 промежутков.
 * При N=200 разница 0.5%, при N=6 — уже 20%.
 *
 * Поэтому: окно задано → N/T; не задано → (N−1)/(t_max−t_min) и пометка
 * `windowGiven: false`, чтобы интерфейс мог сказать об этом вслух.
 */
export function estimateArrivalRate(
  arrivals: readonly number[],
  window?: { from: number; to: number },
  level = 0.95,
): RateEstimate {
  const n = arrivals.length;
  if (window) {
    const T = window.to - window.from;
    if (T <= 0) return { value: NaN, ci: { lo: NaN, hi: NaN }, n, window: T, windowGiven: true };
    return { value: n / T, ci: poissonRateCi(n, T, level), n, window: T, windowGiven: true };
  }
  if (n < 2) return { value: NaN, ci: { lo: NaN, hi: NaN }, n, window: NaN, windowGiven: false };
  const sorted = [...arrivals].sort((a, b) => a - b);
  const T = sorted[n - 1]! - sorted[0]!;
  if (T <= 0) return { value: NaN, ci: { lo: NaN, hi: NaN }, n, window: T, windowGiven: false };
  // интервалов N−1, и интервал доверия строим тоже по N−1 «событиям»
  return { value: (n - 1) / T, ci: poissonRateCi(n - 1, T, level), n, window: T, windowGiven: false };
}

/** Межприбытийные интервалы (по возрастанию времени). */
export function interarrivals(arrivals: readonly number[]): number[] {
  const sorted = [...arrivals].sort((a, b) => a - b);
  const out: number[] = [];
  for (let i = 1; i < sorted.length; i++) out.push(sorted[i]! - sorted[i - 1]!);
  return out;
}

/* ──────────────────── время обслуживания τ и его cv ──────────────────── */

/**
 * Среднее время обслуживания с t-интервалом.
 * t, а не z: при n<30 z-интервал уже настоящего, потому что делает вид, будто
 * s известна точно. На малых выборках это ровно та ошибка, ради которой фаза и
 * затевалась.
 */
export function estimateServiceTime(durations: readonly number[]): Estimate {
  const n = durations.length;
  if (n < 2) return { value: n === 1 ? durations[0]! : NaN, ci: { lo: NaN, hi: NaN }, n };
  const m = mean(durations);
  const half = tCritical95(n - 1) * seMean(durations);
  return { value: m, ci: { lo: m - half, hi: m + half }, n };
}

/**
 * Перцентильный бутстрап: пересобираем выборку с возвращением B раз и берём
 * перцентили статистики. Нужен для cv, у которого при неизвестном распределении
 * честного аналитического интервала нет: дельта-метод (`seCv` в stats.ts)
 * предполагает лёгкие хвосты, а времена обслуживания почти всегда скошены,
 * и на них дельта-интервал систематически УЖЕ правды.
 *
 * `rng` — снаружи: модуль остаётся детерминированным и не тянет @ops/core.
 */
export function bootstrapCi(
  xs: readonly number[],
  stat: (sample: readonly number[]) => number,
  rng: () => number,
  opts: { resamples?: number; level?: number } = {},
): Interval {
  const n = xs.length;
  const B = opts.resamples ?? 2000;
  const level = opts.level ?? 0.95;
  if (n < 2) return { lo: NaN, hi: NaN };
  const stats: number[] = [];
  const buf = new Array<number>(n);
  for (let b = 0; b < B; b++) {
    for (let i = 0; i < n; i++) buf[i] = xs[Math.floor(rng() * n) % n]!;
    const s = stat(buf);
    // непосчитавшиеся пересборки не подменяем нулём: молча съеденный NaN
    // сдвинул бы перцентили к нулю и сузил интервал (см. правило про NaN→0)
    if (Number.isFinite(s)) stats.push(s);
  }
  if (stats.length < 2) return { lo: NaN, hi: NaN };
  stats.sort((a, b) => a - b);
  const alpha = 1 - level;
  return { lo: quantile(stats, alpha / 2), hi: quantile(stats, 1 - alpha / 2) };
}

/** Коэффициент вариации с бутстрап-интервалом. */
export function estimateCvCi(
  durations: readonly number[],
  rng: () => number,
  opts: { resamples?: number; level?: number } = {},
): Estimate {
  const n = durations.length;
  const cv = (xs: readonly number[]): number => sampleSd(xs) / mean(xs);
  if (n < 2) return { value: NaN, ci: { lo: NaN, hi: NaN }, n };
  return { value: cv(durations), ci: bootstrapCi(durations, cv, rng, opts), n };
}

/* ──────────────────── jidoka: когда оценка врёт ──────────────────── */

export type DiagnosisLevel = 'ok' | 'warn' | 'stop';

export interface Diagnosis {
  code: 'nonstationary' | 'bursty' | 'censored' | 'thin' | 'autocorrelated';
  level: DiagnosisLevel;
  message: string;
  /** число, на котором основан вердикт — чтобы спорить было с чем */
  detail: number;
}

/**
 * Стационарность потока: делим окно на `parts` равных кусков, считаем λ в каждом
 * и смотрим, пересекаются ли доверительные интервалы крайних.
 *
 * Зачем: единое λ существует только у стационарного потока. Если утром 40
 * заявок в час, а вечером 90, то «в среднем 65» не описывает НИ ОДИН реальный
 * час, и M/M/c по такому среднему занизит очередь в пик. Это ровно предмет Ф25.
 *
 * Вердикт по НЕПЕРЕСЕЧЕНИЮ интервалов, а не по разнице точечных оценок:
 * на маленьких кусках точки пляшут всегда, и порог «отличаются вдвое» дал бы
 * лампочку, которая горит постоянно.
 */
export function checkStationarity(
  arrivals: readonly number[],
  window: { from: number; to: number },
  parts = 4,
): Diagnosis | null {
  const T = window.to - window.from;
  if (T <= 0 || parts < 2 || arrivals.length < parts * 2) return null;
  const width = T / parts;
  const rates: Interval[] = [];
  for (let k = 0; k < parts; k++) {
    const a = window.from + k * width;
    const b = a + width;
    const cnt = arrivals.filter((t) => t >= a && t < b).length;
    rates.push(poissonRateCi(cnt, width));
  }
  let maxLo = -Infinity;
  let minHi = Infinity;
  let loK = 0;
  let hiK = 0;
  rates.forEach((r, k) => {
    if (r.lo > maxLo) { maxLo = r.lo; loK = k; }
    if (r.hi < minHi) { minHi = r.hi; hiK = k; }
  });
  if (maxLo <= minHi) return null; // интервалы пересекаются — единое λ правдоподобно
  const ratio = maxLo / Math.max(minHi, 1e-12);
  return {
    code: 'nonstationary',
    level: 'stop',
    message:
      `Поток нестационарен: интенсивность в куске ${loK + 1} и в куске ${hiK + 1} ` +
      `различается заведомо (интервалы не пересекаются). Единого λ у этих данных нет — ` +
      `среднее не описывает ни один реальный период.`,
    detail: ratio,
  };
}

/**
 * Пачечность: cv межприбытийных интервалов. У пуассоновского потока cv=1.
 * При cv≫1 заявки приходят пачками, и Erlang C занизит очередь в разы —
 * формула считает, что поток «размазан».
 */
export function checkBurstiness(arrivals: readonly number[], rng: () => number): Diagnosis | null {
  const gaps = interarrivals(arrivals);
  if (gaps.length < 10) return null;
  const est = estimateCvCi(gaps, rng, { resamples: 500 });
  if (!Number.isFinite(est.ci.lo) || !Number.isFinite(est.ci.hi)) return null;
  if (est.ci.lo > 1) {
    return {
      code: 'bursty',
      level: 'warn',
      message:
        `Поток пачечный: cv межприбытий ${est.value.toFixed(2)} (интервал ` +
        `${est.ci.lo.toFixed(2)}–${est.ci.hi.toFixed(2)}) заведомо больше 1. ` +
        `Формулы для пуассоновского входа занизят очередь — считать по Кингману.`,
      detail: est.value,
    };
  }
  if (est.ci.hi < 1) {
    return {
      code: 'bursty',
      level: 'warn',
      message:
        `Поток регулярнее пуассоновского: cv ${est.value.toFixed(2)} (интервал ` +
        `${est.ci.lo.toFixed(2)}–${est.ci.hi.toFixed(2)}) заведомо меньше 1. ` +
        `Пуассоновские формулы ЗАВЫСЯТ очередь — оценка будет пессимистичной.`,
      detail: est.value,
    };
  }
  return null;
}

/**
 * Цензурирование справа: заявки, начатые в окне и не завершённые к его концу.
 * Выкинуть их из выборки τ — значит систематически выкинуть САМЫЕ ДОЛГИЕ и
 * получить оптимистичное среднее. В этом проекте «метрика по выжившим» всплывала
 * уже трижды (челленджи Ф20, p95 повторов Ф29, запись прогона Ф23), поэтому
 * доля цензурированных считается и показывается всегда.
 */
export function checkCensoring(completed: number, censored: number): Diagnosis | null {
  const total = completed + censored;
  if (total === 0 || censored === 0) return null;
  const share = censored / total;
  return {
    code: 'censored',
    level: share > 0.05 ? 'stop' : 'warn',
    message:
      `${censored} из ${total} заявок (${(share * 100).toFixed(1)}%) не завершились до конца окна. ` +
      `Они исключены из оценки времени обслуживания — а это самые долгие заявки, ` +
      `поэтому τ занижено.`,
    detail: share,
  };
}

/** Мало данных: интервал шире самой оценки — число есть, знания нет. */
export function checkThinData(est: Estimate, what: string): Diagnosis | null {
  if (est.n === 0) return null;
  const width = est.ci.hi - est.ci.lo;
  if (!Number.isFinite(width) || est.value === 0) {
    return { code: 'thin', level: 'stop', message: `${what}: данных не хватает даже на интервал (n=${est.n}).`, detail: est.n };
  }
  const rel = width / Math.abs(est.value);
  if (rel < 0.5) return null;
  return {
    code: 'thin',
    level: rel > 1 ? 'stop' : 'warn',
    message:
      `${what}: интервал ${(rel * 100).toFixed(0)}% от оценки (n=${est.n}). ` +
      `Решения на таком числе принимать нельзя — нужно больше наблюдений.`,
    detail: rel,
  };
}

/* ─────────── автокорреляция: интервал у́же, чем кажется (найдено аудитом v5) ─────────── */

/**
 * Автокорреляция первого порядка (lag-1) выборки.
 *
 * Зачем она здесь: t-интервал и бутстрап предполагают НЕЗАВИСИМЫЕ наблюдения.
 * В логах реальных систем времена обслуживания независимыми почти никогда не
 * бывают — их связывают разогрев, усталость, батчи, общая загрузка. Каждое
 * следующее наблюдение несёт меньше новой информации, чем предполагает формула,
 * и интервал выходит уже реального.
 */
export function lag1Autocorrelation(xs: readonly number[]): number {
  const n = xs.length;
  if (n < 3) return 0;
  const m = xs.reduce((a, b) => a + b, 0) / n;
  let num = 0;
  let den = 0;
  for (let i = 0; i < n; i++) {
    const d = xs[i]! - m;
    den += d * d;
    if (i > 0) num += d * (xs[i - 1]! - m);
  }
  return den > 0 ? num / den : 0;
}

/**
 * Эффективный размер выборки при автокорреляции AR(1): `n_eff = n·(1−r₁)/(1+r₁)`.
 *
 * Смысл прямой: 200 наблюдений с r₁=0.6 несут столько же информации, сколько 50
 * независимых. Формула классическая (поправка Бартлетта); при r₁≤0 не
 * «награждаем» отрицательной корреляцией — возвращаем n, чтобы оценка оставалась
 * консервативной.
 */
export function effectiveSampleSize(n: number, r1: number): number {
  if (!(n > 0)) return 0;
  if (!(r1 > 0)) return n;
  const capped = Math.min(r1, 0.99);
  return Math.max(2, (n * (1 - capped)) / (1 + capped));
}

/**
 * Детектор: наблюдения автокоррелированы, значит объявленный интервал уже реального.
 *
 * Порог значимости — стандартный `±2/√n` для белого шума. Числа в сообщении не
 * риторические, а ЗАМЕРЕННЫЕ (см. `inference-autocorr.test.ts`): на AR(1)-выборке
 * из 200 точек 95%-интервал среднего накрывает истину в **84.8%** случаев при
 * r₁=0.3, в **68.0%** при 0.6 и в **51.2%** при 0.8. То есть при сильной
 * автокорреляции «95%-интервал» — это фактически монетка.
 *
 * Мы НЕ правим интервал молча: подмена ширины по модельной формуле выдала бы одно
 * допущение за измерение. Инструмент обязан сказать, во сколько раз он ошибается,
 * и назвать эффективный размер выборки.
 */
export function checkAutocorrelation(xs: readonly number[], what: string): Diagnosis | null {
  const n = xs.length;
  if (n < 20) return null; // на коротких рядах сама оценка r₁ — шум
  const r1 = lag1Autocorrelation(xs);
  const threshold = 2 / Math.sqrt(n);
  if (r1 <= threshold) return null;
  const nEff = effectiveSampleSize(n, r1);
  const widen = Math.sqrt(n / nEff);
  return {
    code: 'autocorrelated',
    level: r1 > 0.3 ? 'stop' : 'warn',
    message:
      `${what}: наблюдения автокоррелированы (r₁=${r1.toFixed(2)} при пороге ${threshold.toFixed(2)}). ` +
      `Формулы интервала предполагают независимость, поэтому он ${widen.toFixed(1)}× у́же реального: ` +
      `${n} наблюдений несут информации примерно как ${Math.round(nEff)} независимых. ` +
      'Замер: при r₁=0.6 «95%-интервал» накрывает истину лишь в 68% случаев.',
    detail: r1,
  };
}
