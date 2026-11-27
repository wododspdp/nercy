/**
 * Bypass (track vs forbid), ABC of classes and routes, the cash cycle — computed by the engine.
 * The input is the real case models (`docs/cases/*`) through the real loader (`loadNet`); prices are added by the test.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { simulate } from '@ops/core';
import { loadNet } from '../cli/ops-more.js';
import { toNetworkCfg, validateSandbox, exportSandbox, type SandboxNet } from './sandbox.js';
import { parseCosts, moneyOfFindings } from './findings-money.js';
import { abcGroups, banBypassNet, classEconomics, moneyLayers, revenueOf, runLayerReps, unpaidShare } from './money-layers.js';
import { opsMoneyMain } from '../cli/ops-money.js';
import Ajv2020 from 'ajv/dist/2020.js';

const ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const caseNet = (rel: string): SandboxNet => {
  const l = loadNet(readFileSync(join(ROOT, rel), 'utf-8'));
  if (Array.isArray(l)) throw new Error(JSON.stringify(l));
  return l.net;
};
const CFG = { seed: 7, R: 4, warmup: 200, horizon: 1200 };
const W = CFG.horizon - CFG.warmup;
const checkOut = new Ajv2020({ allErrors: true, strict: true, strictRequired: false, allowUnionTypes: true })
  .compile(JSON.parse(readFileSync(join(ROOT, 'contract/output.schema.json'), 'utf-8')) as object);

/** auto service + bypass: after the maintenance lift the car goes to the wash PAST quality control (QC) in 20 % of cases */
function autoWithBypass(extra: Record<string, unknown> = {}): SandboxNet {
  const net = caseNet('docs/cases/autoservice/model.json');
  const lift = net.stations.find((s) => s.id === 'LIFT_TO')!;
  lift.out = [{ to: 'QC', prob: 0.8 }, { to: 'WASH', prob: 0.2, tag: 'без контроля' }];
  const w: string[] = [];
  net.costs = parseCosts({ ...net.costs, bypass: { 'без контроля': { label: 'выдал без контроля', risks: [{ label: 'возврат по гарантии', p: 0.1, cost: 5000 }], ...extra } } }, w)!;
  expect(w).toEqual([]);
  return net;
}

describe('U3-П4 ядро: departedMix — только учёт', () => {
  it('без флага — поля нет и прогон тот же до бита; с флагом — Σn = ушедшие, по меткам = tagged, по классам = leadByClass', () => {
    const net = caseNet('docs/cases/b2b-sales/net.json');
    const cfg = toNetworkCfg(net);
    const run = { seed: 3, warmup: 100, horizon: 900 };
    const plain = simulate(cfg, run);
    const mixed = simulate(cfg, { ...run, telemetry: { bucket: 800, departedMix: true, leadByClass: true } });
    expect(plain.departedMix).toBeUndefined();
    expect(mixed.leadTimes).toEqual(plain.leadTimes);
    expect(mixed.stations.map((s) => s.Wq)).toEqual(plain.stations.map((s) => s.Wq));
    const mix = mixed.departedMix!;
    expect(mix.reduce((a, m) => a + m.n, 0)).toBe(plain.departures);
    for (const t of plain.tagged!) expect(mix.filter((m) => m.tags.includes(t.tag)).reduce((a, m) => a + m.n, 0)).toBe(t.departed);
    for (const c of mixed.leadByClass!) expect(mix.filter((m) => m.cls === c.id).reduce((a, m) => a + m.n, 0)).toBe(c.n);
    const lead = mix.reduce((a, m) => a + m.leadSum, 0) / plain.departures;
    expect(lead).toBeCloseTo(plain.leadMean, 9);
    // a combination, not a sum of slices: the "won" tag exists for both SMB and ENT
    expect(mix.filter((m) => m.tags.includes('выиграно')).map((m) => m.cls).sort()).toEqual(['ENT', 'SMB']);
  });
});

