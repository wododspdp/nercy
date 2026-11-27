/**
 * "Layers on top of variables": the layer mechanism reads VARIABLES.
 *
 * A layer field is bound to a variable by the variable's passport (`VarDef.bind`), by the variable
 * id — so renaming a variable (its name) does not break the layer, while the id
 * is immutable. The computed value of a variable at a node takes precedence over the layer field; layer
 * fields take precedence over the economics defaults.
 *
 * The dimension is checked: "delay price" is money per unit of time (per
 * job or not), "unit price"/"failure price" is money (per piece or not).
 * A wrong dimension is a loud binding error; the field is never substituted silently.
 * DES model time is dimensionless — its unit is set by the layer setting `modelTimeUnit` (hours by default), and the
 * delay price is converted from the canonical "money/h".
 */
import type { VarDef, Dims } from '../vars/types.js';
import type { VarModel } from '../vars/engine.js';
import { parseInstKey, isVarError, type Val } from '../vars/graph.js';
import { parseUnit, isVarError as isUnitErr } from '../vars/units.js';

export type FinanceBind = 'finance.unitCost' | 'finance.delayCostRate' | 'finance.failureCost';
export const FINANCE_BINDS: readonly FinanceBind[] = ['finance.unitCost', 'finance.delayCostRate', 'finance.failureCost'];
export type BoundFinance = Partial<Record<'unitCost' | 'delayCostRate' | 'failureCost', number>>;

const eqDims = (d: Dims, want: Dims): boolean =>
  (['T', 'M', 'N', 'P', 'W'] as const).every((k) => (d[k] ?? 0) === (want[k] ?? 0));

/** Which dimensions are legal for a field (canonical units: money, hour, piece). */
const ALLOWED: Record<FinanceBind, Dims[]> = {
  'finance.unitCost': [{ M: 1 }, { M: 1, N: -1 }],
  'finance.failureCost': [{ M: 1 }, { M: 1, N: -1 }],
  'finance.delayCostRate': [{ M: 1, T: -1 }, { M: 1, N: -1, T: -1 }],
};

export interface BindResult {
  /** node → fields taken from variables */
  fields: Record<string, BoundFinance>;
  /** binding errors (loud: the layer shows why a field was not taken) */
  errors: string[];
}

export function financeFromVars(
  vars: readonly VarDef[],
  model: VarModel,
  vals: ReadonlyMap<string, Val>,
  /** time unit of the model (a layer setting, hours by default) */
  modelTimeUnit = 'ч',
): BindResult {
  const fields: Record<string, BoundFinance> = {};
  const errors: string[] = [];
  const bound = new Map<FinanceBind, VarDef[]>();
  // first the validity of a binding, then duplicates — an invalid second one does not cancel a valid first one
  for (const v of vars) {
    const b = v.bind;
    if (b === undefined) continue;
    if (!(FINANCE_BINDS as readonly string[]).includes(b)) { errors.push(`«${v.name}»: привязка «${b}» неизвестна`); continue; }
    const fb = b as FinanceBind;
    if (v.scope !== 'node') { errors.push(`«${v.name}»: поле узла — переменная обязана быть области «узел»`); continue; }
    const u = model.units.get(v.id);
    if (u === undefined) { errors.push(`«${v.name}»: единица не разобрана`); continue; }
    if (!ALLOWED[fb].some((d) => eqDims(u.dims, d))) {
      errors.push(`«${v.name}» (${v.unit}): для «${fb}» нужна ${fb === 'finance.delayCostRate' ? 'цена в единицу времени (деньги/ч)' : 'цена (деньги)'}`);
      continue;
    }
    bound.set(fb, [...(bound.get(fb) ?? []), v]);
  }
  // the canonical time unit of variables is the hour; DES model time is dimensionless — converted by the setting
  const tu = parseUnit(modelTimeUnit);
  const hoursPerModelUnit = !isUnitErr(tu) && tu.dims.T === 1 && Object.keys(tu.dims).length === 1 ? tu.scale : NaN;
  for (const [fb, list] of bound) {
    if (list.length > 1) {
      errors.push(`«${fb}» привязан к нескольким переменным: ${list.map((x) => `«${x.name}»`).join(', ')} — ни одна не взята`);
      continue;
    }
    const v = list[0]!;
    const field = fb.slice('finance.'.length) as keyof BoundFinance;
    if (field === 'delayCostRate' && !Number.isFinite(hoursPerModelUnit)) {
      errors.push(`время модели «${modelTimeUnit}» не единица времени — цена задержки из «${v.name}» не взята`);
      continue;
    }
    const failed: string[] = [];
    for (const [k, val] of vals) {
      const { varId: id, target } = parseInstKey(k);
      if (id !== v.id) continue;
      // a formula error at a node is named, not silently replaced by the layer field
      if (isVarError(val) || !Number.isFinite(val)) { failed.push(target); continue; }
      (fields[target] ??= {})[field] = field === 'delayCostRate' ? val * hoursPerModelUnit : val;
    }
    if (failed.length > 0) errors.push(`«${v.name}»: не посчиталась на ${failed.sort().join(', ')} — там поле слоя`);
  }
  return { fields, errors };
}
