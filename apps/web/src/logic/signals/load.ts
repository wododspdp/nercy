/**
 * The input of the signal core: the shared schema v2 (contract/nercy-schema.schema.json) and the adapters' manifests
 * (contract/adapter-manifest.schema.json); the v1 formats (automation_map, manual_map) are accepted and normalised.
 * Pure: texts in, one SignalInput out — knowledge of a concrete system never reaches past this point.
 *
 * Accounts: the detectors see an automation's account as a person code (a personal account: its holder), or the
 * reserved `service` / `unknown`. A v2 automation names an account code from accounts[]; an undeclared code is an
 * error, not a guess.
 */
import Ajv2020 from 'ajv/dist/2020.js';
import type { ValidateFunction } from 'ajv';
import { tr } from '@ops/core';
import schemaV2 from '../../../../../contract/nercy-schema.schema.json';
import manifestSchema from '../../../../../contract/adapter-manifest.schema.json';
import { mergeAutomationMaps, parseAutomationMap, parseManualMap, type MapError } from './maps.js';
import {
  ACCOUNT_SERVICE, ACCOUNT_UNKNOWN,
  type Automation, type AutomationMap, type BlindZone, type Flow, type Manifest, type ManualMap, type Performer, type SchemaDoc, type SchemaEvent, type SignalInput,
} from './types.js';

let ajv: Ajv2020 | null = null;
const compiled = new Map<string, ValidateFunction>();
function validator(name: 'schema' | 'manifest'): ValidateFunction {
  ajv ??= new Ajv2020({ allErrors: true, strict: true, strictRequired: false, allowUnionTypes: true });
  let v = compiled.get(name);
  if (v === undefined) { v = ajv.compile(name === 'schema' ? schemaV2 : manifestSchema); compiled.set(name, v); }
  return v;
}
const shapeErrors = (code: string, file: string, v: ValidateFunction): MapError[] => (v.errors ?? []).slice(0, 20).map((e) => {
  const extra = e.keyword === 'additionalProperties' ? ` (${String((e.params as { additionalProperty?: unknown }).additionalProperty)})`
    : e.keyword === 'required' ? ` (${String((e.params as { missingProperty?: unknown }).missingProperty)})` : '';
  const path = e.instancePath === '' ? '/' : e.instancePath;
  return { code, path, text: `${file}: ${path}: ${e.message ?? e.keyword}${extra}` };
});
const json = (text: string): unknown => JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

export function parseSchemaDoc(text: string, file: string): { doc: SchemaDoc } | { errors: MapError[] } {
  let raw: unknown;
  try { raw = json(text); } catch (e) { return { errors: [{ code: 'E_SCHEMA_JSON', path: '/', text: tr(`${file}: не JSON (${e instanceof Error ? e.message : String(e)})`, `${file}: not JSON (${e instanceof Error ? e.message : String(e)})`) }] }; }
  const v = validator('schema');
  if (!v(raw)) return { errors: shapeErrors('E_SCHEMA_SHAPE', file, v) };
  const doc = raw as SchemaDoc;
  const errors: MapError[] = [];
  const accounts = new Set(doc.accounts.map((a) => a.code));
  doc.automations.forEach((a, i) => {
    if (a.account !== ACCOUNT_SERVICE && a.account !== ACCOUNT_UNKNOWN && !accounts.has(a.account)) errors.push({ code: 'E_SCHEMA_REF', path: `/automations/${i}/account`, text: tr(`${file}: учётка ${a.account} не описана в accounts[]`, `${file}: account ${a.account} is not described in accounts[]`) });
  });
  const ids = new Set<string>();
  doc.events.forEach((e, i) => { if (ids.has(e.id)) errors.push({ code: 'E_SCHEMA_REF', path: `/events/${i}/id`, text: tr(`${file}: событие ${e.id} повторено`, `${file}: event ${e.id} repeated`) }); ids.add(e.id); });
  return errors.length > 0 ? { errors } : { doc };
}

