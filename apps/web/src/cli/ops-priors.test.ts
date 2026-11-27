/**
 * Industry priors — a gate of ≥ 3 REAL cases, prior < measurement, VOI sees the prior's range.
 * Judges are real producers: case models `docs/cases/*` and cards `docs/priors/cards/*`; case variants via
 * `withParam`/`setMark`/`migrate` (as the tool writes them); journal measurements — `ops discover` on the journal
 * `docs/cases/synthetic-log/events.csv`; CLI entry — `opsMain`.
 */
import { describe, it, expect } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { opsMain, opsDiscoverApply } from './ops-run.js';
import { parsePriorsArgs, insideGitRepo, unitOfModel } from './ops-priors.js';
import { hashableNet } from '../logic/sandbox.js';
import { casePoints, parseStore } from '../logic/industry-priors.js';
import { loadNet } from './ops-more.js';
import { exportSandbox, importSandbox, SANDBOX_EXPORT_KIND, SANDBOX_EXPORT_VERSION, type SandboxNet } from '../logic/sandbox.js';
import { paramValue, setMark, withParam } from '../logic/param-marks.js';
import { migrate } from '../contract/migrate.js';
import { aggregate, applyPriors, industryGate, labelsOf, priorsCfg, PRIOR_NOTE_PREFIX, type StoreCase } from '../logic/industry-priors.js';
import { voiCandidates, VOI_DEFAULT_REL, type VoiExcluded } from '../logic/voi.js';
import { PRIORS_CONFIG } from '../logic/priors-config.js';
import { parseLog } from '../logic/import-log.js';
import { estimateFromLog, netFromEstimates } from '../logic/estimate-from-log.js';
import { originOf } from '../logic/origin.js';

const ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const CARDS = join(ROOT, 'docs/priors/cards');
const CLINIC = join(ROOT, 'docs/cases/clinic/model.json');
const CLINIC_TEXT = readFileSync(CLINIC, 'utf-8');

async function ops(argv: string[]): Promise<{ code: number; doc: { status: string; errors: Array<{ code: string; text: string }>; warnings: Array<{ text: string }>; result?: any }; log: string[] }> {
  const log: string[] = []; let out = '';
  const code = await opsMain(argv, (s) => log.push(s), (s) => { out += s; });
  return { code, doc: JSON.parse(out), log };
}

const clinicNet = (): SandboxNet => { const l = loadNet(CLINIC_TEXT); if (Array.isArray(l)) throw new Error('clinic'); return l.net; };
const measured = { tag: 'measured' as const, sources: [{ kind: 'observation' as const, role: 'хронометраж администратора' }] };

/** Clinic variant: therapist time and no-show share are MEASURED; the package is written by `migrate`, unit — hour. */
function clinicVariant(dir: string, name: string, therH: number, noShow: number): string {
  let net = withParam(withParam(clinicNet(), 'THER.serviceMean', therH), 'CARD.to.US', noShow);
  net = setMark(setMark(net, 'THER.serviceMean', { ...measured, at: therH }), 'CARD.to.US', { ...measured, at: noShow });
  const pkg = migrate({ kind: SANDBOX_EXPORT_KIND, version: SANDBOX_EXPORT_VERSION, net, positions: {} }, { packageId: `case-${name}`, createdAt: '2026-11-27T00:00:00Z' });
  (pkg.model as { timeUnit: string }).timeUnit = 'hour';
  const f = join(dir, `${name}.json`);
  writeFileSync(f, JSON.stringify(pkg, null, 2));
  return f;
}
function card(dir: string, name: string, origin: 'real' | 'synthetic', model: string): string {
  const f = join(dir, `${name}.card.json`);
  writeFileSync(f, JSON.stringify({ kind: 'ops-architect/prior-case', version: 1, caseId: `клиника-${name}`, industry: 'clinic', origin, model, stepTypes: { REG: 'reception', THER: 'gp-visit' }, routeTypes: { 'CARD.to.US': 'referral-us' } }));
  return f;
}
/** three clinic cases: therapist 18/20/22 min (narrower than the ±25 % assumption range), ultrasound referral after the cardiologist 5/15/30 % (wider) */
function threeCases(origin: Array<'real' | 'synthetic'>): { dir: string; cards: string[] } {
  const dir = mkdtempSync(join(tmpdir(), 'priors-'));
  const v: Array<[number, number]> = [[0.3, 0.05], [20 / 60, 0.15], [22 / 60, 0.3]];
  const cards = v.map(([t, s], i) => card(dir, `c${i + 1}`, origin[i]!, clinicVariant(dir, `c${i + 1}`, t, s)));
  return { dir, cards };
}

