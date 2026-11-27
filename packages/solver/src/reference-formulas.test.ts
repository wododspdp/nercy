import { describe, it, expect } from 'vitest';
import { REF_FORMULAS, REF_NUMERIC_CLAIMS, claimKey } from '@ops/tasks';
import {
  mm1, little, erlangB, pollaczekKhinchineWq, departureScv,
  xmrLimits, dpmoFromSigma, sigmaFromDpmo, eoq, criticalFractile,
  // corpus section 6
  capability, sigmaFromMr, arlShewhart, funnelVariance, normCdf,
  stdNormalLoss, sigmaDDLT, cycleServiceLevel, expectedShortagePerCycle, fillRate,
  eoqCostRatio,
  simplexMax, kktCertificate,
  systemCapacities, throughput as tocThroughput, elevateConstraint,
  ropeReleaseRate, pushReleaseRate, bufferProtection, tocHeuristicMix, rhsRange,
  confidenceIntervalT, seMean, tCritical95,
  throughputPerConstraintUnit, pureMixProfit,
  irrAll, signChanges, npv, cashFlowPayback, annuityFactor, assetEac,
  cashConversionCycle, frozenCapital, capitalRelease,
  capacityCostRate, tdabcReport, reworkLoopCost,
  kingmanWq,
  type TocSystem,
} from '@ops/analytic';

const byId = (id: string) => {
  const f = REF_FORMULAS.find((x) => x.id === id);
  expect(f, `формула ${id} должна существовать в REF_FORMULAS`).toBeTruthy();
  return f!;
};

/**
 * Numeric cross-check of the VISIBLE reference formulas (REF_FORMULAS, corpus
 * section 2) against the @ops/analytic engine — the project reference (modelled
 * on glossary.test.ts). A double lock on every formula: (1) toContain on a
 * visible substring — a typo in the displayed string fails the test; (2) a
 * number from the engine — the engine must compute exactly what the string says.
 */
describe('справочник ↔ движок: формулы не врут численно', () => {
  it('f-little: L = λW ↔ little()', () => {
    expect(byId('f-little').formula).toContain('L = λW');
    expect(byId('f-little').formula).toContain('WIP = TH × CT');
    expect(little(3, 2)).toBeCloseTo(3 * 2, 12);
  });

  it('f-mm1: Wq = ρ/(μ−λ) при λ=4, μ=5 ↔ mm1()', () => {
    const f = byId('f-mm1').formula;
    expect(f).toContain('Wq = ρ/(μ−λ)');
    expect(f).toContain('L = ρ/(1−ρ)');
    const lambda = 4, mu = 5, rho = lambda / mu;
    const r = mm1(lambda, mu);
    expect(r.Wq).toBeCloseTo(rho / (mu - lambda), 12); // 0.8
    expect(r.L).toBeCloseTo(rho / (1 - rho), 12);
    expect(r.W).toBeCloseTo(1 / (mu - lambda), 12);
  });

  it('f-erlang-b: B(1, 1) = 0.5 ↔ erlangB()', () => {
    const f = byId('f-erlang-b').formula;
    expect(f).toContain('B(c, a) = (aᶜ/c!)');
    expect(f).toContain('a = λ/μ');
    // c=1, a=1: B = (1/1!) / (1 + 1) = 0.5
    expect(erlangB(1, 1)).toBeCloseTo(0.5, 12);
  });

  it('f-pollaczek-khinchine: при Cs²=1 (M/M/1) Wq совпадает с mm1().Wq', () => {
    const f = byId('f-pollaczek-khinchine').formula;
    expect(f).toContain('(ρ/(1−ρ))');
    expect(f).toContain('(1 + Cs²)/2');
    const lambda = 4, mu = 5;
    const wqPk = pollaczekKhinchineWq(lambda, 1 / mu, 1); // exponential service: Cs²=1
    expect(wqPk).toBeCloseTo(mm1(lambda, mu).Wq, 12);
    // and Cs²=0 (M/D/1) — half of M/M/1
    expect(pollaczekKhinchineWq(lambda, 1 / mu, 0)).toBeCloseTo(mm1(lambda, mu).Wq / 2, 12);
  });

  it('f-propagation-cd2: ρ=0 → Cd²=Ca²; ρ=1 → Cd²=Cs² ↔ departureScv()', () => {
    /*
     * The card now carries the form WITH THE NUMBER OF SERVERS — the one the engine
     * computes. The single-server form stays in conditions as a special case, and
     * the anchor points at the general one: otherwise the test would guard a stale
     * entry.
     */
    expect(byId('f-propagation-cd2').formula).toContain('(ρ²/√c)·(Cs² − 1)');
    expect(byId('f-propagation-cd2').conditions).toContain('Cd² = (1 − ρ²)·Ca² + ρ²·Cs²');
    const ca2 = 1.7, cs2 = 0.3;
    expect(departureScv(0, ca2, cs2)).toBeCloseTo(ca2, 12);
    expect(departureScv(1, ca2, cs2)).toBeCloseTo(cs2, 12);
    // an intermediate point — exactly by the corpus string
    const rho = 0.6;
    expect(departureScv(rho, ca2, cs2)).toBeCloseTo((1 - rho * rho) * ca2 + rho * rho * cs2, 12);
  });

  it('f-xmr-limits: UCL − X̄ = 2.66·mR̄; mR-UCL = 3.268·mR̄ ↔ xmrLimits()', () => {
    const f = byId('f-xmr-limits').formula;
    expect(f).toContain('X̄ ± 2.66·mR̄');
    expect(f).toContain('UCL = 3.268·mR̄');
    const r = xmrLimits([10, 12, 11, 14, 13]);
    expect(r.xBar).toBeCloseTo(12, 12);
    expect(r.mrBar).toBeCloseTo(1.75, 12); // (2+1+3+1)/4
    expect(r.ucl - r.xBar).toBeCloseTo(2.66 * r.mrBar, 12);
    expect(r.xBar - r.lcl).toBeCloseTo(2.66 * r.mrBar, 12);
    expect(r.mrUcl).toBeCloseTo(3.268 * r.mrBar, 12);
  });

  it('f-dpmo-sigma: 6σ≈3.4, 5σ≈233, 4σ≈6210, 3σ≈66807 ↔ dpmoFromSigma()', () => {
    const f = byId('f-dpmo-sigma');
    expect(f.formula).toContain('(дефекты × 1 000 000)/(единицы × возможности на единицу)');
    // the 1.5σ-shift table — the visible conditions string
    expect(f.conditions).toContain('6σ = 3.4');
    expect(f.conditions).toContain('5σ = 233');
    expect(f.conditions).toContain('4σ ≈ 6 210');
    expect(f.conditions).toContain('3σ ≈ 66 807');
    // The engine (1.5σ shift by default) reproduces the corpus table.
    // Tolerances as in the engine's spc.test.ts: the corpus table is a one-sided tail,
    // the engine honestly counts both (at 3σ the far tail Φ(−4.5) adds ≈3.4 DPMO).
    expect(Math.abs(dpmoFromSigma(6) - 3.4)).toBeLessThanOrEqual(0.05);
    expect(Math.abs(dpmoFromSigma(5) - 233)).toBeLessThanOrEqual(1);
    expect(Math.abs(dpmoFromSigma(4) - 6210)).toBeLessThanOrEqual(1);
    expect(Math.abs(dpmoFromSigma(3) - 66807)).toBeLessThanOrEqual(10);
    // the inverse function is consistent
    expect(sigmaFromDpmo(dpmoFromSigma(6))).toBeCloseTo(6, 8);
    // the corpus catch: "pure" 6σ (shift=0) ≈ 0.002 DPMO, not 3.4
    expect(f.onViolation).toContain('0.002 DPMO');
    expect(dpmoFromSigma(6, 0)).toBeCloseTo(0.002, 3);
  });

  it('f-eoq: Q* = √(2DS/H) ↔ eoq()', () => {
    expect(byId('f-eoq').formula).toContain('Q* = √(2DS/H)');
    expect(eoq(1200, 50, 6)).toBeCloseTo(Math.sqrt((2 * 1200 * 50) / 6), 10);
  });

  it('f-newsvendor-fractile: Q* = F⁻¹(cu/(cu+co)) ↔ criticalFractile()', () => {
    const f = byId('f-newsvendor-fractile');
    expect(f.formula).toContain('cu/(cu+co)');
    expect(criticalFractile(8, 2)).toBeCloseTo(8 / (8 + 2), 12);
    // corpus condition: cu = co → CR = 0.5 (the median)
    expect(f.conditions).toContain('0.5');
    expect(criticalFractile(5, 5)).toBeCloseTo(0.5, 12);
  });
});

