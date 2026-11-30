/**
 * `ops intake chat` — fixes after the first forward check on live chats (T2, 01.12). Every input here is synthetic,
 * built in the shape Telegram Desktop writes (`result.json`) or, for forum topics, in the shape of our own exporter
 * (`topic_id` on a message, `MessageActionTopicCreate` for a new topic). No real chat data.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { opsMain } from './ops-run.js';
import { opsIntakeChat } from './ops-intake.js';
import { botName, parseChatExport, type EvidenceDoc, type EvidenceItem } from '../logic/intake.js';

let nextId = 100;
/** a message from person `who` (from_id `user<who>`); Monday 2026-11-02 10:00 unless a date is given */
const msg = (who: string, text: unknown, extra: Record<string, unknown> = {}): Record<string, unknown> =>
  ({ id: nextId++, type: 'message', date: '2026-11-02T10:00:00', date_unixtime: '0', from: `Person ${who}`, from_id: `user${who}`, text, text_entities: [], ...extra });
const chat = (messages: unknown[]): string => JSON.stringify({ name: 'Synthetic', type: 'private_supergroup', id: 1, messages });
const item = (d: EvidenceDoc, id: string): EvidenceItem => { const x = d.items.find((i) => i.id === id); if (x === undefined) throw new Error(`no ${id}: ${d.items.map((i) => i.id).join(', ')}`); return x; };
const has = (d: EvidenceDoc, id: string): boolean => d.items.some((i) => i.id === id);
const run = async (argv: string[]): Promise<{ code: number; out: string; err: string }> => {
  const out: string[] = []; const err: string[] = [];
  const code = await opsMain(argv, (s) => err.push(s), (s) => out.push(s));
  return { code, out: out.join(''), err: err.join('\n') };
};

let dir: string;
let savedLang: string | undefined;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'ops-intake-t2-')); nextId = 100; savedLang = process.env['NERCY_LANG']; delete process.env['NERCY_LANG']; });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); if (savedLang === undefined) delete process.env['NERCY_LANG']; else process.env['NERCY_LANG'] = savedLang; });

describe('T2 bug 1: --tags folds ё/е and case', () => {
  it('--tags приём,выдача counts #прием, #приём and #ВЫДАЧА (3 of 3), under the tag as listed', () => {
    const c = chat([msg('1', '#прием машина 12'), msg('1', '#приём машина 13'), msg('2', '#ВЫДАЧА машина 14')]);
    const d = opsIntakeChat(c, 'result.json', { quotes: false, tags: 'приём,выдача' }).evidenceDoc!;
    expect(item(d, 'ch:U1:S_TAGGED_POSTS')).toMatchObject({ value: 2, tags: [{ tag: '#приём', n: 2 }] });
    expect(item(d, 'ch:U2:S_TAGGED_POSTS')).toMatchObject({ value: 1, tags: [{ tag: '#выдача', n: 1 }] });
    // the list given with е finds ё in messages too; a duplicate by folding is one tag
    const e = opsIntakeChat(c, 'result.json', { quotes: false, tags: 'прием,ПРИЁМ' }).evidenceDoc!;
    expect(item(e, 'ch:U1:S_TAGGED_POSTS')).toMatchObject({ value: 2, tags: [{ tag: '#прием', n: 2 }] });
    expect(e.params).toMatchObject({ tags: ['#прием'] });
  });
});

