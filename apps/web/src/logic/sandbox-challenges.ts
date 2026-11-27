/**
  * Builder challenges: fixed demand + prices + SLO + budget;
  * the player assembles a network from the builder's free primitives. The verdict comes ONLY
  * from DES (@ops/core): R=hiddenSeeds hidden replications with λ jitter (reusing
  * the HIDDEN semantics from logic/profiles.ts); seeds are deterministic and do NOT match
  * an ordinary builder run — the network cannot be fitted to the seeds.
 *
  * Anti-gaming (lessons "gameable ranking" / "oracle in the test"):
  *  - λ/cv of the source are locked by the challenge; the verdict is computed from the challenge's demand,
  *    NOT from the network's source (replacing λ in the network does not help);
  *  - serviceMean/serviceCv of stations must match the "process roles"
  *    from the narrative — otherwise the SLO is gamed via serviceMean→0;
  *  - every role must be covered by the flow (Σ visit ratios of the role ≥ 1) —
  *    a process stage cannot be dropped or bypassed with 0.001% of the flow;
  *  - the narrative's rework physics (defect return) is added BY THE ENGINE on submission —
  *    the player does not build the loop, but λ_eff grows and capacity must have headroom.
 */
import { simulate, hashSeed, type RunResult } from '@ops/core';
import {
  toNetworkCfg, validateSandbox, sourceRoute, SANDBOX_SINK,
  type SandboxNet, type SandboxStation,
} from './sandbox.js';
import type { JournalEntry } from '../db.js';

/* ───────────────────────── Types ───────────────────────── */

export interface ChallengeCosts {
  perStation: number;
  perServer: number;
  perBufferSlot: number;
}

/** A process "role" from the narrative: a station must match it exactly on (mean, cv). */
export interface ChallengeRole {
  label: string;
  mean: number;
  cv: number;
}

export interface SandboxChallenge {
  id: string;
  title: string;
    /** narrative of ≤6 lines ('\n' separator) — rendered to the player in full */
  narrative: string;
    /** FIXED — the player does NOT change the source (the UI locks it, the verdict forces it) */
  demand: { lambda: number; cv: number };
  costs: ChallengeCosts;
  sloP95: number;
    /** share of hidden replications with leadP95 ≤ sloP95 required to pass (0.9) */
  passRate: number;
  budget: number;
    /** number of hidden replications (100) */
  hiddenSeeds: number;
    /** λ jitter across replications (±10%) */
  lambdaJitter: number;
  hint?: string;
    /** principle tag for the journal/profile */
  principleTag: string;
    /** process roles: every station of the network must match one of them */
  roles: ChallengeRole[];
  /**
     * Defect physics from the narrative: on submission the engine splits EVERY edge into SINK:
     * (1−reworkP) → SINK, reworkP → back to the same station (rework).
     * The player does not build the loop — but λ_eff grows by a factor of 1/(1−reworkP).
   */
  reworkP?: number;
    /** starting network of the challenge (role-compatible; known to fail the verdict) */
  start: SandboxNet;
  /**
     * Servers per station — at most this many (a rule of the task, not of the engine). Default 16: the tasks were designed with
     * a cap of 16, and "even 16 are not enough" is their point; without the rule c2 would be solved by one station with 28 people.
   */
  maxServers?: number;
}

export interface ChallengeVerdict {
  passed: boolean;
    /** share of replications with leadP95 ≤ sloP95 */
  passRate: number;
  repsOk: number;
  R: number;
  cost: number;
  withinBudget: boolean;
  sloOk: boolean;
}

/* ───────────────────────── Run constants ───────────────────────── */

/**
  * Seed of the hidden challenge run: deterministic, equal neither to the builder's default seed
  * (42, which is also editable) nor to the trainer's HIDDEN (8 675 309) —
  * an ordinary run does not reveal the scoring replications.
 */
export const CHALLENGE_SEED = 73_939_133;
/** Default cap on servers in tasks (the engine supports up to 1000). */
export const CHALLENGE_MAX_SERVERS = 16;

/**
  * Challenge run window.
 *
  * ⚠ This is NOT the HIDDEN window of the trainer, although an earlier comment
  * claimed so. That was true only until HIDDEN was moved to
  * a long window (2 000/32 000): since then challenge submission and trainer submission
  * are computed on DIFFERENT windows.
  * The window is kept short DELIBERATELY: the challenge is calibrated on it (the thresholds of its
  * tasks were measured here), and changing it is separate work with recalibration, not
  * a one-line edit.
 */
export const CHALLENGE_RUN = { warmup: 1_000, horizon: 8_000 } as const;

