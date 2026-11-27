/**
 * Ф16+ — ВТОРОЙ curated-кейс капстоуна: «Клиника: приёмный поток».
 * Домен — сервисная операционка (не логистика): пуловые ресурсы (посты/ставки),
 * вероятностные маршруты (осмотр → {палата | выписка}), rework-петля (повторный
 * осмотр), сезонность эпид-волны. Числа НЕ копипаст первого кейса: другая λ (1.15),
 * другая структура (петля + сплит вместо линейной цепочки), другая ловушка
 * (дешёвый аутсорс с потолком ставок вместо «без ловушки»).
 * Истина ВЕЗДЕ — движок (DES @ops/core, солвер, analytic); LLM не считает.
 * Все константы откалиброваны реальными прогонами движка (см. capstone-clinic.test.ts):
 *   design-p95: {1,1,1}≈20625, {1,3,1}≈1546, {2,2,1}≈24.8, {2,3,1}≈13.6 → SLO 16;
 *   forensics: delayContribution OSMOTR≈59550 ≫ WARD≈11897 (жалобы на палаты — ложь);
 *   m5: needed=[5,6,9,6] при SLO 1.8 → потолок аутсорса 8 < 9 (пик) — ловушка.
 */
import { replicate, acrossReps, type NetworkCfg } from '@ops/core';
import type { M3Task } from './m3.js';
import type { M5Task } from './m5.js';
import type { FTask } from './f-mode.js';
import type { CapStageDef, CapShock } from './capstone.js';

export const CLINIC_ID = 'clinic';

export const CLINIC_STAGES: CapStageDef[] = [
  { id: 'cl1-forensics', kind: 'forensics', title: '1 · Неделя в цифрах', mLevel: 2, est: '~20 мин',
    brief: 'Сводка недели приёмного отделения: принято, средний сервис, ставки по постам. Все жалуются, что «мест в палатах нет» — найди узкое место ПО ДАННЫМ (закон утилизации: ρ=λ·τ/c), а не по жалобам.' },
  { id: 'cl2-m3', kind: 'm3', title: '2 · Модель потока', mLevel: 3, est: '~40 мин',
    brief: 'По логу восстанови модель потока: триаж → осмотр → {палата | выписка}, часть — на повторный осмотр (петля). Поставь ставки по постам так, чтобы держать SLO p95. Проверка — на ИСТИННОЙ сети (скрыта).' },
  { id: 'cl3-forecast', kind: 'forecast', title: '3 · Эпид-волна', mLevel: 4, est: '~30 мин',
    brief: 'Спрогнозируй обращения на неделю (точка + интервал). СЭС анонсировала эпид-волну — наивный сезонный бейслайн её не знает, а ты знаешь. Побей его по pinball.' },
  { id: 'cl4-m5', kind: 'm5', title: '4 · Найм медсестёр', mLevel: 5, est: '~60 мин',
    brief: 'Многоэтапный план найма под эпид-волну: обучение даёт мощность с лагом. На старте — необратимый выбор: свой штат или дешёвый аутсорс с потолком ставок. Посчитай пик, прежде чем подписывать договор.' },
  { id: 'cl5-defense', kind: 'defense', title: '5 · Защита плана', mLevel: 5, est: '~30 мин', seed: 31337,
    brief: 'Ревью: в расчётной ведомости аналитика один шаг сломан — найди его. Затем — устоит ли твой план найма, если пик эпид-волны окажется на 30% выше прогноза.' },
];

// ── истинная сеть клиники (движок держит; игрок видит только лог/сводку) ──────
const EXP = (mean: number) => ({ kind: 'exponential' as const, mean });

