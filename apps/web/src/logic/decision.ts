/**
 * Decision artifact: what to change, what it costs, what we risk.
 *
 * This is the tool's output, not one more metrics table. The difference is
 * fundamental: a table shows a state, the artifact makes a CLAIM — and so it
 * must carry everything that claim can be challenged with: measurement
 * intervals, assumptions, the scenario in which the verdict flips, and the
 * limits of applicability.
 *
 * Numbers are computed only by the engine and `@ops/analytic`. A language
 * model takes no part here at all — not even as an editor of the report text:
 * a text editor is one step away from an editor of conclusions.
 */
import { meanRate } from './payroll.js';
import { ENGINE_VERSION, hashNetwork, type RunResult } from '@ops/core';
import { paybackPeriod, optimalUtilization, type PaybackResult, type Diagnosis } from '@ops/analytic';
import { toNetworkCfg, type SandboxNet } from './sandbox.js';
import type { RunExportMeta } from './export-run.js';
import {
  evaluateEconomics, evaluateRunEconomics, money as moneyIn, specWarnings, trainingPricesNote, MAX_LOSS_SHARE,
  type EconomicsSpec, type EconomicsResult,
} from './economics.js';
import { economicsCostOk } from './findings-money.js';
import { applyIntervention, paysInModel, type Intervention } from './interventions.js';
import { spreadDisclaimer, type ScenarioId, type ScenarioSet } from './uncertainty.js';
import { confidenceNote, marksNote } from './param-marks.js';
import { approvalOwner, nodeTitle } from './approval.js';
import { lostCount, ECONOMICS_LOSS_BASIS } from './losses.js';
import { paybackProbability, paybackProbabilityText, type PaybackProbability } from './payback-prob.js';
import { decisionRobustness, robustnessLines } from './robustness.js';

const mean = (xs: number[]): number => (xs.length === 0 ? 0 : xs.reduce((a, b) => a + b, 0) / xs.length);
const sd = (xs: number[]): number => {
  if (xs.length < 2) return 0;
  const m = mean(xs);
  return Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / (xs.length - 1));
};

export interface Outcome {
  economics: EconomicsResult;
  /** profit for EACH replication — without it the paired difference cannot be computed */
  profitPerRep: number[];
  lossShare: number;
  leadP95: number;
  windowLen: number;
  /** the busiest station — for comparison with the economically optimal utilisation */
  maxRho: number;
  /**
   * WHOSE `maxRho` this is — a station's or a shared-pool person's (`resources`). An empty `id` means no defined
   * utilisation was found (then `maxRho` = 0).
   */
  maxRhoOf: { kind: 'station' | 'resource'; id: string };
  /** how many requests ARRIVED: tells "cut at the entry" from "not served in time" */
  arrivals: number;
  /** the network this was computed on — the report needs it for the hash and provenance */
  net: SandboxNet;
}

function outcomeOf(net: SandboxNet, reps: RunResult[], spec: EconomicsSpec, warmup = 0): Outcome {
  // payroll by shifts — over the real window [warmup, warmup + windowLen]
  const economics = evaluateEconomics(net, reps, spec, warmup);
  const profitPerRep = reps.map((r) => evaluateRunEconomics(net, r, spec, warmup).profit);
  const arrivals = reps.reduce((a, r) => a + r.arrivals, 0);
  // loss share — from the single source, on the same basis as the economics
  const lost = reps.reduce((a, r) => a + lostCount(r, ECONOMICS_LOSS_BASIS), 0);
  /**
   * Utilisation of the busiest node = the maximum over stations of the MEAN over
   * replications. A max-of-max is biased upwards: it takes the unluckiest
   * replication of the busiest station and labels it "the node runs at X".
   */
  const rhoSum = new Map<string, number>();
  for (const r of reps) for (const s of r.stations) rhoSum.set(s.id, (rhoSum.get(s.id) ?? 0) + s.rho);
  let maxRho = 0;
  let maxRhoOf: Outcome['maxRhoOf'] = { kind: 'station', id: '' };
  // "undefined" means no FINITE utilisation at all (empty id), not "all zeros": the first defined one
  // (even 0) takes the slot, after that only a strictly larger one replaces it
  for (const [id, total] of rhoSum) {
    const avg = total / Math.max(1, reps.length);
    if (Number.isFinite(avg) && (avg > maxRho || maxRhoOf.id === '')) { maxRho = avg; maxRhoOf = { kind: 'station', id }; }
  }
  /**
   * For shared-pool steps the station `rho` is NaN (the denominator "station servers × time" does not exist), and a
   * maximum over stations silently gave 0 — "the busiest node runs at 0.00" with a live queue, and the conclusion
   * "capacity is excessive". The load of pool people is `RunResult.resources[].utilization` (the share of SHIFT time
   * spent working): the same quantity as a server's ρ, compared against the same ρ*. It is the mean over the
   * replications where it is defined (a person without a shift — `utilizationUndefined`, NaN — is skipped, not
   * counted as zero).
   */
  const utilSum = new Map<string, { sum: number; n: number }>();
  for (const r of reps) {
    for (const p of r.resources ?? []) {
      if (!Number.isFinite(p.utilization)) continue;
      const cur = utilSum.get(p.id) ?? { sum: 0, n: 0 };
      utilSum.set(p.id, { sum: cur.sum + p.utilization, n: cur.n + 1 });
    }
  }
  for (const [id, { sum, n }] of utilSum) {
    const avg = sum / n;
    if (avg > maxRho || maxRhoOf.id === '') { maxRho = avg; maxRhoOf = { kind: 'resource', id }; }
  }
  return {
    economics,
    profitPerRep,
    lossShare: arrivals > 0 ? lost / arrivals : 0,
    leadP95: mean(reps.map((r) => r.leadP95)),
    windowLen: reps[0]?.windowLen ?? 0,
    maxRho,
    maxRhoOf,
    arrivals: arrivals / Math.max(1, reps.length),
    net,
  };
}

/**
 * Who is "the busiest" — in words. A station keeps the original phrase bit for bit; a shared-pool person is named
 * (a person's "utilisation" is the share of their SHIFT time spent working, not of the whole day).
 * `names: false` — without the person's name (for the Markdown export of the sheet: the sheet has no "no names"
 * flag; a name is fine on screen but not in a file).
 */
