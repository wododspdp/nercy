/**
 * ВЫЧИСЛИТЕЛЬ ПЕРЕМЕННЫХ — сборка модулей в одну модель.
 *
 *   каталог паспортов + сеть  → экземпляры (переменная × цель области),
 *   формулы                   → разбор, проверка единиц, пути по связям,
 *   ссылки                    → граф зависимостей → порядок пересчёта,
 *   вводы (layerValues, 'vars') → значения в канонических единицах,
 *   изменился ввод            → пересчитываются только зависимые.
 *
 * Числа внутри — в КАНОНИЧЕСКИХ единицах (час, деньги, шт, чел); наружу —
 * в единице паспорта. Чистые функции: без React, стора и DOM.
 */
import type { SandboxNet } from '../sandbox.js';
import type { LayerValues, LayerFields } from '../layers/types.js';
import { parseKeyFor } from '../layers/values.js';
import type {
  Computed, InputRecord, Range3, SourceTag, Unit, VarDef, VarError, VarScope, VarValue,
} from './types.js';
import { parseUnit, isVarError as isUnitErr, formatDims, sameDims, defaultPrecision, toGrid, divDims } from './units.js';
import { checkFormula, evaluate, formulaKey, type Ast } from './expr.js';
import { BUILTINS } from './builtins.js';
import { instKey, parseInstKey, plan, recompute, dependencies, dependents, isVarError, type PlanStep, type Val } from './graph.js';
import { netRelations, targetsOfScope } from './relations.js';
import { pointValue, confidenceOf } from './values.js';
import { sampleMonteCarloInputs, summarizeMonteCarlo, type MonteCarloResult } from './montecarlo.js';
import { duplicateGroups, strictList, type DuplicateGroup, type StrictGroup } from './dupes.js';

const verr = (code: VarError['code'], message: string): VarError => ({ code, message });

/* ── связи: как область меняется при переходе ─────────────────────────── */

/**
 * Таблица связей — объекты БЕЗ прототипа и чтение только собственных ключей:
 * `toString`, `valueOf`, `hasOwnProperty` как «связь» раньше возвращали
 * функцию, и следующий сегмент пути ронял весь экран (аудит фазы 3).
 */
const table = (o: Record<string, VarScope>): Record<string, VarScope> => Object.assign(Object.create(null) as Record<string, VarScope>, o);
const TRANSITIONS: Record<VarScope, Record<string, VarScope>> = {
  node: table({ performer: 'person', next: 'node', prev: 'node', out: 'edge', in: 'edge' }),
  edge: table({ from: 'node', to: 'node' }),
  person: table({ stations: 'node' }),
  system: table({ nodes: 'node', people: 'person', edges: 'edge' }),
  period: table({}),
};

/** Куда ведёт связь из области; `system`/`period` доступны отовсюду. */
export function transition(scope: VarScope, relation: string): VarScope | null {
  if (relation === 'system') return 'system';
  if (relation === 'period') return 'period';
  const t = TRANSITIONS[scope];
  return Object.prototype.hasOwnProperty.call(t, relation) ? t[relation]! : null;
}

/** Предохранители пересчёта: переходов по связям в одном пути и целей на одну ссылку. */
export const MAX_PATH_HOPS = 6;
export const MAX_FANOUT = 2000;

/**
 * Статическая проверка пути: какая переменная в конце и в какой области.
 * `step_time` из формулы узла — переменная той же области или системы;
 * `performer.rate` — через связь. Не зависит от сети.
 */
export function resolvePathStatic(
  scope: VarScope,
  path: string[],
  defs: Map<string, VarDef>,
): { def: VarDef; scope: VarScope } | VarError {
  if (path.length - 1 > MAX_PATH_HOPS) {
    return verr('unknown-relation', `«${path.join('.')}»: больше ${MAX_PATH_HOPS} переходов по связям — упрости формулу`);
  }
  const varId = path[path.length - 1]!;
  const def = defs.get(varId);
  if (def === undefined) return verr('unknown-var', `нет переменной «${varId}»`);
  let cur = scope;
  for (const rel of path.slice(0, -1)) {
    const next = transition(cur, rel);
    if (next === null) {
      const allowed = [...Object.keys(TRANSITIONS[cur]), 'system', 'period'].join(', ');
      return verr('unknown-relation', `из области «${cur}» нет связи «${rel}» (есть: ${allowed})`);
    }
    cur = next;
  }
  if (def.scope === cur) return { def, scope: cur };
  // голая ссылка на переменную системы из любой области — удобство: «system.» не обязателен
  if (path.length === 1 && def.scope === 'system') return { def, scope: 'system' };
  return verr(
    'unknown-relation',
    `«${path.join('.')}»: переменная «${varId}» живёт в области «${def.scope}», а путь ведёт в «${cur}» — укажи связь`,
  );
}

