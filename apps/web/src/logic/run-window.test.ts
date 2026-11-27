/**
 * THE WARM-UP RECOMMENDATION COULD NOT BE APPLIED.
 *
 * The diagnostics measures that the default warm-up is not enough (at ρ=0.95 ≈2 850 is needed
 * against 1 000), but the warm-up lived in the store as a constant without a setter — i.e. the diagnosis
 * could be read and could not be acted on.
 *
 * The locks here are on the execution, not on the text: after applying, THE RUN REALLY
 * goes over another window, and this is visible in the export header. A check "the store holds
 * a number" would prove nothing: between the store and the engine stands `run()`, which
 * assembles `RunCfg` itself — exactly where the application could get lost.
 *
 * The button itself is checked in a live browser: it appears only after
 * the diagnostics is started, i.e. requires a click, while a server render gives
 * the initial store state and the panel's local `useState` is null.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { simulate } from '@ops/core';
import {
  useSandboxStore, SANDBOX_DEFAULTS, MIN_OBSERVED_WINDOW, SANDBOX_TELEMETRY_POINTS,
} from '../sandbox-store.js';
import { toNetworkCfg } from './sandbox.js';

const S = () => useSandboxStore.getState();

describe('Ф51-Б2: окно прогона задаётся человеком и доезжает до движка', () => {
  beforeEach(() => {
    S().reset();
    useSandboxStore.setState({
      warmup: SANDBOX_DEFAULTS.warmup,
      horizon: SANDBOX_DEFAULTS.horizon,
      result: null,
      // adding replications for precision is not the subject of this file (precision/rep-pool/compare-auto/ops-run guard it): with it this file takes
      // 16 s instead of 0.5 s, and under the load of the full run exceeds the 15 s limit
      autoPrecision: false,
    });
  });

  it('сцена не вырождена: по умолчанию стоит прогрев 1000 из дефолтов', () => {
    expect(S().warmup).toBe(1_000);
    expect(S().horizon).toBe(8_000);
  });

  it('🔴 применение прогрева доезжает до ПРОГОНА, а не только до стора', async () => {
    const window0 = S().horizon - S().warmup;
    await S().run();
    const before = S().result!;
    expect(before.meta.warmup).toBe(1_000);

    S().setRunWindow(2_850, 2_850 + window0);
    // the result of the old window must die: otherwise the screen shows numbers of two runs
    expect(S().result).toBeNull();

    await S().run();
    const after = S().result!;
    expect(after.meta.warmup).toBe(2_850);
    expect(after.meta.horizon).toBe(2_850 + window0);
    // the observation window survived — the honest start was not paid for with precision
    expect(after.meta.horizon - after.meta.warmup).toBe(window0);
    // and this is ANOTHER run, not the same one with a rewritten header
    expect(after.ctx.reps[0]!.leadMean).not.toBe(before.ctx.reps[0]!.leadMean);

    /**
     * AN INDEPENDENT ROUTE. The check above is blind to a substitution of the warm-up itself:
     * the mutation "the engine is called with the default warmup" SURVIVED it — the horizon
     * did change, and the numbers honestly diverged. So the store result is compared with
     * a direct engine call on THE SAME window: a bit-for-bit match proves that
     * the run went over exactly the declared warm-up, not over a constant.
     */
    const direct = simulate(toNetworkCfg(S().net), {
      seed: S().seed,
      replication: 0,
      warmup: 2_850,
      horizon: 2_850 + window0,
      telemetry: { bucket: (window0) / SANDBOX_TELEMETRY_POINTS },
    });
    expect(after.ctx.reps[0]!.leadMean).toBe(direct.leadMean);
    expect(after.ctx.reps[0]!.throughput).toBe(direct.throughput);
  });

  it('🔴 при ОДНОМ горизонте разный прогрев обязан давать разные числа', async () => {
    S().setRunWindow(500, 9_000);
    await S().run();
    const short = S().result!.ctx.reps[0]!.leadMean;

    S().setRunWindow(4_000, 9_000);
    await S().run();
    const long = S().result!.ctx.reps[0]!.leadMean;

    // if the run takes the warm-up from a constant, both numbers match bit for bit:
    // seed, network and horizon are the same here, ONLY the warm-up differs
    expect(long).not.toBe(short);
  });

  it('окно наблюдения не может схлопнуться: горизонт поднимается, и об этом СКАЗАНО', () => {
    S().setRunWindow(9_000, 9_000);
    expect(S().warmup).toBe(9_000);
    expect(S().horizon).toBe(9_000 + MIN_OBSERVED_WINDOW);
    expect(S().message).toContain('горизонт поднят');
    // a silent clamp would be worse than a refusal: the person would think they measure 9000
    expect(S().message).toContain(String(9_000 + MIN_OBSERVED_WINDOW));
  });

  it('обычное применение тоже называет числа, а не «готово»', () => {
    S().setRunWindow(2_000, 9_000);
    expect(S().message).toContain('2000');
    expect(S().message).toContain('9000');
    expect(S().message).toContain('7000'); // observation
  });

  it('мусор на входе не двигает окно (нечисло — не «ноль»)', () => {
    S().setRunWindow(Number.NaN, 12_000);
    expect(S().warmup).toBe(1_000);
    expect(S().horizon).toBe(8_000);
    S().setRunWindow(500, Number.POSITIVE_INFINITY);
    expect(S().warmup).toBe(1_000);
  });

  it('смена окна пересчитывает бюджет событий, а не оставляет чужой', () => {
    const before = S().issues;
    S().setRunWindow(0, 4_000_000);
    // on a huge horizon the validator must speak up about the budget
    expect(S().issues).not.toEqual(before);
    expect(JSON.stringify(S().issues)).toMatch(/событ|бюджет/i);
  });
});
