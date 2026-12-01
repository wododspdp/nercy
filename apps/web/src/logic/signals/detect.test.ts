/**
 * Signal detectors P1–P12 (v5 Э1): pure functions over automation_map / manual_map / intake evidence.
 * P1, P2, P5, P6, P7, P11 are implemented; the rest answer "no data" (E_SIGNAL_NO_DATA) or "skeleton".
 */
import { afterEach, describe, expect, it } from 'vitest';
import { setLang } from '@ops/core';
import { detectP1, detectP2, detectP5, detectP6, detectP7, detectP11, DETECTORS } from './detect.js';
import { DEFAULT_PARAMS, mergeParams } from './params.js';
import type { Automation, AutomationMap, ManualEntry, ManualMap, CardDraft } from './types.js';
import { intakeOf, rolesOf, type Msg } from './__fixtures__/chat.js';

afterEach(() => setLang('ru'));

const auto = (id: string, o: Partial<Automation> = {}): Automation => ({
  id, trigger: 'deal moved', action: 'sends a reminder', writes: [], notifies: [], account: 'service',
  evidence: [{ source: 'crm', ref: `robot:${id}`, fact: 'robot settings' }], ...o,
});
const map = (...a: Automation[]): AutomationMap => ({ kind: 'automation_map', version: 1, automations: a });
const P = DEFAULT_PARAMS;
const ran = (r: ReturnType<typeof detectP1>): CardDraft[] => { if (r.status !== 'ran') throw new Error(`not ran: ${r.status}`); return r.cards; };

describe('P1 — a single recipient of alarms', () => {
  it('one person, no chat → card; the question names the person and the automation', () => {
    const cards = ran(detectP1({ scan: map(auto('w1', { title: 'invoice watch', kind: 'watch', notifies: [{ kind: 'person', id: 'P3' }] })) }, P.P1));
    expect(cards).toHaveLength(1);
    const c = cards[0]!;
    expect([c.signal, c.subject, c.severity, c.level, c.status]).toEqual(['P1', 'w1', 'high', 'trace', 'open']);
    expect(c.ask.question).toContain('P3');
    expect(c.ask.question).toContain('invoice watch');
    expect(c.evidence.some((e) => e.ref === 'robot:w1')).toBe(true);
    expect(c.metrics).toMatchObject({ persons: 1, chats: 0, maxPersons: 1 });
  });
  it('two people → no card; one person plus a work chat → no card', () => {
    const two = auto('a', { notifies: [{ kind: 'person', id: 'P1' }, { kind: 'person', id: 'P2' }] });
    const chat = auto('b', { notifies: [{ kind: 'person', id: 'P1' }, { kind: 'chat', id: 'CH1' }] });
    expect(ran(detectP1({ scan: map(two, chat) }, P.P1))).toEqual([]);
  });
  it('the same person twice counts once', () => {
    const dup = auto('a', { notifies: [{ kind: 'person', id: 'P1' }, { kind: 'person', id: 'P1', via: 'email' }] });
    expect(ran(detectP1({ scan: map(dup) }, P.P1))).toHaveLength(1);
  });
  it('nobody notified → card (medium), the question asks who would learn of the stop', () => {
    const c = ran(detectP1({ scan: map(auto('cron1', { kind: 'cron' })) }, P.P1))[0]!;
    expect(c.severity).toBe('medium');
    expect(c.metrics).toMatchObject({ persons: 0, chats: 0 });
  });
  it('only unknown recipients → low card', () => {
    const c = ran(detectP1({ scan: map(auto('x', { notifies: [{ kind: 'unknown', id: 'q' }] })) }, P.P1))[0]!;
    expect(c.severity).toBe('low');
  });
  it('a disabled automation is skipped; maxPersons is a parameter', () => {
    expect(ran(detectP1({ scan: map(auto('off', { status: 'disabled' })) }, P.P1))).toEqual([]);
    const two = auto('a', { notifies: [{ kind: 'person', id: 'P1' }, { kind: 'person', id: 'P2' }] });
    expect(ran(detectP1({ scan: map(two) }, { ...P.P1, maxPersons: 2 }))).toHaveLength(1);
  });
  it('no scan → no data', () => {
    expect(detectP1({}, P.P1)).toEqual({ status: 'no_data', missing: ['scan'] });
  });
});

