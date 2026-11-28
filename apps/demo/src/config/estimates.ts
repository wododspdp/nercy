/**
 * ESTIMATE COEFFICIENTS. Edited by the site owner — this is the only place with numbers.
 *
 * Three rules that are held here by construction, not by promise:
 *
 * 1. **EVERYTHING IS A RANGE.** Every coefficient is `[low, high]`, so the
 *    result physically cannot come out as an exact number like "$4 217". An
 *    exact figure from approximate answers is deception, and it breaks at the
 *    first question in a meeting.
 * 2. **THE NUMBER IS DERIVABLE.** No coefficient is "just taken": each states
 *    what it means and where the logic comes from. The row on screen shows the
 *    factors, and a director can recompute it in their head.
 * 3. **NO DOUBLE COUNTING.** If several symptoms land on one node, ONE goes
 *    into the sum — the one with the largest upper bound
 *    (`dedupe: 'max-per-node'`). Three wordings of one pain do not triple the money.
 *
 * The default ranges are deliberately cautious: better to underestimate and
 * keep trust than to show a nice figure the owner will not recognise as theirs.
 *
 * 🔴 THE WIDTH OF THE RANGE IS ALSO A QUALITY PARAMETER. The first version
 * gave a spread of 3.6× ("$3.3–12k"): formally honest but useless in a
 * meeting — such an estimate can be neither disputed nor used. The
 * coefficients are narrowed so that the total fits in roughly 2.5× (lock:
 * `estimate.test.ts`). They can be widened back, but then the lock has to be
 * loosened too — so the decision will be a conscious one.
 */

export type LossChannel = 'leak' | 'time' | 'risk';

/**
 * TOLERANCE AROUND A REFINED VALUE.
 *
 * When a person substitutes their own number for a typical coefficient, the
 * range does not disappear — they estimate from memory, not from an export.
 * But it becomes noticeably narrower than the typical one: the typical spread
 * says "we do not know your business", the refined one says "we do not know
 * how accurate your memory is".
 *
 * This difference is what gives the second pass its meaning: the more is
 * refined, the narrower the final range and the more it is THEIR number, not ours.
 */
export const REFINED_TOLERANCE = 0.18;

/** Refinement options for each channel — what the person picks in the row. */
export const REFINE_OPTIONS = {
  /** share of the flow lost at this node */
  leak: [0.03, 0.07, 0.12, 0.2, 0.3],
  /** hours per week spent on this manual work */
  time: [1, 3, 6, 10, 16],
  /** how many times a year it really happens (converted to a monthly probability) */
  riskPerYear: [1, 3, 6, 12],
} as const;

export interface Range {
  low: number;
  high: number;
}

export interface Currency {
  code: string;
  symbol: string;
  /**
   * how many units of this currency are in one base unit (USD). Affects ONLY the
   * rates from this file: the person enters the average check already in the
   * selected currency. The rate is approximate and does not change the order of
   * magnitude of the estimate — edit it here.
   */
  perBase: number;
  /** rounding step of the final range: the figures are large, the precision is illusory */
  step: number;
  /**
   * This labour market's OWN hourly rate. If set, it is used and the exchange
   * rate is not applied to the rate (see `HOURLY_COST_BY_STAFF` and `hourlyCostIn`).
   */
  hourly?: ReadonlyArray<{ upTo: number; rate: Range }>;
}

/**
 * 🔴 THE HOURLY RATE IS NOT CONVERTED BY THE EXCHANGE RATE — EACH MARKET HAS ITS OWN.
 *
 * What happened: for the answer "6–15 people" the page declared a minimum
 * payroll of ₾54 432, i.e. ₾5 443 per person per month. The number was not
 * invented — it is $12/hour × 168 h × the rate 2.7. But an exchange rate
 * converts MONEY, not the level of pay: an hour in Tbilisi does not cost the
 * same as in New York, merely recomputed in lari.
 *
 * There was no formal error in the model (the share of combinations where the
 * "answers do not add up" guard fires is the same in all currencies — 35.2 % /
 * 35.4 % / 35.0 % on the grid of 625 preset combinations: the check is also
 * converted by the rate). The defect is in PLAUSIBILITY: the rate is shown
 * right in the estimate row, and a reader who knows their market discards the
 * whole column on seeing a foreign figure. The model had already heard "I have
 * nobody cheaper than $25/hour" — back then the levels were split by staff
 * size, now by market.
 *
 * ⚠ THE NUMBERS BELOW ARE A REFERENCE, NOT A MEASUREMENT. The owner edits
 * them: this is the full cost of an hour (with all taxes and overheads), not
 * "salary / 168". The levels are the same as in the base table: who actually
 * does the manual work at that staff size.
 */
