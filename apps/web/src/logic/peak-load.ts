/**
 * Load AT THE PEAK of a profile λ(t) — what the mean does not show.
 *
 * Why a separate module. The profile panel first claimed one number ("p95
 * differs 3.7–6.8 times") as the result for any network. A live measurement in
 * the browser gave ×120.5 (15.5 → 1867.7 at unchanged λ̄=0.8), so the on-screen
 * text was false. The cause is not noise: the default peak ×2.5 at ρ=0.79 takes
 * the peak load to 1.98, i.e. THERE IS NOT ENOUGH CAPACITY AT THE PEAK. Then p95
 * is determined by the peak duration (how much had time to pile up), not by the
 * properties of the system — a different diagnosis, not a "stronger" version of the same one.
 *
 * So the regime is computed, not declared: ρ_peak < 1 → "the mean hides the
 * peak", ρ_peak ≥ 1 → "overload at the peak, look at the peak duration".
 *
 * Routing linearity: if the source rate is multiplied by k, the flow through
 * every station is multiplied by k too (visitRatios do not depend on λ).
 * So the peak load can be obtained by scaling the stationary one, without
 * solving the flow equations again.
 */
import type { RateProfile } from '@ops/core';
import { effectiveLambda, hasClassRoutes, type SandboxNet } from './sandbox.js';

export type PeakRegime = 'within' | 'over';

export interface PeakLoad {
  /** mean rate of the profile (the one the analytics is computed for) */
  mean: number;
  /** maximum rate of the profile */
  peak: number;
  /** peak / mean — how many times the peak exceeds the mean */
  ratio: number;
  /** maximum load across stations AT THE PEAK */
  peakRho: number;
  /** the station that saturates first */
  bottleneck: string | null;
  /** the same station in the stationary regime — for the "the mean is calm" contrast */
  meanRho: number;
  /**
   * within — capacity suffices at the peak, the effect is in the tail;
   * over — ρ ≥ 1 at the peak, the queue does not stabilize during the peak.
   */
  regime: PeakRegime;
  /**
   * Why the peak diagnosis is NOT COMPUTED. When set, the numbers above are
   * meaningless and must not be shown.
   */
  unavailable?: string;
}

/** Mean rate of the profile: by area for steps, base for a sine. */
export function profileMean(p: RateProfile): number {
  if (p.kind === 'sinusoid') return p.base;
  let prev = 0;
  let area = 0;
  for (const st of p.steps) {
    area += st.rate * (st.until - prev);
    prev = st.until;
  }
  return prev > 0 ? area / prev : 0;
}

/** Maximum rate of the profile. */
export function profilePeak(p: RateProfile): number {
  if (p.kind === 'sinusoid') return p.base + Math.abs(p.amp);
  return p.steps.reduce((m, st) => Math.max(m, st.rate), 0);
}

/**
 * Peak diagnosis for a specific network.
 *
 * Stationary station λ values are taken at net.source.lambda, then scaled by
 * peak/λ_field. If the λ field has diverged from the profile mean, the scale is
 * still taken from the field — it is what feeds the analytic overlay, and the
 * panel complains about the divergence separately.
 */
export function peakLoad(net: SandboxNet, profile: RateProfile): PeakLoad {
  const mean = profileMean(profile);
  const peak = profilePeak(profile);
  const base = net.source.lambda;
  const scale = base > 0 ? peak / base : 0;

  const lam = effectiveLambda(net);
  let peakRho = 0;
  let meanRho = 0;
  let bottleneck: string | null = null;
  for (const st of net.stations) {
    const r = ((lam[st.id] ?? 0) * st.serviceMean) / st.servers;
    if (r * scale > peakRho) {
      peakRho = r * scale;
      meanRho = r;
      bottleneck = st.id;
    }
  }

  return {
    mean,
    peak,
    ratio: mean > 0 ? peak / mean : 0,
    peakRho,
    bottleneck,
    meanRho,
    regime: peakRho >= 1 ? 'over' : 'within',
    /**
     * The panel computes ρ from `effectiveLambda`, which solves the flow
     * equations by `prob` and does not know that an edge is closed by class.
     * Measured: the panel named FAST as the bottleneck (ρ 0.99, "the flow can
     * be raised up to ×1.01"), while the measurement gives FAST ρ=0.10,
     * SLOW ρ=0.90 — the bottleneck is a DIFFERENT one and the headroom is three times larger.
     *
     * A verdict with the wrong bottleneck is worse than no verdict: the person
     * goes to debottleneck the wrong node.
     */
    ...(hasClassRoutes(net)
      ? {
        unavailable:
          'В сети есть рёбра, закрытые по классу заявки: уравнения потока делят поток по `prob` и '
          + 'не знают, что часть заявок этим путём не идёт. Узкое место и запас были бы названы '
          + 'НЕВЕРНО. Судить по замеру DES с профилем и без него.',
      }
      : {}),
  };
}

/**
 * The peak multiple at which the bottleneck reaches ρ = 1.
 * This is "how much more we can take" — a number that can be shown to the business.
 */
export function peakHeadroom(net: SandboxNet): number {
  const lam = effectiveLambda(net);
  let worst = 0;
  for (const st of net.stations) {
    worst = Math.max(worst, ((lam[st.id] ?? 0) * st.serviceMean) / st.servers);
  }
  return worst > 0 ? 1 / worst : Infinity;
}
