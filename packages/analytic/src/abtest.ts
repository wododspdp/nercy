/**
 * Ф47 — A/B-тестирование: мощность, подглядывание, множественность, хвост, деньги.
 *
 * ── Зачем этот модуль, если статистика уже есть ─────────────────────────────
 *
 * В проекте уже живут интервалы (`inference.ts`), SPC с ARL и ложными тревогами
 * (`spc.ts`) и симулятор, который умеет порождать данные с ИЗВЕСТНОЙ истиной.
 * A/B-тест — это ровно та же машинерия, повёрнутая в сторону решения «катить или
 * не катить». Новое здесь не «посчитай p-value», а пять мест, где ошибаются:
 *
 *  1. МОЩНОСТЬ. «Не значимо» — это не «эффекта нет», это «мы бы его и не увидели».
 *     При базовой конверсии 10% и приросте в 1 п.п. тест на 1000 наблюдений в
 *     группе имеет мощность ≈16% — то есть в пяти случаях из шести реальный
 *     эффект будет объявлен отсутствующим.
 *  2. ПОДГЛЯДЫВАНИЕ. Остановка «как только стало значимо» превращает номинальные
 *     5% в десятки процентов. Число замерено симуляцией, см. `PEEKING_TYPE_I`.
 *  3. МНОЖЕСТВЕННОСТЬ. 20 метрик при α=0.05 дают 64.2% шанса, что хотя бы одна
 *     «значима» просто так. Поправки чинят это ценой мощности — цена считается.
 *  4. ХВОСТ ≠ СРЕДНЕЕ. Конверсия — доля, время отклика — распределение с хвостом.
 *     При cv≈2 t-критерий по средним и сравнение p95 систематически расходятся:
 *     среднее молчит, хвост кричит (и наоборот). Это стык A/B с очередями.
 *  5. ЗНАЧИМО ≠ ВЫГОДНО. Эффект может быть достоверным и при этом не окупать
 *     внедрение. Проверка идёт на ГРАНИЦАХ интервала эффекта (правило Ф41),
 *     а не по точечной оценке.
 *
 * ── Анти-циркулярность ──────────────────────────────────────────────────────
 *
 * Мощность и уровень ложных срабатываний НЕЛЬЗЯ проверять той же формулой,
 * которая их считает. Поэтому здесь есть второй, независимый маршрут:
 * `simulatePowerProportion` тянет ЧЕСТНЫЕ бернуллиевские наблюдения (по одному
 * броску на посетителя, без нормального приближения) и считает долю прогонов,
 * где тест сработал. Расхождение формулы и симуляции — измеряемая величина,
 * названная в тестах числом, а не спрятанная в допуск.
 *
 * То же с распределением Стьюдента: `tCdf` считается через неполную бета-функцию
 * (непрерывная дробь), а сверяется с ОПУБЛИКОВАННОЙ таблицей `tCritical95` из
 * `stats.ts` — два независимых источника одной истины.
 */
import { normCdf } from './spc.js';
import { normInv } from './newsvendor.js';
import { mean, sampleVariance, quantileUnsorted, type Interval } from './stats.js';
import { npv, cashFlowPayback } from './finance.js';

/* ═══════════════════════ 0. вспомогательное: t-распределение ═══════════════════════ */

/**
 * ln Γ(x) — Ланцош (g=7). Дубль того, что лежит приватно в `inference.ts`.
 * Дублируется намеренно: там он приватен, а тащить его наружу ради одного
 * модуля — расширять публичный контракт без нужды. Точность ~1e-15.
 */
function lnGamma(x: number): number {
  const g = 7;
  const c = [
    0.99999999999980993, 676.5203681218851, -1259.1392167224028,
    771.32342877765313, -176.61502916214059, 12.507343278686905,
    -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7,
  ];
  if (x < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * x)) - lnGamma(1 - x);
  const z = x - 1;
  let a = c[0]!;
  const t = z + g + 0.5;
  for (let i = 1; i < g + 2; i++) a += c[i]! / (z + i);
  return 0.5 * Math.log(2 * Math.PI) + (z + 0.5) * Math.log(t) - t + Math.log(a);
}

