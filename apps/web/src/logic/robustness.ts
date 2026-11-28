/**
 * Robustness of the conclusion. Everything is computed by the engine on common
 * random numbers (CRN) and deterministic code: same seed → the same conclusion bit for bit. No LLM computes anything here.
 *
 *   • `verdictFlips`   — comparison verdict flip: which assumption, within ITS OWN range (the mark's min–max), changes
 *                        the verdict of the pair "variant vs base", at which bound, by how much, and where the threshold is (bisection on the verdict).
 *   • `inputSpread`    — input uncertainty: numbers with ranges are sampled jointly (nested Monte Carlo, not
 *                        linearization); the interval "from input" and "from randomness" are kept separate.
 *   • `compareRobustness` / `modelRobustness` — "the conclusion holds if X is within …; measure first: …" and the
 *                        "what to measure" list by value of information (the number's path is as in the package's `parameters[]`: export
 *                        for the Assembler).
 */
import { replicateReps } from './replicate-hook.js'; // CLI replication pool, same numbers
import { estimateEventCount, toNetworkCfg, validateSandbox, type SandboxNet } from './sandbox.js';
import { edgePathOf, isPresence, paramValue, sweepPlan, withParam } from './param-marks.js';
import { meaningOf, type MarkSource } from '../contract/migrate.js';
import { scenarioReport, materialVerdict, type CompareMetricId, type MaterialVerdict, type ScenarioReport, type ScenarioSpec } from './scenarios.js';
import { originPathOf, sensMetric, type SensMetricId, type TornadoReport } from './sensitivity.js';
import { money, type EconomicsSpec } from './economics.js';
import { markablePaths } from './assumptions.js';
import type { DecisionArtifact } from './decision.js';

/* ── common ───────────────────────────────────────────────────────────── */

/** How many numbers with a range the flip check covers (the rest are named in `notChecked`). */
export const FLIP_MAX_PARAMS = 8;
/**
 * Replications at range bounds, in the threshold bisection and for the "as is" run the bounds are
 * compared with — at most this many (the main comparison keeps its own R and its numbers are untouched). Private reference case: R = 200 → bounds
 * at 30, the flip check is several times faster and coarser (wider CI → "indistinguishable" more often). Replication seeds go by number: these 30 are the first
 * 30 replications of the main comparison.
 */
export const FLIP_EDGE_R = 30;
/**
 * Bound pairs — how many of the first numbers in the queue (less known and wider range come earlier) are combined pairwise:
 * 6 → 15 pairs; a pair has one corner "both bounds toward the flip" ("indistinguishable" has two: both sides).
 */
export const FLIP_PAIR_MAX_PARAMS = 6;
/** Input sets (all ranges at once) for the share where the verdict holds. */
export const VERDICT_SAMPLES = 16;
/**
 * Budget of joint checks — DES events (`estimateEventCount` over all scenarios of a corner/set at the bounds' R)
 * for bound pairs and input sets together. Deterministic (not time): same seed — same bytes. Measured on a large
 * model (private reference case, 14 steps, 15 ranges, R 200 → bounds 30): without a budget joint checks cost 100M events, +224 s on top of 239 s
 * for the rest of `ops compare` (7 min 43 s in total). 30M ≈ +70 s there (measured after: 311 s). If everything fits, the numbers are bit-identical
 * to the no-budget case: checked by a test on M/M/1 only (`robustness-budget.test.ts`). An ordinary model with ranges and bounds at
 * 30 (templates, private reference case) is estimated NOT to fit (65–400M) — truncation is the norm there.
 * Pairs take at most half (split evenly between variants), the rest goes to input sets. What did not fit is named
 * "not checked" in the output line (with the variant name), not dropped silently.
 */
export const JOINT_EVENT_BUDGET = 30_000_000;
/** Bisection steps for the flip threshold: the range narrows 2⁴ = 16 times. */
export const FLIP_BISECT_STEPS = 4;
/** Default number of input sets in the nested Monte Carlo. */
export const INPUT_SAMPLES = 16;
/** "The model conclusion holds" = the result within the ranges changes by no more than this share. */
export const HOLD_REL = 0.1;
/** Quantiles of the "from input" interval (90 %). */
export const INPUT_Q = [0.05, 0.95] as const;
/** z for the 90 % interval of the "from randomness" window (normal approximation). */
const Z90 = 1.6448536269514722;

/**
 * Source weight in the value of information: the less we know something, the more valuable it is to measure. Measured / log values are already measured (their
 * range is the measurement precision), document and interview are hearsay, "assumed", "expert", "not set" are assumptions.
 */
export const SOURCE_WEIGHT: Record<MarkSource, number> = {
  measurement: 0.25, log: 0.25, document: 0.75, interview: 0.75, expert: 1, assumed: 1, unset: 1,
};

const VERDICT_WORD: Record<MaterialVerdict, string> = { better: 'лучше', worse: 'хуже', indistinguishable: 'неразличимо', 'not-run': 'не посчитано', immaterial: 'не существенно' };
export const verdictWord = (v: MaterialVerdict): string => VERDICT_WORD[v];

/** A number in words: up to 4 significant digits, no float tail (deterministic). */
export function numWord(x: number): string {
  if (!Number.isFinite(x)) return '—';
  return String(Number(x.toPrecision(4)));
}

const isIntegerPath = (path: string): boolean => /\.servers$/.test(path);
const near = (a: number, b: number): boolean => Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));
const mean = (xs: readonly number[]): number => (xs.length === 0 ? NaN : xs.reduce((a, b) => a + b, 0) / xs.length);
const sdOf = (xs: readonly number[]): number => {
  if (xs.length < 2) return NaN;
  const m = mean(xs);
  return Math.sqrt(xs.reduce((a, x) => a + (x - m) ** 2, 0) / (xs.length - 1));
};
/** Type 7 quantile (the R/NumPy default). */
export function quantile(xs: readonly number[], q: number): number {
  const s = [...xs].sort((a, b) => a - b);
  if (s.length === 0) return NaN;
  const h = (s.length - 1) * q;
  const lo = Math.floor(h);
  const hi = Math.ceil(h);
  return s[lo]! + (h - lo) * (s[hi]! - s[lo]!);
}

/** The source of a number as the package sees it (`parameters[].source`). */
export function sourceOf(net: SandboxNet, path: string): MarkSource {
  return meaningOf(net, path).source;
}

/** Numbers with a range (min < max) that the sweep can put at a bound — the same selection as `sweepPlan`. */
interface RangedNumber { path: string; base: number; lo: number; hi: number; source: MarkSource }
function rangedNumbers(net: SandboxNet, refused: Array<{ path: string; why: string }>): RangedNumber[] {
  const why: string[] = [];
  const plan = sweepPlan(net, why);
  // sweepPlan returns reasons as strings; the path is named at the start or inside — matched by occurrence
  for (const [path, m] of Object.entries(net.params ?? {})) {
    if (m.lo === undefined || m.hi === undefined) continue;
    if (plan.some((p) => p.path === path)) continue;
    const w = why.find((x) => x.includes(path));
    if (w !== undefined) refused.push({ path, why: w });
  }
  return plan
    .filter((p) => p.lo.value < p.hi.value)
    .map((p) => ({ path: p.path, base: p.base, lo: p.lo.value, hi: p.hi.value, source: sourceOf(net, p.path) }));
}

/** Check queue: weak sources first, then the wider range (relative to the number), the path breaks ties. */
function byPriority(a: RangedNumber, b: RangedNumber): number {
  const w = SOURCE_WEIGHT[b.source] - SOURCE_WEIGHT[a.source];
  if (w !== 0) return w;
  const rel = (x: RangedNumber): number => (x.hi - x.lo) / Math.max(Math.abs(x.base), 1e-12);
  const r = rel(b) - rel(a);
  if (r !== 0) return r;
  return a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
}

/* ── 3.2 verdict flip ─────────────────────────────────────────────────── */

export interface FlipCfg {
  seed: number;
  R: number;
  warmup: number;
  horizon: number;
  metric: CompareMetricId;
  economics?: EconomicsSpec;
  /** limit of numbers; default `FLIP_MAX_PARAMS` */
  maxParams?: number;
  /** replications at the bounds (and for their "as is" run); default `FLIP_EDGE_R`, never more than `R` */
  edgeR?: number;
  /** event budget for recomputations — the same as for the main comparison (`ScenarioRunCfg.eventBudget`) */
  eventBudget?: number;
  /**
   * materiality threshold, % of the base mean — the bounds' verdict is the one compare prints (`materialVerdict`);
   * without the field — the engine's statistical verdict
   */
  minEffectPct?: number;
  /**
   * the report of the main comparison at `R` (the same `scenarioReport` the user sees) —
   * the "as is" verdict at `edgeR` is checked against it; without the field — computed anew
   */
  main?: ScenarioReport;
  /**
   * joint assumptions — bound pairs and the share of input sets (all ranges at once) where the verdict holds; default — yes.
   * false — one assumption at a time only
   */
  joint?: boolean;
  /** input sets; default `VERDICT_SAMPLES` */
  samples?: number;
  /** event budget for joint checks; default `JOINT_EVENT_BUDGET`, `Infinity` — no budget */
  jointEventBudget?: number;
  /**
   * also check numbers WITH A RANGE that the base does not have (introduced by the variant — e.g. agent numbers from
   * `ops agent-step --variant-out`): the bound is applied to that variant only, the base and the others stay as is; they do not
   * take part in joint checks. Without the field — as before (base numbers only).
   */
  variantNumbers?: boolean;
}

