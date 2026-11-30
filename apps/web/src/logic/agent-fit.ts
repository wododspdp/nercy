/**
 * `ops agent-fit`: where to put an AI agent, where a script or rule is enough, and where the process has to be
 * formalized first.
 *
 * Thesis: an agent gets dropped into chaos in the hope that it will sort the chaos out; but chaos comes from a process
 * nobody has spelled out, and the cure is rules and scripts. An agent pays off where the process is formalized, the step
 * is a constraint (or will become one), and the work needs judgment. An agent on a step that is not a constraint merely
 * moves the queue. A separate concern is OVERPRODUCTION: the agent produces in parallel, while approval/review by people
 * downstream has finite capacity, so the queue piles up in front of them.
 *
 * Every step gets a class with reasons and numbers:
 *   formalize-first  — signs of an unformalized process (`stepSignals` → `signalVerdict`): high spread, returns,
 *                      even branching without a rule, many exceptions, a declared bypass, spread from a mix of types;
 *   rule-or-script   — the work is deterministic (time is almost constant, the route is unambiguous or set by data);
 *   agent-candidate  — formalized, needs judgment, the step is a constraint now or once the main one is relieved, and
 *                      the volume is sufficient;
 *   no-gain          — not a constraint and will not become one: speeding the step up does not change the outcome
 *                      (shown by a run).
 * A constraint is NOT judged by eyeballing utilization but by a probe: the step is sped up k times and the process
 * outcome is compared with the base on common random numbers (paired difference, 95 % t-interval, materiality
 * threshold). The gain of an action is measured the same way: a twin "after the procedure", "script", "agent on the
 * step" (the `agent-step.ts` mechanics: escalation, handoff, rework are assumptions with ranges; the range edges are
 * separate runs). Thresholds come from the config `contract/agent-fit.json`.
 * Gate: when the key numbers of a step are not measured, the class is a "hypothesis" plus what to measure. Everything
 * is deterministic given the seed; no LLM is involved.
 *
 * The new behaviour lives in this command only: twins are copies of the network, existing runs and numbers are untouched.
 */
import { confidenceIntervalT } from '@ops/analytic';
import { getLang, replicate, simulate, tr, type RunResult } from '@ops/core';
import {
  estimateEventCount, visitRatios, reachableForClass, shiftShare, sourceRoute, toNetworkCfg, validateSandbox,
  SANDBOX_SINK, type SandboxEdge, type SandboxNet, type SandboxStation,
} from './sandbox.js';
import { isPoolAgent } from './agent.js';
import { agentStepVariant, humansOnStep, withAgentNumber, AGENT_NUM_LABEL, type AgentNumKey, type AgentPerRequest, type AgentStepSpec } from './agent-step.js';
import { chaosNodes, lessChaos } from './node-risks.js';
import { originOf } from './origin.js';
import { isMeasured } from './search.js';
import { scenarioMetric, type ScenarioMetricId } from './scenarios.js';
import { economicsOf, PRICE_LABEL } from './economics.js';
import { economicsCostOk } from './findings-money.js';
import { lostCount, ECONOMICS_LOSS_BASIS } from './losses.js';
import { numWord } from './robustness.js';

/* ── config ───────────────────────────────────────────────────────────── */

export interface Rng { value: number; lo: number; hi: number }

export interface AgentFitConfig {
  chaos: { cvHigh: number; reworkShare: number; branchMin: number; branchMinShare: number; branchEvenness: number; exceptionsMin: number; bypassShare: number; classMixShare: number; minSignals: number };
  boundary: { returnShare: number; returnFactor: number; exceptionRoutes: number };
  deterministic: { cvMax: number; maxReworkShare: number };
  constraint: { probeSpeed: number; minEffectPct: number };
  volume: { minWorkloadFte: number };
  formalize: { targetCv: number; reworkFactor: number };
  script: { speed: number; cv: number };
  agent: { speed: Rng; escalateShare: Rng; reworkShare: Rng; handoffShare: Rng; harder: Rng; parallelMin: number };
  overproduction: { minCapacityRatio: number; rhoSaturated: number; queueGrowth: number; minQueue: number; wipLimitPerServer: number };
  gate: { keyFields: string[]; minMeasuredShare: number };
  run: { R: number; edgeR: number; eventBudget: number };
}

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
const fin = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);

/** Config validation: everything is required (a threshold without a number is not a threshold). An error is a string: the command refuses. */
export function parseAgentFitConfig(raw: unknown): AgentFitConfig | { error: string } {
  if (!isObj(raw)) return { error: 'конфиг agent-fit — объект JSON' };
  if (raw['kind'] !== 'ops-agent-fit' || raw['version'] !== 1) return { error: 'конфиг agent-fit: нужен kind "ops-agent-fit", version 1' };
  const bad: string[] = [];
  const sec = (k: string): Record<string, unknown> => (isObj(raw[k]) ? raw[k] as Record<string, unknown> : {});
  const num = (s: string, k: string, ok: (x: number) => boolean, word: string): number => {
    const v = sec(s)[k];
    if (!(fin(v) && ok(v))) { bad.push(`${s}.${k} (${word})`); return NaN; }
    return v;
  };
  const rng = (k: string, ok: (x: number) => boolean, word: string): Rng => {
    const v = sec('agent')[k];
    if (!(isObj(v) && fin(v['value']) && fin(v['lo']) && fin(v['hi']) && v['lo'] <= v['value'] && v['value'] <= v['hi'] && ok(v['lo']) && ok(v['hi']))) { bad.push(`agent.${k} ({value, lo, hi}: lo ≤ value ≤ hi, ${word})`); return { value: NaN, lo: NaN, hi: NaN }; }
    return { value: v['value'], lo: v['lo'], hi: v['hi'] };
  };
  const pos = (x: number): boolean => x > 0;
  const nn = (x: number): boolean => x >= 0;
  const share = (x: number): boolean => x >= 0 && x <= 1;
  const int1 = (x: number): boolean => Number.isInteger(x) && x >= 1;
  const cfg: AgentFitConfig = {
    chaos: {
      cvHigh: num('chaos', 'cvHigh', pos, '> 0'), reworkShare: num('chaos', 'reworkShare', share, '0…1'),
      branchMin: num('chaos', 'branchMin', (x) => Number.isInteger(x) && x >= 2, 'целое ≥ 2'), branchMinShare: num('chaos', 'branchMinShare', share, '0…1'),
      branchEvenness: num('chaos', 'branchEvenness', share, '0…1'), exceptionsMin: num('chaos', 'exceptionsMin', int1, 'целое ≥ 1'),
      bypassShare: num('chaos', 'bypassShare', share, '0…1'), classMixShare: num('chaos', 'classMixShare', share, '0…1'), minSignals: num('chaos', 'minSignals', int1, 'целое ≥ 1'),
    },
    boundary: { returnShare: num('boundary', 'returnShare', share, '0…1'), returnFactor: num('boundary', 'returnFactor', share, '0…1'), exceptionRoutes: num('boundary', 'exceptionRoutes', int1, 'целое ≥ 1') },
    deterministic: { cvMax: num('deterministic', 'cvMax', nn, '≥ 0'), maxReworkShare: num('deterministic', 'maxReworkShare', share, '0…1') },
    constraint: { probeSpeed: num('constraint', 'probeSpeed', (x) => x > 1, '> 1'), minEffectPct: num('constraint', 'minEffectPct', (x) => x >= 0 && x < 100, '0…<100') },
    volume: { minWorkloadFte: num('volume', 'minWorkloadFte', nn, '≥ 0') },
    formalize: { targetCv: num('formalize', 'targetCv', nn, '≥ 0'), reworkFactor: num('formalize', 'reworkFactor', share, '0…1') },
    script: { speed: num('script', 'speed', (x) => x > 1, '> 1'), cv: num('script', 'cv', nn, '≥ 0') },
    agent: {
      speed: rng('speed', pos, '> 0'), escalateShare: rng('escalateShare', (x) => x >= 0 && x < 1, '0…<1'), reworkShare: rng('reworkShare', (x) => x >= 0 && x < 1, '0…<1'),
      handoffShare: rng('handoffShare', nn, '≥ 0'), harder: rng('harder', pos, '> 0'), parallelMin: num('agent', 'parallelMin', int1, 'целое ≥ 1'),
    },
    overproduction: {
      minCapacityRatio: num('overproduction', 'minCapacityRatio', pos, '> 0'), rhoSaturated: num('overproduction', 'rhoSaturated', (x) => x > 0 && x <= 1, '0…1'),
      queueGrowth: num('overproduction', 'queueGrowth', (x) => x >= 1, '≥ 1'), minQueue: num('overproduction', 'minQueue', nn, '≥ 0'), wipLimitPerServer: num('overproduction', 'wipLimitPerServer', int1, 'целое ≥ 1'),
    },
    gate: { keyFields: [], minMeasuredShare: num('gate', 'minMeasuredShare', share, '0…1') },
    run: { R: num('run', 'R', (x) => Number.isInteger(x) && x >= 2, 'целое ≥ 2'), edgeR: num('run', 'edgeR', (x) => Number.isInteger(x) && x >= 2, 'целое ≥ 2'), eventBudget: num('run', 'eventBudget', pos, '> 0') },
  };
  const kf = sec('gate')['keyFields'];
  const KF = ['serviceMean', 'serviceCv', 'servers'];
  if (!(Array.isArray(kf) && kf.length > 0 && kf.every((x) => typeof x === 'string' && KF.includes(x)))) bad.push(`gate.keyFields (непустой список из ${KF.join(' | ')})`);
  else cfg.gate.keyFields = kf as string[];
  if (fin(cfg.deterministic.cvMax) && fin(cfg.chaos.cvHigh) && !(cfg.deterministic.cvMax < cfg.chaos.cvHigh)) bad.push('deterministic.cvMax < chaos.cvHigh (иначе полосы «детерминированно» и «хаос» пересекаются)');
  if (bad.length > 0) return { error: `конфиг agent-fit: не задано или неверно — ${bad.join('; ')}` };
  return cfg;
}

/* ── step signals (no run needed) ─────────────────────────────────────── */

/** An input number with its origin — the canonical `provNum` shape (contract/output.schema.json). */
export interface ProvNum {
  value: number;
  ci?: { lo: number; hi: number };
  point?: 'input' | 'definition';
  source: { kind: 'measured' | 'journal' | 'assumption' | 'computed' | 'input'; from: string };
}

export interface StepSignals {
  /** spread of the step time as it acts in the run (the mix of request types is accounted for) */
  cv: ProvNum;
  /** share of the step-time variance that lies BETWEEN request types (class mix); null — no types with their own time */
  classMixShare: number | null;
  /** share of the step's exits that send the request back to it or upstream (a loop) = selfShare + returnShare */
  reworkShare: number;
  /** rework ON THE STEP ITSELF (a self-edge) — the step's "internals" */
  selfShare: number;
  /** a return BACK (to the previous step / to a clarification the request comes back from) — a sign of a non-standard INPUT */
  returnShare: number;
  returnTo: Array<{ to: string; share: number }>;
  /** forward branches (not returns) and their shares among them */
  branches: Array<{ to: string; share: number }>;
  /** number of branches with a share ≥ the threshold, and the evenness of their shares (normalized entropy; one branch — 0) */
  mainBranches: number;
  evenness: number;
  /** number of small branches (share < the threshold) */
  exceptions: number;
  /** the route is set by data: every forward branch has a class/tag/window on the edge (or there is a single branch) */
  routeByData: boolean;
  /** share of the declared bypass of the procedure (an edge whose tag is in costs.bypass) */
  bypassShare: number;
  /** the step's work in person-units: flow into the step × time */
  workload: number;
  /** subtasks are given: the share of time spent on "decide / draft"; null — no subtasks */
  judgmentShare: number | null;
}

const fmt = (x: number): string => (getLang() === 'en' ? numWord(x) : numWord(x).replace('.', ','));
const pct = (x: number): string => `${fmt(x * 100)} %`;
const labelOf = (net: SandboxNet, id: string): string => {
  if (id === SANDBOX_SINK) return tr('выход', 'exit');
  const s = net.stations.find((x) => x.id === id);
  return s?.label?.trim() || (net.transits ?? []).find((t) => t.id === id)?.label?.trim() || id;
};

/**
 * Model flow into a step: source λ × visits. ROADS (transits) are nodes too (the loop "step → wait → step" goes through
 * a road; without this the visits of a step behind a road would be zero). If the flow equations cannot be solved
 * (a degenerate system) — 0.
 */
export function flowTo(net: SandboxNet, id: string): number {
  try { return net.source.lambda * (visitRatios(net, { throughTransits: true })[id] ?? 0); } catch { return 0; }
}

/** edges of every node that has exits (steps, roads) — for reachability */
function outMap(net: SandboxNet): Map<string, readonly SandboxEdge[]> {
  return new Map<string, readonly SandboxEdge[]>([...net.stations.map((s) => [s.id, s.out] as const), ...(net.transits ?? []).map((t) => [t.id, t.out] as const)]);
}

/** whether `to` is reachable from `from` along edges with weight > 0 (`from` itself is not, unless there is a path of length ≥ 1) */
export function reaches(net: SandboxNet, from: string, to: string): boolean {
  const om = outMap(net);
  const seen = new Set<string>();
  const stack = [from];
  while (stack.length > 0) {
    const x = stack.pop()!;
    for (const e of om.get(x) ?? []) {
      if (!(e.prob > 0) && e.probByClass === undefined) continue;
      if (e.to === to) return true;
      if (!seen.has(e.to)) { seen.add(e.to); stack.push(e.to); }
    }
  }
  return false;
}

/**
 * Back edges of the network: a depth-first walk from the entry, a node's edges taken in descending share (the main flow
 * first); an edge into a node that is currently on the walk path (an ancestor) is a RETURN. In the cycle "reply →
 * approval → 5 % back" only the approval edge is a return; a short road "entry → approval" (a small share) does not flip
 * the order, because the walk follows the main flow.
 */
