/**
 * Detectors of the indirect signs of breakage P1–P12 (docs/method/signals.md). Pure functions: data in, card drafts
 * out; no files, no clock, no randomness. Thresholds come from `params.ts`. Texts follow the current language (tr).
 *
 * Implemented in Э1: P1, P7 (automation_map), P2, P5, P6 (intake evidence), P11 (manual_map, intake as support).
 * The rest are skeletons: "no data" when an input they need is absent, "skeleton" when it is there.
 */
import { tr } from '@ops/core';
import type { EvidenceDoc, EvidenceItem } from '../intake.js';
import { DEFAULT_PARAMS, type SignalParams } from './params.js';
import {
  ACCOUNT_SERVICE, ACCOUNT_UNKNOWN,
  type Automation, type CardDraft, type DataKind, type DetectorResult, type Evidence, type ManualEntry, type Severity, type SignalCode, type SignalInput,
} from './types.js';

const q = (s: string): string => tr(`«${s}»`, `"${s}"`);
const pct = (x: number): string => `${Math.round(x * 100)} %`;
const nameOf = (a: Automation): string => a.title !== undefined && a.title.trim() !== '' ? a.title : a.id;
const live = (a: Automation): boolean => a.status !== 'disabled';
const isPersonAccount = (acc: string): boolean => acc !== ACCOUNT_SERVICE && acc !== ACCOUNT_UNKNOWN;
const owner = (): string => tr('руководитель', 'the owner');
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const uniq = <T>(xs: readonly T[]): T[] => [...new Set(xs)];

function missingOf(input: SignalInput, needs: readonly DataKind[]): DataKind[] {
  return needs.filter((n) => (n === 'scan' ? input.scan === undefined : n === 'trace' ? input.trace === undefined : n === 'intake' ? (input.intake ?? []).length === 0 : true));
}

const card = (signal: SignalCode, subject: string, severity: Severity, c: Omit<CardDraft, 'signal' | 'subject' | 'severity' | 'status' | 'level'> & { level?: CardDraft['level'] }): CardDraft =>
  ({ signal, subject, title: c.title, severity, where: c.where, evidence: c.evidence, breaks: c.breaks, ask: c.ask, verify_fix: c.verify_fix, status: 'open', level: c.level ?? 'trace', ...(c.metrics !== undefined ? { metrics: c.metrics } : {}), ...(c.note !== undefined ? { note: c.note } : {}) });

/* ── P1: a single recipient of alarms ─────────────────────────────────── */

export function detectP1(input: SignalInput, p: SignalParams['P1']): DetectorResult {
  const miss = missingOf(input, ['scan']);
  if (miss.length > 0) return { status: 'no_data', missing: miss };
  const cards: CardDraft[] = [];
  for (const a of input.scan!.automations) {
    if (!live(a)) continue;
    const persons = uniq(a.notifies.filter((r) => r.kind === 'person').map((r) => r.id));
    const chats = uniq(a.notifies.filter((r) => r.kind === 'chat').map((r) => r.id));
    const unknown = uniq(a.notifies.filter((r) => r.kind === 'unknown').map((r) => r.id));
    if (chats.length > 0 || persons.length > p.maxPersons) continue;
    const n = nameOf(a);
    const onlyUnknown = persons.length === 0 && unknown.length > 0;
    const severity: Severity = onlyUnknown ? 'low' : a.kind === 'watch' ? 'high' : 'medium';
    const who = persons.join(', ');
    const fact = persons.length > 0
      ? tr(`получатели сигналов: ${who} (человек), рабочего чата нет`, `signal recipients: ${who} (person), no work chat`)
      : onlyUnknown ? tr(`получатель не опознан: ${unknown.join(', ')}`, `recipient not identified: ${unknown.join(', ')}`)
        : tr('получателей сигналов нет', 'no signal recipients');
    cards.push(card('P1', a.id, severity, {
      title: persons.length > 0 ? tr(`Сигналы ${q(n)} идут ${persons.length === 1 ? 'одному человеку' : 'только людям, без рабочего чата'}`, `Signals of ${q(n)} go to ${persons.length === 1 ? 'one person' : 'people only, no work chat'}`)
        : onlyUnknown ? tr(`Неизвестно, кому сигналит ${q(n)}`, `Unknown who gets the signals of ${q(n)}`)
          : tr(`О сбое ${q(n)} никто не узнает`, `Nobody learns that ${q(n)} failed`),
      where: [n],
      evidence: [{ source: 'scan', ref: a.id, fact }, ...a.evidence],
      breaks: persons.length > 0
        ? tr(`если ${who} недоступен (отпуск, болезнь, уход), сбой ${q(n)} заметят по последствиям, а не по сигналу`, `if ${who} is away (leave, sick, gone), a failure of ${q(n)} is noticed by its consequences, not by a signal`)
        : tr(`если ${q(n)} остановится, об этом никто не узнает, пока не всплывут последствия`, `if ${q(n)} stops, nobody learns of it until the consequences show`),
      ask: {
        who: owner(),
        question: persons.length > 0
          ? tr(`Кто узнает о сбое ${q(n)}, когда ${who} недоступен? Последний случай?`, `Who learns of a failure of ${q(n)} when ${who} is away? The last case?`)
          : onlyUnknown ? tr(`Кому на самом деле приходят сигналы ${q(n)}? Последний случай, когда их кто-то заметил?`, `Who actually gets the signals of ${q(n)}? The last case someone noticed one?`)
            : tr(`Кто узнает, что ${q(n)} перестала работать? Последний случай?`, `Who learns that ${q(n)} stopped working? The last case?`),
      },
      verify_fix: tr(`rescan: у ${q(n)} не меньше ${p.maxPersons + 1} получателей, один из них — рабочий чат`, `rescan: ${q(n)} has at least ${p.maxPersons + 1} recipients, one of them a work chat`),
      metrics: { persons: persons.length, chats: chats.length, unknown: unknown.length, maxPersons: p.maxPersons },
    }));
  }
  return { status: 'ran', cards };
}

