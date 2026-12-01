/**
 * Signal detectors (v5): pure functions over the shared schema. P1, P7 (automations) and P2 (signals in events) are
 * rules; the rest answer "no data" (E_SIGNAL_NO_DATA) or "skeleton". Severity is derived (severity.ts), not assigned.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { setLang } from '@ops/core';
import { detectP1, detectP2, detectP7, DETECTORS } from './detect.js';
import { DEFAULT_PARAMS, mergeParams } from './params.js';
import type { Automation, AutomationMap, CardDraft, Flow, Performer, SchemaEvent, SignalInput } from './types.js';
import { intakeOf, rolesOf } from './__fixtures__/chat.js';

afterEach(() => setLang('ru'));

const per = { from: '2026-11-01', to: '2026-11-30' };
const auto = (id: string, o: Partial<Automation> = {}): Automation => ({
  id, trigger: 'deal moved', action: 'sends a reminder', writes: [], notifies: [], account: 'service',
  evidence: [{ source: 'crm', ref: `robot:${id}`, fact: 'robot settings' }], ...o,
});
const vol = (value: number) => ({ unit: 'deals' as const, value, period: per, source: { system: 'crm', ref: 'leads' } });
const map = (...a: Automation[]): AutomationMap => ({ kind: 'automation_map', version: 1, automations: a });
const FLOW: Flow[] = [{ source: 'crm', unit: 'deals', value: 100 }];
const P = DEFAULT_PARAMS;
const ran = (r: ReturnType<typeof detectP1>): CardDraft[] => { if (r.status !== 'ran') throw new Error(`not ran: ${r.status}`); return r.cards; };

describe('P1 — a single recipient of alarms', () => {
  it('one person, no chat → card; the question names the person and the automation; unknown volume → unknown + a volume question', () => {
    const cards = ran(detectP1({ scan: map(auto('w1', { title: 'invoice watch', kind: 'watch', notifies: [{ kind: 'person', id: 'P3' }] })) }, P.P1));
    expect(cards).toHaveLength(1);
    const c = cards[0]!;
    expect([c.signal, c.subject, c.severity, c.level, c.status, c.volume, c.precedent, c.placement]).toEqual(['P1', 'w1', 'unknown', 'trace', 'open', null, null, null]);
    expect(c.ask.question).toContain('P3');
    expect(c.ask.question).toContain('invoice watch');
    expect(c.ask_volume?.question).toContain('invoice watch');
    expect(c.evidence.some((e) => e.ref === 'robot:w1')).toBe(true);
    expect(c.metrics).toMatchObject({ persons: 1, chats: 0, maxPersons: 1 });
    expect(c.qs.map((q) => q.key)).toEqual(['backup:P3', 'volume:w1']);
  });
  it('severity from the share of flow: 25 of 100 high, 6 medium, 1 low; no flow → unknown', () => {
    const one = (v: number, flows: Flow[] = FLOW) => ran(detectP1({ scan: map(auto('a', { notifies: [{ kind: 'person', id: 'P1' }], volume: vol(v) })), flows }, P.P1))[0]!;
    expect([one(25).severity, one(6).severity, one(1).severity, one(25, []).severity]).toEqual(['high', 'medium', 'low', 'unknown']);
    expect(one(25).volume).toMatchObject({ value: 25, share_of_flow: 0.25 });
    expect(one(1).ask_volume).toBeUndefined();
  });
  it('a precedent detected after ≥ 3 days → high without a volume; money without a rule → high', () => {
    const pr = ran(detectP1({ scan: map(auto('a', { precedent: { date: '2026-10-12', detected_after_days: 5, ref: 'incident' } })) }, P.P1))[0]!;
    expect([pr.severity, pr.precedent?.detected_after_days]).toEqual(['high', 5]);
    expect(ran(detectP1({ scan: map(auto('a', { money_rule: false })) }, P.P1))[0]!.severity).toBe('high');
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
  it('nobody notified, or only unknown recipients → a card with its own question key', () => {
    const c = ran(detectP1({ scan: map(auto('cron1', { kind: 'cron' }), auto('x', { notifies: [{ kind: 'unknown', id: 'q' }] })) }, P.P1));
    expect(c.map((x) => [x.subject, x.qs[0]!.key])).toEqual([['cron1', 'notify:cron1'], ['x', 'notify:x']]);
    expect(c[0]!.metrics).toMatchObject({ persons: 0, chats: 0 });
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
  it('one card per person account, listing every automation on it; the volume is summed', () => {
    const cards = ran(detectP7({ scan: map(auto('a', { account: 'P3', title: 'sync', volume: vol(15) }), auto('b', { account: 'P3', volume: vol(10) }), auto('c', { account: 'service' }), auto('d', { account: 'P4', volume: vol(2) })), flows: FLOW }, P.P7));
    expect(cards.map((c) => [c.subject, c.severity, c.where, c.volume?.value])).toEqual([['P3', 'high', ['sync', 'b'], 25], ['P4', 'low', ['d'], 2]]);
    expect(cards[0]!.ask.question).toContain('P3');
    expect(cards[0]!.qs[0]!.key).toBe('account:P3');
  });
  it('a part of the volume unknown → a lower bound; it proves high, never low', () => {
    const hi = ran(detectP7({ scan: map(auto('a', { account: 'P3', volume: vol(30) }), auto('b', { account: 'P3' })), flows: FLOW }, P.P7))[0]!;
    expect([hi.severity, hi.volume?.partial]).toEqual(['high', true]);
    const lo = ran(detectP7({ scan: map(auto('a', { account: 'P3', volume: vol(1) }), auto('b', { account: 'P3' })), flows: FLOW }, P.P7))[0]!;
    expect(lo.severity).toBe('unknown');
    expect(lo.qs.map((q) => q.key)).toEqual(['account:P3', 'volume:b']);
  });
  it('unknown accounts → one card; off by includeUnknown', () => {
    const m = map(auto('a', { account: 'unknown' }), auto('b', { account: 'unknown' }));
    const c = ran(detectP7({ scan: m }, P.P7));
    expect(c.map((x) => [x.subject, x.severity, x.where.length])).toEqual([['unknown', 'unknown', 2]]);
    expect(ran(detectP7({ scan: m }, { ...P.P7, includeUnknown: false }))).toEqual([]);
  });
  it('service accounts and disabled automations → nothing', () => {
    expect(ran(detectP7({ scan: map(auto('a'), auto('b', { account: 'P1', status: 'disabled' })) }, P.P7))).toEqual([]);
  });
});

/* ── P2 ─────────────────────────────────────────────────────────────── */

