import { describe, it, expect } from 'vitest';
import { REF_FORMULAS, REF_PRINCIPLES, REF_TERMS } from '@ops/tasks';
import { simulate, type NetworkCfg, type StaffingSchedule } from '@ops/core';
import { averagingTrap, psaSchedule, mmc, erlangA, mg1ps, switchBreakEven, PSA_MIN_STEP_SERVICES } from '@ops/analytic';

/**
 * REFERENCE × ENGINE: cards of corpus section 9 (mechanisms of the tool).
 *
 * Modelled on the "reference" block in packages/core/src/batch.test.ts, but here the card is read
 * DIRECTLY (solver sees @ops/tasks, @ops/core and @ops/analytic): the visible formula string and
 * the engine number are checked in one test — a typo in the card or a shift in the engine fails it.
 * The corpus §9 numbers (15.83 → 15.13 / 7.64; 0.152 / 1.609; 4.74 / 5.99; 19.6%) were measured by THESE scenes.
 */

const card = <T extends { id: string }>(coll: readonly T[], id: string): T => {
  const x = coll.find((c) => c.id === id);
  expect(x, `нет карточки ${id}`).toBeTruthy();
  return x!;
};

/** One person from the pool at station S; an arrival every 3 h, 0.5 h of work. */
function shiftNet(staffing: StaffingSchedule, speed = 1): NetworkCfg {
  return {
    nodes: [
      { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 3 }, route: 'S' },
      { id: 'S', kind: 'station', servers: 1, staffedBy: 'pool', service: { kind: 'exponential', mean: 0.5 }, out: [{ to: 'SINK', prob: 1 }] },
      { id: 'SINK', kind: 'sink' },
    ],
    resources: [{ id: 'R1', skills: { S: speed }, staffing }],
  };
}

describe('С2 × справочник: скорость не лечит дыру в смене (p-speed-does-not-cure-staffing-gap, t-wait-cause)', () => {
  it('смена 8 из 24: ожидание в основном «нет в смене»; вдвое быстрее — p95 почти тот же, вдвое длиннее смена — p95 вдвое меньше', () => {
    expect(card(REF_PRINCIPLES, 'p-speed-does-not-cure-staffing-gap').statement).toContain('скорость не лечит дыру в смене');
    expect(card(REF_TERMS, 't-wait-cause').definition).toContain('«нет в смене»');
    const RUN = { seed: 20261106, warmup: 240, horizon: 24 * 400, telemetry: { bucket: 24, waitCause: true } };
    const day8: StaffingSchedule = { period: 24, steps: [{ until: 8, servers: 1 }, { until: 24, servers: 0 }] };
    const day16: StaffingSchedule = { period: 24, steps: [{ until: 16, servers: 1 }, { until: 24, servers: 0 }] };
    const base = simulate(shiftNet(day8), RUN);
    const fast = simulate(shiftNet(day8, 2), RUN);
    const longer = simulate(shiftNet(day16), RUN);
    const wc = base.stations[0]!.waitCause!;
    expect(wc.offShift, 'главная причина — «нет в смене»').toBeGreaterThan(0.75);
    expect(wc.offShift + wc.busy + wc.blocked + wc.other).toBeCloseTo(1, 9);
    // corpus §9.1.1: 15.83 → 15.13 (−4%) versus 15.83 → 7.64 (−52%)
    expect(base.leadP95).toBeCloseTo(15.83, 1);
    expect(fast.leadP95).toBeCloseTo(15.13, 1);
    expect(longer.leadP95).toBeCloseTo(7.64, 1);
    const gainSpeed = 1 - fast.leadP95 / base.leadP95;
    const gainHours = 1 - longer.leadP95 / base.leadP95;
    expect(gainSpeed, 'ускорение вдвое почти не помогает').toBeLessThan(0.1);
    expect(gainHours, 'часы помогают').toBeGreaterThan(0.4);
  });
});

