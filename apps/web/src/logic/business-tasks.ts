/**
 * Tasks on business-shaped data (the synthetic sales-team case).
 *
 * Why a separate set. A count across the repository showed that of 41 tutorial
 * tasks 24 used an abstract legend ("station S1", "node A→B→C"), 12 another
 * industry (coffee shop, clinic, bank reconciliation), 5 were logistics-
 * flavoured, and NONE stood on measured business numbers. The transit
 * primitive was not used in a single task.
 *
 * The rule of this set: EVERY number is labelled — `замер` (measured: taken
 * from data in this repository, and a test verifies it by recomputing from the
 * primary source) or `условное` (assumed: the repository has no such
 * measurement; the number sets an order of magnitude and is called assumed
 * right in the legend). Mixing them silently is forbidden: an invented number
 * presented as "business data" is worse than no task.
 *
 * The reference answer is NEVER written by the author: transit scenes are
 * computed by the engine (`replicate`) and `mgInfinity`, the load scene — by
 * the traffic equations over the case network.
 */
import { replicate, acrossReps, type RunResult } from '@ops/core';
import { mgInfinity, checkAnalytic, checkSim, type ToleranceResult } from '@ops/analytic';
import { toNetworkCfg, SANDBOX_SINK, type SandboxNet } from './sandbox.js';
import type { M3Task } from './m3.js';

/* ─────────────────────────── common scaffolding ─────────────────────────── */

/** Origin of a number. There is no third option — "I roughly remember" is `условное`. */
export type FigureKind = 'замер' | 'условное';

export interface BusinessFigure {
  label: string;
  value: number;
  unit: string;
  kind: FigureKind;
  /** where from: the measurement file, or the reason the number is assumed */
  source: string;
}

export interface BusinessQuestion {
  id: string;
  prompt: string;
  unit: string;
}

/** Reference value of a question + the tolerance rule (a fixed tolerance is forbidden). */
export interface TruthValue {
  value: number;
  rule: 'analytic' | 'sim';
  /** SD across replications — only for `sim`; 0 for `analytic` */
  sd: number;
}

export type BusinessTruth = Record<string, TruthValue>;

export interface BusinessTaskBase {
  id: string;
  title: string;
  narrative: string;
  figures: BusinessFigure[];
  /**
   * Boundaries of the case: what these numbers must NOT be used to compare.
   * An empty list is forbidden — a task without stated boundaries invites
   * exactly the conclusions the data cannot support.
   */
  boundaries: string[];
  questions: BusinessQuestion[];
  /** what the scene teaches — printed in the debrief AFTER the answer */
  lesson: string;
  /** reference answer: computed by the engine/analytics, not by the task author */
  computeTruth: () => BusinessTruth;
}

export interface TransitTask extends BusinessTaskBase {
  kind: 'transit';
  /** run scenes; key — scene name, value — a builder network */
  scenes: Record<string, SandboxNet>;
}

export interface LoadTask extends BusinessTaskBase {
  kind: 'load';
  flow: FlowNode[];
  arrivalsPerWeek: number;
  shifts: ShiftRow[];
  targetRho: number;
}

export type BusinessTask = TransitTask | LoadTask;

export interface BusinessVerdict extends ToleranceResult {
  question: string;
  prompt: string;
  unit: string;
}

/**
 * Checks the learner's answer against the reference. The reference comes from
 * the task's `computeTruth` — i.e. from the engine or the traffic equations,
 * not from a literal next to the text.
 */
export function checkBusiness(task: BusinessTask, answers: Record<string, number>): BusinessVerdict[] {
  const truth = task.computeTruth();
  return task.questions.map((q) => {
    const t = truth[q.id];
    if (t === undefined) throw new Error(`business-tasks: у вопроса ${q.id} нет эталона`);
    const a = answers[q.id];
    /* A skipped answer yields NaN, and NaN passes NO tolerance: |NaN − x| ≤ band is
     false under IEEE rules. There is deliberately no separate `isFinite` guard —
     it would be a line that nothing can break, and such a line cannot be tested
     either: a mutation removing it would survive silently. */
    const given = typeof a === 'number' ? a : NaN;
    const res = t.rule === 'sim'
      ? checkSim(given, t.value, t.sd)
      : checkAnalytic(given, t.value);
    return { ...res, question: q.id, prompt: q.prompt, unit: q.unit };
  });
}

