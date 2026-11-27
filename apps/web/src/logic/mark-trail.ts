/**
 * Marks carried through the chain "variant → fit → optimization → report".
 *
 * A step of the chain changes numbers of the network. The mark of such a number used to lose its meaning silently:
 * the sources ("expert", "MES") referred to the previous number and were removed (`originOf` sees `at` ≠ the number),
 * and WHO changed the number was recorded nowhere — the report said "assumed" without a word. A transition share
 * renormalized after a fitted neighbour changed silently.
 *
 * Here there is one rule for all steps: a number changed by a step gets a `trail` entry — the step, from → to, what was
 * done and WHAT the mark was before the step (`was`: kind, sources, range, "decided"). The mark after the step is honest
 * for the new number: "measured" → "assumed" (the new number was not measured), "not set" → "assumed" (the step set the
 * number), "decided" is removed (the decision was about the previous number), the sources of the previous number go to
 * `was`, not to confidence. `at` = the new number: the next manual edit is again visible as an edit. Numbers the step
 * did not touch do not change in any way.
 *
 * Marks are not part of the network hash (`hashNetwork` strips them) — run results do not change because of the trail.
 */
import type { SandboxNet } from './sandbox.js';
import { TAG_LABEL, markedNumber, paramValue, sameMarkedNumber, setMark, type ParamMark, type ParamTag } from './param-marks.js';
import { markablePaths } from './assumptions.js';
import type { SourceTag } from './vars/types.js';

export type TrailStepKind = 'variant' | 'calibration' | 'lever';
export const TRAIL_STEP_LABEL: Record<TrailStepKind, string> = { variant: 'вариант', calibration: 'подгонка', lever: 'оптимизация' };

/** The mark of a number before the step — without the trail (the trail is stored once, in the mark itself). */
export interface TrailWas {
  tag: ParamTag | null;
  source?: string;
  sources?: SourceTag[];
  lo?: number;
  hi?: number;
  decided?: true;
}

export interface TrailEntry {
  step: TrailStepKind;
  /** what was done, in words (Russian in the product): "lever hire", "fitted to leadP50=5", "renormalized after QC.to.MAKE" */
  note: string;
  /** the number before the step; null — there was no number (the path appeared) */
  from: number | null;
  to: number;
  was: TrailWas;
}

/** Trail length limit: beyond it old entries are collapsed (a chain of a hundred edits is a log, not a report). */
export const TRAIL_MAX = 20;

function wasOf(m: ParamMark | undefined): TrailWas {
  if (m === undefined) return { tag: null };
  return {
    tag: m.tag,
    ...(m.source !== undefined ? { source: m.source } : {}),
    ...(m.sources !== undefined && m.sources.length > 0 ? { sources: m.sources } : {}),
    ...(m.lo !== undefined ? { lo: m.lo } : {}),
    ...(m.hi !== undefined ? { hi: m.hi } : {}),
    ...(m.decided === true ? { decided: true as const } : {}),
  };
}

/** Paths whose numbers could have changed: all marks and all numbers the model reads — before and after. */
function candidatePaths(before: SandboxNet, after: SandboxNet): string[] {
  // with an arrival profile the engine does not read the λ field (it is not in `markablePaths`), but the λ mark is about
  // the scale of the profile (`markedNumber` — the profile mean). So λ is among the candidates: a step editing the
  // profile must leave a trail on a marked λ
  const lambda = before.source.profile !== undefined || after.source.profile !== undefined ? ['source.lambda'] : [];
  // hiring is a change of staff; a person without a rate has no number of their own. A hired person still has numbers —
  // the speeds by step (`person.<id>.skill.<step>`, a copy of the template): the trail on them shows in the report that the step added a person
  const had = new Set((before.resources ?? []).map((r) => r.id));
  const hired = (after.resources ?? []).filter((r) => !had.has(r.id)).flatMap((r) => Object.keys(r.skills).map((s) => `person.${r.id}.skill.${s}`));
  return [...new Set([...Object.keys(before.params ?? {}), ...Object.keys(after.params ?? {}), ...markablePaths(before), ...markablePaths(after), ...lambda, ...hired])].sort();
}

/**
 * Carries marks through a step: `after` is the network after the step (its marks are as they were before the step — the
 * step did not edit them). `noteOf(path)` — what the step did to this number (`note` by default).
 */
export function carryMarks(before: SandboxNet, after: SandboxNet, step: TrailStepKind, note: string, noteOf?: (path: string) => string | undefined, copiedFrom?: (path: string) => string | undefined): SandboxNet {
  let out = after;
  for (const p of candidatePaths(before, after)) {
    const a = markedNumber(before, p);
    const b = markedNumber(after, p);
    if (b === undefined || !Number.isFinite(b)) continue; // there is no number after the step — nothing to attach the mark to (pruneMarks decides separately)
    // the staleness tolerance (1e-3) does not fit here — five steps of ×1.0009 silently erased the mark
    // (each one "the same", but the sum is stale); the trail records ANY edit by a step except float noise
    if (a !== undefined && (a === b || (sameMarkedNumber(p, a, b) && Math.abs(a - b) <= 1e-9 * Math.max(Math.abs(a), Math.abs(b), 1)))) continue;
    const src = a === undefined ? copiedFrom?.(p) : undefined;
    const prev = out.params?.[p] ?? (src !== undefined ? before.params?.[src] : undefined);
    // the trail holds the number in the same units as the mark value (the λ field, not the profile mean);
    // staleness (`at`) is still checked against the effective number (`markedNumber`)
    const fa = a === undefined ? undefined : paramValue(before, p) ?? a;
    const entry: TrailEntry = { step, note: noteOf?.(p) ?? (src !== undefined ? `${note}; число скопировано с «${src}»` : note), from: fa === undefined ? null : fa, to: paramValue(after, p) ?? b, was: wasOf(prev) };
    const trail = [...(out.params?.[p]?.trail ?? []), entry];
    const tag: ParamTag = prev === undefined || prev.tag === 'measured' || prev.tag === 'gap' ? 'assumed' : prev.tag;
    const next: ParamMark = {
      tag,
      ...(prev?.lo !== undefined ? { lo: prev.lo } : {}),
      ...(prev?.hi !== undefined ? { hi: prev.hi } : {}),
      at: b,
      trail: trail.length > TRAIL_MAX ? trail.slice(trail.length - TRAIL_MAX) : trail,
    };
    // a range the new number has left is no longer this number's range: we keep it, but not silently — `setMark` checks the bounds
    out = setMark(out, p, next);
  }
  return out;
}

/** A trail entry in words (for the report and hints). */
export function trailLine(e: TrailEntry): string {
  const n = (x: number | null) => (x === null ? '—' : String(+x.toPrecision(6)));
  const was = e.was.tag === null ? 'без метки' : `была «${TAG_LABEL[e.was.tag]}»${(e.was.sources ?? []).length > 0 ? ` (${e.was.sources!.map((s) => s.kind + (s.note !== undefined ? `: ${s.note}` : '')).join('; ')})` : ''}${e.was.decided === true ? ', решено' : ''}`;
  return `${TRAIL_STEP_LABEL[e.step]}: ${n(e.from)} → ${n(e.to)} — ${e.note}; ${was}`;
}
