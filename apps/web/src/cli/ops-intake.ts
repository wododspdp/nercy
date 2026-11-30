/**
 * `ops intake` — evidence of informal functions from interviews and work chats (logic/intake.ts). Deterministic, no LLM.
 *
 *   ops intake interview-script --roles <roles.json|csv> [--md script.md] [--form answers.csv] [--title "…"] [--date …] [--out envelope.json]
 *   ops intake interviews <answers.csv> [--out evidence.json]
 *   ops intake chat <result.json> [--roles <roles.json|csv>] [--out evidence.json] [--work-hours 9-18] [--work-days 1-5]
 *     [--dict dict.json] [--money-words words.txt] [--quotes] [--max-refs n] [--hub-share p] [--hub-top k] [--tags t1,t2]
 *     [--min-msgs n]      (--hours / --days are the old names of --work-hours / --work-days)
 *
 * interview-script: the envelope goes to --out (stdout by default) and carries the script and the form; --md / --form
 * write them as files. interviews / chat: the evidence document (`ops-intake-evidence`, docs/agent/INTERFACE.md) goes
 * to --out and the envelope to stdout; without --out the evidence is in `result.evidence` of the envelope.
 */
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { tr } from '@ops/core';
import { envelope, opsMeta, issue, warnIssue, type OpsDoc, type OpsIssue } from './envelope.js';
import { outPathError, writeAtomic } from './ops-run.js';
import { emitDoc } from './ops-calibrate-journal.js';
import { samePath } from './ops-migrate.js';
import { parseMoneyWords } from '../logic/intake-money.js';
import {
  parseRoles, interviewScript, interviewEvidence, parseChatExport, chatEvidence, parseDict, parseHours, parseDays,
  DEFAULT_DICT, CHAT_DEFAULTS, foldTag, type EvidenceDoc, type IntakeRole, type ChatDict,
} from '../logic/intake.js';

export const INTAKE_USAGE = (): string => tr(
  'usage: ops intake interview-script --roles <роли.json|csv> [--md сценарий.md] [--form бланк.csv] [--title «…»] [--date …] [--out конверт.json]\n'
  + '       ops intake interviews <ответы.csv> [--out evidence.json]\n'
  + '       ops intake chat <result.json> [--roles <роли.json|csv>] [--out evidence.json] [--work-hours 9-18] [--work-days 1-5] [--dict словарь.json] [--money-words слова.txt] [--quotes] [--max-refs n] [--hub-share p] [--hub-top k] [--tags акт,мойка] [--min-msgs 20]',
  'usage: ops intake interview-script --roles <roles.json|csv> [--md script.md] [--form form.csv] [--title "…"] [--date …] [--out envelope.json]\n'
  + '       ops intake interviews <answers.csv> [--out evidence.json]\n'
  + '       ops intake chat <result.json> [--roles <roles.json|csv>] [--out evidence.json] [--work-hours 9-18] [--work-days 1-5] [--dict dict.json] [--money-words words.txt] [--quotes] [--max-refs n] [--hub-share p] [--hub-top k] [--tags act,wash] [--min-msgs 20]',
);

type Sub = 'interview-script' | 'interviews' | 'chat';
const SUBS: readonly Sub[] = ['interview-script', 'interviews', 'chat'];
const KNOWN: Record<Sub, { value: string[]; bool: string[] }> = {
  'interview-script': { value: ['--roles', '--md', '--form', '--title', '--date', '--out'], bool: [] },
  interviews: { value: ['--out'], bool: [] },
  chat: { value: ['--roles', '--out', '--hours', '--days', '--dict', '--max-refs', '--hub-share', '--hub-top', '--tags', '--money-words', '--min-msgs', '--work-hours', '--work-days'], bool: ['--quotes'] },
};

export interface IntakeArgs { sub: Sub; input?: string; v: Record<string, string>; quotes: boolean }

