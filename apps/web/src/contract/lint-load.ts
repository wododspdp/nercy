/**
 * The flow onto a step for ρ (L005/L006) where earlier there was only L014 "load not checked":
 *  · arrival by a PROFILE — the mean λ of the profile (not the `source.lambda` reference) and the peak λ;
 *  · ROADS, forks and joins — flow equations over all nodes, not only over stations.
 *
 * Mean ρ = λ̄·v·τ / c is a conservation law: in steady state the flow onto a step equals λ̄·v on average for any
 * profile and any delays (a road, a batch, waiting for a join neither create nor lose flow). So ρ̄ ≥ 1 means
 * the queue grows without bound under a profile too. The peak λ is an upper bound for the flow at the ENTRY: further on, the peak
 * arrives smoothed by the queues upstream, so "overload at the peak" is said only for steps the flow reaches without
 * a queue upstream (the entry, after roads and forks; after steps with infinite servers — no, only these).
 *
 * Where these formulas do not hold is a reason for L014 (honestly, not an invented ρ):
 *  · a profile "zero after the last step" (`after: 'zero'`, the default): the mean depends on the horizon;
 *  · classes have their own profile and their own service time: a mix of times by the `share` values is wrong;
 *  · a join that not exactly one fork leads to, a branch that bypasses the join (the item waits for the branch forever),
 *    a fork inside a branch of another fork;
 *  · road capacity (`capacity`): a full road refuses or blocks — flow is lost.
 */
import { rateAt, type RateProfile } from '@ops/core';
import { effectiveRetryProb, sourceRoute, SANDBOX_SINK, type SandboxNet, type SandboxEdge } from '../logic/sandbox.js';

export type Flow = { v: Record<string, number>; lamMean: number; lamPeak: number; direct: Set<string> } | { why: string };

/** the mean and peak λ of the entry flow; null — the mean is undefined (a profile without repeat and without hold) */
function rates(net: SandboxNet): { mean: number; peak: number } | { why: string } {
  const cls = net.source.classes ?? [];
  const own = cls.filter((c) => c.profile !== undefined);
  if (own.length > 0 && cls.some((c) => c.serviceMean !== undefined || c.serviceCv !== undefined)) {
    return { why: 'у классов свой профиль прихода и своё время (смесь по долям неверна)' };
  }
  const profs: RateProfile[] = [];
  let constant = 0;
  const mainOn = cls.length === 0 || own.length < cls.length;
  if (mainOn) {
    if (net.source.profile !== undefined) profs.push(net.source.profile); else constant += net.source.lambda;
  }
  for (const c of own) profs.push(c.profile!);
  let mean = constant;
  const cuts = new Set<number>([0]);
  let horizon = 1;
  for (const p of profs) {
    if (p.kind === 'sinusoid') {
      mean += p.base;
      for (let k = 0; k < 256; k++) cuts.add((p.period * k) / 256);
      horizon = Math.max(horizon, p.period);
      continue;
    }
    const last = p.steps[p.steps.length - 1]!;
    const after = p.after ?? 'zero';
    if (after === 'zero') return { why: 'приход по профилю без повтора (после последней ступени — ноль): средний поток зависит от горизонта' };
    let prev = 0; let area = 0;
    for (const s of p.steps) { area += s.rate * (s.until - prev); prev = s.until; cuts.add(s.until); }
    mean += after === 'repeat' ? area / last.until : last.rate; // hold: in the long run — the λ of the last step
    horizon = Math.max(horizon, last.until);
  }
  // the peak of the sum — at the midpoints of the intervals between all breakpoints (for sinusoids — a fine grid), over several cycles
  const pts = [...cuts].sort((a, b) => a - b);
  let peak = constant;
  for (let rep = 0; rep < 2; rep++) {
    for (let k = 0; k < pts.length; k++) {
      const a = pts[k]!; const b = pts[k + 1] ?? horizon;
      const t = rep * horizon + (a + b) / 2;
      peak = Math.max(peak, constant + profs.reduce((acc, p) => acc + rateAt(p, t), 0));
    }
  }
  return { mean, peak };
}

/** the edge share for the flow equations: a self-loop with retries — with the exit to the DLQ (as in `visitRatios`) */
const edgeP = (from: string, e: SandboxEdge): number => (e.retry && e.to === from ? effectiveRetryProb(e.prob, e.retry.maxAttempts) : e.prob);

