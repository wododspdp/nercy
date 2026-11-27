/**
 * VARIABLE ENGINE: assembles the modules into one model.
 *
 *   catalog of definitions + net → instances (variable × scope target),
 *   formulas                  → parsing, unit check, paths along relations,
 *   references                → dependency graph → recomputation order,
 *   inputs (layerValues, 'vars') → values in canonical units,
 *   an input changed          → only its dependents are recomputed.
 *
 * Numbers are in CANONICAL units inside (hour, money, piece, person) and in the
 * declared unit outside. Pure functions: no React, store or DOM.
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

/* ── relations: how the scope changes on a transition ─────────────────── */

/**
 * The relation table uses prototype-less objects and reads own keys only:
 * `toString`, `valueOf`, `hasOwnProperty` as a "relation" used to return a
 * function, and the next path segment crashed the whole screen.
 */
const table = (o: Record<string, VarScope>): Record<string, VarScope> => Object.assign(Object.create(null) as Record<string, VarScope>, o);
const TRANSITIONS: Record<VarScope, Record<string, VarScope>> = {
  node: table({ performer: 'person', next: 'node', prev: 'node', out: 'edge', in: 'edge' }),
  edge: table({ from: 'node', to: 'node' }),
  person: table({ stations: 'node' }),
  system: table({ nodes: 'node', people: 'person', edges: 'edge' }),
  period: table({}),
};

/** Where a relation leads from a scope; `system`/`period` are reachable from anywhere. */
export function transition(scope: VarScope, relation: string): VarScope | null {
  if (relation === 'system') return 'system';
  if (relation === 'period') return 'period';
  const t = TRANSITIONS[scope];
  return Object.prototype.hasOwnProperty.call(t, relation) ? t[relation]! : null;
}

/** Recomputation safeguards: relation hops in one path and targets per reference. */
export const MAX_PATH_HOPS = 6;
export const MAX_FANOUT = 2000;

/**
 * Static path check: which variable is at the end and in which scope.
 * `step_time` in a node formula is a variable of the same scope or of the system;
 * `performer.rate` goes through a relation. Independent of the net.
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
  // a bare reference to a system variable from any scope is a convenience: "system." is optional
  if (path.length === 1 && def.scope === 'system') return { def, scope: 'system' };
  return verr(
    'unknown-relation',
    `«${path.join('.')}»: переменная «${varId}» живёт в области «${def.scope}», а путь ведёт в «${cur}» — укажи связь`,
  );
}

/* ── inputs: encoding into value-store fields ─────────────────────────── */

/**
 * An input is stored in `layerValues` (namespace 'vars', target = node/edge/person
 * /@system/@period) as a field named after the variable holding the record as a JSON string. This
 * gives variable values the full life cycle of layer values: save/load,
 * rollback, draft, pruning of vanished targets.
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
 * The input record in the DECLARED UNIT. Entered in another unit of the same dimension
 * → all numbers (three points, snapshots) are converted; another dimension → null (the number
 * cannot be converted and must be re-entered). The editor needs this: editing ONE point must
 * not reinterpret the neighboring ones.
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

/** New input value: always with the declared unit at the time of input. */
export function withValue(rec: InputRecord | undefined, unitText: string, value: VarValue): InputRecord {
  return { value, sources: rec?.sources ?? [], unit: unitText, ...(rec?.decided ? { decided: true } : {}) };
}

/** Parses an input record; a corrupted record → null (the value counts as missing). */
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

/** All inputs of a system: instance key → record. */
export function inputsOf(values: LayerValues, systemId: string): Map<string, InputRecord> {
  const out = new Map<string, InputRecord>();
  for (const [k, fields] of Object.entries(values)) {
    const p = parseKeyFor(systemId, k);
    if (p === null || p.layer !== 'vars') continue;
    for (const [varId, raw] of Object.entries(fields as LayerFields)) {
      const rec = decodeInput(raw);
      // a corrupted OWN record is not "no value": otherwise the default would silently replace it
      out.set(instKey({ varId, target: p.targetId }), rec ?? { value: { kind: 'number', value: Number.NaN }, sources: [], broken: true });
    }
  }
  return out;
}

