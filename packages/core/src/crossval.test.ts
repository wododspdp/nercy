/**
 * Cross-validation REGRESSION TEST: a divergence from the independent reference is
 * caught by an ordinary test run, with no Python in the loop.
 *
 * The full comparison lives in `tools/crossval` (SimPy 4.1.2, R=200, TOST). It is
 * heavy and needs a venv, so its result is pinned as anchors in
 * `crossval-anchors.json`, and this test checks that the engine has not drifted from them.
 *
 * What this test catches and what it does NOT catch — worth stating plainly:
 *  • CATCHES: an engine regression relative to the behaviour confirmed by an
 *    independent implementation at the time the anchors were taken.
 *  • DOES NOT CATCH: a shared modelling error (both implementations may be wrong
 *    in the same way if the problem statement itself is wrong) — cross-validation
 *    does not remove model risk.
 *
 * There are fewer replications here than when the anchors were taken (R=200), so
 * the tolerance is `max(10%, 2·SD)`, where SD is the spread BETWEEN replications
 * stored in the anchor. Tightening the tolerance to fit fewer runs would be
 * exactly the defect tests in this project have been rejected for.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { simulate, type NetworkCfg } from './sim.js';

interface AnchorMetric {
  mean: number;
  sd: number;
  ci95HalfWidth: number;
  tol: number;
  closedForm?: number;
}

interface AnchorScenario {
  id: string;
  group: string;
  title: string;
  warmup: number;
  horizon: number;
  net: NetworkCfg;
  metrics: Record<string, AnchorMetric>;
}

interface AnchorFile {
  referenceEngine: string;
  referenceSeed: number;
  R: number;
  scenarios: AnchorScenario[];
}

const HERE = dirname(fileURLToPath(import.meta.url));
const ANCHORS_PATH = resolve(HERE, '../../../tools/crossval/crossval-anchors.json');

const anchors = JSON.parse(readFileSync(ANCHORS_PATH, 'utf-8')) as AnchorFile;

/** Replications in this test: fewer than when the anchors were taken — the tolerance accounts for it. */
const R = 30;
const SEED_BASE = 987_654_321;

/**
 * Fetches a metric by anchor key: `A.Wq` is per station, `throughput` is system-wide.
 * Returns `undefined` if the key is missing — the caller must treat that as a
 * failure, not as a reason to skip the check silently.
 */
function pick(res: ReturnType<typeof simulate>, key: string): number | undefined {
  // derived metrics are computed exactly as in the harness
  // (`tools/crossval/run_ts.ts`), otherwise the test would compare something other than the anchor
  if (key === 'lossFraction') return res.arrivals > 0 ? res.dropped / res.arrivals : 0;

  const dot = key.indexOf('.');
  if (dot < 0) {
    const v = (res as unknown as Record<string, unknown>)[key];
    return typeof v === 'number' ? v : undefined;
  }
  const node = key.slice(0, dot);
  const metric = key.slice(dot + 1);
  const st = res.stations.find((s) => s.id === node);
  if (st !== undefined) {
    const v = (st as unknown as Record<string, unknown>)[metric];
    return typeof v === 'number' ? v : undefined;
  }
  // join barrier metrics (`J.assemblyMean`, `J.branchSojournMean[0]`, …)
  const j = res.joins?.find((x) => x.id === node);
  if (j !== undefined) {
    const m = /^branchSojournMean\[(\d+)\]$/.exec(metric);
    if (m) return j.branchSojournMean[Number(m[1])];
    const v = (j as unknown as Record<string, unknown>)[metric];
    return typeof v === 'number' ? v : undefined;
  }
  return undefined;
}

function meanOf(xs: number[]): number {
  let s = 0;
  for (const x of xs) s += x;
  return s / xs.length;
}

describe('Ф35 замок: движок не уехал от независимого эталона (SimPy)', () => {
  it('файл якорей на месте и не пуст', () => {
    expect(anchors.scenarios.length).toBeGreaterThan(0);
    expect(anchors.referenceEngine).toContain('simpy');
    expect(anchors.R).toBeGreaterThanOrEqual(100);
  });

  for (const sc of anchors.scenarios) {
    describe(`${sc.id} — ${sc.title}`, () => {
      const runs = Array.from({ length: R }, (_, i) =>
        simulate(sc.net, { seed: SEED_BASE + i * 7919, warmup: sc.warmup, horizon: sc.horizon }));

      for (const [key, a] of Object.entries(sc.metrics)) {
        it(`${key}: якорь ${a.mean.toFixed(4)} ± ${a.tol.toFixed(4)}`, () => {
          const vals = runs.map((r) => pick(r, key)).filter((v): v is number => v !== undefined);
          // a metric missing from the result is not a "pass" but a failure:
          // a silent skip would turn the test into decoration
          expect(vals.length, `метрика ${key} не найдена в результате прогона`).toBe(R);
          const got = meanOf(vals);
          const diff = Math.abs(got - a.mean);
          expect(
            diff,
            `${key}: движок ${got.toFixed(4)}, якорь ${a.mean.toFixed(4)}, `
            + `расхождение ${diff.toFixed(4)} > допуска ${a.tol.toFixed(4)}`,
          ).toBeLessThanOrEqual(a.tol);
        });
      }
    });
  }
});
