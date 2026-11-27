import { z } from 'zod';
import { PRINCIPLE_TAGS, SYLLABUS_TAGS, DOMAINS } from './constants.js';

/**
 * TaskDSL (design mode v1) + v2 extension points (mode, runBudget).
 * The topology is fixed; the decision variables are the number of servers and
 * the buffer capacity per station (a capacity ladder), with prices.
 * That makes the decision space discrete and solver-friendly.
 */

/**
 * RETRY ON AN EDGE and the dead-letter queue.
 *
 * Traversing the edge = a processing attempt. Exhausting the attempts sends the
 * unit to `dlq` — a VISIBLE loss, not a silent disappearance. The pause before
 * the next attempt is set by `backoffMean` (0 — no pause).
 *
 * Why tasks need it. The physics is in the engine and the reference is in
 * `@ops/analytic/retry`, yet there were ZERO training tasks on it: there was no
 * way to pose "delivery failed → retry → return". And the mistake here is
 * exactly the kind the trainer exists for: retries look like "free reliability"
 * until you work out that every attempt consumes capacity rather than creating it.
 */
export const RetrySchema = z
  .object({
    /** maximum traversals of the edge; on the next one the unit goes to dlq */
    maxAttempts: z.number().int().positive().max(20),
    /** mean pause before an attempt (0 = no pause) */
    backoffMean: z.number().nonnegative().default(0),
    /** where exhausted attempts go; the node appears in the network as a dead-letter queue */
    dlq: z.string().min(1),
  })
  .strict();

export const EdgeSchema = z
  .object({
    to: z.string().min(1),
    prob: z.number().min(0).max(1),
    /** Retry policy on this edge. Without the field — no retries. */
    retry: RetrySchema.optional(),
  })
  .strict();

/** Decision range for a station's servers. min==max → not editable. */
export const ServerDecisionSchema = z
  .object({
    min: z.number().int().positive(),
    max: z.number().int().positive().max(16), // upper bound — guards against an enumeration blow-up
    costPerServer: z.number().nonnegative(),
  })
  .strict()
  .refine((s) => s.max >= s.min, { message: 'servers.max ≥ min' });

/** Decision range for the buffer. Absent → buffer ∞ and not a decision. */
export const BufferDecisionSchema = z
  .object({
    min: z.number().int().nonnegative(),
    max: z.number().int().nonnegative().max(100),
    costPerUnit: z.number().nonnegative(),
  })
  .strict()
  .refine((b) => b.max >= b.min, { message: 'buffer.max ≥ min' });

export const TaskStationSchema = z
  .object({
    id: z.string().min(1),
    serviceMean: z.number().positive(),
    serviceCv: z.number().nonnegative().default(1),
    out: z.array(EdgeSchema).min(1),
    servers: ServerDecisionSchema,
    buffer: BufferDecisionSchema.optional(),
  })
  .strict();

/**
 * A DELAY NODE IN A TASK (transit, M/G/∞).
 *
 * Why a separate node kind rather than a station with many servers. A transit
 * has no queue and no capacity: as many units as entered travel at once.
 * Modelling it as a station means either inventing a number of servers (and
 * getting a queue where there is none) or setting "plenty" of them and
 * pretending it is the same thing. That mistake has been made before: delivery
 * was modelled as a station with a queue, and pass time grew with load although
 * a delivery leg does not depend on it.
 *
 * The physics is in the engine (`TransitCfg`) and in the constructor. The task
 * bank had no transits: `buildNetwork` knew three node kinds out of seven, and
 * the training loop could not pose a task where MOST of the cycle time is travel.
 *
 * A transit has no decision variables: it is part of the task statement, not a
 * lever. So neither `servers`, nor `buffer`, nor prices appear here.
 */
export const TaskTransitSchema = z
  .object({
    id: z.string().min(1),
    /** mean time in transit */
    meanTime: z.number().positive(),
    /** spread of the time in transit; the shape does not matter for the mean number "in transit" (M/G/∞), but it does for p95 */
    cv: z.number().nonnegative().default(1),
    out: z.array(EdgeSchema).min(1),
  })
  .strict();

/**
 * FORK AND JOIN in a task.
 *
 * A request is split into branches, the branches run in parallel, and then the
 * unit waits for the SLOWEST of them. This is neither "two stations in a row"
 * nor a probabilistic split: the join time is the maximum over the branches,
 * not the sum and not the mean, which is exactly why "we sped up one branch"
 * often gives nothing.
 *
 * `require` — how many branches are enough (m of k). Without it all are awaited.
 */
export const TaskForkSchema = z
  .object({
    id: z.string().min(1),
    /** branch nodes: each receives its own copy of the request */
    branches: z.array(z.string().min(1)).min(2),
  })
  .strict();

export const TaskJoinSchema = z
  .object({
    id: z.string().min(1),
    /** how many branches are enough for the join; without the field — all */
    require: z.number().int().positive().optional(),
    out: z.array(EdgeSchema).min(1),
  })
  .strict();

export const TaskSourceSchema = z
  .object({ id: z.string().min(1), route: z.string().min(1) })
  .strict();

export const FrontierPointSchema = z
  .object({ cost: z.number().nonnegative(), p95: z.number().nonnegative() })
  .strict();

