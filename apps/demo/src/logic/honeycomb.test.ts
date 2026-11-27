import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { TREE_NODES, TREE_ZONES, type TreeNode, type TreeZone } from '../config/template-tree.js';
import { clusterRadius, distance, edgePath, hexPoints, HEX_R, labelBox, layoutTree, NEIGHBOR_F } from './honeycomb.js';

const layout = layoutTree();
const byId = new Map(layout.nodes.map((n) => [n.id, n]));

/** A tree of arbitrary shape — for the "the model is configurable" locks. */
function tree(sizes: readonly number[]): { zones: TreeZone[]; nodes: TreeNode[] } {
  const zones: TreeZone[] = sizes.map((_, z) => ({
    id: `z${z}` as TreeZone['id'],
    title: `Зона ${z}`,
    branch: 'system',
  }));
  const nodes: TreeNode[] = [];
  sizes.forEach((count, z) => {
    for (let i = 0; i < count; i++) {
      nodes.push({
        id: `z${z}n${i}`,
        zone: `z${z}` as TreeZone['id'],
        fix: 'self',
        title: `Узел ${z}.${i}`,
        role: 'роль',
        healthy: 'норма',
        pulls: [],
      });
    }
  });
  return { zones, nodes };
}

describe('раскладка сот', () => {
  it('на карте лежат все узлы конфига и ничего сверх того', () => {
    expect(layout.nodes).toHaveLength(TREE_NODES.length);
    expect(new Set(layout.nodes.map((n) => n.id)).size).toBe(TREE_NODES.length);
  });

  it('соты внутри зоны смежные — расстояние равно √3·R', () => {
    const expected = Math.sqrt(3) * HEX_R;
    for (const zone of TREE_ZONES) {
      const inZone = layout.nodes.filter((n) => n.zone === zone.id);
      for (let i = 0; i < inZone.length; i++) {
        for (let j = i + 1; j < inZone.length; j++) {
          expect(distance(inZone[i]!, inZone[j]!)).toBeCloseTo(expected, 6);
        }
      }
    }
  });

  /**
   * 🔴 FLEXIBILITY LOCK. The earlier layout held exactly six zones of three
   * nodes: a fourth node reused a cluster corner and the cells landed on top of
   * each other SILENTLY — on screen it looked like one cell instead of two.
   */
  it('любая форма дерева раскладывается без наложений', () => {
    const shapes = [[3, 3, 3, 3, 3, 3], [2, 2, 2], [5, 4, 3, 1], [1, 1, 1, 1, 1, 1, 1, 1], [6, 6], [4]];
    for (const shape of shapes) {
      const { zones, nodes } = tree(shape);
      const laid = layoutTree(zones, nodes);
      expect(laid.nodes).toHaveLength(nodes.length);
      for (let i = 0; i < laid.nodes.length; i++) {
        for (let j = i + 1; j < laid.nodes.length; j++) {
          // cells are no closer than adjacent ones: √3·R with a tiny rounding tolerance
          expect(distance(laid.nodes[i]!, laid.nodes[j]!)).toBeGreaterThan(NEIGHBOR_F * HEX_R - 1e-6);
        }
      }
      // and all of it fits into its viewBox together with the vertices
      const [minX, minY, w, h] = laid.viewBox.split(' ').map(Number) as [number, number, number, number];
      for (const n of laid.nodes) {
        expect(n.x - HEX_R).toBeGreaterThanOrEqual(minX);
        expect(n.x + HEX_R).toBeLessThanOrEqual(minX + w);
        expect(n.y - HEX_R).toBeGreaterThanOrEqual(minY);
        expect(n.y + HEX_R).toBeLessThanOrEqual(minY + h);
      }
    }
  });

  it('единственный узел зоны стоит в её центре, а тройка — на прежнем радиусе R', () => {
    expect(clusterRadius(1)).toBe(0);
    expect(clusterRadius(3)).toBeCloseTo(HEX_R, 9);
  });

  /**
   * 🔴 LOCK FROM A MEASUREMENT: zone labels were clipped by the map edge — the
   * "Data and records" label appeared on screen without its first two letters.
   * The width is estimated from the character count (uppercase, 9 px, tracking
   * 0.08em ≈ 0.62 em per character) plus a counter tail like " · 3/3"; the
   * estimate is deliberately generous — the lock catches a regression, it does
   * not tune the font size.
   */
  it('подпись зоны помещается в карту вместе со счётчиком', () => {
    const [minX, minY, w, h] = layout.viewBox.split(' ').map(Number) as [number, number, number, number];
    // the font size is taken FROM THE STYLESHEET, not from a number in the test:
    // the label has already been enlarged once (7.3 px on a phone — half the
    // product minimum), and a lock using its own constant would silently miss such an edit
    const css = readFileSync(new URL('../app.css', import.meta.url), 'utf8');
    const fs = Number(/\.opsdx \.zone-cap\s*\{[^}]*font-size:\s*(\d+(?:\.\d+)?)px/.exec(css)?.[1]);
    expect(Number.isFinite(fs)).toBe(true);
    // and it must stay readable on the narrowest screen (390 px)
    const narrowPx = (fs * 390) / w;
    expect(narrowPx).toBeGreaterThanOrEqual(12.5);
    for (const z of layout.zones) {
      // rectangle of the line with the " · 3/3" counter — taking into account which
      // edge it is pinned to (the width estimate is deliberately generous, see labelBox)
      const box = labelBox(z, `${z.title} · 3/3`, fs);
      expect(box.left, `«${z.title}» вылезает за левый край`).toBeGreaterThanOrEqual(minX);
      expect(box.right, `«${z.title}» вылезает за правый край`).toBeLessThanOrEqual(minX + w);
      expect(box.top).toBeGreaterThanOrEqual(minY);
      expect(box.bottom).toBeLessThanOrEqual(minY + h);
    }
  });

  /**
   * 🔴 LOCK FROM A SCREENSHOT (iPhone, 375 px): the left zone's label
   * ("People and rules · 3/3") went past the left edge of the map, and in
   * Chromium it also touched 2 cells of the bottom zone. The line was centred at
   * its cluster, and a line half the map wide fitted neither at the edge nor
   * between cells. The line is pinned to the edge on its zone's side and runs
   * inwards — it is not clipped by the edge for any line narrower than the map.
   */
  it('подпись боковой зоны прижата к краю своей стороны и уходит внутрь карты', () => {
    const [minX, , w] = layout.viewBox.split(' ').map(Number) as [number, number, number, number];
    for (const z of layout.zones) {
      if (Math.abs(z.x) < HEX_R * 0.5) {
        expect(z.labelAnchor, `«${z.title}» по центру карты`).toBe('middle');
        continue;
      }
      if (z.x < 0) {
        expect(z.labelAnchor, `«${z.title}» слева`).toBe('start');
        expect(z.labelX - minX).toBeGreaterThan(0);
        expect(z.labelX - minX).toBeLessThanOrEqual(HEX_R * 0.5);
      } else {
        expect(z.labelAnchor, `«${z.title}» справа`).toBe('end');
        expect(minX + w - z.labelX).toBeGreaterThan(0);
        expect(minX + w - z.labelX).toBeLessThanOrEqual(HEX_R * 0.5);
      }
    }
  });

  /**
   * 🔴 A ZONE LABEL TOUCHES NO CELL — rectangle against rectangle, not point
   * against centre: the earlier lock measured the distance from the label POINT
   * to cell centres and stayed green while a line half the map wide lay on two
   * cells of the bottom zone. The line includes the counter, the width is the
   * generous `labelBox` estimate; tree shapes are arbitrary.
   */
  it('прямоугольник подписи зоны не пересекает ни одной соты ни на одной форме дерева', () => {
    const fs = 14;
    const shapes: Array<ReturnType<typeof layoutTree>> = [layout];
    for (const shape of [[3, 3, 3, 3, 3, 3], [2, 2, 2], [5, 4, 3, 1], [1, 1, 1, 1, 1, 1, 1, 1], [6, 6], [4]]) {
      const { zones, nodes } = tree(shape);
      shapes.push(layoutTree(zones, nodes));
    }
    for (const laid of shapes) {
      const [minX, minY, w, h] = laid.viewBox.split(' ').map(Number) as [number, number, number, number];
      for (const z of laid.zones) {
        const box = labelBox(z, `${z.title} · 3/3`, fs);
        expect(box.top).toBeGreaterThanOrEqual(minY);
        expect(box.bottom).toBeLessThanOrEqual(minY + h);
        expect(box.left).toBeGreaterThanOrEqual(minX);
        expect(box.right).toBeLessThanOrEqual(minX + w);
        for (const n of laid.nodes) {
          // bounding box of a pointy-top cell: width √3·R, height 2·R
          const dx = Math.min(box.right, n.x + (HEX_R * NEIGHBOR_F) / 2) - Math.max(box.left, n.x - (HEX_R * NEIGHBOR_F) / 2);
          const dy = Math.min(box.bottom, n.y + HEX_R) - Math.max(box.top, n.y - HEX_R);
          expect(dx > 0 && dy > 0, `подпись «${z.title}» лежит на соте ${n.id}`).toBe(false);
        }
      }
    }
  });

  it('подпись зоны не ложится на её соты', () => {
    for (const z of layout.zones) {
      for (const n of layout.nodes) {
        if (n.zone !== z.id) continue;
        expect(Math.hypot(n.x - z.labelX, n.y - z.labelY)).toBeGreaterThan(HEX_R);
      }
    }
  });

  it('подложка зоны накрывает свои соты и не накрывает чужие', () => {
    for (const zone of layout.zones) {
      for (const node of layout.nodes) {
        const d = distance(node, zone);
        if (node.zone === zone.id) expect(d + HEX_R).toBeLessThanOrEqual(zone.r + 1e-9);
        else expect(d - HEX_R).toBeGreaterThan(0);
      }
    }
  });

  /**
   * 🔴 THE LOCK USED TO CHECK ONLY THE STANDARD TREE. Cells on other shapes are
   * separated by one condition and zone backdrops by another (`ZONE_PAD_F`), and
   * they can stick together independently: on screen that is two areas merged
   * into one field while the cells formally "do not overlap".
   */
  it('подложки зон не перекрываются ни на одной форме дерева', () => {
    const shapes = [[3, 3, 3, 3, 3, 3], [2, 2, 2], [5, 4, 3, 1], [1, 1, 1, 1, 1, 1, 1, 1], [6, 6], [4, 4, 4, 4]];
    for (const shape of shapes) {
      const { zones, nodes } = tree(shape);
      const laid = layoutTree(zones, nodes);
      for (let i = 0; i < laid.zones.length; i++) {
        for (let j = i + 1; j < laid.zones.length; j++) {
          const a = laid.zones[i]!;
          const b = laid.zones[j]!;
          expect(distance(a, b), `зоны ${a.id} и ${b.id} слиплись на форме ${shape.join('/')}`).toBeGreaterThan(a.r + b.r);
        }
      }
      // and a foreign cell does not fall under a neighbour's backdrop
      for (const z of laid.zones) {
        for (const n of laid.nodes) {
          if (n.zone === z.id) continue;
          expect(distance(n, z)).toBeGreaterThan(z.r);
        }
      }
    }
  });

  it('соты разных зон не накладываются: центры дальше двойного радиуса', () => {
    for (let i = 0; i < layout.nodes.length; i++) {
      for (let j = i + 1; j < layout.nodes.length; j++) {
        const a = layout.nodes[i]!;
        const b = layout.nodes[j]!;
        if (a.zone === b.zone) continue;
        expect(distance(a, b)).toBeGreaterThan(HEX_R * 2);
      }
    }
  });

  it('ядро не задето кластерами', () => {
    for (const node of layout.nodes) {
      expect(distance(node, layout.core)).toBeGreaterThan(HEX_R * 2);
    }
  });

  it('всё вместе со своими вершинами помещается в viewBox', () => {
    const [minX, minY, w, h] = layout.viewBox.split(' ').map(Number) as [number, number, number, number];
    for (const node of layout.nodes) {
      expect(node.x - HEX_R).toBeGreaterThanOrEqual(minX);
      expect(node.y - HEX_R).toBeGreaterThanOrEqual(minY);
      expect(node.x + HEX_R).toBeLessThanOrEqual(minX + w);
      expect(node.y + HEX_R).toBeLessThanOrEqual(minY + h);
    }
  });

  it('карта квадратная и симметричная относительно центра', () => {
    const [minX, minY, w, h] = layout.viewBox.split(' ').map(Number) as [number, number, number, number];
    expect(w).toBeCloseTo(h, 6);
    expect(minX).toBeCloseTo(-w / 2, 6);
    expect(minY).toBeCloseTo(-h / 2, 6);
  });
});

