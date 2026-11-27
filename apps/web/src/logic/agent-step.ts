/**
 * "Put an agent on step X": a model variant where step X is done by an AI agent (bot, automation) and the step's
 * people take only what the agent hands over. The build is pure (no run, no LLM); `ops compare` does the maths later.
 *
 * How the variant is built (the base is not modified):
 *   • step X becomes an agent step (`station.agent`, replace mode — see the expansion in `agent.ts`): the people's
 *     step time ÷ `speed`; the agent's OWN time shape is `cv` (and `shape`), defaulting to the step's; the agent's
 *     concurrency is `parallel` (how many requests it handles at once; default — as many as there were people on the
 *     step); the agent works without shifts (shifts, queue run-off, hourly pace, pool people and the dispatch rule
 *     are removed from the step — those belong to people, not to the agent); the agent's slot in payroll is
 *     `slotRate` (a subscription) or 0;
 *   • escalation `escalateShare` (share of passes) → a new people step "X — люди" (a copy of the old step: same
 *     people, shifts, rates, exits); human time on an escalated request = the old step time + `handoff` (the
 *     handover: read what the agent did, get into the request). Its own headcount is `people` (default: everyone);
 *   • rework `reworkShare` — an agent error caught by a check → the agent redoes it (a loop onto the step);
 *   • price `costPerCall` — per pass (rework included) — goes into profit (`agentCost`, the existing money model).
 * Pool people whose only work was step X, when there are no escalations, leave the model — their payroll is removed;
 * this is stated explicitly.
 *
 * The agent's numbers are ASSUMPTIONS unless stated otherwise (`measured`): they enter the variant with the
 * "assumed" mark (and a range, if given) — the report, readiness and the variant's assumption list all see them.
 * Refusal is in words (step not found, already an agent, approval/meeting step, physical resource, invalid shares).
 */
import { validateSandbox, type DistShape, type SandboxNet, type SandboxResource, type SandboxStation } from './sandbox.js';
import { quantilePointsMoments } from '@ops/core';
import { isPoolAgent } from './agent.js';
import type { ParamMark } from './param-marks.js';
import type { MaterialVerdict } from './scenarios.js';

/** agent numbers that can carry a mark and a range */
export type AgentNumKey = 'speed' | 'cv' | 'parallel' | 'escalateShare' | 'handoff' | 'reworkShare' | 'costPerCall' | 'escalatedHarder';
export const AGENT_NUM_KEYS: readonly AgentNumKey[] = ['speed', 'cv', 'parallel', 'escalateShare', 'handoff', 'reworkShare', 'costPerCall', 'escalatedHarder'];
export const AGENT_NUM_LABEL: Record<AgentNumKey, string> = {
  speed: 'скорость агента (во сколько раз быстрее людей шага)',
  cv: 'разброс времени агента (cv)',
  parallel: 'параллельность агента (заявок одновременно)',
  escalateShare: 'доля проходов, переданных людям (эскалация)',
  handoff: 'время человека на передачу эскалированной заявки',
  reworkShare: 'доля проходов с ошибкой агента → переделка',
  costPerCall: 'цена одного вызова агента',
  escalatedHarder: 'во сколько раз переданная агентом заявка дольше средней у людей',
};

export interface AgentStepSpec {
  step: string;
  /** how many times faster the agent is than the step's people, > 0 */
  speed: number;
  /** spread of the agent's time (cv ≥ 0); absent — same as the step */
  cv?: number;
  shape?: DistShape;
  /** concurrent requests, integer ≥ 1; absent — as many as there were people on the step */
  parallel?: number;
  /** share of passes → to people, [0; 1) */
  escalateShare?: number;
  /** extra human time per escalated request (model units), ≥ 0 */
  handoff?: number;
  /** share of passes with a caught error → rework by the agent, [0; 1) */
  reworkShare?: number;
  costPerCall?: number;
  /** agent slot rate per time unit (subscription); absent — 0 */
  slotRate?: number;
  /** people on the escalation step (only for a step with its own people), integer ≥ 1 */
  people?: number;
  /**
   * A request handed over by the agent is harder than average — human time on it = k × step time (+ handoff).
   * Absent — same as average (k = 1, bit-for-bit the previous behaviour). k > 0 (k < 1 — the agent hands the easy
   * ones to people).
   */
  escalatedHarder?: number;
  /**
   * The agent's working hours. Absent — no shifts (round the clock, the previous behaviour). `[from, to)` — per day
   * (period of 24 model units); `'step'` — the same hours as the step's people (by the step's shifts: where
   * people > 0 the agent runs at its concurrency, otherwise 0).
   */
  agentHours?: [number, number] | 'step';
  /**
   * MIXED dispatch — the agent stands NEXT TO the people of a pool step (a pool executor with its own speed and its
   * own spread) instead of replacing them. Absent — the step is replaced by the agent (the previous behaviour).
   */
  mixed?: boolean;
  /** which agent numbers are MEASURED (pilot) — the rest are assumptions */
  measured?: AgentNumKey[];
  /** ranges of the agent's numbers [min, max] — for "does the verdict hold" */
  ranges?: Partial<Record<AgentNumKey, [number, number]>>;
}

export interface AgentNumber { key: AgentNumKey; label: string; value: number; status: 'measured' | 'assumed'; range?: [number, number]; given: boolean }

