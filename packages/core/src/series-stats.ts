/**
 * Ф51-Б5 — ТРАНЗИЕНТНАЯ СТАТИСТИКА РЯДА: то, чего среднее не показывает.
 *
 * Ряд Ф21 отвечает на вопрос «что было в среднем». Решения принимаются не по
 * нему: система с ρ̄ = 0.62 может треть окна стоять в перегрузе, а вторую треть
 * простаивать, и обе трети спрятаны в одном числе. Здесь считаются три вещи,
 * которых в агрегатах нет:
 *
 *  1. **Доля времени в перегрузке** (`ρ(t) > порог`) — сколько окна система
 *     провела там, где очередь не рассасывается.
 *  2. **Длительность и глубина пиков** — перегруз на 5 минут и перегруз на 5
 *     часов требуют РАЗНЫХ решений (буфер против мощности), а в средней они
 *     неразличимы.
 *  3. **Автокорреляция очереди** — она объясняет, ПОЧЕМУ средних недостаточно:
 *     соседние наблюдения не независимы, и доверительный интервал, посчитанный
 *     по формуле для независимых, у́же реального.
 *
 * ⚠ ГЛАВНАЯ ЧЕСТНАЯ ОГОВОРКА. Точка ряда — это СРЕДНЕЕ за бакет, а не мгновенный
 * снимок. Значит «доля времени в перегрузе» здесь — доля БАКЕТОВ, взвешенная по
 * их длительности. Пик короче бакета усредняется и исчезает: чем крупнее бакет,
 * тем меньше перегруза видно. Это не дефект счёта, а свойство разрешения, и
 * потому величина всегда возвращается ВМЕСТЕ с бакетом, которым она измерена
 * (`bucket` в `OverloadStats`) — число без разрешения бессмысленно.
 *
 * Чистые функции: ни DOM, ни ГСЧ, ни второго числового стека (запрет фазы Ф51).
 */
import type { SeriesPoint } from './sim.js';

/** Точка «величина, действовавшая на отрезке [t, t+dt)». */
export interface LoadPoint {
  t: number;
  dt: number;
  value: number;
}

/**
 * Утилизация узла во времени: `(busy + blocked) / c(t)`.
 *
 * 🔴 Числитель — СУММА занятых и заблокированных. Ф23 ловила обратное: пока цвет
 * считался по одному `busy`, заблокированный узел (истинное узкое место) горел
 * «запас есть» в 98 кадрах из 100 — сервер, держащий готовую работу у закрытой
 * двери, никого не берёт и свободным не является.
 *
 * 🔴 Знаменатель — МОЩНОСТЬ МОМЕНТА (`point.servers`, если ряд её несёт), а не
 * штат. Там же, в Ф23: станция со штатом 7 и сменой в 2 прибора при ρ = 0.915
 * показывалась как 0.239, то есть «свободна».
 *
 * @param servers запасное число приборов для сетей без расписания смен
 */
export function utilizationSeries(
  series: readonly SeriesPoint[],
  node: string,
  servers?: number,
): LoadPoint[] {
  const out: LoadPoint[] = [];
  for (const p of series) {
    if (p.node !== node) continue;
    const c = p.servers ?? servers;
    if (c === undefined) {
      throw new Error(
        `utilizationSeries: не задано число приборов узла «${node}» — ρ(t) посчитать не из чего`,
      );
    }
    /**
     * 🔴 РЕВЬЮ: НУЛЕВАЯ СМЕНА РОНЯЛА ВЕСЬ ЭКРАН.
     *
     * `c === 0` — не отсутствие данных, а СОСТОЯНИЕ СИСТЕМЫ: ночью приборов нет
     * (пресет «+ рабочий день» ставит `servers: 0` с 22 до 8). Прежний гард
     * `!(c > 0)` не различал «знаменатель не передали» и «мощности не было», и
     * на любой сети со сменой в ноль разбор ряда БРОСАЛ. ErrorBoundary в
     * приложении нет — падал весь рендер, то есть числа, с которыми сверяется
     * выгрузка, не существовали вовсе.
     *
     * Такие бакеты не дают вклада в занятость: доля считается от СМЕННОГО
     * времени, а не от календаря — та же конвенция, что у `ResourceMetrics
     * .utilization` («работал полсмены без передышки» не равно «загружен на 20 %»).
     * Само отсутствие мощности видно по каналу `servers` в ряду и выгрузке.
     */
    if (c === 0) continue;
    /**
     * 🔴 РЕВЬЮ-2 (LOW): прежний гард `!(c > 0)` заодно ловил мусор, и, разделив
     * «мощности не было» от «знаменателя не передали», я потерял третий случай:
     * `c = NaN` давало `value: NaN`, `c = -2` — занятость −0.5, и оба проходили
     * молча. Отрицательного или неопределённого числа приборов не бывает — это
     * ошибка данных, а не состояние системы.
     */
    if (!(c > 0)) {
      throw new Error(
        `utilizationSeries: у узла «${node}» число приборов ${String(c)} — это не мощность`,
      );
    }
    out.push({ t: p.t, dt: p.dt, value: (p.busy + p.blocked) / c });
  }
  return out;
}