describe('P7 — an account on a person', () => {
  it('one card per person account, listing every automation on it', () => {
    const cards = ran(detectP7({ scan: map(auto('a', { account: 'P3', title: 'sync' }), auto('b', { account: 'P3' }), auto('c', { account: 'service' }), auto('d', { account: 'P4' })) }, P.P7));
    expect(cards.map((c) => [c.subject, c.severity, c.where])).toEqual([['P3', 'high', ['sync', 'b']], ['P4', 'medium', ['d']]]);
    expect(cards[0]!.ask.question).toContain('P3');
    expect(cards[0]!.metrics).toMatchObject({ automations: 2, highAt: 2 });
  });
  it('a watcher on a personal account is high even alone', () => {
    expect(ran(detectP7({ scan: map(auto('w', { account: 'P5', kind: 'watch' })) }, P.P7))[0]!.severity).toBe('high');
  });
  it('unknown accounts → one low card; off by includeUnknown', () => {
    const m = map(auto('a', { account: 'unknown' }), auto('b', { account: 'unknown' }));
    const c = ran(detectP7({ scan: m }, P.P7));
    expect(c.map((x) => [x.subject, x.severity, x.where.length])).toEqual([['unknown', 'low', 2]]);
    expect(ran(detectP7({ scan: m }, { ...P.P7, includeUnknown: false }))).toEqual([]);
  });
  it('service accounts and disabled automations → nothing', () => {
    expect(ran(detectP7({ scan: map(auto('a'), auto('b', { account: 'P1', status: 'disabled' })) }, P.P7))).toEqual([]);
  });
});

const ROLES = rolesOf({
  OWN: { role: 'owner', chat: ['Olga Owner'] },
  M1: { role: 'master', chat: ['Mark One'] },
  M2: { role: 'master', chat: ['Mila Two'] },
  ACC: { role: 'accounting', chat: ['@acc_synth'] },
});

