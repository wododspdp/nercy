/**
 * Сквозной разбор OCEL 2.0: лог → карта, параметры, узкое место, аномалии, обратный прогон,
 * люди, петли. Экзамен 30.09, раунд правок 1 (обоснование — docs/exam/runs.md).
 *
 * Правила модуля:
 *  • ничего не знает о конкретном логе: ни имён типов, ни активностей, ни порогов под эталон;
 *    всё выводится из самого лога по общим правилам, записанным у каждой функции;
 *  • где у инструмента уже есть механизм — берётся он (`routesOf`, `fitDistribution`,
 *    `peopleMatrixFromLog`, `serviceCandidates`, `logMetrics` + `loopCandidates`);
 *  • случайность — только через seed (mulberry32), один и тот же seed — один и тот же ответ.
 *
 * Время — часы. Метрики по определениям docs/exam/criteria.md §0.
 */
import type { CoreRule, RuleCategory } from './core-rules.js';
import { resolveRules } from './core-rules.js';
import { mulberry32 } from '@ops/core';
import type { Ocel, OcelEvent } from './ocel.js';
import { ms, routesOf, actorValue } from './ocel.js';
import { fitDistribution, type Fit } from './log-map.js';
import { peopleMatrixFromLog } from './layers/people.js';
import { logMetrics, loopCandidates, laggedLinks, LITTLE_METRICS, type LogSeries, type LaggedLink, type LoopCandidate } from './log-loops.js';

const H = 3600 * 1000;
const WEEK_H = 24 * 7;
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;

/* ───────────── базовые вычисления ───────────── */

