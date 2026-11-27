/**
 * Rework loops. The engine always computed a return for rework correctly, but
 * the screen said nothing. This file answers which returns exist and by how much a loop multiplies the passes through a section.
 *
 * An earlier criterion "a return = an edge to a step no farther from the entry" (BFS) classified exits to SINK,
 * step skips and links between parallel branches as returns. Now a return is a BACK edge of a depth-first traversal
 * from the entry over edges with a non-zero share (an edge to a step currently on the traversal path — from it the
 * edge's source can be reached again). The sink and the dead-letter queue are not steps. A retry (a self-loop with a
 * retry policy) is marked `retry` — it is not rework.
 * The canvas (the "↩" arc) and the summary use the same answer.
 */
import { visitRatios, sourceRoute, hasTagRoutes, hasTimeRoutes, hasClassRoutes, SANDBOX_SINK, SANDBOX_DLQ, type SandboxNet } from './sandbox.js';

export interface LoopEdge { from: string; to: string; prob: number; self: boolean; retry: boolean }

type FlowEdge = { to: string; prob: number; retry: boolean };

/** Edges of all network nodes that carry flow (share > 0, not to the sink and not to the dead-letter queue). */
function flowEdges(net: SandboxNet): Map<string, FlowEdge[]> {
  const m = new Map<string, FlowEdge[]>();
  const add = (id: string, es: ReadonlyArray<{ to: string; prob: number; retry?: unknown }>) =>
    m.set(id, es.filter((e) => e.prob > 0 && e.to !== SANDBOX_SINK && e.to !== SANDBOX_DLQ).map((e) => ({ to: e.to, prob: e.prob, retry: e.retry !== undefined })));
  for (const s of net.stations) add(s.id, s.out);
  for (const t of net.transits ?? []) add(t.id, t.out);
  for (const j of net.joins ?? []) add(j.id, j.out);
  for (const f of net.forks ?? []) m.set(f.id, f.branches.map((to) => ({ to, prob: 1, retry: false })));
  return m;
}

/** Distance of a step from the entry (the number of transitions over edges with flow) — for ordering targets in "↩ Return for rework". */
export function distFromEntry(net: SandboxNet): Map<string, number> {
  const g = flowEdges(net);
  const dist = new Map<string, number>();
  const start = sourceRoute(net);
  dist.set(start, 0);
  const q = [start];
  while (q.length > 0) {
    const v = q.shift()!;
    for (const e of g.get(v) ?? []) if (!dist.has(e.to)) { dist.set(e.to, dist.get(v)! + 1); q.push(e.to); }
  }
  return dist;
}

/**
 * Back edges of a depth-first traversal from the entry (iterative — a network of 200+ nodes will not overflow the stack).
 * Which edge of a cycle becomes the "return" used to depend on the order of exits — editing edges flipped
 * the answer, and a direct 50% link was labelled "↩". The traversal is canonical: steps closer to the entry first, ties
 * by id; then the return is the edge to the step the flow reached earlier.
 */
export function loopEdges(net: SandboxNet): LoopEdge[] {
  const raw = flowEdges(net);
  const dist = distFromEntry(net);
  const g = new Map<string, FlowEdge[]>();
  // at equal distance the id used to decide — the main 100% link could get "↩"; the larger share goes first
  for (const [k, es] of raw) g.set(k, [...es].sort((a, b) => (dist.get(a.to) ?? Infinity) - (dist.get(b.to) ?? Infinity) || b.prob - a.prob || (a.to < b.to ? -1 : a.to > b.to ? 1 : 0)));
  const out: LoopEdge[] = [];
  const state = new Map<string, 1 | 2>(); // 1 — on the traversal path, 2 — finished
  const start = sourceRoute(net);
  const stack: Array<{ v: string; i: number }> = [{ v: start, i: 0 }];
  state.set(start, 1);
  while (stack.length > 0) {
    const top = stack[stack.length - 1]!;
    const es = g.get(top.v) ?? [];
    if (top.i >= es.length) { state.set(top.v, 2); stack.pop(); continue; }
    const e = es[top.i++]!;
    const st = state.get(e.to);
    if (st === 1) out.push({ from: top.v, to: e.to, prob: e.prob, self: e.to === top.v, retry: e.retry });
    else if (st === undefined) { state.set(e.to, 1); stack.push({ v: e.to, i: 0 }); }
  }
  return out;
}

