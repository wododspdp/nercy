/**
 * A DIAGRAM DRAFT FROM A LOG. With an unfamiliar business the hardest step is to understand how the
 * process really works; often the owner does not know it either. The module PROPOSES a diagram from the
 * log, with evidence for every element, and a person accepts or edits it (the topology is never inferred
 * silently: this is a draft with a report, not a quiet replacement of the diagram).
 *
 *  - steps are the log's stages; links are transitions between events of ONE request (by start time),
 *    each with "N requests went this way" and a share; a request's last step → exit;
 *  - rare transitions (share < `minShare`, 1% by default) do not go into the diagram — they are listed in the report;
 *  - the entry is the most frequent first step (a diagram has one entry); other entries are named with shares;
 *  - work time — mean and spread (end − start) per step (mark "measured, log N"); servers — the observed
 *    concurrency (a LOWER bound: idle people are not visible in a log) — mark "assumed";
 *  - then the weekly rhythm, request types and per-class shares — as in `ops log`.
 *  - milestone journals (`ops import --spans`: start restored and equal to the arrival) give the TIME BETWEEN MARKS,
 *    waiting included: such a step's time is marked "assumed" with that wording (an upper bound on work, not
 *    measured service time), its observed concurrency includes the waiting, and the report flags the step `between`.
 */
import type { LogRecord } from './import-log.js';
import { observedConcurrency } from './estimate-from-log.js';
import { applyLogToNet, LOG_MISSING_ON_NET, type WeekClock } from './log-profile.js';
import { startsWithPair, tr } from '@ops/core';
import { MAX_SERVERS, validateSandbox, SANDBOX_SINK, type SandboxNet, type SandboxStation } from './sandbox.js';
import { stampLogMarks, type ParamMark } from './param-marks.js';
import { CV_MIN_N } from './origin.js';
import { cmpCode } from './cmp.js';
import { isSpanRecord } from './event-journal.js';

/** technical entry without work: 16 servers (not derived from the diagram's ceiling — otherwise the draft from a log would change bit for bit) */
const ENTRY_SERVERS = 16;

export interface DiscoverReport {
  /** `between` — the step time is the time between milestone marks (waiting included), not service time */
  steps: Array<{ id: string; visits: number; serviceMean: number; serviceCv: number; servers: number; between?: true }>;
  edges: Array<{ from: string; to: string; n: number; share: number }>;
  rare: Array<{ from: string; to: string; n: number; share: number }>;
  entries: Array<{ node: string; n: number; share: number }>;
  cases: number;
  /** what was done from the log (rhythm, classes, shares) */
  changes: string[];
  assumptions: string[];
  warnings: string[];
  /** diagram validation errors of the draft — shown; the draft is returned anyway */
  errors: string[];
}

const SYS = 'ВСЯ СИСТЕМА';
const visitsWord = (n: number): string => tr(`журнал: ${n} визитов`, `journal: ${n} visits`);
/** technical entry-fork step: no work, distributes requests over the measured entries */
export const ENTRY_ID = 'ВХОД';
/** share of requests with concurrent steps from which the draft warns about parallel work */
export const PARALLEL_WARN_SHARE = 0.05;
/** fewer visits — the sample spread (cv) is unstable: the mark is "assumed", not "measured" (the single threshold lives in origin.ts) */
export { CV_MIN_N };

