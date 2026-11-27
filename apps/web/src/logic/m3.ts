import { sample, mulberry32, hashSeed, replicate, acrossReps, type Dist, type NetworkCfg } from '@ops/core';
import { fitObservables, fitScore, type FitResult, type FitOpts } from '@ops/solver';
import { mean, estimateCv } from '@ops/analytic';

export type { FitResult } from '@ops/solver';

/**
 * M3 thin slice. The player sees a messy legend + a RAW log of observations (the true
 * model is known to the engine) and BUILDS a model from primitives. A two-layer check:
 *  - Fit: the player's model reproduces the observed aggregates of the true model (fitScore);
 *  - Design: the player's decision holds in a hidden run on the TRUE model.
 * Parsimony: extra nodes relative to the reference are penalized. The truth is set by the engine, not by the LLM.
 */

export interface M3Station { id: string; serviceMean: number; serviceCv: number; servers: number; }
export interface M3Edge { from: string; to: string; prob: number; }
export interface M3Model { stations: M3Station[]; edges: M3Edge[]; sourceRoute: string; }

/** Builds a NetworkCfg from the player's model (λ and the arrival CV come from the task). */
export function buildNetFromModel(model: M3Model, lambda: number, demandCv: number): NetworkCfg {
  const arr: Dist = demandCv === 1
    ? { kind: 'exponential', mean: 1 / lambda }
    : { kind: 'lognormal', mean: 1 / lambda, cv: demandCv };
  const nodes: NetworkCfg['nodes'] = [{ id: 'SRC', kind: 'source', interarrival: arr, route: model.sourceRoute }];
  for (const st of model.stations) {
    const svc: Dist = st.serviceCv === 1
      ? { kind: 'exponential', mean: st.serviceMean }
      : { kind: 'lognormal', mean: st.serviceMean, cv: st.serviceCv };
    const out = model.edges.filter((e) => e.from === st.id).map((e) => ({ to: e.to, prob: e.prob }));
    nodes.push({ id: st.id, kind: 'station', servers: Math.max(1, Math.round(st.servers)), service: svc, out });
  }
  nodes.push({ id: 'SINK', kind: 'sink' });
  return { nodes };
}

export interface M3StationLog {
  id: string;
  serviceSamples: number[];
  /** observed routing outcomes: how many of total went to each node */
  routing: Array<{ to: string; count: number }>;
  total: number;
}
export interface M3Log {
  interarrivals: number[];
  stations: M3StationLog[];
}

function draw(d: Dist, n: number, rng: () => number): number[] {
  const xs: number[] = [];
  for (let i = 0; i < n; i++) xs.push(sample(d, rng));
  return xs;
}

/**
 * Generates a RAW log from the true model: interarrival times + per station, service samples
 * and observed routing counters (from the true out-prob). The engine keeps the structure;
 * only observations go out (the player infers parameters/loops from them).
 */
export function generateM3Log(trueNet: NetworkCfg, lambda: number, demandCv: number, seed: number, n = 60): M3Log {
  const arr: Dist = demandCv === 1 ? { kind: 'exponential', mean: 1 / lambda } : { kind: 'lognormal', mean: 1 / lambda, cv: demandCv };
  const interarrivals = draw(arr, n, mulberry32(hashSeed(seed, 'arr')));
  const stations: M3StationLog[] = [];
  for (const node of trueNet.nodes) {
    if (node.kind !== 'station') continue;
    const st = node;
    const serviceSamples = draw(st.service, n, mulberry32(hashSeed(seed, 'svc', st.id)));
    // observed routing: n draws by out-prob
    const rng = mulberry32(hashSeed(seed, 'route', st.id));
    const counts = new Map<string, number>();
    const routeN = 120;
    for (let i = 0; i < routeN; i++) {
      let u = rng();
      let chosen = st.out[st.out.length - 1]!.to;
      for (const e of st.out) { if (u < e.prob) { chosen = e.to; break; } u -= e.prob; }
      counts.set(chosen, (counts.get(chosen) ?? 0) + 1);
    }
    stations.push({
      id: st.id, serviceSamples,
      routing: [...counts.entries()].map(([to, count]) => ({ to, count })),
      total: routeN,
    });
  }
  return { interarrivals, stations };
}

