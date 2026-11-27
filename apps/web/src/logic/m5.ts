import { mmc } from '@ops/analytic';
import { replicate, acrossReps, singleStationNet } from '@ops/core';

/**
 * M5 multi-stage (Ф13). Эпизод из N этапов; решение этапа МЕНЯЕТ состояние следующего.
 * Механики: найм с лагом k (мощность приходит через k этапов, дальше — постоянная
 * затрата), увольнение (мгновенно), необратимый выбор технологии (дёшево, но низкий
 * потолок). Истину/динамику держит движок. p95 этапа — аналитический прокси (M/M/c:
 * p95 ≈ 3·W), финал верифицируется DES. Приближение задокументировано (Прил.E).
 */

export interface M5Stage { lambda: number; slo: number; }
export interface M5Tech { costPerStage: number; maxCapacity: number; }
export interface M5Task {
  id: string; title: string; narrative: string;
  stages: M5Stage[];
  serviceMean: number;
  hireLag: number;
  hireCost: number;
  initialCapacity: number;
  maxHirePerStage: number;
  flex: M5Tech;
  cheap?: M5Tech; // если задан — необратимый выбор технологии на этапе 0 (ловушка)
  /**
   * ДОПУСК ПО СТОИМОСТИ — без него этап сдавался БЕЗ СЧЁТА (ревью 15.09).
   * PASS требовал только SLO, а мощность ничего не стоила по сдаче: «нанимать
   * максимум каждый этап» проходило с первого клика, ничего не считая (замер:
   * xborder — 221 против 96 у солвера, и оба «сдано»). Здесь бюджет = стоимость
   * солверного плана × (1+costSlack). Не задан — бюджета нет (обычные M5-задачи).
   */
  costSlack?: number;
  /**
   * СЦЕНЫ ЭТАПА: профиль спроса по этапам. Каждая попытка берёт свой — значит
   * меняются ДАННЫЕ на экране (λ этапов), а не только сид прогона, и заученный
   * план на следующей сцене не проходит.
   */
  scenes?: readonly (readonly number[])[];
}

/** База сида сцен этапа M5 (смешивается sceneSeed — см. capstone.ts). */
export const M5_SCENE_SEED = 424_242;

/**
 * Задача сцены №n (по кругу): подменяет λ этапов. Сцена 0 — исходная задача,
 * чтобы калибровка кейса (ловушка технологии, пик) осталась замеренной.
 */
export function m5SceneTask(task: M5Task, scene: number): M5Task {
  const scenes = task.scenes;
  if (!scenes || scenes.length === 0) return task;
  const n = scenes.length;
  const ls = scenes[((scene % n) + n) % n]!;
  return { ...task, stages: task.stages.map((s, i) => ({ ...s, lambda: ls[i] ?? s.lambda })) };
}

export interface M5Decision { hire: number; fire: number; tech?: 'flex' | 'cheap'; }

export interface M5StageResult {
  stage: number; lambda: number; capacity: number;
  p95: number; slo: number; pass: boolean; stageCost: number;
}
export interface M5Trajectory {
  stages: M5StageResult[];
  totalCost: number;
  sloViolations: number;
  feasible: boolean; // 0 нарушений SLO
  tech: 'flex' | 'cheap';
}

/** p95 lead time этапа (M/M/c прокси: p95 ≈ 3·W). ρ≥1 → Infinity (нестабильно). */
export function stageP95(lambda: number, mu: number, c: number): number {
  if (c < 1 || lambda >= c * mu) return Infinity;
  if (lambda <= 0) return 0;
  return mmc(lambda, mu, c).W * 3;
}

