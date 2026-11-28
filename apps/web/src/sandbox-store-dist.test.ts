/**
 * A RACE ON THE SLO THRESHOLD DURING A CHUNKED RUN.
 *
 * `run()` goes replication by replication through a macrotask (`await setTimeout(0)`), so
 * a person has time to change the threshold right during the run. The threshold was captured ONCE
 * before the loop, while `setSloThreshold` edited the OLD `result` — and the store got
 * a result with the OLD threshold under the new `sloThreshold`.
 *
 * The screen degraded honestly (`sloVerdict` did not find the threshold and printed "the threshold
 * changed…"), but the EXPORT silently carried the old threshold into `meta.distribution` and
 * into `slo.csv`: "the header lies" — exactly what `metaCsv` was written against.
 *
 * ⚠ The trigger here is REAL: the same `run()` as on the ▶ button is executed, and
 * the threshold is changed by the same `setSloThreshold` as the input field uses. A check "what if
 * it were changed" on copied logic would prove nothing.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { useSandboxStore } from './sandbox-store.js';
import { sloCsv } from './logic/export-run.js';

const начальное = useSandboxStore.getState();

describe('Ф51-Б1 ревью: смена порога во время прогона не оставляет старый порог в выгрузке', () => {
  beforeEach(() => {
    useSandboxStore.setState({ ...начальное, result: null, sloThreshold: null }, true);
  });

  it('сцена не вырождена: обычный прогон кладёт в стор ИМЕННО заданный порог', async () => {
    useSandboxStore.getState().setSloThreshold(12);
    await useSandboxStore.getState().run();
    const r = useSandboxStore.getState().result!;
    expect(r.meta.distribution!.slo).toEqual([12]);
    expect(r.leadDist.slo[0]!.threshold).toBe(12);
    expect(r.reps[0]!.leadDist!.slo[0]!.threshold).toBe(12);
    // threshold 12 and threshold 20 must give DIFFERENT numbers, otherwise the lock below is empty
    expect(r.leadDist.slo[0]!.over).toBeGreaterThan(0);
  });

  it('🔴 порог, изменённый ПОСРЕДИ прогона, доезжает и до экрана, и до шапки, и до slo.csv', async () => {
    useSandboxStore.getState().setSloThreshold(12);
    const прогон = useSandboxStore.getState().run();
    // let a macrotask pass: some replications are already computed with the OLD threshold
    await new Promise((resolve) => setTimeout(resolve, 0));
    useSandboxStore.getState().setSloThreshold(20);
    await прогон;

    const s = useSandboxStore.getState();
    const r = s.result!;
    expect(s.sloThreshold).toBe(20);
    // 1. THE EXPORT HEADER — before the fix 12 stayed here
    expect(r.meta.distribution!.slo, 'шапка обязана нести НОВЫЙ порог').toEqual([20]);
    // 2. THE SCREEN (the pooled sample)
    expect(r.leadDist.slo[0]!.threshold).toBe(20);
    // 3. EVERY REPLICATION — slo.csv is built from them
    for (const rep of r.reps) expect(rep.leadDist!.slo[0]!.threshold).toBe(20);
    // 4. and the file itself: not a single row with the old threshold
    const csv = sloCsv(r.reps)!;
    const пороги = new Set(csv.trimEnd().split('\n').slice(1).map((l) => l.split(',')[1]));
    expect(пороги).toEqual(new Set(['20']));
    // 5. the same threshold is visible in ctx too, which the panels and the exports read
    expect(r.ctx.meta.distribution!.slo).toEqual([20]);
  });

  it('доля пересчитана ПО-НАСТОЯЩЕМУ, а не переименована', async () => {
    // an independent oracle: count violators by hand from the raw data of the same replications
    useSandboxStore.getState().setSloThreshold(12);
    const прогон = useSandboxStore.getState().run();
    await new Promise((resolve) => setTimeout(resolve, 0));
    useSandboxStore.getState().setSloThreshold(20);
    await прогон;

    const r = useSandboxStore.getState().result!;
    let over = 0;
    let всего = 0;
    for (const rep of r.reps) {
      for (const lt of rep.leadTimes) {
        if (lt > 20) over++;
        всего++;
      }
    }
    expect(r.leadDist.slo[0]!.over).toBe(over);
    expect(r.leadDist.n).toBe(всего);
    // ⚠ and this is a DIFFERENT number than at threshold 12 — otherwise the recomputation might not have happened
    let over12 = 0;
    for (const rep of r.reps) for (const lt of rep.leadTimes) if (lt > 12) over12++;
    expect(over12).toBeGreaterThan(over);
  });

  it('порог, не менявшийся во время прогона, проходит прежним путём (без лишнего пересчёта)', async () => {
    useSandboxStore.getState().setSloThreshold(12);
    const прогон = useSandboxStore.getState().run();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await прогон;
    const r = useSandboxStore.getState().result!;
    expect(r.meta.distribution!.slo).toEqual([12]);
    // the setting object is the very one that went to the engine: the "threshold did not change" branch
    expect(r.meta.distribution).toBe(r.ctx.meta.distribution);
  });
});
