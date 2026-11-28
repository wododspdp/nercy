/**
 * DYNAMICS: stocks stepped through time (loops are handled by simulation).
 *
 *   value(t + dt) = value(t) + flow(t) · dt,   flow = "inflow − outflow" (`VarDef.flow`)
 *
 * A stock is an input (the initial value) with role 'stock' and a flow. At every step the model is
 * recomputed with stocks replaced by the current state (this breaks a loop through a stock:
 * within a step the stock is a given), then the flows advance the state (explicit Euler).
 * A loop without a stock is still solved by iteration within the step; if it does not converge,
 * `cycle-no-converge` is raised loudly (graph.ts). An error at any step is loud: the series stops
 * there instead of continuing with NaN.
 */
import type { InputRecord, VarError } from './types.js';
import { parseInstKey, isVarError, type Val } from './graph.js';
import { parseUnit, isVarError as isUnitErr, sameDims } from './units.js';
import { computeAll, evalFlow, type VarModel } from './engine.js';

export interface DynamicsOpts {
  /** time step and its unit ("1", "month") */
  dt: number;
  dtUnit: string;
  steps: number;
  /** which other instances to record into the series (stocks are always recorded) */
  watch?: string[];
}

export interface DynamicsResult {
  /** time points in the step unit: 0, dt, 2dt, … */
  t: number[];
  /** instance key → series in the variable's DECLARED UNIT */
  series: Record<string, number[]>;
  /** why the series stopped (no convergence, not a number, missing input); loud */
  error?: VarError;
  /** warnings: a stock went negative; oscillation (the step is too large for explicit Euler) */
  warnings: string[];
}

const MAX_STEPS = 100_000;

const verr = (code: VarError['code'], message: string): VarError => ({ code, message });