function backEdges(net: SandboxNet): Set<string> {
  const om = outMap(net);
  const live = (e: SandboxEdge): boolean => e.prob > 0 || e.probByClass !== undefined;
  const back = new Set<string>();
  const state = new Map<string, 1 | 2>(); // 1 — on the walk path, 2 — done
  const visit = (x: string): void => {
    state.set(x, 1);
    const out = (om.get(x) ?? []).filter((e) => live(e) && e.to !== SANDBOX_SINK).map((e, k) => ({ e, k })).sort((a, b) => b.e.prob - a.e.prob || a.k - b.k);
    for (const { e } of out) {
      const st = state.get(e.to);
      if (st === 1) back.add(`${x}\u0000${e.to}`);
      else if (st === undefined && om.has(e.to)) visit(e.to);
    }
    state.set(x, 2);
  };
  for (const start of [sourceRoute(net), ...net.stations.map((x) => x.id)]) if (om.has(start) && !state.has(start)) visit(start);
  return back;
}

/**
 * The edge `from → to` is a RETURN (backwards along the flow) rather than a forward step inside a cycle when: (a) it is
 * a back edge of the main-flow walk (`backEdges`), or (b) `to` leads back to `from` and the exit cannot be reached from
 * `to` without passing through `from` (a "clarification" node whose only way out is back).
 */
export function isBackEdge(net: SandboxNet, from: string, to: string): boolean {
  if (to === SANDBOX_SINK) return false;
  if (to === from) return true;
  if (!reaches(net, to, from)) return false;
  if (backEdges(net).has(`${from}\u0000${to}`)) return true;
  const om = outMap(net);
  const live = (e: SandboxEdge): boolean => e.prob > 0 || e.probByClass !== undefined;
  // (b) an exit from `to` that avoids `from`
  const seen = new Set<string>([to, from]);
  const stack = [to];
  while (stack.length > 0) {
    const x = stack.pop()!;
    for (const e of om.get(x) ?? []) {
      if (!live(e)) continue;
      if (e.to === SANDBOX_SINK) return false;
      if (!seen.has(e.to)) { seen.add(e.to); stack.push(e.to); }
    }
  }
  return true;
}

const hasOwnTimes = (net: SandboxNet): boolean => (net.source.classes ?? []).some((c) => c.serviceMean !== undefined || c.serviceCv !== undefined);

/** Mean and spread of the step time over the request types that reach it, and the share of variance between types. */
export function stepTime(net: SandboxNet, st: SandboxStation): { mean: number; cv: number; mixShare: number | null } {
  const cls = (net.source.classes ?? []).filter((c) => c.share > 0 && reachableForClass(net, c.id).has(st.id));
  if (cls.length === 0 || !cls.some((c) => c.serviceMean !== undefined || c.serviceCv !== undefined)) return { mean: st.serviceMean, cv: st.serviceCv, mixShare: null };
  const entry = net.stations.find((s) => s.id === sourceRoute(net));
  const total = cls.reduce((a, c) => a + c.share, 0);
  let m1 = 0; let within = 0; let m2b = 0;
  for (const c of cls) {
    const p = c.share / total;
    const own = c.serviceMean !== undefined || c.serviceCv !== undefined;
    const mean = own ? (c.serviceMean ?? entry?.serviceMean ?? 1) : st.serviceMean;
    const cv = own ? (c.serviceCv ?? entry?.serviceCv ?? 1) : st.serviceCv;
    m1 += p * mean; within += p * mean * mean * cv * cv; m2b += p * mean * mean;
  }
  if (!(m1 > 0)) return { mean: st.serviceMean, cv: st.serviceCv, mixShare: null };
  const between = Math.max(0, m2b - m1 * m1);
  const v = within + between;
  return { mean: m1, cv: Math.sqrt(v) / m1, mixShare: v > 0 ? between / v : 0 };
}

const SRC_KIND: Record<string, ProvNum['source']['kind']> = { measured: 'measured', assumed: 'assumption', interview: 'assumption', gap: 'assumption' };
const TAG_WORD: Record<string, string> = { measured: 'замер', assumed: 'допущение', interview: 'из интервью (не замер)', gap: 'не задано (заглушка)' };
const TAG_WORD_EN: Record<string, string> = { measured: 'measured', assumed: 'assumption', interview: 'from interview (not measured)', gap: 'not set (placeholder)' };

/** A model number with its origin: a tag range or a journal interval gives an interval; otherwise an "input" point with a named source. */
export function modelNum(net: SandboxNet, path: string, value: number): ProvNum {
  const o = originOf(net, path);
  const journal = o.journal !== undefined && (o.tag === 'measured' || o.tag === undefined);
  const kind: ProvNum['source']['kind'] = journal ? 'journal' : o.tag === undefined ? 'assumption' : SRC_KIND[o.tag]!;
  const from = journal ? tr(`журнал, n=${o.journal!.n}`, `journal, n=${o.journal!.n}`) : o.tag === undefined ? tr('без метки — источник не назван (считается допущением)', 'no mark: the source is not named (counts as an assumption)')
    : `${(getLang() === 'en' ? TAG_WORD_EN : TAG_WORD)[o.tag]}${o.note !== undefined ? `: ${o.note}` : ''}`;
  const ci = o.lo !== undefined && o.hi !== undefined && o.lo <= o.hi ? { lo: o.lo, hi: o.hi } : journal ? { lo: o.journal!.ci.lo, hi: o.journal!.ci.hi } : undefined;
  return ci !== undefined ? { value, ci, source: { kind, from: `${path}: ${from}` } } : { value, point: 'input', source: { kind, from: `${path}: ${from}` } };
}

export function stepSignals(net: SandboxNet, st: SandboxStation, cfg: AgentFitConfig): StepSignals {
  const t = stepTime(net, st);
  const own = Math.max(0, ...(net.resources ?? []).map((r) => r.skillCv?.[st.id] ?? 0));
  const cvEff = Math.max(t.cv, own);
  const base = modelNum(net, `${st.id}.serviceCv`, st.serviceCv);
  const cv: ProvNum = Math.abs(cvEff - st.serviceCv) < 1e-12 ? base
    : { value: cvEff, point: 'input', source: { kind: 'computed', from: `${t.mixShare !== null ? tr('смесь типов заявок со своим временем', 'a mix of item types with their own times') : tr('свой разброс людей шага (skillCv)', "the step people's own spread (skillCv)")}; ${tr(`cv шага ${fmt(st.serviceCv)} — `, `step cv ${fmt(st.serviceCv)}: `)}${base.source.from}` } };
  const tot = st.out.reduce((a, e) => a + Math.max(0, e.prob), 0);
  let rework = 0; let bypass = 0; let self = 0;
  const fwd = new Map<string, number>();
  const ret = new Map<string, number>();
  let byData = true;
  const declared = net.costs?.bypass ?? {};
  for (const e of st.out) {
    const p = tot > 0 ? Math.max(0, e.prob) / tot : 0;
    if (e.tag !== undefined && declared[e.tag] !== undefined) bypass += p;
    if (isBackEdge(net, st.id, e.to)) {
      rework += p;
      if (e.to === st.id) self += p; else if (p > 0) ret.set(e.to, (ret.get(e.to) ?? 0) + p);
      continue;
    }
    if (!(p > 0)) continue;
    fwd.set(e.to, (fwd.get(e.to) ?? 0) + p);
    if (e.classes === undefined && e.probByClass === undefined && e.probByTag === undefined && e.when === undefined) byData = false;
  }
  const ft = [...fwd.values()].reduce((a, b) => a + b, 0);
  const branches = [...fwd.entries()].map(([to, p]) => ({ to, share: ft > 0 ? p / ft : 0 })).sort((a, b) => b.share - a.share || (a.to < b.to ? -1 : 1));
  const main = branches.filter((b) => b.share >= cfg.chaos.branchMinShare);
  const mt = main.reduce((a, b) => a + b.share, 0);
  const H = main.length > 1 ? -main.reduce((a, b) => a + (b.share / mt) * Math.log(b.share / mt), 0) / Math.log(main.length) : 0;
  const lam = flowTo(net, st.id);
  const sub = st.subtasks;
  return {
    cv, classMixShare: t.mixShare, reworkShare: rework, selfShare: self, returnShare: rework - self,
    returnTo: [...ret.entries()].map(([to, share]) => ({ to, share })).sort((a, b) => b.share - a.share || (a.to < b.to ? -1 : 1)), branches, mainBranches: main.length, evenness: H,
    exceptions: branches.length - main.length, routeByData: byData || branches.length <= 1, bypassShare: bypass,
    workload: lam * t.mean,
    judgmentShare: sub !== undefined && sub.length > 0 ? sub.filter((x) => x.kind === 'decide' || x.kind === 'draft').reduce((a, x) => a + x.timeShare, 0) : null,
  };
}

export type ChaosSign = 'cv' | 'rework' | 'branching' | 'exceptions' | 'bypass' | 'class-mix' | 'input-returns';
/** signs of a non-standard step INPUT (boundaries): returns back and a mix of types at the input; the rest are "internals" */
export const INPUT_SIGNS: readonly ChaosSign[] = ['input-returns', 'class-mix'];

export interface SignalVerdict {
  /** the signs of an unformalized process that fired */
  chaos: ChaosSign[];
  /** enough signs for formalize-first */
  unformalized: boolean;
  /** the work is deterministic (and there is no chaos) */
  deterministic: boolean;
  reasons: string[];
}

/** Signals → "not formalized / deterministic / needs judgment". A pure function of the thresholds: this is what the tests mutate. */
export function signalVerdict(s: StepSignals, cfg: AgentFitConfig, names: (id: string) => string = (x) => x): SignalVerdict {
  const c = cfg.chaos;
  const chaos: ChaosSign[] = [];
  const reasons: string[] = [];
  const cvWord = `${tr('разброс времени', 'time spread')} cv ${fmt(s.cv.value)}${s.cv.ci !== undefined ? ` [${fmt(s.cv.ci.lo)}; ${fmt(s.cv.ci.hi)}]` : ''} (${s.cv.source.from})`;
  const mix = s.classMixShare !== null && s.classMixShare >= c.classMixShare;
  if (mix) { chaos.push('class-mix'); reasons.push(tr(`${pct(s.classMixShare!)} дисперсии времени — между типами заявок (порог ${pct(c.classMixShare)}): под одним шагом разные работы; ${cvWord}`, `${pct(s.classMixShare!)} of the time variance is between item types (threshold ${pct(c.classMixShare)}): different work under one step; ${cvWord}`)); }
  else if (s.cv.value > c.cvHigh) { chaos.push('cv'); reasons.push(tr(`${cvWord} выше порога ${fmt(c.cvHigh)} — время шага непредсказуемо`, `${cvWord} above the threshold ${fmt(c.cvHigh)}: the step time is unpredictable`)); }
  if (s.returnShare >= cfg.boundary.returnShare) { chaos.push('input-returns'); const back = s.returnTo.map((b) => `${names(b.to)} ${fmt(b.share)}`).join(' / ');
    reasons.push(tr(`ВХОД шага нестандартен: ${pct(s.returnShare)} заявок шаг возвращает назад (${back}; порог ${pct(cfg.boundary.returnShare)}) — на уточнение/доделку`, `the step's INPUT is not standard: the step sends ${pct(s.returnShare)} of items back (${back}; threshold ${pct(cfg.boundary.returnShare)}) for clarification / completion`)); }
  if (s.selfShare >= c.reworkShare) { chaos.push('rework'); reasons.push(tr(`переделка на самом шаге ${pct(s.selfShare)} проходов (порог ${pct(c.reworkShare)})`, `rework at the step itself: ${pct(s.selfShare)} of passes (threshold ${pct(c.reworkShare)})`)); }
  if (!s.routeByData && s.mainBranches >= c.branchMin && s.evenness >= c.branchEvenness) {
    chaos.push('branching');
    const br = s.branches.filter((b) => b.share >= c.branchMinShare).map((b) => `${names(b.to)} ${fmt(b.share)}`).join(' / ');
    reasons.push(tr(`${s.mainBranches} ветки почти поровну (${br}) без правила на рёбрах — куда пойдёт заявка, решают не данные`, `${s.mainBranches} branches almost evenly (${br}) with no rule on the edges: it is not the data that decides where an item goes`));
  }
  if (!s.routeByData && s.exceptions >= c.exceptionsMin) { chaos.push('exceptions'); reasons.push(tr(`${s.exceptions} мелких веток-исключений (доля каждой < ${pct(c.branchMinShare)})`, `${s.exceptions} small exception branches (each < ${pct(c.branchMinShare)})`)); }
  if (s.bypassShare >= c.bypassShare) { chaos.push('bypass'); reasons.push(tr(`обход регламента у ${pct(s.bypassShare)} заявок (порог ${pct(c.bypassShare)}; цена обхода — ops money)`, `a workaround of the procedure for ${pct(s.bypassShare)} of items (threshold ${pct(c.bypassShare)}; the price of the workaround: ops money)`)); }
  const unformalized = chaos.length >= c.minSignals;
  const d = cfg.deterministic;
  const noJudgment = s.judgmentShare !== null && s.judgmentShare === 0;
  const deterministic = !unformalized && chaos.length === 0 && s.reworkShare <= d.maxReworkShare && s.routeByData && (s.cv.value <= d.cvMax || noJudgment);
  if (deterministic) {
    reasons.push(s.cv.value <= d.cvMax ? tr(`${cvWord} не выше ${fmt(d.cvMax)} — время почти постоянно`, `${cvWord} not above ${fmt(d.cvMax)}: the time is almost constant`)
      : tr(`подзадачи шага без «решить/набросать» (доля 0) — суждения нет; ${cvWord}`, `the step's subtasks have no "decide / draft" (share 0): no judgment; ${cvWord}`));
    const routes = s.branches.map((b) => `${names(b.to)} ${fmt(b.share)}`).join(' / ');
    reasons.push(s.branches.length <= 1 ? tr('маршрут однозначен', 'the route is unambiguous') : tr(`маршрут задан данными (тип заявки/метка на рёбрах): ${routes}`, `the route is set by data (item type / tag on the edges): ${routes}`));
  } else if (!unformalized) {
    reasons.push(tr(`работа с суждением: ${cvWord} — между ${fmt(d.cvMax)} (почти постоянно) и ${fmt(c.cvHigh)} (хаос)${s.judgmentShare !== null ? `; подзадачи «решить/набросать» — ${pct(s.judgmentShare)} времени` : ''}; признаков несформулированности ${chaos.length} из нужных ${c.minSignals}`,
      `work with judgment: ${cvWord}, between ${fmt(d.cvMax)} (almost constant) and ${fmt(c.cvHigh)} (chaos)${s.judgmentShare !== null ? `; "decide / draft" subtasks take ${pct(s.judgmentShare)} of the time` : ''}; ${chaos.length} signs of an unformalized step out of the ${c.minSignals} needed`));
  }
  return { chaos, unformalized, deterministic, reasons };
}