export function parseIntakeArgs(argv: readonly string[]): { ok: true; a: IntakeArgs } | { ok: false; error: string; sub?: Sub } {
  const sub = argv[1] as Sub | undefined;
  if (sub === undefined || !SUBS.includes(sub)) return { ok: false, error: tr(`нужна подкоманда: ${SUBS.join(' | ')}`, `a subcommand is required: ${SUBS.join(' | ')}`) };
  const k = KNOWN[sub];
  const pos: string[] = []; const v: Record<string, string> = {}; let quotes = false;
  for (let i = 2; i < argv.length; i++) {
    let f = argv[i]!;
    if (!f.startsWith('--')) { pos.push(f); continue; }
    let val: string | undefined;
    const eq = f.indexOf('=');
    if (eq > 0) { val = f.slice(eq + 1); f = f.slice(0, eq); }
    if (k.bool.includes(f)) { if (val !== undefined) return { ok: false, sub, error: tr(`${f} — без значения`, `${f} takes no value`) }; quotes = true; continue; }
    if (!k.value.includes(f)) return { ok: false, sub, error: tr(`неизвестный флаг ${f}`, `unknown flag ${f}`) };
    if (v[f] !== undefined) return { ok: false, sub, error: tr(`флаг ${f} повторён`, `flag ${f} repeated`) };
    if (val === undefined) { val = argv[i + 1]; i++; }
    if (val === undefined || val === '' || (val.startsWith('--') && f !== '--title')) return { ok: false, sub, error: tr(`${f}: нужно значение`, `${f}: a value is required`) };
    v[f] = val;
  }
  // --work-hours / --work-days are the clearer names of --hours / --days; one spelling at a time
  for (const [alias, main] of [['--work-hours', '--hours'], ['--work-days', '--days']] as const) {
    if (v[alias] === undefined) continue;
    if (v[main] !== undefined) return { ok: false, sub, error: tr(`${alias} и ${main} — одно и то же, задайте один`, `${alias} and ${main} are the same, give one`) };
    v[main] = v[alias]!; delete v[alias];
  }
  if (sub === 'interview-script') {
    if (pos.length > 0) return { ok: false, sub, error: tr(`лишние аргументы: ${pos.join(' ')}`, `unexpected arguments: ${pos.join(' ')}`) };
    if (v['--roles'] === undefined) return { ok: false, sub, error: tr('нужен --roles <роли.json|csv>', '--roles <roles.json|csv> is required') };
  } else if (pos.length !== 1) {
    return { ok: false, sub, error: sub === 'interviews' ? tr('нужен ровно один бланк ответов: ops intake interviews <ответы.csv>', 'exactly one answer form is required: ops intake interviews <answers.csv>') : tr('нужна ровно одна выгрузка: ops intake chat <result.json>', 'exactly one export is required: ops intake chat <result.json>') };
  }
  const inputs = [pos[0], v['--roles'], v['--dict'], v['--money-words']].filter((x): x is string => x !== undefined);
  for (const f of ['--out', '--md', '--form']) {
    const p = v[f];
    if (p === undefined || p === '-') continue;
    if (inputs.some((x) => samePath(x, p))) return { ok: false, sub, error: tr(`${f} совпадает со входным файлом — вход не перезаписывается`, `${f} is the same as an input file — inputs are never overwritten`) };
  }
  return { ok: true, a: { sub, ...(pos[0] !== undefined ? { input: pos[0] } : {}), v, quotes } };
}

const readText = (f: string): string | OpsIssue => {
  try { return readFileSync(f, 'utf-8'); } catch (e) {
    const why = (e as { code?: unknown }).code;
    return issue('E_READ', tr(`файл «${basename(f)}» не читается${typeof why === 'string' ? ` (${why})` : ''}`, `file "${basename(f)}" cannot be read${typeof why === 'string' ? ` (${why})` : ''}`));
  }
};

export interface ScriptResult { questions: ReturnType<typeof interviewScript>['questions']; roles: ReturnType<typeof interviewScript>['roles']; formRows: number; markdown: string; form: string }

/** Pure part of interview-script. */
export function opsIntakeScript(rolesText: string, rolesFile: string, o: { title?: string; date?: string }): OpsDoc<ScriptResult> {
  const meta = opsMeta('intake interview-script', { roles: basename(rolesFile) });
  const r = parseRoles(rolesText);
  if ('error' in r) return envelope('invalid', meta, [issue('E_INTAKE_ROLES', r.error)]);
  const s = interviewScript(r.roles, o);
  const warnings: OpsIssue[] = r.roles.filter((x) => x.people.length === 0).map((x) => warnIssue('E_INTAKE_NO_PEOPLE', tr(`роль «${x.role}»: нет кодов людей — в бланке одна строка на вопрос с пустым person_code`, `role "${x.role}": no person codes — the form has one row per question with an empty person_code`)));
  Object.assign(meta, { roleCount: s.roles.length, questions: s.questions.length, formRows: s.formRows });
  return envelope('ok', meta, [], warnings, { questions: s.questions, roles: s.roles, formRows: s.formRows, markdown: s.markdown, form: s.form });
}