const PERF: Performer[] = [
  { code: 'B1', kind: 'automation', evidence: [{ source: 'tg', ref: 'u:b', fact: 'bot' }] },
  { code: 'U1', kind: 'person', evidence: [{ source: 'tg', ref: 'u:1', fact: 'person' }] },
];
const ev = (id: string, performer: string, kind: SchemaEvent['kind'], at: string, o: Partial<SchemaEvent> = {}): SchemaEvent =>
  ({ id, performer, action: kind, kind, at, after_automation: null, channel: 'CH1', evidence: { source: 'tg', ref: `msg:${id}`, fact: kind }, ...o });
/** n bot signals one hour apart from 2026-11-01 08:00; `replied` of them get an explicit reply from U1 */
function chat(n: number, replied: number, o: { performer?: string; source?: string } = {}): SchemaEvent[] {
  const out: SchemaEvent[] = [];
  for (let i = 0; i < n; i++) {
    const at = new Date(Date.UTC(2026, 10, 1, 8 + i)).toISOString().slice(0, 19);
    out.push(ev(`s${i}`, o.performer ?? 'B1', 'signal', at, o.source !== undefined ? { evidence: { source: o.source, ref: `m${i}`, fact: 's' } } : {}));
    if (i < replied) out.push(ev(`r${i}`, 'U1', 'message', at.replace(/:00:00$/, ':05:00'), { reply_to: `s${i}` }));
  }
  return out;
}
const evIn = (list: SchemaEvent[], noReply: string[] = []): SignalInput => ({ events: { list, performers: PERF, noReplySources: noReply } });

