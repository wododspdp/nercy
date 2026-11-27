/**
 * Ф16 — капстоун (финал v3). Один эталонный кейс «трансграничная логистика»,
 * цепочка из 5 под-эпизодов поверх существующих механик; истина везде — движок.
 *   1. forensics — свести дашборд операций (Литтл/WIP не сходятся → врущая метрика).
 *   2. m3        — по логу поставить серверы на узкое место, чтобы держать SLO.
 *   3. forecast  — спрогнозировать спрос (побить наивный бейслайн).
 *   4. m5        — многоэтапный план мощности под сезонный пик (лаг найма).
 *   5. defense   — форензика собственного плана (spot-the-error) + hidden-шок.
 * СДВГ: под-эпизоды короткие, чекпоинт+автосейв после каждого, resume с любого.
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
  /** оценка времени под-эпизода (СДВГ: держим ≤90 мин). */
  est: string;
  /** M-уровень под-эпизода (для матрицы профиля). */
  mLevel: 1 | 2 | 3 | 4 | 5;
  /** детерминированный сид сценария (где механика сид-генерируемая). */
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

// ── эталонный кейс: сети/задачи под-эпизодов (детерминированные) ──────────────
const EXP = (mean: number) => ({ kind: 'exponential' as const, mean });

/** Среднее время в пути на плече доставки (ед. времени). Наблюдаемо игроком —
 *  объявлено в легенде этапа, потому что в логе станций дороги нет по определению. */
export const XBORDER_DELIVERY_TIME = 3.0;

/**
 * Трансграничный коридор: приём → таможня (ЕДИНСТВЕННОЕ узкое место) → ПЛЕЧО ДОСТАВКИ.
 *
 * ⚠ Ф53: плечо доставки — это ДОРОГА (`kind:'transit'`, M/G/∞), а не станция.
 * Раньше здесь стояла станция, и капстоун учил ровно той ошибке, которую фаза
 * объявила ошибкой: у машины в пути нет прибора, который занят, — обгон свободен,
 * очереди не возникает. Цена подмены замерена на этой самой сети (см.
 * capstone.test.ts, «Ф53: дорога ≠ станция»): то же плечо 3.0 станцией даёт
 * ρ→1, Lq≈14 983 и p95≈29 960 против p95≈13.8 дорогой — разница ×2 169.
 *
 * Физика: приём быстрый (τ=0.6, ρ≈0.54 при 1 сервере) — держит. Таможня медленная
 * (τ=1.8, ρ→1 при 1 сервере) — узкое место, требует ≥3 серверов на SLO. Дорога
 * ДОЛЬШЕ обоих (E[S]=3.0) и съедает бо́льшую часть времени прохода — и именно
 * поэтому слух «тормозит доставка» звучит правдоподобно. Но серверов у дороги нет:
 * в пути стабильно λ·E[S] = 0.9·3.0 = 2.7 машины и ни одной в очереди. Единственный
 * рычаг — таможня.
 */
const XBORDER_NET: NetworkCfg = {
  nodes: [
    { id: 'SRC', kind: 'source', interarrival: EXP(1 / 0.9), route: 'INTAKE' },
    { id: 'INTAKE', kind: 'station', servers: 1, service: EXP(0.6), out: [{ to: 'CUSTOMS', prob: 1 }] },
    { id: 'CUSTOMS', kind: 'station', servers: 1, service: EXP(1.8), out: [{ to: 'DELIVERY', prob: 1 }] }, // узкое место
    // ДОРОГА, не станция: очереди нет, серверов нет, «нанять доставку» — не рычаг.
    { id: 'DELIVERY', kind: 'transit', time: EXP(XBORDER_DELIVERY_TIME), out: [{ to: 'SINK', prob: 1 }] },
    { id: 'SINK', kind: 'sink' },
  ],
};

/**
 * SLO этапа — из ЗАМЕРА на новой физике (scoreM3Design, сид 8 675 309, R=40),
 * а не унаследован от прежней сети:
 *   {INTAKE:1, CUSTOMS:2} → p95 = 20.813 (провал, +22 % над порогом)
 *   {INTAKE:1, CUSTOMS:3} → p95 = 13.816 (проход, −19 % под порогом)
 * Порог 17 разводит эти два исхода с двусторонним запасом ≈20 %. Старый порог 12
 * после смены физики стал бы недостижимым: дорога добавляет +3 к времени прохода,
 * и даже {1,4} даёт 13.356 > 12 — этап был бы непроходим ни при каком решении.
 */