function busiestWho(net: SandboxNet, of: Outcome['maxRhoOf'], names = true): string {
  if (of.kind !== 'resource') return 'самый загруженный узел';
  if (!names) return 'самый загруженный исполнитель общего пула (доля сменного времени в работе)';
  const p = net.resources?.find((r) => r.id === of.id);
  return `самый загруженный исполнитель общего пула («${p?.label ?? of.id}», доля сменного времени в работе)`;
}

/**
 * The decision sheet's ρ* uses THE SAME waiting price as the Δprofit table (`spec.costOfDelayPerUnitTime` from
 * `economicsOf`). If the model has a general price per hour of waiting (`costs.waitPerHour["*"]` — the one used
 * by losses and departments), has no money-screen price of its own (`costs.costOfDelayPerUnitTime`), and the two
 * prices differ — the model's price is reported as a one-line note (a number the sheet does NOT use); otherwise
 * null. Per-class prices only (no `*`) do not yield a single price — no note.
 */
export function waitPriceGap(net: Pick<SandboxNet, 'costs'>, spec: Pick<EconomicsSpec, 'costOfDelayPerUnitTime'>): number | null {
  const c = net.costs;
  if (c?.costOfDelayPerUnitTime !== undefined && economicsCostOk('costOfDelayPerUnitTime', c.costOfDelayPerUnitTime)) return null;
  const w = c?.waitPerHour?.['*'];
  if (typeof w !== 'number' || !Number.isFinite(w) || w < 0) return null;
  return w === spec.costOfDelayPerUnitTime ? null : w;
}

/**
 * Profit difference — by PAIRED differences over replications (CRN).
 *
 * Two independent means must not be compared here: the points run on the same
 * seeds. And the SE divisor is the number of REPLICATIONS, not the number of
 * variants: otherwise adding configurations would "prove" significance while
 * carrying no information about the pair being compared.
 */
export function pairedGain(variant: number[], baseline: number[]): { gain: number; se: number; pairs: number } {
  const pairs = Math.min(variant.length, baseline.length);
  const diffs = Array.from({ length: pairs }, (_, i) => variant[i]! - baseline[i]!);
  return { gain: mean(diffs), se: pairs > 1 ? sd(diffs) / Math.sqrt(pairs) : 0, pairs };
}

export interface ScenarioGain {
  scenarioId: ScenarioId;
  label: string;
  gain: number;
  se: number;
  lossShare: number;
  leadP95: number;
}

export interface EvaluatedIntervention {
  intervention: Intervention;
  /** Δprofit on the base scenario (point estimates) */
  gain: number;
  /** SE of the paired difference — RUN NOISE, cured by replications */
  se: number;
  /** Δ over all computed scenarios, including the base */
  perScenario: ScenarioGain[];
  /** range of Δ across scenarios — PARAMETER UNCERTAINTY, not cured by replications */
  range?: { lo: number; hi: number; loScenario: ScenarioId; hiScenario: ScenarioId };
  /** scenarios where the gain disappears (Δ ≤ 0) although it existed on the base */
  flips: ScenarioId[];
  /**
   * Scenarios where a DIFFERENT intervention takes the lead.
   *
   * This kind of instability was found by measurement: at c=3 and λ 2.4→3.2 the
   * leader changed from "faster processing" to "+1 server" while both gains
   * stayed positive, so the "Δ changed sign" check was silent. A changed answer
   * is as much an instability as a vanished gain.
   */
  leaderChanges: ScenarioId[];
  /**
   * Whether the model carries the operating cost of this lever. For `false`,
   * Δprofit is an UPPER BOUND on the gain: the cost of implementation is not in
   * the model.
   */
  paidInModel: boolean;
  /** share of lost flow in this variant (on the base scenario) */
  lossShare: number;
  /**
   * How many requests were BROUGHT to the exit. Without this, "cut demand" looks
   * clean: zero dropped, because they were never let in.
   */
  served: number;
  /** how many requests arrived — without it "fewer served" is indistinguishable from "fewer admitted" */
  arrivals: number;
  leadP95: number;
  payback?: PaybackResult;
  /** share of replications that paid back the one-off cost within the horizon (only with `DecisionInput.paybackHorizon`) */
  paybackProb?: PaybackProbability;
  /** whether it is a finalist — i.e. whether scenarios were computed for it */
  robustnessChecked: boolean;
}

export type VerdictKind = 'act' | 'act-but-unstable' | 'no-gain' | 'no-candidates';

export interface DecisionArtifact {
  /** the model's currency (`costs.currency`) — the money label of the card; absent — "$" */
  currency?: string;
  verdict: { kind: VerdictKind; text: string };
  /** the recommended intervention (not issued if the gain is within noise) */
  recommended: EvaluatedIntervention | null;
  ranked: EvaluatedIntervention[];
  /**
   * Levers whose cost the model does NOT carry: their Δprofit is an upper bound
   * on the gain. They are shown as a separate list with the question "what does
   * it cost to achieve this" rather than mixed with paid ones in a common ranking.
   */
  upperBoundOnly: EvaluatedIntervention[];
  /**
   * Why the recommendation is what it is: the optimal utilisation AT THESE
   * PRICES against the actual one. Without it the verdict looks like a discovery
   * while being a consequence of the price list — a measurement showed that at
   * default prices "+1 server" leads in 93% of random networks simply because
   * ρ* = 0.37 while networks live at ρ ≈ 0.45…0.95.
   */
  economicContext: {
    rhoStar: number;
    /** NaN — utilisation is defined neither for steps nor for pool people */
    rhoActual: number;
    text: string;
    /** the same text without the person's name — for the Markdown export; absent — the text has no names anyway */
    textNoNames?: string;
    /**
     * The model has its own price per hour of waiting (`costs.waitPerHour`) while the sheet's money uses another;
     * a one-line note on the sheet and in Markdown. Absent — no discrepancy (`waitPriceGap`)
     */
    waitNote?: string;
  };
  baseline: Outcome;
  scenarios: ScenarioSet;
  /** warnings: prices, degradation, lost flow */
  warnings: string[];
  /** what is ASSUMED rather than measured */
  assumptions: string[];
  /** data honesty diagnoses (block A); `stop` ones go to the header */
  diagnoses: Diagnosis[];
  bottleneck: { node: string | null; migrations: number };
  meta: RunExportMeta;
  spec: EconomicsSpec;
  /** how many DES runs were spent — so that the cost of the answer is visible */
  runsUsed: number;
  /** which prices are still tutorial defaults — to be read before the verdict; null — all prices are the user's own */
  pricesNote: string | null;
  /** which model numbers are not measured ("not set", "assumed", "from interview"); null — none */
  marksNote: string | null;
  /** confidence of marked numbers (draft / confirmed / decided); null — no marks */
  confidenceNote: string | null;
}

