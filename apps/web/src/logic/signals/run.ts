/**
 * `ops signals` core: every detector over the inputs → signals.json (numbered cards, coverage) and cards.md (blind
 * zones first, then top-N by severity). Deterministic: the same inputs and params give the same bytes.
 * Reads only the normalised formats (automation_map, manual_map, intake evidence): knowledge of a concrete system
 * (a CRM, a booking tool) lives in its adapter, never here.
 */
import { tr } from '@ops/core';
import { DETECTORS, runDetector } from './detect.js';
import type { SignalParams } from './params.js';
import { CARD_STATUSES, SIGNAL_CODES, type CardDraft, type CardStatus, type CoverageRow, type SignalCard, type SignalCode, type SignalInput, type SignalsDoc } from './types.js';

const SEV_RANK = { high: 0, medium: 1, low: 2 } as const;
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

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

/** inputs: what the run read (file names, counts), copied into the document as is */
export function runSignals(input: SignalInput, params: SignalParams, inputs: SignalsDoc['inputs'], lang: 'ru' | 'en'): SignalsDoc {
  const coverage: CoverageRow[] = [];
  const all: SignalCard[] = [];
  for (const d of DETECTORS) {
    const r = runDetector(d, input, params);
    if (r.status !== 'ran') {
      coverage.push({ signal: d.code, status: r.status, needs: d.needs, ...(r.status === 'no_data' ? { missing: r.missing } : {}), cards: 0 });
      continue;
    }
    const drafts = [...r.cards].sort((a, b) => cmp(a.subject, b.subject));
    drafts.forEach((c: CardDraft, i) => all.push({ id: `${d.code}-${String(i + 1).padStart(3, '0')}`, key: `${d.code}:${c.subject}`, ...c }));
    coverage.push({ signal: d.code, status: 'ran', needs: d.needs, cards: drafts.length });
  }
  const order = (c: SignalCard): number => SIGNAL_CODES.indexOf(c.signal);
  all.sort((a, b) => SEV_RANK[a.severity] - SEV_RANK[b.severity] || order(a) - order(b) || cmp(a.subject, b.subject));
  return { kind: 'signals', version: 1, lang, inputs, params: params as unknown as SignalsDoc['params'], coverage, cards: all };
}

const sevWord = (s: SignalCard['severity']): string => ({ high: tr('высокая', 'high'), medium: tr('средняя', 'medium'), low: tr('низкая', 'low') }[s]);
const dataWord = (d: string): string => ({ scan: 'scan', trace: 'trace', intake: 'intake', cash: tr('касса', 'cash'), exports: tr('выгрузки двух источников', 'exports of two sources') } as Record<string, string>)[d] ?? d;

function coverageText(c: CoverageRow): string {
  if (c.status === 'ran') return tr('проверен', 'checked');
  if (c.status === 'skeleton') return tr('каркас: данные есть, правило — на следующем этапе', 'skeleton: the data is there, the rule comes in a later stage');
  return tr(`нет данных (E_SIGNAL_NO_DATA): нужно ${(c.missing ?? []).map(dataWord).join(', ')}`, `no data (E_SIGNAL_NO_DATA): needs ${(c.missing ?? []).map(dataWord).join(', ')}`);
}

