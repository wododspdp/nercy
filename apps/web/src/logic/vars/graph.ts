/**
 * DEPENDENCY GRAPH OF VARIABLE INSTANCES: cycles, recomputation order, iteration.
 *
 * The module does NOT know formulas: it works with an abstract graph "key → what it depends on".
 * Who builds the edges (the expr.ts formula parser + model relations) is not its concern.
 *
 * A node is the string instance key `instKey(ref)` = `${varId}@${target}`.
 *   THERE IS NO ESCAPING AND NONE IS NEEDED: by contract a variable id is only
 *   Latin letters/digits/underscore (types.ts, VarDef.id), so it cannot contain '@'.
 *   The separator is therefore the FIRST '@' of the key, and target is everything after
 *   it and may contain anything, including '@' (the target of the system scope is
 *   '@system', giving the key `rate@@system`). instKey REFUSES (throws) if varId
 *   contains '@' or is empty: otherwise the key would no longer parse unambiguously.
 *
 * Edge direction: deps.get(k) = the list of keys that k DEPENDS ON
 * (an edge k → d means "computing k requires d").
 */
import type { VarError, VarRef } from './types';

/* ── instance key ──────────────────────────────────────────────────────── */

export function instKey(ref: VarRef): string {
  if (ref.varId === '' || ref.varId.includes('@')) {
    throw new Error(`instKey: недопустимый varId «${ref.varId}» (пустой или содержит '@')`);
  }
  return `${ref.varId}@${ref.target}`;
}

/** Inverse of instKey: split at the FIRST '@'. A key without '@' → target ''. */
export function parseInstKey(key: string): VarRef {
  const i = key.indexOf('@');
  if (i < 0) return { varId: key, target: '' };
  return { varId: key.slice(0, i), target: key.slice(i + 1) };
}

/* ── traversal ─────────────────────────────────────────────────────────── */

/** All graph nodes: the keys of deps and everything they refer to (in order of appearance). */
function allNodes(deps: Map<string, string[]>): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const [k, ds] of deps) {
    if (!seen.has(k)) {
      seen.add(k);
      out.push(k);
    }
    for (const d of ds) {
      if (!seen.has(d)) {
        seen.add(d);
        out.push(d);
      }
    }
  }
  return out;
}

/**
 * Strongly connected components (Tarjan), ITERATIVE: no recursion, so a chain of 10⁴+ nodes
 * does not overflow the stack.
 *
 * Output order: a component is emitted only after all those it DEPENDS ON
 * (a property of Tarjan with edges "k → dependency"). So the list is already in
 * recomputation order: dependencies before dependents. Inside a component the keys are sorted
 * lexicographically (determinism).
 */
export function sccs(deps: Map<string, string[]>): string[][] {
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const out: string[][] = [];
  let counter = 0;

  for (const root of allNodes(deps)) {
    if (index.has(root)) continue;
    // frame: node + position of the next edge
    const frames: Array<{ v: string; i: number }> = [{ v: root, i: 0 }];
    index.set(root, counter);
    low.set(root, counter);
    counter++;
    stack.push(root);
    onStack.add(root);

    while (frames.length > 0) {
      const fr = frames[frames.length - 1];
      const edges = deps.get(fr.v) ?? [];
      if (fr.i < edges.length) {
        const w = edges[fr.i++];
        if (!index.has(w)) {
          index.set(w, counter);
          low.set(w, counter);
          counter++;
          stack.push(w);
          onStack.add(w);
          frames.push({ v: w, i: 0 });
        } else if (onStack.has(w)) {
          low.set(fr.v, Math.min(low.get(fr.v)!, index.get(w)!));
        }
        continue;
      }
      // all edges of fr.v are done
      frames.pop();
      if (low.get(fr.v) === index.get(fr.v)) {
        const comp: string[] = [];
        let w: string;
        do {
          w = stack.pop()!;
          onStack.delete(w);
          comp.push(w);
        } while (w !== fr.v);
        comp.sort();
        out.push(comp);
      }
      if (frames.length > 0) {
        const parent = frames[frames.length - 1].v;
        low.set(parent, Math.min(low.get(parent)!, low.get(fr.v)!));
      }
    }
  }
  return out;
}

