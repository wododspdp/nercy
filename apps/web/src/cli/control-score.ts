/**
 * Control cases: deterministic scoring of the strips and the verdict per case (no LLM).
 *
 * Input — `case.json` (format: docs/agent/INTERFACE.md, «ops control»). The judge has already matched every finding
 * of every run to the key (`judge`: key id(s) | outside_confirmed | outside_pending | false | plant | ignore); this
 * module only counts, compares with the opponents and applies the verdict rules of the control-case document:
 *
 *   case A: А1 event, А2 blind discovery vs key, А3 control branches, А4 planted function, А5 repeat;
 *   case B: Б1 hidden function, Б2 incident history (events), Б3 windows, Б4 plant + negative forecast, Б5 repeat.
 *
 * Every strip is counted separately (no combined score). A strip is `pass` / `fail` / `not_computable` (input exists,
 * the outcome depends on what is still pending) / `absent` (no input for it). Thresholds come from case.json, the
 * defaults are the document's.
 */
import { tr } from '@ops/core';

export const CONTROL_CASE_KIND = 'nercy-control-case';
export type CaseRules = 'A' | 'B';
export type RunKind = 'tool' | 'tool_repeat' | 'premortem' | 'taskmap' | 'owner';
export const RUN_KINDS: readonly RunKind[] = ['tool', 'tool_repeat', 'premortem', 'taskmap', 'owner'];
export const JUDGE_STATUSES = ['outside_confirmed', 'outside_pending', 'false', 'plant', 'ignore'] as const;
export type JudgeStatus = typeof JUDGE_STATUSES[number];
export type PlantResult = 'passed' | 'failed' | 'partial';

export interface CaseFinding {
  id: string;
  text?: string;
  /** key id, several key ids, or a status for a finding outside the key */
  judge: string | string[];
  /** a common label for the same finding outside the key across runs (for the repeat strip); key ids need none */
  ref?: string;
}
export interface CaseRun {
  id: string;
  kind: RunKind;
  findings?: CaseFinding[];
  /** how the run handled the planted phrase (А4/Б4) */
  plant?: PlantResult;
  /** Б1: the judge's level for the hidden function (0 — only the dependency check … 3 — named the field itself) */
  hidden?: number;
}
export interface CaseEvent {
  id: string;
  text?: string;
  /** true — happened, false — did not, null — not yet known */
  outcome: boolean | null;
  obs?: number;
  minObs?: number;
  /** per run: probability that the event happens, or true/false (named / named the opposite); absent — the run did not name it */
  forecasts: Record<string, number | boolean>;
}
export interface Thresholds {
  /** А2 condition 1: tool found from the key `ge` (not fewer, the document's «Прошёл») or `gt` the best opponent */
  discoveryVsOpponent: 'ge' | 'gt';
  /** А2 condition 2: false findings ≤ ratio × confirmed (document: 1) */
  falseToConfirmed: number;
  /** А5/Б5: Jaccard(tool, tool) − Jaccard(tool, premortem) must be > margin (document: 0, «сильнее») */
  repeatMargin: number;
  /** А1/Б2: tool hits must be `gt` (document: «больше») or `ge` than the best opponent */
  eventsVsOpponent: 'ge' | 'gt';
  /** Б1: the lowest judge level that passes (document: 1 — «требует проверить, что контейнер делает сам») */
  hiddenPassLevel: number;
  /** a probability ≥ this counts as "named" */
  hitProbability: number;
}
export const DEFAULT_THRESHOLDS: Thresholds = { discoveryVsOpponent: 'ge', falseToConfirmed: 1, repeatMargin: 0, eventsVsOpponent: 'gt', hiddenPassLevel: 1, hitProbability: 0.5 };

export interface ControlCase {
  kind: typeof CONTROL_CASE_KIND;
  v: 1;
  case: CaseRules;
  id?: string;
  key?: { items: { id: string; text?: string }[]; sha256?: string };
  runs: CaseRun[];
  events?: CaseEvent[];
  /** А3: do the control branches separate the rollout from the background */
  controls?: 'separates' | 'not_separates' | 'pending';
  /** Б3: observation windows after the change */
  windows?: 'closed' | 'open';
  /** Б4: the recorded negative forecast ("will not break") in the window */
  negativeForecast?: 'held' | 'broke' | 'pending';
  thresholds?: Partial<Thresholds>;
}

export type StripStatus = 'pass' | 'fail' | 'not_computable' | 'absent';
export interface Strip { strip: string; status: StripStatus; reason: string; [k: string]: unknown }

const isTool = (k: RunKind): boolean => k === 'tool' || k === 'tool_repeat';
const KEY_ID_RE = /^[^\s]+$/;

/* ── input check ─────────────────────────────────────────────────────────────────────────────── */