/**
 * CORPUS SECTION 6: SPC, inventory, LP, the ToC procedure, finance, cross-discipline links.
 *
 * The same double lock as above, for the same reason: a reference card must
 * match the engine NUMERICALLY, otherwise the player reads one thing and the
 * trainer checks another. Lock 1 — `toContain` on a visible substring (a typo
 * in the displayed string fails the test; the engine "against itself" would not
 * catch it). Lock 2 — the engine number, computed in the test INDEPENDENTLY
 * (through Math.* from that very string), not by calling the same function —
 * otherwise the check is circular and survives any error.
 */
describe('Ф46 справочник ↔ движок: SPC', () => {
  it('f-capability-indices: Cp/Cpk по σ_within, Pp/Ppk по σ_overall ↔ capability()', () => {
    const f = byId('f-capability-indices').formula;
    expect(f).toContain('(USL−LSL)/(6σ)');
    expect(f).toContain('min[(USL−μ), (μ−LSL)]/(3σ)');
    expect(f).toContain('Cp, Cpk считают по σ_within, Pp, Ppk — по σ_overall');

    const v = [20, 22, 21, 23, 22, 28, 29, 27];
    const [lsl, usl] = [15, 35];
    const c = capability(v, lsl, usl);

    // independent recomputation of BOTH sigmas exactly by the card string
    const n = v.length;
    const mean = v.reduce((a, b) => a + b, 0) / n;
    const mrBar = v.slice(1).reduce((s, x, i) => s + Math.abs(x - v[i]!), 0) / (n - 1);
    const sigmaWithin = mrBar / 1.128; // σ̂ = R̄/d₂, d₂(n=2) = 1.128
    const sigmaOverall = Math.sqrt(v.reduce((s, x) => s + (x - mean) ** 2, 0) / (n - 1));

    expect(c.cp).toBeCloseTo((usl - lsl) / (6 * sigmaWithin), 10);
    expect(c.cpk).toBeCloseTo(Math.min((usl - mean) / (3 * sigmaWithin), (mean - lsl) / (3 * sigmaWithin)), 10);
    expect(c.pp).toBeCloseTo((usl - lsl) / (6 * sigmaOverall), 10);
    expect(c.ppk).toBeCloseTo(Math.min((usl - mean) / (3 * sigmaOverall), (mean - lsl) / (3 * sigmaOverall)), 10);

    // LOCK against swapping the sigmas: on this series they are DIFFERENT, and capability
    // is above performance — otherwise the card "Cp/Cpk use the short-term sigma" would not be checkable.
    expect(c.sigmaWithin).not.toBeCloseTo(c.sigmaOverall, 3);
    expect(c.cpk).toBeGreaterThan(c.ppk);

    // the card's onViolation: on an unstable process Cpk has no predictive power
    expect(byId('f-capability-indices').onViolation).toContain('описывает прошлое');
    /*
     * A measurement corrected the test's expectation, and the lesson came out
     * stronger than the original.
     *
     * The series with an upward mean shift was expected to be flagged unstable.
     * The core says `stable = true`, and it is RIGHT: σ_within is computed from
     * moving ranges, and the shift itself creates one large range (23→28) that
     * inflates σ_within and thereby HIDES itself from the control limits. On top
     * of that the stability criterion carries a multiplicity correction: the naive
     * "any point beyond 3σ" on a long series fires in more than half of the cases
     * on a perfect process.
     *
     * So what is checked is what is actually diagnostic: the gap between Cpk and
     * Ppk. That is what gives the shift away when the control limits are silent.
     */
    expect(c.stable, 'сдвиг раздул σ_within и спрятался от границ — это факт, а не баг').toBe(true);
    expect(c.cpk / c.ppk, 'расхождение способности и пригодности выдаёт сдвиг').toBeGreaterThan(1.3);
  });

  it('f-sigma-from-range: σ̂ = R̄/d₂ и E2 = 3/d₂ ↔ sigmaFromMr()/xmrLimits()', () => {
    const f = byId('f-sigma-from-range').formula;
    expect(f).toContain('σ̂ = R̄/d₂');
    expect(f).toContain('E2 = 3/d₂');

    const v = [10, 12, 11, 14, 13];
    const lim = xmrLimits(v);
    expect(sigmaFromMr(lim.mrBar)).toBeCloseTo(lim.mrBar / 1.128, 12);
    // link to §2.12: the limit multiplier is exactly 3/d₂
    expect((lim.ucl - lim.xBar) / lim.mrBar).toBeCloseTo(2.66, 10);
    expect(3 / 1.128).toBeCloseTo(2.6595744680851, 10); // = 2.66 after the traditional rounding
  });

  it('f-arl-shewhart: ARL(δ) = 1/[1 − Φ(3−δ) + Φ(−3−δ)] ↔ arlShewhart()', () => {
    const f = byId('f-arl-shewhart').formula;
    expect(f).toContain('ARL = 1/P(сигнал на точке)');
    expect(f).toContain('1/[1 − Φ(3−δ) + Φ(−3−δ)]');

    for (const delta of [0, 0.5, 1, 2, 3]) {
      const alarm = 1 - normCdf(3 - delta) + normCdf(-3 - delta);
      expect(arlShewhart(delta), `δ=${delta}`).toBeCloseTo(1 / alarm, 9);
    }
    // external anchor: ARL₀ of the single rule "beyond 3σ" ≈ 370 (NIST gives 370.37 = 1/0.0027,
    // the exact 1/(2Φ(−3)) = 370.398; both are the same quantity at different precision)
    expect(arlShewhart(0)).toBeGreaterThan(370);
    expect(arlShewhart(0)).toBeLessThan(371);
    expect(1 / 0.0027).toBeCloseTo(370.37, 1);
    // and the meaning of ARL₁: under a shift the chart catches faster — otherwise the card is not about a trade-off
    expect(arlShewhart(2)).toBeLessThan(arlShewhart(0));
  });

  it('f-funnel-variance: σ², 2σ², n·σ² ↔ funnelVariance()', () => {
    const f = byId('f-funnel-variance').formula;
    expect(f).toContain('Var(правило 1) = σ²');
    expect(f).toContain('Var(правило 2) = 2σ²');
    expect(f).toContain('Var(правило 4) = n·σ²');

    const s2 = 4;
    expect(funnelVariance(1, s2)).toBeCloseTo(s2, 12);
    expect(funnelVariance(2, s2)).toBeCloseTo(2 * s2, 12);
    for (const steps of [1, 5, 10, 40]) {
      expect(funnelVariance(4, s2, steps), `n=${steps}`).toBeCloseTo(steps * s2, 12);
    }
    // onViolation: variance vs SD — the spread grows by exactly √2, not 2
    expect(byId('f-funnel-variance').onViolation).toContain('√2');
    expect(Math.sqrt(funnelVariance(2, s2) / funnelVariance(1, s2))).toBeCloseTo(Math.SQRT2, 12);
  });
});

