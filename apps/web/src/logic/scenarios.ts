/**
  * Side-by-side scenario comparison.
 *
  * ── Why this module exists ──────────────────────────────────────────────────
 *
  * The Builder used to show ONE network. To compare two decisions the network
  * had to be rebuilt, and the previous variant was lost. A tool that cannot
  * compare two decisions is not a tool.
 *
  * But merely "putting them side by side" solves nothing and breaks something:
  * two tables next to each other suggest a conclusion where there is none.
  * The difference of two runs = real effect + simulation noise, and "B has a
  * better mean" is not a conclusion but an instrument reading with no scale.
  * So the core here is not storing the set but an HONEST comparison, built from four parts:
 *
  *  1. **CRN** (common random numbers) — scenarios run on THE SAME random
  *     streams, so the difference between them does not drown in shared noise.
  *  2. **Paired differences** — the difference is taken PER REPLICATION and only
  *     then averaged. Comparing two independent means on shared seeds is wrong:
  *     it throws away exactly the correlation CRN was introduced for.
  *  3. **Threshold on the SE of paired differences** — a difference is declared
  *     significant only if it exceeds the critical multiplier times the SE of
  *     the paired differences (`decision.ts:pairedGain`).
  *  4. **Multiplicity correction** — with 4 scenarios there are 6 comparisons, and "the best
  *     of six" is biased upwards. The threshold is raised; the cost of the correction is reported as a number.
 *
  * ── MEASUREMENT VS. THE ORIGINAL ASSUMPTION: the CRN gain is NOT universal ──
 *
  * The original assumption was: the engine already has separate sub-seeds, so
  * nothing blocks CRN and it will work. The first half is true, the second only
  * for some comparisons. A measurement (R=20, 12 root seeds, `leadMean`, ratio
  * of the independent-scheme SE to the paired SE) gives:
 *
  * | what differs between scenarios | SE_indep / SE_paired (median) | correlation |
 * |---|---|---|
  * | serviceMean 1.00 → 0.97, same topology | **6.3×** | 0.993 |
  * | serviceMean 1.00 → 0.95, same topology | **3.9×** | 0.983 |
  * | serviceCv 1.0 → 1.3, same topology | **2.9×** | 0.953 |
  * | m₂ of the second tandem station 0.60 → 0.55 | **32.8×** | 0.999 |
  * | **c = 1 → 2, single station** | **1.00×** — NO gain | **0.374** |
  * | c = 1 → 2 on a NON-bottleneck of a tandem | 3.35× | 0.802 |
  * | pooling vs. splitting (node ids differ) | 1.39× | 0.426 |
 *
  * The cause is confirmed by the measurement: service time is sampled at the
  * MOMENT service starts (`sim.ts`), so when the number of servers changes, the
  * i-th draw of the shared stream goes to a different job — synchronisation
  * falls apart and correlation drops from 0.98 to 0.37. There is also a second,
  * arithmetic mechanism: variance becomes asymmetric (the c=1 variant is several times noisier than
  * c=2), and in `varA + varB − 2·cov` the `cov` term is proportional to `sdA·sdB` —
  * with a small `sdB` even a noticeable correlation removes almost nothing. Hence 1.00×.
 *
  * ⚠ A second correction, also from measurement: "the structure changed ⇒
  * CRN is useless" is WRONG. The same kind of change (`servers` 1→2) gave 1.00× on
  * a single station and 3.35× on a non-bottleneck of a tandem. What matters is
  * not the structural change itself but WHAT SHARE of the metric comes from the
  * part of the network that is still synchronised. So `crnSyncStrength` returns
  * not a number but the mark "gain not guaranteed, measure it" — the tool has
  * no right to promise a specific factor before the run.
 *
  * The practical consequence built into the code: `crnSyncStrength` PREDICTS only
  * the DIRECTION ("will certainly help" / "may not help"), and `measureCrnGain`
  * MEASURES. Silently promising "CRN fixes everything" is not allowed: in the
  * worst measured case the replication budget needed is the same as without CRN.
 *
  * What CRN gives where it works (measured over an ensemble of 20 root seeds,
  * true difference of 3% in `serviceMean`, R=8): the paired scheme reaches a verdict
  * in **20 cases out of 20**, the independent one in **4 of 20**, median SE ratio
  * **6.35×**. On the same budget CRN turns "distinguished in 20% of attempts" into
  * "always distinguished".
 *
  * ⚠ A third finding, important for understanding the limits. Under FULL
  * synchronisation (only parameters change) the paired difference becomes almost
  * deterministic and the t-statistic stops depending on the effect size:
  * the measurement gave t ≈ 11 both for a 0.75% and for a 7.5% difference — the
  * noise of the difference shrinks together with the difference. Consequence:
  * significance is almost free here, and the decisive question becomes "does the
  * difference matter", not "is it distinguishable". So a verdict always carries
  * the SIZE of the difference and its interval, not just a significance mark.
 *
  * ── Module boundaries ───────────────────────────────────────────────────────
 *
  * Numbers are computed only by the engine (`@ops/core`) and `@ops/analytic`. No language
  * model is involved. The module is pure: no React, no DOM, no storage.
 */
import { hashNetwork, ENGINE_VERSION, type RunResult } from '@ops/core';
import { replicateReps } from './replicate-hook.js'; // CLI replication pool; the numbers are the same
import {
  tCdf, tQuantile, holmReject, bonferroniAlpha, familywiseErrorRate,
  sampleSizePerArmMean, powerMean, spearman, type Interval,
} from '@ops/analytic';
import { toNetworkCfg, validateSandbox, hashableNet, type SandboxNet } from './sandbox.js';
import { pairedGain } from './decision.js';
import { evaluateRunEconomics, money, DEFAULT_ECONOMICS, type EconomicsSpec } from './economics.js';
import { lostCount, ECONOMICS_LOSS_BASIS } from './losses.js';

/* ═══════════════════════ 0. scenario set ═══════════════════════ */

/** The metric scenarios are compared by. */
export type ScenarioMetricId = 'leadMean' | 'leadP95' | 'throughput' | 'wip' | 'lossShare';
/**
  * Metric of a SINGLE comparison. Profit is outside the "verdict on all metrics" family: it is built from the same
  * quantities (flow, number in system, losses), and a sixth family member would raise the significance threshold for all the others.
 */
export type CompareMetricId = ScenarioMetricId | 'profit' | 'appointment' | TagMetricId;
/**
  * Metric by EXIT TAG (`Edge.tag`, `RunResult.tagged`): `tag:<tag>` — flow of jobs that left with the tag
  * (e.g. "won per week"), higher is better; `tag:<tag>:time` — mean lead time of jobs that left with the tag
  * ("time to win"), lower is better, over those that made it (jobs that left are accounted as for lead time).
 */
export type TagMetricId = `tag:${string}`;

/** What a metric needs besides the engine result: the network of THIS scenario (people, shifts, rates), the window, prices. */
export interface MetricCtx {
  net: SandboxNet;
  warmup: number;
  economics: EconomicsSpec;
}

export interface ScenarioMetricDef<I extends CompareMetricId = CompareMetricId> {
  id: I;
  label: string;
    /** metric value of ONE replication */
  pick: (r: RunResult, ctx: MetricCtx) => number;
    /** how to display the number (money as money); when absent — plain number */
  format?: (x: number) => string;
    /** true — lower is better (time), false — higher is better (flow) */
  lowerIsBetter: boolean;
  unit: string;
  /**
     * The metric's DENOMINATOR in words — what the mean/share is taken over.
   *
     * Project rule: "survivor-only metrics are forbidden; the denominator is named
     * on screen". Lead time is computed over jobs that MANAGED to reach the sink
     * within the window — those are the survivors, and this must not be hidden: a
     * network where half the jobs are stuck in the queue shows an excellent mean
     * time precisely because the long jobs never reached the denominator.
   */
  denominator: string;
}

/**
  * Losses are counted from jobs that ENTERED and include the DLQ: otherwise "cutting the flow"
  * looks like a free improvement in time (the same `dropped=0` principle that
  * the anti-cheat checks rely on).
 */
export const SCENARIO_METRICS: readonly ScenarioMetricDef<ScenarioMetricId>[] = [
  {
    id: 'leadMean', label: 'среднее время прохода', pick: (r) => r.leadMean,
    lowerIsBetter: true, unit: 'ед. времени',
    denominator: 'по заявкам, УШЕДШИМ в сток за окно (застрявшие в знаменатель не входят)',
  },
  {
    id: 'leadP95', label: 'p95 времени прохода', pick: (r) => r.leadP95,
    lowerIsBetter: true, unit: 'ед. времени',
    denominator: 'по заявкам, УШЕДШИМ в сток за окно (застрявшие в знаменатель не входят)',
  },
  {
    id: 'throughput', label: 'поток на выходе', pick: (r) => r.throughput,
    lowerIsBetter: false, unit: 'заявок/ед. времени',
    denominator: 'ушедшие в сток ÷ длина окна наблюдения',
  },
  {
    id: 'wip', label: 'среднее число в системе', pick: (r) => r.Lsystem,
    lowerIsBetter: true, unit: 'заявок',
    denominator: 'среднее ПО ВРЕМЕНИ за окно (все находящиеся в системе, а не только ушедшие)',
  },
  {
    id: 'lossShare',
    label: 'доля потерянного потока',
      // the same loss figure as on the money screen (losses.ts): dropped + DLQ + left without waiting
    pick: (r) => (r.arrivals > 0 ? lostCount(r, ECONOMICS_LOSS_BASIS) / r.arrivals : 0),
    lowerIsBetter: true,
    unit: 'доля',
    denominator: 'от ВОШЕДШИХ заявок за окно: не приняты + погибли в DLQ + ушли, не дождавшись',
  },
];

/**
  * Profit over the window — revenue of jobs that got through minus all costs (payroll by shift, waiting, visits, penalties, losses).
  * Prices are shared by the set (from the Builder); people, shifts and rates are per variant: computed on its own network.
 */
export const PROFIT_METRIC: ScenarioMetricDef = {
  id: 'profit',
  label: 'прибыль за окно',
  pick: (r, ctx) => evaluateRunEconomics(ctx.net, r, ctx.economics, ctx.warmup).profit,
  format: money,
  lowerIsBetter: false,
  unit: '$ за окно',
  denominator: 'за окно наблюдения: выручка ДОЕХАВШИХ − затраты (ФОТ по сменам, ожидание всех в системе, визиты, '
    + 'штрафы, потерянные); цены общие, люди и ставки — свои у каждого варианта',
};

/** Choice list for a single comparison — the family of five + money. */
export const COMPARE_METRICS: readonly ScenarioMetricDef[] = [...SCENARIO_METRICS, PROFIT_METRIC];

/**
  * Appointment wait — mean "lateness against the plan" (`RunResult.appointment`: from the appointment time to the
  * measurement point `measureAt`) over all appointment groups, weighted by the number measured. Only for models with
  * arrivals by appointment; not in the screen list (`COMPARE_METRICS`) — selected by `ops compare --metric appointment`. Nothing measured — NaN (not zero).
 */
