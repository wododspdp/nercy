/**
 * Detectors of the indirect signs of breakage P1–P12 (docs/method/signals.md). Pure functions: the shared schema in,
 * card drafts out; no files, no clock, no randomness. Thresholds come from `params.ts`; severity is derived by
 * severity.ts, never assigned here. Texts follow the current language (tr).
 *
 * Rules: P1, P7 (automations), P2 (signals in events). The rest are skeletons ("depth first"): "no data" when an
 * input they need is absent, "skeleton" when it is there.
 */
import { tr } from '@ops/core';
import { DEFAULT_PARAMS, type SignalParams } from './params.js';
import { deriveSeverity, precedentOf, volumeOf } from './severity.js';
import {
  ACCOUNT_SERVICE, ACCOUNT_UNKNOWN,
  type Automation, type CardDraft, type DataKind, type DetectorResult, type Evidence, type QDraft, type SchemaEvent, type SignalCode, type SignalInput,
} from './types.js';

const q = (s: string): string => tr(`«${s}»`, `"${s}"`);
const nameOf = (a: Automation): string => a.title !== undefined && a.title.trim() !== '' ? a.title : a.id;
const live = (a: Automation): boolean => a.status !== 'disabled';
const isPersonAccount = (acc: string): boolean => acc !== ACCOUNT_SERVICE && acc !== ACCOUNT_UNKNOWN;
const owner = (): string => tr('руководитель', 'the owner');
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const uniq = <T>(xs: readonly T[]): T[] => [...new Set(xs)];

const chatEvents = (input: SignalInput): boolean => (input.events?.list ?? []).some((e) => e.kind === 'signal' || e.kind === 'message');
/** chat: chat events of the shared schema, or an ops intake evidence.json (built from a chat) */
const hasChat = (input: SignalInput): boolean => chatEvents(input) || (input.intake ?? []).length > 0;
const hasTrace = (input: SignalInput): boolean => input.trace !== undefined || (input.events?.list ?? []).some((e) => e.kind === 'edit' || e.kind === 'action');

function missingOf(input: SignalInput, needs: readonly DataKind[]): DataKind[] {
  return needs.filter((n) => (n === 'scan' ? input.scan === undefined : n === 'trace' ? !hasTrace(input) : n === 'chat' ? !hasChat(input) : n === 'intake' ? (input.intake ?? []).length === 0 : true));
}

/** volume, precedent and the derived severity of a card behind these automations; the volume questions when unknown */
function weigh(autos: readonly Automation[], input: SignalInput, all: SignalParams): Pick<CardDraft, 'volume' | 'precedent' | 'severity' | 'severity_basis'> & { ask_volume?: CardDraft['ask_volume']; vq: QDraft[] } {
  const v = volumeOf(autos, input.flows ?? []);
  const precedent = precedentOf(autos);
  const money = autos.some((a) => a.money_rule === false);
  const s = deriveSeverity(v.volume, precedent, money, all.severity);
  const vq: QDraft[] = [];
  if (s.severity === 'unknown') {
    for (const id of v.unknownIds) {
      const a = autos.find((x) => x.id === id)!;
      vq.push({ key: `volume:${id}`, who: owner(), question: tr(`Сколько сделок (или денег) проходит через ${q(nameOf(a))} за месяц?`, `How many deals (or how much money) pass through ${q(nameOf(a))} a month?`) });
    }
    if (v.flowMissing && v.volume !== null) vq.push({ key: 'flow', who: owner(), question: tr('Сколько сделок (и денег) проходит через бизнес за месяц всего?', 'How many deals (and how much money) does the business handle a month in total?') });
  }
  return { volume: v.volume, precedent, severity: s.severity, severity_basis: s.basis, ...(vq.length > 0 ? { ask_volume: { who: vq[0]!.who, question: vq[0]!.question } } : {}), vq };
}

/* ── P1: a single recipient of alarms ─────────────────────────────────── */

