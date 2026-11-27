/**
 * П2.2 (ядро): темп шага при ВЫТЕСНЕНИИ. Возобновлённая заявка берёт остаток работы, уже умноженный на темп в
 * момент первого начала, — второй раз не умножается. Известный ответ: темп 2 круглые сутки при ровном времени
 * (deterministic) = вдвое большее время, бит-в-бит, и при вытеснении тоже.
 */
import { describe, it, expect } from 'vitest';
import { simulate, type NetworkCfg } from './index.js';

const scene = (k: number, pace?: number): NetworkCfg => ({
  nodes: [
    {
      id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 / 0.35 }, route: 'S',
      classes: [
        { id: 'hi', share: 0.4, priority: 1, service: { kind: 'deterministic', mean: 0.25 * k } },
        { id: 'lo', share: 0.3, priority: 2, service: { kind: 'deterministic', mean: 1 * k } },
      ],
    },
    {
      id: 'S', kind: 'station', servers: 1, preemption: 'resume', service: { kind: 'deterministic', mean: 1 },
      ...(pace !== undefined ? { servicePace: { period: 24, steps: [{ until: 24, factor: pace }] } } : {}),
      out: [{ to: 'SINK', prob: 1 }],
    },
    { id: 'SINK', kind: 'sink' },
  ],
} as NetworkCfg);

describe('П2.2 ядро: темп и вытеснение', () => {
  it('темп 2 = время × 2 бит-в-бит при вытеснении с дозавершением', () => {
    const a = simulate(scene(1, 2), { seed: 5, warmup: 100, horizon: 20_000 });
    const b = simulate(scene(2), { seed: 5, warmup: 100, horizon: 20_000 });
    expect(a.stations[0]!.preemptions ?? 0).toBeGreaterThan(100);
    expect(a).toEqual(b);
  });
});