/* ── P7: an account or a key on a person ──────────────────────────────── */

export function detectP7(input: SignalInput, p: SignalParams['P7']): DetectorResult {
  const miss = missingOf(input, ['scan']);
  if (miss.length > 0) return { status: 'no_data', missing: miss };
  const byAcc = new Map<string, Automation[]>();
  for (const a of input.scan!.automations) {
    if (!live(a)) continue;
    if (a.account === ACCOUNT_SERVICE || (a.account === ACCOUNT_UNKNOWN && !p.includeUnknown)) continue;
    byAcc.set(a.account, [...(byAcc.get(a.account) ?? []), a]);
  }
  const cards: CardDraft[] = [];
  for (const acc of [...byAcc.keys()].sort(cmp)) {
    const list = byAcc.get(acc)!;
    const names = list.map(nameOf);
    const ev: Evidence[] = list.flatMap((a) => [{ source: 'scan', ref: a.id, fact: tr(`${q(nameOf(a))} работает на учётке ${a.account}`, `${q(nameOf(a))} runs on the account ${a.account}`) }, ...a.evidence]);
    if (!isPersonAccount(acc)) {
      cards.push(card('P7', acc, 'low', {
        title: tr(`Неизвестно, на чьей учётке работают автоматизации: ${list.length}`, `Unknown whose account runs ${list.length} automation(s)`),
        where: names, evidence: ev,
        breaks: tr('нельзя сказать, что остановится, когда чью-то учётку отключат', 'it cannot be said what stops when someone\'s account is switched off'),
        ask: { who: owner(), question: tr(`На чьей учётке работают: ${names.join(', ')}?`, `Whose account runs: ${names.join(', ')}?`) },
        verify_fix: tr('rescan: у каждой автоматизации учётка указана; на людях — ни одной', 'rescan: every automation names its account; none on a person'),
        metrics: { automations: list.length },
      }));
      continue;
    }
    const severity: Severity = list.length >= p.highAt || list.some((a) => a.kind === 'watch') ? 'high' : 'medium';
    cards.push(card('P7', acc, severity, {
      title: tr(`На личной учётке ${acc} работают автоматизации: ${list.length}`, `${list.length} automation(s) run on the personal account ${acc}`),
      where: names, evidence: ev,
      breaks: tr(`если учётку ${acc} отключат (уход, смена пароля, блокировка), остановятся: ${names.join(', ')}`, `if the account ${acc} is switched off (leaving, a password change, a block), these stop: ${names.join(', ')}`),
      ask: { who: owner(), question: tr(`Что перестанет работать, если учётку ${acc} отключат? Кто ещё может войти в неё?`, `What stops working if the account ${acc} is switched off? Who else can log in to it?`) },
      verify_fix: tr(`rescan: у ${names.join(', ')} учётка service, не ${acc}`, `rescan: ${names.join(', ')} run on a service account, not ${acc}`),
      metrics: { automations: list.length, highAt: p.highAt },
    }));
  }
  return { status: 'ran', cards };
}

