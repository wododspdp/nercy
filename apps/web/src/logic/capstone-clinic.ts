/**
 * The SECOND curated capstone case: "Clinic: admissions flow".
 * Domain — service operations (not logistics): pooled resources (posts/staff slots),
 * probabilistic routes (examination → {ward | discharge}), a rework loop (repeat
 * examination), epidemic-wave seasonality. The numbers are NOT a copy of the first case:
 * a different λ (1.15), a different structure (loop + split instead of a linear chain),
 * a different trap (cheap outsourcing with a staffing cap instead of "no trap").
 * The truth is ALWAYS the engine (DES @ops/core, solver, analytic); the LLM computes nothing.
 * All constants are calibrated with real engine runs (see capstone-clinic.test.ts):
 *   design-p95: {1,1,1}≈20625, {1,3,1}≈1546, {2,2,1}≈24.8, {2,3,1}≈13.6 → SLO 16;
 *   forensics: delayContribution OSMOTR≈59550 ≫ WARD≈11897 (the complaints about wards are false);
 *   m5: needed=[5,6,9,6] at SLO 1.8 → outsourcing cap 8 < 9 (peak) — the trap.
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

// ── the true clinic network (held by the engine; the player sees only the log/summary) ──────
const EXP = (mean: number) => ({ kind: 'exponential' as const, mean });

/** Admissions flow: triage → examination → {ward 28% | repeat examination 12% | discharge 60%}.
 *  The rework loop inflates the examination λ to 1.15/0.88≈1.31 (μ=1/1.35 → 3 posts needed);
 *  triage is fast (τ=0.9) but sees the WHOLE flow → with 1 post ρ>1 (2 needed);
 *  the ward has the longest service (τ=1.8), but only ~32% get there → 1 post copes.
 *  So "the complaints about wards" are false, and the bottleneck is the examination. */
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

/** The true network for the m3 stage (servers 1/1/1 — the player's decision overrides them). */
export const CLINIC_TRUE_NET: NetworkCfg = clinicNet(1, 1, 1);
/** The "week as it was" network for the forensics stage (current staffing 2/2/1). */
export const CLINIC_WEEK_NET: NetworkCfg = clinicNet(2, 2, 1);

// ── 1. forensics: weekly summary → the bottleneck from data ───────────────────────
export interface ClinicWeekRow {
  id: string;
  /** staff slots at the post (observable) */
  servers: number;
  /** patients admitted within the window (observable) */
  served: number;
  /** observed mean service τ̂ (from busy time) */
  meanServiceHat: number;
}
export interface ClinicWeek {
  windowLen: number;
  /** observed system throughput (patients per time unit) */
  throughputHat: number;
  rows: ClinicWeekRow[];
  /** ENGINE TRUTH (hidden until submission): the post with the max total wait (delayContribution) */
  bottleneck: string;
}

const WEEK_OPTS = { seed: 424_242, R: 10, warmup: 500, horizon: 10_500 } as const;

/**
 * STAFFING LAYOUTS THAT THE STAGE'S SCENES ROTATE THROUGH.
 *
 * The stage has three answer options; with ONE hard-coded scene, brute force
 * solved it in ≤3 clicks. Here every attempt gets ITS OWN layout, and the
 * bottleneck DIFFERS between them: "it is always the examination" cannot be
 * memorised; ρ has to be computed from the rows shown. Measured by DES (R=10,
 * warmup 500, horizon 10 500, seed 424 242) — the bottleneck by max
 * delayContribution and the argmax of ρ̂ over the SHOWN rows coincide in all
 * six (see capstone-clinic.test.ts):
 *   [2,2,1] → OSMOTR (delay 59 550 against WARD 11 897) — the original case scene;
 *   [1,3,1] → TRIAGE (1 843 281: one post for the whole flow, ρ̂=0.998);
 *   [2,3,1] → WARD   (12 073 against OSMOTR 4 781 — the "complaints" are suddenly true);
 *   [3,2,1] → OSMOTR (59 660);
 *   [3,3,1] → WARD   (12 077);
 *   [1,2,2] → TRIAGE (1 843 281).
 * Answers in rotation: OSMOTR, TRIAGE, WARD, OSMOTR, WARD, TRIAGE — none repeats
 * on adjacent scenes, so "click the same thing again" does not work.
 */
export const CLINIC_WEEK_VARIANTS: ReadonlyArray<readonly [number, number, number]> = [
  [2, 2, 1], [1, 3, 1], [2, 3, 1], [3, 2, 1], [3, 3, 1], [1, 2, 2],
] as const;

/** Weekly network for scene #variant (cyclic). Scene 0 is the original 2/2/1. */
export function clinicWeekNet(variant = 0): NetworkCfg {
  const n = CLINIC_WEEK_VARIANTS.length;
  const [t, o, w] = CLINIC_WEEK_VARIANTS[((variant % n) + n) % n]!;
  return clinicNet(t, o, w);
}

/** A week of the admissions department: DES on the scene's layout; truth = the engine
 *  (max delayContribution). Deterministic: scene ⇒ layout ⇒ numbers. */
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
    // τ̂ from observed busy time: rho·c·T / served (not from the hidden cfg)
    const meanServiceHat = served > 0 ? (rho * servers * windowLen) / served : 0;
    rows.push({ id, servers, served: Math.round(served), meanServiceHat });
    if (delay > maxDelay) { maxDelay = delay; bottleneck = id; }
  }
  const throughputHat = acrossReps(rs, (r) => r.throughput).mean;
  return { windowLen, throughputHat, rows, bottleneck };
}