describe('T2 item 9: @-mentions (S_MENTIONS)', () => {
  it('text_entities mention (@handle via the roles file) and mention_name (user_id) → who is mentioned, by whom; self and unknown handles are not edges', () => {
    const roles = JSON.stringify({ roles: [{ role: 'boss', people: [{ code: 'B1', chat: ['user7', '@Boss_Handle'] }] }, { role: 'line', people: [{ code: 'L1', chat: ['user1'] }, { code: 'L2', chat: ['user2'] }] }] });
    const c = chat([
      msg('7', 'утро'),
      msg('1', '@boss_handle штраф по машине 12', { text_entities: [{ type: 'mention', text: '@boss_handle' }, { type: 'plain', text: ' штраф по машине 12' }] }),
      // Telegram Desktop also writes the entities inside `text` when it is an array
      msg('2', [{ type: 'mention_name', text: 'Босс', user_id: 7 }, ' посмотри'], { text_entities: undefined }),
      msg('2', 'и @L1_nick тоже', { text_entities: [{ type: 'mention_name', text: 'Лина', user_id: 1 }, { type: 'mention', text: '@stranger' }] }),
      msg('7', 'сам себе @boss_handle', { text_entities: [{ type: 'mention', text: '@boss_handle' }] }),
    ]);
    const r = opsIntakeChat(c, 'result.json', { roles: { text: roles, file: 'roles.json' }, quotes: false });
    const d = r.evidenceDoc!;
    expect(item(d, 'ch:B1:S_MENTIONS')).toMatchObject({ value: 2, share: 0.667, partners: [{ person: 'L1', n: 1 }, { person: 'L2', n: 1 }], evidenceRef: ['msg:101', 'msg:102'] });
    expect(item(d, 'ch:L1:S_MENTIONS')).toMatchObject({ value: 1, partners: [{ person: 'L2', n: 1 }], evidenceRef: ['msg:103'] });
    expect(has(d, 'ch:L2:S_MENTIONS')).toBe(false);
    expect(r.warnings.find((w) => w.code === 'W_INTAKE_MENTION_UNMAPPED')?.text).toContain('1');
    // no handle or name reaches the output
    expect(JSON.stringify(d)).not.toMatch(/boss_handle|stranger|Босс|Лина/i);
  });
});

