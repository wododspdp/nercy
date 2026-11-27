/**
 * Ф51-Б5 — РАЗБОР РЯДА ДЛЯ ЭКРАНА: то, что среднее спрятало.
 *
 * Тепловая карта Ф23 показывает КАДРЫ, графики — ЛИНИИ. Ни то ни другое не
 * отвечает на вопрос, который задаёт человек, принимающий решение: «сколько
 * времени было плохо, насколько плохо и почему одному среднему верить нельзя».
 * Здесь ряд Ф21 (с разрезами Ф51-Б5) превращается в три числа на узел:
 *
 *   • доля окна выше порога перегруза;
 *   • самый длинный и самый глубокий пик;
 *   • автокорреляция очереди и во сколько раз она расширяет интервал.
 *
 * Счёт живёт в `@ops/core/series-stats` (движковая часть), здесь — сборка по
 * узлам, разрезы и ФОРМУЛИРОВКИ. Числа не пересчитываются: дублировать формулу
 * ради экрана значило бы завести второй источник истины.
 */
import type { RunResult, SeriesPoint, OverloadStats, AutocorrSummary } from '@ops/core';
import {
  utilizationSeries, pointSeries, timeAverage, overloadStats, autocorrSummary,
} from '@ops/core';

/** Порог перегруза. Та же граница, что у уровня «насыщен» в тепловой карте Ф23. */
export const OVERLOAD_THRESHOLD = 0.9;

/** Разрез по одному классу заявок в пределах узла. */
export interface ClassSlice {
  id: string;
  priority: number;
  /** средняя очередь ЭТОГО класса за окно */
  meanQueue: number;
  /** доля общей очереди узла, которую держит класс */
  queueShare: number;
  /** максимум средней очереди класса по бакетам */
  peakQueue: number;
  /** среднее число приборов, занятых классом */
  meanBusy: number;
  arrivals: number;
  departures: number;
  /** доля входного потока узла */
  arrivalShare: number;
}

/** Разрез по одному исполнителю в пределах узла. */
export interface ResourceSlice {
  id: string;
  /** среднее число дел ЭТОГО узла в руках человека */
  meanBusy: number;
  /** максимум по бакетам */
  peakBusy: number;
  /** доля работы узла, которую вынес этот человек */
  workShare: number;
  /** доля окна, когда человек был занят этим узлом больше чем на 90% */
  busyShare: number;
}

export interface NodeTransient {
  node: string;
  /** длительность бакета — без неё доля времени не имеет смысла */
  bucket: number;
  /** средняя занятость за окно: то самое число, которое всё прячет */
  meanUtilization: number;
  /** максимум занятости по бакетам */
  peakUtilization: number;
  overload: OverloadStats;
  /**
   * 🔴 РЕВЬЮ-2: ДОЛЯ ОКНА, КОГДА СТАНЦИЯ БЫЛА ЗАКРЫТА (мощность 0).
   *
   * Занятость считается от СМЕННОГО времени: бакеты без приборов в знаменатель
   * не идут. Конвенция защитима (та же, что у занятости человека), но без этого
   * числа она превращается во враньё: на сцене «рабочий день» половина бакетов
   * нулевые, вместе с ними из счёта уходит 13.9 % всей работы станции, панель
   * упирается в потолок 1.00 — а ρ по плану смен в выгрузке 1.16, то есть
   * система неустойчива. Два числа законны, но экран обязан сказать, какое из
   * них он показывает.
   */
  closedShare: number;
  /** были ли бакеты, по которым занятость вообще считалась */
  hasLoad: boolean;
  meanQueue: number;
  peakQueue: number;
  /**
   * ПИКИ ОЧЕРЕДИ над её собственным средним.
   *
   * 🔴 Почему отдельно от `overload`, хотя «глубина пика» уже там. Занятость по
   * построению не бывает больше единицы: `(busy + blocked) / c ≤ 1`, и глубина
   * ρ-пика ВСЕГДА упирается в 1.00 — как метрика «насколько плохо» она пустая.
   * Замер на сцене-приливе: глубина ρ ровно 1.000 и там, где очередь 12, и там,
   * где 223. Глубина живёт в очереди, длительность — в занятости; смешивать их
   * в одно число нельзя.
   *
   * Порог — СОБСТВЕННОЕ среднее узла: «пик» здесь означает «выше своей нормы»,
   * а не «выше абсолютной величины», которой у очереди нет.
   */
  queueSpikes: OverloadStats;
  /** во сколько раз худший бакет тяжелее среднего */
  peakToMean: number;
  /** автокорреляция ОЧЕРЕДИ — объяснение, почему средних недостаточно */
  queueAcf: AutocorrSummary;
  byClass?: ClassSlice[];
  byResource?: ResourceSlice[];
  /**
   * ВЕРДИКТ: среднее говорит «запас есть», а запись — нет. Считается, а не
   * декларируется: истина ровно тогда, когда средняя ниже порога, а времени
   * выше порога набралось заметно.
   */
  meanMisleads: boolean;
  summary: string;
}

