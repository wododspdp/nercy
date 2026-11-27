import { sample, mulberry32, hashSeed, replicate, acrossReps, type Dist, type NetworkCfg } from '@ops/core';
import { fitObservables, fitScore, type FitResult, type FitOpts } from '@ops/solver';
import { mean, estimateCv } from '@ops/analytic';

export type { FitResult } from '@ops/solver';

/**
 * M3 thin-slice (Ф10). Игрок видит грязную легенду + СЫРОЙ лог наблюдений (истинную
 * модель знает движок) и СТРОИТ модель из примитивов. Двухслойная проверка:
 *  - Fit: модель игрока воспроизводит наблюдаемые агрегаты истинной модели (fitScore);
 *  - Design: решение игрока держит hidden-прогон на ИСТИННОЙ модели.
 * Парсимония: лишние узлы против эталона штрафуются. Истину задаёт движок, не LLM.
 */

export interface M3Station { id: string; serviceMean: number; serviceCv: number; servers: number; }
export interface M3Edge { from: string; to: string; prob: number; }
export interface M3Model { stations: M3Station[]; edges: M3Edge[]; sourceRoute: string; }

/** Строит NetworkCfg из модели игрока (λ и CV прихода — из задачи). */
export function buildNetFromModel(model: M3Model, lambda: number, demandCv: number): NetworkCfg {
  const arr: Dist = demandCv === 1
    ? { kind: 'exponential', mean: 1 / lambda }
    : { kind: 'lognormal', mean: 1 / lambda, cv: demandCv };
  const nodes: NetworkCfg['nodes'] = [{ id: 'SRC', kind: 'source', interarrival: arr, route: model.sourceRoute }];
  for (const st of model.stations) {
    const svc: Dist = st.serviceCv === 1
      ? { kind: 'exponential', mean: st.serviceMean }
      : { kind: 'lognormal', mean: st.serviceMean, cv: st.serviceCv };
    const out = model.edges.filter((e) => e.from === st.id).map((e) => ({ to: e.to, prob: e.prob }));
    nodes.push({ id: st.id, kind: 'station', servers: Math.max(1, Math.round(st.servers)), service: svc, out });
  }
  nodes.push({ id: 'SINK', kind: 'sink' });
  return { nodes };
}

export interface M3StationLog {
  id: string;
  serviceSamples: number[];
  /** наблюдённые исходы маршрутизации: сколько из total ушло в каждый узел */
  routing: Array<{ to: string; count: number }>;
  total: number;
}
export interface M3Log {
  interarrivals: number[];
  stations: M3StationLog[];
}

function draw(d: Dist, n: number, rng: () => number): number[] {
  const xs: number[] = [];
  for (let i = 0; i < n; i++) xs.push(sample(d, rng));
  return xs;
}

/**
 * Генерит СЫРОЙ лог из истинной модели: межприходы + по каждой станции сэмплы сервиса
 * и наблюдённые счётчики маршрутизации (из true out-prob). Структуру движок держит;
 * наружу — только наблюдения (игрок инферит параметры/петли из них).
 */
export function generateM3Log(trueNet: NetworkCfg, lambda: number, demandCv: number, seed: number, n = 60): M3Log {
  const arr: Dist = demandCv === 1 ? { kind: 'exponential', mean: 1 / lambda } : { kind: 'lognormal', mean: 1 / lambda, cv: demandCv };
  const interarrivals = draw(arr, n, mulberry32(hashSeed(seed, 'arr')));
  const stations: M3StationLog[] = [];
  for (const node of trueNet.nodes) {
    if (node.kind !== 'station') continue;
    const st = node;
    const serviceSamples = draw(st.service, n, mulberry32(hashSeed(seed, 'svc', st.id)));
    // наблюдённая маршрутизация: n розыгрышей по out-prob
    const rng = mulberry32(hashSeed(seed, 'route', st.id));
    const counts = new Map<string, number>();
    const routeN = 120;
    for (let i = 0; i < routeN; i++) {
      let u = rng();
      let chosen = st.out[st.out.length - 1]!.to;
      for (const e of st.out) { if (u < e.prob) { chosen = e.to; break; } u -= e.prob; }
      counts.set(chosen, (counts.get(chosen) ?? 0) + 1);
    }
    stations.push({
      id: st.id, serviceSamples,
      routing: [...counts.entries()].map(([to, count]) => ({ to, count })),
      total: routeN,
    });
  }
  return { interarrivals, stations };
}

