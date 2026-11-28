/**
 * DIAGNOSIS ON THE TREE: which nodes are lit and what they drag along.
 *
 * The cascade is not decoration. The owner marks a symptom in one place
 * ("leads live in personal chats"), but things stall in three: the request
 * did not reach the database, so the report is incomplete, so the decision is
 * made from a wrong picture. A list does not show this; a tree does.
 *
 * Depth is limited by `CASCADE_DEPTH` = 2. The cut-off is deliberate: a third
 * circle of links exists, but it belongs to the map-building methodology.
 */
import { CASCADE_DEPTH, nodeById, TREE_NODES, type ZoneId } from '../config/template-tree.js';
import { mappingFor } from '../config/symptom-to-node.js';

export type Pain = 0 | 1 | 2 | 3;

export interface DiagnosedNode {
  nodeId: string;
  zone: ZoneId;
  /** 0 — lit by a symptom; 1..CASCADE_DEPTH — pulled in by the cascade */
  level: number;
  /** pain strength: 3 is the strongest, 0 is healthy */
  pain: Pain;
  /** symptoms that lit this very node (for level 0) */
  symptomIds: string[];
  /** the node it was pulled from (for level ≥ 1) */
  via: string | null;
  /** order of appearance in the cascade — the animation delay is derived from it */
  order: number;
}

export interface Diagnosis {
  nodes: DiagnosedNode[];
  byId: Map<string, DiagnosedNode>;
  /** how many nodes of the whole tree are affected */
  affected: number;
  total: number;
}

/**
 * Cascade decay: a pulled node hurts less than its source but does not vanish.
 * Without decay the whole map would turn equally red and "where it hurts most"
 * would stop being readable — which is what the screen exists for.
 */
function decay(pain: Pain): Pain {
  return Math.max(1, pain - 1) as Pain;
}

/** `lookup` is a substitution point for tests; see the same technique in `estimate.ts`. */
export function diagnose(
  symptomIds: readonly string[],
  lookup: (id: string) => ReturnType<typeof mappingFor> = mappingFor,
): Diagnosis {
  const byId = new Map<string, DiagnosedNode>();
  let order = 0;

  // ── step 0: nodes lit directly by symptoms ──────────────────────────────
  for (const id of symptomIds) {
    const mapping = lookup(id);
    const node = mapping ? nodeById(mapping.nodeId) : undefined;
    if (!mapping || !node) continue;

    const existing = byId.get(node.id);
    if (existing) {
      existing.symptomIds.push(id);
      // several symptoms per node: pain is taken from the STRONGEST one, not
      // summed — the same logic as for money (max-per-node)
      existing.pain = Math.max(existing.pain, mapping.severity) as Pain;
      continue;
    }
    byId.set(node.id, {
      nodeId: node.id,
      zone: node.zone,
      level: 0,
      pain: mapping.severity,
      symptomIds: [id],
      via: null,
      order: order++,
    });
  }

  // ── steps 1..CASCADE_DEPTH: what gets dragged along ─────────────────────
  let frontier = [...byId.values()];
  for (let level = 1; level <= CASCADE_DEPTH; level++) {
    const next: DiagnosedNode[] = [];
    for (const from of frontier) {
      const source = nodeById(from.nodeId);
      if (!source) continue;
      for (const pulledId of source.pulls) {
        const pulled = nodeById(pulledId);
        // a node already lit on its own is neither lowered nor re-lit by the
        // cascade: its own symptom is stronger than someone else's shadow
        if (!pulled || byId.has(pulledId)) continue;
        const node: DiagnosedNode = {
          nodeId: pulledId,
          zone: pulled.zone,
          level,
          pain: decay(from.pain),
          symptomIds: [],
          via: from.nodeId,
          order: order++,
        };
        byId.set(pulledId, node);
        next.push(node);
      }
    }
    frontier = next;
    if (frontier.length === 0) break;
  }

  const nodes = [...byId.values()].sort((a, b) => a.order - b.order);
  return { nodes, byId, affected: nodes.length, total: TREE_NODES.length };
}

export interface PainStyle {
  /** CSS colour variable from the brand tokens */
  color: string;
  /** non-colour channel (WCAG 1.4.1): the mark reads in black-and-white and with colour disabled */
  mark: string;
  label: string;
}

/**
 * The marks are geometric, not emoji: an emoji is drawn by the system font in
 * its own colours, so it stops being a second channel of the same state — on a
 * dark background a red "⛔" glowed on its own regardless of the level.
 */
const PAIN_STYLES: Record<Pain, PainStyle> = {
  0: { color: 'var(--calm)', mark: '·', label: 'спокойно' },
  1: { color: 'var(--touch)', mark: '▫', label: 'задето следом' },
  2: { color: 'var(--hurt)', mark: '▲', label: 'заметно теряет' },
  3: { color: 'var(--stop)', mark: '◆', label: 'теряет больше всего' },
};

export function painStyle(pain: Pain): PainStyle {
  return PAIN_STYLES[pain];
}

/**
 * Delay before a node appears in the cascade. Computed from the LEVEL, not
 * from the ordinal: otherwise ten first-level nodes would stretch the wave to
 * seconds and the link "this one pulls that one" would stop being readable.
 */
export function cascadeDelay(
  node: DiagnosedNode,
  indexInLevel: number,
  motion: { cascadeStart: number; cascadeStep: number; cascadeStagger: number },
  countInLevel = 1,
): number {
  /**
   * The spread within a level is COMPRESSED so that the whole circle fits into
   * one cascade step. A fixed 120 ms step with eight nodes stretched a level to
   * 960 ms — longer than the step itself (550 ms) — and the circles overlapped:
   * the wave stopped reading as "this one pulls that one".
   */
  const spread = Math.min(motion.cascadeStagger, (motion.cascadeStep * 0.7) / Math.max(1, countInLevel - 1));
  return motion.cascadeStart + node.level * motion.cascadeStep + indexInLevel * spread;
}

/** Number of nodes at each level — needed to compress the spread to the step width. */
export function levelSizes(nodes: readonly DiagnosedNode[]): Map<number, number> {
  const sizes = new Map<number, number>();
  for (const n of nodes) sizes.set(n.level, (sizes.get(n.level) ?? 0) + 1);
  return sizes;
}

/** Index within a level — for the `cascadeStagger` spread. */
export function indexInLevel(nodes: readonly DiagnosedNode[]): Map<string, number> {
  const counters = new Map<number, number>();
  const result = new Map<string, number>();
  for (const n of nodes) {
    const i = counters.get(n.level) ?? 0;
    result.set(n.nodeId, i);
    counters.set(n.level, i + 1);
  }
  return result;
}
