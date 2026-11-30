/**
 * "Empty means empty; list the assumptions": everything the model rests on that nobody has named, measured or
 * confirmed — as one list, in words. Nothing is substituted silently: if a number is there but its origin is not
 * stated, that is visible.
 *
 * Five kinds:
 *   • gap       — "not set": a placeholder number so that the model can run (a new step, the log gave nothing);
 *   • assumed   — "assumed": a number accepted without measurement (as `originOf` sees it: an adjusted
 *                 measurement lands here too);
 *   • draft     — "draft": "from interview" or "measured" without confirmation (one source or none, not a log);
 *   • unmarked  — the number has no mark at all, or cannot be marked (shifts, pool people, profile, transits…);
 *   • default   — a tool rule in place of data: tutorial prices, unset time unit, class service time taken from
 *                 the step, "waits forever", "unbounded queue", customer shift 0.
 * Numbers the model does not read (step headcount under a pool or shifts, λ/cv under a profile, the weight of a
 * class with its own profile) are not listed — marked or not.
 *
 * Transits, class flow by profile, and the numbers of step agents and pool agents are markable numbers.
 *
 * Transition shares and the customer shift are markable numbers too; "from interview"/"measured" without sources
 * is a draft; a class with a number of its own takes the missing ones from the ENTRY step and uses them on all
 * steps; a step's shifts replace its "people" number.
 */
import type { SandboxNet, SandboxStation } from './sandbox.js';
import { sourceRoute } from './sandbox.js';
import { edgePath, liveMarks, markOwnerWord, paramValue, presenceMean, STATION_FIELDS } from './param-marks.js';
import { originOf, tagOf } from './origin.js';
import { DEFAULT_ECONOMICS, trainingPricesNote, type EconomicsSpec } from './economics.js';
import { timeUnit } from './system-headline.js';
import { payroll } from './payroll.js';
import { tr } from '@ops/core';

export type AssumptionKind = 'gap' | 'assumed' | 'draft' | 'unmarked' | 'default';

export interface Assumption {
  kind: AssumptionKind;
  /** who it concerns: a step id, "source" or "*" (the whole model) — for navigating to the step */
  about: string;
  text: string;
}

export const ASSUMPTION_KIND_LABEL: Record<AssumptionKind, string> = {
  gap: 'не задано (заглушка)',
  assumed: 'условно',
  draft: 'черновик — один источник или ни одного',
  unmarked: 'без метки — откуда число, не сказано',
  default: 'правило инструмента вместо данных',
};

const aboutOf = (p: string): string => (p.startsWith('source.') || p.startsWith('class.') ? 'source'
  : p.startsWith('person.') || p === 'costs.unitsPerWeek' ? '*' : p.slice(0, p.indexOf('.')));

/** A number the engine does not read: step headcount under a pool or shifts, arrival λ/cv under an hourly profile. */
export function unreadNumber(net: SandboxNet, p: string): boolean {
  if (net.source.profile !== undefined && (p === 'source.lambda' || p === 'source.cv')) return true;
  // for a class with its own profile the `share` weight has no effect — the profile sets the rate (`class.<id>.lambda`)
  const cs = /^class\.([^.]+)\.share$/.exec(p);
  if (cs !== null && net.source.classes?.find((c) => c.id === cs[1])?.profile !== undefined) return true;
  const st = net.stations.find((s) => `${s.id}.servers` === p);
  return st !== undefined && (st.staffedBy === 'pool' || st.staffing !== undefined);
}

/**
 * Numbers that ARE in the model but that the engine does not read — with the reason. `markablePaths` drops them
 * (marking and sweeping them is pointless), but they must not be passed over in silence: the number sits in the
 * model and looks effective. Order: arrival cv, step headcounts, class shares (as in the model). Arrival λ under
 * a profile is not included: the λ mark describes the profile's scale.
 */
