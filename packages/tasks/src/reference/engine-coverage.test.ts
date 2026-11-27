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
 * Ф52-6 ЗАМОК: «справочник догоняет движок».
 *
 * ЗАМЕР, ради которого замок написан (grep по этой папке до Ф52):
 *   классы заявок и приоритеты — 0 карточек, DLQ/повторы — 0, fork-join — 0,
 *   цепи Маркова — 0, конечная ёмкость — 2 термина и 0 формул.
 * При этом физика всего перечисленного в движке уже была. Игрок решал задачи,
 * по которым справочник молчал.
 *
 * Почему замок не декоративный. Он держит ТРИ вещи сразу, и каждая ломается
 * своей мутацией:
 *   1. КАРТОЧКА ЕСТЬ: у темы ≥1 термин И ≥1 формула-или-принцип, у последнего —
 *      непустой `sources`, каждый id которого резолвится в REF_SOURCES.
 *      (Убери карточку из коллекции или обнули её sources — красное.)
 *   2. ФИЗИКА ЕСТЬ: имя-якорь темы реально присутствует в исходниках движка.
 *      Читаются НАСТОЯЩИЕ файлы `packages/core/src/sim.ts` и
 *      `packages/analytic/src/*.ts` — не список из головы. Это второй,
 *      независимый маршрут: карточка про механику, которой в движке нет, — такой
 *      же дефект, как механика без карточки (см. §7.7 корпуса про rate limit).
 *      (Переименуй якорь в движке — красное.)
 *   3. ВХОД В UI: хотя бы одна карточка темы достижима игроку — через подсказки
 *      (EXPR_HINTS/TAG_HINTS) или через индекс «симптом → теория». Карточка,
 *      лежащая в файле и никуда не подключённая, — это «ядро есть, входа нет».
 *      (Отключи тему от подсказок и симптомов — красное.)
 */

const src = (rel: string): string =>
  readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');

/** Исходники движка целиком — читаются один раз и служат оракулом «физика есть». */
const ENGINE_SOURCES: Record<string, string> = {
  'core/sim.ts': src('../../../core/src/sim.ts'),
  'analytic/priority.ts': src('../../../analytic/src/priority.ts'),
  'analytic/retry.ts': src('../../../analytic/src/retry.ts'),
  'analytic/forkjoin.ts': src('../../../analytic/src/forkjoin.ts'),
  'analytic/markov.ts': src('../../../analytic/src/markov.ts'),
  'analytic/queues.ts': src('../../../analytic/src/queues.ts'),
  // С2 (06.11): механизмы инструмента (раздел 9 корпуса) — смены/PSA, терпение, многозадачность,
  // а также код инструмента вне движка: экран причин ожидания, калибровка и проверка на прошлом.
  'analytic/staffing-psa.ts': src('../../../analytic/src/staffing-psa.ts'),
  'analytic/erlang-a.ts': src('../../../analytic/src/erlang-a.ts'),
  'analytic/ps.ts': src('../../../analytic/src/ps.ts'),
  'web/lens.ts': src('../../../../apps/web/src/logic/layers/lens.ts'),
  'web/calibration.ts': src('../../../../apps/web/src/logic/calibration.ts'),
  'web/backtest.ts': src('../../../../apps/web/src/logic/backtest.ts'),
  // П2 (22.11): механики пакета П2 живут не только в sim.ts — календарь и темп в staffing.ts, совместные
  // ресурсы и поломки в assets.ts. Замок, читающий один sim.ts, держал «поломок нет» при живой физике.
  'core/staffing.ts': src('../../../core/src/staffing.ts'),
  'core/assets.ts': src('../../../core/src/assets.ts'),
};

/** С2 (06.11): темы раздела 9 — у них якоря обязаны быть уникальными (ревью С2). */
const C2_TOPICS = new Set(['wait-cause', 'staffing-psa', 'percentile', 'patience', 'presence', 'dispatch', 'multitask', 'calibration']);

interface Topic {
  id: string;
  label: string;
  /** имена, которые ОБЯЗАНЫ встречаться в указанном файле движка */
  anchors: Array<{ file: keyof typeof ENGINE_SOURCES & string; symbol: string }>;
  terms: string[];
  /** формулы и/или принципы — вместе, потому что DoD требует «формулу ИЛИ принцип» */
  laws: string[];
}

