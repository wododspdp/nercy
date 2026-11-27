/**
 * U2-П8 (Б-41, замер 26.11): бюджет событий сочетаний допущений (`JOINT_EVENT_BUDGET`). На большой модели (private reference case)
 * пары краёв + наборы входа добавляли +224 с к `ops compare` (7 мин 43 с всего) — теперь сочетания идут, пока
 * влезают в бюджет событий, а что не влезло — «не проверено» в выводе, не молча. Модель, влезшая целиком (здесь —
 * M/M/1), — вывод бит-в-бит как без бюджета; какие кейсы влезают — docs/final-criteria.md.
 */
import { describe, it, expect } from 'vitest';
import { SANDBOX_SINK, estimateEventCount, type SandboxNet } from './sandbox.js';
import { verdictFlips, compareRobustness, JOINT_EVENT_BUDGET, VERDICT_SAMPLES } from './robustness.js';

const mm = (servers: number, tau: number, params?: SandboxNet['params']): SandboxNet => ({
  source: { lambda: 0.3, cv: 1, route: 'S1' },
  stations: [{ id: 'S1', serviceMean: tau, serviceCv: 1, servers, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
  ...(params ? { params } : {}),
});
const FCFG = { seed: 5, R: 8, warmup: 300, horizon: 4000, metric: 'leadMean' as const };
// узкие вилки: по одному вердикт не переворачивают — все три числа идут в пары (3 пары)
const P = {
  'source.lambda': { tag: 'assumed' as const, lo: 0.28, hi: 0.32 },
  'source.cv': { tag: 'assumed' as const, lo: 0.9, hi: 1.1 },
  'S1.serviceCv': { tag: 'assumed' as const, lo: 0.9, hi: 1.1 },
};
const specsOf = () => [
  { id: 'v0', label: 'как есть', net: mm(1, 1, P), baseline: true },
  { id: 'v1', label: 'два медленных', net: mm(2, 1.7, P) },
];

describe('🔴 U2-П8: бюджет событий сочетаний (пары краёв + наборы входа)', () => {
  const full = verdictFlips(specsOf(), FCFG);
  const C = full.pairs!.checked;

  it('малая модель влезает целиком: без пометки бюджета, бит-в-бит как без бюджета', () => {
    expect(JOINT_EVENT_BUDGET).toBe(30_000_000);
    expect(full.checks.every((c) => !c.flips)).toBe(true);
    expect(C).toBeGreaterThanOrEqual(3);
    expect(full.pairs!.skipped).toBeUndefined();
    expect(full.input!.samples).toBe(VERDICT_SAMPLES);
    expect(full.input!.planned).toBeUndefined();
    expect(full.jointBudget).toBeUndefined();
    expect(JSON.stringify(verdictFlips(specsOf(), { ...FCFG, jointEventBudget: Infinity }))).toBe(JSON.stringify(full));
    const r = compareRobustness(specsOf()[0]!.net, full);
    expect(r.jointBudget).toBeUndefined();
    expect(r.text).not.toContain('бюджет событий сочетаний');
  }, 120_000);

  it('бюджет 0: ни одного угла и набора — всё названо «не проверено», «держится в сочетании» не утверждается', () => {
    const rep = verdictFlips(specsOf(), { ...FCFG, jointEventBudget: 0 });
    // по одному — те же проверки
    expect(JSON.stringify(rep.checks)).toBe(JSON.stringify(full.checks));
    expect(rep.pairs).toEqual({ checked: 0, flips: [], skipped: C, skippedBy: [{ variantId: 'v1', variantLabel: 'два медленных', skipped: C }] });
    expect(rep.input!.samples).toBe(0);
    expect(rep.input!.planned).toBe(VERDICT_SAMPLES);
    expect(rep.input!.byVariant[0]!.valid).toBe(0);
    expect(rep.jointBudget).toEqual({ events: 0, spent: 0 });
    const r = compareRobustness(specsOf()[0]!.net, rep);
    expect(r.jointHolds).toBe(false);
    expect(r.headline).toContain(`пары краёв: не проверено ${C} из ${C} («два медленных» — ${C}) — бюджет событий сочетаний`);
    expect(r.headline).toContain(`все вилки сразу: не проверено ${VERDICT_SAMPLES} из ${VERDICT_SAMPLES} наборов входа — бюджет событий сочетаний`);
    // ревью u2p8: ни одной пары и ни одного набора — «не проверено», а не «проверено не полностью»
    expect(r.headline.startsWith('Вывод держится по одному, в сочетании — не проверено (бюджет событий сочетаний)')).toBe(true);
    expect(r.headline).not.toContain('проверено не полностью');
    expect(r.text).toMatch(/^Вывод держится/);
    expect(r.jointBudget).toEqual({ events: 0, spent: 0, pairsSkipped: C, samples: 0, planned: VERDICT_SAMPLES });
  }, 120_000);

  it('бюджет на пары и часть наборов: пары целиком, наборы — до бюджета; потрачено ≤ бюджета; тот же сид — те же байты', () => {
    // стоимость одного прогона сочетания ≈ события обоих сценариев на R краёв (= R, он ≤ 30)
    const c0 = specsOf().reduce((t, s) => t + estimateEventCount(s.net, FCFG.horizon, FCFG.R), 0);
    const budget = c0 * (2 * C + 6);
    const rep = verdictFlips(specsOf(), { ...FCFG, jointEventBudget: budget });
    expect(rep.pairs!.checked).toBe(C);
    expect(rep.pairs!.skipped).toBeUndefined();
    expect(JSON.stringify(rep.pairs!.flips)).toBe(JSON.stringify(full.pairs!.flips));
    const n = rep.input!.samples;
    expect(n).toBeGreaterThan(0);
    expect(n).toBeLessThan(VERDICT_SAMPLES);
    expect(rep.input!.planned).toBe(VERDICT_SAMPLES);
    expect(rep.input!.method).toContain(`${n} из ${VERDICT_SAMPLES} (бюджет событий сочетаний)`);
    expect(rep.jointBudget!.events).toBe(budget);
    expect(rep.jointBudget!.spent).toBeLessThanOrEqual(budget);
    expect(rep.jointBudget!.spent).toBeGreaterThan(0);
    const v = rep.input!.byVariant[0]!;
    expect(v.samples).toBe(n);
    expect(v.valid).toBeLessThanOrEqual(n);
    // посчитанные наборы — первые из тех же 16 (тот же генератор): не больше «держится», чем у полного
    expect(v.held).toBeLessThanOrEqual(full.input!.byVariant[0]!.held);
    const r = compareRobustness(specsOf()[0]!.net, rep);
    expect(r.jointHolds).toBe(false);
    expect(r.headline).toContain(`все вилки сразу (${n} наборов входа)`);
    expect(r.headline).toContain(`не проверено ${VERDICT_SAMPLES - n} из ${VERDICT_SAMPLES} наборов входа — бюджет событий сочетаний`);
    expect(r.headline).not.toContain('пары краёв: не проверено');
    expect(JSON.stringify(verdictFlips(specsOf(), { ...FCFG, jointEventBudget: budget }))).toBe(JSON.stringify(rep));
  }, 120_000);

  it('пары упираются в половину бюджета: часть углов не посчитана и названа', () => {
    const c0 = specsOf().reduce((t, s) => t + estimateEventCount(s.net, FCFG.horizon, FCFG.R), 0);
    // половина бюджета — чуть больше одного угла: второй угол не влезает
    const rep = verdictFlips(specsOf(), { ...FCFG, jointEventBudget: c0 * 2.4 });
    expect(rep.pairs!.checked).toBe(1);
    expect(rep.pairs!.skipped).toBe(C - 1);
    const r = compareRobustness(specsOf()[0]!.net, rep);
    expect(r.headline).toContain(`пары краёв: не проверено ${C - 1} из ${C} («два медленных» — ${C - 1}) — бюджет событий сочетаний`);
    expect(r.jointBudget!.pairsSkipped).toBe(C - 1);
    // посчитано хоть что-то — «проверено не полностью», не «не проверено»
    expect(r.headline.startsWith('Вывод держится по одному, в сочетании — проверено не полностью (бюджет событий сочетаний)')).toBe(true);
    // «не проверено» — только когда НИ пар, НИ наборов: по отдельности каждого нуля мало
    const NOT = 'в сочетании — не проверено (бюджет событий сочетаний)';
    const noSamples = { ...rep, input: { ...rep.input!, samples: 0 } };
    expect(rep.pairs!.checked).toBeGreaterThan(0);
    expect(compareRobustness(specsOf()[0]!.net, noSamples).headline).not.toContain(NOT);
    const noPairs = { ...rep, pairs: { ...rep.pairs!, checked: 0 } };
    expect(rep.input!.samples).toBeGreaterThan(0);
    expect(compareRobustness(specsOf()[0]!.net, noPairs).headline).not.toContain(NOT);
    expect(compareRobustness(specsOf()[0]!.net, { ...noPairs, input: noSamples.input }).headline).toContain(NOT);
  }, 120_000);

  it('🔴 ревью u2p8: бюджет пар — поровну между вариантами; угол, уже посчитанный другим вариантом, — не «пропущен»', () => {
    // два одинаковых варианта: углы второго совпадают с углами первого (один прогон считает все сценарии сразу)
    const three = () => [...specsOf(), { id: 'v2', label: 'двойник', net: mm(2, 1.7, P) }];
    const c3 = three().reduce((t, s) => t + estimateEventCount(s.net, FCFG.horizon, FCFG.R), 0);
    const all3 = verdictFlips(three(), FCFG);
    expect(all3.pairs!.checked).toBe(2 * C);
    // половина бюджета ≈ 4 угла (угол ≈ c3, у краёв λ чуть дороже): доля первого — половина (≈ 2 → влез 1), второму —
    // остаток ≈ 3: его первый угол — из кэша первого (бесплатно, посчитан), ещё 2 — свои. Было «первый забирает всё»:
    // первый считал все 3, второй — из кэша, пропусков 0 — и второй вариант молча жил за счёт первого
    const rep = verdictFlips(three(), { ...FCFG, jointEventBudget: 2 * c3 * 4 });
    expect(rep.pairs!.skippedBy).toEqual([{ variantId: 'v1', variantLabel: 'два медленных', skipped: 2 }]);
    expect(rep.pairs!.checked).toBe(4);
    expect(rep.pairs!.skipped).toBe(2);
    expect(rep.jointBudget!.spent).toBeLessThanOrEqual(2 * c3 * 4);
    const r = compareRobustness(three()[0]!.net, rep);
    expect(r.headline).toContain('пары краёв: не проверено 2 из 6 («два медленных» — 2) — бюджет событий сочетаний');
    expect(r.headline).not.toContain('«двойник» —');
    // бюджет меньше угла на вариант: оба названы
    const r0 = compareRobustness(three()[0]!.net, verdictFlips(three(), { ...FCFG, jointEventBudget: 2 * c3 * 0.6 }));
    expect(r0.headline).toContain('(«два медленных» — 3, «двойник» — 3)');
  }, 120_000);
});