describe('Ф46 справочник ↔ движок: запасы', () => {
  it('f-loss-function: L(z) = φ(z) − z·(1 − Φ(z)) ↔ stdNormalLoss()', () => {
    const f = byId('f-loss-function');
    expect(f.formula).toContain('L(z) = φ(z) − z·(1 − Φ(z))');

    const phi = (z: number) => Math.exp(-(z * z) / 2) / Math.sqrt(2 * Math.PI);
    for (const z of [-1, 0, 0.5, 1, 1.5, 2, 2.5, 3]) {
      expect(stdNormalLoss(z), `z=${z}`).toBeCloseTo(phi(z) - z * (1 - normCdf(z)), 10);
    }
    // three verification routes declared in the card's conditions
    expect(f.conditions).toContain('L(−z) = L(z) + z');
    expect(f.conditions).toContain('dL/dz = −(1 − Φ(z))');
    expect(f.conditions).toContain('L(0) = 1/√(2π)');
    expect(stdNormalLoss(-1.3)).toBeCloseTo(stdNormalLoss(1.3) + 1.3, 10);
    expect(stdNormalLoss(0)).toBeCloseTo(1 / Math.sqrt(2 * Math.PI), 12);
    const h = 1e-5;
    expect((stdNormalLoss(1 + h) - stdNormalLoss(1 - h)) / (2 * h)).toBeCloseTo(-(1 - normCdf(1)), 6);
    // onViolation: in the tail the direct form loses significance — the engine must stay ≥ 0
    expect(stdNormalLoss(8)).toBeGreaterThanOrEqual(0);
  });

  it('f-service-levels: CSL = Φ(z), ESC = σ·L(z), fill = 1 − σ·L(z)/Q ↔ движок', () => {
    const f = byId('f-service-levels');
    expect(f.formula).toContain('CSL = Φ(z)');
    expect(f.formula).toContain('ESC = σ_DDLT·L(z)');
    expect(f.formula).toContain('fill rate = 1 − σ_DDLT·L(z)/Q');

    const sigma = sigmaDDLT(2, 500, 2500, 0);
    const ss = 1000;
    const z = ss / sigma;
    const Q = 10_000;
    expect(cycleServiceLevel(z)).toBeCloseTo(normCdf(z), 12);
    expect(expectedShortagePerCycle(ss, sigma)).toBeCloseTo(sigma * stdNormalLoss(z), 10);
    expect(fillRate(ss, sigma, Q)).toBeCloseTo(1 - (sigma * stdNormalLoss(z)) / Q, 10);

    // the card's conditions: CSL does not depend on Q, fill rate does
    expect(f.conditions).toContain('CSL от размера партии Q не зависит вообще');
    expect(fillRate(ss, sigma, 2_000)).not.toBeCloseTo(fillRate(ss, sigma, 50_000), 4);

    // the card's onViolation — BOTH SIDES OF THE EQUIVALENCE ARE CHECKED, not one:
    // fill ≥ CSL ⟺ Q ≥ σ·L(z)/(1 − Φ(z)). A mutation of either half must fail.
    expect(f.onViolation).toContain('Q ≥ σ_DDLT·L(z)/(1 − Φ(z))');
    const qStar = (sigma * stdNormalLoss(z)) / (1 - normCdf(z));
    expect(fillRate(ss, sigma, qStar * 1.5)).toBeGreaterThan(cycleServiceLevel(z)); // Q above the threshold
    expect(fillRate(ss, sigma, qStar * 0.5)).toBeLessThan(cycleServiceLevel(z));    // Q below the threshold
    expect(fillRate(ss, sigma, qStar)).toBeCloseTo(cycleServiceLevel(z), 9);        // exactly at the threshold
  });

  it('f-sigma-ddlt: σ_DDLT = √(L̄·σ_D² + D̄²·σ_L²) ↔ sigmaDDLT()', () => {
    const f = byId('f-sigma-ddlt');
    expect(f.formula).toContain('σ_DDLT = √(L̄·σ_D² + D̄²·σ_L²)');

    const [L, sD, D, sL] = [9, 20, 100, 3];
    expect(sigmaDDLT(L, sD, D, sL)).toBeCloseTo(Math.sqrt(L * sD * sD + D * D * sL * sL), 10);
    // conditions: at σ_L = 0 what remains is σ_D·√L̄
    expect(f.conditions).toContain('При σ_L = 0 остаётся σ_D·√L̄');
    expect(sigmaDDLT(L, sD, D, 0)).toBeCloseTo(sD * Math.sqrt(L), 10);
    // onViolation: σ_L is multiplied by MEAN demand → ignoring it underestimates SEVERAL-FOLD
    expect(f.onViolation).toContain('умножается на СРЕДНИЙ спрос');
    expect(sigmaDDLT(L, sD, D, sL) / sigmaDDLT(L, sD, D, 0)).toBeGreaterThan(3);
  });

  it('f-eoq-sensitivity: TC(Q)/TC(Q*) = ½(Q/Q* + Q*/Q) ↔ eoqCostRatio() и настоящий TC', () => {
    expect(byId('f-eoq-sensitivity').formula).toContain('TC(Q)/TC(Q*) = ½·(Q/Q* + Q*/Q)');
    for (const [q, qs] of [[2, 1], [0.5, 1], [1.2, 1], [120, 100]] as const) {
      expect(eoqCostRatio(q, qs), `${q}/${qs}`).toBeCloseTo(0.5 * (q / qs + qs / q), 12);
    }
    // INDEPENDENT route: the real cost function TC(Q) = D·S/Q + H·Q/2
    const [D, S, H] = [12_000, 250, 3];
    const qStar = eoq(D, S, H);
    const tc = (q: number) => (D * S) / q + (H * q) / 2;
    for (const k of [0.5, 0.8, 1, 1.2, 2]) {
      expect(tc(qStar * k) / tc(qStar), `k=${k}`).toBeCloseTo(eoqCostRatio(qStar * k, qStar), 9);
    }
    // onViolation: the curve is flat — a TWOFOLD error costs noticeably less than twofold
    expect(eoqCostRatio(2, 1)).toBeLessThan(1.3);
  });
});