/** Приёмный поток: триаж → осмотр → {палата 28% | повторный осмотр 12% | выписка 60%}.
 *  Rework-петля раздувает λ осмотра до 1.15/0.88≈1.31 (μ=1/1.35 → нужно 3 поста);
 *  триаж быстрый (τ=0.9), но видит ВЕСЬ поток → при 1 посте ρ>1 (нужно 2);
 *  палата — самый долгий сервис (τ=1.8), но туда доходит лишь ~32% → 1 пост держит.
 *  Так «жалобы на палаты» — ложь, а узкое место — осмотр. */
function clinicNet(triage: number, osmotr: number, ward: number): NetworkCfg {
  return {
    nodes: [
      { id: 'SRC', kind: 'source', interarrival: EXP(1 / 1.15), route: 'TRIAGE' },
      { id: 'TRIAGE', kind: 'station', servers: triage, service: EXP(0.9), out: [{ to: 'OSMOTR', prob: 1 }] },
      { id: 'OSMOTR', kind: 'station', servers: osmotr, service: EXP(1.35), out: [
        { to: 'WARD', prob: 0.28 }, { to: 'OSMOTR', prob: 0.12 }, { to: 'SINK', prob: 0.6 },
      ] },
      { id: 'WARD', kind: 'station', servers: ward, service: EXP(1.8), out: [{ to: 'SINK', prob: 1 }] },
      { id: 'SINK', kind: 'sink' },
    ],
  };
}

/** Истинная сеть для m3-этапа (серверы 1/1/1 — решение игрока их переопределяет). */
export const CLINIC_TRUE_NET: NetworkCfg = clinicNet(1, 1, 1);
/** Сеть «как была неделя» для forensics-этапа (текущая расстановка ставок 2/2/1). */
export const CLINIC_WEEK_NET: NetworkCfg = clinicNet(2, 2, 1);

// ── 1. forensics: сводка недели → узкое место по данным ───────────────────────
export interface ClinicWeekRow {
  id: string;
  /** ставок на посту (наблюдаемо) */
  servers: number;
  /** принято пациентов за окно (наблюдаемо) */
  served: number;
  /** наблюдённый средний сервис τ̂ (из busy-времени) */
  meanServiceHat: number;
}
export interface ClinicWeek {
  windowLen: number;
  /** наблюдённый выпуск системы (пациентов/ед.времени) */
  throughputHat: number;
  rows: ClinicWeekRow[];
  /** ИСТИНА движка (скрыта до сдачи): пост с max суммарным ожиданием (delayContribution) */
  bottleneck: string;
}

const WEEK_OPTS = { seed: 424_242, R: 10, warmup: 500, horizon: 10_500 } as const;

/**
 * РАССТАНОВКИ СТАВОК, КОТОРЫМИ СМЕНЯЮТСЯ СЦЕНЫ ЭТАПА (ревью 15.09).
 *
 * У этапа три варианта ответа, сцена была ОДНА и вшитая — перебор закрывал его
 * за ≤3 клика. Здесь каждая попытка берёт СВОЮ расстановку, и узкое место в них
 * РАЗНОЕ: заучить «это всегда осмотр» нельзя, надо считать ρ по показанным
 * строкам. Замерено DES (R=10, warmup 500, horizon 10 500, сид 424 242) —
 * узкое место по max delayContribution и argmax ρ̂ по ПОКАЗАННЫМ строкам
 * совпадают во всех шести (см. capstone-clinic.test.ts):
 *   [2,2,1] → OSMOTR (delay 59 550 против WARD 11 897) — исходная сцена кейса;
 *   [1,3,1] → TRIAGE (1 843 281: один пост на весь поток, ρ̂=0.998);
 *   [2,3,1] → WARD   (12 073 против OSMOTR 4 781 — «жалобы» вдруг правда);
 *   [3,2,1] → OSMOTR (59 660);
 *   [3,3,1] → WARD   (12 077);
 *   [1,2,2] → TRIAGE (1 843 281).
 * Ответы по кругу: OSMOTR, TRIAGE, WARD, OSMOTR, WARD, TRIAGE — ни один не
 * повторяется на соседних сценах достаточно, чтобы «тыкать одно и то же».
 */
