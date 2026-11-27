/**
 * Locks of a verified template × 5 seeds — ONE file per template
 * (`template-lock.<id>.test.ts`, its own worker in the full run); the body is here. Not a test (vitest does not collect it).
 *
 * Background (measured with `--maxWorkers=5`): two locks ran THE SAME store run (reset → template → seed →
 * ▶) in different files — "one notation at any seed" in precision.test.ts and "as-is = p95 of the Summary" in
 * compare-auto.test.ts; all templates except the bank sat in a single compare-auto.test.ts (17 min on one worker —
 * the tail of the run). Now:
 *   · one store run per seed — shared by both locks (same checks, same data order);
 *   · the "as-is" copy in the comparison (`structuredClone` of the same network → same `NetworkCfg` and same `RunCfg`) takes
 *     the baseline's replications from memory (`memoExecutor`): `simulate` is a pure function, repeating the same inputs gives the same numbers.
 *     That a copy run for real is indistinguishable from the baseline is guarded by a separate clinic test in compare-auto.test.ts
 *     (it uses `syncExecutor` without memory);
 *   · the lock's cost (events over 5 seeds) stays under `LOCK_EVENT_BUDGET`: the next heavy template will not
 *     silently lengthen the run — the test fails and says what to do (`template-lock.guard.test.ts` guards the registries).
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import type { NetworkCfg, RunCfg, RunResult } from '@ops/core';
import { autoCompare } from './compare-auto.js';
import { syncExecutor, type RepExecutor } from './rep-pool.js';
import type { ScenarioSpec } from './scenarios.js';
import { DEFAULT_ECONOMICS } from './economics.js';
import { BUSINESS_TEMPLATES, type BusinessTemplate } from './business-templates.js';
import { useSandboxStore } from '../sandbox-store.js';
import { ScenarioCompareView, summaryHwFor } from '../components/ScenarioCompare.js';
import { systemHeadline } from './system-headline.js';
import { roundingUnit, displayHw } from './precision.js';
import { estimateEventCount } from './sandbox.js';

export const LOCK_SEEDS = [1, 2, 3, 4, 5] as const;
/** name of a template's lock file: one per verified template (`template-lock.guard.test.ts`) */
export const lockFileName = (id: string): string => `template-lock.${id}.test.ts`;
/**
 * Excluded from the "one notation × 5 seeds" lock at the PRODUCT cap (200): the bank does not reach ±1% within 200
 * (±1.3% on seed 1); its precision lock is slow, at a cap of 800 / 80M (`precision-lock-bank.slow.test.ts`,
 * `pnpm test:slow`). Every exclusion must have a slow lock (guard).
 */
export const SLOW_LOCKED: readonly string[] = ['biz-bank'];
/**
 * Budget of a lock file — DES events over the store runs on 5 seeds (replications after top-up × events per replication,
 * `estimateEventCount`). Deterministic (not time — that fluctuates under load). Measured (millions of events;
 * file time under foreign load, 5 workers): warehouse 9.2 (72 s) · clinic 26.4 (56 s) · workshop 30.0 (129 s) ·
 * cafe 47.3 (406 s) · bank 69.7 (505 s — the longest file of the full run). Budget 80M ≈ bank + 15%: a file
 * noticeably heavier than the bank would lengthen the wall time of the run. Heavier — the test fails: split the lock or move it to the slow
 * suite and add it to `LOCK_BUDGET_EXCEPTIONS` (every exception has a slow lock, the guard checks).
 * ⚠ Events approximate time, they are not time: a cafe event in the measurement is ~2× more expensive than a bank event.
 */
export const LOCK_EVENT_BUDGET = 80_000_000;
export const LOCK_BUDGET_EXCEPTIONS: readonly string[] = [];

/**
 * Replications for the same (network, replication) come from memory: `simulate` is pure, the numbers are the same; the cloned copy is not run twice.
 *
 * Memory note: this used to keep a COPY of every replication (`structuredClone`) plus another copy on return: for the cafe
 * a replication is ≈ 1.3 MB (`leadTimes` — the time of every job), × up to 200 replications × 3 sets (baseline, memory, copy) + the
 * store-run replications — a heap peak of 946 MB. Now the copy gets THE SAME object as the baseline (the comparison does not modify replications —
 * it only reads them), and a memory entry is handed out once (the copy has exactly one (network, replication) key): 1 set instead of 3.
 */
