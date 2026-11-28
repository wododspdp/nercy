/**
 * SPC (Wheeler's XmR charts) + Six Sigma (DPMO ↔ sigma level).
 * Sources: reference corpus §2.12 (Wheeler, Understanding Variation; Montgomery),
 * reference corpus §2.13 (MoreSteam conversion table; Coskun & Ialongo 2020 on the 1.5σ shift).
 * Pure functions, deterministic (no Math.random/Date.now).
 */

/** E2 = 2.660 = 3/d2 (d2 = 1.128 at n=2) — the multiplier of the individuals X chart. */
export const E2 = 2.66;
/** D4 = 3.268 — the UCL multiplier of the moving-range (mR) chart; the mR chart's LCL = 0. */
export const D4 = 3.268;

export interface XmrLimits {
  /** mean of the individual values X̄ */
  xBar: number;
  /** mean moving range mR̄ = mean(|xᵢ − xᵢ₋₁|) */
  mrBar: number;
  /** UCL of the X chart = X̄ + E2·mR̄ */
  ucl: number;
  /** LCL of the X chart = X̄ − E2·mR̄ */
  lcl: number;
  /** UCL of the mR chart = D4·mR̄ (the mR chart's LCL = 0 by construction) */
  mrUcl: number;
}

/**
 * XmR chart limits (individuals + moving range), reference corpus §2.12:
 *   UCL/LCL = X̄ ± 2.66·mR̄;  mR-UCL = 3.268·mR̄.
 * Method condition: the limits are computed on a stable (in-control) segment
 * and are NOT recomputed for every new point.
 */
export function xmrLimits(values: readonly number[]): XmrLimits {
  if (values.length < 2) throw new Error('xmrLimits: нужно ≥ 2 точек');
  let sum = 0;
  for (const v of values) sum += v;
  const xBar = sum / values.length;
  let mrSum = 0;
  for (let i = 1; i < values.length; i++) mrSum += Math.abs(values[i]! - values[i - 1]!);
  const mrBar = mrSum / (values.length - 1);
  return {
    xBar,
    mrBar,
    ucl: xBar + E2 * mrBar,
    lcl: xBar - E2 * mrBar,
    mrUcl: D4 * mrBar,
  };
}

/**
 * Φ(z) — the standard normal CDF.
 * Hart/West algorithm (double precision, ~1e-15 relative error INCLUDING the far
 * tails) — essential for DPMO: Φ(−6) ≈ 9.87e-10, where polynomial approximations
 * with an absolute error of ~1e-7 are useless.
 * Independent of normInv (Acklam) in newsvendor.ts → a mutual cross-check.
 */
export function normCdf(z: number): number {
  if (Number.isNaN(z)) return NaN;
  const x = Math.abs(z);
  let tail: number; // P(Z > x) for x ≥ 0
  if (x > 37) {
    tail = 0;
  } else {
    const e = Math.exp((-x * x) / 2);
    if (x < 7.07106781186547) {
      // Hart's rational approximation
      let n = 3.52624965998911e-2 * x + 0.700383064443688;
      n = n * x + 6.37396220353165;
      n = n * x + 33.912866078383;
      n = n * x + 112.079291497871;
      n = n * x + 221.213596169931;
      n = n * x + 220.206867912376;
      let d = 8.83883476483184e-2 * x + 1.75566716318264;
      d = d * x + 16.064177579207;
      d = d * x + 86.7807322029461;
      d = d * x + 296.564248779674;
      d = d * x + 637.333633378831;
      d = d * x + 793.826512519948;
      d = d * x + 440.413735824752;
      tail = (e * n) / d;
    } else {
      // continued fraction for the far tail
      const f = x + 1 / (x + 2 / (x + 3 / (x + 4 / (x + 0.65))));
      tail = e / (f * 2.506628274631); // √(2π)
    }
  }
  return z > 0 ? 1 - tail : tail;
}