describe('P2 — a signal without an answer', () => {
  it('a bot with ≥ 10 signals and < 20 % answered → card with frequency, unanswered examples and no placement option', () => {
    const c = ran(detectP2(evIn(chat(12, 1)), P.P2));
    expect(c).toHaveLength(1);
    const x = c[0]!;
    expect([x.signal, x.subject, x.severity, x.where]).toEqual(['P2', 'B1', 'unknown', ['CH1']]);
    expect(x.metrics).toMatchObject({ signals: 12, replied: 1, replyShare: 0.083 });
    expect(x.evidence.slice(1).map((e) => e.ref)).toEqual(['m1', 'm2', 'm3'].map((_, i) => `msg:s${i + 1}`));
    expect(x.placement).toMatchObject({ option: null, needs: ['exceptions_share', 'manual_edits_share', 'input_type'] });
    expect(x.qs[0]!.key).toBe('responder:B1');
  });
  it('thresholds: 9 signals → none; 2 of 10 answered (= 0.2) → none; 1 of 10 → card', () => {
    expect(ran(detectP2(evIn(chat(9, 0)), P.P2))).toEqual([]);
    expect(ran(detectP2(evIn(chat(10, 2)), P.P2))).toEqual([]);
    expect(ran(detectP2(evIn(chat(10, 1)), P.P2))).toHaveLength(1);
    expect(ran(detectP2(evIn(chat(9, 0)), { ...P.P2, minSignals: 5 }))).toHaveLength(1);
    expect(ran(detectP2(evIn(chat(10, 2)), { ...P.P2, maxReplyShare: 0.3 }))).toHaveLength(1);
  });
  it('a reply by a bot is not an answer; a person\'s message without reply_to counts only inside replyWindowMinutes', () => {
    const botReply = [...chat(10, 0), ...Array.from({ length: 10 }, (_, i) => ev(`b${i}`, 'B1', 'message', `2026-11-01T${String(8 + i).padStart(2, '0')}:01:00`, { reply_to: `s${i}` }))];
    expect(ran(detectP2(evIn(botReply), P.P2))).toHaveLength(1);
    const near = [...chat(10, 0), ...Array.from({ length: 10 }, (_, i) => ev(`p${i}`, 'U1', 'message', `2026-11-01T${String(8 + i).padStart(2, '0')}:10:00`))];
    expect(ran(detectP2(evIn(near), P.P2))).toHaveLength(1);
    expect(ran(detectP2(evIn(near), { ...P.P2, replyWindowMinutes: 15 }))).toEqual([]);
    expect(ran(detectP2(evIn(near), { ...P.P2, replyWindowMinutes: 5 }))).toHaveLength(1);
    // the window is inclusive at its end: 10 minutes later counts in a 10-minute window, not in a 9-minute one
    expect(ran(detectP2(evIn(near), { ...P.P2, replyWindowMinutes: 10 }))).toEqual([]);
    expect(ran(detectP2(evIn(near), { ...P.P2, replyWindowMinutes: 9 }))).toHaveLength(1);
  });
  it('inside the window only a person, in the same channel, strictly after the signal is an answer', () => {
    const W = { ...P.P2, replyWindowMinutes: 15 };
    const at = (i: number, m: string): string => `2026-11-01T${String(8 + i).padStart(2, '0')}:${m}:00`;
    const other = [...chat(10, 0), ...Array.from({ length: 10 }, (_, i) => ev(`o${i}`, 'U1', 'message', at(i, '05'), { channel: 'CH2' }))];
    expect(ran(detectP2(evIn(other), W))).toHaveLength(1);
    const bot = [...chat(10, 0), ...Array.from({ length: 10 }, (_, i) => ev(`k${i}`, 'B1', 'message', at(i, '05')))];
    expect(ran(detectP2(evIn(bot), W))).toHaveLength(1);
    const same = [...chat(10, 0), ...Array.from({ length: 10 }, (_, i) => ev(`q${i}`, 'U1', 'message', at(i, '00')))];
    expect(ran(detectP2(evIn(same), W))).toHaveLength(1);
    const after = [...chat(10, 0), ...Array.from({ length: 10 }, (_, i) => ev(`a${i}`, 'U1', 'action', at(i, '05')))];
    expect(ran(detectP2(evIn(after), W))).toEqual([]);
  });
  it('sources: only the listed performers; a source without reply links is not counted and noted', () => {
    expect(ran(detectP2(evIn(chat(12, 0)), { ...P.P2, sources: ['B9'] }))).toEqual([]);
    const r = detectP2(evIn(chat(12, 0, { source: 'wa' }), ['wa']), P.P2);
    expect(r.status === 'ran' && [r.cards.length, r.note]).toEqual([0, expect.stringContaining('wa')]);
  });
  it('volume from the automation with the bot\'s code', () => {
    const x = ran(detectP2({ ...evIn(chat(12, 0)), scan: map(auto('B1', { volume: vol(40) })), flows: FLOW }, P.P2))[0]!;
    expect([x.severity, x.volume?.share_of_flow]).toEqual(['high', 0.4]);
  });
  it('no chat events → no data (an intake evidence.json is not enough for P2)', () => {
    expect(detectP2({}, P.P2)).toEqual({ status: 'no_data', missing: ['chat'] });
    const doc = intakeOf([{ id: 1, from: 'Olga Owner', text: 'hi' }], rolesOf({ OWN: { role: 'owner', chat: ['Olga Owner'] } }));
    expect(detectP2({ intake: [{ file: 'c', doc }] }, P.P2)).toEqual({ status: 'no_data', missing: ['chat'] });
  });
});

