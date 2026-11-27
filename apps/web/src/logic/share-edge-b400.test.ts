/**
 * The range edge of a transition share (`S1.to.S2`) for a variant that itself moved the share. `applyEdge` carries the edge over
 * relatively (×v/b0) — for a share this can exceed 1 (as it once did for presence): `withParam` threw, and the share
 * went to "not checked". Now the edge of a share is capped at 1.
 */
import { describe, it, expect } from 'vitest';
import { SANDBOX_SINK, type SandboxNet } from './sandbox.js';
import { paramValue, setMark, withParam } from './param-marks.js';
import { applyEdge, verdictFlips } from './robustness.js';

const net = (): SandboxNet => ({
  source: { lambda: 0.5, cv: 1, route: 'S1' },
  stations: [
    { id: 'S1', serviceMean: 0.5, serviceCv: 1, servers: 1, out: [{ to: 'S2', prob: 0.5 }, { to: SANDBOX_SINK, prob: 0.5 }] },
    { id: 'S2', serviceMean: 0.8, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] },
  ],
});

describe('Б-400: край вилки доли у варианта, поднявшего долю', () => {
  it('applyEdge упирается в 1, а не бросает; внутри [0;1] — прежний относительный сдвиг', () => {
    const base = setMark(net(), 'S1.to.S2', { tag: 'assumed', lo: 0.3, hi: 0.7 });
    const up = withParam(base, 'S1.to.S2', 0.9);
    // relatively: 0.9 × 0.7 / 0.5 = 1.26 → 1
    expect(paramValue(applyEdge(up, base, 'S1.to.S2', 0.7), 'S1.to.S2')).toBe(1);
    expect(paramValue(applyEdge(up, base, 'S1.to.S2', 0.3), 'S1.to.S2')).toBeCloseTo(0.9 * 0.3 / 0.5, 12);
    // the share is exactly 1 — the other outputs get 0 but stay in the network
    const top = applyEdge(up, base, 'S1.to.S2', 0.7);
    expect(top.stations[0]!.out.map((x) => x.prob)).toEqual([1, 0]);
  });
  it('verdictFlips проверяет долю у такого варианта (не «не проверено»)', () => {
    const base = setMark(net(), 'S1.to.S2', { tag: 'assumed', lo: 0.3, hi: 0.7 });
    const up = withParam(base, 'S1.to.S2', 0.9);
    const rep = verdictFlips([{ id: 'v0', label: 'как есть', net: base, baseline: true }, { id: 'v1', label: 'больше на S2', net: up }],
      { seed: 5, R: 4, warmup: 50, horizon: 1500, metric: 'leadMean' });
    expect(rep.notChecked.map((x) => x.path)).not.toContain('S1.to.S2');
    const c = rep.checks.find((x) => x.path === 'S1.to.S2' && x.variantId === 'v1');
    expect(c?.relative).toBe(true);
  }, 120_000);
});
