/**
 * Evidence intake for informal functions (`ops intake`): deterministic, no LLM.
 *
 * Blind runs showed that most informal functions of employees are known only from interviews and work chats, while the
 * tool read only documents. This module turns those two sources into one evidence package (`ops-intake-evidence`) that
 * an agent or a person then reads to name the functions:
 *
 *  - `interviewScript` — a short interview per role (fixed questions Q1…Q7) and an empty answer form (CSV);
 *  - `interviewEvidence` — the filled form → claims with a confirmation level: `said` (no case), `case` (a dated case),
 *    `record` (a reference to a journal entry / message). A `said` claim is marked as not a basis for a decision;
 *  - `chatEvidence` — a Telegram Desktop export (`result.json`) → per-participant signals (messages, off-hours share,
 *    photos, files, who replies to whom, the "hub", commitment / assignment / money messages), each with message refs.
 *
 * People appear only as codes from the roles file (unmapped chat participants get `U1`, `U2`, … in order of first
 * message); names never reach the output. Message text reaches the output only as short masked quotes, and only on request.
 * Human-readable strings go through `tr(ru, en)`; codes, ids, numbers and the order of items do not depend on the language.
 */
import { tr } from '@ops/core';

export const EVIDENCE_KIND = 'ops-intake-evidence';
export const EVIDENCE_VERSION = 1;

/* ── roles file ─────────────────────────────────────────────────────── */

export interface IntakePerson { code: string; chat: string[] }
export interface IntakeRole { role: string; title: string; people: IntakePerson[] }

const CODE_RE = /^[\p{L}\p{N}_.-]{1,32}$/u;

/**
 * Roles file → roles. JSON: `{roles: [{role, title?, people?: [{code, chat?: [from_id | name…]} | "code"]}]}` or the
 * array itself. CSV: columns `role` (required), `title`, `person_code`, `chat` (identifiers separated by `|`); one row
 * per person, rows of one role are merged.
 */