/** Two assumptions at their bounds together flip the verdict although neither does alone */
export interface PairFlip {
  paths: [string, string];
  /** values of the numbers in the base at this corner (range bounds) */
  values: [number, number];
  variantId: string;
  variantLabel: string;
  nominal: MaterialVerdict;
  verdict: MaterialVerdict;
  /** paired difference "variant − base" at the corner */
  diff: number;
}

/** Verdict of a pair with all ranges at once — the share of input sets where it is the same as "as is" */
export interface VerdictShare {
  variantId: string;
  variantLabel: string;
  nominal: MaterialVerdict;
  /** sets sampled / computed (those failing network validation are not counted) / with the unchanged verdict */
  samples: number;
  valid: number;
  held: number;
  /** held / valid; NaN — none computed */
  share: number;
  /** how many sets gave which verdict */
  verdicts: Partial<Record<MaterialVerdict, number>>;
}

export interface FlipEdge {
  side: 'lo' | 'hi';
  /** value of the number in the base at this bound */
  value: number;
  verdict: MaterialVerdict;
  /** paired difference "variant − base" at the bound (metric units) */
  diff: number;
  flips: boolean;
}

export interface FlipCheck {
  path: string;
  variantId: string;
  variantLabel: string;
  source: MarkSource;
  base: number;
  lo: number;
  hi: number;
  nominal: { verdict: MaterialVerdict; diff: number };
  edges: FlipEdge[];
  flips: boolean;
  /**
   * Flip threshold (bisection on the verdict between the number and the bound where the verdict changed): `holdsUpTo` — the last
   * checked value with the unchanged verdict, `flipsAt` — the first with a different one; the flip lies between them.
   * null — no flip (or none at this bound).
   */
  threshold: { side: 'lo' | 'hi'; holdsUpTo: number; flipsAt: number; verdictBeyond: MaterialVerdict } | null;
  /** share of the way from the number to the bound over which the verdict still holds (0…1); smaller — more fragile; null — no flip */
  fragility: number | null;
  /** the variant moved this number itself — the assumption is carried over relatively (×ratio for fractional, +difference for integers) */
  relative?: true;
  /** the number is absent from the base — the variant introduced it, the bound is applied to it only */
  variantOnly?: true;
}

export interface FlipReport {
  metric: CompareMetricId;
  /** replications the bounds were checked on (≤ `fullR`) */
  R: number;
  /** replications of the main comparison (`FlipCfg.R`); greater than `R` — the bounds were checked more coarsely, and the output says so */
  fullR?: number;
  /**
   * at this many replications the "as is" verdict did not match the main comparison — so the bounds
   * were checked on all `fullR` replications (`R = fullR`); without the field — it matched (or the bounds are at full R anyway)
   */
  edgeMismatchR?: number;
  seed: number;
  checks: FlipCheck[];
  /** numbers with a range that could not be checked or were not reached in the queue — with the reason */
  notChecked: Array<{ path: string; why: string }>;
  /** bound pairs — how many corners were computed and which flip the verdict (only with `joint`, from two numbers up) */
  pairs?: { checked: number; flips: PairFlip[]; /** corners not computed — event budget of joint checks */ skipped?: number;
    /** the same skips per variant (each has its own share of the pair budget) */ skippedBy?: Array<{ variantId: string; variantLabel: string; skipped: number }> };
  /** all ranges at once — the share of input sets where the verdict holds (only with `joint`) */
  input?: { samples: number; params: string[]; method: string; byVariant: VerdictShare[]; /** sets planned (more than `samples` — the budget cut in) */ planned?: number };
  /** joint checks hit the event budget (`JOINT_EVENT_BUDGET`): budget and spent; without the field — computed in full */
  jointBudget?: { events: number; spent: number };
}

/** A variant's number at a base "bound": the same number — the bound itself; the variant moved it — relatively (×ratio / +difference for integers). */
export function applyEdge(specNet: SandboxNet, baseNet: SandboxNet, path: string, v: number): SandboxNet {
  const b0 = paramValue(baseNet, path)!;
  const c = paramValue(specNet, path);
  if (c === undefined) return specNet;
  if (near(c, b0)) return withParam(specNet, path, v);
  let t = isIntegerPath(path) ? c + (v - b0) : b0 !== 0 ? c * (v / b0) : c + (v - b0);
  if (isIntegerPath(path)) t = Math.max(1, Math.round(t));
  // the variant raised presence — the relative bound exceeds 1 (the probability of "being there");
  // clamp at 1 (the person is always there), otherwise withParam threw and the number went to "not checked"
  if (isPresence(path)) t = Math.min(1, t);
  // same for a transition share (`S1.to.S2`) — the variant raised the share, the relative bound is > 1; clamp at 1
  // (the relative bound never goes below 0: c·v/b0 and c + v − b0 at b0 = 0 are both ≥ 0)
  if (edgePathOf(path) !== null) t = Math.min(1, t);
  return withParam(specNet, path, t);
}

/**
 * Comparison verdict flip. The base is `specs[0]` (with `baseline`). The nominal is recomputed by the same `scenarioReport` on
 * the same R and seed as the bounds: verdicts are exactly comparable (common random numbers, same replications).
 */