/* ── model ─────────────────────────────────────────────────────────────── */

export interface VarModel {
  defs: Map<string, VarDef>;
  units: Map<string, Unit>;
  /** definition errors: the unit does not parse, the formula fails parsing/unit check */
  defErrors: Map<string, VarError>;
  asts: Map<string, Ast>;
  /** "inflow − outflow" of stocks: varId → parsed formula */
  flowAsts: Map<string, Ast>;
  /** what the flow of a stock instance depends on (for loops through a stock) */
  flowDeps: Map<string, string[]>;
  formulaKeys: Map<string, string>;
  /** all instances in this net */
  instances: string[];
  instanceSet: Set<string>;
  /** path resolution errors of an instance (an empty/ambiguous relation is detected at evaluation) */
  deps: Map<string, string[]>;
  steps: PlanStep[];
  stocks: Set<string>;
  /** path from an instance → keys of the target instances */
  resolve(scope: VarScope, target: string, path: string[]): string[] | VarError;
}

/**
 * Declared precision of a variable in CANONICAL units: its own (`precision`, in the declared unit) or
 * the unit default (a money amount: 0.01). None → undefined.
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
  // stock flow: only for role 'stock'; the unit is "stock / time" (loud if it is not)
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
    // DEFAULT VALUE: an input set at the system applies to ALL targets
    // of the variable until a target has its own: one value, not a copy on every node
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

/* ── recomputation ─────────────────────────────────────────────────────── */

export interface ComputeOpts {
  prev?: Map<string, Val>;
  /** keys of the inputs that changed: only they and their dependents are recomputed */
  changed?: string[];
  /** input overrides (Monte Carlo): key → value in the DECLARED UNIT */
  overrides?: Map<string, number>;
  /** input overrides in CANONICAL units (dynamics steps: the stock state is already canonical, no conversion from the record's unit) */
  canonOverrides?: Map<string, number>;
}

/** Values of all instances in CANONICAL units. */
export function computeAll(model: VarModel, inputs: Map<string, InputRecord>, opts: ComputeOpts = {}): Map<string, Val> {
  const compute = (key: string, get: (k: string) => Val): Val => computeKey(model, inputs, opts, key, get);
  const changed = opts.changed === undefined ? undefined : expandDefaults(model, opts.changed);
  return recompute(model.steps, compute, {
    ...(opts.prev !== undefined ? { prev: opts.prev } : {}),
    ...(changed !== undefined ? { changed } : {}),
  });
}

/** An instance expression over `get` values (canonical): a formula or a stock flow. */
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
 * An instance formula WITHOUT rounding to precision (probing shift: a cent grid would swallow
 * a small shift and give sign 0). An input → undefined (not a formula).
 */
export function evalFormulaRaw(model: VarModel, key: string, get: (k: string) => Val): number | VarError | undefined {
  const ast = model.asts.get(parseInstKey(key).varId);
  return ast === undefined ? undefined : evalAst(model, ast, key, get);
}