describe('связи', () => {
  it('каждая связь конфига нарисована, и ровно один раз', () => {
    const pairs = new Set<string>();
    for (const node of TREE_NODES) {
      for (const p of node.pulls) pairs.add([node.id, p].sort().join('~'));
    }
    expect(layout.edges).toHaveLength(pairs.size);
    const drawn = new Set(layout.edges.map((e) => [e.from, e.to].sort().join('~')));
    expect(drawn.size).toBe(layout.edges.length);
    for (const p of pairs) expect(drawn.has(p)).toBe(true);
  });

  it('концы линии совпадают с центрами своих узлов', () => {
    for (const e of layout.edges) {
      expect(e.x1).toBeCloseTo(byId.get(e.from)!.x, 6);
      expect(e.y2).toBeCloseTo(byId.get(e.to)!.y, 6);
    }
  });

  it('связь — дуга, и её середина уходит ОТ центра, а не через него', () => {
    for (const e of layout.edges) {
      const d = edgePath(e);
      expect(d.startsWith('M ')).toBe(true);
      const q = d.split('Q ')[1]!.split(' ');
      const control = { x: Number(q[0]), y: Number(q[1]) };
      const chordMid = { x: (e.x1 + e.x2) / 2, y: (e.y1 + e.y2) / 2 };
      // the control point is farther from the map centre than the chord midpoint —
      // otherwise the arc would run over the core, which is what this is all about
      expect(Math.hypot(control.x, control.y)).toBeGreaterThan(Math.hypot(chordMid.x, chordMid.y));
    }
  });

  /**
   * 🔴 LOCK: the arc offset had no upper bound. `EDGE_BOW = 1.6` survived the
   * earlier test (it only required "farther from the centre than the chord
   * midpoint"), while the arcs went far beyond the viewBox — the map broke in
   * the frame.
   */
  it('дуга целиком остаётся внутри viewBox', () => {
    const [minX, minY, w, h] = layout.viewBox.split(' ').map(Number) as [number, number, number, number];
    for (const e of layout.edges) {
      const q = edgePath(e).split('Q ')[1]!.split(' ');
      const cx = Number(q[0]);
      const cy = Number(q[1]);
      expect(cx).toBeGreaterThanOrEqual(minX);
      expect(cx).toBeLessThanOrEqual(minX + w);
      expect(cy).toBeGreaterThanOrEqual(minY);
      expect(cy).toBeLessThanOrEqual(minY + h);
    }
  });

  it('дуга начинается и кончается ровно в центрах узлов', () => {
    const e = layout.edges[0]!;
    const d = edgePath(e);
    expect(d).toContain(`M ${e.x1.toFixed(2)} ${e.y1.toFixed(2)}`);
    expect(d.endsWith(`${e.x2.toFixed(2)} ${e.y2.toFixed(2)}`)).toBe(true);
  });
});

