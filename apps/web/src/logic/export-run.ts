/**
 * Ф22 — выгрузка прогона: JSON (полный) и CSV (для таблицы).
 *
 * ЧИСТЫЕ функции, без DOM. Правило фазы: выгрузка без `seed`, версии движка и хэша сети
 * бесполезна — цифры невозможно повторить, а значит и спорить с ними не о чем.
 */
import {
  ENGINE_VERSION, hashNetwork,
  type DistributionCfg, type LeadDistribution, type NetworkCfg, type RunResult, type SeriesPoint,
} from '@ops/core';
import { pooledLeadDist } from './dist-view.js';

/**
 * 🔴 РЕВЬЮ: ВЫГРУЗКА НЕ СОДЕРЖАЛА НИ ОДНОГО ЧИСЛА С ЭКРАНА.
 *
 * Панель распределения показывает форму по ОБЪЕДИНЁННОЙ выборке всех
 * репликаций (`pooledLeadDist`), а все три таблицы блока писались строго ПО
 * РЕПЛИКАЦИЯМ — пула не было нигде. Замер расхождения (дефолты Конструктора,
 * seed 42, бимодальная сцена): экран `p95 = 7.4493` против реплик
 * {9.199, 6.595, 7.542, 8.575, 6.940}; экран `n = 17 452` против
 * {3536, 3506, 3543, 3422, 3445}; экран «доля 3.048 %» против
 * {3.592, 2.424, 2.935, 3.098, 3.193} %. При этом подпись под панелью обещала
 * «сырьё и ТА ЖЕ ФОРМА — в выгрузке».
 *
 * Пул пишется ОТДЕЛЬНОЙ группой строк с меткой `pool` в колонке `replication` —
 * не строкой «итого» и не заменой: обе величины законны и отвечают на разные
 * вопросы («сколько в одном прогоне» против «какова форма по всему замеру»).
 * Метка нечисловая намеренно: `-1` или `5` смешались бы с номерами реплик при
 * сортировке и суммировании в чужом инструменте.
 */
export const POOL_LABEL = 'pool';

/**
 * Всё, что влияет на числа, обязано быть здесь. Ревью показало дыру: `maxVisits`
 * менял throughput на 14% и dropped с 0 до 4699, а шапки двух прогонов были
 * побайтово одинаковыми — «повторить по выгрузке» становилось невозможным.
 */
export interface RunExportMeta {
  seed: number;
  replications: number;
  warmup: number;
  horizon: number;
  /** предохранитель циркуляции (влияет на dropped/throughput) */
  maxVisits?: number;
  /** узел DLQ для срезанных предохранителем */
  dlqOnMaxVisits?: string;
  /** разрешение телеметрии: без него ряды в повторе не совпадут */
  telemetryBucket?: number;
  /** метка времени выгрузки; передаётся снаружи — модуль остаётся детерминированным */
  exportedAt?: string;
  /** откуда прогон: задача, челлендж, конструктор */
  source?: string;
  /**
   * Ф51-Б1: настройка наблюдения за распределением. Физику она не трогает
   * (замок `lead-dist.test.ts`: leadTimes поэлементно те же), но ЧИСЛА В
   * ВЫГРУЗКЕ задаёт целиком: `bins` — границы корзин гистограммы и CDF, `slo` —
   * какие пороги вообще посчитаны, `stationReservoir` — какие именно ожидания
   * попали в выборку (розыгрыш из отдельного потока ГСЧ). Поэтому поле обязано
   * быть и в шапке, и в `runHash`: без него две выгрузки с РАЗНЫМИ гистограммами
   * были бы неотличимы по заголовку — тот же дефект, что был у `maxVisits` и
   * `telemetryBucket`.
   */
  distribution?: DistributionCfg;
  /**
   * Ф52 п.3: признак «мерить не на чем» — из результата прогона. Физику НЕ
   * меняет и потому в `runHash` не входит (`hashRun` отбрасывает его наравне с
   * меткой времени и источником), но в шапке обязан быть: без него `meta.csv`
   * мусорного прогона неотличим от честного.
   */
  scarce?: {
    observed: number;
    perReplication: number;
    threshold: number;
    affects: 'per-replication' | 'both';
  } | null;
}

/**
 * Параметры прогона в форме, которую принимает движок (для повтора один в один).
 *
 * 🔴 РЕВЬЮ: `replication` НЕ ПЕРЕДАВАЛСЯ, и повтор по выгрузке с
 * `replications: 3` в шапке воспроизводил ТОЛЬКО НУЛЕВУЮ репликацию — три раза
 * подряд одно и то же. Движок сидируется парой `(seed, replication)`; без
 * второго члена «повторить прогон» означает «повторить его пятую часть».
 *
 * Индекс — ОТДЕЛЬНЫЙ аргумент, а не поле шапки: в шапке лежит `replications`
 * (сколько их всего), и класть туда же «которая именно» значило бы держать в
 * одном поле два разных смысла. Повтор целиком — это цикл
 * `for (r = 0; r < meta.replications; r++) simulate(net, runCfgFromMeta(meta, r))`.
 * При `replication === undefined` поле не появляется вовсе — движок сам берёт
 * нулевую, и байт результата для прежних вызовов не меняется.
 */
export function runCfgFromMeta(meta: RunExportMeta, replication?: number): {
  seed: number; warmup: number; horizon: number; replication?: number;
  maxVisits?: number; dlqOnMaxVisits?: string; telemetry?: { bucket: number };
  distribution?: DistributionCfg;
} {
  return {
    seed: meta.seed,
    warmup: meta.warmup,
    horizon: meta.horizon,
    ...(replication !== undefined ? { replication } : {}),
    ...(meta.maxVisits !== undefined ? { maxVisits: meta.maxVisits } : {}),
    ...(meta.dlqOnMaxVisits !== undefined ? { dlqOnMaxVisits: meta.dlqOnMaxVisits } : {}),
    ...(meta.telemetryBucket !== undefined ? { telemetry: { bucket: meta.telemetryBucket } } : {}),
    // Ф51-Б1: без этого повтор по выгрузке дал бы прогон БЕЗ распределения —
    // то есть другой результат при побайтово той же шапке
    ...(meta.distribution !== undefined ? { distribution: meta.distribution } : {}),
  };
}

export interface RunExport {
  kind: 'ops-architect/run-export';
  version: 1;
  /** `netHash` — по сети, `runHash` — по сети ВМЕСТЕ с параметрами прогона */
  engine: { version: string; netHash: string; runHash: string };
  run: RunExportMeta;
  net: NetworkCfg;
  /** агрегаты по репликациям, как их отдал движок */
  replicationsData: RunResult[];
  /**
   * По умолчанию сырые lead time в JSON не дублируются — они и так выгружаются
   * отдельным CSV, а занимают ~80% объёма (run.json дефолтного прогона: 0.88 МБ,
   * из них 0.71 МБ — leadTimes; при R=50/horizon=200k — 249 МБ).
   */
  leadTimesIncluded: boolean;
}

