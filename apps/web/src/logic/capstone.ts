/**
 * Capstone (the final). One reference case, "cross-border logistics": a chain of
 * 5 sub-episodes on top of existing mechanics; the truth is always the engine.
 *   1. forensics — reconcile the operations dashboard (Little's law/WIP do not agree → a lying metric).
 *   2. m3        — from the log, place servers on the bottleneck to meet the SLO.
 *   3. forecast  — forecast demand (beat the naive baseline).
 *   4. m5        — a multi-stage capacity plan for a seasonal peak (hiring lag).
 *   5. defense   — forensics of your own plan (spot-the-error) + a hidden shock.
 * ADHD-friendly: sub-episodes are short, with a checkpoint + autosave after each and resume from any.
 */
import type { NetworkCfg } from '@ops/core';
import type { M3Task, M3Scene } from './m3.js';
import type { M5Task } from './m5.js';
import type { FTask } from './f-mode.js';

export const CAPSTONE_ID = 'xborder';

export type CapStageKind = 'forensics' | 'm3' | 'forecast' | 'm5' | 'defense';
export interface CapStageDef {
  id: string;
  kind: CapStageKind;
  title: string;
  brief: string;
  /** time estimate for the sub-episode (kept ≤90 min). */
  est: string;
  /** M-level of the sub-episode (for the profile matrix). */
  mLevel: 1 | 2 | 3 | 4 | 5;
  /** deterministic scenario seed (where the mechanic is seed-generated). */
  seed?: number;
}

export const CAPSTONE_STAGES: CapStageDef[] = [
  { id: 'x1-forensics', kind: 'forensics', title: '1 · Аудит дашборда', mLevel: 2, est: '~20 мин', seed: 90210,
    brief: 'Диспетчерский дашборд коридора не сходится: L≠λ·W или WIP≠TH·CT. Ровно одна метрика врёт — найди её, прежде чем доверять цифрам.' },
  { id: 'x2-m3', kind: 'm3', title: '2 · Модель по логу', mLevel: 3, est: '~40 мин',
    brief: 'По логу наблюдений определи узкое место коридора и поставь столько серверов на каждую СТАНЦИЮ, чтобы держать SLO p95. Плечо доставки — дорога: серверов у неё нет, время в пути она добавляет, очередь — нет. Проверка — на ИСТИННОЙ сети (скрыта).' },
  { id: 'x3-forecast', kind: 'forecast', title: '3 · Прогноз спроса', mLevel: 4, est: '~30 мин',
    brief: 'Спрогнозируй недельный спрос на коридор (точка + интервал). Побей сезонный наивный бейслайн по pinball.' },
  { id: 'x4-m5', kind: 'm5', title: '4 · План мощности', mLevel: 5, est: '~60 мин',
    brief: 'Свёрстай многоэтапный план найма/увольнения под сезонный пик. Учти лаг найма: мощность приходит не сразу. Держи SLO на всех этапах (стоимость — справочно, сравнение с солвером).' },
  { id: 'x5-defense', kind: 'defense', title: '5 · Защита плана', mLevel: 5, est: '~30 мин', seed: 71755,
    brief: 'Ревью собственного плана: в расчётной ведомости аналитика один шаг сломан — найди его. Затем — устоит ли план под hidden-шоком спроса.' },
];

// ── reference case: networks/tasks of the sub-episodes (deterministic) ──────────────
const EXP = (mean: number) => ({ kind: 'exponential' as const, mean });

/** Mean travel time on the delivery leg (time units). Observable by the player —
 *  declared in the stage legend, because a transit is by definition absent from the station log. */
export const XBORDER_DELIVERY_TIME = 3.0;