/** Формат числа для подписи: короткий и без вранья про точность. */
function num(x: number, digits = 2): string {
  return Number.isFinite(x) ? x.toFixed(digits) : '—';
}

function pct(x: number): string {
  return Number.isFinite(x) ? `${(x * 100).toFixed(1)}%` : '—';
}

/**
 * Разбор ряда одного прогона.
 *
 * @param servers штатное число приборов по узлам — запасной знаменатель для
 *   сетей без расписания смен (при расписании мощность берётся из самой точки)
 */
export function analyzeSeries(
  result: RunResult,
  servers: Record<string, number>,
  opts: { threshold?: number; maxLag?: number } = {},
): NodeTransient[] {
  const series = result.series ?? [];
  if (series.length === 0) return [];
  const threshold = opts.threshold ?? OVERLOAD_THRESHOLD;
  const nodes: string[] = [];
  for (const p of series) if (!nodes.includes(p.node)) nodes.push(p.node);

  const out: NodeTransient[] = [];
  for (const node of nodes) {
    const util = utilizationSeries(series, node, servers[node]);
    const queue = pointSeries(series, node, (p) => p.qLen);
    const overload = overloadStats(util, threshold);
    const queueAcf = autocorrSummary(queue, opts.maxLag);
    const meanQueue = timeAverage(queue);
    const peakQueue = queue.reduce((a, p) => Math.max(a, p.value), 0);
    const queueSpikes = overloadStats(queue, meanQueue);
    const meanUtilization = overload.mean;
    const nodePts = series.filter((p) => p.node === node);
    const st = result.stations.find((s) => s.id === node);

    // доля времени, когда станция была ЗАКРЫТА (мощность 0): бакеты без приборов
    // не идут в занятость, и без этого числа потолок 1.00 на экране спорит с ρ>1
    const nodeWindow = nodePts.reduce((a, p) => a + p.dt, 0);
    const closedShare = nodeWindow > 0
      ? nodePts.reduce((a, p) => a + ((p.servers ?? servers[node]) === 0 ? p.dt : 0), 0) / nodeWindow
      : 0;

    const byClass = sliceByClass(nodePts, st?.byClass, result.windowLen, meanQueue);
    const byResource = sliceByResource(nodePts, result, node);

    const meanMisleads = meanUtilization < threshold && overload.share > 0.05;
    out.push({
      node,
      bucket: overload.bucket,
      meanUtilization,
      peakUtilization: overload.max,
      overload,
      closedShare,
      hasLoad: util.length > 0,
      meanQueue,
      peakQueue,
      queueSpikes,
      peakToMean: meanQueue > 0 ? peakQueue / meanQueue : NaN,
      queueAcf,
      ...(byClass !== undefined ? { byClass } : {}),
      ...(byResource !== undefined ? { byResource } : {}),
      meanMisleads,
      summary: summarize(node, meanUtilization, overload, queueSpikes, meanQueue, queueAcf, meanMisleads, threshold, closedShare, util.length > 0),
    });
  }
  return out;
}

