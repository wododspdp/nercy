import { checkAnalytic, checkExact } from '@ops/analytic';
import type { Problem } from '@ops/tasks';

/**
 * Theory gate: grading of a block's theory minimum. Simulation is NOT available — only
 * theory + the reference book. Pass threshold ≥80%.
 *  - value: the player's answer against the ENGINE REFERENCE (oracle) by toleranceRule;
 *  - choice (trap): exact index match.
 *
 * DELIBERATE: value problems are graded 'analytic' (±10%) by default, even when the
 * quantity is an exact identity (L, Wq). This is leniency for the player's HAND calculation
 * (8.9 instead of 9 must not fail someone who knows the formula). It has nothing to do with
 * the engine's internal precision — it is a tolerance on a HUMAN answer, not on analytic vs analytic.
 */

export const GATE_PASS = 0.8;

/**
 * HOW MANY PROBLEMS MUST BE SOLVED CORRECTLY in a block of `total`.
 *
 * The screen used to promise "≥80 %", and that promise diverged from the truth. In a
 * block of three problems 0.8 means 3 out of 3 — not a single mistake; six blocks out
 * of fourteen are like that. A percentage is honest as a formula and false as a promise:
 * a person reads "one mistake is allowed" when none is. Hence a number.
 *
 * This used to be `Math.ceil(total*GATE_PASS - 1e-9)`, justified as "an epsilon against
 * binary representation: 0.8·5 = 4.000000000000001". The justification is FALSE, and at
 * this threshold the epsilon itself is DEAD — measured:
 *   • `5 * 0.8 === 4` → true (the product is exact, there is no tail);
 *   • over n = 1..1,000,000: mismatches between `ceil(n*0.8 - 1e-9)` and
 *     `ceil(n*0.8)` — ZERO; n where `n*0.8` is even a hair above an integer — ZERO.
 * At ANOTHER threshold the prop would be alive: at 0.55 and n = 100 the product is
 * 55.00000000000001, and a bare `ceil` would give 56 instead of 55. So the epsilon treated
 * a symptom of the chosen formula, not the cause, and did so under a false explanation.
 *
 * So this is not a formula with a prop but THE VERY SAME CONDITION that `gradeGate`
 * judges by: the smallest k such that `k / total >= GATE_PASS`. The number on the screen
 * matches the grading outcome by construction — at any threshold and without floating-point
 * arithmetic on a product. The loop is cheap: a bank block has a handful of problems.
 */
export function gateNeeded(total: number): number {
  if (total <= 0) return 0;
  for (let k = 0; k <= total; k++) if (k / total >= GATE_PASS) return k;
  return total; // unreachable when GATE_PASS <= 1; a safeguard against a threshold > 1
}

export interface GateAnswer {
  value?: number;
  choice?: number;
  order?: number[];
}

export interface GateVerdict {
  id: string;
  ok: boolean;
}

export interface GateResult {
  verdicts: GateVerdict[];
  correct: number;
  total: number;
  score: number;
  passed: boolean;
}

/** Whether one problem is answered correctly. value → toleranceRule; choice → exact index. */
export function gradeProblem(p: Problem, ans: GateAnswer): boolean {
  if (p.ask.kind === 'value') {
    if (ans.value === undefined || p.answer?.value === undefined) return false;
    const chk = p.answer.toleranceRule === 'exact'
      ? checkExact(ans.value, p.answer.value)
      : checkAnalytic(ans.value, p.answer.value);
    return chk.ok;
  }
  if (p.ask.kind === 'order') {
    // order — exact match of the step permutation (deterministic check)
    const truth = p.answer?.order;
    if (!ans.order || !truth || ans.order.length !== truth.length) return false;
    return ans.order.every((v, i) => v === truth[i]);
  }
  return ans.choice !== undefined && ans.choice === p.answer?.choice;
}

/** Grades a block's gate. passed ⇔ score ≥ 0.8. */
export function gradeGate(problems: Problem[], answers: Record<string, GateAnswer>): GateResult {
  const verdicts = problems.map((p) => ({ id: p.id, ok: gradeProblem(p, answers[p.id] ?? {}) }));
  const correct = verdicts.filter((v) => v.ok).length;
  const total = problems.length;
  const score = total > 0 ? correct / total : 0;
  return { verdicts, correct, total, score, passed: score >= GATE_PASS };
}
