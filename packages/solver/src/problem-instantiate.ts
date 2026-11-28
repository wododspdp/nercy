import { mulberry32, hashSeed } from '@ops/core';
import type { Problem } from '@ops/tasks';
import { buildProblem } from './problem-oracle.js';

/**
 * Problem PARAMETERIZATION (replayability).
 *
 * A problem with a `vary` field is a TEMPLATE: the engine picks concrete numbers
 * by seed on the given grid, the statement text is assembled by placeholder
 * substitution, and the reference is RECOMPUTED by the oracle. The invariant
 * "the author/LLM does not compute" holds: the author only sets bounds and step.
 *
 * Without `vary` the default instance is returned — full backward compatibility.
 */

/** How many times we try to find a sane instance before falling back to the default. */
const MAX_ATTEMPTS = 24;

/**
 * Grader tolerance for value problems (ANALYTIC class: ±10%). An instance whose
 * reference lies within this tolerance of the DEFAULT one is rejected: otherwise
 * a memorized answer passes on the "new" numbers and replayability is decoration.
 */
const ANSWER_TOLERANCE = 0.1;

/** A value on the grid [min, max] with the given step — "round", without 0.30000000000000004. */
function pickOnGrid(rng: () => number, min: number, max: number, step: number): number {
  const steps = Math.floor((max - min) / step + 1e-9);
  const k = Math.floor(rng() * (steps + 1));
  const raw = min + Math.min(k, steps) * step;
  // decimal places follow the step (step=0.05 → 2 places), then the float tail is cut off
  const decimals = Math.max(0, Math.min(6, Math.ceil(-Math.log10(step) + 1e-9)));
  return Number(raw.toFixed(decimals));
}

/** Substitutes {key} in the statement text. Numbers are printed as is (already rounded). */
function fillPlaceholders(text: string, given: Record<string, number>): string {
  return text.replace(/\{(\w+)\}/g, (m, key: string) => {
    const v = given[key];
    return v === undefined ? m : String(v);
  });
}

/**
 * Sanity of an instance. Queue formulas blow up at ρ≥1 — such numbers give
 * ∞/NaN and an "unsolvable" problem the player must not see.
 * The check is structural (on given), before the oracle is called.
 */
function isSane(given: Record<string, number>, expr: string | undefined): boolean {
  const { lambda, mu, c, rho } = given;
  if (rho !== undefined && (rho <= 0 || rho >= 1)) return false;
  if (lambda !== undefined && mu !== undefined) {
    const servers = c ?? 1;
    // M/M/1/K is a finite queue, ρ≥1 is allowed there (the system loses requests)
    const finiteQueue = expr?.startsWith('mm1k') ?? false;
    if (!finiteQueue && lambda / (servers * mu) >= 0.98) return false;
    if (lambda <= 0 || mu <= 0) return false;
  }
  return true;
}

export interface InstantiateResult {
  problem: Problem;
  /** whether the template was actually applied (false — the default was returned) */
  varied: boolean;
  /** the seed the instance was built from (for a reproducible debrief) */
  seed: number;
}

/**
 * Builds a concrete instance of a problem by seed.
 * Deterministic: the same (id, seed) → bit-for-bit the same instance.
 */
/**
 * ANTI-GAMING FOR CHOICE: THE POSITION OF THE CORRECT OPTION MUST NOT BE A HINT.
 *
 * Measured on the bank (21 multiple-choice problems, three options each): the
 * correct one was second in 16 cases, third in five, FIRST — NEVER. The "always
 * second" strategy scored **76.2 %** with no subject knowledge versus 33 % for
 * random guessing, and the rule "the first is never correct" is learned from
 * two problems.
 *
 * This is not cosmetic: a trainer where three quarters can be scored without
 * reading the statement measures memory of the bank layout, not understanding.
 * The option order is now shuffled DETERMINISTICALLY by the instance seed — the
 * same (id, seed) gives the same order (the debrief is reproducible), but across
 * the bank the position no longer means anything.
 *
 * The permutation is Fisher–Yates on its own RNG stream: it does not shift the
 * stream that picks the `vary` numbers, otherwise value problems would move
 * together with choice problems.
 */
