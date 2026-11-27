import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';
import { REF_TERMS } from './terms.js';
import { REF_FORMULAS } from './formulas.js';
import { REF_PRINCIPLES } from './principles.js';
import { REF_SYMPTOMS } from './symptoms.js';
import { REF_SOURCES } from './ref-sources.js';
import { EXPR_HINTS, TAG_HINTS, HINT_GAPS } from './hints.js';

/**
 * LOCK: "the reference keeps up with the engine".
 *
 * The measurement this lock was written for (a grep over this folder at the time):
 *   request classes and priorities — 0 cards, DLQ/retries — 0, fork-join — 0,
 *   Markov chains — 0, finite capacity — 2 terms and 0 formulas.
 * Yet the physics of all of that was already in the engine. The player solved
 * problems the reference was silent about.
 *
 * Why the lock is not decorative. It holds THREE things at once, and each is
 * broken by its own mutation:
 *   1. THE CARD EXISTS: a topic has ≥1 term AND ≥1 formula-or-principle, the
 *      latter with a non-empty `sources`, every id of which resolves in REF_SOURCES.
 *      (Remove the card from the collection or empty its sources — red.)
 *   2. THE PHYSICS EXISTS: the topic's anchor name is really present in the
 *      engine sources. The REAL files `packages/core/src/sim.ts` and
 *      `packages/analytic/src/*.ts` are read — not a list from memory. This is a
 *      second, independent route: a card about a mechanic the engine lacks is
 *      as much a defect as a mechanic without a card (see corpus §7.7 on rate
 *      limit). (Rename the anchor in the engine — red.)
 *   3. UI ENTRY: at least one card of the topic is reachable by the player —
 *      through hints (EXPR_HINTS/TAG_HINTS) or through the "symptom → theory"
 *      index. A card that sits in a file and is wired to nothing is "the core
 *      exists, the entry does not". (Disconnect the topic from hints and
 *      symptoms — red.)
 */

const src = (rel: string): string =>
  readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');

/** Engine sources in full — read once and used as the "physics exists" oracle. */
const ENGINE_SOURCES: Record<string, string> = {
  'core/sim.ts': src('../../../core/src/sim.ts'),
  'analytic/priority.ts': src('../../../analytic/src/priority.ts'),
  'analytic/retry.ts': src('../../../analytic/src/retry.ts'),
  'analytic/forkjoin.ts': src('../../../analytic/src/forkjoin.ts'),
  'analytic/markov.ts': src('../../../analytic/src/markov.ts'),
  'analytic/queues.ts': src('../../../analytic/src/queues.ts'),
  // mechanisms of the tool (corpus section 9) — shifts/PSA, patience, multitasking,
  // plus tool code outside the engine: the wait-cause screen, calibration and backtest.
  'analytic/staffing-psa.ts': src('../../../analytic/src/staffing-psa.ts'),
  'analytic/erlang-a.ts': src('../../../analytic/src/erlang-a.ts'),
  'analytic/ps.ts': src('../../../analytic/src/ps.ts'),
  'web/lens.ts': src('../../../../apps/web/src/logic/layers/lens.ts'),
  'web/calibration.ts': src('../../../../apps/web/src/logic/calibration.ts'),
  'web/backtest.ts': src('../../../../apps/web/src/logic/backtest.ts'),
  // process mechanics live not only in sim.ts — calendar and pace are in staffing.ts, shared
  // resources and breakdowns in assets.ts. A lock reading sim.ts alone reported "no breakdowns" while the physics was live.
  'core/staffing.ts': src('../../../core/src/staffing.ts'),
  'core/assets.ts': src('../../../core/src/assets.ts'),
};

/** Topics of corpus section 9 — their anchors must be unique. */
const C2_TOPICS = new Set(['wait-cause', 'staffing-psa', 'percentile', 'patience', 'presence', 'dispatch', 'multitask', 'calibration']);

