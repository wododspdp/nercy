/**
 * Челленджи конструктора (Ф20): фиксированный спрос + цены + SLO + бюджет,
 * игрок собирает сеть из свободных примитивов конструктора. Вердикт — ТОЛЬКО
 * DES (@ops/core): R=hiddenSeeds скрытых репликаций с λ-джиттером (реюз
 * семантики HIDDEN из logic/profiles.ts), сиды детерминированы и НЕ совпадают
 * с обычным прогоном конструктора — подогнать сеть под сиды нельзя.
 *
 * Анти-гейминг (урок «ranking gameable» / «оракул в тесте»):
 *  - λ/cv источника залочены челленджем; вердикт считается от demand челленджа,
 *    а НЕ от source сети (подмена λ в сети не помогает);
 *  - serviceMean/serviceCv станций обязаны совпадать с «ролями техпроцесса»
 *    из легенды — иначе SLO геймится через serviceMean→0;
 *  - каждая роль обязана быть покрыта потоком (Σ visit ratios роли ≥ 1) —
 *    этап техпроцесса нельзя выкинуть или обойти в 0.001% потока;
 *  - rework-физика легенды (возврат брака) добавляется ДВИЖКОМ при сдаче —
 *    игрок петлю не строит, но λ_eff растёт и мощность обязана иметь запас.
 */
import { simulate, hashSeed, type RunResult } from '@ops/core';
import {
  toNetworkCfg, validateSandbox, sourceRoute, SANDBOX_SINK,
  type SandboxNet, type SandboxStation,
} from './sandbox.js';
import type { JournalEntry } from '../db.js';

/* ───────────────────────── Типы ───────────────────────── */

export interface ChallengeCosts {
  perStation: number;
  perServer: number;
  perBufferSlot: number;
}

/** «Роль» техпроцесса из легенды: станция обязана точно совпадать по (mean, cv). */
export interface ChallengeRole {
  label: string;
  mean: number;
  cv: number;
}

export interface SandboxChallenge {
  id: string;
  title: string;
  /** легенда ≤6 строк ('\n'-разделитель) — рендерится игроку целиком */
  narrative: string;
  /** ФИКСИРОВАН — игрок НЕ меняет источник (UI лочит, вердикт форсит) */
  demand: { lambda: number; cv: number };
  costs: ChallengeCosts;
  sloP95: number;
  /** доля скрытых репликаций с leadP95 ≤ sloP95 для сдачи (0.9) */
  passRate: number;
  budget: number;
  /** число скрытых репликаций (100) */
  hiddenSeeds: number;
  /** λ-джиттер по репликациям (±10%) */
  lambdaJitter: number;
  hint?: string;
  /** тег принципа для журнала/профиля */
  principleTag: string;
  /** роли техпроцесса: каждая станция сети обязана совпадать с одной из них */
  roles: ChallengeRole[];
  /**
   * Физика брака из легенды: при сдаче КАЖДОЕ ребро в SINK делится движком:
   * (1−reworkP) → SINK, reworkP → возврат в ту же станцию (доработка).
   * Игрок петлю не строит — но λ_eff растёт в 1/(1−reworkP) раз.
   */
  reworkP?: number;
  /** стартовая сеть челленджа (роль-совместимая; заведомо проваливает вердикт) */
  start: SandboxNet;
  /**
   * П2.1: исполнителей на станции — не больше (правило задачи, не движка). По умолчанию 16: задачи придуманы при
   * потолке 16, и «даже 16 не спасают» — их суть; без правила c2 решался бы одной станцией на 28 человек.
   */
  maxServers?: number;
}

export interface ChallengeVerdict {
  passed: boolean;
  /** доля реплик с leadP95 ≤ sloP95 */
  passRate: number;
  repsOk: number;
  R: number;
  cost: number;
  withinBudget: boolean;
  sloOk: boolean;
}

/* ───────────────────────── Константы прогона ───────────────────────── */

/**
 * Сид скрытого прогона челленджа: детерминирован, НЕ равен ни дефолтному сиду
 * конструктора (42, к тому же редактируемому), ни HIDDEN тренажёра (8 675 309) —
 * обычный прогон не раскрывает оценочные реплики.
 */
export const CHALLENGE_SEED = 73_939_133;
/** П2.1: потолок исполнителей в задачах по умолчанию (движок держит до 1000). */
export const CHALLENGE_MAX_SERVERS = 16;