/** Перцентиль с линейной интерполяцией (как numpy.percentile, method linear). */
export function percentile(xs: readonly number[], q: number): number {
  if (xs.length === 0) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  const pos = (s.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.min(lo + 1, s.length - 1);
  return s[lo]! + (s[hi]! - s[lo]!) * (pos - lo);
}

const mean = (xs: readonly number[]): number => (xs.length === 0 ? NaN : xs.reduce((a, b) => a + b, 0) / xs.length);
const stats = (xs: readonly number[]) => ({ mean: mean(xs), p50: percentile(xs, 0.5), p90: percentile(xs, 0.9) });

export interface Step { t: number; type: string; id: string }

/**
 * Жизнь каждого объекта: события по E2O (событие с объектом дважды — один раз), по времени,
 * равное время — по id события (criteria §0 «главный маршрут»).
 */
export function lifelines(m: Ocel, keep: (e: OcelEvent) => boolean = () => true): Map<string, Step[]> {
  const out = new Map<string, Step[]>();
  for (const e of m.events) {
    if (!keep(e)) continue;
    const t = ms(e.time);
    for (const oid of new Set(e.relationships.map((r) => r.objectId))) {
      const l = out.get(oid);
      const s = { t, type: e.type, id: e.id };
      if (l === undefined) out.set(oid, [s]); else l.push(s);
    }
  }
  for (const l of out.values()) l.sort((a, b) => a.t - b.t || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return out;
}

export interface LogIndex {
  m: Ocel;
  typeOf: Map<string, string>;
  life: Map<string, Step[]>;
  /** тип объекта → id объектов этого типа, у которых есть хотя бы одно событие */
  withEvents: Map<string, string[]>;
  t0: number;
  t1: number;
}

export function indexLog(m: Ocel): LogIndex {
  const typeOf = new Map(m.objects.map((o) => [o.id, o.type]));
  const life = lifelines(m);
  const withEvents = new Map<string, string[]>();
  for (const o of m.objects) if (life.has(o.id)) withEvents.set(o.type, [...(withEvents.get(o.type) ?? []), o.id]);
  let t0 = Infinity;
  let t1 = -Infinity;
  for (const e of m.events) { const t = ms(e.time); if (t < t0) t0 = t; if (t > t1) t1 = t; }
  return { m, typeOf, life, withEvents, t0, t1 };
}

/* ───────────── карта ───────────── */

/**
 * Главный тип — тип с самым широким жизненным циклом: больше всего РАЗНЫХ активностей;
 * при равенстве — больше событий, затем по имени. Общее правило: поток, который проходит
 * через большую часть процесса, а не справочник и не ресурс.
 */
export function mainObjectType(ix: LogIndex): string {
  const acts = activitiesPerType(ix);
  const evs = new Map<string, number>();
  for (const [type, ids] of ix.withEvents) evs.set(type, ids.reduce((a, id) => a + ix.life.get(id)!.length, 0));
  return [...acts.keys()].sort((a, b) => acts.get(b)!.length - acts.get(a)!.length || evs.get(b)! - evs.get(a)! || (a < b ? -1 : 1))[0]!;
}

/**
 * В4: кандидаты главного типа — подсказка человеку, не решение. Порядок — прежнее правило «самый широкий
 * жизненный цикл» (больше разных шагов, затем событий); доводы — числами из лога.
 */
export function mainTypeCandidates(ix: LogIndex, top = 5): Array<{ type: string; reasons: string[] }> {
  const acts = activitiesPerType(ix);
  const evs = new Map<string, number>();
  for (const [type, ids] of ix.withEvents) evs.set(type, ids.reduce((a, id) => a + ix.life.get(id)!.length, 0));
  return [...acts.keys()]
    .sort((a, b) => acts.get(b)!.length - acts.get(a)!.length || evs.get(b)! - evs.get(a)! || (a < b ? -1 : 1))
    .slice(0, top)
    .map((type) => ({
      type,
      reasons: [
        `${acts.get(type)!.length} разных шагов`,
        `${evs.get(type)} событий`,
        `${ix.withEvents.get(type)!.length} объектов с событиями`,
      ],
    }));
}

export function activitiesPerType(ix: LogIndex): Map<string, string[]> {
  const out = new Map<string, Set<string>>();
  for (const [type, ids] of ix.withEvents) {
    const s = new Set<string>();
    for (const id of ids) for (const st of ix.life.get(id)!) s.add(st.type);
    out.set(type, s);
  }
  return new Map([...out].map(([k, v]) => [k, [...v].sort()]));
}

/** Самый частый непустой вариант маршрута (механизм инструмента `routesOf`). */
export function mainRoute(ix: LogIndex, type: string): string[] {
  const { variants } = routesOf(ix.m, type);
  return variants.find((v) => v.route.length > 0)?.route ?? [];
}

/** Переходы «B сразу после A» у объектов типа. */
export function transitions(ix: LogIndex, type: string): Array<[string, string]> {
  const s = new Set<string>();
  for (const id of ix.withEvents.get(type) ?? []) {
    const l = ix.life.get(id)!;
    for (let i = 1; i < l.length; i++) s.add(JSON.stringify([l[i - 1]!.type, l[i]!.type]));
  }
  return [...s].sort().map((x) => JSON.parse(x) as [string, string]);
}

/**
 * Связи типов ИЗ ДАННЫХ: O2O (оба конца в файле) или общее событие. Неупорядоченные пары РАЗНЫХ
 * типов (раунд 2: «пара типов» — связь тип↔тип; связь объектов одного типа между собой — не она).
 */
export function objectTypeLinks(ix: LogIndex): Array<{ a: string; b: string; source: 'data' }> {
  const s = new Set<string>();
  const add = (x: string, y: string): void => { if (x !== y) s.add(JSON.stringify(x < y ? [x, y] : [y, x])); };
  for (const o of ix.m.objects) for (const r of o.relationships) { const t = ix.typeOf.get(r.objectId); if (t !== undefined) add(o.type, t); }
  for (const e of ix.m.events) {
    const ts = [...new Set(e.relationships.map((r) => ix.typeOf.get(r.objectId)).filter((t): t is string => t !== undefined))];
    for (let i = 0; i < ts.length; i++) for (let j = i + 1; j < ts.length; j++) add(ts[i]!, ts[j]!);
  }
  return [...s].sort().map((x) => { const [a, b] = JSON.parse(x) as [string, string]; return { a, b, source: 'data' as const }; });
}

/* ───────────── параметры ───────────── */

export interface DistOut { family: string; params: Record<string, unknown> }

/** Квантили p1…p99 — вычислимая CDF для любой выборки. */
export function quantiles99(xs: readonly number[]): Record<string, number> {
  const q: Record<string, number> = {};
  // раунд 6 (ревью, производительность): одна сортировка вместо 99 — та же формула, что `percentile`
  const s = [...xs].sort((a, b) => a - b);
  for (let p = 1; p <= 99; p++) {
    if (s.length === 0) { q[`p${p}`] = NaN; continue; }
    const pos = (s.length - 1) * (p / 100);
    const lo = Math.floor(pos);
    const hi = Math.min(lo + 1, s.length - 1);
    q[`p${p}`] = s[lo]! + (s[hi]! - s[lo]!) * (pos - lo);
  }
  return q;
}

/**
 * Распределение: автоподбор инструмента (`fitDistribution`: экспонента / логнормаль / константа,
 * выбор по KS). Если лучший кандидат отвергнут KS (α = 0.05) — «empirical». Квантили p1…p99
 * прикладываются всегда. Меньше 20 наблюдений — только квантили.
 */
export function distribution(xs: readonly number[]): DistOut {
  const q = quantiles99(xs);
  let best: Fit | undefined;
  try { best = fitDistribution(xs.filter((x) => x >= 0))[0]; } catch { best = undefined; }
  if (best === undefined || !best.fits) return { family: 'empirical', params: { quantiles_h: q } };
  if (best.kind === 'exponential') return { family: 'exponential', params: { mean_h: best.mean, quantiles_h: q } };
  if (best.kind === 'deterministic') return { family: 'deterministic', params: { value_h: best.mean, quantiles_h: q } };
  const sigma = Math.sqrt(Math.log(1 + best.cv * best.cv));
  return { family: 'lognormal', params: { mu: Math.log(best.mean) - sigma * sigma / 2, sigma, quantiles_h: q } };
}

/** Граница окна подбора: первое событие + доля × длина окна. */
export const cutoffOf = (ix: LogIndex, fraction: number): number => ix.t0 + fraction * (ix.t1 - ix.t0);

/** Лог только из событий строго до `t` (объекты — все): для выводов по окну подбора (§3а). */
export function beforeLog(m: Ocel, t: number): Ocel {
  return { ...m, events: m.events.filter((e) => ms(e.time) < t) };
}

/** Соседи объекта: общие события и O2O в обе стороны (битые ссылки уже сняты импортом). */
export function neighbours(ix: LogIndex): Map<string, Set<string>> {
  const nb = new Map<string, Set<string>>();
  const link = (x: string, y: string): void => {
    if (x === y) return;
    const a = nb.get(x) ?? new Set<string>(); a.add(y); nb.set(x, a);
    const b = nb.get(y) ?? new Set<string>(); b.add(x); nb.set(y, b);
  };
  for (const o of ix.m.objects) for (const r of o.relationships) if (ix.typeOf.has(r.objectId)) link(o.id, r.objectId);
  for (const e of ix.m.events) { const os = [...new Set(e.relationships.map((r) => r.objectId))]; for (let i = 0; i < os.length; i++) for (let j = i + 1; j < os.length; j++) link(os[i]!, os[j]!); }
  return nb;
}

/**
 * Входящий поток (раунд 2): для каждого объекта главного типа среди него самого и связанных с
 * ним объектов берётся тот, чьё первое событие раньше всех (равенство — сам объект главного
 * типа); тип-победитель по большинству — то, что «приходит первым» и запускает случай.
 * Типы-ресурсы не кандидаты: ресурс не «приходит», он был до случая (замок поймал: кладовщик,
 * живущий весь лог, всегда «раньше» нового заказа).
 */
export function entryType(ix: LogIndex, main: string, before = Infinity, nb = neighbours(ix), exclude?: ReadonlySet<string>): string {
  const first = (id: string): number => ix.life.get(id)?.[0]?.t ?? Infinity;
  // раунд 5: не «поступает» то, что живёт весь лог, — ни ресурс, ни справочник (товар, клиент):
  // тип с медианной продолжительностью жизни ≥ ½ окна не кандидат (главный тип — всегда кандидат)
  // В4 (ревью): с решениями аналитика исключается ТОЛЬКО подтверждённое (ресурсы и «не случай») — долгоживущий
  // тип без подтверждения не отбрасывается молча; без решений — эвристика (ресурсы + долгоживущие, запасной путь)
  const res = new Set([...(exclude ?? [...resourceTypes(ix, main), ...longLived(ix)])].filter((t) => t !== main));
  const votes = new Map<string, number>();
  // раунд 3: только объекты главного типа, пришедшие до границы окна подбора (§3а)
  for (const id of (ix.withEvents.get(main) ?? []).filter((x) => first(x) < before)) {
    let best = id;
    for (const x of nb.get(id) ?? []) if (!res.has(ix.typeOf.get(x)!) && first(x) < first(best)) best = x;
    const t = ix.typeOf.get(best)!;
    votes.set(t, (votes.get(t) ?? 0) + 1);
  }
  return [...votes].sort((a, b) => b[1] - a[1] || (a[0] === main ? -1 : b[0] === main ? 1 : a[0] < b[0] ? -1 : 1))[0]?.[0] ?? main;
}

/** Типы, чьи объекты живут долго: медианная продолжительность жизни ≥ ½ окна лога. */
export function longLived(ix: LogIndex): string[] {
  const out: string[] = [];
  for (const [type, ids] of ix.withEvents) {
    const span = percentile(ids.map((id) => { const l = ix.life.get(id)!; return l.at(-1)!.t - l[0]!.t; }), 0.5);
    if (span >= 0.5 * (ix.t1 - ix.t0)) out.push(type);
  }
  return out.sort();
}

/** Интервалы поступлений: разности соседних первых событий объектов типа (первое < `before`), ч. */
export function interarrivals(ix: LogIndex, type: string, before = Infinity): number[] {
  return interarrivalSpans(ix, type, before).map((s) => (s.b - s.a) / H);
}

/** Ожидание перед активностью: время с предыдущего события того же объекта (событие < `before`), ч. */
export function waitsBefore(ix: LogIndex, type: string, before = Infinity): Map<string, Array<{ id: string; h: number; a: number; b: number }>> {
  const out = new Map<string, Array<{ id: string; h: number; a: number; b: number }>>();
  for (const id of ix.withEvents.get(type) ?? []) {
    const l = ix.life.get(id)!;
    for (let i = 1; i < l.length; i++) {
      if (l[i]!.t >= before) break;
      out.set(l[i]!.type, [...(out.get(l[i]!.type) ?? []), { id, h: (l[i]!.t - l[i - 1]!.t) / H, a: l[i - 1]!.t, b: l[i]!.t }]);
    }
  }
  return out;
}

export interface Calendar { working_weekdays: string[]; working_hours: number[] }

/**
 * Раунд 5 (в): «рабочие часы с начала эпохи» по календарю — W(t). Рабочие часы между a и b —
 * W(b) − W(a): длина пересечения [a, b] с рабочими часами рабочих дней (UTC). Недельный шаблон из
 * 168 часов, начиная с часа 0 эпохи (1970-01-01 — четверг), и префиксные суммы.
 */
export function workingClock(cal: Calendar): (t: number) => number {
  const days = new Set(cal.working_weekdays);
  const hours = new Set(cal.working_hours);
  const pat = Array.from({ length: 168 }, (_, i) => (days.has(WEEKDAYS[(4 + Math.floor(i / 24)) % 7]!) && hours.has(i % 24) ? 1 : 0));
  const pre = [0];
  for (const x of pat) pre.push(pre.at(-1)! + x);
  const perWeek = pre[168]!;
  return (t: number): number => {
    const hAbs = t / H;
    const h = Math.floor(hAbs);
    const w = Math.floor(h / 168);
    const r = h - w * 168;
    return w * perWeek + pre[r]! + pat[r]! * (hAbs - h);
  };
}

/** Календарь неполный — есть нерабочие дни недели или часы. */
export const partialCalendar = (cal: Calendar): boolean => cal.working_weekdays.length < 7 || cal.working_hours.length < 24;

/**
 * Раунд 5 (в): распределение отрезков [a, b] с учётом календаря. Подбор в рабочих часах и в
 * календарных; `calendar_modulated`, если календарь неполный, в рабочем времени модель не
 * отвергается KS и лучше календарной (или календарная отвергнута). Квантили — всегда в календарных часах.
 */
export function distributionCal(spans: ReadonlyArray<{ a: number; b: number }>, cal: Calendar): DistOut {
  const raw = spans.map((s) => (s.b - s.a) / H);
  const plain = distribution(raw);
  if (!partialCalendar(cal)) return plain;
  const W = workingClock(cal);
  const wt = spans.map((s) => W(s.b) - W(s.a));
  let bw: Fit | undefined;
  let br: Fit | undefined;
  try { bw = fitDistribution(wt)[0]; } catch { bw = undefined; }
  try { br = fitDistribution(raw)[0]; } catch { br = undefined; }
  if (bw === undefined || !preferWorkingTime(bw, br)) return plain;
  const base = bw.kind === 'exponential' ? { mean_h: bw.mean }
    : bw.kind === 'deterministic' ? { value_h: bw.mean }
      : (() => { const sg = Math.sqrt(Math.log(1 + bw.cv * bw.cv)); return { mu: Math.log(bw.mean) - sg * sg / 2, sigma: sg }; })();
  return { family: 'calendar_modulated', params: { base_family: bw.kind, base_params: base, calendar_ref: '3_params.calendar', quantiles_h: quantiles99(raw) } };
}

/** Выбор рабочего времени: модель в рабочих часах не отвергнута KS и не хуже подходящей календарной. */
export function preferWorkingTime(working: Fit, calendarTime?: Fit): boolean {
  return working.fits && !(calendarTime !== undefined && calendarTime.fits && calendarTime.ks <= working.ks);
}

/** Отрезки поступлений: соседние первые события объектов типа (первое < `before`), мс. */
export function interarrivalSpans(ix: LogIndex, type: string, before = Infinity): Array<{ a: number; b: number }> {
  const firsts = (ix.withEvents.get(type) ?? []).map((id) => ix.life.get(id)![0]!.t).filter((t) => t < before).sort((a, b) => a - b);
  return firsts.slice(1).map((b, i) => ({ a: firsts[i]!, b }));
}

/** Календарь: дни недели и часы (UTC) с долей событий ≥ 2 % (событие < `before`). */
export function calendar(ix: LogIndex, before = Infinity): { working_weekdays: string[]; working_hours: number[] } {
  const d = new Array<number>(7).fill(0);
  const h = new Array<number>(24).fill(0);
  let n = 0;
  for (const e of ix.m.events) {
    const t = ms(e.time);
    if (t >= before) continue;
    const dt = new Date(t);
    d[dt.getUTCDay()]!++;
    h[dt.getUTCHours()]!++;
    n++;
  }
  const order = [1, 2, 3, 4, 5, 6, 0];
  return {
    working_weekdays: order.filter((i) => n > 0 && d[i]! / n >= 0.02).map((i) => WEEKDAYS[i]!),
    working_hours: h.map((c, i) => (n > 0 && c / n >= 0.02 ? i : -1)).filter((i) => i >= 0),
  };
}

/**
 * Типы-ресурсы: объект типа многократно участвует в событиях РАЗНЫХ объектов других типов
 * (в среднем ≥ 5 разных «соседей» и ≥ 5 событий на объект) И переиспользуется во времени —
 * медианная продолжительность жизни объекта ≥ 50 % окна лога (раунд 2: носитель партии —
 * рейс, заказ — тоже собирает много соседей, но живёт недолго). Главный тип ресурсом не бывает.
 * Раунд 5 (решение владельца: справочник не может стать ресурсом; docs/exam/round5-plan.md (а)):
 *  R1 «один на событие» — в ≥ 90 % событий типа объект этого типа ровно один (справочник
 *     перечисляется списком: несколько товаров в одном событии);
 *  R2 «не заводит случай» — доля пар «объект типа × объект ГЛАВНОГО типа в том же событии», где событие
 *     ПЕРВОЕ для объекта главного типа, ≤ 5 % (исполнитель выполняет шаг; клиент присутствует при открытии
 *     случая). Только главный тип: создавать документы (счёт при отгрузке) исполнителю можно.
 */
const resourceCache = new WeakMap<LogIndex, Map<string, string[]>>();

export function resourceTypes(ix: LogIndex, main: string): string[] {
  const cached = resourceCache.get(ix)?.get(main);
  if (cached !== undefined) return [...cached];
  const out: string[] = [];
  const byEvent = new Map<string, string[]>();
  for (const e of ix.m.events) byEvent.set(e.id, [...new Set(e.relationships.map((r) => r.objectId))].filter((o) => ix.typeOf.has(o)));
  const firstEv = new Map<string, string>();
  for (const [id, l] of ix.life) if (l.length > 0) firstEv.set(id, l[0]!.id);
  // R1 и R2 по событиям: тип → [событий с типом, из них с одним объектом типа, пар, пар на открытии]
  const r12 = new Map<string, [number, number, number, number]>();
  for (const [eid, objs] of byEvent) {
    const byType = new Map<string, number>();
    for (const o of objs) byType.set(ix.typeOf.get(o)!, (byType.get(ix.typeOf.get(o)!) ?? 0) + 1);
    for (const [t, k] of byType) {
      const acc = r12.get(t) ?? [0, 0, 0, 0];
      acc[0]++;
      if (k === 1) acc[1]++;
      for (const c of objs) {
        // открытие СЛУЧАЯ — первое событие объекта главного типа (создавать документы исполнителю можно)
        if (ix.typeOf.get(c) === t || ix.typeOf.get(c) !== main) continue;
        acc[2] += k;
        if (firstEv.get(c) === eid) acc[3] += k;
      }
      r12.set(t, acc);
    }
  }
  for (const [type, ids] of ix.withEvents) {
    if (type === main) continue;
    let nb = 0;
    let ev = 0;
    for (const id of ids) {
      const l = ix.life.get(id)!;
      ev += l.length;
      const s = new Set<string>();
      for (const st of l) for (const o of byEvent.get(st.id) ?? []) if (ix.typeOf.get(o) !== type) s.add(o);
      nb += s.size;
    }
    const span = percentile(ids.map((id) => { const l = ix.life.get(id)!; return l.at(-1)!.t - l[0]!.t; }), 0.5);
    const [evN, oneN, pairN, startN] = r12.get(type) ?? [0, 0, 0, 0];
    const r1 = evN > 0 && oneN / evN >= 0.9;
    // раунд 7 (ревью M-2): нет общих событий с главным типом — ресурсом НЕ признаётся (решение владельца:
    // справочник не может стать ресурсом; «без пар = выполнено» пускало справочник в зависимости от главного типа)
    const r2 = pairN > 0 && startN / pairN <= 0.05;
    if (nb / ids.length >= 5 && ev / ids.length >= 5 && span >= 0.5 * (ix.t1 - ix.t0) && r1 && r2) out.push(type);
  }
  out.sort();
  const m = resourceCache.get(ix) ?? new Map<string, string[]>();
  m.set(main, out);
  resourceCache.set(ix, m);
  return [...out];
}

/**
 * Раунд 6 (ревью H1): «не случай» — ресурс или долгоживущий тип (справочник), кроме главного. Для него
 * не выдаются повторный цикл, аномалии и ожидания перед шагами: его «шаги» — события РАЗНЫХ случаев.
 */
/** Типы, объекты которых многократно проходят свои шаги (медиана «событий / разных шагов объекта» ≥ 5). */
export function repetitiveTypes(ix: LogIndex): string[] {
  return [...ix.withEvents].filter(([, ids]) => ids.length > 0 && percentile(ids.map((id) => { const l = ix.life.get(id)!; return l.length / new Set(l.map((x) => x.type)).size; }), 0.5) >= 5).map(([t]) => t).sort();
}

/** В1: кандидаты «не случай» (подсказка человеку): долгоживущие и многократные типы. */
export function nonCaseCandidates(ix: LogIndex, main?: string): string[] {
  const rep = new Set(repetitiveTypes(ix));
  return longLived(ix).filter((t) => rep.has(t) && t !== main);
}

export function nonCaseTypes(ix: LogIndex, main: string, confirmed: readonly string[] = []): Set<string> {
  // раунд 7 (ревью H-1): долгоживущий — «не случай», только если ещё и МНОГОКРАТНО проходит свои шаги
  // (медиана по объектам «событий объекта / разных шагов ОБЪЕКТА» ≥ 5: обслуживает много случаев); иначе
  // это долгий случай. Знаменатель — шаги самого объекта: редкий шаг у одного объекта не роняет отношение у всех
  const repetitive = (t: string): boolean => {
    const ids = ix.withEvents.get(t) ?? [];
    return ids.length > 0 && percentile(ids.map((id) => { const l = ix.life.get(id)!; return l.length / new Set(l.map((x) => x.type)).size; }), 0.5) >= 5;
  };
  // Н30-6: подтверждённый человеком тип-ресурс — «не случай» (у ресурса не ищут переделок)
  return new Set([...resourceTypes(ix, main), ...longLived(ix).filter(repetitive), ...confirmed].filter((t) => t !== main));
}

/* ───────────── узкое место ───────────── */

/** Активности главного типа по доле суммарного ожидания (load = доля). */
export function bottlenecks(ix: LogIndex, main: string, before = Infinity): Array<{ activity: string; load: number; totalH: number; n: number }> {
  const w = waitsBefore(ix, main, before);
  const tot = new Map([...w].map(([a, xs]) => [a, xs.reduce((s, x) => s + x.h, 0)]));
  const all = [...tot.values()].reduce((a, b) => a + b, 0);
  return [...tot].map(([activity, totalH]) => ({ activity, totalH, load: all > 0 ? totalH / all : 0, n: w.get(activity)!.length }))
    .sort((a, b) => b.totalH - a.totalH || (a.activity < b.activity ? -1 : 1));
}

/* ───────────── аномалии ───────────── */

export interface Anomaly { label: string; object_type: string; object_ids: string[]; count: number; evidence: string }

/**
 * Пометка системной находки (решение владельца 01.10, rationale-system-findings-unstable-loops.md §6): по умолчанию —
 * «так устроен процесс»; «правило не соблюдается» — только при ВНЕШНЕЙ норме из слоя «Правила» (регламент, договор,
 * интервью), сверенной с находкой по предмету (категория правила ↔ детектор) и по месту (вид случая / шаг / система).
 */
export type SystemKind = 'правило не соблюдается' | 'так устроен процесс';
const RULE: SystemKind = 'правило не соблюдается';
const PROC: SystemKind = 'так устроен процесс';
export type DetectorId = 'repeat' | 'skip' | 'tentacle' | 'wait' | 'order' | 'after-close' | 'unfinished' | 'multiplicity' | 'no-link' | 'sod';
/** Предмет: какие категории правил сверяются с каким детектором. */
export const DETECTOR_CATEGORIES: Record<DetectorId, readonly RuleCategory[]> = {
  repeat: ['limit'], skip: ['order', 'routing'], tentacle: ['routing'], wait: ['deadline'], order: ['order'],
  'after-close': ['order'], unfinished: ['routing'], multiplicity: ['limit'], 'no-link': ['limit'], sod: ['sod'],
};
const DETECTOR = new WeakMap<Anomaly, DetectorId>();
/** Шаги находки — явным полем (ревью норм): в подписи «…» бывают и типы объектов (кратность, «нет связанного»). */
const STEPS = new WeakMap<Anomaly, readonly string[]>();
/** Смежные шаги (у пропуска — последующие): по ним правило лишь кандидат, не норма (rationale §9). */
const RELATED = new WeakMap<Anomaly, readonly string[]>();
export const stepsOf = (a: Anomaly): readonly string[] => STEPS.get(a) ?? [];
/** Какой детектор дал находку (для сверки с нормой); undefined — объект не из anomalyScan. */
export const detectorOf = (a: Anomaly): DetectorId | undefined => DETECTOR.get(a);
/** Внешний источник нормы — регламент/договор (document) или интервью; лог и аналитика — те же данные, круг. */
const EXTERNAL_SOURCES: ReadonlySet<string> = new Set(['document', 'interview']);

/** Внешняя норма для находки: записанное правило с источником, совпавшее по предмету и по месту; иначе undefined. */
export function matchNorm(a: Anomaly, det: DetectorId, norms: readonly CoreRule[], steps: readonly string[] = STEPS.get(a) ?? []): CoreRule | undefined {
  return normMatch(a, det, norms, steps).norm;
}

/**
 * Сверка с нормой (rationale §6–7): правило годно — записано, источник внешний, трактовка подтверждена, не
 * рекомендация, причина не умерла, категория — этого детектора. Совпадение по МЕСТУ: вид случая = тип объекта
 * находки или шаг находки (явное поле, не подпись), и правило не перебито старшим на этой цели. Правило «на всю
 * систему» само по себе находку не помечает — только кандидат «сверить вручную».
 */
export interface NormCandidate { rule: CoreRule; reason: string }
export function normMatch(a: Anomaly, det: DetectorId, norms: readonly CoreRule[], steps: readonly string[] = STEPS.get(a) ?? [], related: readonly string[] = RELATED.get(a) ?? []): { norm?: CoreRule; candidates: NormCandidate[] } {
  // годное правило — записано, источник внешний, трактовка подтверждена, не рекомендация, причина не умерла
  const fit = norms.filter((r) => r.written && r.sources.some((x) => EXTERNAL_SOURCES.has(x.kind))
    && (r.interpretation === undefined || r.interpretationConfirmed === true)
    && r.hardness !== 'advice' && r.reasonAlive !== false);
  const usable = fit.filter((r) => DETECTOR_CATEGORIES[det].includes(r.category));
  // §8: перебивают только годные (любой категории); «перебито» — на цели и предмете
  const overridden = new Map<string, string[]>();
  for (const g of resolveRules(fit)) for (const o of g.overridden) overridden.set(`${g.scope}␟${o.id}`, o.by);
  // места находки: вид случая и каждый её шаг; норма — нацелена хотя бы на одно и НЕ перебита ни на одном
  const places = [`case-kind:${a.object_type}`, ...steps.map((x) => `node:${x}`)];
  const targets = (r: CoreRule): boolean => r.where.some((w) => places.includes(`${w.kind}:${w.id}`));
  const beaten = (r: CoreRule): boolean => places.some((p) => overridden.has(`${p}␟${r.id}`));
  // среди подходящих — старшее (при равном — по id), не первое по списку
  const byRank = (x: CoreRule, y: CoreRule): number => y.precedence - x.precedence || (x.id < y.id ? -1 : x.id > y.id ? 1 : 0);
  const norm = usable.filter((r) => targets(r) && !beaten(r)).sort(byRank)[0];
  if (norm !== undefined) return { norm, candidates: [] };
  // §9: кандидаты для ручной сверки — с причиной; след правила не теряется
  const textOf = (id: string): string => fit.find((r) => r.id === id)?.text ?? id;
  const candidates: NormCandidate[] = [];
  for (const r of usable) {
    const by = places.flatMap((p) => overridden.get(`${p}␟${r.id}`) ?? []);
    if ((targets(r) || r.where.some((w) => w.kind === 'system')) && by.length > 0) candidates.push({ rule: r, reason: `перебито «${[...new Set(by)].map(textOf).join('», «')}»` });
    else if (r.where.some((w) => w.kind === 'system') && !beaten(r)) candidates.push({ rule: r, reason: 'вся система' });
    else {
      // владелец 01.10: правило не теряется на первом совпавшем шаге — в причине все последующие шаги, где оно годно
      const rels = related.filter((x) => r.where.some((w) => w.kind === 'node' && w.id === x) && !overridden.has(`node:${x}␟${r.id}`));
      if (rels.length > 0 && !beaten(r)) candidates.push({ rule: r, reason: `последующий шаг ${rels.map((x) => `«${x}»`).join(', ')}` });
    }
  }
  // владелец 01.10: кандидаты — по старшинству правила (старшее первым, при равном — по id)
  return { candidates: candidates.sort((x, y) => byRank(x.rule, y.rule)) };
}
/** Ревью: доля — от совокупности, которую смотрел детектор (по умолчанию — объекты типа с событиями). */
const BASE = new WeakMap<Anomaly, number>();

const anomaly = (det: DetectorId, steps: readonly string[], label: string, type: string, ids: Iterable<string>, evidence: string, base?: number, related: readonly string[] = []): Anomaly => {
  const s = [...new Set(ids)].sort();
  const a = { label, object_type: type, object_ids: s, count: s.length, evidence };
  DETECTOR.set(a, det);
  STEPS.set(a, steps);
  if (related.length > 0) RELATED.set(a, related);
  if (base !== undefined) BASE.set(a, base);
  return a;
};

/** Обоснование 5.2: база долгого ожидания — объекты с ожиданием, если их ≥ 20; иначе — объекты типа. */
const waitBase = (xs: ReadonlyArray<{ id: string }>): number | undefined => { const n = new Set(xs.map((x) => x.id)).size; return n >= 20 ? n : undefined; };

/** Находка у большинства объектов типа — не аномалия, а системная; «правило не соблюдается» — только по внешней норме. */
export interface SystemFinding extends Anomaly { share: number; kind: SystemKind; note: string; norm?: { rule: string; source: string }; norm_candidates?: Array<{ rule: string; source: string; reason: string }> }
export const SYSTEM_NOTE = 'системно; внешнего правила (регламент, договор, интервью) нет — так устроен процесс';

/**
 * Общие детекторы по каждому типу с событиями:
 *  1. повтор шага — активность у объекта ≥ 2 раз;
 *  2. пропуск шага при продолжении — активности A нет, а есть шаг, который у объектов с обоими
 *     шагами идёт после A в ≥ 90 % случаев (A встречается у ≥ 50 % объектов типа);
 *  3. кратность связи выше нормы — у ≥ 90 % объектов A ровно один связанный B, а у этих ≥ 2;
 *  4. долгое ожидание перед шагом — выше Q3 + 1.5·IQR, ≥ 20 наблюдений;
 *  5. незавершённые — последний шаг не последний шаг главного маршрута типа;
 *  6. щупальце — шаг вне главного маршрута типа (раунд 2).
 * Раунд 5 — каталог бизнес-аномалий (docs/exam/round5-plan.md (г)):
 *  A3 нарушение порядка — B раньше A, когда у ≥ 90 % объектов с обоими шагами A раньше B (≥ 20);
 *  A4 шаг после закрытия — событие после финала главного маршрута, когда у ≥ 90 % дошедших до финала после него ничего нет;
 *  A8 нет обязательного связанного объекта — нет связи с типом, с которым связаны ≥ 95 % объектов типа (≥ 20);
 *  A9 разделение обязанностей — один исполнитель сделал в случае два шага, которые у ≥ 95 % случаев с обоими шагами делают разные (≥ 20).
 */
/**
 * `resources` — типы-ресурсы, ПОДТВЕРЖДЁННЫЕ человеком (раунд 8, решение владельца): только их объекты
 * считаются исполнителями в A9. Эвристика `resourceTypes` исполнителя не назначает.
 */
export function anomalies(ix: LogIndex, main?: string, resources: readonly string[] = [], nonCase?: ReadonlySet<string>, service: readonly string[] = []): Anomaly[] {
  return anomalyScan(ix, main, resources, nonCase, service).anomalies;
}

/** Все находки детекторов: у меньшинства (< 50 % объектов типа) — аномалии, у большинства — системные. */
export function anomalyScan(ix: LogIndex, main?: string, resources: readonly string[] = [], nonCase?: ReadonlySet<string>, service: readonly string[] = [], norms: readonly CoreRule[] = []): { anomalies: Anomaly[]; system: SystemFinding[] } {
  const out: Anomaly[] = [];
  const acts = activitiesPerType(ix);
  // раунд 3 (ревью): у типа-ресурса повтор шага — его работа, а не переделка; раунд 6 — и у справочника («не случай»)
  // В1: с решениями аналитика — ТОЛЬКО подтверждённый «не случай»; без них — эвристика (запасной путь)
  const res = nonCase ?? (main === undefined ? new Set<string>() : nonCaseTypes(ix, main, resources));
  for (const [type, ids] of [...ix.withEvents].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    // раунд 7 (ревью M-1): у «не случая» аномалий не ищем вовсе
    if (res.has(type)) continue;
    // 1. повторы
    const rep = new Map<string, string[]>();
    const has = new Map<string, Set<string>>();
    for (const id of ids) {
      const c = new Map<string, number>();
      for (const st of ix.life.get(id)!) c.set(st.type, (c.get(st.type) ?? 0) + 1);
      for (const [a, k] of c) {
        if (k >= 2) rep.set(a, [...(rep.get(a) ?? []), id]);
        const h = has.get(a) ?? new Set<string>(); h.add(id); has.set(a, h);
      }
    }
    for (const [a, xs] of rep) out.push(anomaly('repeat', [a], `повтор «${a}»`, type, xs, `${xs.length} из ${ids.length} объектов «${type}» — «${a}» ≥ 2 раз`));
    // 2. пропуск при продолжении
    for (const a of acts.get(type) ?? []) {
      const withA = has.get(a)!;
      if (withA.size < 0.5 * ids.length || withA.size === ids.length) continue;
      const later: string[] = [];
      for (const b of acts.get(type) ?? []) {
        if (b === a) continue;
        let both = 0; let after = 0;
        for (const id of withA) {
          const l = ix.life.get(id)!;
          const ia = l.findIndex((s) => s.type === a);
          const ib = l.findIndex((s) => s.type === b);
          if (ib < 0) continue;
          both++;
          if (ib > ia) after++;
        }
        if (both >= 20 && after / both >= 0.9) later.push(b);
      }
      if (later.length === 0) continue;
      const miss = ids.filter((id) => !withA.has(id) && ix.life.get(id)!.some((s) => later.includes(s.type)));
      if (miss.length > 0) out.push(anomaly('skip', [a], `пропущен «${a}», процесс пошёл дальше`, type, miss, `нет «${a}», но есть ${later.map((x) => `«${x}»`).join(', ')} (обычно после «${a}»)`, undefined, later));
    }
    // 6. щупальца (раунд 2): шаг вне главного маршрута типа — механизм `logMap.tentacles`
    const mainline = new Set(mainRoute(ix, type));
    if (mainline.size > 0) {
      for (const a of acts.get(type) ?? []) {
        if (mainline.has(a)) continue;
        const xs = [...(has.get(a) ?? [])];
        if (xs.length > 0 && xs.length < ids.length) out.push(anomaly('tentacle', [a], `щупальце: «${a}» вне главного маршрута`, type, xs, `${xs.length} из ${ids.length} объектов «${type}» — шаг «${a}», которого нет в главном маршруте`));
      }
    }
    // 4. долгое ожидание
    for (const [a, xs] of waitsBefore(ix, type)) {
      if (xs.length < 20) continue;
      const q1 = percentile(xs.map((x) => x.h), 0.25);
      const q3 = percentile(xs.map((x) => x.h), 0.75);
      const hi = q3 + 1.5 * (q3 - q1);
      const strict = xs.filter((x) => x.h > hi).map((x) => x.id);
      // раунд 3 (ревью): записи «> Q3» нет — четверть всех случаев аномалией по смыслу не является
      if (strict.length > 0) out.push(anomaly('wait', [a], `долгое ожидание перед «${a}» (> Q3 + 1.5·IQR)`, type, strict, `порог ${hi.toFixed(2)} ч, Q3 ${q3.toFixed(2)} ч`, waitBase(xs)));
    }
    // A3 нарушение порядка (раунд 6): только соседние шаги главного маршрута типа-случая, по первым вхождениям
    const firstPos = new Map<string, Map<string, number>>();
    for (const id of ids) {
      const fp = new Map<string, number>();
      ix.life.get(id)!.forEach((s, i) => { if (!fp.has(s.type)) fp.set(s.type, i); });
      firstPos.set(id, fp);
    }
    const ml = mainRoute(ix, type);
    const seenPair = new Set<string>();
    for (let q = 1; q < ml.length; q++) {
      const a = ml[q - 1]!; const b = ml[q]!;
      // раунд 7 (ревью L-1): повтор шага в маршруте не подряд — та же пара, одна запись
      if (a === b || seenPair.has(`${a}\u0000${b}`)) continue;
      seenPair.add(`${a}\u0000${b}`);
      let both = 0; let ab = 0;
      const bad: string[] = [];
      for (const id of ids) {
        const fp = firstPos.get(id)!;
        const ia = fp.get(a); const ib = fp.get(b);
        if (ia === undefined || ib === undefined) continue;
        both++;
        if (ia < ib) ab++; else bad.push(id);
      }
      if (both >= 20 && ab / both >= 0.9 && bad.length > 0) out.push(anomaly('order', [b, a], `порядок нарушен: «${b}» раньше «${a}»`, type, bad, `у ${ab} из ${both} объектов «${a}» раньше «${b}»`, both));
    }
    // 5. незавершённые
    const route = mainRoute(ix, type);
    // A4 шаг после закрытия
    if (route.length >= 2) {
      const fin = route.at(-1)!;
      const reached = ids.filter((id) => ix.life.get(id)!.some((s) => s.type === fin));
      const after = reached.filter((id) => { const l = ix.life.get(id)!; let k = l.length - 1; while (k >= 0 && l[k]!.type !== fin) k--; return k < l.length - 1; });
      if (reached.length >= 20 && after.length > 0 && (reached.length - after.length) / reached.length >= 0.9) out.push(anomaly('after-close', [fin], `шаг после закрытия «${fin}»`, type, after, `у ${reached.length - after.length} из ${reached.length} дошедших до «${fin}» после него ничего нет`, reached.length));
    }
    if (route.length >= 2) {
      const fin = route.at(-1)!;
      const un = ids.filter((id) => ix.life.get(id)!.at(-1)!.type !== fin);
      if (un.length > 0 && un.length < ids.length) out.push(anomaly('unfinished', [fin], `не дошёл до «${fin}»`, type, un, `последний шаг главного маршрута — «${fin}»`));
    }
  }
  // 3. кратность связи: соседи через O2O (в обе стороны) и общие события
  const nb = neighbours(ix);
  const types = [...new Set(ix.typeOf.values())].sort();
  for (const ta of types) for (const tb of types) {
    if (ta === tb || res.has(ta)) continue;
    const per: Array<[string, number]> = [];
    for (const o of ix.m.objects) {
      if (o.type !== ta) continue;
      const k = [...(nb.get(o.id) ?? [])].filter((x) => ix.typeOf.get(x) === tb).length;
      if (k > 0) per.push([o.id, k]);
    }
    if (per.length < 20) continue;
    const one = per.filter(([, k]) => k === 1).length;
    if (one / per.length < 0.9) continue;
    const many = per.filter(([, k]) => k >= 2).map(([id]) => id);
    if (many.length > 0) out.push(anomaly('multiplicity', [], `у «${ta}» несколько «${tb}» при норме один`, ta, many, `${one} из ${per.length} связаны ровно с одним «${tb}»`, per.length));
  }
  // A8 нет обязательного связанного объекта (по объектам С событиями)
  for (const ta of types) {
    if (res.has(ta)) continue;
    // раунд 6 (ревью M2): только объекты, дошедшие до финала главного маршрута — у недошедших связи может не быть
    // просто потому, что лог кончился (цензура)
    const route = mainRoute(ix, ta);
    const fin = route.length >= 2 ? route.at(-1)! : null;
    const own = (ix.withEvents.get(ta) ?? []).filter((id) => fin === null || ix.life.get(id)!.some((s) => s.type === fin));
    if (own.length < 20) continue;
    for (const tb of types) {
      if (ta === tb) continue;
      const without = own.filter((id) => ![...(nb.get(id) ?? [])].some((x) => ix.typeOf.get(x) === tb));
      if (without.length > 0 && (own.length - without.length) / own.length >= 0.95) out.push(anomaly('no-link', [], `нет связанного «${tb}»`, ta, without, `${own.length - without.length} из ${own.length} объектов «${ta}» связаны с «${tb}»`, own.length));
    }
  }
  // A9 разделение обязанностей: исполнитель события — атрибут resource или объект типа-ресурса
  if (main !== undefined) {
    const rset = new Set(resources);
    // В4 (ревью): подтверждённая служебная учётка — не исполнитель-человек, в разделении обязанностей не участвует
    const svc = new Set(service);
    const doer = new Map<string, string>();
    for (const e of ix.m.events) {
      const attr = actorValue(e.attributes.find((x) => x.name === 'resource')?.value);
      const who = attr !== '' ? attr : e.relationships.map((r) => r.objectId).find((o) => rset.has(ix.typeOf.get(o) ?? ''));
      if (who !== undefined && !svc.has(who)) doer.set(e.id, who);
    }
    if (doer.size > 0) for (const [type, ids] of ix.withEvents) {
      // раунд 8: A9 — только у типов-случаев (ни подтверждённый ресурс, ни «не случай»)
      if (rset.has(type) || res.has(type)) continue;
      const tacts = acts.get(type) ?? [];
      for (let i = 0; i < tacts.length; i++) for (let j = i + 1; j < tacts.length; j++) {
        const a = tacts[i]!; const b = tacts[j]!;
        let both = 0; let diff = 0;
        const same: string[] = [];
        for (const id of ids) {
          const l = ix.life.get(id)!;
          const wa = new Set(l.filter((s) => s.type === a).map((s) => doer.get(s.id)).filter((x): x is string => x !== undefined));
          const wb = new Set(l.filter((s) => s.type === b).map((s) => doer.get(s.id)).filter((x): x is string => x !== undefined));
          if (wa.size === 0 || wb.size === 0) continue;
          both++;
          if ([...wa].some((x) => wb.has(x))) same.push(id); else diff++;
        }
        if (both >= 20 && diff / both >= 0.95 && same.length > 0) out.push(anomaly('sod', [a, b], `один исполнитель на «${a}» и «${b}»`, type, same, `у ${diff} из ${both} объектов «${type}» эти шаги делают разные исполнители`, both));
      }
    }
  }
  // Н30-5 (ревью M-2): находка у большинства объектов типа — не аномалия; решение 30.09 — и не пропадает:
  // уходит в системные находки с пометкой класса детектора
  const n = (a: Anomaly): number => BASE.get(a) ?? ix.withEvents.get(a.object_type)?.length ?? Infinity;
  return {
    anomalies: out.filter((a) => a.count < 0.5 * n(a)),
    system: out.filter((a) => a.count >= 0.5 * n(a)).map((a) => {
      const share = `у ${a.count} из ${n(a)} объектов «${a.object_type}» (${((a.count / n(a)) * 100).toFixed(0)} %)`;
      const { norm, candidates } = normMatch(a, DETECTOR.get(a)!, norms);
      const cand = candidates.length === 0 ? {} : {
        norm_candidates: candidates.map((c) => ({ rule: c.rule.id, source: c.rule.sources.map((x) => x.note ?? x.kind).join('; '), reason: c.reason })),
      };
      const candNote = candidates.length === 0 ? '' : `; правила той же категории для ручной сверки: ${candidates.map((c) => `«${c.rule.text}» (${c.reason})`).join('; ')}`;
      const sf: SystemFinding = norm === undefined
        ? { ...a, share: a.count / n(a), kind: PROC, note: `${share} — ${SYSTEM_NOTE}${candNote}`, ...cand }
        : { ...a, share: a.count / n(a), kind: RULE, note: `${share} — не соблюдается правило «${norm.text}» (${norm.sources.map((x) => x.note ?? x.kind).join('; ')})`, norm: { rule: norm.id, source: norm.sources.map((x) => x.note ?? x.kind).join('; ') } };
      // системная находка — копия: детектор и шаги переходят к ней (иначе сверка по копии слепа)
      DETECTOR.set(sf, DETECTOR.get(a)!);
      STEPS.set(sf, STEPS.get(a) ?? []);
      if (RELATED.has(a)) RELATED.set(sf, RELATED.get(a)!);
      return sf;
    }),
  };
}

/* ───────────── обратный прогон ───────────── */

export interface ReplayMetrics { cycle_time_h: { mean: number; p50: number; p90: number }; throughput_per_week: number; wip: number }

/** Метрики типа по логу (criteria §0): цикл, пропускная способность, WIP. */
export function logMetricsOf(ix: LogIndex, type: string): ReplayMetrics {
  const ids = ix.withEvents.get(type) ?? [];
  const cyc = ids.map((id) => { const l = ix.life.get(id)!; return (l.at(-1)!.t - l[0]!.t) / H; });
  const win = (ix.t1 - ix.t0) / H;
  return { cycle_time_h: stats(cyc), throughput_per_week: ids.length / (win / WEEK_H), wip: cyc.reduce((a, b) => a + b, 0) / win };
}

/**
 * Обратный прогон по ТРАССЕ лога, без конкуренции за ресурсы (ожидания уже содержат очередь):
 *  • поступления — времена первых событий лога как есть (trace-driven); поэтому пропускная
 *    способность прогона равна логу ПО ПОСТРОЕНИЮ — это сказано в выходе (`REPLAY_NOTE`), а не
 *    выдаётся за результат модели (второе ревью: процесс восстановления из интервалов завышал её
 *    при пакетных поступлениях на 19–33 % и раздувал разброс по seed на малых логах);
 *  • время цикла случая — выборкой из случаев лога ЦЕЛИКОМ (донор: вариант маршрута берётся с
 *    частотой лога, связь «долгий шаг ↔ долгий следующий» не рвётся);
 *  • WIP — Σ(время цикла) / окно, как в §0.
 * Seed — mulberry32; `reps` реплик (по умолчанию 20) — шум падает как 1/√reps.
 */
export const REPLAY_REPS = 20;

export const REPLAY_NOTE = 'обратный прогон по трассе: поступления — времена лога (пропускная способность равна логу по построению), время цикла — выборкой случаев лога целиком; конкуренции за ресурсы в модели нет';

export function replay(ix: LogIndex, type: string, seed: number, reps = REPLAY_REPS): ReplayMetrics {
  const ids = ix.withEvents.get(type) ?? [];
  const rng = mulberry32(seed);
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rng() * xs.length)]!;
  const win = (ix.t1 - ix.t0) / H;
  if (ids.length === 0) return { cycle_time_h: stats([]), throughput_per_week: 0, wip: 0 };
  // случай лога = (вариант, полный вектор длительностей) — донор берётся целиком
  const cycles = ids.map((id) => { const l = ix.life.get(id)!; return (l.at(-1)!.t - l[0]!.t) / H; });
  const cyc: number[] = [];
  let sum = 0;
  for (let rep = 0; rep < reps; rep++) {
    // по трассе: столько случаев, сколько поступило в логе
    for (let i = 0; i < ids.length; i++) {
      const c = pick(cycles);
      cyc.push(c);
      sum += c;
    }
  }
  return { cycle_time_h: stats(cyc), throughput_per_week: ids.length / (win / WEEK_H), wip: sum / reps / win };
}