export function memoExecutor(): RepExecutor & { hits: number } {
  const memo = new Map<string, RunResult>();
  const ex = {
    parallel: 1,
    hits: 0,
    async run(cfg: NetworkCfg, run: RunCfg): Promise<RunResult> {
      const key = JSON.stringify([cfg, run]);
      const have = memo.get(key);
      if (have !== undefined) { ex.hits++; memo.delete(key); return have; }
      const r = await syncExecutor.run(cfg, run);
      memo.set(key, r);
      return r;
    },
  };
  return ex;
}

const nums = (t: string): Array<{ v: number; d: number }> => (t.match(/\d+(?:,\d+)?/g) ?? [])
  .map((x) => ({ v: Number(x.replace(',', '.')), d: x.includes(',') ? x.split(',')[1]!.length : 0 }));

interface SeedLock {
  seed: number;
  loadedIds: string[];
  met: boolean;
  message: string;
  row: Array<{ v: number; d: number }>;
  units: number[];
  events: number;
  /** "as-is" in the comparison: value and half-width; Summary — p95 and its text; table cell */
  cmpValue: number | undefined;
  leadP95: number;
  hw: number | undefined;
  summaryP95: string;
  cell: string;
  memoHits: number;
}

/** one store run per seed (as a user would: "↺ Reset" → template button → seed → ▶) and everything the locks take from it */
async function runSeeds(t: BusinessTemplate, withPrecision: boolean): Promise<SeedLock[]> {
  (globalThis as { confirm?: () => boolean }).confirm = () => true;
  const out: SeedLock[] = [];
  for (const seed of LOCK_SEEDS) {
    useSandboxStore.getState().reset(); useSandboxStore.getState().applyPreset(t.id); useSandboxStore.setState({ seed });
    const loadedIds = useSandboxStore.getState().net.stations.map((x) => x.id);
    await useSandboxStore.getState().run();
    const s = useSandboxStore.getState(); const r = s.result!;
    // "one notation" lock: Summary rows and the rounding step of each number
    let row: Array<{ v: number; d: number }> = []; let units: number[] = [];
    if (withPrecision) {
      const lines = systemHeadline(r, s.net, r.agreement.bySeries ?? null).lines.filter((l) => ['lead', 'output', 'longest-wait'].includes(l.key));
      row = nums(lines.map((l) => `${l.value} ${l.note ?? ''}`).join(' ').replace(/95 из 100/g, ''));
      const wqKey = Object.keys(r.precision!.byKey).find((k) => k.startsWith('wq:'))!;
      units = [wqKey, 'leadP50', 'leadP95', 'throughput'].map((k) => roundingUnit(2 * displayHw(r.precision!.byKey[k], r.precision!.met, k)!));
    }
    // "as-is = p95 of the Summary" lock — on the same run, while the store is on this seed
    const summaryP95 = systemHeadline(r, s.net, r.agreement.bySeries ?? null).lines.find((l) => l.key === 'lead')!.note!.match(/не дольше (\S+)/)![1]!;
    const specs: ScenarioSpec[] = [{ id: 'a', label: 'Как есть', net: s.net, baseline: true }, { id: 'b', label: 'Копия', net: structuredClone(s.net) }];
    const exec = memoExecutor();
    const cmp = await autoCompare(specs, { seed, warmup: s.warmup, horizon: s.horizon, metric: 'leadP95', economics: DEFAULT_ECONOMICS, startR: r.replications }, exec);
    const hw = summaryHwFor(r, { seed, warmup: s.warmup, horizon: s.horizon }, 'leadP95', cmp.precision);
    const html = hw === undefined ? '' : renderToStaticMarkup(createElement(ScenarioCompareView, {
      own: { warmup: s.warmup, horizon: s.horizon }, current: { warmup: s.warmup, horizon: s.horizon }, currentSeed: seed,
      slots: specs, metric: 'leadP95', busy: false, err: null, report: cmp.report, multi: null, precision: cmp.precision, summaryHw: hw,
      onAdd: () => undefined, onClear: () => undefined, onMetric: () => undefined, onRun: () => undefined, onRunAll: () => undefined,
    }));
    out.push({
      seed, loadedIds, met: r.precision?.met === true, message: s.message, row, units,
      events: estimateEventCount(s.net, s.horizon, r.replications),
      cmpValue: cmp.precision.display.value['a'], leadP95: r.leadDist.p95, hw, summaryP95,
      cell: html.match(/<td>Как есть<\/td><td class="n">([^<]+)<\/td>/)?.[1] ?? '(нет ячейки)',
      memoHits: exec.hits,
    });
  }
  return out;
}