describe('С2 × справочник: f-psa и ловушка усреднения (p-average-capacity-hides-the-gap)', () => {
  const sched = { period: 24, steps: [{ until: 12, servers: 1 }, { until: 24, servers: 3 }] };

  it('видимая формула = psaSchedule(): Σ Lq_M/M/c · d_i / T, посчитанная независимо через mmc()', () => {
    const f = card(REF_FORMULAS, 'f-psa');
    expect(f.formula).toContain('Lq_PSA = Σ Lq_M/M/c(λ, μ, c_i) · d_i / T');
    expect(f.conditions).toContain(`каждая ступень длиннее ${PSA_MIN_STEP_SERVICES} средних обслуживаний`);
    const byHand = (mmc(0.8, 1, 1).Lq * 12 + mmc(0.8, 1, 3).Lq * 12) / 24;
    const r = psaSchedule(sched, 0.8, 1);
    expect(r.applicable).toBe(true);
    expect(r.Lq).toBeCloseTo(byHand, 12);
    expect(r.Lq).toBeCloseTo(1.609, 3); // corpus §9.3
  });

  it('вес — по ДЛИТЕЛЬНОСТИ ступени, а не поровну: треть периода один человек, две трети — трое', () => {
    // mutation: on equal steps (12 + 12) weighting "by time" is indistinguishable from "equally" — an uneven example is needed
    const uneven = { period: 240, steps: [{ until: 80, servers: 1 }, { until: 240, servers: 3 }] }; // steps ≥ 10 services
    const a = mmc(0.8, 1, 1).Lq, b = mmc(0.8, 1, 3).Lq;
    const byTime = (a * 80 + b * 160) / 240;
    const bySteps = (a + b) / 2;
    expect(Math.abs(byTime - bySteps), 'пример действительно различает два веса').toBeGreaterThan(0.4);
    expect(psaSchedule(uneven, 0.8, 1).Lq).toBeCloseTo(byTime, 12);
    expect(card(REF_FORMULAS, 'f-psa').variables.find((v) => v.sym === 'd_i')!.meaning).toContain('по ВРЕМЕНИ');
  });

  it('условия карточки — те, по которым PSA отказывает: перегруженная ступень, короткая ступень, нет периода', () => {
    expect(psaSchedule({ period: 24, steps: [{ until: 12, servers: 0 }, { until: 24, servers: 3 }] }, 0.8, 1).applicable).toBe(false);
    expect(psaSchedule({ period: 2, steps: [{ until: 1, servers: 2 }, { until: 2, servers: 3 }] }, 0.8, 1).applicable).toBe(false);
    expect(psaSchedule({ steps: [{ until: 24, servers: 3 }] }, 0.8, 1).applicable).toBe(false);
  });

  /**
   * MEASUREMENT CORRECTED THE PLAN: the first version of this test claimed "the simulation is worse than both
   * models" and failed — with day-long steps (12 services) the engine gave Lq ≈ 0.54, while PSA gave 1.609
   * (a threefold overestimate). Corpus §9.3 was rewritten from the table: the naive model ALWAYS underestimates,
   * PSA is accurate only on long steps.
   */
  const desLq = (period: number): number => {
    const s = { period, steps: [{ until: period / 2, servers: 1 }, { until: period, servers: 3 }] };
    return simulate({
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 / 0.8 }, route: 'S' },
        { id: 'S', kind: 'station', servers: 3, staffing: s, service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
    }, { seed: 11, warmup: 1000, horizon: 400_000 }).stations[0]!.Lq;
  };

  it('средняя мощность прячет провал: наивная M/M/2 оптимистичнее и PSA (×10), и замера — при ступенях от суток и длиннее', () => {
    const t = averagingTrap(sched, 0.8, 1);
    expect(t.naiveServers).toBe(2);
    expect(t.naiveLq).toBeCloseTo(0.152, 3);
    expect(t.ratio).toBeGreaterThan(10);
    const short = desLq(24);
    const long = desLq(2400);
    expect(short, 'сутки: замер в 3+ раза больше наивной модели').toBeGreaterThan(t.naiveLq * 3);
    expect(long, 'длинные ступени: замер в 9+ раз больше наивной модели').toBeGreaterThan(t.naiveLq * 9);
    expect(card(REF_PRINCIPLES, 'p-average-capacity-hides-the-gap').statement).toContain('среднее число людей за сутки этого провала не видит');
  });

  /**
   * "For ANY step length" was DISPROVED: with steps of one or two services the measurement is BELOW the
   * naive model — work in progress is finished past the end of the step, so actual capacity exceeds the schedule.
   * The card and corpus §9.3 state this with the condition; the scene holds both sides.
   */
  it('ревью С2: ступени в 1–2 обслуживания — замер НИЖЕ наивной модели, ступени по 3 — уже выше', () => {
    const t = averagingTrap(sched, 0.8, 1);
    expect(desLq(1), 'период 1 (ступени по ½)').toBeLessThan(t.naiveLq * 0.7);
    expect(desLq(2), 'период 2 (ступени по 1)').toBeLessThan(t.naiveLq);
    expect(desLq(6), 'период 6 (ступени по 3)').toBeGreaterThan(t.naiveLq * 1.3);
    const pr = card(REF_PRINCIPLES, 'p-average-capacity-hides-the-gap');
    expect(pr.meaning).toContain('НИЖЕ наивной модели');
    expect(pr.meaning).not.toContain('всегда больше');
    expect(pr.statement).toContain('когда ступени длиннее нескольких обслуживаний');
  });

  it('PSA точна на длинных ступенях (±5%), а на суточных при ρ = 0,8 завышает втрое — порог 10 обслуживаний не достаточен', () => {
    const psa = psaSchedule(sched, 0.8, 1);
    const short = desLq(24);
    const long = desLq(2400);
    expect(Math.abs(long - psa.Lq) / psa.Lq, 'ступени по 1200 обслуживаний').toBeLessThan(0.05);
    expect(psa.applicable, 'по порогу кода PSA «применима» и на сутках').toBe(true);
    expect(psa.Lq / short, 'на сутках PSA завышает в 2,5+ раза').toBeGreaterThan(2.5);
    expect(card(REF_FORMULAS, 'f-psa').onViolation).toContain('НЕОБХОДИМОЕ, а не достаточное');
  });
});

