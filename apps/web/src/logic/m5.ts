import { mmc } from '@ops/analytic';
import { replicate, acrossReps, singleStationNet } from '@ops/core';

/**
 * M5 multi-stage. An episode of N stages; the decision of a stage CHANGES the state of the next one.
 * Mechanics: hiring with lag k (capacity arrives k stages later and is a fixed
 * cost from then on), firing (instant), an irreversible technology choice (cheap, but with a low
 * ceiling). The truth/dynamics are held by the engine. The stage p95 is an analytic proxy (M/M/c:
 * p95 ≈ 3·W); the final result is verified by DES. The proxy is an approximation.
 */

export interface M5Stage { lambda: number; slo: number; }
export interface M5Tech { costPerStage: number; maxCapacity: number; }
export interface M5Task {
  id: string; title: string; narrative: string;
  stages: M5Stage[];
  serviceMean: number;
  hireLag: number;
  hireCost: number;
  initialCapacity: number;
  maxHirePerStage: number;
  flex: M5Tech;
  cheap?: M5Tech; // if set — an irreversible technology choice at stage 0 (the trap)
  /**
   * COST SLACK — without it the stage could be passed WITHOUT ANY CALCULATION.
   * PASS required only the SLO, and capacity cost nothing at submission: "hire the
   * maximum every stage" passed on the first click without computing anything (measured:
   * xborder — 221 versus 96 for the solver, and both "passed"). Here budget = the cost of the
   * solver's plan × (1+costSlack). Not set — no budget (ordinary M5 tasks).
   */
  costSlack?: number;
  /**
   * STAGE SCENES: a demand profile by stage. Every attempt takes its own — so
   * the DATA on the screen changes (the λ of the stages), not just the run seed, and a memorized
   * plan does not pass on the next scene.
   */
  scenes?: readonly (readonly number[])[];
}

/** Seed base of the M5 stage scenes (mixed with sceneSeed — see capstone.ts). */
export const M5_SCENE_SEED = 424_242;

/**
 * The task of scene n (cyclically): replaces the λ of the stages. Scene 0 is the original task,
 * so that the case calibration (the technology trap, the peak) stays as measured.
 */
export function m5SceneTask(task: M5Task, scene: number): M5Task {
  const scenes = task.scenes;
  if (!scenes || scenes.length === 0) return task;
  const n = scenes.length;
  const ls = scenes[((scene % n) + n) % n]!;
  return { ...task, stages: task.stages.map((s, i) => ({ ...s, lambda: ls[i] ?? s.lambda })) };
}

export interface M5Decision { hire: number; fire: number; tech?: 'flex' | 'cheap'; }

export interface M5StageResult {
  stage: number; lambda: number; capacity: number;
  p95: number; slo: number; pass: boolean; stageCost: number;
}
export interface M5Trajectory {
  stages: M5StageResult[];
  totalCost: number;
  sloViolations: number;
  feasible: boolean; // 0 SLO violations
  tech: 'flex' | 'cheap';
}

/** p95 lead time of a stage (the M/M/c proxy: p95 ≈ 3·W). ρ≥1 → Infinity (unstable). */
export function stageP95(lambda: number, mu: number, c: number): number {
  if (c < 1 || lambda >= c * mu) return Infinity;
  if (lambda <= 0) return 0;
  return mmc(lambda, mu, c).W * 3;
}

