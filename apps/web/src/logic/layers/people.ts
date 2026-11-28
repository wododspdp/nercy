/**
 * The "People" layer: who is overloaded and irreplaceable?
 *
 *  • the "person × process" matrix comes from the pool skills (`SandboxNet.resources[].skills`), and for a
 *    log — from OCEL events (`peopleMatrixFromLog`);
 *  • service accounts (robots, integrations) are kept SEPARATE from people: they are excluded from the matrix, the
 *    load and the bus factor. An account is a service one only EXPLICITLY: the resource's value field
 *    `service: true`, or for a log the caller's list/rule. No guessing by name (a dictionary of "robot/bot/…"
 *    was wrong half of the time); `serviceCandidates` only SUGGESTS — a human confirms;
 *  • switching penalty — Weinberg's table IN THE CONFIG (`config.people.switchPenalty`): the share of
 *    time lost to switching between k processes. Similar processes (the same "family" in the station
 *    values, field `family`, case-insensitive) count as one;
 *  • load after the penalty = load from the run / (1 − penalty). If the person already has a switching
 *    price in the model (`switchCost`), the DES accounts for it and the penalty is not applied a second time;
 *  • the bus factor of a process = how many PEOPLE have the skill for the station.
 *
 * Station zone (pool stations only — stations with their own servers have no people in the model):
 *   red  — bus factor 0; or 1 on a critical process (the station's `critical` field); or one of its
 *          people has a load after the penalty ≥ the threshold;
 *   warn — bus factor 1; or one of its people has more processes than the threshold;
 *   ok   — otherwise. No people in the model — the layer has no data (and is neutral).
 * The `service`/`critical` flags are yes/no only, "family" is text only, the penalty table is numbers within
 * 0..1: anything else is a loud error in the summary and the layer is neutral (not a silent "no").
 */
import { layerKey, type LayerDef, type LayerFigure, type LayerInput, type Zone } from './types.js';
import type { Ocel, OcelEvent } from '../ocel.js';
import { actorValue } from '../ocel.js';

export interface PersonRow {
  id: string;
  /** stations the person has a skill for (skill > 0), in network order */
  stations: string[];
  /** distinct processes, taking "families" into account */
  processes: number;
  /** share of time lost to switching, by the table */
  penalty: number;
  /** load from the run; null — there is no run */
  load: number | null;
  /** load after the penalty; null — there is no run */
  loadAfter: number | null;
  /** the penalty is already in the model (the person's switchCost) — not applied a second time */
  penaltyInModel: boolean;
}

export interface PeopleView {
  people: PersonRow[];
  /** service accounts of the pool — kept separately */
  service: string[];
  /** pool station → people who have the skill for it */
  busFactor: Record<string, string[]>;
  /** layer data errors — shown loudly in the summary; with errors the layer is neutral */
  issues: string[];
}

const fields = (input: LayerInput, target: string) => input.values[layerKey(input.systemId, 'people', target)] ?? {};

/** Share lost to switching for k distinct processes (k ≥ 1). */
export function switchPenalty(table: readonly number[], k: number): number {
  if (k <= 1 || table.length === 0) return 0;
  return table[Math.min(k, table.length) - 1]!;
}

/** The view is computed once per input (recomputing it per node took 5 s on 300 × 80). */
const cache = new WeakMap<LayerInput, PeopleView>();

export function peopleView(input: LayerInput): PeopleView {
  const hit = cache.get(input);
  if (hit !== undefined) return hit;
  const v = computeView(input);
  cache.set(input, v);
  return v;
}

/** Value for an error text: NaN/∞ as is (JSON.stringify prints them as "null"). */
function shown(x: unknown): string {
  if (typeof x === 'number' && !Number.isFinite(x)) return Number.isNaN(x) ? 'NaN' : x > 0 ? '∞' : '-∞';
  if (Array.isArray(x)) return `[${x.map(shown).join(',')}]`;
  return JSON.stringify(x) ?? String(x);
}

