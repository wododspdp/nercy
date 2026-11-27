/**
 * With parallel branches (cafe: kitchen ∥ bar) the branch queues add up, so
 * the customer's wait in money is overstated. The engine and the numbers do NOT change; the money screen, the report (same `lossesText`) and
 * the CLI/findings money (`notes`) carry a note. Networks without branches get no note, bit-for-bit.
 */
import { describe, it, expect } from 'vitest';
import { simulate, type RunResult } from '@ops/core';
import { evaluateEconomics, evaluateRunEconomics, lossesText, DEFAULT_ECONOMICS } from './economics.js';
import { moneyOfFindings, parallelWaitNote, PARALLEL_WAIT_NOTE } from './findings-money.js';
import { makeParallel, toNetworkCfg, SANDBOX_SINK, type SandboxNet } from './sandbox.js';
import { BUSINESS_TEMPLATES } from './business-templates.js';

const LINE: SandboxNet = {
  source: { lambda: 0.6, cv: 1, route: 'S1' },
  stations: [
    { id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'S2', prob: 1 }] },
    { id: 'S2', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'S3', prob: 1 }] },
    { id: 'S3', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] },
  ],
  costs: { unitsPerWeek: 168, waitPerHour: { '*': 2 } },
};
const FORK = makeParallel(LINE, 'S2', 2);
const W = { warmup: 20, horizon: 300 };

function reps(net: SandboxNet, n = 2): RunResult[] {
  const cfg = toNetworkCfg(net);
  return Array.from({ length: n }, (_, r) => simulate(cfg, { seed: 11, replication: r, warmup: W.warmup, horizon: W.horizon }));
}

describe('Б-371: пометка «ожидание завышено при параллельных ветках»', () => {
  it('сеть с ветками: строка потерь экрана денег/отчёта и заметки денег находок несут пометку', () => {
    expect(FORK.forks?.length).toBe(1);
    const rs = reps(FORK);
    const e = evaluateEconomics(FORK, rs, DEFAULT_ECONOMICS, W.warmup);
    expect(e.losses.parallelNote).toBe(PARALLEL_WAIT_NOTE);
    const t = lossesText(e.losses, e.lost);
    expect(t).toContain('⚠ При параллельных ветках ожидание клиента учтено по каждой ветке — завышено.');
    const m = moneyOfFindings(FORK, rs, W.horizon - W.warmup)!;
    expect(m.notes).toContain(PARALLEL_WAIT_NOTE);
  });

  it('числа с пометкой те же: пометка — только текст (поле пометки снято — то же, что посчитано без неё)', () => {
    const rs = reps(FORK);
    const e = evaluateEconomics(FORK, rs, DEFAULT_ECONOMICS, W.warmup);
    const { parallelNote, ...rest } = e.losses;
    expect(parallelNote).toBeDefined();
    // the same line without the note is exactly a prefix of the line with the note
    const plain = lossesText(rest, e.lost);
    expect(lossesText(e.losses, e.lost).startsWith(plain)).toBe(true);
    expect(plain).not.toContain('ветк');
  });

  it('сеть без веток — ни поля, ни слова (бит-в-бит прежний выход)', () => {
    const rs = reps(LINE);
    const e = evaluateEconomics(LINE, rs, DEFAULT_ECONOMICS, W.warmup);
    expect('parallelNote' in e.losses).toBe(false);
    expect(lossesText(e.losses, e.lost)).not.toContain('ветк');
    expect(moneyOfFindings(LINE, rs, W.horizon - W.warmup)!.notes.some((n) => n.includes('ветк'))).toBe(false);
    expect(parallelWaitNote(LINE)).toBeNull();
  });

  it('ревью В3: ветки есть, но цены ожидания нет (costOfDelay 0, waitPerHour нет) — «завышено» не пишем', () => {
    const net: SandboxNet = { ...FORK, costs: { unitsPerWeek: 168 } };
    const rs = reps(net);
    const free = evaluateEconomics(net, rs, { ...DEFAULT_ECONOMICS, costOfDelayPerUnitTime: 0 }, W.warmup);
    expect(free.losses.wait).toBe(0);
    expect('parallelNote' in free.losses).toBe(false);
    expect(lossesText(free.losses, free.lost)).not.toContain('ветк');
    // the same network, waiting price > 0 — the note is there (single run and mean)
    const paid = evaluateEconomics(net, rs, DEFAULT_ECONOMICS, W.warmup);
    expect(paid.losses.wait).toBeGreaterThan(0);
    expect(paid.losses.parallelNote).toBe(PARALLEL_WAIT_NOTE);
    expect(evaluateRunEconomics(net, rs[0]!, { ...DEFAULT_ECONOMICS, costOfDelayPerUnitTime: 0 }, W.warmup).losses.parallelNote).toBeUndefined();
    expect(evaluateRunEconomics(net, rs[0]!, DEFAULT_ECONOMICS, W.warmup).losses.parallelNote).toBe(PARALLEL_WAIT_NOTE);
  });

  it('заготовка «Кафе с доставкой» (кухня ∥ бар) — пометка есть', () => {
    const cafe = BUSINESS_TEMPLATES.find((t) => t.id === 'biz-cafe')!.make();
    expect(parallelWaitNote(cafe)).toBe(PARALLEL_WAIT_NOTE);
    // the check mirrors `hasForkJoin`: either half suffices (a broken network with only a fork or only a join still has branches)
    expect(parallelWaitNote({ joins: [{ id: 'J', out: [] }] } as unknown as SandboxNet)).toBe(PARALLEL_WAIT_NOTE);
    expect(parallelWaitNote({ forks: [{ id: 'F', branches: ['A', 'B'] }] } as unknown as SandboxNet)).toBe(PARALLEL_WAIT_NOTE);
  });
});