export function discoverNet(records: readonly LogRecord[], clock: WeekClock, opts: { minShare?: number } = {}): { net: SandboxNet; report: DiscoverReport } {
  const minShare = opts.minShare ?? 0.01;
  if (records.length === 0) throw new Error(tr('журнал пуст — черновик строить не из чего', 'the journal is empty: nothing to build a draft from'));
  if (records.every((r) => r.node === SYS)) throw new Error(tr('в журнале нет колонки этапа (шаг процесса) — без неё схему не восстановить', 'the journal has no stage column (process step): the scheme cannot be restored without it'));
  if (!records.some((r) => r.id !== undefined)) throw new Error(tr('в журнале нет номера заявки — шаги одной заявки не связать, переходы не восстановить', 'the journal has no item number: the steps of one item cannot be linked, transitions cannot be restored'));
  const u = clock.unitSec;

  // requests → sequences of steps by start (or arrival) time
  const byCase = new Map<string, LogRecord[]>();
  records.forEach((r, i) => { const id = r.id ?? `#${i}`; (byCase.get(id) ?? byCase.set(id, []).get(id)!).push(r); });
  const trans = new Map<string, Map<string, number>>();
  const first = new Map<string, number>();
  const caseCls = new Map<string, number>();
  const overlap = new Map<string, number>(); // "X ∥ Y" → in how many requests the steps ran concurrently
  const bump = (a: string, b: string) => { const m = trans.get(a) ?? new Map<string, number>(); m.set(b, (m.get(b) ?? 0) + 1); trans.set(a, m); };
  // without a "completed" column a request's departure is observed NOWHERE — then the last step counts as completed
  const hasEnd = records.some((r) => r.end !== undefined);
  for (const list of byCase.values()) {
    // a tie on start time used to be resolved by file row order (a phantom cycle B ⇄ C) — now it is deterministic
    const seq = [...list].sort((a, b) => ((a.start ?? a.arrival) - (b.start ?? b.arrival)) || ((a.end ?? Infinity) - (b.end ?? Infinity)) || cmpCode(a.node, b.node));
    first.set(seq[0]!.node, (first.get(seq[0]!.node) ?? 0) + 1);
    const c = seq.find((r) => r.cls !== undefined)?.cls;
    if (c !== undefined) caseCls.set(c, (caseCls.get(c) ?? 0) + 1);
    const seen = new Set<string>();
    for (let k = 0; k < seq.length; k++) {
      // an unfinished last record — the request's departure was not observed
      if (k + 1 === seq.length && (seq[k]!.censored || (hasEnd && seq[k]!.end === undefined))) continue;
      const next = seq[k + 1];
      // the next step started BEFORE the current one ended — this is parallel work, not a chain
      if (next !== undefined && seq[k]!.end !== undefined && (next.start ?? next.arrival) < seq[k]!.end!) {
        const key = [seq[k]!.node, next.node].sort().join(' ∥ ');
        if (!seen.has(key)) { overlap.set(key, (overlap.get(key) ?? 0) + 1); seen.add(key); }
      }
      bump(seq[k]!.node, next !== undefined ? next.node : SANDBOX_SINK);
    }
  }
  const cases = byCase.size;
  const entries = [...first.entries()].map(([node, n]) => ({ node, n, share: n / cases })).sort((a, b) => b.n - a.n);
  const warnings: string[] = [];
  if (!hasEnd) warnings.push(tr('в журнале нет колонки «завершено»: уход заявок не наблюдён — последний шаг каждой заявки считается завершённым, время работы не измерено', 'the journal has no "finished" column: departures are not observed; the last step of each item counts as finished, work time is not measured'));
  // routing all requests through the main entry overstated its load — the technical step "ВХОД" (ENTRY) distributes them by measured shares
  if (entries.length > 1) warnings.push(tr(`входов несколько: ${entries.map((e) => `«${e.node}» ${(e.share * 100).toFixed(0)}%`).join(', ')} — в черновике технический шаг «${ENTRY_ID}» без работы раздаёт заявки по этим долям`, `several entries: ${entries.map((e) => `"${e.node}" ${(e.share * 100).toFixed(0)}%`).join(', ')}; in the draft a technical step "${ENTRY_ID}" with no work hands items out by these shares`));
  for (const [pair, n] of overlap) {
    if (n / cases >= PARALLEL_WARN_SHARE) warnings.push(tr(`шаги ${pair} идут одновременно в ${(n / cases * 100).toFixed(0)}% заявок — черновик выстроил их цепочкой; если это параллельная работа, сделайте «⑂ параллельно+сборка», иначе время прохода завышено`, `steps ${pair} run at the same time in ${(n / cases * 100).toFixed(0)}% of items; the draft put them in a chain; if this is parallel work, make a "⑂ parallel + join", otherwise lead time is overstated`));
  }

  // steps: work time, spread, observed concurrency
  const nodes = [...new Set(records.map((r) => r.node))];
  const windowEnd = Math.max(...records.map((r) => r.end ?? r.start ?? r.arrival));
  const steps = nodes.map((id) => {
    const rs = records.filter((r) => r.node === id);
    const done = rs.filter((r) => r.start !== undefined && r.end !== undefined);
    const work = done.map((r) => (r.end! - r.start!) / u);
    const mean = work.length > 0 ? work.reduce((a, b) => a + b, 0) / work.length : NaN;
    const sd = work.length > 1 ? Math.sqrt(work.reduce((a, b) => a + (b - mean) ** 2, 0) / (work.length - 1)) : NaN;
    // unfinished records used to count as busy until the end of the window ("399 concurrent") — only finished ones count
    const conc = observedConcurrency(done, windowEnd);
    if (conc > MAX_SERVERS) warnings.push(tr(`шаг «${id}»: одновременно до ${conc} дел — больше предела схемы ${MAX_SERVERS}; поставлено ${MAX_SERVERS}, проверьте (возможна многозадачность)`, `step "${id}": up to ${conc} jobs at once, above the scheme limit ${MAX_SERVERS}; ${MAX_SERVERS} is set, check it (multitasking is possible)`));
    const spanN = done.filter(isSpanRecord).length;
    return { id, visits: rs.length, serviceMean: mean, serviceCv: mean > 0 && Number.isFinite(sd) ? sd / mean : 1, servers: Math.min(MAX_SERVERS, Math.max(1, conc)), workN: work.length, spanN };
  });
  const spanSteps = steps.filter((s) => s.spanN > 0);
  if (spanSteps.length > 0) warnings.push(tr(`время шагов ${spanSteps.map((s) => `«${s.id}»${s.spanN < s.workN ? ` (${s.spanN} из ${s.workN})` : ''}`).join(', ')} — время между отметками (журнал отметок, --spans): ожидание включено, это не чистое время работы, а его верхняя граница; одновременность по нему завышена`, `the times of steps ${spanSteps.map((s) => `"${s.id}"${s.spanN < s.workN ? ` (${s.spanN} of ${s.workN})` : ''}`).join(', ')} are times between marks (a milestone journal, --spans): waiting is included, this is not pure work time but its upper bound; concurrency from it is overstated`));
  for (const s of steps) if (!Number.isFinite(s.serviceMean)) warnings.push(tr(`шаг «${s.id}»: в журнале нет начала и конца работы — время работы не измерено (поставлена заглушка 1, помечено «не задано»)`, `step "${s.id}": the journal has no start and end of work; work time is not measured (placeholder 1 set, marked "not set")`));

  // links: share ≥ minShare — into the diagram; rarer ones — as a list
  const edges: DiscoverReport['edges'] = [];
  const rare: DiscoverReport['rare'] = [];
  for (const [from, m] of trans) {
    const total = [...m.values()].reduce((a, b) => a + b, 0);
    for (const [to, n] of m) (n / total >= minShare ? edges : rare).push({ from, to, n, share: n / total });
  }
  edges.sort((a, b) => cmpCode(a.from, b.from) || b.n - a.n);
  rare.sort((a, b) => b.n - a.n);

  const stations: SandboxStation[] = steps.map((s) => {
    const out = edges.filter((e) => e.from === s.id);
    const tot = out.reduce((a, e) => a + e.n, 0);
    return {
      id: s.id,
      serviceMean: Number.isFinite(s.serviceMean) && s.serviceMean > 0 ? Math.round(s.serviceMean * 1e4) / 1e4 : 1,
      serviceCv: Math.round(s.serviceCv * 1e3) / 1e3,
      servers: s.servers,
      // a step with no observed outputs (requests are still in work on it) — routed to the exit, and this is stated
      out: out.length > 0 ? out.map((e) => ({ to: e.to, prob: e.n / tot })) : [{ to: SANDBOX_SINK, prob: 1 }],
    };
  });
  for (const s of stations) if (!edges.some((e) => e.from === s.id)) warnings.push(tr(`у шага «${s.id}» в журнале нет наблюдённых выходов — в черновике он ведёт в выход`, `step "${s.id}" has no observed exits in the journal; in the draft it leads to the exit`));

  if (entries.length > 1) {
    stations.unshift({
      id: ENTRY_ID, label: tr('Вход (технический: без работы)', 'Entry (technical: no work)'), serviceMean: 1e-4, serviceCv: 0, servers: ENTRY_SERVERS,
      out: entries.map((e) => ({ to: e.node, prob: e.n / cases })),
    });
  }
  const params: Record<string, ParamMark> = {};
  for (const s of steps) {
    // time between milestone marks: not service time — "assumed" with the honest wording, never "measured"
    if (s.spanN > 0 && Number.isFinite(s.serviceMean) && s.serviceMean > 0) {
      const between = tr(`журнал отметок: время между отметками, ожидание включено (не чистая работа) — ${s.spanN}${s.spanN < s.workN ? ` из ${s.workN}` : ''} визитов`, `milestone journal: time between marks, waiting included (not pure work), ${s.spanN}${s.spanN < s.workN ? ` of ${s.workN}` : ''} visits`);
      params[`${s.id}.serviceMean`] = { tag: 'assumed', source: between };
      params[`${s.id}.serviceCv`] = { tag: 'assumed', source: tr(`${between}; разброс включает ожидание`, `${between}; the spread includes waiting`) };
      params[`${s.id}.servers`] = { tag: 'assumed', source: tr(`одновременность по времени между отметками ${s.servers} — включает ожидание, людей столько может не быть`, `concurrency from the time between marks ${s.servers}: includes waiting, there may not be that many people`), lo: 1, hi: s.servers };
      continue;
    }
    // not measured — the placeholder 1 is marked "not set" instead of standing there silently
    params[`${s.id}.serviceMean`] = Number.isFinite(s.serviceMean) && s.serviceMean > 0
      ? { tag: 'measured', source: visitsWord(s.workN), sources: [{ kind: 'log', note: visitsWord(s.workN) }] }
      : { tag: 'gap', source: tr('журнал: время работы не измерено', 'journal: work time is not measured') };
    // the spread of a small sample is unstable (cv 1.8…6.5 on samples of 60) — "assumed";
    // with a single record there is no spread at all — placeholder 1, "not set"
    params[`${s.id}.serviceCv`] = !(Number.isFinite(s.serviceMean) && s.serviceMean > 0) || s.workN < 2
      ? { tag: 'gap', source: tr(`журнал: разброс не из чего считать (${s.workN} визит.)`, `journal: nothing to compute the spread from (${s.workN} visits)`) }
      : s.workN >= CV_MIN_N ? { tag: 'measured', source: visitsWord(s.workN), sources: [{ kind: 'log', note: visitsWord(s.workN) }] } : { tag: 'assumed', source: tr(`разброс по ${s.workN} визитам — неустойчив`, `a spread from ${s.workN} visits is unstable`) };
    // without finished records concurrency was not observed — "1" here is a placeholder, not a lower bound
    params[`${s.id}.servers`] = s.workN === 0
      ? { tag: 'gap', source: tr('журнал: нет завершённых записей — сколько людей, не видно', 'journal: no finished records; how many people is not visible') }
      : { tag: 'assumed', source: tr(`наблюдённая одновременность ${s.servers} — оценка снизу`, `observed concurrency ${s.servers}: a lower bound`), lo: s.servers, hi: s.servers + 2 };
  }
  // a request's class comes from its first record with a class; shares are per request (sum = 1), not 1/n
  // ⚠ the initial shares are then overwritten by applyLogToNet (from the requests' first events) — a "1/n" mutation
  // is equivalent; what matters here is the SELECTION of classes: a type that was never first for a request does not
  // go into the diagram (the shares used to sum to more than 1)
  const clsTotal = [...caseCls.values()].reduce((a, b) => a + b, 0);
  const clsIds = [...caseCls.keys()];
  let net: SandboxNet = {
    source: { lambda: 1, cv: 1, route: entries.length > 1 ? ENTRY_ID : entries[0]!.node, ...(clsIds.length > 0 ? { classes: clsIds.map((id) => ({ id, share: caseCls.get(id)! / clsTotal, priority: 1 })) } : {}) },
    stations,
    params,
  };
  // weekly rhythm, class shares and per-class edge shares — by the same path as `ops log`
  const applied = applyLogToNet(net, records, clock);
  net = applied.net;
  // a log does not estimate arrival spread (cv = 1 is a placeholder); with classes the flow goes by class profiles
  // and the overall λ = 1 is a placeholder too
  const srcMarks: Record<string, ParamMark> = { 'source.cv': { tag: 'gap', source: tr('журнал: разброс прихода не оценивается', 'journal: the arrival spread is not estimated') } };
  if (net.source.classes !== undefined && net.source.classes.length > 0) srcMarks['source.lambda'] = { tag: 'gap', source: tr('журнал: поток — по профилям типов заявок, общее число — заглушка', 'journal: the flow is by item type profiles, the total is a placeholder') };
  // a step with a dot in its name or named "source" — the mark's path is ambiguous (the editor cannot remove it) — no mark, with a warning
  const badId = (id: string): boolean => id.includes('.') || id === 'source';
  for (const s of steps) if (badId(s.id)) warnings.push(tr(`шаг «${s.id}»: имя с точкой или «source» — числа шага не помечены; переименуйте шаг`, `step "${s.id}": a name with a dot or "source"; the step numbers are not marked; rename the step`));
  net = { ...net, params: { ...Object.fromEntries(Object.entries(net.params ?? {}).filter(([p]) => !badId(p.slice(0, p.lastIndexOf('.'))))), ...srcMarks } };
  net = stampLogMarks(net);
  const errors = validateSandbox(net).filter((i) => i.severity === 'error').map((i) => `${i.where !== undefined ? `«${i.where}»: ` : ''}${i.text}`);
  const assumptions = [
    ...applied.assumptions,
    tr('черновик: шаги и связи — из переходов внутри заявок; проверьте названия, лишние и недостающие шаги', 'draft: steps and edges come from transitions inside items; check the names, extra and missing steps'),
    tr('приборов на шаге — наблюдённая одновременность, то есть оценка снизу (свободные люди в журнале не видны)', 'servers at a step = observed concurrency, i.e. a lower bound (idle people are not visible in a journal)'),
    tr('люди (кто работал) в черновик не переносятся — пул и смены задаёт человек (или `ops log` для расписаний)', 'people (who worked) are not moved into the draft; a human sets the pool and shifts (or `ops log` for schedules)'),
  ];
  return {
    net,
    report: {
      steps: steps.map(({ workN: _w, spanN, ...s }) => (spanN > 0 ? { ...s, between: true as const } : s)), edges, rare, entries, cases,
      changes: applied.changes, assumptions, warnings: [...warnings, ...applied.warnings.filter((w) => !startsWithPair(w, LOG_MISSING_ON_NET))], errors,
    },
  };
}