export function verdictFlips(specs: readonly ScenarioSpec[], cfg: FlipCfg): FlipReport {
  const base = specs.find((s) => s.baseline === true) ?? specs[0]!;
  const edgeR = Math.min(cfg.R, Math.max(2, Math.trunc(cfg.edgeR ?? FLIP_EDGE_R)));
  const runCfgAt = (R: number) => ({ seed: cfg.seed, R, warmup: cfg.warmup, horizon: cfg.horizon, metric: cfg.metric, ...(cfg.economics !== undefined ? { economics: cfg.economics } : {}), ...(cfg.eventBudget !== undefined ? { eventBudget: cfg.eventBudget } : {}) });
  const notChecked: FlipReport['notChecked'] = [];
  const all = rangedNumbers(base.net, notChecked).sort(byPriority);
  const cap = cfg.maxParams ?? FLIP_MAX_PARAMS;
  for (const x of all.slice(cap)) notChecked.push({ path: x.path, why: `лимит ${cap} чисел: проверены слабее известные и с более широкой вилкой` });
  const queue = all.slice(0, cap);
  const rowOf = (r: ScenarioReport, id: string) => r.rows.find((x) => x.id === id)!;
  // the verdict uses the same threshold compare prints (the base is the base mean of THIS run: at a bound it has its own)
  const verdictOf = (r: ScenarioReport, id: string): MaterialVerdict => {
    const row = rowOf(r, id);
    return cfg.minEffectPct === undefined ? row.verdict : materialVerdict(row.verdict, row.diff, rowOf(r, base.id).mean, cfg.minEffectPct).verdict;
  };
  const others = specs.filter((s) => s.id !== base.id);
  // "as is" at edgeR replications may give a different verdict than the main comparison at R —
  // then "holds" would speak about a verdict the user never saw. In that case the bounds run at full R
  // numbers with a range that are not among the base's ranges (introduced by the variant) — the bound goes to that variant only. They are collected
  // BEFORE "as is": a base without ranges also goes through this check (otherwise the verdict at edgeR might not match the main one)
  const basePaths = new Set(all.map((x) => x.path));
  const variantOwn = new Map<string, RangedNumber[]>();
  if (cfg.variantNumbers === true) {
    for (const s of others) {
      const refusedHere: Array<{ path: string; why: string }> = [];
      const own: RangedNumber[] = [];
      for (const x of rangedNumbers(s.net, refusedHere).filter((y) => !basePaths.has(y.path)).sort(byPriority)) {
        // a range that does not contain the variant's number (the mark was copied but the variant shifted the number) — the bound would be false
        if (x.base < x.lo || x.base > x.hi) notChecked.push({ path: x.path, why: `вариант «${s.label}»: число ${x.base} вне своей вилки ${x.lo}..${x.hi} — вилка не про это число, край не ставится` });
        else own.push(x);
      }
      for (const r of refusedHere) if (!basePaths.has(r.path) && !notChecked.some((z) => z.path === r.path)) notChecked.push({ path: r.path, why: `вариант «${s.label}»: ${r.why}` });
      if (own.length > 0) variantOwn.set(s.id, own);
    }
  }
  let R = edgeR;
  let nominal = queue.length === 0 && variantOwn.size === 0 ? null : scenarioReport(specs, runCfgAt(edgeR)); // + the variant's own numbers
  let edgeMismatchR: number | undefined;
  if (nominal !== null && edgeR < cfg.R) {
    const main = cfg.main ?? scenarioReport(specs, runCfgAt(cfg.R));
    if (others.some((s) => verdictOf(nominal!, s.id) !== verdictOf(main, s.id))) {
      edgeMismatchR = edgeR;
      R = cfg.R;
      nominal = cfg.main ?? main;
    }
  }
  const runCfg = runCfgAt(R);
  const report = (ss: readonly ScenarioSpec[]): ScenarioReport => scenarioReport(ss, runCfg);
  const checks: FlipCheck[] = [];
  // bounds of every checked number — for the pairs
  const edgesOf = new Map<string, Array<{ side: 'lo' | 'hi'; value: number; rep: ScenarioReport }>>();
  for (const x of queue) {
    const cache = new Map<number, ScenarioReport>();
    // a variant that moved this number itself gets the assumption relatively (`applyEdge`) — the check says so
    const relative = new Set(others.filter((s) => { const c = paramValue(s.net, x.path); return c !== undefined && !near(c, x.base); }).map((s) => s.id));
    let failed: string | null = null;
    const at = (v: number): ScenarioReport | null => {
      const hit = cache.get(v);
      if (hit !== undefined) return hit;
      try {
        const ss = specs.map((s) => (s.id === base.id ? { ...s, net: withParam(s.net, x.path, v) } : { ...s, net: applyEdge(s.net, base.net, x.path, v) }));
        const r = report(ss);
        cache.set(v, r);
        return r;
      } catch (e) {
        failed = e instanceof Error ? e.message : String(e);
        return null;
      }
    };
    const edgeRuns = (['lo', 'hi'] as const).map((side) => ({ side, value: side === 'lo' ? x.lo : x.hi }))
      .filter((e) => !near(e.value, x.base))
      .map((e) => ({ ...e, rep: at(e.value) }));
    if (failed !== null || edgeRuns.some((e) => e.rep === null)) {
      notChecked.push({ path: x.path, why: `край вилки не поставить: ${failed ?? '—'}` });
      continue;
    }
    if (edgeRuns.length === 0) {
      notChecked.push({ path: x.path, why: 'вилка совпала с числом — двигать некуда' });
      continue;
    }
    edgesOf.set(x.path, edgeRuns.map((e) => ({ side: e.side, value: e.value, rep: e.rep! })));
    for (const s of others) {
      const nom = rowOf(nominal!, s.id);
      const nomV = verdictOf(nominal!, s.id);
      const edges: FlipEdge[] = edgeRuns.map((e) => {
        const r = rowOf(e.rep!, s.id);
        const v = verdictOf(e.rep!, s.id);
        const counted = v !== 'not-run' && nomV !== 'not-run';
        return { side: e.side, value: e.value, verdict: v, diff: r.diff, flips: counted && v !== nomV };
      });
      // the threshold is at the bound nearest to the number where the verdict changed (that one is more fragile); on a tie — the lower
      let threshold: FlipCheck['threshold'] = null;
      let fragility: number | null = null;
      for (const e of edges.filter((d) => d.flips)) {
        let a = x.base;
        let b = e.value;
        let beyond = e.verdict;
        for (let k = 0; k < FLIP_BISECT_STEPS; k++) {
          let m = (a + b) / 2;
          if (isIntegerPath(x.path)) m = Math.round(m);
          if (near(m, a) || near(m, b)) break;
          const r = at(m);
          if (r === null) break;
          const v = verdictOf(r, s.id);
          if (v === nomV) a = m; else { b = m; beyond = v; }
        }
        const f = Math.abs(a - x.base) / Math.abs(e.value - x.base);
        if (fragility === null || f < fragility) {
          fragility = f;
          threshold = { side: e.side, holdsUpTo: a, flipsAt: b, verdictBeyond: beyond };
        }
      }
      checks.push({
        path: x.path, variantId: s.id, variantLabel: s.label, source: x.source, base: x.base, lo: x.lo, hi: x.hi,
        nominal: { verdict: nomV, diff: nom.diff }, edges, flips: edges.some((d) => d.flips), threshold, fragility,
        ...(relative.has(s.id) ? { relative: true as const } : {}),
      });
    }
  }
  const hadNominal = queue.length > 0; // joint checks — over base numbers only, as before
  if (variantOwn.size > 0 && nominal !== null) {
    for (const s of others) {
      const own = variantOwn.get(s.id);
      if (own === undefined) continue;
      const nomRow = rowOf(nominal, s.id);
      const nomV = verdictOf(nominal, s.id);
      for (const x of own) {
        let failed: string | null = null;
        const cache = new Map<number, ScenarioReport>();
        const at = (v: number): ScenarioReport | null => {
          const hit = cache.get(v);
          if (hit !== undefined) return hit;
          try {
            const r = report(specs.map((z) => (z.id === s.id ? { ...z, net: withParam(z.net, x.path, v) } : z)));
            cache.set(v, r);
            return r;
          } catch (e) { failed = e instanceof Error ? e.message : String(e); return null; }
        };
        const runs = (['lo', 'hi'] as const).map((side) => ({ side, value: side === 'lo' ? x.lo : x.hi })).filter((e) => !near(e.value, x.base)).map((e) => ({ ...e, rep: at(e.value) }));
        if (failed !== null || runs.some((e) => e.rep === null)) { notChecked.push({ path: x.path, why: `вариант «${s.label}»: край вилки не поставить: ${failed ?? '—'}` }); continue; }
        if (runs.length === 0) { notChecked.push({ path: x.path, why: `вариант «${s.label}»: вилка совпала с числом — двигать некуда` }); continue; }
        const edges: FlipEdge[] = runs.map((e) => {
          const v = verdictOf(e.rep!, s.id);
          return { side: e.side, value: e.value, verdict: v, diff: rowOf(e.rep!, s.id).diff, flips: v !== 'not-run' && nomV !== 'not-run' && v !== nomV };
        });
        let threshold: FlipCheck['threshold'] = null;
        let fragility: number | null = null;
        for (const e of edges.filter((d) => d.flips)) {
          let a = x.base; let b = e.value; let beyond = e.verdict;
          for (let k = 0; k < FLIP_BISECT_STEPS; k++) {
            let m = (a + b) / 2;
            if (isIntegerPath(x.path)) m = Math.round(m);
            if (near(m, a) || near(m, b)) break;
            const r = at(m);
            if (r === null) break;
            const v = verdictOf(r, s.id);
            if (v === nomV) a = m; else { b = m; beyond = v; }
          }
          const f = Math.abs(a - x.base) / Math.abs(e.value - x.base);
          if (fragility === null || f < fragility) { fragility = f; threshold = { side: e.side, holdsUpTo: a, flipsAt: b, verdictBeyond: beyond }; }
        }
        checks.push({
          path: x.path, variantId: s.id, variantLabel: s.label, source: x.source, base: x.base, lo: x.lo, hi: x.hi,
          nominal: { verdict: nomV, diff: nomRow.diff }, edges, flips: edges.some((d) => d.flips), threshold, fragility, variantOnly: true,
        });
      }
    }
  }
  const joint = cfg.joint !== false && hadNominal && nominal !== null
    ? jointChecks(specs, base, others, all, queue, edgesOf, checks, (r, id) => verdictOf(r, id), (id) => verdictOf(nominal!, id), report, cfg, R)
    : null;
  return {
    metric: cfg.metric, R, fullR: cfg.R, seed: cfg.seed, checks, notChecked, ...(edgeMismatchR !== undefined ? { edgeMismatchR } : {}),
    ...(joint?.pairs !== undefined ? { pairs: joint.pairs } : {}), ...(joint !== null ? { input: joint.input } : {}),
    ...(joint?.budget !== undefined ? { jointBudget: joint.budget } : {}),
  };
}

/** The network of every scenario with base numbers `vals` (the base — as is, a variant — `applyEdge`: what it moved is relative). */
export function specsAt(specs: readonly ScenarioSpec[], base: ScenarioSpec, vals: ReadonlyArray<readonly [string, number]>): ScenarioSpec[] {
  return specs.map((s) => {
    let n = s.net;
    for (const [path, v] of vals) n = s.id === base.id ? withParam(n, path, v) : applyEdge(n, base.net, path, v);
    return { ...s, net: n };
  });
}