interface Topic {
  id: string;
  label: string;
  /** names that MUST occur in the given engine file */
  anchors: Array<{ file: keyof typeof ENGINE_SOURCES & string; symbol: string }>;
  terms: string[];
  /** formulas and/or principles — together, because the requirement is "a formula OR a principle" */
  laws: string[];
}

/**
 * Topics whose physics IS in the engine. The list was checked by grep over
 * `packages/core`, `packages/analytic`, `apps/web/src/logic`.
 * Topics WITHOUT physics are not and must not be here — see NO_PHYSICS below.
 */
const TOPICS: Topic[] = [
  {
    id: 'priority',
    label: 'Классы заявок и приоритеты',
    anchors: [
      { file: 'core/sim.ts', symbol: 'shiftByPriority' },
      { file: 'core/sim.ts', symbol: 'preemptLower' },
      { file: 'analytic/priority.ts', symbol: 'cobhamWq' },
      { file: 'analytic/priority.ts', symbol: 'conservationCheck' },
    ],
    terms: ['t-job-class', 't-priority-discipline', 't-preemption', 't-class-starvation'],
    laws: ['f-cobham-priority-wq', 'f-priority-conservation', 'p-priority-creates-no-capacity'],
  },
  {
    id: 'retry-dlq',
    label: 'Повторы, выдержка и мёртвая очередь',
    anchors: [
      { file: 'core/sim.ts', symbol: 'sendToDlq' },
      { file: 'core/sim.ts', symbol: 'backoffDelay' },
      { file: 'analytic/retry.ts', symbol: 'expectedAttempts' },
      { file: 'analytic/retry.ts', symbol: 'dlqShare' },
    ],
    terms: ['t-dead-letter-queue', 't-max-receive-count', 't-retry-load', 't-backoff-jitter'],
    laws: ['f-retry-attempts-dlq', 'p-retries-are-load'],
  },
  {
    id: 'fork-join',
    label: 'Разветвление и барьер сборки',
    anchors: [
      { file: 'core/sim.ts', symbol: 'enterFork' },
      { file: 'core/sim.ts', symbol: 'arriveAtJoin' },
      { file: 'analytic/forkjoin.ts', symbol: 'forkJoinBounds' },
      { file: 'analytic/forkjoin.ts', symbol: 'expectedMaxExponential' },
    ],
    terms: ['t-fork-join', 't-join-barrier', 't-orphan-branch'],
    laws: ['f-forkjoin-bounds', 'f-expected-max-exponential', 'p-barrier-waits-for-the-slowest'],
  },
  {
    id: 'markov',
    label: 'Цепи Маркова',
    anchors: [
      { file: 'analytic/markov.ts', symbol: 'stationaryDistribution' },
      { file: 'analytic/markov.ts', symbol: 'birthDeathMM1' },
    ],
    terms: ['t-markov-chain', 't-transition-matrix', 't-stationary-distribution'],
    laws: ['f-markov-stationary'],
  },
  {
    id: 'finite-capacity',
    label: 'Конечная ёмкость, блокировка и потери',
    anchors: [
      { file: 'core/sim.ts', symbol: 'canAcceptNode' },
      { file: 'core/sim.ts', symbol: 'tryRelease' },
      { file: 'analytic/queues.ts', symbol: 'mm1k' },
      { file: 'analytic/queues.ts', symbol: 'erlangB' },
    ],
    terms: ['t-buffer', 't-blocking', 't-loss-system', 't-loss-vs-wait'],
    laws: ['f-mm1k-blocking', 'p-buffer-converts-loss-into-wait'],
  },
  /**
   * The measurement this topic was added for (a grep over this folder for
   * `transit|M/G/∞|в пути|узел-задержк` at the time): 0 terms, 0 metrics,
   * 0 formulas, 0 principles, 0 symptoms. Every grep match was unrelated — "cost
   * of delay" and "transition matrix". Yet the delay-node physics was already in
   * the engine: `TransitCfg`/`TransitMetrics` in core, `mgInfinity` in analytic.
   * Exactly the defect this file exists to catch: the constructor can build a
   * transit while the reference is silent about it.
   */
  {
    id: 'transit',
    label: 'Узел-задержка: дорога без очереди (M/G/∞)',
    anchors: [
      { file: 'core/sim.ts', symbol: 'TransitCfg' },
      { file: 'core/sim.ts', symbol: 'inTransitMean' },
      { file: 'analytic/queues.ts', symbol: 'mgInfinity' },
    ],
    terms: ['t-delay-node', 't-infinite-server', 't-in-transit', 't-insensitivity'],
    laws: ['f-mginf-in-transit', 'p-a-road-creates-no-queue', 'p-spread-in-transit-is-not-waiting'],
  },
  /**
   * Completeness audit: batch trips on a transit had long been in the engine, while the reference and the
   * corpus claimed "there is no batch physics" and "a transit has waiting ≡ 0 for any parameters".
   */
  {
    id: 'transit-batch',
    label: 'Рейс и место на дороге: ожидание отправления',
    anchors: [
      // "heldMean" and "refusedIn" exist on other nodes too — the anchors must guard the trip and the transit capacity specifically
      { file: 'core/sim.ts', symbol: 'batch?: BatchCfg' },
      { file: 'core/sim.ts', symbol: 'meanBatch' },
      { file: 'core/sim.ts', symbol: 'releaseBatch' },
      { file: 'core/sim.ts', symbol: 'occupancy(tr) < tr.cfg.capacity' },
    ],
    terms: ['t-trip-batch', 't-delay-node'],
    laws: ['f-batch-trip-wait', 'p-a-road-creates-no-queue'],
  },
  /**
   * Completeness audit: the reference had 0 entries on the tool's mechanisms although the scheme screen
   * shows them. The anchors are the mechanism's CODE (area accumulation, sampling, dispatch), not generic
   * field names. A function name is given with its parenthesis: a mutation showed that
   * `export function freeParams` also matches a renamed `freeParamsX` (a prefix anchor stays green when
   * the function is gone).
   */
  {
    id: 'wait-cause',
    label: 'Причина ожидания: нет в смене / все заняты / заблокировано / прочее',
    anchors: [
      { file: 'core/sim.ts', symbol: 'export interface WaitCause' },
      { file: 'core/sim.ts', symbol: 'const waitState' },
      { file: 'core/sim.ts', symbol: 'st.wcOff += ql * dt' },
      // for "wait for one's own" the cause follows the owner: busy = "everyone busy", not "other"
      { file: 'core/sim.ts', symbol: 'else if (!isFree(r)) st.wcBusy += dt;' },
      { file: 'web/lens.ts', symbol: "WAIT_CAUSE_LABEL = { offShift: 'нет в смене'" },
    ],
    terms: ['t-wait-cause'],
    laws: ['p-speed-does-not-cure-staffing-gap'],
  },
  {
    id: 'staffing-psa',
    label: 'Расписание смен, PSA и ловушка усреднения',
    anchors: [
      { file: 'core/sim.ts', symbol: 'export interface StaffingSchedule' },
      { file: 'analytic/staffing-psa.ts', symbol: 'export function psaSchedule(' },
      { file: 'analytic/staffing-psa.ts', symbol: 'export function averagingTrap(' },
      { file: 'analytic/staffing-psa.ts', symbol: 'x.duration * mu < PSA_MIN_STEP_SERVICES' },
    ],
    terms: ['t-staffing-schedule'],
    laws: ['f-psa', 'p-average-capacity-hides-the-gap'],
  },
  {
    id: 'percentile',
    label: 'Перцентиль p95 времени прохода',
    anchors: [
      // the former anchor `p95: quantileSorted(xs, 0.95)` is the PER-CLASS p95, not the overall one
      { file: 'core/sim.ts', symbol: 'leadP95: quantileSorted(sortedLead, 0.95),' },
      { file: 'core/sim.ts', symbol: 'p95: quantileSorted(xs, 0.95)' },
    ],
    terms: ['t-percentile'],
    laws: ['p-quantiles-dont-add'],
  },
  {
    id: 'patience',
    label: 'Терпение и уход из очереди (Erlang A)',
    anchors: [
      { file: 'core/sim.ts', symbol: 'ent.patience = sample(src.patience' },
      // patience is a total budget over the request's life (remaining = patience − already waited)
      { file: 'core/sim.ts', symbol: 'const left = ent.patience - (ent.waited ?? 0);' },
      { file: 'analytic/erlang-a.ts', symbol: 'const pAbandon = (theta * Lq) / lambda' },
    ],
    terms: ['t-patience'],
    laws: ['f-erlang-a'],
  },
  {
    id: 'presence',
    label: 'Вероятность «на месте», «по звонку», связность присутствия',
    anchors: [
      { file: 'core/sim.ts', symbol: "presRng: mulberry32(hashSeed(root, rep, cfg.id, 'presence'))" },
      { file: 'core/sim.ts', symbol: 'const delay = sample(step.onCall, r.callRng)' },
      // `const block = r.cfg.presenceBlock` occurs twice — the anchors are on the decisions of present()
      { file: 'core/sim.ts', symbol: 'if (block === undefined) return r.presRng!() < p;' },
      { file: 'core/sim.ts', symbol: 'if (r.presBlockIdx !== idx) { r.presBlockIdx = idx; r.presBlockU = r.presRng!(); }' },
      { file: 'core/sim.ts', symbol: 'const continuing = r.onSite && r.freedAt === startedAt;' },
    ],
    terms: ['t-presence-probability', 't-on-call', 't-presence-block'],
    laws: ['p-connected-absence-waits-longer'],
  },
  {
    id: 'dispatch',
    label: 'Раздача работы: любой свободный / по списку / «ждать своего»',
    anchors: [
      // `ownerTable.has` occurs three times, `mode: 'owner'; shares` is a declaration; the anchors are on the decisions
      { file: 'core/sim.ts', symbol: 'const i = st.queue.findIdx((x) => x.dead !== true && isFree(ownerOf.get(x.id)!));' },
      { file: 'core/sim.ts', symbol: 'const first = disp.order.map((id) => ranked.find((r) => r.cfg.id === id)!);' },
    ],
    terms: ['t-dedicated-assignment'],
    laws: ['p-ownership-unpools-the-queue'],
  },
  {
    id: 'multitask',
    label: 'Многозадачность (processor sharing) и цена переключения',
    anchors: [
      { file: 'core/sim.ts', symbol: 'if (r.active.size + r.holding > 0 && r.switchCost > 0) {' }, // pick-up into BUSY hands; the former anchor occurred twice
      { file: 'analytic/ps.ts', symbol: 'export function mg1ps(' },
      { file: 'analytic/ps.ts', symbol: 'export function switchBreakEven(' },
    ],
    terms: ['t-processor-sharing'],
    laws: ['f-ps-sojourn'],
  },
  {
    id: 'calibration',
    label: 'Калибровка и проверка на прошлом',
    anchors: [
      { file: 'web/calibration.ts', symbol: 'export async function calibrate(' },
      { file: 'web/calibration.ts', symbol: 'export function freeParams(' },
      { file: 'web/backtest.ts', symbol: 'export function backtest(' },
      // verdict thresholds, "nothing to compare", small samples do not count, a measured value is not calibrated
      { file: 'web/backtest.ts', symbol: "const verdict = counted.length === 0 ? 'нечего сверять' : score >= 0.8 ? 'похоже' : score >= 0.5 ? 'частично' : 'не похоже';" },
      { file: 'web/backtest.ts', symbol: 'export const MIN_OBS = 20;' },
      // "measured" is decided by `tagOf` (a value corrected after measurement is already "assumed" and is calibrated)
      { file: 'web/calibration.ts', symbol: "if (tagOf(net, path) === 'measured' || mark.lo === undefined || mark.hi === undefined) continue;" },
      { file: 'web/calibration.ts', symbol: 'const clamp = (x: number) => Math.min(1, Math.max(0, x));' },
    ],
    terms: ['t-backtest', 't-calibration'],
    laws: ['p-backtest-before-calibration'],
  },
  /**
   * Process mechanics (corpus section 11). The lock turned red exactly as designed: sim.ts gained a setup
   * on preemption (`preemptionSetup`) while the `changeover` topic was in NO_PHYSICS. Breakdowns lived in
   * assets.ts, which the lock did not read — `breakdowns` was listed as "no physics" while the physics was live.
   * The anchors are field declarations and the places where the mechanic executes (not generic words).
   */
  {
    id: 'service-pace',
    label: 'Темп шага по времени суток',
    anchors: [
      { file: 'core/sim.ts', symbol: 'servicePace?: ServicePace;' },
      { file: 'core/sim.ts', symbol: 'dur * paceAt(st.cfg.servicePace, startedAt)' },
      { file: 'core/staffing.ts', symbol: 'export function paceAt(' },
    ],
    terms: ['t-service-pace'],
    laws: ['f-service-pace-mix'],
  },
  {
    id: 'calendar',
    label: 'Календарь (праздники), обед одной записью, доработка очереди',
    anchors: [
      { file: 'core/sim.ts', symbol: 'calendar?: CalendarCfg;' },
      { file: 'core/sim.ts', symbol: 'breaks?: Array<{ from: number; to: number; servers?: number }>;' },
      { file: 'core/sim.ts', symbol: 'finishQueue?: boolean;' },
      { file: 'core/staffing.ts', symbol: 'export function calendarClosed(' },
      { file: 'core/staffing.ts', symbol: 'export function expandBreaks(' },
    ],
    terms: ['t-closed-calendar', 't-shift-break', 't-finish-queue'],
    laws: ['p-closed-day-drops-not-shifts', 'p-finish-queue-is-overtime'],
  },
  {
    id: 'changeover',
    label: 'Вытеснение: дозавершение, перезапуск и переналадка за возврат',
    anchors: [
      { file: 'core/sim.ts', symbol: "preemption?: 'resume' | 'repeat';" },
      { file: 'core/sim.ts', symbol: 'preemptionSetup?: number;' },
      { file: 'core/sim.ts', symbol: 'st.preemptSetup = st.cfg.preemptionSetup ?? 0;' },
      { file: 'analytic/priority.ts', symbol: 'export function preemptiveResumeWq(' },
    ],
    terms: ['t-preemptive-repeat', 't-preemption-setup', 't-preemption'],
    laws: ['f-preemptive-resume-wq', 'f-preemptive-repeat-work', 'p-repeat-costs-more-than-resume'],
  },
  {
    id: 'shared-assets',
    label: 'Совместные ресурсы (кабинет, станок, подъёмник) и атомарный захват',
    anchors: [
      { file: 'core/sim.ts', symbol: 'needs?: string[];' },
      { file: 'core/sim.ts', symbol: 'captureAssets(st, id)' },
      { file: 'core/assets.ts', symbol: 'export interface AssetCfg' },
      { file: 'core/assets.ts', symbol: 'export function validateAssets(' },
    ],
    terms: ['t-shared-asset', 't-atomic-seizure'],
    laws: ['p-narrowest-in-set-limits'],
  },
  {
    id: 'breakdowns',
    label: 'Поломки и плановое обслуживание ресурса; ρ_eff = ρ/A',
    anchors: [
      { file: 'core/assets.ts', symbol: 'failure?: { up: Dist; down: Dist };' },
      { file: 'core/assets.ts', symbol: 'maintenance?: TimeWindows;' },
      { file: 'core/sim.ts', symbol: "mulberry32(hashSeed(root, rep, cfg.id, 'asset-fail'))" },
      // repair: a new time to failure after the fix — the mechanic executing, not a field declaration
      { file: 'core/sim.ts', symbol: 'const tf = now + sample(a.cfg.failure!.up, a.failRng!);' },
    ],
    terms: ['t-asset-failure', 't-planned-maintenance'],
    laws: ['f-availability-mtbf', 'f-effective-rho-availability'],
  },
];

