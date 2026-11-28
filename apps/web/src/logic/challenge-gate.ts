/**
 * THE "CAN IT BE SUBMITTED" DECISION — SEPARATE FROM THE MARKUP.
 *
 * Before this module the condition lived right in the submit button's
 * `disabled={...}`. That spot was fixed twice, and both times the test ended
 * up one layer BELOW the screen:
 *
 *  · the button went dark because of `issues` — validation against the
 *    BUILDER's window, although submission always runs on its own
 *    (`CHALLENGE_RUN` × hidden seeds). Measured: at R=50 the button went dark
 *    from horizon ≈25 040 with the text "сеть слишком тяжёлая" (network too
 *    heavy), while the submission itself fitted its budget with a ×3.1 margin;
 *  · later, the same defect moved from the message into `disabled`.
 *
 * Store checks (`submitChallenge`) do not catch this: they run AFTER the click,
 * and the defect is that clicking is impossible. So the decision lives here
 * and is locked by mutation tests, and the panel only has to print what this
 * module returned.
 */
import { validateSandbox, type SandboxNet } from './sandbox.js';
import {
  networkCost, challengeIssues, CHALLENGE_RUN, CHALLENGE_EVENT_BUDGET, type SandboxChallenge,
} from './sandbox-challenges.js';

export interface ChallengeGate {
  canSubmit: boolean;
  /** a calculation is running — submission is not possible, but this is not a complaint about the build */
  busy: boolean;
  /** why not — in the same text that is shown to the user */
  blockers: string[];
  cost: number;
  /**
   * Going over budget is NOT a blocker, deliberately: you can submit over
   * budget, and the verdict will honestly say "not passed" with the numbers.
   * Disabling the button would deprive the user of the answer to "by how much
   * did I miss".
   */
  overBudget: boolean;
  /** the window AND the budget the run is measured against — the gate's OWN, not the builder's */
  gateWindow: { horizon: number; replications: number; eventBudget: number };
}

export function challengeGate(
  net: SandboxNet,
  ch: SandboxChallenge,
  opts: { running: boolean },
): ChallengeGate {
  /* 🔴 The gate must measure the WHOLE submission run, including its budget.
   With the gate's own window but the Builder's budget (2 000 000) instead of the
   submission's own (4 000 000), three checkouts in a row disabled the button
   with "~2 560 000 событий (бюджет 2 000 000)" while the submission fitted with
   a ×1.56 margin, and the screen also advised "lower λ" — a parameter locked
   by the challenge. */
  const gateWindow = {
    horizon: CHALLENGE_RUN.horizon,
    replications: ch.hiddenSeeds,
    eventBudget: CHALLENGE_EVENT_BUDGET,
  };
  // structural network errors stay the same — only the window used to compute
  // the event budget changes
  const errors = validateSandbox(net, gateWindow)
    .filter((i) => i.severity === 'error')
    /* 🔴 `where` must be kept: without it the challenge panel printed the same
     errors a SECOND TIME, now anonymous — "edge to a non-existent node" without
     saying from which station. The upper diagnosis panel names the node; here it
     would be lost exactly where the user got stuck. */
    .map((i) => (i.where !== undefined ? `[${i.where}] ${i.text}` : i.text));
  const issues = challengeIssues(net, ch);
  const blockers = [...errors, ...issues];
  const cost = networkCost(net, ch.costs);
  return {
    /* 🔴 "A calculation is running" must not sit IN THE SAME LIST as build errors,
     painted with the same ⛔ and the same alarm colour — a normal state would
     look like a refusal. It is NOT a complaint about the build but a temporary
     busy state, and it lives in a separate field. */
    busy: opts.running,
    canSubmit: blockers.length === 0 && !opts.running,
    blockers,
    cost,
    overBudget: cost > ch.budget,
    gateWindow,
  };
}