/** Подлог: случайные `fraction` объектов главного типа (seed) и все события, где они участвуют. */
export function sampleLog(m: Ocel, main: string, fraction: number, seed: number): Ocel {
  const rng = mulberry32(seed);
  const ids = m.objects.filter((o) => o.type === main).map((o) => o.id).sort();
  for (let i = ids.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [ids[i], ids[j]] = [ids[j]!, ids[i]!]; }
  const keep = new Set(ids.slice(0, Math.round(fraction * ids.length)));
  const drop = new Set(ids.filter((id) => !keep.has(id)));
  const events = m.events.filter((e) => {
    const mains = e.relationships.filter((r) => keep.has(r.objectId) || drop.has(r.objectId));
    // раунд 2: событие без объектов главного типа остаётся — оно не связано с выброшенными
    return mains.length === 0 || mains.some((r) => keep.has(r.objectId));
  });
  // второе ревью: объекты НЕ главного типа не выбрасываются (иначе объект без событий пропадал,
  // а O2O оставленных заказов на него висели); выбрасываются только 20 % главного
  const objects = m.objects.filter((o) => o.type !== main || keep.has(o.id))
    .map((o) => ({ ...o, relationships: o.relationships.filter((r) => !drop.has(r.objectId)) }));
  // раунд 3 (ревью): ссылки оставленных событий на выброшенные объекты снимаются — без висячих E2O
  return { ...m, objects, events: events.map((e) => ({ ...e, relationships: e.relationships.filter((r) => !drop.has(r.objectId)) })) };
}