/**
 * Cross-border corridor: intake → customs (the ONLY bottleneck) → DELIVERY LEG.
 *
 * ⚠ The delivery leg is a TRANSIT (`kind:'transit'`, M/G/∞), not a station.
 * Modelling it as a station teaches exactly the wrong lesson: a truck on the
 * road has no server that is busy — overtaking is free and no queue forms. The
 * cost of the substitution is measured on this very network (see
 * capstone.test.ts, "Ф53: дорога ≠ станция"): the same leg of 3.0 as a station
 * gives ρ→1, Lq≈14 983 and p95≈29 960 against p95≈13.8 as a transit — a factor
 * of 2 169.
 *
 * Physics: intake is fast (τ=0.6, ρ≈0.54 with 1 server) — it copes. Customs is
 * slow (τ=1.8, ρ→1 with 1 server) — the bottleneck, needing ≥3 servers for the
 * SLO. The transit is LONGER than both (E[S]=3.0) and takes most of the lead
 * time — which is exactly why the rumour "delivery is the slow part" sounds
 * plausible. But a transit has no servers: there are steadily λ·E[S] =
 * 0.9·3.0 = 2.7 trucks on the road and none in a queue. The only lever is
 * customs.
 */
const XBORDER_NET: NetworkCfg = {
  nodes: [
    { id: 'SRC', kind: 'source', interarrival: EXP(1 / 0.9), route: 'INTAKE' },
    { id: 'INTAKE', kind: 'station', servers: 1, service: EXP(0.6), out: [{ to: 'CUSTOMS', prob: 1 }] },
    { id: 'CUSTOMS', kind: 'station', servers: 1, service: EXP(1.8), out: [{ to: 'DELIVERY', prob: 1 }] }, // the bottleneck
    // A TRANSIT, not a station: no queue, no servers, "hire more delivery" is not a lever.
    { id: 'DELIVERY', kind: 'transit', time: EXP(XBORDER_DELIVERY_TIME), out: [{ to: 'SINK', prob: 1 }] },
    { id: 'SINK', kind: 'sink' },
  ],
};

/**
 * The stage SLO comes from a MEASUREMENT on this physics (scoreM3Design, seed
 * 8 675 309, R=40):
 *   {INTAKE:1, CUSTOMS:2} → p95 = 20.813 (fail, +22 % above the threshold)
 *   {INTAKE:1, CUSTOMS:3} → p95 = 13.816 (pass, −19 % below the threshold)
 * The threshold 17 separates these two outcomes with a two-sided margin of
 * ≈20 %. A threshold of 12 would be unreachable: the transit adds +3 to the
 * lead time, and even {1,4} gives 13.356 > 12 — the stage would be impassable
 * under any decision.
 */
export const CAP_M3_SLO = 17;

/**
 * SCENES OF THE "MODEL FROM THE LOG" STAGE.
 *
 * With a single scene the oracle here was the cheapest in the whole capstone,
 * and NOT because of the seed: servers cost nothing, so "nine for everyone"
 * met the SLO on the first click. The cure is a pair: a post BUDGET
 * (`maxServers`) + changing data.
 *
 * Each scene changes the mean service of the posts, and the right answer MOVES.
 * Measured (scoreM3Design, R=40, warmup 3 000, horizon 50 000, seed 8 675 309;
 * λ=0.9, transit E[S]=3.0, SLO 17) — all six layouts of budget 4, exactly one PASS:
 *   [0.6 / 1.8] {1,1}=18 213 {1,2}=20.81 {2,1}=18 213 {1,3}=13.82✅ {3,1}=18 213 {2,2}=19.98
 *   [1.8 / 0.6] {1,1}=18 203 {1,2}=18 202 {2,1}=20.85 {1,3}=18 202 {3,1}=13.81✅ {2,2}=20.05
 *   [1.2 / 1.2] {1,1}=3 680  {1,2}=3 472  {2,1}=3 439 {1,3}=3 471  {3,1}=3 439  {2,2}=13.52✅
 * So the answer per scene is {1,3} → {3,1} → {2,2}. Neither "always customs"
 * nor "always split evenly" passes twice in a row — adjacent scenes never repeat.
 */