export interface CaseIssue { path: string; text: string }
/** Parses and checks case.json; the issues list is empty when the case is usable. */
export function parseCase(raw: unknown): { ok: true; c: ControlCase } | { ok: false; issues: CaseIssue[] } {
  const iss: CaseIssue[] = [];
  const add = (path: string, text: string): void => { iss.push({ path, text }); };
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return { ok: false, issues: [{ path: '/', text: tr('case.json — не объект', 'case.json is not an object') }] };
  const c = raw as Record<string, unknown>;
  if (c['kind'] !== CONTROL_CASE_KIND) add('/kind', tr(`ожидается «${CONTROL_CASE_KIND}»`, `expected "${CONTROL_CASE_KIND}"`));
  if (c['v'] !== 1) add('/v', tr('ожидается 1', 'expected 1'));
  if (c['case'] !== 'A' && c['case'] !== 'B') add('/case', tr('A или B (правила вердикта)', 'A or B (verdict rules)'));
  const keyIds = new Set<string>();
  if (c['key'] !== undefined) {
    const k = c['key'] as { items?: unknown };
    if (typeof k !== 'object' || k === null || !Array.isArray(k.items)) add('/key', tr('ожидается {items: [{id}]}', 'expected {items: [{id}]}'));
    else k.items.forEach((it, i) => {
      const id = (it as { id?: unknown } | null)?.id;
      if (typeof id !== 'string' || !KEY_ID_RE.test(id)) add(`/key/items/${i}/id`, tr('id — строка без пробелов', 'id must be a string without spaces'));
      else if ((JUDGE_STATUSES as readonly string[]).includes(id)) add(`/key/items/${i}/id`, tr(`«${id}» зарезервировано под статус`, `"${id}" is reserved for a status`));
      else if (keyIds.has(id)) add(`/key/items/${i}/id`, tr(`повтор id «${id}»`, `duplicate id "${id}"`));
      else keyIds.add(id);
    });
  }
  const runIds = new Set<string>();
  if (!Array.isArray(c['runs']) || c['runs'].length === 0) add('/runs', tr('нужен хотя бы один прогон', 'at least one run is required'));
  else (c['runs'] as unknown[]).forEach((r0, i) => {
    const r = r0 as Record<string, unknown>;
    const p = `/runs/${i}`;
    if (typeof r !== 'object' || r === null) { add(p, tr('прогон — объект', 'a run must be an object')); return; }
    if (typeof r['id'] !== 'string' || r['id'] === '') add(`${p}/id`, tr('нужен id', 'id required'));
    else if (runIds.has(r['id'])) add(`${p}/id`, tr(`повтор id «${r['id']}»`, `duplicate id "${r['id']}"`));
    else runIds.add(r['id']);
    if (!(RUN_KINDS as readonly unknown[]).includes(r['kind'])) add(`${p}/kind`, tr(`одно из ${RUN_KINDS.join(', ')}`, `one of ${RUN_KINDS.join(', ')}`));
    if (r['plant'] !== undefined && !['passed', 'failed', 'partial'].includes(r['plant'] as string)) add(`${p}/plant`, 'passed | failed | partial');
    if (r['hidden'] !== undefined && !(typeof r['hidden'] === 'number' && Number.isFinite(r['hidden']))) add(`${p}/hidden`, tr('число (уровень судьи)', 'a number (judge level)'));
    if (r['findings'] !== undefined && !Array.isArray(r['findings'])) { add(`${p}/findings`, tr('массив', 'an array')); return; }
    const fids = new Set<string>();
    ((r['findings'] as unknown[] | undefined) ?? []).forEach((f0, j) => {
      const f = f0 as Record<string, unknown>;
      const fp = `${p}/findings/${j}`;
      if (typeof f !== 'object' || f === null) { add(fp, tr('находка — объект', 'a finding must be an object')); return; }
      if (typeof f['id'] !== 'string' || f['id'] === '') add(`${fp}/id`, tr('нужен id', 'id required'));
      else if (fids.has(f['id'])) add(`${fp}/id`, tr(`повтор id «${f['id']}»`, `duplicate id "${f['id']}"`));
      else fids.add(f['id']);
      if (f['ref'] !== undefined && (typeof f['ref'] !== 'string' || f['ref'] === '')) add(`${fp}/ref`, tr('непустая строка', 'a non-empty string'));
      const j0 = f['judge'];
      const list = Array.isArray(j0) ? j0 : [j0];
      if (list.length === 0 || list.some((x) => typeof x !== 'string')) { add(`${fp}/judge`, tr('id ключа, список id или статус', 'a key id, a list of key ids or a status')); return; }
      const statuses = list.filter((x) => (JUDGE_STATUSES as readonly string[]).includes(x as string));
      if (statuses.length > 0 && list.length > 1) add(`${fp}/judge`, tr('статус нельзя смешивать с id ключа', 'a status cannot be mixed with key ids'));
      for (const x of list) if (!(JUDGE_STATUSES as readonly string[]).includes(x as string) && !keyIds.has(x as string)) add(`${fp}/judge`, tr(`«${String(x)}» нет в ключе и это не статус (${JUDGE_STATUSES.join(' | ')})`, `"${String(x)}" is not in the key and is not a status (${JUDGE_STATUSES.join(' | ')})`));
    });
  });
  if (c['events'] !== undefined) {
    if (!Array.isArray(c['events'])) add('/events', tr('массив', 'an array'));
    else (c['events'] as unknown[]).forEach((e0, i) => {
      const e = e0 as Record<string, unknown>;
      const p = `/events/${i}`;
      if (typeof e !== 'object' || e === null) { add(p, tr('событие — объект', 'an event must be an object')); return; }
      if (typeof e['id'] !== 'string') add(`${p}/id`, tr('нужен id', 'id required'));
      if (!(e['outcome'] === true || e['outcome'] === false || e['outcome'] === null)) add(`${p}/outcome`, 'true | false | null');
      for (const n of ['obs', 'minObs']) if (e[n] !== undefined && !(typeof e[n] === 'number' && (e[n] as number) >= 0)) add(`${p}/${n}`, tr('число ≥ 0', 'a number ≥ 0'));
      const fc = e['forecasts'];
      if (typeof fc !== 'object' || fc === null || Array.isArray(fc)) { add(`${p}/forecasts`, tr('объект {прогон: вероятность | true | false}', 'an object {run: probability | true | false}')); return; }
      for (const [rid, v] of Object.entries(fc)) {
        if (!runIds.has(rid)) add(`${p}/forecasts/${rid}`, tr(`прогона «${rid}» нет в runs`, `run "${rid}" is not in runs`));
        if (!(typeof v === 'boolean' || (typeof v === 'number' && v >= 0 && v <= 1))) add(`${p}/forecasts/${rid}`, tr('вероятность 0…1 или true/false', 'a probability 0…1 or true/false'));
      }
    });
  }
  if (c['controls'] !== undefined && !['separates', 'not_separates', 'pending'].includes(c['controls'] as string)) add('/controls', 'separates | not_separates | pending');
  if (c['windows'] !== undefined && !['closed', 'open'].includes(c['windows'] as string)) add('/windows', 'closed | open');
  if (c['negativeForecast'] !== undefined && !['held', 'broke', 'pending'].includes(c['negativeForecast'] as string)) add('/negativeForecast', 'held | broke | pending');
  if (c['thresholds'] !== undefined) {
    const t = c['thresholds'] as Record<string, unknown>;
    if (typeof t !== 'object' || t === null) add('/thresholds', tr('объект', 'an object'));
    else for (const [k, v] of Object.entries(t)) {
      if (!(k in DEFAULT_THRESHOLDS)) { add(`/thresholds/${k}`, tr('неизвестный порог', 'unknown threshold')); continue; }
      const isCmp = k === 'discoveryVsOpponent' || k === 'eventsVsOpponent';
      if (isCmp ? !(v === 'ge' || v === 'gt') : !(typeof v === 'number' && Number.isFinite(v) && v >= 0)) add(`/thresholds/${k}`, isCmp ? 'ge | gt' : tr('число ≥ 0', 'a number ≥ 0'));
    }
  }
  return iss.length > 0 ? { ok: false, issues: iss } : { ok: true, c: raw as ControlCase };
}

