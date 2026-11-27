/**
 * THE ONE place that says where a number of the network came from.
 *
 * The answer used to be assembled from three systems that did not know about each other: the mark of a number (`net.params`:
 * measured / assumed / interview / not set, the range, the source text), the provenance from a log (`net.provenance`: an
 * estimate with an interval) and the variable passports (source kind, date, confidence). Here the first two are merged into
 * one record, and the source format and the confidence rule are the same as for variables (`SourceTag`, `confidenceOf`).
 *
 * Readers (the "go and MEASURE" analysis, the card, the report) ask `originOf` instead of reaching into the stores themselves.
 */
import type { SandboxNet, StationProvenance } from './sandbox.js';
import { sourceRoute } from './sandbox.js';
import { edgePathOf, extraParamOf, lateParamOf, markStale, markedNumber, paramValue, setMark, type ParamMark, type ParamTag } from './param-marks.js';
import type { Confidence, SourceTag } from './vars/types.js';
import { confidenceOf } from './vars/values.js';

/** Numbers of the network that have an origin: λ and cv of the input; time, spread and people of a step. */
export type OriginPath = string;

/** A log estimate that APPLIES to the number in the network (the number was not edited by hand after the import). */
export interface JournalEstimate {
  value: number;
  ci: { lo: number; hi: number };
  n: number;
  /** SE = (hi − lo)/4: the interval is built as θ̂ ± 2·SE (z=2 throughout the project, `stats.confidenceInterval`); NaN — degenerate */
  se: number;
}

export interface NumberOrigin {
  path: OriginPath;
  /** the number in the network; undefined — there is no such path (the step was deleted) */
  value: number | undefined;
  /** the mark; without a mark but with a usable log estimate — "measured" (the log is the measurement) */
  tag: ParamTag | undefined;
  /** sources in the variable-passport format; the log is added automatically */
  sources: SourceTag[];
  /** the older free-text source of the mark — shown but not counted towards confidence: its kind is unknown */
  note?: string;
  lo?: number;
  hi?: number;
  /** the log estimate, if it applies to this number */
  journal?: JournalEstimate;
  /** why there is no log estimate / why it does not apply (for the "go and MEASURE" labels) */
  journalNote?: string;
  decided?: true;
  /** the "from the log" mark refers to the previous number (it was edited) */
  staleNote?: string;
  /** draft → confirmed → decided: the same rule as for variables */
  confidence: Confidence;
}

/**
 * The number in the network is the same as the log estimate (a manual edit breaks the link with the interval). ONE rule for
 * the whole project. `netFromEstimates` puts `sig4(value)` into the network and the raw estimate
 * into the provenance, so exact equality never happens: 1e-3 covers the rounding (≤ 5e-4) and catches a meaningful edit;
 * below 1e-6 a cv is indistinguishable from zero (the `cleanCv` threshold).
 */
export function sameJournalNumber(inNet: number, inEstimate: number): boolean {
  const d = Math.max(Math.abs(inNet), Math.abs(inEstimate));
  return d < 1e-6 || Math.abs(inNet - inEstimate) / d <= 1e-3;
}
const sameNumber = sameJournalNumber;

/**
 * The mark of a number as ALL screens see it (card, report, tornado, calibration, editor). A "measured" number edited
 * after the measurement is already "assumed". Without a mark — undefined (a log estimate without a mark is not added here:
 * "not marked" in the editor stays "not marked").
 */
export function tagOf(net: SandboxNet, path: OriginPath): ParamTag | undefined {
  return net.params?.[path] === undefined ? undefined : originOf(net, path).tag;
}

function seOf(ci: { lo: number; hi: number }): number {
  const half = (ci.hi - ci.lo) / 2;
  // a zero-width interval is degenerate (like `usableCi` in uncertainty.ts), not "measured perfectly"
  return Number.isFinite(half) && half > 0 ? half / 2 : NaN;
}

type Est = { value: number; ci: { lo: number; hi: number }; n: number } | undefined;

function fieldOf(path: OriginPath): { owner: string; field: string } | null {
  // transition shares "S1.to.S2" and the client lag do not reach this point — `journalOf` and `valueAt` handle them earlier
  const m = /^(.+)\.(lambda|cv|serviceMean|serviceCv|servers)$/.exec(path);
  return m === null ? null : { owner: m[1]!, field: m[2]! };
}

