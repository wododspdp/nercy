/**
 * Locks for "where the uncertainty comes from".
 *
 * The main disease is a DEGENERATE SCENE: a claim holds
 * by accident. For the tornado this is especially dangerous — on a network where all stations are
 * identical, "the tornado works" is indistinguishable from "the tornado returned the first node".
 * So the main scene (`divergentScene`) is built so that three questions
 * give THREE DIFFERENT nodes, and this is checked with numbers, not by eye.
 */
import { describe, it, expect } from 'vitest';
import { replicate, type RunResult } from '@ops/core';
import { toNetworkCfg, SANDBOX_SINK, SANDBOX_SRC, defaultSandboxNet, type SandboxNet } from './sandbox.js';
import {
  listSensitivityParams, shiftParam, isIntegerParam,
  planTornado, runTornado, tornadoTop, pairedElasticity, crnGainOf,
  decomposeVariance, VARIANCE_RESIDUAL_ID,
  splitUncertainty, uncertaintyVerdict, divergenceVerdict, tornadoCaption, tornadoRowText,
  omissionNote, overHundredNote,
  paramRelSe,
  divergentScene, DIVERGENT_CFG, DIVERGENT_SEEDS,
  TORNADO_EVENT_BUDGET, TORNADO_MAX_PARAMS, TORNADO_DEFAULT_SHIFT, MIN_ARM_FRACTION,
  UNCERTAINTY_DOMINANCE, UNCERTAINTY_NEGLIGIBLE,
  type SensRunCfg,
} from './sensitivity.js';

const leadsOf = (net: SandboxNet, cfg: SensRunCfg, seed = cfg.seed): number[] =>
  replicate(toNetworkCfg(net), { seed, R: cfg.R, warmup: cfg.warmup, horizon: cfg.horizon }).map((r) => r.leadMean);

/* ═══════════ 1. levers: blocked ones are VISIBLE, not dropped ═══════════ */