describe('С2 × справочник: квантили не складываются и не усредняются (p-quantiles-dont-add)', () => {
  /** Quantile of the sum of two independent Exp(1) (Erlang-2): 1 − e^{−x}(1 + x) = q — by bisection. */
  const erlang2Q = (q: number): number => {
    let lo = 0, hi = 50;
    for (let i = 0; i < 200; i++) { const m = (lo + hi) / 2; if (1 - Math.exp(-m) * (1 + m) < q) lo = m; else hi = m; }
    return lo;
  };
  /** Quantile of an equal mixture of Exp(1) and Exp(3). */
  const mixQ = (q: number): number => {
    let lo = 0, hi = 100;
    for (let i = 0; i < 200; i++) { const m = (lo + hi) / 2; if (1 - 0.5 * Math.exp(-m) - 0.5 * Math.exp(-m / 3) < q) lo = m; else hi = m; }
    return lo;
  };

  it('два шага ~Exp(1): движок даёт p95 прохода ≈ квантиль Эрланга-2 (4,74), а сумма p95 шагов — 5,99', () => {
    expect(card(REF_PRINCIPLES, 'p-quantiles-dont-add').ru).toBe('Квантили не складываются и не усредняются');
    const sumOfP95 = 2 * Math.log(20);
    const truth = erlang2Q(0.95);
    expect(truth).toBeCloseTo(4.74, 2);
    expect(sumOfP95).toBeCloseTo(5.99, 2);
    const r = simulate({
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 }, route: 'T1' },
        { id: 'T1', kind: 'transit', time: { kind: 'exponential', mean: 1 }, out: [{ to: 'T2', prob: 1 }] },
        { id: 'T2', kind: 'transit', time: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
    } as NetworkCfg, { seed: 5, warmup: 100, horizon: 60_000 });
    expect(Math.abs(r.leadP95 - truth) / truth, 'движок = точный квантиль суммы').toBeLessThan(0.03);
    expect(r.leadP95, 'сумма p95 шагов переобещает срок').toBeLessThan(sumOfP95 * 0.85);
  });

  it('смесь двух групп поровну: p95 общего потока (≈6,9) больше среднего p95 групп (5,99)', () => {
    const mean = (Math.log(20) + 3 * Math.log(20)) / 2;
    expect(mean).toBeCloseTo(5.99, 2);
    expect(mixQ(0.95)).toBeCloseTo(6.9, 1);
    expect(mixQ(0.95)).toBeGreaterThan(mean * 1.1);
  });
});

