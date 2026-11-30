/**
 * ONE PAGE FOR THE OWNER of the client business (`ops report --onepager`).
 *
 * Not to be confused with the panel report (`onepager.ts`): that one is for the analyst (seed, loops, codes, "where the numbers
 * come from"). Here the language is the owner's and the tool is a black box: no formulas, no distribution names, no parameters,
 * no seeds, no internal codes or method names. Four questions:
 *   1. What hurts — where customers, money and time are lost (run numbers, each with limits over replications);
 *   2. What is proposed — variants with an honest verdict "distinguishable / material", limits of the difference, money;
 *   3. What it rests on — which numbers are assumptions and what to measure first (the `measureFirst` order: first the numbers
 *      that flip the conclusion — value of information; then by tornado range × source weight);
 *   4. What we will check — a forecast for the window (per week) that is compared with the log of the next period.
 *
 * Numbers come ONLY from the run/comparison (the LLM computes nothing). The interval is a 95 % t-CI over replications; where there is none, this is said.
 * People → roles (`roleAliases`): the department-based role, "AI assistant", "Contractor", otherwise "Employee N" (the output strings are Russian).
 * Before output every line passes the leak filter (`ownerLeaks`): a line with an internal identifier, a name
 * from the model or a stop-list term is REMOVED from the page (and reported to the analyst in the envelope), not printed.
 */
import { confidenceIntervalT } from '@ops/analytic';
import type { RunResult } from '@ops/core';
import type { SandboxNet } from './sandbox.js';
import { approvalOwner } from './approval.js';
import { meetingOwner } from './meeting.js';
import { lostCount, lossMoneyOfRun, lossPricesOf, type EconomicsLossPriceSpec } from './losses.js';
import { extraParamOf, edgePathOf, PRICE_WORD } from './param-marks.js';
import type { Robustness } from './robustness.js';
import { VOI_TOO_CLOSE, type VoiReport } from './voi.js';
import { startsWithPair } from '@ops/core';
import type { SingleAssumption } from './single-assumption.js';
import { namesMatcher, replaceNames, type NameEntry } from './owner-names.js';
import type { MarkSource } from '../contract/migrate.js';
import type { CompareMetricId, MaterialVerdict } from './scenarios.js';
import { HEADLINE_WAIT_MIN_OBS } from './precision.js';

/* ── an estimate with limits ──────────────────────────────────────────── */

/** Mean and 95 % limits over replications; `lo`/`hi` NaN — no limits (fewer than two replications). */
export interface Est { mean: number; lo: number; hi: number }

export function estOf(xs: readonly number[]): Est | null {
  const v = xs.filter((x) => Number.isFinite(x));
  if (v.length === 0) return null;
  const mean = v.reduce((a, b) => a + b, 0) / v.length;
  if (v.length < 2) return { mean, lo: NaN, hi: NaN };
  const ci = confidenceIntervalT(v);
  return { mean, lo: ci.lo, hi: ci.hi };
}

/* ── roles instead of names ───────────────────────────────────────────── */

const trim = (s: string | undefined): string => (s ?? '').trim();

/**
 * The alias of every pool person is their ROLE: an AI agent → "AI assistant", an external performer → "Contractor", a person
 * with a department → "employee of <department>" (if the department name contains nobody's name), otherwise "Employee N". Several people
 * of one department are numbered, and so are AI assistants and contractors. The order is as in the pool.
 */
export function roleAliases(net: SandboxNet): Map<string, string> {
  const people = net.resources ?? [];
  const nm = personMatcher(net);
  const dept = new Map((net.departments ?? []).map((d) => [d.id, trim(d.title)] as const));
  const base = people.map((p): string => {
    if (p.executorType === 'agent' || p.agent !== undefined) return 'ИИ-помощник';
    if (p.external !== undefined) return 'Подрядчик';
    const t = p.department !== undefined ? dept.get(p.department) ?? '' : '';
    if (t !== '' && !nm.has(t)) return t;
    return 'Сотрудник';
  });
  const count = new Map<string, number>();
  for (const b of base) count.set(b, (count.get(b) ?? 0) + 1);
  const seen = new Map<string, number>();
  const out = new Map<string, string>();
  people.forEach((p, i) => {
    const b = base[i]!;
    const k = (seen.get(b) ?? 0) + 1;
    seen.set(b, k);
    // a department is not always a role: with several people — a numbered employee with the department in brackets, a single one — "employee of <department>"
    const isDept = b !== 'Сотрудник' && b !== 'ИИ-помощник' && b !== 'Подрядчик';
    const many = count.get(b)! > 1;
    out.set(p.id, isDept ? (many ? `сотрудник ${k} («${b}»)` : `сотрудник «${b}»`) : many || b === 'Сотрудник' ? `${b} ${k}` : b);
  });
  return out;
}

const esc = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const wordRe = (w: string, flags = 'gu'): RegExp => new RegExp(`(?<![\\p{L}\\p{N}_])${esc(w)}(?![\\p{L}\\p{N}_])`, flags);

/** Step labels (what the owner sees as names) — people's names that coincide with them are not touched. */
const stepLabels = (net: SandboxNet): Set<string> => new Set(net.stations.map((s) => trim(s.label)).filter((l) => l !== ''));

/**
 * Text → without names: the label and id of every person become their role. Long labels go before short ones (a full name
 * before the first name), as a whole word. A label that coincides with a step name is not touched (it is a name of a step, not a person).
 */
/** Business words that are not a name by themselves: legal forms of counterparties. */
const LEGAL_FORMS = ['ООО', 'ИП', 'АО', 'ЗАО', 'ОАО', 'ПАО', 'НКО', 'LLC', 'Ltd', 'Inc', 'GmbH'];

/** Pool people → the name matcher (label + a contractor's counterparty); a person whose label equals a step name is not a name. */
export function personEntries(net: SandboxNet): NameEntry[] {
  const steps = stepLabels(net);
  return (net.resources ?? []).flatMap((p): NameEntry[] => {
    const l = trim(p.label);
    const party = trim(p.external?.party);
    const label = l.length >= 2 && !steps.has(l) ? l : '';
    if (label === '' && party.length < 2) return [];
    return [{ key: p.id, label: label !== '' ? label : party, ...(label !== '' && party.length >= 2 ? { extra: [party] } : {}) }];
  });
}
const commonOf = (net: SandboxNet): string[] => [...stepLabels(net), ...LEGAL_FORMS];
export function personMatcher(net: SandboxNet): ReturnType<typeof namesMatcher> {
  return namesMatcher(personEntries(net), commonOf(net));
}

/**
 * Text → without names: a person's name — by the words of the label (case forms, the surname alone, initials, Latin script, inside another name;
 * `owner-names.ts`) and a contractor's counterparty → the role; a person's id — as a whole word. A label that coincides with a step name
 * is not touched (it is a name of a step, not a person).
 */
export function roleAnonymizer(net: SandboxNet): (t: string) => string {
  const alias = roleAliases(net);
  const steps = stepLabels(net);
  const nm = personMatcher(net);
  const ids: Array<[RegExp, string, number]> = [];
  for (const p of net.resources ?? []) if (p.id.length >= 2 && !steps.has(p.id)) ids.push([wordRe(p.id), alias.get(p.id)!, p.id.length]);
  ids.sort((a, b) => b[2] - a[2]);
  // an id that coincides with an ordinary word is not replaced inside business labels (steps, departments)
  const caps = [...steps, ...(net.departments ?? []).map((d) => trim(d.title))].filter((c) => c.length >= 2);
  const byIds = (s: string): string => ids.reduce((acc, [re, to]) => acc.replace(re, to), s);
  const outsideCaps = (s: string): string => {
    for (const c of caps) { const i = s.indexOf(c); if (i >= 0) return outsideCaps(s.slice(0, i)) + c + outsideCaps(s.slice(i + c.length)); }
    return byIds(s);
  };
  return (t: string): string => outsideCaps(replaceNames(t, nm.spans(t), (k) => alias.get(k)!));
}

