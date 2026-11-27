/**
 * Assembles the exam output from the OCEL analysis.
 *
 * The main type, the resource types and "not a case" are DECISIONS OF THE ANALYST.
 * The tool proposes candidates with arguments; everything that depends on
 * these decisions is NOT computed until they are confirmed, and says so loudly (`requires_confirmation`).
 * Once confirmed, everything is computed strictly by the decisions; the heuristics "who is a resource / what is not a case" take no part.
 *
 * Honesty rule: the input is only the log and the analyst's decisions; the log name appears only in the `log` field.
 */
import type { Ocel, OcelImportReport } from './ocel.js';
import { actorValue } from './ocel.js';
import {
  indexLog, activitiesPerType, mainRoute, transitions, objectTypeLinks, cutoffOf,
  interarrivals, entryType, beforeLog, REPLAY_NOTE, waitsBefore, distributionCal, interarrivalSpans, calendar,
  resourceTypes, bottlenecks, anomalyScan, replay, sampleLog, people, loops, loopScan, percentile,
  mainTypeCandidates, nonCaseCandidates, requireIn80, type LogIndex, type LoopOut,
} from './ocel-analysis.js';

export const FIT_FRACTION = 0.7;
export const SEEDS = [1, 2, 3, 4, 5];
export const SAMPLE_SEED = 6;

/** The analyst's decisions — as in the `analyst.json` file. */
export interface AnalystInput {
  main_object_type: string;
  resource_types?: readonly string[];
  non_case_types?: readonly string[];
  service_accounts?: readonly string[];
}

/** Validated decisions (the strict check — for the library and tests): any contract error is an exception. */
export interface Analyst { main: string; resources: string[]; nonCase: string[]; service: string[] }

const KEYS = ['main_object_type', 'resource_types', 'non_case_types', 'service_accounts'];

/**
 * Input contract: problems in the decisions are
 * split by WHAT depends on them — the main type (levels 1–2), the resource/"not a case" sets (level 2),
 * service accounts (the sections that take them into account). A mismatch with the log is a warning AND a refusal of
 * whatever depends on it. There are no exceptions.
 */
export interface AnalystCheck {
  /** none — there is no decisions file; ok — everything was read and matched the log; partial — something is refused */
  status: 'none' | 'ok' | 'partial';
  /** the main type; null — levels 1–2 are refused */
  main: string | null;
  /** resources and "not a case"; null — level 2 is refused */
  sets: { resources: string[]; nonCase: string[] } | null;
  /** service accounts; null — the sections with service accounts are refused */
  service: string[] | null;
  /** reasons by category — every section gets only its own */
  issues: { main: string[]; sets: string[]; service: string[] };
  errors: string[];
  warnings: string[];
}

const SERVICE_KEYS = ['$schema', '$comment'];