export interface AgentStepVariant {
  variant: SandboxNet;
  /** id of the people step for escalations (null when there is no escalation) */
  peopleStep: string | null;
  /** pool people who left the model (step X was their only work) */
  removedPeople: string[];
  /** how many people were on the step (own — servers; pool — people with the skill) */
  humansBefore: number;
  numbers: AgentNumber[];
  /** structural assumptions of the variant — in words */
  assumptions: string[];
  /** per request reaching the step — from the share formula (not a run) */
  perRequest: AgentPerRequest;
}

export interface AgentPerRequest {
  /** agent passes per request: 1 / (1 − q) */
  passes: number;
  /** share of requests the agent resolves itself: (1 − q − p) / (1 − q) */
  selfShare: number;
  /** share of requests handed over to people: p / (1 − q) */
  escalatedShare: number;
  /** agent time per request: passes × people's time ÷ speed */
  agentTime: number;
  /** people's time per request: before — the step time; after — share handed over × (step time + handoff) */
  humanTimeBefore: number;
  humanTimeAfter: number;
  /** call cost per request: c × passes; no price — null */
  callCost: number | null;
  text: string;
}

const isInt = (x: number): boolean => Number.isInteger(x) && x >= 1;

/** people on the step: own — the maximum over shifts (or servers); pool — people (not agents) with the skill */
export function humansOnStep(net: SandboxNet, st: SandboxStation): number {
  if (st.staffedBy === 'pool') return (net.resources ?? []).filter((r) => !isPoolAgent(r) && r.skills[st.id] !== undefined).length;
  const steps = st.staffing?.steps ?? [];
  return steps.length > 0 ? Math.max(st.servers, ...steps.map((s) => s.servers)) : st.servers;
}

/** Spec checks in words (empty — the spec is valid). */
export function agentStepProblems(net: SandboxNet, s: AgentStepSpec): string[] {
  const out: string[] = [];
  const st = net.stations.find((x) => x.id === s.step);
  if (st === undefined) return [`шаг «${s.step}» не найден`];
  if (st.agent !== undefined) out.push(`на шаге «${s.step}» агент уже стоит — сравните файлы ops compare`);
  if (st.approval !== undefined || st.meeting !== undefined) out.push(`у шага «${s.step}» согласование или планёрка — агент вместе с ними не поддержан; вынесите согласование на следующий шаг`);
  if ((st.needs ?? []).length > 0) out.push(`шагу «${s.step}» нужен физический ресурс (${st.needs!.join(', ')}) — агент его не заменит; ставьте агента на шаг без кабинета/станка`);
  if (st.staffedBy === 'pool' && (net.resources ?? []).some((r) => isPoolAgent(r) && r.skills[s.step] !== undefined)) out.push(`на шаге «${s.step}» уже работает агент пула — направления сравнивает ops directions`);
  if (!(Number.isFinite(s.speed) && s.speed > 0)) out.push('скорость агента — число > 0');
  if (s.cv !== undefined && !(Number.isFinite(s.cv) && s.cv >= 0)) out.push('разброс агента (cv) — число ≥ 0');
  if (s.parallel !== undefined && !isInt(s.parallel)) out.push('параллельность агента — целое ≥ 1');
  const p = s.escalateShare ?? 0;
  const q = s.reworkShare ?? 0;
  if (!(Number.isFinite(p) && p >= 0 && p < 1)) out.push('доля эскалации — от 0 до 1 (не включая 1)');
  if (!(Number.isFinite(q) && q >= 0 && q < 1)) out.push('доля переделки — от 0 до 1 (не включая 1)');
  if (p + q >= 1) out.push('эскалация + переделка ≥ 100% — агент не решает ни одной заявки');
  if (s.handoff !== undefined && !(Number.isFinite(s.handoff) && s.handoff >= 0)) out.push('время передачи — число ≥ 0');
  if (s.handoff !== undefined && s.handoff > 0 && !(p > 0)) out.push('время передачи без эскалации — передавать нечего (задайте долю эскалации)');
  if (s.costPerCall !== undefined && !(Number.isFinite(s.costPerCall) && s.costPerCall >= 0)) out.push('цена вызова — число ≥ 0');
  if (s.slotRate !== undefined && !(Number.isFinite(s.slotRate) && s.slotRate >= 0)) out.push('ставка слота агента — число ≥ 0');
  if (s.people !== undefined) {
    if (!isInt(s.people)) out.push('людей на эскалациях — целое ≥ 1');
    else if (st.staffedBy === 'pool') out.push('людей на эскалациях задают только у шага со своими людьми; у шага пула эскалации берут те же люди пула');
    else if (!(p > 0)) out.push('людей на эскалациях без эскалации — им нечего делать');
  }
  if (s.escalatedHarder !== undefined) {
    if (!(Number.isFinite(s.escalatedHarder) && s.escalatedHarder > 0)) out.push('сложность переданных агентом (×) — число > 0');
    else if (!(p > 0)) out.push('сложность переданных без эскалации — передавать нечего (задайте долю эскалации)');
  }
  if (s.agentHours === 'step') {
    if (st.staffedBy === 'pool') out.push('часы агента «как у людей шага» у шага пула не определить (смены у каждого человека свои) — задайте часы числами: --agent-hours 9..18');
    else if (st.staffing === undefined || st.staffing.steps.length === 0) out.push(`у шага «${s.step}» нет смен — «как у людей шага» значит круглосуточно; уберите --agent-hours или задайте часы числами`);
  } else if (s.agentHours !== undefined) {
    const [a, b] = s.agentHours;
    if (!(Number.isFinite(a) && Number.isFinite(b) && a >= 0 && b <= 24 && a < b)) out.push('часы агента — с..до в пределах суток, 0 ≤ с < до ≤ 24');
  }
  if (s.shape === 'quantiles') out.push('форма агента «по квантилям» не задаётся — точки журнала людей к агенту не относятся; lognormal | gamma | weibull');
  for (const [k, r] of Object.entries(s.ranges ?? {}) as Array<[AgentNumKey, [number, number]]>) {
    if (!(Array.isArray(r) && r.length === 2 && r.every(Number.isFinite) && r[0] <= r[1])) out.push(`вилка «${k}»: мин..макс, мин ≤ макс`);
  }
  return out;
}