/**
 * The log estimate for a number. λ and cv of the input belong to the ENTRY step (that is where the import writes them;
 * "the first station with λ" may be another node). People are not measured by a log (concurrency is a lower bound), so this is not a measurement.
 */
export function journalOf(net: SandboxNet, path: OriginPath, value: number | undefined): { est?: JournalEstimate; note?: string } {
  /*
   * A log does not estimate a transition share with an interval. The log import (`applyLogToNet`) sets edge shares in the
   * network but writes neither n, nor an interval, nor a mark (`net.provenance` has no shares) — there is nothing to call it a log measurement by.
   */
  if (edgePathOf(path) !== null) return { note: 'долю перехода журнал не оценивает (импорт ставит доли без числа заявок и интервала): назови источник руками' };
  // a log does not estimate the client lag/stretch of scheduled arrivals — calibration fits them to the lateness against the plan
  if (lateParamOf(path) !== null) return { note: 'сдвиг клиента (приход по записи) журнал не оценивает: его дают замер опоздания к плану и калибровка (цели lag.*) — назови источник руками' };
  const prov = net.provenance;
  if (prov === undefined) return { note: 'у сети нет журнала' };
  const f = fieldOf(path);
  if (f === null) return { note: 'это число журнал не оценивает' };
  const byId = (id: string): StationProvenance | undefined => prov.stations.find((s) => s.id === id);
  let raw: Est;
  let where: string;
  if (f.owner === 'source') {
    const entry = sourceRoute(net);
    const st = byId(entry);
    if (st === undefined) return { note: `входной шаг ${entry} в журнале не встречался: число ДОПУЩЕНО, а не измерено` };
    raw = f.field === 'lambda' ? st.lambda : f.field === 'cv' ? st.arrivalCv : undefined;
    where = `входной шаг ${entry}`;
  } else {
    const st = byId(f.owner);
    if (st === undefined) return { note: `шаг ${f.owner} в журнале не встречался: число ДОПУЩЕНО, а не измерено` };
    if (f.field === 'servers') return { note: 'людей журнал не меряет (одновременность — оценка снизу): число назначается' };
    raw = f.field === 'serviceMean' ? st.serviceMean : f.field === 'serviceCv' ? st.serviceCv : undefined;
    where = `шаг ${f.owner}`;
  }
  if (raw === undefined) return { note: `${where}: журнал это число не оценил` };
  // the number was edited by hand — the measurement interval no longer applies to it
  if (value === undefined || !sameNumber(value, raw.value)) {
    return { note: `число правлено после импорта (в сети ${value ?? '—'}, в журнале ${raw.value}): интервал журнала к нему не относится` };
  }
  return { est: { value: raw.value, ci: { lo: raw.ci.lo, hi: raw.ci.hi }, n: raw.n, se: seOf(raw.ci) } };
}

function valueAt(net: SandboxNet, path: OriginPath): number | undefined {
  // an edge share — the same read as for marks (no edge, or several edges to that target — undefined)
  if (edgePathOf(path) !== null) return paramValue(net, path);
  // the client lag — the same read as for marks (no field — 0 / 1; no scheduled arrivals — undefined)
  if (lateParamOf(path) !== null) return paramValue(net, path);
  // a road, a class flow, agent numbers, a speed in the pool — the same read as for marks
  if (extraParamOf(path) !== null) return paramValue(net, path);
  const f = fieldOf(path);
  if (f === null) return undefined;
  if (f.owner === 'source') return f.field === 'lambda' || f.field === 'cv' ? (net.source as unknown as Record<string, number>)[f.field] : undefined;
  const st = net.stations.find((s) => s.id === f.owner);
  return st === undefined ? undefined : (st as unknown as Record<string, number>)[f.field];
}

/**
 * The log import writes the mark "measured · log" on every number the log estimated and the estimate applies to —
 * in the editor it shows as a measurement, not as "not marked". It does not touch an existing mark; the measured number (`at`)
 * is set by `setMark`.
 */