describe('P2 — a signal without an answer (bot messages, replies received)', () => {
  const botMsgs = (n: number, replies: number): Msg[] => {
    const out: Msg[] = [];
    for (let i = 1; i <= n; i++) out.push({ id: i, from: 'OrderBot', text: `order ${i} overdue` });
    for (let i = 1; i <= replies; i++) out.push({ id: 100 + i, from: 'Mark One', text: 'done', reply: i });
    return out;
  };
  it('12 bot signals, 1 reply → card with the share', () => {
    const doc = intakeOf(botMsgs(12, 1), ROLES);
    const bot = doc.people.find((p) => p.bot === true)!;
    const cards = ran(detectP2({ intake: [{ file: 'chat.json', doc }] }, P.P2));
    expect(cards).toHaveLength(1);
    expect(cards[0]!.subject).toBe(`chat.json#${bot.code}`); // U-codes are per export
    expect(cards[0]!.metrics).toMatchObject({ signals: 12, replies: 1 });
    expect(cards[0]!.evidence[0]!.ref).toMatch(/^chat\.json#msg:/);
  });
  it('replies above the share → no card; too few signals → no card', () => {
    expect(ran(detectP2({ intake: [{ file: 'c', doc: intakeOf(botMsgs(12, 4), ROLES) }] }, P.P2))).toEqual([]);
    expect(ran(detectP2({ intake: [{ file: 'c', doc: intakeOf(botMsgs(5, 0), ROLES) }] }, P.P2))).toEqual([]);
  });
  it('a person (not a bot) is not a signal source unless listed in sources', () => {
    const msgs: Msg[] = Array.from({ length: 12 }, (_, i) => ({ id: i + 1, from: 'Mila Two', text: 'status' }));
    const doc = intakeOf(msgs, ROLES);
    expect(ran(detectP2({ intake: [{ file: 'c', doc }] }, P.P2))).toEqual([]);
    expect(ran(detectP2({ intake: [{ file: 'c', doc }] }, { ...P.P2, sources: ['M2'] }))).toHaveLength(1);
  });
  it('no intake → no data', () => { expect(detectP2({}, P.P2)).toEqual({ status: 'no_data', missing: ['intake'] }); });
});

describe('P5 — a parallel journal (hashtag posts)', () => {
  const posts = (n: number, weeks: number, tag = '#accept'): Msg[] => Array.from({ length: n }, (_, i) => ({
    id: i + 1, from: i % 2 === 0 ? 'Mark One' : 'Mila Two', text: `${tag} chair ${i} received`,
    date: `2026-11-${String(2 + (i % weeks) * 7).padStart(2, '0')}T11:00:00`,
  }));
  it('12 posts over 2 weeks by 2 authors → card per tag', () => {
    const cards = ran(detectP5({ intake: [{ file: 'c', doc: intakeOf(posts(12, 2), ROLES) }] }, P.P5));
    expect(cards.map((c) => c.subject)).toEqual(['#accept']);
    expect(cards[0]!.metrics).toMatchObject({ posts: 12, authors: 2, weeks: 2 });
    expect(cards[0]!.ask.question).toContain('#accept');
  });
  it('one week only, or too few posts → no card', () => {
    expect(ran(detectP5({ intake: [{ file: 'c', doc: intakeOf(posts(12, 1), ROLES) }] }, P.P5))).toEqual([]);
    expect(ran(detectP5({ intake: [{ file: 'c', doc: intakeOf(posts(6, 2), ROLES) }] }, P.P5))).toEqual([]);
  });
});

describe('P6 — mentioned but silent', () => {
  const mentions = (n: number, authors: string[]): Msg[] => Array.from({ length: n }, (_, i) => ({ id: i + 1, from: authors[i % authors.length]!, text: 'ask', mention: '@acc_synth' }));
  it('6 mentions by 3 people, 0 own messages → high card', () => {
    const cards = ran(detectP6({ intake: [{ file: 'c', doc: intakeOf(mentions(6, ['Olga Owner', 'Mark One', 'Mila Two']), ROLES) }] }, P.P6));
    expect(cards.map((c) => [c.subject, c.severity])).toEqual([['ACC', 'high']]);
    expect(cards[0]!.metrics).toMatchObject({ mentions: 6, own: 0, mentionedBy: 3 });
    expect(cards[0]!.ask.question).toContain('ACC');
  });
  it('the person writes → no card; too few mentions → no card', () => {
    const talk: Msg[] = [...mentions(6, ['Olga Owner']), { id: 50, from: '@acc_synth', text: 'here' }];
    const roles2 = rolesOf({ OWN: { role: 'owner', chat: ['Olga Owner'] }, ACC: { role: 'accounting', chat: ['@acc_synth'] } });
    expect(ran(detectP6({ intake: [{ file: 'c', doc: intakeOf(talk, roles2) }] }, P.P6))).toEqual([]);
    expect(ran(detectP6({ intake: [{ file: 'c', doc: intakeOf(mentions(3, ['Olga Owner']), ROLES) }] }, P.P6))).toEqual([]);
  });
});

describe('P11 — a flow cut off after someone left', () => {
  const day = (d: number): string => new Date(Date.UTC(2026, 9, 1 + d)).toISOString().slice(0, 10);
  const entries = (): ManualEntry[] => {
    const e: ManualEntry[] = [];
    for (let d = 0; d < 20; d++) e.push({ person: 'A2', action: 'edit', field: d % 2 === 0 ? 'client_callback' : 'deposit_check', at: day(d) });
    for (let d = 0; d < 60; d += 2) e.push({ person: 'A1', action: 'edit', field: 'order_status', at: day(d) });
    return e;
  };
  const trace = (e: ManualEntry[]): ManualMap => ({ kind: 'manual_map', version: 1, entries: e });
  it('A2 active 20 days, silent for 40 while A1 goes on; their fields have no holder → card', () => {
    const cards = ran(detectP11({ trace: trace(entries()) }, P.P11));
    expect(cards.map((c) => c.subject)).toEqual(['A2']);
    expect(cards[0]!.where).toEqual(['client_callback', 'deposit_check']);
    expect(cards[0]!.metrics).toMatchObject({ actions: 20, orphans: 2 });
    expect(cards[0]!.ask.question).toContain('A2');
  });
  it('someone else took over the fields → no card', () => {
    const e = [...entries(), { person: 'A1', action: 'edit', field: 'client_callback', at: day(40) }, { person: 'A1', action: 'edit', field: 'deposit_check', at: day(41) }];
    expect(ran(detectP11({ trace: trace(e) }, P.P11))).toEqual([]);
  });
  it('the whole flow stopped (nobody after) → no card: that is silence, not a departure', () => {
    const e = entries().filter((x) => x.person === 'A2');
    expect(ran(detectP11({ trace: trace(e) }, P.P11))).toEqual([]);
  });
  it('intake mentions after the departure are added as evidence', () => {
    const doc = intakeOf([{ id: 1, from: 'Olga Owner', text: 'where is', mention: '@a2_synth' }], rolesOf({ OWN: { role: 'owner', chat: ['Olga Owner'] }, A2: { role: 'admin', chat: ['@a2_synth'] } }));
    const c = ran(detectP11({ trace: trace(entries()), intake: [{ file: 'chat.json', doc }] }, P.P11))[0]!;
    expect(c.evidence.some((e) => e.source === 'chat')).toBe(true);
  });
  it('no trace → no data', () => { expect(detectP11({}, P.P11)).toEqual({ status: 'no_data', missing: ['trace'] }); });
});

describe('skeleton signals', () => {
  it('P3, P4, P9, P12 need trace; P8 needs intake and cash; P10 needs exports', () => {
    const needs = Object.fromEntries(DETECTORS.map((d) => [d.code, d.needs]));
    expect(needs).toMatchObject({ P3: ['trace'], P4: ['trace'], P8: ['intake', 'cash'], P9: ['trace'], P10: ['exports'], P12: ['trace'] });
    const p4 = DETECTORS.find((d) => d.code === 'P4')!;
    expect(p4.detect({}, P.P4)).toEqual({ status: 'no_data', missing: ['trace'] });
    expect(p4.detect({ trace: { kind: 'manual_map', version: 1, entries: [] } }, P.P4)).toEqual({ status: 'skeleton' });
  });
});

describe('params', () => {
  it('overrides merge per signal; an unknown signal, key or a wrong type is an error', () => {
    const m = mergeParams({ P1: { maxPersons: 2 } });
    expect('params' in m && m.params.P1.maxPersons).toBe(2);
    expect('params' in m && m.params.P7.highAt).toBe(DEFAULT_PARAMS.P7.highAt);
    expect(mergeParams({ P13: {} })).toHaveProperty('error');
    expect(mergeParams({ P1: { nope: 1 } })).toHaveProperty('error');
    expect(mergeParams({ P1: { maxPersons: 'two' } })).toHaveProperty('error');
  });
});

describe('--lang en', () => {
  it('card texts are English', () => {
    setLang('en');
    const c = ran(detectP1({ scan: map(auto('w1', { title: 'invoice watch', notifies: [{ kind: 'person', id: 'P3' }] })) }, P.P1))[0]!;
    expect(`${c.title} ${c.breaks} ${c.ask.question} ${c.ask.who} ${c.verify_fix} ${c.evidence.map((e) => e.fact).join(' ')}`).not.toMatch(/[Ѐ-ӿ]/);
  });
});
