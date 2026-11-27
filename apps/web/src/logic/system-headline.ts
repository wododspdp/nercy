/**
 * The run summary used to speak the language of a statistician (throughput, mean p95 over replications, p95 of
 * the pooled sample used for the SLO verdict) — a founder could not retell the result. Here is the gist in
 * business words: where the jam is, where people wait longest, how long a job takes, how much comes out and how
 * much is lost. The numbers come ONLY from the run (the LLM computes nothing); the technical line stays under "Details".
 */

/** Unit of model time from `costs.unitsPerWeek`; without it — a generic "time units" label (we do not invent hours). */
export function timeUnit(unitsPerWeek: number | undefined): { short: string; known: boolean } {
  switch (unitsPerWeek) {
    case 168: return { short: 'ч', known: true };
    case 10080: return { short: 'мин', known: true };
    case 7: return { short: 'дн', known: true };
    case 1: return { short: 'нед', known: true };
    default: return { short: 'ед. времени', known: false };
  }
}

import { pctText } from './rework.js';
import type { WaitCause } from '@ops/core';
import { stableNum, displayHw, HEADLINE_WAIT_MIN_OBS, type MetricPrecision } from './precision.js';
const num = (x: number, digits = 1): string =>
  Number.isFinite(x) ? x.toLocaleString('ru-RU', { maximumFractionDigits: x >= 100 ? 0 : digits, minimumFractionDigits: 0 }) : '—';
const pct = (x: number): string => (Number.isFinite(x) ? `${Math.round(x * 100)}%` : '—');

/** Threshold for a "rare" step — shared by the summary and the precision top-up; lives in precision.ts */
export { HEADLINE_WAIT_MIN_OBS };

export interface HeadlineLine {
  key: 'bottleneck' | 'longest-wait' | 'why-wait' | 'lead' | 'output' | 'losses' | 'scarce' | 'loops' | 'main';
  label: string;
  value: string;
  note?: string;
  zone?: 'red' | 'warn' | 'ok';
}

export interface HeadlineInput {
  perStation: ReadonlyArray<{
    id: string; rho: number; wq: number; rhoUndefined?: string;
    /** queue area and its causes — for the "why they wait" line */
    lq?: number; waitCause?: WaitCause;
    /** served at the step — mean per replication (× `replications` = number of waiting observations) */
    served?: number;
  }>;
  /** number of replications of the run — for the step's observation count (absent — the observation threshold is not applied) */
  replications?: number;
  /**
   * "95 out of 100 — no longer than Y" is the meaning of a quantile of the POOLED sample (the SLO verdict uses
   * it too), not of the mean p95 over replications (`leadP95`). Hence `leadDist`.
   */
  leadDist: { p50: number; p95: number };
  throughput: number;
  /** precision of the main numbers — only stable digits are printed (absent — plain formatting) */
  precision?: { met: boolean; byKey: Record<string, MetricPrecision> };
  /** mean per replication of the run (not a sum) */
  dropped: number;
  abandonedShare: number;
  /** share of entered jobs that died in the dead-letter queue after exhausting retries */
  dlqShare: number;
  /** "nothing to measure on" — the flag travels with the result */
  scarce: { observed: number; perReplication: number; threshold: number } | null;
  /**
   * Transits (mean over replications) — for the "main point" line: waiting for a trip (`heldMean` of a batch) and
   * time in transit / with an external party (`inTransitMean`). No field or no transits — no line (output is
   * bit-for-bit unchanged).
   */
  perTransit?: ReadonlyArray<{ id: string; label?: string; inTransitMean: number; heldMean?: number; blockedMean?: number }>;
  /** waiting to be admitted from outside (the "hold release" rule) — mean count per source */
  perHold?: ReadonlyArray<{ source: string; heldMean: number }>;
}

/**
 * Loops: returns for rework (back edges of the traversal; retries of an attempt are separate) and the pass
 * multiplier of each return (null — the formula does not apply; then `refusal` says why).
 */
export interface LoopInfo {
  edges: ReadonlyArray<{ from: string; to: string; prob: number; self: boolean; retry: boolean }>;
  /** pass multiplier of the target step (all its returns together); null — the formula does not apply */
  times: ReadonlyMap<string, number | null>;
  refusal: string | null;
}

