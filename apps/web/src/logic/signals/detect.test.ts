/**
 * Signal detectors P1–P12 (v5 Э1): pure functions over automation_map / manual_map / intake evidence.
 * P1 and P7 are implemented (Э1, "depth first"); the rest answer "no data" (E_SIGNAL_NO_DATA) or "skeleton".
 */
import { afterEach, describe, expect, it } from 'vitest';
import { setLang } from '@ops/core';
import { detectP1, detectP7, DETECTORS } from './detect.js';
import { DEFAULT_PARAMS, mergeParams } from './params.js';
import type { Automation, AutomationMap, CardDraft } from './types.js';
import { intakeOf, rolesOf } from './__fixtures__/chat.js';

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

const ROLES = rolesOf({ OWN: { role: 'owner', chat: ['Olga Owner'] } });

describe('skeleton signals (P1 and P7 only in Э1, "depth first")', () => {
  it('P2, P5, P6 need intake; P3, P4, P9, P11, P12 need trace; P8 needs intake and cash; P10 needs exports', () => {
    const needs = Object.fromEntries(DETECTORS.map((d) => [d.code, d.needs]));
    expect(needs).toMatchObject({ P2: ['intake'], P3: ['trace'], P4: ['trace'], P5: ['intake'], P6: ['intake'], P8: ['intake', 'cash'], P9: ['trace'], P10: ['exports'], P11: ['trace'], P12: ['trace'] });
    expect(DETECTORS.filter((d) => d.implemented).map((d) => d.code)).toEqual(['P1', 'P7']);
  });
  it('without the input: no data; with it: skeleton, never cards', () => {
    const doc = intakeOf([{ id: 1, from: 'Olga Owner', text: 'hi' }], ROLES);
    for (const code of ['P2', 'P5', 'P6'] as const) {
      const d = DETECTORS.find((x) => x.code === code)!;
      expect(d.detect({}, P[code])).toEqual({ status: 'no_data', missing: ['intake'] });
      expect(d.detect({ intake: [{ file: 'c', doc }] }, P[code])).toEqual({ status: 'skeleton' });
    }
    for (const code of ['P3', 'P4', 'P9', 'P11', 'P12'] as const) {
      const d = DETECTORS.find((x) => x.code === code)!;
      expect(d.detect({}, P[code])).toEqual({ status: 'no_data', missing: ['trace'] });
      expect(d.detect({ trace: { kind: 'manual_map', version: 1, entries: [] } }, P[code])).toEqual({ status: 'skeleton' });
    }
    const p8 = DETECTORS.find((x) => x.code === 'P8')!;
    expect(p8.detect({ intake: [{ file: 'c', doc }] }, P.P8)).toEqual({ status: 'no_data', missing: ['cash'] });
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
