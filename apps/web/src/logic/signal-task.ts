/**
 * "Signal or noise": telling a special cause from common variation.
 *
 * The Deming funnel shows the COST of intervening in a stable process; here the
 * player has to decide whether the process is stable at all — i.e. answer the
 * question that in real life is asked before all others and almost always
 * answered wrongly.
 *
 * Two lessons at once:
 * - reacting to noise is harmful (already measured in the funnel);
 * - BUT missing a real shift is harmful too, and "never touch it" is not
 *   wisdom but the other half of the same mistake.
 *
 * So the grading is arranged so that both constant policies fail.
 */
import { detectRules, arlShewhart, xmrLimits, sigmaFromMr, ALL_SPC_RULES } from '@ops/analytic';
import { mulberry32 } from '@ops/core';

export type SignalAnswer = 'stable' | 'up' | 'down';

export interface SignalSeries {
  /** values the player sees */
  values: number[];
  /** truth (hidden): stable, or a shift starting at point `shiftAt` */
  truth: SignalAnswer;
  /** index at which the shift began (undefined for a stable series) */
  shiftAt?: number;
  /** shift size in sigmas */
  deltaSigma?: number;
  /** process parameters — shown to the player; this is a STUDIED process */
  center: number;
  sigma: number;
}

/** Normal noise from a deterministic stream: the truth is set by the generator, not by a formula. */
function gaussStream(seed: number): () => number {
  const rng = mulberry32(seed);
  let spare: number | null = null;
  return () => {
    if (spare !== null) {
      const v = spare;
      spare = null;
      return v;
    }
    const u = Math.max(1e-12, rng());
    const v = rng();
    const r = Math.sqrt(-2 * Math.log(u));
    spare = r * Math.sin(2 * Math.PI * v);
    return r * Math.cos(2 * Math.PI * v);
  };
}

export interface SignalOptions {
  length?: number;
  center?: number;
  sigma?: number;
}

/**
 * One series. The shift is placed so that the chart has a CHANCE to see it: the
 * tail after the shift is no shorter than ARL(δ) — otherwise the task is
 * unsolvable, and an honest player is failed for something the data does not
 * contain.
 */
export function generateSignalSeries(seed: number, kind: SignalAnswer, opts: SignalOptions = {}): SignalSeries {
  const rng = mulberry32(seed * 31 + 7);
  const length = opts.length ?? 60;
  const center = opts.center ?? 100;
  const sigma = opts.sigma ?? 5;
  const next = gaussStream(seed);

  if (kind === 'stable') {
    return {
      values: Array.from({ length }, () => center + sigma * next()),
      truth: 'stable',
      center,
      sigma,
    };
  }

  const deltaSigma = 1.5 + rng() * 1.5; // 1.5…3σ — a shift the chart is able to catch
  const arl = arlShewhart(deltaSigma);
  // the tail must be long enough for detection, with a margin
  const minTail = Math.min(length - 10, Math.ceil(Math.max(arl * 1.5, 12)));
  const shiftAt = Math.max(8, length - minTail - Math.floor(rng() * 5));
  const sign = kind === 'up' ? 1 : -1;
  const values = Array.from({ length }, (_, i) =>
    center + (i >= shiftAt ? sign * deltaSigma * sigma : 0) + sigma * next());
  return { values, truth: kind, shiftAt, deltaSigma, center, sigma };
}

/**
 * What a CONTROL CHART would see on this series — an independent route used to
 * check that the task is solvable. The limits are built from the INITIAL
 * segment (before the shift the chart does not know about it yet), as is done
 * in practice.
 */
export function whatChartSees(s: SignalSeries): { detected: boolean; firstSignalAt: number | null } {
  const baseline = s.values.slice(0, Math.max(8, Math.floor(s.values.length * 0.25)));
  const lim = xmrLimits(baseline);
  const sigmaWithin = sigmaFromMr(lim.mrBar);
  if (!(sigmaWithin > 0)) return { detected: false, firstSignalAt: null };
  const signals = detectRules(s.values, { center: lim.xBar, sigma: sigmaWithin }, ALL_SPC_RULES);
  const after = signals.filter((sig) => s.shiftAt === undefined || sig.index >= s.shiftAt);
  return {
    detected: after.length > 0,
    firstSignalAt: after.length > 0 ? after[0]!.index : null,
  };
}

/** Composition of the set: both constant policies must fail. */
export const SIGNAL_SET_SIZE = 6;
export const SIGNAL_MIN_STABLE = 2;
export const SIGNAL_MIN_SHIFTED = 2;

