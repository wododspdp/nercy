import { describe, expect, it } from 'vitest';
import { duplicateGroups, strictList, type DupeInput } from './dupes';

describe('duplicateGroups', () => {
  const base = { unit: 'деньги/мес', scope: 'node' as const, kind: 'formula' as const, dimsKey: 'M·T-1' };
  it('совпали formulaKey + dimsKey + scope → группа; иное — нет', () => {
    const vars: DupeInput[] = [
      { ...base, id: 'b', formulaKey: 'rate*hours' },
      { ...base, id: 'a', formulaKey: 'rate*hours', unit: 'деньги/ч' },
      { ...base, id: 'c', formulaKey: 'rate*hours', scope: 'system' }, // another scope
      { ...base, id: 'd', formulaKey: 'rate*hours', dimsKey: 'M' }, // another dimension
      { ...base, id: 'e', formulaKey: 'rate+hours' },
      { ...base, id: 'f', formulaKey: 'rate*hours', kind: 'input' }, // an input does not take part
      { ...base, id: 'g' }, // без formulaKey
    ];
    expect(duplicateGroups(vars)).toEqual([
      { formulaKey: 'rate*hours', dimsKey: 'M·T-1', scope: 'node', ids: ['a', 'b'], units: ['деньги/ч', 'деньги/мес'] },
    ]);
  });
  it('нет дублей — пусто', () => {
    expect(duplicateGroups([{ ...base, id: 'a', formulaKey: 'x' }])).toEqual([]);
  });
});

describe('strictList', () => {
  it('группы по (dimsKey, scope), внутри по имени', () => {
    const out = strictList([
      { id: 'v3', name: 'Ставка', scope: 'person', dimsKey: 'M·T-1' },
      { id: 'v1', name: 'Время цикла', scope: 'node', dimsKey: 'T' },
      { id: 'v2', name: 'Бюджет', scope: 'person', dimsKey: 'M·T-1' },
      { id: 'v0', name: 'Аренда', scope: 'system', dimsKey: 'M·T-1' },
      { id: 'v4', name: 'Ожидание', scope: 'node', dimsKey: 'T' },
    ]);
    expect(out.map((g) => [g.dimsKey, g.scope, g.vars.map((v) => v.name)])).toEqual([
      ['M·T-1', 'person', ['Бюджет', 'Ставка']],
      ['M·T-1', 'system', ['Аренда']],
      ['T', 'node', ['Время цикла', 'Ожидание']],
    ]);
  });
});