function reverse(deps: Map<string, string[]>): Map<string, string[]> {
  const rev = new Map<string, string[]>();
  for (const [k, ds] of deps) {
    for (const d of ds) {
      const arr = rev.get(d);
      if (arr) arr.push(k);
      else rev.set(d, [k]);
    }
  }
  return rev;
}

function reach(adj: Map<string, string[]>, starts: string[]): Set<string> {
  const seen = new Set<string>();
  const todo: string[] = [];
  for (const s of starts) {
    for (const n of adj.get(s) ?? []) {
      if (!seen.has(n)) {
        seen.add(n);
        todo.push(n);
      }
    }
  }
  while (todo.length > 0) {
    const v = todo.pop()!;
    for (const n of adj.get(v) ?? []) {
      if (!seen.has(n)) {
        seen.add(n);
        todo.push(n);
      }
    }
  }
  return seen;
}

/**
 * Everything that changes because of key (transitively DOWN the dependents). key itself is
 * included only if it is in a cycle (depends on itself).
 */
export function dependents(deps: Map<string, string[]>, key: string): Set<string> {
  return reach(reverse(deps), [key]);
}

/** What key depends on (transitively UP). key itself only if it is in a cycle. */
export function dependencies(deps: Map<string, string[]>, key: string): Set<string> {
  return reach(deps, [key]);
}

/* ── recomputation plan ────────────────────────────────────────────────── */

export type PlanStep =
  | {
      kind: 'single';
      key: string;
      /** direct dependencies of the key (to check input errors and for "dependents only") */
      deps: string[];
      /**
       * true: a stock inside a cycle: it is NOT computed and takes its stored
       * value (opts.prev). Occurs only inside `inner` of a viaStock step.
       */
      stored?: boolean;
    }
  | {
      kind: 'loop';
      /** cycle participants, sorted */
      keys: string[];
      /**
       * true: the cycle goes through a stock. This is dynamics, computed elsewhere
       * in time steps. HERE the stock reads its stored value,
       * i.e. its edges to participants of THIS SAME cycle are cut, and the cycle is not iterated
       * but computed once following `inner`.
       */
      viaStock: boolean;
      /** direct dependencies of every participant (full, before the cut) */
      deps: Record<string, string[]>;
      /** viaStock only: recomputation order of the cycle after the cut */
      inner?: PlanStep[];
    };

/**
 * Recomputation order: strongly connected components, dependencies first.
 * A single node without a self-loop → 'single'. A component of ≥2 nodes or a node with
 * a self-loop → 'loop'. If the cycle participants include a stock (stocks) →
 * viaStock:true, and inside the cycle every stock loses its edges to participants
 * of that cycle (the stock takes its stored value). The remaining subgraph
 * is planned again (`inner`): it may still contain an ordinary cycle without a stock,
 * which becomes a nested 'loop' with viaStock:false and is iterated.
 */
export function plan(deps: Map<string, string[]>, stocks: Set<string>): PlanStep[] {
  const steps: PlanStep[] = [];
  for (const comp of sccs(deps)) {
    steps.push(stepFor(comp, deps, stocks, false));
  }
  return steps;
}