/** a collision-free id */
function freeId(net: SandboxNet, want: string): string {
  const used = new Set([...net.stations.map((s) => s.id), ...(net.transits ?? []).map((t) => t.id)]);
  if (!used.has(want)) return want;
  for (let i = 2; ; i++) if (!used.has(`${want}${i}`)) return `${want}${i}`;
}

const fmt = (x: number): string => (+x.toPrecision(4)).toLocaleString('ru-RU');

/**
 * Human time on a request handed over by the agent = k × t + h (t — the step time).
 * Parametric shape: mean k·m + h, cv unchanged (the previous behaviour at k = 1). Quantile-defined shape: the points
 * set the SHAPE and `serviceMean` sets the scale (time = x · m ÷ mean of points) — so "m + h" would stretch the
 * whole tail. Shift by a constant instead: points x' = x + (h ÷ k) · M ÷ m (M — mean of the points), mean
 * m' = k·m + h ⇒ time = k·t + h exactly; the step's cv is recomputed from the new points (formulas read it).
 * k = 1, h = 0 — the step is unchanged.
 */
export function escalatedTime(st: SandboxStation, k: number, h: number): Pick<SandboxStation, 'serviceMean'> & Partial<Pick<SandboxStation, 'serviceQuantiles' | 'serviceCv'>> {
  const m = st.serviceMean;
  const mean = m * k + h;
  if (st.shape !== 'quantiles' || st.serviceQuantiles === undefined || !(h > 0) || !(m > 0)) return { serviceMean: mean };
  const M = quantilePointsMoments(st.serviceQuantiles).mean;
  const d = (h / k) * M / m;
  const pts = st.serviceQuantiles.map(([q, x]) => [q, x + d] as [number, number]);
  return { serviceMean: mean, serviceQuantiles: pts, serviceCv: +quantilePointsMoments(pts).cv.toPrecision(6) };
}

/** Shifts of the agent station from its working hours; undefined — no shifts (round the clock). */
export function agentHoursStaffing(hours: AgentStepSpec['agentHours'], stepStaffing: SandboxStation['staffing'], parallel: number): { staffing: NonNullable<SandboxStation['staffing']>; text: string } | undefined {
  if (hours === undefined) return undefined;
  if (hours === 'step') {
    const st = stepStaffing!;
    return {
      staffing: { ...(st.period !== undefined ? { period: st.period } : {}), steps: st.steps.map((x) => ({ until: x.until, servers: x.servers > 0 ? parallel : 0 })) },
      text: `агент работает в часы людей шага (по сменам шага: где людей > 0 — ${parallel} параллельно; перерывы людей к агенту не применены)`,
    };
  }
  const [a, b] = hours;
  const steps = [...(a > 0 ? [{ until: a, servers: 0 }] : []), { until: b, servers: parallel }, ...(b < 24 ? [{ until: 24, servers: 0 }] : [])];
  return { staffing: { period: 24, steps }, text: `агент работает с ${fmt(a)} до ${fmt(b)} по суткам (период 24 ед. модели — модель в часах)` };
}

/** Per-request figures from the formula — precondition: q + p < 1 (checked in `agentStepProblems`). */
export function agentPerRequest(stepMean: number, s: AgentStepSpec): AgentPerRequest {
  const q = s.reworkShare ?? 0;
  const p = s.escalateShare ?? 0;
  const passes = 1 / (1 - q);
  const selfShare = (1 - q - p) / (1 - q);
  const escalatedShare = p / (1 - q);
  const agentTime = passes * stepMean / s.speed;
  const humanTimeAfter = escalatedShare * (stepMean * (s.escalatedHarder ?? 1) + (s.handoff ?? 0));
  const callCost = s.costPerCall === undefined ? null : s.costPerCall * passes;
  const text = `на одну заявку шага (по формуле из долей, не прогон): агент решает сам ${fmt(selfShare * 100)} %, людям уходит ${fmt(escalatedShare * 100)} %; `
    + `проходов агента ${fmt(passes)}; время людей ${fmt(stepMean)} → ${fmt(humanTimeAfter)} ед.`
    + `${callCost === null ? '' : `; вызовы агента ${fmt(callCost)} за заявку`}`;
  return { passes, selfShare, escalatedShare, agentTime, humanTimeBefore: stepMean, humanTimeAfter, callCost, text };
}