/* ─────────────────────── traffic equations (for LoadTask) ─────────────────── */

/** Flow node: how many HOURS of work one unit consumes and where it goes next. */
export interface FlowNode {
  id: string;
  label: string;
  /** hours of work per unit */
  tauHours: number;
  /** the work is done by PEOPLE from the shared pool (false = machine/robot) */
  pool: boolean;
  out: Array<{ to: string; prob: number }>;
}

/** A person's shift: hours per day and days per week. */
export interface ShiftRow {
  id: string;
  label: string;
  hoursPerDay: number;
  daysPerWeek: number;
}

/**
 * Visit counts per incoming unit: v = e + v·P.
 *
 * Solved by iteration rather than by "the right node order": the order is easy
 * to get wrong, and then part of the flow is silently lost while the sum still
 * looks plausible. Non-convergence is an exception, not a quiet return of an
 * approximation.
 */
export function visitRatios(flow: FlowNode[], entry: string): Record<string, number> {
  const ids = new Set(flow.map((n) => n.id));
  if (!ids.has(entry)) throw new Error(`visitRatios: входного узла ${entry} нет в потоке`);
  for (const n of flow) {
    for (const e of n.out) {
      if (e.to !== SANDBOX_SINK && !ids.has(e.to)) throw new Error(`visitRatios: ребро ${n.id}→${e.to} в несуществующий узел`);
    }
  }
  let v: Record<string, number> = { [entry]: 1 };
  for (let pass = 0; pass < flow.length * 2 + 2; pass++) {
    const next: Record<string, number> = { [entry]: 1 };
    for (const n of flow) {
      const inflow = v[n.id] ?? 0;
      for (const e of n.out) {
        if (e.to === SANDBOX_SINK) continue;
        next[e.to] = (next[e.to] ?? 0) + inflow * e.prob;
      }
    }
    let delta = 0;
    for (const id of ids) delta = Math.max(delta, Math.abs((next[id] ?? 0) - (v[id] ?? 0)));
    v = next;
    if (delta < 1e-12) return v;
  }
  throw new Error('visitRatios: поток не сошёлся — в сети петля без затухания?');
}

/** Demand for HUMAN LABOUR, hours per week. Robot nodes (pool=false) are not counted. */
export function humanDemandHours(flow: FlowNode[], entry: string, arrivalsPerWeek: number): number {
  const v = visitRatios(flow, entry);
  return flow.reduce((a, n) => (n.pool ? a + (v[n.id] ?? 0) * arrivalsPerWeek * n.tauHours : a), 0);
}

/** Machine (robot) time — computed separately so it cannot be attributed to people. */
export function machineHours(flow: FlowNode[], entry: string, arrivalsPerWeek: number): number {
  const v = visitRatios(flow, entry);
  return flow.reduce((a, n) => (n.pool ? a : a + (v[n.id] ?? 0) * arrivalsPerWeek * n.tauHours), 0);
}

/** Shift capacity, hours per week. */
export function shiftCapacityHours(shifts: ShiftRow[]): number {
  return shifts.reduce((a, s) => a + s.hoursPerDay * s.daysPerWeek, 0);
}

/* ───────── SALES-TEAM CASE (synthetic data, source in docs/cases/sales-team) ───────── */

/**
 * First-line flow. Shares and τ come from `docs/cases/sales-team/net-live.json`
 * (a synthetic case with the shape of a real CRM export). The LOST/OPEN nodes
 * are outcome counters: they carry no work and are not part of demand; their
 * τ = 0.02 h in the case is a technical placeholder, not labour.
 */