/** Ряд произвольной величины точки (очередь, приходы, уходы) по одному узлу. */
export function pointSeries(
  series: readonly SeriesPoint[],
  node: string,
  pick: (p: SeriesPoint) => number,
): LoadPoint[] {
  const out: LoadPoint[] = [];
  for (const p of series) if (p.node === node) out.push({ t: p.t, dt: p.dt, value: pick(p) });
  return out;
}

/** Среднее по окну, взвешенное по длительности бакета (точное среднее). */
export function timeAverage(pts: readonly LoadPoint[]): number {
  let num = 0;
  let den = 0;
  for (const p of pts) {
    num += p.value * p.dt;
    den += p.dt;
  }
  return den > 0 ? num / den : NaN;
}

/** Один эпизод перегрузa: непрерывный отрезок, где величина держалась выше порога. */
export interface Episode {
  from: number;
  to: number;
  /** длительность эпизода = Σ dt его бакетов */
  duration: number;
  /** ГЛУБИНА: максимум величины внутри эпизода (например ρ = 1.34) */
  depth: number;
  /**
   * ПЛОЩАДЬ превышения `∫(value − threshold)dt`. Именно она, а не глубина,
   * измеряет «сколько работы накопилось сверх мощности»: ρ = 1.02 сутки — это
   * больше долга, чем ρ = 2.0 на минуту.
   */
  excessArea: number;
  /** сколько бакетов вошло в эпизод (разрешение важнее, чем кажется) */
  buckets: number;
}

export interface OverloadStats {
  threshold: number;
  /** длительность бакета, которой измерено; без неё доля не имеет смысла */
  bucket: number;
  /** суммарное время выше порога */
  time: number;
  /** длина окна наблюдения */
  total: number;
  /** доля окна выше порога */
  share: number;
  episodes: Episode[];
  /** самый ДЛИННЫЙ эпизод (не самый глубокий) */
  longest: Episode | null;
  /** самый ГЛУБОКИЙ эпизод */
  deepest: Episode | null;
  /** эпизод с наибольшей накопленной перегрузкой (площадь) */
  heaviest: Episode | null;
  /** среднее по окну — то самое число, которое всё это прячет */
  mean: number;
  /** максимум по бакетам */
  max: number;
}

/**
 * Эпизоды выше порога + доля времени в них.
 *
 * Порог 0.9 по умолчанию — та же граница, что у «насыщен» в тепловой карте Ф23
 * (`heatOf`): выше неё очередь по Кингману растёт нелинейно, и запас мощности
 * кончился.
 *
 * Соседние бакеты склеиваются в один эпизод, только если они РЕАЛЬНО соседние:
 * разрыв во времени (отфильтрованный ряд, разные прогоны) рвёт эпизод. Иначе
 * два получасовых перегруза с суточной паузой посчитались бы одним суточным.
 */
export function overloadStats(pts: readonly LoadPoint[], threshold = 0.9): OverloadStats {
  const episodes: Episode[] = [];
  let cur: Episode | null = null;
  let time = 0;
  let total = 0;
  let max = -Infinity;
  let prevEnd: number | null = null;
  for (const p of pts) {
    total += p.dt;
    if (p.value > max) max = p.value;
    const above = p.value > threshold;
    const contiguous = prevEnd !== null && Math.abs(p.t - prevEnd) <= 1e-9 * Math.max(1, Math.abs(p.t));
    if (above) {
      time += p.dt;
      if (cur === null || !contiguous) {
        cur = { from: p.t, to: p.t + p.dt, duration: p.dt, depth: p.value, excessArea: (p.value - threshold) * p.dt, buckets: 1 };
        episodes.push(cur);
      } else {
        cur.to = p.t + p.dt;
        cur.duration += p.dt;
        cur.buckets++;
        if (p.value > cur.depth) cur.depth = p.value;
        cur.excessArea += (p.value - threshold) * p.dt;
      }
    } else {
      cur = null;
    }
    prevEnd = p.t + p.dt;
  }
  const pickBy = (key: (e: Episode) => number): Episode | null => {
    let best: Episode | null = null;
    for (const e of episodes) if (best === null || key(e) > key(best)) best = e;
    return best;
  };
  return {
    threshold,
    bucket: pts.length > 0 ? pts[0]!.dt : NaN,
    time,
    total,
    share: total > 0 ? time / total : NaN,
    episodes,
    longest: pickBy((e) => e.duration),
    deepest: pickBy((e) => e.depth),
    heaviest: pickBy((e) => e.excessArea),
    mean: timeAverage(pts),
    max: episodes.length > 0 || pts.length > 0 ? max : NaN,
  };
}