/**
 * Joint assumptions. (1) Bound pairs: the first `FLIP_PAIR_MAX_PARAMS` numbers of the queue pairwise, only those that
 * alone do not flip the verdict of the pair "variant vs base"; the corner — each number at the bound that moves the
 * difference more toward the flip ("better"/"worse" — toward zero and past it; "indistinguishable"/"not material" — away from zero, both sides).
 * (2) All ranges at once: `samples` input sets (triangular min/likely/max, as in `inputSpread`; the seed is the comparison's),
 * on the same replications as the bounds — the share of sets with the unchanged verdict. Same seed — same bytes.
 */
function jointChecks(
  specs: readonly ScenarioSpec[], base: ScenarioSpec, others: readonly ScenarioSpec[], all: readonly RangedNumber[], queue: readonly RangedNumber[],
  edgesOf: ReadonlyMap<string, Array<{ side: 'lo' | 'hi'; value: number; rep: ScenarioReport }>>, checks: readonly FlipCheck[],
  verdictOf: (r: ScenarioReport, id: string) => MaterialVerdict, nominalOf: (id: string) => MaterialVerdict,
  report: (ss: readonly ScenarioSpec[]) => ScenarioReport, cfg: FlipCfg, R: number,
): { pairs?: NonNullable<FlipReport['pairs']>; input: NonNullable<FlipReport['input']>; budget?: NonNullable<FlipReport['jointBudget']> } {
  const rowDiff = (r: ScenarioReport, id: string): number => r.rows.find((x) => x.id === id)!.diff;
  // event budget for joint checks (pairs — up to half, the rest goes to input sets); cost is estimated before the run
  const budget = cfg.jointEventBudget ?? JOINT_EVENT_BUDGET;
  let spent = 0;
  let cut = false;
  const costOf = (ss: readonly ScenarioSpec[]): number => ss.reduce((t, x) => t + estimateEventCount(x.net, cfg.horizon, R), 0);
  const cache = new Map<string, ScenarioReport | null>();
  // room — how many more events may be spent on this corner; a corner computed earlier (cache) is free and not "skipped"
  const at = (vals: ReadonlyArray<readonly [string, number]>, room: number): ScenarioReport | null | 'budget' => {
    const key = vals.map(([p, v]) => `${p}=${v}`).join('|');
    if (cache.has(key)) return cache.get(key)!;
    let r: ScenarioReport | null = null;
    try {
      const ss = specsAt(specs, base, vals);
      const c = costOf(ss);
      if (c > room) return 'budget';
      spent += c;
      r = report(ss);
    } catch { r = null; }
    cache.set(key, r);
    return r;
  };
  /* ── bound pairs ── */
  const cand = queue.filter((x) => edgesOf.has(x.path)).slice(0, FLIP_PAIR_MAX_PARAMS);
  let pairs: NonNullable<FlipReport['pairs']> | undefined;
  if (cand.length >= 2) {
    const flips: PairFlip[] = [];
    let checkedN = 0;
    let skipped = 0;
    const skippedBy: Array<{ variantId: string; variantLabel: string; skipped: number }> = [];
    // the pair budget (half) is split evenly between variants; what a variant leaves unused passes to the next ones
    // (share = remainder / remaining variants), instead of "the first variant takes it all"
    const pairCap = budget / 2;
    const live = others.filter((s) => nominalOf(s.id) !== 'not-run');
    let pairSpent = 0;
    for (const [vi, s] of live.entries()) {
      const nomV = nominalOf(s.id);
      const share = (pairCap - pairSpent) / (live.length - vi);
      const startSpent = spent;
      let vSkipped = 0;
      let pairsCut = false;
      const alone = new Set(checks.filter((c) => c.variantId === s.id && c.flips).map((c) => c.path));
      const xs = cand.filter((x) => !alone.has(x.path));
      // direction toward the flip: "better"/"worse" — the difference toward zero (sign of the nominal), otherwise — away from zero both ways
      const nomDiff = checks.find((c) => c.variantId === s.id)?.nominal.diff ?? NaN;
      const dirs: number[] = nomV === 'better' || nomV === 'worse' ? [Number.isFinite(nomDiff) && nomDiff < 0 ? 1 : -1] : [1, -1];
      for (let i = 0; i < xs.length; i++) {
        for (let j = i + 1; j < xs.length; j++) {
          const seen = new Set<string>();
          for (const d of dirs) {
            const pick = (x: RangedNumber) => [...edgesOf.get(x.path)!].sort((a, b) => d * (rowDiff(b.rep, s.id) - rowDiff(a.rep, s.id)) || (a.side < b.side ? -1 : 1))[0]!;
            const ea = pick(xs[i]!);
            const eb = pick(xs[j]!);
            const key = `${ea.value}|${eb.value}`;
            if (seen.has(key)) continue;
            seen.add(key);
            // once a variant has used up its share — only corners from the cache (computed by another variant), no new ones
            const r = at([[xs[i]!.path, ea.value], [xs[j]!.path, eb.value]], pairsCut ? -1 : share - (spent - startSpent));
            if (r === 'budget') { pairsCut = true; vSkipped++; continue; }
            if (r === null) continue;
            checkedN++;
            const v = verdictOf(r, s.id);
            if (v !== 'not-run' && v !== nomV) {
              flips.push({ paths: [xs[i]!.path, xs[j]!.path], values: [ea.value, eb.value], variantId: s.id, variantLabel: s.label, nominal: nomV, verdict: v, diff: rowDiff(r, s.id) });
            }
          }
        }
      }
      pairSpent += spent - startSpent;
      skipped += vSkipped;
      if (vSkipped > 0) skippedBy.push({ variantId: s.id, variantLabel: s.label, skipped: vSkipped });
    }
    pairs = { checked: checkedN, flips, ...(skipped > 0 ? { skipped, skippedBy } : {}) };
    if (skipped > 0) cut = true;
  }
  /* ── all ranges at once ── */
  const nums = [...all].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
    .filter((x) => !isIntegerPath(x.path) || Math.floor(x.hi) >= Math.max(1, Math.ceil(x.lo)));
  const N = Math.max(2, Math.trunc(cfg.samples ?? VERDICT_SAMPLES));
  const u = rng(cfg.seed);
  const tally = new Map<string, { valid: number; held: number; verdicts: Partial<Record<MaterialVerdict, number>> }>(others.map((s) => [s.id, { valid: 0, held: 0, verdicts: {} }]));
  let drawn = 0;
  for (let k = 0; k < N && nums.length > 0; k++) {
    const vals: Array<[string, number]> = nums.map((x) => {
      let v = triangular(u(), x.lo, x.base, x.hi);
      if (isIntegerPath(x.path)) v = Math.min(Math.floor(x.hi), Math.max(Math.max(1, Math.ceil(x.lo)), Math.round(v)));
      return [x.path, v];
    });
    let r: ScenarioReport | null = null;
    let over = false;
    try {
      const ss = specsAt(specs, base, vals);
      if (!ss.some((x) => validateSandbox(x.net, { horizon: cfg.horizon, replications: 1 }).some((i) => i.severity === 'error'))) {
        const c = costOf(ss);
        if (spent + c > budget) over = true;
        else { spent += c; r = report(ss); }
      }
    } catch { r = null; }
    if (over) { cut = true; break; }
    drawn++;
    if (r === null) continue;
    for (const s of others) {
      const v = verdictOf(r, s.id);
      if (v === 'not-run') continue;
      const t = tally.get(s.id)!;
      t.valid++;
      t.verdicts[v] = (t.verdicts[v] ?? 0) + 1;
      if (v === nominalOf(s.id)) t.held++;
    }
  }
  const byVariant: VerdictShare[] = others.map((s) => {
    const t = tally.get(s.id)!;
    return { variantId: s.id, variantLabel: s.label, nominal: nominalOf(s.id), samples: nums.length === 0 ? 0 : drawn, valid: t.valid, held: t.held, share: t.valid > 0 ? t.held / t.valid : NaN, verdicts: t.verdicts };
  });
  return {
    ...(pairs !== undefined ? { pairs } : {}),
    input: {
      samples: nums.length === 0 ? 0 : drawn, params: nums.map((x) => x.path), byVariant,
      ...(nums.length > 0 && drawn < N ? { planned: N } : {}),
      method: `все вилки сразу: ${drawn < N && nums.length > 0 ? `${drawn} из ${N} (бюджет событий сочетаний)` : N} наборов входа (треугольное мин/вероятное/макс, целые — внутрь вилки; вариант, двинувший число, — относительно), на тех же повторах, что края; доля наборов с вердиктом «как есть»`,
    },
    ...(cut ? { budget: { events: budget, spent } } : {}),
  };
}

/* ── 3.3 input uncertainty ────────────────────────────────────────────── */

export interface InputSpreadCfg {
  seed: number;
  R: number;
  warmup: number;
  horizon: number;
  metric: SensMetricId;
  /** input sets; default `INPUT_SAMPLES` */
  samples?: number;
}

