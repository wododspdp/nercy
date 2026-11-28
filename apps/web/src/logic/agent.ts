/**
 * AI agent as the executor of a step.
 *
 * The agent is a PROPERTY of the step (like an approval): the engine is unchanged; before a run the network is
 * EXPANDED into an ordinary one.
 *   • `mode: "replace"` (default) — the agent does the step: step time ÷ `speed`, the step's `servers` is the
 *       agent's concurrency;
 *   • `mode: "assist"` — people run the step, the agent takes subtasks (`subtasks` with `executor` agent / either):
 *       step time × m, m = b + (1 − b) · (1 − Σ timeShare · fit · (1 − 1/speed)),  b — bypass share
 *       (`agentFit.bypassShare`).
 *     The mean is exact; spread and shape stay those of the step (bypass and "agent failed" do not produce a
 *     mixture of shapes).
 * Pass outcomes are shares PER pass (attempt):
 *   • `reworkShare` — an error caught by a check → rework on the same step (a loop; flow into the step λ / (1 − q));
 *   • `escalateShare` → escalation to a human: a route branch to step `escalateTo` (flow there p·λ / (1 − q));
 *   • the remainder 1 − q − p is split between the step's previous exits in the previous proportion (shares by
 *     request class and by tag likewise).
 * Money — `costPerCall` per pass (rework included) — is handled in `economics.ts`; agent slots in payroll use the
 * step's `rate`, and 0 without a rate (an agent is not paid a salary; a subscription is set as the slot rate).
 * Numbers come from code only (the LLM computes nothing). A network without agents is THE SAME object (the run is
 * bit-for-bit identical).
 */
import type { SandboxEdge, SandboxNet, SandboxStation } from './sandbox.js';

export interface SandboxAgent {
  /** replace — the agent does the step; assist — people do, the agent takes subtasks. Absent — replace */
  mode?: 'replace' | 'assist';
  /** how many times faster the agent is than the given time (of the step — replace; of the subtask — assist); > 0, default 1 */
  speed?: number;
  /** price of one call (one pass of the step), ≥ 0 */
  costPerCall?: number;
  /** share of passes with an error caught by a check → rework on this step, [0; 1) */
  reworkShare?: number;
  /** share of passes escalated to a human, [0; 1); requires `escalateTo` */
  escalateShare?: number;
  /** id of the people step that receives escalations */
  escalateTo?: string;
  /** passport field (does not affect the physics) */
  vendor?: string;
  product?: string;
  version?: string;
}

export interface SandboxSubtask {
  id: string;
  label?: string;
  /** share of the step time, [0; 1]; Σ over the step = 1 (linter L023) */
  timeShare: number;
  kind?: 'draft' | 'prepare' | 'search' | 'check' | 'decide' | 'other';
  /** who can do it; absent — a human */
  executor?: 'human' | 'agent' | 'either';
  /** share of cases where the agent copes with the subtask (otherwise a human does it), [0; 1]; default 1 */
  fit?: number;
}

/** The step's fitness for an agent; currently only `bypassShare` affects the physics (in assist mode). */
export interface SandboxAgentFit {
  inputKind?: 'digital' | 'paper' | 'voice' | 'mixed';
  errorCost?: number;
  hasRulesKb?: boolean;
  /** share of cases where the human works the old way, without the agent, [0; 1] */
  bypassShare?: number;
  bypassReason?: string;
  /**
   * The step's work is physical (carrying, delivering, assembling by hand): a software agent cannot do it.
   * `true` — agent-fit never calls the step an agent candidate; `false` — information work, stated by the founder;
   * absent — unknown (agent-fit does not call the step a candidate either, it asks). Not physics.
   */
  physical?: boolean;
}