/**
 * DPMO from sigma level (reference corpus §2.13), two-sided specification limits:
 *   DPMO = 1e6 · [Φ(−(σ − shift)) + Φ(−(σ + shift))].
 * At shift=1.5 the far tail Φ(−(σ+shift)) is negligible (σ=6 → ~3e-8 DPMO), and
 * the formula practically coincides with the one-sided 1e6·Φ(−(σ−shift)):
 * 6σ→3.4, 5σ→233, 4σ→6210, 3σ→66807.
 * CAVEAT: the 1.5σ shift is an empirical Motorola convention (Smith/Harry), not
 * a mathematical law; "pure" 6σ (shift=0) gives ≈ 0.002 DPMO (both tails,
 * Coskun & Ialongo 2020), not 3.4.
 */
export function dpmoFromSigma(sigma: number, shift = 1.5): number {
  if (!Number.isFinite(sigma) || sigma < 0) throw new Error('dpmoFromSigma: sigma ≥ 0');
  if (!Number.isFinite(shift) || shift < 0) throw new Error('dpmoFromSigma: shift ≥ 0');
  return 1e6 * (normCdf(-(sigma - shift)) + normCdf(-(sigma + shift)));
}

/**
 * Inverse of dpmoFromSigma: sigma level from DPMO (bisection; dpmoFromSigma is
 * strictly decreasing in σ). Deterministic, 200 iterations on [0, 40].
 * Domain: dpmo ∈ (0, 1e6); dpmo below ~dpmoFromSigma(40) saturates at 40.
 */