export interface InputSpread {
  metric: SensMetricId;
  metricLabel: string;
  samples: number;
  R: number;
  seed: number;
  /** numbers sampled from ranges (mark paths) */
  params: string[];
  /** the result at the nominal (all numbers as in the model) and the SE of its mean */
  base: number;
  baseSe: number;
  /** spread FROM INPUT: 5–95 % of the means across sets (common seeds — run noise is shared by all sets) */
  fromInput: { lo: number; hi: number; sd: number };
  /** spread FROM RANDOMNESS: one run window at the nominal, ±1.645·sd of replications (90 %) */
  fromNoise: { lo: number; hi: number; sd: number };
  /** input share in the variance of a single-window result: sdIn² / (sdIn² + sdNoise²) */
  inputShare: number;
  /** means across sets — in sampling order (raw data; determined by the seed) */
  perSample: number[];
  /** sets that failed network validation or produced no number */
  skipped: number;
  method: string;
}

/** mulberry32 — a small seeded PRNG: input sampling is deterministic and does not touch the engine's streams. */
export function rng(seed: number): () => number {
  let a = (Math.imul(seed >>> 0, 2654435761) ^ 0x5bd1e995) >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Triangular (min / likely / max); a likely value outside the range is clamped to the bound. */
export function triangular(u: number, lo: number, likely: number, hi: number): number {
  const c = Math.min(hi, Math.max(lo, likely));
  const w = hi - lo;
  if (!(w > 0)) return lo;
  const fc = (c - lo) / w;
  return u < fc ? lo + Math.sqrt(u * w * (c - lo)) : hi - Math.sqrt((1 - u) * w * (hi - c));
}

/**
 * Nested Monte Carlo: N sets of numbers from the ranges, each with R replications on COMMON seeds (like the base). No ranges —
 * `null` and a reason. There is no linearization: near saturation (ρ → 1 at a bound) the input interval is asymmetric exactly as in the engine.
 */
export function inputSpread(net: SandboxNet, cfg: InputSpreadCfg): { spread: InputSpread | null; why?: string; notUsed: Array<{ path: string; why: string }> } {
  const notUsed: Array<{ path: string; why: string }> = [];
  const nums = rangedNumbers(net, notUsed).sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  // for integers — only integers inside the range; none — the number is not sampled
  const usable = nums.filter((x) => !isIntegerPath(x.path) || Math.floor(x.hi) >= Math.max(1, Math.ceil(x.lo)));
  for (const x of nums) if (!usable.includes(x)) notUsed.push({ path: x.path, why: 'в вилке нет ни одного целого — не разыгрывается' });
  if (usable.length === 0) return { spread: null, why: 'у чисел модели нет вилок (мин–макс) — разыгрывать вход нечем', notUsed };
  const metric = sensMetric(cfg.metric);
  const run = (n: SandboxNet): number[] => replicateReps(toNetworkCfg(n), { seed: cfg.seed, R: cfg.R, warmup: cfg.warmup, horizon: cfg.horizon }).map(metric.pick);
  const basePer = run(net);
  const N = Math.max(2, Math.trunc(cfg.samples ?? INPUT_SAMPLES));
  const u = rng(cfg.seed);
  const perSample: number[] = [];
  let skipped = 0;
  for (let k = 0; k < N; k++) {
    let n = net;
    for (const x of usable) {
      const r = u();
      let v = triangular(r, x.lo, x.base, x.hi);
      if (isIntegerPath(x.path)) v = Math.min(Math.floor(x.hi), Math.max(Math.max(1, Math.ceil(x.lo)), Math.round(v)));
      try { n = withParam(n, x.path, v); } catch { /* число не ставится в этом сочетании — остаётся прежним */ }
    }
    if (validateSandbox(n, { horizon: cfg.horizon, replications: cfg.R }).some((i) => i.severity === 'error')) { skipped++; continue; }
    const m = mean(run(n));
    if (Number.isFinite(m)) perSample.push(m); else skipped++;
  }
  const b = mean(basePer);
  const sdN = sdOf(basePer);
  const sdI = sdOf(perSample);
  const inputShare = Number.isFinite(sdI) && Number.isFinite(sdN) && sdI ** 2 + sdN ** 2 > 0 ? sdI ** 2 / (sdI ** 2 + sdN ** 2) : NaN;
  return {
    spread: {
      metric: cfg.metric, metricLabel: metric.label, samples: N, R: cfg.R, seed: cfg.seed,
      params: usable.map((x) => x.path),
      base: b, baseSe: Number.isFinite(sdN) ? sdN / Math.sqrt(basePer.length) : NaN,
      fromInput: { lo: quantile(perSample, INPUT_Q[0]), hi: quantile(perSample, INPUT_Q[1]), sd: sdI },
      fromNoise: { lo: b - Z90 * sdN, hi: b + Z90 * sdN, sd: sdN },
      inputShare, perSample, skipped,
      method: `вложенный Монте-Карло: ${N} наборов из вилок (треугольное мин/вероятное/макс, целые — внутрь вилки) × ${cfg.R} повторов на общих сидах; вход — 5–95 % средних по наборам, случайность — окно на номинале ±1,645·sd`,
    },
    notUsed,
  };
}

/* ── 3.4 "holds" and "what to measure" ────────────────────────────────── */

export interface MeasureItem {
  /** the number's path — the same as the key of the package's `parameters[]` (export for the Assembler) */
  path: string;
  value: number | null;
  lo: number | null;
  hi: number | null;
  source: MarkSource;
  weight: number;
  /** value of information: a flip → 1 + (1 − fragility); otherwise — result swing × source weight (metric units) */
  score: number;
  /** the number flips the verdict within its own range */
  flips: boolean;
  why: string;
  /**
   * a step's people without a range — the tornado moves them by ±1 person (2 → 1 is −50 %, not ±10 %): the swing is not comparable
   * with "±10 %" numbers. Such rows go into "what to measure" separately, after the rest, and never into "measure first".
   */
  personStep?: true;
}

export interface Robustness {
  kind: 'compare' | 'model';
  /** the conclusion holds under every assumption within its range */
  holds: boolean;
  /** the first half of `text`: what it rests on (without "measure first") */
  headline: string;
  /** "the conclusion holds if X is within …; measure first: …" — one line for the summary and the report */
  text: string;
  /** conditions — one line per number with a range */
  holdsIf: string[];
  /** what to measure, in descending value of information */
  measureFirst: MeasureItem[];
  /** numbers with a range that were checked */
  checked: string[];
  /**
   * what was not checked — with the reason (weak numbers without a range, the limit, a refused bound); `unmarked` — a model number with
   * no mark at all (at the end of the list, ordered by tornado swing)
   */
  notChecked: Array<{ path: string; why: string; unmarked?: true }>;
  flips?: FlipCheck[];
  input?: InputSpread | null;
  /** compare only — bound pairs that flip the verdict together (neither does alone) */
  pairFlips?: PairFlip[];
  /** compare only — the share of input sets (all ranges at once) where the pair's verdict holds */
  verdictShare?: VerdictShare[];
  /** compare only — holds one at a time, in bound pairs and in all input sets */
  jointHolds?: boolean;
  /** compare only — joint checks hit the event budget: some corners/sets were NOT checked (stated in the text) */
  jointBudget?: { events: number; spent: number; pairsSkipped: number; samples: number; planned: number };
}

const byMeasure = (a: MeasureItem, b: MeasureItem): number =>
  Number(b.flips) - Number(a.flips) || b.score - a.score || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);

/** Why a number without a mark was not checked — the text of the "Not checked" line */
export const UNMARKED_WHY = 'число без метки (откуда — не сказано) и без вилки: устойчивость к нему не проверить — поставьте метку с вилкой (мин–макс)';

/**
 * Unconfirmed numbers without a range (`status` ≠ confirmed): nothing is known about their spread — they cannot be checked but must be named.
 * First numbers with a mark (by path), then model numbers with no mark at all — those the model reads (`markablePaths`)
 * but that have no mark (`net.params`) and are not confirmed by the log. Unmarked ones are ordered by tornado `swing`
 * (the stronger the effect on the result, the earlier; so the first "Not checked" lines in the report are the important ones), then by path.
 */