export interface RunExportOptions {
  /** включить сырые lead time прямо в JSON (тяжело — см. `leadTimesIncluded`) */
  includeLeadTimes?: boolean;
}

/** Хэш эксперимента целиком: сеть + всё, что задаёт прогон. */
export function hashRun(net: NetworkCfg, meta: RunExportMeta): string {
  // `scarce` отбрасывается наравне с меткой времени и источником: он свойство
  // РЕЗУЛЬТАТА, а не параметр прогона. Иначе один и тот же эксперимент менял бы
  // хэш от того, сколько заявок успело дойти, — и «повторить по хэшу» сломалось
  const { exportedAt: _t, source: _s, scarce: _sc, ...physics } = meta;
  return hashNetwork({ net, run: physics });
}

/** Полная выгрузка: конфигурация + агрегаты + серии + всё для повтора. */
export function buildRunExport(
  net: NetworkCfg,
  results: RunResult[],
  meta: RunExportMeta,
  opts: RunExportOptions = {},
): RunExport {
  const includeLeadTimes = opts.includeLeadTimes === true;
  return {
    kind: 'ops-architect/run-export',
    version: 1,
    engine: { version: ENGINE_VERSION, netHash: hashNetwork(net), runHash: hashRun(net, meta) },
    run: meta,
    net,
    replicationsData: includeLeadTimes ? results : results.map((r) => ({ ...r, leadTimes: [] })),
    leadTimesIncluded: includeLeadTimes,
  };
}

export function runExportToJson(
  net: NetworkCfg,
  results: RunResult[],
  meta: RunExportMeta,
  opts: RunExportOptions = {},
): string {
  return JSON.stringify(buildRunExport(net, results, meta, opts), null, 2);
}

/* ───────────────────────── CSV ───────────────────────── */

/**
 * Гардрейл формата (роадмап §3): разделитель `,`, десятичная точка `.`, UTF-8 С BOM.
 * Без BOM Excel открывает кириллицу в заголовках как мусор, и «выгрузил → посмотрел»
 * превращается в «выгрузил → чинил кодировку».
 */
const BOM = '﻿';