/**
 * "Why they wait": shares of causes in all the waiting (weight — the queue area of the step); null — no causes
 * (not measured). `asset` — "people are free, waiting for a place/device" (shared resource `needs`); the field
 * exists only if the network has a step with `needs` (otherwise the output of models without `needs` is
 * bit-for-bit unchanged). Σ of the five shares = total.
 */
export interface WaitSums { offShift: number; busy: number; blocked: number; other: number; asset?: number; total: number }

/** Sums of waiting causes over all steps (weight — queue area Lq); null — causes were not measured. `ops explain` shows the same numbers. */
export function waitSums(perStation: HeadlineInput['perStation']): WaitSums | null {
  let total = 0; let off = 0; let busy = 0; let blocked = 0; let other = 0; let asset = 0; let hasAsset = false;
  for (const s of perStation) {
    const w = s.lq;
    if (s.waitCause === undefined || w === undefined || !(w > 0)) continue;
    total += w; off += w * s.waitCause.offShift; busy += w * s.waitCause.busy; blocked += w * s.waitCause.blocked; other += w * s.waitCause.other;
    if (s.waitCause.asset !== undefined) { hasAsset = true; asset += w * s.waitCause.asset; }
  }
  return total > 0 ? { offShift: off, busy, blocked, other, ...(hasAsset ? { asset } : {}), total } : null;
}

export function whyWait(perStation: HeadlineInput['perStation']): HeadlineLine | null {
  const sums = waitSums(perStation);
  if (sums === null) return null;
  const { total, offShift: off, busy, blocked, other, asset } = sums;
  const p = (x: number): string => `${Math.round((x / total) * 100)}%`;
  if (off / total >= 0.5) {
    return { key: 'why-wait', label: 'Почему ждут', value: `никого нет в смене — ${p(off)} всего ожидания`,
      note: 'ждут не из-за нагрузки: людей хватает, но не в те часы — смотрите смены и присутствие', zone: 'red' };
  }
  if (busy / total >= 0.5) {
    return { key: 'why-wait', label: 'Почему ждут', value: `все заняты — ${p(busy)} всего ожидания`, note: 'не хватает рук в рабочие часы', zone: 'warn' };
  }
  if (blocked / total >= 0.5) {
    return { key: 'why-wait', label: 'Почему ждут', value: `готовое некуда отдать — ${p(blocked)} всего ожидания`, note: 'следующий шаг не принимает', zone: 'warn' };
  }
  // people are free but there is no place/device — the remedy is not hiring but resource capacity (room, lift, desk)
  if (asset !== undefined && asset / total >= 0.5) {
    return { key: 'why-wait', label: 'Почему ждут', value: `ждут место или прибор — ${p(asset)} всего ожидания`,
      note: 'люди свободны, не хватает совместного ресурса (кабинет, подъёмник, стол) — смотрите ресурсы, а не найм', zone: 'warn' };
  }
  return { key: 'why-wait', label: 'Почему ждут', value: `нет в смене ${p(off)}, заняты ${p(busy)}, блокировка ${p(blocked)}${asset !== undefined ? `, ждут место ${p(asset)}` : ''}, прочее ${p(other)}` };
}

/* ── the "main point" line — where a job's time goes, wherever it is spent ── */

/** Label of a transit for the "main point" line: the external party from the passport, otherwise the label or id. */
export interface HeadlineTransit { id: string; label?: string; external?: { party: string } }

/**
 * A part of the waiting and travel time. `count` — the mean NUMBER of jobs in this state over the window (area:
 * Lq of a step's queue by cause, `heldMean` waiting for a trip, `inTransitMean` in transit, `blockedMean` arrived
 * but not accepted by the next node, `perHold.heldMean` waiting to be admitted) — one scale, the parts do not
 * overlap (balance.ts: transit = in transit + waiting for a trip + not accepted); `perJob` — count ÷ output
 * throughput (Little's law): on average per DEPARTED job, not per job that passed this part (null — no
 * throughput). Work at the steps is not included.
 */
