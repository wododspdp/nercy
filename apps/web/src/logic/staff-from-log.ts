/**
 * PEOPLE from the log: who works on how many directions, how many jobs they
 * hold at once and how fast they work.
 *
 * Why a separate module. The model used to describe stations only: "3 servers".
 * Real operations look different — one employee covers several directions,
 * runs five conversations at once and works at different speeds at different
 * stages. Before changing the ENGINE, one has to measure how far the station
 * model diverges from this on the user's own data.
 *
 * Three rules that are followed literally here:
 *
 * 1. **Occupancy is two different numbers.** The union of intervals (share of
 *    time when the person is busy with anything) and the sum of durations (may
 *    exceed the window). The sum presented as "load" gives 340% and looks like a
 *    calculation error; the union presented alone hides multitasking entirely.
 *    Their RATIO is the mean number of jobs in hand — the fairest measure of
 *    parallelism.
 *
 * 2. **Observed (end − start) under multitasking is NOT working time.** It is
 *    the same defect that forbids presenting W as τ, only at the level of a
 *    person: if a manager runs three conversations in parallel, the "handling
 *    time" of each is inflated by divided attention. So everyone who works in
 *    parallel gets a diagnosis instead of a silent figure.
 *
 * 3. **This is not an employee ranking.** Speed is confounded with load, task
 *    mix and multitasking. The module returns numbers with caveats; no HR
 *    conclusions may be drawn from them, and that is said on screen, not just in
 *    a comment.
 */
import { estimateServiceTime, checkThinData, type Estimate, type DiagnosisLevel } from '@ops/analytic';
import type { LogRecord } from './import-log.js';

/** Person-level diagnoses. Same shape as `Diagnosis` from analytic — the codes there are about statistics, here about people. */
export interface StaffDiagnosis {
  code: 'multitask-mixed' | 'partial-window' | 'partial-measured' | 'censored'
    | 'clipped' | 'inverted' | 'name-variants' | 'thin' | 'no-service';
  level: DiagnosisLevel;
  message: string;
  /** the number the verdict rests on — so there is something to argue with */
  detail: number;
}

export interface StaffNodeSkill {
  node: string;
  /** how many jobs of this node the person handled */
  handled: number;
  /**
   * How many of them have a known duration. Telling "the log has no handling
   * time" from "there is only one observation" is mandatory: a live check showed
   * "no duration" on screen where there was one — the panel lied about ITS OWN data.
   */
  withDuration: number;
  /** τ for the (person, node) pair; present only where the log gives a duration */
  serviceMean?: Estimate;
  /**
   * Ratio of the person's τ to the node's mean τ over the other workers.
   * < 1 — faster than average. The value is confounded with task mix and
   * multitasking, so it comes with diagnoses, not on its own.
   */
  relSpeed?: number;
  /**
   * The comparison base (the node's mean τ) includes people who worked in
   * parallel — so it is INFLATED, and "×0.57" means not "this one is twice as
   * fast" but "the others ran three conversations at once". Without this flag
   * the number looks like an assessment of the person although it is a property
   * of the measurement.
   */
  baseMixed?: boolean;
}

export interface StaffMember {
  id: string;
  /** total jobs in the log attributed to this person */
  handled: number;
  /** directions in descending order of volume */
  nodes: StaffNodeSkill[];
  /** first start … last end: when the person was present at all */
  active: { from: number; to: number };
  /** maximum number of simultaneously open jobs */
  maxConcurrent: number;
  /** mean number of open jobs OVER BUSY time = sum / union */
  meanConcurrentBusy: number;
  /** share of the window when busy with anything (union of intervals) */
  busyShare: number;
  /** sum of durations / window. May be > 1 — that is exactly parallel work */
  workloadShare: number;
  /** share of BUSY time when ≥ 2 jobs are open */
  multitaskShare: number;
  /** how many times a job was taken while another was already open */
  interleavedStarts: number;
  /** jobs with a known work interval (everything above is computed from them) */
  intervals: number;
  /** of those, started and not closed: the end is extended to the end of the window, not measured */
  openTickets: number;
  diagnoses: StaffDiagnosis[];
}

