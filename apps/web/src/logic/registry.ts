/**
 * Findings registry and resolutions.
 *
 *  • a finding: kind (loss/risk), channel (time/money/risk/people), a three-point estimate in
 *    money/month, priority = money/month ÷ cost of the fix,
 *    protocol (what we see, where, what confirms it) — BEFORE the plan and recommendations;
 *  • the "solved" status — only with a confirmed delta of version snapshots
 *    (before → after, the semantic diff is not empty) and a repeated diagnosis;
 *  • the registry total — Monte Carlo (P50/P90), worst cases are not added up;
 *  • FAIR: expected annual loss = threat event frequency × vulnerability ×
 *    loss magnitude; the loss exceedance curve — Monte Carlo;
 *  • cross-layer rule: a variant passes only if losses and risks go down
 *    AND no layer turned red (moving the problem to another layer is not a solution).
 *
 * Storage — system values, namespace `registry`, target `@system`, field
 * `finding:<id>` = JSON (travels with save, export, versions and diff).
 */
import { mulberry32 } from '@ops/core';
import type { Range3, SourceTag } from './vars/types.js';
import { sampleRange3, quantileSorted, checkRange3, summarizeMonteCarlo } from './vars/montecarlo.js';
import { layerKey, type LayerValues, type Zone } from './layers/types.js';
import { diffSummary, type SemanticDiff } from './versions.js';
import { parseEdgeTargetId } from './layers/system.js';
import { findSecret, ID_PATHS, redactSecrets } from './secrets.js';

export type FindingKind = 'loss' | 'risk';
export type Channel = 'time' | 'money' | 'risk' | 'people';
export type FindingStatus = 'open' | 'analyzed' | 'planned' | 'solved';

export interface FindingProtocol {
  /** what we see (a fact, not a conclusion) */
  observed: string;
  /** where (node/edge/path) */
  where: string[];
  /** what confirms it */
  evidence: SourceTag[];
  /** layer of the cause */
  causeLayer?: string;
}

export interface Finding {
  id: string;
  title: string;
  kind: FindingKind;
  channel: Channel;
  /** money per month: best / typical / worst */
  lossPerMonth: Range3;
  /** cost of the fix (one-off, money) — for the priority */
  fixCost?: number;
  /**
   * The original FAIR estimate: for a finding that came from FAIR, `lossPerMonth` is display only (P10/P50/P90 ÷ 12);
   * the registry total and the priority are computed from these three factors.
   */
  fair?: FairInput;
  protocol: FindingProtocol;
  status: FindingStatus;
  /** plan and recommendations: owner, control, due date — only after the protocol */
  plan?: { owner: string; control: string; due: string };
  /** "solved": before/after snapshots (version commit ids) and what changed */
  resolution?: { before: string; after: string; diffSummary: string };
}

/** The protocol is filled in: without it there is no plan and no recommendations. */
export function protocolComplete(f: Finding): boolean {
  const p = f.protocol;
  return p.observed.trim() !== '' && p.where.length > 0 && p.evidence.length > 0;
}

const ORDER: FindingStatus[] = ['open', 'analyzed', 'planned', 'solved'];

/**
 * Status transition. "triaged" needs a complete protocol; "planned" — a plan with
 * an owner, control and due date; "solved" — a snapshot delta: different commits and
 * a NON-empty semantic diff (a repeated diagnosis by the same method = a new snapshot).
 */
/**
 * Whether the semantic diff touches the PLACE of the finding: nodes from `where`
 * added/removed/changed, edges from/to them, values and computed figures on
 * them. Editing the finding itself (the registry namespace) is not a model change.
 */
export function diffTouches(d: SemanticDiff, where: readonly string[]): boolean {
  const w = new Set(where);
  const atTarget = (t: string): boolean => {
    if (w.has(t)) return true;
    const e = t.includes('>') ? parseEdgeTargetId(t) : null;
    return e !== null && (w.has(e.from) || w.has(e.to));
  };
  if ([...d.nodes.added, ...d.nodes.removed, ...d.nodes.changed.map((c) => c.id)].some((id) => w.has(id))) return true;
  if (d.edges.changed.some((c) => c.field === 'from' ? w.has(String(c.from)) || w.has(String(c.to)) : false)) return true;
  if (d.values.some((c) => !c.id.startsWith('registry|') && atTarget(c.id.slice(c.id.indexOf('|') + 1)))) return true;
  if (d.figures.some((c) => atTarget(c.id.slice(c.id.indexOf('@') + 1)))) return true;
  return false;
}

