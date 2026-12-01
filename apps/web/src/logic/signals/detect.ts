/**
 * Detectors of the indirect signs of breakage P1–P12 (docs/method/signals.md). Pure functions: data in, card drafts
 * out; no files, no clock, no randomness. Thresholds come from `params.ts`. Texts follow the current language (tr).
 *
 * Implemented in Э1: P1, P7 (automation_map). The rest (P2–P6, P8–P12) are skeletons, by the owner's decision "depth first": "no data" when an input they need is absent, "skeleton" when it is there.
 */
import { tr } from '@ops/core';
import { DEFAULT_PARAMS, type SignalParams } from './params.js';
import {
  ACCOUNT_SERVICE, ACCOUNT_UNKNOWN,
  type Automation, type CardDraft, type DataKind, type DetectorResult, type Evidence, type Severity, type SignalCode, type SignalInput,
} from './types.js';

const q = (s: string): string => tr(`«${s}»`, `"${s}"`);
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

/* ── dates (manual_map) ───────────────────────────────────────────────── */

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

export interface Detector { code: SignalCode; needs: DataKind[]; implemented: boolean; detect: (input: SignalInput, p: Record<string, unknown>) => DetectorResult }

const D = <K extends SignalCode>(code: K, needs: DataKind[], detect: ((input: SignalInput, p: SignalParams[K]) => DetectorResult) | null): Detector =>
  ({ code, needs, implemented: detect !== null, detect: (detect ?? skeleton(needs)) as Detector['detect'] });

export const DETECTORS: readonly Detector[] = [
  D('P1', ['scan'], detectP1),
  D('P2', ['intake'], null),
  D('P3', ['trace'], null),
  D('P4', ['trace'], null),
  D('P5', ['intake'], null),
  D('P6', ['intake'], null),
  D('P7', ['scan'], detectP7),
  D('P8', ['intake', 'cash'], null),
  D('P9', ['trace'], null),
  D('P10', ['exports'], null),
  D('P11', ['trace'], null),
  D('P12', ['trace'], null),
];

/** run one detector with its params (the defaults when none are given) */
export function runDetector(d: Detector, input: SignalInput, params: SignalParams = DEFAULT_PARAMS as SignalParams): DetectorResult {
  return d.detect(input, params[d.code] as Record<string, unknown>);
}