/** Estimates from the log (a hint for the player): λ̂ and, per station, serviceMean̂/ĈV/routing shares. */
export function logHints(log: M3Log): { lambdaHat: number; stations: Array<{ id: string; meanHat: number; cvHat: number; routing: Array<{ to: string; frac: number }> }> } {
  return {
    lambdaHat: 1 / mean(log.interarrivals),
    stations: log.stations.map((s) => ({
      id: s.id,
      meanHat: mean(s.serviceSamples),
      cvHat: estimateCv(s.serviceSamples),
      routing: s.routing.map((r) => ({ to: r.to, frac: r.count / s.total })),
    })),
  };
}

/**
 * SCENE OF THE M3 STAGE.
 *
 * A scene is DIFFERENT DATA, not a different seed: stations have their own mean service time,
 * so every scene has ITS OWN correct answer (where to add a server). Changing
 * only the run seed does not change the data on the screen and does not block brute force.
 */
export interface M3Scene {
  /** mean service time by station id for this scene (overrides the true network). */
  service: Record<string, number>;
  /** the MEASURED minimum of total servers with which the scene holds the SLO. */
  maxServers: number;
}

export interface M3Task {
  id: string;
  title: string;
  narrative: string; // a messy legend with ≥1 red herring
  lambda: number;
  demandCv: number;
  slo: number; // p95 lead time
  trueNet: NetworkCfg; // the engine holds the truth
  redHerring: string; // marked for the debrief
  /**
   * SERVER BUDGET — without it the stage could be passed WITHOUT ANY CALCULATION.
   * Servers cost nothing, so "give everyone nine" passed the SLO on the
   * first click: the hidden grader was not a brute-force oracle but a "pass" button.
   * Budget = the measured minimum: the SLO must be held with EXACTLY the needed number of servers.
   * Not set — only the SLO is checked (ordinary M3 tasks outside the capstone).
   */
  maxServers?: number;
  /** scenes of the stage: every attempt takes its own (see m3SceneTask). */
  scenes?: readonly M3Scene[];
}

/** Default seed of the hidden run (the capstone thresholds were measured on it). */
export const M3_DESIGN_SEED = 8_675_309;

/**
 * The task of scene n (cyclically). Overrides the mean service time of stations and the budget.
 * Scene 0 is the original task: the case calibration stays as measured.
 * No scene list → the task is returned as is (ordinary M3 tasks).
 */
export function m3SceneTask(task: M3Task, scene: number): M3Task {
  const scenes = task.scenes;
  if (!scenes || scenes.length === 0) return task;
  const n = scenes.length;
  const sc = scenes[((scene % n) + n) % n]!;
  const nodes = task.trueNet.nodes.map((node) => {
    if (node.kind !== 'station') return node;
    const mean = sc.service[node.id];
    if (mean === undefined) return node;
    return { ...node, service: { kind: 'exponential' as const, mean } };
  });
  return { ...task, trueNet: { nodes }, maxServers: sc.maxServers };
}

/** C(n, k) in integers: n and k are single-digit here (the scene budget and the number of stations). */
function choose(n: number, k: number): number {
  if (k < 0 || n < k) return 0;
  let r = 1;
  for (let i = 1; i <= k; i++) r = (r * (n - k + i)) / i;
  return Math.round(r);
}

/**
 * HOW MANY LAYOUTS FIT INTO THE SCENE BUDGET — a number the player must
 * see on the screen.
 *
 * Claiming "the stage cannot be passed by brute force" would be stronger than the truth: the
 * "holds / does not hold" feedback is still an ORACLE, and trial and error IS possible — it just
 * costs a scene. The honest way is to name the price: every station has ≥1 server, the total is
 * ≤ budget, so there are exactly C(budget, k) integer vectors, where k is the number of
 * stations. For the capstone C(4, 2) = 6 (recounted by enumeration in capstone.test.ts).
 * No budget → Infinity (ordinary M3 tasks outside the capstone).
 */
export function m3BudgetLayouts(task: M3Task): number {
  const k = trueStationIds(task).length;
  const budget = task.maxServers;
  if (budget === undefined || !Number.isFinite(budget) || k === 0) return Infinity;
  return choose(Math.floor(budget), k);
}