describe('Ф46 справочник ↔ движок: линейное программирование', () => {
  // Textbook anchor: Wyndor Glass (Hillier & Lieberman, ch. 3)
  const c = [3, 5];
  const A = [[1, 0], [0, 2], [3, 2]];
  const b = [4, 12, 18];

  it('f-lp-canonical: max cᵀx при Ax ≤ b, x ≥ 0 ↔ simplexMax()', () => {
    const f = byId('f-lp-canonical').formula;
    expect(f).toContain('max Z = cᵀx');
    expect(f).toContain('Ax ≤ b, x ≥ 0, b ≥ 0');

    const r = simplexMax(c, A, b);
    expect(r.status).toBe('optimal');
    // the objective equals exactly cᵀx on the plan found (not "the number from the solver")
    expect(r.z).toBeCloseTo(c.reduce((s, cj, j) => s + cj * r.x[j]!, 0), 10);
    // the plan is feasible for EVERY constraint
    A.forEach((row, i) => {
      const lhs = row.reduce((s, aij, j) => s + aij * r.x[j]!, 0);
      expect(lhs, `ограничение ${i}`).toBeLessThanOrEqual(b[i]! + 1e-9);
    });
    // conditions: the optimum is attained at a vertex — exactly two constraints are binding here
    const active = A.filter((row, i) => Math.abs(row.reduce((s, aij, j) => s + aij * r.x[j]!, 0) - b[i]!) < 1e-9);
    expect(active.length).toBeGreaterThanOrEqual(2);
  });

  it('f-lp-duality: y = c_B B⁻¹, cᵀx* = bᵀy*, y_i = ∂Z*/∂b_i ↔ simplexMax()', () => {
    const f = byId('f-lp-duality').formula;
    expect(f).toContain('y = c_B B⁻¹');
    expect(f).toContain('cᵀx* = bᵀy*');
    expect(f).toContain('y_i = ∂Z*/∂b_i');

    const r = simplexMax(c, A, b);
    // strong duality — by an independent sum
    expect(b.reduce((s, bi, i) => s + bi * r.dual[i]!, 0)).toBeCloseTo(r.z, 9);
    // shadow price as a DERIVATIVE: re-solve the problem with b_i + δ (not read from the tableau)
    for (let i = 0; i < b.length; i++) {
      const bumped = b.map((v, k) => (k === i ? v + 0.5 : v));
      const r2 = simplexMax(c, A, bumped);
      expect(r2.z - r.z, `∂Z*/∂b_${i}`).toBeCloseTo(r.dual[i]! * 0.5, 9);
    }
    // conditions: a constraint with slack has a zero price (the first one is not binding)
    expect(byId('f-lp-duality').conditions).toContain('У ограничения с запасом цена равна нулю');
    expect(r.dual[0]).toBeCloseTo(0, 12);
    expect(r.dual[1]).toBeGreaterThan(0);
  });

  it('f-reduced-cost: rc = c − Aᵀy ↔ simplexMax().reducedCosts', () => {
    const f = byId('f-reduced-cost').formula;
    // the left-hand side must have the same dimension as the right-hand side —
    // the vector form as a whole, the component form separately
    expect(f).toContain('rc = c − Aᵀy');
    expect(f).toContain('c_j − Σ_i a_ij·y_i');

    const c3 = [5, 4, 3];
    const A3 = [[2, 3, 1], [4, 1, 2], [3, 4, 2]];
    const b3 = [5, 11, 8];
    const r = simplexMax(c3, A3, b3);
    // independent recomputation by the card string
    for (let j = 0; j < c3.length; j++) {
      const zj = A3.reduce((s, row, i) => s + row[j]! * r.dual[i]!, 0);
      expect(r.reducedCosts[j], `rc_${j}`).toBeCloseTo(c3[j]! - zj, 9);
    }
    // conditions: non-basic variables have rc ≤ 0
    expect(byId('f-reduced-cost').conditions).toContain('rc_j ≤ 0');
    for (let j = 0; j < c3.length; j++) {
      if (r.x[j]! < 1e-9) expect(r.reducedCosts[j], `небазисная x_${j}`).toBeLessThanOrEqual(1e-9);
    }
    // onViolation: |rc| is a THRESHOLD. A smaller increase does not move the optimum; exactly at the threshold it does.
    const j0 = r.reducedCosts.findIndex((rc, j) => rc < -1e-6 && r.x[j]! < 1e-9);
    expect(j0, 'нужна небазисная переменная с ненулевой rc').toBeGreaterThanOrEqual(0);
    const rc = Math.abs(r.reducedCosts[j0]!);
    const bump = (d: number) => simplexMax(c3.map((v, j) => (j === j0 ? v + d : v)), A3, b3).z;
    expect(bump(rc * 0.5)).toBeCloseTo(r.z, 9);
    expect(bump(rc + 0.5)).toBeGreaterThan(r.z + 1e-9);
  });

  it('f-complementary-slackness: s_i·y_i = 0 и x_j·rc_j = 0 ↔ kktCertificate()', () => {
    const f = byId('f-complementary-slackness').formula;
    expect(f).toContain('s_i·y_i = 0');
    expect(f).toContain('x_j·rc_j = 0');

    const r = simplexMax(c, A, b);
    expect(kktCertificate(c, A, b, r).ok).toBe(true);
    // independent check of BOTH conjuncts by the card string
    A.forEach((row, i) => {
      const slack = b[i]! - row.reduce((s, aij, j) => s + aij * r.x[j]!, 0);
      expect(Math.abs(slack * r.dual[i]!), `ограничение ${i}`).toBeLessThan(1e-7);
    });
    r.x.forEach((xj, j) => {
      expect(Math.abs(xj * r.reducedCosts[j]!), `переменная ${j}`).toBeLessThan(1e-7);
    });
  });

  it('f-rhs-range: ΔZ* = y_i·δ действует ТОЛЬКО внутри диапазона ↔ rhsRange()', () => {
    const f = byId('f-rhs-range');
    expect(f.formula).toContain('ΔZ* = y_i·δ');
    expect(f.formula).toContain('[−allowableDecrease, +allowableIncrease]');

    const rr = rhsRange(c, A, b, 1);
    const base = simplexMax(c, A, b).z;
    const zAt = (delta: number) => simplexMax(c, A, b.map((v, k) => (k === 1 ? v + delta : v))).z;

    // INSIDE the range the linear prediction is correct
    for (const d of [0.5, 1, rr.allowableIncrease * 0.9, rr.allowableIncrease]) {
      expect(zAt(d) - base, `δ=${d}`).toBeCloseTo(rr.shadowPrice * d, 6);
    }
    // BEYOND the bound it no longer is; that is the content of the card's onViolation
    const beyond = rr.allowableIncrease + 2;
    expect(zAt(beyond) - base).toBeLessThan(rr.shadowPrice * beyond - 1e-6);
    expect(f.onViolation).toContain('НЕВЕРЕН');
    // a non-binding constraint has a zero price, the increase is unbounded
    const rr0 = rhsRange(c, A, b, 0);
    expect(rr0.shadowPrice).toBeCloseTo(0, 12);
    expect(rr0.increaseCapped).toBe(true);
  });
});

