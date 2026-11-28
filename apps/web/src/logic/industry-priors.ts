/**
 * INDUSTRY PRIORS (gate: ≥ 3 cases in the industry; a prior is always weaker than a measurement).
 *
 * What this is. From the calibrated models of cases in one industry — the distribution of a number across cases: the
 * service time of a step of a given TYPE, its spread cv, patience, the share of an exit of a given type (no-show,
 * rework…), the arrival spread. An unmeasured number of a new model in the same industry gets a range (min–max across
 * cases) instead of a bare assumption.
 *
 * Rules (all enforced in code, with a refusal and a reason):
 *   • STEP TYPE is an explicit human label: `business[<step>].stepType` / `business[<step>].routeTypes[<target>]` in
 *     the model, or `stepTypes` / `routeTypes` in the case card. Without a label a number does not enter the priors.
 *     No guessing by name.
 *   • GATE: an industry prior exists only with ≥ `PRIORS_CONFIG.minCases` REAL cases in that industry. A synthetic
 *     case (`origin: 'synthetic'`) is not a measurement and does not count towards the gate. Otherwise the refusal is
 *     "the industry has N cases out of 3". `allowSynthetic` is only for demonstrating the mechanism: everything it
 *     produces is labelled "SYNTHETIC — not a prior".
 *   • Per number: only the cases' MEASUREMENTS enter the range (the "measured" mark or a log); the cases' assumptions
 *     do not (otherwise the prior would retell someone else's guesses). Measurements in fewer than `minMeasuredCases`
 *     cases — refusal for that number.
 *   • Each case has one vote (the median of its steps of that type): a case with five doctors does not outweigh a
 *     case with one.
 *   • Range = [min, max] of the values across cases. Under the assumption "the cases and the new business come from
 *     one industry and are exchangeable", the next business falls into this range with probability (N − 1)/(N + 1)
 *     (order statistics): 50 % for N = 3. It is labelled accordingly: the prior range is the spread BETWEEN
 *     businesses, not knowledge about this client.
 *   • A PRIOR IS ALWAYS WEAKER THAN A MEASUREMENT: a number with the "measured" mark, with a log estimate or confirmed
 *     is not touched; a number "from an interview" with the client and a number with its own range are not touched
 *     either (they are statements about THIS business). A prior lands only on "assumed" / "not set" / unmarked numbers
 *     without their own range. A measurement that arrives later overrides the prior (the "measured" mark → VOI treats
 *     the number as measured and `apply` no longer touches it).
 *   • The prior mark in the client's model contains no names of other cases — only the industry and the case count.
 *   • Time in the store is in minutes (the model unit is converted); if the model unit is unknown, time is not taken.
 *
 * Pure functions; files and the "not in the repository" gate live in `cli/ops-priors.ts`. The LLM computes nothing here.
 */
import type { SandboxNet } from './sandbox.js';
import { edgePathOf, paramValue, rangeProblem, setMark, withParam, type ParamMark } from './param-marks.js';
import { originOf } from './origin.js';
import { meaningOf, type TimeUnit } from '../contract/migrate.js';
import { PRIORS_CONFIG } from './priors-config.js';

export const PRIOR_CARD_KIND = 'ops-architect/prior-case';
export const PRIOR_STORE_KIND = 'ops-architect/industry-priors';
/** Start of the source text of a prior mark — VOI uses it to label the range as an industry prior. */
export const PRIOR_NOTE_PREFIX = 'приор отрасли';

export type CaseOrigin = 'real' | 'synthetic';
export type PriorParam = 'serviceMean' | 'serviceCv' | 'patienceMean' | 'route' | 'arrivalCv' | 'sourcePatience';
export const TIME_PARAMS: ReadonlySet<PriorParam> = new Set(['serviceMean', 'patienceMean', 'sourcePatience']);
export const PARAM_WORD: Record<PriorParam, string> = {
  serviceMean: 'время работы', serviceCv: 'разброс времени cv', patienceMean: 'терпение на шаге', route: 'доля выхода',
  arrivalCv: 'разброс прихода cv', sourcePatience: 'терпение клиента',
};
export const MIN_PER: Record<TimeUnit, number> = { minute: 1, hour: 60, day: 1440, week: 10080 };