describe('Ф51-Б3 рычаги сети', () => {
  it('перечисляет рычаги источника и каждой станции', () => {
    const net = divergentScene();
    const ids = listSensitivityParams(net).map((p) => p.id);
    expect(ids).toContain(`${SANDBOX_SRC}.lambda`);
    expect(ids).toContain(`${SANDBOX_SRC}.cv`);
    for (const st of ['SLOW', 'FRAGILE', 'RARE']) {
      expect(ids).toContain(`${st}.tau`);
      expect(ids).toContain(`${st}.cv`);
      expect(ids).toContain(`${st}.servers`);
      expect(ids).toContain(`${st}.buffer`);
    }
    // a routing split exists only where there are ≥ 2 edges
    expect(ids).toContain('FRAGILE>RARE.route');
    expect(ids).toContain(`FRAGILE>${SANDBOX_SINK}.route`);
    expect(ids.some((i) => i.startsWith('SLOW>'))).toBe(false);
  });

  it('«нет ответа» названо ПРИЧИНОЙ, а не молчаливым пропуском', () => {
    const net = divergentScene();
    const buf = listSensitivityParams(net).find((p) => p.id === 'SLOW.buffer')!;
    expect(buf.value).toBe(Number.POSITIVE_INFINITY);
    expect(buf.blocked).toContain('буфер ∞');

    const det: SandboxNet = {
      source: { lambda: 1, cv: 0 },
      stations: [{ id: 'A', serviceMean: 0.5, serviceCv: 0, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
    };
    const ps = listSensitivityParams(det);
    expect(ps.find((p) => p.id === `${SANDBOX_SRC}.cv`)!.blocked).toContain('cv = 0');
    expect(ps.find((p) => p.id === 'A.cv')!.blocked).toContain('cv = 0');
    // whereas τ and λ of the same network are movable: it is EXACTLY the zero parameter that is blocked
    expect(ps.find((p) => p.id === 'A.tau')!.blocked).toBeUndefined();
    expect(ps.find((p) => p.id === `${SANDBOX_SRC}.lambda`)!.blocked).toBeUndefined();
  });

  it('профиль λ(t) блокирует и λ, и cv источника — с разными причинами', () => {
    const net: SandboxNet = {
      source: { lambda: 1, cv: 1, profile: { kind: 'piecewise', steps: [{ until: 100, rate: 1 }], after: 'repeat' } },
      stations: [{ id: 'A', serviceMean: 0.5, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
    };
    const ps = listSensitivityParams(net);
    expect(ps.find((p) => p.id === `${SANDBOX_SRC}.lambda`)!.blocked).toContain('профилем');
    expect(ps.find((p) => p.id === `${SANDBOX_SRC}.cv`)!.blocked).toContain('не действует');
  });

  it('станция на пуле: собственных приборов нет — рычаг заблокирован', () => {
    const net: SandboxNet = {
      source: { lambda: 0.5, cv: 1 },
      stations: [{ id: 'A', serviceMean: 1, serviceCv: 1, servers: 1, staffedBy: 'pool', out: [{ to: SANDBOX_SINK, prob: 1 }] }],
      resources: [{ id: 'P1', skills: { A: 1 } }],
    };
    expect(listSensitivityParams(net).find((p) => p.id === 'A.servers')!.blocked).toContain('пула');
  });

  it('целочисленные рычаги названы', () => {
    expect(isIntegerParam('servers')).toBe(true);
    expect(isIntegerParam('buffer')).toBe(true);
    expect(isIntegerParam('tau')).toBe(false);
  });
});

/* ═══════════ 2. parameter shift ═══════════ */

describe('Ф51-Б3 сдвиг параметра', () => {
  it('непрерывный рычаг двигается РОВНО на запрошенный процент', () => {
    const net = divergentScene();
    const up = shiftParam(net, 'SLOW.tau', +0.1);
    expect(up.ok).toBe(true);
    if (!up.ok) return;
    expect(up.actualRel).toBeCloseTo(0.1, 12);
    expect(up.rounded).toBe(false);
    expect(up.net.stations.find((s) => s.id === 'SLOW')!.serviceMean).toBeCloseTo(0.858, 12);
    // neighbours are NOT touched: otherwise the response would be a mix of two shifts
    expect(up.net.stations.find((s) => s.id === 'FRAGILE')!.serviceMean).toBe(9.36);
    expect(up.net.source.lambda).toBe(1);
  });

  it('целочисленный рычаг: фактический сдвиг НЕ равен номинальному и помечен', () => {
    const net = divergentScene();
    const up = shiftParam(net, 'FRAGILE.servers', +0.1);
    const dn = shiftParam(net, 'FRAGILE.servers', -0.1);
    expect(up.ok && dn.ok).toBe(true);
    if (!up.ok || !dn.ok) return;
    // 12 servers, ±10 % → 13 and 11, i.e. ±1/12 = ±8.33 %, not ±10 %
    expect(up.net.stations.find((s) => s.id === 'FRAGILE')!.servers).toBe(13);
    expect(dn.net.stations.find((s) => s.id === 'FRAGILE')!.servers).toBe(11);
    expect(up.actualRel).toBeCloseTo(1 / 12, 12);
    expect(dn.actualRel).toBeCloseTo(-1 / 12, 12);
    expect(up.rounded).toBe(true);
    expect(dn.rounded).toBe(true);
  });

  it('округление до нуля не проглатывается: 1 прибор идёт в 2, а вниз — отказ', () => {
    const net = divergentScene();
    const up = shiftParam(net, 'SLOW.servers', +0.1);
    expect(up.ok).toBe(true);
    if (up.ok) {
      expect(up.net.stations.find((s) => s.id === 'SLOW')!.servers).toBe(2);
      expect(up.actualRel).toBeCloseTo(1, 12);
    }
    const dn = shiftParam(net, 'SLOW.servers', -0.1);
    expect(dn.ok).toBe(false);
    if (!dn.ok) expect(dn.reason).toContain('вниз двигать некуда');
  });

  it('доля живёт в симплексе: сумма рёбер остаётся 1, остальные ужимаются ПРОПОРЦИОНАЛЬНО', () => {
    const net: SandboxNet = {
      source: { lambda: 1, cv: 1 },
      stations: [
        { id: 'A', serviceMean: 0.5, serviceCv: 1, servers: 1, out: [{ to: 'B', prob: 0.2 }, { to: 'C', prob: 0.3 }, { to: SANDBOX_SINK, prob: 0.5 }] },
        { id: 'B', serviceMean: 0.5, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] },
        { id: 'C', serviceMean: 0.5, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] },
      ],
    };
    const r = shiftParam(net, 'A>B.route', +0.5);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const out = r.net.stations.find((s) => s.id === 'A')!.out;
    const p = (to: string): number => out.find((e) => e.to === to)!.prob;
    expect(p('B')).toBeCloseTo(0.3, 12);
    expect(out.reduce((a, e) => a + e.prob, 0)).toBeCloseTo(1, 12);
    // C and SINK are shrunk by the same factor (0.7/0.8), their ratio is unchanged
    expect(p('C') / p(SANDBOX_SINK)).toBeCloseTo(0.3 / 0.5, 12);
    expect(p('C')).toBeCloseTo(0.3 * 0.7 / 0.8, 12);
    expect(r.actualRel).toBeCloseTo(0.5, 12);
  });

  it('доля у потолка: сдвиг обрезается и это ВИДНО в actualRel', () => {
    const net = divergentScene();
    const r = shiftParam(net, `FRAGILE>${SANDBOX_SINK}.route`, +0.1);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    // 0.995 · 1.1 = 1.0945 > 1 → clamped at 1−1e-6, the actual shift is ≈ +0.5 %
    expect(r.actualRel).toBeGreaterThan(0);
    expect(r.actualRel).toBeLessThan(MIN_ARM_FRACTION * 0.1);
    expect(r.rounded).toBe(true);
  });

  it('бесконечный буфер и нулевой параметр двигать отказывается с ПРИЧИНОЙ', () => {
    const net = divergentScene();
    const b = shiftParam(net, 'SLOW.buffer', +0.1);
    expect(b.ok).toBe(false);
    if (!b.ok) expect(b.reason).toContain('буфер ∞');
    const nope = shiftParam(net, 'НЕТ_ТАКОГО', +0.1);
    expect(nope.ok).toBe(false);
    if (!nope.ok) expect(nope.reason).toContain('не найден');
    const zero = shiftParam(net, 'SLOW.tau', 0);
    expect(zero.ok).toBe(false);
  });
});

/* ═══════════ 3. comparability of levers with different dimensions ═══════════ */

describe('Ф51-Б3 эластичность БЕЗРАЗМЕРНА', () => {
  /**
   * The strongest lock on comparability: if the TIME UNIT of the whole
   * network is stretched twofold (τ×2, λ/2, window×2), the metric doubles while ALL elasticities
   * must stay the same TO THE LAST DIGIT. Numbers of different dimensions
   * (1/time, time, dimensionless cv, server counts) can be put into one
   * ranking only under this property.
   *
   * MEASURED: elasticity difference 0 (bitwise), metric ×2.000000.
   */
  it('растяжение единицы времени ×2 не меняет НИ ОДНУ эластичность', () => {
    const base = divergentScene();
    const k = 2;
    const scaled: SandboxNet = {
      source: { ...base.source, lambda: base.source.lambda / k },
      stations: base.stations.map((s) => ({ ...s, serviceMean: s.serviceMean * k, out: s.out.map((e) => ({ ...e })) })),
    };
    const cfgA: SensRunCfg = { ...DIVERGENT_CFG, R: 5 };
    const cfgB: SensRunCfg = { ...cfgA, warmup: cfgA.warmup * k, horizon: cfgA.horizon * k };
    const a = runTornado(base, cfgA);
    const b = runTornado(scaled, cfgB);

    expect(a.refusal).toBeUndefined();
    expect(b.baseMean / a.baseMean).toBeCloseTo(k, 9);
    expect(a.entries.length).toBeGreaterThanOrEqual(13);
    for (const e of a.entries) {
      const m = b.entries.find((x) => x.param.id === e.param.id);
      expect(m, e.param.id).toBeDefined();
      expect(m!.elasticity, e.param.id).toBeCloseTo(e.elasticity, 9);
    }
    // and the scene is not degenerate: the levers differ from each other by orders of magnitude
    const mags = a.entries.map((e) => Math.abs(e.elasticity)).filter((x) => Number.isFinite(x));
    expect(Math.max(...mags) / Math.min(...mags)).toBeGreaterThan(100);
  }, 300_000);

  it('один и тот же ОТНОСИТЕЛЬНЫЙ сдвиг у всех непрерывных рычагов', () => {
    const rep = runTornado(divergentScene(), { ...DIVERGENT_CFG, R: 2 });
    const cont = rep.entries.filter((e) => !isIntegerParam(e.param.kind) && e.param.kind !== 'route');
    expect(cont.length).toBeGreaterThanOrEqual(6);
    for (const e of cont) {
      expect(e.relUp, e.param.id).toBeCloseTo(TORNADO_DEFAULT_SHIFT, 12);
      expect(e.relDown, e.param.id).toBeCloseTo(-TORNADO_DEFAULT_SHIFT, 12);
      expect(e.rounded).toBe(false);
    }
    // while integer ones have a DIFFERENT shift, and this is marked
    const srv = rep.entries.find((e) => e.param.id === 'FRAGILE.servers')!;
    expect(srv.rounded).toBe(true);
    expect(Math.abs(srv.relUp)).toBeCloseTo(1 / 12, 12);
  }, 300_000);
});

/* ═══════════ 4. CRN ═══════════ */

describe('Ф51-Б3 общие случайные числа', () => {
  it('сдвиг τ станции НЕ трогает поток прибытий (сид тот же)', () => {
    const net = divergentScene();
    const cfg: SensRunCfg = { ...DIVERGENT_CFG, R: 3 };
    const up = shiftParam(net, 'FRAGILE.tau', +0.1);
    expect(up.ok).toBe(true);
    if (!up.ok) return;
    const a = replicate(toNetworkCfg(net), { seed: cfg.seed, R: cfg.R, warmup: cfg.warmup, horizon: cfg.horizon });
    const b = replicate(toNetworkCfg(up.net), { seed: cfg.seed, R: cfg.R, warmup: cfg.warmup, horizon: cfg.horizon });
    expect(b.map((r) => r.arrivals)).toEqual(a.map((r) => r.arrivals));
    // but the metric ITSELF did change — otherwise the lock would check nothing
    expect(b[0]!.leadMean).not.toBe(a[0]!.leadMean);
  }, 300_000);

  /**
   * MEASURED (divergentScene, R=10, seed=42, lever FRAGILE.tau): the SE of the elasticity
   * is 0.0644 on common seeds against 0.1686 on independent ones — CRN is 2.62 times more precise.
   * The threshold 1.8 is set with margin below the measurement: a single realization of the independent scheme is itself
   * noisy, and the lock must not fail because of its luck.
   */
  it('парная схема на общих сидах точнее независимой — в 2.62 раза (порог 1.8)', () => {
    const net = divergentScene();
    const cfg: SensRunCfg = { ...DIVERGENT_CFG, R: 10 };
    const up = shiftParam(net, 'FRAGILE.tau', +0.1);
    const dn = shiftParam(net, 'FRAGILE.tau', -0.1);
    expect(up.ok && dn.ok).toBe(true);
    if (!up.ok || !dn.ok) return;
    const base = leadsOf(net, cfg);
    const mean = base.reduce((a, b) => a + b, 0) / base.length;
    const crn = pairedElasticity(leadsOf(up.net, cfg), leadsOf(dn.net, cfg), mean, 0.2);
    const ind = pairedElasticity(leadsOf(up.net, cfg, cfg.seed), leadsOf(dn.net, cfg, cfg.seed + 500_003), mean, 0.2);
    expect(crn.elasticitySe).toBeGreaterThan(0);
    expect(ind.elasticitySe / crn.elasticitySe).toBeGreaterThan(1.8);
    // and both schemes still measure THE SAME THING — the difference is within the interval
    expect(Math.abs(crn.elasticity - ind.elasticity)).toBeLessThan(3 * ind.elasticitySe);

    /*
     * AND THE SAME QUANTITY AS AN IN-SAMPLE ESTIMATE, WITHOUT A SECOND SET OF RUNS.
     * This is what `crnGain` in the report is based on: paying another R·2P simulations for
     * a caption is not acceptable (it exceeds the event budget).
     * MEASURED: in-sample ×2.91 against ×2.62 by re-running (an 11 % difference).
     */
    expect(crn.crnGain).toBeGreaterThan(1.8);
    expect(crn.crnGain / (ind.elasticitySe / crn.elasticitySe)).toBeGreaterThan(0.7);
    expect(crn.crnGain / (ind.elasticitySe / crn.elasticitySe)).toBeLessThan(1.4);
  }, 300_000);

  /**
   * THE CRN GAIN IS A MEASUREMENT, NOT A LEVER KIND.
   *
   * The removed `crnStrengthOf` declared "weak" everything that changes the service
   * order (servers, buffer, shares) and "strong" everything else (τ, cv, λ).
   * A measurement on this very scene (seed=42, R=10) turns the label upside down:
   *
   *   "weak"   SLOW.servers      ×7.92
   *   "weak"   FRAGILE.servers   ×3.38
   *   "strong" FRAGILE.tau       ×2.91   ← the "strong" one is WORSE than both "weak" ones
   *   "strong" SRC.lambda        ×1.60
   *   "weak"   FRAGILE>SINK.route ×0.98  ← not "weak" but HARMFUL
   *
   * The lock holds exactly the pair that breaks the taxonomy and requires
   * the caption to come FROM THE NUMBER. Mutation: bring back the label by kind — and "servers above
   * tau" becomes unreachable.
   */
  it('выигрыш CRN ИЗМЕРЕН: «weak»-приборы обгоняют «strong»-τ', () => {
    const rep = runTornado(divergentScene(), DIVERGENT_CFG);
    const by = (id: string) => rep.entries.find((e) => e.param.id === id)!;
    const servers = by('FRAGILE.servers');
    const tau = by('FRAGILE.tau');
    // the old label: servers = weak, tau = strong. The measurement says the opposite.
    expect(servers.crnGain).toBeGreaterThan(tau.crnGain);
    expect(by('SLOW.servers').crnGain).toBeGreaterThan(tau.crnGain);
    // and the spread of the gain across the network is an ORDER of magnitude, not two grades
    const gains = rep.entries.map((e) => e.crnGain).filter((g) => Number.isFinite(g));
    expect(gains.length).toBeGreaterThanOrEqual(12);
    expect(Math.max(...gains) / Math.min(...gains)).toBeGreaterThan(10);
    // the row caption prints a NUMBER, not the word "weak"
    expect(tornadoRowText(servers)).toMatch(/CRN сузил SE в \d+\.\d+ раза/);
    expect(tornadoRowText(servers)).not.toContain('CRN слабый');
  }, 300_000);

  /**
   * A gain < 1 is NOT "weak CRN", it is HARMFUL: pairing on such a lever
   * gives an interval WIDER than independent seeds. The old label did not tell them apart.
   * MEASURED: `FRAGILE>SINK.route` gives ×0.98 (×0.66 by re-running on the old scene).
   */
  it('вредная парность названа вредной, а не «слабой»', () => {
    const rep = runTornado(divergentScene(), DIVERGENT_CFG);
    const route = rep.entries.find((e) => e.param.id === `FRAGILE>${SANDBOX_SINK}.route`)!;
    expect(route.crnGain).toBeLessThan(1.05);
    expect(tornadoRowText(route)).toContain('CRN ВРЕДИТ');
  }, 300_000);

  /**
   * The gain estimate must be an IDENTITY, not a fit: on artificial
   * series the answer is known exactly. The lock catches replacing the formula with a "similar" one.
   */
  it('оценка выигрыша считается из тождества Var(hi−lo) = Var(hi)+Var(lo)−2Cov', () => {
    // PERFECT synchronization: hi = lo + const ⇒ the difference is constant, SD=0 ⇒ ×∞…
    // but SD(hi)=SD(lo)>0, so the numerator is finite and the denominator is 0 → NaN, not a lie
    expect(Number.isNaN(crnGainOf([1, 2, 3, 4], [0, 1, 2, 3]))).toBe(true);
    // FULL independence cannot be faked, but ANTI-correlation can:
    // hi and lo are mirrored ⇒ the difference is twice as noisy as each ⇒ gain < 1
    const anti = crnGainOf([1, 2, 3, 4], [4, 3, 2, 1]);
    expect(anti).toBeCloseTo(Math.hypot(1, 1) / 2, 12);
    expect(anti).toBeLessThan(1);
    // a dead lever (bitwise identical runs): there are no differences — NaN, not "×∞"
    expect(Number.isNaN(crnGainOf([1, 2, 3], [1, 2, 3]))).toBe(true);
    // with fewer than two pairs there is nothing to measure from
    expect(Number.isNaN(crnGainOf([1], [2]))).toBe(true);
  });
});

/* ═══════════ 5. Acceptance: three questions — three DIFFERENT nodes ═══════════ */

/**
 * THE ACCEPTANCE CRITERION HOLDS ON N SEEDS, NOT ON ONE.
 *
 * BEFORE. Changing ONE seed 42 → 11 made this block fail: "where is it slow"
 * gave `RARE` instead of `SLOW`, three nodes collapsed into two. A sweep over 16 seeds on
 * the earlier scene (ρ SLOW = 0.70, window 12 000): three different nodes on only 11 of 16;
 * on seeds 2, 5, 11, 64 the waiting level of RARE OVERTOOK SLOW (the ratio dropped
 * to 0.72 while the doc block promised "three times more"), on seed 8 the source of
 * variance turned out to be FRAGILE. So the criterion was an artifact of the seed.
 *
 *
 * NOW. The scene is strengthened BY PHYSICS (window 12 000 → 20 000 gives RARE ≈90 visits
 * instead of ≈50 and cuts the spread of its LEVEL; ρ SLOW 0.70 → 0.78 raises the bottleneck
 * level from ≈14 700 to ≈46 000) — the rationale is in the `divergentScene` doc block.
 * The lock runs ALL 12 seeds of `DIVERGENT_SEEDS`, including ALL FIVE that broke
 * the earlier scene. A claim that breaks on a seed change no longer
 * gets through: it fails on the lock, not in front of a person.
 *
 * MEASURED AFTER THE FIX (12 seeds, R=10, warmup=2000, horizon=20000, leadMean):
 *   three different nodes — 12 of 12;
 *   level SLOW/RARE ∈ [1.21, 4.47], SLOW/FRAGILE ≥ 2.11;
 *   variance share of RARE ∈ [0.437, 0.992], SLOW ≤ 0.345;
 *   min (share RARE − share FRAGILE) = 0.211.
 * On the default seed 42: delayContribution SLOW 46 230 > RARE 22 896 > FRAGILE
 * 19 608; shares RARE 99.2 % ≫ FRAGILE −2.1 % ≈ SLOW −4.5 %; the top of the tornado is the share
 * FRAGILE→SINK, E = −59.9 ± 4.4 (node FRAGILE).
 */
describe('Ф51-Б3 DoD: узкое место, источник разброса и рычаг — РАЗНЫЕ узлы', () => {
  const rep = runTornado(divergentScene(), DIVERGENT_CFG);
  const vd = decomposeVariance(rep.baseReps);

  it('торнадо построено, отказа нет', () => {
    expect(rep.refusal).toBeUndefined();
    expect(rep.baseReps.length).toBe(DIVERGENT_CFG.R);
  });

  /**
   * THE MAIN LOCK. Level and variance — on EACH of the 12 seeds. `replicate`
   * (R runs) is enough here, no tornado needed: "where is it slow" and "who is the source of
   * variance" are computed from the baseline set.
   */
  it('на ВСЕХ 12 сидах: ГДЕ ДОЛГО — SLOW, ИСТОЧНИК РАЗБРОСА — RARE', () => {
    expect(DIVERGENT_SEEDS.length).toBeGreaterThanOrEqual(10);
    // the seeds that broke the earlier scene must be in the set — otherwise the lock is decorative
    for (const broke of [2, 5, 8, 11, 64]) expect(DIVERGENT_SEEDS).toContain(broke);

    const ratios: number[] = [];
    const rareShares: number[] = [];
    for (const seed of DIVERGENT_SEEDS) {
      const reps = replicate(toNetworkCfg(divergentScene()), {
        seed, R: DIVERGENT_CFG.R, warmup: DIVERGENT_CFG.warmup, horizon: DIVERGENT_CFG.horizon,
      });
      const v = decomposeVariance(reps);
      const g = (id: string): (typeof v.shares)[number] => v.shares.find((s) => s.nodeId === id)!;
      expect(v.bottleneckNodeId, `сид ${seed}: ГДЕ ДОЛГО`).toBe('SLOW');
      expect(v.topVarianceNodeId, `сид ${seed}: ИСТОЧНИК РАЗБРОСА`).toBe('RARE');
      // and not by a hair: the bottleneck level with margin, the variance share with a gap
      expect(g('SLOW').delayContribution / g('RARE').delayContribution, `сид ${seed}: SLOW/RARE`).toBeGreaterThan(1.15);
      expect(g('SLOW').delayContribution / g('FRAGILE').delayContribution, `сид ${seed}: SLOW/FRAGILE`).toBeGreaterThan(1.8);
      expect(g('RARE').share - g('FRAGILE').share, `сид ${seed}: отрыв RARE от FRAGILE`).toBeGreaterThan(0.15);
      expect(g('SLOW').share, `сид ${seed}: доля SLOW`).toBeLessThan(0.5);
      ratios.push(g('SLOW').delayContribution / g('RARE').delayContribution);
      rareShares.push(g('RARE').share);
    }
    // the scene is NOT degenerate the other way: on different seeds the numbers really differ,
    // otherwise "holds on 12 seeds" would mean "the seed affects nothing"
    expect(Math.max(...ratios) / Math.min(...ratios)).toBeGreaterThan(2);
    expect(Math.min(...rareShares)).toBeGreaterThan(0.4);
  }, 900_000);

  it('ГДЕ ДОЛГО — SLOW, и это НЕ источник разброса (штатный сид)', () => {
    expect(vd.bottleneckNodeId).toBe('SLOW');
    const byId = (id: string): number => vd.shares.find((s) => s.nodeId === id)!.delayContribution;
    expect(byId('SLOW')).toBeGreaterThan(byId('FRAGILE'));
    expect(byId('SLOW')).toBeGreaterThan(byId('RARE'));
    expect(byId('SLOW') / byId('RARE')).toBeGreaterThan(1.5);
  });

  it('КТО ИСТОЧНИК РАЗБРОСА — RARE, и это НЕ узкое место', () => {
    expect(vd.topVarianceNodeId).toBe('RARE');
    expect(vd.topVarianceNodeId).not.toBe(vd.bottleneckNodeId);
    const rare = vd.shares.find((s) => s.nodeId === 'RARE')!;
    const slow = vd.shares.find((s) => s.nodeId === 'SLOW')!;
    expect(rare.share).toBeGreaterThan(0.5);
    expect(slow.share).toBeLessThan(0.25);
    // and yet the waiting level of RARE is LOWER: "where it is slow" and "where it shakes" diverged
    expect(rare.delayContribution).toBeLessThan(slow.delayContribution);
  });

  it('ЧТО ДВИГАЕТ РЕЗУЛЬТАТ — рычаг на FRAGILE, ни узкое место, ни источник разброса', () => {
    const top = tornadoTop(rep);
    expect(top).not.toBeNull();
    expect(top!.param.nodeId).toBe('FRAGILE');
    expect(top!.param.nodeId).not.toBe(vd.bottleneckNodeId);
    expect(top!.param.nodeId).not.toBe(vd.topVarianceNodeId);
    expect(Math.abs(top!.elasticity)).toBeGreaterThan(20);
    // and the best lever on the bottleneck itself is NOTICEABLY weaker than the top one
    const bestOnSlow = Math.max(...rep.entries.filter((e) => e.param.nodeId === 'SLOW').map((e) => Math.abs(e.elasticity)));
    expect(bestOnSlow).toBeLessThan(Math.abs(top!.elasticity) / 10);
    // three answers — exactly three different nodes
    expect(new Set([vd.bottleneckNodeId, vd.topVarianceNodeId, top!.param.nodeId]).size).toBe(3);
  });

  /**
   * ⚠ THE LOCK WAS REWRITTEN FROM A MEASUREMENT, NOT TUNED. On the earlier scene the top
   * lever without routing splits was `FRAGILE.tau`. On the strengthened one the top is taken by
   * `SRC.lambda` (E = 2.06 against 1.48) — and this is PHYSICS, not a breakage: λ
   * moves the load of ALL nodes at once, and near ρ→1 its elasticity must
   * be the largest. So the claim is split into two honest ones:
   *   • the top without routing splits is external demand, not a network node;
   *   • the top among the levers of the NODES THEMSELVES is still FRAGILE, not the bottleneck.
   * MEASURED (seed=42): SRC.lambda 2.06 > FRAGILE.tau 1.48 > SLOW.tau 1.13.
   */
  it('и без развилки верх торнадо всё равно НЕ на узком месте', () => {
    const noRoute = rep.entries.filter((e) => e.param.kind !== 'route' && e.significant);
    expect(noRoute[0]!.param.id).toBe(`${SANDBOX_SRC}.lambda`);
    expect(noRoute[0]!.param.nodeId).not.toBe(vd.bottleneckNodeId);
    // among the levers of the STATIONS themselves the top is on FRAGILE, not on the bottleneck
    const onStations = noRoute.filter((e) => e.param.nodeId !== SANDBOX_SRC);
    expect(onStations[0]!.param.id).toBe('FRAGILE.tau');
    expect(onStations[0]!.param.nodeId).not.toBe(vd.bottleneckNodeId);
    expect(onStations[0]!.param.nodeId).not.toBe(vd.topVarianceNodeId);
  });
}, 900_000);

/* ═══════════ 6. variance decomposition — an EXACT identity ═══════════ */

describe('Ф51-Б3 разложение дисперсии', () => {
  it('доли складываются в 1 РОВНО (это тождество, а не эвристика)', () => {
    const reps = replicate(toNetworkCfg(divergentScene()), {
      seed: DIVERGENT_CFG.seed, R: DIVERGENT_CFG.R, warmup: DIVERGENT_CFG.warmup, horizon: DIVERGENT_CFG.horizon,
    });
    const vd = decomposeVariance(reps);
    expect(vd.note).toBeUndefined();
    const sum = vd.shares.reduce((a, s) => a + s.share, 0);
    expect(Math.abs(sum - 1)).toBeLessThan(1e-9);
    expect(vd.shares.some((s) => s.nodeId === VARIANCE_RESIDUAL_ID)).toBe(true);
    // the residual is NOT presented as a node and does not take part in choosing the culprit
    expect(vd.topVarianceNodeId).not.toBe(VARIANCE_RESIDUAL_ID);
    expect(vd.bottleneckNodeId).not.toBe(VARIANCE_RESIDUAL_ID);
    // and the decomposition really DISTINGUISHES nodes instead of smearing evenly
    const st = vd.shares.filter((s) => s.nodeId !== VARIANCE_RESIDUAL_ID).map((s) => s.share);
    expect(Math.max(...st)).toBeGreaterThan(4 * Math.max(...st.filter((x) => x !== Math.max(...st))));
  }, 300_000);

  it('R < 2 — не ноль, а NaN с ПРИЧИНОЙ', () => {
    const reps = replicate(toNetworkCfg(defaultSandboxNet()), { seed: 1, R: 1, warmup: 100, horizon: 600 });
    const vd = decomposeVariance(reps);
    expect(Number.isNaN(vd.varTotal)).toBe(true);
    expect(vd.shares).toEqual([]);
    expect(vd.note).toContain('репликаций 1');
    expect(vd.topVarianceNodeId).toBeNull();
  });

  it('нет уходов — вклад «на заявку» не определён, и это сказано вслух', () => {
    const stub = (departures: number): RunResult => ({
      departures, leadMean: 1, stations: [{ id: 'A', delayContribution: 1 }],
    } as unknown as RunResult);
    const vd = decomposeVariance([stub(5), stub(0)]);
    expect(vd.note).toContain('без уходов');
    expect(Number.isNaN(vd.varTotal)).toBe(true);
  });

  it('нулевая дисперсия итога: доли NaN с подписью, а не нули', () => {
    const stub = (): RunResult => ({
      departures: 10, leadMean: 3, stations: [{ id: 'A', delayContribution: 10 }],
    } as unknown as RunResult);
    const vd = decomposeVariance([stub(), stub(), stub()]);
    expect(vd.varTotal).toBe(0);
    expect(vd.note).toContain('дисперсия итога равна нулю');
    expect(vd.shares.every((s) => Number.isNaN(s.share))).toBe(true);
  });

  /**
   * A NaN AT THE FIRST NODE DOES NOT MAKE IT THE "TOP".
   *
   * The earlier `reduce` compared `s.share > best.share`. Any comparison with NaN
   * is false, so a NaN node that came first stayed the winner FOREVER:
   * no real candidate could displace it.
   *
   * REPRO (measured before the fix): node A with a NaN contribution in one replication and a healthy
   * node B → `topVarianceNodeId = A`, `bottleneckNodeId = A`. The person
   * saw "source of variance: A (— % of variance)" with a live B next to it.
   * The node order in the list is set by `reps[0].stations`, i.e. by the engine — and
   * the answer depended on it rather than on the numbers.
   */
  it('узел с NaN не побеждает здоровый — ни по доле, ни по уровню', () => {
    const mk = (a: number, b: number, lead: number): RunResult => ({
      departures: 10, leadMean: lead,
      stations: [{ id: 'A', delayContribution: a }, { id: 'B', delayContribution: b }],
    } as unknown as RunResult);
    // A comes FIRST and gives NaN — exactly the trap that existed
    const vd = decomposeVariance([mk(NaN, 1, 3), mk(2, 5, 4), mk(3, 9, 6)]);
    expect(Number.isNaN(vd.shares.find((s) => s.nodeId === 'A')!.share)).toBe(true);
    expect(vd.topVarianceNodeId).toBe('B');
    expect(vd.bottleneckNodeId).toBe('B');
    // and when NO node is computed the answer is null, not the first one found
    const allNaN = decomposeVariance([mk(NaN, NaN, 3), mk(NaN, NaN, 4), mk(NaN, NaN, 6)]);
    expect(allNaN.topVarianceNodeId).toBeNull();
    expect(allNaN.bottleneckNodeId).toBeNull();
  });

  /**
   * A SHARE ABOVE 100 % MUST BE EXPLAINED.
   *
   * The identity allows it: negative covariances of nodes that STABILIZE the
   * result shift weight onto the others. But the person saw a bare
   * "SOURCE OF VARIANCE: RARE (110 % of the result's variance)" — an arithmetic
   * absurdity without a word of explanation.
   * MEASURED: seed=7, R=6 on this scene gives RARE 111 % with SLOW −7 %, FRAGILE −8 %.
   */
  /*
   * The main lock is DETERMINISTIC: the shares are set by arithmetic, not by seed
   * luck. Otherwise the trap ">100 % happens only on some seeds" would make
   * the lock itself a seed artifact.
   * A: dc = [1, 2.5, 4], B: dc = [3, 2, 1], y = [1, 2, 3] ⇒
   *   Var(y) = 1; Cov(y,A) = 1.5; Cov(y,B) = −1; Cov(y,residual) = 0.5;
   *   the shares sum to 1.5 − 1 + 0.5 = 1 EXACTLY, and the top share = 150 %.
   */
  it('доля > 100 % названа объяснением, а не оставлена нелепостью', () => {
    const mk = (a: number, b: number, y: number): RunResult => ({
      departures: 1, leadMean: y,
      stations: [{ id: 'A', delayContribution: a }, { id: 'B', delayContribution: b }],
    } as unknown as RunResult);
    const vd = decomposeVariance([mk(1, 3, 1), mk(2.5, 2, 2), mk(4, 1, 3)]);
    expect(vd.shares.reduce((s, x) => s + x.share, 0)).toBeCloseTo(1, 12);
    expect(vd.topVarianceNodeId).toBe('A');
    expect(vd.shares.find((s) => s.nodeId === 'A')!.share).toBeCloseTo(1.5, 12);
    expect(vd.shares.find((s) => s.nodeId === 'B')!.share).toBeCloseTo(-1, 12);

    const t = divergenceVerdict(vd, null);
    expect(t).toContain('150 % дисперсии итога');
    expect(t).toContain('Больше 100 %');
    expect(t).toContain('ОТРИЦАТЕЛЕН');
    // the SPECIFIC node that went negative is named, not "there is a negative somewhere"
    expect(t).toContain('B -100 %');
    // and when the share is normal there is NO note (otherwise it would become background noise)
    expect(overHundredNote(vd, 0.7)).toBe('');

    // MEASURED ON A LIVE SCENE: seed=42, R=6 gives RARE 111 % with SLOW −7 %,
    // FRAGILE −8 % — so >100 % is not just a theoretical possibility.
    const rep6 = runTornado(divergentScene(), { ...DIVERGENT_CFG, R: 6 });
    const vd6 = decomposeVariance(rep6.baseReps);
    const top6 = vd6.shares.find((s) => s.nodeId === vd6.topVarianceNodeId)!;
    expect(top6.share).toBeGreaterThan(1);
    expect(divergenceVerdict(vd6, rep6)).toContain('Больше 100 %');
  }, 300_000);
});

/* ═══════════ 7. false positives ═══════════ */

describe('Ф51-Б3 ложные срабатывания', () => {
  /**
   * A DEAD LEVER. A buffer of 100 000 on a station with ρ≈0.5 NEVER binds:
   * runs with a shifted buffer match the baseline BITWISE. The tornado must
   * return exactly 0 and NOT declare an effect.
   */
  it('параметр без влияния: E = 0 ровно, значимости НЕТ', () => {
    const net: SandboxNet = {
      source: { lambda: 1, cv: 1 },
      stations: [{ id: 'A', serviceMean: 0.5, serviceCv: 1, servers: 1, inputCap: 100_000, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
    };
    const cfg: SensRunCfg = { seed: 7, R: 8, warmup: 1_000, horizon: 6_000, metric: 'leadMean' };
    const up = shiftParam(net, 'A.buffer', +0.1);
    const dn = shiftParam(net, 'A.buffer', -0.1);
    expect(up.ok && dn.ok).toBe(true);
    if (!up.ok || !dn.ok) return;
    expect(up.net.stations[0]!.inputCap).toBe(110_000);
    expect(dn.net.stations[0]!.inputCap).toBe(90_000);
    const base = leadsOf(net, cfg);
    const hi = leadsOf(up.net, cfg);
    const lo = leadsOf(dn.net, cfg);
    expect(hi).toEqual(base);
    expect(lo).toEqual(base);
    const est = pairedElasticity(hi, lo, base.reduce((a, b) => a + b, 0) / base.length, up.actualRel - dn.actualRel);
    expect(est.elasticity).toBe(0);
    expect(est.elasticitySe).toBe(0);
    expect(est.significant).toBe(false);
  }, 300_000);

  /**
   * This one checks the GATE ITSELF, not the network. The contrast is EMPTY by construction:
   * the same network, but the two arms are run on DIFFERENT seeds, so the true
   * difference is zero and the observed one is pure noise. The share of positives must be
   * around the nominal 5 %.
   *
   * MEASURED: 100 repetitions, R=8 → 5 false positives, i.e. 5.0 %. The lock band 0–15 %
   * accounts for binomial spread: with a true 5 % and n=100 the upper bound
   * of the 95 % interval is ≈ 10 %, taken with margin.
   */
  it('пустой контраст: доля ложных срабатываний ≈ 5 % (полоса 0–15 %)', () => {
    const net: SandboxNet = {
      source: { lambda: 0.8, cv: 1 },
      stations: [{ id: 'A', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
    };
    const cfg: SensRunCfg = { seed: 1, R: 8, warmup: 500, horizon: 3_000, metric: 'leadMean' };
    const N = 100;
    let fp = 0;
    for (let i = 0; i < N; i++) {
      const a = leadsOf(net, cfg, 1_000 + i * 7_919);
      const b = leadsOf(net, cfg, 5_000_003 + i * 7_919);
      const mean = [...a, ...b].reduce((x, y) => x + y, 0) / (a.length + b.length);
      if (pairedElasticity(a, b, mean, 0.2).significant) fp++;
    }
    expect(fp / N).toBeLessThanOrEqual(0.15);
    // and the gate is not "always silent": on a REAL effect it must fire
    const up = shiftParam(net, 'A.tau', +0.1);
    const dn = shiftParam(net, 'A.tau', -0.1);
    expect(up.ok && dn.ok).toBe(true);
    if (!up.ok || !dn.ok) return;
    const base = leadsOf(net, cfg);
    const mean = base.reduce((x, y) => x + y, 0) / base.length;
    expect(pairedElasticity(leadsOf(up.net, cfg), leadsOf(dn.net, cfg), mean, 0.2).significant).toBe(true);
  }, 900_000);

  it('незначимые рычаги уходят ВНИЗ рейтинга, а не наверх по случайному всплеску', () => {
    const rep = runTornado(divergentScene(), { ...DIVERGENT_CFG, R: 4 });
    const firstInsignificant = rep.entries.findIndex((e) => !e.significant);
    if (firstInsignificant >= 0) {
      expect(rep.entries.slice(firstInsignificant).every((e) => !e.significant)).toBe(true);
    }
  }, 300_000);
});

/* ═══════════ 8. run budget ═══════════ */

describe('Ф51-Б3 бюджет', () => {
  /**
   * Speed MEASURED on the development machine: the tornado on `divergentScene` (270 runs,
   * ~9.74 M events) takes 5.3 s → ≈1.84 M events/s. A budget of 20 M
   * events = ≈11 s of continuous computation: the upper limit of waiting beyond which
   * the tab reads as frozen.
   */
  it('бюджет назван ЧИСЛОМ и основная сцена в него влезает', () => {
    expect(TORNADO_EVENT_BUDGET).toBe(20_000_000);
    expect(TORNADO_MAX_PARAMS).toBe(16);
    const plan = planTornado(divergentScene(), DIVERGENT_CFG);
    expect(plan.refusal).toBeUndefined();
    expect(plan.runs).toBe(DIVERGENT_CFG.R * (2 * plan.params.length + 1));
    expect(plan.events).toBeLessThan(TORNADO_EVENT_BUDGET);
    expect(plan.events).toBeGreaterThan(TORNADO_EVENT_BUDGET / 4);
  });

  it('перебор бюджета — ОТКАЗ с числами, а не замёрзшая вкладка', () => {
    const plan = planTornado(divergentScene(), { ...DIVERGENT_CFG, R: 40 });
    expect(plan.refusal).toBeDefined();
    expect(plan.refusal).toContain('бюджет');
    expect(plan.events).toBeGreaterThan(TORNADO_EVENT_BUDGET);
    const rep = runTornado(divergentScene(), { ...DIVERGENT_CFG, R: 40 });
    expect(rep.entries).toEqual([]);
    expect(rep.baseReps).toEqual([]);
    expect(tornadoCaption(rep)).toContain('⛔');
  });

  it('R < 2 — отказ: парных разностей не из чего строить', () => {
    const plan = planTornado(divergentScene(), { ...DIVERGENT_CFG, R: 1 });
    expect(plan.refusal).toContain('R ≥ 2');
  });

  it('лимит рычагов отрезает хвост ВИДИМО (dropped), а не молча', () => {
    const plan = planTornado(divergentScene(), { ...DIVERGENT_CFG, maxParams: 3 });
    expect(plan.params.length).toBe(3);
    expect(plan.dropped.length).toBeGreaterThan(0);
    expect(plan.runs).toBe(DIVERGENT_CFG.R * 7);
  });

  it('невалидная база — отказ с текстом валидатора, а не пустое торнадо', () => {
    /*
     * ⚠ THE SCENE WAS CORRECTED: the earlier one took ρ=5.00 and considered it "invalid". That is
     * wrong — the validator gives a WARNING on overload, not an error, and
     * there should be no refusal here by construction. The test did not check what it claimed.
     * Real invalidity is a dangling edge to a non-existent node.
     */
    const bad: SandboxNet = {
      source: { lambda: 1, cv: 1 },
      stations: [{ id: 'A', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'НЕТ_ТАКОГО_УЗЛА', prob: 1 }] }],
    };
    const rep = runTornado(bad, { ...DIVERGENT_CFG, R: 4, horizon: 3_000, warmup: 500 });
    expect(rep.refusal).toBeDefined();
    expect(rep.entries).toEqual([]);
  });
});

/* ═══════════ 9. two sources of uncertainty ═══════════ */

const provScene = (): SandboxNet => ({
  ...divergentScene(),
  provenance: {
    kind: 'log-import',
    records: 900,
    window: { from: 0, to: 900 },
    stations: [
      { id: 'SLOW', logNode: 'SLOW', records: 400, serviceMean: { value: 0.78, ci: { lo: 0.70, hi: 0.86 }, n: 400 } },
      { id: 'FRAGILE', logNode: 'FRAGILE', records: 400, serviceMean: { value: 9.36, ci: { lo: 8.4, hi: 10.3 }, n: 400 } },
      { id: 'RARE', logNode: 'RARE', records: 12, serviceMean: { value: 100, ci: { lo: 40, hi: 160 }, n: 12 } },
    ],
    assumptions: ['топология допущена'],
    diagnoses: [],
  },
});

describe('Ф51-Б3 шум прогона против неопределённости параметров', () => {
  it('SE замера берётся из провенанса как (hi−lo)/4, структурные поля — НЕ измеряются', () => {
    const net = provScene();
    const ps = listSensitivityParams(net);
    const tau = paramRelSe(net, ps.find((p) => p.id === 'RARE.tau')!);
    // ci 40..160 → SE = 30, relSe = 0.30
    expect(tau.relSe).toBeCloseTo(0.3, 12);
    expect(tau.note).toBeUndefined();
    const srv = paramRelSe(net, ps.find((p) => p.id === 'FRAGILE.servers')!);
    expect(Number.isNaN(srv.relSe)).toBe(true);
    expect(srv.note).toContain('назначается');
    const cv = paramRelSe(net, ps.find((p) => p.id === 'SLOW.cv')!);
    expect(Number.isNaN(cv.relSe)).toBe(true);
    expect(cv.note).toContain('журнал это число не оценил');
  });

  it('сеть БЕЗ происхождения: параметрическая часть NaN с подписью, а НЕ ноль', () => {
    const net = divergentScene();
    const rep = runTornado(net, { ...DIVERGENT_CFG, R: 4 });
    const u = splitUncertainty(net, rep);
    expect(Number.isNaN(u.paramSd)).toBe(true);
    expect(Number.isNaN(u.totalSd)).toBe(true);
    expect(Number.isNaN(u.paramShare)).toBe(true);
    expect(u.paramNote).toContain('НЕ ПОСЧИТАНА (это не ноль)');
    expect(u.runSe).toBeGreaterThan(0);
    const v = uncertaintyVerdict(u);
    expect(v).toContain('НЕ ПОСЧИТАНА');
    expect(v).not.toContain('РЕПЛИКАЦИИ НЕ ПОМОГУТ');
  }, 300_000);

  /**
   * MEASURED (provenance above, R=8): run noise ±0.28, parameter uncertainty
   * ±1.43 — parameters account for 96 % of the variance. The verdict must say
   * "replications will not help" and name WHAT to measure (τ of FRAGILE — it has both
   * a high elasticity and a coarse measurement).
   */
  it('сеть С грубым замером: разброс от ПАРАМЕТРОВ, «добавь прогонов» — ложь', () => {
    const net = provScene();
    const rep = runTornado(net, { ...DIVERGENT_CFG, R: 8 });
    const u = splitUncertainty(net, rep);
    expect(u.runSe).toBeGreaterThan(0);
    expect(u.paramSd).toBeGreaterThan(u.runSe);
    expect(u.paramShare).toBeGreaterThan(UNCERTAINTY_DOMINANCE);
    expect(u.totalSd).toBeCloseTo(Math.hypot(u.runSe, u.paramSd), 12);
    // the ±2 % target is unreachable by replications — and this is NOT a null "by oversight"
    expect(u.target).toBeCloseTo(Math.abs(u.mean) * 0.02, 9);
    expect(u.repsForTarget).toBeNull();
    const v = uncertaintyVerdict(u);
    expect(v).toContain('РЕПЛИКАЦИИ НЕ ПОМОГУТ');
    expect(v).toContain('Идти МЕРЯТЬ');
  }, 300_000);

  it('когда параметры точны — вердикт называет ЧИСЛО репликаций, а не «добавь ещё»', () => {
    const net = provScene();
    // narrow the intervals 100-fold: the measurement is precise, only run noise remains
    const tight: SandboxNet = {
      ...net,
      provenance: {
        ...net.provenance!,
        stations: net.provenance!.stations.map((s) => ({
          ...s,
          ...(s.serviceMean
            ? {
              serviceMean: {
                value: s.serviceMean.value,
                n: s.serviceMean.n,
                ci: {
                  lo: s.serviceMean.value - (s.serviceMean.value - s.serviceMean.ci.lo) / 100,
                  hi: s.serviceMean.value + (s.serviceMean.ci.hi - s.serviceMean.value) / 100,
                },
              },
            }
            : {}),
        })),
      },
    };
    const rep = runTornado(tight, { ...DIVERGENT_CFG, R: 8 });
    const u = splitUncertainty(tight, rep);
    expect(u.paramShare).toBeLessThan(UNCERTAINTY_NEGLIGIBLE);
    expect(u.repsForTarget).not.toBeNull();
    expect(u.repsForTarget!).toBeGreaterThan(u.R);
    // R' = R·(SE/target)² — a formula, not "by eye"
    expect(u.repsForTarget!).toBe(Math.ceil(u.R * (u.runSe / u.target) ** 2));
    const v = uncertaintyVerdict(u);
    expect(v).toContain('ШУМ ПРОГОНА');
    expect(v).toContain(`R=${u.repsForTarget}`);
  }, 300_000);

  /**
   * A MEASURED LEVER CUT OFF BY THE LIMIT MUST BE NAMED.
   *
   * BEFORE. `terms` was built ONLY from `rep.entries`, and `plan.dropped` —
   * the levers cut off by the `TORNADO_MAX_PARAMS` limit — did not get into the report
   * at all. `paramNote` was set only when zero levers were measured. So on a network
   * where the limit cut something off, the verdict printed "⛔ REPLICATIONS WILL NOT HELP: even
   * at R=∞ ±3.59 remains. Go MEASURE: τ S5" — a number computed on a
   * TRUNCATED set, presented as the FULL parameter uncertainty.
   *
   * REPRO (measured before the fix): 6 stations, all with `serviceMean` provenance; of 20
   * movable levers the limit of 16 cut off four, among them the MEASURED `S6.tau`
   * with relSe = 0.20. The verdict said NOTHING about the cut.
   *
   * The rule: there are no silent cut-offs — whatever is dropped must
   * be named, otherwise "everything is covered" is read where only a part was.
   */
  it('измеренный рычаг, отрезанный лимитом, НАЗВАН, а ±X объявлен нижней границей', () => {
    const ids = ['S1', 'S2', 'S3', 'S4', 'S5', 'S6'];
    const many: SandboxNet = {
      source: { lambda: 0.5, cv: 1 },
      stations: ids.map((id, i) => ({
        id, serviceMean: 0.4 + i * 0.25, serviceCv: 1, servers: 1,
        out: [{ to: ids[i + 1] ?? SANDBOX_SINK, prob: 1 }],
      })),
      provenance: {
        kind: 'log-import', records: 600, window: { from: 0, to: 600 },
        stations: ids.map((id, i) => ({
          id, logNode: id, records: 100,
          serviceMean: {
            value: 0.4 + i * 0.25,
            ci: { lo: (0.4 + i * 0.25) * 0.6, hi: (0.4 + i * 0.25) * 1.4 },
            n: 100,
          },
        })),
        assumptions: [], diagnoses: [],
      },
    };
    const cfg: SensRunCfg = { seed: 42, R: 6, warmup: 500, horizon: 4_000, metric: 'leadMean' };

    // PRECONDITION: the limit really cut something off, and a MEASURED lever is among
    // what was cut. Without this check the test would be green on an empty set.
    const plan = planTornado(many, cfg);
    expect(plan.params.length).toBe(TORNADO_MAX_PARAMS);
    const droppedMeasured = plan.dropped.filter((p) => Number.isFinite(paramRelSe(many, p).relSe));
    expect(droppedMeasured.length).toBeGreaterThan(0);
    expect(droppedMeasured.map((p) => p.id)).toContain('S6.tau');

    const rep = runTornado(many, cfg);
    const u = splitUncertainty(many, rep);

    // 1. the cut-off lever GOT INTO THE REPORT as data instead of being lost
    expect(u.omitted.map((o) => o.paramId)).toContain('S6.tau');
    expect(u.omitted.find((o) => o.paramId === 'S6.tau')!.relSe).toBeCloseTo(0.2, 9);
    expect(u.omitted.find((o) => o.paramId === 'S6.tau')!.reason).toContain('лимит');
    expect(u.paramSdIsLowerBound).toBe(true);
    expect(u.counted).toBeGreaterThan(0);

    // 2. and into the TEXT a person reads — with the lever's name and a caveat
    const v = uncertaintyVerdict(u);
    expect(v).toContain('УЧТЕНО НЕ ВСЁ');
    expect(v).toContain('НИЖНЯЯ ГРАНИЦА');
    expect(v).toContain('S6');
    expect(v).toContain('не менее');
    expect(omissionNote(u)).not.toBe('');

    // 3. and when there is NOTHING to cut off there is no note: it must not become background
    const clean = splitUncertainty(provScene(), runTornado(provScene(), { ...DIVERGENT_CFG, R: 4 }));
    expect(clean.omitted).toEqual([]);
    expect(clean.paramSdIsLowerBound).toBe(false);
    expect(omissionNote(clean)).toBe('');
    expect(uncertaintyVerdict(clean)).not.toContain('УЧТЕНО НЕ ВСЁ');
  }, 900_000);

  /**
   * λ IS TAKEN FROM THE ENTRY NODE, NOT FROM THE FIRST ONE FOUND.
   *
   * The earlier code looked for `prov.stations.find((s) => s.lambda !== undefined)` —
   * the first station with a non-empty λ, whoever it belonged to. The scene below is set up so
   * that a side node comes FIRST in the provenance and has a coarsely measured λ
   * (n=5), while the entry one is precise (n=100). The different numbers must be told apart.
   */
  it('relSe для λ приходит от ВХОДНОЙ станции', () => {
    const withSide: SandboxNet = {
      source: { lambda: 1, cv: 1, route: 'ENTRY' },
      stations: [
        { id: 'SIDE', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] },
        { id: 'ENTRY', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] },
      ],
      provenance: {
        kind: 'log-import', records: 105, window: { from: 0, to: 100 },
        stations: [
          { id: 'SIDE', logNode: 'SIDE', records: 5, lambda: { value: 0.02, ci: { lo: 0.004, hi: 0.036 }, n: 5, window: 100, windowGiven: true } },
          { id: 'ENTRY', logNode: 'ENTRY', records: 100, lambda: { value: 1, ci: { lo: 0.98, hi: 1.02 }, n: 100, window: 100, windowGiven: true } },
        ],
        assumptions: [], diagnoses: [],
      },
    };
    const p = listSensitivityParams(withSide).find((x) => x.id === `${SANDBOX_SRC}.lambda`)!;
    // ENTRY: SE = (1.02−0.98)/4 = 0.01 → relSe = 0.01. SIDE would give (0.036−0.004)/4 = 0.008.
    expect(paramRelSe(withSide, p).relSe).toBeCloseTo(0.01, 12);
    expect(paramRelSe(withSide, p).relSe).not.toBeCloseTo(0.008, 6);

    // and if the ENTRY station is not in the log, it is "assumed", not "take a neighbouring one"
    const noEntry: SandboxNet = {
      ...withSide,
      provenance: { ...withSide.provenance!, stations: [withSide.provenance!.stations[0]!] },
    };
    const r = paramRelSe(noEntry, p);
    expect(Number.isNaN(r.relSe)).toBe(true);
    expect(r.note).toContain('ENTRY');
  });

  it('пороги доминирования названы числами и обоснованы', () => {
    // 0.2 of the variance share = 1−√0.8 = 10.6 % of the total SD: less than a tenth
    expect(UNCERTAINTY_NEGLIGIBLE).toBe(0.2);
    expect(UNCERTAINTY_DOMINANCE).toBe(0.8);
    expect(1 - Math.sqrt(1 - UNCERTAINTY_NEGLIGIBLE)).toBeCloseTo(0.1056, 4);
  });
});

/* ═══════════ 10. texts — PURE functions (the project has no component tests) ═══════════ */

describe('Ф51-Б3 тексты', () => {
  const rep = runTornado(divergentScene(), { ...DIVERGENT_CFG, R: 6 });
  const vd = decomposeVariance(rep.baseReps);

  it('вердикт расхождения называет ВСЕ ТРИ ответа и говорит, что они разные', () => {
    const t = divergenceVerdict(vd, rep);
    expect(t).toContain('ГДЕ ДОЛГО: SLOW');
    expect(t).toContain('КТО ИСТОЧНИК РАЗБРОСА: RARE');
    expect(t).toContain('ЧТО ДВИГАЕТ РЕЗУЛЬТАТ');
    expect(t).toContain('FRAGILE');
    expect(t).toContain('Ответы РАЗНЫЕ');
  }, 300_000);

  it('когда узел один — текст НЕ врёт про расхождение', () => {
    const one: SandboxNet = {
      source: { lambda: 0.8, cv: 1 },
      stations: [{ id: 'A', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
    };
    const cfg: SensRunCfg = { seed: 3, R: 6, warmup: 500, horizon: 4_000, metric: 'leadMean' };
    const r = runTornado(one, cfg);
    const v = decomposeVariance(r.baseReps);
    const t = divergenceVerdict(v, r);
    expect(v.bottleneckNodeId).toBe('A');
    expect(v.topVarianceNodeId).toBe('A');
    expect(t).toContain('Все три ответа указывают на один узел');
    expect(t).not.toContain('Ответы РАЗНЫЕ');
  }, 300_000);

  it('подпись торнадо обязана назвать РАЗМЕР СДВИГА — без него рейтинг не имеет смысла', () => {
    const c = tornadoCaption(rep);
    expect(c).toContain('±10 %');
    expect(c).toContain('Ранг зависит от размера сдвига');
    expect(c).toContain(`seed=${rep.seed}`);
    expect(c).toContain(`R=${rep.R}`);
    expect(c).toContain(`Прогонов ${rep.runs}`);
  }, 300_000);

  it('строка рычага помечает и незначимость, и округление, и ИЗМЕРЕННЫЙ выигрыш CRN', () => {
    const srv = rep.entries.find((e) => e.param.id === 'FRAGILE.servers')!;
    const s = tornadoRowText(srv);
    expect(s).toContain('E =');
    expect(s).toContain('сдвиг округлён');
    // the CRN gain is a NUMBER from the measurement; the word "weak" by lever kind is gone
    expect(s).toMatch(/CRN сузил SE в \d+\.\d+ раза/);
    expect(s).not.toContain('CRN слабый');
    const one = rep.entries.find((e) => e.param.id === 'SLOW.servers')!;
    expect(tornadoRowText(one)).toContain('одностороннее плечо');
    const tau = rep.entries.find((e) => e.param.id === 'SLOW.tau')!;
    expect(tornadoRowText(tau)).not.toContain('сдвиг округлён');
    expect(tornadoRowText(tau)).toMatch(/CRN сузил SE в \d+\.\d+ раза/);
  }, 300_000);

  /**
   * THE PROGRESS BAR REACHES THE END.
   *
   * `done` grew only on SUCCESSFUL arms, while the denominator is always 2P+1.
   * On this scene three arms are refused by construction (the clamped share
   * FRAGILE→SINK and two single-server nodes with nowhere to go down), so
   * progress froze at 23/27 and NEVER completed.
   * MEASURED before the fix: {done: 23, total: 27}. After: {27, 27}.
   */
  it('прогресс доходит до 100 %, даже когда часть плеч отказная', () => {
    const seen: Array<{ done: number; total: number }> = [];
    const r = runTornado(divergentScene(), { ...DIVERGENT_CFG, R: 2 }, (done, total) => {
      seen.push({ done, total });
    });
    // PRECONDITION: the scene really has refused arms, otherwise the lock is empty
    expect(r.entries.some((e) => e.downNote !== undefined || e.upNote !== undefined)).toBe(true);
    const total = 2 * r.entries.length + 1;
    const last = seen[seen.length - 1]!;
    expect(last.total).toBe(total);
    expect(last.done).toBe(total);
    /*
     * ⚠ "The last event = total" ALONE IS NOT ENOUGH: a closing call
     * `onProgress(total, total)` would give that even with a completely frozen
     * counter. So the lock is on the WHOLE sequence: exactly total+1 events
     * (zero, one per arm, the closing one), and the k-th carries done = k.
     * The "do not count refused arms" mutation breaks exactly this.
     */
    expect(seen.length).toBe(total + 1);
    seen.forEach((s, i) => {
      expect(s.done, `событие ${i}`).toBe(i);
      expect(s.total, `событие ${i}`).toBe(total);
    });
  }, 300_000);

  it('вердикт разложения не молчит, когда считать нечего', () => {
    expect(divergenceVerdict({
      metric: 'leadMean', varTotal: NaN, R: 1, shares: [],
      topVarianceNodeId: null, bottleneckNodeId: null, note: 'репликаций 1',
    }, null)).toContain('не посчитано');
  });
});