export function detectP1(input: SignalInput, p: SignalParams['P1'], all: SignalParams = DEFAULT_PARAMS as SignalParams): DetectorResult {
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
    const who = persons.join(', ');
    const fact = persons.length > 0
      ? tr(`получатели сигналов: ${who} (человек), рабочего чата нет`, `signal recipients: ${who} (person), no work chat`)
      : onlyUnknown ? tr(`получатель не опознан: ${unknown.join(', ')}`, `recipient not identified: ${unknown.join(', ')}`)
        : tr('получателей сигналов нет', 'no signal recipients');
    const question = persons.length > 0
      ? tr(`Кто узнает о сбое ${q(n)}, когда ${who} недоступен? Последний случай?`, `Who learns of a failure of ${q(n)} when ${who} is away? The last case?`)
      : onlyUnknown ? tr(`Кому на самом деле приходят сигналы ${q(n)}? Последний случай, когда их кто-то заметил?`, `Who actually gets the signals of ${q(n)}? The last case someone noticed one?`)
        : tr(`Кто узнает, что ${q(n)} перестала работать? Последний случай?`, `Who learns that ${q(n)} stopped working? The last case?`);
    // one answer about a person's stand-in closes every P1 card where that person is the only recipient
    const qkey: QDraft = persons.length === 1
      ? { key: `backup:${persons[0]}`, who: owner(), question: tr(`Кто узнаёт о сбоях вместо ${persons[0]}, когда он недоступен? Последний случай?`, `Who learns of failures instead of ${persons[0]} when they are away? The last case?`) }
      : { key: `notify:${a.id}`, who: owner(), question };
    const w = weigh([a], input, all);
    cards.push({
      signal: 'P1', subject: a.id,
      title: persons.length > 0 ? tr(`Сигналы ${q(n)} идут ${persons.length === 1 ? 'одному человеку' : 'только людям, без рабочего чата'}`, `Signals of ${q(n)} go to ${persons.length === 1 ? 'one person' : 'people only, no work chat'}`)
        : onlyUnknown ? tr(`Неизвестно, кому сигналит ${q(n)}`, `Unknown who gets the signals of ${q(n)}`)
          : tr(`О сбое ${q(n)} никто не узнает`, `Nobody learns that ${q(n)} failed`),
      severity: w.severity, severity_basis: w.severity_basis, volume: w.volume, precedent: w.precedent,
      where: [n],
      evidence: [{ source: 'scan', ref: a.id, fact }, ...a.evidence],
      breaks: persons.length > 0
        ? tr(`если ${who} недоступен (отпуск, болезнь, уход), сбой ${q(n)} заметят по последствиям, а не по сигналу`, `if ${who} is away (leave, sick, gone), a failure of ${q(n)} is noticed by its consequences, not by a signal`)
        : tr(`если ${q(n)} остановится, об этом никто не узнает, пока не всплывут последствия`, `if ${q(n)} stops, nobody learns of it until the consequences show`),
      ask: { who: owner(), question },
      ...(w.ask_volume !== undefined ? { ask_volume: w.ask_volume } : {}),
      verify_fix: tr(`rescan: у ${q(n)} не меньше ${p.maxPersons + 1} получателей, один из них — рабочий чат`, `rescan: ${q(n)} has at least ${p.maxPersons + 1} recipients, one of them a work chat`),
      placement: null, status: 'open', level: 'trace',
      metrics: { persons: persons.length, chats: chats.length, unknown: unknown.length, maxPersons: p.maxPersons },
      qs: [qkey, ...w.vq],
    });
  }
  return { status: 'ran', cards };
}

/* ── P7: an account or a key on a person ──────────────────────────────── */

export function detectP7(input: SignalInput, p: SignalParams['P7'], all: SignalParams = DEFAULT_PARAMS as SignalParams): DetectorResult {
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
    const w = weigh(list, input, all);
    const common = { severity: w.severity, severity_basis: w.severity_basis, volume: w.volume, precedent: w.precedent, ...(w.ask_volume !== undefined ? { ask_volume: w.ask_volume } : {}), placement: null, status: 'open' as const, level: 'trace' as const };
    if (!isPersonAccount(acc)) {
      const question = tr(`На чьей учётке работают: ${names.join(', ')}?`, `Whose account runs: ${names.join(', ')}?`);
      cards.push({
        signal: 'P7', subject: acc, ...common,
        title: tr(`Неизвестно, на чьей учётке работают автоматизации: ${list.length}`, `Unknown whose account runs ${list.length} automation(s)`),
        where: names, evidence: ev,
        breaks: tr('нельзя сказать, что остановится, когда чью-то учётку отключат', 'it cannot be said what stops when someone\'s account is switched off'),
        ask: { who: owner(), question },
        verify_fix: tr('rescan: у каждой автоматизации учётка указана; на людях — ни одной', 'rescan: every automation names its account; none on a person'),
        metrics: { automations: list.length },
        qs: [{ key: 'account:unknown', who: owner(), question }, ...w.vq],
      });
      continue;
    }
    const question = tr(`Что перестанет работать, если учётку ${acc} отключат? Кто ещё может войти в неё?`, `What stops working if the account ${acc} is switched off? Who else can log in to it?`);
    cards.push({
      signal: 'P7', subject: acc, ...common,
      title: tr(`На личной учётке ${acc} работают автоматизации: ${list.length}`, `${list.length} automation(s) run on the personal account ${acc}`),
      where: names, evidence: ev,
      breaks: tr(`если учётку ${acc} отключат (уход, смена пароля, блокировка), остановятся: ${names.join(', ')}`, `if the account ${acc} is switched off (leaving, a password change, a block), these stop: ${names.join(', ')}`),
      ask: { who: owner(), question },
      verify_fix: tr(`rescan: у ${names.join(', ')} учётка service, не ${acc}`, `rescan: ${names.join(', ')} run on a service account, not ${acc}`),
      metrics: { automations: list.length },
      qs: [{ key: `account:${acc}`, who: owner(), question }, ...w.vq],
    });
  }
  return { status: 'ran', cards };
}