/**
  * Event cap for a submission (R=100): above SANDBOX_EVENT_BUDGET because a submission
  * is chunked by replication (~λ·horizon·(1+Σv) ≈ tens of thousands of events per chunk —
  * the tab stays responsive), but an overall limit is still needed against minute-long runs.
 */
export const CHALLENGE_EVENT_BUDGET = 4_000_000;

/* ───────────────────────── Network cost ───────────────────────── */

/**
  * Network cost: Σ stations·perStation + Σ servers·perServer +
  * Σ inputCap·perBufferSlot. An infinite buffer (inputCap=undefined) has NO price
  * (task convention: ∞ cap = 0 buffer cost).
 */
export function networkCost(net: SandboxNet, costs: ChallengeCosts): number {
  let total = 0;
  for (const st of net.stations) {
    total += costs.perStation + st.servers * costs.perServer + (st.inputCap ?? 0) * costs.perBufferSlot;
  }
  return total;
}

/* ───────────────────────── Challenge validation ───────────────────────── */

const EPS = 1e-9;
/** an edge "exists" for graph traversal (like P_MIN in sandbox.ts) */
const P_MIN_EDGE = 1e-12;

function roleOf(ch: SandboxChallenge, st: SandboxStation): ChallengeRole | undefined {
  return ch.roles.find((r) => Math.abs(r.mean - st.serviceMean) < EPS && Math.abs(r.cv - st.serviceCv) < EPS);
}

/**
  * Whether SINK is reachable from the source entry if the stations in blocked are impassable.
  * Role coverage is a GRAPH criterion: "every SRC→SINK path
  * passes through a station of the role", i.e. removing the role's stations must cut off
  * SINK. The former criterion (Σ visitRatios of the role ≥ 0.999) was gamed with a self-loop:
  * SORT→{PROC .5, SINK .5}, PROC→{PROC .5, SINK .5} gives v(PROC)=1.0 while
  * 50% of jobs go to SINK bypassing "Processing".
 */
function sinkReachableAvoiding(net: SandboxNet, blocked: ReadonlySet<string>): boolean {
  const route = sourceRoute(net);
  const byId = new Map(net.stations.map((s) => [s.id, s] as const));
  const seen = new Set<string>();
  const stack = [route];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    if (cur === SANDBOX_SINK) return true;
    if (seen.has(cur) || blocked.has(cur)) continue;
    seen.add(cur);
    const st = byId.get(cur);
    if (!st) continue;
    for (const e of st.out) {
      if (e.prob > P_MIN_EDGE && !seen.has(e.to)) stack.push(e.to);
    }
  }
  return false;
}

/**
  * Mismatches between the network and the challenge (empty — ready to submit). Structural
  * validity (Σprob, reachability…) is checked by validateSandbox — only the
  * challenge-specific part is here. All requirements are rendered to the player in the UI.
 */
export function challengeIssues(net: SandboxNet, ch: SandboxChallenge): string[] {
  const out: string[] = [];
  if (Math.abs(net.source.lambda - ch.demand.lambda) > EPS || Math.abs(net.source.cv - ch.demand.cv) > EPS) {
    out.push(
      `источник залочен челленджем: λ=${ch.demand.lambda}, cv=${ch.demand.cv} (в сети λ=${net.source.lambda}, cv=${net.source.cv})`,
    );
  }
  const cap = ch.maxServers ?? CHALLENGE_MAX_SERVERS;
  for (const st of net.stations) {
    if (st.servers > cap) out.push(`станция ${st.id}: ${st.servers} исполнителей — в этой задаче не больше ${cap}`);
    if (roleOf(ch, st) === undefined) {
      out.push(
        `станция ${st.id} (τ=${st.serviceMean}, cv=${st.serviceCv}) не совпадает ни с одной ролью техпроцесса: ` +
          ch.roles.map((r) => `«${r.label}» τ=${r.mean}/cv=${r.cv}`).join(', '),
      );
    }
  }
    // role coverage: graph criterion (see sinkReachableAvoiding); Σ visitRatios
    // is NO longer the coverage criterion (a self-loop inflated v)
  for (const role of ch.roles) {
    const roleIds = new Set(net.stations.filter((st) => roleOf(ch, st) === role).map((s) => s.id));
    if (sinkReachableAvoiding(net, roleIds)) {
      out.push(
        `этап «${role.label}» не покрыт: его можно обойти — доля заявок пройдёт в SINK мимо (каждая заявка обязана пройти каждый этап)`,
      );
    }
  }
  return out;
}