describe('U3-П9: гейт на настоящих кейсах репозитория', () => {
  it('docs/cases: по 1 синтетическому кейсу на отрасль — гейт не выполнен ни в одной отрасли, apply — отказ, модель не пишется', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'priors-repo-'));
    const store = join(dir, 'store.json');
    const cards = ['clinic', 'autoservice', 'restaurant', 'b2b-sales', 'manufacturing', 'warehouse-delivery'].map((c) => join(CARDS, `${c}.json`));
    const b = await ops(['priors', 'build', ...cards, '--store', store]);
    expect(b.code).toBe(0);
    expect(b.doc.result.cases).toHaveLength(6);
    expect(b.doc.result.cases.every((c: { origin: string; points: number }) => c.origin === 'synthetic' && c.points > 0)).toBe(true);
    // case numbers are assumptions: no case has measurements
    expect(b.doc.result.cases.every((c: { measured: number }) => c.measured === 0)).toBe(true);
    expect(b.doc.result.gates).toHaveLength(6);
    for (const g of b.doc.result.gates) {
      expect(g.ok).toBe(false);
      expect(g.why).toBe(`в отрасли «${g.industry}» 0 кейсов из 3; синтетических 1 — не засчитываются (синтетика — не замер) — приор отрасли не применяю`);
    }
    const out = join(dir, 'new.json');
    const a = await ops(['priors', 'apply', CLINIC, '--card', join(CARDS, 'clinic.json'), '--store', store, '--out', out]);
    expect(a.code).toBe(1);
    expect(a.doc.status).toBe('refused');
    expect(a.doc.errors[0]!.code).toBe('E_PRIOR_GATE');
    expect(a.doc.errors[0]!.text).toMatch(/в отрасли «clinic» 0 кейсов из 3/);
    expect(existsSync(out)).toBe(false);
    // even with own synthetic data: 1 case < 3
    const s = await ops(['priors', 'status', '--store', store, '--industry', 'clinic', '--allow-synthetic']);
    expect(s.doc.result.gates[0].ok).toBe(false);
    expect(s.doc.result.gates[0].why).toMatch(/1 кейсов из 3|0 кейсов из 3/);
  });
});