function shuffleChoice(template: Problem, seed: number): Problem | null {
  const ask = template.ask;
  if (ask.kind !== 'choice') return null;
  const correct = template.answer?.choice;
  if (correct === undefined) return null;
  // `options` is optional in the schema: a choice problem without options has
  // nothing to shuffle, and failing silently here is not acceptable
  if (ask.options === undefined || ask.options.length < 2) return null;
  const opts = [...ask.options];
  const rng = mulberry32(hashSeed(seed, template.id, 'choice-order'));
  const order = opts.map((_, i) => i);
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const t = order[i]!;
    order[i] = order[j]!;
    order[j] = t;
  }
  const moved = order.indexOf(correct);
  if (moved < 0) return null;
  return {
    ...template,
    ask: { ...ask, options: order.map((i) => opts[i]!) },
    answer: { ...template.answer!, choice: moved },
  };
}

export function instantiateProblem(template: Problem, seed: number): InstantiateResult {
  /* The option order is shuffled BEFORE `vary` is processed: choice problems
     usually have none, and without this branch they would be returned as the
     template itself — with the memorized position of the correct answer. */
  const shuffled = shuffleChoice(template, seed);
  if (shuffled !== null) return { problem: shuffled, varied: true, seed };
  // Bank problems are ALREADY built (the oracle filled in answer.value). A second
  // buildProblem would hit its own "the author does not set value" barrier,
  // so answer is stripped before rebuilding, and without vary the problem goes as is.
  if (!template.vary || Object.keys(template.vary).length === 0) {
    return { problem: template, varied: false, seed };
  }
  const keys = Object.keys(template.vary).sort(); // fixed order → determinism
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const rng = mulberry32(hashSeed(seed, template.id, attempt));
    const given: Record<string, number> = { ...template.given };
    for (const key of keys) {
      const spec = template.vary[key]!;
      given[key] = pickOnGrid(rng, spec.min, spec.max, spec.step);
    }
    if (!isSane(given, template.ask.expr)) continue;
    // vary does not go into the instance (it is a TEMPLATE property); answer is
    // stripped — the oracle sets it again for the new numbers, otherwise the invariant barrier fires
    const { vary: _vary, answer: _answer, ...rest } = template;
    const raw = {
      ...rest,
      given,
      statement: fillPlaceholders(template.statement, given),
      ...(template.goal ? { goal: fillPlaceholders(template.goal, given) } : {}),
    };
    try {
      const problem = buildProblem(raw, `${template.id}#${seed}`);
      const v = problem.answer?.value;
      // the oracle must return a finite number — otherwise the instance is unsolvable, take the next
      if (v === undefined || !Number.isFinite(v)) continue;
      // ANTI-MEMORIZATION: if the new reference falls within the tolerance of the
      // DEFAULT instance's reference, an answer memorized last time passes — the
      // numbers changed for show only. Such combinations are rejected (the grader judges by ±10%).
      const def = template.answer?.value;
      if (def !== undefined && Number.isFinite(def) && def !== 0) {
        if (Math.abs(v - def) <= ANSWER_TOLERANCE * Math.abs(def)) continue;
      }
      return { problem, varied: true, seed };
    } catch {
      continue; // invalid pick — try another
    }
  }
  // no pick succeeded — honestly fall back to the template's default instance
  const { vary: _v, answer: _a, ...base } = template;
  const fallback = buildProblem(
    {
      ...base,
      statement: fillPlaceholders(template.statement, template.given),
      ...(template.goal ? { goal: fillPlaceholders(template.goal, template.given) } : {}),
    },
    template.id,
  );
  return { problem: fallback, varied: false, seed };
}