export function checkAnalyst(m: Ocel, raw: unknown, ix: LogIndex = indexLog(m)): AnalystCheck {
  const errors: string[] = [];
  const warnings: string[] = [];
  const issues = { main: [] as string[], sets: [] as string[], service: [] as string[] };
  /** an error/warning that disables a category */
  const err = (cat: keyof typeof issues, msg: string): void => { errors.push(msg); issues[cat].push(msg); };
  const warnOff = (cat: keyof typeof issues, msg: string): void => { warnings.push(msg); issues[cat].push(msg); };
  if (raw === undefined) return { status: 'none', main: null, sets: null, service: [], issues, errors, warnings };
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    const msg = 'решения аналитика: нужен объект (docs/reference/analyst.schema.json)';
    return { status: 'partial', main: null, sets: null, service: null, issues: { main: [msg], sets: [msg], service: [msg] }, errors: [msg], warnings };
  }
  const a = raw as Record<string, unknown>;
  const extra = Object.keys(a).filter((k) => !KEYS.includes(k) && !SERVICE_KEYS.includes(k));
  if (extra.length > 0) {
    const msg = `решения аналитика: неизвестный ключ «${extra.join('», «')}» (допустимы: ${KEYS.join(', ')}) — какие решения имелись в виду, неизвестно`;
    err('sets', msg);
    issues.service.push(msg); // a typo such as "service_acounts" must not yield "there are no service accounts"
  }
  const known = new Set(m.objectTypes.map((t) => t.name));
  let main: string | null = null;
  const mv = a.main_object_type;
  if (typeof mv !== 'string' || mv === '') err('main', 'решения аналитика: main_object_type — обязательная непустая строка');
  else if (!known.has(mv)) err('main', `решения аналитика: главный тип «${mv}» — в логе нет такого типа объектов`);
  else if (!ix.withEvents.has(mv)) err('main', `решения аналитика: главный тип «${mv}» — у типа нет объектов с событиями`);
  else main = mv;
  /** a list: null — not read, otherwise — a clean list without duplicates */
  const list = (name: 'resource_types' | 'non_case_types' | 'service_accounts', cat: 'sets' | 'service'): string[] | null => {
    const v = a[name];
    if (v === undefined) return [];
    if (!Array.isArray(v) || v.some((x) => typeof x !== 'string' || x === '')) {
      err(cat, `решения аналитика: ${name} — нужен список непустых строк${v === null ? ' (null: уберите ключ — это «нет» — или дайте список)' : ''}`);
      return null;
    }
    const uniq = [...new Set(v as string[])];
    if (uniq.length !== v.length) warnings.push(`решения аналитика: ${name} — есть повторы (учтены один раз)`);
    return uniq;
  };
  const resources = list('resource_types', 'sets');
  const nonCase = list('non_case_types', 'sets');
  for (const [name, xs] of [['resource_types', resources], ['non_case_types', nonCase]] as const) {
    for (const t of xs ?? []) {
      if (t === mv) err('sets', `решения аналитика: ${name} — «${t}» это главный тип (поток случаев)`);
      // a mismatch with the log is a warning AND a refusal of the dependent part (a typo silently turned a resource into a case)
      else if (!known.has(t)) warnOff('sets', `решения аналитика: ${name} — в логе нет типа «${t}» (зависящее от ресурсов и «не случая» не считается)`);
      else if (!ix.withEvents.has(t)) warnOff('sets', `решения аналитика: ${name} — у типа «${t}» нет объектов с событиями (зависящее от ресурсов и «не случая» не считается)`);
    }
  }
  const both = (resources ?? []).filter((t) => (nonCase ?? []).includes(t));
  if (both.length > 0) err('sets', `решения аналитика: «${both.join('», «')}» — одновременно ресурс и «не случай»`);
  const service = list('service_accounts', 'service');
  if (service !== null) {
    // performers — values of the resource attribute and objects of the confirmed resource types (both are accepted)
    const actors = new Set(m.events.flatMap((e) => e.attributes.filter((x) => x.name === 'resource').map((x) => actorValue(x.value)).filter((x) => x !== '')));
    for (const t of resources ?? []) for (const id of ix.withEvents.get(t) ?? []) actors.add(id);
    const missing = service.filter((x) => !actors.has(x));
    if (missing.length > 0) warnOff('service', `решения аналитика: service_accounts — среди исполнителей лога (атрибут resource) нет «${missing.join('», «')}» (разделы со служебными не считаются)`);
  }
  const off = issues.main.length + issues.sets.length + issues.service.length > 0;
  return {
    status: off ? 'partial' : 'ok',
    main,
    sets: main !== null && issues.sets.length === 0 ? { resources: resources!, nonCase: nonCase! } : null,
    service: issues.service.length === 0 ? service : null,
    issues,
    errors,
    warnings,
  };
}

/** The strict check: any contract error OR warning is an exception (library, tests). */
export function validateAnalyst(m: Ocel, a: AnalystInput, ix: LogIndex = indexLog(m)): Analyst {
  const c = checkAnalyst(m, a, ix);
  const first = [...c.errors, ...c.warnings][0];
  if (first !== undefined) throw new Error(first.replace(/ \((зависящее|разделы|учтены)[^)]*\)$/, ''));
  return { main: c.main!, resources: c.sets!.resources, nonCase: c.sets!.nonCase, service: c.service! };
}