function csvCell(x: string | number): string {
  if (typeof x === 'number') {
    // NaN («наблюдений не было») и ±∞ («не ограничено») — РАЗНЫЕ вещи, и схлопывать их
    // в одну пустую ячейку нельзя: fmtMetric в UI их различает, выгрузка обязана тоже
    if (Number.isFinite(x)) return String(x);
    if (Number.isNaN(x)) return '';
    return x > 0 ? 'Infinity' : '-Infinity';
  }
  // \r тоже разрывает строку в половине парсеров — экранируем наравне с \n
  return /[",\n\r]/.test(x) ? `"${x.replace(/"/g, '""')}"` : x;
}

function csvRows(header: string[], rows: Array<Array<string | number>>): string {
  return BOM + [header.join(','), ...rows.map((r) => r.map(csvCell).join(','))].join('\n') + '\n';
}

/** Шапка воспроизводимости — одинаковая во всех CSV: без неё таблица анонимна. */
function metaRows(meta: RunExportMeta, netHash: string, runHash: string): Array<Array<string | number>> {
  const rows: Array<Array<string | number>> = [
    ['seed', meta.seed],
    ['replications', meta.replications],
    ['warmup', meta.warmup],
    ['horizon', meta.horizon],
  ];
  // параметры, меняющие числа: пишем ЯВНО, в том числе когда не заданы —
  // «поля нет» и «поле по умолчанию» читатель различить не обязан
  rows.push(['maxVisits', meta.maxVisits ?? 'по умолчанию']);
  rows.push(['dlqOnMaxVisits', meta.dlqOnMaxVisits ?? 'нет']);
  rows.push(['telemetryBucket', meta.telemetryBucket ?? 'нет']);
  /**
   * Ф51-Б1: настройка распределения — тремя ОТДЕЛЬНЫМИ строками, а не одной
   * «включено». Гистограмма на 8 корзинах и на 40 — разные таблицы, порог 12 и
   * порог 20 — разные доли, резервуар 100 и 1000 — разные выборки; строка
   * «distribution=да» не различала бы ни одного из этих случаев.
   * Разделитель порогов — `;`: запятая внутри ячейки уехала бы в соседнюю колонку.
   */
  const d = meta.distribution;
  rows.push(['distBins', d === undefined ? 'нет' : d.bins ?? 'по умолчанию']);
  rows.push(['distSlo', d === undefined || (d.slo?.length ?? 0) === 0 ? 'нет' : d.slo!.join(';')]);
  rows.push(['distStationReservoir', d === undefined ? 'нет' : d.stationReservoir ?? 'по умолчанию']);
  /**
   * Ф52 п.3: ПРИЗНАК «МЕРИТЬ НЕ НА ЧЕМ» — В ШАПКЕ.
   *
   * Комментарий стора обещал, что признак «попадает в выгрузку», но `meta.csv`
   * мусорного прогона был неотличим от честного: числа в файлах стояли те же,
   * а того, что они посчитаны по горстке наблюдений, не говорило ничто.
   *
   * Пишется ВСЕГДА, в том числе «нет» — иначе отсутствие строки читалось бы как
   * «файл старого формата», а не как «наблюдений хватало». Знаменатели названы
   * оба: `observed` — объединённая выборка, `perReplication` — средние по
   * репликам; один приговор всему файлу был бы ложью (это и есть `affects`).
   *
   * В `runHash` признак НЕ входит намеренно: он свойство РЕЗУЛЬТАТА, а не
   * параметр прогона, и физику не меняет — два прогона с одинаковой физикой
   * обязаны иметь один хэш.
   */
  const sc = meta.scarce;
  rows.push(['scarce', sc === undefined || sc === null ? 'нет' : 'да']);
  rows.push(['scarceObserved', sc == null ? '' : sc.observed]);
  rows.push(['scarcePerReplication', sc == null ? '' : sc.perReplication]);
  rows.push(['scarceThreshold', sc == null ? '' : sc.threshold]);
  rows.push(['scarceAffects', sc == null ? '' : sc.affects]);
  rows.push(['engineVersion', ENGINE_VERSION], ['netHash', netHash], ['runHash', runHash]);
  if (meta.source !== undefined) rows.push(['source', meta.source]);
  if (meta.exportedAt !== undefined) rows.push(['exportedAt', meta.exportedAt]);
  return rows;
}

/** Таблица «шапка прогона» — то, что позволяет повторить цифры. */
export function metaCsv(net: NetworkCfg, meta: RunExportMeta): string {
  return csvRows(['key', 'value'], metaRows(meta, hashNetwork(net), hashRun(net, meta)));
}

/**
 * Таблица по узлам: одна строка = станция × репликация.
 *
 * Ф51-Б1: `WqP99` и `WqMax` — колонки УСЛОВНЫЕ, как и сами поля движка. Ставить
 * их всегда значило бы печатать две пустые колонки на каждом прогоне без
 * наблюдения; не ставить никогда — повторить Ф50-Б6, где «таблица по узлам»
 * молча теряла ровно то, ради чего блок делался (там были классы, здесь хвост).
 *
 * 🔴 РЕВЬЮ: КОЛОНКА `abandoned` ОТСУТСТВОВАЛА ВОВСЕ. Весь хвост станции
 * (`Wq`, `WqP50`, `WqP95`, `WqP99`, `WqMax`) считается ПО ДОЖДАВШИМСЯ — массив
 * ожиданий наполняется при старте обслуживания, и ушедший по нетерпению в него
 * не попадает. Рядом с `served` стоял только `served`, поэтому «WqMax = 5.0»
 * читалось как «дольше пяти никто не ждал», хотя замер даёт 38.3 % ушедших и
 * `WqMax`, прижатый к самому терпению. Колонка условная по тому же признаку,
 * что и поле движка: терпения в сети нет — колонки нет.
 */
export function stationsCsv(net: NetworkCfg, results: RunResult[]): string {
  /**
   * Штат берётся из СЕТИ: в метриках его нет, там только фактическая мощность.
   *
   * ⚠ У станции НА ПУЛЕ поле `servers` в конфиге мёртвое (интерфейс его прямо
   * гасит подписью «не действует: люди из пула»), и напечатать его значило бы
   * выдать за знаменатель число, на котором панель уже ошибалась втрое (ревью,
   * MED-4: занятость 2.401 против истинной 0.800). Поэтому у пулевых станций
   * штата нет — есть фактическая мощность.
   */
  const staffOf = new Map<string, number>();
  for (const n of net.nodes) {
    if (n.kind !== 'station') continue;
    if ((n as { staffedBy?: string }).staffedBy === 'pool') continue;
    staffOf.set(n.id, n.servers);
  }
  const tail = results.some((r) => r.stations.some((st) => st.WqP99 !== undefined));
  const loss = results.some((r) => r.stations.some((st) => st.abandoned !== undefined));
  // мощность по факту печатается только там, где она отличается от штата:
  // при расписаниях смен (станции ИЛИ людей в пуле) знаменатель — именно факт
  // штат берётся из СЕТИ (в метриках его нет), поэтому и сравнение — с ним
  const anyMean = results.some((r) => r.stations.some(
    (st) => st.serversMean !== undefined && st.serversMean !== staffOf.get(st.id),
  ));
  const rows: Array<Array<string | number>> = [];
  results.forEach((r, rep) => {
    for (const st of r.stations) {
      rows.push([
        /**
         * 🔴 РЕВЬЮ (HIGH-3): ЗНАМЕНАТЕЛЯ НЕ БЫЛО НИ В ОДНОМ CSV.
         *
         * Ряд отдаёт `busy` и `blocked` в ЕДИНИЦАХ ПРИБОРОВ, а занятость — это
         * `(busy + blocked) / c`. Числа `c` в выгрузке не было нигде: человек,
         * считающий «по таблице», на станции с тремя приборами получал 2.4
         * вместо 0.8 — ошибку ровно в `c` раз. Замок автора этого не ловил,
         * потому что единственная сцена была `c = 1`, где деление не исполняется.
         *
         * `serversMean` — ФАКТИЧЕСКАЯ средняя мощность за окно: при сменах (и у
         * станции, и у людей в пуле) штат и факт расходятся, а знаменателем
         * служит именно факт. Колонка условная: без расписаний она равна штату
         * и была бы дубликатом.
         */
        rep, st.id, staffOf.get(st.id) ?? Number.NaN,
        ...(anyMean ? [st.serversMean ?? Number.NaN] : []),
        st.rho, st.Lq, st.Wq, st.WqP50, st.WqP95,
        ...(tail ? [st.WqP99 ?? Number.NaN, st.WqMax ?? Number.NaN] : []),
        st.blockedShare, st.served,
        // знаменатель хвоста: served — дождавшиеся, abandoned — те, кого в
        // Wq*/WqMax НЕТ. Без второго числа первое читается как «все»
        ...(loss ? [st.abandoned ?? Number.NaN] : []),
        st.delayContribution,
      ]);
    }
  });
  return csvRows(
    [
      'replication', 'node', 'servers',
      ...(anyMean ? ['serversMean'] : []),
      'rho', 'Lq', 'Wq', 'WqP50', 'WqP95',
      ...(tail ? ['WqP99', 'WqMax'] : []),
      'blockedShare', 'served',
      ...(loss ? ['abandoned'] : []),
      'delayContribution',
    ],
    rows,
  );
}

/* ─────────────── Ф51-Б1: распределение вместо трёх чисел ─────────────── */

/**
 * ФОРМА времени прохода: одна строка = репликация × величина (длинный формат).
 *
 * До блока выгрузка отдавала сырые lead time и три агрегата в `run.json`. Форму
 * по сырью человек мог восстановить сам — но только тот, кто знает, что p95 это
 * граница, а не мера. Здесь она посчитана ТЕМ ЖЕ кодом, что и на экране
 * (`@ops/core.summarize`), поэтому таблица и панель не могут разойтись.
 *
 * `null` — если распределение не считалось (условность, как у `classes.csv`).
 *
 * `pooled` — форма по ОБЪЕДИНЁННОЙ выборке (то, что на экране). Пишется группой
 * строк с меткой `pool`; см. `POOL_LABEL`.
 */
export function leadDistCsv(results: RunResult[], pooled?: LeadDistribution): string | null {
  const rows: Array<Array<string | number>> = [];
  const shape = (tag: string | number, d: LeadDistribution): void => {
    const metrics: Array<[string, number]> = [
      ['n', d.n],
      ['mean', d.mean],
      ['sd', d.sd],
      ['p50', d.p50],
      ['p90', d.p90],
      ['p95', d.p95],
      ['p99', d.p99],
      ['max', d.max],
      ['skewness', d.skewness],
      ['tailRatio', d.tailRatio],
    ];
    for (const [metric, value] of metrics) rows.push([tag, metric, value]);
  };
  results.forEach((r, rep) => {
    if (r.leadDist !== undefined) shape(rep, r.leadDist);
  });
  if (rows.length === 0) return null;
  if (pooled !== undefined) shape(POOL_LABEL, pooled);
  return csvRows(['replication', 'metric', 'value'], rows);
}

/**
 * ГИСТОГРАММА + ЭМПИРИЧЕСКАЯ CDF на тех же границах: одна строка = корзина.
 *
 * `lo`/`hi` печатаются обе, потому что «граница корзины» без второй границы —
 * это точка, а не интервал: по одному краю нельзя ни нарисовать столбик, ни
 * понять его ширину (у вырожденной выборки она вообще ноль).
 */
export function leadHistCsv(results: RunResult[], pooled?: LeadDistribution): string | null {
  const rows: Array<Array<string | number>> = [];
  const bins = (tag: string | number, h: LeadDistribution['hist']): void => {
    for (let i = 0; i < h.counts.length; i++) {
      const lo = i === 0 ? h.lo : h.edges[i - 1]!;
      rows.push([
        tag, i, lo, h.edges[i]!, h.counts[i]!,
        // доля в корзине: без неё сравнить две репликации с разным n нельзя
        h.n > 0 ? h.counts[i]! / h.n : Number.NaN,
        h.cdf[i]!,
      ]);
    }
  };
  results.forEach((r, rep) => {
    if (r.leadDist !== undefined) bins(rep, r.leadDist.hist);
  });
  if (rows.length === 0) return null;
  /**
   * Пул тут особенно важен: у каждой репликации СВОИ границы корзин (свой
   * минимум и максимум), поэтому усреднить построчно нельзя вовсе — гистограмма
   * экрана восстановима из этого файла ТОЛЬКО по строкам `pool`.
   */
  if (pooled !== undefined) bins(POOL_LABEL, pooled.hist);
  return csvRows(['replication', 'bin', 'lo', 'hi', 'count', 'share', 'cdf'], rows);
}

/**
 * ДОЛЯ ЗА ПОРОГОМ — с ОБОИМИ знаменателями (см. `SloShare` в ядре): «по
 * дошедшим» это метрика по выжившим, и одна она врёт на сетях с потерями.
 *
 * `null` — если порогов не задавали. Выдумать порог выгрузка не вправе так же,
 * как и движок: он про бизнес, а не про статистику.
 */
export function sloCsv(results: RunResult[], pooled?: LeadDistribution): string | null {
  const rows: Array<Array<string | number>> = [];
  const shares = (tag: string | number, d: LeadDistribution): void => {
    for (const s of d.slo) {
      rows.push([
        tag, s.threshold, s.over, s.completed, s.arrived, s.notCompleted,
        s.overAmongCompleted, s.overAmongArrivedWorstCase,
      ]);
    }
  };
  results.forEach((r, rep) => {
    if (r.leadDist !== undefined) shares(rep, r.leadDist);
  });
  if (rows.length === 0) return null;
  // именно это число печатает панель как «за SLO … % дошедших» — до пула его в
  // выгрузке не было, и сверить экран с таблицей было НЕЧЕМ
  if (pooled !== undefined) shares(POOL_LABEL, pooled);
  return csvRows(
    ['replication', 'threshold', 'over', 'completed', 'arrived', 'notCompleted',
      'overAmongCompleted', 'overAmongArrivedWorstCase'],
    rows,
  );
}

/**
 * СЫРЫЕ ОЖИДАНИЯ СТАНЦИЙ — резервуарная выборка со ЗНАМЕНАТЕЛЕМ В КАЖДОЙ СТРОКЕ.
 *
 * `seen` и `capacity` повторяются на каждой строке намеренно: таблицу почти
 * всегда фильтруют по узлу, и знаменатель, вынесенный в отдельный файл или в
 * шапку, при первой же фильтрации теряется — а без него «1000 значений»
 * читаются как «столько и было», хотя за ними стоит 360 000 наблюдений.
 *
 * Станция, у которой ожиданий НЕ БЫЛО ВОВСЕ, всё равно даёт строку: `seen = 0`
 * и пустые `index`/`wait`. Пропустить её значило бы стереть разницу между «не
 * ждали» и «станции нет в прогоне».
 */
export function stationWaitsCsv(results: RunResult[]): string | null {
  const rows: Array<Array<string | number>> = [];
  let any = false;
  results.forEach((r, rep) => {
    for (const st of r.stations) {
      const ws = st.waitSample;
      if (ws === undefined) continue;
      any = true;
      if (ws.values.length === 0) {
        rows.push([rep, st.id, ws.seen, ws.capacity, Number.NaN, Number.NaN]);
        continue;
      }
      ws.values.forEach((w, i) => rows.push([rep, st.id, ws.seen, ws.capacity, i, w]));
    }
  });
  if (!any) return null;
  return csvRows(['replication', 'node', 'seen', 'capacity', 'index', 'wait'], rows);
}

/**
 * 🔴 ТРЕТЬЕ РЕВЬЮ (Ф50-Б6): ВЫГРУЗКА ВЫГЛЯДЕЛА ПОЛНОЙ, НО БЫЛА КЛАСС-СЛЕПА.
 *
 * `run.json` содержал `byClass` и `abandonedCls`, а `stations.csv` — тот самый,
 * что сделан «для Excel» (BOM, запятая, точка) — нет. Человек выгружал «таблицу
 * по узлам», открывал её в привычном инструменте и молча терял и разрез по
 * классам, и уходы: ровно те величины, ради которых блок и делался.
 *
 * Отдельным файлом, а не колонками в `stations.csv`: у станции одна строка на
 * репликацию, у класса — своя, и смешивать разные единицы наблюдения в одной
 * таблице значит заставлять человека фильтровать её руками.
 *
 * Файла НЕТ вовсе, если классов в сети нет (условность, как у полей движка).
 */
/**
 * Ф53 — узлы-задержки ОТДЕЛЬНЫМ файлом, а не колонками в `stations.csv`.
 *
 * Единица наблюдения там другая: у станции есть очередь и загрузка, у дороги их
 * нет, и общая таблица заставила бы печатать в этих колонках нули. Ноль читается
 * как «свободно», хотя величины не существует — тот же дефект, что «загрузка при
 * общем пуле», только заранее. Прецедент разделения — `classes.csv`.
 */
export function transitsCsv(results: RunResult[]): string | null {
  const rows: Array<Array<string | number>> = [];
  results.forEach((r, rep) => {
    for (const t of r.transits ?? []) {
      rows.push([rep, t.id, t.inTransitMean, t.inTransitVar, t.meanTime, t.entered, t.exited, t.blockedMean]);
    }
  });
  if (rows.length === 0) return null;
  return csvRows(
    ['replication', 'node', 'inTransitMean', 'inTransitVar', 'meanTime', 'entered', 'exited', 'blockedMean'],
    rows,
  );
}

export function classesCsv(results: RunResult[]): string | null {
  const rows: Array<Array<string | number>> = [];
  results.forEach((r, rep) => {
    for (const st of r.stations) {
      for (const c of st.byClass ?? []) {
        rows.push([
          rep, st.id, c.id, c.priority, c.Wq, c.WqP95, c.served,
          c.abandonedCls ?? Number.NaN,
        ]);
      }
    }
  });
  if (rows.length === 0) return null;
  return csvRows(
    ['replication', 'node', 'class', 'priority', 'Wq', 'WqP95', 'served', 'abandoned'],
    rows,
  );
}

/**
 * Серии в ДЛИННОМ формате `replication,t,node,metric,value` — так строятся сводные
 * таблицы и графики в любом инструменте без перекладывания колонок руками.
 *
 * 🔴 ДОЛГ Ф51-Б5 (закрыт здесь): РЯД ВЫГРУЖАЛСЯ БЕЗ ЗНАМЕНАТЕЛЯ И БЕЗ БЛОКИРОВКИ.
 *
 * Выгружались `qLen/busy/arrivals/departures`, а экран считает занятость как
 * `(busy + blocked) / c(t)` — ровно тот канал `blocked`, из-за отсутствия
 * которого в Ф23 тепловая карта красила заблокированный узел «свободным»
 * (Lq=300, блокировка 53 %, «запас есть» в 98 кадрах из 100). Человек,
 * выгрузивший ряд, воспроизводил на нём тот же самый дефект: по таблице
 * получалось `busy/c`, и ни одно число экрана не сходилось.
 *
 * `servers` — тот же долг со стороны знаменателя: при расписании смен мощность
 * меняется во времени, и деление на «штатное c» из шапки даёт занятость
 * забитой станции 0.239 (замер Ф50-Б2). Метрика выводится ТОЛЬКО у точек, где
 * поле есть: у сети без расписания его нет и в самом ряду, а колонка нулей
 * рядом с ненулевым `busy` была бы ложью, а не отсутствием данных.
 */
export function seriesCsv(results: RunResult[]): string {
  const rows: Array<Array<string | number>> = [];
  results.forEach((r, rep) => {
    for (const p of r.series ?? []) {
      const metrics: Array<[string, number]> = [
        ['qLen', p.qLen],
        ['busy', p.busy],
        ['blocked', p.blocked],
        ['arrivals', p.arrivals],
        ['departures', p.departures],
      ];
      if (p.servers !== undefined) metrics.push(['servers', p.servers]);
      for (const [metric, value] of metrics) rows.push([rep, p.t, p.dt, p.node, metric, value]);
    }
  });
  return csvRows(['replication', 't', 'dt', 'node', 'metric', 'value'], rows);
}

/**
 * РАЗРЕЗЫ РЯДА ПО КЛАССАМ И ИСПОЛНИТЕЛЯМ — отдельным файлом (долг Ф51-Б5).
 *
 * Отдельным, а не колонками в `series.csv`, по той же причине, что и
 * `classes.csv`: единица наблюдения другая. В `series.csv` строка — это
 * «узел × момент», здесь — «узел × момент × класс (или человек)», и смешать их
 * значит заставить человека фильтровать таблицу руками, а всякий, кто этого не
 * сделает, посчитает каждый бакет столько раз, сколько классов.
 *
 * ⚠ `sliceKind` в отдельной колонке, а не префиксом в имени: класс и человек —
 * РАЗНЫЕ сущности с одинаково выглядящими id, и склейка их в одну колонку
 * молча сложила бы очередь класса «vip» с работой исполнителя «vip».
 *
 * Единицы намеренно те же, что в ядре: `busyByResource` считает ДЕЛА этого узла
 * в руках человека (не человеко-время), поэтому его сумма по людям сходится с
 * `busy + blocked`, а не с `busy`.
 *
 * `null` — если разрезов в ряду нет вовсе (сеть без классов и без пула).
 */
export function seriesSlicesCsv(results: RunResult[]): string | null {
  const rows: Array<Array<string | number>> = [];
  results.forEach((r, rep) => {
    /**
     * Имена классов берутся ОТТУДА ЖЕ, откуда их берёт панель разрезов
     * (`series-analysis.ts` → `st.byClass[i].id`), и по ТОЙ ЖЕ станции: индекс
     * в ряду — это порядок приоритета, и подставить сюда собственную нумерацию
     * значило бы получить таблицу, в которой класс называется не так, как на
     * экране. Нет метаданных — остаётся индекс, а не выдуманное имя.
     */
    const classIdsOf = new Map<string, Array<string | number>>();
    for (const st of r.stations) {
      if (st.byClass !== undefined) classIdsOf.set(st.id, st.byClass.map((c) => c.id));
    }
    const resourceIds = r.resources?.map((x) => x.id);
    for (const p of r.series ?? []) {
      const classIds = classIdsOf.get(p.node);
      const cls: Array<[string, number[] | undefined]> = [
        ['qLen', p.qLenByClass],
        ['busy', p.busyByClass],
        ['arrivals', p.arrivalsByClass],
        ['departures', p.departuresByClass],
      ];
      for (const [metric, arr] of cls) {
        if (arr === undefined) continue;
        arr.forEach((v, i) => {
          rows.push([rep, p.t, p.dt, p.node, 'class', classIds?.[i] ?? i, metric, v]);
        });
      }
      p.busyByResource?.forEach((v, i) => {
        rows.push([rep, p.t, p.dt, p.node, 'resource', resourceIds?.[i] ?? i, 'busy', v]);
      });
    }
  });
  if (rows.length === 0) return null;
  return csvRows(
    ['replication', 't', 'dt', 'node', 'sliceKind', 'slice', 'metric', 'value'],
    rows,
  );
}

/** Сырые lead time — готовая выборка для собственных гистограмм и квантилей. */
export function leadTimesCsv(results: RunResult[]): string {
  const rows: Array<Array<string | number>> = [];
  results.forEach((r, rep) => r.leadTimes.forEach((lt, i) => rows.push([rep, i, lt])));
  return csvRows(['replication', 'index', 'leadTime'], rows);
}

/** Сколько сущностей ряд насчитал по узлу — для сверки с агрегатами. */
export function seriesDeparturesByNode(results: RunResult[]): Record<string, number> {
  const out: Record<string, number> = Object.create(null) as Record<string, number>;
  for (const r of results) {
    for (const p of r.series ?? []) out[p.node] = (out[p.node] ?? 0) + p.departures;
  }
  return out;
}

/**
 * Что выгружать: имя файла → ЛЕНИВОЕ содержимое.
 *
 * Ленивое, потому что панель пересобирает список на КАЖДЫЙ рендер, а нужен ровно
 * один файл — тот, по которому кликнули.
 *
 * 🔴 РЕВЬЮ: ЛЕНЬ БЫЛА ОБЪЯВЛЕНА, НО НЕ СДЕЛАНА. Прежний код звал `classesCsv`,
 * `leadDistCsv`, `leadHistCsv`, `sloCsv` и `stationWaitsCsv` СРАЗУ — пять
 * полных проходов по данным до единого клика, — а в замыкание клал уже готовую
 * строку. На R=5 × 8 станций × резервуар 1000 это ~40 000 строк CSV на каждый
 * рендер. Причина была в том, что «есть ли файл» решалось по `!== null`, то
 * есть требовало посчитать содержимое. Теперь наличие определяется ДЕШЁВЫМ
 * признаком в данных (`some(...)`), а строка собирается внутри `content()`.
 */
/**
 * Предел строк, за которым файл СОБИРАТЬ НЕЛЬЗЯ (ревью, BLOCKER-1).
 *
 * Замер на этой машине (`seriesSlicesCsv`, бакет 70, R=10 с пересчётом на R=50):
 *
 * | сеть | строк при R=50 | размер | сборка |
 * |---|---|---|---|
 * | 3 станции × 2 класса | 120 000 | 4.7 МБ | 38 мс |
 * | 8 × 5 | 800 000 | 31.2 МБ | 265 мс |
 * | 20 × 8 | 3 200 000 | 125.7 МБ | 721 мс |
 *
 * Выдавать 126 МБ некуда: файл не скачивается, а кладётся в текстовое поле и в
 * буфер обмена — вкладка встаёт, а `catch` вокруг клипборда напишет «буфер
 * недоступен», то есть человек получит ЛОЖНУЮ причину. Плюс прецедент Ф22, где
 * 0.88 МБ в `run.json` уже признали неприемлемыми.
 *
 * Порог — не круглое число, а точка, где своя же цена перестаёт быть терпимой:
 * 800 000 строк (31 МБ, четверть секунды на сборку и столько же на вставку в
 * поле) ещё выдаются, следующая ступень замера — уже 3.2 млн и 126 МБ.
 */
export const EXPORT_ROWS_HARD_LIMIT = 800_000;

/**
 * Предел строк листа Excel — ВНЕШНИЙ якорь, не наша оценка (документированный
 * предел формата, ради которого в CSV кладётся BOM).
 *
 * 🔴 РЕВЬЮ-3: на экране он БОЛЬШЕ НЕ ИСПОЛЬЗУЕТСЯ и использоваться не может —
 * он ВЫШЕ нашего порога выдачи (800 000), то есть файл, который не открылся бы
 * в Excel, у нас и не выдаётся вовсе. Ветка предупреждения была недостижима по
 * построению. Константа оставлена как ориентир для будущих порогов и как
 * напоминание, почему порог выдачи выбран ниже.
 */
export const EXCEL_ROW_LIMIT = 1_048_576;

/**
 * Ф52 п.4: ГЕЙТ `run.json` СТОЯЛ В ЧУЖИХ ЕДИНИЦАХ И БЫЛ НЕДОСТИЖИМ.
 *
 * У JSON строк нет, и его «строками» считались элементы данных (точки ряда плюс
 * станции). Замер: 1010 таких элементов = 592 605 байт, то есть **587 Б на
 * элемент** (три сцены дали 583.7 / 586.7 / 586.9 — разброс меньше процента).
 * При пороге 800 000 «строк» отказ наступил бы на ~450 МБ, тогда как гейт
 * ставился ради 31 МБ. Заодно число на кнопке было прямой ложью: «1010 строк»
 * при 21 957 физических строках в файле.
 *
 * Цену НЕ ВЫДУМЫВАЕМ заново — берём ту же, что уже принята, и переводим в
 * единицы, в которых этот файл стоит. Свой замер по гейтуемым CSV: на пределе
 * 800 000 строк `lead-times.csv` весит 19.7 МБ, `series.csv` — 24.1 МБ,
 * `station-waits.csv` — 26.6 МБ. Отсюда 25 МБ — то же самое «терпимо», сказанное
 * в байтах, а не новый порог из головы.
 */
export const EXPORT_BYTES_HARD_LIMIT = 25 * 1024 * 1024;

/**
 * 🔴 ЗДЕСЬ БЫЛА КОНСТАНТА `JSON_BYTES_PER_ELEMENT = 600` — и она ЗАНИЖАЛА.
 *
 * Замер её брался на трёх похожих сценах (583.7 / 586.7 / 586.9 Б на элемент,
 * «разброс меньше процента») — и это был не признак надёжности, а признак того,
 * что семейство сцен слишком узкое. Независимое ревью перемерило шире:
 *
 * | сцена                                        | Б/элемент |
 * |----------------------------------------------|----------:|
 * | дефолт Конструктора                          |     583.8 |
 * | пресеты Конструктора                         |   484–565 |
 * | `stationReservoir: 50` (сцена прежнего замка)|     309.9 |
 * | **`stationReservoir: 1000` — живой стор**    | **877.4** |
 * | **сеть с тремя классами заявок**             |  **1043.9** |
 * | без телеметрии, полный резервуар             |  1 208 962 |
 *
 * Репро: сеть 4 станции × 4 класса, 107 реплик — кнопка печатала «~24.7 МБ» при
 * пороге 25 МБ, файл весил **41.6 МБ**, отказа не было. Гейт пропускал ровно то,
 * ради чего стоит. Причина структурная: `series.length + stations.length` не
 * видит ни `waitSample.values` (до 1000 чисел на станцию), ни `leadDist`, ни
 * разрезов по классам внутри каждой точки ряда.
 *
 * ЛЕЧЕНИЕ — НЕ НОВАЯ КОНСТАНТА, А ОБРАЗЕЦ ИЗ ЭТОГО ЖЕ ПРОГОНА. Цена точки ряда
 * берётся сериализацией первых `SERIES_SAMPLE` точек, всё остальное тело
 * репликации (станции с выборками, распределения, ресурсы, правила) — целиком:
 * оно мало и структурно разнообразно. Оценка так следует за структурой сама и
 * не требует, чтобы кто-то помнил про новое поле.
 */
const SERIES_SAMPLE = 64;

/**
 * 🔴 ВТОРАЯ ИТЕРАЦИЯ ТОЙ ЖЕ ОШИБКИ — найдена независимым ревью.
 *
 * Образец брался ПЕРВЫМИ 64 точками. Но точки ряда идут «бакет × узел», и при
 * N станциях первые 64 точки покрывают `ceil(64/N)` бакетов: при 31 станции это
 * ТРИ бакета из ста, то есть 3 % окна. Всё, что меняется во времени (профиль
 * λ(t) — штатная механика Ф25, прогрев с нуля, растущая очередь), в образец не
 * попадает; узлы после 64-го не попадают тоже.
 *
 * Репро ревью (31 станция, профиль λ(t), warmup 0, horizon 20 000, R=37 —
 * прогон РАЗРЕШЁН бюджетом событий): кнопка «~23.8 МБ», отказа нет, факт
 * 25.6 МБ при пределе 25. Отдельно: 200 станций, у узлов после 64-го
 * кириллические имена ~100 символов → оценка/факт 0.685, факт 33.8 МБ.
 *
 * И мои «14 структурно разных сцен» варьировали только параметры ПРОГОНА на
 * ОДНОЙ сети — та же ошибка узкого семейства, этажом выше.
 *
 * Лечение: образец РАВНОМЕРНЫЙ по всему ряду, включая последнюю точку (конец
 * окна дороже начала — числа времени длиннее), а размер растёт с числом
 * станций: иначе узлы в него просто не помещаются.
 */
function sampleIndices(total: number, want: number): number[] {
  const k = Math.min(total, Math.max(2, want));
  if (k >= total) return Array.from({ length: total }, (_, i) => i);
  return Array.from({ length: k }, (_, i) => Math.round((i * (total - 1)) / (k - 1)));
}

/**
 * Небольшой запас СВЕРХ точного учёта — на разницу «первые точки ряда против
 * остальных» (числа в конце окна длиннее: 7412.5 против 12.5). Из своего замера
 * по 10 сценам: после учёта отступов худшее отношение оценка/факт было 0.997,
 * лучшее 1.019; запас 5 % уводит худший случай в 1.047 — оценка НЕ ЗАНИЖАЕТ
 * ни на одной сцене и не завышает вдвое.
 */
export const JSON_ESTIMATE_MARGIN = 1.05;

const utf8Len = (s: string): number => new TextEncoder().encode(s).length;
const lineCount = (s: string): number => s.split('\n').length;

/**
 * Вес фрагмента внутри готового файла: сам фрагмент плюс отступы, которых у него
 * нет при отдельной сериализации. `JSON.stringify(x, null, 2)` кладёт фрагмент
 * на нулевую глубину, а в файле он лежит глубже — каждая его строка несёт
 * `2 × depth` лишних пробелов. Это считается ТОЧНО, а не запасом: подгонка
 * коэффициента и была тем, из-за чего прежняя оценка занижала.
 */
function nestedBytes(fragment: string, depth: number): number {
  return utf8Len(fragment) + lineCount(fragment) * 2 * depth;
}

/** Оценка веса `run.json` БЕЗ сборки самого JSON — по образцу из прогона. */
export function estimateJsonBytes(
  net: NetworkCfg,
  results: RunResult[],
  meta: RunExportMeta,
): number {
  if (results.length === 0) return 0;
  // шапка: сеть и параметры прогона целиком — они всегда малы
  let total = utf8Len(JSON.stringify({
    kind: 'ops-architect/run-export', version: 1,
    // хэши считаются НАСТОЯЩИЕ: пустые строки занижали заголовок на их длину
    engine: { version: ENGINE_VERSION, netHash: hashNetwork(net), runHash: hashRun(net, meta) },
    run: meta, net, leadTimesIncluded: false,
  }, null, 2));
  for (const r of results) {
    /* Сырые lead time в JSON не дублируются, но КЛЮЧ в файле остаётся
       (`"leadTimes": []`), и выбросить его из оценки значит занизить: замер на
       сцене «одна станция, без всего» давал ровно 0.999 — оценка ниже факта. */
    const { series, ...rest } = { ...r, leadTimes: [] };
    // тело репликации — элемент массива `replicationsData`: на два уровня глубже
    total += nestedBytes(JSON.stringify(rest, null, 2), 2);
    const pts = series?.length ?? 0;
    if (pts > 0) {
      // размер образца растёт с числом станций: точки идут «бакет × узел», и на
      // широкой сети маленький образец не увидит ни поздних бакетов, ни дальних узлов
      const picked = sampleIndices(pts, SERIES_SAMPLE + 4 * r.stations.length)
        .map((i) => series![i]!);
      // точки ряда лежат ещё на уровень глубже — внутри `series` этого элемента
      const sample = nestedBytes(JSON.stringify(picked, null, 2), 3);
      total += (sample / picked.length) * pts;
    }
  }
  return Math.ceil(total * JSON_ESTIMATE_MARGIN);
}

/**
 * Тяжелее предела? ОДНА функция и для файла, и для кнопки.
 *
 * 🔴 Ревью Ф52: сравнение было написано дважды — в `runExportFiles` и в
 * `ExportButtons`. Мутация `>` → `>=` пережила набор, и на самой границе экран
 * и файл начинали противоречить: кнопка печатала «25.0 МБ» без ⛔, а содержимое
 * отдавало отказ. Пока условие живёт в двух местах, они и будут расходиться.
 */
export function tooHeavyForExport(bytes: number): boolean {
  return bytes > EXPORT_BYTES_HARD_LIMIT;
}

/** Текст отказа для файла, который меряется весом, а не строками. */
export function tooHeavyRefusal(name: string, bytes: number): string {
  const mb = (bytes / 1048576).toFixed(1);
  const limitMb = (EXPORT_BYTES_HARD_LIMIT / 1048576).toFixed(0);
  return `⛔ ${name} не собран: ~${mb} МБ.\n`
    + `Предел выгрузки — ${limitMb} МБ: файл не скачивается, а кладётся в поле и в `
    + `буфер обмена, и на таком объёме вкладка встаёт.\n`
    + `Что сделать: уменьшить число репликаций, увеличить бакет телеметрии `
    + `(меньше точек ряда) или взять подмножество станций и прогнать отдельно.`;
}

/**
 * Дешёвая оценка числа строк файлов ряда — БЕЗ сборки самих строк.
 *
 * Структура разрезов постоянна на весь прогон, поэтому вес точки берётся с
 * первого бакета (по одной точке на узел) и умножается на число бакетов:
 * O(станции) вместо O(всех точек), и уж тем более вместо конкатенации.
 */
export function estimateSeriesRows(results: RunResult[]): { series: number; slices: number } {
  let series = 0;
  let slices = 0;
  for (const r of results) {
    const pts = r.series ?? [];
    if (pts.length === 0) continue;
    const nodes = Math.max(1, r.stations.length);
    const buckets = pts.length / nodes;
    let perBucketSeries = 0;
    let perBucketSlices = 0;
    for (const p of pts.slice(0, nodes)) {
      perBucketSeries += 5 + (p.servers !== undefined ? 1 : 0);
      perBucketSlices += 4 * (p.qLenByClass?.length ?? 0) + (p.busyByResource?.length ?? 0);
    }
    series += perBucketSeries * buckets;
    slices += perBucketSlices * buckets;
  }
  return { series: Math.round(series), slices: Math.round(slices) };
}

/** Текст отказа вместо гигантского файла: причина + что сделать. */
export function tooBigRefusal(name: string, rows: number): string {
  const mln = (rows / 1e6).toFixed(2);
  return `⛔ ${name} не собран: ~${rows.toLocaleString('ru-RU')} строк (${mln} млн).\n`
    + `Предел выгрузки — ${EXPORT_ROWS_HARD_LIMIT.toLocaleString('ru-RU')} строк: файл не скачивается, `
    + `а кладётся в поле и в буфер обмена, и на таком объёме вкладка встаёт.\n`
    + `Что сделать: уменьшить число репликаций, увеличить бакет телеметрии `
    + `(меньше точек ряда) или взять подмножество станций и прогнать отдельно.`;
}


/**
 * Файл под гейтом: число строк известно ДО сборки, за пределом — отказ.
 *
 * 🔴 РЕВЬЮ-2 (HIGH): ПРЕДЕЛ СТОЯЛ НА САМОМ ЛЁГКОМ ФАЙЛЕ. Гейт был только у
 * `series*.csv` (0.77 МБ на замере), а рядом без числа, предупреждения и отказа
 * отдавались `lead-times.csv` — **959 662 строки / 24.5 МБ**, то есть ВЫШЕ
 * собственного порога, — и `run.json` 2.8 МБ. Клик по ним кладёт всё это в
 * текстовое поле и буфер: ровно тот сценарий, от которого гейт и делался.
 */
function gated(
  name: string,
  rows: number,
  build: () => string,
): { name: string; content: () => string; rows: number } {
  return {
    name,
    rows,
    content: () => (rows > EXPORT_ROWS_HARD_LIMIT ? tooBigRefusal(name, rows) : build()),
  };
}

export function runExportFiles(
  net: NetworkCfg,
  results: RunResult[],
  meta: RunExportMeta,
): Array<{ name: string; content: () => string; rows?: number; bytes?: number }> {
  // строки считаются по длинам массивов — это дёшево и точно, в отличие от
  // сборки самих строк ради того, чтобы узнать, стоит ли их собирать
  const leadRows = results.reduce((a, r) => a + r.leadTimes.length, 0);
  const waitRows = results.reduce(
    (a, r) => a + r.stations.reduce(
      (b, st) => b + (st.waitSample === undefined ? 0 : Math.max(1, st.waitSample.values.length)), 0,
    ), 0,
  );
  // у JSON строк нет — он меряется ВЕСОМ (см. EXPORT_BYTES_HARD_LIMIT): прежний
  // счёт в «строках» давал отказ только на ~450 МБ и печатал на кнопке число,
  // которого в файле нет
  const jsonBytes = estimateJsonBytes(net, results, meta);
  const files: Array<{ name: string; content: () => string; rows?: number; bytes?: number }> = [
    {
      name: 'run.json',
      bytes: jsonBytes,
      content: () => (tooHeavyForExport(jsonBytes)
        ? tooHeavyRefusal('run.json', jsonBytes)
        : runExportToJson(net, results, meta)),
    },
    { name: 'meta.csv', content: () => metaCsv(net, meta) },
    { name: 'stations.csv', content: () => stationsCsv(net, results) },
    gated('lead-times.csv', leadRows, () => leadTimesCsv(results)),
  ];
  // Ф50-Б6: разрез по классам отдельным файлом и только когда классы есть
  if (results.some((r) => r.stations.some((st) => (st.byClass?.length ?? 0) > 0))) {
    files.push({ name: 'classes.csv', content: () => classesCsv(results) ?? '' });
  }
  // Ф53: дороги — своим файлом и только когда они в сети есть
  if (results.some((r) => (r.transits?.length ?? 0) > 0)) {
    files.push({ name: 'transits.csv', content: () => transitsCsv(results) ?? '' });
  }
  /**
   * Ф51-Б1: форма распределения — четырьмя таблицами, а не колонками в
   * `stations.csv`. Единица наблюдения у каждой своя (репликация × величина,
   * корзина, порог, отдельное ожидание), и смешать их в одном файле значит
   * заставить человека разбирать его руками.
   *
   * Пул считается ОДИН РАЗ на всю выгрузку и только если за ним пришли: он
   * пересобирает объединённую выборку (десятки тысяч чисел), и делать это трижды
   * — для трёх таблиц — значило бы поменять одну лишнюю работу на другую.
   * Настройка берётся из ШАПКИ: пул обязан быть посчитан ровно тем `cfg`, что
   * записан в `meta.csv`, иначе таблица снова разошлась бы с заголовком.
   */
  let poolCache: LeadDistribution | undefined;
  const pool = (): LeadDistribution | undefined => {
    if (meta.distribution === undefined) return undefined;
    poolCache ??= pooledLeadDist(results, meta.distribution);
    return poolCache;
  };
  const hasDist = results.some((r) => r.leadDist !== undefined);
  if (hasDist) {
    files.push(
      { name: 'lead-dist.csv', content: () => leadDistCsv(results, pool()) ?? '' },
      { name: 'lead-hist.csv', content: () => leadHistCsv(results, pool()) ?? '' },
    );
  }
  if (results.some((r) => (r.leadDist?.slo.length ?? 0) > 0)) {
    files.push({ name: 'slo.csv', content: () => sloCsv(results, pool()) ?? '' });
  }
  if (results.some((r) => r.stations.some((st) => st.waitSample !== undefined))) {
    files.push(gated('station-waits.csv', waitRows, () => stationWaitsCsv(results) ?? ''));
  }
  const hasSeries = results.some((r) => (r.series?.length ?? 0) > 0);
  const est = hasSeries ? estimateSeriesRows(results) : { series: 0, slices: 0 };
  if (hasSeries) {
    /* 🔴 Ревью Ф52: условие стояло ЗДЕСЬ отдельно от `gated()`, и мутация
       «выключить гейт» пережила весь набор — тот же дефект «условие живёт
       дважды», который для гейта ВЕСА уже свели в одну функцию. */
    files.push(gated('series.csv', est.series, () => seriesCsv(results)));
  }
  /**
   * Ф51-Б5: разрезы ряда — своим файлом и только когда они в ряду есть.
   *
   * ⚠ Признак смотрит ПЕРВЫЙ БАКЕТ, а не первую точку и не весь ряд.
   *
   * Первой точки НЕ хватает: `busyByResource` бывает только у ПУЛЕВЫХ станций, и
   * в сети, где первая станция со своими приборами, проверка первой точки
   * объявила бы «разрезов нет» при полном ряде разрезов.
   *
   * 🔴 Весь ряд — ДОРОГО, и дорого ровно в частом случае (ревью, замер): проход
   * обрывается на находке, поэтому у сетей С разрезами он O(1), а у обычных —
   * полный. На 20 станциях × R=50 это 100 000 точек и **0.498 мс против 0.004 мс
   * (×115) НА КАЖДЫЙ РЕНДЕР**, а рендеров за один прогон замерено 53 (стор пишет
   * сообщение на каждой репликации). То есть плата бралась там, где файла нет.
   *
   * Первый бакет содержит ровно по одной точке на узел, поэтому `stations.length`
   * первых точек покрывают ВСЕ узлы, включая пулевой не первым: признак стал
   * O(станции) и остался точным.
   */
  if (results.some((r) => (r.series ?? []).slice(0, Math.max(1, r.stations.length)).some(
    (p) => p.qLenByClass !== undefined || p.busyByResource !== undefined,
  ))) {
    files.push({
      name: 'series-slices.csv',
      rows: est.slices,
      content: () => (est.slices > EXPORT_ROWS_HARD_LIMIT
        ? tooBigRefusal('series-slices.csv', est.slices)
        : seriesSlicesCsv(results) ?? ''),
    });
  }
  return files;
}

export type { SeriesPoint };
