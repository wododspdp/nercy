/**
 * MONEY ON FINDINGS. A finding without an amount is "interesting"; with an amount it is a decision: "the queue at the
 * senior specialist costs ≈ 4,200 ₾ a week, 3,100 of it is the night gap in the shift".
 *
 * Prices are set by a human (`net.costs`), numbers come from the run, this module only folds them (the LLM computes nothing).
 *  - waiting: price of an hour of a job's waiting (per class or the common `*`) × queue Lq (by Little's law Lq is the
 *    mean number waiting, hence money "per unit of time"); for classes Lq_k = λ_k · Wq_k;
 *  - waiting causes: the station's queue money is split by the shares "off shift / busy / blocked / other" — a
 *    breakdown of the same amount, not a new finding (no double counting);
 *  - skipped step: price of one tagged job × tagged departures per unit of time;
 *  - losses: price of a lost job × (dropped + in DLQ + abandoned) per unit of time;
 *  - preemptions: price of one preemption × the step's preemptions per unit of time (`perPreemption`).
 * Every amount is computed in EVERY replication — hence a mean and a 95% CI rather than a single number.
 */
import { confidenceIntervalT } from '@ops/analytic';
import type { RunResult } from '@ops/core';
import type { SandboxNet } from './sandbox.js';
import { lossMoneyOfRun } from './losses.js';
import { parseMoneyLayers, type MoneyLayersSpec } from './money-layers-spec.js';

export interface CostsSpec extends MoneyLayersSpec { // also carries the bypass, ABC and cash-cycle layers (money-layers-spec.ts)
  /** currency label in the report (₾, ₽, $) */
  currency?: string;
  /** model time units per week — amounts are shown "per week" (hours — 168) */
  unitsPerWeek?: number;
  /** price of an HOUR (time unit) of one job's waiting: per class or the common `*` */
  waitPerHour?: Record<string, number>;
  /** price of one job that departed with a path tag (e.g. "handed over without the act" → dispute, discount) */
  perTag?: Record<string, number>;
  /** price of one lost job (dropped, in DLQ, abandoned) */
  perLost?: number;
  /** price of ONE preemption of work by an urgent job (defects, changeover, dissatisfaction) */
  perPreemption?: number;
  /*
   * ONE price table in the network file: the money-screen prices live here too, under the same names as in
   * `EconomicsSpec`. A missing key means the simulator's teaching price (old files read as before). The spec is
   * assembled by `economicsOf` (economics.ts).
   */
  /** price of a server (a person without a rate) per unit of time */
  costPerServer?: number;
  /** price of a queue slot per unit of time */
  costPerBufferSlot?: number;
  /** price of ONE job in the system per unit of time (time in system, not only in queue) */
  costOfDelayPerUnitTime?: number;
  /** revenue per completed job */
  revenuePerUnit?: number;
  /** penalty for being late beyond the promise (late jobs only) */
  slaBreachPenalty?: number;
  /** lead-time promise */
  sloLeadTime?: number;
  /** price of one visit to a step */
  costPerVisit?: number;
  /** price of a loss on top of the missed revenue */
  lostPenalty?: number;
}

/** Money-screen price keys in `net.costs` (names as in `EconomicsSpec`). */
export const ECONOMICS_COST_KEYS = [
  'costPerServer', 'costPerBufferSlot', 'costOfDelayPerUnitTime', 'revenuePerUnit', 'slaBreachPenalty', 'sloLeadTime', 'costPerVisit', 'lostPenalty',
] as const;
export type EconomicsCostKey = (typeof ECONOMICS_COST_KEYS)[number];

/**
 * ONE validity check for money-screen prices on both entry points — file parsing (`parseCosts`) and on-screen editing
 * (`setEconomics`); otherwise a number accepted by the screen silently turned into the teaching price after
 * export/import. The lead-time promise must be strictly > 0 (zero = "everyone is late"); other prices are finite ≥ 0.
 */
export function economicsCostOk(k: EconomicsCostKey, v: unknown): v is number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return false;
  return k === 'sloLeadTime' ? v > 0 : v >= 0;
}