/* ── runs ─────────────────────────────────────────────────────────────── */

export interface Band { value: number; lo: number; hi: number }
/** the "variant − base" difference over replications on common random numbers, 95 % t-interval; rel — share of the base */
export interface Delta extends Band { rel: number | null; verdict: 'better' | 'worse' | 'same' }

export type FitMetric = Extract<ScenarioMetricId, 'leadMean' | 'leadP95'>;

export interface ProcessGain {
  lead: Delta;
  throughput: Delta;
  wip: Delta;
  loss: Delta;
  /** profit over the window; null — the model has no money */
  profit: Delta | null;
  /** process outcome: better if throughput grew or losses fell materially; otherwise judged by lead time */
  /** mixed — lead time is better, but throughput, losses or profit are worse by the interval (lead time counts only those who got through: customers leaving "improves" it) */
  verdict: 'better' | 'worse' | 'same' | 'mixed';
  /** the largest material improvement as a share of the base (used to order steps); 0 — no improvement */
  score: number;
  via: 'throughput' | 'loss' | 'lead' | null;
}

interface StRep { Lq: number; Wq: number; rho: number; served: number; abandoned: number }
interface Rep { lead: number; thr: number; wip: number; loss: number; profit: number | null; window: number; st: Map<string, StRep>; deadlock: boolean }

export interface FitRunCfg { seed: number; R: number; warmup: number; horizon: number; metric: FitMetric }

/** price keys of the profit that the model sets itself; the rest are the trainer's training prices */
const ownPrices = (net: SandboxNet): Array<keyof typeof PRICE_LABEL> => (Object.keys(PRICE_LABEL) as Array<keyof typeof PRICE_LABEL>).filter((k) => economicsCostOk(k, net.costs?.[k]));
const hasRates = (net: SandboxNet): boolean => net.stations.some((s) => s.rate !== undefined) || (net.resources ?? []).some((r) => r.rate !== undefined);
/**
 * Money is reported only when the model has money inputs of its own (a price or a rate). A `costs` block with only the
 * week length (`unitsPerWeek`) or a currency would give a profit at training prices only — not this business's money.
 */
const hasMoney = (net: SandboxNet): boolean => ownPrices(net).length > 0 || hasRates(net);

function runNet(net: SandboxNet, c: FitRunCfg, money: boolean, R = c.R): Rep[] | string {
  const errs = validateSandbox(net, { horizon: c.horizon, replications: R, eventBudget: Infinity }).filter((i) => i.severity === 'error');
  if (errs.length > 0) return errs.slice(0, 3).map((i) => (i.where ? `${i.where}: ${i.text}` : i.text)).join('; ');
  const reps: RunResult[] = replicate(toNetworkCfg(net), { seed: c.seed, R, warmup: c.warmup, horizon: c.horizon });
  const lead = scenarioMetric(c.metric);
  const profit = scenarioMetric('profit');
  const ctx = { net, warmup: c.warmup, economics: economicsOf(net) };
  return reps.map((r) => ({
    lead: lead.pick(r, ctx), thr: r.throughput, wip: r.Lsystem,
    loss: r.arrivals > 0 ? lostCount(r, ECONOMICS_LOSS_BASIS) / r.arrivals : 0,
    profit: money ? profit.pick(r, ctx) : null,
    window: c.horizon - c.warmup,
    st: new Map(r.stations.map((m) => [m.id, { Lq: m.Lq, Wq: m.Wq, rho: m.rho, served: m.served, abandoned: m.abandoned ?? 0 }] as const)),
    deadlock: r.deadlock !== undefined,
  }));
}

const avg = (xs: readonly number[]): number => xs.reduce((a, b) => a + b, 0) / xs.length;

/** mean over replications and the 95 % t-interval */
export function bandOf(xs: readonly number[]): Band {
  const value = avg(xs);
  if (xs.length < 2 || !xs.every(Number.isFinite)) return { value, lo: NaN, hi: NaN };
  const ci = confidenceIntervalT(xs);
  return { value, lo: ci.lo, hi: ci.hi };
}

/** The paired "variant − base" difference and its verdict: material means the CI excludes zero AND |shift| ≥ minEffectPct % of the base. */
export function deltaOf(v: readonly number[], b: readonly number[], lowerIsBetter: boolean, minEffectPct: number): Delta {
  const n = Math.min(v.length, b.length);
  const d = v.slice(0, n).map((x, i) => x - b[i]!);
  const band = bandOf(d);
  const bm = avg(b.slice(0, n));
  const rel = Number.isFinite(bm) && Math.abs(bm) > 1e-12 ? band.value / Math.abs(bm) : null;
  let verdict: Delta['verdict'] = 'same';
  // base is 0 (there were no losses): no relative threshold exists, so the CI alone decides materiality
  const material = rel === null ? true : Math.abs(rel) * 100 >= minEffectPct;
  if (Number.isFinite(band.lo) && Number.isFinite(band.hi) && material) {
    if (band.hi < 0) verdict = lowerIsBetter ? 'better' : 'worse';
    else if (band.lo > 0) verdict = lowerIsBetter ? 'worse' : 'better';
  }
  return { ...band, rel, verdict };
}

export function gainOf(v: readonly Rep[], b: readonly Rep[], minEffectPct: number): ProcessGain {
  const lead = deltaOf(v.map((r) => r.lead), b.map((r) => r.lead), true, minEffectPct);
  const throughput = deltaOf(v.map((r) => r.thr), b.map((r) => r.thr), false, minEffectPct);
  const wip = deltaOf(v.map((r) => r.wip), b.map((r) => r.wip), true, minEffectPct);
  // the loss share is in share points: materiality by the CI and by the points themselves (≥ minEffectPct/100 of the share of those who entered)
  const lossRaw = deltaOf(v.map((r) => r.loss), b.map((r) => r.loss), true, 0);
  const loss: Delta = { ...lossRaw, verdict: Math.abs(lossRaw.value) * 100 >= minEffectPct ? lossRaw.verdict : 'same' };
  const profit = b[0]?.profit !== null && b[0]?.profit !== undefined && v[0]?.profit !== null && v[0]?.profit !== undefined
    ? deltaOf(v.map((r) => r.profit!), b.map((r) => r.profit!), false, minEffectPct) : null;
  let verdict: ProcessGain['verdict'] = 'same';
  let via: ProcessGain['via'] = null;
  let score = 0;
  // throughput and losses are about EVERYONE who entered; lead time covers only those who got through (survivors), so it is judged last
  if (throughput.verdict === 'better') { verdict = 'better'; via = 'throughput'; score = Math.abs(throughput.rel ?? 0); }
  else if (loss.verdict === 'better') { verdict = 'better'; via = 'loss'; score = Math.abs(loss.value); }
  else if (throughput.verdict === 'worse' || loss.verdict === 'worse') verdict = 'worse';
  else if (lead.verdict === 'better') {
    // lead time counts only those who GOT THROUGH: if throughput, losses or profit are worse by the interval (even below the effect threshold), this is not "better"
    const harmed = throughput.hi < 0 || lossRaw.lo > 0 || (profit !== null && profit.hi < 0);
    if (harmed) verdict = 'mixed'; else { verdict = 'better'; via = 'lead'; score = Math.abs(lead.rel ?? 0); }
  }
  else if (lead.verdict === 'worse') verdict = 'worse';
  return { lead, throughput, wip, loss, profit, verdict, score, via };
}

/** ordering of gains: first by kind (throughput → losses → lead time), then by size — shares and points are not compared with each other */
const VIA_RANK = { throughput: 3, loss: 2, lead: 1 } as const;
export function gainOrder(a: ProcessGain | null | undefined, b: ProcessGain | null | undefined): number {
  const k = (g: ProcessGain | null | undefined): [number, number] => (g?.verdict === 'better' && g.via !== null ? [VIA_RANK[g.via], g.score] : [0, 0]);
  const [ra, sa] = k(a); const [rb, sb] = k(b);
  return rb - ra || sb - sa;
}

/* ── twins ────────────────────────────────────────────────────────────── */

const clone = (n: SandboxNet): SandboxNet => structuredClone(n);

/**
 * The step sped up k times (time ÷ k; `cv` sets the spread). Request types with their own time carry it to every step,
 * so the step time does not apply to them: the speed-up then becomes capacity × k (people on the step / speed of the
 * pool's people), and this is stated in the output.
 */
export function speedTwin(net: SandboxNet, id: string, k: number, cv?: number): { net: SandboxNet; how: 'time' | 'capacity' } {
  const n = clone(net);
  const st = n.stations.find((s) => s.id === id)!;
  if (!hasOwnTimes(net)) {
    st.serviceMean /= k;
    if (cv !== undefined) { st.serviceCv = cv; if (st.shape === 'quantiles') { delete st.shape; delete st.serviceQuantiles; } }
    return { net: n, how: 'time' };
  }
  if (st.staffedBy === 'pool') { for (const r of n.resources ?? []) if (r.skills[id] !== undefined) r.skills[id] = r.skills[id]! * k; }
  else {
    st.servers = Math.max(1, Math.round(st.servers * k));
    if (st.staffing !== undefined) st.staffing = { ...st.staffing, steps: st.staffing.steps.map((x) => ({ ...x, servers: Math.round(x.servers * k) })) };
  }
  return { net: n, how: 'capacity' };
}

/** The "after the procedure" twin: the step's spread → targetCv (if it was higher), returns × reworkFactor (the weight goes to the forward branches). */
export function formalizeTwin(net: SandboxNet, id: string, cfg: AgentFitConfig): { net: SandboxNet; notes: string[] } | string {
  const notes: string[] = [];
  let n = clone(net);
  const node = chaosNodes(net).find((x) => x.kind === 'step' && x.id === id);
  const st0 = net.stations.find((s) => s.id === id)!;
  const cvNow = Math.max(st0.serviceCv, node?.cv ?? 0);
  if (node !== undefined && cvNow > cfg.formalize.targetCv) {
    const f = cfg.formalize.targetCv / cvNow;
    const x = lessChaos(n, [node], f);
    if (typeof x === 'string') notes.push(`разброс в двойнике не снижен: ${x}`);
    else { n = x; notes.push(`разброс шага ${fmt(cvNow)} → ${fmt(cfg.formalize.targetCv)} (допущение об эффекте регламента)`); }
  }
  const st = n.stations.find((s) => s.id === id)!;
  const cut = cutBack(net, st, 'self', cfg.formalize.reworkFactor);
  if (typeof cut === 'string') notes.push(`переделка в двойнике не снижена: ${cut}`);
  else if (cut !== null) notes.push(`переделка на шаге ${pct(cut.was)} → ${pct(cut.now)} (допущение об эффекте регламента)`);
  if (notes.length === 0) return 'двойник «после регламента» не отличается от базы: разброс не выше целевого и переделки на шаге нет (ветвление и обход двойником не выражаются — цена обхода: ops money)';
  return { net: n, notes };
}

/**
 * Shares of the step's loop edges × factor; the removed weight goes to the forward branches (in proportion to their
 * weights). `which`: 'self' — the self-edge (rework on the step), 'return' — returns back (to the previous step / to a
 * clarification). Mutates `st` in place. null — no such edges; a string — cannot be expressed (the edges carry their
 * own shares per type/tag).
 */
function cutBack(net: SandboxNet, st: SandboxStation, which: 'self' | 'return', factor: number): { was: number; now: number } | string | null {
  const isBack = (e: SandboxEdge): boolean => isBackEdge(net, st.id, e.to);
  const back = st.out.filter((e) => isBack(e) && (which === 'self' ? e.to === st.id : e.to !== st.id));
  const fwd = st.out.filter((e) => !isBack(e));
  const tot = st.out.reduce((a, e) => a + Math.max(0, e.prob), 0);
  const bw = back.reduce((a, e) => a + e.prob, 0);
  const fw = fwd.reduce((a, e) => a + e.prob, 0);
  if (!(bw > 0) || !(fw > 0) || !(factor < 1)) return null;
  if (st.out.some((e) => e.probByClass !== undefined || e.probByTag !== undefined || e.classes !== undefined || e.when !== undefined)) return 'у рёбер шага свои доли по типам/меткам или окна времени — долю возврата одним множителем не выразить (Б-1209)';
  const moved = bw * (1 - factor);
  for (const e of back) e.prob *= factor;
  for (const e of fwd) e.prob += moved * e.prob / fw;
  return { was: bw / tot, now: bw * factor / tot };
}

/** The "input standard + input check" twin: the step's returns back × boundary.returnFactor (an assumption about the effect). */
export function inputTwin(net: SandboxNet, id: string, cfg: AgentFitConfig): { net: SandboxNet; notes: string[] } | string {
  const n = clone(net);
  const st = n.stations.find((s) => s.id === id)!;
  const cut = cutBack(net, st, 'return', cfg.boundary.returnFactor);
  if (cut === null) return 'возвратов назад у шага нет — двойник «стандарт входа» не отличается от базы';
  if (typeof cut === 'string') return `двойник «стандарт входа» не выражается: ${cut}`;
  return { net: n, notes: [`возвраты назад ${pct(cut.was)} → ${pct(cut.now)} (допущение об эффекте стандарта входа: × ${fmt(cfg.boundary.returnFactor)})`] };
}

/** Step capacity, requests per unit of time: people (averaged over shifts) ÷ time. For a pool — an upper bound. */
export function stepCapacity(net: SandboxNet, st: SandboxStation): { servers: number; perTime: number; note?: string } {
  const tau = stepTime(net, st).mean;
  if (st.staffedBy === 'pool') {
    const mine = (net.resources ?? []).filter((r) => r.skills[st.id] !== undefined && !isPoolAgent(r));
    const eff = mine.reduce((a, r) => a + r.skills[st.id]! * shiftShare(r.staffing), 0);
    const shared = mine.some((r) => Object.keys(r.skills).length > 1);
    return { servers: mine.length, perTime: tau > 0 ? eff / tau : Infinity, ...(shared ? { note: 'люди пула делят время с другими шагами — мощность шага это верхняя граница' } : {}) };
  }
  const sc = st.staffing;
  let s = st.servers;
  if (sc !== undefined && sc.steps.length > 0) {
    const period = sc.period ?? sc.steps[sc.steps.length - 1]!.until;
    let prev = 0; let acc = 0;
    for (const x of sc.steps) { acc += x.servers * Math.max(0, x.until - prev); prev = x.until; }
    s = period > 0 ? acc / period : 0;
  }
  return { servers: humansOnStep(net, st), perTime: tau > 0 ? s / tau : Infinity };
}