export interface TimeShare {
  kind: 'queue' | 'trip' | 'road' | 'blocked' | 'hold';
  /** for a queue — the cause (offShift | busy | blocked | asset | other | all), for a transit — the transit id */
  id: string;
  label: string;
  count: number;
  share: number;
  perJob: number | null;
}

const QUEUE_LABEL: Record<string, string> = {
  offShift: 'очереди шагов: никого нет в смене', busy: 'очереди шагов: все заняты', blocked: 'очереди шагов: готовое некуда отдать',
  asset: 'очереди шагов: ждут место или прибор', other: 'очереди шагов: прочее', all: 'очереди шагов',
};

/**
 * Shares of the waiting and travel time — step queues (by cause, as in "why they wait"), waiting for a trip and
 * time on transits — on one scale (mean number of jobs). null — the network has no transits (for such models the
 * "main point" line is not added and the output is unchanged) or there is nothing to wait for.
 */
export function timeShares(r: HeadlineInput, net: { transits?: ReadonlyArray<HeadlineTransit> }): { total: number; parts: TimeShare[] } | null {
  const tr = r.perTransit ?? [];
  if (tr.length === 0 || (net.transits ?? []).length === 0) return null;
  const raw: Array<Omit<TimeShare, 'share' | 'perJob'>> = [];
  const sums = waitSums(r.perStation);
  if (sums !== null) {
    for (const k of ['offShift', 'busy', 'blocked', 'asset', 'other'] as const) {
      const v = sums[k];
      if (v !== undefined && v > 0) raw.push({ kind: 'queue', id: k, label: QUEUE_LABEL[k]!, count: v });
    }
  } else {
    const lq = r.perStation.reduce((a, s) => a + (s.lq !== undefined && s.lq > 0 ? s.lq : 0), 0);
    if (lq > 0) raw.push({ kind: 'queue', id: 'all', label: QUEUE_LABEL['all']!, count: lq });
  }
  for (const t of tr) {
    const cfg = (net.transits ?? []).find((x) => x.id === t.id);
    const name = cfg?.external?.party?.trim() || t.label?.trim() || cfg?.label?.trim() || t.id;
    if (t.heldMean !== undefined && Number.isFinite(t.heldMean) && t.heldMean > 0) raw.push({ kind: 'trip', id: t.id, label: `ждут рейса «${name}»`, count: t.heldMean });
    if (Number.isFinite(t.inTransitMean) && t.inTransitMean > 0) {
      raw.push({ kind: 'road', id: t.id, label: cfg?.external !== undefined ? `у внешнего участника «${name}»` : `в пути «${name}»`, count: t.inTransitMean });
    }
    if (t.blockedMean !== undefined && Number.isFinite(t.blockedMean) && t.blockedMean > 0) raw.push({ kind: 'blocked', id: t.id, label: `доехали, но не приняты после «${name}»`, count: t.blockedMean });
  }
  for (const h of r.perHold ?? []) {
    if (Number.isFinite(h.heldMean) && h.heldMean > 0) raw.push({ kind: 'hold', id: `hold:${h.source}`, label: 'ждут впуска (запуск придержан правилом)', count: h.heldMean });
  }
  const total = raw.reduce((a, x) => a + x.count, 0);
  if (!(total > 0)) return null;
  const parts = raw
    .map((x) => ({ ...x, share: x.count / total, perJob: r.throughput > 0 ? x.count / r.throughput : null }))
    .sort((a, b) => b.count - a.count || (a.id < b.id ? -1 : 1));
  return { total, parts };
}

/**
 * The "main point" line — only when most of the time goes NOT into step queues (a trip, a transit, an external
 * party): the "jam" and "why they wait" lines look only at step queues and would name the wrong cause. Otherwise — null.
 */