/* ── chat evidence, aggregated over the intake files ──────────────────── */

interface ChatPerson { key: string; code: string; messages: number; bot: boolean; items: Array<{ file: string; item: EvidenceItem }> }

/** Codes from a roles file are the same across chats; U1, U2… are per export, so they are kept apart by file. */
function chatPeople(intake: ReadonlyArray<{ file: string; doc: EvidenceDoc }>): Map<string, ChatPerson> {
  const out = new Map<string, ChatPerson>();
  const keyOf = (file: string, code: string): string => (/^U\d+$/.test(code) ? `${file}#${code}` : code);
  for (const { file, doc } of intake) {
    for (const p of doc.people) {
      const k = keyOf(file, p.code);
      const cur = out.get(k) ?? { key: k, code: p.code, messages: 0, bot: false, items: [] };
      cur.messages += p.messages ?? 0;
      cur.bot ||= p.bot === true;
      out.set(k, cur);
    }
    for (const it of doc.items) {
      const k = keyOf(file, it.person);
      const cur = out.get(k) ?? { key: k, code: it.person, messages: 0, bot: false, items: [] };
      cur.items.push({ file, item: it });
      out.set(k, cur);
    }
  }
  return out;
}

const sumOf = (p: ChatPerson, s: EvidenceItem['signal']): number => p.items.filter((x) => x.item.signal === s).reduce((t, x) => t + (x.item.value ?? 0), 0);
const refsOf = (p: ChatPerson, s: EvidenceItem['signal'], n: number): string[] => p.items.filter((x) => x.item.signal === s).flatMap((x) => x.item.evidenceRef.map((r) => `${x.file}#${r}`)).slice(0, n);
const partnersOf = (p: ChatPerson, s: EvidenceItem['signal']): string[] => uniq(p.items.filter((x) => x.item.signal === s).flatMap((x) => (x.item.partners ?? []).map((y) => y.person))).sort(cmp);

/* ── P2: a signal without an answer ───────────────────────────────────── */

export function detectP2(input: SignalInput, p: SignalParams['P2']): DetectorResult {
  const miss = missingOf(input, ['intake']);
  if (miss.length > 0) return { status: 'no_data', missing: miss };
  const cards: CardDraft[] = [];
  for (const cp of [...chatPeople(input.intake!).values()].sort((a, b) => cmp(a.key, b.key))) {
    if (!cp.bot && !p.sources.includes(cp.code)) continue;
    const n = cp.messages;
    if (n < p.minSignals) continue;
    const r = sumOf(cp, 'S_REPLIED_BY');
    const share = r / n;
    if (share >= p.maxReplyShare) continue;
    const severity: Severity = share < p.maxReplyShare / 2 && n >= 2 * p.minSignals ? 'high' : 'medium';
    const refs = refsOf(cp, 'S_MESSAGES', 3);
    cards.push(card('P2', cp.key, severity, {
      title: tr(`Сигналы ${cp.code} остаются без ответа`, `Signals of ${cp.code} stay unanswered`),
      where: [cp.code],
      evidence: [{ source: 'chat', ref: refs[0] ?? cp.key, fact: tr(`${n} сообщений-сигналов за период выгрузки, ответов на них ${r} (${pct(share)})`, `${n} signal messages over the export period, ${r} replies to them (${pct(share)})`) },
        ...refs.slice(1).map((ref) => ({ source: 'chat', ref, fact: tr('пример сигнала', 'a sample signal') }))],
      breaks: tr('сигналы уходят в пустоту: о том, что они сообщают, узнают позже — по последствиям', 'the signals go nowhere: what they report is learned later, by its consequences'),
      ask: { who: owner(), question: tr(`Кто обязан реагировать на сигналы ${cp.code}? Последний случай, когда на них отреагировали?`, `Who must react to the signals of ${cp.code}? The last case someone reacted?`) },
      verify_fix: tr(`rescan: доля ответов на сигналы ${cp.code} не ниже ${pct(p.maxReplyShare)}, или сигнал отключён как лишний`, `rescan: the reply share to ${cp.code}'s signals is at least ${pct(p.maxReplyShare)}, or the signal is switched off as useless`),
      metrics: { signals: n, replies: r, share: Math.round(share * 1000) / 1000, minSignals: p.minSignals, maxReplyShare: p.maxReplyShare },
    }));
  }
  return { status: 'ran', cards };
}