export function setFindingStatus(
  f: Finding,
  to: FindingStatus,
  ctx: { plan?: Finding['plan']; before?: string; after?: string; diff?: SemanticDiff } = {},
): Finding {
  // going back is only "reopen" (to open), and then the plan and the resolution are cleared
  if (to === 'open' && f.status !== 'open') {
    const { plan: _p, resolution: _r, ...rest } = f;
    return { ...rest, status: 'open' };
  }
  if (ORDER.indexOf(to) !== ORDER.indexOf(f.status) + 1) {
    throw new Error(`находка «${f.id}»: «${f.status}» → «${to}» — только следующий шаг (или переоткрыть)`);
  }
  if (to === 'analyzed' && !protocolComplete(f)) {
    throw new Error(`находка «${f.id}»: протокол не заполнен (что видим, где, чем подтверждено)`);
  }
  if (to === 'planned') {
    const p = ctx.plan ?? f.plan;
    if (!protocolComplete(f)) throw new Error(`находка «${f.id}»: план — только после протокола`);
    if (p === undefined || [p.owner, p.control, p.due].some((x) => x.trim() === '')) {
      throw new Error(`находка «${f.id}»: план — владелец, контроль и срок`);
    }
    return { ...f, status: to, plan: p };
  }
  if (to === 'solved') {
    const before = ctx.before?.trim() ?? '';
    const after = ctx.after?.trim() ?? '';
    if (before === '' || after === '' || before === after) {
      throw new Error(`находка «${f.id}»: «решено» — только при дельте снимков (два разных коммита «было» и «стало»)`);
    }
    // the diff is not a string from the caller but the semantic diff of versions — and it must touch the place of the finding
    if (ctx.diff === undefined || ctx.diff.empty) {
      throw new Error(`находка «${f.id}»: снимки «было» и «стало» не различаются — повторная диагностика ничего не показала`);
    }
    if (!diffTouches(ctx.diff, f.protocol.where)) {
      throw new Error(`находка «${f.id}»: между снимками не менялось место находки (${f.protocol.where.join(', ')}) — это не решение`);
    }
    return { ...f, status: to, resolution: { before, after, diffSummary: diffSummary(ctx.diff) } };
  }
  return { ...f, status: to };
}

const triMean = (r: Range3): number => (r.best + r.typical + r.worst) / 3;

/**
 * Mean annual loss: FAIR — the product of the means of independent factors (exact, no
 * sampling); others — 12 × the mean of the "per month" triangle. P50 of a rare expensive risk is small — we do not rank by it.
 */
export function meanAnnualLoss(f: Finding): number {
  return f.fair !== undefined ? triMean(f.fair.tef) * triMean(f.fair.vuln) * triMean(f.fair.lm) : 12 * triMean(f.lossPerMonth);
}

/** Priority: mean annual loss ÷ cost of the fix; no cost — no priority. */
export function priorityOf(f: Finding): number | null {
  return f.fixCost !== undefined && f.fixCost > 0 ? meanAnnualLoss(f) / f.fixCost : null;
}

/**
 * Registry total per month — ONE Monte Carlo run: P50/P90 of the SUM, worst cases are not added up. A FAIR finding in
 * each draw is tef · vuln · lm ÷ 12 from the original estimate (not a triangle over its quantiles: that cut the tail).
 */
