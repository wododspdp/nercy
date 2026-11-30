/**
 * PROVENANCE AND RANGES OF NUMBERS.
 *
 * Every number of the network carries a mark "measured / assumed / interview", a source and a range
 * (min–max). A mark is a description, not physics: it does not enter the run, and editing a mark
 * does not reset the run. Import/export carry marks losslessly (private reference case:
 * import silently dropped a `meta` with notes — here marks have their own place, `net.params`).
 *
 * Ranges feed the sweep (`sweepPlan`): each marked parameter in turn at min and
 * max with the others at base — "under which assumptions the conclusion breaks". The engine does the computing.
 */
import type { SandboxNet } from './sandbox.js';
import { looksLikeSecret } from './secrets.js';
import { originOf, tagOf } from './origin.js';
import type { TrailEntry } from './mark-trail.js';
import { getLang, tr } from '@ops/core';
import type { Confidence } from './vars/types.js';
import type { SourceKind, SourceTag } from './vars/types.js';

/**
 * Honesty: `gap` means "not set". The number is there only so the model can run (a new step
 * 1/1/1 etc.); nobody stated it. Removed when the owner enters their own number.
 */
export type ParamTag = 'measured' | 'assumed' | 'interview' | 'gap';
export const PARAM_TAGS: readonly ParamTag[] = ['measured', 'assumed', 'interview', 'gap'];
export const TAG_LABEL: Record<ParamTag, string> = { measured: 'замер', assumed: 'условно', interview: 'из интервью', gap: 'не задано' };
export const TAG_LABEL_EN: Record<ParamTag, string> = { measured: 'measured', assumed: 'assumed', interview: 'from interview', gap: 'not set' };
/** the mark's word in the CLI language (`--lang`); the UI uses `TAG_LABEL` */
export const tagLabel = (t: ParamTag): string => (getLang() === 'en' ? TAG_LABEL_EN : TAG_LABEL)[t];

export interface ParamMark {
  tag: ParamTag;
  /** legacy: free-text source (kind unknown — does not count toward confidence) */
  source?: string;
  lo?: number;
  hi?: number;
  /** sources in the variable-passport format (kind, note, date, role) — confidence is computed from them */
  sources?: SourceTag[];
  /** "decided" is set by a human */
  decided?: true;
  /** the number the "log" sources refer to (once the number is edited, the log no longer speaks about it) */
  at?: number;
  /** trail of chain steps (variant / fit / optimization) that changed this number — `mark-trail.ts` */
  trail?: TrailEntry[];
}

export const SOURCE_KINDS: readonly SourceKind[] = ['observation', 'interview', 'document', 'system', 'analytics', 'log'];
/** labels of source kinds (same as for variables) */
export const SOURCE_KIND_LABEL: Record<SourceKind, string> = {
  observation: 'наблюдение', interview: 'интервью', document: 'документ', system: 'система', analytics: 'аналитика', log: 'журнал',
};
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Check of one source: null — valid, otherwise why not. Text is up to 200 characters and must not look like a secret. */
export function sourceProblem(s: unknown): string | null {
  if (s === null || typeof s !== 'object' || Array.isArray(s)) return 'источник — объект {kind, note?, date?, role?}';
  const o = s as Record<string, unknown>;
  // the kind value is not printed — anything may arrive in it, including a secret (it goes into warnings)
  if (!SOURCE_KINDS.includes(o['kind'] as SourceKind)) return `вид источника неизвестен (можно: ${SOURCE_KINDS.join(', ')})`;
  for (const k of ['note', 'role'] as const) {
    const v = o[k];
    if (v === undefined) continue;
    if (typeof v !== 'string' || v.length > 200) return `${k}: строка до 200 символов`;
    const sec = looksLikeSecret(v);
    if (sec !== null) return `${k} похоже на секрет (${sec})`;
  }
  if (o['date'] !== undefined && !(typeof o['date'] === 'string' && DATE.test(o['date']))) return 'дата — ГГГГ-ММ-ДД';
  // a source without "who / where from" (empty, ".", "-") would raise confidence with nothing — both by hand and from a file
  const word = (v: unknown): boolean => typeof v === 'string' && /\p{L}/u.test(v);
  if (o['kind'] !== 'log' && !word(o['role']) && !word(o['note'])) return 'назови роль или заметку — без «кто / откуда» источник ничего не подтверждает';
  return null;
}

/** Source kinds a human sets by hand; "log" is written only by the log import. */
export const HAND_KINDS: readonly SourceKind[] = SOURCE_KINDS.filter((k) => k !== 'log');

/**
 * A source added by hand. The kind is not "log"; a role or a note (with a letter) is required — this is the
 * `sourceProblem` rule shared with the file: a source without "who / where from" would raise confidence with nothing. null — valid.
 */
export function handSourceProblem(s: SourceTag): string | null {
  if (!HAND_KINDS.includes(s.kind)) return 'вид «журнал» ставит импорт журнала, руками — нельзя';
  return sourceProblem(s);
}

/** The mark with a source added (edges trimmed, empty fields not written). An invalid one is an error. */
export function addSource(mark: ParamMark, s: SourceTag): ParamMark {
  const t: SourceTag = {
    kind: s.kind,
    ...((s.note ?? '').trim() !== '' ? { note: s.note!.trim() } : {}),
    ...((s.date ?? '') !== '' ? { date: s.date! } : {}),
    ...((s.role ?? '').trim() !== '' ? { role: s.role!.trim() } : {}),
  };
  const why = handSourceProblem(t);
  if (why !== null) throw new Error(`источник: ${why}`);
  // a repeated click used to write the same source twice — a duplicate is not written, and we say why
  const key = (x: SourceTag): string => JSON.stringify([x.kind, (x.role ?? '').trim().toLowerCase().replace(/ё/g, 'е').replace(/\s+/g, ' '), (x.note ?? '').trim(), x.date ?? '']);
  if ((mark.sources ?? []).some((x) => key(x) === key(t))) throw new Error('источник: такой уже записан у этого числа');
  return { ...mark, sources: [...(mark.sources ?? []), t] };
}

/** The mark without source number `i` (index into `mark.sources`). A log source cannot be removed this way: import writes it. */
export function removeSource(mark: ParamMark, i: number): ParamMark {
  const list = mark.sources ?? [];
  if (list[i] === undefined || list[i]!.kind === 'log') return mark;
  const rest = list.filter((_, k) => k !== i);
  const { sources: _o, ...base } = mark;
  return rest.length > 0 ? { ...base, sources: rest } : base;
}

/** A copy of the source with known fields only (extras from the file are not carried along). */
function cleanSource(s: SourceTag): SourceTag {
  return { kind: s.kind, ...(s.note ? { note: s.note } : {}), ...(s.date ? { date: s.date } : {}), ...(s.role ? { role: s.role } : {}) };
}

/** Which numbers can be marked: the source (λ, cv) and stations (time, variability, servers). */
export const STATION_FIELDS = ['serviceMean', 'serviceCv', 'servers'] as const;
export type StationField = (typeof STATION_FIELDS)[number];
export const FIELD_LABEL: Record<StationField | 'lambda' | 'cv', string> = {
  serviceMean: 'время τ', serviceCv: 'разброс cv', servers: 'приборы c', lambda: 'поток λ', cv: 'разброс прихода cv',
};

// "source.servers" is not a path (the source has only λ and cv); a station with id "source" cannot be marked
// transition share — `S1.to.S2` (three segments; step numbers have two, so no confusion; ids in paths contain no dot)
// client lateness shift/scale for appointment arrivals — `source.lateShift|lateScale`, `class.<id>.lateShift|lateScale`
// (three segments, like a share; `class.to.lateShift` is the class "to", not a share: the share pattern excludes that path)
const APPT = /^(?:source|class\.([^.]+))\.(lateShift|lateScale)$/;
// step rate `S.rate`, person rate `person.P.rate`, class time and share
// `class.C.serviceMean|share`, time unit `costs.unitsPerWeek`. A step rate has two segments, like step numbers;
// a person and a class have three (prefix), the unit has two with the `costs` prefix (a step named "costs" is marked only by its rate and
// its own numbers — a step has no unitsPerWeek field)
const PATH = /^(source\.(lambda|cv)|(?!source\.|costs\.unitsPerWeek$)[^.]+\.(serviceMean|serviceCv|servers|rate)|(?!source\.)[^.]+\.to\.[^.]+|(?:source|class\.[^.]+)\.(?:lateShift|lateScale)|person\.[^.]+\.(?:rate|presence)|class\.[^.]+\.(?:serviceMean|share)|costs\.unitsPerWeek)$/;
const PERSON = /^person\.([^.]+)\.(rate|presence)$/;
const CLASS = /^class\.([^.]+)\.(serviceMean|share)$/;
const UNIT = 'costs.unitsPerWeek';
/** A model number outside the steps — person, class, unit; null — a step/source/share/lateness path. */
function modelParamOf(path: string): { kind: 'person'; id: string; field: 'rate' | 'presence' } | { kind: 'class'; id: string; field: 'serviceMean' | 'share' } | { kind: 'unit' } | null {
  const p = PERSON.exec(path);
  if (p !== null) return { kind: 'person', id: p[1]!, field: p[2] as 'rate' | 'presence' };
  const c = CLASS.exec(path);
  if (c !== null) return { kind: 'class', id: c[1]!, field: c[2] as 'serviceMean' | 'share' };
  return path === UNIT ? { kind: 'unit' } : null;
}
const EDGE = /^(?!source\.)(?!class\.[^.]+\.(?:late(?:Shift|Scale)|serviceMean|share|lambda)$)(?!person\.[^.]+\.(?:rate|presence)$)([^.]+)\.to\.([^.]+)$/;