describe('U3-П9: механизм на синтетических «3 кейсах»', () => {
  it('3 синтетических — гейт держит без --allow-synthetic; с ним — вилка подписана СИНТЕТИКА', async () => {
    const { dir, cards } = threeCases(['synthetic', 'synthetic', 'synthetic']);
    const store = join(dir, 'store.json');
    expect((await ops(['priors', 'build', ...cards, '--store', store])).code).toBe(0);
    const out = join(dir, 'new.json');
    const no = await ops(['priors', 'apply', CLINIC, '--card', cards[0]!, '--store', store, '--out', out]);
    expect(no.doc.status).toBe('refused');
    expect(no.doc.errors[0]!.text).toMatch(/в отрасли «clinic» 0 кейсов из 3; синтетических 3 — не засчитываются/);
    expect(existsSync(out)).toBe(false);
    const yes = await ops(['priors', 'apply', CLINIC, '--card', cards[0]!, '--store', store, '--out', out, '--allow-synthetic']);
    expect(yes.code).toBe(0);
    const net = importSandbox(exportSandbox((loadNet(readFileSync(out, 'utf-8')) as { net: SandboxNet }).net)).net;
    expect(net.params!['THER.serviceMean']!.source).toMatch(/^приор отрасли «clinic», 3 кейсов \(СИНТЕТИКА — не замер\)/);
    expect(yes.log.join('\n')).toMatch(/⚠ СИНТЕТИКА/);
    // `ops risks --default-rel 0` samples the prior's range instead of silently dropping it
    const rk = await ops(['risks', out, '--R', '2', '--seed', '1', '--warmup', '20', '--horizon', '120', '--samples', '3', '--default-rel', '0', '--no-chaos', '--out', '-']);
    expect(rk.doc.status).toBe('ok');
    const pr = (rk.doc.result.ranged as Array<{ path: string; basis: string }>).filter((x) => x.basis === 'prior').map((x) => x.path);
    expect(pr).toContain('THER.serviceMean');
    expect((rk.doc.result.text as string[]).join('\n')).toMatch(/из приора отрасли — \d+/);
  });

  it('3 реальных кейса: гейт выполнен; вилка = мин–макс замеров кейсов, медиана, покрытие (N−1)/(N+1); имён кейсов в модели нет', async () => {
    const { dir, cards } = threeCases(['real', 'real', 'real']);
    const store = join(dir, 'store.json');
    expect((await ops(['priors', 'build', ...cards, '--store', store])).code).toBe(0);
    const out = join(dir, 'new.json');
    const r = await ops(['priors', 'apply', CLINIC, '--card', cards[0]!, '--store', store, '--out', out]);
    expect(r.code).toBe(0);
    const items = r.doc.result.items as Array<{ path: string; status: string; lo?: number; hi?: number; why: string; n?: number }>;
    const ther = items.find((x) => x.path === 'THER.serviceMean')!;
    expect(ther).toMatchObject({ status: 'applied', lo: 0.3, hi: 0.3667, n: 3 });
    expect(items.find((x) => x.path === 'CARD.to.US')).toMatchObject({ status: 'applied', lo: 0.05, hi: 0.3 });
    // the type exists but the cases have no measurement — refusal for that number with a reason (case assumptions do not enter a prior)
    expect(items.find((x) => x.path === 'REG.serviceMean')).toMatchObject({ status: 'refused', why: '«serviceMean:reception»: замер есть в 0 кейсах из 3 (ещё в 3 — допущение, в приор не идёт)' });
    const text = readFileSync(out, 'utf-8');
    expect(text).not.toMatch(/клиника-c\d/); // case names never reach the client's model
    const pkg = JSON.parse(text);
    expect(pkg.parameters['THER.serviceMean'].note).toBe('приор отрасли «clinic», 3 кейсов: 0.3–0.3667, медиана 0.3333; следующий бизнес в вилке ≈ 50 %');
    expect(pkg.parameters['THER.serviceMean'].value).toEqual({ kind: 'range', min: 0.3, likely: 0.33, max: 0.3667 });
    expect(pkg.assumptions.some((a: { id: string }) => a.id === 'prior-THER.serviceMean')).toBe(true);
    // other model numbers — as in the input
    const before = JSON.parse(CLINIC_TEXT);
    expect(pkg.parameters['CARD.serviceMean']).toEqual(before.parameters['CARD.serviceMean']);
    expect(pkg.model.stations).toEqual(before.model.stations);
  });

  it('2 реальных + 1 синтетический: «2 кейсов из 3»', () => {
    const cases: StoreCase[] = ['real', 'real', 'synthetic'].map((o, i) => ({ caseId: `k${i}`, industry: 'clinic', origin: o as 'real' | 'synthetic', points: [], skipped: [] }));
    expect(industryGate(aggregate(cases), 'clinic', priorsCfg()).why).toBe('в отрасли «clinic» 2 кейсов из 3; синтетических 1 — не засчитываются (синтетика — не замер) — приор отрасли не применяю');
    expect(industryGate(aggregate(cases), 'clinic', priorsCfg()).ok).toBe(false);
    expect(industryGate(aggregate([...cases, { ...cases[0]!, caseId: 'k9' }]), 'clinic', priorsCfg()).ok).toBe(true);
  });
});