/** industry and type id: lowercase letters (any alphabet), digits, "-", "_"; up to 40 characters. */
const TYPE_ID = /^[\p{Ll}\p{N}][\p{Ll}\p{N}_-]{0,39}$/u;
export const typeIdProblem = (s: unknown): string | null => (typeof s === 'string' && TYPE_ID.test(s) ? null : 'строчные буквы, цифры, «-» или «_», до 40 знаков');

/* ── case card ────────────────────────────────────────────────────────── */

export interface PriorCard {
  kind: typeof PRIOR_CARD_KIND;
  version: 1;
  /** case name — only for the owner's store; never appears in a client's model */
  caseId: string;
  industry: string;
  /** origin of the case data: synthetic cases do not count towards the gate */
  origin: CaseOrigin;
  /** path to the model (relative to the card) */
  model: string;
  stepTypes?: Record<string, string>;
  /** "A.to.B" → exit type */
  routeTypes?: Record<string, string>;
}

export function parseCard(text: string): PriorCard | string {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { return 'карточка кейса — не JSON'; }
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return 'карточка кейса — объект';
  const o = raw as Record<string, unknown>;
  if (o['kind'] !== PRIOR_CARD_KIND) return `карточка кейса: kind «${PRIOR_CARD_KIND}»`;
  if (o['version'] !== 1) return 'карточка кейса: version 1';
  if (typeof o['caseId'] !== 'string' || o['caseId'].trim() === '' || o['caseId'].length > 80) return 'карточка кейса: caseId — строка до 80 знаков';
  const ind = typeIdProblem(o['industry']);
  if (ind !== null) return `карточка кейса: industry — ${ind}`;
  if (o['origin'] !== 'real' && o['origin'] !== 'synthetic') return 'карточка кейса: origin — «real» (данные клиента) или «synthetic» (синтетика, в гейт не идёт)';
  if (typeof o['model'] !== 'string' || o['model'] === '') return 'карточка кейса: model — путь к модели';
  for (const k of ['stepTypes', 'routeTypes'] as const) {
    const m = o[k];
    if (m === undefined) continue;
    if (m === null || typeof m !== 'object' || Array.isArray(m)) return `карточка кейса: ${k} — объект`;
    for (const [id, t] of Object.entries(m)) { const p = typeIdProblem(t); if (p !== null) return `карточка кейса: ${k}["${id}"] — ${p}`; }
  }
  return o as unknown as PriorCard;
}

/* ── type labels ──────────────────────────────────────────────────────── */

export interface Labels { steps: Record<string, string>; routes: Record<string, string> }

/** Labels of the model (`business`) + the card. A conflict, an unknown step or a bad id is an error (not a silent skip). */
export function labelsOf(net: SandboxNet, card?: Pick<PriorCard, 'stepTypes' | 'routeTypes'>): Labels | { errors: string[] } {
  const errors: string[] = [];
  const steps: Record<string, string> = {};
  const routes: Record<string, string> = {};
  const ids = new Set(net.stations.map((s) => s.id));
  const put = (into: Record<string, string>, k: string, t: string, where: string): void => {
    const p = typeIdProblem(t);
    if (p !== null) { errors.push(`${where}: тип «${t}» — ${p}`); return; }
    if (into[k] !== undefined && into[k] !== t) { errors.push(`${where}: тип «${t}» спорит с «${into[k]}» — метка должна быть одна`); return; }
    into[k] = t;
  };
  for (const [id, b] of Object.entries(net.business ?? {})) {
    if (b.stepType !== undefined) {
      if (!ids.has(id)) errors.push(`business["${id}"].stepType: шага «${id}» в модели нет`);
      else put(steps, id, b.stepType, `business["${id}"].stepType`);
    }
    for (const [to, t] of Object.entries(b.routeTypes ?? {})) put(routes, `${id}.to.${to}`, t, `business["${id}"].routeTypes["${to}"]`);
  }
  for (const [id, t] of Object.entries(card?.stepTypes ?? {})) {
    if (!ids.has(id)) errors.push(`карточка: stepTypes — шага «${id}» в модели нет`);
    else put(steps, id, t, `карточка: stepTypes["${id}"]`);
  }
  for (const [p, t] of Object.entries(card?.routeTypes ?? {})) {
    if (edgePathOf(p) === null) errors.push(`карточка: routeTypes — «${p}» не путь выхода (нужно «A.to.B»)`);
    else put(routes, p, t, `карточка: routeTypes["${p}"]`);
  }
  for (const p of Object.keys(routes)) if (paramValue(net, p) === undefined) errors.push(`метка выхода «${p}»: такого выхода нет (или в эту цель ведут два ребра)`);
  return errors.length > 0 ? { errors } : { steps, routes };
}