/** Оценки из лога (подсказка игроку): λ̂, и по станциям serviceMean̂/ĈV/доли маршрутов. */
export function logHints(log: M3Log): { lambdaHat: number; stations: Array<{ id: string; meanHat: number; cvHat: number; routing: Array<{ to: string; frac: number }> }> } {
  return {
    lambdaHat: 1 / mean(log.interarrivals),
    stations: log.stations.map((s) => ({
      id: s.id,
      meanHat: mean(s.serviceSamples),
      cvHat: estimateCv(s.serviceSamples),
      routing: s.routing.map((r) => ({ to: r.to, frac: r.count / s.total })),
    })),
  };
}

/**
 * СЦЕНА ЭТАПА M3 (ревью 15.09, второй круг).
 *
 * Сцена — это ДРУГИЕ ДАННЫЕ, а не другой сид: у станций свой средний сервис,
 * поэтому у каждой сцены СВОЙ правильный ответ (кому добавить пост). Смена
 * только сида прогона данные на экране не меняет и перебор не запирает.
 */
export interface M3Scene {
  /** средний сервис по id станций для этой сцены (переопределяет истинную сеть). */
  service: Record<string, number>;
  /** ЗАМЕРЕННЫЙ минимум суммарных постов, при котором сцена держит SLO. */
  maxServers: number;
}

export interface M3Task {
  id: string;
  title: string;
  narrative: string; // грязная легенда с ≥1 red herring
  lambda: number;
  demandCv: number;
  slo: number; // p95 lead time
  trueNet: NetworkCfg; // движок держит истину
  redHerring: string; // помечено для разбора
  /**
   * БЮДЖЕТ ПОСТОВ — без него этап сдавался БЕЗ СЧЁТА (ревью 15.09).
   * Серверы ничего не стоили, значит «поставить всем по девять» проходило SLO с
   * первого клика: скрытый грейдер был не оракулом перебора, а кнопкой «сдать».
   * Бюджет = замеренный минимум: держать SLO надо РОВНО нужным числом постов.
   * Не задан — проверка только по SLO (обычные M3-задачи вне капстоуна).
   */
  maxServers?: number;
  /** сцены этапа: каждая попытка берёт свою (см. m3SceneTask). */
  scenes?: readonly M3Scene[];
}

/** Сид hidden-прогона по умолчанию (на нём замерены пороги капстоуна). */
export const M3_DESIGN_SEED = 8_675_309;

/**
 * Задача сцены №n (по кругу). Переписывает средний сервис станций и бюджет.
 * Сцена 0 — исходная задача: калибровка кейса остаётся той, что замерена.
 * Нет списка сцен → задача возвращается как есть (обычные M3-задачи).
 */
export function m3SceneTask(task: M3Task, scene: number): M3Task {
  const scenes = task.scenes;
  if (!scenes || scenes.length === 0) return task;
  const n = scenes.length;
  const sc = scenes[((scene % n) + n) % n]!;
  const nodes = task.trueNet.nodes.map((node) => {
    if (node.kind !== 'station') return node;
    const mean = sc.service[node.id];
    if (mean === undefined) return node;
    return { ...node, service: { kind: 'exponential' as const, mean } };
  });
  return { ...task, trueNet: { nodes }, maxServers: sc.maxServers };
}

/** C(n, k) целыми: n и k тут однозначные (бюджет сцены и число станций). */
function choose(n: number, k: number): number {
  if (k < 0 || n < k) return 0;
  let r = 1;
  for (let i = 1; i <= k; i++) r = (r * (n - k + i)) / i;
  return Math.round(r);
}

/**
 * СКОЛЬКО РАССТАНОВОК ПОМЕЩАЕТСЯ В БЮДЖЕТ СЦЕНЫ — число, которое игрок обязан
 * видеть на экране.
 *
 * Коммит 34705cb убрал с экрана честную оговорку и заменил её утверждением
 * «перебором этап не сдаётся». Утверждение сильнее правды: обратная связь
 * «держит / не держит» — это по-прежнему ОРАКУЛ, и подбор ВОЗМОЖЕН, просто он
 * стоит сцены. Честно — назвать цену вслух: у каждой станции ≥1 пост, суммарно
 * ≤ budget, значит целочисленных векторов ровно C(budget, k), где k — число
 * станций. Для капстоуна C(4, 2) = 6 (пересчитано перебором в capstone.test.ts).
 * Бюджета нет → Infinity (обычные M3-задачи вне капстоуна).
 */
export function m3BudgetLayouts(task: M3Task): number {
  const k = trueStationIds(task).length;
  const budget = task.maxServers;
  if (budget === undefined || !Number.isFinite(budget) || k === 0) return Infinity;
  return choose(Math.floor(budget), k);
}