describe('U3-П9: приор всегда слабее замера', () => {
  const agg = () => {
    const pts = (t: number, s: number) => [{ key: 'serviceMean:gp-visit', value: t, basis: 'measured' as const, path: 'THER.serviceMean' }, { key: 'route:referral-us', value: s, basis: 'measured' as const, path: 'CARD.to.US' }];
    return aggregate([[18, 0.05], [20, 0.15], [22, 0.3]].map(([t, s], i) => ({ caseId: `k${i}`, industry: 'clinic', origin: 'real' as const, points: pts(t!, s!), skipped: [] })));
  };
  const labels = { steps: { THER: 'gp-visit' }, routes: { 'CARD.to.US': 'referral-us' } };

  it('замер руками — число и метка не тронуты; интервью и своя вилка — тоже', () => {
    let net = setMark(clinicNet(), 'THER.serviceMean', { ...measured, at: 0.33 });
    net = setMark(net, 'CARD.to.US', { tag: 'interview', source: 'со слов управляющей' });
    const r = applyPriors(net, 'hour', labels, agg(), 'clinic', priorsCfg());
    expect(r.items.find((x) => x.path === 'THER.serviceMean')!.status).toBe('measured');
    expect(r.items.find((x) => x.path === 'CARD.to.US')!.status).toBe('interview');
    expect(r.net.params!['THER.serviceMean']).toEqual(net.params!['THER.serviceMean']);
    const own = setMark(clinicNet(), 'THER.serviceMean', { tag: 'assumed', lo: 0.2, hi: 0.6 });
    expect(applyPriors(own, 'hour', labels, agg(), 'clinic', priorsCfg()).items.find((x) => x.path === 'THER.serviceMean')!.status).toBe('own-range');
  });

  it('журнал (ops discover по журналу событий) перекрывает приор; метка типа — в модели (business.stepType)', () => {
    const csv = readFileSync(join(ROOT, 'docs/cases/synthetic-log/events.csv'), 'utf-8');
    const d = opsDiscoverApply(csv, { net: 'events.csv', out: '-', full: false, unit: 'hour' });
    expect(d.code).toBe(0);
    const raw = JSON.parse(d.netText!);
    raw.net.business = { GATE: { stepType: 'gp-visit' } };
    const net = importSandbox(JSON.stringify(raw)).net; // the mark survives import (allow-list)
    expect(net.business!['GATE']!.stepType).toBe('gp-visit');
    const lb = labelsOf(net);
    expect(lb).toEqual({ steps: { GATE: 'gp-visit' }, routes: {} });
    const r = applyPriors(net, 'hour', lb as { steps: Record<string, string>; routes: Record<string, string> }, agg(), 'clinic', priorsCfg());
    const it0 = r.items.find((x) => x.path === 'GATE.serviceMean')!;
    expect(it0.status).toBe('measured');
    expect(paramValue(r.net, 'GATE.serviceMean')).toBe(paramValue(net, 'GATE.serviceMean'));
    // round trip through a file: stepType is not lost
    expect(importSandbox(exportSandbox(net)).net.business!['GATE']!.stepType).toBe('gp-visit');
  });

  it('журнал даже под меткой «условно» перекрывает приор: оценка provenance (netFromEstimates) и источник «журнал» у метки', () => {
    const csv = readFileSync(join(ROOT, 'docs/cases/synthetic-log/events.csv'), 'utf-8');
    const { net: n0 } = netFromEstimates(estimateFromLog(parseLog(csv).records, { seed: 3 }));
    const st = n0.stations.find((x) => x.id === 'GATE')!;
    expect(n0.provenance).toBeDefined();
    // a human marked it "conditional" — the journal (provenance) is still there
    const net = setMark(n0, 'GATE.serviceMean', { tag: 'assumed' });
    expect(originOf(net, 'GATE.serviceMean').journal).toBeDefined();
    expect(originOf(net, 'GATE.serviceMean').tag).toBe('assumed');
    const lb = { steps: { [st.id]: 'gp-visit' }, routes: {} };
    expect(applyPriors(net, 'hour', lb, agg(), 'clinic', priorsCfg()).items.find((x) => x.path === 'GATE.serviceMean')!.status).toBe('measured');
    // a "journal" source on a "conditional" mark (no provenance) is also a measurement
    const d = opsDiscoverApply(csv, { net: 'events.csv', out: '-', full: false, unit: 'hour' });
    const dn = importSandbox(d.netText!).net;
    const m = dn.params!['GATE.serviceMean']!;
    expect(m.sources!.some((x) => x.kind === 'log')).toBe(true);
    const dn2 = setMark(dn, 'GATE.serviceMean', { ...m, tag: 'assumed' });
    expect(dn2.provenance).toBeUndefined();
    expect(applyPriors(dn2, 'hour', lb, agg(), 'clinic', priorsCfg()).items.find((x) => x.path === 'GATE.serviceMean')!.status).toBe('measured');
  });

  it('замеров по числу в 2 кейсах из 3 — отказ по числу; повторный apply по приору — снова приор (не «своя вилка»)', () => {
    const pt = (v: number, basis: 'measured' | 'assumed') => [{ key: 'serviceMean:gp-visit', value: v, basis, path: 'THER.serviceMean' }];
    const a2 = aggregate([pt(18, 'measured'), pt(20, 'measured'), pt(22, 'assumed')].map((points, i) => ({ caseId: `k${i}`, industry: 'clinic', origin: 'real' as const, points, skipped: [] })));
    const x = applyPriors(clinicNet(), 'hour', { steps: { THER: 'gp-visit' }, routes: {} }, a2, 'clinic', priorsCfg()).items.find((i) => i.path === 'THER.serviceMean')!;
    expect(x).toMatchObject({ status: 'refused', why: '«serviceMean:gp-visit»: замер есть в 2 кейсах из 3 (ещё в 1 — допущение, в приор не идёт)' });
    const r1 = applyPriors(clinicNet(), 'hour', labels, agg(), 'clinic', priorsCfg());
    const r2 = applyPriors(r1.net, 'hour', labels, agg(), 'clinic', priorsCfg());
    expect(r2.items.find((i) => i.path === 'THER.serviceMean')).toMatchObject({ status: 'applied', lo: 0.3, hi: 0.3667 });
  });

  it('доля выхода с долями по типам заявок (неявки клиники) — приор не ложится, причина названа', () => {
    const a = aggregate([0.03, 0.05, 0.09].map((v, i) => ({ caseId: `k${i}`, industry: 'clinic', origin: 'real' as const, points: [{ key: 'route:no-show', value: v, basis: 'measured' as const, path: 'REG.to.SINK' }], skipped: [] })));
    const x = applyPriors(clinicNet(), 'hour', { steps: {}, routes: { 'REG.to.SINK': 'no-show' } }, a, 'clinic', priorsCfg()).items.find((i) => i.path === 'REG.to.SINK')!;
    expect(x.status).toBe('dead');
    expect(x.why).toMatch(/доли по типам заявок/);
  });

  it('позже пришёл замер — перекрывает приор: apply больше не трогает, VOI считает измеренным', () => {
    const r1 = applyPriors(clinicNet(), 'hour', labels, agg(), 'clinic', priorsCfg());
    expect(r1.items.find((x) => x.path === 'THER.serviceMean')!.status).toBe('applied');
    const later = setMark(r1.net, 'THER.serviceMean', { ...measured, at: 0.33 });
    const r2 = applyPriors(later, 'hour', labels, agg(), 'clinic', priorsCfg());
    expect(r2.items.find((x) => x.path === 'THER.serviceMean')!.status).toBe('measured');
    const ex: VoiExcluded[] = [];
    voiCandidates(r2.net, 'leadP95', VOI_DEFAULT_REL, ex);
    expect(ex.find((e) => e.path === 'THER.serviceMean')!.kind).toBe('measured');
  });

  it('«не задано» получает медиану приора; число вне вилки — вилка расширена с пометкой', () => {
    const gap = setMark(clinicNet(), 'THER.serviceMean', { tag: 'gap' });
    const r = applyPriors(gap, 'hour', labels, agg(), 'clinic', priorsCfg());
    expect(paramValue(r.net, 'THER.serviceMean')).toBe(0.3333);
    expect(r.net.params!['THER.serviceMean']!.tag).toBe('assumed');
    const far = withParam(clinicNet(), 'THER.serviceMean', 0.9);
    const x = applyPriors(far, 'hour', labels, agg(), 'clinic', priorsCfg()).items.find((i) => i.path === 'THER.serviceMean')!;
    expect(x).toMatchObject({ status: 'applied', lo: 0.3, hi: 0.9 });
    expect(x.why).toMatch(/вне вилки отрасли 0.3–0.3667 — вилка расширена/);
  });

  it('VOI: вилка приора вместо ±25 % — уже (время терапевта) и шире (направление на УЗИ), подписана «prior»', () => {
    const before = voiCandidates(clinicNet(), 'leadP95', VOI_DEFAULT_REL, []);
    const t0 = before.find((c) => c.path === 'THER.serviceMean')!;
    const s0 = before.find((c) => c.path === 'CARD.to.US')!;
    expect(t0).toMatchObject({ basis: 'default', lo: 0.33 * 0.75, hi: 0.33 * 1.25 });
    expect(s0.basis).toBe('default');
    const after = voiCandidates(applyPriors(clinicNet(), 'hour', labels, agg(), 'clinic', priorsCfg()).net, 'leadP95', VOI_DEFAULT_REL, []);
    const t1 = after.find((c) => c.path === 'THER.serviceMean')!;
    const s1 = after.find((c) => c.path === 'CARD.to.US')!;
    expect(t1).toMatchObject({ basis: 'prior', lo: 0.3, hi: 0.3667 });
    expect(t1.hi - t1.lo).toBeLessThan(t0.hi - t0.lo); // narrowed honestly
    expect(s1).toMatchObject({ basis: 'prior', lo: 0.05, hi: 0.3 });
    expect(s1.hi - s1.lo).toBeGreaterThan(s0.hi - s0.lo); // widened honestly
    // other numbers are still a ±25 % assumption
    expect(after.find((c) => c.path === 'CARD.serviceMean')!.basis).toBe('default');
  });

  it('гейт не выполнен — ни одного числа, все с причиной гейта', () => {
    const n0 = clinicNet();
    const r = applyPriors(n0, 'hour', labels, agg(), 'clinic', priorsCfg({ minCases: 4 }));
    expect(r.gate.ok).toBe(false);
    expect(r.items.filter((x) => x.status === 'applied')).toEqual([]);
    expect(r.items.find((x) => x.path === 'THER.serviceMean')!.why).toBe('в отрасли «clinic» 3 кейсов из 4 — приор отрасли не применяю');
    expect(r.net).toBe(n0); // the network did not change
    expect(r.net.params?.['THER.serviceMean']?.source ?? '').not.toMatch(new RegExp(`^${PRIOR_NOTE_PREFIX}`));
  });
});