/* ── P2: a signal without an answer ───────────────────────────────────── */

const DAY = 86_400_000;
const dateOf = (t: number): string => new Date(t).toISOString().slice(0, 10);

export function detectP2(input: SignalInput, p: SignalParams['P2'], all: SignalParams = DEFAULT_PARAMS as SignalParams): DetectorResult {
  // P2 needs the events themselves (who signalled, who answered): an intake evidence.json is not enough
  if (!chatEvents(input)) return { status: 'no_data', missing: ['chat'] };
  const ev = input.events!;
  const noReply = new Set(ev.noReplySources);
  const kindOf = new Map(ev.performers.map((x) => [x.code, x.kind]));
  const isPerson = (code: string): boolean => kindOf.get(code) !== 'automation';
  // events of sources that cannot link a reply to its message are not counted (a blind zone, see load.ts)
  const list = ev.list.filter((e) => !noReply.has(e.evidence.source));
  const signals = list.filter((e) => e.kind === 'signal' && (p.sources.length === 0 || p.sources.includes(e.performer)));
  const repliedTo = new Set(list.filter((e) => e.reply_to !== undefined && e.kind !== 'signal' && isPerson(e.performer)).map((e) => e.reply_to!));
  const people = list.filter((e) => (e.kind === 'message' || e.kind === 'action') && isPerson(e.performer)).map((e) => ({ e, t: timeOf(e.at) }));
  const answered = (s: SchemaEvent): boolean => {
    if (repliedTo.has(s.id)) return true;
    if (p.replyWindowMinutes <= 0) return false;
    const t = timeOf(s.at); const until = t + p.replyWindowMinutes * 60_000;
    return people.some((x) => x.e.channel === s.channel && x.t > t && x.t <= until);
  };
  const bySource = new Map<string, SchemaEvent[]>();
  for (const s of signals) bySource.set(s.performer, [...(bySource.get(s.performer) ?? []), s]);
  const autoById = new Map((input.scan?.automations ?? []).map((a) => [a.id, a]));
  const cards: CardDraft[] = [];
  for (const src of [...bySource.keys()].sort(cmp)) {
    const xs = bySource.get(src)!.sort((a, b) => timeOf(a.at) - timeOf(b.at) || cmp(a.id, b.id));
    if (xs.length < p.minSignals) continue;
    const replied = xs.filter(answered).length;
    const share = Math.round((replied / xs.length) * 1000) / 1000;
    if (share >= p.maxReplyShare) continue;
    const ts = xs.map((x) => timeOf(x.at));
    const days = Math.max(1, Math.round((ts[ts.length - 1]! - ts[0]!) / DAY) + 1);
    const channels = uniq(xs.map((x) => x.channel ?? '—'));
    const auto = autoById.get(src);
    const w = weigh(auto !== undefined ? [auto] : [{ id: src, trigger: '—', action: '—', writes: [], notifies: [], account: ACCOUNT_UNKNOWN, evidence: [], volume: null }], input, all);
    const question = tr(`Кто обязан реагировать на сигналы ${src} (${channels.join(', ')})? Последний случай, когда на него ответили?`, `Who has to react to the signals of ${src} (${channels.join(', ')})? The last case one was answered?`);
    const unanswered = xs.filter((x) => !answered(x)).slice(0, 3);
    cards.push({
      signal: 'P2', subject: src,
      title: tr(`Сигналы ${src} остаются без ответа: ответили на ${replied} из ${xs.length}`, `Signals of ${src} go unanswered: ${replied} of ${xs.length} answered`),
      severity: w.severity, severity_basis: w.severity_basis, volume: w.volume, precedent: w.precedent,
      where: channels,
      evidence: [
        { source: 'events', ref: `${src}@${channels.join(',')}`, fact: tr(`${xs.length} сигналов с ${dateOf(ts[0]!)} по ${dateOf(ts[ts.length - 1]!)}, ответов людей: ${replied} (${Math.round(share * 100)} %)`, `${xs.length} signals from ${dateOf(ts[0]!)} to ${dateOf(ts[ts.length - 1]!)}, answered by people: ${replied} (${Math.round(share * 100)} %)`) },
        ...unanswered.map((x) => ({ source: x.evidence.source, ref: x.evidence.ref, fact: tr('сигнал без ответа', 'a signal without an answer') })),
      ],
      breaks: tr(`сигналы ${src} никто не обязан читать: когда сигнал о реальной поломке придёт, его пропустят так же, как ${xs.length - replied} предыдущих`, `nobody has to read the signals of ${src}: a signal about a real failure will be missed like the ${xs.length - replied} before it`),
      ask: { who: owner(), question },
      ...(w.ask_volume !== undefined ? { ask_volume: w.ask_volume } : {}),
      verify_fix: tr(`rescan: доля сигналов ${src} с ответом ≥ ${p.maxReplyShare}`, `rescan: the share of answered signals of ${src} ≥ ${p.maxReplyShare}`),
      placement: {
        option: null,
        basis: tr(`частота известна (${xs.length} за ${days} дн.); доли исключений и ручных правок, тип ввода — нет: это вопрос, не рекомендация`, `the frequency is known (${xs.length} in ${days} days); the share of exceptions and manual edits and the input type are not: a question, not a recommendation`),
        needs: ['exceptions_share', 'manual_edits_share', 'input_type'],
      },
      status: 'open', level: 'trace',
      metrics: { signals: xs.length, replied, replyShare: share, days, minSignals: p.minSignals, maxReplyShare: p.maxReplyShare },
      qs: [{ key: `responder:${src}`, who: owner(), question }, ...w.vq],
    });
  }
  return { status: 'ran', cards, ...(noReply.size > 0 ? { note: tr(`не учтены источники без связи ответа с сообщением: ${[...noReply].sort(cmp).join(', ')}`, `sources without reply links not counted: ${[...noReply].sort(cmp).join(', ')}`) } : {}) };
}

