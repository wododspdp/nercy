import { describe, expect, it } from 'vitest';
import { CASCADE_DEPTH, TREE_NODES, type TreeNode } from '../config/template-tree.js';
import { diagnose } from './diagnose.js';
import { branchOf, edgeKey, nameToShow } from './branch.js';

/** Chain a→b→c→d plus a separate e that pulls a. */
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
 * 🔴 LOCK: the mutation `depth = CASCADE_DEPTH` → `depth = 1` used to survive
 * the run. The earlier test checked the constant itself (`CASCADE_DEPTH > 0`),
 * not that the branch uses it — so the highlight on the map could silently stop
 * matching the circle of consequences already computed for the user.
 *
 * The expectation is a PIN on the template tree, not a recomputation with the
 * same formula: otherwise the lock would repeat any mistake in the code.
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
 * 🔴 THE DIFFERENCE FROM THE CASCADE IS A PROPERTY, NOT A BUG, and it is pinned
 * as a number. The branch is two-sided: the map lights a node that is absent
 * from the "N of M affected" counter. The lock pins both the fact and its
 * reason — otherwise the next edit would "fix" a non-existent discrepancy or,
 * conversely, make the branch one-sided.
 */
describe('ветка шире каскада — и это названо', () => {
  it('подсветка включает то, ОТ ЧЕГО зависит узел, а диагноз — нет', () => {
    const diag = diagnose(['chat-leads']);
    const lit = branchOf('traffic').lit;
    const extra = [...lit].filter((id) => !diag.byId.has(id));
    // "Sources" pull "Lead flow", so they are in the branch but not in the diagnosis
    expect(extra).toEqual(['channels']);
    // and conversely: everything the diagnosis counts as affected downstream is covered by the branch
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
    // focus without a selection is impossible, but it must not break the rule either
    expect(nameToShow(null, 'cash', true)).toBe('cash');
  });
});