export interface DecisionInput {
  net: SandboxNet;
  spec: EconomicsSpec;
  candidates: Intervention[];
  scenarios: ScenarioSet;
  /** run of one network: R replications on common seeds (the caller ensures CRN) */
  run: (net: SandboxNet, tag: string) => Promise<RunResult[]>;
  meta: RunExportMeta;
  bottleneck?: { node: string | null; migrations: number };
  /**
   * The MAIN cause of waiting when the lever catalogue has no cure for it ("not on shift" is cured by shifts, while
   * the card's levers are about capacity and speed). It becomes the first caveat: without it "the current
   * configuration beats everything considered" reads as "there is nothing to do".
   */
  causeNote?: string;
  diagnoses?: Diagnosis[];
  assumptions?: string[];
  /** how many interventions to check for robustness (protection against a run explosion) */
  maxFinalists?: number;
  /**
   * Payback horizon in model time units ("within N months" → N × units per month). When set, finalists with a
   * one-off cost get `paybackProb`; when not set, the artifact is bit-for-bit unchanged.
   */
  paybackHorizon?: number;
  onProgress?: (done: number, total: number, what: string) => void;
}

export const DEFAULT_MAX_FINALISTS = 4;

/**
 * Finalist selection: the top N by gain PLUS everyone whose ±2·SE interval
 * overlaps the leader's interval.
 *
 * Cutting off by the point estimate is not allowed: an intervention that
 * trails by less than the noise trails unprovably, and discarding it would
 * mean taking noise for a result.
 */
export function pickFinalists(ranked: EvaluatedIntervention[], maxFinalists: number): EvaluatedIntervention[] {
  if (ranked.length === 0) return [];
  const leader = ranked[0]!;
  const leaderLo = leader.gain - 2 * leader.se;
  const out: EvaluatedIntervention[] = [];
  /**
   * No `break`: `ranked` is sorted by the POINT estimate, while overlap also
   * depends on the interval width, so it is NOT monotone. An early exit lost
   * exactly those the rule was written for — trailing ones with a wide
   * interval, i.e. the most unprovably trailing. The candidate list has tens of
   * items; a full pass costs nothing.
   */
  for (const iv of ranked) {
    if (out.length < maxFinalists || iv.gain + 2 * iv.se >= leaderLo) out.push(iv);
  }
  return out;
}