/* ── P5: a parallel journal ───────────────────────────────────────────── */

export function detectP5(input: SignalInput, p: SignalParams['P5']): DetectorResult {
  const miss = missingOf(input, ['intake']);
  if (miss.length > 0) return { status: 'no_data', missing: miss };
  const byTag = new Map<string, { posts: number; authors: Set<string>; weeks: Set<string>; refs: string[] }>();
  for (const cp of chatPeople(input.intake!).values()) {
    for (const { file, item } of cp.items) {
      if (item.signal !== 'S_TAGGED_POSTS') continue;
      for (const t of item.tags ?? []) {
        const cur = byTag.get(t.tag) ?? { posts: 0, authors: new Set<string>(), weeks: new Set<string>(), refs: [] };
        cur.posts += t.n; cur.authors.add(cp.key);
        // weeks are per author, not per tag: an author's posting weeks stand for the tag's
        for (const w of item.weeks ?? []) cur.weeks.add(w.week);
        cur.refs.push(...item.evidenceRef.slice(0, 2).map((r) => `${file}#${r}`));
        byTag.set(t.tag, cur);
      }
    }
  }
  const cards: CardDraft[] = [];
  for (const tag of [...byTag.keys()].sort(cmp)) {
    const t = byTag.get(tag)!;
    if (t.posts < p.minPosts || t.weeks.size < p.minWeeks) continue;
    const authors = [...t.authors].sort(cmp);
    const severity: Severity = authors.length >= 2 && t.posts >= 2 * p.minPosts ? 'high' : 'medium';
    cards.push(card('P5', tag, severity, {
      title: tr(`Параллельный журнал ${tag} в чате`, `A parallel journal ${tag} in the chat`),
      where: [tag],
      evidence: [{ source: 'chat', ref: t.refs[0] ?? tag, fact: tr(`${t.posts} постов ${tag} за ${t.weeks.size} нед., авторы: ${authors.join(', ')}`, `${t.posts} posts ${tag} over ${t.weeks.size} weeks, authors: ${authors.join(', ')}`) },
        ...t.refs.slice(1, 3).map((ref) => ({ source: 'chat', ref, fact: tr('пример поста', 'a sample post') }))],
      breaks: tr(`если ${tag} — единственное место, где это видно, при переходе на систему проверку потеряют; если дублирует систему — двойная работа и расхождения`, `if ${tag} is the only place this shows, moving to a system loses the check; if it duplicates the system, the work is done twice and the copies drift apart`),
      ask: { who: authors.join(', '), question: tr(`Кто читает посты ${tag} и что по ним проверяет? Есть ли то же в системе?`, `Who reads the ${tag} posts and what do they check by them? Is the same in the system?`) },
      verify_fix: tr(`читатель переведён на систему: rescan — постов ${tag} меньше ${p.minPosts} или они перестали быть единственным источником`, `the reader works from the system: rescan shows fewer than ${p.minPosts} ${tag} posts, or they are no longer the only source`),
      metrics: { posts: t.posts, authors: authors.length, weeks: t.weeks.size, minPosts: p.minPosts, minWeeks: p.minWeeks },
    }));
  }
  return { status: 'ran', cards };
}

/* ── P6: mentioned but silent ─────────────────────────────────────────── */