export function registryTotal(fs: readonly Finding[], opts: { n?: number; seed?: number } = {}) {
  // solved findings are not part of the sum of open losses
  const open = fs.filter((f) => f.status !== 'solved');
  // a draw = a month out of a year — a FAIR finding draws a year with an event count (÷ 12), others — a triangle
  const n = opts.n ?? 5000;
  // every finding has its own stream (seed from id) — the order of findings does not change the sum
  const seedOf = (id: string): number => { let h = (opts.seed ?? 1) >>> 0; for (const ch of id) h = Math.imul(h ^ ch.codePointAt(0)!, 16777619) >>> 0; return h; };
  const streams = open.map((f) => mulberry32(seedOf(f.id)));
  const ys: Array<number | null> = [];
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (const [j, f] of open.entries()) {
      const rnd = streams[j]!;
      const y = f.fair === undefined ? sampleRange3(f.lossPerMonth, rnd) : fairYear(f.fair, rnd).loss / 12;
      if (typeof y !== 'number' || !Number.isFinite(y)) { s = NaN; break; }
      s += y;
    }
    ys.push(Number.isFinite(s) ? s : null);
  }
  const res = summarizeMonteCarlo(ys);
  const hi = (r: Range3): number => Math.max(r.best, r.worst);
  let sumTypical = 0;
  let sumWorst = 0;
  for (const f of open) {
    if (f.fair === undefined) { sumTypical += f.lossPerMonth.typical; sumWorst += Math.max(f.lossPerMonth.best, f.lossPerMonth.worst); }
    else { sumTypical += (f.fair.tef.typical * f.fair.vuln.typical * f.fair.lm.typical) / 12; sumWorst += (hi(f.fair.tef) * hi(f.fair.vuln) * hi(f.fair.lm)) / 12; }
  }
  // a cyber-layer finding that entered the registry before the original estimate existed is computed by the quantile triangle (tail cut off)
  const staleFair = open.filter((f) => f.fair === undefined && f.protocol.causeLayer === 'cyber').map((f) => f.id);
  return { ...res, sumTypical, sumWorst, staleFair };
}

/* ───────────── FAIR ───────────── */

export interface FairInput {
  /** threat event frequency per year (three points) */
  tef: Range3;
  /** vulnerability: share of events that became a loss, 0..1 (three points) */
  vuln: Range3;
  /** loss magnitude per event, money (three points) */
  lm: Range3;
}

/** The number of FAIR draws and the seed are fixed: the same estimates give the same money in the registry. */
export const FAIR_RUNS = 20_000;
export const FAIR_SEED = 1;

/**
 * FAIR Monte Carlo cache by estimate (recomputation must not happen on every keystroke). The key is the three factors
 * at three points each; on overflow the cache is dropped entirely (a model has only a handful of estimates).
 */
const FAIR_CACHE = new Map<string, ReturnType<typeof fairMonteCarlo>>();
export const FAIR_CACHE_MAX = 256;
let fairMisses = 0;
/** for lock tests: how many estimates are cached and how many times Monte Carlo actually ran */
export const fairCacheStats = (): { size: number; misses: number } => ({ size: FAIR_CACHE.size, misses: fairMisses });
function fairMc(f: FairInput): ReturnType<typeof fairMonteCarlo> {
  const key = JSON.stringify([f.tef.best, f.tef.typical, f.tef.worst, f.vuln.best, f.vuln.typical, f.vuln.worst, f.lm.best, f.lm.typical, f.lm.worst]);
  const hit = FAIR_CACHE.get(key);
  if (hit !== undefined) return hit;
  fairMisses++;
  const mc = fairMonteCarlo(f, { n: FAIR_RUNS, seed: FAIR_SEED });
  if (FAIR_CACHE.size >= FAIR_CACHE_MAX) FAIR_CACHE.clear();
  FAIR_CACHE.set(key, mc);
  return mc;
}

/** Annual FAIR loss for the card. */
export interface FairSummary {
  p50: number;
  p90: number;
  /** mean annual loss (exact: E[TEF]·E[Vuln]·E[LM]) */
  mean: number;
  /** chance of at least one event per year */
  pAny: number;
  /** annual loss given that an event happened: P50/P90 */
  ifAny: { p50: number; p90: number } | null;
  /** rare risk: the chance of an event per year is below 50 % (⇔ P50 = 0; with an exact frequency — below ln 2) — the card leads with the chance */
  rare: boolean;
}