/* ───────────────────────── Rework physics ───────────────────────── */

/**
  * Injects the defect physics (narrative): every edge → SINK with prob p is replaced by
  * {SINK: p·(1−rw)} + {same station: p·rw}. Pure function (the input is not mutated);
  * Σprob of the station is preserved. reworkP not set → the same network (the same object).
 */
export function applyChallengePhysics(net: SandboxNet, ch: SandboxChallenge): SandboxNet {
  const rw = ch.reworkP ?? 0;
  if (rw <= 0) return net;
  /*
     * The WHOLE network is copied and only station edges change. An earlier
     * version returned ONLY `{source, stations}` and rebuilt edges as `{to, prob}`, so a
     * submission was scored on a network the player had not built: `classes` and
     * `retry` were lost, and with them `forks`/`joins`/`transits`/`resources`/`rules`.
     * Measured on `c3-rework-margin` (same seed, the only difference being
     * the surviving classes): FAST served 3283 vs 1591, ρ 0.228 vs 0.111,
     * p95 2.941 vs 3.181 — and the verdict is decided by p95.
   *
     * The merge key is the pair
     * (target, who it is open to): "for urgent" and "for regular" have different routes
     * and must not be folded into one edge.
   */
  const key = (to: string, classes?: string[]): string =>
    `${to} ${classes === undefined ? '*' : [...classes].sort().join(',')}`;
  return {
    ...net,
    source: { ...net.source },
    stations: net.stations.map((st) => {
      const acc = new Map<string, { to: string; prob: number; classes?: string[] }>();
      const add = (to: string, prob: number, classes?: string[]): void => {
        const k = key(to, classes);
        const prev = acc.get(k);
        if (prev) prev.prob += prob;
        else acc.set(k, { to, prob, ...(classes !== undefined ? { classes: [...classes] } : {}) });
      };
      for (const e of st.out) {
        if (e.to === SANDBOX_SINK) {
          add(SANDBOX_SINK, e.prob * (1 - rw), e.classes);
            // the return for rework is available to the same classes the edge was available to
          add(st.id, e.prob * rw, e.classes);
        } else {
          add(e.to, e.prob, e.classes);
        }
      }
      return { ...st, out: [...acc.values()] };
    }),
  };
}

/* ───────────────────────── Hidden run ───────────────────────── */

/** Deterministic λ multiplier of replication r ∈ [1−j, 1+j] (simulate-task semantics). */
export function challengeJitterFactor(r: number, jitter: number): number {
  const frac = hashSeed(CHALLENGE_SEED, 'jitter', r) / 4294967296;
  return 1 + jitter * (2 * frac - 1);
}

/**
  * One hidden replication: rework physics + λ from the CHALLENGE's demand (not from the network —
  * replacing the source cannot game it) with jitter. Seeding is as in replicate:
  * simulate(cfg, {seed, replication: r}).
 */
export function challengeRep(net: SandboxNet, ch: SandboxChallenge, r: number): RunResult {
  const phys = applyChallengePhysics(net, ch);
  const lambda = ch.demand.lambda * challengeJitterFactor(r, ch.lambdaJitter);
  const rep: SandboxNet = { ...phys, source: { ...phys.source, lambda, cv: ch.demand.cv } };
  return simulate(toNetworkCfg(rep), {
    seed: CHALLENGE_SEED, replication: r, warmup: CHALLENGE_RUN.warmup, horizon: CHALLENGE_RUN.horizon,
  });
}

/**
  * Flow conservation law (against the DROP CHEAT): the minimal share of demand
  * a replication must RELEASE into SINK to count. inputCap=0
  * silently dropped jobs at the entry (lost ones do not reach leadTimes → the p95 of
  * the "survivors" is tiny), and all 4 challenges could be passed by cutting the flow:
  * c1 passRate=1.00 with 45% losses, c2 with 52%, c3 with 49%, c4 with 46% (R=100).
  * Threshold calibration on honest solutions (R=100): min TH/λ_r = 0.9695 (c2),
  * max dropped = 0 → 0.93 does not choke honest ones (margin ~4 pp), while cheats give
  * TH/λ_r ≈ 0.48–0.59 — far below the threshold.
 */
export const CHALLENGE_TH_MIN = 0.93;

/**
  * Whether replication r counts: SLO on p95 AND dropped=0 AND throughput ≥
  * CHALLENGE_TH_MIN·λ_r (λ_r — the demand of THIS replication with its jitter).
 */
