/**
 * ВЕТКА УЗЛА: что он тянет и что тянет его.
 *
 * Взято из операционной карты платформы: там связи не висят на экране постоянно
 * — они появляются по клику на узел, в ОБЕ стороны (от чего зависит ↑ и на что
 * влияет ↓). Причина та же, что была там: тридцать с лишним постоянных линий
 * читаются как паутина, в которой не видно ни зон, ни каскада.
 *
 * Глубина обхода — та же `CASCADE_DEPTH`, что у диагноза, но состав ШИРЕ и это
 * намеренно: каскад диагноза идёт только ВНИЗ по `pulls` («что тянется следом»),
 * а ветка — в обе стороны, потому что вопрос у карты другой: «от чего этот
 * участок зависит и на что влияет». Поэтому в подсветке бывает узел, который в
 * счётчике «задето N из M» не участвует, — он не болит, он объясняет.
 */
import { CASCADE_DEPTH, nodeById, TREE_NODES, type TreeNode } from '../config/template-tree.js';

export interface Branch {
  /** сам узел */
  focus: string;
  /** на что влияет — по стрелкам `pulls` от узла */
  downstream: Set<string>;
  /** от чего зависит — по стрелкам `pulls`, ведущим В узел */
  upstream: Set<string>;
  /** всё вместе, включая сам узел: по этому множеству гасится остальная карта */
  lit: Set<string>;
  /** рёбра ветки в том же виде, что ключи карты: `a~b`, концы отсортированы */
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
 * `nodes` параметром — та же точка подмены, что в `diagnose`/`estimate`: дерево
 * может прийти не из шаблона продукта, и ветка обязана считаться по тому
 * дереву, которое показано на экране.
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
 * ЧЬЁ ИМЯ ПОКАЗЫВАТЬ на карте: наведённого узла или выбранного.
 *
 * Правило жило выражением внутри компонента и потому не проверялось: серверный
 * рендер наведения не воспроизводит, и мутация «показывать всегда наведённый»
 * переживала прогон. А различие видимое: в фокус-режиме наведение на ПОГАШЕННУЮ
 * соту уводило единственную подпись зоны за пределы ветки — карта подписывала
 * участок, который сама же и приглушила.
 */
export function nameToShow(selected: string | null, hovered: string | null, focused: boolean): string | null {
  if (focused && selected) return selected;
  return hovered ?? selected;
}