/**
 * AI agent as an executor in the SHARED pool (`resources[]` with `executorType: "agent"`) next to people.
 * Speed — `skills` (as for a human: step time ÷ speed); outcome — shares PER PASS handled by the agent:
 * `reworkShare` → back into this step's queue; `escalateShare` → to the people step `escalateTo`; the rest follows
 * the step's usual route. Who goes first is set by the step's `dispatch` (`priority`: agent first / last); to split
 * by request class, route the classes to two steps. `costPerCall` × passes taken by the agent goes into
 * `agentCost`; the agent's payroll without `rate` is 0.
 */
export interface SandboxPoolAgent {
  costPerCall?: number;
  reworkShare?: number;
  escalateShare?: number;
  escalateTo?: string;
  vendor?: string;
  product?: string;
  version?: string;
}

/** The pool executor is an AI agent. */
export const isPoolAgent = (r: { executorType?: string }): boolean => r.executorType === 'agent';

/** Pass outcome for the engine (`ResourceCfg.agent`): only shares > 0; no outcome — undefined (the field is omitted). */
export function poolAgentCore(r: { executorType?: string; agent?: SandboxPoolAgent }): { reworkShare?: number; escalateShare?: number; escalateTo?: string } | undefined {
  if (!isPoolAgent(r) || r.agent === undefined) return undefined;
  const q = r.agent.reworkShare ?? 0;
  const p = r.agent.escalateShare ?? 0;
  if (!(q > 0 || p > 0)) return undefined;
  return { ...(q > 0 ? { reworkShare: q } : {}), ...(p > 0 ? { escalateShare: p, escalateTo: r.agent.escalateTo! } : {}) };
}

/** Pool agent checks in words (the text starts with "исполнитель-агент" — the linter maps it to L025). */
export function poolAgentProblems(net: SandboxNet): string[] {
  const out: string[] = [];
  for (const r of net.resources ?? []) {
    const who = `исполнитель-агент «${r.id}»`;
    if (r.executorType !== undefined && r.executorType !== 'human' && r.executorType !== 'agent') out.push(`${who}: тип исполнителя — human или agent, а не «${String(r.executorType)}»`);
    const a = r.agent;
    if (a === undefined) continue;
    if (!isPoolAgent(r)) { out.push(`${who}: параметры агента у человека — поставьте executorType: "agent" или уберите agent`); continue; }
    if (a.costPerCall !== undefined && !(Number.isFinite(a.costPerCall) && a.costPerCall >= 0)) out.push(`${who}: цена вызова — число ≥ 0`);
    const q = a.reworkShare ?? 0;
    const p = a.escalateShare ?? 0;
    if (!(Number.isFinite(q) && q >= 0 && q < 1)) out.push(`${who}: доля переделки — от 0 до 1 (не включая 1)`);
    if (!(Number.isFinite(p) && p >= 0 && p < 1)) out.push(`${who}: доля эскалации — от 0 до 1 (не включая 1)`);
    if (q + p >= 1) out.push(`${who}: переделка + эскалация ≥ 100% — дальше по маршруту не уходит ничего`);
    if (p > 0 && a.escalateTo === undefined) out.push(`${who}: эскалация без шага людей (escalateTo) — эскалировать некуда`);
    if (a.escalateTo !== undefined) {
      if (!net.stations.some((s) => s.id === a.escalateTo)) out.push(`${who}: шаг эскалации «${a.escalateTo}» не найден`);
      else if (r.skills[a.escalateTo] !== undefined) out.push(`${who}: эскалация на шаг «${a.escalateTo}», где работает сам агент — нужен шаг, где агента нет`);
    }
  }
  return out;
}

/** Call cost of pool agents over the window: Σ costPerCall × passes taken (the executor's `served`). No price — undefined. */
export function poolAgentCost(net: SandboxNet, served: ReadonlyArray<{ id: string; served: number }> | undefined): number | undefined {
  let acc: number | undefined;
  for (const r of net.resources ?? []) {
    const price = isPoolAgent(r) ? r.agent?.costPerCall : undefined;
    if (price === undefined) continue;
    acc = (acc ?? 0) + price * (served?.find((x) => x.id === r.id)?.served ?? 0);
  }
  return acc;
}

export const hasAgents = (net: SandboxNet): boolean => net.stations.some((s) => s.agent !== undefined);

