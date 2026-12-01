/**
 * `ops signals` core: every detector over the shared schema → signals.json (numbered cards, coverage, blind zones,
 * questions) and cards.md (blind zones first, then the questions ranked by how many cards one answer closes, then the
 * cards by severity and volume). Deterministic: the same inputs and params give the same bytes.
 * Reads only the shared schema (load.ts): knowledge of a concrete system lives in its adapter, never here.
 */
import { tr } from '@ops/core';
import { DETECTORS, runDetector } from './detect.js';
import type { SignalParams } from './params.js';
import {
  CARD_STATUSES, SIGNAL_CODES,
  type BlindZone, type CardDraft, type CardStatus, type CoverageRow, type DataKind, type DocQuestion, type SignalCard, type SignalCode, type SignalInput, type SignalsDoc,
} from './types.js';

const SEV_RANK = { high: 0, medium: 1, low: 2, unknown: 3 } as const;
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
export const ALL_DATA: readonly DataKind[] = ['scan', 'trace', 'chat', 'intake', 'cash', 'exports'];

export const signalName = (s: SignalCode): string => ({
  P1: tr('Единственный получатель тревог', 'A single recipient of alarms'),
  P2: tr('Сигнал без ответа', 'A signal without an answer'),
  P3: tr('Тишина вместо потока', 'Silence instead of a flow'),
  P4: tr('Ручная правка после автоматики', 'A manual edit after an automation'),
  P5: tr('Параллельный журнал', 'A parallel journal'),
  P6: tr('Упоминаемый, но молчащий', 'Mentioned but silent'),
  P7: tr('Учётка/ключ на человеке', 'An account or key on a person'),
  P8: tr('Деньги вне системы', 'Money outside the system'),
  P9: tr('Застревание на этапе', 'Stuck at a stage'),
  P10: tr('Расхождение источников', 'Sources disagree'),
  P11: tr('Оборванный поток после ухода', 'A flow cut off after someone left'),
  P12: tr('Один человек вне смены', 'One person outside the shift'),
}[s]);

const dataWord = (d: string): string => ({ scan: tr('автоматизации (scan)', 'automations (scan)'), trace: tr('журнал действий (trace)', 'action log (trace)'), chat: tr('чат', 'chat'), intake: 'intake', cash: tr('касса', 'cash'), exports: tr('выгрузки двух источников', 'exports of two sources') } as Record<string, string>)[d] ?? d;

function present(input: SignalInput): Set<DataKind> {
  const s = new Set<DataKind>();
  if (input.scan !== undefined) s.add('scan');
  const ev = input.events?.list ?? [];
  if (input.trace !== undefined || ev.some((e) => e.kind === 'edit' || e.kind === 'action')) s.add('trace');
  if (ev.some((e) => e.kind === 'signal' || e.kind === 'message') || (input.intake ?? []).length > 0) s.add('chat');
  if ((input.intake ?? []).length > 0) s.add('intake');
  return s;
}

/** the order of the report: severity, then the volume through the point (share, then value), then sign and subject */
export function cardOrder(a: Pick<SignalCard, 'severity' | 'volume' | 'signal' | 'subject'>, b: Pick<SignalCard, 'severity' | 'volume' | 'signal' | 'subject'>): number {
  const share = (c: typeof a): number => c.volume?.share_of_flow ?? -1;
  const value = (c: typeof a): number => c.volume?.value ?? -1;
  return SEV_RANK[a.severity] - SEV_RANK[b.severity] || share(b) - share(a) || value(b) - value(a)
    || SIGNAL_CODES.indexOf(a.signal) - SIGNAL_CODES.indexOf(b.signal) || cmp(a.subject, b.subject);
}

export interface RunExtra { date?: string | null; blind?: BlindZone[]; sources?: SignalsDoc['inputs']['sources'] }