/**
 * Окно прогона челленджа.
 *
 * 🔴 КОММЕНТАРИЙ БЫЛ ЛОЖНЫМ (найдено ревью 15.09, второй круг). Здесь стояло
 * «семантика HIDDEN», и это было верно ровно до тех пор, пока HIDDEN не перевели
 * на длинное окно (2 000/32 000): с тех пор сдача челленджа и сдача тренажёра
 * считаются на РАЗНЫХ окнах, а строка продолжала обещать одинаковые.
 * Окно оставлено коротким СОЗНАТЕЛЬНО: челлендж калиброван на нём (пороги его
 * задач замерены здесь), и менять его — отдельная работа с перекалибровкой, а
 * не строчка. Но расхождение теперь названо, а не спрятано за словом «семантика».
 */
export const CHALLENGE_RUN = { warmup: 1_000, horizon: 8_000 } as const;

/**
 * Потолок событий сдачи (R=100): выше SANDBOX_EVENT_BUDGET, потому что сдача
 * чанкуется по репликации (~λ·horizon·(1+Σv) ≈ десятки тысяч событий на чанк —
 * вкладка дышит), но общий предел всё равно нужен против минутных прогонов.
 */
export const CHALLENGE_EVENT_BUDGET = 4_000_000;

/* ───────────────────────── Стоимость сети ───────────────────────── */

/**
 * Стоимость сети: Σ станций·perStation + Σ servers·perServer +
 * Σ inputCap·perBufferSlot. Бесконечный буфер (inputCap=undefined) цены НЕ имеет
 * (конвенция задачи: ∞ cap = 0 буфер-цены).
 */
export function networkCost(net: SandboxNet, costs: ChallengeCosts): number {
  let total = 0;
  for (const st of net.stations) {
    total += costs.perStation + st.servers * costs.perServer + (st.inputCap ?? 0) * costs.perBufferSlot;
  }
  return total;
}

/* ───────────────────────── Челлендж-валидация ───────────────────────── */

const EPS = 1e-9;
/** ребро «есть» для обхода графа (как P_MIN в sandbox.ts) */
const P_MIN_EDGE = 1e-12;

function roleOf(ch: SandboxChallenge, st: SandboxStation): ChallengeRole | undefined {
  return ch.roles.find((r) => Math.abs(r.mean - st.serviceMean) < EPS && Math.abs(r.cv - st.serviceCv) < EPS);
}

/**
 * Достижим ли SINK от входа источника, если станции из blocked непроходимы.
 * Взлом-аудит-2: покрытие роли — ГРАФОВЫЙ критерий «каждый путь SRC→SINK
 * проходит через станцию роли», т.е. удаление станций роли обязано отрезать
 * SINK. Прежний критерий (Σ visitRatios роли ≥ 0.999) геймился self-петлёй:
 * SORT→{PROC .5, SINK .5}, PROC→{PROC .5, SINK .5} даёт v(PROC)=1.0 при том,
 * что 50% заявок идут в SINK мимо «Обработки».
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
 * Ошибки соответствия сети челленджу (пусто — можно сдавать). Структурную
 * валидность (Σprob, достижимость…) проверяет validateSandbox — здесь только
 * челлендж-специфика. Все требования рендерятся игроку в UI.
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
  // покрытие ролей: графовый критерий (см. sinkReachableAvoiding); Σ visitRatios
  // больше НЕ критерий покрытия (self-петля надувала v, взлом-аудит-2)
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

/* ───────────────────────── Физика rework ───────────────────────── */

/**
 * Инъекция физики брака (легенда): каждое ребро → SINK с prob p заменяется на
 * {SINK: p·(1−rw)} + {та же станция: p·rw}. Чистая функция (вход не мутируется);
 * Σprob станции сохраняется. reworkP не задан → та же сеть (тот же объект).
 */