const GEL_HOURLY: ReadonlyArray<{ upTo: number; rate: Range }> = [
  { upTo: 5, rate: { low: 15, high: 22 } },
  { upTo: 15, rate: { low: 20, high: 30 } },
  { upTo: 40, rate: { low: 28, high: 40 } },
  { upTo: Number.POSITIVE_INFINITY, rate: { low: 35, high: 50 } },
];

const RUB_HOURLY: ReadonlyArray<{ upTo: number; rate: Range }> = [
  { upTo: 5, rate: { low: 600, high: 900 } },
  { upTo: 15, rate: { low: 750, high: 1100 } },
  { upTo: 40, rate: { low: 950, high: 1400 } },
  { upTo: Number.POSITIVE_INFINITY, rate: { low: 1200, high: 1800 } },
];

export const CURRENCIES: readonly Currency[] = [
  { code: 'USD', symbol: '$', perBase: 1, step: 100 },
  { code: 'GEL', symbol: '₾', perBase: 2.7, step: 250, hourly: GEL_HOURLY },
  { code: 'RUB', symbol: '₽', perBase: 90, step: 5000, hourly: RUB_HOURLY },
];

export const DEFAULT_CURRENCY = 'USD';

/** Weeks per month. 52/12 — so that "per week" converts honestly to "per month". */
export const WEEKS_PER_MONTH = 4.33;

/**
 * Lead-to-deal conversion. Asking it on the scale screen would be one more
 * question, and the flow has to fit in three minutes; besides, owners name
 * their conversion from memory, so the precision is illusory. Hence a wide
 * range: it honestly says "we do not know your conversion", and that is
 * visible right in the estimate row.
 */
export const CONVERSION: Range = { low: 0.22, high: 0.3 };

/**
 * Share of the flow lost on a symptom of the `leak` channel, by severity level.
 * Meaning of the levels: 1 — leaking at the edges, 2 — a noticeable part is
 * lost, 3 — a leak in the main stream (the lead never gets into work at all).
 */
/**
 * 🔴 THE SHARES WERE LOWERED BY MEASUREMENT, NOT OUT OF CAUTION. The earlier
 * levels (up to 13–20% per symptom) gave, by cascade, 43.7% of gross profit
 * from JUST THREE ticked flow items — and the ceiling started to bind on the
 * third tick. That repeated exactly the mistake the model had been criticised
 * for: the answer came from the limit, not from the checklist.
 *
 * The cause was in the base: "13–20% of all leads are lost at ONE node" is an
 * estimate for a company with no lead intake at all, not for one whose leads
 * live in chats. Three such nodes in one funnel physically cannot take almost
 * half of the profit if the same model computes revenue from the whole flow.
 *
 * The new levels give, by cascade, 30.4% of profit on three flow symptoms —
 * the ceiling (0.33) does not bind there and only kicks in when all risk
 * events are added to the flow. The measurement is locked in `derivable.test.ts`.
 */
export const LEAK_SHARE: Record<1 | 2 | 3, Range> = {
  1: { low: 0.02, high: 0.04 },
  2: { low: 0.05, high: 0.08 },
  3: { low: 0.08, high: 0.13 },
};

/**
 * Hours of manual work PER WEEK for a symptom of the `time` channel, for a
 * company of `STAFF_BASELINE` people. Levels: 1 — a half-day task per week,
 * 2 — a day, 3 — work that eats more than a day every week.
 */
