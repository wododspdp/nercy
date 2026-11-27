/**
 * LOSS ESTIMATE. Pure functions, no React and no storage.
 *
 * Key property: a result line carries its FACTORS, not just the total. The
 * screen shows "40/mo × 12–22% × 20–35% × $1,200 → $1.1–2.2k/mo", and this can
 * be recomputed in one's head. A number that cannot be checked does not work
 * in a meeting — people simply do not accept it as their own.
 *
 * Deduplication: ONE symptom per node goes into the total — the most expensive
 * by its upper bound. The others stay in the breakdown, marked, so the user
 * sees that their answer was taken into account but the money was not counted twice.
 */
import {
  CAPACITY,
  CONVERSION,
  hourlyCostIn,
  LEAK_SHARE,
  MANUAL_HOURS_PER_WEEK,
  OVERLAP,
  PAYROLL_COVERAGE,
  RECOVERY,
  REFINED_TOLERANCE,
  RISK_EVENT_SHARE,
  RISK_PROBABILITY,
  STAFF_BASELINE,
  STAFF_SCALING,
  VOLUME_BASELINE_LEADS,
  VOLUME_SCALING,
  WEEKS_PER_MONTH,
  type Currency,
  type LossChannel,
  type Range,
} from '../config/estimates.js';
import { SCALE_QUESTIONS } from '../config/scale.js';
import { mappingFor } from '../config/symptom-to-node.js';
import { symptomById } from '../config/symptoms.js';
import { MAX_STEPS, stepForZone, type FirstStep } from '../config/steps.js';
import { nodeById, type ZoneId } from '../config/template-tree.js';
import { addRange, formatMoney, formatPercentRange, isBelowStep, mulRange, roundRange, scaleRange } from './format.js';

export interface ScaleAnswers {
  /** people in the company */
  employees: number;
  /** leads per month */
  leads: number;
  /** average check — already IN THE DISPLAY CURRENCY */
  check: number;
  /**
   * Gross margin as a fraction of one: what remains of an order after direct costs.
   *
   * 🔴 WITHOUT IT THE MODEL COUNTED REVENUE AND CALLED IT LOSSES. A lost $1,200
   * deal is not $1,200 out of the till but the profit not earned on it.
   */
  margin: number;
  currency: Currency;
}

/**
 * REFINEMENT FROM THE USER. Substituted for the typical channel coefficient.
 *
 * The point is not precision as such but ownership of the number: while the
 * formula says "13–20% is lost per typical data", it is our estimate of their
 * business. Once they say "we lose about 7%", the number becomes theirs, and
 * they will argue not with us but with their own memory.
 */
export interface Refinement {
  /** share of the flow lost at this area (leak channel) */
  share?: number;
  /** hours per week of manual work (time channel) */
  hoursPerWeek?: number;
  /** how many times per YEAR the event happens (risk channel) */
  timesPerYear?: number;
}

export type Refinements = Readonly<Record<string, Refinement>>;

/** Range around a refined value: the user recalls it, not exports it. */
function around(value: number): Range {
  return { low: value * (1 - REFINED_TOLERANCE), high: value * (1 + REFINED_TOLERANCE) };
}

/** Clamps a range to bounds — a probability cannot exceed one. */
function clampRange(r: Range, min: number, max: number): Range {
  return { low: Math.min(Math.max(r.low, min), max), high: Math.min(Math.max(r.high, min), max) };
}

/**
 * A LINE FACTOR IS BOTH A LABEL AND A NUMBER.
 *
 * 🔴 `factors` used to be TEXT next to the sum, while the sum lived in a
 * separate variable and was then scaled three more times — by the overlap, the
 * revenue cap and the overall cap. The labels never changed. Measurements on
 * production code:
 *   • "35 leads × 13–20% × 22–30% × $1.2k" → multiplies to $1,201–2,520,
 *     while the right side showed "$858–1.8k";
 *   • "3–5 h/week × 4.33 × $10–$15" → $130–325, the right side "$4–10". A 34× gap;
 *   • two lines with LITERALLY identical factors showed $286–714 and
 *     $157–393 — the difference came from an invisible overlap coefficient 0.55.
 *
 * The page promises "every line breaks down into factors — you can recompute
 * it yourself". While even one factor is invisible, that promise is exactly
 * the sleight of hand a sceptic looks for: they check the first line in twenty
 * seconds and read no further.
 *
 * Now `mul` is a number and the line's `amount` is DERIVED as the product. No
 * scaling can bypass the screen: to change the sum one must add a visible
 * factor. Lock — `factors.test.ts`, a run over the whole preset grid × all
 * symptoms: `|Π(mul) − amount| / amount < 1e-9`.
 */