export const APPOINTMENT_METRIC: ScenarioMetricDef = {
  id: 'appointment',
  label: 'ожидание к записи (среднее)',
  pick: (r) => {
    let n = 0; let sum = 0;
    for (const g of r.appointment ?? []) if (g.n > 0 && Number.isFinite(g.mean)) { n += g.n; sum += g.n * g.mean; }
    return n > 0 ? sum / n : NaN;
  },
  lowerIsBetter: true,
  unit: 'ед. времени',
  denominator: 'по заявкам по записи, у которых момент замера (measureAt) наступил за окно; от времени записи, а не прихода',
};

/**
  * Metric in the model's currency: money (profit over the window) is labelled with the currency of the price table
  * (`costs.currency`, e.g. ₾), the numbers are the same; no currency or "$" — unchanged. Other metrics are not affected.
 */
export function metricInCurrency(def: ScenarioMetricDef, currency: string | undefined): ScenarioMetricDef {
  if (def.id !== 'profit' || currency === undefined || currency.trim() === '' || currency === '$') return def;
  return { ...def, format: (x: number) => money(x, currency), unit: `${currency} за окно` };
}

/** Parses `tag:<tag>` / `tag:<tag>:time`; not a tag metric — null. */
export function parseTagMetric(id: string): { tag: string; kind: 'flow' | 'time' } | null {
  if (!id.startsWith('tag:')) return null;
  const body = id.slice('tag:'.length);
  const time = body.endsWith(':time');
  const tag = time ? body.slice(0, -':time'.length) : body;
  return tag.trim() === '' ? null : { tag, kind: time ? 'time' : 'flow' };
}

/** Path tags on the model's edges (`out[].tag` of steps, routes, the source — wherever they are). */
export function netTags(net: SandboxNet): Set<string> {
  const tags = new Set<string>();
  const walk = (x: unknown): void => {
    if (Array.isArray(x)) { for (const y of x) walk(y); return; }
    if (x === null || typeof x !== 'object') return;
    for (const [k, v] of Object.entries(x as Record<string, unknown>)) {
      if (k === 'out' && Array.isArray(v)) for (const e of v) if (e !== null && typeof e === 'object' && typeof (e as { tag?: unknown }).tag === 'string') tags.add((e as { tag: string }).tag);
      walk(v);
    }
  };
  walk({ source: net.source, stations: net.stations, transits: net.transits });
  return tags;
}

/** Definition of an exit-tag metric (flow — same unit as `throughput`). */
export function tagMetric(id: string): ScenarioMetricDef {
  const t = parseTagMetric(id);
  if (t === null) throw new Error(`scenarioMetric: метрика метки — tag:<метка> или tag:<метка>:time, получено «${id}»`);
  const of = (r: RunResult) => r.tagged?.find((x) => x.tag === t.tag);
  if (t.kind === 'flow') {
    return {
      id: id as TagMetricId, label: `поток с меткой «${t.tag}»`, lowerIsBetter: false, unit: 'заявок/ед. времени',
        // departed ÷ window; window = departures ÷ throughput (the result has no window field); nothing departed — 0
      pick: (r) => (r.departures > 0 ? (of(r)?.departed ?? 0) * (r.throughput / r.departures) : 0),
      denominator: `ушедшие в сток с меткой «${t.tag}» ÷ длина окна наблюдения`,
    };
  }
  return {
    id: id as TagMetricId, label: `среднее время прохода с меткой «${t.tag}»`, lowerIsBetter: true, unit: 'ед. времени',
    pick: (r) => of(r)?.leadMean ?? NaN,
    denominator: `по заявкам, УШЕДШИМ в сток с меткой «${t.tag}» за окно (не дошедшие до метки и ушедшие — не входят)`,
  };
}

export function scenarioMetric(id: CompareMetricId): ScenarioMetricDef {
  if (id.startsWith('tag:')) return tagMetric(id);
  const m = [...COMPARE_METRICS, APPOINTMENT_METRIC].find((x) => x.id === id);
  if (!m) throw new Error(`scenarioMetric: неизвестная метрика «${id}»`);
  return m;
}

/** A named network configuration in the set. */
export interface ScenarioSpec {
    /** stable key (for persistence and UI tables) */
  id: string;
  label: string;
  net: SandboxNet;
    /** "this is the baseline" flag: differences are taken relative to the baseline */
  baseline?: boolean;
}

export interface ScenarioRunCfg {
    /** ROOT seed of the set. Every scenario of the CRN scheme gets exactly this one. */
  seed: number;
    /** replications per scenario */
  R: number;
  warmup: number;
  horizon: number;
  maxVisits?: number;
  metric: CompareMetricId;
    /** prices for the money metric (shared by the set); absent — the tutorial `DEFAULT_ECONOMICS`, and the screen says so */
  economics?: EconomicsSpec;
  /**
     * Significance level BEFORE the multiplicity correction. Default 0.05.
     * The project's "2·SE" threshold corresponds to α = 0.0455 for large R; at R=20
     * the t-quantile at α=0.05 gives 2.093 — i.e. the current rule is slightly stricter
     * than a flat 2·SE, deliberately (σ is estimated, not known).
   */
  alpha?: number;
    /** power used for "how many replications are needed". Default 0.8. */
  power?: number;
  /**
     * `crn` (default) — all scenarios on the shared root seed;
     * `independent` — each scenario gets its own seed (needed only to measure the cost of CRN).
   */
  scheme?: 'crn' | 'independent';
  /**
     * Event budget for checking a scenario. Absent — the main-thread budget (`SANDBOX_EVENT_BUDGET`).
     * Recomputations within the same comparison (verdict flip) must use the same budget as the main comparison
     * (`autoCompare` — no budget), otherwise on a large model the recomputation rejects every scenario.
   */
  eventBudget?: number;
}

export const DEFAULT_ALPHA = 0.05;
export const DEFAULT_POWER = 0.8;

/**
  * Root-seed shift for the INDEPENDENT scheme. A large odd number so that
  * `hashSeed` moves all derived sub-seeds: scenario k gets its own world.
 */
export const INDEPENDENT_SEED_STRIDE = 500_003;

export function independentSeedFor(rootSeed: number, scenarioIndex: number): number {
  return (rootSeed + (scenarioIndex + 1) * INDEPENDENT_SEED_STRIDE) >>> 0;
}

/* ═══════════════════════ 1. running the set ═══════════════════════ */

export interface ScenarioRun {
  id: string;
  label: string;
    /** metric value for EACH replication — raw material for paired differences */
  perRep: number[];
  mean: number;
    /** SD between replications */
  sd: number;
    /** SE of this scenario's mean (NOT used for comparison — display only) */
  se: number;
    /** share of lost flow (anti-cheat: a gain in time paid for with losses) */
  lossShare: number;
    /** seed THIS scenario ran on (the same for all in the CRN scheme) */
  seed: number;
  netHash: string;
  /**
     * Fingerprint of what ACTUALLY went into the engine (`toNetworkCfg`). Same fingerprint and same seed — the engine
     * produced bitwise identical replications, and the metric difference between scenarios is arithmetic (rate, price), not noise.
     * The scenario hash (`netHash`) is unsuitable here: the rate is outside it by design, and what else is outside is not its concern.
   */
  engineKey?: string;
    /** network validation errors; if non-empty the scenario was not run */
  issues: string[];
}

export interface ScenarioSetRun {
  metric: CompareMetricId;
  scheme: 'crn' | 'independent';
  seed: number;
  R: number;
  warmup: number;
  horizon: number;
  engineVersion: string;
  scenarios: ScenarioRun[];
    /** id of the baseline scenario (explicit `baseline` or the first usable one) */
  baselineId: string | null;
    /** prices the money was computed with (the report label comes from the report, not from the store) */
  economics?: EconomicsSpec;
}

const meanOf = (xs: readonly number[]): number =>
  (xs.length === 0 ? NaN : xs.reduce((a, b) => a + b, 0) / xs.length);

const sdOf = (xs: readonly number[]): number => {
  if (xs.length < 2) return 0;
  const m = meanOf(xs);
  return Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / (xs.length - 1));
};

function corrOf(a: readonly number[], b: readonly number[]): number {
  const n = Math.min(a.length, b.length);
  if (n < 2) return NaN;
  const ma = meanOf(a.slice(0, n));
  const mb = meanOf(b.slice(0, n));
  let cov = 0;
  for (let i = 0; i < n; i++) cov += (a[i]! - ma) * (b[i]! - mb);
  cov /= n - 1;
  const s = sdOf(a.slice(0, n)) * sdOf(b.slice(0, n));
  return s > 0 ? cov / s : NaN;
}

/**
  * Running a scenario set.
 *
  * CRN is implemented literally: THE ROOT SEED AND REPLICATION INDICES ARE THE SAME
  * FOR ALL SCENARIOS. The engine derives sub-seeds as `hashSeed(root, rep, nodeId, stream)`
  * (`sim.ts`), so with a shared root the arrival stream is bitwise identical across
  * scenarios, and a station with the same id gets the same stream of service times.
  * Nothing extra (reordering, antithetic variates) is done here —
  * that would mean changing the engine, which this module only reads.
 */
/**
  * Already computed replications by scenario id (via the run executor, in the background). Replication r must be
  * `simulate(cfg, {seed, replication: r, warmup, horizon})` — exactly what `replicate` would give; the statistics are the same.
 */
export type PrecomputedReps = ReadonlyMap<string, readonly RunResult[]>;

export function runScenarioSet(
  scenarios: readonly ScenarioSpec[],
  cfg: ScenarioRunCfg,
  pre?: PrecomputedReps,
): ScenarioSetRun {
  return buildSetRun(simulateScenarios(scenarios, cfg, pre), scenarios, cfg, cfg.metric);
}

/**
  * Raw scenario run: the engine RESULTS from which ANY metric is later
  * extracted. The split exists for the multi-metric verdict: five metrics are
  * five views of ONE run, not five runs. Running the simulation once per metric
  * would be five times more expensive and also dishonest: the metrics would be
  * computed on different worlds, and "time improved while flow dropped" could
  * not be attributed to one and the same network.
 */
interface ScenarioSim {
  spec: ScenarioSpec;
  seed: number;
  issues: string[];
  reps: RunResult[];
  lossShare: number;
  netHash: string;
  engineKey?: string;
}

/**
  * Fingerprint of the engine configuration WITHOUT key sorting. `hashNetwork` canonicalises
  * key order, but the engine depends on it (`probByTag`: first matching tag in key order) — two networks that differ
  * for the engine got the same key, and a noisy difference was declared "exact". Here order matters: different order —
  * different key, so the error falls on the safe side (ordinary statistics). FNV-1a 2×32 over the JSON as is.
 */
export function engineFingerprint(cfg: unknown): string {
  const text = JSON.stringify(cfg);
  let h1 = 0x811c9dc5, h2 = 0x01000193 ^ text.length;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ c, 0x5bd1e995) >>> 0;
  }
  return `${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}:${text.length}`;
}

/**
  * Second lock on exactness — the observed paired differences are CONSTANT (no noise in them, up to
  * floating-point tolerance). The same engine world must produce that; if not, the key lied and we compute as usual.
 */
function constantDiffs(a: readonly number[], b: readonly number[]): boolean {
  const n = Math.min(a.length, b.length);
  if (n < 2) return false;
  let scale = 1;
  for (let i = 0; i < n; i++) scale = Math.max(scale, Math.abs(a[i]!), Math.abs(b[i]!));
  const d0 = a[0]! - b[0]!;
  for (let i = 1; i < n; i++) if (Math.abs((a[i]! - b[i]!) - d0) > 1e-9 * scale) return false;
  return true;
}