/**
 * Темы, у которых физика в движке ЕСТЬ. Состав сверен грепом по
 * `packages/core`, `packages/analytic`, `apps/web/src/logic` (Ф52).
 * Темы БЕЗ физики сюда не входят и не должны — см. NO_PHYSICS ниже.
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
   * Ф53. ЗАМЕР, ради которого тема заведена (грепом по этой папке ДО Ф53,
   * `transit|M/G/∞|в пути|узел-задержк`): 0 терминов, 0 метрик, 0 формул,
   * 0 принципов, 0 симптомов. Все совпадения грепа оказались чужими — «стоимость
   * задержки» и «матрица переходов». При этом физика узла-задержки в движке уже
   * стояла: `TransitCfg`/`TransitMetrics` в core, `mgInfinity` в analytic.
   * Ровно тот дефект, который этот файл и заведён ловить: конструктор умеет
   * дорогу, а справочник о ней молчит.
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
   * С1 (06.11). Аудит полноты: партия-рейс на дороге в движке есть с Фазы 8, а справочник и корпус
   * утверждали «физики партий нет» и «у дороги ожидание ≡ 0 при любых параметрах».
   */
  {
    id: 'transit-batch',
    label: 'Рейс и место на дороге: ожидание отправления',
    anchors: [
      // ревью С1: «heldMean» и «refusedIn» есть и у других узлов — якоря должны стеречь именно рейс и место дороги
      { file: 'core/sim.ts', symbol: 'batch?: BatchCfg' },
      { file: 'core/sim.ts', symbol: 'meanBatch' },
      { file: 'core/sim.ts', symbol: 'releaseBatch' },
      { file: 'core/sim.ts', symbol: 'occupancy(tr) < tr.cfg.capacity' },
    ],
    terms: ['t-trip-batch', 't-delay-node'],
    laws: ['f-batch-trip-wait', 'p-a-road-creates-no-queue'],
  },
  /**
   * С2 (06.11). Аудит полноты: по механизмам инструмента (У3–У11, П1) в справочнике было 0 записей,
   * хотя экран «Схема» их показывает. Якоря — КОД механизма (накопление площади, розыгрыш, раздача),
   * а не общие имена полей. Имя функции — со скобкой: мутация С2 показала, что `export function freeParams`
   * совпадает и с переименованной `freeParamsX` (якорь-префикс зелёный при пропавшей функции).
   */
  {
    id: 'wait-cause',
    label: 'Причина ожидания: нет в смене / все заняты / заблокировано / прочее',
    anchors: [
      { file: 'core/sim.ts', symbol: 'export interface WaitCause' },
      { file: 'core/sim.ts', symbol: 'const waitState' },
      { file: 'core/sim.ts', symbol: 'st.wcOff += ql * dt' },
      // ревью С2: у «ждать своего» причина — по своему человеку: занят = «все заняты», а не «прочее»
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
      // ревью С2: прежний якорь `p95: quantileSorted(xs, 0.95)` — p95 по КЛАССАМ, а не общий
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
      // ревью С2: терпение — общий бюджет на жизнь заявки (остаток = терпение − уже прождано)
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
      // ревью С2: `const block = r.cfg.presenceBlock` встречается дважды — якоря на решениях present()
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
      // ревью С2: `ownerTable.has` встречается трижды, `mode: 'owner'; shares` — объявление; якоря на решениях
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
      { file: 'core/sim.ts', symbol: 'if (r.active.size + r.holding > 0 && r.switchCost > 0) {' }, // ревью С2: подхват в ЗАНЯТЫЕ руки; прежний якорь встречался дважды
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
      // ревью С2: пороги вердикта, «нечего сверять», малые выборки не в счёт, замер не калибруется
      { file: 'web/backtest.ts', symbol: "const verdict = counted.length === 0 ? 'нечего сверять' : score >= 0.8 ? 'похоже' : score >= 0.5 ? 'частично' : 'не похоже';" },
      { file: 'web/backtest.ts', symbol: 'export const MIN_OBS = 20;' },
      // Б1 шаг 2: «замер» — по `tagOf` (поправленный после замера уже «условно» и калибруется)
      { file: 'web/calibration.ts', symbol: "if (tagOf(net, path) === 'measured' || mark.lo === undefined || mark.hi === undefined) continue;" },
      { file: 'web/calibration.ts', symbol: 'const clamp = (x: number) => Math.min(1, Math.max(0, x));' },
    ],
    terms: ['t-backtest', 't-calibration'],
    laws: ['p-backtest-before-calibration'],
  },
  /**
   * П2 (22.11, раздел 11 корпуса). Замок покраснел ровно так, как задуман: в sim.ts появилась
   * «переналадка» (П2.4 `preemptionSetup`) при теме `changeover` в NO_PHYSICS. Поломки (П2.6) жили в
   * assets.ts, который замок не читал, — `breakdowns` числилась «физики нет» при живой физике.
   * Якоря — объявления полей и места, где механика исполняется (не общие слова).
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
      // ремонт: новое время до поломки после починки — исполнение механики, а не объявление поля
      { file: 'core/sim.ts', symbol: 'const tf = now + sample(a.cfg.failure!.up, a.failRng!);' },
    ],
    terms: ['t-asset-failure', 't-planned-maintenance'],
    laws: ['f-availability-mtbf', 'f-effective-rho-availability'],
  },
];

/**
 * Обратная сторона того же замка: механики, которых в движке НЕТ. Карточку по
 * ним заводить не по чему — это была бы справка к несуществующей задаче.
 * Пруф отсутствия перепроверяется тем же чтением исходников, а не памятью:
 * появится физика — тест покраснеет и потребует карточку (Ф54 rate limit,
 * Ф55 партии). Это ровно тот случай, когда «пусто» обязано быть замерено.
 */