export const CAP_M3_SLO = 17;

/**
 * СЦЕНЫ ЭТАПА «МОДЕЛЬ ПО ЛОГУ» (ревью 15.09, второй круг).
 *
 * Здесь оракул был самым дешёвым во всём капстоуне, и дело было НЕ в сиде:
 * серверы ничего не стоили, поэтому «поставить всем по девять» держало SLO с
 * первого клика. Лечится парой: БЮДЖЕТ постов (`maxServers`) + смена данных.
 *
 * Каждая сцена меняет средний сервис постов, и правильный ответ ГУЛЯЕТ. Замер
 * (scoreM3Design, R=40, warmup 3 000, horizon 50 000, сид 8 675 309; λ=0.9,
 * дорога E[S]=3.0, SLO 17) — все шесть расстановок бюджета 4, PASS ровно один:
 *   [0.6 / 1.8] {1,1}=18 213 {1,2}=20.81 {2,1}=18 213 {1,3}=13.82✅ {3,1}=18 213 {2,2}=19.98
 *   [1.8 / 0.6] {1,1}=18 203 {1,2}=18 202 {2,1}=20.85 {1,3}=18 202 {3,1}=13.81✅ {2,2}=20.05
 *   [1.2 / 1.2] {1,1}=3 680  {1,2}=3 472  {2,1}=3 439 {1,3}=3 471  {3,1}=3 439  {2,2}=13.52✅
 * То есть ответ по сценам: {1,3} → {3,1} → {2,2}. Ни «всегда в таможню», ни
 * «всегда поровну» не проходит дважды подряд — сцены соседями не повторяются.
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
    spikes: [{ at: 38, magnitude: 45, label: 'промо-волна' }], cv: 1, // at=38, trainLen=35 → горизонт idx 3 = 4-й день
  },
  trainLen: 35, horizon: 7, period: 7, seed: 5150,
};

/**
 * СЦЕНЫ ЭТАПА «ПЛАН МОЩНОСТИ»: профиль спроса по этапам. Пик переезжает, значит
 * переезжает и момент найма (лаг 1 этап) — заученный план на соседней сцене
 * ломается. Все четыре РЕШАЕМЫ (солвер feasible — заперто тестом).
 * Замер стоимостей солвера: 96 / 96 / 96 / 109 против 221 у «нанимать максимум».
 */
export const CAP_M5_SCENES: readonly (readonly number[])[] = [
  [2.0, 3.2, 4.5, 3.0],
  [2.0, 4.5, 3.2, 3.0],
  [2.5, 3.0, 3.6, 4.5],
  [2.2, 2.8, 4.8, 3.4],
];

/** Допуск к стоимости солверного плана: 15 % (замер — см. CAP_M5_SCENES). */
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

// ── hidden-шок защиты: ротируется вместе со сценой ───────────────────────────
/**
 * 🔴 ОТВЕТ ПРО ШОК НЕ РОТИРОВАЛСЯ (ревью 15.09). Ведомость защиты сцену меняла,
 * а шок выводился из неизменного `m5Task` и одной вшитой пары (этап, множитель) —
 * значит булев ответ был ОДИН И ТОТ ЖЕ на всех сценах, и половину задания игрок
 * закрывал памятью. Теперь у каждой сцены свои профиль спроса И шок, а исходы
 * ЧЕРЕДУЮТСЯ (замер runTrajectory на плане солвера без шока):
 *   сцена 0 · λ=[2,3.2,4.5,3]   · этап 2 ×1.4 → СОРВАН
 *   сцена 1 · λ=[2,4.5,3.2,3]   · этап 1 ×1.3 → УСТОЯЛ
 *   сцена 2 · λ=[2.5,3,3.6,4.5] · этап 3 ×1.4 → СОРВАН
 *   сцена 3 · λ=[2.2,2.8,4.8,3.4] · этап 2 ×1.3 → УСТОЯЛ
 * Чередование важнее «побольше вариантов»: у соседних сцен ответ РАЗНЫЙ, поэтому
 * тот, кто всегда жмёт одну кнопку, не наберёт серию НИКОГДА, а не «редко».
 */
export interface CapShock { stageIdx: number; factor: number; }