export function detectP6(input: SignalInput, p: SignalParams['P6']): DetectorResult {
  const miss = missingOf(input, ['intake']);
  if (miss.length > 0) return { status: 'no_data', missing: miss };
  const cards: CardDraft[] = [];
  for (const cp of [...chatPeople(input.intake!).values()].sort((a, b) => cmp(a.key, b.key))) {
    if (cp.bot) continue;
    const m = sumOf(cp, 'S_MENTIONS');
    if (m < p.minMentions || cp.messages > p.maxOwn) continue;
    const by = partnersOf(cp, 'S_MENTIONS');
    const refs = refsOf(cp, 'S_MENTIONS', 3);
    cards.push(card('P6', cp.key, by.length >= 3 ? 'high' : 'medium', {
      title: tr(`${cp.code} упоминают, но в чате ${cp.code} молчит`, `${cp.code} is mentioned but silent in the chat`),
      where: [cp.code],
      evidence: [{ source: 'chat', ref: refs[0] ?? cp.key, fact: tr(`упоминаний ${m} от ${by.length} человек (${by.join(', ')}), своих сообщений ${cp.messages}`, `${m} mentions by ${by.length} people (${by.join(', ')}), ${cp.messages} own messages`) },
        ...refs.slice(1).map((ref) => ({ source: 'chat', ref, fact: tr('пример упоминания', 'a sample mention') }))],
      breaks: tr(`работа ${cp.code} нигде не записана: если ${cp.code} уйдёт, её не заметят, пока что-то не сломается`, `the work of ${cp.code} is written down nowhere: if ${cp.code} leaves, nobody notices until something breaks`),
      ask: { who: by.join(', ') || owner(), question: tr(`Что делает ${cp.code}, если этого не видно в чате? Последний случай? Кто подменяет?`, `What does ${cp.code} do, given it does not show in the chat? The last case? Who stands in?`) },
      verify_fix: tr(`функция ${cp.code} описана карточкой знания, и второй человек выполнил её по карточке`, `the function of ${cp.code} is written as a knowledge card, and a second person did it by the card`),
      metrics: { mentions: m, own: cp.messages, mentionedBy: by.length, minMentions: p.minMentions, maxOwn: p.maxOwn },
    }));
  }
  return { status: 'ran', cards };
}

/* ── P11: a flow cut off after someone left ───────────────────────────── */

const DAY = 86_400_000;
/** `YYYY-MM-DD` or a date-time → ms; a date-time without a zone is read as UTC (only differences matter here) */
export function timeOf(at: string): number {
  const s = at.trim().replace(' ', 'T');
  const t = Date.parse(/T\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(s) ? `${s}Z` : s);
  return Number.isFinite(t) ? t : NaN;
}
const dayOf = (t: number): string => new Date(t).toISOString().slice(0, 10);
const topicOf = (e: ManualEntry): string => (e.field !== undefined && e.field.trim() !== '' ? e.field : e.action);

