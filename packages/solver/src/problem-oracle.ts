import {
  mm1, mmc, mm1k, erlangC, kingmanWq, little, poolingComparison,
  criticalFractile, newsvendorNormal, eoq,
  mean, sampleSd, seMean, estimateCv,
  stationaryDistribution, birthDeathMM1, simReplications,
  // the SPC, inventory and LP cores as reference sources for their blocks
  xmrLimits, capability, arlShewhart, funnelVariance,
  sigmaDDLT, serviceLevels, zForCycleServiceLevel, eoqCostRatio,
  simplexMax,
} from '@ops/analytic';
import { validateProblem, type Problem, type ProblemExpr } from '@ops/tasks';

/**
 * An LP problem is stored in `given` as flat keys: n, m, c{j}, a{i}{j}, b{i}.
 * Here it is unfolded back into (c, A, b). A missing coefficient is NOT zero by
 * default: a silent zero would turn a typo into a different problem with a
 * plausible answer. We throw, and we throw when the bank is built.
 */
function readLp(given: Record<string, number>): { c: number[]; A: number[][]; b: number[] } {
  const need = (k: string): number => {
    const v = given[k];
    if (v === undefined) throw new Error(`oracle(lp): given.${k} отсутствует`);
    return v;
  };
  const n = need('n');
  const m = need('m');
  if (!Number.isInteger(n) || !Number.isInteger(m) || n < 1 || m < 1) {
    throw new Error(`oracle(lp): n и m должны быть целыми ≥1, получено n=${n}, m=${m}`);
  }
  const c = Array.from({ length: n }, (_, j) => need(`c${j}`));
  const A = Array.from({ length: m }, (_, i) => Array.from({ length: n }, (_, j) => need(`a${i}${j}`)));
  const b = Array.from({ length: m }, (_, i) => need(`b${i}`));
  return { c, A, b };
}

/** Optimum of a canonical LP; a non-optimal status is a defect of the statement, not an answer. */
function lpSolve(c: number[], A: number[][], b: number[]): ReturnType<typeof simplexMax> {
  const res = simplexMax(c, A, b);
  if (res.status !== 'optimal') throw new Error(`oracle(lp): статус ${res.status} — задача условия должна быть разрешима`);
  return res;
}

/**
 * ProblemDSL oracle: computes the REFERENCE of a value problem. For sample
 * exprs (stats.*) it reads the SAMPLE. The ONLY source of the answer number is
 * the engine/analytics, not an LLM.
 */