describe('Ф46 справочник ↔ движок: ToC как процедура', () => {
  const YIELDS: TocSystem = {
    demand: 50,
    stations: [
      { id: 'Y1', servers: 1, rate: 20, yield: 0.9 },
      { id: 'Y2', servers: 1, rate: 10, yield: 0.8 },
      { id: 'Y3', servers: 1, rate: 15, visits: 2, yield: 0.95 },
    ],
  };
  const LINE: TocSystem = {
    demand: 30,
    stations: [
      { id: 'S1', servers: 1, rate: 12 },
      { id: 'S2', servers: 1, rate: 10 },
      { id: 'S3', servers: 1, rate: 20 },
    ],
  };

  it('f-toc-capacity: cap = (c·μ·A)/v · Πy ниже по потоку; TH = min(спрос, min cap)', () => {
    const f = byId('f-toc-capacity').formula;
    expect(f).toContain('cap_j = (c_j·μ_j·A_j)/v_j');
    expect(f).toContain('Π_{k≥j} y_k');
    expect(f).toContain('TH = min(спрос');

    const st = YIELDS.stations;
    const caps = systemCapacities(st);
    // independent recomputation: raw capacity × suffix product of yields
    st.forEach((s, j) => {
      const raw = (s.servers * s.rate * (s.availability ?? 1)) / (s.visits ?? 1);
      const suffix = st.slice(j).reduce((p, k) => p * (k.yield ?? 1), 1);
      expect(caps[j], `станция ${s.id}`).toBeCloseTo(raw * suffix, 10);
    });
    expect(tocThroughput(YIELDS)).toBeCloseTo(Math.min(YIELDS.demand, Math.min(...caps)), 10);

    // onViolation: the smallest μ is NOT a sign of the bottleneck (Y2 has a smaller μ, but Y3 is the binding one)
    expect(byId('f-toc-capacity').onViolation).toContain('Наименьший μ — НЕ признак узкого места');
    const slowest = st.reduce((m, s, j) => (s.rate < st[m]!.rate ? j : m), 0);
    const binding = caps.indexOf(Math.min(...caps));
    expect(binding).not.toBe(slowest);
  });

  it('f-throughput-per-constraint-minute: T/CU = T_j/a_ij ↔ tocHeuristicMix()', () => {
    expect(byId('f-throughput-per-constraint-minute').formula).toContain('T/CU = T_j/a_ij');
    const products = [
      { id: 'P', throughputPerUnit: 45, usage: [15], demand: 100 },
      { id: 'Q', throughputPerUnit: 60, usage: [30], demand: 50 },
    ];
    const resources = [{ id: 'B', capacity: 2400 }];
    const mix = tocHeuristicMix(products, resources);
    products.forEach((p, j) => {
      expect(mix.ratios[j], `T/CU ${p.id}`).toBeCloseTo(p.throughputPerUnit / p.usage[0]!, 12);
    });
    // onViolation: ranking by unit MARGIN gives a DIFFERENT order — otherwise the lesson is empty
    expect(byId('f-throughput-per-constraint-minute').onViolation).toContain('Ранжирование по МАРЖЕ');
    const byMargin = [...products.keys()].sort((a, b) => products[b]!.throughputPerUnit - products[a]!.throughputPerUnit);
    expect(mix.order).not.toEqual(byMargin);
  });

  it('f-throughput-accounting: NP = T − OE ↔ pureMixProfit()/throughputPerConstraintUnit()', () => {
    const f = byId('f-throughput-accounting').formula;
    expect(f).toContain('T = выручка − TVC');
    expect(f).toContain('NP = T − OE');
    expect(f).toContain('ROI = (T − OE)/I');

    const p = { id: 'X', name: 'Продукт X', price: 150, materialCost: 40, constraintTimePerUnit: 2 };
    expect(throughputPerConstraintUnit(p)).toBeCloseTo((p.price - p.materialCost) / p.constraintTimePerUnit, 12);
    const [cap, oe] = [1000, 40_000];
    expect(pureMixProfit(p, cap, oe)).toBeCloseTo((cap / p.constraintTimePerUnit) * (p.price - p.materialCost) - oe, 9);
    // onViolation: throughput ≠ profit — pick OE so that the signs diverge
    expect(byId('f-throughput-accounting').onViolation).toContain('Проход — НЕ прибыль');
    const tOnly = (cap / p.constraintTimePerUnit) * (p.price - p.materialCost);
    expect(tOnly).toBeGreaterThan(0);
    expect(pureMixProfit(p, cap, tOnly + 1)).toBeLessThan(0);
  });

  it('f-buffer-protection: часы буфера, голодание, защитная мощность ↔ bufferProtection()', () => {
    const f = byId('f-buffer-protection').formula;
    expect(f).toContain('bufferHours = bufferUnits/drumRate');
    expect(f).toContain('max(0, disruptionHours − bufferHours)');
    expect(f).toContain('minBufferUnits = drumRate·disruptionHours');

    const p = { drumRate: 10, bufferUnits: 20, upstreamCapacity: 12, disruptionHours: 3 };
    const r = bufferProtection(p);
    expect(r.bufferHours).toBeCloseTo(p.bufferUnits / p.drumRate, 12);
    expect(r.starvationHours).toBeCloseTo(Math.max(0, p.disruptionHours - r.bufferHours), 12);
    expect(r.lostOutput).toBeCloseTo(p.drumRate * r.starvationHours, 12);
    expect(r.minBufferUnits).toBeCloseTo(p.drumRate * p.disruptionHours, 12);
    expect(r.protectiveCapacity).toBeCloseTo(p.upstreamCapacity - p.drumRate, 12);
    expect(r.refillHours).toBeCloseTo(r.consumedUnits / (p.upstreamCapacity - p.drumRate), 10);

    // onViolation: subordination "down to zero" → the buffer is single-use
    expect(byId('f-buffer-protection').onViolation).toContain('не восстанавливается НИКОГДА');
    expect(bufferProtection({ ...p, upstreamCapacity: p.drumRate }).refillHours).toBe(Number.POSITIVE_INFINITY);
  });

  it('f-migration-factor: migrationFactor = nextLimit/cap, wasted = cap·(factor − mf) ↔ elevateConstraint()', () => {
    const f = byId('f-migration-factor').formula;
    expect(f).toContain('migrationFactor = nextLimit/cap');
    expect(f).toContain('cap·(factor − migrationFactor)');

    const e = elevateConstraint(LINE, 1.5);
    const caps = systemCapacities(LINE.stations);
    const capC = Math.min(...caps);
    const next = Math.min(LINE.demand, Math.min(...caps.filter((v) => v > capC)));
    expect(e.migrationFactor).toBeCloseTo(next / capC, 10);
    expect(e.wastedCapacity).toBeCloseTo(capC * (1.5 - e.migrationFactor), 10);
    // the gain STOPS at the migration point: beyond it output no longer grows
    expect(e.thAfter).toBeCloseTo(next, 10);
    expect(elevateConstraint(LINE, 3).thAfter).toBeCloseTo(e.thAfter, 10);
    // and INSIDE it is linear
    const inside = elevateConstraint(LINE, 1.1);
    expect(inside.thAfter).toBeCloseTo(capC * 1.1, 10);
    expect(inside.wastedCapacity).toBe(0);
  });

  it('f-rope-release: rope = TH/Πy, push = спрос/Πy ↔ ropeReleaseRate()/pushReleaseRate()', () => {
    const f = byId('f-rope-release').formula;
    expect(f).toContain('ropeRelease = TH/Πy');
    expect(f).toContain('pushRelease = спрос/Πy');

    const piY = YIELDS.stations.reduce((p, s) => p * (s.yield ?? 1), 1);
    expect(ropeReleaseRate(YIELDS)).toBeCloseTo(tocThroughput(YIELDS) / piY, 10);
    expect(pushReleaseRate(YIELDS)).toBeCloseTo(YIELDS.demand / piY, 10);
    // onViolation: subordination adds no output — the rope releases less than push does
    expect(byId('f-rope-release').onViolation).toContain('Подчинение НЕ добавляет прохода');
    expect(ropeReleaseRate(YIELDS)).toBeLessThan(pushReleaseRate(YIELDS));
  });
});