/** Непрерывная дробь для неполной бета-функции (Numerical Recipes, betacf). */
function betaContinuedFraction(a: number, b: number, x: number): number {
  const tiny = 1e-300;
  const qab = a + b;
  const qap = a + 1;
  const qam = a - 1;
  let c = 1;
  let d = 1 - (qab * x) / qap;
  if (Math.abs(d) < tiny) d = tiny;
  d = 1 / d;
  let h = d;
  for (let m = 1; m <= 300; m++) {
    const m2 = 2 * m;
    let aa = (m * (b - m) * x) / ((qam + m2) * (a + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < tiny) d = tiny;
    c = 1 + aa / c;
    if (Math.abs(c) < tiny) c = tiny;
    d = 1 / d;
    h *= d * c;
    aa = (-(a + m) * (qab + m) * x) / ((a + m2) * (qap + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < tiny) d = tiny;
    c = 1 + aa / c;
    if (Math.abs(c) < tiny) c = tiny;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < 1e-14) break;
  }
  return h;
}

/** Регуляризованная неполная бета I_x(a,b). */
export function incompleteBeta(x: number, a: number, b: number): number {
  if (!(x >= 0 && x <= 1)) return NaN;
  if (x === 0) return 0;
  if (x === 1) return 1;
  const front = Math.exp(
    lnGamma(a + b) - lnGamma(a) - lnGamma(b) + a * Math.log(x) + b * Math.log(1 - x),
  );
  return x < (a + 1) / (a + b + 2)
    ? (front * betaContinuedFraction(a, b, x)) / a
    : 1 - (Math.exp(
      lnGamma(a + b) - lnGamma(a) - lnGamma(b) + b * Math.log(1 - x) + a * Math.log(x),
    ) * betaContinuedFraction(b, a, 1 - x)) / b;
}

/**
 * CDF распределения Стьюдента с `df` степенями свободы.
 * Маршрут: I_x(df/2, 1/2) при x = df/(df + t²) — независим от таблицы
 * `tCritical95` в `stats.ts`, поэтому их совпадение — настоящая сверка.
 */
export function tCdf(t: number, df: number): number {
  if (!(df > 0) || !Number.isFinite(t)) return NaN;
  const x = df / (df + t * t);
  const half = 0.5 * incompleteBeta(x, df / 2, 0.5);
  return t > 0 ? 1 - half : half;
}

/** Квантиль Стьюдента: такое t, что tCdf(t, df) = p. Бисекция (CDF монотонна). */
export function tQuantile(p: number, df: number): number {
  if (!(df > 0) || !(p > 0 && p < 1)) return NaN;
  let lo = -1e3;
  let hi = 1e3;
  for (let i = 0; i < 200; i++) {
    const mid = (lo + hi) / 2;
    if (tCdf(mid, df) < p) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

/** Двусторонний z-критический для уровня α: z_{1−α/2}. */
export function zTwoSided(alpha: number): number {
  if (!(alpha > 0 && alpha < 1)) throw new Error('zTwoSided: α в (0,1)');
  return normInv(1 - alpha / 2);
}

/* ═══════════════════════ 1. доли: тест, интервалы ═══════════════════════ */

export interface ProportionTestResult {
  /** наблюдённая доля контроля */
  pControl: number;
  /** наблюдённая доля варианта */
  pTreatment: number;
  /** абсолютная разница долей (вариант − контроль) */
  diff: number;
  /** относительный прирост, доля от базы (NaN при нулевой базе) */
  relativeLift: number;
  z: number;
  pValue: number;
  significant: boolean;
  /** интервал на РАЗНИЦЕ долей (Ньюкомб, см. `diffProportionCiNewcombe`) */
  diffCi: Interval;
}

/**
 * Двусторонний z-тест разницы двух долей с ОБЪЕДИНЁННОЙ оценкой дисперсии
 * (стандартный вариант при H₀: p₁ = p₂).
 *
 * Возвращает и интервал на разнице — потому что «значимо/не значимо» без
 * величины эффекта не решение, а лампочка.
 */
export function proportionZTest(
  xControl: number, nControl: number,
  xTreatment: number, nTreatment: number,
  alpha = 0.05,
): ProportionTestResult {
  if (!(nControl > 0 && nTreatment > 0)) throw new Error('proportionZTest: n > 0');
  const p1 = xControl / nControl;
  const p2 = xTreatment / nTreatment;
  const pPool = (xControl + xTreatment) / (nControl + nTreatment);
  const se = Math.sqrt(pPool * (1 - pPool) * (1 / nControl + 1 / nTreatment));
  const z = se > 0 ? (p2 - p1) / se : 0;
  const pValue = 2 * (1 - normCdf(Math.abs(z)));
  return {
    pControl: p1,
    pTreatment: p2,
    diff: p2 - p1,
    relativeLift: p1 > 0 ? (p2 - p1) / p1 : NaN,
    z,
    pValue,
    significant: pValue < alpha,
    diffCi: diffProportionCiNewcombe(xControl, nControl, xTreatment, nTreatment, 1 - alpha),
  };
}

/**
 * Интервал Уилсона (score) для одной доли. В отличие от Вальда не схлопывается
 * при x=0 или x=n и держит номинальное покрытие на малых n.
 */
export function wilsonCi(x: number, n: number, level = 0.95): Interval {
  if (!(n > 0)) return { lo: NaN, hi: NaN };
  const z = zTwoSided(1 - level);
  const p = x / n;
  const z2 = z * z;
  const denom = 1 + z2 / n;
  const center = (p + z2 / (2 * n)) / denom;
  const half = (z / denom) * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n));
  return { lo: Math.max(0, center - half), hi: Math.min(1, center + half) };
}

/** Интервал Вальда на разнице долей — тот, который все пишут и который течёт. */
export function diffProportionCiWald(
  x1: number, n1: number, x2: number, n2: number, level = 0.95,
): Interval {
  const p1 = x1 / n1;
  const p2 = x2 / n2;
  const z = zTwoSided(1 - level);
  const se = Math.sqrt((p1 * (1 - p1)) / n1 + (p2 * (1 - p2)) / n2);
  return { lo: p2 - p1 - z * se, hi: p2 - p1 + z * se };
}

/**
 * Гибридный score-интервал Ньюкомба на разнице долей: границы собираются из
 * ВИЛСОНОВСКИХ интервалов каждой доли.
 *
 * Зачем второй маршрут: интервал Вальда при малых долях (а конверсии почти всегда
 * малы) систематически у́же номинала — замер в тестах называет насколько.
 * Ньюкомб держит покрытие и на p≈0.02, и на n≈200.
 */
export function diffProportionCiNewcombe(
  x1: number, n1: number, x2: number, n2: number, level = 0.95,
): Interval {
  const a = wilsonCi(x1, n1, level);
  const b = wilsonCi(x2, n2, level);
  const p1 = x1 / n1;
  const p2 = x2 / n2;
  const lo = (p2 - p1) - Math.sqrt((p2 - b.lo) ** 2 + (a.hi - p1) ** 2);
  const hi = (p2 - p1) + Math.sqrt((b.hi - p2) ** 2 + (p1 - a.lo) ** 2);
  return { lo, hi };
}

/* ═══════════════════════ 2. мощность и MDE ═══════════════════════ */

/**
 * Мощность двустороннего теста двух долей при размере `nPerArm` в каждой группе:
 *
 *   power = Φ( (|δ|·√n − z_{1−α/2}·√(2·p̄·q̄)) / √(p₀q₀ + p₁q₁) ),  p̄ = (p₀+p₁)/2.
 *
 * Формула нормального приближения (дисперсия под H₀ — объединённая, под H₁ —
 * раздельная). Её ПРАВДИВОСТЬ проверяется симуляцией, а не верой:
 * см. `simulatePowerProportion` и тесты.
 */
export function powerProportion(
  pControl: number, pTreatment: number, nPerArm: number, alpha = 0.05,
): number {
  if (!(nPerArm > 0)) return NaN;
  const delta = Math.abs(pTreatment - pControl);
  if (delta === 0) return alpha; // при нулевом эффекте «мощность» = уровень значимости
  const pBar = (pControl + pTreatment) / 2;
  const sdNull = Math.sqrt(2 * pBar * (1 - pBar));
  const sdAlt = Math.sqrt(pControl * (1 - pControl) + pTreatment * (1 - pTreatment));
  if (!(sdAlt > 0)) return 1;
  const z = zTwoSided(alpha);
  return normCdf((delta * Math.sqrt(nPerArm) - z * sdNull) / sdAlt);
}

/**
 * Размер выборки НА ГРУППУ для обнаружения абсолютного эффекта `absoluteMde`:
 *
 *   n = ⌈ [z_{1−α/2}·√(2p̄q̄) + z_power·√(p₀q₀ + p₁q₁)]² / δ² ⌉
 *
 * Пруф внешним якорем: p₀=0.10, δ=0.02, α=0.05, power=0.80 → 3841 на группу —
 * совпадает со стандартными калькуляторами размера выборки.
 */
export function sampleSizePerArmProportion(
  pControl: number, absoluteMde: number, alpha = 0.05, power = 0.8,
): number {
  const delta = Math.abs(absoluteMde);
  if (!(delta > 0)) return Infinity;
  const pTreatment = Math.min(1, Math.max(0, pControl + delta));
  const pBar = (pControl + pTreatment) / 2;
  const sdNull = Math.sqrt(2 * pBar * (1 - pBar));
  const sdAlt = Math.sqrt(pControl * (1 - pControl) + pTreatment * (1 - pTreatment));
  const num = zTwoSided(alpha) * sdNull + normInv(power) * sdAlt;
  return Math.ceil((num * num) / (delta * delta));
}

/**
 * Обратная задача: какой минимальный эффект (абсолютный) ловится с заданной
 * мощностью при УЖЕ имеющемся размере выборки. Бисекция по δ — `powerProportion`
 * монотонно растёт по δ.
 *
 * Это то самое число, которого не хватает при выводе «эффекта нет»: если MDE
 * дизайна 3 п.п., а бизнес ждал 1 п.п., тест не мог ответить на вопрос в принципе.
 */
export function mdeProportion(
  pControl: number, nPerArm: number, alpha = 0.05, power = 0.8,
): number {
  if (!(nPerArm > 0)) return NaN;
  let lo = 0;
  let hi = Math.max(1e-9, 1 - pControl - 1e-9);
  if (powerProportion(pControl, pControl + hi, nPerArm, alpha) < power) return NaN;
  for (let i = 0; i < 120; i++) {
    const mid = (lo + hi) / 2;
    if (powerProportion(pControl, pControl + mid, nPerArm, alpha) < power) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

/** Мощность двустороннего теста РАЗНИЦЫ СРЕДНИХ при известном σ (общем). */
export function powerMean(delta: number, sd: number, nPerArm: number, alpha = 0.05): number {
  if (!(nPerArm > 0) || !(sd > 0)) return NaN;
  const ncp = (Math.abs(delta) * Math.sqrt(nPerArm)) / (sd * Math.SQRT2);
  return normCdf(ncp - zTwoSided(alpha));
}

/** Размер выборки на группу для разницы средних: n = 2(z_{1−α/2}+z_power)²σ²/δ². */
export function sampleSizePerArmMean(
  delta: number, sd: number, alpha = 0.05, power = 0.8,
): number {
  if (!(delta !== 0) || !(sd > 0)) return Infinity;
  const k = zTwoSided(alpha) + normInv(power);
  return Math.ceil((2 * k * k * sd * sd) / (delta * delta));
}

/* ═══════════════════════ 3. средние с хвостом: Уэлч ═══════════════════════ */

export interface WelchResult {
  meanControl: number;
  meanTreatment: number;
  diff: number;
  t: number;
  /** степени свободы Уэлча–Саттертуэйта (дробные) */
  df: number;
  pValue: number;
  significant: boolean;
  ci: Interval;
}

/**
 * Критерий Уэлча (двухвыборочный t без предположения о равных дисперсиях).
 *
 * Именно его применяют к временам отклика — и именно там он врёт: при cv≈2
 * распределение скошено, среднее оценивается плохо, а операционно важен хвост.
 * Функция честно считает то, что её просят, а расхождение с p95 показывает
 * `compareTailAndMean`.
 */
export function welchTTest(
  control: readonly number[], treatment: readonly number[], alpha = 0.05,
): WelchResult {
  const n1 = control.length;
  const n2 = treatment.length;
  const m1 = mean(control);
  const m2 = mean(treatment);
  if (n1 < 2 || n2 < 2) {
    return {
      meanControl: m1, meanTreatment: m2, diff: m2 - m1,
      t: NaN, df: NaN, pValue: NaN, significant: false, ci: { lo: NaN, hi: NaN },
    };
  }
  const v1 = sampleVariance(control) / n1;
  const v2 = sampleVariance(treatment) / n2;
  const se = Math.sqrt(v1 + v2);
  const t = se > 0 ? (m2 - m1) / se : 0;
  const df = se > 0
    ? ((v1 + v2) ** 2) / ((v1 * v1) / (n1 - 1) + (v2 * v2) / (n2 - 1))
    : n1 + n2 - 2;
  const pValue = 2 * (1 - tCdf(Math.abs(t), df));
  const tc = tQuantile(1 - alpha / 2, df);
  return {
    meanControl: m1,
    meanTreatment: m2,
    diff: m2 - m1,
    t,
    df,
    pValue,
    significant: pValue < alpha,
    ci: { lo: m2 - m1 - tc * se, hi: m2 - m1 + tc * se },
  };
}

/* ═══════════════════════ 4. множественные сравнения ═══════════════════════ */

/**
 * Вероятность ХОТЯ БЫ ОДНОГО ложного срабатывания среди m независимых проверок:
 * FWER = 1 − (1−α)^m. При m=20, α=0.05 это 0.641514 — то самое «проверяешь 20
 * метрик, одна значима просто так».
 *
 * ⚠ Независимость — допущение. Метрики продукта коррелированы, и тогда реальный
 * FWER НИЖЕ этой границы. Число здесь — верхняя оценка для независимого случая,
 * и симуляция в тестах гоняет именно независимый случай, чтобы сверять яблоки с
 * яблоками. Наивная сумма маргинальных вероятностей m·α (0.05·20 = 1.0) завышает:
 * в этом проекте такая подмена уже ловилась на ARL (завышала в 1.73×).
 */
export function familywiseErrorRate(m: number, alpha = 0.05): number {
  if (!(m >= 1)) return NaN;
  return 1 - (1 - alpha) ** m;
}

/** Порог Бонферрони: α/m. */
export function bonferroniAlpha(m: number, alpha = 0.05): number {
  if (!(m >= 1)) return NaN;
  return alpha / m;
}

/** Бонферрони: отвергаем H₀ там, где p < α/m. */
export function bonferroniReject(pValues: readonly number[], alpha = 0.05): boolean[] {
  const thr = bonferroniAlpha(pValues.length, alpha);
  return pValues.map((p) => p < thr);
}

/** Хольм (step-down): равномерно мощнее Бонферрони при том же контроле FWER. */
export function holmReject(pValues: readonly number[], alpha = 0.05): boolean[] {
  const m = pValues.length;
  const order = pValues.map((p, i) => ({ p, i })).sort((a, b) => a.p - b.p);
  const out = new Array<boolean>(m).fill(false);
  for (let k = 0; k < m; k++) {
    if (order[k]!.p < alpha / (m - k)) out[order[k]!.i] = true;
    else break; // step-down: как только не отвергли — дальше не отвергаем
  }
  return out;
}

/**
 * Бенджамини–Хохберг: контроль ДОЛИ ЛОЖНЫХ среди отвергнутых (FDR), а не
 * вероятности хотя бы одной ошибки. Отвергаем p_(k) при p_(k) ≤ k·α/m,
 * до максимального такого k включительно.
 *
 * Разница с Бонферрони содержательная: FWER бережёт от «хоть одной» ошибки и
 * потому дорог по мощности; FDR допускает α-долю мусора среди находок и потому
 * дешевле. Что выбирать — вопрос цены ошибки, а не вкуса.
 */
export function benjaminiHochbergReject(pValues: readonly number[], alpha = 0.05): boolean[] {
  const m = pValues.length;
  const order = pValues.map((p, i) => ({ p, i })).sort((a, b) => a.p - b.p);
  const out = new Array<boolean>(m).fill(false);
  let kMax = -1;
  for (let k = 0; k < m; k++) if (order[k]!.p <= ((k + 1) * alpha) / m) kMax = k;
  for (let k = 0; k <= kMax; k++) out[order[k]!.i] = true;
  return out;
}

export interface CorrectionCost {
  /** мощность без поправки */
  powerPlain: number;
  /** мощность при пороге α/m */
  powerBonferroni: number;
  /** потеря мощности в процентных пунктах */
  lossPp: number;
  /** во сколько раз надо увеличить выборку, чтобы вернуть исходную мощность */
  sampleSizeFactor: number;
}

/**
 * ЦЕНА поправки на множественность в мощности — то, о чём молчат, советуя
 * «просто раздели α на число метрик».
 */
export function correctionCost(
  pControl: number, pTreatment: number, nPerArm: number, m: number, alpha = 0.05,
): CorrectionCost {
  const plain = powerProportion(pControl, pTreatment, nPerArm, alpha);
  const corrected = powerProportion(pControl, pTreatment, nPerArm, bonferroniAlpha(m, alpha));
  const delta = Math.abs(pTreatment - pControl);
  const nPlain = sampleSizePerArmProportion(pControl, delta, alpha, plain);
  const nCorrected = sampleSizePerArmProportion(pControl, delta, bonferroniAlpha(m, alpha), plain);
  return {
    powerPlain: plain,
    powerBonferroni: corrected,
    lossPp: (plain - corrected) * 100,
    sampleSizeFactor: nCorrected / nPlain,
  };
}

/* ═══════════════════════ 5. подглядывание ═══════════════════════ */

/**
 * Один прогон последовательного теста: `looks` равномерных проверок по мере
 * накопления данных. Статистика моделируется как Z_k = S_k/√k, где S_k — сумма
 * k независимых стандартных приращений информации (броуновский мост накопления —
 * ровно та модель, из которой получается классическая таблица повторных
 * проверок значимости).
 *
 * `driftPerLook` — эффект в единицах стандартного приращения: 0 = никакого
 * эффекта (A/A), >0 = реальный эффект.
 */
export interface SequentialRun {
  /** номер проверки (1-based), на которой впервые перешли порог; null — не перешли */
  stoppedAt: number | null;
  /** значение статистики в момент остановки (или на последней проверке) */
  zAtStop: number;
  /** значение статистики на ПОСЛЕДНЕЙ проверке (то, что увидели бы, досидев) */
  zFinal: number;
}

function standardNormal(rng: () => number): number {
  let u1 = rng();
  const u2 = rng();
  if (u1 < 1e-12) u1 = 1e-12;
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
}

export function runSequentialTest(
  looks: number, driftPerLook: number, rng: () => number, alpha = 0.05,
): SequentialRun {
  const z = zTwoSided(alpha);
  let s = 0;
  let stoppedAt: number | null = null;
  let zAtStop = 0;
  let zk = 0;
  for (let k = 1; k <= looks; k++) {
    s += standardNormal(rng) + driftPerLook;
    zk = s / Math.sqrt(k);
    if (stoppedAt === null && Math.abs(zk) > z) {
      stoppedAt = k;
      zAtStop = zk;
    }
  }
  return { stoppedAt, zAtStop: stoppedAt === null ? zk : zAtStop, zFinal: zk };
}

/**
 * ЗАМЕР доли ложных срабатываний при `looks` подглядываниях (A/A, эффекта нет).
 * Возвращаемое число — не формула, а частота: доля прогонов, где хоть раз
 * перешли порог.
 */
export function simulatePeeking(
  looks: number, runs: number, rng: () => number, alpha = 0.05,
): number {
  let hits = 0;
  for (let r = 0; r < runs; r++) {
    if (runSequentialTest(looks, 0, rng, alpha).stoppedAt !== null) hits++;
  }
  return hits / runs;
}

/**
 * ЗАМЕРЕННАЯ таблица: доля ложных срабатываний при K подглядываниях, α=0.05.
 *
 * Числа получены `simulatePeeking(K, 200000, mulberry32(20260729 + K))` — то есть
 * СИМУЛЯЦИЕЙ, а не формулой. Стандартная ошибка при 200k прогонах ≈0.0008, то
 * есть четвёртый знак уже шум.
 *
 * ГЛАВНОЕ ЧИСЛО: при 30 ежедневных подглядываниях за 5%-ный порог переходят
 * **28.1%** прогонов, где никакого эффекта нет. Это в 5.6 раза больше объявленного.
 *
 * Сверка с внешним источником: классическая таблица повторных проверок значимости
 * (Armitage, McPherson & Rowe, JRSS-A 1969) даёт 1→0.05, 2→0.083, 3→0.107,
 * 4→0.126, 5→0.142, 10→0.193, 20→0.246. Наш замер отличается не более чем на
 * 0.2 п.п. на всех точках — два независимых источника одной истины сошлись.
 */
export const PEEKING_TYPE_I: readonly { looks: number; rate: number }[] = [
  { looks: 1, rate: 0.04979 },
  { looks: 2, rate: 0.08341 },
  { looks: 3, rate: 0.10781 },
  { looks: 4, rate: 0.12781 },
  { looks: 5, rate: 0.14039 },
  { looks: 10, rate: 0.19217 },
  { looks: 15, rate: 0.22656 },
  { looks: 20, rate: 0.24643 },
  { looks: 30, rate: 0.28130 },
  { looks: 50, rate: 0.32304 },
  { looks: 100, rate: 0.37428 },
];

/**
 * Доля ложных срабатываний при K подглядываниях — интерполяция ЗАМЕРЕННОЙ
 * таблицы (линейно по log K: рост α с числом проверок близок к логарифмическому).
 * За правым краем таблицы экстраполируем тем же наклоном.
 */
export function peekingTypeIRate(looks: number): number {
  if (!(looks >= 1)) return NaN;
  const t = PEEKING_TYPE_I;
  if (looks <= t[0]!.looks) return t[0]!.rate;
  const last = t[t.length - 1]!;
  if (looks >= last.looks) {
    const prev = t[t.length - 2]!;
    const slope = (last.rate - prev.rate) / (Math.log(last.looks) - Math.log(prev.looks));
    return last.rate + slope * (Math.log(looks) - Math.log(last.looks));
  }
  for (let i = 1; i < t.length; i++) {
    const a = t[i - 1]!;
    const b = t[i]!;
    if (looks <= b.looks) {
      const w = (Math.log(looks) - Math.log(a.looks)) / (Math.log(b.looks) - Math.log(a.looks));
      return a.rate + w * (b.rate - a.rate);
    }
  }
  return last.rate;
}

/**
 * Во сколько раз подглядывание раздувает объявленный уровень значимости.
 * При 30 ежедневных проверках и номинальных 5% это ≈5.6×.
 */
export function peekingInflation(looks: number, alpha = 0.05): number {
  return peekingTypeIRate(looks) / alpha;
}

/* ═══════════════════════ 6. честная генерация данных ═══════════════════════ */

/**
 * Бернуллиевская выборка: `n` независимых бросков с вероятностью `p`.
 *
 * До n=2000 бросаем ЧЕСТНО, по одному на наблюдение. Это принципиально для
 * анти-циркулярности: если бы мы порождали число успехов нормальным
 * приближением, симуляция разделяла бы допущение с проверяемой формулой и
 * «подтверждала» бы её тавтологически. Выше 2000 — нормальное приближение
 * (документировано); проверки мощности в тестах держатся ниже этого порога.
 */
export function binomialSample(n: number, p: number, rng: () => number): number {
  if (!(n > 0)) return 0;
  if (p <= 0) return 0;
  if (p >= 1) return n;
  if (n <= 2000) {
    let k = 0;
    for (let i = 0; i < n; i++) if (rng() < p) k++;
    return k;
  }
  const m = n * p;
  const s = Math.sqrt(n * p * (1 - p));
  return Math.min(n, Math.max(0, Math.round(m + s * standardNormal(rng))));
}

/**
 * ЗАМЕР мощности: `runs` честных A/B-прогонов с ИЗВЕСТНОЙ истиной,
 * доля тех, где тест объявил значимость.
 *
 * При pTreatment = pControl это замер уровня ЛОЖНЫХ срабатываний (должен
 * получиться ≈α, и отклонение — находка о качестве нормального приближения,
 * а не повод крутить допуск).
 */
export function simulatePowerProportion(
  pControl: number, pTreatment: number, nPerArm: number,
  runs: number, rng: () => number, alpha = 0.05,
): number {
  let hits = 0;
  for (let r = 0; r < runs; r++) {
    const xc = binomialSample(nPerArm, pControl, rng);
    const xt = binomialSample(nPerArm, pTreatment, rng);
    if (proportionZTest(xc, nPerArm, xt, nPerArm, alpha).significant) hits++;
  }
  return hits / runs;
}

/** Параметры логнормали по заданным среднему и cv. */
export function lognormalParams(meanValue: number, cv: number): { mu: number; sigma: number } {
  const s2 = Math.log(1 + cv * cv);
  return { mu: Math.log(meanValue) - s2 / 2, sigma: Math.sqrt(s2) };
}

/** Теоретический квантиль логнормали с заданными средним и cv. */
export function lognormalQuantile(meanValue: number, cv: number, q: number): number {
  const { mu, sigma } = lognormalParams(meanValue, cv);
  return Math.exp(mu + sigma * normInv(q));
}

/** Выборка из логнормали с заданными средним и cv. */
export function sampleLognormal(
  meanValue: number, cv: number, n: number, rng: () => number,
): number[] {
  const { mu, sigma } = lognormalParams(meanValue, cv);
  const out = new Array<number>(n);
  for (let i = 0; i < n; i++) out[i] = Math.exp(mu + sigma * standardNormal(rng));
  return out;
}

/* ═══════════════════════ 6b. сценарий «тело против хвоста» ═══════════════════════ */

/**
 * Сценарий изменения, которое двигает ТЕЛО и ХВОСТ в РАЗНЫЕ стороны:
 * доля `missShare` наблюдений получает добавку `penalty` (промах кэша, ретрай,
 * таймаут), остальные ускоряются в `bodyFactor` раз.
 */
export interface TailScenario {
  bodyFactor: number;
  missShare: number;
  penalty: number;
}

/**
 * Подбирает `bodyFactor` так, чтобы СРЕДНЕЕ не изменилось вовсе:
 *   (1−q)·f·m + q·(m + c) = m  ⇒  f = (1 − q·(1 + c/m)) / (1 − q).
 *
 * ⚠ ЗАМЕР ОПРОВЕРГ ОЧЕВИДНУЮ ПОСТАНОВКУ. Первая редакция строила расхождение
 * среднего и p95 через МУЛЬТИПЛИКАТИВНОЕ загрязнение хвоста (5% наблюдений ×2.5).
 * Расхождения не вышло: при cv≈2 такое загрязнение поднимает и среднее (+7.6%),
 * и p95 (+8.2%) практически ОДИНАКОВО — оба критерия говорят одно и то же и оба
 * одинаково слепы. Тяжёлый хвост сам по себе среднее и квантиль не разводит.
 *
 * Разводит их только НЕПРОПОРЦИОНАЛЬНОЕ изменение: тело в одну сторону, хвост в
 * другую. Это ровно паттерн кэша/ретраев — «медиана улучшилась на 35%, p95 вырос
 * в 1.5 раза, среднее не сдвинулось». Замер: при q=0.08, c=5·m истинное среднее
 * ×1.001, медиана ×0.65, p95 ×1.49; t-критерий по средним объявляет изменение в
 * 6% прогонов (то есть на уровне шума), сравнение p95 — в 60%.
 */
export function compensatedTailScenario(
  missShare: number, penaltyInMeans: number, meanValue = 1,
): TailScenario {
  if (!(missShare > 0 && missShare < 1)) throw new Error('compensatedTailScenario: q в (0,1)');
  const c = penaltyInMeans * meanValue;
  return {
    bodyFactor: (1 - missShare * (1 + c / meanValue)) / (1 - missShare),
    missShare,
    penalty: c,
  };
}

/** Применяет сценарий к выборке: промахи получают добавку, остальные — множитель. */
export function applyTailScenario(
  base: readonly number[], sc: TailScenario, rng: () => number,
): number[] {
  return base.map((x) => (rng() < sc.missShare ? x + sc.penalty : x * sc.bodyFactor));
}

/* ═══════════════════════ 7. хвост против среднего ═══════════════════════ */

export interface TailVsMeanResult {
  meanControl: number;
  meanTreatment: number;
  /** p-value t-критерия Уэлча по СРЕДНИМ */
  meanPValue: number;
  meanSaysChange: boolean;
  p95Control: number;
  p95Treatment: number;
  /** отношение p95 варианта к p95 контроля */
  p95Ratio: number;
  /** бутстрап-интервал отношения p95 */
  p95RatioCi: Interval;
  tailSaysChange: boolean;
  /** выводы по среднему и по хвосту ПРОТИВОРЕЧАТ друг другу */
  disagree: boolean;
}

/**
 * Сравнение двух выборок ДВУМЯ разными глазами: средним (t-критерий Уэлча) и
 * хвостом (отношение p95 с бутстрап-интервалом).
 *
 * Почему это не педантизм: пользователь ждёт ответа, а не среднего ответа.
 * Изменение, при котором среднее время не сдвинулось, а p95 вырос вдвое, —
 * это ухудшение, которое t-критерий по средним объявит «нет эффекта». И
 * обратно: при cv≈2 среднее болтается так сильно, что «значимый» сдвиг среднего
 * может не менять ничего в том, что чувствует пользователь.
 *
 * Интервал отношения p95 — бутстрап (перевыборка обеих групп независимо),
 * потому что аналитического интервала на отношение квантилей при неизвестном
 * распределении нет.
 */
export function compareTailAndMean(
  control: readonly number[], treatment: readonly number[],
  rng: () => number, opts: { alpha?: number; resamples?: number } = {},
): TailVsMeanResult {
  const alpha = opts.alpha ?? 0.05;
  const B = opts.resamples ?? 800;
  const w = welchTTest(control, treatment, alpha);
  const p95a = quantileUnsorted(control, 0.95);
  const p95b = quantileUnsorted(treatment, 0.95);
  const n1 = control.length;
  const n2 = treatment.length;
  const ratios: number[] = [];
  const bufA = new Array<number>(n1);
  const bufB = new Array<number>(n2);
  for (let b = 0; b < B; b++) {
    for (let i = 0; i < n1; i++) bufA[i] = control[Math.floor(rng() * n1) % n1]!;
    for (let i = 0; i < n2; i++) bufB[i] = treatment[Math.floor(rng() * n2) % n2]!;
    const ra = quantileUnsorted(bufA, 0.95);
    const rb = quantileUnsorted(bufB, 0.95);
    if (ra > 0 && Number.isFinite(rb)) ratios.push(rb / ra);
  }
  ratios.sort((a, b) => a - b);
  const ci: Interval = ratios.length > 1
    ? { lo: quantileUnsorted(ratios, alpha / 2), hi: quantileUnsorted(ratios, 1 - alpha / 2) }
    : { lo: NaN, hi: NaN };
  const tailSaysChange = Number.isFinite(ci.lo) && Number.isFinite(ci.hi)
    && (ci.lo > 1 || ci.hi < 1);
  return {
    meanControl: w.meanControl,
    meanTreatment: w.meanTreatment,
    meanPValue: w.pValue,
    meanSaysChange: w.significant,
    p95Control: p95a,
    p95Treatment: p95b,
    p95Ratio: p95a > 0 ? p95b / p95a : NaN,
    p95RatioCi: ci,
    tailSaysChange,
    disagree: w.significant !== tailSaysChange,
  };
}

/* ═══════════════════════ 8. значимо ≠ выгодно ═══════════════════════ */

export interface AbEconomics {
  /** посетителей в период (в обеих группах суммарно после раскатки — весь трафик) */
  visitorsPerPeriod: number;
  /** денег с одной конверсии */
  revenuePerConversion: number;
  /** разовая стоимость внедрения (положительное число) */
  implementationCost: number;
  /** постоянные издержки на период после внедрения */
  costPerPeriod: number;
  /** горизонт в периодах */
  horizonPeriods: number;
  /** ставка дисконтирования за период */
  discountRate: number;
}

export type AbBusinessVerdict = 'ship' | 'no-ship' | 'inconclusive';

export interface AbBusinessCase {
  /** NPV при ТОЧЕЧНОЙ оценке эффекта — число, которым обычно и ограничиваются */
  npvPoint: number;
  /** NPV на пессимистичной границе интервала эффекта */
  npvLo: number;
  /** NPV на оптимистичной границе */
  npvHi: number;
  /** окупаемость по точечной оценке, периодов (Infinity — не окупается) */
  paybackPeriods: number;
  /**
   * `ship` — выгодно даже на пессимистичной границе;
   * `no-ship` — убыточно даже на оптимистичной;
   * `inconclusive` — знак NPV меняется внутри интервала, данных не хватает для
   * ЭКОНОМИЧЕСКОГО вывода (а не для статистического).
   */
  verdict: AbBusinessVerdict;
}

function npvOfLift(absoluteLift: number, econ: AbEconomics): number {
  const perPeriod = absoluteLift * econ.visitorsPerPeriod * econ.revenuePerConversion
    - econ.costPerPeriod;
  const flows: number[] = [-econ.implementationCost];
  for (let t = 0; t < econ.horizonPeriods; t++) flows.push(perPeriod);
  return npv(econ.discountRate, flows);
}

/**
 * Экономический вердикт по A/B-тесту.
 *
 * Ключевое: решение проверяется на ГРАНИЦАХ интервала эффекта, а не по точечной
 * оценке (правило Ф41 — рекомендация обязана выдерживать края замера). Значимый
 * эффект с NPV<0 на оптимистичной границе — это «не катить», сколько бы звёздочек
 * ни стояло рядом с p-value.
 */
export function abBusinessCase(
  lift: { point: number; lo: number; hi: number }, econ: AbEconomics,
): AbBusinessCase {
  const npvPoint = npvOfLift(lift.point, econ);
  const npvLo = npvOfLift(lift.lo, econ);
  const npvHi = npvOfLift(lift.hi, econ);
  const perPeriod = lift.point * econ.visitorsPerPeriod * econ.revenuePerConversion
    - econ.costPerPeriod;
  const flows: number[] = [-econ.implementationCost];
  for (let t = 0; t < econ.horizonPeriods; t++) flows.push(perPeriod);
  const pb = cashFlowPayback(flows, econ.discountRate);
  const verdict: AbBusinessVerdict = npvLo > 0 ? 'ship' : npvHi < 0 ? 'no-ship' : 'inconclusive';
  return { npvPoint, npvLo, npvHi, paybackPeriods: pb.periods, verdict };
}
