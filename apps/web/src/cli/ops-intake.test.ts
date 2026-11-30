/**
 * `ops intake` — interview script, interview answers and a Telegram Desktop chat export → evidence (logic/intake.ts).
 * All inputs are synthetic and built here in the shape Telegram Desktop writes (`result.json`: messages[] with from,
 * from_id, date in local time, text as a string or an array of segments, photo/file, reply_to_message_id).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { opsMain } from './ops-run.js';
import { opsIntakeChat, opsIntakeInterviews, opsIntakeScript } from './ops-intake.js';
import { clockOf, flattenText, isoWeekOf, isWorkTime, maskQuote, parseChatExport, parseRoles, type EvidenceDoc, type EvidenceItem } from '../logic/intake.js';

const CYR = /[Ѐ-ӿ]/;

/** Telegram Desktop message: a working-day Monday 2026-11-02 unless the date is given */
let nextId = 100;
const msg = (from: string, fromId: string, time: string, text: unknown, extra: Record<string, unknown> = {}): Record<string, unknown> =>
  ({ id: nextId++, type: 'message', date: time.includes('T') ? time : `2026-11-02T${time}:00`, date_unixtime: '0', from, from_id: fromId, text, text_entities: [], ...extra });
const chat = (messages: unknown[]): string => JSON.stringify({ name: 'Смена', type: 'private_group', id: 42, messages }, null, 1);

const ROLES = JSON.stringify({ roles: [
  { role: 'desk', title: 'Администратор', people: [{ code: 'A1', chat: ['user101', 'Анна Смирнова'] }] },
  { role: 'mech', title: 'Механик', people: [{ code: 'M1', chat: ['user202'] }, 'M2'] },
] });

const item = (d: EvidenceDoc, id: string): EvidenceItem => { const x = d.items.find((i) => i.id === id); if (x === undefined) throw new Error(`no ${id}: ${d.items.map((i) => i.id).join(', ')}`); return x; };
const strings = (x: unknown, out: string[] = []): string[] => {
  if (typeof x === 'string') out.push(x);
  else if (Array.isArray(x)) for (const v of x) strings(v, out);
  else if (x !== null && typeof x === 'object') for (const [k, v] of Object.entries(x)) { out.push(k); strings(v, out); }
  return out;
};
const run = async (argv: string[]): Promise<{ code: number; out: string; err: string }> => {
  const out: string[] = []; const err: string[] = [];
  const code = await opsMain(argv, (s) => err.push(s), (s) => out.push(s));
  return { code, out: out.join(''), err: err.join('\n') };
};

let dir: string;
let savedLang: string | undefined;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'ops-intake-')); nextId = 100; savedLang = process.env['NERCY_LANG']; delete process.env['NERCY_LANG']; });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); if (savedLang === undefined) delete process.env['NERCY_LANG']; else process.env['NERCY_LANG'] = savedLang; });

/* a small shift chat: A1 hands out work, M1 takes it and handles cash at night, U1 (not in roles) answers once */
function shiftChat(): string {
  nextId = 100;
  const m2 = msg('Анна Смирнова', 'user101', '08:10', 'Кто возьмёт машину 12? нужно срочно');
  const m3 = msg('Борис Котов', 'user202', '09:12', ['Сделаю, ', { type: 'bold', text: 'Анна' }, ' через час'], { reply_to_message_id: m2['id'] });
  const m4 = msg('Борис Котов', 'user202', '22:40', 'Клиент отдал 15 000 ₽ наличными, тел +7 912 345 67 89', { photo: 'photos/p1.jpg', width: 1, height: 1 });
  const m5 = msg('Гоша', 'user303', '2026-11-07T11:00:00', 'ок', { reply_to_message_id: m2['id'] });
  const m6 = msg('Анна Смирнова', 'user101', '18:00', 'спасибо', { reply_to_message_id: m4['id'] });
  const m7 = msg('Анна Смирнова', 'user101', '12:00', 'и ещё', { reply_to_message_id: m6['id'] }); // self-reply
  const m8 = msg('Борис Котов', 'user202', '12:30', 'а это к старому', { reply_to_message_id: 7 }); // outside the export
  const m9 = msg('Борис Котов', 'user202', '13:00', '', { file: 'files/act.pdf', media_type: 'document' });
  return chat([{ id: 1, type: 'service', date: '2026-11-02T08:00:00', actor: 'Анна Смирнова', actor_id: 'user101', action: 'create_group' }, m2, m3, m4, m5, m6, m7, m8, m9]);
}