export interface LabeledPath { path: string; key: string; param: PriorParam; type: string }

/** Model numbers that have a type: labelled steps (time, cv, own patience), labelled exits, arrivals. */
export function labeledPaths(net: SandboxNet, labels: Labels): LabeledPath[] {
  const out: LabeledPath[] = [];
  const add = (path: string, param: PriorParam, type: string): void => { out.push({ path, param, type, key: `${param}:${type}` }); };
  for (const st of net.stations) {
    const t = labels.steps[st.id];
    if (t === undefined) continue;
    add(`${st.id}.serviceMean`, 'serviceMean', t);
    add(`${st.id}.serviceCv`, 'serviceCv', t);
    if ((st.patienceMean ?? 0) > 0) add(`${st.id}.patienceMean`, 'patienceMean', t);
  }
  for (const [p, t] of Object.entries(labels.routes)) add(p, 'route', t);
  // arrivals: no type (one per model); with a profile λ(t) the arrival cv has no effect — it does not enter the prior
  if (net.source.profile === undefined) add('source.cv', 'arrivalCv', '*');
  if ((net.source.patienceMean ?? 0) > 0) add('source.patienceMean', 'sourcePatience', '*');
  return out;
}

export type PointBasis = 'measured' | 'interview' | 'assumed' | 'gap';

/** Where the number comes from: measured/log/confirmed → measured; otherwise whatever the mark says. */
export function basisOf(net: SandboxNet, path: string): PointBasis {
  const o = originOf(net, path);
  // a log in any form: a `provenance` estimate for this number or a "log" source on the mark (even when "assumed")
  if (o.tag === 'measured' || o.journal !== undefined || o.sources.some((s) => s.kind === 'log') || meaningOf(net, path).status === 'confirmed') return 'measured';
  if (o.tag === 'interview') return 'interview';
  if (o.tag === 'gap') return 'gap';
  return 'assumed';
}

/**
 * For BUILDING a prior the rule is stricter than for "does a prior override it". Only what the project itself calls
 * a measurement enters the range: the "measured" mark (not stale — `originOf` turns an edited number into "assumed"),
 * a confirmed number, a valid log estimate without a mark. A weak log under the "assumed" mark (`weakJournal`,
 * `--with-restored`) prevents a prior from overriding the number (`basisOf`), but does not enter someone else's prior
 * as a measurement either.
 */
export function countsAsMeasurement(net: SandboxNet, path: string): boolean {
  return originOf(net, path).tag === 'measured' || meaningOf(net, path).status === 'confirmed';
}

/* ── case points and the store ────────────────────────────────────────── */

export interface CasePoint { key: string; value: number; basis: Exclude<PointBasis, 'gap'>; path: string }

export interface StoreCase { caseId: string; industry: string; origin: CaseOrigin; points: CasePoint[]; skipped: Array<{ path: string; why: string }> }