/* ── вводы: кодирование в поля хранилища значений ─────────────────────── */

/**
 * Ввод хранится в `layerValues` (пространство 'vars', цель = узел/ребро/человек
 * /@system/@period) полем с именем переменной и JSON-строкой записи. Так
 * значения переменных получают весь жизненный цикл значений слоёв: 💾/📂,
 * откат, черновик, отсечение пропавших целей.
 */
export function encodeInput(rec: InputRecord): string {
  return JSON.stringify(rec);
}

const isNum = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);

function validValue(v: unknown): v is VarValue {
  if (typeof v !== 'object' || v === null) return false;
  const o = v as Record<string, unknown>;
  if (o['kind'] === 'number') return isNum(o['value']);
  if (o['kind'] === 'range') {
    const r = o['range'] as Record<string, unknown> | undefined;
    return r !== undefined && isNum(r['best']) && isNum(r['typical']) && isNum(r['worst']);
  }
  if (o['kind'] === 'series') {
    const pts = o['points'];
    return Array.isArray(pts) && pts.every((p) => typeof p === 'object' && p !== null
      && typeof (p as Record<string, unknown>)['date'] === 'string' && isNum((p as Record<string, unknown>)['value']));
  }
  return false;
}

/**
 * Запись ввода в ЕДИНИЦЕ ПАСПОРТА. Введена в другой единице того же измерения
 * → все числа (три точки, снимки) переводятся; другое измерение → null (число
 * не перевести, ввести заново). Нужно редактору: правка ОДНОЙ точки не должна
 * переинтерпретировать соседние (повторный аудит фазы 3, В1).
 */
export function recordInUnit(rec: InputRecord, unitText: string): InputRecord | null {
  if (rec.unit === undefined || rec.unit === unitText) return { ...rec, unit: unitText };
  const from = parseUnit(rec.unit);
  const to = parseUnit(unitText);
  if (isUnitErr(from) || isUnitErr(to) || !sameDims(from.dims, to.dims)) return null;
  const k = from.scale / to.scale;
  const v = rec.value;
  const value: VarValue = v.kind === 'number'
    ? { kind: 'number', value: v.value * k }
    : v.kind === 'range'
      ? { kind: 'range', range: { best: v.range.best * k, typical: v.range.typical * k, worst: v.range.worst * k } }
      : { kind: 'series', points: v.points.map((p) => ({ date: p.date, value: p.value * k })) };
  return { ...rec, value, unit: unitText };
}

/** Новое значение ввода: всегда с единицей паспорта в момент ввода. */
export function withValue(rec: InputRecord | undefined, unitText: string, value: VarValue): InputRecord {
  return { value, sources: rec?.sources ?? [], unit: unitText, ...(rec?.decided ? { decided: true } : {}) };
}

/** Разбор записи ввода; битая запись → null (значение считается отсутствующим). */
export function decodeInput(raw: unknown): InputRecord | null {
  if (typeof raw !== 'string') return null;
  let o: unknown;
  try { o = JSON.parse(raw); } catch { return null; }
  if (typeof o !== 'object' || o === null) return null;
  const rec = o as Record<string, unknown>;
  if (!validValue(rec['value'])) return null;
  const sources = Array.isArray(rec['sources']) ? (rec['sources'] as SourceTag[]).filter((s) => typeof s?.kind === 'string') : [];
  return {
    value: rec['value'],
    sources,
    ...(rec['decided'] === true ? { decided: true } : {}),
    ...(typeof rec['unit'] === 'string' ? { unit: rec['unit'] } : {}),
  };
}

/** Все вводы системы: ключ экземпляра → запись. */
export function inputsOf(values: LayerValues, systemId: string): Map<string, InputRecord> {
  const out = new Map<string, InputRecord>();
  for (const [k, fields] of Object.entries(values)) {
    const p = parseKeyFor(systemId, k);
    if (p === null || p.layer !== 'vars') continue;
    for (const [varId, raw] of Object.entries(fields as LayerFields)) {
      const rec = decodeInput(raw);
      // битая СВОЯ запись — не «значения нет»: иначе её молча подменило бы умолчание
      out.set(instKey({ varId, target: p.targetId }), rec ?? { value: { kind: 'number', value: Number.NaN }, sources: [], broken: true });
    }
  }
  return out;
}