/* ───────────── люди ───────────── */

export interface People { resources: string[]; rare_resources: string[]; matrix: Array<{ resource: string; activity: string; count: number }>; service_accounts: string[] }

/**
 * Ресурс — атрибут события `resource`, если он есть в логе (матрица — механизмом инструмента
 * `peopleMatrixFromLog`, служебные в матрице ОСТАЮТСЯ: матрица — данные); иначе объекты типов-ресурсов.
 * Служебные аккаунты (решение владельца, раунд 5) — ТОЛЬКО по явному списку `service`, подтверждённому
 * человеком; подсказка `serviceCandidates` в выход не идёт. Нет списка — `[]`.
 * Типы-ресурсы (раунд 8) — так же: только явный список `confirmedTypes`; без него объектов-исполнителей нет.
 */
export function people(ix: LogIndex, main: string, service: readonly string[] = [], confirmedTypes: readonly string[] = []): People {
  const hasAttr = ix.m.events.some((e) => e.attributes.some((a) => a.name === 'resource' && actorValue(a.value) !== ''));
  const cells = new Map<string, number>();
  if (hasAttr) {
    const lm = peopleMatrixFromLog(ix.m, { actorAttr: 'resource', processOf: (e) => e.type, isService: () => false });
    for (const [who, row] of Object.entries(lm.people)) for (const [act, k] of Object.entries(row)) cells.set(JSON.stringify([who, act]), k);
  } else {
    // раунд 8: объекты-исполнители — только типов из ПОДТВЕРЖДЁННОГО списка; эвристика — лишь кандидаты
    const rt = new Set(confirmedTypes);
    for (const e of ix.m.events) for (const oid of new Set(e.relationships.map((r) => r.objectId))) {
      if (!rt.has(ix.typeOf.get(oid) ?? '')) continue;
      const k = JSON.stringify([oid, e.type]);
      cells.set(k, (cells.get(k) ?? 0) + 1);
    }
  }
  const matrix = [...cells].map(([k, count]) => { const [resource, activity] = JSON.parse(k) as [string, string]; return { resource, activity, count }; })
    .sort((a, b) => (a.resource < b.resource ? -1 : a.resource > b.resource ? 1 : a.activity < b.activity ? -1 : 1));
  const resources = [...new Set(matrix.map((c) => c.resource))].sort();
  const confirmed = new Set(service);
  return { resources, rare_resources: [], matrix, service_accounts: resources.filter((r) => confirmed.has(r)) };
}

