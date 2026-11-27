/**
 * ГЕОМЕТРИЯ СОТ. Чистая математика, без DOM: раскладку обязан проверять тест, а
 * не глаз, иначе «узлы наехали друг на друга» обнаруживается уже в ролике.
 *
 * Соты pointy-top. Для такой соты все шесть соседей равноудалены на `√3·R` —
 * это и есть минимальное безопасное расстояние между центрами (`NEIGHBOR_F`).
 *
 * 🔴 РАСКЛАДКА БОЛЬШЕ НЕ ЗАШИТА ПОД «ШЕСТЬ ЗОН ПО ТРИ УЗЛА». Прежняя версия
 * держала ровно три угла кластера и шесть слотов по 60°: попытка описать бизнес
 * пятью зонами или дать зоне четвёртый узел молча накладывала соты друг на
 * друга. Теперь и радиус кластера, и радиус круга зон ВЫВОДЯТСЯ из числа
 * элементов, а `layoutTree` принимает любое дерево — шаблон продукта стал одним
 * из возможных, а не единственным.
 */
import { TREE_NODES, TREE_ZONES, type TreeNode, type TreeZone, type ZoneId } from '../config/template-tree.js';

/** Радиус соты: центр → вершина. Единицы viewBox, не пиксели. */
export const HEX_R = 22;

/** Минимальное расстояние между центрами сот, в долях `HEX_R`: смежные соты. */
export const NEIGHBOR_F = Math.sqrt(3);

/**
 * Зазор между соседними кластерами, в долях `HEX_R`. Держит зоны различимыми
 * как отдельные группы: без зазора шесть кластеров сливаются в одно поле сот и
 * «зона» перестаёт читаться.
 */
export const ZONE_GAP_F = 1.3;

/** Поле подложки зоны вокруг крайних сот кластера, в долях `HEX_R`. */
export const ZONE_PAD_F = 0.62;

/**

 * Поле вокруг карты, в долях HEX_R. В него уезжают подписи зон, поэтому запас
 * считается не «на глаз»: замер показал, что при 2.05 верхняя подпись
 * обрезалась краем — от точки подписи вверх уходит ещё высота кегля.
 *
 * 🔴 ПОДПИСЕЙ УЗЛОВ ВНУТРИ СОТЫ НЕТ — И ЭТО РАСЧЁТ, А НЕ ЗАБЫВЧИВОСТЬ.
 * Замер: 18 сот на экране 360 px дают соте ~38 px, в неё влезает текст ~7 px.
 * Минимум продукта — 13 px (дислексия у единственного заказчика этих правил).
 * Поэтому в соте живёт значок состояния, а имя узла стоит в легенде под
 * картой и заголовком разбора участка (см. HoneycombTree.tsx). Подпись ЗОНЫ на карте есть (только у активной),
 * и она лежит в поле по краю — под неё и берётся этот запас: полоса между
 * краем и крайними сотами обязана вмещать строку кеглем 14.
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
  /** радиус подложки зоны — под неё же рисуется рамка группы */
  r: number;
  /** точка подписи зоны: в свободной полосе над или под всеми сотами карты */
  labelX: number;
  labelY: number;
  /** куда от `labelX` уходит строка: к краю карты она прижата, а не центрирована */
  labelAnchor: LabelAnchor;
}

export type LabelAnchor = 'start' | 'middle' | 'end';

/**
 * Поле между краем карты и прижатой к нему подписью зоны, в долях `HEX_R`.
 * Без него первая буква ложится на рамку карты.
 */
export const LABEL_EDGE_F = 0.3;

/**
 * Где подпись зоны встаёт по вертикали: смещение базовой линии от середины
 * свободной полосы, в единицах карты. Прописные без выносных вниз: середина
 * полосы + треть кегля (14) ставит глаз строки ровно в середину.
 */
export const LABEL_BASELINE_SHIFT = 5;

/**
 * Прямоугольник подписи зоны в единицах карты — ОЦЕНКА по числу знаков.
 *
 * Коэффициент 0.8 em на знак — с запасом над замером в Chromium (прописные,
 * трекинг 0.08em: «ЛЮДИ И ПРАВИЛА · 3/3» — 187 единиц на 20 знаков при кегле
 * 14, то есть 0.67 em): на iPhone шрифт подменяется системным, и подпись
 * там шире, чем на машине разработчика.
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

/** Вершины pointy-top соты: первая смотрит вверх. */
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
 * Радиус кольца, по которому стоят узлы внутри зоны.
 *
 * Условие одно: соседи по кольцу не ближе `√3·R`. Отсюда
 * `2·Rc·sin(π/k) ≥ √3·R`. При k=3 формула даёт ровно `R` — прежнюю раскладку
 * из трёх взаимно-смежных сот, то есть старый вид сохраняется как частный
 * случай, а не поддерживается отдельной веткой кода.
 */
export function clusterRadius(count: number): number {
  if (count <= 1) return 0;
  return (NEIGHBOR_F * HEX_R) / (2 * Math.sin(Math.PI / count));
}

/** Габарит кластера: от центра зоны до внешней вершины крайней соты. */
export function clusterExtent(count: number): number {
  return clusterRadius(count) + HEX_R;
}

/**
 * Радиус круга, по которому расставлены зоны.
 *
 * Два условия сразу: соседние кластеры не пересекаются
 * (`2·Rz·sin(π/N) ≥ 2·extent + зазор`) и ни один кластер не наезжает на ядро
 * (`Rz ≥ extent + 2·R`). Берётся максимум — иначе при трёх зонах карта сходится
 * в центр, а при десяти зоны налезают друг на друга.
 */