export const SALES_FLOW: FlowNode[] = [
  { id: 'INBOX', label: 'первая линия (приём обращения)', tauHours: 0.0932, pool: true, out: [
    { to: 'BOT', prob: 0.429 }, { to: 'CONSULT', prob: 0.351 }, { to: 'SALES1', prob: 0.22 }] },
  { id: 'BOT', label: 'ответ робота', tauHours: 0.01, pool: false, out: [{ to: SANDBOX_SINK, prob: 1 }] },
  { id: 'CONSULT', label: 'консультация в чате', tauHours: 0.07, pool: true, out: [{ to: SANDBOX_SINK, prob: 1 }] },
  { id: 'SALES1', label: 'первый содержательный контакт', tauHours: 0.2591, pool: true, out: [
    { to: 'PUSH1', prob: 0.540051 }, { to: 'PROD', prob: 0.249575 }, { to: SANDBOX_SINK, prob: 0.210374 }] },
  { id: 'PUSH1', label: 'дожим 1', tauHours: 0.0339, pool: true, out: [
    { to: 'PUSH2', prob: 0.524162 }, { to: 'PROD', prob: 0.234513 }, { to: SANDBOX_SINK, prob: 0.241325 }] },
  { id: 'PUSH2', label: 'дожим 2', tauHours: 0.0368, pool: true, out: [
    { to: 'PROD', prob: 0.161778 }, { to: SANDBOX_SINK, prob: 0.838222 }] },
  { id: 'PROD', label: 'приёмка отправления', tauHours: 0.33, pool: true, out: [{ to: SANDBOX_SINK, prob: 1 }] },
];

/** From the case: `case-figures.json` → `perWeek.talksCreated`. */
export const SALES_TALKS_PER_WEEK = 1500;

/**
 * Shifts from the case: `net-live.json` → `resources[].staffing`. A 9-hour
 * shift for everyone except admin-6 (6 hours).
 */
export const SALES_SHIFTS: ShiftRow[] = [
  { id: 'admin-1', label: 'admin-1', hoursPerDay: 9, daysPerWeek: 7 },
  { id: 'admin-2', label: 'admin-2', hoursPerDay: 9, daysPerWeek: 7 },
  { id: 'admin-3', label: 'admin-3', hoursPerDay: 9, daysPerWeek: 6 },
  { id: 'admin-4', label: 'admin-4', hoursPerDay: 9, daysPerWeek: 5 },
  { id: 'admin-5', label: 'admin-5', hoursPerDay: 9, daysPerWeek: 5 },
  { id: 'admin-6', label: 'admin-6', hoursPerDay: 6, daysPerWeek: 5 },
];

/** Case boundaries — repeated in EVERY task built on this case. */
const SALES_BOUNDARIES = [
  'RU и EU — разные бизнесы: сравнивать ветки по скорости и по конверсии НЕЛЬЗЯ.',
  'Календарь сделки моделью не покрыт: считается РАБОТА людей, не срок сделки. Lead time модели с «от взятия до закрытия» не сравнивать.',
  'Личная загрузка людей через CRM непроверяема: часть учёток — общие входы офисов и робот.',
];

/* ─────────────────────────── TASK 1 — the delivery leg ───────────────────── */

const TRANSIT_RUN = { seed: 20_260_811, R: 8, warmup: 200, horizon: 2_000 };

/**
 * From the case: `docs/cases/sales-team/case-figures.json` → `deliveryLeg`
 * (200 routes, mean 7.45 days). It is a mean over MIXED routes; the case has no
 * split by route group, so the scene has one road, not a map of roads.
 */
export const LEG_MEAN_DAYS = 7.45;

/** Shipment λ is ASSUMED: the case has no shipment flow, only an order of magnitude. */
export const LEG_LAMBDA_PER_DAY = 30;

const legScene = (withRoad: boolean): SandboxNet => ({
  source: { lambda: LEG_LAMBDA_PER_DAY, cv: 1, route: 'PRIEM' },
  stations: [{
    id: 'PRIEM', label: 'приёмка на складе', serviceMean: 0.02, serviceCv: 1, servers: 2,
    out: [{ to: withRoad ? 'ROAD' : SANDBOX_SINK, prob: 1 }],
  }],
  ...(withRoad
    ? { transits: [{ id: 'ROAD', label: 'плечо доставки', meanTime: LEG_MEAN_DAYS, cv: 0.9, out: [{ to: SANDBOX_SINK, prob: 1 }] }] }
    : {}),
});

