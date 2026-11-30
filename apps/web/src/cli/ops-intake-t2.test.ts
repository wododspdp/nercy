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
import { type EvidenceDoc, type EvidenceItem } from '../logic/intake.js';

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
