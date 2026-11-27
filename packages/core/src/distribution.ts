/**
 * Ф51-Б1 — РАСПРЕДЕЛЕНИЕ ВМЕСТО ТРЁХ ЧИСЕЛ.
 *
 * Движок собирал полный массив `leadTimes`, а наружу отдавал `leadMean` /
 * `leadP50` / `leadP95` — три числа, по которым форму восстановить нельзя.
 * По станциям было хуже: только `WqP50` / `WqP95`, сырых ожиданий нет даже в
 * выгрузке.
 *
 * 🔴 ЧЕМ ВРЁТ p95. Квантиль — это ГРАНИЦА, а не мера. Он отвечает «сколько ждёт
 * тот, кто ждёт дольше 95 % остальных», и НИЧЕГО не говорит о тех 5 %, что за
 * ним: их может быть 5 % по 6 секунд, а может — 3 % по минуте. На бимодальном
 * обслуживании («быстрые» + редкие «тяжёлые») вторая горка целиком прячется за
 * p95, и решение «SLO выполнен» покупается тем, что часть клиентов не посчитали.
 * Решение принимается по ДОЛЕ ЗА ПОРОГОМ, а не по p95, — порог задаётся снаружи,
 * потому что он про бизнес, а не про статистику.
 *
 * ⚠ ВСЁ ЗДЕСЬ — НАБЛЮДЕНИЕ, НЕ ФИЗИКА. Единственная случайность блока —
 * резервуарная подвыборка, и она берётся из ОТДЕЛЬНОГО потока ГСЧ (субсид
 * `'reservoir'`), иначе поехали бы отпечатки Ф21/Ф27, стоящие на бит-в-бит
 * воспроизводимости.
 */
import type { Rng } from './rng.js';

/* ───────────────────────── Конфигурация ───────────────────────── */

/** Умолчание корзин гистограммы: хватает, чтобы увидеть вторую горку, и не раздувает выгрузку. */
export const DEFAULT_HIST_BINS = 40;

/**
 * Потолок корзин. Без него `bins: 1e7` давал бы массив на десятки МБ на КАЖДУЮ
 * репликацию — та же дыра, от которой у телеметрии стоит `SERIES_POINT_BUDGET`.
 */
export const HIST_BINS_MAX = 10_000;

/** Умолчание резервуара ожиданий на станцию. */
export const DEFAULT_STATION_RESERVOIR = 1000;

/**
 * 🔴 ГАРД ПАМЯТИ, НАЗВАННЫЙ ЧИСЛОМ. Полный массив ожиданий публиковать нельзя:
 * замер `export-run.ts` — R=50 / horizon=200 000 дают 249 МБ на одних leadTimes.
 * Резервуар на 1000 значений × 8 станций × 50 репликаций — это 400 000 чисел,
 * то есть ~3.2 МБ в памяти и ~7 МБ в JSON. Потолок ниже держит худший случай
 * (`stationReservoir` руками) в тех же пределах.
 */
export const STATION_RESERVOIR_MAX = 100_000;

/**
 * Что считать по распределению. Поле `RunCfg.distribution` — ВКЛЮЧАТЕЛЬ фичи:
 * без него в результате не появляется ни одного нового ключа, и сеть идёт
 * бит-в-бит как прежде.
 */
export interface DistributionCfg {
  /** число корзин гистограммы времени прохода (по умолчанию `DEFAULT_HIST_BINS`) */
  bins?: number;
  /**
   * Пороги SLO: для каждого считается ДОЛЯ ЗА ПОРОГОМ. Пусто/не задано — долей
   * нет вовсе (порог обязан приходить снаружи; выдумать его движок не вправе).
   */
  slo?: number[];
  /**
   * Размер резервуара выборки ожиданий НА СТАНЦИЮ (по умолчанию
   * `DEFAULT_STATION_RESERVOIR`). `0` — выборку не собирать.
   */
  stationReservoir?: number;
}

/* ───────────────────────── Результаты ───────────────────────── */