export interface Factor {
  label: string;
  value: string;
  /** numeric factor: the product of ALL factors of the line = `amount` */
  mul: Range;
  /**
   * Whether the factor takes part in computing HOURS (`time` channel).
   * Hours are the product of `hourly` factors only: the hourly rate and the
   * realisable share convert hours into money but do not change the amount of work.
   */
  hourly?: boolean;
}

const scalar = (v: number): Range => ({ low: v, high: v });

/** Product of factors. `only` selects a subset (hours). */
function productOf(factors: readonly Factor[], only?: (f: Factor) => boolean): Range {
  let acc: Range = { low: 1, high: 1 };
  for (const f of factors) if (!only || only(f)) acc = mulRange(acc, f.mul);
  return acc;
}

const isHourly = (f: Factor): boolean => f.hourly === true;

/**
 * THE ONLY WAY TO CHANGE A LINE'S SUM is to add a VISIBLE factor.
 *
 * The overlap and the caps go only through this function, so invisible scaling
 * is absent from the model by construction, not by convention. `hourly`
 * decides whether the factor also changes the number of hours: the overlap and
 * the working-time limit do (they are the same hours), profit limits do not
 * (revenue does not affect how much manual work people do).
 */
function applyFactor(line: LossLine, label: string, k: number, hourly: boolean): void {
  if (k >= 1) return;
  line.factors.push({ label, value: fmtMul(k), mul: scalar(k), hourly });
  line.amount = productOf(line.factors);
  if (line.channel === 'time') line.hours = productOf(line.factors, isHourly);
}

export interface LossLine {
  symptomId: string;
  nodeId: string;
  zone: ZoneId;
  channel: LossChannel;
  /** symptom name — the line title */
  title: string;
  /** "where this number comes from" in one sentence */
  evidence: string;
  /** factors in order: their product gives `amount` */
  factors: Factor[];
  /** money per month, in the display currency, NOT rounded. DERIVED from `factors` */
  amount: Range;
  /** hours per month — `time` channel only. DERIVED from `hourly` factors */
  hours: Range | null;
  /**
   * Upper bound of the flow share — for the overlap cascade.
   *
   * 🔴 The share used to be reconstructed by reverse arithmetic from the sum
   * (`amount.high / revenue`), relying on the line having exactly four known
   * factors. Adding margin to the formula would have broken it SILENTLY: the
   * cascade would treat a margin-reduced value as the flow share. We store the
   * original.
   *
   * The UPPER bound is taken, not the midpoint: a cascade on the upper bound
   * gives a stronger discount for double counting, i.e. the model errs towards
   * underestimation. This is a deliberate choice, also stated in the header of
   * `estimates.ts`.
   */
  shareHigh: number;
  /** true — the same node is already counted by a more expensive line */
  absorbed: boolean;
  /** true — the coefficient was supplied by the user, not by the typical reference table */
  refined: boolean;
  /**
   * Sum with TYPICAL coefficients, without refinements. Needed only for line
   * order: sorting by the current sum made a line jump from under the finger
   * right after a refinement — the user tapped "3%" and the line leapt down the list.
   */
  baseHigh: number;
}

export interface Estimate {
  /** all lines: both counted and absorbed by deduplication */
  lines: LossLine[];
  /** money per month, not rounded */
  money: Range;
  /** money rounded to the currency step — what the user sees */
  moneyRounded: Range;
  /** total hours of manual work per month */
  hours: Range;
  currency: Currency;
  /** how many answers the estimate is based on (symptoms + scale questions) */
  answersUsed: number;
  /**
   * How many TICKED ITEMS were actually counted. Seen on a live screen: the user
   * ticked seven boxes and read "Estimate based on 10 of your answers" — seven
   * plus three scale questions. The arithmetic is right but reads as padding
   * because it is explained nowhere. Now the screen names both numbers.
   */
  symptomsUsed: number;
  /**
   * Whether a sanity cap triggered and on what. We do not stay silent: a capped
   * estimate and an "as computed" estimate are different statements, and the
   * user has the right to know that the upper bound hit the size of their own
   * company.
   */
  capped: { time: boolean; money: boolean };
  /**
   * The estimate is smaller than one currency step. It cannot be shown as a
   * number: rounding would turn $2.59 into "$100–200". In this case the screen
   * says "less than <step>" instead of inventing a sum.
   */
  belowStep: boolean;
  /**
   * Estimate precision: how many lines are computed from the user's OWN numbers.
   * This is the point of a second pass — the range narrows with refinement and
   * the result stops being our typical guess.
   */
  precision: {
    refined: number;
    total: number;
    /** how many times the top exceeds the bottom: 2.4 — typical, 1.4 — refined */
    spread: number;
  };
}