describe('T2 item 3: "addressed" and "answers others" as two measures; the expert node', () => {
  const q = (who: string, text: string, reply?: number, extra: Record<string, unknown> = {}): Record<string, unknown> => msg(who, text, { ...(reply !== undefined ? { reply_to_message_id: reply } : {}), ...extra });
  it('hub_expert: one person answers three askers → S_EXPERT and S_ANSWERS_OTHERS; nobody is an S_HUB', () => {
    const d = opsIntakeChat(chat([q('1', 'вопрос 1'), q('2', 'вопрос 2'), q('3', 'вопрос 3'), q('9', 'ответ', 100), q('9', 'ответ', 101), q('9', 'ответ', 102)]), 'result.json', { quotes: false }).evidenceDoc!;
    expect(d.items.some((i) => i.signal === 'S_HUB')).toBe(false);
    expect(item(d, 'ch:U4:S_ANSWERS_OTHERS')).toMatchObject({ value: 3, share: 1, distinct: 3, repliesTotal: 3, rank: 1 });
    expect(item(d, 'ch:U4:S_EXPERT')).toMatchObject({ value: 3, sent: 3, share: 1, repliesTotal: 3, rank: 1, by: ['share', 'top'], partners: [{ person: 'U1', n: 1 }, { person: 'U2', n: 1 }, { person: 'U3', n: 1 }] });
    expect(item(d, 'ch:U4:S_EXPERT').statement).toContain('3 из 3');
    expect(d.items.filter((i) => i.signal === 'S_EXPERT').map((i) => i.person)).toEqual(['U4']);
    expect(item(d, 'ch:U1:S_ADDRESSED')).toMatchObject({ value: 1, received: 1, mentioned: 0, distinct: 1, share: 0.333 });
  });

  it('hub_asker: the one who asks is "addressed" (old S_HUB kept as is), but not an expert; mentions count towards "addressed"', () => {
    const d = opsIntakeChat(chat([q('1', 'а это как?'), q('2', 'так', 100), q('3', 'или так', 100), q('1', 'а это?'), q('2', 'вот', 103),
      q('4', 'сообщение', undefined, { text_entities: [{ type: 'mention_name', text: 'B', user_id: 2 }] })]), 'result.json', { quotes: false }).evidenceDoc!;
    expect(item(d, 'ch:U1:S_HUB')).toMatchObject({ value: 2, received: 3, repliesTotal: 3, share: 1, rank: 1 });
    expect(d.items.some((i) => i.signal === 'S_EXPERT')).toBe(false); // U2 and U3 answer one person only
    expect(item(d, 'ch:U1:S_ADDRESSED')).toMatchObject({ value: 3, received: 3, mentioned: 0, distinct: 2, share: 0.75, rank: 1 });
    expect(item(d, 'ch:U2:S_ADDRESSED')).toMatchObject({ value: 1, received: 0, mentioned: 1, distinct: 1, share: 0.25, rank: 2 });
    expect(item(d, 'ch:U2:S_ANSWERS_OTHERS')).toMatchObject({ value: 2, distinct: 1, share: 0.667, rank: 1 });
    expect(item(d, 'ch:U3:S_ANSWERS_OTHERS')).toMatchObject({ value: 1, distinct: 1, share: 0.333, rank: 2 });
  });

  it('expert = top by replies to others among those who answer ≥ 2 different people; --hub-top and the share threshold apply', () => {
    // E1 answers 3 people ×1, E2 answers 2 people ×2 each (4 replies), N answers one person 5 times
    const ms = [q('a', 'a'), q('b', 'b'), q('c', 'c')]; // 100, 101, 102
    ms.push(q('e1', 'x', 100), q('e1', 'x', 101), q('e1', 'x', 102));
    ms.push(q('e2', 'x', 100), q('e2', 'x', 100), q('e2', 'x', 101), q('e2', 'x', 101));
    for (let i = 0; i < 5; i++) ms.push(q('n', 'x', 102));
    const d = opsIntakeChat(chat(ms), 'result.json', { quotes: false, hubTop: '1' }).evidenceDoc!;
    // codes: a U1, b U2, c U3, e1 U4, e2 U5, n U6; 12 replies; threshold max(0.4, 2/6) = 0.4
    expect(d.items.filter((i) => i.signal === 'S_EXPERT').map((i) => [i.person, i.rank, i.by])).toEqual([['U5', 1, ['top']]]);
    expect(item(d, 'ch:U6:S_ANSWERS_OTHERS')).toMatchObject({ value: 5, rank: 1 }); // most replies, one addressee: not an expert
    const d2 = opsIntakeChat(chat(ms), 'result.json', { quotes: false }).evidenceDoc!;
    expect(d2.items.filter((i) => i.signal === 'S_EXPERT').map((i) => [i.person, i.rank])).toEqual([['U4', 2], ['U5', 1]]);
    expect(opsIntakeChat(chat(ms), 'result.json', { quotes: false, hubTop: '0' }).evidenceDoc!.items.some((i) => i.signal === 'S_EXPERT')).toBe(false);
  });
});

describe('T2 item 5: the money dictionary (data module, --money-words)', () => {
  const MONEY = ['депозит 100 USD', 'сумма 250 GEL', 'взял 50 лар', 'сдал нал', 'ТНВТ 320', 'оплачено 40 евро', 'залог 300', 'безнал прошёл',
    'перевод на карту', '100usd', '20 € сдача', '₾15', 'оплатил', 'итого 30 долларов', 'EUR 40', '500 руб'];
  const NOT = ['едем на склад Европа', 'налог на имущество', 'наладил машину', 'Ларионов приехал', 'europe trip', 'сумка в багажнике', 'налево от входа'];
  it('currencies by code and word, numbers with a currency, deposit / sum / paid / cash words; no false hits on similar words', () => {
    const c = chat([...MONEY.map((t) => msg('1', t)), ...NOT.map((t) => msg('2', t))]);
    const d = opsIntakeChat(c, 'result.json', { quotes: false }).evidenceDoc!;
    const hit = item(d, 'ch:U1:S_MONEY').evidenceRef;
    const missed = MONEY.filter((_, i) => !hit.includes(`msg:${100 + i}`));
    expect(missed).toEqual(['ТНВТ 320']);
    expect(has(d, 'ch:U2:S_MONEY')).toBe(false);
  });

  it('--money-words <file> adds entries (one per line, # comments, =word for a whole word) to the dictionary; bad file is invalid', async () => {
    const c = chat(MONEY.map((t) => msg('1', t)));
    const d = opsIntakeChat(c, 'result.json', { quotes: false, moneyWords: '# local words\nтнвт\n\n=кэш\n' }).evidenceDoc!;
    expect(item(d, 'ch:U1:S_MONEY').value).toBe(MONEY.length);
    expect(d.params).toMatchObject({ moneyWords: 2 });
    expect(opsIntakeChat(c, 'result.json', { quotes: false, moneyWords: '# nothing\n' }).errors[0]!.code).toBe('E_INTAKE_DICT');
    const f = join(dir, 'result.json'); writeFileSync(f, c);
    const w = join(dir, 'money.txt'); writeFileSync(w, 'тнвт\n');
    const r = await run(['intake', 'chat', f, '--money-words', w]);
    expect(r.code).toBe(0);
    expect((JSON.parse(r.out) as { result: { evidence: EvidenceDoc } }).result.evidence.items.find((i) => i.id === 'ch:U1:S_MONEY')!.value).toBe(MONEY.length);
    expect((await run(['intake', 'chat', f, '--money-words', join(dir, 'none.txt')])).code).toBe(2);
  });
});