describe('Ф46 справочник ↔ движок: финансы операций', () => {
  it('f-irr: корни NPV(r) = 0, их не больше числа смен знака ↔ irrAll()/signChanges()', () => {
    const f = byId('f-irr');
    expect(f.formula).toContain('NPV(r) = Σ_t CF_t/(1+r)ᵗ');

    const multi = [-100, 230, -132];
    const roots = irrAll(multi);
    expect(roots.length).toBeGreaterThan(1);
    expect(roots.length).toBeLessThanOrEqual(signChanges(multi));
    for (const r of roots) expect(npv(r, multi), `корень ${r}`).toBeCloseTo(0, 6);
    // conditions: one sign change — one root
    expect(f.conditions).toContain('Один знакоперемен — один корень');
    const single = [-10_000, 20_000];
    expect(signChanges(single)).toBe(1);
    expect(irrAll(single)).toHaveLength(1);
    // onViolation: there may also be NO root at all
    expect(f.onViolation).toContain('или ни одного');
    expect(irrAll([100, 200, 300])).toHaveLength(0);
  });

  it('f-annuity-eac: AF = (1 − (1+r)⁻ⁿ)/r, EAC = PV/AF ↔ annuityFactor()/assetEac()', () => {
    const f = byId('f-annuity-eac');
    expect(f.formula).toContain('AF(r,n) = (1 − (1+r)⁻ⁿ)/r');
    expect(f.formula).toContain('EAC = PV затрат/AF(r,n)');
    expect(f.formula).toContain('capex + opex·AF − salvage·(1+r)⁻ⁿ');

    const r = 0.1;
    for (const n of [1, 3, 5, 10]) {
      expect(annuityFactor(r, n), `n=${n}`).toBeCloseTo((1 - Math.pow(1 + r, -n)) / r, 12);
    }
    expect(annuityFactor(0, 7)).toBeCloseTo(7, 12); // degenerate rate

    const asset = { name: 'A', capex: 100_000, opexPerPeriod: 10_000, life: 3, salvage: 20_000 };
    const res = assetEac(asset, r);
    const af = annuityFactor(r, asset.life);
    expect(res.pvCost).toBeCloseTo(asset.capex + asset.opexPerPeriod * af - asset.salvage * Math.pow(1 + r, -asset.life), 8);
    expect(res.eac).toBeCloseTo(res.pvCost / af, 8);

    // onViolation: bare PV favours the short-lived option, EAC reverses the conclusion
    expect(f.onViolation).toContain('короткоживущий вариант');
    const short = assetEac({ name: 'A', capex: 100_000, opexPerPeriod: 10_000, life: 3 }, r);
    const long = assetEac({ name: 'B', capex: 140_000, opexPerPeriod: 8_000, life: 5 }, r);
    expect(short.pvCost).toBeLessThan(long.pvCost); // by PV the short one is "cheaper"…
    expect(short.eac).toBeGreaterThan(long.eac);    // …while by EAC the long one is
  });

  it('f-payback: пересечение нуля с линейной интерполяцией ↔ cashFlowPayback()', () => {
    const f = byId('f-payback');
    expect(f.formula).toContain('|cum_{t−1}|/(cum_t − cum_{t−1})');
    expect(f.formula).toContain('Σ_{k≤t} CF_k/(1+r)ᵏ');

    const flows = [-2000, 500, 500, 5000];
    const res = cashFlowPayback(flows);
    expect(res.kind).toBe('periods');
    // independent recomputation by the card string
    const cum: number[] = [];
    flows.reduce((s, cf) => { const v = s + cf; cum.push(v); return v; }, 0);
    const t = cum.findIndex((v) => v >= 0);
    expect(res.periods).toBeCloseTo(t - 1 + -cum[t - 1]! / (cum[t]! - cum[t - 1]!), 10);
    // discounted payback is longer than simple payback — otherwise the rate plays no part
    const disc = cashFlowPayback(flows, 0.1);
    expect(disc.periods).toBeGreaterThan(res.periods);
    // conditions: never paying back is a separate outcome
    expect(cashFlowPayback([-1000, 100, 100]).kind).toBe('never');
  });

  it('f-ccc: CCC = DIO + DSO − DPO с РАЗНЫМИ знаменателями ↔ cashConversionCycle()', () => {
    const f = byId('f-ccc');
    expect(f.formula).toContain('CCC = DIO + DSO − DPO');
    expect(f.formula).toContain('DIO = Запасы/COGS·дней');
    expect(f.formula).toContain('DSO = Дебиторка/Выручка·дней');
    expect(f.formula).toContain('DPO = Кредиторка/COGS·дней');

    const inp = { inventory: 200, cogs: 1460, receivables: 150, revenue: 3650, payables: 100 };
    const r = cashConversionCycle(inp);
    expect(r.dio).toBeCloseTo((inp.inventory / inp.cogs) * 365, 9);
    expect(r.dso).toBeCloseTo((inp.receivables / inp.revenue) * 365, 9);
    expect(r.dpo).toBeCloseTo((inp.payables / inp.cogs) * 365, 9);
    expect(r.ccc).toBeCloseTo(r.dio + r.dso - r.dpo, 12);
    // onViolation: a single denominator "revenue for everything" understates days of inventory
    expect(f.onViolation).toContain('занижает дни запаса');
    expect((inp.inventory / inp.revenue) * 365).toBeLessThan(r.dio);
    // and a negative CCC is legitimate
    expect(cashConversionCycle({ ...inp, payables: 400 }).ccc).toBeLessThan(0);
  });

  it('f-tdabc-rate: ставка на ПРАКТИЧЕСКУЮ мощность, простой отдельной строкой ↔ tdabcReport()', () => {
    const f = byId('f-tdabc-rate');
    expect(f.formula).toContain('ставка = затраты на ресурс/практическая мощность');
    expect(f.formula).toContain('(практическая мощность − потреблённая)·ставка');

    const [cost, practical] = [560_000, 700_000];
    expect(capacityCostRate(cost, practical)).toBeCloseTo(cost / practical, 12);
    const rep = tdabcReport(cost, practical, [
      { name: 'a', unitTime: 40, quantity: 9800 },
      { name: 'b', unitTime: 220, quantity: 280 },
      { name: 'c', unitTime: 250, quantity: 500 },
    ]);
    const rate = cost / practical;
    const used = 40 * 9800 + 220 * 280 + 250 * 500;
    expect(rep.usedMinutes).toBeCloseTo(used, 9);
    expect(rep.usedCost).toBeCloseTo(used * rate, 6);
    expect(rep.unusedCost).toBeCloseTo((practical - used) * rate, 6);
    // balance: work + idle = all costs (idle is NOT smeared)
    expect(rep.usedCost + rep.unusedCost).toBeCloseTo(cost, 6);

    // onViolation: a rate based on CONSUMED time would grow as utilization falls
    expect(f.onViolation).toContain('ставка растёт при падении загрузки');
    expect(cost / used).toBeGreaterThan(rate);
  });

  it('f-rework-multiplier: 1/(1−p) и надбавка p/(1−p) ↔ reworkLoopCost()', () => {
    const f = byId('f-rework-multiplier');
    expect(f.formula).toContain('= 1/(1−p)');
    expect(f.formula).toContain('t·ставка·p/(1−p)');

    const [t, rate] = [10, 0.8];
    for (const p of [0, 0.2, 0.5, 0.9]) {
      const r = reworkLoopCost(t, rate, p);
      expect(r.expectedVisits, `p=${p}`).toBeCloseTo(1 / (1 - p), 10);
      expect(r.reworkPremium, `p=${p}`).toBeCloseTo(t * rate * (p / (1 - p)), 9);
    }
    // onViolation: explodes near one — the growth is non-linear
    expect(f.onViolation).toContain('взрывается у единицы');
    expect(reworkLoopCost(t, rate, 0.9).expectedVisits / reworkLoopCost(t, rate, 0.45).expectedVisits)
      .toBeGreaterThan(2); // doubling p gives MORE than double the passes
  });

  it('f-frozen-capital: WIP = λ·W, заморожено = v·λ·W ↔ frozenCapital()/capitalRelease()', () => {
    const f = byId('f-frozen-capital').formula;
    expect(f).toContain('WIP = λ·W');
    expect(f).toContain('заморожено = v·λ·W');
    expect(f).toContain('v·λ·(W_до − W_после)');

    const [v, lambda, w] = [120, 50, 40];
    const fc = frozenCapital(v, lambda, w, 0.001);
    expect(fc.wip).toBeCloseTo(lambda * w, 12);
    expect(fc.frozen).toBeCloseTo(v * lambda * w, 9);
    expect(fc.holdingCostRate).toBeCloseTo(0.001 * v * lambda * w, 9);
    const rel = capitalRelease(v, lambda, w, 20);
    expect(rel.oneTime).toBeCloseTo(v * lambda * (w - 20), 9);
  });
});