/** Annual loss of a path/finding by FAIR (Monte Carlo with an event count). */
export function fairAnnual(f: FairInput): FairSummary {
  const mc = fairMc(f);
  const lef = triMean(f.tef) * triMean(f.vuln);
  return { p50: mc.p50, p90: mc.p90, mean: lef * triMean(f.lm), pAny: mc.pAny, ifAny: mc.ifAny, rare: mc.pAny < 0.5 || mc.p50 === 0 };
}

/** Card line: a rare risk — chance, damage if it happens, mean; a frequent one — P50/P90 and mean. */
export function fairCardText(s: FairSummary): string {
  const m = (x: number): string => String(Math.round(x));
  const avg = `в среднем ≈ ${m(s.mean)} в год`;
  if (s.rare) {
    // rounding down: a "rare" risk never shows "≈ 50 %"
    const pct = s.pAny < 0.001 ? '< 0.1 %' : `≈ ${Math.floor(s.pAny * 1000) / 10} %`;
    const ifs = s.ifAny === null ? 'если случится: нет оценки' : `если случится — потери за такой год: P50 ≈ ${m(s.ifAny.p50)}, P90 ≈ ${m(s.ifAny.p90)}`;
    return `редкий риск: шанс события за год ${pct}; ${ifs}; ${avg}`;
  }
  return `потери по FAIR в год: P50 ≈ ${m(s.p50)}, P90 ≈ ${m(s.p90)}; ${avg}`;
}

/**
 * Money on the card is not the extreme bounds (the product of all best / all worst points
 * gives implausible tails) but quantiles of the annual FAIR Monte Carlo loss ÷ 12: best — P10, typical — P50,
 * worst — P90. This is DISPLAY: the registry total and the priority are computed from the original estimate (`Finding.fair`).
 */
export function fairMonthly(f: FairInput): Range3 {
  const mc = fairMc(f);
  return { best: mc.p10 / 12, typical: mc.p50 / 12, worst: mc.p90 / 12 };
}

/** FAIR estimate: three factors at three points each, not below 0, vulnerability is a share 0..1; otherwise fail loudly. */
export function checkFair(x: FairInput): void {
  for (const k of ['tef', 'vuln', 'lm'] as const) {
    const r = (x as unknown as Record<string, unknown>)?.[k] as Range3 | undefined;
    if (r === undefined || r === null || typeof r !== 'object') throw new Error(`FAIR: ${k} — нужна оценка тремя точками`);
    const e = checkRange3(r);
    if (e !== null) throw new Error(`FAIR: ${k}: ${e.message}`);
    // frequency and loss are never negative
    if (Math.min(r.best, r.worst, r.typical) < 0) throw new Error(`FAIR: ${k} — не меньше 0`);
  }
  if (Math.max(x.vuln.best, x.vuln.worst, x.vuln.typical) > 1) throw new Error('FAIR: уязвимость — доля 0..1');
}

/** FAIR point estimate from typical values: ALE = TEF × Vuln × LM (manual cross-check). */
export function fairPoint(x: FairInput): { lef: number; ale: number } {
  const lef = x.tef.typical * x.vuln.typical;
  return { lef, ale: lef * x.lm.typical };
}

/**
 * FAIR Monte Carlo: annual loss by sampling; the loss exceedance curve —
 * P(loss > x) by quantiles. Vulnerability outside [0; 1] fails loudly.
 */
/** Approximation thresholds: Poisson by counting — up to λ = 30; summing damages one by one — up to 1000 events. */
export const POISSON_EXACT_MAX = 30;
export const SUM_EXACT_MAX = 1000;
const normal01 = (rnd: () => number): number => Math.sqrt(-2 * Math.log(Math.max(rnd(), 1e-12))) * Math.cos(2 * Math.PI * rnd());
/** variance of the triangular distribution (a, mode c, b) */
const triVar = (r: Range3): number => {
  const a = Math.min(r.best, r.worst), b = Math.max(r.best, r.worst), c = r.typical;
  return (a * a + b * b + c * c - a * b - a * c - b * c) / 18;
};
/** Number of events per year ~ Poisson(λ): counting down to e^−λ (Knuth); for λ > POISSON_EXACT_MAX — normal approximation. */
export function poisson(lambda: number, rnd: () => number): number {
  if (!(lambda > 0)) return 0;
  if (lambda > POISSON_EXACT_MAX) return Math.max(0, Math.round(lambda + Math.sqrt(lambda) * normal01(rnd)));
  const L = Math.exp(-lambda);
  let k = 0;
  let p = 1;
  do { k++; p *= rnd(); } while (p > L);
  return k - 1;
}