describe('U3-П9: хранилище вне репозитория, конфиг, метки', () => {
  it('реальные кейсы в git-репозиторий — отказ; --aggregate — можно, без имён и путей', async () => {
    const { dir, cards } = threeCases(['real', 'real', 'real']);
    const repo = join(dir, 'repo');
    mkdirSync(join(repo, '.git'), { recursive: true });
    const inRepo = join(repo, 'priors.json');
    expect(insideGitRepo(inRepo)).toBe(true);
    const b = await ops(['priors', 'build', ...cards, '--store', inRepo]);
    expect(b.doc.status).toBe('refused');
    expect(b.doc.errors[0]!.code).toBe('E_PRIOR_REPO');
    expect(existsSync(inRepo)).toBe(false);
    const g = await ops(['priors', 'build', ...cards, '--store', inRepo, '--aggregate']);
    expect(g.code).toBe(0);
    const t = readFileSync(inRepo, 'utf-8');
    expect(t).not.toMatch(/клиника-c|THER|REG\.to/);
    // an aggregate is equally valid for apply
    const out = join(dir, 'n.json');
    const a = await ops(['priors', 'apply', CLINIC, '--card', cards[0]!, '--store', inRepo, '--out', out]);
    expect(a.code).toBe(0);
    expect(a.doc.result.items.find((x: { path: string }) => x.path === 'THER.serviceMean')).toMatchObject({ status: 'applied', lo: 0.3, hi: 0.3667 });
    // synthetic data may go into the repository (no client data)
    const syn = threeCases(['synthetic', 'synthetic', 'synthetic']);
    expect((await ops(['priors', 'build', ...syn.cards, '--store', join(repo, 'syn.json')])).code).toBe(0);
  });

  it('порог — из конфига; флагом только поднять', () => {
    expect(PRIORS_CONFIG.minCases).toBe(3);
    const r = parsePriorsArgs(['priors', 'status', '--min-cases', '2']);
    expect(r.ok).toBe(false);
    expect(parsePriorsArgs(['priors', 'status', '--min-cases', '5'])).toMatchObject({ ok: true, a: { minCases: 5 } });
  });

  it('метки: неизвестный шаг, спор метки модели и карточки, плохой id — ошибка, не пропуск', () => {
    const net = { ...clinicNet(), business: { THER: { stepType: 'gp-visit' } } };
    expect(labelsOf(net, { stepTypes: { NOPE: 'x' } })).toEqual({ errors: ['карточка: stepTypes — шага «NOPE» в модели нет'] });
    expect(labelsOf(net, { stepTypes: { THER: 'other' } })).toEqual({ errors: ['карточка: stepTypes["THER"]: тип «other» спорит с «gp-visit» — метка должна быть одна'] });
    expect('errors' in labelsOf(net, { stepTypes: { THER: 'Gp Visit' } })).toBe(true);
    expect(labelsOf(net, { routeTypes: { 'REG.to.NOPE': 'x' } })).toEqual({ errors: ['метка выхода «REG.to.NOPE»: такого выхода нет (или в эту цель ведут два ребра)'] });
  });
});