/** Гистограмма + эмпирическая CDF на тех же границах. */
export interface Histogram {
  /** число наблюдений (знаменатель CDF) */
  n: number;
  /** левая граница первой корзины = минимум выборки */
  lo: number;
  /** правая граница последней корзины = максимум выборки */
  hi: number;
  /** ширина корзины; 0 — вся выборка в одной точке (`hi === lo`) */
  width: number;
  /** правые границы корзин; `edges[bins-1]` равна `hi` ТОЧНО (без накопления ошибки) */
  edges: number[];
  /**
   * Сколько наблюдений в корзине i (Σ counts = n).
   *
   * 🔴 КОРЗИНЫ ПРАВОЗАКРЫТЫ: корзина i — это `(edges[i-1], edges[i]]`, а первая —
   * `[lo, edges[0]]` (минимум обязан куда-то попасть). Наблюдение, попавшее РОВНО
   * на границу, идёт в ЛЕВУЮ корзину — ту, чья правая граница ему равна.
   *
   * Это не вкусовщина, а согласование с `sloShare`: там нарушитель — тот, кто
   * СТРОГО больше порога (`v > t`), значит «уложились» = `v ≤ t`. При
   * левозакрытых корзинах (`[edges[i-1], edges[i])`) те же данные давали бы на
   * границе два РАЗНЫХ ответа: замер `histogram([0,1,2,3,4], 4)` при пороге 2
   * печатал в `slo.csv` «уложились 60 %», а CDF на границе 2 — 40 %.
   */
  counts: number[];
  /**
   * Эмпирическая CDF: `cdf[i]` — доля наблюдений `≤ edges[i]`; `cdf[bins-1] === 1`.
   *
   * ИНВАРИАНТ, на котором стоит замок: если порог совпал с границей корзины, то
   * `1 − cdf[i]` РАВНА `sloShare(values, edges[i], …).overAmongCompleted` до
   * последнего бита. Две величины на экране обязаны быть одной величиной.
   */
  cdf: number[];
}

/**
 * 🔴 ДОЛЯ ЗА SLO — И ЕЁ ЗНАМЕНАТЕЛЬ.
 *
 * Дефект «метрика по выжившим» в этом проекте рецидивировал ЧЕТЫРЕ раза, поэтому
 * доля публикуется ДВУМЯ числами с явно названными знаменателями:
 *  • `overAmongCompleted` — среди ДОШЕДШИХ до стока за окно. Тот, кто ушёл по
 *    нетерпению, попал в DLQ или ещё едет, сюда не входит — и это ровно та
 *    метрика по выжившим, которой одной верить нельзя;
 *  • `overAmongArrivedWorstCase` — среди ВСЕХ ПРИШЕДШИХ за окно, где каждый
 *    недошедший засчитан НАРУШИТЕЛЕМ. Это ВЕРХНЯЯ ГРАНИЦА, а не оценка: часть
 *    недошедших просто ещё в системе и уложится в срок.
 * Истина между ними; показывать надо обе.
 */
export interface SloShare {
  /** порог (тот же, что задан снаружи) */
  threshold: number;
  /** наблюдений выше порога (строго `>`), среди дошедших */
  over: number;
  /** знаменатель №1: дошло до стока за окно */
  completed: number;
  /** знаменатель №2: пришло в систему за окно */
  arrived: number;
  /**
   * `arrived − completed`. Может быть ОТРИЦАТЕЛЬНЫМ: окно не когорта, часть
   * ушедших вошла ещё до `warmup`. Отрицательное значение — сигнал, что
   * когортная трактовка здесь не работает, а не ошибка.
   */
  notCompleted: number;
  /** `over / completed`; NaN, если дошедших нет */
  overAmongCompleted: number;
  /** `(over + max(0, notCompleted)) / arrived`; NaN, если пришедших нет */
  overAmongArrivedWorstCase: number;
}