export function runSignals(input: SignalInput, params: SignalParams, inputs: SignalsDoc['inputs'], lang: 'ru' | 'en', extra: RunExtra = {}): SignalsDoc {
  const coverage: CoverageRow[] = [];
  const all: SignalCard[] = [];
  const qs = new Map<string, { who: string; question: string; closes: string[] }>();
  const date = extra.date ?? null;
  for (const d of DETECTORS) {
    const r = runDetector(d, input, params);
    if (r.status !== 'ran') {
      coverage.push({ signal: d.code, status: r.status, needs: d.needs, ...(r.status === 'no_data' ? { missing: r.missing } : {}), cards: 0 });
      continue;
    }
    const drafts = [...r.cards].sort((a, b) => cmp(a.subject, b.subject));
    drafts.forEach((c: CardDraft, i) => {
      const { qs: raised, ...card } = c;
      const key = `${d.code}:${c.subject}`;
      all.push({ id: `${d.code}-${String(i + 1).padStart(3, '0')}`, key, ...card, dates: { opened: date, asked: null, decided: null, fixed: null } });
      for (const q of raised) { const e = qs.get(q.key); if (e === undefined) qs.set(q.key, { who: q.who, question: q.question, closes: [key] }); else if (!e.closes.includes(key)) e.closes.push(key); }
    });
    coverage.push({ signal: d.code, status: 'ran', needs: d.needs, cards: drafts.length, ...(r.note !== undefined ? { note: r.note } : {}) });
  }
  all.sort(cardOrder);
  const rank = new Map(all.map((c, i) => [c.key, i]));
  const best = (closes: string[]): number => Math.min(...closes.map((k) => rank.get(k) ?? Infinity));
  const questions: DocQuestion[] = [...qs.entries()]
    .map(([key, v]) => ({ key, ...v, closes: [...v.closes].sort((a, b) => (rank.get(a) ?? 0) - (rank.get(b) ?? 0)) }))
    .sort((a, b) => b.closes.length - a.closes.length || best(a.closes) - best(b.closes) || cmp(a.key, b.key))
    .map((q, i) => ({ id: `Q${i + 1}`, key: q.key, who: q.who, question: q.question, closes: q.closes }));
  const has = present(input);
  const blind: BlindZone[] = [
    ...(extra.blind ?? []),
    ...ALL_DATA.filter((k) => !has.has(k)).map((k): BlindZone => ({ kind: 'data', what: dataWord(k), why: tr('не подключено', 'not connected') })),
    ...coverage.filter((c) => c.status !== 'ran').map((c): BlindZone => ({ kind: 'signal', what: `${c.signal} ${signalName(c.signal)}`, why: coverageText(c) })),
  ];
  return {
    kind: 'signals', version: 2, lang, date,
    inputs: { ...inputs, ...(extra.sources !== undefined ? { sources: extra.sources } : {}) },
    blind, params: params as unknown as SignalsDoc['params'], coverage, cards: all, questions,
  };
}

const sevWord = (s: SignalCard['severity']): string => ({ high: tr('высокая', 'high'), medium: tr('средняя', 'medium'), low: tr('низкая', 'low'), unknown: tr('неизвестна', 'unknown') }[s]);

function coverageText(c: CoverageRow): string {
  if (c.status === 'ran') return tr('проверен', 'checked');
  if (c.status === 'skeleton') return tr('каркас: данные есть, правило — на следующем этапе', 'skeleton: the data is there, the rule comes in a later stage');
  return tr(`нет данных (E_SIGNAL_NO_DATA): нужно ${(c.missing ?? []).map(dataWord).join(', ')}`, `no data (E_SIGNAL_NO_DATA): needs ${(c.missing ?? []).map(dataWord).join(', ')}`);
}

const CTRL = /[\u0000-\u001f\u007f]+/g;
/**
 * Text from the sources (titles, facts, refs, ids) is data, never markup: control characters become spaces,
 * markdown punctuation is backslash-escaped and `& < >` become entities, so a robot named `[x](http://…)` or `<script>` stays literal text.
 */