/** Parses prices from a file: broken ones are named and dropped. */
export function parseCosts(raw: unknown, warnings: string[]): CostsSpec | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'object' || Array.isArray(raw)) { warnings.push('net.costs — не объект, цены находок не загружены'); return undefined; }
  const o = raw as Record<string, unknown>;
  const out: CostsSpec = {};
  const okNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;
  if (typeof o['currency'] === 'string') out.currency = o['currency'].slice(0, 8);
  if (o['unitsPerWeek'] !== undefined) {
    if (typeof o['unitsPerWeek'] === 'number' && o['unitsPerWeek'] > 0 && Number.isFinite(o['unitsPerWeek'])) out.unitsPerWeek = o['unitsPerWeek'];
    else warnings.push('net.costs.unitsPerWeek — нужно число > 0, взято 168 (часы)');
  }
  for (const key of ['waitPerHour', 'perTag'] as const) {
    const m = o[key];
    if (m === undefined) continue;
    if (typeof m !== 'object' || m === null || Array.isArray(m)) { warnings.push(`net.costs.${key} — не объект «→ цена», не загружено`); continue; }
    const rec: Record<string, number> = {};
    for (const [k, v] of Object.entries(m as Record<string, unknown>)) {
      if (okNum(v)) rec[k] = v; else warnings.push(`net.costs.${key}["${k}"] = ${String(v)} — нужна цена ≥ 0, не загружено`);
    }
    if (Object.keys(rec).length > 0) out[key] = rec;
  }
  if (o['perLost'] !== undefined) {
    if (okNum(o['perLost'])) out.perLost = o['perLost'];
    else warnings.push(`net.costs.perLost = ${String(o['perLost'])} — нужна цена ≥ 0, не загружено`);
  }
  if (o['perPreemption'] !== undefined) {
    if (okNum(o['perPreemption'])) out.perPreemption = o['perPreemption'];
    else warnings.push(`net.costs.perPreemption = ${String(o['perPreemption'])} — нужна цена ≥ 0, не загружено`);
  }
  for (const k of ECONOMICS_COST_KEYS) {
    if (o[k] === undefined) continue;
    const v = o[k];
    // the lead-time promise is strictly > 0 (zero = "everyone is late"), other prices ≥ 0
    if (economicsCostOk(k, v)) out[k] = v;
    else warnings.push(`net.costs.${k} = ${String(v)} — нужна ${k === 'sloLeadTime' ? 'длительность > 0' : 'цена ≥ 0'}, взята учебная`);
  }
  Object.assign(out, parseMoneyLayers(o, warnings)); // bypass, money by class, payment — their own keys
  return Object.keys(out).length > 0 ? out : undefined;
}

/**
 * With parallel branches (fork/join; a café: kitchen ∥ bar) the branch queues add up although the client waits once
 * (for the worst branch) — waiting money is OVERSTATED. The engine is left as is and the numbers stay the same: the
 * note is one line shared by the money screen, the report and the CLI. Networks without branches get no note
 * (bit-for-bit unchanged).
 */
export const PARALLEL_WAIT_NOTE = 'при параллельных ветках ожидание клиента учтено по каждой ветке — завышено';

/** Whether the network has parallel branches (the same check as `hasForkJoin` in sandbox.ts — kept here to avoid a circular import). */
export function hasParallelBranches(net: Pick<SandboxNet, 'forks' | 'joins'>): boolean {
  return (net.forks?.length ?? 0) > 0 || (net.joins?.length ?? 0) > 0;
}

/** Note for a network with parallel branches; null without branches (print nothing). */
export function parallelWaitNote(net: Pick<SandboxNet, 'forks' | 'joins'>): string | null {
  return hasParallelBranches(net) ? PARALLEL_WAIT_NOTE : null;
}

export interface MoneyLine {
  /** what kind of finding this is — for sorting and labelling */
  kind: 'wait' | 'tag' | 'lost' | 'preempt';
  /** station, tag or "losses" */
  subject: string;
  /** per week: mean over replications and 95% CI */
  perWeek: number;
  lo: number;
  hi: number;
  /** for waiting — the breakdown of the same amount by cause, per week */
  byCause?: Partial<Record<'offShift' | 'busy' | 'blocked' | 'other' | 'asset', number>>;
}