/* ── модель ────────────────────────────────────────────────────────────── */

export interface VarModel {
  defs: Map<string, VarDef>;
  units: Map<string, Unit>;
  /** ошибки паспорта: единица не разбирается, формула не проходит разбор/единицы */
  defErrors: Map<string, VarError>;
  asts: Map<string, Ast>;
  /** «приток − отток» накопителей (план §5): varId → разобранная формула */
  flowAsts: Map<string, Ast>;
  /** от чего зависит поток экземпляра-накопителя (для петель через накопитель) */
  flowDeps: Map<string, string[]>;
  formulaKeys: Map<string, string>;
  /** все экземпляры в этой сети */
  instances: string[];
  instanceSet: Set<string>;
  /** ошибки разрешения путей экземпляра (связь пуста/неоднозначна считается при вычислении) */
  deps: Map<string, string[]>;
  steps: PlanStep[];
  stocks: Set<string>;
  /** путь из экземпляра → ключи целевых экземпляров */
  resolve(scope: VarScope, target: string, path: string[]): string[] | VarError;
}

/**
 * Объявленная точность переменной в КАНОНЕ: своя (`precision`, в единице паспорта) или
 * умолчание единицы (денежная сумма — 0.01). Нет — undefined (решение владельца 30.09).
 */
export function canonStep(def: VarDef, unit: Unit | undefined): number | undefined {
  if (unit === undefined) return undefined;
  const p = def.precision ?? defaultPrecision(unit);
  return p !== undefined && Number.isFinite(p) && p > 0 ? p * unit.scale : undefined;
}

export function buildModel(vars: VarDef[], net: SandboxNet): VarModel {
  const defs = new Map(vars.map((v) => [v.id, v]));
  const units = new Map<string, Unit>();
  const defErrors = new Map<string, VarError>();
  const asts = new Map<string, Ast>();
  const flowAsts = new Map<string, Ast>();
  const formulaKeys = new Map<string, string>();

  for (const v of vars) {
    const u = parseUnit(v.unit);
    if (isUnitErr(u)) defErrors.set(v.id, { ...u, message: `единица «${v.unit}»: ${u.message}` });
    else if (v.precision !== undefined && !(Number.isFinite(v.precision) && v.precision > 0)) {
      defErrors.set(v.id, verr('parse', `точность «${String(v.precision)}» — положительное число в единице «${v.unit}» (0.01 — до сотых)`));
    } else units.set(v.id, u);
  }
  for (const v of vars) {
    if (v.kind !== 'formula' || defErrors.has(v.id)) continue;
    const src = v.expr ?? '';
    const unitOf = (path: string[]): Unit | VarError => {
      const r = resolvePathStatic(v.scope, path, defs);
      if (isVarError(r)) return r;
      return units.get(r.def.id) ?? verr('unknown-var', `у «${r.def.id}» не разобрана единица`);
    };
    const stepOf = (path: string[]): number | undefined => {
      const r = resolvePathStatic(v.scope, path, defs);
      if (isVarError(r)) return undefined;
      return canonStep(r.def, units.get(r.def.id));
    };
    const res = checkFormula(src, units.get(v.id)!, unitOf, BUILTINS, stepOf);
    if (!res.ok) defErrors.set(v.id, res.error);
    else {
      asts.set(v.id, res.ast);
      formulaKeys.set(v.id, formulaKey(res.ast));
    }
  }
  // поток накопителя: только у role 'stock'; единица — «накопитель / время» (громко, если нет)
  for (const v of vars) {
    if (v.flow === undefined || defErrors.has(v.id)) continue;
    if (v.role !== 'stock') { defErrors.set(v.id, verr('parse', `«${v.name}»: поток («приток − отток») бывает только у накопителя`)); continue; }
    if (v.kind !== 'input') { defErrors.set(v.id, verr('parse', `накопитель «${v.name}» с потоком — это ввод: его значение — начальное, а не формула`)); continue; }
    const u = units.get(v.id)!;
    const per: Unit = { text: `${v.unit}/ч`, dims: divDims(u.dims, { T: 1 }), scale: u.scale };
    const unitOf = (path: string[]): Unit | VarError => {
      const r = resolvePathStatic(v.scope, path, defs);
      if (isVarError(r)) return r;
      return units.get(r.def.id) ?? verr('unknown-var', `у «${r.def.id}» не разобрана единица`);
    };
    const res = checkFormula(v.flow, per, unitOf, BUILTINS);
    if (!res.ok) defErrors.set(v.id, { ...res.error, message: `поток «${v.name}» (приток − отток, «${v.unit}» за время): ${res.error.message}` });
    else flowAsts.set(v.id, res.ast);
  }

  const rel = netRelations(net);
  const resolve = (scope: VarScope, target: string, path: string[]): string[] | VarError => {
    const st = resolvePathStatic(scope, path, defs);
    if (isVarError(st)) return st;
    let cur: { scope: VarScope; targets: string[] } = { scope, targets: [target] };
    for (const r of path.slice(0, -1)) {
      const nextScope = transition(cur.scope, r)!;
      const acc: string[] = [];
      for (const t of cur.targets) {
        const got = rel.targets(cur.scope, t, r);
        if (got !== null) acc.push(...got.targets);
      }
      cur = { scope: nextScope, targets: [...new Set(acc)] };
      if (cur.targets.length > MAX_FANOUT) {
        return verr('domain', `«${path.join('.')}» у «${target}»: больше ${MAX_FANOUT} целей — сузь связь`);
      }
    }
    if (path.length === 1 && st.scope === 'system' && scope !== 'system') cur = { scope: 'system', targets: ['@system'] };
    return cur.targets.map((t) => instKey({ varId: st.def.id, target: t }));
  };

  const instances: string[] = [];
  const deps = new Map<string, string[]>();
  const flowDeps = new Map<string, string[]>();
  const stocks = new Set<string>();
  for (const v of vars) {
    // ЗНАЧЕНИЕ ПО УМОЛЧАНИЮ (решение владельца 29.09): ввод, заданный у системы, действует
    // для ВСЕХ целей переменной, пока у цели нет своего — одно значение, а не копия на каждом узле
    for (const t of targetsOfScope(net, v.scope)) {
      const key = instKey({ varId: v.id, target: t });
      instances.push(key);
      if (v.role === 'stock') stocks.add(key);
      const ast = asts.get(v.id);
      const d: string[] = [];
      if (ast !== undefined) {
        for (const path of refPaths(ast)) {
          const r = resolve(v.scope, t, path);
          if (!isVarError(r)) d.push(...r);
        }
      }
      deps.set(key, [...new Set(d)]);
      const fa = flowAsts.get(v.id);
      if (fa !== undefined) {
        const fd: string[] = [];
        for (const path of refPaths(fa)) {
          const r = resolve(v.scope, t, path);
          if (!isVarError(r)) fd.push(...r);
        }
        flowDeps.set(key, [...new Set(fd)]);
      }
    }
  }
  return { defs, units, defErrors, asts, flowAsts, flowDeps, formulaKeys, instances, instanceSet: new Set(instances), deps, steps: plan(deps, stocks), stocks, resolve };
}