export const CAP_SHOCKS: readonly CapShock[] = [
  { stageIdx: 1, factor: 1.4 },
  { stageIdx: 0, factor: 1.3 },
  { stageIdx: 2, factor: 1.4 },
  { stageIdx: 1, factor: 1.3 },
];

/** Шок сцены №n (по кругу). */
export function capShock(shocks: readonly CapShock[], scene: number): CapShock {
  const n = shocks.length;
  return shocks[((scene % n) + n) % n]!;
}

/** Вопрос про шок — с ЧИСЛАМИ этой сцены (иначе экран врал бы о неизменном шоке). */
export function shockQuestion(shock: CapShock): string {
  const pct = Math.round((shock.factor - 1) * 100);
  return `b) Hidden-шок: спрос на ${shock.stageIdx + 1}-м этапе внезапно +${pct} %. Оптимальный план (без шока) устоит по SLO?`;
}

// ── прогресс / resume (чистая логика; generic по списку под-эпизодов) ─────────
// Второй кейс (Ф16+, «Клиника») передаёт СВОИ stages/caseId; дефолты сохраняют
// поведение первого кейса (обратная совместимость записей Dexie и тестов).
export interface CapStageState { done: boolean; pass: boolean; ts: number; }
export interface CapProgress {
  caseId: string;
  /** индекс текущего (первого несданного) под-эпизода. */
  current: number;
  stages: Record<string, CapStageState>;
  /**
   * 🔴 СОСТОЯНИЕ ПОПЫТКИ — ЧАСТЬ ПРОГРЕССА, А НЕ СОСТОЯНИЕ ЭКРАНА (ревью 15.09,
   * третий круг). Счётчик попыток жил в `useState` под-эпизода, а в хранилище
   * уезжал только `stages`. Значит F5 или переход на соседний под-эпизод
   * возвращали `attempts=0`, то есть СЦЕНУ 0 — и вся механика «попытка стоит
   * сцены» обходилась перезагрузкой. Замер ревьюера на дашборде: бот, который
   * ничего не считает, но помнит свои пробы, закрывал этап за 16 попыток честно
   * и за 14 с перезагрузкой; дыра касалась ВСЕХ ШЕСТИ этапов обоих кейсов.
   *
   * Поле необязательное НАМЕРЕННО: записи Dexie, сделанные до этой правки, не
   * содержат его и читаются как «сессий нет» (см. `stageSession`), а схему
   * версионировать не приходится — Dexie кладёт неиндексируемое поле в ту же
   * запись.
   */
  sessions?: Record<string, StageSession>;
}

export function initialProgress(caseId: string = CAPSTONE_ID): CapProgress {
  return { caseId, current: 0, stages: {}, sessions: {} };
}

/** Под-эпизод доступен, если все предыдущие СДАНЫ (done && pass). Первый — всегда. */
export function isStageUnlocked(progress: CapProgress, index: number, stages: CapStageDef[] = CAPSTONE_STAGES): boolean {
  if (index <= 0) return true;
  for (let i = 0; i < index; i++) {
    const st = progress.stages[stages[i]!.id];
    if (!st || !st.done || !st.pass) return false;
  }
  return true;
}

/**
 * Отмечает под-эпизод сданным/проваленным; двигает current на первый несданный.
 * `session` — состояние ПОПЫТКИ под-эпизода: едет в хранилище ТЕМ ЖЕ путём, что
 * и `stages` (иначе счётчик сцен умирал вместе с компонентом, см. CapProgress).
 * Не передан — уже записанные сессии сохраняются как есть.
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

// ── попытки под-эпизода: «перебор не сдаёт, но и не запирает» (ревью 15.09) ──
/**
 * РАЗМЕН, КОТОРЫЙ ДО СИХ ПОР НЕ БЫЛ НАЗВАН И НИЧЕМ НЕ ЗАПЕРТ.
 *
 * Первый круг ревью снял блокировку на неверный ответ — этап перестал быть
 * тупиком. Ценой стал БЕСКОНЕЧНЫЙ ОРАКУЛ: сценарий детерминирован (сид вшит в
 * определение этапа), вариантов ответа у forensics шесть, у клиники три, у
 * defense пять шагов ведомости × два исхода шока. Игрок, который не считает НИЧЕГО, закрывал этап перебором
 * за ≤6 кликов гарантированно. Два лечения — «тупик» и «оракул» — просто
 * поменялись местами, и ни одно из двух состояний не стерёг ни один замок.
 *
 * Механика «ПОПЫТКА СТОИТ СЦЕНЫ»:
 *   1. каждая попытка (верная или нет) сжигает сцену: следующая считается на
 *      СВОЁМ сиде/варианте, поэтому вычеркнуть уже испробованный ответ нельзя —
 *      перебор не сходится, а вырождается в угадывание заново;
 *   2. этап сдан, когда подряд верно отвечено STAGE_STREAK сцен: одна удача
 *      перебором этап не закрывает, надо повторить на ДРУГИХ данных;
 *   3. неверный ответ обнуляет серию, но НИЧЕГО не запирает — попыток
 *      неограниченно, тупика нет.
 *
 * Тот, кто считает, сдаёт ровно за STAGE_STREAK попыток. Тот, кто тычет, ловит
 * серию с вероятностью 1/k^STAGE_STREAK за попытку (k — число вариантов сцены),
 * то есть 1/36 на дашборде и 1/9 в клинике вместо прежней гарантии.
 */