function unrangedWeak(net: SandboxNet, swing?: ReadonlyMap<string, number>): Array<{ path: string; why: string; unmarked?: true }> {
  const out: Array<{ path: string; why: string; unmarked?: true }> = [];
  for (const [path, m] of Object.entries(net.params ?? {})) {
    // mutation testing showed a separate "already checked" test is not needed — a checked number always has min–max
    if (m.lo !== undefined && m.hi !== undefined) continue;
    // the time unit is not a process number; a confirmed measurement is not an assumption
    if (path === 'costs.unitsPerWeek' || meaningOf(net, path).status === 'confirmed') continue;
    if (paramValue(net, path) === undefined) continue;
    out.push({ path, why: 'допущение без вилки (мин–макс): устойчивость к нему не проверить — задайте вилку' });
  }
  out.sort((a, b) => (a.path < b.path ? -1 : 1));
  const unmarked: string[] = [];
  for (const path of markablePaths(net)) {
    if (net.params?.[path] !== undefined || path === 'costs.unitsPerWeek') continue;
    // a number from the log (a measurement) is confirmed even without a mark
    if (meaningOf(net, path).status === 'confirmed') continue;
    if (paramValue(net, path) === undefined) continue;
    unmarked.push(path);
  }
  const sw = (p: string): number => { const x = swing?.get(p); return x !== undefined && Number.isFinite(x) ? x : -1; };
  unmarked.sort((a, b) => sw(b) - sw(a) || (a < b ? -1 : a > b ? 1 : 0));
  return [...out, ...unmarked.map((path) => ({ path, why: UNMARKED_WHY, unmarked: true as const }))];
}

const measureLine = (xs: readonly MeasureItem[]): string => {
  const main = xs.filter((x) => x.personStep !== true);
  const people = xs.filter((x) => x.personStep === true);
  const head = main.length === 0 ? 'измерять первым нечего' : `измерить первым: ${main.slice(0, 3).map((x) => x.path).join(', ')}`;
  return people.length === 0 ? head : `${head}; отдельно — люди ±1 человек: ${people.slice(0, 3).map((x) => x.path).join(', ')}`;
};

/** Comparison: whether the verdict of every pair holds under every assumption within its range. */
export function compareRobustness(base: SandboxNet, rep: FlipReport): Robustness {
  const holdsIf: string[] = [];
  const byPath = new Map<string, FlipCheck[]>();
  for (const c of rep.checks) byPath.set(c.path, [...(byPath.get(c.path) ?? []), c]);
  const items: MeasureItem[] = [];
  for (const [path, cs] of byPath) {
    const c0 = cs[0]!;
    const flipping = cs.filter((c) => c.flips);
    for (const c of flipping) {
      const t = c.threshold!;
      const cmp = t.side === 'hi' ? '≤' : '≥';
      holdsIf.push(`«${c.variantLabel}: ${verdictWord(c.nominal.verdict)}» держится, если ${path} ${cmp} ${numWord(t.holdsUpTo)} (вилка ${numWord(c.lo)}…${numWord(c.hi)}, сейчас ${numWord(c.base)}); к ${numWord(t.flipsAt)} — «${verdictWord(t.verdictBeyond)}»; на краю ${numWord(t.side === 'hi' ? c.hi : c.lo)} разность ${numWord(c.edges.find((e) => e.side === t.side)!.diff)} вместо ${numWord(c.nominal.diff)}`);
    }
    const fr = flipping.map((c) => c.fragility!).reduce((a, b) => Math.min(a, b), 1);
    const delta = cs.flatMap((c) => c.edges.map((e) => Math.abs(e.diff - c.nominal.diff))).filter(Number.isFinite).reduce((a, b) => Math.max(a, b), 0);
    const w = SOURCE_WEIGHT[c0.source];
    items.push({
      path, value: c0.base, lo: c0.lo, hi: c0.hi, source: c0.source, weight: w,
      score: flipping.length > 0 ? 1 + (1 - fr) : delta * w,
      flips: flipping.length > 0,
      why: flipping.length > 0
        ? `переворачивает вердикт в пределах вилки (держится ${Math.round(fr * 100)} % пути до края)`
        : `вердикт не меняет; разность сдвигается до ${numWord(delta)} × вес источника ${w}`,
    });
  }
  items.sort(byMeasure);
  const checked = [...byPath.keys()].sort();
  const notChecked = [...rep.notChecked, ...unrangedWeak(base)];
  const holds = rep.checks.every((c) => !c.flips);
  const head = holds
    ? (checked.length === 0
      ? 'Вывод держится: у допущений нет вилок — переворачивать нечем (это не проверка чисел: задайте вилки допущениям)'
      : `Вывод держится: каждое допущение в пределах своей вилки вердикт не меняет (${checked.join(', ')})`)
    : `Вывод держится, если ${holdsIf.map((h) => h.replace(/^.*?держится, если /, '').replace(/;.*$/, '')).join(' и ')}`;
  // the bounds were checked on fewer replications — stated plainly (bound verdicts are coarser than the main comparison)
  const coarse = rep.fullR !== undefined && rep.R < rep.fullR && checked.length > 0
    ? ` (края вилок — по ${rep.R} повторов из ${rep.fullR} основного сравнения: проверка грубее, «как есть» для краёв — на тех же ${rep.R})`
    : rep.edgeMismatchR !== undefined && checked.length > 0
      ? ` (края проверены на всех ${rep.R} повторах: на ${rep.edgeMismatchR} повторах вывод «как есть» другой)` : '';
  // joint checks — bound pairs and all ranges at once (share of input sets with the unchanged verdict)
  const pf = rep.pairs?.flips ?? [];
  for (const p of pf) {
    holdsIf.push(`«${p.variantLabel}: ${verdictWord(p.nominal)}» не держится, если вместе ${p.paths[0]} = ${numWord(p.values[0])} и ${p.paths[1]} = ${numWord(p.values[1])} (края вилок; по одному вердикт держится): там «${verdictWord(p.verdict)}», разность ${numWord(p.diff)}`);
    for (const [k, path] of p.paths.entries()) {
      const it = items.find((x) => x.path === path);
      const other = p.paths[1 - k]!;
      if (it !== undefined && !it.flips && !it.why.includes(`вместе с ${other}`)) it.why += `; вместе с ${other} на краю — «${verdictWord(p.verdict)}»`;
    }
  }
  const pairLine = pf.length === 0 ? (rep.pairs !== undefined && rep.pairs.checked > 0 ? `; пары краёв (${rep.pairs.checked}) вердикт не меняют` : '')
    : `; два края вместе переворачивают: ${pf.slice(0, 2).map((p) => `${p.paths[0]} = ${numWord(p.values[0])} и ${p.paths[1]} = ${numWord(p.values[1])} → «${p.variantLabel}: ${verdictWord(p.verdict)}»`).join('; ')}${pf.length > 2 ? ` и ещё ${pf.length - 2}` : ''}`;
  // joint checks hit the event budget — how much was NOT checked goes right into the line
  const skipped = rep.pairs?.skipped ?? 0;
  const byV = rep.pairs?.skippedBy ?? [];
  const pairCut = skipped > 0 ? `; пары краёв: не проверено ${skipped} из ${skipped + (rep.pairs?.checked ?? 0)}${byV.length > 0 ? ` (${byV.map((x) => `«${x.variantLabel}» — ${x.skipped}`).join(', ')})` : ''} — бюджет событий сочетаний` : '';
  const planned = rep.input?.planned;
  const vs = (rep.input?.samples ?? 0) > 0 ? rep.input!.byVariant : [];
  const sampleCut = planned !== undefined ? `; все вилки сразу: не проверено ${planned - (rep.input?.samples ?? 0)} из ${planned} наборов входа — бюджет событий сочетаний` : '';
  const shareLine = vs.length === 0 ? '' : `; все вилки сразу (${rep.input!.samples} наборов входа): ${vs.map((v) => (v.valid === 0
    ? `«${v.variantLabel}» — ни один набор не посчитан`
    : `«${v.variantLabel}: ${verdictWord(v.nominal)}» держится в ${v.held} из ${v.valid}`)).join(', ')}`;
  const budgetCut = rep.jointBudget !== undefined;
  const jointHolds = holds && pf.length === 0 && vs.every((v) => v.valid > 0 && v.held === v.valid) && !budgetCut;
  /*
   * holds — "one at a time", jointHolds — "and jointly". Previously with holds && !jointHolds the line
   * began with "The conclusion holds: …" and "jointly — no" was lost in the tail. Now the summary says it first.
   */
  const jointBroken = pf.length > 0 || vs.some((v) => v.valid > 0 && v.held < v.valid);
  const each = checked.length > 0 ? ` (${checked.join(', ')})` : '';
  const jointHead = !holds ? head
    : jointBroken ? `Вывод держится по одному, в сочетании — нет: каждое допущение в пределах своей вилки вердикт не меняет${each}, а вместе — меняют`
      // the budget did not allow a SINGLE pair or set to be computed — that is "not checked", not "not fully checked"
      : budgetCut && (rep.pairs?.checked ?? 0) === 0 && vs.length === 0 ? `Вывод держится по одному, в сочетании — не проверено (бюджет событий сочетаний): каждое допущение в пределах своей вилки вердикт не меняет${each}`
      : budgetCut && vs.every((v) => v.valid > 0 && v.held === v.valid) ? `Вывод держится по одному, в сочетании — проверено не полностью (бюджет событий сочетаний): каждое допущение в пределах своей вилки вердикт не меняет${each}`
        : !jointHolds ? `Вывод держится по одному, в сочетании — не проверено: каждое допущение в пределах своей вилки вердикт не меняет${each}, наборы «все вилки сразу» не посчитаны`
          : head;
  // the caveat about the bounds' replication count goes last: it concerns both the pairs and the input sets (same replications)
  const headline = `${jointHead}${pairLine}${pairCut}${shareLine}${sampleCut}${coarse}`;
  return {
    kind: 'compare', holds, headline, text: `${headline}; ${measureLine(items)}`, holdsIf, measureFirst: items, checked, notChecked, flips: rep.checks,
    ...(rep.pairs !== undefined ? { pairFlips: pf } : {}), ...(rep.input !== undefined ? { verdictShare: rep.input.byVariant } : {}),
    ...(rep.pairs !== undefined || rep.input !== undefined ? { jointHolds } : {}),
    ...(budgetCut ? { jointBudget: { ...rep.jointBudget!, pairsSkipped: skipped, samples: rep.input?.samples ?? 0, planned: planned ?? rep.input?.samples ?? 0 } } : {}),
  };
}