/** Runs a trajectory of decisions through the stages, carrying the state over. */
export function runTrajectory(task: M5Task, decisions: M5Decision[]): M5Trajectory {
  const mu = 1 / task.serviceMean;
  const tech: M5Tech = decisions[0]?.tech === 'cheap' && task.cheap ? task.cheap : task.flex;
  const isCheap = decisions[0]?.tech === 'cheap' && !!task.cheap;
  let capacity = task.initialCapacity;
  const pending: Array<{ arrivesAt: number; amount: number }> = [];
  let totalCost = 0;
  let violations = 0;
  const results: M5StageResult[] = [];

  for (let t = 0; t < task.stages.length; t++) {
    // hires arrive with a lag
    for (const p of pending) if (p.arrivesAt === t) capacity += p.amount;
    const d = decisions[t] ?? { hire: 0, fire: 0 };
    // firing is instant (not below 1)
    const fire = Math.max(0, Math.min(Math.round(d.fire), capacity - 1));
    capacity -= fire;
    // hiring: limited by maxHirePerStage and the technology ceiling (by the moment of arrival)
    const hire = Math.max(0, Math.min(Math.round(d.hire), task.maxHirePerStage));
    let hireCostNow = 0;
    if (hire > 0) {
      const arrivesAt = t + task.hireLag;
      if (arrivesAt <= t) capacity += hire; // lag=0 → immediately (otherwise the hire was lost)
      else pending.push({ arrivesAt, amount: hire });
      hireCostNow = hire * task.hireCost;
    }
    // the technology ceiling (irreversibly limits the effective capacity)
    const effCap = Math.min(capacity, tech.maxCapacity);
    const st = task.stages[t]!;
    const p95 = stageP95(st.lambda, mu, effCap);
    const pass = p95 <= st.slo;
    if (!pass) violations++;
    const stageCost = effCap * tech.costPerStage + hireCostNow;
    totalCost += stageCost;
    results.push({ stage: t, lambda: st.lambda, capacity: effCap, p95, slo: st.slo, pass, stageCost });
  }
  return { stages: results, totalCost, sloViolations: violations, feasible: violations === 0, tech: isCheap ? 'cheap' : 'flex' };
}

/** Minimum servers for a stage to hold the SLO (by the proxy). Infinity if unreachable within the ceiling. */
function neededCapacity(lambda: number, mu: number, slo: number, maxCap: number): number {
  for (let c = 1; c <= maxCap; c++) if (stageP95(lambda, mu, c) <= slo) return c;
  return Infinity;
}

/**
 * Reference trajectory (rolling horizon, deterministic demand is known): for each
 * technology compute the needed capacity by stage and plan hiring k stages ahead,
 * minimizing the fixed cost (no excess is kept). Choose the cheaper FEASIBLE
 * technology. An approximation (not the full optimum) — greedy just-in-time hiring.
 */
export function solveM5(task: M5Task): { decisions: M5Decision[]; trajectory: M5Trajectory } {
  const mu = 1 / task.serviceMean;
  const techs: Array<['flex' | 'cheap', M5Tech]> = [['flex', task.flex]];
  if (task.cheap) techs.push(['cheap', task.cheap]);

  let best: { decisions: M5Decision[]; trajectory: M5Trajectory } | null = null;
  for (const [techName, tech] of techs) {
    // needed capacity by stage
    const need = task.stages.map((s) => neededCapacity(s.lambda, mu, s.slo, tech.maxCapacity));
    if (need.some((n) => !Number.isFinite(n))) continue; // the technology cannot carry some stage
    // plan hiring: to have need[t] by stage t, hire at t-k. Catch up greedily.
    const N = task.stages.length;
    const decisions: M5Decision[] = Array.from({ length: N }, () => ({ hire: 0, fire: 0 }));
    if (task.cheap) decisions[0]!.tech = techName;
    // simulate "how much capacity there will be" with the lag, top up by hiring
    const arrive: number[] = new Array(N + task.hireLag + 1).fill(0);
    let cap = task.initialCapacity;
    for (let t = 0; t < N; t++) {
      cap += arrive[t]!;
      const target = need[t]!;
      // if there is not enough NOW — too late (the lag), but future gaps are reduced; if there is a surplus — fire
      if (cap > target) { decisions[t]!.fire = cap - target; cap = target; }
      // hiring for the future: look at stage t+k and top up
      const future = t + task.hireLag;
      if (future < N) {
        const futureNeed = need[future]!;
        // how much will have arrived by future without new hiring
        let capAtFuture = cap;
        for (let s = t + 1; s <= future; s++) capAtFuture += arrive[s]!;
        const gap = futureNeed - capAtFuture;
        if (gap > 0) {
          const h = Math.min(gap, task.maxHirePerStage);
          decisions[t]!.hire = h;
          arrive[future] = (arrive[future] ?? 0) + h;
        }
      }
    }
    const traj = runTrajectory(task, decisions);
    if (!traj.feasible) continue;
    if (!best || traj.totalCost < best.trajectory.totalCost) best = { decisions, trajectory: traj };
  }
  // if none is feasible — return the flex attempt (for the diff)
  if (!best) {
    const decisions: M5Decision[] = task.stages.map(() => ({ hire: 0, fire: 0 }));
    best = { decisions, trajectory: runTrajectory(task, decisions) };
  }
  return best;
}