/* ───────────── петли ───────────── */

export const STABILITY_SUBSAMPLES = 10;
export const STABILITY_KEEP = 8;
/** Первый seed подвыборок отбора (обоснование 4.1): 11…20, не пересекается с прогонами 7_stability (1…6). */
export const STABILITY_SEED0 = 11;

/** Связь двух метрик тождества Литтла (`LITTLE_METRICS` из log-loops) — вероятно механическая. */
export const LITTLE_NOTE = 'вероятна механическая связь: обе метрики — из тождества Литтла (WIP = объём × время цикла)';

/** Ключ связи «from → to». */
export const linkKey = (l: { from: string; to: string; sign?: number }): string => `${l.from}\u0000${l.to}\u0000${l.sign === undefined ? '' : Math.sign(l.sign)}`;

/**
 * Отбор по устойчивости: связь устойчива, если находится в ≥ `keep` из наборов связей подвыборок.
 * Чистый счёт — подвыборки строит вызывающий.
 */
export function stableLinkKeys(sets: ReadonlyArray<ReadonlyArray<{ from: string; to: string }>>, keep = STABILITY_KEEP): Set<string> {
  return new Set([...linkHits(sets)].filter(([, c]) => c >= keep).map(([k]) => k));
}

/** Сколько подвыборок нашли каждую связь (дубль внутри одного набора — один раз). */
export function linkHits(sets: ReadonlyArray<ReadonlyArray<{ from: string; to: string }>>): Map<string, number> {
  const hits = new Map<string, number>();
  for (const links of sets) for (const key of new Set(links.map(linkKey))) hits.set(key, (hits.get(key) ?? 0) + 1);
  return hits;
}