export const CLINIC_WEEK_VARIANTS: ReadonlyArray<readonly [number, number, number]> = [
  [2, 2, 1], [1, 3, 1], [2, 3, 1], [3, 2, 1], [3, 3, 1], [1, 2, 2],
] as const;

/** Сеть недели для сцены №variant (по кругу). Сцена 0 — исходная 2/2/1. */
export function clinicWeekNet(variant = 0): NetworkCfg {
  const n = CLINIC_WEEK_VARIANTS.length;
  const [t, o, w] = CLINIC_WEEK_VARIANTS[((variant % n) + n) % n]!;
  return clinicNet(t, o, w);
}

/** Неделя приёмного отделения: DES на расстановке сцены; истина = движок
 *  (max delayContribution). Детерминировано: сцена ⇒ расстановка ⇒ числа. */
export function generateClinicWeek(variant = 0): ClinicWeek {
  const net = clinicWeekNet(variant);
  const rs = replicate(net, WEEK_OPTS);
  const windowLen = WEEK_OPTS.horizon - WEEK_OPTS.warmup;
  const stationIds = net.nodes.filter((n) => n.kind === 'station').map((n) => n.id);
  const rows: ClinicWeekRow[] = [];
  let bottleneck = stationIds[0]!;
  let maxDelay = -Infinity;
  for (const id of stationIds) {
    const cfg = net.nodes.find((n) => n.id === id);
    const servers = cfg && cfg.kind === 'station' ? cfg.servers : 1;
    const served = acrossReps(rs, (r) => r.stations.find((s) => s.id === id)?.served ?? 0).mean;
    const rho = acrossReps(rs, (r) => r.stations.find((s) => s.id === id)?.rho ?? 0).mean;
    const delay = acrossReps(rs, (r) => r.stations.find((s) => s.id === id)?.delayContribution ?? 0).mean;
    // τ̂ из наблюдаемого busy-времени: rho·c·T / served (не из скрытого cfg)
    const meanServiceHat = served > 0 ? (rho * servers * windowLen) / served : 0;
    rows.push({ id, servers, served: Math.round(served), meanServiceHat });
    if (delay > maxDelay) { maxDelay = delay; bottleneck = id; }
  }
  const throughputHat = acrossReps(rs, (r) => r.throughput).mean;
  return { windowLen, throughputHat, rows, bottleneck };
}

/** Тривиальный путь «самый долгий сервис = узкое место» (для теста FAIL — это WARD). */
export function naiveLongestService(week: ClinicWeek): string {
  return week.rows.reduce((a, b) => (b.meanServiceHat > a.meanServiceHat ? b : a)).id;
}

/** Достижимый путь игрока: ρ̂ = served·τ̂/(c·T) из ПОКАЗАННЫХ строк → argmax. */
export function rhoHatFromWeek(week: ClinicWeek): Array<{ id: string; rhoHat: number }> {
  return week.rows.map((r) => ({ id: r.id, rhoHat: (r.served * r.meanServiceHat) / (r.servers * week.windowLen) }));
}

export interface ClinicForensicsVerdict { correct: boolean; bottleneck: string; picked: string; }
export function gradeClinicForensics(week: ClinicWeek, picked: string): ClinicForensicsVerdict {
  return { correct: picked === week.bottleneck, bottleneck: week.bottleneck, picked };
}