function refPaths(ast: Ast): string[][] {
  const out: string[][] = [];
  const walk = (n: Ast): void => {
    switch (n.t) {
      case 'ref': out.push(n.path); return;
      case 'call': n.args.forEach(walk); return;
      case 'neg': case 'not': walk(n.a); return;
      case 'bin': walk(n.a); walk(n.b); return;
      case 'tern': walk(n.c); walk(n.a); walk(n.b); return;
      default: return;
    }
  };
  walk(ast);
  return out;
}

/* ── пересчёт ──────────────────────────────────────────────────────────── */

export interface ComputeOpts {
  prev?: Map<string, Val>;
  /** ключи вводов, которые изменились: пересчитываются только они и зависимые */
  changed?: string[];
  /** подмена вводов (Монте-Карло): ключ → значение в ЕДИНИЦЕ ПАСПОРТА */
  overrides?: Map<string, number>;
  /** подмена вводов в КАНОНЕ (шаги динамики: состояние накопителя уже канон — без пересчёта единиц записи) */
  canonOverrides?: Map<string, number>;
}

/** Значения всех экземпляров в КАНОНИЧЕСКИХ единицах. */
export function computeAll(model: VarModel, inputs: Map<string, InputRecord>, opts: ComputeOpts = {}): Map<string, Val> {
  const compute = (key: string, get: (k: string) => Val): Val => computeKey(model, inputs, opts, key, get);
  const changed = opts.changed === undefined ? undefined : expandDefaults(model, opts.changed);
  return recompute(model.steps, compute, {
    ...(opts.prev !== undefined ? { prev: opts.prev } : {}),
    ...(changed !== undefined ? { changed } : {}),
  });
}

