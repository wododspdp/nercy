/**
 * Фаза 10 «Слои поверх переменных»: механизм слоёв читает ПЕРЕМЕННЫЕ.
 *
 * Поле слоя привязывается к переменной её паспортом (`VarDef.bind`), по id
 * переменной — поэтому переименование переменной (имя) слой не ломает, а id
 * неизменяем. Вычисленное значение переменной на узле главнее поля слоя; поля
 * слоя — главнее умолчаний экономики (как было).
 *
 * Размерность проверяется: «цена задержки» — деньги в единицу времени (за
 * заявку или без), «цена единицы»/«цена сбоя» — деньги (за штуку или без).
 * Не та размерность — громкая ошибка привязки, поле не подменяется молча.
 * Время модели DES безразмерно — единица задаётся настройкой слоёв `modelTimeUnit` (по умолчанию «ч»), цена задержки пересчитывается из канона «деньги/ч».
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

/** Какие размерности законны для поля (канон: деньги, час, штука). */
const ALLOWED: Record<FinanceBind, Dims[]> = {
  'finance.unitCost': [{ M: 1 }, { M: 1, N: -1 }],
  'finance.failureCost': [{ M: 1 }, { M: 1, N: -1 }],
  'finance.delayCostRate': [{ M: 1, T: -1 }, { M: 1, N: -1, T: -1 }],
};

export interface BindResult {
  /** узел → поля из переменных */
  fields: Record<string, BoundFinance>;
  /** ошибки привязки (громко: слой показывает, почему поле не взято) */
  errors: string[];
}

export function financeFromVars(
  vars: readonly VarDef[],
  model: VarModel,
  vals: ReadonlyMap<string, Val>,
  /** единица времени модели (настройка слоёв, по умолчанию «ч») */
  modelTimeUnit = 'ч',
): BindResult {
  const fields: Record<string, BoundFinance> = {};
  const errors: string[] = [];
  const bound = new Map<FinanceBind, VarDef[]>();
  // ревью (MED): сперва годность привязки, потом дубли — неверная вторая не отменяет верную первую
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
  // ревью (HIGH): канон переменных — час; время модели DES безразмерно — пересчёт по настройке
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
      // ревью (MED): ошибка формулы на узле — названа, а не молча заменена полем слоя
      if (isVarError(val) || !Number.isFinite(val)) { failed.push(target); continue; }
      (fields[target] ??= {})[field] = field === 'delayCostRate' ? val * hoursPerModelUnit : val;
    }
    if (failed.length > 0) errors.push(`«${v.name}»: не посчиталась на ${failed.sort().join(', ')} — там поле слоя`);
  }
  return { fields, errors };
}
