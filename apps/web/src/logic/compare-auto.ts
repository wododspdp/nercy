/**
 * Калькулятор 12.11, вариант 1 (владелец: «по порядку»): сравнение вариантов — в окне «Сводки» и с добором точности.
 *
 * Было: своё окно (22000) и 5 повторов → «как есть» мастерской в сравнении 31,2 ч при 30 ч в «Сводке» — одно и то же
 * число на двух экранах разное. Стало:
 *  - окно и сид — как у «Сводки»; повтор r — тот же `simulate(seed, replication r)`, поэтому у «как есть» первые
 *    повторы совпадают со «Сводкой» бит-в-бит;
 *  - повторы считаются через исполнитель прогона (воркеры) — вкладка не замирает;
 *  - добор, пока КАЖДАЯ разница не решена: «лучше/хуже» значимо, или интервал разности уже ≤ цели (±1%, хвост ±2%)
 *    от базы — «практически равны»; и пока сама база не точна, как в «Сводке». Потолки — те же, что у «Сводки».
 */
import { toNetworkCfg, validateSandbox, estimateEventCount } from './sandbox.js';
import { runReplications, type RepExecutor } from './rep-pool.js';
import {
  scenarioReport, multiMetricReport, SCENARIO_METRICS, scenarioMetric, type ScenarioSpec, type ScenarioReport, type MultiMetricReport,
  type CompareMetricId, type PrecomputedReps,
} from './scenarios.js';
import { metricPrecision, maxRepsByEvents, nextReps, targetOf, PRECISION_MIN_REPS, PRECISION_MAX_REPS } from './precision.js';
import type { EconomicsSpec } from './economics.js';
import { quantileSorted, type RunResult } from '@ops/core';

export interface CompareAutoCfg {
  seed: number;
  warmup: number;
  horizon: number;
  metric: CompareMetricId;
  economics: EconomicsSpec;
  /** с чего начать (не меньше 10); обычно — сколько повторов понадобилось «Сводке» */
  startR?: number;
  /** false — ровно startR повторов, без добора (поле R задано явно) */
  auto?: boolean;
}

export interface ComparePrecision {
  reps: number;
  met: boolean;
  /** что не решено, если не дотянули */
  note: string;
  /**
   * Ревью c788f80 №1: что ПЕЧАТАТЬ в колонке значения — та же оценка и те же повторы, что у «Сводки» (первые
   * `display.R`): p95 — квантиль объединённой выборки, остальное — среднее по повторам. Вердикт — по всем повторам.
   * Было: среднее p95 по повторам → «28» в «Сводке» и «30» в сравнении (мастерская, сид 3).
   */
  display: { R: number; value: Record<string, number> };
}

/** Значение метрики по первым R повторам — оценкой «Сводки» (p95 — объединённая выборка). */
export function displayValue(reps: readonly RunResult[], R: number, metric: CompareMetricId, pick: (r: RunResult) => number): number {
  const head = reps.slice(0, R);
  if (head.length === 0) return NaN;
  if (metric === 'leadP95') {
    const all: number[] = [];
    for (const r of head) for (const x of r.leadTimes) all.push(x);
    if (all.length === 0) return NaN;
    all.sort((a, b) => a - b);
    return quantileSorted(all, 0.95);
  }
  return head.reduce((a, r) => a + pick(r), 0) / head.length;
}

/** Цель точности для метрики сравнения: хвост (p95) — ±2%, остальное — ±1%. */
export const compareTarget = (metric: CompareMetricId): number => targetOf(metric);

/**
 * Сколько всего повторов нужно по готовому отчёту (≤ R — достаточно). Чистая функция: решение о доборе проверяется
 * без прогонов.
 */
export function compareNeed(report: ScenarioReport, metric: CompareMetricId, R: number): { want: number; unresolved: string[] } {
  const target = compareTarget(metric);
  const base = report.run.scenarios.find((s) => s.id === report.run.baselineId);
  if (base === undefined || base.perRep.length === 0) return { want: R, unresolved: [] };
  const scale = Math.abs(base.mean);
  const unresolved: string[] = [];
  let want = R;
  // ревью c788f80 №5: база около нуля (нет потерь, прибыль ≈ 0) — «±1% от нуля» не определён; добирать повторы до
  // потолка бессмысленно — сказать и остановиться
  if (!(scale > 0)) {
    const open = report.rows.filter((r) => r.id !== base.id && r.verdict === 'indistinguishable' && !(r.ciHi - r.ciLo === 0));
    return { want: R, unresolved: open.map((r) => `«${r.label}»: база около нуля — точность в процентах не определена`) };
  }
  // база — как в «Сводке»
  const bp = metricPrecision(base.perRep);
  const baseExcess = scale > 0 ? bp.hw / scale / target : 0;
  if (baseExcess > 1) { unresolved.push(`база «${base.label}» ±${(100 * bp.hw / scale).toFixed(1)}%`); want = Math.max(want, nextReps(R, baseExcess, Number.MAX_SAFE_INTEGER)); }
  for (const row of report.rows) {
    if (row.id === base.id || row.verdict === 'not-run' || row.verdict === 'better' || row.verdict === 'worse') continue;
    // «неразличимы», но интервал разности уже уже цели — практически равны, решено.
    // (`diff` — сама разность; полуширина — из границ интервала)
    const half = (row.ciHi - row.ciLo) / 2;
    if (Number.isFinite(half) && half <= target * scale) continue;
    unresolved.push(`«${row.label}» против базы`);
    const need = row.replicationsNeeded !== null && Number.isFinite(row.replicationsNeeded) ? row.replicationsNeeded : R * 2;
    // интервал разности ~1/√R — сколько нужно, чтобы он сжался до цели (если эффект нулевой, значимость не наступит)
    const shrink = Number.isFinite(half) && scale > 0 ? Math.ceil(R * (half / (target * scale)) ** 2 * 1.2) : R * 2;
    want = Math.max(want, Math.min(need, shrink), R + 5);
  }
  return { want, unresolved };
}

