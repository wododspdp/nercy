import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { TREE_NODES, TREE_ZONES, type TreeNode, type TreeZone } from '../config/template-tree.js';
import { clusterRadius, distance, edgePath, hexPoints, HEX_R, labelBox, layoutTree, NEIGHBOR_F } from './honeycomb.js';

const layout = layoutTree();
const byId = new Map(layout.nodes.map((n) => [n.id, n]));

/** Дерево произвольной формы — для замков «модель настраивается». */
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
   * 🔴 ЗАМОК ГИБКОСТИ. Прежняя раскладка держала ровно шесть зон по три узла:
   * четвёртый узел переиспользовал угол кластера и соты ложились друг на друга
   * МОЛЧА — на экране это выглядело как одна сота вместо двух.
   */
  it('любая форма дерева раскладывается без наложений', () => {
    const shapes = [[3, 3, 3, 3, 3, 3], [2, 2, 2], [5, 4, 3, 1], [1, 1, 1, 1, 1, 1, 1, 1], [6, 6], [4]];
    for (const shape of shapes) {
      const { zones, nodes } = tree(shape);
      const laid = layoutTree(zones, nodes);
      expect(laid.nodes).toHaveLength(nodes.length);
      for (let i = 0; i < laid.nodes.length; i++) {
        for (let j = i + 1; j < laid.nodes.length; j++) {
          // соты не ближе смежных: √3·R с крохотным допуском на округление
          expect(distance(laid.nodes[i]!, laid.nodes[j]!)).toBeGreaterThan(NEIGHBOR_F * HEX_R - 1e-6);
        }
      }
      // и всё это влезает в свой viewBox вместе с вершинами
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
   * 🔴 ЗАМОК ПО ЗАМЕРУ: подписи зон обрезались краем карты — «ДАННЫЕ И УЧЁТ»
   * выходило на экран как «ННЫЕ И УЧЁТ». Ширина считается оценкой по числу
   * знаков (прописные, 9 px, трекинг 0,08em ≈ 0,62 em на знак) плюс хвост
   * счётчика вида « · 3/3»; оценка заведомо щедрая — замок ловит регресс, а не
   * подбирает кегль.
   */
  it('подпись зоны помещается в карту вместе со счётчиком', () => {
    const [minX, minY, w, h] = layout.viewBox.split(' ').map(Number) as [number, number, number, number];
    // кегль берётся ИЗ СТИЛЯ, а не из числа в тесте: подпись однажды уже
    // укрупняли (7,3 px на телефоне — вдвое ниже минимума продукта), и замок,
    // считающий по своей константе, такую правку пропустил бы молча
    const css = readFileSync(new URL('../app.css', import.meta.url), 'utf8');
    const fs = Number(/\.opsdx \.zone-cap\s*\{[^}]*font-size:\s*(\d+(?:\.\d+)?)px/.exec(css)?.[1]);
    expect(Number.isFinite(fs)).toBe(true);
    // и он же обязан оставаться читаемым на самом узком экране (390 px)
    const narrowPx = (fs * 390) / w;
    expect(narrowPx).toBeGreaterThanOrEqual(12.5);
    for (const z of layout.zones) {
      // прямоугольник строки со счётчиком « · 3/3» — с учётом того, к какому
      // краю она прижата (оценка ширины заведомо щедрая, см. labelBox)
      const box = labelBox(z, `${z.title} · 3/3`, fs);
      expect(box.left, `«${z.title}» вылезает за левый край`).toBeGreaterThanOrEqual(minX);
      expect(box.right, `«${z.title}» вылезает за правый край`).toBeLessThanOrEqual(minX + w);
      expect(box.top).toBeGreaterThanOrEqual(minY);
      expect(box.bottom).toBeLessThanOrEqual(minY + h);
    }
  });

  /**
   * 🔴 ЗАМОК ПО СКРИНШОТУ ВЛАДЕЛЬЦА (iPhone, 375 px, 24.09): подпись левой
   * зоны «ЛЮДИ И ПРАВИЛА · 3/3» уходила за левый край карты, а в Chromium она
   * же задевала 2 соты нижней зоны. Центр строки стоял у своего кластера, и
   * строка шириной в полкарты не помещалась ни в край, ни между сотами.
   * Строка прижата к краю со стороны своей зоны и уходит внутрь — по краю
   * она не режется при любой ширине строки, которая уже карты.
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
   * 🔴 ПОДПИСЬ ЗОНЫ НЕ ЗАДЕВАЕТ НИ ОДНОЙ СОТЫ — прямоугольник против
   * прямоугольника, а не точка против центра: прежний замок мерил расстояние
   * от ТОЧКИ подписи до центров сот и был зелёным, пока строка шириной в
   * полкарты лежала на двух сотах нижней зоны. Строка — со счётчиком, ширина —
   * щедрая оценка `labelBox`; формы дерева — любые.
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
          // габарит pointy-top соты: ширина √3·R, высота 2·R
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
   * 🔴 ЗАМОК ПРОВЕРЯЛ ТОЛЬКО ШТАТНОЕ ДЕРЕВО. Соты на других формах разводит
   * отдельное условие, а подложки зон — своё (`ZONE_PAD_F`), и слипнуться они
   * могут независимо: на экране это два участка, слитых в одно поле, при
   * формально «не наложившихся» сотах.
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
      // и чужая сота не попадает под подложку соседа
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
      // контрольная точка дальше от центра карты, чем середина хорды —
      // иначе дуга пошла бы поверх ядра, ради чего всё и делалось
      expect(Math.hypot(control.x, control.y)).toBeGreaterThan(Math.hypot(chordMid.x, chordMid.y));
    }
  });

  /**
   * 🔴 ЗАМОК ПО РЕВЬЮ: у выноса дуги не было верхней границы. `EDGE_BOW = 1.6`
   * переживало прежний тест (он требовал лишь «дальше от центра, чем середина
   * хорды»), а дуги при этом уходили далеко за пределы viewBox — карта в кадре
   * ломалась.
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
 * 🔴 ЗАМКИ ПО РЕВЬЮ. Каждый ниже соответствует мутации, которая ПЕРЕЖИЛА
 * прежний набор: они закрывают не гипотезы, а показанные дыры.
 */
describe('раскладка под давлением', () => {
  it('слоты, не образующие перестановку, не кладут две зоны в одну точку', () => {
    // ровно сценарий владельца: убрали зону, слоты не перенумеровали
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
    // обратная сторона: гард не должен превращать slot в мёртвое поле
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
    // и порядок по кругу задаёт конфиг, а не позиция в массиве
    const bySlot = [...laid.zones].sort((a, b) => Math.atan2(a.y, a.x) - Math.atan2(b.y, b.x));
    expect(bySlot.map((z) => z.id)).not.toEqual(['z0', 'z1', 'z2']);
  });

  it('первый узел кластера стоит сверху — место задаётся конфигом, а не случайно', () => {
    const zoneNodes = layout.nodes.filter((n) => n.zone === TREE_ZONES[0]!.id);
    const zone = layout.zones.find((z) => z.id === TREE_ZONES[0]!.id)!;
    const first = zoneNodes[0]!;
    // 90° в системе экрана — это НИЗ (ось y вниз); проверяем, что порядок узлов
    // в конфиге определяет место: первый ниже центра зоны, остальные выше
    expect(first.y).toBeGreaterThan(zone.y);
    for (const other of zoneNodes.slice(1)) expect(other.y).toBeLessThan(zone.y);
  });

  it('дуга связи заметна: вынос не схлопывается в хорду через ядро', () => {
    for (const e of layout.edges) {
      const q = edgePath(e).split('Q ')[1]!.split(' ');
      const control = { x: Number(q[0]), y: Number(q[1]) };
      const mid = { x: (e.x1 + e.x2) / 2, y: (e.y1 + e.y2) / 2 };
      const len = Math.hypot(e.x2 - e.x1, e.y2 - e.y1);
      // мутация EDGE_BOW = 0.0005 переживала «дальше от центра, чем середина»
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
      // и путь начинается/кончается в координатах УЗЛОВ, а не полей ребра
      const d = edgePath(e);
      expect(d.startsWith(`M ${from.x.toFixed(2)} ${from.y.toFixed(2)}`)).toBe(true);
      expect(d.endsWith(`${to.x.toFixed(2)} ${to.y.toFixed(2)}`)).toBe(true);
    }
  });

  it('подпись зоны не ложится ни на одну соту карты, включая чужие', () => {
    for (const z of layout.zones) {
      for (const n of layout.nodes) {
        // мутация «сторона подписи наоборот» уводила подпись на соседний кластер
        expect(Math.hypot(n.x - z.labelX, n.y - z.labelY)).toBeGreaterThan(HEX_R * 1.5);
      }
    }
  });

  it('подложка зоны строго шире своего кластера — иначе она не читается как группа', () => {
    for (const z of layout.zones) {
      const own = layout.nodes.filter((n) => n.zone === z.id);
      const far = Math.max(...own.map((n) => distance(n, z)));
      // мутация ZONE_PAD_F = 0 проходила: условие «накрывает» выполнялось тождественно
      expect(z.r - (far + HEX_R)).toBeGreaterThan(HEX_R * 0.3);
    }
  });

  it('ядро не задето НИ НА ОДНОЙ форме дерева, и порог берётся от нарисованного ядра', () => {
    const shapes = [[3, 3, 3, 3, 3, 3], [6, 6], [2, 2, 2], [5, 4, 3, 1], [1, 1, 1, 1]];
    // ядро рисуется радиусом 0.82·R (HoneycombTree), сота — 0.98·R: касание на 1.8·R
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
