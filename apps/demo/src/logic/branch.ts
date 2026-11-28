/**
 * NODE BRANCH: what the node pulls and what pulls it.
 *
 * Borrowed from the platform's operations map: links are not on screen all the
 * time — they appear on node click, in BOTH directions (what it depends on ↑
 * and what it affects ↓). The reason is the same as there: thirty-odd permanent
 * lines read as a cobweb that hides both the zones and the cascade.
 *
 * Traversal depth is the same `CASCADE_DEPTH` as in the diagnosis, but the set
 * is WIDER, on purpose: the diagnosis cascade goes only DOWN along `pulls`
 * ("what gets dragged along"), while the branch goes both ways, because the map
 * asks a different question: "what does this area depend on and what does it
 * affect". So the highlight may include a node that is not in the "N of M
 * affected" counter — it does not hurt, it explains.
 */
import { CASCADE_DEPTH, nodeById, TREE_NODES, type TreeNode } from '../config/template-tree.js';

export interface Branch {
  /** the node itself */
  focus: string;
  /** what it affects — along `pulls` arrows from the node */
  downstream: Set<string>;
  /** what it depends on — along `pulls` arrows leading INTO the node */
  upstream: Set<string>;
  /** everything together, including the node itself: the rest of the map is dimmed by this set */
  lit: Set<string>;
  /** branch edges in the same form as the map keys: `a~b`, ends sorted */
  edges: Set<string>;
}

export function edgeKey(a: string, b: string): string {
  return [a, b].sort().join('~');
}

function walk(
  start: string,
  depth: number,
  next: (id: string) => string[],
  edges: Set<string>,
): Set<string> {
  const seen = new Set<string>([start]);
  let frontier = [start];
  for (let step = 0; step < depth; step++) {
    const grown: string[] = [];
    for (const id of frontier) {
      for (const to of next(id)) {
        edges.add(edgeKey(id, to));
        if (seen.has(to)) continue;
        seen.add(to);
        grown.push(to);
      }
    }
    if (grown.length === 0) break;
    frontier = grown;
  }
  seen.delete(start);
  return seen;
}

/**
 * `nodes` as a parameter is the same substitution point as in `diagnose`/`estimate`:
 * the tree may come from somewhere other than the product template, and the
 * branch must be computed on the tree shown on screen.
 */
export function branchOf(focus: string, nodes: readonly TreeNode[] = TREE_NODES, depth = CASCADE_DEPTH): Branch {
  const known = nodes === TREE_NODES ? nodeById(focus) : nodes.find((n) => n.id === focus);
  const edges = new Set<string>();
  if (!known) {
    return { focus, downstream: new Set(), upstream: new Set(), lit: new Set([focus]), edges };
  }

  const byId = new Map(nodes.map((n) => [n.id, n]));
  const pulledBy = new Map<string, string[]>();
  for (const node of nodes) {
    for (const to of node.pulls) {
      if (!byId.has(to)) continue;
      pulledBy.set(to, [...(pulledBy.get(to) ?? []), node.id]);
    }
  }

  const downstream = walk(focus, depth, (id) => (byId.get(id)?.pulls ?? []).filter((p) => byId.has(p)), edges);
  const upstream = walk(focus, depth, (id) => pulledBy.get(id) ?? [], edges);

  const lit = new Set<string>([focus, ...downstream, ...upstream]);
  return { focus, downstream, upstream, lit, edges };
}

/**
 * WHOSE NAME TO SHOW on the map: the hovered node's or the selected one's.
 *
 * The rule used to live as an expression inside the component and so was not
 * tested: server rendering does not reproduce hover, and the mutation "always
 * show the hovered one" survived the run. The difference is visible: in focus
 * mode, hovering a DIMMED cell moved the only zone label outside the branch —
 * the map labelled an area it had itself dimmed.
 */
export function nameToShow(selected: string | null, hovered: string | null, focused: boolean): string | null {
  if (focused && selected) return selected;
  return hovered ?? selected;
}