function computeView(input: LayerInput): PeopleView {
  // each reason is listed once (Set), in a stable order: table → network steps → performers
  const issues = new Set<string>();
  const pool = input.net.stations.filter((s) => s.staffedBy === 'pool').map((s) => s.id);
  const order = input.net.stations.map((s) => s.id);
  const res = input.net.resources ?? [];
  const flag = (target: string, name: 'service' | 'critical'): boolean => {
    const x = fields(input, target)[name];
    if (x === undefined || x === null || typeof x === 'boolean') return x === true;
    issues.add(`«${target}»: ${name === 'service' ? 'служебный' : 'критичный'} — только да/нет, а записано ${shown(x)}`);
    return false;
  };
  const table = input.config.people.switchPenalty;
  if (!table.every((x) => Number.isFinite(x) && x >= 0 && x <= 1)) issues.add(`таблица штрафа переключения — доли 0..1, а в конфиге ${shown(table)}`);
  // family and "critical" are checked for EVERY step of the network once (previously: family only for steps someone
  // has a skill for and once per performer, criticality only for pool steps; corruption without a performer passed silently)
  const family = new Map<string, string>();
  for (const st of order) {
    const f = fields(input, st)['family'];
    if (f !== undefined && f !== null && typeof f !== 'string') issues.add(`«${st}»: семья процесса — текст, а записано ${shown(f)}`);
    family.set(st, typeof f === 'string' && f.trim() !== '' ? `f:${f.trim().toLowerCase()}` : `s:${st}`);
    flag(st, 'critical');
  }
  const familyOf = (st: string): string => family.get(st) ?? `s:${st}`;
  const util = new Map((input.resources ?? []).map((r) => [r.id, r.utilization]));
  const people: PersonRow[] = [];
  const service: string[] = [];
  for (const r of res) {
    if (flag(r.id, 'service')) { service.push(r.id); continue; }
    const stations = order.filter((st) => (r.skills[st] ?? 0) > 0);
    const processes = new Set(stations.map(familyOf)).size;
    const inModel = r.switchCost !== undefined && r.switchCost > 0;
    const penalty = inModel ? 0 : switchPenalty(table, processes);
    const load = util.get(r.id);
    const ok = load !== undefined && Number.isFinite(load);
    people.push({
      id: r.id, stations, processes, penalty, penaltyInModel: inModel,
      load: ok ? load : null,
      loadAfter: !ok ? null : penalty >= 1 ? Infinity : load / (1 - penalty),
    });
  }
  const busFactor: Record<string, string[]> = {};
  for (const st of pool) busFactor[st] = people.filter((p) => p.stations.includes(st)).map((p) => p.id);
  return { people, service, busFactor, issues: [...issues] };
}

export function peopleHasData(input: LayerInput): boolean {
  const v = peopleView(input);
  return v.issues.length === 0 && v.people.length > 0 && input.net.stations.some((s) => s.staffedBy === 'pool');
}

export function peopleZone(input: LayerInput, id: string): Zone {
  if (!peopleHasData(input)) return 'none';
  const v = peopleView(input);
  const who = v.busFactor[id];
  if (who === undefined) return 'none'; // not a pool station
  const { loadRed, maxProcesses } = input.config.people;
  const rows = v.people.filter((p) => who.includes(p.id));
  const critical = fields(input, id)['critical'] === true;
  if (who.length === 0 || (who.length === 1 && critical) || rows.some((p) => p.loadAfter !== null && p.loadAfter >= loadRed)) return 'red';
  if (who.length === 1 || rows.some((p) => p.processes > maxProcesses)) return 'warn';
  return 'ok';
}

// the binary tail is removed before rounding: 0.7 / 0.8 = 0.8749999999999999 is 88 %, not 87 %.
// One function for the layer summary and the lenses (they used to differ: 87 % versus 88 %, "—" versus "∞")
export const pct = (x: number): string => (Number.isNaN(x) ? '—' : Number.isFinite(x) ? `${Math.round(Number((x * 100).toPrecision(12)))}%` : '∞');