describe('Ф46 справочник ↔ движок: стыки дисциплин', () => {
  it('f-variability-wait-ratio: отношение ожиданий НЕ зависит от загрузки ↔ kingmanWq()', () => {
    const f = byId('f-variability-wait-ratio');
    expect(f.formula).toContain('Wq_после/Wq_до = (Ca² + Cs²_после)/(Ca² + Cs²_до)');

    const [ca2, before, after] = [1, 1, 2.25]; // service cv 1.0 → 1.5
    const expected = (ca2 + after) / (ca2 + before);
    // THE MAIN POINT: the same ratio at DIFFERENT utilizations
    for (const rho of [0.5, 0.8, 0.95]) {
      const tau = 1;
      /*
       * Argument order: kingmanWq(ρ, Ca², Cs², τ). The first version of this test
       * called it as (λ, τ, Ca², Cs²), so the "after" SCV landed in the service
       * time — the ratio came out 2.25 instead of 1.625, and the formula card looked
       * guilty. tsc does not catch this: all four arguments are numbers, so swapping
       * them violates no types.
       */
      const wqBefore = kingmanWq(rho, ca2, before, tau);
      const wqAfter = kingmanWq(rho, ca2, after, tau);
      expect(wqAfter / wqBefore, `ρ=${rho}`).toBeCloseTo(expected, 9);
    }
    // conditions: the utilization and service-time factors cancel out
    expect(f.conditions).toContain('НЕ зависит от загрузки ρ');
    // onViolation: while the ABSOLUTE increase in waiting depends on utilization very much
    expect(f.onViolation).toContain('а ДЕНЬГИ зависят');
    /*
     * The same place once had the wrong argument order too:
     * `kingmanWq(rho, 1, ca2, after)` put the "after" SCV into τ and took Cs²
     * equal to Ca². The difference still grew with ρ, so the test was green FOR
     * THE WRONG REASON — exactly the case where a green test is worse than a
     * missing one. Correct: ONLY Cs² changes, τ is fixed.
     */
    const dAt = (rho: number) => kingmanWq(rho, ca2, after, 1) - kingmanWq(rho, ca2, before, 1);
    // ρ/(1−ρ) at 0.95 versus 0.5 gives exactly a 19-fold growth of the absolute difference
    expect(dAt(0.95) / dAt(0.5)).toBeCloseTo((0.95 / 0.05) / (0.5 / 0.5), 9);
    expect(dAt(0.95) / dAt(0.5)).toBeGreaterThan(5);
  });
});

