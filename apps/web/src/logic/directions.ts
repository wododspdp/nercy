/**
 * Directions "people only / agents only / mixed" from ONE model with a mixed pool.
 *
 * The model as is — "mixed". From it — two variants (pure assembly, no numbers and no LLM):
 *   • "people only" — no pool agents (their dispatch rules and assignment shares are removed);
 *   • "agents only" — on steps where an agent works there are no people (their skill there is removed); on the other
 *     steps (where escalation goes, where there is no agent) people stay. A person with no skills leaves the pool.
 * The comparison uses the same `ops compare` (the base is "people only"). If a variant cannot be computed (a step is
 * left without a performer, an approver disappeared) — a refusal in words, not a silently empty step.
 */
import { validateSandbox, type SandboxNet, type SandboxResource, type SandboxStation } from './sandbox.js';
import { isPoolAgent } from './agent.js';

export type DirectionId = 'people' | 'agents' | 'mixed';
export const DIRECTION_LABEL: Record<DirectionId, string> = { people: 'только люди', agents: 'только агенты', mixed: 'смешанно' };

/** Steps where at least one pool agent works. */
export const agentStations = (net: SandboxNet): Set<string> => new Set(
  (net.resources ?? []).filter(isPoolAgent).flatMap((r) => Object.keys(r.skills)),
);

/** A pool without the extra people: step dispatch rules are reduced to those who remain; a step without a performer — refusal. */
function withPool(net: SandboxNet, resources: SandboxResource[], why: string): SandboxNet | string {
  const ids = new Set(resources.map((r) => r.id));
  const stations: SandboxStation[] = [];
  for (const st of net.stations) {
    if (st.staffedBy !== 'pool') { stations.push(st); continue; }
    if (!resources.some((r) => r.skills[st.id] !== undefined)) return `${why}: на шаге «${st.id}» не остаётся ни одного исполнителя`;
    const d = st.dispatch;
    if (d === undefined || d.mode === 'any' || d.mode === 'idle') { stations.push(st); continue; } // idle — no lists of people
    // in the order and shares — only those who remain WITH A SKILL at this step (a person may have stayed on another step)
    const here = new Set(resources.filter((r) => r.skills[st.id] !== undefined).map((r) => r.id));
    const { dispatch: _d, ...rest } = st;
    if (d.mode === 'priority') {
      const order = d.order.filter((id) => here.has(id));
      stations.push(order.length > 0 ? { ...rest, dispatch: { mode: 'priority', order } } : rest);
    } else if (d.mode === 'weighted') {
      // weights and order — only of those remaining with the skill; no positive weight among them — no draw.
      // When there is no draw but an order remains (all the remaining are in order, or the rest have weight 0),
      // the order A→B is kept as "priority" (the same "these first in order, the rest by their old rank"), not removed
      const order = (d.order ?? []).filter((id) => here.has(id));
      const weights = Object.fromEntries(Object.entries(d.weights).filter(([id]) => here.has(id)));
      const restIds = [...here].filter((id) => !order.includes(id));
      const live = restIds.some((id) => (weights[id] ?? 1) > 0);
      stations.push(live ? { ...rest, dispatch: { mode: 'weighted', weights, ...(order.length > 0 ? { order } : {}) } }
        : order.length > 0 ? { ...rest, dispatch: { mode: 'priority', order } } : rest);
    } else {
      const shares = Object.fromEntries(Object.entries(d.shares).filter(([id, v]) => here.has(id) && v > 0));
      stations.push(Object.keys(shares).length > 0 ? { ...rest, dispatch: { mode: 'owner', shares } } : rest);
    }
  }
  for (const st of net.stations) {
    const by = st.approval?.by;
    if (by !== undefined && (net.resources ?? []).some((r) => r.id === by) && !ids.has(by)) return `${why}: согласующий «${by}» шага «${st.id}» уходит из пула`;
  }
  return { ...net, stations, resources };
}

