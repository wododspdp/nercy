/**
 * "Holds" in the sensitivity tab and in the report — on ONE input.
 *  • the tab's tornado uses the same `robustTornadoCfg` as the report (mark ranges, weak marks first under the limit):
 *    with more levers than the limit, different numbers used to get into the tornado;
 *  • on the same metric / shift / R the tab's tornado = the report's tornado, "what to measure" — verbatim the same;
 *  • the input matches and the report is computed — the tab shows the report's conclusion (with the input spread) verbatim;
 *    it does not match — its own, labelled with the input and how it differs from the report; the label is in the report too.
 */
import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { planTornado, runTornado, TORNADO_MAX_PARAMS } from '../logic/sensitivity.js';
import { tornadoCfg } from '../logic/sensitivity-view.js';
import { modelRobustnessOf, robustBasis, robustTornadoCfg, sensRobustness, tornadoRobustness, ROBUST_METRIC, ROBUST_SHIFT_PCT } from '../logic/report-sections.js';
import { robustnessLines } from '../logic/robustness.js';
import { setMark } from '../logic/param-marks.js';
import { SANDBOX_SINK, type SandboxNet } from '../logic/sandbox.js';
import { SensitivityView } from './SensitivityPanel.js';
import { OnePagerView } from './SandboxPanel.js';
import { onePagerFromRun } from '../logic/onepager-run.js';
import { useSandboxStore } from '../sandbox-store.js';

const W = { seed: 7, warmup: 100, horizon: 3000 };
const R = 3;

/** A small network with an interview range: the tornado runs over the range, the input has spread. */
const SMALL: SandboxNet = setMark({
  source: { lambda: 1, cv: 1 },
  stations: [
    { id: 'A', serviceMean: 0.6, serviceCv: 1, servers: 1, out: [{ to: 'B', prob: 1 }] },
    { id: 'B', serviceMean: 0.5, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] },
  ],
}, 'A.serviceMean', { tag: 'interview', lo: 0.5, hi: 0.8 });

/** More levers than the limit: all numbers are measured, except the time of the LAST step ("conditional"). */
function wide(): SandboxNet {
  const n = 7;
  let net: SandboxNet = {
    source: { lambda: 0.5, cv: 1 },
    stations: Array.from({ length: n }, (_x, i) => ({
      id: `S${i}`, serviceMean: 0.3, serviceCv: 1, servers: 1, out: [{ to: i + 1 < n ? `S${i + 1}` : SANDBOX_SINK, prob: 1 }],
    })),
  };
  net = setMark(net, 'source.lambda', { tag: 'measured' });
  net = setMark(net, 'source.cv', { tag: 'measured' });
  for (let i = 0; i < n; i++) for (const f of ['serviceMean', 'serviceCv', 'servers']) net = setMark(net, `S${i}.${f}`, { tag: 'measured' });
  return setMark(net, `S${n - 1}.serviceMean`, { tag: 'assumed' });
}

describe('Б-301: один вход торнадо', () => {
  it('конфиг вкладки и «Отчёта» — один (слабые метки первыми); дефолт метрики и сдвига — как у «Отчёта»', () => {
    const tab = robustTornadoCfg({ ...W, R }, ROBUST_METRIC, ROBUST_SHIFT_PCT);
    expect(tab.markPriority).toBe(true);
    expect(tab).toEqual({ ...tornadoCfg({ ...W, R }), markPriority: true });
    expect(robustTornadoCfg({ ...W, R })).toEqual(tab);
  });

  it('рычагов сверх лимита: без приоритета слабое число отрезалось — теперь вкладка берёт то же, что «Отчёт»', () => {
    const net = wide();
    const weak = 'S6.tau';
    const old = planTornado(net, tornadoCfg({ ...W, R }));
    const now = planTornado(net, robustTornadoCfg({ ...W, R }));
    expect(old.params.length + old.dropped.length).toBeGreaterThan(TORNADO_MAX_PARAMS);
    expect(old.params.map((p) => p.id)).not.toContain(weak);
    expect(now.params.map((p) => p.id)).toContain(weak);
    // and the report uses the same input: its tornado has the weak number, the levers are the same as in the tab
    const { rep } = modelRobustnessOf(net, W, 2);
    expect(rep.entries.map((e) => e.param.id).sort()).toEqual(planTornado(net, robustTornadoCfg({ ...W, R: 2 })).params.map((p) => p.id).sort());
    expect(rep.entries.map((e) => e.param.id)).toContain(weak);
  }, 120_000);

  it('на одинаковом входе «что измерить» вкладки и «Отчёта» — дословно одно; торнадо — тот же', () => {
    const { rep, robustness } = modelRobustnessOf(SMALL, W, R);
    const tabRep = runTornado(SMALL, robustTornadoCfg({ ...W, R }, ROBUST_METRIC, ROBUST_SHIFT_PCT));
    expect(tabRep).toEqual(rep);
    const own = tornadoRobustness(SMALL, tabRep)!;
    expect(robustnessLines(own).measure).toEqual(robustnessLines(robustness!).measure);
    expect(robustness!.input).not.toBeNull();
  });
});