describe('С2 × справочник: f-erlang-a — P(уход) = θ·Lq/λ', () => {
  it('видимое тождество = erlangA(); движок с экспоненциальным терпением даёт ту же долю ушедших', () => {
    const f = card(REF_FORMULAS, 'f-erlang-a');
    expect(f.formula).toContain('P(уход) = θ · Lq / λ');
    expect(f.formula).toContain('поток обслуженных = λ · (1 − P(уход))');
    const lambda = 12, mu = 1, c = 10, theta = 0.5;
    const ea = erlangA(lambda, mu, c, theta);
    expect(ea.pAbandon).toBeCloseTo((theta * ea.Lq) / lambda, 12);
    expect(ea.throughput).toBeCloseTo(lambda * (1 - ea.pAbandon), 12);
    expect(ea.pAbandon).toBeCloseTo(0.196, 3); // corpus §9.5: 19.6%
    const r = simulate({
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 / lambda }, patience: { kind: 'exponential', mean: 1 / theta }, route: 'S' },
        { id: 'S', kind: 'station', servers: c, service: { kind: 'exponential', mean: 1 / mu }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
    }, { seed: 20261106, warmup: 2000, horizon: 40_000 });
    const share = (r.abandoned ?? 0) / r.arrivals;
    expect(Math.abs(share - ea.pAbandon) / ea.pAbandon, 'движок против формулы').toBeLessThan(0.05);
    // the same identity INSIDE the engine — a second route: share abandoned = θ · Lq_measured / λ
    expect(Math.abs(share - (theta * r.stations[0]!.Lq) / lambda) / share).toBeLessThan(0.05);
  });
});

describe('С2 × справочник: f-ps-sojourn — W = τ/(1−ρ), нечувствительность к форме работы', () => {
  it('видимая формула = mg1ps(); движок с k = 64 и разбросом работы cv = 2 — в пределах 5%', () => {
    const f = card(REF_FORMULAS, 'f-ps-sojourn');
    expect(f.formula).toContain('W = τ / (1 − ρ)');
    expect(f.formula).toContain('L = ρ / (1 − ρ)');
    const lambda = 0.7, tau = 1;
    const ps = mg1ps(lambda, tau);
    expect(ps.W).toBeCloseTo(tau / (1 - lambda * tau), 12);
    expect(ps.L).toBeCloseTo((lambda * tau) / (1 - lambda * tau), 12);
    const r = simulate({
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 / lambda }, route: 'A' },
        { id: 'A', kind: 'station', servers: 1, staffedBy: 'pool', service: { kind: 'lognormal', mean: tau, cv: 2 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
      resources: [{ id: 'R1', skills: { A: 1 }, concurrency: 64 }],
    }, { seed: 909, warmup: 3000, horizon: 63_000 });
    const W = r.leadTimes.reduce((a, x) => a + x, 0) / r.leadTimes.length;
    expect(Math.abs(W - ps.W) / ps.W).toBeLessThan(0.05);
  });

  it('цена переключения: switchBreakEven — оценка сверху, α* = 1/λ − τ (onViolation карточки)', () => {
    expect(card(REF_FORMULAS, 'f-ps-sojourn').onViolation).toContain('оценка СВЕРХУ');
    const b = switchBreakEven(0.7, 1, 0.2);
    expect(b.costAtSaturation).toBeCloseTo(1 / 0.7 - 1, 12);
    expect(b.rhoWithSwitching).toBeCloseTo(0.7 * 1.2, 12);
  });
});

