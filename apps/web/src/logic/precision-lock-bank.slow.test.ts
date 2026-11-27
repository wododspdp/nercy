/**
 * Б-310 / Б-75 (решение владельца 24.11, вариант «а»): замок точности банка (`biz-bank`, сиды 1–5) с потолком замка
 * 800 повторов / 80 млн событий (`PRECISION_LOCK_SLOW_*`). Цель не тронута (±1%, хвост ±2%), умолчания продукта
 * (200 / 20 млн) — тоже.
 *
 * МЕДЛЕННЫЙ: ~10 мин на 5 сидов (замер Б-310: 429…800 повторов, 75–166 с на сид) — в общий прогон НЕ входит
 * (`SLOW_TESTS` в vitest.config.ts), запуск: `pnpm test:slow`. При потолке 400 / 40 млн банк дотягивал на 1 сиде из 5.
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
      // Б-320: банк — проверенный, грузится как пользователь — кнопкой заготовки (`applyPreset`)
      const bank = BUSINESS_TEMPLATES.find((t) => t.id === 'biz-bank')!.make();
      st.reset(); st.applyPreset('biz-bank');
      expect(useSandboxStore.getState().net.stations.map((x) => x.id)).toEqual(bank.stations.map((x) => x.id));
      useSandboxStore.setState({ seed, precisionMaxReps: PRECISION_LOCK_SLOW_MAX_REPS, precisionEventCap: PRECISION_LOCK_SLOW_EVENT_CAP });
      await useSandboxStore.getState().run();
      const s = useSandboxStore.getState(); const r = s.result!;
      const p = r.precision!;
      // итог замера — в лог (для бэклога): повторов, худшая величина, время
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