export function markJournalNumbers(net: SandboxNet): SandboxNet {
  const paths = ['source.lambda', 'source.cv', ...net.stations.flatMap((s) => [`${s.id}.serviceMean`, `${s.id}.serviceCv`])];
  let out = net;
  for (const p of paths) {
    if (out.params?.[p] !== undefined) continue;
    const j = journalOf(out, p, valueAt(out, p));
    if (j.est === undefined) continue;
    const weak = weakJournal(p, j.est);
    out = setMark(out, p, weak === null
      ? { tag: 'measured', sources: [{ kind: 'log', note: `журнал: n=${j.est.n}` }] }
      : { tag: 'assumed', source: weak });
  }
  return out;
}

/** with fewer visits the spread (cv) of a sample is unstable: the mark is "assumed", not "measured" (discover uses the same threshold) */
export const CV_MIN_N = 100;

/**
 * A log estimate for which "measured · confirmed" would be untrue: a degenerate interval (n=3
 * identical values), an interval crossing zero (a time/flow could be negative), a spread from a small sample. null — usable.
 */
function weakJournal(path: OriginPath, e: JournalEstimate): string | null {
  if (!Number.isFinite(e.se)) return `журнал: интервал вырожден (n=${e.n}) — точность неизвестна`;
  if (/\.(cv|serviceCv)$/.test(path)) {
    return e.n < CV_MIN_N ? `журнал: разброс по ${e.n} записям — неустойчив (нужно от ${CV_MIN_N})` : null;
  }
  return e.ci.lo > 0 ? null : `журнал: интервал захватывает ноль (n=${e.n}) — выборка мала`;
}

/** Where this number comes from. One function for all screens. */
export function originOf(net: SandboxNet, path: OriginPath): NumberOrigin {
  const value = valueAt(net, path);
  const mark: ParamMark | undefined = net.params?.[path];
  const j = journalOf(net, path, value);
  /*
   * the "from the log" mark was recorded at the number `at`; the number has been edited since — the log says nothing about
   * the NEW number (just as `net.provenance` does after a manual edit). The "log" sources are removed, "measured" → "assumed".
   */
  const stale = markStale(net, path, mark);
  const hadLog = (mark?.sources ?? []).some((s) => s.kind === 'log');
  // "decided" is about the previous number; it does not apply to the edited one (as in dropGaps)
  const decided = mark?.decided === true && !stale;
  // an edited number loses ALL sources — the manual ones too (they are about the previous number), not only the log
  const sources: SourceTag[] = stale ? [] : (mark?.sources ?? []);
  // the mark "assumed" / "not set" — a human or the import has already said "not based on a measurement" (a weak log);
  // the log is not appended automatically and does not raise confidence to "confirmed"
  const notMeasured = mark?.tag === 'assumed' || mark?.tag === 'gap';
  if (j.est !== undefined && !notMeasured && !sources.some((s) => s.kind === 'log')) sources.push({ kind: 'log', note: `журнал: n=${j.est.n}` });
  // "from an interview" stays an interview — but without sources and therefore a "draft"
  const marked: ParamTag | undefined = stale && mark?.tag === 'measured' ? 'assumed' : mark?.tag;
  const was = hadLog ? 'журнала' : mark?.tag === 'measured' ? 'замера' : 'источника';
  const says = hadLog ? 'журнал о нём не говорит' : mark?.tag === 'measured' ? 'замер о нём не говорит' : 'источники о нём не говорят';
  const tag: ParamTag | undefined = marked ?? (j.est !== undefined ? 'measured' : undefined);
  return {
    path,
    value,
    tag,
    sources,
    // the text "log: N visits" on an edited number is about the previous number and is not shown
    ...(mark?.source !== undefined && !(stale && hadLog) ? { note: mark.source } : {}),
    ...(mark?.lo !== undefined ? { lo: mark.lo } : {}),
    ...(mark?.hi !== undefined ? { hi: mark.hi } : {}),
    ...(j.est !== undefined ? { journal: j.est } : {}),
    ...(j.note !== undefined ? { journalNote: j.note } : {}),
    ...(decided ? { decided: true as const } : {}),
    // "was / now" — in the same units as `at` (with a λ(t) profile — the profile mean)
    ...(stale ? { staleNote: `число правлено после ${was} (было ${mark!.at}, стало ${markedNumber(net, path) ?? '—'}): ${says}` } : {}),
    // "not set" is a placeholder: it is never confirmed, however many sources are named
    confidence: tag === 'gap' ? 'draft' : confidenceOf(sources, decided),
  };
}