describe('С2 × справочник: закрепление разъединяет очередь (p-ownership-unpools-the-queue)', () => {
  it('«ждать своего» 50/50 ≈ две M/M/1 (Wq ≈ 1,8), «любой свободный» ≈ M/M/2 (Wq ≈ 0,675)', () => {
    expect(card(REF_PRINCIPLES, 'p-ownership-unpools-the-queue').statement).toContain('обратный пулинг');
    const net = (dispatch?: Record<string, unknown>): NetworkCfg => ({
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 }, route: 'S' },
        { id: 'S', kind: 'station', servers: 1, staffedBy: 'pool', service: { kind: 'exponential', mean: 1.2 }, out: [{ to: 'SINK', prob: 1 }], ...(dispatch ? { dispatch } : {}) } as NetworkCfg['nodes'][number],
        { id: 'SINK', kind: 'sink' },
      ],
      resources: [{ id: 'A', skills: { S: 1 } }, { id: 'B', skills: { S: 1 } }],
    });
    const RUN = { seed: 77, warmup: 2000, horizon: 80_000 };
    const owner = simulate(net({ mode: 'owner', shares: { A: 1, B: 1 } }), RUN).stations[0]!.Wq;
    const any = simulate(net(), RUN).stations[0]!.Wq;
    const mu = 1 / 1.2;
    const twoMm1 = (0.5 / mu) / (mu - 0.5); // Wq of M/M/1 at λ = 0.5
    expect(twoMm1).toBeCloseTo(1.8, 9);
    expect(mmc(1, mu, 2).Wq).toBeCloseTo(0.675, 3);
    expect(Math.abs(owner - twoMm1) / twoMm1).toBeLessThan(0.08);
    expect(Math.abs(any - 0.675) / 0.675).toBeLessThan(0.08);
    expect(owner / any, 'закрепление в разы дороже').toBeGreaterThan(2);
  });

  it('ревью С2: при «ждать своего» ожидание своего ЗАНЯТОГО человека — «все заняты», а не «прочее»', () => {
    const net: NetworkCfg = {
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 }, route: 'S' },
        { id: 'S', kind: 'station', servers: 1, staffedBy: 'pool', service: { kind: 'exponential', mean: 1.2 }, out: [{ to: 'SINK', prob: 1 }], dispatch: { mode: 'owner', shares: { A: 1, B: 1 } } } as NetworkCfg['nodes'][number],
        { id: 'SINK', kind: 'sink' },
      ],
      resources: [{ id: 'A', skills: { S: 1 } }, { id: 'B', skills: { S: 1 } }],
    };
    for (const seed of [1, 2, 3]) {
      const wc = simulate(net, { seed, warmup: 2000, horizon: 40_000, telemetry: { bucket: 24, waitCause: true } }).stations[0]!.waitCause!;
      expect(wc.busy, `сид ${seed}`).toBeGreaterThan(0.99);
      expect(wc.other, `сид ${seed}`).toBeLessThan(0.01);
    }
    expect(card(REF_TERMS, 't-wait-cause').definition).toContain('занят — «все заняты», даже если соседи свободны');
    expect(card(REF_TERMS, 't-wait-cause').definition).not.toContain('своего хозяина');
    expect(card(REF_PRINCIPLES, 'p-ownership-unpools-the-queue').application).not.toContain('как «прочее»');
    // "by list" — one order per step: the engine does not model "own first", and the card says so
    expect(card(REF_PRINCIPLES, 'p-ownership-unpools-the-queue').application).toContain('один порядок людей на весь шаг');
    expect(card(REF_PRINCIPLES, 'p-ownership-unpools-the-queue').application).not.toContain('(свой первым, остальные — если он занят)');
  });
});

describe('С2 × справочник: терпение — общий запас на жизнь заявки (t-patience)', () => {
  it('карточка не обещает «дождавшаяся не уходит»; семантику бюджета стережёт сцена движка patience.test.ts («ровно 1 уход, а не 0»)', () => {
    const t = card(REF_TERMS, 't-patience').definition;
    expect(t).not.toContain('Дождавшаяся уже не уходит');
    expect(t).toContain('общий запас на всю её жизнь в сети');
    expect(card(REF_FORMULAS, 'f-erlang-a').onViolation).toContain('Формула — для одного шага');
    expect(card(REF_FORMULAS, 'f-erlang-a').onViolation).not.toContain('Буфер при уходах не помогает');
  });
});

describe('С2 × справочник: отсутствие подряд стоит дороже мелкого (p-connected-absence-waits-longer)', () => {
  it('та же доля «на месте» 0,5: блок сутки — ожидание больше чем втрое против розыгрыша по часу', () => {
    expect(card(REF_PRINCIPLES, 'p-connected-absence-waits-longer').statement).toContain('оптимистичная оценка ожидания'); // the "lower bound" wording came from a single scene
    const net = (extra: Record<string, unknown>): NetworkCfg => ({
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 2 }, route: 'S' },
        { id: 'S', kind: 'station', servers: 1, staffedBy: 'pool', service: { kind: 'exponential', mean: 0.5 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
      resources: [{ id: 'R1', skills: { S: 1 }, staffing: { period: 1, steps: [{ until: 1, servers: 1, presence: 0.5 }] }, ...extra }],
    });
    const RUN = { seed: 20261106, warmup: 240, horizon: 24 * 400 };
    const blink = simulate(net({}), RUN);
    const daily = simulate(net({ presenceBlock: 24 }), RUN);
    const share = (r: typeof blink) => r.resources!.find((x) => x.id === 'R1')!.availableShare!;
    expect(Math.abs(share(blink) - 0.5)).toBeLessThan(0.06);
    expect(Math.abs(share(daily) - 0.5)).toBeLessThan(0.06);
    expect(daily.stations[0]!.Wq).toBeGreaterThan(blink.stations[0]!.Wq * 3);
  });
});