export const STAGE_STREAK = 2;

export interface StageSession {
  /** сколько попыток сделано; он же номер ТЕКУЩЕЙ сцены (0 — первая) */
  attempts: number;
  /** сколько верных ответов подряд набрано */
  streak: number;
  /** этап сдан (серия добрана) */
  passed: boolean;
  /**
   * СОЛЬ УЧЕНИКА (проверка 17.09, живой Chrome). Сцена зависела только от вшитого
   * сида этапа и номера попытки — последовательность ответов была ОДНА НА ВСЕХ:
   * «всегда жми W» закрывала дашборд ровно за 7 кликов у каждого, а шпаргалку
   * «на попытке N — метрика X» можно передать. Соль случайна на ученика, хранится
   * в сессии (переживает F5) и в сцену подмешивается `playerSceneSeed`.
   * Необязательна: без неё — прежние детерминированные сцены (тесты, старые записи).
   *
   * Заводится В МОМЕНТ ОТВЕТА (`withSalt` перед `answerScene`) и едет в хранилище
   * вместе с ним. Первая версия заводила соль при монтировании, а сохранялась она
   * лишь с ответом: F5 до ответа выдавал НОВУЮ соль, то есть новую сцену —
   * бесплатную пересдачу, которую механика «попытка стоит сцены» и закрывала
   * (поймал полный прогон: capstone-panel-view, «после F5 — СВОЯ сцена»).
   */
  salt?: number;
  /** С какой сцены действует соль. Сцены, показанные ДО неё, остаются прежними. */
  saltFrom?: number;
}

export function startSession(): StageSession {
  return { attempts: 0, streak: 0, passed: false };
}

/**
 * Guard записи хранилища. Сессия приходит из IndexedDB — места, которое игрок
 * может править руками, и куда попадают записи прошлых версий схемы. Мусор →
 * чистая сессия. Серия БЕЗ сдачи не имеет права дотягивать до STAGE_STREAK
 * (иначе подложенная запись «досдавала» бы этап мимо механики), а сданная —
 * не имеет права оказаться ниже порога.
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
  // соль без границы (или граница без соли) — битая запись: сцены остаются прежними
  return salt === undefined || saltFrom === undefined ? { attempts, streak, passed } : { attempts, streak, passed, salt, saltFrom };
}

/** Новая случайная соль (1…2³²−1). crypto есть и в браузере, и в Node 20. */
export function newSalt(): number {
  const buf = new Uint32Array(1);
  do { globalThis.crypto.getRandomValues(buf); } while (buf[0] === 0);
  return buf[0]!;
}

/**
 * Сессия с солью — зовётся ПЕРЕД `answerScene`. Существующая соль сохраняется;
 * новая действует со СЛЕДУЮЩЕЙ сцены: текущая уже на экране и не должна поменяться.
 */
export function withSalt(s: StageSession): StageSession {
  return s.salt !== undefined ? s : { ...s, salt: newSalt(), saltFrom: s.attempts + 1 };
}

/**
 * Состояние попытки под-эпизода ИЗ ПРОГРЕССА — точка, из которой под-эпизод
 * стартует после ремаунта (F5, переход на соседний этап, смена кейса).
 * Записи нет → чистая сессия, то есть прежнее поведение для старых записей.
 */
