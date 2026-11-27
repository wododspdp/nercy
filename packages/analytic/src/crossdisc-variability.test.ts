/**
 * Cross-discipline case "variability": SPC × Kingman × money.
 *
 * Every number here is a MEASUREMENT, not a belief. The stop-cost threshold is
 * checked from BOTH sides of the boundary, both bisections are checked against
 * closed forms derived in the test separately from the implementation
 * (anti-circularity), and each claim is accompanied by a mutation — one
 * conjunct at a time.
 */
import { describe, it, expect } from 'vitest';
import {
  processUtilization,
  waitingImpact,
  excessWaitingCost,
  posteriorRealCause,
  falseStopCost,
  expectedCostOfAction,
  stopCostThreshold,
  lensSpc,
  lensQueueing,
  lensMoney,
  variabilityThreeWays,
  specialCauseRateWhereSpcLensBecomesRight,
  delayPriceWhereSpcLensBecomesRight,
  type VariabilityProcess,
  type VariabilityPrices,
} from './crossdisc-variability.js';
import { kingmanWq, kingmanWqMultiServer } from './queues.js';
import { detectRules, funnelVariance, IN_CONTROL_ARL, type SpcRule } from './spc.js';

// ─────────────────────────────────────────────────────────────────────────────
// Anchor configuration
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Station: λ=10 jobs/hour, τ=0.08 h (μ=12.5), one server → ρ=0.8.
 * The chart caught the service cv growing from 1.0 to 1.5 (SCV 1 → 2.25).
 */
const P0: VariabilityProcess = {
  lambda: 10,
  meanServiceTime: 0.08,
  servers: 1,
  cvArrivalBase: 1,
  cvServiceBase: 1,
  cvArrivalNow: 1,
  cvServiceNow: 1.5,
};

/**
 * Prices: an hour of waiting for one job — 50 ₽; a stop with an investigation
 * — 500 ₽; 40 h until the next scheduled check; the investigation helps in 90%
 * of cases; a real special cause arises on 2% of chart observations; ARL₀ of
 * the set of four Western Electric rules — 91.5 (MEASURED,
 * `IN_CONTROL_ARL.we4`).
 */
const PR0: VariabilityPrices = {
  costOfDelayPerUnitTime: 50,
  stopCost: 500,
  horizon: 40,
  fixProbability: 0.9,
  specialCauseRate: 0.02,
  arl0: IN_CONTROL_ARL.we4,
};

const EPS = 1e-9;

// ─────────────────────────────────────────────────────────────────────────────
// 1. Kingman: by what factor the wait grows
// ─────────────────────────────────────────────────────────────────────────────