export const MANUAL_HOURS_PER_WEEK: Record<1 | 2 | 3, Range> = {
  1: { low: 1, high: 2 },
  2: { low: 3, high: 5 },
  3: { low: 6, high: 10 },
};

/**
 * Cost of a working hour in the BASE currency (USD), full — with all taxes and
 * overheads, not "salary / 160".
 *
 * 🔴 STEPPED BY STAFF SIZE. The earlier single range of $10–15 is the rate of
 * a worker in a small company; a measurement showed that a company of 16–40
 * people got the same figure, and the reader answered "I have nobody cheaper
 * than $25/hour". One wrong rate devalues the whole column because it is
 * visible right in the row.
 *
 * The levels follow WHO does the manual work: in a company of three it is the
 * owner or a generalist, in a company of thirty — a dedicated specialist at
 * the market rate. Conversion to the display currency uses `perBase`.
 */
export const HOURLY_COST_BY_STAFF: ReadonlyArray<{ upTo: number; rate: Range }> = [
  { upTo: 5, rate: { low: 10, high: 13 } },
  { upTo: 15, rate: { low: 12, high: 16 } },
  { upTo: 40, rate: { low: 15, high: 20 } },
  { upTo: Number.POSITIVE_INFINITY, rate: { low: 18, high: 24 } },
];

export function hourlyCostFor(employees: number): Range {
  return (HOURLY_COST_BY_STAFF.find((t) => employees <= t.upTo) ?? HOURLY_COST_BY_STAFF[HOURLY_COST_BY_STAFF.length - 1]!).rate;
}

/**
 * Hourly rate IN THE DISPLAY CURRENCY — the only entry point for the estimate.
 *
 * A currency with its own table answers with its own labour market; a currency
 * without one — with the base rate converted by the exchange rate (this is how
 * any new currency works until the owner gives it rates). Both branches return
 * a number already in the display currency, so the result must not be
 * multiplied by `perBase` outside — and there is nowhere to do it: the
 * estimate has no other path to the rate.
 */
export function hourlyCostIn(employees: number, currency: Currency): Range {
  const own = currency.hourly;
  if (own) {
    return (own.find((t) => employees <= t.upTo) ?? own[own.length - 1]!).rate;
  }
  const base = hourlyCostFor(employees);
  return { low: base.low * currency.perBase, high: base.high * currency.perBase };
}

/**
 * HOW MUCH OF THE SAVED HOURS TURNS INTO MONEY.
 *
 * 🔴 THE MOST HONEST CORRECTION OF THE MODEL. Hours of manual work used to be
 * multiplied by the rate and put into "losses" in full. The objection that
 * had no answer: "that is salary I pay anyway — what do I pocket if I remove
 * this?". And it is right: a salary is paid regardless of what the person is
 * busy with.
 *
 * A freed hour turns into money in only three ways: it was overtime or a
 * contractor (paid on top), a hire was avoided, or the hour went into work
 * that brings revenue. Taken together, less than half converts into money —
 * hence the range. The multiplier is VISIBLE in the row: it is not hidden in
 * a coefficient but shown next to the hours.
 */
export const RECOVERY: Range = { low: 0.3, high: 0.45 };

/**
 * DEPENDENCE OF MANUAL WORK ON ORDER VOLUME.
 *
 * 🔴 MEASURED: "invoices are typed by hand" gave the same 33–56 hours both at
 * 12 leads a month and at 600. The formula looked only at staff size. For some
 * work that is right (a weekly summary is compiled the same way at any flow),
 * but for "per order" work it is not, and its growth is what a founder feels
 * first when turnover grows.
 *
 * A symptom is marked `volumeSensitive` in `symptom-to-node.ts`; the
 * multiplier is bounded on both sides so that the linear formula does not
 * produce fantasy at the ends of the scale.
 */
export const VOLUME_BASELINE_LEADS = 35;
export const VOLUME_SCALING = { min: 0.5, max: 3 } as const;

/** Staff size for which the hours above are given. More people — more manual coordination. */
export const STAFF_BASELINE = 5;

/**
 * Growth of manual work with staff size. Each person above the baseline adds a
 * share of hours: agreeing among five and among twenty is different work. The
 * multiplier is capped, otherwise the linear formula produces fantasy for a
 * large staff.
 */