export function escMd(s: string): string {
  return s.replace(CTRL, ' ').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/[\\`*_[\]|#!~()]/g, (c) => `\\${c}`);
}
/** for the terminal: control characters (ANSI escapes, line breaks) in source text become spaces */
export const plain = (s: string): string => s.replace(CTRL, ' ');

export interface StatusShares { byStatus: Record<CardStatus, number>; fixedShare: number; acceptedRiskShare: number }
/** fixed and accepted_risk are counted apart: an accepted risk is not a fix */
export function statusShares(cards: readonly SignalCard[]): StatusShares {
  const byStatus = Object.fromEntries(CARD_STATUSES.map((s) => [s, 0])) as Record<CardStatus, number>;
  for (const c of cards) byStatus[c.status]++;
  const r = (x: number): number => (cards.length === 0 ? 0 : Math.round((x / cards.length) * 1000) / 1000);
  return { byStatus, fixedShare: r(byStatus.fixed), acceptedRiskShare: r(byStatus.accepted_risk) };
}

function volumeText(c: SignalCard): string {
  const v = c.volume;
  if (v === null) return tr('неизвестен', 'unknown');
  const unit = v.unit === 'money' ? (v.currency ?? tr('денег', 'money')) : tr('сделок', 'deals');
  const share = v.share_of_flow !== null ? tr(`, доля потока ${Math.round(v.share_of_flow * 1000) / 10} %`, `, share of flow ${Math.round(v.share_of_flow * 1000) / 10} %`) : tr(', доля потока неизвестна', ', share of flow unknown');
  const marks = [v.partial === true ? tr('нижняя граница', 'a lower bound') : '', v.sample === true ? tr('по выборке', 'from a sample') : ''].filter((x) => x !== '');
  return `${v.value} ${unit} ${tr('с', 'from')} ${v.period.from} ${tr('по', 'to')} ${v.period.to}${share}${marks.length > 0 ? ` (${marks.join(', ')})` : ''}; ${tr('источник', 'source')}: ${escMd(v.source.system)} ${escMd(v.source.ref)}`;
}

const placementWord = (o: NonNullable<SignalCard['placement']>['option']): string => o === null ? tr('нет чисел — вопрос, не рекомендация', 'no numbers — a question, not a recommendation')
  : ({ script: tr('скрипт', 'a script'), agent: tr('агент', 'an agent'), person_backup: tr('человек + подмена', 'a person + a stand-in'), keep: tr('оставить как есть', 'keep as is') }[o]);

/** cards.md: blind zones first, then the questions, the status shares, the coverage and the first `top` cards */
export function renderCards(doc: SignalsDoc, top: number, topQuestions = 10): string {
  const shown = doc.cards.slice(0, top);
  const L: string[] = [];
  L.push(tr('# Карточки сигналов', '# Signal cards'), '');
  // blind zones before any finding, so that "no card" is never read as "no problem"
  L.push(tr('## Слепые зоны', '## Blind zones'), '');
  L.push(tr('Нет карточки — не значит нет проблемы. Здесь не смотрели:', 'No card does not mean no problem. Not looked at here:'), '');
  const group = (kind: BlindZone['kind']): BlindZone[] => doc.blind.filter((b) => b.kind === kind);
  const line = (b: BlindZone): string => `${b.source !== undefined ? `${escMd(b.source)}: ` : ''}${escMd(b.what)} — ${escMd(b.why)}`;
  const block = (head: string, xs: BlindZone[]): void => { if (xs.length === 0) return; L.push(`- **${head}:**`); for (const b of xs) L.push(`  - ${line(b)}`); };
  block(tr('источники не прошли проверку или не подключены', 'sources refused or not connected'), group('source'));
  block(tr('адаптеры не прочитали', 'not read by the adapters'), group('not_read'));
  block(tr('данных нет', 'no data'), group('data'));
  block(tr('признаки не проверены', 'signals not checked'), group('signal'));
  L.push(tr('- **всегда:** знание в головах и то, чего нет ни в одной подключённой системе, скан не видит — только вопросы людям.', '- **always:** knowledge in heads, and whatever no connected system holds, is invisible to a scan — only questions to people reach it.'), '');
  const qs = doc.questions.slice(0, topQuestions);
  if (qs.length > 0) {
    L.push(tr('## Вопросы', '## Questions'), '');
    L.push(tr(`По числу карточек, которые закрывает один ответ. Первые ${qs.length} из ${doc.questions.length}; не больше 10 за раунд.`, `By the number of cards one answer closes. The first ${qs.length} of ${doc.questions.length}; no more than 10 a round.`), '');
    for (const q of qs) L.push(`${q.id.slice(1)}. (${escMd(q.who)}) ${escMd(q.question)} — ${tr('закрывает', 'closes')} ${q.closes.length}: ${q.closes.map(escMd).join(', ')}`);
    L.push('');
  }
  const sh = statusShares(doc.cards);
  L.push(tr('## Карточки', '## Cards'), '');
  L.push(tr(`Карточек: ${doc.cards.length}; ниже первые ${shown.length} по важности, внутри — по объёму через точку. Каждая карточка — повод спросить, не вывод: подтвердите её чтением контекста и ответом человека.`,
    `Cards: ${doc.cards.length}; the first ${shown.length} by severity, then by the volume through the point, are below. A card is a reason to ask, not a conclusion: confirm it by reading the context and by a person's answer.`), '');
  L.push(tr(`Исправлено (fixed): ${sh.byStatus.fixed} (${Math.round(sh.fixedShare * 100)} %) · риск принят (accepted_risk): ${sh.byStatus.accepted_risk} (${Math.round(sh.acceptedRiskShare * 100)} %) — две доли отдельно, не сумма.`,
    `Fixed: ${sh.byStatus.fixed} (${Math.round(sh.fixedShare * 100)} %) · risk accepted: ${sh.byStatus.accepted_risk} (${Math.round(sh.acceptedRiskShare * 100)} %) — two separate shares, never summed.`), '');
  L.push(tr('| Признак | Статус | Карточек |', '| Signal | Status | Cards |'), '|---|---|---|');
  for (const c of doc.coverage) L.push(`| ${c.signal} ${signalName(c.signal)} | ${coverageText(c)}${c.note !== undefined ? `; ${escMd(c.note)}` : ''} | ${c.cards} |`);
  L.push('');
  for (const c of shown) {
    L.push(`### ${c.id} · ${sevWord(c.severity)} · ${escMd(c.title)}`, '');
    L.push(tr(`**Важность:** ${sevWord(c.severity)} — ${escMd(c.severity_basis)}`, `**Severity:** ${sevWord(c.severity)} — ${escMd(c.severity_basis)}`), '');
    L.push(tr(`**Объём через точку:** ${volumeText(c)}`, `**Volume through the point:** ${volumeText(c)}`), '');
    if (c.precedent !== null) L.push(tr(`**Прецедент:** ${c.precedent.date}, обнаружили через ${c.precedent.detected_after_days} дн. (${escMd(c.precedent.ref)})`, `**Precedent:** ${c.precedent.date}, detected after ${c.precedent.detected_after_days} days (${escMd(c.precedent.ref)})`), '');
    if (c.where.length > 0) L.push(tr(`**Где:** ${c.where.map(escMd).join(', ')}`, `**Where:** ${c.where.map(escMd).join(', ')}`), '');
    L.push(tr('**Доказательства:**', '**Evidence:**'));
    for (const e of c.evidence) L.push(`- ${escMd(e.source)} ${escMd(e.ref)}: ${escMd(e.fact)}`);
    L.push('');
    L.push(tr(`**Что сломается:** ${escMd(c.breaks)}`, `**What breaks:** ${escMd(c.breaks)}`), '');
    L.push(tr(`**Спросить** (${escMd(c.ask.who)}): ${escMd(c.ask.question)}`, `**Ask** (${escMd(c.ask.who)}): ${escMd(c.ask.question)}`), '');
    if (c.ask_volume !== undefined) L.push(tr(`**Спросить про объём** (${escMd(c.ask_volume.who)}): ${escMd(c.ask_volume.question)}`, `**Ask about the volume** (${escMd(c.ask_volume.who)}): ${escMd(c.ask_volume.question)}`), '');
    L.push(tr(`**Проверка исправления:** ${escMd(c.verify_fix)}`, `**Check of the fix:** ${escMd(c.verify_fix)}`), '');
    if (c.placement !== null) L.push(tr(`**Размещение:** ${placementWord(c.placement.option)} — ${escMd(c.placement.basis)}`, `**Placement:** ${placementWord(c.placement.option)} — ${escMd(c.placement.basis)}`), '');
    if (c.decision !== undefined) L.push(tr(`**Риск принят:** ${escMd(c.decision.decided_by)}, причина: ${escMd(c.decision.why)}; пересмотреть до ${c.decision.review_by}`, `**Risk accepted:** ${escMd(c.decision.decided_by)}, because: ${escMd(c.decision.why)}; review by ${c.decision.review_by}`), '');
    const last = c.history !== undefined && c.history.length > 0 ? c.history[c.history.length - 1]! : null;
    const why = last !== null ? ` (${last.at}: ${escMd(last.reason)})` : '';
    L.push(tr(`Статус: ${c.status}${why} · уровень: ${c.level} · ключ: ${escMd(c.key)}`, `Status: ${c.status}${why} · level: ${c.level} · key: ${escMd(c.key)}`), '');
  }
  const rest = doc.cards.length - shown.length;
  if (rest > 0) L.push(tr(`Ещё карточек: ${rest} — в signals.json.`, `${rest} more card(s) in signals.json.`), '');
  return L.join('\n');
}