describe('U3-П4 цены слоёв: разбор', () => {
  it('битое названо и отброшено, годное — загружено; старые ключи — как были', () => {
    const w: string[] = [];
    const c = parseCosts({
      perLost: 10,
      bypass: { a: { risks: [{ p: 2, cost: 1 }, { p: [0.1, 0.2], cost: [100, 300], label: 'штраф' }], banLeak: [0.2, 0.4] }, b: 5 },
      revenueByClass: { X: 10, Y: -1 }, revenueByTag: { won: { '*': 7 }, lost: 'x' }, directByClass: 3,
      payment: { X: { prepay: 1.5, delay: [10, 5], badDebt: 0.1 } },
    }, w)!;
    expect(c.perLost).toBe(10);
    expect(c.bypass).toEqual({ a: { risks: [{ label: 'штраф', p: [0.1, 0.2], cost: [100, 300] }], banLeak: [0.2, 0.4] } });
    expect(c.revenueByClass).toEqual({ X: 10 });
    expect(c.revenueByTag).toEqual({ won: { '*': 7 } });
    expect(c.directByClass).toBeUndefined();
    expect(c.payment).toEqual({ X: { badDebt: 0.1 } });
    expect(w.length).toBe(7);
  });

  it('новые ключи не трогают деньги находок (те же числа)', () => {
    const net = caseNet('docs/cases/autoservice/model.json');
    const reps = runLayerReps(net, CFG);
    if ('refused' in reps) throw new Error(reps.refused);
    const before = moneyOfFindings(net, reps, W);
    const with2 = { ...net, costs: { ...net.costs, revenueByClass: { '*': 1 }, payment: { '*': { delay: 5 } } } };
    expect(moneyOfFindings(with2, reps, W)).toEqual(before);
  });
});

describe('U3-П4 обход: запрет — перенос веса на регламентный путь', () => {
  it('общая доля: обход × leak остаётся, остальное — на регламентное ребро', () => {
    const net = autoWithBypass();
    const b = banBypassNet(net, 'без контроля', 0.25) as SandboxNet;
    const out = b.stations.find((s) => s.id === 'LIFT_TO')!.out;
    expect(out.find((e) => e.to === 'QC')!.prob).toBeCloseTo(0.95, 12);
    expect(out.find((e) => e.tag === 'без контроля')!.prob).toBeCloseTo(0.05, 12);
    // the source model is untouched
    expect(net.stations.find((s) => s.id === 'LIFT_TO')!.out[1]!.prob).toBe(0.2);
  });

  it('доли классов переносятся по каждому классу; Σ по классу = 1', () => {
    const net = caseNet('docs/cases/b2b-sales/net.json');
    const b = banBypassNet(net, 'ещё один круг', 0) as SandboxNet;
    const out = b.stations.find((s) => s.id === 'NEG')!.out;
    for (const k of ['SMB', 'ENT']) {
      expect(out.reduce((a, e) => a + e.probByClass![k]!, 0)).toBeCloseTo(1, 12);
      expect(out.find((e) => e.tag === 'ещё один круг')!.probByClass![k]).toBe(0);
    }
    // SMB: CONTRACT 0.44 + 0.2·0.44/0.8
    expect(out.find((e) => e.to === 'CONTRACT')!.probByClass!['SMB']).toBeCloseTo(0.44 + 0.2 * 0.44 / 0.8, 12);
  });

  it('ревью H1: ребро без записи класса — вес из СНИМКА (исходная общая доля), Σ по классу = 1, утечка один раз', () => {
    const net = autoWithBypass();
    const lift = net.stations.find((s) => s.id === 'LIFT_TO')!;
    lift.out = [
      { to: 'QC', prob: 0.5, probByClass: { 'ТО': 0.6 } },
      { to: 'LIFT_REP', prob: 0.2 },
      { to: 'WASH', prob: 0.3, probByClass: { 'ТО': 0.2 }, tag: 'без контроля' },
    ];
    expect(validateSandbox(net).filter((i) => i.severity === 'error')).toEqual([]);
    const b = banBypassNet(net, 'без контроля', 0.5) as SandboxNet;
    const out = b.stations.find((s) => s.id === 'LIFT_TO')!.out;
    expect(out.reduce((a, e) => a + e.prob, 0)).toBeCloseTo(1, 12);
    expect(out.reduce((a, e) => a + (e.probByClass?.['ТО'] ?? e.prob), 0)).toBeCloseTo(1, 12);
    expect(out[2]!.prob).toBeCloseTo(0.15, 12);
    expect(out[2]!.probByClass!['ТО']).toBeCloseTo(0.1, 12);
    // maintenance class: 0.1 is moved to QC (0.6) and LIFT_REP (originally 0.2) proportionally
    expect(out[1]!.probByClass!['ТО']).toBeCloseTo(0.2 + 0.1 * 0.2 / 0.8, 12);
    expect(validateSandbox(b).filter((i) => i.severity === 'error')).toEqual([]);
  });

  it('ревью H2: веса по метке вместе с долями классов — честный отказ', () => {
    const net = autoWithBypass();
    const lift = net.stations.find((s) => s.id === 'LIFT_TO')!;
    lift.out = [{ to: 'QC', prob: 0.8, probByClass: { 'ТО': 0.8 }, probByTag: { 'после запчастей': 0.5 } }, { to: 'WASH', prob: 0.2, probByClass: { 'ТО': 0.2 }, probByTag: { 'после запчастей': 0.5 }, tag: 'без контроля' }];
    expect(banBypassNet(net, 'без контроля', 0)).toEqual({ refused: expect.stringContaining('Б-960') });
  });

  it('отказ с причиной: метки нет; регламентного пути нет; окна у рёбер', () => {
    const net = autoWithBypass();
    expect(banBypassNet(net, 'нет такой', 0)).toEqual({ refused: expect.stringContaining('метки «нет такой» нет') });
    const only = structuredClone(net);
    only.stations.find((s) => s.id === 'LIFT_TO')!.out = [{ to: 'WASH', prob: 1, tag: 'без контроля' }];
    expect(banBypassNet(only, 'без контроля', 0)).toEqual({ refused: expect.stringContaining('запрещать некуда') });
    const win = structuredClone(net);
    win.stations.find((s) => s.id === 'LIFT_TO')!.out[1]!.when = { period: 24, windows: [[8, 20]] } as never;
    expect(banBypassNet(win, 'без контроля', 0)).toEqual({ refused: expect.stringContaining('Б-960') });
  });
});