export interface MoneyReport {
  currency: string;
  lines: MoneyLine[];
  total: { perWeek: number; lo: number; hi: number };
  /** what was not computed and why (class without a price, tag without a price) */
  notes: string[];
  /**
   * LOSSES per week (mean over replications) — the same formula and prices as the money screen and the report
   * (`losses.ts`): waiting in queues + lost jobs × price. Path tags and preemptions are not included.
   * Absent when there is neither a waiting price nor a loss price.
   */
  losses?: { wait: number; lost: number | null; total: number; lostCount: number };
}

// `asset` (waiting for a place/device) exists only for a step with `needs`; elsewhere it is 0 and drops out of the breakdown (filter v > 0)
const CAUSES = ['offShift', 'busy', 'blocked', 'other', 'asset'] as const;

function band(xs: readonly number[]): { perWeek: number; lo: number; hi: number } {
  const m = xs.reduce((a, b) => a + b, 0) / xs.length;
  // a single replication means the spread is UNKNOWN, not zero; "[140; 140]" would be false precision
  if (xs.length < 2) return { perWeek: m, lo: NaN, hi: NaN };
  const ci = confidenceIntervalT(xs);
  // money cannot be negative: the lower edge of the t-interval may fall below zero on a short window
  return { perWeek: m, lo: Math.max(0, ci.lo), hi: ci.hi };
}

/**
 * Folds run metrics into the money of findings. `windowLen` is the observation window length (horizon − warm-up)
 * in model units: counters (tagged departures, losses) are divided by it → "per unit of time".
 */
