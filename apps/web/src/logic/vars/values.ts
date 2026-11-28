/**
 * VARIABLE VALUES: point value, confidence derived from sources, disagreement between
 * sources, series of dated snapshots. Pure functions; inputs are not mutated.
 */
import type { Confidence, Snapshot, SourceTag, VarValue } from './types';

/**
 * Point value: a number → itself; three points → typical; a series → the value with the
 * latest date (for equal dates, the last one in the array). Empty series → NaN.
 */
export function pointValue(v: VarValue): number {
  switch (v.kind) {
    case 'number':
      return v.value;
    case 'range':
      return v.range.typical;
    case 'series': {
      let best: Snapshot | null = null;
      for (const p of v.points) if (best === null || p.date >= best.date) best = p;
      return best === null ? NaN : best.value;
    }
  }
}

/**
 * Confidence:
 *   decided=true                          → 'decided' (set by a person);
 *   at least one source of kind 'log'     → 'confirmed' (a log is an objective measurement);
 *   ≥2 DIFFERENT sources                  → 'confirmed';
 *   otherwise (0 or 1 source)             → 'draft'.
 * "Different" means a different KIND. Two interviews are still one kind of source
 * (people's words) and do not count as confirmation: otherwise the same opinion
 * recorded twice would raise confidence. Likewise two kinds from the same role are
 * one person, not a confirmation.
 */
export function confidenceOf(sources: SourceTag[], decided?: boolean): Confidence {
  if (decided) return 'decided';
  if (sources.some((s) => s.kind === 'log')) return 'confirmed';
  // Two kinds from the SAME role are still one person (the "dispatcher" said it and entered it in the
  // spreadsheet himself); two sources of different kinds not attributed to the same role are required.
  // Roles are compared case-insensitively, trimmed, with ё=е and inner whitespace collapsed.
  const who = (s: SourceTag): string | null => { const r = s.role?.trim().toLowerCase().replace(/ё/g, 'е').replace(/\s+/g, ' '); return r ? r : null; };
  for (let i = 0; i < sources.length; i++) {
    for (let j = i + 1; j < sources.length; j++) {
      const a = sources[i]!; const b = sources[j]!;
      if (a.kind === b.kind) continue;
      const ra = who(a); const rb = who(b);
      if (ra !== null && ra === rb) continue;
      return 'confirmed';
    }
  }
  return 'draft';
}

export interface Disagreement {
  disagree: boolean;
  /** relative spread (max−min)/max(|max|,|min|); 0 when there is nothing to compare */
  spread: number;
  min: number;
  max: number;
}

/**
 * Source disagreement marker. Rule: take the point values (pointValue) of all
 * records, drop non-finite ones; spread = (max−min)/max(|max|,|min|).
 * Disagreement means the spread is STRICTLY greater than threshold (a fraction, e.g. 0.2 = 20%).
 * Fewer than two finite values, or all zeros → no disagreement (spread 0).
 * The meaning of the quantities is not interpreted, only the numbers.
 */
export function sourcesDisagree(
  values: Array<{ source: SourceTag; value: VarValue }>,
  threshold: number,
): Disagreement {
  const xs = values.map((v) => pointValue(v.value)).filter(Number.isFinite);
  if (xs.length < 2) return { disagree: false, spread: 0, min: xs[0] ?? NaN, max: xs[0] ?? NaN };
  const min = Math.min(...xs);
  const max = Math.max(...xs);
  const denom = Math.max(Math.abs(max), Math.abs(min));
  const spread = denom === 0 ? 0 : (max - min) / denom;
  return { disagree: spread > threshold, spread, min, max };
}

/** A new series with the snapshot added: ordered by date; the same date replaces. */
export function addSnapshot(series: Snapshot[], snap: Snapshot): Snapshot[] {
  const out = series.filter((p) => p.date !== snap.date);
  out.push({ ...snap });
  out.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  return out;
}

/**
 * Series value at a date: the last snapshot with date ≤ date (a value holds until the
 * next snapshot). Before the first snapshot → undefined. ISO yyyy-mm-dd dates
 * are compared as strings.
 */
export function valueAt(series: Snapshot[], date: string): number | undefined {
  let best: Snapshot | undefined;
  for (const p of series) if (p.date <= date && (best === undefined || p.date >= best.date)) best = p;
  return best?.value;
}