export function mainLine(r: HeadlineInput, net: { transits?: ReadonlyArray<HeadlineTransit> }, unit: string): HeadlineLine | null {
  const t = timeShares(r, net);
  if (t === null) return null;
  const top = t.parts[0]!;
  if (top.kind === 'queue') return null;
  const queue = t.parts.filter((p) => p.kind === 'queue').reduce((a, p) => a + p.share, 0);
  const per = top.perJob === null ? '' : ` (≈ ${num(top.perJob)} ${unit} в среднем на вышедшую заявку)`;
  const cure = top.kind === 'trip' ? 'лекарство — расписание и размер рейса, а не люди на шагах'
    : top.kind === 'blocked' ? 'следующий узел не принимает — смотрите его мощность и место, а не дорогу'
      : top.kind === 'hold' ? 'запуск придержан правилом — смотрите правило впуска, а не люди на шагах'
        : 'лекарство — срок дороги или внешнего участника, а не люди на шагах';
  return {
    key: 'main', label: 'Главное', value: `${top.label} — ${pct(top.share)} всего времени ожидания и пути${per}`,
    note: `очереди шагов (строки «Затор», «Почему ждут») — ${pct(queue)} этого времени; ${cure}; доли — средние числа заявок за окно, время — по закону Литтла на вышедшую заявку (работа на шагах не входит)`,
    zone: 'red',
  };
}