describe('U3-П4 обход: во что обходится и во что обойдётся запрет (движок)', () => {
  const net = autoWithBypass();
  const r = moneyLayers(net, CFG);
  if ('refused' in r) throw new Error(r.refused);
  const l = r.bypass[0]!;

  it('риск = частота обхода (движок) × p × цена; интервал есть', () => {
    const base = runLayerReps(net, CFG) as ReturnType<typeof simulate>[];
    const nWk = base.map((x) => (x.tagged!.find((t) => t.tag === 'без контроля')!.departed / W) * 168);
    const expectMean = nWk.reduce((a, b) => a + b, 0) / nWk.length * 0.1 * 5000;
    expect(l.riskPerWeek.mean).toBeCloseTo(expectMean, 6);
    expect(l.riskPerWeek.lo).toBeLessThan(l.riskPerWeek.mean);
    expect(l.riskPerWeek.hi).toBeGreaterThan(l.riskPerWeek.mean);
    expect(l.share.mean).toBeGreaterThan(0.05);
    expect(l.incidentWeekProb).toBeGreaterThan(0);
  });

  it('запрет: QC нагружается сильнее, время прохода растёт; утечки нет — скрытого риска нет; допущение названо', () => {
    const v = l.ban![0]!;
    expect(v.leak).toBe(0);
    expect(l.leakAssumed).toBe(true);
    const qc = v.loadUp.find((x) => x.id === 'QC');
    expect(qc).toBeDefined();
    expect(qc!.to).toBeGreaterThan(qc!.from);
    expect(v.dLeadMean.mean).toBeGreaterThan(0);
    expect(v.hiddenRiskPerWeek.mean).toBe(0);
    expect(l.text.join('\n')).toContain('все подчинились');
    expect(r.text.join('\n')).toContain('риск обходится');
  });

  it('утечка-вилка: два прогона запрета, скрытый риск растёт с утечкой', () => {
    const net2 = autoWithBypass({ banLeak: [0.2, 0.6] });
    const r2 = moneyLayers(net2, CFG);
    if ('refused' in r2) throw new Error(r2.refused);
    const [lo, hi] = r2.bypass[0]!.ban!;
    expect(lo!.leak).toBe(0.2);
    expect(hi!.leak).toBe(0.6);
    expect(hi!.hiddenRiskPerWeek.mean).toBeGreaterThan(lo!.hiddenRiskPerWeek.mean);
    expect(r2.bypass[0]!.leakAssumed).toBe(false);
  });

  it('вилка p и цены — края риска шире ДИ середины', () => {
    const n3 = autoWithBypass();
    n3.costs!.bypass!['без контроля']!.risks = [{ label: 'возврат', p: [0.05, 0.15], cost: [3000, 7000] }];
    const r3 = moneyLayers(n3, CFG);
    if ('refused' in r3) throw new Error(r3.refused);
    const b = r3.bypass[0]!;
    expect(b.riskRange.lo).toBeLessThan(b.riskPerWeek.lo);
    expect(b.riskRange.hi).toBeGreaterThan(b.riskPerWeek.hi);
  });
});