/** Numbers of a case by label; time → minutes. "Not set" is not a number of the case. */
export function casePoints(net: SandboxNet, unit: TimeUnit | null, labels: Labels): { points: CasePoint[]; skipped: Array<{ path: string; why: string }> } {
  const points: CasePoint[] = [];
  const skipped: Array<{ path: string; why: string }> = [];
  for (const lp of labeledPaths(net, labels)) {
    const v = paramValue(net, lp.path);
    if (v === undefined || !Number.isFinite(v)) { skipped.push({ path: lp.path, why: 'числа нет' }); continue; }
    const b0 = basisOf(net, lp.path);
    if (b0 === 'gap') { skipped.push({ path: lp.path, why: 'не задано (заглушка) — не число кейса' }); continue; }
    let value = v;
    if (TIME_PARAMS.has(lp.param)) {
      if (unit === null) { skipped.push({ path: lp.path, why: 'единица времени модели не записана — время в приор не берётся' }); continue; }
      value = v * MIN_PER[unit];
    }
    const b: CasePoint['basis'] = countsAsMeasurement(net, lp.path) ? 'measured' : b0 === 'interview' ? 'interview' : 'assumed';
    points.push({ key: lp.key, value, basis: b, path: lp.path });
  }
  return { points, skipped };
}

export interface PriorStore {
  kind: typeof PRIOR_STORE_KIND;
  version: 1;
  /** true — aggregates only, without case names and paths (such a file may be kept anywhere) */
  aggregated: boolean;
  cases?: StoreCase[];
  industries?: Record<string, AggIndustry>;
}

export interface AggParam {
  /** case medians (measurements), ascending — without names */
  real: number[];
  synthetic: number[];
  /** cases where the number exists but is not a measurement (assumption/interview) — they do not enter the range */
  notMeasured: { real: number; synthetic: number };
}
export interface AggIndustry { cases: { real: number; synthetic: number }; params: Record<string, AggParam> }

const median = (xs: readonly number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 === 1 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};

/** Aggregate by industry: a case is one vote (the median of its measurements per key). */
export function aggregate(cases: readonly StoreCase[]): Record<string, AggIndustry> {
  // an id like "constructor" / "__proto__" must not hit the prototype — use prototype-less dictionaries
  const out: Record<string, AggIndustry> = Object.create(null) as Record<string, AggIndustry>;
  for (const c of cases) {
    const ind = (out[c.industry] ??= { cases: { real: 0, synthetic: 0 }, params: Object.create(null) as Record<string, AggParam> });
    ind.cases[c.origin]++;
    const byKey = new Map<string, { m: number[]; other: number }>();
    for (const p of c.points) {
      const e = byKey.get(p.key) ?? { m: [], other: 0 };
      if (p.basis === 'measured') e.m.push(p.value); else e.other++;
      byKey.set(p.key, e);
    }
    for (const [k, e] of byKey) {
      const a = (ind.params[k] ??= { real: [], synthetic: [], notMeasured: { real: 0, synthetic: 0 } });
      if (e.m.length > 0) a[c.origin].push(median(e.m)); else a.notMeasured[c.origin]++;
    }
  }
  for (const ind of Object.values(out)) for (const a of Object.values(ind.params)) { a.real.sort((x, y) => x - y); a.synthetic.sort((x, y) => x - y); }
  return out;
}

export function storeAggregate(store: PriorStore): Record<string, AggIndustry> {
  if (!store.aggregated) return aggregate(store.cases ?? []);
  const out: Record<string, AggIndustry> = Object.create(null) as Record<string, AggIndustry>;
  for (const [k, v] of Object.entries(store.industries ?? {})) out[k] = { cases: v.cases, params: Object.assign(Object.create(null) as Record<string, AggParam>, v.params) };
  return out;
}

const isCount = (x: unknown): x is number => Number.isInteger(x) && (x as number) >= 0;
const sortedFinite = (x: unknown): boolean => Array.isArray(x) && x.every((v, i) => typeof v === 'number' && Number.isFinite(v) && (i === 0 || (x[i - 1] as number) <= v));

/**
 * The aggregate is checked for internal consistency (otherwise "3 cases" with 8 numbers in the range would be
 * labelled "8 cases"). A wholesale forgery (invented cases) cannot be detected from the file — the store is a trusted
 * file of the owner; the report says so. null — valid.
 */