/** Stock flow ("inflow − outflow", canonical: stock unit per hour). No flow → undefined. */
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
      // the override is canonical: earlier the state was divided by the declared unit's scale and
      // multiplied by the scale of the RECORD'S UNIT («т» with a declared «кг» was silently ×1000)
      const co = opts.canonOverrides?.get(key);
      if (co !== undefined) return co;
      // the target's own value; if none, the default value (at the system).
      // A target outside the variable's scope (sink, source, reached via "to.x" from an edge) has no such variable
      if (!model.instanceSet.has(key) && target !== SYSTEM_DEFAULT) {
        return verr('missing-input', `у «${target}» нет переменной «${def.name}» (цель вне области «${def.scope}»)`);
      }
      const own = inputs.has(key) || opts.overrides?.has(key) === true;
      const srcKey = own || !INHERITS.has(def.scope) ? key : defaultKeyOf(varId);
      const rec = inputs.get(srcKey);
      if (rec?.broken === true) return verr('parse', `«${def.name}» у «${target}»: запись значения повреждена — введи заново`);
      // a number is entered in the unit that was declared AT THE TIME OF INPUT: changing the declared
      // unit does not reinterpret old numbers («мин»→«ч» would silently be ×60)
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
      // input is rounded to the precision DECLARED for the variable: 36.004 at
      // "hundredths" is 36. Only a single number in the declared unit: one entered in a former unit is not
      // reinterpreted (3 min with a declared "h, 0.1" would become 6 min); three points are treated as in
      // Monte Carlo (otherwise the point and P50 diverged); the unit default does not touch input
      const v = pointValue(rec.value) * inUnit.scale;
      const onGrid = def.precision !== undefined && rec.value.kind === 'number' && (rec.unit === undefined || rec.unit === def.unit);
      return onGrid && Number.isFinite(v) ? toGrid(v / unit.scale, def.precision!) * unit.scale : v;
    }
    const out = evalAst(model, model.asts.get(varId)!, key, get);
    // a formula result is rounded to its precision: the one declared
    // for the variable, or for a money total (money and money per period) hundredths. This covers
    // what "+ − ×" cannot compute exactly: division and unit conversion (₾/month via the canonical ₾/h). Inputs in
    // the middle of a chain are not rounded; prices per piece and other units without a declared precision are
    // left alone: 0.0045 ₾/piece stays 0.0045
    if (typeof out !== 'number') return out;
    const prec = formulaPrecision(def, unit);
    return prec !== undefined ? toGrid(out / unit.scale, prec) * unit.scale : out;
  }
}

/** Key of a variable's default value. */
export function defaultKeyOf(varId: string): string {
  return instKey({ varId, target: SYSTEM_DEFAULT });
}

/**
 * The default value changed → all instances of the variable "changed"
 * (those without their own value read the default; for those with one, recomputation changes nothing).
 * The default is not a graph node: otherwise its absence would block targets that have their own value.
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

/** The target of a default value is the same as for the "system" scope. */
export const SYSTEM_DEFAULT = '@system';

/** Scopes that take the default value from the system (node, edge, person). */
export const INHERITS: ReadonlySet<VarScope> = new Set<VarScope>(['node', 'edge', 'person']);

/** Is the instance value taken from the default (the target has none of its own)? */
export function isInherited(model: VarModel, inputs: Map<string, InputRecord>, key: string): boolean {
  const { varId, target } = parseInstKey(key);
  const def = model.defs.get(varId);
  if (def === undefined || def.kind !== 'input' || !INHERITS.has(def.scope) || target === SYSTEM_DEFAULT) return false;
  return !inputs.has(key) && inputs.has(instKey({ varId, target: SYSTEM_DEFAULT }));
}

/**
 * Precision of a formula result: the one declared for the variable, otherwise for money and money per
 * period (₾, ₾/month, ₾/year, ₾/h…) hundredths. A price per piece, rates
 * "per unit of something" and other units have no default.
 */
export function formulaPrecision(def: VarDef, unit: Unit): number | undefined {
  if (def.precision !== undefined) return def.precision;
  return sameDims(unit.dims, { M: 1 }) || sameDims(unit.dims, { M: 1, T: -1 }) ? 0.01 : undefined;
}

/**
 * Canonical → declared unit (display, Monte Carlo, version history share one rule).
 */
function toPassport(model: VarModel, varId: string, u: Unit, v: number): number {
  const x = v / u.scale;
  // a value on the precision grid is stored in canonical units (₾/month → via ₾/h), and
  // converting back leaves a tail: 25.32 ₾/month with a declared "₾/year, 0.01" was 303.8399999999999.
  // Only the conversion tail is removed (≤ 1e-14 relative; conversion yields a few ulp ≈ 1e-16):
  // an honest off-grid number is left alone even in the billions (a 1e-9 tolerance would round from 5 million up)
  const def = model.defs.get(varId);
  const prec = def === undefined ? undefined : def.kind === 'formula' ? formulaPrecision(def, u) : def.precision;
  if (prec === undefined || !Number.isFinite(x)) return x;
  const q = toGrid(x, prec);
  return Math.abs(x - q) <= 1e-14 * Math.abs(x) ? q : x;
}