export function unreadPaths(net: SandboxNet): Array<{ path: string; why: string }> {
  const out: Array<{ path: string; why: string }> = [];
  if (net.source.profile !== undefined) out.push({ path: 'source.cv', why: tr('поток на входе задан профилем по часам — разброс cv входа в симуляции не действует', 'the entry flow is set by an hourly profile: the entry cv has no effect in the simulation') });
  for (const st of net.stations) {
    if (st.staffedBy === 'pool') out.push({ path: `${st.id}.servers`, why: tr(`людей шага «${st.label?.trim() || st.id}» задаёт пул (кто из людей умеет шаг) — число servers не действует`, `the people of step "${st.label?.trim() || st.id}" come from the pool (who can do the step): the servers number has no effect`) });
    else if (st.staffing !== undefined) out.push({ path: `${st.id}.servers`, why: tr(`людей шага «${st.label?.trim() || st.id}» задают смены по часам — число servers не действует`, `the people of step "${st.label?.trim() || st.id}" are set by hourly shifts: the servers number has no effect`) });
  }
  for (const c of net.source.classes ?? []) {
    if (c.profile !== undefined) out.push({ path: `class.${c.id}.share`, why: tr(`у типа «${c.id}» свой профиль по часам — интенсивность задаёт профиль, доля share не действует`, `type "${c.id}" has its own hourly profile: the profile sets the rate, the share has no effect`) });
  }
  return out.filter((x) => unreadNumber(net, x.path));
}

/** Paths of numbers the model reads and that can be marked (step, shares, arrivals, customer shift). */
export function markablePaths(net: SandboxNet): string[] {
  const out: string[] = [];
  for (const st of net.stations) {
    for (const f of STATION_FIELDS) out.push(`${st.id}.${f}`);
    const targets = st.out.map((e) => e.to);
    // a single exit is not a number (everything goes there); with two edges to the same target the share path is ambiguous
    if (st.out.length >= 2) for (const to of new Set(targets)) if (targets.filter((t) => t === to).length === 1) out.push(edgePath(st.id, to));
  }
  out.push('source.lambda', 'source.cv');
  if (net.source.appointment !== undefined) out.push('source.lateShift', 'source.lateScale');
  for (const c of net.source.classes ?? []) if (c.appointment !== undefined) out.push(`class.${c.id}.lateShift`, `class.${c.id}.lateScale`);
  // configured rates, class shares and class-specific times, the time unit — numbers whose origin can be stated
  for (const st of net.stations) if (st.rate !== undefined && st.staffedBy !== 'pool') out.push(`${st.id}.rate`);
  for (const r of net.resources ?? []) if (r.rate !== undefined) out.push(`person.${r.id}.rate`);
  // a person's presence within a shift — where the schedule sets it 
  for (const r of net.resources ?? []) if (presenceMean(r.staffing) !== undefined) out.push(`person.${r.id}.presence`);
  for (const c of net.source.classes ?? []) {
    out.push(`class.${c.id}.share`);
    if (c.serviceMean !== undefined) out.push(`class.${c.id}.serviceMean`);
  }
  if (net.costs?.unitsPerWeek !== undefined) out.push('costs.unitsPerWeek');
  // transit — travel time and spread; class with its own profile — class flow (profile mean; the mark describes the scale)
  for (const t of net.transits ?? []) out.push(`${t.id}.meanTime`, `${t.id}.cv`);
  for (const c of net.source.classes ?? []) if (c.profile !== undefined) out.push(`class.${c.id}.lambda`);
  // step agent — speed and rework share always (the defaults 1 and 0 are an assumption too: "the agent makes no
  // mistakes"); escalation — where there is a people step; call price — where set (like a rate); subtasks — in
  // assist mode
  for (const st of net.stations) {
    const a = st.agent;
    if (a === undefined) continue;
    out.push(`${st.id}.agent.speed`, `${st.id}.agent.reworkShare`);
    if (a.escalateTo !== undefined) out.push(`${st.id}.agent.escalateShare`);
    if (a.costPerCall !== undefined) out.push(`${st.id}.agent.costPerCall`);
    if ((a.mode ?? 'replace') === 'assist') {
      for (const u of st.subtasks ?? []) if (u.executor === 'agent' || u.executor === 'either') out.push(`${st.id}.sub.${u.id}.fit`);
    }
  }
  // pool agent — pass outcome and per-step speeds (`skills`); pool people's speeds can be marked
  // (`person.<id>.skill.<step>`) but are not listed as numbers: there are dozens, and the single "pool people" line
  // covers them
  for (const r of net.resources ?? []) {
    if (r.executorType !== 'agent') continue;
    out.push(`person.${r.id}.agent.reworkShare`);
    if (r.agent?.escalateTo !== undefined) out.push(`person.${r.id}.agent.escalateShare`);
    if (r.agent?.costPerCall !== undefined) out.push(`person.${r.id}.agent.costPerCall`);
    for (const s of Object.keys(r.skills)) out.push(`person.${r.id}.skill.${s}`);
  }
  return out.filter((p) => !unreadNumber(net, p));
}

