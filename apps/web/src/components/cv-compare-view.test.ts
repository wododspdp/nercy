/**
 * WIRING OF THE cv COMPARISON — THE FOURTH CONSUMER OF THE WINDOW.
 *
 * BASELINE: a `throw` in the body of `CvCompare` survived the whole suite — nothing
 * executed the component. Its numbers are computed by the pure
 * `compareSourceCv`, which is covered by its own tests; what was not checked
 * is exactly that the panel PRINTS those numbers.
 *
 * The second debt is window freshness. The report lives in the panel's local
 * state, while the panel reads the window live from the store: after a window
 * change the table stayed from the old run and said nothing about it. Three
 * neighbouring panels got `window-freshness` earlier, this one was forgotten.
 *
 * All numbers here come from the REAL `compareSourceCv`, not literals.
 * JSX is not written on purpose: the runner collects only `*.test.ts`.
 */
import { describe, it, expect } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { buildCvReport, compareSourceCv, cvVerdict } from '../logic/cv-compare.js';
import { SANDBOX_SINK, fmtMetric, type SandboxNet } from '../logic/sandbox.js';
import type { RunWindow } from '../logic/window-freshness.js';
import { CvCompareView } from './SandboxPanel.js';

const net: SandboxNet = {
  source: { lambda: 0.7, cv: 1 },
  stations: [
    { id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] },
  ],
};
/** A network with ρ ≥ 1: there is nothing to compare cv on, and the verdict must say so. */
const overloaded: SandboxNet = {
  source: { lambda: 1.4, cv: 1 },
  stations: [
    { id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] },
  ],
};

const WINDOW: RunWindow = { warmup: 1_000, horizon: 30_000 };
const RUN = { seed: 20260728, replications: 6, ...WINDOW };

const cmp = compareSourceCv(net, [1, 3], RUN);
const cmpUnstable = compareSourceCv(overloaded, [1, 3], RUN);

function render(patch: Partial<Parameters<typeof CvCompareView>[0]> = {}): string {
  return renderToStaticMarkup(createElement(CvCompareView, {
    report: { cmp, window: WINDOW },
    current: WINDOW,
    busy: false,
    error: '',
    onRun: () => undefined,
    ...patch,
  }));
}

describe('сцены настоящие', () => {
  it('обычная сеть устойчива, перегруженная — нет', () => {
    expect(cmp.unstable).toBe(false);
    expect(cmpUnstable.unstable).toBe(true);
    expect(cmpUnstable.maxRho).toBeGreaterThanOrEqual(1);
  });
});

describe('🔴 числа сравнения доезжают до экрана', () => {
  it('обе строки таблицы с их cv и всеми четырьмя метриками', () => {
    const html = render();
    for (const r of cmp.rows) {
      expect(html).toContain(`<b>${r.cv}</b>`);
      expect(html).toContain(`<td>${fmtMetric(r.leadP50, 1)}</td>`);
      expect(html).toContain(`<td>${fmtMetric(r.leadP95, 1)}</td>`);
      expect(html).toContain(`<td>${fmtMetric(r.maxLq, 1)}</td>`);
      expect(html).toContain(`<td>${fmtMetric(r.throughput, 3)}</td>`);
    }
  });

  it('вердикт печатается ДОСЛОВНО тот, что вернула чистая функция', () => {
    expect(render()).toContain(cvVerdict(cmp));
  });

  it('🔴 при ρ≥1 на экране стоит отказ сравнивать, а не «во столько-то раз хуже»', () => {
    const html = render({ report: { cmp: cmpUnstable, window: WINDOW } });
    expect(html).toContain('Сравнивать нечего');
    expect(html).toContain(cmpUnstable.maxRho.toFixed(2));
    expect(html).not.toContain('Разброс прихода стоит ×');
  });

  it('пока не считали — ни таблицы, ни подписи; кнопка есть', () => {
    const html = render({ report: null });
    expect(html).toContain('сравнить cv=1 и cv=3');
    expect(html).not.toContain('cv-window');
    expect(html).not.toContain(cvVerdict(cmp));
  });

  it('ошибка счёта видна, а не уходит в консоль', () => {
    const html = render({ report: null, error: 'сеть не собирается' });
    expect(html).toContain('⛔ сеть не собирается');
  });

  it('во время счёта кнопка отключена и говорит об этом', () => {
    const html = render({ busy: true });
    expect(html).toContain('disabled');
    expect(html).toContain('считаю…');
  });
});