function simulateScenarios(
  scenarios: readonly ScenarioSpec[],
  cfg: ScenarioRunCfg,
  pre?: PrecomputedReps,
): ScenarioSim[] {
  if (scenarios.length === 0) throw new Error('runScenarioSet: набор пуст');
  const ids = new Set<string>();
  for (const s of scenarios) {
    if (ids.has(s.id)) throw new Error(`runScenarioSet: дублирующийся id сценария «${s.id}»`);
    ids.add(s.id);
  }
  if (!(cfg.R >= 1)) throw new Error('runScenarioSet: R ≥ 1');
  const scheme = cfg.scheme ?? 'crn';
    // precomputed replications were run on the shared seed — they must not be used for the "independent" scheme
  if (pre !== undefined && scheme !== 'crn') throw new Error('runScenarioSet: готовые повторы — только для общей схемы (crn)');

  return scenarios.map((spec, index) => {
      // precomputed replications were run in the background (executor) — the main-thread event budget does not apply to them
    const budget = pre?.has(spec.id) ? Infinity : cfg.eventBudget;
    const issues = validateSandbox(spec.net, { horizon: cfg.horizon, replications: cfg.R, ...(budget !== undefined ? { eventBudget: budget } : {}) })
      .filter((i) => i.severity === 'error')
      .map((i) => (i.where ? `${i.where}: ${i.text}` : i.text));
    const seed = scheme === 'crn' ? cfg.seed : independentSeedFor(cfg.seed, index);
    const netHash = hashNetwork(hashableNet(spec.net, { descriptive: true }));
    if (issues.length > 0) {
      return { spec, seed, issues, reps: [], lossShare: NaN, netHash };
    }
    const engineCfg = toNetworkCfg(spec.net);
    const engineKey = engineFingerprint(engineCfg);
    const given = pre?.get(spec.id);
    if (given !== undefined && given.length !== cfg.R) throw new Error(`runScenarioSet: для «${spec.id}» дано ${given.length} повторов, нужно ${cfg.R}`);
    const reps = given !== undefined ? [...given] : replicateReps(engineCfg, {
      seed,
      R: cfg.R,
      warmup: cfg.warmup,
      horizon: cfg.horizon,
      ...(cfg.maxVisits !== undefined ? { maxVisits: cfg.maxVisits } : {}),
    });
    const arrivals = reps.reduce((a, r) => a + r.arrivals, 0);
    const lost = reps.reduce((a, r) => a + lostCount(r, ECONOMICS_LOSS_BASIS), 0);
    return { spec, seed, issues, reps, lossShare: arrivals > 0 ? lost / arrivals : 0, netHash, engineKey };
  });
}

function buildSetRun(
  sims: readonly ScenarioSim[],
  scenarios: readonly ScenarioSpec[],
  cfg: ScenarioRunCfg,
  metricId: CompareMetricId,
): ScenarioSetRun {
  const metric = scenarioMetric(metricId);
  const runs: ScenarioRun[] = sims.map((sim) => {
    if (sim.issues.length > 0) {
      return {
        id: sim.spec.id, label: sim.spec.label, perRep: [], mean: NaN, sd: NaN, se: NaN,
        lossShare: NaN, seed: sim.seed, netHash: sim.netHash, issues: sim.issues,
      };
    }
      // the money metric needs the network of THIS scenario (payroll by its shifts and rates) and the shared prices
    const ctx: MetricCtx = { net: sim.spec.net, warmup: cfg.warmup, economics: cfg.economics ?? DEFAULT_ECONOMICS };
    const perRep = sim.reps.map((r) => metric.pick(r, ctx));
    const sd = sdOf(perRep);
    return {
      id: sim.spec.id,
      label: sim.spec.label,
      perRep,
      mean: meanOf(perRep),
      sd,
      se: perRep.length > 1 ? sd / Math.sqrt(perRep.length) : 0,
      lossShare: sim.lossShare,
      seed: sim.seed,
      netHash: sim.netHash,
      ...(sim.engineKey !== undefined ? { engineKey: sim.engineKey } : {}),
      issues: sim.issues,
    };
  });

  const explicit = scenarios.find((s) => s.baseline && runs.find((r) => r.id === s.id)?.issues.length === 0);
  const firstOk = runs.find((r) => r.issues.length === 0);
  return {
    metric: metricId,
    scheme: cfg.scheme ?? 'crn',
    seed: cfg.seed,
    R: cfg.R,
    warmup: cfg.warmup,
    horizon: cfg.horizon,
    engineVersion: ENGINE_VERSION,
    scenarios: runs,
    baselineId: explicit?.id ?? firstOk?.id ?? null,
    economics: cfg.economics ?? DEFAULT_ECONOMICS,
  };
}

/**
  * Runs the set ONCE and extracts ALL metrics.
 *
  * Exactly the same replications as `runScenarioSet` — just five numbers
  * instead of one from each `RunResult`. A test checks bitwise equality with
  * per-metric runs: the multi-metric report must not turn out to be
  * "a different measurement".
 */
export interface ScenarioMultiRun {
  scheme: 'crn' | 'independent';
  seed: number;
  R: number;
  warmup: number;
  horizon: number;
  engineVersion: string;
  baselineId: string | null;
  byMetric: Record<ScenarioMetricId, ScenarioSetRun>;
}

export function runScenarioSetAllMetrics(
  scenarios: readonly ScenarioSpec[],
  cfg: ScenarioRunCfg,
  pre?: PrecomputedReps,
): ScenarioMultiRun {
  const sims = simulateScenarios(scenarios, cfg, pre);
  const byMetric = Object.fromEntries(
    SCENARIO_METRICS.map((m) => [m.id, buildSetRun(sims, scenarios, cfg, m.id)]),
  ) as Record<ScenarioMetricId, ScenarioSetRun>;
  const any = byMetric.leadMean;
  return {
    scheme: cfg.scheme ?? 'crn',
    seed: cfg.seed,
    R: cfg.R,
    warmup: cfg.warmup,
    horizon: cfg.horizon,
    engineVersion: ENGINE_VERSION,
    baselineId: any.baselineId,
    byMetric,
  };
}

/* ═══════════════════════ 2. predicting CRN strength ═══════════════════════ */

export type CrnSyncStrength = 'strong' | 'weak';

export interface CrnSyncVerdict {
  strength: CrnSyncStrength;
    /** expected order of the gain per the measurement (see the module header) */
  expectedFactorHint: string;
  reason: string;
}

/**
  * PREDICTION of synchronisation strength BEFORE the run — from the structure of two networks.
 *
  * The rule comes from measurement (table in the header), not theory, and is deliberately
  * ASYMMETRIC:
  *  • `strong` — an assertion: the set of stations and the number of servers at each
  *    match, only parameters change. The measurement gave 2.9–33× in all such pairs;
  *  • `weak` — a REFUSAL TO PREDICT, not a prediction of zero. Pairs with a
  *    changed structure measured 1.00×, 1.39×, 3.35× and 43–80× (an added
  *    station). The only honest statement here is "gain not guaranteed,
  *    run `measureCrnGain`".
 *
  * The same class of error as "a free lever wins the comparison": a mark
  * pretending to be a number starts working as a number.
 */
export function crnSyncStrength(a: SandboxNet, b: SandboxNet): CrnSyncVerdict {
  const sa = new Map(a.stations.map((s) => [s.id, s]));
  const sb = new Map(b.stations.map((s) => [s.id, s]));
  const onlyA = [...sa.keys()].filter((k) => !sb.has(k));
  const onlyB = [...sb.keys()].filter((k) => !sa.has(k));
  if (onlyA.length > 0 || onlyB.length > 0) {
    return {
      strength: 'weak',
      expectedFactorHint: 'не гарантирован (замер по разным парам: 1.4×…80×) — нужен measureCrnGain',
      reason:
        `состав станций различается (${[...onlyA, ...onlyB].join(', ')}): у новых узлов свои потоки случайности, ` +
        'общая часть сети синхронна лишь частично',
    };
  }
  const diffServers = [...sa.keys()].filter((k) => sa.get(k)!.servers !== sb.get(k)!.servers);
  if (diffServers.length > 0) {
    return {
      strength: 'weak',
      expectedFactorHint: 'не гарантирован (замер по разным парам: 1.00×…3.35×) — нужен measureCrnGain',
      reason:
        `меняется число приборов (${diffServers.join(', ')}): время обслуживания сэмплируется в момент старта, ` +
        'поэтому i-й draw общего потока достаётся другой заявке. Насколько это съест выигрыш — зависит от того, ' +
        'какая доля метрики приходится на синхронную часть сети: замер дал 1.00× на одиночной станции ' +
        'и 3.35× на не-горлышке тандема',
    };
  }
  return {
    strength: 'strong',
    expectedFactorHint: '≈3–33× (замер; при малой разнице параметров — больше)',
    reason: 'состав станций и число приборов совпадают; различаются только параметры — потоки остаются синхронными',
  };
}

/* ═══════════════════════ 3. MEASURING the CRN gain ═══════════════════════ */

export interface CrnPairGain {
  aId: string;
  bId: string;
    /** SE of the paired difference on the shared seed (how the tool computes it) */
  sePaired: number;
  /**
     * SE of the difference with INDEPENDENT seeds — MEASURED: scenario B is run
     * a second time on a shifted root, differences are taken against the same A.
   */
  seIndependent: number;
  /**
     * SE of the independent scheme computed from the marginal variances of the CRN set:
     * √(varA/R + varB/R). A second, arithmetic route to the same number —
     * marginal distributions do not depend on the shared seed, so this is a
     * legitimate estimate of "what it would be without shared streams".
   */
  seIndependentFromMarginals: number;
    /** by what factor CRN cut the SE: seIndependent / sePaired */
  reductionFactor: number;
    /** correlation of the metric between scenarios across replications — the mechanism of the gain */
  correlation: number;
  predicted: CrnSyncStrength;
}

export interface CrnGainReport {
  metric: CompareMetricId;
  R: number;
  pairs: CrnPairGain[];
    /** median `reductionFactor` over the pairs */
  medianReductionFactor: number;
    /** pairs where a `strong` prediction was confirmed by a gain > 1.5× */
  predictionHits: number;
  predictionTotal: number;
    /** honest text: where there is a gain, where there is none, and why */
  note: string;
}

/**
  * A MEASUREMENT, not a promise: by what factor CRN reduces the SE of the paired difference versus
  * the independent scheme at THE SAME number of replications.
 *
  * Cost: every non-baseline scenario is run a SECOND time on a shifted seed.
  * So this is an on-demand diagnostic, not part of the ordinary comparison.
 *
  * Why the comparison is fair: R is the same in both schemes. Giving the independent scheme
  * more replications "to catch up" would turn the measurement into a tautology.
 */
