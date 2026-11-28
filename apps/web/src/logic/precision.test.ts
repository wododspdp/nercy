/**
 * "Stable and unambiguous": the same inputs give the same number.
 * Measured before: 5 replications, a seed change moved the workshop's p95 by 8.8% (27.5…30.0 h). After: the run adds replications up to
 * ±1% (tail ±2%), only stable digits are shown; on different seeds the printed value matches or differs by 1 rounding step.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { simulate } from '@ops/core';
import {
  metricPrecision, roundingUnit, stableNum, displayHw, nextReps, worstOf, maxRepsByEvents, precisionNote, precisionVerdict, headlinePrecision,
  PRECISION_MIN_REPS, PRECISION_MAX_REPS, HEADLINE_WAIT_MIN_OBS, PRECISION_EVENT_CAP, PRECISION_LOCK_MAX_REPS, PRECISION_LOCK_EVENT_CAP,
} from './precision.js';
import { useSandboxStore } from '../sandbox-store.js';
import { systemHeadline } from './system-headline.js';
import { toNetworkCfg } from './sandbox.js';
import { balanceReport, LAW_REPS } from './balance.js';

describe('точность: чистые функции', () => {
  it('полуширина 95% по t: [1,2,3,4,5] → 2,776·√(2,5/5)', () => {
    const p = metricPrecision([1, 2, 3, 4, 5]);
    expect(p.mean).toBe(3);
    expect(p.hw).toBeCloseTo(2.7764 * Math.sqrt(2.5 / 5), 3);
    expect(p.rel).toBeCloseTo(p.hw / 3, 12);
    expect(metricPrecision([7]).hw).toBe(Infinity);
    expect(Number.isNaN(metricPrecision([]).mean)).toBe(true);
  });

  it('шаг округления — наименьшая степень 10 не меньше 2·hw; знаки по шагу, нули в конце пишутся', () => {
    // exact powers are their own step
    expect([0.0084, 0.01, 0.011, 0.18, 0.6, 1, 1.16, 7, 1000].map(roundingUnit))
      .toEqual([0.01, 0.01, 0.1, 1, 1, 1, 10, 10, 1000]);
    // the step is NOT smaller than min and is only a power of 10 — over the whole range, not at selected points
    for (let e = -6; e <= 6; e += 0.037) {
      const min = 10 ** e; const u = roundingUnit(min);
      expect(u, `min=${min}`).toBeGreaterThanOrEqual(min * (1 - 1e-12));
      expect(u, `min=${min}`).toBeLessThan(10 * min * (1 + 1e-12));
      expect(Math.abs(Math.log10(u) - Math.round(Math.log10(u))), `min=${min}`).toBeLessThan(1e-9);
    }
    expect(stableNum(0.0968, 0.0042)).toBe('0,10'); // 2·0.0042 = 0.0084 → step 0.01 — "0,10", not "0,1"
    expect(stableNum(8.81, 0.176)).toBe('9'); // 2·0.176 = 0.35 → step 1
    // workshop, seed 3: p95 29.00, tail ±2% → 2·0.58 = 1.16 → step 10 → "30": not "28", and it does not jump
    expect(stableNum(28.9997, 0.58)).toBe('30');
    expect(stableNum(29.01, 0.58)).toBe('30');
    expect(stableNum(13.17, 0.13)).toBe('13'); // 2·0.13 = 0.26 → step 1
    expect(stableNum(1.234, undefined)).toBe('1,2'); // without a precision estimate — the previous format
    expect(stableNum(NaN, 1)).toBe('—');
    // noise larger than the number (wait 4.34, step 10) — not "0" but two significant digits
    expect(stableNum(4.34, 2.6)).toBe('4,3');
    expect(stableNum(0.0434, 0.06)).toBe('0,043');
    expect(stableNum(434, 600)).toBe('430');
    expect(stableNum(-4.34, 2.6)).toBe('-4,3');
    expect(stableNum(10, 2.6)).toBe('10'); // step = the number — the previous rule
    expect(stableNum(0, 2.6)).toBe('0');
  });

  it('Б-8: hw → 0 — не больше 6 значащих цифр и без RangeError (hw < 5e-101 раньше падал)', () => {
    expect(stableNum(13, 1e-17)).toBe('13,0000');
    expect(stableNum(13, 1e-200)).toBe('13,0000');
    // the step grows too: otherwise x / step would overflow to ∞ and "∞" would be printed
    expect(stableNum(13, 5e-324)).toBe('13,0000');
    expect(stableNum(1e10, 1e-300)).toBe((1e10).toLocaleString('ru-RU', { maximumFractionDigits: 0 }));
    expect(stableNum(0.0968, 1e-300)).toBe('0,0968000');
    expect(stableNum(1234567, 1e-12)).toBe((1234567).toLocaleString('ru-RU', { maximumFractionDigits: 0 }));
    expect(stableNum(0, 1e-150)).toBe('0,000000');
    expect(stableNum(-2.5, 4e-102)).toBe('-2,50000');
    // the bound does not affect ordinary half-widths: exactly 6 significant digits — the previous format
    expect(stableNum(1.23456, 0.000004)).toBe('1,23456');
  });

  it('знаки при достигнутой цели — от ЦЕЛИ (не прыгают от шума); не дотянули — от фактической полуширины', () => {
    const p = { mean: 10, hw: 0.031, rel: 0.0031 };
    expect(displayHw(p, true, 'leadP50')).toBeCloseTo(0.1, 12);
    expect(displayHw(p, true, 'leadP95')).toBeCloseTo(0.2, 12);
    expect(displayHw(p, false, 'leadP50')).toBe(0.031);
    expect(displayHw({ mean: 0.1, hw: 0.004, rel: 0.009, scale: 0.42 }, true, 'wq:X')).toBeCloseTo(0.0042, 12); // waiting — from the scale of the pass
  });

  it('добор: не меньше 10 повторов; рост по √R с запасом; потолки повторов и событий', () => {
    expect(nextReps(5, 0.5, 200)).toBe(PRECISION_MIN_REPS);
    expect(nextReps(5, 3, 200)).toBe(54); // 5·3²·1,2
    expect(nextReps(10, 0.9, 200)).toBe(10); // the target is reached
    expect(nextReps(10, 1.05, 200)).toBe(15); // at least +5
    expect(nextReps(10, 2, 200)).toBe(48); // 10·2²·1.2 — a margin even after ten
    expect(nextReps(40, 10, 200)).toBe(200);
    expect(nextReps(5, Infinity, 200)).toBe(PRECISION_MIN_REPS);
    expect(maxRepsByEvents(PRECISION_EVENT_CAP / 30, 5)).toBe(30);
    expect(maxRepsByEvents(10, 5)).toBe(PRECISION_MAX_REPS);
    expect(maxRepsByEvents(PRECISION_EVENT_CAP, 5)).toBe(5); // not less than what was already requested
    // the lock's ceilings (400 replications, 40 M events) are parameters; the default is the product's
    expect(maxRepsByEvents(10, 5, PRECISION_LOCK_MAX_REPS)).toBe(400);
    expect(maxRepsByEvents(70_000, 5)).toBe(200);
    expect(maxRepsByEvents(70_000, 5, PRECISION_LOCK_MAX_REPS)).toBe(285); // 20 M / 70 k — the product's event ceiling
    expect(maxRepsByEvents(70_000, 5, PRECISION_LOCK_MAX_REPS, PRECISION_LOCK_EVENT_CAP)).toBe(400);
    expect(maxRepsByEvents(0, 5, PRECISION_LOCK_MAX_REPS)).toBe(400);
  });

  it('ревью 87ba3fb №4: полуширина p95 включает расхождение «объединённый − средний по повторам» (синтетика без разброса)', () => {
    // every replication has p95 = 5 (no spread, hw = 0), while the pooled sample 1…100 gives p95 ≈ 95
    const leadTimes = Array.from({ length: 100 }, (_, i) => i + 1);
    const reps = Array.from({ length: 10 }, () => ({ leadP50: 50, leadP95: 5, throughput: 1, stations: [], leadTimes }));
    const by = headlinePrecision(reps);
    expect(by['leadP95']!.mean).toBeCloseTo(95.05, 6);
    expect(by['leadP95']!.hw).toBeCloseTo(90.05, 6); // 0 + |95,05 − 5|
    expect(by['leadP50']!.hw).toBeCloseTo(0.5, 6); // 0 + |50,5 − 50|
  });

  it('Б-382: шаг ожидания для добора — тот же, что у «Сводки»: редкий (< 20 наблюдений за прогон) не выбирается', () => {
    // RARE waits longer (Wq 5), but 1 observation per replication × 10 = 10 < 20; COMMON — Wq 2, 50 per replication
    const rep = (k: number, rareServed: number | undefined) => ({
      leadP50: 1, leadP95: 2, throughput: 1,
      stations: [
        { id: 'RARE', Wq: 5 + 0.01 * k, ...(rareServed !== undefined ? { served: rareServed } : {}) },
        { id: 'COMMON', Wq: 2 + 0.01 * k, served: 50 },
      ],
    });
    const keyOf = (reps: ReturnType<typeof rep>[]) => Object.keys(headlinePrecision(reps)).filter((x) => x.startsWith('wq:'));
    expect(HEADLINE_WAIT_MIN_OBS).toBe(20);
    expect(keyOf(Array.from({ length: 10 }, (_, k) => rep(k, 1)))).toEqual(['wq:COMMON']);
    // exactly at the threshold (2 × 10 = 20) — no longer rare
    expect(keyOf(Array.from({ length: 10 }, (_, k) => rep(k, 2)))).toEqual(['wq:RARE']);
    // no observation count (old input) — as before, by the longest wait
    expect(keyOf(Array.from({ length: 10 }, (_, k) => rep(k, undefined)))).toEqual(['wq:RARE']);
    // all steps are rare — the longest of the rare ones (as in the "Summary")
    const allThin = Array.from({ length: 5 }, (_, k) => ({ ...rep(k, 1), stations: rep(k, 1).stations.map((s) => ({ ...s, served: 1 })).reverse() })); // the long one is not first
    expect(keyOf(allThin)).toEqual(['wq:RARE']);
  });

  it('Б-382: на прогоне стора добор и «Сводка» называют один и тот же шаг (заготовка склада)', async () => {
    (globalThis as { confirm?: () => boolean }).confirm = () => true;
    const st = useSandboxStore.getState();
    st.reset(); st.applyPreset('biz-warehouse'); useSandboxStore.setState({ seed: 1 });
    await useSandboxStore.getState().run();
    const s = useSandboxStore.getState(); const r = s.result!;
    const wqKey = Object.keys(r.precision!.byKey).find((k) => k.startsWith('wq:'))!;
    const line = systemHeadline(r, s.net, r.agreement.bySeries ?? null).lines.find((l) => l.key === 'longest-wait')!;
    const named = s.net.stations.find((x) => wqKey === `wq:${x.id}`)!;
    expect(line.value.includes(named.label ?? named.id), `${line.value} / ${wqKey}`).toBe(true);
  });

  it('ревью 87ba3fb №5: никто не дошёл до выхода — не «точно», причина названа', () => {
    const v = precisionVerdict(10, { leadP50: { mean: NaN, hw: NaN, rel: NaN }, throughput: { mean: 0, hw: 0, rel: 0 } }, 200);
    expect([v.met, v.capped]).toEqual([false, 'никто не дошёл до выхода — мерить нечего']);
  });

  it('итог: точно — только при цели И ≥10 повторах; тяжёлая сеть у потолка событий — не «точно», причина названа', () => {
    const ok = { leadP50: { mean: 1, hw: 0.005, rel: 0.005 } };
    expect(precisionVerdict(12, ok, 200).met).toBe(true);
    const few = precisionVerdict(6, ok, 6);
    expect(few.met).toBe(false);
    expect(few.capped).toBe('сеть тяжёлая — потолок 6 повторов по событиям');
    const loose = precisionVerdict(200, { leadP50: { mean: 1, hw: 0.03, rel: 0.03 } }, 200);
    expect([loose.met, loose.capped]).toEqual([false, 'потолок 200 повторов']);
    // at the lock's ceiling the reason names it, not the product's 200
    expect(precisionVerdict(400, { leadP50: { mean: 1, hw: 0.03, rel: 0.03 } }, 400, PRECISION_LOCK_MAX_REPS).capped).toBe('потолок 400 повторов');
    expect(precisionVerdict(287, { leadP50: { mean: 1, hw: 0.03, rel: 0.03 } }, 287, PRECISION_LOCK_MAX_REPS).capped).toBe('сеть тяжёлая — потолок 287 повторов по событиям');
  });

  it('худшая величина — относительно СВОЕЙ цели: хвост 1,8% лучше середины 1,2%', () => {
    const w = worstOf({ leadP95: { mean: 1, hw: 0.018, rel: 0.018 }, leadP50: { mean: 1, hw: 0.012, rel: 0.012 }, x: { mean: NaN, hw: NaN, rel: NaN } });
    expect(w.key).toBe('leadP50');
    expect(w.excess).toBeCloseTo(1.2, 12);
    expect(precisionNote({ reps: 44, met: true, capped: null, byKey: {}, worst: { key: 'leadP50', rel: 0.008, excess: 0.8 } })).toContain('44 повторов');
    expect(precisionNote({ reps: 200, met: false, capped: 'потолок 200 повторов', byKey: {}, worst: { key: 'leadP95', rel: 0.031, excess: 1.55 } }))
      .toBe('точность ±3,1% — цель ±2% не достигнута: потолок 200 повторов (200 повторов)');
  });
});

describe('🔴 калькулятор: прогон стора сам добирает точность', () => {
  beforeEach(() => {
    (globalThis as { confirm?: () => boolean }).confirm = () => true;
    useSandboxStore.getState().reset();
  });

  it('по умолчанию включено; повторы — с продолжением номеров (повтор по шапке тот же); шапка = фактическое R', async () => {
    expect(useSandboxStore.getState().autoPrecision).toBe(true);
    useSandboxStore.getState().applyPreset('biz-clinic');
    await useSandboxStore.getState().run();
    const s = useSandboxStore.getState(); const r = s.result!;
    const n = r.ctx.reps.length;
    expect(n).toBeGreaterThanOrEqual(PRECISION_MIN_REPS);
    expect(n).toBeGreaterThan(s.replications);
    expect([r.replications, r.meta.replications, r.precision!.reps]).toEqual([n, n, n]);
    expect(r.precision!.met).toBe(true);
    expect(s.message).toContain(`${n} повторов`);
    // the last added replication = the bare engine with the same seed and its index
    const last = simulate(toNetworkCfg(s.net), { seed: s.seed, replication: n - 1, warmup: s.warmup, horizon: s.horizon });
    expect(r.ctx.reps[n - 1]!.leadP95).toBe(last.leadP95);
    expect(r.ctx.reps[n - 1]!.departures).toBe(last.departures);
    // added replications carry the same telemetry and distribution as the first ones (otherwise node series/observables → null,
    // and the export silently loses the added replications)
    const keys0 = Object.keys(r.ctx.reps[0]!).sort().join(',');
    for (const [k, rep] of r.ctx.reps.entries()) {
      expect(Object.keys(rep).sort().join(','), `повтор ${k}`).toBe(keys0);
      expect(rep.series, `повтор ${k}`).toBeDefined();
      expect(rep.leadDist, `повтор ${k}`).toBeDefined();
    }
    // the same inputs — the same number bit for bit
    const h1 = JSON.stringify(systemHeadline(r, s.net, r.agreement.bySeries ?? null).lines);
    useSandboxStore.getState().reset(); useSandboxStore.getState().applyPreset('biz-clinic');
    await useSandboxStore.getState().run();
    const r2 = useSandboxStore.getState().result!;
    expect(JSON.stringify(systemHeadline(r2, useSandboxStore.getState().net, r2.agreement.bySeries ?? null).lines)).toBe(h1);
  }, 120_000);

  it('ревью 87ba3fb №4: точность p50/p95 — вокруг НАПЕЧАТАННОГО (объединённая выборка), полуширина ≥ расхождения оценок', async () => {
    useSandboxStore.getState().applyPreset('biz-workshop');
    await useSandboxStore.getState().run();
    const r = useSandboxStore.getState().result!;
    const p95 = r.precision!.byKey['leadP95']!;
    expect(p95.mean).toBe(r.leadDist.p95);
    expect(r.precision!.byKey['leadP50']!.mean).toBe(r.leadDist.p50);
    expect(p95.hw).toBeGreaterThanOrEqual(Math.abs(r.leadDist.p95 - r.leadP95));
  }, 120_000);

  it('ревью 87ba3fb №1/№2: то же число в поле — добор не выключается; R до 200 (повтор по шапке); флажок возвращает', async () => {
    const st = () => useSandboxStore.getState();
    st().setReplications(st().replications);
    expect(st().autoPrecision).toBe(true);
    st().setReplications(150);
    expect([st().replications, st().autoPrecision]).toEqual([150, false]);
    st().setReplications(500);
    expect(st().replications).toBe(200);
    st().setAutoPrecision(true);
    expect(st().autoPrecision).toBe(true);
    st().setAutoPrecision(false);
    expect(st().autoPrecision).toBe(false);
  });

  it('явное R (поле эксперта, --R) выключает добор; «↺ Сброс» включает', async () => {
    useSandboxStore.getState().applyPreset('biz-clinic');
    useSandboxStore.getState().setReplications(4);
    expect(useSandboxStore.getState().autoPrecision).toBe(false);
    await useSandboxStore.getState().run();
    const r = useSandboxStore.getState().result!;
    expect(r.ctx.reps.length).toBe(4);
    expect(r.precision).toBeUndefined();
    useSandboxStore.getState().reset();
    expect(useSandboxStore.getState().autoPrecision).toBe(true);
  }, 120_000);

  it('законы — по первым 5 повторам, на которых откалиброваны; это сказано в основании', async () => {
    useSandboxStore.getState().applyPreset('biz-clinic');
    await useSandboxStore.getState().run();
    const s = useSandboxStore.getState();
    const bal = balanceReport(s.net, s.result!.ctx.reps);
    expect(bal.flow.basis).toContain(`законы — по первым ${LAW_REPS} из ${s.result!.ctx.reps.length} повторов`);
    expect(balanceReport(s.net, s.result!.ctx.reps.slice(0, LAW_REPS)).flow.basis).not.toContain('по первым');
    expect(bal.all.filter((c) => c.status === 'fail')).toEqual([]);
  }, 120_000);
});

// one printed value on any seed (template × 5 seeds) and the bank exception (SLOW_LOCKED):
// each template has its own file `template-lock.<id>.test.ts` (the body is `template-lock.helper.ts`, one store run per
// seed — shared with the lock "as is = the Summary's p95"); the registries are guarded by `template-lock.guard.test.ts`.
