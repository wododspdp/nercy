/**
 * Severity is derived, never assigned (docs/method/signals.md, «The severity rule»). In order:
 *  1. high    — share of flow ≥ S_high, or a precedent detected after ≥ T_high days, or money through the point
 *               without a rule with a number (principle 12);
 *  2. medium  — share of flow ≥ S_med, or any precedent;
 *  3. low     — the rest, when the share of flow is known;
 *  4. unknown — the share of flow is unknown (no volume, or no whole flow to compare it with) and no precedent:
 *               the card asks how much passes through the point. A lower bound (`partial`) can prove high or medium,
 *               never low.
 * The volume of a card is the sum over the automations behind it; the share is that sum over the whole flow of the
 * same unit (and currency) from the adapters' manifests.
 */
import { tr } from '@ops/core';
import type { Automation, CardVolume, Flow, Precedent, Severity } from './types.js';

export interface SeverityParams { S_high: number; S_med: number; T_high: number }

const pct = (x: number): string => `${Math.round(x * 1000) / 10} %`;
const round3 = (x: number): number => Math.round(x * 1000) / 1000;

/** the volume behind a set of automations: a sum when all are known; a lower bound (`partial`) when some are */
export function volumeOf(autos: readonly Automation[], flows: readonly Flow[]): { volume: CardVolume | null; unknownIds: string[]; flowMissing: boolean } {
  const known = autos.filter((a) => a.volume !== undefined && a.volume !== null);
  const unknownIds = autos.filter((a) => a.volume === undefined || a.volume === null).map((a) => a.id);
  if (known.length === 0) return { volume: null, unknownIds, flowMissing: false };
  const first = known[0]!.volume!;
  // different units or currencies cannot be summed: keep the first unit, the rest count as unknown
  const same = known.filter((a) => a.volume!.unit === first.unit && (a.volume!.currency ?? null) === (first.currency ?? null));
  for (const a of known) if (!same.includes(a)) unknownIds.push(a.id);
  const value = same.reduce((s, a) => s + a.volume!.value, 0);
  const from = same.map((a) => a.volume!.period.from).sort()[0]!;
  const to = same.map((a) => a.volume!.period.to).sort().reverse()[0]!;
  const flow = flows.find((f) => f.unit === first.unit && (f.currency ?? null) === (first.currency ?? null));
  const share = flow !== undefined && flow.value > 0 ? round3(value / flow.value) : null;
  const sample = same.some((a) => a.volume!.sample === true) || (flow?.sample ?? false);
  return {
    volume: {
      unit: first.unit, value, currency: first.currency ?? null, period: { from, to }, share_of_flow: share,
      source: same.length === 1 ? first.source : { system: first.source.system, ref: same.map((a) => a.volume!.source.ref).filter((r, i, xs) => xs.indexOf(r) === i).join('; ') },
      ...(sample ? { sample: true } : {}), ...(unknownIds.length > 0 ? { partial: true } : {}),
    },
    unknownIds, flowMissing: share === null,
  };
}

/** the worst (longest detection) precedent among the automations */
export function precedentOf(autos: readonly Automation[]): Precedent | null {
  const ps = autos.map((a) => a.precedent).filter((p): p is Precedent => p !== undefined);
  if (ps.length === 0) return null;
  return [...ps].sort((a, b) => b.detected_after_days - a.detected_after_days || (a.date < b.date ? -1 : 1))[0]!;
}

export function deriveSeverity(volume: CardVolume | null, precedent: Precedent | null, moneyNoRule: boolean, p: SeverityParams): { severity: Severity; basis: string } {
  const share = volume?.share_of_flow ?? null;
  const bound = volume?.partial === true ? tr(' (нижняя граница)', ' (a lower bound)') : '';
  if (share !== null && share >= p.S_high) return { severity: 'high', basis: `share_of_flow ${share}${bound} ≥ S_high ${p.S_high}` };
  if (precedent !== null && precedent.detected_after_days >= p.T_high) return { severity: 'high', basis: tr(`прецедент ${precedent.date}: обнаружили через ${precedent.detected_after_days} дн. ≥ T_high ${p.T_high}`, `precedent ${precedent.date}: detected after ${precedent.detected_after_days} days ≥ T_high ${p.T_high}`) };
  if (moneyNoRule) return { severity: 'high', basis: tr('через точку идут деньги без правила с числом (П12)', 'money passes the point without a rule with a number (principle 12)') };
  if (share !== null && share >= p.S_med) return { severity: 'medium', basis: `share_of_flow ${share}${bound} ≥ S_med ${p.S_med}` };
  if (precedent !== null) return { severity: 'medium', basis: tr(`прецедент ${precedent.date} (обнаружили через ${precedent.detected_after_days} дн.)`, `precedent ${precedent.date} (detected after ${precedent.detected_after_days} days)`) };
  if (share !== null && volume?.partial !== true) return { severity: 'low', basis: `share_of_flow ${share} < S_med ${p.S_med}` };
  if (share !== null) return { severity: 'unknown', basis: tr(`известна только нижняя граница доли потока (${pct(share)}): объём части автоматизаций неизвестен`, `only a lower bound of the share of flow is known (${pct(share)}): some automations have no known volume`) };
  if (volume !== null) return { severity: 'unknown', basis: tr(`объём через точку ${volume.value} известен, общий поток — нет; важность не угадывается`, `the volume through the point (${volume.value}) is known, the whole flow is not; severity is not guessed`) };
  return { severity: 'unknown', basis: tr('объём через точку неизвестен и прецедента нет; важность не угадывается', 'the volume through the point is unknown and there is no precedent; severity is not guessed') };
}