/** The model's assumption list (order: placeholders, assumed, draft, unmarked, tool rules). */
export function assumptionsOf(net: SandboxNet, economics?: EconomicsSpec): Assumption[] {
  const out: Assumption[] = [];
  const names = new Map<string, number>();
  for (const s of net.stations) { const l = s.label?.trim() || s.id; names.set(l, (names.get(l) ?? 0) + 1); }
  // two steps with the same label are told apart by id
  const ownerOf = (p: string): string => {
    const { owner } = markOwnerWord(net, p);
    const id = aboutOf(p);
    return (names.get(owner) ?? 0) > 1 && id !== 'source' ? `${owner} (${id})` : owner;
  };
  const line = (p: string, withValue = true): string => {
    const v = paramValue(net, p);
    return `${ownerOf(p)} — ${markOwnerWord(net, p).word}${withValue && v !== undefined ? tr(` (сейчас ${v})`, ` (now ${v})`) : ''}`;
  };
  const live = liveMarks(net).filter((p) => !unreadNumber(net, p));
  for (const p of live) if (tagOf(net, p) === 'gap') out.push({ kind: 'gap', about: aboutOf(p), text: line(p) });
  for (const p of live) if (tagOf(net, p) === 'assumed') out.push({ kind: 'assumed', about: aboutOf(p), text: line(p) });
  for (const p of live) {
    const t = tagOf(net, p);
    if ((t === 'interview' || t === 'measured') && originOf(net, p).confidence === 'draft') {
      out.push({ kind: 'draft', about: aboutOf(p), text: tr(`${line(p)} — ${t === 'interview' ? 'из интервью' : 'замер'}, не подтверждено`, `${line(p)}: ${t === 'interview' ? 'from an interview' : 'measured'}, not confirmed`) });
    }
  }

  // numbers the model reads but about which nothing is stated (no mark of their own and none from a log);
  // a number from a log without a mark counts as "measured" per originOf (tagOf does not see an unmarked log)
  const silent = markablePaths(net).filter((p) => originOf(net, p).tag === undefined);
  // group by the OWNER of the number (the transition is the same "entry" for all classes, but the classes differ)
  const byOwner = new Map<string, string[]>();
  for (const p of silent) {
    const key = `${aboutOf(p)}|${markOwnerWord(net, p).owner}`;
    byOwner.set(key, [...(byOwner.get(key) ?? []), p]);
  }
  for (const ps of byOwner.values()) {
    out.push({ kind: 'unmarked', about: aboutOf(ps[0]!), text: `${ownerOf(ps[0]!)} — ${ps.map((p) => markOwnerWord(net, p).word).join(', ')}` });
  }
  // numbers that cannot be marked (there is no mark path for them) — named honestly
  const stName = (id: string): string => net.stations.find((s) => s.id === id)?.label?.trim() || id;
  for (const st of net.stations) {
    if (st.staffing !== undefined) out.push({ kind: 'unmarked', about: st.id, text: tr(`${stName(st.id)} — смены (сколько людей по часам): пометить нельзя`, `${stName(st.id)}: shifts (how many people by the hour): cannot be marked`) });
  }
  // accepted assumption "a queue before the shift is normal" (L004 on such a step says "accepted assumption")
  for (const st of net.stations) {
    const why = st.queueUntilShift?.trim();
    if (why !== undefined && why !== '') out.push({ kind: 'assumed', about: st.id, text: tr(`${stName(st.id)} — в часы без людей очередь копится до смены, это норма: ${why}`, `${stName(st.id)}: in hours without people the queue builds up until the shift, this is normal: ${why}`) });
  }
  // presence set in the schedule is a markable number (`person.<id>.presence`); shifts and speeds are not
  const withPresence = (net.resources ?? []).some((r) => presenceMean(r.staffing) !== undefined);
  if ((net.resources ?? []).length > 0) out.push({ kind: 'unmarked', about: '*', text: tr(`люди пула (${net.resources!.length}): ${withPresence ? 'смены (часы) — пометить нельзя; присутствие в смене — число «person.<id>.presence»' : 'смены, присутствие — пометить нельзя'}; скорости по шагам — число «person.<id>.skill.<шаг>»`, `pool people (${net.resources!.length}): ${withPresence ? 'shifts (hours) cannot be marked; shift presence is the number "person.<id>.presence"' : 'shifts and presence cannot be marked'}; speeds by step are the number "person.<id>.skill.<step>"`) });
  if (net.source.profile !== undefined) out.push({ kind: 'unmarked', about: 'source', text: tr(`вход — поток по часам (профиль): пометить нельзя${net.params?.['source.lambda'] !== undefined ? ' (метка λ — о масштабе профиля)' : ''}`, `entry: hourly flow (profile): cannot be marked${net.params?.['source.lambda'] !== undefined ? ' (the λ mark is about the profile scale)' : ''}`) });
  const appts = [...(net.source.appointment !== undefined ? [tr('вход', 'entry')] : []), ...(net.source.classes ?? []).filter((c) => c.appointment !== undefined).map((c) => tr(`тип «${c.id}»`, `type "${c.id}"`))];
  if (appts.length > 0) out.push({ kind: 'unmarked', about: 'source', text: tr(`опоздание клиента к записи (${appts.join(', ')}): распределение пометить нельзя`, `client lateness to the appointment (${appts.join(', ')}): the distribution cannot be marked`) });

  // tool rules in place of data
  if (economics !== undefined) {
    const prices = trainingPricesNote(economics);
    if (prices !== null) out.push({ kind: 'default', about: '*', text: prices });
    // payroll: whoever has no rate is costed at the tutorial "server price"; on-call duty is unpaid
    const pay = payroll(net, 1, economics.costPerServer);
    const training = economics.costPerServer === DEFAULT_ECONOMICS.costPerServer;
    if (pay.unknownRates > 0) out.push({ kind: 'default', about: '*', text: tr(`ставка не задана у ${pay.unknownRates} из ${pay.lines.length} (шаги со своими людьми и люди пула) — ФОТ по ${training ? 'учебной ' : 'общей '}цене прибора ${economics.costPerServer}`, `no rate for ${pay.unknownRates} of ${pay.lines.length} (steps with their own people and pool people): payroll at the ${training ? 'tutorial ' : 'common '}server price ${economics.costPerServer}`) });
    if (pay.externalSkipped.length > 0) out.push({ kind: 'default', about: '*', text: tr(`внешние исполнители (${pay.externalSkipped.join(', ')}) в ФОТ не входят — их цена в договоре, в деньгах модели её нет`, `external performers (${pay.externalSkipped.join(', ')}) are not in the payroll: their price is in the contract, the model money does not have it`) });
    if (pay.onCallUnpaid) out.push({ kind: 'default', about: '*', text: tr('дежурство «по звонку» в ФОТ не входит — если его оплачивают, ФОТ занижен', 'on-call duty is not in the payroll; if it is paid, the payroll is understated') });
  }
  if (!timeUnit(net.costs?.unitsPerWeek).known) {
    out.push({ kind: 'default', about: '*', text: tr('единица времени не задана — время везде в «ед. времени» (час? минута?), ставки в час к ним не привязать', 'the time unit is not set: time is in "time units" everywhere (hour? minute?), hourly rates cannot be tied to them') });
  }
  // engine (toNetworkCfg): a class with no numbers of its own uses EACH step's numbers; a class with at least one
  // number of its own has a single service time ON ALL steps, the missing parts taken from the entry step (1 if
  // there is none)
  const entryId = sourceRoute(net);
  const entry = net.stations.find((s) => s.id === entryId);
  for (const c of net.source.classes ?? []) {
    if (c.serviceMean === undefined && c.serviceCv === undefined) {
      out.push({ kind: 'default', about: 'source', text: tr(`тип заявок «${c.id}»: время и разброс — как у каждого шага (своих нет)`, `item type "${c.id}": time and spread as at each step (none of its own)`) });
      continue;
    }
    const from = entry !== undefined ? tr(`входного шага «${stName(entry.id)}»`, `the entry step "${stName(entry.id)}"`) : tr('по умолчанию (входного шага нет)', 'the default (no entry step)');
    const miss = [c.serviceMean === undefined ? `${tr('время', 'time')} ${entry?.serviceMean ?? 1}` : null, c.serviceCv === undefined ? `${tr('разброс', 'spread')} ${entry?.serviceCv ?? 1}` : null].filter((x): x is string => x !== null);
    // the shape of such a service time is the entry step's, and it applies on ALL steps; steps with another shape are named
    const shapeWord = (sh: SandboxStation['shape']): string => (sh === 'gamma' ? tr('«как в калькуляторах очередей»', '"as in queue calculators"') : sh === 'lognormal' ? tr('«длинный хвост»', '"long tail"') : sh === 'weibull' ? tr('«Вейбулл»', '"Weibull"') : sh === 'quantiles' ? tr('«по квантилям журнала»', '"by journal quantiles"') : tr('«не выбрана»', '"not chosen"'));
    const otherShape = net.stations.filter((s) => s.id !== entry?.id && s.shape !== entry?.shape).map((s) => stName(s.id));
    const shapeNote = otherShape.length > 0 ? tr(`; форма разброса — ${shapeWord(entry?.shape)} с входного шага, в том числе у шагов с другой формой (${otherShape.join(', ')})`, `; the spread shape is ${shapeWord(entry?.shape)} from the entry step, also at steps with another shape (${otherShape.join(', ')})`) : '';
    out.push({ kind: 'default', about: 'source', text: tr(`тип заявок «${c.id}»: одно обслуживание на ВСЕХ шагах${miss.length > 0 ? `; ${miss.join(' и ')} — с ${from}` : ''}${shapeNote}`, `item type "${c.id}": one service on ALL steps${miss.length > 0 ? `; ${miss.join(' and ')} from ${from}` : ''}${shapeNote}`) });
  }
  if (net.source.patienceMean === undefined && !net.stations.some((s) => (s.patienceMean ?? 0) > 0)) out.push({ kind: 'default', about: 'source', text: tr('терпение не задано — клиент ждёт сколько угодно, никто не уходит из очереди', 'patience is not set: a client waits as long as needed, nobody leaves the queue') });
  // the spread shape is a modelling choice, not data; the default is lognormal, and it diverges from Erlang
  const noShape = [
    ...(net.source.profile === undefined && net.source.cv > 0 && net.source.shape === undefined ? [tr('вход', 'entry')] : []),
    ...net.stations.filter((s) => s.serviceCv > 0 && s.shape === undefined).map((s) => stName(s.id)),
    ...(net.transits ?? []).filter((t) => t.cv > 0 && t.shape === undefined).map((t) => t.label?.trim() || t.id),
  ];
  if (noShape.length > 0) {
    out.push({ kind: 'default', about: '*', text: tr(`форма разброса не выбрана (${noShape.length}: ${noShape.slice(0, 4).join(', ')}${noShape.length > 4 ? '…' : ''}) — длинный хвост (логнормаль); калькуляторы очередей (Эрланг) считают иначе: ожидание в очереди расходится на 5–25% (больше при большом разбросе)`, `the spread shape is not chosen (${noShape.length}: ${noShape.slice(0, 4).join(', ')}${noShape.length > 4 ? '…' : ''}): long tail (lognormal); queue calculators (Erlang) count otherwise: the queue wait differs by 5–25% (more with a large spread)`) });
  }
  const unbounded = net.stations.filter((s) => s.inputCap === undefined);
  if (unbounded.length > 0) out.push({ kind: 'default', about: '*', text: tr(`очередь без предела у ${unbounded.length} из ${net.stations.length} шагов — места в очереди не задано`, `an unbounded queue at ${unbounded.length} of ${net.stations.length} steps: queue places are not set`) });
  return out;
}

/** Counts by kind. */
export function assumptionCounts(list: readonly Assumption[]): Record<AssumptionKind, number> {
  const out: Record<AssumptionKind, number> = { gap: 0, assumed: 0, draft: 0, unmarked: 0, default: 0 };
  for (const a of list) out[a.kind]++;
  return out;
}