export function measureCrnGain(
  scenarios: readonly ScenarioSpec[],
  cfg: ScenarioRunCfg,
): CrnGainReport {
  const crn = runScenarioSet(scenarios, { ...cfg, scheme: 'crn' });
  const indep = runScenarioSet(scenarios, { ...cfg, scheme: 'independent' });
  const baseId = crn.baselineId;
  if (baseId === null) throw new Error('measureCrnGain: нет ни одного пригодного сценария');
  const base = crn.scenarios.find((s) => s.id === baseId)!;
  const baseSpec = scenarios.find((s) => s.id === baseId)!;
  const R = cfg.R;

  const pairs: CrnPairGain[] = [];
  for (const spec of scenarios) {
    if (spec.id === baseId) continue;
    const b = crn.scenarios.find((s) => s.id === spec.id)!;
    const bIndep = indep.scenarios.find((s) => s.id === spec.id)!;
    if (b.issues.length > 0 || base.issues.length > 0) continue;
    const paired = pairedGain(b.perRep, base.perRep);
    const independentDiffs = pairedGain(bIndep.perRep, base.perRep);
    const seMarginals = Math.sqrt((base.sd ** 2 + b.sd ** 2) / R);
    pairs.push({
      aId: baseId,
      bId: spec.id,
      sePaired: paired.se,
      seIndependent: independentDiffs.se,
      seIndependentFromMarginals: seMarginals,
      reductionFactor: paired.se > 0 ? independentDiffs.se / paired.se : Infinity,
      correlation: corrOf(base.perRep, b.perRep),
      predicted: crnSyncStrength(baseSpec.net, spec.net).strength,
    });
  }

  const factors = pairs.map((p) => p.reductionFactor).sort((x, y) => x - y);
  const median = factors.length === 0
    ? NaN
    : factors.length % 2 === 1
      ? factors[(factors.length - 1) / 2]!
      : (factors[factors.length / 2 - 1]! + factors[factors.length / 2]!) / 2;
  const strongPairs = pairs.filter((p) => p.predicted === 'strong');
  const hits = strongPairs.filter((p) => p.reductionFactor > 1.5).length;

  const weak = pairs.filter((p) => p.predicted === 'weak');
  const note = pairs.length === 0
    ? 'сравнивать нечего: в наборе один пригодный сценарий'
    : `CRN срезал SE парной разности в ${median.toFixed(2)}× (медиана по ${pairs.length} парам) при R=${R}. `
      + (weak.length > 0
        ? `У ${weak.length} пар(ы) синхронизация слабая (меняется структура, а не параметры) — там выигрыш близок к 1×, `
          + 'и бюджет репликаций нужен такой же, как без CRN.'
        : 'Все пары структурно синхронны — это лучший случай для CRN.');

  return {
    metric: cfg.metric,
    R,
    pairs,
    medianReductionFactor: median,
    predictionHits: hits,
    predictionTotal: strongPairs.length,
    note,
  };
}

/* ═══════════════════════ 4. paired comparison with correction ═══════════════════════ */

export type PairVerdict = 'better' | 'worse' | 'indistinguishable' | 'not-run';

/** Verdict with a materiality threshold — `immaterial` = "distinguishable but below the threshold". */
export type MaterialVerdict = PairVerdict | 'immaterial';

/**
  * Verdict with a threshold: the engine's "better/worse" stands only if |shift| ≥ threshold × |baseline mean|; otherwise `immaterial`
  * ("distinguishable but not material"). Baseline mean 0 — shares cannot be computed, the engine verdict is kept. Changes no numbers.
 */
export function materialVerdict(statVerdict: PairVerdict, diff: number, baseMean: number, minEffectPct: number): { verdict: MaterialVerdict; relDiff: number | null } {
  const relDiff = baseMean !== 0 && Number.isFinite(baseMean) ? diff / Math.abs(baseMean) : null;
  const judged = statVerdict === 'better' || statVerdict === 'worse';
  const verdict = judged && relDiff !== null && Math.abs(relDiff) * 100 < minEffectPct ? 'immaterial' : statVerdict;
  return { verdict, relDiff };
}

export interface ScenarioPairComparison {
  aId: string;
  bId: string;
    /** mean PAIRED difference (b − a) in metric units */
  diff: number;
    /** SE of the paired difference */
  se: number;
    /** number of pairs (replications) the difference is computed over */
  pairs: number;
    /** |diff| / se; NaN when se = 0 */
  tStat: number;
  pValue: number;
  /**
     * Simultaneous interval of the difference: diff ± criticalAdjusted·SE.
     * SIMULTANEOUS (Bonferroni over m pairs) — otherwise intervals shown side by
     * side in a table misstate the overall error risk.
   */
  ci: Interval;
    /** comparison of b against a on the metric, respecting the "lower is better" direction */
  verdict: PairVerdict;
  /**
     * How many replications are needed to distinguish a difference of THIS size with the given
     * power at the already corrected threshold. `null` — already distinguished;
     * `Infinity` — the observed difference is exactly zero, nothing to distinguish.
   */
  replicationsNeeded: number | null;
    /** achieved power at the current R against the observed difference */
  achievedPower: number;
    /** Holm would reject this hypothesis (more powerful than Bonferroni at the same FWER) */
  holmRejects: boolean;
  /**
     * The difference is EXACT — the engine got the same configuration on the same seed (variants differ only in rate
     * or in something the engine does not read). No noise, the interval is a point, the verdict follows the sign; "add replications" would be a lie here.
   */
  exact: boolean;
}

export interface MultiplicityCost {
  comparisons: number;
  alpha: number;
  alphaAdjusted: number;
    /** probability of at least one false finding WITHOUT correction (independent case) */
  fwerUncorrected: number;
    /** critical multiplier on the SE without correction */
  criticalPlain: number;
    /** critical multiplier on the SE with the Bonferroni correction */
  criticalAdjusted: number;
    /** by what factor the threshold grew: criticalAdjusted / criticalPlain */
  thresholdFactor: number;
    /** by what factor R must grow to restore the original resolving power */
  replicationFactor: number;
    /** how many findings Holm would add over Bonferroni on this set */
  holmExtraFindings: number;
}

export interface ScenarioComparison {
  metric: CompareMetricId;
  metricLabel: string;
  lowerIsBetter: boolean;
  baselineId: string;
  R: number;
  pairwise: ScenarioPairComparison[];
  multiplicity: MultiplicityCost;
    /** scenarios that were not run (validation errors) */
  skipped: Array<{ id: string; issues: string[] }>;
}

/**
  * Significance threshold in SE units.
 *
  * `tQuantile`, not a flat two: σ of the paired differences is ESTIMATED from R points, and at
  * R=5 a flat 2·SE is no longer 5% but ~12%. As R→∞ the t-quantile at α=0.0455
  * converges exactly to 2, so the project's "2·SE" rule remains a special case.
 */
export function criticalMultiplier(alpha: number, pairs: number): number {
  if (!(pairs > 1)) return Infinity;
  return tQuantile(1 - alpha / 2, pairs - 1);
}

/**
  * How many replications are needed to distinguish a difference `delta` with power `power`
  * at level `alphaAdjusted`.
 *
  * The formula is not ours: `sampleSizePerArmMean` from `@ops/analytic/abtest` is used.
  * The bridge between the two-sample design (what the function computes) and the PAIRED one (what is needed
  * here): the two-sample size is `2(z_α+z_β)²σ²/δ²`, the paired one is `(z_α+z_β)²σ_d²/δ²`.
  * So substituting `σ = σ_d/√2` gives exactly the paired number. The same bridge works
  * for `powerMean` — so power and sample size here are consistent with each other
  * by construction, and the identity is also checked by simulation (see tests).
 */
export function pairedReplicationsNeeded(
  delta: number, sdDiff: number, alphaAdjusted: number, power: number,
): number {
  if (!(Math.abs(delta) > 0)) return Infinity;
  if (!(sdDiff > 0)) return 1;
  return sampleSizePerArmMean(delta, sdDiff / Math.SQRT2, alphaAdjusted, power);
}

/** Power of the paired comparison at R replications against a difference `delta`. */
export function pairedPower(
  delta: number, sdDiff: number, R: number, alphaAdjusted: number,
): number {
  if (!(sdDiff > 0)) return 1;
  return powerMean(delta, sdDiff / Math.SQRT2, R, alphaAdjusted);
}

/**
  * All paired comparisons of the set against the baseline + multiplicity correction.
 *
  * What matters here:
  *  • the difference is taken PER REPLICATION (`pairedGain` from `decision.ts`), not as
  *    the difference of two independent means;
  *  • the threshold is raised by the correction for the number of comparisons: "the best of six" is biased upwards,
  *    and without the correction the table finds a winner where there is none;
  *  • if the threshold is not passed the verdict is `indistinguishable` PLUS the number of replications
  *    needed to distinguish. A silent "B is 3% better" is never returned.
 */
export function compareScenarios(run: ScenarioSetRun, opts: { alpha?: number; power?: number } = {}): ScenarioComparison {
  const alpha = opts.alpha ?? DEFAULT_ALPHA;
  const power = opts.power ?? DEFAULT_POWER;
  const metric = scenarioMetric(run.metric);
  if (run.baselineId === null) throw new Error('compareScenarios: нет ни одного пригодного сценария');
  const ok = run.scenarios.filter((s) => s.issues.length === 0);
  const base = ok.find((s) => s.id === run.baselineId)!;

  const others = ok.filter((s) => s.id !== base.id);
  /**
     * Number of comparisons. The tool compares each scenario with the baseline, so
     * there are `k−1` comparisons, not `k(k−1)/2`. Counting 6 for 4 scenarios
     * is correct ONLY for the full set of pairs — which is not built here, because
     * every conclusion is targeted: "replace the baseline with this variant or not".
     * The number is stated explicitly so the correction is unambiguous.
   */
  const m = Math.max(1, others.length);
  const alphaAdjusted = bonferroniAlpha(m, alpha);

  const raw = others.map((s) => {
    const { gain, se, pairs } = pairedGain(s.perRep, base.perRep);
    const t = se > 0 ? gain / se : NaN;
    const df = pairs - 1;
    const p = Number.isFinite(t) && df > 0 ? 2 * (1 - tCdf(Math.abs(t), df)) : NaN;
    return { s, gain, se, pairs, t, p };
  });

  const pValues = raw.map((r) => (Number.isFinite(r.p) ? r.p : 1));
  const holm = holmReject(pValues, alpha);
  const bonf = pValues.map((p) => p < alphaAdjusted);

  const critPlain = criticalMultiplier(alpha, run.R);
  const critAdj = criticalMultiplier(alphaAdjusted, run.R);

  const pairwise: ScenarioPairComparison[] = raw.map((r, i) => {
    const sdDiff = r.se * Math.sqrt(r.pairs);
    const exact = base.engineKey !== undefined && r.s.engineKey === base.engineKey && r.s.seed === base.seed
      && constantDiffs(r.s.perRep, base.perRep);
    const half = exact ? 0 : critAdj * r.se;
    /**
       * Two conjuncts, both carrying weight — each verified by mutation:
     *
       *  • `r.se > 0` — zero OBSERVED variance of the difference does not mean zero
       *    uncertainty. Under CRN the differences are almost deterministic, and at small R
       *    the sample SD easily comes out exactly zero; then `half = 0` and any, even
       *    random, difference would be declared significant. This is the substitution
       *    the rule "2·SE = $0 means 'not measured',
       *    not 'zero error'" guards against.
       *  • `Math.abs(r.gain) > half` — the threshold itself. It also covers the non-finite
       *    cases: with `se = NaN` (corrupted data) or `se = 0` at R=1
       *    (`critAdj = Infinity`, the product is NaN) the comparison yields false, i.e.
       *    "cannot distinguish". A separate `Number.isFinite` check used to be here and
       *    was removed: mutation showed it changes no outcome, and a
       *    dead conjunct creates a false sense of protection.
     */
    const significant = exact ? r.gain !== 0 : r.se > 0 && Math.abs(r.gain) > half;
      /** "better" = the metric shifts in the desired direction */
    const improves = metric.lowerIsBetter ? r.gain < 0 : r.gain > 0;
    const verdict: PairVerdict = significant ? (improves ? 'better' : 'worse') : 'indistinguishable';
    const needed = significant
      ? null
      : pairedReplicationsNeeded(r.gain, sdDiff, alphaAdjusted, power); // zero difference → ∞ (same engine world — likewise)
    return {
      aId: base.id,
      bId: r.s.id,
      diff: r.gain,
      se: r.se,
      pairs: r.pairs,
      tStat: Number.isFinite(r.t) ? Math.abs(r.t) : NaN,
      pValue: r.p,
      ci: { lo: r.gain - half, hi: r.gain + half },
      verdict,
      replicationsNeeded: needed,
      achievedPower: pairedPower(r.gain, sdDiff, run.R, alphaAdjusted),
        // for an exact pair p is undefined — "rejected" follows the verdict, not p = 1
      holmRejects: exact ? significant : holm[i] ?? false,
      exact,
    };
  });

  const holmExtra = holm.reduce((a, h, i) => a + (h && !bonf[i] ? 1 : 0), 0);

  return {
    metric: run.metric,
    metricLabel: metric.label,
    lowerIsBetter: metric.lowerIsBetter,
    baselineId: base.id,
    R: run.R,
    pairwise,
    multiplicity: {
      comparisons: m,
      alpha,
      alphaAdjusted,
      fwerUncorrected: familywiseErrorRate(m, alpha),
      criticalPlain: critPlain,
      criticalAdjusted: critAdj,
      thresholdFactor: critAdj / critPlain,
      replicationFactor: (critAdj / critPlain) ** 2,
      holmExtraFindings: holmExtra,
    },
    skipped: run.scenarios.filter((s) => s.issues.length > 0).map((s) => ({ id: s.id, issues: s.issues })),
  };
}

