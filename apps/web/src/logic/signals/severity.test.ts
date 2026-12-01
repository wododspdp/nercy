/**
 * The severity rule (project section 6): derived from share of flow, precedent and money without a rule; unknown when
 * the share cannot be computed; a lower bound proves high/medium but never low.
 */
import { describe, expect, it } from 'vitest';
import { deriveSeverity, precedentOf, volumeOf } from './severity.js';
import { DEFAULT_PARAMS } from './params.js';
import type { Automation, CardVolume, Flow } from './types.js';

const P = DEFAULT_PARAMS.severity;
const per = { from: '2026-11-01', to: '2026-11-30' };
const vol = (share: number | null, o: Partial<CardVolume> = {}): CardVolume => ({ unit: 'deals', value: 10, currency: null, period: per, share_of_flow: share, source: { system: 'crm', ref: 'x' }, ...o });
const A = (id: string, value: number | null, o: Partial<Automation> = {}): Automation => ({
  id, trigger: 't', action: 'a', writes: [], notifies: [], account: 'service', evidence: [{ source: 's', ref: id, fact: 'f' }],
  volume: value === null ? null : { unit: 'deals', value, period: per, source: { system: 'crm', ref: `r:${id}` } }, ...o,
});
const FLOW: Flow[] = [{ source: 'crm', unit: 'deals', value: 100 }];

describe('deriveSeverity', () => {
  it('thresholds are the frozen ones', () => {
    expect(P).toEqual({ S_high: 0.2, S_med: 0.05, T_high: 3 });
  });
  it('share of flow: ≥ S_high high, ≥ S_med medium, below low; exactly on the threshold counts', () => {
    expect(deriveSeverity(vol(0.2), null, false, P).severity).toBe('high');
    expect(deriveSeverity(vol(0.199), null, false, P).severity).toBe('medium');
    expect(deriveSeverity(vol(0.05), null, false, P).severity).toBe('medium');
    expect(deriveSeverity(vol(0.049), null, false, P).severity).toBe('low');
    expect(deriveSeverity(vol(0.31), null, false, P).basis).toContain('S_high');
  });
  it('precedent: detected after ≥ T_high days high, sooner medium; money without a rule high', () => {
    expect(deriveSeverity(null, { date: '2026-10-12', detected_after_days: 3, ref: 'm' }, false, P).severity).toBe('high');
    expect(deriveSeverity(null, { date: '2026-10-12', detected_after_days: 2, ref: 'm' }, false, P).severity).toBe('medium');
    expect(deriveSeverity(vol(0.01), { date: '2026-10-12', detected_after_days: 0, ref: 'm' }, false, P).severity).toBe('medium');
    expect(deriveSeverity(null, null, true, P).severity).toBe('high');
    expect(deriveSeverity(vol(0.01), null, true, P).severity).toBe('high');
  });
  it('unknown: no volume; or a volume without the whole flow; or a lower bound below S_med', () => {
    expect(deriveSeverity(null, null, false, P).severity).toBe('unknown');
    expect(deriveSeverity(vol(null), null, false, P).severity).toBe('unknown');
    expect(deriveSeverity(vol(0.01, { partial: true }), null, false, P).severity).toBe('unknown');
    expect(deriveSeverity(vol(0.06, { partial: true }), null, false, P).severity).toBe('medium');
    expect(deriveSeverity(vol(0.25, { partial: true }), null, false, P).basis).toMatch(/нижняя граница|lower bound/);
  });
});

describe('volumeOf / precedentOf', () => {
  it('sums the known volumes, share over the flow of the same unit; some unknown → partial', () => {
    const v = volumeOf([A('a', 15), A('b', 10)], FLOW);
    expect([v.volume!.value, v.volume!.share_of_flow, v.volume!.partial]).toEqual([25, 0.25, undefined]);
    const p = volumeOf([A('a', 15), A('b', null)], FLOW);
    expect([p.volume!.value, p.volume!.partial, p.unknownIds]).toEqual([15, true, ['b']]);
    expect(volumeOf([A('a', null)], FLOW).volume).toBeNull();
    expect(volumeOf([A('a', 5)], []).volume!.share_of_flow).toBeNull();
    expect(volumeOf([A('a', 5)], [{ source: 'x', unit: 'money', value: 10 }]).volume!.share_of_flow).toBeNull();
  });
  it('different currencies are not summed: the second one counts as unknown, the volume is a lower bound', () => {
    const money = (id: string, value: number, currency: string): Automation => A(id, null, { volume: { unit: 'money', value, currency, period: per, source: { system: 'bank', ref: id } } });
    const v = volumeOf([money('a', 100, 'GEL'), money('b', 900, 'USD')], [{ source: 'bank', unit: 'money', currency: 'GEL', value: 1000 }]);
    expect([v.volume!.value, v.volume!.currency, v.volume!.share_of_flow, v.volume!.partial, v.unknownIds]).toEqual([100, 'GEL', 0.1, true, ['b']]);
  });
  it('the precedent with the longest detection wins', () => {
    const p = precedentOf([A('a', 1, { precedent: { date: '2026-10-01', detected_after_days: 2, ref: 'x' } }), A('b', 1, { precedent: { date: '2026-09-01', detected_after_days: 12, ref: 'y' } }), A('c', 1)]);
    expect(p).toEqual({ date: '2026-09-01', detected_after_days: 12, ref: 'y' });
    expect(precedentOf([A('c', 1)])).toBeNull();
  });
});