// ── 2. m3: восстановить модель потока по логу ────────────────────────────────
/**
 * СЦЕНЫ ЭТАПА (ревью 15.09, второй круг). Тот же лечебный приём, что у соседей:
 * попытка сжигает сцену, а сцена — это ДРУГИЕ ДАННЫЕ (средний сервис постов),
 * поэтому правильная расстановка ставок гуляет. Бюджет 6 ставок закрывает второй
 * лаз: без него «всем по девять» держало SLO без единого расчёта.
 * Замер (scoreM3Design, R=40, сид 8 675 309, λ=1.15, SLO 16), три расстановки
 * бюджета 6 — на каждой сцене проходит РОВНО ОДНА, и это разные:
 *   [0.9 / 1.35 / 1.8] {2,3,1}=13.56✅ {3,2,1}=24.47 {2,2,2}=22.02
 *   [1.6 / 0.9  / 1.8] {2,3,1}=33.58  {3,2,1}=14.23✅ {2,2,2}=31.91
 *   [0.9 / 0.9  / 3.0] {2,3,1}=3 791  {3,2,1}=3 791  {2,2,2}=11.21✅
 * ⚠ ЧЕГО ЭТОТ ЗАМЕР НЕ ДОКАЗЫВАЕТ: минимальность бюджета 6 перебрана не по всем
 * двадцати расстановкам ≤6 (у трёх постов их втрое больше, чем у коридора) —
 * заперты только три ротируемых ответа. Для коридора перебор ПОЛНЫЙ.
 */
export const CLINIC_M3_SCENES = [
  { service: { TRIAGE: 0.9, OSMOTR: 1.35, WARD: 1.8 }, maxServers: 6 },
  { service: { TRIAGE: 1.6, OSMOTR: 0.9, WARD: 1.8 }, maxServers: 6 },
  { service: { TRIAGE: 0.9, OSMOTR: 0.9, WARD: 3.0 }, maxServers: 6 },
] as const;

/** Правильная расстановка по сценам (замер выше) — для замков и бота. */
export const CLINIC_M3_ANSWERS: ReadonlyArray<Record<string, number>> = [
  { TRIAGE: 2, OSMOTR: 3, WARD: 1 },
  { TRIAGE: 3, OSMOTR: 2, WARD: 1 },
  { TRIAGE: 2, OSMOTR: 2, WARD: 2 },
];

export const CLINIC_M3_TASK: M3Task = {
  id: 'cl-m3-clinic',
  maxServers: CLINIC_M3_SCENES[0].maxServers,
  scenes: CLINIC_M3_SCENES,
  title: 'Клиника: модель потока по логу',
  narrative: 'Лог наблюдений по трём постам: триаж (TRIAGE) → осмотр (OSMOTR) → далее часть в палату (WARD), часть на выписку; часть пациентов после осмотра отправляют на ПОВТОРНЫЙ осмотр (петля — смотри доли маршрутов в логе).\nЛегенда грязная: «мест в палатах вечно нет — узкое место палаты» — проверь по числам: кто реально захлёбывается, если учесть, что петля раздувает поток на осмотр?',
  lambda: 1.15,
  demandCv: 1,
  slo: 16,
  trueNet: CLINIC_TRUE_NET,
  redHerring: 'Жалобы «узкое место — палаты»: у палаты самый долгий сервис (τ=1.8), но туда доходит лишь ~32% потока — 1 поста хватает. Узкое место — осмотр (rework-петля раздувает его λ до ~1.31).',
};

// ── 3. forecast: эпид-волна против наивного бейслайна ────────────────────────
export const CLINIC_F_TASK: FTask = {
  id: 'cl-f-clinic',
  title: 'Клиника: обращения под эпид-волной',
  narrative: 'Обращения в приёмное: недельный профиль (выходные ВЫШЕ будней) + лёгкий рост.\nСЭС АНОНСИРОВАЛА эпид-волну: пик +50 обращений на 2-й день горизонта, хвост +30 на 3-й.\nСезонный наивный бейслайн волну НЕ знает — а ты знаешь. Учти надбавки (точка) и держи разумный интервал → побьёшь бейслайн по pinball.',
  spec: {
    kind: 'spec', trend: { base: 55, slope: 0.15 },
    seasonal: { weekly: [1.05, 1.0, 0.95, 0.95, 1.0, 1.2, 1.25] },
    // trainLen=35 → горизонт idx 1 = 2-й день (at=36), idx 2 = 3-й день (at=37)
    spikes: [{ at: 36, magnitude: 50, label: 'пик эпид-волны' }, { at: 37, magnitude: 30, label: 'хвост волны' }],
    cv: 1,
  },
  trainLen: 35, horizon: 7, period: 7, seed: 7777,
};

