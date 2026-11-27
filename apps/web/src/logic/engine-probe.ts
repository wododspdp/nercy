/**
 * validate ⊇ run refusals. The engine checks some combinations only at the start of a run (`simulate`: preemption +
 * shared resources, "finish the queue" for a pool, preemption for a pool, a resource without `needs` …) —
 * `validateSandbox` and the linter did not know about them, and `ops validate` said ok where `ops run` refused.
 *
 * There is one mechanism, not a copy of the rules: the same engine network (`toNetworkCfg`), the same telemetry as
 * the ▶ button / `ops run` (`sandbox-store.ts` run: wait causes, time by class, planned breakdowns), and `simulate`
 * itself on a short window. Engine checks are "loud and at the start", so a window of one time unit passes all of
 * them; whatever the engine rejects comes back here as the text of its own exception. It is cheap: the events of
 * one time unit. A model refusal happens only at the start (before the first event, independent of the seed); a
 * crash in the course of the short run is a warning (it may pass on another seed).
 *
 * Not checked here (depends on run flags, not on the model): the event budget and the window (`--horizon`, `--R`).
 */
import { simulate, usesPool, ProbeLimitError } from '@ops/core';
import { sandboxTelemetryPlan, toNetworkCfg, type SandboxNet } from './sandbox.js';

/** probe window (model time units): start — before the first event; short run — in its course */
export const PROBE_START = 1e-6;
export const PROBE_HORIZON = 1;
/**
 * Probe limit. `maxEvents` is deterministic (the same on any machine); `maxMs` is an emergency stop only, for a
 * hang inside an event handler. Limit hit — `{ limit }`, an honest "the probe did not finish", not a refusal.
 */
export const PROBE_LIMIT = { maxEvents: 200_000, maxMs: 30_000 };

export type EngineProbe = { error: string } | { late: string } | { limit: string } | null;

/**
 * Engine probe: `{ error }` — the engine rejects the network AT THE START (checks before the first event; independent
 * of the seed) — a model refusal; `{ late }` — the engine crashed in the course of the short run [0, 1] on seed 1
 * (seed-dependent — a warning, not a refusal); `{ limit }` — the probe did not fit the limit; null — the engine
 * accepts the network.
 */
export function engineProbe(net: SandboxNet, limit: { maxEvents: number; maxMs: number } = PROBE_LIMIT): EngineProbe {
  let cfg: ReturnType<typeof toNetworkCfg>;
  let telemetry: { bucket: number; waitCause: true; leadByClass: true; byClass?: true; byResource?: true };
  try {
    cfg = toNetworkCfg(net);
    // the same series breakdowns the run requests (`sandbox-store.ts` run): the engine rejects an extra flag — so does the probe
    const plan = sandboxTelemetryPlan(net);
    if ('error' in plan) return { error: plan.error };
    const cutByClass = plan.byClass && ((cfg.nodes.find((n) => n.kind === 'source') as { classes?: unknown[] } | undefined)?.classes?.length ?? 0) > 0;
    const cutByResource = plan.byResource && usesPool(cfg);
    telemetry = { bucket: 1, waitCause: true, leadByClass: true, ...(cutByClass ? { byClass: true as const } : {}), ...(cutByResource ? { byResource: true as const } : {}) };
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
  const go = (h: number): void => {
    simulate(cfg, { seed: 1, replication: 0, warmup: 0, horizon: h, probeLimit: limit, telemetry: { ...telemetry, bucket: h } });
  };
  try { go(PROBE_START); } catch (e) {
    if (e instanceof ProbeLimitError) return { limit: e.message };
    return { error: e instanceof Error ? e.message : String(e) };
  }
  try { go(PROBE_HORIZON); } catch (e) {
    if (e instanceof ProbeLimitError) return { limit: e.message };
    return { late: e instanceof Error ? e.message : String(e) };
  }
  return null;
}

/** Only a model refusal at the start (the engine's text); otherwise null. */
export function engineStartProblem(net: SandboxNet): string | null {
  const p = engineProbe(net);
  return p !== null && 'error' in p ? p.error : null;
}
