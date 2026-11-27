/**
 * Ф40 — записи лога → параметры модели с интервалами и диагнозом.
 *
 * Разделение обязанностей: `import-log.ts` знает про CSV и ничего про физику,
 * `@ops/analytic/inference` знает про статистику и ничего про логи, а этот
 * модуль сводит одно с другим и решает, ЧТО ИМЕННО мы вправе утверждать
 * о системе пользователя.
 *
 * Главный запрет модуля: не выдавать время в системе за время обслуживания.
 * Из `created_at → closed_at` известно W, а τ — нет. Подмена стёрла бы очередь
 * (то есть ровно тот предмет, ради которого всё считается) и занизила загрузку.
 */
import {
  estimateArrivalRate, estimateServiceTime, estimateCvCi, interarrivals,
  checkStationarity, checkBurstiness, checkCensoring, checkThinData, checkAutocorrelation,
  type Estimate, type RateEstimate, type Diagnosis,
} from '@ops/analytic';
import { mulberry32 } from '@ops/core';
import type { LogRecord } from './import-log.js';
import type { ParamMark } from './param-marks.js';
import { markJournalNumbers } from './origin.js';
import {
  SANDBOX_SINK,
  type SandboxNet, type SandboxStation, type SandboxProvenance, type StationProvenance,
} from './sandbox.js';

export interface NodeEstimate {
  node: string;
  /** сколько заявок прошло через узел */
  count: number;
  lambda: RateEstimate;
  /** τ — только когда лог даёт момент взятия в работу или длительность */
  serviceMean?: Estimate;
  serviceCv?: Estimate;
  /** W = end − arrival: известно чаще, чем τ, но это ДРУГАЯ величина */
  leadMean?: Estimate;
  /** cv межприбытийных интервалов: 1 у пуассоновского входа */
  arrivalCv?: Estimate;
  /**
   * Наблюдённая одновременность: максимум заявок, обслуживавшихся в один момент.
   * Это оценка числа приборов СНИЗУ — реальных могло быть больше, просто спрос
   * не дошёл до их загрузки. Выдавать её за точное c нельзя.
   */
  observedConcurrency?: number;
  censored: number;
  diagnoses: Diagnosis[];
}

export interface LogEstimate {
  window: { from: number; to: number };
  nodes: NodeEstimate[];
  /** диагнозы уровня всей выборки */
  diagnoses: Diagnosis[];
  totalRecords: number;
}

/**
 * Максимум одновременно обслуживаемых заявок — заметающая прямая по событиям
 * начала и конца. Цензурированные (начатые и не завершённые) считаются занятыми
 * до конца окна: выкинуть их значило бы занизить одновременность именно в пик.
 */
export function observedConcurrency(records: readonly LogRecord[], windowEnd: number): number {
  const events: Array<{ t: number; delta: number }> = [];
  for (const r of records) {
    if (r.start === undefined) continue;
    const end = r.end ?? windowEnd;
    if (end < r.start) continue;
    events.push({ t: r.start, delta: 1 });
    events.push({ t: end, delta: -1 });
  }
  if (events.length === 0) return 0;
  // при равных временах сначала освобождение, потом занятие: иначе мгновенная
  // передача «конец одной = начало другой» насчитает лишний прибор
  events.sort((a, b) => (a.t - b.t) || (a.delta - b.delta));
  let cur = 0;
  let max = 0;
  for (const e of events) {
    cur += e.delta;
    if (cur > max) max = cur;
  }
  return max;
}

export interface EstimateOptions {
  /** окно наблюдения; по умолчанию — от первого до последнего события в логе */
  window?: { from: number; to: number };
  /** seed бутстрапа: оценки обязаны быть воспроизводимыми */
  seed?: number;
  bootstrapResamples?: number;
}