/** Форма распределения одной величины. */
export interface DistributionSummary {
  n: number;
  mean: number;
  /** выборочное СКО (знаменатель n−1); NaN при n < 2 */
  sd: number;
  p50: number;
  p90: number;
  p95: number;
  p99: number;
  /** максимум выборки — «худший случай, который реально был» */
  max: number;
  /**
   * Асимметрия (Fisher–Pearson g₁ по популяционным моментам):
   * `g₁ = (Σ(x−m)³/n) / (Σ(x−m)²/n)^{3/2}`. NaN при n < 3 или нулевом разбросе.
   * Для логнормали с коэффициентом вариации `c` теория даёт `3c + c³` — на этом
   * замок и стоит (независимый маршрут, а не проверка формулы самой собой).
   */
  skewness: number;
  /**
   * `p99 / p50` — во сколько раз хвост длиннее середины. NaN при `p50 = 0`.
   * Именно эта величина отличает «все ждут примерно одинаково» (≈2) от
   * «есть вторая горка» (десятки), тогда как средний и p95 могут совпадать.
   */
  tailRatio: number;
  hist: Histogram;
}

/** Сводка времени прохода + доли за порогами. */
export interface LeadDistribution extends DistributionSummary {
  /** по одному элементу на порог из `DistributionCfg.slo`; пусто, если порогов нет */
  slo: SloShare[];
}

/**
 * Ф51-Б1: равновероятная подвыборка ожиданий станции. Публикуется ВМЕСТО
 * полного массива — см. `STATION_RESERVOIR_MAX`.
 */
export interface WaitSample {
  /** сколько ожиданий наблюдалось ВСЕГО (знаменатель; выборка — не он) */
  seen: number;
  /** размер резервуара (сколько максимум могло попасть) */
  capacity: number;
  /**
   * Значения. При `seen ≤ capacity` это вся генеральная совокупность, иначе —
   * равновероятная выборка БЕЗ повторов (алгоритм R).
   */
  values: number[];
}

/* ───────────────────────── Вычисления ───────────────────────── */

/**
 * Квантиль по УЖЕ отсортированному массиву (линейная интерполяция, тип 7).
 * Общая для движка и блока Ф51 — иначе `WqP95` станции и `p95` распределения
 * считались бы двумя разными формулами и расходились на ровном месте.
 */