/** Number of events per year WITHOUT zero (truncated Poisson, ≥ 1): inverting the distribution function above P(0). */
export function poissonAtLeastOne(lambda: number, rnd: () => number): number {
  if (!(lambda > 0)) return 1;
  if (lambda > POISSON_EXACT_MAX) return Math.max(1, Math.round(lambda + Math.sqrt(lambda) * normal01(rnd)));
  const p0 = Math.exp(-lambda);
  const u = p0 + rnd() * (1 - p0);
  let k = 0;
  let p = p0;
  let cdf = p0;
  while (u > cdf && k < 10_000) { k++; p *= lambda / k; cdf += p; }
  return Math.max(1, k);
}

/** Annual loss for a given number of events: the sum of damages per event (normal approximation for a large count). */
function lossOf(x: FairInput, events: number, rnd: () => number): number {
  if (events > SUM_EXACT_MAX) return Math.max(0, events * triMean(x.lm) + Math.sqrt(events * triVar(x.lm)) * normal01(rnd));
  let loss = 0;
  for (let i = 0; i < events; i++) {
    const l = sampleRange3(x.lm, rnd);
    if (typeof l !== 'number') return NaN;
    loss += l;
  }
  return loss;
}

/**
 * A draw = a year. Loss event frequency λ = TEF · Vuln,
 * event count N ~ Poisson(λ), damage is drawn for EACH event (LM triangle), annual loss is their sum.
 */
export function fairYear(x: FairInput, rnd: () => number): { events: number; loss: number; lambda: number } {
  const t = sampleRange3(x.tef, rnd);
  const v = sampleRange3(x.vuln, rnd);
  if (typeof t !== 'number' || typeof v !== 'number') return { events: 0, loss: NaN, lambda: NaN };
  const events = poisson(t * v, rnd);
  return { events, loss: lossOf(x, events, rnd), lambda: t * v };
}

export function fairMonteCarlo(x: FairInput, opts: { n?: number; seed?: number } = {}): {
  mean: number; p10: number; p50: number; p90: number; exceedance: Array<{ loss: number; prob: number }>;
  /** chance of at least one event per year — exact: the mean of 1 − e^−λ over the λ draws */
  pAny: number;
  /** loss in a year that had at least one event (truncated Poisson): P50/P90 */
  ifAny: { p50: number; p90: number } | null;
} {
  checkFair(x);
  if (opts.n !== undefined && !(Number.isInteger(opts.n) && opts.n >= 1)) throw new Error('FAIR: число розыгрышей — целое ≥ 1');
  const n = opts.n ?? 5000;
  const rnd = mulberry32(opts.seed ?? 1);
  const out: number[] = [];
  const lams: number[] = [];
  const cum: number[] = [];
  let pAnySum = 0;
  for (let i = 0; i < n; i++) {
    const y = fairYear(x, rnd);
    if (!Number.isFinite(y.loss)) continue;
    out.push(y.loss);
    const w = 1 - Math.exp(-y.lambda);
    pAnySum += w;
    lams.push(y.lambda);
    cum.push(pAnySum);
  }
  // "if it happens": frequency from the CONDITIONAL distribution given N ≥ 1 — resampling λ draws with weight 1 − e^−λ,
  // then an event count without zero; stable even for a nearly impossible risk (no rejection sampling)
  const hit: number[] = [];
  if (pAnySum > 0) {
    for (let i = 0; i < n; i++) {
      const u = rnd() * pAnySum;
      let lo = 0;
      let hi = cum.length - 1;
      while (lo < hi) { const mid = (lo + hi) >> 1; if (cum[mid]! < u) lo = mid + 1; else hi = mid; }
      const loss = lossOf(x, poissonAtLeastOne(lams[lo]!, rnd), rnd);
      if (Number.isFinite(loss)) hit.push(loss);
    }
  }
  out.sort((a, b) => a - b);
  hit.sort((a, b) => a - b);
  const mean = out.reduce((a, b) => a + b, 0) / out.length;
  const exceedance = [0.5, 0.25, 0.1, 0.05, 0.01].map((p) => ({ loss: quantileSorted(out, 1 - p), prob: p }));
  return {
    mean, p10: quantileSorted(out, 0.1), p50: quantileSorted(out, 0.5), p90: quantileSorted(out, 0.9), exceedance,
    pAny: pAnySum / out.length,
    ifAny: hit.length === 0 ? null : { p50: quantileSorted(hit, 0.5), p90: quantileSorted(hit, 0.9) },
  };
}