describe('T2 item 4: money and assignment — count and share of the person\'s messages, rank by share (--min-msgs)', () => {
  const build = (): string => {
    const ms: unknown[] = [];
    const add = (who: string, text: string, n: number): void => { for (let i = 0; i < n; i++) ms.push(msg(who, text)); };
    add('1', 'оплата 100', 3); add('1', 'нужно проверить', 6); add('1', 'ок', 21); // U1: 30 messages
    add('2', 'оплата 100', 10); add('2', 'нужно проверить', 2); add('2', 'ок', 13); // U2: 25 messages
    add('3', 'оплата 100', 5); // U3: 5 messages
    return chat(ms);
  };
  it('share = matches / own messages; rank by share among people with ≥ --min-msgs (20) messages; fewer — no rank, ranked: false', () => {
    const d = opsIntakeChat(build(), 'result.json', { quotes: false }).evidenceDoc!;
    expect(item(d, 'ch:U1:S_MONEY')).toMatchObject({ value: 3, share: 0.1, rank: 2, rankTotal: 2 });
    expect(item(d, 'ch:U2:S_MONEY')).toMatchObject({ value: 10, share: 0.4, rank: 1, rankTotal: 2 });
    const u3 = item(d, 'ch:U3:S_MONEY');
    expect(u3).toMatchObject({ value: 5, share: 1 });
    expect(u3.rank).toBeUndefined();
    expect(u3.ranked).toBe(false);
    expect(item(d, 'ch:U1:S_ASSIGNMENT')).toMatchObject({ value: 6, share: 0.2, rank: 1, rankTotal: 2 });
    expect(item(d, 'ch:U2:S_ASSIGNMENT')).toMatchObject({ value: 2, share: 0.08, rank: 2 });
    expect(item(d, 'ch:U2:S_MONEY').statement).toContain('10'); // the old statement is kept
    expect(d.params).toMatchObject({ minMsgs: 20 });
    const low = opsIntakeChat(build(), 'result.json', { quotes: false, minMsgs: '5' }).evidenceDoc!;
    expect(item(low, 'ch:U3:S_MONEY')).toMatchObject({ rank: 1, rankTotal: 3 });
    expect(item(low, 'ch:U2:S_MONEY')).toMatchObject({ rank: 2 });
    expect(opsIntakeChat(build(), 'result.json', { quotes: false, minMsgs: 'x' }).errors[0]!.code).toBe('E_ARGS');
  });

  it('CLI: --min-msgs is accepted', async () => {
    const f = join(dir, 'result.json'); writeFileSync(f, build());
    const r = await run(['intake', 'chat', f, '--min-msgs', '1']);
    expect(r.code).toBe(0);
    expect((JSON.parse(r.out) as { result: { evidence: EvidenceDoc } }).result.evidence.params).toMatchObject({ minMsgs: 1 });
  });
});