export function challengeRepOk(rep: RunResult, ch: SandboxChallenge, r: number): boolean {
  const lambdaR = ch.demand.lambda * challengeJitterFactor(r, ch.lambdaJitter);
  return rep.leadP95 <= ch.sloP95 && rep.dropped === 0 && rep.throughput >= CHALLENGE_TH_MIN * lambdaR;
}

/**
  * Verdict from ready replications: passRate ≥ ch.passRate AND cost ≤ budget.
  * A replication counts ONLY with no lost jobs (challengeRepOk) — replications
  * come in the order r=0..R−1 (index = replication number for the λ jitter).
 */
export function challengeVerdictFromReps(net: SandboxNet, ch: SandboxChallenge, reps: RunResult[]): ChallengeVerdict {
  const repsOk = reps.filter((rep, r) => challengeRepOk(rep, ch, r)).length;
  const passRate = reps.length > 0 ? repsOk / reps.length : 0;
  const cost = networkCost(net, ch.costs);
  const withinBudget = cost <= ch.budget;
  const sloOk = passRate >= ch.passRate;
  return { passed: sloOk && withinBudget, passRate, repsOk, R: reps.length, cost, withinBudget, sloOk };
}

/**
  * Synchronous evaluation (tests/cross-checks): R defaults to hiddenSeeds; tests
  * may lower it (seeds 0..R−1 are a prefix of the full run, not a different sample).
 */
export function evaluateChallenge(net: SandboxNet, ch: SandboxChallenge, opts?: { R?: number }): ChallengeVerdict {
  const R = opts?.R ?? ch.hiddenSeeds;
  const reps: RunResult[] = [];
  for (let r = 0; r < R; r++) reps.push(challengeRep(net, ch, r));
  return challengeVerdictFromReps(net, ch, reps);
}

/* ───────────────────────── Journal ───────────────────────── */

/** Journal entry for a submission (the recordPool pattern from store.ts). Written via
  *  upsertJournalByTaskId (like the capstone): resubmissions do NOT multiply entries. */
export function challengeJournalEntry(ch: SandboxChallenge, v: ChallengeVerdict, ts: number): JournalEntry {
  return {
    taskId: `sandbox-${ch.id}`,
    tier: 1,
    principleTags: [ch.principleTag],
    journal: v.passed ? '🟢' : '🔴',
    passed: v.passed,
    cost: v.cost,
    passRate: v.passRate,
    fails: 0,
      // a challenge has NO diagnosis: v.passed must not be written here — it would distort
      // the diagnostics profile; a neutral true, as in the capstone
    diagnosisCorrect: true,
    ts,
    mode: 'sandbox-challenge',
  };
}

/* ───────────────────────── Starting network ───────────────────────── */

/** Deep copy of the challenge's starting network with the source forced from demand. */
export function challengeStartNet(ch: SandboxChallenge): SandboxNet {
  return {
    source: { lambda: ch.demand.lambda, cv: ch.demand.cv, ...(ch.start.source.route !== undefined ? { route: ch.start.source.route } : {}) },
    stations: ch.start.stations.map((s) => ({ ...s, out: s.out.map((e) => ({ ...e })) })),
  };
}

/* ───────────────────────── CURATED challenges ───────────────────────── */

