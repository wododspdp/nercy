/**
 * Конструктор (sandbox): свободное строительство сети поверх @ops/core.
 * ЧИСТЫЕ функции, без React. Инвариант проекта: числа-истина — только DES
 * (@ops/core) и закрытые формы (@ops/analytic); здесь — валидация, потоковая
 * алгебра (visit ratios) и аналитический оверлей (Кингман) как ЭТАЛОН-приближение.
 */
import { parseParams, pruneMarks, stampLogMarks, edgeMarkProblems, type ParamMark } from './param-marks.js';
import { parseCalibration, type CalTarget } from './calibration.js';
import { parseClaims, type Claim } from './claims.js';
import { parseCosts, type CostsSpec } from './findings-money.js';
import { parseLevers, parseOptimize, type Lever, type OptimizeSpec } from './optimize.js';
import { looksLikeSecret } from './secrets.js';
import { expandHidden, hasMeetings, meetingOwner, type SandboxMeeting } from './meeting.js';
import { hasApprovals, approvalOwner, expandApprovals, type SandboxApproval } from './approval.js';
import { hasAgents, agentProblems, expandAgents, poolAgentProblems, poolAgentCore, type SandboxAgent, type SandboxSubtask, type SandboxAgentFit, type SandboxPoolAgent } from './agent.js';
import {
  validateRateProfile, validateStaffing, validateServicePace, capacityIntegral, SERIES_POINT_BUDGET, calendarClosed, type CalendarCfg,
  validateAssets, type AssetCfg,
  type NetworkCfg, type NodeCfg, type RateProfile, type Dist, type StationCfg, validateDispatch,
  type TimeWindows, validateTimeRoutes, validateTags,
  appointmentProblem, validateShiftDist, type AppointmentCfg, type ShiftDist,
  timeDistProblem, quantilePointsProblem, quantilePointsMoments,
} from '@ops/core';

/** Ф21: сколько точек ряда на прогон — ~100 бакетов читаемо и на графике, и в таблице. */
export const SANDBOX_TELEMETRY_POINTS = 100;

/**
 * Сколько значений ряда наблюдения запросит прогон песочницы: точки × станции × (1 + 4·классы +
 * люди пула) — ровно как считает ядро (`sim.ts`, SERIES_POINT_BUDGET), горизонт сокращается:
 * шаг ряда = окно / SANDBOX_TELEMETRY_POINTS. Разрезы включаются только когда есть классы / пул.
 */
export function sandboxSeriesValues(net: SandboxNet): { values: number; stations: number; classes: number; people: number } {
  const classes = net.source.classes?.length ?? 0;
  const people = net.stations.some((s) => s.staffedBy === 'pool') ? (net.resources?.length ?? 0) : 0;
  const stations = Math.max(1, net.stations.length);
  return { values: SANDBOX_TELEMETRY_POINTS * stations * (1 + 4 * classes + people), stations, classes, people };
}
/**
 * Фаза 5а: план ряда наблюдения под потолок ядра. Было: сеть 202 узла / 100
 * людей не запускалась вовсе («модель не запустится»). Теперь прогон берёт
 * самый богатый ряд, который влезает, и НАЗЫВАЕТ, что урезал: сперва разрез по
 * людям (100 рядов на станцию), потом по классам, потом реже точки (не меньше
 * 10). Не влезает и так — громкий отказ.
 */
export interface TelemetryPlan {
  points: number;
  byClass: boolean;
  byResource: boolean;
  values: number;
  /** что урезано — для сообщения; пусто — ряд полный */
  cut: string[];
}

export const SANDBOX_TELEMETRY_MIN_POINTS = 10;

export function sandboxTelemetryPlan(net: SandboxNet): TelemetryPlan | { error: string } {
  // В8 (ревью 9d7ca8a): движок крутит РАЗВЁРНУТУЮ сеть — оценка обязана видеть и скрытые шаги согласования
  net = expandHidden(net);
  const t = sandboxSeriesValues(net);
  const values = (points: number, cls: boolean, res: boolean): number =>
    points * t.stations * (1 + (cls ? 4 * t.classes : 0) + (res ? t.people : 0));
  const hasCls = t.classes > 0;
  const hasRes = t.people > 0;
  const tries: Array<{ cls: boolean; res: boolean; cut: string[] }> = [
    { cls: hasCls, res: hasRes, cut: [] },
    ...(hasRes ? [{ cls: hasCls, res: false, cut: [`ряд по людям пула (${t.people} чел.)`] }] : []),
    ...(hasCls ? [{ cls: false, res: false, cut: [...(hasRes ? [`ряд по людям пула (${t.people} чел.)`] : []), `ряд по классам (${t.classes})`] }] : []),
  ];
  for (const tr of tries) {
    const full = values(SANDBOX_TELEMETRY_POINTS, tr.cls, tr.res);
    if (full <= SERIES_POINT_BUDGET) {
      return { points: SANDBOX_TELEMETRY_POINTS, byClass: tr.cls, byResource: tr.res, values: full, cut: tr.cut };
    }
  }
  const per = values(1, false, false);
  const points = Math.floor(SERIES_POINT_BUDGET / per);
  if (points < SANDBOX_TELEMETRY_MIN_POINTS) {
    return {
      error: `модель не запустится: даже ${SANDBOX_TELEMETRY_MIN_POINTS} точек ряда без разрезов — `
        + `${(per * SANDBOX_TELEMETRY_MIN_POINTS).toLocaleString('ru-RU')} значений при потолке `
        + `${SERIES_POINT_BUDGET.toLocaleString('ru-RU')} (${t.stations} станций). Разбей модель на участки`,
    };
  }
  return {
    points, byClass: false, byResource: false, values: points * per,
    cut: [...tries[tries.length - 1]!.cut, `точек ряда ${points} вместо ${SANDBOX_TELEMETRY_POINTS}`],
  };
}

/**
 * Шаг ряда под план (ревью 5а, MED-2): ядро считает точки как `окно / шаг` во
 * float — ровно на потолке выходило 100.00000000000001 и прогон падал, хотя план
 * «влезал». Шаг чуть увеличивается, пока ядро не насчитает не больше плана.
 */
export function telemetryBucket(window: number, plan: TelemetryPlan, net: SandboxNet): number {
  // В8 (ревью 9d7ca8a): движок крутит РАЗВЁРНУТУЮ сеть — оценка обязана видеть и скрытые шаги согласования
  net = expandHidden(net);
  const t = sandboxSeriesValues(net);
  const per = t.stations * (1 + (plan.byClass ? 4 * t.classes : 0) + (plan.byResource ? t.people : 0));
  let bucket = window / plan.points;
  for (let k = 0; k < 8 && (window / bucket) * per > SERIES_POINT_BUDGET; k++) bucket *= 1 + 2 ** -40;
  return bucket;
}

import type { Task, Config } from '@ops/tasks';
import {
  kingmanWqMultiServer, departureScv, poolingBounds, cobhamWq, conservationCheck,
  erlangA, psaSchedule, averagingTrap,
  type Estimate, type RateEstimate, type Diagnosis, type PoolingVerdict,
  type PriorityResult, type ConservationResult, type PriorityClass,
  type ErlangAResult, type SchedulePsaResult, type ScheduleShape,
} from '@ops/analytic';

/* ───────────────────────── Типы ───────────────────────── */

export const SANDBOX_SINK = 'SINK';
export const SANDBOX_SRC = 'SRC';
/** Ф29: мёртвая очередь. Узел появляется в сети, как только есть ребро с политикой повторов. */
export const SANDBOX_DLQ = 'DLQ';

/** Пауза перед повтором: без паузы повтор при отказе «занято» бесполезен (см. Ф29). */
export type SandboxBackoff =
  | { kind: 'const'; delay: number }
  | { kind: 'expo'; base: number; factor?: number; cap?: number; jitter?: 'none' | 'full' };

/** Политика повторов на ребре: сколько раз пробуем и с какой паузой; исчерпали — в DLQ. */
export interface SandboxRetry {
  maxAttempts: number;
  backoff?: SandboxBackoff;
}

export interface SandboxEdge {
  /** id станции или 'SINK' */
  to: string;
  prob: number;
  /** Ф29: проход по ребру = попытка; исчерпание попыток уводит сущность в DLQ */
  retry?: SandboxRetry;
  /**
   * Ф54-cls: КОМУ доступно это ребро — список id классов. Без поля ребро общее.
   *
   * `prob` отвечает на вопрос «какая ДОЛЯ пойдёт сюда», и до этой фазы другого
   * ветвления не было: «срочные обслуживаются отдельной бригадой, обычные —
   * общей» собрать было нечем. Доли считаются по рёбрам, ОСТАВШИМСЯ доступными
   * классу, — закрытое ребро не съедает свою долю в пустоту.
   */
  classes?: string[];
  /**
   * У5: своя доля ребра у класса — `{ "R": 0.6 }`: заявки класса R идут сюда с долей 0.6
   * вместо общей `prob`. У каждого упомянутого класса доли по открытым ему рёбрам узла
   * в сумме — 1 (как Σprob). Ноль — ребро классу закрыто. Едет в движок как есть.
   */
  probByClass?: Record<string, number>;
  /**
   * У8: окна времени — ребро открыто только в `windows` внутри цикла `period` (сутки 24,
   * неделя 168; `[20, 8]` — через полночь). Едет в движок как есть; проверка — та же.
   */
  when?: TimeWindows;
  /** У9: проход по ребру ставит заявке метку пути («выдал без акта») */
  tag?: string;
  /**
   * У9: вес ребра для заявки с меткой вместо `prob` («без акта — разбор в 40%»). Первая
   * подходящая метка; сильнее доли класса. У каждой упомянутой метки доли выходов узла — 1.
   */
  probByTag?: Record<string, number>;
  /**
   * Ф4 (R3): собственный ключ ребра `e<n>` — с монотонного счётчика сети
   * (`SandboxNet.edgeSeq`), не переиспользуется. Живёт, пока у ребра те же
   * концы: сменились «откуда» или «куда», склеились дубли — ребро новое, ключ
   * новый (`settleEdgeKeys`). Движку не передаётся (`toNetworkCfg`), в хэши
   * сети не входит (`physicsNet`).
   */
  key?: string;
}

/** Б-354/Б-412: длина текста допущения «очередь до смены — норма» — одна граница у разбора файла и у поля в UI. */
export const QUEUE_UNTIL_SHIFT_MAX = 300;

export interface SandboxStation {
  id: string;
  label?: string;
  serviceMean: number;
  serviceCv: number;
  /**
   * Калькулятор 11.11: ФОРМА разброса при той же паре «среднее + cv». Без поля — 'lognormal' (как было:
   * длинный хвост, меньше коротких). 'gamma' — как в калькуляторах очередей: при cv = 1 ровно экспонента
   * (Эрланг совпадает), при cv < 1 — Эрланг-k. Форма меняет ожидание (M/M/3 ρ=0.73: −12% у логнормали).
   * Б-51: 'weibull' — Вейбулл по той же паре. Б-507: 'quantiles' — эмпирическая форма по `serviceQuantiles`.
   */
  shape?: DistShape;
  /**
   * Б-507: ЭМПИРИЧЕСКАЯ форма времени работы — точки `[q, x]` (q от 0 до 1, x в единицах модели), обычно из
   * журнала (`ops apply-fit`). Действует только при `shape: 'quantiles'`. Точки задают ФОРМУ, `serviceMean` —
   * масштаб: время = x · serviceMean / (среднее точек). Поменяли serviceMean — квантили растянулись пропорционально.
   * Разброс задают сами точки; `serviceCv` держится равным их cv (его читают формулы — Кингман, Эрланг).
   */
  serviceQuantiles?: Array<[number, number]>;
  servers: number;
  /**
   * Ф50-Б2: РАСПИСАНИЕ СМЕН. Без него `servers` работает круглосуточно — модель,
   * в которой «7 человек в штате» и «7 человек в смене» одно и то же.
   *
   * Ступень действует ДО момента `until`; при `period` расписание циклическое
   * (сутки/неделя). За последней ступенью приборов НЕТ — молчаливое продление
   * смены превратило бы ночь в рабочее время.
   */
  staffing?: { steps: Array<{ until: number; servers: number }>; period?: number; breaks?: StaffingBreak[] };
  /**
   * П2.3 / Б-29: ДОРАБОТАТЬ ОЧЕРЕДЬ после конца смены — уходящие остаются, пока в очереди есть ждущие; разобрав,
   * уходят. Без поля — пришедший к концу смены ждёт утра. Только у шага со своими людьми и сменами (или календарём).
   */
  finishQueue?: boolean;
  /**
   * П2.2: ТЕМП шага по времени суток — множитель длительности по моменту начала работы (`factor` до `until`, по
   * циклу `period`; за последней ступенью — 1). «К вечеру приём на 20% дольше» = `{ until: 17, factor: 1 }, { until: 21, factor: 1.2 }`.
   */
  servicePace?: { steps: Array<{ until: number; factor: number }>; period?: number };
  /**
   * П2.4: ПРЕРЫВАНИЕ ПО ПРИОРИТЕТУ. Нет поля — «срочная ждёт» (невытесняющий приоритет классов).
   * `resume` — срочная прерывает, прерванная потом ДОДЕЛЫВАЕТ остаток; `repeat` — прерванная начинает
   * ТУ ЖЕ работу ЗАНОВО (сделанное выброшено). Нужны классы с разными приоритетами; на пуле людей — нет.
   */
  preemption?: 'resume' | 'repeat';
  /** П2.4: цена прерывания временем — переналадка при каждом возврате прерванной заявки на шаг (ч, ≥ 0) */
  preemptionSetup?: number;
  /**
   * П2.5: НАБОР шага — id совместных ресурсов (`SandboxNet.assets`: кабинет / станок / подъёмник), по единице
   * каждого. Работа начинается, только когда свободны и исполнитель, и все ресурсы набора (захват сразу).
   */
  needs?: string[];
  /**
   * U2-П9 (Б-860): УДЕРЖАНИЕ НА ОТРЕЗКЕ ПУТИ — ресурсы из `needs`, которые заявка уносит с шага и держит, пока не
   * пройдёт шаг с `release` (или не покинет систему): кресло стоматолога, бокс автосервиса, стол ресторана. Пока
   * держит, шаги по пути ничего не захватывают (проверка — та же, что у движка, `heldSpanProblem`). Нет поля — как было.
   */
  keep?: string[];
  /** U2-П9 (Б-860): отдать удерживаемые ресурсы (`keep` шага выше), уходя с этого шага. Нет поля — ничего не отдаётся */
  release?: string[];
  /**
   * U2-П9 (Б-861): СВОЁ ТЕРПЕНИЕ ШАГА — среднее (экспонента, как у источника): сколько клиент готов ждать в очереди
   * ИМЕННО этого шага («у стойки — 10 мин», «мастера — 2 дня»). Ожидание здесь общий бюджет `source.patienceMean`
   * не тратит. Нет поля (или ≤ 0) — очередь шага по общему бюджету, как было.
   */
  patienceMean?: number;
  /**
   * U3-П13 (Б-867, Б-64): ФОРМА ТЕРПЕНИЯ — вместо экспоненты (нет поля — экспонента, прежнее бит-в-бит): 'lognormal' |
   * 'gamma' | 'weibull' со средним `patienceMean` и разбросом `patienceCv` (оба обязательны). Реальное терпение редко
   * «без памяти»: в колл-центрах и на стойках уходят не сразу, а после порога (Вейбулл с cv < 1) или с длинным хвостом
   * терпеливых (логнормаль). Эталон Erlang A — только для экспоненты: при форме — отказ эталона.
   */
  patienceShape?: PatienceShape;
  patienceCv?: number;
  /**
   * Ф50-Б3: станция не имеет своих приборов, а берёт людей из общего пула
   * (`SandboxNet.resources`). Тогда `servers` не действует, а смены принадлежат
   * ЧЕЛОВЕКУ, а не станции.
   */
  staffedBy?: 'pool';
  /** ёмкость входного буфера; undefined = ∞ */
  inputCap?: number;
  /** Д4: ставка одного человека шага за единицу модельного времени (ФОТ; не физика — вне хэша сценария) */
  rate?: number;
  /**
   * Фаза 8: порядок очереди — `oldest`: «старое (дольше в системе) — первым»;
   * с классами — внутри класса («срочное → документы → старое»). Нет поля — FIFO.
   */
  order?: 'oldest';
  /**
   * У7: как работа станции пула делится между людьми — `priority` (порядок людей) или
   * `owner` (заявка закреплена за человеком по долям и ждёт именно его). Нет поля — любой
   * свободный, быстрые первыми. Едет в движок как есть; проверка — та же, что в движке.
   */
  dispatch?: StationCfg['dispatch'];
  /**
   * Фаза 11: шаг — КОНТРОЛЬ находки (предотвращает / обнаруживает / исправляет).
   * Физика — обычной станции: цену контроля (время, очередь, P95) считает DES.
   */
  control?: { findingId: string; kind: 'prevent' | 'detect' | 'correct' };
  /** В8: после шага части заявок нужно согласование (кто, сколько, какой доле) — см. `approval.ts` */
  approval?: SandboxApproval;
  /** В7: после шага части заявок нужно решение планёрки (ритм, время, доля) — см. `meeting.ts` */
  meeting?: SandboxMeeting;
  /** П3а: шаг делает (или помогает делать) ИИ-агент — скорость, цена вызова, переделка, эскалация (`agent.ts`) */
  agent?: SandboxAgent;
  /** П3а: подзадачи шага с долями времени (Σ timeShare = 1 — L023); в режиме агента assist агент берёт свои */
  subtasks?: SandboxSubtask[];
  /** П3а/П3б: пригодность шага для агента; физику меняет только `bypassShare` (режим assist) */
  agentFit?: SandboxAgentFit;
  /** П10: отдел шага — id из `SandboxNet.departments` (орг-структура, не физика: в движок и в хэш не идёт) */
  department?: string;
  /**
   * Б-354 (решение владельца «а», 24.11): ПРИНЯТОЕ ДОПУЩЕНИЕ — в часы, когда у шага людей 0, а заявки приходят,
   * очередь копится до начала смены, и это НОРМА (склад, банк: ночью копится до утра). Текст — почему. Не физика:
   * в движок и в хэш сценария не идёт; L004 не исчезает, а говорит «принятое допущение», список допущений его
   * называет. Нет поля — L004 как раньше.
   */
  queueUntilShift?: string;
  out: SandboxEdge[];
}

/**
 * Ф50-Б3 — ЧЕЛОВЕК в модели. Не «прибор станции», а сущность, которую станции
 * делят между собой: один сотрудник сидит на нескольких направлениях и на
 * каждом работает со своей скоростью.
 */
export interface SandboxResource {
  id: string;
  label?: string;
  /** станция → относительная скорость (1 — как задано у станции, 2 — вдвое быстрее) */
  skills: Record<string, number>;
  /**
   * U2-П2 (Б-505): СВОЙ РАЗБРОС человека на шаге — станция → cv (≥ 0). Время человека — та же форма, что у шага,
   * со средним `serviceMean ÷ скорость` и ЭТИМ cv (обычно из журнала: `ops apply-fit --performers speed+cv`).
   * Нет поля (или шага в нём) — время шага ÷ скорость, как прежде, бит-в-бит. У шага с формой по квантилям — отказ.
   */
  skillCv?: Record<string, number>;
  /**
   * смена ЧЕЛОВЕКА: ступени со значением 1 (в смене) или 0 (нет).
   * У6: `presence` — вероятность выйти на эту ступень (0; 1]; `onCall` — вне смены (0)
   * человек «по звонку»: берёт работу с задержкой отклика (распределение времени).
   */
  staffing?: {
    steps: Array<{ until: number; servers: number; presence?: number; onCall?: Dist }>;
    period?: number;
    /** П2.3: перерыв (обед) одной записью — на `[from, to)` в смене `servers` (0 или 1; по умолчанию 0) */
    breaks?: StaffingBreak[];
  };
  /**
   * Ф50-Б4: сколько дел человек ведёт ОДНОВРЕМЕННО (1 — по одному). Дела делят
   * его скорость: пять диалогов — каждому пятая часть внимания.
   */
  concurrency?: number;
  /** Д4: ставка человека за единицу модельного времени (ФОТ; не физика — вне хэша сценария) */
  rate?: number;
  /** связность присутствия: одно случайное число на блок этой длины (сутки — 24) — «не вышел сегодня», а не «мигает» каждый час */
  presenceBlock?: number;
  /** Ф50-Б4: цена подхвата нового дела, когда руки уже заняты (в единицах времени) */
  switchCost?: number;
  /**
   * Фаза 6 (§3в.5): исполнитель ВНЕШНИЙ — работает на наших шагах (перевозчик
   * сам раскладывает, взвешивает, сканирует); доступность задаётся сменой, как
   * у своих. Паспорт физику не меняет.
   */
  external?: ExternalParty;
  /** П3б (Б-90): исполнитель — ИИ-агент (нет поля — человек); скорость — `skills` */
  executorType?: 'human' | 'agent';
  /** П3б: исход прохода агента (переделка, эскалация), цена вызова, паспорт — `agent.ts` */
  agent?: SandboxPoolAgent;
  /** П10: домашний отдел человека — id из `SandboxNet.departments` (не физика: в движок и в хэш не идёт) */
  department?: string;
  /** Б-175: доход человека (перекрывает доход его роли `departments[].income`); не физика — вне хэша и движка */
  income?: RoleIncome;
}

/**
 * Ф50-Б5 — правило «ЕСЛИ … ТО придержать запуск».
 *
 * `above` — при каком значении включиться, `below` — при каком отпустить. Два
 * порога, а не один: с одним правило дребезжит на каждой заявке.
 */
export interface SandboxRule {
  id: string;
  /** за чем следим: очередь станции или незавершёнка целиком (CONWIP) */
  watch: { kind: 'queue'; station: string } | { kind: 'wip' };
  above: number;
  below?: number;
  /**
   * В4: реакция. Нет поля — «придержать вход» (верёвка, как было). `staff` — пока правило включено, на шаге
   * `station` на `add` человек больше (только шаг со своими людьми, не пула).
   */
  react?: { kind: 'staff'; station: string; add: number };
  /** В4: задержка реакции, ед. времени (заметили → позвонили → вышли). Нет поля — мгновенно. */
  delay?: number;
}

/**
 * Пункт 1 (калибровка сдвига клиента): приход по записи Проектировщика = запись движка + два КАЛИБРУЕМЫХ числа.
 * L' = lateShift + lateScale · L — сдвиг и растяжка распределения опоздания клиента к плану. Числа — свои поля, а не
 * правка точек: у них есть метка и вилка (`source.lateShift`, `class.<id>.lateScale`), их перебирает перебор и
 * подгоняет калибровка, а форма распределения (точки замера) остаётся как записана. В движок не едут: `toNetworkCfg`
 * применяет их к `lateness` (`engineAppointment`).
 */
export interface SandboxAppointment extends AppointmentCfg {
  /** сдвиг, ч, любой знак; по умолчанию 0 */
  lateShift?: number;
  /** растяжка, > 0; по умолчанию 1 */
  lateScale?: number;
}

/**
 * Почему сдвиг/растяжку нельзя приложить (null — можно). exponential/lognormal — носитель ≥ 0, сдвиг вывел бы его
 * за ноль: такой формы в движке нет — сдвиг у них только 0 (растяжка — честно: mean·k, cv тот же).
 */
export function lateTransformProblem(a: SandboxAppointment): string | null {
  if (a.lateShift !== undefined && !(typeof a.lateShift === 'number' && Number.isFinite(a.lateShift))) return `lateShift: ${String(a.lateShift)} — нужно конечное число (часы, любой знак)`;
  if (a.lateScale !== undefined && !(typeof a.lateScale === 'number' && Number.isFinite(a.lateScale) && a.lateScale > 0)) return `lateScale: ${String(a.lateScale)} — нужно число > 0`;
  const k = a.lateness?.kind;
  if ((a.lateShift ?? 0) !== 0 && (k === 'exponential' || k === 'lognormal')) {
    return `lateShift ${a.lateShift} при сдвиге ${k}: носитель ${k} ≥ 0, сдвиг такой формы не выразить — задайте lateness как empirical (точки квантилей) или deterministic`;
  }
  // ревью e276393 L2: после преобразования числа могут уйти в бесконечность (lateScale 1e307) — диагноз до прогона
  if (a.lateShift !== undefined || a.lateScale !== undefined) {
    const b = a.lateShift ?? 0;
    const k = a.lateScale ?? 1;
    const d = a.lateness;
    const t: ShiftDist | null = d?.kind === 'empirical' ? { kind: 'empirical', points: d.points.map(([q, x]) => [q, b + k * x] as [number, number]) }
      : d?.kind === 'deterministic' ? { kind: 'deterministic', mean: b + k * d.mean } : null;
    if (t !== null) {
      try { validateShiftDist(t); } catch (e) { return `после lateShift/lateScale сдвиг негоден: ${e instanceof Error ? e.message : String(e)}`; }
    }
  }
  return null;
}

/** Запись для движка: без полей — копия как есть (байт-в-байт прежнее); с полями — преобразованный `lateness`. */
export function engineAppointment(a: SandboxAppointment): AppointmentCfg {
  if (a.lateShift === undefined && a.lateScale === undefined) return structuredClone(a);
  const why = lateTransformProblem(a);
  if (why !== null) throw new Error(`приход по записи: ${why}`);
  const { lateShift, lateScale, ...rest } = structuredClone(a);
  const b = lateShift ?? 0;
  const k = lateScale ?? 1;
  const d = rest.lateness;
  const lateness: ShiftDist = d.kind === 'empirical'
    ? { kind: 'empirical', points: d.points.map(([q, x]) => [q, b + k * x] as [number, number]) }
    : d.kind === 'deterministic' ? { kind: 'deterministic', mean: b + k * d.mean }
      // exponential / lognormal: сдвиг здесь 0 (`lateTransformProblem`), растяжка — mean·k, cv не меняется
      : { ...d, mean: k * d.mean };
  return { ...rest, lateness };
}

/** Калькулятор 11.11: форма разброса по «среднее + cv» — см. `shape` у источника, шага и дороги. */
export type DistShape = 'lognormal' | 'gamma' | 'weibull' | 'quantiles';
/** U3-П13 (Б-867): форма терпения (без поля — экспонента) */
export type PatienceShape = 'lognormal' | 'gamma' | 'weibull';
export const PATIENCE_SHAPES: readonly PatienceShape[] = ['lognormal', 'gamma', 'weibull'];
/** U3-П13 (Б-867): распределение терпения — экспонента (прежнее) или форма со средним и cv */
export function patienceDist(mean: number, shape: PatienceShape | undefined, cv: number | undefined): Dist {
  if (shape === undefined || cv === undefined) return { kind: 'exponential', mean };
  return shapedDist(shape, mean, cv);
}
export const DIST_SHAPES: readonly DistShape[] = ['lognormal', 'gamma', 'weibull', 'quantiles'];
/** Б-507: форма по квантилям — только у времени работы шага (у прихода и дороги точек нет) */
export const MEAN_CV_SHAPES: readonly DistShape[] = ['lognormal', 'gamma', 'weibull'];
/** человеческое имя формы — для отчётов и предупреждений */
export const SHAPE_WORD: Readonly<Record<DistShape, string>> = {
  lognormal: 'логнормаль', gamma: 'гамма', weibull: 'Вейбулл', quantiles: 'по квантилям журнала',
};
/**
 * Распределение по среднему и cv в выбранной форме; без формы — логнормаль (прежнее поведение бит-в-бит).
 * Б-507: 'quantiles' с точками — эмпирическая форма, масштаб `mean`; без точек (кривой файл) — валидация не
 * пропустит, здесь — громкий отказ, а не тихая логнормаль.
 */
export function shapedDist(shape: DistShape | undefined, mean: number, cv: number, points?: Array<[number, number]>): Dist {
  if (shape === 'gamma') return { kind: 'gamma', mean, cv };
  if (shape === 'weibull') return { kind: 'weibull', mean, cv };
  if (shape === 'quantiles') {
    if (points === undefined) throw new Error('форма «по квантилям» без точек (serviceQuantiles)');
    return { kind: 'quantiles', mean, points };
  }
  return { kind: 'lognormal', mean, cv };
}
/** Б-72: при cv = 1 форма — ровно экспонента? (gamma и Вейбулл — да; логнормаль и квантили — нет) */
export function isExpAtCv1(shape: DistShape | undefined): boolean {
  return shape === 'gamma' || shape === 'weibull';
}

export interface SandboxSource {
  /**
   * Средняя интенсивность. При заданном `profile` остаётся ОРИЕНТИРОМ для
   * аналитических оценок и валидации, но поток порождается профилем: смешивать
   * их нельзя, иначе «средняя загрузка» и фактическая расходятся молча.
   */
  lambda: number;
  cv: number;
  /**
   * Калькулятор 11.11: ФОРМА разброса при той же паре «среднее + cv». Без поля — 'lognormal' (как было:
   * длинный хвост, меньше коротких). 'gamma' — как в калькуляторах очередей: при cv = 1 ровно экспонента
   * (Эрланг совпадает), при cv < 1 — Эрланг-k. Форма меняет ожидание (M/M/3 ρ=0.73: −12% у логнормали).
   */
  shape?: DistShape;
  /** явный вход; по умолчанию — первая станция */
  route?: string;
  /**
   * Ф25: нестационарный спрос. Без него вопрос «выдержим ли утренний пик» задать
   * нельзя в принципе — движок считал только постоянную λ.
   *
   * ⚠ Замер Ф25: средняя интенсивность ПРЯЧЕТ пик. При одинаковой λ̄ ровный поток
   * и поток с трёхкратным пиком дают p95 ожидания, различающийся в 3.7–6.8 раза,
   * а средняя загрузка отличается меньше чем на 3%. Поэтому при заданном профиле
   * ρ и throughput перестают быть индикаторами здоровья.
   */
  profile?: RateProfile;
  /**
   * Ф50-Б1: СРЕДНЕЕ ТЕРПЕНИЕ клиента — сколько он готов прождать в очередях,
   * прежде чем уйти не обслуженным. Не задано (или ≤0) = ждёт сколько угодно,
   * то есть сегодняшнее поведение.
   *
   * Терпение экспоненциально (модель Erlang A): это и допущение классики, и
   * единственный вид, для которого у нас есть ТОЧНЫЙ эталон. Разброс терпения
   * отдельным полем не задаётся — иначе оверлей молча остался бы без эталона.
   *
   * ⚠ Почему это меняет диагноз: без терпения перегрузка (ρ≥1) выглядит как
   * «очередь растёт до бесконечности», и лечится буфером. С терпением та же
   * перегрузка — это ПОТЕРЯ клиентов при конечной очереди, и буфер тут не
   * помогает вовсе. Разные болезни с одинаковым ρ.
   */
  patienceMean?: number;
  /**
   * U3-П13 (Б-867, Б-64): ФОРМА ТЕРПЕНИЯ — вместо экспоненты (нет поля — экспонента, прежнее бит-в-бит): 'lognormal' |
   * 'gamma' | 'weibull' со средним `patienceMean` и разбросом `patienceCv` (оба обязательны). Реальное терпение редко
   * «без памяти»: в колл-центрах и на стойках уходят не сразу, а после порога (Вейбулл с cv < 1) или с длинным хвостом
   * терпеливых (логнормаль). Эталон Erlang A — только для экспоненты: при форме — отказ эталона.
   */
  patienceShape?: PatienceShape;
  patienceCv?: number;
  /**
   * Ф50-Б6: КЛАССЫ заявок. Отсутствие поля = все заявки одинаковы.
   * `share` — доля потока (нормируется), `priority` — меньше значит важнее,
   * `serviceMean` — своё время обслуживания (без него берётся τ станции).
   *
   * ⚠ Приоритет не создаёт мощность: он перекладывает ожидание между классами,
   * и взвешенная сумма фиксирована законом сохранения Клейнрока.
   */
  classes?: SandboxClass[];
  /**
   * ПРИХОД ПО ЗАПИСИ (private reference case): поток (λ / профиль) порождает ПЛАНОВЫЕ времена T, фактический
   * приход A = max(0, T + L), L ~ `lateness` (может быть < 0). Прогон меряет «опоздание к плану» =
   * момент `measureAt` − T (по умолчанию — конец шага входа). Нет поля — поток как раньше.
   * У класса — своё поле перекрывает это.
   */
  appointment?: SandboxAppointment;
}

export interface SandboxClass {
  id: string;
  share: number;
  priority: number;
  /** своё среднее время обслуживания; без него — как у станции */
  serviceMean?: number;
  /**
   * Ревью Б6 (MEDIUM, найдено Codex): свой РАЗБРОС обслуживания. Без него класс
   * вынужденно наследовал cv станции, а в законе сохранения второй момент
   * `E[S²] = mean²(cv²+1)` — половина формулы: «инцидент дольше и НЕПРЕДСКАЗУЕМЕЕ
   * плановой заявки» выразить было нечем.
   */
  serviceCv?: number;
  /**
   * У5 (план universal-tools, механизм 3; private reference case): СВОЙ ПРОФИЛЬ ПРИХОДА класса по
   * часам (λ(t)). Класс с профилем идёт в движок отдельным источником (`SRC_<id>`) —
   * так выдачи и возвраты приходят каждый в своё время, а не одной смесью с постоянными
   * долями (на кейсе смесь сдвигала p95 до 6%). Нет поля — класс в общем потоке, как было.
   * При профиле `share` не действует: интенсивность класса задаёт профиль.
   */
  profile?: RateProfile;
  /** ПРИХОД ПО ЗАПИСИ у класса (выдачи и приёмки опаздывают по-разному); см. `SandboxSource.appointment` */
  appointment?: SandboxAppointment;
}

/**
 * Ф41: откуда взялось число узла. Оценки блока A приходят ТРОЙКАМИ
 * (значение, интервал, n), а сеть хранит одну точку — без этого поля вся
 * неопределённость замера умирает на границе `netFromEstimates`, и артефакт
 * решения звучит увереннее, чем данные позволяют.
 */
export interface StationProvenance {
  /** id станции в сети (после обрезки имени узла лога до 24 символов) */
  id: string;
  /** исходное имя узла в логе */
  logNode: string;
  records: number;
  serviceMean?: Estimate;
  serviceCv?: Estimate;
  /** λ узла — у входной станции совпадает с λ источника сети */
  lambda?: RateEstimate;
  arrivalCv?: Estimate;
  /** наблюдённый максимум одновременности: оценка числа приборов СНИЗУ */
  observedConcurrency?: number;
}

/**
 * U3-П5 (Б-50): разбиение журнала, записанное В СЕТИ. Раньше discover/log --holdout и backtest --holdout были согласованы
 * только одинаковой долей: при разных долях (или backtest без флага) сверка шла и по тем заявкам, по которым строилась
 * схема, — «строил и сверял на одном» не ловилось. Описание, не физика: в движок и в хэш сценария не входит.
 */
export interface SandboxLogSplit {
  /** доля поздней (отложенной) части */
  holdout: number;
  /** момент среза — секунды АБСОЛЮТНО: эпоха Unix у ISO-журнала, метки как есть у числового */
  cut: number;
  /** вид меток журнала: срез ISO-журнала с числовым журналом не сравнивается */
  iso: boolean;
  /** единица числового журнала (--unit; нет — секунды): срез в другой единице не сравнивается */
  unit?: string;
  trainCases: number;
  testCases: number;
  /** срез словами (ISO-метка или «N с») */
  label: string;
}

export interface SandboxProvenance {
  kind: 'log-import';
  /** сколько записей лога участвовало */
  records: number;
  window: { from: number; to: number };
  stations: StationProvenance[];
  /** что ДОПУЩЕНО, а не измерено (топология, число приборов, cv по умолчанию) */
  assumptions: string[];
  /** диагнозы честности блока A — «stop» обязан подниматься в шапку артефакта */
  diagnoses: Diagnosis[];
}

/**
 * Ф27 — расщепитель: заявка уходит по ВСЕМ ветвям сразу. Отличие от `out` с
 * вероятностями принципиальное: там XOR (одна из), здесь AND (все).
 */
export interface SandboxFork {
  id: string;
  label?: string;
  /** станции-ветви; порядок = индекс ветви в метриках барьера */
  branches: string[];
}

/**
 * Ф53 — УЗЕЛ-ЗАДЕРЖКА: дорога, доставка, выдержка. Единица едет своё время и
 * уходит дальше; очереди там нет, приборов бесконечно много.
 *
 * Отдельный вид узла, а не станция с большим `servers`: у станции загрузка и
 * очередь есть по определению, и пока плечо доставки моделировали ею, модель
 * приписывала дороге узкое место, которого в ней не бывает.
 */
export interface SandboxTransit {
  id: string;
  label?: string;
  /** среднее время в пути */
  meanTime: number;
  /** коэффициент вариации времени в пути; 0 — ровно `meanTime` */
  cv: number;
  /**
   * Калькулятор 11.11: ФОРМА разброса при той же паре «среднее + cv». Без поля — 'lognormal' (как было:
   * длинный хвост, меньше коротких). 'gamma' — как в калькуляторах очередей: при cv = 1 ровно экспонента
   * (Эрланг совпадает), при cv < 1 — Эрланг-k. Форма меняет ожидание (M/M/3 ρ=0.73: −12% у логнормали).
   */
  shape?: DistShape;
  out: SandboxEdge[];
  /**
   * Фаза 6 (§3в.5): ВНЕШНИЙ участник — «чёрный ящик» (перевозчик, банк, госорган):
   * срок с разбросом (это и есть дорога), договор и риск; внутренностей нет.
   * Паспорт физику не меняет — движку не передаётся.
   */
  external?: ExternalParty;
  /**
   * Фаза 8 — ПАРТИЯ (рейс): копить до `size`, до `timeout` от первой или до
   * отправления по расписанию (`period`, первое в `offset`); уходит целиком.
   */
  batch?: { size?: number; timeout?: number; period?: number; offset?: number };
  /** Фаза 8 — МЕСТО: вместимость (в пути + ждут рейса + ждут разгрузки); полное блокирует/отказывает */
  capacity?: number;
  /**
   * Б-178: отдел дороги — id из `SandboxNet.departments` (не физика: в движок и в хэш не идёт). Время в пути идёт в
   * отдел дороги, когда путь шаг → дорога → шаг однозначен; без поля — «на стыке» / «вне шагов», как было.
   */
  department?: string;
}

/** Паспорт внешнего участника: кто, договор, риск. */
export interface ExternalParty {
  /** кто (роль/компания; без персональных данных) */
  party: string;
  /** договорный срок, в тех же единицах времени, что сеть; undefined — договора о сроке нет */
  contractTime?: number;
  /** договор: номер/пункт/ссылка — текстом */
  contract?: string;
  /** риск словами (срыв, штраф, зависимость от одного поставщика) */
  risk?: string;
}

/** Ф27 — барьер: ждёт ветви одного родителя и выпускает ОДНУ заявку дальше. */
export interface SandboxJoin {
  id: string;
  label?: string;
  /** сколько ветвей дождаться («m из k»); undefined = все */
  require?: number;
  out: SandboxEdge[];
}

/**
 * БИЗНЕС-ОПИСАНИЕ УЗЛА — язык, на котором процесс читает не инженер.
 *
 * Зачем отдельной секцией, а не полями станции. Физика (`serviceMean`, `servers`,
 * `out`) описывает, КАК течёт поток; здесь — ЧТО это за работа и как понять, что
 * она сделана. Смешать их в одном объекте значит потерять границу: правка
 * названия начнёт выглядеть правкой модели, а diff двух версий перестанет
 * отвечать на вопрос «изменилась физика или только формулировки».
 *
 * Появилось ради связки с GPI: у его узла 20 полей, и 14 из них модель
 * конструктора не заполняла вовсе. Пустые поля GPI молча подставляет («Новая
 * функция», stage 0, cost 0) — карта отрисовывается и оказывается пустой по
 * смыслу, а это ровно тот класс вранья, против которого стоит весь инструмент.
 *
 * ⚠ ЧЕГО ЗДЕСЬ НЕТ И НЕ БУДЕТ: стоимости и срока ПОСТРОЙКИ функции. Решение
 * владельца — они ведутся в GPI и обязаны пережить загрузку модели. Значит
 * выгрузка из конструктора — СЛИЯНИЕ по id, а не замена узла целиком.
 */
export interface BusinessInfo {
  /** человеческое название: «Приёмка заявок», а не «S1» */
  title?: string;
  /** домен/ветка бизнеса — группировка, которой в физике нет */
  branch?: string;
  /** что появляется на выходе этой работы */
  outcome?: string;
  /** что именно сдаётся дальше по цепочке */
  deliverable?: string;
  /** как понять, что работа принята (критерий, а не пожелание) */
  acceptance?: string;
  /** видит ли это клиент снаружи */
  clientVisible?: boolean;
  /**
   * Шаг 4 связки: работу на этом узле делают ЛЮДИ.
   *
   * Флаг нужен ровно для одной метрики GPI — «Ручной труд, ч/мес». Физика
   * приборов у бота и у оператора одинакова, и различить их движок не может:
   * `rho × servers` — это «сколько приборов занято в среднем», а вопрос бизнеса
   * «сколько человеко-часов освободит автоматизация». Без флага ручные часы
   * пришлось бы либо выдумывать всем узлам (тогда агрегат GPI «освобождено
   * ч/мес» врёт на автоматических шагах), либо не выгружать вовсе.
   *
   * Отсутствие флага = «не сказано», и метрика уезжает ПУСТОЙ, а не нулём:
   * ноль у GPI читается как «ручного труда нет».
   */
  manual?: boolean;
  /**
   * U3-P9 (этап 12): ТИП ШАГА для отраслевых приоров — явная метка человека («приём-врача», «мойка»), не догадка LLM.
   * Не физика (вне движка). Нет поля — шаг в приоры не идёт.
   */
  stepType?: string;
  /** U3-P9: тип выхода шага по id цели («SINK» → «неявка») — доля этого выхода идёт в приор маршрута */
  routeTypes?: Record<string, string>;
}

/**
 * П2.3: ПЕРЕРЫВ внутри смены одной записью (обед): на `[from, to)` внутри цикла смены в смене `servers` (по
 * умолчанию 0). Ровно то же, что ручные ступени «до обеда / обед / после».
 */
export interface StaffingBreak { from: number; to: number; servers?: number }

/**
 * П10: ОТДЕЛ. Сейчас — id и название. Открыт для расширения (цели/KPI, структура дохода ролей, требования роли):
 * новые ключи ложатся сюда, привязка к шагам и людям — по их id (`stations[].department`, `resources[].department`).
 */
export interface DepartmentDef {
  id: string;
  title?: string;
  /** Б-175: доход роли (оклад, надбавка за роль, сдельная часть шагов) — у людей отдела, если у человека нет своего */
  income?: RoleIncome;
  /** Б-175: что роль требует: присутствие (доля окна прогона, Б-441) и/или снятие с шагов (обычно продающих) */
  requires?: RoleRequires;
  /** Б-175: роль-источник — отдел, из которого берут людей на эту роль (сравнение дохода «нужная роль против источника») */
  drawnFrom?: string;
}

/**
 * Б-175 (умолчание, подтвердить владельцу): ДОХОД роли или человека за МЕСЯЦ. Не физика — только отчёт/explain/линтер.
 * Итог = base × (1 + roleBonusPct/100) + Σ сдельных частей; сдельная часть шага за месяц = взято заявок на шаге
 * (журнал прогона) × (perItem | value × pctOfValue/100) × share. Месяц = неделя × 52/12 (нужен `costs.unitsPerWeek`).
 */
export interface RoleIncome {
  /** оклад за месяц */
  base?: number;
  /** надбавка за роль, ПРОЦЕНТЫ оклада (15 — «+15 %») */
  roleBonusPct?: number;
  /** сдельная часть: от действия на шаге */
  piece?: RolePiece[];
}

export interface RolePiece {
  step: string;
  /** деньги за одну заявку шага */
  perItem?: number;
  /** процент от стоимости продажи на шаге (10 — 10 %); стоимость одной продажи — `value` */
  pctOfValue?: number;
  value?: number;
  /** доля заявок шага, на которых действие случается (продажа страховки не на каждой выдаче); по умолчанию 1 */
  share?: number;
}

export interface RoleRequires {
  /** доля ВСЕГО окна прогона (не доля смены), которую человек роли обязан быть на месте (1 — всегда в офисе);
   *  факт считается так же — доля окна, поэтому 1 недостижима без часов смены на всё окно (Б-441, вариант 1) */
  presence?: number;
  /** шаги, с которых роль снята (обычно продающие) — их сдельная часть роли не достаётся */
  offSteps?: string[];
}

export interface SandboxNet {
  source: SandboxSource;
  stations: SandboxStation[];
  /**
   * П2.3: КАЛЕНДАРЬ — праздники и закрытые дни поверх недельного профиля: `closedDays` (номер суток от старта,
   * 0 — первые; длина суток `day`, по умолчанию 24) и/или интервалы `closed` [from, to) от старта. В закрытое
   * время приходов нет и людей нет ни на одном шаге. Физика — в хэше. Без поля — прогон бит-в-бит.
   */
  calendar?: CalendarCfg;
  /** Ф50-Б3: общий пул людей; отсутствие поля = у каждой станции свои приборы */
  resources?: SandboxResource[];
  /** П2.5: совместные ресурсы (кабинет / станок / машина / подъёмник) — ёмкость и своё расписание; нет поля — их нет */
  assets?: AssetCfg[];
  /**
   * Ф50-Б5: правила «ЕСЛИ очередь выросла — ТО придержать запуск» («верёвка»
   * DBR/CONWIP). Поле условное: без него сеть идёт как прежде.
   */
  rules?: SandboxRule[];
  /** Ф27: параллельные ветки со сборкой; отсутствие поля = обычная сеть */
  forks?: SandboxFork[];
  joins?: SandboxJoin[];
  /**
   * Бизнес-описание узлов по id. Отсутствие поля = сеть чисто физическая, как
   * раньше: ни один существующий прогон не меняется.
   */
  business?: Record<string, BusinessInfo>;
  /**
   * П10: ОТДЕЛЫ — список задаёт пользователь (встроенного нет). Шаг ссылается `stations[].department`, человек —
   * `resources[].department` («домашний отдел»). Не физика: в движок и в хэш сценария не идёт. Нет поля — как раньше.
   * Отдельно от `business[].branch`: ветка — домен карты GPI (неизвестную GPI подменяет на «system»).
   */
  departments?: DepartmentDef[];
  /** Ф53: узлы-задержки (дорога); отсутствие поля = сеть считается как прежде */
  transits?: SandboxTransit[];
  /**
   * Ф41: происхождение параметров. ОТСУТСТВИЕ поля — отдельное состояние
   * («откуда числа, неизвестно»), а НЕ нулевая неопределённость: сеть, собранная
   * руками, не точнее сети, собранной по логу, — про неё просто ничего не известно.
   */
  provenance?: SandboxProvenance;
  /** U3-П5 (Б-50): срез журнала, по ранней части которого построены числа (discover/log --holdout); backtest сверяет */
  logSplit?: SandboxLogSplit;
  /**
   * У2: метки чисел «замер / условно / из интервью», источник и вилка (мин–макс) по пути
   * («S1.serviceMean», «source.lambda»). Описание, не физика: в движок не идёт, в хэш
   * сценария не входит. Нет поля — про происхождение ничего не сказано.
   */
  params?: Record<string, ParamMark>;
  /** У11: цели калибровки — замеры, к которым подгоняются допущения с вилкой (не физика, вне хэша) */
  calibration?: CalTarget[];
  /** А2: лента утверждений — сырые «кто что сказал» (не физика, вне хэша; в модель — только принятием) */
  claims?: Claim[];
  /** У12: цены находок — час ожидания по классу, пропуск шага (метка), потеря (не физика, вне хэша) */
  costs?: CostsSpec;
  /** рычаги оптимизации — правки с ценой в неделю (не физика, вне хэша) */
  levers?: Lever[];
  /** цель и бюджет оптимизации */
  optimize?: OptimizeSpec;
  /**
   * Ф4 (R1, R3, R10): монотонные счётчики id — удалённый id не переиспользуется
   * (значения переменных и слоёв, узел GPI удалённого S2 не достаются новому).
   * Отсутствие поля = счёт от наибольшего номера, который есть в сети.
   */
  idSeq?: number;
  edgeSeq?: number;
  personSeq?: number;
}

export interface SandboxIssue {
  severity: 'error' | 'warn';
  /** id узла, к которому относится (или undefined — общесистемное) */
  where?: string;
  text: string;
}

/** Стартовая сеть: SRC(λ=0.8, cv=1) → S1(mean=1, cv=1, c=1) → SINK. */
export function defaultSandboxNet(): SandboxNet {
  return {
    source: { lambda: 0.8, cv: 1 },
    stations: [
      { id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] },
    ],
  };
}

/** Вход источника: явный route или первая станция. */
export function sourceRoute(net: SandboxNet): string {
  return net.source.route ?? net.stations[0]?.id ?? '';
}

function cloneNet(net: SandboxNet): SandboxNet {
  return {
    source: {
      ...net.source,
      ...(net.source.profile ? { profile: JSON.parse(JSON.stringify(net.source.profile)) as RateProfile } : {}),
      ...(net.source.classes ? { classes: net.source.classes.map((c) => ({ ...c, ...(c.appointment ? { appointment: structuredClone(c.appointment) } : {}) })) } : {}),
      // приход по записи: точки сдвига и пороги — массивы, копия обязана быть глубокой
      ...(net.source.appointment ? { appointment: structuredClone(net.source.appointment) } : {}),
    },
    /*
     * 🔴 КОПИЯ ГЛУБОКАЯ (найдено независимым ревью): `{ ...s }` не копирует
     * `staffing`, поэтому расписание смен оставалось ОБЩИМ у копии, оригинала и
     * исходной сети. Замер: правка смены копии меняла смену в сети ДО правки —
     * то есть история отмены делила объекты с текущей моделью.
     * То же с `classes` ребра и с `retry`/`backoff`.
     */
    stations: net.stations.map((s) => ({
      ...s,
      ...(s.staffing ? { staffing: { ...s.staffing, steps: s.staffing.steps.map((x) => ({ ...x })), ...(s.staffing.breaks ? { breaks: s.staffing.breaks.map((b) => ({ ...b })) } : {}) } } : {}),
      ...(s.servicePace ? { servicePace: { ...s.servicePace, steps: s.servicePace.steps.map((x) => ({ ...x })) } } : {}),
      ...(s.needs ? { needs: [...s.needs] } : {}),
      ...(s.keep ? { keep: [...s.keep] } : {}), // U2-П9
      ...(s.release ? { release: [...s.release] } : {}), // U2-П9
      ...(s.dispatch ? { dispatch: structuredClone(s.dispatch) } : {}),
      ...(s.approval ? { approval: { ...s.approval } } : {}),
      ...(s.meeting ? { meeting: { ...s.meeting } } : {}),
      ...(s.agent ? { agent: { ...s.agent } } : {}),
      ...(s.subtasks ? { subtasks: s.subtasks.map((t) => ({ ...t })) } : {}),
      ...(s.agentFit ? { agentFit: { ...s.agentFit } } : {}),
      out: s.out.map((e) => ({
        ...e,
        ...(e.classes ? { classes: [...e.classes] } : {}),
        ...(e.probByClass ? { probByClass: { ...e.probByClass } } : {}),
        ...(e.when ? { when: structuredClone(e.when) } : {}),
        ...(e.probByTag ? { probByTag: { ...e.probByTag } } : {}),
        ...(e.retry ? { retry: { ...e.retry, ...(e.retry.backoff ? { backoff: { ...e.retry.backoff } } : {}) } } : {}),
      })),
    })),
    ...(net.resources
      ? {
        resources: net.resources.map((r) => ({
          ...r,
          skills: { ...r.skills },
          ...(r.skillCv ? { skillCv: { ...r.skillCv } } : {}), // U2-П2
          ...(r.external ? { external: { ...r.external } } : {}),
          ...(r.agent ? { agent: { ...r.agent } } : {}),
          ...(r.staffing ? { staffing: { ...r.staffing, steps: r.staffing.steps.map((x) => ({ ...x, ...(x.onCall ? { onCall: { ...x.onCall } } : {}) })), ...(r.staffing.breaks ? { breaks: r.staffing.breaks.map((b) => ({ ...b })) } : {}) } } : {}),
        })),
      }
      : {}),
    ...(net.assets ? { assets: net.assets.map((a) => structuredClone(a)) } : {}),
    ...(net.rules ? { rules: net.rules.map((r) => ({ ...r, watch: { ...r.watch }, ...(r.react ? { react: { ...r.react } } : {}) })) } : {}),
    // П2.3: календарь — массивы внутри, копия глубокая
    ...(net.calendar ? { calendar: structuredClone(net.calendar) } : {}),
    ...(net.forks ? { forks: net.forks.map((f) => ({ ...f, branches: [...f.branches] })) } : {}),
    ...(net.joins ? { joins: net.joins.map((j) => ({ ...j, out: j.out.map((e) => ({ ...e, ...(e.classes ? { classes: [...e.classes] } : {}), ...(e.probByClass ? { probByClass: { ...e.probByClass } } : {}), ...(e.when ? { when: structuredClone(e.when) } : {}), ...(e.probByTag ? { probByTag: { ...e.probByTag } } : {}) })) })) } : {}),
    /*
     * 🔴 ДОРОГИ И БИЗНЕС-ОПИСАНИЕ КОПИРУЮТСЯ ЗДЕСЬ, и это не формальность.
     * Замер: без этих строк `addStation` возвращал сеть, где `transits` стал
     * `undefined` — то есть ЛЮБАЯ правка конструктора (добавить станцию, ветку,
     * человека) молча стирала плечо доставки. Заметить это можно было только по
     * тому, что время цикла вдруг падало втрое.
     */
    ...(net.transits ? { transits: net.transits.map((t) => ({ ...t, ...(t.external ? { external: { ...t.external } } : {}), ...(t.batch ? { batch: { ...t.batch } } : {}), out: t.out.map((e) => ({ ...e, ...(e.classes ? { classes: [...e.classes] } : {}), ...(e.probByClass ? { probByClass: { ...e.probByClass } } : {}), ...(e.when ? { when: structuredClone(e.when) } : {}), ...(e.probByTag ? { probByTag: { ...e.probByTag } } : {}) })) })) } : {}),
    ...(net.business
      ? { business: Object.fromEntries(Object.entries(net.business).map(([id, b]) => [id, { ...b }])) }
      : {}),
    // провенанс переносится, а НЕ теряется при копии: устаревание ловится сверкой
    // значений в момент использования (`logic/uncertainty.ts`), а не удалением поля —
    // иначе любая безобидная правка (позиция, метка) стирала бы честную часть отчёта
    ...(net.provenance ? { provenance: net.provenance } : {}),
    ...(net.logSplit ? { logSplit: { ...net.logSplit } } : {}), // U3-П5 (Б-50)
    /*
     * 🔴 Честность 07.11 (замер): без этих строк «＋ шаг», «＋ ветка», удаление шага и сборка молча стирали
     * метки чисел (замер / условно / вилки), цены и единицу времени, рычаги, цели подгонки и оптимизатора —
     * у сети после `addStation` оставались только source, stations, idSeq.
     */
    ...(net.params ? { params: structuredClone(net.params) } : {}),
    ...(net.calibration ? { calibration: structuredClone(net.calibration) } : {}),
    ...(net.claims ? { claims: structuredClone(net.claims) } : {}),
    ...(net.costs ? { costs: structuredClone(net.costs) } : {}),
    ...(net.levers ? { levers: structuredClone(net.levers) } : {}),
    ...(net.optimize ? { optimize: structuredClone(net.optimize) } : {}),
    ...(net.idSeq !== undefined ? { idSeq: net.idSeq } : {}),
    ...(net.edgeSeq !== undefined ? { edgeSeq: net.edgeSeq } : {}),
    ...(net.personSeq !== undefined ? { personSeq: net.personSeq } : {}),
  };
}

const EPS_PROB = 1e-6;

/**
 * П2 шаг 2.1: потолок исполнителей на шаге. Был 16 — только обвязка (ядро без потолка; замер 16.11: цена события
 * от c не зависит, Wq DES против Эрланга C ≤ 1,3% до c = 200). 1000 — предел здравого смысла для одного шага; выше
 * `MANY_SERVERS` разброс между прогонами велик (при c = 200, ρ = 0,8 — 18% между сидами) — линтер предупреждает.
 */
export const MAX_SERVERS = 1000;
export const MANY_SERVERS = 200;
const P_MIN = 1e-12; // ребро «есть» для достижимости

/**
 * Взлом-аудит-5: id '__proto__' проходил валидацию, а Record-хранилища
 * (visitRatios/positions) на plain-объекте молча подменяли прототип →
 * NaN в числах без ошибки. Запрещаем служебные имена JS-прототипа явно.
 */
/**
 * Ревью Ф50-Б3 (HIGH): к трём именам прототипа добавлены методы Object —
 * `skills['toString']` возвращает УНАСЛЕДОВАННУЮ функцию, а не undefined, и
 * станция с таким id проходила проверку «есть ли кому здесь работать»,
 * получала несуществующего исполнителя и NaN вместо длительности (замер:
 * TH = 0 при 1003 «обслуженных» и без единого исключения). В ядре тот же класс
 * закрыт `skillOf` (hasOwnProperty), здесь — запретом на сами имена.
 */
const FORBIDDEN_IDS = new Set([
  '__proto__', 'constructor', 'prototype',
  'toString', 'valueOf', 'hasOwnProperty', 'isPrototypeOf', 'propertyIsEnumerable',
  'toLocaleString', '__defineGetter__', '__defineSetter__', '__lookupGetter__', '__lookupSetter__',
]);

/** Максимум попыток: выше — прогон превращается в перемалывание повторов. */
const MAX_RETRY_ATTEMPTS = 50;

/**
 * Ф29: у САМО-ПЕТЛИ отказов конечное число попыток даёт МЕНЬШЕ визитов, чем
 * бесконечная петля. Точный visit ratio при m проходах: `Σ_{k=0..m} p^k = (1−p^(m+1))/(1−p)`.
 * Линейная система visitRatios умеет только «бесконечную» вероятность возврата,
 * поэтому подставляем эквивалентную `p_eff`, дающую тот же ряд:
 * `1/(1−p_eff) = (1−p^(m+1))/(1−p)`. Разница `p − p_eff` и есть утечка в DLQ.
 *
 * ⚠ Применяется ТОЛЬКО к ребру «в себя» (ревью-2). На прямом ребре `A → B` `prob` —
 * вероятность МАРШРУТИЗАЦИИ, а не отказа: заявка уходит в B с вероятностью prob и
 * в DLQ не течёт вовсе (пока B принимает). Подстановка p_eff туда занижала λ и ρ
 * downstream до 47%.
 */
export function effectiveRetryProb(prob: number, maxAttempts: number): number {
  if (!(prob > 0) || prob >= 1) return prob;
  const series = (1 - Math.pow(prob, maxAttempts + 1)) / (1 - prob);
  return 1 - 1 / series;
}

/* ───────────────────────── Бюджет событий (аудит-1) ───────────────────────── */

/**
 * Потолок событий одного прогона: выше — синхронный DES фризит вкладку
 * (замер аудита: λ=100 → 16.5 с при R=5/horizon 8000).
 */
export const SANDBOX_EVENT_BUDGET = 2_000_000;

/**
 * Грубая оценка числа событий прогона: λ·horizon приходов, каждый проходит
 * Σv_i станций (visit ratios учитывают rework-петли), ~по событию на приход
 * источника и на визит станции → λ·horizon·(1+Σv_i)·R.
 * Для M/M/1 (Σv=1): λ·horizon·2·R.
 * Бросает, если visitRatios вырождена (замкнутая p=1 петля).
 */
/**
 * U3-П12 (Б-864): `throughTransits` — визиты считаются и ЧЕРЕЗ дороги (шаги за дорогой были нулевыми — гейт фриза
 * занижал, Ф29: обязан переоценивать). Включено только у гейта прогона (`validateSandbox`). Без опции — прежний счёт: на нём стоят потолки повторов добора точности, бюджет сочетаний и бюджет
 * замков — их переключение сменит числа моделей с дорогами (заготовка склад: потолок добора 108 → 81) — Б-1120.
 */
export function estimateEventCount(net: SandboxNet, horizon: number, replications: number, opts: { throughTransits?: boolean } = {}): number {
  // В8 (ревью 9d7ca8a): скрытые шаги согласования — станции, их визиты считаются как у всех
  // В7 (ревью c45d6e4, M1): планёрки — дороги, `visitRatios` их не видит: их события добавлены ниже явно
  const meetingSteps = net.stations.filter((s) => s.meeting !== undefined);
  net = expandApprovals(net);
  // U3-П12 (Б-864): через дороги — шаги за дорогой получают свои визиты; визит дороги — тоже события (вход/выход)
  const through = opts.throughTransits === true;
  const v = visitRatios(net, { throughTransits: through });
  const sumV = net.stations.reduce((a, s) => a + (v[s.id] ?? 0), 0) + (through ? (net.transits ?? []).reduce((a, t) => a + (v[t.id] ?? 0), 0) : 0);
  // Ф29 (ревью-3): повторы порождают СВОИ события и легко превосходят обслуживания
  // на порядок (замер: 7.58 млн попыток против 205 тыс. обслуживаний). Считаем их
  // консервативно — по потолку maxAttempts: гейт против фриза вкладки обязан
  // переоценивать, а не недооценивать.
  let retryEvents = 0;
  for (const st of net.stations) {
    for (const e of st.out) {
      if (!e.retry) continue;
      retryEvents += (v[st.id] ?? 0) * e.prob * e.retry.maxAttempts;
    }
  }
  /*
   * Ф50-Б1: терпение добавляет по событию на КАЖДУЮ постановку в очередь. Считаем
   * по верхней границе — как будто в очередь встают все визиты: недооценка бюджета
   * уже приводила к риску фриза вкладки (Ф29, занижение в 13.3 раза).
   */
  // U2-П9 (Б-861): своё терпение шага — по событию на постановку в ЕГО очередь (верхняя граница — все визиты шага)
  const patienceEvents = net.source.patienceMean !== undefined && net.source.patienceMean > 0 ? sumV
    : net.stations.reduce((a, st) => a + ((st.patienceMean ?? 0) > 0 ? v[st.id] ?? 0 : 0), 0);
  // U2-П9 (Б-860): отдача удерживаемого — событие раздачи на каждый визит шага отдачи
  const spanEvents = net.stations.reduce((a, st) => a + ((st.release?.length ?? 0) > 0 ? v[st.id] ?? 0 : 0), 0);
  /*
   * Ф50-Б2: пересменки — события, и их число НЕ зависит от λ. Считаем их отдельным
   * слагаемым (иначе при малой λ они бы «растворились», а при суточном расписании
   * на длинном горизонте их десятки тысяч).
   */
  let shiftEvents = 0;
  const countShifts = (sc: SandboxStation['staffing']): void => {
    if (sc === undefined) return;
    const cycle = sc.period ?? (sc.steps[sc.steps.length - 1]?.until ?? horizon);
    if (cycle > 0) shiftEvents += (horizon / cycle) * sc.steps.length * replications;
  };
  for (const st of net.stations) countShifts(st.staffing);
  /**
   * 🔴 Ревью-Б3 (MEDIUM): пересменки ЛЮДЕЙ в бюджет не входили вовсе, а у
   * пулевых станций своего расписания быть не может — то есть на сети «пул +
   * суточные смены» гейт против фриза вкладки был занижен ровно на все эти
   * события (в Ф29 такое занижение стоило ×13.3).
   */
  for (const r of net.resources ?? []) countShifts(r.staffing);
  /*
   * П2.5/П2.6: события совместных ресурсов не зависят от λ — ступени расписания, поломка + ремонт на каждый цикл
   * (плюс по перепланированному завершению на каждое занятое место) и две границы на каждое окно обслуживания.
   */
  for (const a of net.assets ?? []) {
    countShifts(a.schedule);
    if (a.failure !== undefined) {
      const cycle = a.failure.up.mean + a.failure.down.mean;
      if (cycle > 0) shiftEvents += (horizon / cycle) * (2 + a.capacity) * replications;
    }
    const m = a.maintenance;
    if (m !== undefined && m.period > 0) shiftEvents += (horizon / m.period) * 2 * m.windows.length * replications;
  }
  // В7: каждая заявка через планёрку — вход и выход дороги; каждая планёрка — выпуск партии на каждом ребре шага
  let meetingVisits = 0;
  let meetingDeparts = 0;
  for (const st of meetingSteps) {
    meetingVisits += (v[st.id] ?? 0) * st.meeting!.share * 2;
    if (st.meeting!.period > 0) meetingDeparts += (horizon / st.meeting!.period) * st.out.length * replications;
  }
  /*
   * П2.4: прерывание = устаревшее завершение в куче + новое при возврате (2 события). Прерывает только
   * ПРИШЕДШАЯ заявка и не больше одной жертвы, значит прерываний ≤ визитов в шаг — верхняя граница,
   * как велит докстринг `StationCfg.preemption` (и при repeat тоже: каждый перезапуск — от своего прихода).
   */
  let preemptEvents = 0;
  for (const st of net.stations) if (st.preemption !== undefined) preemptEvents += 2 * (v[st.id] ?? 0);
  return totalArrivalRate(net) * horizon * (1 + sumV + retryEvents + patienceEvents + spanEvents + meetingVisits + preemptEvents) * replications + shiftEvents + meetingDeparts;
}

/** У5: у какого-нибудь класса свой профиль прихода (тогда `source.lambda` — поток только классов без профиля). */
export const hasClassProfile = (net: SandboxNet): boolean => (net.source.classes ?? []).some((c) => c.profile !== undefined);

/** Средняя интенсивность профиля: ступени — средневзвешенная по длительности, синусоида — основание. */
export function profileMeanRate(p: RateProfile): number {
  if (p.kind === 'sinusoid') return p.base;
  let prev = 0; let area = 0;
  for (const s of p.steps) { area += s.rate * Math.max(0, s.until - prev); prev = s.until; }
  return prev > 0 ? area / prev : 0;
}

/**
 * Поток, который реально порождает движок: λ общего источника (если в нём остались классы
 * без профиля или классов нет) + средние интенсивности профилей классов (У5, ревью MED-3:
 * бюджет событий считал только `source.lambda`).
 */
export function totalArrivalRate(net: SandboxNet): number {
  const cls = net.source.classes ?? [];
  const own = cls.filter((c) => c.profile !== undefined);
  const mainOn = cls.length === 0 || own.length < cls.length;
  return (mainOn ? net.source.lambda : 0) + own.reduce((a, c) => a + profileMeanRate(c.profile!), 0);
}

/* ───────────────────────── Валидация ───────────────────────── */

/**
 * run (опционально): параметры прогона для проверки бюджета событий —
 * сеть, которую нельзя прогнать без фриза вкладки, получает error и
 * блокируется до снижения λ/horizon/репликаций.
 */
/** U2-П9 (Б-861): есть ли в сети терпение — у источника или своё у шага (уходы из очереди возможны) */
export function hasAnyPatience(net: SandboxNet): boolean {
  return (net.source.patienceMean ?? 0) > 0 || net.stations.some((st) => (st.patienceMean ?? 0) > 0);
}

export function validateSandbox(
  net: SandboxNet,
  /**
   * `eventBudget` — 🔴 находка ревью Ф52: гейт кнопки сдачи мерил сеть против
   * бюджета КОНСТРУКТОРА (2 000 000), а сама сдача идёт против своего
   * (4 000 000). Замер: три кассы подряд → «сеть слишком тяжёлая: ~2 560 000
   * (бюджет 2 000 000)», кнопка погашена, а сдача укладывалась с запасом ×1.56.
   * Ф52 починила ОКНО гейта и не заметила, что рядом стоит ещё и чужой бюджет.
   */
  run?: { horizon: number; replications: number; eventBudget?: number },
): SandboxIssue[] {
  const issues: SandboxIssue[] = [];
  const err = (text: string, where?: string): void => {
    issues.push({ severity: 'error', text, ...(where !== undefined ? { where } : {}) });
  };
  // П2.3: календарь проверяет та же арифметика, что движок (громко, до прогона)
  if (net.calendar !== undefined) {
    try { calendarClosed(net.calendar); } catch (e) { err(e instanceof Error ? e.message : String(e)); }
  }

  if (net.stations.length === 0) {
    err('нужна хотя бы одна станция');
    return issues;
  }

  // источник
  if (!(Number.isFinite(net.source.lambda) && net.source.lambda > 0)) err('λ источника должна быть > 0', SANDBOX_SRC);
  if (!(Number.isFinite(net.source.cv) && net.source.cv >= 0)) err('CV источника должен быть ≥ 0', SANDBOX_SRC);
  // калькулятор 11.11: форма — только из списка; при профиле приход пуассоновский, форма не действует — сказать
  // Б-51/Б-507: у прихода и дороги — формы по «среднее + cv» (lognormal/gamma/weibull); у шага ещё «по квантилям»
  const badShape = (x: unknown, allowed: readonly DistShape[]): boolean => x !== undefined && !allowed.includes(x as DistShape);
  const shapeHint = (allowed: readonly DistShape[]): string => `нужна ${allowed.join(', ')}`;
  if (badShape(net.source.shape, MEAN_CV_SHAPES)) {
    err(`форма разброса прихода «${String(net.source.shape)}» — ${shapeHint(MEAN_CV_SHAPES)}${net.source.shape === 'quantiles' ? ' (по квантилям — только время работы шага)' : ''}`, SANDBOX_SRC);
  }
  if (net.source.shape !== undefined && net.source.profile !== undefined) {
    issues.push({ severity: 'warn', where: SANDBOX_SRC, text: 'форма разброса прихода не действует: при профиле по часам приход пуассоновский (разброс задаёт сам профиль)' });
  }
  // Б-51: cv Вейбулла вне диапазона формы — отказ на входе, а не исключение посреди прогона
  const weibullBad = (mean: number, cv: number): string | undefined => (cv > 0 && Number.isFinite(cv) ? timeDistProblem({ kind: 'weibull', mean: Math.max(mean, 1), cv }) : undefined);
  if (net.source.shape === 'weibull') { const w = weibullBad(1, net.source.cv); if (w !== undefined) err(`приход, форма Вейбулл: ${w}`, SANDBOX_SRC); }
  for (const t of patienceShapeProblems(net.source)) err(`терпение клиента: ${t}`, SANDBOX_SRC); // U3-П13 (Б-867)
  for (const s of net.stations) {
    if (badShape(s.shape, DIST_SHAPES)) { err(`форма разброса «${String(s.shape)}» — ${shapeHint(DIST_SHAPES)}`, s.id); continue; }
    if (s.shape === 'weibull') { const w = weibullBad(1, s.serviceCv); if (w !== undefined) err(`форма Вейбулл: ${w}`, s.id); }
    // Б-507: форма по квантилям — точки обязательны и проверены; без формы точки не действуют — сказать
    if (s.shape === 'quantiles') {
      const why = s.serviceQuantiles === undefined ? 'нет точек serviceQuantiles' : quantilePointsProblem(s.serviceQuantiles);
      if (why !== undefined) err(`форма «по квантилям»: ${why}`, s.id);
      else {
        const m = quantilePointsMoments(s.serviceQuantiles!);
        // разброс задают точки; serviceCv читают формулы (Кингман, Эрланг) — расхождение > 2% назвать
        if (Number.isFinite(s.serviceCv) && Math.abs(s.serviceCv - m.cv) > 0.02 * Math.max(m.cv, 1e-9)) {
          issues.push({ severity: 'warn', where: s.id, text: `разброс задают точки формы (cv ${+m.cv.toFixed(3)}), а serviceCv = ${s.serviceCv} — симуляция возьмёт точки, формулы (Кингман, Эрланг) — serviceCv; поставьте serviceCv = ${+m.cv.toFixed(3)}` });
        }
      }
    } else if (s.serviceQuantiles !== undefined) {
      issues.push({ severity: 'warn', where: s.id, text: `точки формы (serviceQuantiles) заданы, но форма — ${s.shape === undefined ? 'не выбрана (логнормаль)' : SHAPE_WORD[s.shape]}: точки не действуют; чтобы взять их, поставьте shape: quantiles` });
    }
  }
  for (const t of net.transits ?? []) {
    if (badShape(t.shape, MEAN_CV_SHAPES)) err(`форма разброса «${String(t.shape)}» — ${shapeHint(MEAN_CV_SHAPES)}${t.shape === 'quantiles' ? ' (по квантилям — только время работы шага)' : ''}`, t.id);
    else if (t.shape === 'weibull') { const w = weibullBad(1, t.cv); if (w !== undefined) err(`форма Вейбулл: ${w}`, t.id); }
  }

  // id: непустые, уникальные, не зарезервированные
  const seen = new Set<string>();
  for (const st of net.stations) {
    if (!st.id || st.id.trim() === '') err('пустой id станции');
    else if (st.id === SANDBOX_SINK || st.id === SANDBOX_SRC) err(`id «${st.id}» зарезервирован`, st.id);
    else if (FORBIDDEN_IDS.has(st.id)) err(`id «${st.id}» запрещён (служебное имя JS-объекта ломает хранилища)`, st.id);
    else if (seen.has(st.id)) err(`дублирующийся id «${st.id}»`, st.id);
    seen.add(st.id);
  }

  /*
   * Ф25 (ревью): профиль λ(t) проверяем ЗДЕСЬ, а не только в движке. Пока
   * проверки не было, панель диагноза печатала числа для невозможного профиля
   * («λ̄ = 0.800, на пике 0.160 (×1.80)» при отрицательной амплитуде), ошибок
   * было 0, и падение приходило лишь на «▶ Прогон». Диагноз о несуществующей
   * системе хуже отказа: он выглядит как результат.
   */
  if (net.source.profile !== undefined) {
    try {
      validateRateProfile(net.source.profile);
    } catch (e) {
      err(`профиль λ(t): ${e instanceof Error ? e.message : String(e)}`, SANDBOX_SRC);
    }
  }
  /*
   * Приход по записи: та же проверка, что в движке (`appointmentProblem` — один источник правды),
   * но ДО прогона — иначе битая запись прилетала бы исключением на «▶ Прогон».
   */
  {
    const route = sourceRoute(net);
    const isStation = (id: string): boolean => net.stations.some((st) => st.id === id);
    /*
     * Ревью 5632899 (HIGH/MED): шаг замера внутри ветви расщепителя — ветвь-заявка плана не несёт, опоздание не
     * мерилось (n = 0) молча. Шаги, достижимые из ветвей до барьера, — отказ с причиной.
     */
    const inBranch = new Set<string>();
    {
      const stack = (net.forks ?? []).flatMap((f) => f.branches);
      while (stack.length > 0) {
        const id = stack.pop()!;
        if (inBranch.has(id)) continue;
        // барьер (join) и прочие не-станции — конец ветви: обход дальше не идёт
        // U2-П9 (Б-862): дорога внутри ветви — проходной узел, за ней ветвь продолжается
        const outs = net.stations.find((x) => x.id === id)?.out ?? (net.transits ?? []).find((x) => x.id === id)?.out;
        if (outs === undefined) continue;
        inBranch.add(id);
        for (const e of outs) stack.push(e.to);
      }
    }
    const branchProblem = (a: SandboxAppointment): string | null => {
      const station = a.measureAt?.station ?? route;
      return inBranch.has(station) ? `шаг замера «${station}» — внутри ветви расщепителя: ветви план заявки не несут, опоздание не измерится; мерьте до расщепителя или после барьера` : null;
    };
    if (net.source.appointment !== undefined) {
      const bad = appointmentProblem(net.source.appointment, route, isStation) ?? lateTransformProblem(net.source.appointment) ?? branchProblem(net.source.appointment);
      if (bad !== null) err(`приход по записи: ${bad}`, SANDBOX_SRC);
    }
    for (const c of net.source.classes ?? []) {
      if (c.appointment === undefined) continue;
      const bad = appointmentProblem(c.appointment, route, isStation) ?? lateTransformProblem(c.appointment) ?? branchProblem(c.appointment);
      if (bad !== null) err(`класс «${c.id}», приход по записи: ${bad}`, SANDBOX_SRC);
    }
  }
  // У5 (ревью MED-2): профиль КЛАССА — та же проверка до прогона, что у профиля источника
  for (const c of net.source.classes ?? []) {
    if (c.profile === undefined) continue;
    try {
      validateRateProfile(c.profile);
    } catch (e) {
      err(`класс «${c.id}», профиль λ(t): ${e instanceof Error ? e.message : String(e)}`, SANDBOX_SRC);
    }
  }

  /* ── Ф50-Б3: пул людей ──
     Проверки живут ЗДЕСЬ, а не только в движке: панель диагноза обязана сказать
     «станция без людей» до прогона. Ошибка, приходящая исключением на «▶ Прогон»,
     выглядит как поломка инструмента, а не как незаполненная модель. */
  {
    const pooledStations = net.stations.filter((s) => s.staffedBy === 'pool');
    const people = net.resources ?? [];
    /*
     * ⚠ ЗДЕСЬ БЫЛ `stationById` — набор ТОЛЬКО станций, по которому и шла
     * проверка «id занят узлом» до починки HIGH Ф50-Б3. Человек с id «SINK» её
     * проходил и падал исключением движка на «▶ Прогон» — ошибка модели,
     * прилетевшая как поломка инструмента. Заменён на `allNodeIds` ниже
     * (станции + форки + джойны + служебные узлы); мёртвый набор убран, чтобы
     * никто не начал сверяться с ним снова.
     */
    for (const st of pooledStations) {
      if (st.staffing !== undefined) {
        err(`станция «${st.id}»: смены станции и пул людей одновременно — при пуле смена принадлежит человеку`, st.id);
      }
      if (!people.some((r) => r.skills[st.id] !== undefined)) {
        err(`станция «${st.id}» берёт людей из пула, но никто не умеет на ней работать — она не обслужит ничего`, st.id);
      }
    }
    /**
     * 🔴 Ревью-Б3 (HIGH): проверка шла только по станциям, а ядро сверяет со
     * ВСЕМИ узлами. Человек с id «SINK» проходил валидацию UI и падал
     * исключением движка на «▶ Прогон» — ошибка модели, прилетевшая как поломка
     * инструмента (инвариант «диагноз ДО прогона»).
     */
    /* У7: режим раздачи — ТА ЖЕ проверка, что в движке (один источник правды): опечатка в
       человеке, человек без навыка, границы «ждать своего» — до кнопки, у станции. */
    for (const s of net.stations) {
      if (s.dispatch === undefined) continue;
      try {
        validateDispatch({
          nodes: [
            { id: SANDBOX_SRC, kind: 'source', interarrival: { kind: 'exponential', mean: 1 }, route: s.id, ...(net.source.classes ? { classes: net.source.classes.map((c) => ({ id: c.id, share: c.share, priority: c.priority })) } : {}) },
            { id: s.id, kind: 'station', servers: 1, service: { kind: 'exponential', mean: 1 }, out: [], ...(s.staffedBy ? { staffedBy: s.staffedBy } : {}), ...(s.inputCap !== undefined ? { inputCap: s.inputCap } : {}), dispatch: s.dispatch },
          ],
          ...(net.resources ? { resources: net.resources.map((r) => ({ id: r.id, skills: r.skills, ...(s.dispatch?.mode === 'idle' && r.concurrency !== undefined ? { concurrency: r.concurrency } : {}) })) } : {}), // U2-П2: idle × многозадачность
        } as NetworkCfg);
      } catch (e) {
        err(e instanceof Error ? e.message : String(e), s.id);
      }
    }
    /* У8: окна времени — ТА ЖЕ проверка, что в движке: дыра во времени (классу некуда
       идти в какой-то час), разные циклы на развилке, кривые окна — до кнопки, у узла. */
    const hasTags = [...net.stations.flatMap((s) => s.out), ...(net.transits ?? []).flatMap((t) => t.out), ...(net.joins ?? []).flatMap((j) => j.out)]
      .some((e) => e.tag !== undefined || e.probByTag !== undefined);
    if (hasTimeRoutes(net) || hasTags) {
      const dummy = { kind: 'exponential' as const, mean: 1 };
      const shape = {
        nodes: [
          { id: SANDBOX_SRC, kind: 'source', interarrival: dummy, route: sourceRoute(net), ...(net.source.classes ? { classes: net.source.classes.map((c) => ({ id: c.id, share: c.share, priority: c.priority })) } : {}) },
          ...net.stations.map((s) => ({ id: s.id, kind: 'station' as const, servers: 1, service: dummy, out: s.out })),
          ...(net.transits ?? []).map((t) => ({ id: t.id, kind: 'transit' as const, time: dummy, out: t.out })),
          ...(net.joins ?? []).map((j) => ({ id: j.id, kind: 'join' as const, out: j.out })),
          ...(net.forks ?? []).map((f) => ({ id: f.id, kind: 'fork' as const, branches: f.branches })),
        ],
      } as NetworkCfg;
      const check = (fn: () => void): void => {
        try { fn(); } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          err(msg, /узел «([^»]+)»/.exec(msg)?.[1]);
        }
      };
      if (hasTimeRoutes(net)) check(() => validateTimeRoutes(shape, new Set((net.source.classes ?? []).map((c) => c.id))));
      // У9: память пути — ТА ЖЕ проверка, что в движке (опечатка в метке, минус, застревание)
      if (hasTags) check(() => validateTags(shape, new Set((net.source.classes ?? []).map((c) => c.id))));
      // У9: доли помеченных на узле — в сумме 1 (как Σprob), иначе движок молча перенормирует.
      // Ревью LOW/MED: по рёбрам, ОТКРЫТЫМ классу (как у probByClass), и с тем же весом, что движок
      const clsIds: Array<string | undefined> = (net.source.classes ?? []).length > 0 ? net.source.classes!.map((c) => c.id) : [undefined];
      for (const node of [...net.stations, ...(net.transits ?? []), ...(net.joins ?? [])]) {
        const tagsHere = new Set(node.out.flatMap((e) => Object.keys(e.probByTag ?? {})));
        for (const tg of tagsHere) {
          for (const cid of clsIds) {
            const open = node.out.filter((e) => cid === undefined || e.classes === undefined || e.classes.includes(cid));
            if (open.length === 0) continue;
            const sum = open.reduce((a, e) => a + (e.probByTag !== undefined && Object.hasOwn(e.probByTag, tg) ? e.probByTag[tg]!
              : cid !== undefined && e.probByClass !== undefined && Object.hasOwn(e.probByClass, cid) ? e.probByClass[cid]! : e.prob), 0);
            if (Number.isFinite(sum) && Math.abs(sum - 1) > EPS_PROB) {
              err(`метка «${tg}»${cid !== undefined && clsIds.length > 1 ? `, класс «${cid}»` : ''}: доли открытых выходов в сумме ${sum.toFixed(4)} ≠ 1`, node.id);
              break;
            }
          }
        }
      }
    }
    const allNodeIds = new Set<string>([
      ...net.stations.map((s) => s.id),
      ...(net.forks ?? []).map((f) => f.id),
      ...(net.joins ?? []).map((j) => j.id),
      SANDBOX_SRC, SANDBOX_SINK, SANDBOX_DLQ,
    ]);
    // П3б (Б-90): агент — исполнитель пула (тексты «исполнитель-агент …» — линтер L025)
    if (people.some((r) => r.agent !== undefined || r.executorType !== undefined)) for (const t of poolAgentProblems(net)) err(t);
    const seenRes = new Set<string>();
    for (const r of people) {
      if (!r.id || r.id.trim() === '') err('пустой id человека');
      else if (FORBIDDEN_IDS.has(r.id)) err(`id человека «${r.id}» запрещён (служебное имя JS-объекта ломает хранилища)`);
      else if (seenRes.has(r.id)) err(`дублирующийся id человека «${r.id}»`);
      else if (allNodeIds.has(r.id)) err(`id «${r.id}» занят узлом сети — человек это не узел`);
      seenRes.add(r.id);
      const skills = Object.keys(r.skills);
      // В8: согласование — тоже работа: человек, который только согласует, навыков на шагах может не иметь
      if (skills.length === 0 && !net.stations.some((s) => s.approval?.by === r.id)) err(`у «${r.id}» нет ни одного навыка — он никогда не получит работу`);
      for (const sid of skills) {
        const target = net.stations.find((s) => s.id === sid);
        if (target === undefined) err(`у «${r.id}» навык на несуществующую станцию «${sid}»`);
        else if (target.staffedBy !== 'pool') {
          err(`у «${r.id}» навык на «${sid}», а она работает своими приборами — навык не действует`, sid);
        }
        const sp = r.skills[sid];
        if (!(Number.isFinite(sp) && (sp as number) > 0)) {
          err(`у «${r.id}» скорость на «${sid}» должна быть числом > 0`);
        }
      }
      // U2-П2 (Б-505): свой разброс — только на шагах навыка, cv ≥ 0, не у формы по квантилям, не с временем типа
      for (const [sid, cv] of Object.entries(r.skillCv ?? {})) {
        const target = net.stations.find((s) => s.id === sid);
        // ревью U2-П2 (MED): без навыка — мёртвое поле (шаг удалён / навык снят правкой), как мёртвый навык: не отказ, движок его не видит
        if (!Object.hasOwn(r.skills, sid)) continue;
        if (!(typeof cv === 'number' && Number.isFinite(cv) && cv >= 0)) err(`у «${r.id}» свой разброс на «${sid}»: ${String(cv)} — нужно cv ≥ 0`);
        else if (target?.shape === 'quantiles') err(`у «${r.id}» свой разброс на «${sid}», а форма шага — по квантилям журнала: разброс задают точки, свой cv не применить`, sid);
        else if ((net.source.classes ?? []).some((c) => c.serviceMean !== undefined || c.serviceCv !== undefined)) err(`у «${r.id}» свой разброс на «${sid}» вместе со своим временем типов заявок не поддержан — неясно, чьё время действует`, sid);
      }
      for (const [i, stp] of (r.staffing?.steps ?? []).entries()) {
        if (stp.servers !== 0 && stp.servers !== 1) {
          err(`у «${r.id}», ступень ${i + 1}: в смене 1 или не в смене 0 — «${stp.servers}» не бывает`);
        }
      }
      for (const [i, b] of (r.staffing?.breaks ?? []).entries()) {
        if (b.servers !== undefined && b.servers !== 0 && b.servers !== 1) {
          err(`у «${r.id}», перерыв ${i + 1}: в смене 1 или не в смене 0 — «${b.servers}» не бывает`);
        }
      }
      /**
       * 🔴 Ревью-Б3 (HIGH): у СТАНЦИИ расписание проверялось полной арифметикой
       * (`validateStaffing`), у ЧЕЛОВЕКА — только значением ступени. Убывающие
       * моменты, пустой список ступеней и «в смене НИКОГДА» проходили UI и
       * падали исключением движка на прогоне.
       */
      if (r.staffing !== undefined) {
        try {
          validateStaffing(r.staffing);
        } catch (e) {
          err(`расписание «${r.id}»: ${e instanceof Error ? e.message : String(e)}`);
        }
      }
      // связность присутствия — та же проверка, что в движке, до кнопки
      if (r.presenceBlock !== undefined) {
        if (!(Number.isFinite(r.presenceBlock) && r.presenceBlock > 0)) err(`у «${r.id}» связность присутствия ${r.presenceBlock} — нужна длина блока > 0 (сутки — 24)`);
        else if (!(r.staffing?.steps.some((x) => x.presence !== undefined) ?? false)) err(`у «${r.id}» связность присутствия задана, а вероятности «на месте» в расписании нет — поле ничего не значило бы`);
      }
      // У6: дежурство с несколькими делами в руках движок не принимает — сказать до кнопки
      if (r.staffing?.steps.some((x) => x.onCall !== undefined) && ((r.concurrency ?? 1) > 1 || (r.switchCost ?? 0) > 0)) {
        err(`у «${r.id}» «по звонку» вместе с несколькими делами в руках не поддержан — отклик делился бы между делами`);
      }
      /* Ф50-Б4: многозадачность. Диагноз ДО прогона — тот же принцип, что и
         с расписанием: ошибка модели не имеет права прилетать из движка. */
      if (r.rate !== undefined && !(Number.isFinite(r.rate) && r.rate >= 0)) err(`у «${r.id}» ставка «${r.rate}» — нужно число ≥ 0 (или пусто = учебная цена прибора)`);
      if (r.concurrency !== undefined && !(Number.isInteger(r.concurrency) && r.concurrency >= 1)) {
        err(`у «${r.id}» дел одновременно «${r.concurrency}» — нужно целое ≥ 1 (1 = по одному делу)`);
      }
      if (r.switchCost !== undefined) {
        if (!(Number.isFinite(r.switchCost) && r.switchCost >= 0)) {
          err(`у «${r.id}» цена переключения «${r.switchCost}» — нужно число ≥ 0`);
        } else if (r.switchCost > 0 && (r.concurrency ?? 1) === 1) {
          err(`у «${r.id}» задана цена переключения, а дело в руках одно — переключаться не с чего (нужно ≥ 2)`);
        }
      }
    }
    /**
     * 🔴 Ревью-Б3 (MEDIUM): эта ветка была НЕДОСТИЖИМА на валидной сети —
     * человек без пулевых станций всегда получал error («нет навыков» или
     * «навык не действует»), поэтому warn никто никогда не видел, а тест на
     * него создавал впечатление покрытой фичи. Теперь предупреждение говорит о
     * том, что реально бывает: человек, у которого НИ ОДИН навык не ведёт на
     * пулевую станцию, — это ошибка, а вот пул, в котором есть люди, но выбранная
     * станция их не берёт, — законное состояние на полпути правки.
     */
    /* Ф50-Б6: классы. Ошибки тихие: класс с нулевой долей никогда не появится,
       а два класса с одним приоритетом дают дисциплину, зависящую от порядка
       в списке, — и это выглядит выводом о системе, а не испорченным вводом. */
    const cls = net.source.classes;
    if (cls !== undefined) {
      if (cls.length === 0) err('классы заданы пустым списком — либо убери поле, либо добавь класс', SANDBOX_SRC);
      const seenCls = new Set<string>();
      const prios = new Set<number>();
      for (const c of cls) {
        if (!c.id || c.id.trim() === '') err('пустой id класса', SANDBOX_SRC);
        else if (seenCls.has(c.id)) err(`дублирующийся id класса «${c.id}»`, SANDBOX_SRC);
        seenCls.add(c.id);
        if (!(Number.isFinite(c.share) && c.share > 0)) {
          err(`класс «${c.id}»: доля должна быть числом > 0`, SANDBOX_SRC);
        }
        // У5: равные приоритеты разрешены — движок (В5) ставит такие классы на один уровень,
        // очередь между ними — по времени прихода («вид случая» без обгонов). Прежний запрет
        // писал «порядок решает порядок в списке» — для движка после В5 это неправда.
        if (!Number.isFinite(c.priority)) err(`класс «${c.id}»: приоритет должен быть числом`, SANDBOX_SRC);
        prios.add(c.priority);
        if (c.serviceMean !== undefined && !(Number.isFinite(c.serviceMean) && c.serviceMean > 0)) {
          err(`класс «${c.id}»: своё время обслуживания должно быть числом > 0`, SANDBOX_SRC);
        }
        if (c.serviceCv !== undefined && !(Number.isFinite(c.serviceCv) && c.serviceCv >= 0)) {
          err(`класс «${c.id}»: свой разброс cv должен быть числом ≥ 0`, SANDBOX_SRC);
        }
        // Б-507: у входного шага форма по квантилям — разброс задают точки, свой cv класса не действует (время — масштаб)
        if (c.serviceCv !== undefined && net.stations.find((s) => s.id === sourceRoute(net))?.shape === 'quantiles') {
          issues.push({ severity: 'warn', where: SANDBOX_SRC, text: `класс «${c.id}»: свой разброс cv не действует — у входного шага форма по квантилям журнала (разброс задают точки, своё время класса растягивает их)` });
        }
      }
    }

    /* Ф54-cls: маршруты по классу. Движок за эти же ошибки бросает исключение,
       но человеку в конструкторе нужен диагноз ДО кнопки, рядом с узлом: опечатка
       в id класса даёт ребро, закрытое для ВСЕХ, — а выглядит это как обычная
       развилка, у которой почему-то пустая ветка. */
    const knownCls = new Set((net.source.classes ?? []).map((c) => c.id));
    /*
     * 🔴 Барьеры сюда добавлены после независимого ревью: их рёбра проверкой не
     * охватывались вовсе, а маршрут по классу на них попадает автоматически —
     * `makeParallel` переносит `out` родителя на барьер.
     */
    const edgesOf: Array<{ id: string; out: SandboxEdge[] }> = [
      ...net.stations.map((s) => ({ id: s.id, out: s.out })),
      ...(net.transits ?? []).map((t) => ({ id: t.id, out: t.out })),
      ...(net.joins ?? []).map((j) => ({ id: j.id, out: j.out })),
    ];
    for (const node of edgesOf) {
      const hasRouted = node.out.some((e) => e.classes !== undefined);
      if (!hasRouted) continue;
      for (const e of node.out) {
        if (e.classes === undefined) continue;
        if (knownCls.size === 0) {
          err(`ребро → «${e.to}»: маршрут задан по классам, а классов у источника нет — ограничение не действовало бы`, node.id);
          continue;
        }
        if (e.classes.length === 0) {
          err(`ребро → «${e.to}»: список классов пуст — ребро было бы закрыто для всех`, node.id);
        }
        for (const cid of e.classes) {
          if (!knownCls.has(cid)) err(`ребро → «${e.to}»: класса «${cid}» у источника нет`, node.id);
        }
      }
    }
    /*
     * 🔴 Переписано после независимого ревью (HIGH, ложный отказ): выход
     * требовался от каждого класса на каждом размеченном узле, и вторую ступень
     * маршрута собрать было нельзя — «срочные → FAST, обычные → SLOW, а SLOW
     * делит свой поток надвое» блокировало прогон словами «класс „срочный" на
     * SLOW застрял бы», хотя срочные туда не приходят никогда.
     *
     * Требование осталось ровно там, где класс ДОХОДИТ до узла; достижимость
     * считается обходом по доступным ему рёбрам — тем же, что в движке.
     */
    /* У5: своя доля ребра у класса. Ошибки тихие: опечатка в id — доля не применится;
       доля для класса, которому ребро закрыто списком, — противоречие; доли класса на узле
       не в сумме 1 — движок молча перенормирует, и «60%» на экране станет другим числом. */
    for (const node of edgesOf) {
      if (!node.out.some((e) => e.probByClass !== undefined)) continue;
      const mentioned = new Set<string>();
      for (const e of node.out) {
        if (e.probByClass === undefined) continue;
        if (knownCls.size === 0) { err(`ребро → «${e.to}»: доли по классам заданы, а классов у источника нет`, node.id); continue; }
        for (const [cid, v] of Object.entries(e.probByClass)) {
          if (!knownCls.has(cid)) { err(`ребро → «${e.to}»: доля для класса «${cid}», а его у источника нет`, node.id); continue; }
          if (!Number.isFinite(v) || v < 0) err(`ребро → «${e.to}»: доля класса «${cid}» = ${String(v)} — нужна доля ≥ 0`, node.id);
          if (e.classes !== undefined && !e.classes.includes(cid)) err(`ребро → «${e.to}»: доля для класса «${cid}», но ребро ему закрыто списком классов`, node.id);
          mentioned.add(cid);
        }
      }
      for (const cid of mentioned) {
        const open = node.out.filter((e) => e.classes === undefined || e.classes.includes(cid));
        const sum = open.reduce((a, e) => a + (e.probByClass !== undefined && Object.hasOwn(e.probByClass, cid) ? e.probByClass[cid]! : e.prob), 0);
        if (Number.isFinite(sum) && Math.abs(sum - 1) > EPS_PROB) err(`класс «${cid}»: доли по открытым ему рёбрам в сумме ${sum.toFixed(4)} ≠ 1`, node.id);
      }
    }
    for (const cid of knownCls) {
      for (const nodeId of reachableForClass(net, cid)) {
        const node = edgesOf.find((x) => x.id === nodeId);
        if (node === undefined || node.out.length === 0) continue;
        if (!node.out.some(classRouted)) continue;
        if (!node.out.some((e) => (e.classes === undefined || e.classes.includes(cid)) && !zeroForClass(e, cid))) {
          err(`классу «${cid}» не открыто ни одно исходящее ребро — заявки этого типа ДОХОДЯТ сюда и застряли бы`, node.id);
        }
      }
    }

    /* В8: согласование — громко и ДО прогона; разделение обязанностей — предупреждение */
    /* В7: планёрка — громко и ДО прогона */
    for (const st of net.stations) {
      if (meetingOwner(st.id) !== null) err('id шага не может содержать «~планёрка~» — так называются скрытые узлы планёрок', st.id);
      const m = st.meeting;
      if (m === undefined) continue;
      if (!(Number.isFinite(m.share) && m.share > 0 && m.share <= 1)) err('планёрка: доля заявок — число в (0; 1]', st.id);
      if (!(Number.isFinite(m.period) && m.period > 0)) err('планёрка: как часто — число > 0', st.id);
      if (!(Number.isFinite(m.at) && m.at >= 0 && (!(m.period > 0) || m.at < m.period))) err('планёрка: когда первая — число от 0 до периода', st.id);
      if (!(Number.isFinite(m.mean) && m.mean > 0)) err('планёрка: через сколько решение — число > 0', st.id);
      if (st.out.some((e) => e.retry !== undefined)) err('планёрка не ставится на шаг с повторами на выходе (повтор принадлежит шагу)', st.id);
      if (st.out.length === 0) err('планёрка после шага без выхода — заявкам некуда идти после неё', st.id);
      if (st.approval !== undefined) err('у шага и согласование, и планёрка — оставь одно (порядок «сначала что» не задан)', st.id);
      // ревью c45d6e4 (H2): планёрки в прогоне нет — ждущие решения застревают, а остальные «быстрее»: тихий выигрыш
      if (run !== undefined && Number.isFinite(m.at) && m.at > run.horizon) {
        err(`планёрка: первая в ${m.at} — позже конца прогона ${run.horizon}; ждущие решения не дождутся, итоги были бы ложью`, st.id);
      }
      issues.push({ severity: 'warn', where: st.id, text: 'планёрка: оценка по формуле ожидание планёрки не учитывает — верь прогону' });
    }
    for (const tr of net.transits ?? []) {
      if (meetingOwner(tr.id) !== null) err('id дороги не может содержать «~планёрка~» — так называются скрытые узлы планёрок', tr.id);
    }
    for (const st of net.stations) {
      if (approvalOwner(st.id) !== null) err('id шага не может содержать «~согласование~» — так называются скрытые шаги согласования', st.id);
    }
    for (const st of net.stations) {
      const a = st.approval;
      if (a === undefined) continue;
      if (!(Number.isFinite(a.share) && a.share > 0 && a.share <= 1)) err(`согласование: доля заявок — число в (0; 1]`, st.id);
      if (!(Number.isFinite(a.mean) && a.mean > 0)) err(`согласование: время — число > 0`, st.id);
      if (a.cv !== undefined && !(Number.isFinite(a.cv) && a.cv >= 0)) err(`согласование: разброс — число ≥ 0`, st.id);
      const who = (net.resources ?? []).find((r) => r.id === a.by);
      if (who === undefined) err(`согласует «${a.by}», а такого человека в пуле нет`, st.id);
      if (st.out.some((e) => e.retry !== undefined)) err('согласование не ставится на шаг с повторами на выходе (повтор принадлежит шагу)', st.id);
      if (st.out.length === 0) err('согласование после шага без выхода — заявкам некуда идти после него', st.id);
      // ревью 9d7ca8a (M7): окно маршрута решается на выходе шага; после согласования заявка идёт выбранным путём
      if (st.out.some((e) => e.when !== undefined)) {
        issues.push({ severity: 'warn', where: st.id, text: 'окна на выходе шага решают маршрут ДО согласования: согласованная после закрытия окна заявка всё равно идёт выбранным путём' });
      }
      if (who !== undefined && ((who.concurrency ?? 1) > 1 || (who.switchCost ?? 0) > 0)) {
        issues.push({ severity: 'warn', where: st.id, text: `у «${who.label?.trim() || who.id}» несколько дел сразу или цена переключения — «время на согласовании» в итогах считается по заданному времени и занижено` });
      }
      if (who !== undefined && st.staffedBy === 'pool' && (who.skills[st.id] ?? 0) > 0) {
        issues.push({
          severity: 'warn',
          where: st.id,
          text: `разделение обязанностей: «${who.label?.trim() || who.id}» и делает этот шаг, и согласует — в модели исполнитель `
            + 'может утвердить сам (запрета «не свою заявку» в движке пока нет)',
        });
      }
    }

    /* Ф50-Б5: правила. Диагноз ДО прогона — ошибка правила тихая: оно просто
       никогда не сработает, и это читается как «верёвка не помогает». */
    const seenRule = new Set<string>();
    for (const r of net.rules ?? []) {
      if (!r.id || r.id.trim() === '') err('пустой id правила');
      else if (seenRule.has(r.id)) err(`дублирующийся id правила «${r.id}»`);
      seenRule.add(r.id);
      const watch = r.watch;
      if (watch.kind === 'queue' && !net.stations.some((s) => s.id === watch.station)) {
        err(`правило «${r.id}» смотрит на станцию «${watch.station}», а её нет`);
      }
      if (!(Number.isFinite(r.above) && r.above >= 0)) {
        err(`правило «${r.id}»: порог срабатывания должен быть числом ≥ 0`);
      }
      if (r.below !== undefined) {
        if (!(Number.isFinite(r.below) && r.below >= 0)) {
          err(`правило «${r.id}»: порог отпускания должен быть числом ≥ 0`);
        } else if (r.below > r.above) {
          err(`правило «${r.id}»: порог отпускания (${r.below}) выше порога срабатывания (${r.above}) — не отпустит никогда`);
        }
      }
      // В4: реакция «+люди» и задержка — ошибки громко и ДО прогона
      const react = r.react;
      if (react !== undefined) {
        const st = net.stations.find((s) => s.id === react.station);
        if (st === undefined) err(`правило «${r.id}»: людей добавлять некуда — шага «${react.station}» нет`);
        else if (st.staffedBy === 'pool') {
          err(`правило «${r.id}»: шаг «${react.station}» ведут люди пула — «+люди» пока только для шагов со своими людьми`);
        }
        if (!(Number.isInteger(react.add) && react.add >= 1)) err(`правило «${r.id}»: добавить людей — целое число ≥ 1`);
      }
      if (r.delay !== undefined && !(Number.isFinite(r.delay) && r.delay >= 0)) {
        err(`правило «${r.id}»: задержка реакции — число ≥ 0`);
      }
    }

    if (people.length > 0 && pooledStations.length === 0) {
      issues.push({
        severity: 'warn',
        text:
          'люди заданы, но ни одна станция не берёт их из пула — включи это в инспекторе станции '
          + '(«👥 Кто работает»), иначе пул в прогоне не участвует',
      });
    }
    for (const st of net.stations) {
      if (st.staffedBy === 'pool') continue;
      if (people.some((r) => r.skills[st.id] !== undefined)) continue;
      if (people.length > 0 && pooledStations.length > 0) {
        issues.push({
          severity: 'warn',
          where: st.id,
          text: `станция «${st.id}» работает своими приборами, пока соседние берут людей из пула — так и задумано?`,
        });
      }
    }
  }

  // Ф27: рёбра могут вести в fork/join, поэтому «существующий узел» — это не
  // только станция. Без этого ребро в барьер объявлялось бы ошибкой.
  const forks = net.forks ?? [];
  const joins = net.joins ?? [];
  /* Ф53: узел-задержка — тоже законный приёмник ребра. Без этой строки любое
     ребро в дорогу объявлялось бы «ребром в несуществующий узел», и фича была
     бы недостижима при формально живом коде. */
  const transits = net.transits ?? [];
  const ids = new Set([...net.stations.map((s) => s.id), ...forks.map((f) => f.id), ...joins.map((j) => j.id),
    ...transits.map((t) => t.id)]);

  // ── Ф27: барьеры. Неправильно собранная сборка обязана падать громко:
  // ветвь, ушедшая мимо барьера, оставляет родителя ждать навсегда, и это
  // выглядит как «система медленная», а не как ошибка модели.
  const stationIds = new Set(net.stations.map((s) => s.id));

  /**
   * 🔴 РЕЗЕРВ ИМЁН ПРОВЕРЯЛСЯ ТОЛЬКО У СТАНЦИЙ (независимое ревью 15.09).
   *
   * Дорога, расщепитель и барьер — такие же узлы сети движка, и их id ложится
   * в тот же ПЛОСКИЙ список `nodes`. Проверка «id зарезервирован/запрещён»
   * стояла в цикле по станциям, а на остальные виды узлов её не было вовсе.
   *
   * ЗАМЕР НА ЧИСТОМ КОДЕ: сеть со станцией «ЦЕХ» и дорогой с id «SINK» давала
   * 0 ошибок валидации, а `toNetworkCfg` — узлы
   * `SRC:source | ЦЕХ:station | SINK:transit | SINK:sink`: ДВА узла с одним id.
   * Прогон тихо считал не ту сеть, и ровно тот же JSON молча принимал
   * `importSandbox` — то есть вход достижим руками, через импорт файла.
   * Расщепитель с id «SRC» и барьер с id «DLQ» проходили так же.
   *
   * Служебные имена JS здесь по той же причине, что и у станций: id узла —
   * ключ в Record-хранилищах (visitRatios/positions), и `toString` вернул бы
   * из них УНАСЛЕДОВАННУЮ функцию вместо undefined.
   */
  const reservableNodes: Array<{ id: string; what: string }> = [
    ...transits.map((t) => ({ id: t.id, what: 'дороги' })),
    ...forks.map((f) => ({ id: f.id, what: 'расщепителя' })),
    ...joins.map((j) => ({ id: j.id, what: 'барьера' })),
  ];
  for (const node of reservableNodes) {
    if (!node.id || node.id.trim() === '') continue; // пустой id ловится проверками своего вида узла
    if (node.id === SANDBOX_SINK || node.id === SANDBOX_SRC || node.id === SANDBOX_DLQ) {
      err(`id ${node.what} «${node.id}» зарезервирован`, node.id);
    } else if (FORBIDDEN_IDS.has(node.id)) {
      err(`id ${node.what} «${node.id}» запрещён (служебное имя JS-объекта ломает хранилища)`, node.id);
    }
  }

  /*
   * Ф53 — проверки дороги. Молчаливо принять кривой транзит нельзя: узел без
   * выхода проглатывает поток целиком (заявки уезжают и не возвращаются
   * никогда), и на экране это выглядит как «система теряет заявки», а не как
   * ошибка модели.
   */
  const seenTransit = new Set<string>();
  for (const tr of transits) {
    if (!tr.id || tr.id.trim() === '') err('у узла-задержки пустой id');
    else if (stationIds.has(tr.id)) err(`id «${tr.id}» занят станцией — узел не может быть и дорогой, и станцией`, tr.id);
    else if (seenTransit.has(tr.id)) err(`дублирующийся id узла-задержки «${tr.id}»`, tr.id);
    seenTransit.add(tr.id);
    if (!(tr.meanTime > 0)) {
      err(`дорога «${tr.id}»: время в пути ${tr.meanTime} — должно быть > 0 (нулевая дорога это просто ребро)`, tr.id);
    }
    if (!(tr.cv >= 0)) err(`дорога «${tr.id}»: cv ${tr.cv} — должен быть ≥ 0`, tr.id);
    if (tr.out.length === 0) err(`дорога «${tr.id}»: нет исходящих рёбер — заявки уедут и не вернутся`, tr.id);
    for (const e of tr.out) {
      if (e.to !== SANDBOX_SINK && e.to !== SANDBOX_DLQ && !ids.has(e.to)) {
        err(`дорога «${tr.id}»: ребро в несуществующий узел «${e.to}»`, tr.id);
      }
    }
    const sum = tr.out.reduce((a, e) => a + e.prob, 0);
    if (tr.out.length > 0 && Math.abs(sum - 1) > 1e-6) {
      err(`дорога «${tr.id}»: сумма вероятностей выхода ${sum.toFixed(4)} ≠ 1`, tr.id);
    }
  }

  for (const f of forks) {
    if (f.branches.length < 2) err(`расщепитель «${f.id}»: ветвей меньше двух — это не параллельность`, f.id);
    if (new Set(f.branches).size !== f.branches.length) err(`расщепитель «${f.id}»: одна ветвь указана дважды`, f.id);
    for (const b of f.branches) {
      // U2-П9 (Б-862): ветвь может начинаться дорогой («параллельно ждём поставщика 72 ч») — у движка это законно
      if (!stationIds.has(b) && !transits.some((t) => t.id === b)) {
        err(`расщепитель «${f.id}»: ветвь «${b}» не станция и не дорога — ветвь без работы смысла не имеет`, f.id);
      }
    }
  }
  /*
   * Ревью: комментарий обещал ловить «ветвь мимо барьера», а проверки такой не
   * было — ветвь, перенаправленная прямо в SINK, проходила валидацию, и падал
   * только движок на прогоне. Родитель в этом случае не соберётся никогда.
   */
  const joinIds = new Set(joins.map((j) => j.id));
  /*
   * Ветвь обязана ДОСТИГАТЬ барьера, но не обязана вести в него напрямую.
   *
   * 🔴 Верификатор: первая версия требовала прямого ребра и отвергала
   * совершенно законный сценарий — «⑂ параллельно+сборка», затем «+ станция» на
   * ветви: цепочка `S1_2 → S2 → JS1` объявлялась ошибкой, и прогон блокировался.
   * Плюс проверка игнорировала вероятность, поэтому ребро в барьер с prob = 0
   * («ветвь туда никогда не пойдёт») считалось достижением.
   */
  /*
   * U2-П9 (Б-862, кейс производства GAPS № 7): обход шёл только по станциям, и ветвь «закупка → дорога поставщика →
   * сборка» объявлялась «мимо барьера». Дорога — такой же проходной узел ветви (у движка ветвь через дорогу законна).
   */
  const outOfBranchNode = (id: string): SandboxEdge[] | undefined =>
    net.stations.find((x) => x.id === id)?.out ?? transits.find((x) => x.id === id)?.out;
  const reachesAnyJoin = (from: string): boolean => {
    const seen = new Set<string>([from]);
    const stack = [from];
    while (stack.length > 0) {
      const cur = stack.pop()!;
      const outs = outOfBranchNode(cur);
      if (outs === undefined) continue;
      for (const e of outs) {
        if (e.prob <= P_MIN) continue; // ребро с нулевой вероятностью — не путь
        if (joinIds.has(e.to)) return true;
        if (!seen.has(e.to)) { seen.add(e.to); stack.push(e.to); }
      }
    }
    return false;
  };
  for (const f of forks) {
    for (const b of f.branches) {
      if (outOfBranchNode(b) === undefined) continue; // сказано выше
      if (!reachesAnyJoin(b)) {
        err(`ветвь «${b}» уходит мимо барьера — собранный родитель не дождётся её никогда`, b);
      }
    }
  }

  for (const j of joins) {
    if (j.out.length === 0) err(`барьер «${j.id}»: нет выхода — собранная заявка исчезнет`, j.id);
    for (const e of j.out) {
      if (e.to !== SANDBOX_SINK && !ids.has(e.to)) err(`барьер «${j.id}»: ребро в несуществующий узел «${e.to}»`, j.id);
      if (e.retry !== undefined) err(`барьер «${j.id}»: политика повторов на выходе барьера запрещена`, j.id);
    }
    if (j.require !== undefined) {
      /*
       * Ревью: сверка шла с МАКСИМУМОМ по всем расщепителям, поэтому барьер с
       * require=3, который кормится двухветвевым fork'ом, проходил. Сверяем со
       * своим: свой — тот, чьи ветви ведут именно в этот барьер.
       */
      // U2-П9 (Б-862): ветвь-дорога кормит барьер так же, как ветвь-станция
      const feeding = forks.filter((f) =>
        f.branches.some((b) => outOfBranchNode(b)?.some((e) => e.to === j.id) === true));
      const k = feeding.length > 0 ? Math.min(...feeding.map((f) => f.branches.length)) : 0;
      if (!(Number.isInteger(j.require) && j.require >= 1)) err(`барьер «${j.id}»: «дождаться» — целое ≥ 1`, j.id);
      else if (k > 0 && j.require > k) {
        err(`барьер «${j.id}»: ждёт ${j.require} ветвей, а кормящий расщепитель даёт ${k} — заявка не выйдет никогда`, j.id);
      }
    }
  }
  if (forks.length > 0 && joins.length === 0) {
    err('есть расщепитель, но нет барьера: ветви разойдутся и родитель не соберётся');
  }
  if (joins.length > 0 && forks.length === 0) {
    err('есть барьер, но нет расщепителя: собирать нечего');
  }

  // параметры станций
  for (const st of net.stations) {
    /*
     * Ошибка называет поле ТАК ЖЕ, как подписано на экране: ревью 18.09 читало
     * «[BAR] serviceMean должен быть > 0» рядом с полем «Время обслуживания» —
     * человеку приходилось догадываться, что чинить. Имя поля из выгрузки
     * осталось в скобках, чтобы сообщение сходилось с файлом сети.
     */
    if (!(Number.isFinite(st.serviceMean) && st.serviceMean > 0)) err('«Время обслуживания» (serviceMean) должно быть > 0', st.id);
    if (!(Number.isFinite(st.serviceCv) && st.serviceCv >= 0)) err('«Разброс времени» (serviceCv) должен быть ≥ 0', st.id);
    // U2-П9 (Б-861): своё терпение шага — среднее ≥ 0 (0 — нет своего)
    if (st.patienceMean !== undefined && !(Number.isFinite(st.patienceMean) && st.patienceMean >= 0)) err('«Терпение на шаге» (patienceMean) — число ≥ 0', st.id);
    for (const t of patienceShapeProblems(st)) err(`терпение на шаге: ${t}`, st.id); // U3-П13 (Б-867)
    if (!(Number.isInteger(st.servers) && st.servers >= 1 && st.servers <= MAX_SERVERS)) err(`«Исполнителей» (servers) — целое от 1 до ${MAX_SERVERS}`, st.id);
    if (st.staffing !== undefined) {
      try {
        validateStaffing(st.staffing);
        for (const step of st.staffing.steps) {
          if (step.servers > MAX_SERVERS) err(`расписание смен: ${step.servers} приборов — максимум ${MAX_SERVERS}`, st.id);
        }
        for (const b of st.staffing.breaks ?? []) {
          if ((b.servers ?? 0) > MAX_SERVERS) err(`перерыв смены: ${b.servers} приборов — максимум ${MAX_SERVERS}`, st.id);
        }
      } catch (e) {
        err(e instanceof Error ? e.message : String(e), st.id);
      }
    }
    // П2.3 / Б-29: «доработать очередь» — те же отказы, что у движка, но до прогона и с адресом шага
    if (st.finishQueue !== undefined) {
      if (typeof st.finishQueue !== 'boolean') err('«доработать очередь» — да/нет', st.id);
      else if (st.finishQueue) {
        if (st.staffedBy === 'pool') err('«доработать очередь» у шага с людьми из пула не поддержан — смены там у людей', st.id);
        else if (st.staffing === undefined && net.calendar === undefined) err('«доработать очередь» без смен (и без календаря) ничего не значит — смена не кончается', st.id);
        if ((net.rules ?? []).some((r) => r.react?.station === st.id)) err('«доработать очередь» вместе с правилом «+люди» на этот шаг не поддержан', st.id);
      }
    }
    if (st.servicePace !== undefined) {
      try { validateServicePace(st.servicePace); } catch (e) { err(e instanceof Error ? e.message : String(e), st.id); }
    }
    // П2.4: те же границы, что у движка, — но словами на шаге, а не исключением прогона
    if (st.preemption !== undefined) {
      if (st.preemption !== 'resume' && st.preemption !== 'repeat') err(`прерывание — resume или repeat, а не «${String(st.preemption)}»`, st.id);
      if ((net.source.classes ?? []).length === 0) err('прерывание по приоритету без классов заявок — прерывать некому: задайте классы с приоритетами', st.id);
      if (st.staffedBy === 'pool') err('прерывание на шаге из пула людей не поддержано — у работы есть владелец-человек', st.id);
    }
    if (st.preemptionSetup !== undefined) {
      if (st.preemption === undefined) err('переналадка за прерывание без режима прерывания — платить некому', st.id);
      if (!(Number.isFinite(st.preemptionSetup) && st.preemptionSetup >= 0)) err('переналадка за прерывание — время ≥ 0', st.id);
    }
    // П3а: агент, подзадачи, пригодность — словами на шаге
    if (st.agent !== undefined || st.subtasks !== undefined || st.agentFit !== undefined) for (const t of agentProblems(net, st)) err(t, st.id);
    if (st.rate !== undefined && !(Number.isFinite(st.rate) && st.rate >= 0)) err('ставка — число ≥ 0 (или пусто = учебная цена прибора)', st.id);
    if (st.inputCap !== undefined && !(Number.isInteger(st.inputCap) && st.inputCap >= 0)) {
      err('inputCap — целое ≥ 0 (или пусто = ∞)', st.id);
    }
    // рёбра
    if (st.out.length === 0) {
      err('нет исходящих рёбер', st.id);
    } else {
      let sum = 0;
      for (const e of st.out) {
        if (!(Number.isFinite(e.prob) && e.prob >= 0 && e.prob <= 1)) err(`prob ребра → ${e.to} вне [0,1]`, st.id);
        else sum += e.prob;
        if (e.to !== SANDBOX_SINK && !ids.has(e.to)) err(`ребро в несуществующий узел «${e.to}»`, st.id);
        if (e.retry !== undefined) {
          const r = e.retry;
          if (!(Number.isInteger(r.maxAttempts) && r.maxAttempts >= 1 && r.maxAttempts <= MAX_RETRY_ATTEMPTS)) {
            err(`попытки на ребре → ${e.to}: целое 1..${MAX_RETRY_ATTEMPTS}`, st.id);
          }
          const b = r.backoff;
          if (b !== undefined) {
            if (b.kind === 'const' && !(Number.isFinite(b.delay) && b.delay >= 0)) {
              err(`пауза повтора → ${e.to} должна быть ≥ 0`, st.id);
            }
            if (b.kind === 'expo') {
              if (!(Number.isFinite(b.base) && b.base > 0)) err(`база backoff → ${e.to} должна быть > 0`, st.id);
              if (b.factor !== undefined && !(Number.isFinite(b.factor) && b.factor >= 1)) {
                err(`множитель backoff → ${e.to} должен быть ≥ 1`, st.id);
              }
              if (b.cap !== undefined && !(Number.isFinite(b.cap) && b.cap > 0)) {
                err(`потолок backoff → ${e.to} должен быть > 0`, st.id);
              }
            }
          } else {
            issues.push({
              severity: 'warn',
              where: st.id,
              text: `повторы → ${e.to} без паузы: при отказе «занято» все попытки сгорают в один момент — задай backoff`,
            });
          }
          // ревью-2: на прямом ребре утечка в DLQ возможна только через отказ приёма,
          // а его аналитический оверлей не моделирует вовсе — предупреждаем явно
          const targetCap = net.stations.find((s) => s.id === e.to)?.inputCap;
          if (e.to !== st.id && targetCap !== undefined) {
            issues.push({
              severity: 'warn',
              where: st.id,
              text: `повторы → ${e.to} при конечном буфере цели: потери в DLQ идут через отказ приёма — оверлей их не видит, верь DES`,
            });
          }
        }
      }
      if (Math.abs(sum - 1) > EPS_PROB) err(`Σprob = ${sum.toFixed(4)} ≠ 1`, st.id);
    }
  }
  // П2.5: совместные ресурсы и наборы шагов — той же проверкой, что у движка (одна правда)
  if ((net.assets?.length ?? 0) > 0 || net.stations.some((s) => (s.needs?.length ?? 0) > 0 || (s.keep?.length ?? 0) > 0 || (s.release?.length ?? 0) > 0)) {
    try {
      // U2-П9 (Б-860): удержание на отрезке — проверке нужен граф (вход, рёбра, буфер, дороги, fork/join); без него — как было
      const spanNet = net.stations.some((x) => x.keep !== undefined || x.release !== undefined);
      const flow = (out: SandboxEdge[]): Array<{ to: string; prob: number }> => (spanNet ? out.map((e) => ({ to: e.to, prob: e.prob })) : []);
      validateAssets({
        nodes: [
          ...(spanNet ? [{ id: SANDBOX_SRC, kind: 'source' as const, interarrival: { kind: 'exponential' as const, mean: 1 }, route: sourceRoute(net) }] : []),
          ...net.stations.map((s) => ({
            id: s.id, kind: 'station' as const, servers: 1, service: { kind: 'exponential' as const, mean: 1 }, out: flow(s.out),
            ...(s.needs ? { needs: s.needs } : {}),
            ...(s.keep ? { keep: s.keep } : {}),
            ...(s.release ? { release: s.release } : {}),
            ...(spanNet && s.inputCap !== undefined ? { inputCap: s.inputCap } : {}),
          })),
          ...(spanNet ? [
            ...(net.transits ?? []).map((t) => ({ id: t.id, kind: 'transit' as const, time: { kind: 'exponential' as const, mean: 1 }, out: flow(t.out) })),
            ...(net.forks ?? []).map((f) => ({ id: f.id, kind: 'fork' as const, branches: f.branches })),
            ...(net.joins ?? []).map((j) => ({ id: j.id, kind: 'join' as const, out: flow(j.out) })),
          ] : []),
        ],
        ...(net.resources ? { resources: net.resources.map((r) => ({ id: r.id, skills: r.skills })) } : {}),
        ...(net.assets ? { assets: net.assets } : {}),
      });
    } catch (e) {
      err(e instanceof Error ? e.message : String(e));
    }
  }

  // route источника существует
  const route = sourceRoute(net);
  if (!ids.has(route)) err(`вход источника «${route}» не существует`, SANDBOX_SRC);

  /**
   * Ф54-cls — ПРОХОДИМО ЛИ РЕБРО для графа достижимости.
   *
   * 🔴 Найдено ЖИВЫМ ЗАМЕРОМ в браузере, а не тестом: новое ребро создаётся с
   * `prob = 0`, и сеть «срочные → S2, обычные → S3» сразу объявлялась ошибкой
   * «S3 недостижима от источника» — при том что движок по этому ребру заявки
   * пускает. Причина: когда классу доступно РОВНО ОДНО ребро, `pickEdge`
   * возвращает его не разыгрывая, и `prob` не значит ничего. Достижимость,
   * считающая только по `prob`, блокировала сборку двухступенчатых маршрутов
   * (то же самое ревью отметило как «prob не влияет НИ НА ЧТО»).
   *
   * Поэтому ребро проходимо, если у него есть вероятность ИЛИ оно единственный
   * доступный выход для какого-нибудь класса.
   */
  const knownClsIds = (net.source.classes ?? []).map((c) => c.id);
  const passable = (out: SandboxEdge[], e: SandboxEdge): boolean => {
    /*
     * У5 (ревью MED): при своих долях классов проходимость решает доля КЛАССА, а не общая
     * `prob`: «prob 0, но классу P — 1» — ребро живое (ложное «недостижима»), «prob 1, но
     * всем классам 0» — мёртвое. Класс без ключа идёт по `prob`.
     */
    if (e.probByClass !== undefined && knownClsIds.length > 0) {
      const pbc = e.probByClass;
      return knownClsIds.some((cid) => {
        if (e.classes !== undefined && !e.classes.includes(cid)) return false;
        const w = Object.hasOwn(pbc, cid) ? pbc[cid]! : e.prob;
        if (w > P_MIN) return true;
        // единственный открытый выход класса (явный ноль из открытых исключён — поэтому и сам e)
        const open = out.filter((x) => (x.classes === undefined || x.classes.includes(cid)) && !zeroForClass(x, cid));
        return open.length === 1 && open[0] === e;
      });
    }
    if (e.prob > P_MIN) return true;
    if (knownClsIds.length === 0 || !out.some((x) => x.classes !== undefined)) return false;
    return knownClsIds.some((cid) => {
      const open = out.filter((x) => x.classes === undefined || x.classes.includes(cid));
      return open.length === 1 && open[0] === e;
    });
  };
  // достижимость: каждая станция от источника; SINK из каждой станции
  const adj = new Map<string, string[]>();
  for (const st of net.stations) {
    adj.set(
      st.id,
      st.out.filter((e) => passable(st.out, e) && (e.to === SANDBOX_SINK || ids.has(e.to))).map((e) => e.to),
    );
    // П3а: эскалация агента — ветка маршрута на шаг людей (ребро появляется при развёртке)
    const a = st.agent;
    if (a?.escalateTo !== undefined && (a.escalateShare ?? 0) > 0 && ids.has(a.escalateTo)) adj.get(st.id)!.push(a.escalateTo);
    // П3б: эскалация агента пула — ветка с каждого шага, где работает агент
    if (st.staffedBy === 'pool') {
      for (const r of net.resources ?? []) {
        const to = poolAgentCore(r)?.escalateTo;
        if (to !== undefined && r.skills[st.id] !== undefined && ids.has(to)) adj.get(st.id)!.push(to);
      }
    }
  }
  /* Ф53: дорога — тоже полноправный узел графа достижимости. Без этой строки
     станция, отдающая поток в дорогу, объявлялась бы «из станции недостижим
     SINK»: путь до стока идёт ЧЕРЕЗ дорогу, а её в графе не было. Дефект нашёлся
     собственным замком «честная сеть — ошибок нет» и был бы ложной ошибкой на
     КАЖДОЙ корректной сети с плечом доставки. */
  for (const tr of transits) {
    adj.set(
      tr.id,
      tr.out.filter((e) => passable(tr.out, e) && (e.to === SANDBOX_SINK || ids.has(e.to))).map((e) => e.to),
    );
  }
  // Ф27: барьеры — полноправные узлы графа достижимости. Без них ветви считались
  // бы недостижимыми от источника (путь идёт через расщепитель), а из ветвей —
  // недостижимым SINK (выход идёт через барьер): две ложные ошибки на КАЖДОЙ
  // корректной сборке.
  for (const f of forks) adj.set(f.id, [...f.branches]);
  for (const j of joins) {
    adj.set(j.id, j.out.filter((e) => passable(j.out, e) && (e.to === SANDBOX_SINK || ids.has(e.to))).map((e) => e.to));
  }
  if (ids.has(route)) {
    const fromSrc = new Set<string>([route]);
    const stack = [route];
    while (stack.length > 0) {
      const cur = stack.pop()!;
      for (const nx of adj.get(cur) ?? []) {
        if (nx !== SANDBOX_SINK && !fromSrc.has(nx)) {
          fromSrc.add(nx);
          stack.push(nx);
        }
      }
    }
    for (const st of net.stations) {
      if (!fromSrc.has(st.id)) err('станция недостижима от источника', st.id);
    }
  }
  // SINK из каждой: обратный обход от SINK по транспонированному графу
  const canReachSink = new Set<string>();
  {
    const rev = new Map<string, string[]>();
    for (const [from, tos] of adj) {
      for (const to of tos) {
        const arr = rev.get(to) ?? [];
        arr.push(from);
        rev.set(to, arr);
      }
    }
    const stack = [...(rev.get(SANDBOX_SINK) ?? [])];
    for (const s of stack) canReachSink.add(s);
    while (stack.length > 0) {
      const cur = stack.pop()!;
      for (const pr of rev.get(cur) ?? []) {
        if (!canReachSink.has(pr)) {
          canReachSink.add(pr);
          stack.push(pr);
        }
      }
    }
  }
  for (const st of net.stations) {
    if (!canReachSink.has(st.id)) err('из станции недостижим SINK', st.id);
  }

  // предупреждение (не блокирует): конечный inputCap — оверлей не моделирует потери
  for (const st of net.stations) {
    if (st.inputCap !== undefined && Number.isInteger(st.inputCap) && st.inputCap >= 0) {
      issues.push({
        severity: 'warn',
        where: st.id,
        text: 'конечный буфер (inputCap): аналитический оверлей не учитывает потери/блокировку — верь DES',
      });
    }
  }

  // бюджет событий (аудит-1): тяжёлый прогон фризит вкладку → error, прогон блокируется
  if (run !== undefined && issues.filter((i) => i.severity === 'error').length === 0) {
    try {
      const budget = run.eventBudget ?? SANDBOX_EVENT_BUDGET;
      const n = estimateEventCount(net, run.horizon, run.replications, { throughTransits: true }); // U3-П12 (Б-864)
      if (n > budget) {
        err(`сеть слишком тяжёлая для прогона: ~${Math.round(n)} событий (бюджет ${budget}); снизь λ/horizon/репликации`);
      }
    } catch {
      /* вырожденная visitRatios — рёберные ошибки уже пойманы выше */
    }
  }

  // предупреждения (не блокируют): аналитическая ρ ≥ 0.95
  if (issues.filter((i) => i.severity === 'error').length === 0) {
    try {
      // П3а: загрузка шага с агентом — по развёрнутой сети (время ÷ скорость, петля переделки, ветка эскалации)
      const an = expandAgents(net);
      const lam = effectiveLambda(an);
      for (const st of an.stations) {
        /**
         * Ф50-Б3: у пулевой станции своих приборов нет, и `servers` не действует —
         * делить на него значило бы пугать алармом по числу, которого в модели
         * не существует. Загрузка ОБЩЕГО пула считается ниже, одним числом.
         */
        if (st.staffedBy === 'pool') continue;
        /**
         * 🔴 Ф50-Б6 (HIGH второго ревью): порог считался по τ СТАНЦИИ, а при
         * классах станция обслуживает смесь. На сцене {0.25 @ τ=0.2} + {0.75 @ τ=2}
         * настоящая работа 1.55 против 1 у станции: DES стоял намертво (ρ=1.000),
         * а предупреждения не было ВООБЩЕ — проверка смотрела мимо физики.
         */
        /**
         * Ф50-Б7: у станции со СМЕНАМИ загрузок две — при полной смене (её и
         * берёт оверлей) и по средней мощности за период. Раньше называлась
         * только первая, то есть заниженная: замер фазы — ρ=0.40 при фактических
         * 0.84. Текст вынесен в `stationLoadWarning`, чтобы замок стоял на
         * ВИДИМОЙ строке, а не на факте «предупреждение появилось».
         */
        const warnText = stationLoadWarning(an, st, lam[st.id] ?? 0);
        if (warnText !== null) {
          issues.push({ severity: 'warn', where: st.id, text: warnText });
        }
      }
      /**
       * Ф50-Б3: загрузка ПУЛА — единственная осмысленная «ρ», когда людей делят.
       * Спрос считается в человеко-часах (время работы делится на квалификацию),
       * мощность — в людях с поправкой на смены. Это ОЦЕНКА: кто именно возьмёт
       * заявку, знает только замер, поэтому берётся средняя скорость умеющих.
       */
      const people = net.resources ?? [];
      if (usesResourcePool(net) && people.length > 0) {
        let demand = 0;
        for (const st of an.stations) {
          if (st.staffedBy !== 'pool') continue;
          const speeds = people.filter((r) => r.skills[st.id] !== undefined).map((r) => r.skills[st.id]!);
          if (speeds.length === 0) continue;
          const meanSpeed = speeds.reduce((a, b) => a + b, 0) / speeds.length;
          demand += ((lam[st.id] ?? 0) * st.serviceMean) / meanSpeed;
        }
        const capacity = people.reduce((acc, r) => acc + shiftShare(r.staffing), 0);
        const rhoPool = capacity > 0 ? demand / capacity : Number.POSITIVE_INFINITY;
        if (rhoPool >= 0.95) {
          issues.push({
            severity: 'warn',
            text:
              `загрузка ПУЛА ≈ ${rhoPool.toFixed(2)} ≥ 0.95 — людей впритык или не хватает `
              + '(спрос в человеко-часах против людей в смене; кто именно возьмёт заявку, покажет замер)',
          });
        }
      }
    } catch {
      /* вырожденная система (p=1-петля) — рёберные ошибки уже пойманы выше */
    }
  }

  // потолок ряда наблюдения ядра: раньше модель проходила проверку и падала только после ▶
  // («Ошибка прогона: telemetry… потолок 500000», замер 30.09 на 202 узлах с пулом) — тихо до
  // запуска, а совет «увеличь bucket» в интерфейсе невыполним. Теперь — сразу и с причиной
  // Фаза 8: партия и место — проверка правила до прогона (как в движке) и «верь DES»
  for (const tr of net.transits ?? []) {
    const b = tr.batch;
    if (b !== undefined) {
      if (b.size === undefined && b.timeout === undefined && b.period === undefined) err('партия: нужен выпуск — до N, до T или по расписанию', tr.id);
      if (b.size !== undefined && !(Number.isInteger(b.size) && b.size >= 1)) err('партия: N — целое ≥ 1', tr.id);
      if ([b.timeout, b.period].some((v) => v !== undefined && !(Number.isFinite(v) && v > 0))) err('партия: T и период — > 0', tr.id);
      if (b.offset !== undefined && (b.period === undefined || !(Number.isFinite(b.offset) && b.offset >= 0))) err('партия: первое отправление — ≥ 0 и только вместе с периодом', tr.id);
    }
    if (tr.capacity !== undefined && !(Number.isInteger(tr.capacity) && tr.capacity >= 1)) err('место: вместимость — целое ≥ 1', tr.id);
    if (b?.size !== undefined && tr.capacity !== undefined && b.size > tr.capacity && b.timeout === undefined && b.period === undefined) {
      err(`партия: N = ${b.size} больше вместимости ${tr.capacity}, а таймаута и рейса нет — место встанет навсегда`, tr.id);
    }
    // ревью Ф8 (LOW): первый рейс позже конца прогона — всё молча осталось бы ждать рейса
    const firstTrip = b?.period === undefined ? undefined : (b.offset ?? b.period);
    if (run !== undefined && firstTrip !== undefined && firstTrip > run.horizon) {
      issues.push({ severity: 'warn', where: tr.id, text: `партия: первый рейс в ${firstTrip} — позже конца прогона ${run.horizon}; все единицы останутся ждать рейса` });
    }
    if (b !== undefined || tr.capacity !== undefined) {
      issues.push({
        severity: 'warn',
        where: tr.id,
        text: `${b !== undefined ? 'партия' : 'место с вместимостью'}: аналитический оверлей не учитывает ожидание рейса и блокировку — верь DES`,
      });
    }
  }

  // Фаза 6: внешний участник в среднем дольше договорного срока — находка, не тишина
  for (const tr of net.transits ?? []) {
    const c = tr.external?.contractTime;
    if (c !== undefined && tr.meanTime > c) {
      issues.push({
        severity: 'warn',
        where: tr.id,
        text: `внешний участник «${tr.external!.party}»: среднее время ${tr.meanTime} дольше договорного ${c} — срок срывается в среднем, не только в хвосте`,
      });
    }
  }

  // Ф5а: полный ряд не влезает — прогон урезает разрезы сам и называет что (предупреждение);
  // отказ — только когда не влезает даже минимальный ряд
  const tel = sandboxTelemetryPlan(net);
  if ('error' in tel) err(tel.error);
  else if (tel.cut.length > 0) {
    issues.push({
      severity: 'warn',
      text: `ряд наблюдения не влезает в потолок ядра (${SERIES_POINT_BUDGET.toLocaleString('ru-RU')} значений) — `
        + `прогон пойдёт без: ${tel.cut.join('; ')}. Итоговые метрики это не трогает, только графики по времени`,
    });
  }

  return issues;
}

/* ───────────────────────── Visit ratios ───────────────────────── */

/**
 * Эффективные коэффициенты посещений: v_j = e_j + Σ_i v_i·p_ij,
 * e — единичный вход от источника. Петли rework допустимы.
 * Решение (I − Pᵀ)·v = e маленьким Гауссом с частичным выбором ведущего.
 */
/**
 * Ф54-cls: есть ли в сети хоть одно ребро, закрытое по классу заявки.
 *
 * Предикат ОДИН на всех, кто обязан отказаться: уравнения потока (`analyticOverlay`),
 * эталон по классам (`classFrameRefusal`), рычаги чувствительности. Три копии
 * условия разъехались бы — одну забыли бы, и ровно там инструмент начал бы
 * считать по неверным λ, не сказав ни слова.
 */
/**
 * Ф54-cls — узлы конструктора, куда РЕАЛЬНО доходят заявки класса.
 *
 * Экранный близнец `reachableFor` из движка: обход от входа источника по
 * рёбрам, доступным этому классу, с раскрытием расщепителей. Один и тот же
 * расчёт в двух местах — цена того, что конструктор обязан назвать ошибку до
 * кнопки, а движок не имеет права пустить в прогон сеть с тупиком по типу.
 */
export function reachableForClass(net: SandboxNet, cid: string): Set<string> {
  const outOf = new Map<string, SandboxEdge[]>([
    ...net.stations.map((s) => [s.id, s.out] as const),
    ...(net.transits ?? []).map((t) => [t.id, t.out] as const),
    ...(net.joins ?? []).map((j) => [j.id, j.out] as const),
  ]);
  const forks = new Map((net.forks ?? []).map((f) => [f.id, f.branches] as const));
  const seen = new Set<string>();
  const queue: string[] = [sourceRoute(net)];
  while (queue.length > 0) {
    const id = queue.shift()!;
    if (seen.has(id)) continue;
    seen.add(id);
    const branches = forks.get(id);
    if (branches !== undefined) {
      for (const b of branches) queue.push(b);
      continue;
    }
    for (const e of outOf.get(id) ?? []) {
      if (e.classes !== undefined && !e.classes.includes(cid)) continue;
      if (zeroForClass(e, cid)) continue; // У5: явный ноль своей доли закрывает ребро классу
      queue.push(e.to);
    }
  }
  return seen;
}

/**
 * Ф54-cls — почему класс не обслужился на узле НИ РАЗУ.
 *
 * 🔴 Найдено независимым ревью (MEDIUM): экран объяснял ноль обслуженных одной
 * причиной — «до них не доходит мощность» — и отправлял человека чинить
 * приоритеты и приборы. При маршруте по классу причина другая и она РЕШЕНИЕ
 * САМОГО ЧЕЛОВЕКА: заявки этого типа сюда не ходят. Разные болезни с одинаковым
 * нулём в колонке.
 */
export function zeroServedReason(net: SandboxNet, stationId: string, classId: string): 'no-route' | 'starved' {
  return reachableForClass(net, classId).has(stationId) ? 'starved' : 'no-route';
}

/** Ф54-cls + У5: маршрут зависит от класса — список «кому открыто» или своя доля класса. */
const classRouted = (e: SandboxEdge): boolean => e.classes !== undefined || e.probByClass !== undefined;
/** У5: ребро закрыто классу явным нулём своей доли. */
const zeroForClass = (e: SandboxEdge, cid: string): boolean => (
  e.probByClass !== undefined && Object.hasOwn(e.probByClass, cid) && e.probByClass[cid] === 0
);
/** У9: есть ли последствия меток пути (доля зависит от истории заявки — аналитика не знает). */
export function hasTagRoutes(net: SandboxNet): boolean {
  const t = (e: SandboxEdge): boolean => e.probByTag !== undefined;
  return net.stations.some((s) => s.out.some(t)) || (net.transits ?? []).some((x) => x.out.some(t)) || (net.joins ?? []).some((j) => j.out.some(t));
}
const TAG_ROUTES_MSG = 'В сети есть последствия пропуска шага (доля ребра зависит от пути заявки): уравнения потока считают постоянные доли `prob` и не помнят, где заявка была. Судить по замеру DES.';
/** У8: есть ли рёбра с окнами времени (аналитика их не знает — отказывает). */
export function hasTimeRoutes(net: SandboxNet): boolean {
  const t = (e: SandboxEdge): boolean => e.when !== undefined;
  return net.stations.some((s) => s.out.some(t)) || (net.transits ?? []).some((x) => x.out.some(t)) || (net.joins ?? []).some((j) => j.out.some(t));
}
const TIME_ROUTES_MSG = 'В сети есть рёбра с окнами времени («ночью — сюда, днём — туда»): уравнения потока считают постоянные доли `prob` и не знают, что маршрут меняется по часам. Судить по замеру DES.';
export function hasClassRoutes(net: SandboxNet): boolean {
  return net.stations.some((s) => s.out.some(classRouted))
    || (net.transits ?? []).some((t) => t.out.some(classRouted))
    || (net.joins ?? []).some((j) => j.out.some(classRouted));
}

/**
 * U3-П12 (Б-864): `throughTransits` — дороги (транзиты) тоже узлы системы: поток через дорогу доходит до шагов ЗА ней
 * (без этого их визиты нулевые, и бюджет событий занижен). В выходе — и визиты дорог (по их id). Без опции — как было
 * (только шаги; этим пользуются ρ / петли — их числа не меняются).
 */
export function visitRatios(net: SandboxNet, opts: { throughTransits?: boolean } = {}): Record<string, number> {
  const nodes: ReadonlyArray<{ id: string; out: readonly SandboxEdge[] }> = opts.throughTransits === true ? [...net.stations, ...(net.transits ?? [])] : net.stations;
  const ids = nodes.map((s) => s.id);
  const n = ids.length;
  const idx = new Map(ids.map((id, i) => [id, i] as const));

  // A[j][i] = δ_ji − p_ij
  const A: number[][] = Array.from({ length: n }, (_, j) =>
    Array.from({ length: n }, (_, i) => (i === j ? 1 : 0)),
  );
  for (const st of nodes) {
    const i = idx.get(st.id)!;
    for (const e of st.out) {
      const j = idx.get(e.to);
      // Ф29: у САМО-ПЕТЛИ с политикой повторов часть потока уходит в DLQ — берём p_eff;
      // на прямом ребре prob — вероятность маршрутизации, коррекция там врёт (ревью-2)
      const isSelfLoop = e.to === st.id;
      if (j !== undefined) {
        A[j]![i]! -= e.retry && isSelfLoop ? effectiveRetryProb(e.prob, e.retry.maxAttempts) : e.prob;
      }
    }
  }
  const b: number[] = new Array<number>(n).fill(0);
  const r = idx.get(sourceRoute(net));
  if (r === undefined) throw new Error('visitRatios: вход источника не найден среди станций');
  b[r] = 1;

  // Гаусс с частичным выбором ведущего
  for (let col = 0; col < n; col++) {
    let piv = col;
    for (let row = col + 1; row < n; row++) {
      if (Math.abs(A[row]![col]!) > Math.abs(A[piv]![col]!)) piv = row;
    }
    if (Math.abs(A[piv]![col]!) < 1e-12) {
      throw new Error('visitRatios: вырожденная система (замкнутая p=1 петля без выхода?)');
    }
    if (piv !== col) {
      [A[col], A[piv]] = [A[piv]!, A[col]!];
      [b[col], b[piv]] = [b[piv]!, b[col]!];
    }
    for (let row = col + 1; row < n; row++) {
      const f = A[row]![col]! / A[col]![col]!;
      if (f === 0) continue;
      for (let k = col; k < n; k++) A[row]![k]! -= f * A[col]![k]!;
      b[row]! -= f * b[col]!;
    }
  }
  const x: number[] = new Array<number>(n).fill(0);
  for (let row = n - 1; row >= 0; row--) {
    let s = b[row]!;
    for (let k = row + 1; k < n; k++) s -= A[row]![k]! * x[k]!;
    x[row] = s / A[row]![row]!;
  }

  // Object.create(null) — глубинная защита (взлом-аудит-5): id '__proto__' на
  // plain-объекте подменял бы прототип вместо записи числа (NaN без ошибки)
  const out: Record<string, number> = Object.create(null) as Record<string, number>;
  ids.forEach((id, i) => {
    out[id] = x[i]!;
  });
  return out;
}

/** Эффективная интенсивность входа на станцию: λ·v_i. */
export function effectiveLambda(net: SandboxNet): Record<string, number> {
  const v = visitRatios(net);
  const out: Record<string, number> = Object.create(null) as Record<string, number>;
  for (const st of net.stations) out[st.id] = net.source.lambda * (v[st.id] ?? 0);
  return out;
}

/* ───────────────────────── Аналитический оверлей ───────────────────────── */

export interface OverlayStation {
  /** эффективная λ на узле */
  lambda: number;
  rho: number;
  /** SCV входного потока (после декомпозиции, со сплит-коррекцией Уитта) */
  ca2: number;
  /** SCV потока уходов (Whitt): Cd² = 1 + (1−ρ²)(Ca²−1) + (ρ²/√c)(Cs²−1) */
  cd2: number;
  /** Wq по Кингману—Sakasegawa (kingmanWqMultiServer, как predict/estimate); ρ≥1 → Infinity */
  wq: number;
  /** true — у станции конечный inputCap: оверлей не учитывает потери/блокировку (верь DES) */
  capApprox: boolean;
}

export interface SandboxOverlay {
  stations: Record<string, OverlayStation>;
  /** true — в сети петли: декомпозиция одной итерацией фиксированной точки */
  approx: boolean;
  /**
   * Ф27: причина, по которой аналитического эталона НЕТ (undefined — есть).
   *
   * Молчать здесь нельзя. `visitRatios` решает уравнения потока по станциям и о
   * fork/join не знает: ребро в fork указывает на узел, которого нет среди
   * станций, поэтому ветви оказываются недостижимы и получают v = 0 — то есть
   * ρ = 0 и Wq = 0 БЕЗ единой ошибки. Пустой оверлей рядом с замером DES
   * читается как «аналитика говорит, что всё хорошо», и это худший вид вранья:
   * правдоподобный.
   *
   * Закрытых форм для сетей с барьером в общем случае нет; вместо них есть
   * границы `max_i W_i ≤ W_join ≤ Σ_i W_i` (см. `@ops/analytic/forkjoin`).
   */
  unavailable?: string;
  /**
   * Ф50-Б1: в сети задано терпение, а оверлей (Кингман/Сакасегава) о нём не знает.
   *
   * Молчать нельзя по той же причине, что и в fork/join, только здесь враньё
   * ОДНОСТОРОННЕЕ и оттого правдоподобнее: формула считает, что все дожидаются,
   * поэтому ЗАВЫШАЕТ очередь и ожидание, а при ρ≥1 выдаёт бесконечность там, где
   * живая система просто теряет клиентов. Точный эталон для одноузловой
   * M/M/c+M — `erlangA` в @ops/analytic; для сети закрытых форм нет, поэтому
   * оверлей остаётся, но объявлен ВЕРХНЕЙ ГРАНИЦЕЙ, а не оценкой.
   */
  ignoresPatience?: boolean;
  /**
   * Ф50-Б2: в сети есть расписание смен, а оверлей считает мощность постоянной.
   *
   * Он берёт `servers` (штат), поэтому в часы, когда в смене меньше, он занижает
   * загрузку и очередь; а «усреднить мощность» — это ровно та ловушка, ради
   * которой блок и делался: средняя мощность прячет провал. Число остаётся, но
   * объявлено ОРИЕНТИРОМ ПРИ ПОЛНОЙ СМЕНЕ.
   */
  ignoresStaffing?: boolean;
  /**
   * Ф50-Б6: в сети есть КЛАССЫ, а оверлей считает один агрегированный поток.
   *
   * Он прав «в среднем» — и именно поэтому опасен: рядом с таблицей классов
   * его Wq читается как ожидание КАЖДОГО класса, тогда как перестановка
   * приоритетов не меняет агрегат вовсе (закон сохранения), а ожидание классов
   * меняет в разы. Тот же дефект, что был с барьером: правдоподобное число.
   */
  aggregatesClasses?: boolean;
}

/** Ф27: есть ли в сети параллельные ветки со сборкой. */
export function hasForkJoin(net: SandboxNet): boolean {
  return (net.forks?.length ?? 0) > 0 || (net.joins?.length ?? 0) > 0;
}

/** Топологический порядок станций (Kahn); null — есть цикл. */
function topoOrder(net: SandboxNet): string[] | null {
  const ids = net.stations.map((s) => s.id);
  const idSet = new Set(ids);
  const indeg = new Map<string, number>(ids.map((id) => [id, 0]));
  for (const st of net.stations) {
    for (const e of st.out) {
      if (idSet.has(e.to) && e.prob > P_MIN) indeg.set(e.to, (indeg.get(e.to) ?? 0) + 1);
    }
  }
  const queue = ids.filter((id) => (indeg.get(id) ?? 0) === 0);
  const order: string[] = [];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    order.push(cur);
    const st = net.stations.find((s) => s.id === cur)!;
    for (const e of st.out) {
      if (!idSet.has(e.to) || e.prob <= P_MIN) continue;
      const d = (indeg.get(e.to) ?? 0) - 1;
      indeg.set(e.to, d);
      if (d === 0) queue.push(e.to);
    }
  }
  return order.length === ids.length ? order : null;
}

/**
 * Детерминированный порядок обхода станций для декомпозиции, НЕ зависящий от
 * порядка вставки нод в массив: Kahn с выбором минимального id из готовых;
 * при цикле (нет узлов с indeg=0) — минимальный id из оставшихся (петлевая
 * компонента обходится в лексикографическом порядке). Для ациклической сети —
 * валидный топологический порядок.
 */
function iterationOrder(net: SandboxNet): string[] {
  const ids = [...net.stations.map((s) => s.id)].sort();
  const idSet = new Set(ids);
  const indeg = new Map<string, number>(ids.map((id) => [id, 0]));
  const outAdj = new Map<string, string[]>();
  for (const st of net.stations) {
    const tos = st.out
      .filter((e) => idSet.has(e.to) && e.prob > P_MIN && e.to !== st.id)
      .map((e) => e.to);
    outAdj.set(st.id, tos);
    for (const to of tos) indeg.set(to, (indeg.get(to) ?? 0) + 1);
  }
  const remaining = new Set(ids);
  const ready = ids.filter((id) => (indeg.get(id) ?? 0) === 0);
  const order: string[] = [];
  while (remaining.size > 0) {
    ready.sort();
    let cur = ready.shift();
    while (cur !== undefined && !remaining.has(cur)) cur = ready.shift();
    if (cur === undefined) {
      // цикл: берём минимальный id из оставшихся
      cur = [...remaining].sort()[0]!;
    }
    remaining.delete(cur);
    order.push(cur);
    for (const to of outAdj.get(cur) ?? []) {
      if (!remaining.has(to)) continue;
      const d = (indeg.get(to) ?? 0) - 1;
      indeg.set(to, d);
      if (d === 0) ready.push(to);
    }
  }
  return order;
}

/**
 * Плашка «📐 Оверлей знает НЕ ВСЁ про эту сеть» — СПИСКОМ, а не версткой.
 *
 * 🔴 Ф50-Б6 (HIGH второго ревью): пока текст жил прямо в JSX, поле
 * `aggregatesClasses` не читалось НИГДЕ, а тест на него был декоративен —
 * проверял, что флаг выставляется, но не что человек его видит. Здесь текст
 * стал величиной, и замок ловит именно ВИДИМУЮ строку.
 */
export function overlayCaveats(ov: SandboxOverlay): string[] {
  const out: string[] = [];
  if (ov.ignoresPatience === true) {
    out.push(
      'Терпение он не учитывает: считает, что дожидаются ВСЕ, поэтому его Wq и очередь — '
      + 'верхняя граница, а при ρ≥1 он даёт ∞ там, где живая система теряет клиентов. '
      + `Точный эталон — ниже, блок «${ERLANG_A_TITLE}» (там же сказано, если он неприменим).`,
    );
  }
  if (ov.ignoresStaffing === true) {
    out.push(
      'Смены он не учитывает: мощность берётся постоянной (штат станции или все люди пула '
      + 'круглосуточно), поэтому в часы неполной смены загрузка и очередь ЗАНИЖЕНЫ. Это '
      + 'ориентир при полной смене, а не оценка. '
      + `Поступенчатая оценка — ниже, блок «${PSA_TITLE_PREFIX}».`,
    );
  }
  if (ov.aggregatesClasses === true) {
    out.push(
      'Классы он усредняет: время обслуживания берётся СМЕСЬЮ по долям (Σ доля_k·τ_k), а '
      + 'очередь считается как одна общая. Ожидания КЛАССА в этих колонках нет вовсе — оно '
      + 'ниже, в таблице «🎫 Классы», и именно оно меняется от перестановки приоритетов.',
    );
  }
  return out;
}

/**
 * 🔴 Ф50-Б6 (HIGH второго ревью): при классах станция обслуживает СМЕСЬ.
 *
 * Оверлей брал τ станции и игнорировал собственное время классов. Замер лжи:
 * классы {доля 0.25, τ=0.2} и {доля 0.75, τ=2} при λ=0.8 дают реальную работу
 * 0.25·0.2 + 0.75·2 = 1.55, то есть ρ=1.24 — система СТОИТ (DES: ρ=1.000,
 * Wq=2984.8). Экран показывал ρ=0.80 и Wq=4.00, и валидатор молчал.
 *
 * Правило соответствия движку (`toNetworkCfg`): класс со СВОИМ временем несёт
 * его на ВСЕ станции маршрута, класс без своего — обслуживается временем той
 * станции, где стоит. Смесь считается по моментам, а не по средним:
 *
 *     τ_см = Σ p_k·τ_k,   E[S²]_см = Σ p_k·τ_k²(cv_k²+1),   cv²_см = E[S²]/τ² − 1
 *
 * Складывать cv напрямую было бы неверно: разброс живёт во ВТОРОМ моменте, и
 * смесь двух почти-детерминированных классов с разными τ сама по себе даёт
 * большой cv (это и есть бимодальность, которую формула обязана увидеть).
 */
export function classMixtureAt(
  net: SandboxNet,
  st: SandboxStation,
): { mean: number; cv: number } | null {
  const cls = net.source.classes;
  if (cls === undefined || cls.length === 0) return null;
  const entry = net.stations.find((s) => s.id === sourceRoute(net));
  const total = cls.reduce((a, c) => a + c.share, 0);
  if (!(total > 0)) return null;
  let m1 = 0;
  let m2 = 0;
  for (const c of cls) {
    const p = c.share / total;
    // ровно тот же признак, что в toNetworkCfg: есть ли у класса своё время
    const own = c.serviceMean !== undefined || c.serviceCv !== undefined;
    const mean = own ? (c.serviceMean ?? entry?.serviceMean ?? 1) : st.serviceMean;
    const cv = own ? (c.serviceCv ?? entry?.serviceCv ?? 1) : st.serviceCv;
    m1 += p * mean;
    m2 += p * mean * mean * (cv * cv + 1);
  }
  if (!(m1 > 0)) return null;
  return { mean: m1, cv: Math.sqrt(Math.max(0, m2 / (m1 * m1) - 1)) };
}

/**
 * U3-П13 (Б-720): cv времени каждого человека пула на шаге — свой (`skillCv`, если движок его возьмёт: навык есть,
 * форма не по квантилям) или cv шага. undefined — ни у кого своего нет (аналитика прежняя бит-в-бит).
 */
export function poolPersonCvs(net: SandboxNet, st: SandboxStation, mine?: readonly SandboxResource[]): number[] | undefined {
  if (st.staffedBy !== 'pool' || st.shape === 'quantiles') return undefined;
  const ppl = mine ?? (net.resources ?? []).filter((r) => r.skills[st.id] !== undefined);
  if (!ppl.some((r) => r.skillCv?.[st.id] !== undefined)) return undefined;
  return ppl.map((r) => r.skillCv?.[st.id] ?? st.serviceCv);
}

export function analyticOverlay(net: SandboxNet): SandboxOverlay {
  // В8 (ревью 9d7ca8a): скрытые шаги согласования — станции, формула их видит.
  // В7 (ревью c45d6e4, H1): планёрку НЕ разворачиваем — `visitRatios` не умеет дороги и терял бы её долю потока
  // у следующих шагов (ρ 0.45 вместо 0.9); ожидание планёрки формула не знает — это сказано в проверке до прогона
  net = expandApprovals(net);
  /**
   * Ф50-Б3: люди, поделённые между станциями. Кингман считает `servers`
   * приборами станции — при общем пуле это ЛОЖЬ в обе стороны: он не знает ни
   * что человек уходит помогать соседям, ни что соседи приходят помогать сюда.
   * Закрытой формы для skill-based маршрутизации нет; вместо числа — рамка
   * (`poolFrame`), которую панель показывает отдельным блоком.
   */
  /**
   * Ф50-Б5: сеть с правилами УПРАВЛЯЕТСЯ во времени — её мощность и поток
   * зависят от собственного состояния. Закрытых форм для таких систем нет
   * вовсе, а Кингман считал бы стационарный режим, которого здесь не
   * существует: он не знает ни про удержание запуска, ни про то, что часть
   * заявок ждёт ВНЕ системы.
   */
  // У5 (ревью MED-1): у класса свой профиль — Кингман знает одну постоянную λ; число было бы ложным эталоном
  if (hasClassProfile(net)) {
    return { stations: {}, approx: false, unavailable: 'у класса свой профиль λ(t): вход нестационарный и несколько потоков, а формула выведена для одной постоянной λ. Судить по замеру DES.' };
  }
  if ((net.rules?.length ?? 0) > 0) {
    return {
      stations: {},
      approx: false,
      unavailable:
        'В сети есть правило «ЕСЛИ … ТО …»: система управляет собой во времени, и стационарной '
        + 'формулы для неё не существует. Кингман посчитал бы режим, которого нет, и не увидел бы '
        + 'заявок, ждущих ВНЕ системы. Судить только по замеру DES — и сравнивать с прогоном без правила.',
    };
  }
  /**
   * 🔴 Ревью Б4 (HIGH): Кингман описывает FCFS — «один прибор, одна заявка,
   * остальные ждут». При многозадачности это ДРУГАЯ дисциплина (processor
   * sharing): никто не ждёт в очереди, зато каждое дело идёт медленнее. Замер
   * ревьюера: при пяти делах в руках формула давала Wq ≈ 2.3 там, где замер
   * даёт ≈ 0 — и молчала об этом. Точный якорь для PS есть (`mg1ps`), но он
   * описывает предел k → ∞ без штрафа, то есть НЕ ту систему, что задал человек.
   */
  if ((net.resources ?? []).some((r) => (r.concurrency ?? 1) > 1)) {
    return {
      stations: {},
      approx: false,
      unavailable:
        'Люди ведут несколько дел одновременно: это processor sharing, а Кингман знает только '
        + 'очередь по одному (FCFS) — он посчитал бы ожидание, которого здесь нет, и не увидел бы '
        + 'замедления каждого дела. Точный якорь M/G/1-PS существует только для предела «сколько '
        + 'угодно дел без цены переключения». Судить по замеру DES.',
    };
  }
  if (usesResourcePool(net) && poolIsShared(net)) {
    return {
      stations: {},
      approx: false,
      unavailable:
        'Люди работают сразу на нескольких станциях (общий пул): закрытой формы для такой '
        + 'маршрутизации по навыкам не существует, а формула по «приборам станции» посчитала бы '
        + 'чужую мощность своей. Вместо числа — РАМКА (пул не хуже раздельных) и замер DES.',
    };
  }
  if (hasForkJoin(net)) {
    return {
      stations: {},
      approx: false,
      unavailable:
        'Сеть содержит барьер (fork/join): закрытой формы для неё нет, а уравнения потока по станциям'
        + ' дали бы нули на ветвях без единой ошибки. Эталон — замер DES и границы max ≤ W_сборки ≤ Σ.',
    };
  }
  /**
   * 🔴 Ф54-cls (HIGH, найдено независимым ревью): уравнения потока
   * (`visitRatios` → `effectiveLambda`) знают только `prob` и не знают, что
   * ребро закрыто по классу. При маршруте по типу заявки они делят поток
   * поровну там, где он не делится вовсе.
   *
   * Замер ревьюера: сеть, где срочные (25 %) идут в FAST, обычные (75 %) — в
   * SLOW. Уравнения дают λ 0.8 и 0.8 при истинных 0.4 и 1.2; оверлей печатает
   * `SLOW ρ=0.800 Wq=4.000`, а замер DES даёт `ρ=1.000, Lq=6289` — система
   * стоит, на экране «запас есть», предупреждение о загрузке молчит.
   *
   * Считать честно — значит решать уравнения потока ПО КЛАССАМ. Их в модели
   * нет, поэтому вместо неверного числа — отказ с причиной.
   */
  if (hasTimeRoutes(net)) return { stations: {}, approx: false, unavailable: TIME_ROUTES_MSG };
  if (hasTagRoutes(net)) return { stations: {}, approx: false, unavailable: TAG_ROUTES_MSG };
  if (hasClassRoutes(net)) {
    return {
      stations: {},
      approx: false,
      unavailable:
        'В сети есть рёбра, закрытые по классу заявки: уравнения потока считают долю по `prob` и '
        + 'НЕ знают, что часть заявок этим путём не идёт. Они разделили бы поток поровну там, где '
        + 'он не делится, и показали бы запас мощности на станции, которая стоит. Уравнений потока '
        + 'по классам в модели пока нет. Судить по замеру DES.',
    };
  }
  const lam = effectiveLambda(net);
  const route = sourceRoute(net);
  const byId = new Map(net.stations.map((s) => [s.id, s] as const));
  const cv02 = net.source.cv * net.source.cv;

  // Ф50-Б6: при классах обслуживание станции — СМЕСЬ (см. classMixtureAt).
  // Считается один раз на станцию: величина от прогона не зависит.
  const mixes = new Map<string, { mean: number; cv: number } | null>(
    net.stations.map((s) => [s.id, classMixtureAt(net, s)] as const),
  );
  const svcMean = (st: SandboxStation): number => mixes.get(st.id)?.mean ?? st.serviceMean;
  // U3-П13 (Б-720): у людей пула свой разброс (`skillCv`) — формула берёт ЕГО, а не cv шага (DES берёт его же)
  const effCv = new Map<string, number>();
  const svcCv = (st: SandboxStation): number => effCv.get(st.id) ?? mixes.get(st.id)?.cv ?? st.serviceCv;

  /**
   * Ф50-Б3: у станции с ВЫДЕЛЕННЫМИ людьми мощность — это её люди, а не поле
   * `servers` (оно при пуле не действует), а их квалификация делит время
   * обслуживания. Разные скорости внутри одной станции закрытой формы не имеют:
   * Кингман знает один прибор одной скорости — тогда честнее отказаться.
   */
  const effC = new Map<string, number>();
  const effMean = new Map<string, number>();
  if (usesResourcePool(net)) {
    for (const st of net.stations) {
      if (st.staffedBy !== 'pool') continue;
      const mine = (net.resources ?? []).filter((r) => r.skills[st.id] !== undefined);
      const speeds = mine.map((r) => r.skills[st.id]!);
      if (speeds.length === 0 || speeds.some((s) => s !== speeds[0])) {
        return {
          stations: {},
          approx: false,
          unavailable:
            `На станции «${st.id}» люди работают с РАЗНОЙ скоростью: формула знает приборы одной `
            + 'производительности, поэтому числа не будет. Смотреть замер DES и рамку пула.',
        };
      }
      effC.set(st.id, speeds.length);
      effMean.set(st.id, svcMean(st) / speeds[0]!);
      // U3-П13 (Б-720): свой разброс людей — одинаковый у всех → он и есть cv приборов; разный — формы нет
      const own = poolPersonCvs(net, st, mine);
      if (own !== undefined) {
        if (own.some((c) => c !== own[0])) {
          return {
            stations: {}, approx: false,
            unavailable: `На станции «${st.id}» у людей РАЗНЫЙ свой разброс времени (skillCv: ${own.join(' / ')}): формула знает приборы одной формы, поэтому числа не будет. Смотреть замер DES.`,
          };
        }
        effCv.set(st.id, own[0]!);
      }
    }
  }
  const cOf = (st: SandboxStation): number => effC.get(st.id) ?? st.servers;
  const meanOfSt = (st: SandboxStation): number => effMean.get(st.id) ?? svcMean(st);

  const rho = new Map<string, number>();
  for (const st of net.stations) {
    rho.set(st.id, ((lam[st.id] ?? 0) * meanOfSt(st)) / cOf(st));
  }

  const ca2 = new Map<string, number>();
  const cd2 = new Map<string, number>();
  const cd2Of = (id: string): number => {
    const st = byId.get(id)!;
    const r = Math.min(rho.get(id) ?? 0, 1);
    const cs2 = svcCv(st) * svcCv(st);
    const a = ca2.get(id) ?? cv02;
    // Whitt linking equation с фактическим c (ρ²/√c); при c=1 ≡ (1−ρ²)·Ca² + ρ²·Cs²
    // Ф50-Б3 (ревью, MEDIUM): `cOf`, а не сырое `servers` — у пулевой станции
    // это поле не действует, но через cd² оно молча уезжало ВНИЗ по потоку
    // (замер ревьюера: Wq соседа менялся на −37% от «несуществующего» числа)
    return departureScv(r, a, cs2, cOf(st));
  };
  /**
   * ca² узла j = взвешенное по λ входов среднее SCV входящих потоков.
   * Сплит-коррекция Уитта: ветка с вероятностью p из узла i несёт НЕ cd²(i)
   * целиком, а 1 + p·(cd²(i)−1) (случайное прореживание сглаживает поток).
   */
  const mergeCa2 = (j: string): number => {
    let wSum = 0;
    let sSum = 0;
    if (j === route) {
      wSum += net.source.lambda;
      sSum += net.source.lambda * cv02;
    }
    for (const st of net.stations) {
      for (const e of st.out) {
        if (e.to !== j || e.prob <= P_MIN) continue;
        const w = (lam[st.id] ?? 0) * e.prob;
        wSum += w;
        const cd = cd2.get(st.id) ?? cv02;
        sSum += w * (1 + e.prob * (cd - 1));
      }
    }
    return wSum > 0 ? sSum / wSum : cv02;
  };

  const approx = topoOrder(net) === null;
  // детерминированный порядок: топологический для ацикла, лексикографический
  // внутри петлевой компоненты — числа НЕ зависят от порядка вставки нод
  const order = iterationOrder(net);
  if (!approx) {
    // ацикл: строго в топологическом порядке (входы уже посчитаны)
    for (const id of order) {
      ca2.set(id, mergeCa2(id));
      cd2.set(id, cd2Of(id));
    }
  } else {
    // петли: старт ca²=cv₀², одна итерация фиксированной точки
    for (const id of order) {
      ca2.set(id, cv02);
      cd2.set(id, cd2Of(id));
    }
    for (const id of order) {
      ca2.set(id, mergeCa2(id));
      cd2.set(id, cd2Of(id));
    }
  }

  const stations: Record<string, OverlayStation> = {};
  for (const st of net.stations) {
    const r = rho.get(st.id) ?? 0;
    const a2 = ca2.get(st.id) ?? cv02;
    const cs2 = svcCv(st) * svcCv(st);
    // конвенция проекта (predict.ts / estimate.ts): многосерверный Кингман—Sakasegawa
    const wq = r >= 1
      ? Number.POSITIVE_INFINITY
      : kingmanWqMultiServer(r, a2, cs2, meanOfSt(st), cOf(st));
    stations[st.id] = {
      lambda: lam[st.id] ?? 0,
      rho: r,
      ca2: a2,
      cd2: cd2.get(st.id) ?? cv02,
      wq,
      capApprox: st.inputCap !== undefined,
    };
  }
  return {
    stations,
    approx,
    // объявляем СЕБЯ верхней границей: формула считает, что дожидаются все
    ...(hasAnyPatience(net) ? { ignoresPatience: true } : {}), // U2-П9: и своё терпение шага
    /**
     * 🔴 Ревью-Б3 (HIGH): флаг смотрел только на расписания СТАНЦИЙ. При пуле
     * смены принадлежат ЧЕЛОВЕКУ, а `effC` считает всех доступными круглосуточно —
     * замер ревьюера: оверлей показывал ρ=0.40 там, где средняя мощность 0.83
     * человека даёт ρ≈0.96 (занижение в 2.4 раза), и молчал об этом.
     */
    ...(net.stations.some((st) => st.staffing !== undefined)
      || (net.resources ?? []).some((r) => r.staffing !== undefined)
      ? { ignoresStaffing: true }
      : {}),
    ...((net.source.classes?.length ?? 0) > 1 ? { aggregatesClasses: true } : {}),
  };
}

/**
 * Ф50-Б6 — эталон по КЛАССАМ и проверка закона сохранения.
 *
 * Возвращает null, когда классов нет. Иначе — ожидания по Кобхэму и невязку
 * закона Клейнрока, посчитанную по ОСТАТОЧНОЙ РАБОТЕ (а не подстановкой
 * формулы в себя), чтобы её можно было сверять с замером.
 */
export type ClassFrame =
  | { cobham: PriorityResult; conservation: ConservationResult; unavailable?: undefined }
  | { cobham?: undefined; conservation?: undefined; unavailable: string };

/**
 * 🔴 Ф50-Б6 (BLOCKER второго ревью): почему отказ — ОТДЕЛЬНАЯ величина, а не null.
 *
 * `null` здесь означает «классов нет», и панель на нём молчит законно. Но на
 * форк-сети формула не то что неточна — уравнения потока по станциям для неё не
 * составляются вовсе: `visitRatios` не находит вход источника среди станций и
 * БРОСАЕТ. Бросок происходил прямо в рендере `ClassResults` → белый экран.
 * `analyticOverlay` этот случай гардит, `classFrame` — нет.
 *
 * Правило, которое здесь закрепляется: где отказался оверлей, эталон по классам
 * обязан отказаться ТОЙ ЖЕ причиной. Иначе рядом с недоступной аналитикой сети
 * стоит уверенное число по классам той же сети — худший вид молчания.
 */
function classFrameRefusal(net: SandboxNet, stationId?: string): string | null {
  /**
   * 🔴 BLOCKER ТРЕТЬЕГО РЕВЬЮ: Cobham — формула для ОДНОГО прибора (M/G/1), а
   * отказ смотрел только на то, отказался ли ОВЕРЛЕЙ. `servers > 1` в его список
   * не входит, и эталон молча считался по однопприборной формуле.
   *
   * Замер (τ=1, cv=1, классы 0.25/0.75, λ=0.6·c, сид 5150, окно 220000):
   *   c=1 — Cobham ρ=0.60, DES ρ=0.605, низший класс 1.765 против 1.585 ✔
   *   c=2 — Cobham ρ=**1.20**, DES ρ=0.603; экран печатал «ГОЛОДАЕТ» на классе,
   *         который движок обслужил **180 557** раз со средним ожиданием 0.564;
   *   c=4 — Cobham ρ=**2.40**, DES ρ=0.602, то же «ГОЛОДАЕТ» при 360 836.
   * Плюс красная плашка «мощности до него не доходит» и «загрузка ≥ 1» — три
   * ложных утверждения на живой системе, и `validateSandbox` при этом пуст.
   *
   * Почему не поймали замки: ВО ВСЕХ сценах с классами стояло `servers = 1`.
   * Вырожденная сцена, четвёртый раз за фазу.
   *
   * Расписание смен (`staffing`) — тот же класс: мощность там меняется во
   * времени, а Cobham знает одно постоянное c.
   */
  const at = stationId ?? sourceRoute(net);
  const st = net.stations.find((s) => s.id === at);
  /**
   * Ф54-cls: МАРШРУТ ПО КЛАССУ ломает предпосылку, на которой стоит весь этот
   * оверлей. `buildPriorityClasses` берёт λ класса как «доля источника × λ» —
   * это верно, пока все классы идут одним путём. Как только часть рёбер закрыта
   * по типу, состав потока НА УЗЛЕ определяется маршрутизацией: на станцию для
   * срочных обычные не приходят вовсе, и их λ там ноль, а не «своя доля».
   *
   * Считать честно значило бы решать уравнения потока ПО КЛАССАМ. Пока их нет,
   * формула не показывается — ровно тот же принцип, что у `servers > 1`:
   * молчаливый пересчёт по неверным λ дал бы правдоподобные числа о системе,
   * которой нет.
   */
  if (hasTimeRoutes(net)) return TIME_ROUTES_MSG;
  if (hasTagRoutes(net)) return TAG_ROUTES_MSG;
  if (hasClassRoutes(net)) {
    return 'В сети есть рёбра, закрытые по классу заявки: состав потока на узле задаёт МАРШРУТ, '
      + 'а не доля класса в источнике. Cobham считает λ класса по доле источника — здесь это была бы '
      + 'другая система. Уравнений потока по классам в модели пока нет, поэтому эталон не '
      + 'показывается. Судить по замеру DES.';
  }
  /**
   * 🔴 ЧЕТВЁРТОЕ РЕВЬЮ: конъюнкт `staffedBy !== 'pool'` не был покрыт сценой, и
   * за ним пряталась НАСТОЯЩАЯ дыра: у пулевой станции поле `servers` не
   * действует, поэтому проверка по нему пропускала станцию, на которой РАБОТАЮТ
   * ДВОЕ. Мощность там та же многосерверная, и M/G/1 так же неприменим.
   * Считать надо по числу умеющих людей, а не по неработающему полю.
   */
  if (st !== undefined && st.staffedBy === 'pool') {
    const умеют = (net.resources ?? []).filter((r) => r.skills[st.id] !== undefined).length;
    if (умеют > 1) {
      return `Станцию «${st.id}» обслуживают ${умеют} человека, а Cobham — формула для ОДНОГО `
        + 'прибора (M/G/1). Многосерверного точного решения для приоритетов нет. Судить по замеру DES.';
    }
  }
  if (st !== undefined && st.staffedBy !== 'pool' && st.servers > 1) {
    return `На станции «${st.id}» ${st.servers} прибора, а Cobham — формула для ОДНОГО (M/G/1). `
      + 'Многосерверного точного решения для приоритетов нет, и одноприборная формула тут не '
      + 'приближение, а другая система: она объявила бы голодание там, где очередь разбирают. '
      + 'Судить по замеру DES.';
  }
  if (st?.staffing !== undefined) {
    return `У станции «${st.id}» расписание смен: мощность меняется во времени, а Cobham знает `
      + 'одно постоянное число приборов. Стационарного режима, который он считает, здесь нет. '
      + 'Судить по замеру DES.';
  }
  const ov = analyticOverlay(net);
  if (ov.unavailable === undefined) return null;
  return `${ov.unavailable} По классам эталона тоже нет: Cobham описывает ОДНУ станцию M/G/1 `
    + 'со стационарным потоком, а здесь его нет. Судить только по замеру DES.';
}

export function classFrame(net: SandboxNet, stationId?: string): ClassFrame | null {
  // порядок важен: «классов нет» проверяется ДО построения — сам `buildPriorityClasses`
  // зовёт `effectiveLambda`, а тот на форк-сети бросает
  if ((net.source.classes?.length ?? 0) === 0) return null;
  const refusal = classFrameRefusal(net, stationId);
  if (refusal !== null) return { unavailable: refusal };
  const built = buildPriorityClasses(net, stationId);
  if (built === null) return null;
  const cobham = cobhamWq(built);
  const wq: Record<string, number> = {};
  for (const c of cobham.classes) wq[c.id] = c.Wq;
  return { cobham, conservation: conservationCheck(built, wq) };
}

/**
 * Ф50-Б6: закон сохранения на ЗАМЕРЕННЫХ ожиданиях.
 *
 * Именно эта проверка показывает урок фазы: подставляем Wq из DES и видим, что
 * взвешенная сумма совпадает с инвариантом, посчитанным по остаточной работе —
 * то есть движок ничего не выдумал, а приоритет ничего не создал.
 */
export function classConservationOfMeasured(
  net: SandboxNet,
  wqByClass: Record<string, number>,
  stationId?: string,
): ConservationResult | null {
  if ((net.source.classes?.length ?? 0) === 0) return null;
  // тот же гард, что в `classFrame`: без стационарного потока инвариант не с чем сравнивать,
  // а на форк-сети уравнения потока вообще не составляются (бросок в рендер)
  const refusal = classFrameRefusal(net, stationId);
  if (refusal !== null) {
    return { weighted: NaN, invariant: NaN, gap: NaN, applicable: false, reason: refusal };
  }
  const built = buildPriorityClasses(net, stationId);
  return built === null ? null : conservationCheck(built, wqByClass);
}

/**
 * Ф50-Б6 — ВЕРДИКТ по невязке закона сохранения, а не голое число.
 *
 * 🔴 Порог назван, потому что «13.6%» и «205%» печатались ОДНИМ текстом
 * «правая часть не зависит от дисциплины»: читалось как подтверждение теории
 * ровно там, где её опровергают вдвое.
 *
 * 🔴 ГЛАВНОЕ, ЧТО ВЫЯСНИЛ ЗАМЕР (и что закрывает пункт «DoD ≤1% не выполнен»):
 * оставшаяся невязка — НЕ шум окна и НЕ ошибка реализации, а НАРУШЕННАЯ
 * ПРЕДПОСЫЛКА. Закон Клейнрока выведен для ПУАССОНОВСКОГО входа (через PASTA),
 * а конструктор строит межприход ЛОГНОРМАЛЬНЫМ (конвенция проекта: все
 * распределения — lognormal по mean+cv, `toNetworkCfg` / `build-network.ts`).
 *
 * Замер при ПРОЧИХ РАВНЫХ (одна станция, два класса, λ=0.6, τ=1, cv=1,
 * warmup 5000, окно 405000, три сида):
 *   вход exponential — невязка **2.00% / 0.23% / 2.23%**;
 *   вход lognormal   — невязка **11.61% / 15.09% / 14.22%**.
 * И она НЕ уходит с окном: на тандеме при увеличении окна вчетверо S1 даёт
 * 9.3→13.7%, S2 держит ~20% (то есть это смещение, а не разброс).
 *
 * Поэтому «на грани» здесь НЕ называется шумом: у величины есть ИМЯ. Полоса
 * 10–25% — это ожидаемая цена непуассоновского входа; выше — уже другое.
 *
 * У неголовной станции вход — поток УХОДОВ предыдущей (никогда не пуассоновский
 * даже при пуассоновском источнике), поэтому её полоса шире по построению.
 */
export interface ConservationScene {
  /** станция — вход источника, выше по течению нет НИЧЕГО */
  atEntry?: boolean;
  /** на ЭТОЙ станции уходят не дождавшись → замеренный Wq считается по дождавшимся */
  lossesHere?: boolean;
  /** поток теряется ВЫШЕ по течению именно этой станции → её λ завышена */
  lossesUpstream?: boolean;
  /** расписание смен на пути → мощность непостоянна */
  staffing?: boolean;
  /** cv межприхода источника: закон требует пуассоновского входа */
  sourceCv?: number;
}

/**
 * Что на ЭТОЙ сцене заведомо ломает предпосылки закона — списком, а не одной
 * догадкой. Пустой список означает «объяснить нечем», и только тогда вердикт
 * имеет право так сказать.
 */
export function conservationBreakers(scene: ConservationScene): string[] {
  const out: string[] = [];
  if (scene.staffing === true) {
    out.push('на пути есть расписание смен — мощность меняется во времени, а эталон считает её '
      + 'постоянной (замер: невязка доходила до 1087%)');
  }
  if (scene.lossesUpstream === true) {
    out.push('поток теряется ВЫШЕ по течению (терпение / DLQ / конечный буфер), а эталон считает, '
      + 'что доходят все — значит λ этой станции завышена, и вместе с ней инвариант');
  }
  if (scene.lossesHere === true) {
    out.push('на этой станции уходят не дождавшись: замеренный Wq — по ДОЖДАВШИМСЯ, а инвариант '
      + 'считает всех, кто пришёл');
  }
  if (scene.atEntry === false) {
    out.push('вход этой станции — поток УХОДОВ предыдущей, он не пуассоновский по построению');
  }
  const cv = scene.sourceCv;
  if (cv !== undefined && Math.abs(cv - 1) > 0.25) {
    out.push(`разброс межприхода cv=${cv.toFixed(2)} далёк от пуассоновского (замер: при cv 0.2 и 2.5 `
      + 'невязка уходит на десятки и сотни процентов)');
  }
  return out;
}

export function conservationVerdict(
  gap: number,
  opts: ConservationScene = {},
): { ok: boolean; text: string } {
  if (!Number.isFinite(gap) || gap < 0) {
    return { ok: false, text: 'невязку посчитать не из чего — нет данных' };
  }
  const pct = `${(gap * 100).toFixed(1)}%`;
  /**
   * 🔴 ТРЕТЬЕ РЕВЬЮ, ДВЕ НАХОДКИ В ЭТОЙ ФУНКЦИИ — обе про то, что она УВЕРЕННО
   * называла причину, которой не было:
   *
   * (1) «этого не объяснить ни входом, ни окном» — ложь как минимум в трёх
   *     воспроизводимых случаях: расписание смен (невязка 1087% при плашке
   *     «смены он не учитывает» абзацем выше), cv источника ≠ 1 (при 0.2 и 2.5
   *     невязка 50–166%), и потери на самой станции.
   * (2) `lossyUpstream` был флагом ВСЕЙ СЕТИ, а текст говорил «выше по течению
   *     ЭТОЙ станции». На единственной станции, которая сама и есть вход,
   *     экран отправлял чинить несуществующий апстрим, хотя настоящая причина
   *     («Wq по дождавшимся») стояла строкой ниже на том же экране.
   *
   * Лечение — не новая догадка, а СПИСОК: что на этой сцене заведомо ломает
   * предпосылки. Пустой список — единственное основание сказать «объяснить нечем».
   */
  const breakers = conservationBreakers(opts);
  /**
   * 🔴 НАЙДЕНО ЖИВЫМ ЗАМЕРОМ (а не тестами) — вердикт спорил с собственной
   * плашкой. На тандеме с терпением и перегруженной S1 экран показывал по S2
   * «РАСХОДИТСЯ 72.5%, этого не объяснить ни входом, ни окном», а объяснение
   * стояло абзацем выше: оверлей считает, что ДОХОДЯТ ВСЕ, тогда как S1 теряла
   * клиентов. λ второй станции завышена, а с ней инвариант (0.60 против
   * замеренных 0.17). Два честных сообщения, противоречащих друг другу, хуже
   * одного молчания: человек чинит не то.
   */
  if (gap <= 0.10) return { ok: true, text: `✅ сходится (невязка ${pct} ≤ 10%)` };

  /**
   * Базовая цена конструктора: межприход тут ЛОГНОРМАЛЬНЫЙ, а закон выведен для
   * пуассоновского входа. Замер при прочих равных (λ=0.6, τ=1, cv=1, окно
   * 205000, три сида): exponential 1.73/1.10/3.62% против lognormal
   * 9.35/15.20/13.16%. Полосы не пересекаются, и окно ×4 их не сближает.
   *
   * ⚠ Но НАЗЫВАТЬ это «не шумом прогона» нельзя: на пуассоновском входе с
   * классом cv=3 восемь сидов дают 1.3…12.9% (находка третьего ревью). Поэтому
   * формулировка — «складывается из ЦЕНЫ ВХОДА и разброса сидов», а не
   * «это точно не шум».
   */
  const base = 'межприход в конструкторе логнормальный, а закон выведен для пуассоновского входа '
    + '(замер при прочих равных: ~2% против ~14%); плюс разброс по сидам, который на классах с '
    + 'большим cv сам доходит до 13%';
  const list = breakers.length > 0 ? ` ПРИЧИНЫ: ${breakers.join('; ')}.` : '';

  if (gap <= 0.25) {
    return {
      ok: true,
      text: `🟡 расхождение ${pct} в ожидаемой полосе: ${base}.${list}`,
    };
  }
  if (breakers.length > 0) {
    return {
      ok: false,
      text: `🔴 расхождение ${pct}, но причина НАЗВАНА.${list} Сравнивать с инвариантом можно только `
        + 'после того, как сцена вернётся в предпосылки закона.',
    };
  }
  return {
    ok: false,
    text: `🔴 РАСХОДИТСЯ (невязка ${pct} > 25%), и на этой сцене объяснить это нечем: ни потерь, ни `
      + 'смен, ни чужого входа. Либо ρ≥1 / вытеснение / нестационарность, либо сравниваются РАЗНЫЕ вещи.',
  };
}

/**
 * Классы UI → классы аналитики ДЛЯ КОНКРЕТНОЙ СТАНЦИИ.
 *
 * 🔴 Ф50-Б6 (MEDIUM второго ревью): раньше здесь была зашита станция ВХОДА, а
 * панель молча применяла получившийся эталон к любой станции с классами. На
 * тандеме это давало невязку закона сохранения 205% на второй станции — и
 * читалось как «закон не выполняется», хотя не выполнялось СРАВНЕНИЕ: у S2
 * другая λ (коэффициент посещений) и другое τ, то есть эталон был построен для
 * чужого узла.
 *
 * Правило соответствия движку то же, что в `classMixtureAt`: класс со своим
 * временем несёт его на все станции, класс без своего обслуживается временем
 * ТОЙ станции, где стоит.
 */
function buildPriorityClasses(net: SandboxNet, stationId?: string): PriorityClass[] | null {
  const cls = net.source.classes;
  if (cls === undefined || cls.length === 0) return null;
  const lam = effectiveLambda(net);
  const at = stationId ?? sourceRoute(net);
  const st = net.stations.find((s) => s.id === at);
  if (st === undefined) return null;
  const entry = net.stations.find((s) => s.id === sourceRoute(net));
  const total = cls.reduce((a, c) => a + c.share, 0);
  return cls.map((c) => {
    const own = c.serviceMean !== undefined || c.serviceCv !== undefined;
    return {
      id: c.id,
      lambda: ((lam[at] ?? 0) * c.share) / total,
      meanService: own ? (c.serviceMean ?? entry?.serviceMean ?? 1) : st.serviceMean,
      // свой разброс класса, иначе аналитика и движок считают РАЗНУЮ физику
      cv: own ? (c.serviceCv ?? entry?.serviceCv ?? 1) : st.serviceCv,
      priority: c.priority,
    };
  });
}

/* ───────────────────────── Мост в @ops/core ───────────────────────── */

/**
 * SandboxNet → NetworkCfg. Распределения — как во всём проекте
 * (solver/build-network.ts): lognormal по mean+cv для межприхода и сервиса.
 */
export function toNetworkCfg(net: SandboxNet): NetworkCfg {
  // В8: согласование — свойство шага; в движок едет развёрнутая сеть со скрытыми шагами согласования
  // П3а: агент на шаге — та же развёртка (её вход — `expandApprovals`); поле снимается, рекурсия кончается
  if (hasApprovals(net) || hasMeetings(net) || hasAgents(net)) return toNetworkCfg(expandHidden(net));
  // станция, в которую входит поток: её τ и cv наследует класс без своих
  const entryStation = net.stations.find((s) => s.id === sourceRoute(net));
  const nodes: NodeCfg[] = [
    {
      id: SANDBOX_SRC,
      kind: 'source',
      /*
       * При профиле источник становится неоднородным пуассоновским потоком, и
       * `cv` к нему НЕ применяется: у NSPP разброс задаётся самим λ(t), а не
       * отдельным коэффициентом. Молча игнорировать cv было бы ложью, поэтому
       * интерфейс обязан показать, что при профиле поле cv не действует.
       */
      interarrival: net.source.profile !== undefined
        ? { kind: 'nspp', profile: net.source.profile }
        : shapedDist(net.source.shape, 1 / net.source.lambda, net.source.cv),
      // Ф50-Б1: терпение экспоненциально — ровно модель Erlang A, для которой у
      // нас есть точный эталон (`erlangA` в @ops/analytic)
      ...(net.source.patienceMean !== undefined && net.source.patienceMean > 0
        ? { patience: patienceDist(net.source.patienceMean, net.source.patienceShape, net.source.patienceCv) } // U3-П13 (Б-867)
        : {}),
      // Ф50-Б6: классы едут в движок как есть; своё τ становится распределением
      // той же формы, что у станции (lognormal по mean+cv) — форма разброса
      // принадлежит работе, а класс задаёт только её длительность
      ...(( net.source.classes?.length ?? 0) > 0
        ? {
          classes: net.source.classes!.map((c) => ({
            id: c.id,
            share: c.share,
            priority: c.priority,
            /**
             * 🔴 Ревью Б6 (HIGH, найдено Codex): cv брался у ПЕРВОЙ станции
             * массива, а не у станции МАРШРУТА источника. На сети, где вход не
             * в `stations[0]`, движок получал чужой разброс (замер ревьюера:
             * E[S²] = 5 вместо 1), а аналитика считала по правильному — и
             * расхождение читалось как «шум замера», хотя это была проводка.
             */
            ...(c.serviceMean !== undefined || c.serviceCv !== undefined
              ? {
                // форма — у работы входного шага (как и разброс по умолчанию)
                service: shapedDist(entryStation?.shape, c.serviceMean ?? entryStation?.serviceMean ?? 1, c.serviceCv ?? entryStation?.serviceCv ?? 1, entryStation?.serviceQuantiles),
              }
              : {}),
            // пункт 1: сдвиг/растяжка клиента применяются здесь; без полей — копия как есть
            ...(c.appointment !== undefined ? { appointment: engineAppointment(c.appointment) } : {}),
          })),
        }
        : {}),
      route: sourceRoute(net),
      // приход по записи — в движок как есть (проверка — validateSandbox и движок); без поля ключа нет
      ...(net.source.appointment !== undefined ? { appointment: engineAppointment(net.source.appointment) } : {}),
    },
  ];
  /*
   * У5: класс со своим профилем — отдельный источник `SRC_<id>` (NSPP по профилю, один класс,
   * тот же вход и терпение). Общий источник остаётся для классов БЕЗ профиля; если таких нет —
   * его нет. Порядок: сначала источники классов (как в точном харнессе private reference case), затем общий.
   * Без профилей у классов — сеть движка ровно прежняя.
   */
  const own = (net.source.classes ?? []).filter((c) => c.profile !== undefined);
  if (own.length > 0) {
    const main = nodes[0] as Extract<NodeCfg, { kind: 'source' }>;
    const rest = (main.classes ?? []).filter((c) => !own.some((o) => o.id === c.id));
    const extra = own.map((c) => ({
      ...main,
      id: `${SANDBOX_SRC}_${c.id}`,
      interarrival: { kind: 'nspp' as const, profile: c.profile! },
      classes: (main.classes ?? []).filter((x) => x.id === c.id).map((x) => ({ ...x, share: 1 })),
    }));
    nodes.splice(0, 1, ...extra, ...(rest.length > 0 ? [{ ...main, classes: rest }] : []));
  }
  let hasRetry = false;
  for (const st of net.stations) {
    const node: NodeCfg = {
      id: st.id,
      kind: 'station',
      servers: st.servers,
      service: shapedDist(st.shape, st.serviceMean, st.serviceCv, st.serviceQuantiles),
      out: st.out.map((e) => {
        // Ф54-cls: маршрут по классу едет в движок как есть; пустой список — не «все»,
        // а ошибка, и её ловит валидация, а не молчаливое выбрасывание поля
        const cls = {
          ...(e.classes !== undefined ? { classes: [...e.classes] } : {}),
          // У5: своя доля класса — в движок как есть (проверка — validateSandbox и движок)
          ...(e.probByClass !== undefined ? { probByClass: { ...e.probByClass } } : {}),
          // У8: окна времени — в движок как есть
          ...(e.when !== undefined ? { when: structuredClone(e.when) } : {}),
          // У9: память пути — в движок как есть
          ...(e.tag !== undefined ? { tag: e.tag } : {}),
          ...(e.probByTag !== undefined ? { probByTag: { ...e.probByTag } } : {}),
        };
        if (!e.retry) return { to: e.to, prob: e.prob, ...cls };
        hasRetry = true;
        const policy = { maxAttempts: e.retry.maxAttempts, dlq: SANDBOX_DLQ };
        if (e.retry.backoff) (policy as { backoff?: SandboxBackoff }).backoff = e.retry.backoff;
        return { to: e.to, prob: e.prob, retry: policy, ...cls };
      }),
    };
    if (st.inputCap !== undefined) (node as { inputCap?: number }).inputCap = st.inputCap;
    if (st.order === 'oldest') (node as { order?: 'oldest' }).order = 'oldest';
    // У7: режим раздачи — в движок как есть (копия: правка сети не трогает уже собранный конфиг)
    if (st.dispatch !== undefined) (node as { dispatch?: StationCfg['dispatch'] }).dispatch = structuredClone(st.dispatch);
    // Ф50-Б2: расписание едет в движок как есть (формы совпадают структурно)
    if (st.staffing !== undefined) {
      (node as { staffing?: SandboxStation['staffing'] }).staffing = st.staffing;
    }
    // П2.2: темп шага — в движок как есть (формы совпадают)
    if (st.servicePace !== undefined) (node as { servicePace?: SandboxStation['servicePace'] }).servicePace = st.servicePace;
    // П2.3 / Б-29: «доработать очередь» — только «да» (false = как без поля, в движок не едет)
    if (st.finishQueue === true) (node as { finishQueue?: boolean }).finishQueue = true;
    // П2.4: режим прерывания и его цена временем — в движок как есть
    if (st.preemption !== undefined) (node as StationCfg).preemption = st.preemption;
    if (st.preemptionSetup !== undefined) (node as StationCfg).preemptionSetup = st.preemptionSetup;
    // П2.5: набор шага — в движок как есть; пустой не едет (бит-в-бит с сетью без поля)
    if (st.needs !== undefined && st.needs.length > 0) (node as { needs?: string[] }).needs = [...st.needs];
    // U2-П9 (Б-860/Б-861): удержание на отрезке и своё терпение шага — в движок; пустые / ≤ 0 не едут (бит-в-бит)
    if (st.keep !== undefined && st.keep.length > 0) (node as StationCfg).keep = [...st.keep];
    if (st.release !== undefined && st.release.length > 0) (node as StationCfg).release = [...st.release];
    if (st.patienceMean !== undefined && st.patienceMean > 0) (node as StationCfg).patience = patienceDist(st.patienceMean, st.patienceShape, st.patienceCv); // U3-П13 (Б-867): форма
    // Ф50-Б3: признак «людей берём из пула»
    if (st.staffedBy === 'pool') (node as { staffedBy?: 'pool' }).staffedBy = 'pool';
    nodes.push(node);
  }
  for (const f of net.forks ?? []) {
    nodes.push({ id: f.id, kind: 'fork', branches: [...f.branches] });
  }
  for (const tr of net.transits ?? []) {
    /* Форма времени берётся ТЕМ ЖЕ семейством, что у станции (лог-нормаль по
       среднему и cv), чтобы `cv` значил во всей модели одно и то же. Для
       среднего числа в пути форма не важна вовсе (свойство M/G/∞), но на p95
       времени прохода она влияет — молча подменить её было бы неправдой. */
    nodes.push({
      id: tr.id,
      kind: 'transit',
      time: shapedDist(tr.shape, tr.meanTime, tr.cv),
      out: tr.out.map((e) => ({
        to: e.to,
        prob: e.prob,
        ...(e.classes !== undefined ? { classes: [...e.classes] } : {}),
        ...(e.probByClass !== undefined ? { probByClass: { ...e.probByClass } } : {}),
        ...(e.when !== undefined ? { when: structuredClone(e.when) } : {}),
        ...(e.tag !== undefined ? { tag: e.tag } : {}),
        ...(e.probByTag !== undefined ? { probByTag: { ...e.probByTag } } : {}),
      })),
      // Фаза 8: партия и вместимость места — движку (проверка чисел — там же, громко)
      ...(tr.batch !== undefined ? { batch: { ...tr.batch } } : {}),
      ...(tr.capacity !== undefined ? { capacity: tr.capacity } : {}),
    });
  }
  for (const j of net.joins ?? []) {
    /*
     * 🔴 Ф54-cls (BLOCKER, найдено независимым ревью): рёбра барьера ехали в
     * движок как `{to, prob}` — без `classes`. При этом `makeParallel` переносит
     * маршрут родителя НА барьер, а движок его исполнять умеет. Замер ревьюера:
     * в сети `joins[0].out = [{to:'FAST',classes:['срочный']}, …]`, в конфиге
     * движка — те же рёбра БЕЗ поля, `validateSandbox` пуст. Человек нажимал
     * «⑂ параллельно+сборка», ограничение исчезало, числа оставались
     * правдоподобными.
     */
    const node: NodeCfg = {
      id: j.id,
      kind: 'join',
      out: j.out.map((e) => ({
        to: e.to,
        prob: e.prob,
        ...(e.classes !== undefined ? { classes: [...e.classes] } : {}),
        ...(e.probByClass !== undefined ? { probByClass: { ...e.probByClass } } : {}),
        ...(e.when !== undefined ? { when: structuredClone(e.when) } : {}),
        ...(e.tag !== undefined ? { tag: e.tag } : {}),
        ...(e.probByTag !== undefined ? { probByTag: { ...e.probByTag } } : {}),
      })),
    };
    if (j.require !== undefined) (node as { require?: number }).require = j.require;
    nodes.push(node);
  }
  nodes.push({ id: SANDBOX_SINK, kind: 'sink' });
  if (hasRetry) nodes.push({ id: SANDBOX_DLQ, kind: 'dlq' });
  /**
   * Ф50-Б3: пул едет в движок только если им кто-то пользуется. Иначе поле
   * `resources` появилось бы у сетей, где пула нет, и включило бы в результате
   * блок метрик по людям — а вместе с ним изменился бы байт выгрузки.
   */
  // Ф50-Б5: правила едут в движок как есть; поле условное
  const rulesCfg = (net.rules ?? []).map((r) => ({
    id: r.id,
    when: r.watch.kind === 'wip'
      ? { kind: 'wip' as const, above: r.above, ...(r.below !== undefined ? { below: r.below } : {}) }
      : { kind: 'queue' as const, station: r.watch.station, above: r.above, ...(r.below !== undefined ? { below: r.below } : {}) },
    // В4: реакция «+люди на шаг» или (по умолчанию) «придержать вход»; задержка — только если задана
    then: r.react !== undefined
      ? { kind: 'staff' as const, station: r.react.station, add: r.react.add }
      : { kind: 'hold' as const, source: SANDBOX_SRC },
    ...(r.delay !== undefined ? { delay: r.delay } : {}),
  }));
  // П2.3: календарь — в движок как есть (формы совпадают); поле условное
  const calCfg = net.calendar !== undefined ? { calendar: structuredClone(net.calendar) } : {};
  // П2.5: совместные ресурсы — в движок, только если они есть (иначе поле `assets` в результате сменило бы байт выгрузки)
  const assetsCfg = (net.assets?.length ?? 0) > 0 ? { assets: net.assets!.map((a) => structuredClone(a)) } : {};
  const pooled = net.stations.some((s) => s.staffedBy === 'pool');
  if (pooled && (net.resources?.length ?? 0) > 0) {
    return {
      nodes,
      ...(rulesCfg.length > 0 ? { rules: rulesCfg } : {}),
      ...calCfg,
      ...assetsCfg,
      resources: net.resources!.map((r) => ({
        id: r.id,
        skills: { ...r.skills },
        ...(r.staffing !== undefined ? { staffing: r.staffing } : {}),
        // Ф50-Б4: многозадачность едет только если задана — поле условное, и
        // сеть без него идёт прежним путём бит-в-бит
        ...(r.concurrency !== undefined && r.concurrency !== 1 ? { concurrency: r.concurrency } : {}),
        ...(r.switchCost !== undefined && r.switchCost > 0 ? { switchCost: r.switchCost } : {}),
        ...(r.presenceBlock !== undefined ? { presenceBlock: r.presenceBlock } : {}),
        // П3б: исход прохода агента — только доли > 0 (иначе движок идёт прежним путём бит-в-бит)
        ...((ag) => (ag !== undefined ? { agent: ag } : {}))(poolAgentCore(r)),
        // U2-П2 (Б-505): свой разброс человека → своя форма времени в движке (форма шага, среднее ÷ скорость)
        ...ownServiceCfg(net, r),
      })),
    };
  }
  /**
   * 🔴 Находка ЖИВОГО замера: правила возвращались ТОЛЬКО из ветки с пулом, и
   * в обычной сети верёвка молча пропадала — на экране «срабатываний 0» при
   * очереди, вдвое перекрывающей порог. Тест этого не поймал, потому что его
   * фикстура была сетью С пулом: замок, построенный на сцене, где дефект не
   * проявляется, ничего не проверяет.
   */
  return { nodes, ...(rulesCfg.length > 0 ? { rules: rulesCfg } : {}), ...calCfg, ...assetsCfg };
}

/**
 * U2-П2 (Б-505): `skillCv` человека → `serviceAt` движка: на каждом шаге из поля — форма шага (`shape`), среднее
 * `serviceMean ÷ скорость`, cv человека. Шаг без навыка или с формой по квантилям в движок не идёт (отказ —
 * `validateSandbox`). Нет поля — пустой объект: ключа `serviceAt` нет, прогон прежний бит-в-бит.
 */
export function ownServiceCfg(net: SandboxNet, r: SandboxResource): { serviceAt?: Record<string, Dist> } {
  if (r.skillCv === undefined) return {};
  const at: Record<string, Dist> = {};
  for (const [sid, cv] of Object.entries(r.skillCv)) {
    const st = net.stations.find((x) => x.id === sid);
    const sp = Object.hasOwn(r.skills, sid) ? r.skills[sid] : undefined;
    if (st === undefined || sp === undefined || !(sp > 0) || st.shape === 'quantiles') continue;
    at[sid] = shapedDist(st.shape, st.serviceMean / sp, cv);
  }
  return Object.keys(at).length > 0 ? { serviceAt: at } : {};
}

/**
 * Ф50-Б3: доля времени, которую человек проводит в смене (1 — без расписания).
 * Отдельная функция, потому что число входит в знаменатель загрузки пула, и
 * ошибка здесь превращает «людей не хватает» в «запас есть».
 */
export function shiftShare(sched: SandboxResource['staffing']): number {
  if (sched === undefined || sched.steps.length === 0) return 1;
  const period = sched.period ?? sched.steps[sched.steps.length - 1]!.until;
  if (!(period > 0)) return 0;
  let prev = 0;
  let acc = 0;
  for (const s of sched.steps) {
    // У6 (ревью MED): вероятность «на месте» уменьшает ожидаемую мощность; дежурство «по
    // звонку» — мощность есть (человек берёт работу), её цена — отклик, а не отсутствие
    const on = s.servers > 0 ? s.servers : s.onCall !== undefined ? 1 : 0;
    acc += on * (s.presence ?? 1) * Math.max(0, s.until - prev);
    prev = s.until;
  }
  return acc / period;
}

/**
 * Ф50-Б3: достижима ли станция `to` из станции `from` по рёбрам с ненулевой
 * вероятностью. Нужна, чтобы отличить НЕЗАВИСИМЫЕ направления от ЭТАПОВ одной
 * заявки: рамка пула верна только для первых.
 */
function reachable(net: SandboxNet, from: string, to: string): boolean {
  const seen = new Set<string>([from]);
  const stack = [from];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    const next: string[] = [];
    const st = net.stations.find((s) => s.id === cur);
    if (st !== undefined) {
      for (const e of st.out) if (e.prob > P_MIN) next.push(e.to);
    } else {
      /**
       * 🔴 Ревью-Б3 (MEDIUM): обход шёл ТОЛЬКО по станциям и обрывался на
       * fork/join — две пулевые станции, разделённые барьером, объявлялись
       * независимыми линиями, хотя это этапы одной заявки. От неверного числа
       * спасала случайность (λ=0 на ветвях), а не эта проверка.
       */
      const f = (net.forks ?? []).find((x) => x.id === cur);
      if (f !== undefined) next.push(...f.branches);
      const j = (net.joins ?? []).find((x) => x.id === cur);
      if (j !== undefined) for (const e of j.out) if (e.prob > P_MIN) next.push(e.to);
    }
    for (const id of next) {
      if (id === to) return true;
      if (!seen.has(id)) {
        seen.add(id);
        stack.push(id);
      }
    }
  }
  return false;
}

/** Ф50-Б3: пользуется ли сеть общим пулом людей. */
export function usesResourcePool(net: SandboxNet): boolean {
  return net.stations.some((s) => s.staffedBy === 'pool');
}

/**
 * Ф50-Б3: делят ли люди себя между станциями. От этого зависит, существует ли
 * загрузка станции как величина: у разделяемого пула знаменатель принадлежит
 * нескольким узлам сразу.
 */
export function poolIsShared(net: SandboxNet): boolean {
  return (net.resources ?? []).some((r) => Object.keys(r.skills).length > 1);
}

/**
 * Ф50-Б3: РАМКА для пула — то, что показывается вместо отсутствующего числа.
 *
 * Возвращает null, когда пула нет вовсе (тогда работает обычный оверлей).
 * Во всех остальных случаях возвращает вердикт: либо точку, либо границы, либо
 * честное «не выводится, потому что…». Смены здесь НЕ учитываются — про это
 * сказано в самом вердикте, иначе рамка молча считала бы людей круглосуточными.
 */
export function poolFrame(net: SandboxNet): PoolingVerdict | null {
  if (!usesResourcePool(net)) return null;
  try {
    return poolFrameInner(net);
  } catch (e) {
    /**
     * 🔴 Ревью-Б3 (BLOCKER): исключение отсюда роняло ВЕСЬ рендер панели —
     * `ErrorBoundary` в приложении нет, поэтому падало дерево React целиком.
     * Репро ревьюера: «+ человек» → «⑂ параллельно+сборка» → навык на ветвь →
     * «▶ Прогон» проходит (TH=0.505), а отрисовка результата убивает вкладку,
     * потому что `effectiveLambda` бросает на источнике, ведущем в fork.
     *
     * Рамка — вспомогательная величина: её отсутствие обязано быть строкой
     * «числа нет, потому что…», а не белым экраном поверх честного замера.
     */
    return {
      applicable: false,
      exactWq: null,
      lowerWq: NaN,
      upperWq: NaN,
      boundRatio: NaN,
      reason: `рамка не строится: ${e instanceof Error ? e.message : String(e)}`,
    };
  }
}

function poolFrameInner(net: SandboxNet): PoolingVerdict {
  const lam = effectiveLambda(net);
  const pooledIds = net.stations.filter((s) => s.staffedBy === 'pool').map((s) => s.id);
  /**
   * 🔴 Ревью-Б3 (BLOCKER): рамка выведена для M/M/c — пуассоновский вход и
   * ЭКСПОНЕНЦИАЛЬНОЕ обслуживание. `serviceCv`/`source.cv` в неё не входят, и
   * при cv=3 панель печатала «Wq = 1.08, значение ТОЧНОЕ» рядом с Кингманом
   * 5.54: расхождение ×5.1, причём врало именно то число, что помечено точным.
   * Разброс — первая причина очередей в этом проекте (Ф27), молчать о нём здесь
   * значит повторить ошибку тандема в другой одежде.
   */
  const cvOff = net.stations
    .filter((s) => s.staffedBy === 'pool')
    .filter((s) => s.serviceCv !== 1);
  // U3-П13 (Б-720): свой разброс людей пула (skillCv ≠ 1) — тоже не экспонента; DES его видит, рамка обязана
  const ownOff = cvOff.length > 0 ? [] : net.stations
    .filter((s) => s.staffedBy === 'pool')
    .flatMap((s) => (poolPersonCvs(net, s) ?? []).some((c) => c !== 1) ? [`${s.id} (${poolPersonCvs(net, s)!.join('/')})`] : []);
  if (cvOff.length > 0 || ownOff.length > 0 || net.source.cv !== 1) {
    const what = cvOff.length > 0
      ? `разброс обслуживания cv=${cvOff.map((s) => s.serviceCv).join('/')} на ${cvOff.map((s) => s.id).join(', ')}`
      : ownOff.length > 0
        ? `свой разброс людей пула (skillCv) на ${ownOff.join(', ')}`
        : `разброс входа cv=${net.source.cv}`;
    return {
      applicable: false,
      exactWq: null,
      lowerWq: NaN,
      upperWq: NaN,
      boundRatio: NaN,
      reason:
        `${what} — рамка выведена для M/M/c (пуассоновский вход, экспоненциальное обслуживание) `
        + 'и при таком разбросе неприменима: она занизила бы ожидание в разы. Судить по замеру DES.',
    };
  }
  /**
   * 🔴 Находка ЖИВОГО замера: рамка выведена для НЕЗАВИСИМЫХ линий (m потоков
   * по λ каждый). Если пулевые станции стоят на одном пути — это ЭТАПЫ одной
   * заявки, и та же формула объявляла «Wq = 1.78, значение ТОЧНОЕ» рядом с
   * замером 2.40. Правдоподобное число хуже прочерка, поэтому здесь отказ.
   */
  if (pooledIds.some((from) => pooledIds.some((to) => from !== to && reachable(net, from, to)))) {
    return {
      applicable: false,
      exactWq: null,
      lowerWq: NaN,
      upperWq: NaN,
      boundRatio: NaN,
      reason:
        'станции пула стоят ОДНА ЗА ДРУГОЙ: это этапы одной заявки, а не независимые направления. '
        + 'Рамка выведена для параллельных линий и здесь неприменима — судить по замеру DES.',
    };
  }
  // разброс едет в модуль ЯВНО: он сам решает, применима ли форма (ревью-Б3)
  const lines = net.stations
    .filter((s) => s.staffedBy === 'pool')
    .map((s) => ({
      id: s.id,
      lambda: lam[s.id] ?? 0,
      meanService: s.serviceMean,
      serviceCv: s.serviceCv,
      arrivalCv: net.source.cv,
    }));
  const people = (net.resources ?? []).map((r) => ({ id: r.id, skills: { ...r.skills } }));
  const v = poolingBounds(lines, people);
  const notes: string[] = [];
  if ((net.resources ?? []).some((r) => r.staffing !== undefined)) {
    notes.push('⚠ Смены людей рамка НЕ учитывает — она считает всех доступными постоянно.');
  }
  /**
   * 🔴 Ревью-Б3 (MEDIUM): конечный буфер ломает саму посылку «пул не хуже
   * раздельных» — общие люди блокируются на выходе и мешают друг другу
   * (замер ревьюера на цепочке с буфером 1: TH пула 0.4532 против 0.5690 у
   * выделенных). Рамка построена для сети без блокировки, и об этом надо
   * сказать там же, где она показана.
   */
  if (net.stations.some((s) => s.inputCap !== undefined)) {
    notes.push(
      '⚠ В сети есть конечный буфер: рамка построена БЕЗ блокировки, а при ней общие люди '
      + 'мешают друг другу — пул может оказаться ХУЖЕ раздельных. Верить замеру.',
    );
  }
  return notes.length > 0 ? { ...v, reason: `${v.reason} ${notes.join(' ')}` } : v;
}

/* ═════ Ф50-Б7: ТОЧНЫЕ эталоны там, где Кингман врёт (Erlang A / PSA) ═════ */

/**
 * Долг фазы, названный в хендоффе дословно: «`erlangA`, `psaSchedule`,
 * `capacityIntegral` НЕ подключены к интерфейсу: рядом с замером показывается
 * Кингман, про которого сами пишем, что он врёт при терпении и при сменах».
 *
 * Цена молчания ЗАМЕРЕНА, а не предположена:
 *  • ТЕРПЕНИЕ. При ρ=1.2 Кингман даёт Wq=∞ («очередь растёт без предела»), а
 *    система с терпением очередь не копит — она теряет ~30% клиентов. Это разные
 *    болезни с одинаковым ρ: первая лечится буфером, вторая — скоростью ответа.
 *  • СМЕНЫ. Оверлей с постоянной мощностью показал ρ=0.40 / Wq=0.10 против
 *    фактических 0.84 / 5.13 — мимо в 51 раз по ожиданию.
 *
 * Форма ответа — КАРТОЧКА: либо числа, либо честный отказ с причиной. Инвариант
 * (заперт замком): `applicable === false` ⇒ `lines` ПУСТ и `reason` не пуст.
 * Карточка с числами рядом с отказом читалась бы как «всё-таки посчиталось» —
 * тот же худший вид вранья, из-за которого в оверлее появилось `unavailable`.
 */
export interface ReferenceLine {
  label: string;
  /** уже отформатированное значение; '—' = нет данных (никогда не ноль) */
  value: string;
}

export interface ReferenceCard {
  /** стабильный ключ (React + замки) */
  id: string;
  title: string;
  /**
   * Что это за число — ОДНОЙ строкой рядом с заголовком. Erlang A ТОЧЕН, PSA —
   * ПРИБЛИЖЕНИЕ, и назвать их одним словом «эталон» значило бы соврать ровно в
   * той же манере, в какой врал Кингман рядом с замером.
   */
  headline: string;
  /** true — в `lines` числа; false — чисел НЕТ, и `reason` обязателен */
  applicable: boolean;
  lines: ReferenceLine[];
  /** что этот эталон говорит про ЭТУ сеть и чем он отличается от Кингмана */
  note: string;
  reason?: string;
}

/** Заголовки вынесены в константы: по ним стоят замки и ищет глаз на экране. */
export const ERLANG_A_TITLE = '📐 Эталон при терпении — Erlang A (M/M/c+M)';
export const PSA_TITLE_PREFIX = '📐 Эталон при сменах — PSA';

/** Что за число показано: точное, приближение или его нет вовсе. */
export const HEADLINE_EXACT = 'ТОЧНОЕ значение (M/M/c+M), а не приближение';
export const HEADLINE_APPROX = 'ПРИБЛИЖЕНИЕ, а не эталон: на замере ЗАВЫШАЕТ очередь на 11.4%';
export const HEADLINE_NONE = 'числа НЕТ';
/** Б-72: формула точна для экспоненты, а форма разброса в модели — другая (логнормаль при cv = 1 — не экспонента) */
export const HEADLINE_OTHER_FORM = 'ТОЧНОЕ для экспоненты (M/M/c+M) — у вас другая форма разброса, замер разойдётся';

/**
 * Почему точного эталона по терпению НЕТ на этой сети (null — есть).
 *
 * Erlang A описывает ОДНУ очередь M/M/c+M: пуассоновский вход, экспоненциальное
 * обслуживание, постоянное число приборов, экспоненциальное терпение. Каждая
 * проверка — отдельная предпосылка, и снятие любой превращает эталон в чужую
 * систему. Терпение в движке — бюджет на ВСЮ жизнь заявки, поэтому «одна
 * станция» здесь не придирка: на тандеме уходят с обоих узлов сразу.
 */
/** U3-П13 (Б-867): проверка формы терпения (пусто — годна или формы нет) */
export function patienceShapeProblems(x: { patienceMean?: number; patienceShape?: PatienceShape; patienceCv?: number }): string[] {
  const out: string[] = [];
  if (x.patienceShape === undefined && x.patienceCv === undefined) return out;
  if (x.patienceShape !== undefined && !(PATIENCE_SHAPES as readonly string[]).includes(x.patienceShape)) out.push(`форма «${String(x.patienceShape)}» — ${PATIENCE_SHAPES.join(' | ')} (экспонента — без поля)`);
  if (x.patienceShape === undefined || x.patienceCv === undefined) out.push('форма терпения задаётся парой patienceShape + patienceCv');
  else if (!(Number.isFinite(x.patienceCv) && x.patienceCv > 0)) out.push('patienceCv — число > 0');
  else if (x.patienceShape === 'weibull') { const w = timeDistProblem({ kind: 'weibull', mean: Math.max(x.patienceMean ?? 1, 1), cv: x.patienceCv }); if (w !== undefined) out.push(`Вейбулл: ${w}`); }
  if (!(x.patienceMean !== undefined && x.patienceMean > 0)) out.push('форма терпения без patienceMean > 0 не действует — задайте среднее');
  return out;
}

export function erlangARefusal(net: SandboxNet): string | null {
  // U3-П13 (Б-867): Erlang A выведен для экспоненциального терпения
  const shaped = [net.source, ...net.stations].some((x) => x.patienceShape !== undefined);
  if (shaped) {
    return 'терпение задано формой (логнормаль / гамма / Вейбулл), а Erlang A выведен для ЭКСПОНЕНЦИАЛЬНОГО терпения '
      + '(уход с постоянной интенсивностью). Точного эталона для такой формы нет — судить по замеру DES.';
  }
  if (hasForkJoin(net)) {
    return 'сеть содержит барьер (fork/join): заявка ждёт сборки, а Erlang A знает одну очередь '
      + 'без ветвлений. Судить по замеру DES и границам max ≤ W_сборки ≤ Σ.';
  }
  if ((net.rules?.length ?? 0) > 0) {
    return 'в сети есть правило «ЕСЛИ … ТО …»: часть заявок ждёт ВНЕ системы, и стационарного '
      + 'режима, который считает формула, здесь не существует. Судить по замеру DES.';
  }
  if (usesResourcePool(net)) {
    return 'станции берут людей из общего пула: число приборов принадлежит нескольким узлам сразу, '
      + 'а Erlang A знает постоянное c у ОДНОЙ станции. Судить по замеру DES и рамке пула.';
  }
  if ((net.source.classes?.length ?? 0) > 0) {
    return 'заданы классы заявок: очередь разбирается по приоритету, а Erlang A знает одну общую '
      + 'очередь FCFS. Судить по замеру DES и таблице «🎫 Классы».';
  }
  if (net.source.profile !== undefined) {
    return 'задан профиль λ(t): вход нестационарный, а Erlang A выведен для постоянной λ. '
      + 'Судить по замеру DES.';
  }
  if (net.stations.length !== 1) {
    return `в сети ${net.stations.length} станции, а Erlang A описывает ОДНУ очередь. Терпение здесь — `
      + 'бюджет на ВСЮ жизнь заявки, поэтому уходят сразу с нескольких узлов, и сложить их '
      + 'одноузловой формулой нельзя. Судить по замеру DES (колонка «ушли» стоит у каждого узла).';
  }
  const st = net.stations[0]!;
  if (st.staffing !== undefined) {
    return 'у станции расписание смен: мощность меняется во времени, а M/M/c+M знает одно постоянное '
      + 'число приборов. Ни Кингман, ни Erlang A такую систему не описывают — судить по замеру DES.';
  }
  if (st.out.some((e) => e.to !== SANDBOX_SINK)) {
    return 'у станции есть возврат/доработка: поток на входе перестаёт быть пуассоновским, а Erlang A '
      + 'выведен для пуассоновского входа. Судить по замеру DES.';
  }
  if (st.out.some((e) => e.retry !== undefined)) {
    return 'на ребре задана политика повторов: попытки и паузы Erlang A не моделирует вовсе. '
      + 'Судить по замеру DES.';
  }
  if (st.inputCap !== undefined) {
    return 'у станции конечный буфер: часть заявок теряется на ВХОДЕ («мест нет»), а Erlang A знает '
      + 'только уход из очереди по нетерпению. Это две разные потери — судить по замеру DES.';
  }
  if (net.source.cv !== 1) {
    return `разброс входа cv=${net.source.cv}: Erlang A выведен для ПУАССОНОВСКОГО входа (cv=1), и при `
      + 'другом разбросе он считает чужую систему. Судить по замеру DES.';
  }
  if (st.serviceCv !== 1) {
    return `разброс обслуживания cv=${st.serviceCv}: Erlang A выведен для ЭКСПОНЕНЦИАЛЬНОГО обслуживания `
      + '(cv=1). Разброс — первая причина очередей в этом проекте, молчать о нём нельзя. Судить по замеру DES.';
  }
  return null;
}

/**
 * Карточка «Erlang A». null — терпения в сети нет вовсе (и карточке неоткуда
 * взяться), а НЕ «не посчиталось»: отказ — это `applicable: false` с причиной.
 */
export function patienceReference(net: SandboxNet): ReferenceCard | null {
  // U2-П9 (Б-861): у единственного шага своё терпение — оно и правит его очередью (общий бюджет там не тратится)
  const own = net.stations.length === 1 ? net.stations[0]!.patienceMean : undefined;
  const patience = own !== undefined && own > 0 ? own : net.source.patienceMean;
  if (patience === undefined || !(patience > 0)) return null;
  const id = 'erlang-a';
  const noteOff =
    'Терпение задано, а точного эталона для ЭТОЙ сети нет. Кингман в колонке «Wq≈King» терпения не '
    + 'знает вовсе: он считает, что дожидаются ВСЕ, поэтому его ожидание — верхняя граница, а при ρ≥1 '
    + 'он даёт ∞ там, где живая система просто теряет клиентов.';
  const refusal = erlangARefusal(net);
  if (refusal !== null) {
    return { id, title: ERLANG_A_TITLE, headline: HEADLINE_NONE, applicable: false, lines: [], note: noteOff, reason: refusal };
  }
  const st = net.stations[0]!;
  const lambda = net.source.lambda;
  const mu = 1 / st.serviceMean;
  let r: ErlangAResult;
  try {
    r = erlangA(lambda, mu, st.servers, 1 / patience);
  } catch (e) {
    return {
      id, title: ERLANG_A_TITLE, headline: HEADLINE_NONE, applicable: false, lines: [], note: noteOff,
      reason: `эталон отказался считать: ${e instanceof Error ? e.message : String(e)}`,
    };
  }
  const rho = (lambda * st.serviceMean) / st.servers;
  const king = rho >= 1
    ? Number.POSITIVE_INFINITY
    : kingmanWqMultiServer(rho, net.source.cv * net.source.cv, st.serviceCv * st.serviceCv, st.serviceMean, st.servers);
  const lost = `${(r.pAbandon * 100).toFixed(1)}%`;
  const lines: ReferenceLine[] = [
    { label: 'ушли, не дождавшись', value: lost },
    { label: 'Wq по ВСЕМ пришедшим (Lq/λ)', value: fmtMetric(r.Wq) },
    { label: 'Wq у дождавшихся — ВЕРХНЯЯ граница', value: fmtMetric(r.WqServedUpper) },
    { label: 'в очереди в среднем (Lq)', value: fmtMetric(r.Lq) },
    { label: 'ждали вообще (не попали на свободный прибор)', value: `${(r.pWait * 100).toFixed(1)}%` },
    { label: 'фактический поток (обслужено за единицу времени)', value: fmtMetric(r.throughput, 3) },
    { label: 'ρ по ФАКТИЧЕСКИ обслуженным', value: fmtMetric(r.rhoEffective) },
    { label: 'Кингман, Wq (то же, что в колонке «Wq≈King»)', value: fmtMetric(king) },
  ];
  /*
   * Два числа рядом — и подпись, КТО из них о чём. Просто заменить Кингмана было
   * бы полдела: человек обязан видеть, что расходятся не «точности», а вопросы.
   */
  const note = rho >= 1
    ? `Номинальная ρ=${rho.toFixed(2)} ≥ 1, и Кингман даёт Wq=∞ — «очередь растёт без предела». `
      + `Erlang A: очередь КОНЕЧНА (Lq=${fmtMetric(r.Lq)}), а цена перегрузки — ${lost} ушедших и поток `
      + `${fmtMetric(r.throughput, 3)} вместо ${fmtMetric(lambda, 3)}. Разные диагнозы при одном ρ: буфер `
      + 'здесь не лечит вовсе, лечит скорость ответа или люди.'
    : `Кингман считает, что дожидаются ВСЕ, поэтому его Wq=${fmtMetric(king)} — верхняя граница. `
      + `Erlang A на той же сцене: Wq=${fmtMetric(r.Wq)} по всем пришедшим при ${lost} ушедших. `
      + 'Разница — не «точность формулы», а другой вопрос: сколько клиентов вы теряете, пока они ждут.';
  /*
   * Б-72: cv = 1 ещё не экспонента. Без формы (логнормаль) и у формы по квантилям при cv = 1 обслуживание/приход — НЕ
   * экспоненциальные, и DES считает соседнюю систему: колл-центр заготовки даёт ~12% ушедших против 13,3% по формуле.
   * Числа формулы честные (это M/M/c+M), но «точное» — про другую систему; шапка и подпись это называют.
   */
  const offForm = [
    ...(isExpAtCv1(st.shape) ? [] : [`работы — ${st.shape === undefined ? 'логнормаль (форма не выбрана)' : SHAPE_WORD[st.shape]}`]),
    ...(isExpAtCv1(net.source.shape) ? [] : [`прихода — ${net.source.shape === undefined ? 'логнормаль (форма не выбрана)' : SHAPE_WORD[net.source.shape]}`]),
  ];
  if (offForm.length > 0) {
    const formNote = `⚠ Форма разброса ${offForm.join(', ')}: при cv = 1 это НЕ экспонента, а Erlang A выведен для экспоненты. `
      + 'Числа карточки — точные для M/M/c+M, но ваша модель в симуляции — другая система, и замер разойдётся с ними '
      + '(колл-центр заготовки: ~12% ушедших против 13,3%). Для сверки с формулой поставьте форму «как в калькуляторах» (gamma); '
      + 'если форма взята из журнала — верьте замеру, а не карточке.';
    return { id, title: ERLANG_A_TITLE, headline: HEADLINE_OTHER_FORM, applicable: true, lines, note: `${formNote} ${note}` };
  }
  return { id, title: ERLANG_A_TITLE, headline: HEADLINE_EXACT, applicable: true, lines, note };
}

/**
 * `psaSchedule` НЕ ВАЛИДИРУЕТ вход — в отличие от соседей (`validateStaffing`,
 * `poolingBounds`). На испорченном расписании (ступени не растут, отрицательные
 * приборы, пустой список) она молча считала бы арифметику по мусору. Проверка
 * стоит здесь, на границе с интерфейсом: `@ops/analytic` в этой фазе — только
 * для чтения, а молчаливый NaN на экране от этого не становится законным.
 */
export function scheduleInputProblem(s: ScheduleShape, lambda: number, mu: number): string | null {
  try {
    validateStaffing(s);
  } catch (e) {
    return `расписание не проходит проверку: ${e instanceof Error ? e.message : String(e)}`;
  }
  if (!(Number.isFinite(lambda) && lambda > 0)) return `λ на станции = ${lambda}: нужно число > 0`;
  if (!(Number.isFinite(mu) && mu > 0)) return `μ станции = ${mu}: нужно число > 0 (τ обслуживания > 0)`;
  return null;
}

/** `psaSchedule` с проверкой входа: мусор отдаёт ОТКАЗ С ПРИЧИНОЙ, а не арифметику. */
export function psaScheduleChecked(s: ScheduleShape, lambda: number, mu: number): SchedulePsaResult {
  const bad = scheduleInputProblem(s, lambda, mu);
  if (bad !== null) {
    return { steps: [], meanServers: NaN, Lq: NaN, overloadedSteps: [], applicable: false, reason: bad };
  }
  return psaSchedule(s, lambda, mu);
}

/**
 * Ловушка усреднения с ПРОБРОШЕННЫМ отказом.
 *
 * `averagingTrap` в `@ops/analytic` возвращает `psaLq`/`ratio` = NaN, когда PSA
 * неприменима, и НЕ говорит почему — молчаливый NaN, который в этом проекте
 * считается дефектом. Здесь причина едет вместе с числами; при этом `naiveLq`
 * сохраняется и в отказе: именно он — то спокойное число, которое усреднение
 * показало бы вместо отсутствующей оценки.
 */
export interface AveragingTrapChecked {
  applicable: boolean;
  psaLq: number;
  naiveLq: number;
  naiveServers: number;
  /** во сколько раз усреднение мощности ЗАНИЖАЕТ очередь; NaN — оценки нет */
  ratio: number;
  reason?: string;
}

export function averagingTrapChecked(s: ScheduleShape, lambda: number, mu: number): AveragingTrapChecked {
  const psa = psaScheduleChecked(s, lambda, mu);
  if (!psa.applicable) {
    const naiveServers = Math.max(1, Math.ceil(Number.isFinite(psa.meanServers) ? psa.meanServers : 1));
    const rhoNaive = lambda / (naiveServers * mu);
    const naiveLq = Number.isFinite(rhoNaive) && rhoNaive < 1 ? averagingTrap(s, lambda, mu).naiveLq : Number.POSITIVE_INFINITY;
    return {
      applicable: false,
      psaLq: NaN,
      naiveLq,
      naiveServers,
      ratio: NaN,
      reason: psa.reason ?? 'приближение неприменимо (причина не названа — это дефект)',
    };
  }
  const t = averagingTrap(s, lambda, mu);
  return { applicable: true, psaLq: t.psaLq, naiveLq: t.naiveLq, naiveServers: t.naiveServers, ratio: t.ratio };
}

/**
 * Почему PSA неприменима к сети в целом (null — применима). Отдельно от
 * `psaSchedule`: та смотрит на расписание, а это — на всё остальное, что делает
 * стационарную M/M/c ступени чужой системой.
 */
export function psaNetRefusal(net: SandboxNet): string | null {
  if (hasForkJoin(net)) {
    return 'сеть содержит барьер (fork/join): закрытой формы для ступени с ветвями нет. Судить по замеру DES.';
  }
  if ((net.rules?.length ?? 0) > 0) {
    return 'в сети есть правило «ЕСЛИ … ТО …»: часть заявок ждёт ВНЕ системы, и стационарного режима '
      + 'на ступени не существует. Судить по замеру DES.';
  }
  if (usesResourcePool(net)) {
    /**
     * 🔴 Найдено МУТАЦИЕЙ (конъюнкт не был покрыт ни одной сценой): отказ нужен
     * не только пулевой станции. В сети с пулом и мощность, и поток зависят от
     * того, кто из людей сейчас в смене, — а PSA видит только расписание САМОЙ
     * станции. То есть даже у соседа со своими приборами вход перестаёт быть
     * стационарным, и стационарная M/M/c ступени считает не ту систему.
     */
    return 'в сети есть станции на общем пуле людей: смены принадлежат ЧЕЛОВЕКУ, а не станции, поэтому '
      + 'и мощность, и поток зависят от того, кто сейчас в смене, — расписание станции этого не '
      + 'описывает. Судить по замеру DES и таблице «👥 Люди».';
  }
  if (hasAnyPatience(net)) { // U2-П9: и своё терпение шага
    return 'задано терпение: на ступени с нехваткой мощности клиенты уходят, а M/M/c ступени считает, '
      + 'что дожидаются все. Совместной закрытой формы «смены + терпение» нет. Судить по замеру DES.';
  }
  if ((net.source.classes?.length ?? 0) > 0) {
    return 'заданы классы заявок: очередь разбирается по приоритету, а M/M/c ступени знает одну общую. '
      + 'Судить по замеру DES.';
  }
  if (net.source.profile !== undefined) {
    return 'задан профиль λ(t): нестационарны И спрос, И мощность, а PSA умеет усреднять только по '
      + 'ступеням мощности. Судить по замеру DES.';
  }
  if (net.source.cv !== 1) {
    return `разброс входа cv=${net.source.cv}: ступень считается по M/M/c (пуассоновский вход). Судить по замеру DES.`;
  }
  return null;
}

/**
 * Карточки PSA — ПО СТАНЦИИ (у каждой своя λ, своё τ и своё расписание).
 *
 * Здесь же подключён `capacityIntegral` из `@ops/core`: средняя мощность за
 * период считается ВТОРЫМ, независимым маршрутом (аналитический интеграл по
 * ступеням) и сверяется с тем, что насчитала `psaSchedule`. Разошлись — значит
 * неверен ровно один, и знать это надо ДО того, как число уедет на экран.
 */
export function staffingReferences(net: SandboxNet): ReferenceCard[] {
  const staffed = net.stations.filter((s) => s.staffing !== undefined);
  const poolShifts = (net.resources ?? []).some((r) => r.staffing !== undefined);
  if (staffed.length === 0 && !poolShifts) return [];
  /**
   * 🔴 АУДИТ 4 (живой экран): ЭТА ПОДПИСЬ СПОРИЛА С ЧИСЛОМ НА ТОМ ЖЕ ЭКРАНЕ.
   *
   * Стояло: «поэтому он ЗАНИЖАЕТ загрузку и очередь» — статической строкой, без
   * оглядки на сеть. А в колонке «Wq≈King» рядом стояло **∞**, то есть
   * максимальное ЗАВЫШЕНИЕ: у той станции штат был 1 при средней смене 2.50,
   * и Кингман видел мощность МЕНЬШЕ фактической.
   *
   * Направление ошибки выводится из сети: Кингман считает по ШТАТУ, PSA — по
   * средней мощности смен. Штат больше — Кингман занижает очередь, меньше —
   * завышает. Одна и та же подпись для обоих случаев была бы враньём в половине.
   *
   * 🔴 Вторая находка того же аудита: сюда были ВШИТЫ ЧИСЛА ЧУЖОГО ЗАМЕРА
   * («ρ=0.40 / Wq=0.10 против 0.84 / 5.13, мимо в 51 раз») и печатались рядом с
   * живыми — дословно одинаково на двух РАЗНЫХ сетях. Человек читал их как
   * свойство своей. Убраны: контраст на этом экране и так считается по ЖИВОЙ
   * сети строкой «во сколько раз усреднение занижает очередь».
   */
  const noteFor = (station?: SandboxStation): string => {
    const shape = station?.staffing;
    const period = shape?.period;
    const mean = shape === undefined || period === undefined || !(period > 0)
      ? Number.NaN
      : capacityIntegral(shape, 0, period) / period;
    const staff = station?.servers ?? Number.NaN;
    const dir = Number.isFinite(mean) && Number.isFinite(staff)
      ? (staff > mean
        ? `он ЗАНИЖАЕТ загрузку и очередь: штат ${staff} против ${mean.toFixed(2)} в смене — он видит мощности БОЛЬШЕ, чем есть`
        : `он ЗАВЫШАЕТ загрузку и очередь: штат ${staff} против ${mean.toFixed(2)} в смене — он видит мощности МЕНЬШЕ, чем есть`)
      : 'направление его ошибки зависит от того, больше штат или средняя мощность смены';
    return 'Смены заданы, а точной формулы для этой сети нет. Кингман в колонке «Wq≈King» берёт ШТАТ '
      + `станции и считает мощность постоянной, поэтому ${dir}.`;
  };
  const noteOff = noteFor(undefined);
  const netRefusal = psaNetRefusal(net);
  if (staffed.length === 0) {
    return [{
      id: 'psa:pool', title: `${PSA_TITLE_PREFIX} (смены людей)`, headline: HEADLINE_NONE, applicable: false, lines: [], note: noteOff,
      reason: 'смены принадлежат ЛЮДЯМ пула, а не станции: мощность узла складывается из чужих расписаний, '
        + 'и поточечно-стационарного приближения для неё нет. Судить по замеру DES и таблице «👥 Люди».',
    }];
  }
  /*
   * Порядок важен: сетевой отказ проверяется ДО уравнений потока. Иначе на
   * форк-сети человек читал бы «уравнения не составляются» вместо «в сети
   * барьер» — техническую причину вместо своей, а `effectiveLambda` на такой
   * сети ещё и БРОСАЕТ (в Б6 такой бросок из рендера давал белый экран).
   */
  const refuseAll = (reason: string): ReferenceCard[] => staffed.map((st) => ({
    id: `psa:${st.id}`, title: `${PSA_TITLE_PREFIX} · ${st.id}`, headline: HEADLINE_NONE,
    applicable: false, lines: [], note: noteOff, reason,
  }));
  if (netRefusal !== null) return refuseAll(netRefusal);
  let lam: Record<string, number> = {};
  try {
    lam = effectiveLambda(net);
  } catch (e) {
    // сеть на полпути правки (замкнутая петля без выхода) — строка, а не исключение
    return refuseAll(`уравнения потока не составляются: ${e instanceof Error ? e.message : String(e)}`);
  }
  return staffed.map((st) => {
    const id = `psa:${st.id}`;
    const title = `${PSA_TITLE_PREFIX} · ${st.id}`;
    const sched = st.staffing!;
    const lambda = lam[st.id] ?? 0;
    const mu = 1 / st.serviceMean;
    const localRefusal = netRefusal ?? (st.serviceCv !== 1
      ? `разброс обслуживания cv=${st.serviceCv}: ступень считается по M/M/c (экспоненциальное `
        + 'обслуживание), и при другом разбросе очередь ступени — чужая величина. Судить по замеру DES.'
      : st.inputCap !== undefined
        ? 'у станции конечный буфер: часть заявок теряется на входе, а M/M/c ступени считает очередь '
          + 'бесконечной. Судить по замеру DES.'
        : st.out.some((e) => e.retry !== undefined)
          ? 'на ребре задана политика повторов: попытки и паузы приближение не моделирует. Судить по замеру DES.'
          : null);
    if (localRefusal !== null) {
      return { id, title, headline: HEADLINE_NONE, applicable: false, lines: [], note: noteOff, reason: localRefusal };
    }
    const trap = averagingTrapChecked(sched, lambda, mu);
    const psa = psaScheduleChecked(sched, lambda, mu);
    if (!psa.applicable) {
      /*
       * Наивное число НЕ печатается строкой-метрикой (иначе оно читается как
       * оценка) — оно живёт внутри причины как контрпример: «усреднение показало
       * бы вот столько, а оценки здесь нет вовсе».
       */
      const naive = Number.isFinite(trap.naiveLq)
        ? `Усреднение мощности (постоянные c=${trap.naiveServers}) показало бы Lq=${fmtMetric(trap.naiveLq)} — `
          + 'спокойное число вместо отсутствующей оценки; ровно эта ловушка и делает «среднюю мощность» опасной.'
        : `Даже усреднённая модель (постоянные c=${trap.naiveServers}) не сходится — мощности не хватает и в среднем.`;
      return { id, title, headline: HEADLINE_NONE, applicable: false, lines: [], note: noteOff, reason: `${psa.reason ?? ''} ${naive}`.trim() };
    }
    /* ВТОРОЙ маршрут к средней мощности: аналитический ∫c(t)dt по ступеням. */
    const period = sched.period ?? (sched.steps[sched.steps.length - 1]?.until ?? 0);
    const meanCap = period > 0 ? capacityIntegral(sched, 0, period) / period : NaN;
    if (!(Math.abs(meanCap - psa.meanServers) < 1e-9)) {
      return {
        id, title, headline: HEADLINE_NONE, applicable: false, lines: [], note: noteOff,
        reason: `два независимых маршрута к средней мощности разошлись: ∫c dt/период = ${fmtMetric(meanCap)}, `
          + `а приближение считает ${fmtMetric(psa.meanServers)}. Значит неверен ровно один — числа не показываем.`,
      };
    }
    const king = analyticOverlay(net).stations[st.id]?.wq;
    const lines: ReferenceLine[] = [
      { label: 'в смене в среднем (∫c dt / период)', value: fmtMetric(meanCap) },
      { label: 'штат станции (его и берёт Кингман)', value: `${st.servers}` },
      ...psa.steps.map((s, i) => ({
        label: `ступень ${i + 1}: ${fmtMetric(s.duration, 1)} ед. времени · c=${s.servers}`,
        value: `ρ=${fmtMetric(s.rho)} · Lq=${fmtMetric(s.Lq)}`,
      })),
      { label: 'Lq по PSA (взвешено по ВРЕМЕНИ ступеней)', value: fmtMetric(psa.Lq) },
      /* like-for-like с колонкой «Wq≈King»: там ожидание, а не длина очереди */
      { label: 'Wq по PSA (Литтл: Lq/λ)', value: fmtMetric(lambda > 0 ? psa.Lq / lambda : NaN) },
      { label: 'Кингман, Wq (то же, что в колонке «Wq≈King»)', value: king === undefined ? '—' : fmtMetric(king) },
      /*
       * 🔴 АУДИТ 4: `naiveServers = ceil(средней)`, и при средней 2.50 это 3 —
       * ровно ЛУЧШАЯ ступень расписания. Контраст «усреднение занижает в 4.57
       * раза» выходил льстивым: сравнивали не со средним, а с максимумом.
       * Округление теперь названо на экране, а совпадение с максимумом —
       * помечено отдельно.
       */
      {
        label: `усреднение мощности (округлено вверх до c=${trap.naiveServers} из ${fmtMetric(meanCap)}`
          + `${trap.naiveServers === Math.max(...psa.steps.map((x) => x.servers)) ? ' — это МАКСИМУМ расписания' : ''}) дало бы Lq`,
        value: fmtMetric(trap.naiveLq),
      },
      { label: 'во сколько раз усреднение ЗАНИЖАЕТ очередь', value: fmtMetric(trap.ratio) },
    ];
    /*
     * Аппроксимация пиньётся ЧИСЛОМ, и число названо однозначно: «11.4%» — это
     * разрыв в долях самой PSA (так он посчитан в замке `staffing.test.ts`),
     * а сверх замера он же составляет 12.8%. Без этой оговорки один и тот же
     * замер печатался бы двумя разными процентами.
     */
    /*
     * 🔴 АУДИТ 4: числа «PSA Lq=1.083 против DES 0.960» — с ЭТАЛОННОЙ сцены
     * проекта, а не с этой сети, и раньше они печатались так, что человек читал
     * их как свойство СВОЕЙ сети (дословно одинаково на разных сетях). Правило
     * проекта «аппроксимацию пинить ЧИСЛОМ» никуда не делось — число осталось,
     * но теперь сказано, ЧЬЁ оно.
     */
    const note = `${noteFor(st)} PSA — приближение, а не эталон: на длинных сменах без перегрузки она `
      + 'ЗАВЫШАЕТ очередь. НА ЭТАЛОННОЙ СЦЕНЕ ПРОЕКТА (не на вашей сети) это 11.4% от собственной '
      + 'оценки: PSA Lq=1.083 против замера DES 0.960 (тот же разрыв сверх замера — 12.8% сверх замера). '
      + 'Причина: стационарный уровень ступени берётся '
      + 'целиком, а очередь к нему внутри смены ещё только идёт. Насколько она мимо ЗДЕСЬ — покажет '
      + 'сравнение строк «Lq по PSA» и замера DES в таблице выше.';
    return { id, title, headline: HEADLINE_APPROX, applicable: true, lines, note };
  });
}

/** Все карточки эталонов для этой сети (пустой массив — ни терпения, ни смен). */
export function analyticReferences(net: SandboxNet): ReferenceCard[] {
  const out: ReferenceCard[] = [];
  const p = patienceReference(net);
  if (p !== null) out.push(p);
  out.push(...staffingReferences(net));
  return out;
}

/* ───── Ф50-Б7: ПЕРЕРАБОТКА ≠ ПЕРЕГРУЗКА (законная ρ>1 при сменах) ───── */

/**
 * Урок фазы числом: при сменах **ρ > 1 ЗАКОННА** (замер 1.05). Знаменатель там
 * ПЛАН (∫c dt по расписанию), числитель — ФАКТ отработанного серверо-времени:
 * заявка, взятая до конца смены, доигрывается после неё. Прятать это делением
 * на max(план, факт) значило бы стереть операционный факт.
 *
 * До этой функции такая ρ красилась ТЕМ ЖЕ алармом, что и настоящее насыщение,
 * — то есть две разные вещи назывались одним словом и одним цветом. Здесь у них
 * РАЗНЫЕ слова, разный тон и разная подсказка.
 *
 * Текст — величина, а не вёрстка: компонентных тестов в проекте нет вовсе
 * (`environment: 'node'`), поэтому запирать можно только чистую функцию.
 */
export type RhoKind = 'shared-pool' | 'no-data' | 'overtime' | 'saturated' | 'load';

export interface RhoVerdict {
  kind: RhoKind;
  /** ВИДИМАЯ строка в ячейке ρ */
  text: string;
  /** тон для цвета; 'none' — цвета нет (прочерк не имеет права быть зелёным) */
  tone: 'crit' | 'warn' | 'caution' | 'good' | 'none';
  /** подсказка (title): почему именно это слово */
  title: string;
}

/** Порог насыщения при ПОСТОЯННОЙ мощности: приборы заняты практически всегда. */
export const RHO_SATURATED = 0.98;

export function rhoVerdict(
  rho: number,
  scene: { scheduled?: boolean; sharedPool?: boolean } = {},
): RhoVerdict {
  if (scene.sharedPool === true) {
    return {
      kind: 'shared-pool',
      text: '— общий пул',
      tone: 'none',
      title: 'люди делятся между станциями — доля занятых приборов станции не определена как величина; '
        + 'смотри «людей занято» и таблицу «👥 Люди»',
    };
  }
  if (!Number.isFinite(rho)) {
    return {
      kind: 'no-data',
      text: fmtMetric(rho),
      tone: 'none',
      title: 'нет данных: за окно прогона узел не отработал ничего, по чему можно считать загрузку',
    };
  }
  if (scene.scheduled === true && rho > 1) {
    return {
      kind: 'overtime',
      text: `${fmtMetric(rho)} ⏱ переработка`,
      tone: 'warn',
      title: 'ρ > 1 при сменах ЗАКОННА: знаменатель — ПЛАН смен (∫c dt), числитель — ФАКТ отработанного '
        + 'серверо-времени. Заявка, взятая до конца смены, доигрывается после неё — это переработка, '
        + 'а не нестабильность, и делить на max(план, факт) значило бы стереть операционный факт. '
        + 'Устойчива ли смена, по одной ρ не видно: смотри Lq и колонку «ушли».',
    };
  }
  if (rho >= RHO_SATURATED) {
    return {
      kind: 'saturated',
      text: `${fmtMetric(rho)} 🔴 перегрузка`,
      tone: 'crit',
      title: scene.scheduled === true
        ? 'смена выбрана под завязку: работой занято практически всё запланированное серверо-время, '
          + 'запаса на всплеск нет. Это ещё не переработка (ρ ≤ 1), но следующий всплеск станет ею.'
        : 'приборы заняты практически всё время, а мощность здесь ПОСТОЯННА: это насыщение — очередь '
          + 'ограничена только длиной прогона, а не системой. Это НЕ переработка: доработать сверх '
          + 'смены здесь некому, смен нет.',
    };
  }
  const tone = rho >= 0.9 ? 'crit' : rho >= 0.8 ? 'warn' : rho >= 0.6 ? 'caution' : 'good';
  return {
    kind: 'load',
    text: fmtMetric(rho),
    tone,
    title: scene.scheduled === true
      ? 'загрузка считается от РЕАЛЬНО отработанного серверо-времени по расписанию (∫c dt), а не от штата'
      : 'загрузка: доля времени, когда приборы заняты',
  };
}

/**
 * Предупреждение о загрузке ДО прогона (в панели диагноза).
 *
 * У станции со сменами таких загрузок ДВЕ, и раньше называлась только одна:
 * оверлей берёт ШТАТ (ориентир при полной смене), а средняя мощность за период
 * может быть втрое меньше. Замер фазы: оверлей ρ=0.40 там, где по средней
 * мощности ρ≈0.96. Молчать об этом — то же самое, что красить переработку
 * алармом: величина одна, а вопросов два.
 */
export function stationLoadWarning(net: SandboxNet, st: SandboxStation, lambdaAt: number): string | null {
  /**
   * 🔴 Ф54-cls (HIGH, найдено независимым ревью): предупреждение считалось из
   * той самой λ, которая не знает про маршруты по классу. Замер ревьюера
   * (λ=1, срочные 10 % идут в FAST с prob 0.99, обычные 90 % — в SLOW с 0.01):
   * экран печатал «FAST: аналитическая ρ=0.99 ≥ 0.95 — узел на грани
   * насыщения» при замере ρ=0.10, и НИ СЛОВА про SLOW с ρ=0.90 и Wq=8.7.
   *
   * Инструмент не имеет права отказываться в одной панели (оверлей уже
   * отказывается) и уверенно утверждать в другой из того же неверного числа.
   */
  if (hasClassRoutes(net) || hasTimeRoutes(net) || hasTagRoutes(net)) return null;
  const mean = classMixtureAt(net, st)?.mean ?? st.serviceMean;
  const work = lambdaAt * mean;
  const rhoStaff = work / st.servers;
  if (st.staffing === undefined) {
    return rhoStaff >= 0.95
      ? `аналитическая ρ=${rhoStaff.toFixed(2)} ≥ 0.95 — узел на грани (или за гранью) насыщения`
      : null;
  }
  const sched = st.staffing;
  const period = sched.period ?? (sched.steps[sched.steps.length - 1]?.until ?? 0);
  const meanCap = period > 0 ? capacityIntegral(sched, 0, period) / period : 0;
  const rhoMean = meanCap > 0 ? work / meanCap : Number.POSITIVE_INFINITY;
  if (rhoMean >= 0.95) {
    return `по СРЕДНЕЙ мощности смен ρ=${fmtMetric(rhoMean)} ≥ 0.95 (в смене в среднем ${fmtMetric(meanCap)} `
      + `приборов, а не ${st.servers} по штату) — смена не покрывает поток. При ПОЛНОЙ смене ρ=${rhoStaff.toFixed(2)}, `
      + 'и именно это заниженное число показывает оверлей';
  }
  return rhoStaff >= 0.95
    ? `аналитическая ρ=${rhoStaff.toFixed(2)} ≥ 0.95 при ПОЛНОЙ смене — узел на грани насыщения даже при `
      + `полном штате (по средней мощности смен ρ=${fmtMetric(rhoMean)})`
    : null;
}

/* ───────────────────────── Редьюсеры add/remove ───────────────────────── */

/** Наибольший номер `<prefix><n>` среди строк (0 — нет ни одного). */
function maxNumbered(ids: Iterable<string>, prefix: string): number {
  let max = 0;
  for (const id of ids) {
    const tail = id.startsWith(prefix) ? id.slice(prefix.length) : '';
    if (tail !== '' && [...tail].every((c) => c >= '0' && c <= '9')) max = Math.max(max, Number(tail));
  }
  return max;
}

/** id всех узлов сети: станции, дороги, расщепители, барьеры. */
function allNodeIds(net: SandboxNet): string[] {
  return [
    ...net.stations.map((s) => s.id),
    ...(net.transits ?? []).map((t) => t.id),
    ...(net.forks ?? []).map((f) => f.id),
    ...(net.joins ?? []).map((j) => j.id),
  ];
}

/**
 * Новый id вида S<n> — Ф4 (R1): номер больше счётчика `idSeq` И больше любого
 * `S<n>` среди ВСЕХ видов узлов, поэтому удалённый id не переиспользуется и не
 * совпадает с id дороги. Счётчик сети сдвигается (мутирует `net` — вызывать на копии).
 */
function freshId(net: SandboxNet): string {
  // ревью a69554e (H2): id удалённого шага, о котором есть утверждения, новому шагу не выдаём — иначе слова о
  // прежнем шаге «приклеились» бы к новому (в сетях без idSeq — все файлы private reference case — удалённый id шёл повторно)
  const said = (net.claims ?? []).map((c) => c.about);
  const n = Math.max(net.idSeq ?? 0, maxNumbered([...allNodeIds(net), ...said], 'S')) + 1;
  net.idSeq = n;
  return `S${n}`;
}

/** Новый id человека пула R<n> — Ф4 (R10), тот же принцип, что у `freshId`. Мутирует `net`. */
export function freshPersonId(net: SandboxNet): string {
  const n = Math.max(net.personSeq ?? 0, maxNumbered((net.resources ?? []).map((r) => r.id), 'R')) + 1;
  net.personSeq = n;
  return `R${n}`;
}

/** Держатели рёбер со своим `out`: станции, дороги, барьеры (порядок детерминирован). */
function edgeHolders(net: SandboxNet): Array<{ id: string; out: SandboxEdge[] }> {
  return [...net.stations, ...(net.transits ?? []), ...(net.joins ?? [])];
}

/**
 * Ф4 (R4): ключи всем рёбрам без ключа и повторно выданным — детерминированно
 * по порядку (станции, дороги, барьеры; внутри — по индексу), с `edgeSeq`.
 * Мутирует `net` (вызывать на копии или на только что собранной сети).
 * Две загрузки одной сети без ключей дают одни и те же ключи; сеть, где у
 * всех рёбер свои ключи, не меняется.
 */
export function ensureEdgeKeys(net: SandboxNet): SandboxNet {
  const holders = edgeHolders(net);
  const seen = new Set<string>();
  let seq = net.edgeSeq ?? 0;
  for (const h of holders) for (const e of h.out) {
    if (e.key !== undefined) seq = Math.max(seq, maxNumbered([e.key], 'e'));
  }
  let changed = false;
  for (const h of holders) {
    for (const e of h.out) {
      if (e.key !== undefined && !seen.has(e.key)) { seen.add(e.key); continue; }
      e.key = `e${++seq}`;
      seen.add(e.key);
      changed = true;
    }
  }
  if (changed || (net.edgeSeq ?? 0) < seq) net.edgeSeq = seq;
  return net;
}

/**
 * Ф4 (R3): ключ ребра живёт, пока у ребра ТЕ ЖЕ концы. Ребро, чей ключ в
 * `prev` вёл из другого узла или в другой узел, — новое (склейка в
 * `removeStation`, перенос выходов в `addStation`, смена цели): ключ
 * снимается и выдаётся новый. Мутирует `next` (копию).
 */
export function settleEdgeKeys(prev: SandboxNet, next: SandboxNet): SandboxNet {
  const was = new Map<string, string>();
  for (const h of edgeHolders(prev)) for (const e of h.out) {
    if (e.key !== undefined) was.set(e.key, `${JSON.stringify([h.id, e.to])}`);
  }
  for (const h of edgeHolders(next)) for (const e of h.out) {
    if (e.key === undefined) continue;
    const ends = was.get(e.key);
    if (ends !== undefined && ends !== `${JSON.stringify([h.id, e.to])}`) delete e.key;
  }
  // счётчик не откатывается: ключи, выданные в prev, не выдаются повторно
  if ((prev.edgeSeq ?? 0) > (next.edgeSeq ?? 0)) next.edgeSeq = prev.edgeSeq;
  return ensureEdgeKeys(next);
}

/**
 * Ф4 (R5): сеть для хэша — без служебных id (ключи рёбер, счётчики): сеть с
 * ключами и та же сеть без них — один `netHash`/`planId`, журнал экспериментов
 * не рвётся. `descriptive` снимает и описание (бизнес, происхождение) — для
 * хэша сценария, где важна только физика. `planId` описание НЕ снимает: иначе
 * сменились бы id уже записанных планов.
 */
/**
 * U3-P9: описание узлов для хэша — без меток типов приоров (`stepType`, `routeTypes`): разметка не меняет planId.
 * Сеть без меток — тот же объект (planId прежний бит-в-бит); запись, где были только метки, — как будто её нет.
 */
function businessForHash(business: Record<string, BusinessInfo>): { business?: Record<string, BusinessInfo> } {
  if (!Object.values(business).some((b) => b.stepType !== undefined || b.routeTypes !== undefined)) return { business };
  const kept: Array<[string, BusinessInfo]> = [];
  for (const [id, b] of Object.entries(business)) {
    const { stepType: _st, routeTypes: _rt, ...rest } = b;
    if (Object.keys(rest).length > 0 || (b.stepType === undefined && b.routeTypes === undefined)) kept.push([id, rest]);
  }
  return kept.length > 0 ? { business: Object.fromEntries(kept) } : {};
}

export function hashableNet(net: SandboxNet, opts: { descriptive?: boolean } = {}): SandboxNet {
  const strip = (out: SandboxEdge[]): SandboxEdge[] => out.map(({ key: _k, ...e }) => e);
  // У2 (ревью MED): метки чисел (`params`) в хэш не входят НИКОГДА — правка метки не должна менять
  // planId и рвать журнал эксперимента; у старых сетей меток нет, их id прежние
  const { idSeq: _i, edgeSeq: _e, personSeq: _p, logSplit: _ls /* U3-П5 (Б-50): описание, не физика */, business, provenance, params: _params, calibration: _cal, claims: _claims, costs: _costs, levers: _lev, optimize: _opt, departments: _dep, ...rest } = net;
  return {
    ...rest,
    // Д4: ставка — деньги, не физика: правка ставки не меняет planId и не рвёт журнал эксперимента
    // П10: отдел — орг-структура, не физика: разметка отделов не меняет planId
    // Б-354: принятое допущение «очередь до смены — норма» — текст, не физика: planId не меняет
    stations: net.stations.map(({ rate: _r, department: _d, queueUntilShift: _q, ...s }) => ({ ...s, out: strip(s.out) })),
    ...(net.resources ? { resources: net.resources.map(({ rate: _r, department: _d, income: _inc, ...r }) => r) } : {}),
    ...(net.transits ? { transits: net.transits.map(({ department: _d, ...t }) => ({ ...t, out: strip(t.out) })) } : {}),
    ...(net.joins ? { joins: net.joins.map((j) => ({ ...j, out: strip(j.out) })) } : {}),
    // U3-P9: метки типов для приоров (stepType/routeTypes) — описание, planId не меняют; у сетей без них — тот же объект
    ...(!opts.descriptive && business !== undefined ? businessForHash(business) : {}),
    ...(!opts.descriptive && provenance !== undefined ? { provenance } : {}),
  };
}

/** Сеть уже живёт с ключами рёбер (есть ключ или счётчик). */
export function hasEdgeKeys(net: SandboxNet): boolean {
  return net.edgeSeq !== undefined || edgeHolders(net).some((h) => h.out.some((e) => e.key !== undefined));
}

/**
 * Редьюсер + ключи рёбер. Отказ (та же сеть) не трогает исходную. Сеть без
 * ключей остаётся без ключей (чистые функции на литералах, старые выгрузки) —
 * ключи ей выдаёт стор при загрузке (`withNet` → `ensureEdgeKeys`), и дальше
 * каждая правка идёт по ключёванной сети.
 */
const keyed = (net: SandboxNet, next: SandboxNet): SandboxNet =>
  // ревью cba0ad1: метки удалённых шагов не висят (номер переиспользуется — метка досталась бы новому шагу)
  pruneMarks(next === net || !hasEdgeKeys(net) ? next : settleEdgeKeys(net, next));

/**
 * `loopTo` — цели рёбер-петель `afterId` (переделка на месте, возврат назад), которые остаются у него; их
 * определяет вызывающий тем же правилом, что рисует холст (`loopEdges`). Без него весь выход переезжает в
 * новый шаг (поведение до 07.11; рабочий код всегда передаёт список).
 */
export function addStation(net: SandboxNet, afterId: string | null, loopTo?: ReadonlySet<string>): SandboxNet {
  return keyed(net, addStationRaw(net, afterId, loopTo));
}
/** Чью политику повторов оставить на склеенном пути, когда у входа и выхода они разные (У3). */
export type RetryConflictChoice = 'incoming' | 'outgoing';

export function removeStation(net: SandboxNet, id: string, choice?: RetryConflictChoice): SandboxNet {
  return keyed(net, removeStationRaw(net, id, choice));
}
export function addBranch(net: SandboxNet, parentId: string): SandboxNet {
  return keyed(net, addBranchRaw(net, parentId));
}
export function makeParallel(net: SandboxNet, stationId: string, k = 2): SandboxNet {
  return keyed(net, makeParallelRaw(net, stationId, k));
}
export function unmakeParallel(net: SandboxNet): SandboxNet {
  return keyed(net, unmakeParallelRaw(net));
}

/**
 * Добавить станцию с дефолтами (mean=1, cv=1, c=1), встроенную в цепочку:
 * afterId — его out переносится новой, afterId.out = [{to: new, prob: 1}];
 * null — «перед SINK»: все рёбра в SINK перенаправляются на новую.
 */
/** У5: у выходов `afterId` несколько РАЗНЫХ политик повторов — вставка оставит их на выходах новой станции. */
export function addStationRetryNote(net: SandboxNet, afterId: string | null, loopTo?: ReadonlySet<string>): string | null {
  const after = afterId === null ? undefined : net.stations.find((s) => s.id === afterId);
  if (after === undefined) return null;
  // ревью 07.11: петли, оставшиеся у узла, — не «выходы новой станции»
  // ревью-4: при маршруте по классам/часам вставка переносит весь выход (петли тоже) — тогда и подсказка о них
  const routed = after.out.some((e) => e.classes !== undefined || e.probByClass !== undefined || e.when !== undefined);
  const outs = after.out.filter((e) => e.to !== after.id && (routed || !(loopTo?.has(e.to) ?? false)));
  const withR = outs.filter((e) => e.retry !== undefined);
  const distinct = new Set(withR.map((e) => JSON.stringify(e.retry)));
  return distinct.size > 1 || (withR.length > 0 && withR.length < outs.length)
    ? `у выходов «${after.id}» ${distinct.size > 1 ? 'разные политики повторов' : 'повторы не у всех'} — они остались на выходах новой станции; проверь, чья это попытка`
    : null;
}

function addStationRaw(net: SandboxNet, afterId: string | null, loopTo?: ReadonlySet<string>): SandboxNet {
  const next = cloneNet(net);
  const id = freshId(next);
  const nova: SandboxStation = { id, serviceMean: 1, serviceCv: 1, servers: 1, out: [] };

  if (next.stations.length === 0) {
    nova.out = [{ to: SANDBOX_SINK, prob: 1 }];
    next.stations.push(nova);
    return next;
  }

  const after = afterId !== null ? next.stations.find((s) => s.id === afterId) : undefined;
  if (after) {
    /*
     * Ревью 07.11 (кнопка «＋ шаг после»): петли `after` — переделка на месте (ребро в себя) и возврат
     * назад (ребро в узел, из которого `after` снова достижим) — решение САМОГО `after`. Раньше они уезжали
     * в новый шаг: «S1 переделывает 20%» становилось «новый шаг возвращает в S1». Теперь петли остаются,
     * в новый шаг идёт только поток вперёд. Рёбра с маршрутом по классам/часам — как раньше (их доли
     * не складываются в одно ребро).
     */
    const routed = after.out.some((e) => e.classes !== undefined || e.probByClass !== undefined || e.when !== undefined);
    // ревью-2 07.11: «из цели достижим after» ловило и поток ВПЕРЁД (следующий шаг сам возвращает в after) —
    // петля только та, что рисует холст (обход от входа), её передаёт вызывающий
    // ревью-3: переделка на месте — всегда петля (холст не видит шаг, до которого доходит только доля класса)
    const keep = routed || loopTo === undefined ? [] : after.out.filter((e) => e.to === after.id || loopTo.has(e.to));
    const fwd = keep.length === 0 ? after.out : after.out.filter((e) => !keep.includes(e));
    if (keep.length > 0 && fwd.length > 0) {
      const share = fwd.reduce((a, e) => a + e.prob, 0);
      nova.out = fwd.map((e) => ({ ...e, prob: e.prob / share }));
      after.out = [...keep, { to: id, prob: share }];
      const iNew = after.out.length - 1;
      const outs0 = nova.out;
      const rs0 = outs0.filter((e) => e.retry !== undefined).map((e) => e.retry!);
      if (rs0.length === outs0.length && new Set(rs0.map((r) => JSON.stringify(r))).size === 1) {
        after.out[iNew]!.retry = { ...rs0[0]!, ...(rs0[0]!.backoff ? { backoff: { ...rs0[0]!.backoff } } : {}) };
        nova.out = nova.out.map((e) => { const { retry: _r, ...rest } = e; return rest; });
      }
      next.stations.splice(next.stations.indexOf(after) + 1, 0, nova);
      return next;
    }
    nova.out = after.out;
    after.out = [{ to: id, prob: 1 }];
    /*
     * У5 (владелец 29.09): повторы — политика ПОПЫТКИ передать дальше, и попытку делает
     * `after`. Одна политика на выходах — она остаётся на after→новая, а у новой станции
     * снимается (раньше уезжала на новая→S3: смысл сдвигался на чужой шаг). Несколько РАЗНЫХ
     * политик в одно ребро не сводятся — остаются на выходах новой (см. addStationRetryNote).
     */
    const outs = nova.out.filter((e) => e.to !== after.id);
    const rs = outs.filter((e) => e.retry !== undefined).map((e) => e.retry!);
    const distinct = new Set(rs.map((r) => JSON.stringify(r)));
    // ревью: у части выходов повторов нет — перенос на after→новая распространил бы их на ЧУЖОЙ поток
    if (distinct.size === 1 && rs.length === outs.length) {
      after.out[0]!.retry = { ...rs[0]!, ...(rs[0]!.backoff ? { backoff: { ...rs[0]!.backoff } } : {}) };
      nova.out = nova.out.map((e) => {
        if (e.retry === undefined || e.to === after.id) return e;
        const { retry: _r, ...rest } = e;
        return rest;
      });
    }
    const i = next.stations.indexOf(after);
    next.stations.splice(i + 1, 0, nova);
  } else {
    /*
     * Перед SINK: перехватываем все рёбра в сток — И У ДОРОГ, И У БАРЬЕРОВ.
     *
     * 🔴 Найдено независимым ревью: цикл шёл только по станциям, поэтому новый
     * шаг встраивался в ЧАСТЬ потока. Замер: сеть с дорогой после вставки дала
     * «ВЫДАЧА недостижима от источника» и «S1 недостижима» — а там, где
     * достижимость случайно уцелела, шаг молча применялся не ко всем заявкам.
     */
    for (const st of next.stations) {
      for (const e of st.out) if (e.to === SANDBOX_SINK) e.to = id;
      mergeDuplicateEdges(st);
    }
    for (const tr of next.transits ?? []) {
      for (const e of tr.out) if (e.to === SANDBOX_SINK) e.to = id;
    }
    for (const j of next.joins ?? []) {
      for (const e of j.out) if (e.to === SANDBOX_SINK) e.to = id;
    }
    nova.out = [{ to: SANDBOX_SINK, prob: 1 }];
    next.stations.push(nova);
  }
  return next;
}

/**
 * Слить дубли рёбер по одному target (суммируя prob).
 *
 * 🔴 Ф54-cls (найдено независимым ревью, HIGH): раньше ключом был ОДИН `to`, и
 * функция пересобирала весь `out`, теряя `classes` — «срочные едут этой веткой»
 * молча превращалось в «едут все», без единой ошибки. Ключ теперь пара
 * (цель, кому открыто): сливать «для срочных 0.3» с «для обычных 0.2» в одно
 * ребро 0.5 нельзя — это разные маршруты, а не дубль.
 */
function mergeDuplicateEdges(holder: { out: SandboxEdge[] }): void {
  /*
   * Политика повторов входит в КЛЮЧ, а не теряется при слиянии: два ребра в один
   * и тот же сток с РАЗНЫМИ maxAttempts — это разные правила, складывать их доли
   * нельзя. Раньше поле `retry` не переносилось вовсе, и слияние дублей молча
   * снимало повторы (до аудита 15.09 сюда не попадало ни одного ребра с retry).
   */
  const key = (e: SandboxEdge): string =>
    `${e.to} ${e.classes === undefined ? '*' : [...e.classes].sort().join(',')} ${e.retry === undefined ? '-' : JSON.stringify(e.retry)}`
    // У5: рёбра со своими долями классов не склеиваются (сумма долей по классу — не сумма prob)
    + (e.probByClass === undefined ? '' : ` pbc#${holder.out.indexOf(e)}`)
    // У8: рёбра с окнами времени не склеиваются (сумма долей с разными окнами — другой маршрут)
    + (e.when === undefined ? '' : ` when#${holder.out.indexOf(e)}`)
    // У9: метка входит в ключ (иначе склейка с ребром без метки её съела бы); последствия не склеиваются
    + (e.tag === undefined ? '' : ` tag=${e.tag}`)
    + (e.probByTag === undefined ? '' : ` pbt#${holder.out.indexOf(e)}`);
  const acc = new Map<string, { edge: SandboxEdge; prob: number; n: number }>();
  for (const e of holder.out) {
    const k = key(e);
    const prev = acc.get(k);
    if (prev) { prev.prob += e.prob; prev.n++; }
    else acc.set(k, { edge: e, prob: e.prob, n: 1 });
  }
  if (acc.size < holder.out.length) {
    holder.out = [...acc.values()].map(({ edge, prob, n }) => ({
      to: edge.to,
      prob,
      ...(edge.classes !== undefined ? { classes: [...edge.classes] } : {}),
      // У5 (ревью HIGH): пересборка теряла доли классов у НЕсклеенных соседей — физика менялась молча
      ...(edge.probByClass !== undefined ? { probByClass: { ...edge.probByClass } } : {}),
      ...(edge.when !== undefined ? { when: structuredClone(edge.when) } : {}),
      ...(edge.tag !== undefined ? { tag: edge.tag } : {}),
      ...(edge.probByTag !== undefined ? { probByTag: { ...edge.probByTag } } : {}),
      ...(edge.retry !== undefined ? { retry: { ...edge.retry } } : {}),
      // Ф4 (R3): не склеенное ребро сохраняет ключ; склеенное — новое ребро, ключ новый
      ...(n === 1 && edge.key !== undefined ? { key: edge.key } : {}),
    }));
  }
}

/**
 * Эффективный out-набор станции ГЛАЗАМИ ВНЕШНЕГО ВХОДА: self-петли выкинуты,
 * вероятности перенормированы (поток, покинувший станцию, распределяется по
 * остальным целям пропорционально). Пусто/вырождено → [{SINK, 1}].
 */
function effectiveOut(victim: SandboxStation): SandboxEdge[] {
  const rest = victim.out.filter((e) => e.to !== victim.id && e.prob > 0);
  const sum = rest.reduce((a, e) => a + e.prob, 0);
  if (rest.length === 0 || sum <= 0) return [{ to: SANDBOX_SINK, prob: 1 }];
  // Ф54-cls: «кому открыто» — часть маршрута, а не оформление: пересборка обязана
  // его сохранить, иначе удаление соседней станции молча открывает ветку всем
  return rest.map((e) => ({
    to: e.to,
    prob: e.prob / sum,
    ...(e.classes !== undefined ? { classes: [...e.classes] } : {}),
    // У3 (владелец 29.09): повторы ВЫХОДА удаляемой станции едут дальше (раньше терялись молча)
    ...(e.retry !== undefined ? { retry: e.retry } : {}),
  }));
}

const retryText = (r: SandboxRetry): string =>
  `${r.maxAttempts} попыт.${r.backoff ? `, пауза ${r.backoff.kind === 'const' ? r.backoff.delay : `${r.backoff.base}×${r.backoff.factor ?? 2}`}` : ''}`;
const sameRetry = (a: SandboxRetry, b: SandboxRetry): boolean => JSON.stringify(a) === JSON.stringify(b);

/** Что станет с политиками повторов при удалении станции — показать ДО удаления (У3). */
export interface RemoveStationPlan {
  /** переносится на склеенный путь: «S1→S3: 3 попыт. (выход S2)» */
  carried: string[];
  /** теряется вместе с удаляемой: её self-петли, пути, которыми никто не идёт */
  lost: string[];
  /** у входа и выхода РАЗНЫЕ повторы — нужен выбор человека */
  conflicts: Array<{ from: string; to: string; incoming: string; outgoing: string }>;
}

export function removeStationPlan(net: SandboxNet, id: string): RemoveStationPlan {
  const plan: RemoveStationPlan = { carried: [], lost: [], conflicts: [] };
  const victim = net.stations.find((s) => s.id === id);
  if (!victim) return plan;
  for (const e of victim.out) {
    if (e.to === id && e.retry !== undefined) plan.lost.push(`${id}→${id}: ${retryText(e.retry)} (петля удаляемой станции)`);
  }
  const out = effectiveOut(victim);
  // вход не станция: источник, дорога, барьер — повторов не держат, повторы выхода ТЕРЯЮТСЯ (ревью)
  const holders: Array<{ who: string; what: string }> = [];
  if (sourceRoute(net) === id) holders.push({ who: 'источник', what: 'у источника повторов нет' });
  for (const tr of net.transits ?? []) if (tr.out.some((e) => e.to === id)) holders.push({ who: tr.id, what: 'у дороги повторов нет' });
  for (const j of net.joins ?? []) if (j.out.some((e) => e.to === id)) holders.push({ who: j.id, what: 'у барьера повторов нет' });
  for (const h of holders) {
    for (const o of out) if (o.retry !== undefined) plan.lost.push(`${h.who}→${o.to}: ${retryText(o.retry)} (выход ${id}→${o.to}; ${h.what})`);
  }
  for (const st of net.stations) {
    if (st.id === id) continue;
    for (const e of st.out) {
      if (e.to !== id) continue;
      for (const o of out) {
        const cls = e.classes === undefined ? o.classes : o.classes === undefined ? e.classes : e.classes.filter((c) => o.classes!.includes(c));
        const dead = cls !== undefined && cls.length === 0;
        const path = `${st.id}→${o.to}`;
        if (dead) {
          for (const [r, who] of [[e.retry, `вход ${st.id}→${id}`], [o.retry, `выход ${id}→${o.to}`]] as const) {
            if (r !== undefined) plan.lost.push(`${path}: ${retryText(r)} (${who}; путём никто не идёт)`);
          }
          continue;
        }
        if (e.retry !== undefined && o.retry !== undefined && !sameRetry(e.retry, o.retry)) {
          plan.conflicts.push({ from: st.id, to: o.to, incoming: retryText(e.retry), outgoing: retryText(o.retry) });
        } else if (e.retry !== undefined || o.retry !== undefined) {
          plan.carried.push(`${path}: ${retryText((e.retry ?? o.retry)!)} (${e.retry !== undefined ? `вход ${st.id}→${id}` : `выход ${id}→${o.to}`})`);
        }
      }
    }
  }
  return plan;
}

/**
 * Почему удаление станции запрещено (null — можно удалять):
 *  - последняя станция (сеть без станций невалидна);
 *  - источник указывает на станцию с НЕСКОЛЬКИМИ выходами: source.route один,
 *    ветвить его нельзя — молча взять первую ветку значило бы терять остальные.
 */
export function removeStationBlockReason(net: SandboxNet, id: string): string | null {
  const victim = net.stations.find((s) => s.id === id);
  if (!victim) return null;
  if (net.stations.length <= 1) return 'последнюю станцию удалить нельзя (сеть без станций невалидна)';
  // У5: склейка «вход × выход» умножает общие prob, а доли классов нормируются по-своему — честно не пересчитать
  const intoVictim = [...net.stations.flatMap((s) => s.out), ...(net.transits ?? []).flatMap((t) => t.out), ...(net.joins ?? []).flatMap((j) => j.out)].filter((e) => e.to === id);
  if ([...victim.out, ...intoVictim].some((e) => e.probByClass !== undefined)) {
    return `у рёбер «${id}» заданы свои доли классов — после склейки они стали бы другими; сначала уберите доли классов у входов и выходов «${id}»`;
  }
  // У8: склейка «вход × выход» с окнами времени дала бы пересечение окон — честно не пересчитать
  // У9: склейка теряла бы метки и последствия пути
  if ([...victim.out, ...intoVictim].some((e) => e.tag !== undefined || e.probByTag !== undefined)) {
    return `у рёбер «${id}» есть метки или последствия пропуска шага — после склейки память пути стала бы другой; сначала уберите их у входов и выходов «${id}»`;
  }
  if ([...victim.out, ...intoVictim].some((e) => e.when !== undefined)) {
    return `у рёбер «${id}» заданы окна времени — после склейки маршрут по часам стал бы другим; сначала уберите окна у входов и выходов «${id}»`;
  }
  if (sourceRoute(net) === id && effectiveOut(victim).length > 1) {
    return `источник входит в «${id}», у которой несколько выходов — вход источника один и ветвиться не может; сначала переключи route источника или сведи выходы станции к одному`;
  }
  return null;
}

/** Конфликт повторов без выбора человека — удаление громко остановлено (У3). */
export function removeStationRetryBlock(net: SandboxNet, id: string, choice?: RetryConflictChoice): string | null {
  const c = removeStationPlan(net, id).conflicts;
  if (c.length === 0 || choice !== undefined) return null;
  return `у пути ${c.map((x) => `${x.from}→${x.to} (вход: ${x.incoming}; выход: ${x.outgoing})`).join('; ')} разные политики повторов — выбери, какую оставить`;
}

/**
 * Удалить станцию потоко-сохраняюще: каждое входящее ребро (p) заменяется на
 * ПОЛНЫЙ out-набор удаляемой с перемножением вероятностей (p × {S3:.5, S4:.5}
 * → два ребра p·0.5), дубли мержатся. Никакие ветки не теряются (раньше всё
 * шло на первый target — сироты). Источник указывал на неё → route на её
 * единственный эффективный target; несколько выходов → удаление запрещено
 * (см. removeStationBlockReason) — возврат без изменений.
 */
function removeStationRaw(net: SandboxNet, id: string, choice?: RetryConflictChoice): SandboxNet {
  const victim = net.stations.find((s) => s.id === id);
  if (!victim) return net;
  if (removeStationBlockReason(net, id) !== null) return net;
  if (removeStationRetryBlock(net, id, choice) !== null) return net;

  const next = cloneNet(net);
  const routeBefore = sourceRoute(next);
  const out = effectiveOut(victim);

  next.stations = next.stations.filter((s) => s.id !== id);

  for (const st of next.stations) {
    const rerouted: SandboxEdge[] = [];
    for (const e of st.out) {
      if (e.to !== id) {
        rerouted.push(e);
        continue;
      }
      /*
       * Вход p × out-набор удаляемой — перемножение вероятностей.
       *
       * Ф54-cls: доступность склеенного пути — ПЕРЕСЕЧЕНИЕ доступностей его
       * половин. Ребро «сюда идут срочные» плюс выход «отсюда идут обычные»
       * даёт путь, которым не идёт никто, и такое ребро не создаётся вовсе:
       * иначе в сети появился бы мёртвый маршрут, неотличимый от живого.
       */
      for (const o of out) {
        const cls = e.classes === undefined
          ? o.classes
          : o.classes === undefined
            ? e.classes
            : e.classes.filter((c) => o.classes!.includes(c));
        if (cls !== undefined && cls.length === 0) continue;
        /*
         * Политика повторов пути: есть только у входа или только у выхода — едет она
         * (У3: раньше повторы выхода удаляемой станции терялись молча); у обоих
         * одинаковая — она же; разные — выбор человека (`choice`), без выбора
         * удаление остановлено выше (removeStationRetryBlock).
         */
        const r = e.retry !== undefined && o.retry !== undefined
          ? (choice === 'outgoing' ? o.retry : e.retry)
          : (e.retry ?? o.retry);
        rerouted.push({
          to: o.to,
          prob: e.prob * o.prob,
          ...(cls !== undefined ? { classes: [...cls] } : {}),
          ...(r !== undefined ? { retry: { ...r, ...(r.backoff ? { backoff: { ...r.backoff } } : {}) } } : {}),
        });
      }
    }
    st.out = rerouted;
    mergeDuplicateEdges(st);
  }

  if (routeBefore === id) {
    // блок-гейт выше гарантирует: здесь ровно один эффективный target
    const only = out[0]!.to;
    const stationIds = new Set(next.stations.map((s) => s.id));
    next.source.route = stationIds.has(only) ? only : next.stations[0]!.id;
  } else {
    next.source.route = routeBefore;
  }

  /**
   * 🔴 Ревью Б5 (MEDIUM): правила, следившие за удалённой станцией, оставались
   * висеть — и `validateSandbox` объявлял сеть НЕВАЛИДНОЙ, блокируя прогон.
   * Инструмент делал модель сломанной сам, а чинить её приходилось человеку.
   * Тот же принцип уже применён в Б3 к навыкам (`setStationPooled` снимает
   * навыки на станцию, вернувшуюся на свои приборы).
   */
  if (next.rules !== undefined) {
    // В4 (ревью 6aef862, M1): и правило, которое добавляет людей на удалённый шаг, — иначе сеть невалидна
    next.rules = next.rules.filter((r) => !(r.watch.kind === 'queue' && r.watch.station === id) && r.react?.station !== id);
    if (next.rules.length === 0) delete next.rules;
  }
  /**
   * И НАВЫКИ на удалённую станцию — тот же класс, найденный собственным замком:
   * ревью Б5 указало на правила, а «у «R1» навык на несуществующую станцию»
   * висело рядом ровно по той же причине. Человек, оставшийся вовсе без
   * навыков, выбывает: пустой набор — ошибка валидации.
   */
  if (next.resources !== undefined) {
    next.resources = next.resources
      .map((r) => {
        const skills = { ...r.skills };
        delete skills[id];
        return { ...r, skills };
      })
      .filter((r) => Object.keys(r.skills).length > 0);
    if (next.resources.length === 0) delete next.resources;
  }
  /**
   * 🔴 BLOCKER (найдено независимым ревью): рёбра ДОРОГ и БАРЬЕРОВ не
   * перенаправлялись вовсе. Замер: удаление станции за плечом доставки давало
   * «дорога „ПУТЬ": ребро в несуществующий узел „ВЫДАЧА"» и «из ПРИЁМ недостижим
   * SINK» — прогон заблокирован, и ни одна ошибка не называет причину («ты
   * удалил цель дороги»). При этом `removeStationBlockReason` операцию РАЗРЕШАЛ.
   *
   * Правила и навыки чистились ещё с Ф50 — это тот же класс, просто на других
   * коллекциях: удаляя узел, надо убрать ссылки на него ВЕЗДЕ, а не там, где
   * вспомнили.
   */
  const rerouteEdges = (edges: SandboxEdge[]): SandboxEdge[] => {
    const next2: SandboxEdge[] = [];
    for (const e of edges) {
      if (e.to !== id) { next2.push(e); continue; }
      // тот же принцип, что у станций: вход × out-набор удаляемой
      for (const o of out) {
        next2.push({
          to: o.to,
          prob: e.prob * o.prob,
          ...(e.classes !== undefined ? { classes: [...e.classes] } : {}),
        });
      }
    }
    return next2;
  };
  if (next.transits !== undefined) {
    next.transits = next.transits.map((t) => ({ ...t, out: rerouteEdges(t.out) }));
  }
  if (next.joins !== undefined) {
    next.joins = next.joins.map((j) => ({ ...j, out: rerouteEdges(j.out) }));
  }
  /*
   * И описание удалённого узла: «призрак» в `business` не ловится валидацией
   * ничем и уезжает в файл. Контракт с GPI — СЛИЯНИЕ по id, поэтому осиротевшая
   * запись удержала бы на дашборде узел, которого в модели нет.
   */
  if (next.business !== undefined) {
    const { [id]: _gone, ...rest } = next.business;
    if (Object.keys(rest).length === 0) delete next.business;
    else next.business = rest;
  }
  return next;
}

/* ───────────── Ф19: позиции (драг), ветвление, мост из тренажёра ───────────── */

export interface XY {
  x: number;
  y: number;
}

/**
 * Позиции ВСЕХ нод графа (SRC, станции, SINK) для React Flow.
 * Авто-лэйаут по топологической глубине (те же формулы, что раньше жили в
 * SandboxPanel.sandboxLayout) — ТОЛЬКО для нод без сохранённой позиции;
 * saved (драг пользователя) всегда приоритетнее. Авто-слоты потребляются
 * независимо от saved: раскладка остальных нод не «переезжает» от того,
 * что одну ноду перетащили. Чистая функция — тестируется без DOM.
 */
/** Шаг авто-раскладки по умолчанию (Конструктор). И5: Проектировщик — шире, узлы-линзы крупнее. */
export const LAYOUT_STEP: Readonly<XY> = { x: 210, y: 120 };

export function sandboxLayoutPositions(net: SandboxNet, saved: Record<string, XY> = {}, step: Readonly<XY> = LAYOUT_STEP): Record<string, XY> {
  const route = sourceRoute(net);
  // Ф27: барьеры участвуют в раскладке наравне со станциями — иначе ветви
  // «висят» без слоя, а сам барьер вообще не получает координат и не рисуется.
  const forks = net.forks ?? [];
  const joins = net.joins ?? [];
  /*
   * Ф53/аудит 15.09: дороги раскладываются наравне со станциями. Узел без
   * координат не рисуется вовсе, а цепочка за ним теряет слой — на схеме
   * выходило, что станция ведёт «в никуда», хотя в прогоне заявка ехала.
   */
  const transits = net.transits ?? [];
  const ids = new Set([
    ...net.stations.map((s) => s.id),
    ...forks.map((f) => f.id),
    ...joins.map((j) => j.id),
    ...transits.map((t) => t.id),
  ]);
  const succ = new Map<string, string[]>();
  for (const st of net.stations) succ.set(st.id, st.out.map((e) => e.to));
  for (const f of forks) succ.set(f.id, [...f.branches]);
  for (const j of joins) succ.set(j.id, j.out.map((e) => e.to));
  for (const t of transits) succ.set(t.id, t.out.map((e) => e.to));

  const layer = new Map<string, number>();
  if (ids.has(route)) layer.set(route, 0);
  let changed = true;
  while (changed) {
    changed = false;
    for (const id of ids) {
      const l = layer.get(id);
      if (l === undefined) continue;
      for (const to of succ.get(id) ?? []) {
        // назад-рёбра (rework) не углубляют слой — иначе BFS зациклится
        if (ids.has(to) && layer.get(to) === undefined) {
          layer.set(to, l + 1);
          changed = true;
        }
      }
    }
  }
  // отвязанные станции (невалидная сеть) — в слой 0, чтобы были видимы.
  // СТРОГО ПОСЛЕ фикспойнта BFS (аудит-2): внутри while ветка срабатывала до
  // того, как волна дошла до станции (порядок массива [C,B,A]), и C падала в
  // слой 0 вместо своего честного слоя по цепочке.
  for (const id of ids) {
    if (layer.get(id) === undefined) layer.set(id, 0);
  }
  const maxLayer = Math.max(0, ...[...layer.values()]);
  const perLayer = new Map<number, number>();
  const auto = (l: number): XY => {
    const idx = perLayer.get(l) ?? 0;
    perLayer.set(l, idx + 1);
    return { x: 40 + l * step.x, y: 40 + idx * step.y };
  };

  // null-прототип: ключи-позиции не могут подменить прототип (взлом-аудит-5);
  // чтение saved — ТОЛЬКО собственные ключи (saved['__proto__'] на plain-объекте
  // вернул бы Object.prototype вместо XY)
  const savedOf = (id: string): XY | undefined => (Object.hasOwn(saved, id) ? saved[id] : undefined);
  const out: Record<string, XY> = Object.create(null) as Record<string, XY>;
  out[SANDBOX_SRC] = savedOf(SANDBOX_SRC) ?? { x: 40, y: 40 };
  for (const st of net.stations) {
    const a = auto((layer.get(st.id) ?? 0) + 1); // слот потребляется всегда — детерминизм
    out[st.id] = savedOf(st.id) ?? a;
  }
  for (const f of forks) {
    const a = auto((layer.get(f.id) ?? 0) + 1);
    out[f.id] = savedOf(f.id) ?? a;
  }
  for (const j of joins) {
    const a = auto((layer.get(j.id) ?? 0) + 1);
    out[j.id] = savedOf(j.id) ?? a;
  }
  for (const t of transits) {
    const a = auto((layer.get(t.id) ?? 0) + 1);
    out[t.id] = savedOf(t.id) ?? a;
  }
  const aSink = auto(maxLayer + 2);
  out[SANDBOX_SINK] = savedOf(SANDBOX_SINK) ?? aSink;
  /*
   * Мёртвая очередь авто-слота не потребляет (панель кладёт её под сток), но
   * перетащенную игроком позицию обязана пережить: узел, который молча
   * возвращается на место, читается как сломанный холст.
   */
  const savedDlq = savedOf(SANDBOX_DLQ);
  if (savedDlq !== undefined) out[SANDBOX_DLQ] = savedDlq;
  return out;
}

/**
 * «+ ветка»: новая станция ПАРАЛЛЕЛЬНО родителю. Родительский поток делится
 * 50/50: прежние рёбра родителя × 0.5 + новое ребро → новая станция (prob 0.5);
 * новая станция копирует ПРЕЖНИЙ out-набор родителя целиком (несколько целей /
 * rework-петля — как есть). Дефолты новой — как в addStation (mean=1, cv=1, c=1).
 * Валидная сеть остаётся валидной: Σprob = 0.5·Σстарых + 0.5 = 1.
 */
function addBranchRaw(net: SandboxNet, parentId: string): SandboxNet {
  if (!net.stations.some((s) => s.id === parentId)) return net;
  const next = cloneNet(net);
  const parent = next.stations.find((s) => s.id === parentId)!;
  const id = freshId(next);
  const nova: SandboxStation = {
    id,
    serviceMean: 1,
    serviceCv: 1,
    servers: 1,
    // прежний набор родителя; self-петля родителя (S1→S1) у «параллельной
    // копии» должна крутиться на НЕЁ САМУ (S2→S2), а не на родителя (аудит-8)
    // Ф54-cls: «кому открыто» едет вместе с ребром — и у копии, и у родителя
    // В2 (утро 29.09): политика повторов едет с ребром (раньше молча терялась у обоих),
    // копия — глубокая, как в cloneNet: правка повторов копии не трогает родителя
    out: parent.out.map((e) => ({
      to: e.to === parentId ? id : e.to,
      prob: e.prob,
      ...(e.classes !== undefined ? { classes: [...e.classes] } : {}),
      ...(e.probByClass !== undefined ? { probByClass: { ...e.probByClass } } : {}),
      ...(e.when !== undefined ? { when: structuredClone(e.when) } : {}),
      ...(e.tag !== undefined ? { tag: e.tag } : {}),
      ...(e.probByTag !== undefined ? { probByTag: { ...e.probByTag } } : {}),
      ...(e.retry ? { retry: { ...e.retry, ...(e.retry.backoff ? { backoff: { ...e.retry.backoff } } : {}) } } : {}),
    })),
  };
  parent.out = [
    ...parent.out.map((e) => ({
      to: e.to,
      prob: e.prob * 0.5,
      ...(e.classes !== undefined ? { classes: [...e.classes] } : {}),
      // У5: половина потока уходит в копию у КАЖДОГО класса — его доли делятся так же, как общая
      ...(e.probByClass !== undefined ? { probByClass: Object.fromEntries(Object.entries(e.probByClass).map(([c, v]) => [c, v * 0.5])) } : {}),
      ...(e.when !== undefined ? { when: structuredClone(e.when) } : {}),
      ...(e.tag !== undefined ? { tag: e.tag } : {}),
      // У9: половина потока помеченных уходит в копию — их доли делятся так же
      ...(e.probByTag !== undefined ? { probByTag: Object.fromEntries(Object.entries(e.probByTag).map(([c, v]) => [c, v * 0.5])) } : {}),
      ...(e.retry ? { retry: e.retry } : {}),
      // Ф4 (R3): концы те же — ребро то же, ключ остаётся (у копии ключей нет — новые)
      ...(e.key !== undefined ? { key: e.key } : {}),
    })),
    { to: id, prob: 0.5 },
  ];
  next.stations.splice(next.stations.indexOf(parent) + 1, 0, nova);
  return next;
}

/**
 * Ф27 — превратить один шаг в ПАРАЛЛЕЛЬНЫЕ ветки со сборкой.
 *
 * Родитель перестаёт работать сам и становится расщепителем: его прежняя работа
 * уходит в первую ветвь, остальные ветви — её копии, а выход родителя переходит
 * на барьер. Так сохраняется главное свойство разбора: до правки и после неё
 * система делает ту же работу, и разница в результате — это разница СХЕМЫ, а не
 * подмена задачи.
 *
 * Ветви — именно копии, а не разные времена: урок фазы («ждём самую медленную»)
 * должен быть виден на РОВНЫХ ветвях, где интуиция обещает ускорение в k раз.
 * Разброс между ветвями человек добавит сам и увидит, как сборка проседает.
 */
/**
 * У4 (владелец 29.09): почему «параллельно + сборка» нельзя (null — можно). Выход станции
 * переезжает на барьер, а повторы на выходе барьера запрещены — раньше модель ломалась сама
 * и валидатор ругался уже после правки; теперь кнопка заблокирована заранее, с объяснением.
 */
export function makeParallelBlockReason(net: SandboxNet, stationId: string): string | null {
  const src = net.stations.find((s) => s.id === stationId);
  if (src === undefined) return null;
  if (src.meeting !== undefined) return 'у шага планёрка — сначала сними её, иначе каждая параллельная копия ждала бы своей';
  // В8 (ревью 9d7ca8a): копии унаследовали бы согласование — заявка согласовывалась бы дважды (1.40 на заявку)
  if (src.approval !== undefined) return 'у шага согласование — сначала сними его, иначе каждая параллельная копия согласовывала бы ещё раз';
  if (hasForkJoin(net)) return 'сборка уже есть: вложенные барьеры не поддержаны — сначала «разобрать сборку»';
  // и петля на себя (переделка): при сборке она тоже уходит на барьер (ревью)
  const r = src.out.filter((e) => e.retry !== undefined).map((e) => `${stationId}→${e.to}`);
  if (r.length > 0) return `у выхода станции есть повторы (${r.join(', ')}) — после сборки выход переезжает на барьер, а повторы на выходе барьера запрещены; сначала сними повторы или перенеси их на следующий шаг`;
  return null;
}

function makeParallelRaw(net: SandboxNet, stationId: string, k = 2): SandboxNet {
  const src = net.stations.find((s) => s.id === stationId);
  if (src === undefined || k < 2) return net;
  if (makeParallelBlockReason(net, stationId) !== null) return net;
  // вложенность барьеров не поддержана: сначала одна сборка, потом разговор
  if (hasForkJoin(net)) return net;

  const next = cloneNet(net);
  const parent = next.stations.find((s) => s.id === stationId)!;
  const forkId = `F${stationId}`;
  const joinId = `J${stationId}`;
  if (next.stations.some((s) => s.id === forkId || s.id === joinId)) return net;

  // ветви: сама станция + (k-1) её копий; все уходят в барьер
  const branches: string[] = [parent.id];
  const used = new Set(next.stations.map((s) => s.id));
  for (let i = 1; i < k; i++) {
    let id = `${parent.id}_${i + 1}`;
    while (used.has(id)) id = `${id}'`;
    used.add(id);
    branches.push(id);
    next.stations.push({
      ...parent,
      id,
      label: undefined,
      out: [{ to: joinId, prob: 1 }],
      // У7 (ревью LOW): своя копия режима раздачи — правка одной станции не меняет другую
      ...(parent.dispatch !== undefined ? { dispatch: structuredClone(parent.dispatch) } : {}),
    });
    // ревью cba0ad1: копия — те же числа, значит и те же метки (иначе «не задано» и «замер» терялись на копии)
    for (const f of ['serviceMean', 'serviceCv', 'servers'] as const) {
      const m = next.params?.[`${parent.id}.${f}`];
      if (m !== undefined) next.params = { ...next.params, [`${id}.${f}`]: structuredClone(m) };
    }
  }
  /*
   * Ревью: rework-петля родителя (`S1 → S1`) переносилась в выход барьера
   * дословно, и барьер отдавал собранного родителя ОБРАТНО в ветвь, минуя
   * расщепитель. Валидация молчала, а движок падал уже на «▶ Прогон»:
   * «заявка пришла на барьер, не пройдя через fork».
   *
   * Правильный адресат доработки после сборки — расщепитель: заявка должна
   * пройти ветви заново, а не влезть в одну из них с середины.
   */
  const parentOut = parent.out.map((e) => (e.to === parent.id ? { ...e, to: forkId } : { ...e }));
  parent.out = [{ to: joinId, prob: 1 }];

  // кто вёл в родителя — теперь ведёт в расщепитель
  for (const st of next.stations) {
    if (branches.includes(st.id)) continue;
    st.out = st.out.map((e) => (e.to === parent.id ? { ...e, to: forkId } : e));
  }
  /*
   * Вход источника сравниваем через `sourceRoute`, а НЕ через поле `route`: у
   * сети без явного входа поле undefined, а вход подразумевается первой
   * станцией. Проверка поля пропускала ровно этот — самый частый — случай, и
   * ветви оказывались недостижимы от источника.
   */
  if (sourceRoute(net) === parent.id) next.source.route = forkId;

  next.forks = [{ id: forkId, branches }];
  next.joins = [{ id: joinId, out: parentOut }];
  return next;
}

/** Ф27 — разобрать сборку: барьер и расщепитель убираются, остаётся первая ветвь. */
function unmakeParallelRaw(net: SandboxNet): SandboxNet {
  if (!hasForkJoin(net)) return net;
  const fork = (net.forks ?? [])[0];
  const join = (net.joins ?? [])[0];
  if (fork === undefined || join === undefined) return net;

  const next = cloneNet(net);
  const keep = fork.branches[0]!;
  const drop = new Set(fork.branches.slice(1));
  next.stations = next.stations.filter((st) => !drop.has(st.id));
  for (const st of next.stations) {
    if (st.id === keep) {
      /*
       * 🔴 Верификатор нашёл дефект, порождённый предыдущей починкой: выход
       * барьера копировался ДОСЛОВНО, а после переноса rework-петли на fork в
       * нём лежит ребро `→ FS1`. Расщепитель тут же удаляется, и сеть получает
       * висячее ребро в несуществующий узел — плюс молча теряется сама петля
       * доработок. Ребро в расщепитель означает «вернуть на этот шаг», а шаг
       * после разбора — это `keep`.
       */
      st.out = join.out.map((e) => (e.to === fork.id ? { ...e, to: keep } : { ...e }));
    } else {
      st.out = st.out.map((e) => (e.to === fork.id ? { ...e, to: keep } : e));
    }
  }
  if (sourceRoute(net) === fork.id) next.source.route = keep;
  delete next.forks;
  delete next.joins;
  /**
   * 🔴 ССЫЛКИ НА УДАЛЁННЫЕ ВЕТВИ (найдено независимым ревью): правила, навыки и
   * бизнес-описание продолжали указывать на исчезнувшие копии, и сеть
   * становилась НЕВАЛИДНОЙ — прогон блокировался словами «у „Ч2" навык на
   * несуществующую станцию „ПРИЁМ_2"». Инструмент ломал модель сам.
   *
   * Асимметрия с `removeStation`, который это чистит с Ф50, — тот же класс
   * дефекта: удаляя узел, надо убрать ссылки на него ВЕЗДЕ.
   */
  if (next.rules !== undefined) {
    next.rules = next.rules.filter((r) => !(r.watch.kind === 'queue' && drop.has(r.watch.station))
      && !(r.react !== undefined && drop.has(r.react.station)));
    if (next.rules.length === 0) delete next.rules;
  }
  if (next.resources !== undefined) {
    next.resources = next.resources
      .map((r) => {
        const skills = { ...r.skills };
        for (const id of drop) delete skills[id];
        return { ...r, skills };
      })
      .filter((r) => Object.keys(r.skills).length > 0);
    if (next.resources.length === 0) delete next.resources;
  }
  if (next.business !== undefined) {
    const kept = Object.fromEntries(Object.entries(next.business).filter(([id]) => !drop.has(id)));
    if (Object.keys(kept).length === 0) delete next.business;
    else next.business = kept;
  }
  return next;
}

/**
 * Мост тренажёр → конструктор: Task + фактическое решение игрока (Config) →
 * SandboxNet. λ/cv — из task.demand, route — из task.source.route.
 * Конвенция стока — как в solver/build-network: любой out.to, НЕ являющийся id
 * станции (в curated это 'OUT'), — сток; здесь маппится в SANDBOX_SINK
 * (в песочнице сток ровно один). buffer задачи → inputCap станции (значение из
 * config.buffer, дефолт buffer.min); станция без buffer — без cap (∞).
 */
export function taskToSandboxNet(task: Task, config: Config): SandboxNet {
  const transits = task.transits ?? [];
  const forks = task.forks ?? [];
  const joins = task.joins ?? [];
  /**
   * 🔴 Аудит 15.09 (BLOCKER): перенос читал ТОЛЬКО `task.stations`. Дорога,
   * расщепление, барьер и повторы в конструкторе исчезали, а рёбра в них молча
   * переклеивались в сток (`stationIds.has(e.to) ? … : SINK`) — то есть заявка
   * уходила из системы на въезде. Игрок диагностировал ОДНУ сеть, а сдавал
   * ДРУГУЮ: сдача идёт через `buildNetwork`, который читает все виды узлов.
   * У `t1-transit-leadtime` вся суть задачи — доля времени цикла в дороге,
   * которой на экране не было вовсе.
   *
   * Набор «известных» целей обязан совпадать с `buildNetwork` (solver), иначе
   * расхождение вернётся тихо. На это стоит замок эквивалентности в
   * `sandbox-task-transfer.test.ts`.
   */
  const knownIds = new Set<string>([
    ...task.stations.map((s) => s.id),
    ...transits.map((t) => t.id),
    ...forks.map((f) => f.id),
    ...joins.map((j) => j.id),
  ]);
  /*
   * Узел задачи с зарезервированным id валиден для validateTask, но в
   * конструкторе давал вечное «id зарезервирован» без выхода (аудит-3) —
   * переименовываем ('SINK' → 'SINK_1'), рёбра/route переписываем.
   *
   * Зарезервированы ТРИ имени, а не два: SRC, SINK и DLQ (см. константы выше).
   * DLQ был забыт, и станция с таким именем вместе с повторами давала в одной
   * сети ДВА узла `DLQ` — станцию и мёртвую очередь, которую `toNetworkCfg`
   * добавляет сам; движок падал на дубле. До переноса повторов поломка была
   * недостижима, то есть её внёс сам перенос (найдено независимым ревью).
   *
   * 🔴 ЗАПРЕТНЫХ ИМЁН НЕ ТРИ, А ДЕВЯТНАДЦАТЬ (независимое ревью 15.09). Кроме
   * SRC/SINK/DLQ конструктор запрещает 16 служебных имён JS-объекта
   * (`FORBIDDEN_IDS`: `__proto__`, `constructor`, `prototype`, `toString`, …),
   * а `validateTask` их пропускает — и задачи пишет LLM, а не человек.
   * ЗАМЕР НА ЧИСТОМ КОДЕ: задача со станцией «constructor» проходит
   * `validateTask` с пустыми issues, НЕ переименовывается, и `validateSandbox`
   * отвечает «id «constructor» запрещён» — тот же вечный тупик без выхода,
   * ради которого переименование и появилось, только на другом наборе имён
   * (то же воспроизведено для `__proto__`, `toString`, `hasOwnProperty`).
   *
   * Поэтому набор «надо переименовать» один на оба запрета: резерв узлов сети и
   * запрет служебных имён. Разводить их в два списка значит снова забыть один.
   */
  const needsRename = (id: string): boolean =>
    id === SANDBOX_SINK || id === SANDBOX_SRC || id === SANDBOX_DLQ || FORBIDDEN_IDS.has(id);
  const rename = new Map<string, string>();
  for (const id of knownIds) {
    if (!needsRename(id)) continue;
    let k = 1;
    while (knownIds.has(`${id}_${k}`)) k++;
    rename.set(id, `${id}_${k}`);
  }
  const mapId = (id: string): string => rename.get(id) ?? id;

  /**
   * Ребро задачи → ребро конструктора. Цель, которой нет среди узлов, — это
   * внешний сток задачи (так же считает `buildNetwork`).
   *
   * Повторы переносятся ФАКТОМ: в задаче у каждого ребра своя именованная
   * мёртвая очередь, в конструкторе она одна на сеть (`SANDBOX_DLQ`, см.
   * `toNetworkCfg`). Имя не переносится, физика «исчерпал попытки — выбыл» —
   * переносится; без этого правка ёмкости в конструкторе не показывала бы рост
   * потерь, ради которого задача с повторами и написана.
   */
  const edgeOf = (
    e: { to: string; prob: number; retry?: { maxAttempts: number; backoffMean: number; dlq: string } },
    /*
     * Повторы исполняются движком ТОЛЬКО на рёбрах станций: на выходе дороги и
     * барьера `toNetworkCfg` их не передаёт, а `validateSandbox` прямо называет
     * ошибкой. Класть поле туда — обманывать себя: сеть выглядела бы собранной с
     * повторами, а считалась бы без них, и экран показывал бы правдоподобные, но
     * чужие числа (найдено независимым ревью).
     */
    allowRetry = true,
  ): SandboxEdge => {
    const out: SandboxEdge = { to: knownIds.has(e.to) ? mapId(e.to) : SANDBOX_SINK, prob: e.prob };
    if (e.retry && allowRetry) {
      const r: SandboxRetry = { maxAttempts: e.retry.maxAttempts };
      if (e.retry.backoffMean > 0) r.backoff = { kind: 'const', delay: e.retry.backoffMean };
      out.retry = r;
    }
    return out;
  };

  const stations: SandboxStation[] = task.stations.map((st) => {
    const s: SandboxStation = {
      id: mapId(st.id),
      // config.* остаются по ОРИГИНАЛЬНОМУ id задачи
      serviceMean: st.serviceMean,
      serviceCv: st.serviceCv,
      servers: config.servers[st.id] ?? st.servers.min,
      out: st.out.map((e) => edgeOf(e)),
    };
    if (rename.has(st.id)) s.label = `${st.id} (из задачи)`;
    if (st.buffer) s.inputCap = config.buffer[st.id] ?? st.buffer.min;
    mergeDuplicateEdges(s); // два разных «внешних» стока задачи слились бы в один SINK
    return s;
  });

  const net: SandboxNet = {
    source: { lambda: task.demand.lambda, cv: task.demand.cv, route: mapId(task.source.route) },
    stations,
  };
  // условные поля: сеть без дороги/сборки обязана остаться побитово прежней
  if (transits.length > 0) {
    net.transits = transits.map((tr) => {
      const t: SandboxTransit = { id: mapId(tr.id), meanTime: tr.meanTime, cv: tr.cv, out: tr.out.map((e) => edgeOf(e, false)) };
      if (rename.has(tr.id)) t.label = `${tr.id} (из задачи)`;
      mergeDuplicateEdges(t);
      return t;
    });
  }
  if (forks.length > 0) {
    net.forks = forks.map((f) => {
      const node: SandboxFork = { id: mapId(f.id), branches: f.branches.map(mapId) };
      if (rename.has(f.id)) node.label = `${f.id} (из задачи)`;
      return node;
    });
  }
  if (joins.length > 0) {
    net.joins = joins.map((j) => {
      const node: SandboxJoin = { id: mapId(j.id), out: j.out.map((e) => edgeOf(e, false)) };
      if (j.require !== undefined) node.require = j.require;
      if (rename.has(j.id)) node.label = `${j.id} (из задачи)`;
      mergeDuplicateEdges(node);
      return node;
    });
  }
  // Ф4 (R4): ключи рёбер выдаёт стор при загрузке (`withNet`) — детерминированно,
  // та же задача даёт те же ключи
  return net;
}

/** Формат метрики для UI: NaN → '—' (нет данных), ±Infinity → '∞'. */
export function fmtMetric(x: number, digits = 2): string {
  if (Number.isNaN(x)) return '—';
  if (!Number.isFinite(x)) return '∞';
  return x.toFixed(digits);
}

/* ───────────────────────── Ф20-полировка: пресеты ───────────────────────── */

export interface SandboxPreset {
  id: string;
  label: string;
  make: () => SandboxNet;
}

/** Готовые сети-заготовки. Детерминированные id нод; каждая валидна (тест). */
export const SANDBOX_PRESETS: readonly SandboxPreset[] = [
  {
    id: 'preset-tandem3',
    label: 'Тандем×3',
    make: () => ({
      source: { lambda: 0.75, cv: 1 },
      stations: [
        { id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'S2', prob: 1 }] },
        { id: 'S2', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'S3', prob: 1 }] },
        { id: 'S3', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] },
      ],
    }),
  },
  {
    id: 'preset-split-5050',
    label: 'Сплит 50/50',
    make: () => ({
      source: { lambda: 0.8, cv: 1 },
      stations: [
        { id: 'S1', serviceMean: 0.5, serviceCv: 1, servers: 1, out: [{ to: 'S2', prob: 0.5 }, { to: 'S3', prob: 0.5 }] },
        { id: 'S2', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] },
        { id: 'S3', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] },
      ],
    }),
  },
  {
    id: 'preset-rework-20',
    label: 'Rework 20%',
    make: () => ({
      source: { lambda: 0.6, cv: 1 },
      stations: [
        { id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'S2', prob: 1 }] },
        { id: 'S2', serviceMean: 0.5, serviceCv: 1, servers: 1, out: [{ to: 'S1', prob: 0.2 }, { to: SANDBOX_SINK, prob: 0.8 }] },
      ],
    }),
  },
  {
    // Ф29: стенд «n8n → внешний API с лимитом». Повторы БЕЗ паузы: все попытки
    // сгорают в один момент времени, заявки сыплются в DLQ. Лечится backoff'ом
    // с джиттером на ребре GATE→API — сравнение и есть урок фазы.
    id: 'preset-retry-storm',
    label: 'Retry storm →DLQ',
    make: () => ({
      source: { lambda: 0.9, cv: 1 },
      stations: [
        {
          id: 'GATE', label: 'Приём (n8n)', serviceMean: 0.2, serviceCv: 1, servers: 2,
          out: [{ to: 'API', prob: 1, retry: { maxAttempts: 4 } }],
        },
        {
          id: 'API', label: 'Внешний API', serviceMean: 1, serviceCv: 1, servers: 1, inputCap: 2,
          out: [{ to: SANDBOX_SINK, prob: 1 }],
        },
      ],
    }),
  },
  {
    id: 'preset-pool-mm3',
    label: 'Пул M/M/3',
    make: () => ({
      source: { lambda: 2.4, cv: 1 },
      stations: [
        { id: 'S1', serviceMean: 1, serviceCv: 1, servers: 3, out: [{ to: SANDBOX_SINK, prob: 1 }] },
      ],
    }),
  },
];

/**
 * Коды диагнозов честности — ОДИН список на весь файл.
 *
 * Сверен с `Diagnosis['code']` (packages/analytic). Разъехавшийся список —
 * это диагноз, который инструмент выдаёт, но не может прочитать обратно.
 */
const DIAGNOSIS_CODES = ['nonstationary', 'bursty', 'censored', 'thin', 'autocorrelated'] as const;

/* ─────────────────── Ф20-полировка: экспорт/импорт JSON ─────────────────── */

/**
 * Пометка формата. Вынесена в константы, чтобы экспорт и проверка при импорте
 * не могли разъехаться: разошедшаяся пара — это файл, который инструмент сам
 * записал и сам же отверг.
 */
export const SANDBOX_EXPORT_KIND = 'ops-architect/sandbox-net';
export const SANDBOX_EXPORT_VERSION = 1;

export interface SandboxExport {
  kind: typeof SANDBOX_EXPORT_KIND;
  version: typeof SANDBOX_EXPORT_VERSION;
  net: SandboxNet;
  positions: Record<string, XY>;
  /** Слой «Люди» (private reference case): семья/критичность шага и «служебный» у человека — см. `PeopleFields`. */
  people?: PeopleExport;
}

/**
 * Поля слоя «Люди», которые едут в файле сцены (logic/layers/people.ts): у станции — `family` (семья похожих
 * процессов: переключение внутри неё не штрафуется) и `critical`; у человека пула — `service` (служебный аккаунт).
 */
export interface PeopleFields { family?: string; critical?: boolean; service?: boolean }
/** id станции/человека сети → поля. */
export type PeopleExport = Record<string, PeopleFields>;
/** Предел длины «семьи» — общий для поля интерфейса и импорта. */
export const PEOPLE_FAMILY_MAX = 60;
const STATION_PEOPLE_FIELDS = ['family', 'critical'] as const;
const PERSON_PEOPLE_FIELDS = ['service'] as const;

/**
 * Проверка «Людей» сцены по сети: только id станций/людей сети, только их поля, family — строка ≤ 60 без похожего
 * на секрет, critical/service — да/нет. Плохое — отброшено и названо (значение в предупреждение не идёт).
 */
export function cleanPeople(raw: unknown, net: SandboxNet): { people: PeopleExport; warnings: string[] } {
  const people: PeopleExport = {};
  const warnings: string[] = [];
  if (raw === undefined) return { people, warnings };
  if (!isObj(raw)) return { people, warnings: ['«Люди»: ожидался объект { id: поля } — отброшено'] };
  const stations = new Set(net.stations.map((s) => s.id));
  const persons = new Set((net.resources ?? []).map((r) => r.id));
  const name = (s: string): string => (looksLikeSecret(s) === null ? `«${s}»` : '(имя скрыто)');
  for (const [id, fields] of Object.entries(raw)) {
    const allowed: readonly string[] = [
      ...(stations.has(id) ? STATION_PEOPLE_FIELDS : []),
      ...(persons.has(id) ? PERSON_PEOPLE_FIELDS : []),
    ];
    if (allowed.length === 0) { warnings.push(`«Люди»: ${name(id)} — нет такого шага или человека в сети, отброшено`); continue; }
    // аудит a19dd77: один id и у шага, и у человека — чьё поле, не понять (значения слоя у них общие)
    if (stations.has(id) && persons.has(id)) { warnings.push(`«Люди»: ${name(id)} — это id и шаг, и человек сети, отброшено`); continue; }
    if (!isObj(fields)) { warnings.push(`«Люди»: ${name(id)} — ожидался объект полей, отброшено`); continue; }
    const clean: PeopleFields = {};
    for (const [f, v] of Object.entries(fields)) {
      if (!allowed.includes(f)) { warnings.push(`«Люди»: ${name(id)}.${name(f)} — поле не для ${stations.has(id) ? 'шага' : 'человека'}, отброшено`); continue; }
      if (f === 'family') {
        if (typeof v !== 'string') { warnings.push(`«Люди»: ${name(id)}.family — семья процесса только текст, отброшено`); continue; }
        // аудит a19dd77: длина — после обрезки (поле интерфейса обрезает так же); пусто — снятая семья, не запись
        const t = v.trim();
        if (t.length > PEOPLE_FAMILY_MAX) { warnings.push(`«Люди»: ${name(id)}.family — длиннее ${PEOPLE_FAMILY_MAX} символов, отброшено`); continue; }
        if (looksLikeSecret(t) !== null) { warnings.push(`«Люди»: ${name(id)}.family — похоже на секрет, отброшено (значение не показано)`); continue; }
        if (t !== '') clean.family = t;
        continue;
      }
      if (typeof v !== 'boolean') { warnings.push(`«Люди»: ${name(id)}.${f} — только да/нет, отброшено`); continue; }
      // аудит a19dd77: `false` — снятый флажок (интерфейс пишет его, чтобы ↶ чужой правки не воскрешал) — не запись
      if (!v) continue;
      if (f === 'critical') clean.critical = true; else clean.service = true;
    }
    if (Object.keys(clean).length > 0) people[id] = clean;
  }
  return { people, warnings };
}

/**
 * Сериализация {net, positions} в JSON (для textarea/клипборда). `people` — значения слоя «Люди» текущей системы;
 * в файл идёт только прошедшее `cleanPeople` (файл, который импорт сам отверг бы, не пишем); пусто — поля нет.
 */
export function exportSandbox(net: SandboxNet, positions: Record<string, XY> = {}, people?: PeopleExport): string {
  const payload: SandboxExport = { kind: SANDBOX_EXPORT_KIND, version: SANDBOX_EXPORT_VERSION, net, positions };
  if (people !== undefined) {
    const clean = cleanPeople(people, net).people;
    if (Object.keys(clean).length > 0) payload.people = clean;
  }
  return JSON.stringify(payload, null, 2);
}

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
/** Калькулятор 11.11: форма разброса из файла — allow-list; мусор громко (иначе молча логнормаль вместо гаммы). */
function readShape(x: unknown, where: string): DistShape | undefined {
  if (x === undefined || x === null) return undefined;
  if (typeof x === 'string' && (DIST_SHAPES as readonly string[]).includes(x)) return x as DistShape;
  throw new Error(`${where}: форма разброса «${String(x)}» — нужна ${DIST_SHAPES.join(', ')}`);
}
/**
 * Б-507: точки эмпирической формы из файла — пары конечных чисел; содержательная проверка (q от 0 до 1, x не убывает)
 * — в `validateSandbox`, чтобы кривой файл открывался с причиной на шаге, а не падал целиком. Не массив пар — отказ.
 */
function readQuantiles(x: unknown, where: string): Array<[number, number]> | undefined {
  if (x === undefined || x === null) return undefined;
  const bad = (): never => { throw new Error(`${where}: точки формы — массив пар [q, x] из конечных чисел`); };
  if (!Array.isArray(x)) return bad();
  return x.map((pt) => (Array.isArray(pt) && pt.length === 2 && asNum(pt[0]) !== undefined && asNum(pt[1]) !== undefined ? [pt[0] as number, pt[1] as number] as [number, number] : bad()));
}
const asNum = (x: unknown): number | undefined => (typeof x === 'number' && Number.isFinite(x) ? x : undefined);

/**
 * Приход по записи из файла. Разбор СТРУКТУРНЫЙ и громкий (битое — отказ импорта с причиной,
 * а не тихая потеря поля); смысл (возрастание квантилей, шаг замера — станция) проверяет
 * `validateSandbox` той же функцией, что движок.
 */
function parseAppointment(raw: unknown, where: string): SandboxAppointment {
  if (!isObj(raw)) throw new Error(`${where}: ожидался объект { lateness, measureAt?, thresholds? }`);
  const lr = raw['lateness'];
  if (!isObj(lr) || typeof lr['kind'] !== 'string') throw new Error(`${where}.lateness: ожидалось распределение сдвига { kind, … }`);
  const num = (k: string): number => {
    const v = lr[k];
    if (typeof v !== 'number') throw new Error(`${where}.lateness.${k}: ожидалось число`);
    return v;
  };
  let lateness: ShiftDist;
  switch (lr['kind']) {
    case 'deterministic': lateness = { kind: 'deterministic', mean: num('mean') }; break;
    case 'exponential': lateness = { kind: 'exponential', mean: num('mean') }; break;
    case 'lognormal': lateness = { kind: 'lognormal', mean: num('mean'), cv: num('cv') }; break;
    case 'empirical': {
      const pts = lr['points'];
      if (!Array.isArray(pts) || pts.some((p) => !Array.isArray(p) || p.length !== 2 || typeof p[0] !== 'number' || typeof p[1] !== 'number')) {
        throw new Error(`${where}.lateness.points: ожидался список пар чисел [q, x]`);
      }
      lateness = { kind: 'empirical', points: (pts as Array<[number, number]>).map(([q, x]) => [q, x]) };
      break;
    }
    default: throw new Error(`${where}.lateness.kind: неизвестный вид «${String(lr['kind'])}» (deterministic | exponential | lognormal | empirical)`);
  }
  let measureAt: AppointmentCfg['measureAt'];
  if (raw['measureAt'] !== undefined) {
    const m = raw['measureAt'];
    if (!isObj(m) || typeof m['station'] !== 'string' || (m['at'] !== 'start' && m['at'] !== 'end')) {
      throw new Error(`${where}.measureAt: ожидалось { station: id шага, at: 'start' | 'end' }`);
    }
    measureAt = { station: m['station'], at: m['at'] };
  }
  let thresholds: number[] | undefined;
  if (raw['thresholds'] !== undefined) {
    const t = raw['thresholds'];
    if (!Array.isArray(t) || t.some((x) => typeof x !== 'number')) throw new Error(`${where}.thresholds: ожидался список чисел`);
    thresholds = [...(t as number[])];
  }
  // пункт 1: калибруемые сдвиг/растяжка клиента — структурно (число); смысл (> 0, вид сдвига) — `validateSandbox`
  const late: { lateShift?: number; lateScale?: number } = {};
  for (const k of ['lateShift', 'lateScale'] as const) {
    if (raw[k] === undefined) continue;
    if (typeof raw[k] !== 'number' || !Number.isFinite(raw[k])) throw new Error(`${where}.${k}: ожидалось конечное число`);
    late[k] = raw[k];
  }
  return { lateness, ...(measureAt !== undefined ? { measureAt } : {}), ...(thresholds !== undefined ? { thresholds } : {}), ...late };
}

/**
 * Ф41: провенанс по тому же allow-list, что и остальное.
 *
 * Молча потерять его нельзя по той же причине, по которой в Ф29 в список вносили
 * политику повторов: после круга через JSON сеть выглядела бы «той же самой», но
 * утверждения о её точности стали бы другими — интервалы исчезли бы, и артефакт
 * решения перестал бы показывать риск. Битый провенанс — ошибка, а не повод
 * тихо продолжить без него.
 */
function parseEstimate(x: unknown, what: string): Estimate {
  if (!isObj(x)) throw new Error(`provenance.${what}: ожидался объект {value, ci, n}`);
  const value = asNum(x['value']);
  const n = asNum(x['n']);
  const ciRaw = x['ci'];
  if (value === undefined || n === undefined || !isObj(ciRaw)) {
    throw new Error(`provenance.${what}: нужны числа value, n и объект ci {lo, hi}`);
  }
  // ±∞ у границы интервала — законный исход (Garwood при нулевом счёте), поэтому
  // тут проверка мягче, чем asNum: запрещён только NaN и не-число
  const num = (v: unknown): number => (typeof v === 'number' && !Number.isNaN(v) ? v : NaN);
  const lo = num(ciRaw['lo']);
  const hi = num(ciRaw['hi']);
  if (Number.isNaN(lo) || Number.isNaN(hi)) throw new Error(`provenance.${what}.ci: lo и hi должны быть числами`);
  return { value, ci: { lo, hi }, n };
}

/** U3-П5 (Б-50): срез журнала из файла; битый — ошибка (soft: предупреждение, поле отброшено) */
function parseLogSplit(raw: unknown): SandboxLogSplit | undefined {
  if (raw === undefined) return undefined;
  if (!isObj(raw)) throw new Error('logSplit должен быть объектом');
  const holdout = asNum(raw['holdout']); const cut = asNum(raw['cut']);
  const trainCases = asNum(raw['trainCases']); const testCases = asNum(raw['testCases']);
  if (holdout === undefined || cut === undefined || trainCases === undefined || testCases === undefined || typeof raw['iso'] !== 'boolean') {
    throw new Error('logSplit: нужны числа holdout, cut, trainCases, testCases и iso (да/нет)');
  }
  return { holdout, cut, iso: raw['iso'], ...(typeof raw['unit'] === 'string' ? { unit: raw['unit'] } : {}), trainCases, testCases, label: typeof raw['label'] === 'string' ? raw['label'] : String(cut) };
}

function parseProvenance(raw: unknown): SandboxProvenance | undefined {
  if (raw === undefined) return undefined;
  if (!isObj(raw)) throw new Error('provenance должен быть объектом (или отсутствовать)');
  if (raw['kind'] !== 'log-import') throw new Error("provenance.kind должен быть 'log-import'");
  const records = asNum(raw['records']);
  const winRaw = raw['window'];
  if (records === undefined || !isObj(winRaw)) throw new Error('provenance: нужны records (число) и window {from, to}');
  const from = asNum(winRaw['from']);
  const to = asNum(winRaw['to']);
  if (from === undefined || to === undefined) throw new Error('provenance.window: from и to должны быть числами');
  const stRaw = raw['stations'];
  if (!Array.isArray(stRaw)) throw new Error('provenance.stations должен быть массивом');
  const stations: StationProvenance[] = stRaw.map((s, i) => {
    if (!isObj(s) || typeof s['id'] !== 'string' || typeof s['logNode'] !== 'string') {
      throw new Error(`provenance.stations[${i}]: нужны строковые id и logNode`);
    }
    const recs = asNum(s['records']);
    if (recs === undefined) throw new Error(`provenance.stations[${i}].records должен быть числом`);
    const out: StationProvenance = { id: s['id'], logNode: s['logNode'], records: recs };
    if (s['serviceMean'] !== undefined) out.serviceMean = parseEstimate(s['serviceMean'], `stations[${i}].serviceMean`);
    if (s['serviceCv'] !== undefined) out.serviceCv = parseEstimate(s['serviceCv'], `stations[${i}].serviceCv`);
    if (s['arrivalCv'] !== undefined) out.arrivalCv = parseEstimate(s['arrivalCv'], `stations[${i}].arrivalCv`);
    if (s['lambda'] !== undefined) {
      const base = parseEstimate(s['lambda'], `stations[${i}].lambda`);
      const lamRaw = s['lambda'] as Record<string, unknown>;
      const win = asNum(lamRaw['window']);
      if (win === undefined) throw new Error(`provenance.stations[${i}].lambda.window должен быть числом`);
      out.lambda = { ...base, window: win, windowGiven: lamRaw['windowGiven'] === true };
    }
    const conc = asNum(s['observedConcurrency']);
    if (conc !== undefined) out.observedConcurrency = conc;
    return out;
  });
  const assumptions = Array.isArray(raw['assumptions'])
    ? raw['assumptions'].filter((a): a is string => typeof a === 'string')
    : [];
  /**
   * 🔴 BLOCKER (найдено независимым ревью): СПИСОК КОДОВ ОТСТАЛ ОТ ТИПА.
   *
   * В `Diagnosis.code` есть `autocorrelated` (его ставит `checkAutocorrelation`
   * с уровнем `stop`), а здесь его не было — диагноз МОЛЧА исчезал при загрузке
   * файла. Замер: до круга [autocorrelated, thin], после — [thin]. Артефакт
   * решения строит стоп-шапку именно из этих диагнозов, то есть после обмена
   * файлом инструмент переставал говорить «данным нельзя верить».
   *
   * Плюс `flatMap(... return [])` ГЛОТАЛ битые записи вопреки правилу «битый
   * провенанс — ошибка»: замер ревьюера с `message: 42` не бросал, оставлял [].
   */
  const diagRaw = Array.isArray(raw['diagnoses']) ? raw['diagnoses'] : [];
  const diagnoses: Diagnosis[] = diagRaw.map((d, i) => {
    if (!isObj(d) || typeof d['message'] !== 'string') {
      throw new Error(`provenance.diagnoses[${i}]: нужен объект с текстовым message`);
    }
    const level = d['level'];
    if (level !== 'ok' && level !== 'warn' && level !== 'stop') {
      throw new Error(`provenance.diagnoses[${i}]: level должен быть ok/warn/stop`);
    }
    const code = d['code'];
    if (typeof code !== 'string' || !(DIAGNOSIS_CODES as readonly string[]).includes(code)) {
      throw new Error(
        `provenance.diagnoses[${i}]: неизвестный код «${String(code)}» `
        + `(известны: ${DIAGNOSIS_CODES.join(', ')})`,
      );
    }
    return {
      code: code as Diagnosis['code'],
      level,
      message: d['message'],
      detail: asNum(d['detail']) ?? 0,
    };
  });
  return { kind: 'log-import', records, window: { from, to }, stations, assumptions, diagnoses };
}

/**
 * Импорт JSON: парс + пересборка ТОЛЬКО известных полей (чужие поля/прототипы
 * отбрасываются, никакого eval) + ОБЯЗАТЕЛЬНЫЙ validateSandbox. Битый или
 * чужой JSON → Error с понятным текстом (не крэш). Принимает и обёртку
 * SandboxExport, и голый SandboxNet.
 */
/**
 * Ф25: профиль λ(t) из JSON. Молча вернуть undefined при «похожем на профиль, но
 * битом» нельзя — это и есть тихая потеря; поэтому мусор = ошибка.
 */
function parseRateProfile(raw: unknown): RateProfile | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'object') throw new Error('source.profile должен быть объектом');
  const o = raw as Record<string, unknown>;
  const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
  if (o['kind'] === 'sinusoid') {
    const base = num(o['base']);
    const amp = num(o['amp']);
    const period = num(o['period']);
    if (base === undefined || amp === undefined || period === undefined) {
      throw new Error('source.profile (sinusoid): нужны числа base, amp, period');
    }
    /*
     * 🔴 ФАЗА (найдено независимым ревью): `phase` не читалась, и после круга
     * через файл ПИК СПРОСА СЪЕЗЖАЛ ВО ВРЕМЕНИ — сеть «выглядела той же».
     * Замер: {phase: 1.7} → на выходе профиль без фазы.
     */
    const phase = num(o['phase']);
    return { kind: 'sinusoid', base, amp, period, ...(phase !== undefined ? { phase } : {}) };
  }
  if (o['kind'] === 'piecewise') {
    const stepsRaw = o['steps'];
    if (!Array.isArray(stepsRaw)) throw new Error('source.profile (piecewise): нет массива steps');
    const steps = stepsRaw.map((x, i) => {
      if (typeof x !== 'object' || x === null) throw new Error(`source.profile.steps[${i}] не объект`);
      const e = x as Record<string, unknown>;
      const until = num(e['until']);
      const rate = num(e['rate']);
      if (until === undefined || rate === undefined) {
        throw new Error(`source.profile.steps[${i}]: нужны числа until и rate`);
      }
      return { until, rate };
    });
    const after = o['after'] === 'repeat' || o['after'] === 'hold' ? o['after'] : undefined;
    return { kind: 'piecewise', steps, ...(after !== undefined ? { after } : {}) };
  }
  throw new Error("source.profile.kind должен быть 'piecewise' или 'sinusoid'");
}

/** Ф27: расщепители из JSON. */
function parseForks(raw: unknown): SandboxFork[] | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!Array.isArray(raw)) throw new Error('net.forks должен быть массивом');
  return raw.map((x, i) => {
    if (typeof x !== 'object' || x === null) throw new Error(`forks[${i}] не объект`);
    const o = x as Record<string, unknown>;
    const id = o['id'];
    const branches = o['branches'];
    if (typeof id !== 'string' || !Array.isArray(branches) || !branches.every((b) => typeof b === 'string')) {
      throw new Error(`forks[${i}]: нужны id (строка) и branches (массив строк)`);
    }
    const f: SandboxFork = { id, branches: branches as string[] };
    if (typeof o['label'] === 'string') f.label = o['label'];
    return f;
  });
}

/** Ф27: барьеры из JSON (рёбра выхода — как у станций, но без политики повторов). */
/**
 * 🔴 Ф54 — ПАРСЕР ДОРОГ. Его не было, и это ломало круг «сохранил → загрузил»:
 * `exportSandbox` пишет сеть целиком, а импорт про `transits` не знал, поэтому
 * сеть с плечом доставки не загружалась вовсе.
 *
 * Замер до починки: экспорт содержит «ROAD», импорт падает каскадом —
 * «ребро в несуществующий узел „ROAD"», «S2 недостижима от источника»,
 * «из S1 недостижим SINK». Человек видит три ошибки топологии и ни одной,
 * называющей настоящую причину.
 *
 * Разбор по ALLOW-LIST, как у станций и барьеров: молча пропущенное поле —
 * это тихая потеря данных, а она в этом файле уже дважды стоила дефектов
 * (профиль λ(t), политика повторов).
 */
/**
 * Разбор бизнес-описания. По allow-list, как всё остальное: молча пропущенное
 * поле — тихая потеря, а здесь теряется не число, а СМЫСЛ узла, и заметить это
 * на карте невозможно (GPI подставит заглушку).
 */
function parseBusiness(
  raw: unknown,
  isObjFn: (v: unknown) => v is Record<string, unknown>,
): Record<string, BusinessInfo> | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!isObjFn(raw)) throw new Error('net.business должен быть объектом «id узла → описание»');
  const out: Record<string, BusinessInfo> = {};
  for (const [id, v] of Object.entries(raw)) {
    if (!isObjFn(v)) throw new Error(`business["${id}"]: ожидался объект описания`);
    const info: BusinessInfo = {};
    for (const key of ['title', 'branch', 'outcome', 'deliverable', 'acceptance'] as const) {
      const val = v[key];
      if (val === undefined) continue;
      if (typeof val !== 'string') throw new Error(`business["${id}"].${key}: ожидалась строка`);
      info[key] = val;
    }
    if (v['clientVisible'] !== undefined) {
      if (typeof v['clientVisible'] !== 'boolean') {
        throw new Error(`business["${id}"].clientVisible: ожидалось true/false`);
      }
      info.clientVisible = v['clientVisible'];
    }
    /*
     * `manual` в ALLOW-LIST. Шестой раз в проекте: поле, забытое в разборе
     * импорта, ИСЧЕЗАЕТ МОЛЧА при круге через собственный файл, и сеть «на вид
     * та же» перестаёт выгружать ручные часы — то есть главный аргумент
     * автоматизации пропадает без единого сообщения.
     */
    if (v['manual'] !== undefined) {
      if (typeof v['manual'] !== 'boolean') {
        throw new Error(`business["${id}"].manual: ожидалось true/false`);
      }
      info.manual = v['manual'];
    }
    // U3-P9: метки приоров — в allow-list (иначе исчезают молча при круге через файл, как `manual`)
    if (v['stepType'] !== undefined) {
      if (typeof v['stepType'] !== 'string') throw new Error(`business["${id}"].stepType: ожидалась строка`);
      info.stepType = v['stepType'];
    }
    if (v['routeTypes'] !== undefined) {
      const rt = v['routeTypes'];
      if (!isObjFn(rt) || Object.values(rt).some((x) => typeof x !== 'string')) throw new Error(`business["${id}"].routeTypes: ожидался объект «id цели → тип»`);
      info.routeTypes = { ...(rt as Record<string, string>) };
    }
    out[id] = info;
  }
  return out;
}

/**
 * Ф4 (R6): ключ ребра — в allow-list импорта; мусор вместо ключа — громкая
 * ошибка (тихий сброс выдал бы ребру новый ключ, и его значения осиротели бы).
 */
/** У9: метка и последствия пути — по allow-list; мусор — громко. */
function readTag(e: Record<string, unknown>, where: string): { tag?: string; probByTag?: Record<string, number> } {
  const out: { tag?: string; probByTag?: Record<string, number> } = {};
  const t = e['tag'];
  if (t !== undefined && t !== null) {
    if (typeof t !== 'string') throw new Error(`${where}.tag должен быть строкой`);
    out.tag = t;
  }
  const p = e['probByTag'];
  if (p !== undefined && p !== null) {
    if (!isObj(p)) throw new Error(`${where}.probByTag должен быть объектом «метка → доля»`);
    out.probByTag = {};
    for (const [k, v] of Object.entries(p)) {
      if (typeof v !== 'number') throw new Error(`${where}.probByTag["${k}"] должен быть числом`);
      out.probByTag[k] = v;
    }
  }
  return out;
}

/** У8: окна времени — по allow-list; форма здесь, смысл (цикл, дыры) — валидацией. */
function readWhen(e: Record<string, unknown>, where: string): { when?: TimeWindows } {
  const raw = e['when'];
  if (raw === undefined || raw === null) return {};
  const period = isObj(raw) ? asNum(raw['period']) : undefined;
  const wins = isObj(raw) ? raw['windows'] : undefined;
  if (period === undefined || !Array.isArray(wins) || !wins.every((w) => Array.isArray(w) && w.length === 2 && w.every((x) => typeof x === 'number'))) {
    throw new Error(`${where}.when — нужно {period: число, windows: [[с, до], …]}`);
  }
  return { when: { period, windows: (wins as Array<[number, number]>).map(([a, b]) => [a, b]) } };
}

/** У5: своя доля ребра у класса — по allow-list; мусор — громко (иначе импорт молча вернул бы «общую долю»). */
function readProbByClass(e: Record<string, unknown>, where: string): { probByClass?: Record<string, number> } {
  const raw = e['probByClass'];
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new Error(`${where}.probByClass должен быть объектом «класс → доля»`);
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v !== 'number') throw new Error(`${where}.probByClass["${k}"] должен быть числом`);
    out[k] = v;
  }
  return { probByClass: out };
}

function readEdgeKey(e: Record<string, unknown>, where: string): { key?: string } {
  const k = e['key'];
  if (k === undefined || k === null) return {};
  // только вид `e<n>`: чужая строка («src-S1», «S1-br0») совпала бы с id другого ребра холста (ревью Ф4, LOW-2)
  if (typeof k !== 'string' || !/^e[1-9][0-9]*$/.test(k)) throw new Error(`${where}.key должен иметь вид e<номер>`);
  return { key: k };
}

/** Фаза 6: паспорт внешнего участника из файла — allow-list; мусор громко. */
function readExternal(raw: unknown, where: string): { external?: ExternalParty } {
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new Error(`${where}.external — ожидался объект`);
  const o = raw as Record<string, unknown>;
  if (typeof o['party'] !== 'string' || o['party'].trim() === '') throw new Error(`${where}.external.party — нужна непустая строка`);
  const ext: ExternalParty = { party: o['party'] };
  const ct = o['contractTime'];
  if (ct !== undefined && ct !== null) {
    if (typeof ct !== 'number' || !Number.isFinite(ct) || ct <= 0) throw new Error(`${where}.external.contractTime — число > 0`);
    ext.contractTime = ct;
  }
  for (const k of ['contract', 'risk'] as const) {
    const v = o[k];
    if (v === undefined || v === null) continue;
    if (typeof v !== 'string') throw new Error(`${where}.external.${k} — строка`);
    ext[k] = v;
  }
  return { external: ext };
}

/** Ф4 (R6): счётчик id из файла — целое ≥ 0 или ничего; мусор — громкая ошибка. */
function readSeq(netRaw: Record<string, unknown>, name: 'idSeq' | 'edgeSeq' | 'personSeq'): Partial<Record<typeof name, number>> {
  const v = netRaw[name];
  if (v === undefined || v === null) return {};
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 0) throw new Error(`net.${name} должен быть целым числом ≥ 0`);
  return { [name]: v };
}

/**
 * Владелец 01.10 (docs/plans/rationale-owner-answers-1001.md): счётчик id с дефектом не отбрасывается, а
 * ВОССТАНАВЛИВАЕТСЯ — наибольший номер среди всех упоминаний `S<n>`/`e<n>`/`R<n>` в тексте файла целиком (слои,
 * описания, происхождение) и числа в самом поле (вверх). Иначе удалённый id выдавался повторно и склеивался со
 * ссылками на него.
 */
function recoverSeq(netRaw: Record<string, unknown>, name: 'idSeq' | 'edgeSeq' | 'personSeq', text: string, warnings: string[]): Partial<Record<typeof name, number>> {
  try {
    return readSeq(netRaw, name);
  } catch (e) {
    const prefix = name === 'idSeq' ? 'S' : name === 'edgeSeq' ? 'e' : 'R';
    let max = 0;
    // ревью 01.10: экранированный перевод строки в JSON-строке («…\nS7») — не буква перед id
    for (const m of text.replace(/\\[nrtbf]/g, ' ').matchAll(new RegExp(`(?<![A-Za-z0-9_])${prefix}(\\d{1,9})(?![0-9])`, 'g'))) max = Math.max(max, Number(m[1]));
    const v = netRaw[name];
    const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
    if (Number.isFinite(n) && n > 0) max = Math.max(max, Math.min(Math.ceil(n), 1e9));
    warnings.push(`net.${name}: ${e instanceof Error ? e.message : String(e)} — восстановлен по наибольшему id в файле: ${max}`);
    return { [name]: max };
  }
}

function parseTransits(
  raw: unknown,
  asNumFn: (v: unknown) => number | undefined,
  isObjFn: (v: unknown) => v is Record<string, unknown>,
): SandboxTransit[] | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!Array.isArray(raw)) throw new Error('net.transits должен быть массивом');
  return raw.map((x, i) => {
    if (!isObjFn(x)) throw new Error(`transits[${i}] не объект`);
    const id = x['id'];
    if (typeof id !== 'string' || id === '') throw new Error(`transits[${i}]: нужен id (непустая строка)`);
    const meanTime = asNumFn(x['meanTime']);
    const cv = asNumFn(x['cv']);
    if (meanTime === undefined || cv === undefined) {
      throw new Error(`transits[${i}] (${id}): нужны meanTime и cv (числа)`);
    }
    const outRaw = x['out'];
    if (!Array.isArray(outRaw)) throw new Error(`transits[${i}] (${id}): нет массива out`);
    const out: SandboxEdge[] = outRaw.map((e, k) => {
      if (!isObjFn(e)) throw new Error(`transits[${i}] (${id}): out[${k}] не объект`);
      const to = e['to'];
      const prob = asNumFn(e['prob']);
      if (typeof to !== 'string' || prob === undefined) {
        throw new Error(`transits[${i}] (${id}): out[${k}] нужны to (строка) и prob (число)`);
      }
      /* Повторы на выходе дороги движок не исполняет — принять их молча значило
         бы вернуть «настройку без эффекта», которую уже ловили в задачах. */
      if (e['retry'] !== undefined && e['retry'] !== null) {
        throw new Error(`transits[${i}] (${id}): out[${k}] — повторы на выходе дороги не поддержаны`);
      }
      const clsRaw = e['classes'];
      const pbc = { ...readProbByClass(e, `transits[${i}] (${id}): out[${k}]`), ...readWhen(e, `transits[${i}] (${id}): out[${k}]`), ...readTag(e, `transits[${i}] (${id}): out[${k}]`) };
      if (clsRaw === undefined || clsRaw === null) return { to, prob, ...pbc, ...readEdgeKey(e, `${id}: out[${k}]`) };
      if (!Array.isArray(clsRaw) || clsRaw.some((c) => typeof c !== 'string')) {
        throw new Error(`transits[${i}] (${id}): out[${k}].classes должен быть массивом строк`);
      }
      return { to, prob, classes: clsRaw as string[], ...pbc, ...readEdgeKey(e, `${id}: out[${k}]`) };
    });
    const tr: SandboxTransit = { id, meanTime, cv, out, ...readExternal(x['external'], `transits[${i}] (${id})`) };
    const trShape = readShape(x['shape'], `transits[${i}] (${id}).shape`);
    if (trShape !== undefined) tr.shape = trShape;
    // Фаза 8: партия и вместимость — в allow-list; мусор — громко
    const bRaw = x['batch'];
    if (bRaw !== undefined && bRaw !== null) {
      if (!isObjFn(bRaw)) throw new Error(`transits[${i}] (${id}).batch — объект`);
      const b: NonNullable<SandboxTransit['batch']> = {};
      for (const k of ['size', 'timeout', 'period', 'offset'] as const) {
        const v = bRaw[k];
        if (v === undefined || v === null) continue;
        const n = asNumFn(v);
        if (n === undefined) throw new Error(`transits[${i}] (${id}).batch.${k} — число`);
        b[k] = n;
      }
      tr.batch = b;
    }
    const capRaw = x['capacity'];
    if (capRaw !== undefined && capRaw !== null) {
      const c = asNumFn(capRaw);
      if (c === undefined || !Number.isInteger(c) || c < 1) throw new Error(`transits[${i}] (${id}).capacity — целое ≥ 1`);
      tr.capacity = c;
    }
    if (typeof x['label'] === 'string') tr.label = x['label'];
    if (x['department'] !== undefined && x['department'] !== null) {
      if (typeof x['department'] !== 'string' || x['department'] === '') throw new Error(`transits[${i}] (${id}): отдел — непустая строка (id из departments)`);
      tr.department = x['department'];
    }
    return tr;
  });
}

function parseJoins(
  raw: unknown,
  asNumFn: (v: unknown) => number | undefined,
  isObjFn: (v: unknown) => v is Record<string, unknown>,
): SandboxJoin[] | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!Array.isArray(raw)) throw new Error('net.joins должен быть массивом');
  return raw.map((x, i) => {
    if (!isObjFn(x)) throw new Error(`joins[${i}] не объект`);
    const id = x['id'];
    if (typeof id !== 'string') throw new Error(`joins[${i}]: нужен id (строка)`);
    const outRaw = x['out'];
    if (!Array.isArray(outRaw)) throw new Error(`joins[${i}] (${id}): нет массива out`);
    const out: SandboxEdge[] = outRaw.map((e, k) => {
      if (!isObjFn(e)) throw new Error(`joins[${i}] (${id}): out[${k}] не объект`);
      const to = e['to'];
      const prob = asNumFn(e['prob']);
      if (typeof to !== 'string' || prob === undefined) {
        throw new Error(`joins[${i}] (${id}): out[${k}] нужны to (строка) и prob (число)`);
      }
      /*
       * 🔴 Верификатор: `retry` на выходе барьера молча выбрасывался. Валидация
       * его запрещает, но никогда бы не увидела — а пользователь считал бы, что
       * политика повторов сохранена. Тихо терять данные нельзя: это ошибка.
       */
      if (e['retry'] !== undefined && e['retry'] !== null) {
        throw new Error(`joins[${i}] (${id}): out[${k}] — политика повторов на выходе барьера запрещена`);
      }
      /*
       * 🔴 Ф54-cls (HIGH, найдено независимым ревью): `classes` здесь молча
       * выбрасывались — ровно тот дефект, ради которого строкой выше стоит
       * громкий отказ по `retry`. Экспорт их пишет, импорт возвращал «ребро для
       * всех»: сеть выглядит той же, физика другая.
       */
      const clsRaw = e['classes'];
      const pbc = { ...readProbByClass(e, `joins[${i}] (${id}): out[${k}]`), ...readWhen(e, `joins[${i}] (${id}): out[${k}]`), ...readTag(e, `joins[${i}] (${id}): out[${k}]`) };
      if (clsRaw === undefined || clsRaw === null) return { to, prob, ...pbc, ...readEdgeKey(e, `${id}: out[${k}]`) };
      if (!Array.isArray(clsRaw) || clsRaw.some((c) => typeof c !== 'string')) {
        throw new Error(`joins[${i}] (${id}): out[${k}].classes должен быть массивом строк`);
      }
      return { to, prob, classes: clsRaw as string[], ...pbc, ...readEdgeKey(e, `${id}: out[${k}]`) };
    });
    const j: SandboxJoin = { id, out };
    const req = asNumFn(x['require']);
    if (req !== undefined) j.require = req;
    if (typeof x['label'] === 'string') j.label = x['label'];
    return j;
  });
}

/** П2.3: перерывы смены из файла — числа from/to (и servers), мусор громко. */
function parseBreaks(raw: unknown, where: string): StaffingBreak[] | undefined {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw)) throw new Error(`${where}: staffing.breaks — список { from, to, servers? }`);
  return raw.map((b, j) => {
    const o = typeof b === 'object' && b !== null && !Array.isArray(b) ? b as Record<string, unknown> : undefined;
    const from = typeof o?.['from'] === 'number' ? o['from'] : undefined;
    const to = typeof o?.['to'] === 'number' ? o['to'] : undefined;
    if (from === undefined || to === undefined) throw new Error(`${where}: staffing.breaks[${j}] — нужны числа from и to`);
    const sv = o!['servers'];
    if (sv !== undefined && typeof sv !== 'number') throw new Error(`${where}: staffing.breaks[${j}].servers — число`);
    return { from, to, ...(sv !== undefined ? { servers: sv } : {}) };
  });
}

/** П2.3: календарь из файла — закрытые дни (целые) и интервалы [from, to]; мусор громко. */
function parseCalendar(raw: unknown): CalendarCfg | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new Error('net.calendar — { closedDays?, day?, closed? }');
  const o = raw as Record<string, unknown>;
  const out: CalendarCfg = {};
  if (o['closedDays'] !== undefined) {
    if (!Array.isArray(o['closedDays']) || !o['closedDays'].every((d) => typeof d === 'number')) throw new Error('net.calendar.closedDays — список номеров дней');
    out.closedDays = [...(o['closedDays'] as number[])];
  }
  if (o['day'] !== undefined) {
    if (typeof o['day'] !== 'number') throw new Error('net.calendar.day — число (длина суток)');
    out.day = o['day'];
  }
  if (o['closed'] !== undefined) {
    const c = o['closed'];
    if (!Array.isArray(c) || !c.every((x) => Array.isArray(x) && x.length === 2 && typeof x[0] === 'number' && typeof x[1] === 'number')) {
      throw new Error('net.calendar.closed — список интервалов [from, to]');
    }
    out.closed = (c as Array<[number, number]>).map(([a, b]) => [a, b]);
  }
  calendarClosed(out); // те же отказы, что у движка — на импорте, а не на прогоне
  return out;
}

/** П10: `net.departments` — массив {id, title?}; id непустые; прочие ключи (будущие цели/KPI) сохраняются как есть. */
function parseDepartments(raw: unknown): DepartmentDef[] | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!Array.isArray(raw)) throw new Error('ожидался массив отделов [{id, title}]');
  return raw.map((d, i) => {
    if (!isObj(d) || typeof d['id'] !== 'string' || d['id'] === '') throw new Error(`departments[${i}]: нужен id (непустая строка)`);
    if (d['title'] !== undefined && typeof d['title'] !== 'string') throw new Error(`departments[${i}] («${d['id']}»): title — строка`);
    return { ...(d as Record<string, unknown>), id: d['id'] } as DepartmentDef;
  });
}

export function importSandbox(text: string): { net: SandboxNet; positions: Record<string, XY>; warnings: string[]; people: PeopleExport; peopleWarnings: string[] } {
  /*
   * «Всё или ничего» → локально (решение владельца 01.10, docs/plans/rationale-local-refusals.md): описательные и
   * вспомогательные части (описания узлов, происхождение, контроль находки, внешний участник
   * ресурса, счётчики id) — без них сеть считается: дефект отбрасывает ЭТУ часть, импорт громко называет её.
   * Ядро сети (источник, станции, рёбра, классы, ресурсы, профиль, смены, правила запуска…) — отказ целиком (вопрос).
   */
  const warnings: string[] = [];
  const soft = <T>(what: string, fn: () => T, fallback: T): T => {
    try {
      return fn();
    } catch (e) {
      warnings.push(`${what}: ${e instanceof Error ? e.message : String(e)} — отброшено`);
      return fallback;
    }
  };
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error('это не JSON (синтаксическая ошибка парсинга)');
  }
  if (!isObj(raw)) throw new Error('ожидался JSON-объект {net, positions} или {source, stations}');
  /**
   * 🔴 ВЕРСИЯ И ВИД ФОРМАТА ПРОВЕРЯЮТСЯ — до обмена файлами это было не важно,
   * теперь важно: файл поедет во внешнюю систему и вернётся обратно.
   *
   * `exportSandbox` пишет `kind` и `version`, а импорт их не читал вовсе. Значит
   * чужой JSON (или файл будущей версии) разбирался бы как сеть: часть полей
   * подошла бы, часть молча пропала, и человек получил бы «загрузилось» вместо
   * «это не тот файл». Ошибка формата обязана называться форматом, а не
   * каскадом «ребро в несуществующий узел».
   *
   * Файл БЕЗ пометки принимается: так выглядят сети, собранные руками и старые
   * выгрузки. Запрещать их значило бы сломать существующий рабочий путь ради
   * строгости.
   */
  const kind = raw['kind'];
  if (kind !== undefined && kind !== SANDBOX_EXPORT_KIND) {
    throw new Error(`это файл другого вида: «${String(kind)}» (ожидался «${SANDBOX_EXPORT_KIND}»)`);
  }
  const version = raw['version'];
  if (version !== undefined) {
    if (typeof version !== 'number' || !Number.isFinite(version)) {
      throw new Error('поле version должно быть числом');
    }
    if (version > SANDBOX_EXPORT_VERSION) {
      throw new Error(
        `файл версии ${version}, а этот конструктор понимает до ${SANDBOX_EXPORT_VERSION} — `
        + 'обнови инструмент, иначе часть данных потеряется молча',
      );
    }
  }
  const netRaw = isObj(raw['net']) ? raw['net'] : raw;

  const srcRaw = netRaw['source'];
  if (!isObj(srcRaw)) throw new Error('нет поля net.source {lambda, cv}');
  const lambda = asNum(srcRaw['lambda']);
  const cv = asNum(srcRaw['cv']);
  if (lambda === undefined || cv === undefined) throw new Error('source.lambda и source.cv должны быть конечными числами');
  const route = typeof srcRaw['route'] === 'string' ? srcRaw['route'] : undefined;
  const srcShape = readShape(srcRaw['shape'], 'source.shape');

  const stRaw = netRaw['stations'];
  if (!Array.isArray(stRaw)) throw new Error('нет поля net.stations (массив станций)');
  const stations: SandboxStation[] = stRaw.map((s, i) => {
    if (!isObj(s)) throw new Error(`stations[${i}] не объект`);
    const id = typeof s['id'] === 'string' ? s['id'] : undefined;
    const serviceMean = asNum(s['serviceMean']);
    const serviceCv = asNum(s['serviceCv']);
    const servers = asNum(s['servers']);
    if (id === undefined || serviceMean === undefined || serviceCv === undefined || servers === undefined) {
      throw new Error(`stations[${i}]: нужны id (строка), serviceMean, serviceCv, servers (числа)`);
    }
    const outRaw = s['out'];
    if (!Array.isArray(outRaw)) throw new Error(`stations[${i}] (${id}): нет массива out`);
    const out: SandboxEdge[] = outRaw.map((e, j) => {
      if (!isObj(e) || typeof e['to'] !== 'string' || asNum(e['prob']) === undefined) {
        throw new Error(`stations[${i}] (${id}): out[${j}] должен быть {to: строка, prob: число}`);
      }
      const edge: SandboxEdge = { to: e['to'], prob: e['prob'] as number, ...readEdgeKey(e, `${id}: out[${j}]`) };
      /*
       * Ф54-cls: маршрут по классу — по тому же allow-list и по той же причине,
       * что `retry` ниже. Без этой ветки импорт МОЛЧА возвращал бы «ребро для
       * всех» вместо «ребро для срочных»: сеть выглядела бы той же самой, а
       * физика была бы другой — ровно тот дефект, который здесь уже ловили.
       *
       * Пустой список сохраняется как есть: «ребро закрыто для всех» — ошибка
       * ввода, и её обязана назвать валидация, а не съесть импорт.
       */
      const clsRaw = e['classes'];
      if (clsRaw !== undefined && clsRaw !== null) {
        if (!Array.isArray(clsRaw) || clsRaw.some((c) => typeof c !== 'string')) {
          throw new Error(`stations[${i}] (${id}): out[${j}].classes должен быть массивом строк`);
        }
        edge.classes = clsRaw as string[];
      }
      Object.assign(edge, readProbByClass(e, `stations[${i}] (${id}): out[${j}]`));
      Object.assign(edge, readWhen(e, `stations[${i}] (${id}): out[${j}]`));
      Object.assign(edge, readTag(e, `stations[${i}] (${id}): out[${j}]`));
      // Ф29: политику повторов тоже переносим по allow-list — иначе импорт молча
      // терял бы её, а сеть выглядела бы той же самой при другой физике
      const rRaw = e['retry'];
      if (isObj(rRaw)) {
        const maxAttempts = asNum(rRaw['maxAttempts']);
        if (maxAttempts === undefined) {
          throw new Error(`stations[${i}] (${id}): out[${j}].retry.maxAttempts должен быть числом`);
        }
        const retry: SandboxRetry = { maxAttempts };
        const bRaw = rRaw['backoff'];
        if (isObj(bRaw)) {
          if (bRaw['kind'] === 'const') {
            const delay = asNum(bRaw['delay']);
            if (delay === undefined) throw new Error(`stations[${i}] (${id}): backoff.delay должен быть числом`);
            retry.backoff = { kind: 'const', delay };
          } else if (bRaw['kind'] === 'expo') {
            const base = asNum(bRaw['base']);
            if (base === undefined) throw new Error(`stations[${i}] (${id}): backoff.base должен быть числом`);
            const b: SandboxBackoff = { kind: 'expo', base };
            const factor = asNum(bRaw['factor']);
            if (factor !== undefined) b.factor = factor;
            const cap = asNum(bRaw['cap']);
            if (cap !== undefined) b.cap = cap;
            if (bRaw['jitter'] === 'full' || bRaw['jitter'] === 'none') b.jitter = bRaw['jitter'];
            retry.backoff = b;
          } else {
            throw new Error(`stations[${i}] (${id}): backoff.kind должен быть 'const' или 'expo'`);
          }
        }
        edge.retry = retry;
      }
      return edge;
    });
    const st: SandboxStation = { id, serviceMean, serviceCv, servers, out };
    const stShape = readShape(s['shape'], `stations[${i}] (${id}).shape`);
    if (stShape !== undefined) st.shape = stShape;
    const stQ = readQuantiles(s['serviceQuantiles'], `stations[${i}] (${id}).serviceQuantiles`);
    if (stQ !== undefined) st.serviceQuantiles = stQ;
    if (typeof s['label'] === 'string') st.label = s['label'];
    // П10: отдел шага — в allow-list (иначе круг через файл молча терял бы разметку); не строка — громко
    if (s['department'] !== undefined && s['department'] !== null) {
      if (typeof s['department'] !== 'string' || s['department'] === '') throw new Error(`stations[${i}] (${id}): отдел — непустая строка (id из net.departments)`);
      st.department = s['department'];
    }
    // Б-354: принятое допущение «очередь до смены — норма» — в allow-list (иначе круг через файл терял бы пометку)
    if (s['queueUntilShift'] !== undefined && s['queueUntilShift'] !== null) {
      if (typeof s['queueUntilShift'] !== 'string' || s['queueUntilShift'].trim() === '' || s['queueUntilShift'].length > QUEUE_UNTIL_SHIFT_MAX) {
        throw new Error(`stations[${i}] (${id}): queueUntilShift — непустая строка до 300 символов (почему очередь до смены — норма)`);
      }
      st.queueUntilShift = s['queueUntilShift'];
    }
    const cap = asNum(s['inputCap']);
    if (cap !== undefined) st.inputCap = cap;
    // Д4: ставка — в allow-list (иначе круг через файл молча терял бы ФОТ)
    // ревью 340b150 (M5): ставка не числом («15», Infinity) — громко, а не молча в учебную цену
    if (s['rate'] !== undefined && s['rate'] !== null) {
      const srate = asNum(s['rate']);
      if (srate === undefined) throw new Error(`stations[${i}] (${id}): ставка «${String(s['rate'])}» — нужно число ≥ 0`);
      st.rate = srate;
    }
    // Фаза 8: порядок очереди в allow-list; мусор — громко
    const order = s['order'];
    if (order !== undefined && order !== null) {
      if (order !== 'oldest') throw new Error(`stations[${i}] (${id}): order — только «oldest» (или нет поля = FIFO)`);
      st.order = 'oldest';
    }
    // У7: режим раздачи в allow-list — форма проверяется здесь, смысл (люди, навыки) — валидацией
    const dsp = s['dispatch'];
    if (dsp !== undefined && dsp !== null) {
      const mode = isObj(dsp) ? dsp['mode'] : undefined;
      if (mode === 'any') st.dispatch = { mode: 'any' };
      else if (mode === 'idle') st.dispatch = { mode: 'idle' }; // U2-П2 (Б-505): дольше всех без работы
      else if (mode === 'priority' && isObj(dsp) && Array.isArray(dsp['order']) && (dsp['order'] as unknown[]).every((x) => typeof x === 'string')) {
        st.dispatch = { mode: 'priority', order: [...(dsp['order'] as string[])] };
      } else if (mode === 'owner' && isObj(dsp) && isObj(dsp['shares']) && Object.values(dsp['shares']).every((v) => typeof v === 'number')) {
        st.dispatch = { mode: 'owner', shares: { ...(dsp['shares'] as Record<string, number>) } };
      } else if (mode === 'weighted' && isObj(dsp) && isObj(dsp['weights']) && Object.values(dsp['weights']).every((v) => typeof v === 'number')
        && (dsp['order'] === undefined || (Array.isArray(dsp['order']) && (dsp['order'] as unknown[]).every((x) => typeof x === 'string')))) {
        // Б-273: случайный свободный по весам (смысл — валидацией движка)
        st.dispatch = { mode: 'weighted', weights: { ...(dsp['weights'] as Record<string, number>) }, ...(dsp['order'] !== undefined ? { order: [...(dsp['order'] as string[])] } : {}) };
      } else {
        throw new Error(`stations[${i}] (${id}): dispatch — {mode:'any'} | {mode:'priority', order:[id…]} | {mode:'owner', shares:{id: доля}} | {mode:'weighted', weights:{id: вес}, order?:[id…]}`);
      }
    }
    // В7: планёрка управляет симуляцией — битое громко, отказ импорта
    const mtg = s['meeting'];
    if (mtg !== undefined && mtg !== null) {
      const nums = isObj(mtg) ? (['share', 'period', 'at', 'mean'] as const).map((k) => asNum(mtg[k])) : [];
      if (nums.length !== 4 || nums.some((x) => x === undefined)) {
        throw new Error(`stations[${i}] (${id}): meeting — { share: доля, period: как часто, at: когда первая, mean: через сколько решение }`);
      }
      st.meeting = { share: nums[0]!, period: nums[1]!, at: nums[2]!, mean: nums[3]! };
    }
    // В8: согласование управляет симуляцией — битое громко, отказ импорта
    const apr = s['approval'];
    if (apr !== undefined && apr !== null) {
      const share = isObj(apr) ? asNum(apr['share']) : undefined;
      const mean = isObj(apr) ? asNum(apr['mean']) : undefined;
      const by = isObj(apr) ? apr['by'] : undefined;
      const cvA = isObj(apr) ? asNum(apr['cv']) : undefined;
      if (share === undefined || mean === undefined || typeof by !== 'string' || (isObj(apr) && apr['cv'] !== undefined && cvA === undefined)) {
        throw new Error(`stations[${i}] (${id}): approval — { share: доля, by: id человека, mean: время, cv?: разброс }`);
      }
      st.approval = { share, by, mean, ...(cvA !== undefined ? { cv: cvA } : {}) };
    }
    // Фаза 11: контроль находки в allow-list; мусор — громко
    const ctl = s['control'];
    if (ctl !== undefined && ctl !== null) {
      if (!isObj(ctl) || typeof ctl['findingId'] !== 'string' || !['prevent', 'detect', 'correct'].includes(ctl['kind'] as string)) {
        warnings.push(`stations[${i}] (${id}): control — { findingId, kind: prevent | detect | correct } — связь с находкой отброшена`);
      } else {
        st.control = { findingId: ctl['findingId'], kind: ctl['kind'] as 'prevent' | 'detect' | 'correct' };
      }
    }
    // Ф50-Б2: расписание смен в allow-list. Без этого импорт СВОЕГО ЖЕ экспорта
    // терял бы смены молча — ровно то, что уже случалось с профилем λ(t) (Ф49).
    const sched = s['staffing'];
    if (isObj(sched) && Array.isArray(sched['steps'])) {
      const steps: Array<{ until: number; servers: number }> = [];
      for (const raw of sched['steps'] as unknown[]) {
        if (!isObj(raw)) throw new Error('staffing.steps: ступень не объект');
        const until = asNum(raw['until']);
        const servers = asNum(raw['servers']);
        if (until === undefined || servers === undefined) throw new Error('staffing.steps: нужны числа until и servers');
        // У6: у станции своих людей нет — молча выбросить поле значило бы потерять смысл файла
        if (raw['presence'] !== undefined || raw['onCall'] !== undefined) {
          throw new Error(`stations[${i}] (${id}): вероятность «на месте» и «по звонку» задаются человеку из пула, а не расписанию станции`);
        }
        steps.push({ until, servers });
      }
      const period = asNum(sched['period']);
      const breaks = parseBreaks(sched['breaks'], `stations[${i}] (${id})`);
      st.staffing = { steps, ...(period !== undefined ? { period } : {}), ...(breaks !== undefined ? { breaks } : {}) };
    }
    // П2.3 / Б-29: «доработать очередь» — в allow-list (иначе круг через файл молча возвращал бы ожидание до утра)
    const fq = s['finishQueue'];
    if (fq !== undefined) {
      if (typeof fq !== 'boolean') throw new Error(`stations[${i}] (${id}): finishQueue — true или false`);
      st.finishQueue = fq;
    }
    // П2.2: темп шага — в allow-list (иначе круг через файл молча возвращал бы обычный темп)
    const pace = s['servicePace'];
    if (pace !== undefined) {
      if (!isObj(pace) || !Array.isArray(pace['steps'])) throw new Error(`stations[${i}] (${id}): servicePace — { steps: [{until, factor}], period? }`);
      const steps: Array<{ until: number; factor: number }> = [];
      for (const raw of pace['steps'] as unknown[]) {
        const until = isObj(raw) ? asNum(raw['until']) : undefined;
        const factor = isObj(raw) ? asNum(raw['factor']) : undefined;
        if (until === undefined || factor === undefined) throw new Error(`stations[${i}] (${id}): servicePace.steps — нужны числа until и factor`);
        steps.push({ until, factor });
      }
      const period = asNum(pace['period']);
      st.servicePace = { steps, ...(period !== undefined ? { period } : {}) };
    }
    // П2.4: режим прерывания и переналадка — в allow-list (иначе после круга через файл «срочная ждёт» молча)
    const pre = s['preemption'];
    if (pre !== undefined) {
      if (pre !== 'resume' && pre !== 'repeat') throw new Error(`stations[${i}] (${id}): preemption — 'resume' или 'repeat'`);
      st.preemption = pre;
    }
    if (s['preemptionSetup'] !== undefined) {
      const su = asNum(s['preemptionSetup']);
      if (su === undefined) throw new Error(`stations[${i}] (${id}): preemptionSetup — число (время переналадки)`);
      st.preemptionSetup = su;
    }
    // П2.5: набор шага — в allow-list (иначе после круга через файл шаг молча перестал бы ждать кабинет)
    const needs = s['needs'];
    if (needs !== undefined) {
      if (!Array.isArray(needs) || needs.some((x) => typeof x !== 'string')) throw new Error(`stations[${i}] (${id}): needs — список id ресурсов`);
      st.needs = [...(needs as string[])];
    }
    // U2-П9 (Б-860/Б-861): удержание на отрезке и своё терпение шага — в allow-list (смысл проверяет `validateSandbox`)
    for (const k of ['keep', 'release'] as const) {
      const v = s[k];
      if (v === undefined) continue;
      if (!Array.isArray(v) || v.some((x) => typeof x !== 'string')) throw new Error(`stations[${i}] (${id}): ${k} — список id ресурсов`);
      st[k] = [...(v as string[])];
    }
    if (s['patienceMean'] !== undefined) {
      const pm = asNum(s['patienceMean']);
      if (pm === undefined) throw new Error(`stations[${i}] (${id}): patienceMean — число (среднее терпение на шаге)`);
      st.patienceMean = pm;
    }
    // U3-П13 (Б-867): форма терпения шага — в allow-list (иначе круг через файл молча возвращал экспоненту)
    if (s['patienceShape'] !== undefined) st.patienceShape = String(s['patienceShape']) as PatienceShape;
    if (s['patienceCv'] !== undefined) { const pc = asNum(s['patienceCv']); if (pc === undefined) throw new Error(`stations[${i}] (${id}): patienceCv — число`); st.patienceCv = pc; }
    // П3а: агент, подзадачи, пригодность — в allow-list (иначе после круга через файл шаг молча снова делали бы люди).
    // Форма — здесь (поле и тип), смысл (доли, режим, шаг эскалации) — `validateSandbox`
    const ag = s['agent'];
    if (ag !== undefined) {
      if (!isObj(ag)) throw new Error(`stations[${i}] (${id}): agent — объект { speed?, costPerCall?, reworkShare?, escalateShare?, escalateTo?, mode? }`);
      const a: SandboxAgent = {};
      if (ag['mode'] !== undefined) {
        if (ag['mode'] !== 'replace' && ag['mode'] !== 'assist') throw new Error(`stations[${i}] (${id}): agent.mode — 'replace' или 'assist'`);
        a.mode = ag['mode'];
      }
      for (const k of ['speed', 'costPerCall', 'reworkShare', 'escalateShare'] as const) {
        if (ag[k] === undefined) continue;
        const v = asNum(ag[k]);
        if (v === undefined) throw new Error(`stations[${i}] (${id}): agent.${k} — число`);
        a[k] = v;
      }
      for (const k of ['escalateTo', 'vendor', 'product', 'version'] as const) {
        if (ag[k] === undefined) continue;
        if (typeof ag[k] !== 'string') throw new Error(`stations[${i}] (${id}): agent.${k} — строка`);
        a[k] = ag[k];
      }
      st.agent = a;
    }
    const subs = s['subtasks'];
    if (subs !== undefined) {
      if (!Array.isArray(subs)) throw new Error(`stations[${i}] (${id}): subtasks — массив [{ id, timeShare, executor?, fit? }]`);
      st.subtasks = subs.map((raw, k) => {
        const tid = isObj(raw) ? raw['id'] : undefined;
        const share = isObj(raw) ? asNum(raw['timeShare']) : undefined;
        if (!isObj(raw) || typeof tid !== 'string' || share === undefined) throw new Error(`stations[${i}] (${id}): subtasks[${k}] — нужны id и число timeShare`);
        const t: SandboxSubtask = { id: tid, timeShare: share };
        if (typeof raw['label'] === 'string') t.label = raw['label'];
        const kind = raw['kind'];
        if (kind !== undefined) {
          if (!['draft', 'prepare', 'search', 'check', 'decide', 'other'].includes(kind as string)) throw new Error(`stations[${i}] (${id}): subtasks[${k}].kind — draft|prepare|search|check|decide|other`);
          t.kind = kind as SandboxSubtask['kind'];
        }
        const ex = raw['executor'];
        if (ex !== undefined) {
          if (ex !== 'human' && ex !== 'agent' && ex !== 'either') throw new Error(`stations[${i}] (${id}): subtasks[${k}].executor — human|agent|either`);
          t.executor = ex;
        }
        if (raw['fit'] !== undefined) {
          const f = asNum(raw['fit']);
          if (f === undefined) throw new Error(`stations[${i}] (${id}): subtasks[${k}].fit — число`);
          t.fit = f;
        }
        return t;
      });
    }
    const fit = s['agentFit'];
    if (fit !== undefined) {
      if (!isObj(fit)) throw new Error(`stations[${i}] (${id}): agentFit — объект`);
      const f: SandboxAgentFit = {};
      const ik = fit['inputKind'];
      if (ik !== undefined) {
        if (ik !== 'digital' && ik !== 'paper' && ik !== 'voice' && ik !== 'mixed') throw new Error(`stations[${i}] (${id}): agentFit.inputKind — digital|paper|voice|mixed`);
        f.inputKind = ik;
      }
      for (const k of ['errorCost', 'bypassShare'] as const) {
        if (fit[k] === undefined) continue;
        const v = asNum(fit[k]);
        if (v === undefined) throw new Error(`stations[${i}] (${id}): agentFit.${k} — число`);
        f[k] = v;
      }
      if (typeof fit['hasRulesKb'] === 'boolean') f.hasRulesKb = fit['hasRulesKb'];
      if (typeof fit['bypassReason'] === 'string') f.bypassReason = fit['bypassReason'];
      st.agentFit = f;
    }
    // Ф50-Б3: признак «люди из пула» — та же история, что со сменами и профилем
    // λ(t): без allow-list сеть после круга через JSON выглядела бы ТОЙ ЖЕ, а
    // физика стала бы другой (станция молча вернула бы себе `servers`)
    if (s['staffedBy'] === 'pool') st.staffedBy = 'pool';
    return st;
  });

  /**
   * Ф50-Б3: пул людей. Читается ПОСЛЕ станций и проверяется общей валидацией
   * ниже: битый пул обязан падать на импорте, а не превращаться в «сеть без
   * людей», которая молча считает совсем другую систему.
   */
  // П2.5: совместные ресурсы — allow-list полей; смысл проверяет общая валидация ниже
  const assetsRaw = netRaw['assets'];
  let assets: AssetCfg[] | undefined;
  if (assetsRaw !== undefined) {
    if (!Array.isArray(assetsRaw)) throw new Error('net.assets: ожидался массив ресурсов [{id, capacity}]');
    assets = assetsRaw.map((raw, i) => {
      if (!isObj(raw)) throw new Error(`assets[${i}]: ожидался объект {id, capacity}`);
      const aid = raw['id'];
      const capacity = asNum(raw['capacity']);
      if (typeof aid !== 'string' || aid === '') throw new Error(`assets[${i}]: нет id`);
      if (capacity === undefined) throw new Error(`assets[${i}] (${aid}): ёмкость capacity — число`);
      const a: AssetCfg = { id: aid, capacity };
      const sch = raw['schedule'];
      if (sch !== undefined) {
        if (!isObj(sch) || !Array.isArray(sch['steps'])) throw new Error(`assets[${i}] (${aid}): schedule — { steps: [{until, servers}], period? }`);
        const steps: Array<{ until: number; servers: number }> = [];
        for (const stp of sch['steps'] as unknown[]) {
          const until = isObj(stp) ? asNum(stp['until']) : undefined;
          const servers = isObj(stp) ? asNum(stp['servers']) : undefined;
          if (until === undefined || servers === undefined) throw new Error(`assets[${i}] (${aid}): schedule.steps — нужны числа until и servers`);
          steps.push({ until, servers });
        }
        const period = asNum(sch['period']);
        a.schedule = { steps, ...(period !== undefined ? { period } : {}) };
      }
      // П2.6: поломки и окна обслуживания — тоже в allow-list (иначе круг через файл «чинил» бы станок)
      const readDist = (x: unknown, what: string): Dist => {
        const mean = isObj(x) ? asNum(x['mean']) : undefined;
        if (!isObj(x) || typeof x['kind'] !== 'string' || mean === undefined) throw new Error(`assets[${i}] (${aid}): ${what} — {kind, mean[, cv]}`);
        const cv = asNum(x['cv']);
        return { kind: x['kind'], mean, ...(cv !== undefined ? { cv } : {}) } as Dist;
      };
      const fl = raw['failure'];
      if (fl !== undefined) {
        if (!isObj(fl)) throw new Error(`assets[${i}] (${aid}): failure — { up, down }`);
        a.failure = { up: readDist(fl['up'], 'failure.up'), down: readDist(fl['down'], 'failure.down') };
      }
      const mt = raw['maintenance'];
      if (mt !== undefined) {
        const period = isObj(mt) ? asNum(mt['period']) : undefined;
        if (!isObj(mt) || period === undefined || !Array.isArray(mt['windows'])) throw new Error(`assets[${i}] (${aid}): maintenance — { period, windows: [[от, до]] }`);
        const windows = (mt['windows'] as unknown[]).map((w): [number, number] => {
          const p = Array.isArray(w) && w.length === 2 ? [asNum(w[0]), asNum(w[1])] : [];
          if (p[0] === undefined || p[1] === undefined) throw new Error(`assets[${i}] (${aid}): окно обслуживания — пара чисел [от, до]`);
          return [p[0], p[1]];
        });
        a.maintenance = { period, windows };
      }
      return a;
    });
  }
  const resourcesRaw = netRaw['resources'];
  let resources: SandboxResource[] | undefined;
  // Ревью-Б3 (LOW): битый `resources` игнорировался МОЛЧА — в отличие от
  // profile/joins, где мусор падает. Тихая потеря людей = другая физика
  if (resourcesRaw !== undefined && !Array.isArray(resourcesRaw)) {
    throw new Error('net.resources: ожидался массив людей [{id, skills}]');
  }
  if (Array.isArray(resourcesRaw)) {
    resources = resourcesRaw.map((raw, i) => {
      if (!isObj(raw)) throw new Error(`resources[${i}]: ожидался объект {id, skills}`);
      const rid = raw['id'];
      if (typeof rid !== 'string' || rid === '') throw new Error(`resources[${i}]: нет id`);
      const skillsRaw = raw['skills'];
      if (!isObj(skillsRaw)) throw new Error(`resources[${i}] (${rid}): нет объекта skills`);
      const skills: Record<string, number> = {};
      for (const [station, v] of Object.entries(skillsRaw)) {
        const speed = asNum(v);
        if (speed === undefined) throw new Error(`resources[${i}] (${rid}): скорость на «${station}» не число`);
        skills[station] = speed;
      }
      const r: SandboxResource = { id: rid, skills, ...soft(`resources[${i}] (${rid}): внешний участник`, () => readExternal(raw['external'], `resources[${i}] (${rid})`), {}) };
      if (typeof raw['label'] === 'string') r.label = raw['label'];
      // П10: домашний отдел человека — в allow-list; не строка — громко
      if (raw['department'] !== undefined && raw['department'] !== null) {
        if (typeof raw['department'] !== 'string' || raw['department'] === '') throw new Error(`resources[${i}] (${rid}): отдел — непустая строка (id из net.departments)`);
        r.department = raw['department'];
      }
      // Б-175: доход человека — описание, не физика: в allow-list (иначе круг через файл терял бы его); не объект —
      // отброшен и назван (прогон считается и без него); содержимое проверяет линтер (L040_INCOME)
      if (raw['income'] !== undefined && raw['income'] !== null) {
        const inc = soft(`resources[${i}] (${rid}).income`, () => {
          if (!isObj(raw['income'])) throw new Error('ожидался объект {base, roleBonusPct, piece}');
          return JSON.parse(JSON.stringify(raw['income'])) as RoleIncome;
        }, undefined);
        if (inc !== undefined) r.income = inc;
      }
      // Ф50-Б4 в allow-list: без этого круг через JSON молча делал бы
      // многозадачного человека однозадачным — другая физика при том же виде
      const conc = asNum(raw['concurrency']);
      if (conc !== undefined) r.concurrency = conc;
      if (raw['rate'] !== undefined && raw['rate'] !== null) {
        const rrate = asNum(raw['rate']);
        if (rrate === undefined) throw new Error(`resources[${i}] (${rid}): ставка «${String(raw['rate'])}» — нужно число ≥ 0`);
        r.rate = rrate;
      }
      const sc = asNum(raw['switchCost']);
      if (sc !== undefined) r.switchCost = sc;
      // U2-П2 (Б-505): свой разброс человека в allow-list — иначе после круга через файл он молча пропадал бы
      const scv = raw['skillCv'];
      if (scv !== undefined) {
        if (!isObj(scv) || !Object.values(scv).every((v) => typeof v === 'number')) throw new Error(`resources[${i}] (${rid}): skillCv — объект «шаг → cv (число)»`);
        r.skillCv = { ...(scv as Record<string, number>) };
      }
      const pb = asNum(raw['presenceBlock']);
      if (pb !== undefined) r.presenceBlock = pb;
      // П3б: агент пула в allow-list — иначе после круга через файл агент молча становился бы человеком
      const et = raw['executorType'];
      if (et !== undefined) {
        if (et !== 'human' && et !== 'agent') throw new Error(`resources[${i}] (${rid}): executorType — 'human' или 'agent'`);
        r.executorType = et;
      }
      const pag = raw['agent'];
      if (pag !== undefined) {
        if (!isObj(pag)) throw new Error(`resources[${i}] (${rid}): agent — объект { costPerCall?, reworkShare?, escalateShare?, escalateTo?, vendor?, product?, version? }`);
        const a: SandboxPoolAgent = {};
        for (const k of ['costPerCall', 'reworkShare', 'escalateShare'] as const) {
          if (pag[k] === undefined) continue;
          const v = asNum(pag[k]);
          if (v === undefined) throw new Error(`resources[${i}] (${rid}): agent.${k} — число`);
          a[k] = v;
        }
        for (const k of ['escalateTo', 'vendor', 'product', 'version'] as const) {
          if (pag[k] === undefined) continue;
          if (typeof pag[k] !== 'string') throw new Error(`resources[${i}] (${rid}): agent.${k} — строка`);
          a[k] = pag[k];
        }
        r.agent = a;
      }
      const rs = raw['staffing'];
      if (isObj(rs) && Array.isArray(rs['steps'])) {
        const steps: NonNullable<SandboxResource['staffing']>['steps'] = [];
        for (const stp of rs['steps'] as unknown[]) {
          if (!isObj(stp)) throw new Error(`resources[${i}] (${rid}): ступень смены не объект`);
          const until = asNum(stp['until']);
          const servers = asNum(stp['servers']);
          if (until === undefined || servers === undefined) {
            throw new Error(`resources[${i}] (${rid}): в ступени нужны числа until и servers`);
          }
          const step: (typeof steps)[number] = { until, servers };
          // У6: вероятность «на месте» и дежурство — по allow-list; мусор — громко
          if (stp['presence'] !== undefined) {
            const p = asNum(stp['presence']);
            if (p === undefined) throw new Error(`resources[${i}] (${rid}): presence должен быть числом`);
            step.presence = p;
          }
          const oc = stp['onCall'];
          if (oc !== undefined) {
            const kind = isObj(oc) ? oc['kind'] : undefined;
            const mean = isObj(oc) ? asNum(oc['mean']) : undefined;
            const cv = isObj(oc) ? asNum(oc['cv']) : undefined;
            if ((kind !== 'exponential' && kind !== 'lognormal' && kind !== 'deterministic') || mean === undefined || (kind === 'lognormal' && cv === undefined)) {
              throw new Error(`resources[${i}] (${rid}): onCall — нужно {kind: exponential|lognormal|deterministic, mean[, cv]}`);
            }
            step.onCall = kind === 'lognormal' ? { kind, mean, cv: cv! } : { kind, mean };
          }
          steps.push(step);
        }
        const period = asNum(rs['period']);
        const breaks = parseBreaks(rs['breaks'], `resources[${i}] (${rid})`);
        r.staffing = { steps, ...(period !== undefined ? { period } : {}), ...(breaks !== undefined ? { breaks } : {}) };
      }
      return r;
    });
  }

  /**
   * Ф50-Б5 в allow-list. Без этого круг через JSON превращал бы управляемую
   * систему в неуправляемую, оставляя её «на вид той же» — ровно история
   * профиля λ(t) (Ф49), смен (Б2), пула (Б3) и многозадачности (Б4).
   */
  const rulesRaw = netRaw['rules'];
  let rules: SandboxRule[] | undefined;
  // правила запуска управляют симуляцией (ядро модели, 01.10) — отказ импорта целиком, как прежде
  if (rulesRaw !== undefined && !Array.isArray(rulesRaw)) {
    throw new Error('net.rules: ожидался массив правил');
  }
  if (Array.isArray(rulesRaw)) {
    rules = rulesRaw.map((raw, i) => {
      if (!isObj(raw)) throw new Error(`rules[${i}]: ожидался объект правила`);
      const rid = raw['id'];
      if (typeof rid !== 'string' || rid === '') throw new Error(`rules[${i}]: нет id`);
      const w = raw['watch'];
      if (!isObj(w)) throw new Error(`rules[${i}] («${rid}»): нет объекта watch`);
      const above = asNum(raw['above']);
      if (above === undefined) throw new Error(`rules[${i}] («${rid}»): порог срабатывания не число`);
      const below = asNum(raw['below']);
      const watch = w['kind'] === 'wip'
        ? { kind: 'wip' as const }
        : { kind: 'queue' as const, station: String(w['station'] ?? '') };
      // В4: реакция и задержка — битые громко (правило управляет симуляцией), отсутствующие — как было
      const reactRaw = raw['react'];
      let react: SandboxRule['react'];
      if (reactRaw !== undefined) {
        if (!isObj(reactRaw) || reactRaw['kind'] !== 'staff') throw new Error(`rules[${i}] («${rid}»): реакция неизвестна`);
        const add = asNum(reactRaw['add']);
        if (add === undefined) throw new Error(`rules[${i}] («${rid}»): «добавить людей» не число`);
        react = { kind: 'staff', station: String(reactRaw['station'] ?? ''), add };
      }
      const delayRaw = raw['delay'];
      const delay = asNum(delayRaw);
      if (delayRaw !== undefined && delay === undefined) throw new Error(`rules[${i}] («${rid}»): задержка реакции не число`);
      return {
        id: rid, watch, above, ...(below !== undefined ? { below } : {}),
        ...(react !== undefined ? { react } : {}), ...(delay !== undefined ? { delay } : {}),
      };
    });
  }

  const provenance = soft('net.provenance (происхождение из лога)', () => parseProvenance(netRaw['provenance']), undefined);
  const logSplit = soft('net.logSplit (срез журнала)', () => parseLogSplit(netRaw['logSplit']), undefined); // U3-П5 (Б-50)
  // У2: метки и вилки чисел — битые отбрасываются и называются, годные остаются
  const params = parseParams(netRaw['params'], warnings);
  // У11: цели калибровки — битые называются и отбрасываются
  const calibration = parseCalibration(netRaw['calibration'], warnings);
  // А2: лента утверждений — битые названы и отброшены, утверждения об удалённом шаге остаются
  const claims = parseClaims(netRaw['claims'], warnings);
  // У12: цены находок — битые названы и отброшены
  const costs = parseCosts(netRaw['costs'], warnings);
  const levers = parseLevers(netRaw['levers'], warnings);
  const optimizeSpec = parseOptimize(netRaw['optimize'], warnings);

  /*
   * Ф25/Ф27 (ревью): allow-list не знал ни `profile`, ни `forks`/`joins`, хотя
   * экспорт пишет сеть целиком. Последствия были разные, но одинаково плохие:
   * профиль λ(t) ИСЧЕЗАЛ МОЛЧА — сеть «выглядела той же» при постоянной λ вместо
   * пика; сборка ломала импорт своего же экспорта («ребро в несуществующий узел
   * JS1»). Оба — потеря данных пользователя, поэтому читаем и то, и другое.
   */
  const profile = parseRateProfile(srcRaw['profile']);
  const forks = parseForks(netRaw['forks']);
  const joins = parseJoins(netRaw['joins'], asNum, isObj);
  const transits = parseTransits(netRaw['transits'], asNum, isObj);
  // описание узлов — по одному: битое описание отбрасывается, остальные остаются
  const businessRaw = netRaw['business'];
  const business = businessRaw !== undefined && businessRaw !== null && isObj(businessRaw)
    ? Object.entries(businessRaw).reduce<Record<string, BusinessInfo>>((acc, [bid, v]) => ({ ...acc, ...soft(`business["${bid}"]`, () => parseBusiness({ [bid]: v }, isObj) ?? {}, {}) }), {})
    : soft('net.business', () => parseBusiness(businessRaw, isObj), undefined);

  // П10: список отделов — описание, не физика: битый отбрасывается и называется (сеть считается и без него)
  const departments = soft('net.departments', () => parseDepartments(netRaw['departments']), undefined);

  // Ф50-Б1: терпение тоже в allow-list — иначе повторилась бы история профиля,
  // который ИСЧЕЗАЛ МОЛЧА при импорте своего же экспорта
  const patienceMean = asNum(srcRaw['patienceMean']);
  // U3-П13 (Б-867): форма терпения источника — в allow-list
  const patienceShapeSrc = srcRaw['patienceShape'] !== undefined ? String(srcRaw['patienceShape']) as PatienceShape : undefined;
  const patienceCvSrc = asNum(srcRaw['patienceCv']);
  /**
   * Ф50-Б6 в allow-list. Пятый раз в фазе: без этого круг через JSON превращал
   * бы систему с приоритетами в систему без них — «на вид ту же».
   */
  const classesRaw = srcRaw['classes'];
  let classes: SandboxClass[] | undefined;
  if (classesRaw !== undefined && !Array.isArray(classesRaw)) {
    throw new Error('source.classes: ожидался массив классов');
  }
  if (Array.isArray(classesRaw)) {
    classes = classesRaw.map((raw, i) => {
      if (!isObj(raw)) throw new Error(`classes[${i}]: ожидался объект класса`);
      const cid = raw['id'];
      if (typeof cid !== 'string' || cid === '') throw new Error(`classes[${i}]: нет id`);
      const share = asNum(raw['share']);
      const priority = asNum(raw['priority']);
      if (share === undefined) throw new Error(`classes[${i}] («${cid}»): доля не число`);
      if (priority === undefined) throw new Error(`classes[${i}] («${cid}»): приоритет не число`);
      const sm = asNum(raw['serviceMean']);
      const scv = asNum(raw['serviceCv']);
      // У5: свой профиль класса — в allow-list, иначе исчез бы молча (как когда-то профиль источника)
      const cprof = raw['profile'] !== undefined ? parseRateProfile(raw['profile']) : undefined;
      const cappt = raw['appointment'] !== undefined ? parseAppointment(raw['appointment'], `classes[${i}] («${cid}»).appointment`) : undefined;
      return {
        id: cid, share, priority,
        ...(sm !== undefined ? { serviceMean: sm } : {}),
        ...(scv !== undefined ? { serviceCv: scv } : {}),
        ...(cprof !== undefined ? { profile: cprof } : {}),
        ...(cappt !== undefined ? { appointment: cappt } : {}),
      };
    });
  }

  // приход по записи — в allow-list (иначе исчез бы молча, как когда-то профиль)
  const appointment = srcRaw['appointment'] !== undefined ? parseAppointment(srcRaw['appointment'], 'source.appointment') : undefined;
  // П2.3: календарь — в allow-list; мусор громко (праздник, пропавший молча, — другая физика при том же виде)
  const calendar = parseCalendar(netRaw['calendar']);

  const parsedNet: SandboxNet = {
    source: {
      lambda, cv,
      ...(srcShape !== undefined ? { shape: srcShape } : {}),
      ...(route !== undefined ? { route } : {}),
      ...(profile !== undefined ? { profile } : {}),
      ...(patienceMean !== undefined ? { patienceMean } : {}),
      ...(patienceShapeSrc !== undefined ? { patienceShape: patienceShapeSrc } : {}), // U3-П13 (Б-867)
      ...(patienceCvSrc !== undefined ? { patienceCv: patienceCvSrc } : {}),
      ...(classes !== undefined ? { classes } : {}),
      ...(appointment !== undefined ? { appointment } : {}),
    },
    stations,
    ...(calendar !== undefined ? { calendar } : {}),
    ...(resources !== undefined ? { resources } : {}),
    ...(assets !== undefined ? { assets } : {}),
    ...(rules !== undefined ? { rules } : {}),
    ...(forks !== undefined ? { forks } : {}),
    ...(joins !== undefined ? { joins } : {}),
    ...(transits !== undefined ? { transits } : {}),
    ...(business !== undefined ? { business } : {}),
    ...(departments !== undefined ? { departments } : {}),
    ...(provenance ? { provenance } : {}),
    ...(logSplit ? { logSplit } : {}), // U3-П5 (Б-50)
    ...(params ? { params } : {}),
    ...(calibration ? { calibration } : {}),
    ...(claims ? { claims } : {}),
    ...(costs ? { costs } : {}),
    ...(levers ? { levers } : {}),
    ...(optimizeSpec ? { optimize: optimizeSpec } : {}),
    ...recoverSeq(netRaw, 'idSeq', text, warnings),
    ...recoverSeq(netRaw, 'edgeSeq', text, warnings),
    ...recoverSeq(netRaw, 'personSeq', text, warnings),
  };
  /*
   * Ревью a5061b5: «замер» без числа замера (`at`) — старый файл или собранный руками. Правку числа после замера
   * без `at` не увидеть, поэтому метка привязывается к числу файла — и это называется, а не делается молча.
   */
  const stamped: string[] = [];
  const net = stampLogMarks(parsedNet, stamped);
  // аудит 41217ee (MED-4): метка доли, которая не называет одно ребро или вилку которой не перебрать, — названа, не молча
  const edgeIssues = edgeMarkProblems(net);
  if (edgeIssues.length > 0) warnings.push(`метки долей переходов: ${edgeIssues.map((x) => `${x.path} — ${x.why}`).join('; ')}`);
  if (stamped.length > 0) {
    // private reference case 09.11 (после ревью 0a9bb7b число помнят и метки с источником, не только «замер»)
    warnings.push(`метки без своего числа (${stamped.join(', ')}): «замер» и названные источники привязаны к числам файла — если число правили после замера или источника, поставь метку заново`);
  }
  // Ф4 (R6): два ребра с одним ключом — файл испорчен; молча перевыдать ключ =
  // отдать значения одного ребра другому
  const seenKeys = new Set<string>();
  for (const h of edgeHolders(net)) for (const e of h.out) {
    if (e.key === undefined) continue;
    if (seenKeys.has(e.key)) throw new Error(`ключ ребра «${e.key}» повторяется (${h.id} → ${e.to})`);
    seenKeys.add(e.key);
  }
  // R4: файл без ключей остаётся без ключей — выдаст стор при загрузке (детерминированно)
  if (hasEdgeKeys(net)) ensureEdgeKeys(net);
  const errs = validateSandbox(net).filter((i) => i.severity === 'error');
  if (errs.length > 0) {
    throw new Error(`сеть невалидна: ${errs.map((e) => (e.where ? `[${e.where}] ` : '') + e.text).join('; ')}`);
  }

  // null-прототип (взлом-аудит-5): JSON-ключ '__proto__' в positions на
  // plain-объекте загрязнял бы прототип вместо записи координат
  const positions: Record<string, XY> = Object.create(null) as Record<string, XY>;
  const posRaw = isObj(raw['positions']) ? raw['positions'] : {};
  for (const [k, v] of Object.entries(posRaw)) {
    if (isObj(v)) {
      const x = asNum(v['x']);
      const y = asNum(v['y']);
      if (x !== undefined && y !== undefined) positions[k] = { x, y };
    }
  }
  // У2 (private reference case): поля файла, которых импорт не знает, — называются, а не теряются молча
  if (isObj(raw)) {
    const extra = Object.keys(raw).filter((k) => !['kind', 'version', 'net', 'positions', 'layers', 'people'].includes(k));
    if (extra.length > 0) warnings.push(`поля файла не загружены: ${extra.join(', ')} (пометки и вилки чисел — в net.params)`);
  }
  // слой «Люди» сцены: старый файл без поля — пусто и без предупреждений
  const { people, warnings: peopleWarnings } = cleanPeople(isObj(raw) ? raw['people'] : undefined, net);
  return { net, positions, warnings, people, peopleWarnings };
}