/* ── dates (manual_map, events) ───────────────────────────────────────── */

/** `YYYY-MM-DD` or a date-time → ms; a date-time without a zone is read as UTC (only differences matter) */
export function timeOf(at: string): number {
  const s = at.trim().replace(' ', 'T');
  const t = Date.parse(/T\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(s) ? `${s}Z` : s);
  return Number.isFinite(t) ? t : NaN;
}

/* ── skeletons ────────────────────────────────────────────────────────── */

const skeleton = (needs: readonly DataKind[]) => (input: SignalInput): DetectorResult => {
  const miss = missingOf(input, needs);
  return miss.length > 0 ? { status: 'no_data', missing: miss } : { status: 'skeleton' };
};

export interface Detector { code: SignalCode; needs: DataKind[]; implemented: boolean; detect: (input: SignalInput, p: Record<string, unknown>, all: SignalParams) => DetectorResult }

const D = <K extends SignalCode>(code: K, needs: DataKind[], detect: ((input: SignalInput, p: SignalParams[K], all: SignalParams) => DetectorResult) | null): Detector =>
  ({ code, needs, implemented: detect !== null, detect: (detect ?? skeleton(needs)) as Detector['detect'] });

export const DETECTORS: readonly Detector[] = [
  D('P1', ['scan'], detectP1),
  D('P2', ['chat'], detectP2),
  D('P3', ['trace'], null),
  D('P4', ['trace'], null),
  D('P5', ['chat'], null),
  D('P6', ['chat'], null),
  D('P7', ['scan'], detectP7),
  D('P8', ['chat', 'cash'], null),
  D('P9', ['trace'], null),
  D('P10', ['exports'], null),
  D('P11', ['trace'], null),
  D('P12', ['trace'], null),
];

/** run one detector with its params (the defaults when none are given) */
export function runDetector(d: Detector, input: SignalInput, params: SignalParams = DEFAULT_PARAMS as SignalParams): DetectorResult {
  return d.detect(input, params[d.code] as Record<string, unknown>, params);
}
