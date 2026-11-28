/**
 * How to show an interval so that it cannot be misread.
 *
 * Pure logic without React: the width grade of an interval and the geometry of its
 * rendering are computed here and tested here.
 *
 * The rule: **a wide interval must look alarming, not neat.**
 * So the width grade is not decoration but an information channel, and it is encoded
 * by TWO independent channels (label + geometry), not by colour (WCAG 1.4.1).
 */

/** Width grade — by the ratio of the interval width to the estimate itself. */
export type IntervalGrade = 'narrow' | 'moderate' | 'wide' | 'wider-than-estimate' | 'unbounded';

export interface GradeInfo {
  grade: IntervalGrade;
  /** (hi−lo)/|value|. Infinity if the estimate is zero or a bound is infinite. */
  relative: number;
  /** Label — the second channel besides geometry. */
  label: string;
  /** Icon — the third channel; calm grades have none. */
  icon: string;
}

/**
 * The thresholds are chosen so that "wide" starts where the interval stops
 * supporting a decision: with a width above half of the estimate the upper and lower
 * bounds differ by a factor of 1.5 or more, and the recommendation at one bound
 * may differ from the recommendation at the other (exactly what the scenario
 * runs of the recommendation check).
 */
export function gradeInterval(value: number, lo: number, hi: number): GradeInfo {
  if (!Number.isFinite(lo) || !Number.isFinite(hi) || !Number.isFinite(value) || value === 0) {
    return { grade: 'unbounded', relative: Infinity, label: 'интервал не ограничен', icon: '⚠' };
  }
  const relative = (hi - lo) / Math.abs(value);
  if (relative > 1) {
    return { grade: 'wider-than-estimate', relative, label: 'интервал шире самой оценки', icon: '⛔' };
  }
  if (relative > 0.5) {
    return { grade: 'wide', relative, label: 'широкий интервал', icon: '⚠' };
  }
  if (relative > 0.2) return { grade: 'moderate', relative, label: 'умеренный интервал', icon: '' };
  return { grade: 'narrow', relative, label: 'узкий интервал', icon: '' };
}

/** Axis domain. An empty domain is never collapsed: otherwise there is nothing to divide by. */
export interface Domain { min: number; max: number }

/**
 * Half-width of the relative scale: the axis runs from −50% to +50% of the estimate.
 *
 * An absolute scale was a mistake of the first attempt: λ, τ, cv and W have different
 * units and different orders of magnitude, so whisker length in absolute coordinates
 * conveyed nothing — rows could not be compared with each other, and without comparison
 * the picture added nothing to the text. On a relative scale whisker length
 * means the same in every row: "by what percentage the estimate wanders".
 */
export const REL_SPAN = 0.5;

export interface RelWhisker {
  /** Deviation of the bound from the estimate as a fraction of the estimate; the sign is kept. */
  loRel: number;
  hiRel: number;
  /** Position [0..1] on the relative axis after clamping. */
  loPos: number;
  hiPos: number;
  /** The bound went off the scale — the whisker hits the edge, which is a signal in itself. */
  loClamped: boolean;
  hiClamped: boolean;
}

/** Layout of a whisker on the relative scale. The asymmetry of the interval is preserved. */
export function relWhisker(value: number, lo: number, hi: number): RelWhisker {
  const bad = !Number.isFinite(value) || value === 0;
  const rel = (b: number): number => {
    if (bad || !Number.isFinite(b)) return NaN;
    return (b - value) / Math.abs(value);
  };
  const loRel = rel(lo);
  const hiRel = rel(hi);
  const pos = (r: number, fallback: number): { p: number; clamped: boolean } => {
    if (!Number.isFinite(r)) return { p: fallback, clamped: true };
    const c = r < -REL_SPAN ? -REL_SPAN : r > REL_SPAN ? REL_SPAN : r;
    return { p: (c + REL_SPAN) / (2 * REL_SPAN), clamped: c !== r };
  };
  const l = pos(loRel, 0);
  const h = pos(hiRel, 1);
  return { loRel, hiRel, loPos: l.p, hiPos: h.p, loClamped: l.clamped, hiClamped: h.clamped };
}

/**
 * Domain for a signed quantity (Δprofit).
 *
 * Exactly one invariant is mandatory: **zero is in the frame and not at the very edge** —
 * beyond it a gain becomes a loss, and "the interval reaches zero" must be read from
 * the geometry, not from a label.
 *
 * The domain is NOT made symmetric. The first version took ±max by absolute value, and
 * on a typical artifact (all gains positive) exactly half of the frame was always
 * empty — a geometry measurement showed bars in the x range 124…188 with a width of
 * 210 and zero at 105. Half the width wasted means half the resolution exactly
 * where the variants need to be compared with each other.
 */
export function signedDomain(values: Array<{ lo: number; hi: number }>): Domain {
  let lo = 0;
  let hi = 0;
  for (const v of values) {
    if (Number.isFinite(v.lo)) { lo = Math.min(lo, v.lo); hi = Math.max(hi, v.lo); }
    if (Number.isFinite(v.hi)) { lo = Math.min(lo, v.hi); hi = Math.max(hi, v.hi); }
  }
  const span = hi - lo;
  if (!(span > 0)) return { min: -1, max: 1 };
  // padding on each side so that neither zero nor the outermost tick sticks to the frame
  const pad = span * 0.08;
  return { min: lo - pad, max: hi + pad };
}

/** Fraction [0..1] of a point's position on the domain. It never leaves the range — otherwise the whisker would leave the frame. */
export function fraction(domain: Domain, v: number): number {
  const span = domain.max - domain.min;
  if (!(span > 0) || !Number.isFinite(v)) return 0;
  const f = (v - domain.min) / span;
  return f < 0 ? 0 : f > 1 ? 1 : f;
}

/** Whether the interval crosses zero — i.e. whether the sign of the conclusion changes between the bounds. */
export function crossesZero(lo: number, hi: number): boolean {
  return Number.isFinite(lo) && Number.isFinite(hi) && lo <= 0 && hi >= 0;
}