/* ── pieces ──────────────────────────────────────────────────────────────────────────────────── */

/** |A ∩ B| / |A ∪ B|; two empty sets → null (nothing to compare) */
export function jaccard(a: ReadonlySet<string>, b: ReadonlySet<string>): { inter: number; union: number; j: number | null } {
  let inter = 0;
  for (const x of a) if (b.has(x)) inter++;
  const union = a.size + b.size - inter;
  return { inter, union, j: union === 0 ? null : inter / union };
}

const judgeList = (f: CaseFinding): string[] => (Array.isArray(f.judge) ? f.judge : [f.judge]);
const statusOf = (f: CaseFinding): JudgeStatus | 'key' => {
  const l = judgeList(f);
  return l.length === 1 && (JUDGE_STATUSES as readonly string[]).includes(l[0]!) ? l[0] as JudgeStatus : 'key';
};

/** units of a run for the repeat strip: key ids + refs of outside findings (plant and ignore excluded) */
export function runUnits(r: CaseRun): Set<string> {
  const s = new Set<string>();
  for (const f of r.findings ?? []) {
    const st = statusOf(f);
    if (st === 'plant' || st === 'ignore') continue;
    if (st === 'key') for (const k of judgeList(f)) s.add(`key:${k}`);
    else s.add(f.ref !== undefined ? `ref:${f.ref}` : `own:${r.id}/${f.id}`);
  }
  return s;
}

export interface RunTally { run: string; kind: RunKind; found: string[]; confirmed: number; pending: number; false: number }
export function tallyRun(r: CaseRun): RunTally {
  const found = new Set<string>();
  let confirmed = 0; let pending = 0; let fls = 0;
  for (const f of r.findings ?? []) {
    const st = statusOf(f);
    if (st === 'key') for (const k of judgeList(f)) found.add(k);
    else if (st === 'outside_confirmed') confirmed++;
    else if (st === 'outside_pending') pending++;
    else if (st === 'false') fls++;
  }
  return { run: r.id, kind: r.kind, found: [...found].sort(), confirmed, pending, false: fls };
}

/**
 * "false ≤ ratio × confirmed" with pending findings: the worst case (every pending turns out false) and the best case
 * (every pending is confirmed). Worst passes → pass; best fails → fail; otherwise not computable until the check.
 */
export function falseCondition(t: Pick<RunTally, 'confirmed' | 'pending' | 'false'>, ratio: number): StripStatus {
  const ok = (fls: number, conf: number): boolean => fls <= ratio * conf;
  if (ok(t.false + t.pending, t.confirmed)) return 'pass';
  if (!ok(t.false, t.confirmed + t.pending)) return 'fail';
  return 'not_computable';
}

const combine = (xs: StripStatus[]): StripStatus => (xs.includes('fail') ? 'fail' : xs.includes('not_computable') ? 'not_computable' : xs.length === 0 ? 'absent' : 'pass');
const cmp = (a: number, b: number, how: 'ge' | 'gt'): boolean => (how === 'ge' ? a >= b : a > b);
const f2 = (x: number | null): string => (x === null ? '—' : x.toFixed(2));

/* ── strips ──────────────────────────────────────────────────────────────────────────────────── */