/* ───────────── cross-layer rule ───────────── */

/**
 * A solution variant passes only if losses+risks go down AND no layer
 * turned red where there was no red before (moving the problem is not a solution).
 */
export function variantPasses(
  base: { loss: number; zones: Record<string, Record<string, Zone>> },
  variant: { loss: number; zones: Record<string, Record<string, Zone>> },
): { passes: boolean; reasons: string[] } {
  const reasons: string[] = [];
  if (!(variant.loss < base.loss)) reasons.push(`потери и риски не падают (${base.loss} → ${variant.loss})`);
  for (const [layer, zs] of Object.entries(variant.zones)) {
    for (const [node, z] of Object.entries(zs)) {
      if (z === 'red' && base.zones[layer]?.[node] !== 'red') reasons.push(`слой «${layer}»: «${node}» ушёл в красное`);
    }
  }
  return { passes: reasons.length === 0, reasons };
}

/* ───────────── storage ───────────── */

const KINDS: FindingKind[] = ['loss', 'risk'];
const CHANNELS: Channel[] = ['time', 'money', 'risk', 'people'];

export function findingsFromValues(values: LayerValues, systemId: string): Finding[] {
  const r = findingsFromValuesReport(values, systemId);
  if (r.rejected.length > 0) throw new Error(r.rejected[0]!.reason);
  return r.findings;
}

/**
 * From "all or nothing" to local rejection: a broken or no-longer-valid finding goes to `rejected` (id and reason), the rest
 * are read. Sending to the registry does not overwrite such a finding (status and plan are not lost) and names it.
 */
export function findingsFromValuesReport(values: LayerValues, systemId: string): { findings: Finding[]; rejected: Array<{ id: string; reason: string }>; recomputed: Array<{ id: string; reason: string }> } {
  const f = values[layerKey(systemId, 'registry', '@system')] ?? {};
  const out: Finding[] = [];
  const rejected: Array<{ id: string; reason: string }> = [];
  /** the card's money diverged from the FAIR estimate — recomputed from the estimate, but loudly (not silently) */
  const recomputed: Array<{ id: string; reason: string }> = [];
  for (const [k, v] of Object.entries(f)) {
    if (!k.startsWith('finding:')) continue;
    try {
    if (typeof v !== 'string') throw new Error(`${k}: ожидался JSON-текст`);
    let x: Finding;
    try { x = JSON.parse(v) as Finding; } catch { throw new Error(`${k}: битый JSON`); }
    if (x.id !== k.slice('finding:'.length)) throw new Error(`${k}: id внутри «${x.id}» не совпадает с ключом`);
    // the original estimate is primary — on read the card is recomputed from it (changing the number of
    // draws or the RNG does not make the registry unreadable); the "display = estimate" check runs only on write
    if (x.fair !== undefined) {
      try { checkFair(x.fair); } catch (e) { throw new Error(`находка «${x.id}»: ${(e as Error).message}`); }
      const m = fairMonthly(x.fair);
      const was = x.lossPerMonth as Range3 | undefined;
      const fmt = (r: Range3 | undefined): string => (r === undefined || r === null || typeof r !== 'object' ? '—' : `${r.best} / ${r.typical} / ${r.worst}`);
      const recomp = was === undefined || was === null || typeof was !== 'object' || m.best !== was.best || m.typical !== was.typical || m.worst !== was.worst
        ? { id: x.id, reason: `деньги в карточке (${fmt(was)}) разошлись с оценкой FAIR — показано по оценке (${fmt(m)})` }
        : null;
      x = { ...x, lossPerMonth: m };
      checkFinding(x);
      out.push(x);
      if (recomp !== null) recomputed.push(recomp);
      continue;
    }
    checkFinding(x);
    out.push(x);
    } catch (e) {
      rejected.push({ id: k.slice('finding:'.length), reason: e instanceof Error ? e.message : String(e) });
    }
  }
  return { findings: out.sort((a, b) => (a.id < b.id ? -1 : 1)), rejected, recomputed: recomputed.sort((a, b) => (a.id < b.id ? -1 : 1)) };
}