export type MetricsOpts = Parameters<typeof logMetrics>[2];

/**
 * Ряды подвыборки k (раунд 3, ревью): 80 % объектов главного типа, seed k, ряды пересчитываются заново.
 * Обоснование 4.1: отбор идёт на seed 11…20 — ни одна подвыборка не совпадает с прогонами 7_stability. Прежние NaN-дни проверяли устойчивость к пропускам:
 * ряд с 15–30 % своих пропусков переходил порог «больше половины пропусков» и выбывал.
 */
export function subsampleSeries(m: Ocel, main: string, opts: MetricsOpts, k: number): LogSeries {
  return logMetrics(sampleLog(m, main, 0.8, k), main, opts);
}

export interface LoopOut { id: string; kind: 'feedback' | 'rework' | 'link'; object_type: string; from: string | null; to: string | null; activities: string[]; strength: number | null; description: string; sign?: number; loop_type?: 'reinforcing' | 'balancing'; link_signs?: number[] }

/** Обоснование 4.2: «та же» связь/петля — тот же id И тот же знак связи / тип петли. */
export const loopMatchKey = (l: Pick<LoopOut, 'id' | 'sign' | 'loop_type' | 'link_signs'>): string =>
  `${l.id}\u0000${l.sign === undefined ? '' : Math.sign(l.sign)}\u0000${l.loop_type ?? ''}\u0000${(l.link_signs ?? []).map((x) => Math.sign(x)).join(',')}`;