export const CAP_M3_SCENES: readonly M3Scene[] = [
  { service: { INTAKE: 0.6, CUSTOMS: 1.8 }, maxServers: 4 },
  { service: { INTAKE: 1.8, CUSTOMS: 0.6 }, maxServers: 4 },
  { service: { INTAKE: 1.2, CUSTOMS: 1.2 }, maxServers: 4 },
];

export const CAP_M3_TASK: M3Task = {
  id: 'cap-m3-xborder',
  maxServers: CAP_M3_SCENES[0]!.maxServers,
  scenes: CAP_M3_SCENES,
  title: 'Коридор: модель по логу',
  narrative:
    'Лог наблюдений по ДВУМ станциям коридора: приём (INTAKE) → таможенное оформление (CUSTOMS).\n'
    + `После таможни — ПЛЕЧО ДОСТАВКИ: это дорога, а не пост. Среднее время в пути ${XBORDER_DELIVERY_TIME.toFixed(1)} ед. времени (по путевым листам); машины едут параллельно, обгон свободен, приборов нет — очередь на дороге не копится, и в логе станций её поэтому нет.\n`
    + 'Легенда грязная: «таможня быстрая, тормозит доставка». Плечо действительно самый ДОЛГИЙ шаг — но нанять на дорогу второй сервер нельзя: она не станция. Считай, кто из ПОСТОВ захлёбывается, и помни, что дорога уже съела часть бюджета SLO.',
  lambda: 0.9,
  demandCv: 1,
  slo: CAP_M3_SLO,
  trueNet: XBORDER_NET,
  redHerring:
    'Слух «тормозит доставка» опирается на правду: плечо (3.0) дольше и приёма (0.6), и таможни (1.8), '
    + 'и даёт бо́льшую часть времени прохода. Но дорога — M/G/∞: в пути стабильно λ·E[S] = 2.7 машины, очереди ноль, '
    + 'мощность добавить некуда. Единственное узкое место — таможня (нужно ≥3 сервера).',
};

export const CAP_F_TASK: FTask = {
  id: 'cap-f-xborder',
  title: 'Коридор: недельный спрос',
  narrative: 'Спрос на коридор: недельный профиль + АНОНСИРОВАН пик на 4-й день горизонта (промо-волна, +45).\nСезонный наивный бейслайн пик НЕ знает — а ты знаешь. Учти надбавку на 4-й день (точка) и держи разумный интервал → побьёшь бейслайн по pinball.',
  spec: {
    kind: 'spec', trend: { base: 40, slope: 0.3 },
    seasonal: { weekly: [1.1, 1.15, 1.1, 1.05, 1.0, 0.7, 0.6] },
    spikes: [{ at: 38, magnitude: 45, label: 'промо-волна' }], cv: 1, // at=38, trainLen=35 → horizon idx 3 = day 4
  },
  trainLen: 35, horizon: 7, period: 7, seed: 5150,
};

/**
 * SCENES OF THE "CAPACITY PLAN" STAGE: the demand profile by stage. The peak
 * moves, so the hiring moment moves too (lag of 1 stage) — a memorised plan
 * breaks on the next scene. All four are SOLVABLE (solver feasible — locked by
 * a test). Measured solver costs: 96 / 96 / 96 / 109 against 221 for "hire the
 * maximum".
 */
export const CAP_M5_SCENES: readonly (readonly number[])[] = [
  [2.0, 3.2, 4.5, 3.0],
  [2.0, 4.5, 3.2, 3.0],
  [2.5, 3.0, 3.6, 4.5],
  [2.2, 2.8, 4.8, 3.4],
];

/** Tolerance on the solver plan's cost: 15 % (measurement — see CAP_M5_SCENES). */
export const CAP_M5_COST_SLACK = 0.15;