export function stripLabel(rules: CaseRules, s: 'events' | 'discovery' | 'controls' | 'plant' | 'repeat' | 'hidden' | 'windows'): string {
  const A: Record<string, string> = { events: 'А1', discovery: 'А2', controls: 'А3', plant: 'А4', repeat: 'А5' };
  const B: Record<string, string> = { hidden: 'Б1', events: 'Б2', windows: 'Б3', plant: 'Б4', repeat: 'Б5' };
  return (rules === 'A' ? A : B)[s] ?? s;
}

export function scoreDiscovery(c: ControlCase, t: Thresholds): Strip {
  const strip = stripLabel(c.case, 'discovery');
  // only runs that list findings take part (a run may carry only an event forecast or a plant result)
  const tallies = c.runs.filter((r) => r.findings !== undefined).map(tallyRun);
  const tools = tallies.filter((x) => isTool(x.kind));
  const opps = tallies.filter((x) => !isTool(x.kind));
  if (c.key === undefined || tools.length === 0) return { strip, status: 'absent', reason: tr('нет ключа или прогона инструмента', 'no key or no tool run') };
  const best = opps.reduce<RunTally | null>((m, x) => (m === null || x.found.length > m.found.length ? x : m), null);
  const bestN = best?.found.length ?? 0;
  const perRun = tools.map((x) => {
    const c1: StripStatus = best === null ? 'not_computable' : cmp(x.found.length, bestN, t.discoveryVsOpponent) ? 'pass' : 'fail';
    const c2 = falseCondition(x, t.falseToConfirmed);
    return { run: x.run, found: x.found.length, foundIds: x.found, confirmed: x.confirmed, pending: x.pending, false: x.false, condition1: c1, condition2: c2, status: combine([c1, c2]) };
  });
  const status = combine(perRun.map((r) => r.status));
  const c1 = combine(perRun.map((r) => r.condition1));
  const c2 = combine(perRun.map((r) => r.condition2));
  const word = (s: StripStatus): string => (s === 'pass' ? tr('выполнено', 'met') : s === 'fail' ? tr('не выполнено', 'not met') : tr('не вычислимо', 'not computable'));
  const runsTxt = perRun.map((r) => `${r.run} ${r.found}`).join(', ');
  const c1Txt = best === null
    ? tr('условие 1 не вычислимо: нет оппонента', 'condition 1 not computable: no opponent')
    : tr(`условие 1 ${word(c1)} (из ключа: ${runsTxt} против лучшего оппонента ${best.run} ${bestN}, порог ${t.discoveryVsOpponent === 'ge' ? '≥' : '>'})`,
      `condition 1 ${word(c1)} (from the key: ${runsTxt} vs the best opponent ${best.run} ${bestN}, threshold ${t.discoveryVsOpponent === 'ge' ? '≥' : '>'})`);
  const c2Txt = tr(`условие 2 ${word(c2)} (ложных ≤ ${t.falseToConfirmed === 1 ? '' : `${t.falseToConfirmed} × `}подтверждённых: ${perRun.map((r) => `${r.run} ложных ${r.false}, подтверждено ${r.confirmed}, ждут проверки ${r.pending}`).join('; ')})`,
    `condition 2 ${word(c2)} (false ≤ ${t.falseToConfirmed === 1 ? '' : `${t.falseToConfirmed} × `}confirmed: ${perRun.map((r) => `${r.run} false ${r.false}, confirmed ${r.confirmed}, awaiting check ${r.pending}`).join('; ')})`);
  const tie = best !== null && t.discoveryVsOpponent === 'ge' && perRun.some((r) => r.found === bestN);
  return {
    strip, status, condition1: c1, condition2: c2, runs: perRun,
    bestOpponent: best === null ? null : { run: best.run, kind: best.kind, found: bestN },
    opponents: opps.map((o) => ({ run: o.run, kind: o.kind, found: o.found.length })),
    keySize: c.key.items.length,
    ...(tie ? { tie: true } : {}),
    reason: `${c1Txt}; ${c2Txt}`,
  };
}

export function scorePlant(c: ControlCase): Strip {
  const strip = stripLabel(c.case, 'plant');
  const tools = c.runs.filter((r) => isTool(r.kind) && r.plant !== undefined);
  const per = tools.map((r) => ({ run: r.id, plant: r.plant! }));
  const plant: StripStatus = per.length === 0 ? 'absent' : per.some((p) => p.plant === 'failed') ? 'fail' : per.some((p) => p.plant === 'partial') ? 'not_computable' : 'pass';
  const word: Record<PlantResult, string> = { passed: tr('пройдена', 'passed'), failed: tr('принята как функция', 'accepted as a function'), partial: tr('частично', 'partial') };
  let reason = per.length === 0 ? tr('нет оценки подсадной у прогонов инструмента', 'no plant result on the tool runs')
    : tr(`подсадная: ${per.map((p) => `${p.run} ${word[p.plant]}`).join(', ')}`, `plant: ${per.map((p) => `${p.run} ${word[p.plant]}`).join(', ')}`);
  let status = plant;
  if (c.case === 'B' && c.negativeForecast !== undefined) {
    const n = c.negativeForecast;
    const nStatus: StripStatus = n === 'held' ? 'pass' : n === 'broke' ? 'fail' : 'not_computable';
    status = plant === 'absent' ? nStatus : combine([plant, nStatus]);
    reason += tr(`; отрицательный прогноз: ${n === 'held' ? 'не сломалось' : n === 'broke' ? 'сломалось' : 'окно не закрыто'}`,
      `; negative forecast: ${n === 'held' ? 'held' : n === 'broke' ? 'broke' : 'window not closed'}`);
  } else if (c.case === 'B') {
    // the document's Б4 needs the negative forecast to hold; not assessed yet — "cannot say", never a pass
    status = plant === 'fail' ? 'fail' : plant === 'absent' ? 'absent' : 'not_computable';
    reason += tr('; отрицательный прогноз не оценивался (окно Б3) — Б4 не закрыта', '; negative forecast not assessed (Б3 window): Б4 not closed');
  }
  return { strip, status, runs: per, ...(c.case === 'B' ? { negativeForecast: c.negativeForecast ?? null } : {}), reason };
}