export function solveProblem(given: Record<string, number>, expr: ProblemExpr, sample?: number[]): number {
  const g = (k: string): number => {
    const v = given[k];
    if (v === undefined) throw new Error(`oracle: given.${k} отсутствует для ${expr}`);
    return v;
  };
  const smp = (): number[] => {
    if (!sample || sample.length < 2) throw new Error(`oracle: ${expr} требует sample (≥2)`);
    return sample;
  };
  switch (expr) {
    case 'stats.mean': return mean(smp());
    case 'stats.sampleSd': return sampleSd(smp());
    case 'stats.seMean': return seMean(smp());
    case 'stats.cv': return estimateCv(smp());
    case 'markov.pi0': return stationaryDistribution([[g('p00'), 1 - g('p00')], [1 - g('p11'), g('p11')]])[0]!;
    case 'markov.pi1': return stationaryDistribution([[g('p00'), 1 - g('p00')], [1 - g('p11'), g('p11')]])[1]!;
    case 'birthdeath.pn': return birthDeathMM1(g('rho'), g('n'));
    case 'sim.replications': return simReplications(g('z'), g('sigma'), g('E'));
    case 'mm1.L': return mm1(g('lambda'), g('mu')).L;
    case 'mm1.Lq': return mm1(g('lambda'), g('mu')).Lq;
    case 'mm1.Wq': return mm1(g('lambda'), g('mu')).Wq;
    case 'mm1.W': return mm1(g('lambda'), g('mu')).W;
    case 'little.L': return little(g('lambda'), g('W'));
    case 'erlangC': return erlangC(g('a'), g('c'));
    case 'mmc.Wq': return mmc(g('lambda'), g('mu'), g('c')).Wq;
    case 'mmc.Lq': return mmc(g('lambda'), g('mu'), g('c')).Lq;
    case 'mm1k.pK': return mm1k(g('lambda'), g('mu'), g('K')).pK;
    case 'mm1k.throughput': return mm1k(g('lambda'), g('mu'), g('K')).throughput;
    case 'kingman.Wq': return kingmanWq(g('rho'), g('ca2'), g('cs2'), g('tau'));
    case 'newsvendor.criticalFractile': return criticalFractile(g('cu'), g('co'));
    case 'newsvendor.Q': return newsvendorNormal(g('mu'), g('sigma'), g('cu'), g('co'));
    case 'eoq': return eoq(g('D'), g('K'), g('h'));
    case 'pooling.ratio': return poolingComparison(g('lambda'), g('mu'), g('m')).ratio;

    // ── SPC ─────────────────────────────────────────────────────────────
    case 'spc.xmrUcl': return xmrLimits(smp()).ucl;
    case 'spc.cpk': return capability(smp(), g('lsl'), g('usl')).cpk;
    case 'spc.ppk': return capability(smp(), g('lsl'), g('usl')).ppk;
    case 'spc.arl': return arlShewhart(g('delta'));
    case 'spc.funnelVar': return funnelVariance(g('rule') as 1 | 2 | 4, g('sigma2'), g('steps'));

    // ── inventory ───────────────────────────────────────────────────────
    case 'inv.sigmaDDLT': return sigmaDDLT(g('leadMean'), g('sigmaDemand'), g('demandMean'), g('sigmaLead'));
    /**
     * CSL and fill rate deliberately come from ONE `serviceLevels` call: that is
     * the very subject of the block. Computing them separately would allow a policy
     * where two "service levels" diverge because of different inputs rather than a
     * different DEFINITION of service.
     */
    case 'inv.csl': return serviceLevels({
      demandMean: g('demandMean'), sigmaDemand: g('sigmaDemand'), leadMean: g('leadMean'),
      sigmaLead: g('sigmaLead'), orderQty: g('orderQty'), safetyStock: g('ss'),
    }).cycleServiceLevel;
    case 'inv.fillRate': return serviceLevels({
      demandMean: g('demandMean'), sigmaDemand: g('sigmaDemand'), leadMean: g('leadMean'),
      sigmaLead: g('sigmaLead'), orderQty: g('orderQty'), safetyStock: g('ss'),
    }).fillRate;
    case 'inv.zForCsl': return zForCycleServiceLevel(g('csl'));
    case 'inv.eoqCostRatio': return eoqCostRatio(g('q'), g('qStar'));

    // ── LP ──────────────────────────────────────────────────────────────
    case 'lp.z': { const { c, A, b } = readLp(given); return lpSolve(c, A, b).z; }
    case 'lp.dual': {
      const { c, A, b } = readLp(given);
      const i = g('i');
      const y = lpSolve(c, A, b).dual[i];
      if (y === undefined) throw new Error(`oracle(lp.dual): ограничения ${i} нет`);
      return y;
    }
    case 'lp.reducedCost': {
      const { c, A, b } = readLp(given);
      const j = g('j');
      const rc = lpSolve(c, A, b).reducedCosts[j];
      if (rc === undefined) throw new Error(`oracle(lp.reducedCost): переменной ${j} нет`);
      return rc;
    }
    /**
     * ΔZ when the right-hand side of constraint i grows by δ — by RE-SOLVING, not
     * by multiplying the shadow price by δ. That is the whole point: y_i·δ holds
     * only until the basis changes, and the problem must be able to show where it
     * breaks.
     */
    case 'lp.deltaZ': {
      const { c, A, b } = readLp(given);
      const i = g('i');
      if (b[i] === undefined) throw new Error(`oracle(lp.deltaZ): ограничения ${i} нет`);
      const bumped = b.map((v, k) => (k === i ? v + g('delta') : v));
      return lpSolve(c, A, bumped).z - lpSolve(c, A, b).z;
    }

    default: {
      const _never: never = expr;
      throw new Error(`oracle: неизвестный expr ${String(_never)}`);
    }
  }
}

/**
 * Builds a value problem: validates (the "author does not set value" barrier) +
 * the oracle fills answer.value. Throws if raw is invalid (like loadCurated).
 */
export function buildProblem(raw: unknown, label = 'problem'): Problem {
  const v = validateProblem(raw);
  if (!v.ok || !v.problem) {
    const id = (raw as { id?: string }).id ?? '?';
    throw new Error(`${label} «${id}» невалидна: ${v.issues.map((i) => `${i.path}: ${i.message}`).join('; ')}`);
  }
  const p = v.problem;
  if (p.ask.kind === 'value') {
    const value = solveProblem(p.given, p.ask.expr!, p.sample);
    return { ...p, answer: { ...(p.answer ?? {}), value, toleranceRule: p.answer?.toleranceRule ?? 'analytic' } };
  }
  return p; // choice — the reference (choice index) is curated, the oracle does not touch it
}