/**
 * A set with a GUARANTEED composition: on a single series "always stable" and
 * "always shifted" are indistinguishable from understanding, because each of
 * them is right in about half of the cases.
 *
 * In addition every shifted series is checked for SOLVABILITY: if the chart
 * does not see it, the series is rejected. A task where the signal is not in
 * the data would punish an honest player for someone else's mistake.
 */
export function generateSignalSet(seed: number, size = SIGNAL_SET_SIZE): SignalSeries[] {
  const out: SignalSeries[] = [];
  const rng = mulberry32(seed * 977 + 11);
  let stable = 0;
  let shifted = 0;
  for (let k = 0; out.length < size && k < 3000; k++) {
    const slotsLeft = size - out.length;
    let kind: SignalAnswer;
    if (stable < SIGNAL_MIN_STABLE && slotsLeft <= SIGNAL_MIN_STABLE - stable) kind = 'stable';
    else if (shifted < SIGNAL_MIN_SHIFTED && slotsLeft <= SIGNAL_MIN_SHIFTED - shifted) kind = rng() < 0.5 ? 'up' : 'down';
    else if (rng() < 0.5) kind = 'stable';
    else kind = rng() < 0.5 ? 'up' : 'down';

    const s = generateSignalSeries(seed * 7919 + k * 104729 + 3, kind, {
      length: 55 + Math.floor(rng() * 20),
      center: 50 + Math.floor(rng() * 200),
      sigma: 2 + rng() * 6,
    });
    if (kind !== 'stable' && !whatChartSees(s).detected) continue; // unsolvable — discard
    if (kind === 'stable') stable++;
    else shifted++;
    out.push(s);
  }
  return out;
}

export interface SignalVerdict {
  pass: boolean;
  perSeries: Array<{
    answer: SignalAnswer;
    truth: SignalAnswer;
    ok: boolean;
    /** type I error: an alarm on a stable process */
    falseAlarm: boolean;
    /** type II error: a missed shift */
    missed: boolean;
    deltaSigma?: number;
  }>;
  falseAlarms: number;
  missed: number;
  wrongDirection: number;
  hint: string;
}

/**
 * Grading is for the WHOLE set. The errors are split by type for a reason: they
 * are cured in opposite ways, and a person who confuses them will turn the
 * threshold the wrong way.
 */
export function gradeSignalSet(set: readonly SignalSeries[], answers: readonly SignalAnswer[]): SignalVerdict {
  const perSeries = set.map((s, i) => {
    const answer = answers[i] ?? 'stable';
    const ok = answer === s.truth;
    return {
      answer,
      truth: s.truth,
      ok,
      falseAlarm: s.truth === 'stable' && answer !== 'stable',
      missed: s.truth !== 'stable' && answer === 'stable',
      ...(s.deltaSigma !== undefined ? { deltaSigma: s.deltaSigma } : {}),
    };
  });
  const falseAlarms = perSeries.filter((p) => p.falseAlarm).length;
  const missed = perSeries.filter((p) => p.missed).length;
  const wrongDirection = perSeries.filter((p) => !p.ok && !p.falseAlarm && !p.missed).length;
  const pass = perSeries.every((p) => p.ok);

  let hint: string;
  if (pass) {
    hint = 'Верно во всём наборе: и стабильные ряды не тронуты, и сдвиги замечены с правильным знаком.';
  } else if (falseAlarms > 0 && missed === 0) {
    hint =
      `Ошибок I рода: ${falseAlarms} — вмешательство в стабильный процесс. ` +
      'Это tampering: разброс от него растёт (см. «Воронка Деминга»), а причины не было вовсе.';
  } else if (missed > 0 && falseAlarms === 0) {
    hint =
      `Ошибок II рода: ${missed} — пропущенный сдвиг. ` +
      '«Никогда не вмешиваться» — не осторожность, а вторая половина той же ошибки: особая причина осталась работать.';
  } else if (falseAlarms > 0 && missed > 0) {
    hint =
      `И ложные тревоги (${falseAlarms}), и пропуски (${missed}). Это не «слишком строгий» или «слишком мягкий» порог — ` +
      'ряды различаются, и решение принимается по каждому отдельно, а не одной привычкой.';
  } else {
    hint = `Сдвиги замечены, но ${wrongDirection} раз перепутано направление — проверяйте, в какую сторону ушёл уровень.`;
  }
  return { pass, perSeries, falseAlarms, missed, wrongDirection, hint };
}