/* ── report ───────────────────────────────────────────────────────────── */

/**
 * physical     — the founder marked the step's work as physical (`agentFit.physical: true`): never an agent candidate;
 * undetermined — the class would rest on a number that is not set (a `gap` mark: the engine placeholder) or, for a
 *                would-be candidate, nothing says whether the work is information work at all: no verdict, `needs`.
 */
export type FitClass = 'formalize-first' | 'rule-or-script' | 'agent-candidate' | 'no-gain' | 'physical' | 'undetermined';
export const FIT_CLASS_LABEL: Record<FitClass, string> = {
  'formalize-first': 'сначала оформить процесс',
  'rule-or-script': 'хватит правила/скрипта',
  'agent-candidate': 'кандидат на агента',
  'no-gain': 'агент не окупится',
  physical: 'физический шаг — не для программного агента',
  undetermined: 'пока нельзя сказать',
};
export const FIT_CLASS_LABEL_EN: Record<FitClass, string> = {
  'formalize-first': 'formalize the process first',
  'rule-or-script': 'a rule or script is enough',
  'agent-candidate': 'agent candidate',
  'no-gain': 'an agent will not pay off',
  physical: 'physical step: not for a software agent',
  undetermined: 'cannot say yet',
};
/** the class word in the CLI language (`--lang`) */
export const fitClassLabel = (c: FitClass): string => (getLang() === 'en' ? FIT_CLASS_LABEL_EN : FIT_CLASS_LABEL)[c];

/** What an undetermined class needs: a model number path (`S1.serviceMean`) or `nature:<step>` (physical or information work). */
export interface FitNeed { key: string; what: string }

const isGapNum = (net: SandboxNet, path: string): boolean => originOf(net, path).tag === 'gap';

/**
 * The numbers a class verdict rests on (the method's dependency list, docs in contract/recipes.md «ops agent-fit»):
 *   agent-candidate — entry flow, the step's time and spread (judgment band), the main constraint's time (the probe);
 *   no-gain         — entry flow and the step's time (the workload λ·t or the probe);
 *   rule-or-script  — the step's spread (cv ≤ cvMax), unless subtasks already say "no judgment";
 *   formalize-first — the numbers of the fired signs; the class stands while at least one sign rests on set numbers.
 * Returns the paths whose mark is `gap` — the class is then not stated.
 */
export function verdictGaps(net: SandboxNet, st: SandboxStation, cls: FitClass, chaos: readonly ChaosSign[], s: StepSignals, top: string | null): string[] {
  const id = st.id;
  const topTime = top !== null && top !== id ? [`${top}.serviceMean`] : [];
  const edges = st.out.filter((e) => st.out.filter((x) => x.to === e.to).length === 1).map((e) => `${id}.to.${e.to}`);
  let deps: string[] = [];
  if (cls === 'agent-candidate') deps = ['source.lambda', `${id}.serviceMean`, `${id}.serviceCv`, ...topTime];
  else if (cls === 'no-gain') deps = ['source.lambda', `${id}.serviceMean`, ...topTime];
  else if (cls === 'rule-or-script') deps = s.judgmentShare === 0 ? [] : [`${id}.serviceCv`];
  else if (cls === 'formalize-first') {
    const signDeps = (c: ChaosSign): string[] => c === 'cv' ? [`${id}.serviceCv`]
      : c === 'class-mix' ? (net.source.classes ?? []).filter((k) => k.serviceMean !== undefined).map((k) => `class.${k.id}.serviceMean`)
        : edges;
    const resting = chaos.map((c) => signDeps(c).filter((p) => isGapNum(net, p)));
    // one sign on set numbers is enough to keep the class
    if (resting.some((g) => g.length === 0)) return [];
    deps = [...new Set(resting.flat())];
  }
  return [...new Set(deps)].filter((p) => isGapNum(net, p));
}

export interface QueueMove { step: string; label: string; queueBase: Band; queueAfter: Band; growth: Band }

export interface AgentVariantResult {
  mode: 'replace' | 'mixed';
  label: string;
  gain: ProcessGain | null;
  refused?: string;
  /** the queue grew on another step (the largest material increase); null — it did not move */
  queueMoved: QueueMove | null;
  assumptions: string[];
}

export interface AgentEdgeCheck { key: AgentNumKey; side: 'lo' | 'hi'; value: number; verdict: ProcessGain['verdict'] | 'refused'; why?: string }

export interface Overproduction {
  /** active — the run confirms it; latent — the agent's capacity is higher, but demand is still lower */
  status: 'active' | 'latent';
  step: string;
  label: string;
  kind: 'approval' | 'control' | 'consumer';
  /** how much the agent CAN hand to this step per unit of time (agent assumptions; the range follows the speed range) */
  agentCapacity: ProvNum;
  /** the step's capacity (people ÷ time) */
  approverCapacity: ProvNum;
  capacityRatio: number;
  /** demand: the flow of requests into the agent's step × the share going to this step */
  demand: ProvNum;
  queueBase: Band;
  queueAfter: Band;
  growth: Band;
  utilAfter: Band;
  /** share of requests handed to the step that did not wait it out (went stale); null — the step has no patience */
  staleAfter: Band | null;
  /** share of returns back from the step (rework), if it is given by edges */
  returnShare: number | null;
  /** the "WIP limit in front of the step" variant against "no limit"; null with a reason — not computed */
  wipLimit: {
    cap: number;
    queueLimited: Band;
    /** gain in the outcome relative to the variant without the limit */
    gain: ProcessGain;
    staleLimited: Band | null;
    /** where the queue settled under the limit: the agent's step */
    agentQueueLimited: Band;
    agentQueueUnlimited: Band;
  } | null;
  wipLimitRefused?: string;
  remedies: string[];
  text: string;
}

export interface AgentBlock {
  step: string;
  numbers: Array<{ key: AgentNumKey; label: string; value: number; lo: number; hi: number; status: 'assumed' }>;
  parallel: number;
  perRequest: AgentPerRequest | null;
  variants: AgentVariantResult[];
  edges: AgentEdgeCheck[];
  edgesNote: string;
  overproduction: Overproduction[];
}

/** Step 0 "boundaries": whether the step's input is standard; the recommendation "input standard + input check" with its gain from a run. */
export interface BoundaryItem {
  id: string;
  label: string;
  /** the input is flagged as non-standard (returns back ≥ the threshold, or spread from a mix of types) */
  flagged: boolean;
  signs: ChaosSign[];
  returnShare: number;
  returnTo: Array<{ to: string; label: string; share: number }>;
  classMixShare: number | null;
  /** the "input standard" twin against the base; null — not computed (no returns / cannot be expressed) */
  gain: ProcessGain | null;
  /** an agent on the same step WITHOUT the input standard — for comparison; null — not computed */
  agentOnRawInput: ProcessGain | null;
  /** "input standard − agent on the raw input" (paired difference of outcomes); null — nothing to compare */
  vsAgent: ProcessGain | null;
  notes: string[];
  /** what the model does not say about the input — what to measure in the field */
  notInModel: string[];
  text: string;
}

/** An exception route: a small branch without a rule on the edge, or a declared bypass. */
export interface ExceptionRoute {
  from: string; fromLabel: string; to: string; toLabel: string;
  /** share of the step's exits */
  share: number;
  kind: 'bypass' | 'small-branch';
  tag: string | null;
  /** the reason is named: a declared bypass has a caption (costs.bypass[tag].label); a branch without a tag has none */
  reason: string | null;
}

/** Step 0 "boundaries", process-wide: whether exceptions are scattered or form a single visible flow. */
export interface ExceptionFlow {
  /** the number of exception routes is at least the boundary.exceptionRoutes threshold — exceptions are scattered */
  scattered: boolean;
  routes: ExceptionRoute[];
  /** how many steps they leave from */
  fromSteps: number;
  /** number of routes without a named reason */
  noReason: number;
  /** steps that branch "almost evenly without a rule" */
  highEntropySteps: string[];
  recommendation: string;
  /** why the single flow was not computed by a run */
  notComputed: string;
  notInModel: string[];
  /** the model's request types — candidates for --exception */
  classIds: string[];
  text: string;
}

/**
 * The process's exceptions as seen in the model: small forward branches without a rule (share < chaos.branchMinShare,
 * no class/condition tag/window on the edge) and declared bypasses (the edge tag is in costs.bypass). Latitude is
 * acceptable as long as it is formalized: the reason, who, where to, the result — a continuation of "a bypass is a
 * route with a probability and a price".
 */
export function exceptionFlow(net: SandboxNet, cfg: AgentFitConfig, highEntropySteps: string[]): ExceptionFlow {
  const routes: ExceptionRoute[] = [];
  const declared = net.costs?.bypass ?? {};
  for (const st of net.stations) {
    const tot = st.out.reduce((a, e) => a + Math.max(0, e.prob), 0);
    for (const e of st.out) {
      const share = tot > 0 ? Math.max(0, e.prob) / tot : 0;
      if (!(share > 0)) continue;
      const bp = e.tag !== undefined ? declared[e.tag] : undefined;
      const back = isBackEdge(net, st.id, e.to);
      const byData = e.classes !== undefined || e.probByClass !== undefined || e.probByTag !== undefined || e.when !== undefined;
      const kind: ExceptionRoute['kind'] | null = bp !== undefined ? 'bypass' : !back && !byData && share < cfg.chaos.branchMinShare ? 'small-branch' : null;
      if (kind === null) continue;
      routes.push({ from: st.id, fromLabel: labelOf(net, st.id), to: e.to, toLabel: labelOf(net, e.to), share, kind, tag: e.tag ?? null, reason: bp?.label !== undefined && bp.label.trim() !== '' ? bp.label : null });
    }
  }
  const fromSteps = new Set(routes.map((r) => r.from)).size;
  const noReason = routes.filter((r) => r.reason === null).length;
  const scattered = routes.length >= cfg.boundary.exceptionRoutes;
  const recommendation = 'единый поток исключений: один вход с кодом причины, владелец, возврат в основной поток (вольность допустима, но записана: причина, кто, куда, итог)';
  const notComputed = 'выигрыш единого потока прогоном НЕ посчитан: у шага-исключения в модели нет ни времени обработки, ни владельца — выдумывать их нельзя; заведите шаг исключений явно (время, люди, доля возврата в основной поток) и сравните ops compare (Б-1204)';
  const notInModel = [
    'расхождение журнала и модели, не объяснённое известными маршрутами (переходы журнала, которых нет в схеме): ops discover / ops backtest по журналу — здесь не считается (Б-1205)',
    'исключения, которые решают «на словах» и в журнал не попадают, — счёт за неделю: сколько, кто решил, чем кончилось',
    'у каждого маршрута-исключения — причина и владелец (кто вправе так сделать): в модели есть только подпись обхода',
  ];
  const text = routes.length === 0
    ? 'Исключения: мелких маршрутов-исключений и объявленных обходов в модели нет (это не значит, что их нет в жизни — см. «замерить»).'
    : `Исключения${scattered ? ' РАЗРОЗНЕННЫ' : ''}: ${routes.length} ${scattered ? `маршрутов-исключений (порог ${cfg.boundary.exceptionRoutes})` : `маршрутов-исключений (ниже порога ${cfg.boundary.exceptionRoutes})`} из ${fromSteps} шагов, без названной причины — ${noReason}: ${routes.map((r) => `«${r.fromLabel}» → ${r.toLabel} ${fmt(r.share * 100)} % (${r.kind === 'bypass' ? `обход${r.reason !== null ? `: ${r.reason}` : ', причина не названа'}` : 'мелкая ветка без правила и причины'})`).join('; ')}`
      + `${highEntropySteps.length > 0 ? `; ветвление почти поровну без правила — на шагах: ${highEntropySteps.map((id) => `«${labelOf(net, id)}»`).join(', ')}` : ''}. ${scattered ? `Что делать: ${recommendation}. ${notComputed}.` : ''}`;
  return { scattered, routes, fromSteps, noReason, highEntropySteps, recommendation, notComputed, notInModel, classIds: (net.source.classes ?? []).map((k) => k.id), text };
}

/** Step 0 "boundaries": the price of an exception — what the exception class brings in and what it costs the REST of the flow. No verdict. */
export interface ExceptionPrice {
  classId: string;
  /** the class's share of the flow */
  share: number;
  /** requests of the class leaving per unit of time (base, with the exception) */
  served: Band;
  /** the class's revenue per unit of time; null — revenue per request (costs.revenuePerUnit) is not set */
  revenue: Band | null;
  /** "with the exception − without it" for the OTHER classes: lead time and output throughput */
  leadOthers: Delta;
  throughputOthers: Delta;
  /** loss share of the whole flow: "with the exception − without it" */
  lossAll: Delta;
  /** cost of the others' extra waiting per unit of time; null — the cost of waiting (costs.costOfDelayPerUnitTime) is not set */
  delayCost: Band | null;
  options: string[];
  notes: string[];
  text: string;
}

/**
 * A run "with the exception class" against "without it" (flow × (1 − share), the other shares keep their proportion).
 * Replications are paired by index, but the arrivals differ (there are no common random numbers here), so the interval
 * is wider than for the paired differences of variants.
 */
