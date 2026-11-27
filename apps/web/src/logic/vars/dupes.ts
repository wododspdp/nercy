/**
 * VARIABLE DUPLICATES AND THE STRICT LIST. Nothing is interpreted by meaning: only the keys
 * supplied by the caller are compared (formulaKey is the normalized formula from the parser,
 * dimsKey is the dimension key from units.ts).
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
  /** ids of the variables in the group, sorted */
  ids: string[];
  /** units of the members in the same order (one formula in different units is worth a look) */
  units: string[];
}

/**
 * Groups of FORMULA variables with the same formulaKey, dimsKey and scope are
 * duplicate warnings. Inputs (kind 'input') and formulas without a formulaKey are
 * skipped. A group has at least two members. Groups are ordered by formulaKey,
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
 * Strict list: groups by (dimsKey, scope); inside a group by name (Russian collation,
 * localeCompare 'ru'), ties broken by id. Groups are ordered by dimsKey,
 * then scope. Meaning is not interpreted.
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
