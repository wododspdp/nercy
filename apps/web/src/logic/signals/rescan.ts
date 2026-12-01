/**
 * `ops rescan` core: two signals.json → which signs disappeared, appeared or stayed. Cards match by `key`
 * (signal:subject), not by `id` (an id is the order inside one run). A card is "gone" only when its detector ran in
 * the later run; when it did not (no data), the card is "unchecked": a missing input is not a fix.
 */
import Ajv2020 from 'ajv/dist/2020.js';
import type { ValidateFunction } from 'ajv';
import { tr } from '@ops/core';
import cardSchema from '../../../../../contract/signal-card.schema.json';
import signalsSchema from '../../../../../contract/signals.schema.json';
import type { MapError } from './maps.js';
import type { Severity, SignalCard, SignalsDoc } from './types.js';

let check: ValidateFunction | null = null;
export function signalsValidator(): ValidateFunction {
  if (check !== null) return check;
  const ajv = new Ajv2020({ allErrors: true, strict: true, strictRequired: false, allowUnionTypes: true });
  ajv.addSchema(cardSchema);
  check = ajv.compile(signalsSchema);
  return check;
}

export function parseSignalsDoc(text: string, file: string): { doc: SignalsDoc } | { errors: MapError[] } {
  let raw: unknown;
  try { raw = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text); } catch (e) {
    return { errors: [{ code: 'E_RESCAN_JSON', path: '/', text: tr(`${file}: не JSON (${e instanceof Error ? e.message : String(e)})`, `${file}: not JSON (${e instanceof Error ? e.message : String(e)})`) }] };
  }
  const v = signalsValidator();
  if (!v(raw)) return { errors: (v.errors ?? []).slice(0, 20).map((e) => ({ code: 'E_RESCAN_SHAPE', path: e.instancePath || '/', text: tr(`${file}: ${e.instancePath || '/'} ${e.message ?? e.keyword} — нужен signals.json от ops signals`, `${file}: ${e.instancePath || '/'} ${e.message ?? e.keyword} — a signals.json from ops signals is required`) })) };
  return { doc: raw as SignalsDoc };
}

export interface RescanDiff {
  gone: SignalCard[];
  appeared: SignalCard[];
  kept: Array<SignalCard & { severityBefore: Severity }>;
  unchecked: SignalCard[];
}

const byKey = (a: { key: string }, b: { key: string }): number => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);

export function diffSignals(before: SignalsDoc, after: SignalsDoc): RescanDiff {
  const afterBy = new Map(after.cards.map((c) => [c.key, c]));
  const beforeKeys = new Set(before.cards.map((c) => c.key));
  const ranAfter = new Set(after.coverage.filter((c) => c.status === 'ran').map((c) => c.signal));
  const gone: SignalCard[] = []; const unchecked: SignalCard[] = []; const kept: RescanDiff['kept'] = [];
  for (const c of before.cards) {
    const a = afterBy.get(c.key);
    if (a !== undefined) kept.push({ ...a, severityBefore: c.severity });
    else if (ranAfter.has(c.signal)) gone.push(c);
    else unchecked.push(c);
  }
  const appeared = after.cards.filter((c) => !beforeKeys.has(c.key));
  return { gone: gone.sort(byKey), appeared: appeared.sort(byKey), kept: kept.sort(byKey), unchecked: unchecked.sort(byKey) };
}