function stepFor(
  comp: string[],
  deps: Map<string, string[]>,
  stocks: Set<string>,
  storedStocks: boolean,
): PlanStep {
  if (comp.length === 1) {
    const k = comp[0];
    const ds = deps.get(k) ?? [];
    if (!ds.includes(k)) {
      const st: PlanStep = { kind: 'single', key: k, deps: [...ds] };
      if (storedStocks && stocks.has(k)) st.stored = true;
      return st;
    }
  }
  const members = new Set(comp);
  const rec: Record<string, string[]> = {};
  for (const k of comp) rec[k] = [...(deps.get(k) ?? [])];
  const viaStock = comp.some((k) => stocks.has(k));
  if (!viaStock) return { kind: 'loop', keys: comp, viaStock: false, deps: rec };

  // THE CUT: a participating stock loses its edges to participants of the same cycle.
  // The subgraph for the inner plan holds only edges between participants (external inputs
  // were already computed earlier in the outer order); a stock has none at all.
  const broken = new Map<string, string[]>();
  for (const k of comp) {
    broken.set(k, stocks.has(k) ? [] : rec[k].filter((d) => members.has(d)));
  }
  const inner: PlanStep[] = [];
  for (const sub of sccs(broken)) {
    const s = stepFor(sub, broken, stocks, true);
    // a step needs the FULL direct dependencies (to check input errors)
    if (s.kind === 'single') s.deps = [...rec[s.key]];
    else for (const k of s.keys) s.deps[k] = [...rec[k]];
    inner.push(s);
  }
  return { kind: 'loop', keys: comp, viaStock: true, deps: rec, inner };
}

/* ── recomputation ─────────────────────────────────────────────────────── */

export type Val = number | VarError;

export interface RecomputeOpts {
  /** changed keys: only they and their dependents are recomputed, the rest comes from prev */
  changed?: string[];
  /** iteration limit for a cycle without a stock (default 200) */
  maxIter?: number;
  /** relative convergence tolerance (default 1e-9) */
  tol?: number;
  /** previous values: the base for "dependents only", the iteration start, stored stock values */
  prev?: Map<string, Val>;
}

export function isVarError(v: unknown): v is VarError {
  return typeof v === 'object' && v !== null && typeof (v as VarError).code === 'string';
}

function refsOf(keys: string[]): VarRef[] {
  return keys.map(parseInstKey);
}

function inputError(key: string, dep: string, e: VarError): VarError {
  return {
    code: 'missing-input',
    message: `${key}: вход ${dep} не посчитан — ${e.code}: ${e.message}`,
    refs: [parseInstKey(dep), ...(e.refs ?? [])],
  };
}

/**
 * Recomputation by plan.
 *
 *  · changed given → ONLY changed ∪ dependents(changed) are computed; the other
 *    values are copied from prev without calling compute (missing from prev → computed).
 *  · Input error: if at least one DIRECT dependency of a key is an error, compute is not
 *    called and the key gets 'missing-input' with the cause (code and text of the original
 *    error). This is how an error flows down the graph.
 *  · get(k) for a key that is neither in the values nor in prev → 'missing-input'.
 *  · compute threw an exception → 'domain' with the exception text.
 *  · Cycle without a stock: Gauss–Seidel from prev (or 0), participants in key
 *    order, until max_k |new−old| ≤ tol·max(|new|,|old|); at most maxIter
 *    passes. No convergence (or a non-finite value) → ALL participants get
 *    'cycle-no-converge', refs = participants. A compute error inside the cycle → all
 *    participants get 'missing-input' with that cause.
 *  · Cycle through a stock: one pass over inner without iteration; the stock takes
 *    prev (none → 'missing-input', "stock without a stored value").
 */