/** The "agent on step X" variant; a refusal is a string (all problems joined with "; "). */
export function agentStepVariant(net: SandboxNet, s: AgentStepSpec): AgentStepVariant | string {
  const problems = agentStepProblems(net, s);
  if (problems.length > 0) return problems.join('; ');
  if (s.mixed === true) return agentMixedVariant(net, s);
  const st = net.stations.find((x) => x.id === s.step)!;
  const p = s.escalateShare ?? 0;
  const q = s.reworkShare ?? 0;
  const humansBefore = humansOnStep(net, st);
  const parallel = s.parallel ?? Math.max(1, humansBefore);
  const peopleStep = p > 0 ? freeId(net, `${st.id}_people`) : null;
  const label = st.label?.trim() || st.id;
  const assumptions: string[] = [];

  // agent step: strip what belongs to people (shifts, pool, dispatch, fatigue pace, people's rate)
  const {
    staffing, finishQueue: _fq, staffedBy, dispatch: _d, servicePace, rate: _rate, queueUntilShift: _qs,
    shape: stShape, serviceQuantiles, serviceCv, subtasks: _sub, agentFit: _fit, ...keep
  } = st;
  const shape: DistShape | undefined = s.shape ?? (s.cv !== undefined && stShape === 'quantiles' ? undefined : stShape);
  const agentSt: SandboxStation = {
    ...keep,
    label: `${label} (агент)`,
    serviceCv: s.cv ?? serviceCv,
    ...(shape !== undefined ? { shape } : {}),
    ...(shape === 'quantiles' && serviceQuantiles !== undefined ? { serviceQuantiles: serviceQuantiles.map(([a, b]) => [a, b] as [number, number]) } : {}),
    servers: parallel,
    ...(s.slotRate !== undefined ? { rate: s.slotRate } : {}),
    agent: {
      mode: 'replace',
      speed: s.speed,
      ...(q > 0 ? { reworkShare: q } : {}),
      ...(p > 0 ? { escalateShare: p, escalateTo: peopleStep! } : {}),
      ...(s.costPerCall !== undefined ? { costPerCall: s.costPerCall } : {}),
    },
    out: st.out.map((e) => structuredClone(e)),
  };
  // agent with working hours — shifts on the agent station (servers = concurrency during working hours)
  const hours = agentHoursStaffing(s.agentHours, staffing, parallel);
  if (hours !== undefined) {
    agentSt.staffing = hours.staffing;
    assumptions.push(`${hours.text}; пришедшие вне часов ждут начала работы агента`);
  } else if (staffing !== undefined && staffing.steps.length > 0) assumptions.push(`агент работает без смен (круглосуточно); смены шага «${label}» остались у людей`);
  else assumptions.push('агент работает без смен (круглосуточно)');
  if (servicePace !== undefined) assumptions.push(`темп по часам суток шага «${label}» (усталость людей) к агенту не применён`);
  if (s.cv === undefined) assumptions.push(`форма времени агента — как у людей шага (cv ${fmt(serviceCv)}); своя — --cv`);
  if (s.parallel === undefined) assumptions.push(`параллельность агента = людей на шаге (${parallel}); у реального агента это лимит провайдера/лицензии — --parallel`);
  if (s.slotRate === undefined) assumptions.push('подписки/фикс. платы за агента нет (ставка слота 0); есть — --slot-rate');
  if (s.costPerCall === undefined) assumptions.push('цена вызова агента не задана — в деньгах агент бесплатный (--cost)');
  if (!(q > 0)) assumptions.push('агент не ошибается (доля переделки 0) — это тоже допущение');
  assumptions.push('все ошибки агента ловит проверка (переделка); непойманные ошибки, уходящие дальше, не моделируются (Б-93)');

  const stations: SandboxStation[] = [];
  for (const x of net.stations) {
    if (x.id !== st.id) { stations.push(x); continue; }
    stations.push(agentSt);
    if (peopleStep !== null) {
      const people: SandboxStation = {
        ...structuredClone(st),
        id: peopleStep,
        label: `${label} — люди (эскалации агента)`,
        ...escalatedTime(st, s.escalatedHarder ?? 1, s.handoff ?? 0),
        ...(s.people !== undefined ? { servers: s.people } : {}),
      };
      // escalation headcount on a step with shifts — at most n in every shift (the shifts stay as they were)
      if (s.people !== undefined && people.staffing !== undefined && people.staffing.steps.length > 0) {
        people.staffing = { ...people.staffing, steps: people.staffing.steps.map((x) => ({ ...x, servers: Math.min(x.servers, s.people!) })) };
        assumptions.push(`на эскалациях — не больше ${s.people} человек одновременно в каждой смене (часы смен прежние)`);
      }
      delete people.subtasks;
      delete people.agentFit;
      stations.push(people);
      const k = s.escalatedHarder ?? 1;
      const h = s.handoff ?? 0;
      const kWord = k !== 1 ? `${fmt(k)} × среднее время шага (${fmt(st.serviceMean)} ед.): переданные агентом ${k > 1 ? 'сложнее' : 'проще'} средней` : `как средняя заявка шага (${fmt(st.serviceMean)} ед.)`;
      assumptions.push(`эскалированная заявка у людей — ${kWord}${h > 0 ? ` + передача ${fmt(h)} ед.` : ', передача без потери времени (--handoff)'}`
        + `${k === 1 ? '; если переданные сложнее — --harder k' : ''}`
        + `${st.shape === 'quantiles' && (h > 0 || k !== 1) ? '; форма по квантилям: передача — сдвиг на константу (хвост не растягивается), сложность — масштаб' : ''}`);
    }
  }

  // pool people: skill X moves to the escalation step (or is removed); people left without skills leave the model
  let resources: SandboxResource[] | undefined = net.resources;
  const removedPeople: string[] = [];
  if (staffedBy === 'pool' && net.resources !== undefined) {
    resources = [];
    for (const r of net.resources) {
      const sp = r.skills[st.id];
      if (isPoolAgent(r) || sp === undefined) { resources.push(r); continue; }
      const { [st.id]: _x, ...other } = r.skills;
      const skills = peopleStep !== null ? { ...other, [peopleStep]: sp } : other;
      if (Object.keys(skills).length === 0) { removedPeople.push(r.id); continue; }
      resources.push({ ...r, skills });
    }
    if (removedPeople.length > 0) assumptions.push(`из модели уходят люди, чьей работой был только этот шаг: ${removedPeople.join(', ')} — их ФОТ снят (если остаются в штате — прибыль варианта завышена)`);
  } else if (peopleStep === null) {
    assumptions.push(`людей шага «${label}» (${humansBefore}) в варианте нет — их ФОТ снят (если остаются в штате — прибыль варианта завышена)`);
  } else if (s.people !== undefined && s.people < humansBefore) {
    assumptions.push(`на эскалациях остаётся ${s.people} из ${humansBefore} человек; ФОТ остальных снят`);
  } else {
    assumptions.push(`на эскалациях остаются все ${humansBefore} человек шага — ФОТ людей прежний (сократить — --people)`);
  }
  // dispatch rules of other steps and approvals reference the people who left — that is not allowed
  for (const x of stations) {
    const d = x.dispatch;
    if (d === undefined || removedPeople.length === 0) continue;
    const ids = d.mode === 'priority' ? d.order : d.mode === 'owner' ? Object.keys(d.shares) : d.mode === 'weighted' ? [...Object.keys(d.weights), ...(d.order ?? [])] : [];
    if (ids.some((id) => removedPeople.includes(id))) return `правило раздачи шага «${x.id}» называет людей, уходящих из модели (${removedPeople.join(', ')})`;
  }

  // marks: the agent's numbers are "assumed" (or "measured" via --measured), with a range; marks of step X's people
  // travel to the escalation step too
  const params: Record<string, ParamMark> = { ...(net.params ?? {}) };
  if (peopleStep !== null) {
    // the people step's number is shifted (k·m + h; cv of the points after the shift) — the base range no longer
    // describes it: the mark travels without lo/hi (otherwise the range edge would discard --harder/--handoff)
    const kH = s.escalatedHarder ?? 1; const hH = s.handoff ?? 0;
    const moved = (tail: string): boolean => (tail === '.serviceMean' && (kH !== 1 || hH > 0)) || (tail === '.serviceCv' && st.shape === 'quantiles' && hH > 0);
    for (const [k, m] of Object.entries(net.params ?? {})) {
      if (!k.startsWith(`${st.id}.`) || k.startsWith(`${st.id}.agent.`)) continue;
      const tail = k.slice(st.id.length);
      const c = structuredClone(m);
      if (moved(tail)) { delete c.lo; delete c.hi; }
      params[`${peopleStep}${tail}`] = c;
    }
  }
  const measured = new Set(s.measured ?? []);
  const value: Record<AgentNumKey, number | undefined> = {
    speed: s.speed, cv: s.cv, parallel: s.parallel, escalateShare: p > 0 ? p : s.escalateShare,
    handoff: s.handoff, reworkShare: s.reworkShare, costPerCall: s.costPerCall, escalatedHarder: s.escalatedHarder,
  };
  const pathOf: Record<AgentNumKey, string | null> = {
    speed: `${st.id}.agent.speed`, cv: `${st.id}.serviceCv`, parallel: `${st.id}.servers`,
    escalateShare: p > 0 ? `${st.id}.agent.escalateShare` : null, handoff: null,
    reworkShare: `${st.id}.agent.reworkShare`, costPerCall: s.costPerCall !== undefined ? `${st.id}.agent.costPerCall` : null,
    escalatedHarder: null,
  };
  const numbers: AgentNumber[] = [];
  for (const k of AGENT_NUM_KEYS) {
    const given = value[k] !== undefined;
    const v = value[k] ?? (k === 'reworkShare' || k === 'escalateShare' || k === 'handoff' ? 0 : k === 'parallel' ? parallel : k === 'cv' ? serviceCv : undefined);
    if (v === undefined) continue;
    if (k === 'handoff' && !(p > 0)) continue;
    if (k === 'costPerCall' && !given) continue;
    if (k === 'escalatedHarder' && !given) continue; // no flag — no number (the list stays as before)
    const status = measured.has(k) ? 'measured' as const : 'assumed' as const;
    const range = s.ranges?.[k];
    numbers.push({ key: k, label: AGENT_NUM_LABEL[k], value: v, status, given, ...(range !== undefined ? { range: [range[0], range[1]] } : {}) });
    const path = pathOf[k];
    if (path !== null) {
      params[path] = {
        tag: status,
        source: status === 'measured' ? 'ops agent-step: замер (указан --measured)' : 'ops agent-step: число агента — допущение, не измерено',
        ...(range !== undefined ? { lo: range[0], hi: range[1] } : {}),
      };
    }
  }

  // a range goes around the given number; a number outside its range, or a range for a number that is absent, is
  // rejected as invalid input
  for (const [k, r] of Object.entries(s.ranges ?? {}) as Array<[AgentNumKey, [number, number]]>) {
    const n = numbers.find((x) => x.key === k);
    if (n === undefined) return `вилка «${k}» у числа, которого в варианте нет (${k === 'handoff' ? 'передача без эскалации' : k === 'escalatedHarder' ? 'сложность переданных не задана --harder' : 'цена вызова не задана --cost'})`;
    if (n.value < r[0] || n.value > r[1]) return `вилка «${k}» ${r[0]}..${r[1]} не содержит заданного значения ${n.value} — число должно лежать внутри своей вилки`;
  }
  const variant: SandboxNet = { ...net, stations, ...(resources !== undefined ? { resources } : {}), params };
  const errs = validateSandbox(variant).filter((i) => i.severity === 'error');
  if (errs.length > 0) return `вариант не собирается: ${errs.map((i) => `${i.where !== undefined ? `${i.where}: ` : ''}${i.text}`).join('; ')}`;
  return { variant, peopleStep, removedPeople, humansBefore, numbers, assumptions, perRequest: agentPerRequest(st.serviceMean, s) };
}

