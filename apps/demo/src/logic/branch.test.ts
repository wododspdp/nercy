import { describe, expect, it } from 'vitest';
import { CASCADE_DEPTH, TREE_NODES, type TreeNode } from '../config/template-tree.js';
import { diagnose } from './diagnose.js';
import { branchOf, edgeKey, nameToShow } from './branch.js';

/** Цепочка a→b→c→d плюс отдельный e, тянущий a. */
const chain: TreeNode[] = ['a', 'b', 'c', 'd', 'e'].map((id) => ({
  id,
  zone: 'data',
  fix: 'self',
  title: id,
  role: 'роль',
  healthy: 'норма',
  pulls: id === 'a' ? ['b'] : id === 'b' ? ['c'] : id === 'c' ? ['d'] : id === 'e' ? ['a'] : [],
}));

describe('ветка узла', () => {
  it('идёт в обе стороны: и на что влияет, и от чего зависит', () => {
    const b = branchOf('b', chain, 1);
    expect([...b.downstream]).toEqual(['c']);
    expect([...b.upstream]).toEqual(['a']);
    expect(b.lit).toEqual(new Set(['a', 'b', 'c']));
  });

  it('глубина обрывает обход — как каскад диагноза', () => {
    expect(branchOf('a', chain, 1).lit).toEqual(new Set(['a', 'b', 'e']));
    expect(branchOf('a', chain, 2).lit).toEqual(new Set(['a', 'b', 'c', 'e']));
  });

  it('рёбра ветки названы теми же ключами, что рисует карта', () => {
    const b = branchOf('b', chain, 1);
    expect(b.edges.has(edgeKey('a', 'b'))).toBe(true);
    expect(b.edges.has(edgeKey('b', 'c'))).toBe(true);
    expect(b.edges.has(edgeKey('c', 'd'))).toBe(false);
  });

  it('петля и повторный приход не зацикливают обход', () => {
    const loop: TreeNode[] = [
      { id: 'x', zone: 'data', fix: 'self', title: 'x', role: '', healthy: '', pulls: ['y'] },
      { id: 'y', zone: 'data', fix: 'self', title: 'y', role: '', healthy: '', pulls: ['x'] },
    ];
    const b = branchOf('x', loop, 5);
    expect(b.lit).toEqual(new Set(['x', 'y']));
  });

  it('связь на несуществующий узел не подсвечивает пустоту', () => {
    const broken: TreeNode[] = [{ id: 'x', zone: 'data', fix: 'self', title: 'x', role: '', healthy: '', pulls: ['нет-такого'] }];
    const b = branchOf('x', broken, 2);
    expect(b.lit).toEqual(new Set(['x']));
    expect(b.edges.size).toBe(0);
  });

  it('на шаблонном дереве ветка не пуста и не накрывает всю карту', () => {
    const b = branchOf('traffic');
    expect(b.lit.size).toBeGreaterThan(1);
    expect(b.lit.size).toBeLessThan(TREE_NODES.length);
    expect(CASCADE_DEPTH).toBeGreaterThan(0);
  });

  it('неизвестный узел даёт ветку из самого себя, а не падение', () => {
    const b = branchOf('нет-такого');
    expect(b.lit).toEqual(new Set(['нет-такого']));
  });
});

/**
 * 🔴 ЗАМОК ПО РЕВЬЮ: мутация `depth = CASCADE_DEPTH` → `depth = 1` переживала
 * прогон. Прежний тест проверял саму константу (`CASCADE_DEPTH > 0`), а не то,
 * что ветка ею пользуется — то есть подсветка на карте могла тихо перестать
 * совпадать с кругом последствий, который человеку уже посчитали.
 *
 * Ожидание — ПИН по шаблонному дереву, а не пересчёт той же формулой: иначе
 * замок повторил бы за кодом любую ошибку.
 */
describe('глубина ветки взята из конфига, а не зашита', () => {
  it('ветка «Потока заявок» на шаблонном дереве — ровно этот состав', () => {
    const lit = [...branchOf('traffic').lit].sort();
    expect(lit).toEqual(['base', 'channels', 'firstreply', 'qualify', 'report', 'roles', 'traffic']);
  });

  it('на глубине 1 состав ДРУГОЙ — значит дефолт действительно доходит до кода', () => {
    const shallow = [...branchOf('traffic', TREE_NODES, 1).lit].sort();
    expect(shallow).toEqual(['base', 'channels', 'firstreply', 'traffic']);
    expect(shallow).not.toEqual([...branchOf('traffic').lit].sort());
  });
});

/**
 * 🔴 РАСХОЖДЕНИЕ С КАСКАДОМ — СВОЙСТВО, А НЕ БАГ, и оно записано числом.
 * Докстринг обещал «ровно тот круг последствий, который посчитали», а ветка
 * двусторонняя: на карте горит узел, которого нет в счётчике «задето N из M».
 * Замок фиксирует и сам факт, и его причину — иначе следующая правка «починит»
 * несуществующее расхождение либо, наоборот, сделает ветку односторонней.
 */
describe('ветка шире каскада — и это названо', () => {
  it('подсветка включает то, ОТ ЧЕГО зависит узел, а диагноз — нет', () => {
    const diag = diagnose(['chat-leads']);
    const lit = branchOf('traffic').lit;
    const extra = [...lit].filter((id) => !diag.byId.has(id));
    // «Источники» тянут «Поток заявок», поэтому в ветке они есть, а в диагнозе нет
    expect(extra).toEqual(['channels']);
    // и наоборот: всё, что диагноз считает задетым вниз по течению, ветка накрывает
    for (const id of ['firstreply', 'base', 'qualify']) expect(lit.has(id)).toBe(true);
  });
});

describe('чьё имя показывает карта', () => {
  it('в фокус-режиме — выбранный узел, даже если курсор на погашенной соте', () => {
    expect(nameToShow('traffic', 'cash', true)).toBe('traffic');
  });

  it('вне фокуса — наведение важнее выбора: человек изучает карту курсором', () => {
    expect(nameToShow('traffic', 'cash', false)).toBe('cash');
  });

  it('без наведения показывается выбранный, без обоих — ничего', () => {
    expect(nameToShow('traffic', null, false)).toBe('traffic');
    expect(nameToShow(null, null, true)).toBeNull();
    // фокус без выбора невозможен, но и он не должен ломать правило
    expect(nameToShow(null, 'cash', true)).toBe('cash');
  });
});