/* ═══════════════════════ 5. ranking with honest uncertainty ═══════════════════════ */

export interface RankTier {
    /** 1 — the best tier */
  rank: number;
    /** scenarios that CANNOT BE DISTINGUISHED from each other at the current R */
  ids: string[];
}

export interface ScenarioRanking {
  metric: CompareMetricId;
  R: number;
    /** tiers: no order within a tier, order between tiers */
  tiers: RankTier[];
    /** whether there is a full order (every tier holds one scenario) */
  strictOrder: boolean;
    /** pairs that cannot be distinguished, with the number of replications needed */
  unresolved: Array<{ aId: string; bId: string; replicationsNeeded: number }>;
    /** maximum R over all unresolved pairs — "how many runs are needed to get an order" */
  replicationsForOrder: number | null;
  verdict: string;
}

/**
  * Ranking WITH HONEST TIES.
 *
  * Tiers are built by a greedy pass over the sorted list: a new tier
  * starts when a scenario is distinguishable from ALL members of the current tier. The definition
  * has to be explicit because "indistinguishable" is NOT transitive: A may be
  * indistinguishable from B, B from C, and A distinguishable from C. Any grouping scheme here
  * is a convention, not a fact; so the tiers always come with the
  * `unresolved` list of concrete pairs. Tiers are for reading, `unresolved` is for
  * conclusions.
 *
  * Order within a tier is deliberately NOT given: showing "1st, 2nd place" where
  * the intervals overlap is exactly that upward-biased "best of
  * six".
 */
export function rankScenarios(
  run: ScenarioSetRun,
  opts: { alpha?: number; power?: number } = {},
): ScenarioRanking {
  const alpha = opts.alpha ?? DEFAULT_ALPHA;
  const power = opts.power ?? DEFAULT_POWER;
  const metric = scenarioMetric(run.metric);
  const ok = run.scenarios.filter((s) => s.issues.length === 0 && s.perRep.length > 0);
  if (ok.length === 0) {
    return {
      metric: run.metric, R: run.R, tiers: [], strictOrder: false, unresolved: [],
      replicationsForOrder: null, verdict: 'нечего ранжировать: пригодных сценариев нет',
    };
  }

  /**
     * The correction uses the number of ALL pairs — everyone is compared with everyone here,
     * so m = k(k−1)/2. This is the "6 comparisons for 4 scenarios".
   */
  const k = ok.length;
  const m = Math.max(1, (k * (k - 1)) / 2);
  const alphaAdjusted = bonferroniAlpha(m, alpha);
  const crit = criticalMultiplier(alphaAdjusted, run.R);

  const sorted = [...ok].sort((a, b) => (metric.lowerIsBetter ? a.mean - b.mean : b.mean - a.mean));

  const byId = new Map(ok.map((s) => [s.id, s]));
  const distinguishable = (aId: string, bId: string): { yes: boolean; needed: number } => {
    const a = byId.get(aId)!;
    const b = byId.get(bId)!;
    const { gain, se, pairs } = pairedGain(b.perRep, a.perRep);
      // same engine world — the difference is exact (as in `compareScenarios`), otherwise the ranking would contradict the table
    const exact = a.engineKey !== undefined && a.engineKey === b.engineKey && a.seed === b.seed
      && constantDiffs(b.perRep, a.perRep);
    const yes = exact ? gain !== 0 : se > 0 && Math.abs(gain) > crit * se;
    const needed = exact ? (gain !== 0 ? 1 : Infinity) : pairedReplicationsNeeded(gain, se * Math.sqrt(pairs), alphaAdjusted, power);
    return { yes, needed };
  };

  const tiers: RankTier[] = [];
  const unresolved: ScenarioRanking['unresolved'] = [];
  let current: string[] = [sorted[0]!.id];
  for (let i = 1; i < sorted.length; i++) {
    const id = sorted[i]!.id;
    const results = current.map((c) => ({ c, ...distinguishable(c, id) }));
    if (results.every((r) => r.yes)) {
      tiers.push({ rank: tiers.length + 1, ids: current });
      current = [id];
    } else {
      for (const r of results) if (!r.yes) unresolved.push({ aId: r.c, bId: id, replicationsNeeded: r.needed });
      current.push(id);
    }
  }
  tiers.push({ rank: tiers.length + 1, ids: current });

  const strictOrder = tiers.every((t) => t.ids.length === 1);
  const finiteNeeds = unresolved.map((u) => u.replicationsNeeded).filter((n) => Number.isFinite(n));
  const replicationsForOrder = finiteNeeds.length > 0 ? Math.max(...finiteNeeds) : null;

  const nameOf = (id: string): string => byId.get(id)?.label ?? id;
  let verdict: string;
  if (strictOrder) {
    verdict = `Порядок различим при R=${run.R}: `
      + tiers.map((t) => nameOf(t.ids[0]!)).join(' → ')
      + `. Порог поднят поправкой на ${m} сравнени${m === 1 ? 'е' : 'й'} (критический множитель ${crit.toFixed(2)}·SE).`;
  } else {
    const ties = tiers.filter((t) => t.ids.length > 1);
    verdict = `РАЗЛИЧИТЬ НЕЛЬЗЯ при R=${run.R}: `
      + ties.map((t) => t.ids.map(nameOf).join(' ≈ ')).join('; ')
      + '. Порядок внутри уровня не выдаётся — интервалы пересекаются'
      + (replicationsForOrder !== null
        ? `. Чтобы различить, нужно ≈${replicationsForOrder} репликаци${replicationsForOrder === 1 ? 'я' : 'й'} на сценарий (мощность ${(power * 100).toFixed(0)}%, поправка на ${m} сравнени${m === 1 ? 'е' : 'й'}).`
        : '. Наблюдённая разница нулевая — различать нечего даже при бесконечном R.');
  }

  return { metric: run.metric, R: run.R, tiers, strictOrder, unresolved, replicationsForOrder, verdict };
}

/* ═══════════════════════ 6. summary for the UI ═══════════════════════ */

export interface ScenarioWarning {
  scenarioId: string;
  text: string;
}

export interface ScenarioReport {
  run: ScenarioSetRun;
  comparison: ScenarioComparison;
  ranking: ScenarioRanking;
    /** predicted CRN strength for each non-baseline pair (no extra runs) */
  crnSync: Array<{ bId: string; strength: CrnSyncStrength; reason: string; expectedFactorHint: string }>;
  warnings: ScenarioWarning[];
    /** rows of the side-by-side table, ready to render */
  rows: Array<{
    id: string;
    label: string;
    mean: number;
      /** ± half of the simultaneous interval of the difference from the baseline; NaN for the baseline */
    diff: number;
    ciLo: number;
    ciHi: number;
    verdict: PairVerdict;
    lossShare: number;
    replicationsNeeded: number | null;
  }>;
}

/**
  * Full report on a set. Single entry point for the UI: network → table + verdict.
 *
  * Warnings are not decoration: a scenario that wins on time by losing
  * flow must be flagged, otherwise the tool recommends "cut demand" as
  * an improvement.
 */
export function scenarioReport(
  scenarios: readonly ScenarioSpec[],
  cfg: ScenarioRunCfg,
  pre?: PrecomputedReps,
): ScenarioReport {
  const run = runScenarioSet(scenarios, cfg, pre);
  const comparison = compareScenarios(run, { ...(cfg.alpha !== undefined ? { alpha: cfg.alpha } : {}), ...(cfg.power !== undefined ? { power: cfg.power } : {}) });
  const ranking = rankScenarios(run, { ...(cfg.alpha !== undefined ? { alpha: cfg.alpha } : {}), ...(cfg.power !== undefined ? { power: cfg.power } : {}) });
  const specById = new Map(scenarios.map((s) => [s.id, s]));
  const baseSpec = specById.get(comparison.baselineId)!;

  const crnSync = comparison.pairwise.map((p) => {
    const v = crnSyncStrength(baseSpec.net, specById.get(p.bId)!.net);
    return { bId: p.bId, strength: v.strength, reason: v.reason, expectedFactorHint: v.expectedFactorHint };
  });

  const baseRun = run.scenarios.find((s) => s.id === comparison.baselineId)!;
  const warnings: ScenarioWarning[] = [];
  if (run.R < 2) {
    warnings.push({
      scenarioId: comparison.baselineId,
      text: 'При R=1 парных разностей нет: SE не оценена. «SE = 0» здесь означает «не измерено», а не «нулевая погрешность».',
    });
  }
  for (const p of comparison.pairwise) {
    const s = run.scenarios.find((x) => x.id === p.bId)!;
    if (p.exact && p.diff !== 0) {
      warnings.push({
        scenarioId: p.bId,
        text: 'разница ТОЧНАЯ: для движка сеть та же (отличаются ставки или то, что движок не считает) — '
          + 'поток одинаков, разница — арифметика денег, а не шум прогона',
      });
    } else if (p.se === 0 && p.diff !== 0 && run.R > 1) {
      warnings.push({
        scenarioId: p.bId,
        text: 'разброс парных разностей вышел ровно в НОЛЬ: при таком R это «шум не измерен», '
          + 'а не «погрешности нет». Вердикт удержан на «различить нельзя» — добавьте репликаций.',
      });
    }
    if (s.lossShare > baseRun.lossShare + 1e-9 && p.verdict === 'better') {
      warnings.push({
        scenarioId: p.bId,
        text: `выигрыш по «${comparison.metricLabel}» получен при БОЛЬШЕЙ доле потерь `
          + `(${(s.lossShare * 100).toFixed(1)}% против ${(baseRun.lossShare * 100).toFixed(1)}% у базы) — `
          + 'часть улучшения куплена непринятым потоком, а не лучшей работой',
      });
    }
    if (crnSync.find((c) => c.bId === p.bId)?.strength === 'weak' && p.verdict === 'indistinguishable') {
      warnings.push({
        scenarioId: p.bId,
        text: 'сравнение структурное: общие случайные числа тут почти не помогают, '
          + 'поэтому «различить нельзя» — это про бюджет репликаций, а не про отсутствие эффекта',
      });
    }
  }

  const rows: ScenarioReport['rows'] = run.scenarios.map((s) => {
    if (s.id === comparison.baselineId) {
      return {
        id: s.id, label: s.label, mean: s.mean, diff: 0, ciLo: 0, ciHi: 0,
        verdict: 'indistinguishable' as PairVerdict, lossShare: s.lossShare, replicationsNeeded: null,
      };
    }
    const p = comparison.pairwise.find((x) => x.bId === s.id);
    if (!p) {
      return {
        id: s.id, label: s.label, mean: s.mean, diff: NaN, ciLo: NaN, ciHi: NaN,
        verdict: 'not-run' as PairVerdict, lossShare: s.lossShare, replicationsNeeded: null,
      };
    }
    return {
      id: s.id, label: s.label, mean: s.mean, diff: p.diff, ciLo: p.ci.lo, ciHi: p.ci.hi,
      verdict: p.verdict, lossShare: s.lossShare, replicationsNeeded: p.replicationsNeeded,
    };
  });

  return { run, comparison, ranking, crnSync, warnings, rows };
}