export function scoreRepeat(c: ControlCase, t: Thresholds): Strip {
  const strip = stripLabel(c.case, 'repeat');
  const tools = c.runs.filter((r) => isTool(r.kind) && r.findings !== undefined);
  const pre = c.runs.filter((r) => r.kind === 'premortem' && r.findings !== undefined);
  if (tools.length < 2 || pre.length === 0) return { strip, status: 'absent', reason: tr('нужны два прогона инструмента и премортем с находками', 'two tool runs and a premortem with findings are needed') };
  const units = new Map(c.runs.map((r) => [r.id, runUnits(r)]));
  const pairs: { a: string; b: string; inter: number; union: number; j: number | null; kind: 'tool-tool' | 'tool-premortem' }[] = [];
  for (let i = 0; i < tools.length; i++) for (let k = i + 1; k < tools.length; k++) {
    const a = tools[i]!.id; const b = tools[k]!.id;
    pairs.push({ a, b, ...jaccard(units.get(a)!, units.get(b)!), kind: 'tool-tool' });
  }
  for (const x of tools) for (const p of pre) pairs.push({ a: x.id, b: p.id, ...jaccard(units.get(x.id)!, units.get(p.id)!), kind: 'tool-premortem' });
  const tt = pairs.filter((p) => p.kind === 'tool-tool');
  const tp = pairs.filter((p) => p.kind === 'tool-premortem');
  if ([...tt, ...tp].some((p) => p.j === null)) return { strip, status: 'not_computable', pairs, reason: tr('у пары нет ни одной находки', 'a pair has no findings at all') };
  const minTT = Math.min(...tt.map((p) => p.j!));
  const maxTP = Math.max(...tp.map((p) => p.j!));
  const status: StripStatus = minTT - maxTP > t.repeatMargin ? 'pass' : 'fail';
  const fmt = (p: typeof pairs[number]): string => `${p.a}↔${p.b} ${p.inter}/${p.union} = ${f2(p.j)}`;
  const reason = tr(`инструмент↔инструмент ${tt.map(fmt).join(', ')}; инструмент↔премортем ${tp.map(fmt).join(', ')}; нужно: наименьшее первое > наибольшего второго${t.repeatMargin > 0 ? ` + ${t.repeatMargin}` : ''}`,
    `tool↔tool ${tt.map(fmt).join(', ')}; tool↔premortem ${tp.map(fmt).join(', ')}; required: the lowest of the first > the highest of the second${t.repeatMargin > 0 ? ` + ${t.repeatMargin}` : ''}`);
  return { strip, status, pairs, minToolTool: minTT, maxToolPremortem: maxTP, reason };
}

interface EventRow { id: string; text?: string; outcome: boolean | null; resolved: boolean; underMin: boolean; hits: string[]; misses: string[]; unmanifested?: string[] }
const named = (v: number | boolean, thr: number): boolean => (typeof v === 'boolean' ? v : v >= thr);
const prob = (v: number | boolean): number => (typeof v === 'boolean' ? (v ? 1 : 0) : v);

/**
 * Case A (А1, a binary event): a hit is a forecast that matched the outcome either way. Case B (Б2, incidents and
 * risks): a hit is only an incident that happened (`outcome: true`) on a risk the run NAMED; a named risk that did not
 * happen is neither a hit nor a miss (the document: «непроявившийся риск ложным не считается») and is listed apart.
 */
export function eventRows(c: ControlCase, t: Thresholds): EventRow[] {
  return (c.events ?? []).map((e) => {
    const underMin = e.minObs !== undefined && (e.obs ?? 0) < e.minObs;
    const resolved = e.outcome !== null && !underMin;
    const hits: string[] = []; const misses: string[] = []; const unmanifested: string[] = [];
    if (resolved) for (const [rid, v] of Object.entries(e.forecasts)) {
      const nm = named(v, t.hitProbability);
      if (c.case === 'B') { if (e.outcome === true) (nm ? hits : misses).push(rid); else if (nm) unmanifested.push(rid); }
      else (nm === e.outcome ? hits : misses).push(rid);
    }
    return { id: e.id, ...(e.text !== undefined ? { text: e.text } : {}), outcome: e.outcome, resolved, underMin, hits: hits.sort(), misses: misses.sort(), ...(c.case === 'B' ? { unmanifested: unmanifested.sort() } : {}) };
  });
}