/**
 * Manual-work multiplier from headcount. Bounded by `cap`: linear growth on a
 * large headcount yields numbers the owner will not believe — and disbelief
 * costs more than underestimation.
 */
/** Number of scale questions asked — part of "estimate based on N answers". */
export const SCALE_QUESTION_COUNT = SCALE_QUESTIONS.length;

export function staffFactor(employees: number): number {
  const above = Math.max(0, employees - STAFF_BASELINE);
  return Math.min(STAFF_SCALING.cap, 1 + above * STAFF_SCALING.perPersonAboveBaseline);
}

/** Monthly revenue from the scale answers. */
export function monthlyRevenue(scale: ScaleAnswers): Range {
  return mulRange({ low: scale.leads, high: scale.leads }, mulRange(CONVERSION, { low: scale.check, high: scale.check }));
}

/**
 * Monthly GROSS PROFIT — the yardstick for both losses and caps.
 *
 * Profit, not revenue: a lost deal takes from the company the profit on it,
 * not the whole invoice amount — the goods for an order that never happened
 * were not bought, the work was not done.
 */
export function monthlyProfit(scale: ScaleAnswers): Range {
  return scaleRange(monthlyRevenue(scale), scale.margin);
}

/**
 * Manual-work multiplier from order VOLUME — for "per order" work.
 * Bounded on both sides: linear extrapolation at the edges of the scale yields
 * numbers nobody will believe.
 */
export function volumeFactor(leads: number): number {
  const raw = leads / VOLUME_BASELINE_LEADS;
  return Math.min(VOLUME_SCALING.max, Math.max(VOLUME_SCALING.min, raw));
}

/**
 * Minimum payroll from the answers: headcount × hours per month × LOWER hourly
 * rate. Lower on purpose: the guard catches an obvious contradiction, it does
 * not argue.
 */
export function minimumPayroll(scale: ScaleAnswers): number {
  return scale.employees * CAPACITY.hoursPerEmployeeMonth * hourlyCostIn(scale.employees, scale.currency).low;
}

export interface Consistency {
  ok: boolean;
  /** upper bound of monthly gross profit from the answers */
  profitHigh: number;
  /** minimum payroll from the answers */
  payroll: number;
}

/**
 * Whether the answers agree with each other. See `PAYROLL_COVERAGE`: if gross
 * profit does not cover even half of the minimum payroll, there is nothing
 * left to compute — any loss estimate would exceed the company itself.
 */
export function consistencyOf(scale: ScaleAnswers): Consistency {
  const profitHigh = monthlyProfit(scale).high;
  const payroll = minimumPayroll(scale);
  return { ok: profitHigh >= PAYROLL_COVERAGE * payroll, profitHigh, payroll };
}

/**
 * HOW MUCH MONEY THE COMPANY HAS PER MONTH ACCORDING TO THE ANSWERS — the base
 * of the overall cap in `estimate()` and of the invariant "the total does not
 * exceed a reasonable share of the company's money" (lock in estimate.test.ts).
 *
 * Normally this is gross profit from leads. But when the answers disagree
 * (payroll exceeds profit), the team is paid with money not visible from the
 * leads — and a cap on profit alone gave a multiplier down to 0.006: "267
 * hours cost less than $100". Then the base is the minimum payroll: it exists
 * per the answers, and the hours are paid from it.
 */
export function moneyBase(scale: ScaleAnswers): number {
  const c = consistencyOf(scale);
  return c.ok ? c.profitHigh : Math.max(c.profitHigh, c.payroll);
}