export const CAP_M5_TASK: M5Task = {
  id: 'cap-m5-xborder',
  title: 'Коридор: план мощности под пик',
  narrative: 'Сезонный пик: спрос растёт 4 этапа. Найм даёт мощность с лагом 1 этап. Держи SLO, НЕ выходя за бюджет стоимости (лишняя мощность его съедает).',
  stages: [
    { lambda: 2.0, slo: 12 },
    { lambda: 3.2, slo: 12 },
    { lambda: 4.5, slo: 12 },
    { lambda: 3.0, slo: 12 },
  ],
  serviceMean: 1.0,
  hireLag: 1,
  hireCost: 8,
  initialCapacity: 3,
  maxHirePerStage: 3,
  flex: { costPerStage: 5, maxCapacity: 8 },
  costSlack: CAP_M5_COST_SLACK,
  scenes: CAP_M5_SCENES,
};

// ── the hidden shock of the defense stage: rotates with the scene ───────────────────────────
/**
 * 🔴 THE SHOCK ANSWER MUST ROTATE. If the defense sheet changes with the scene
 * but the shock is derived from a fixed `m5Task` and one hard-coded pair
 * (stage, factor), the boolean answer is THE SAME on every scene and the
 * player solves half of the task from memory. So each scene has its own demand
 * profile AND shock, and the outcomes ALTERNATE (measured with runTrajectory
 * on the solver's no-shock plan):
 *   scene 0 · λ=[2,3.2,4.5,3]   · stage 2 ×1.4 → FAILED
 *   scene 1 · λ=[2,4.5,3.2,3]   · stage 1 ×1.3 → HELD
 *   scene 2 · λ=[2.5,3,3.6,4.5] · stage 3 ×1.4 → FAILED
 *   scene 3 · λ=[2.2,2.8,4.8,3.4] · stage 2 ×1.3 → HELD
 * Alternation matters more than "more variants": adjacent scenes have DIFFERENT
 * answers, so someone who always presses the same button NEVER builds a
 * streak, rather than "rarely".
 */
export interface CapShock { stageIdx: number; factor: number; }

export const CAP_SHOCKS: readonly CapShock[] = [
  { stageIdx: 1, factor: 1.4 },
  { stageIdx: 0, factor: 1.3 },
  { stageIdx: 2, factor: 1.4 },
  { stageIdx: 1, factor: 1.3 },
];

/** The shock of scene #n (cyclic). */
export function capShock(shocks: readonly CapShock[], scene: number): CapShock {
  const n = shocks.length;
  return shocks[((scene % n) + n) % n]!;
}

/** The shock question — with THIS scene's NUMBERS (otherwise the screen would lie about a fixed shock). */
export function shockQuestion(shock: CapShock): string {
  const pct = Math.round((shock.factor - 1) * 100);
  return `b) Hidden-шок: спрос на ${shock.stageIdx + 1}-м этапе внезапно +${pct} %. Оптимальный план (без шока) устоит по SLO?`;
}

// ── progress / resume (pure logic; generic over the list of sub-episodes) ─────────
// The second case ("Clinic") passes ITS OWN stages/caseId; the defaults keep the
// first case's behaviour (backward compatibility of Dexie records and tests).
export interface CapStageState { done: boolean; pass: boolean; ts: number; }
export interface CapProgress {
  caseId: string;
  /** index of the current (first not yet passed) sub-episode. */
  current: number;
  stages: Record<string, CapStageState>;
  /**
   * 🔴 ATTEMPT STATE IS PART OF PROGRESS, NOT SCREEN STATE. If the attempt
   * counter lives in the sub-episode's `useState` and only `stages` goes to
   * storage, then F5 or switching to a neighbouring sub-episode returns
   * `attempts=0`, i.e. SCENE 0 — and the whole "an attempt costs a scene"
   * mechanic is bypassed by a reload. Measured on the dashboard stage: a bot that
   * computes nothing but remembers its tries cleared the stage in 16 attempts
   * honestly and in 14 with reloads; the hole affected ALL SIX stages of both
   * cases.
   *
   * The field is optional ON PURPOSE: older Dexie records do not contain it and
   * are read as "no sessions" (see `stageSession`), and the schema needs no
   * versioning — Dexie stores a non-indexed field in the same record.
   */
  sessions?: Record<string, StageSession>;
}