export function aggProblem(industries: unknown): string | null {
  if (industries === null || typeof industries !== 'object' || Array.isArray(industries)) return 'industries — объект';
  for (const [ind, v0] of Object.entries(industries)) {
    const v = v0 as Partial<AggIndustry> | null;
    if (typeIdProblem(ind) !== null) return `отрасль «${ind}»: ${typeIdProblem(ind)}`;
    if (v === null || typeof v !== 'object' || v.cases === null || typeof v.cases !== 'object' || !isCount(v.cases.real) || !isCount(v.cases.synthetic)) return `«${ind}»: cases {real, synthetic} — целые ≥ 0`;
    if (v.params === null || typeof v.params !== 'object') return `«${ind}»: params — объект`;
    for (const [k, a0] of Object.entries(v.params)) {
      const a = a0 as Partial<AggParam> | null;
      if (a === null || typeof a !== 'object' || !sortedFinite(a.real) || !sortedFinite(a.synthetic) || a.notMeasured === undefined || !isCount(a.notMeasured.real) || !isCount(a.notMeasured.synthetic)) return `«${ind}» / «${k}»: real/synthetic — числа по возрастанию, notMeasured — целые`;
      if (a.real!.length + a.notMeasured.real > v.cases.real || a.synthetic!.length + a.notMeasured.synthetic > v.cases.synthetic) return `«${ind}» / «${k}»: чисел больше, чем кейсов (${v.cases.real} реальных, ${v.cases.synthetic} синтетических) — агрегат несогласован`;
    }
  }
  return null;
}

export function parseStore(text: string): PriorStore | string {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { return 'хранилище приоров — не JSON'; }
  const o = raw as Partial<PriorStore> | null;
  if (o === null || typeof o !== 'object' || o.kind !== PRIOR_STORE_KIND || o.version !== 1) return `хранилище приоров: kind «${PRIOR_STORE_KIND}», version 1`;
  if (o.aggregated === true ? (o.industries === null || typeof o.industries !== 'object') : !Array.isArray(o.cases)) return 'хранилище приоров: нет cases (полное) или industries (агрегат)';
  if (o.aggregated === true) { const why = aggProblem(o.industries); if (why !== null) return `хранилище приоров: ${why}`; }
  else {
    for (const c of o.cases as unknown[]) {
      const x = c as Partial<StoreCase> | null;
      if (x === null || typeof x !== 'object' || typeof x.caseId !== 'string' || typeIdProblem(x.industry) !== null || (x.origin !== 'real' && x.origin !== 'synthetic') || !Array.isArray(x.points)
        || !x.points.every((p) => p !== null && typeof p === 'object' && typeof p.key === 'string' && typeof p.value === 'number' && Number.isFinite(p.value) && (p.basis === 'measured' || p.basis === 'interview' || p.basis === 'assumed'))) return 'хранилище приоров: кейс без caseId/industry/origin или с битыми точками';
    }
  }
  return o as PriorStore;
}

/* ── gate and the prior of a number ───────────────────────────────────── */

export interface PriorsCfg { minCases: number; minMeasuredCases: number; allowSynthetic: boolean }
export const priorsCfg = (over: Partial<PriorsCfg> = {}): PriorsCfg => ({ minCases: PRIORS_CONFIG.minCases, minMeasuredCases: PRIORS_CONFIG.minMeasuredCases, allowSynthetic: false, ...over });

export interface GateResult { ok: boolean; industry: string; real: number; synthetic: number; counted: number; need: number; synthetic_used: boolean; why: string }

