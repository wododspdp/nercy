/**
 * Locks on "what was computed does not vanish on reload".
 *  • the model hash is the same after export → import (like a draft on reload), different after editing departments,
 *    income, a label, a number;
 *  • the packing carries NaN/∞ (the department computation contains them) — the result after parsing is the same;
 *  • reconciliation: the same model and run — fresh / saved (no run yet) / stale (other replications);
 *    a record of ANOTHER model is not shown (nothing foreign is slipped in);
 *  • "reload" — a new store over the same storage: what was computed is in place; a model edit — it is not.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { RENTAL_LIKE } from './motivation-rental.fixture.js';
import { departmentsAndMotivation } from './report-sections.js';
import { ensureEdgeKeys, exportSandbox, importSandbox, type SandboxNet } from './sandbox.js';
import { updateDepartment } from './motivation-edit.js';
import { orgView } from './org-view.js';
import {
  CALC_SLOT_MAX, calcModelHash, calcRunKey, matchCalc, packCalcData, pickSaved, readSlot, unpackCalcData, writeSlot,
} from './calc-persist.js';
import type { DraftStorage } from './draft-autosave.js';
import { createCalcStore, ensureSaved, resolveCalc } from '../calc-store.js';
import { isOrgDm, ORG_SLOT, orgCalcFor, orgKey, type OrgDm } from '../org-store.js';
import { isReportExtras, reportCalcFor, reportKey } from '../report-store.js';
import { OrgView } from '../components/OrgPanel.js';
import { OnePagerView } from '../components/SandboxPanel.js';
import { onePagerFromRun } from './onepager-run.js';
import { useSandboxStore } from '../sandbox-store.js';

const W = { seed: 5, warmup: 100, horizon: 2000 };
const REPS = 3;

class Mem implements DraftStorage {
  m = new Map<string, string>();
  getItem(k: string): string | null { return this.m.get(k) ?? null; }
  setItem(k: string, v: string): void { this.m.set(k, v); }
  removeItem(k: string): void { this.m.delete(k); }
}

let dm: OrgDm;
beforeAll(() => { dm = departmentsAndMotivation(RENTAL_LIKE, { ...W, replications: REPS }); });

const reload = (net: SandboxNet): SandboxNet => ensureEdgeKeys(importSandbox(exportSandbox(net)).net);

describe('Б-303: хэш модели', () => {
  it('тот же после экспорта → импорта (черновик при перезагрузке), включая ключи рёбер', () => {
    const keyed = ensureEdgeKeys(RENTAL_LIKE);
    expect(calcModelHash(reload(keyed))).toBe(calcModelHash(keyed));
    expect(calcModelHash(reload(RENTAL_LIKE))).toBe(calcModelHash(RENTAL_LIKE));
  });

  it('служебные id (ключи рёбер, счётчики — «добавил и удалил шаг») — та же модель', () => {
    const keyed = ensureEdgeKeys(RENTAL_LIKE);
    const relabeled: SandboxNet = {
      ...keyed, idSeq: (keyed.idSeq ?? 0) + 7, edgeSeq: (keyed.edgeSeq ?? 0) + 7, personSeq: (keyed.personSeq ?? 0) + 7,
      stations: keyed.stations.map((st) => ({ ...st, out: st.out.map((e) => ({ ...e, key: `z${e.key ?? ''}` })) })),
    };
    expect(calcModelHash(relabeled)).toBe(calcModelHash(keyed));
  });

  it('другой после правки отделов, дохода, подписи шага, числа шага', () => {
    const h = calcModelHash(RENTAL_LIKE);
    expect(calcModelHash(updateDepartment(RENTAL_LIKE, 'senior', { title: 'Старшие' }))).not.toBe(h);
    expect(calcModelHash(updateDepartment(RENTAL_LIKE, 'senior', { income: { base: 1234 } }))).not.toBe(h);
    const s0 = RENTAL_LIKE.stations[0]!;
    expect(calcModelHash({ ...RENTAL_LIKE, stations: [{ ...s0, label: `${s0.label ?? ''}!` }, ...RENTAL_LIKE.stations.slice(1)] })).not.toBe(h);
    expect(calcModelHash({ ...RENTAL_LIKE, stations: [{ ...s0, serviceMean: s0.serviceMean * 1.01 }, ...RENTAL_LIKE.stations.slice(1)] })).not.toBe(h);
  });

  it('буфер ∞ и «не задан» — разные модели', () => {
    const s0 = RENTAL_LIKE.stations[0]!;
    const inf = { ...RENTAL_LIKE, stations: [{ ...s0, buffer: Infinity }, ...RENTAL_LIKE.stations.slice(1)] } as SandboxNet;
    const none = { ...RENTAL_LIKE, stations: [{ ...s0, buffer: null }, ...RENTAL_LIKE.stations.slice(1)] } as unknown as SandboxNet;
    expect(calcModelHash(inf)).not.toBe(calcModelHash(none));
  });
});

describe('Б-303: упаковка', () => {
  it('расчёт отделов и мотивации после упаковки — тот же (NaN/∞ — меткой), проверка формы проходит', () => {
    const back = unpackCalcData(packCalcData(dm));
    expect(back).toEqual(dm);
    expect(isOrgDm(back)).toBe(true);
    // the tables from the restored one are the same as from the live one
    expect(orgView(RENTAL_LIKE, (back as NonNullable<OrgDm>).dep, (back as NonNullable<OrgDm>).mot, { anonymize: false }))
      .toEqual(orgView(RENTAL_LIKE, dm!.dep, dm!.mot, { anonymize: false }));
  });

  it('NaN, ±∞ — переживают, null остаётся null', () => {
    expect(unpackCalcData(packCalcData({ a: NaN, b: Infinity, c: -Infinity, d: null, e: [1, NaN] }))).toEqual({ a: NaN, b: Infinity, c: -Infinity, d: null, e: [1, NaN] });
  });

  it('битое / чужая версия / не та форма — пусто, старт не падает', () => {
    const m = new Mem();
    m.setItem(ORG_SLOT, '{не json');
    expect(readSlot(m, ORG_SLOT, isOrgDm)).toEqual([]);
    m.setItem(ORG_SLOT, JSON.stringify({ v: 2, items: [] }));
    expect(readSlot(m, ORG_SLOT, isOrgDm)).toEqual([]);
    m.setItem(ORG_SLOT, JSON.stringify({ v: 1, items: [{ key: { model: 'x', run: 'y', reps: 1 }, at: 't', data: { dep: {} } }] }));
    expect(readSlot(m, ORG_SLOT, isOrgDm)).toEqual([]);
    expect(isOrgDm({ dep: { departments: 'x', handoffs: [], people: [] }, mot: null })).toBe(false);
    expect(isOrgDm({ dep: { departments: [], handoffs: {}, people: [] }, mot: null })).toBe(false);
    expect(isOrgDm({ dep: { departments: [], handoffs: [], people: 1 }, mot: null })).toBe(false);
    expect(isOrgDm({ dep: { departments: [], handoffs: [], people: [] }, mot: { roles: 1 } })).toBe(false);
    expect(isOrgDm({ dep: { departments: [], handoffs: [], people: [] }, mot: null })).toBe(true);
    expect(isReportExtras({ robust: null, robustness: null, robustnessRefusal: null, dm: null })).toBe(true);
    expect(isReportExtras({ robust: null, robustness: { holds: [1], measure: [] }, robustnessRefusal: null, dm: null })).toBe(false);
  });

  it('слот: новая — первой, та же модель и прогон заменяются, не больше CALC_SLOT_MAX', () => {
    const m = new Mem();
    let items = readSlot<number>(m, 's', (d): d is number => typeof d === 'number');
    for (let i = 0; i < CALC_SLOT_MAX + 3; i++) items = writeSlot(m, 's', items, { key: { model: `m${i}`, run: 'r', reps: 1 }, at: 't', data: i });
    items = writeSlot(m, 's', items, { key: { model: `m${CALC_SLOT_MAX + 2}`, run: 'r', reps: 4 }, at: 't', data: 99 });
    const back = readSlot<number>(m, 's', (d): d is number => typeof d === 'number');
    expect(back).toHaveLength(CALC_SLOT_MAX);
    expect(back[0]!.data).toBe(99);
    expect(back.filter((x) => x.key.model === `m${CALC_SLOT_MAX + 2}`)).toHaveLength(1);
    expect(pickSaved(back, { model: 'm0', run: 'r', reps: null })).toBeNull();
  });
});

describe('Б-303: сверка', () => {
  const key = { model: 'M', run: 'R', reps: 3 };
  it('та же модель и прогон: свежо / сохранено / устарело по повторам; другая модель или прогон — устарело', () => {
    expect(matchCalc(key, { model: 'M', run: 'R', reps: 3 })).toBe('fresh');
    expect(matchCalc(key, { model: 'M', run: 'R', reps: null })).toBe('saved');
    expect(matchCalc(key, { model: 'M', run: 'R', reps: 4 })).toBe('stale');
    expect(matchCalc(key, { model: 'X', run: 'R', reps: 3 })).toBe('stale');
    expect(matchCalc(key, { model: 'M', run: 'X', reps: 3 })).toBe('stale');
    expect(matchCalc(null, { model: 'M', run: 'R', reps: 3 })).toBe('none');
  });

  it('ключ прогона: сид, прогрев, окно — каждый различает', () => {
    const k = calcRunKey(W);
    expect(calcRunKey({ ...W, seed: 6 })).not.toBe(k);
    expect(calcRunKey({ ...W, warmup: 101 })).not.toBe(k);
    expect(calcRunKey({ ...W, horizon: 2001 })).not.toBe(k);
    expect(calcRunKey({ ...W, replications: 3 })).not.toBe(calcRunKey({ ...W, replications: 4 }));
  });
});

describe('Б-303: перезагрузка — новый стор над тем же хранилищем', () => {
  it('«Отделы»: посчитанное на месте («сохранено» до прогона, «свежо» после прогона тем же сидом), правка — не наше', () => {
    const m = new Mem();
    const s1 = createCalcStore<OrgDm>(ORG_SLOT, isOrgDm, () => m);
    s1.getState().put(RENTAL_LIKE, orgKey(RENTAL_LIKE, W, REPS), dm);
    // "reload": a new store, the network from the draft (export → import)
    const s2 = createCalcStore<OrgDm>(ORG_SLOT, isOrgDm, () => m);
    ensureSaved(s2, ORG_SLOT, isOrgDm, () => m);
    const net = reload(RENTAL_LIKE);
    const before = orgCalcFor(s2.getState(), net, W, null);
    expect(before.state).toBe('saved');
    expect(before.dm).toEqual(dm);
    expect(before.net).toBe(net);
    expect(orgCalcFor(s2.getState(), net, W, { replications: REPS }).state).toBe('fresh');
    expect(orgCalcFor(s2.getState(), net, W, { replications: REPS + 1 }).state).toBe('stale');
    // a model edit after reload: nothing foreign is shown — neither tables nor "fresh"
    const edited = updateDepartment(net, 'senior', { title: 'Старшие' });
    expect(orgCalcFor(s2.getState(), edited, W, null)).toEqual({ state: 'no-run', net: null, dm: null });
    expect(orgCalcFor(s2.getState(), edited, W, { replications: REPS })).toEqual({ state: 'none', net: null, dm: null });
    // another seed is not ours either
    expect(orgCalcFor(s2.getState(), net, { ...W, seed: 6 }, { replications: REPS }).state).toBe('none');
  });

  it('в сессии: правка после расчёта — «устарело» по сети расчёта (как Б-282)', () => {
    const s = createCalcStore<OrgDm>('t', isOrgDm, () => null);
    s.getState().put(RENTAL_LIKE, orgKey(RENTAL_LIKE, W, REPS), dm);
    const edited = updateDepartment(RENTAL_LIKE, 'senior', { title: 'Старшие' });
    const r = resolveCalc(s.getState(), edited, { model: calcModelHash(edited), run: calcRunKey(W), reps: REPS });
    expect(r.state).toBe('stale');
    expect(r.net).toBe(RENTAL_LIKE);
  });

  it('«Отчёт»: ключ с полем повторов — другое поле R — не наше', () => {
    const m = new Mem();
    const s1 = createCalcStore('calc.report.v1', isReportExtras, () => m);
    const x = { robust: null, robustness: { holds: ['держится'], measure: [] }, robustnessRefusal: null, dm };
    s1.getState().put(RENTAL_LIKE, reportKey(RENTAL_LIKE, { ...W, replications: 2 }, REPS), x);
    const s2 = createCalcStore('calc.report.v1', isReportExtras, () => m);
    ensureSaved(s2, 'calc.report.v1', isReportExtras, () => m);
    expect(reportCalcFor(s2.getState(), RENTAL_LIKE, { ...W, replications: 2 }, null)).toEqual({ state: 'saved', data: x });
    expect(reportCalcFor(s2.getState(), RENTAL_LIKE, { ...W, replications: 3 }, null).state).toBe('no-run');
  });

  it('рендер «сохранено»: таблицы на месте, не притушены, кнопка выключена до прогона', () => {
    const v = orgView(RENTAL_LIKE, dm!.dep, dm!.mot, { anonymize: false });
    const html = renderToStaticMarkup(React.createElement(OrgView, { view: v, state: 'saved', hasDeps: true, anonymize: false, onToggle: () => {}, onCompute: () => {}, onCsv: () => {} }));
    expect(html).toContain('data-org-tables');
    expect(html).not.toContain('opacity');
    expect(html).toContain('💾 сохранено');
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>↻ Пересчитать/);
    const rep = renderToStaticMarkup(React.createElement(OnePagerView, {
      input: onePagerFromRun({ net: RENTAL_LIKE, result: null, economics: useSandboxStore.getState().economics, decision: null, run: { ...W, replications: REPS }, title: 'Отчёт', date: 'x', anonymize: false }),
      onToggle: () => {}, onPrint: () => {}, onMarkdown: () => {}, extrasState: 'saved', onCompute: () => {},
    }));
    expect(rep).toContain('data-report-extras="saved"');
    expect(rep).toContain('💾 сохранено');
    expect(rep).toMatch(/<button disabled=""[^>]*>↻ Пересчитать/);
  });
});

describe('Б-303: размер записи', () => {
  it('запись RENTAL_LIKE — меньше 200 КБ (слот из 6 — в квоте localStorage; на 24.11 — ≈8 КБ)', () => {
    const t = packCalcData(dm);
    expect(t.length).toBeLessThan(200_000);
  });
});
