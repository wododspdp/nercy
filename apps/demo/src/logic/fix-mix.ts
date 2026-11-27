/**
 * "WHO FIXES IT" BREAKDOWN OVER THE AFFECTED AREAS.
 *
 * The map answers "what hurts and how badly". This breakdown answers the
 * second question a user asks right after the first: "do I do it myself or
 * not?" — and keeps the conversation honest. Some areas always go to `self`:
 * they are fixed by agreement, without tools and without us. Said out loud,
 * that part is worth more than any promise — it shows that whoever does the
 * counting does not pull everything into their own scope of work.
 *
 * 🔴 THE SUM OF TIERS EQUALS THE NUMBER OF AFFECTED NODES. No "other" and no
 * silent omissions: a node without a known tier is a hole in the data, and it
 * must fail a test rather than dissolve in the breakdown.
 */
import { nodeById, type FixKind } from '../config/template-tree.js';
import type { Diagnosis } from './diagnose.js';

export interface FixMix {
  self: number;
  setup: number;
  build: number;
  /** how many nodes are affected in total — must equal the sum of tiers */
  total: number;
}

/** Display order: from "you can do it yourself" to "needs development", not the reverse. */
export const FIX_ORDER: readonly FixKind[] = ['self', 'setup', 'build'];

export function fixMix(diagnosis: Diagnosis): FixMix {
  const mix: FixMix = { self: 0, setup: 0, build: 0, total: 0 };
  for (const n of diagnosis.nodes) {
    const node = nodeById(n.nodeId);
    // a node from the diagnosis must exist in the tree: silently skipping it
    // would show a breakdown that does not add up to the map next to it
    if (!node) continue;
    mix[node.fix]++;
    mix.total++;
  }
  return mix;
}

/**
 * Share of a tier among the affected nodes, in whole percent. Zero affected is
 * zero percent, not a division by zero: a screen with an empty selection must
 * stay silent, not print `NaN%`.
 */
export function fixShare(mix: FixMix, kind: FixKind): number {
  if (mix.total === 0) return 0;
  return Math.round((mix[kind] / mix.total) * 100);
}
