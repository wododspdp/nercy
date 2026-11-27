import { describe, it, expect } from 'vitest';
import { simulate } from './sim.js';
import { mm1Net } from './builders.js';

describe('детерминизм DES (риск R3)', () => {
  const net = mm1Net(
    { kind: 'exponential', mean: 1 / 0.7 },
    { kind: 'exponential', mean: 1 },
  );
  const run = { seed: 12345, warmup: 500, horizon: 5000 };

  it('два прогона одного сида → бит-в-бит одинаковый lead-time трейс', () => {
    const a = simulate(net, run);
    const b = simulate(net, run);
    expect(a.leadTimes).toEqual(b.leadTimes);
    expect(a.throughput).toBe(b.throughput);
    expect(a.Lsystem).toBe(b.Lsystem);
    expect(a.stations[0]!.Wq).toBe(b.stations[0]!.Wq);
  });

  it('другой сид → другой трейс', () => {
    const a = simulate(net, run);
    const c = simulate(net, { ...run, seed: 999 });
    expect(a.leadTimes).not.toEqual(c.leadTimes);
  });
});