export function sigmaFromDpmo(dpmo: number, shift = 1.5): number {
  if (!(dpmo > 0 && dpmo < 1e6)) throw new Error('sigmaFromDpmo: dpmo в (0, 1e6)');
  let lo = 0;
  let hi = 40;
  for (let i = 0; i < 200; i++) {
    const mid = (lo + hi) / 2;
    if (dpmoFromSigma(mid, shift) > dpmo) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

/* ─────────────────── Detection rules, ARL, capability ─────────────────── */

/**
 * d₂ constants for estimating σ from the mean range: `σ̂ = R̄/d₂`.
 * For XmR (n=2) it is 1.128 — the divisor that yields E2 = 3/1.128 = 2.66.
 */
export const D2_CONSTANTS: Readonly<Record<number, number>> = {
  2: 1.128, 3: 1.693, 4: 2.059, 5: 2.326, 6: 2.534,
  7: 2.704, 8: 2.847, 9: 2.970, 10: 3.078,
};

/**
 * σ WITHIN subgroups from the mean moving range: `mR̄/1.128`.
 *
 * This is NOT the same as the ordinary SD of the series. σ_within measures
 * point-to-point spread and is blind to level drift; σ_overall sees everything.
 * When the process is unstable they diverge — and substituting one for the
 * other turns Cpk into a number with no predictive power (see `capability`).
 */
export function sigmaFromMr(mrBar: number, subgroupSize = 2): number {
  const d2 = D2_CONSTANTS[subgroupSize];
  if (d2 === undefined) throw new Error(`sigmaFromMr: нет d₂ для n=${subgroupSize} (поддержаны 2..10)`);
  if (!(mrBar >= 0)) throw new Error('sigmaFromMr: mR̄ должно быть ≥0');
  return mrBar / d2;
}

/**
 * Average run length to a signal for a Shewhart chart with ±3σ limits under a
 * mean shift of δ sigmas: `ARL(δ) = 1/[1 − Φ(3−δ) + Φ(−3−δ)]`.
 *
 * At δ=0 it is 370.4 — on a STABLE process the chart still fires about once per
 * 370 points. This is not a defect of the chart but the price of sensitivity,
 * and exactly why "a rule fired" ≠ "something happened".
 */
export function arlShewhart(delta: number): number {
  if (!Number.isFinite(delta)) throw new Error('arlShewhart: δ должно быть конечным');
  const alarm = 1 - normCdf(3 - delta) + normCdf(-3 - delta);
  return alarm > 0 ? 1 / alarm : Number.POSITIVE_INFINITY;
}

/** Which detection rules are checked. */
export type SpcRule = 'beyond3sigma' | 'run8' | 'trend6' | 'twoOfThree2sigma' | 'fourOfFive1sigma';

export interface SpcSignal {
  rule: SpcRule;
  /** index of the point AT WHICH the rule fired */
  index: number;
  description: string;
}

export interface DetectLimits {
  center: number;
  sigma: number;
}

export const ALL_SPC_RULES: readonly SpcRule[] = [
  'beyond3sigma', 'run8', 'trend6', 'twoOfThree2sigma', 'fourOfFive1sigma',
];

/**
 * Western Electric rules on a series. A PURE function: series + limits → signals.
 *
 * The run-length thresholds are not picked by eye: "8 points in a row on one
 * side" gives P = 2·(1/2)⁸ ≈ 0.78% on a stable series, while the popular "6 in a
 * row" gives 3.1% — four times more false alarms. This is exactly why WECO
 * requires 8 and Nelson 9.
 */
export function detectRules(
  series: readonly number[],
  limits: DetectLimits,
  rules: readonly SpcRule[] = ALL_SPC_RULES,
): SpcSignal[] {
  const { center, sigma } = limits;
  if (!(sigma > 0)) throw new Error('detectRules: σ должно быть > 0');
  const out: SpcSignal[] = [];
  const use = new Set(rules);
  const z = series.map((v) => (v - center) / sigma);

  for (let i = 0; i < z.length; i++) {
    if (use.has('beyond3sigma') && Math.abs(z[i]!) > 3) {
      out.push({ rule: 'beyond3sigma', index: i, description: `точка за пределом 3σ (z=${z[i]!.toFixed(2)})` });
    }
    if (use.has('run8') && i >= 7) {
      const window = z.slice(i - 7, i + 1);
      if (window.every((v) => v > 0) || window.every((v) => v < 0)) {
        out.push({ rule: 'run8', index: i, description: '8 точек подряд по одну сторону от центра' });
      }
    }
    if (use.has('trend6') && i >= 5) {
      const w = z.slice(i - 5, i + 1);
      const up = w.every((v, k) => k === 0 || v > w[k - 1]!);
      const down = w.every((v, k) => k === 0 || v < w[k - 1]!);
      if (up || down) out.push({ rule: 'trend6', index: i, description: '6 точек подряд монотонно' });
    }
    if (use.has('twoOfThree2sigma') && i >= 2) {
      const w = z.slice(i - 2, i + 1);
      for (const sign of [1, -1]) {
        if (sign * z[i]! > 2 && w.filter((v) => sign * v > 2).length >= 2) {
          out.push({ rule: 'twoOfThree2sigma', index: i, description: '2 из 3 подряд за 2σ с одной стороны' });
          break;
        }
      }
    }
    if (use.has('fourOfFive1sigma') && i >= 4) {
      const w = z.slice(i - 4, i + 1);
      for (const sign of [1, -1]) {
        if (sign * z[i]! > 1 && w.filter((v) => sign * v > 1).length >= 4) {
          out.push({ rule: 'fourOfFive1sigma', index: i, description: '4 из 5 подряд за 1σ с одной стороны' });
          break;
        }
      }
    }
  }
  return out;
}

/**
 * Sum of the MARGINAL probabilities of the rules firing at a single point.
 *
 * This is NOT 1/ARL for a set of several rules, and the two must not be confused.
 * The rule windows overlap (neighbouring positions check almost the same points),
 * the events are strongly correlated, so the sum of probabilities OVERSTATES the
 * alarm rate. Measurement (3000 trials, a stable normal stream):
 *
 * | set | ARL to first signal | 1/sum of marginals | overstatement |
 * |---|---|---|---|
 * | "beyond 3σ" only | 369.2 | 370.4 | 1.00 — one rule, no overlap |
 * | four WE rules | **91.5** | 53.0 | **1.73×** |
 * | the same + "6 monotone" | 77.2 | 46.2 | 1.67× |
 *
 * For a single rule the value equals 1/ARL exactly; for combinations use
 * `IN_CONTROL_ARL`, which holds MEASURED values.
 *
 * Contribution of the individual rules (the price of sensitivity):
 * "beyond 3σ" 2·Φ(−3) ≈ 0.0027 · "8 in a row" 2·(1/2)⁸ ≈ 0.0078 ·
 * "6 monotone" 2/6! ≈ 0.0028 · "2 of 3 beyond 2σ" and "4 of 5 beyond 1σ" — same order.
 */
export function expectedFalseAlarmRate(rules: readonly SpcRule[]): number {
  const p2s = normCdf(-2); // share of points beyond 2σ on ONE side
  const p1s = normCdf(-1); // the same for 1σ
  const per: Record<SpcRule, number> = {
    beyond3sigma: 2 * normCdf(-3),
    run8: 2 * 0.5 ** 8,
    trend6: 2 / 720,
    /**
     * The implementation requires the SIGNALLING point itself to be beyond the
     * threshold (see `detectRules`), so the probability is computed for the last
     * point of the window: it is beyond the threshold AND enough of the previous
     * ones are. A formula without this condition disagrees with the measurement by
     * 1.5× for "2 of 3" and 1.18× for "4 of 5".
     */
    twoOfThree2sigma: 2 * p2s * (1 - (1 - p2s) ** 2),
    fourOfFive1sigma: 2 * p1s * (4 * p1s ** 3 * (1 - p1s) + p1s ** 4),
  };
  let sum = 0;
  for (const r of new Set(rules)) sum += per[r];
  return sum;
}

/**
 * MEASURED average run lengths to the first false signal (in-control).
 *
 * `single` agrees with the closed form (369.2 vs 370.4), `we4` — 91.5 against
 * the published 91.75 (Champ & Woodall, Technometrics 29(4), 1987). The value
 * 91.25 sometimes quoted is confirmed neither by an independent measurement nor
 * by the sources.
 */
export const IN_CONTROL_ARL = {
  /** "point beyond 3σ" only */
  single: 370.4,
  /** the four Western Electric rules */
  we4: 91.5,
  /** the same plus "6 monotone" (Nelson's rule) */
  we4WithTrend: 77.2,
  /**
   * The set used to judge stability in `capability`: "beyond 3σ" + "8 in a row" +
   * "6 monotone". Measured over 800 trials — 125.4.
   */
  stabilityRules: 125.4,
} as const;

export interface Capability {
  /** potential capability from σ_within */
  cp: number;
  cpk: number;
  /** actual performance from σ_overall (what the customer sees) */
  pp: number;
  ppk: number;
  sigmaWithin: number;
  sigmaOverall: number;
  /**
   * Whether Cpk is valid at all. Cpk is defined ONLY for a process in statistical
   * control: on an unstable series it describes the past but promises nothing
   * about the future — which is what it is computed for.
   */
  stable: boolean;
  warning?: string;
}

/**
 * Capability indices with an EXPLICIT separation of the two sigmas.
 *
 * Cp/Cpk use σ_within (the potential of the process if drift were removed),
 * Pp/Ppk use σ_overall (what the customer gets). Their gap is the measure of how
 * much loss instability causes. Showing only Cpk means reporting potential
 * instead of fact.
 */
export function capability(values: readonly number[], lsl: number, usl: number): Capability {
  if (values.length < 2) throw new Error('capability: нужно ≥ 2 точек');
  if (!(usl > lsl)) throw new Error('capability: верхняя граница допуска должна быть больше нижней');
  const lim = xmrLimits(values);
  const sigmaWithin = sigmaFromMr(lim.mrBar);
  const n = values.length;
  const mean = values.reduce((a, b) => a + b, 0) / n;
  const sigmaOverall = Math.sqrt(values.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1));
  const idx = (sigma: number): { c: number; ck: number } => {
    if (!(sigma > 0)) return { c: Number.POSITIVE_INFINITY, ck: Number.POSITIVE_INFINITY };
    return {
      c: (usl - lsl) / (6 * sigma),
      ck: Math.min((usl - mean) / (3 * sigma), (mean - lsl) / (3 * sigma)),
    };
  };
  const within = idx(sigmaWithin);
  const overall = idx(sigmaOverall);
  const rules: SpcRule[] = ['beyond3sigma', 'run8', 'trend6'];
  const signals = sigmaWithin > 0 ? detectRules(values, { center: lim.xBar, sigma: sigmaWithin }, rules) : [];
  /**
   * Firings are MERGED into episodes. `detectRules` returns one firing per
   * position, and one long run produces a dozen of them (measured: 20 identical
   * points → `run8` fires 13 times), whereas the ARL counts events BEFORE THE
   * FIRST signal. Comparing these directly would compare different units.
   */
  const episodes = signals.reduce<number[]>((acc, sig) => {
    const last = acc[acc.length - 1];
    if (last === undefined || sig.index > last + 1) acc.push(sig.index);
    else acc[acc.length - 1] = sig.index;
    return acc;
  }, []).length;
  /**
   * "Stable" does NOT mean "not a single signal in the whole history".
   *
   * On a stable series of 300 points a false alarm is practically inevitable —
   * the 3σ rule alone gives one per 370 points, and three rules together ≈ one
   * per 75. Requiring zero would declare ANY sufficiently long series unstable,
   * i.e. teach exactly the misconception this module argues against ("a rule
   * fired" ≠ "something happened").
   *
   * We compare the observed number of signals with the EXPECTED background, with
   * a Poisson 3σ margin. The expected rate of each rule is known analytically.
   */
  /**
   * The background uses the MEASURED ARL for EXACTLY THIS set of rules. Two errors
   * must be avoided at once: taking the constant for the five-rule set (77.2)
   * while three rules are checked (measured: 125.4), and comparing different
   * units — firings versus events-before-first-signal. The two cancel each other,
   * so a wrong number can "work" by accident.
   */
  const expected = values.length / IN_CONTROL_ARL.stabilityRules;
  const threshold = expected + 3 * Math.sqrt(Math.max(expected, 1));
  /**
   * An outlier is judged by HOW FAR it is, adjusted for the series length.
   *
   * A lax threshold swallows a point at 7.2σ in a series of 60 ("process in
   * control", Cpk handed out silently). The opposite extreme is wrong too: "any
   * point beyond 3σ" on a series of 300 fires in more than half the cases on an
   * IDEAL process — 1−(1−0.0027)³⁰⁰ ≈ 55%, and then no process is ever stable.
   *
   * The right question: could the FARTHEST observation have appeared by chance in
   * a series of this length. The expected number of points beyond |z| is
   * `n·2Φ(−|z|)`; if it is below 0.01, chance does not explain it. For 7.2σ at
   * n=60 this gives 3.6e−11 — a special cause; for 3.2σ on 300 points — 0.41,
   * i.e. an ordinary event.
   */
  const maxZ = sigmaWithin > 0
    ? values.reduce((m, v) => Math.max(m, Math.abs((v - lim.xBar) / sigmaWithin)), 0)
    : 0;
  const expectedBeyond = values.length * 2 * normCdf(-maxZ);
  const outlier = maxZ > 3 && expectedBeyond < 0.01;
  const stable = !outlier && episodes <= threshold;
  return {
    cp: within.c,
    cpk: within.ck,
    pp: overall.c,
    ppk: overall.ck,
    sigmaWithin,
    sigmaOverall,
    stable,
    ...(stable
      ? {}
      : {
          warning:
            `Процесс НЕ статистически управляем (${episodes} эпизод(ов) сигналов` +
            `${outlier ? `, включая выброс ${maxZ.toFixed(1)}σ — случайно такой не появляется` : ''}) — Cpk здесь не имеет ` +
            'предсказательной силы: он описывает прошлое, а обещать будущее может только стабильный процесс.',
        }),
  };
}

/**
 * Deming's funnel: the variance of the result under each intervention rule.
 * Exact algebra, no simulation needed.
 *
 * - rule 1 (do not touch): `σ²`;
 * - rule 2 (compensate for the last deviation): `X_k = ε_k − ε_(k−1)` ⇒ **2σ²**;
 * - rule 4 (aim at where the last one landed): a random walk, `n·σ²`.
 *
 * This is measurable tampering: intervening in a stable process is not
 * "neutral", it DOUBLES the spread — and the number leaves nothing to argue about.
 */
export function funnelVariance(rule: 1 | 2 | 4, sigma2: number, steps = 1): number {
  if (!(sigma2 >= 0)) throw new Error('funnelVariance: σ² должно быть ≥0');
  if (rule === 1) return sigma2;
  if (rule === 2) return 2 * sigma2;
  if (!(Number.isInteger(steps) && steps >= 1)) throw new Error('funnelVariance: число шагов должно быть целым ≥1');
  return steps * sigma2;
}