/* ═══════════════════════ 7. verdict on EACH metric ═══════════════════════ */

/**
  * ── Why this block exists ───────────────────────────────────────────────────
 *
  * Everything above computes ONE metric chosen before the run. But a person decides
  * not "did p95 change" but "did it get better". And "better" has at least
  * five axes that argue: time drops when part of the flow was not admitted; flow
  * grows when the queue fills up. Showing one axis and calling it a conclusion is
  * the same as showing a mean without spread.
 *
  * Hence three duties of this block, each closing a specific trap.
 *
  *  1. **A verdict IN WORDS for each metric.** Not "Δ = −0.07" but "significantly better"
  *     or "cannot be distinguished at this number of replications". A bare number
  *     reads as an effect because nothing next to it reminds the reader
  *     of noise.
 *
  *  2. **Correction for the WHOLE family, not for scenarios.** The trap is "significant
  *     somewhere": with 5 metrics and 3 variants there are 10 comparisons, and the probability
  *     of at least one false finding without correction is 40.1%, not 5%. A measurement on
  *     A/A sets (in the tests) gives that order of magnitude: without correction at least
  *     one "finding" occurs in 25% of sets, with correction in 0%.
  *     ⚠ WHAT exactly is corrected matters. The threshold for a metric is raised NOT by the number
  *     of metrics itself but by the number of all comparisons of the family `(k−1)·M`. If
  *     only scenarios are corrected for, metrics come "for free" — and peeking returns
  *     to the UI: switch the axis until a significant one turns up.
 *
  *  3. **How many replications are needed — ALWAYS, not only on refusal.** "Cannot
  *     distinguish" without that number is a shrug, not an answer. Plus the inverse
  *     quantity: MDE — what effect is distinguishable at all on the
  *     current budget. It answers the question a person asks next:
  *     "if I add runs, what will I see?"
 *
  * ── What the block does NOT do ──────────────────────────────────────────────
 *
  * It does not fold five metrics into one score. Folding requires PRICES (what a
  * second of waiting costs against a lost job), and there are none here — the
  * process owner knows them, and substituting our own would pass taste off as calculation. So
  * the block goes as far as "here are five verdicts and here is where they argue" and honestly
  * stops there. Agreement between metrics is measured by rank (`spearman`), not
  * averaged.
 */

export interface MetricPairVerdict {
  metric: ScenarioMetricId;
  metricLabel: string;
  unit: string;
    /** the metric's denominator in words — the "survivor-only metrics are forbidden" rule */
  denominator: string;
  lowerIsBetter: boolean;
  aId: string;
  bId: string;
  label: string;
  baseMean: number;
  variantMean: number;
    /** mean PAIRED difference (variant − baseline) */
  diff: number;
  se: number;
  pairs: number;
    /** HALF-WIDTH of the interval: critAdj·SE. With m=1 and large R this is exactly 2·SE */
  half: number;
  ci: Interval;
    /** difference as a share of the baseline; NaN — baseline is zero or not computed */
  relDiff: number;
  tStat: number;
  pValue: number;
  verdict: PairVerdict;
  holmRejects: boolean;
  /**
     * Would pass WITHOUT the family correction (threshold `criticalPlain`). This field
     * shows the cost of the "significant somewhere" trap: the gap between it and
     * `verdict` is the findings produced by the number of comparisons, not by physics.
   */
  significantWithoutMultiplicity: boolean;
  /**
     * How many replications are needed to see a DIFFERENCE OF THIS SIZE with the given
     * power at the corrected threshold. ALWAYS computed, including when already
     * distinguished (then the number is ≤ the current R and serves as a check of the promise).
     * `Infinity` — the observed difference is exactly zero; NaN — SE not measured.
   */
  replicationsForEffect: number;
  achievedPower: number;
  /**
     * MDE — the minimal difference distinguishable at the CURRENT R and corrected threshold.
     * NaN if the spread of paired differences is not measured: that is "not measured", not zero.
   */
  mde: number;
    /** MDE as a share of the baseline; NaN — baseline is zero */
  mdeRel: number;
    /** verdict IN WORDS, ready to display */
  text: string;
}

export interface MetricFamilyMultiplicity {
    /** how many variants are compared with the baseline */
  scenariosCompared: number;
  metricsCompared: number;
    /** family size: (k−1)·M */
  comparisons: number;
  alpha: number;
  alphaAdjusted: number;
    /** probability of at least one false finding WITHOUT correction at this family size */
  fwerUncorrected: number;
  criticalPlain: number;
  criticalAdjusted: number;
  thresholdFactor: number;
  replicationFactor: number;
    /** findings with the whole-family correction — what is shown */
  findings: number;
    /** findings if correcting ONLY for the number of scenarios (metrics "for free") */
  findingsIfMetricsIgnored: number;
    /** findings with no correction at all */
  findingsUncorrected: number;
    /** findings by Holm (more powerful than Bonferroni at the same FWER) */
  holmFindings: number;
  note: string;
}

export interface ReplicationBudget {
    /** minimal R to get AT LEAST ONE new verdict; null — all distinguished */
  forAny: number | null;
  forAnyOn: { scenarioId: string; metric: ScenarioMetricId } | null;
    /** R to distinguish ALL pairs with a non-zero difference; null — nothing left to resolve */
  forAll: number | null;
  forAllOn: { scenarioId: string; metric: ScenarioMetricId } | null;
    /** comparisons with zero observed difference: nothing to distinguish at any R */
  hopeless: Array<{ scenarioId: string; metric: ScenarioMetricId }>;
    /** comparisons where the SE is not measured (R=1 or degenerate spread) */
  unmeasured: Array<{ scenarioId: string; metric: ScenarioMetricId }>;
  text: string;
}

export interface MetricAgreementPair {
  a: ScenarioMetricId;
  b: ScenarioMetricId;
    /** rank correlation of "who is better" between two metrics; NaN — undefined */
  rho: number;
}

export interface MetricAgreement {
    /** how many scenarios entered the ranking */
  scenarios: number;
  pairs: MetricAgreementPair[];
  minRho: number;
  medianRho: number;
    /** metric pairs that argue (ρ < 0): improvement on one = deterioration on the other */
  conflicts: MetricAgreementPair[];
    /** metrics with no spread across scenarios — they have no rank, ρ is undefined */
  flatMetrics: ScenarioMetricId[];
  /**
     * Metrics whose order is NOT SUPPORTED by any significant difference: the means
     * differ, but all differences are within noise. A rank on them is a coin toss, and correlation
     * with it says something about the random number generator, not the network. Excluded.
   */
  unsupportedMetrics: ScenarioMetricId[];
  text: string;
}

export interface MultiMetricReport {
  run: ScenarioMultiRun;
  baselineId: string;
  baselineLabel: string;
  R: number;
  alpha: number;
  power: number;
    /** "variant × metric" rows */
  verdicts: MetricPairVerdict[];
  multiplicity: MetricFamilyMultiplicity;
  budget: ReplicationBudget;
  agreement: MetricAgreement;
    /** scenarios that were not run (validation errors) */
  skipped: Array<{ id: string; issues: string[] }>;
  warnings: ScenarioWarning[];
    /** overall conclusion in words — the first thing a person reads */
  headline: string;
}

/* ── number formatting: "no data" = NaN and a LABEL, not zero ── */

const nd = 'не измерено';

function num(x: number, d = 4): string {
  return Number.isFinite(x) ? x.toFixed(d) : nd;
}

function signedNum(x: number, d = 4): string {
  return Number.isFinite(x) ? `${x >= 0 ? '+' : '−'}${Math.abs(x).toFixed(d)}` : nd;
}

function relPct(x: number, d = 1): string {
  return Number.isFinite(x) ? `${x >= 0 ? '+' : '−'}${Math.abs(x * 100).toFixed(d)}%` : nd;
}

function plural(n: number, one: string, few: string, many: string): string {
  const a = Math.abs(n) % 100;
  const b = a % 10;
  if (a > 10 && a < 20) return many;
  if (b > 1 && b < 5) return few;
  if (b === 1) return one;
  return many;
}

/**
  * MDE: the minimal difference distinguishable at R replications with the given power.
 *
  * Computed by INVERTING the same power function the rest of the module
  * uses (`pairedPower` → `powerMean` from `@ops/analytic`), by bisection.
  * There is deliberately no separate formula here: a second formula next to the first means two
  * sources of truth that will diverge one day. The closed form
  * `δ = (z_{1−α/2} + z_power)·σ_d/√R` exists and is used in the tests AS AN
  * INDEPENDENT CROSS-CHECK — the discrepancy is pinned by a number, not described in words.
 *
  * NaN when the spread is not measured: "MDE = 0" would mean "any effect is distinguishable",
  * which is exactly the opposite.
 */