export function estimateFromLog(records: readonly LogRecord[], opts: EstimateOptions = {}): LogEstimate {
  const seed = opts.seed ?? 20260728;
  const resamples = opts.bootstrapResamples ?? 800;

  // границы окна — циклом: spread в Math.min/max падает RangeError на логах
  // от ~120k записей, а настоящие выгрузки именно такие (см. import-log.ts)
  let lo = Infinity;
  let hi = -Infinity;
  for (const r of records) {
    if (r.arrival < lo) lo = r.arrival;
    if (r.arrival > hi) hi = r.arrival;
    if (r.end !== undefined) {
      if (r.end < lo) lo = r.end;
      if (r.end > hi) hi = r.end;
    }
  }
  const window = opts.window ?? (records.length > 0 ? { from: lo, to: hi } : { from: 0, to: 0 });

  const byNode = new Map<string, LogRecord[]>();
  for (const r of records) {
    const list = byNode.get(r.node);
    if (list) list.push(r);
    else byNode.set(r.node, [r]);
  }

  const nodes: NodeEstimate[] = [];
  let salt = 0;
  for (const [node, recs] of byNode) {
    salt++;
    const arrivals = recs.map((r) => r.arrival);
    const services = recs.map((r) => r.service).filter((s): s is number => s !== undefined);
    const leads = recs.map((r) => r.lead).filter((s): s is number => s !== undefined);
    const censored = recs.filter((r) => r.censored).length;
    const diagnoses: Diagnosis[] = [];

    const lambda = estimateArrivalRate(arrivals, window);
    const thinLambda = checkThinData(lambda, `λ узла «${node}»`);
    if (thinLambda) diagnoses.push(thinLambda);

    const gaps = interarrivals(arrivals);
    const arrivalCv = gaps.length >= 2
      ? estimateCvCi(gaps, mulberry32(seed + salt * 101), { resamples })
      : undefined;

    const bursty = checkBurstiness(arrivals, mulberry32(seed + salt * 211));
    if (bursty) diagnoses.push(bursty);

    const nonstat = checkStationarity(arrivals, window);
    if (nonstat) diagnoses.push(nonstat);

    const cens = checkCensoring(services.length, censored);
    if (cens) diagnoses.push(cens);

    const serviceMean = services.length >= 2 ? estimateServiceTime(services) : undefined;
    if (serviceMean) {
      const thin = checkThinData(serviceMean, `τ узла «${node}»`);
      if (thin) diagnoses.push(thin);
      /**
       * Аудит v5 вскрыл дыру блока A: интервалы строятся ВНУТРИ выборки (t-CI,
       * бутстрап), а эти формулы предполагают независимые наблюдения. В логах
       * реальных систем времена обслуживания связаны разогревом, батчами и
       * загрузкой — и тогда объявленный «95%-интервал» накрывает истину заметно
       * реже (замер: 68% при r₁=0.6). Молчать об этом нельзя.
       */
      const auto = checkAutocorrelation(services, `τ узла «${node}»`);
      if (auto) diagnoses.push(auto);
    }
    const serviceCv = services.length >= 2
      ? estimateCvCi(services, mulberry32(seed + salt * 307), { resamples })
      : undefined;
    const leadMean = leads.length >= 2 ? estimateServiceTime(leads) : undefined;

    nodes.push({
      node,
      count: recs.length,
      lambda,
      ...(serviceMean ? { serviceMean } : {}),
      ...(serviceCv ? { serviceCv } : {}),
      ...(leadMean ? { leadMean } : {}),
      ...(arrivalCv ? { arrivalCv } : {}),
      ...(recs.some((r) => r.start !== undefined)
        ? { observedConcurrency: observedConcurrency(recs, window.to) }
        : {}),
      censored,
      diagnoses,
    });
  }

  nodes.sort((a, b) => b.count - a.count);
  return { window, nodes, diagnoses: [], totalRecords: records.length };
}

/* ─────────────────── из оценок — в сеть, которую можно прогнать ─────────────────── */

export class InsufficientDataError extends Error {}

export interface NetFromLogResult {
  net: SandboxNet;
  /** что здесь ДОПУЩЕНО, а не измерено: показывать рядом с сетью, не в подвале */
  assumptions: string[];
}

/**
 * Сеть из оценок. Топология НЕ выводится из логов (docs/plans/phase40-import.md §7):
 * порядок узлов — цепочка в порядке убывания потока, и это прямо объявлено
 * допущением. Автоматический вывод графа по последовательности событий —
 * отдельная тема с высоким риском тихой чепухи.
 */
/**
 * Округление до 4 значащих цифр. Оценка с интервалом ±20% не имеет пятнадцати
 * значащих цифр — их печать создаёт ложное впечатление точности, а численный
 * шум вида 2.7e-15 показывается на узле как «cv≈0.0000000000000027».
 */
function sig4(x: number): number {
  if (!Number.isFinite(x) || x === 0) return 0;
  const mag = Math.pow(10, 3 - Math.floor(Math.log10(Math.abs(x))));
  return Math.round(x * mag) / mag;
}

/**
 * cv у детерминированного обслуживания равен нулю, но выборочное SD от одинаковых
 * чисел даёт не 0, а ~5e-16 — остаток вычитания близких float. Округление до
 * значащих цифр порядок не меняет, поэтому шум давим порогом: cv меньше 1e-6
 * физически неотличим от нуля (это разброс в одну миллионную от среднего).
 */
const CV_NOISE_FLOOR = 1e-6;

function cleanCv(x: number): number {
  if (!Number.isFinite(x)) return 1;
  return Math.abs(x) < CV_NOISE_FLOOR ? 0 : sig4(x);
}