/** Lever hours in words: daily spans like "12–21"; hours of the week (without `daily`, > 24) — null (cannot be put in words). */
function leverHours(hours: ReadonlyArray<readonly [number, number]> | undefined, daily: boolean | undefined): string | null | undefined {
  if (hours === undefined || hours.length === 0) return undefined;
  if (daily !== true && hours.some(([a, b]) => a < 0 || b > 24)) return null;
  return hours.map(([a, b]) => `${num(a)}–${num(b)}`).join(', ');
}

/**
 * The name of a lever variant when its label contains a person (after anonymization such a label
 * becomes unreadable). The name is then built from the lever's ACTION:
 * a shift → "<group>: смена 12–21", on-call duty → "<group>: на вызове 12–21", hiring → "<group>: ещё сотрудник 9–18"; the group is the person's
 * department (if the department name contains no names), otherwise their role. null — the label has no people (leave as is) or the lever's
 * action cannot be put in words (then — the anonymized label).
 */
export function leverOwnerName(lever: { label?: string; ops?: ReadonlyArray<unknown> }, net: SandboxNet): string | null {
  const label = trim(lever.label);
  if (label !== '' && roleAnonymizer(net)(label) === label) return null;
  const people = net.resources ?? [];
  const nm = personMatcher(net);
  const alias = roleAliases(net);
  const group = (id: string): string | null => {
    const p = people.find((x) => x.id === id);
    if (p === undefined) return null;
    const t = trim((net.departments ?? []).find((d) => d.id === p.department)?.title);
    if (t !== '' && !nm.has(t)) return t;
    const a = alias.get(id)!;
    return a.charAt(0).toUpperCase() + a.slice(1);
  };
  const parts: string[] = [];
  for (const op of lever.ops ?? []) {
    const o = op as { resource?: string; hours?: Array<[number, number]>; daily?: boolean; mode?: string; hire?: { like: string; hours?: Array<[number, number]>; daily?: boolean } };
    let part: string | null = null;
    if (o.hire !== undefined) {
      const g = group(o.hire.like); const h = leverHours(o.hire.hours, o.hire.daily);
      if (g !== null && h !== null) part = `${g}: ещё сотрудник${h !== undefined ? ` ${h}` : ''}`;
    } else if (o.resource !== undefined) {
      const g = group(o.resource); const h = leverHours(o.hours, o.daily);
      if (g !== null && typeof h === 'string') part = `${g}: ${o.mode === 'onCall' ? 'на вызове' : 'смена'} ${h}`;
    }
    if (part === null) return null;
    if (!parts.includes(part)) parts.push(part);
  }
  return parts.length > 0 ? parts.join('; ') : null;
}

/* ── leak filter ──────────────────────────────────────────────────────── */

export interface Leak { kind: 'term' | 'id' | 'name'; what: string; match: string }

/**
 * The stop list of internals: method, distributions, run parameters, statistics, codes, number paths.
 * Case does not matter (except for codes); the order is for the message.
 */
export const OWNER_STOP: ReadonlyArray<readonly [string, RegExp]> = [
  ['сид', /(?<![\p{L}])(сид(а|е|у|ом|ы|ов)?|seed)(?![\p{L}])/iu],
  ['повторы прогона', /(?<![\p{L}])(реплик\p{L}*|replicat\p{L}*|повтор\p{L}*|прогон\p{L}*)/iu],
  ['окно прогона', /(?<![\p{L}])(прогрев\p{L}*|разгон\p{L}*|горизонт\p{L}*|warmup|horizon)/iu],
  ['методика', /(?<![\p{L}])(торнадо|tornado|VOI|EVPP?I|ценност\p{L}* информац|имитац|симуляц|монте.?карло|monte.?carlo|дискретно.?событ|теори\p{L}* очеред|литтл|кингман|kingman|M\/M)/iu],
  // "distribution" by itself is a business word (as in "order distribution"): distribution names are caught instead
  ['распределение', /(?<![\p{L}\p{N}])(логнорм|lognorm|гамма[- ]распред|gamma|вейбулл|weibull|эрланг|erlang|экспонен|пуассон|poisson|нормальн\p{L}* распределени|квантил|перцентил|p(50|90|95|99)(?![\p{L}\p{N}]))/iu],
  ['статистика', /(?<![\p{L}])(ДИ|t-ДИ|SE|CV)(?![\p{L}])|(?<![\p{L}])(доверительн|уилсон|wilson|бонферрони|стандартн\p{L}* отклон|дисперси|коэффициент\p{L}* вариаци)/iu],
  ['формула', /[λρμσΣ∫√∑]|(?<![<>!=])=(?!=)/u],
  ['модель', /(?<![\p{L}])(модел[ьияюе]\p{L}*|движ(ок|ка|ке|ком)(?!\p{L})|линтер\p{L}*|ед\. времени|единиц\p{L}* времени|nethash|хэш\p{L}*|sha-?\d+)/iu],
  ['код', /(?<![\p{L}\p{N}])(L\d{3}|E_[A-Z_]+|Б-\d+|W\d|U\d|П\d+)(?![\p{L}\p{N}])/u],
  ['путь числа', /(?<![\p{L}\p{N}_])[A-Za-z_][\w-]*\.[A-Za-z_][\w-]*/u],
  ['файл', /[\p{L}\p{N}_-]+\.(json|jsonl|csv|md|html)(?![\p{L}\p{N}])/iu],
  ['идентификатор', /(?<![\p{L}\p{N}_])[a-z]+[A-Z][A-Za-z]*(?![\p{L}\p{N}_])|(?<![\p{L}\p{N}_])[A-Za-z]+_[A-Za-z0-9_]+(?![\p{L}\p{N}_])/u],
];

export interface LeakCtx {
  /** names of people and external performers from the model */
  names: string[];
  /** internal ids (of steps, people, rules, nodes, departments, levers, types, resources) */
  ids: string[];
  /** business labels (steps, departments, the process, levers, variants; and their anonymized form) — the stop list does not touch them */
  shown?: string[];
  /** business words that are not a name by themselves in people's labels (step names, legal forms) */
  common?: string[];
}

/** What counts as a leak for these networks (the base + variants). */
export function leakContext(nets: readonly SandboxNet[], extraShown: readonly string[] = []): LeakCtx {
  const shown = new Set<string>();
  const names = new Set<string>();
  const ids = new Set<string>();
  const bizz = new Set<string>();
  const common = new Set<string>(LEGAL_FORMS);
  for (const n of nets) {
    const A = roleAnonymizer(n);
    const add = (x: string | undefined): void => { const t = trim(x); if (t !== '') { bizz.add(t); bizz.add(A(t)); } };
    for (const s of n.stations) { if (trim(s.label) !== '') shown.add(trim(s.label)); add(s.label); if (trim(s.label) !== '') common.add(trim(s.label)); }
    for (const d of n.departments ?? []) { if (trim(d.title) !== '') shown.add(trim(d.title)); add(d.title); }
    for (const l of n.levers ?? []) add(l.label);
    for (const c of n.source.classes ?? []) add((c as { label?: string }).label);
    for (const x of extraShown) add(x);
  }
  const shownText = [...shown].join('\n');
  for (const n of nets) {
    const steps = stepLabels(n);
    for (const p of n.resources ?? []) {
      const l = trim(p.label);
      if (l.length >= 2 && !steps.has(l)) names.add(l);
      const party = trim(p.external?.party);
      if (party.length >= 2) names.add(party);
    }
    const idList: Array<{ id: string }> = [
      ...n.stations, ...(n.resources ?? []), ...(n.rules ?? []), ...(n.forks ?? []), ...(n.joins ?? []), ...(n.transits ?? []),
      ...(n.departments ?? []), ...(n.levers ?? []), ...(n.source.classes ?? []), ...((n.assets ?? []) as Array<{ id: string }>),
    ];
    for (const { id } of idList) {
      const x = trim(id);
      // a number and a single Cyrillic letter are not identifiers; an id visible in a step or department name is already a name
      if (x === '' || /^\d+$/.test(x) || /^[\p{Script=Cyrillic}]$/u.test(x)) continue;
      if (wordRe(x, 'u').test(shownText)) continue;
      ids.add(x);
    }
  }
  return { names: [...names], ids: [...ids], shown: [...bizz].sort((a, b) => b.length - a.length), common: [...common] };
}

