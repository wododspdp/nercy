/**
 * Shared v5 core: automation_map / manual_map validation and normalisation, the signals run (numbering, order,
 * coverage), cards.md, the rescan diff — and the schemas in contract/ agree with what the code writes.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Ajv2020 from 'ajv/dist/2020.js';
import { parseAutomationMap, parseManualMap, mergeAutomationMaps, scanSummary } from './maps.js';
import { runSignals, renderCards } from './run.js';
import { diffSignals } from './rescan.js';
import { DEFAULT_PARAMS } from './params.js';
import type { Automation, AutomationMap } from './types.js';

const ROOT = fileURLToPath(new URL('../../../../../contract/', import.meta.url));
const schema = (f: string): object => JSON.parse(readFileSync(join(ROOT, f), 'utf8')) as object;
const ajv = new Ajv2020({ allErrors: true, strict: true, strictRequired: false, allowUnionTypes: true });
ajv.addSchema(schema('signal-card.schema.json'));
const signalsCheck = ajv.compile(schema('signals.schema.json'));
const knowledgeCheck = ajv.compile(schema('knowledge-card.schema.json'));

const auto = (id: string, o: Partial<Automation> = {}): Automation => ({
  id, trigger: 't', action: 'a', writes: [], notifies: [], account: 'service', evidence: [{ source: 'crm', ref: id, fact: 'f' }], ...o,
});
const text = (a: Automation[], extra: Record<string, unknown> = {}): string => JSON.stringify({ kind: 'automation_map', version: 1, automations: a, ...extra });

describe('automation_map', () => {
  it('valid map → normalised: sorted by id, duplicate recipients dropped, kinds and accounts trimmed', () => {
    const r = parseAutomationMap(text([
      auto('b', { account: ' P3 ', notifies: [{ kind: 'person', id: 'P3' }, { kind: 'person', id: 'P3' }] }),
      auto('a'),
    ]), 'm.json');
    expect('map' in r).toBe(true);
    if (!('map' in r)) return;
    expect(r.map.automations.map((x) => x.id)).toEqual(['a', 'b']);
    expect(r.map.automations[1]!.notifies).toEqual([{ kind: 'person', id: 'P3' }]);
    expect(r.map.automations[1]!.account).toBe('P3');
  });
  it('broken JSON, wrong shape, a name with a space as a code → errors with a path', () => {
    const first = (r: ReturnType<typeof parseAutomationMap>): unknown => ('errors' in r ? r.errors[0] : null);
    expect(first(parseAutomationMap('{', 'm.json'))).toMatchObject({ code: 'E_SCAN_JSON' });
    const bad = parseAutomationMap(text([auto('a', { notifies: [{ kind: 'person', id: 'Ann Lee' }] })]), 'm.json');
    expect(first(bad)).toMatchObject({ code: 'E_SCAN_SCHEMA', path: '/automations/0/notifies/0/id' });
    expect(first(parseAutomationMap(JSON.stringify({ kind: 'manual_map', version: 1, entries: [] }), 'm.json'))).toMatchObject({ code: 'E_SCAN_SCHEMA' });
  });
  it('merging two maps: duplicate id is an error; summary counts', () => {
    const a = parseAutomationMap(text([auto('x', { notifies: [{ kind: 'person', id: 'P1' }], account: 'P1' })]), 'a.json');
    const b = parseAutomationMap(text([auto('y'), auto('z', { notifies: [{ kind: 'chat', id: 'CH' }, { kind: 'person', id: 'P2' }], account: 'unknown' })]), 'b.json');
    if (!('map' in a) || !('map' in b)) throw new Error('parse');
    const m = mergeAutomationMaps([a.map, b.map]);
    expect('map' in m).toBe(true);
    if (!('map' in m)) return;
    expect(scanSummary(m.map)).toEqual({ automations: 3, disabled: 0, noRecipient: 1, singleRecipient: 1, noChat: 2, personalAccount: 1, unknownAccount: 1, noEvidence: 0, accounts: ['P1'] });
    expect(mergeAutomationMaps([a.map, a.map])).toMatchObject({ errors: [{ code: 'E_SCAN_DUP_ID' }] });
  });
});

describe('manual_map', () => {
  it('valid → sorted by time; a bad date is a schema error', () => {
    const r = parseManualMap(JSON.stringify({ kind: 'manual_map', version: 1, entries: [{ person: 'A', action: 'e', at: '2026-10-02' }, { person: 'B', action: 'e', at: '2026-10-01T09:00' }] }), 't.json');
    expect('map' in r && r.map.entries.map((e) => e.person)).toEqual(['B', 'A']);
    expect(parseManualMap(JSON.stringify({ kind: 'manual_map', version: 1, entries: [{ person: 'A', action: 'e', at: 'yesterday' }] }), 't.json')).toMatchObject({ errors: [{ code: 'E_TRACE_SCHEMA' }] });
  });
});

const MAP: AutomationMap = { kind: 'automation_map', version: 1, automations: [
  auto('w', { kind: 'watch', notifies: [{ kind: 'person', id: 'P1' }], account: 'P1' }),
  auto('c', { kind: 'cron' }),
  auto('ok', { notifies: [{ kind: 'chat', id: 'CH' }, { kind: 'person', id: 'P2' }] }),
] };

describe('ops signals core', () => {
  it('cards are numbered per signal, ordered by severity, keys are signal:subject; coverage lists every signal', () => {
    const doc = runSignals({ scan: MAP }, DEFAULT_PARAMS, { scan: { files: ['m.json'], automations: 3 } }, 'ru');
    expect(doc.cards.map((c) => [c.id, c.key, c.severity])).toEqual([
      ['P1-002', 'P1:w', 'high'], ['P7-001', 'P7:P1', 'high'], ['P1-001', 'P1:c', 'medium'],
    ]);
    expect(doc.coverage.map((c) => `${c.signal}:${c.status}`)).toEqual([
      'P1:ran', 'P2:no_data', 'P3:no_data', 'P4:no_data', 'P5:no_data', 'P6:no_data', 'P7:ran', 'P8:no_data', 'P9:no_data', 'P10:no_data', 'P11:no_data', 'P12:no_data',
    ]);
    expect(doc.coverage.find((c) => c.signal === 'P8')).toEqual({ signal: 'P8', status: 'no_data', needs: ['intake', 'cash'], missing: ['intake', 'cash'], cards: 0 });
    expect(signalsCheck(doc) ? true : ajv.errorsText(signalsCheck.errors)).toBe(true);
  });
  it('cards.md: top-N with the question and the check; the rest counted', () => {
    const doc = runSignals({ scan: MAP }, DEFAULT_PARAMS, {}, 'ru');
    const md = renderCards(doc, 2);
    expect(md).toContain('P1-002');
    expect(md).toContain('P7-001');
    expect(md).not.toContain('### P1-001');
    expect(md).toContain('1');
    expect(md).toMatch(/E_SIGNAL_NO_DATA/);
  });
  it('the same input gives the same document (determinism)', () => {
    expect(JSON.stringify(runSignals({ scan: MAP }, DEFAULT_PARAMS, {}, 'ru'))).toBe(JSON.stringify(runSignals({ scan: MAP }, DEFAULT_PARAMS, {}, 'ru')));
  });
});

describe('ops rescan diff', () => {
  it('gone / new / kept by key; a card whose detector did not run after is "unchecked", not gone', () => {
    const before = runSignals({ scan: MAP }, DEFAULT_PARAMS, {}, 'ru');
    const fixed: AutomationMap = { ...MAP, automations: MAP.automations.map((a) => (a.id === 'w' ? { ...a, notifies: [...a.notifies, { kind: 'chat' as const, id: 'CH' }] } : a)).concat([auto('n', { account: 'P9' })]) };
    const after = runSignals({ scan: fixed }, DEFAULT_PARAMS, {}, 'ru');
    const d = diffSignals(before, after);
    expect(d.gone.map((c) => c.key)).toEqual(['P1:w']);
    expect(d.appeared.map((c) => c.key)).toEqual(['P1:n', 'P7:P9']);
    expect(d.kept.map((c) => c.key)).toEqual(['P1:c', 'P7:P1']);
    expect(d.unchecked).toEqual([]);
    const blind = runSignals({}, DEFAULT_PARAMS, {}, 'ru');
    const u = diffSignals(before, blind);
    expect(u.gone).toEqual([]);
    expect(u.unchecked.map((c) => c.key)).toEqual(['P1:c', 'P1:w', 'P7:P1']);
  });
  it('a severity change on a kept card is reported', () => {
    const before = runSignals({ scan: MAP }, DEFAULT_PARAMS, {}, 'ru');
    const more: AutomationMap = { ...MAP, automations: [...MAP.automations, auto('w2', { account: 'P1', notifies: [{ kind: 'chat', id: 'CH' }] })] };
    const m2 = { ...more, automations: more.automations.map((a) => (a.id === 'w' ? { ...a, kind: 'cron' as const } : a)) };
    const d = diffSignals(before, runSignals({ scan: m2 }, DEFAULT_PARAMS, {}, 'ru'));
    expect(d.kept.find((c) => c.key === 'P1:w')).toMatchObject({ severityBefore: 'high', severity: 'medium' });
  });
});

describe('knowledge_card schema', () => {
  it('the template example is valid; a name instead of a code is not', () => {
    const k = { kind: 'knowledge_card', version: 1, id: 'K-001', from_signal: 'P6-001', what: 'check deposits every evening', when: 'daily 19:00', who: ['ACC'], exceptions: [{ case: 'bank holiday', do: 'next working day' }], last_case: { date: '2026-11-20', what: 'deposit of order 12 returned' }, backup: [], level: 'case' };
    expect(knowledgeCheck(k) ? true : ajv.errorsText(knowledgeCheck.errors)).toBe(true);
    expect(knowledgeCheck({ ...k, who: ['Ann Lee'] })).toBe(false);
  });
});