describe('🔴 числа и их окно нельзя рассинхронизировать', () => {
  it('окно отчёта — ровно то, которым считали, а не «текущее»', () => {
    const rep = buildCvReport(net, [1, 3], RUN);
    expect(rep.window).toEqual({ warmup: RUN.warmup, horizon: RUN.horizon });
    // the numbers are the same as a direct call gives — the wrapper substitutes nothing
    expect(rep.cmp.rows.map((r) => r.leadP95)).toEqual(cmp.rows.map((r) => r.leadP95));
  });

  it('другое окно → И числа другие, И подпись другая (вместе, не порознь)', () => {
    const other = buildCvReport(net, [1, 3], { ...RUN, warmup: 500, horizon: 12_000 });
    expect(other.window).toEqual({ warmup: 500, horizon: 12_000 });
    expect(other.cmp.rows[0]!.leadP95).not.toBe(cmp.rows[0]!.leadP95);
  });

  it('счёт не состоялся — отчёта нет целиком, а не «числа без окна»', () => {
    // event budget: the comparison runs twice as many runs as an ordinary run
    expect(() => buildCvReport(net, [1, 3], { ...RUN, horizon: 50_000_000 })).toThrow();
  });
});

describe('🔴 окно отчёта — на экране всегда, расхождение — предупреждением', () => {
  /** The text of EXACTLY the window caption, without neighbours: the mismatch banner names both
   *  windows itself, and `toContain` over the whole markup found the numbers in IT. */
  const windowLine = (html: string): string => {
    const i = html.indexOf('cv-window');
    expect(i, 'подписи окна нет вовсе').toBeGreaterThan(0);
    const from = html.indexOf('>', i) + 1;
    return html.slice(from, html.indexOf('</div>', from));
  };

  it('своё окно названо ЧИСЛАМИ без клика, даже когда всё свежо', () => {
    const html = render();
    expect(html).toContain('cv-window');
    expect(windowLine(html)).toContain('прогрев 1000');
    expect(windowLine(html)).toContain('горизонт 30000');
    expect(html).not.toContain('cv-stale');
  });

  it('🔴 подпись берёт окно ОТЧЁТА, а не текущее окно прогона', () => {
    /* The mutation `cmpWindow.warmup` → `current.warmup` SURVIVED the suite.
       The "all fresh" scene is degenerate (the windows are equal, the branches
       indistinguishable), and the mismatch scene was checked with `toContain` over
       the whole markup — both numbers were found inside the staleWindowNote banner,
       which names both windows itself. The caption for which the numbers and the
    window were put into one object could lie. */
    /* The numbers of the current window are chosen so as NOT TO BE a substring of the
       report numbers: the first version asserted `not.toContain('3000')` with a horizon
       of 30000 — the check failed on its own substring, not on the defect. */
    const line = windowLine(render({ current: { warmup: 777, horizon: 12_345 } }));
    expect(line).toContain('прогрев 1000');    // the window the report was computed on
    expect(line).toContain('горизонт 30000');
    expect(line).not.toContain('777');         // the current window does not get here
    expect(line).not.toContain('12345');
  });

  it('🔴 РЕПРО: окно сменили после счёта → отчёт помечен, и ОБА окна названы', () => {
    const html = render({ current: { warmup: 3_000, horizon: 10_000 } });
    expect(html).toContain('cv-stale');
    expect(html).toContain('прогрев 1000, горизонт 30000'); // what it was computed on
    expect(html).toContain('прогрев 3000, горизонт 10000'); // what is set now
    expect(html).toContain('пересчитай');
  });

  it('сменился только прогрев — этого уже достаточно для пометки', () => {
    expect(render({ current: { warmup: 1_001, horizon: 30_000 } })).toContain('cv-stale');
  });

  it('сменился только горизонт — тоже', () => {
    expect(render({ current: { warmup: 1_000, horizon: 30_001 } })).toContain('cv-stale');
  });
});