export async function buildDecision(input: DecisionInput): Promise<DecisionArtifact> {
  const { net, spec, candidates, scenarios, run, meta } = input;
  // currency label — from the model (`costs.currency`); the numbers are the same. No currency — "$"
  const currency = net.costs?.currency;
  const money = (x: number): string => moneyIn(x, currency);
  /** price without rounding to an integer (rates can be fractional) — with the model's currency label */
  const cur = (x: number): string => (currency !== undefined && currency !== '' && currency !== '$' ? `${x} ${currency}` : `$${x}`);
  const maxFinalists = input.maxFinalists ?? DEFAULT_MAX_FINALISTS;
  const base = scenarios.scenarios.find((s) => s.id === 'base') ?? { id: 'base' as const, label: 'база', net, shifts: [] };
  const others = scenarios.scenarios.filter((s) => s.id !== 'base');

  let runsUsed = 0;
  /**
   * The phase-1 estimate is knowingly approximate: there may be MORE finalists than the quota
   * (the ±2·SE interval-overlap rule adds them). So total is recomputed as soon as the
   * finalist set is known — a counter reading "45 of 41" would undermine trust in the
   * report before the reader reaches the verdict.
   */
  let totalEstimate = 1 + candidates.length + others.length * (1 + Math.min(maxFinalists, candidates.length));
  const progress = (what: string): void => {
    runsUsed++;
    input.onProgress?.(runsUsed, totalEstimate, what);
  };

  /* ── phase 1: selection on the base scenario ── */
  const baseReps = await run(base.net, 'база');
  progress('база');
  const baseline = outcomeOf(base.net, baseReps, spec, meta.warmup);

  /**
   * Inapplicable levers and skipped scenarios do NOT disappear: they are collected
   * here and go into the report. A silent `continue` would be a loss documented
   * as the norm.
   */
  const skipped: string[] = [];
  const evaluated: EvaluatedIntervention[] = [];
  /** paired Δprofit per replication on the base — kept outside the artifact so that it does not change without a horizon */
  const baseDiffs = new Map<Intervention, number[]>();
  for (const iv of candidates) {
    let variantNet: SandboxNet;
    try {
      variantNet = applyIntervention(base.net, iv);
    } catch (e) {
      skipped.push(`«${iv.label}» не рассматривался: ${e instanceof Error ? e.message : String(e)}`);
      continue;
    }
    const reps = await run(variantNet, iv.label);
    progress(iv.label);
    const o = outcomeOf(variantNet, reps, spec, meta.warmup);
    const { gain, se } = pairedGain(o.profitPerRep, baseline.profitPerRep);
    const pairs = Math.min(o.profitPerRep.length, baseline.profitPerRep.length);
    baseDiffs.set(iv, Array.from({ length: pairs }, (_, i) => o.profitPerRep[i]! - baseline.profitPerRep[i]!));
    evaluated.push({
      intervention: iv,
      gain,
      se,
      perScenario: [{ scenarioId: 'base', label: base.label, gain, se, lossShare: o.lossShare, leadP95: o.leadP95 }],
      flips: [],
      leaderChanges: [],
      paidInModel: paysInModel(iv),
      lossShare: o.lossShare,
      served: o.economics.served,
      arrivals: o.arrivals,
      leadP95: o.leadP95,
      robustnessChecked: false,
    });
  }
  evaluated.sort((a, b) => b.gain - a.gain);

  /* ── phase 2: robustness of finalists across parameter scenarios ── */
  /**
   * Finalists are picked PER GROUP: levers paid for in the model separately from
   * those whose cost the model does not carry. Otherwise free levers, which
   * systematically win on Δprofit (measured: 70% of leads), would use up the
   * whole run budget and no paid variant would get a robustness check.
   */
  const paidRanked = evaluated.filter((e) => e.paidInModel);
  const freeRanked = evaluated.filter((e) => !e.paidInModel);
  const finalists = [...pickFinalists(paidRanked, maxFinalists), ...pickFinalists(freeRanked, 1)];
  totalEstimate = 1 + candidates.length + others.length * (1 + finalists.length);
  for (const sc of others) {
    const scBaseReps = await run(sc.net, `${sc.label} · база`);
    progress(`${sc.label} · база`);
    const scBase = outcomeOf(sc.net, scBaseReps, spec, meta.warmup);
    for (const ev of finalists) {
      let variantNet: SandboxNet;
      try {
        variantNet = applyIntervention(sc.net, ev.intervention);
      } catch (e) {
        /**
         * A skipped scenario for a FINALIST is more dangerous than a skipped candidate:
         * the "across scenarios" range would be computed on an incomplete set and come
         * out NARROWER than the real one, i.e. the risk would be understated.
         * Scenarios move only numbers and leave the structure alone, so nothing should
         * land here — but if it does, it will be reported.
         */
        skipped.push(`«${ev.intervention.label}» не проверен в сценарии «${sc.label}»: ${e instanceof Error ? e.message : String(e)} — диапазон по сценариям НЕПОЛНЫЙ и занижает риск`);
        continue;
      }
      const reps = await run(variantNet, `${sc.label} · ${ev.intervention.label}`);
      progress(`${sc.label} · ${ev.intervention.label}`);
      const o = outcomeOf(variantNet, reps, spec, meta.warmup);
      const { gain, se } = pairedGain(o.profitPerRep, scBase.profitPerRep);
      ev.perScenario.push({ scenarioId: sc.id, label: sc.label, gain, se, lossShare: o.lossShare, leadP95: o.leadP95 });
    }
  }

  for (const ev of finalists) {
    ev.robustnessChecked = ev.perScenario.length > 1;
    if (!ev.robustnessChecked) continue;
    let lo = ev.perScenario[0]!;
    let hi = ev.perScenario[0]!;
    for (const p of ev.perScenario) {
      if (p.gain < lo.gain) lo = p;
      if (p.gain > hi.gain) hi = p;
    }
    ev.range = { lo: lo.gain, hi: hi.gain, loScenario: lo.scenarioId, hiScenario: hi.scenarioId };
    // a flip counts only for those that HAD a gain on the base: if there was none
    // there either, a "flip" is not news but the same conclusion repeated
    ev.flips = ev.gain > 0 ? ev.perScenario.filter((p) => p.gain <= 0).map((p) => p.scenarioId) : [];
  }

  /* ── payback ── */
  for (const ev of finalists) {
    const capex = ev.intervention.capex;
    if (capex === undefined) continue;
    const win = baseline.windowLen;
    if (!(win > 0)) continue;
    /**
     * The gain bounds take the WIDER of two sources — run noise (±2·SE) and the
     * spread across scenarios. Taking one would understate the uncertainty by
     * exactly the size of the other.
     */
    const lo = Math.min(ev.gain - 2 * ev.se, ev.range?.lo ?? Number.POSITIVE_INFINITY);
    const hi = Math.max(ev.gain + 2 * ev.se, ev.range?.hi ?? Number.NEGATIVE_INFINITY);
    ev.payback = paybackPeriod(capex, ev.gain / win, { lo: lo / win, hi: hi / win });
    const diffs = baseDiffs.get(ev.intervention);
    if (input.paybackHorizon !== undefined && diffs !== undefined && diffs.length > 0) {
      ev.paybackProb = paybackProbability(capex, diffs, win, input.paybackHorizon);
    }
  }

  /* ── verdict ── */
  const warnings: string[] = input.causeNote !== undefined ? [input.causeNote] : [];
  /*
   * ⚠ Do NOT pick the recommendation here as `finalists.find((e) => e.paidInModel)`
   * — i.e. BEFORE the degradation guard: the first paid lever, unsorted and
   * without checking whether it cuts the flow. That produced the verdict
   * "Менять: срезать спрос на 20%" (cut demand by 20%) without a word about a
   * fifth of the customers. The recommendation comes from `clean` /
   * `recommendedRaw` below; a variable named `best` at this point would be an
   * invitation to bring the old behaviour back. Locked by decision.test.ts
   * (the "срезать спрос" tests).
   */
  /**
   * Degradation: an intervention can win on money while LOSING flow (all
   * requests pay for time in the system, so cutting some off relieves the rest).
   * This guard is mandatory, otherwise the artifact would recommend dropping
   * customers without saying so.
   *
   * 🔴 The `dropped` share is NOT ENOUGH. The "cut demand" lever cuts the flow
   * AT THE SOURCE — zero dropped, `arrivals` already reduced, and `lossShare`
   * comes out exactly 0.0000. Measured: λ=3.8, c=4, an expensive server →
   * verdict "Менять: срезать спрос на 20%", profit $123 158, and NOT A WORD
   * about a fifth of the customers not being served.
   *
   * So we measure the SERVED count relative to the base: how many requests were
   * brought to the exit. This catches both "dropped" and "not let in" — the
   * customer cannot tell the difference.
   */
  const servedShortfall = (ev: EvaluatedIntervention): number =>
    baseline.economics.served > 0 ? (baseline.economics.served - ev.served) / baseline.economics.served : 0;
  const degrades = (ev: EvaluatedIntervention): boolean =>
    ev.lossShare > Math.max(MAX_LOSS_SHARE, baseline.lossShare + 1e-12) ||
    servedShortfall(ev) > MAX_LOSS_SHARE;
  /**
   * The recommendation comes ONLY from levers whose cost the model carries. "Speed
   * up processing by 20%" is free in the model — if it were free in real life, it
   * would already have been done. Such variants go to a separate list of upper bounds.
   */
  // the sort is EXPLICIT: relying on the concatenation order of the groups is unsafe — mutation
  // testing showed that with that order, removing the `paidInModel` filter went unnoticed by tests
  const clean = finalists.filter((ev) => ev.paidInModel && !degrades(ev)).sort((a, b) => b.gain - a.gain);
  const recommendedRaw = clean[0] ?? null;
  // THE SAME list that is printed in the report: the artifact field and the Markdown
  // table must not be built by different rules under one name
  const upperBoundOnly = evaluated.filter((ev) => !ev.paidInModel);
  const significantUpper = upperBoundOnly.filter((ev) => ev.gain > 2 * ev.se);
  if (significantUpper.length > 0) {
    const top = significantUpper[0]!;
    warnings.push(
      `«${top.intervention.label}» даёт по модели ${money(top.gain)} — но это ВЕРХНЯЯ ГРАНИЦА: ` +
        'операционной цены такого улучшения в модели нет (за приборы и буфер она платит, за ускорение и снижение разброса — нет). ' +
        'Прежде чем сравнивать с остальными, нужно знать, сколько стоит этого добиться.',
    );
  }

  /** All degrading finalists, not only the best one: none may be passed over in silence. */
  for (const bad of finalists.filter((ev) => ev.paidInModel && degrades(ev))) {
    const gap = recommendedRaw ? bad.gain - recommendedRaw.gain : 0;
    const short = servedShortfall(bad);
    // the reason is named EXPLICITLY: "dropped" and "not let in" are different mechanisms,
    // but neither helped the customer, and the report must not confuse them
    /**
     * Under-service comes in three kinds that the report must not confuse:
     * requests DROPPED (buffer/DLQ), NOT LET IN (demand cut at the source) or
     * NOT OUT IN TIME (overload, the queue is still there at the horizon).
     * Labelling all three "cut at the entry" would be false on an overloaded network.
     */
    const inflowCut = baseline.arrivals > 0 && (baseline.arrivals - bad.arrivals) / baseline.arrivals > MAX_LOSS_SHARE;
    const how = bad.lossShare > MAX_LOSS_SHARE
      ? `теряет ${(bad.lossShare * 100).toFixed(1)}% потока (не приняты, ушли не дождавшись или погибли в DLQ)`
      : inflowCut
        ? `обслуживает на ${(short * 100).toFixed(1)}% заявок МЕНЬШЕ базовой конфигурации — поток срезан на входе, а не отброшен`
        : `обслуживает на ${(short * 100).toFixed(1)}% заявок МЕНЬШЕ базовой конфигурации при том же входящем потоке — заявки не успевают выйти (очередь висит на горизонте)`;
    warnings.push(
      `«${bad.intervention.label}» ${how}` +
        (recommendedRaw && gap > 0 ? ` и при этом обходит лучший честный вариант на ${money(gap)}` : '') +
        '. В рекомендацию он не вынесен: время в системе оплачивают все заявки, поэтому отсечение части потока ' +
        'разгружает остальных — это законный расчёт, но не то, что можно молча предложить руководителю.',
    );
  }

  /**
   * A change of leader across scenarios — the second form of instability, found by measurement.
   * Only comparable variants are compared (paid for in the model, no degradation):
   * otherwise a free lever, which by construction is not in the recommendation,
   * would be declared the "leader" in a scenario.
   */
  const comparable = finalists.filter((ev) => ev.paidInModel && !degrades(ev));
  if (recommendedRaw && comparable.length > 1) {
    const changed: ScenarioId[] = [];
    for (const sc of others) {
      let leader: EvaluatedIntervention | null = null;
      let bestGain = Number.NEGATIVE_INFINITY;
      for (const ev of comparable) {
        const p = ev.perScenario.find((x) => x.scenarioId === sc.id);
        if (p && p.gain > bestGain) {
          bestGain = p.gain;
          leader = ev;
        }
      }
      if (leader && leader !== recommendedRaw) changed.push(sc.id);
    }
    recommendedRaw.leaderChanges = changed;
  }

  /**
   * Economic context: at THESE prices the optimal utilisation is
   * ρ* = 1/(1+√(h/k)) and does not depend on the physics of the system at all (μ cancels out).
   * A measurement showed why the report needs this: at default prices ρ*=0.37, which is why
   * "+1 server" led in 93% of random networks — not as a discovery about the system
   * but as a consequence of the price list. The reader must see what determines the answer.
   */
  let economicContext: DecisionArtifact['economicContext'];
  try {
    // the price of a person is the payroll rate (mean over paid time), not the tutorial "server" price
    const mr = meanRate(net, spec.costPerServer, meta.warmup, meta.horizon - meta.warmup);
    // ρ* uses the same waiting price as the Δprofit table; the model's price is given as a note below
    const rhoStar = optimalUtilization(spec.costOfDelayPerUnitTime, mr.rate);
    // utilisation is defined neither for steps nor for pool people — no "0.00" number and no excess-capacity conclusion
    const loadKnown = baseline.maxRhoOf.id !== '';
    const rhoActual = loadKnown ? baseline.maxRho : NaN;
    const head =
      `При ваших ценах (ожидание ${cur(spec.costOfDelayPerUnitTime)} против ${cur(Number(mr.rate.toPrecision(4)))} за человека в единицу времени${mr.known ? ' — средняя ставка ФОТ' : ' — часть ставок не задана, по цене прибора'}) ` +
      `экономически оптимальная загрузка ρ* = ${rhoStar.toFixed(2)}`;
    const tail = rhoActual > rhoStar + 0.05
      ? 'Система загружена выше экономического оптимума — почти любое добавление мощности будет окупаться, и это следствие соотношения цен, а не открытие про вашу систему.'
      : rhoActual < rhoStar - 0.05
        ? 'Система загружена НИЖЕ экономического оптимума — мощность избыточна при этих ценах.'
        : 'Загрузка близка к экономическому оптимуму при этих ценах.';
    const textOf = (names: boolean): string => (loadKnown
      ? `${head}, а ${busiestWho(net, baseline.maxRhoOf, names)} работает на ${rhoActual.toFixed(2)}. ${tail}`
      : `${head}; загрузка не определена ни у шагов, ни у людей общего пула — сравнивать с оптимумом нечего, вывода об избытке или нехватке мощности нет.`);
    const text = textOf(true);
    const textNoNames = textOf(false);
    const gap = waitPriceGap(net, spec);
    const waitNote = gap === null ? undefined
      : `в модели цена часа ожидания ${cur(gap)} (costs.waitPerHour) — денежные расчёты листа пока по ${cur(spec.costOfDelayPerUnitTime)}; чтобы учесть — задайте costs.costOfDelayPerUnitTime`;
    economicContext = { rhoStar, rhoActual, text, ...(textNoNames !== text ? { textNoNames } : {}), ...(waitNote !== undefined ? { waitNote } : {}) };
  } catch {
    economicContext = { rhoStar: NaN, rhoActual: baseline.maxRhoOf.id !== '' ? baseline.maxRho : NaN, text: 'Оптимальная загрузка не определена: цена прибора должна быть > 0.' };
  }

  /**
   * Whether run noise was estimated at all. At R=1 there are no paired differences and
   * `pairedGain` honestly returns se=0 — but the significance threshold `gain ≤ 2·se`
   * turns into `gain ≤ 0`, and ANY gain would be declared proven.
   * Zero here means "not measured", and the verdict must say so.
   */
  const noiseEstimated = baseline.profitPerRep.length > 1;

  let verdict: DecisionArtifact['verdict'];
  let recommended: EvaluatedIntervention | null = null;
  if (evaluated.length === 0) {
    verdict = { kind: 'no-candidates', text: 'Ни одна интервенция из словаря к этой сети неприменима — менять нечего.' };
  } else if (!recommendedRaw) {
    /**
     * An empty recommendation with a non-empty ranking is NOT "no gain". The reason
     * is different and must be named: otherwise the report would print "no gain
     * distinguishable from noise" even when the best variant earned $13 326 at
     * 2·SE = $0 and was filtered out for losing 29.7% of the flow.
     */
    const degraded = finalists.filter((ev) => ev.paidInModel && degrades(ev));
    const freeOnly = evaluated.every((ev) => !ev.paidInModel);
    verdict = {
      kind: 'no-gain',
      text: degraded.length > 0
        ? `Рекомендации нет: варианты, которые зарабатывают (лучший — «${degraded[0]!.intervention.label}», ${money(degraded[0]!.gain)}), ` +
          'делают это за счёт НЕОБСЛУЖЕННЫХ заявок. Это не «выгоды нет» — это «выгода есть, но такой ценой её нельзя предлагать». ' +
          'Подробности в разделе рисков.'
        : freeOnly
          ? 'Рекомендации нет: все рассмотренные рычаги — те, чью операционную цену модель не несёт. ' +
            'Их эффект показан как верхняя граница; чтобы сравнивать всерьёз, нужна цена внедрения.'
          : 'Рекомендации нет: ни один применимый рычаг не даёт положительной выгоды на этих ценах.',
    };
  } else if (!(recommendedRaw.gain > 2 * recommendedRaw.se) || !noiseEstimated) {
    const b = recommendedRaw;
    verdict = {
      kind: 'no-gain',
      text: !noiseEstimated
        ? `Шум прогона НЕ ОЦЕНЁН: репликация всего одна, парных разностей нет, и 2·SE = $0 означает «не измерено», а не «нулевая погрешность». ` +
          `Лучший вариант — «${b.intervention.label}» (${money(b.gain)}), но доказать, что это не случайность одного прогона, нечем: подними число репликаций.`
        : b.gain <= 0
          // "the best one is minus two million" reads as mockery: with a negative gain it is more
          // honest to say that no improvement was found at all. With a gain of exactly 0 the wording
          // is "does not change the result" (not "worsens by $0")
          ? `Ни одна из ${evaluated.length} рассмотренных интервенций не улучшает ситуацию: даже лучшая — ` +
            (Math.round(b.gain) === 0
              ? `«${b.intervention.label}» — результат не меняет. Среди рассмотренных изменений лучше текущей конфигурации нет.`
              : `«${b.intervention.label}» — УХУДШАЕТ результат на ${money(-b.gain)}. Текущая конфигурация лучше всех рассмотренных изменений.`)
          : `Ни одна из ${evaluated.length} рассмотренных интервенций не даёт выгоды, отличимой от шума прогона. ` +
            `Лучшая — «${b.intervention.label}»: ${money(b.gain)} при 2·SE = ${money(2 * b.se)}. ` +
            'Это НЕ «всё хорошо»: это значит, что на текущих данных и ценах разницу доказать нельзя — ' +
            'нужны либо более длинные прогоны, либо разведённые цены, либо другой рычаг.',
    };
  } else {
    recommended = recommendedRaw;
    const unstable = recommended.flips.length > 0 || recommended.leaderChanges.length > 0;
    verdict = unstable
      ? {
          kind: 'act-but-unstable',
          text:
            `«${recommended.intervention.label}» выигрывает ${money(recommended.gain)} на точечных оценках, но ответ НЕ УСТОЙЧИВ внутри интервала замера: ` +
            (recommended.flips.length > 0 ? `выгода исчезает в сценарии(ях) ${recommended.flips.join(', ')}. ` : '') +
            (recommended.leaderChanges.length > 0 ? `в сценарии(ях) ${recommended.leaderChanges.join(', ')} выигрывает уже другой вариант. ` : '') +
            'Сузить это можно только данными (более длинный лог), а не более длинным прогоном: ' +
            'репликации лечат шум прогона, а не незнание параметров.',
        }
      : {
          kind: 'act',
          text:
            `Менять: «${recommended.intervention.label}». Выгода ${money(recommended.gain)} за окно ` +
            `(2·SE = ${money(2 * recommended.se)})` +
            (recommended.range
              ? `, по сценариям параметров ${money(recommended.range.lo)}…${money(recommended.range.hi)}`
              : '') +
            '.',
        };
  }

  warnings.push(...skipped);
  warnings.push(
    ...specWarnings(spec, {
      meanLeadTime: mean(baseReps.map((r) => r.leadP50)),
      tailLeadTime: mean(baseReps.map((r) => r.leadP95)),
      anyMeetsSlo: baseReps.some((r) => r.leadP95 <= spec.sloLeadTime),
    }),
  );

  return {
    verdict,
    recommended,
    ranked: evaluated,
    ...(currency !== undefined ? { currency } : {}),
    upperBoundOnly,
    economicContext,
    baseline,
    scenarios,
    warnings,
    assumptions: input.assumptions ?? net.provenance?.assumptions ?? [],
    diagnoses: input.diagnoses ?? net.provenance?.diagnoses ?? [],
    bottleneck: input.bottleneck ?? { node: null, migrations: 0 },
    meta,
    spec,
    runsUsed,
    pricesNote: trainingPricesNote(spec),
    marksNote: marksNote(net),
    confidenceNote: confidenceNote(net),
  };
}

