/**
 * `ops answers` core: people's answers (a form) → card statuses. Rules (the owner's, 01.12):
 *  - a status changes only with a reason and a date, and every change is appended to the card's history;
 *  - a card is never deleted (there is no "delete" status; `false` keeps the card with its reason);
 *  - `fixed` only when a rescan shows the sign gone (the card's key in the rescan's `gone`);
 *  - `accepted_risk` only with who decided, why, and when to look again;
 *  - the card's dates follow: asked, decided (confirmed / false / accepted_risk), fixed.
 * Pure: the document is copied, never changed in place.
 */
import { tr } from '@ops/core';
import { parseCsv } from '../import-log.js';
import { CARD_STATUSES, type CardStatus, type SignalCard, type SignalsDoc, type StatusChange } from './types.js';

export interface AnswerRow { line: number; card: string; status: string; reason: string; by: string; date: string; decided_by: string; why: string; review_by: string; ref: string }
export interface Rejected { line: number; card: string; code: string; why: string }
export interface Applied { line: number; card: string; from: CardStatus; to: CardStatus }

const COLS = ['card', 'status', 'reason', 'by', 'date', 'decided_by', 'why', 'review_by', 'ref'] as const;
const REQUIRED = ['card', 'status', 'reason', 'date'] as const;
const CODE = /^[A-Za-z0-9_.:-]+$/;
const DATE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

/** CSV (header row with the columns above, any order) or JSON (an array of objects, or {answers: [...]}) */
export function parseAnswersForm(text: string, file: string): { rows: AnswerRow[] } | { error: string } {
  const t = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const trimmed = t.trim();
  const row = (o: Record<string, unknown>, line: number): AnswerRow => {
    const g = (k: string): string => (o[k] === undefined || o[k] === null ? '' : String(o[k]).trim());
    return { line, card: g('card'), status: g('status'), reason: g('reason'), by: g('by'), date: g('date'), decided_by: g('decided_by'), why: g('why'), review_by: g('review_by'), ref: g('ref') };
  };
  if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
    let raw: unknown;
    try { raw = JSON.parse(trimmed); } catch (e) { return { error: tr(`${file}: не JSON (${e instanceof Error ? e.message : String(e)})`, `${file}: not JSON (${e instanceof Error ? e.message : String(e)})`) }; }
    const list = Array.isArray(raw) ? raw : (raw as { answers?: unknown }).answers;
    if (!Array.isArray(list) || list.some((x) => x === null || typeof x !== 'object' || Array.isArray(x))) return { error: tr(`${file}: нужен массив ответов [{card, status, reason, date, …}]`, `${file}: an array of answers [{card, status, reason, date, …}] is required`) };
    return { rows: list.map((x, i) => row(x as Record<string, unknown>, i + 1)) };
  }
  const rows = parseCsv(t, ',');
  const head = (rows[0] ?? []).map((h) => h.trim().toLowerCase());
  const miss = REQUIRED.filter((c) => !head.includes(c));
  if (miss.length > 0) return { error: tr(`${file}: в заголовке нет колонок ${miss.join(', ')} (нужны ${COLS.join(',')})`, `${file}: the header lacks ${miss.join(', ')} (columns: ${COLS.join(',')})`) };
  const out: AnswerRow[] = [];
  rows.slice(1).forEach((r, i) => {
    if (r.every((c) => c.trim() === '')) return;
    out.push(row(Object.fromEntries(head.map((h, k) => [h, r[k] ?? ''])), i + 2));
  });
  return { rows: out };
}

export function applyAnswers(doc: SignalsDoc, rows: readonly AnswerRow[], rescan: { gone: ReadonlySet<string> } | null): { doc: SignalsDoc; applied: Applied[]; rejected: Rejected[] } {
  const cards: SignalCard[] = doc.cards.map((c) => ({ ...c, ...(c.history !== undefined ? { history: [...c.history] } : {}) }));
  const find = (ref: string): SignalCard | undefined => cards.find((c) => c.key === ref || c.id === ref);
  const applied: Applied[] = []; const rejected: Rejected[] = [];
  for (const r of rows) {
    const no = (code: string, ru: string, en: string): void => { rejected.push({ line: r.line, card: r.card, code, why: tr(ru, en) }); };
    const c = find(r.card);
    if (c === undefined) { no('E_ANSWERS_CARD', `нет карточки ${r.card} (id или ключ из signals.json)`, `no card ${r.card} (an id or a key from signals.json)`); continue; }
    if (!(CARD_STATUSES as readonly string[]).includes(r.status)) { no('E_ANSWERS_STATUS', `статус «${r.status}» — нужен один из ${CARD_STATUSES.join(' | ')}; карточки не удаляются`, `status "${r.status}": one of ${CARD_STATUSES.join(' | ')} is required; cards are never deleted`); continue; }
    if (r.reason === '') { no('E_ANSWERS_REASON', 'без причины статус не меняется', 'a status does not change without a reason'); continue; }
    if (!DATE.test(r.date)) { no('E_ANSWERS_DATE', `дата «${r.date}» — нужна ГГГГ-ММ-ДД`, `date "${r.date}": YYYY-MM-DD is required`); continue; }
    if (r.by !== '' && !CODE.test(r.by)) { no('E_ANSWERS_ROW', `by «${r.by}» — нужен код человека, не имя`, `by "${r.by}": a person code is required, not a name`); continue; }
    const to = r.status as CardStatus;
    if (to === c.status) { no('E_ANSWERS_SAME', `у ${c.key} уже статус ${to}`, `${c.key} already has status ${to}`); continue; }
    if (to === 'fixed' && !(rescan?.gone.has(c.key) ?? false)) {
      no('E_ANSWERS_FIXED', rescan === null ? 'fixed — только по rescan: передайте --rescan <конверт ops rescan>, где этот признак исчез' : `в rescan признак ${c.key} не исчез — fixed нельзя`, rescan === null ? 'fixed only on a rescan: pass --rescan <an ops rescan envelope> where this sign is gone' : `the rescan does not show ${c.key} gone — fixed is not allowed`);
      continue;
    }
    if (to === 'accepted_risk' && (!CODE.test(r.decided_by) || r.why === '' || !DATE.test(r.review_by))) {
      no('E_ANSWERS_DECISION', 'accepted_risk — нужны decided_by (код), why и review_by (ГГГГ-ММ-ДД)', 'accepted_risk needs decided_by (a code), why and review_by (YYYY-MM-DD)');
      continue;
    }
    const change: StatusChange = { at: r.date, from: c.status, to, reason: r.reason, ...(r.by !== '' ? { by: r.by } : {}), ...(r.ref !== '' ? { ref: r.ref } : {}) };
    c.history = [...(c.history ?? []), change];
    applied.push({ line: r.line, card: c.key, from: c.status, to });
    c.status = to;
    if (to === 'accepted_risk') c.decision = { kind: 'accepted_risk', decided_by: r.decided_by, why: r.why, review_by: r.review_by };
    else delete c.decision;
    // dates of the card: when it was asked, decided (confirmed / false / accepted risk) and fixed; the first date stays
    const d = { ...c.dates };
    if (to === 'asked') d.asked ??= r.date;
    if (to === 'confirmed' || to === 'false' || to === 'accepted_risk') d.decided ??= r.date;
    if (to === 'fixed') { d.decided ??= r.date; d.fixed = r.date; }
    c.dates = d;
  }
  return { doc: { ...doc, cards }, applied, rejected };
}