/**
 * MIXED dispatch — the agent and people on the same pool step. The agent is a pool executor (`executorType:
 * 'agent'`; `parallel` slots = that many single-task agent executors), its speed is `skills[step]`, its OWN time
 * spread is `skillCv[step]` (core: per-executor service time, `serviceAt`; the shape is the step's, the cv is the
 * agent's). The step's people stay; who takes a request is decided by the step's dispatch rule (`dispatch`,
 * "fastest first" by default). Escalation goes to the people step "X — люди" (a copy of the step: the same pool
 * people, time k·t + h); rework — the agent redoes it; the price is per pass.
 * Pool steps only (a step with its own people has no individual executors — run apply-fit --to-pool first).
 */
function agentMixedVariant(net: SandboxNet, s: AgentStepSpec): AgentStepVariant | string {
  const st = net.stations.find((x) => x.id === s.step)!;
  if (st.staffedBy !== 'pool') return `смешанная раздача (--mixed) — только у шага из пула людей; у «${s.step}» свои люди (servers ${st.servers}) — сначала переведите шаг на пул (ops apply-fit … --to-pool) или ставьте агента вместо людей (без --mixed)`;
  if (s.shape !== undefined) return 'при --mixed форма времени агента — форма шага, своим у агента задаётся только разброс (--cv); --shape уберите';
  if (s.cv !== undefined && st.shape === 'quantiles') return 'при --mixed у шага с формой по квантилям свой разброс агента не задать (разброс задают точки шага) — уберите --cv';
  if (s.cv !== undefined && (net.source.classes ?? []).some((c) => c.serviceMean !== undefined || c.serviceCv !== undefined)) return 'при --mixed свой разброс агента вместе со своим временем типов заявок не поддержан — уберите --cv';
  const p = s.escalateShare ?? 0;
  const q = s.reworkShare ?? 0;
  const humansBefore = humansOnStep(net, st);
  const parallel = s.parallel ?? 1;
  const peopleStep = p > 0 ? freeId(net, `${st.id}_people`) : null;
  const label = st.label?.trim() || st.id;
  const assumptions: string[] = [];
  const used = new Set([...(net.resources ?? []).map((r) => r.id), ...net.stations.map((x) => x.id)]);
  const agentIds: string[] = [];
  for (let i = 1; agentIds.length < parallel; i++) { const id = `AG_${st.id}_${i}`; if (!used.has(id)) agentIds.push(id); }
  const hours = s.agentHours !== undefined && s.agentHours !== 'step' ? agentHoursStaffing(s.agentHours, undefined, 1) : undefined;
  const agents: SandboxResource[] = agentIds.map((id) => ({
    id, label: `агент на «${label}»`, executorType: 'agent' as const,
    skills: { [st.id]: s.speed },
    ...(s.cv !== undefined ? { skillCv: { [st.id]: s.cv } } : {}),
    ...(hours !== undefined ? { staffing: hours.staffing } : {}),
    ...(s.slotRate !== undefined ? { rate: s.slotRate } : {}),
    ...(q > 0 || p > 0 || s.costPerCall !== undefined
      ? { agent: { ...(q > 0 ? { reworkShare: q } : {}), ...(p > 0 ? { escalateShare: p, escalateTo: peopleStep! } : {}), ...(s.costPerCall !== undefined ? { costPerCall: s.costPerCall } : {}) } }
      : {}),
  }));
  const stations: SandboxStation[] = [];
  for (const x of net.stations) {
    stations.push(x);
    if (x.id !== st.id || peopleStep === null) continue;
    const ppl: SandboxStation = { ...structuredClone(st), id: peopleStep, label: `${label} — люди (эскалации агента)`, ...escalatedTime(st, s.escalatedHarder ?? 1, s.handoff ?? 0) };
    delete ppl.subtasks;
    delete ppl.agentFit;
    stations.push(ppl);
    const k = s.escalatedHarder ?? 1;
    assumptions.push(`эскалированная заявка у людей — ${k !== 1 ? `${fmt(k)} × среднее время шага` : 'как средняя заявка шага'} (${fmt(st.serviceMean)} ед.)${(s.handoff ?? 0) > 0 ? ` + передача ${fmt(s.handoff!)} ед.` : ', передача без потери времени (--handoff)'}`);
  }
  const resources = [
    ...(net.resources ?? []).map((r) => (peopleStep !== null && !isPoolAgent(r) && r.skills[st.id] !== undefined
      ? { ...r, skills: { ...r.skills, [peopleStep]: r.skills[st.id]! }, ...(r.skillCv?.[st.id] !== undefined ? { skillCv: { ...r.skillCv, [peopleStep]: r.skillCv[st.id]! } } : {}) }
      : r)),
    ...agents,
  ];
  assumptions.push(`агент и люди на одном шаге: ${parallel} слот(а) агента рядом с ${humansBefore} чел.; кто берёт заявку — правило выбора шага (${st.dispatch === undefined || st.dispatch.mode === 'any' ? 'быстрые первыми — агент, если быстрее, берёт первым' : st.dispatch.mode}); доля заявок агента — по прогону, не по формуле`);
  assumptions.push(s.cv !== undefined ? `своя форма времени агента: форма шага, cv ${fmt(s.cv)}` : `разброс времени агента — как у шага (cv ${fmt(st.serviceCv)}); свой — --cv`);
  if (hours !== undefined) assumptions.push(hours.text.replace(` (период 24 ед. модели — модель в часах)`, '') + ' (смена слота агента, период 24 ед. модели)');
  else assumptions.push('агент работает без смен (круглосуточно)');
  if (s.slotRate === undefined) assumptions.push('подписки/фикс. платы за агента нет (ставка слота 0); есть — --slot-rate');
  if (s.costPerCall === undefined) assumptions.push('цена вызова агента не задана — в деньгах агент бесплатный (--cost)');
  if (!(q > 0)) assumptions.push('агент не ошибается (доля переделки 0) — это тоже допущение');
  assumptions.push(`люди шага остаются (${humansBefore} чел.) — ФОТ людей прежний`);

  const params: Record<string, ParamMark> = { ...(net.params ?? {}) };
  const measured = new Set(s.measured ?? []);
  const a0 = agentIds[0]!;
  const value: Record<AgentNumKey, number | undefined> = {
    speed: s.speed, cv: s.cv, parallel: s.parallel, escalateShare: p > 0 ? p : s.escalateShare,
    handoff: s.handoff, reworkShare: s.reworkShare, costPerCall: s.costPerCall, escalatedHarder: s.escalatedHarder,
  };
  const pathOf: Record<AgentNumKey, string | null> = {
    speed: `person.${a0}.skill.${st.id}`, cv: null, parallel: null,
    escalateShare: p > 0 ? `person.${a0}.agent.escalateShare` : null, handoff: null,
    reworkShare: q > 0 ? `person.${a0}.agent.reworkShare` : null, costPerCall: s.costPerCall !== undefined ? `person.${a0}.agent.costPerCall` : null,
    escalatedHarder: null,
  };
  const numbers: AgentNumber[] = [];
  for (const k of AGENT_NUM_KEYS) {
    const given = value[k] !== undefined;
    const v = value[k] ?? (k === 'reworkShare' || k === 'escalateShare' || k === 'handoff' ? 0 : k === 'parallel' ? parallel : k === 'cv' ? st.serviceCv : undefined);
    if (v === undefined) continue;
    if (k === 'handoff' && !(p > 0)) continue;
    if ((k === 'costPerCall' || k === 'escalatedHarder') && !given) continue;
    const status = measured.has(k) ? 'measured' as const : 'assumed' as const;
    const range = s.ranges?.[k];
    numbers.push({ key: k, label: AGENT_NUM_LABEL[k], value: v, status, given, ...(range !== undefined ? { range: [range[0], range[1]] } : {}) });
    const path = pathOf[k];
    if (path !== null && parallel === 1) {
      params[path] = { tag: status, source: status === 'measured' ? 'ops agent-step: замер (указан --measured)' : 'ops agent-step: число агента — допущение, не измерено', ...(range !== undefined ? { lo: range[0], hi: range[1] } : {}) };
    }
  }
  for (const [k, r] of Object.entries(s.ranges ?? {}) as Array<[AgentNumKey, [number, number]]>) {
    const n = numbers.find((x) => x.key === k);
    if (n === undefined) return `вилка «${k}» у числа, которого в варианте нет`;
    if (n.value < r[0] || n.value > r[1]) return `вилка «${k}» ${r[0]}..${r[1]} не содержит заданного значения ${n.value} — число должно лежать внутри своей вилки`;
  }
  const variant: SandboxNet = { ...net, stations, resources, params };
  const errs = validateSandbox(variant).filter((i) => i.severity === 'error');
  if (errs.length > 0) return `вариант не собирается: ${errs.map((i) => `${i.where !== undefined ? `${i.where}: ` : ''}${i.text}`).join('; ')}`;
  const pr = agentPerRequest(st.serviceMean, s);
  const perRequest = { ...pr, text: `${pr.text} — у агента, на ЕГО заявках; сколько заявок возьмёт агент, а сколько люди, — по прогону (смешанная раздача)` };
  return { variant, peopleStep, removedPeople: [], humansBefore, numbers, assumptions, perRequest };
}

