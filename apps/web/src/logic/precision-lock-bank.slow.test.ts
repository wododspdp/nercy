/**
 * The precision lock of the bank (`biz-bank`, seeds 1–5) with a lock ceiling of
 * 800 replications / 80 M events (`PRECISION_LOCK_SLOW_*`). The target is untouched (±1%, tail ±2%), and so are the product
 * defaults (200 / 20 M).
 *
 * SLOW: ~10 min for 5 seeds (measured: 429…800 replications, 75–166 s per seed) — NOT part of the common run
 * (`SLOW_TESTS` in vitest.config.ts), run with `pnpm test:slow`. At a ceiling of 400 / 40 M the bank reached the target on 1 seed of 5.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { PRECISION_LOCK_SLOW_MAX_REPS, PRECISION_LOCK_SLOW_EVENT_CAP, PRECISION_MAX_REPS, PRECISION_EVENT_CAP, roundingUnit, displayHw } from './precision.js';
import { useSandboxStore } from '../sandbox-store.js';
import { systemHeadline } from './system-headline.js';
import { BUSINESS_TEMPLATES } from './business-templates.js';

const nums = (t: string): Array<{ v: number; d: number }> => (t.match(/\d+(?:,\d+)?/g) ?? [])
  .map((x) => ({ v: Number(x.replace(',', '.')), d: x.includes(',') ? x.split(',')[1]!.length : 0 }));

beforeAll(() => { (globalThis as { confirm?: () => boolean }).confirm = () => true; });

describe('🔴 Б-310: банк — точность на 5 сидах при потолке медленного замка 800 / 80 млн', () => {
  const rows: Array<Array<{ v: number; d: number }>> = [];
  const units: number[][] = [];
  const SEEDS = [1, 2, 3, 4, 5];

  it('потолки медленного замка — 800 / 80 млн; умолчания продукта — 200 / 20 млн', () => {
    expect([PRECISION_LOCK_SLOW_MAX_REPS, PRECISION_LOCK_SLOW_EVENT_CAP]).toEqual([800, 80_000_000]);
    expect([PRECISION_MAX_REPS, PRECISION_EVENT_CAP]).toEqual([200, 20_000_000]);
  });

  for (const seed of SEEDS) {
    it(`сид ${seed}: цель достигнута, повторов не больше потолка замка`, async () => {
      const t0 = Date.now();
      const st = useSandboxStore.getState();
      // the bank is a checked template, loaded as a user does — by the template button (`applyPreset`)
      const bank = BUSINESS_TEMPLATES.find((t) => t.id === 'biz-bank')!.make();
      st.reset(); st.applyPreset('biz-bank');
      expect(useSandboxStore.getState().net.stations.map((x) => x.id)).toEqual(bank.stations.map((x) => x.id));
      useSandboxStore.setState({ seed, precisionMaxReps: PRECISION_LOCK_SLOW_MAX_REPS, precisionEventCap: PRECISION_LOCK_SLOW_EVENT_CAP });
      await useSandboxStore.getState().run();
      const s = useSandboxStore.getState(); const r = s.result!;
      const p = r.precision!;
      // the measurement result goes to the log: replications, the worst quantity, the time
      console.log(`[Б-310] сид ${seed}: met=${p.met} повторов=${p.reps} худшая=${p.worst.key} ±${(p.worst.rel * 100).toFixed(2)}% (×${p.worst.excess.toFixed(3)} цели) ${((Date.now() - t0) / 1000).toFixed(0)} с`);
      expect(p.met, `seed ${seed}: ${s.message} / ${p.capped}`).toBe(true);
      expect(p.reps).toBeLessThanOrEqual(PRECISION_LOCK_SLOW_MAX_REPS);
      const lines = systemHeadline(r, s.net, r.agreement.bySeries ?? null).lines.filter((l) => ['lead', 'output', 'longest-wait'].includes(l.key));
      const wqKey = Object.keys(p.byKey).find((k) => k.startsWith('wq:'))!;
      rows.push(nums(lines.map((l) => `${l.value} ${l.note ?? ''}`).join(' ').replace(/95 из 100/g, '')));
      units.push([wqKey, 'leadP50', 'leadP95', 'throughput'].map((k) => roundingUnit(2 * displayHw(p.byKey[k], p.met, k)!)));
    }, 600_000);
  }

  it('одна запись на всех 5 сидах: формат одинаковый, расхождение — не больше шага округления', () => {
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