const LEG_TASK: TransitTask = {
  kind: 'transit',
  id: 'b1-leg-road-or-station',
  title: 'Плечо доставки: дорога или станция?',
  narrative:
    'Единица времени сцены — СУТКИ.\n' +
    'Склад принимает отправления (приёмка ~30 мин, два места), дальше — плечо доставки.\n' +
    'Средний срок плеча 7.45 суток — ЗАМЕР кейса отдела продаж: 200 маршрутов перевозчика (docs/cases/sales-team).\n' +
    'Поток 30 отправлений в сутки — УСЛОВНОЕ число, порядок величины: потока отправлений в кейсе нет.\n' +
    '\n' +
    'В дороге нет очереди: машина не ждёт освобождения дороги. Поэтому плечо — узел-ЗАДЕРЖКА,\n' +
    'а не станция с приборами. Ответь тремя числами и увидишь, чем эти две модели различаются.',
  figures: [
    { label: 'среднее плечо доставки', value: LEG_MEAN_DAYS, unit: 'суток', kind: 'замер', source: 'docs/cases/sales-team/case-figures.json — плечо, 200 маршрутов' },
    { label: 'поток отправлений', value: LEG_LAMBDA_PER_DAY, unit: 'шт/сут', kind: 'условное', source: 'потока отправлений в кейсе нет; взят порядок величины' },
    { label: 'время приёмки на складе', value: 0.02, unit: 'суток (~29 мин)', kind: 'условное', source: 'замера приёмки в репозитории нет' },
    { label: 'разброс срока плеча (cv)', value: 0.9, unit: '—', kind: 'условное', source: 'в репозитории есть только средняя; разброс не замерен' },
  ],
  boundaries: [
    'Средняя 7.45 суток посчитана по СМЕШАННЫМ маршрутам. Строить по ней обещание клиенту нельзя: нужен разрез по группе маршрутов и p90, а не средняя.',
    'Числа потока и приёмки условные — вывод сцены СТРУКТУРНЫЙ («дорога не создаёт очереди»), а не «у нас в пути ровно столько-то».',
  ],
  questions: [
    { id: 'inTransit', prompt: 'Сколько отправлений В СРЕДНЕМ находится в пути?', unit: 'шт' },
    { id: 'serversToFake', prompt: 'Сколько приборов понадобилось бы СТАНЦИИ с тем же временем, чтобы она не была узким местом (ρ<1)?', unit: 'приборов' },
    { id: 'rhoRatio', prompt: 'Во сколько раз изменится загрузка приёмки, если добавить плечо ДОРОГОЙ?', unit: 'раз' },
  ],
  lesson:
    'Среднее число в пути = λ·E[S] (Литтл при бесконечных приборах) и оно же — число приборов, которое '
    + 'потребовалось бы станции. Это не совпадение: дорога и есть станция с бесконечным числом приборов. '
    + 'Подделать плечо станцией можно, только дав ей не меньше λ·E[S] приборов — а станция без очереди и есть дорога. '
    + 'И главное: дорога НЕ трогает загрузку станций — отношение ρ равно 1 точно, а не «примерно».',
  scenes: { withRoad: legScene(true), noRoad: legScene(false) },
  computeTruth: once(() => {
    const withRoad = replicate(toNetworkCfg(legScene(true)), TRANSIT_RUN);
    const noRoad = replicate(toNetworkCfg(legScene(false)), TRANSIT_RUN);
    const inT = acrossReps(withRoad, (r) => transitOf(r, 'ROAD').inTransitMean);
    // the transit's λ is MEASURED from the run, not copied from the source config
    const lamRoad = acrossReps(withRoad, (r) => transitOf(r, 'ROAD').entered / (TRANSIT_RUN.horizon - TRANSIT_RUN.warmup));
    const rhoA = acrossReps(noRoad, (r) => stationOf(r, 'PRIEM').rho);
    const rhoB = acrossReps(withRoad, (r) => stationOf(r, 'PRIEM').rho);
    return {
      inTransit: { value: inT.mean, rule: 'sim', sd: inT.sd },
      serversToFake: { value: Math.ceil(mgInfinity(lamRoad.mean, LEG_MEAN_DAYS).L), rule: 'analytic', sd: 0 },
      rhoRatio: { value: rhoB.mean / rhoA.mean, rule: 'analytic', sd: 0 },
    };
  }),
};