/** All leaks of a line: stop-list terms, internal ids (as a whole word), names of people from the model. */
/** Text without business labels (they are the customer's names, not subject to the stop list); length and positions are preserved. */
export function maskShown(text: string, shown: readonly string[] = []): string {
  let t = text;
  for (const x of shown) if (x.length >= 2) t = t.split(x).join(' '.repeat(x.length));
  return t;
}

const matcherCache = new WeakMap<LeakCtx, ReturnType<typeof namesMatcher>>();

/** All leaks of a line: stop-list terms and internal ids (outside business labels), people's names (everywhere, by words). */
export function ownerLeaks(text: string, ctx: LeakCtx): Leak[] {
  const out: Leak[] = [];
  const masked = maskShown(text, ctx.shown);
  for (const [what, re] of OWNER_STOP) {
    const m = re.exec(masked);
    if (m !== null) out.push({ kind: 'term', what, match: m[0] });
  }
  for (const id of ctx.ids) {
    const m = wordRe(id, 'u').exec(masked);
    if (m !== null) out.push({ kind: 'id', what: 'внутренний идентификатор', match: m[0] });
  }
  let nm = matcherCache.get(ctx);
  if (nm === undefined) { nm = namesMatcher(ctx.names.map((n) => ({ key: n, label: n })), ctx.common ?? []); matcherCache.set(ctx, nm); }
  for (const sp of nm.spans(text)) out.push({ kind: 'name', what: 'имя человека', match: text.slice(sp.start, sp.end) });
  return out;
}

/* ── the owner's words ────────────────────────────────────────────────── */

const ru = (x: number, digits: number): string => x.toLocaleString('ru-RU', { maximumFractionDigits: digits, minimumFractionDigits: 0 });
/** a number without tails: ≥ 10 — an integer, ≥ 1 — tenths, smaller — hundredths */
export function num(x: number): string {
  if (!Number.isFinite(x)) return 'нет данных';
  const a = Math.abs(x);
  const s = ru(a, a >= 10 ? 0 : a >= 1 ? 1 : 2);
  return x < 0 && s !== '0' ? `−${s}` : s;
}
const signed = (x: number, f: (v: number) => string): string => (x > 0 ? `+${f(x)}` : x < 0 ? `−${f(-x)}` : f(0));

/** A duration in hours → minutes / hours / days in words ("25 мин" / "3,5 ч" / "2,1 дн"). */
export function durationH(h: number): string {
  if (!Number.isFinite(h)) return 'нет данных';
  const a = Math.abs(h);
  const s = a < 1 ? `${ru(a * 60, 0)} мин` : a < 48 ? `${ru(a, a >= 10 ? 0 : 1)} ч` : `${ru(a / 24, 1)} дн`;
  return h < 0 ? `−${s}` : s;
}
const pct = (x: number): string => `${num(x * 100)}%`;

/** "≈ 25 мин (от 20 до 31 мин)"; without limits — "≈ 25 мин (точность не оценена)"; the limits coincide — "≈ 25 мин". */
export function estText(e: Est, f: (x: number) => string): string {
  const m = f(e.mean);
  if (!Number.isFinite(e.lo) || !Number.isFinite(e.hi)) return `≈ ${m} (точность не оценена)`;
  if (e.lo === e.hi && e.lo === e.mean) return `точно ${m}`;
  const lo = f(e.lo); const hi = f(e.hi);
  return lo === hi ? `≈ ${m} (разброс меньше точности округления)` : `≈ ${m} (от ${lo} до ${hi})`;
}

export type WaitCauseWord = 'offShift' | 'busy' | 'blocked' | 'asset';
const CAUSE_WORD: Record<WaitCauseWord, string> = {
  offShift: 'в эти часы на месте никого нет — дело в расписании, а не в нагрузке',
  busy: 'все заняты — не хватает рук в рабочие часы',
  blocked: 'готовое некуда передать — следующий участок не принимает',
  asset: 'люди свободны, не хватает места или оборудования',
};

const SOURCE_OWNER: Record<MarkSource, string> = {
  measurement: 'замер', log: 'по журналу', interview: 'со слов сотрудников', document: 'по документам',
  expert: 'оценка специалиста', assumed: 'допущение', unset: 'допущение, источник не указан',
};

/* ── page data ────────────────────────────────────────────────────────── */

export interface OwnerWait { where: string; wait: Est; cause: WaitCauseWord | null }

export interface OwnerOption {
  name: string;
  verdict: MaterialVerdict;
  base: number;
  diff: Est;
  /** the profit difference per week (over the window if the week is unknown); null — not estimated in money (`moneyWhy`) */
  money: Est | null;
  moneyWhy?: string;
  /** the price of the change per week — the customer's estimate (the lever), if known */
  costPerWeek?: number;
  /** the variant's payroll is above the base — the price of the change is already in the variant's money and is not subtracted a second time */
  costInModel?: boolean;
  /** the value of the indicator now and with the change — with limits over replications (no number without an interval) */
  now?: Est | null;
  after?: Est | null;
}

export interface OwnerMeasure { what: string; range: string | null; source: MarkSource; flips: boolean }

/** A number the CHOICE of a variant depends on (value of information, `logic/voi.ts`) — in words. */
export interface OwnerVoiItem {
  what: string;
  /** the current limits of the number in words; null — the unit is unknown */
  range: string | null;
  /** the number has no limits — we took them (an assumption) */
  assumed: boolean;
  /** where the choice switches: above ≈ X / below ≈ X and to which variant */
  flip: { side: 'больше' | 'меньше'; at: string | null; to: string } | null;
  /** this many observations are enough; null — see `nNote` */
  n: number | null;
  unit: string;
  nNote: 'too-close' | 'unknown' | null;
}

export interface OwnerVoi {
  /** what is more profitable with the current numbers */
  decision: string;
  /** stop: "measuring further does not pay off" and why; null — measuring is worthwhile (or it is not proven) */
  stop: 'nothing-changes' | 'small-loss' | 'nothing-left' | null;
  /** a caveat if "does not pay off" is not proven */
  caution: 'noisy' | 'capped' | 'joint-only' | null;
  items: OwnerVoiItem[];
}

export interface OwnerForecast { what: string; expect: string; until: string | null }

export interface OwnerData {
  title: string;
  date: string;
  /** hours in the time unit of the computation; null — unknown (durations are not converted) */
  hoursPerUnit: number | null;
  /** time units in a week; null — unknown */
  unitsPerWeek: number | null;
  currency: string | null;
  arrivalsPerWeek: Est | null;
  lost: { share: Est; perWeek: Est | null; abandoned: Est | null; rejected: Est | null; failed: Est | null } | null;
  lead: { p50: Est; p95: Est } | null;
  waits: OwnerWait[];
  /** the common cause of waiting over all places (a share ≥ 50 %) */
  mainCause: WaitCauseWord | null;
  /** the busiest place (label) — for hypotheses if there are no variants */
  busiest: string | null;
  lossMoney: { perWeek: Est; waitShare: Est; perWindow: boolean } | null;
  options: { metric: CompareMetricId; minEffectPct: number; base: string; rows: OwnerOption[]; precisionMet: boolean } | null;
  robustness: { holds: boolean; items: OwnerMeasure[]; unchecked: number; about: 'options' | 'pains' } | null;
  forecasts: OwnerForecast[];
  /** a forecast for the window from the same computation */
  window: { departures: Est | null; lost: Est | null; p95: Est | null; perWeek: boolean } | null;
  /** what to measure — by the DECISION (value of information); null/absent — the order by range (`robustness`) */
  voi?: OwnerVoi | null;
  /** why the value of information was not computed (in the owner's words) — then an honest note and the order by range */
  voiFallback?: string;
  /** the length of the computation window (in the time units of the computation) — for the variant's money "per week" */
  windowLen?: number;
  /** "rests on a single assumption" in the owner's words (`ownerSingle`); absent — no line */
  single?: string;
}