/** GATE: real cases in the industry ≥ the threshold. Synthetic ones only with allowSynthetic and with a label. */
export function industryGate(agg: Record<string, AggIndustry>, industry: string, cfg: PriorsCfg): GateResult {
  const c = agg[industry]?.cases ?? { real: 0, synthetic: 0 };
  const counted = c.real + (cfg.allowSynthetic ? c.synthetic : 0);
  const ok = counted >= cfg.minCases;
  const synthWord = c.synthetic > 0 ? (cfg.allowSynthetic ? `, из них синтетических ${c.synthetic} (СИНТЕТИКА — не замер, показ механизма)` : `; синтетических ${c.synthetic} — не засчитываются (синтетика — не замер)`) : '';
  const why = ok
    ? `гейт выполнен: в отрасли «${industry}» ${counted} кейсов из ${cfg.minCases}${synthWord}`
    : `в отрасли «${industry}» ${c.real} кейсов из ${cfg.minCases}${synthWord} — приор отрасли не применяю`;
  return { ok, industry, real: c.real, synthetic: c.synthetic, counted, need: cfg.minCases, synthetic_used: cfg.allowSynthetic && c.synthetic > 0, why };
}

export interface Prior { lo: number; hi: number; likely: number; n: number; coverage: number; synthetic: boolean }

/** Prior range for a key (in store units: time in minutes). A refusal comes with a reason. */
export function priorFor(agg: Record<string, AggIndustry>, industry: string, key: string, cfg: PriorsCfg): Prior | { refused: string } {
  const g = industryGate(agg, industry, cfg);
  if (!g.ok) return { refused: g.why };
  const a = agg[industry]!.params[key];
  const vals = [...(a?.real ?? []), ...(cfg.allowSynthetic ? (a?.synthetic ?? []) : [])].sort((x, y) => x - y);
  const notM = (a?.notMeasured.real ?? 0) + (cfg.allowSynthetic ? (a?.notMeasured.synthetic ?? 0) : 0);
  if (vals.length < cfg.minMeasuredCases) {
    return { refused: `«${key}»: замер есть в ${vals.length} кейсах из ${cfg.minMeasuredCases}${notM > 0 ? ` (ещё в ${notM} — допущение, в приор не идёт)` : ''}` };
  }
  const lo = vals[0]!; const hi = vals[vals.length - 1]!;
  if (!(hi > lo)) return { refused: `«${key}»: все ${vals.length} кейсов дали одно число — вилка-точка, разброса между бизнесами не видно` };
  const n = vals.length;
  return { lo, hi, likely: median(vals), n, coverage: (n - 1) / (n + 1), synthetic: g.synthetic_used }; // if synthetic cases opened the gate, the result is flagged even when the range itself comes from real cases
}

/* ── applying to a new model ──────────────────────────────────────────── */

export type ApplyStatus = 'applied' | 'measured' | 'interview' | 'own-range' | 'refused' | 'dead';
export interface ApplyItem { path: string; key: string; status: ApplyStatus; why: string; value?: number; lo?: number; hi?: number; was?: number; n?: number }

const sig = (x: number): number => +x.toPrecision(4);

export function priorNote(industry: string, p: Prior, loM: number, hiM: number, likelyM: number): string {
  return `${PRIOR_NOTE_PREFIX} «${industry}», ${p.n} кейсов${p.synthetic ? ' (СИНТЕТИКА — не замер)' : ''}: ${sig(loM)}–${sig(hiM)}, медиана ${sig(likelyM)}; следующий бизнес в вилке ≈ ${Math.round(p.coverage * 100)} %`;
}

/** The mark is an industry prior (not a measurement): detected by the source text that only `applyPriors` writes. */
export function isPriorMark(m: ParamMark | undefined): boolean {
  return m !== undefined && m.tag !== 'measured' && typeof m.source === 'string' && m.source.startsWith(PRIOR_NOTE_PREFIX);
}

/**
 * Applies the industry prior to the unmeasured numbers of a model. If the gate is not met, no number is touched (all
 * are `refused` with the gate reason). Measured/log/interview/own-range numbers are not touched. "Not set" gets the
 * prior median; the others keep their number and get the prior range (if the number lies outside the range, the range
 * is widened to include it, with a note).
 */
