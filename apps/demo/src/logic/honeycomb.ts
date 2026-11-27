/**
 * HONEYCOMB GEOMETRY. Pure math, no DOM: the layout must be checked by a test,
 * not by eye, otherwise "nodes overlap" is discovered only in a video.
 *
 * Cells are pointy-top. For such a cell all six neighbours are equidistant at
 * `√3·R` — this is the minimum safe distance between centres (`NEIGHBOR_F`).
 *
 * 🔴 THE LAYOUT IS NO LONGER HARD-WIRED TO "SIX ZONES OF THREE NODES". The
 * earlier version held exactly three cluster corners and six 60° slots:
 * describing a business with five zones or giving a zone a fourth node
 * silently stacked cells on top of each other. Now both the cluster radius and
 * the zone ring radius are DERIVED from the element counts, and `layoutTree`
 * accepts any tree — the product template is one of the possible trees, not
 * the only one.
 */
import { TREE_NODES, TREE_ZONES, type TreeNode, type TreeZone, type ZoneId } from '../config/template-tree.js';

/** Cell radius: centre → vertex. viewBox units, not pixels. */
export const HEX_R = 22;

/** Minimum distance between cell centres, in units of `HEX_R`: adjacent cells. */
export const NEIGHBOR_F = Math.sqrt(3);

/**
 * Gap between neighbouring clusters, in units of `HEX_R`. Keeps zones
 * distinguishable as separate groups: without the gap six clusters merge into
 * one field of cells and a "zone" stops being readable.
 */
export const ZONE_GAP_F = 1.3;

/** Padding of the zone backdrop around the outermost cells of a cluster, in units of `HEX_R`. */
export const ZONE_PAD_F = 0.62;

/**

 * Padding around the map, in units of HEX_R. Zone labels go there, so the
 * margin is not eyeballed: a measurement showed that at 2.05 the top label
 * was clipped by the edge — the font height extends further up from the label
 * point.
 *
 * 🔴 THERE ARE NO NODE LABELS INSIDE A CELL — BY CALCULATION, NOT BY OVERSIGHT.
 * Measured: 18 cells on a 360 px screen give a cell ~38 px, which fits ~7 px
 * text. The product minimum is 13 px (an accessibility requirement). So a cell
 * holds a state mark, while the node name is in the legend under the map and
 * in the heading of the area breakdown (see HoneycombTree.tsx). A ZONE label
 * does exist on the map (only for the active zone), and it lies in the padding
 * along the edge — this margin is sized for it: the strip between the edge and
 * the outermost cells must fit a line at font size 14.
 */
export const MAP_PADDING_FACTOR = 2.65;

export interface Point {
  x: number;
  y: number;
}

export interface LaidNode extends Point {
  id: string;
  zone: ZoneId;
}

export interface LaidZone extends Point {
  id: ZoneId;
  title: string;
  /** radius of the zone backdrop — the group frame is drawn to the same radius */
  r: number;
  /** zone label point: in the free strip above or below all cells of the map */
  labelX: number;
  labelY: number;
  /** which way the line runs from `labelX`: it is pinned to the map edge, not centred */
  labelAnchor: LabelAnchor;
}

export type LabelAnchor = 'start' | 'middle' | 'end';

/**
 * Padding between the map edge and a zone label pinned to it, in units of
 * `HEX_R`. Without it the first letter lands on the map frame.
 */
export const LABEL_EDGE_F = 0.3;

/**
 * Vertical placement of a zone label: baseline offset from the middle of the
 * free strip, in map units. Uppercase has no descenders: strip middle + a
 * third of the font size (14) puts the optical centre of the line exactly in
 * the middle.
 */
export const LABEL_BASELINE_SHIFT = 5;

/**
 * Rectangle of a zone label in map units — an ESTIMATE from the character count.
 *
 * The coefficient 0.8 em per character has a margin over the Chromium
 * measurement (uppercase, tracking 0.08em: the Russian label "People and
 * rules · 3/3" is 187 units for 20 characters at font size 14, i.e. 0.67 em):
 * on iPhone the font is replaced by a system one and the label is wider there
 * than on a developer machine.
 */
export function labelBox(
  zone: Pick<LaidZone, 'labelX' | 'labelY' | 'labelAnchor'>,
  text: string,
  fontSize: number,
): { left: number; right: number; top: number; bottom: number } {
  const width = text.length * fontSize * 0.8;
  const left =
    zone.labelAnchor === 'start' ? zone.labelX : zone.labelAnchor === 'end' ? zone.labelX - width : zone.labelX - width / 2;
  return { left, right: left + width, top: zone.labelY - fontSize * 0.8, bottom: zone.labelY + fontSize * 0.25 };
}