// ── 4. m5: найм медсестёр с лагом + необратимая ловушка аутсорса ─────────────
/**
 * СЦЕНЫ ЭТАПА: профиль эпид-волны. Пик переезжает — переезжает и момент найма,
 * а ВМЕСТЕ С ПИКОМ переезжает и ответ на вопрос о технологии: замер солвера
 * (стоимости 196 / 108 / 108 / 208; нужная мощность на пике 9 / 8 / 8 / 9) —
 * на сценах 1 и 2 аутсорс с потолком 8 ловушкой быть перестаёт и становится
 * ВЫГОДНЫМ. «Всегда свой штат» на них выходит за бюджет: считать надо каждый раз.
 */
export const CLINIC_M5_SCENES: readonly (readonly number[])[] = [
  [5.5, 8.5, 12.5, 7.0],
  [5.0, 9.0, 12.0, 8.0],
  [6.0, 8.0, 11.5, 9.5],
  [6.5, 7.5, 10.5, 12.5],
];

export const CLINIC_M5_TASK: M5Task = {
  id: 'cl-m5-clinic',
  costSlack: 0.15,
  scenes: CLINIC_M5_SCENES,
  title: 'Клиника: найм медсестёр под эпид-волну',
  narrative: 'Эпид-волна: нагрузка растёт к пику на 3-м этапе, затем спад. Найм медсестры даёт мощность через 1 этап (обучение); увольнение — сразу.\nНА СТАРТЕ (необратимо): свой штат (дороже, потолок 14 ставок) ИЛИ аутсорс-агентство (дёшево, но по договору потолок 8 ставок).\nАутсорс тянет всё, КРОМЕ пика — посчитай нужную мощность на пике, прежде чем подписывать договор.',
  stages: [
    { lambda: 5.5, slo: 1.8 },
    { lambda: 8.5, slo: 1.8 },
    { lambda: 12.5, slo: 1.8 }, // пик: нужно 9 ставок > потолок аутсорса 8 → ловушка
    { lambda: 7.0, slo: 1.8 },
  ],
  serviceMean: 0.5,
  hireLag: 1,
  hireCost: 10,
  initialCapacity: 5,
  maxHirePerStage: 3,
  flex: { costPerStage: 6, maxCapacity: 14 },
  cheap: { costPerStage: 3, maxCapacity: 8 },
};

// ── 5. defense: hidden-шок (пик эпид-волны выше прогноза) ────────────────────
/**
 * 🔴 Шок клиники был ОДНОЙ вшитой парой (этап 2, ×1.3) на неизменной задаче —
 * булев ответ не менялся никогда. Теперь он ротируется вместе со сценой, и
 * исходы ЧЕРЕДУЮТСЯ (замер runTrajectory на плане солвера без шока):
 *   сцена 0 · λ=[5.5,8.5,12.5,7] · этап 3 ×1.3  → СОРВАН
 *   сцена 1 · λ=[5,9,12,8]       · этап 1 ×1.2  → УСТОЯЛ
 *   сцена 2 · λ=[6,8,11.5,9.5]   · этап 3 ×1.2  → СОРВАН
 *   сцена 3 · λ=[6.5,7.5,10.5,12.5] · этап 3 ×1.15 → УСТОЯЛ
 */
export const CLINIC_SHOCKS: readonly CapShock[] = [
  { stageIdx: 2, factor: 1.3 },
  { stageIdx: 0, factor: 1.2 },
  { stageIdx: 2, factor: 1.2 },
  { stageIdx: 2, factor: 1.15 },
];
