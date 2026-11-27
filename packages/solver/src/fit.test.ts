import { describe, it, expect } from 'vitest';
import type { NetworkCfg } from '@ops/core';
import { fitObservables, fitScore, type FitOpts } from './fit.js';

/**
 * BLOCKING adversarial test of fit scoring. Without it the scoring is a sham:
 * the reference model MUST pass fit, deliberately wrong structures must fail.
 * True model: SRC → A → B(rework 20% → B) → SINK.
 */
const EXP = (mean: number) => ({ kind: 'exponential' as const, mean });
const LAMBDA = 0.5;

// TRUE model (known to the engine): 2 stations, B with a 20% rework loop.
const TRUE_NET: NetworkCfg = {
  nodes: [
    { id: 'SRC', kind: 'source', interarrival: EXP(1 / LAMBDA), route: 'A' },
    { id: 'A', kind: 'station', servers: 1, service: EXP(1), out: [{ to: 'B', prob: 1 }] },
    { id: 'B', kind: 'station', servers: 1, service: EXP(1), out: [{ to: 'SINK', prob: 0.8 }, { to: 'B', prob: 0.2 }] },
    { id: 'SINK', kind: 'sink' },
  ],
};

// EQUIVALENT structure: same physics, different ids (must PASS — metrics, not isomorphism).
const EQUIV_NET: NetworkCfg = {
  nodes: [
    { id: 'SRC', kind: 'source', interarrival: EXP(1 / LAMBDA), route: 'P' },
    { id: 'P', kind: 'station', servers: 1, service: EXP(1), out: [{ to: 'Q', prob: 1 }] },
    { id: 'Q', kind: 'station', servers: 1, service: EXP(1), out: [{ to: 'SINK', prob: 0.8 }, { to: 'Q', prob: 0.2 }] },
    { id: 'SINK', kind: 'sink' },
  ],
};

// WRONG 1: the rework loop is lost (B without a return) → lower effective load, shorter CT.
const LOST_LOOP: NetworkCfg = {
  nodes: [
    { id: 'SRC', kind: 'source', interarrival: EXP(1 / LAMBDA), route: 'A' },
    { id: 'A', kind: 'station', servers: 1, service: EXP(1), out: [{ to: 'B', prob: 1 }] },
    { id: 'B', kind: 'station', servers: 1, service: EXP(1), out: [{ to: 'SINK', prob: 1 }] },
    { id: 'SINK', kind: 'sink' },
  ],
};

// WRONG 2: merged nodes (A+B → one station, service=2, self-loop) → a different queue structure.
const MERGED: NetworkCfg = {
  nodes: [
    { id: 'SRC', kind: 'source', interarrival: EXP(1 / LAMBDA), route: 'AB' },
    { id: 'AB', kind: 'station', servers: 1, service: EXP(2), out: [{ to: 'SINK', prob: 0.8 }, { to: 'AB', prob: 0.2 }] },
    { id: 'SINK', kind: 'sink' },
  ],
};

// WRONG 3: an extra server at A → lower utilization → shorter CT.
const EXTRA_SERVER: NetworkCfg = {
  nodes: [
    { id: 'SRC', kind: 'source', interarrival: EXP(1 / LAMBDA), route: 'A' },
    { id: 'A', kind: 'station', servers: 2, service: EXP(1), out: [{ to: 'B', prob: 1 }] },
    { id: 'B', kind: 'station', servers: 1, service: EXP(1), out: [{ to: 'SINK', prob: 0.8 }, { to: 'B', prob: 0.2 }] },
    { id: 'SINK', kind: 'sink' },
  ],
};

const OPTS: FitOpts = { seed: 1001, R: 24, warmup: 3_000, horizon: 60_000 };
// observables of the true model on the HOLD-OUT seed (kept by the engine)
const TRUTH_OBS = fitObservables(TRUE_NET, { ...OPTS, seed: 777 });

describe('fit-скоринг: БЛОКИРУЮЩИЙ адверсариальный (эталон проходит, кривые фейлят)', () => {
  it('эталонная модель (другой сид) ПРОХОДИТ fit', () => {
    const r = fitScore(TRUE_NET, TRUTH_OBS, OPTS);
    expect(r.fit, JSON.stringify(r.verdicts.map((v) => `${v.metric}:${v.relDiff.toFixed(2)}`))).toBe(true);
    expect(r.parsimonyPenalty).toBe(0);
  });

  it('ЭКВИВАЛЕНТНАЯ структура (другие id, та же физика) ПРОХОДИТ (метрики, не изоморфизм)', () => {
    const r = fitScore(EQUIV_NET, TRUTH_OBS, OPTS);
    expect(r.fit).toBe(true);
  });

  it('🔴 потерянная rework-петля — ФЕЙЛИТ', () => {
    expect(fitScore(LOST_LOOP, TRUTH_OBS, OPTS).fit).toBe(false);
  });

  it('🔴 слитые узлы (merged) — ФЕЙЛИТ', () => {
    expect(fitScore(MERGED, TRUTH_OBS, OPTS).fit).toBe(false);
  });

  it('🔴 лишний сервер — ФЕЙЛИТ', () => {
    expect(fitScore(EXTRA_SERVER, TRUTH_OBS, OPTS).fit).toBe(false);
  });

  it('stationRhos в вердикте: EXTRA_SERVER ловится по вектору загрузок (rho_A=0.25≠0.5)', () => {
    const r = fitScore(EXTRA_SERVER, TRUTH_OBS, OPTS);
    expect(r.verdicts.find((v) => v.metric === 'stationRhos')!.ok).toBe(false);
  });

  it('stationRhos: разное число станций (merged=1 vs эталон=2) → структурный fail', () => {
    const r = fitScore(MERGED, TRUTH_OBS, OPTS);
    expect(r.verdicts.find((v) => v.metric === 'stationRhos')!.ok).toBe(false);
  });

  it('парсимония: merged (1 станция) vs эталон (2) — penalty 0; лишний узел → penalty', () => {
    // add an extra transit station to the reference → penalty>0
    const extraNode: NetworkCfg = {
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: EXP(1 / LAMBDA), route: 'A' },
        { id: 'A', kind: 'station', servers: 1, service: EXP(1), out: [{ to: 'T', prob: 1 }] },
        { id: 'T', kind: 'station', servers: 1, service: EXP(0.01), out: [{ to: 'B', prob: 1 }] },
        { id: 'B', kind: 'station', servers: 1, service: EXP(1), out: [{ to: 'SINK', prob: 0.8 }, { to: 'B', prob: 0.2 }] },
        { id: 'SINK', kind: 'sink' },
      ],
    };
    expect(fitScore(extraNode, TRUTH_OBS, OPTS).parsimonyPenalty).toBeGreaterThan(0);
  });
});