/** Прогоняет траекторию решений через этапы с переносом состояния. */
export function runTrajectory(task: M5Task, decisions: M5Decision[]): M5Trajectory {
  const mu = 1 / task.serviceMean;
  const tech: M5Tech = decisions[0]?.tech === 'cheap' && task.cheap ? task.cheap : task.flex;
  const isCheap = decisions[0]?.tech === 'cheap' && !!task.cheap;
  let capacity = task.initialCapacity;
  const pending: Array<{ arrivesAt: number; amount: number }> = [];
  let totalCost = 0;
  let violations = 0;
  const results: M5StageResult[] = [];

  for (let t = 0; t < task.stages.length; t++) {
    // приход нанятых с лагом
    for (const p of pending) if (p.arrivesAt === t) capacity += p.amount;
    const d = decisions[t] ?? { hire: 0, fire: 0 };
    // увольнение мгновенно (не ниже 1)
    const fire = Math.max(0, Math.min(Math.round(d.fire), capacity - 1));
    capacity -= fire;
    // найм: ограничен maxHirePerStage и потолком технологии (к моменту прихода)
    const hire = Math.max(0, Math.min(Math.round(d.hire), task.maxHirePerStage));
    let hireCostNow = 0;
    if (hire > 0) {
      const arrivesAt = t + task.hireLag;
      if (arrivesAt <= t) capacity += hire; // lag=0 → сразу (иначе найм терялся, ревью LOW)
      else pending.push({ arrivesAt, amount: hire });
      hireCostNow = hire * task.hireCost;
    }
    // потолок технологии (необратимо ограничивает эффективную мощность)
    const effCap = Math.min(capacity, tech.maxCapacity);
    const st = task.stages[t]!;
    const p95 = stageP95(st.lambda, mu, effCap);
    const pass = p95 <= st.slo;
    if (!pass) violations++;
    const stageCost = effCap * tech.costPerStage + hireCostNow;
    totalCost += stageCost;
    results.push({ stage: t, lambda: st.lambda, capacity: effCap, p95, slo: st.slo, pass, stageCost });
  }
  return { stages: results, totalCost, sloViolations: violations, feasible: violations === 0, tech: isCheap ? 'cheap' : 'flex' };
}

/** Минимум серверов, чтобы этап держал SLO (по прокси). Infinity если недостижимо в потолке. */
function neededCapacity(lambda: number, mu: number, slo: number, maxCap: number): number {
  for (let c = 1; c <= maxCap; c++) if (stageP95(lambda, mu, c) <= slo) return c;
  return Infinity;
}

/**
 * Эталонная траектория (rolling-horizon, детерминир. спрос известен): для каждой
 * технологии считаем нужную мощность по этапам и планируем найм за k этапов вперёд,
 * минимизируя постоянную затрату (не держим лишнего). Выбираем дешёвую ФИЗИЧНУЮ
 * технологию. Приближение (не полный оптимум) — жадный JIT-найм.
 */
export function solveM5(task: M5Task): { decisions: M5Decision[]; trajectory: M5Trajectory } {
  const mu = 1 / task.serviceMean;
  const techs: Array<['flex' | 'cheap', M5Tech]> = [['flex', task.flex]];
  if (task.cheap) techs.push(['cheap', task.cheap]);

  let best: { decisions: M5Decision[]; trajectory: M5Trajectory } | null = null;
  for (const [techName, tech] of techs) {
    // нужная мощность по этапам
    const need = task.stages.map((s) => neededCapacity(s.lambda, mu, s.slo, tech.maxCapacity));
    if (need.some((n) => !Number.isFinite(n))) continue; // технология не тянет какой-то этап
    // планируем найм: чтобы к этапу t иметь need[t], нанимать в t-k. Жадно догоняем.
    const N = task.stages.length;
    const decisions: M5Decision[] = Array.from({ length: N }, () => ({ hire: 0, fire: 0 }));
    if (task.cheap) decisions[0]!.tech = techName;
    // симулируем «сколько будет мощности» с учётом лага, добираем наймом
    const arrive: number[] = new Array(N + task.hireLag + 1).fill(0);
    let cap = task.initialCapacity;
    for (let t = 0; t < N; t++) {
      cap += arrive[t]!;
      const target = need[t]!;
      // если не хватает СЕЙЧАС — увы (лаг), но снизим будущие; если хватает с запасом — уволим
      if (cap > target) { decisions[t]!.fire = cap - target; cap = target; }
      // найм под будущее: смотрим этап t+k, добираем
      const future = t + task.hireLag;
      if (future < N) {
        const futureNeed = need[future]!;
        // сколько прибудет к future без нового найма
        let capAtFuture = cap;
        for (let s = t + 1; s <= future; s++) capAtFuture += arrive[s]!;
        const gap = futureNeed - capAtFuture;
        if (gap > 0) {
          const h = Math.min(gap, task.maxHirePerStage);
          decisions[t]!.hire = h;
          arrive[future] = (arrive[future] ?? 0) + h;
        }
      }
    }
    const traj = runTrajectory(task, decisions);
    if (!traj.feasible) continue;
    if (!best || traj.totalCost < best.trajectory.totalCost) best = { decisions, trajectory: traj };
  }
  // если ни одна не даёт feasible — вернём flex-попытку (для диффа)
  if (!best) {
    const decisions: M5Decision[] = task.stages.map(() => ({ hire: 0, fire: 0 }));
    best = { decisions, trajectory: runTrajectory(task, decisions) };
  }
  return best;
}