export const STAFF_SCALING = { perPersonAboveBaseline: 0.06, cap: 2.2 };

/** Probability that an event of the `risk` channel happens within a month. */
export const RISK_PROBABILITY: Record<1 | 2 | 3, Range> = {
  1: { low: 0.05, high: 0.07 },
  2: { low: 0.11, high: 0.15 },
  3: { low: 0.18, high: 0.25 },
};

/**
 * Cost of one such event — as a share of monthly revenue. Computed from
 * revenue rather than as an absolute amount: a stopped node in a $10k company
 * and in a $500k company costs fundamentally different money.
 */
export const RISK_EVENT_SHARE: Record<1 | 2 | 3, Range> = {
  1: { low: 0.02, high: 0.026 },
  2: { low: 0.06, high: 0.08 },
  3: { low: 0.12, high: 0.15 },
};

/**
 * How symptoms that land on ONE node are combined.
 * 'max-per-node' — only the most expensive one goes into the sum (product decision).
 */
export const DEDUPE_MODE: 'max-per-node' = 'max-per-node';

/**
 * LOSS OVERLAP — protection against double counting BY MEANING, not by node.
 *
 * 🔴 INTRODUCED AFTER A MEASUREMENT. Deduplication by node never fired:
 * fourteen symptoms sit on fourteen different nodes. Yet three of them
 * describe ONE AND THE SAME lead flow — "leads live in personal chats", "the
 * client waits half a day for a reply", "someone dropped off". Each share was
 * applied to the FULL flow and added up: 13–20% + 13–20% + 7–12% = up to 52%
 * of all leads.
 *
 * An internal contradiction of the model proved it: revenue is computed as
 * "leads × conversion × check", i.e. it assumes the company handles the whole
 * flow — while leak claimed at the same time that half of the flow never
 * reaches work. The two cannot both hold.
 *
 * Now the shares within a group combine as a CASCADE: each next one applies to
 * what is left. `1 − Π(1 − share)` is a standard sequential funnel, and it
 * never exceeds 100%.
 *
 * A cascade does not fit manual work (hours are not "the rest of the flow"),
 * so there an overlap factor is used: three symptoms about "data is
 * scattered" describe the same chasing after information.
 */
export const OVERLAP = {
  /** the share with which the SECOND and later symptoms of one time group are counted */
  timeOverlapFactor: 0.55,
} as const;

/**
 * COMMON-SENSE CEILING. Symptoms add up, a company does not: it has a finite
 * pool of time and finite revenue.
 *
 * 🔴 A MEASUREMENT, NOT CAUTION. In production, ticking all symptoms produced
 * "103–174 working hours a month": for a company of one or two people that is
 * more than the working time they have at all. Such a figure does not
 * exaggerate the problem, it kills trust in the whole page — it is enough for
 * a reader to catch the tool on one impossible number.
 *
 * The ceilings are deliberately generous: they cut off the physically
 * impossible, not the "a bit too much".
 */
/**
 * 🔴 THE CEILING MUST BE RARE. A run over all 125 preset combinations caught
 * the model on a substitution: with any two or more symptoms the ceiling
 * fired in 125 cases out of 125, and in 46 of them the total was EXACTLY the
 * share of revenue. So the page answered not "this is what your process
 * loses" but "0.6 × your turnover": the second tick almost doubled the
 * number, and the next twelve added 15%. A reader rightly asks: why fourteen
 * items then.
 *
 * The cause was not the ceiling but that it propped up an inflated model:
 * losses were counted in revenue rather than profit, and hours went into
 * money in full. After both causes were fixed the ceiling returned to its
 * role — an emergency cut of the impossible. The lock `capacity.test.ts`
 * holds this by construction: the share of combinations where the ceiling
 * binds is bounded above and checked by a run over the whole preset grid.
 */