/** Выражение экземпляра по значениям `get` (каноническим): формула или поток накопителя. */
function evalAst(model: VarModel, ast: Ast, key: string, get: (k: string) => Val): number | VarError {
  const { varId, target } = parseInstKey(key);
  const def = model.defs.get(varId)!;
  return evaluate(ast, {
    fn: BUILTINS,
    value(path) {
      const keys = model.resolve(def.scope, target, path);
      if (isVarError(keys)) return keys;
      if (keys.length === 0) return verr('missing-input', `«${path.join('.')}» у «${target}»: связь пуста`);
      if (keys.length > 1) {
        return verr('ambiguous-relation', `«${path.join('.')}» у «${target}» ведёт к ${keys.length} целям — используй агрегат: sum, avg, count или cv_of (например sum(${path.join('.')}))`);
      }
      return get(keys[0]!);
    },
    values(path) {
      const keys = model.resolve(def.scope, target, path);
      if (isVarError(keys)) return keys;
      const out: number[] = [];
      for (const k of keys) {
        const v = get(k);
        if (isVarError(v)) return v;
        out.push(v);
      }
      return out;
    },
  });
}

/**
 * Формула экземпляра БЕЗ приведения к точности (пробный сдвиг: копеечная сетка съела бы
 * малый сдвиг и дала знак 0). Ввод — undefined (не формула).
 */
export function evalFormulaRaw(model: VarModel, key: string, get: (k: string) => Val): number | VarError | undefined {
  const ast = model.asts.get(parseInstKey(key).varId);
  return ast === undefined ? undefined : evalAst(model, ast, key, get);
}

/** Поток накопителя («приток − отток», канон: единица накопителя за час). Нет потока — undefined. */
export function evalFlow(model: VarModel, key: string, get: (k: string) => Val): number | VarError | undefined {
  const ast = model.flowAsts.get(parseInstKey(key).varId);
  return ast === undefined ? undefined : evalAst(model, ast, key, get);
}

function computeKey(model: VarModel, inputs: Map<string, InputRecord>, opts: ComputeOpts, key: string, get: (k: string) => Val): Val {
  {
    const { varId, target } = parseInstKey(key);
    const def = model.defs.get(varId)!;
    const err = model.defErrors.get(varId);
    if (err !== undefined) return err;
    const unit = model.units.get(varId)!;
    if (def.kind === 'input') {
      // ревью петель (HIGH): подмена в каноне — раньше состояние делилось на масштаб паспорта и
      // умножалось на масштаб ЕДИНИЦЫ ЗАПИСИ («т» при паспорте «кг» — ×1000 молча)
      const co = opts.canonOverrides?.get(key);
      if (co !== undefined) return co;
      // своё значение цели; нет — значение по умолчанию (у системы) — решение владельца 29.09
      // цель вне области переменной (сток, источник — через «to.x» с ребра) — переменной там нет
      if (!model.instanceSet.has(key) && target !== SYSTEM_DEFAULT) {
        return verr('missing-input', `у «${target}» нет переменной «${def.name}» (цель вне области «${def.scope}»)`);
      }
      const own = inputs.has(key) || opts.overrides?.has(key) === true;
      const srcKey = own || !INHERITS.has(def.scope) ? key : defaultKeyOf(varId);
      const rec = inputs.get(srcKey);
      if (rec?.broken === true) return verr('parse', `«${def.name}» у «${target}»: запись значения повреждена — введи заново`);
      // число вводится в единице, что стояла в паспорте В МОМЕНТ ВВОДА: смена единицы
      // паспорта не переинтерпретирует старые числа (аудит фазы 3: «мин»→«ч» ×60 молча)
      const inUnit = rec?.unit !== undefined ? parseUnit(rec.unit) : unit;
      if (isUnitErr(inUnit)) return inUnit;
      if (!sameDims(inUnit.dims, unit.dims)) {
        return verr('unit-mismatch', `«${def.name}» у «${target}»: значение введено в «${rec!.unit}», а в паспорте теперь «${def.unit}» — другое измерение, введи заново`);
      }
      const ov = opts.overrides?.get(srcKey);
      if (ov !== undefined) return ov * inUnit.scale;
      if (rec === undefined) {
        return verr('missing-input', srcKey === key
          ? `«${def.name}» у «${target}»: нет значения`
          : `«${def.name}» у «${target}»: нет значения — ни своего, ни по умолчанию`);
      }
      // ввод приводится к точности, ОБЪЯВЛЕННОЙ у переменной (решение владельца 30.09): 36.004 при
      // «до сотых» — 36. Только одно число в единице паспорта: введённое в прежней единице не
      // переинтерпретируется (3 мин при паспорте «ч, 0.1» стали бы 6 мин), три точки — как у
      // Монте-Карло (иначе точка и P50 расходились); умолчание единицы ввод не трогает
      const v = pointValue(rec.value) * inUnit.scale;
      const onGrid = def.precision !== undefined && rec.value.kind === 'number' && (rec.unit === undefined || rec.unit === def.unit);
      return onGrid && Number.isFinite(v) ? toGrid(v / unit.scale, def.precision!) * unit.scale : v;
    }
    const out = evalAst(model, model.asts.get(varId)!, key, get);
    // результат формулы — к её точности (решение владельца 30.09, вопрос 29, вариант 2): объявленной
    // у переменной или денежного итога — деньги и деньги за период (У2, 29.09) — до сотых. Закрывает
    // то, что «+ − ×» точно не считают: деление и пересчёт единиц (₾/мес через канон ₾/ч). Входы в
    // середине цепочки не округляются; цены за штуку, прочие единицы без объявленной точности не
    // трогаются: 0.0045 ₾/шт остаётся 0.0045
    if (typeof out !== 'number') return out;
    const prec = formulaPrecision(def, unit);
    return prec !== undefined ? toGrid(out / unit.scale, prec) * unit.scale : out;
  }
}