export interface LaidEdge {
  from: string;
  to: string;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export interface Layout {
  core: Point;
  nodes: LaidNode[];
  zones: LaidZone[];
  edges: LaidEdge[];
  viewBox: string;
}

/** Vertices of a pointy-top cell: the first points up. */
export function hexPoints(cx: number, cy: number, r: number): string {
  const pts: string[] = [];
  for (let i = 0; i < 6; i++) {
    const angle = (Math.PI / 180) * (60 * i - 90);
    pts.push(`${(cx + r * Math.cos(angle)).toFixed(2)},${(cy + r * Math.sin(angle)).toFixed(2)}`);
  }
  return pts.join(' ');
}

function polar(radius: number, angleDeg: number): Point {
  const a = (Math.PI / 180) * angleDeg;
  return { x: radius * Math.cos(a), y: radius * Math.sin(a) };
}

/**
 * Radius of the ring on which nodes sit inside a zone.
 *
 * There is one condition: ring neighbours are no closer than `√3·R`. Hence
 * `2·Rc·sin(π/k) ≥ √3·R`. For k=3 the formula gives exactly `R` — the earlier
 * layout of three mutually adjacent cells, so the old look is preserved as a
 * special case rather than by a separate code branch.
 */
export function clusterRadius(count: number): number {
  if (count <= 1) return 0;
  return (NEIGHBOR_F * HEX_R) / (2 * Math.sin(Math.PI / count));
}

/** Cluster extent: from the zone centre to the outer vertex of the outermost cell. */
export function clusterExtent(count: number): number {
  return clusterRadius(count) + HEX_R;
}

/**
 * Radius of the circle on which zones are placed.
 *
 * Two conditions at once: neighbouring clusters do not intersect
 * (`2·Rz·sin(π/N) ≥ 2·extent + gap`) and no cluster runs into the core
 * (`Rz ≥ extent + 2·R`). The maximum is taken — otherwise with three zones the
 * map collapses into the centre, and with ten the zones overlap.
 */
export function zoneRingRadius(zoneCount: number, maxExtent: number): number {
  const gap = ZONE_GAP_F * HEX_R;
  const bySpacing = zoneCount > 1 ? (maxExtent + gap / 2) / Math.sin(Math.PI / zoneCount) : 0;
  const byCore = maxExtent + 2 * HEX_R;
  return Math.max(bySpacing, byCore);
}

/**
 * Tree layout. Node order within a zone is as in the passed list: the config
 * sets both the meaning and the place, so that "move a node" is a one-file edit.
 *
 * A zone's `slot` is its position on the circle in fractions of a full turn
 * (0 — top, then clockwise). If a zone does not set it, its index in the list
 * is used.
 */
export function layoutTree(
  zones: readonly TreeZone[] = TREE_ZONES,
  nodes: readonly TreeNode[] = TREE_NODES,
): Layout {
  const inZone = new Map<ZoneId, TreeNode[]>();
  for (const zone of zones) inZone.set(zone.id, []);
  for (const node of nodes) inZone.get(node.zone)?.push(node);

  const zoneCount = Math.max(1, zones.length);
  const step = 360 / zoneCount;
  const maxExtent = Math.max(...zones.map((z) => clusterExtent(inZone.get(z.id)?.length ?? 0)), HEX_R);
  const ringRadius = zoneRingRadius(zoneCount, maxExtent);

  /**
   * 🔴 SLOTS ARE ACCEPTED ONLY IF THEY ARE A PERMUTATION OF 0..N−1. The reason:
   * removing one zone from the config without renumbering the rest is the first
   * thing an owner will do. Slots {0,1,3,4,5} for five zones are unique, and the
   * earlier config check accepted them, while the sector was computed as
   * `slot × 360/N` — 5 ≡ 0 (mod 5), and two zones landed AT THE SAME POINT: six
   * cells merged into three, labels lay on top of each other. Silently.
   *
   * A questionable set is no reason to crash a public page: the place is taken
   * from the order in the list, and the config's meaning ("a zone stands where
   * it says") is lost only for knowingly contradictory input.
   */
  const slots = zones.map((z, i) => z.slot ?? i);
  const slotsUsable =
    new Set(slots).size === zoneCount && slots.every((s) => Number.isInteger(s) && s >= 0 && s < zoneCount);

  const laidZones: LaidZone[] = zones.map((zone, i) => {
    const angle = -90 + (slotsUsable ? slots[i]! : i) * step;
    const center = polar(ringRadius, angle);
    const count = inZone.get(zone.id)?.length ?? 0;
    const r = clusterExtent(count) + ZONE_PAD_F * HEX_R;
    // the label point is set below, once all cells are known: the strip is computed from them
    return { id: zone.id, title: zone.title, x: center.x, y: center.y, r, labelX: 0, labelY: 0, labelAnchor: 'middle' };
  });

  const laidNodes: LaidNode[] = [];
  for (const zone of laidZones) {
    const members = inZone.get(zone.id) ?? [];
    const radius = clusterRadius(members.length);
    members.forEach((node, i) => {
      // the first node of a cluster points up — so a triple stands exactly as in
      // the earlier layout (angles 90/210/330 from the "down" direction)
      const angle = 90 + (i * 360) / Math.max(1, members.length);
      const offset = radius === 0 ? { x: 0, y: 0 } : polar(radius, angle);
      laidNodes.push({ id: node.id, zone: zone.id, x: zone.x + offset.x, y: zone.y + offset.y });
    });
  }

  const nodeIndex = new Map(laidNodes.map((n) => [n.id, n]));
  const edges: LaidEdge[] = [];
  const seen = new Set<string>();
  for (const node of nodes) {
    const from = nodeIndex.get(node.id);
    if (!from) continue;
    for (const pulledId of node.pulls) {
      const to = nodeIndex.get(pulledId);
      if (!to) continue;
      // a link is drawn once: A→B and B→A are one line on the map
      const key = [node.id, pulledId].sort().join('~');
      if (seen.has(key)) continue;
      seen.add(key);
      edges.push({ from: node.id, to: pulledId, x1: from.x, y1: from.y, x2: to.x, y2: to.y });
    }
  }

  // the map is square: clusters are placed on a circle, and any other viewBox
  // would clip it along one axis on a narrow screen
  const extent = ringRadius + maxExtent + (MAP_PADDING_FACTOR - 1) * HEX_R;

  /**
   * 🔴 A ZONE LABEL LIVES IN THE FREE STRIP, NOT AT ITS CLUSTER.
   *
   * The label used to be centred on the cluster and offset up or down from it.
   * Measured on iPhone (375 px): for side zones a line half the map wide went
   * past the left edge (the "People and rules" label was clipped) and lay on the
   * cells of the bottom zone; in Chromium "People and rules · 3/3" touched 2
   * cells, "Execution" and "Data and records" one each. The font size cannot be
   * reduced (product minimum 13 px).
   *
   * Now the line stands in the strip between the map edge and the outermost
   * cells — at the top for zones of the upper half, at the bottom for the lower
   * half. By construction this strip contains no cell, for any tree shape.
   * Horizontally the line is PINNED to the edge on its zone's side (left zones
   * to the left, right zones to the right) and runs into the map: it does not
   * need to know its own width to stay inside.
   */
  // the core (radius HEX_R at the centre) is included: on a tree without nodes the strip does not collapse
  const cellTop = Math.min(-HEX_R, ...laidNodes.map((n) => n.y - HEX_R));
  const cellBottom = Math.max(HEX_R, ...laidNodes.map((n) => n.y + HEX_R));
  const topBand = (-extent + cellTop) / 2 + LABEL_BASELINE_SHIFT;
  const bottomBand = (cellBottom + extent) / 2 + LABEL_BASELINE_SHIFT;
  const edge = extent - LABEL_EDGE_F * HEX_R;
  for (const zone of laidZones) {
    const side = Math.abs(zone.x) < HEX_R * 0.5 ? 0 : Math.sign(zone.x);
    zone.labelY = zone.y < 0 ? topBand : bottomBand;
    zone.labelX = side === 0 ? zone.x : side * edge;
    zone.labelAnchor = side === 0 ? 'middle' : side < 0 ? 'start' : 'end';
  }

  return {
    core: { x: 0, y: 0 },
    nodes: laidNodes,
    zones: laidZones,
    edges,
    viewBox: `${-extent} ${-extent} ${extent * 2} ${extent * 2}`,
  };
}

/** Distance between points — for the layout locks. */
export function distance(a: Point, b: Point): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/** How far a link departs from a straight line, as a fraction of its length. */
export const EDGE_BOW = 0.16;

/**
 * A link is drawn as an ARC going around the centre, not as a chord through it.
 *
 * Measured on a live map: straight lines between opposite zones met at the
 * centre as a star over the core, and the cascade read as noise, not as "this
 * one pulls that one". The arc moves the middle of the link outwards — the
 * lines fan out and cover neither the core nor the cells.
 *
 * The control point is pushed AWAY from the map centre; for a link whose
 * midpoint is exactly at the centre, the direction is the perpendicular to
 * the link itself — otherwise there would be nothing to normalise and the arc
 * would collapse into the same chord.
 */
export function edgePath(edge: LaidEdge): string {
  const mx = (edge.x1 + edge.x2) / 2;
  const my = (edge.y1 + edge.y2) / 2;
  const len = Math.hypot(edge.x2 - edge.x1, edge.y2 - edge.y1);
  const fromCenter = Math.hypot(mx, my);

  const [ux, uy] =
    fromCenter > 0.001
      ? [mx / fromCenter, my / fromCenter]
      : [-(edge.y2 - edge.y1) / (len || 1), (edge.x2 - edge.x1) / (len || 1)];

  const bow = len * EDGE_BOW;
  const cx = mx + ux * bow;
  const cy = my + uy * bow;
  return `M ${edge.x1.toFixed(2)} ${edge.y1.toFixed(2)} Q ${cx.toFixed(2)} ${cy.toFixed(2)} ${edge.x2.toFixed(2)} ${edge.y2.toFixed(2)}`;
}