export interface M5DesStage { stage: number; p95: number; pass: boolean; }

/** DES-верификация: реальный p95 по этапам для итоговой мощности траектории.
 *  `seed` сдвигает реплики: у каждой сцены свой прогон, а не один и тот же. */
export function verifyTrajectoryDES(task: M5Task, traj: M5Trajectory, seed = 0): M5DesStage[] {
  const out: Array<{ stage: number; p95: number; pass: boolean }> = [];
  for (const s of traj.stages) {
    if (s.lambda <= 0 || s.capacity < 1 || s.lambda >= s.capacity / task.serviceMean) {
      out.push({ stage: s.stage, p95: Infinity, pass: false });
      continue;
    }
    const net = singleStationNet(
      { kind: 'exponential', mean: 1 / s.lambda },
      { kind: 'exponential', mean: task.serviceMean },
      s.capacity,
    );
    // РЕПЛИКАЦИИ (ревью LOW: один сид давал ±10-15% шум p95) → устойчивее
    const rs = replicate(net, { seed: 4242 + s.stage + seed, R: 5, warmup: 2_000, horizon: 40_000 });
    const p95 = acrossReps(rs, (r) => r.leadP95).mean;
    out.push({ stage: s.stage, p95, pass: p95 <= s.slo });
  }
  return out;
}

// ── сдача этапа M5 (ревью MED: кнопка «Проверить (DES)» считала ТОЛЬКО прокси) ─
export interface M5Submission {
  /** аналитический прокси (M/M/c, p95≈3·W) — быстрый предфильтр */
  proxy: M5Trajectory;
  /** DES-подтверждение (реальный прогон, R=5); null — прокси infeasible, DES не гоняем */
  des: M5DesStage[] | null;
  /** итоговый PASS этапа: прокси feasible И в бюджет И DES подтвердил ВСЕ этапы */
  pass: boolean;
  /** потолок стоимости сцены (Infinity — costSlack не задан) */
  budget: number;
  /** план уложился в бюджет */
  withinBudget: boolean;
}

/**
 * Потолок стоимости сцены: план солвера + допуск. Солвер — жадный JIT-найм, то
 * есть ВЕРХНЯЯ оценка минимума; допуск нужен, чтобы разумный (не побайтово
 * оптимальный) план игрока проходил, а «нанимать максимум» — нет.
 */
export function m5CostBudget(task: M5Task): number {
  if (task.costSlack === undefined) return Infinity;
  const solved = solveM5(task);
  if (!solved.trajectory.feasible) return Infinity; // сцена не решается — бюджетом не добиваем
  return Math.round(solved.trajectory.totalCost * (1 + task.costSlack));
}

/**
 * Честная сдача этапа M5: PASS требует ОБОИХ — прокси-траектория feasible
 * И verifyTrajectoryDES подтверждает каждый этап. Прокси остаётся быстрым
 * предфильтром: infeasible по прокси → DES не запускаем (des=null, pass=false).
 * verifier инжектируем ТОЛЬКО для юнит-теста композиции (мутант «только прокси»
 * ловится заглушкой); в продакшен-пути всегда verifyTrajectoryDES.
 */
export function submitM5Stage(
  task: M5Task,
  decisions: M5Decision[],
  /** сид сцены: сдвигает реплики DES-верификации (у каждой попытки свой прогон). */
  seed = 0,
  verifier: (task: M5Task, traj: M5Trajectory, seed: number) => M5DesStage[] = verifyTrajectoryDES,
): M5Submission {
  const proxy = runTrajectory(task, decisions);
  const budget = m5CostBudget(task);
  const withinBudget = proxy.totalCost <= budget;
  // предфильтры дёшевы: нарушен SLO по прокси ИЛИ вышел за бюджет → DES не гоняем
  if (!proxy.feasible || !withinBudget) return { proxy, des: null, pass: false, budget, withinBudget };
  const des = verifier(task, proxy, seed);
  return { proxy, des, pass: des.every((s) => s.pass), budget, withinBudget };
}