/**
 * Numbers whose provenance could not be stated before.
 *   • step agent:        `S.agent.speed|reworkShare|escalateShare|costPerCall` (three segments, the middle one is "agent");
 *   • agent subtask:     `S.sub.<id>.fit` — share of cases the agent copes with (assist mode);
 *   • pool agent:        `person.P.agent.reworkShare|escalateShare|costPerCall`;
 *   • speed in the pool: `person.P.skill.S` — for a pool agent this is its speed; for a human it is also a number (hiring copies it);
 *   • transit:           `T.meanTime|cv` — travel time and its variability;
 *   • class flow:        `class.C.lambda` — mean rate of the class's OWN profile (the mark is about the profile scale).
 * The default value (speed 1, rework 0, escalation 0, fit 1) is what the engine reads.
 */
export type ExtraParam =
  | { kind: 'stAgent'; id: string; field: 'speed' | 'reworkShare' | 'escalateShare' | 'costPerCall' }
  | { kind: 'subFit'; id: string; sub: string }
  | { kind: 'poolAgent'; id: string; field: 'reworkShare' | 'escalateShare' | 'costPerCall' }
  | { kind: 'skill'; id: string; st: string }
  | { kind: 'transit'; id: string; field: 'meanTime' | 'cv' }
  | { kind: 'classFlow'; id: string }
  /**
   * Car-service case: "a 4th lift" and "parking for 12" — a lever and a mark.
   *   • asset slot:        `asset.<id>.capacity` — capacity of a shared asset (integer ≥ 1);
   *   • transit slot:      `<transit>.capacity` — capacity of the transit/parking (only if it is set);
   *   • patience:          `<step>.patienceMean` (the step's own patience) and `source.patienceMean` — only if set (> 0).
   */
  | { kind: 'assetCap'; id: string }
  | { kind: 'transitCap'; id: string }
  | { kind: 'patience'; id: string }
  /**
   * Money — where a price and its range (min–max) come from. Only the file's OWN prices (`net.costs`):
   * the training price is not in the file, so there is nothing to mark. The engine does not read them (only the money calculation over the same replications changes).
   *   • table price:    `costs.<key>` — revenuePerUnit, costPerServer, costPerBufferSlot, costOfDelayPerUnitTime,
   *                     slaBreachPenalty, costPerVisit, lostPenalty, perLost, perPreemption;
   *   • waiting hour:   `costs.waitPerHour.<class|*>`;
   *   • lever price:    `lever.<id>.cost` — per week (the customer's estimate).
   */
  | { kind: 'price'; key: PriceKey }
  | { kind: 'waitPrice'; cls: string }
  | { kind: 'leverCost'; id: string };
/** Prices of the `net.costs` table that can be marked (not prices: `sloLeadTime`, `unitsPerWeek`, `currency`). */
export const PRICE_KEYS = ['revenuePerUnit', 'costPerServer', 'costPerBufferSlot', 'costOfDelayPerUnitTime', 'slaBreachPenalty', 'costPerVisit', 'lostPenalty', 'perLost', 'perPreemption'] as const;
export type PriceKey = (typeof PRICE_KEYS)[number];
const X_PRICE = new RegExp(`^costs[.](${PRICE_KEYS.join('|')})$`); // table price
const X_WAIT_PRICE = /^costs\.waitPerHour\.([^.]+)$/; // waiting-hour price
const X_LEVER_COST = /^lever\.([^.]+)\.cost$/; // lever cost
const X_POOL = /^person\.([^.]+)\.agent\.(reworkShare|escalateShare|costPerCall)$/;
const X_SKILL = /^person\.([^.]+)\.skill\.([^.]+)$/;
const X_CLASS = /^class\.([^.]+)\.lambda$/;
const X_SUB = /^([^.]+)\.sub\.([^.]+)\.fit$/;
const X_AGENT = /^(?!source\.)([^.]+)\.agent\.(speed|reworkShare|escalateShare|costPerCall)$/;
const X_TRANSIT = /^(?!source\.)([^.]+)\.(meanTime|cv)$/;
const X_ASSET_CAP = /^asset\.([^.]+)\.capacity$/; // shared asset capacity
const X_TRANSIT_CAP = /^(?!source\.)([^.]+)\.capacity$/; // transit capacity
const X_PATIENCE = /^([^.]+)\.patienceMean$/; // `source` — the source's patience, otherwise the step's own
/** A newer number (agent, subtask, speed in the pool, transit, class flow); null — one of the earlier paths. */
export function extraParamOf(path: string): ExtraParam | null {
  let m = X_POOL.exec(path);
  if (m !== null) return { kind: 'poolAgent', id: m[1]!, field: m[2] as 'reworkShare' | 'escalateShare' | 'costPerCall' };
  m = X_SKILL.exec(path);
  if (m !== null) return { kind: 'skill', id: m[1]!, st: m[2]! };
  m = X_CLASS.exec(path);
  if (m !== null) return { kind: 'classFlow', id: m[1]! };
  m = X_SUB.exec(path);
  if (m !== null) return { kind: 'subFit', id: m[1]!, sub: m[2]! };
  m = X_AGENT.exec(path);
  if (m !== null) return { kind: 'stAgent', id: m[1]!, field: m[2] as 'speed' | 'reworkShare' | 'escalateShare' | 'costPerCall' };
  m = X_TRANSIT.exec(path);
  if (m !== null) return { kind: 'transit', id: m[1]!, field: m[2] as 'meanTime' | 'cv' };
  m = X_ASSET_CAP.exec(path);
  if (m !== null) return { kind: 'assetCap', id: m[1]! };
  m = X_TRANSIT_CAP.exec(path);
  if (m !== null) return { kind: 'transitCap', id: m[1]! };
  m = X_PATIENCE.exec(path);
  if (m !== null) return { kind: 'patience', id: m[1]! };
  // prices and the lever cost
  m = X_PRICE.exec(path);
  if (m !== null) return { kind: 'price', key: m[1] as PriceKey };
  m = X_WAIT_PRICE.exec(path);
  if (m !== null) return { kind: 'waitPrice', cls: m[1]! };
  m = X_LEVER_COST.exec(path);
  if (m !== null) return { kind: 'leverCost', id: m[1]! };
  return null;
}
/** A price in words (labels of marks and money sources). */
export const PRICE_WORD: Record<PriceKey, string> = {
  revenuePerUnit: 'выручка с заявки', costPerServer: 'цена человека без ставки', costPerBufferSlot: 'цена места в очереди',
  costOfDelayPerUnitTime: 'цена времени заявки в системе', slaBreachPenalty: 'штраф за опоздание', costPerVisit: 'цена визита на шаг',
  lostPenalty: 'штраф за потерю (сверх выручки)', perLost: 'цена потерянной заявки', perPreemption: 'цена прерывания',
};
const PRICE_WORD_EN: Record<PriceKey, string> = {
  revenuePerUnit: 'revenue per item', costPerServer: 'cost of a person without a rate', costPerBufferSlot: 'cost of a queue place',
  costOfDelayPerUnitTime: 'cost of item time in the system', slaBreachPenalty: 'late penalty', costPerVisit: 'cost of a step visit',
  lostPenalty: 'loss penalty (on top of revenue)', perLost: 'cost of a lost item', perPreemption: 'cost of a preemption',
};
/** PRICE_WORD in the CLI language (`--lang`) */
export const priceWord = (k: PriceKey): string => (getLang() === 'en' ? PRICE_WORD_EN : PRICE_WORD)[k];
/** Path of a number that can be marked (earlier kinds or newer ones). */
const isPath = (path: string): boolean => PATH.test(path) || extraParamOf(path) !== null;
const ownNum = (o: Record<string, number>, k: string): number | undefined => (Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined);

function extraValue(net: SandboxNet, x: ExtraParam): number | undefined {
  switch (x.kind) {
    case 'stAgent': {
      const a = net.stations.find((s) => s.id === x.id)?.agent;
      if (a === undefined) return undefined;
      return x.field === 'speed' ? a.speed ?? 1 : x.field === 'costPerCall' ? a.costPerCall : a[x.field] ?? 0;
    }
    case 'subFit': {
      const t = net.stations.find((s) => s.id === x.id)?.subtasks?.find((u) => u.id === x.sub);
      return t === undefined ? undefined : t.fit ?? 1;
    }
    case 'poolAgent': {
      const r = net.resources?.find((p) => p.id === x.id);
      if (r === undefined || r.executorType !== 'agent') return undefined;
      return x.field === 'costPerCall' ? r.agent?.costPerCall : r.agent?.[x.field] ?? 0;
    }
    case 'skill': {
      const r = net.resources?.find((p) => p.id === x.id);
      return r === undefined ? undefined : ownNum(r.skills, x.st);
    }
    case 'transit': return net.transits?.find((t) => t.id === x.id)?.[x.field];
    case 'classFlow': {
      const pr = net.source.classes?.find((c) => c.id === x.id)?.profile;
      return pr === undefined ? undefined : profileMean(pr);
    }
    case 'assetCap': return net.assets?.find((a) => a.id === x.id)?.capacity;
    case 'transitCap': return net.transits?.find((t) => t.id === x.id)?.capacity;
    case 'patience': {
      const v = x.id === 'source' ? net.source.patienceMean : net.stations.find((st) => st.id === x.id)?.patienceMean;
      return v !== undefined && v > 0 ? v : undefined;
    }
    // the file's own price (the training price is not in the file — no number)
    case 'price': { const v = net.costs?.[x.key]; return typeof v === 'number' ? v : undefined; }
    case 'waitPrice': { const w = net.costs?.waitPerHour; return w !== undefined && Object.prototype.hasOwnProperty.call(w, x.cls) ? w[x.cls] : undefined; }
    case 'leverCost': return net.levers?.find((l) => l.id === x.id)?.cost;
  }
}

/** The profile with rates × k (the hourly shape is the same). */
function scaleProfile(pr: NonNullable<SandboxNet['source']['profile']>, k: number): NonNullable<SandboxNet['source']['profile']> {
  return pr.kind === 'piecewise' ? { ...pr, steps: pr.steps.map((st) => ({ ...st, rate: st.rate * k })) } : { ...pr, base: pr.base * k, amp: pr.amp * k };
}

