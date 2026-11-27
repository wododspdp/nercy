/**
 * U2-П6 (доделка): «что замерить первым» на странице собственника — по РЕШЕНИЮ (ценность информации `logic/voi.ts`,
 * Б-801); отказ/дорого — порядок по размаху с честной пометкой; название варианта-рычага с человеком — по действию
 * («Цех: смена 12–21»). Вход — настоящие кейсы и настоящий `valueOfInformation` / `ops readiness --voi`.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { opsOnePager, variantName, voiCost, ONEPAGER_VOI_BUDGET, type OnePagerArgs } from './ops-onepager.js';
import { loadNet } from './ops-more.js';
import { opsReadinessVoi } from './ops-voi.js';
import { valueOfInformation, type VoiReport } from '../logic/voi.js';
import { economicsOf } from '../logic/economics.js';
import { leakContext, leverOwnerName, ownerLeaks, ownerVoi, roleAliases, voiLines, type OwnerVoi } from '../logic/owner-page.js';
import type { SandboxNet } from '../logic/sandbox.js';

const CASES = fileURLToPath(new URL('../../../../docs/cases/', import.meta.url));
const W = { replications: 2, seed: 1, warmup: 100, horizon: 1500 };
const rd = (f: string): { text: string; file: string } => ({ text: readFileSync(join(CASES, f), 'utf8'), file: join(CASES, f) });
const netOf = (t: string): SandboxNet => (loadNet(t) as { net: SandboxNet }).net;
const args = (net: string, vs: string[], extra: Partial<OnePagerArgs> = {}): OnePagerArgs => ({ net, vs: vs.map((file) => ({ file })), out: '-', ...W, ...extra });

const B2B = rd('b2b-sales/net.json');
const B2B_V = [rd('b2b-sales/net-sdr3.json'), rd('b2b-sales/net-ae4.json')];

describe('U2-П6 / Б-801: «что замерить» по решению', () => {
  it('b2b: страница говорит то же, что ops readiness --voi (решение и стоп), словами и без утечек', async () => {
    expect(voiCost(netOf(B2B.text), 'leadP95', 2, W.replications, W.horizon)).toBeLessThan(ONEPAGER_VOI_BUDGET);
    // объём ∝ (вариантов + 1) × R × окно: каждый набор гоняет базу и все варианты
    const c0 = voiCost(netOf(B2B.text), 'leadP95', 0, 4, 1000);
    expect(c0).toBeGreaterThan(0);
    expect(voiCost(netOf(B2B.text), 'leadP95', 2, 4, 1000)).toBeCloseTo(3 * c0, 6);
    expect(voiCost(netOf(B2B.text), 'leadP95', 0, 8, 2000)).toBeCloseTo(4 * c0, 6);
    const doc = await opsOnePager(B2B, B2B_V, args(B2B.file, B2B_V.map((v) => v.file)));
    expect(doc.status).toBe('ok');
    const r = doc.result!;
    const hold = r.sections.find((s) => s.title === 'На чём держится')!.lines;
    // настоящий производитель: та же команда аналитика с теми же файлами, R, сидом и окном
    const ref = await opsReadinessVoi([B2B, ...B2B_V], { net: B2B.file, out: '-', ...W, metric: 'leadP95' } as never);
    expect(ref.status).toBe('ok');
    const v = ref.result!.voi;
    const idx = v.decision === null ? 0 : Number(v.decision.id.slice(1));
    const names = ['как сейчас', ...r.options.map((o) => o.name)];
    expect(hold).toContain(idx === 0 ? 'При нынешних числах выгоднее оставить как есть.' : `При нынешних числах выгоднее «${names[idx]}».`);
    expect(hold.some((l) => l.startsWith('Дальше мерить не окупается'))).toBe(v.stop.stop);
    expect(hold.some((l) => /не удалось/.test(l))).toBe(false);
    expect(r.dropped).toEqual([]);
    const ctx = leakContext([netOf(B2B.text), ...B2B_V.map((x) => netOf(x.text))]);
    for (const l of hold) expect(ownerLeaks(l, ctx), l).toEqual([]);
    expect(hold.join(' ')).not.toMatch(/EVPP?I|ценност/i);
    expect(doc.warnings.filter((w) => w.code === 'W_ONEPAGER_VOI')).toEqual([]);
  }, 300_000);

  it('дорого или выключено — порядок по размаху с честной пометкой (и предупреждение аналитику)', async () => {
    const dear = await opsOnePager(B2B, B2B_V, args(B2B.file, B2B_V.map((v) => v.file), { voiBudget: 1 }));
    const h1 = dear.result!.sections[2]!.lines;
    expect(h1).toContain('Что замерить первым — здесь по тому, насколько число двигает итог; проверить, меняет ли оно выбор варианта, не удалось: расчёт по вашим данным слишком долгий.');
    expect(h1.some((l) => l.startsWith('При нынешних числах'))).toBe(false);
    expect(dear.warnings.some((w) => w.code === 'W_ONEPAGER_VOI' && /--voi-budget/.test(w.text))).toBe(true);
    expect(dear.result!.dropped).toEqual([]);
    const off = await opsOnePager(B2B, B2B_V, args(B2B.file, B2B_V.map((v) => v.file), { voiBudget: 0 }));
    expect(off.result!.sections[2]!.lines.some((l) => l.endsWith('не удалось: этот расчёт выключен.'))).toBe(true);
    // без вариантов выбора нет — ценность информации не считается, страница прежняя (без пометки)
    const solo = await opsOnePager(B2B, [], args(B2B.file, []));
    expect(solo.result!.sections[2]!.lines.some((l) => /не удалось|При нынешних/.test(l))).toBe(false);
  }, 300_000);

  it('ownerVoi: стоп, оговорки, порог переключения, объём замера — из настоящего отчёта voi (поля сдвинуты по веткам)', () => {
    const net = netOf(B2B.text);
    const specs = [{ id: 'v0', label: 'как сейчас', net, baseline: true }, ...B2B_V.map((x, i) => ({ id: `v${i + 1}`, label: `В${i + 1}`, net: netOf(x.text) }))];
    const real = valueOfInformation(specs, { seed: 1, R: 2, warmup: 100, horizon: 1500, metric: 'leadP95', economics: economicsOf(net), minEffectPct: 5, eventBudget: Infinity });
    expect('refused' in real).toBe(false);
    const v = real as VoiReport;
    const alias = roleAliases(net);
    const nameOf = (id: string): string => (id === 'v0' ? 'как сейчас' : `Вариант ${id.slice(1)}`);
    const ov = (x: VoiReport): OwnerVoi => ownerVoi(x, net, alias, null, null, nameOf);
    const it0 = v.items[0]!;
    // число, меняющее выбор: порог, допущение, объём
    const sw = { ...it0, switchShare: 0.4, evppi: 3, rangeBasis: 'default' as const, threshold: { side: 'hi' as const, holdsUpTo: it0.value, flipsAt: it0.hi, at: it0.hi, beyond: 'v2' }, sample: { n: 120, unit: 'x', conditions: [] } };
    const go = ov({ ...v, decision: { id: 'v1', label: 'В1', text: '' }, stop: { stop: false, why: '' }, items: [sw], joint: v.joint === null ? null : { ...v.joint, switchShare: 0.4, evpi: 3 }, excluded: [] });
    expect(go).toMatchObject({ decision: 'Вариант 1', stop: null, caution: null });
    expect(go.items[0]).toMatchObject({ assumed: true, n: 120, nNote: null, flip: { side: 'больше', to: 'Вариант 2', at: null } });
    const L = voiLines(go);
    expect(L[0]).toBe('При нынешних числах выгоднее «Вариант 1».');
    expect(L[1]).toMatch(/^Замерить первым: .+ — от этого зависит, какой вариант выбрать\.$/);
    expect(L[2]).toMatch(/ \(пределы — наше допущение\); если окажется больше нынешнего — выгоднее «Вариант 2»; хватит ≈ 120 /);
    // стоп: ни одно число не меняет выбор / меняет, но потеря мала / мерить нечего
    expect(ov({ ...v, stop: { stop: true, why: '' }, items: [{ ...it0, switchShare: 0, evppi: 0 }] }).stop).toBe('nothing-changes');
    expect(ov({ ...v, stop: { stop: true, why: '' }, items: [sw] }).stop).toBe('small-loss');
    expect(ov({ ...v, stop: { stop: true, why: '' }, items: [] }).stop).toBe('nothing-left');
    expect(voiLines(ov({ ...v, stop: { stop: true, why: '' }, items: [sw] })).some((l) => l.startsWith('Замерить первым'))).toBe(false);
    // оговорки: в шуме / лимит / только все вместе
    const quiet = { ...it0, switchShare: 0, evppi: 0 };
    expect(ov({ ...v, stop: { stop: false, why: '' }, items: [{ ...sw, evppi: 0 }], excluded: [] }).caution).toBe('noisy');
    expect(ov({ ...v, stop: { stop: false, why: '' }, items: [sw], joint: null, excluded: [{ path: 'x', kind: 'limit', why: '' }] }).caution).toBe('capped');
    expect(ov({ ...v, stop: { stop: false, why: '' }, items: [quiet], excluded: [], joint: { samples: 16, valid: 16, switchShare: 0.2, evpi: 1, evpiRel: null } }).caution).toBe('joint-only');
    // объём: у самой границы — «почти равноценны»; формулы нет — «заранее не сказать»
    expect(ov({ ...v, items: [{ ...sw, sample: { n: null, unit: '', conditions: [], refused: 'нужно больше 10000 наблюдений (12000): …' } }] }).items[0]!.nNote).toBe('too-close');
    expect(ov({ ...v, items: [{ ...sw, sample: { n: null, unit: '', conditions: [], refused: 'для этого числа формулы объёма выборки нет' } }] }).items[0]!.nNote).toBe('unknown');
    expect(ov({ ...v, decision: null }).decision).toBe('как сейчас');
  }, 300_000);
});

describe('U2-П6: название варианта-рычага с человеком — по действию', () => {
  const auto = rd('autoservice/model.json');
  const net = netOf(auto.text);
  const TITLE = (JSON.parse(auto.text) as { manifest?: { title?: string } }).manifest?.title ?? null;
  it('автосервис: «Механик 3 работает 12–21» → «Цех: смена 12–21»; подпись без людей — как есть', () => {
    const v = rd('autoservice/out/variant-late_shift.json');
    expect(variantName({ file: v.file }, v.text, TITLE, 2, net.levers ?? [], net).name).toBe('Цех: смена 12–21');
    const h = rd('autoservice/out/variant-hire_mech.json');
    expect(variantName({ file: h.file }, h.text, TITLE, 1, net.levers ?? [], net).name).toBe('Четвёртый механик 9–18');
  });
  it('leverOwnerName: смена, дежурство, найм; часы недели и неизвестное действие — null', () => {
    const p = (net.resources ?? []).find((r) => r.label !== undefined && r.label.length >= 2)!;
    const L = p.label!;
    expect(leverOwnerName({ label: `${L} на вызове`, ops: [{ resource: p.id, hours: [[18, 22]], daily: true, mode: 'onCall' }] }, net)).toMatch(/: на вызове 18–22$/);
    expect(leverOwnerName({ label: `Ещё как ${L}`, ops: [{ hire: { id: 'n', like: p.id, hours: [[9, 18]], daily: true } }] }, net)).toMatch(/: ещё сотрудник 9–18$/);
    expect(leverOwnerName({ label: `${L} по понедельникам`, ops: [{ resource: p.id, hours: [[30, 40]], mode: 'present' }] }, net)).toBeNull();
    expect(leverOwnerName({ label: `${L} быстрее`, ops: [{ set: 'x', value: 1 }] }, net)).toBeNull();
    // смена + неизвестное действие — словами не свести целиком: null (не половина названия)
    expect(leverOwnerName({ label: `${L} и быстрее`, ops: [{ resource: p.id, hours: [[9, 18]], daily: true, mode: 'present' }, { set: 'x', value: 1 }] }, net)).toBeNull();
    expect(leverOwnerName({ label: 'Без людей', ops: [{ resource: p.id, hours: [[9, 18]], daily: true, mode: 'present' }] }, net)).toBeNull();
    // одинаковые части не повторяются
    expect(leverOwnerName({ label: L, ops: [{ resource: p.id, hours: [[9, 18]], daily: true, mode: 'present' }, { resource: p.id, hours: [[9, 18]], daily: true, mode: 'present' }] }, net)).not.toMatch(/;/);
  });
});