export function moneyOfFindings(net: SandboxNet, reps: readonly RunResult[], windowLen: number): MoneyReport | undefined {
  const c = net.costs;
  if (c === undefined || reps.length === 0 || !(windowLen > 0)) return undefined;
  // costs may carry only the time unit — without a single price there is no money (rather than "0 per week")
  const anyPrice = Object.keys(c.waitPerHour ?? {}).length > 0 || c.perLost !== undefined || Object.keys(c.perTag ?? {}).length > 0
    || c.perPreemption !== undefined;
  if (!anyPrice) return undefined;
  const perWeek = c.unitsPerWeek ?? 168;
  const notes: string[] = [];
  const wait = c.waitPerHour ?? {};
  // the price of an "hour" is the price of a model time UNIT; a week = unitsPerWeek units
  if (c.unitsPerWeek === undefined) notes.push('единица модели принята за час (неделя = 168); если модель в минутах или днях — задайте costs.unitsPerWeek, иначе суммы «в неделю» неверны');
  // the amount covers STATION queues only; say so, or the total would read as complete
  const unpriced = [
    ...((net.rules?.length ?? 0) > 0 ? ['удержание правилами'] : []),
    ...((net.joins?.length ?? 0) > 0 ? ['ожидание на сборке (барьер)'] : []),
    ...((net.transits?.length ?? 0) > 0 ? ['время в пути'] : []),
  ];
  if (unpriced.length > 0) notes.push(`в деньги ожидания входят только очереди шагов; не оценено: ${unpriced.join(', ')}`);
  // branches add up the waiting of one client — say it explicitly (the numbers are unchanged)
  const par = parallelWaitNote(net);
  if (par !== null && Object.keys(wait).length > 0) notes.push(par);
  // waiting and losses use ONE formula (`losses.ts` lossMoneyOfRun), the same as the money screen and the report
  const lm = reps.map((r) => lossMoneyOfRun(r, windowLen, { waitPerHour: wait, ...(c.perLost !== undefined ? { perLost: c.perLost } : {}) }));
  // a per-replication series for every finding; the total is their element-wise sum (CI of a sum ≠ sum of CIs)
  const series: Array<{ kind: MoneyLine['kind']; subject: string; perRep: number[]; byCause?: MoneyLine['byCause'] }> = [];

  // 1. waiting by station (+ breakdown of the same amount by cause)
  if (Object.keys(wait).length > 0) {
    const missing = new Set<string>();
    for (const x of lm) for (const k of x.missingClasses) missing.add(k);
    const abandonSplit = lm.some((x) => x.abandonSplit);
    for (const st of reps[0]!.stations) {
      const causeSum: Record<string, number> = {};
      const perRep = reps.map((r, i) => {
        const m = r.stations.find((s) => s.id === st.id);
        if (m === undefined) return 0;
        const money = lm[i]!.byStation.find((s) => s.id === st.id)?.wait ?? 0;
        const w = money * perWeek;
        if (m.waitCause !== undefined) for (const k of CAUSES) causeSum[k] = (causeSum[k] ?? 0) + w * (m.waitCause[k] ?? 0);
        return w;
      });
      const byCause = Object.keys(causeSum).length > 0
        ? Object.fromEntries(CAUSES.map((k) => [k, (causeSum[k] ?? 0) / reps.length]).filter(([, v]) => (v as number) > 0)) as MoneyLine['byCause']
        : undefined;
      series.push({ kind: 'wait', subject: st.id, perRep, ...(byCause !== undefined ? { byCause } : {}) });
    }
    for (const k of missing) notes.push(`у класса «${k}» нет цены часа ожидания (и нет общей «*») — его ожидание не посчитано`);
    if (abandonSplit) notes.push('часть заявок ушла, не дождавшись: их ожидание входит в очередь и разделено по классам пропорционально ожиданию обслуженных (точной доли ушедших по классам движок не ведёт)');
  }

  // 2. skipped step (path tags)
  for (const [tag, price] of Object.entries(c.perTag ?? {})) {
    if (reps[0]!.tagged?.find((t) => t.tag === tag) === undefined) { notes.push(`метка «${tag}» в прогоне не встречается — цена не применена (опечатка или метки нет на рёбрах)`); continue; }
    series.push({ kind: 'tag', subject: tag, perRep: reps.map((r) => price * ((r.tagged?.find((t) => t.tag === tag)?.departed ?? 0) / windowLen) * perWeek) });
  }

  // 3. losses
  if (c.perLost !== undefined) {
    // a single loss figure from the single source (basis "all": dropped + DLQ + abandoned)
    series.push({ kind: 'lost', subject: 'потерянные заявки', perRep: lm.map((x) => x.lost! * perWeek) });
  }

  // 4. preemptions — price of one × preemptions per unit of time, by step (engine counter `preemptions`)
  if (c.perPreemption !== undefined) {
    const price = c.perPreemption;
    const ids = reps[0]!.stations.filter((s) => s.preemptions !== undefined).map((s) => s.id);
    if (ids.length === 0) notes.push('цена прерывания задана, но ни один шаг не прерывает (нет preemption) — не применена');
    for (const id of ids) {
      series.push({
        kind: 'preempt', subject: `прерывания на «${id}»`,
        perRep: reps.map((r) => price * ((r.stations.find((s) => s.id === id)?.preemptions ?? 0) / windowLen) * perWeek),
      });
    }
  }

  const lines: MoneyLine[] = series
    .map((x) => ({ kind: x.kind, subject: x.subject, ...band(x.perRep), ...(x.byCause !== undefined ? { byCause: x.byCause } : {}) }))
    .filter((l) => l.perWeek > 0)
    .sort((a, b) => b.perWeek - a.perWeek);
  const perRepTotal = reps.map((_, i) => series.reduce((acc, x) => acc + x.perRep[i]!, 0));
  const avg = (xs: readonly number[]): number => xs.reduce((a, b) => a + b, 0) / xs.length;
  const losses = Object.keys(wait).length > 0 || c.perLost !== undefined
    ? {
      wait: avg(lm.map((x) => x.wait * perWeek)),
      lost: c.perLost !== undefined ? avg(lm.map((x) => x.lost! * perWeek)) : null,
      total: avg(lm.map((x) => x.total * perWeek)),
      lostCount: avg(lm.map((x) => x.lostCount)),
    }
    : undefined;
  return { currency: c.currency ?? '', lines, total: band(perRepTotal), notes, ...(losses !== undefined ? { losses } : {}) };
}