/**
 * Повторные циклы — повтор шага у объекта (≥ 1 % объектов типа, чтобы единичный сбой не
 * становился «циклом»); связи и петли-кандидаты — механизм инструмента `loopCandidates` по
 * дневным рядам главного типа (числовые атрибуты главного типа с временем — тоже ряды).
 */
export function loops(ix: LogIndex, main: string, confirmed: readonly string[] = [], nonCase?: ReadonlySet<string>, service: readonly string[] = []): LoopOut[] {
  return loopScan(ix, main, confirmed, nonCase, service).loops;
}

/** Петли-находки и неустойчивые связи/петли (решение 30.09: не находка, а пометка «нестабильно»). */
export function loopScan(ix: LogIndex, main: string, confirmed: readonly string[] = [], nonCase?: ReadonlySet<string>, service: readonly string[] = []): { loops: LoopOut[]; unstable: UnstableLoop[] } {
  const out: LoopOut[] = [];
  const res = nonCase ?? nonCaseTypes(ix, main, confirmed);
  for (const [type, ids] of [...ix.withEvents].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    // раунд 3 (ревью): у типа-ресурса повтор шага — работа, а не повторный цикл; раунд 6 — и у справочника
    if (res.has(type)) continue;
    const rep = new Map<string, number>();
    for (const id of ids) {
      const c = new Map<string, number>();
      for (const st of ix.life.get(id)!) c.set(st.type, (c.get(st.type) ?? 0) + 1);
      for (const [a, k] of c) if (k >= 2) rep.set(a, (rep.get(a) ?? 0) + 1);
    }
    for (const [a, k] of [...rep].sort()) {
      if (k / ids.length < 0.01) continue;
      out.push({ id: `rework:${type}:${a}`, kind: 'rework', object_type: type, from: a, to: a, activities: [a], strength: k / ids.length, description: `«${a}» повторяется у ${k} из ${ids.length} объектов «${type}»` });
    }
  }
  const opts = loopMetricsOpts(ix, main, service);
  const lc = loopCandidates(logMetrics(ix.m, main, opts));
  const sets = stabilitySeries(ix.m, main, opts).map((sub) => (sub.periods.length === 0 ? [] : laggedLinks(sub).links));
  return { loops: [...out, ...stableLoopOut(lc, sets, main)], unstable: unstableLoopOut(lc, sets, main) };
}

