import {
  mm1, mmc, mm1k, erlangC, kingmanWq, little, poolingComparison,
  criticalFractile, newsvendorNormal, eoq,
  mean, sampleSd, seMean, estimateCv,
  stationaryDistribution, birthDeathMM1, simReplications,
  // Ф43: три ядра v5 как источники эталона для новых блоков
  xmrLimits, capability, arlShewhart, funnelVariance,
  sigmaDDLT, serviceLevels, zForCycleServiceLevel, eoqCostRatio,
  simplexMax,
} from '@ops/analytic';
import { validateProblem, type Problem, type ProblemExpr } from '@ops/tasks';

/**
 * Ф43. ЛП-задача лежит в `given` плоскими ключами: n, m, c{j}, a{i}{j}, b{i}.
 * Здесь она разворачивается обратно в (c, A, b). Отсутствующий коэффициент —
 * НЕ ноль по умолчанию: молчаливый ноль превратил бы опечатку в другую задачу
 * с правдоподобным ответом. Бросаем, и бросаем на сборке банка.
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

/** Оптимум канонической ЛП; неоптимальный статус — брак условия, не ответ. */
function lpSolve(c: number[], A: number[][], b: number[]): ReturnType<typeof simplexMax> {
  const res = simplexMax(c, A, b);
  if (res.status !== 'optimal') throw new Error(`oracle(lp): статус ${res.status} — задача условия должна быть разрешима`);
  return res;
}

/**
 * Oracle ProblemDSL (Ф8/Ф9): считает ЭТАЛОН value-задачи. Для sample-exprs (stats.*)
 * читает ВЫБОРКУ. ЕДИНСТВЕННЫЙ источник числа-ответа — движок/аналитика, не LLM.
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

    // ── Ф43: SPC ────────────────────────────────────────────────────────
    case 'spc.xmrUcl': return xmrLimits(smp()).ucl;
    case 'spc.cpk': return capability(smp(), g('lsl'), g('usl')).cpk;
    case 'spc.ppk': return capability(smp(), g('lsl'), g('usl')).ppk;
    case 'spc.arl': return arlShewhart(g('delta'));
    case 'spc.funnelVar': return funnelVariance(g('rule') as 1 | 2 | 4, g('sigma2'), g('steps'));

    // ── Ф43: запасы ─────────────────────────────────────────────────────
    case 'inv.sigmaDDLT': return sigmaDDLT(g('leadMean'), g('sigmaDemand'), g('demandMean'), g('sigmaLead'));
    /**
     * CSL и fill rate берутся из ОДНОГО вызова `serviceLevels` намеренно: это и
     * есть предмет блока. Считать их порознь означало бы допустить политику, где
     * два «уровня сервиса» разошлись из-за разных входных данных, а не из-за
     * разного ОПРЕДЕЛЕНИЯ сервиса.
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

    // ── Ф43: ЛП ─────────────────────────────────────────────────────────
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
     * ΔZ при увеличении правой части ограничения i на δ — ПЕРЕСЧЁТОМ, а не
     * умножением теневой цены на δ. В этом весь смысл: y_i·δ верно лишь пока не
     * сменился базис, и задача обязана уметь показать, где это ломается.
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
 * Собирает value-задачу: валидирует (барьер «автор не задаёт value») + oracle
 * заполняет answer.value. Бросает, если raw невалидна (как loadCurated).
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
  return p; // choice — эталон (choice-индекс) курируется, oracle не трогает
}