/** Сколько постов реально стои́т на сети после решения игрока (истина — станции сети). */
export function m3TotalServers(solution: Record<string, number>, task: M3Task): number {
  let total = 0;
  for (const node of task.trueNet.nodes) {
    if (node.kind !== 'station') continue;
    const s = solution[node.id];
    total += s === undefined ? node.servers : Math.max(1, Math.round(s));
  }
  return total;
}

const FIT_OPTS: FitOpts = { seed: 1001, R: 20, warmup: 3_000, horizon: 50_000 };

/** Fit-проверка модели игрока против истинной (движок). */
export function scoreM3Fit(model: M3Model, task: M3Task): FitResult {
  const truthObs = fitObservables(task.trueNet, { ...FIT_OPTS, seed: 777 });
  const net = buildNetFromModel(model, task.lambda, task.demandCv);
  return fitScore(net, truthObs, FIT_OPTS);
}

/**
 * Разбор M3 (Ф12 §5): НАЗВАТЬ структурное расхождение с эталоном (слитые узлы /
 * потерянная петля / лишний узел), а не только показать метрики.
 */
export function structuralHint(fit: FitResult, model: M3Model, task: M3Task): string {
  if (fit.fit) return 'структура согласуется с наблюдениями ✅';
  const truthN = trueStationIds(task).length;
  const modelN = model.stations.length;
  const hints: string[] = [];
  if (modelN < truthN) hints.push(`станций меньше эталона (${modelN}<${truthN}) — слитые/потерянные узлы`);
  if (modelN > truthN) hints.push(`станций больше эталона (${modelN}>${truthN}) — лишний узел (red herring? парсимония)`);
  const ct = fit.verdicts.find((v) => v.metric === 'ctP95');
  // CT-направление осмысленно ТОЛЬКО при совпадении числа станций (иначе первичный
  // диагноз — рассинхрон узлов, а CT-строка сбивала бы с толку, ревью LOW).
  if (ct && !ct.ok && modelN === truthN) {
    hints.push(ct.candidate < ct.truth
      ? 'CT ниже эталона — вероятно потеряна rework-петля/этап (недооценка нагрузки)'
      : 'CT выше эталона — лишняя петля/этап или завышен сервис');
  }
  const rho = fit.verdicts.find((v) => v.metric === 'stationRhos');
  if (rho && !rho.ok && modelN === truthN) hints.push('вектор загрузок станций не сходится — неверный сервис/серверы/маршруты');
  return hints.length ? hints.join('; ') : 'метрики расходятся — сверь сервис и маршруты по логу';
}

export interface M3DesignResult {
  p95: number; slo: number; pass: boolean; applied: number;
  /** суммарно постов в решении */ total: number;
  /** бюджет постов сцены (Infinity — бюджета нет) */ budget: number;
  /** решение уложилось в бюджет */ withinBudget: boolean;
}

/** id станций истинной модели (наблюдаемы через лог — по ним игрок ключит решение). */
export function trueStationIds(task: M3Task): string[] {
  return task.trueNet.nodes.filter((n) => n.kind === 'station').map((n) => n.id);
}

/**
 * Design-слой: РЕШЕНИЕ игрока (серверы по НАБЛЮДАЕМЫМ id станций, из лога) применяется
 * к ИСТИННОЙ модели движка и гоняется hidden. Держит SLO ⇔ pass. Решение развязано от
 * fit-модели (разные цели: fit=наблюдаемые серверы, design=решение) — устраняет
 * рассинхрон id fit↔design и «протухший fit» (ревью B/C). `applied` = сколько станций
 * реально пере-настроено (0 → id решения не совпали с наблюдаемыми, решение НЕ применилось).
 */
export function scoreM3Design(solution: Record<string, number>, task: M3Task, seed: number = M3_DESIGN_SEED): M3DesignResult {
  let applied = 0;
  const tuned: NetworkCfg = {
    nodes: task.trueNet.nodes.map((node) => {
      if (node.kind !== 'station') return node;
      const s = solution[node.id];
      if (s === undefined) return node;
      applied++;
      return { ...node, servers: Math.max(1, Math.round(s)) };
    }),
  };
  const budget = task.maxServers ?? Infinity;
  const total = m3TotalServers(solution, task);
  const withinBudget = total <= budget;
  const rs = replicate(tuned, { seed, R: 40, warmup: 3_000, horizon: 50_000 });
  const p95 = acrossReps(rs, (r) => r.leadP95).mean;
  return { p95, slo: task.slo, pass: p95 <= task.slo && withinBudget, applied, total, budget, withinBudget };
}