export function applyPriors(net: SandboxNet, unit: TimeUnit | null, labels: Labels, agg: Record<string, AggIndustry>, industry: string, cfg: PriorsCfg): { net: SandboxNet; items: ApplyItem[]; gate: GateResult } {
  const gate = industryGate(agg, industry, cfg);
  const items: ApplyItem[] = [];
  let out = net;
  for (const lp of labeledPaths(net, labels)) {
    const v = paramValue(out, lp.path);
    const base = { path: lp.path, key: lp.key };
    if (v === undefined || !Number.isFinite(v)) { items.push({ ...base, status: 'refused', why: 'числа нет' }); continue; }
    const b = basisOf(out, lp.path);
    if (b === 'measured') { items.push({ ...base, status: 'measured', why: 'замер/журнал перекрывает приор — число не тронуто', value: v }); continue; }
    if (b === 'interview') { items.push({ ...base, status: 'interview', why: 'число из интервью этого бизнеса — приор не подставлен (задайте вилку сами)', value: v }); continue; }
    const mark = out.params?.[lp.path];
    // the number was edited after a measurement — do not overwrite the measurement trail with a prior, let a human sort it out
    // (only for a former measurement/log: an edited assumption is an ordinary assumption)
    const stale = mark?.tag === 'measured' || (mark?.sources ?? []).some((s) => s.kind === 'log') ? originOf(out, lp.path).staleNote : undefined;
    if (stale !== undefined) { items.push({ ...base, status: 'refused', why: `${stale} — приор не подставлен, сначала разберитесь с замером`, value: v }); continue; }
    if (mark?.lo !== undefined && mark.hi !== undefined && !isPriorMark(mark)) { items.push({ ...base, status: 'own-range', why: 'у числа своя вилка — приор её не заменяет', value: v }); continue; }
    // the gate is checked inside priorFor (same reason text); a separate check here would be redundant
    const p = priorFor(agg, industry, lp.key, cfg);
    if ('refused' in p) { items.push({ ...base, status: 'refused', why: p.refused, value: v }); continue; }
    if (TIME_PARAMS.has(lp.param) && unit === null) { items.push({ ...base, status: 'refused', why: 'единица времени модели не записана — время приора (минуты) не перевести', value: v }); continue; }
    const k = TIME_PARAMS.has(lp.param) ? 1 / MIN_PER[unit!] : 1;
    const likely = sig(p.likely * k);
    let lo = sig(p.lo * k); let hi = sig(p.hi * k);
    // an exit share is never shifted — a shift would reshape the neighbouring exits (and their measurements); a "not set"
    // share only gets the prior range, the number stays as it is
    const gap = b === 'gap' && lp.param !== 'route';
    const value = gap ? likely : v;
    let why = gap ? `не задано → медиана приора ${likely}` : b === 'gap' ? 'не задано (доля выхода): вилка приора, число не сдвинуто — сдвиг перекроил бы соседние выходы' : 'допущение → вилка приора';
    if (value < lo || value > hi) { why += `; число ${value} вне вилки отрасли ${lo}–${hi} — вилка расширена до него (проверьте допущение)`; lo = Math.min(lo, value); hi = Math.max(hi, value); }
    const { lo: _l, hi: _h, source: _s, at, ...rest } = mark ?? { tag: 'assumed' as const };
    // "not set" gets a new number — the previous `at` refers to the old number; an assumption keeps its number, so `at` stays
    const next: ParamMark = { ...rest, ...(!gap && at !== undefined ? { at } : {}), tag: 'assumed', source: priorNote(industry, p, lo, hi, likely), lo, hi };
    const rp = rangeProblem(out, lp.path, next);
    if (rp !== null) { items.push({ ...base, status: 'dead', why: rp, value: v }); continue; }
    try {
      let n2 = gap ? withParam(out, lp.path, value) : out;
      withParam(n2, lp.path, lo); withParam(n2, lp.path, hi);
      n2 = setMark(n2, lp.path, next);
      out = n2;
    } catch (e) { items.push({ ...base, status: 'refused', why: e instanceof Error ? e.message : String(e), value: v }); continue; }
    items.push({ ...base, status: 'applied', why, value, lo, hi, n: p.n, ...(gap ? { was: v } : {}) });
  }
  return { net: out, items, gate };
}