/** A variant with one agent number moved to the edge of its range (everything else as in the spec). */
export function withAgentNumber(s: AgentStepSpec, key: AgentNumKey, v: number): AgentStepSpec {
  return { ...s, [key]: key === 'parallel' ? Math.max(1, Math.round(v)) : v };
}

/** verdict of a comparison row against the materiality threshold (`materialVerdict`) */
export type VerdictWord = MaterialVerdict;

/**
 * An honest "should we deploy the agent" verdict: time (the compare metric) and money (profit; null — the model
 * has no money), plus a note about assumptions. The numbers come from the comparison; this function only
 * assembles the wording.
 *
 * "No difference" comes in two kinds, and they are DIFFERENT conclusions:
 *   • `indistinguishable` — the difference interval covers 0: the difference is NOT VISIBLE at this precision —
 *     neither "better" nor "worse" is proven (hint: increase --horizon / --R);
 *   • `immaterial` — the difference is distinguishable (significant) but below the materiality threshold: the
 *     effect is provably small.
 * "The agent is not needed here" is said only when ALL compared metrics are `immaterial` (a provably small effect
 * in a significant comparison). That does not prove the bottleneck is in another step — the function sees only
 * the comparison, so it does not name one. `not-run` (the scenario was not computed) gets its own text: there is
 * no conclusion at all.
 */