export function exceptionPrice(net: SandboxNet, classId: string, c: AgentFitCfg): ExceptionPrice | string {
  const classes = net.source.classes ?? [];
  const x = classes.find((k) => k.id === classId);
  if (x === undefined) return `класса «${classId}» в модели нет${classes.length > 0 ? ` (есть: ${classes.map((k) => k.id).join(', ')})` : ' (в модели нет типов заявок)'}`;
  if (classes.length < 2) return 'в модели один тип заявок — без него потока не остаётся';
  if (classes.some((k) => k.profile !== undefined) || net.source.profile !== undefined) return 'у прихода свой профиль по часам — вариант «без класса» здесь не выражается (Б-1206)';
  const tot = classes.reduce((a, k) => a + k.share, 0);
  const share = x.share / tot;
  const n = clone(net);
  n.source.lambda = net.source.lambda * (1 - share);
  n.source.classes = classes.filter((k) => k.id !== classId).map((k) => ({ ...k, share: k.share / (tot - x.share) }));
  for (const st of n.stations) {
    st.out = st.out.flatMap((e) => {
      if (e.probByClass !== undefined) { const { [classId]: _drop, ...rest } = e.probByClass; e.probByClass = rest; }
      if (e.classes === undefined || !e.classes.includes(classId)) return [e];
      const left = e.classes.filter((k) => k !== classId);
      return left.length === 0 ? [] : [{ ...e, classes: left }];
    });
  }
  for (const m of [net, n]) {
    const errs = validateSandbox(m, { horizon: c.horizon, replications: c.R, eventBudget: Infinity }).filter((i) => i.severity === 'error');
    if (errs.length > 0) return `вариант «${m === net ? 'с классом' : 'без класса'}» не проходит проверку: ${errs.slice(0, 2).map((i) => i.text).join('; ')}`;
  }
  const W = c.horizon - c.warmup;
  const sim = (m: SandboxNet, byClass: boolean): RunResult[] => {
    const eng = toNetworkCfg(m);
    const out: RunResult[] = [];
    for (let r = 0; r < c.R; r++) out.push(simulate(eng, { seed: c.seed, replication: r, warmup: c.warmup, horizon: c.horizon, ...(byClass ? { telemetry: { bucket: W, leadByClass: true } } : {}) }));
    return out;
  };
  const withX = sim(net, true); const without = sim(n, false);
  const lossOf = (r: RunResult): number => (r.arrivals > 0 ? lostCount(r, ECONOMICS_LOSS_BASIS) / r.arrivals : 0);
  const others = withX.map((r) => { const o = (r.leadByClass ?? []).filter((k) => k.id !== classId); const cnt = o.reduce((a, k) => a + k.n, 0); return { lead: cnt > 0 ? o.reduce((a, k) => a + k.mean * k.n, 0) / cnt : 0, thr: cnt / W }; });
  const mine = withX.map((r) => ((r.leadByClass ?? []).find((k) => k.id === classId)?.n ?? 0) / W);
  const leadWo = without.map((r) => (r.leadTimes.length > 0 ? avg(r.leadTimes) : 0));
  const me = c.config.constraint.minEffectPct;
  const leadOthers = deltaOf(others.map((o) => o.lead), leadWo, true, me);
  const throughputOthers = deltaOf(others.map((o) => o.thr), without.map((r) => r.throughput), false, me);
  const lossAll = deltaOf(withX.map(lossOf), without.map(lossOf), true, me);
  const rev = net.costs?.revenuePerUnit; const cod = net.costs?.costOfDelayPerUnitTime;
  const revenue = typeof rev === 'number' && rev > 0 ? bandOf(mine.map((v) => v * rev)) : null;
  const delayCost = typeof cod === 'number' && cod > 0 ? bandOf(others.map((o, i) => (o.lead - leadWo[i]!) * o.thr * cod)) : null;
  const served = bandOf(mine);
  const b = (d: Band): string => `${fmt(d.value)} [${fmt(d.lo)}; ${fmt(d.hi)}]`;
  const dz = (d: Delta): string => `${d.value >= 0 ? '+' : ''}${b(d)}${d.verdict === 'same' ? ' (от нуля неотличимо)' : ''}`;
  const options = ['наценка за исключение — не меньше того, что оно стоит остальному потоку', 'перевести в стандартный класс (без своей очереди, приоритета и особого маршрута)', 'отказаться от исключения'];
  const notes = ['повторы «с классом» и «без» — с разными приходами (общих случайных чисел нет): интервал шире обычного', ...(revenue === null ? ['выручка с заявки (costs.revenuePerUnit) не задана — «приносит» только в заявках; маржа класса: ops money'] : ['выручка класса = ушедшие заявки × costs.revenuePerUnit (одна цена на все типы); маржа по типам — ops money'])];
  const text = `Цена исключения «${classId}» (${pct(share)} потока): приносит ${b(served)} заявок за ед. времени${revenue !== null ? `, выручка ${b(revenue)} за ед. времени` : ' (в деньгах не выразить: выручка с заявки не задана)'}, `
    + `но стоит ОСТАЛЬНОМУ потоку: время прохода остальных ${dz(leadOthers)}, поток остальных ${dz(throughputOthers)} за ед. времени, доля потерь всего потока ${lossAll.value >= 0 ? '+' : ''}${fmt(lossAll.value * 100)} п.п. [${fmt(lossAll.lo * 100)}; ${fmt(lossAll.hi * 100)}]${lossAll.verdict === 'same' ? ' (от нуля неотличимо)' : ''}`
    + `${delayCost !== null ? `; лишнее ожидание остальных ≈ ${b(delayCost)} денег за ед. времени` : ''}. Вердикта нет — варианты: ${options.join('; ')}.`;
  return { classId, share, served, revenue, leadOthers, throughputOthers, lossAll, delayCost, options, notes, text };
}

export interface StepFit {
  id: string;
  label: string;
  class: FitClass;
  classLabel: string;
  /** undetermined only: what the class waits for (a not-set number or the kind of work) */
  needs?: FitNeed[];
  /** the step's key numbers are not measurements: the class is a hypothesis */
  hypothesis: boolean;
  hypothesisWhy: string[];
  /** what to measure (paths of model numbers) — in descending importance for the class */
  measure: Array<{ path: string; what: string }>;
  reasons: string[];
  signals: StepSignals;
  chaos: ChaosSign[];
  /** where the step's chaos comes from: input — the main source is the input (boundaries); inside — the step's internals; null — no chaos */
  chaosSource: 'input' | 'inside' | null;
  load: Band;
  queue: Band;
  constraint: {
    now: boolean;
    /** id of the step whose speed-up makes this step a constraint; null — it does not become one */
    after: string | null;
    probe: ProcessGain | null;
    probeAfter: ProcessGain | null;
    how: 'time' | 'capacity';
  };
  /** the class's action and its gain for the WHOLE process (twin against the base) */
  action: { kind: 'input-standard' | 'formalize' | 'script' | 'agent' | 'none'; text: string; gain: ProcessGain | null; notes: string[] };
  /** rule-or-script: a script against an agent on the same step (the "agent − script" difference) */
  scriptVsAgent?: { agent: ProcessGain | null; diff: ProcessGain | null; text: string };
  agent?: AgentBlock;
  /** position in the report: by the expected gain for the process */
  rank: number;
}

export interface AgentFitReport {
  metric: FitMetric;
  metricLabel: string;
  seed: number; R: number; warmup: number; horizon: number;
  runs: number;
  thresholds: AgentFitConfig;
  base: { lead: Band; throughput: Band; wip: Band; loss: Band; profit: Band | null };
  /** the main constraint (the largest material probe); null — no step holds the outcome back */
  topConstraint: string | null;
  /** step 0 — boundaries: step inputs/outputs; comes BEFORE the classes (first standardize inputs, then internals, rules, agents) */
  boundaries: BoundaryItem[];
  /** step 0, process-wide: whether exceptions are scattered or form a single visible flow */
  exceptions: ExceptionFlow;
  /** price of the exception (the --exception <class> flag); null — no class was named; a string in priceRefused — not computed */
  exceptionPrice: ExceptionPrice | null;
  exceptionPriceRefused: string | null;
  steps: StepFit[];
  notes: string[];
  text: string[];
}

export interface AgentFitCfg extends FitRunCfg { config: AgentFitConfig; file?: string; exceptionClass?: string }

const REMEDIES = [
  'лимит WIP / тянущая система: агент производит под спрос согласующего (kanban-лимит перед шагом), а не «сколько может»',
  'выборочная проверка по риску: правило «что проверять» — не всё на человека',
  'правила качества на входе (чек-лист, шаблон ответа), чтобы согласование стало быстрее',
  'увеличить или разгрузить согласующего (снять с него чужую работу)',
];

function measureWhat(path: string): string {
  if (path === 'source.lambda') return tr('поток заявок на входе (счёт за период)', 'the entry flow of items (a count over a period)');
  if (/\.serviceMean$/.test(path)) return tr('время работы на шаге (хронометраж или журнал: начало—конец)', 'work time at the step (timing or a journal: start to end)');
  if (/\.serviceCv$/.test(path)) return tr('разброс времени работы на шаге (журнал: от 100 записей)', 'spread of the work time at the step (a journal: 100+ records)');
  if (/\.servers$/.test(path)) return tr('сколько людей реально работает на шаге', 'how many people actually work at the step');
  if (/\.to\./.test(path)) return tr('доля заявок, уходящих по этой ветке (счёт по журналу)', 'the share of items taking this branch (a count from a journal)');
  return tr('число модели', 'a model number');
}

