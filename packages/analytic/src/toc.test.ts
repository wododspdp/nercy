import { describe, it, expect } from 'vitest';
import {
  type TocSystem,
  type MixProduct,
  type MixResource,
  rawCapacity,
  systemCapacities,
  identifyConstraint,
  throughput,
  fluidLine,
  ropeReleaseRate,
  pushReleaseRate,
  exploitConstraint,
  subordinateRelease,
  elevateConstraint,
  inertiaCheck,
  fiveFocusingSteps,
  speedUpEffect,
  bufferProtection,
  resourceLoads,
  evaluateMix,
  tocHeuristicMix,
  bestSingleConstraintMix,
  lpMix,
  compareMix,
  rhsRange,
  elevationPrice,
  scaleStation,
} from './toc.js';
import { simplexMax } from './lp.js';

// ─────────────────────────────────────────────────────────────────────────────
// Anchors
// ─────────────────────────────────────────────────────────────────────────────

/** Base line: S1 is faster, S2 is the bottleneck, S3 is the fastest. Demand exceeds them all. */
const LINE: TocSystem = {
  demand: 30,
  stations: [
    { id: 'S1', servers: 1, rate: 12 },
    { id: 'S2', servers: 1, rate: 10 },
    { id: 'S3', servers: 1, rate: 20 },
  ],
};

/** ToC trap #2: the SLOWEST station is not the bottleneck — the visit ratio decides. */
const VISITS: TocSystem = {
  demand: 20,
  stations: [
    { id: 'A', servers: 1, rate: 12 },
    { id: 'B', servers: 1, rate: 20, visits: 3 }, // 20/3 = 6.667 — this is the one that breaks
    { id: 'C', servers: 1, rate: 10 }, // самая медленная по μ, но НЕ горлышко
  ],
};

/** A line with scrap and repeat visits — to check the closed form against the recursion. */
const YIELDS: TocSystem = {
  demand: 50,
  stations: [
    { id: 'Y1', servers: 1, rate: 20, yield: 0.9 },
    { id: 'Y2', servers: 1, rate: 10, yield: 0.8 },
    { id: 'Y3', servers: 1, rate: 15, visits: 2, yield: 0.95 },
  ],
};

/** P&Q (Goldratt) — ONE constraint: here the ToC heuristic gives the RIGHT answer. */
const PQ_PRODUCTS: MixProduct[] = [
  { id: 'P', throughputPerUnit: 45, usage: [15], demand: 100 },
  { id: 'Q', throughputPerUnit: 60, usage: [30], demand: 50 },
];
const PQ_RESOURCES: MixResource[] = [{ id: 'B', capacity: 2400 }];
const PQ_OPERATING_EXPENSE = 6000;

/** Two binding constraints — here the heuristic breaks. */
const XY_PRODUCTS: MixProduct[] = [
  { id: 'X', throughputPerUnit: 60, usage: [2, 1], demand: 60 },
  { id: 'Y', throughputPerUnit: 50, usage: [1, 2], demand: 60 },
];
const XY_RESOURCES: MixResource[] = [
  { id: 'R1', capacity: 120 },
  { id: 'R2', capacity: 120 },
];

/** Wyndor Glass (Hillier & Lieberman) — the canonical anchor for shadow prices. */
const WYNDOR = { c: [3, 5], A: [[1, 0], [0, 2], [3, 2]], b: [4, 12, 18] };

/**
 * INDEPENDENT route for two-variable problems: the LP optimum lies at a vertex,
 * so we enumerate the intersections of all pairs of boundary lines (axes included).
 * Simplex is not involved — otherwise the test would prove the code agrees with itself.
 */
function bruteForce2D(c: number[], A: number[][], b: number[]): number {
  const rows: Array<[number, number, number]> = [
    ...A.map((r, i) => [r[0]!, r[1]!, b[i]!] as [number, number, number]),
    [1, 0, 0],
    [0, 1, 0],
  ];
  let best = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < rows.length; i++) {
    for (let j = i + 1; j < rows.length; j++) {
      const [a1, b1, c1] = rows[i]!;
      const [a2, b2, c2] = rows[j]!;
      const det = a1 * b2 - a2 * b1;
      if (Math.abs(det) < 1e-12) continue;
      const x = (c1 * b2 - c2 * b1) / det;
      const y = (a1 * c2 - a2 * c1) / det;
      if (x < -1e-9 || y < -1e-9) continue;
      let ok = true;
      for (let k = 0; k < A.length; k++) {
        if (A[k]![0]! * x + A[k]![1]! * y > b[k]! + 1e-9) { ok = false; break; }
      }
      if (!ok) continue;
      best = Math.max(best, c[0]! * x + c[1]! * y);
    }
  }
  return best;
}

// ─────────────────────────────────────────────────────────────────────────────
// STEP 1 — IDENTIFY THE CONSTRAINT
// ─────────────────────────────────────────────────────────────────────────────