/**
 * The other side of the same lock: mechanics the engine does NOT have. There is
 * nothing to base a card on — it would be a reference for a non-existent problem.
 * The proof of absence is re-checked by the same reading of the sources, not
 * from memory: once the physics appears the test turns red and demands a card
 * (e.g. rate limit, batches). This is exactly the case where "empty" must be
 * measured.
 */
const NO_PHYSICS: Array<{ id: string; pattern: RegExp; files: Array<keyof typeof ENGINE_SOURCES & string> }> = [
  { id: 'rate-limit', pattern: /tokenBucket|rateLimit|leakyBucket/, files: ['core/sim.ts'] },
  // This used to be `batching: /batchSize|setupTime|changeover/` — the lock looked for the wrong names and was
  // green although batch TRIPS (BatchCfg) were in the engine. Only CHANGEOVER was missing — that is what is guarded.
  // Later the `changeover` topic turned red on `preemptionSetup` and MOVED to TOPICS together with `breakdowns`
  // (physics in assets.ts). What remains here is what is still absent: changeovers BETWEEN KINDS OF WORK (batch,
  // product switch) — across all process-mechanics files, not sim.ts alone.
  { id: 'changeover-between-kinds', pattern: /setupTime|changeover|setupCost|switchover/i, files: ['core/sim.ts', 'core/assets.ts', 'core/staffing.ts'] },
];