/** The main computation. A refusal is a string. */
export function agentFit(net: SandboxNet, c: AgentFitCfg): AgentFitReport | { refused: string } {
  const cfg = c.config;
  if (!(c.horizon > c.warmup)) return { refused: 'окно наблюдения пустое (horizon ≤ warmup)' };
  if (net.stations.length === 0) return { refused: 'в модели нет шагов' };
  const money = hasMoney(net);
  const me = cfg.constraint.minEffectPct;
  const k = cfg.constraint.probeSpeed;
  // event budget: ≈ 4 runs per step + the agent variants
  const one = estimateEventCount(net, c.horizon, c.R);
  const planned = 2 + net.stations.length * 4 + 12;
  if (one * planned > cfg.run.eventBudget) return { refused: `прогонов ≈ ${planned}, событий ≈ ${fmt(one * planned)} — больше бюджета ${fmt(cfg.run.eventBudget)} (run.eventBudget конфига): сократите окно (--horizon) или повторы (--R)` };
  let runs = 0;
  const run = (n: SandboxNet, R?: number): Rep[] | string => { runs++; return runNet(n, c, money, R); };
  const base = run(net);
  if (typeof base === 'string') return { refused: `модель не проходит проверку: ${base}` };
  const notes: string[] = [];
  if (base.some((r) => r.deadlock)) notes.push('в базовом прогоне есть тупик (заявки ждут друг друга по кругу) — числа ненадёжны: сначала ops validate / ops explain');
  if (money) {
    const own = new Set(ownPrices(net));
    // the per-server price only reaches steps without a rate of their own
    const allRated = net.stations.every((s) => s.rate !== undefined || s.staffedBy === 'pool') && (net.resources ?? []).every((r) => r.rate !== undefined);
    const training = (Object.keys(PRICE_LABEL) as Array<keyof typeof PRICE_LABEL>).filter((k) => !own.has(k) && !(k === 'costPerServer' && allRated));
    if (training.length > 0) notes.push(`прибыль — с учебными ценами (в модели не заданы: ${training.map((k) => PRICE_LABEL[k]).join(', ')}${hasRates(net) ? '' : '; ставок людей тоже нет'}): это не деньги бизнеса, суммы и знак прибыли условны`);
  }
  if (hasOwnTimes(net)) notes.push('у типов заявок своё время работы на всех шагах: «ускорить шаг» = мощность шага × k (людей/скорость), а не время ÷ k');
  const names = (id: string): string => labelOf(net, id);
  const stBand = (reps: readonly Rep[], id: string, f: (s: StRep) => number): Band => bandOf(reps.map((r) => { const s = r.st.get(id); return s === undefined ? 0 : f(s); }));

  // 1. signals and the "step sped up k times" probes
  const sig = new Map<string, StepSignals>();
  const sv = new Map<string, SignalVerdict>();
  const probe = new Map<string, { gain: ProcessGain | null; how: 'time' | 'capacity'; why?: string }>();
  for (const st of net.stations) {
    const s = stepSignals(net, st, cfg);
    sig.set(st.id, s);
    sv.set(st.id, signalVerdict(s, cfg, names));
    const tw = speedTwin(net, st.id, k);
    const r = run(tw.net);
    probe.set(st.id, typeof r === 'string' ? { gain: null, how: tw.how, why: r } : { gain: gainOf(r, base, me), how: tw.how });
  }
  const better = net.stations.filter((s) => probe.get(s.id)!.gain?.verdict === 'better').sort((a, b) => gainOrder(probe.get(a.id)!.gain, probe.get(b.id)!.gain));
  const top = better[0]?.id ?? null;
  // 2. "will become a constraint": the same probe in a world where the main constraint is already sped up
  const probeAfter = new Map<string, ProcessGain | null>();
  if (top !== null) {
    const relieved = speedTwin(net, top, k).net;
    const rb = run(relieved);
    if (typeof rb !== 'string') {
      for (const st of net.stations) {
        if (probe.get(st.id)!.gain?.verdict === 'better') continue;
        const r = run(speedTwin(relieved, st.id, k).net);
        probeAfter.set(st.id, typeof r === 'string' ? null : gainOf(r, rb, me));
      }
    }
  }

  // 0. BOUNDARIES: the step's input standard comes before internals, rules and agents
  const NOT_IN_MODEL = [
    'доля заявок, пришедших на шаг неполными (нет обязательных полей/документов) — счёт по выборке входящих',
    'уточнения у предыдущего шага «на словах», не оформленные возвратом, — число в день и время на одно',
  ];
  const boundaries: BoundaryItem[] = [];
  for (const st of net.stations) {
    const s = sig.get(st.id)!;
    const v = sv.get(st.id)!;
    const signs = v.chaos.filter((x) => INPUT_SIGNS.includes(x));
    const item: BoundaryItem = {
      id: st.id, label: names(st.id), flagged: signs.length > 0, signs, returnShare: s.returnShare,
      returnTo: s.returnTo.map((x) => ({ to: x.to, label: names(x.to), share: x.share })), classMixShare: s.classMixShare,
      gain: null, agentOnRawInput: null, vsAgent: null, notes: [], notInModel: NOT_IN_MODEL, text: '',
    };
    if (signs.includes('input-returns')) {
      const tw = inputTwin(net, st.id, cfg);
      if (typeof tw === 'string') item.notes.push(tw);
      else {
        const r = run(tw.net);
        if (typeof r === 'string') item.notes.push(`двойник «стандарт входа» не посчитан: ${r}`);
        else {
          item.gain = gainOf(r, base, me); item.notes.push(...tw.notes);
          // for comparison — an agent on the same step without the input standard (the same agent assumptions)
          const av = st.agentFit?.physical === true ? 'шаг физический (agentFit.physical) — агента на нём не считаем' : agentStepVariant(net, agentSpecOf(net, st, cfg));
          const ra = typeof av === 'string' ? av : run(av.variant);
          if (typeof ra === 'string') item.notes.push(`агент на сыром входе не посчитан: ${ra}`);
          else { item.agentOnRawInput = gainOf(ra, base, me); item.vsAgent = gainOf(r, ra, me); }
        }
      }
    }
    if (signs.includes('class-mix') && !signs.includes('input-returns')) item.notes.push('разброс от смеси типов на входе двойником не выражается: разведите типы по своим шагам/очередям (маршрут по типу) и пересчитайте');
    if (item.flagged) {
      const cmp = item.vsAgent === null ? '' : item.vsAgent.verdict === 'better' ? ` Стандарт входа даёт процессу БОЛЬШЕ, чем агент на сыром входе (агент: ${gainText(item.agentOnRawInput!, c)}; разность «стандарт − агент»: ${gainText(item.vsAgent, c)}).`
        : item.vsAgent.verdict === 'worse' ? ` Агент на сыром входе даёт итогу больше (${gainText(item.agentOnRawInput!, c)}); доля возвратов при нём та же — по принципу методики «сначала вход» порядок прежний: стандарт входа, затем пересчёт (это принцип, не результат прогона).`
          : ` Агент на сыром входе: ${gainText(item.agentOnRawInput!, c)} — ${item.vsAgent.verdict === 'mixed' ? 'сравнение со стандартом входа смешанное' : 'от стандарта входа неотличимо'} (разность «стандарт − агент»: ${gainText(item.vsAgent, c)}).`;
      item.text = `«${item.label}» (${st.id}): вход нестандартен — ${[s.returnShare >= cfg.boundary.returnShare ? `возвраты назад ${pct(s.returnShare)} (${item.returnTo.map((x) => `${x.label} ${fmt(x.share)}`).join(' / ')})` : '', signs.includes('class-mix') ? `${pct(s.classMixShare!)} разброса времени — от смеси типов заявок` : ''].filter((x) => x !== '').join('; ')}. `
        + `Стандарт входа + контроль на входе${item.gain !== null ? `: ${gainText(item.gain, c)} (${item.notes[0]})` : ` — выигрыш не посчитан (${item.notes.join('; ')})`}.${cmp}`;
    }
    boundaries.push(item);
  }
  const bIdx = new Map(net.stations.map((x, i) => [x.id, i] as const));
  boundaries.sort((a, b) => Number(b.flagged) - Number(a.flagged) || gainOrder(a.gain, b.gain) || bIdx.get(a.id)! - bIdx.get(b.id)!);

  const exc = exceptionFlow(net, cfg, net.stations.filter((x) => sv.get(x.id)!.chaos.includes('branching')).map((x) => x.id));

  const price = c.exceptionClass === undefined ? null : exceptionPrice(net, c.exceptionClass, c);
  if (price !== null) runs += 2;

  const steps: StepFit[] = [];
  for (const st of net.stations) {
    const s = sig.get(st.id)!;
    const v = sv.get(st.id)!;
    const bd = boundaries.find((x) => x.id === st.id)!;
    const p = probe.get(st.id)!;
    const pa = probeAfter.get(st.id) ?? null;
    const now = p.gain?.verdict === 'better';
    const after = !now && pa?.verdict === 'better' ? top : null;
    const isConstraint = now || after !== null;
    const label = names(st.id);
    const reasons = [...v.reasons];
    const probeWord = (g: ProcessGain | null, world: string): string => {
      if (g === null) return `проба «шаг быстрее в ${fmt(k)} раза» ${world} не посчитана${p.why !== undefined ? ` (${p.why})` : ''}`;
      return `проба «шаг быстрее в ${fmt(k)} раза» ${world}: ${gainText(g, c)}`;
    };
    let cls: FitClass;
    // the internals twin (the step's procedure) is run for unformalized steps right away: it and the input twin decide where the chaos comes from
    let inner: { gain: ProcessGain | null; notes: string[] } | null = null;
    let chaosSource: StepFit['chaosSource'] = null;
    if (v.unformalized) {
      const innerSigns = v.chaos.filter((x) => !INPUT_SIGNS.includes(x));
      if (innerSigns.length > 0) {
        const tw = formalizeTwin(net, st.id, cfg);
        if (typeof tw === 'string') inner = { gain: null, notes: [tw] };
        else { const r = run(tw.net); inner = typeof r === 'string' ? { gain: null, notes: [...tw.notes, `двойник не посчитан: ${r}`] } : { gain: gainOf(r, base, me), notes: tw.notes }; }
      }
      // the main source is the input when input signs are present and the input standard gives the outcome at least as much as the internals procedure
      chaosSource = bd.flagged && (innerSigns.length === 0 || gainOrder(bd.gain, inner?.gain) <= 0) ? 'input' : 'inside';
    }
    if (v.unformalized) {
      cls = 'formalize-first';
      if (v.chaos.includes('exceptions') || v.chaos.includes('bypass') || v.chaos.includes('branching')) reasons.push('исключения и ветвление на шаге не оформлены (нет причины, владельца, правила): агент здесь НЕ кандидат — он учился бы на невидимых правилах; сначала единый видимый поток исключений (шаг 0)');
      if (chaosSource === 'input') reasons.unshift(`причина — ВХОД: основной источник хаоса шага — нестандартный вход (шаг 0 «границы»)${inner !== null ? (bd.gain?.verdict === 'better' ? '; стандарт входа даёт итогу не меньше регламента самого шага' : '; двойники входа и регламента шага от базы не отличимы — порядок по принципу «сначала вход»') : ''}; агент НЕ рекомендуется — на мусорном входе он ускоряет мусор и усиливает перепроизводство (принцип методики «сначала вход»; прогоном для этого шага не считается)`);
      reasons.push(`агент здесь выучит хаос; ${isConstraint ? 'шаг при этом держит итог' : 'шаг итог не держит'} — ${probeWord(p.gain, 'в базе')}`);
    } else if (v.deterministic) {
      cls = 'rule-or-script';
      reasons.push(`${now ? 'шаг — ограничение' : after !== null ? `шаг станет ограничением после расшивки «${names(after)}»` : 'шаг не ограничение'} — ${probeWord(now || after === null ? p.gain : pa, now || after === null ? 'в базе' : `после расшивки «${names(after)}»`)}; детерминированную работу скрипт делает дешевле агента`);
    } else if (isConstraint && s.workload >= cfg.volume.minWorkloadFte) {
      cls = 'agent-candidate';
      reasons.push(now ? `шаг — ограничение сейчас: ${probeWord(p.gain, 'в базе')}` : `шаг станет ограничением после расшивки «${names(after!)}»: ${probeWord(pa, `после расшивки «${names(after!)}»`)}; в базе — ${p.gain === null ? 'не посчитано' : gainText(p.gain, c)}`);
      reasons.push(`объём: работа шага ${fmt(s.workload)} человеко-ед. ≥ порога ${fmt(cfg.volume.minWorkloadFte)}`);
    } else {
      cls = 'no-gain';
      if (isConstraint) reasons.push(`шаг держит итог, но объём мал: работа шага ${fmt(s.workload)} человеко-ед. < порога ${fmt(cfg.volume.minWorkloadFte)} — агент не окупит внедрение`);
      else reasons.push(`не ограничение и не станет им: ${probeWord(p.gain, 'в базе')}${top !== null && top !== st.id ? `; ${probeWord(pa, `после расшивки «${names(top)}»`)}` : ''} — ускорение шага итог процесса не меняет`);
    }
    // the founder's word on the kind of work and the not-set numbers come before any verdict
    let needs: FitNeed[] | undefined;
    if (st.agentFit?.physical === true) {
      cls = 'physical';
      reasons.length = 0;
      reasons.push('работа шага физическая (agentFit.physical: true) — программный агент её не выполнит');
      reasons.push(isConstraint ? `шаг при этом держит итог — ${probeWord(now || after === null ? p.gain : pa, now || after === null ? 'в базе' : `после расшивки «${names(after!)}»`)}; ускорять его людьми, техникой или маршрутом, не агентом` : `шаг итог не держит — ${probeWord(p.gain, 'в базе')}`);
    } else {
      const gaps = verdictGaps(net, st, cls, v.chaos, s, top);
      const nature = cls === 'agent-candidate' && st.agentFit?.physical === undefined && st.agentFit?.inputKind === undefined;
      if (gaps.length > 0 || nature) {
        needs = [
          ...gaps.map((path) => ({ key: path, what: measureWhat(path) })),
          ...(nature ? [{ key: `nature:${st.id}`, what: tr('что это за работа: с информацией (agentFit.physical: false или agentFit.inputKind) или физическая (agentFit.physical: true)', 'what kind of work it is: information work (agentFit.physical: false or agentFit.inputKind) or physical (agentFit.physical: true)') }] : []),
        ];
        cls = 'undetermined';
        reasons.length = 0;
        if (gaps.length > 0) reasons.push(`класс опирался бы на незаданные числа (метка gap: в модели заглушка движка, а не число бизнеса): ${gaps.join(', ')} — вывода нет, пока их нет`);
        if (nature) reasons.push('не сказано, работа шага с информацией или физическая (доставка, сборка руками): годится ли шаг для программного агента, не сказать');
      }
    }

    // the "hypothesis" gate
    const keyPaths = [...cfg.gate.keyFields.map((f) => `${st.id}.${f}`), 'source.lambda'];
    // exit shares are key for any step with a fork (both the signals and the downstream flow depend on them)
    // (an edge the path does not name unambiguously — two exits in the same direction — cannot be tagged, so it is not a key number)
    if (st.out.length > 1) for (const e of st.out) { const path = `${st.id}.to.${e.to}`; if (st.out.filter((x) => x.to === e.to).length === 1 && !keyPaths.includes(path)) keyPaths.push(path); }
    // the class rests on the "constraint" probe, whose result also depends on the main constraint's numbers
    if (top !== null && top !== st.id) for (const f of cfg.gate.keyFields) keyPaths.push(`${top}.${f}`);
    const unmeasured = keyPaths.filter((path) => !isMeasured(net, path));
    const share = (keyPaths.length - unmeasured.length) / keyPaths.length;
    const hypothesisWhy: string[] = [];
    if (share < cfg.gate.minMeasuredShare) hypothesisWhy.push(`измерено ${keyPaths.length - unmeasured.length} из ${keyPaths.length} ключевых чисел шага (порог ${pct(cfg.gate.minMeasuredShare)}); не измерены: ${unmeasured.join(', ')}`);
    if (s.cv.ci !== undefined) {
      const at = (x: number): string => { const q = signalVerdict({ ...s, cv: { ...s.cv, value: x } }, cfg); return q.unformalized ? 'u' : q.deterministic ? 'd' : 'j'; };
      if (at(s.cv.ci.lo) !== at(s.cv.ci.hi)) hypothesisWhy.push(`класс меняется в пределах вилки разброса (cv ${fmt(s.cv.ci.lo)}…${fmt(s.cv.ci.hi)}) — уточнить разброс первым`);
    }
    const measure = unmeasured.map((path) => ({ path, what: measureWhat(path) }));

    const fit: StepFit = {
      id: st.id, label, class: cls, classLabel: fitClassLabel(cls), ...(needs !== undefined ? { needs } : {}), hypothesis: hypothesisWhy.length > 0, hypothesisWhy, measure, reasons,
      signals: s, chaos: v.chaos, chaosSource,
      load: stBand(base, st.id, (x) => x.rho), queue: stBand(base, st.id, (x) => x.Lq),
      constraint: { now, after, probe: p.gain, probeAfter: pa, how: p.how },
      action: { kind: 'none', text: '', gain: null, notes: [] },
      rank: 0,
    };

    // 3. the class's action — a twin against the base
    if (cls === 'formalize-first') {
      if (chaosSource === 'input') {
        fit.action = {
          kind: 'input-standard', gain: bd.gain,
          text: `сначала стандарт входа + контроль на входе (шаг 0)${inner !== null ? ', затем правило / регламент / чек-лист на сам шаг' : ''}, затем пересчёт (ops agent-fit заново)`,
          notes: [...bd.notes.slice(0, 1), ...(inner !== null ? [`регламент самого шага отдельно: ${inner.gain !== null ? gainText(inner.gain, c) : inner.notes.join('; ')}`] : [])],
        };
      } else fit.action = { kind: 'formalize', text: `${bd.flagged ? 'стандарт входа (шаг 0) и ' : ''}правило / регламент / чек-лист на шаг, затем пересчёт (ops agent-fit заново)`, gain: inner?.gain ?? null, notes: inner?.notes ?? [] };
    } else if (cls === 'rule-or-script') {
      const tw = speedTwin(net, st.id, cfg.script.speed, cfg.script.cv);
      const r = run(tw.net);
      const g = typeof r === 'string' ? null : gainOf(r, base, me);
      const freed = s.workload * (1 - 1 / cfg.script.speed);
      fit.action = {
        kind: 'script', text: 'правило или скрипт вместо ручной работы', gain: g,
        notes: [`двойник «скрипт»: ${tw.how === 'time' ? `время шага ÷ ${fmt(cfg.script.speed)}, разброс ${fmt(cfg.script.cv)}` : `мощность шага × ${fmt(cfg.script.speed)}`} (допущение)`, `освобождается ≈ ${fmt(freed)} человеко-ед. работы шага (по формуле: поток × время × (1 − 1/${fmt(cfg.script.speed)}); допущение о скорости скрипта)`, ...(typeof r === 'string' ? [`двойник не посчитан: ${r}`] : [])],
      };
      const spec = agentSpecOf(net, st, cfg);
      const { handoff: _h, escalatedHarder: _e, ranges: _r, ...plain } = spec;
      const av = agentStepVariant(net, { ...plain, escalateShare: 0 });
      if (typeof av === 'string' || typeof r === 'string') fit.scriptVsAgent = { agent: null, diff: null, text: `агент на этом шаге не сравнён: ${typeof av === 'string' ? av : r as string}` };
      else {
        const ra = run(av.variant);
        if (typeof ra === 'string') fit.scriptVsAgent = { agent: null, diff: null, text: `агент на этом шаге не сравнён: ${ra}` };
        else {
          // money is NOT compared here: the "script" twin keeps the rate of the step's people, the agent removes it, and the agent's price is not set
          const noMoney = (g: ProcessGain): ProcessGain => ({ ...g, profit: null });
          const diff = noMoney(gainOf(ra, r, me));
          fit.scriptVsAgent = { agent: noMoney(gainOf(ra, base, me)), diff, text: diff.verdict === 'better' ? `агент (скорость ×${fmt(spec.speed)}, переделка ${pct(spec.reworkShare ?? 0)} — допущения) даёт процессу больше скрипта: ${gainText(diff, c)} — проверьте допущение о скорости скрипта` : `агент (скорость ×${fmt(spec.speed)}, переделка ${pct(spec.reworkShare ?? 0)} — допущения) не даёт процессу больше скрипта: разность «агент − скрипт» ${gainText(diff, c)}` };
        }
      }
    } else if (cls === 'agent-candidate') {
      fit.agent = agentBlock(net, st, cfg, c, base, run, names);
      const best = fit.agent.variants.filter((x) => x.gain !== null).sort((a, b) => gainOrder(a.gain, b.gain))[0];
      // a refusal of the agent-step mechanics (approval/stand-up inside the step, a physical resource, an agent already in place) is reported with its reason, not silently:
      // in this method approval is a SEPARATE next step done by people after the agent's step (the overproduction flag checks exactly that step)
      if (best === undefined) {
        const why = [...new Set(fit.agent.variants.map((x) => x.refused ?? '').filter((x) => x !== ''))].join('; ');
        reasons.push(`по признакам — кандидат, но вариант с агентом не собирается: ${why}${st.approval !== undefined || st.meeting !== undefined ? ' — вынесите согласование отдельным шагом людей после этого шага и пересчитайте' : ''}; выигрыш агента не посчитан`);
      }
      fit.action = { kind: 'agent', text: best === undefined ? 'агент на шаге — вариант не собран (причина выше)' : `агент на шаге (${best.label})`, gain: best?.gain ?? null, notes: best?.assumptions ?? fit.agent.variants.map((x) => x.refused ?? '').filter((x) => x !== '') };
    } else if (cls === 'physical') {
      fit.action = { kind: 'none', text: isConstraint ? 'агента не ставить: шаг физический; он держит итог — ускорять людьми, техникой или маршрутом и пересчитать' : 'агента не ставить: шаг физический', gain: p.gain, notes: ['выигрыш — проба «шаг быстрее» (см. причины)'] };
    } else if (cls === 'undetermined') {
      fit.action = { kind: 'none', text: `пока нельзя сказать — нужно: ${needs!.map((n) => n.key).join(', ')}`, gain: null, notes: [] };
    } else {
      fit.action = { kind: 'none', text: 'агента не ставить; ускорять шаг незачем', gain: p.gain, notes: ['выигрыш — проба «шаг быстрее» (см. причины)'] };
    }
    steps.push(fit);
  }

  // order — by the expected gain for the process from the class's action; undetermined and no-gain go last
  const idx = new Map(net.stations.map((s, i) => [s.id, i] as const));
  const tail = (f: StepFit): number => (f.class === 'no-gain' ? 2 : f.class === 'undetermined' ? 1 : 0);
  steps.sort((a, b) => tail(a) - tail(b) || gainOrder(a.action.gain, b.action.gain) || idx.get(a.id)! - idx.get(b.id)!);
  steps.forEach((f, i) => { f.rank = i + 1; });

  const rep: AgentFitReport = {
    metric: c.metric, metricLabel: scenarioMetric(c.metric).label, seed: c.seed, R: c.R, warmup: c.warmup, horizon: c.horizon, runs,
    thresholds: cfg,
    base: {
      lead: bandOf(base.map((r) => r.lead)), throughput: bandOf(base.map((r) => r.thr)), wip: bandOf(base.map((r) => r.wip)), loss: bandOf(base.map((r) => r.loss)),
      profit: money ? bandOf(base.map((r) => r.profit!)) : null,
    },
    topConstraint: top, boundaries, exceptions: exc, exceptionPrice: typeof price === 'string' ? null : price, exceptionPriceRefused: typeof price === 'string' ? price : null, steps, notes, text: [],
  };
  rep.text = agentFitText(rep, c.file);
  return rep;
}