export interface StaffStats {
  window: { from: number; to: number };
  members: StaffMember[];
  /** records without a worker — counted, not silently dropped */
  withoutResource: number;
  withResource: number;
  diagnoses: StaffDiagnosis[];
}

/* ────────────────────────── occupancy ────────────────────────── */

export interface Occupancy {
  /** length of the union of intervals */
  union: number;
  /** length of time when ≥ 2 intervals are open */
  atLeast2: number;
  /** sum of durations (overlaps are double-counted on purpose) */
  sum: number;
  /** maximum number of simultaneous intervals */
  max: number;
  /** how many intervals started while another one was already open */
  interleavedStarts: number;
}

/**
 * Sweep line over work intervals.
 *
 * Convention for coinciding times — as in `observedConcurrency`: at equal
 * timestamps the release comes first, then the seize. Otherwise an instant
 * handover "end of one = start of another" would count an extra worker and an
 * extra "switch" that never happened.
 */
export function occupancy(intervals: ReadonlyArray<{ from: number; to: number }>): Occupancy {
  const events: Array<{ t: number; delta: number }> = [];
  let sum = 0;
  for (const iv of intervals) {
    if (!(iv.to > iv.from)) {
      // a zero or negative interval gives neither time nor concurrency, but it is
      // not a row error either — instant handling does happen
      continue;
    }
    sum += iv.to - iv.from;
    events.push({ t: iv.from, delta: 1 });
    events.push({ t: iv.to, delta: -1 });
  }
  if (events.length === 0) return { union: 0, atLeast2: 0, sum: 0, max: 0, interleavedStarts: 0 };
  events.sort((a, b) => (a.t - b.t) || (a.delta - b.delta));

  let cur = 0;
  let max = 0;
  let union = 0;
  let atLeast2 = 0;
  let interleavedStarts = 0;
  let prev = events[0]!.t;
  for (const e of events) {
    const dt = e.t - prev;
    if (dt > 0) {
      if (cur >= 1) union += dt;
      if (cur >= 2) atLeast2 += dt;
    }
    prev = e.t;
    if (e.delta === 1 && cur >= 1) interleavedStarts++;
    cur += e.delta;
    if (cur > max) max = cur;
  }
  return { union, atLeast2, sum, max, interleavedStarts };
}

/* ────────────────────────── per-person assembly ────────────────────────── */

/**
 * Threshold above which parallel work is declared to distort the handling time.
 * 1.05 = on average the person holds more than one job for more than 5% of the
 * busy time. Below that the correction to τ is smaller than the estimate's own error.
 */
export const MULTITASK_MIX_THRESHOLD = 1.05;

/** Below this share of the window the person is considered only partially present (shift/vacation/dismissal). */
export const PARTIAL_WINDOW_THRESHOLD = 0.7;

/** With fewer observations than this, the relative speed for a (person, node) pair is not shown. */
export const MIN_SKILL_OBSERVATIONS = 5;

export interface StaffOptions {
  window?: { from: number; to: number };
}