describe('U3-П4 ABC и цикл денег', () => {
  it('ревью M2: неоплата — только у непредоплаченной части, одна формула', () => {
    const net = caseNet('docs/cases/b2b-sales/net.json');
    net.costs = { ...net.costs, payment: { SMB: { prepay: 0.5, badDebt: [0.05, 0.15] } } };
    expect(unpaidShare(net, 'SMB')).toBeCloseTo(0.05, 12);
    expect(unpaidShare(net, 'SMB', 'hi')).toBeCloseTo(0.075, 12);
    expect(unpaidShare(net, 'ENT')).toBe(0);
  });

  it('abcGroups: 80/95', () => {
    expect(abcGroups([70, 20, 6, 4])).toEqual(['A', 'A', 'B', 'C']);
    expect(abcGroups([4, 6, 20, 70])).toEqual(['C', 'B', 'A', 'A']);
    expect(abcGroups([100])).toEqual(['A']);
  });

  it('B2B: выручка по «класс × метка» — выиграно у ENT и у SMB разной ценой, проигравшие — ноль', () => {
    const net = caseNet('docs/cases/b2b-sales/net.json');
    net.costs = { ...net.costs, revenueByTag: { 'выиграно': { ENT: 50000, SMB: 8000 } }, revenueByClass: { '*': 0 },
      payment: { ENT: { delay: [480, 720] }, SMB: { prepay: 0.5, delay: 168 } } };
    expect(revenueOf(net, 'ENT', ['выиграно'])).toBe(50000);
    expect(revenueOf(net, 'ENT', ['проиграли'])).toBe(0);
    const reps = runLayerReps(net, CFG);
    if ('refused' in reps) throw new Error(reps.refused);
    const ce = classEconomics(net, CFG, reps);
    const ent = ce.classes.find((c) => c.id === 'ENT')!;
    const wonEnt = reps.map((x) => x.departedMix!.filter((m) => m.cls === 'ENT' && m.tags.includes('выиграно')).reduce((a, m) => a + m.n, 0));
    expect(ent.revenue!.mean).toBeCloseTo(wonEnt.reduce((a, b) => a + b, 0) / reps.length / W * 168 * 50000, 6);
    const abcRev = ce.abc.find((a) => a.axis === 'revenue')!;
    // rows in descending order; the group follows the 80/95 rule on means
    const vals = abcRev.rows.map((x) => x.value.mean);
    expect(vals).toEqual([...vals].sort((a, b) => b - a));
    expect(abcRev.rows.map((x) => x.group)).toEqual(abcGroups(vals));
    expect(ce.classes.find((c) => c.id === 'SMB')!.revenue!.mean).toBeGreaterThan(0);
    expect(abcRev.rows.every((x) => x.stable >= 0 && x.stable <= 1)).toBe(true);
    const abcLoad = ce.abc.find((a) => a.axis === 'load')!;
    expect(abcLoad.refused).toBeUndefined();
    // cash cycle: ENT — lead time + 480…720; SMB — half prepaid
    const cEnt = ce.cash.find((c) => c.id === 'ENT')!;
    expect(cEnt.cycle.mean).toBeCloseTo(cEnt.lead.mean + 600, 6);
    expect(cEnt.cycleRange.lo).toBeLessThan(cEnt.cycle.mean - 100);
    expect(cEnt.cycleRange.hi).toBeGreaterThan(cEnt.cycle.mean + 100);
    const cSmb = ce.cash.find((c) => c.id === 'SMB')!;
    expect(cSmb.cycle.mean).toBeCloseTo(0.5 * (cSmb.lead.mean + 168), 6);
    expect(cSmb.tied!.mean).toBeGreaterThan(0);
    expect(ce.routes.some((x) => x.tags.includes('выиграно') && x.group === 'A')).toBe(true);
    // no rates on steps — margin excludes labour, and this is stated
    expect(ce.notes.join(' ')).toContain('нет ставки');
  });

  it('ресторан: нагрузка по классам из движка (Σ = занятость шагов), прямые затраты в марже; оплата не задана — допущение', () => {
    const net = caseNet('docs/cases/restaurant/model.json');
    net.costs = { ...net.costs, directByClass: { 'зал': 900, 'доставка': 700 } };
    const reps = runLayerReps(net, CFG);
    if ('refused' in reps) throw new Error(reps.refused);
    const ce = classEconomics(net, CFG, reps);
    const busyAll = reps.map((x) => x.series!.filter((p) => net.stations.some((s) => s.id === p.node)).reduce((a, p) => a + p.busy * p.dt, 0) / W * 168);
    const loadSum = ce.classes.reduce((a, c) => a + c.load!.mean, 0);
    expect(loadSum).toBeCloseTo(busyAll.reduce((a, b) => a + b, 0) / reps.length, 6);
    const hall = ce.classes.find((c) => c.id === 'зал')!;
    expect(hall.margin!.mean).toBeCloseTo(hall.revenue!.mean - hall.direct!.mean - (hall.labour?.mean ?? 0), 6);
    expect(ce.cash.every((c) => c.terms.assumed)).toBe(true);
    expect(ce.notes.join(' ')).toContain('допущение');
  });

  it('без классов — ABC отказ с причиной, маршруты и цикл есть', () => {
    const net = autoWithBypass();
    delete net.source.classes;
    for (const s of net.stations) for (const e of s.out) delete e.probByClass;
    const st = net.stations.find((s) => s.id === 'RECV')!;
    st.out = [{ to: 'LIFT_TO', prob: 0.4 }, { to: 'DIAG', prob: 0.4 }, { to: 'TIRE', prob: 0.2 }];
    const reps = runLayerReps(net, CFG);
    if ('refused' in reps) throw new Error(reps.refused);
    const ce = classEconomics(net, CFG, reps);
    expect(ce.abc.every((a) => a.refused !== undefined && a.refused.includes('нет классов'))).toBe(true);
    expect(ce.cash).toHaveLength(1);
    expect(ce.routes.length).toBeGreaterThan(1);
  });
});