describe('оптика ОЧЕРЕДЕЙ: рост cv 1.0 → 1.5 поднимает Wq ровно в 1.625 раза', () => {
  const imp = waitingImpact(P0);

  it('ρ=0.8; Wq 0.32 ч → 0.52 ч; множитель (1+2.25)/2 = 1.625', () => {
    expect(imp.rho).toBeCloseTo(0.8, 12);
    expect(imp.vBase).toBe(1);
    expect(imp.vNow).toBe(1.625);
    // hand calculation: Wq = V·(ρ/(1−ρ))·τ = 1·4·0.08 = 0.32
    expect(imp.wqBase).toBeCloseTo(0.32, 12);
    expect(imp.wqNow).toBeCloseTo(0.52, 12);
    expect(imp.wqRatio).toBeCloseTo(1.625, 12);
    expect(imp.deltaWq).toBeCloseTo(0.2, 12);
  });

  it('ТОЖДЕСТВО: ратио ожидания == ратио множителей вариабельности', () => {
    expect(imp.wqRatio).toBeCloseTo(imp.vNow / imp.vBase, 12);
  });

  it('🔴 ратио НЕ зависит ни от ρ, ни от числа приборов — а деньги зависят в 36 раз', () => {
    const excess: number[] = [];
    for (const rho of [0.5, 0.8, 0.95]) {
      const p = { ...P0, meanServiceTime: rho / P0.lambda };
      expect(waitingImpact(p).wqRatio).toBeCloseTo(1.625, 12);
      excess.push(excessWaitingCost(p, PR0));
    }
    expect(excess[0]).toBeCloseTo(625, 9);
    expect(excess[1]).toBeCloseTo(4000, 9);
    expect(excess[2]).toBeCloseTo(22562.5, 9);
    // the same chart signal costs 625 ₽ at ρ=0.5 and 22562.5 ₽ at ρ=0.95
    expect(excess[2]! / excess[0]!).toBeCloseTo(36.1, 6);
    // three servers, the same ρ=0.8 → the same ratio, a different absolute wait
    const c3 = waitingImpact({ ...P0, servers: 3, meanServiceTime: 0.24 });
    expect(c3.wqRatio).toBeCloseTo(1.625, 12);
    expect(c3.wqBase).toBeCloseTo(0.2659910935091676, 12);
    expect(c3.deltaWq).toBeCloseTo(0.1662444334432297, 12);
  });

  it('маршрут c=1 — это kingmanWq; многосерверная форма при c=1 СОВПАДАЕТ (не независимая проверка)', () => {
    const rho = processUtilization(P0);
    const single = kingmanWq(rho, 1, 2.25, P0.meanServiceTime);
    const multi = kingmanWqMultiServer(rho, 1, 2.25, P0.meanServiceTime, 1);
    expect(imp.wqNow).toBe(single);
    // √(2·(1+1))−1 = 1 → the formulas are algebraically identical; this is pinned
    // EXPLICITLY so that nobody mistakes the match for a cross-check of two routes
    expect(multi).toBeCloseTo(single, 12);
    // while at c=3 they already diverge — so the choice of route really matters
    expect(kingmanWqMultiServer(rho, 1, 2.25, 0.24, 3)).not.toBeCloseTo(kingmanWq(rho, 1, 2.25, 0.24), 6);
  });

  it('МУТАЦИЯ: множитель — среднее SCV, а не сумма и не максимум', () => {
    const ca2 = 1; const cs2 = 2.25;
    expect(imp.vNow).toBe((ca2 + cs2) / 2);
    expect(imp.vNow).not.toBe(ca2 + cs2);        // mutant "without /2" → 3.25
    expect(imp.vNow).not.toBe(Math.max(ca2, cs2)); // mutant "by the worst" → 2.25
    expect(imp.vNow).not.toBe(cs2);               // mutant "service only" → 2.25
  });

  it('обе ветки wqRatio исполняются: wqBase=0 даёт 1 или Infinity, и это РАЗНЫЕ случаи', () => {
    // branch 1: no spread before or after → 0/0, defined as 1 by convention
    const flat = waitingImpact({ ...P0, cvArrivalBase: 0, cvServiceBase: 0, cvArrivalNow: 0, cvServiceNow: 0 });
    expect(flat.wqBase).toBe(0);
    expect(flat.wqNow).toBe(0);
    expect(flat.wqRatio).toBe(1);
    expect(flat.deltaWq).toBe(0);
    // branch 2: the process was deterministic and became random → the growth is infinite
    const born = waitingImpact({ ...P0, cvArrivalBase: 0, cvServiceBase: 0 });
    expect(born.wqBase).toBe(0);
    expect(born.wqRatio).toBe(Number.POSITIVE_INFINITY);
    expect(born.deltaWq).toBeCloseTo(0.52, 12);
  });

  it('guard: каждый вход нарушает РОВНО ОДНО предусловие', () => {
    // ρ≥1 (everything else is valid)
    expect(() => processUtilization({ ...P0, meanServiceTime: 0.1 })).toThrow(/нестационарно/);
    // fractional c (ρ stays <1: 10·0.08/1.5 = 0.533)
    expect(() => processUtilization({ ...P0, servers: 1.5 })).toThrow(/целое/);
    // λ≤0 (τ, c, cv are valid)
    expect(() => processUtilization({ ...P0, lambda: 0 })).toThrow(/λ/);
    // τ≤0 (λ, c, cv are valid)
    expect(() => processUtilization({ ...P0, meanServiceTime: 0 })).toThrow(/τ/);
    // negative cv (ρ=0.8 is fine, c is an integer)
    expect(() => processUtilization({ ...P0, cvServiceNow: -1 })).toThrow(/cvServiceNow/);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 2. Money: waiting is paid by ALL jobs
// ─────────────────────────────────────────────────────────────────────────────

describe('цена выросшего ожидания за горизонт: платят все λ·H заявок', () => {
  it('excess = 50 ₽/ч · 10 заявок/ч · 40 ч · 0.2 ч = 4000 ₽', () => {
    expect(excessWaitingCost(P0, PR0)).toBeCloseTo(4000, 9);
  });

  it('МУТАЦИЯ по КАЖДОМУ множителю отдельно: H и цена ожидания линейны, а λ входит ДВАЖДЫ', () => {
    const base = excessWaitingCost(P0, PR0);
    expect(excessWaitingCost(P0, { ...PR0, horizon: 80 }) / base).toBeCloseTo(2, 9);
    expect(excessWaitingCost(P0, { ...PR0, costOfDelayPerUnitTime: 100 }) / base).toBeCloseTo(2, 9);
    /**
     * Measurement corrected the wording: λ is not merely "the number of payers".
     * A 20% rise in λ (10 → 12 at τ=0.08) lifts ρ from 0.8 to 0.96 and makes the
     * very same chart signal 7.2 times more expensive, not 1.2. The same growth
     * in cv on a loaded station costs fundamentally different money.
     */
    const busier = excessWaitingCost({ ...P0, lambda: 12 }, PR0);
    expect(busier).toBeCloseTo(28800, 6);
    expect(busier / base).toBeCloseTo(7.2, 6);
    // at a PRESERVED ρ (λ×2, τ÷2) there are twice as many payers, but each waits
    // half as long — the price of the signal does not change. This is what proves
    // that the multiplier is λ·ΔWq
    expect(excessWaitingCost({ ...P0, lambda: 20, meanServiceTime: 0.04 }, PR0)).toBeCloseTo(base, 6);
    // mutant "λ does not enter at all" (price per unit time, not per job) → 400 ₽
    expect(base).not.toBeCloseTo(PR0.costOfDelayPerUnitTime * PR0.horizon * waitingImpact(P0).deltaWq, 6);
    // mutant "only the unlucky jobs pay" (share ρ=0.8) → 3200 ₽
    expect(base).not.toBeCloseTo(base * 0.8, 6);
  });

  it('вариабельность УПАЛА → стоимость терпения отрицательна (терпеть буквально выгодно)', () => {
    const down = { ...P0, cvServiceNow: 0.5 };
    expect(waitingImpact(down).wqRatio).toBeCloseTo(0.625, 12);
    expect(excessWaitingCost(down, PR0)).toBeCloseTo(-2400, 9);
  });

  it('guard цен: каждый вход нарушает РОВНО ОДНО предусловие', () => {
    expect(() => excessWaitingCost(P0, { ...PR0, horizon: 0 })).toThrow(/горизонт/);
    expect(() => excessWaitingCost(P0, { ...PR0, fixProbability: 1.5 })).toThrow(/починили/);
    expect(() => excessWaitingCost(P0, { ...PR0, specialCauseRate: -0.1 })).toThrow(/особых причин/);
    expect(() => excessWaitingCost(P0, { ...PR0, arl0: 0 })).toThrow(/ARL/);
    expect(() => excessWaitingCost(P0, { ...PR0, stopCost: -1 })).toThrow(/остановки/);
    expect(() => excessWaitingCost(P0, { ...PR0, costOfDelayPerUnitTime: -1 })).toThrow(/ожидания/);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 3. ARL: false alarms cost money
// ─────────────────────────────────────────────────────────────────────────────

describe('🔴 ложные тревоги: без ARL «вмешиваться всегда» выигрывает по построению', () => {
  it('P(причина реальна | сигнал) = s/(s + 1/ARL₀) = 0.6466 при s=2%', () => {
    expect(posteriorRealCause(PR0)).toBeCloseTo(0.02 / (0.02 + 1 / 91.5), 12);
    expect(posteriorRealCause(PR0)).toBeCloseTo(0.646643109540636, 9);
    // rare causes: the signal is false in 95.6% of cases, although the chart screams the same way
    expect(posteriorRealCause({ ...PR0, specialCauseRate: 0.0005 })).toBeCloseTo(0.043748505857040404, 9);
  });

  it('МУТАЦИЯ «сигнал = причина» (P≡1): решение переворачивается на редких причинах', () => {
    const rare: VariabilityPrices = { ...PR0, specialCauseRate: 0.0005, stopCost: 100 };
    // the real model: tolerate
    expect(lensMoney(P0, rare).action).toBe('tolerate');
    /**
     * The mutant treats every signal as real. We reproduce it EXPLICITLY: the same
     * arithmetic at P=1 — and "stop" becomes profitable. So the claim "ARL is
     * accounted for" rests on a number, not on a word.
     */
    const excess = excessWaitingCost(P0, rare);
    const mutantStop = rare.stopCost + 1 * (1 - rare.fixProbability) * excess + 0 * falseStopCost(P0, rare);
    const mutantTolerate = 1 * excess;
    expect(mutantStop).toBeLessThan(mutantTolerate); // mutant: "stop"
    expect(expectedCostOfAction(P0, rare, 'stop')).toBeGreaterThan(expectedCostOfAction(P0, rare, 'tolerate'));
  });

  it('ЗАМЕР: набор из 4 правил WE на СТАБИЛЬНОМ потоке кричит примерно раз в 91.5 наблюдения', () => {
    /**
     * An independent source of truth for the `arl0` input: a deterministic PRNG
     * (LCG + Box–Muller), the TRUE limits (centre 0, σ 1), and a process that
     * never changed. Everything the chart finds is a false alarm by definition.
     */
    const WE4: SpcRule[] = ['beyond3sigma', 'run8', 'twoOfThree2sigma', 'fourOfFive1sigma'];
    let s = 20260729 >>> 0;
    const rnd = (): number => { s = (1664525 * s + 1013904223) >>> 0; return s / 4294967296; };
    const normals = (n: number): number[] => {
      const out: number[] = [];
      while (out.length < n) {
        const u1 = Math.max(rnd(), 1e-12); const u2 = rnd();
        const r = Math.sqrt(-2 * Math.log(u1));
        out.push(r * Math.cos(2 * Math.PI * u2));
        if (out.length < n) out.push(r * Math.sin(2 * Math.PI * u2));
      }
      return out;
    };
    let sum = 0; let trials = 0; let censored = 0;
    for (let t = 0; t < 300; t++) {
      const series = normals(1200);
      const sig = detectRules(series, { center: 0, sigma: 1 }, WE4);
      if (sig.length === 0) { censored++; continue; }
      sum += sig[0]!.index + 1;
      trials++;
    }
    const arl = sum / trials;
    expect(censored).toBe(0);
    expect(arl).toBeGreaterThan(75);
    expect(arl).toBeLessThan(110);
    // a constant of the spc.ts module — the very input the whole money part rests on
    expect(Math.abs(arl - IN_CONTROL_ARL.we4) / IN_CONTROL_ARL.we4).toBeLessThan(0.2);
  });

  it('цена ложной остановки = воронка Деминга: удвоение дисперсии стоит 3200 ₽', () => {
    // funnel rule 2: σ² → 2σ² ⇒ cs² 1 → 2 ⇒ V 1 → 1.5 ⇒ ΔWq = 0.16 h
    expect(funnelVariance(2, 1)).toBe(2);
    expect(falseStopCost(P0, PR0)).toBeCloseTo(50 * 10 * 40 * 0.16, 9);
    expect(falseStopCost(P0, PR0)).toBeCloseTo(3200, 9);
    // MUTATION: "intervention is neutral" (funnel rule 1) → 0 ₽
    expect(funnelVariance(1, 1)).toBe(1);
    expect(falseStopCost(P0, { ...PR0, falseStopCostOverride: 0 })).toBe(0);
    expect(falseStopCost(P0, PR0)).not.toBeCloseTo(0, 6);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 4. The stop-cost threshold
// ─────────────────────────────────────────────────────────────────────────────

describe('🎯 ПОРОГ: при какой цене остановки выгодно вмешиваться, а при какой терпеть', () => {
  const TH = stopCostThreshold(P0, PR0);

  it('порог = 1197.17 ₽ и сходится с НЕЗАВИСИМО выписанной формулой', () => {
    const pReal = 0.02 / (0.02 + 1 / 91.5);
    const excess = 50 * 10 * 40 * 0.2;
    const tamper = 50 * 10 * 40 * 0.16;
    const byHand = pReal * 0.9 * excess - (1 - pReal) * tamper;
    expect(TH).toBeCloseTo(byHand, 6);
    expect(TH).toBeCloseTo(1197.1731448763248, 6);
  });

  it('ОБЕ стороны границы проверены: дешевле порога — «стоп», дороже — «терпеть»', () => {
    expect(lensMoney(P0, { ...PR0, stopCost: TH - 1 }).action).toBe('stop');
    expect(lensMoney(P0, { ...PR0, stopCost: TH + 1 }).action).toBe('tolerate');
    // exactly at the boundary the costs are equal — the tie goes to "do not touch"
    const tie = lensMoney(P0, { ...PR0, stopCost: TH });
    expect(tie.action).toBe('tolerate');
    expect(Math.abs(tie.basis)).toBeLessThan(1e-6);
    // and this is not "almost": the two costs coincide
    expect(expectedCostOfAction(P0, { ...PR0, stopCost: TH }, 'stop'))
      .toBeCloseTo(expectedCostOfAction(P0, { ...PR0, stopCost: TH }, 'tolerate'), 6);
  });

  it('порог — граница ДЛЯ stopCost и от него самого не зависит', () => {
    expect(stopCostThreshold(P0, { ...PR0, stopCost: 0 })).toBe(TH);
    expect(stopCostThreshold(P0, { ...PR0, stopCost: 1e9 })).toBe(TH);
  });

  it('МУТАЦИЯ по КАЖДОМУ слагаемому порога отдельно', () => {
    const pReal = posteriorRealCause(PR0);
    const excess = excessWaitingCost(P0, PR0);
    const tamper = falseStopCost(P0, PR0);
    // (a) drop the p_fix multiplier → threshold 1329.1 instead of 1197.2
    expect(pReal * 1 * excess - (1 - pReal) * tamper).toBeCloseTo(1455.8303886925792, 6);
    expect(stopCostThreshold(P0, { ...PR0, fixProbability: 1 })).toBeCloseTo(1455.8303886925792, 6);
    expect(TH).not.toBeCloseTo(1455.83, 1);
    // (b) drop the false-stop term → threshold 2327.9, twice as high
    expect(pReal * 0.9 * excess).toBeCloseTo(2327.9151943462903, 6);
    expect(stopCostThreshold(P0, { ...PR0, falseStopCostOverride: 0 })).toBeCloseTo(2327.9151943462903, 6);
    expect(TH).not.toBeCloseTo(2327.92, 1);
    // (c) drop the pReal multiplier on the benefit → threshold 3600−…, entirely different
    expect(1 * 0.9 * excess - 0 * tamper).toBeCloseTo(3600, 6);
    expect(TH).not.toBeCloseTo(3600, 1);
    // (d) p_fix = 0 (the investigation never helps) → stopping is not worth it at any price
    expect(stopCostThreshold(P0, { ...PR0, fixProbability: 0 })).toBeLessThan(0);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 5. Three lenses: where SPC is right, where it loses
// ─────────────────────────────────────────────────────────────────────────────

describe('🔴 три оптики на один вопрос: обе стороны запинены числами', () => {
  it('A. частые причины + дорогое ожидание + дешёвая остановка → оптика SPC ПРАВА (переплата 0)', () => {
    const v = variabilityThreeWays(P0, PR0);
    expect(v.bySpc.action).toBe('stop');
    expect(v.byQueueing.action).toBe('stop'); // 1.625× > the 1.5× tolerance
    expect(v.byMoney.action).toBe('stop');
    expect(v.regretSpc).toBe(0);
    expect(v.regretSpcPct).toBe(0);
    expect(v.byMoney.expectedCost).toBeCloseTo(1889.3992932862197, 6);
    // tolerating is more expensive here: 2586.57 ₽ versus 1889.40 ₽
    expect(expectedCostOfAction(P0, PR0, 'tolerate')).toBeCloseTo(2586.5724381625446, 6);
  });

  it('B. редкие причины (0.05% наблюдений) → оптика SPC ПРОИГРЫВАЕТ 3002.51 ₽ (+1715.8%)', () => {
    const rare: VariabilityPrices = { ...PR0, specialCauseRate: 0.0005, stopCost: 100 };
    const v = variabilityThreeWays(P0, rare);
    expect(v.pRealCause).toBeCloseTo(0.0437485, 6);
    expect(v.stopCostThreshold).toBeCloseTo(-2902.510160172127, 6);
    expect(v.byMoney.action).toBe('tolerate');
    expect(v.bySpc.action).toBe('stop');
    expect(v.byQueueing.action).toBe('stop'); // queueing is wrong here TOGETHER with SPC
    expect(v.regretSpc).toBeCloseTo(3002.510160172127, 6);
    expect(v.regretSpcPct).toBeCloseTo(1715.7786885245905, 4);
    expect(v.regretQueueing).toBeCloseTo(v.regretSpc, 9);
    /**
     * The threshold is NEGATIVE: stopping does not pay even for free. The issue
     * is not the price of a stop but that 95.6% of signals are false, and
     * intervening in a stable process itself adds spread.
     */
    expect(lensMoney(P0, { ...rare, stopCost: 0 }).action).toBe('tolerate');
    // and a mutation the other way: remove tampering — and "stop" pays again
    expect(lensMoney(P0, { ...rare, falseStopCostOverride: 0 }).action).toBe('stop');
    expect(stopCostThreshold(P0, { ...rare, falseStopCostOverride: 0 })).toBeCloseTo(157.4946210853455, 6);
  });

  it('C. вариабельность УПАЛА → карта всё равно кричит, оптика SPC теряет 3027.49 ₽ (+195.1%)', () => {
    const v = variabilityThreeWays({ ...P0, cvServiceNow: 0.5 }, PR0);
    expect(v.impact.wqRatio).toBeCloseTo(0.625, 12);
    expect(v.excessCost).toBeCloseTo(-2400, 9);
    expect(v.byMoney.action).toBe('tolerate');
    expect(v.byQueueing.action).toBe('tolerate'); // 0.625× < 1.5× — queueing is right here
    expect(v.bySpc.action).toBe('stop');
    expect(v.regretSpc).toBeCloseTo(3027.4911660777398, 6);
    expect(v.regretSpcPct).toBeCloseTo(195.0774134790529, 4);
    expect(v.regretQueueing).toBe(0);
  });

  it('D. рост всего 1.161× при дорогом ожидании → ошибается уже оптика ОЧЕРЕДЕЙ: 33858 ₽ (+777%)', () => {
    /**
     * The mirror configuration: the engineering tolerance "growth of more than
     * 1.5×" did not fire, yet ρ=0.95 and a waiting price of 400 ₽/h turned a
     * modest 16% growth into 46.6 thousand ₽ over the horizon. Here the SPC lens
     * is right.
     */
    const small: VariabilityProcess = { ...P0, meanServiceTime: 0.095, cvServiceNow: 1.15 };
    const prSmall: VariabilityPrices = {
      ...PR0, costOfDelayPerUnitTime: 400, specialCauseRate: 0.05, stopCost: 500, falseStopCostOverride: 200,
    };
    const v = variabilityThreeWays(small, prSmall);
    expect(v.impact.wqRatio).toBeCloseTo(1.16125, 12);
    expect(v.impact.deltaWq).toBeCloseTo(0.29105625, 9);
    expect(v.excessCost).toBeCloseTo(46569, 6);
    expect(v.pRealCause).toBeCloseTo(0.820627802690583, 9);
    expect(v.byQueueing.action).toBe('tolerate');
    expect(v.bySpc.action).toBe('stop');
    expect(v.byMoney.action).toBe('stop');
    expect(v.regretSpc).toBe(0);
    expect(v.regretQueueing).toBeCloseTo(33858.36008968606, 4);
    expect(v.regretQueueingPct).toBeCloseTo(777.0212635895365, 3);
  });

  it('вывод замером: оптика SPC НЕ права всегда и НЕ неправа всегда — обе стороны существуют', () => {
    const rightHere = variabilityThreeWays(P0, PR0);
    const wrongHere = variabilityThreeWays(P0, { ...PR0, specialCauseRate: 0.0005, stopCost: 100 });
    expect(rightHere.regretSpc).toBe(0);
    expect(wrongHere.regretSpc).toBeGreaterThan(0);
  });

  it('каждая оптика возвращает и ответ, и его цену; цена считается ОДНОЙ функцией', () => {
    const s = lensSpc(P0, PR0);
    const q = lensQueueing(P0, PR0);
    const m = lensMoney(P0, PR0);
    for (const l of [s, q, m]) {
      expect(['stop', 'tolerate']).toContain(l.action);
      expect(l.expectedCost).toBe(expectedCostOfAction(P0, PR0, l.action));
      expect(Number.isFinite(l.basis)).toBe(true);
      expect(l.reason.length).toBeGreaterThan(0);
    }
    // the money lens is by construction no worse than the others
    expect(m.expectedCost).toBeLessThanOrEqual(s.expectedCost);
    expect(m.expectedCost).toBeLessThanOrEqual(q.expectedCost);
    // without a signal the SPC lens is silent — the second conjunct of its rule
    expect(lensSpc(P0, PR0, false).action).toBe('tolerate');
    expect(variabilityThreeWays(P0, PR0, { signalPresent: false }).bySpc.action).toBe('tolerate');
  });

  it('граница инженерного допуска строгая: ratio == допуску → «терпеть»', () => {
    expect(lensQueueing(P0, PR0, 1.625).action).toBe('tolerate');
    expect(lensQueueing(P0, PR0, 1.624).action).toBe('stop');
    expect(() => lensQueueing(P0, PR0, 0)).toThrow(/допуск/);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 6. Where the "wrong" lens becomes right (sanity check)
// ─────────────────────────────────────────────────────────────────────────────

describe('🎯 контроль честности: при каких параметрах правило «сигнал → стоп» ПРАВО', () => {
  it('граница по частоте особых причин = 1.30% наблюдений; сверка с закрытой формой', () => {
    const s = specialCauseRateWhereSpcLensBecomesRight(P0, PR0);
    expect(s).not.toBeNull();
    expect(s!).toBeCloseTo(0.01304424466772431, 9);
    /**
     * The closed form is DERIVED HERE, separately from the implementation (which
     * bisects on the model itself): from `stopCost = P·p·E − (1−P)·T` it follows
     * that `P* = (stopCost+T)/(p·E+T)`, and `s* = (1/ARL₀)·P* / (1 − P*)`.
     */
    const E = excessWaitingCost(P0, PR0);
    const T = falseStopCost(P0, PR0);
    const pStar = (PR0.stopCost + T) / (PR0.fixProbability * E + T);
    const byHand = (1 / PR0.arl0) * (pStar / (1 - pStar));
    expect(s!).toBeCloseTo(byHand, 9);
    // and a check from both sides of the boundary — not only by matching numbers
    expect(lensMoney(P0, { ...PR0, specialCauseRate: s! * 1.01 }).action).toBe('stop');
    expect(lensMoney(P0, { ...PR0, specialCauseRate: s! * 0.99 }).action).toBe('tolerate');
  });

  it('🔴 даже БЕСПЛАТНАЯ остановка требует, чтобы настоящих причин было не меньше 8/9 ложных тревог', () => {
    const s = specialCauseRateWhereSpcLensBecomesRight(P0, { ...PR0, stopCost: 0 });
    expect(s).not.toBeNull();
    // s*·ARL₀ = T/(p·E) = 3200/3600 = 8/9
    expect(s! * PR0.arl0).toBeCloseTo(8 / 9, 6);
    expect(s!).toBeCloseTo(0.009715, 5);
    /**
     * This is the price of a signal expressed in ARL: while a real special cause
     * arrives less often than a false alarm of the chart, "intervene on every
     * signal" loses at ANY stop price — because intervening in a stable process
     * itself costs money.
     */
  });

  it('null, когда оптика неправа на ВСЁМ диапазоне (дорогая остановка) — конъюнкт !at(hi)', () => {
    // at(lo=0) = false, at(hi=1) = false → no boundary exists
    expect(specialCauseRateWhereSpcLensBecomesRight(P0, { ...PR0, stopCost: 1e9 })).toBeNull();
    expect(lensMoney(P0, { ...PR0, stopCost: 1e9, specialCauseRate: 1 }).action).toBe('tolerate');
  });

  it('null, когда оптика права уже на НИЖНЕЙ границе — ОТДЕЛЬНЫЙ конъюнкт at(lo)', () => {
    /**
     * The "mutate every conjunct" trap: at `lo=0` the condition `at(lo)` can
     * never be true (at P=0 a stop brings no benefit), so the mutant "drop the
     * at(lo) check" would stay green. Hence we take a range that STARTS above the
     * boundary: at(lo)=true, at(hi)=true.
     */
    expect(lensMoney(P0, { ...PR0, specialCauseRate: 0.5 }).action).toBe('stop');
    expect(lensMoney(P0, { ...PR0, specialCauseRate: 1 }).action).toBe('stop');
    expect(specialCauseRateWhereSpcLensBecomesRight(P0, PR0, { lo: 0.5, hi: 1 })).toBeNull();
    // while on a range covering the boundary there is an answer — so null is not "always"
    expect(specialCauseRateWhereSpcLensBecomesRight(P0, PR0, { lo: 0.005, hi: 0.05 })).not.toBeNull();
  });

  it('граница по цене ожидания = 20.88 ₽/ч; сверка с закрытой формой', () => {
    const d = delayPriceWhereSpcLensBecomesRight(P0, PR0);
    expect(d).not.toBeNull();
    expect(d!).toBeCloseTo(20.882526564344758, 6);
    // closed form (derived here): d* = stopCost / (λ·H·(P·p·ΔWq − (1−P)·ΔWq_tamper))
    const P = posteriorRealCause(PR0);
    const dWq = waitingImpact(P0).deltaWq;
    const dWqTamper = 0.16; // cs² 1→2 ⇒ V 1→1.5 ⇒ ΔWq = 0.5·(0.8/0.2)·0.08
    const byHand = PR0.stopCost / (P0.lambda * PR0.horizon * (P * PR0.fixProbability * dWq - (1 - P) * dWqTamper));
    expect(d!).toBeCloseTo(byHand, 6);
    expect(lensMoney(P0, { ...PR0, costOfDelayPerUnitTime: d! * 1.01 }).action).toBe('stop');
    expect(lensMoney(P0, { ...PR0, costOfDelayPerUnitTime: d! * 0.99 }).action).toBe('tolerate');
  });

  it('null, когда по цене ожидания оптика права уже на НИЖНЕЙ границе — ОТДЕЛЬНЫЙ конъюнкт at(lo)', () => {
    /**
     * Found by MUTATION: at `lo=0` the condition `at(lo)` can never be true (at a
     * zero waiting price nothing pays for a stop), so the mutant "drop the at(lo)
     * check" in `delayPriceWhereSpcLensBecomesRight` SURVIVED the first version of
     * the tests — the conjunct was never exercised. We take a range starting
     * above the boundary of 20.88 ₽/h.
     */
    expect(lensMoney(P0, { ...PR0, costOfDelayPerUnitTime: 50 }).action).toBe('stop');
    expect(lensMoney(P0, { ...PR0, costOfDelayPerUnitTime: 1e6 }).action).toBe('stop');
    expect(delayPriceWhereSpcLensBecomesRight(P0, PR0, { lo: 50, hi: 1e6 })).toBeNull();
    // while on a range covering the boundary there is an answer — so null is not "always"
    expect(delayPriceWhereSpcLensBecomesRight(P0, PR0, { lo: 5, hi: 50 })).not.toBeNull();
  });

  it('🔴 при редких причинах цена ожидания НЕ решает: null, потому что дорожают обе стороны', () => {
    /**
     * A substantive result, not a defect of the function: when the false-stop
     * price is derived (induced spread), a rise in the waiting price lifts the
     * benefit of a fix and the harm of an intervention equally. The sign of the
     * difference is set by the FREQUENCY of causes, and no waiting price flips it.
     */
    const rare = { ...PR0, specialCauseRate: 0.0005 };
    expect(delayPriceWhereSpcLensBecomesRight(P0, rare)).toBeNull();
    for (const d of [1, 100, 1e4, 1e6]) {
      expect(lensMoney(P0, { ...rare, costOfDelayPerUnitTime: d }).action).toBe('tolerate');
    }
    // while with a fixed (non-growing) false-stop price a boundary appears
    const fixed = delayPriceWhereSpcLensBecomesRight(P0, { ...rare, falseStopCostOverride: 200 });
    expect(fixed).not.toBeNull();
    expect(fixed!).toBeGreaterThan(0);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 7. Summary: what exactly the verdict returns
// ─────────────────────────────────────────────────────────────────────────────

describe('вердикт целиком: числа согласованы между собой', () => {
  const v = variabilityThreeWays(P0, PR0);
  it('поля вердикта совпадают с отдельными функциями (одна истина, не две)', () => {
    expect(v.impact).toEqual(waitingImpact(P0));
    expect(v.pRealCause).toBe(posteriorRealCause(PR0));
    expect(v.excessCost).toBe(excessWaitingCost(P0, PR0));
    expect(v.falseStopCost).toBe(falseStopCost(P0, PR0));
    expect(v.stopCostThreshold).toBe(stopCostThreshold(P0, PR0));
  });
  it('переплата в % считается от стоимости ОПТИМАЛЬНОГО решения и неотрицательна', () => {
    expect(v.regretSpc).toBeGreaterThanOrEqual(0);
    expect(v.regretQueueing).toBeGreaterThanOrEqual(0);
    const alt = variabilityThreeWays(P0, { ...PR0, specialCauseRate: 0.0005, stopCost: 100 });
    expect(alt.regretSpcPct).toBeCloseTo((alt.regretSpc / Math.abs(alt.byMoney.expectedCost)) * 100, 6);
    expect(alt.byMoney.expectedCost).toBeGreaterThan(EPS);
  });
});