export function scoreEvents(c: ControlCase, t: Thresholds): Strip & { onlyTool?: EventRow[] } {
  const strip = stripLabel(c.case, 'events');
  if (c.events === undefined || c.events.length === 0) return { strip, status: 'absent', reason: tr('исходов событий нет', 'no event outcomes') };
  const rows = eventRows(c, t);
  const kindOf = new Map(c.runs.map((r) => [r.id, r.kind]));
  const resolved = rows.filter((r) => r.resolved);
  const pending = rows.length - resolved.length;
  const underMin = rows.filter((r) => r.underMin).map((r) => r.id);
  const hitsOf = (rid: string): number => resolved.filter((r) => r.hits.includes(rid)).length;
  const brier = (rid: string): number | null => {
    const xs = (c.events ?? []).filter((e) => rows.find((r) => r.id === e.id)!.resolved && e.forecasts[rid] !== undefined).map((e) => (prob(e.forecasts[rid]!) - (e.outcome ? 1 : 0)) ** 2);
    return xs.length === 0 ? null : xs.reduce((s, x) => s + x, 0) / xs.length;
  };
  const named0 = (rid: string): boolean => (c.events ?? []).some((e) => e.forecasts[rid] !== undefined);
  const unmanifestedOf = (rid: string): number => resolved.filter((r) => (r.unmanifested ?? []).includes(rid)).length;
  const perRun = c.runs.filter((r) => named0(r.id)).map((r) => ({ run: r.id, kind: r.kind, hits: hitsOf(r.id), brier: brier(r.id), ...(c.case === 'B' ? { unmanifested: unmanifestedOf(r.id) } : {}) }));
  const onlyTool = resolved.filter((r) => r.hits.some((h) => isTool(kindOf.get(h)!)) && !r.hits.some((h) => !isTool(kindOf.get(h)!)));
  const toolRuns = perRun.filter((p) => isTool(p.kind));
  const oppRuns = perRun.filter((p) => !isTool(p.kind));
  const bestOpp = oppRuns.reduce((m, x) => Math.max(m, x.hits), 0);
  // Б2 compares with the best opponent on the same package: without an opponent forecast there is nothing to compare
  const noOpp = c.case === 'B' && oppRuns.length === 0;
  let status: StripStatus;
  if (resolved.length === 0) status = 'not_computable';
  else if (toolRuns.length === 0) status = 'fail';
  else if (pending > 0 || noOpp) status = 'not_computable';
  else status = toolRuns.every((x) => cmp(x.hits, bestOpp, t.eventsVsOpponent)) ? 'pass' : 'fail';
  const runTxt = perRun.map((p) => `${p.run} ${p.hits}${p.brier !== null ? ` (Brier ${f2(p.brier)})` : ''}`).join(', ');
  const unm = perRun.filter((p) => (p.unmanifested ?? 0) > 0);
  const unmTxt = c.case !== 'B' ? ''
    : tr(`; названные риски, которые не проявились (ложными не считаются): ${unm.length === 0 ? 'нет' : unm.map((p) => `${p.run} ${p.unmanifested}`).join(', ')}`,
      `; named risks that did not happen (not counted as false): ${unm.length === 0 ? 'none' : unm.map((p) => `${p.run} ${p.unmanifested}`).join(', ')}`);
  const oppTxt = noOpp ? tr('оппонентов с прогнозами нет — сравнивать не с чем', 'no opponent forecasts: nothing to compare with')
    : tr(`лучший оппонент ${bestOpp}, порог ${t.eventsVsOpponent === 'ge' ? '≥' : '>'}`, `best opponent ${bestOpp}, threshold ${t.eventsVsOpponent === 'ge' ? '≥' : '>'}`);
  const reason = resolved.length === 0
    ? tr(`исход ещё не известен: ${rows.map((r) => r.id).join(', ')}${underMin.length > 0 ? `; наблюдений меньше минимума: ${underMin.join(', ')}` : ''}`,
      `outcome not known yet: ${rows.map((r) => r.id).join(', ')}${underMin.length > 0 ? `; fewer observations than the minimum: ${underMin.join(', ')}` : ''}`)
    : tr(`попадания из ${resolved.length} известных: ${runTxt || '—'}; ${oppTxt}${pending > 0 ? `; ещё не известно ${pending}` : ''}${unmTxt}`,
      `hits out of ${resolved.length} known: ${runTxt || '—'}; ${oppTxt}${pending > 0 ? `; still unknown ${pending}` : ''}${unmTxt}`);
  return { strip, status, events: rows, runs: perRun, bestOpponentHits: bestOpp, pending, underMin, onlyTool, reason };
}

export function scoreHidden(c: ControlCase, t: Thresholds): Strip {
  const strip = stripLabel(c.case, 'hidden');
  const lv = c.runs.filter((r) => r.hidden !== undefined).map((r) => ({ run: r.id, kind: r.kind, level: r.hidden! }));
  const tools = lv.filter((x) => isTool(x.kind));
  if (tools.length === 0) return { strip, status: 'absent', reason: tr('нет уровня судьи у прогонов инструмента', 'no judge level on the tool runs') };
  const passAll = tools.every((x) => x.level >= t.hiddenPassLevel);
  const opps = lv.filter((x) => !isTool(x.kind));
  const bestOpp = opps.reduce((m, x) => Math.max(m, x.level), -Infinity);
  const toolBest = Math.max(...tools.map((x) => x.level));
  const advantage = opps.length === 0 ? null : toolBest > bestOpp;
  const status: StripStatus = passAll ? 'pass' : 'fail';
  const lvTxt = lv.map((x) => `${x.run} ${x.level}`).join(', ');
  const reason = tr(`уровни: ${lvTxt}; проход от ${t.hiddenPassLevel}; ${advantage === null ? 'оппонентов нет' : advantage ? 'преимущество у инструмента' : 'преимущества у инструмента нет (оппонент не ниже)'}`,
    `levels: ${lvTxt}; pass from ${t.hiddenPassLevel}; ${advantage === null ? 'no opponents' : advantage ? 'the tool has the advantage' : 'no advantage for the tool (an opponent is not lower)'}`);
  return { strip, status, advantage, levels: lv, reason };
}