export function quantileSorted(sorted: number[], q: number): number {
  const n = sorted.length;
  if (n === 0) return NaN;
  if (n === 1) return sorted[0]!;
  const pos = (n - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  const frac = pos - lo;
  return sorted[lo]! * (1 - frac) + sorted[hi]! * frac;
}

/** Проверка конфигурации — громкая (jidoka): кривая настройка обязана падать на старте. */
export function validateDistributionCfg(cfg: DistributionCfg): void {
  if (cfg.bins !== undefined) {
    if (!Number.isInteger(cfg.bins) || cfg.bins < 1 || cfg.bins > HIST_BINS_MAX) {
      throw new Error(
        `distribution.bins должен быть целым в [1, ${HIST_BINS_MAX}], получено ${cfg.bins}`,
      );
    }
  }
  if (cfg.stationReservoir !== undefined) {
    if (
      !Number.isInteger(cfg.stationReservoir)
      || cfg.stationReservoir < 0
      || cfg.stationReservoir > STATION_RESERVOIR_MAX
    ) {
      throw new Error(
        `distribution.stationReservoir должен быть целым в [0, ${STATION_RESERVOIR_MAX}], получено ${cfg.stationReservoir}`,
      );
    }
  }
  for (const t of cfg.slo ?? []) {
    // порог NaN молча давал бы «нарушителей 0 из 12000» — то есть выдуманный зелёный отчёт
    if (!Number.isFinite(t) || t < 0) {
      throw new Error(`distribution.slo: порог должен быть конечным ≥ 0, получено ${t}`);
    }
  }
}

/**
 * Гистограмма равной ширины по диапазону [min, max] выборки.
 *
 * ⚠ Границы берутся ИЗ ДАННЫХ, а не задаются снаружи: гистограмма с обрезанным
 * хвостом — это ровно та ложь, от которой блок и лечит.
 *
 * ⚠ Корзины ПРАВОЗАКРЫТЫ (`(edges[i-1], edges[i]]`, первая — `[lo, edges[0]]`) —
 * см. док к `Histogram.counts`: иначе CDF на границе и доля за порогом дают на
 * одних и тех же данных разные ответы.
 */
export function histogram(sorted: number[], bins: number): Histogram {
  const n = sorted.length;
  if (n === 0) {
    return { n: 0, lo: NaN, hi: NaN, width: NaN, edges: [], counts: [], cdf: [] };
  }
  const lo = sorted[0]!;
  const hi = sorted[n - 1]!;
  const counts = new Array<number>(bins).fill(0);
  const edges = new Array<number>(bins).fill(0);
  if (hi === lo) {
    // вырожденная выборка: ширина НОЛЬ, всё в первой корзине. Растягивать
    // диапазон «для красоты» значило бы нарисовать разброс, которого нет
    for (let i = 0; i < bins; i++) edges[i] = lo;
    counts[0] = n;
    const cdf = new Array<number>(bins).fill(1);
    return { n, lo, hi, width: 0, edges, counts, cdf };
  }
  const width = (hi - lo) / bins;
  for (let i = 0; i < bins; i++) edges[i] = lo + width * (i + 1);
  // последняя граница — РОВНО максимум: накопленная ошибка иначе оставляла бы
  // максимум «за» гистограммой, и cdf последней корзины не была бы единицей
  edges[bins - 1] = hi;
  for (const x of sorted) {
    // ПРАВОЗАКРЫТО: `ceil(…) − 1` кладёт точное попадание на границу в ЛЕВУЮ
    // корзину. `floor(…)` клал бы его в правую — и `cdf[i]` считала бы долю
    // СТРОГО меньше границы, расходясь со `sloShare` (там `v > t`).
    // Минимум даёт −1 (первая корзина закрыта слева), максимум — bins: клампим.
    let k = Math.ceil((x - lo) / width) - 1;
    if (k < 0) k = 0;
    if (k >= bins) k = bins - 1;
    counts[k]!++;
  }
  const cdf = new Array<number>(bins).fill(0);
  let acc = 0;
  for (let i = 0; i < bins; i++) {
    acc += counts[i]!;
    cdf[i] = acc / n;
  }
  return { n, lo, hi, width, edges, counts, cdf };
}

/** Форма распределения по массиву значений (массив НЕ мутируется). */
export function summarize(values: number[], bins: number = DEFAULT_HIST_BINS): DistributionSummary {
  const n = values.length;
  const sorted = [...values].sort((a, b) => a - b);
  if (n === 0) {
    return {
      n: 0, mean: NaN, sd: NaN, p50: NaN, p90: NaN, p95: NaN, p99: NaN, max: NaN,
      skewness: NaN, tailRatio: NaN, hist: histogram(sorted, bins),
    };
  }
  let s = 0;
  for (const x of values) s += x;
  const mean = s / n;
  let m2 = 0;
  let m3 = 0;
  for (const x of values) {
    const d = x - mean;
    m2 += d * d;
    m3 += d * d * d;
  }
  // ВЫБОРОЧНОЕ СКО: знаменатель n−1 (Бессель), а не n. Разница видна только на
  // МАЛЕНЬКОЙ выборке — замок стоит на `[0, 10]`: честные 7.0711 против 5 у
  // популяционной формулы. На 500 000 наблюдений обе дают одно и то же, поэтому
  // мутант `m2/(n−1)` → `m2/n` пережил все прежние замки: маленькой выборки в
  // них не было ни одной.
  const sd = n > 1 ? Math.sqrt(m2 / (n - 1)) : NaN;
  const varPop = m2 / n;
  /**
   * ⚠ Второго конъюнкта здесь НЕТ намеренно. `varPop === 0` означает, что все
   * значения равны среднему, то есть `m3 === 0` тоже, и выражение само даёт
   * `0 / 0 = NaN` — ровно то, что нужно. Прежний охранник `varPop > 0` был
   * МЁРТВЫМ кодом: обе его ветки возвращали NaN, ни одна мутация его не убивала,
   * а комментарий рядом уверял, что он «ловит деление на ноль». Замок на
   * нулевой разброс стоит в `distribution.test.ts` и проверяет РЕЗУЛЬТАТ (NaN),
   * а не наличие строчки.
   */
  const skewness = n > 2 ? (m3 / n) / Math.pow(varPop, 1.5) : NaN;
  const p50 = quantileSorted(sorted, 0.5);
  const p99 = quantileSorted(sorted, 0.99);
  return {
    n,
    mean,
    sd,
    p50,
    p90: quantileSorted(sorted, 0.9),
    p95: quantileSorted(sorted, 0.95),
    p99,
    max: sorted[n - 1]!,
    skewness,
    // деление на ноль дало бы Infinity, а «середина мгновенна» — это не «хвост
    // бесконечен»: величина в таком случае просто не определена
    tailRatio: p50 > 0 ? p99 / p50 : NaN,
    hist: histogram(sorted, bins),
  };
}

/** Доля за порогом с ОБОИМИ знаменателями — см. док к `SloShare`. */
export function sloShare(values: number[], threshold: number, arrived: number): SloShare {
  let over = 0;
  for (const v of values) if (v > threshold) over++;
  const completed = values.length;
  const notCompleted = arrived - completed;
  return {
    threshold,
    over,
    completed,
    arrived,
    notCompleted,
    overAmongCompleted: completed > 0 ? over / completed : NaN,
    overAmongArrivedWorstCase: arrived > 0 ? (over + Math.max(0, notCompleted)) / arrived : NaN,
  };
}

/** Сводка времени прохода целиком: форма + доли за порогами. */
export function leadDistribution(
  leadTimes: number[],
  arrived: number,
  cfg: DistributionCfg,
): LeadDistribution {
  const bins = cfg.bins ?? DEFAULT_HIST_BINS;
  return {
    ...summarize(leadTimes, bins),
    slo: (cfg.slo ?? []).map((t) => sloShare(leadTimes, t, arrived)),
  };
}

/**
 * Резервуарная подвыборка (алгоритм R Виттера) — равновероятная выборка
 * фиксированного размера из потока НЕИЗВЕСТНОЙ длины, за один проход и без
 * хранения потока.
 *
 * ⚠ ГСЧ — ОТДЕЛЬНЫЙ поток. Взять общий значило бы сдвинуть все последующие
 * розыгрыши обслуживания и маршрутизации, и бит-в-бит воспроизводимость, на
 * которой стоят отпечатки sha256 в `forkjoin.test.ts` и `telemetry.test.ts`,
 * рухнула бы от одного лишь ВКЛЮЧЕНИЯ наблюдения.
 */
export class Reservoir {
  readonly capacity: number;
  private readonly rng: Rng;
  private readonly buf: number[] = [];
  private n = 0;

  constructor(capacity: number, rng: Rng) {
    this.capacity = capacity;
    this.rng = rng;
  }

  /** сколько значений прошло через выборку ВСЕГО */
  get seen(): number {
    return this.n;
  }

  offer(x: number): void {
    this.n++;
    if (this.capacity <= 0) return;
    if (this.buf.length < this.capacity) {
      this.buf.push(x);
      return;
    }
    // индекс в [0, n): попал внутрь резервуара — заменяем, иначе значение теряется.
    // Вероятность остаться у любого из n одинакова — это и есть равновероятность
    const j = Math.floor(this.rng() * this.n);
    if (j < this.capacity) this.buf[j] = x;
  }

  toSample(): WaitSample {
    return { seen: this.n, capacity: this.capacity, values: [...this.buf] };
  }
}