function checkFinding(x: Finding): void {
  if (!/^[A-Za-z0-9_.-]+$/.test(x.id)) throw new Error(`находка: id «${x.id}» — латиница, цифры, _ . -`);
  if (!KINDS.includes(x.kind)) throw new Error(`находка «${x.id}»: вид — loss | risk`);
  if (!CHANNELS.includes(x.channel)) throw new Error(`находка «${x.id}»: канал — time | money | risk | people`);
  if (!ORDER.includes(x.status)) throw new Error(`находка «${x.id}»: статус неизвестен`);
  const e = checkRange3(x.lossPerMonth);
  if (e !== null) throw new Error(`находка «${x.id}»: оценка: ${e.message}`);
  // storage/import do not bypass the status rules
  const i = ORDER.indexOf(x.status);
  if (i >= 1 && !protocolComplete(x)) throw new Error(`находка «${x.id}»: «${x.status}» без полного протокола`);
  if (i >= 2 && (x.plan === undefined || [x.plan.owner, x.plan.control, x.plan.due].some((v) => typeof v !== 'string' || v.trim() === ''))) {
    throw new Error(`находка «${x.id}»: «${x.status}» без плана (владелец, контроль, срок)`);
  }
  if (x.status === 'solved') {
    const r = x.resolution;
    if (r === undefined || r.before.trim() === '' || r.after.trim() === '' || r.before.trim() === r.after.trim() || r.diffSummary.trim() === '' || r.diffSummary === 'без изменений модели') {
      throw new Error(`находка «${x.id}»: «решено» без дельты снимков`);
    }
  }
  if (Math.min(x.lossPerMonth.best, x.lossPerMonth.typical, x.lossPerMonth.worst) < 0) throw new Error(`находка «${x.id}»: оценка потерь — не меньше 0`);
  if (x.fixCost !== undefined && !(Number.isFinite(x.fixCost) && x.fixCost >= 0)) throw new Error(`находка «${x.id}»: стоимость решения — не меньше 0`);
  if (x.fair !== undefined) {
    try { checkFair(x.fair); } catch (e) { throw new Error(`находка «${x.id}»: ${(e as Error).message}`); }
    // display (quantiles) and the original estimate must not diverge — otherwise the card shows one amount and the total another
    const m = fairMonthly(x.fair);
    if (m.best !== x.lossPerMonth.best || m.typical !== x.lossPerMonth.typical || m.worst !== x.lossPerMonth.worst) {
      throw new Error(`находка «${x.id}»: деньги в карточке разошлись с оценкой FAIR — пересчитайте (отправьте в реестр заново)`);
    }
  }
}

export function putFinding(values: LayerValues, systemId: string, x: Finding | { id: string; delete: true }): LayerValues {
  const key = layerKey(systemId, 'registry', '@system');
  const fields = { ...(values[key] ?? {}) };
  const f = `finding:${x.id}`;
  if ('delete' in x) delete fields[f];
  else {
    checkFinding(x);
    // no secrets are stored in the registry (models go to git); ids (assembled by the system) — exact patterns only
    const hit = findSecret(x, ID_PATHS);
    if (hit !== null) throw new Error(`реестр: находка «${redactSecrets(x.id)}» — ${hit.path === '' ? 'ключ поля' : `поле «${hit.path}»`}: ${hit.what}. Секреты не храним: только сведения о них. Не сохранено.`);
    fields[f] = JSON.stringify(x);
  }
  const next = { ...values };
  if (Object.keys(fields).length === 0) delete next[key];
  else next[key] = fields;
  return next;
}
