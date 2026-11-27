/**
 * Precision locks with a ceiling of 400 added replications (and events — in the same
 * proportion, 40 M), ONLY in tests. The target is untouched (±1%, tail ±2%), and so are the product defaults (200 replications,
 * 20 M events): they are guarded by the lock "one record × 5 seeds" in `template-lock.<id>.test.ts`.
 *
 * Measured (ceiling 400): the workshop reaches the target on all 13 seeds — 156…400 replications, 6–17 s per seed (seeds 6 and 13 —
 * exactly at the ceiling). At 200 it fell short on 7 of 13. The whole set takes ~2.5 min — hence one test per seed
 * (each < 60 s), in a separate file: it runs in the common run in its own worker.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { PRECISION_LOCK_MAX_REPS, PRECISION_LOCK_EVENT_CAP, PRECISION_MAX_REPS, PRECISION_EVENT_CAP, roundingUnit, displayHw } from './precision.js';
import { useSandboxStore } from '../sandbox-store.js';
import { systemHeadline } from './system-headline.js';
import { estimateEventCount } from './sandbox.js';

const nums = (t: string): Array<{ v: number; d: number }> => (t.match(/\d+(?:,\d+)?/g) ?? [])
  .map((x) => ({ v: Number(x.replace(',', '.')), d: x.includes(',') ? x.split(',')[1]!.length : 0 }));

/** a run of a template on a seed with the lock ceilings; returns the "Summary" lines and the rounding steps */
async function runLocked(load: () => void, seed: number) {
  const st = useSandboxStore.getState();
  st.reset(); load();
  useSandboxStore.setState({ seed, precisionMaxReps: PRECISION_LOCK_MAX_REPS, precisionEventCap: PRECISION_LOCK_EVENT_CAP });
  await useSandboxStore.getState().run();
  const s = useSandboxStore.getState(); const r = s.result!;
  const lines = systemHeadline(r, s.net, r.agreement.bySeries ?? null).lines.filter((l) => ['lead', 'output', 'longest-wait'].includes(l.key));
  const wqKey = Object.keys(r.precision!.byKey).find((k) => k.startsWith('wq:'))!;
  return {
    s, r,
    row: nums(lines.map((l) => `${l.value} ${l.note ?? ''}`).join(' ').replace(/95 из 100/g, '')),
    units: [wqKey, 'leadP50', 'leadP95', 'throughput'].map((k) => roundingUnit(2 * displayHw(r.precision!.byKey[k], r.precision!.met, k)!)),
  };
}

beforeAll(() => { (globalThis as { confirm?: () => boolean }).confirm = () => true; });

describe('🔴 Б-3: мастерская — точность на 13 сидах при потолке замка 400', () => {
  const rows: Array<Array<{ v: number; d: number }>> = [];
  const units: number[][] = [];
  const SEEDS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13];

  it('потолки замка — вдвое против продукта; «↺ Сброс» возвращает умолчания продукта', () => {
    expect([PRECISION_LOCK_MAX_REPS, PRECISION_LOCK_EVENT_CAP]).toEqual([400, 40_000_000]);
    expect([PRECISION_MAX_REPS, PRECISION_EVENT_CAP]).toEqual([200, 20_000_000]);
    useSandboxStore.setState({ precisionMaxReps: 400, precisionEventCap: 1 });
    useSandboxStore.getState().reset();
    const s = useSandboxStore.getState();
    expect([s.precisionMaxReps, s.precisionEventCap]).toEqual([PRECISION_MAX_REPS, PRECISION_EVENT_CAP]);
  });

  it('Б-75: потолок событий стора доходит до добора (маленький потолок — добор упирается в события)', async () => {
    const st = useSandboxStore.getState();
    st.reset(); st.applyPreset('biz-workshop');
    const perRep = estimateEventCount(useSandboxStore.getState().net, useSandboxStore.getState().horizon, 1);
    useSandboxStore.setState({ seed: 1, precisionMaxReps: PRECISION_LOCK_MAX_REPS, precisionEventCap: perRep * 20 });
    await useSandboxStore.getState().run();
    const p = useSandboxStore.getState().result!.precision!;
    expect(p.reps).toBe(20);
    expect([p.met, p.capped]).toEqual([false, 'сеть тяжёлая — потолок 20 повторов по событиям']);
  }, 60_000);

  for (const seed of SEEDS) {
    it(`сид ${seed}: цель достигнута, повторов не больше потолка замка`, async () => {
      const { s, r, row, units: u } = await runLocked(() => useSandboxStore.getState().applyPreset('biz-workshop'), seed);
      expect(r.precision!.met, `seed ${seed}: ${s.message}`).toBe(true);
      expect(r.precision!.reps).toBeLessThanOrEqual(PRECISION_LOCK_MAX_REPS);
      rows.push(row); units.push(u);
    }, 120_000);
  }

  it('одна запись на всех 13 сидах: формат одинаковый, расхождение — не больше шага округления', () => {
    expect(rows.length, 'не все сиды прогнаны (см. падения выше)').toBe(SEEDS.length);
    for (let k = 0; k < rows[0]!.length; k++) {
      const col = rows.map((r) => r[k]!);
      expect(new Set(col.map((c) => c.d)).size, `знаки числа №${k}: ${col.map((c) => c.v).join(' / ')}`).toBe(1);
      const span = Math.max(...col.map((c) => c.v)) - Math.min(...col.map((c) => c.v));
      const step = Math.max(...units.map((u) => u[k]!));
      expect(span, `число №${k} ${col.map((c) => c.v).join(' / ')} (шаг ${step})`).toBeLessThanOrEqual(step + 1e-9);
    }
  });
});