function leakFactors(scale: ScaleAnswers, severity: 1 | 2 | 3, refined?: Refinement): Factor[] {
  // a refined share replaces the typical one: the number becomes the user's own
  const share = refined?.share !== undefined ? around(refined.share) : LEAK_SHARE[severity];
  const profitPerDeal = scale.check * scale.margin;
  return [
    { label: 'заявок в месяц', value: String(scale.leads), mul: scalar(scale.leads) },
    { label: 'теряется', value: formatPercentRange(share), mul: share },
    { label: 'доходит до сделки', value: formatPercentRange(CONVERSION), mul: CONVERSION },
    /**
     * 🔴 NOT THE "average check" BUT THE PROFIT PER ORDER. The difference is
     * visible on screen as a number: with a $1,200 check and 40% margin this shows
     * $480. It removes an experienced owner's main objection — "you count my
     * turnover and call it losses" — before they get to voice it.
     */
    {
      label: 'прибыль с заказа',
      value: formatMoney(profitPerDeal, scale.currency),
      mul: scalar(profitPerDeal),
    },
  ];
}

function timeFactors(
  scale: ScaleAnswers,
  severity: 1 | 2 | 3,
  volumeSensitive: boolean,
  refined?: Refinement,
): Factor[] {
  const perWeek =
    refined?.hoursPerWeek !== undefined ? around(refined.hoursPerWeek) : MANUAL_HOURS_PER_WEEK[severity];
  const staff = staffFactor(scale.employees);
  const volume = volumeSensitive ? volumeFactor(scale.leads) : 1;
  /* the rate arrives ALREADY in the display currency: for a market with
     explicit rates no exchange rate is applied to it (see `hourlyCostIn`) */
  const rate = hourlyCostIn(scale.employees, scale.currency);
  return [
    {
      label: 'часов в неделю',
      value: refined?.hoursPerWeek !== undefined ? String(refined.hoursPerWeek) : `${perWeek.low}–${perWeek.high}`,
      mul: perWeek,
      hourly: true,
    },
    { label: 'недель в месяце', value: String(WEEKS_PER_MONTH).replace('.', ','), mul: scalar(WEEKS_PER_MONTH), hourly: true },
    ...(staff > 1
      ? [{ label: 'на весь штат', value: fmtMul(staff), mul: scalar(staff), hourly: true }]
      : []),
    ...(volume !== 1
      ? [{ label: 'на ваш поток заказов', value: fmtMul(volume), mul: scalar(volume), hourly: true }]
      : []),
    {
      label: 'час работы',
      value: `${formatMoney(rate.low, scale.currency)}–${formatMoney(rate.high, scale.currency)}`,
      mul: rate,
    },
    /**
     * 🔴 THE REALISABLE SHARE ANSWERS "THIS IS PAYROLL I PAY ANYWAY". Hours are
     * shown in full, and only the part that actually returns to the company is
     * converted into money. The factor is visible: it works as a sign of an
     * honest calculation, not as a footnote adjustment.
     */
    { label: 'превращается в деньги', value: formatPercentRange(RECOVERY), mul: RECOVERY },
  ];
}

function riskFactors(scale: ScaleAnswers, severity: 1 | 2 | 3, refined?: Refinement): Factor[] {
  /**
   * It is easier to recall "how many times a year" than to state a monthly
   * probability. We convert: 12 times a year = every month = 1.0; 3 times = 0.25.
   *
   * 🔴 CLAMP AFTER WIDENING, NOT BEFORE. It used to be
   * `around(Math.min(1, n/12))`: choosing "every month" gave `around(1)` and the
   * screen showed "probability per month 82–118%". A probability above one
   * hundred percent kills trust faster than any debatable coefficient.
   */
  const prob =
    refined?.timesPerYear !== undefined
      ? clampRange(around(refined.timesPerYear / 12), 0, 1)
      : RISK_PROBABILITY[severity];
  const share = RISK_EVENT_SHARE[severity];
  const profit = monthlyProfit(scale);
  return [
    { label: 'вероятность в месяц', value: formatPercentRange(prob), mul: prob },
    {
      label: 'прибыль в месяц',
      value: `${formatMoney(profit.low, scale.currency)}–${formatMoney(profit.high, scale.currency)}`,
      mul: profit,
    },
    { label: 'во что обходится случай', value: formatPercentRange(share), mul: share },
  ];
}

