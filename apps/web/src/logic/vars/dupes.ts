/**
 * ДУБЛИ ПЕРЕМЕННЫХ И СТРОГИЙ СПИСОК. Ничего не трактует по смыслу: сравниваются
 * только ключи, которые приносит вызывающий (formulaKey — нормализованная формула
 * от разборщика, dimsKey — ключ измерения от units.ts).
 */
import type { VarDef, VarScope } from './types';

export type DupeInput = Pick<VarDef, 'id' | 'unit' | 'scope' | 'kind'> & {
  formulaKey?: string;
  dimsKey: string;
};

export interface DuplicateGroup {
  formulaKey: string;
  dimsKey: string;
  scope: VarScope;
  /** id переменных группы, отсортированы */
  ids: string[];
  /** единицы участников в том же порядке (одна формула в разных единицах — повод посмотреть) */
  units: string[];
}

/**
 * Группы переменных-ФОРМУЛ с одинаковыми formulaKey, dimsKey и scope — это
 * предупреждения о дублях. Входы (kind 'input') и формулы без formulaKey не
 * участвуют. Группа — от двух участников. Порядок групп — по formulaKey,
 * dimsKey, scope.
 */
export function duplicateGroups(vars: DupeInput[]): DuplicateGroup[] {
  const by = new Map<string, DupeInput[]>();
  for (const v of vars) {
    if (v.kind !== 'formula' || v.formulaKey === undefined) continue;
    const k = JSON.stringify([v.formulaKey, v.dimsKey, v.scope]);
    const arr = by.get(k);
    if (arr) arr.push(v);
    else by.set(k, [v]);
  }
  const out: DuplicateGroup[] = [];
  for (const arr of by.values()) {
    if (arr.length < 2) continue;
    const sorted = [...arr].sort((a, b) => cmp(a.id, b.id));
    out.push({
      formulaKey: sorted[0].formulaKey!,
      dimsKey: sorted[0].dimsKey,
      scope: sorted[0].scope,
      ids: sorted.map((v) => v.id),
      units: sorted.map((v) => v.unit),
    });
  }
  out.sort((a, b) => cmp(a.formulaKey, b.formulaKey) || cmp(a.dimsKey, b.dimsKey) || cmp(a.scope, b.scope));
  return out;
}

export type StrictInput = Pick<VarDef, 'id' | 'name' | 'scope'> & { dimsKey: string };

export interface StrictGroup<T extends StrictInput = StrictInput> {
  dimsKey: string;
  scope: VarScope;
  vars: T[];
}

/**
 * Строгий список: группы по (dimsKey, scope), внутри — по имени (русская
 * сортировка localeCompare 'ru'), при равных именах — по id. Группы — по dimsKey,
 * затем scope. Смысл не трактуется.
 */
export function strictList<T extends StrictInput>(vars: T[]): StrictGroup<T>[] {
  const by = new Map<string, StrictGroup<T>>();
  for (const v of vars) {
    const k = JSON.stringify([v.dimsKey, v.scope]);
    let g = by.get(k);
    if (!g) {
      g = { dimsKey: v.dimsKey, scope: v.scope, vars: [] };
      by.set(k, g);
    }
    g.vars.push(v);
  }
  const out = [...by.values()];
  for (const g of out) g.vars.sort((a, b) => a.name.localeCompare(b.name, 'ru') || cmp(a.id, b.id));
  out.sort((a, b) => cmp(a.dimsKey, b.dimsKey) || cmp(a.scope, b.scope));
  return out;
}

function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