function sliceByClass(
  pts: SeriesPoint[],
  meta: RunResult['stations'][number]['byClass'],
  windowLen: number,
  meanQueue: number,
): ClassSlice[] | undefined {
  const first = pts[0];
  if (first?.qLenByClass === undefined || meta === undefined) return undefined;
  const k = first.qLenByClass.length;
  const out: ClassSlice[] = [];
  let arrTotal = 0;
  for (const p of pts) arrTotal += p.arrivals;
  for (let i = 0; i < k; i++) {
    let qInt = 0;
    let bInt = 0;
    let peak = 0;
    let arr = 0;
    let dep = 0;
    for (const p of pts) {
      const q = p.qLenByClass?.[i] ?? 0;
      qInt += q * p.dt;
      bInt += (p.busyByClass?.[i] ?? 0) * p.dt;
      if (q > peak) peak = q;
      arr += p.arrivalsByClass?.[i] ?? 0;
      dep += p.departuresByClass?.[i] ?? 0;
    }
    const meanQ = windowLen > 0 ? qInt / windowLen : NaN;
    out.push({
      id: meta[i]?.id ?? `класс ${i + 1}`,
      priority: meta[i]?.priority ?? i,
      meanQueue: meanQ,
      // доля общей очереди: знаменатель НАЗВАН, а не подразумевается
      queueShare: meanQueue > 0 ? meanQ / meanQueue : NaN,
      peakQueue: peak,
      meanBusy: windowLen > 0 ? bInt / windowLen : NaN,
      arrivals: arr,
      departures: dep,
      arrivalShare: arrTotal > 0 ? arr / arrTotal : NaN,
    });
  }
  return out;
}

function sliceByResource(pts: SeriesPoint[], result: RunResult, node: string): ResourceSlice[] | undefined {
  const first = pts[0];
  if (first?.busyByResource === undefined || result.resources === undefined) return undefined;
  const k = first.busyByResource.length;
  const totals: number[] = new Array<number>(k).fill(0);
  const peaks: number[] = new Array<number>(k).fill(0);
  const busyTime: number[] = new Array<number>(k).fill(0);
  let window = 0;
  for (const p of pts) {
    window += p.dt;
    for (let i = 0; i < k; i++) {
      const v = p.busyByResource?.[i] ?? 0;
      totals[i]! += v * p.dt;
      if (v > peaks[i]!) peaks[i] = v;
      if (v > 0.9) busyTime[i]! += p.dt;
    }
  }
  const grand = totals.reduce((a, b) => a + b, 0);
  const out: ResourceSlice[] = [];
  for (let i = 0; i < k; i++) {
    out.push({
      id: result.resources[i]?.id ?? `исполнитель ${i + 1}`,
      meanBusy: window > 0 ? totals[i]! / window : NaN,
      peakBusy: peaks[i]!,
      workShare: grand > 0 ? totals[i]! / grand : NaN,
      busyShare: window > 0 ? busyTime[i]! / window : NaN,
    });
  }
  /*
   * Человек, не работавший на узле НИ СЕКУНДЫ, из разреза НЕ выбрасывается:
   * ноль здесь — это ответ («сюда его ни разу не поставили»), а пропуск строки
   * читался бы как «данных нет». Разные вещи.
   */
  return out;
}

/**
 * Формулировка. Каждое утверждение подпёрто ЧИСЛОМ — иначе это украшение, а не
 * вывод: «система перегружена» без доли времени и глубины ничего не решает.
 */