export function parseManifest(text: string, file: string): { manifest: Manifest } | { errors: MapError[] } {
  let raw: unknown;
  try { raw = json(text); } catch (e) { return { errors: [{ code: 'E_MANIFEST_JSON', path: '/', text: tr(`${file}: не JSON (${e instanceof Error ? e.message : String(e)})`, `${file}: not JSON (${e instanceof Error ? e.message : String(e)})`) }] }; }
  const v = validator('manifest');
  if (!v(raw)) return { errors: shapeErrors('E_MANIFEST_SHAPE', file, v) };
  const m = raw as Manifest;
  if (m.period.from > m.period.to) return { errors: [{ code: 'E_MANIFEST_SHAPE', path: '/period', text: tr(`${file}: период «с» позже «по»`, `${file}: the period starts after it ends`) }] };
  return { manifest: m };
}

/** v2 automation → the detectors' automation (the account as a person code / service / unknown) */
export function toAutomation(doc: SchemaDoc, a: SchemaDoc['automations'][number]): Automation {
  const acc = doc.accounts.find((x) => x.code === a.account);
  const account = acc === undefined ? a.account : acc.kind === 'personal' ? (acc.holder ?? acc.code) : acc.kind === 'service' ? ACCOUNT_SERVICE : ACCOUNT_UNKNOWN;
  const { volume, ...rest } = a;
  return { ...rest, account, volume };
}

/** what a run read */
export interface Loaded {
  input: SignalInput;
  inputs: { scan?: { files: string[]; automations: number }; trace?: { file: string; entries: number }; events?: { files: string[]; events: number; signals: number }; flow?: Array<{ source: string; unit: 'deals' | 'money'; value: number; currency?: string | null; sample?: boolean }> };
  blind: BlindZone[];
  /** the latest end of a period among the inputs */
  date: string | null;
}

/** one input file; `group` pairs a manifest with the schema of the same adapter run (its folder) */
export interface Part { file: string; text: string; group?: string }

/**
 * Parts of any known kind → one input. A manifest pairs with the schema of its group (one adapter run); a schema
 * without a manifest is still read, but contributes no flow and no "not read" list.
 */