/** The comparison metric in the owner's words and the format of its value. */
export function metricOwner(m: CompareMetricId, d: Pick<OwnerData, 'hoursPerUnit' | 'unitsPerWeek' | 'currency'>, windowWeeks: number | null): { words: string; f: (x: number) => string; diffF: (x: number) => string } {
  const dur = (x: number): string => (d.hoursPerUnit === null ? `${num(x)} (в часах не выражено)` : durationH(x * d.hoursPerUnit));
  switch (m) {
    case 'leadMean': return { words: 'среднее время клиента от обращения до результата', f: dur, diffF: dur };
    case 'leadP95': return { words: 'время, за которое проходят 95 клиентов из 100', f: dur, diffF: dur };
    case 'appointment': return { words: 'ожидание сверх времени записи', f: dur, diffF: dur };
    case 'throughput': {
      const f = (x: number): string => (d.unitsPerWeek === null ? `${num(x)} за единицу времени` : `${num(x * d.unitsPerWeek)} в неделю`);
      return { words: 'сколько клиентов обслуживается', f, diffF: f };
    }
    case 'wip': return { words: 'сколько дел одновременно в работе', f: (x) => num(x), diffF: (x) => num(x) };
    case 'lossShare': return { words: 'доля потерянных клиентов', f: pct, diffF: (x) => `${num(x * 100)} п. п.` };
    case 'profit': {
      const cur = d.currency ?? '';
      const f = (x: number): string => (windowWeeks !== null && windowWeeks > 0 ? `${num(x / windowWeeks)} ${cur} в неделю` : `${num(x)} ${cur} за расчётный период`).replace(/\s+/g, ' ').trim();
      return { words: 'прибыль', f, diffF: f };
    }
  }
  // a metric by exit tag — a flow per week or a time, as for throughput / lead time
  if (m.startsWith('tag:') && m.endsWith(':time')) return { words: `время до выхода с меткой «${m.slice(4, -5)}»`, f: dur, diffF: dur };
  const fTag = (x: number): string => (d.unitsPerWeek === null ? `${num(x)} за единицу времени` : `${num(x * d.unitsPerWeek)} в неделю`);
  return { words: `сколько выходит с меткой «${m.slice(4)}»`, f: fTag, diffF: fTag };
}

const VERDICT_OWNER: Record<MaterialVerdict, string> = {
  better: 'лучше, чем сейчас: разница различима и существенна',
  worse: 'хуже, чем сейчас: разница различима и существенна',
  immaterial: 'разница различима, но несущественна',
  indistinguishable: 'неотличимо от того, что есть сейчас: разница в пределах случайного разброса',
  'not-run': 'оценить не удалось',
};

export interface OwnerSection { title: string; lines: string[] }

const HYPOTHESIS: Record<WaitCauseWord, (busiest: string | null) => string> = {
  offShift: () => 'сдвинуть смены под часы, когда приходят клиенты',
  busy: (b) => `добавить рук${b !== null ? ` на «${b}»` : ' на самом загруженном участке'}`,
  blocked: () => 'разгрузить участок, который не принимает готовое',
  asset: () => 'добавить место или оборудование, а не людей',
};