export interface M5DesStage { stage: number; p95: number; pass: boolean; }

/** DES verification: the real p95 by stage for the final capacity of the trajectory.
 *  `seed` shifts the replications: every scene has its own run, not the same one. */
export function verifyTrajectoryDES(task: M5Task, traj: M5Trajectory, seed = 0): M5DesStage[] {
  const out: Array<{ stage: number; p95: number; pass: boolean }> = [];
  for (const s of traj.stages) {
    if (s.lambda <= 0 || s.capacity < 1 || s.lambda >= s.capacity / task.serviceMean) {
      out.push({ stage: s.stage, p95: Infinity, pass: false });
      continue;
    }
    const net = singleStationNet(
      { kind: 'exponential', mean: 1 / s.lambda },
      { kind: 'exponential', mean: task.serviceMean },
      s.capacity,
    );
    // REPLICATIONS (a single seed gave ±10-15% noise in p95) → more stable
    const rs = replicate(net, { seed: 4242 + s.stage + seed, R: 5, warmup: 2_000, horizon: 40_000 });
    const p95 = acrossReps(rs, (r) => r.leadP95).mean;
    out.push({ stage: s.stage, p95, pass: p95 <= s.slo });
  }
  return out;
}

// ── submitting an M5 stage (the "Check (DES)" button used to compute ONLY the proxy) ─
export interface M5Submission {
  /** analytic proxy (M/M/c, p95≈3·W) — a fast pre-filter */
  proxy: M5Trajectory;
  /** DES confirmation (a real run, R=5); null — the proxy is infeasible, DES is not run */
  des: M5DesStage[] | null;
  /** final PASS of the stage: the proxy is feasible AND within budget AND DES confirmed ALL stages */
  pass: boolean;
  /** cost ceiling of the scene (Infinity — costSlack is not set) */
  budget: number;
  /** the plan fits the budget */
  withinBudget: boolean;
}

/**
 * Cost ceiling of a scene: the solver's plan + slack. The solver is greedy just-in-time hiring, that
 * is, an UPPER bound on the minimum; the slack is needed so that a reasonable (not byte-for-byte
 * optimal) plan of the player passes, while "hire the maximum" does not.
 */
export function m5CostBudget(task: M5Task): number {
  if (task.costSlack === undefined) return Infinity;
  const solved = solveM5(task);
  if (!solved.trajectory.feasible) return Infinity; // the scene is unsolvable — do not make it worse with a budget
  return Math.round(solved.trajectory.totalCost * (1 + task.costSlack));
}

/**
 * Honest submission of an M5 stage: PASS requires BOTH — the proxy trajectory is feasible
 * AND verifyTrajectoryDES confirms every stage. The proxy stays a fast
 * pre-filter: infeasible by the proxy → DES is not started (des=null, pass=false).
 * The verifier is injected ONLY for the unit test of the composition (the "proxy only" mutant
 * is caught by a stub); the production path always uses verifyTrajectoryDES.
 */
export function submitM5Stage(
  task: M5Task,
  decisions: M5Decision[],
  /** scene seed: shifts the replications of the DES verification (every attempt has its own run). */
  seed = 0,
  verifier: (task: M5Task, traj: M5Trajectory, seed: number) => M5DesStage[] = verifyTrajectoryDES,
): M5Submission {
  const proxy = runTrajectory(task, decisions);
  const budget = m5CostBudget(task);
  const withinBudget = proxy.totalCost <= budget;
  // the pre-filters are cheap: the SLO is violated by the proxy OR the budget is exceeded → DES is not run
  if (!proxy.feasible || !withinBudget) return { proxy, des: null, pass: false, budget, withinBudget };
  const des = verifier(task, proxy, seed);
  return { proxy, des, pass: des.every((s) => s.pass), budget, withinBudget };
}