export function zoneRingRadius(zoneCount: number, maxExtent: number): number {
  const gap = ZONE_GAP_F * HEX_R;
  const bySpacing = zoneCount > 1 ? (maxExtent + gap / 2) / Math.sin(Math.PI / zoneCount) : 0;
  const byCore = maxExtent + 2 * HEX_R;
  return Math.max(bySpacing, byCore);
}

/**
 * Раскладка дерева. Порядок узлов внутри зоны — как в переданном списке:
 * конфиг задаёт и смысл, и место, чтобы «переставить узел» было правкой одного
 * файла.
 *
 * `slot` у зоны — позиция на круге в долях полного оборота (0 — сверху, дальше
 * по часовой). Если зона его не задаёт, берётся её номер в списке.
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
   * 🔴 СЛОТЫ ПРИНИМАЮТСЯ, ТОЛЬКО ЕСЛИ ОНИ ПЕРЕСТАНОВКА 0..N−1. Ревью показало,
   * ради чего: убрать из конфига одну зону, не перенумеровав остальные, —
   * первое, что сделает владелец. Слоты {0,1,3,4,5} при пяти зонах уникальны, и
   * прежняя проверка конфига их принимала, а сектор считался как
   * `slot × 360/N` — 5 ≡ 0 (mod 5), и две зоны вставали В ОДНУ ТОЧКУ: шесть сот
   * сливались в три, подписи ложились друг на друга. Молча, как и раньше.
   *
   * Спорный набор — не повод падать на публичной странице: место берётся по
   * порядку в списке, смысл конфига («зона стоит там, где написано») теряется
   * только для заведомо противоречивого ввода.
   */
  const slots = zones.map((z, i) => z.slot ?? i);
  const slotsUsable =
    new Set(slots).size === zoneCount && slots.every((s) => Number.isInteger(s) && s >= 0 && s < zoneCount);

  const laidZones: LaidZone[] = zones.map((zone, i) => {
    const angle = -90 + (slotsUsable ? slots[i]! : i) * step;
    const center = polar(ringRadius, angle);
    const count = inZone.get(zone.id)?.length ?? 0;
    const r = clusterExtent(count) + ZONE_PAD_F * HEX_R;
    // точка подписи ставится ниже, когда известны все соты: полоса считается от них
    return { id: zone.id, title: zone.title, x: center.x, y: center.y, r, labelX: 0, labelY: 0, labelAnchor: 'middle' };
  });

  const laidNodes: LaidNode[] = [];
  for (const zone of laidZones) {
    const members = inZone.get(zone.id) ?? [];
    const radius = clusterRadius(members.length);
    members.forEach((node, i) => {
      // первый узел кластера смотрит вверх — так тройка встаёт ровно так же,
      // как в прежней раскладке (углы 90/210/330 от направления «вниз»)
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
      // связь рисуется один раз: A→B и B→A это одна линия на карте
      const key = [node.id, pulledId].sort().join('~');
      if (seen.has(key)) continue;
      seen.add(key);
      edges.push({ from: node.id, to: pulledId, x1: from.x, y1: from.y, x2: to.x, y2: to.y });
    }
  }

  // карта квадратная: кластеры расставлены по кругу, и любой другой viewBox
  // резал бы её по одной из осей на узком экране
  const extent = ringRadius + maxExtent + (MAP_PADDING_FACTOR - 1) * HEX_R;

  /**
   * 🔴 ПОДПИСЬ ЗОНЫ ЖИВЁТ В СВОБОДНОЙ ПОЛОСЕ, А НЕ У СВОЕГО КЛАСТЕРА.
   *
   * Прежде подпись центрировалась по кластеру и отступала от него вверх или
   * вниз. Замер на iPhone (375 px, 24.09): у боковых зон строка шириной с
   * полкарты уходила за левый край («ЛЮДИ И ПРАВИЛА» обрезано) и ложилась на
   * соты нижней зоны; в Chromium «ЛЮДИ И ПРАВИЛА · 3/3» задевала 2 соты,
   * «ИСПОЛНЕНИЕ» и «ДАННЫЕ И УЧЁТ» — по одной. Кегль уменьшать нельзя
   * (минимум продукта 13 px).
   *
   * Теперь строка стоит в полосе между краем карты и крайними сотами — сверху
   * для зон верхней половины, снизу для нижней. В этой полосе по построению нет
   * ни одной соты, при любой форме дерева. По горизонтали строка ПРИЖАТА к краю
   * со стороны своей зоны (левые зоны — к левому, правые — к правому) и уходит
   * внутрь карты: ей не нужно знать собственную ширину, чтобы не вылезти.
   */
  // ядро (радиус HEX_R в центре) входит в счёт: на дереве без узлов полоса не схлопывается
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

/** Расстояние между точками — для замков раскладки. */
export function distance(a: Point, b: Point): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/** Насколько связь отходит от прямой, в долях своей длины. */
export const EDGE_BOW = 0.16;

/**
 * Связь рисуется ДУГОЙ, огибающей центр, а не хордой через него.
 *
 * Замер на живой карте: прямые линии между противоположными зонами сошлись в
 * центре звездой поверх ядра, и каскад читался как шум, а не как «этот тянет
 * вот этот». Дуга уводит середину связи наружу — линии расходятся веером и не
 * накрывают ни ядро, ни соты.
 *
 * Контрольная точка отодвигается ОТ центра карты; для связи, чья середина
 * лежит ровно в центре, направление берётся перпендикуляром к самой связи —
 * иначе нормировать было бы нечего и дуга схлопнулась бы в ту же хорду.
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