export const CHALLENGES: SandboxChallenge[] = [
  {
    id: 'c1-tandem-cheap',
    title: 'Касса: уложись в SLO дёшево',
    narrative:
      'Одна касса (τ=1, cv=1) захлёбывается: клиенты ждут в разы дольше обещанного.\n' +
      'Обещание клиентам: 95-й перцентиль полного времени ≤ 6 минут.\n' +
      'Финдиректор даёт бюджет 250 — на него можно докупить мощность.\n' +
      'Собери минимально достаточную конфигурацию.',
    demand: { lambda: 0.8, cv: 1 },
    costs: { perStation: 100, perServer: 50, perBufferSlot: 2 },
    sloP95: 6,
    passRate: 0.9,
    budget: 250,
    hiddenSeeds: 100,
    lambdaJitter: 0.1,
    hint: 'ρ=0.8 на одном сервере — это Wq≈4τ по Кингману. Второй сервер роняет ρ до 0.4.',
    principleTag: 'vut',
    roles: [{ label: 'Касса', mean: 1, cv: 1 }],
    start: {
      source: { lambda: 0.8, cv: 1 },
      stations: [{ id: 'S1', label: 'Касса', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
    },
  },
  {
    id: 'c2-split-heavy',
    title: 'Тяжёлая обработка: одна линия не тянет',
    narrative:
      'Приём заявок быстрый («Сортировка», τ=0.5), а «Обработка» — тяжёлая: τ=25, cv=0.5.\n' +
      'На одной станции даже 16 серверов не спасают: λ·τ = 0.7·25 = 17.5 > 16 — физика против.\n' +
      'SLO: p95 полного времени ≤ 70. Бюджет 1000.\n' +
      'Раздели поток на параллельные линии обработки — и не переплати за серверы.',
    demand: { lambda: 0.7, cv: 1 },
    costs: { perStation: 100, perServer: 25, perBufferSlot: 1 },
    sloP95: 70,
    passRate: 0.9,
    budget: 1000,
    hiddenSeeds: 100,
    lambdaJitter: 0.1,
    hint: 'Сплит 50/50 после сортировки даёт каждой линии λ_eff=0.35: ρ = 0.35·25/c.',
    principleTag: 'toc',
    roles: [
      { label: 'Сортировка', mean: 0.5, cv: 1 },
      { label: 'Обработка', mean: 25, cv: 0.5 },
    ],
    start: {
      source: { lambda: 0.7, cv: 1 },
      stations: [
        { id: 'S1', label: 'Сортировка', serviceMean: 0.5, serviceCv: 1, servers: 1, out: [{ to: 'S2', prob: 1 }] },
        { id: 'S2', label: 'Обработка', serviceMean: 25, serviceCv: 0.5, servers: 16, out: [{ to: SANDBOX_SINK, prob: 1 }] },
      ],
    },
  },
  {
    id: 'c3-rework-margin',
    title: 'Возвраты: 20% брака на доработку',
    narrative:
      'Стенд контроля (τ=1, cv=1) выпускает изделия, но 20% выпуска возвращается\n' +
      'на доработку ТОЙ ЖЕ станцией — движок сам добавит петлю при сдаче.\n' +
      'Наивный расчёт «ρ = 0.72, влезаю в один сервер» здесь проваливается:\n' +
      'λ_eff = λ/(1−0.2) = 0.9. SLO: p95 ≤ 15. Бюджет 260.',
    demand: { lambda: 0.72, cv: 1 },
    costs: { perStation: 120, perServer: 60, perBufferSlot: 2 },
    sloP95: 15,
    passRate: 0.9,
    budget: 260,
    hiddenSeeds: 100,
    lambdaJitter: 0.1,
    hint: 'Little не прощает возвратов: считай мощность от λ_eff = λ/(1−p), а не от λ.',
    principleTag: 'little',
    roles: [{ label: 'Стенд', mean: 1, cv: 1 }],
    reworkP: 0.2,
    start: {
      source: { lambda: 0.72, cv: 1 },
      stations: [{ id: 'S1', label: 'Стенд', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
    },
  },
  {
    id: 'c4-tight-budget',
    title: 'Жёсткий бюджет: приёмка + выдача',
    narrative:
      'Две операции по легенде: «Приёмка» (τ=0.8, cv=1) и «Выдача» (τ=1.2, cv=0.8);\n' +
      'каждая заявка проходит обе. SLO: p95 полного времени ≤ 13.\n' +
      'Сервер стоит дорого (80), бюджет всего 450: конфигурации «с запасом»\n' +
      'в него НЕ влезают. Найди, куда сервер действительно нужен.',
    demand: { lambda: 0.75, cv: 1 },
    costs: { perStation: 100, perServer: 80, perBufferSlot: 2 },
    sloP95: 13,
    passRate: 0.9,
    budget: 450,
    hiddenSeeds: 100,
    lambdaJitter: 0.1,
    hint: 'ρ приёмки = 0.75·0.8 = 0.6, ρ выдачи = 0.75·1.2 = 0.9 — узкое место одно.',
    principleTag: 'toc',
    roles: [
      { label: 'Приёмка', mean: 0.8, cv: 1 },
      { label: 'Выдача', mean: 1.2, cv: 0.8 },
    ],
    start: {
      source: { lambda: 0.75, cv: 1 },
      stations: [
        { id: 'S1', label: 'Приёмка', serviceMean: 0.8, serviceCv: 1, servers: 1, out: [{ to: 'S2', prob: 1 }] },
        { id: 'S2', label: 'Выдача', serviceMean: 1.2, serviceCv: 0.8, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] },
      ],
    },
  },
];

/** Data invariant (for tests): the starting network is structurally valid and role-compatible. */
export function challengeDataIssues(ch: SandboxChallenge): string[] {
  const net = challengeStartNet(ch);
  return [
    ...validateSandbox(net).filter((i) => i.severity === 'error').map((i) => i.text),
    ...challengeIssues(net, ch),
  ];
}