/** The trivial path "longest service = bottleneck" (for the FAIL test — that is WARD). */
export function naiveLongestService(week: ClinicWeek): string {
  return week.rows.reduce((a, b) => (b.meanServiceHat > a.meanServiceHat ? b : a)).id;
}

/** The path available to the player: ρ̂ = served·τ̂/(c·T) from the SHOWN rows → argmax. */
export function rhoHatFromWeek(week: ClinicWeek): Array<{ id: string; rhoHat: number }> {
  return week.rows.map((r) => ({ id: r.id, rhoHat: (r.served * r.meanServiceHat) / (r.servers * week.windowLen) }));
}

export interface ClinicForensicsVerdict { correct: boolean; bottleneck: string; picked: string; }
export function gradeClinicForensics(week: ClinicWeek, picked: string): ClinicForensicsVerdict {
  return { correct: picked === week.bottleneck, bottleneck: week.bottleneck, picked };
}

// ── 2. m3: reconstruct the flow model from the log ────────────────────────────────
/**
 * STAGE SCENES. Same remedy as in the neighbouring stages: an attempt burns the
 * scene, and a scene means DIFFERENT DATA (mean service per post), so the right
 * staffing layout moves around. The budget of 6 slots closes a second loophole:
 * without it "nine for everyone" met the SLO without a single calculation.
 * Measured (scoreM3Design, R=40, seed 8 675 309, λ=1.15, SLO 16), three layouts
 * of budget 6 — on each scene EXACTLY ONE passes, and they differ:
 *   [0.9 / 1.35 / 1.8] {2,3,1}=13.56✅ {3,2,1}=24.47 {2,2,2}=22.02
 *   [1.6 / 0.9  / 1.8] {2,3,1}=33.58  {3,2,1}=14.23✅ {2,2,2}=31.91
 *   [0.9 / 0.9  / 3.0] {2,3,1}=3 791  {3,2,1}=3 791  {2,2,2}=11.21✅
 * ⚠ WHAT THIS MEASUREMENT DOES NOT PROVE: minimality of budget 6 was not checked
 * over all twenty layouts ≤6 (three posts have three times as many as the
 * corridor case) — only the three rotated answers are locked. For the corridor
 * case the enumeration is COMPLETE.
 */
export const CLINIC_M3_SCENES = [
  { service: { TRIAGE: 0.9, OSMOTR: 1.35, WARD: 1.8 }, maxServers: 6 },
  { service: { TRIAGE: 1.6, OSMOTR: 0.9, WARD: 1.8 }, maxServers: 6 },
  { service: { TRIAGE: 0.9, OSMOTR: 0.9, WARD: 3.0 }, maxServers: 6 },
] as const;

/** The correct layout per scene (measured above) — for tests and the bot. */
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

// ── 3. forecast: an epidemic wave against a naive baseline ────────────────────────
export const CLINIC_F_TASK: FTask = {
  id: 'cl-f-clinic',
  title: 'Клиника: обращения под эпид-волной',
  narrative: 'Обращения в приёмное: недельный профиль (выходные ВЫШЕ будней) + лёгкий рост.\nСЭС АНОНСИРОВАЛА эпид-волну: пик +50 обращений на 2-й день горизонта, хвост +30 на 3-й.\nСезонный наивный бейслайн волну НЕ знает — а ты знаешь. Учти надбавки (точка) и держи разумный интервал → побьёшь бейслайн по pinball.',
  spec: {
    kind: 'spec', trend: { base: 55, slope: 0.15 },
    seasonal: { weekly: [1.05, 1.0, 0.95, 0.95, 1.0, 1.2, 1.25] },
    // trainLen=35 → horizon idx 1 = day 2 (at=36), idx 2 = day 3 (at=37)
    spikes: [{ at: 36, magnitude: 50, label: 'пик эпид-волны' }, { at: 37, magnitude: 30, label: 'хвост волны' }],
    cv: 1,
  },
  trainLen: 35, horizon: 7, period: 7, seed: 7777,
};

// ── 4. m5: hiring nurses with a lag + the irreversible outsourcing trap ─────────────
/**
 * STAGE SCENES: the epidemic-wave profile. The peak moves — so does the hiring
 * moment, and TOGETHER WITH THE PEAK the answer to the technology question
 * moves: solver measurements (costs 196 / 108 / 108 / 208; capacity needed at
 * the peak 9 / 8 / 8 / 9) — on scenes 1 and 2 outsourcing with a cap of 8 stops
 * being a trap and becomes PROFITABLE. "Always in-house staff" goes over budget
 * there: it has to be computed every time.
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
    { lambda: 12.5, slo: 1.8 }, // peak: 9 slots needed > outsourcing cap 8 → the trap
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

// ── 5. defense: a hidden shock (the epidemic peak is above the forecast) ────────────────────
/**
 * 🔴 The clinic shock used to be ONE hard-coded pair (stage 2, ×1.3) on a fixed
 * task — the boolean answer never changed. Now it rotates with the scene, and
 * the outcomes ALTERNATE (measured with runTrajectory on the solver's no-shock plan):
 *   scene 0 · λ=[5.5,8.5,12.5,7] · stage 3 ×1.3  → FAILED
 *   scene 1 · λ=[5,9,12,8]       · stage 1 ×1.2  → HELD
 *   scene 2 · λ=[6,8,11.5,9.5]   · stage 3 ×1.2  → FAILED
 *   scene 3 · λ=[6.5,7.5,10.5,12.5] · stage 3 ×1.15 → HELD
 */
export const CLINIC_SHOCKS: readonly CapShock[] = [
  { stageIdx: 2, factor: 1.3 },
  { stageIdx: 0, factor: 1.2 },
  { stageIdx: 2, factor: 1.2 },
  { stageIdx: 2, factor: 1.15 },
];