/**
 * THE "numeric claim ↔ engine" LOCK.
 *
 * The `REF_NUMERIC_CLAIMS` registry (packages/tasks) declares a confirmation
 * route for every number in the reference. The `engine` route means "checked by
 * calling an @ops/analytic function" — and that obligation is FULFILLED here:
 * every such claim must have a checker, and it must pass. Writing "engine" in
 * the registry and checking nothing is not possible: the test fails on a
 * missing checker.
 *
 * Checker keys are normalized (whitespace removed): "6 210" in the card is
 * typed with a thousands-separator space, and the key match must not depend on
 * which kind of space that is.
 */
const normKey = (k: string): string => k.replace(/[\s\u00A0]/g, '');

/** DPMO table: the engine must reproduce every cell of the card. */
const dpmoCell = (sigma: number, expected: number, tol: number) => () => {
  expect(Math.abs(dpmoFromSigma(sigma) - expected), `DPMO при ${sigma}σ`).toBeLessThanOrEqual(tol);
};
/** Yield of the same table: 100 − DPMO/10⁴ — a recomputation, not a second read. */
const yieldCell = (sigma: number, expectedPct: number, tol: number) => () => {
  const y = 100 - dpmoFromSigma(sigma) / 1e4;
  expect(Math.abs(y - expectedPct), `yield при ${sigma}σ`).toBeLessThanOrEqual(tol);
};
/** "95% service" is ambiguous: CSL = 95% and fill rate on the same data are different numbers. */
const serviceAmbiguity = () => {
  const z = 1.6448536269514722; // z(95%)
  expect(normCdf(z)).toBeCloseTo(0.95, 9);
  const sigma = sigmaDDLT(2, 500, 2500, 0);
  const ss = z * sigma;
  expect(cycleServiceLevel(z)).toBeCloseTo(0.95, 9);
  const fill = fillRate(ss, sigma, 10_000);
  // with the same safety stock the share of demand covered is FAR above 95% —
  // which is exactly why the requirement "95% service" without naming the metric is underspecified
  expect(fill).toBeGreaterThan(0.99);
  expect(fill - cycleServiceLevel(z)).toBeGreaterThan(0.04);
};

const ENGINE_CHECKS: Record<string, () => void> = {
  'f-newsvendor-fractile|conditions|0.5': () => {
    expect(criticalFractile(5, 5)).toBeCloseTo(0.5, 12);
  },
  // DPMO↔σ table with a 1.5σ shift (the formula card and the metric card)
  'f-dpmo-sigma|conditions|3.4': dpmoCell(6, 3.4, 0.05),
  'f-dpmo-sigma|conditions|233': dpmoCell(5, 233, 1),
  'f-dpmo-sigma|conditions|6210': dpmoCell(4, 6210, 1),
  'f-dpmo-sigma|conditions|66807': dpmoCell(3, 66807, 10),
  'f-dpmo-sigma|conditions|99.99966%': yieldCell(6, 99.99966, 0.00001),
  'f-dpmo-sigma|onViolation|3.4': dpmoCell(6, 3.4, 0.05),
  'f-dpmo-sigma|onViolation|0.002': () => {
    expect(dpmoFromSigma(6, 0)).toBeCloseTo(0.002, 3);
  },
  'm-sigma-level|formula|3.4': dpmoCell(6, 3.4, 0.05),
  'm-sigma-level|formula|233': dpmoCell(5, 233, 1),
  'm-sigma-level|formula|6210': dpmoCell(4, 6210, 1),
  'm-sigma-level|formula|66807': dpmoCell(3, 66807, 10),
  'm-sigma-level|formula|99.99966%': yieldCell(6, 99.99966, 0.00001),
  'm-sigma-level|formula|99.977%': yieldCell(5, 99.977, 0.005),
  'm-sigma-level|formula|99.38%': yieldCell(4, 99.38, 0.005),
  'm-sigma-level|formula|93.32%': yieldCell(3, 93.32, 0.005),
  'm-sigma-level|trap|3.4': dpmoCell(6, 3.4, 0.05),
  'm-sigma-level|trap|0.002': () => {
    expect(dpmoFromSigma(6, 0)).toBeCloseTo(0.002, 3);
  },
  // "95% service" — one requirement, two different stock levels
  'f-service-levels|conditions|95%': serviceAmbiguity,
  'm-cycle-service-level|trap|95%': serviceAmbiguity,
  's-service-95-but-complaints|symptom|95%': serviceAmbiguity,
  's-service-95-but-complaints|hint|95%': serviceAmbiguity,
  // money range on findings — the engine's confidenceIntervalT; the level must be EXACTLY 95%
  't-findings-money|definition|95%': () => {
    const xs = Array.from({ length: 4000 }, (_, i) => (i * 7919) % 1000 / 1000);
    const ci = confidenceIntervalT(xs);
    expect((ci.hi - ci.lo) / 2 / seMean(xs)).toBeCloseTo(1.96, 1); // large sample: t → z(0.975)
    expect(tCritical95(4)).toBeCloseTo(2.776, 2); // small sample: t(0.975) with 4 degrees of freedom
  },
};

describe('Ф46 замок: числа реестра, объявленные как сверенные с движком', () => {
  const engineClaims = REF_NUMERIC_CLAIMS.filter((c) => c.route === 'engine');

  it('у КАЖДОГО engine-утверждения есть чекер (нет чекера — нет права писать «engine»)', () => {
    const noCheck = engineClaims.filter((c) => !ENGINE_CHECKS[normKey(claimKey(c))]).map(claimKey);
    expect(noCheck, `engine-утверждения без сверки с движком: ${noCheck.join(', ')}`).toEqual([]);
    expect(engineClaims.length, 'замер Ф46: 22 числа сверены движком; С4 (06.11): +95% вилки денег').toBe(23);
  });

  it('в наборе чекеров нет лишних (реестр и тест не разъезжаются)', () => {
    const keys = new Set(engineClaims.map((c) => normKey(claimKey(c))));
    const extra = Object.keys(ENGINE_CHECKS).filter((k) => !keys.has(k));
    expect(extra, `чекеры без записи в реестре: ${extra.join(', ')}`).toEqual([]);
  });

  for (const c of REF_NUMERIC_CLAIMS.filter((x) => x.route === 'engine')) {
    it(`${c.cardId} · ${c.field} · «${c.token}» ↔ движок`, () => {
      const check = ENGINE_CHECKS[normKey(claimKey(c))];
      expect(check, `нет чекера для ${claimKey(c)}`).toBeTruthy();
      check!();
    });
  }
});