/**
 * Максимальный ПРЕФИКС ряда с равным шагом.
 *
 * Автокорреляция определена для равномерной сетки; последний бакет окна почти
 * всегда короче остальных (`horizon − warmup` редко делится на `bucket` нацело),
 * и молча включить его значило бы приписать хвосту вес полного бакета. Функция
 * возвращает, сколько точек отброшено, — молчаливое усечение здесь запрещено.
 */
export function equalStepValues(pts: readonly LoadPoint[]): { values: number[]; step: number; dropped: number } {
  if (pts.length === 0) return { values: [], step: NaN, dropped: 0 };
  const step = pts[0]!.dt;
  const values: number[] = [];
  let i = 0;
  for (; i < pts.length; i++) {
    const p = pts[i]!;
    if (Math.abs(p.dt - step) > 1e-9 * Math.max(1, step)) break;
    values.push(p.value);
  }
  return { values, step, dropped: pts.length - i };
}

/**
 * Автокорреляционная функция `r_k`, k = 0…maxLag (r₀ ≡ 1).
 *
 * Оценка СМЕЩЁННАЯ (знаменатель — полная сумма квадратов, числитель — сумма по
 * n−k парам): это стандартный вид, у которого матрица автоковариаций
 * положительно определена, и ровно он используется в `@ops/analytic`
 * (`lag1Autocorrelation`) — на лаге 1 обе реализации обязаны совпадать до бита,
 * и это проверяется замком независимым маршрутом.
 */
export function autocorrelation(xs: readonly number[], maxLag: number): number[] {
  const n = xs.length;
  const kMax = Math.max(0, Math.min(Math.floor(maxLag), n - 1));
  if (n < 3) return kMax >= 0 ? new Array<number>(kMax + 1).fill(0).map((_, k) => (k === 0 ? 1 : 0)) : [];
  let mean = 0;
  for (const x of xs) mean += x;
  mean /= n;
  let den = 0;
  for (const x of xs) den += (x - mean) * (x - mean);
  const out: number[] = [];
  for (let k = 0; k <= kMax; k++) {
    if (!(den > 0)) {
      // постоянный ряд: корреляции нет НЕ потому, что независимы, а потому, что
      // нет разброса. Ноль на лаге ≥1 честнее выдуманной единицы
      out.push(k === 0 ? 1 : 0);
      continue;
    }
    let num = 0;
    for (let i = k; i < n; i++) num += (xs[i]! - mean) * (xs[i - k]! - mean);
    out.push(num / den);
  }
  return out;
}

export interface AutocorrSummary {
  /** число наблюдений, по которым считалось (без хвостового бакета) */
  n: number;
  /** отброшено точек неравного шага */
  dropped: number;
  /** r₁ — «насколько сегодняшний бакет похож на вчерашний» */
  r1: number;
  /** вся ACF, k = 0…maxLag */
  acf: number[];
  /** порог значимости белого шума ±2/√n */
  noise: number;
  /**
   * Интегральное время автокорреляции `τ = 1 + 2·Σ r_k` по начальной
   * ПОЛОЖИТЕЛЬНОЙ последовательности (окно обрывается на первом r_k ≤ 0 —
   * приём Гейера: дальше в сумму идёт один шум).
   */
  tau: number;
  /** эффективное число независимых наблюдений `n / τ` */
  effectiveN: number;
  /**
   * Во сколько раз честный доверительный интервал ШИРЕ наивного `√(n/n_eff)`.
   * Это и есть ответ на «почему средних недостаточно»: 400 бакетов при τ = 12
   * несут информации как 33 независимых, и «±2%» на самом деле «±7%».
   */
  ciWidening: number;
  /**
   * Первый лаг, на котором корреляция падает ниже шума, — «через сколько
   * бакетов система забывает своё состояние». null, если не забывает в окне.
   */
  memoryLag: number | null;
}

/**
 * Сводка по автокорреляции ряда (обычно — очереди).
 *
 * @param maxLag сколько лагов считать; по умолчанию — n/4, дальше оценка сама шум
 */
export function autocorrSummary(pts: readonly LoadPoint[], maxLag?: number): AutocorrSummary {
  const { values, dropped } = equalStepValues(pts);
  const n = values.length;
  const kMax = Math.max(1, Math.floor(maxLag ?? Math.max(1, n / 4)));
  const acf = autocorrelation(values, kMax);
  const r1 = acf[1] ?? 0;
  const noise = n > 0 ? 2 / Math.sqrt(n) : NaN;
  let tau = 1;
  for (let k = 1; k < acf.length; k++) {
    const r = acf[k]!;
    if (!(r > 0)) break;
    tau += 2 * r;
  }
  let memoryLag: number | null = null;
  for (let k = 1; k < acf.length; k++) {
    if (Math.abs(acf[k]!) < noise) {
      memoryLag = k;
      break;
    }
  }
  const effectiveN = tau > 0 ? n / tau : NaN;
  return {
    n,
    dropped,
    r1,
    acf,
    noise,
    tau,
    effectiveN,
    ciWidening: effectiveN > 0 ? Math.sqrt(n / effectiveN) : NaN,
    memoryLag,
  };
}