function withExtra(net: SandboxNet, path: string, x: ExtraParam, value: number): SandboxNet {
  if (!okBound(path, value)) throw new Error(`${path}: ${value} — нужно число${boundWord(path)}`);
  const outcome = (a: { reworkShare?: number; escalateShare?: number } | undefined, field: string): void => {
    if (field !== 'reworkShare' && field !== 'escalateShare') return;
    const q = field === 'reworkShare' ? value : a?.reworkShare ?? 0;
    const p = field === 'escalateShare' ? value : a?.escalateShare ?? 0;
    if (q + p >= 1) throw new Error(`${path}: ${value} — переделка + эскалация станут ≥ 100% (дальше по маршруту не уйдёт ничего)`);
  };
  switch (x.kind) {
    case 'stAgent': {
      const st = net.stations.find((s) => s.id === x.id);
      if (st?.agent === undefined) throw new Error(`${path}: у шага «${x.id}» нет агента`);
      outcome(st.agent, x.field);
      return { ...net, stations: net.stations.map((s) => (s.id === x.id ? { ...s, agent: { ...s.agent!, [x.field]: value } } : s)) };
    }
    case 'subFit': {
      const st = net.stations.find((s) => s.id === x.id);
      if (st?.subtasks?.some((u) => u.id === x.sub) !== true) throw new Error(`${path}: у шага «${x.id}» нет подзадачи «${x.sub}»`);
      return { ...net, stations: net.stations.map((s) => (s.id === x.id ? { ...s, subtasks: s.subtasks!.map((u) => (u.id === x.sub ? { ...u, fit: value } : u)) } : s)) };
    }
    case 'poolAgent': {
      const r = net.resources?.find((p) => p.id === x.id);
      if (r === undefined || r.executorType !== 'agent') throw new Error(`${path}: «${x.id}» — не агент пула (executorType: "agent")`);
      outcome(r.agent, x.field);
      return { ...net, resources: net.resources!.map((p) => (p.id === x.id ? { ...p, agent: { ...(p.agent ?? {}), [x.field]: value } } : p)) };
    }
    case 'skill': {
      const r = net.resources?.find((p) => p.id === x.id);
      if (r === undefined || ownNum(r.skills, x.st) === undefined) throw new Error(`${path}: у «${x.id}» нет навыка на «${x.st}»`);
      return { ...net, resources: net.resources!.map((p) => (p.id === x.id ? { ...p, skills: { ...p.skills, [x.st]: value } } : p)) };
    }
    case 'transit': {
      if (!(net.transits ?? []).some((t) => t.id === x.id)) throw new Error(`${path}: дороги «${x.id}» нет`);
      return { ...net, transits: net.transits!.map((t) => (t.id === x.id ? { ...t, [x.field]: value } : t)) };
    }
    case 'assetCap': {
      const a = net.assets?.find((y) => y.id === x.id);
      if (a === undefined) throw new Error(`${path}: ресурса-места «${x.id}» нет`);
      if (!Number.isInteger(value)) throw new Error(`${path}: ${value} — мест целое число`);
      // as with step shifts: with an asset schedule, availability by hour comes from the schedule steps and capacity does not change them — refuse with a reason
      if (a.schedule !== undefined) {
        throw new Error(`${path}: не действует — у ресурса «${x.id}» расписание (schedule): доступно по часам из ступеней, а не из capacity; меняйте ступени расписания в модели`);
      }
      return { ...net, assets: net.assets!.map((y) => (y.id === x.id ? { ...y, capacity: value } : y)) };
    }
    case 'transitCap': {
      if (!(net.transits ?? []).some((t) => t.id === x.id && t.capacity !== undefined)) throw new Error(`${path}: у дороги «${x.id}» вместимость не задана`);
      if (!Number.isInteger(value)) throw new Error(`${path}: ${value} — мест целое число`);
      return { ...net, transits: net.transits!.map((t) => (t.id === x.id ? { ...t, capacity: value } : t)) };
    }
    case 'patience': {
      if (x.id === 'source') {
        if (!((net.source.patienceMean ?? 0) > 0)) throw new Error(`${path}: терпение источника не задано`);
        return { ...net, source: { ...net.source, patienceMean: value } };
      }
      if (!net.stations.some((st) => st.id === x.id && (st.patienceMean ?? 0) > 0)) throw new Error(`${path}: у шага «${x.id}» своего терпения нет`);
      return { ...net, stations: net.stations.map((st) => (st.id === x.id ? { ...st, patienceMean: value } : st)) };
    }
    case 'classFlow': {
      const c = net.source.classes?.find((y) => y.id === x.id);
      if (c?.profile === undefined) throw new Error(`${path}: у типа заявок «${x.id}» нет своего профиля прихода — масштабировать нечего`);
      const m = profileMean(c.profile);
      if (!(m > 0)) throw new Error(`${path}: средняя профиля «${x.id}» — 0, масштабировать нечего`);
      return { ...net, source: { ...net.source, classes: net.source.classes!.map((y) => (y.id === x.id ? { ...y, profile: scaleProfile(y.profile!, value / m) } : y)) } };
    }
    // prices — only the file's own price (the training one cannot be moved: it is not in the file)
    case 'price': {
      if (typeof net.costs?.[x.key] !== 'number') throw new Error(`${path}: своей цены в файле нет (учебная) — двигать нечего; задайте costs.${x.key}`);
      return { ...net, costs: { ...net.costs!, [x.key]: value } };
    }
    case 'waitPrice': {
      const w = net.costs?.waitPerHour;
      if (w === undefined || !Object.prototype.hasOwnProperty.call(w, x.cls)) throw new Error(`${path}: цены часа ожидания «${x.cls}» в файле нет`);
      return { ...net, costs: { ...net.costs!, waitPerHour: { ...w, [x.cls]: value } } };
    }
    case 'leverCost': {
      if (!(net.levers ?? []).some((l) => l.id === x.id)) throw new Error(`${path}: рычага «${x.id}» нет`);
      return { ...net, levers: net.levers!.map((l) => (l.id === x.id ? { ...l, cost: value } : l)) };
    }
  }
}

/** Client lateness path: whose appointment arrivals (`cls` — class id; absent — the source) and which field; null — not such a path. */
export function lateParamOf(path: string): { cls?: string; field: 'lateShift' | 'lateScale' } | null {
  const m = APPT.exec(path);
  if (m === null) return null;
  return { ...(m[1] !== undefined ? { cls: m[1] } : {}), field: m[2] as 'lateShift' | 'lateScale' };
}
/** Client lateness path for the source (no `cls`) or a class. */
export function latePath(field: 'lateShift' | 'lateScale', cls?: string): string { return cls === undefined ? `source.${field}` : `class.${cls}.${field}`; }

/** The appointment arrivals the lateness path refers to; undefined — none (no such class / it has no appointment). */
function apptAt(net: SandboxNet, a: { cls?: string }): NonNullable<SandboxNet['source']['appointment']> | undefined {
  if (a.cls === undefined) return net.source.appointment;
  return net.source.classes?.find((c) => c.id === a.cls)?.appointment;
}
const apptOwnerWord = (a: { cls?: string }): string => (a.cls === undefined ? 'у источника' : `у класса «${a.cls}»`);

/**
 * Path of the transition share "from step `from` to `to`" (`to` is a step, a node or SINK). The edge is named by its ends, not
 * by the key `e<n>`: literal networks and old exports have no key, and the path must be readable in the file. The price: a step may have
 * two edges to the same target (different job types, a retry, time windows, a path label: `mergeDuplicateEdges` does not merge them);
 * the path does not name such a share unambiguously — it cannot be marked (`edgeOf` says why).
 */
export function edgePath(from: string, to: string): string { return `${from}.to.${to}`; }
/** Ends of the edge from a share path; null — the path is not a share. */
export function edgePathOf(path: string): { from: string; to: string } | null {
  const m = EDGE.exec(path);
  return m === null ? null : { from: m[1]!, to: m[2]! };
}
const isShare = (path: string): boolean => EDGE.test(path);

/** The edge for a share path: the step and the edge index in `out`, or why there is none / more than one. */
export function edgeOf(net: SandboxNet, path: string): { from: string; to: string; idx: number } | { why: string } {
  const e = edgePathOf(path);
  if (e === null) return { why: tr(`«${path}» — не путь доли (нужно «шаг.to.цель»)`, `"${path}" is not a share path ("step.to.target" is needed)`) };
  const st = net.stations.find((s) => s.id === e.from);
  if (st === undefined) return { why: tr(`шага ${e.from} нет`, `no step ${e.from}`) };
  const hits = st.out.flatMap((x, i) => (x.to === e.to ? [i] : []));
  if (hits.length === 0) return { why: tr(`перехода ${e.from} → ${e.to} нет`, `no transition ${e.from} → ${e.to}`) };
  if (hits.length > 1) return { why: tr(`из ${e.from} в ${e.to} ведут ${hits.length} ребра (разные типы заявок, повтор, окна или метка пути) — долю одного путь не называет`, `${hits.length} edges lead from ${e.from} to ${e.to} (different item types, a repeat, windows or a path label): the path does not name the share of one`) };
  return { from: e.from, to: e.to, idx: hits[0]! };
}

const specialShare = (from: string, to: string): string =>
  tr(`у выходов ${from} есть доли по типам заявок, метки пути или окна времени — долю ${from} → ${to} с перенормировкой не сдвинуть`, `the exits of ${from} have shares by item type, path labels or time windows: the share ${from} → ${to} cannot be moved with renormalization`);

/**
 * Why a share LEVER in the tornado is dishonest (null — honest). The path does not name a single edge, or the
 * step's exits have shares by job type / path label / time windows: the exit is drawn by those, not by a single `prob` —
 * shifting `prob` gave elasticity 0 and "uncertainty 0". The text is the same as the sweep refusal (`shareMoveProblem`).
 * Edges closed to classes (`classes`) are not a refusal here: the engine reads `prob`, and "each class has one exit" is checked by the tornado
 * itself — a relative-shift lever is honest, even though an absolute range cannot be applied to it.
 */
