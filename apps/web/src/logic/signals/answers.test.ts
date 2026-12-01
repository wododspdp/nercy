/**
 * `ops answers` core: people's answers change card statuses, only with a reason; cards are never deleted; fixed only
 * when a rescan shows the sign gone; accepted_risk only with who decided, why and when to look again.
 */
import { describe, expect, it } from 'vitest';
import { parseAnswersForm, applyAnswers } from './answers.js';
import { runSignals, statusShares, escMd, renderCards } from './run.js';
import { DEFAULT_PARAMS } from './params.js';
import type { Automation, AutomationMap } from './types.js';

const auto = (id: string, o: Partial<Automation> = {}): Automation => ({
  id, trigger: 't', action: 'a', writes: [], notifies: [], account: 'service', evidence: [{ source: 'crm', ref: id, fact: 'f' }], ...o,
});
const MAP: AutomationMap = { kind: 'automation_map', version: 1, automations: [
  auto('w', { kind: 'watch', notifies: [{ kind: 'person', id: 'P1' }], account: 'P1' }),
  auto('c', { kind: 'cron' }),
] };
const doc = () => runSignals({ scan: MAP }, DEFAULT_PARAMS, {}, 'ru');
const HEAD = 'card,status,reason,by,date,decided_by,why,review_by';

describe('answers form', () => {
  it('CSV and JSON give the same rows; a header without card/status/reason/date is an error', () => {
    const csv = parseAnswersForm(`${HEAD}\nP1:w,asked,sent to owner,OWN,2026-12-01,,,\n`, 'a.csv');
    const json = parseAnswersForm(JSON.stringify([{ card: 'P1:w', status: 'asked', reason: 'sent to owner', by: 'OWN', date: '2026-12-01' }]), 'a.json');
    const strip = (r: typeof csv): unknown => ('rows' in r ? r.rows.map(({ line: _line, ...x }) => x) : r);
    expect(strip(csv)).toEqual(strip(json));
    expect(parseAnswersForm('card,status\nP1:w,asked\n', 'a.csv')).toHaveProperty('error');
  });
});

describe('applyAnswers', () => {
  const rows = (csv: string) => { const r = parseAnswersForm(`${HEAD}\n${csv}\n`, 'a.csv'); if (!('rows' in r)) throw new Error(r.error); return r.rows; };
  it('a status change needs a reason and a date; it is appended to history; the card stays', () => {
    const d = doc();
    const r = applyAnswers(d, rows('P1-002,confirmed,owner: yes only P1 gets it,OWN,2026-12-02,,,\nP1:c,false,,OWN,2026-12-02,,,\nP1:c,asked,no date,OWN,,,,'), null);
    expect(r.applied.map((a) => [a.card, a.from, a.to])).toEqual([['P1:w', 'open', 'confirmed']]);
    expect(r.rejected.map((x) => x.code)).toEqual(['E_ANSWERS_REASON', 'E_ANSWERS_DATE']);
    expect(r.doc.cards).toHaveLength(d.cards.length);
    const w = r.doc.cards.find((c) => c.key === 'P1:w')!;
    expect(w.status).toBe('confirmed');
    expect(w.history).toEqual([{ at: '2026-12-02', from: 'open', to: 'confirmed', reason: 'owner: yes only P1 gets it', by: 'OWN' }]);
    expect(d.cards.find((c) => c.key === 'P1:w')!.status).toBe('open'); // input not mutated
  });
  it('unknown card or status → rejected; deleting is not a status', () => {
    const r = applyAnswers(doc(), rows('P9:x,asked,r,OWN,2026-12-02,,,\nP1:w,deleted,r,OWN,2026-12-02,,,'), null);
    expect(r.rejected.map((x) => x.code)).toEqual(['E_ANSWERS_CARD', 'E_ANSWERS_STATUS']);
  });
  it('fixed only when the rescan shows the key gone', () => {
    const no = applyAnswers(doc(), rows('P1:w,fixed,chat added,OWN,2026-12-09,,,'), null);
    expect(no.rejected.map((x) => x.code)).toEqual(['E_ANSWERS_FIXED']);
    const other = applyAnswers(doc(), rows('P1:w,fixed,chat added,OWN,2026-12-09,,,'), { gone: new Set(['P1:c']) });
    expect(other.rejected.map((x) => x.code)).toEqual(['E_ANSWERS_FIXED']);
    const yes = applyAnswers(doc(), rows('P1:w,fixed,chat added,OWN,2026-12-09,,,'), { gone: new Set(['P1:w']) });
    expect(yes.doc.cards.find((c) => c.key === 'P1:w')!.status).toBe('fixed');
  });
  it('accepted_risk needs decided_by, why and review_by; shares of fixed and accepted_risk are separate', () => {
    const bad = applyAnswers(doc(), rows('P1:c,accepted_risk,cheap job,OWN,2026-12-02,OWN,,2027-03-01'), null);
    expect(bad.rejected.map((x) => x.code)).toEqual(['E_ANSWERS_DECISION']);
    const ok = applyAnswers(doc(), rows('P1:c,accepted_risk,cheap job,OWN,2026-12-02,OWN,a weekly export nobody reads,2027-03-01\nP1:w,fixed,chat added,OWN,2026-12-09,,,'), { gone: new Set(['P1:w']) });
    const c = ok.doc.cards.find((x) => x.key === 'P1:c')!;
    expect(c.decision).toEqual({ kind: 'accepted_risk', decided_by: 'OWN', why: 'a weekly export nobody reads', review_by: '2027-03-01' });
    expect(c.dates).toMatchObject({ decided: '2026-12-02', fixed: null });
    expect(ok.doc.cards.find((x) => x.key === 'P1:w')!.dates).toMatchObject({ decided: '2026-12-09', fixed: '2026-12-09' });
    const sh = statusShares(ok.doc.cards);
    expect([sh.byStatus.fixed, sh.byStatus.accepted_risk, sh.fixedShare, sh.acceptedRiskShare]).toEqual([1, 1, 0.333, 0.333]);
    expect(renderCards(ok.doc, 10)).toContain('accepted_risk): 1 (33 %)');
  });
});

describe('source text is data', () => {
  it('markdown and HTML in a title are escaped in cards.md; control characters removed', () => {
    expect(escMd('[x](http://e) <script>\u001b[31m')).toBe('\\[x\\]\\(http://e\\) &lt;script&gt; \\[31m');
    const evil: AutomationMap = { kind: 'automation_map', version: 1, automations: [auto('e', { title: '<img src=x onerror=alert(1)> [click](http://evil)', notifies: [{ kind: 'person', id: 'P1' }] })] };
    const md = renderCards(runSignals({ scan: evil }, DEFAULT_PARAMS, {}, 'ru'), 10);
    expect(md).not.toContain('<img');
    expect(md).not.toContain('](http');
  });
  it('cards.md starts with the blind zones', () => {
    const md = renderCards(doc(), 10);
    expect(md.split('\n').find((l) => l.startsWith('## '))).toBe('## Слепые зоны');
    expect(md).toContain('trace');
  });
});
