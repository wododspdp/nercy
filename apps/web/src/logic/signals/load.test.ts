/**
 * load.ts: the shared schema v2 + manifests → one signal input; v1 maps are normalised into the same input.
 */
import { describe, expect, it } from 'vitest';
import { loadParts, parseManifest, parseSchemaDoc, toAutomation } from './load.js';
import { runSignals } from './run.js';
import { DEFAULT_PARAMS } from './params.js';
import { manifest, schemaDoc } from './__fixtures__/schema.js';

const J = (x: unknown): string => JSON.stringify(x);

describe('parseSchemaDoc / parseManifest', () => {
  it('a valid schema passes; an account code not described in accounts[] is an error; a repeated event id too', () => {
    expect('doc' in parseSchemaDoc(J(schemaDoc()), 's.json')).toBe(true);
    const bad = schemaDoc(); bad.automations[0]!.account = 'amo:U09';
    expect(parseSchemaDoc(J(bad), 's.json')).toMatchObject({ errors: [{ code: 'E_SCHEMA_REF', path: '/automations/0/account' }] });
    const ev = { id: 'e1', performer: 'U01', action: 'x', kind: 'edit', at: '2026-11-01', after_automation: null, evidence: { source: 'crm', ref: 'r', fact: 'f' } };
    expect(parseSchemaDoc(J(schemaDoc({ events: [ev, ev] as never })), 's.json')).toMatchObject({ errors: [{ code: 'E_SCHEMA_REF' }] });
  });
  it('a record without evidence, a name with a space as a code → shape errors', () => {
    const noEv = schemaDoc(); noEv.performers[0]!.evidence = [];
    expect(parseSchemaDoc(J(noEv), 's.json')).toMatchObject({ errors: [{ code: 'E_SCHEMA_SHAPE' }] });
    const name = schemaDoc(); name.performers[0]!.code = 'Ann Lee';
    expect(parseSchemaDoc(J(name), 's.json')).toMatchObject({ errors: [{ code: 'E_SCHEMA_SHAPE', path: '/performers/0/code' }] });
  });
  it('a manifest without not_read, or with the period reversed → error', () => {
    const m = manifest() as unknown as Record<string, unknown>; delete m['not_read'];
    expect(parseManifest(J(m), 'm.json')).toMatchObject({ errors: [{ code: 'E_MANIFEST_SHAPE' }] });
    expect(parseManifest(J(manifest({ period: { from: '2026-12-01', to: '2026-11-01' } })), 'm.json')).toMatchObject({ errors: [{ code: 'E_MANIFEST_SHAPE', path: '/period' }] });
  });
});

describe('toAutomation: accounts as the detectors see them', () => {
  it('personal → the holder code; service → service; unknown kind → unknown', () => {
    const d = schemaDoc({ accounts: [...schemaDoc().accounts, { code: 'os:x', kind: 'unknown', evidence: [{ source: 'c', ref: 'r', fact: 'f' }] }] });
    expect(toAutomation(d, d.automations[0]!).account).toBe('U01');
    expect(toAutomation(d, d.automations[1]!).account).toBe('service');
    expect(toAutomation(d, { ...d.automations[0]!, account: 'os:x' }).account).toBe('unknown');
  });
});

describe('loadParts', () => {
  it('schema + manifest of one group → automations, the flow, the not-read list as blind zones, the date', () => {
    const r = loadParts([{ file: 'schema.json', text: J(schemaDoc()), group: 'crm' }, { file: 'manifest.json', text: J(manifest()), group: 'crm' }]);
    if ('errors' in r) throw new Error(J(r.errors));
    const l = r.loaded;
    expect(l.input.scan?.automations.map((a) => [a.id, a.account])).toEqual([['bot-1', 'service'], ['wh-1', 'U01']]);
    expect(l.input.flows).toEqual([{ source: 'crm', unit: 'deals', value: 100, currency: null, period: { from: '2026-11-01', to: '2026-11-30' } }]);
    expect(l.blind).toEqual([{ kind: 'not_read', source: 'crm', what: 'digital pipeline triggers', why: 'not in the API' }]);
    expect(l.date).toBe('2026-11-30');
    // the run: P7 on U01 gets the share of flow 30 / 100 → high
    const doc = runSignals(l.input, DEFAULT_PARAMS, l.inputs, 'ru', { date: l.date, blind: l.blind });
    expect(doc.cards.find((c) => c.key === 'P7:U01')).toMatchObject({ severity: 'high', volume: { share_of_flow: 0.3 } });
    expect(doc.blind[0]).toMatchObject({ kind: 'not_read', source: 'crm' });
  });
  it('a v1 automation_map and a v2 schema merge; the same id in both is an error', () => {
    const v1 = { kind: 'automation_map', version: 1, automations: [{ id: 'r1', trigger: 't', action: 'a', writes: [], notifies: [], account: 'service', evidence: [] }] };
    const r = loadParts([{ file: 'a.json', text: J(v1) }, { file: 's.json', text: J(schemaDoc()) }]);
    expect('loaded' in r && r.loaded.input.scan?.automations.map((a) => a.id)).toEqual(['bot-1', 'r1', 'wh-1']);
    const dup = { ...v1, automations: [{ ...v1.automations[0], id: 'wh-1' }] };
    expect(loadParts([{ file: 'a.json', text: J(dup) }, { file: 's.json', text: J(schemaDoc()) }])).toMatchObject({ errors: [{ code: 'E_SCAN_DUP_ID' }] });
  });
  it('events of a source without reply links: listed as a blind zone; an unknown kind is skipped', () => {
    const ev = { id: 'e1', performer: 'B1', action: 'alert', kind: 'signal', at: '2026-11-02T10:00', after_automation: null, evidence: { source: 'x', ref: 'line 3', fact: 'f' } };
    const wa = schemaDoc({ source: 'wa', reply_links: false, automations: [], accounts: [], events: [ev] as never });
    const r = loadParts([{ file: 'wa.json', text: J(wa) }, { file: 'x.json', text: J({ kind: 'other' }) }]);
    if ('errors' in r) throw new Error(J(r.errors));
    expect(r.skipped).toEqual(['x.json']);
    expect(r.loaded.input.events?.noReplySources).toEqual(['wa']);
    expect(r.loaded.input.events?.list[0]!.evidence.source).toBe('wa');
    expect(r.loaded.blind).toEqual([expect.objectContaining({ kind: 'data', source: 'wa' })]);
    expect(r.loaded.inputs.events).toEqual({ files: ['wa.json'], events: 1, signals: 1 });
  });
});