/** Ключ значения по умолчанию переменной. */
export function defaultKeyOf(varId: string): string {
  return instKey({ varId, target: SYSTEM_DEFAULT });
}

/**
 * Поменялось значение по умолчанию → «поменялись» все экземпляры переменной
 * (без своего значения они читают умолчание; со своим — пересчёт ничего не меняет).
 * Умолчание — не узел графа: иначе его отсутствие блокировало бы цели со своим значением.
 */
function expandDefaults(model: VarModel, changed: string[]): string[] {
  const out = new Set(changed);
  for (const k of changed) {
    const { varId, target } = parseInstKey(k);
    const def = model.defs.get(varId);
    if (def === undefined || def.kind !== 'input' || !INHERITS.has(def.scope) || target !== SYSTEM_DEFAULT) continue;
    for (const inst of model.instances) if (parseInstKey(inst).varId === varId) out.add(inst);
  }
  return [...out];
}

/** Цель значения по умолчанию — та же, что у области «система». */
export const SYSTEM_DEFAULT = '@system';

/** Области, которые берут значение по умолчанию у системы (решение владельца 29.09: узел, ребро, человек). */
export const INHERITS: ReadonlySet<VarScope> = new Set<VarScope>(['node', 'edge', 'person']);

/** Значение экземпляра взято по умолчанию (своего у цели нет)? */
export function isInherited(model: VarModel, inputs: Map<string, InputRecord>, key: string): boolean {
  const { varId, target } = parseInstKey(key);
  const def = model.defs.get(varId);
  if (def === undefined || def.kind !== 'input' || !INHERITS.has(def.scope) || target === SYSTEM_DEFAULT) return false;
  return !inputs.has(key) && inputs.has(instKey({ varId, target: SYSTEM_DEFAULT }));
}

/**
 * Точность результата формулы: объявленная у переменной, иначе у денег и денег за период
 * (₾, ₾/мес, ₾/год, ₾/ч… — решение владельца 29.09, У2) — до копеек. Цена за штуку, ставки
 * «на единицу чего-то» и прочие единицы — без умолчания.
 */
export function formulaPrecision(def: VarDef, unit: Unit): number | undefined {
  if (def.precision !== undefined) return def.precision;
  return sameDims(unit.dims, { M: 1 }) || sameDims(unit.dims, { M: 1, T: -1 }) ? 0.01 : undefined;
}

/**
 * Канон → единица паспорта (показ, Монте-Карло, история версий — одно правило).
 */
function toPassport(model: VarModel, varId: string, u: Unit, v: number): number {
  const x = v / u.scale;
  // решение 29 (утро 29.09): значение на сетке точности хранится в каноне (₾/мес → через ₾/ч), и
  // обратный пересчёт даёт хвост: 25.32 ₾/мес при паспорте «₾/год, 0.01» было 303.8399999999999.
  // Снимается только хвост пересчёта (≤ 1e-14 относительно, пересчёт даёт единицы ulp ≈ 1e-16):
  // честное число вне сетки не трогается и на миллиардах (допуск 1e-9 округлял бы уже от 5 млн)
  const def = model.defs.get(varId);
  const prec = def === undefined ? undefined : def.kind === 'formula' ? formulaPrecision(def, u) : def.precision;
  if (prec === undefined || !Number.isFinite(x)) return x;
  const q = toGrid(x, prec);
  return Math.abs(x - q) <= 1e-14 * Math.abs(x) ? q : x;
}