export const UNSTABLE = 'нестабильно';
export interface UnstableLoop extends LoopOut { stability: typeof UNSTABLE; hits: number | null; of: number | null }
/** Ревью (3.1): устойчивая в подвыборках, но нет в прогоне на 80 % (seed 6) — не находка. */
export const NOT_IN_80 = `${UNSTABLE}: нет в прогоне на подвыборке 80 % (seed 6) — не находка`;

/**
 * Находки петель/связей = устойчивые И повторившиеся в прогоне на 80 %. Остальные кандидаты — в нестабильные.
 * Повторные циклы (rework) — подсчёт по объектам, не кандидат: правило к ним не применяется.
 */
export function requireIn80(loopsFull: readonly LoopOut[], unstable: readonly UnstableLoop[], in80: readonly LoopOut[]): { loops: LoopOut[]; unstable: UnstableLoop[] } {
  const seen = new Set(in80.map(loopMatchKey));
  const miss = loopsFull.filter((l) => l.kind !== 'rework' && !seen.has(loopMatchKey(l)));
  return {
    loops: loopsFull.filter((l) => !miss.includes(l)),
    unstable: [...unstable, ...miss.map((l): UnstableLoop => ({ ...l, description: `${l.description}; ${NOT_IN_80}`, stability: UNSTABLE, hits: null, of: null }))],
  };
}

/**
 * Дополнение `stableLoopOut`: связи и петли, НЕ прошедшие отбор по устойчивости. Не находки — пометка
 * «нестабильно» и довод «в k из N подвыборок» (у петли — по самому слабому звену).
 */
export function unstableLoopOut(
  lc: { links: LaggedLink[]; candidates: LoopCandidate[] },
  sets: ReadonlyArray<ReadonlyArray<{ from: string; to: string }>>,
  main: string,
): UnstableLoop[] {
  const out: UnstableLoop[] = [];
  const stable = stableLinkKeys(sets);
  const hits = linkHits(sets);
  const of = sets.length;
  const why = (k: number): string => `${UNSTABLE}: в ${k} из ${of} подвыборок 80 % (нужно ≥ ${STABILITY_KEEP}) — не находка`;
  for (const l of lc.links.filter((x) => !stable.has(linkKey(x)))) {
    const k = hits.get(linkKey(l)) ?? 0;
    out.push({ id: `link:${l.from}->${l.to}`, kind: 'link', object_type: main, from: l.from, to: l.to, activities: [], strength: l.r, description: `${linkText(l)}; ${why(k)}`, sign: l.sign, stability: UNSTABLE, hits: k, of });
  }
  for (const c of lc.candidates) {
    if (c.links.every((l) => stable.has(linkKey(l)))) continue;
    const k = Math.min(...c.links.map((l) => hits.get(linkKey(l)) ?? 0));
    out.push({ id: c.id, kind: 'feedback', object_type: main, from: c.nodes[0] ?? null, to: c.nodes.at(-1) ?? null, activities: [], strength: null, description: `${loopText(c)}; ${why(k)}`, loop_type: c.type, link_signs: c.links.map((l) => l.sign), stability: UNSTABLE, hits: k, of });
  }
  return out;
}

/** Настройки рядов для петель: дневные, все шаги, числовые атрибуты главного типа; служебные (подтверждённые) — не люди. */
export function loopMetricsOpts(ix: LogIndex, main: string, service: readonly string[] = []): MetricsOpts {
  const mt = ix.m.objectTypes.find((t) => t.name === main);
  const attrs = (mt?.attributes ?? []).filter((a) => a.type === 'float' || a.type === 'integer').map((a) => a.name);
  const hasActor = ix.m.events.some((e) => e.attributes.some((a) => a.name === 'resource' && actorValue(a.value) !== ''));
  const svc = new Set(service);
  return { period: 'day', route: { kind: 'all' }, attrs, ...(hasActor ? { actorAttr: 'resource', isService: (w: string) => svc.has(w) } : {}) };
}

/** Ряды 10 подвыборок (80 % объектов главного типа, seed 11…20) — для отбора по устойчивости. */
export function stabilitySeries(m: Ocel, main: string, opts: MetricsOpts): LogSeries[] {
  return Array.from({ length: STABILITY_SUBSAMPLES }, (_, i) => subsampleSeries(m, main, opts, STABILITY_SEED0 + i));
}

/**
 * Применение отбора по устойчивости (второе ревью — вынесено, чтобы стеречь МЕСТО применения):
 * связь выдаётся, если устойчива; петля — если устойчивы ВСЕ её звенья. Пометки: своя пометка
 * связи, «вероятна механическая связь» — если обе метрики из тождества Литтла; у петли — её пометка.
 */
const linkText = (l: LaggedLink): string => {
  const notes = [...(l.note !== undefined ? [l.note] : []), ...(LITTLE_METRICS.has(l.from) && LITTLE_METRICS.has(l.to) ? [LITTLE_NOTE] : [])];
  return `${l.from} опережает ${l.to} на ${l.lag} дн., знак ${l.sign > 0 ? '+' : '−'}, p = ${l.p.toExponential(1)}${notes.map((x) => `; ${x}`).join('')}`;
};
const loopText = (c: LoopCandidate): string =>
  `петля-кандидат (${c.type === 'reinforcing' ? 'усиливающая' : 'балансирующая'}): ${c.nodes.join(' → ')}${c.note !== undefined ? `; ${c.note}` : ''}`;

export function stableLoopOut(
  lc: { links: LaggedLink[]; candidates: LoopCandidate[] },
  sets: ReadonlyArray<ReadonlyArray<{ from: string; to: string }>>,
  main: string,
): LoopOut[] {
  const out: LoopOut[] = [];
  const stable = stableLinkKeys(sets);
  for (const l of lc.links.filter((x) => stable.has(linkKey(x)))) {
    out.push({ id: `link:${l.from}->${l.to}`, kind: 'link', object_type: main, from: l.from, to: l.to, activities: [], strength: l.r, description: linkText(l), sign: l.sign });
  }
  for (const c of lc.candidates) {
    if (!c.links.every((l) => stable.has(linkKey(l)))) continue;
    out.push({ id: c.id, kind: 'feedback', object_type: main, from: c.nodes[0] ?? null, to: c.nodes.at(-1) ?? null, activities: [], strength: null, description: loopText(c), loop_type: c.type, link_signs: c.links.map((l) => l.sign) });
  }
  return out;
}