export function simulateDynamics(model: VarModel, inputs: Map<string, InputRecord>, opts: DynamicsOpts): DynamicsResult | VarError {
  const du = parseUnit(opts.dtUnit);
  if (isUnitErr(du)) return du;
  if (!sameDims(du.dims, { T: 1 })) return verr('unit-mismatch', `шаг по времени — в единице времени, а «${opts.dtUnit}» — не время`);
  if (!(Number.isFinite(opts.dt) && opts.dt > 0)) return verr('domain', `шаг по времени — положительное число, а не ${opts.dt}`);
  if (!(Number.isInteger(opts.steps) && opts.steps >= 1 && opts.steps <= MAX_STEPS)) return verr('domain', `шагов — целое 1..${MAX_STEPS}, а не ${opts.steps}`);
  const dtCanon = opts.dt * du.scale;

  const stocks = [...model.stocks].filter((k) => model.flowAsts.has(parseInstKey(k).varId)).sort();
  if (stocks.length === 0) return verr('domain', 'динамики нет: ни у одного накопителя не задан поток («приток − отток»)');
  for (const k of stocks) {
    const id = parseInstKey(k).varId;
    const e = model.defErrors.get(id);
    if (e !== undefined) return e;
    if (model.defs.get(id)!.kind !== 'input') return verr('parse', `накопитель «${model.defs.get(id)!.name}» с потоком — это ввод: его значение — начальное`);
  }
  const scaleOf = (k: string): number => model.units.get(parseInstKey(k).varId)!.scale;

  const v0 = computeAll(model, inputs);
  const state = new Map<string, number>();
  for (const k of stocks) {
    const x = v0.get(k);
    if (x === undefined || isVarError(x)) return verr('missing-input', `накопитель ${k}: нет начального значения${x !== undefined && isVarError(x) ? ` — ${x.message}` : ''}`);
    state.set(k, x);
  }
  const watch = [...new Set([...stocks, ...(opts.watch ?? [])])];
  // warnings: a negative value or oscillation is not a model error, but the user must see it
  const warn = (): string[] => {
    const out: string[] = [];
    for (const k of stocks) {
      const xs = series[k]!;
      // a negative value is legitimate only for a money balance/debt (exactly "money") and dimensionless
      // quantities (a deviation); for pieces, people, mass, prices and compound units it is an alarm. Step 0 is the user's input
      const dims = model.units.get(parseInstKey(k).varId)!.dims;
      const mayBeNegative = sameDims(dims, { M: 1 }) || sameDims(dims, {});
      const neg = mayBeNegative ? -1 : xs.findIndex((x, i) => i > 0 && x < 0);
      if (neg > 0) out.push(`накопитель ${k} ушёл в минус на шаге ${neg} — проверь поток (отток больше, чем есть) или шаг`);
      // a sawtooth alternation of increments on EVERY step (period of 2 steps) signals instability of
      // explicit Euler (dt too large for the loop), even when damped; real oscillations have a longer period.
      // Increments below 0.1% of the series range are ignored: last-bit jitter at equilibrium and the
      // limit cycle from rounding the flow to cents/precision are not a sawtooth
      let flips = 0;
      const lo = Math.min(...xs); const hi = Math.max(...xs);
      const floorD = Math.max(1e-3 * (hi - lo), 64 * Number.EPSILON * Math.max(Math.abs(lo), Math.abs(hi), 1e-300));
      for (let i = 2; i < xs.length; i++) {
        const a = xs[i - 1]! - xs[i - 2]!; const b = xs[i]! - xs[i - 1]!;
        const tiny = floorD;
        flips = a * b < 0 && Math.abs(a) > tiny && Math.abs(b) > tiny ? flips + 1 : 0;
        if (flips >= 3) { out.push(`накопитель ${k} скачет пилой с шага ${i - 3} — шаг по времени велик для этой петли (артефакт счёта), уменьши его`); break; }
      }
      // growing oscillation amplitude (explicit Euler amplifies an oscillating loop at ANY step size; real
      // instability also happens): the increment range in the last third is twice that of the first
      if (!out.some((w) => w.startsWith(`накопитель ${k} скачет`)) && xs.length >= 12) {
        const inc = xs.slice(1).map((x, i) => x - xs[i]!);
        const third = Math.floor(inc.length / 3);
        const amp = (part: number[]) => Math.max(...part.map(Math.abs));
        const turns = inc.slice(-third).filter((v, i, arr) => i > 0 && v * arr[i - 1]! < 0).length;
        if (turns >= 2 && amp(inc.slice(-third)) > 2 * amp(inc.slice(0, third)) && amp(inc.slice(-third)) > floorD) {
          out.push(`накопитель ${k}: амплитуда колебаний растёт — явный счёт раскачивает колебания (уменьши шаг) или это настоящая неустойчивость петли`);
        }
      }
    }
    return out;
  };
  const series: Record<string, number[]> = Object.fromEntries(watch.map((k) => [k, [] as number[]]));
  const t: number[] = [];
  for (let i = 0; i <= opts.steps; i++) {
    // stocks are a given within the step: the input is overridden (in the declared unit)
    const vals = computeAll(model, inputs, { canonOverrides: new Map(state) });
    t.push(i * opts.dt);
    for (const k of watch) {
      const v = vals.get(k);
      if (v === undefined || isVarError(v) || !Number.isFinite(v)) {
        const why = v !== undefined && isVarError(v) ? v : verr('domain', `${k}: не число на шаге ${i}`);
        for (const w of watch) series[w]!.length = t.length - 1;
        t.pop();
        return { t, series, warnings: warn(), error: { ...why, message: `шаг ${i} (t = ${i * opts.dt} ${opts.dtUnit}): ${why.message}` } };
      }
      series[k]!.push(v / scaleOf(k));
    }
    if (i === opts.steps) break;
    const get = (k: string): Val => vals.get(k) ?? verr('missing-input', `нет значения для ${k}`);
    const next = new Map<string, number>();
    for (const k of stocks) {
      const r = evalFlow(model, k, get);
      if (r === undefined || isVarError(r) || !Number.isFinite(r)) {
        const why = r !== undefined && isVarError(r) ? r : verr('domain', `поток ${k} — не число`);
        return { t, series, warnings: warn(), error: { ...why, message: `шаг ${i}: поток накопителя ${k}: ${why.message}` } };
      }
      next.set(k, state.get(k)! + r * dtCanon);
    }
    for (const [k, x] of next) state.set(k, x);
  }
  return { t, series, warnings: warn() };
}
