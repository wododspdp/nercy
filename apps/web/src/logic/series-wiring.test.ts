/**
 * WIRING: breakdowns must reach the screen through a REAL run
 * of the builder, not only through a direct `simulate` call in a test.
 *
 * Why a separate file: "the function computes a breakdown" and "the person sees a breakdown" are
 * different statements. Between them stands `sandbox-store.run()`, which itself decides
 * the bucket and the telemetry flags; exactly there the feature could stay switched off.
 * THE SAME "▶ Run" button as in the interface is pressed here.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { useSandboxStore } from '../sandbox-store.js';
import { analyzeSeries } from './series-analysis.js';

const S = () => useSandboxStore.getState();

/** Server counts per node — the same way the panel does it. */
function serversOf(): Record<string, number> {
  const out: Record<string, number> = {};
  for (const st of S().net.stations) out[st.id] = st.servers;
  return out;
}

describe('Ф51-Б5: прогон конструктора доносит разрезы до панели', () => {
  beforeEach(() => {
    S().reset();
    // adding replications for precision is not the subject of this file (precision/rep-pool/compare-auto/ops-run guard it): with it the file takes
    // 20 s instead of 0.8 s, and under the load of the full run exceeds the 15 s limit
    useSandboxStore.setState({ autoPrecision: false });
  });

  it('обычная сеть: ряд есть, разрезов НЕТ и прогон не падает', async () => {
    await S().run();
    const rep = S().result!.ctx.reps[0]!;
    expect((rep.series?.length ?? 0)).toBeGreaterThan(0);
    expect(rep.series![0]!.qLenByClass).toBeUndefined();
    expect(rep.series![0]!.busyByResource).toBeUndefined();
    const rows = analyzeSeries(rep, serversOf());
    expect(rows.length).toBeGreaterThan(0);
    expect(rows[0]!.byClass).toBeUndefined();
    // but the transient part works without breakdowns too
    expect(Number.isFinite(rows[0]!.overload.share)).toBe(true);
    expect(rows[0]!.queueAcf.n).toBeGreaterThan(10);
  });

  it('добавили классы кнопкой — в ряду появился разрез по классам', async () => {
    S().addClass();
    await S().run();
    const rep = S().result!.ctx.reps[0]!;
    expect(rep.series![0]!.qLenByClass).toHaveLength(2);
    const rows = analyzeSeries(rep, serversOf());
    const cls = rows[0]!.byClass!;
    expect(cls.map((c) => c.id)).toEqual(['важный', 'обычный']);
    // the flow shares matched the declared 0.3/0.7 (an external model parameter)
    expect(cls[0]!.arrivalShare).toBeCloseTo(0.3, 1);
    // and the breakdown adds up to the node's overall queue
    expect(cls.reduce((a, c) => a + c.meanQueue, 0)).toBeCloseTo(rows[0]!.meanQueue, 9);
  });

  it('добавили человека кнопкой — в ряду появился разрез по исполнителям', async () => {
    S().addResource();
    await S().run();
    const rep = S().result!.ctx.reps[0]!;
    expect(rep.series![0]!.busyByResource).toHaveLength(1);
    const rows = analyzeSeries(rep, serversOf());
    const pooled = rows.find((r) => r.byResource !== undefined)!;
    expect(pooled.byResource![0]!.id).toBe('R1');
    // ∫ over the series = the person's utilization from the aggregates — a reconciliation by ANOTHER route
    expect(pooled.byResource![0]!.meanBusy).toBeCloseTo(rep.resources![0]!.utilization, 9);
  });

  it('классы И люди вместе — оба разреза в одной точке ряда', async () => {
    S().addClass();
    S().addResource();
    await S().run();
    const p = S().result!.ctx.reps[0]!.series![0]!;
    expect(p.qLenByClass).toHaveLength(2);
    expect(p.busyByResource).toHaveLength(1);
    expect(p.arrivalsByClass).toHaveLength(2);
  });
});