export function parseRoles(text: string): { roles: IntakeRole[] } | { error: string } {
  const t = stripBom(text);
  const byRole = new Map<string, IntakeRole>();
  const add = (role: string, title: string, code: string, chat: string[], where: string): string | null => {
    if (role === '') return tr(`${where}: пустая роль`, `${where}: empty role`);
    let r = byRole.get(role);
    if (r === undefined) { r = { role, title: title !== '' ? title : role, people: [] }; byRole.set(role, r); }
    else if (title !== '' && r.title === r.role) r.title = title;
    if (code === '') return null;
    if (!CODE_RE.test(code)) return tr(`${where}: код «${code}» — буквы, цифры, _ . - (до 32), без пробелов`, `${where}: code "${code}" — letters, digits, _ . - (up to 32), no spaces`);
    r.people.push({ code, chat: chat.map((c) => c.trim()).filter((c) => c !== '') });
    return null;
  };
  if (/^\s*[[{]/.test(t)) {
    let j: unknown;
    try { j = JSON.parse(t); } catch (e) { return { error: tr(`файл ролей — не JSON: ${errText(e)}`, `roles file is not JSON: ${errText(e)}`) }; }
    const list = Array.isArray(j) ? j : (j as { roles?: unknown } | null)?.roles;
    if (!Array.isArray(list)) return { error: tr('файл ролей: нужен {roles: [...]} или массив ролей', 'roles file: expected {roles: [...]} or an array of roles') };
    for (let i = 0; i < list.length; i++) {
      const x = (list[i] ?? {}) as { role?: unknown; title?: unknown; people?: unknown };
      const where = `roles[${i}]`;
      const role = str(x.role); const title = str(x.title);
      const people = x.people === undefined ? [] : x.people;
      if (!Array.isArray(people)) return { error: tr(`${where}.people — не массив`, `${where}.people is not an array`) };
      const e0 = add(role, title, '', [], where); if (e0 !== null) return { error: e0 };
      for (let k = 0; k < people.length; k++) {
        const p = people[k] as unknown;
        const code = typeof p === 'string' ? p.trim() : str((p as { code?: unknown } | null)?.code);
        const chatRaw = typeof p === 'string' ? [] : (p as { chat?: unknown } | null)?.chat;
        const chat = Array.isArray(chatRaw) ? chatRaw.map((c) => String(c)) : typeof chatRaw === 'string' ? [chatRaw] : [];
        if (code === '') return { error: tr(`${where}.people[${k}]: нет кода`, `${where}.people[${k}]: no code`) };
        const e = add(role, title, code, chat, `${where}.people[${k}]`); if (e !== null) return { error: e };
      }
    }
  } else {
    const table = splitTable(t);
    if (table === null) return { error: tr('файл ролей CSV: нужна колонка role (и по желанию title, person_code, chat)', 'roles CSV: a role column is required (optional: title, person_code, chat)') };
    const { head, rows } = table;
    const col = (name: string): number => head.indexOf(name);
    if (col('role') < 0) return { error: tr('файл ролей CSV: нет колонки role', 'roles CSV: no role column') };
    for (const r of rows) {
      const get = (name: string): string => { const i = col(name); return i < 0 ? '' : (r.cells[i] ?? '').trim(); };
      const e = add(get('role'), get('title'), get('person_code'), get('chat').split('|'), tr(`строка ${r.line}`, `line ${r.line}`));
      if (e !== null) return { error: e };
    }
  }
  const roles = [...byRole.values()];
  if (roles.length === 0) return { error: tr('в файле ролей нет ни одной роли', 'the roles file has no roles') };
  const seenCode = new Map<string, string>(); const seenChat = new Map<string, string>();
  for (const r of roles) for (const p of r.people) {
    if (seenCode.has(p.code)) return { error: tr(`код «${p.code}» повторён`, `code "${p.code}" repeated`) };
    seenCode.set(p.code, r.role);
    for (const c of p.chat) {
      const k = c.toLowerCase();
      const was = seenChat.get(k);
      if (was !== undefined && was !== p.code) return { error: tr(`идентификатор чата у двух кодов: ${was} и ${p.code}`, `a chat identifier belongs to two codes: ${was} and ${p.code}`) };
      seenChat.set(k, p.code);
    }
  }
  return { roles };
}

/* ── interview script ───────────────────────────────────────────────── */

export interface InterviewQuestion { id: string; key: string; text: string; why: string }

/** Fixed questions — ids are stable (the answer form refers to them). */
export function interviewQuestions(): InterviewQuestion[] {
  return [
    { id: 'Q1', key: 'beyond', text: tr('Что вы делаете сверх того, что записано в регламенте или должностной? Назовите 2–3 дела.', 'What do you do beyond what the procedure or job description says? Name 2–3 things.'), why: tr('сама функция', 'the function itself') },
    { id: 'Q2', key: 'absence', text: tr('Что сломается или застрянет, если вас не будет неделю?', 'What breaks or gets stuck if you are away for a week?'), why: tr('цена отсутствия', 'cost of absence') },
    { id: 'Q3', key: 'noticer', text: tr('Кто это заметит первым и через сколько времени?', 'Who notices first, and how soon?'), why: tr('кто зависит', 'who depends on it') },
    { id: 'Q4', key: 'trace', text: tr('Где это видно в записях: журнал, таблица, сообщение в чате? Дайте ссылку или номер.', 'Where does it show in records: a log, a sheet, a chat message? Give a link or a number.'), why: tr('ссылка на запись', 'reference to a record') },
    { id: 'Q5', key: 'lastCase', text: tr('Последний конкретный случай: что произошло и когда (дата)?', 'The last concrete case: what happened and when (date)?'), why: tr('случай с датой', 'a dated case') },
    { id: 'Q6', key: 'others', text: tr('Кто ещё так делает или может вас подменить?', 'Who else does this or can stand in for you?'), why: tr('единственная точка или нет', 'single point or not') },
    { id: 'Q7', key: 'effort', text: tr('Как часто это бывает и сколько времени занимает в неделю?', 'How often does it happen and how much time does it take per week?'), why: tr('нагрузка', 'load') },
  ];
}

export const FORM_COLUMNS = ['role', 'person_code', 'question_id', 'answer', 'case_date', 'evidence_ref'] as const;

export interface InterviewScript { questions: InterviewQuestion[]; roles: Array<{ role: string; title: string; people: string[] }>; markdown: string; form: string; formRows: number }

export function interviewScript(roles: readonly IntakeRole[], opts: { title?: string; date?: string } = {}): InterviewScript {
  const qs = interviewQuestions();
  const md: string[] = [];
  md.push(`# ${opts.title ?? tr('Короткое интервью: работа сверх регламента', 'Short interview: work beyond the procedure')}`, '');
  if (opts.date !== undefined) md.push(tr(`Дата: ${opts.date}`, `Date: ${opts.date}`), '');
  md.push(tr('Как вести', 'How to run it'), '');
  md.push(
    tr('- 15–20 минут, один человек за раз. Записывайте ответ близко к словам человека.', '- 15–20 minutes, one person at a time. Write the answer close to the person\'s own words.'),
    tr('- На каждое «делаю» просите последний конкретный случай с датой и где это видно (журнал, таблица, сообщение).', '- For every "I do" ask for the last concrete case with a date and where it shows (log, sheet, message).'),
    tr('- Без случая утверждение остаётся «со слов» — решение по нему не принимается.', '- Without a case a claim stays "said only" — no decision is made on it.'),
    tr('- Имён коллег в бланк не пишите — только коды из списка ролей.', '- Do not write colleagues\' names into the form — only codes from the roles list.'),
    '',
  );
  for (const r of roles) {
    md.push(`## ${tr('Роль', 'Role')}: ${r.title}${r.title !== r.role ? ` (\`${r.role}\`)` : ''}`, '');
    if (r.people.length > 0) md.push(tr(`Кого спрашивать: ${r.people.map((p) => p.code).join(', ')}`, `Whom to ask: ${r.people.map((p) => p.code).join(', ')}`), '');
    qs.forEach((q, i) => md.push(`${i + 1}. **${q.id}** ${q.text}`));
    md.push('');
  }
  md.push(`## ${tr('Бланк ответов', 'Answer form')}`, '');
  md.push(tr(
    `Колонки: ${FORM_COLUMNS.join(', ')}. Одна строка — один ответ на один вопрос. case_date — дата случая (ГГГГ-ММ-ДД или ДД.ММ.ГГГГ), evidence_ref — ссылка на запись (номер сообщения, строка журнала, ссылка). Пустой answer — вопрос не задан.`,
    `Columns: ${FORM_COLUMNS.join(', ')}. One row is one answer to one question. case_date is the date of the case (YYYY-MM-DD or DD.MM.YYYY), evidence_ref is a reference to a record (message number, log line, link). An empty answer means the question was not asked.`,
  ), '');
  const rows: string[][] = [];
  for (const r of roles) {
    const people = r.people.length > 0 ? r.people.map((p) => p.code) : [''];
    for (const p of people) for (const q of qs) rows.push([r.role, p, q.id, '', '', '']);
  }
  const form = [FORM_COLUMNS.join(','), ...rows.map((x) => x.map(csvCell).join(','))].join('\n') + '\n';
  return { questions: qs, roles: roles.map((r) => ({ role: r.role, title: r.title, people: r.people.map((p) => p.code) })), markdown: md.join('\n'), form, formRows: rows.length };
}

/* ── evidence document ──────────────────────────────────────────────── */

/** `said` — only words; `case` — a dated case; `record` — a reference to a record (journal entry, message). */
export type EvidenceLevel = 'said' | 'case' | 'record';
export type SignalCode =
  | 'I_CLAIM'
  | 'S_MESSAGES' | 'S_OFF_HOURS' | 'S_PHOTOS' | 'S_FILES' | 'S_REPLIES_TO' | 'S_REPLIED_BY' | 'S_HUB'
  | 'S_COMMITMENT' | 'S_ASSIGNMENT' | 'S_MONEY';

export interface EvidenceItem {
  /** stable id: `iv:<person>:<question>[#k]` / `ch:<person>:<signal>` */
  id: string;
  source: 'interview' | 'chat';
  signal: SignalCode;
  role: string | null;
  person: string;
  /** interview: the question id */
  question?: string;
  /** interview: the answer as written; chat: a short description of the signal */
  statement: string;
  level: EvidenceLevel;
  /** false for `said`: not a basis for a decision */
  decisionGrade: boolean;
  caseDate?: string;
  /** references: interview — the form's evidence_ref; chat — `msg:<id>` (at most `maxRefs`, all are counted in refsTotal) */
  evidenceRef: string[];
  refsTotal?: number;
  value?: number;
  share?: number;
  partners?: Array<{ person: string; n: number }>;
  quotes?: Array<{ ref: string; text: string }>;
  note?: string;
}

export interface EvidenceDoc {
  kind: typeof EVIDENCE_KIND;
  version: typeof EVIDENCE_VERSION;
  source: { type: 'interviews' | 'chat'; file: string };
  params?: Record<string, unknown>;
  people: Array<{ code: string; role: string | null; messages?: number }>;
  summary: { items: number; byLevel: Record<EvidenceLevel, number>; bySignal: Partial<Record<SignalCode, number>> };
  items: EvidenceItem[];
}

function summarize(items: readonly EvidenceItem[]): EvidenceDoc['summary'] {
  const byLevel: Record<EvidenceLevel, number> = { said: 0, case: 0, record: 0 };
  const bySignal: Partial<Record<SignalCode, number>> = {};
  for (const i of items) { byLevel[i.level]++; bySignal[i.signal] = (bySignal[i.signal] ?? 0) + 1; }
  return { items: items.length, byLevel, bySignal };
}

export const noDecisionNote = (): string => tr('со слов, без случая — решение по нему не принимается', 'said only, no case — not a basis for a decision');

/* ── interview answers ──────────────────────────────────────────────── */

export interface RejectedRow { line: number; why: string }
export interface InterviewImport { doc: EvidenceDoc; rejected: RejectedRow[]; unanswered: number; badDates: RejectedRow[] }

export function interviewEvidence(text: string, file: string): InterviewImport | { error: string } {
  const table = splitTable(stripBom(text), ['role', 'person_code', 'question_id', 'answer']);
  if (table === null) return { error: tr(`шапка бланка не та: нужны колонки ${FORM_COLUMNS.join(',')}`, `wrong form header: columns ${FORM_COLUMNS.join(',')} are required`) };
  const { head, rows } = table;
  const col = (n: string): number => head.indexOf(n);
  const items: EvidenceItem[] = []; const rejected: RejectedRow[] = []; const badDates: RejectedRow[] = [];
  let unanswered = 0;
  const seen = new Map<string, number>();
  const people = new Map<string, string>();
  for (const r of rows) {
    const get = (n: string): string => { const i = col(n); return i < 0 ? '' : (r.cells[i] ?? '').trim(); };
    const role = get('role'); const person = get('person_code'); const q = get('question_id');
    const answer = get('answer'); const rawDate = get('case_date'); const ref = get('evidence_ref');
    if (answer === '' && rawDate === '' && ref === '') { unanswered++; continue; }
    if (role === '' || person === '' || q === '') {
      rejected.push({ line: r.line, why: tr(`нет ${[role === '' ? 'role' : '', person === '' ? 'person_code' : '', q === '' ? 'question_id' : ''].filter((x) => x !== '').join(', ')}`, `missing ${[role === '' ? 'role' : '', person === '' ? 'person_code' : '', q === '' ? 'question_id' : ''].filter((x) => x !== '').join(', ')}`) });
      continue;
    }
    if (!CODE_RE.test(person)) { rejected.push({ line: r.line, why: tr(`person_code «${person}» — код, а не имя (буквы, цифры, _ . -, без пробелов)`, `person_code "${person}" must be a code, not a name (letters, digits, _ . -, no spaces)`) }); continue; }
    if (answer === '') { rejected.push({ line: r.line, why: tr('есть дата или ссылка, но нет ответа', 'a date or reference without an answer') }); continue; }
    let caseDate: string | null = null;
    if (rawDate !== '') {
      caseDate = isoDate(rawDate);
      if (caseDate === null) badDates.push({ line: r.line, why: tr(`case_date «${rawDate}» не распознана (ГГГГ-ММ-ДД или ДД.ММ.ГГГГ) — считается без даты`, `case_date "${rawDate}" not recognised (YYYY-MM-DD or DD.MM.YYYY) — treated as no date`) });
    }
    const level: EvidenceLevel = ref !== '' ? 'record' : caseDate !== null ? 'case' : 'said';
    const base = `iv:${person}:${q}`;
    const k = (seen.get(base) ?? 0) + 1; seen.set(base, k);
    if (!people.has(person)) people.set(person, role);
    items.push({
      id: k === 1 ? base : `${base}#${k}`, source: 'interview', signal: 'I_CLAIM', role, person, question: q,
      statement: answer, level, decisionGrade: level !== 'said',
      ...(caseDate !== null ? { caseDate } : {}),
      evidenceRef: ref === '' ? [] : ref.split('|').map((x) => x.trim()).filter((x) => x !== ''),
      ...(level === 'said' ? { note: noDecisionNote() } : {}),
    });
  }
  const doc: EvidenceDoc = {
    kind: EVIDENCE_KIND, version: EVIDENCE_VERSION, source: { type: 'interviews', file },
    people: [...people.entries()].map(([code, role]) => ({ code, role })).sort((a, b) => cmp(a.code, b.code)),
    summary: summarize(items), items,
  };
  return { doc, rejected, unanswered, badDates };
}

/* ── Telegram Desktop chat export ───────────────────────────────────── */

export interface ChatMsg { id: string; from: string | null; fromName: string | null; date: string; text: string; photo: boolean; file: boolean; replyTo: string | null }
export type ChatParseError = { error: 'json' | 'shape' | 'full-export'; detail: string };

/** `text` of a message: a string or an array of strings and `{type, text}` segments. */
export function flattenText(t: unknown): string {
  if (typeof t === 'string') return t;
  if (Array.isArray(t)) return t.map((s) => (typeof s === 'string' ? s : s !== null && typeof s === 'object' && typeof (s as { text?: unknown }).text === 'string' ? (s as { text: string }).text : '')).join('');
  return '';
}

export function parseChatExport(text: string): { name: string | null; messages: ChatMsg[]; service: number } | ChatParseError {
  let j: unknown;
  try { j = JSON.parse(stripBom(text)); } catch (e) { return { error: 'json', detail: errText(e) }; }
  if (j === null || typeof j !== 'object' || Array.isArray(j)) return { error: 'shape', detail: tr('верхний уровень — не объект', 'the top level is not an object') };
  const o = j as { messages?: unknown; chats?: unknown; name?: unknown };
  if (!Array.isArray(o.messages)) {
    if (o.chats !== undefined) return { error: 'full-export', detail: tr('это выгрузка всего аккаунта (chats.list) — нужна выгрузка одного чата', 'this is a whole-account export (chats.list) — export a single chat') };
    return { error: 'shape', detail: tr('нет массива messages', 'no messages array') };
  }
  const messages: ChatMsg[] = []; let service = 0;
  for (const raw of o.messages) {
    const m = (raw ?? {}) as Record<string, unknown>;
    if (m['type'] !== undefined && m['type'] !== 'message') { service++; continue; }
    if (m['id'] === undefined || m['id'] === null) continue;
    const fromId = m['from_id'] === undefined || m['from_id'] === null ? null : String(m['from_id']);
    const fromName = typeof m['from'] === 'string' && m['from'].trim() !== '' ? m['from'].trim() : null;
    const media = typeof m['media_type'] === 'string' ? m['media_type'] : '';
    messages.push({
      id: String(m['id']),
      from: fromId ?? (fromName !== null ? `name:${fromName}` : null),
      fromName,
      date: typeof m['date'] === 'string' ? m['date'] : '',
      text: flattenText(m['text']),
      photo: m['photo'] !== undefined && m['photo'] !== null,
      // Telegram Desktop gives a sticker or a GIF a `file` field too; neither is a document
      file: media !== 'sticker' && media !== 'animation' && ((m['file'] !== undefined && m['file'] !== null) || media !== ''),
      replyTo: m['reply_to_message_id'] === undefined || m['reply_to_message_id'] === null ? null : String(m['reply_to_message_id']),
    });
  }
  return { name: typeof o.name === 'string' ? o.name : null, messages, service };
}

export interface ChatDict { commitment: string[]; assignment: string[]; money: string[] }

/** Default dictionaries (ru + en): word starts, case-insensitive; an entry without letters/digits (a currency sign) matches anywhere. */
export const DEFAULT_DICT: ChatDict = {
  commitment: ['сделаю', 'беру на себя', 'возьму', 'займусь', 'я сам', 'проконтролирую', 'привезу', 'заберу', 'отвезу', 'договорюсь', 'решу', 'проверю',
    "i'll", 'i will', 'on it', 'will do', "i'm on", 'i can take', "i'll take", 'leave it to me'],
  assignment: ['сделай', 'сделайте', 'возьми', 'возьмите', 'займись', 'займитесь', 'проверь', 'проверьте', 'нужно', 'надо', 'поручаю', 'кто может', 'кто возьм', 'срочно',
    'please', 'can you', 'could you', 'need you to', 'assign', 'who can', 'asap', 'urgent'],
  money: ['наличн', 'нал ', 'налом', 'перевод', 'перевёл', 'перевел', 'переведи', 'оплат', 'деньг', 'касс', 'сдач', 'руб', 'лари', 'долг', 'аванс', 'предоплат', 'залог', 'штраф', 'чек',
    'cash', 'transfer', 'paid', 'payment', 'pay ', 'money', 'invoice', 'deposit', 'refund', 'fine',
    '₽', '$', '€', '₾', '£'],
};

export function parseDict(text: string): { dict: Partial<ChatDict> } | { error: string } {
  let j: unknown;
  try { j = JSON.parse(stripBom(text)); } catch (e) { return { error: tr(`словарь — не JSON: ${errText(e)}`, `dictionary is not JSON: ${errText(e)}`) }; }
  if (j === null || typeof j !== 'object' || Array.isArray(j)) return { error: tr('словарь: нужен объект {commitment?, assignment?, money?}', 'dictionary: expected an object {commitment?, assignment?, money?}') };
  const out: Partial<ChatDict> = {};
  for (const [k, v] of Object.entries(j as Record<string, unknown>)) {
    if (k !== 'commitment' && k !== 'assignment' && k !== 'money') return { error: tr(`словарь: неизвестный ключ «${k}» (commitment, assignment, money)`, `dictionary: unknown key "${k}" (commitment, assignment, money)`) };
    if (!Array.isArray(v) || v.some((x) => typeof x !== 'string' || x.trim() === '')) return { error: tr(`словарь.${k}: нужен массив непустых строк`, `dictionary.${k}: expected an array of non-empty strings`) };
    out[k] = v as string[];
  }
  return { dict: out };
}

/** Dictionary → matcher: a word start for entries with letters, anywhere for symbol-only entries. */
export function dictMatcher(words: readonly string[]): (text: string) => boolean {
  const esc = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const lettered = words.filter((w) => /[\p{L}\p{N}]/u.test(w)).map((w) => esc(w.toLowerCase()));
  const symbols = words.filter((w) => !/[\p{L}\p{N}]/u.test(w));
  const re = lettered.length > 0 ? new RegExp(`(?<![\\p{L}\\p{N}_])(?:${lettered.join('|')})`, 'iu') : null;
  return (text: string): boolean => {
    const t = text.toLowerCase().replace(/[’`]/g, "'");
    return (re !== null && re.test(t)) || symbols.some((s) => t.includes(s));
  };
}

export interface WorkHours { start: number; end: number; days: number[] }

/** "9-18" → {start 9, end 18}; "22-6" is a night shift (wraps midnight). */
export function parseHours(s: string): { start: number; end: number } | null {
  const m = /^(\d{1,2})-(\d{1,2})$/.exec(s.trim());
  if (m === null) return null;
  const a = Number(m[1]); const b = Number(m[2]);
  if (a > 23 || b > 24 || a === b) return null;
  return { start: a, end: b };
}

/** "1-5" or "1,2,3,4,5,6" (ISO: 1 = Monday … 7 = Sunday). */
export function parseDays(s: string): number[] | null {
  const out = new Set<number>();
  for (const part of s.split(',')) {
    const m = /^\s*(\d)(?:-(\d))?\s*$/.exec(part);
    if (m === null) return null;
    const a = Number(m[1]); const b = m[2] === undefined ? a : Number(m[2]);
    if (a < 1 || a > 7 || b < 1 || b > 7 || b < a) return null;
    for (let d = a; d <= b; d++) out.add(d);
  }
  return [...out].sort((x, y) => x - y);
}

/** Local time of the export (Telegram Desktop writes local time without a zone) → hour and ISO weekday, or null. */
export function clockOf(date: string): { hour: number; weekday: number } | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(date);
  if (m === null) return null;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  if (Number.isNaN(d.getTime())) return null;
  const hour = Number(m[4]);
  if (hour > 23) return null;
  return { hour, weekday: ((d.getUTCDay() + 6) % 7) + 1 };
}

/**
 * Inside working hours: start ≤ hour < end on a working day. A night shift (start > end) wraps midnight, and the hours
 * after midnight belong to the day the shift started: Saturday 02:00 is Friday's shift.
 */
export function isWorkTime(c: { hour: number; weekday: number }, w: WorkHours): boolean {
  if (w.start < w.end) return w.days.includes(c.weekday) && c.hour >= w.start && c.hour < w.end;
  if (c.hour >= w.start) return w.days.includes(c.weekday);
  if (c.hour < w.end) return w.days.includes(c.weekday === 1 ? 7 : c.weekday - 1);
  return false;
}

export interface ChatOpts { hours: WorkHours; dict: ChatDict; quotes: boolean; maxRefs: number; hubShare: number }
export const CHAT_DEFAULTS = { hours: '9-18', days: '1-5', maxRefs: 20, hubShare: 0.4, quoteLen: 80 } as const;

export interface ChatImport { doc: EvidenceDoc; unmapped: number; undated: number; service: number; replyOutside: number; noSender: number }

const escRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/**
 * A name word → a pattern that also catches its case forms: a word of ≥ 4 letters matches by its stem (a final vowel,
 * й or ь dropped) plus up to three letters («Анна» → Анне, Анну, Анной; «Котов» → Котову, Котовым). Shorter words match
 * exactly. A simple stem match, not a morphology: it errs towards masking more.
 */
function nameWordPattern(w: string): string {
  if ([...w].length < 4 || !/^\p{L}+$/u.test(w)) return escRe(w);
  const stem = w.replace(/[аеёиоуыэюяйь]$/iu, '');
  return `${escRe(stem)}\\p{L}{0,3}`;
}
const MONEY_BEFORE = /(?:₾|₽|\$|€|£|gel|usd|eur|rub)\s?$/iu;
const MONEY_AFTER = /^\s?(?:₾|₽|\$|€|£|руб|лари|lari|gel|usd|eur|rub)/iu;

/**
 * Quote text: whitespace collapsed; e-mails and links (http(s), www., t.me/…) masked whole; names → codes (with their
 * case forms); @handles masked; a run of ≥ 9 digits (phone, card, account — «555 123 456», «+995 555 12 34 56») masked
 * unless a currency marker stands right before or after it; cut to `CHAT_DEFAULTS.quoteLen`. Names of people who are
 * neither in the roles file nor senders (third parties) are NOT recognised.
 */
export function maskQuote(text: string, names: ReadonlyArray<[string, string]>): string {
  let t = text.replace(/\s+/g, ' ').trim();
  t = t.replace(/[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+/gu, tr('[почта]', '[e-mail]'));
  t = t.replace(/(?:https?:\/\/|www\.)\S+/giu, tr('[ссылка]', '[link]'));
  t = t.replace(/(?<![\p{L}\p{N}_.])(?:t\.me|telegram\.me|wa\.me)\/\S+/giu, tr('[ссылка]', '[link]'));
  for (const [from, to] of names) {
    const pat = from.trim().split(/\s+/).map(nameWordPattern).join('\\s+');
    t = t.replace(new RegExp(`(?<![\\p{L}\\p{N}_])${pat}(?![\\p{L}\\p{N}_])`, 'giu'), to);
  }
  t = t.replace(/@[A-Za-z0-9_]{3,}/g, '@…').replace(/\+?\d[\d ()-]{7,}\d/g, (m: string, off: number, s: string) => {
    if ((m.match(/\d/g)?.length ?? 0) < 9) return m;
    const money = !m.startsWith('+') && (MONEY_BEFORE.test(s.slice(Math.max(0, off - 5), off)) || MONEY_AFTER.test(s.slice(off + m.length, off + m.length + 6)));
    return money ? m : tr('[номер]', '[number]');
  });
  return t.length > CHAT_DEFAULTS.quoteLen ? `${t.slice(0, CHAT_DEFAULTS.quoteLen - 1)}…` : t;
}

export function chatEvidence(parsed: { messages: ChatMsg[]; service: number }, roles: readonly IntakeRole[], o: ChatOpts, file: string): ChatImport {
  // participant → code: roles file first (from_id or display name), else U1, U2… in order of the first message
  const codeOf = new Map<string, { code: string; role: string | null }>();
  const byIdent = new Map<string, { code: string; role: string }>();
  for (const r of roles) for (const p of r.people) for (const c of p.chat) byIdent.set(c.toLowerCase(), { code: p.code, role: r.role });
  let u = 0; let unmapped = 0; let noSender = 0;
  const names = new Map<string, string>();
  for (const m of o.quotes ? roles : []) for (const p of m.people) for (const c of p.chat) if (!/^(user|channel|chat)\d+$/i.test(c) && c.length >= 3) names.set(c, p.code);
  const msgs = parsed.messages.filter((m) => { if (m.from === null) { noSender++; return false; } return true; });
  for (const m of msgs) {
    if (codeOf.has(m.from!)) continue;
    const hit = byIdent.get(m.from!.toLowerCase()) ?? (m.fromName !== null ? byIdent.get(m.fromName.toLowerCase()) : undefined);
    if (hit !== undefined) codeOf.set(m.from!, hit);
    else { u++; unmapped++; codeOf.set(m.from!, { code: `U${u}`, role: null }); }
  }
  if (o.quotes) for (const m of msgs) if (m.fromName !== null) {
    const code = codeOf.get(m.from!)!.code;
    names.set(m.fromName, code);
    for (const part of m.fromName.split(/\s+/)) if (part.length >= 3 && !names.has(part)) names.set(part, code);
  }
  const nameList = [...names.entries()].sort((a, b) => b[0].length - a[0].length || cmp(a[0], b[0]));
  const byId = new Map(msgs.map((m) => [m.id, m]));
  interface Acc { code: string; role: string | null; msgs: string[]; off: string[]; photos: string[]; files: string[]; out: string[]; in: string[]; outTo: Map<string, number>; inFrom: Map<string, number>; commit: string[]; assign: string[]; money: string[] }
  const acc = new Map<string, Acc>();
  const get = (code: string, role: string | null): Acc => {
    let a = acc.get(code);
    if (a === undefined) { a = { code, role, msgs: [], off: [], photos: [], files: [], out: [], in: [], outTo: new Map(), inFrom: new Map(), commit: [], assign: [], money: [] }; acc.set(code, a); }
    return a;
  };
  const isCommit = dictMatcher(o.dict.commitment); const isAssign = dictMatcher(o.dict.assignment); const isMoney = dictMatcher(o.dict.money);
  let undated = 0; let replyOutside = 0; let replies = 0;
  const textOf = new Map<string, string>();
  for (const m of msgs) {
    const who = codeOf.get(m.from!)!;
    const a = get(who.code, who.role);
    a.msgs.push(m.id);
    const c = clockOf(m.date);
    if (c === null) undated++;
    else if (!isWorkTime(c, o.hours)) a.off.push(m.id);
    if (m.photo) a.photos.push(m.id);
    if (m.file && !m.photo) a.files.push(m.id);
    if (m.text !== '') {
      if (isCommit(m.text)) a.commit.push(m.id);
      if (isAssign(m.text)) a.assign.push(m.id);
      if (isMoney(m.text)) a.money.push(m.id);
      if (o.quotes) textOf.set(m.id, m.text);
    }
    if (m.replyTo !== null) {
      const target = byId.get(m.replyTo);
      if (target === undefined) { replyOutside++; continue; }
      const to = codeOf.get(target.from!)!;
      if (to.code === who.code) continue;
      replies++;
      a.out.push(m.id); a.outTo.set(to.code, (a.outTo.get(to.code) ?? 0) + 1);
      const b = get(to.code, to.role);
      b.in.push(m.id); b.inFrom.set(who.code, (b.inFrom.get(who.code) ?? 0) + 1);
    }
  }
  const refs = (ids: readonly string[]): { evidenceRef: string[]; refsTotal: number } => ({ evidenceRef: ids.slice(0, o.maxRefs).map((x) => `msg:${x}`), refsTotal: ids.length });
  const partners = (m: Map<string, number>): Array<{ person: string; n: number }> => [...m.entries()].map(([person, n]) => ({ person, n })).sort((x, y) => y.n - x.n || cmp(x.person, y.person));
  const quotes = (ids: readonly string[]): { quotes?: Array<{ ref: string; text: string }> } => (o.quotes ? { quotes: ids.slice(0, o.maxRefs).map((id) => ({ ref: `msg:${id}`, text: maskQuote(textOf.get(id) ?? '', nameList) })) } : {});
  const r3 = (x: number): number => Math.round(x * 1000) / 1000;
  const items: EvidenceItem[] = [];
  const people = [...acc.values()].sort((x, y) => cmp(x.code, y.code));
  for (const a of people) {
    const base = { source: 'chat' as const, role: a.role, person: a.code, level: 'record' as const, decisionGrade: true };
    const n = a.msgs.length;
    const push = (signal: SignalCode, statement: string, extra: Partial<EvidenceItem>): void => { items.push({ id: `ch:${a.code}:${signal}`, signal, ...base, statement, evidenceRef: [], ...extra }); };
    if (n > 0) push('S_MESSAGES', tr(`сообщений: ${n}`, `messages: ${n}`), { value: n, ...refs(a.msgs) });
    if (n > 0) push('S_OFF_HOURS', tr(`вне рабочих часов: ${a.off.length} из ${n}`, `outside working hours: ${a.off.length} of ${n}`), { value: a.off.length, share: r3(a.off.length / n), ...refs(a.off) });
    if (a.photos.length > 0) push('S_PHOTOS', tr(`фото: ${a.photos.length}`, `photos: ${a.photos.length}`), { value: a.photos.length, ...refs(a.photos) });
    if (a.files.length > 0) push('S_FILES', tr(`файлов: ${a.files.length}`, `files: ${a.files.length}`), { value: a.files.length, ...refs(a.files) });
    if (a.out.length > 0) push('S_REPLIES_TO', tr(`отвечает другим: ${a.out.length}`, `replies to others: ${a.out.length}`), { value: a.out.length, partners: partners(a.outTo), ...refs(a.out) });
    if (a.in.length > 0) push('S_REPLIED_BY', tr(`ему отвечают: ${a.in.length}`, `replied to by others: ${a.in.length}`), { value: a.in.length, partners: partners(a.inFrom), ...refs(a.in) });
    // hub: at least two different people reply to this person and these replies are ≥ hubShare of all replies in the chat
    const inShare = replies > 0 ? a.in.length / replies : 0;
    if (a.inFrom.size >= 2 && inShare >= o.hubShare) {
      push('S_HUB', tr(`узел: ему отвечают ${a.inFrom.size} человек(а), ${Math.round(inShare * 100)} % всех ответов`, `hub: ${a.inFrom.size} people reply to them, ${Math.round(inShare * 100)} % of all replies`), { value: a.inFrom.size, share: r3(inShare), partners: partners(a.inFrom), ...refs(a.in) });
    }
    if (a.commit.length > 0) push('S_COMMITMENT', tr(`берёт на себя (обязательства): ${a.commit.length}`, `takes on work (commitments): ${a.commit.length}`), { value: a.commit.length, ...refs(a.commit), ...quotes(a.commit) });
    if (a.assign.length > 0) push('S_ASSIGNMENT', tr(`распределяет работу: ${a.assign.length}`, `assigns work: ${a.assign.length}`), { value: a.assign.length, ...refs(a.assign), ...quotes(a.assign) });
    if (a.money.length > 0) push('S_MONEY', tr(`деньги / наличные / перевод: ${a.money.length}`, `money / cash / transfer: ${a.money.length}`), { value: a.money.length, ...refs(a.money), ...quotes(a.money) });
  }
  const doc: EvidenceDoc = {
    kind: EVIDENCE_KIND, version: EVIDENCE_VERSION, source: { type: 'chat', file },
    params: { hours: `${o.hours.start}-${o.hours.end}`, days: o.hours.days, maxRefs: o.maxRefs, hubShare: o.hubShare, quotes: o.quotes, timeBase: 'export-local' },
    people: people.map((a) => ({ code: a.code, role: a.role, messages: a.msgs.length })),
    summary: summarize(items), items,
  };
  return { doc, unmapped, undated, service: parsed.service, replyOutside, noSender };
}

/* ── small helpers ──────────────────────────────────────────────────── */

const stripBom = (t: string): string => (t.charCodeAt(0) === 0xfeff ? t.slice(1) : t);
const errText = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const str = (x: unknown): string => (typeof x === 'string' ? x.trim() : typeof x === 'number' ? String(x) : '');
/** code-point order — independent of the locale */
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function csvCell(s: string): string { return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; }

/** YYYY-MM-DD or DD.MM.YYYY → YYYY-MM-DD (a real calendar date), else null. */
export function isoDate(s: string): string | null {
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s); const ru = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(s);
  const [y, mo, d] = iso !== null ? [iso[1]!, iso[2]!, iso[3]!] : ru !== null ? [ru[3]!, ru[2]!.padStart(2, '0'), ru[1]!.padStart(2, '0')] : [null, null, null];
  if (y === null) return null;
  const t = new Date(Date.UTC(+y, +mo! - 1, +d!));
  return t.getUTCFullYear() === +y && t.getUTCMonth() === +mo! - 1 && t.getUTCDate() === +d! ? `${y}-${mo}-${d}` : null;
}

function splitCsv(text: string, sep: string): string[][] {
  const out: string[][] = [];
  let row: string[] = []; let cell = ''; let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; continue; }
    if (c === '"' && cell === '') { q = true; continue; }
    if (c === sep) { row.push(cell); cell = ''; continue; }
    if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cell); out.push(row); row = []; cell = ''; continue; }
    cell += c;
  }
  if (cell !== '' || row.length > 0) { row.push(cell); out.push(row); }
  return out;
}

/** CSV with a header (separator `,` `;` or tab — the first that yields the required columns); rows keep their line numbers. */
function splitTable(text: string, required: readonly string[] = ['role']): { head: string[]; rows: Array<{ line: number; cells: string[] }> } | null {
  const first = text.split(/\r?\n/, 1)[0] ?? '';
  for (const sep of [',', ';', '\t']) {
    const head = first.split(sep).map((h) => h.trim().toLowerCase().replace(/^"|"$/g, ''));
    if (!required.every((r) => head.includes(r))) continue;
    const table = splitCsv(text, sep);
    const rows: Array<{ line: number; cells: string[] }> = [];
    // line numbers follow physical lines: a quoted cell with a newline spans several
    let line = 1;
    const lineCount = (cells: string[]): number => cells.reduce((s, c) => s + (c.match(/\r\n|\r|\n/g)?.length ?? 0), 0);
    line += lineCount(table[0]!);
    for (const cells of table.slice(1)) {
      line++;
      if (!cells.every((c) => c.trim() === '')) rows.push({ line, cells });
      line += lineCount(cells);
    }
    return { head, rows };
  }
  return null;
}