describe('ops intake chat — Telegram Desktop export', () => {
  it('text as an array of segments is joined; quotes only with --quotes, names → codes, phone masked, amount kept', () => {
    expect(flattenText(['Сделаю, ', { type: 'bold', text: 'Анна' }, ' ', { type: 'link', text: 'x.ru' }])).toBe('Сделаю, Анна x.ru');
    expect(flattenText('plain')).toBe('plain');
    expect(flattenText(undefined)).toBe('');
    const noQ = opsIntakeChat(shiftChat(), 'result.json', { roles: { text: ROLES, file: 'roles.json' }, quotes: false });
    expect(noQ.status).toBe('ok');
    const d0 = noQ.evidenceDoc!;
    // the commitment sits in the segmented message — found through the joined text
    expect(item(d0, 'ch:M1:S_COMMITMENT').evidenceRef).toEqual(['msg:101']);
    // no names and no message text anywhere without --quotes
    const all0 = strings(d0).join('\n');
    for (const n of ['Анна', 'Смирнова', 'Борис', 'Котов', 'Гоша', 'user101', 'user303', 'наличными']) expect(all0).not.toContain(n);
    const q = opsIntakeChat(shiftChat(), 'result.json', { roles: { text: ROLES, file: 'roles.json' }, quotes: true }).evidenceDoc!;
    expect(item(q, 'ch:M1:S_COMMITMENT').quotes).toEqual([{ ref: 'msg:101', text: 'Сделаю, A1 через час' }]);
    const money = item(q, 'ch:M1:S_MONEY').quotes![0]!.text;
    expect(money).toContain('15 000 ₽');
    expect(money).toContain('[номер]');
    expect(money).not.toMatch(/912/);
    const allQ = strings(q).join('\n');
    for (const n of ['Анна', 'Смирнова', 'Борис', 'Котов', 'Гоша']) expect(allQ).not.toContain(n);
    expect(maskQuote('пиши @boris_k, Котов в курсе', [['Котов', 'M1']])).toBe('пиши @…, M1 в курсе');
  });

  it('replies: who answers whom, the hub, a self-reply and a reply outside the export are not edges', () => {
    const doc = opsIntakeChat(shiftChat(), 'result.json', { roles: { text: ROLES, file: 'roles.json' }, quotes: false });
    const d = doc.evidenceDoc!;
    expect(d.people.map((p) => [p.code, p.role, p.messages])).toEqual([['A1', 'desk', 3], ['M1', 'mech', 4], ['U1', null, 1]]);
    expect(item(d, 'ch:A1:S_REPLIED_BY').partners).toEqual([{ person: 'M1', n: 1 }, { person: 'U1', n: 1 }]);
    expect(item(d, 'ch:A1:S_REPLIES_TO')).toMatchObject({ value: 1, partners: [{ person: 'M1', n: 1 }], evidenceRef: ['msg:104'] });
    expect(item(d, 'ch:M1:S_REPLIES_TO')).toMatchObject({ value: 1, evidenceRef: ['msg:101'] }); // msg 106 replies to id 7 (outside)
    // 3 replies between people; A1 receives 2 from 2 people = 67 % ≥ 40 % → hub; M1 receives 1 → not a hub
    expect(item(d, 'ch:A1:S_HUB')).toMatchObject({ value: 2, share: 0.667 });
    expect(d.items.some((i) => i.id === 'ch:M1:S_HUB')).toBe(false);
    expect(doc.warnings.map((w) => w.code)).toEqual(expect.arrayContaining(['E_INTAKE_REPLY_OUTSIDE', 'E_INTAKE_UNMAPPED']));
    // a stricter hub share removes the hub (with the top-k rule switched off: --hub-top 0)
    const strict = opsIntakeChat(shiftChat(), 'result.json', { roles: { text: ROLES, file: 'roles.json' }, quotes: false, hubShare: '0.7', hubTop: '0' }).evidenceDoc!;
    expect(strict.items.some((i) => i.signal === 'S_HUB')).toBe(false);
    // photos and files are separate signals with refs
    expect(item(d, 'ch:M1:S_PHOTOS')).toMatchObject({ value: 1, evidenceRef: ['msg:102'] });
    expect(item(d, 'ch:M1:S_FILES')).toMatchObject({ value: 1, evidenceRef: ['msg:107'] });
    expect(d.items.every((i) => i.level === 'record' && i.decisionGrade && i.source === 'chat')).toBe(true);
  });

  it('off-hours: 9-18 means 09:00 ≤ t < 18:00 on Mon–Fri; 18:00 and a Saturday are outside; a night shift wraps midnight', () => {
    const w = { start: 9, end: 18, days: [1, 2, 3, 4, 5] };
    const at = (s: string): boolean => isWorkTime(clockOf(s)!, w);
    expect(at('2026-11-02T09:00:00')).toBe(true);
    expect(at('2026-11-02T17:59:59')).toBe(true);
    expect(at('2026-11-02T18:00:00')).toBe(false);
    expect(at('2026-11-02T08:59:00')).toBe(false);
    expect(at('2026-11-07T12:00:00')).toBe(false); // Saturday
    expect(clockOf('2026-11-08T12:00:00')!.weekday).toBe(7);
    expect(isWorkTime(clockOf('2026-11-02T23:30:00')!, { start: 22, end: 6, days: [1, 2, 3, 4, 5, 6, 7] })).toBe(true);
    expect(isWorkTime(clockOf('2026-11-02T06:00:00')!, { start: 22, end: 6, days: [1, 2, 3, 4, 5, 6, 7] })).toBe(false);
    const d = opsIntakeChat(shiftChat(), 'result.json', { roles: { text: ROLES, file: 'roles.json' }, quotes: false }).evidenceDoc!;
    // A1: 08:10 (outside), 18:00 (outside), 12:00 (inside) → 2 of 3
    expect(item(d, 'ch:A1:S_OFF_HOURS')).toMatchObject({ value: 2, share: 0.667, evidenceRef: ['msg:100', 'msg:104'] });
    expect(item(d, 'ch:M1:S_OFF_HOURS')).toMatchObject({ value: 1, evidenceRef: ['msg:102'] });
    expect(item(d, 'ch:U1:S_OFF_HOURS')).toMatchObject({ value: 1, share: 1 });
    // --hours 8-23 --days 1-7: nothing is outside for A1
    const wide = opsIntakeChat(shiftChat(), 'result.json', { roles: { text: ROLES, file: 'roles.json' }, quotes: false, hours: '8-23', days: '1-7' }).evidenceDoc!;
    expect(item(wide, 'ch:A1:S_OFF_HOURS').value).toBe(0);
    expect(wide.params).toMatchObject({ hours: '8-23', days: [1, 2, 3, 4, 5, 6, 7] });
  });

  it('an empty chat is refused, nothing written; broken JSON and a whole-account export are a clear invalid', async () => {
    const empty = join(dir, 'empty.json'); writeFileSync(empty, chat([]));
    const out = join(dir, 'ev.json');
    const r = await run(['intake', 'chat', empty, '--out', out]);
    expect(r.code).toBe(1);
    const env = JSON.parse(r.out) as { status: string; errors: Array<{ code: string }> };
    expect(env.status).toBe('refused');
    expect(env.errors[0]!.code).toBe('E_INTAKE_EMPTY');
    expect(existsSync(out)).toBe(false);
    const broken = join(dir, 'broken.json'); writeFileSync(broken, chat([msg('A', 'user1', '10:00', 'x')]).slice(0, 60));
    const b = await run(['intake', 'chat', broken]);
    expect(b.code).toBe(1);
    const be = JSON.parse(b.out) as { status: string; errors: Array<{ code: string; text: string; hint?: string }> };
    expect(be.status).toBe('invalid');
    expect(be.errors[0]!.code).toBe('E_INTAKE_JSON');
    expect(be.errors[0]!.text).toContain('не JSON');
    expect(be.errors[0]!.hint).toContain('Telegram Desktop');
    const full = opsIntakeChat(JSON.stringify({ about: 'x', chats: { list: [] } }), 'result.json', { quotes: false });
    expect(full.errors[0]).toMatchObject({ code: 'E_INTAKE_SHAPE' });
    expect(full.errors[0]!.text).toContain('chats.list');
    const missing = await run(['intake', 'chat', join(dir, 'nope.json')]);
    expect(missing.code).toBe(2);
    expect((JSON.parse(missing.out) as { errors: Array<{ code: string }> }).errors[0]!.code).toBe('E_READ');
  });

  it('dictionaries are parameters: --dict replaces a list; English words match by default', () => {
    const c = chat([msg('Ann', 'user101', '10:00', "I'll pick up the car, cash 200 $"), msg('Bob', 'user202', '10:05', 'please check the brakes')]);
    const d = opsIntakeChat(c, 'result.json', { quotes: false }).evidenceDoc!;
    expect(d.items.filter((i) => i.person === 'U1').map((i) => i.signal)).toEqual(expect.arrayContaining(['S_COMMITMENT', 'S_MONEY']));
    expect(item(d, 'ch:U2:S_ASSIGNMENT').value).toBe(1);
    const custom = opsIntakeChat(c, 'result.json', { quotes: false, dict: JSON.stringify({ assignment: ['brakes'], money: ['никогда'] }) }).evidenceDoc!;
    expect(item(custom, 'ch:U2:S_ASSIGNMENT').value).toBe(1);
    expect(custom.items.some((i) => i.signal === 'S_MONEY')).toBe(false);
    expect(item(custom, 'ch:U1:S_COMMITMENT').value).toBe(1); // a key not given keeps the default list
    const bad = opsIntakeChat(c, 'result.json', { quotes: false, dict: JSON.stringify({ bribes: ['x'] }) });
    expect(bad.errors[0]!.code).toBe('E_INTAKE_DICT');
    // a dictionary entry matches at a word start, not inside a word: "канал" does not hit "нал"
    const k = opsIntakeChat(chat([msg('Ann', 'user101', '10:00', 'канал обновили')]), 'result.json', { quotes: false }).evidenceDoc!;
    expect(k.items.some((i) => i.signal === 'S_MONEY')).toBe(false);
  });

  it('the same input gives the same evidence; --lang en changes only the text, not ids, codes or numbers', async () => {
    const f = join(dir, 'result.json'); writeFileSync(f, shiftChat());
    const roles = join(dir, 'roles.json'); writeFileSync(roles, ROLES);
    const ru1 = join(dir, 'ru1.json'); const ru2 = join(dir, 'ru2.json'); const en = join(dir, 'en.json');
    expect((await run(['intake', 'chat', f, '--roles', roles, '--out', ru1])).code).toBe(0);
    expect((await run(['intake', 'chat', f, '--roles', roles, '--out', ru2])).code).toBe(0);
    expect(readFileSync(ru1, 'utf-8')).toBe(readFileSync(ru2, 'utf-8'));
    const r = await run(['intake', 'chat', f, '--roles', roles, '--out', en, '--lang', 'en']);
    expect(r.code).toBe(0);
    const env = JSON.parse(r.out) as { warnings: Array<{ text: string }>; result: { out: string; evidence?: unknown } };
    expect(env.result.out).toBe('en.json');
    expect(env.result.evidence).toBeUndefined();
    for (const w of env.warnings) expect(w.text).not.toMatch(CYR);
    expect(r.err).toMatch(/items \(record \d+/);
    const dr = JSON.parse(readFileSync(ru1, 'utf-8')) as EvidenceDoc; const de = JSON.parse(readFileSync(en, 'utf-8')) as EvidenceDoc;
    for (const i of de.items) expect(i.statement).not.toMatch(CYR);
    const shape = (d: EvidenceDoc): unknown => d.items.map(({ statement: _s, ...rest }) => rest);
    expect(shape(de)).toEqual(shape(dr));
    expect(item(de, 'ch:A1:S_OFF_HOURS').statement).toBe('outside working hours: 2 of 3');
  });

  it('argument errors are exit 2 with E_ARGS', async () => {
    const f = join(dir, 'result.json'); writeFileSync(f, shiftChat());
    for (const argv of [['intake'], ['intake', 'chat'], ['intake', 'chat', f, '--hours', '25-3'], ['intake', 'chat', f, '--days', '0-5'], ['intake', 'chat', f, '--max-refs', '0'], ['intake', 'chat', f, '--bogus', '1'], ['intake', 'chat', f, '--out', f]]) {
      const r = await run(argv);
      expect(r.code, argv.join(' ')).toBe(2);
      expect((JSON.parse(r.out) as { errors: Array<{ code: string }> }).errors[0]!.code).toBe('E_ARGS');
    }
  });

  it('--max-refs caps the references, refsTotal keeps the count', () => {
    const many = chat(Array.from({ length: 30 }, (_, i) => msg('Ann', 'user101', `10:${String(i).padStart(2, '0')}`, 'x')));
    const d = opsIntakeChat(many, 'result.json', { quotes: false, maxRefs: '5' }).evidenceDoc!;
    expect(item(d, 'ch:U1:S_MESSAGES')).toMatchObject({ value: 30, refsTotal: 30 });
    expect(item(d, 'ch:U1:S_MESSAGES').evidenceRef).toHaveLength(5);
  });
});

describe('ops intake interviews — answer form → claims', () => {
  const FORM = [
    'role,person_code,question_id,answer,case_date,evidence_ref',
    'desk,A1,Q1,"Развожу ключи вечером, если механик ушёл",,',
    'desk,A1,Q5,"Отвезла ключи от машины 12",2026-11-02,',
    'desk,A1,Q4,"Видно в чате смены",,msg:2|msg:5',
    'desk,A1,Q1,"Ещё принимаю оплату ""в долг""",02.11.2026,',
    'mech,M1,Q1,,,',
    'mech,M1,Q2,"Никто не примет наличные",31.02.2026,',
    'mech,Иван Петров,Q3,"Заметит старший",,',
    ',M1,Q3,"без роли",,',
    '',
  ].join('\n');

  it('said / case / record; a said claim is not a basis for a decision; rows and dates are checked', () => {
    const doc = opsIntakeInterviews(FORM, 'answers.csv');
    expect(doc.status).toBe('ok');
    const d = doc.evidenceDoc!;
    expect(d.items.map((i) => [i.id, i.level, i.decisionGrade])).toEqual([
      ['iv:A1:Q1', 'said', false], ['iv:A1:Q5', 'case', true], ['iv:A1:Q4', 'record', true], ['iv:A1:Q1#2', 'case', true], ['iv:M1:Q2', 'said', false],
    ]);
    expect(item(d, 'iv:A1:Q1').note).toContain('решение по нему не принимается');
    expect(item(d, 'iv:A1:Q1').statement).toBe('Развожу ключи вечером, если механик ушёл');
    expect(item(d, 'iv:A1:Q1#2')).toMatchObject({ caseDate: '2026-11-02', statement: 'Ещё принимаю оплату "в долг"' });
    expect(item(d, 'iv:A1:Q4').evidenceRef).toEqual(['msg:2', 'msg:5']);
    expect(item(d, 'iv:M1:Q2').caseDate).toBeUndefined();
    expect(d.summary.byLevel).toEqual({ said: 2, case: 2, record: 1 });
    expect(doc.meta).toMatchObject({ unanswered: 1, rejectedRows: 2 });
    const w = doc.warnings.map((x) => `${x.code} ${x.text}`);
    expect(w.some((x) => x.startsWith('E_INTAKE_DATE') && x.includes('строка 7'))).toBe(true);
    expect(w.some((x) => x.startsWith('E_INTAKE_ROW') && x.includes('строка 8') && x.includes('код'))).toBe(true); // a name instead of a code
    expect(w.some((x) => x.startsWith('E_INTAKE_ROW') && x.includes('строка 9'))).toBe(true);
    expect(w.some((x) => x.startsWith('E_INTAKE_SAID') && x.includes(': 2'))).toBe(true);
  });

  it('semicolon separator and a multi-line quoted answer; a form without answers is refused; a wrong header is invalid', () => {
    const semi = 'role;person_code;question_id;answer;case_date;evidence_ref\r\ndesk;A1;Q1;"строка один\r\nстрока два";;\r\ndesk;A1;Q2;x;bad;\r\n';
    const d = opsIntakeInterviews(semi, 'a.csv');
    expect(d.evidenceDoc!.items[0]!.statement).toBe('строка один\r\nстрока два');
    expect(d.warnings.find((w) => w.code === 'E_INTAKE_DATE')!.text).toContain('строка 4'); // physical line after the 2-line cell
    const none = opsIntakeInterviews('role,person_code,question_id,answer,case_date,evidence_ref\ndesk,A1,Q1,,,\n', 'a.csv');
    expect(none.status).toBe('refused');
    expect(none.errors[0]!.code).toBe('E_INTAKE_EMPTY');
    const bad = opsIntakeInterviews('who,what\nx,y\n', 'a.csv');
    expect(bad.status).toBe('invalid');
    expect(bad.errors[0]!.code).toBe('E_INTAKE_FORM');
  });

  it('CLI: --out gets the evidence document, the envelope goes to stdout; en text without Cyrillic', async () => {
    const f = join(dir, 'answers.csv');
    writeFileSync(f, ['role,person_code,question_id,answer,case_date,evidence_ref', 'desk,A1,Q1,Deliver keys in the evening,,', 'desk,A1,Q5,Took keys to car 12,31.02.2026,', 'desk,Ann Lee,Q2,x,,', ''].join('\n'));
    const out = join(dir, 'evidence.json');
    const r = await run(['intake', 'interviews', f, '--out', out, '--lang', 'en']);
    expect(r.code).toBe(0);
    const env = JSON.parse(r.out) as { status: string; meta: { tool: string }; warnings: Array<{ text: string }> };
    expect(env.meta.tool).toBe('ops intake interviews');
    for (const w of env.warnings) expect(w.text).not.toMatch(CYR);
    const d = JSON.parse(readFileSync(out, 'utf-8')) as EvidenceDoc;
    expect(d).toMatchObject({ kind: 'ops-intake-evidence', version: 1, source: { type: 'interviews', file: 'answers.csv' } });
    expect(item(d, 'iv:A1:Q1').note).toBe('said only, no case — not a basis for a decision');
  });
});

describe('ops intake interview-script', () => {
  it('5–8 questions per role, a form row per person × question, files written', async () => {
    const roles = join(dir, 'roles.json'); writeFileSync(roles, ROLES);
    const md = join(dir, 'script.md'); const form = join(dir, 'form.csv');
    const r = await run(['intake', 'interview-script', '--roles', roles, '--md', md, '--form', form]);
    expect(r.code).toBe(0);
    const env = JSON.parse(r.out) as { result: { questions: Array<{ id: string }>; formRows: number } };
    const n = env.result.questions.length;
    expect(n).toBeGreaterThanOrEqual(5); expect(n).toBeLessThanOrEqual(8);
    expect(env.result.questions.map((q) => q.id)).toEqual(['Q1', 'Q2', 'Q3', 'Q4', 'Q5', 'Q6', 'Q7']);
    expect(env.result.formRows).toBe(3 * n); // A1, M1, M2
    const lines = readFileSync(form, 'utf-8').trim().split('\n');
    expect(lines[0]).toBe('role,person_code,question_id,answer,case_date,evidence_ref');
    expect(lines[1]).toBe('desk,A1,Q1,,,');
    expect(lines).toContain('mech,M2,Q7,,,');
    const text = readFileSync(md, 'utf-8');
    expect(text).toContain('## Роль: Механик (`mech`)');
    expect(text).toContain('сломается');
    expect(text).toContain('решение по нему не принимается');
    // the empty form round-trips: no answers → refused, not a crash
    expect(opsIntakeInterviews(readFileSync(form, 'utf-8'), 'form.csv').errors[0]!.code).toBe('E_INTAKE_EMPTY');
  });

  it('roles from CSV; a role without people; bad roles are invalid; en script has no Cyrillic of its own', async () => {
    const csv = 'role,title,person_code,chat\ndesk,Front desk,A1,user101|Ann\ndesk,,A2,\nwash,Washer,,\n';
    const p = parseRoles(csv);
    expect('roles' in p && p.roles.map((r) => [r.role, r.title, r.people.map((x) => x.code)])).toEqual([['desk', 'Front desk', ['A1', 'A2']], ['wash', 'Washer', []]]);
    const doc = opsIntakeScript(csv, 'roles.csv', {});
    expect(doc.warnings.map((w) => w.code)).toEqual(['E_INTAKE_NO_PEOPLE']);
    expect(doc.result!.form).toContain('wash,,Q1,,,');
    expect(opsIntakeScript(JSON.stringify({ roles: [{ role: 'a', people: ['X1'] }, { role: 'b', people: ['X1'] }] }), 'r.json', {}).errors[0]!.code).toBe('E_INTAKE_ROLES');
    expect(opsIntakeScript('{"roles": [', 'r.json', {}).errors[0]!.code).toBe('E_INTAKE_ROLES');
    expect(opsIntakeScript(JSON.stringify({ roles: [{ role: 'a', people: [{ code: 'Иван Петров' }] }] }), 'r.json', {}).errors[0]!.code).toBe('E_INTAKE_ROLES');
    const f = join(dir, 'roles.csv'); writeFileSync(f, csv);
    const r = await run(['intake', 'interview-script', '--roles', f, '--lang', 'en']);
    expect(r.code).toBe(0);
    const env = JSON.parse(r.out) as { result: { markdown: string } };
    expect(env.result.markdown).not.toMatch(CYR);
    expect(env.result.markdown).toContain('What breaks or gets stuck');
  });
});

describe('ops intake — review fixes (schema, masking, stickers, night shift)', () => {
  it('intake envelopes (chat, interviews, interview-script, argument error) pass contract/output.schema.json', async () => {
    const Ajv2020 = (await import('ajv/dist/2020.js')).default;
    const { fileURLToPath } = await import('node:url');
    const contract = fileURLToPath(new URL('../../../../contract/output.schema.json', import.meta.url));
    const ajv = new Ajv2020({ allErrors: true, strict: true, strictRequired: false, allowUnionTypes: true });
    const check = ajv.compile(JSON.parse(readFileSync(contract, 'utf8')) as object);
    const f = join(dir, 'result.json'); writeFileSync(f, shiftChat());
    const roles = join(dir, 'roles.json'); writeFileSync(roles, ROLES);
    const ans = join(dir, 'answers.csv'); writeFileSync(ans, 'role,person_code,question_id,answer,case_date,evidence_ref\ndesk,A1,Q1,x,,\n');
    for (const argv of [['intake', 'chat', f, '--roles', roles, '--quotes'], ['intake', 'interviews', ans], ['intake', 'interview-script', '--roles', roles], ['intake']]) {
      const r = await run(argv);
      const env = JSON.parse(r.out) as object;
      expect(check(env), `${argv.join(' ')}: ${JSON.stringify(check.errors)}`).toBe(true);
    }
  });

  it('--quotes masks Georgian mobiles, t.me / http links, whole e-mails and participant names in any case form', () => {
    const roles: Array<[string, string]> = [['Анна Ли', 'A1'], ['Анна', 'A1'], ['Борис Котов', 'M1'], ['Борис', 'M1'], ['Котов', 'M1']];
    const m = (s: string): string => maskQuote(s, roles);
    expect(m('звони 555 123 456')).not.toMatch(/555/);
    expect(m('звони +995 555 12 34 56')).not.toMatch(/555/);
    expect(m('итого 1 500 000 000 ₾ за месяц')).toContain('1 500 000 000');
    expect(m('итого 15 000 ₽')).toContain('15 000 ₽');
    expect(m('пиши в t.me/annali')).not.toMatch(/annali/);
    expect(m('см. https://example.org/a?b=1')).not.toMatch(/example/);
    expect(m('почта anna.li@mail.ru')).not.toMatch(/anna|mail/);
    expect(m('передай Анне и Котову, Бориса нет')).toBe('передай A1 и M1, M1 нет');
  });

  it('--quotes warns that quotes may hold names of third parties; interviews warn that answers are kept as written', () => {
    const q = opsIntakeChat(shiftChat(), 'result.json', { roles: { text: ROLES, file: 'roles.json' }, quotes: true });
    expect(q.warnings.map((w) => w.code)).toContain('W_INTAKE_THIRD_PARTY');
    const noQ = opsIntakeChat(shiftChat(), 'result.json', { roles: { text: ROLES, file: 'roles.json' }, quotes: false });
    expect(noQ.warnings.map((w) => w.code)).not.toContain('W_INTAKE_THIRD_PARTY');
    const iv = opsIntakeInterviews('role,person_code,question_id,answer,case_date,evidence_ref\ndesk,A1,Q1,"Звоню Ивану +995 555 12 34 56",,\n', 'a.csv');
    expect(iv.warnings.map((w) => w.code)).toContain('W_INTAKE_VERBATIM');
  });

  it('stickers and animations (as Telegram Desktop writes them, with a file field) are not files', () => {
    const c = chat([
      msg('Ann', 'user101', '10:00', '', { file: 'stickers/sticker.webp', file_name: 'sticker.webp', file_size: 20480, thumbnail: 'stickers/sticker.webp_thumb.jpg', thumbnail_file_size: 4096, media_type: 'sticker', sticker_emoji: '👍', width: 512, height: 512 }),
      msg('Ann', 'user101', '10:01', '', { file: '(File not included. Change data exporting settings to download.)', file_size: 30000, media_type: 'sticker', sticker_emoji: '🙂', width: 512, height: 512 }),
      msg('Ann', 'user101', '10:02', '', { file: 'video_files/gif.mp4', file_name: 'gif.mp4', file_size: 99000, thumbnail: 'video_files/gif.mp4_thumb.jpg', media_type: 'animation', mime_type: 'video/mp4', duration_seconds: 2, width: 320, height: 240 }),
      msg('Ann', 'user101', '10:03', '', { file: 'files/act.pdf', file_name: 'act.pdf', file_size: 1000, mime_type: 'application/pdf' }),
    ]);
    const d = opsIntakeChat(c, 'result.json', { quotes: false }).evidenceDoc!;
    expect(item(d, 'ch:U1:S_FILES')).toMatchObject({ value: 1, evidenceRef: ['msg:103'] });
  });

  it('night shift 22-6 on Mon–Fri: hours after midnight belong to the day the shift started', () => {
    const w = { start: 22, end: 6, days: [1, 2, 3, 4, 5] };
    const at = (s: string): boolean => isWorkTime(clockOf(s)!, w);
    expect(at('2026-11-06T23:00:00')).toBe(true); // Friday night
    expect(at('2026-11-07T02:00:00')).toBe(true); // Saturday 02:00 — the tail of Friday's shift
    expect(at('2026-11-07T23:00:00')).toBe(false); // Saturday night — no shift
    expect(at('2026-11-09T02:00:00')).toBe(false); // Monday 02:00 — the tail of Sunday's (non-existent) shift
    expect(at('2026-11-10T02:00:00')).toBe(true); // Tuesday 02:00 — Monday's shift
  });
});

describe('ops intake — live-run gaps (01.12): forum topics, tagged posts, relative hub, primary records', () => {
  /** a forum group as Telegram Desktop writes it: a topic starts with a service message `topic_created`; a message in the
   *  topic carries reply_to_message_id = that service message's id; a real reply carries the id of the message it answers */
  function forumChat(): string {
    nextId = 100;
    const t1 = { id: 1, type: 'service', date: '2026-11-02T08:00:00', actor: 'Анна Смирнова', actor_id: 'user101', action: 'topic_created', title: 'Мойка' };
    const t2 = { id: 2, type: 'service', date: '2026-11-02T08:01:00', actor: 'Анна Смирнова', actor_id: 'user101', action: 'topic_created', title: 'Брони' };
    const a = msg('Анна Смирнова', 'user101', '10:00', 'машина 12 на мойку', { reply_to_message_id: 1 });
    const b = msg('Борис Котов', 'user202', '10:05', 'принял', { reply_to_message_id: a['id'] }); // a real reply, inside topic 1
    const c = msg('Гоша', 'user303', '10:10', 'бронь на завтра', { reply_to_message_id: 2 });
    const d = msg('Анна Смирнова', 'user101', '10:20', 'подтверждаю', { reply_to_message_id: 2 });
    const e = msg('Борис Котов', 'user202', '10:30', 'в общем чате');
    return chat([t1, t2, a, b, c, d, e]);
  }

  it('forum: a reply to the topic-creation message is the topic, not a reply; every message has its topic; topic signal', () => {
    const parsed = parseChatExport(forumChat());
    if ('error' in parsed) throw new Error(parsed.detail);
    expect(parsed.messages.map((m) => [m.id, m.topic, m.replyTo])).toEqual([
      ['100', { id: '1', title: 'Мойка' }, null], ['101', { id: '1', title: 'Мойка' }, '100'],
      ['102', { id: '2', title: 'Брони' }, null], ['103', { id: '2', title: 'Брони' }, null], ['104', null, null],
    ]);
    const doc = opsIntakeChat(forumChat(), 'result.json', { roles: { text: ROLES, file: 'roles.json' }, quotes: false });
    const d = doc.evidenceDoc!;
    // the only real reply: M1 → A1
    expect(d.items.filter((i) => i.signal === 'S_REPLIES_TO').map((i) => [i.person, i.value])).toEqual([['M1', 1]]);
    expect(item(d, 'ch:A1:S_REPLIED_BY').partners).toEqual([{ person: 'M1', n: 1 }]);
    expect(doc.warnings.map((w) => w.code)).not.toContain('E_INTAKE_REPLY_OUTSIDE');
    expect(d.topics).toEqual([{ id: '1', title: 'Мойка', messages: 2, people: 2 }, { id: '2', title: 'Брони', messages: 2, people: 2 }]);
    expect(item(d, 'ch:A1:S_TOPICS')).toMatchObject({ value: 2, topics: [{ id: '1', n: 1 }, { id: '2', n: 1 }], evidenceRef: ['msg:100', 'msg:103'] });
    expect(item(d, 'ch:M1:S_TOPICS')).toMatchObject({ value: 1, topics: [{ id: '1', n: 1 }] });
    expect(item(d, 'ch:U1:S_TOPICS')).toMatchObject({ value: 1, topics: [{ id: '2', n: 1 }] });
    // a chat without topics: no topic field anywhere in the evidence
    const plain = opsIntakeChat(shiftChat(), 'result.json', { roles: { text: ROLES, file: 'roles.json' }, quotes: false }).evidenceDoc!;
    expect(plain.topics).toBeUndefined();
    expect(plain.items.some((i) => i.signal === 'S_TOPICS')).toBe(false);
  });

  it('S_TAGGED_POSTS: hashtag posts per person and week, top tags (--tags); such posts are not commitments / assignments', () => {
    nextId = 100;
    const c = chat([
      msg('Анна Смирнова', 'user101', '2026-11-02T10:00:00', [{ type: 'hashtag', text: '#акт' }, ' машина 12 сдана, сделаю фото']),
      msg('Анна Смирнова', 'user101', '2026-11-10T10:00:00', '#Акт #мойка машина 7, нужно проверить'),
      msg('Борис Котов', 'user202', '2026-11-03T10:00:00', '#чек 500 ₽'),
      msg('Борис Котов', 'user202', '2026-11-03T11:00:00', 'сделаю'),
    ]);
    const d = opsIntakeChat(c, 'result.json', { roles: { text: ROLES, file: 'roles.json' }, quotes: false }).evidenceDoc!;
    expect(item(d, 'ch:A1:S_TAGGED_POSTS')).toMatchObject({ value: 2, tags: [{ tag: '#акт', n: 2 }, { tag: '#мойка', n: 1 }], weeks: [{ week: '2026-W45', n: 1 }, { week: '2026-W46', n: 1 }], evidenceRef: ['msg:100', 'msg:101'] });
    expect(d.items.some((i) => i.person === 'A1' && (i.signal === 'S_COMMITMENT' || i.signal === 'S_ASSIGNMENT'))).toBe(false);
    expect(item(d, 'ch:M1:S_TAGGED_POSTS')).toMatchObject({ value: 1, tags: [{ tag: '#чек', n: 1 }] });
    expect(item(d, 'ch:M1:S_MONEY').value).toBe(1); // money is still counted on a tagged post
    expect(item(d, 'ch:M1:S_COMMITMENT')).toMatchObject({ value: 1, evidenceRef: ['msg:103'] });
    // --tags: only the listed tags make a tagged post; the other hashtag post is still a post-act, so it does not become
    // a commitment (T2 bug 2: --tags filters S_TAGGED_POSTS only)
    const t = opsIntakeChat(c, 'result.json', { roles: { text: ROLES, file: 'roles.json' }, quotes: false, tags: 'мойка' }).evidenceDoc!;
    expect(item(t, 'ch:A1:S_TAGGED_POSTS')).toMatchObject({ value: 1, tags: [{ tag: '#мойка', n: 1 }], evidenceRef: ['msg:101'] });
    expect(t.items.some((i) => i.id === 'ch:A1:S_COMMITMENT')).toBe(false);
    expect(t.params).toMatchObject({ tags: ['#мойка'] });
    // ISO weeks across the year boundary
    expect([isoWeekOf('2026-01-01T10:00:00'), isoWeekOf('2026-12-28T10:00:00'), isoWeekOf('2027-01-01T10:00:00'), isoWeekOf('2025-12-29T10:00:00'), isoWeekOf('x')]).toEqual(['2026-W01', '2026-W53', '2026-W53', '2026-W01', null]);
  });

  it('hub: share ≥ max(hub-share, 2 / people in replies) OR top-k by replies received (--hub-top, default 2); absolute numbers', () => {
    nextId = 100;
    const ids: Record<string, string> = {};
    const say = (who: string, key: string, to?: string): Record<string, unknown> => { const m = msg(who, `user_${who}`, '10:00', 'x', to !== undefined ? { reply_to_message_id: Number(ids[to]) } : {}); ids[key] = String(m['id']); return m; };
    // first messages of six people, then 9 replies: to P1 ×3 (3 people), to P2 ×2 (2 people), one each to P3…P6
    const ms = [say('P1', 'p1'), say('P2', 'p2'), say('P3', 'p3'), say('P4', 'p4'), say('P5', 'p5'), say('P6', 'p6'),
      say('P2', 'r1', 'p1'), say('P3', 'r2', 'p1'), say('P4', 'r3', 'p1'), say('P5', 'r4', 'p2'), say('P6', 'r5', 'p2'),
      say('P4', 'r6', 'p3'), say('P5', 'r7', 'p4'), say('P6', 'r8', 'p5'), say('P1', 'r9', 'p6')];
    const d = opsIntakeChat(chat(ms), 'result.json', { quotes: false }).evidenceDoc!;
    // P1 = U1 gets 3 of 9 (33 % < 40 %) — no hub by share, but top-1 and top-2 (U2, 2 of 9) by replies received
    expect(d.items.filter((i) => i.signal === 'S_HUB').map((i) => i.person)).toEqual(['U1', 'U2']);
    expect(item(d, 'ch:U1:S_HUB')).toMatchObject({ value: 3, received: 3, repliesTotal: 9, share: 0.333, rank: 1, by: ['top'] });
    expect(item(d, 'ch:U1:S_HUB').statement).toContain('3 из 9');
    expect(d.params).toMatchObject({ hubShare: 0.4, hubTop: 2, hubThreshold: 0.4 });
    expect(opsIntakeChat(chat(ms), 'result.json', { quotes: false, hubTop: '1' }).evidenceDoc!.items.filter((i) => i.signal === 'S_HUB').map((i) => i.person)).toEqual(['U1']);
    expect(opsIntakeChat(chat(ms), 'result.json', { quotes: false, hubTop: '0' }).evidenceDoc!.items.some((i) => i.signal === 'S_HUB')).toBe(false);
    // 3 people in replies: the share threshold is max(0.4, 2/3); 2 of 4 replies (50 %) is not a hub by share
    nextId = 100; for (const k of Object.keys(ids)) delete ids[k];
    const small = [say('A', 'a'), say('B', 'b'), say('C', 'c'), say('B', 'x1', 'a'), say('C', 'x2', 'a'), say('A', 'x3', 'b'), say('A', 'x4', 'c')];
    const s = opsIntakeChat(chat(small), 'result.json', { quotes: false, hubTop: '0' }).evidenceDoc!;
    expect(s.items.some((i) => i.signal === 'S_HUB')).toBe(false);
    expect(s.params).toMatchObject({ hubThreshold: 0.667 });
    expect(opsIntakeChat(chat(small), 'result.json', { quotes: false, hubTop: 'x' }).errors[0]!.code).toBe('E_ARGS');
  });

  it('interviews: "record" only for a reference to a primary record; source=secondary lowers to "said" with a note', () => {
    const FORM2 = [
      'role,person_code,question_id,answer,case_date,evidence_ref,source',
      'desk,A1,Q4,"Видно в чате",,видно в чате смены,self',
      'desk,A1,Q5,"Сдала кассу",2026-11-02,msg:123,',
      'desk,A1,Q6,"Ссылка",,https://example.org/sheet#row=4,',
      'desk,A1,Q7,"Журнал",,журнал.csv:45|msg:9,',
      'desk,A2,Q1,"Механик возит ключи",2026-11-02,msg:77,secondary',
      'desk,A2,Q2,"Что-то",,,colleague',
      '',
    ].join('\n');
    const doc = opsIntakeInterviews(FORM2, 'answers.csv');
    const d = doc.evidenceDoc!;
    expect(d.items.map((i) => [i.id, i.level, i.decisionGrade])).toEqual([
      ['iv:A1:Q4', 'case', true], ['iv:A1:Q5', 'record', true], ['iv:A1:Q6', 'record', true], ['iv:A1:Q7', 'record', true],
      ['iv:A2:Q1', 'said', false], ['iv:A2:Q2', 'said', false],
    ]);
    expect(item(d, 'iv:A1:Q4').note).toContain('не похожа на ссылку на первичную запись');
    expect(item(d, 'iv:A1:Q4').answerSource).toBe('self');
    expect(item(d, 'iv:A2:Q1')).toMatchObject({ answerSource: 'secondary', caseDate: '2026-11-02', evidenceRef: ['msg:77'] });
    expect(item(d, 'iv:A2:Q1').note).toContain('не сам носитель');
    expect(item(d, 'iv:A1:Q5').answerSource).toBeUndefined();
    const w = doc.warnings.map((x) => x.code);
    expect(w).toEqual(expect.arrayContaining(['E_INTAKE_WEAK_REF', 'E_INTAKE_SECONDARY', 'E_INTAKE_SOURCE']));
    expect(doc.warnings.find((x) => x.code === 'E_INTAKE_SOURCE')!.text).toContain('строка 7');
  });

  it('CLI: --tags and --hub-top are accepted by ops intake chat', async () => {
    const f = join(dir, 'result.json'); writeFileSync(f, forumChat());
    const r = await run(['intake', 'chat', f, '--tags', 'акт,мойка', '--hub-top', '3']);
    expect(r.code).toBe(0);
    const env = JSON.parse(r.out) as { result: { evidence: EvidenceDoc } };
    expect(env.result.evidence.params).toMatchObject({ hubTop: 3, tags: ['#акт', '#мойка'] });
  });
});
