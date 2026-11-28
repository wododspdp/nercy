/**
 * VARIANTS "as-is / as it could be": create alternatives —
 * as-is and as it could be, several variants — and switch between them to compare a wrong and
 * a right process or several solutions, to check the risks.
 *
 * Here — only the differences of a variant from "as-is": what to mark with "Δ" on the canvas. Risk
 * comparison is done by the existing `ScenarioCompare` (multiplicity correction, "cannot
 * distinguish" as an answer), not by this function.
 */
import type { SandboxNet, SandboxStation } from './sandbox.js';

export type NodeDiff = 'new' | 'changed';

/** Station physics without cosmetics (label and edge keys do not change the process). */
function physics(st: SandboxStation): string {
  const { label: _l, ...rest } = st;
  return JSON.stringify({ ...rest, out: rest.out.map(({ key: _k, ...e }) => e) });
}

/** How the variant's stations differ from "as-is": new or changed. Removed ones go to `removed`. */
export function diffVariant(base: SandboxNet, cur: SandboxNet): { nodes: Record<string, NodeDiff>; removed: string[]; source: boolean } {
  const b = new Map(base.stations.map((s) => [s.id, physics(s)]));
  const nodes: Record<string, NodeDiff> = {};
  for (const s of cur.stations) {
    const was = b.get(s.id);
    if (was === undefined) nodes[s.id] = 'new';
    else if (was !== physics(s)) nodes[s.id] = 'changed';
  }
  const curIds = new Set(cur.stations.map((s) => s.id));
  const removed = base.stations.map((s) => s.id).filter((id) => !curIds.has(id));
  const source = JSON.stringify(base.source) !== JSON.stringify(cur.source)
    || JSON.stringify(base.resources ?? []) !== JSON.stringify(cur.resources ?? []);
  return { nodes, removed, source };
}