/** Page content: the owner's four questions. Numbers come from `d`; names and leaks are removed later (`ownerPage`). */
export function ownerSections(d: OwnerData): OwnerSection[] {
  const S: OwnerSection[] = [];
  const dur = (h: number): string => durationH(h * (d.hoursPerUnit ?? NaN));
  const per = (perWeek: boolean): string => (perWeek ? 'в неделю' : 'за расчётный период');

  // 1. What hurts
  const pain: string[] = [];
  if (d.lost !== null) {
    if (d.lost.share.mean > 0) {
      const parts = [
        ...(d.lost.abandoned !== null && d.lost.abandoned.mean > 0 ? [`уходят, не дождавшись, — ${estText(d.lost.abandoned, pct)}`] : []),
        ...(d.lost.rejected !== null && d.lost.rejected.mean > 0 ? [`не принимаются — ${estText(d.lost.rejected, pct)}`] : []),
        ...(d.lost.failed !== null && d.lost.failed.mean > 0 ? [`срываются, исчерпав попытки, — ${estText(d.lost.failed, pct)}`] : []),
      ];
      pain.push(`Теряете ${estText(d.lost.share, pct)} обращений${d.lost.perWeek !== null ? ` — это ${estText(d.lost.perWeek, num)} клиентов в неделю` : ''}${parts.length > 0 ? `: ${parts.join('; ')}` : ''}.`);
    } else {
      pain.push('Клиенты не теряются: в расчёте все обращения дошли до конца.');
    }
  }
  if (d.lossMoney !== null) {
    pain.push(`Потери в деньгах — ${estText(d.lossMoney.perWeek, (x) => `${num(x)} ${d.currency ?? ''}`.trim())} ${per(!d.lossMoney.perWindow)}${d.lossMoney.waitShare.mean >= 0.995 && !(d.lossMoney.waitShare.lo < 0.995) ? ': всё это — ожидание клиентов' : `: ожидание клиентов — ${estText(d.lossMoney.waitShare, pct)}, остальное — потерянные клиенты`}; посчитано по вашим ценам часа ожидания и потерянного клиента.`);
  } else {
    pain.push('В деньгах потери не оценены: цены часа ожидания и потерянного клиента не заданы.');
  }
  if (d.hoursPerUnit === null) {
    pain.push('Длительности не переведены в часы: в исходных данных не сказано, в чём измеряется время.');
  } else {
    d.waits.forEach((w, i) => {
      pain.push(`${i === 0 ? 'Дольше всего ждут' : 'Дальше —'} на «${w.where}»: ${estText(w.wait, dur)}${w.cause !== null ? ` — ${CAUSE_WORD[w.cause]}` : ''}.`);
    });
    if (d.lead !== null) pain.push(`Весь путь клиента: обычно ${estText(d.lead.p50, dur)}; 95 клиентов из 100 — не дольше ${estText(d.lead.p95, dur)}.`);
  }
  if (d.waits.length === 0 && d.hoursPerUnit !== null) pain.push('Заметных очередей нет: клиенты почти не ждут.');
  S.push({ title: 'Что болит', lines: pain });

  // 2. What is proposed
  const offer: string[] = [];
  if (d.options === null) {
    offer.push('Варианты изменений не сравнивались — оценённых предложений пока нет.');
    const hyp = d.mainCause !== null ? HYPOTHESIS[d.mainCause](d.busiest) : d.busiest !== null ? HYPOTHESIS.busy(d.busiest) : null;
    if (hyp !== null) offer.push(`С чего начать проверку (гипотеза, ещё не оценена): ${hyp}.`);
  } else {
    const mo = metricOwner(d.options.metric, d, windowWeeksOf(d));
    offer.push(`Сравнивали с тем, как сейчас, по показателю «${mo.words}»; существенной считаем разницу от ${num(d.options.minEffectPct)}% от нынешнего значения.`);
    for (const o of d.options.rows) {
      const lo = Number.isFinite(o.diff.lo) && Number.isFinite(o.diff.hi) ? ` (от ${signed(o.diff.lo, mo.diffF)} до ${signed(o.diff.hi, mo.diffF)})` : ' (точность не оценена)';
      const mf = metricOwner('profit', d, windowWeeksOf(d)).f;
      const money = o.money !== null
        ? ` Деньги: ${signed(o.money.mean, mf)}${Number.isFinite(o.money.lo) && Number.isFinite(o.money.hi) ? ` (от ${signed(o.money.lo, mf)} до ${signed(o.money.hi, mf)})` : ' (точность не оценена)'} к прибыли.`
        : ` Деньги: ${o.moneyWhy ?? 'не оценены'}.`;
      const cost = o.costPerWeek !== undefined ? ` Цена изменения — ${`${num(o.costPerWeek)} ${d.currency ?? ''}`.trim()} в неделю (ваша оценка).${paybackOwner(o, d)}` : '';
      const vals = o.now != null && o.after != null ? `Сейчас ${estText(o.now, mo.f)}, с изменением ${estText(o.after, mo.f)}: разница` : 'Разница';
      offer.push(`«${o.name}» — ${VERDICT_OWNER[o.verdict]}. ${vals} ${signed(o.diff.mean, mo.diffF)}${lo}.${money}${cost}`);
    }
    if (!d.options.precisionMet) offer.push('Оценка грубая: для уверенного вывода нужен расчёт на большем объёме.');
  }
  S.push({ title: 'Что предлагаем', lines: offer });

  // 3. What it rests on
  const hold: string[] = [];
  if (d.robustness === null) {
    hold.push('Устойчивость вывода не проверена: для проверки не хватило данных о пределах чисел.');
  } else {
    const about = d.robustness.about === 'options' ? 'Вывод о вариантах' : 'Картина потерь и ожидания';
    hold.push(d.robustness.holds
      ? `${about} не меняется, даже если допущения окажутся на краях названных пределов.`
      : `${about} зависит от допущений: часть из них в своих пределах может его изменить.`);
    if (d.single !== undefined) hold.push(d.single);
    const items = d.robustness.items.slice(0, 3); // not printed with voi (the branch below)
    if (d.voi != null) hold.push(...voiLines(d.voi));
    else if (items.length > 0) {
      hold.push(`Замерить первым: ${items[0]!.what}.`);
      items.forEach((m, i) => hold.push(`${i + 1}. ${m.what}${m.range !== null ? ` — сейчас от ${m.range}` : ''}; источник: ${SOURCE_OWNER[m.source]}${m.flips ? '; может изменить вывод' : ''}.`));
    } else {
      hold.push('Допущений, которые заметно двигают итог, не найдено.');
    }
    if (d.voi == null && d.voiFallback !== undefined) hold.push(`Что замерить первым — здесь по тому, насколько число двигает итог; проверить, меняет ли оно выбор варианта, не удалось: ${d.voiFallback}.`);
    if (d.robustness.unchecked > 0) hold.push(`Ещё ${num(d.robustness.unchecked)} чисел взяты без пределов — их стоит подтвердить данными.`);
  }
  S.push({ title: 'На чём держится', lines: hold });

  // 4. What we will check
  const check: string[] = [];
  if (d.window !== null) {
    const p = per(d.window.perWeek);
    const w: string[] = [];
    if (d.window.departures !== null) w.push(`обслужим ${estText(d.window.departures, num)} клиентов`);
    if (d.window.lost !== null) w.push(`потеряем ${estText(d.window.lost, num)}`);
    if (d.window.p95 !== null && d.hoursPerUnit !== null) w.push(`95 клиентов из 100 пройдут не дольше чем за ${estText(d.window.p95, dur)}`);
    if (w.length > 0) check.push(`Прогноз ${p}: ${w.join('; ')}.`);
    check.push(`Сверим с вашим журналом за следующую ${d.window.perWeek ? 'неделю' : 'такую же продолжительность'}: если факт выйдет за эти пределы — расчёт пересматриваем.`);
  }
  for (const f of d.forecasts) check.push(`${f.what}: ожидаем ${f.expect}${f.until !== null ? `; сверка после ${f.until}` : ''}.`);
  if (check.length === 0) check.push('Прогноза на проверку нет: расчёт не дал чисел для сверки.');
  S.push({ title: 'Что проверим', lines: check });
  return S;
}

/**
 * The payback of a variant in words — the profit difference minus the price of the change, with limits over replications; the price is
 * the customer's estimate without limits (an assumption — and it is said so). No variant money or no week — no line.
 */
function paybackOwner(o: OwnerOption, d: OwnerData): string {
  const ww = windowWeeksOf(d);
  // the variant's money is stored per window (printing via `metricOwner(…).f` divides by the weeks of the window itself) — hence the price per week × weeks of the window
  if (o.money === null || o.costPerWeek === undefined || ww === null) return '';
  if (o.costInModel === true) return ' Зарплата добавленных людей уже учтена в деньгах выше — цену второй раз не вычитаем.';
  const c = o.costPerWeek * ww;
  const mf = metricOwner('profit', d, ww).f;
  const net = { mean: o.money.mean - c, lo: o.money.lo - c, hi: o.money.hi - c };
  const lim = Number.isFinite(net.lo) && Number.isFinite(net.hi) ? ` (от ${signed(net.lo, mf)} до ${signed(net.hi, mf)})` : ' (точность не оценена)';
  const verdict = !(Number.isFinite(net.lo) && Number.isFinite(net.hi)) ? 'окупится ли — не оценить' : net.lo > 0 ? 'окупается в этих пределах' : net.hi < 0 ? 'не окупается в этих пределах' : 'может не окупиться: пределы захватывают ноль';
  return ` За вычетом цены: ${signed(net.mean, mf)}${lim} — ${verdict}; цена изменения — ваша оценка без пределов, это допущение.`;
}

/** the length of the computation window in weeks — for the variant's money "per week" (`windowLen` is stored in the page data) */
function windowWeeksOf(d: OwnerData): number | null {
  return d.unitsPerWeek !== null && d.windowLen !== undefined && d.windowLen > 0 ? d.windowLen / d.unitsPerWeek : null;
}

/* ── the page ─────────────────────────────────────────────────────────── */

export interface OwnerPage {
  title: string;
  sections: OwnerSection[];
  markdown: string;
  html: string;
  /** lines removed by the leak filter (for the analyst; they did not get onto the page) */
  dropped: Array<{ section: string; line: string; leaks: Leak[] }>;
}

/** The note for a section from which the filter removed a line (internal designations or a name). */
export const HIDDEN_LINE = 'Часть сведений в этом разделе скрыта: в них были служебные обозначения или имена.';
const FOOT = 'Расчёт по описанию процесса и данным, которые вы дали. Числа — оценки с пределами, а не гарантия. Люди названы ролями, без имён.';