describe('форма соты', () => {
  it('шесть вершин, все на радиусе R от центра', () => {
    const pts = hexPoints(10, -5, HEX_R).split(' ').map((p) => p.split(',').map(Number) as [number, number]);
    expect(pts).toHaveLength(6);
    for (const [x, y] of pts) {
      expect(Math.hypot(x - 10, y + 5)).toBeCloseTo(HEX_R, 2);
    }
  });

  it('сота pointy-top: первая вершина смотрит вверх', () => {
    const [first] = hexPoints(0, 0, HEX_R).split(' ');
    const [x, y] = first!.split(',').map(Number) as [number, number];
    expect(x).toBeCloseTo(0, 2);
    expect(y).toBeCloseTo(-HEX_R, 2);
  });
});

/**
 * 🔴 Each lock below corresponds to a mutation that SURVIVED the earlier
 * suite: they close demonstrated holes, not hypotheses.
 */
describe('раскладка под давлением', () => {
  it('слоты, не образующие перестановку, не кладут две зоны в одну точку', () => {
    // the exact real-world scenario: a zone was removed, slots were not renumbered
    const zones: TreeZone[] = [
      { id: 'z0' as TreeZone['id'], title: 'A', branch: 'system', slot: 0 },
      { id: 'z1' as TreeZone['id'], title: 'B', branch: 'system', slot: 1 },
      { id: 'z2' as TreeZone['id'], title: 'C', branch: 'system', slot: 3 },
      { id: 'z3' as TreeZone['id'], title: 'D', branch: 'system', slot: 4 },
      { id: 'z4' as TreeZone['id'], title: 'E', branch: 'system', slot: 5 },
    ];
    const nodes: TreeNode[] = zones.flatMap((z, i) => [
      { id: `n${i}`, zone: z.id, fix: 'self', title: `n${i}`, role: '', healthy: '', pulls: [] },
    ]);
    const laid = layoutTree(zones, nodes);
    for (let i = 0; i < laid.zones.length; i++) {
      for (let j = i + 1; j < laid.zones.length; j++) {
        expect(distance(laid.zones[i]!, laid.zones[j]!)).toBeGreaterThan(laid.zones[i]!.r);
      }
    }
    const points = new Set(laid.nodes.map((n) => `${n.x.toFixed(3)}~${n.y.toFixed(3)}`));
    expect(points.size).toBe(laid.nodes.length);
  });

  it('слот РАБОТАЕТ, когда он корректен: зона со слотом 0 стоит сверху', () => {
    // the flip side: the guard must not turn slot into a dead field
    const zones: TreeZone[] = [
      { id: 'z0' as TreeZone['id'], title: 'A', branch: 'system', slot: 2 },
      { id: 'z1' as TreeZone['id'], title: 'B', branch: 'system', slot: 0 },
      { id: 'z2' as TreeZone['id'], title: 'C', branch: 'system', slot: 1 },
    ];
    const nodes: TreeNode[] = zones.map((z, i) => ({
      id: `n${i}`, zone: z.id, fix: 'self', title: `n${i}`, role: '', healthy: '', pulls: [],
    }));
    const laid = layoutTree(zones, nodes);
    const top = laid.zones.reduce((a, b) => (a.y <= b.y ? a : b));
    expect(top.id).toBe('z1');
    // and the order around the circle is set by the config, not by array position
    const bySlot = [...laid.zones].sort((a, b) => Math.atan2(a.y, a.x) - Math.atan2(b.y, b.x));
    expect(bySlot.map((z) => z.id)).not.toEqual(['z0', 'z1', 'z2']);
  });

  it('первый узел кластера стоит сверху — место задаётся конфигом, а не случайно', () => {
    const zoneNodes = layout.nodes.filter((n) => n.zone === TREE_ZONES[0]!.id);
    const zone = layout.zones.find((z) => z.id === TREE_ZONES[0]!.id)!;
    const first = zoneNodes[0]!;
    // 90° in screen coordinates is DOWN (y axis points down); we check that the
    // node order in the config determines the place: the first is below the zone
    // centre, the others above
    expect(first.y).toBeGreaterThan(zone.y);
    for (const other of zoneNodes.slice(1)) expect(other.y).toBeLessThan(zone.y);
  });

  it('дуга связи заметна: вынос не схлопывается в хорду через ядро', () => {
    for (const e of layout.edges) {
      const q = edgePath(e).split('Q ')[1]!.split(' ');
      const control = { x: Number(q[0]), y: Number(q[1]) };
      const mid = { x: (e.x1 + e.x2) / 2, y: (e.y1 + e.y2) / 2 };
      const len = Math.hypot(e.x2 - e.x1, e.y2 - e.y1);
      // the mutation EDGE_BOW = 0.0005 survived "farther from the centre than the midpoint"
      expect(distance(control, mid)).toBeGreaterThan(len * 0.08);
    }
  });

  it('оба конца связи взяты у СВОИХ узлов — все четыре координаты', () => {
    for (const e of layout.edges) {
      const from = byId.get(e.from)!;
      const to = byId.get(e.to)!;
      expect(e.x1).toBeCloseTo(from.x, 9);
      expect(e.y1).toBeCloseTo(from.y, 9);
      expect(e.x2).toBeCloseTo(to.x, 9);
      expect(e.y2).toBeCloseTo(to.y, 9);
      // and the path starts/ends at NODE coordinates, not at the edge's fields
      const d = edgePath(e);
      expect(d.startsWith(`M ${from.x.toFixed(2)} ${from.y.toFixed(2)}`)).toBe(true);
      expect(d.endsWith(`${to.x.toFixed(2)} ${to.y.toFixed(2)}`)).toBe(true);
    }
  });

  it('подпись зоны не ложится ни на одну соту карты, включая чужие', () => {
    for (const z of layout.zones) {
      for (const n of layout.nodes) {
        // the "label side reversed" mutation moved the label onto a neighbouring cluster
        expect(Math.hypot(n.x - z.labelX, n.y - z.labelY)).toBeGreaterThan(HEX_R * 1.5);
      }
    }
  });

  it('подложка зоны строго шире своего кластера — иначе она не читается как группа', () => {
    for (const z of layout.zones) {
      const own = layout.nodes.filter((n) => n.zone === z.id);
      const far = Math.max(...own.map((n) => distance(n, z)));
      // the mutation ZONE_PAD_F = 0 passed: the "covers" condition held identically
      expect(z.r - (far + HEX_R)).toBeGreaterThan(HEX_R * 0.3);
    }
  });

  it('ядро не задето НИ НА ОДНОЙ форме дерева, и порог берётся от нарисованного ядра', () => {
    const shapes = [[3, 3, 3, 3, 3, 3], [6, 6], [2, 2, 2], [5, 4, 3, 1], [1, 1, 1, 1]];
    // the core is drawn with radius 0.82·R (HoneycombTree), a cell with 0.98·R: they touch at 1.8·R
    const touch = HEX_R * 1.8;
    for (const shape of shapes) {
      const { zones, nodes } = tree(shape);
      const laid = layoutTree(zones, nodes);
      for (const n of laid.nodes) {
        expect(distance(n, laid.core), `форма ${shape.join('/')}`).toBeGreaterThan(touch);
      }
    }
  });
});
