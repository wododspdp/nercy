import { describe, it, expect } from 'vitest';
import { replicate } from '@ops/core';
import { optimalStaffing } from '@ops/analytic';
import {
  evaluateEconomics,
  buildCostCurve,
  costBreakdown,
  DEFAULT_ECONOMICS,
  MAX_LOSS_SHARE,
  specWarnings,
  degradationWarning,
  money,
  type EconomicsSpec,
} from './economics.js';
import { toNetworkCfg, SANDBOX_SINK, type SandboxNet } from './sandbox.js';

const RUN = { seed: 20260728, R: 5, warmup: 1_000, horizon: 8_000 };
const runOne = (net: SandboxNet) => replicate(toNetworkCfg(net), RUN);

/** One node, λ=2.4, τ=1 → offered load R=2.4 erlangs: the interesting range is c=3..8. */
const net: SandboxNet = {
  source: { lambda: 2.4, cv: 1 },
  stations: [{ id: 'S1', serviceMean: 1, serviceCv: 1, servers: 3, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
};

/**
 * ALL cost items are non-zero: with the previous SPEC three of the five prices were zero,
 * and whole branches of the calculation did not execute — 12 mutations out of 20 went unnoticed.
 *
 */
const SPEC: EconomicsSpec = {
  ...DEFAULT_ECONOMICS,
  costPerServer: 1,
  costOfDelayPerUnitTime: 0.8,
  revenuePerUnit: 6,
  slaBreachPenalty: 2,
  sloLeadTime: 6,
  costPerVisit: 0.3,
  costPerBufferSlot: 0.05,
  lostPenalty: 6,
};

describe('Ф24: деньги считаются честно', () => {
  const reps = runOne(net);
  const e = evaluateEconomics(net, reps, SPEC);

  it('затраты складываются из своих частей без остатка', () => {
    expect(e.serverCost + e.bufferCost + e.delayCost + e.visitCost + e.penaltyCost + e.lossCost).toBeCloseTo(e.totalCost, 9);
    expect(e.profit).toBeCloseTo(e.revenue - e.totalCost, 9);
    const parts = costBreakdown(e);
    expect(parts.reduce((a, p) => a + p.share, 0)).toBeCloseTo(1, 9);
  });

  it('каждая статья разбивки несёт СВОЁ число и ни одна не потеряна', () => {
    // the mutants "swap the labels" and "drop the buffers row" survived:
    // only the sum of shares was checked
    const parts = costBreakdown(e);
    const byLabel = new Map(parts.map((p) => [p.label, p.value]));
    // "servers" → payroll (rate × paid time by shifts)
    expect(byLabel.get('ФОТ (люди по сменам)')).toBeCloseTo(e.serverCost, 9);
    expect(byLabel.get('буферы')).toBeCloseTo(e.bufferCost, 9);
    expect(byLabel.get('время в системе')).toBeCloseTo(e.delayCost, 9);
    expect(byLabel.get('визиты')).toBeCloseTo(e.visitCost, 9);
    expect(byLabel.get('штрафы SLA')).toBeCloseTo(e.penaltyCost, 9);
    // "losses" is a single number (e.losses); the breakdown row is only the penalty on top of revenue
    expect(byLabel.get('штраф за потерю (сверх выручки)')).toBeCloseTo(e.lossCost, 9);
    expect(byLabel.has('потери')).toBe(false);
    expect(parts).toHaveLength(6);
  });

  it('визиты и буферы стоят своих денег (мутация цены обязана ловиться)', () => {
    // the mutants "visitCost × 1000" and "bufferCost × 7" survived: both prices were 0
    const visits = reps.reduce((a, r) => a + r.stations.reduce((s, st) => s + st.served, 0), 0) / reps.length;
    expect(e.visitCost).toBeCloseTo(SPEC.costPerVisit * visits, 6);
    expect(e.visitCost).toBeGreaterThan(0);
    const capped: SandboxNet = {
      ...net,
      stations: [{ ...net.stations[0]!, inputCap: 8 }],
    };
    const eCap = evaluateEconomics(capped, runOne(capped), SPEC);
    expect(eCap.bufferCost).toBeCloseTo(8 * SPEC.costPerBufferSlot * (RUN.horizon - RUN.warmup), 6);
  });

  it('штраф берётся ровно с опоздавших, а не с кого попало', () => {
    // the mutants "invert the comparison" and "+1000 breaches" survived: the penalty was 0
    const late = reps.reduce((a, r) => a + r.leadTimes.filter((lt) => lt > SPEC.sloLeadTime).length, 0) / reps.length;
    const lost = reps.reduce((a, r) => a + r.dropped + r.dlqCount, 0) / reps.length;
    expect(e.penaltyCost).toBeCloseTo(SPEC.slaBreachPenalty * (late + lost), 6);
    expect(late).toBeGreaterThan(0); // this network does have breaches — the branch is live
    expect(e.breachShare).toBeGreaterThan(0);
    expect(e.breachShare).toBeLessThan(1);
  });

  it('деньги подписаны деньгами, и знак не теряется', () => {
    // the mutation "$ → RUB" survived: the format was asserted nowhere.
    // The ru-RU thousands separator is a NON-BREAKING space (U+00A0), so
    // comparing with an ordinary space is wrong: the strings look the same and are not equal
    const norm = (s: string): string => s.replace(/ /g, ' ');
    expect(norm(money(41041))).toBe('$41 041');
    expect(norm(money(-75785))).toBe('−$75 785');
    expect(money(0)).toBe('$0');
    expect(money(NaN)).toBe('—');
    expect(money(Infinity)).toBe('—');
    expect(money(12)).toContain('$');
  });

  it('серверы стоят за ВРЕМЯ, а не за прогон', () => {
    // 3 servers × 1 per unit of time × window 7000
    expect(e.serverCost).toBeCloseTo(3 * 1 * (RUN.horizon - RUN.warmup), 6);
  });

  it('ожидание считается по ВСЕМ заявкам в системе, включая застрявших', () => {
    // delayCost = costOfDelay · Lsystem · window; compared with the engine directly
    const window = RUN.horizon - RUN.warmup;
    const meanL = reps.reduce((a, r) => a + r.Lsystem, 0) / reps.length;
    expect(e.delayCost).toBeCloseTo(SPEC.costOfDelayPerUnitTime * meanL * window, 6);
    // and this is NOT the same as the sum of completed waits: that one is smaller
    const finishedWait = reps.reduce((a, r) => a + r.stations.reduce((s, st) => s + st.delayContribution, 0), 0) / reps.length;
    expect(meanL * window).toBeGreaterThan(finishedWait);
  });
});

describe('Ф24 БЛОКИРУЮЩИЙ анти-гейминг: деградация не должна выигрывать', () => {
  it('сеть, которая никого не обслуживает, проигрывает рабочей по прибыли', () => {
    /**
     * The cheapest way "not to pay for waiting" is not to admit jobs at all.
     * The term `revenuePerUnit × completed` must make such a strategy loss-making,
     * otherwise the economic mode turns into a competition in dropping jobs.
     *
     */
    const dead: SandboxNet = {
      source: { lambda: 2.4, cv: 1 },
      stations: [{ id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, inputCap: 0, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
    };
    const working: SandboxNet = { ...net, stations: [{ ...net.stations[0]!, servers: 4 }] };

    const eDead = evaluateEconomics(dead, runOne(dead), SPEC);
    const eWork = evaluateEconomics(working, runOne(working), SPEC);

    // losses are now part of COSTS, so the "dead" one is more expensive by both measures:
    // measured — profit −75 785 against +51 976, costs 106 082 against 48 451
    expect(eDead.profit).toBeLessThan(eWork.profit);
    expect(eDead.totalCost).toBeGreaterThan(eWork.totalCost);
    expect(eDead.lost).toBeGreaterThan(0); // and its losses are visible as a separate row
    expect(eDead.lostRevenue).toBeGreaterThan(0);
    expect(eDead.lossCost).toBeGreaterThan(0);
  });

  it('🔴 ронять заявки НЕ выгоднее, чем опаздывать (штраф выше выручки)', () => {
    /**
     * A cheat: the penalty was charged only on COMPLETED jobs, so with a penalty of
     * 30 and revenue of 10 a configuration choking the entry gave +58 135 against −54 444
     * for the honest one. Now a lost job also counts as a broken promise,
     * plus a separate penalty for the loss.
     */
    const harsh: EconomicsSpec = { ...SPEC, slaBreachPenalty: 30, revenuePerUnit: 10, sloLeadTime: 5, lostPenalty: 10 };
    const honest: SandboxNet = { ...net, stations: [{ ...net.stations[0]!, servers: 3 }] };
    const choking: SandboxNet = { ...net, stations: [{ ...net.stations[0]!, servers: 3, inputCap: 1 }] };
    const eHonest = evaluateEconomics(honest, runOne(honest), harsh);
    const eChoke = evaluateEconomics(choking, runOne(choking), harsh);
    expect(eChoke.lost).toBeGreaterThan(100); // choking really loses jobs
    expect(eChoke.profit).toBeLessThan(eHonest.profit); // and it is NOT profitable
    // measured: the honest one +81 288 against −1 597 for the choking one
  });

  it('🔴 на ДЕФОЛТНЫХ ценах душение вход не выигрывает ни в одной известной точке', () => {
    /**
     * A scan found 17 configurations at default prices where losing jobs was more profitable
     * and `specWarnings` stayed silent (it measured the median while the system pays by the tail). Here is
     * a lock on specific points from that scan.
     */
    const mk = (lambda: number, servers: number, inputCap?: number): SandboxNet => ({
      source: { lambda, cv: 1 },
      stations: [{ id: 'S1', serviceMean: 1, serviceCv: 1, servers, ...(inputCap !== undefined ? { inputCap } : {}), out: [{ to: SANDBOX_SINK, prob: 1 }] }],
    });
    for (const [lambda, c, cap] of [[3.5, 4, 3], [4.5, 5, 5], [2.4, 3, 5]] as const) {
      const honest = mk(lambda, c);
      const choke = mk(lambda, c, cap);
      const eH = evaluateEconomics(honest, runOne(honest), DEFAULT_ECONOMICS);
      const eC = evaluateEconomics(choke, runOne(choke), DEFAULT_ECONOMICS);
      expect(eC.lost).toBeGreaterThan(0); // the configuration really loses jobs
      expect(eC.profit).toBeLessThan(eH.profit); // and loses to the honest one
    }
  });

  it('гард по потерям стоит и на РЕКОМЕНДАЦИИ, а не только на «минимуме под SLO»', () => {
    // mostProfitable used to be chosen among all points, and the trainer recommended
    // a configuration violating its own loss threshold
    const capped: SandboxNet = { ...net, stations: [{ ...net.stations[0]!, inputCap: 1 }] };
    const c = buildCostCurve(capped, 'S1', [3, 4, 5, 6, 7], SPEC, runOne);
    const warn = degradationWarning(c);
    if (c.mostProfitable!.lossShare > MAX_LOSS_SHARE) {
      expect(warn).not.toBeNull();
      expect(warn!).toMatch(/ТЕРЯЕТ/);
      expect(warn!).toMatch(/цену потери/);
    } else {
      expect(warn).toBeNull();
    }
  });

  it('предупреждение о ценах меряет ХВОСТ, а не медиану', () => {
    // at p50=1.5 the guard stayed silent although tail jobs cost several times more
    const spec: EconomicsSpec = { ...DEFAULT_ECONOMICS, lostPenalty: 5, revenuePerUnit: 5, slaBreachPenalty: 0 };
    expect(specWarnings(spec, { meanLeadTime: 1.5, anyMeetsSlo: true })).toHaveLength(0);
    const byTail = specWarnings(spec, { meanLeadTime: 1.5, anyMeetsSlo: true, tailLeadTime: 8 });
    expect(byTail.join(' ')).toMatch(/ронять заявку/);
  });

  it('режим, где ронять рационально, не скрывается — он ОБЪЯВЛЯЕТСЯ', () => {
    /**
     * An honest limit of the model. With an unreachable promise (slo=2 at an actual
     * time in system ≈5) and a cheap loss, choking really is more profitable:
     * measured −49 105 against −65 994. This is not a defect — it happens in life too
     * (overbooking). Silence would be the defect, so such prices are flagged.
     */
    const impossible: EconomicsSpec = { ...SPEC, slaBreachPenalty: 30, revenuePerUnit: 10, sloLeadTime: 2, lostPenalty: 10 };
    const warnings = specWarnings(impossible, { meanLeadTime: 5, anyMeetsSlo: false });
    expect(warnings.length).toBeGreaterThan(0);
    expect(warnings.join(' ')).toMatch(/недостижимо/);

    // and with healthy prices there are no warnings
    expect(specWarnings(SPEC, { meanLeadTime: 3, anyMeetsSlo: true })).toHaveLength(0);
  });

  it('предупреждение о дешёвой потере срабатывает по ценам, а не по сети', () => {
    const cheapLoss: EconomicsSpec = { ...SPEC, lostPenalty: 0, slaBreachPenalty: 0, revenuePerUnit: 1, costOfDelayPerUnitTime: 5 };
    const w = specWarnings(cheapLoss, { meanLeadTime: 4, anyMeetsSlo: true });
    expect(w.join(' ')).toMatch(/ронять заявку/);
  });

  it('🔴 при дорогом ожидании «не пускать» тоже не выигрывает', () => {
    // a second cheat: delay 5 / revenue 1 → the best was inputCap=0, c=1,
    // which lost 13 374 of 18 424 jobs
    const cruel: EconomicsSpec = { ...SPEC, costOfDelayPerUnitTime: 5, revenuePerUnit: 1, slaBreachPenalty: 0, lostPenalty: 25 };
    const honest: SandboxNet = { ...net, stations: [{ ...net.stations[0]!, servers: 4 }] };
    const choking: SandboxNet = { ...net, stations: [{ ...net.stations[0]!, servers: 1, inputCap: 0 }] };
    const eHonest = evaluateEconomics(honest, runOne(honest), cruel);
    const eChoke = evaluateEconomics(choking, runOne(choking), cruel);
    expect(eChoke.lost).toBeGreaterThan(1000);
    expect(eChoke.profit).toBeLessThan(eHonest.profit);
  });

  it('потери не растворяются: доехавшие и потерянные считаются раздельно', () => {
    const lossy: SandboxNet = {
      source: { lambda: 2.4, cv: 1 },
      stations: [{ id: 'S1', serviceMean: 1, serviceCv: 1, servers: 2, inputCap: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
    };
    const reps = runOne(lossy);
    const e = evaluateEconomics(lossy, reps, SPEC);
    expect(e.lost).toBeGreaterThan(0);
    expect(e.revenue).toBeCloseTo(SPEC.revenuePerUnit * e.served, 6);
    expect(e.lostRevenue).toBeCloseTo(SPEC.revenuePerUnit * e.lost, 6);
  });
});

describe('Ф24 DoD: деньги меняют ответ, иначе фаза бессмысленна', () => {
  const curve = buildCostCurve(net, 'S1', [3, 4, 5, 6, 7, 8], SPEC, runOne);

  it('кривая имеет ВНУТРЕННИЙ минимум прибыли-максимума, а не край', () => {
    expect(curve.points).toHaveLength(6);
    const best = curve.mostProfitable!;
    expect(best.servers).toBeGreaterThan(3); // not the leftmost
    expect(best.servers).toBeLessThan(8); // and not the rightmost
  });

  it('🔴 оптимум по деньгам НЕ совпадает с «минимум серверов, лишь бы SLO»', () => {
    // this is the point of the economics mode: if they coincided, economics added no decision
    expect(curve.minServersMeetingSlo).not.toBeNull();
    expect(curve.moneyChangesAnswer).toBe(true);
    expect(curve.mostProfitable!.servers).not.toBe(curve.minServersMeetingSlo!.servers);
  });

  it('🔴 вывод «деньги меняют ответ» УСТОЙЧИВ к сиду, а не артефакт одного прогона', () => {
    /**
     * At the previous default prices the gap was 0.4% while the spread
     * of the same quantity over 12 seeds was −0.10% to +0.56%; on seed=7 the verdict
     * flipped. Now the conclusion must hold on DIFFERENT seeds.
     */
    for (const seed of [42, 7, 999, 2024]) {
      const c = buildCostCurve(net, 'S1', [3, 4, 5, 6, 7, 8], SPEC, (v) =>
        replicate(toNetworkCfg(v), { ...RUN, seed }),
      );
      expect(c.verdict.kind).toBe('money-wins');
      expect(c.mostProfitable!.servers).not.toBe(c.minServersMeetingSlo!.servers);
      // and the difference is significantly larger than the noise, not "a tiny bit"
      expect(c.verdict.profitGap).toBeGreaterThan(2 * c.verdict.profitGapSe);
    }
  });

  it('🔴 SE не зависит от длины свипа: лишние точки не «доказывают» значимость', () => {
    /**
     * The divisor used to be the number of CURVE POINTS instead of the number of replications, and on the
     * same data the verdict flipped — "not significant" on 2 points and
     * "money won" on 10. Adding configurations that say nothing about
     * this pair changed the conclusion.
     */
    const short = buildCostCurve(net, 'S1', [3, 4], SPEC, runOne);
    const long = buildCostCurve(net, 'S1', [3, 4, 5, 6, 7, 8, 9, 10], SPEC, runOne);
    // the compared pair is the same
    expect(long.mostProfitable!.servers).toBe(short.mostProfitable!.servers);
    expect(long.minServersMeetingSlo!.servers).toBe(short.minServersMeetingSlo!.servers);
    // so the SE must match to the last digit as well
    expect(long.verdict.profitGapSe).toBeCloseTo(short.verdict.profitGapSe, 9);
    expect(long.verdict.profitGap).toBeCloseTo(short.verdict.profitGap, 9);
    expect(long.verdict.kind).toBe(short.verdict.kind);
  });

  it('🔴 SE подчиняется закону 1/√R, а не просто «падает»', () => {
    /**
     * An earlier test was satisfied by ANY decreasing quantity — the mutation
     * "divide by the constant √2" passed it. We pin the law itself: when replications
     * quadruple, the SE must drop roughly by half.
     */
    const se = (R: number): number =>
      buildCostCurve(net, 'S1', [3, 4], SPEC, (v) => replicate(toNetworkCfg(v), { ...RUN, R })).verdict.profitGapSe;
    const se4 = se(4);
    const se16 = se(16);
    const ratio = se4 / se16;
    expect(ratio).toBeGreaterThan(1.4); // √4 = 2; the band is wide but rules out a constant
    expect(ratio).toBeLessThan(3.2);
  });

  it('🔴 SE считается по ПАРНЫМ разностям, а не по двум независимым выборкам', () => {
    /**
     * The curve points are run on THE SAME seeds, so profits correlate and
     * the paired SE differs from the independent one. The mutation "take the independent estimate"
     * passed the earlier suite — here it must go red.
     */
    const curve2 = buildCostCurve(net, 'S1', [3, 4], SPEC, runOne);
    const best = curve2.mostProfitable!;
    const minSlo = curve2.minServersMeetingSlo!;
    const n = Math.min(best.profitPerRep.length, minSlo.profitPerRep.length);
    expect(n).toBeGreaterThan(1);

    const diffs = Array.from({ length: n }, (_, i) => best.profitPerRep[i]! - minSlo.profitPerRep[i]!);
    const mean = (xs: number[]): number => xs.reduce((a, b) => a + b, 0) / xs.length;
    const sdOf = (xs: number[]): number => {
      const m = mean(xs);
      return Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / (xs.length - 1));
    };
    const paired = sdOf(diffs) / Math.sqrt(n);
    const independent = Math.sqrt((best.profitSd ** 2 + minSlo.profitSd ** 2) / n);

    expect(curve2.verdict.profitGapSe).toBeCloseTo(paired, 9);
    // and the two estimates really differ — otherwise the test distinguishes nothing
    expect(Math.abs(paired - independent) / independent).toBeGreaterThan(0.01);
  });

  it('незначимая разница называется незначимой, а не «деньги победили»', () => {
    // prices at which the optimum and the gate are almost indistinguishable: the verdict must admit it
    const flat: EconomicsSpec = { ...SPEC, costOfDelayPerUnitTime: 0.02, revenuePerUnit: 6 };
    const c = buildCostCurve(net, 'S1', [3, 4], flat, runOne);
    if (c.verdict.kind === 'money-wins') {
      expect(c.verdict.profitGap).toBeGreaterThan(2 * c.verdict.profitGapSe);
    } else {
      expect(['not-significant', 'same-answer']).toContain(c.verdict.kind);
      expect(c.verdict.text).toMatch(/не значим|одну конфигурацию/);
    }
  });

  it('🔴 «минимум под обещание» не засчитывает конфигурацию, режущую поток', () => {
    /**
     * leadP95 is computed over completed jobs, so a single server with
     * a tiny buffer "kept the promise" while dropping 68% of the flow and became
     * minServersMeetingSlo. The same cheat the challenges guard against with
     * the condition dropped=0.
     */
    const capped: SandboxNet = { ...net, stations: [{ ...net.stations[0]!, inputCap: 1 }] };
    const c = buildCostCurve(capped, 'S1', [1, 2, 3, 4, 5, 6], SPEC, runOne);
    const one = c.points.find((p) => p.servers === 1)!;
    expect(one.leadP95).toBeLessThan(SPEC.sloLeadTime); // by time it "passes"
    expect(one.lossShare).toBeGreaterThan(0.1); // but it drops the flow
    expect(one.meetsSlo).toBe(false); // and the promise is NOT credited
    expect(c.minServersMeetingSlo!.servers).toBeGreaterThan(1);
    expect(c.minServersMeetingSlo!.lossShare).toBeLessThanOrEqual(MAX_LOSS_SHARE);
  });

  it('минимум под обещание — именно МИНИМУМ (мутация «максимум» ловится)', () => {
    const meeting = curve.points.filter((p) => p.meetsSlo);
    expect(meeting.length).toBeGreaterThan(1); // there is something to choose from
    expect(curve.minServersMeetingSlo!.servers).toBe(Math.min(...meeting.map((p) => p.servers)));
  });

  it('форма кривой объяснима: слева платим ожиданием, справа — простоем', () => {
    const first = curve.points[0]!;
    const last = curve.points[curve.points.length - 1]!;
    expect(first.economics.delayCost).toBeGreaterThan(last.economics.delayCost); // waiting falls
    expect(first.economics.serverCost).toBeLessThan(last.economics.serverCost); // capacity gets more expensive
    expect(first.rho).toBeGreaterThan(last.rho);
  });

  it('DES-оптимум согласуется с аналитическим (тот же порядок, ±1 сервер)', () => {
    // anti-circularity: the closed form reaches the answer by an entirely different route
    const analytic = optimalStaffing(2.4, 1, SPEC.costPerServer, SPEC.costOfDelayPerUnitTime);
    expect(Math.abs(curve.cheapest!.servers - analytic.servers)).toBeLessThanOrEqual(1);
  });

  it('дороже ожидание — оптимум сдвигается вправо (больше серверов)', () => {
    const pricey = buildCostCurve(net, 'S1', [3, 4, 5, 6, 7, 8], { ...SPEC, costOfDelayPerUnitTime: 8 }, runOne);
    expect(pricey.mostProfitable!.servers).toBeGreaterThanOrEqual(curve.mostProfitable!.servers);
  });

  it('вырожденные входы отбиваются', () => {
    expect(() => buildCostCurve(net, 'НЕТУ', [3], SPEC, runOne)).toThrow(/нет в сети/);
    expect(() => buildCostCurve(net, 'S1', [], SPEC, runOne)).toThrow(/пустой диапазон/);
    expect(() => buildCostCurve(net, 'S1', [0], SPEC, runOne)).toThrow(/целое/);
  });
});

describe('Ф41 · ревью M-18: предупреждение о SLO называет ту величину, по которой судит', () => {
  it('судим по хвосту → в тексте хвост, а не медиана', () => {
    const w = specWarnings(DEFAULT_ECONOMICS, { meanLeadTime: 3.9, tailLeadTime: 18.2, anyMeetsSlo: false });
    const slo = w.find((x) => x.includes('недостижимо'))!;
    // this used to say "actual time in system ≈3.9" with a promise of ≤10 —
    // the warning contradicted itself and looked like a broken model
    expect(slo).toMatch(/ХВОСТА \(p95\) ≈18\.2/);
    expect(slo).toMatch(/при медиане ≈3\.9/);
    expect(slo).not.toMatch(/недостижимо ни одной конфигурацией: фактическое время в системе ≈3\.9/);
  });
});