export function minimalDetectableEffect(
  sdDiff: number, R: number, alphaAdjusted: number, power: number,
): number {
  if (!(sdDiff > 0) || !(R > 1) || !(power > 0) || !(power < 1)) return NaN;
  let hi = sdDiff / Math.sqrt(R);
  for (let i = 0; i < 80 && pairedPower(hi, sdDiff, R, alphaAdjusted) < power; i++) hi *= 2;
  if (!(pairedPower(hi, sdDiff, R, alphaAdjusted) >= power)) return NaN;
  let lo = 0;
  for (let i = 0; i < 200; i++) {
    const mid = (lo + hi) / 2;
    if (pairedPower(mid, sdDiff, R, alphaAdjusted) < power) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

/**
  * Verdict on each metric for each variant against the baseline.
 *
  * Significance is the same two-conjunct threshold as in `compareScenarios`, and both
  * conjuncts carry weight here (mutation of each — in the tests):
  *  • `se > 0` — under CRN paired differences are almost deterministic, and at small R
  *    the sample spread easily comes out exactly zero. Then the half-width is zero and
  *    ANY difference would be declared significant;
  *  • `|diff| > half` — the threshold itself, raised by the correction for the WHOLE family.
 *
  * The difference from `compareScenarios` is the family size. There the comparisons are `k−1` because
  * the metric is fixed BEFORE the run; here there are `M` metrics, all shown
  * at once, so the family is `(k−1)·M`. Using `k−1` here is exactly the "significant
  * somewhere" trap, just hidden in code.
 */
export function compareAllMetrics(
  multi: ScenarioMultiRun,
  opts: { alpha?: number; power?: number } = {},
): MultiMetricReport {
  const alpha = opts.alpha ?? DEFAULT_ALPHA;
  const power = opts.power ?? DEFAULT_POWER;
  if (multi.baselineId === null) throw new Error('compareAllMetrics: нет ни одного пригодного сценария');
  const baselineId = multi.baselineId;
  const R = multi.R;

  const anyRun = multi.byMetric.leadMean;
  const ok = anyRun.scenarios.filter((s) => s.issues.length === 0);
  const others = ok.filter((s) => s.id !== baselineId);
  const kMinusOne = Math.max(1, others.length);
  const M = SCENARIO_METRICS.length;
  const comparisons = Math.max(1, kMinusOne * M);

  const alphaAdjusted = bonferroniAlpha(comparisons, alpha);
  const critPlain = criticalMultiplier(alpha, R);
  const critAdj = criticalMultiplier(alphaAdjusted, R);
    /** threshold if correcting only for scenarios — metrics "for free" */
  const critScenariosOnly = criticalMultiplier(bonferroniAlpha(kMinusOne, alpha), R);

  const verdicts: MetricPairVerdict[] = [];
  const pValues: number[] = [];

  for (const def of SCENARIO_METRICS) {
    const run = multi.byMetric[def.id];
    const base = run.scenarios.find((s) => s.id === baselineId)!;
    for (const s of run.scenarios) {
      if (s.id === baselineId || s.issues.length > 0) continue;
      const { gain, se, pairs } = pairedGain(s.perRep, base.perRep);
      const sdDiff = se * Math.sqrt(pairs);
      const t = se > 0 ? gain / se : NaN;
      const df = pairs - 1;
      const p = Number.isFinite(t) && df > 0 ? 2 * (1 - tCdf(Math.abs(t), df)) : NaN;
      const half = critAdj * se;
      const significant = se > 0 && Math.abs(gain) > half;
      const improves = def.lowerIsBetter ? gain < 0 : gain > 0;
      const verdict: PairVerdict = significant ? (improves ? 'better' : 'worse') : 'indistinguishable';
      const relDiff = Number.isFinite(base.mean) && base.mean !== 0 ? gain / Math.abs(base.mean) : NaN;
      const mde = minimalDetectableEffect(sdDiff, R, alphaAdjusted, power);
      const mdeRel = Number.isFinite(base.mean) && base.mean !== 0 ? mde / Math.abs(base.mean) : NaN;
      /**
         * Two degenerate cases that are DIFFERENT and must not be confused:
         *  • `gain === 0` — the difference is exactly zero on every replication. Nothing
         *    to distinguish at any R → Infinity.
         *  • `se === 0` with a non-zero difference — the spread is NOT MEASURED. Do not
         *    call `pairedReplicationsNeeded` here: with σ_d = 0 it returns 1, i.e.
         *    "one replication is enough", the exact opposite of the truth → NaN.
       */
      const needed = gain === 0
        ? Infinity
        : se > 0 ? pairedReplicationsNeeded(gain, sdDiff, alphaAdjusted, power) : NaN;

      verdicts.push({
        metric: def.id,
        metricLabel: def.label,
        unit: def.unit,
        denominator: def.denominator,
        lowerIsBetter: def.lowerIsBetter,
        aId: baselineId,
        bId: s.id,
        label: s.label,
        baseMean: base.mean,
        variantMean: s.mean,
        diff: gain,
        se,
        pairs,
        half,
        ci: { lo: gain - half, hi: gain + half },
        relDiff,
        tStat: Number.isFinite(t) ? Math.abs(t) : NaN,
        pValue: p,
        verdict,
        holmRejects: false, // set below: Holm looks at the WHOLE family at once
        significantWithoutMultiplicity: se > 0 && Math.abs(gain) > critPlain * se,
        replicationsForEffect: needed,
        achievedPower: se > 0 ? pairedPower(gain, sdDiff, R, alphaAdjusted) : NaN,
        mde,
        mdeRel,
        text: '',
      });
      pValues.push(Number.isFinite(p) ? p : 1);
    }
  }

  const holm = holmReject(pValues, alpha);
  verdicts.forEach((v, i) => { v.holmRejects = holm[i] ?? false; });

    /* ── verdict texts: in words, with size, interval and budget ── */
  for (const v of verdicts) {
    const size = `Δ = ${signedNum(v.diff)} ± ${num(v.half)} ${v.unit}`
      + (Number.isFinite(v.relDiff) ? ` (${relPct(v.relDiff)} от базы ${num(v.baseMean)})` : ' (доля от базы не определена: база = 0)');
    const denom = `знаменатель: ${v.denominator}`;
    if (v.diff === 0 && v.se === 0) {
      /**
         * The difference is exactly zero on EVERY replication. On common random numbers this
         * is not "too little data" but a match by construction: the metric did not
         * react to the change at all. This must not be mixed with "spread not measured" —
         * they are cured by different things (the first is not cured by replications at all).
       */
      v.text = `${v.metricLabel}: РАЗНИЦЫ НЕТ — Δ ровно ноль на каждой из ${R} ${plural(R, 'репликации', 'репликаций', 'репликаций')}. `
        + 'На общих случайных числах это означает, что метрика на изменение не отреагировала, '
        + `а не что данных мало: добавление репликаций тут ничего не даст. ${denom}.`;
      continue;
    }
    if (v.se === 0 || !Number.isFinite(v.se)) {
      v.text = `${v.metricLabel}: РАЗЛИЧИТЬ НЕЛЬЗЯ — разброс парных разностей НЕ ИЗМЕРЕН `
        + `(SE = ${Number.isFinite(v.se) ? '0' : 'NaN'} при R=${R}). Это «не измерено», а не «нулевая погрешность»: `
        + `${size}, но полуширина интервала неизвестна. Добавьте репликаций. ${denom}.`;
      continue;
    }
    if (v.verdict === 'indistinguishable') {
      v.text = `${v.metricLabel}: РАЗЛИЧИТЬ НЕЛЬЗЯ при R=${R}. ${size} — интервал накрывает ноль `
        + `(порог ${critAdj.toFixed(3)}·SE, поправка на ${comparisons} ${plural(comparisons, 'сравнение', 'сравнения', 'сравнений')}). `
        + (v.replicationsForEffect === Infinity
          ? 'Наблюдённая разница ровно ноль — различать нечего ни при каком R. '
          : `Чтобы увидеть эффект такого размера с мощностью ${(power * 100).toFixed(0)}%, нужно ≈${v.replicationsForEffect} `
            + `${plural(v.replicationsForEffect, 'репликация', 'репликации', 'репликаций')} `
            + `(сейчас ${R}, достигнутая мощность ${(v.achievedPower * 100).toFixed(0)}%). `)
        + `При нынешних ${R} различим эффект от ${num(v.mde)} ${v.unit}`
        + (Number.isFinite(v.mdeRel) ? ` (${relPct(v.mdeRel)} базы)` : '')
        + ` и больше. ${denom}.`;
      continue;
    }
    const dir = v.verdict === 'better' ? 'ЛУЧШЕ ЗНАЧИМО' : 'ХУЖЕ ЗНАЧИМО';
    v.text = `${v.metricLabel}: ${dir}. ${size} — интервал ноль не накрывает `
      + `(порог ${critAdj.toFixed(3)}·SE, поправка на ${comparisons} ${plural(comparisons, 'сравнение', 'сравнения', 'сравнений')}). `
      + `Эффект такого размера различим уже при R≈${v.replicationsForEffect}, прогнано ${R}. ${denom}.`;
  }

    /* ── cost of multiplicity ── */
  const findings = verdicts.filter((v) => v.verdict !== 'indistinguishable').length;
  const findingsUncorrected = verdicts.filter((v) => v.significantWithoutMultiplicity).length;
  const findingsIfMetricsIgnored = verdicts.filter(
    (v) => v.se > 0 && Math.abs(v.diff) > critScenariosOnly * v.se,
  ).length;
  const holmFindings = verdicts.filter((v) => v.holmRejects).length;
  const fwer = familywiseErrorRate(comparisons, alpha);

  const multiplicity: MetricFamilyMultiplicity = {
    scenariosCompared: kMinusOne,
    metricsCompared: M,
    comparisons,
    alpha,
    alphaAdjusted,
    fwerUncorrected: fwer,
    criticalPlain: critPlain,
    criticalAdjusted: critAdj,
    thresholdFactor: critAdj / critPlain,
    replicationFactor: (critAdj / critPlain) ** 2,
    findings,
    findingsIfMetricsIgnored,
    findingsUncorrected,
    holmFindings,
    note:
      `Семья сравнений: ${kMinusOne} ${plural(kMinusOne, 'вариант', 'варианта', 'вариантов')} × ${M} метрик = ${comparisons}. `
      + `Порог поднят с ${critPlain.toFixed(3)}·SE до ${critAdj.toFixed(3)}·SE (×${(critAdj / critPlain).toFixed(3)}), `
      + `то есть на тот же вывод нужно в ${((critAdj / critPlain) ** 2).toFixed(2)} раза больше репликаций. `
      + `Цена честная: без поправки вероятность хотя бы одной ложной находки была бы ${(fwer * 100).toFixed(1)}%, а не ${(alpha * 100).toFixed(0)}%. `
      + `Находок: с поправкой на семью ${findings}, с поправкой только на сценарии ${findingsIfMetricsIgnored}, без поправки ${findingsUncorrected}.`,
  };

    /* ── replication budget ── */
  const undecided = verdicts.filter((v) => v.verdict === 'indistinguishable');
  const finiteNeeds = undecided.filter((v) => Number.isFinite(v.replicationsForEffect));
  const hopeless = undecided.filter((v) => v.replicationsForEffect === Infinity)
    .map((v) => ({ scenarioId: v.bId, metric: v.metric }));
  const unmeasured = undecided.filter((v) => !Number.isFinite(v.replicationsForEffect) && v.replicationsForEffect !== Infinity)
    .map((v) => ({ scenarioId: v.bId, metric: v.metric }));
  const sortedNeeds = [...finiteNeeds].sort((a, b) => a.replicationsForEffect - b.replicationsForEffect);
  const lo = sortedNeeds[0] ?? null;
  const hi = sortedNeeds[sortedNeeds.length - 1] ?? null;

  const budget: ReplicationBudget = {
    forAny: lo ? lo.replicationsForEffect : null,
    forAnyOn: lo ? { scenarioId: lo.bId, metric: lo.metric } : null,
    forAll: hi ? hi.replicationsForEffect : null,
    forAllOn: hi ? { scenarioId: hi.bId, metric: hi.metric } : null,
    hopeless,
    unmeasured,
    text: lo && hi
      ? `Неразличённых сравнений ${undecided.length}. Ближайшее к порогу — «${lo.label}» по метрике «${lo.metricLabel}»: `
        + `нужно ≈${lo.replicationsForEffect} ${plural(lo.replicationsForEffect, 'репликация', 'репликации', 'репликаций')} вместо ${R}. `
        + `Чтобы закрыть ВСЕ неразличённые сравнения с ненулевой разницей, нужно ≈${hi.replicationsForEffect} `
        + `(упирается в «${hi.label}» по «${hi.metricLabel}»).`
        + (hopeless.length > 0 ? ` Ещё ${hopeless.length} с разницей ровно ноль — там различать нечего.` : '')
        + (unmeasured.length > 0 ? ` И ${unmeasured.length} с неизмеренным разбросом (SE не оценена).` : '')
      : undecided.length === 0
        ? 'Все сравнения различены при текущем R — добирать репликации не нужно.'
        : `Неразличённых сравнений ${undecided.length}, но ни по одному нельзя назвать бюджет: `
          + `${hopeless.length} с разницей ровно ноль, ${unmeasured.length} с неизмеренным разбросом.`,
  };

    /* ── agreement between metrics ── */
  /**
     * A metric on which NOT A SINGLE difference passed the threshold does not enter the rank
     * comparison: its order is set by noise, and "correlation with it" would measure the random
     * number generator. The same class of error as "the best of six".
   */
  const unsupported = SCENARIO_METRICS
    .filter((d) => !verdicts.some((v) => v.metric === d.id && v.verdict !== 'indistinguishable'))
    .map((d) => d.id);
  const agreement = metricAgreement(multi, unsupported);

    /* ── warnings ── */
  const warnings: ScenarioWarning[] = [];
  const lossBase = anyRun.scenarios.find((s) => s.id === baselineId)!.lossShare;
  for (const s of others) {
    const mine = verdicts.filter((v) => v.bId === s.id);
    const better = mine.filter((v) => v.verdict === 'better').map((v) => v.metricLabel);
    const worse = mine.filter((v) => v.verdict === 'worse').map((v) => v.metricLabel);
    if (better.length > 0 && worse.length > 0) {
      warnings.push({
        scenarioId: s.id,
        text: `«${s.label}» — это РАЗМЕН, а не улучшение: значимо лучше по «${better.join('», «')}» `
          + `и значимо хуже по «${worse.join('», «')}». Свести это в один балл нельзя без цен — их знает владелец процесса.`,
      });
    }
    if (s.lossShare > lossBase + 1e-9 && better.length > 0) {
      warnings.push({
        scenarioId: s.id,
        text: `«${s.label}» выигрывает при БОЛЬШЕЙ доле потерь (${(s.lossShare * 100).toFixed(1)}% против `
          + `${(lossBase * 100).toFixed(1)}% у базы) — часть улучшения куплена непринятым потоком.`,
      });
    }
  }
  if (R < 2) {
    warnings.push({
      scenarioId: baselineId,
      text: `При R=${R} парных разностей нет: SE не оценена ни по одной метрике. `
        + '«SE = 0» здесь означает «не измерено», а не «нулевая погрешность».',
    });
  }
  if (findingsUncorrected > findings) {
    warnings.push({
      scenarioId: baselineId,
      text: `Ловушка «хоть где-то значимо»: без поправки на семью «значимыми» выглядели бы `
        + `${findingsUncorrected} ${plural(findingsUncorrected, 'сравнение', 'сравнения', 'сравнений')} вместо ${findings}. `
        + `При ${comparisons} сравнениях хотя бы одна ложная находка случается в ${(fwer * 100).toFixed(1)}% наборов.`,
    });
  }
  if (agreement.conflicts.length > 0) {
    warnings.push({
      scenarioId: baselineId,
      text: `Метрики ранжируют сценарии ПРОТИВОПОЛОЖНО в ${agreement.conflicts.length} `
        + `${plural(agreement.conflicts.length, 'паре', 'парах', 'парах')}: `
        + agreement.conflicts
          .map((c) => `«${scenarioMetric(c.a).label}» ↔ «${scenarioMetric(c.b).label}» (ρ = ${c.rho.toFixed(2)})`)
          .join('; ')
        + '. Что лучше по одной оси, то хуже по другой — общего «лучше» здесь нет, выбор требует цен.',
    });
  }

    /* ── headline ── */
  const headline = findings > 0
    ? `Значимо: ${findings} из ${comparisons} ${plural(comparisons, 'сравнения', 'сравнений', 'сравнений')} «вариант × метрика» `
      + `(порог ${critAdj.toFixed(3)}·SE с поправкой на семью). `
      + (findingsUncorrected > findings
        ? `Без поправки их было бы ${findingsUncorrected} — разница и есть цена ловушки «хоть где-то значимо».`
        : 'Поправка ничего не отобрала: находки прошли бы и без неё.')
    : `Ни одно из ${comparisons} ${plural(comparisons, 'сравнения', 'сравнений', 'сравнений')} «вариант × метрика» не прошло порог `
      + `${critAdj.toFixed(3)}·SE: РАЗЛИЧИТЬ НЕЛЬЗЯ при R=${R}. `
      + (budget.forAny !== null
        ? `Ближайший ответ стоит ≈${budget.forAny} ${plural(budget.forAny, 'репликации', 'репликаций', 'репликаций')}.`
        : 'Наблюдённые разницы нулевые либо разброс не измерен — добавлять репликации бессмысленно, пока не изменится сеть.')
      + (findingsUncorrected > 0
        ? ` Без поправки на семью «значимыми» выглядели бы ${findingsUncorrected} — это и есть шум, принятый за эффект.`
        : '');

  const baseLabel = anyRun.scenarios.find((s) => s.id === baselineId)!.label;
  return {
    run: multi,
    baselineId,
    baselineLabel: baseLabel,
    R,
    alpha,
    power,
    verdicts,
    multiplicity,
    budget,
    agreement,
    skipped: anyRun.scenarios.filter((s) => s.issues.length > 0).map((s) => ({ id: s.id, issues: s.issues })),
    warnings,
    headline,
  };
}

/**
  * Agreement between metrics: rank correlation of "who is better" between pairs of metrics.
 *
  * This is where `spearman` from `@ops/analytic/stats` is used. Why rank and
  * not Pearson: the metrics are in DIFFERENT units (seconds, jobs, shares), and a linear
  * correlation between them is meaningless. The question is "do they order the scenarios
  * the same way", which is exactly a rank question.
 *
  * Two honest limits, both yielding NaN with a label rather than a number:
  *  • fewer than three scenarios — ρ on two points is always exactly ±1 regardless of
  *    the data; "full agreement" here would be an artefact of length, not a conclusion;
  *  • a metric with no spread across scenarios (e.g. no losses anywhere) has no
  *    rank. `spearman` returns 0 there — "no relation" — which reads
  *    as "the metrics argue". So such metrics are cut off BEFORE the call and
  *    listed in `flatMetrics`.
 */
export function metricAgreement(
  multi: ScenarioMultiRun,
  unsupported: readonly ScenarioMetricId[] = [],
): MetricAgreement {
  const anyRun = multi.byMetric.leadMean;
  const okIds = anyRun.scenarios.filter((s) => s.issues.length === 0 && s.perRep.length > 0).map((s) => s.id);
  const n = okIds.length;

    /** "higher is better" for all metrics: time is inverted, flow is not */
  const goodness = new Map<ScenarioMetricId, number[]>();
  const flat: ScenarioMetricId[] = [];
  const skipped: ScenarioMetricId[] = [];
  for (const def of SCENARIO_METRICS) {
    const run = multi.byMetric[def.id];
    const xs = okIds.map((id) => {
      const s = run.scenarios.find((x) => x.id === id)!;
      return def.lowerIsBetter ? -s.mean : s.mean;
    });
    if (xs.every((x) => x === xs[0])) flat.push(def.id);
    else if (unsupported.includes(def.id)) skipped.push(def.id);
    else goodness.set(def.id, xs);
  }

  if (n < 3) {
    return {
      scenarios: n,
      pairs: [],
      minRho: NaN,
      medianRho: NaN,
      conflicts: [],
      flatMetrics: flat,
      unsupportedMetrics: skipped,
      text: `Согласованность метрик НЕ ОПРЕДЕЛЕНА: сценариев ${n}, нужно ≥3. `
        + 'На двух точках ранговая корреляция всегда ровно ±1 — это свойство длины, а не данных, '
        + 'поэтому здесь NaN, а не «полное согласие».',
    };
  }

  const ids = [...goodness.keys()];
  const pairs: MetricAgreementPair[] = [];
  for (let i = 0; i < ids.length; i++) {
    for (let j = i + 1; j < ids.length; j++) {
      pairs.push({ a: ids[i]!, b: ids[j]!, rho: spearman(goodness.get(ids[i]!)!, goodness.get(ids[j]!)!) });
    }
  }
  const rhos = pairs.map((p) => p.rho).filter((r) => Number.isFinite(r)).sort((a, b) => a - b);
  const minRho = rhos.length > 0 ? rhos[0]! : NaN;
  const medianRho = rhos.length === 0
    ? NaN
    : rhos.length % 2 === 1
      ? rhos[(rhos.length - 1) / 2]!
      : (rhos[rhos.length / 2 - 1]! + rhos[rhos.length / 2]!) / 2;
  const conflicts = pairs.filter((p) => p.rho < 0);

  const flatNote = flat.length > 0
    ? ` Метрик без разброса по сценариям: ${flat.length} (${flat.map((f) => scenarioMetric(f).label).join(', ')}) — ранга у них нет, из сравнения исключены.`
    : '';
  const skipNote = skipped.length > 0
    ? ` Исключены как неподкреплённые: ${skipped.map((f) => scenarioMetric(f).label).join(', ')} — по ним ни одно различие не прошло порог, ранг был бы жеребьёвкой.`
    : '';
  const text = pairs.length === 0
    ? `Согласованность метрик НЕ ОПРЕДЕЛЕНА: метрик с подкреплённым порядком меньше двух.${flatNote}${skipNote}`
    : conflicts.length > 0
      ? `Метрики СПОРЯТ: ${conflicts.length} ${plural(conflicts.length, 'пара', 'пары', 'пар')} с отрицательной ранговой корреляцией `
        + `(медиана ρ = ${medianRho.toFixed(2)}, минимум ${minRho.toFixed(2)}). Единого «лучше» нет — выбор требует цен.${flatNote}${skipNote}`
      : `Метрики согласны: медиана ранговой корреляции ρ = ${medianRho.toFixed(2)}, минимум ${minRho.toFixed(2)} `
        + `по ${pairs.length} ${plural(pairs.length, 'паре', 'парам', 'парам')} метрик на ${n} сценариях.${flatNote}${skipNote}`;

  return { scenarios: n, pairs, minRho, medianRho, conflicts, flatMetrics: flat, unsupportedMetrics: skipped, text };
}

/** Single entry point for the UI: set + settings → verdict on each metric. */
export function multiMetricReport(
  scenarios: readonly ScenarioSpec[],
  cfg: ScenarioRunCfg,
  pre?: PrecomputedReps,
): MultiMetricReport {
  return compareAllMetrics(runScenarioSetAllMetrics(scenarios, cfg, pre), {
    ...(cfg.alpha !== undefined ? { alpha: cfg.alpha } : {}),
    ...(cfg.power !== undefined ? { power: cfg.power } : {}),
  });
}