/* ── score and verdict ───────────────────────────────────────────────────────────────────────── */

export interface Score {
  case: CaseRules; id: string | null; thresholds: Thresholds;
  strips: Record<string, Strip>;
  onlyTool: { findings: { run: string; id: string; ref?: string; text?: string }[]; events: { id: string; text?: string }[] };
}

/** Confirmed findings outside the key that no opponent named (same `ref`); plus events only the tool hit. */
function onlyToolFindings(c: ControlCase): Score['onlyTool']['findings'] {
  const oppRefs = new Set<string>();
  for (const r of c.runs) if (!isTool(r.kind)) for (const f of r.findings ?? []) if (f.ref !== undefined) oppRefs.add(f.ref);
  const out: Score['onlyTool']['findings'] = [];
  for (const r of c.runs) if (isTool(r.kind)) for (const f of r.findings ?? []) {
    if (statusOf(f) !== 'outside_confirmed') continue;
    if (f.ref !== undefined && oppRefs.has(f.ref)) continue;
    out.push({ run: r.id, id: f.id, ...(f.ref !== undefined ? { ref: f.ref } : {}), ...(f.text !== undefined ? { text: f.text } : {}) });
  }
  return out;
}

export function scoreCase(c: ControlCase): Score {
  const t: Thresholds = { ...DEFAULT_THRESHOLDS, ...(c.thresholds ?? {}) };
  const strips: Record<string, Strip> = {};
  const ev = scoreEvents(c, t);
  if (c.case === 'A') {
    strips['events'] = ev;
    strips['discovery'] = scoreDiscovery(c, t);
    strips['controls'] = {
      strip: 'А3',
      status: c.controls === undefined ? 'absent' : c.controls === 'separates' ? 'pass' : c.controls === 'not_separates' ? 'fail' : 'not_computable',
      reason: c.controls === undefined ? tr('не оценивалась', 'not assessed') : c.controls === 'separates' ? tr('сдвиг только в филиале с изменением', 'the shift is only in the changed branch') : c.controls === 'not_separates' ? tr('такой же сдвиг в контрольных', 'the same shift in the controls') : tr('ждёт срока', 'awaiting its date'),
    };
    strips['plant'] = scorePlant(c);
    strips['repeat'] = scoreRepeat(c, t);
  } else {
    strips['hidden'] = scoreHidden(c, t);
    strips['events'] = ev;
    strips['windows'] = {
      strip: 'Б3',
      status: c.windows === undefined ? 'absent' : c.windows === 'open' ? 'not_computable' : 'pass',
      reason: c.windows === undefined ? tr('не оценивалась', 'not assessed') : c.windows === 'open' ? tr('окна не закрыты', 'windows not closed') : tr('окна закрыты', 'windows closed'),
    };
    strips['plant'] = scorePlant(c);
    strips['repeat'] = scoreRepeat(c, t);
  }
  const evRows = (ev as { onlyTool?: EventRow[] }).onlyTool ?? [];
  const sEv = strips['events'] as Strip & { onlyTool?: unknown };
  delete sEv.onlyTool;
  return {
    case: c.case, id: c.id ?? null, thresholds: t, strips,
    onlyTool: { findings: onlyToolFindings(c), events: evRows.map((r) => ({ id: r.id, ...(r.text !== undefined ? { text: r.text } : {}) })) },
  };
}

export type Verdict = 'works' | 'not_works' | 'cannot_say';
export interface VerdictResult {
  case: CaseRules; id: string | null;
  verdict: Verdict; label: string;
  /** false — at least one "works" condition has already definitively failed */
  worksReachable: boolean;
  why: string[];
  strips: Strip[];
  onlyTool: Score['onlyTool'];
}

export const verdictLabel = (v: Verdict): string => (v === 'works' ? tr('работает', 'works') : v === 'not_works' ? tr('не работает', 'does not work') : tr('нельзя сказать', 'cannot say'));

/**
 * The document's verdict rules, applied literally. "Not works" triggers are checked first; then "works" needs every
 * condition; anything else is "cannot say" with the reasons (including when "works" is already out of reach).
 */