/** Значение экземпляра в ЕДИНИЦЕ ПАСПОРТА. */
export function displayOf(model: VarModel, key: string, vals: Map<string, Val>): Computed {
  const v = vals.get(key);
  if (v === undefined) return { ok: false, error: verr('missing-input', 'не посчитано') };
  if (isVarError(v)) return { ok: false, error: v };
  const varId = parseInstKey(key).varId;
  const u = model.units.get(varId);
  if (u === undefined) return { ok: false, error: verr('parse', 'единица не разобрана') };
  return { ok: true, value: toPassport(model, varId, u, v) };
}

/** Какие ключи вводов изменились между двумя наборами (для пересчёта «только зависимых»). */
export function changedInputs(a: Map<string, InputRecord>, b: Map<string, InputRecord>): string[] {
  const out: string[] = [];
  // сравнивается ВСЁ, что влияет на число: значение, единица ввода, повреждённость (ревью, С-Г)
  const sig = (r: InputRecord | undefined): string => (r === undefined ? '' : JSON.stringify([r.value, r.unit ?? null, r.broken ?? false]));
  for (const [k, v] of b) if (sig(a.get(k)) !== sig(v)) out.push(k);
  for (const k of a.keys()) if (!b.has(k)) out.push(k);
  return out;
}

/* ── три точки → Монте-Карло ───────────────────────────────────────────── */

/**
 * P50/P90 экземпляра: вводы-диапазоны среди его зависимостей разыгрываются
 * треугольным распределением, пересчитывается только зависимое. Результат —
 * в единице паспорта.
 */
export function monteCarloFor(
  model: VarModel,
  inputs: Map<string, InputRecord>,
  key: string,
  opts: { n?: number; seed?: number } = {},
): MonteCarloResult | VarError {
  const prep = prepareMonteCarlo(model, inputs, key, opts);
  if (!('xs' in prep)) return prep.result;
  return summarizeMonteCarlo(prep.xs.map((x) => (x === null ? null : prep.evalSample(x))));
}

/**
 * Фаза 5а: подготовка МК — какие вводы разыгрываются и сами выборки (тот же ГСЧ,
 * что был). Вычисление выборки — `evalSample`; его можно выполнить по кускам в
 * воркерах (`evalMonteCarloChunk`) — свод по индексам тот же до бита.
 */
export function prepareMonteCarlo(
  model: VarModel,
  inputs: Map<string, InputRecord>,
  key: string,
  opts: { n?: number; seed?: number } = {},
): { result: MonteCarloResult | VarError } | { xs: Array<Record<string, number> | null>; evalSample: (x: Record<string, number>) => number | VarError } {
  const ranged: Record<string, Range3> = {};
  for (const k of [...dependencies(model.deps, key), key]) {
    // вход без своего значения читает умолчание — разыгрывается умолчание
    const d = model.defs.get(parseInstKey(k).varId);
    const src = inputs.has(k) || d === undefined || !INHERITS.has(d.scope) ? k : defaultKeyOf(d.id);
    const rec = inputs.get(src);
    if (rec?.value.kind === 'range') ranged[src] = rec.value.range;
  }
  const varId = parseInstKey(key).varId;
  const u = model.units.get(varId);
  if (u === undefined) return { result: verr('parse', 'единица не разобрана') };
  // ревью утра 29.09: выборки — по тому же правилу, что показ (P50 30.960000000000004 при показе 30.96)
  const pass = (v: number): number => toPassport(model, varId, u, v);
  if (Object.keys(ranged).length === 0) {
    const v = computeAll(model, inputs).get(key);
    if (v === undefined || isVarError(v)) return { result: v ?? verr('missing-input', 'не посчитано') };
    return { result: { p50: pass(v), p90: pass(v), mean: pass(v), n: 1, failed: 0 } };
  }
  let base: Map<string, Val> | null = null;
  const evalSample = (x: Record<string, number>): number | VarError => {
    base ??= computeAll(model, inputs);
    const vals = computeAll(model, inputs, { prev: base, changed: Object.keys(x), overrides: new Map(Object.entries(x)) });
    // (умолчания в changed разворачиваются в экземпляры — expandDefaults)
    const v = vals.get(key);
    if (v === undefined) return verr('missing-input', 'не посчитано');
    return isVarError(v) ? v : pass(v);
  };
  return { xs: sampleMonteCarloInputs(ranged, { n: opts.n ?? 2000, seed: opts.seed ?? 1 }), evalSample };
}

