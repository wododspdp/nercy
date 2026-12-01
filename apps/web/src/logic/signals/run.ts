/**
 * `ops signals` core: every detector over the inputs → signals.json (numbered cards, coverage) and cards.md (top-N by
 * severity). Deterministic: the same inputs and params give the same bytes.
 */
import { tr } from '@ops/core';
import { DETECTORS, runDetector } from './detect.js';
import type { SignalParams } from './params.js';
import { SIGNAL_CODES, type CardDraft, type CoverageRow, type SignalCard, type SignalCode, type SignalInput, type SignalsDoc } from './types.js';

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

/** cards.md: the same fields in words, the first `top` cards by severity */
export function renderCards(doc: SignalsDoc, top: number): string {
  const shown = doc.cards.slice(0, top);
  const L: string[] = [];
  L.push(tr('# Карточки сигналов', '# Signal cards'), '');
  L.push(tr(`Карточек: ${doc.cards.length}; ниже первые ${shown.length} по последствиям. Каждая карточка — повод спросить, не вывод: подтвердите её чтением контекста и ответом человека.`,
    `Cards: ${doc.cards.length}; the first ${shown.length} by consequence are below. A card is a reason to ask, not a conclusion: confirm it by reading the context and by a person's answer.`), '');
  L.push(tr('| Признак | Статус | Карточек |', '| Signal | Status | Cards |'), '|---|---|---|');
  for (const c of doc.coverage) L.push(`| ${c.signal} ${signalName(c.signal)} | ${coverageText(c)} | ${c.cards} |`);
  L.push('');
  for (const c of shown) {
    L.push(`### ${c.id} · ${sevWord(c.severity)} · ${c.title}`, '');
    if (c.where.length > 0) L.push(tr(`**Где:** ${c.where.join(', ')}`, `**Where:** ${c.where.join(', ')}`), '');
    L.push(tr('**Доказательства:**', '**Evidence:**'));
    for (const e of c.evidence) L.push(`- ${e.source} \`${e.ref}\`: ${e.fact}`);
    L.push('');
    L.push(tr(`**Что сломается:** ${c.breaks}`, `**What breaks:** ${c.breaks}`), '');
    L.push(tr(`**Спросить** (${c.ask.who}): ${c.ask.question}`, `**Ask** (${c.ask.who}): ${c.ask.question}`), '');
    L.push(tr(`**Проверка исправления:** ${c.verify_fix}`, `**Check of the fix:** ${c.verify_fix}`), '');
    L.push(tr(`Статус: ${c.status} · уровень: ${c.level} · ключ: \`${c.key}\``, `Status: ${c.status} · level: ${c.level} · key: \`${c.key}\``), '');
  }
  const rest = doc.cards.length - shown.length;
  if (rest > 0) L.push(tr(`Ещё карточек: ${rest} — в signals.json.`, `${rest} more card(s) in signals.json.`), '');
  return L.join('\n');
}