export function agentStepVerdict(time: { verdict: VerdictWord; metric: string }, money: { verdict: VerdictWord } | null, assumed: readonly string[], noMoneyWhy?: string): string {
  // a caller-supplied "no money" reason (people have no rates); without it — the default "the model has no prices"
  const NOMONEY = noMoneyWhy ?? 'по деньгам не сравнивалось (в модели нет цен)';
  const t = time.verdict;
  // the metric label goes in quotes, so the sentence reads correctly whatever grammatical case the label is in
  const metric = `«${time.metric}»`;
  const m = money?.verdict;
  const good = (v: VerdictWord | undefined): boolean => v === 'better';
  const bad = (v: VerdictWord | undefined): boolean => v === 'worse';
  const MORE = 'увеличьте --horizon или --R';
  /** "по прибыли …" / "по «P95» …" wording for a metric with no better/worse (not-run never gets here — handled above as "no conclusion") */
  const flat = (v: VerdictWord | undefined, what: string): string => (v === 'immaterial' ? `по ${what} разница несущественна (меньше порога --min-effect)`
    : `по ${what} разница не видна при этой точности (не доказана)`);
  let head0: string | undefined;
  if (t === 'not-run' || m === 'not-run') {
    const which = [t === 'not-run' ? metric : null, m === 'not-run' ? 'прибыли' : null].filter((x) => x !== null).join(' и ');
    head0 = `вывода нет: сравнение по ${which} не посчитано (сценарий отбракован — бюджет событий или прогон не сошёлся; см. warnings) — ${MORE} или упростите модель`;
  }
  let head: string;
  if (head0 !== undefined) head = head0;
  else if (money === null) {
    head = good(t) ? `агент на шаге лучше по ${metric}; ${NOMONEY}`
      : bad(t) ? `агент на шаге хуже по ${metric} — не ставить; ${NOMONEY}`
        : t === 'immaterial' ? `агент здесь не нужен: по ${metric} разница различима, но несущественна (меньше порога --min-effect); ${NOMONEY}`
          : `не доказано ни «лучше», ни «хуже»: по ${metric} разница не видна при этой точности — ${MORE}; ${NOMONEY}`;
  } else if (good(t) && good(m)) head = `ставить: агент лучше и по ${metric}, и по прибыли`;
  else if (bad(t) && bad(m)) head = `не ставить: агент хуже и по ${metric}, и по прибыли`;
  else if (good(t) && bad(m)) head = `размен: агент лучше по ${metric}, но прибыль ниже — решать ценой времени клиента`;
  else if (bad(t) && good(m)) head = `размен: прибыль выше, но по ${metric} хуже — экономия за счёт ожидания клиентов`;
  else if (good(t)) head = `агент лучше по ${metric}; ${flat(m, 'прибыли')}`;
  else if (good(m)) head = `агент выгоднее по прибыли; ${flat(t, metric)}`;
  else if (bad(t)) head = `не ставить: агент хуже по ${metric}; ${flat(m, 'прибыли')}`;
  else if (bad(m)) head = `не ставить: прибыль ниже; ${flat(t, metric)}`;
  else if (t === 'immaterial' && m === 'immaterial') head = `агент здесь не нужен: и по ${metric}, и по прибыли разница различима, но несущественна (меньше порога --min-effect)`;
  else head = `не доказано ни «лучше», ни «хуже»: ${flat(t, metric)}, ${flat(m, 'прибыли')} — ${MORE}`;
  if (assumed.length === 0) return `${head} (числа агента — замер)`;
  return `${head} — УСЛОВНО: числа агента не измерены (${assumed.join(', ')}); проверить пилотом`;
}