/** Stationary demand (v1/v2): constant λ, known CV. */
export const StationaryDemandSchema = z
  .object({ lambda: z.number().positive(), cv: z.number().nonnegative() })
  .strict();

/**
 * v3 HOOK (reserved — TaskDSL does not use it yet).
 * Non-stationary demand: piecewise-constant λ, trend, weekly seasonality + sinusoid,
 * spikes (marketing events). The truth is always known to the engine (an LLM does not compute).
 * NOT USED YET: TaskDSL.demand stays StationaryDemand until demand becomes
 * z.union([Stationary, DemandSpec]) + a resolver (otherwise a ripple across 9 places
 * that read demand.lambda for a branch with no behaviour — premature).
 */
export const DemandSpecSchema = z
  .object({
    kind: z.literal('spec'),
    /** piecewise-constant λ: [{ from, lambda }] */
    segments: z.array(z.object({ from: z.number().nonnegative(), lambda: z.number().positive() }).strict()).optional(),
    /** linear trend λ(t) = base + slope·t */
    trend: z.object({ base: z.number().positive(), slope: z.number() }).strict().optional(),
    /** seasonality: weekly profile (multipliers) + sinusoid */
    seasonal: z.object({
      weekly: z.array(z.number().nonnegative()).optional(),
      sinAmp: z.number().nonnegative().optional(),
      sinPeriod: z.number().positive().optional(),
    }).strict().optional(),
    /** spike events: [{ at, magnitude, label }] */
    spikes: z.array(z.object({ at: z.number().nonnegative(), magnitude: z.number(), label: z.string() }).strict()).optional(),
    cv: z.number().nonnegative().default(1),
  })
  .strict();

export type DemandSpec = z.infer<typeof DemandSpecSchema>;

export const TaskDSL = z
  .object({
    id: z.string().min(1),
    tier: z.union([z.literal(1), z.literal(2)]),
    title: z.string().min(1),
    domain: z.enum(DOMAINS),
    narrative: z.string(), // ≤6 lines — checked separately (validate)
    source: TaskSourceSchema,
    stations: z.array(TaskStationSchema).min(1),
    /**
     * Delay nodes (transits). Without the field the task is as before, bit for
     * bit: no existing run shifts.
     */
    transits: z.array(TaskTransitSchema).optional(),
    /** Fork and join. Without the fields the task is as before. */
    forks: z.array(TaskForkSchema).optional(),
    joins: z.array(TaskJoinSchema).optional(),
    // Planned: demand → z.union([StationaryDemandSchema, DemandSpecSchema]) + a resolver.
    // Stationary for now (non-stationary demand has no behaviour here yet).
    demand: StationaryDemandSchema,
    slo: z
      .object({
        p95LeadTime: z.number().positive(),
        passRate: z.number().min(0).max(1).default(0.9),
        /**
         * ALLOWED LOSS SHARE.
         *
         * p95 is computed over SURVIVORS. While there were no losses that meant
         * nothing; with the dead-letter queue it became a lever: the less capacity,
         * the more requests drop out and the SHORTER the p95 of the rest. Measured:
         * the solver called best a configuration that threw away 34.5 % of demand — it
         * was half the cost, and p95 differed by 7 %.
         *
         * A lost request did not meet the SLO. Hence the default is ZERO: if losing is
         * acceptable, the author must say how much — it is a decision, not a side
         * effect. For tasks without a DLQ the field changes nothing.
         */
        maxLossRate: z.number().min(0).max(1).default(0),
      })
      .strict(),
    budget: z.number().positive(),
    hidden: z
      .object({
        seeds: z.number().int().positive().default(100),
        lambdaJitter: z.number().min(0).default(0.1),
      })
      .strict()
      .default({ seeds: 100, lambdaJitter: 0.1 }),
    principleTags: z.array(z.enum(PRINCIPLE_TAGS)).min(1),
    syllabusTags: z.array(z.enum(SYLLABUS_TAGS)).optional(),
    frontier: z.array(FrontierPointSchema).default([]),
    solutionExists: z.boolean().default(true),
    // v2 extension points (defaults keep v1 compatibility):
    mode: z.enum(['design', 'predict', 'estimate']).default('design'),
    runBudget: z.number().int().positive().optional(),
    /** predict mode: the focus station of the worksheet for ρ/Wq (CT/L/p95 are system-wide).
     *  Absent → the estimated bottleneck is used. */
    predictStationId: z.string().optional(),
    // ── v3 HOOKS (reserved) ─────────────────────────────────────────────────
    /** M-level of uncertainty in the task statement: M1 everything given … M5 multi-stage. */
    mLevel: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4), z.literal(5)]).optional(),
    /** capstone case (multi-day M5). */
    capstone: z.boolean().optional(),
  })
  .strict();

export type Task = z.infer<typeof TaskDSL>;
export type TaskStation = z.infer<typeof TaskStationSchema>;
export type TaskTransit = z.infer<typeof TaskTransitSchema>;
export type TaskFork = z.infer<typeof TaskForkSchema>;
export type TaskJoin = z.infer<typeof TaskJoinSchema>;
export type Edge = z.infer<typeof EdgeSchema>;

/** The player's/solver's decision: number of servers and buffer capacity per station. */
export interface Config {
  servers: Record<string, number>;
  buffer: Record<string, number>;
}