/** Agent numbers from the config → an `agent-step` spec (all of them are assumptions with ranges). */
export function agentSpecOf(net: SandboxNet, st: SandboxStation, cfg: AgentFitConfig): AgentStepSpec {
  const a = cfg.agent;
  const tau = stepTime(net, st).mean;
  return {
    step: st.id, speed: a.speed.value, parallel: Math.max(a.parallelMin, humansOnStep(net, st)),
    escalateShare: a.escalateShare.value, reworkShare: a.reworkShare.value,
    ...(a.escalateShare.value > 0 ? { handoff: a.handoffShare.value * tau, escalatedHarder: a.harder.value } : {}),
    ranges: {
      speed: [a.speed.lo, a.speed.hi], escalateShare: [a.escalateShare.lo, a.escalateShare.hi], reworkShare: [a.reworkShare.lo, a.reworkShare.hi],
      ...(a.escalateShare.value > 0 ? { handoff: [a.handoffShare.lo * tau, a.handoffShare.hi * tau] as [number, number], escalatedHarder: [a.harder.lo, a.harder.hi] as [number, number] } : {}),
    },
  };
}

const upstreamQ = (r: Rep, ids: ReadonlySet<string>): number => { let q = 0; for (const [k, s] of r.st) if (ids.has(k)) q += s.Lq; return q; };

function queueMoved(v: readonly Rep[], b: readonly Rep[], skip: string, names: (id: string) => string, minGrowth: number, minQueue: number): QueueMove | null {
  let best: QueueMove | null = null;
  const ids = new Set<string>();
  for (const r of v) for (const id of r.st.keys()) ids.add(id);
  for (const id of ids) {
    if (id === skip) continue;
    const qa = v.map((r) => r.st.get(id)?.Lq ?? 0);
    const qb = b.map((r) => r.st.get(id)?.Lq ?? 0);
    const growth = bandOf(qa.map((x, i) => x - qb[i]!));
    const after = bandOf(qa);
    const before = bandOf(qb);
    // "moved" — the queue grew materially (the CI of the increase is above zero, by a factor of minGrowth) AND became noticeable (≥ minQueue requests)
    if (!(growth.lo > 0) || !(after.value >= minGrowth * before.value) || !(after.value >= minQueue)) continue;
    if (best === null || growth.value > best.growth.value) best = { step: id, label: names(id), queueBase: before, queueAfter: after, growth };
  }
  return best;
}

function agentBlock(net: SandboxNet, st: SandboxStation, cfg: AgentFitConfig, c: AgentFitCfg, base: readonly Rep[], run: (n: SandboxNet, R?: number) => Rep[] | string, names: (id: string) => string): AgentBlock {
  const me = cfg.constraint.minEffectPct;
  const spec = agentSpecOf(net, st, cfg);
  const a = cfg.agent;
  const tau = stepTime(net, st).mean;
  const numbers: AgentBlock['numbers'] = ([
    ['speed', a.speed.value, a.speed.lo, a.speed.hi], ['escalateShare', a.escalateShare.value, a.escalateShare.lo, a.escalateShare.hi], ['reworkShare', a.reworkShare.value, a.reworkShare.lo, a.reworkShare.hi],
    ...(a.escalateShare.value > 0 ? [['handoff', a.handoffShare.value * tau, a.handoffShare.lo * tau, a.handoffShare.hi * tau], ['escalatedHarder', a.harder.value, a.harder.lo, a.harder.hi]] as const : []),
  ] as ReadonlyArray<readonly [AgentNumKey, number, number, number]>).map(([key, value, lo, hi]) => ({ key, label: AGENT_NUM_LABEL[key], value, lo, hi, status: 'assumed' as const }));
  const variants: AgentVariantResult[] = [];
  const nameOf = (id: string, variantNet: SandboxNet): string => variantNet.stations.find((x) => x.id === id)?.label?.trim() || names(id);
  let mainReps: Rep[] | null = null;
  let mainNet: SandboxNet | null = null;
  let perRequest: AgentPerRequest | null = null;
  for (const mode of ['replace', 'mixed'] as const) {
    if (mode === 'mixed' && st.staffedBy !== 'pool') continue; // alongside people — only for a pool step (agent-step mechanics)
    const label = mode === 'replace' ? tr('агент вместо людей шага, сложное — людям (эскалация)', 'an agent instead of the step people, hard cases to people (escalation)') : tr('агент рядом с людьми шага (смешанная раздача)', 'an agent next to the step people (mixed dispatch)');
    const av = agentStepVariant(net, { ...spec, ...(mode === 'mixed' ? { mixed: true } : {}) });
    if (typeof av === 'string') { variants.push({ mode, label, gain: null, refused: av, queueMoved: null, assumptions: [] }); continue; }
    const r = run(av.variant);
    if (typeof r === 'string') { variants.push({ mode, label, gain: null, refused: r, queueMoved: null, assumptions: av.assumptions }); continue; }
    if (mode === 'replace') { mainReps = r; mainNet = av.variant; perRequest = av.perRequest; }
    variants.push({ mode, label, gain: gainOf(r, base, me), queueMoved: queueMoved(r, base, st.id, (id) => nameOf(id, av.variant), cfg.overproduction.queueGrowth, cfg.overproduction.minQueue), assumptions: av.assumptions });
  }
  // edges of the agent-number ranges — one at a time, both edges, on fewer replications (the same seeds)
  const edges: AgentEdgeCheck[] = [];
  const mainV = variants.find((x) => x.mode === 'replace')?.gain?.verdict;
  let edgesNote = 'не проверено: вариант «агент вместо людей» не собран';
  if (mainV !== undefined) {
    const R = Math.min(c.R, cfg.run.edgeR);
    const bR = base.slice(0, R);
    for (const key of ['speed', 'escalateShare', 'reworkShare'] as const) {
      const rg = spec.ranges![key]!;
      for (const side of ['lo', 'hi'] as const) {
        const value = rg[side === 'lo' ? 0 : 1];
        if (value === spec[key]) continue;
        let s2 = withAgentNumber(spec, key, value);
        if (key === 'escalateShare' && !(value > 0)) { const { handoff: _h, escalatedHarder: _e, ...rest } = s2; s2 = rest; }
        const ev = agentStepVariant(net, s2);
        if (typeof ev === 'string') { edges.push({ key, side, value, verdict: 'refused', why: ev }); continue; }
        const r = run(ev.variant, R);
        if (typeof r === 'string') { edges.push({ key, side, value, verdict: 'refused', why: r }); continue; }
        edges.push({ key, side, value, verdict: gainOf(r, bR, me).verdict });
      }
    }
    const word = (x: string): string => (x === 'better' ? 'лучше базы' : x === 'worse' ? 'хуже базы' : x === 'same' ? 'неотличимо от базы' : x === 'mixed' ? 'смешанно (время лучше, поток/потери/прибыль хуже)' : 'не собран');
    const flips = edges.filter((e) => e.verdict !== 'refused' && e.verdict !== mainV);
    const unchecked = edges.filter((e) => e.verdict === 'refused');
    edgesNote = flips.length === 0
      ? `итог «${word(mainV)}» держится на ${unchecked.length === 0 ? 'всех' : 'проверенных'} краях вилок (скорость, эскалация, переделка — по одному, ${R} повторов)${unchecked.length > 0 ? `; не проверены: ${unchecked.map((e) => `${AGENT_NUM_LABEL[e.key]} = ${fmt(e.value)}`).join('; ')}` : ''}`
      : `итог «${word(mainV)}» МЕНЯЕТСЯ на краях: ${flips.map((e) => `${AGENT_NUM_LABEL[e.key]} = ${fmt(e.value)} → «${word(e.verdict)}»`).join('; ')} — эти числа измерить пилотом первыми`;
  }
  const overproduction = mainReps !== null && mainNet !== null ? overproductionOf(net, st, spec, cfg, c, base, mainReps, mainNet, run, names) : [];
  return { step: st.id, numbers, parallel: spec.parallel!, perRequest, variants, edges, edgesNote, overproduction };
}

/**
 * OVERPRODUCTION: for the direct consumers of the agent's step (the next step done by people: approval / review /
 * consumption), compare the agent's capacity towards them with their own capacity and confirm it with a run
 * (utilization, queue, stale requests). The "WIP limit" variant: the buffer in front of the consumer is bounded
 * (`inputCap`) — the agent, once done, waits for room (blocking after service, an engine mechanic), so the queue stays
 * BEFORE the agent, where the work has not been produced yet.
 */