export function initialProgress(caseId: string = CAPSTONE_ID): CapProgress {
  return { caseId, current: 0, stages: {}, sessions: {} };
}

/** A sub-episode is available if all previous ones are PASSED (done && pass). The first one always is. */
export function isStageUnlocked(progress: CapProgress, index: number, stages: CapStageDef[] = CAPSTONE_STAGES): boolean {
  if (index <= 0) return true;
  for (let i = 0; i < index; i++) {
    const st = progress.stages[stages[i]!.id];
    if (!st || !st.done || !st.pass) return false;
  }
  return true;
}

/**
 * Marks a sub-episode as passed/failed; moves current to the first not yet passed.
 * `session` is the sub-episode's ATTEMPT state: it goes to storage THE SAME WAY
 * as `stages` (otherwise the scene counter would die with the component, see
 * CapProgress). If not given, already stored sessions are kept as is.
 */
export function advanceProgress(progress: CapProgress, stageId: string, pass: boolean, ts: number, defs: CapStageDef[] = CAPSTONE_STAGES, session?: StageSession): CapProgress {
  const stages = { ...progress.stages, [stageId]: { done: true, pass, ts } };
  let current = 0;
  while (current < defs.length) {
    const st = stages[defs[current]!.id];
    if (st && st.done && st.pass) current++;
    else break;
  }
  const sessions = session === undefined
    ? { ...(progress.sessions ?? {}) }
    : { ...(progress.sessions ?? {}), [stageId]: session };
  return { caseId: progress.caseId, current, stages, sessions };
}

export function capstoneComplete(progress: CapProgress, stages: CapStageDef[] = CAPSTONE_STAGES): boolean {
  return stages.every((s) => progress.stages[s.id]?.pass);
}

// ── sub-episode attempts: "brute force does not pass, but nothing locks either" ──
/**
 * THE TRADE-OFF BEHIND THIS MECHANIC.
 *
 * Not locking the stage on a wrong answer keeps it from being a dead end. The
 * price is an INFINITE ORACLE: the scenario is deterministic (the seed is part
 * of the stage definition), forensics has six answer options, the clinic three,
 * defense five sheet steps × two shock outcomes. A player who computes NOTHING
 * could clear a stage by brute force in ≤6 clicks, guaranteed. "Dead end" and
 * "oracle" are two failure modes that simply trade places.
 *
 * The "AN ATTEMPT COSTS A SCENE" mechanic:
 *   1. every attempt (right or wrong) burns the scene: the next one is computed
 *      on ITS OWN seed/variant, so an already tried answer cannot be crossed
 *      out — brute force does not converge, it degenerates into guessing anew;
 *   2. a stage is passed when STAGE_STREAK scenes in a row are answered
 *      correctly: one lucky guess does not close the stage, it has to be
 *      repeated on DIFFERENT data;
 *   3. a wrong answer resets the streak but locks NOTHING — attempts are
 *      unlimited, there is no dead end.
 *
 * Someone who computes passes in exactly STAGE_STREAK attempts. Someone who
 * guesses hits the streak with probability 1/k^STAGE_STREAK per attempt (k —
 * the number of options in a scene), i.e. 1/36 on the dashboard and 1/9 in the
 * clinic instead of a guarantee.
 */
export const STAGE_STREAK = 2;

