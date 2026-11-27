/**
 * MAPPING SYMPTOM → TREE NODE + LOSS CHANNEL. Edited by the site owner.
 *
 * The split is deliberate: the symptom text lives in `symptoms.ts`, the model
 * lives here. The wording can be rewritten without touching the estimate, and
 * vice versa.
 *
 * `channel` — HOW the money is computed (formulas in `estimates.ts`):
 *   leak — lost leads:        leads/month × loss share × conversion × check
 *   time — manual work:       hours/week × 4.33 × hourly cost
 *   risk — failures and dependencies: monthly probability × event cost
 *
 * `severity` 1..3 — how hard the symptom hits its channel. It is a WEIGHT, not
 * money: the coefficients of each level are given as ranges in `estimates.ts`.
 *
 * ⚠ The cascade is NOT taken from here but from the tree's `pulls`: a symptom
 * must know only its own node. Otherwise the same node would pull different
 * chains depending on which symptom lit it, and the map would stop being a map.
 */
import type { LossChannel } from './estimates.js';

export interface SymptomMapping {
  symptomId: string;
  /** node id from template-tree.ts */
  nodeId: string;
  channel: LossChannel;
  severity: 1 | 2 | 3;
  /**
   * Overlap group: symptoms that describe THE SAME loss in different words.
   * Within a group the contributions are not added naively (see `OVERLAP` in
   * estimates.ts): for the flow — as a cascade over the remainder, for labour —
   * with a reducing factor. Without a group the symptom is treated as independent.
   */
  overlapGroup?: string;
  /**
   * The work is done PER ORDER — so its volume grows with the flow.
   *
   * 🔴 MEASURED: "invoices and contracts are typed by hand" showed the same
   * 33–56 hours at 12 leads a month and at 600. For a weekly summary that is
   * right (it is compiled the same way at any flow); for per-order documents it
   * is not. This is the growth a founder feels first when turnover doubles:
   * revenue doubled, and the manual work doubled with it.
   */
  volumeSensitive?: boolean;
}

export const SYMPTOM_TO_NODE: readonly SymptomMapping[] = [
  // ── one and the same incoming lead flow: a cascade, not a sum ───────────
  { symptomId: 'chat-leads', nodeId: 'traffic', channel: 'leak', severity: 3, overlapGroup: 'inbound' },
  { symptomId: 'slow-first-reply', nodeId: 'firstreply', channel: 'leak', severity: 3, overlapGroup: 'inbound' },
  { symptomId: 'lost-followup', nodeId: 'qualify', channel: 'leak', severity: 2, overlapGroup: 'inbound' },

  // ── one and the same chasing after scattered data ───────────────────────
  { symptomId: 'no-single-base', nodeId: 'base', channel: 'time', severity: 2, overlapGroup: 'scattered-data' },
  { symptomId: 'no-status', nodeId: 'progress', channel: 'time', severity: 2, overlapGroup: 'scattered-data', volumeSensitive: true },
  { symptomId: 'manual-report', nodeId: 'report', channel: 'time', severity: 2, overlapGroup: 'scattered-data' },

  /**
   * ── the same approvals by the owner ─────────────────────────────────────
   * 🔴 "price approval goes through me" and "nothing moves without me" describe
   * LITERALLY the same hours of the same person. Treating them as independent
   * is double counting by definition.
   */
  { symptomId: 'owner-decides-all', nodeId: 'control', channel: 'time', severity: 3, overlapGroup: 'approvals' },
  { symptomId: 'ad-hoc-pricing', nodeId: 'offer', channel: 'time', severity: 2, overlapGroup: 'approvals', volumeSensitive: true },

  // ── independent ─────────────────────────────────────────────────────────
  { symptomId: 'bus-factor', nodeId: 'rules', channel: 'risk', severity: 3 },
  { symptomId: 'manual-docs', nodeId: 'docs', channel: 'time', severity: 2, volumeSensitive: true },
  { symptomId: 'rework', nodeId: 'accept', channel: 'risk', severity: 2 },
  { symptomId: 'no-onboarding', nodeId: 'roles', channel: 'time', severity: 2 },

  /**
   * 🔴 THE LEVEL IS LOWERED TO 1. A stuck payment is FROZEN money, not lost
   * money, and "profit per order is not visible" is about decision quality, not
   * a monthly event priced as a percentage of revenue. Counting them on a par
   * with real losses would inflate the total by a category error. They cannot
   * be removed entirely: both have a real cost.
   */
  { symptomId: 'late-payments', nodeId: 'debts', channel: 'risk', severity: 1 },
  { symptomId: 'unknown-margin', nodeId: 'margin', channel: 'risk', severity: 1 },
];

const BY_SYMPTOM = new Map(SYMPTOM_TO_NODE.map((m) => [m.symptomId, m]));

export function mappingFor(symptomId: string): SymptomMapping | undefined {
  return BY_SYMPTOM.get(symptomId);
}