/** The agent takes the subtask (in assist mode). */
export const agentTakes = (t: SandboxSubtask): boolean => t.executor === 'agent' || t.executor === 'either';

/**
 * Step time multiplier in assist mode: m = b + (1 − b)·(1 − Σ share·fit·(1 − 1/speed)).
 * With no agent subtasks and no bypass it is exactly 1 (x·1 === x: bit-for-bit).
 */
export function assistFactor(st: SandboxStation): number {
  const speed = st.agent?.speed ?? 1;
  let saved = 0;
  for (const t of st.subtasks ?? []) if (agentTakes(t)) saved += t.timeShare * (t.fit ?? 1) * (1 - 1 / speed);
  const m = 1 - saved;
  const b = st.agentFit?.bypassShare ?? 0;
  return b === 0 ? m : b + (1 - b) * m;
}

const scale = (r: Record<string, number> | undefined, k: number): Record<string, number> | undefined =>
  (r === undefined ? undefined : Object.fromEntries(Object.entries(r).map(([c, v]) => [c, v * k])));

/** A copy of the edge with the same conditions (classes, windows, shares by tag), shares × k; target — `to`; label and key stay only on the original. */
function splitEdge(e: SandboxEdge, k: number, to: string, same: boolean): SandboxEdge {
  const pc = scale(e.probByClass, k);
  const pt = scale(e.probByTag, k);
  return {
    to,
    prob: e.prob * k,
    ...(e.classes !== undefined ? { classes: [...e.classes] } : {}),
    ...(pc !== undefined ? { probByClass: pc } : {}),
    ...(e.when !== undefined ? { when: structuredClone(e.when) } : {}),
    ...(same && e.tag !== undefined ? { tag: e.tag } : {}),
    ...(pt !== undefined ? { probByTag: pt } : {}),
    ...(same && e.key !== undefined ? { key: e.key } : {}),
  };
}

/**
 * Expansion: a network without agents is returned as the same object. Otherwise agent steps become ordinary
 * ones: the time is recomputed and the exits get rework and escalation shares. The `agent` field is removed
 * (expanding again yields the same network); an agent slot without a rate gets rate 0. Checks live in
 * `validateSandbox` (`agentProblems`); this function only builds.
 */
export function expandAgents(net: SandboxNet): SandboxNet {
  if (!hasAgents(net)) return net;
  const stations = net.stations.map((st) => {
    const a = st.agent;
    if (a === undefined) return st;
    const { agent: _a, ...rest } = st;
    const mode = a.mode ?? 'replace';
    const serviceMean = mode === 'replace'
      ? (a.speed === undefined ? st.serviceMean : st.serviceMean / a.speed)
      : st.serviceMean * assistFactor(st);
    const q = a.reworkShare ?? 0;
    const p = a.escalateShare ?? 0;
    let out = st.out;
    if (q > 0 || p > 0) {
      const keep = 1 - q - p;
      // exits without conditions — one rework edge and one escalation edge; with conditions (classes, windows, tags) —
      // a copy per edge: this preserves the sum of shares for every request class and every tag
      const plain = st.out.every((e) => e.classes === undefined && e.probByClass === undefined && e.when === undefined && e.probByTag === undefined);
      out = st.out.map((e) => splitEdge(e, keep, e.to, true));
      if (plain) {
        if (q > 0) out.push({ to: st.id, prob: q });
        if (p > 0) out.push({ to: a.escalateTo!, prob: p });
      } else {
        for (const e of st.out) {
          if (q > 0) out.push(splitEdge(e, q, st.id, false));
          if (p > 0) out.push(splitEdge(e, p, a.escalateTo!, false));
        }
      }
    }
    return {
      ...rest,
      serviceMean,
      out,
      // payroll (payroll.ts): an agent slot is not a person; without a rate it is 0, not the tutorial server price
      ...(mode === 'replace' && st.rate === undefined ? { rate: 0 } : {}),
    };
  });
  return { ...net, stations };
}