function summarize(
  node: string,
  mean: number,
  o: OverloadStats,
  spikes: OverloadStats,
  meanQueue: number,
  acf: AutocorrSummary,
  misleads: boolean,
  threshold: number,
  closedShare: number,
  hasLoad: boolean,
): string {
  const parts: string[] = [];
  /**
   * 🔴 РЕВЬЮ-2: «ПОРОГ НЕ ПРОБИТ» ПОД ПОЛНОЙ ОЧЕРЕДЬЮ. Если всё окно пришлось на
   * закрытую смену, точек занятости нет вовсе, и ветка `else` печатала хорошую
   * новость там, где данных нет: «порог 0.90 не пробит ни разу» при очереди 182.
   * Выгрузка на той же сцене честно ставит NaN — трактовки обязаны совпадать.
   */
  if (!hasLoad) {
    parts.push(
      `${node}: занятость НЕ ПОСЧИТАНА — станция закрыта всё окно `
      + `(мощность 0). Это «нет данных», а не «нагрузки не было».`,
    );
    return parts.join(' · ');
  }
  parts.push(`${node}: средняя занятость ${num(mean)}`);
  if (closedShare > 0) {
    // конвенция названа ЧИСЛОМ: иначе потолок 1.00 на экране спорит с ρ>1 в выгрузке
    parts.push(
      `считано от СМЕННОГО времени: ${pct(closedShare)} окна станция закрыта `
      + `(ρ по плану смен — в таблице узлов и в stations.csv, он может быть > 1)`,
    );
  }
  if (o.share > 0) {
    parts.push(
      `выше ${num(threshold, 2)} — ${pct(o.share)} окна (${o.episodes.length} эпизод(ов), `
      + `самый длинный ${num(o.longest?.duration ?? 0, 1)} ед. времени)`,
    );
  } else {
    parts.push(`порог ${num(threshold, 2)} не пробит ни разу`);
  }
  if (spikes.deepest !== null) {
    // ГЛУБИНА берётся из очереди: у занятости она упирается в 1.00 всегда
    parts.push(
      `очередь в среднем ${num(meanQueue, 1)}, в пике ${num(spikes.deepest.depth, 1)} `
      + `(×${num(meanQueue > 0 ? spikes.deepest.depth / meanQueue : NaN, 1)}), `
      + `выше своей нормы ${pct(spikes.share)} времени, худший наплыв копил `
      + `${num(spikes.heaviest?.excessArea ?? 0, 0)} заявко-единиц сверх нормы за `
      + `${num(spikes.heaviest?.duration ?? 0, 0)} ед. времени`,
    );
  }
  if (misleads) {
    parts.push(
      `⚠ средняя обманывает: она ниже порога, а ${pct(o.share)} окна система стояла выше него`,
    );
  }
  if (acf.n >= 20) {
    parts.push(
      `автокорреляция очереди r₁=${num(acf.r1)}, память ${acf.memoryLag ?? '>' + String(acf.acf.length - 1)} бакет(ов): `
      + `${acf.n} наблюдений несут информации как ${Math.round(acf.effectiveN)} независимых, `
      + `честный интервал в ${num(acf.ciWidening, 1)}× шире наивного`,
    );
  }
  return parts.join('; ') + '.';
}

/**
 * Узлы, где среднее обманывает, — первым делом на экран. Порядок: по доле
 * времени в перегрузе, а не по средней (иначе список опять возглавит то, что и
 * так видно в таблице итогов).
 */
export function misleadingFirst(rows: NodeTransient[]): NodeTransient[] {
  return [...rows].sort((a, b) => {
    if (a.meanMisleads !== b.meanMisleads) return a.meanMisleads ? -1 : 1;
    return b.overload.share - a.overload.share;
  });
}

/**
 * Подпись о разрешении. Доля времени в перегрузе ЗАВИСИТ от бакета: пик короче
 * бакета усредняется и исчезает. Молчать об этом нельзя — число без разрешения
 * читается как физическая правда, а оно ещё и про инструмент.
 */
export function resolutionNote(bucket: number): string {
  const d = bucket < 1 ? 3 : 1;
  return (
    `Доля времени считается по бакетам длиной ${bucket.toFixed(d)}: точка ряда — СРЕДНЕЕ за бакет, `
    + 'и пик короче бакета в неё усредняется. Мельче бакет — больше перегруза видно; '
    + 'сравнивать доли между прогонами можно только при одинаковом бакете.'
  );
}