export function systemHeadline(
  r: HeadlineInput,
  net: { stations: ReadonlyArray<{ id: string; label?: string }>; costs?: { unitsPerWeek?: number }; transits?: ReadonlyArray<HeadlineTransit> },
  bottleneckId: string | null,
  loops?: LoopInfo,
): { lines: HeadlineLine[]; unitKnown: boolean } {
  const u = timeUnit(net.costs?.unitsPerWeek);
  const name = (id: string): string => {
    const l = net.stations.find((s) => s.id === id)?.label?.trim();
    return l !== undefined && l !== '' ? `«${l}»` : id;
  };
  const lines: HeadlineLine[] = [];
  // digits follow the precision (one number for any seed); without a precision estimate — plain formatting
  const hwOf = (key: string): number | undefined => displayHw(r.precision?.byKey[key], r.precision?.met ?? false, key);
  const sn = (x: number, key: string, digits = 1): string => (r.precision === undefined ? num(x, digits) : stableNum(x, hwOf(key), digits));

  const b = bottleneckId === null ? undefined : r.perStation.find((s) => s.id === bottleneckId);
  if (b !== undefined) {
    const shared = b.rhoUndefined !== undefined || !Number.isFinite(b.rho);
    lines.push({
      key: 'bottleneck', label: 'Затор', value: name(b.id),
      ...(shared ? { note: 'шаг ведут люди общего пула — загрузка в линзе «Люди»' } : { note: `загрузка ${pct(b.rho)}` }),
      zone: !shared && b.rho >= 0.85 ? 'red' : 'warn',
    });
  } else {
    lines.push({ key: 'bottleneck', label: 'Затор', value: 'не выделяется', zone: 'ok' });
  }

  const waiting = r.perStation.filter((s) => Number.isFinite(s.wq) && s.wq > 0);
  if (waiting.length > 0) {
    /*
     * "Longest wait" used to name a step with 3 observations over the whole run (a rare decision by a senior) — a
     * mean over a handful. A step with fewer observations than the threshold is not named as the main one; it
     * goes into the note. No observation count (an old result) or all steps are rare — the plain maximum is used.
     */
    // no observation count gives NaN, and NaN < threshold is false: the step is not "rare"
    const obs = (s: (typeof waiting)[number]): number => (s.served ?? NaN) * (r.replications ?? NaN);
    const thin = (s: (typeof waiting)[number]): boolean => obs(s) < HEADLINE_WAIT_MIN_OBS;
    const top = (xs: typeof waiting) => xs.reduce((a, c) => (c.wq > a.wq ? c : a));
    const solid = waiting.filter((s) => !thin(s));
    const w = solid.length > 0 ? top(solid) : top(waiting);
    const rare = top(waiting);
    const notes = ['в среднем в очереди до начала работы'];
    if (rare !== w) notes.push(`дольше ждут на ${name(rare.id)} (${num(rare.wq)} ${u.short}), но там всего ${num(obs(rare), 0)} наблюдений за прогон — по ним не судим`);
    else if (thin(w)) notes.push(`всего ${num(obs(w), 0)} наблюдений за прогон — число ненадёжно`);
    lines.push({ key: 'longest-wait', label: 'Дольше всего ждут', value: `${name(w.id)} — ${sn(w.wq, `wq:${w.id}`)} ${u.short}`, note: notes.join('; ') });
  } else {
    lines.push({ key: 'longest-wait', label: 'Дольше всего ждут', value: 'очередей нет', zone: 'ok' });
  }

  /*
   * On a private reference case the main finding — "they wait not because people are busy but because nobody is on
   * shift" (91% of the waiting hours) — was not put into words in the summary: it named a "jam" by utilization.
   * The engine already breaks waiting down by cause; here is their sum over all steps, weighted by queue area (Lq).
   */
  const why = whyWait(r.perStation);
  if (why !== null) lines.push(why);

  // the time is over jobs that reached the exit; those who left, rejections and the dead-letter queue are not included — and that is stated
  lines.push({ key: 'lead', label: 'Заявка идёт от входа до выхода', value: `обычно ${sn(r.leadDist.p50, 'leadP50')} ${u.short}`, note: `95 из 100 дошедших — не дольше ${sn(r.leadDist.p95, 'leadP95')} ${u.short}` });
  lines.push({ key: 'output', label: 'Выходит', value: `${sn(r.throughput, 'throughput', 2)} заявки в ${u.known ? u.short : 'ед. времени'}` });

  // loops: returns for rework — by how much they multiply the passes of the target step (explains high utilization).
  // With several returns to one step the multiplier is per TARGET (all its returns together).
  const rework = loops === undefined ? [] : loops.edges.filter((e) => !e.retry);
  if (rework.length > 0) {
    const byTarget = new Map<string, typeof rework>();
    for (const e of rework) byTarget.set(e.to, [...(byTarget.get(e.to) ?? []), e]);
    const part = ([to, es]: [string, typeof rework]): string => {
      // the return share is shown as the user entered it (0.5% is not "1%")
      const what = es.map((e) => (e.self ? `${name(e.from)} переделывает сам ${pctText(e.prob)}` : `${name(e.from)} → ${name(e.to)} ${pctText(e.prob)}`)).join(', ');
      const t = loops?.times.get(to) ?? null;
      return t === null ? what : `${what}: ${name(to)} проходится ×${num(t, 2)}`;
    };
    const groups = [...byTarget.entries()];
    const known = groups.filter(([to]) => (loops?.times.get(to) ?? null) !== null);
    lines.push({
      key: 'loops', label: 'Возвраты на доработку',
      value: groups.slice(0, 3).map(part).join(' · ') + (groups.length > 3 ? ` · ещё ${groups.length - 3}` : ''),
      note: known.length > 0
        ? 'заявка, дошедшая до шага, проходит его в среднем столько раз — во столько же раз выше нагрузка на участок, чем без возвратов'
        : `во сколько раз растут проходы, здесь формулой не посчитать${loops?.refusal ? ` (${loops.refusal})` : ''} — смотрите замер`,
      ...(known.some(([to]) => (loops?.times.get(to) ?? 0) >= 1.5) ? { zone: 'warn' as const } : {}),
    });
  }

  // three loss channels, as in experiment.ts `lostOf`; dropped — mean per replication of the run
  const lost: string[] = [];
  // small loss shares are shown with tenths (0.8% is not "1%")
  if (r.abandonedShare > 0) lost.push(`уходят, не дождавшись: ${pctText(r.abandonedShare)}`);
  if (r.dlqShare > 0) lost.push(`гибнут после повторов: ${pctText(r.dlqShare)}`);
  if (r.dropped > 0) lost.push(`не приняты на вход: ${num(r.dropped)} в среднем за повтор прогона`);
  if (lost.length > 0) lines.push({ key: 'losses', label: 'Теряем', value: lost.join(' · '), zone: 'red' });

  // a trip / transit / external party matters more than step queues — it is said FIRST (after "nothing to measure on")
  const main = mainLine(r, net, u.short);
  if (main !== null) lines.unshift(main);

  // "nothing to measure on" goes into the main lines, not only into the collapsed "Details"
  if (r.scarce !== null) {
    lines.unshift({ key: 'scarce', label: 'Мерить не на чем', value: `дошло ${num(r.scarce.observed, 0)} заявок — ${num(r.scarce.perReplication)} на повтор прогона (порог ${num(r.scarce.threshold, 0)})`, note: 'числа ниже ненадёжны — увеличьте горизонт или число повторов', zone: 'red' });
  }

  return { lines, unitKnown: u.known };
}