const CTRL = /[\u0000-\u001f\u007f]+/g;
/**
 * Text from the sources (titles, facts, refs, ids) is data, never markup: control characters become spaces and every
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

const ALL_DATA = ['scan', 'trace', 'intake', 'cash', 'exports'] as const;

/** cards.md: blind zones first, then the status shares, the coverage and the first `top` cards by severity */
export function renderCards(doc: SignalsDoc, top: number): string {
  const shown = doc.cards.slice(0, top);
  const L: string[] = [];
  L.push(tr('# Карточки сигналов', '# Signal cards'), '');
  // blind zones before any finding, so that "no card" is never read as "no problem"
  const given = new Set<string>([...(doc.inputs.scan !== undefined ? ['scan'] : []), ...(doc.inputs.trace !== undefined ? ['trace'] : []), ...((doc.inputs.intake ?? []).length > 0 ? ['intake'] : [])]);
  const notGiven = ALL_DATA.filter((d) => !given.has(d));
  const notRun = doc.coverage.filter((c) => c.status !== 'ran');
  L.push(tr('## Слепые зоны', '## Blind zones'), '');
  L.push(tr('Нет карточки — не значит нет проблемы. Здесь не смотрели:', 'No card does not mean no problem. Not looked at here:'), '');
  L.push(tr(`- **источники не подключены:** ${notGiven.length > 0 ? notGiven.map(dataWord).join(', ') : '—'}`, `- **sources not connected:** ${notGiven.length > 0 ? notGiven.map(dataWord).join(', ') : '—'}`));
  L.push(tr(`- **признаки не проверены:** ${notRun.length > 0 ? notRun.map((c) => `${c.signal} — ${coverageText(c)}`).join('; ') : '—'}`, `- **signals not checked:** ${notRun.length > 0 ? notRun.map((c) => `${c.signal} — ${coverageText(c)}`).join('; ') : '—'}`));
  L.push(tr('- **всегда:** знание в головах и то, чего нет ни в одной подключённой системе, скан не видит — только вопросы людям.', '- **always:** knowledge in heads, and whatever no connected system holds, is invisible to a scan — only questions to people reach it.'), '');
  const sh = statusShares(doc.cards);
  L.push(tr('## Карточки', '## Cards'), '');
  L.push(tr(`Карточек: ${doc.cards.length}; ниже первые ${shown.length} по последствиям. Каждая карточка — повод спросить, не вывод: подтвердите её чтением контекста и ответом человека.`,
    `Cards: ${doc.cards.length}; the first ${shown.length} by consequence are below. A card is a reason to ask, not a conclusion: confirm it by reading the context and by a person's answer.`), '');
  L.push(tr(`Исправлено (fixed): ${sh.byStatus.fixed} (${Math.round(sh.fixedShare * 100)} %) · риск принят (accepted_risk): ${sh.byStatus.accepted_risk} (${Math.round(sh.acceptedRiskShare * 100)} %) — две доли отдельно, не сумма.`,
    `Fixed: ${sh.byStatus.fixed} (${Math.round(sh.fixedShare * 100)} %) · risk accepted: ${sh.byStatus.accepted_risk} (${Math.round(sh.acceptedRiskShare * 100)} %) — two separate shares, never summed.`), '');
  L.push(tr('| Признак | Статус | Карточек |', '| Signal | Status | Cards |'), '|---|---|---|');
  for (const c of doc.coverage) L.push(`| ${c.signal} ${signalName(c.signal)} | ${coverageText(c)} | ${c.cards} |`);
  L.push('');
  for (const c of shown) {
    L.push(`### ${c.id} · ${sevWord(c.severity)} · ${escMd(c.title)}`, '');
    if (c.where.length > 0) L.push(tr(`**Где:** ${c.where.map(escMd).join(', ')}`, `**Where:** ${c.where.map(escMd).join(', ')}`), '');
    L.push(tr('**Доказательства:**', '**Evidence:**'));
    for (const e of c.evidence) L.push(`- ${escMd(e.source)} ${escMd(e.ref)}: ${escMd(e.fact)}`);
    L.push('');
    L.push(tr(`**Что сломается:** ${escMd(c.breaks)}`, `**What breaks:** ${escMd(c.breaks)}`), '');
    L.push(tr(`**Спросить** (${escMd(c.ask.who)}): ${escMd(c.ask.question)}`, `**Ask** (${escMd(c.ask.who)}): ${escMd(c.ask.question)}`), '');
    L.push(tr(`**Проверка исправления:** ${escMd(c.verify_fix)}`, `**Check of the fix:** ${escMd(c.verify_fix)}`), '');
    if (c.decision !== undefined) L.push(tr(`**Риск принят:** ${escMd(c.decision.decided_by)}, причина: ${escMd(c.decision.why)}; пересмотреть до ${c.decision.review_by}`, `**Risk accepted:** ${escMd(c.decision.decided_by)}, because: ${escMd(c.decision.why)}; review by ${c.decision.review_by}`), '');
    const last = c.history !== undefined && c.history.length > 0 ? c.history[c.history.length - 1]! : null;
    const why = last !== null ? ` (${last.at}: ${escMd(last.reason)})` : '';
    L.push(tr(`Статус: ${c.status}${why} · уровень: ${c.level} · ключ: ${escMd(c.key)}`, `Status: ${c.status}${why} · level: ${c.level} · key: ${escMd(c.key)}`), '');
  }
  const rest = doc.cards.length - shown.length;
  if (rest > 0) L.push(tr(`Ещё карточек: ${rest} — в signals.json.`, `${rest} more card(s) in signals.json.`), '');
  return L.join('\n');
}