export function stageSession(progress: CapProgress, stageId: string): StageSession {
  return sanitizeSession(progress.sessions?.[stageId]);
}

/** Итог попытки: верно → серия +1, неверно → серия обнулена. Сцена сгорает всегда. */
export function answerScene(s: StageSession, correct: boolean): StageSession {
  if (s.passed) return s; // сданный этап переигрывается кнопкой, а не молча
  const streak = correct ? s.streak + 1 : 0;
  // соль едет дальше: иначе после первого ответа сцены снова стали бы общими
  return { ...s, attempts: s.attempts + 1, streak, passed: streak >= STAGE_STREAK };
}

/**
 * Сид сцены №n. Детерминирован (прогон воспроизводим), но у каждой попытки СВОЙ,
 * и соседние сцены не соседи в RNG: мультипликативное смешивание, а не base+n.
 * Сцена 0 — исходный сид этапа: калибровка кейса остаётся той, что замерена.
 */
/** Сид сцены ученика: соль подмешивается в базу, дальше — обычный `sceneSeed`. */
export function playerSceneSeed(base: number, scene: number, ses: Pick<StageSession, 'salt' | 'saltFrom'>): number {
  const { salt, saltFrom } = ses;
  if (salt === undefined || saltFrom === undefined || scene < saltFrom) return sceneSeed(base, scene);
  const salted = (Math.imul(base ^ salt, 2_246_822_519) >>> 0) % 2_147_483_647;
  return sceneSeed(salted === 0 ? 1 : salted, scene);
}

/**
 * Номер сцены для механик, где сцена выбирается ПО КРУГУ из списка (расстановки
 * клиники, шоки защиты), а не генерируется сидом. Соль ученика сдвигает круг:
 * без сдвига порядок вариантов одинаков у всех, и «на попытке N — ответ X»
 * передаётся шпаргалкой (ревью 17.09). Сцены до `saltFrom` не сдвигаются.
 *
 * ⚠ Что сдвиг НЕ лечит: круг короткий и стабильный, поэтому внутри своего этапа
 * ученик может выучить его за один оборот. Он ломает ПЕРЕДАЧУ ответа между
 * людьми, а не заучивание собственного круга.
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

// ── фидбек под-эпизода (ревью MED: провал НЕ раскрывает истину) ───────────────
// Старый код печатал истину («Врала: X», «Узкое место: Y») и при провале —
// пересдача после remount на фикс. сиде = гарантированный PASS по подсказке.
export const STAGE_FAIL_FEEDBACK =
  '❌ Неверно. Пересмотри данные сводки/лога и попробуй ещё раз — полный разбор откроется после успешной сдачи этапа.';

/**
 * Строка после ответа: этап сдан → полный разбор (с истиной); верный ответ, но
 * серия не добрана → «верно» БЕЗ истины; неверный → нейтральная строка БЕЗ истины.
 *
 * 🔴 Проверка 17.09 (живой Chrome): функция знала только «сдан / не сдан», и
 * ВЕРНЫЙ ответ, открывший серию (1 из 2), печатал «❌ Неверно». Ученик, ответивший
 * правильно, получал сигнал, что ошибся, — и шёл перебирать. Верность последнего
 * ответа видна по серии: неверный её обнуляет (`answerScene`).
 */
export function stageFeedback(ses: Pick<StageSession, 'passed' | 'streak'>, debrief: string): string {
  if (ses.passed) return debrief;
  if (ses.streak > 0) return `✅ Верно — серия ${ses.streak} из ${STAGE_STREAK}. Следующая сцена — на новых данных; разбор откроется после сдачи этапа.`;
  return STAGE_FAIL_FEEDBACK;
}

// ── resume (ревью LOW: точка входа считалась по прогрессу CASES[0]) ───────────
/** Индекс под-эпизода для точки входа: текущий, зажатый в границы кейса. */
export function resumeStage(progress: CapProgress, stages: CapStageDef[] = CAPSTONE_STAGES): number {
  return Math.max(0, Math.min(progress.current, stages.length - 1));
}

/** Guard для localStorage 'capstone.caseIdx': мусор/вне диапазона → 0. */
export function sanitizeCaseIdx(raw: string | null | undefined, caseCount: number): number {
  const n = raw == null || raw.trim() === '' ? NaN : Number(raw);
  return Number.isInteger(n) && n >= 0 && n < caseCount ? n : 0;
}