export interface StageSession {
  /** number of attempts made; also the index of the CURRENT scene (0 — the first) */
  attempts: number;
  /** number of correct answers in a row */
  streak: number;
  /** the stage is passed (the streak is complete) */
  passed: boolean;
  /**
   * PER-LEARNER SALT. If a scene depends only on the stage's built-in seed and
   * the attempt number, the answer sequence is THE SAME FOR EVERYONE: "always
   * press W" cleared the dashboard in exactly 7 clicks for anyone, and a cheat
   * sheet "on attempt N the metric is X" could be passed around. The salt is
   * random per learner, stored in the session (survives F5) and mixed into the
   * scene by `playerSceneSeed`. Optional: without it the scenes are the plain
   * deterministic ones (tests, old records).
   *
   * It is created AT ANSWER TIME (`withSalt` before `answerScene`) and goes to
   * storage together with the answer. Creating the salt on mount while saving it
   * only with an answer would be a bug: F5 before answering would issue a NEW
   * salt, i.e. a new scene — a free retake, which is exactly what "an attempt
   * costs a scene" is meant to prevent.
   */
  salt?: number;
  /** The scene from which the salt applies. Scenes shown BEFORE it stay as they were. */
  saltFrom?: number;
}

export function startSession(): StageSession {
  return { attempts: 0, streak: 0, passed: false };
}

/**
 * Guard for a storage record. The session comes from IndexedDB — a place the
 * player can edit by hand and where records of older schema versions end up.
 * Garbage → a clean session. A streak WITHOUT a pass must not reach
 * STAGE_STREAK (otherwise a planted record would "complete" the stage around
 * the mechanic), and a passed one must not be below the threshold.
 */
export function sanitizeSession(raw: unknown): StageSession {
  if (raw === null || typeof raw !== 'object') return startSession();
  const r = raw as Partial<StageSession>;
  const attempts = Number.isInteger(r.attempts) && (r.attempts as number) >= 0 ? (r.attempts as number) : 0;
  const rawStreak = Number.isInteger(r.streak) && (r.streak as number) >= 0 ? (r.streak as number) : 0;
  const passed = r.passed === true;
  const streak = passed ? Math.max(rawStreak, STAGE_STREAK) : Math.min(rawStreak, STAGE_STREAK - 1);
  const salt = Number.isInteger(r.salt) && (r.salt as number) > 0 && (r.salt as number) <= 0xffff_ffff ? (r.salt as number) : undefined;
  const saltFrom = Number.isInteger(r.saltFrom) && (r.saltFrom as number) >= 0 ? (r.saltFrom as number) : undefined;
  // a salt without its boundary (or a boundary without a salt) is a broken record: the scenes stay unsalted
  return salt === undefined || saltFrom === undefined ? { attempts, streak, passed } : { attempts, streak, passed, salt, saltFrom };
}

/** A new random salt (1…2³²−1). crypto is available both in the browser and in Node 20. */
export function newSalt(): number {
  const buf = new Uint32Array(1);
  do { globalThis.crypto.getRandomValues(buf); } while (buf[0] === 0);
  return buf[0]!;
}

/**
 * A session with a salt — called BEFORE `answerScene`. An existing salt is kept;
 * a new one applies from the NEXT scene: the current one is already on screen and must not change.
 */
export function withSalt(s: StageSession): StageSession {
  return s.salt !== undefined ? s : { ...s, salt: newSalt(), saltFrom: s.attempts + 1 };
}

/**
 * Attempt state of a sub-episode FROM PROGRESS — the point a sub-episode starts
 * from after a remount (F5, switching to a neighbouring stage, changing the case).
 * No record → a clean session, i.e. the old behaviour for old records.
 */
export function stageSession(progress: CapProgress, stageId: string): StageSession {
  return sanitizeSession(progress.sessions?.[stageId]);
}

/** Attempt outcome: correct → streak +1, wrong → streak reset. The scene is always burnt. */
export function answerScene(s: StageSession, correct: boolean): StageSession {
  if (s.passed) return s; // a passed stage is replayed via a button, not silently
  const streak = correct ? s.streak + 1 : 0;
  // the salt carries over: otherwise the scenes would become shared again after the first answer
  return { ...s, attempts: s.attempts + 1, streak, passed: streak >= STAGE_STREAK };
}

