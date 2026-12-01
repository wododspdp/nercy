/**
 * automation_map / manual_map: shape check against contract/*.schema.json (the single source), normalisation and the
 * scan summary. Normalising: strings trimmed, recipients and evidence deduplicated, automations sorted by id, manual
 * entries sorted by time — so two collectors that list the same thing in another order give the same map.
 */
import Ajv2020 from 'ajv/dist/2020.js';
import type { ErrorObject, ValidateFunction } from 'ajv';
import { tr } from '@ops/core';
import automationSchema from '../../../../../contract/automation-map.schema.json';
import manualSchema from '../../../../../contract/manual-map.schema.json';
import { timeOf } from './detect.js';
import { ACCOUNT_SERVICE, ACCOUNT_UNKNOWN, type Automation, type AutomationMap, type ManualMap } from './types.js';

export interface MapError { code: string; path: string; text: string }

let ajv: Ajv2020 | null = null;
const compiled = new Map<string, ValidateFunction>();
function validator(name: 'automation' | 'manual'): ValidateFunction {
  ajv ??= new Ajv2020({ allErrors: true, strict: true, strictRequired: false, allowUnionTypes: true });
  let v = compiled.get(name);
  if (v === undefined) { v = ajv.compile(name === 'automation' ? automationSchema : manualSchema); compiled.set(name, v); }
  return v;
}

const deepTrim = (v: unknown): unknown => typeof v === 'string' ? v.trim() : Array.isArray(v) ? v.map(deepTrim)
  : v !== null && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, deepTrim(x)])) : v;

function schemaErrors(code: string, errs: readonly ErrorObject[] | null | undefined): MapError[] {
  return (errs ?? []).slice(0, 20).map((e) => {
    const extra = e.keyword === 'additionalProperties' ? ` (${String((e.params as { additionalProperty?: unknown }).additionalProperty)})`
      : e.keyword === 'required' ? ` (${String((e.params as { missingProperty?: unknown }).missingProperty)})` : '';
    return { code, path: e.instancePath === '' ? '/' : e.instancePath, text: `${e.instancePath === '' ? '/' : e.instancePath}: ${e.message ?? e.keyword}${extra}` };
  });
}

const BOM = 0xfeff;
function parseJson(text: string, code: string, file: string): { raw: unknown } | { errors: MapError[] } {
  try { return { raw: JSON.parse(text.charCodeAt(0) === BOM ? text.slice(1) : text) as unknown }; } catch (e) {
    return { errors: [{ code, path: '/', text: tr(`${file}: не JSON (${e instanceof Error ? e.message : String(e)})`, `${file}: not JSON (${e instanceof Error ? e.message : String(e)})`) }] };
  }
}

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const dedupe = <T>(xs: readonly T[]): T[] => { const seen = new Set<string>(); return xs.filter((x) => { const k = JSON.stringify(x); if (seen.has(k)) return false; seen.add(k); return true; }); };

function normAutomation(a: Automation): Automation {
  const seen = new Set<string>();
  const notifies = a.notifies.filter((r) => { const k = `${r.kind}|${r.id}`; if (seen.has(k)) return false; seen.add(k); return true; });
  return { ...a, writes: dedupe(a.writes), notifies, evidence: dedupe(a.evidence), ...(a.noticed_by !== undefined ? { noticed_by: [...new Set(a.noticed_by)].sort(cmp) } : {}) };
}

export function parseAutomationMap(text: string, file: string): { map: AutomationMap } | { errors: MapError[] } {
  const j = parseJson(text, 'E_SCAN_JSON', file);
  if ('errors' in j) return j;
  const raw = deepTrim(j.raw);
  const v = validator('automation');
  if (!v(raw)) return { errors: schemaErrors('E_SCAN_SCHEMA', v.errors) };
  const m = raw as AutomationMap;
  return { map: { ...m, automations: m.automations.map(normAutomation).sort((x, y) => cmp(x.id, y.id)) } };
}