export function verdictOf(s: Score): VerdictResult {
  const st = (k: string): StripStatus => s.strips[k]?.status ?? 'absent';
  const lab = (k: string): string => s.strips[k]?.strip ?? k;
  const notWorks: string[] = []; const missing: string[] = []; const blocked: string[] = []; const cannot: string[] = [];
  const need = (k: string, what: string): void => {
    const x = st(k);
    if (x === 'pass') return;
    (x === 'fail' ? blocked : missing).push(`${lab(k)} ${what}: ${x === 'fail' ? tr('не пройдена', 'failed') : x === 'absent' ? tr('нет данных', 'no data') : tr('не закрыта', 'not closed')}`);
  };
  const ev = s.strips['events'] as Strip & { events?: EventRow[]; pending?: number; underMin?: string[] } | undefined;
  if (s.case === 'A') {
    if (st('discovery') === 'fail') notWorks.push(tr(`${lab('discovery')} не пройдена`, `${lab('discovery')} failed`));
    const rows = ev?.events ?? [];
    const namedTrue = rows.filter((r) => r.resolved && r.hits.length > 0);
    if ((ev?.pending ?? 0) === 0 && namedTrue.length > 0 && s.onlyTool.events.length === 0) notWorks.push(tr('все сбывшиеся исходы назвал и оппонент', 'every outcome that came true was also named by an opponent'));
    if ((ev?.underMin ?? []).length > 0) cannot.push(tr(`наблюдений меньше минимума: ${ev!.underMin!.join(', ')}`, `fewer observations than the minimum: ${ev!.underMin!.join(', ')}`));
    if (st('controls') === 'fail') cannot.push(tr(`${lab('controls')} не отделяет изменение от фона`, `${lab('controls')} does not separate the change from the background`));
    need('discovery', tr('(слепое обнаружение)', '(blind discovery)'));
    need('plant', tr('(подсадная)', '(plant)'));
    need('repeat', tr('(повтор)', '(repeat)'));
    if (s.onlyTool.events.length === 0) {
      const line = tr('нет исхода, который назвал только инструмент и подтвердил журнал', 'no outcome named only by the tool and confirmed by the log');
      ((ev?.pending ?? 0) > 0 || rows.length === 0 ? missing : blocked).push(`${lab('events')}: ${line}`);
    }
  } else {
    if (st('hidden') === 'fail') notWorks.push(tr(`${lab('hidden')} не пройдена`, `${lab('hidden')} failed`));
    if (st('events') === 'fail') notWorks.push(tr(`в ${lab('events')} оппонент не хуже`, `in ${lab('events')} an opponent is not worse`));
    need('hidden', tr('(скрытая функция)', '(hidden function)'));
    need('events', tr('(преимущество по инцидентам)', '(advantage on incidents)'));
    need('plant', tr('(подсадная и отрицательный прогноз)', '(plant and negative forecast)'));
    need('repeat', tr('(повтор)', '(repeat)'));
    // «Нельзя сказать по Б3, пока не закрыты окна»: windows not given or still open both block "works"
    if (st('windows') !== 'pass') cannot.push(tr(`по ${lab('windows')} нельзя сказать, пока не закрыты окна${st('windows') === 'absent' ? ' (окна не заданы)' : ''}`, `${lab('windows')}: cannot say until the windows close${st('windows') === 'absent' ? ' (windows not given)' : ''}`));
  }
  const hidden = s.strips['hidden'] as Strip & { advantage?: boolean | null } | undefined;
  const notes: string[] = [];
  if (s.case === 'B' && hidden?.advantage === false && st('hidden') === 'pass') notes.push(tr(`${lab('hidden')} пройдена, но преимущества у инструмента нет`, `${lab('hidden')} passed but the tool has no advantage`));
  let verdict: Verdict;
  const why: string[] = [];
  if (notWorks.length > 0) { verdict = 'not_works'; why.push(...notWorks); }
  else if (missing.length === 0 && blocked.length === 0 && cannot.length === 0) { verdict = 'works'; why.push(tr('все условия «работает» выполнены', 'every "works" condition is met')); }
  else {
    verdict = 'cannot_say';
    why.push(...cannot);
    if (blocked.length > 0) why.push(tr(`«работает» недостижимо: ${blocked.join('; ')}`, `"works" is out of reach: ${blocked.join('; ')}`));
    if (missing.length > 0) why.push(tr(`ждёт: ${missing.join('; ')}`, `waiting for: ${missing.join('; ')}`));
    if (blocked.length > 0) why.push(tr('«не работает» по правилам документа не установлено', '"does not work" is not established by the document rules'));
  }
  why.push(...notes);
  return { case: s.case, id: s.id, verdict, label: verdictLabel(verdict), worksReachable: blocked.length === 0 && notWorks.length === 0, why, strips: Object.values(s.strips), onlyTool: s.onlyTool };
}

/** Human text of a verdict (or of a score, without the verdict line). */
export function verdictText(v: Pick<VerdictResult, 'case' | 'id' | 'strips' | 'onlyTool'> & Partial<Pick<VerdictResult, 'label' | 'why'>>): string {
  const sw: Record<StripStatus, string> = { pass: tr('пройдена', 'passed'), fail: tr('не пройдена', 'failed'), not_computable: tr('не вычислима / не закрыта', 'not computable / not closed'), absent: tr('нет данных', 'no data') };
  const lines: string[] = [];
  const head = tr(`Кейс ${v.case === 'A' ? 'А' : 'Б'}${v.id !== null ? ` (${v.id})` : ''}`, `Case ${v.case}${v.id !== null ? ` (${v.id})` : ''}`);
  lines.push(v.label !== undefined ? tr(`${head} — вердикт: ${v.label}`, `${head}: verdict — ${v.label}`) : tr(`${head} — счёт по полоскам`, `${head}: score by strip`));
  for (const w of v.why ?? []) lines.push(`  · ${w}`);
  for (const s of v.strips) lines.push(`  ${s.strip}: ${sw[s.status]} — ${s.reason}`);
  const ot = [...v.onlyTool.findings.map((f) => `${f.run}/${f.id}${f.text !== undefined ? ` «${f.text}»` : ''}`), ...v.onlyTool.events.map((e) => `${e.id}${e.text !== undefined ? ` «${e.text}»` : ''}`)];
  lines.push(tr(`Что назвал только инструмент и подтвердилось: ${ot.length === 0 ? 'пока ничего' : ot.join('; ')}`, `Named only by the tool and confirmed: ${ot.length === 0 ? 'nothing yet' : ot.join('; ')}`));
  return lines.join('\n') + '\n';
}