/** "1,25" → "×1,25"; trailing zeros are removed — they read as false precision. */
function fmtMul(value: number): string {
  return value.toFixed(2).replace(/0$/, '').replace(/[.,]$/, '').replace('.', ',');
}

/**
 * Computes the estimate for the selected symptoms.
 *
 * Lines are ordered by descending upper bound: the screen opens with the most
 * expensive one, not the first ticked.
 */
/**
 * `lookup` is a substitution point for tests: the "two symptoms into one node"
 * deduplication cannot be tested otherwise, because the production config has
 * no such pairs. A lock on the rule matters more than a clean signature: the
 * rule will outlive the config.
 */
export function estimate(
  symptomIds: readonly string[],
  scale: ScaleAnswers,
  refinements: Refinements = {},
  lookup: (id: string) => ReturnType<typeof mappingFor> = mappingFor,
): Estimate {
  const raw: LossLine[] = [];

  for (const id of symptomIds) {
    const mapping = lookup(id);
    const symptom = symptomById(id);
    const node = mapping ? nodeById(mapping.nodeId) : undefined;
    // a symptom without a mapping or with a broken node does not vanish silently:
    // it is not counted, but it does not break the screen either — the mismatch is
    // caught by the `estimate.test.ts` test
    if (!mapping || !symptom || !node) continue;

    const refined = refinements[id];
    const build = (r?: Refinement): Factor[] =>
      mapping.channel === 'leak' ? leakFactors(scale, mapping.severity, r)
      : mapping.channel === 'time' ? timeFactors(scale, mapping.severity, mapping.volumeSensitive === true, r)
      : riskFactors(scale, mapping.severity, r);

    const factors = build(refined);
    // line order is fixed by the typical calculation — see `baseHigh`
    const baseHigh = refined ? productOf(build(undefined)).high : productOf(factors).high;
    const share = refined?.share !== undefined ? around(refined.share) : LEAK_SHARE[mapping.severity];

    raw.push({
      symptomId: id,
      nodeId: mapping.nodeId,
      zone: node.zone,
      channel: mapping.channel,
      title: symptom.title,
      evidence: symptom.evidence,
      factors,
      amount: productOf(factors),
      hours: mapping.channel === 'time' ? productOf(factors, isHourly) : null,
      shareHigh: share.high,
      absorbed: false,
      refined: refined !== undefined,
      baseHigh,
    });
  }

  // sort by the TYPICAL value: order must not change on refinement, otherwise
  // the line runs from under the finger at the very moment of the tap
  raw.sort((a, b) => b.baseHigh - a.baseHigh);

  // max-per-node deduplication: the first line of a node (the most expensive
  // after sorting) goes into the total, subsequent ones are marked absorbed
  const seenNodes = new Set<string>();
  for (const line of raw) {
    if (seenNodes.has(line.nodeId)) line.absorbed = true;
    else seenNodes.add(line.nodeId);
  }

  /**
   * OVERLAP: symptoms of one group describe the same loss in different words.
   *
   * For flow (`leak`) the shares are combined as a CASCADE — each next one is
   * taken from the remainder: `1 − Π(1 − share)`. Measured before the fix: three
   * symptoms about the inbound flow gave up to 52% of all leads, i.e. more than
   * half of the flow "never reaches work" — while revenue in the same model is
   * computed from the whole flow.
   *
   * For labour (`time`) a cascade is meaningless (hours are not a remainder), so
   * the second and subsequent symptoms of a group enter with a reducing coefficient.
   *
   * The coefficient is applied TO THE LINE, not to the total: only then does the
   * on-screen breakdown keep adding up to the number in the header.
   */
  const groups = new Map<string, LossLine[]>();
  for (const line of raw) {
    if (line.absorbed) continue;
    const group = lookup(line.symptomId)?.overlapGroup;
    if (!group) continue;
    groups.set(group, [...(groups.get(group) ?? []), line]);
  }
  for (const lines of groups.values()) {
    if (lines.length < 2) continue;
    // the most expensive goes first and stays whole — the additions to it are reduced
    lines.sort((a, b) => b.amount.high - a.amount.high);
    if (lines[0]!.channel === 'leak') {
      /**
       * Cascade: the first line takes its share of the full flow, the second — of
       * what remains, the third — of the remainder after two. A line's multiplier is
       * the product of the "remainders" of all previous ones.
       *
       * 🔴 THE SHARE IS TAKEN FROM THE LINE (`shareMid`), NOT RECONSTRUCTED FROM THE
       * SUM. The earlier reverse arithmetic `amount.high / revenue` relied on the
       * line having exactly four known factors — and would have broken silently once
       * margin entered the formula.
       */
      let остаток = 1;
      for (const line of lines) {
        applyFactor(line, 'остаток потока после строк выше', остаток, false);
        остаток *= Math.max(0, 1 - Math.min(1, line.shareHigh));
      }
    } else {
      lines.forEach((line, i) => {
        if (i === 0) return;
        applyFactor(line, 'уже частично посчитано выше', OVERLAP.timeOverlapFactor, line.channel === 'time');
      });
    }
  }

  const counted = (): LossLine[] => raw.filter((l) => !l.absorbed);
  const sumHigh = (lines: LossLine[], pick: (l: LossLine) => Range | null): number =>
    lines.reduce((acc, l) => acc + (pick(l)?.high ?? 0), 0);

  /**
   * THE CAPACITY CAP COMPRESSES THE LINES, NOT THE TOTAL.
   *
   * 🔴 The earlier version clamped only the total, which produced three lies at
   * once (all measured on live code):
   *  1. the breakdown column stopped adding up to the header — a gap of up to
   *     ×52, while the page promises exactly this: "recompute it yourself";
   *  2. with `low > ceiling` the bottom also became the cap and the range
   *     collapsed to a point — while the label claimed "the UPPER bound is limited";
   *  3. hours were cut but the money for the same hours was not: two different
   *     amounts of work on one screen.
   *
   * Now the compression coefficient is applied to every line, and the invariant
   * "sum of lines = total" holds in any configuration.
   *
   * Channels are limited by DIFFERENT things: manual work hits the time budget,
   * flow losses and risk events hit revenue. Treating labour costs as a share of
   * revenue was a mistake: a single line "3–5 h/week × $10–15" gave a total
   * BELOW itself.
   */
  const timeCeiling = scale.employees * CAPACITY.hoursPerEmployeeMonth * CAPACITY.maxShareOfTime;
  const profitCeiling = monthlyProfit(scale).high * CAPACITY.maxShareOfMargin;

  const hoursHigh = sumHigh(counted(), (l) => l.hours);
  const kTime = hoursHigh > timeCeiling && hoursHigh > 0 ? timeCeiling / hoursHigh : 1;
  if (kTime < 1) {
    // money of the `time` channel is the same hours at the rate, they shrink together
    for (const line of raw) if (line.hours) applyFactor(line, 'предел рабочего времени', kTime, true);
  }

  const profitHigh = sumHigh(
    counted().filter((l) => l.channel !== 'time'),
    (l) => l.amount,
  );
  const kMoney = profitHigh > profitCeiling && profitHigh > 0 ? profitCeiling / profitHigh : 1;
  if (kMoney < 1) {
    for (const line of raw) {
      if (line.channel === 'time') continue;
      applyFactor(line, 'предел вашей прибыли', kMoney, false);
    }
  }

  /**
   * OVERALL CAP: the total of all channels, labour included, does not exceed
   * `maxTotalShareOfMargin` × `moneyBase`. Introduced against "852% of revenue"
   * for a micro-company.
   *
   * 🔴 RESTORED — REMOVING IT AS "DECORATIVE" WAS A MISTAKE. At the time a
   * measurement showed that the cap never binds on the presets, and the
   * mutation "remove it" survived the suite. The conclusion "the guard guards
   * nothing" was wrong: on the presets the invariant held thanks to the
   * DISCRETENESS OF THE GRID, not by construction. Findings: maximum on the grid
   * 0.792 against a 0.8 threshold; off the grid (₾, 8 people, 100 leads, margin
   * 0.15, check ₾2,987, all symptoms, maximum refinements) — 0.8025; changing
   * the ₽ rate for up to 5 people 600–900 → 600–1000 gave 2,010 violations,
   * `PAYROLL_COVERAGE` 0.5 → 0.35 gave 36,115, and all tests were green. Lesson:
   * a guard that does not bind on the presets is not yet decorative — check off
   * the grid and under config edits. Locks: an off-grid scene where SPECIFICALLY
   * this cap binds, and "the cap does not bind on the presets" (an emergency
   * brake, not the answer formula).
   *
   * The base is `moneyBase`, not profit: on disagreeing answers a cap on profit
   * alone gave ×0.006 ("267 hours cheaper than $100"). Hence two labels:
   * consistent answers — "limit of your profit", disagreeing ones — "limit of
   * company size" (the base there is payroll, not profit).
   *
   * 🔴 HOURS ARE NOT TOUCHED (`hourly: false`). The earlier common multiplier
   * compressed hours too: measured — seven symptoms about manual work gave
   * "5–9 hours", while the same seven plus seven more about flow and risks gave
   * "4–9 hours". The user marked MORE pain and got FEWER hours. Hours are
   * limited only by the time budget.
   */
  const totalHigh = sumHigh(counted(), (l) => l.amount);
  const totalCeiling = moneyBase(scale) * CAPACITY.maxTotalShareOfMargin;
  const kTotal = totalHigh > totalCeiling && totalHigh > 0 ? totalCeiling / totalHigh : 1;
  if (kTotal < 1) {
    const label = consistencyOf(scale).ok ? 'предел вашей прибыли' : 'предел размера компании';
    for (const line of raw) applyFactor(line, label, kTotal, false);
  }

  const capped = { time: kTime < 1, money: kMoney < 1 || kTotal < 1 };

  // the total is assembled AFTER compression — from the same lines the user sees
  let money: Range = { low: 0, high: 0 };
  let hours: Range = { low: 0, high: 0 };
  for (const line of counted()) {
    money = addRange(money, line.amount);
    if (line.hours) hours = addRange(hours, line.hours);
  }

  return {
    lines: raw,
    money,
    /**
     * Zero stays zero. `roundRange` lifts the bottom to the currency step — right
     * for an estimate, but with an empty selection it would produce "$100–200 per
     * month" where the user ticked no symptom at all.
     */
    moneyRounded: money.high > 0 ? roundRange(money, scale.currency.step) : { low: 0, high: 0 },
    belowStep: money.high > 0 && isBelowStep(money, scale.currency.step),
    hours,
    currency: scale.currency,
    /**
     * Scale questions + COUNTED symptoms.
     *
     * 🔴 All passed ids used to be taken, including unknown ones: a set of two
     * typos and one real symptom gave "Estimate based on 6 of your answers" with
     * one line in the breakdown. The number under the verdict must match what the
     * user actually sees.
     */
    answersUsed: new Set(raw.map((l) => l.symptomId)).size + SCALE_QUESTION_COUNT,
    symptomsUsed: new Set(raw.map((l) => l.symptomId)).size,
    capped,
    precision: {
      refined: counted().filter((l) => l.refined).length,
      total: counted().length,
      spread: money.low > 0 ? money.high / money.low : 0,
    },
  };
}