/**
 * Without an agent there are no escalations — a step the flow reached ONLY by escalation (L2) is unreachable: it is
 * absent from "people only" too (people's skills on it are removed, a person with no skills leaves). Otherwise
 * network validation would reject the variant.
 */
function dropUnreachable(net: SandboxNet): SandboxNet {
  let cur = net;
  for (;;) {
    const dead = new Set(validateSandbox(cur).filter((i) => i.severity === 'error' && i.text === 'станция недостижима от источника' && i.where !== undefined).map((i) => i.where!));
    if (dead.size === 0) return cur;
    const resources = (cur.resources ?? [])
      .map((r) => ({ ...r, skills: Object.fromEntries(Object.entries(r.skills).filter(([s]) => !dead.has(s))) }))
      .filter((r) => Object.keys(r.skills).length > 0);
    cur = { ...cur, stations: cur.stations.filter((s) => !dead.has(s.id)), resources };
  }
}

/** Three directions; a model without a pool agent or without people next to it — a refusal in words. */
export function directionVariants(net: SandboxNet): Record<DirectionId, SandboxNet> | string {
  const pool = net.resources ?? [];
  const agents = pool.filter(isPoolAgent);
  if (agents.length === 0) return 'в пуле нет исполнителя-агента (resources[].executorType: "agent") — сравнивать направления не с чем';
  const onAgent = agentStations(net);
  const people = pool.filter((r) => !isPoolAgent(r));
  if (!people.some((r) => Object.keys(r.skills).some((s) => onAgent.has(s)))) {
    return 'рядом с агентом нет людей (ни у кого нет навыка на шагах агента) — «только люди» посчитать нельзя: добавьте людей с навыком на этих шагах';
  }
  const onlyPeople0 = withPool(net, people, '«только люди»');
  if (typeof onlyPeople0 === 'string') return onlyPeople0;
  const onlyPeople = dropUnreachable(onlyPeople0);
  const kept: SandboxResource[] = [];
  for (const r of pool) {
    if (isPoolAgent(r)) { kept.push(r); continue; }
    const skills = Object.fromEntries(Object.entries(r.skills).filter(([s]) => !onAgent.has(s)));
    if (Object.keys(skills).length > 0) kept.push({ ...r, skills });
  }
  const onlyAgents = withPool(net, kept, '«только агенты»');
  if (typeof onlyAgents === 'string') return onlyAgents;
  return { people: onlyPeople, agents: onlyAgents, mixed: net };
}

/**
 * Direction verdict from the comparison rows (the base is "people only"): the best of the distinguishably better
 * ones; none is better — "agent not needed here", which is a full-fledged result.
 */
export function directionVerdict(rows: ReadonlyArray<{ direction: DirectionId; verdict: string; mean: number; statVerdict?: string }>, metric: string, lowerIsBetter: boolean): string {
  const better = rows.filter((r) => r.direction !== 'people' && r.verdict === 'better');
  // distinguishably better but below the materiality threshold — say so instead of "none is better"
  // (nobody is "better" past the threshold here, so a statistical "better" = "not material"; for the base — "indistinguishable")
  const minor = rows.filter((r) => r.statVerdict === 'better');
  if (better.length === 0 && minor.length > 0) {
    return `агент здесь не нужен: ${minor.map((r) => `«${DIRECTION_LABEL[r.direction]}»`).join(' и ')} лучше «только люди» по ${metric}, но не существенно (сдвиг меньше порога --min-effect)`;
  }
  if (better.length === 0) {
    return `агент здесь не нужен: ни «только агенты», ни «смешанно» не лучше «только люди» по ${metric} (различимо при этой точности)`;
  }
  const best = [...better].sort((a, b) => (lowerIsBetter ? a.mean - b.mean : b.mean - a.mean))[0]!;
  return `лучше всего «${DIRECTION_LABEL[best.direction]}» по ${metric}${better.length > 1 ? `; лучше «только люди» также «${DIRECTION_LABEL[better.find((r) => r !== best)!.direction]}»` : ''}`;
}
