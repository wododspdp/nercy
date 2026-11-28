/**
 * Variant comparison runs in the "Summary" window, replications go through the executor and are added until a decision is reached.
 * Before: an own window of 22000 and 5 replications — the workshop's "as is" was 31.2 h in the comparison against 30 h in the "Summary".
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { simulate } from '@ops/core';
import { autoCompare, compareNeed, compareCap, compareTarget } from './compare-auto.js';
import { syncExecutor } from './rep-pool.js';
import { scenarioReport, type ScenarioReport, type ScenarioSpec } from './scenarios.js';
import { DEFAULT_ECONOMICS } from './economics.js';
import { BUSINESS_TEMPLATES } from './business-templates.js';
import { useSandboxStore } from '../sandbox-store.js';
import { toNetworkCfg, estimateEventCount, SANDBOX_SINK, type SandboxNet } from './sandbox.js';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import { ScenarioCompareView, summaryHwFor } from '../components/ScenarioCompare.js';
import { displayValue } from './compare-auto.js';

const tandem = (tau2: number): SandboxNet => ({
  source: { lambda: 0.8, cv: 1 },
  stations: [
    { id: 'A', serviceMean: 0.5, serviceCv: 1, servers: 1, out: [{ to: 'B', prob: 1 }] },
    { id: 'B', serviceMean: tau2, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] },
  ],
});
// a window with margin: on a window of 1000 at ρ=0.72 the base holds only ±2.7% even after 200 replications (honestly "did not reach")
const RUN = { seed: 7, warmup: 500, horizon: 8000, metric: 'leadMean' as const, economics: DEFAULT_ECONOMICS };

describe('сравнение с добором: проводка', () => {
  it('готовые повторы ≡ свой прогон отчёта (та же статистика бит-в-бит)', () => {
    const specs: ScenarioSpec[] = [{ id: 'a', label: 'a', net: tandem(0.9), baseline: true }, { id: 'b', label: 'b', net: tandem(0.8) }];
    const cfg = { ...RUN, R: 6 };
    const own = scenarioReport(specs, cfg);
    const pre = new Map(specs.map((s) => [s.id, Array.from({ length: 6 }, (_, r) => simulate(toNetworkCfg(s.net), { seed: RUN.seed, replication: r, warmup: RUN.warmup, horizon: RUN.horizon }))]));
    const given = scenarioReport(specs, cfg, pre);
    expect(JSON.stringify(given.rows)).toBe(JSON.stringify(own.rows));
    // a foreign number of replications is a loud refusal, not a silent substitution
    expect(() => scenarioReport(specs, { ...cfg, R: 7 }, pre)).toThrow(/дано 6 повторов, нужно 7/);
    // the report takes EXACTLY the given replications (and does not compute its own): replications of another seed give other numbers
    const other = new Map(specs.map((s) => [s.id, Array.from({ length: 6 }, (_, r) => simulate(toNetworkCfg(s.net), { seed: RUN.seed + 1, replication: r, warmup: RUN.warmup, horizon: RUN.horizon }))]));
    expect(scenarioReport(specs, cfg, other).rows[0]!.mean).not.toBe(own.rows[0]!.mean);
  });

  it('без добора — ровно startR; с добором — не меньше 10 и всё решено', async () => {
    const specs: ScenarioSpec[] = [{ id: 'a', label: 'a', net: tandem(0.9), baseline: true }, { id: 'b', label: 'b', net: tandem(0.6) }];
    const fixed = await autoCompare(specs, { ...RUN, startR: 4, auto: false }, syncExecutor);
    // a short window — an honest refusal with a reason, not "exactly"
    const short = await autoCompare(specs, { ...RUN, warmup: 200, horizon: 1200, startR: 4 }, syncExecutor);
    expect(short.precision.met).toBe(false);
    expect(short.precision.note).toMatch(/^не решено: база «a» ±.*потолок 200 повторов$/);
    expect([fixed.report.run.R, fixed.precision.reps]).toEqual([4, 4]);
    const auto = await autoCompare(specs, { ...RUN, startR: 4 }, syncExecutor);
    expect(auto.report.run.R).toBeGreaterThanOrEqual(10);
    // added replications have NEW indices (replication i = simulate(seed, replication i)), not copies of the first ones
    const baseRuns = auto.report.run.scenarios.find((x) => x.id === 'a')!.perRep;
    const last = baseRuns.length - 1;
    expect(baseRuns[last]).toBe(simulate(toNetworkCfg(specs[0]!.net), { seed: RUN.seed, replication: last, warmup: RUN.warmup, horizon: RUN.horizon }).leadMean);
    expect(new Set(baseRuns).size).toBe(baseRuns.length);
    // the base is precise already at 4 replications (an almost empty system), the variant is a copy: still no fewer than 10
    const flat: SandboxNet = { source: { lambda: 0.8, cv: 0 }, stations: [{ id: 'A', serviceMean: 0.5, serviceCv: 0, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] }] };
    const calm: ScenarioSpec[] = [{ id: 'a', label: 'a', net: flat, baseline: true }, { id: 'b', label: 'b', net: structuredClone(flat) }];
    expect((await autoCompare(calm, { ...RUN, startR: 4 }, syncExecutor)).report.run.R).toBe(10);
    expect(auto.precision.met).toBe(true);
    expect(auto.report.rows.find((r) => r.id === 'b')!.verdict).toBe('better');
    const multi = await autoCompare(specs, { ...RUN, startR: 4 }, syncExecutor, undefined, true);
    expect(multi.multi).not.toBeNull();
  }, 120_000);
});

describe('сравнение с добором: когда добирать', () => {
  // a minimal report: base 10 (spread 0.1 over 20 replications) and a variant with a given interval of the difference
  const fake = (verdict: string, lo: number, hi: number, needed: number | null): ScenarioReport => ({
    run: { baselineId: 'a', scenarios: [{ id: 'a', label: 'база', mean: 10, perRep: Array.from({ length: 20 }, (_, i) => 10 + (i % 2 ? 0.1 : -0.1)) }] },
    rows: [
      { id: 'a', label: 'база', mean: 10, diff: 0, ciLo: 0, ciHi: 0, verdict: 'indistinguishable', lossShare: 0, replicationsNeeded: null },
      { id: 'b', label: 'вар', mean: 10, diff: (lo + hi) / 2, ciLo: lo, ciHi: hi, verdict, lossShare: 0, replicationsNeeded: needed },
    ],
  }) as unknown as ScenarioReport;

  it('«лучше/хуже» — решено; «неразличимы», но интервал ≤ 1% базы — практически равны, решено', () => {
    expect(compareNeed(fake('better', -2, -1, null), 'leadMean', 20)).toEqual({ want: 20, unresolved: [] });
    expect(compareNeed(fake('indistinguishable', -0.08, 0.08, 500), 'leadMean', 20)).toEqual({ want: 20, unresolved: [] });
  });

  it('интервал шире цели — добор: до сжатия интервала или до значимости (что раньше), не меньше +5', () => {
    const n = compareNeed(fake('indistinguishable', -0.3, 0.3, 30), 'leadMean', 20);
    expect(n.unresolved).toEqual(['«вар» против базы']);
    expect(n.want).toBe(30); // significance before tightening (20·3²·1.2 = 216)
    expect(compareNeed(fake('indistinguishable', -0.12, 0.12, null), 'leadMean', 20).want).toBe(35); // min(40, ⌈20·1,44·1,2⌉=35)
    expect(compareNeed(fake('indistinguishable', -0.101, 0.101, 21), 'leadMean', 20).want).toBe(25); // at least +5
  });

  it('хвост (p95) — цель ±2%: тот же интервал уже решён', () => {
    expect(compareTarget('leadP95')).toBe(0.02);
    expect(compareTarget('leadMean')).toBe(0.01);
    expect(compareNeed(fake('indistinguishable', -0.15, 0.15, null), 'leadP95', 20).unresolved).toEqual([]);
  });

  it('база неточна — добор и по ней', () => {
    const r = fake('better', -2, -1, null);
    (r.run.scenarios[0] as { perRep: number[] }).perRep = [8, 12, 9, 11, 10];
    const n = compareNeed(r, 'leadMean', 5);
    expect(n.unresolved[0]).toMatch(/^база «база» ±/);
    expect(n.want).toBeGreaterThan(5);
  });

  it('потолок по событиям — сумма всех вариантов (тяжёлая сцена, где потолок < 200)', () => {
    const a = tandem(0.9); const b = tandem(0.8);
    const H = 80_000;
    const one = estimateEventCount(a, H, 1); const two = one + estimateEventCount(b, H, 1);
    expect(Math.floor(20_000_000 / two)).toBeLessThan(200);
    expect(compareCap([{ id: 'a', label: 'a', net: a }, { id: 'b', label: 'b', net: b }], H, 10)).toBe(Math.max(10, Math.floor(20_000_000 / two)));
    expect(Math.floor(20_000_000 / two)).toBeLessThan(Math.floor(20_000_000 / one));
  });

  it('потолок по событиям — сумма событий всех вариантов за повтор', () => {
    const a = tandem(0.9); const b = tandem(0.8);
    const per = estimateEventCount(a, 8000, 1) + estimateEventCount(b, 8000, 1);
    expect(compareCap([{ id: 'a', label: 'a', net: a }, { id: 'b', label: 'b', net: b }], 8000, 10)).toBe(Math.max(10, Math.min(200, Math.floor(20_000_000 / per))));
  });
});

describe('🔴 калькулятор: «как есть» в сравнении — то же число, что в «Сводке»', () => {
  beforeEach(() => {
    (globalThis as { confirm?: () => boolean }).confirm = () => true;
    useSandboxStore.getState().reset();
  });

  it('клиника: база сравнения по повторам = повторы «Сводки» бит-в-бит; копия — неотличима', async () => {
    useSandboxStore.getState().applyPreset('biz-clinic');
    await useSandboxStore.getState().run();
    const s = useSandboxStore.getState(); const r = s.result!;
    const net = BUSINESS_TEMPLATES.find((t) => t.id === 'biz-clinic')!.make();
    const out = await autoCompare(
      [{ id: 'a', label: 'как есть', net: s.net, baseline: true }, { id: 'b', label: 'копия', net: structuredClone(net) }],
      { seed: s.seed, warmup: s.warmup, horizon: s.horizon, metric: 'leadP95', economics: DEFAULT_ECONOMICS, startR: r.replications },
      syncExecutor,
    );
    const base = out.report.run.scenarios.find((x) => x.id === 'a')!;
    expect(out.report.run.R).toBeGreaterThanOrEqual(r.replications);
    expect(base.perRep.slice(0, r.replications)).toEqual(r.ctx.reps.map((x) => x.leadP95));
    expect(out.precision.met).toBe(true);
    expect(out.report.rows.find((x) => x.id === 'b')!.verdict).toBe('indistinguishable');
  }, 300_000);
});

// "as is" in the comparison table is THE SAME text as p95 in the "Summary" (template × 5 seeds):
// each template has its own file `template-lock.<id>.test.ts` (the body is `template-lock.helper.ts`; the store run is
// shared with the lock "one printed value on any seed"); the registry "a file for every verified one" is `template-lock.guard.test.ts`.

describe('ревью c788f80: вердикт по всем метрикам, база около нуля, чужая схема', () => {
  it('displayValue: p95 — объединённая выборка первых R повторов; остальное — среднее', () => {
    const mk = (xs: number[], thr: number) => ({ leadTimes: xs, throughput: thr }) as never;
    const reps = [mk([1, 2, 3], 1), mk([10, 20, 30], 3), mk([100], 100)];
    expect(displayValue(reps, 2, 'leadP95', () => NaN)).toBe(27.5); // [1,2,3,10,20,30]: index 0.95·5 = 4.75 → 20 + 0.75·10
    expect(displayValue(reps, 2, 'throughput', (r) => (r as unknown as { throughput: number }).throughput)).toBe(2);
  });

  it('«по всем метрикам»: «решено» — по каждой из пяти; база около нуля — сказано, без добора до потолка', async () => {
    const specs: ScenarioSpec[] = [{ id: 'a', label: 'a', net: tandem(0.9), baseline: true }, { id: 'b', label: 'b', net: tandem(0.6) }];
    const out = await autoCompare(specs, { ...RUN, startR: 4 }, syncExecutor, undefined, true);
    expect(out.multi).not.toBeNull();
    // replications are added by ALL five metrics: the selected "loss share" (no losses) is decided at 10 replications,
    // while "by all" must keep adding because of time and number in system
    const single = await autoCompare(specs, { ...RUN, metric: 'lossShare', startR: 10 }, syncExecutor);
    expect(single.precision.reps).toBe(10);
    const all = await autoCompare(specs, { ...RUN, metric: 'lossShare', startR: 10 }, syncExecutor, undefined, true);
    expect(all.precision.reps).toBeGreaterThan(10);
    // what is undecided is named WITH the metric's name (measured: "mean number in system" ±1.0% after 200 — honestly did not reach);
    // the loss share (base 0, differences 0) is not listed among the undecided
    if (!out.precision.met) expect(out.precision.note).toMatch(/^не решено: (среднее время прохода|p95 времени прохода|поток на выходе|среднее число в системе): /);
    expect(out.precision.note).not.toMatch(/потер/);
    const zero = compareNeed({
      run: { baselineId: 'a', scenarios: [{ id: 'a', label: 'б', mean: 0, perRep: [0, 0, 0] }] },
      rows: [{ id: 'a', label: 'б', mean: 0, diff: 0, ciLo: 0, ciHi: 0, verdict: 'indistinguishable', lossShare: 0, replicationsNeeded: null },
        { id: 'b', label: 'в', mean: 0.001, diff: 0.001, ciLo: -0.002, ciHi: 0.004, verdict: 'indistinguishable', lossShare: 0, replicationsNeeded: null }],
    } as unknown as ScenarioReport, 'lossShare', 20);
    expect(zero).toEqual({ want: 20, unresolved: ['«в»: база около нуля — точность в процентах не определена'] });
  }, 300_000);

  it('готовые повторы под «независимую» схему — громкий отказ', () => {
    const specs: ScenarioSpec[] = [{ id: 'a', label: 'a', net: tandem(0.9), baseline: true }];
    expect(() => scenarioReport(specs, { ...RUN, R: 1, scheme: 'independent' }, new Map([['a', [simulate(toNetworkCfg(specs[0]!.net), { seed: 7, replication: 0, warmup: 500, horizon: 8000 })]]])))
      .toThrow(/только для общей схемы/);
  });
});

describe('ревью c788f80 №1: знаки «как есть» — от «Сводки», только если она на тех же повторах', () => {
  const res = (R: number, met: boolean) => ({ replications: R, meta: { seed: 1, warmup: 10, horizon: 100 },
    precision: { met, byKey: { leadP95: { mean: 29, hw: 0.04, rel: 0.0014 }, throughput: { mean: 2, hw: 0.001, rel: 0.0005 } } } });
  const prec = (R: number) => ({ reps: R, met: true, note: '', display: { R, value: {} } });
  it('совпали окно, сид и повторы — её полуширина; иначе — нет', () => {
    expect(summaryHwFor(res(40, false), { seed: 1, warmup: 10, horizon: 100 }, 'leadP95', prec(40))).toBe(0.04);
    expect(summaryHwFor(res(40, true), { seed: 1, warmup: 10, horizon: 100 }, 'leadP95', prec(40))).toBeCloseTo(0.58, 12);
    expect(summaryHwFor(res(40, true), { seed: 1, warmup: 10, horizon: 100 }, 'leadP95', prec(41))).toBeUndefined();
    expect(summaryHwFor(res(40, true), { seed: 2, warmup: 10, horizon: 100 }, 'leadP95', prec(40))).toBeUndefined();
    expect(summaryHwFor(res(40, true), { seed: 1, warmup: 10, horizon: 100 }, 'leadMean', prec(40))).toBeUndefined();
  });

  it('таблица берёт знаки «Сводки», а не свою цель, когда они есть', async () => {
    const specs: ScenarioSpec[] = [{ id: 'a', label: 'Как есть', net: tandem(0.9), baseline: true }, { id: 'b', label: 'Копия', net: tandem(0.9) }];
    const out = await autoCompare(specs, { ...RUN, metric: 'leadP95', startR: 10 }, syncExecutor);
    const p = { ...out.precision, met: true, display: { R: 10, value: { a: 29.04, b: 29.04 } } };
    const cell = (summaryHw?: number) => renderToStaticMarkup(createElement(ScenarioCompareView, {
      own: { warmup: RUN.warmup, horizon: RUN.horizon }, current: { warmup: RUN.warmup, horizon: RUN.horizon }, currentSeed: RUN.seed,
      slots: specs, metric: 'leadP95', busy: false, err: null, report: out.report, multi: null, precision: p, ...(summaryHw !== undefined ? { summaryHw } : {}),
      onAdd: () => undefined, onClear: () => undefined, onMetric: () => undefined, onRun: () => undefined, onRunAll: () => undefined,
    })).match(/<td>Как есть<\/td><td class="n">([^<]+)<\/td>/)![1];
    expect(cell(0.04)).toBe('29,0'); // the "Summary" did not reach the target — its actual half-width is 0.04 → step 0.1
    expect(cell()).toBe('30'); // own target ±2% of 29.04 → 2·0.58 = 1.16 → step 10 (a power of 10, not less than 2·hw)
  }, 120_000);
});