/* ────────────────── TASK 2 — lead-time spread: what it changes ───────────────── */

/**
 * ⚠ The receiving station is not decoration: the builder rejects a network
 * WITHOUT stations ("at least one station is required"), and a task scene that
 * cannot be opened in the builder is useless to the learner. It does not
 * affect the lesson — the receiving time (0.02 days) is the same in both runs
 * and cancels out in the ratios.
 */
const roadOnly = (cv: number): SandboxNet => ({
  source: { lambda: LEG_LAMBDA_PER_DAY, cv: 1, route: 'PRIEM' },
  stations: [{
    id: 'PRIEM', label: 'приёмка на складе', serviceMean: 0.02, serviceCv: 1, servers: 2,
    out: [{ to: 'ROAD', prob: 1 }],
  }],
  transits: [{ id: 'ROAD', label: 'плечо доставки', meanTime: LEG_MEAN_DAYS, cv, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
});

const SPREAD_TASK: TransitTask = {
  kind: 'transit',
  id: 'b2-leg-spread',
  title: 'Разброс срока доставки: что он меняет, а что нет',
  narrative:
    'То же плечо 7.45 суток (ЗАМЕР кейса), тот же поток 30/сут (УСЛОВНОЕ).\n' +
    'Разница только в РАЗБРОСЕ срока: ровная дорога (cv=0.3) против рваной (cv=1.8).\n' +
    'Разброс — тоже условное число: в репозитории есть средняя, распределения нет.\n' +
    '\n' +
    'Два вопроса про одну и ту же пару прогонов. Ответы расходятся — и в этом весь смысл.',
  figures: [
    { label: 'среднее плечо', value: LEG_MEAN_DAYS, unit: 'суток', kind: 'замер', source: 'docs/cases/sales-team/case-figures.json — плечо, 200 маршрутов' },
    { label: 'поток отправлений', value: LEG_LAMBDA_PER_DAY, unit: 'шт/сут', kind: 'условное', source: 'потока отправлений в кейсе нет' },
    { label: 'cv ровной дороги', value: 0.3, unit: '—', kind: 'условное', source: 'распределения срока в репозитории нет' },
    { label: 'cv рваной дороги', value: 1.8, unit: '—', kind: 'условное', source: 'распределения срока в репозитории нет' },
  ],
  boundaries: [
    'Сцена сравнивает ДВЕ ФОРМЫ одного плеча, а не два реальных направления. Переносить вывод на «RU против EU» нельзя.',
  ],
  questions: [
    { id: 'inTransitRatio', prompt: 'Во сколько раз изменится СРЕДНЕЕ число отправлений в пути при переходе с ровной дороги на рваную?', unit: 'раз' },
    { id: 'p95Ratio', prompt: 'Во сколько раз изменится p95 срока доставки на том же переходе?', unit: 'раз' },
  ],
  lesson:
    'Средний парк в пути от формы срока не зависит вовсе (свойство M/G/∞) — а обещание клиенту зависит, '
    + 'и сильно. Отсюда правило блока про вариацию: обещание строится на p90/p95, а «в среднем 7.45 дня» '
    + 'никому ничего не обещает.',
  scenes: { low: roadOnly(0.3), high: roadOnly(1.8) },
  computeTruth: once(() => {
    const lo = replicate(toNetworkCfg(roadOnly(0.3)), TRANSIT_RUN);
    const hi = replicate(toNetworkCfg(roadOnly(1.8)), TRANSIT_RUN);
    const iLo = acrossReps(lo, (r) => transitOf(r, 'ROAD').inTransitMean);
    const iHi = acrossReps(hi, (r) => transitOf(r, 'ROAD').inTransitMean);
    const pLo = acrossReps(lo, (r) => r.leadP95);
    const pHi = acrossReps(hi, (r) => r.leadP95);
    // SD of a ratio — by error propagation for independent runs
    const ratioSd = (a: { mean: number; sd: number }, b: { mean: number; sd: number }): number =>
      (a.mean / b.mean) * Math.sqrt((a.sd / a.mean) ** 2 + (b.sd / b.mean) ** 2);
    return {
      inTransitRatio: { value: iHi.mean / iLo.mean, rule: 'sim', sd: ratioSd(iHi, iLo) },
      p95Ratio: { value: pHi.mean / pLo.mean, rule: 'sim', sd: ratioSd(pHi, pLo) },
    };
  }),
};

/* ─────────────── TASK 3 — the pile-up is at unloading, not on the road ───────────── */

const UNLOAD_SCENE: SandboxNet = {
  source: { lambda: LEG_LAMBDA_PER_DAY, cv: 1, route: 'ROAD' },
  stations: [{
    id: 'VYDACHA', label: 'выдача на складе назначения', serviceMean: 0.03, serviceCv: 1, servers: 1,
    inputCap: 3, out: [{ to: SANDBOX_SINK, prob: 1 }],
  }],
  transits: [{ id: 'ROAD', label: 'плечо доставки', meanTime: LEG_MEAN_DAYS, cv: 0.9, out: [{ to: 'VYDACHA', prob: 1 }] }],
};

const UNLOAD_TASK: TransitTask = {
  kind: 'transit',
  id: 'b3-unload-not-road',
  title: 'Посылки стоят не в пути, а на разгрузке',
  narrative:
    'Плечо 7.45 суток (ЗАМЕР), поток 30/сут (УСЛОВНОЕ), на складе назначения одна выдача\n' +
    'с местом всего на 3 доехавших (УСЛОВНОЕ: ёмкости склада в репозитории нет).\n' +
    '\n' +
    'На дашборде видно «висит много отправлений». Вопрос: где именно они висят —\n' +
    'в пути, на разгрузке или в очереди к выдаче? Это ТРИ РАЗНЫЕ величины, и лечатся они по-разному.',
  figures: [
    { label: 'среднее плечо', value: LEG_MEAN_DAYS, unit: 'суток', kind: 'замер', source: 'docs/cases/sales-team/case-figures.json — плечо, 200 маршрутов' },
    { label: 'поток отправлений', value: LEG_LAMBDA_PER_DAY, unit: 'шт/сут', kind: 'условное', source: 'потока отправлений в кейсе нет' },
    { label: 'время выдачи', value: 0.03, unit: 'суток (~43 мин)', kind: 'условное', source: 'замера выдачи в репозитории нет' },
    { label: 'мест на приёме', value: 3, unit: 'шт', kind: 'условное', source: 'ёмкости склада в репозитории нет' },
  ],
  boundaries: [
    'Числа склада условные: сцена показывает, что три величины РАЗНЫЕ, а не «у нас на разгрузке стоит ровно N».',
  ],
  questions: [
    { id: 'inTransit', prompt: 'Сколько отправлений в среднем В ПУТИ?', unit: 'шт' },
    { id: 'blocked', prompt: 'Сколько в среднем ДОЕХАЛИ, но не приняты (стоят на разгрузке)?', unit: 'шт' },
    { id: 'queue', prompt: 'Сколько в среднем в ОЧЕРЕДИ к выдаче (Lq)?', unit: 'шт' },
  ],
  lesson:
    'В пути — сотни, на разгрузке — единицы, в очереди — единицы. Дорога большая, но она не «узкое место»: '
    + 'её парк не лечится ни людьми, ни буфером, он равен λ·E[S] по определению. Лечится узкое место — выдача. '
    + 'Пока плечо моделировали станцией, всё это сливалось в одну очередь и диагноз выходил ровно наоборот.',
  scenes: { main: UNLOAD_SCENE },
  computeTruth: once(() => {
    const rs = replicate(toNetworkCfg(UNLOAD_SCENE), TRANSIT_RUN);
    const inT = acrossReps(rs, (r) => transitOf(r, 'ROAD').inTransitMean);
    const bl = acrossReps(rs, (r) => transitOf(r, 'ROAD').blockedMean);
    const lq = acrossReps(rs, (r) => stationOf(r, 'VYDACHA').Lq);
    return {
      inTransit: { value: inT.mean, rule: 'sim', sd: inT.sd },
      blocked: { value: bl.mean, rule: 'sim', sd: bl.sd },
      queue: { value: lq.mean, rule: 'sim', sd: lq.sd },
    };
  }),
};

/* ───────────── TASK 4 — sales-team case: labour demand vs shifts ──────────── */

const SALES_TARGET_RHO = 0.85;

const LOAD_TASK: LoadTask = {
  kind: 'load',
  id: 'b4-sales-demand-vs-shifts',
  title: 'Кейс отдела продаж: спрос на труд против мощности смен',
  narrative:
    'ВСЕ числа этой задачи — ЗАМЕР по данным синтетического кейса отдела продаж (docs/cases/sales-team).\n' +
    'За неделю пришло 1500 обращений. Маршрутизация кейса: 42.9 % закрывает робот,\n' +
    '35.1 % уходят в консультацию (τ 4.2 мин — p75 активной работы в чате),\n' +
    '22.0 % становятся карточкой (τ 15.5 мин), дальше дожимы (τ ~2 мин) и приёмка (τ 19.8 мин).\n' +
    'В сменах шесть человек: пятеро по 9 часов, admin-6 — 6 часов, дни по графику.\n' +
    '\n' +
    'Посчитай спрос на ТРУД ЛЮДЕЙ и мощность смен. Робота в спрос на труд не включай:\n' +
    'он работает своими приборами и людей из пула не занимает.',
  figures: [
    { label: 'обращений в неделю', value: SALES_TALKS_PER_WEEK, unit: 'шт', kind: 'замер', source: 'case-figures.json → perWeek.talksCreated' },
    { label: 'доля обращений, закрытых роботом', value: 0.429, unit: 'доля', kind: 'замер', source: 'net-live.json → INBOX→BOT (робот: 660 из 1200 исходящих, case-figures.json)' },
    { label: 'τ консультации', value: 0.07, unit: 'ч (4.2 мин)', kind: 'замер', source: 'case-figures.json → tauFromChats.p75WorkMin' },
    { label: 'τ первого содержательного контакта', value: 0.2591, unit: 'ч', kind: 'замер', source: 'net-live.json → SALES1.serviceMean' },
    { label: 'смен в неделю', value: shiftCapacityHours(SALES_SHIFTS), unit: 'ч', kind: 'замер', source: 'net-live.json → resources[].staffing (график смен)' },
  ],
  boundaries: SALES_BOUNDARIES,
  questions: [
    { id: 'demandHours', prompt: 'Спрос на труд ЛЮДЕЙ, часов в неделю?', unit: 'ч/нед' },
    { id: 'capacityHours', prompt: 'Мощность смен, часов в неделю?', unit: 'ч/нед' },
    { id: 'rho', prompt: 'ρ = спрос / мощность?', unit: '—' },
    { id: 'addHours', prompt: 'Сколько человеко-часов в неделю надо ДОБАВИТЬ, чтобы ρ опустилась до 0.85?', unit: 'ч/нед' },
  ],
  lesson:
    'ρ > 1 — это не «люди медленно работают», а «людей физически не хватает на поток». '
    + 'Клиент ждёт не потому, что работа долгая, а потому что до него не дошли. '
    + 'Лечится покрытием смен, а не ускорением работы.',
  flow: SALES_FLOW,
  arrivalsPerWeek: SALES_TALKS_PER_WEEK,
  shifts: SALES_SHIFTS,
  targetRho: SALES_TARGET_RHO,
  computeTruth: once(() => {
    const demand = humanDemandHours(SALES_FLOW, 'INBOX', SALES_TALKS_PER_WEEK);
    const capacity = shiftCapacityHours(SALES_SHIFTS);
    return {
      demandHours: { value: demand, rule: 'analytic', sd: 0 },
      capacityHours: { value: capacity, rule: 'analytic', sd: 0 },
      rho: { value: demand / capacity, rule: 'analytic', sd: 0 },
      addHours: { value: demand / SALES_TARGET_RHO - capacity, rule: 'analytic', sd: 0 },
    };
  }),
};

export const BUSINESS_TASKS: BusinessTask[] = [LEG_TASK, SPREAD_TASK, UNLOAD_TASK, LOAD_TASK];

/* ──────────────────── TASK 5 — M3 on the first-line log ─────────────────── */

/**
 * The scene uses the sales-team case figures converted to MINUTES (the model
 * time unit): intake τ 5.592 min (0.0932 h), consultation 4.2 min, card 15.546
 * min; shares from `net-live.json`. The robot branch goes straight to the sink:
 * the robot is NOT a node of the human flow, and whoever adds it pays the
 * parsimony penalty — that is the red herring of the task.
 *
 * The SLO is taken from the scene's own run, not made up: with the true
 * configuration p95 = 50.1 min, with a second server on the first contact
 * 32.1 min. The 45-minute threshold lies between them, so "change nothing"
 * does NOT solve the task.
 */
export const SALES_M3_LAMBDA_PER_MIN = SALES_TALKS_PER_WEEK / (7 * 24 * 60);

const SALES_FRONT_NET = toNetworkCfg({
  source: { lambda: SALES_M3_LAMBDA_PER_MIN, cv: 1, route: 'INBOX' },
  stations: [
    { id: 'INBOX', serviceMean: 5.592, serviceCv: 1, servers: 3, out: [
      { to: SANDBOX_SINK, prob: 0.429 }, { to: 'CONSULT', prob: 0.351 }, { to: 'SALES1', prob: 0.22 }] },
    { id: 'CONSULT', serviceMean: 4.2, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] },
    { id: 'SALES1', serviceMean: 15.546, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] },
  ],
});