/**
 * First steps for the most expensive zones.
 *
 * 🔴 MOVED OUT OF THE COMPONENT. While the choice lived inside `ResultScreen`
 * nobody tested it: the mutations `MAX_STEPS = 0` (the "Where to start" block
 * goes empty on the live page) and `stepForZone → FIRST_STEPS[0]` (all three
 * steps identical) both survived the full test suite. Screen logic must live
 * where a lock can be put on it.
 */
export function pickSteps(est: Estimate): FirstStep[] {
  const seen = new Set<ZoneId>();
  const steps: FirstStep[] = [];
  for (const { zone } of zoneTotals(est)) {
    // the limit is checked BEFORE adding: otherwise `MAX_STEPS = 0` still gave one
    // step and the "zero the limit" mutation survived the test
    if (steps.length >= MAX_STEPS) break;
    if (seen.has(zone)) continue;
    seen.add(zone);
    const step = stepForZone(zone);
    if (step) steps.push(step);
  }
  return steps;
}

/** Sums by zone — the first steps are chosen from them. Counted lines only. */
export function zoneTotals(est: Estimate): Array<{ zone: ZoneId; amount: Range }> {
  const byZone = new Map<ZoneId, Range>();
  for (const line of est.lines) {
    if (line.absorbed) continue;
    const prev = byZone.get(line.zone) ?? { low: 0, high: 0 };
    byZone.set(line.zone, addRange(prev, line.amount));
  }
  return [...byZone.entries()]
    .map(([zone, amount]) => ({ zone, amount }))
    .sort((a, b) => b.amount.high - a.amount.high);
}