/** Кусок выборок МК — самодостаточно (модель строится заново): для воркера. */
export interface McChunk {
  defs: VarDef[];
  net: SandboxNet;
  inputs: Array<[string, InputRecord]>;
  key: string;
  xs: Array<Record<string, number> | null>;
}

export function evalMonteCarloChunk(c: McChunk): Array<number | VarError | null> {
  const model = buildModel(c.defs, c.net);
  const inputs = new Map(c.inputs);
  const prep = prepareMonteCarlo(model, inputs, c.key, { n: 0 });
  if (!('evalSample' in prep)) return c.xs.map(() => verr('parse', 'модель в воркере не совпала: разыгрывать нечего'));
  return c.xs.map((x) => (x === null ? null : prep.evalSample(x)));
}

/** Исполнитель кусков МК: главный поток или воркеры. */
export interface McExecutor {
  readonly parallel: number;
  /** `signal` — отмена кусков, ещё не ушедших в работу (правка вводов посреди расчёта) */
  evalChunk(c: McChunk, signal?: AbortSignal): Promise<Array<number | VarError | null>>;
}

export const syncMcExecutor: McExecutor = {
  parallel: 1,
  evalChunk: async (c, signal) => {
    await new Promise((r) => setTimeout(r, 0));
    if (signal?.aborted === true) throw new Error('отменено');
    return evalMonteCarloChunk(c);
  },
};

/**
 * МК экземпляра — выборки разыграны здесь, считаются кусками по исполнителю
 * (воркеры). Результат равен `monteCarloFor` до бита (замок в тесте).
 */
export async function monteCarloParallel(
  defs: VarDef[],
  net: SandboxNet,
  inputs: Map<string, InputRecord>,
  key: string,
  opts: { n?: number; seed?: number },
  exec: McExecutor,
  signal?: AbortSignal,
): Promise<MonteCarloResult | VarError> {
  const model = buildModel(defs, net);
  const prep = prepareMonteCarlo(model, inputs, key, opts);
  if (!('xs' in prep)) return prep.result;
  const parts = Math.max(1, Math.min(exec.parallel, prep.xs.length));
  const size = Math.ceil(prep.xs.length / parts);
  const chunks = Array.from({ length: parts }, (_, i) => prep.xs.slice(i * size, (i + 1) * size));
  const inputsArr = [...inputs];
  const ys = await Promise.all(chunks.map((xs) => exec.evalChunk({ defs, net, inputs: inputsArr, key, xs }, signal)));
  return summarizeMonteCarlo(ys.flat());
}

/* ── «от чего зависит, что от неё меняется, в каких слоях» ─────────────── */

const varOf = (k: string): string => parseInstKey(k).varId;

export function varDependencies(model: VarModel, varId: string): string[] {
  const out = new Set<string>();
  for (const k of model.instances) {
    if (varOf(k) !== varId) continue;
    for (const d of dependencies(model.deps, k)) out.add(varOf(d));
  }
  out.delete(varId);
  return [...out].sort();
}

export function varDependents(model: VarModel, varId: string): string[] {
  const out = new Set<string>();
  for (const k of model.instances) {
    if (varOf(k) !== varId) continue;
    for (const d of dependents(model.deps, k)) out.add(varOf(d));
  }
  out.delete(varId);
  return [...out].sort();
}

/** Слои, которых касается переменная — её собственные и всех, что от неё меняются. */
export function varLayers(model: VarModel, varId: string): string[] {
  const ids = [varId, ...varDependents(model, varId)];
  return [...new Set(ids.flatMap((id) => model.defs.get(id)?.layers ?? []))].sort();
}

/* ── дубли и строгий список ────────────────────────────────────────────── */

const dimsKeyOf = (model: VarModel, id: string): string => {
  const u = model.units.get(id);
  return u === undefined ? '?' : formatDims(u.dims);
};

export function modelDuplicates(model: VarModel): DuplicateGroup[] {
  return duplicateGroups([...model.defs.values()].map((v) => ({
    id: v.id, unit: v.unit, scope: v.scope, kind: v.kind, dimsKey: dimsKeyOf(model, v.id),
    ...(model.formulaKeys.has(v.id) ? { formulaKey: model.formulaKeys.get(v.id)! } : {}),
  })));
}

export function modelStrictList(model: VarModel): StrictGroup<{ id: string; name: string; scope: VarScope; dimsKey: string }>[] {
  return strictList([...model.defs.values()].map((v) => ({ id: v.id, name: v.name, scope: v.scope, dimsKey: dimsKeyOf(model, v.id) })));
}

/** Уверенность ввода: из источников (черновик / подтверждено / решено). */
export { confidenceOf };