export function loadParts(parts: readonly Part[]): { loaded: Loaded; skipped: string[] } | { errors: MapError[] } {
  const docs: Array<{ file: string; doc: SchemaDoc; group?: string }> = []; const maps: Array<{ file: string; map: AutomationMap }> = [];
  const manifests: Array<{ file: string; manifest: Manifest; group?: string }> = []; let manual: { file: string; map: ManualMap } | undefined;
  const skipped: string[] = []; const errors: MapError[] = [];
  for (const p of parts) {
    let kind: unknown;
    try { kind = (json(p.text) as { kind?: unknown }).kind; } catch { kind = undefined; }
    if (kind === 'nercy_schema') { const r = parseSchemaDoc(p.text, p.file); if ('errors' in r) errors.push(...r.errors); else docs.push({ file: p.file, doc: r.doc, ...(p.group !== undefined ? { group: p.group } : {}) }); }
    else if (kind === 'adapter_manifest') { const r = parseManifest(p.text, p.file); if ('errors' in r) errors.push(...r.errors); else manifests.push({ file: p.file, manifest: r.manifest, ...(p.group !== undefined ? { group: p.group } : {}) }); }
    else if (kind === 'automation_map') { const r = parseAutomationMap(p.text, p.file); if ('errors' in r) errors.push(...r.errors.map((e) => ({ ...e, text: `${p.file}: ${e.text}` }))); else maps.push({ file: p.file, map: r.map }); }
    else if (kind === 'manual_map') {
      if (manual !== undefined) { errors.push({ code: 'E_TRACE_TWO', path: '/', text: tr(`два manual_map: ${manual.file} и ${p.file}`, `two manual_maps: ${manual.file} and ${p.file}`) }); continue; }
      const r = parseManualMap(p.text, p.file); if ('errors' in r) errors.push(...r.errors); else manual = { file: p.file, map: r.map };
    } else skipped.push(p.file);
  }
  if (errors.length > 0) return { errors };
  // v2 automations become a map too, so that one merge checks duplicate ids across every source
  const fromDocs: AutomationMap[] = docs.filter((d) => d.doc.automations.length > 0).map((d) => ({ kind: 'automation_map', version: 1, automations: d.doc.automations.map((a) => toAutomation(d.doc, a)) }));
  const allMaps = [...maps.map((m) => m.map), ...fromDocs];
  let scan: AutomationMap | undefined;
  if (allMaps.length > 0) { const m = mergeAutomationMaps(allMaps); if ('errors' in m) return { errors: m.errors }; scan = { ...m.map, automations: [...m.map.automations].sort((a, b) => cmp(a.id, b.id)) }; }
  const events: SchemaEvent[] = docs.flatMap((d) => d.doc.events.map((e) => ({ ...e, evidence: { ...e.evidence, source: d.doc.source } })));
  const performers: Performer[] = docs.flatMap((d) => d.doc.performers);
  const noReplySources = docs.filter((d) => d.doc.reply_links === false && d.doc.events.some((e) => e.kind === 'signal')).map((d) => d.doc.source).sort(cmp);
  const flows: Flow[] = []; const blind: BlindZone[] = [];
  for (const { manifest, group } of [...manifests].sort((a, b) => cmp(a.group ?? a.file, b.group ?? b.file))) {
    // a manifest without a group pairs with the only schema there is, if there is one
    const pair = group !== undefined ? docs.find((d) => d.group === group) : docs.length === 1 ? docs[0] : undefined;
    const src = pair?.doc.source ?? group ?? manifest.adapter.name;
    if (manifest.flow !== null) flows.push({ source: src, unit: manifest.flow.unit, value: manifest.flow.value, currency: manifest.flow.currency ?? null, period: manifest.flow.period, ...(manifest.flow.sample === true ? { sample: true } : {}) });
    for (const n of manifest.not_read) blind.push({ kind: 'not_read', source: src, what: n.what, why: n.why });
  }
  for (const s of noReplySources) blind.push({ kind: 'data', source: s, what: tr('ответы на сигналы', 'answers to signals'), why: tr('формат источника не связывает ответ с сообщением — P2 по нему не считался', 'the source format does not link an answer to its message — P2 was not counted on it') });
  const dates = [
    ...manifests.map((m) => m.manifest.period.to),
    ...maps.flatMap((m) => [m.map.period?.to, m.map.collected_at?.slice(0, 10)]),
    ...(manual?.map.period !== undefined ? [manual.map.period.to] : []),
  ].filter((d): d is string => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d)).sort();
  const input: SignalInput = {
    ...(scan !== undefined ? { scan } : {}),
    ...(manual !== undefined ? { trace: manual.map } : {}),
    ...(events.length > 0 ? { events: { list: events, performers, noReplySources } } : {}),
    ...(flows.length > 0 ? { flows } : {}),
  };
  const schemaFiles = [...maps.map((m) => baseName(m.file)), ...docs.filter((d) => d.doc.automations.length > 0).map((d) => baseName(d.file))];
  const eventFiles = docs.filter((d) => d.doc.events.length > 0).map((d) => baseName(d.file));
  return {
    loaded: {
      input,
      inputs: {
        ...(scan !== undefined ? { scan: { files: schemaFiles, automations: scan.automations.length } } : {}),
        ...(manual !== undefined ? { trace: { file: baseName(manual.file), entries: manual.map.entries.length } } : {}),
        ...(events.length > 0 ? { events: { files: eventFiles, events: events.length, signals: events.filter((e) => e.kind === 'signal').length } } : {}),
        ...(flows.length > 0 ? { flow: flows.map((f) => ({ source: f.source, unit: f.unit, value: f.value, currency: f.currency ?? null, ...(f.sample === true ? { sample: true } : {}) })) } : {}),
      },
      blind, date: dates.length > 0 ? dates[dates.length - 1]! : null,
    },
    skipped,
  };
}

const baseName = (f: string): string => f.replace(/\\/g, '/').split('/').pop()!;