export function shareLeverProblem(net: SandboxNet, path: string): string | null {
  const e = edgeOf(net, path);
  if ('why' in e) return e.why;
  const st = net.stations.find((s) => s.id === e.from)!;
  if (st.out.some((x) => x.probByClass !== undefined || x.probByTag !== undefined || x.when !== undefined)) return specialShare(e.from, e.to);
  return null;
}

/**
 * Why a share cannot be moved with renormalization (null — it can). As with return and retry (`placeEdge`): renormalizing `prob`
 * does not account for shares by job type / path label, edges closed to classes and time windows — per class
 * the sum would stop being 1 or the real share would be wrong. An honest refusal.
 */
export function shareMoveProblem(net: SandboxNet, path: string): string | null {
  const lever = shareLeverProblem(net, path);
  if (lever !== null) return lever;
  const e = edgeOf(net, path) as { from: string; to: string };
  if (net.stations.find((s) => s.id === e.from)!.out.some((x) => x.classes !== undefined)) return specialShare(e.from, e.to);
  return null;
}

/** A valid range bound: a number; λ, τ, servers, client lateness scale — > 0; cv — ≥ 0; share — from 0 to 1; client lateness shift — any. */
// a rate is ≥ 0 (0 means free, honestly); type time, type WEIGHT and the unit are > 0.
// A type "share" is a weight: the engine normalizes weights (Σ ≠ 1 is allowed), and the validator rejects zero
const isUnitShare = (path: string): boolean => isShare(path);
const isNonNeg = (path: string): boolean => /\.(serviceCv|cv|rate|costPerCall)$/.test(path) || X_PRICE.test(path) || X_WAIT_PRICE.test(path) || X_LEVER_COST.test(path); // prices ≥ 0
// agent outcome shares — [0; 1) (as in the validator: at 1 nothing moves on); subtask fit — [0; 1]
const isOutcomeShare = (path: string): boolean => /\.agent\.(reworkShare|escalateShare)$/.test(path);
const isFit = (path: string): boolean => X_SUB.test(path);
// a person's presence — probability of "being there" in (0; 1], as in a schedule step (the engine rejects 0)
export const isPresence = (path: string): boolean => /^person\.[^.]+\.presence$/.test(path);
const okBound = (path: string, x: number): boolean => Number.isFinite(x)
  && (lateParamOf(path)?.field === 'lateShift' ? true
    : isPresence(path) ? x > 0 && x <= 1
      : isOutcomeShare(path) ? x >= 0 && x < 1
        : isUnitShare(path) || isFit(path) ? x >= 0 && x <= 1 : isNonNeg(path) ? x >= 0 : x > 0);
const boundWord = (path: string): string => (lateParamOf(path)?.field === 'lateShift' ? ' (конечное, часы, любой знак)'
  : isPresence(path) ? ' больше 0 и не больше 1'
    : isOutcomeShare(path) ? ' от 0 до 1 (не включая 1)'
      : isUnitShare(path) || isFit(path) ? ' от 0 до 1' : isNonNeg(path) ? ' ≥ 0' : ' > 0');

type Staffing = NonNullable<NonNullable<SandboxNet['resources']>[number]['staffing']>;

/**
 * The "person presence" number `person.<id>.presence` — the mean probability of
 * "being there" over the hours of their shifts (steps with servers > 0, weighted by step length; a step without the field counts as 1). Only for those whose
 * schedule sets `presence` on at least one step: otherwise presence is not described in the model (the person is always there)
 * and there is no number. undefined — no number.
 */
export function presenceMean(staffing: Staffing | undefined): number | undefined {
  if (staffing === undefined || !staffing.steps.some((s) => s.presence !== undefined)) return undefined;
  let prev = 0; let w = 0; let acc = 0;
  for (const s of staffing.steps) {
    const d = Math.max(0, s.until - prev);
    prev = s.until;
    if (!(s.servers > 0)) continue;
    w += d;
    acc += d * (s.presence ?? 1);
  }
  return w > 0 ? acc / w : undefined;
}

/**
 * The schedule with a different mean presence `v` (the hourly shape is kept): down — all probabilities × v/p̄; up —
 * absence (1 − p) × (1 − v)/(1 − p̄). Both branches are linear — the mean is exactly `v`, every probability stays in (0; 1].
 * v = p̄ — the same schedule bit for bit (the "down" branch with factor 1). undefined — the schedule has no presence.
 */
export function withPresenceMean(staffing: Staffing | undefined, v: number): Staffing | undefined {
  const p = presenceMean(staffing);
  if (p === undefined || staffing === undefined) return undefined;
  if (!(Number.isFinite(v) && v > 0 && v <= 1)) throw new Error(`присутствие ${v} — нужно число больше 0 и не больше 1`);
  const k = v <= p ? v / p : (1 - v) / (1 - p);
  const next = (x: number): number => (v <= p ? x * k : 1 - (1 - x) * k);
  return {
    ...staffing,
    steps: staffing.steps.map((s) => {
      if (!(s.servers > 0)) return s;
      const x = next(s.presence ?? 1);
      // a step without the field (always there) stays without the field when raised
      return s.presence === undefined && x >= 1 ? s : { ...s, presence: Math.min(1, x) };
    }),
  };
}

/** Whether the number is valid for the path (same rule as for range bounds; people are integers). null — valid. */
export function valueProblem(path: string, x: number): string | null {
  if (!okBound(path, x)) return `${x} — нужно число${boundWord(path)}`;
  if (/\.servers$/.test(path) && !isShare(path) && !Number.isInteger(x)) return `${x} — людей целое число`;
  return null;
}

/** The value at the path in the network; undefined — no such path (the station was deleted; for a share — no edge or several to that target). */
export function paramValue(net: SandboxNet, path: string): number | undefined {
  const x = extraParamOf(path);
  if (x !== null) return extraValue(net, x);
  if (!PATH.test(path)) return undefined;
  const late = lateParamOf(path);
  if (late !== null) {
    // no field — the default (0 / 1); no appointment arrivals at all — no path
    const a = apptAt(net, late);
    return a === undefined ? undefined : a[late.field] ?? (late.field === 'lateShift' ? 0 : 1);
  }
  if (isShare(path)) {
    const e = edgeOf(net, path);
    return 'why' in e ? undefined : net.stations.find((s) => s.id === e.from)!.out[e.idx]!.prob;
  }
  const mp = modelParamOf(path);
  if (mp !== null) {
    if (mp.kind === 'person') {
      const r = net.resources?.find((x) => x.id === mp.id);
      return mp.field === 'rate' ? r?.rate : r === undefined ? undefined : presenceMean(r.staffing);
    }
    if (mp.kind === 'class') return net.source.classes?.find((c) => c.id === mp.id)?.[mp.field];
    return net.costs?.unitsPerWeek;
  }
  const dot = path.lastIndexOf('.');
  const owner = path.slice(0, dot);
  const field = path.slice(dot + 1);
  if (owner === 'source') return (net.source as unknown as Record<string, number>)[field];
  const st = net.stations.find((s) => s.id === owner);
  return st === undefined ? undefined : (st as unknown as Record<string, number>)[field];
}

/** Mean rate of the profile λ(t) — like `profileMeanRate` in sandbox.ts (a runtime import from there would be a cycle). */
function profileMean(p: NonNullable<SandboxNet['source']['profile']>): number {
  if (p.kind === 'sinusoid') return p.base;
  let prev = 0; let area = 0;
  for (const s of p.steps) { area += s.rate * Math.max(0, s.until - prev); prev = s.until; }
  // 12 significant digits: float noise (0.5000000000000001) is not wanted in `at` or in "was … now"
  return prev > 0 ? Number((area / prev).toPrecision(12)) : 0;
}

/**
 * The number a mark refers to (`at`) is the one that is IN EFFECT. With a profile λ(t) the flow
 * is generated by the profile and the `lambda` field is only a reference: a "measured" λ is a measurement of the profile mean. Comparing the field did not see
 * a profile edit (rates ×10 left it "measured"). A λ sweep under a profile scales the profile — the mean changes and
 * the measurement honestly goes stale. In case files the λ field equals the profile mean to 4 digits (the same 1e-3 tolerance) — earlier
 * "measured" λ marks do not go stale from the rule change.
 */
export function markedNumber(net: SandboxNet, path: string): number | undefined {
  if (path === 'source.lambda' && net.source.profile !== undefined) return profileMean(net.source.profile);
  return paramValue(net, path);
}

/** The network with one number replaced by `value` (for the sweep). Servers are integers ≥ 1. */
export function withParam(net: SandboxNet, path: string, value: number): SandboxNet {
  const x = extraParamOf(path);
  if (x !== null) return withExtra(net, path, x, value);
  if (isShare(path)) return withShare(net, path, value);
  const mp = modelParamOf(path);
  if (mp !== null) {
    if (!okBound(path, value)) throw new Error(`${path}: ${value} — нужно число${boundWord(path)}`);
    if (mp.kind === 'person') {
      if (!(net.resources ?? []).some((r) => r.id === mp.id)) throw new Error(`${path}: человека «${mp.id}» в пуле нет`);
      if (mp.field === 'presence') {
        const r = net.resources!.find((x) => x.id === mp.id)!;
        const staffing = withPresenceMean(r.staffing, value);
        if (staffing === undefined) throw new Error(`${path}: у «${mp.id}» в расписании нет вероятности «на месте» — присутствие не задано, двигать нечего`);
        return { ...net, resources: net.resources!.map((x) => (x.id === mp.id ? { ...x, staffing } : x)) };
      }
      return { ...net, resources: net.resources!.map((r) => (r.id === mp.id ? { ...r, rate: value } : r)) };
    }
    if (mp.kind === 'class') {
      if (!(net.source.classes ?? []).some((c) => c.id === mp.id)) throw new Error(`${path}: типа заявок «${mp.id}» нет`);
      return { ...net, source: { ...net.source, classes: net.source.classes!.map((c) => (c.id === mp.id ? { ...c, [mp.field]: value } : c)) } };
    }
    return { ...net, costs: { ...(net.costs ?? {}), unitsPerWeek: value } };
  }
  const late = lateParamOf(path);
  if (late !== null) return withLate(net, path, late, value);
  const dot = path.lastIndexOf('.');
  const owner = path.slice(0, dot);
  const field = path.slice(dot + 1);
  const v = field === 'servers' ? Math.max(1, Math.round(value)) : value;
  if (owner === 'source' && field === 'lambda' && net.source.profile !== undefined) {
    /*
     * Measured on the private reference case: with a profile λ(t) the lambda field is only a reference, the flow is generated by
     * the profile; a λ sweep gave a spread of exactly 0. "Flow × k" scales the whole profile in the same ratio.
     */
    const k = net.source.lambda > 0 ? v / net.source.lambda : 1;
    const pr = net.source.profile;
    const profile = pr.kind === 'piecewise'
      ? { ...pr, steps: pr.steps.map((st) => ({ ...st, rate: st.rate * k })) }
      : { ...pr, base: pr.base * k, amp: pr.amp * k };
    return { ...net, source: { ...net.source, lambda: v, profile } };
  }
  if (owner === 'source') return { ...net, source: { ...net.source, [field]: v } };
  return { ...net, stations: net.stations.map((s) => (s.id === owner ? { ...s, [field]: v } : s)) };
}