/* ─────────────────────────── artifact rendering ─────────────────────────── */

const fmtNum = (x: number, d = 2): string => (Number.isFinite(x) ? x.toFixed(d) : '—');

export function paybackText(p: PaybackResult, windowLen: number): string {
  switch (p.kind) {
    case 'never':
      return 'не окупается (выгода неположительна)';
    case 'immediate':
      return 'окупается сразу (разовая цена нулевая)';
    case 'uncertain':
      return (
        `≈${fmtNum(p.periods, 1)} ед. времени (${fmtNum(p.periods / windowLen, 2)} окна наблюдения)` +
        (p.range ? `, при благоприятном исходе от ${fmtNum(p.range.lo, 1)}` : '') +
        ', но при неблагоприятном сценарии НЕ окупается вовсе — интервал выгоды накрывает ноль'
      );
    default:
      return (
        `≈${fmtNum(p.periods, 1)} ед. времени (${fmtNum(p.periods / windowLen, 2)} окна наблюдения)` +
        (p.range ? `, диапазон ${fmtNum(p.range.lo, 1)}…${fmtNum(p.range.hi, 1)}` : '')
      );
  }
}

/**
 * Caption for the input of the "holds" block — ONE string for both Markdown and the on-screen sheet
 * (`components/DecisionPanel.tsx` imports it; there is no second copy).
 */