describe('Ф33 шаг 1: найти ограничение', () => {
  it('мощность станции = c·μ·A/v, а не голое μ', () => {
    expect(rawCapacity({ id: 'x', servers: 2, rate: 10 })).toBeCloseTo(20, 12);
    expect(rawCapacity({ id: 'x', servers: 2, rate: 10, visits: 4 })).toBeCloseTo(5, 12);
    expect(rawCapacity({ id: 'x', servers: 2, rate: 10, availability: 0.85 })).toBeCloseTo(17, 12);
  });

  it('базовая цепь: горлышко S2, TH_max = 10, отрыв по ρ больше 0.1', () => {
    const r = identifyConstraint(LINE);
    expect(r.kind).toBe('station');
    expect(r.stationId).toBe('S2');
    expect(r.thMax).toBeCloseTo(10, 12);
    expect(r.capacities).toEqual([12, 10, 20]);
    expect(r.loads[1]).toBeCloseTo(3, 12); // 30/10
    expect(r.gap).toBeCloseTo(3 - 2.5, 12); // ρ(S2)=3.0 versus ρ(S1)=2.5
    expect(r.gap).toBeGreaterThan(0.1); // the generator's anti-gaming requirement
    expect(r.nextStationIndex).toBe(0);
    expect(r.nextLimit).toBeCloseTo(12, 12);
  });

  it('🔴 ЛОВУШКА: самая медленная станция ≠ горлышко — решает visit ratio', () => {
    const r = identifyConstraint(VISITS);
    expect(r.stationId).toBe('B');
    expect(r.thMax).toBeCloseTo(20 / 3, 12);

    // MUTATION: the naive rule "bottleneck = minimal μ" points at a different station.
    // If toc.ts did not divide by visits, the test above would be green on a wrong answer.
    const naiveSlowest = VISITS.stations.reduce((bi, st, i, all) => (st.rate < all[bi]!.rate ? i : bi), 0);
    expect(VISITS.stations[naiveSlowest]!.id).toBe('C');
    expect(naiveSlowest).not.toBe(r.stationIndex);
  });

  it('🔴 ЛОВУШКА: ограничение — РЫНОК, и покупка станка даёт ровно ноль', () => {
    const market: TocSystem = { ...LINE, demand: 5 };
    const r = identifyConstraint(market);
    expect(r.kind).toBe('market');
    expect(r.thMax).toBeCloseTo(5, 12);

    const bought = elevateConstraint(market, 2); // doubled the weakest station
    expect(bought.thAfter).toBeCloseTo(5, 12);
    expect(bought.gain).toBeCloseTo(0, 12);
    // all the bought capacity is wasted: 10 units/h beyond the point where it stops helping
    expect(bought.wastedCapacity).toBeCloseTo(10 * (2 - 0.5), 12);

    // MUTATION of the second conjunct: with demand above capacity the same purchase DOES give a gain
    const scarce = elevateConstraint({ ...LINE, demand: 30 }, 1.1);
    expect(scarce.gain).toBeCloseTo(1, 12);
  });

  it('ДВА МАРШРУТА: закрытая форма мощностей == флюид-рекурсия при полном запуске', () => {
    // route 1 — the formula capacity_j = raw_j · Π_{k≥j} y_k
    const caps = systemCapacities(YIELDS.stations);
    expect(caps[0]).toBeCloseTo(20 * 0.9 * 0.8 * 0.95, 12); // 13.68
    expect(caps[1]).toBeCloseTo(10 * 0.8 * 0.95, 12); // 7.6
    expect(caps[2]).toBeCloseTo((15 / 2) * 0.95, 12); // 7.125
    expect(throughput(YIELDS)).toBeCloseTo(7.125, 12);

    // route 2 — step-by-step flow recursion, does not use the formula at all
    const flow = fluidLine(YIELDS, pushReleaseRate(YIELDS), 1);
    expect(flow.outputRate).toBeCloseTo(7.125, 12);
    expect(identifyConstraint(YIELDS).stationId).toBe('Y3');
  });

  it('вырожденные входы отвергаются, а не считаются молча', () => {
    expect(() => identifyConstraint({ demand: 10, stations: [] })).toThrow();
    expect(() => identifyConstraint({ demand: 0, stations: LINE.stations })).toThrow();
    expect(() => identifyConstraint({ demand: 10, stations: [{ id: 'a', servers: 1, rate: 1, yield: 1.5 }] })).toThrow();
    expect(() => identifyConstraint({ demand: 10, stations: [{ id: 'a', servers: 1, rate: 1, visits: 0 }] })).toThrow();
    expect(() => fluidLine(LINE, Number.POSITIVE_INFINITY)).toThrow();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// STEP 2 — EXPLOIT
// ─────────────────────────────────────────────────────────────────────────────

describe('Ф33 шаг 2: выжать ограничение — и только его', () => {
  it('доступность горлышка 0.8 → 1.0 поднимает выход ровно на 25%', () => {
    const sys: TocSystem = { ...LINE, stations: LINE.stations.map((s, i) => (i === 1 ? { ...s, availability: 0.8 } : s)) };
    expect(throughput(sys)).toBeCloseTo(8, 12);
    const r = exploitConstraint(sys, { availability: 1 });
    expect(r.wasConstraint).toBe(true);
    expect(r.thBefore).toBeCloseTo(8, 12);
    expect(r.thAfter).toBeCloseTo(10, 12);
    expect(r.gain).toBeCloseTo(2, 12);
  });

  it('🔴 ТОТ ЖЕ выжим на НЕ-горлышке даёт ровно 0 — «час на не-горлышке это мираж»', () => {
    const sys: TocSystem = {
      ...LINE,
      stations: [
        { id: 'S1', servers: 1, rate: 15, availability: 0.8 }, // 12 — still not the bottleneck
        { id: 'S2', servers: 1, rate: 10 },
        { id: 'S3', servers: 1, rate: 20, availability: 0.8 }, // 16 — тем более
      ],
    };
    expect(identifyConstraint(sys).stationId).toBe('S2');
    for (const idx of [0, 2]) {
      const r = exploitConstraint(sys, { availability: 1 }, idx);
      expect(r.wasConstraint).toBe(false);
      expect(r.gain).toBeCloseTo(0, 12);
    }
    // MUTATION: the same exploit at index 1 (the bottleneck) DOES give a gain — so the zero
    // result above is not a consequence of a broken function
    expect(exploitConstraint(sys, { availability: 0.5 }, 1).gain).toBeCloseTo(-5, 12);
  });

  it('годность горлышка входит в выход системы мультипликативно', () => {
    const sys: TocSystem = { ...LINE, stations: LINE.stations.map((s, i) => (i === 1 ? { ...s, yield: 0.9 } : s)) };
    expect(throughput(sys)).toBeCloseTo(9, 12);
    expect(exploitConstraint(sys, { yield: 1 }).gain).toBeCloseTo(1, 12);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// STEP 3 — SUBORDINATE + DBR
// ─────────────────────────────────────────────────────────────────────────────

describe('Ф33 шаг 3 / DBR: неограниченный запуск не покупает ни одной единицы выпуска', () => {
  it('push против rope: выпуск ИДЕНТИЧЕН, запас растёт на 20 ед./ч', () => {
    const r = subordinateRelease(LINE, 1);
    expect(r.drumRate).toBeCloseTo(10, 12);
    expect(r.push.releaseRate).toBeCloseTo(30, 12);
    expect(r.rope.releaseRate).toBeCloseTo(10, 12);
    expect(r.push.outputRate).toBeCloseTo(10, 12);
    expect(r.rope.outputRate).toBeCloseTo(10, 12);

    // CONJUNCT 1: output did not change
    expect(r.outputGain).toBeCloseTo(0, 12);
    // CONJUNCT 2: it was paid for with inventory
    expect(r.wipPenalty).toBeCloseTo(20, 12); // 30 released − 10 came out
    expect(r.inProcessPenalty).toBeCloseTo(2, 12); // of which 2 units/h sit on the floor in front of S2
    expect(r.rope.wipGrowthRate).toBeCloseTo(0, 12);
  });

  it('за 8 часов толкающий запуск замораживает 160 единиц и не даёт ни одной лишней', () => {
    const r = subordinateRelease(LINE, 8);
    expect(r.push.totalOutput).toBeCloseTo(80, 12);
    expect(r.rope.totalOutput).toBeCloseTo(80, 12);
    expect(r.wipPenalty).toBeCloseTo(160, 12);
  });

  it('тождество сохранения: запас = запуск − выпуск (иначе движок теряет материю)', () => {
    for (const rate of [5, 10, 12, 30, 100]) {
      const f = fluidLine(LINE, rate, 3);
      expect(f.wipGrowthRate).toBeCloseTo(f.releaseRate - f.outputRate, 12);
      expect(f.wipAtHorizon).toBeCloseTo((f.releaseRate - f.outputRate) * 3, 12);
      expect(f.backlogGrowthRate + f.inProcessGrowthRate).toBeCloseTo(f.wipGrowthRate, 12);
    }
  });

  it('🔴 МУТАЦИЯ: движок без потолка мощности отчитался бы о выпуске 30 вместо 10', () => {
    /**
     * We mutate exactly the conjunct that gives the whole claim its content —
     * capping the flow at station capacity. Without it `outputGain` stops being
     * zero and the whole test above fails. So the zero there is not vacuous.
     */
    const mutated = (sys: TocSystem, release: number): number => {
      let flow = release;
      for (const st of sys.stations) flow = flow * (st.yield ?? 1); // p_j = a_j, no cap
      return flow;
    };
    expect(mutated(LINE, 30)).toBeCloseTo(30, 12);
    expect(fluidLine(LINE, 30, 1).outputRate).toBeCloseTo(10, 12);
  });

  it('когда ограничивает рынок, верёвка и толкание совпадают — штраф ноль', () => {
    // MUTATION of the second conjunct: wipPenalty > 0 does NOT always hold, only with demand above capacity
    const r = subordinateRelease({ ...LINE, demand: 8 }, 1);
    expect(r.outputGain).toBeCloseTo(0, 12);
    expect(r.wipPenalty).toBeCloseTo(0, 12);
  });
});

describe('Ф33 DBR: разгон не-горлышка', () => {
  it('🔴 +50% НЕ-горлышку выше по потоку: выпуск +0, НЗП в цехе ×4', () => {
    const r = speedUpEffect(LINE, 0, 1.5, 1);
    expect(r.isConstraint).toBe(false);
    expect(r.upstream).toBe(true);
    // CONJUNCT 1 — output did not move
    expect(r.thBefore).toBeCloseTo(10, 12);
    expect(r.thAfter).toBeCloseTo(10, 12);
    expect(r.thGain).toBeCloseTo(0, 12);
    // CONJUNCT 2 — WIP inside the line grew from 2 to 8 units/h
    expect(r.inProcessBefore).toBeCloseTo(2, 12);
    expect(r.inProcessAfter).toBeCloseTo(8, 12);
    expect(r.inProcessGain).toBeCloseTo(6, 12);
    // while TOTAL inventory did not change: raw material just moved from the yard to the floor
    expect(r.wipGain).toBeCloseTo(0, 12);
  });

  it('🔴 МУТАЦИЯ конъюнкта 1: тот же разгон ГОРЛЫШКА выпуск увеличивает', () => {
    const r = speedUpEffect(LINE, 1, 1.1, 1);
    expect(r.isConstraint).toBe(true);
    expect(r.thGain).toBeCloseTo(1, 12); // +10% bottleneck capacity → +10% output
    expect(r.inProcessGain).toBeCloseTo(-1, 12); // and WIP DROPS at the same time
  });

  it('🔴 МУТАЦИЯ конъюнкта 2: разгон не-горлышка НИЖЕ по потоку не меняет вообще ничего', () => {
    const r = speedUpEffect(LINE, 2, 2, 1);
    expect(r.upstream).toBe(false);
    expect(r.thGain).toBeCloseTo(0, 12);
    expect(r.inProcessGain).toBeCloseTo(0, 12); // the second conjunct is violated — as expected
  });

  it('машинный пруф афоризма: +50% ЛЮБОМУ не-горлышку даёт ΔTH < 1e-12', () => {
    const base = identifyConstraint(LINE);
    for (let i = 0; i < LINE.stations.length; i++) {
      if (i === base.stationIndex) continue;
      expect(throughput(scaleStation(LINE, i, 1.5)) - base.thMax).toBeLessThan(1e-12);
    }
    // and the same check on a line with scrap/visits — so that the claim is not
    // an artifact of a single configuration
    const b2 = identifyConstraint(YIELDS);
    for (let i = 0; i < YIELDS.stations.length; i++) {
      if (i === b2.stationIndex) continue;
      expect(throughput(scaleStation(YIELDS, i, 1.5)) - b2.thMax).toBeLessThan(1e-12);
    }
    // ×1.05 is inside the migration point (here 7.6/7.125 = 1.0667), the gain is linear
    expect(throughput(scaleStation(YIELDS, b2.stationIndex, 1.05)) / b2.thMax).toBeCloseTo(1.05, 10);
  });
});

describe('Ф33 DBR: буфер защищает временем, а не штуками', () => {
  it('буфер 20 ед. при барабане 10 ед./ч = 2 часа защиты; сбой 3 ч съедает 10 единиц выпуска', () => {
    const r = bufferProtection({ drumRate: 10, bufferUnits: 20, upstreamCapacity: 12, disruptionHours: 3 });
    expect(r.bufferHours).toBeCloseTo(2, 12);
    expect(r.starvationHours).toBeCloseTo(1, 12);
    expect(r.lostOutput).toBeCloseTo(10, 12);
    expect(r.protectedFully).toBe(false);
    expect(r.minBufferUnits).toBeCloseTo(30, 12);
    expect(r.refillHours).toBeCloseTo(10, 12); // 20 units at a protective capacity of 2 units/h
  });

  it('буфер ровно в 30 единиц закрывает сбой полностью — граница проверена с обеих сторон', () => {
    expect(bufferProtection({ drumRate: 10, bufferUnits: 30, upstreamCapacity: 12, disruptionHours: 3 }).protectedFully).toBe(true);
    expect(bufferProtection({ drumRate: 10, bufferUnits: 29.99, upstreamCapacity: 12, disruptionHours: 3 }).protectedFully).toBe(false);
    expect(bufferProtection({ drumRate: 10, bufferUnits: 29.99, upstreamCapacity: 12, disruptionHours: 3 }).lostOutput).toBeCloseTo(0.01, 9);
  });

  it('🔴 МУТАЦИЯ: правило «буфер в штуках ≥ длительность сбоя» даёт ЛОЖНУЮ защиту', () => {
    const p = { drumRate: 10, bufferUnits: 20, upstreamCapacity: 12, disruptionHours: 3 };
    const naiveSaysProtected = p.bufferUnits >= p.disruptionHours; // 20 ≥ 3 — "everything is fine"
    expect(naiveSaysProtected).toBe(true);
    expect(bufferProtection(p).protectedFully).toBe(false); // while in fact 10 units are lost
  });

  it('🔴 подчинение «под ноль» убивает буфер: без защитной мощности он не восстановится НИКОГДА', () => {
    const cut = bufferProtection({ drumRate: 10, bufferUnits: 30, upstreamCapacity: 10, disruptionHours: 3 });
    expect(cut.protectiveCapacity).toBeCloseTo(0, 12);
    expect(cut.refillHours).toBe(Number.POSITIVE_INFINITY);
    expect(cut.protectedFully).toBe(true); // survived the first disruption — and that is all
    // conjunct mutation: 20% protective capacity brings recovery back to finite time
    const kept = bufferProtection({ drumRate: 10, bufferUnits: 30, upstreamCapacity: 12, disruptionHours: 3 });
    expect(kept.refillHours).toBeCloseTo(15, 12);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// STEPS 4 and 5 — ELEVATE and DO NOT LET INERTIA SET IN
// ─────────────────────────────────────────────────────────────────────────────

describe('Ф33 шаг 4: расширить — и увидеть, куда ограничение переехало', () => {
  it('+10% мощности горлышка = +10% выхода, ограничение на месте', () => {
    const r = elevateConstraint(LINE, 1.1);
    expect(r.stationIndex).toBe(1);
    expect(r.thAfter).toBeCloseTo(11, 12);
    expect(r.gain).toBeCloseTo(1, 12);
    expect(r.migrated).toBe(false);
    expect(r.wastedCapacity).toBeCloseTo(0, 12);
  });

  it('за точкой переезда (×1.2) каждая купленная единица мощности бесполезна', () => {
    const r = elevateConstraint(LINE, 1.5);
    expect(r.migrationFactor).toBeCloseTo(1.2, 12); // closed form: nextLimit/capacity = 12/10
    expect(r.thAfter).toBeCloseTo(12, 12); // hit S1, not 15
    expect(r.gain).toBeCloseTo(2, 12);
    expect(r.migrated).toBe(true);
    expect(r.after.stationId).toBe('S1');
    expect(r.wastedCapacity).toBeCloseTo(3, 12); // 10·(1.5 − 1.2)
  });

  it('ДВА МАРШРУТА к точке переезда: закрытая форма == численно найденный излом', () => {
    const closed = elevateConstraint(LINE, 1.5).migrationFactor;
    // numeric route: scan the factor and find where the derivative of output becomes zero
    let breakpoint = Number.NaN;
    const h = 1e-4;
    for (let f = 1; f <= 2; f += h) {
      const d = (throughput(scaleStation(LINE, 1, f + h)) - throughput(scaleStation(LINE, 1, f))) / h;
      if (d < 1e-9) { breakpoint = f; break; }
    }
    expect(breakpoint).toBeCloseTo(closed, 3);
    expect(closed).toBeCloseTo(1.2, 12);
  });
});

describe('Ф33 шаг 5: инерция становится новым ограничением', () => {
  it('🔴 мощность куплена, верёвка осталась старой → получено 0% прироста', () => {
    const r = inertiaCheck(LINE, 1.5, 1);
    expect(r.staleDrumRate).toBeCloseTo(10, 12);
    expect(r.achievable).toBeCloseTo(12, 12);
    expect(r.loss).toBeCloseTo(2, 12);
    expect(r.lossShare).toBeCloseTo(1, 12); // the WHOLE gain is lost to the policy
    expect(r.wipUnderStalePolicy).toBeCloseTo(0, 12); // and there is no WIP either — there is simply no output
  });

  it('МУТАЦИЯ: верёвка, перевязанная на новый барабан, отдаёт прирост целиком', () => {
    const after = elevateConstraint(LINE, 1.5).system;
    const retied = fluidLine(after, ropeReleaseRate(after), 1);
    expect(retied.outputRate).toBeCloseTo(12, 12);
    expect(retied.wipGrowthRate).toBeCloseTo(0, 12);
  });

  it('пять шагов одним прогоном дают согласованную трассу', () => {
    const sys: TocSystem = { ...LINE, stations: LINE.stations.map((s, i) => (i === 1 ? { ...s, availability: 0.8 } : s)) };
    const t = fiveFocusingSteps(sys, { exploit: { availability: 1 }, elevateFactor: 1.5, horizon: 1 });
    expect(t.identify.stationId).toBe('S2');
    expect(t.identify.thMax).toBeCloseTo(8, 12);
    expect(t.exploit!.gain).toBeCloseTo(2, 12); // 8 → 10 without buying capacity
    expect(t.subordinate.outputGain).toBeCloseTo(0, 12);
    expect(t.elevate!.thAfter).toBeCloseTo(12, 12);
    expect(t.inertia!.lossShare).toBeCloseTo(1, 12);
    expect(t.thFinal).toBeCloseTo(12, 12);
    // the step order is not decorative: the (free) exploit gave 2, the purchase — another 2
    expect(t.exploit!.gain + t.elevate!.gain).toBeCloseTo(t.thFinal - t.identify.thMax, 12);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// PRODUCT MIX: where the ToC heuristic is right and where it breaks
// ─────────────────────────────────────────────────────────────────────────────

describe('М33.3 якорь P&Q: одно ограничение — эвристика ToC ДАЁТ ВЕРНЫЙ ОТВЕТ', () => {
  it('ресурс B перегружен на 125%, T/CU: P = $3/мин против Q = $2/мин', () => {
    expect(resourceLoads(PQ_PRODUCTS, PQ_RESOURCES)[0]).toBeCloseTo(1.25, 12);
    const h = tocHeuristicMix(PQ_PRODUCTS, PQ_RESOURCES);
    expect(h.ratios[0]).toBeCloseTo(3, 12);
    expect(h.ratios[1]).toBeCloseTo(2, 12);
    expect(h.order).toEqual([0, 1]);
  });

  it('приоритет P: x=(100,30), проход 6300, чистая прибыль +$300/нед', () => {
    const cmp = compareMix(PQ_PRODUCTS, PQ_RESOURCES);
    expect(cmp.heuristic.x[0]).toBeCloseTo(100, 9);
    expect(cmp.heuristic.x[1]).toBeCloseTo(30, 9);
    expect(cmp.heuristic.throughput).toBeCloseTo(6300, 9);
    expect(cmp.heuristic.throughput - PQ_OPERATING_EXPENSE).toBeCloseTo(300, 9);
    expect(cmp.lp.throughput).toBeCloseTo(6300, 9);
    expect(cmp.heuristicOptimal).toBe(true);
    expect(cmp.gap).toBeCloseTo(0, 9);
    expect(cmp.overloadedResources).toBe(1);
  });

  it('🔴 МУТАЦИЯ «мир себестоимости»: сортировка по МАРЖЕ вместо T/CU даёт −$300', () => {
    /**
     * Q has the higher margin ($60 versus $45) — which is exactly why cost
     * accounting recommends Q. The T/CU rule gives the opposite answer, and the
     * difference between them is exactly $600/week: +300 profit versus −300 loss.
     */
    const byMargin = [...PQ_PRODUCTS].sort((a, b) => b.throughputPerUnit - a.throughputPerUnit);
    let capacity = PQ_RESOURCES[0]!.capacity;
    let th = 0;
    for (const p of byMargin) {
      const qty = Math.min(p.demand, capacity / p.usage[0]!);
      capacity -= qty * p.usage[0]!;
      th += qty * p.throughputPerUnit;
    }
    expect(byMargin[0]!.id).toBe('Q');
    expect(th).toBeCloseTo(5700, 9);
    expect(th - PQ_OPERATING_EXPENSE).toBeCloseTo(-300, 9);
    expect(tocHeuristicMix(PQ_PRODUCTS, PQ_RESOURCES).throughput - th).toBeCloseTo(600, 9);
  });

  it('reduced cost объясняет, почему Q не добрал спрос', () => {
    const lp = lpMix(PQ_PRODUCTS, PQ_RESOURCES);
    expect(lp.x[1]).toBeCloseTo(30, 9);
    expect(lp.demandPrices[0]).toBeCloseTo(15, 9); // the right to sell one more P is worth $15
    expect(lp.demandPrices[1]).toBeCloseTo(0, 9); // demand for Q is not exhausted — its price is zero
  });
});

describe('🔴 М33.3 ЯДРО ФАЗЫ: конфигурация, где эвристика ToC расходится с ЛП', () => {
  it('ЛП: x=y=40, Z*=4400 — подтверждено перебором вершин и двойственными', () => {
    const lp = lpMix(XY_PRODUCTS, XY_RESOURCES);
    expect(lp.throughput).toBeCloseTo(4400, 9);
    expect(lp.x[0]).toBeCloseTo(40, 9);
    expect(lp.x[1]).toBeCloseTo(40, 9);

    // ROUTE 2 — vertex enumeration, simplex is not involved
    const A = [[2, 1], [1, 2], [1, 0], [0, 1]];
    const b = [120, 120, 60, 60];
    expect(bruteForce2D([60, 50], A, b)).toBeCloseTo(4400, 9);

    // ROUTE 3 — duals computed by hand: 2u+v=60, u+2v=50 ⇒ u=70/3, v=40/3
    expect(lp.shadowPrices[0]).toBeCloseTo(70 / 3, 9);
    expect(lp.shadowPrices[1]).toBeCloseTo(40 / 3, 9);
    expect(120 * (70 / 3) + 120 * (40 / 3)).toBeCloseTo(4400, 9);
    expect(lp.demandPrices.every((p) => Math.abs(p) < 1e-9)).toBe(true); // demand is not binding
  });

  it('ОБА ресурса перегружены одинаково (ρ = 1.5) — «одно горлышко» назвать нельзя', () => {
    expect(resourceLoads(XY_PRODUCTS, XY_RESOURCES)).toEqual([1.5, 1.5]);
    expect(compareMix(XY_PRODUCTS, XY_RESOURCES).overloadedResources).toBe(2);
    expect(compareMix(XY_PRODUCTS, XY_RESOURCES).bindingResources).toEqual([0, 1]);
  });

  it('🔴 назначили горлышком R1 → 3000 против 4400 у ЛП: потеря 1400 (−31.8%)', () => {
    const cmp = compareMix(XY_PRODUCTS, XY_RESOURCES, 0);
    expect(cmp.heuristic.x).toEqual([0, 60]); // T/CU on R1: Y=50 > X=30 ⇒ load Y
    expect(cmp.heuristic.throughput).toBeCloseTo(3000, 9);
    expect(cmp.heuristic.feasible).toBe(true); // the plan is feasible — the comparison is fair
    expect(cmp.gap).toBeCloseTo(1400, 9);
    expect(cmp.gapPct).toBeCloseTo(31.818, 3);
    expect(cmp.heuristicOptimal).toBe(false);
  });

  it('🔴 назначили горлышком R2 → 3600 против 4400: потеря 800 (−18.2%)', () => {
    const cmp = compareMix(XY_PRODUCTS, XY_RESOURCES, 1);
    expect(cmp.heuristic.x).toEqual([60, 0]);
    expect(cmp.heuristic.throughput).toBeCloseTo(3600, 9);
    expect(cmp.gap).toBeCloseTo(800, 9);
    expect(cmp.gapPct).toBeCloseTo(18.1818, 3);
  });

  it('🔴 ЛЮБОЙ выбор ОДНОГО горлышка проигрывает — дело не в «выбрали не тот ресурс»', () => {
    const best = bestSingleConstraintMix(XY_PRODUCTS, XY_RESOURCES);
    expect(best.byConstraint).toEqual([3000, 3600]);
    expect(best.best.throughput).toBeCloseTo(3600, 9);
    expect(lpMix(XY_PRODUCTS, XY_RESOURCES).throughput - best.best.throughput).toBeCloseTo(800, 9);
    // mutation: on P&Q (one constraint) the best choice matches the LP — the rule is not broken at all
    const pq = bestSingleConstraintMix(PQ_PRODUCTS, PQ_RESOURCES);
    expect(pq.best.throughput).toBeCloseTo(lpMix(PQ_PRODUCTS, PQ_RESOURCES).throughput, 9);
  });

  it('анти-гейминг: план ЛП допустим, спрос не превышен, отрицательный выпуск отвергается', () => {
    const lp = lpMix(XY_PRODUCTS, XY_RESOURCES);
    expect(lp.feasible).toBe(true);
    expect(lp.resourceUsed).toEqual([120, 120]);
    const cheat = evaluateMix(XY_PRODUCTS, XY_RESOURCES, [60, 60]);
    expect(cheat.feasible).toBe(false);
    expect(cheat.violations.length).toBe(2); // both resources are exceeded
    const negative = evaluateMix(XY_PRODUCTS, XY_RESOURCES, [-1, 10]);
    expect(negative.feasible).toBe(false);
    /**
     * The first version checked demand violation with the plan [0, 61] at
     * capacities of 120 — but that plan also violates resource R2 (122 > 120), so
     * the mutant "do not check demand at all" stayed green. A textbook case of
     * "mutate EVERY conjunct". Resources here are deliberately non-binding so that
     * demand alone answers.
     */
    const roomy: MixResource[] = [{ id: 'R1', capacity: 1000 }, { id: 'R2', capacity: 1000 }];
    const overDemand = evaluateMix(XY_PRODUCTS, roomy, [0, 61]);
    expect(overDemand.feasible).toBe(false);
    expect(overDemand.violations).toEqual(['Y: выпуск 61 выше спроса 60']);
    expect(evaluateMix(XY_PRODUCTS, roomy, [0, 60]).feasible).toBe(true); // the boundary is allowed
  });
});

describe('🔴 М33.3 перебор: насколько часто эвристика ToC расходится с ЛП', () => {
  /**
   * A single anchor could be a curiosity. Hence an exhaustive grid sweep:
   * two products × two resources, all combinations of throughput, consumption
   * rates and capacity. Three claims are checked, all three by measurement, not
   * by faith.
   */
  const T_GRID = [40, 50, 60];
  const A_GRID = [1, 2, 3];
  const CAP2_GRID = [100, 120, 150];

  interface Row { gap: number; overloaded: number }
  const rows: Row[] = [];
  for (const t1 of T_GRID) for (const t2 of T_GRID)
    for (const a11 of A_GRID) for (const a12 of A_GRID)
      for (const a21 of A_GRID) for (const a22 of A_GRID)
        for (const cap2 of CAP2_GRID) {
          const products: MixProduct[] = [
            { id: 'X', throughputPerUnit: t1, usage: [a11, a21], demand: 60 },
            { id: 'Y', throughputPerUnit: t2, usage: [a12, a22], demand: 60 },
          ];
          const resources: MixResource[] = [{ id: 'R1', capacity: 120 }, { id: 'R2', capacity: cap2 }];
          const cmp = compareMix(products, resources);
          rows.push({ gap: cmp.gap, overloaded: cmp.overloadedResources });
        }

  it(`перебрано ${rows.length} конфигураций; эвристика НИ РАЗУ не превзошла ЛП`, () => {
    expect(rows.length).toBe(2187);
    for (const r of rows) expect(r.gap).toBeGreaterThan(-1e-7);
  });

  it('ЗАМЕР: расходятся 466 из 2187 (21.3%), максимальная потеря — 1600 (40% от ЛП)', () => {
    /**
     * The numbers are pinned as a MEASUREMENT, not an estimate: the sweep is
     * deterministic, and any shift in the heuristic, the simplex or the definition
     * of load will show up immediately.
     */
    const diverging = rows.filter((r) => r.gap > 1e-7);
    expect(diverging.length).toBe(466);
    expect(rows.filter((r) => r.overloaded === 0).length).toBe(18);
    const worst = Math.max(...diverging.map((r) => r.gap));
    expect(worst).toBeCloseTo(1600, 6);
  });

  it('худшая найденная конфигурация: эвристика 2400 против 4000 у ЛП', () => {
    /**
     * X: T=40, 1 h on R1, 2 h on R2. Y: T=60, 2 h on R1, 1 h on R2. Both resources
     * have 120 h, demand is 60 each. The loads are equal (1.5 and 1.5) — no
     * "bottleneck" can be named in principle. The heuristic on R1 takes X (T/CU 40
     * versus 30) and drains R2 dry; the LP makes 40 of each and gets 66.7% more.
     */
    const products: MixProduct[] = [
      { id: 'X', throughputPerUnit: 40, usage: [1, 2], demand: 60 },
      { id: 'Y', throughputPerUnit: 60, usage: [2, 1], demand: 60 },
    ];
    const resources: MixResource[] = [{ id: 'R1', capacity: 120 }, { id: 'R2', capacity: 120 }];
    const cmp = compareMix(products, resources);
    expect(cmp.heuristic.x).toEqual([60, 0]);
    expect(cmp.heuristic.throughput).toBeCloseTo(2400, 9);
    expect(cmp.lp.x[0]).toBeCloseTo(40, 9);
    expect(cmp.lp.x[1]).toBeCloseTo(40, 9);
    expect(cmp.lp.throughput).toBeCloseTo(4000, 9);
    expect(cmp.gap).toBeCloseTo(1600, 9);
    expect(cmp.gapPct).toBeCloseTo(40, 6);
    // independent route — vertex enumeration
    expect(bruteForce2D([40, 60], [[1, 2], [2, 1], [1, 0], [0, 1]], [120, 120, 60, 60])).toBeCloseTo(4000, 9);
    // and again: the best choice of a SINGLE bottleneck does not save it either
    expect(Math.max(...bestSingleConstraintMix(products, resources).byConstraint)).toBeLessThan(4000 - 1e-6);
  });

  it('🔴 ТЕОРЕМА замером: при ОДНОМ перегруженном ресурсе расхождений НЕТ ни одного', () => {
    /**
     * This is no coincidence: with a single binding constraint the T/CU rule is
     * exactly the greedy algorithm for the fractional knapsack, which is provably
     * optimal. What breaks is the multiplicity of constraints, not the idea of
     * priority itself.
     */
    const single = rows.filter((r) => r.overloaded === 1);
    expect(single.length).toBe(369);
    expect(single.filter((r) => r.gap > 1e-7).length).toBe(0);

    // MUTATION: the same sample with TWO overloaded resources does contain divergences —
    // so the zero above is not a consequence of there being no divergences anywhere
    const multi = rows.filter((r) => r.overloaded >= 2);
    expect(multi.length).toBe(1800);
    expect(multi.filter((r) => r.gap > 1e-7).length).toBe(466);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// SHADOW PRICES: the price of elevating the bottleneck and the limits of its validity
// ─────────────────────────────────────────────────────────────────────────────

describe('Ф33 теневая цена = цена расширения горлышка, но только В ДИАПАЗОНЕ', () => {
  it('Wyndor, ограничение 2: цена 1.5 действует на [6, 18] — выведено руками', () => {
    /**
     * Manual derivation (independent route): while x₁ ≤ 4 and x₁ ≥ 0, the optimum
     * gives x₂ = b₂/2, x₁ = (18−b₂)/3, z = 18 + 1.5·b₂. The condition x₁ ≤ 4 ⇒
     * b₂ ≥ 6; the condition x₁ ≥ 0 ⇒ b₂ ≤ 18. So the range is b₂ ∈ [6, 18], i.e. −6/+6.
     */
    const r = rhsRange(WYNDOR.c, WYNDOR.A, WYNDOR.b, 1);
    expect(r.shadowPrice).toBeCloseTo(1.5, 9);
    expect(r.allowableIncrease).toBeCloseTo(6, 6);
    expect(r.allowableDecrease).toBeCloseTo(6, 6);
    expect(r.upper).toBeCloseTo(18, 6);
    expect(r.lower).toBeCloseTo(6, 6);
  });

  it('ПОЛОВИНА 1 — внутри диапазона прирост ровно y·δ на каждом шаге', () => {
    const base = simplexMax(WYNDOR.c, WYNDOR.A, WYNDOR.b);
    for (const delta of [0.5, 1, 3, 5.9, 6]) {
      const b = [...WYNDOR.b];
      b[1] += delta;
      expect(simplexMax(WYNDOR.c, WYNDOR.A, b).z - base.z).toBeCloseTo(1.5 * delta, 6);
    }
    expect(simplexMax(WYNDOR.c, WYNDOR.A, [4, 18, 18]).z).toBeCloseTo(45, 9);
  });

  it('🔴 ПОЛОВИНА 2 — за границей цена НЕ действует: сверху 0, снизу 2.5', () => {
    const r = rhsRange(WYNDOR.c, WYNDOR.A, WYNDOR.b, 1);
    expect(r.rateAbove).toBeCloseTo(0, 6);
    expect(r.rateAbove).toBeLessThan(r.shadowPrice - 1e-6);
    expect(r.rateBelow).toBeCloseTo(2.5, 6);
    expect(r.rateBelow).toBeGreaterThan(r.shadowPrice + 1e-6);

    // direct check: beyond the upper bound +6 units of resource give ZERO, not +9
    const base = simplexMax(WYNDOR.c, WYNDOR.A, WYNDOR.b).z;
    expect(simplexMax(WYNDOR.c, WYNDOR.A, [4, 24, 18]).z - base).toBeCloseTo(9, 9);
    expect(simplexMax(WYNDOR.c, WYNDOR.A, [4, 24, 18]).z - base).not.toBeCloseTo(1.5 * 12, 3);
    // and below the lower bound (b₂ = 6) the losses go FASTER than promised:
    // the next −2 units cost 5, not 3 = 1.5·2
    const atLower = simplexMax(WYNDOR.c, WYNDOR.A, [4, 6, 18]).z;
    expect(atLower).toBeCloseTo(27, 9);
    expect(base - atLower).toBeCloseTo(1.5 * 6, 9); // inside the range — exactly at the price
    expect(atLower - simplexMax(WYNDOR.c, WYNDOR.A, [4, 4, 18]).z).toBeCloseTo(5, 9);
  });

  it('неактивное ограничение: цена 0, вверх без предела, вниз только до 2', () => {
    const r = rhsRange(WYNDOR.c, WYNDOR.A, WYNDOR.b, 0);
    expect(r.shadowPrice).toBeCloseTo(0, 9);
    expect(r.allowableIncrease).toBe(Number.POSITIVE_INFINITY);
    expect(r.increaseCapped).toBe(true);
    expect(r.allowableDecrease).toBeCloseTo(2, 6); // x₁ = 2 at the optimum — that is the whole margin
    expect(r.rateBelow).toBeCloseTo(3, 6); // below 2 every unit already costs 3
  });

  it('🔴 МУТАЦИЯ: подмена теневой цены схлопывает диапазон в ноль', () => {
    /**
     * If the price were computed wrong (say 1.6 instead of 1.5), the predicate
     * "the forecast holds" would break immediately and the range would collapse.
     * We check that with a local copy of the search with a substituted price —
     * rhsRange itself is not touched.
     */
    const rangeWith = (y: number): number => {
      const base = simplexMax(WYNDOR.c, WYNDOR.A, WYNDOR.b).z;
      const holds = (d: number): boolean => {
        const b = [...WYNDOR.b];
        b[1] = WYNDOR.b[1]! + d;
        return Math.abs(simplexMax(WYNDOR.c, WYNDOR.A, b).z - (base + y * d)) <= 1e-9 * Math.max(1, base);
      };
      let lo = 0;
      let hi = 16;
      for (let k = 0; k < 60; k++) {
        const mid = (lo + hi) / 2;
        if (holds(mid)) lo = mid; else hi = mid;
      }
      return lo;
    };
    expect(rangeWith(1.5)).toBeCloseTo(6, 6);
    expect(rangeWith(1.6)).toBeLessThan(1e-6);
    expect(rangeWith(1.4)).toBeLessThan(1e-6);
  });
});

describe('🔴 Ф33 стык ToC и двойственности: теневая цена — это T/CU маржинального продукта', () => {
  it('P&Q: цена минуты ресурса B = $2 = T/CU продукта Q, а не самого выгодного P', () => {
    const e = elevationPrice(PQ_PRODUCTS, PQ_RESOURCES, 0);
    expect(e.resourceId).toBe('B');
    expect(e.shadowPrice).toBeCloseTo(2, 9); // = 60/30, the T/CU of product Q
    expect(e.shadowPrice).not.toBeCloseTo(3, 6); // and NOT 45/15 — that is the trap
  });

  it('диапазон покупки мощности: +600 мин имеют смысл, дальше цена падает до нуля', () => {
    const e = elevationPrice(PQ_PRODUCTS, PQ_RESOURCES, 0);
    expect(e.allowableIncrease).toBeCloseTo(600, 4); // demand for Q runs out at 3000 min
    expect(e.worthBuying).toBeCloseTo(600, 4);
    expect(e.maxGain).toBeCloseTo(1200, 3);
    expect(e.rateAbove).toBeCloseTo(0, 4);

    // independent check: at 3000 min all demand is covered, throughput 7500 = 6300 + 1200
    const wider = lpMix(PQ_PRODUCTS, [{ id: 'B', capacity: 3000 }]);
    expect(wider.throughput).toBeCloseTo(7500, 9);
    expect(wider.x).toEqual([100, 50]);
    // and another +600 on top gives nothing more
    expect(lpMix(PQ_PRODUCTS, [{ id: 'B', capacity: 3600 }]).throughput).toBeCloseTo(7500, 9);
  });

  it('🔴 ниже диапазона цена минуты РАСТЁТ до $3 — это T/CU уже продукта P', () => {
    const e = elevationPrice(PQ_PRODUCTS, PQ_RESOURCES, 0);
    expect(e.allowableDecrease).toBeCloseTo(900, 4); // at 1500 min Q goes to zero
    expect(e.rateBelow).toBeCloseTo(3, 4);
    // hand check: at 1500 min only P is made, 100 units, throughput 4500
    const tight = lpMix(PQ_PRODUCTS, [{ id: 'B', capacity: 1500 }]);
    expect(tight.throughput).toBeCloseTo(4500, 9);
    expect(tight.x).toEqual([100, 0]);
    expect(6300 - tight.throughput).toBeCloseTo(2 * 900, 9); // exactly y·Δ, the range holds
    // and lower still — already 3 per minute: from 1500 to 1200 we lose 900, not 600
    expect(tight.throughput - lpMix(PQ_PRODUCTS, [{ id: 'B', capacity: 1200 }]).throughput).toBeCloseTo(900, 9);
  });

  it('на конфигурации X/Y цены обоих ресурсов положительны — расширять надо ОБА', () => {
    const e1 = elevationPrice(XY_PRODUCTS, XY_RESOURCES, 0);
    const e2 = elevationPrice(XY_PRODUCTS, XY_RESOURCES, 1);
    expect(e1.shadowPrice).toBeCloseTo(70 / 3, 9);
    expect(e2.shadowPrice).toBeCloseTo(40 / 3, 9);
    expect(e1.allowableIncrease).toBeGreaterThan(0);
    expect(e2.allowableIncrease).toBeGreaterThan(0);
    // and this is exactly what the one-dimensional ToC heuristic cannot tell
    expect(compareMix(XY_PRODUCTS, XY_RESOURCES).heuristicOptimal).toBe(false);
  });
});
