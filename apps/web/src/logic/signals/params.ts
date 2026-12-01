/**
 * Thresholds of the signal rules. Every threshold is a parameter: `ops signals --params f.json` overrides any of
 * them per signal (`{"P1": {"maxPersons": 2}}`). The catalog with the meaning of each one: docs/method/signals.md.
 * Skeleton signals carry the thresholds planned for their stage, so the catalog and the params file stay one list.
 */
import { tr } from '@ops/core';
import { SIGNAL_CODES, type SignalCode } from './types.js';

export const DEFAULT_PARAMS = {
  /** P1: fires when a live automation notifies ≤ maxPersons people and no chat; severity by the rule (`severity`) */
  P1: { maxPersons: 1 },
  /** severity rule (signals.md, project section 6), frozen before a run: high from share of flow ≥ S_high or a precedent detected after ≥ T_high days; medium from S_med or any precedent */
  severity: { S_high: 0.2, S_med: 0.05, T_high: 3 },
  /** P2: a signal source (a bot / system performer; only `sources` when listed) with ≥ minSignals signals whose share of answered ones < maxReplyShare; an answer is an explicit reply by a person, or (replyWindowMinutes > 0) a person's message in the same channel within that many minutes */
  P2: { minSignals: 10, maxReplyShare: 0.2, replyWindowMinutes: 0, sources: [] as string[] },
  /** P3 (skeleton, Э3): a field silent for ≥ silentDays while its input flow goes on */
  P3: { silentDays: 7 },
  /** P4 (skeleton, Э3): a person changes a robot's value within windowHours in ≥ minShare of cases */
  P4: { windowHours: 24, minShare: 0.2 },
  /** P5 (skeleton — depth first): one hashtag in ≥ minPosts posts over ≥ minWeeks ISO weeks */
  P5: { minPosts: 10, minWeeks: 2 },
  /** P6 (skeleton — depth first): mentioned ≥ minMentions times, own messages ≤ maxOwn */
  P6: { minMentions: 5, maxOwn: 0 },
  /** P7: automations on a person's account, one card per account; unknown accounts → one card (off by includeUnknown); severity by the rule from the summed volume */
  P7: { includeUnknown: true },
  /** P8 (skeleton, Э4): money through personal channels */
  P8: { minMentions: 3 },
  /** P9 (skeleton, Э3): time at a stage > stageDays for ≥ minShare of deals */
  P9: { stageDays: 7, minShare: 0.2 },
  /** P10 (skeleton): one entity in two sources with different values */
  P10: { minMismatches: 1 },
  /** P11 (skeleton — depth first): a person with ≥ minActions, silent ≥ silentDays before the end while others go on; ≥ minOrphans of their fields have nobody after */
  P11: { minActions: 10, silentDays: 14, minOrphans: 1 },
  /** P12 (skeleton, Э3): one person does ≥ minOffShare of their ≥ minActions outside working hours, nobody else does it */
  P12: { minActions: 10, minOffShare: 0.3 },
} satisfies Record<SignalCode | 'severity', Record<string, unknown>>;

export type SignalParams = { [K in SignalCode | 'severity']: (typeof DEFAULT_PARAMS)[K] };

/** Overrides → full params. Unknown signal or key, or a value of another type than the default: an error. */
export function mergeParams(over: unknown): { params: SignalParams } | { error: string } {
  const out = JSON.parse(JSON.stringify(DEFAULT_PARAMS)) as SignalParams;
  if (over === undefined || over === null) return { params: out };
  if (typeof over !== 'object' || Array.isArray(over)) return { error: tr('параметры — объект {"P1": {…}, …}', 'params must be an object {"P1": {…}, …}') };
  for (const [sig, vals] of Object.entries(over as Record<string, unknown>)) {
    if (sig !== 'severity' && !(SIGNAL_CODES as readonly string[]).includes(sig)) return { error: tr(`нет признака ${sig} (есть P1–P12)`, `no signal ${sig} (there are P1–P12)`) };
    if (vals === null || typeof vals !== 'object' || Array.isArray(vals)) return { error: tr(`${sig}: нужен объект порогов`, `${sig}: an object of thresholds is required`) };
    const base = out[sig as SignalCode | 'severity'] as Record<string, unknown>;
    for (const [k, v] of Object.entries(vals as Record<string, unknown>)) {
      if (!(k in base)) return { error: tr(`${sig}.${k}: нет такого порога (есть ${Object.keys(base).join(', ')})`, `${sig}.${k}: no such threshold (there are ${Object.keys(base).join(', ')})`) };
      const d = base[k];
      const ok = Array.isArray(d) ? Array.isArray(v) && v.every((x) => typeof x === 'string')
        : typeof d === 'number' ? typeof v === 'number' && Number.isFinite(v) && v >= 0
          : typeof v === typeof d;
      if (!ok) return { error: tr(`${sig}.${k}: нужен тип как у значения по умолчанию (${JSON.stringify(d)}), получено ${JSON.stringify(v)}`, `${sig}.${k}: the type of the default (${JSON.stringify(d)}) is required, got ${JSON.stringify(v)}`) };
      base[k] = v;
    }
  }
  return { params: out };
}