export const DECISION_MD_ROBUST_BASIS = 'По сценариям интервалов замера этой карточки (Δприбыли — в таблице выше), без нового прогона. У «Чувствительности» и «Отчёта» вход другой — вилки меток чисел.';

/**
 * Markdown report. The section order matches the screen: verdict → what to change →
 * what it costs → what we risk → reproducibility. The risks section is never collapsed
 * or moved to the bottom — a warning you have to scroll to is not a warning.
 */
export function renderDecisionMarkdown(a: DecisionArtifact): string {
  const money = (x: number): string => moneyIn(x, a.currency);
  const L: string[] = [];
  const win = a.baseline.windowLen;
  L.push('# Артефакт решения');
  L.push('');
  // tutorial prices are flagged before the verdict, otherwise the amounts read as the business's money
  if (a.pricesNote) {
    L.push(`> ⚠ ${a.pricesNote}`);
    L.push('');
  }
  if (a.marksNote) {
    L.push(`> ⚑ ${a.marksNote}`);
    L.push('');
  }
  if (a.confidenceNote) {
    L.push(`> ◐ ${a.confidenceNote}`);
    L.push('');
  }
  L.push(`**Вердикт.** ${a.verdict.text}`);
  L.push('');

  const stops = a.diagnoses.filter((d) => d.level === 'stop');
  if (stops.length > 0) {
    L.push('## ⛔ Данные под вопросом — читать до вердикта');
    L.push('');
    for (const d of stops) L.push(`- ${d.message}`);
    L.push('');
  }

  L.push('## Что менять');
  L.push('');
  if (a.recommended) {
    const r = a.recommended;
    L.push(`**${r.intervention.label}**`);
    L.push('');
    if (a.bottleneck.node) {
      L.push(
        (approvalOwner(a.bottleneck.node) !== null
          // a jam at an approval — the catalogue has no levers for it, and this is stated
          ? `Узкое место по записи прогона — ${nodeTitle(a.bottleneck.node)}: рычагов согласования в каталоге нет `
            + '(снизить долю согласований, второй согласующий — правкой схемы и сравнением вариантов)'
          : `Узкое место по записи прогона — «${a.bottleneck.node}»`) +
          (a.bottleneck.migrations > 0 ? `; за прогон затор переезжал ${a.bottleneck.migrations} раз(а), поэтому кандидаты строились не по одному узлу` : ''),
      );
      L.push('');
    }
  } else {
    L.push('_Рекомендации нет — см. вердикт._');
    L.push('');
  }

  L.push('## Сколько это стоит');
  L.push('');
  // in the file — without the person's name (the on-screen sheet names them)
  L.push(`_${a.economicContext.textNoNames ?? a.economicContext.text}_`);
  if (a.economicContext.waitNote !== undefined) {
    L.push('');
    L.push(`_${a.economicContext.waitNote}_`);
  }
  L.push('');
  const row = (ev: EvaluatedIntervention): string => {
    const range = ev.range ? `${money(ev.range.lo)}…${money(ev.range.hi)}` : '_не считался_';
    /**
     * Three DIFFERENT states that must not be collapsed into one phrase:
     * no price set · price set but robustness not computed (not a finalist) ·
     * payback period computed.
     */
    const pay = ev.payback
      ? paybackText(ev.payback, win)
      : ev.intervention.capex === undefined
        ? '_цена не задана_'
        : '_срок не считался: вариант не проходил проверку на робастность_';
    return (
      `| ${ev.intervention.label} | ${money(ev.gain)} | ±${money(2 * ev.se)} | ${range} | ` +
      `${(ev.lossShare * 100).toFixed(1)}% | ${fmtNum(ev.leadP95, 1)} | ${pay} |`
    );
  };
  L.push('| вариант | Δприбыли за окно | шум прогона (2·SE) | диапазон по сценариям | потери потока | p95 | окупаемость |');
  L.push('|---|---|---|---|---|---|---|');
  L.push(
    `| _текущая конфигурация_ | — | — | — | ${(a.baseline.lossShare * 100).toFixed(1)}% | ${fmtNum(a.baseline.leadP95, 1)} | — |`,
  );
  for (const ev of a.ranked.filter((e) => e.paidInModel)) L.push(row(ev));
  L.push('');

  const free = a.upperBoundOnly;
  if (free.length > 0) {
    L.push('### Верхние границы — цены этих улучшений модель не несёт');
    L.push('');
    L.push(
      'За приборы и буфер экономика платит каждый шаг, за «обработка быстрее» и «меньше разброса» — не платит ничего. ' +
      'Поэтому числа ниже — это МАКСИМУМ выгоды, из которого ещё вычитается цена того, чтобы этого добиться. ' +
      'В рекомендацию они не выносятся: если бы ускорение было бесплатным, оно бы уже произошло.',
    );
    L.push('');
    L.push('| вариант | Δприбыли за окно (верхняя граница) | шум прогона (2·SE) | диапазон по сценариям | потери потока | p95 | окупаемость |');
    L.push('|---|---|---|---|---|---|---|');
    for (const ev of free) L.push(row(ev));
    L.push('');
  }
  if (a.recommended?.payback) {
    L.push(`**Окупаемость.** Разовая цена ${money(a.recommended.intervention.capex ?? 0)} → ${paybackText(a.recommended.payback, win)}.`);
    L.push('');
    if (a.recommended.paybackProb !== undefined) {
      L.push(`**Шанс окупиться:** ${paybackProbabilityText(a.recommended.paybackProb)}.`);
      L.push('');
    }
    L.push('_Простая окупаемость без дисконтирования: цена ÷ выгода за период. Это не NPV._');
    L.push('');
  } else if (a.recommended) {
    L.push('**Окупаемость не считалась:** разовая цена интервенции не задана. Пустое поле — это «неизвестно», а не «бесплатно».');
    L.push('');
  }

  L.push('## Чем рискуем');
  L.push('');
  L.push(`_${spreadDisclaimer(a.scenarios)}_`);
  L.push('');
  if (a.recommended && a.recommended.perScenario.length > 1) {
    L.push('| сценарий параметров | Δприбыли рекомендации |');
    L.push('|---|---|');
    for (const p of a.recommended.perScenario) {
      const flag = a.recommended.flips.includes(p.scenarioId)
        ? ' ⛔ выгода исчезает'
        : a.recommended.leaderChanges.includes(p.scenarioId)
          ? ' ⚠ выигрывает другой вариант'
          : '';
      L.push(`| ${p.label} | ${money(p.gain)}${flag} |`);
    }
    L.push('');
  }
  // "holds / what to measure" — the same lines (`robustnessLines`) and the same input as the card's block on screen
  const robust = decisionRobustness(a);
  if (robust !== null) {
    const rl = robustnessLines(robust);
    L.push('### На чём держится вывод');
    L.push('');
    for (const x of rl.holds) L.push(`- ${x}`);
    L.push('');
    L.push('### Что измерить дальше');
    L.push('');
    if (rl.measure.length === 0) L.push('_измерять первым нечего_');
    else for (const x of rl.measure) L.push(x);
    L.push('');
    L.push(`_${DECISION_MD_ROBUST_BASIS}_`);
    L.push('');
  }
  for (const n of a.scenarios.notes) L.push(`- ⚠ ${n}`);
  for (const w of a.warnings) L.push(`- ${w}`);
  const warns = a.diagnoses.filter((d) => d.level !== 'stop');
  for (const d of warns) L.push(`- ⚠ ${d.message}`);
  L.push('');

  L.push('### Допущения, а не измерения');
  L.push('');
  if (a.assumptions.length === 0) {
    L.push('- _не зафиксированы_');
  } else {
    for (const s of a.assumptions) L.push(`- ${s}`);
  }
  if (a.recommended?.intervention.capex !== undefined) {
    L.push('- Разовая цена интервенции введена вами, а не измерена.');
  }
  L.push('');

  L.push('## Воспроизводимость');
  L.push('');
  L.push(`- seed: ${a.meta.seed} · репликаций: ${a.meta.replications} · разогрев: ${a.meta.warmup} · горизонт: ${a.meta.horizon}`);
  L.push(`- прогонов DES потрачено: ${a.runsUsed}`);
  L.push(`- источник: ${a.meta.source}`);
  // network hash and engine version: without them "reproducibility" is a promise with nothing behind it
  L.push(`- версия движка: ${ENGINE_VERSION} · хеш сети: ${hashNetwork(toNetworkCfg(a.baseline.net))}`);

  const prov = a.baseline.net.provenance;
  if (prov) {
    L.push(`- происхождение параметров: импортированный лог, ${prov.records} записей, окно ${fmtNum(prov.window.to - prov.window.from, 1)} ед. времени`);
    L.push('');
    L.push('### Параметры, на которых всё построено');
    L.push('');
    /**
     * This section is mandatory: a report that says "intervals below" with nothing
     * below is worse than no promise — the reader concludes they saw the interval.
     */
    L.push('| узел | наблюдений | λ | τ | cv обслуживания | приборов |');
    L.push('|---|---|---|---|---|---|');
    const ci = (e?: { value: number; ci: { lo: number; hi: number }; n: number }): string =>
      e === undefined ? '—' : `${fmtNum(e.value, 3)} [${fmtNum(e.ci.lo, 3)}…${fmtNum(e.ci.hi, 3)}] n=${e.n}`;
    for (const s of prov.stations) {
      L.push(`| ${s.logNode} | ${s.records} | ${ci(s.lambda)} | ${ci(s.serviceMean)} | ${ci(s.serviceCv)} | ` +
        `${s.observedConcurrency === undefined ? '—' : `≥${s.observedConcurrency} (оценка снизу)`} |`);
    }
  } else {
    L.push('- происхождение параметров: заданы вручную, интервалов замера нет');
  }
  L.push('');
  return L.join('\n');
}