export function staffFromLog(records: readonly LogRecord[], opts: StaffOptions = {}): StaffStats {
  // window bounds via a loop: spreading into Math.min throws RangeError on logs from ~120k rows
  let lo = Infinity;
  let hi = -Infinity;
  for (const r of records) {
    if (r.arrival < lo) lo = r.arrival;
    if (r.arrival > hi) hi = r.arrival;
    if (r.end !== undefined) {
      if (r.end < lo) lo = r.end;
      if (r.end > hi) hi = r.end;
    }
  }
  const window = opts.window ?? (records.length > 0 ? { from: lo, to: hi } : { from: 0, to: 0 });
  const windowLen = window.to - window.from;

  /**
   * The person key is the normalised name: otherwise the same name in different
   * case or with a double space would become several employees, each with their
   * own "load". The MOST FREQUENT spelling is displayed, and the merge is reported.
   */
  const byMember = new Map<string, LogRecord[]>();
  const variants = new Map<string, Map<string, number>>();
  let withoutResource = 0;
  for (const r of records) {
    const raw = r.resource;
    if (raw === undefined || raw === '') { withoutResource++; continue; }
    const key = raw.trim().toLowerCase().replace(/\s+/g, ' ');
    const list = byMember.get(key);
    if (list) list.push(r);
    else byMember.set(key, [r]);
    const v = variants.get(key) ?? new Map<string, number>();
    v.set(raw, (v.get(raw) ?? 0) + 1);
    variants.set(key, v);
  }
  /** The most frequent spelling of the name — used as the person's label. */
  const displayName = (key: string): string => {
    const v = variants.get(key);
    if (!v) return key;
    let best = key;
    let bestN = -1;
    for (const [raw, n] of v) if (n > bestN) { best = raw; bestN = n; }
    return best;
  };

  /**
   * The base for relative speed is over the OTHER workers of the node, not all.
   * With "all", the person was compared with themselves: a sole worker got
   * exactly ×1.00 ("exactly the company average") although there was no
   * comparison at all, and a high-volume worker systematically pulled the base
   * towards themselves.
   */
  const nodeServicesByMember = new Map<string, Map<string, number[]>>();
  for (const [key, recs] of byMember) {
    for (const r of recs) {
      if (r.service === undefined) continue;
      const perNode = nodeServicesByMember.get(r.node) ?? new Map<string, number[]>();
      const list = perNode.get(key) ?? [];
      list.push(r.service);
      perNode.set(key, list);
      nodeServicesByMember.set(r.node, perNode);
    }
  }
  /** Mean τ of the node EXCLUDING the person being compared; null — nobody to compare with. */
  const baseWithout = (node: string, exceptKey: string): { mean: number; n: number } | null => {
    const perNode = nodeServicesByMember.get(node);
    if (!perNode) return null;
    let sum = 0;
    let n = 0;
    for (const [key, xs] of perNode) {
      if (key === exceptKey) continue;
      for (const x of xs) { sum += x; n++; }
    }
    return n > 0 ? { mean: sum / n, n } : null;
  };

  /**
   * PASS 1 — everyone's occupancy. Needed before the skills: to say that the
   * comparison base is inflated by multitasking one must first know who worked
   * in parallel. This cannot be done within a single pass — at the first person
   * nothing is known about the others yet.
   */
  interface Pass1 {
    intervals: Array<{ from: number; to: number }>;
    occ: Occupancy;
    /** started and not closed: their end is EXTENDED to the end of the window, not measured */
    openTickets: number;
    /** intervals clipped by the window boundary (fully or partially) */
    clipped: number;
    /** end before start — a broken record, dropped but counted */
    inverted: number;
  }
  const occByMember = new Map<string, Pass1>();
  for (const [key, recs] of byMember) {
    const intervals: Array<{ from: number; to: number }> = [];
    let openTickets = 0;
    let clipped = 0;
    let inverted = 0;
    for (const r of recs) {
      if (r.start === undefined) continue;
      // censored jobs (started and not closed) are busy until the end of the window: dropping
      // them would understate concurrency exactly at the peak
      const rawEnd = r.end ?? window.to;
      if (rawEnd < r.start) { inverted++; continue; }
      if (r.end === undefined) openTickets++;
      /**
       * CLIPPING TO THE WINDOW. Occupancy is divided by the window length, so an
       * unclipped interval gives "200% of the window" — a quantity defined as a
       * share cannot exceed one, and the label becomes false. The window comes
       * from outside (in the panel — from the node estimates; working hours
       * later), and `start` does not contribute to its bounds at all.
       */
      const from = Math.max(r.start, window.from);
      const to = Math.min(rawEnd, window.to);
      if (to <= from) { clipped++; continue; }
      if (from > r.start || to < rawEnd) clipped++;
      intervals.push({ from, to });
    }
    occByMember.set(key, { intervals, occ: occupancy(intervals), openTickets, clipped, inverted });
  }

  /**
   * Who exactly inflates the node's mean τ with their multitasking. Stored BY
   * NAME, because the flag "the base is inflated by colleagues' multitasking"
   * must be true: a sole worker has no colleagues, and blaming them for one's
   * own parallelism is the same lie, only a polite one.
   */
  const mixedByNode = new Map<string, Set<string>>();
  for (const [key, recs] of byMember) {
    const o = occByMember.get(key)!.occ;
    const mean = o.union > 0 ? o.sum / o.union : NaN;
    if (!(Number.isFinite(mean) && mean > MULTITASK_MIX_THRESHOLD)) continue;
    for (const r of recs) {
      if (r.service === undefined) continue;
      const set = mixedByNode.get(r.node) ?? new Set<string>();
      set.add(key);
      mixedByNode.set(r.node, set);
    }
  }

  const members: StaffMember[] = [];
  for (const [key, recs] of byMember) {
    const diagnoses: StaffDiagnosis[] = [];
    const id = displayName(key);

    const { intervals, occ, openTickets, clipped, inverted } = occByMember.get(key)!;

    let activeFrom = Infinity;
    let activeTo = -Infinity;
    for (const iv of intervals) {
      if (iv.from < activeFrom) activeFrom = iv.from;
      if (iv.to > activeTo) activeTo = iv.to;
    }
    const active = intervals.length > 0 ? { from: activeFrom, to: activeTo } : { from: NaN, to: NaN };

    // "no data" is NaN, not 0: a zero in place of a missing measurement reads
    // as "instant/perfect" and is the most dangerous kind of lie
    const meanConcurrentBusy = occ.union > 0 ? occ.sum / occ.union : NaN;
    const busyShare = windowLen > 0 && intervals.length > 0 ? occ.union / windowLen : NaN;
    const workloadShare = windowLen > 0 && intervals.length > 0 ? occ.sum / windowLen : NaN;
    const multitaskShare = occ.union > 0 ? occ.atLeast2 / occ.union : NaN;

    // directions and skills
    const byNode = new Map<string, LogRecord[]>();
    for (const r of recs) {
      const list = byNode.get(r.node);
      if (list) list.push(r);
      else byNode.set(r.node, [r]);
    }
    const nodes: StaffNodeSkill[] = [];
    for (const [node, nrecs] of byNode) {
      const services = nrecs.map((r) => r.service).filter((s): s is number => s !== undefined);
      const skill: StaffNodeSkill = { node, handled: nrecs.length, withDuration: services.length };
      if (services.length >= 2) {
        const est = estimateServiceTime(services);
        skill.serviceMean = est;
        const base = baseWithout(node, key);
        if (base !== null && base.mean > 0 && base.n >= MIN_SKILL_OBSERVATIONS
            && services.length >= MIN_SKILL_OBSERVATIONS) {
          skill.relSpeed = est.value / base.mean;
          const mixed = mixedByNode.get(node);
          // "colleagues" means EXCLUDING the person themselves
          if (mixed && [...mixed].some((k) => k !== key)) skill.baseMixed = true;
        }
        const thin = checkThinData(est, `τ «${id}» на «${node}»`);
        if (thin) diagnoses.push({ code: 'thin', level: thin.level, message: thin.message, detail: thin.detail });
      }
      nodes.push(skill);
    }
    nodes.sort((a, b) => b.handled - a.handled);

    if (Number.isFinite(meanConcurrentBusy) && meanConcurrentBusy > MULTITASK_MIX_THRESHOLD) {
      diagnoses.push({
        code: 'multitask-mixed',
        level: 'warn',
        message:
          `«${id}» держит в руках в среднем ${meanConcurrentBusy.toFixed(2)} дела одновременно ` +
          `(до ${occ.max}). Значит наблюдаемое время обработки — НЕ время работы: в него входит ` +
          `внимание, отданное другим заявкам. Сравнивать скорость людей по этим числам нельзя.`,
        detail: meanConcurrentBusy,
      });
    }
    /**
     * THE MAIN DENOMINATOR: occupancy is computed only from jobs with a measured
     * interval. If there are fewer of them than jobs overall, "1% busy" refers to
     * one job in a hundred — and without this line it reads as "the person is
     * idle". The cause must be named correctly: a hole in the MEASUREMENT, not a
     * vacation.
     */
    const measuredShare = recs.length > 0 ? intervals.length / recs.length : NaN;
    if (intervals.length > 0 && intervals.length < recs.length) {
      diagnoses.push({
        code: 'partial-measured',
        level: 'warn',
        message:
          `Занятость «${id}» посчитана по ${intervals.length} заявкам из ${recs.length}: ` +
          `у остальных нет момента взятия в работу. Это дыра в ДАННЫХ, а не простой человека — ` +
          `сравнивать эту долю с чужой, посчитанной по всем заявкам, нельзя.`,
        detail: measuredShare,
      });
    }
    if (openTickets > 0) {
      diagnoses.push({
        code: 'censored',
        level: 'warn',
        message:
          `У «${id}» ${openTickets} заявок начаты и не закрыты: их конец ДОСТРОЕН до конца окна, ` +
          `а не измерен. Один забытый в CRM тикет делает человека занятым «на 100%» — ` +
          `это свойство лога, а не его работы.`,
        detail: openTickets,
      });
    }
    if (clipped > 0) {
      diagnoses.push({
        code: 'clipped',
        level: 'warn',
        message:
          `У «${id}» ${clipped} интервалов работы выходят за окно наблюдения и обрезаны по нему. ` +
          `Иначе «доля окна» вышла бы за 100% — доля, большая единицы, означала бы, что подпись врёт.`,
        detail: clipped,
      });
    }
    if (inverted > 0) {
      diagnoses.push({
        code: 'inverted',
        level: 'warn',
        message: `У «${id}» ${inverted} записей с концом раньше начала — они выброшены из расчёта, но не молча.`,
        detail: inverted,
      });
    }
    const coverage = windowLen > 0 && intervals.length > 0 ? (active.to - active.from) / windowLen : NaN;
    if (Number.isFinite(coverage) && coverage < PARTIAL_WINDOW_THRESHOLD) {
      diagnoses.push({
        code: 'partial-window',
        level: 'warn',
        message:
          `Активность «${id}» видна лишь в ${(coverage * 100).toFixed(0)}% окна наблюдения ` +
          `(по ${intervals.length} измеренным заявкам из ${recs.length}). Если человека в это время ` +
          `не было (смена, отпуск, приход/уход), делить его занятое время на всё окно нечестно.`,
        detail: coverage,
      });
    }
    if (intervals.length === 0) {
      diagnoses.push({
        code: 'no-service',
        level: 'warn',
        message:
          `У «${id}» в логе нет момента взятия в работу — известно только, что заявки за ним ` +
          `числятся. Ни занятость, ни одновременность по такому логу не считаются.`,
        detail: recs.length,
      });
    }

    members.push({
      id,
      handled: recs.length,
      nodes,
      active,
      maxConcurrent: occ.max,
      meanConcurrentBusy,
      busyShare,
      workloadShare,
      multitaskShare,
      interleavedStarts: occ.interleavedStarts,
      intervals: intervals.length,
      openTickets,
      diagnoses,
    });
  }

  members.sort((a, b) => b.handled - a.handled);

  const diagnoses: StaffDiagnosis[] = [];
  const withResource = records.length - withoutResource;
  if (withoutResource > 0 && records.length > 0) {
    const share = withoutResource / records.length;
    diagnoses.push({
      code: 'thin',
      level: share > 0.1 ? 'warn' : 'ok',
      message:
        `Без исполнителя ${withoutResource} записей из ${records.length} ` +
        `(${(share * 100).toFixed(1)}%). Они не отнесены никому — сваливать их в «неизвестного» ` +
        `нельзя: получился бы сотрудник с чудовищной многозадачностью, которого не существует.`,
      detail: share,
    });
  }
  for (const [key, v] of variants) {
    if (v.size <= 1) continue;
    diagnoses.push({
      code: 'name-variants',
      level: 'warn',
      message:
        `Написания «${[...v.keys()].join('», «')}» сведены к одному человеку («${displayName(key)}»). ` +
        `Если это разные люди — правьте лог: иначе их занятость сложилась в одну.`,
      detail: v.size,
    });
  }

  return { window, members, withoutResource, withResource, diagnoses };
}

/**
 * How many people work on more than one direction — the very lack of
 * standardisation that a station model ("3 servers at a station") cannot
 * express.
 */
export function crossDirectionCount(stats: StaffStats): number {
  return stats.members.filter((m) => m.nodes.length > 1).length;
}