const mdEsc = (t: string): string => t.replace(/[\\`*_[\]<>#|]/g, (c) => `\\${c}`);
const htmlEsc = (t: string): string => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** The page: roles instead of names → the leak filter (a line with a leak is removed) → Markdown and HTML for one A4 page. */
export function ownerPage(d: OwnerData, net: SandboxNet, ctx: LeakCtx): OwnerPage {
  const A = roleAnonymizer(net);
  const dropped: OwnerPage['dropped'] = [];
  const titleA = A(d.title);
  const title = ownerLeaks(titleA, ctx).length === 0 ? titleA : 'Процесс: что болит и что предлагаем';
  if (title !== titleA) dropped.push({ section: 'заголовок', line: titleA, leaks: ownerLeaks(titleA, ctx) });
  const sections = ownerSections(d).map((s) => {
    const before = dropped.length;
    const lines = s.lines.map(A).filter((l) => {
      const leaks = ownerLeaks(l, ctx);
      if (leaks.length > 0) dropped.push({ section: s.title, line: l, leaks });
      return leaks.length === 0;
    });
    // what is removed is not removed silently; the section does not stay empty
    if (dropped.length > before) lines.push(HIDDEN_LINE);
    return { title: s.title, lines };
  });
  const md = [`# ${mdEsc(title)}`, '', `_${mdEsc(d.date)}_`, ''];
  for (const s of sections) {
    md.push(`## ${s.title}`, '');
    for (const l of s.lines) md.push(`- ${mdEsc(l)}`);
    md.push('');
  }
  md.push(`_${FOOT}_`, '');
  const body = sections.map((s) => `<section><h2>${htmlEsc(s.title)}</h2><ul>${s.lines.map((l) => `<li>${htmlEsc(l)}</li>`).join('')}</ul></section>`).join('\n');
  const html = `<!doctype html>
<html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${htmlEsc(title)}</title>
<style>
@page { size: A4; margin: 14mm; }
:root { --ink: #1b1b1b; --muted: #666; --line: #d9d4cc; --accent: #9a4a00; --bg: #fff; }
* { box-sizing: border-box; }
body { font: 10.5pt/1.42 system-ui, sans-serif; color: var(--ink); background: var(--bg); max-width: 182mm; margin: 0 auto; padding: 8mm 16px; }
h1 { font-size: 16pt; margin: 0 0 1mm; } h2 { font-size: 11.5pt; margin: 4mm 0 1mm; color: var(--accent); border-bottom: 1px solid var(--line); padding-bottom: 0.6mm; }
.date, .foot { color: var(--muted); font-size: 9pt; } ul { margin: 0; padding-left: 5mm; } li { margin: 0.7mm 0; }
section { break-inside: avoid; }
@media print { body { padding: 0; max-width: none; } }
</style></head><body><h1>${htmlEsc(title)}</h1><div class="date">${htmlEsc(d.date)}</div>
${body}
<p class="foot">${htmlEsc(FOOT)}</p></body></html>
`;
  return { title, sections, markdown: md.join('\n'), html, dropped };
}

/** The visible text of the HTML (without style and tags) — for checking leaks in what is printed. */
export function htmlVisibleText(html: string): string {
  return html.replace(/<style[\s\S]*?<\/style>/g, ' ').replace(/<[^>]+>/g, '\n').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
}

/* ── collecting data from the run ─────────────────────────────────────── */

/** The name of a waiting place: a step → its label (or "step no. N"), a hidden approval/meeting step → in words. */
export function placeName(net: SandboxNet, id: string, alias: ReadonlyMap<string, string>): string | null {
  const stepName = (sid: string): string => {
    const i = net.stations.findIndex((s) => s.id === sid);
    if (i < 0) return 'одном из участков';
    const l = trim(net.stations[i]!.label);
    return l !== '' ? l : `участок №${i + 1}`;
  };
  if (net.stations.some((s) => s.id === id)) return stepName(id);
  const ap = approvalOwner(id);
  if (ap !== null) {
    const by = net.stations.find((s) => s.id === ap)?.approval?.by;
    return `согласовании после «${stepName(ap)}»${by !== undefined && alias.has(by) ? ` (согласует ${alias.get(by)})` : ''}`;
  }
  const mt = meetingOwner(id);
  if (mt !== null) return `решении планёрки после «${stepName(mt)}»`;
  return null;
}

/** A model number in the owner's words and the format of its value (`range` — the limits of the mark). */
export function pathOwner(net: SandboxNet, path: string, alias: ReadonlyMap<string, string>, hoursPerUnit: number | null, unitsPerWeek: number | null): { what: string; f: ((x: number) => string) | null } {
  const step = (sid: string): string => {
    if (sid === 'SINK') return 'выход';
    const i = net.stations.findIndex((s) => s.id === sid);
    const l = i < 0 ? '' : trim(net.stations[i]!.label);
    return l !== '' ? `«${l}»` : i >= 0 ? `участке №${i + 1}` : 'одном из участков';
  };
  const who = (pid: string): string => alias.get(pid) ?? 'сотрудник';
  const dur = hoursPerUnit === null ? null : (x: number): string => durationH(x * hoursPerUnit);
  const share = (x: number): string => pct(x);
  const cls = (cid: string): string => {
    const c = net.source.classes?.find((k) => k.id === cid) as { label?: string } | undefined;
    const l = trim(c?.label);
    return l !== '' ? `«${l}»` : 'одного из типов';
  };
  const x = extraParamOf(path);
  if (x !== null) {
    switch (x.kind) {
      case 'stAgent': return { what: x.field === 'speed' ? `скорость ИИ-помощника на ${step(x.id)}` : x.field === 'costPerCall' ? `цена обращения к ИИ-помощнику на ${step(x.id)}` : `как часто ИИ-помощник на ${step(x.id)} ${x.field === 'reworkShare' ? 'ошибается' : 'передаёт дело человеку'}`, f: x.field === 'reworkShare' || x.field === 'escalateShare' ? share : null };
      case 'subFit': return { what: `в какой доле случаев ИИ-помощник справляется сам на ${step(x.id)}`, f: share };
      case 'poolAgent': return { what: x.field === 'costPerCall' ? 'цена обращения к ИИ-помощнику' : `как часто ИИ-помощник ${x.field === 'reworkShare' ? 'ошибается' : 'передаёт дело человеку'}`, f: x.field === 'costPerCall' ? null : share };
      case 'skill': return { what: `скорость работы: ${who(x.id)} на ${step(x.st)}`, f: null };
      case 'transit': {
        const t = net.transits?.find((k) => k.id === x.id);
        const l = trim(t?.label);
        return { what: x.field === 'meanTime' ? `время в дороге${l !== '' ? ` «${l}»` : ''}` : `насколько непредсказуемо время в дороге${l !== '' ? ` «${l}»` : ''}`, f: x.field === 'meanTime' ? dur : null };
      }
      case 'classFlow': return { what: `сколько обращений типа ${cls(x.id)} приходит`, f: null };
      // prices
      case 'price': return { what: `цена: ${PRICE_WORD[x.key]}`, f: null };
      case 'waitPrice': return { what: 'цена часа ожидания клиента', f: null };
      case 'leverCost': return { what: 'цена изменения в неделю', f: null };
    }
  }
  const e = edgePathOf(path);
  if (e !== null) return { what: `какая доля с ${step(e.from)} идёт на ${step(e.to)}`, f: share };
  let m = /^person\.([^.]+)\.(rate|presence)$/.exec(path);
  if (m !== null) return m[2] === 'rate' ? { what: `ставка: ${who(m[1]!)}`, f: null } : { what: `как часто ${who(m[1]!)} выходит на смену`, f: share };
  m = /^class\.([^.]+)\.(serviceMean|share|lateShift|lateScale)$/.exec(path);
  if (m !== null) return m[2] === 'share' ? { what: `доля обращений типа ${cls(m[1]!)}`, f: share } : m[2] === 'serviceMean' ? { what: `время работы с обращением типа ${cls(m[1]!)}`, f: dur } : { what: 'насколько клиенты опаздывают к записи', f: null };
  if (path === 'source.lambda') return { what: 'сколько обращений приходит', f: unitsPerWeek === null ? null : (v) => `${num(v * unitsPerWeek)} в неделю` };
  if (path === 'source.cv') return { what: 'насколько неравномерно приходят клиенты', f: null };
  if (/^source\.late(Shift|Scale)$/.test(path)) return { what: 'насколько клиенты опаздывают к записи', f: null };
  m = /^([^.]+)\.(serviceMean|serviceCv|servers|rate)$/.exec(path);
  if (m !== null) {
    switch (m[2]) {
      case 'serviceMean': return { what: `сколько длится работа на ${step(m[1]!)}`, f: dur };
      case 'serviceCv': return { what: `насколько разное время работы на ${step(m[1]!)}`, f: null };
      case 'servers': return { what: `сколько людей или мест на ${step(m[1]!)}`, f: (v) => num(v) };
      case 'rate': return { what: `ставка на ${step(m[1]!)}`, f: null };
    }
  }
  return { what: 'одно из чисел процесса', f: null };
}

const STOP_OWNER: Record<NonNullable<OwnerVoi['stop']>, string> = {
  'nothing-changes': 'Дальше мерить не окупается: ни одно из неуверенных чисел в своих пределах этот выбор не меняет.',
  'small-loss': 'Дальше мерить не окупается: даже если числа окажутся другими, проигрыш от выбора без новых замеров меньше разницы, которую мы считаем существенной.',
  'nothing-left': 'Дальше мерить нечего: неуверенных чисел, от которых зависит выбор, не осталось.',
};
const CAUTION_OWNER: Record<NonNullable<OwnerVoi['caution']>, string> = {
  noisy: 'Выбор зависит от некоторых чисел, но разница вариантов там в пределах случайного разброса — прежде чем решать, что мерить, нужен расчёт на большем объёме.',
  capped: 'Проверены не все числа, способные изменить выбор, — вывод «мерить больше не нужно» не доказан.',
  'joint-only': 'По отдельности числа выбор не меняют, а вместе — могут: стоит уточнить те, что заметнее всего двигают итог.',
};

/** The "what to measure" lines by the decision (value of information). */
export function voiLines(v: OwnerVoi): string[] {
  const L: string[] = [v.decision === 'как сейчас' ? 'При нынешних числах выгоднее оставить как есть.' : `При нынешних числах выгоднее «${v.decision}».`];
  if (v.stop !== null) L.push(STOP_OWNER[v.stop]);
  if (v.caution !== null) L.push(CAUTION_OWNER[v.caution]);
  const items = v.items.slice(0, 3);
  if (items.length > 0 && v.stop === null) {
    L.push(`Замерить первым: ${items[0]!.what} — от этого зависит, какой вариант выбрать.`);
    items.forEach((m, i) => {
      const flip = m.flip === null ? '' : `; если окажется ${m.flip.side}${m.flip.at !== null ? ` ≈ ${m.flip.at}` : ' нынешнего'} — выгоднее ${m.flip.to === 'как сейчас' ? 'оставить как есть' : `«${m.flip.to}»`}`;
      const n = m.n !== null && m.n > 0 ? `; хватит ≈ ${num(m.n)} ${m.unit}`
        : m.nNote === 'too-close' ? '; варианты здесь почти равноценны — замер выбор не решит, решайте по другим основаниям'
        : m.nNote === 'unknown' ? '; сколько замеров нужно, заранее не сказать — замерьте и пересчитаем' : '';
      L.push(`${i + 1}. ${m.what}${m.range !== null ? ` — сейчас от ${m.range}` : ''}${m.assumed ? ' (пределы — наше допущение)' : ''}${flip}${n}.`);
    });
  }
  return L;
}

/** What counts as one observation — in the owner's words (by the meaning of the number, without internal ids). */
export function voiUnitOwner(path: string): string {
  if (/\.serviceMean$/.test(path)) return 'замеров (одно выполнение — один замер, разные заявки)';
  if (/\.meanTime$/.test(path)) return 'замеров поездок';
  if (path === 'source.lambda' || /^class\.[^.]+\.lambda$/.test(path)) return 'приходов клиентов подряд, с отметкой времени';
  if (/^person\.[^.]+\.presence$/.test(path)) return 'случайных проверок «на месте ли» в разные часы';
  if (/^class\.[^.]+\.share$/.test(path)) return 'заявок (какого они типа)';
  if (/\.to\./.test(path)) return 'заявок (куда пошли дальше)';
  return 'наблюдений';
}

/** Value of information (`valueOfInformation`) → "what to measure" in the owner's words. `nameOf` — variant id → name. */
export function ownerVoi(v: VoiReport, net: SandboxNet, alias: ReadonlyMap<string, string>, hoursPerUnit: number | null, unitsPerWeek: number | null, nameOf: (id: string) => string): OwnerVoi {
  const changing = v.items.filter((i) => i.switchShare > 0 || i.evppi > 0);
  const items: OwnerVoiItem[] = [];
  const seen = new Set<string>();
  for (const x of changing) {
    const p = pathOwner(net, x.path, alias, hoursPerUnit, unitsPerWeek);
    if (seen.has(p.what)) continue;
    seen.add(p.what);
    const t = x.threshold;
    const s = x.sample;
    const why = s.refused ?? '';
    items.push({
      what: p.what,
      range: p.f !== null ? `${p.f(x.lo)} до ${p.f(x.hi)}` : null,
      assumed: x.rangeBasis === 'default' || x.rangeBasis === 'prior', // the range of an industry prior is not knowledge about this business
      flip: t === null ? null : { side: t.side === 'hi' ? 'больше' : 'меньше', at: p.f !== null ? p.f(t.at) : null, to: nameOf(t.beyond) },
      n: s.n, unit: voiUnitOwner(x.path),
      nNote: s.n !== null ? null : VOI_TOO_CLOSE.some((p) => startsWithPair(why, p)) ? 'too-close' : 'unknown',
    });
  }
  const anySwitch = changing.some((i) => i.switchShare > 0);
  const maxItem = Math.max(0, ...v.items.map((i) => i.evppi));
  const j = v.joint;
  const stop: OwnerVoi['stop'] = !v.stop.stop ? null : v.items.length === 0 ? 'nothing-left' : changing.length > 0 ? 'small-loss' : 'nothing-changes';
  const caution: OwnerVoi['caution'] = stop !== null ? null
    : (anySwitch && maxItem === 0) || (j !== null && j.switchShare > 0 && j.evpi === 0) ? 'noisy'
    : v.excluded.some((e) => e.kind === 'limit') ? 'capped'
    : changing.length === 0 && j !== null && j.switchShare > 0 ? 'joint-only' : null;
  return { decision: v.decision === null ? 'как сейчас' : nameOf(v.decision.id), stop, caution, items };
}

/**
 * "Rests on a single assumption" in the owner's words: which number, its limits, where the conclusion changes.
 * `nameOf` — the variant's label by the value-of-information tag (there the labels are the page's names); without it — "the conclusion changes".
 */
export function ownerSingle(s: SingleAssumption, net: SandboxNet, alias: ReadonlyMap<string, string>, hoursPerUnit: number | null, unitsPerWeek: number | null): string | undefined {
  if (s.kind === 'robust') return `Ни одно неуверенное число по отдельности в своих пределах этот вывод не меняет (проверено ${num(s.checked)})${s.unchecked > 0 ? `; ещё ${num(s.unchecked)} чисел без пределов не проверены` : ''}.`;
  if (s.kind !== 'holds-on') return undefined;
  const x = s.items[0]!;
  const p = pathOwner(net, x.path, alias, hoursPerUnit, unitsPerWeek);
  const range = p.f !== null ? ` (сейчас от ${p.f(x.lo)} до ${p.f(x.hi)}${x.source === 'default-range' ? ', пределы — наше допущение' : ''})` : x.source === 'default-range' ? ' (пределы — наше допущение)' : '';
  const at = p.f !== null ? ` ≈ ${p.f(x.at)}` : ' порога';
  const to = /^выгоднее «(.+)»$/.exec(x.beyond);
  const then = to !== null ? (to[1] === 'как сейчас' ? 'выгоднее оставить как есть' : `выгоднее «${to[1]}»`) : 'вывод о вариантах меняется';
  return `Вывод держится на одном неуверенном числе — ${p.what}${range}: если окажется ${x.side === 'hi' ? 'больше' : 'меньше'}${at}, ${then}. Его стоит подтвердить первым.`;
}

/** Robustness → the "what it rests on" lines (the `measureFirst` order: a flip of the conclusion, then range × source weight). */
export function ownerRobustness(r: Robustness, net: SandboxNet, alias: ReadonlyMap<string, string>, hoursPerUnit: number | null, unitsPerWeek: number | null, about: 'options' | 'pains'): NonNullable<OwnerData['robustness']> {
  const ordered = [...r.measureFirst.filter((m) => m.personStep !== true), ...r.measureFirst.filter((m) => m.personStep === true)];
  const items: OwnerMeasure[] = [];
  const seen = new Set<string>();
  for (const m of ordered) {
    const p = pathOwner(net, m.path, alias, hoursPerUnit, unitsPerWeek);
    if (seen.has(p.what)) continue;
    seen.add(p.what);
    const range = p.f !== null && m.lo !== null && m.hi !== null ? `${p.f(m.lo)} до ${p.f(m.hi)}` : null;
    items.push({ what: p.what, range, source: m.source, flips: m.flips });
  }
  const holds = r.kind === 'compare' ? (r.jointHolds ?? r.holds) : r.holds;
  return { holds, items, unchecked: r.notChecked.length, about };
}

export interface OwnerRunInput {
  net: SandboxNet;
  reps: readonly RunResult[];
  /** the prices of the money screen (`EconomicsSpec`) — for the money of losses if the model has no loss prices of its own */
  economics: EconomicsLossPriceSpec;
  /** all prices are the customer's own (not teaching ones): then money is allowed in the owner's report */
  ownPrices: boolean;
  title: string;
  date: string;
}

/** What hurts and the forecast for the window — from the replications of the base run. */
export function ownerDataOfRun(a: OwnerRunInput): OwnerData {
  const { net, reps } = a;
  const upw = net.costs?.unitsPerWeek;
  const unitsPerWeek = upw !== undefined && Number.isFinite(upw) && upw > 0 ? upw : null;
  const hoursPerUnit = unitsPerWeek === null ? null : 168 / unitsPerWeek;
  const perWeekOf = (count: number, r: RunResult): number => (unitsPerWeek === null ? count : (count / r.windowLen) * unitsPerWeek);
  const alias = roleAliases(net);
  const arrivalsPerWeek = unitsPerWeek === null ? null : estOf(reps.map((r) => perWeekOf(r.arrivals, r)));
  const share = estOf(reps.map((r) => (r.arrivals > 0 ? lostCount(r, 'all') / r.arrivals : NaN)));
  const sum = (f: (r: RunResult) => number): number => reps.reduce((s, r) => s + f(r), 0);
  const arr = sum((r) => r.arrivals);
  const lost = share === null ? null : {
    share,
    perWeek: unitsPerWeek === null ? null : estOf(reps.map((r) => perWeekOf(lostCount(r, 'all'), r))),
    abandoned: arr > 0 ? estOf(reps.map((r) => (r.arrivals > 0 ? (r.abandoned ?? 0) / r.arrivals : NaN))) : null,
    rejected: arr > 0 ? estOf(reps.map((r) => (r.arrivals > 0 ? r.dropped / r.arrivals : NaN))) : null,
    failed: arr > 0 ? estOf(reps.map((r) => (r.arrivals > 0 ? r.dlqCount / r.arrivals : NaN))) : null,
  };
  const p50 = estOf(reps.map((r) => r.leadP50));
  const p95 = estOf(reps.map((r) => r.leadP95));
  // where people wait: by place (steps and hidden approvals/meetings); the number of observations is not below the summary threshold
  const byPlace = new Map<string, { wq: number[]; served: number; lq: number; cause: { offShift: number; busy: number; blocked: number; asset: number } }>();
  for (const r of reps) {
    for (const s of r.stations) {
      const name = placeName(net, s.id, alias);
      if (name === null) continue;
      const cur = byPlace.get(name) ?? { wq: [], served: 0, lq: 0, cause: { offShift: 0, busy: 0, blocked: 0, asset: 0 } };
      cur.wq.push(Number.isFinite(s.Wq) ? s.Wq : NaN);
      cur.served += Number.isFinite(s.served) ? s.served : 0;
      const lq = Number.isFinite(s.Lq) ? s.Lq : 0;
      cur.lq += lq;
      if (s.waitCause !== undefined) {
        cur.cause.offShift += lq * s.waitCause.offShift; cur.cause.busy += lq * s.waitCause.busy;
        cur.cause.blocked += lq * s.waitCause.blocked; cur.cause.asset += lq * (s.waitCause.asset ?? 0);
      }
      byPlace.set(name, cur);
    }
  }
  const dominant = (c: { offShift: number; busy: number; blocked: number; asset: number }, total: number): WaitCauseWord | null => {
    if (!(total > 0)) return null;
    for (const k of ['offShift', 'busy', 'blocked', 'asset'] as const) if (c[k] / total >= 0.5) return k;
    return null;
  };
  const waits: OwnerWait[] = [...byPlace.entries()]
    .filter(([, v]) => v.served >= HEADLINE_WAIT_MIN_OBS)
    .map(([where, v]) => ({ where, wait: estOf(v.wq), cause: dominant(v.cause, v.lq) }))
    .filter((w): w is OwnerWait => w.wait !== null && w.wait.mean > 0)
    .sort((x, y) => y.wait.mean - x.wait.mean || (x.where < y.where ? -1 : 1))
    .slice(0, 3);
  const tot = { offShift: 0, busy: 0, blocked: 0, asset: 0 };
  let lqAll = 0;
  for (const v of byPlace.values()) { lqAll += v.lq; for (const k of Object.keys(tot) as Array<keyof typeof tot>) tot[k] += v.cause[k]; }
  // the busiest step (ρ by step; for pool steps ρ is undefined — skipped)
  let busiest: string | null = null; let rhoMax = -1;
  for (const st of net.stations) {
    const rho = estOf(reps.map((r) => r.stations.find((s) => s.id === st.id)?.rho ?? NaN));
    if (rho !== null && rho.mean > rhoMax) { rhoMax = rho.mean; busiest = placeName(net, st.id, alias); }
  }
  // the money of losses: only at the customer's own prices (loss prices in the model, or all prices of the money screen are set)
  const prices = lossPricesOf(net, a.economics);
  let lossMoney: OwnerData['lossMoney'] = null;
  let currency: string | null = null;
  if (prices.source === 'costs' || a.ownPrices) {
    const runs = reps.map((r) => lossMoneyOfRun(r, r.windowLen, prices));
    const perWindow = unitsPerWeek === null;
    const scale = (r: RunResult): number => (perWindow ? r.windowLen : unitsPerWeek!);
    const money = estOf(runs.map((m, i) => m.total * scale(reps[i]!)));
    const totalSum = runs.reduce((s, m) => s + m.total, 0);
    const waitShare = estOf(runs.map((m) => (m.total > 0 ? m.wait / m.total : NaN)));
    currency = prices.currency.trim() !== '' ? prices.currency : (net.costs?.currency ?? '').trim() || null;
    if (money !== null && totalSum > 0 && waitShare !== null) lossMoney = { perWeek: money, waitShare, perWindow };
  }
  if (currency === null) { const c = trim(net.costs?.currency); currency = c !== '' ? c : null; }
  const perWeek = unitsPerWeek !== null;
  return {
    title: a.title, date: a.date, hoursPerUnit, unitsPerWeek, currency, arrivalsPerWeek, lost,
    lead: p50 !== null && p95 !== null ? { p50, p95 } : null,
    waits, mainCause: dominant(tot, lqAll), busiest, lossMoney,
    options: null, robustness: null, forecasts: [],
    window: reps.length === 0 ? null : {
      departures: estOf(reps.map((r) => perWeekOf(r.departures, r))),
      lost: estOf(reps.map((r) => perWeekOf(lostCount(r, 'all'), r))),
      p95,
      perWeek,
    },
    ...(reps[0] !== undefined ? { windowLen: reps[0].windowLen } : {}),
  };
}
