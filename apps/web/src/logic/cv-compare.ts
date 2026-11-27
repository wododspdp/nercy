/**
 * Showing variance.
 *
 * The source has a `cv` slider, but the player never sees it at work and confuses three
 * different things: "a Poisson flow with high variance" (a contradiction — Poisson has
 * cv exactly 1), batches, and a surge in λ(t). This is the cheapest way to clear up half
 * of that confusion: THE SAME λ, a different cv, and the difference in the queue shown as a number.
 */
import { replicate, type RunResult } from '@ops/core';
import { toNetworkCfg, validateSandbox, effectiveLambda, hasClassRoutes, estimateEventCount, SANDBOX_EVENT_BUDGET, type SandboxNet } from './sandbox.js';

export interface CvComparisonRow {
  cv: number;
  leadP95: number;
  leadP50: number;
  throughput: number;
  /** mean queue length at the busiest node */
  maxLq: number;
}

export interface CvComparison {
  rows: CvComparisonRow[];
  /** how many times p95 at the last cv exceeds p95 at the first */
  p95Ratio: number;
  lambda: number;
  /**
   * true — at least one node has ρ ≥ 1. The comparison is then meaningless:
   * p95 measures not the wait but the size of the accumulated backlog, and the sign of the effect
   * can come out either way (measured: at ρ=1.2 the result was "0.9× worse").
   */
  unstable: boolean;
  /** maximum analytic ρ over nodes — to show how bad things are */
  maxRho: number;
}

/**
 * THE NUMBERS AND THE WINDOW THEY WERE COMPUTED ON ARE ONE OBJECT.
 *
 * If the panel keeps the report in local state and reads the window live from
 * the store, then after a window change the table still shows the old run and
 * says nothing. A window snapshot kept in a separate state cell next to the
 * numbers still allows them to drift apart through forgetfulness.
 *
 * Here the snapshot is taken FROM THE SAME parameters the run used and is
 * returned together with the numbers. They cannot diverge: there is no second
 * place where the window could be set.
 */
export interface CvReport {
  cmp: CvComparison;
  /** the window BOTH runs of the series were computed on */
  window: { warmup: number; horizon: number };
}

export function buildCvReport(
  net: SandboxNet,
  cvs: number[],
  run: { seed: number; replications: number; warmup: number; horizon: number },
): CvReport {
  return {
    cmp: compareSourceCv(net, cvs, run),
    window: { warmup: run.warmup, horizon: run.horizon },
  };
}

const mean = (xs: number[]): number => xs.reduce((a, b) => a + b, 0) / xs.length;

/**
 * Runs the same network with different source `cv` values.
 * λ is not touched — otherwise the comparison would be about load, not variance.
 */
export function compareSourceCv(
  net: SandboxNet,
  cvs: number[],
  run: { seed: number; replications: number; warmup: number; horizon: number },
): CvComparison {
  if (cvs.length < 2) throw new Error('compareSourceCv: нужно минимум два значения cv для сравнения');
  const errors = validateSandbox(net).filter((i) => i.severity === 'error');
  if (errors.length > 0) throw new Error(`сеть невалидна: ${errors[0]!.text}`);
  // The comparison must respect the event budget (otherwise the button froze the tab for 8 s
  // where an ordinary run refused to start). It makes TWICE as many runs,
  // so the budget is computed for the whole series
  const events = estimateEventCount(net, run.horizon, run.replications * cvs.length);
  if (events > SANDBOX_EVENT_BUDGET) {
    throw new Error(
      `сравнение слишком тяжёлое: ~${Math.round(events)} событий (бюджет ${SANDBOX_EVENT_BUDGET}); снизь λ/horizon/репликации`,
    );
  }

  const rows = cvs.map((cv) => {
    const variant: SandboxNet = { ...net, source: { ...net.source, cv } };
    const reps: RunResult[] = replicate(toNetworkCfg(variant), {
      seed: run.seed, R: run.replications, warmup: run.warmup, horizon: run.horizon,
    });
    // the maximum over nodes is taken WITHIN a replication, then averaged across replications:
    // otherwise a single outlier replication would determine the whole column
    const maxLq = mean(reps.map((r) => Math.max(...r.stations.map((s) => s.Lq))));
    return {
      cv,
      leadP95: mean(reps.map((r) => r.leadP95)),
      leadP50: mean(reps.map((r) => r.leadP50)),
      throughput: mean(reps.map((r) => r.throughput)),
      maxLq,
    };
  });
  const first = rows[0]!;
  const last = rows[rows.length - 1]!;
  /**
   * 🔴 `maxRho` is computed from the λ of the traffic equations, and they know
   * nothing about edges closed by class. The measured p95 values in `rows` are
   * still honest — they come from the run. So this is not a full refusal but a
   * DASH for the analytic part: on such a network we do not know whether a node
   * is overloaded, and must not assert it with a number.
   */
  const lam = effectiveLambda(net);
  const routed = hasClassRoutes(net);
  let maxRho = 0;
  for (const st of net.stations) {
    const rho = ((lam[st.id] ?? 0) * st.serviceMean) / st.servers;
    if (rho > maxRho) maxRho = rho;
  }
  return {
    rows,
    p95Ratio: first.leadP95 > 0 ? last.leadP95 / first.leadP95 : NaN,
    lambda: net.source.lambda,
    unstable: routed ? false : maxRho >= 1,
    maxRho: routed ? NaN : maxRho,
  };
}

/** The conclusion in words — exactly what the player should take away. */
export function cvVerdict(cmp: CvComparison): string {
  const first = cmp.rows[0]!;
  const last = cmp.rows[cmp.rows.length - 1]!;
  if (!Number.isFinite(cmp.p95Ratio)) return 'Недостаточно данных для сравнения.';
  const head =
    `При ОДНОЙ И ТОЙ ЖЕ λ=${cmp.lambda}: cv=${first.cv} → p95=${first.leadP95.toFixed(1)}, ` +
    `cv=${last.cv} → p95=${last.leadP95.toFixed(1)}. `;
  if (cmp.unstable) {
    // at ρ≥1 the verdict would confidently say "0.9× worse", i.e. get the sign wrong
    return (
      head +
      `⚠ Сравнивать нечего: узел с ρ=${cmp.maxRho.toFixed(2)} ≥ 1 не имеет стационарного режима — ` +
      'p95 здесь меряет размер накопившегося завала, а не ожидание, и зависит от длины окна, ' +
      'а не от дисперсии. Сначала добавь мощность, потом сравнивай cv.'
    );
  }
  const worse = cmp.p95Ratio >= 1;
  const tail = worse
    ? `Разброс прихода стоит ×${cmp.p95Ratio.toFixed(1)} к p95 при неизменной мощности. `
    : `Разницы в ожидаемую сторону не видно (×${cmp.p95Ratio.toFixed(2)}): на этой сети запас мощности гасит разброс — ` +
      'эффект дисперсии тем сильнее, чем ближе ρ к 1. ';
  return (
    head +
    tail +
    'Это и есть «дробовик»: длинные затишья и плотные пачки. Пачка сущностей разом (батч) ' +
    'и всплеск λ во времени — другие механики, их тут нет.'
  );
}
