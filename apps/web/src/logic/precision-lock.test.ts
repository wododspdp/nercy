/**
 * Б-3 / Б-75 (решение владельца 24.11): замки точности с потолком добора 400 повторов (и событий — в той же
 * пропорции, 40 млн), ТОЛЬКО в тестах. Цель не тронута (±1%, хвост ±2%), умолчания продукта (200 повторов,
 * 20 млн событий) — тоже: их стережёт замок «одна запись × 5 сидов» в `template-lock.<id>.test.ts` (Б-332).
 *
 * Замер 24.11 (потолок 400): мастерская дотягивает на всех 13 сидах — 156…400 повторов, 6–17 с на сид (сиды 6 и 13 —
 * ровно на потолке). При 200 не дотягивала на 7 из 13 (Б-3). Весь набор ~2,5 мин — поэтому по одному тесту на сид
 * (каждый < 60 с), файл отдельный: идёт в общем прогоне своим воркером.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { PRECISION_LOCK_MAX_REPS, PRECISION_LOCK_EVENT_CAP, PRECISION_MAX_REPS, PRECISION_EVENT_CAP, roundingUnit, displayHw } from './precision.js';
import { useSandboxStore } from '../sandbox-store.js';
import { systemHeadline } from './system-headline.js';
import { estimateEventCount } from './sandbox.js';

const nums = (t: string): Array<{ v: number; d: number }> => (t.match(/\d+(?:,\d+)?/g) ?? [])
  .map((x) => ({ v: Number(x.replace(',', '.')), d: x.includes(',') ? x.split(',')[1]!.length : 0 }));

/** прогон заготовки на сиде с потолками замка; возвращает строки «Сводки» и шаги округления */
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