const TERM_IDS = new Set(REF_TERMS.map((t) => t.id));
const LAWS = new Map<string, { id: string; sources: string[] }>();
for (const f of REF_FORMULAS) LAWS.set(f.id, { id: f.id, sources: f.sources });
for (const p of REF_PRINCIPLES) LAWS.set(p.id, { id: p.id, sources: p.sources });

/** All card ids the player can reach: hints + the symptom index. */
const REACHABLE = new Set<string>();
for (const h of Object.values(EXPR_HINTS)) {
  for (const id of [...h.formulas, ...h.terms]) REACHABLE.add(id);
}
for (const h of Object.values(TAG_HINTS)) {
  if (!h) continue;
  for (const id of [...h.formulas, ...h.terms, ...h.principles]) REACHABLE.add(id);
}
for (const s of REF_SYMPTOMS) for (const id of s.refs) REACHABLE.add(id);

describe('Ф52: физика движка есть — значит есть и карточка (двойной замок)', () => {
  it('ЯКОРЬ РАБОЧИЙ: исходники движка реально прочитаны, а не пустые строки', () => {
    // Without this check any read failure would turn the whole suite below
    // false-green: `''.includes(x)` is always false, and the physics tests would
    // simply not run. The threshold is a MEASUREMENT: sim.ts was about 229 KB when
    // this was written, the smallest analytic module read is about 3 KB.
    for (const [name, text] of Object.entries(ENGINE_SOURCES)) {
      expect(text.length, `${name}: исходник не прочитан`).toBeGreaterThan(2000);
    }
    expect(ENGINE_SOURCES['core/sim.ts']!.length, 'sim.ts подозрительно мал').toBeGreaterThan(100_000);
  });

  for (const topic of TOPICS) {
    describe(`${topic.id} — ${topic.label}`, () => {
      if (C2_TOPICS.has(topic.id)) {
        it('ревью С2: каждый якорь — РОВНО одно место в файле (иначе мутант решения пройдёт через дубль)', () => {
          for (const a of topic.anchors) {
            expect(ENGINE_SOURCES[a.file]!.split(a.symbol).length - 1, `${a.file}: «${a.symbol}»`).toBe(1);
          }
        });
      }
      it('физика в движке ЕСТЬ: каждый якорь найден в исходнике', () => {
        for (const a of topic.anchors) {
          const text = ENGINE_SOURCES[a.file];
          expect(text, `${topic.id}: не читается ${a.file}`).toBeTruthy();
          expect(
            text!.includes(a.symbol),
            `${topic.id}: «${a.symbol}» не найден в ${a.file} — тема заявлена, а физики нет`,
          ).toBe(true);
        }
      });

      it('в справочнике ≥1 термин, и каждый резолвится', () => {
        expect(topic.terms.length, `${topic.id}: тема без терминов`).toBeGreaterThan(0);
        for (const id of topic.terms) {
          expect(TERM_IDS.has(id), `${topic.id}: термина ${id} нет в REF_TERMS`).toBe(true);
        }
      });

      it('в справочнике ≥1 формула или принцип, и у него ЕСТЬ источник', () => {
        expect(topic.laws.length, `${topic.id}: тема без формул и принципов`).toBeGreaterThan(0);
        for (const id of topic.laws) {
          const law = LAWS.get(id);
          expect(law, `${topic.id}: ${id} нет ни в REF_FORMULAS, ни в REF_PRINCIPLES`).toBeTruthy();
          expect(
            law!.sources.length,
            `${topic.id}: у ${id} пустой sources — «формула с источником» превращается в формулу без источника`,
          ).toBeGreaterThan(0);
          for (const sid of law!.sources) {
            expect(REF_SOURCES[sid], `${topic.id}: ${id} → неизвестный источник ${sid}`).toBeTruthy();
          }
        }
      });

      /**
       * The requirement "at least one card is reachable" turned out TOO WEAK: a
       * mutation run showed that with a topic's TAG_HINTS emptied the suite stayed
       * green thanks to the second channel (EXPR_HINTS). The lock let a partial
       * disconnection through — exactly the "gate in one function while the screens
       * read around it" defect. So the requirement is tightened to EVERY law: a
       * formula or principle the player reaches neither by a hint nor by a symptom
       * is a card written for the drawer.
       */
      it('вход в UI есть: КАЖДЫЙ закон темы достижим через подсказки или симптомы', () => {
        const orphan = topic.laws.filter((id) => !REACHABLE.has(id));
        expect(
          orphan,
          `${topic.id}: карточки не подключены ни к EXPR_HINTS/TAG_HINTS, ни к REF_SYMPTOMS — «ядро есть, входа нет»`,
        ).toEqual([]);
      });

      it('вход в UI есть: хотя бы один термин темы достижим', () => {
        const reachable = topic.terms.filter((id) => REACHABLE.has(id));
        expect(
          reachable.length,
          `${topic.id}: ни один термин не подключён — тема невидима игроку`,
        ).toBeGreaterThan(0);
      });
    });
  }

  for (const gap of NO_PHYSICS) {
    it(`${gap.id}: физики в движке НЕТ — замер, а не память`, () => {
      for (const file of gap.files) {
        const text = ENGINE_SOURCES[file]!;
        expect(
          gap.pattern.test(text),
          `${gap.id}: в ${file} появилась физика (${gap.pattern}) — тема обязана переехать в TOPICS с карточкой`,
        ).toBe(false);
      }
    });
  }

  it('реестр пробелов HINT_GAPS не описывает тему, у которой карточки уже есть', () => {
    // The hints.ts rule: an entry may be removed from HINT_GAPS ONLY together with
    // the section appearing in corpus.md. The converse must hold too: if cards are
    // already wired into hints, "no materials" is a lie to the player.
    for (const [key, text] of Object.entries(HINT_GAPS)) {
      const hint = EXPR_HINTS[key as keyof typeof EXPR_HINTS] ?? TAG_HINTS[key as never];
      if (!hint) continue;
      expect(
        hint.formulas.length,
        `HINT_GAPS[${key}] обещает «${text}», но формулы подключены — игроку показывают пустоту поверх материалов`,
      ).toBe(0);
    }
  });
});