/** A section in a protective wrapper: an internal error nulls ONLY that section; the reason goes to input_check. */
export function safeSection<T>(name: string, refused: Array<{ section: string; reason: string }>, fn: () => T): T | null {
  try {
    return fn();
  } catch (e) {
    refused.push({ section: name, reason: `внутренняя ошибка раздела: ${e instanceof Error ? e.message : String(e)}` });
    return null;
  }
}

const hasActorAttr = (ix: LogIndex): boolean => ix.m.events.some((e) => e.attributes.some((x) => x.name === 'resource' && actorValue(x.value) !== ''));

const st = (xs: number[]) => ({ mean: xs.reduce((a, b) => a + b, 0) / xs.length, p50: percentile(xs, 0.5), p90: percentile(xs, 0.9) });
/** names like "constructor", "__proto__" — an object without a prototype */
const count = (keys: string[]): Record<string, number> => { const c = Object.create(null) as Record<string, number>; for (const k of keys) c[k] = (c[k] ?? 0) + 1; return c; };

function runOf(m: Ocel, ix: LogIndex, a: Analyst, nonCase: ReadonlySet<string>, seed: number, fraction: number, loopsFull: readonly LoopOut[]) {
  const six = fraction === 1 ? ix : indexLog(sampleLog(m, a.main, fraction, seed));
  const r = replay(six, a.main, seed);
  const b = bottlenecks(six, a.main, cutoffOf(six, FIT_FRACTION));
  const lp = fraction === 1 ? loopsFull : loops(six, a.main, a.resources, nonCase, a.service);
  return {
    run: {
      seed, sample_fraction: fraction,
      metrics: { main_cycle_p50_h: r.cycle_time_h.p50, main_cycle_p90_h: r.cycle_time_h.p90, throughput_per_week: r.throughput_per_week, wip: r.wip },
      conclusions: { bottleneck_top1: b[0]?.activity ?? null, loops: lp.map((l) => l.id).sort() as string[] | null },
    },
    loops: lp,
  };
}

/** A section that cannot be computed without the analyst's decisions — loudly, with a list. */
export const NEEDS = {
  requires_confirmation: ['main_object_type', 'resource_types', 'non_case_types'],
  reason: 'нет решений аналитика (analyst.json): раздел зависит от главного типа, ресурсов и «не случая» — до подтверждения не считается',
} as const;

/** Dependency levels of sections: 0 — the log, 1 — the main type, 2 — + resources and "not a case"; service accounts — separately. */
/** Import warnings: coerced, dropped and undeclared values — loud, not a refusal. */
export function importWarnings(report: OcelImportReport): string[] {
  const sum = (r: Record<string, number>): number => Object.values(r).reduce((a, b) => a + b, 0);
  const keys = (r: Record<string, number>): string => Object.keys(r).sort().join(', ');
  const out: string[] = [];
  const c = sum(report.coercedValues);
  const t = sum(report.typeMismatchValues);
  const u = sum(report.undeclaredAttributes);
  if (c > 0) out.push(`импорт: ${c} значений (число/да-нет) у атрибутов, объявленных string, взяты строкой: ${keys(report.coercedValues)}`);
  if (t > 0) out.push(`импорт: ${t} значений не подошли к объявленному типу и отброшены: ${keys(report.typeMismatchValues)}`);
  // refusals are local rather than "all or nothing": dropped values and implicit types are reported loudly
  const d = sum(report.dropped);
  if (d > 0) out.push(`импорт: ${d} записей/полей с дефектом отброшено или пропущено (вход принят): ${keys(report.dropped)}`);
  if (report.implicitTypes.length > 0) out.push(`импорт: типы не объявлены в файле — объявлены неявно: ${report.implicitTypes.join(', ')}`);
  if (report.caseClashTypes.length > 0) out.push(`импорт: типы различаются только регистром — не слиты, проверьте: ${report.caseClashTypes.join('; ')}`);
  if (report.timesWithoutZone > 0) out.push(`импорт: ${report.timesWithoutZone} меток времени без пояса — прочитаны как UTC`);
  if (u > 0) out.push(`импорт: ${u} значений у атрибутов, не объявленных в типе, — оставлены: ${keys(report.undeclaredAttributes)}`);
  return out;
}

