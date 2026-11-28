/**
 * Backtest: checking the model against the past. The judge is a log with a KNOWN truth: it was produced by the same model
 * on different random numbers (`telemetry.eventLog`). A correct model must give "similar"; a model with
 * a distorted time on one step — a discrepancy on exactly that step, the rest within tolerance.
 */
import { describe, it, expect } from 'vitest';
import { simulate, type RunResult } from '@ops/core';
import { backtest, casesOf, modelLogRecords } from './backtest.js';
import { toNetworkCfg, SANDBOX_SINK, type SandboxNet } from './sandbox.js';

const H = 3600;
const W = 20000;
const net = (bMean = 1.2): SandboxNet => ({
  source: { lambda: 1, cv: 1, classes: [{ id: 'P', share: 0.6, priority: 1 }, { id: 'R', share: 0.4, priority: 1 }] },
  stations: [
    { id: 'A', serviceMean: 0.7, serviceCv: 1, servers: 1, out: [{ to: 'B', prob: 1 }] },
    { id: 'B', serviceMean: bMean, serviceCv: 1, servers: 2, out: [{ to: SANDBOX_SINK, prob: 1 }] },
  ],
});
// "the past": one long history of the same model (seed 101)
const truth = simulate(toNetworkCfg(net()), { seed: 101, warmup: 0, horizon: W, telemetry: { bucket: 100, eventLog: true } });
const LOG = modelLogRecords(truth, H);
const reps = (n: SandboxNet): RunResult[] => [0, 1, 2, 3, 4].map((r) => simulate(toNetworkCfg(n), { seed: 7, replication: r, warmup: 200, horizon: 200 + W, telemetry: { bucket: 100, leadByClass: true } }));

describe('П1: проверка модели на прошлом', () => {
  it('верная схема: «похоже» — время прохода (и по классам), ожидание и работа по шагам, поток', () => {
    const rep = backtest(net(), LOG, reps(net()), { unitSec: H, windowLen: W });
    expect(rep.total).toBeGreaterThanOrEqual(8);
    expect(rep.verdict).toBe('похоже');
    expect(rep.rows.find((r) => r.metric === 'R.leadP95')).toBeDefined();
    expect(rep.rows.find((r) => r.metric === 'throughput')!.match).toBe(true);
  });

  it('искажённое время шага B (1.8 вместо 1.2): расхождение на работе и ожидании B, шаг A — в допуске', () => {
    const rep = backtest(net(1.8), LOG, reps(net(1.8)), { unitSec: H, windowLen: W });
    const row = (m: string) => rep.rows.find((r) => r.metric === m)!;
    expect(row('B.service').match).toBe(false);
    expect(row('B.service').diffPct).toBeGreaterThan(40);
    expect(row('B.wq').match).toBe(false);
    expect(row('A.service').match).toBe(true);
    expect(rep.verdict).not.toBe('похоже');
  });

  it('заявка с законченным первым шагом и незаконченным вторым — не во времени прохода (иначе хвост обрезан)', () => {
    const recs = [
      { id: 'a', node: 'A', arrival: 0, start: 0, end: 3600, censored: false }, { id: 'a', node: 'B', arrival: 3600, start: 3600, end: 7200, censored: false },
      { id: 'b', node: 'A', arrival: 0, start: 0, end: 3600, censored: false }, { id: 'b', node: 'B', arrival: 3600, start: 3600, end: 9000, censored: false },
      { id: 'c', node: 'A', arrival: 0, start: 0, end: 600, censored: false }, { id: 'c', node: 'B', arrival: 600, start: 600, censored: true },
    ];
    const rep = backtest(net(), recs, reps(net()), { unitSec: H, windowLen: W });
    expect(rep.rows.find((r) => r.metric === 'leadP50')!.n).toBe(2);
    expect(rep.incompleteCases).toBe(1);
  });

  it('незавершённые заявки не входят во время прохода и названы; этап журнала без шага на схеме — назван', () => {
    const cut = [...LOG.slice(0, 2000), { id: 'x', node: 'A', arrival: 1, start: 2, censored: true }, { id: 'y', node: 'Z', arrival: 1, start: 2, end: 3, censored: false }];
    expect(casesOf(cut).find((c) => c.id === 'x')!.complete).toBe(false);
    const rep = backtest(net(), cut, reps(net()), { unitSec: H, windowLen: W });
    expect(rep.incompleteCases).toBeGreaterThanOrEqual(1);
    expect(rep.notes.join(' ')).toMatch(/не завершены/);
    expect(rep.notes.join(' ')).toMatch(/этап «Z» есть в журнале, но нет на схеме/);
  });
});

describe('П1: находки ревью', () => {
  it('без номера заявки — время прохода и поток не сверяются, сказано; пустой счёт — «нечего сверять»', () => {
    const noId = LOG.slice(0, 500).map(({ id: _i, ...r }) => r);
    const rep = backtest(net(), noId, reps(net()), { unitSec: H, windowLen: W });
    expect(rep.rows.some((r) => r.metric === 'leadP95' || r.metric === 'throughput')).toBe(false);
    expect(rep.notes.join(' ')).toMatch(/нет номера заявки/);
    const empty = backtest(net(), [{ id: 'q', node: 'Z', arrival: 0, start: 0, end: 1, censored: false }], reps(net()), { unitSec: H, windowLen: W });
    expect(empty.verdict).toBe('нечего сверять');
  });

  it('R < 5: ДИ модели не используется (иначе при R = 2 «совпадает» почти всё), сказано', () => {
    const two = reps(net(1.8)).slice(0, 2);
    const rep = backtest(net(1.8), LOG, two, { unitSec: H, windowLen: W });
    expect(rep.notes.join(' ')).toMatch(/репликаций 2 < 5/);
    expect(rep.rows.find((r) => r.metric === 'B.wq')!.match).toBe(false);
    // the rule directly: at R < 5 a match is the 15% tolerance only, the CI width does not rescue
    for (const r of rep.rows) expect(r.match).toBe(Math.abs(r.model - r.log) <= 0.15 * Math.abs(r.log));
  });

  it('R < 5 на грани: строка вне допуска, но внутри широкого ДИ (t ≈ 12,7) — НЕ «совпало»', () => {
    // a moderate distortion: some rows exceed 15%, but with two replications the CI is huge
    const two = reps(net(1.45)).slice(0, 2);
    const rep = backtest(net(1.45), LOG, two, { unitSec: H, windowLen: W });
    const edge = rep.rows.filter((r) => Math.abs(r.model - r.log) > 0.15 * Math.abs(r.log) && Number.isFinite(r.hi) && Math.abs(r.model - r.log) <= (r.hi - r.lo) / 2);
    expect(edge.length).toBeGreaterThan(0); // the scene really distinguishes "with CI" from "without CI"
    for (const r of edge) expect(r.match).toBe(false);
  });

  it('показатель с малой выборкой показан, но в счёт «похоже» не идёт', () => {
    const tiny = LOG.slice(0, 30); // ~15 jobs: lead time by class has fewer than 20 observations
    const rep = backtest(net(), tiny, reps(net()), { unitSec: H, windowLen: W });
    const low = rep.rows.filter((r) => r.lowN);
    expect(low.length).toBeGreaterThan(0);
    expect(rep.total).toBe(rep.rows.length - low.length);
  });
});