export function detectP11(input: SignalInput, p: SignalParams['P11']): DetectorResult {
  const miss = missingOf(input, ['trace']);
  if (miss.length > 0) return { status: 'no_data', missing: miss };
  const entries = input.trace!.entries.map((e) => ({ e, t: timeOf(e.at) })).filter((x) => Number.isFinite(x.t));
  if (entries.length === 0) return { status: 'ran', cards: [] };
  const periodEnd = input.trace!.period !== undefined ? timeOf(input.trace!.period.to) : NaN;
  const end = Number.isFinite(periodEnd) ? Math.max(periodEnd, ...entries.map((x) => x.t)) : Math.max(...entries.map((x) => x.t));
  const byPerson = new Map<string, Array<{ e: ManualEntry; t: number }>>();
  for (const x of entries) byPerson.set(x.e.person, [...(byPerson.get(x.e.person) ?? []), x]);
  const chat = input.intake !== undefined && input.intake.length > 0 ? chatPeople(input.intake) : null;
  const cards: CardDraft[] = [];
  for (const person of [...byPerson.keys()].sort(cmp)) {
    const mine = byPerson.get(person)!;
    if (mine.length < p.minActions) continue;
    const last = Math.max(...mine.map((x) => x.t));
    const silent = (end - last) / DAY;
    if (silent < p.silentDays) continue;
    const othersAfter = entries.filter((x) => x.e.person !== person && x.t > last);
    if (othersAfter.length === 0) continue; // the whole flow stopped: silence, not a departure (P3)
    const topics = uniq(mine.map((x) => topicOf(x.e))).sort(cmp);
    const orphans = topics.filter((f) => !othersAfter.some((x) => topicOf(x.e) === f));
    if (orphans.length < p.minOrphans) continue;
    const share = mine.length / entries.length;
    const lastEntry = mine.find((x) => x.t === last)!.e;
    const ev: Evidence[] = [
      { source: 'trace', ref: lastEntry.ref ?? `${person}@${lastEntry.at}`, fact: tr(`последнее действие ${person}: ${dayOf(last)}; до этого ${mine.length} действий; затем ${Math.floor(silent)} дн. тишины, пока другие сделали ${othersAfter.length}`, `last action of ${person}: ${dayOf(last)}; ${mine.length} actions before; then ${Math.floor(silent)} days of silence while others made ${othersAfter.length}`) },
      ...orphans.map((f) => {
        const lf = Math.max(...mine.filter((x) => topicOf(x.e) === f).map((x) => x.t));
        return { source: 'trace', ref: f, fact: tr(`${f}: последний раз ${person} ${dayOf(lf)}, после — никто`, `${f}: last done by ${person} on ${dayOf(lf)}, nobody since`) };
      }),
    ];
    const cp = chat?.get(person);
    if (cp !== undefined) {
      const m = sumOf(cp, 'S_MENTIONS');
      if (m > 0) ev.push({ source: 'chat', ref: refsOf(cp, 'S_MENTIONS', 1)[0] ?? person, fact: tr(`в чате ${person} упоминают ${m} раз(а) — к нему всё ещё обращаются`, `${person} is mentioned ${m} time(s) in the chat — people still turn to them`) });
    }
    cards.push(card('P11', person, orphans.length >= 3 || share >= 0.2 ? 'high' : 'medium', {
      title: tr(`После ухода ${person} никто не делает: ${orphans.join(', ')}`, `Since ${person} went quiet nobody does: ${orphans.join(', ')}`),
      where: orphans, evidence: ev,
      breaks: tr(`эти действия больше никто не делает с ${dayOf(last)}: клиенты и записи по ним стоят без движения`, `nobody has done these since ${dayOf(last)}: the clients and records behind them stand still`),
      ask: { who: owner(), question: tr(`Что делал ${person}, чего теперь не делает никто (${orphans.join(', ')})? Кто это держит сейчас?`, `What did ${person} do that nobody does now (${orphans.join(', ')})? Who holds it now?`) },
      verify_fix: tr(`rescan: у каждого из ${orphans.join(', ')} есть действия другого человека после ${dayOf(last)}`, `rescan: each of ${orphans.join(', ')} has actions by another person after ${dayOf(last)}`),
      metrics: { actions: mine.length, silentDays: Math.floor(silent), orphans: orphans.length, share: Math.round(share * 1000) / 1000, minActions: p.minActions },
    }));
  }
  return { status: 'ran', cards };
}

/* ── skeletons ────────────────────────────────────────────────────────── */

const skeleton = (needs: readonly DataKind[]) => (input: SignalInput): DetectorResult => {
  const miss = missingOf(input, needs);
  return miss.length > 0 ? { status: 'no_data', missing: miss } : { status: 'skeleton' };
};

export interface Detector { code: SignalCode; needs: DataKind[]; implemented: boolean; detect: (input: SignalInput, p: Record<string, unknown>) => DetectorResult }

const D = <K extends SignalCode>(code: K, needs: DataKind[], detect: ((input: SignalInput, p: SignalParams[K]) => DetectorResult) | null): Detector =>
  ({ code, needs, implemented: detect !== null, detect: (detect ?? skeleton(needs)) as Detector['detect'] });

export const DETECTORS: readonly Detector[] = [
  D('P1', ['scan'], detectP1),
  D('P2', ['intake'], detectP2),
  D('P3', ['trace'], null),
  D('P4', ['trace'], null),
  D('P5', ['intake'], detectP5),
  D('P6', ['intake'], detectP6),
  D('P7', ['scan'], detectP7),
  D('P8', ['intake', 'cash'], null),
  D('P9', ['trace'], null),
  D('P10', ['exports'], null),
  D('P11', ['trace'], detectP11),
  D('P12', ['trace'], null),
];

/** run one detector with its params (the defaults when none are given) */
export function runDetector(d: Detector, input: SignalInput, params: SignalParams = DEFAULT_PARAMS as SignalParams): DetectorResult {
  return d.detect(input, params[d.code] as Record<string, unknown>);
}