/**
 * Steps a job can be "returned" to from step `id`: those from which `id` is reachable (a real "back"), and the step itself.
 * An earlier list by distance from the entry offered a neighbouring branch and hid an upstream step when
 * a step was skipped. Order — steps nearest to this one first (by distance from the entry, descending), ties by id.
 */
export function reworkTargets(net: SandboxNet, id: string): string[] {
  // reachability over ALL edges with an already existing loop made downstream steps "ancestors" —
  // the default choice overwrote the main link. Computed without the existing returns.
  const back = backEdgeKeys(net);
  const g = new Map<string, FlowEdge[]>();
  for (const [k, es] of flowEdges(net)) g.set(k, es.filter((e) => !back.has(`${k}->${e.to}`)));
  const reaches = (from: string): boolean => {
    const seen = new Set<string>();
    const stack = [from];
    while (stack.length > 0) {
      const v = stack.pop()!;
      if (v === id) return true;
      if (seen.has(v)) continue;
      seen.add(v);
      for (const e of g.get(v) ?? []) stack.push(e.to);
    }
    return false;
  };
  const dist = distFromEntry(net);
  return net.stations.filter((s) => s.id !== id && reaches(s.id))
    .sort((a, b) => ((dist.get(b.id) ?? -1) - (dist.get(a.id) ?? -1)) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map((s) => s.id);
}

/** Keys "from->to" of returns — the canvas draws them as a "↩" arc (the same answer as in the summary). */
export function backEdgeKeys(net: SandboxNet): Set<string> {
  return new Set(loopEdges(net).map((e) => `${e.from}->${e.to}`));
}

/** Why the number of passes cannot be computed by a formula here; null — it can be computed honestly. */
export function loopFormulaRefusal(net: SandboxNet): string | null {
  if ((net.forks?.length ?? 0) > 0 || (net.joins?.length ?? 0) > 0 || (net.transits?.length ?? 0) > 0) return 'в сети есть развилки, сборки или дороги';
  if (hasTimeRoutes(net)) return 'у связей есть окна времени';
  if (hasClassRoutes(net)) return 'у связей есть доли по типам заявок';
  if (hasTagRoutes(net)) return 'доли связей зависят от пути заявки';
  // rejections at the input and abandonment by patience cut the flow — "this many times" stops being true
  if (net.stations.some((s) => s.inputCap !== undefined)) return 'у шагов ограничены места ожидания — отказы режут поток';
  if ((net.source.patienceMean !== undefined && net.source.patienceMean > 0) || net.stations.some((s) => (s.patienceMean ?? 0) > 0)) return 'заявки уходят, не дождавшись — уходы режут поток'; // a step's own patience counts too
  if (net.stations.some((s) => s.out.some((e) => e.retry !== undefined && e.to !== s.id))) return 'у связей есть повторы с уходом в мёртвую очередь';
  return null;
}

/**
 * By how much a return multiplies the passes through its target: passes of the target WITH the return / WITHOUT it
 * (the return share → 0, the other shares unchanged — that is the "first pass"). For a single return with share p — exactly 1/(1 − p).
 * null — the formula is not honest here (`loopFormulaRefusal`) or the equations cannot be solved (a loop without an exit).
 */
export function loopMultiplier(net: SandboxNet, edge: { from: string; to: string }): number | null {
  return loopMultiplierInto(net, edge.to, [edge]);
}

/**
 * With two returns to one step, the per-edge multipliers did not add up to the actual passes.
 * The multiplier of the TARGET: passes of the target with all its returns / without them (all zeroed at once).
 */
export function loopMultiplierInto(net: SandboxNet, target: string, edges: ReadonlyArray<{ from: string; to: string }>): number | null {
  if (loopFormulaRefusal(net) !== null) return null;
  const cut = new Set(edges.map((e) => `${e.from}->${e.to}`));
  const without: SandboxNet = {
    ...net,
    stations: net.stations.map((s) => ({ ...s, out: s.out.map((e) => (cut.has(`${s.id}->${e.to}`) && e.retry === undefined ? { ...e, prob: 0 } : e)) })),
  };
  try {
    const a = visitRatios(net)[target];
    const b = visitRatios(without)[target];
    if (a === undefined || b === undefined || !Number.isFinite(a) || !Number.isFinite(b) || !(b > 0) || !(a >= b)) return null;
    return a / b;
  } catch {
    return null;
  }
}