/** Transits: above this share of the mean flow time, "holds" is measured on work without transits. */
export const ROAD_DOMINANT = 0.5;

export interface RoadShare {
  /** time in transits per departed job (mean across replications: Σ arrived × their mean time ÷ departed) */
  perJob: number;
  /** share of the mean flow time */
  share: number;
  /** the heaviest transit */
  top: { id: string; label: string; meanTime: number; perJob: number } | null;
}

/**
 * How much of the mean flow time is transits. In the private reference case
 * the "late fine" of 198 h for 3.7 % of jobs makes up 82 % of the mean; "holds within 10 %" on such a mean speaks about
 * the transit, not about people's work. Computed from the tornado's base replications (no new run). null — no transits.
 */
export function roadShareOf(net: SandboxNet, reps: ReadonlyArray<{ departures: number; leadMean: number; transits?: ReadonlyArray<{ id: string; exited: number; meanTime: number }> }>): RoadShare | null {
  if ((net.transits ?? []).length === 0 || reps.length === 0) return null;
  const byId = new Map<string, number>();
  let lead = 0;
  for (const r of reps) {
    lead += r.leadMean;
    for (const t of r.transits ?? []) {
      const x = r.departures > 0 && t.exited > 0 && Number.isFinite(t.meanTime) ? (t.exited * t.meanTime) / r.departures : 0;
      byId.set(t.id, (byId.get(t.id) ?? 0) + x);
    }
  }
  const n = reps.length;
  const per = [...byId].map(([id, s]) => ({ id, perJob: s / n })).sort((a, b) => b.perJob - a.perJob || (a.id < b.id ? -1 : 1));
  const perJob = per.reduce((a, x) => a + x.perJob, 0);
  const leadMean = lead / n;
  const t0 = per[0];
  const tr = t0 === undefined ? undefined : (net.transits ?? []).find((t) => t.id === t0.id);
  return {
    perJob,
    share: leadMean > 0 ? perJob / leadMean : 0,
    top: t0 === undefined || tr === undefined || !(t0.perJob > 0) ? null : { id: t0.id, label: tr.label?.trim() || tr.id, meanTime: tr.meanTime, perJob: t0.perJob },
  };
}

/** Model (`explain`, `report`): the result under assumptions within ranges and what to measure — from the range tornado and the input spread. */
export function modelRobustness(net: SandboxNet, tornado: TornadoReport | null, input: InputSpread | null, inputNotUsed: ReadonlyArray<{ path: string; why: string }> = []): Robustness {
  const items: MeasureItem[] = [];
  const holdsIf: string[] = [];
  const checked: string[] = [];
  const base = tornado?.baseMean ?? NaN;
  // transits are most of the mean → the deviation is measured on work without transits (ranges do not move transits)
  const roads = tornado !== null && tornado.metric === 'leadMean' ? roadShareOf(net, tornado.baseReps) : null;
  const byWork = roads !== null && roads.share >= ROAD_DOMINANT && base - roads.perJob > 0;
  const denom = byWork ? base - roads!.perJob : base;
  let worst = 0;
  // tornado swing by path — the order of unmarked numbers in "Not checked"
  const swingByPath = new Map<string, number>();
  for (const e of tornado?.entries ?? []) {
    const p = originPathOf(e.param);
    if (p !== null && Number.isFinite(e.swing)) swingByPath.set(p, Math.max(swingByPath.get(p) ?? 0, e.swing));
  }
  for (const e of tornado?.entries ?? []) {
    const path = originPathOf(e.param);
    if (path === null) continue;
    const src = sourceOf(net, path);
    const w = SOURCE_WEIGHT[src];
    const sw = Number.isFinite(e.swing) ? e.swing : 0;
    const r = e.range;
    if (r !== undefined) {
      checked.push(path);
      const ys = [e.yDown, e.yUp].filter(Number.isFinite);
      const dev = ys.length === 0 || !(Math.abs(denom) > 0) ? 0 : Math.max(...ys.map((y) => Math.abs(y - base) / Math.abs(denom)));
      worst = Math.max(worst, dev);
      if (ys.length > 0) holdsIf.push(`${path} в вилке ${numWord(Math.min(r.lo, r.hi))}…${numWord(Math.max(r.lo, r.hi))} → итог ${numWord(Math.min(...ys))}…${numWord(Math.max(...ys))} (база ${numWord(base)}, до ${Math.round(dev * 100)} %${byWork ? ` работы без дорог ${numWord(denom)}` : ''})`);
    }
    if (!e.significant && r === undefined) continue;
    const meaning = meaningOf(net, path);
    // people without a range — a shift of ±1 person (±10 % rounded to the neighbouring integer), named as is
    const person = r === undefined && e.param.kind === 'servers';
    const v = e.param.value;
    const arm = (rel: number): string => (Number.isFinite(rel) ? String(Math.round(v * (1 + rel))) : '—');
    items.push({
      path, value: v, lo: r !== undefined ? Math.min(r.lo, r.hi) : null, hi: r !== undefined ? Math.max(r.lo, r.hi) : null,
      source: meaning.source, weight: w, score: sw * w, flips: false,
      why: r !== undefined
        ? `в пределах вилки двигает итог на ${numWord(sw)} × вес источника ${w}${e.significant ? '' : ' (в пределах шума прогона)'}`
        : person
          ? `вилки нет: ±1 человек (${arm(e.relDown)} / ${v} / ${arm(e.relUp)}) двигает итог на ${numWord(sw)} × вес источника ${w} — это не ±${Math.round((tornado?.shift ?? 0) * 100)} %, с остальными не сравнивается`
          : `вилки нет: чувствительность ±${Math.round((tornado?.shift ?? 0) * 100)} % двигает итог на ${numWord(sw)} × вес источника ${w}`,
      ...(person ? { personStep: true as const } : {}),
    });
  }
  items.sort(byMeasure);
  // people ±1 — after the rest (the order within groups is unchanged)
  items.sort((a, b) => Number(a.personStep === true) - Number(b.personStep === true));
  if (input !== null && Math.abs(input.base) > 0) {
    const d = byWork ? input.base - roads!.perJob : input.base;
    if (Math.abs(d) > 0) worst = Math.max(worst, Math.abs(input.fromInput.lo - input.base) / Math.abs(d), Math.abs(input.fromInput.hi - input.base) / Math.abs(d));
  }
  const holds = worst <= HOLD_REL;
  checked.sort();
  const notChecked = [
    ...(tornado?.unusedRanges ?? []).filter((u) => u.acts).map((u) => ({ path: u.path, why: u.why })),
    ...inputNotUsed,
    ...unrangedWeak(net, swingByPath),
  ];
  const inputLine = input === null ? '' : `; все вилки сразу (${input.samples} наборов) — итог ${numWord(input.fromInput.lo)}…${numWord(input.fromInput.hi)} от входа, ±${numWord(Z90 * input.fromNoise.sd)} от случайности окна`;
  const metric0 = tornado?.metricLabel ?? 'итог';
  // what was measured — the whole mean or work without transits; a large transit is named
  const metric = byWork ? `${metric0} без дорог` : metric0;
  const roadLine = roads === null || roads.top === null || !(roads.share >= 0.1) ? ''
    : `; из среднего ${numWord(base)} дороги — ${numWord(roads.perJob)} (${Math.round(roads.share * 100)} %), больше всех «${roads.top.label}» (${numWord(roads.top.meanTime)} в пути, ${numWord(roads.top.perJob)} на заявку)${byWork ? `: «держится» меряется по работе без дорог ${numWord(denom)}` : ''}`;
  const head = checked.length === 0 && input === null
    ? `Вывод держится: у допущений нет вилок — итог «${metric}» по ним не проверить (задайте вилки)${roadLine}`
    : holds
      ? `Вывод держится: «${metric}» в пределах ${Math.round(HOLD_REL * 100)} % при ${[...new Set([...checked, ...(input?.params ?? [])])].sort().join(', ')} в своих вилках${inputLine}${roadLine}`
      : `Вывод не держится в ${Math.round(HOLD_REL * 100)} %: в пределах вилок «${metric}» уходит до ${Math.round(worst * 100)} % — держится, если сузить вилки (${holdsIf.slice(0, 3).join('; ')})${inputLine}${roadLine}`;
  return { kind: 'model', holds, headline: head, text: `${head}; ${measureLine(items)}`, holdsIf, measureFirst: items, checked, notChecked, input };
}