export function applyChallengePhysics(net: SandboxNet, ch: SandboxChallenge): SandboxNet {
  const rw = ch.reworkP ?? 0;
  if (rw <= 0) return net;
  /*
   * 🔴 BLOCKER Ф54-cls (найдено независимым ревью): функция возвращала ТОЛЬКО
   * `{source, stations}` и пересобирала рёбра как `{to, prob}`. Значит сдача
   * челленджа считалась по сети, которой игрок не строил: терялись `classes`,
   * `retry`, а вместе с ними `forks`/`joins`/`transits`/`resources`/`rules`.
   * Замер ревьюера на `c3-rework-margin` (тот же сид, единственное отличие —
   * дожившие классы): FAST served 3283 против 1591, ρ 0.228 против 0.111,
   * p95 2.941 против 3.181 — а вердикт выставляется именно по p95.
   *
   * Теперь копируется ВСЯ сеть, а меняются ровно рёбра станций. Ключ слияния —
   * пара (цель, кому открыто): у «для срочных» и «для обычных» разные маршруты,
   * складывать их в одно ребро нельзя.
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
          // возврат на доработку доступен тем же, кому было доступно ребро
          add(st.id, e.prob * rw, e.classes);
        } else {
          add(e.to, e.prob, e.classes);
        }
      }
      return { ...st, out: [...acc.values()] };
    }),
  };
}

/* ───────────────────────── Скрытый прогон ───────────────────────── */

/** Детерминированный λ-множитель реплики r ∈ [1−j, 1+j] (семантика simulate-task). */
export function challengeJitterFactor(r: number, jitter: number): number {
  const frac = hashSeed(CHALLENGE_SEED, 'jitter', r) / 4294967296;
  return 1 + jitter * (2 * frac - 1);
}

/**
 * Одна скрытая репликация: физика rework + λ из demand ЧЕЛЛЕНДЖА (не из сети —
 * подмена source не геймится) с джиттером. Сидирование — как replicate:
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
 * Закон сохранения потока (взлом-аудит-1, ДРОП-ЧИТ): минимальная доля спроса,
 * которую реплика обязана ВЫПУСТИТЬ в SINK, чтобы засчитаться. inputCap=0
 * молча ронял заявки у входа (потерянные не попадают в leadTimes → p95 у
 * «выживших» крошечный), и все 4 челленджа сдавались обрезанием потока:
 * c1 passRate=1.00 при 45% потерь, c2 — при 52%, c3 — 49%, c4 — 46% (R=100).
 * Калибровка порога на честных решениях (R=100): min TH/λ_r = 0.9695 (c2),
 * max dropped = 0 → 0.93 не душит честных (запас ~4 п.п.), а читы дают
 * TH/λ_r ≈ 0.48–0.59 — глубоко под порогом.
 */
export const CHALLENGE_TH_MIN = 0.93;

/**
 * Засчитывается ли реплика r: SLO по p95 И dropped=0 И throughput ≥
 * CHALLENGE_TH_MIN·λ_r (λ_r — спрос ЭТОЙ реплики с её джиттером).
 */
export function challengeRepOk(rep: RunResult, ch: SandboxChallenge, r: number): boolean {
  const lambdaR = ch.demand.lambda * challengeJitterFactor(r, ch.lambdaJitter);
  return rep.leadP95 <= ch.sloP95 && rep.dropped === 0 && rep.throughput >= CHALLENGE_TH_MIN * lambdaR;
}

/**
 * Вердикт из готовых реплик: passRate ≥ ch.passRate И cost ≤ budget.
 * Реплика засчитывается ТОЛЬКО без потерь заявок (challengeRepOk) — реплики
 * идут в порядке r=0..R−1 (индекс = номер реплики для λ-джиттера).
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
 * Синхронная оценка (тесты/сверка): R по умолчанию = hiddenSeeds; в тестах
 * можно снизить (сиды 0..R−1 — префикс полного прогона, не другая выборка).
 */
export function evaluateChallenge(net: SandboxNet, ch: SandboxChallenge, opts?: { R?: number }): ChallengeVerdict {
  const R = opts?.R ?? ch.hiddenSeeds;
  const reps: RunResult[] = [];
  for (let r = 0; r < R; r++) reps.push(challengeRep(net, ch, r));
  return challengeVerdictFromReps(net, ch, reps);
}

/* ───────────────────────── Журнал ───────────────────────── */

/** Запись журнала о сдаче (паттерн recordPool из store.ts). Пишется через
 *  upsertJournalByTaskId (как капстоун): пересдачи НЕ плодят записи (взлом-аудит-6). */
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
    // диагноза в челлендже НЕТ: v.passed сюда писать нельзя — искажал бы
    // профиль диагностики (взлом-аудит-6); нейтральное true, как в капстоуне
    diagnosisCorrect: true,
    ts,
    mode: 'sandbox-challenge',
  };
}

/* ───────────────────────── Стартовая сеть ───────────────────────── */

/** Глубокая копия стартовой сети челленджа с форс-источником из demand. */
export function challengeStartNet(ch: SandboxChallenge): SandboxNet {
  return {
    source: { lambda: ch.demand.lambda, cv: ch.demand.cv, ...(ch.start.source.route !== undefined ? { route: ch.start.source.route } : {}) },
    stations: ch.start.stations.map((s) => ({ ...s, out: s.out.map((e) => ({ ...e })) })),
  };
}

/* ───────────────────────── CURATED-челленджи ───────────────────────── */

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

/** Инвариант данных (для тестов): стартовая сеть структурно валидна и роль-совместима. */
export function challengeDataIssues(ch: SandboxChallenge): string[] {
  const net = challengeStartNet(ch);
  return [
    ...validateSandbox(net).filter((i) => i.severity === 'error').map((i) => i.text),
    ...challengeIssues(net, ch),
  ];
}