/**
 * The edge share = `value` (0…1), the step's other exits split 1 − value in the PREVIOUS proportion (Σ = 1) — like
 * a return for rework (`placeEdge`) and a share shift in the tornado (`shiftParam`, kind route). Unlike a return, the step's existing
 * loops shrink too: a range sweep moves one number rather than adding a route. A refusal comes with a reason.
 */
function withShare(net: SandboxNet, path: string, value: number): SandboxNet {
  if (!(Number.isFinite(value) && value >= 0 && value <= 1)) throw new Error(tr(`доля ${path}: ${value} — нужно число от 0 до 1`, `share ${path}: ${value}, a number from 0 to 1 is needed`));
  const why = shareMoveProblem(net, path);
  if (why !== null) throw new Error(tr(`доля ${path}: ${why}`, `share ${path}: ${why}`));
  const e = edgeOf(net, path) as { from: string; idx: number };
  const st = net.stations.find((s) => s.id === e.from)!;
  const rest = st.out.reduce((a, x, i) => a + (i === e.idx ? 0 : x.prob), 0);
  if (value < 1 && !(rest > 0)) throw new Error(tr(`доля ${path}: остальные выходы ${e.from} нулевые — отдать ${1 - value} некому`, `share ${path}: the other exits of ${e.from} are zero; nobody to give ${1 - value} to`));
  const k = rest > 0 ? (1 - value) / rest : 0;
  const out = st.out.map((x, i) => (i === e.idx ? { ...x, prob: value } : { ...x, prob: x.prob * k }));
  return { ...net, stations: net.stations.map((s) => (s.id === e.from ? { ...s, out } : s)) };
}

/** Client lateness shift/scale = `value` in the appointment arrivals of the source or a class. A refusal comes with a reason. */
function withLate(net: SandboxNet, path: string, late: { cls?: string; field: 'lateShift' | 'lateScale' }, value: number): SandboxNet {
  if (!okBound(path, value)) throw new Error(`${path}: ${value} — нужно число${boundWord(path)}`);
  const a = apptAt(net, late);
  if (a === undefined) throw new Error(`${path}: ${apptOwnerWord(late)} нет прихода по записи (appointment) — сдвиг клиента не к чему приложить`);
  const next = { ...a, [late.field]: value };
  if (late.cls === undefined) return { ...net, source: { ...net.source, appointment: next } };
  return { ...net, source: { ...net.source, classes: net.source.classes!.map((c) => (c.id === late.cls ? { ...c, appointment: next } : c)) } };
}

/** Write/remove a mark (pure function; the store counterpart is `setParamMark`). */
export function setMark(net: SandboxNet, path: string, mark: ParamMark | undefined): SandboxNet {
  if (!isPath(path)) {
    // the path cannot name a step id that contains a dot — give the reason rather than a generic refusal
    const dotted = !path.startsWith('source.') && (/^[^.]+\.[^.]+.*\.(serviceMean|serviceCv|servers)$/.test(path) || /\.to\..*\./.test(path) || /^[^.]+\..+\.to\./.test(path));
    if (/^class\..+\..+\.(lateShift|lateScale)$/.test(path)) throw new Error(`«${path}»: в id класса точка, путь его не называет — переименуй класс без точки`);
    throw new Error(`пометить можно λ/cv источника, τ/cv/c станции, долю перехода («S1.to.S2») и сдвиг клиента прихода по записи («source.lateShift|lateScale», «class.<id>.lateShift|lateScale»), присутствие человека в смене («person.<id>.presence»), числа агента («S.agent.speed», «S.sub.<id>.fit», «person.<id>.agent.reworkShare»), скорость в пуле («person.<id>.skill.<шаг>»), дорогу («T.meanTime», «T.cv») и поток класса по профилю («class.<id>.lambda»), а не «${path}»${dotted ? ' — в id шага точка, путь его не называет; переименуй шаг без точки' : ''}`);
  }
  // client lateness can be marked only where appointment arrivals exist (otherwise there is no number)
  const late = lateParamOf(path);
  if (mark !== undefined && late !== null && apptAt(net, late) === undefined) {
    throw new Error(`${path}: ${apptOwnerWord(late)} нет прихода по записи (appointment) — сдвиг клиента не к чему относить, не сохраняю`);
  }
  if (mark !== undefined) {
    if (!PARAM_TAGS.includes(mark.tag)) throw new Error(`метка «${String(mark.tag)}»: замер, условно, из интервью или не задано`);
    // a share can be marked only on an edge the path names unambiguously (otherwise the mark would land on the wrong edge)
    if (isShare(path)) { const e = edgeOf(net, path); if ('why' in e) throw new Error(tr(`доля ${path}: ${e.why} — не сохраняю`, `share ${path}: ${e.why}; not saved`)); }
    if (mark.lo !== undefined && mark.hi !== undefined && mark.lo > mark.hi) throw new Error(`вилка ${path}: мин ${mark.lo} больше макс ${mark.hi}`);
    for (const b of [mark.lo, mark.hi]) if (b !== undefined && !okBound(path, b)) throw new Error(`вилка ${path}: ${b} — нужно число${boundWord(path)}`);
    if (mark.source !== undefined) {
      if (mark.source.length > 200) throw new Error('источник метки — до 200 символов');
      const sec = looksLikeSecret(mark.source);
      if (sec !== null) throw new Error(`источник метки похож на секрет (${sec}) — не сохраняю`);
    }
    for (const s of mark.sources ?? []) {
      const why = sourceProblem(s);
      if (why !== null) throw new Error(`источник ${path}: ${why} — не сохраняю`);
    }
  }
  const params = { ...(net.params ?? {}) };
  if (mark === undefined) delete params[path];
  else params[path] = {
    tag: mark.tag,
    ...(mark.source ? { source: mark.source } : {}),
    ...(mark.lo !== undefined ? { lo: mark.lo } : {}),
    ...(mark.hi !== undefined ? { hi: mark.hi } : {}),
    ...(mark.sources !== undefined && mark.sources.length > 0 ? { sources: mark.sources.map(cleanSource) } : {}),
    ...(mark.decided === true && mark.tag !== 'gap' ? { decided: true as const } : {}),
    ...(mark.at !== undefined && Number.isFinite(mark.at) ? { at: mark.at }
      // "measured" without a measured number is a measurement of the CURRENT number (otherwise a later edit could not be seen)
      : pinned(mark) && markedNumber(net, path) !== undefined ? { at: markedNumber(net, path)! } : {}),
    ...(mark.trail !== undefined && mark.trail.length > 0 ? { trail: mark.trail } : {}),
  };
  const { params: _old, ...rest } = net;
  return Object.keys(params).length > 0 ? { ...rest, params } : rest;
}

const TRAIL_STEPS = ['variant', 'calibration', 'lever'];
/** Step trail — a list of {step, note, from, to, was{tag}}; non-empty */
function trailOk(t: unknown): boolean {
  if (!Array.isArray(t) || t.length === 0 || t.length > 20) return false;
  // a trail from a file is checked as strictly as the mark itself — the text is not a secret, sources go
  // through `sourceProblem`, no extra fields (the trail goes into the report and into result.labels as is)
  const only = (o: Record<string, unknown>, keys: readonly string[]): boolean => Object.keys(o).every((k) => keys.includes(k));
  const text = (v: unknown): boolean => typeof v === 'string' && v.length <= 300 && looksLikeSecret(v) === null;
  const fin = (v: unknown): boolean => typeof v === 'number' && Number.isFinite(v);
  return t.every((e) => {
    if (e === null || typeof e !== 'object' || Array.isArray(e)) return false;
    const o = e as Record<string, unknown>;
    const w = o['was'] as Record<string, unknown> | null;
    return only(o, ['step', 'note', 'from', 'to', 'was'])
      && TRAIL_STEPS.includes(o['step'] as string) && text(o['note'])
      && (o['from'] === null || fin(o['from'])) && fin(o['to'])
      && w !== null && typeof w === 'object' && !Array.isArray(w)
      && only(w, ['tag', 'source', 'sources', 'lo', 'hi', 'decided'])
      && (w['tag'] === null || PARAM_TAGS.includes(w['tag'] as ParamTag))
      && (w['source'] === undefined || (text(w['source']) && (w['source'] as string).length <= 200))
      && (w['sources'] === undefined || (Array.isArray(w['sources']) && w['sources'].every((s) => sourceProblem(s) === null)))
      && (w['lo'] === undefined || fin(w['lo'])) && (w['hi'] === undefined || fin(w['hi']))
      && (w['decided'] === undefined || w['decided'] === true);
  });
}