export function peopleSummary(input: LayerInput): LayerFigure[] {
  const v = peopleView(input);
  if (v.issues.length > 0) return [{ label: '⛔ Данные слоя «Люди»', value: v.issues.join('; ') }];
  if (v.people.length === 0) return [{ label: 'Люди', value: 'нет людей в модели' }];
  const worst = v.people.reduce<PersonRow | null>((m, p) => (p.loadAfter !== null && (m === null || p.loadAfter > (m.loadAfter ?? -1)) ? p : m), null);
  const single = Object.entries(v.busFactor).filter(([, w]) => w.length <= 1).map(([s]) => s);
  return [
    { label: 'Людей / служебных', value: `${v.people.length} / ${v.service.length}` },
    // the same term as in the lens and on the card ("penalty" means nothing to the reader)
    { label: 'Макс. загрузка с переключениями', value: worst === null ? 'нет прогона' : `${pct(worst.loadAfter!)} (${worst.id})` },
    { label: 'Процессы без замены (автобус ≤ 1)', value: single.length === 0 ? '0' : `${single.length}: ${single.join(', ')}` },
  ];
}

export const peopleLayer: LayerDef = {
  id: 'people',
  name: 'Люди',
  color: 'var(--layer-people, #0f766e)',
  stages: [4],
  status: 'active',
  targets: ['node'],
  summary: peopleSummary,
  zone: peopleZone,
  hasData: peopleHasData,
};

/* ───────────── matrix from a log ───────────── */

/**
 * A HINT, not a decision: names that look like service accounts (robots, integrations, API…). A human
 * decides — what is confirmed is passed to `peopleMatrixFromLog` via `isService`.
 */
const SERVICE_HINT = /робот|(?:^|[^а-яё])(?:чат)?бот(?:[^а-яё]|$)|служебн|сервисн|техническ|системн[а-яё]* пользоват|интеграц|автоматизац|скрипт|импорт|триггер|\bapi\b|webhook|\bcron\b|zapier|\bn8n\b|make\.com|noreply|no-reply|\bbot\b|robot|integration|salesbot|\bsystem\b/i;

export function serviceCandidates(actors: Iterable<string>): string[] {
  return [...new Set(actors)].filter((a) => SERVICE_HINT.test(a)).sort();
}

export interface LogMatrix {
  /** person → process → number of events */
  people: Record<string, Record<string, number>>;
  /** service account → number of events */
  service: Record<string, number>;
  /** process → people who performed it (the bus factor by the log) */
  busFactor: Record<string, string[]>;
  /** events without a performer */
  noActor: number;
}

/**
 * The "person × process" matrix from a log. `processOf` decides which event is a process step
 * (null or empty — not a step: it does not enter the people matrix, while service accounts count all events).
 * An account is a service one only by the caller's `isService` (the confirmed list). Names are trimmed.
 * Maps are used inside: a name from an external log ("__proto__", "constructor") does not touch prototypes.
 */
export function peopleMatrixFromLog(
  m: Ocel,
  opts: { actorAttr: string; processOf: (e: OcelEvent) => string | null; isService: (actor: string) => boolean },
): LogMatrix {
  const people = new Map<string, Map<string, number>>();
  const service = new Map<string, number>();
  let noActor = 0;
  for (const e of m.events) {
    const a = actorValue(e.attributes.find((x) => x.name === opts.actorAttr)?.value);
    if (a === '') { noActor++; continue; }
    if (opts.isService(a)) { service.set(a, (service.get(a) ?? 0) + 1); continue; }
    const p = opts.processOf(e)?.trim() ?? '';
    if (p === '') continue;
    const row = people.get(a) ?? new Map<string, number>();
    row.set(p, (row.get(p) ?? 0) + 1);
    people.set(a, row);
  }
  const bus = new Map<string, string[]>();
  for (const [who, row] of people) for (const p of row.keys()) bus.set(p, [...(bus.get(p) ?? []), who]);
  // Object.fromEntries creates OWN properties (for "__proto__" too) — the prototype is not affected
  return {
    people: Object.fromEntries([...people].map(([k, row]) => [k, Object.fromEntries(row)])),
    service: Object.fromEntries(service),
    busFactor: Object.fromEntries([...bus].map(([p, w]) => [p, w.sort()])),
    noActor,
  };
}