describe('U3-П4 CLI ops money', () => {
  it('конверт ok, текст в stderr; без модели — ошибка аргументов', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'u3p4-'));
    try {
      const f = join(dir, 'm.json');
      const pkg = JSON.parse(readFileSync(join(ROOT, 'docs/cases/autoservice/model.json'), 'utf-8'));
      pkg.model.stations.find((s: { id: string }) => s.id === 'LIFT_TO').out = [{ to: 'QC', prob: 0.8 }, { to: 'WASH', prob: 0.2, tag: 'без контроля' }];
      pkg.model.costs.bypass = { 'без контроля': { risks: [{ label: 'возврат', p: 0.1, cost: 5000 }] } };
      writeFileSync(f, JSON.stringify(pkg));
      const logs: string[] = []; let out = '';
      const code = await opsMoneyMain(['money', f, '--R', '3', '--warmup', '200', '--horizon', '900'], (s) => logs.push(s), (s) => { out += s; });
      const doc = JSON.parse(out);
      expect(code).toBe(0);
      expect(doc.status).toBe('ok');
      expect(checkOut(doc), JSON.stringify(checkOut.errors)).toBe(true);
      expect(doc.result.bypass[0].tag).toBe('без контроля');
      expect(logs.join('\n')).toContain('Запретить');
      // a 0.x builder file: a broken layer price is named (E_COSTS) instead of silently vanishing
      const net0 = caseNet('docs/cases/autoservice/model.json');
      const ex = JSON.parse(exportSandbox(net0));
      ex.net.costs = { ...(ex.net.costs ?? {}), bypass: { x: { risks: [{ p: 2, cost: 1 }] } } };
      const f0 = join(dir, 'm0.json');
      writeFileSync(f0, JSON.stringify(ex));
      let out0 = '';
      await opsMoneyMain(['money', f0, '--R', '2', '--warmup', '100', '--horizon', '400'], () => {}, (s) => { out0 += s; });
      expect(JSON.parse(out0).warnings.some((w: { code: string; text: string }) => w.code === 'E_COSTS' && w.text.includes('bypass.x.risks[0]'))).toBe(true);
      let out1 = '';
      expect(await opsMoneyMain(['money', f, '--R', '1'], () => {}, (s) => { out1 += s; })).toBe(2);
      let out2 = '';
      expect(await opsMoneyMain(['money'], () => {}, (s) => { out2 += s; })).toBe(2);
      expect(JSON.parse(out2).errors[0].code).toBe('E_ARGS');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
