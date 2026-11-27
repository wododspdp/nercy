import { describe, it, expect } from 'vitest';
import { simulate, type NetworkCfg } from './sim.js';
import { saturatedTwoMachineNoBuffer, checkAnalytic } from '@ops/analytic';

/**
 * Насыщённая линия: источник с λ≫μ + маленький буфер на первой станции —
 * S0 всегда занят (никогда не голодает), но очередь ограничена (нет взрыва памяти).
 * Внутренние станции с buffer=midCap → блокировка.
 */
function blockingLine(n: number, mu: number, firstCap: number, midCap: number, lambda = 2): NetworkCfg {
  const nodes: NetworkCfg['nodes'] = [
    { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 / lambda }, route: 'S0' },
  ];
  for (let i = 0; i < n; i++) {
    const next = i === n - 1 ? 'SINK' : `S${i + 1}`;
    nodes.push({
      id: `S${i}`,
      kind: 'station',
      servers: 1,
      service: { kind: 'exponential', mean: 1 / mu },
      out: [{ to: next, prob: 1 }],
      inputCap: i === 0 ? firstCap : midCap,
    });
  }
  nodes.push({ id: 'SINK', kind: 'sink' });
  return { nodes };
}

describe('блокировка: throughput падает с длиной линии (K=1)', () => {
  const throughputFor = (n: number): number =>
    simulate(blockingLine(n, 1, 4, 1), { seed: 314, warmup: 5_000, horizon: 60_000 }).throughput;

  const t2 = throughputFor(2);
  const t3 = throughputFor(3);
  const t4 = throughputFor(4);

  it(`thr: 2зв=${t2.toFixed(4)} > 3зв=${t3.toFixed(4)} > 4зв=${t4.toFixed(4)}`, () => {
    expect(t2).toBeGreaterThan(t3);
    expect(t3).toBeGreaterThan(t4);
  });

  it('все < 1 (μ): есть потери на блокировке', () => {
    expect(t2).toBeLessThan(1);
    expect(t4).toBeLessThan(t2);
  });
});

/**
 * Числовой оракул блокировки (закрывает HIGH из ревью Ф2): насыщённая
 * 2-машинная линия, экспон. μ=1 каждая, буфер 0 → throughput = (2/3)·μ.
 */
describe('DES 2-машинная линия (буфер 0) vs CTMC-оракул (±3%)', () => {
  const mu = 1;
  // S0: λ=5, cap=5 → насыщён (голодовка пренебрежима); S1 cap=0 → чистая блокировка
  const net = blockingLine(2, mu, 5, 0, 5);
  const res = simulate(net, { seed: 2718, warmup: 20_000, horizon: 200_000 });
  const oracle = saturatedTwoMachineNoBuffer(mu); // 0.6667

  it(`throughput DES=${res.throughput.toFixed(4)} vs 2/3=${oracle.toFixed(4)}`, () => {
    const c = checkAnalytic(res.throughput, oracle, 0.03);
    expect(c.ok, c.detail).toBe(true);
  });
});
