/**
 * "What the conclusion rests on / what to measure next" — in the sensitivity tab too.
 * The same `modelRobustness` (the shared module), on the tornado of THIS tab — no second computation; the tornado refused — no block.
 */
import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { SensitivityView } from './SensitivityPanel.js';
import { planTornado, runTornado } from '../logic/sensitivity.js';
import { tornadoCfg } from '../logic/sensitivity-view.js';
import { tornadoRobustness } from '../logic/report-sections.js';
import { modelRobustness, robustnessLines } from '../logic/robustness.js';
import { setMark } from '../logic/param-marks.js';
import { SANDBOX_SINK, type SandboxNet } from '../logic/sandbox.js';

const base: SandboxNet = {
  source: { lambda: 1, cv: 1 },
  stations: [
    { id: 'A', serviceMean: 0.6, serviceCv: 1, servers: 1, out: [{ to: 'B', prob: 1 }] },
    { id: 'B', serviceMean: 0.5, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] },
  ],
};
// the range at A is an interview: the tornado runs to the range edges, "holds" names it
const NET = setMark(base, 'A.serviceMean', { tag: 'interview', lo: 0.5, hi: 0.8 });
const CFG = tornadoCfg({ seed: 7, R: 3, warmup: 100, horizon: 3000 });
const REP = runTornado(NET, CFG);

const html = (robust: ReturnType<typeof tornadoRobustness> | undefined, rep = REP): string => renderToStaticMarkup(createElement(SensitivityView, {
  plan: planTornado(NET, CFG), staleNote: null, seed: CFG.seed, warmup: CFG.warmup, horizon: CFG.horizon, metric: 'leadMean', shiftPct: 10, R: CFG.R,
  busy: false, msg: '', rep, vd: null, split: null, ...(robust !== undefined ? { robust } : {}),
  onMetric: () => undefined, onShiftPct: () => undefined, onR: () => undefined, onRun: () => undefined,
}));

describe('Б-280: robustness во вкладке «Чувствительность»', () => {
  it('тот же modelRobustness по торнадо вкладки (без разброса входа)', () => {
    const r = tornadoRobustness(NET, REP)!;
    expect(r).toEqual(modelRobustness(NET, REP, null));
    expect(r.checked).toContain('A.serviceMean');
    expect(r.input).toBeNull();
  });

  it('блок печатает строки robustnessLines дословно: держится и что измерить', () => {
    const r = tornadoRobustness(NET, REP)!;
    const l = robustnessLines(r);
    const h = html(r);
    expect(h).toContain('data-testid="sens-robustness"');
    expect(h).toContain(`data-holds="${r.holds ? 'yes' : 'no'}"`);
    const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#x27;');
    for (const x of l.holds) expect(h).toContain(esc(x));
    // the condition line is a substring of the heading, so also by items: each line is its own <li>
    const holdsUl = /data-testid="sens-robust-holds">([\s\S]*?)<\/ul>/.exec(h)![1]!;
    expect([...holdsUl.matchAll(/<li>([\s\S]*?)<\/li>/g)].map((m) => m[1])).toEqual(l.holds.map(esc));
    expect(l.holds.length).toBeGreaterThan(1);
    expect(l.measure.length).toBeGreaterThan(0);
    for (const x of l.measure) expect(h).toContain(esc(x));
    expect(h).toContain('A.serviceMean');
  });

  it('не посчитано (prop нет / null) — блока нет; торнадо отказано — tornadoRobustness null', () => {
    expect(html(undefined)).not.toContain('sens-robustness');
    expect(html(null)).not.toContain('sens-robustness');
    const refused = { ...REP, refusal: 'нет рычагов' };
    expect(tornadoRobustness(NET, refused)).toBeNull();
  });

  it('не держится — заголовок с предупреждением', () => {
    const r = { ...tornadoRobustness(NET, REP)!, holds: false };
    expect(html(r)).toMatch(/data-holds="no"[^>]*><div class="note t-warn"/);
  });
});