/** Lock suite of template `id` — called from its file `template-lock.<id>.test.ts`. */
export function templateLockSuite(id: string): void {
  const t = BUSINESS_TEMPLATES.find((x) => x.id === id);
  const withPrecision = !SLOW_LOCKED.includes(id);
  describe(`🔴 замки заготовки «${id}» × 5 сидов (один прогон стора на сид — общий для замков)`, () => {
    it(`${id}: проверенная заготовка`, () => { expect(t, `${id} не в проверенных`).toBeDefined(); });
    if (t === undefined) return;
    let runs: SeedLock[] = [];
    beforeAll(async () => { runs = await runSeeds(t, withPrecision); }, 1_800_000);

    if (withPrecision) {
      // one notation at any seed (formerly in precision.test.ts, "three templates × 5 seeds")
      it(`${t.label}: формат одинаковый, числа расходятся не больше чем на шаг округления`, () => {
        expect(runs.length).toBe(LOCK_SEEDS.length);
        const rows = runs.map((x) => x.row); const units = runs.map((x) => x.units);
        for (const x of runs) expect(x.met, `${t.id} seed ${x.seed}: ${x.message}`).toBe(true);
        for (let k = 0; k < rows[0]!.length; k++) {
          const col = rows.map((r) => r[k]!);
          // the format (number of digits) is the same on all seeds
          expect(new Set(col.map((c) => c.d)).size, `${t.id}: знаки числа №${k}: ${col.map((c) => c.v).join(' / ')}`).toBe(1);
          // the spread is at most ONE rounding step of this number (not "5·10^−d")
          const span = Math.max(...col.map((c) => c.v)) - Math.min(...col.map((c) => c.v));
          const step = Math.max(...units.map((u) => u[k]!));
          expect(span, `${t.id}: число №${k} ${col.map((c) => c.v).join(' / ')} (шаг ${step})`).toBeLessThanOrEqual(step + 1e-9);
        }
      });
    }

    // "as-is" in the comparison table is THE SAME text as p95 in the Summary (formerly in compare-auto.test.ts
    // and compare-auto-bank.test.ts)
    it(`${t.label}: «как есть» в сравнении — тот же текст, что p95 в «Сводке» (× 5 сидов)`, () => {
      expect(runs.length).toBe(LOCK_SEEDS.length);
      for (const x of runs) {
        // the template is actually loaded (not a silent refusal and the default network)
        expect(x.loadedIds, t.id).toEqual(t.make().stations.map((s) => s.id));
        // the "as-is" value is the same estimate over the same replications as the Summary (bit for bit)
        expect(x.cmpValue).toBe(x.leadP95);
        expect(x.hw).toBeDefined();
        expect(x.cell, `${t.id} сид ${x.seed}: «Сводка» ${x.summaryP95}, сравнение ${x.cell}`).toBe(x.summaryP95);
      }
    });

    // the lock's cost is under budget (otherwise the next heavy template silently lengthens the full run)
    it(`${id}: стоимость замка (событий DES на ${LOCK_SEEDS.length} сидах) — в бюджете общего прогона`, () => {
      expect(runs.length).toBe(LOCK_SEEDS.length);
      const cost = runs.reduce((a, x) => a + x.events, 0);
      console.log(`[Б-334] ${id}: событий ${Math.round(cost)}; повторов ${runs.map((x) => Math.round(x.events / estimateEventCount(t.make(), useSandboxStore.getState().horizon, 1))).join('/')}; копия из памяти ${runs.map((x) => x.memoHits).join('/')}`);
      if (LOCK_BUDGET_EXCEPTIONS.includes(id)) return;
      expect(cost, `${id}: замок дороже бюджета ${LOCK_EVENT_BUDGET} событий — разбей его на файлы или вынеси в медленный набор `
        + `(*.slow.test.ts, pnpm test:slow) и внеси в LOCK_BUDGET_EXCEPTIONS`).toBeLessThanOrEqual(LOCK_EVENT_BUDGET);
    });
  });
}