const NO_PHYSICS: Array<{ id: string; pattern: RegExp; files: Array<keyof typeof ENGINE_SOURCES & string> }> = [
  { id: 'rate-limit', pattern: /tokenBucket|rateLimit|leakyBucket/, files: ['core/sim.ts'] },
  // С1 (06.11): было `batching: /batchSize|setupTime|changeover/` — замок искал не те имена и был зелёным,
  // хотя партия-РЕЙС в движке есть с Фазы 8 (BatchCfg). Нет только ПЕРЕНАЛАДКИ — её и стережём.
  // П2 (22.11): тема `changeover` (паттерн с «переналад») покраснела на П2.4 `preemptionSetup` и ПЕРЕЕХАЛА в
  // TOPICS вместе с `breakdowns` (П2.6, физика в assets.ts). Здесь остаётся то, чего по-прежнему нет: переналадки
  // МЕЖДУ ВИДАМИ РАБОТ (партия, смена продукта) — по всем файлам механик П2, а не по одному sim.ts.
  { id: 'changeover-between-kinds', pattern: /setupTime|changeover|setupCost|switchover/i, files: ['core/sim.ts', 'core/assets.ts', 'core/staffing.ts'] },
];

const TERM_IDS = new Set(REF_TERMS.map((t) => t.id));
const LAWS = new Map<string, { id: string; sources: string[] }>();
for (const f of REF_FORMULAS) LAWS.set(f.id, { id: f.id, sources: f.sources });
for (const p of REF_PRINCIPLES) LAWS.set(p.id, { id: p.id, sources: p.sources });

/** Все id карточек, до которых игрок может дойти: подсказки + индекс симптомов. */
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
    // Без этой проверки любой сбой чтения превратил бы весь набор ниже в
    // ложно-зелёный: `''.includes(x)` всегда false, а тесты про физику — просто
    // не выполнились бы. Порог — ЗАМЕР: sim.ts на момент Ф52 около 229 КБ,
    // самый маленький из читаемых модулей analytic — около 3 КБ.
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
       * Требование «хотя бы одна карточка достижима» оказалось СЛИШКОМ СЛАБЫМ:
       * мутационный прогон Ф52 показал, что при опустошении TAG_HINTS темы набор
       * оставался зелёным за счёт второго канала (EXPR_HINTS). То есть замок
       * пропускал частичное отключение — ровно тот дефект «гейт в одной функции,
       * а экраны читают мимо». Поэтому требование ужесточено до КАЖДОГО закона:
       * формула или принцип, до которого игрок не доходит ни подсказкой, ни
       * симптомом, — это карточка, написанная в стол.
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
    // Правило hints.ts: снимать запись из HINT_GAPS разрешено ТОЛЬКО вместе с
    // появлением раздела в corpus.md. Обратное тоже должно быть верно: если
    // карточки уже стоят в подсказках, «материалов нет» — это ложь игроку.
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