export const CAPACITY = {
  /** working hours per month per person */
  hoursPerEmployeeMonth: 168,
  /** the maximum share of the time pool that chaos can eat */
  maxShareOfTime: 0.35,
  /**
   * What share of monthly PROFIT the flow and risk losses may amount to.
   *
   * 🔴 THE BASE CHANGED FROM REVENUE TO PROFIT together with the whole model:
   * losses are now counted in margin, and the ceiling must be measured in the
   * same. A share of revenue at a 20% margin would mean "you can lose one and a
   * half of your profits".
   *
   * 🔴 LOWERED FROM 0.5 AFTER A SURVIVING MUTATION. At 0.5 the limit turned
   * out to be UNREACHABLE: the overlap cascade limits the flow to 0.437 of
   * profit, all risk events add about 0.05 more — 0.49 in total, so the ceiling
   * never bound and the mutation "remove it" survived the whole suite. Exactly
   * this mistake had been made before with the revenue-based ceiling.
   * 0.33 is reachable when all risk events are added to the full flow, and does
   * NOT bind on the typical set or on three flow symptoms (measured).
   */
  maxShareOfMargin: 0.33,
  /**
   * Ceiling on the TOTAL as a whole, including manual work.
   *
   * 🔴 MEASURED: for a company of two people with 12 leads at $60 the manual
   * hours cost $1 840 — the estimate showed **852% of monthly revenue**.
   * Arithmetically this is possible: labour is paid regardless of revenue. But
   * on a public page such a number reads as a broken calculator.
   *
   * 🔴 THE MULTIPLIER NO LONGER TOUCHES HOURS. kTotal used to squeeze both
   * money and hours, which produced an absurdity on screen: tick SEVEN symptoms
   * about manual work — "5–9 hours"; tick the same seven plus seven more about
   * flow and risks — "4–9 hours". More ticked pain, fewer hours. Hours are
   * limited by the time pool (`maxShareOfTime`) and nothing else: revenue does
   * not affect the amount of manual work.
   *
   * 🔴 THIS CUT WAS ONCE REMOVED AS "DECORATIVE" — AND RESTORED THE SAME DAY.
   * It did not bind on the presets, but the invariant was held by the
   * discreteness of the grid (maximum 0.792), not by construction: off the grid
   * and after editing rates or `PAYROLL_COVERAGE` the total went above 0.8 with
   * green tests. It is again a multiplier from `moneyBase` (see estimate.ts),
   * an emergency one — it must not bind on the presets, and that is locked too.
   */
  maxTotalShareOfMargin: 0.8,
} as const;

/**
 * GUARD ON THE INTERNAL CONSISTENCY OF THE ANSWERS.
 *
 * 🔴 THIS IS THE ONLY PLACE WHERE THE PAGE REFUSES TO COMPUTE. Measured: the
 * combination "10 people / 100 leads / check $300" is picked in three taps and
 * looks entirely realistic. For it the model declared a payroll three times
 * the company's own revenue — and on top of that showed losses of 60% of
 * revenue. An operations director catches this with the first question:
 * "where did you get my revenue from?".
 *
 * The cause is not in the coefficients: three independent answers may simply
 * not agree with each other. Silently producing a number for them is worse
 * than saying so: a page that catches a contradiction in its own inputs looks
 * more convincing than a page that computes anything.
 *
 * The threshold comes FROM OUR OWN MEASUREMENT over the whole preset grid (625
 * combinations): at 0.5, on consistent combinations the capacity ceiling stops
 * binding for the typical set of symptoms ALTOGETHER (k = 1.00 even at the
 * minimum), i.e. the ceiling returns to the role of an emergency cut rather
 * than the formula of the answer. Below 0.3 and above 0.7 the share cut off
 * changes little (40% → 51%) — the threshold is not on a cliff.
 *
 * Computed at the LOWER hourly rate: the guard must catch an obvious
 * contradiction, not argue with the owner about salaries.
 */
export const PAYROLL_COVERAGE = 0.5;

/**
 * 🔴 THE ROW DISPLAY THRESHOLD WAS REMOVED. It hid small rows while keeping
 * them in the sum — and the person's column stopped adding up to the number in
 * the header; in some combinations EVERYTHING was hidden, and "where this
 * number comes from" turned into an empty table under a non-empty number.
 * Saving space is not worth losing verifiability: everything is shown.
 */