/** Общий потолок повторов на ВАРИАНТ: события всех вариантов за повтор — в общий бюджет добора. */
export function compareCap(specs: readonly ScenarioSpec[], horizon: number, floor: number): number {
  let perRep = 0;
  for (const s of specs) {
    try { perRep += estimateEventCount(s.net, horizon, 1); } catch { /* вырожденная сеть — её отклонит проверка */ }
  }
  return maxRepsByEvents(perRep, floor);
}

export async function autoCompare(
  specs: readonly ScenarioSpec[],
  cfg: CompareAutoCfg,
  exec: RepExecutor,
  onProgress?: (text: string) => void,
  withAllMetrics = false,
  // U2-П7 (Б-823): повторы итога (по сценарию, ровно `precision.reps`) — вторая метрика (потери) без нового прогона
): Promise<{ report: ScenarioReport; multi: MultiMetricReport | null; precision: ComparePrecision; reps: PrecomputedReps }> {
  const auto = cfg.auto !== false;
  const startR = Math.max(auto ? PRECISION_MIN_REPS : 1, Math.trunc(cfg.startR ?? PRECISION_MIN_REPS));
  const cap = auto ? Math.max(startR, compareCap(specs, cfg.horizon, startR)) : startR;
  // только проходящие проверку: остальные отчёт отклонит сам (с причиной), прогонять их нечего
  const valid = specs.filter((s) => validateSandbox(s.net, { horizon: cfg.horizon, replications: startR, eventBudget: Infinity }).every((i) => i.severity !== 'error'));
  const reps = new Map<string, RunResult[]>(valid.map((s) => [s.id, []]));
  const runCfg = (R: number) => ({ seed: cfg.seed, R, warmup: cfg.warmup, horizon: cfg.horizon, metric: cfg.metric, economics: cfg.economics });
  const fill = async (R: number): Promise<void> => {
    for (const s of valid) {
      const have = reps.get(s.id)!;
      if (have.length >= R) continue;
      const runs = Array.from({ length: R - have.length }, (_, k) => ({ seed: cfg.seed, replication: have.length + k, warmup: cfg.warmup, horizon: cfg.horizon }));
      const base = have.length;
      onProgress?.(`«${s.label}»: повторы ${base}/${R}…`);
      have.push(...await runReplications(toNetworkCfg(s.net), runs, exec, (d) => onProgress?.(`«${s.label}»: повторы ${base + d}/${R}…`)));
    }
  };
  // ревью c788f80 №4: «вердикт по всем метрикам» — добор и «решено» по КАЖДОЙ из пяти (прибыль в семью не входит)
  const metrics: CompareMetricId[] = withAllMetrics ? SCENARIO_METRICS.map((m) => m.id) : [cfg.metric];
  let R = startR;
  for (;;) {
    await fill(R);
    const pre: PrecomputedReps = reps;
    const report = scenarioReport(specs, runCfg(R), pre);
    let wantAll = R;
    const unresolved: string[] = [];
    if (auto) {
      for (const m of metrics) {
        const rep = m === cfg.metric ? report : scenarioReport(specs, { ...runCfg(R), metric: m }, pre);
        const need = compareNeed(rep, m, R);
        wantAll = Math.max(wantAll, need.want);
        for (const u of need.unresolved) unresolved.push(withAllMetrics ? `${scenarioMetric(m).label}: ${u}` : u);
      }
    }
    const want = Math.min(cap, wantAll);
    if (want <= R) {
      const met = unresolved.length === 0;
      const note = met ? '' : `не решено: ${unresolved.join('; ')} — ${want >= wantAll ? 'больше повторов не поможет' : cap >= PRECISION_MAX_REPS ? `потолок ${PRECISION_MAX_REPS} повторов` : `потолок ${cap} повторов по событиям`}`;
      const multi = withAllMetrics ? multiMetricReport(specs, runCfg(R), pre) : null;
      const pick = scenarioMetric(cfg.metric).pick;
      const ctxOf = (s: ScenarioSpec) => ({ net: s.net, warmup: cfg.warmup, economics: cfg.economics });
      const value: Record<string, number> = {};
      for (const s of valid) value[s.id] = displayValue(reps.get(s.id)!, startR, cfg.metric, (r) => pick(r, ctxOf(s)));
      return { report, multi, precision: { reps: R, met, note, display: { R: startR, value } }, reps: pre };
    }
    R = want;
  }
}