function overproductionOf(net: SandboxNet, st: SandboxStation, spec: AgentStepSpec, cfg: AgentFitConfig, c: AgentFitCfg, base: readonly Rep[], vReps: readonly Rep[], vNet: SandboxNet, run: (n: SandboxNet, R?: number) => Rep[] | string, names: (id: string) => string): Overproduction[] {
  const out: Overproduction[] = [];
  const o = cfg.overproduction;
  const me = cfg.constraint.minEffectPct;
  const tau = stepTime(net, st).mean;
  const q = spec.reworkShare ?? 0;
  const p = spec.escalateShare ?? 0;
  const tot = st.out.reduce((x, e) => x + Math.max(0, e.prob), 0);
  const lam = flowTo(net, st.id);
  const targets = new Map<string, number>();
  for (const e of st.out) if (e.to !== SANDBOX_SINK && e.to !== st.id && e.prob > 0 && tot > 0) targets.set(e.to, (targets.get(e.to) ?? 0) + e.prob / tot);
  for (const [id, pr] of targets) {
    const d = net.stations.find((x) => x.id === id);
    if (d === undefined || d.agent !== undefined) continue; // a road or an agent step is not a human consumer
    const cap = stepCapacity(net, d);
    if (!(cap.servers > 0) || !Number.isFinite(cap.perTime)) continue;
    // the agent itself resolves (1 − p − q) of the passes; passes per unit of time — parallel × speed ÷ τ
    const own = (1 - p - q) * pr;
    const agentCap = (sp: number): number => spec.parallel! * sp / tau * own;
    const [slo, shi] = spec.ranges!.speed!;
    const ratio = agentCap(spec.speed) / cap.perTime;
    if (!(ratio >= o.minCapacityRatio)) continue;
    const qb = bandOf(base.map((r) => r.st.get(id)?.Lq ?? 0));
    const qa = bandOf(vReps.map((r) => r.st.get(id)?.Lq ?? 0));
    const growth = bandOf(vReps.map((r, i) => (r.st.get(id)?.Lq ?? 0) - (base[i]!.st.get(id)?.Lq ?? 0)));
    const util = bandOf(vReps.map((r) => r.st.get(id)?.rho ?? 0));
    const staleOf = (reps: readonly Rep[]): Band | null => (d.patienceMean !== undefined && d.patienceMean > 0
      ? bandOf(reps.map((r) => { const s = r.st.get(id); const n = (s?.served ?? 0) + (s?.abandoned ?? 0); return n > 0 ? (s!.abandoned) / n : 0; })) : null);
    // the run confirms it: the approver's queue GREW against the base (the CI of the increase is above zero) and the approver is saturated, or the queue grew severalfold and is noticeable
    const active = growth.lo > 0 && (util.value >= o.rhoSaturated || (qa.value >= o.queueGrowth * qb.value && qa.value >= o.minQueue));
    const dm = modelNum(net, `${d.id}.serviceMean`, d.serviceMean);
    const approverCapacity: ProvNum = dm.ci !== undefined && dm.ci.lo > 0
      ? { value: cap.perTime, ci: { lo: cap.perTime * d.serviceMean / dm.ci.hi, hi: cap.perTime * d.serviceMean / dm.ci.lo }, source: { kind: 'computed', from: `люди шага ÷ время шага (${dm.source.from})${cap.note !== undefined ? `; ${cap.note}` : ''}` } }
      : { value: cap.perTime, point: 'input', source: { kind: 'computed', from: `люди шага ÷ время шага (${dm.source.from})${cap.note !== undefined ? `; ${cap.note}` : ''}` } };
    const back = d.out.filter((e) => e.to === st.id).reduce((x, e) => x + e.prob, 0) / Math.max(1e-12, d.out.reduce((x, e) => x + Math.max(0, e.prob), 0));
    const label = names(id);
    const item: Overproduction = {
      status: active ? 'active' : 'latent', step: id, label,
      kind: d.approval !== undefined ? 'approval' : d.control !== undefined ? 'control' : 'consumer',
      agentCapacity: { value: agentCap(spec.speed), ci: { lo: agentCap(slo), hi: agentCap(shi) }, source: { kind: 'assumption', from: `числа агента — допущения: ${spec.parallel} параллельно × скорость ${fmt(spec.speed)} [${fmt(slo)}; ${fmt(shi)}] ÷ время шага ${fmt(tau)} × доля «решил сам → этому шагу» ${fmt(own)}` } },
      approverCapacity, capacityRatio: ratio,
      demand: { value: lam * pr, point: 'input', source: { kind: 'computed', from: `поток на шаг агента ${fmt(lam)} × доля ветки ${fmt(pr)} (по модели, без потерь выше по потоку)` } },
      queueBase: qb, queueAfter: qa, growth, utilAfter: util, staleAfter: staleOf(vReps), returnShare: back > 0 ? back : null,
      wipLimit: null, remedies: REMEDIES, text: '',
    };
    if (active) {
      const capN = Math.max(1, Math.ceil(o.wipLimitPerServer * cap.servers));
      const baseIds = new Set(net.stations.map((x) => x.id));
      const agentIds = new Set([st.id, ...vNet.stations.map((x) => x.id).filter((x) => !baseIds.has(x))]);
      const lim = clone(vNet);
      const ld = lim.stations.find((x) => x.id === id)!;
      ld.inputCap = capN;
      const lr = run(lim);
      if (typeof lr === 'string') item.wipLimitRefused = `вариант «лимит WIP ${capN}» не посчитан: ${lr}`;
      else if (lr.some((r) => r.deadlock)) item.wipLimitRefused = `вариант «лимит WIP ${capN}» встал в тупик (возвраты от «${label}» к шагу агента при полном буфере) — лимит нужен тянущий, не блокирующий (см. Б-1203)`;
      else {
        item.wipLimit = {
          cap: capN, queueLimited: bandOf(lr.map((r) => r.st.get(id)?.Lq ?? 0)), gain: gainOf(lr, vReps, me), staleLimited: staleOf(lr),
          // the queue in front of the agent and at the people handling its escalations (the agent's step + steps absent from the base)
          agentQueueLimited: bandOf(lr.map((r) => upstreamQ(r, agentIds))), agentQueueUnlimited: bandOf(vReps.map((r) => upstreamQ(r, agentIds))),
        };
      }
    }
    const bw = (b: Band): string => `${fmt(b.value)} [${fmt(b.lo)}; ${fmt(b.hi)}]`;
    const pw = (x: ProvNum): string => `${fmt(x.value)}${x.ci !== undefined ? ` [${fmt(x.ci.lo)}; ${fmt(x.ci.hi)}]` : ''}`;
    const w = item.wipLimit;
    item.text = `${active ? 'ПЕРЕПРОИЗВОДСТВО' : 'скрытое перепроизводство (проявится при росте спроса)'}: агент может отдавать шагу «${label}» ${pw(item.agentCapacity)} в ед. времени (допущения агента), а шаг пропускает ${pw(approverCapacity)} (${approverCapacity.source.from.includes('замер') || approverCapacity.source.from.includes('журнал') ? 'по замеру времени шага' : 'время шага — не замер'}) — в ${fmt(ratio)} раза меньше; спрос ${fmt(item.demand.value)}. `
      + `Прогон: загрузка «${label}» ${bw(util)}, очередь у него ${bw(qb)} → ${bw(qa)} (прирост ${bw(growth)})`
      + `${item.staleAfter !== null ? `, не дождались согласования (устарело) ${bw({ value: item.staleAfter.value * 100, lo: item.staleAfter.lo * 100, hi: item.staleAfter.hi * 100 })} % поданного` : ''}`
      + `${item.returnShare !== null ? `, возвраты от него на переделку ${pct(item.returnShare)}` : ''}.`
      + `${w !== null ? ` Лимит WIP ${w.cap} перед «${label}» (агент ждёт места): очередь у него ${bw(w.queueLimited)} вместо ${bw(qa)}, очередь перед агентом и у людей на его эскалациях ${bw(w.agentQueueUnlimited)} → ${bw(w.agentQueueLimited)}${w.staleLimited !== null ? `, устарело ${bw({ value: w.staleLimited.value * 100, lo: w.staleLimited.lo * 100, hi: w.staleLimited.hi * 100 })} %` : ''}; итог процесса к варианту без лимита: ${gainText(w.gain, c)}.` : item.wipLimitRefused !== undefined ? ` ${item.wipLimitRefused}.` : ''}`;
    out.push(item);
  }
  return out.sort((x, y) => (x.status === y.status ? y.capacityRatio - x.capacityRatio : x.status === 'active' ? -1 : 1));
}

/* ── text ─────────────────────────────────────────────────────────────── */

const dw = (d: Delta, unit = ''): string => `${d.value > 0 ? '+' : ''}${fmt(d.value)}${unit} [${fmt(d.lo)}; ${fmt(d.hi)}]${d.rel !== null ? ` (${d.rel > 0 ? '+' : ''}${fmt(d.rel * 100)} %)` : ''}`;

/** One line: "what happened to the process outcome". */
export function gainText(g: ProcessGain, c: { metric: FitMetric }): string {
  const lead = `${scenarioMetric(c.metric).label} ${dw(g.lead)}`;
  const thr = `поток на выходе ${dw(g.throughput)}`;
  const loss = `потери ${g.loss.value > 0 ? '+' : ''}${fmt(g.loss.value * 100)} п.п. [${fmt(g.loss.lo * 100)}; ${fmt(g.loss.hi * 100)}]`;
  const money = g.profit !== null ? `; прибыль за окно ${dw(g.profit)}` : '';
  const head = g.verdict === 'better' ? `итог ЛУЧШЕ (${g.via === 'throughput' ? 'поток' : g.via === 'loss' ? 'потери' : 'время'})` : g.verdict === 'worse' ? 'итог ХУЖЕ' : g.verdict === 'mixed' ? 'итог СМЕШАННЫЙ (время прохода лучше, но поток, потери или прибыль хуже — время считается по дошедшим)' : 'итог не меняется';
  return `${head}: ${thr}, ${loss}, ${lead}${money}`;
}

export function agentFitText(r: AgentFitReport, file?: string): string[] {
  const out: string[] = [];
  const b = (x: Band): string => `${fmt(x.value)} [${fmt(x.lo)}; ${fmt(x.hi)}]`;
  out.push(`Куда ставить ИИ-агента (сид ${r.seed}, ${r.R} повторов, окно ${fmt(r.warmup)}…${fmt(r.horizon)}, прогонов ${r.runs}; интервалы — 95 % по повторам; пороги — конфиг). База: поток ${b(r.base.throughput)}, потери ${b({ value: r.base.loss.value * 100, lo: r.base.loss.lo * 100, hi: r.base.loss.hi * 100 })} %, ${r.metricLabel} ${b(r.base.lead)}${r.base.profit !== null ? `, прибыль за окно ${b(r.base.profit)}${r.base.profit.value < 0 ? ' (база убыточна: «прибыль +N %» ниже — сокращение убытка в долях его величины)' : ''}` : ''}.`);
  const topStep = r.steps.find((s) => s.id === r.topConstraint);
  out.push(topStep !== undefined ? `Главное ограничение процесса — «${topStep.label}» (проба ускорения даёт наибольший выигрыш итога).` : 'Ни один шаг итог не держит: ускорение любого шага по отдельности процесс существенно не меняет.');
  for (const n of r.notes) out.push(`⚠ ${n}`);
  const fl = r.boundaries.filter((x) => x.flagged);
  out.push(`Шаг 0. Границы — входы и выходы шагов (сначала стандарт входов, потом внутренности шагов, потом правила/скрипты, потом агенты): ${fl.length === 0 ? `по модели нестандартных входов не видно (возвратов назад ≥ ${fmt(r.thresholds.boundary.returnShare * 100)} % и разброса от смеси типов нет)` : `нестандартный вход у ${fl.length} из ${r.boundaries.length} шагов`}.`);
  for (const x of fl) out.push(`   ${x.text}`);
  out.push(`   чего про входы в модели нет — замерить в поле: ${(r.boundaries[0]?.notInModel ?? []).join('; ')}.`);
  out.push(`   ${r.exceptions.text}`);
  out.push(`   про исключения замерить: ${r.exceptions.notInModel.join('; ')}.`);
  if (r.exceptionPrice !== null) out.push(`   ${r.exceptionPrice.text}`);
  else if (r.exceptionPriceRefused !== null) out.push(`   Цена исключения не посчитана: ${r.exceptionPriceRefused}.`);
  else if ((r.exceptions.classIds ?? []).length > 1) out.push(`   Цена исключения (что особый тип заявок приносит и чего стоит остальному потоку): назовите тип — --exception <${r.exceptions.classIds.join('|')}>.`);
  out.push('Классы шагов (по ожидаемому выигрышу процесса):');
  for (const s of r.steps) {
    out.push(`${s.rank}. «${s.label}» (${s.id}) — ${s.classLabel.toUpperCase()}${s.needs !== undefined ? ` (нужно: ${s.needs.map((n) => n.key).join(', ')})` : ''}${s.hypothesis && s.class !== 'physical' && s.class !== 'undetermined' ? ' — ГИПОТЕЗА' : ''}; загрузка ${b(s.load)}, очередь ${b(s.queue)}`);
    out.push(`   потому что: ${s.reasons.join('; ')}.`);
    if (s.needs !== undefined) out.push(`   нужно: ${s.needs.map((n) => `${n.key} — ${n.what}`).join('; ')}.`);
    if (s.action.kind !== 'none') {
      out.push(`   что делать: ${s.action.text}${s.action.gain !== null ? ` — ${gainText(s.action.gain, r)}` : ''}${s.action.notes.length > 0 ? ` (${s.action.notes.slice(0, s.action.kind === 'agent' ? 0 : 3).join('; ')})`.replace(' ()', '') : ''}.`);
    } else out.push(`   что делать: ${s.action.text}.`);
    if (s.scriptVsAgent !== undefined) out.push(`   скрипт или агент: ${s.scriptVsAgent.text}.`);
    if (s.agent !== undefined) {
      out.push(`   числа агента — ДОПУЩЕНИЯ (нет пилота): ${s.agent.numbers.map((n) => `${n.label} ${fmt(n.value)} [${fmt(n.lo)}; ${fmt(n.hi)}]`).join('; ')}; параллельно ${s.agent.parallel}.`);
      for (const v of s.agent.variants) {
        out.push(`   вариант «${v.label}»: ${v.gain !== null ? gainText(v.gain, r) : `не посчитан — ${v.refused}`}.`);
        if (v.queueMoved !== null) out.push(`     ⇒ очередь переехала на шаг «${v.queueMoved.label}»: ${b(v.queueMoved.queueBase)} → ${b(v.queueMoved.queueAfter)} заявок (прирост ${b(v.queueMoved.growth)}).`);
      }
      out.push(`   устойчивость к числам агента: ${s.agent.edgesNote}.`);
      for (const o of s.agent.overproduction) {
        out.push(`   ${o.text}`);
        out.push(`     что делать с перепроизводством: ${o.remedies.join('; ')}.`);
      }
    }
    if (s.hypothesis) {
      // an undetermined step states no class, so there is nothing to call a hypothesis (its needs are printed above)
      if (s.class !== 'undetermined') out.push(`   гипотеза, не вывод: ${s.hypothesisWhy.join('; ')}.`);
      if (s.measure.length > 0) out.push(`   замерить: ${s.measure.map((m) => `${m.path} — ${m.what}`).join('; ')}; порядок замеров по ценности — ops readiness ${file ?? '<модель>'} <вариант> --voi.`);
    }
  }
  return out;
}