/** Parsing `net.params` on import: a broken entry is dropped and named, the rest are kept. */
export function parseParams(raw: unknown, warnings: string[]): Record<string, ParamMark> | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'object' || Array.isArray(raw)) { warnings.push('net.params: ожидался объект { "S1.serviceMean": {tag, lo, hi} } — отброшено'); return undefined; }
  const out: Record<string, ParamMark> = {};
  for (const [path, v] of Object.entries(raw as Record<string, unknown>)) {
    const m = v as Record<string, unknown> | null;
    const fin = (x: unknown): number | undefined => (typeof x === 'number' && Number.isFinite(x) ? x : undefined);
    if (!isPath(path) || m === null || typeof m !== 'object' || !PARAM_TAGS.includes(m['tag'] as ParamTag)) {
      warnings.push(`net.params["${path}"]: нужен путь λ/cv источника, τ/cv/c станции, доли перехода («S1.to.S2») или сдвига клиента («source.lateShift», «class.<id>.lateScale») и метка замер/условно/интервью — отброшено`);
      continue;
    }
    const lo = fin(m['lo']);
    const hi = fin(m['hi']);
    // a broken bound is named rather than silently turned into "no bound"
    for (const [k, raw0, v] of [['lo', m['lo'], lo], ['hi', m['hi'], hi]] as const) {
      if (raw0 !== undefined && (v === undefined || !okBound(path, v))) { warnings.push(`net.params["${path}"].${k}: ${JSON.stringify(raw0)} — не годная граница, отброшена`); }
    }
    const loOk = lo !== undefined && okBound(path, lo) ? lo : undefined;
    const hiOk = hi !== undefined && okBound(path, hi) ? hi : undefined;
    const src = typeof m['source'] === 'string' && m['source'] !== '' && m['source'].length <= 200 && looksLikeSecret(m['source']) === null ? m['source'] : undefined;
    if (typeof m['source'] === 'string' && m['source'] !== '' && src === undefined) warnings.push(`net.params["${path}"].source: длиннее 200 символов или похоже на секрет — отброшено`);
    if (loOk !== undefined && hiOk !== undefined && loOk > hiOk) { warnings.push(`net.params["${path}"]: мин ${loOk} > макс ${hiOk} — отброшено`); continue; }
    // sources in the passport format; a broken one is named and dropped alone, the rest are kept
    const sources: SourceTag[] = [];
    if (m['sources'] !== undefined) {
      if (!Array.isArray(m['sources'])) warnings.push(`net.params["${path}"].sources: ожидался список — отброшено`);
      else m['sources'].forEach((s, i) => {
        const why = sourceProblem(s);
        if (why === null) sources.push(cleanSource(s as SourceTag));
        else warnings.push(`net.params["${path}"].sources[${i}]: ${why} — отброшено`);
      });
    }
    out[path] = {
      tag: m['tag'] as ParamTag,
      ...(src !== undefined ? { source: src } : {}),
      ...(loOk !== undefined ? { lo: loOk } : {}),
      ...(hiOk !== undefined ? { hi: hiOk } : {}),
      ...(sources.length > 0 ? { sources } : {}),
      // "not set" is never decided — otherwise changing the tag silently made the number "decided"
      ...(m['decided'] === true && m['tag'] !== 'gap' ? { decided: true as const } : {}),
      ...(typeof m['at'] === 'number' && Number.isFinite(m['at']) ? { at: m['at'] } : {}),
      ...(trailOk(m['trail']) ? { trail: m['trail'] as TrailEntry[] } : {}),
    };
    // a broken trail is named (the mark stays, the trail is dropped)
    if (m['trail'] !== undefined && !trailOk(m['trail'])) warnings.push(`net.params["${path}"].trail: ожидался список шагов {step, note, from, to, was} — отброшено`);
    // a broken "at" is named (on load the mark becomes pinned to the file's number)
    if (m['at'] !== undefined && !(typeof m['at'] === 'number' && Number.isFinite(m['at']))) {
      warnings.push(`net.params["${path}"].at: ожидалось число замера — отброшено`);
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/** How many numbers of the node are marked "assumed" (for the badge on the node). */
export function assumedCount(net: SandboxNet, nodeId: string): number {
  // a "measured" number edited after the measurement is already "assumed" (`tagOf`)
  // a dead mark (no edge / two edges to that target) is not a number of the node
  const ids = new Set(net.stations.map((s) => s.id));
  return Object.keys(net.params ?? {}).filter((p) => p.startsWith(`${nodeId}.`) && lateParamOf(p)?.cls === undefined && markLive(net, ids, p) && tagOf(net, p) === 'assumed').length;
}

/** How many numbers of the node are "not set" (for the badge on the node). */
export function gapCount(net: SandboxNet, nodeId: string): number {
  const ids = new Set(net.stations.map((s) => s.id));
  return Object.keys(net.params ?? {}).filter((p) => p.startsWith(`${nodeId}.`) && lateParamOf(p)?.cls === undefined && markLive(net, ids, p) && tagOf(net, p) === 'gap').length;
}

/**
 * A mark about a number that exists in the network. A share mark lives while the step has exactly one edge to that target — once the edge is removed
 * (or a second one to the same target appears) the mark would pass to another edge, so it has no place.
 */
function markLive(net: SandboxNet, ids: ReadonlySet<string>, p: string): boolean {
  // a client lateness mark lives while its owner's appointment arrivals exist (class deleted / field removed — the mark is garbage)
  const late = lateParamOf(p);
  if (late !== null) return apptAt(net, late) !== undefined;
  // a newer number lives while it exists in the network (agent removed, transit deleted — the mark is garbage)
  if (extraParamOf(p) !== null) return paramValue(net, p) !== undefined;
  if (p.startsWith('source.')) return true;
  // a person/class mark lives while they exist; the unit — always (like the source)
  // rate removed / own type time dropped / unit erased — no number, a mark about it is garbage
  const mp = modelParamOf(p);
  if (mp !== null) return paramValue(net, p) !== undefined;
  if (/\.rate$/.test(p)) return ids.has(p.slice(0, p.lastIndexOf('.'))) && paramValue(net, p) !== undefined;
  // while TWO edges temporarily lead to the target (an edge was added, undo into that state), the path is ambiguous
  // but the transition is alive — do not drop the mark (the store decides its owner; edgeMarkProblems names the ambiguity)
  if (isShare(p)) {
    const e = edgePathOf(p);
    return e !== null && net.stations.some((s) => s.id === e.from && s.out.some((x) => x.to === e.to));
  }
  return ids.has(p.slice(0, p.lastIndexOf('.')));
}

/**
 * Marks of a step that no longer exists are garbage, and dangerous garbage: the deleted step's number goes to a new step, which
 * would inherit someone else's "measured" mark with its range. Source marks always stay.
 */
export function pruneMarks(net: SandboxNet): SandboxNet {
  if (net.params === undefined) return net;
  const ids = new Set(net.stations.map((s) => s.id));
  const kept = Object.entries(net.params).filter(([p]) => markLive(net, ids, p));
  if (kept.length === Object.keys(net.params).length) return net;
  const { params: _old, ...rest } = net;
  return kept.length > 0 ? { ...rest, params: Object.fromEntries(kept) } : rest;
}

/**
 * Marks after undo / redo. Marks are edited outside the history, so the current ones are taken; but if the rollback
 * restored a DIFFERENT number, the mark that number had comes back with it (otherwise the placeholder 1 after undo
 * would stand without "not set"). Marks of vanished steps are removed.
 */
export function restoreMarks(restored: SandboxNet, snapshot: SandboxNet['params'], cur: SandboxNet): SandboxNet {
  const params: Record<string, ParamMark> = { ...(cur.params ?? {}) };
  const paths = [
    'source.lambda', 'source.cv',
    ...restored.stations.flatMap((s) => STATION_FIELDS.map((f) => `${s.id}.${f}`)),
    // transition shares — rolling back a share restores its mark too
    ...restored.stations.flatMap((s) => [...new Set(s.out.map((e) => e.to))].map((to) => edgePath(s.id, to))),
    // client lateness — rolling back the number restores its mark too
    ...(['lateShift', 'lateScale'] as const).flatMap((f) => [latePath(f), ...(restored.source.classes ?? []).map((c) => latePath(f, c.id))]),
    // classes and the unit — rolling back the number restores its mark too. Rates do not: a rate is outside the history
    // (`keepDescriptions` keeps the current one), and rolling back the mark without the number would lose the source
    ...(restored.source.classes ?? []).flatMap((c) => [`class.${c.id}.serviceMean`, `class.${c.id}.share`, `class.${c.id}.lambda`]),
    UNIT,
    // transits, the step agent and its subtasks, the pool agent and speeds in the pool — rolling back the number restores the mark too
    ...(restored.transits ?? []).flatMap((t) => [`${t.id}.meanTime`, `${t.id}.cv`]),
    ...restored.stations.flatMap((s) => [
      ...(['speed', 'reworkShare', 'escalateShare', 'costPerCall'] as const).map((f) => `${s.id}.agent.${f}`),
      ...(s.subtasks ?? []).map((u) => `${s.id}.sub.${u.id}.fit`),
    ]),
    ...(restored.resources ?? []).flatMap((r) => [
      ...(['reworkShare', 'escalateShare', 'costPerCall'] as const).map((f) => `person.${r.id}.agent.${f}`),
      ...Object.keys(r.skills).map((s) => `person.${r.id}.skill.${s}`),
    ]),
  ];
  for (const p of paths) {
    const before = paramValue(restored, p);
    const now = paramValue(cur, p);
    if (before === now) continue;
    const m = snapshot?.[p];
    if (m === undefined) delete params[p]; else params[p] = { ...m };
  }
  const { params: _old, ...rest } = restored;
  return pruneMarks(Object.keys(params).length > 0 ? { ...rest, params } : rest);
}

const AGENT_WORD: Record<'speed' | 'reworkShare' | 'escalateShare' | 'costPerCall', string> = {
  speed: 'скорость агента', reworkShare: 'доля переделки агента', escalateShare: 'доля эскалации агента', costPerCall: 'цена вызова агента',
};
const AGENT_WORD_EN: typeof AGENT_WORD = { speed: 'agent speed', reworkShare: 'agent rework share', escalateShare: 'agent escalation share', costPerCall: 'agent cost per call' };
const agentWord = (k: keyof typeof AGENT_WORD): string => (getLang() === 'en' ? AGENT_WORD_EN : AGENT_WORD)[k];
const FIELD_WORD: Record<string, string> = {
  serviceMean: 'время', serviceCv: 'разброс', servers: 'люди', lambda: 'поток', cv: 'разброс прихода',
  lateShift: 'сдвиг клиента', lateScale: 'растяжка опоздания',
  rate: 'ставка', share: 'вес типа', unitsPerWeek: 'единица времени', presence: 'присутствие в смене',
};
const FIELD_WORD_EN: Record<string, string> = {
  serviceMean: 'time', serviceCv: 'spread', servers: 'people', lambda: 'flow', cv: 'arrival spread',
  lateShift: 'client shift', lateScale: 'lateness stretch',
  rate: 'rate', share: 'type weight', unitsPerWeek: 'time unit', presence: 'shift presence',
};
const fieldWord = (k: string): string | undefined => (getLang() === 'en' ? FIELD_WORD_EN : FIELD_WORD)[k];

/** Live marks of the network (dead ones — no edge, no class — are not model numbers). */
export function liveMarks(net: SandboxNet): string[] {
  const ids = new Set(net.stations.map((s) => s.id));
  return Object.keys(net.params ?? {}).filter((p) => markLive(net, ids, p));
}

/** Marks in words by owner (UI text is Russian): «Выдача (время, люди); вход (поток)». */
/** Whose number and which one, in words: { owner: «Выдача» | «вход» | «класс «vip»», word: «время» | «доля → Приёмка» }. */
export function markOwnerWord(net: SandboxNet, p: string): { owner: string; word: string } {
  const name = (id: string): string => (id === 'SINK' ? tr('выход', 'exit') : net.stations.find((s) => s.id === id)?.label?.trim() || id);
  const x = extraParamOf(p);
  if (x !== null) {
    const person = (id: string): string => net.resources?.find((r) => r.id === id)?.label?.trim() || id;
    switch (x.kind) {
      case 'stAgent': return { owner: name(x.id), word: agentWord(x.field) };
      case 'subFit': { const sub = net.stations.find((s) => s.id === x.id)?.subtasks?.find((u) => u.id === x.sub)?.label?.trim() || x.sub; return { owner: name(x.id), word: tr(`агент справляется с подзадачей «${sub}»`, `the agent handles the subtask "${sub}"`) }; }
      case 'poolAgent': return { owner: tr(`агент «${person(x.id)}»`, `agent "${person(x.id)}"`), word: agentWord(x.field) };
      case 'skill': {
        const agent = net.resources?.find((r) => r.id === x.id)?.executorType === 'agent';
        return { owner: tr(`${agent ? 'агент' : 'человек'} «${person(x.id)}»`, `${agent ? 'agent' : 'person'} "${person(x.id)}"`), word: tr(`скорость на «${name(x.st)}»`, `speed at "${name(x.st)}"`) };
      }
      case 'transit': { const tn = net.transits?.find((t) => t.id === x.id)?.label?.trim() || x.id; return { owner: tr(`дорога «${tn}»`, `road "${tn}"`), word: x.field === 'meanTime' ? tr('время в пути', 'travel time') : tr('разброс', 'spread') }; }
      case 'classFlow': return { owner: tr(`класс «${x.id}»`, `class "${x.id}"`), word: tr('поток (профиль по часам)', 'flow (hourly profile)') };
      case 'assetCap': return { owner: tr(`ресурс-место «${x.id}»`, `place resource "${x.id}"`), word: tr('мест (ёмкость)', 'places (capacity)') };
      case 'transitCap': { const tn = net.transits?.find((t) => t.id === x.id)?.label?.trim() || x.id; return { owner: tr(`дорога «${tn}»`, `road "${tn}"`), word: tr('вместимость', 'capacity') }; }
      case 'patience': return { owner: x.id === 'source' ? tr('вход', 'entry') : name(x.id), word: tr('терпение (среднее)', 'patience (mean)') };
      // price
      case 'price': return { owner: tr('цены', 'prices'), word: priceWord(x.key) };
      case 'waitPrice': return { owner: tr('цены', 'prices'), word: x.cls === '*' ? tr('час ожидания', 'waiting hour') : tr(`час ожидания «${x.cls}»`, `waiting hour "${x.cls}"`) };
      case 'leverCost': { const ln = net.levers?.find((l) => l.id === x.id)?.label?.trim() || x.id; return { owner: tr(`рычаг «${ln}»`, `lever "${ln}"`), word: tr('цена в неделю', 'cost per week') }; }
    }
  }
  const e = edgePathOf(p);
  const dot = p.lastIndexOf('.');
  const id = e !== null ? e.from : p.slice(0, dot);
  const late = lateParamOf(p);
  const mp = modelParamOf(p);
  if (mp !== null) {
    const word = fieldWord(p.slice(dot + 1)) ?? p.slice(dot + 1);
    if (mp.kind === 'person') { const pn = net.resources?.find((r) => r.id === mp.id)?.label?.trim() || mp.id; return { owner: tr(`человек «${pn}»`, `person "${pn}"`), word }; }
    if (mp.kind === 'class') return { owner: tr(`класс «${mp.id}»`, `class "${mp.id}"`), word: mp.field === 'serviceMean' ? tr('время', 'time') : word };
    return { owner: tr('модель', 'model'), word };
  }
  const owner = late?.cls !== undefined ? tr(`класс «${late.cls}»`, `class "${late.cls}"`) : p.startsWith('source.') ? tr('вход', 'entry') : name(id);
  const word = e !== null ? tr(`доля → ${name(e.to)}`, `share → ${name(e.to)}`) : fieldWord(p.slice(dot + 1)) ?? p.slice(dot + 1);
  return { owner, word };
}

function groupMarks(net: SandboxNet, paths: readonly string[]): string[] {
  const by = new Map<string, string[]>();
  for (const p of paths) {
    const { owner, word } = markOwnerWord(net, p);
    by.set(owner, [...(by.get(owner) ?? []), word]);
  }
  return [...by].map(([o, f]) => `${o} (${f.join(', ')})`);
}

const listWords = (xs: string[]): string => (xs.length > 6 ? `${xs.slice(0, 6).join('; ')} и ещё ${xs.length - 6}` : xs.join('; '));

/** The "decided" checkbox — sets or clears only `decided`; the rest of the mark (range, sources, measured number) is intact. */
export function withDecided(mark: ParamMark, on: boolean): ParamMark {
  const { decided: _d, ...rest } = mark;
  return on ? { ...rest, decided: true } : rest;
}

export const CONFIDENCE_LABEL: Record<Confidence, string> = { draft: 'черновик', confirmed: 'подтверждено', decided: 'решено' };

export interface ConfidenceCounts { confirmed: number; decided: number; draft: number }

/**
 * Confidence of the node's marked numbers (for the line on the node) — as `originOf` sees it: "decided" is set by a human,
 * "confirmed" — a log or two sources of different kinds from different roles, the rest (including "not set") — draft.
 * Unmarked numbers are not included, just as in the "assumed"/"not set" counters.
 */
export function confidenceCounts(net: SandboxNet, nodeId: string): ConfidenceCounts {
  const out: ConfidenceCounts = { confirmed: 0, decided: 0, draft: 0 };
  for (const p of liveMarks(net)) {
    if (!p.startsWith(`${nodeId}.`) || lateParamOf(p)?.cls !== undefined) continue;
    out[originOf(net, p).confidence]++;
  }
  return out;
}

/**
 * A line for the decision card and the report — confidence of every marked model number. null — no marks.
 * Draft is named first: the conclusion rests on it most weakly.
 */
export function confidenceNote(net: SandboxNet): string | null {
  const live = liveMarks(net);
  if (live.length === 0) return null;
  const parts: string[] = [];
  for (const c of ['draft', 'confirmed', 'decided'] as const) {
    const xs = groupMarks(net, live.filter((p) => originOf(net, p).confidence === c));
    if (xs.length > 0) parts.push(`${CONFIDENCE_LABEL[c]} — ${listWords(xs)}`);
  }
  return `Уверенность чисел: ${parts.join(' · ')}. Черновик — один источник или ни одного; подтверждено — журнал или два разных вида от разных ролей; решено — принято человеком.`;
}

/**
 * Honesty: "assumed" and "not set" reach the report. A line for the decision card — which model numbers
 * do not rest on a measurement. null — no such marks (unmarked numbers are not included: the canvas is silent about them too).
 */
export function marksNote(net: SandboxNet): string | null {
  const live = liveMarks(net);
  // the tag as `originOf` sees it (an edited "measured" falls under "assumed")
  const group = (tag: ParamTag): string[] => groupMarks(net, live.filter((p) => tagOf(net, p) === tag));
  const parts: string[] = [];
  const gap = group('gap');
  const assumed = group('assumed');
  const interview = group('interview');
  if (gap.length > 0) parts.push(`не задано (стоит заглушка) — ${listWords(gap)}`);
  if (assumed.length > 0) parts.push(`условно — ${listWords(assumed)}`);
  if (interview.length > 0) parts.push(`из интервью — ${listWords(interview)}`);
  if (parts.length === 0) return null;
  return `Не на замере: ${parts.join(' · ')}. Вывод держится на этих числах — проверь их; задай вилку «мин–макс», и «Что сильнее всего влияет» покажет, насколько вывод от них зависит.`;
}

/**
 * Whether it is the same number the mark refers to. Like `sameNumber` in uncertainty.ts (1e-3 relative), except that
 * people are integers and compared exactly (1000 → 1001 is already a different number); zero equals only zero (cv 0 → 5e-7 is an edit).
 */
export function sameMarkedNumber(path: string, a: number, b: number): boolean {
  if (/\.servers$/.test(path) && !isShare(path)) return a === b;
  // client lateness shift — hours of any sign; near zero a relative tolerance is meaningless — absolute 1e-3 h (3.6 s)
  if (lateParamOf(path)?.field === 'lateShift' && Math.abs(a - b) <= 1e-3) return true;
  // share — the validator's absolute tolerance for the share sum (1e-6): renormalization noise is not an edit; then the general rule
  if (isShare(path) && Math.abs(a - b) <= 1e-6) return true;
  const d = Math.max(Math.abs(a), Math.abs(b));
  return d < 1e-12 || Math.abs(a - b) / d <= 1e-3;
}

/** The mark was recorded at a different number (it was edited after the measurement) — the log/measurement says nothing about the new number. */
export function markStale(net: SandboxNet, path: string, mark: ParamMark | undefined = net.params?.[path]): boolean {
  if (mark?.at === undefined) return false;
  const v = markedNumber(net, path);
  return v === undefined || !sameMarkedNumber(path, v, mark.at);
}

/**
 * "Measured" and anything that has a source refers to a specific number — it must be remembered (`at`).
 * Previously only the log was pinned; "interview · foreman" + "document · regulation" stayed "confirmed" even after the number
 * was edited from 5 to 500.
 */
function pinned(m: ParamMark): boolean {
  // "decided" is about a specific number; without `at` an edit 5→500 did not clear it
  return m.tag === 'measured' || m.decided === true || (m.sources ?? []).length > 0;
}

/**
 * "Measured" marks and marks with a "log" source remember the number they refer to (`at`) — for checking after an edit.
 * An already recorded `at` is not touched: re-stamping would "legitimize" the edit. `stamped` — which paths received `at`.
 */
export function stampLogMarks(net: SandboxNet, stamped?: string[]): SandboxNet {
  if (net.params === undefined) return net;
  let changed = false;
  const params: Record<string, ParamMark> = {};
  for (const [p, m] of Object.entries(net.params)) {
    const v = markedNumber(net, p);
    if (m.at === undefined && v !== undefined && pinned(m)) { params[p] = { ...m, at: v }; changed = true; stamped?.push(p); }
    else params[p] = m;
  }
  return changed ? { ...net, params } : net;
}

/**
 * A human picked a tag in the editor. It is their statement about the CURRENT number: the old `at` is dropped,
 * and if the number was edited after the log, the "log" sources, their text and "decided" go too (they do not
 * refer to the new number). "Measured" is then pinned to the current number.
 */
export function retagMark(net: SandboxNet, path: string, tag: ParamTag | undefined): SandboxNet {
  if (tag === undefined) return setMark(net, path, undefined);
  const m = net.params?.[path];
  const stale = markStale(net, path, m);
  const { at: _at, decided, sources, source, ...rest } = m ?? {};
  // all sources of an edited number are about the previous number (not only the log)
  const kept = stale ? [] : (sources ?? []);
  const hadLog = (sources ?? []).some((s) => s.kind === 'log');
  const next: ParamMark = {
    ...rest,
    tag,
    ...(source !== undefined && !(stale && hadLog) ? { source } : {}),
    ...(kept.length > 0 ? { sources: kept } : {}),
    ...(decided === true && !stale ? { decided: true as const } : {}),
  };
  // "measured" is pinned to the current number in `setMark` (the old `at` was dropped above — otherwise the previous number would stick)
  return setMark(net, path, next);
}

/** Mark numbers as "not set" — only those that have no mark yet (someone else's mark is not overwritten). */
export function markGaps(net: SandboxNet, paths: readonly string[]): SandboxNet {
  let out = net;
  for (const p of paths) if (out.params?.[p] === undefined) out = setMark(out, p, { tag: 'gap' });
  return out;
}

/**
 * The owner entered their own number — "not set" is cleared. The range and source, if already given, are kept: a number
 * without a named source but with a known range is "assumed".
 */
export function dropGaps(net: SandboxNet, paths: readonly string[]): SandboxNet {
  let out = net;
  for (const p of paths) {
    const m = out.params?.[p];
    if (m?.tag !== 'gap') continue;
    // the source of a "not set" mark is the reason for the placeholder ("log: no…"); it does not refer to the owner's number
    // "decided" and the placeholder's sources do not refer to the owner's number either (they entered the number, not decided it)
    const { source: _why, decided: _d, sources: _s, at: _at, ...range } = m;
    out = setMark(out, p, m.lo !== undefined || m.hi !== undefined ? { ...range, tag: 'assumed' } : undefined);
  }
  return out;
}

/**
 * Why a mark's range cannot be swept (null — it can, or there is no range). A single source of truth for
 * the sweep (`sweepPlan`), the tornado (`paramRanges`), calibration and the import warning (`edgeMarkProblems`):
 *   • source cv under a profile λ(t) — the engine does not read it (NSPP sets the variability itself);
 *   • a share the path does not name (no edge / two edges to that target);
 *   • a share that cannot be moved to the range bound (shares by class, windows; a single exit / zero neighbours).
 */
/** For a step with the "log quantiles" shape the points set the variability — serviceCv has no effect in the simulation. */
export const QUANTILES_CV_DEAD = 'форма «по квантилям журнала»: разброс задают точки (serviceQuantiles), serviceCv в симуляции не действует';

/**
 * As with servers under a schedule: `<step>.serviceCv` of a step with `shape: 'quantiles'` is a dead number.
 * Moving it (tornado, sweep, calibration, lever) means "checking" something that does not affect the result. A reason or null.
 */
export function deadCvProblem(net: SandboxNet, path: string): string | null {
  const m = /^(.+)\.serviceCv$/.exec(path);
  if (m === null) return null;
  const st = net.stations.find((s) => s.id === m[1]);
  return st !== undefined && st.shape === 'quantiles' ? `«${path}» не действует: у шага «${st.id}» ${QUANTILES_CV_DEAD}` : null;
}

export function rangeProblem(net: SandboxNet, path: string, mark: ParamMark): string | null {
  if (mark.lo === undefined || mark.hi === undefined) return null;
  if (path === 'source.cv' && net.source.profile !== undefined) {
    return 'source.cv: при профиле λ(t) разброс прихода cv не действует (поток рождает профиль) — вилка не перебирается';
  }
  const deadCv = deadCvProblem(net, path);
  if (deadCv !== null) return `${deadCv} — вилка не перебирается`;
  // client lateness — appointment arrivals exist and the lateness kind allows the range bounds (exponential/lognormal — only 0)
  const late = lateParamOf(path);
  if (late !== null) {
    const a = apptAt(net, late);
    if (a === undefined) return `${path}: ${apptOwnerWord(late)} нет прихода по записи (appointment) — вилка не перебирается`;
    const k = a.lateness.kind;
    if (late.field === 'lateShift' && (k === 'exponential' || k === 'lognormal') && (mark.lo !== 0 || mark.hi !== 0)) {
      return `${path}: сдвиг ${k} (носитель ≥ 0) не сдвинуть — задайте lateness как empirical (точки квантилей) или deterministic; вилка не перебирается`;
    }
    return null;
  }
  if (!isShare(path)) return null;
  // no edge / two edges to that target — `withParam` names it itself (its Russian message: «доля S1.to.S2: из S1 в S2 ведут 2 ребра…»)
  try { withParam(net, path, mark.lo); withParam(net, path, mark.hi); } catch (x) { return x instanceof Error ? x.message : String(x); }
  return null;
}

/**
 * Share marks that have something wrong with them — for the import warning. The path does not name
 * an edge (none / two to that target: `pruneMarks` will remove such a mark), or the range cannot be swept. Pure function.
 */
export function edgeMarkProblems(net: SandboxNet): Array<{ path: string; why: string }> {
  const out: Array<{ path: string; why: string }> = [];
  for (const [path, mark] of Object.entries(net.params ?? {})) {
    if (!isShare(path)) continue;
    const e = edgeOf(net, path);
    if ('why' in e) { out.push({ path, why: e.why }); continue; }
    const why = rangeProblem(net, path, mark);
    if (why !== null) out.push({ path, why });
  }
  return out;
}

/**
 * Sweep plan: each parameter with a range gives two networks (min, max) with the others at base. A share is moved with renormalization
 * of the step's other exits (`withParam`); a share that cannot be moved this way is skipped by the plan and named in `refused`.
 */
export function sweepPlan(net: SandboxNet, refused?: string[]): Array<{ path: string; mark: ParamMark; base: number; lo: { value: number; net: SandboxNet }; hi: { value: number; net: SandboxNet } }> {
  const out = [];
  for (const [path, mark] of Object.entries(net.params ?? {})) {
    if (mark.lo === undefined || mark.hi === undefined) continue;
    // an ambiguous share, source cv under a profile — a refusal with a reason, not silence
    const why = rangeProblem(net, path, mark);
    if (why !== null) { refused?.push(why); continue; }
    // the engine does not read prices and the lever cost (scenario profit uses the base's single price spec): a bound on them in a run is
    // an empty recomputation; their ranges are computed by `logic/money-trust.ts` over the same replications
    const xk = extraParamOf(path)?.kind;
    if (xk === 'price' || xk === 'waitPrice' || xk === 'leverCost') { refused?.push(`${path}: цена — прогон её не читает; вилка цены входит в интервал денег (по тем же повторам), не в перебор краёв`); continue; }
    const base = paramValue(net, path);
    if (base === undefined) continue;
    let lo: SandboxNet; let hi: SandboxNet;
    try { lo = withParam(net, path, mark.lo); hi = withParam(net, path, mark.hi); } catch (e) {
      refused?.push(e instanceof Error ? e.message : String(e));
      continue;
    }
    out.push({ path, mark, base, lo: { value: mark.lo, net: lo }, hi: { value: mark.hi, net: hi } });
  }
  return out;
}