/**
 * The --check-input mode: only reads the log and the decisions, no analysis. `passed` — the log was read, there are no errors,
 * the decisions are confirmed in full and without warnings about a mismatch with the log (otherwise some sections would be refused in a run).
 * Import warnings do not fail `passed` — the analysis runs and they are visible.
 */
export function checkInputOnly(m: Ocel, report: OcelImportReport, analystIn: unknown, inputErrors: readonly string[] = []) {
  const chk = checkAnalyst(m, analystIn);
  const errors = [...inputErrors, ...chk.errors];
  const status = inputErrors.length > 0 ? 'partial' : chk.status;
  // ok ⇔ there are neither errors nor mismatches with the log (an error reading the decisions file is partial); duplicates in a list are harmless
  const passed = status === 'ok';
  return { check_only: true as const, passed, analyst_status: status, errors, warnings: chk.warnings, import_warnings: importWarnings(report), refused: [] as Array<{ section: string; reason: string }> };
}

export function examOutput(m: Ocel, report: OcelImportReport, meta: { log: string; commit: string; input: string }, analystIn?: unknown, inputErrors: readonly string[] = []) {
  const refused: Array<{ section: string; reason: string }> = [];
  const ix = indexLog(m);
  const chk = checkAnalyst(m, analystIn, ix);
  const errors = [...inputErrors, ...chk.errors];
  const main = chk.main;
  const sets = chk.sets;
  // the decisions file was not read — service accounts are not confirmed (rather than "an empty list")
  const serviceOk = chk.service !== null && inputErrors.length === 0;
  const service = chk.service ?? [];
  const noFile = chk.status === 'none' && inputErrors.length === 0;
  const pre = inputErrors.length > 0 ? `${inputErrors.join('; ')}; ` : '';
  const whyMain = noFile ? NEEDS.reason : `главный тип не подтверждён: ${pre}${chk.issues.main.join('; ') || 'решений нет'}`;
  const whySets = main === null ? whyMain : `ресурсы и «не случай» не подтверждены: ${chk.issues.sets.join('; ')}`;
  const whyService = `служебные учётки не подтверждены: ${[...inputErrors, ...chk.issues.service].join('; ')}`;
  const need = (reason: string, names: string[]): void => { for (const n of names) refused.push({ section: n, reason }); };
  // level 0 is wrapped too: an empty log or a failure does not break the output file
  const acts = safeSection('2_map', refused, () => activitiesPerType(ix)) ?? new Map<string, string[]>();
  const types = [...acts.keys()].sort();
  const cutoffRaw = safeSection('3_params.fit_window', refused, () => cutoffOf(ix, FIT_FRACTION));
  const cutoff = cutoffRaw !== null && Number.isFinite(cutoffRaw) ? cutoffRaw : null;
  if (cutoffRaw !== null && cutoff === null) refused.push({ section: '3_params.fit_window', reason: 'граница окна не определена: в логе нет событий с временем' });
  const cal = cutoff === null ? null : safeSection('3_params.calendar', refused, () => calendar(ix, cutoff));
  // candidates — ALWAYS (a hint for the human; in the exam it is a separate line "quality of the automatic hint")
  const mainCands = safeSection('2_map.main_object_type_candidates', refused, () => mainTypeCandidates(ix)) ?? [];
  const refMain = main ?? mainCands[0]?.type;
  const resCands = safeSection('8_people.resource_type_candidates', refused, () => (refMain === undefined ? [] : resourceTypes(ix, refMain))) ?? [];
  const ncCands = safeSection('8_people.non_case_type_candidates', refused, () => nonCaseCandidates(ix, refMain)) ?? [];
  const mapCommon = safeSection('2_map', refused, () => ({
    activities_per_object_type: Object.fromEntries(types.map((t) => [t, acts.get(t)!])),
    main_route_per_object_type: Object.fromEntries(types.map((t) => [t, mainRoute(ix, t)])),
    transitions_per_object_type: Object.fromEntries(types.map((t) => [t, transitions(ix, t)])),
    object_type_links: objectTypeLinks(ix),
  }));
  const fitWindow = { basis: 'event_time', fraction: FIT_FRACTION, cutoff_utc: cutoff === null ? null : new Date(cutoff).toISOString() };
  const nonCase = new Set([...(sets?.resources ?? []), ...(sets?.nonCase ?? [])]);
  const a: Analyst | null = main !== null && sets !== null ? { main, resources: sets.resources, nonCase: sets.nonCase, service } : null;
  const aSvc = a !== null && serviceOk ? a : null;

  // level 1
  if (main === null) need(whyMain, ['2_map.main_object_type', '4_bottlenecks', '7_stability']);
  if (main !== null && cutoff === null) need('граница окна подбора не определена (в логе нет событий с временем)', ['4_bottlenecks', '3_params.arrival', '3_params.activities']);
  else if (a !== null && cal === null) need('календарь не посчитан', ['3_params.arrival', '3_params.activities']);
  const bottlenecksOut = main === null || cutoff === null ? null : safeSection('4_bottlenecks', refused, () => bottlenecks(ix, main, cutoff).map((b, i) => ({
    rank: i + 1, activity: b.activity, object_type: main, resource: null, kind: 'wait', load: b.load,
    evidence: `${(b.load * 100).toFixed(1)} % суммарного ожидания «${main}» (${b.totalH.toFixed(0)} ч, ${b.n} событий) до границы окна подбора`,
  })));
  // level 2 (+ service accounts)
  if (a === null) need(whySets, ['3_params.arrival', '3_params.activities', '3_params.capacities', '5_anomalies', '5_system_findings', '8_loops', '8_loops_unstable', ...(main !== null ? ['7_stability.loops'] : [])]);
  else if (!serviceOk) need(whyService, ['5_anomalies', '5_system_findings', '8_loops', '8_loops_unstable', '7_stability.loops']);
  const loopsPart = aSvc === null ? null : safeSection('8_loops', refused, () => {
    const lscan = loopScan(ix, aSvc.main, aSvc.resources, nonCase, aSvc.service);
    // a finding must repeat in an INDEPENDENT run on 80 % (seed 6)
    const run80 = runOf(m, ix, aSvc, nonCase, SAMPLE_SEED, 0.8, []);
    return { final: requireIn80(lscan.loops, lscan.unstable, run80.loops), run80 };
  });
  const an = aSvc === null ? null : safeSection('5_anomalies', refused, () => anomalyScan(ix, aSvc.main, aSvc.resources, nonCase, aSvc.service));
  if (aSvc !== null && an === null) need('сбой раздела 5_anomalies', ['5_system_findings']);
  if (aSvc !== null && loopsPart === null) need('сбой раздела 8_loops', ['8_loops_unstable', '7_stability.loops']);
  const arrival = a === null || cutoff === null || cal === null ? null : safeSection('3_params.arrival', refused, () => {
    const entry = entryType(indexLog(beforeLog(m, cutoff)), a.main, cutoff, undefined, nonCase);
    return { object_type: entry, interarrival_h: st(interarrivals(ix, entry, cutoff)), distribution: distributionCal(interarrivalSpans(ix, entry, cutoff), cal) };
  });
  const activities = a === null || cutoff === null || cal === null ? null : safeSection('3_params.activities', refused, () => types.filter((t) => !nonCase.has(t)).flatMap((t) => [...waitsBefore(ix, t, cutoff)].sort((x, y) => (x[0] < y[0] ? -1 : 1)).map(([activity, xs]) => ({
    object_type: t, activity, wait_before_h: st(xs.map((x) => x.h)), distribution: distributionCal(xs, cal),
  }))));
  const capacities = a === null ? null : safeSection('3_params.capacities', refused, () => a.resources.map((t) => ({ resource: t, count: ix.withEvents.get(t)!.length })));
  // 7_stability: the indicators are level 1; loops in the conclusions are level 2 + service accounts
  const stability = main === null ? null : safeSection('7_stability', refused, () => {
    const one = (seed: number, fraction: number) => {
      const six = fraction === 1 ? ix : indexLog(sampleLog(m, main, fraction, seed));
      const r = replay(six, main, seed);
      const b = bottlenecks(six, main, cutoffOf(six, FIT_FRACTION));
      return { seed, sample_fraction: fraction, metrics: { main_cycle_p50_h: r.cycle_time_h.p50, main_cycle_p90_h: r.cycle_time_h.p90, throughput_per_week: r.throughput_per_week, wip: r.wip }, conclusions: { bottleneck_top1: b[0]?.activity ?? null, loops: null as string[] | null } };
    };
    if (loopsPart !== null && aSvc !== null) return { runs: [...SEEDS.map((s) => runOf(m, ix, aSvc, nonCase, s, 1, loopsPart.final.loops).run), loopsPart.run80.run] };
    return { runs: [...SEEDS.map((s) => one(s, 1)), one(SAMPLE_SEED, 0.8)] };
  });
  // people: by the resource attribute — level 0 (service accounts — if confirmed); performer objects — level 2
  const peopleOut = safeSection('8_people', refused, () => {
    const cands = { resource_type_candidates: resCands, non_case_type_candidates: ncCands };
    if (hasActorAttr(ix)) {
      const p = people(ix, main ?? '', service, sets?.resources ?? []);
      if (!serviceOk) refused.push({ section: '8_people.service_accounts', reason: whyService });
      return { ...p, service_accounts: serviceOk ? p.service_accounts : null, ...cands };
    }
    if (a === null) {
      need(whySets, ['8_people']);
      return { resources: null, rare_resources: null, matrix: null, service_accounts: null, ...cands, ...NEEDS };
    }
    return { ...people(ix, a.main, a.service, a.resources), ...cands };
  });
  const replayOut = safeSection('6_replay', refused, () => ({ note: REPLAY_NOTE, per_type: Object.fromEntries(types.map((t) => [t, replay(ix, t, SEEDS[0]!)])) }));
  const importOut = safeSection('1_import', refused, () => ({
    n_events: m.events.length, n_objects: m.objects.length,
    n_event_types: m.eventTypes.length, n_object_types: m.objectTypes.length,
    n_e2o: report.e2o, n_o2o: report.o2o, n_e2o_dangling: report.e2oDangling, n_o2o_dangling: report.o2oDangling,
    events_per_type: count(m.events.map((e) => e.type)), objects_per_type: count(m.objects.map((o) => o.type)),
    missing_values: report.missingValues, dangling_examples: report.danglingExamples,
    coerced_values: report.coercedValues, type_mismatch_values: report.typeMismatchValues,
    undeclared_attributes: report.undeclaredAttributes, type_examples: report.typeExamples, times_without_zone: report.timesWithoutZone,
    dropped: report.dropped, dropped_examples: report.droppedExamples, implicit_types: report.implicitTypes,
    case_clash_types: report.caseClashTypes,
  }));
  const needsBlock = a === null ? { ...NEEDS, ...(noFile ? {} : { reason: main === null ? whyMain : whySets }) } : {};
  // analyst_status is ONLY about the decisions; an internal failure of a section goes to refused and does not change the status
  const status = inputErrors.length > 0 ? 'partial' : chk.status;
  return {
    schema_version: '1.1', log: meta.log,
    tool: { name: 'ops-architect', version: '0.0.0', commit: meta.commit },
    run: {
      seed: SEEDS[0], sample_fraction: 1.0, input_file: meta.input,
      analyst: a === null ? null : { main_object_type: a.main, resource_types: a.resources, non_case_types: a.nonCase, service_accounts: serviceOk ? a.service : null },
    },
    time_unit: 'hours',
    input_check: { analyst_status: status, errors, warnings: [...importWarnings(report), ...chk.warnings], refused },
    '1_import': importOut,
    '2_map': { main_object_type: main, ...(mapCommon ?? {}), main_object_type_candidates: mainCands },
    '3_params': { fit_window: fitWindow, arrival, activities, capacities, calendar: cal, ...needsBlock },
    '4_bottlenecks': bottlenecksOut,
    '5_anomalies': an?.anomalies ?? null,
    '5_system_findings': an?.system ?? null,
    '6_replay': replayOut,
    '7_stability': stability,
    '8_people': peopleOut,
    '8_loops': loopsPart?.final.loops ?? null,
    '8_loops_unstable': loopsPart?.final.unstable ?? null,
    ...(a === null ? { requires_confirmation: needsBlock } : {}),
  };
}