/** How many servers actually stand on the network after the player's decision (the truth is the network's stations). */
export function m3TotalServers(solution: Record<string, number>, task: M3Task): number {
  let total = 0;
  for (const node of task.trueNet.nodes) {
    if (node.kind !== 'station') continue;
    const s = solution[node.id];
    total += s === undefined ? node.servers : Math.max(1, Math.round(s));
  }
  return total;
}

const FIT_OPTS: FitOpts = { seed: 1001, R: 20, warmup: 3_000, horizon: 50_000 };

/** Fit check of the player's model against the true one (the engine). */
export function scoreM3Fit(model: M3Model, task: M3Task): FitResult {
  const truthObs = fitObservables(task.trueNet, { ...FIT_OPTS, seed: 777 });
  const net = buildNetFromModel(model, task.lambda, task.demandCv);
  return fitScore(net, truthObs, FIT_OPTS);
}

/**
 * M3 debrief: NAME the structural discrepancy with the reference (merged nodes /
 * a lost loop / an extra node), not just show metrics.
 */
export function structuralHint(fit: FitResult, model: M3Model, task: M3Task): string {
  if (fit.fit) return 'структура согласуется с наблюдениями ✅';
  const truthN = trueStationIds(task).length;
  const modelN = model.stations.length;
  const hints: string[] = [];
  if (modelN < truthN) hints.push(`станций меньше эталона (${modelN}<${truthN}) — слитые/потерянные узлы`);
  if (modelN > truthN) hints.push(`станций больше эталона (${modelN}>${truthN}) — лишний узел (red herring? парсимония)`);
  const ct = fit.verdicts.find((v) => v.metric === 'ctP95');
  // the CT direction is meaningful ONLY when the number of stations matches (otherwise the primary
  // diagnosis is a node mismatch, and the CT line would be confusing).
  if (ct && !ct.ok && modelN === truthN) {
    hints.push(ct.candidate < ct.truth
      ? 'CT ниже эталона — вероятно потеряна rework-петля/этап (недооценка нагрузки)'
      : 'CT выше эталона — лишняя петля/этап или завышен сервис');
  }
  const rho = fit.verdicts.find((v) => v.metric === 'stationRhos');
  if (rho && !rho.ok && modelN === truthN) hints.push('вектор загрузок станций не сходится — неверный сервис/серверы/маршруты');
  return hints.length ? hints.join('; ') : 'метрики расходятся — сверь сервис и маршруты по логу';
}

export interface M3DesignResult {
  p95: number; slo: number; pass: boolean; applied: number;
  /** total servers in the decision */ total: number;
  /** server budget of the scene (Infinity — no budget) */ budget: number;
  /** the decision fits the budget */ withinBudget: boolean;
}

/** station ids of the true model (observable through the log — the player keys the decision by them). */
export function trueStationIds(task: M3Task): string[] {
  return task.trueNet.nodes.filter((n) => n.kind === 'station').map((n) => n.id);
}

/**
 * Design layer: the player's DECISION (servers by OBSERVABLE station ids, from the log) is applied
 * to the TRUE model of the engine and run hidden. Holds the SLO ⇔ pass. The decision is decoupled from
 * the fit model (different goals: fit = observed servers, design = the decision) — this removes
 * the fit↔design id mismatch and a "stale fit". `applied` = how many stations were
 * actually reconfigured (0 → the decision ids did not match the observable ones, the decision was NOT applied).
 */
export function scoreM3Design(solution: Record<string, number>, task: M3Task, seed: number = M3_DESIGN_SEED): M3DesignResult {
  let applied = 0;
  const tuned: NetworkCfg = {
    nodes: task.trueNet.nodes.map((node) => {
      if (node.kind !== 'station') return node;
      const s = solution[node.id];
      if (s === undefined) return node;
      applied++;
      return { ...node, servers: Math.max(1, Math.round(s)) };
    }),
  };
  const budget = task.maxServers ?? Infinity;
  const total = m3TotalServers(solution, task);
  const withinBudget = total <= budget;
  const rs = replicate(tuned, { seed, R: 40, warmup: 3_000, horizon: 50_000 });
  const p95 = acrossReps(rs, (r) => r.leadP95).mean;
  return { p95, slo: task.slo, pass: p95 <= task.slo && withinBudget, applied, total, budget, withinBudget };
}