export function parseManualMap(text: string, file: string): { map: ManualMap } | { errors: MapError[] } {
  const j = parseJson(text, 'E_TRACE_JSON', file);
  if ('errors' in j) return j;
  const raw = deepTrim(j.raw);
  const v = validator('manual');
  if (!v(raw)) return { errors: schemaErrors('E_TRACE_SCHEMA', v.errors) };
  const m = raw as ManualMap;
  const bad = m.entries.findIndex((e) => !Number.isFinite(timeOf(e.at)));
  if (bad >= 0) return { errors: [{ code: 'E_TRACE_SCHEMA', path: `/entries/${bad}/at`, text: tr(`/entries/${bad}/at: дата не читается`, `/entries/${bad}/at: the date cannot be read`) }] };
  const entries = m.entries.map((e, i) => ({ e, i, t: timeOf(e.at) })).sort((x, y) => x.t - y.t || cmp(x.e.person, y.e.person) || x.i - y.i).map((x) => x.e);
  return { map: { ...m, entries } };
}

/** Several maps (one per source) → one. The same automation id in two maps is an error, not a silent merge. */
export function mergeAutomationMaps(maps: readonly AutomationMap[]): { map: AutomationMap } | { errors: MapError[] } {
  const seen = new Map<string, number>();
  const errors: MapError[] = [];
  maps.forEach((m, i) => { for (const a of m.automations) { if (seen.has(a.id)) errors.push({ code: 'E_SCAN_DUP_ID', path: `/automations/${a.id}`, text: tr(`автоматизация ${a.id} есть в двух картах (№${seen.get(a.id)! + 1} и №${i + 1}) — дайте разные id или уберите дубль`, `automation ${a.id} is in two maps (#${seen.get(a.id)! + 1} and #${i + 1}) — give distinct ids or drop the duplicate`) }); else seen.set(a.id, i); } });
  if (errors.length > 0) return { errors };
  if (maps.length === 1) return { map: maps[0]! };
  const first = maps[0];
  const sources = maps.flatMap((m) => m.sources ?? []);
  return {
    map: {
      kind: 'automation_map', version: 1,
      ...(first?.business !== undefined && maps.every((m) => m.business === first.business) ? { business: first.business } : {}),
      ...(sources.length > 0 ? { sources: dedupe(sources) } : {}),
      automations: maps.flatMap((m) => m.automations).sort((x, y) => cmp(x.id, y.id)),
    },
  };
}

export interface ScanSummary {
  automations: number;
  disabled: number;
  /** live automations that notify nobody */
  noRecipient: number;
  /** live automations with exactly one recipient (any kind) */
  singleRecipient: number;
  /** live automations without a chat among the recipients */
  noChat: number;
  /** live automations on a person's account */
  personalAccount: number;
  unknownAccount: number;
  /** automations without a single evidence item */
  noEvidence: number;
  /** person codes that hold accounts, sorted */
  accounts: string[];
}

export function scanSummary(m: AutomationMap): ScanSummary {
  const liveList = m.automations.filter((a) => a.status !== 'disabled');
  const personal = liveList.filter((a) => a.account !== ACCOUNT_SERVICE && a.account !== ACCOUNT_UNKNOWN);
  return {
    automations: m.automations.length,
    disabled: m.automations.length - liveList.length,
    noRecipient: liveList.filter((a) => a.notifies.length === 0).length,
    singleRecipient: liveList.filter((a) => a.notifies.length === 1).length,
    noChat: liveList.filter((a) => !a.notifies.some((r) => r.kind === 'chat')).length,
    personalAccount: personal.length,
    unknownAccount: liveList.filter((a) => a.account === ACCOUNT_UNKNOWN).length,
    noEvidence: m.automations.filter((a) => a.evidence.length === 0).length,
    accounts: [...new Set(personal.map((a) => a.account))].sort(cmp),
  };
}