export function recompute(
  steps: PlanStep[],
  compute: (key: string, get: (k: string) => Val) => Val,
  opts: RecomputeOpts = {},
): Map<string, Val> {
  const maxIter = opts.maxIter ?? 200;
  const tol = opts.tol ?? 1e-9;
  const prev = opts.prev ?? new Map<string, Val>();
  const out = new Map<string, Val>();

  let dirty: Set<string> | null = null;
  if (opts.changed) {
    const full = new Map<string, string[]>();
    const collect = (ss: PlanStep[]) => {
      for (const s of ss) {
        if (s.kind === 'single') full.set(s.key, s.deps);
        else for (const k of s.keys) full.set(k, s.deps[k]);
      }
    };
    collect(steps);
    const d = reach(reverse(full), opts.changed);
    for (const c of opts.changed) d.add(c);
    dirty = d;
  }

  const get = (k: string): Val => {
    if (out.has(k)) return out.get(k)!;
    if (prev.has(k)) return prev.get(k)!;
    return { code: 'missing-input', message: `нет значения для ${k}`, refs: [parseInstKey(k)] };
  };

  const safeCompute = (key: string, g: (k: string) => Val): Val => {
    try {
      return compute(key, g);
    } catch (e) {
      return { code: 'domain', message: `${key}: ${e instanceof Error ? e.message : String(e)}`, refs: [parseInstKey(key)] };
    }
  };

  /** the first erroneous direct dependency outside the exclude set */
  const badInput = (key: string, ds: string[], exclude?: Set<string>): VarError | null => {
    for (const d of ds) {
      if (exclude?.has(d)) continue;
      const v = get(d);
      if (isVarError(v)) return inputError(key, d, v);
    }
    return null;
  };

  const runSteps = (ss: PlanStep[]) => {
    for (const s of ss) {
      if (s.kind === 'single') {
        if (dirty && !dirty.has(s.key) && prev.has(s.key)) {
          out.set(s.key, prev.get(s.key)!);
          continue;
        }
        if (s.stored) {
          out.set(
            s.key,
            prev.has(s.key)
              ? prev.get(s.key)!
              : { code: 'missing-input', message: `накопитель ${s.key} в круге без сохранённого значения`, refs: [parseInstKey(s.key)] },
          );
          continue;
        }
        const bad = badInput(s.key, s.deps);
        out.set(s.key, bad ?? safeCompute(s.key, get));
        continue;
      }
      // cycle
      if (dirty && s.keys.every((k) => !dirty!.has(k) && prev.has(k))) {
        for (const k of s.keys) out.set(k, prev.get(k)!);
        continue;
      }
      if (s.viaStock) {
        runSteps(s.inner ?? []);
        continue;
      }
      runLoop(s.keys, s.deps);
    }
  };

  const runLoop = (keys: string[], ds: Record<string, string[]>) => {
    const members = new Set(keys);
    // an error in an EXTERNAL input of any participant → missing-input for all
    for (const k of keys) {
      const bad = badInput(k, ds[k], members);
      if (bad) {
        for (const m of keys) out.set(m, m === k ? bad : inputError(m, k, bad));
        return;
      }
    }
    const cur = new Map<string, number>();
    for (const k of keys) {
      const p = prev.get(k);
      cur.set(k, typeof p === 'number' && Number.isFinite(p) ? p : 0);
    }
    const loopGet = (k: string): Val => (members.has(k) ? cur.get(k)! : get(k));
    for (let it = 0; it < maxIter; it++) {
      let converged = true;
      for (const k of keys) {
        const v = safeCompute(k, loopGet);
        if (isVarError(v)) {
          for (const m of keys) out.set(m, m === k ? v : inputError(m, k, v));
          return;
        }
        const old = cur.get(k)!;
        if (!Number.isFinite(v)) {
          converged = false;
          it = maxIter; // non-finite: iterating further is pointless
          break;
        }
        if (Math.abs(v - old) > tol * Math.max(Math.abs(v), Math.abs(old))) converged = false;
        cur.set(k, v);
      }
      if (converged) {
        for (const k of keys) out.set(k, cur.get(k)!);
        return;
      }
    }
    const err: VarError = {
      code: 'cycle-no-converge',
      message: `круг ${keys.join(', ')} не сошёлся за ${maxIter} итераций`,
      refs: refsOf(keys),
    };
    for (const k of keys) out.set(k, err);
  };

  runSteps(steps);
  return out;
}