describe('U3-П9: правки ревью', () => {
  const real3 = (key: string, vals: number[], industry = 'clinic') => aggregate(vals.map((v, i) => ({ caseId: `k${i}`, industry, origin: 'real' as const, points: [{ key, value: v, basis: 'measured' as const, path: 'x' }], skipped: [] })));

  it('H1: «не задано» у доли — число не сдвигается, замер соседнего выхода цел', () => {
    let net = setMark(clinicNet(), 'CARD.to.US', { tag: 'gap' });
    net = setMark(net, 'CARD.to.PAY', { ...measured, at: 0.75 });
    const r = applyPriors(net, 'hour', { steps: {}, routes: { 'CARD.to.US': 'referral-us', 'CARD.to.PAY': 'to-pay' } }, { ...real3('route:referral-us', [0.05, 0.2, 0.3]), }, 'clinic', priorsCfg());
    const x = r.items.find((i) => i.path === 'CARD.to.US')!;
    expect(x.status).toBe('applied');
    expect(x.why).toMatch(/число не сдвинуто/);
    expect(paramValue(r.net, 'CARD.to.US')).toBe(0.15);
    expect(paramValue(r.net, 'CARD.to.PAY')).toBe(0.75);
    expect(originOf(r.net, 'CARD.to.PAY').tag).toBe('measured');
  });

  it('H2: импорт отбросил часть модели — apply отказывает, модель не пишется', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'priors-h2-'));
    const pkg = JSON.parse(CLINIC_TEXT);
    pkg.model.business = { THER: { stepType: 5, title: 'Терапевт' } };
    const f = join(dir, 'm.json');
    writeFileSync(f, JSON.stringify(pkg));
    const { cards } = threeCases(['real', 'real', 'real']);
    const store = join(dir, 's.json');
    expect((await ops(['priors', 'build', ...cards, '--store', store])).code).toBe(0);
    const out = join(dir, 'o.json');
    const a = await ops(['priors', 'apply', f, '--card', cards[0]!, '--store', store, '--out', out]);
    expect(a.doc.status).toBe('invalid');
    expect(a.doc.errors[0]!.text).toMatch(/часть отброшена/);
    expect(existsSync(out)).toBe(false);
  });

  it('M1: журнал под меткой «условно» перекрывает приор, но в чужой приор замером не идёт', () => {
    const csv = readFileSync(join(ROOT, 'docs/cases/synthetic-log/events.csv'), 'utf-8');
    const d = opsDiscoverApply(csv, { net: 'events.csv', out: '-', full: false, unit: 'hour' });
    const dn = importSandbox(d.netText!).net;
    const weak = setMark(dn, 'GATE.serviceMean', { ...dn.params!['GATE.serviceMean']!, tag: 'assumed' });
    const lb = { steps: { GATE: 'gp-visit' }, routes: {} };
    expect(casePoints(weak, 'hour', lb).points.find((p) => p.path === 'GATE.serviceMean')!.basis).toBe('assumed');
    expect(casePoints(dn, 'hour', lb).points.find((p) => p.path === 'GATE.serviceMean')!.basis).toBe('measured');
  });

  it('M2: пакет после миграции 0.x без единицы — единица неизвестна, время в приор не идёт', () => {
    const n = clinicNet();
    const { costs: _c, ...noCosts } = n;
    const pkg = migrate({ kind: SANDBOX_EXPORT_KIND, version: SANDBOX_EXPORT_VERSION, net: noCosts as SandboxNet, positions: {} }, { packageId: 'x', createdAt: '2026-11-27T00:00:00Z' });
    expect(pkg.model.timeUnit).toBe('hour'); // migration writes "hour" as a guess…
    expect(unitOfModel(JSON.stringify(pkg), noCosts as SandboxNet)).toBeNull(); // …priors do not treat that as knowledge
    expect(unitOfModel(CLINIC_TEXT, n)).toBe('hour');
  });

  it('M4: метка приора + журнал (provenance) — VOI считает число измеренным', () => {
    const csv = readFileSync(join(ROOT, 'docs/cases/synthetic-log/events.csv'), 'utf-8');
    const { net: n0 } = netFromEstimates(estimateFromLog(parseLog(csv).records, { seed: 3 }));
    const v = paramValue(n0, 'GATE.serviceMean')!;
    const net = setMark(n0, 'GATE.serviceMean', { tag: 'assumed', source: `${PRIOR_NOTE_PREFIX} «clinic», 3 кейсов: …`, lo: v / 2, hi: v * 2 });
    const ex: VoiExcluded[] = [];
    voiCandidates(net, 'leadP95', VOI_DEFAULT_REL, ex);
    expect(ex.find((e) => e.path === 'GATE.serviceMean')?.kind).toBe('measured');
  });

  it('M5: агрегат несогласован (чисел больше, чем кейсов) — отказ; «constructor» — обычная отрасль', () => {
    const bad = { kind: 'ops-architect/industry-priors', version: 1, aggregated: true, industries: { clinic: { cases: { real: 3, synthetic: 0 }, params: { 'serviceMean:gp-visit': { real: [1, 2, 3, 4, 5, 6, 7, 8], synthetic: [], notMeasured: { real: 0, synthetic: 0 } } } } } };
    expect(parseStore(JSON.stringify(bad))).toMatch(/чисел больше, чем кейсов/);
    const unsorted = { ...bad, industries: { clinic: { cases: { real: 3, synthetic: 0 }, params: { k: { real: [3, 1, 2], synthetic: [], notMeasured: { real: 0, synthetic: 0 } } } } } };
    expect(parseStore(JSON.stringify(unsorted))).toMatch(/по возрастанию/);
    const g = industryGate(real3('serviceMean:x', [1, 2, 3], 'constructor'), 'constructor', priorsCfg());
    expect(g.ok).toBe(true);
  });

  it('мутанты M11/M21: синтетика без флага не в вилке; кейс — один голос (медиана своих шагов)', () => {
    const pt = (vals: number[]) => vals.map((v) => ({ key: 'serviceMean:gp-visit', value: v, basis: 'measured' as const, path: 'x' }));
    const mk = (origin: 'real' | 'synthetic', vals: number[], i: number): StoreCase => ({ caseId: `k${i}`, industry: 'clinic', origin, points: pt(vals), skipped: [] });
    const lb = { steps: { THER: 'gp-visit' }, routes: {} };
    // a synthetic case with an extreme number: without --allow-synthetic it does not enter the range
    const a1 = aggregate([mk('real', [18], 0), mk('real', [20], 1), mk('real', [22], 2), mk('synthetic', [60], 3)]);
    expect(applyPriors(clinicNet(), 'hour', lb, a1, 'clinic', priorsCfg()).items.find((i) => i.path === 'THER.serviceMean')).toMatchObject({ status: 'applied', lo: 0.3, hi: 0.3667 });
    expect(applyPriors(clinicNet(), 'hour', lb, a1, 'clinic', priorsCfg({ allowSynthetic: true })).items.find((i) => i.path === 'THER.serviceMean')).toMatchObject({ status: 'applied', lo: 0.3, hi: 1 });
    // a case with two steps of one type (10 and 30 min) is one vote of 20, not two numbers 10 and 30
    const a2 = aggregate([mk('real', [10, 30], 0), mk('real', [18], 1), mk('real', [22], 2)]);
    expect(a2['clinic']!.params['serviceMean:gp-visit']!.real).toEqual([18, 20, 22]);
  });

  it('M6: одна модель под двумя caseId — отказ сборки', async () => {
    const { dir, cards } = threeCases(['real', 'real', 'real']);
    const dup = join(dir, 'dup.card.json');
    const c0 = JSON.parse(readFileSync(cards[0]!, 'utf-8'));
    writeFileSync(dup, JSON.stringify({ ...c0, caseId: 'другое-имя' }));
    const b = await ops(['priors', 'build', ...cards, dup, '--store', join(dir, 's.json')]);
    expect(b.doc.status).toBe('invalid');
    expect(b.doc.errors[0]!.text).toMatch(/та же, что у «клиника-c1»/);
  });

  it('LOW: метки типов не меняют planId; правленный после замера — отказ с причиной', () => {
    const n = clinicNet();
    const labeled = { ...n, business: { ...(n.business ?? {}), THER: { ...(n.business?.['THER'] ?? {}), stepType: 'gp-visit', routeTypes: { US: 'x' } } } };
    expect(JSON.stringify(hashableNet(labeled))).toBe(JSON.stringify(hashableNet(n)));
    const st = withParam(setMark(n, 'THER.serviceMean', { ...measured, at: 0.33 }), 'THER.serviceMean', 0.5);
    const x = applyPriors(st, 'hour', { steps: { THER: 'gp-visit' }, routes: {} }, real3('serviceMean:gp-visit', [18, 20, 22]), 'clinic', priorsCfg()).items.find((i) => i.path === 'THER.serviceMean')!;
    expect(x.status).toBe('refused');
    expect(x.why).toMatch(/правлено после замера.*сначала разберитесь/);
  });
});