export interface EvidenceResult { summary: EvidenceDoc['summary']; people: EvidenceDoc['people']; out?: string; evidence?: EvidenceDoc }

/** Pure part of interviews. */
export function opsIntakeInterviews(text: string, file: string): OpsDoc<EvidenceResult> & { evidenceDoc?: EvidenceDoc } {
  const meta = opsMeta('intake interviews', { answers: basename(file) });
  const r = interviewEvidence(text, basename(file));
  if ('error' in r) return envelope('invalid', meta, [issue('E_INTAKE_FORM', r.error)]);
  const warnings: OpsIssue[] = [
    ...r.rejected.map((x) => warnIssue('E_INTAKE_ROW', tr(`строка ${x.line}: ${x.why} — пропущена`, `line ${x.line}: ${x.why} — skipped`))),
    ...r.badDates.map((x) => warnIssue('E_INTAKE_DATE', tr(`строка ${x.line}: ${x.why}`, `line ${x.line}: ${x.why}`))),
    ...r.badSources.map((x) => warnIssue('E_INTAKE_SOURCE', tr(`строка ${x.line}: ${x.why}`, `line ${x.line}: ${x.why}`))),
  ];
  if (r.weakRefs > 0) warnings.push(warnIssue('E_INTAKE_WEAK_REF', tr(`ссылок не на первичную запись: ${r.weakRefs} — уровень «случай», не «запись»; нужна ссылка вида msg:id, url или журнал:строка`, `references that are not to a primary record: ${r.weakRefs} — level "case", not "record"; a reference such as msg:id, a url or journal:line is needed`)));
  if (r.secondary > 0) warnings.push(warnIssue('E_INTAKE_SECONDARY', tr(`ответов не самого носителя (source=secondary): ${r.secondary} — уровень «со слов»; подтвердите у носителя`, `answers not from the carrier (source=secondary): ${r.secondary} — level "said"; confirm with the carrier`)));
  const said = r.doc.summary.byLevel.said;
  if (said > 0) warnings.push(warnIssue('E_INTAKE_SAID', tr(`утверждений «со слов» (без случая): ${said} — решение по ним не принимается; уточните случай с датой или ссылку на запись`, `"said only" claims (no case): ${said} — not a basis for a decision; ask for a dated case or a record reference`)));
  if (r.doc.items.length > 0) warnings.push(warnIssue('W_INTAKE_VERBATIM', tr('evidence.json содержит ответы как есть: имена, телефоны и прочее из ответов не скрываются — перед передачей дальше просмотрите их', 'evidence.json holds the answers as written: names, phone numbers and the like in them are not masked — review them before passing on')));
  Object.assign(meta, { items: r.doc.summary.items, unanswered: r.unanswered, rejectedRows: r.rejected.length });
  if (r.doc.items.length === 0) return envelope('refused', meta, [issue('E_INTAKE_EMPTY', tr('в бланке нет ни одного ответа — доказательств нет', 'the form has no answers — there is no evidence'))], warnings);
  return { ...envelope('ok', meta, [], warnings, { summary: r.doc.summary, people: r.doc.people }), evidenceDoc: r.doc };
}

/** `moneyWords` — the text of the `--money-words` file */
export interface ChatParams { roles?: { text: string; file: string }; dict?: string; hours?: string; days?: string; quotes: boolean; maxRefs?: string; hubShare?: string; hubTop?: string; tags?: string; moneyWords?: string; minMsgs?: string }