/** Agent checks on a step — in words, before the run (the text starts with "агент" — the linter maps it to L024). */
export function agentProblems(net: SandboxNet, st: SandboxStation): string[] {
  const out: string[] = [];
  const a = st.agent;
  if (a !== undefined) {
    const mode = a.mode ?? 'replace';
    if (mode !== 'replace' && mode !== 'assist') out.push(`агент: режим — replace или assist, а не «${String(mode)}»`);
    if (a.speed !== undefined && !(Number.isFinite(a.speed) && a.speed > 0)) out.push('агент: скорость — число > 0');
    if (a.costPerCall !== undefined && !(Number.isFinite(a.costPerCall) && a.costPerCall >= 0)) out.push('агент: цена вызова — число ≥ 0');
    const q = a.reworkShare ?? 0;
    const p = a.escalateShare ?? 0;
    if (!(Number.isFinite(q) && q >= 0 && q < 1)) out.push('агент: доля переделки — от 0 до 1 (не включая 1)');
    if (!(Number.isFinite(p) && p >= 0 && p < 1)) out.push('агент: доля эскалации — от 0 до 1 (не включая 1)');
    if (q + p >= 1) out.push('агент: переделка + эскалация ≥ 100% — дальше по маршруту не уходит ничего');
    if (p > 0 && a.escalateTo === undefined) out.push('агент: эскалация без шага людей (escalateTo) — эскалировать некуда');
    if (a.escalateTo !== undefined) {
      if (a.escalateTo === st.id) out.push('агент: эскалация на тот же шаг — нужен шаг людей');
      else if (!net.stations.some((s) => s.id === a.escalateTo)) out.push(`агент: шаг эскалации «${a.escalateTo}» не найден`);
    }
    if ((q > 0 || p > 0) && st.out.some((e) => e.retry !== undefined)) out.push('агент: переделка/эскалация у шага с повторами на ребре не поддержана — повтор принадлежит ребру');
    if (st.approval !== undefined || st.meeting !== undefined) out.push('агент вместе с согласованием или планёркой на одном шаге не поддержан — вынесите согласование на следующий шаг');
    if (mode === 'replace' && st.staffedBy === 'pool') out.push('агент на шаге из пула людей не поддержан — поставьте агента исполнителем пула (resources[]: executorType "agent", скорость — skills)');
    if (mode === 'assist' && !(st.subtasks ?? []).some(agentTakes)) out.push('агент: режим assist без подзадач для агента (executor agent / either) — время шага не изменится');
    if ((net.source.route ?? net.stations[0]?.id) === st.id && (net.source.classes ?? []).some((c) => c.serviceMean !== undefined)) {
      out.push('агент на входном шаге при своём времени у классов заявок не поддержан — скорость агента к ним не применится');
    }
  }
  const subs = st.subtasks;
  if (subs !== undefined) {
    const seen = new Set<string>();
    for (const t of subs) {
      if (seen.has(t.id)) out.push(`подзадача «${t.id}» повторяется`);
      seen.add(t.id);
      if (!(Number.isFinite(t.timeShare) && t.timeShare >= 0 && t.timeShare <= 1)) out.push(`подзадача «${t.id}»: доля времени — от 0 до 1`);
      if (t.fit !== undefined && !(Number.isFinite(t.fit) && t.fit >= 0 && t.fit <= 1)) out.push(`подзадача «${t.id}»: пригодность агента — от 0 до 1`);
    }
    const sum = subs.reduce((acc, t) => acc + (Number.isFinite(t.timeShare) ? t.timeShare : 0), 0);
    if (subs.length > 0 && Math.abs(sum - 1) > 1e-6) out.push(`подзадачи: Σ timeShare = ${sum.toFixed(4)} ≠ 1`);
  }
  const b = st.agentFit?.bypassShare;
  if (b !== undefined && !(Number.isFinite(b) && b >= 0 && b <= 1)) out.push('пригодность для агента: доля обхода — от 0 до 1');
  return out;
}