describe('skeleton signals', () => {
  it('needs: P2, P5, P6 chat; P3, P4, P9, P11, P12 trace; P8 chat and cash; P10 exports; rules: P1, P2, P7', () => {
    const needs = Object.fromEntries(DETECTORS.map((d) => [d.code, d.needs]));
    expect(needs).toMatchObject({ P2: ['chat'], P3: ['trace'], P4: ['trace'], P5: ['chat'], P6: ['chat'], P8: ['chat', 'cash'], P9: ['trace'], P10: ['exports'], P11: ['trace'], P12: ['trace'] });
    expect(DETECTORS.filter((d) => d.implemented).map((d) => d.code)).toEqual(['P1', 'P2', 'P7']);
  });
  it('without the input: no data; with it: skeleton, never cards', () => {
    const doc = intakeOf([{ id: 1, from: 'Olga Owner', text: 'hi' }], rolesOf({ OWN: { role: 'owner', chat: ['Olga Owner'] } }));
    for (const code of ['P5', 'P6'] as const) {
      const d = DETECTORS.find((x) => x.code === code)!;
      expect(d.detect({}, P[code], P)).toEqual({ status: 'no_data', missing: ['chat'] });
      expect(d.detect({ intake: [{ file: 'c', doc }] }, P[code], P)).toEqual({ status: 'skeleton' });
    }
    for (const code of ['P3', 'P4', 'P9', 'P11', 'P12'] as const) {
      const d = DETECTORS.find((x) => x.code === code)!;
      expect(d.detect({}, P[code], P)).toEqual({ status: 'no_data', missing: ['trace'] });
      expect(d.detect({ trace: { kind: 'manual_map', version: 1, entries: [] } }, P[code], P)).toEqual({ status: 'skeleton' });
      expect(d.detect(evIn([ev('e1', 'U1', 'edit', '2026-11-01')]), P[code], P)).toEqual({ status: 'skeleton' });
    }
    const p8 = DETECTORS.find((x) => x.code === 'P8')!;
    expect(p8.detect({ intake: [{ file: 'c', doc }] }, P.P8, P)).toEqual({ status: 'no_data', missing: ['cash'] });
  });
});

describe('params', () => {
  it('overrides merge per signal and for severity; an unknown signal, key or a wrong type is an error', () => {
    const m = mergeParams({ P1: { maxPersons: 2 }, severity: { S_high: 0.3 } });
    expect('params' in m && [m.params.P1.maxPersons, m.params.severity.S_high, m.params.severity.S_med]).toEqual([2, 0.3, 0.05]);
    expect(mergeParams({ P13: {} })).toHaveProperty('error');
    expect(mergeParams({ P1: { nope: 1 } })).toHaveProperty('error');
    expect(mergeParams({ P1: { maxPersons: 'two' } })).toHaveProperty('error');
    expect(mergeParams({ P7: { highAt: 2 } })).toHaveProperty('error');
  });
});

describe('--lang en', () => {
  it('card texts are English', () => {
    setLang('en');
    const c = ran(detectP1({ scan: map(auto('w1', { title: 'invoice watch', notifies: [{ kind: 'person', id: 'P3' }] })) }, P.P1))[0]!;
    const p2 = ran(detectP2(evIn(chat(12, 0)), P.P2))[0]!;
    for (const x of [c, p2]) expect(`${x.title} ${x.breaks} ${x.ask.question} ${x.ask.who} ${x.verify_fix} ${x.severity_basis} ${x.ask_volume?.question ?? ''} ${x.placement?.basis ?? ''} ${x.evidence.map((e) => e.fact).join(' ')}`).not.toMatch(/[Ѐ-ӿ]/);
  });
});