export function netFromEstimates(est: LogEstimate): NetFromLogResult {
  const usable = est.nodes.filter((n) => n.serviceMean !== undefined && n.serviceMean.value > 0);
  if (usable.length === 0) {
    throw new InsufficientDataError(
      'Время обслуживания из этого лога не выводится. Есть только момент поступления ' +
      '(и, возможно, завершения) — а это время В СИСТЕМЕ, в нём сидит ожидание в очереди. ' +
      'Нужна колонка «взято в работу» либо готовая длительность обработки.',
    );
  }

  const assumptions: string[] = [];
  /*
   * Ф4 (R7): id = первые 24 символа имени; имена с общим началом раньше
   * склеивались в ОДИН id (сеть невалидна). Теперь — `…_2`, `…_3` по порядку
   * ПОЛНЫХ имён (не по объёму: объём меняется от лога к логу, и id менялись бы
   * местами вместе со значениями). Каждое переименование — в допущениях.
   */
  const idOf = new Map<string, string>();
  const byPrefix = new Map<string, string[]>();
  for (const n of usable) {
    const p = n.node.slice(0, 24);
    byPrefix.set(p, [...(byPrefix.get(p) ?? []), n.node]);
  }
  const taken = new Set(byPrefix.keys());
  for (const [p, names] of byPrefix) {
    const sorted = [...new Set(names)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    sorted.forEach((name, k) => {
      if (k === 0) { idOf.set(name, p); return; }
      let m = k + 1;
      let id = `${p.slice(0, 24 - `_${m}`.length)}_${m}`;
      while (taken.has(id)) { m++; id = `${p.slice(0, 24 - `_${m}`.length)}_${m}`; }
      taken.add(id);
      idOf.set(name, id);
      assumptions.push(`«${name}» и «${sorted[0]}» совпадают в первых 24 символах — у «${name}» id «${id}».`);
    });
  }
  const stations: SandboxStation[] = usable.map((n, i) => {
    const servers = Math.max(1, n.observedConcurrency ?? 1);
    if (n.observedConcurrency === undefined) {
      assumptions.push(`«${n.node}»: число приборов принято за 1 — в логе нет момента взятия в работу.`);
    } else {
      assumptions.push(
        `«${n.node}»: приборов ${servers} — это НАБЛЮДЁННЫЙ максимум одновременных обработок, ` +
        `то есть оценка снизу. Реальных могло быть больше, если спрос их не загрузил.`,
      );
    }
    return {
      id: idOf.get(n.node)!,
      serviceMean: sig4(n.serviceMean!.value),
      serviceCv: cleanCv(n.serviceCv?.value ?? 1),
      servers,
      out: [{ to: i + 1 < usable.length ? idOf.get(usable[i + 1]!.node)! : SANDBOX_SINK, prob: 1 }],
    };
  });

  if (usable.length > 1) {
    assumptions.push(
      `Порядок узлов (${usable.map((n) => n.node).join(' → ')}) — ДОПУЩЕНИЕ по объёму потока, ` +
      `а не вывод из данных. Маршруты задайте сами.`,
    );
  }
  const head = usable[0]!;
  if (head.serviceCv === undefined) {
    assumptions.push('cv обслуживания принят за 1 (экспоненциальное) — в логе не хватило данных на оценку.');
  }
  if (head.arrivalCv === undefined) {
    assumptions.push('cv входящего потока принят за 1 (пуассоновский) — данных на оценку не хватило.');
  }

  /**
   * Ф41: интервалы едут дальше вместе с точками.
   *
   * До этого `sig4(...)` был концом пути: сеть уносила значение и теряла и ширину
   * интервала, и n, на котором он построен. Артефакт решения, посчитанный по такой
   * сети, повторял бы ровно тот дефект, ради которого писался блок A — «оценка без
   * интервала это выдумка с видом факта», только этажом выше и уже в долларах.
   */
  const provenance: SandboxProvenance = {
    kind: 'log-import',
    records: est.totalRecords,
    window: est.window,
    stations: usable.map((n, i) => {
      const p: StationProvenance = { id: stations[i]!.id, logNode: n.node, records: n.count };
      if (n.serviceMean) p.serviceMean = n.serviceMean;
      if (n.serviceCv) p.serviceCv = n.serviceCv;
      if (n.arrivalCv) p.arrivalCv = n.arrivalCv;
      p.lambda = n.lambda;
      if (n.observedConcurrency !== undefined) p.observedConcurrency = n.observedConcurrency;
      return p;
    }),
    assumptions,
    diagnoses: [...est.diagnoses, ...usable.flatMap((n) => n.diagnoses)],
  };

  // честность 07.11: заглушки (люди 1, разброс 1) помечены «не задано» прямо у числа, а не только в тексте допущений
  const params: Record<string, ParamMark> = {};
  usable.forEach((n, i) => {
    const id = stations[i]!.id;
    if (n.observedConcurrency === undefined) params[`${id}.servers`] = { tag: 'gap', source: 'журнал: нет момента взятия в работу' };
    if (n.serviceCv === undefined) params[`${id}.serviceCv`] = { tag: 'gap', source: 'журнал: разброс не из чего оценить' };
  });
  if (head.arrivalCv === undefined) params['source.cv'] = { tag: 'gap', source: 'журнал: разброс прихода не из чего оценить' };

  return {
    // Б1 шаг 2: числа, которые журнал оценил, помечены «замер · журнал» (заглушки «не задано» — уже выше)
    net: markJournalNumbers({
      source: { lambda: sig4(head.lambda.value), cv: cleanCv(head.arrivalCv?.value ?? 1), route: stations[0]!.id },
      stations,
      provenance,
      ...(Object.keys(params).length > 0 ? { params } : {}),
    }),
    assumptions,
  };
}