/* ── decision card ────────────────────────────────────────────────────── */

/** The card scenario that shifts ALL numbers at once: it has a flip but no "which number is to blame". */
const ALL_AT_ONCE = 'worst-corner';

/**
 * "Holds / what to measure" of the decision card — the same `Robustness` shape (kind
 * `compare`) and the same lines (`robustnessLines`) as `ops compare` and the Report, but WITHOUT a second heavy computation:
 * from the already computed artifact — the gain of the recommendation (or the best finalist) in each scenario of measurement intervals
 * (`perScenario`), its disappearance (`flips`) and the change of leader (`leaderChanges`). Which numbers a scenario shifted is found from
 * the values of its network against the base (`markablePaths` / `paramValue`), not from the label text.
 *  • holds — the gain is > 0 and the leader is the same in every computed scenario;
 *  • "what to measure" — numbers of the scenarios where the decision does not hold come first; then by gain shift × source weight.
 *    The "all at once" scenario (worst corner) is not attributed to a number: everything is shifted in it.
 * null — no scenarios (numbers without measurement intervals) or finalists were not checked: nothing to check with.
 */
export function decisionRobustness(a: Pick<DecisionArtifact, 'recommended' | 'ranked' | 'scenarios'>): Robustness | null {
  const ev = a.recommended ?? a.ranked.find((e) => e.robustnessChecked) ?? null;
  if (ev === null || !ev.robustnessChecked || ev.perScenario.length < 2) return null;
  const base = a.scenarios.scenarios.find((s) => s.id === 'base')!.net;
  const label = ev.intervention.label;
  const paths = markablePaths(base);
  const shifted = (net: SandboxNet): string[] => paths.filter((p) => {
    const x = paramValue(base, p);
    const y = paramValue(net, p);
    return x !== undefined && y !== undefined && !near(x, y);
  });
  const bad = (id: string): 'flip' | 'leader' | null => (ev.flips.includes(id as never) ? 'flip' : ev.leaderChanges.includes(id as never) ? 'leader' : null);
  const holdsIf: string[] = [];
  const byPath = new Map<string, { flips: boolean; drop: number; why: string; values: number[] }>();
  const checked = new Set<string>();
  for (const p of ev.perScenario) {
    if (p.scenarioId === 'base') continue;
    const sc = a.scenarios.scenarios.find((s) => s.id === p.scenarioId);
    if (sc === undefined) continue;
    const moved = shifted(sc.net);
    const b = bad(p.scenarioId);
    const what = sc.shifts.length > 0 ? ` (${sc.shifts.join(', ')})` : '';
    if (b !== null) {
      holdsIf.push(`«${label}: выгода ${money(ev.gain)}» держится, если не «${sc.label}»${what}: там Δприбыли ${money(p.gain)} — ${b === 'flip' ? 'выгода исчезает' : 'выигрывает другой вариант'}`);
    }
    if (p.scenarioId === ALL_AT_ONCE) continue;
    const drop = ev.gain - p.gain;
    for (const path of moved) {
      checked.add(path);
      const cur = byPath.get(path) ?? { flips: false, drop: 0, why: '', values: [paramValue(base, path)!] };
      cur.values.push(paramValue(sc.net, path)!);
      if (b !== null && !cur.flips) cur.why = `в сценарии «${sc.label}» выгода ${money(ev.gain)} → ${money(p.gain)}: ${b === 'flip' ? 'исчезает' : 'выигрывает другой вариант'}`;
      if (b !== null) cur.flips = true;
      cur.drop = Math.max(cur.drop, Math.abs(drop));
      byPath.set(path, cur);
    }
  }
  const items: MeasureItem[] = [...byPath].map(([path, x]) => {
    const source = sourceOf(base, path);
    const w = SOURCE_WEIGHT[source];
    return {
      path, value: paramValue(base, path) ?? null, lo: Math.min(...x.values), hi: Math.max(...x.values), source, weight: w,
      score: x.flips ? 1 + Math.min(1, x.drop / Math.max(Math.abs(ev.gain), 1e-9)) : x.drop * w,
      flips: x.flips,
      why: x.flips ? x.why : `решение держится; по сценариям выгода сдвигается до ${money(x.drop)} × вес источника ${w}`,
    };
  });
  items.sort(byMeasure);
  const scenariosChecked = ev.perScenario.filter((p) => p.scenarioId !== 'base');
  const holds = ev.gain > 0 && scenariosChecked.every((p) => bad(p.scenarioId) === null);
  const failing = scenariosChecked.filter((p) => bad(p.scenarioId) !== null).map((p) => `«${p.label}»`);
  const head = ev.gain <= 0
    ? `Решения нет: «${label}» и на базе не даёт выгоды (${money(ev.gain)}) — держаться нечему`
    : holds
      ? `Решение держится: «${label}» выгодно и остаётся лучшим во всех ${scenariosChecked.length} сценариях интервалов замера (${scenariosChecked.map((p) => p.label).join(', ')})`
      : `Решение держится, если числа не уходят в ${failing.join(', ')} — там выгода «${label}» исчезает или выигрывает другой вариант`;
  return {
    kind: 'compare', holds, headline: head, text: `${head}; ${measureLine(items)}`, holdsIf, measureFirst: items,
    checked: [...checked].sort(),
    notChecked: a.scenarios.notes.map((n) => ({ path: 'сценарии', why: n.replace(/\.$/, '') })),
  };
}

const SOURCE_WORD: Record<MarkSource, string> = { measurement: 'замер', log: 'журнал', interview: 'интервью', document: 'документ', expert: 'эксперт', assumed: 'условно', unset: 'не задано' };

/** Russian plural of "number": «1 число / 2 числа / 5 чисел» */
const numbersWord = (n: number): string => {
  const d = n % 10; const h = n % 100;
  return d === 1 && h !== 11 ? 'число' : d >= 2 && d <= 4 && (h < 12 || h > 14) ? 'числа' : 'чисел';
};

/** One-page report lines — "what the conclusion rests on" and "what to measure next" (the first 5, each with a reason). */
export function robustnessLines(r: Robustness): { holds: string[]; measure: string[] } {
  // unmarked numbers — in one line after the rest (there can be dozens; otherwise they were hidden behind "N more not checked")
  const named = r.notChecked.filter((x) => x.unmarked !== true);
  const unmarked = r.notChecked.filter((x) => x.unmarked === true);
  const holds = [
    `${r.headline}.`,
    ...r.holdsIf.slice(0, 5),
    ...named.slice(0, 3).map((x) => `Не проверено: ${x.path} — ${x.why}.`),
    ...(named.length > 3 ? [`И ещё не проверено: ${named.length - 3}.`] : []),
    ...(unmarked.length > 0 ? [`Не проверено — ${unmarked.length} ${numbersWord(unmarked.length)} без метки (откуда — не сказано, вилки нет): ${unmarked.slice(0, 5).map((x) => x.path).join(', ')}${unmarked.length > 5 ? ` и ещё ${unmarked.length - 5}` : ''}${r.kind === 'model' ? ' (сильнее двигают итог — первыми)' : ''}.`] : []),
  ];
  // people ±1 person — not in the numbered list (the swing is not comparable) but in one line after it
  const people = r.measureFirst.filter((m) => m.personStep === true);
  const measure = [
    ...r.measureFirst.filter((m) => m.personStep !== true).slice(0, 5).map((m, i) => `${i + 1}. ${m.path} (${SOURCE_WORD[m.source]}${m.lo !== null && m.hi !== null ? `, вилка ${numWord(m.lo)}…${numWord(m.hi)}` : ''}): ${m.why}.`),
    ...(people.length > 0 ? [`Отдельно — люди без вилки, ±1 человек (с числами выше не сравнивается): ${people.slice(0, 5).map((m) => `${m.path} (${SOURCE_WORD[m.source]}) — итог сдвигается на ${numWord(m.score / m.weight)}`).join('; ')}.`] : []),
  ];
  return { holds, measure };
}