describe('T2 item 6: bots and shared accounts', () => {
  it('a bot (name ends in "bot", or most messages via_bot) keeps its counts, is warned about and is left out of every ranking', () => {
    const bot = (text: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({ ...msg('77', text, extra), from: 'CRM Bot' });
    const c = chat([
      bot('Штраф 50 GEL'), bot('Штраф 60 GEL'),
      msg('1', 'оплата 10', { reply_to_message_id: 100 }), msg('2', 'ок', { reply_to_message_id: 101 }),
      msg('2', 'принял', { reply_to_message_id: 102 }), msg('1', 'ок', { reply_to_message_id: 103 }),
      msg('5', 'gif', { via_bot: '@gif' }), msg('5', 'gif', { via_bot: '@gif' }),
    ]);
    const r = opsIntakeChat(c, 'result.json', { quotes: false, minMsgs: '1' });
    const d = r.evidenceDoc!;
    expect(d.people.map((p) => [p.code, p.bot ?? false])).toEqual([['U1', true], ['U2', false], ['U3', false], ['U4', true]]);
    expect(r.warnings.find((w) => w.code === 'W_INTAKE_BOT')?.text).toMatch(/U1.*U4/);
    // counts stay
    expect(item(d, 'ch:U1:S_MONEY')).toMatchObject({ value: 2, share: 1, ranked: false, bot: true });
    expect(item(d, 'ch:U1:S_REPLIED_BY').value).toBe(2);
    // no ranking: two people answer the bot, yet it is no hub; the people are ranked among themselves
    expect(d.items.some((i) => i.signal === 'S_HUB' && i.person === 'U1')).toBe(false);
    expect(item(d, 'ch:U1:S_MONEY').rank).toBeUndefined();
    expect(item(d, 'ch:U2:S_MONEY')).toMatchObject({ value: 1, rank: 1, rankTotal: 2 });
    expect(item(d, 'ch:U1:S_ADDRESSED')).toMatchObject({ value: 2, ranked: false });
    expect(item(d, 'ch:U1:S_ADDRESSED').rank).toBeUndefined();
    expect(item(d, 'ch:U2:S_ADDRESSED')).toMatchObject({ value: 1, rank: 1 });
    expect(item(d, 'ch:U3:S_ADDRESSED')).toMatchObject({ value: 1, rank: 1 });
    // a bot that answers two people is not an expert
    nextId = 100;
    const c2 = chat([msg('1', 'q'), msg('2', 'q'), { ...msg('9', 'a', { reply_to_message_id: 100 }), from: 'helper_bot' }, { ...msg('9', 'a', { reply_to_message_id: 101 }), from: 'helper_bot' }]);
    const d2 = opsIntakeChat(c2, 'result.json', { quotes: false }).evidenceDoc!;
    expect(d2.items.some((i) => i.signal === 'S_EXPERT')).toBe(false);
    expect(item(d2, 'ch:U3:S_ANSWERS_OTHERS')).toMatchObject({ value: 2, ranked: false });
  });

  it('bot names: own word or CamelCase, not inside an ordinary name', () => {
    expect(['CRM Bot', 'helper_bot', 'FleetDeskBot', 'Бот CRM уведомления бот', 'BOT'].map(botName)).toEqual([true, true, true, true, true]);
    expect(['Talbot', 'Abbot', 'Robot Ivanov', 'Боталов'].map(botName)).toEqual([false, false, false, false]);
  });

  it('one sender with more than half of the messages → W_INTAKE_SHARED_ACCOUNT (people[].shared); a bot does not count', () => {
    const ms = [msg('1', 'a'), msg('1', 'b'), msg('1', 'c'), msg('2', 'd'), msg('1', 'e'), msg('3', 'f'), msg('1', 'g'), msg('1', 'h')];
    const r = opsIntakeChat(chat(ms), 'result.json', { quotes: false });
    expect(r.warnings.find((w) => w.code === 'W_INTAKE_SHARED_ACCOUNT')?.text).toMatch(/U1.*75/);
    expect(r.evidenceDoc!.people.find((p) => p.code === 'U1')!.shared).toBe(true);
    // exactly half is not more than half
    const half = opsIntakeChat(chat([msg('1', 'a'), msg('1', 'b'), msg('2', 'c'), msg('3', 'd')]), 'result.json', { quotes: false });
    expect(half.warnings.some((w) => w.code === 'W_INTAKE_SHARED_ACCOUNT')).toBe(false);
    const botChat = opsIntakeChat(chat(ms.map((m) => (m['from_id'] === 'user1' ? { ...m, from: 'Notify Bot' } : m))), 'result.json', { quotes: false });
    expect(botChat.warnings.some((w) => w.code === 'W_INTAKE_SHARED_ACCOUNT')).toBe(false);
    // one sender only (a chat of receipts) — 100 %
    const one = opsIntakeChat(chat([msg('1', 'чек 1'), msg('1', 'чек 2')]), 'result.json', { quotes: false });
    expect(one.warnings.find((w) => w.code === 'W_INTAKE_SHARED_ACCOUNT')?.text).toContain('100');
  });
});

describe('T2 item 7: working hours (--work-hours, --work-days) and the default-hours warning', () => {
  const week = (sat: number): string => chat([
    ...Array.from({ length: 10 - sat }, () => msg('1', 'будни')),
    ...Array.from({ length: sat }, () => msg('2', 'суббота', { date: '2026-11-07T12:00:00' })),
  ]);
  it('more than 30 % of messages on days off under the default days → W_INTAKE_HOURS_DEFAULT; set days → no warning', () => {
    const r = opsIntakeChat(week(4), 'result.json', { quotes: false });
    expect(r.warnings.find((w) => w.code === 'W_INTAKE_HOURS_DEFAULT')?.text).toContain('40');
    expect(opsIntakeChat(week(3), 'result.json', { quotes: false }).warnings.some((w) => w.code === 'W_INTAKE_HOURS_DEFAULT')).toBe(false);
    expect(opsIntakeChat(week(4), 'result.json', { quotes: false, days: '1-7' }).warnings.some((w) => w.code === 'W_INTAKE_HOURS_DEFAULT')).toBe(false);
  });

  it('CLI: --work-hours / --work-days are the same as --hours / --days; giving both spellings is an argument error', async () => {
    const f = join(dir, 'result.json'); writeFileSync(f, week(4));
    const r = await run(['intake', 'chat', f, '--work-hours', '8-22', '--work-days', '1-7']);
    expect(r.code).toBe(0);
    const env = JSON.parse(r.out) as { warnings: Array<{ code: string }>; result: { evidence: EvidenceDoc } };
    expect(env.result.evidence.params).toMatchObject({ hours: '8-22', days: [1, 2, 3, 4, 5, 6, 7] });
    expect(env.warnings.some((w) => w.code === 'W_INTAKE_HOURS_DEFAULT')).toBe(false);
    expect(item(env.result.evidence, 'ch:U2:S_OFF_HOURS').value).toBe(0);
    const both = await run(['intake', 'chat', f, '--hours', '9-18', '--work-hours', '8-22']);
    expect(both.code).toBe(2);
    expect(both.out).toContain('E_ARGS');
    const warned = await run(['intake', 'chat', f]);
    expect((JSON.parse(warned.out) as { warnings: Array<{ code: string }> }).warnings.map((w) => w.code)).toContain('W_INTAKE_HOURS_DEFAULT');
  });
});

describe('T2 item 8: both forum formats; replies outside the export', () => {
  it('our exporter: topic_id on a message, MessageActionTopicCreate for a new topic; a topic created before the window is still a topic', () => {
    const c = chat([
      { id: 1, type: 'service', date: '2026-11-02T08:00:00', action: 'MessageActionTopicCreate', title: 'Мойка' },
      msg('1', 'машина 12 на мойку', { topic_id: 1 }), // 100
      msg('2', 'принял', { topic_id: 1, reply_to_message_id: 100 }), // 101: a real reply in topic 1
      msg('3', 'бронь', { topic_id: 5 }), // 102: topic 5 was created before the export
      msg('1', 'подтверждаю', { topic_id: 5, reply_to_message_id: 5 }), // 103: "reply" to the topic itself
      msg('2', 'в общем чате'), // 104
    ]);
    const parsed = parseChatExport(c);
    if ('error' in parsed) throw new Error(parsed.detail);
    expect(parsed.service).toBe(1);
    expect(parsed.topics).toEqual([{ id: '1', title: 'Мойка' }, { id: '5', title: '' }]);
    expect(parsed.messages.map((m) => [m.id, m.topic?.id ?? null, m.replyTo])).toEqual([['100', '1', null], ['101', '1', '100'], ['102', '5', null], ['103', '5', null], ['104', null, null]]);
    const r = opsIntakeChat(c, 'result.json', { quotes: false });
    const d = r.evidenceDoc!;
    expect(d.topics).toEqual([{ id: '1', title: 'Мойка', messages: 2, people: 2 }, { id: '5', title: '', messages: 2, people: 2 }]);
    expect(d.items.filter((i) => i.signal === 'S_REPLIES_TO').map((i) => [i.person, i.value])).toEqual([['U2', 1]]);
    expect(item(d, 'ch:U1:S_TOPICS')).toMatchObject({ value: 2, topics: [{ id: '1', n: 1 }, { id: '5', n: 1 }] });
    expect(r.warnings.map((w) => w.code)).not.toContain('E_INTAKE_REPLY_OUTSIDE');
    expect(r.warnings.map((w) => w.code)).not.toContain('W_INTAKE_FORUM_NO_SERVICE');
  });

  it('more than half of the replies point outside the export → W_INTAKE_FORUM_NO_SERVICE (a forum without its topic-creation messages)', () => {
    const c = chat([msg('1', 'a', { reply_to_message_id: 3 }), msg('2', 'b', { reply_to_message_id: 3 }), msg('1', 'c', { reply_to_message_id: 4 }), msg('2', 'd', { reply_to_message_id: 100 })]);
    const r = opsIntakeChat(c, 'result.json', { quotes: false });
    expect(r.warnings.find((w) => w.code === 'W_INTAKE_FORUM_NO_SERVICE')?.text).toContain('75');
    expect(r.warnings.map((w) => w.code)).toContain('E_INTAKE_REPLY_OUTSIDE');
    nextId = 100;
    const half = chat([msg('1', 'a', { reply_to_message_id: 3 }), msg('2', 'b', { reply_to_message_id: 100 })]);
    expect(opsIntakeChat(half, 'result.json', { quotes: false }).warnings.map((w) => w.code)).not.toContain('W_INTAKE_FORUM_NO_SERVICE');
  });
});

describe('T2 bug 2: --tags does not change other signals', () => {
  it('a hashtag post is never a commitment or an assignment, with or without --tags; --tags filters S_TAGGED_POSTS only', () => {
    const c = chat([msg('1', '#мойка нужно помыть машину 12, сделаю'), msg('2', '#выдача машина 14'), msg('1', 'нужно проверить машину 3')]);
    const plain = opsIntakeChat(c, 'result.json', { quotes: false }).evidenceDoc!;
    const tagged = opsIntakeChat(c, 'result.json', { quotes: false, tags: 'выдача' }).evidenceDoc!;
    for (const d of [plain, tagged]) {
      expect(item(d, 'ch:U1:S_ASSIGNMENT')).toMatchObject({ value: 1, evidenceRef: ['msg:102'] });
      expect(has(d, 'ch:U1:S_COMMITMENT')).toBe(false);
    }
    expect(has(plain, 'ch:U1:S_TAGGED_POSTS')).toBe(true);
    expect(has(tagged, 'ch:U1:S_TAGGED_POSTS')).toBe(false);
    expect(item(tagged, 'ch:U2:S_TAGGED_POSTS').value).toBe(1);
    // every other signal is the same item for item
    const strip = (d: EvidenceDoc): unknown => d.items.filter((i) => i.signal !== 'S_TAGGED_POSTS');
    expect(strip(tagged)).toEqual(strip(plain));
  });
});