export function flowVisits(net: SandboxNet): Flow {
  if ((net.transits ?? []).some((t) => t.capacity !== undefined)) return { why: 'вместимость дороги (полная — отказывает или блокирует)' };
  const r = rates(net);
  if ('why' in r) return r;
  const outs = new Map<string, SandboxEdge[]>([
    ...net.stations.map((s) => [s.id, s.out] as const),
    ...(net.transits ?? []).map((t) => [t.id, t.out] as const),
    ...(net.joins ?? []).map((j) => [j.id, j.out] as const),
  ]);
  const forks = new Map((net.forks ?? []).map((f) => [f.id, f.branches] as const));
  const joins = new Set((net.joins ?? []).map((j) => j.id));
  const ids = [...outs.keys(), ...forks.keys()];
  const idx = new Map(ids.map((id, i) => [id, i] as const));

  // join ↔ fork: from every branch exactly this join with probability 1, no other forks on the way
  const joinOf = new Map<string, string>();
  const inside = new Map<string, Set<string>>(); // join → the branch nodes of its fork
  for (const [f, branches] of forks) {
    let target: string | undefined;
    for (const b of branches) {
      const seen = new Set<string>();
      const stack = [b];
      let hit: string | undefined;
      while (stack.length > 0) {
        const id = stack.pop()!;
        if (seen.has(id)) continue;
        seen.add(id);
        if (forks.has(id)) return { why: 'развилка внутри ветки другой развилки' };
        if (joins.has(id)) { if (hit !== undefined && hit !== id) return { why: 'ветка развилки ведёт к разным сборкам' }; hit = id; continue; }
        for (const e of outs.get(id) ?? []) if (e.prob > 0 && e.to !== SANDBOX_SINK) stack.push(e.to);
      }
      if (hit === undefined) continue; // a branch without a join — just a copy of the item
      const box = inside.get(hit) ?? new Set<string>();
      for (const id of seen) box.add(id);
      inside.set(hit, box);
      // the probability of absorption by the join (iteration over the branch; return loops converge)
      const x = new Map<string, number>([...seen].map((id) => [id, joins.has(id) ? 1 : 0]));
      for (let it = 0; it < 20_000; it++) {
        let d = 0;
        for (const id of seen) {
          if (joins.has(id)) continue;
          const v = (outs.get(id) ?? []).reduce((a, e) => a + edgeP(id, e) * (x.get(e.to) ?? 0), 0);
          d = Math.max(d, Math.abs(v - x.get(id)!)); x.set(id, v);
        }
        if (d < 1e-13) break;
      }
      if (Math.abs(x.get(b)! - 1) > 1e-6) return { why: 'ветка развилки уходит мимо сборки (сборка ждала бы её вечно)' };
      if (target !== undefined && target !== hit) return { why: 'ветки одной развилки сходятся в разные сборки' };
      target = hit;
    }
    if (target !== undefined) {
      if (joinOf.has(target)) return { why: 'к сборке ведут несколько развилок' };
      joinOf.set(target, f);
    }
  }
  // into a join — only from the branches of its fork
  for (const j of joins) {
    if (!joinOf.has(j)) return { why: 'сборка без развилки' };
    const box = inside.get(j)!;
    for (const [id, es] of outs) if (!box.has(id) && es.some((e) => e.to === j && e.prob > 0)) return { why: 'в сборку ведёт ребро не из ветвей её развилки' };
  }

  // equations: v_n − Σ v_m·p(m→n) − Σ_{fork∋n} v_F = [n = entry];  for a join: v_J − v_F = 0
  const n = ids.length;
  const A: number[][] = Array.from({ length: n }, (_, j) => Array.from({ length: n }, (_, i) => (i === j ? 1 : 0)));
  const b: number[] = new Array<number>(n).fill(0);
  const entry = idx.get(sourceRoute(net));
  if (entry === undefined) return { why: 'вход сети не найден' };
  b[entry] = 1;
  for (const [id, es] of outs) {
    const i = idx.get(id)!;
    for (const e of es) {
      const j = idx.get(e.to);
      if (j === undefined || joins.has(e.to)) continue;
      A[j]![i]! -= edgeP(id, e);
    }
  }
  for (const [f, branches] of forks) for (const br of branches) { const j = idx.get(br); if (j !== undefined) A[j]![idx.get(f)!]! -= 1; }
  for (const [j, f] of joinOf) A[idx.get(j)!]![idx.get(f)!]! -= 1;
  for (let col = 0; col < n; col++) {
    let piv = col;
    for (let row = col + 1; row < n; row++) if (Math.abs(A[row]![col]!) > Math.abs(A[piv]![col]!)) piv = row;
    if (Math.abs(A[piv]![col]!) < 1e-12) return { why: 'уравнения потока вырождены (петля без выхода?)' };
    if (piv !== col) { [A[col], A[piv]] = [A[piv]!, A[col]!]; [b[col], b[piv]] = [b[piv]!, b[col]!]; }
    for (let row = col + 1; row < n; row++) {
      const k = A[row]![col]! / A[col]![col]!;
      if (k === 0) continue;
      for (let c = col; c < n; c++) A[row]![c]! -= k * A[col]![c]!;
      b[row]! -= k * b[col]!;
    }
  }
  const x: number[] = new Array<number>(n).fill(0);
  for (let row = n - 1; row >= 0; row--) {
    let s = b[row]!;
    for (let c = row + 1; c < n; c++) s -= A[row]![c]! * x[c]!;
    x[row] = s / A[row]![row]!;
  }
  const v: Record<string, number> = Object.create(null) as Record<string, number>;
  ids.forEach((id, i) => { v[id] = x[i]!; });

  // "direct" steps: the flow arrives without a queue upstream — only roads, forks and joins on the way from the entry
  const direct = new Set<string>();
  const stIds = new Set(net.stations.map((s) => s.id));
  const stack = [sourceRoute(net)];
  const seen = new Set<string>();
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    if (stIds.has(id)) { direct.add(id); continue; }
    // a batch accumulates and releases in a bunch — the instantaneous flow behind it is not bounded by the entry peak
    if ((net.transits ?? []).some((t) => t.id === id && t.batch !== undefined)) continue;
    for (const br of forks.get(id) ?? []) stack.push(br);
    for (const e of outs.get(id) ?? []) if (e.prob > 0 && e.to !== SANDBOX_SINK) stack.push(e.to);
  }
  return { v, lamMean: r.mean, lamPeak: r.peak, direct };
}