/** Instance value in the DECLARED UNIT. */
export function displayOf(model: VarModel, key: string, vals: Map<string, Val>): Computed {
  const v = vals.get(key);
  if (v === undefined) return { ok: false, error: verr('missing-input', 'не посчитано') };
  if (isVarError(v)) return { ok: false, error: v };
  const varId = parseInstKey(key).varId;
  const u = model.units.get(varId);
  if (u === undefined) return { ok: false, error: verr('parse', 'единица не разобрана') };
  return { ok: true, value: toPassport(model, varId, u, v) };
}

/** Which input keys changed between two sets (for "dependents only" recomputation). */
export function changedInputs(a: Map<string, InputRecord>, b: Map<string, InputRecord>): string[] {
  const out: string[] = [];
  // EVERYTHING that affects the number is compared: value, input unit, corruption flag
  const sig = (r: InputRecord | undefined): string => (r === undefined ? '' : JSON.stringify([r.value, r.unit ?? null, r.broken ?? false]));
  for (const [k, v] of b) if (sig(a.get(k)) !== sig(v)) out.push(k);
  for (const k of a.keys()) if (!b.has(k)) out.push(k);
  return out;
}

/* ── three points → Monte Carlo ────────────────────────────────────────── */

/**
 * P50/P90 of an instance: range inputs among its dependencies are drawn from
 * the triangular distribution; only dependents are recomputed. The result is
 * in the declared unit.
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
 * Monte Carlo preparation: which inputs are drawn, and the draws themselves (the same RNG
 * as before). A draw is evaluated by `evalSample`; it can run in chunks in
 * workers (`evalMonteCarloChunk`), and the summary over indices is bit-identical.
 */
export function prepareMonteCarlo(
  model: VarModel,
  inputs: Map<string, InputRecord>,
  key: string,
  opts: { n?: number; seed?: number } = {},
): { result: MonteCarloResult | VarError } | { xs: Array<Record<string, number> | null>; evalSample: (x: Record<string, number>) => number | VarError } {
  const ranged: Record<string, Range3> = {};
  for (const k of [...dependencies(model.deps, key), key]) {
    // an input without its own value reads the default, so the default is drawn
    const d = model.defs.get(parseInstKey(k).varId);
    const src = inputs.has(k) || d === undefined || !INHERITS.has(d.scope) ? k : defaultKeyOf(d.id);
    const rec = inputs.get(src);
    if (rec?.value.kind === 'range') ranged[src] = rec.value.range;
  }
  const varId = parseInstKey(key).varId;
  const u = model.units.get(varId);
  if (u === undefined) return { result: verr('parse', 'единица не разобрана') };
  // draws follow the same rule as display (P50 was 30.960000000000004 while 30.96 was displayed)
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
    // (defaults in changed are expanded into instances by expandDefaults)
    const v = vals.get(key);
    if (v === undefined) return verr('missing-input', 'не посчитано');
    return isVarError(v) ? v : pass(v);
  };
  return { xs: sampleMonteCarloInputs(ranged, { n: opts.n ?? 2000, seed: opts.seed ?? 1 }), evalSample };
}

/** A chunk of Monte Carlo draws, self-contained (the model is rebuilt): for a worker. */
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

/** Executor of Monte Carlo chunks: the main thread or workers. */
export interface McExecutor {
  readonly parallel: number;
  /** `signal` cancels chunks not yet started (inputs edited mid-computation) */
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
 * Monte Carlo for an instance: the draws are made here and evaluated in chunks by the executor
 * (workers). The result is bit-identical to `monteCarloFor` (locked by a test).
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

/* ── "what it depends on, what changes because of it, in which layers" ── */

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

/** Layers the variable touches: its own and those of everything that changes because of it. */
export function varLayers(model: VarModel, varId: string): string[] {
  const ids = [varId, ...varDependents(model, varId)];
  return [...new Set(ids.flatMap((id) => model.defs.get(id)?.layers ?? []))].sort();
}

/* ── duplicates and the strict list ────────────────────────────────────── */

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

/** Input confidence: from the sources (draft / confirmed / decided). */
export { confidenceOf };
