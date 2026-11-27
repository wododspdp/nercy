/**
 * From the "Scheme" window into a Reference card. Every place of the window that shows a mechanism
 * or a run result leads to ITS OWN card (not to a general section). The table is the single source:
 * `ref-links.test.ts` checks that every card exists in the reference.
 */
import { GLOSSARY, REF_FORMULAS, REF_METRICS, REF_PRINCIPLES, REF_TERMS } from '@ops/tasks';

export const REF_LINK = {
  /** cause of waiting at a step: not on shift / all busy / blocked / other */
  waitCause: 't-wait-cause',
  /** work dispatch: any free person / by list / wait for one's own */
  dispatch: 't-dedicated-assignment',
  /** a person's shift rows */
  shifts: 't-staffing-schedule',
  /** "present 0.8" */
  presence: 't-presence-probability',
  /** "on call 30" */
  onCall: 't-on-call',
  /** presence coherence (once a day / 12 h) */
  presenceBlock: 't-presence-block',
  /** a job type's own route share */
  classShare: 't-job-class',
  /** calibration targets */
  calibration: 't-calibration',
  /** money on findings — its own card (t-cost-of-delay is a single phrase, not about losses and marks) */
  money: 't-findings-money',
  /** "waiting hour" in finding prices */
  waitPrice: 't-cost-of-delay',
  /** "lost job" in finding prices */
  lostPrice: 't-loss-vs-wait',
  /** flow time by type, p50 / p95 */
  leadP95: 't-percentile',
} as const satisfies Record<string, string>;

export type RefLinkKey = keyof typeof REF_LINK;

/** Link label — the card's Russian name (or the id if there is no card: a test catches that). */
export function refTitle(id: string): string {
  // links also lead to metrics, formulas, principles and the core — not only to terms
  return REF_TERMS.find((t) => t.id === id)?.ru
    ?? REF_METRICS.find((t) => t.id === id)?.ru
    ?? REF_FORMULAS.find((t) => t.id === id)?.ru
    ?? REF_PRINCIPLES.find((t) => t.id === id)?.ru
    ?? GLOSSARY.find((t) => t.id === id)?.term
    ?? id;
}
