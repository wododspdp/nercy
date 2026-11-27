/**
 * WIRING OF THE WARM-UP PANEL.
 *
 * A `throw` was inserted into the bodies of `RunLengthPanel`,
 * `SensitivityPanel` and `RunExportPanel` — the full suite of 3260 tests gave THE SAME
 * result and not a single mention: nothing executed the components. The button's
 * decision lived in the pure `warmup-apply.ts` and was locked by mutations, but that
 * the panel CALLS this decision and prints its numbers was not checked.
 *
 * Here the pure `WarmupDiagnosisView` is rendered (`renderToStaticMarkup`,
 * the `node` environment) — the same technique as `BalanceView` and `DistributionView`.
 * JSX is not written in the test on purpose: the runner collects only `*.test.ts`, and a
 * `.tsx` file would simply not run — the "proof" would exist without ever
 * having executed.
 */
import { describe, it, expect } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { WarmupDiagnosisView } from './RunLengthPanel.js';
import { planWarmupApply, warmupApplyLabel } from '../logic/warmup-apply.js';
import type { WarmupDiagnosis } from '../logic/run-length.js';
import { mser, welchTruncation } from '@ops/analytic';

function diag(patch: Partial<WarmupDiagnosis>): WarmupDiagnosis {
  return {
    verdict: 'warmup-found',
    recommendedWarmup: 2_850,
    mserTime: 2_850,
    welchTime: 2_100,
    agree: true,
    // the nested method reports come from REAL functions, not invented literals:
    // the panel prints their verdicts verbatim, and a fake would check a fake
    mser: mser([]),
    welch: welchTruncation([]),
    lines: ['строка разбора один', 'строка разбора два'],
    advice: { configured: 1_000, ratio: 2.85, text: '' },
    ...patch,
  } as WarmupDiagnosis;
}

const CURRENT = { warmup: 1_000, horizon: 8_000 };

/** Renders the panel exactly as `RunLengthPanel` assembles it. */
function render(d: WarmupDiagnosis, current = CURRENT, running = false): string {
  const plan = planWarmupApply(d, current);
  return renderToStaticMarkup(createElement(WarmupDiagnosisView, {
    diag: d,
    warmup: current.warmup,
    plan,
    planLabel: warmupApplyLabel(plan, { horizon: current.horizon }),
    running,
    onApply: () => undefined,
  }));
}

describe('проводка: панель печатает числа ИЗ модуля решения', () => {
  it('кнопка несёт рекомендованный прогрев, а подпись — цену', () => {
    const html = render(diag({}));
    expect(html).toContain('Применить прогрев 2850');
    expect(html).toContain('окно наблюдения 7000');
    expect(html).toContain('9850'); // the new horizon is the one the module returned
  });

  it('🔴 «задано» берётся из ЖИВОГО прогрева, а не из снимка диагностики', () => {
    // the snapshot says "set 1000", while the run already has 2850 — the screen must
    // show the latter, otherwise it argues with itself
    const html = render(diag({}), { warmup: 2_850, horizon: 9_850 });
    expect(html).toContain('задано ');
    // ⚠ the substring "set 1000" DOES NOT WORK as a check: between the word and the number
    //   stands a <span>, and no such string exists in the honest markup or in the mutant one
    //   (the mutation "print the snapshot" survived it). We check the NUMBER IN THE CELL.
    expect(html).toMatch(/>2850</);
    expect(html).not.toMatch(/>1000</); // the diagnosis snapshot does not reach the screen
    expect(html).toContain('1.0×'); // the ratio is recomputed from the live number
  });

  it('🔴 при «на режим не вышла» кнопки НЕТ, но причина названа', () => {
    const html = render(diag({ verdict: 'not-reached', recommendedWarmup: 24_000 }));
    expect(html).not.toContain('Применить прогрев');
    expect(html).toMatch(/длина пилота|не нашла/);
  });

  it('во время прогона кнопка отключена', () => {
    expect(render(diag({}), CURRENT, true)).toContain('disabled');
    expect(render(diag({}), CURRENT, false)).not.toContain('disabled');
  });

  it('вердикт и разбор двух методов доезжают до экрана', () => {
    const html = render(diag({ mserTime: 2_850, welchTime: 2_100 }));
    expect(html).toContain('разгон найден');
    expect(html).toContain('2850');
    expect(html).toContain('2100');
    expect(html).toContain('строка разбора один');
    expect(html).toContain('два независимых метода согласны');
  });

  it('расхождение методов названо словами, а не только цветом', () => {
    const html = render(diag({ agree: false }));
    expect(html).toContain('методы расходятся');
  });
});