/** Pure part of chat. */
export function opsIntakeChat(text: string, file: string, p: ChatParams): OpsDoc<EvidenceResult> & { evidenceDoc?: EvidenceDoc } {
  const meta = opsMeta('intake chat', { export: basename(file) });
  const argErr = (t: string): OpsDoc<EvidenceResult> => envelope('error', meta, [issue('E_ARGS', t)]);
  const hours = parseHours(p.hours ?? CHAT_DEFAULTS.hours);
  if (hours === null) return argErr(tr(`--hours: «начало-конец» в часах, например 9-18 или 22-6; получено «${p.hours}»`, `--hours: "start-end" in hours, e.g. 9-18 or 22-6; got "${p.hours}"`));
  const days = parseDays(p.days ?? CHAT_DEFAULTS.days);
  if (days === null) return argErr(tr(`--days: дни недели 1–7 (1 — понедельник), например 1-5 или 1-6; получено «${p.days}»`, `--days: weekdays 1–7 (1 = Monday), e.g. 1-5 or 1-6; got "${p.days}"`));
  let maxRefs: number = CHAT_DEFAULTS.maxRefs;
  if (p.maxRefs !== undefined) { if (!/^\d+$/.test(p.maxRefs) || Number(p.maxRefs) < 1) return argErr(tr(`--max-refs — целое ≥ 1, получено «${p.maxRefs}»`, `--max-refs: an integer ≥ 1, got "${p.maxRefs}"`)); maxRefs = Number(p.maxRefs); }
  let hubShare: number = CHAT_DEFAULTS.hubShare;
  if (p.hubShare !== undefined) { const x = Number(p.hubShare); if (!Number.isFinite(x) || x <= 0 || x > 1) return argErr(tr(`--hub-share — доля в (0, 1], получено «${p.hubShare}»`, `--hub-share: a share in (0, 1], got "${p.hubShare}"`)); hubShare = x; }
  let hubTop: number = CHAT_DEFAULTS.hubTop;
  if (p.hubTop !== undefined) { if (!/^\d+$/.test(p.hubTop)) return argErr(tr(`--hub-top — целое ≥ 0 (0 — без правила топ-k), получено «${p.hubTop}»`, `--hub-top: an integer ≥ 0 (0 turns the top-k rule off), got "${p.hubTop}"`)); hubTop = Number(p.hubTop); }
  let minMsgs: number = CHAT_DEFAULTS.minMsgs;
  if (p.minMsgs !== undefined) { if (!/^\d+$/.test(p.minMsgs)) return argErr(tr(`--min-msgs — целое ≥ 0 (меньше сообщений — доля не ранжируется), получено «${p.minMsgs}»`, `--min-msgs: an integer ≥ 0 (fewer messages: the share is not ranked), got "${p.minMsgs}"`)); minMsgs = Number(p.minMsgs); }
  let tags: string[] | null = null;
  if (p.tags !== undefined) {
    const list = p.tags.split(',').map((t) => t.trim().replace(/^#+/, '').toLowerCase());
    if (list.some((t) => !/^[\p{L}\p{N}_]+$/u.test(t))) return argErr(tr(`--tags — хэштеги через запятую (буквы, цифры, _), например акт,мойка; получено «${p.tags}»`, `--tags: hashtags separated by commas (letters, digits, _), e.g. act,wash; got "${p.tags}"`));
    // one entry per folded spelling (case, ё = е): the first one given is kept
    const byFold = new Map<string, string>();
    for (const t of list) if (!byFold.has(foldTag(t))) byFold.set(foldTag(t), `#${t}`);
    tags = [...byFold.values()];
  }
  let dict: ChatDict = DEFAULT_DICT;
  let moneyAmounts = true;
  if (p.dict !== undefined) { const d = parseDict(p.dict); if ('error' in d) return envelope('invalid', meta, [issue('E_INTAKE_DICT', d.error)]); dict = { ...DEFAULT_DICT, ...d.dict }; if (d.dict.money !== undefined) moneyAmounts = false; }
  let moneyWords: string[] | undefined;
  if (p.moneyWords !== undefined) { const w = parseMoneyWords(p.moneyWords); if ('error' in w) return envelope('invalid', meta, [issue('E_INTAKE_DICT', w.error)]); moneyWords = w.words; }
  let roles: IntakeRole[] = [];
  const warnings: OpsIssue[] = [];
  if (p.roles !== undefined) {
    const r = parseRoles(p.roles.text);
    if ('error' in r) return envelope('invalid', meta, [issue('E_INTAKE_ROLES', r.error)]);
    roles = r.roles;
    meta['roles'] = basename(p.roles.file);
  }
  const parsed = parseChatExport(text);
  if ('error' in parsed) {
    const hint = tr('нужен result.json из Telegram Desktop: чат → ⋮ → Экспорт истории чата → формат «Машиночитаемый JSON»', 'a result.json from Telegram Desktop is required: chat → ⋮ → Export chat history → format "Machine-readable JSON"');
    if (parsed.error === 'json') return envelope('invalid', meta, [issue('E_INTAKE_JSON', tr(`выгрузка — не JSON (файл обрезан или не тот): ${parsed.detail}`, `the export is not JSON (truncated or the wrong file): ${parsed.detail}`), '/', hint)]);
    return envelope('invalid', meta, [issue('E_INTAKE_SHAPE', tr(`выгрузка не похожа на чат Telegram: ${parsed.detail}`, `the export does not look like a Telegram chat: ${parsed.detail}`), '/', hint)]);
  }
  const r = chatEvidence(parsed, roles, { hours: { ...hours, days }, dict, quotes: p.quotes, maxRefs, hubShare, hubTop, tags, moneyAmounts, minMsgs, ...(moneyWords !== undefined ? { moneyWords } : {}) }, basename(file));
  if (r.unmapped > 0) warnings.push(warnIssue('E_INTAKE_UNMAPPED', p.roles === undefined
    ? tr(`участников без роли: ${r.unmapped} — без --roles все получают коды U1, U2, …`, `participants without a role: ${r.unmapped} — without --roles all get codes U1, U2, …`)
    : tr(`участников без роли: ${r.unmapped} (коды U1, U2, …) — добавьте их from_id в chat у роли`, `participants without a role: ${r.unmapped} (codes U1, U2, …) — add their from_id to a role's chat list`)));
  const dated = r.doc.people.reduce((s, x) => s + (x.messages ?? 0), 0) - r.undated;
  if (p.days === undefined && dated > 0 && r.offDays / dated > 0.3) warnings.push(warnIssue('W_INTAKE_HOURS_DEFAULT', tr(`${Math.round((r.offDays / dated) * 100)} % сообщений — в выходные (по умолчанию рабочие дни ${CHAT_DEFAULTS.days}, часы ${CHAT_DEFAULTS.hours}): часы по умолчанию не подходят этому чату, задайте --work-days и --work-hours, иначе «вне часов» будет у всех`, `${Math.round((r.offDays / dated) * 100)} % of messages are on days off (default working days ${CHAT_DEFAULTS.days}, hours ${CHAT_DEFAULTS.hours}): the default hours do not fit this chat; set --work-days and --work-hours, or everyone will look "off-hours"`)));
  if (r.undated > 0) warnings.push(warnIssue('E_INTAKE_UNDATED', tr(`сообщений без читаемой даты: ${r.undated} — в доле вне рабочих часов не учтены`, `messages without a readable date: ${r.undated} — left out of the off-hours share`)));
  if (r.replyOutside > 0) warnings.push(warnIssue('E_INTAKE_REPLY_OUTSIDE', tr(`ответов на сообщения вне выгрузки: ${r.replyOutside} — не связаны ни с кем`, `replies to messages outside the export: ${r.replyOutside} — not linked to anyone`)));
  if (r.replyAttempts > 0 && r.replyOutside * 2 > r.replyAttempts) warnings.push(warnIssue('W_INTAKE_FORUM_NO_SERVICE', tr(`${Math.round((r.replyOutside / r.replyAttempts) * 100)} % ответов — на сообщения вне выгрузки (${r.replyOutside} из ${r.replyAttempts}): похоже на форум, у которого темы созданы до начала выгрузки — служебных сообщений о создании тем нет, и темы не восстановлены (S_TOPICS пуст или неполон). Выгрузите с topic_id у сообщений или за период, где темы созданы`, `${Math.round((r.replyOutside / r.replyAttempts) * 100)} % of replies point to messages outside the export (${r.replyOutside} of ${r.replyAttempts}): this looks like a forum whose topics were created before the export starts — there are no topic-creation service messages, so topics are not recovered (S_TOPICS is empty or incomplete). Export with topic_id on messages, or over a period where the topics were created`)));
  if (r.mentionsUnmapped > 0) warnings.push(warnIssue('W_INTAKE_MENTION_UNMAPPED', tr(`@-упоминаний без человека: ${r.mentionsUnmapped} — @ник не найден среди ролей; добавьте его («@ник») в chat у роли`, `@-mentions without a person: ${r.mentionsUnmapped} — the @handle is not in the roles; add it ("@handle") to a role's chat list`)));
  if (r.bots.length > 0) warnings.push(warnIssue('W_INTAKE_BOT', tr(`похожи на ботов (имя на «bot» или сообщения через via_bot): ${r.bots.join(', ')} — счётчики оставлены, в ранжирование (узел, эксперт, деньги, распределение) не входят`, `look like bots (a name ending in "bot" or messages via_bot): ${r.bots.join(', ')} — counts are kept, left out of every ranking (hub, expert, money, assignment)`)));
  for (const s of r.shared) warnings.push(warnIssue('W_INTAKE_SHARED_ACCOUNT', tr(`${s.code} пишет ${Math.round(s.share * 100)} % сообщений чата — возможно, общий аккаунт: за ним может стоять несколько человек, его сигналы — не сигналы одного человека`, `${s.code} writes ${Math.round(s.share * 100)} % of the chat's messages — possibly a shared account: several people may stand behind it, so its signals are not one person's`)));
  if (r.noSender > 0) warnings.push(warnIssue('E_INTAKE_NO_SENDER', tr(`сообщений без отправителя: ${r.noSender} — пропущены`, `messages without a sender: ${r.noSender} — skipped`)));
  if (p.quotes) {
    warnings.push(warnIssue('E_INTAKE_QUOTES', tr('в выводе короткие цитаты: имена участников (и их падежные формы) заменены кодами, @ники, ссылки, почта и номера скрыты — перед передачей дальше просмотрите их', 'the output holds short quotes: participant names (and their case forms) replaced by codes, @handles, links, e-mails and numbers masked — review them before passing on')));
    warnings.push(warnIssue('W_INTAKE_THIRD_PARTY', tr('цитаты могут содержать имена третьих лиц (клиентов, тех, кого нет в ролях и среди отправителей) — они не распознаются и не скрываются', 'quotes may hold names of third parties (clients, people who are neither in the roles nor among the senders): they are not recognised and not masked')));
  }
  Object.assign(meta, { messages: r.doc.people.reduce((s, x) => s + (x.messages ?? 0), 0), participants: r.doc.people.length, items: r.doc.summary.items, service: r.service });
  if (r.doc.items.length === 0) return envelope('refused', meta, [issue('E_INTAKE_EMPTY', tr('в выгрузке нет сообщений с отправителем — доказательств нет', 'the export has no messages with a sender — there is no evidence'))], warnings);
  return { ...envelope('ok', meta, [], warnings, { summary: r.doc.summary, people: r.doc.people }), evidenceDoc: r.doc };
}

function fail(sub: Sub | undefined, e: OpsIssue, out: string, log: (s: string) => void, stdout: (s: string) => void): number {
  return emitDoc(envelope('error', opsMeta(sub === undefined ? 'intake' : `intake ${sub}`), [e]), out, log, stdout);
}

/** Evidence doc → --out; the envelope (with the evidence inside when there is no --out) → stdout. */
function finishEvidence(doc: OpsDoc<EvidenceResult> & { evidenceDoc?: EvidenceDoc }, out: string | undefined, log: (s: string) => void, stdout: (s: string) => void): number {
  const { evidenceDoc, ...env } = doc;
  if (env.status === 'ok' && env.result !== undefined && evidenceDoc !== undefined) {
    if (out !== undefined && out !== '-') {
      try { writeAtomic(out, JSON.stringify(evidenceDoc, null, 2) + '\n'); } catch (e) { log(tr(`ops: доказательства не записаны в ${out}: ${e instanceof Error ? e.message : String(e)}`, `ops: evidence not written to ${out}: ${e instanceof Error ? e.message : String(e)}`)); return 3; }
      env.result.out = basename(out);
    } else env.result.evidence = evidenceDoc;
    const s = evidenceDoc.summary;
    log(tr(`ops ${env.meta.tool.replace(/^ops /, '')}: записей ${s.items} (запись ${s.byLevel.record}, случай ${s.byLevel.case}, со слов ${s.byLevel.said}), людей ${evidenceDoc.people.length}`,
      `ops ${env.meta.tool.replace(/^ops /, '')}: ${s.items} items (record ${s.byLevel.record}, case ${s.byLevel.case}, said only ${s.byLevel.said}), ${evidenceDoc.people.length} people`));
  }
  return emitDoc(env, '-', log, stdout);
}

export async function opsIntakeMain(argv: readonly string[], log: (s: string) => void, stdout: (s: string) => void): Promise<number> {
  const p = parseIntakeArgs(argv);
  if (!p.ok) { log(`ops: ${p.error}\n${INTAKE_USAGE()}`); return fail(p.sub, issue('E_ARGS', p.error), '-', log, stdout); }
  const a = p.a;
  for (const f of [a.v['--out'], a.v['--md'], a.v['--form']]) { const e = f === undefined || f === '-' ? null : outPathError(f); if (e !== null) return fail(a.sub, issue('E_ARGS', e), '-', log, stdout); }
  if (a.sub === 'interview-script') {
    const out = a.v['--out'] ?? '-';
    const t = readText(a.v['--roles']!);
    if (typeof t !== 'string') return fail(a.sub, t, out, log, stdout);
    const doc = opsIntakeScript(t, a.v['--roles']!, { ...(a.v['--title'] !== undefined ? { title: a.v['--title'] } : {}), ...(a.v['--date'] !== undefined ? { date: a.v['--date'] } : {}) });
    if (doc.status === 'ok' && doc.result !== undefined) {
      try {
        if (a.v['--md'] !== undefined) writeAtomic(a.v['--md'], doc.result.markdown);
        if (a.v['--form'] !== undefined) writeAtomic(a.v['--form'], doc.result.form);
      } catch (e) { log(tr(`ops: сценарий или бланк не записан: ${e instanceof Error ? e.message : String(e)}`, `ops: script or form not written: ${e instanceof Error ? e.message : String(e)}`)); return 3; }
      log(tr(`ops intake interview-script: ролей ${doc.result.roles.length}, вопросов ${doc.result.questions.length}, строк бланка ${doc.result.formRows}`, `ops intake interview-script: ${doc.result.roles.length} roles, ${doc.result.questions.length} questions, ${doc.result.formRows} form rows`));
    }
    return emitDoc(doc, out, log, stdout);
  }
  const t = readText(a.input!);
  if (typeof t !== 'string') return fail(a.sub, t, '-', log, stdout);
  if (a.sub === 'interviews') return finishEvidence(opsIntakeInterviews(t, a.input!), a.v['--out'], log, stdout);
  let roles: { text: string; file: string } | undefined;
  if (a.v['--roles'] !== undefined) { const r = readText(a.v['--roles']); if (typeof r !== 'string') return fail(a.sub, r, '-', log, stdout); roles = { text: r, file: a.v['--roles'] }; }
  let dict: string | undefined;
  if (a.v['--dict'] !== undefined) { const d = readText(a.v['--dict']); if (typeof d !== 'string') return fail(a.sub, d, '-', log, stdout); dict = d; }
  let moneyWords: string | undefined;
  if (a.v['--money-words'] !== undefined) { const d = readText(a.v['--money-words']); if (typeof d !== 'string') return fail(a.sub, d, '-', log, stdout); moneyWords = d; }
  return finishEvidence(opsIntakeChat(t, a.input!, {
    ...(roles !== undefined ? { roles } : {}), ...(dict !== undefined ? { dict } : {}), ...(moneyWords !== undefined ? { moneyWords } : {}), quotes: a.quotes,
    ...(a.v['--hours'] !== undefined ? { hours: a.v['--hours'] } : {}), ...(a.v['--days'] !== undefined ? { days: a.v['--days'] } : {}),
    ...(a.v['--max-refs'] !== undefined ? { maxRefs: a.v['--max-refs'] } : {}), ...(a.v['--hub-share'] !== undefined ? { hubShare: a.v['--hub-share'] } : {}),
    ...(a.v['--hub-top'] !== undefined ? { hubTop: a.v['--hub-top'] } : {}), ...(a.v['--min-msgs'] !== undefined ? { minMsgs: a.v['--min-msgs'] } : {}), ...(a.v['--tags'] !== undefined ? { tags: a.v['--tags'] } : {}),
  }), a.v['--out'], log, stdout);
}