/**
 * Seed of scene #n. Deterministic (the run is reproducible), but each attempt has ITS OWN,
 * and adjacent scenes are not neighbours in the RNG: multiplicative mixing, not base+n.
 * Scene 0 uses the stage's original seed: the case calibration stays as measured.
 */
/** A learner's scene seed: the salt is mixed into the base, then the usual `sceneSeed` applies. */
export function playerSceneSeed(base: number, scene: number, ses: Pick<StageSession, 'salt' | 'saltFrom'>): number {
  const { salt, saltFrom } = ses;
  if (salt === undefined || saltFrom === undefined || scene < saltFrom) return sceneSeed(base, scene);
  const salted = (Math.imul(base ^ salt, 2_246_822_519) >>> 0) % 2_147_483_647;
  return sceneSeed(salted === 0 ? 1 : salted, scene);
}

/**
 * Scene index for mechanics where the scene is picked CYCLICALLY from a list
 * (clinic layouts, defense shocks) rather than generated from a seed. The
 * learner's salt shifts the cycle: without the shift the order of variants is
 * the same for everyone, and "on attempt N the answer is X" can be passed
 * around as a cheat sheet. Scenes before `saltFrom` are not shifted.
 *
 * ⚠ What the shift does NOT cure: the cycle is short and stable, so within
 * their own stage a learner can memorise it in one lap. It breaks PASSING the
 * answer between people, not memorising one's own cycle.
 */
export function playerSceneIndex(scene: number, ses: Pick<StageSession, 'salt' | 'saltFrom'>, period: number): number {
  const { salt, saltFrom } = ses;
  if (salt === undefined || saltFrom === undefined || scene < saltFrom || period <= 0) return scene;
  return scene + (salt % period);
}

export function sceneSeed(base: number, scene: number): number {
  if (scene <= 0) return base;
  const mixed = Math.imul(base ^ Math.imul(scene, 0x9e37_79b1), 2_654_435_761) >>> 0;
  return mixed % 2_147_483_647;
}

// ── sub-episode feedback: a failure does NOT reveal the truth ───────────────
// Printing the truth on failure ("Врала: X", "Узкое место: Y") would make a
// retake after a remount on a fixed seed a guaranteed PASS from the hint.
export const STAGE_FAIL_FEEDBACK =
  '❌ Неверно. Пересмотри данные сводки/лога и попробуй ещё раз — полный разбор откроется после успешной сдачи этапа.';

/**
 * The line shown after an answer: stage passed → the full debrief (with the truth);
 * a correct answer with the streak incomplete → "correct" WITHOUT the truth; a
 * wrong answer → a neutral line WITHOUT the truth.
 *
 * 🔴 Knowing only "passed / not passed" is not enough: a CORRECT answer that
 * opens the streak (1 of 2) would then print "❌ Неверно", telling a learner
 * who answered correctly that they were wrong — and sending them off to guess.
 * Whether the last answer was correct is visible from the streak: a wrong one
 * resets it (`answerScene`).
 */
export function stageFeedback(ses: Pick<StageSession, 'passed' | 'streak'>, debrief: string): string {
  if (ses.passed) return debrief;
  if (ses.streak > 0) return `✅ Верно — серия ${ses.streak} из ${STAGE_STREAK}. Следующая сцена — на новых данных; разбор откроется после сдачи этапа.`;
  return STAGE_FAIL_FEEDBACK;
}

// ── resume: the entry point is computed from the given case's own stages ───────────
/** Sub-episode index for the entry point: the current one, clamped to the case's bounds. */
export function resumeStage(progress: CapProgress, stages: CapStageDef[] = CAPSTONE_STAGES): number {
  return Math.max(0, Math.min(progress.current, stages.length - 1));
}

/** Guard for localStorage 'capstone.caseIdx': garbage/out of range → 0. */
export function sanitizeCaseIdx(raw: string | null | undefined, caseCount: number): number {
  const n = raw == null || raw.trim() === '' ? NaN : Number(raw);
  return Number.isInteger(n) && n >= 0 && n < caseCount ? n : 0;
}
