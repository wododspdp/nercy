/**
 * Locks for the agent commands: explain, compare, diff, report, readiness; the shared envelope; sweep / check-history aliases.
 * The main lock: `explain` on the workshop names the bottleneck, the wait causes as shares and the strongest lever
 * with THE SAME numbers as the summary screen (rendered) and the tornado of the sensitivity tab.
 */
import { describe, it, expect } from 'vitest';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { opsExplain, opsCompare, opsDiff, opsReport, opsReadiness, materialVerdict } from './ops-more.js';
import { opsMain, type OpsRunArgs } from './ops-run.js';
import { useSandboxStore } from '../sandbox-store.js';
import { SystemSummaryView } from '../components/designer/SystemSummary.js';
import { runHeadline } from '../logic/run-headline.js';
import { buildLayerInput } from '../logic/layers/view.js';
import { runTornado, tornadoTop } from '../logic/sensitivity.js';
import { tornadoCfg } from '../logic/sensitivity-view.js';
import { BUSINESS_TEMPLATES } from '../logic/business-templates.js';
import { exportSandbox, estimateEventCount, SANDBOX_EVENT_BUDGET, SANDBOX_PRESETS, SANDBOX_SINK, type SandboxNet } from '../logic/sandbox.js';

const RUN: Omit<OpsRunArgs, 'metric'> = { net: 'n.json', out: '-', full: false, seed: 3, replications: 3, warmup: 100, horizon: 3000 };
const workshop = (): SandboxNet => BUSINESS_TEMPLATES.find((t) => t.id === 'biz-workshop')!.make();
const tandem = (): SandboxNet => SANDBOX_PRESETS.find((p) => p.id === 'preset-tandem3')!.make();
const OVERLOAD: SandboxNet = {
  source: { lambda: 9, cv: 1, route: 'S1' },
  stations: [{ id: 'S1', serviceMean: 0.2, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
};

/** summary row by key — from the screen RENDER (not from the same function as the CLI) */
function summaryRow(html: string, key: string): string | null {
  const m = new RegExp(`data-key="${key}"[^>]*>(.*?)</div>`).exec(html);
  return m === null ? null : m[1]!.replace(/<[^>]+>/g, ' ').replace(/&quot;/g, '"').replace(/\s+/g, ' ').trim();
}

describe('П1.5: ops explain — те же числа, что «Сводка» и торнадо', () => {
  it('мастерская: затор, доли причин ожидания и сильнейший рычаг', async () => {
    const doc = await opsExplain(exportSandbox(workshop()), 'ws.json', RUN);
    expect(doc.status, JSON.stringify(doc.errors)).toBe('ok');
    expect(doc.code).toBe(0);
    const r = doc.result!;
    // the summary screen on the store state left by the explain run: the bottleneck comes from the screen's layer input
    // (`buildLayerInput`, like `useLayerInput`), rows from the screen's function, markup from the screen's component.
    // (SSR zustand takes the initial state, so the connected component is not rendered here.)
    const s0 = useSandboxStore.getState();
    const h = runHeadline(s0.result!, s0.net, buildLayerInput(s0).bottleneckId);
    const html = renderToStaticMarkup(React.createElement(SystemSummaryView, { lines: h.lines, unitKnown: h.unitKnown, detail: null }));
    expect(html).toContain('data-sec="system-summary"');
    expect(r.bottleneck?.id).toBe('MAKE');
    expect(summaryRow(html, 'bottleneck')).toContain(r.bottleneck!.label!);
    expect(summaryRow(html, 'bottleneck')).toContain(`загрузка ${Math.round(r.bottleneck!.rho! * 100)}%`);
    // cause shares: sum is 1, and the main share is the same percentage as in the "why they wait" row
    const w = r.waitCauses!;
    expect(w.offShift + w.busy + w.blocked + w.other).toBeCloseTo(1, 12);
    expect(summaryRow(html, 'why-wait')).toContain(`все заняты — ${Math.round(w.busy * 100)}%`);
    // summary rows — verbatim
    for (const l of r.headline) expect(summaryRow(html, l.key)).toContain(l.value);
    // the strongest lever is the first significant one in the tab's tornado (same settings: seed, window, field R, ±10 %, ranges)
    const st = useSandboxStore.getState();
    const top = tornadoTop(runTornado(st.net, tornadoCfg({ seed: RUN.seed!, R: st.replications, warmup: RUN.warmup!, horizon: RUN.horizon! })));
    expect(r.lever?.paramId).toBe(top!.param.id);
    expect(r.lever?.elasticity).toBe(top!.elasticity);
    expect(r.lever).toEqual(r.levers.find((x) => x.significant));
    expect(r.tornado?.R).toBe(Math.max(2, st.replications));
  }, 120_000);

  it('--no-levers: торнадо не считается (lever null, tornado null)', async () => {
    const doc = await opsExplain(exportSandbox(tandem()), 't.json', RUN, { levers: false });
    expect(doc.status).toBe('ok');
    expect(doc.result!.tornado).toBeNull();
    expect(doc.result!.levers).toEqual([]);
  });

  it('перегруз → invalid, код 1, находка L006 в errors[] объектом', async () => {
    const doc = await opsExplain(exportSandbox(OVERLOAD), 'over.json', RUN);
    expect(doc).toMatchObject({ status: 'invalid', code: 1, meta: { tool: 'ops explain' } });
    expect(doc.errors.map((e) => e.code)).toEqual(['L006_OVERLOAD']);
    expect(doc.result).toBeUndefined();
  });
});

describe('П1.5: ops compare', () => {
  it('база + вариант: строки, база v0, вердикт «лучше» у варианта с лишним прибором на узком месте; R явный — ровно R', async () => {
    const base = tandem();
    const more = structuredClone(base);
    const bn = more.stations.reduce((a, s) => (s.serviceMean / s.servers > a.serviceMean / a.servers ? s : a));
    bn.servers += 2;
    const doc = await opsCompare([{ text: exportSandbox(base), file: 'a.json' }, { text: exportSandbox(more), file: 'b.json' }], { ...RUN, replications: 4, metric: 'leadMean' });
    expect(doc.status, JSON.stringify(doc.errors)).toBe('ok');
    const r = doc.result!;
    expect(r.baseline).toBe('v0');
    expect(r.rows.map((x) => x.file)).toEqual(['a.json', 'b.json']);
    expect(r.precision.reps).toBe(4);
    expect(r.rows[1]!.verdict).toBe('better');
    expect(r.rows[1]!.mean).toBeLessThan(r.rows[0]!.mean);
    // linter warnings for the base (a preset without marks — L007 as one line) are in the output, as in explain
    expect(doc.warnings.map((w) => w.code)).toContain('L007_PARAM_NO_SOURCE');
  }, 120_000);

  it('Б1 (сквозная 24.11): большая модель (событий × R > бюджета главного потока) — compare не падает, переворот посчитан', async () => {
    // private reference case shape: a large model exceeds the event budget at R=3 > SANDBOX_EVENT_BUDGET (2M). The main
    // comparison does not apply the budget, so the verdict recount must not either (it used to fail with "no usable scenario").
    const heavy: SandboxNet = {
      source: { lambda: 20, cv: 1, route: 'S1' },
      stations: [{ id: 'S1', label: 'Приём', serviceMean: 0.1, serviceCv: 1, servers: 3, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
    };
    expect(estimateEventCount(heavy, 20000, 3)).toBeGreaterThan(SANDBOX_EVENT_BUDGET);
    const more = structuredClone(heavy);
    more.stations[0]!.servers = 4;
    const doc = await opsCompare([{ text: exportSandbox(heavy), file: 'a.json' }, { text: exportSandbox(more), file: 'b.json' }], { ...RUN, replications: 3, warmup: 100, horizon: 20000, metric: 'leadMean' });
    expect(doc.status, JSON.stringify(doc.errors)).toBe('ok');
    expect(doc.result!.rows[1]!.verdict).toBe('better');
    expect(doc.result!.robustness).toBeDefined();
  }, 120_000);

  it('п.9 (сквозная 24.11): порог существенности — «лучше» ниже порога становится «не существенно»; порог в выводе', async () => {
    const base = tandem();
    const more = structuredClone(base);
    const bn = more.stations.reduce((a, s) => (s.serviceMean / s.servers > a.serviceMean / a.servers ? s : a));
    bn.servers += 2;
    const files = [{ text: exportSandbox(base), file: 'a.json' }, { text: exportSandbox(more), file: 'b.json' }];
    const by = async (minEffect?: number) => (await opsCompare(files, { ...RUN, replications: 4, metric: 'leadMean', ...(minEffect !== undefined ? { minEffect } : {}) })).result!;
    const def = await by();
    const rel = def.rows[1]!.diff / def.rows[0]!.mean;
    expect(def.rows[1]!.relDiff).toBe(rel);
    expect(rel * 100).toBeLessThan(-5); // the shift is large — the default threshold (5 %) lets it through
    expect(def.rows[1]).toMatchObject({ verdict: 'better', statVerdict: 'better' });
    expect(def.materiality).toEqual({ minEffectPct: 5, text: 'порог существенности 5 % от базы (--min-effect)' });
    expect(def.rows[0]).toMatchObject({ verdict: 'indistinguishable', statVerdict: 'indistinguishable' });
    // threshold above the shift — distinguishable but not material; the numbers are the same
    const pct = Math.ceil(-rel * 100) + 1;
    const hi = await by(pct);
    expect(hi.rows[1]).toMatchObject({ verdict: 'immaterial', statVerdict: 'better', diff: def.rows[1]!.diff, mean: def.rows[1]!.mean });
    expect(hi.materiality.text).toMatch(new RegExp(`^порог существенности ${pct} % от базы \\(--min-effect\\); различимо, но меньше порога — не существенно: b\\.json \\(−\\d+(,\\d)? %\\)$`));
    // exactly at the threshold — material (the threshold is inclusive)
    expect((await by(-rel * 100)).rows[1]!.verdict).toBe('better');
  }, 120_000);

  it('ревью п.9: «держится» в compare — по тому же вердикту с порогом, что в строках', async () => {
    // the robustness.test scene: two slow against one fast; at λ=0.3 the variant is worse by ~36 %, at λ=0.25 by ~43 %
    const mm = (servers: number, tau: number): SandboxNet => ({
      source: { lambda: 0.3, cv: 1, route: 'S1' },
      stations: [{ id: 'S1', serviceMean: tau, serviceCv: 1, servers, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
      params: { 'source.lambda': { tag: 'assumed', lo: 0.25, hi: 0.35 } },
    });
    const doc = await opsCompare([{ text: exportSandbox(mm(1, 1)), file: 'a.json' }, { text: exportSandbox(mm(2, 1.7)), file: 'b.json' }], { ...RUN, seed: 5, replications: 8, warmup: 300, horizon: 4000, metric: 'leadMean', minEffect: 40 });
    expect(doc.status, JSON.stringify(doc.errors)).toBe('ok');
    const r = doc.result!;
    expect(r.rows[1]).toMatchObject({ verdict: 'immaterial', statVerdict: 'worse' });
    expect(r.robustness.flips![0]!.nominal.verdict).toBe(r.rows[1]!.verdict);
    expect(r.robustness.holds).toBe(false);
    expect(r.robustness.holdsIf[0]).toMatch(/^«b\.json: не существенно» держится, если source\.lambda ≥/);
  }, 180_000);

  it('п.9: materialVerdict — только «лучше/хуже» снимаются; база 0 — доли нет, вердикт как есть', () => {
    expect(materialVerdict('better', -0.03, 7.06, 5)).toEqual({ verdict: 'immaterial', relDiff: -0.03 / 7.06 });
    expect(materialVerdict('worse', 0.03, -7.06, 5)).toEqual({ verdict: 'immaterial', relDiff: 0.03 / 7.06 });
    expect(materialVerdict('worse', 0.5, 7.06, 5).verdict).toBe('worse');
    expect(materialVerdict('indistinguishable', 0.01, 7.06, 5).verdict).toBe('indistinguishable');
    expect(materialVerdict('not-run', 0.01, 7.06, 5).verdict).toBe('not-run');
    expect(materialVerdict('better', -0.01, 0, 5)).toEqual({ verdict: 'better', relDiff: null });
    expect(materialVerdict('better', -0.01, NaN, 5)).toEqual({ verdict: 'better', relDiff: null });
    expect(materialVerdict('better', -0.03, 7.06, 0).verdict).toBe('better');
  });

  it('битый вариант → invalid с путём на номер файла', async () => {
    const doc = await opsCompare([{ text: exportSandbox(tandem()), file: 'a.json' }, { text: '{ битый', file: 'b.json' }], RUN);
    expect(doc).toMatchObject({ status: 'invalid', code: 1 });
    expect(doc.errors[0]).toMatchObject({ code: 'L000_SHAPE', path: '/1' });
  });
});

describe('П1.5: ops diff', () => {
  it('одинаковые → empty, узлов нет; люди узла → узел; доля перехода → узел-хозяин ребра', () => {
    const a = workshop();
    expect(opsDiff({ text: exportSandbox(a), file: 'a' }, { text: exportSandbox(a), file: 'b' }).result).toMatchObject({ empty: true, affectedNodes: [] });
    const b = structuredClone(a);
    b.stations.find((s) => s.id === 'MAKE')!.servers = 3;
    const d1 = opsDiff({ text: exportSandbox(a), file: 'a' }, { text: exportSandbox(b), file: 'b' });
    expect(d1.result!.affectedNodes).toEqual(['MAKE']);
    expect(d1.result!.diff.nodes.changed).toEqual([{ id: 'MAKE', field: 'servers', from: 2, to: 3 }]);
    const c = structuredClone(a);
    const qc = c.stations.find((s) => s.id === 'QC')!;
    qc.out = qc.out.map((e) => ({ ...e, prob: e.to === 'MAKE' ? 0.25 : 0.75 }));
    const d2 = opsDiff({ text: exportSandbox(a), file: 'a' }, { text: exportSandbox(c), file: 'c' });
    expect(d2.result!.affectedNodes).toEqual(['QC']);
    expect(d2.result!.empty).toBe(false);
  });

  it('ревью П1.5 (MED): дорога, люди пула, поток, метка числа — тоже задевают узлы', () => {
    const a = workshop();
    const t0 = a.transits![0]!;
    const diffOf = (f: (n: SandboxNet) => void): string[] => {
      const b = structuredClone(a); f(b);
      return opsDiff({ text: exportSandbox(a), file: 'a' }, { text: exportSandbox(b), file: 'b' }).result!.affectedNodes;
    };
    expect(diffOf((n) => { n.transits![0]!.meanTime *= 3; })).toEqual([t0.id]);
    expect(diffOf((n) => { n.source.lambda *= 1.5; })).toEqual(['ORD']);
    expect(diffOf((n) => { n.params = { ...(n.params ?? {}), 'MAKE.serviceMean': { tag: 'measured' } }; })).toEqual(['MAKE']);
    const pooled = structuredClone(a);
    for (const st of pooled.stations) if (st.id === 'PACK' || st.id === 'QC') st.staffedBy = 'pool';
    pooled.resources = [{ id: 'p1', skills: { PACK: 1, QC: 1 } } as NonNullable<SandboxNet['resources']>[number]];
    const b = structuredClone(pooled);
    b.resources![0]!.skills = { PACK: 1, QC: 0.5 };
    expect(opsDiff({ text: exportSandbox(pooled), file: 'a' }, { text: exportSandbox(b), file: 'b' }).result!.affectedNodes).toEqual(['PACK', 'QC']);
  });
});

describe('П1.5: ops readiness — «минимум для уверенного ответа»', () => {
  const marked = (net: SandboxNet, tag: 'measured' | 'interview' | 'assumed', skip?: string): SandboxNet => {
    const params: NonNullable<SandboxNet['params']> = { ...(net.params ?? {}) };
    // road travel time is also part of the rule's core
    for (const p of ['source.lambda', ...net.stations.map((s) => `${s.id}.serviceMean`), ...(net.transits ?? []).map((t) => `${t.id}.meanTime`)]) if (p !== skip) params[p] = { tag };
    return { ...net, params };
  };

  it('шаблон «условно» → не уверенно: время каждого шага и поток в missing', () => {
    const net = workshop();
    const r = opsReadiness(exportSandbox(net), 'ws.json');
    expect(r.status).toBe('ok');
    expect(r.result!.confident).toBe(false);
    expect(r.result!.missing.map((m) => m.path).sort()).toEqual(['source.lambda', ...net.stations.map((s) => `${s.id}.serviceMean`), ...(net.transits ?? []).map((t) => `${t.id}.meanTime`)].sort());
    expect(r.warnings.filter((w) => w.code === 'R001_NOT_CONFIDENT').map((w) => w.paramId).sort()).toEqual(r.result!.missing.map((m) => m.path).sort());
  });

  it('всё ядро по замеру → уверенно; одно число «из интервью» → не уверенно ровно по нему', () => {
    const ok = opsReadiness(exportSandbox(marked(workshop(), 'measured')), 'ws.json').result!;
    expect(ok.confident).toBe(true);
    expect(ok.coreIndex).toBe(1);
    for (const skip of ['source.lambda', 'MAKE.serviceMean']) {
      const net = marked(workshop(), 'measured', skip);
      net.params![skip] = { tag: 'interview' };
      const r = opsReadiness(exportSandbox(net), 'ws.json').result!;
      expect(r.confident, skip).toBe(false);
      expect(r.missing.map((m) => m.path), skip).toEqual([skip]);
    }
  });

  it('ревью П1.5 (HIGH): своё время класса «условно» → не уверенно (движок берёт его на всех шагах)', () => {
    const net = marked(workshop(), 'measured');
    net.source.classes = [{ id: 'A', share: 0.5, priority: 0, serviceMean: 50 }, { id: 'B', share: 0.5, priority: 0 }];
    net.params!['class.A.serviceMean'] = { tag: 'assumed' };
    const r = opsReadiness(exportSandbox(net), 'ws.json').result!;
    expect(r.confident).toBe(false);
    expect(r.missing.map((m) => m.path)).toContain('class.A.serviceMean');
    net.params!['class.A.serviceMean'] = { tag: 'measured' };
    expect(opsReadiness(exportSandbox(net), 'ws.json').result!.missing.map((m) => m.path)).not.toContain('class.A.serviceMean');
  });

  it('Б-17 (было ревью П1.5 MED): время в пути — число метки и ядро правила; в unchecked / R002 его больше нет', () => {
    const ids = (workshop().transits ?? []).map((t) => t.id);
    expect(ids.length).toBeGreaterThan(0);
    const doc = opsReadiness(exportSandbox(marked(workshop(), 'measured')), 'ws.json');
    expect(doc.result!.confident).toBe(true);
    expect(doc.result!.unchecked).toEqual([]);
    expect(doc.warnings.filter((w) => w.code === 'R002_NOT_CHECKED')).toHaveLength(0);
    // travel time without a measurement — "not confident" exactly because of it
    const r = opsReadiness(exportSandbox(marked(workshop(), 'measured', `${ids[0]}.meanTime`)), 'ws.json').result!;
    expect(r.confident).toBe(false);
    expect(r.missing.map((m) => m.path)).toEqual([`${ids[0]}.meanTime`]);
  });

  it('не ядро (разброс, приборы) «условно» уверенности не мешает, но индекс < 1', () => {
    const r = opsReadiness(exportSandbox(marked(workshop(), 'measured')), 'ws.json').result!;
    expect(r.confident).toBe(true);
    expect(r.index).toBeGreaterThan(0);
    expect(r.index).toBeLessThan(1);
  });
});

describe('П1.5: ops report', () => {
  it('Markdown с затором «Сводки»; без --date — «дата не указана», два прогона — одни байты', async () => {
    const a = await opsReport(exportSandbox(workshop()), 'ws.json', RUN);
    expect(a.status, JSON.stringify(a.errors)).toBe('ok');
    expect(a.result!.markdown).toContain('Изготовление (станки)');
    expect(a.result!.markdown).toContain('дата не указана');
    expect(a.result!.anonymized).toBe(true);
    const b = await opsReport(exportSandbox(workshop()), 'ws.json', RUN);
    expect(JSON.stringify(b)).toBe(JSON.stringify(a));
  }, 120_000);
});

describe('П1.5: CLI — разбор, stdout, алиасы, коды', () => {
  it('explain без --out → конверт в stdout; diff с флагом прогона → 2; compare с одним файлом → 2; нечитаемый → error/2', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ops-more-'));
    try {
      const f = join(dir, 't.json');
      writeFileSync(f, exportSandbox(tandem()));
      let out = '';
      expect(await opsMain(['explain', f, '--no-levers', '--R', '2', '--warmup', '100', '--horizon', '3000'], () => {}, (s) => { out += s; })).toBe(0);
      expect(JSON.parse(out)).toMatchObject({ status: 'ok', code: 0, meta: { tool: 'ops explain', contract: '1.0.0' }, errors: [] });
      expect(await opsMain(['diff', f, f, '--R', '5'], () => {}, () => {})).toBe(2);
      expect(await opsMain(['compare', f], () => {}, () => {})).toBe(2);
      expect(await opsMain(['readiness', f, '--no-levers'], () => {}, () => {})).toBe(2);
      out = '';
      expect(await opsMain(['readiness', join(dir, 'нет.json')], () => {}, (s) => { out += s; })).toBe(2);
      expect(JSON.parse(out)).toMatchObject({ status: 'error', code: 2, errors: [{ code: 'E_READ' }] });
      out = '';
      expect(await opsMain(['compare', f, f, '--metric', 'чушь'], () => {}, (s) => { out += s; })).toBe(2);
      expect(JSON.parse(out).errors[0].code).toBe('E_ARGS');
      // the materiality threshold exists only for compare/directions, 0…<100; it is printed to the log
      for (const bad of [['explain', f, '--min-effect', '5'], ['run', f, '--out', '-', '--R', '2', '--warmup', '100', '--horizon', '3000', '--min-effect', '5'], ['compare', f, f, '--min-effect', '100'], ['compare', f, f, '--min-effect', '-1'], ['directions', f, '--min-effect', '1,5']]) {
        expect(await opsMain(bad, () => {}, () => {}), bad.join(' ')).toBe(2);
      }
      const logs: string[] = [];
      out = '';
      expect(await opsMain(['compare', f, f, '--min-effect', '0', '--R', '2', '--warmup', '100', '--horizon', '3000'], (l) => logs.push(l), (s) => { out += s; })).toBe(0);
      expect(JSON.parse(out).result.materiality.minEffectPct).toBe(0);
      expect(logs).toContain('ops: порог существенности 0 % от базы (--min-effect)');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, 60_000);

  it('ревью П1.5 (MED): ошибка разбора у команд агента — конверт E_ARGS в stdout (без --out) и в файл (с --out)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ops-args-'));
    try {
      const f = join(dir, 't.json');
      writeFileSync(f, exportSandbox(tandem()));
      let out = '';
      expect(await opsMain(['explain', f, '--metric', 'leadMean'], () => {}, (s) => { out += s; })).toBe(2);
      expect(JSON.parse(out)).toMatchObject({ status: 'error', code: 2, meta: { tool: 'ops explain' }, errors: [{ code: 'E_ARGS', level: 'error' }] });
      const o = join(dir, 'e.json');
      expect(await opsMain(['explain', f, '--metric', 'leadMean', '--out', o], () => {}, () => {})).toBe(2);
      expect(JSON.parse(readFileSync(o, 'utf8'))).toMatchObject({ status: 'error', meta: { tool: 'ops explain' }, errors: [{ code: 'E_ARGS' }] });
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it('алиасы: sweep = run --sweep (в выходе таблица перебора); check-history = backtest (без --log — отказ backtest)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ops-alias-'));
    try {
      const f = join(dir, 't.json');
      writeFileSync(f, exportSandbox(tandem()));
      const o = join(dir, 'r.json');
      expect(await opsMain(['sweep', f, '--out', o, '--R', '2', '--warmup', '100', '--horizon', '3000'], () => {}, () => {})).toBe(0);
      expect(Array.isArray(JSON.parse(readFileSync(o, 'utf8')).result.sweep)).toBe(true); // the envelope is the default
      // --sweep is not duplicated for the alias; the alias has help
      expect(await opsMain(['sweep', f, '--sweep', '--out', o, '--R', '2', '--warmup', '100', '--horizon', '3000'], () => {}, () => {})).toBe(0);
      let help = '';
      expect(await opsMain(['sweep', '--help'], () => {}, (s) => { help += s; })).toBe(0);
      expect(help).toContain('ops sweep');
      let err = '';
      expect(await opsMain(['check-history', f, '--out', o], (s) => { err += s; }, () => {})).toBe(2);
      expect(err).toContain('ops backtest: нужен журнал');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, 60_000);
});