export const SALES_M3_SLO_MIN = 45;

export const BUSINESS_M3_TASKS: M3Task[] = [
  {
    id: 'm3-sales-front',
    title: 'M3: первая линия отдела продаж (синтетический кейс)',
    narrative:
      'Единица времени — МИНУТА. Все числа сцены — из синтетического кейса отдела продаж (docs/cases/sales-team).\n' +
      'Обращение попадает на первую линию. Часть закрывает робот сам, часть уходит в консультацию,\n' +
      'часть становится карточкой и получает первый содержательный контакт.\n' +
      '«Робот отвечает почти на половину обращений — значит на людях нагрузки почти нет», говорят в отчёте.\n' +
      'Построй модель по логу и поставь приборы так, чтобы p95 держался в SLO.',
    lambda: SALES_M3_LAMBDA_PER_MIN,
    demandCv: 1,
    slo: SALES_M3_SLO_MIN,
    trueNet: SALES_FRONT_NET,
    redHerring:
      '«Робот» — НЕ узел потока людей: его ветка уходит сразу в сток, работы человека там нет. '
      + 'Отдельная станция под робота — лишний узел (парсимония). И вывод «людям нечего делать» ложен: '
      + 'узкое место не приём, а первый содержательный контакт (15.5 мин против 5.6).',
  },
];

/* ───────────────────────────── misc ────────────────────────────── */

/**
 * The reference is computed ONCE per task. Seeds are fixed, so the result is
 * deterministic, and without a cache the screen would recompute dozens of
 * replications on every number entered. The cache holds THE result, not
 * "roughly the same": if the run changes (another scene, another seed), the
 * task object changes too.
 */
function once<T>(f: () => T): () => T {
  let value: T;
  let done = false;
  return () => {
    if (!done) { value = f(); done = true; }
    return value;
  };
}

function transitOf(r: RunResult, id: string): NonNullable<RunResult['transits']>[number] {
  const t = r.transits?.find((x) => x.id === id);
  if (!t) throw new Error(`business-tasks: в прогоне нет дороги ${id}`);
  return t;
}

function stationOf(r: RunResult, id: string): RunResult['stations'][number] {
  const s = r.stations.find((x) => x.id === id);
  if (!s) throw new Error(`business-tasks: в прогоне нет станции ${id}`);
  return s;
}
