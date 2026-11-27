/**
 * "No conclusion without an interval and a source": money, "rests on a single assumption", the VOI stop criterion with
 * a threshold from the config, the lever price in the decision, VOI in report --vs, --date.
 * The input is the real `docs/cases/*` cases (restaurant, clinic, car service, b2b) through the real `ops report` /
 * `ops compare` / `ops readiness --voi` / `ops report --onepager`; marks are set by the real `setMark`.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { opsReport, opsCompare, loadNet, type OpsDoc, type ReportResult } from './ops-more.js';
import { opsReadinessVoi, type ReadinessVoiResult } from './ops-voi.js';
import { opsOnePager, onePagerDate, parseOnePagerArgs } from './ops-onepager.js';
import { exportSandbox, SANDBOX_SINK, type SandboxNet } from '../logic/sandbox.js';
import { setMark, paramValue, withParam, sweepPlan } from '../logic/param-marks.js';
import { valueOfInformation, withLeverCost, leverCostInModel } from '../logic/voi.js';
import { economicsOf } from '../logic/economics.js';
import { applyLeversMarked } from '../logic/optimize.js';
import type { ScenarioReport } from '../logic/scenarios.js';

const CASES = fileURLToPath(new URL('../../../../docs/cases/', import.meta.url));
const W = { replications: 3, seed: 1, warmup: 100, horizon: 1500 };
const rd = (f: string): { text: string; file: string } => ({ text: readFileSync(join(CASES, f), 'utf8'), file: join(CASES, f) });
const netOf = (t: string): SandboxNet => (loadNet(t) as { net: SandboxNet }).net;
const RUN = { out: '-', full: false, ...W } as const;
const report = (net: SandboxNet): Promise<OpsDoc<ReportResult>> => opsReport(exportSandbox(net), 'model.json', { net: 'model.json', ...RUN });
const band = (d: OpsDoc<ReportResult>, f: string) => d.result!.money!.bands.find((b) => b.field === f)!;
const sp = (x: string): string => x.replace(/[\u00a0\u202f]/g, ' '); // digit groups are separated by a non-breaking space
const close = (a: number, b: number): void => { expect(Math.abs(a - b)).toBeLessThanOrEqual(1e-6 * Math.max(1, Math.abs(b))); };

const REST = netOf(rd('restaurant/model.json').text);

describe('U3-П1: деньги отчёта — интервал и источник каждой цены', () => {
  it('ресторан: у сумм — интервал по повторам, у цен — источник; учебные и без вилки названы допущением', async () => {
    const doc = await report(REST);
    expect(doc.status, JSON.stringify(doc.errors)).toBe('ok');
    const p = band(doc, 'profit');
    expect(p.noise).not.toBeNull();
    expect(p.noise!.lo).toBeLessThan(p.mean);
    expect(p.noise!.hi).toBeGreaterThan(p.mean);
    close(p.mean, band(doc, 'revenue').mean - band(doc, 'totalCost').mean);
    // prices have no ranges — there is no price interval, and that is said instead of printing a point
    expect(p.ranges).toBeNull();
    expect(p.assumedNoRange).toContain('costs.revenuePerUnit');
    expect(p.training).toContain('costs.costPerServer');
    const lines = doc.result!.sections.find((s) => s.title === 'Деньги за окно прогона')!.lines.map(sp);
    expect(lines.some((l) => /^Прибыль ≈ .*по повторам \(95 %, 3\) от .* до .*⚠ держится на допущениях \(по ним интервала нет\): допущение без вилки — costs\.revenuePerUnit; учебная цена — /.test(l))).toBe(true);
    expect(lines.some((l) => l.startsWith('Откуда цены:') && l.includes('выручка с заявки 3 200 RUB (costs.revenuePerUnit) — допущение, вилки нет') && l.includes('учебная цена тренажёра'))).toBe(true);
    // losses (wait hours at own prices) also come with an interval and a source
    expect(lines.some((l) => /^Потери ≈ .*по повторам/.test(l))).toBe(true);
    expect(doc.result!.markdown).toContain('Откуда цены:');
  }, 120_000);

  it('вилка цены: край — сдвиг по линейности, совпадает с отчётом на цене края (тот же прогон); источник — из метки', async () => {
    const marked = setMark(setMark(REST, 'costs.revenuePerUnit', { tag: 'interview', lo: 2800, hi: 3600 }), 'costs.waitPerHour.*', { tag: 'measured', lo: 200, hi: 400 });
    const w = REST.costs!.waitPerHour!['*']!;
    const doc = await report(marked);
    expect(doc.status, JSON.stringify(doc.errors)).toBe('ok');
    const p = band(doc, 'profit');
    const rev = band(doc, 'revenue').mean;
    expect(p.ranges).not.toBeNull();
    close(p.ranges!.lo - p.mean, rev * (2800 / 3200 - 1));
    close(p.ranges!.hi - p.mean, rev * (3600 / 3200 - 1));
    expect(p.assumedNoRange).not.toContain('costs.revenuePerUnit');
    // the real producer: a report on the model with the price at the edge (no marks) gives the same profit as the lower edge
    const edge = await report(withParam(REST, 'costs.revenuePerUnit', 2800));
    close(band(edge, 'profit').mean, p.ranges!.lo);
    // losses use the hourly wait price (measured): edges = the same losses × edge / price
    const L = band(doc, 'losses');
    close(L.ranges!.lo, L.mean * 200 / w);
    close(L.ranges!.hi, L.mean * 400 / w);
    const inp = doc.result!.money!.inputs;
    expect(inp.find((x) => x.path === 'costs.waitPerHour.*')).toMatchObject({ source: 'measurement', measured: true, lo: 200, hi: 400 });
    expect(inp.find((x) => x.path === 'costs.revenuePerUnit')).toMatchObject({ source: 'interview', measured: false });
    const lines = doc.result!.sections.find((s) => s.title === 'Деньги за окно прогона')!.lines.map(sp);
    expect(lines.find((l) => l.startsWith('Прибыль ≈'))).toMatch(/; по вилкам цен от .* до /);
    expect(lines.find((l) => l.startsWith('Откуда цены:'))).toContain('(costs.revenuePerUnit) — со слов сотрудников, вилка 2 800 RUB…3 600 RUB');
  }, 240_000);

  it('цена, равная 0, с вилкой — вилка в интервале затрат (ревью M5)', async () => {
    const z: SandboxNet = setMark({ ...REST, costs: { ...REST.costs!, costPerVisit: 0 } }, 'costs.costPerVisit', { tag: 'interview', lo: 0, hi: 5 });
    const doc = await report(z);
    expect(doc.status, JSON.stringify(doc.errors)).toBe('ok');
    const c = band(doc, 'totalCost');
    expect(c.inputs).toContain('costs.costPerVisit');
    expect(c.ranges).not.toBeNull();
    expect(c.ranges!.lo).toBe(c.mean);
    expect(c.ranges!.hi).toBeGreaterThan(c.mean);
  }, 120_000);

  it('метка цены: только своя цена файла; перебор краёв прогона цены не берёт (назван отказом)', () => {
    expect(paramValue(REST, 'costs.revenuePerUnit')).toBe(3200);
    expect(paramValue(REST, 'costs.costPerServer')).toBeUndefined(); // the training price — the file does not have it
    expect(() => withParam(REST, 'costs.costPerServer', 5)).toThrow(/своей цены в файле нет/);
    expect(() => withParam(REST, 'costs.revenuePerUnit', -1)).toThrow();
    expect(paramValue(REST, 'lever.cook4.cost')).toBe(30000);
    expect(withParam(REST, 'lever.cook4.cost', 1).levers!.find((l) => l.id === 'cook4')!.cost).toBe(1);
    const marked = setMark(REST, 'costs.revenuePerUnit', { tag: 'interview', lo: 2800, hi: 3600 });
    const why: string[] = [];
    expect(sweepPlan(marked, why).some((x) => x.path === 'costs.revenuePerUnit')).toBe(false);
    expect(why.some((x) => x.startsWith('costs.revenuePerUnit: цена — прогон её не читает'))).toBe(true);
  });
});

describe('U3-П1: «вывод держится на одном допущении»', () => {
  const B = rd('clinic/model.json');
  const V = rd('clinic/out/variant-hire_ther.json');
  const cmp = async (net: SandboxNet) => opsCompare([{ text: exportSandbox(net), file: 'model.json' }, V], { net: '', ...RUN } as never);
  const ranged = (tag: 'interview' | 'measured', ids?: string[]): SandboxNet => {
    let n = netOf(B.text);
    for (const s of n.stations) if (ids === undefined || ids.includes(s.id)) n = setMark(n, `${s.id}.serviceMean`, { tag, lo: s.serviceMean * 0.6, hi: s.serviceMean * 1.4 });
    return n;
  };

  it('клиника: неизмеренное число переворачивает вердикт в своей вилке — названо самое хрупкое, с вилкой и порогом', async () => {
    const doc = await cmp(ranged('interview'));
    expect(doc.status, JSON.stringify(doc.errors)).toBe('ok');
    const s = doc.result!.single;
    expect(s.kind).toBe('holds-on');
    // every named one is a real flip of the same compare (one at a time), unmeasured
    const flips = doc.result!.robustness.flips!.filter((c) => c.flips);
    expect(s.items.map((x) => x.path).sort()).toEqual([...new Set(flips.map((c) => c.path))].sort());
    expect(s.items[0]!.path).toBe('REG.serviceMean');
    for (let i = 1; i < s.items.length; i++) expect(s.items[i]!.fragility!).toBeGreaterThanOrEqual(s.items[i - 1]!.fragility!);
    expect(s.text).toMatch(/^Вывод держится на допущении REG\.serviceMean \(вилка 0\.048…0\.112, сейчас 0\.08; интервью\): при ≤ ≈0\.06\d* — «variant-hire_ther\.json: не существенно» вместо «неразличимо»; и ещё на 2 по одному/);
  }, 300_000);

  it('переворачивает только замер — «держится на замере»; число без переворота — «устойчив»; без вилок — «не проверено»', async () => {
    const m = await cmp(ranged('measured', ['REG']));
    expect(m.result!.single.kind).toBe('measured');
    expect(m.result!.single.text).toMatch(/^Вывод держится на замере REG\.serviceMean .*неизмеренные одиночные вилки его не переворачивают/);
    const r = await cmp(ranged('interview', ['PAY']));
    expect(r.result!.robustness.flips!.some((c) => c.flips)).toBe(false);
    expect(r.result!.single.kind).toBe('robust');
    expect(r.result!.single.text).toMatch(/^Вывод устойчив ко всем одиночным вилкам \(проверено 1 число с вилкой, каждое на обоих краях\); не проверено \d+ чис/);
    const u = await cmp(netOf(B.text));
    expect(u.result!.single.kind).toBe('unchecked');
  }, 300_000);
});

const B2B = rd('b2b-sales/net.json');
const B2B_V = [rd('b2b-sales/net-sdr3.json'), rd('b2b-sales/net-ae4.json')];
const VW = { out: '-', replications: 2, seed: 1, warmup: 100, horizon: 1500, metric: 'leadP95' };

describe('U3-П1: стоп-критерий VOI — порог из конфига с обоснованием', () => {
  it('b2b: порог стопа = 5 % среднего базы из конфига COMPARE_MIN_EFFECT_PCT; --min-effect — из флага; держится ли решение на одном допущении', async () => {
    const doc = await opsReadinessVoi([B2B, ...B2B_V], { net: B2B.file, ...VW } as never) as OpsDoc<ReadinessVoiResult>;
    expect(doc.status).toBe('ok');
    const v = doc.result!.voi;
    const base = v.alternatives.find((x) => x.verdict === 'база')!.mean;
    expect(v.stop.threshold).toMatchObject({ pct: 5, from: 'config', unit: v.unit });
    close(v.stop.threshold!.value, Math.abs(base) * 0.05);
    expect(v.text.some((l) => l.startsWith('Порог стопа: ') && l.includes('конфиг COMPARE_MIN_EFFECT_PCT = 5 % (logic/materiality.ts)') && l.includes('обоснование: '))).toBe(true);
    expect(v.single!.kind).toBe('robust');
    expect(v.text).toContain(v.single!.text);
    expect(v.single!.text).toMatch(/^Решение «net\.json» устойчиво ко всем одиночным вилкам/);
    const f = await opsReadinessVoi([B2B, ...B2B_V], { net: B2B.file, ...VW, minEffect: 10 } as never) as OpsDoc<ReadinessVoiResult>;
    expect(f.result!.voi.stop.threshold).toMatchObject({ pct: 10, from: 'flag' });
    close(f.result!.voi.stop.threshold!.value, Math.abs(base) * 0.1);
    expect(f.result!.voi.text.some((l) => l.includes('(флаг --min-effect)'))).toBe(true);
  }, 300_000);
});

describe('U3-П1 (Б-702): цена рычага в решении --voi', () => {
  const AUTO = netOf(rd('autoservice/model.json').text);
  const small = { seed: 1, R: 2, warmup: 50, horizon: 400, economics: economicsOf(AUTO), minEffectPct: 5, eventBudget: Infinity, maxParams: 0, jointSamples: 2 };
  const specs = [{ id: 'v0', label: 'база', net: AUTO, baseline: true }, { id: 'v1', label: 'нанять', net: applyLeversMarked(AUTO, ['hire_mech'], 'variant') }];
  const lc = { v1: { label: '«нанять»', perWeek: 25000, inModel: false } };

  it('по прибыли — вычтено цена × недель окна (ровно, база не тронута); по времени — не вычтено и сказано', () => {
    const plain = valueOfInformation(specs, { ...small, metric: 'profit' });
    const paid = valueOfInformation(specs, { ...small, metric: 'profit', leverCosts: lc });
    if ('refused' in plain || 'refused' in paid) throw new Error('отказ');
    const weeks = (400 - 50) / AUTO.costs!.unitsPerWeek!;
    const mean = (r: typeof plain, id: string): number => r.alternatives.find((x) => x.id === id)!.mean;
    close(mean(plain, 'v0'), mean(paid, 'v0'));
    close(mean(plain, 'v1') - mean(paid, 'v1'), 25000 * weeks);
    expect(paid.leverCost).toEqual([expect.objectContaining({ id: 'v1', applied: true, perWindow: 25000 * weeks })]);
    expect(paid.text.some((l) => l.startsWith('Цена рычага «нанять» (25000 в неделю): вычтено из прибыли варианта'))).toBe(true);
    const time = valueOfInformation(specs, { ...small, metric: 'leadP95', leverCosts: lc });
    if ('refused' in time) throw new Error('отказ');
    expect(time.leverCost![0]).toMatchObject({ applied: false });
    expect(time.leverCost![0]!.why).toMatch(/--metric profit/);
    // the price is already in the model payroll — not subtracted a second time
    const inModel = valueOfInformation(specs, { ...small, metric: 'profit', leverCosts: { v1: { ...lc.v1, inModel: true } } });
    if ('refused' in inModel) throw new Error('отказ');
    close(mean(inModel, 'v1'), mean(plain, 'v1'));
  }, 300_000);

  it('вердикт пары после вычета — тем же порогом |разность| > полуширины', () => {
    const rep = (diff: number, lo: number, hi: number) => ({
      rows: [{ id: 'v0', label: 'b', mean: 0, diff: NaN, ciLo: NaN, ciHi: NaN, verdict: 'indistinguishable', lossShare: 0, replicationsNeeded: null },
        { id: 'v1', label: 'v', mean: diff, diff, ciLo: lo, ciHi: hi, verdict: 'better', lossShare: 0, replicationsNeeded: null }],
      run: { scenarios: [{ id: 'v0', mean: 0, perRep: [0, 0] }, { id: 'v1', mean: diff, perRep: [diff, diff] }] },
    }) as unknown as ScenarioReport;
    const v = (c: number) => withLeverCost(rep(100, 60, 140), new Map([['v1', c]])).rows[1]!;
    // zero interval: an exact pair (verdict was "better") is judged by sign; an inexact one with zero spread is "indistinguishable"
    const zero = (verdict: string, c: number) => { const r = rep(100, 100, 100); (r.rows[1] as { verdict: string }).verdict = verdict; return withLeverCost(r, new Map([['v1', c]])).rows[1]!.verdict; };
    expect(zero('better', 150)).toBe('worse');
    expect(zero('better', 100)).toBe('indistinguishable');
    expect(zero('indistinguishable', 150)).toBe('indistinguishable');
    expect(v(50)).toMatchObject({ verdict: 'better', diff: 50, ciLo: 10, ciHi: 90 });
    expect(v(80).verdict).toBe('indistinguishable');
    expect(v(120).verdict).toBe('indistinguishable');
    expect(v(141).verdict).toBe('worse');
    expect(withLeverCost(rep(100, 60, 140), new Map([['v1', 50]])).run.scenarios[1]!.perRep).toEqual([50, 50]);
    expect(withLeverCost(rep(100, 60, 140), new Map([['v1', 50]])).rows[0]!.verdict).toBe('indistinguishable');
  });

  it('цена уже в ФОТ: вариант добавил человека со ставкой или людей на шаг со ставкой', () => {
    const base: SandboxNet = { source: { lambda: 1, cv: 1, route: 'S' }, stations: [{ id: 'S', serviceMean: 0.5, serviceCv: 1, servers: 1, rate: 10, out: [{ to: SANDBOX_SINK, prob: 1 }] }] };
    expect(leverCostInModel(base, base)).toBe(false);
    expect(leverCostInModel(base, { ...base, stations: [{ ...base.stations[0]!, servers: 2 }] })).toBe(true);
    const noRate: SandboxNet = { ...base, stations: [{ ...base.stations[0]!, rate: undefined as never }] };
    expect(leverCostInModel(noRate, { ...noRate, stations: [{ ...noRate.stations[0]!, servers: 2 }] })).toBe(false);
    // no step rate but an own server price in the file — payroll grew, the price is in the model
    const own: SandboxNet = { ...noRate, costs: { costPerServer: 7 } };
    expect(leverCostInModel(own, { ...own, stations: [{ ...own.stations[0]!, servers: 2 }] })).toBe(true);
    // a pool step — payroll does not read the step's people
    const pool: SandboxNet = { ...base, stations: [{ ...base.stations[0]!, staffedBy: 'pool' }], resources: [{ id: 'P', servers: 1 } as never] };
    expect(leverCostInModel(pool, { ...pool, stations: [{ ...pool.stations[0]!, servers: 2 }] })).toBe(false);
  });
});

describe('U3-П1 (Б-700): ops report --vs — «что измерить» по решению', () => {
  const mm = (servers: number, tau: number): SandboxNet => ({
    source: { lambda: 0.3, cv: 1, route: 'S1' },
    stations: [{ id: 'S1', label: 'Мастер', serviceMean: tau, serviceCv: 1, servers, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
    params: { 'source.lambda': { tag: 'assumed', lo: 0.2, hi: 0.9 } },
  });
  it('раздел «Что измерить дальше» — ценность информации (как readiness --voi), «держится на одном допущении» — второй строкой', async () => {
    const run = { net: 'base.json', out: '-', full: false, seed: 5, replications: 8, warmup: 300, horizon: 4000, metric: 'leadMean' };
    const doc = await opsReport(exportSandbox(mm(1, 1)), 'base.json', run as never, { text: exportSandbox(mm(2, 1.7)), file: 'var.json' });
    expect(doc.status, JSON.stringify(doc.errors)).toBe('ok');
    const d = doc.result!.decision!;
    const voi = doc.result!.decisionVoi;
    expect(voi).toBeDefined();
    // decision — bit-for-bit as in compare: VOI is outside it
    expect('voi' in d).toBe(false);
    const measure = doc.result!.sections.find((s) => s.title === 'Что измерить дальше')!.lines;
    expect(measure[0]).toBe('По решению (ценность информации, как ops readiness --voi):');
    // the VOI line "rests on a single assumption" (default ±25 % ranges) is not in this section
    expect(measure).toEqual(['По решению (ценность информации, как ops readiness --voi):', ...voi!.text.slice(1).filter((l) => l !== voi!.single?.text)]);
    expect(voi!.leverCost).toBeUndefined();
    expect(measure.some((l) => l.startsWith('Порог стопа: '))).toBe(true);
    const hold = doc.result!.sections.find((s) => s.title === 'На чём держится вывод')!.lines;
    expect(d.single.kind).toBe('holds-on');
    expect(hold[0]).toBe(`${d.robustness.headline}.`); // the first line is unchanged
    expect(hold[1]).toBe(`${d.single.text}.`);
    expect(hold[1]).toMatch(/^Вывод держится на допущении source\.lambda \(вилка 0\.2…0\.9, сейчас 0\.3; допущение\): при ≥ ≈0\.5\d* — «var\.json: неразличимо» вместо «хуже»/);
  }, 300_000);
});

describe('U3-П1: страница собственника — «держится на одном допущении» словами', () => {
  it('b2b: решение устойчиво — строка словами собственника, без путей и не снята фильтром', async () => {
    const doc = await opsOnePager(B2B, B2B_V, { net: B2B.file, vs: B2B_V.map((v) => ({ file: v.file })), out: '-', replications: 2, seed: 1, warmup: 100, horizon: 1500 });
    expect(doc.status).toBe('ok');
    const hold = doc.result!.sections.find((s) => s.title === 'На чём держится')!.lines;
    expect(hold.some((l) => /^Ни одно неуверенное число по отдельности в своих пределах этот вывод не меняет \(проверено \d+\)/.test(l))).toBe(true);
    expect(doc.result!.dropped.filter((x) => x.line.startsWith('Ни одно неуверенное'))).toEqual([]);
  }, 300_000);
});

describe('U3-П1 (Б-805): --date у страницы собственника — только дата', () => {
  it('ДД.ММ.ГГГГ и ГГГГ-ММ-ДД — дата; иное (имя, текст, несуществующий день) — ошибка аргумента', () => {
    expect(onePagerDate('26.11.2026')).toBe('26.11.2026');
    expect(onePagerDate('2026-11-26')).toBe('26.11.2026');
    expect(onePagerDate('29.02.2028')).toBe('29.02.2028');
    for (const bad of ['31.02.2026', '29.02.2027', '00.01.2026', '01.13.2026', '01.01.1800', 'Иван Петров', '26.11.2026 Иван', '2026-11-26T00:00', '']) expect(onePagerDate(bad), bad).toBeNull();
    const p = parseOnePagerArgs(['report', 'm.json', '--onepager', '--date', 'Анна Иванова']);
    expect(p.ok).toBe(false);
    expect(!p.ok && p.error).toMatch(/^--date — дата ДД\.ММ\.ГГГГ или ГГГГ-ММ-ДД/);
    const ok = parseOnePagerArgs(['report', 'm.json', '--onepager', '--date', '2026-11-27']);
    expect(ok.ok && ok.a.date).toBe('27.11.2026');
  });
});