describe('Б-301: что показывает вкладка', () => {
  const { robustness: report } = modelRobustnessOf(SMALL, W, R);
  const own = tornadoRobustness(SMALL, runTornado(SMALL, robustTornadoCfg({ ...W, R })))!;
  const tab = { metric: ROBUST_METRIC, shiftPct: ROBUST_SHIFT_PCT, R };

  it('вход совпал и «Отчёт» посчитан — его вывод дословно (с разбросом входа), подпись «тот же вход»', () => {
    const s = sensRobustness(own, tab, { robust: report, R });
    expect(s.same).toBe(true);
    expect(s.robust).toBe(report);
    expect(s.basis).toContain('Тот же вход, что в «Отчёте»');
    expect(s.basis).toContain(`все вилки сразу (${report!.input!.samples} наборов)`);
  });

  it('не совпал по метрике, сдвигу, R или «Отчёт» не посчитан — свой, подпись называет оба входа', () => {
    for (const [t, rep] of [
      [{ ...tab, metric: 'leadP95' as const }, { robust: report, R }],
      [{ ...tab, shiftPct: 20 }, { robust: report, R }],
      [{ ...tab, R: R + 1 }, { robust: report, R }],
      [tab, null],
      [tab, { robust: null, R }],
    ] as const) {
      const s = sensRobustness(own, t, rep);
      expect(s.same).toBe(false);
      expect(s.robust).toBe(own);
      expect(s.basis).toMatch(/^Вход: торнадо по вилкам меток/);
      expect(s.basis).toContain('без разброса «все вилки сразу»');
      expect(s.basis).toContain('В «Отчёте» — другой');
    }
  });

  it('подпись входа — одной формулой у вкладки и у «Отчёта»', () => {
    expect(robustBasis({ metric: 'leadMean', shiftPct: 10, R: 3, inputSamples: 16 })).toBe('Вход: торнадо по вилкам меток («среднее время в системе», без вилки — сдвиг ±10 %, R=3, слабые метки первыми) + все вилки сразу (16 наборов).');
    expect(robustBasis({ metric: 'leadP95', shiftPct: 20, R: 4, inputSamples: null })).toBe('Вход: торнадо по вилкам меток («p95 времени в системе», без вилки — сдвиг ±20 %, R=4, слабые метки первыми); без разброса «все вилки сразу».');
  });

  it('рендер: подпись под блоком вкладки и в строке «Отчёта» (только когда посчитано)', () => {
    const CFG = robustTornadoCfg({ ...W, R });
    const s = sensRobustness(own, { ...tab, metric: 'leadP95' }, { robust: report, R });
    const h = renderToStaticMarkup(createElement(SensitivityView, {
      plan: planTornado(SMALL, CFG), staleNote: null, seed: W.seed, warmup: W.warmup, horizon: W.horizon, metric: 'leadMean', shiftPct: 10, R,
      busy: false, msg: '', rep: runTornado(SMALL, CFG), vd: null, split: null, robust: s.robust, robustBasis: s.basis,
      onMetric: () => undefined, onShiftPct: () => undefined, onR: () => undefined, onRun: () => undefined,
    }));
    expect(h).toMatch(/data-testid="sens-robust-basis">Вход: торнадо по вилкам меток/);
    const input = onePagerFromRun({ net: SMALL, result: null, economics: useSandboxStore.getState().economics, decision: null, run: { ...W, replications: R }, title: 'О', date: 'x', anonymize: false });
    const basis = robustBasis({ metric: 'leadMean', shiftPct: 10, R, inputSamples: 16 });
    const page = (st: 'fresh' | 'none'): string => renderToStaticMarkup(createElement(OnePagerView, { input, onToggle: () => {}, onPrint: () => {}, onMarkdown: () => {}, extrasState: st, onCompute: () => {}, robustBasis: basis }));
    expect(page('fresh')).toContain('data-report-robust-basis=""');
    expect(page('fresh')).toContain('вход — торнадо по вилкам меток');
    expect(page('none')).not.toContain('data-report-robust-basis');
  });
});
