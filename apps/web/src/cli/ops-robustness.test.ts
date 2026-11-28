/**
 * Robustness in the agent commands: `ops compare` — verdict flip over ranges, `ops explain` — "holds / measure" and
 * input spread, `ops report` — the "what it rests on" and "what to measure next" sections plus engine version and model hash.
 */
import { describe, it, expect } from 'vitest';
import { opsExplain, opsCompare, opsReport } from './ops-more.js';
import type { OpsRunArgs } from './ops-run.js';
import { BUSINESS_TEMPLATES } from '../logic/business-templates.js';
import { exportSandbox, SANDBOX_SINK, type SandboxNet } from '../logic/sandbox.js';
import { onePagerMarkdown, onePagerSections, type OnePagerInput } from '../logic/onepager.js';

const RUN: Omit<OpsRunArgs, 'metric'> = { net: 'n.json', out: '-', full: false, seed: 5, replications: 8, warmup: 300, horizon: 4000 };
const workshop = (): SandboxNet => BUSINESS_TEMPLATES.find((t) => t.id === 'biz-workshop')!.make();
// base — one fast worker, variant — two slow ones: at flow 0.3 the variant is worse, at the upper range edge 0.9 — better
const mm = (servers: number, tau: number, params?: SandboxNet['params']): SandboxNet => ({
  source: { lambda: 0.3, cv: 1, route: 'S1' },
  stations: [{ id: 'S1', label: 'Мастер', serviceMean: tau, serviceCv: 1, servers, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
  ...(params ? { params } : {}),
});
const LAMBDA = { 'source.lambda': { tag: 'assumed' as const, lo: 0.2, hi: 0.9 } };

describe('П3: ops compare — переворот вердикта по вилкам', () => {
  it('вилка, переворачивающая вердикт, найдена и названа; тот же сид — те же байты', async () => {
    const files = [{ text: exportSandbox(mm(1, 1, LAMBDA)), file: 'a.json' }, { text: exportSandbox(mm(2, 1.7, LAMBDA)), file: 'b.json' }];
    const doc = await opsCompare(files, { ...RUN, metric: 'leadMean' });
    expect(doc.status, JSON.stringify(doc.errors)).toBe('ok');
    const r = doc.result!.robustness;
    expect(r.kind).toBe('compare');
    expect(r.holds).toBe(false);
    expect(r.checked).toEqual(['source.lambda']);
    expect(r.flips![0]!.nominal.verdict).toBe(doc.result!.rows[1]!.verdict);
    expect(r.text).toMatch(/^Вывод держится, если source\.lambda ≤ [\d.]+ \(вилка 0\.2…0\.9, сейчас 0\.3\); все вилки сразу \(16 наборов входа\): «b\.json: хуже» держится в 12 из 16; измерить первым: source\.lambda$/);
    expect(r.measureFirst.map((m) => m.path)).toEqual(['source.lambda']);
    const again = await opsCompare(files, { ...RUN, metric: 'leadMean' });
    expect(JSON.stringify(again.result!.robustness)).toBe(JSON.stringify(r));
  }, 120_000);

  it('мастерская без вилок — «вывод держится»', async () => {
    const ws3 = workshop(); ws3.stations.find((s) => s.id === 'MAKE')!.servers = 3;
    const doc = await opsCompare([{ text: exportSandbox(workshop()), file: 'a.json' }, { text: exportSandbox(ws3), file: 'b.json' }], { ...RUN, seed: 3, replications: 3, warmup: 100, horizon: 3000 });
    expect(doc.status).toBe('ok');
    expect(doc.result!.robustness.holds).toBe(true);
    expect(doc.result!.robustness.text.startsWith('Вывод держится')).toBe(true);
    expect(doc.result!.robustness.flips).toEqual([]);
  }, 120_000);
});

describe('П3: ops explain — «держится / измерить первым» и разброс входа', () => {
  it('вилка у потока: проверена, разброс входа есть, список «что измерить» — пути пакета', async () => {
    const doc = await opsExplain(exportSandbox(mm(1, 1, { 'source.lambda': { tag: 'assumed', lo: 0.2, hi: 0.6 } })), 'm.json', RUN);
    expect(doc.status, JSON.stringify(doc.errors)).toBe('ok');
    const r = doc.result!.robustness!;
    expect(r.kind).toBe('model');
    expect(r.checked).toEqual(['source.lambda']);
    expect(r.input).not.toBeNull();
    expect(r.input!.params).toEqual(['source.lambda']);
    expect(r.input!.fromInput.hi).toBeGreaterThan(r.input!.fromInput.lo);
    expect(r.measureFirst[0]!.path).toBe('source.lambda');
    expect(r.holds).toBe(false);
    expect(r.text).toContain('измерить первым: source.lambda');
  }, 120_000);

  it('торнадо explain — слабые метки первыми под лимит 16: «условное» 20-е число не отрезано', async () => {
    const ROLE = [{ kind: 'observation' as const, role: 'мастер' }];
    const ids = ['S1', 'S2', 'S3', 'S4', 'S5', 'S6'];
    const net: SandboxNet = {
      source: { lambda: 0.3, cv: 1, route: 'S1' },
      stations: ids.map((id, i) => ({ id, serviceMean: 0.3, serviceCv: 1, servers: 1, out: [{ to: ids[i + 1] ?? SANDBOX_SINK, prob: 1 }] })),
      params: Object.fromEntries([
        'source.lambda', 'source.cv', ...ids.flatMap((id) => [`${id}.serviceMean`, `${id}.serviceCv`, `${id}.servers`]),
      ].map((p) => [p, p === 'S6.serviceCv' ? { tag: 'assumed' as const } : { tag: 'measured' as const, sources: ROLE }])),
    };
    const doc = await opsExplain(exportSandbox(net), 'n.json', { ...RUN, replications: 2, warmup: 50, horizon: 600 });
    expect(doc.status, JSON.stringify(doc.errors)).toBe('ok');
    expect(doc.result!.levers.map((l) => l.paramId)).toContain('S6.cv');
  }, 120_000);

  it('--no-levers — robustness: null (торнадо не считали)', async () => {
    const doc = await opsExplain(exportSandbox(mm(1, 1)), 'm.json', RUN, { levers: false });
    expect(doc.result!.robustness).toBeNull();
  }, 60_000);
});

describe('П9: ops report — на чём держится, что измерить, версия и хэш', () => {
  it('разделы и подвал с движком и хэшем модели; бит-в-бит', async () => {
    const text = exportSandbox(mm(1, 1, { 'source.lambda': { tag: 'assumed', lo: 0.2, hi: 0.6 } }));
    const doc = await opsReport(text, 'm.json', RUN);
    expect(doc.status, JSON.stringify(doc.errors)).toBe('ok');
    const md = doc.result!.markdown;
    expect(md).toContain('## На чём держится вывод');
    expect(md).toContain('## Что измерить дальше');
    expect(md).toContain('- 1. source.lambda (условно, вилка 0.2…0.6)');
    expect(md).toContain(`Движок ${doc.meta.engine}, контракт ${doc.meta.contract}, хэш модели ${String(doc.meta['netHash'])}.`);
    expect(doc.result!.sections.map((s) => s.title)).toContain('На чём держится вывод');
    expect(doc.result!.robustness!.measureFirst[0]!.path).toBe('source.lambda');
    const again = await opsReport(text, 'm.json', RUN);
    expect(JSON.stringify(again)).toBe(JSON.stringify(doc));
  }, 120_000);

  it('отчёт экрана без новых полей — прежний (нет разделов и строки движка)', () => {
    const i: OnePagerInput = {
      title: 'Т', date: 'д', run: { seed: 1, replications: 2, warmup: 0, horizon: 1 }, headline: [], unitKnown: true, money: null,
      pricesNote: null, approvals: [], meetings: [], rules: [], decision: null, assumptions: [], people: [], anonymize: false,
    };
    expect(onePagerSections(i).map((s) => s.title)).toEqual(['Главное', 'Решение']);
    expect(onePagerMarkdown(i)).not.toContain('Движок');
    const j = { ...i, robustness: { holds: ['h'], measure: [] }, provenance: { engine: 'E', contract: 'C', modelHash: 'H' } };
    expect(onePagerSections(j).map((s) => s.title)).toEqual(['Главное', 'Решение', 'На чём держится вывод', 'Что измерить дальше']);
    expect(onePagerSections(j)[3]!.lines[0]).toContain('Измерять первым нечего');
    expect(onePagerMarkdown(j)).toContain('Движок E, контракт C, хэш модели H.');
  });
});
