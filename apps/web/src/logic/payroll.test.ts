/**
 * Payroll from people and shifts — rate × paid time (step shifts / pool person's shift × show-up probability;
 * "on call" is not paid); without a rate — the teaching server price, marked as such.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import { payroll, scheduleIntegral, meanRate } from './payroll.js';
import { capacityIntegral } from '@ops/core';
import { evaluateRunEconomics, DEFAULT_ECONOMICS } from './economics.js';
import { assumptionsOf } from './assumptions.js';
import { exportSandbox, importSandbox, hashableNet, validateSandbox, type SandboxNet } from './sandbox.js';
import { useSandboxStore } from '../sandbox-store.js';
import { PayrollView, payrollWindow } from '../components/designer/payroll-ui.js';

const net0 = (): SandboxNet => ({
  source: { lambda: 0.5, cv: 1 },
  stations: [
    { id: 'S1', label: 'Выдача', serviceMean: 1, serviceCv: 1, servers: 2, out: [{ to: 'S2', prob: 1 }] },
    { id: 'S2', label: 'Приёмка', serviceMean: 0.5, serviceCv: 1, servers: 3, out: [{ to: 'SINK', prob: 1 }],
      staffing: { steps: [{ until: 8, servers: 1 }, { until: 24, servers: 0 }], period: 24 } },
  ],
});
const pool = (): SandboxNet => ({
  ...net0(),
  stations: net0().stations.map(({ staffing: _s, ...s }) => ({ ...s, staffedBy: 'pool' as const })),
  resources: [
    { id: 'R1', label: 'Старший', skills: { S1: 1 }, rate: 10 },
    { id: 'R2', skills: { S2: 1 }, staffing: { steps: [{ until: 12, servers: 1, presence: 0.5 }, { until: 24, servers: 0, onCall: { kind: 'exponential', mean: 1 } as never }], period: 24 } },
  ],
});

describe('Д4: оплачиваемое время — как у движка, на реальном окне', () => {
  const day = { steps: [{ until: 9, servers: 0 }, { until: 18, servers: 3 }, { until: 20, servers: 1 }, { until: 24, servers: 0 }], period: 24 };
  it('интеграл смены шага совпадает с capacityIntegral движка на любом окне (кратном и некратном периоду)', () => {
    for (const [a, b] of [[0, 30], [10, 50], [100, 200], [1000, 8000], [5, 6], [23, 25]] as const) {
      expect(scheduleIntegral(day.steps, day.period, a, b, (x) => x.servers), `${a}–${b}`).toBeCloseTo(capacityIntegral(day as never, a, b), 9);
    }
  });
  it('ревью H1: смена без периода — одноразовая (после последней ступени людей нет)', () => {
    const once = { steps: [{ until: 8, servers: 2 }] };
    expect(scheduleIntegral(once.steps, undefined, 1000, 8000, (x) => x.servers)).toBe(0);
    expect(scheduleIntegral(once.steps, undefined, 0, 100, (x) => x.servers)).toBe(16);
    expect(capacityIntegral(once as never, 1000, 8000)).toBe(0);
    const n: SandboxNet = { ...net0(), stations: net0().stations.map((s) => (s.id === 'S2' ? { ...s, staffing: once } : s)) };
    expect(payroll(n, 7000, 1, 1000).lines.find((l) => l.id === 'S2')!.paid).toBe(0);
  });
  it('ступень после последней до конца периода — 0 людей', () => {
    expect(scheduleIntegral([{ until: 8, servers: 1 }], 24, 0, 48, (x) => x.servers)).toBe(16);
  });
  it('человек: в смене × вероятность выйти; «по звонку» — 0; без смен — всё окно', () => {
    const p = payroll(pool(), 24, 2, 0);
    expect(p.lines.find((l) => l.id === 'R2')!.paid).toBeCloseTo(6, 12);
    expect(p.lines.find((l) => l.id === 'R1')!.paid).toBe(24);
    // offset window: 6–18 → in the 6–12 shift (×0.5) = 3
    expect(payroll(pool(), 12, 2, 6).lines.find((l) => l.id === 'R2')!.paid).toBeCloseTo(3, 12);
  });
  it('ревью M3: внешний исполнитель — не в ФОТ, назван', () => {
    const n = { ...pool(), resources: [...pool().resources!, { id: 'EXT', label: 'Перевозчик', skills: { S1: 1 }, external: { party: 'Перевозчик' } }] } as SandboxNet;
    const p = payroll(n, 24, 2);
    expect(p.lines.map((l) => l.id)).toEqual(['R1', 'R2']);
    expect(p.externalSkipped).toEqual(['Перевозчик']);
    expect(assumptionsOf(n, DEFAULT_ECONOMICS).map((a) => a.text)).toContain('внешние исполнители (Перевозчик) в ФОТ не входят — их цена в договоре, в деньгах модели её нет');
  });
  it('ревью M4: средняя ставка ФОТ — для подсказки об оптимальной загрузке', () => {
    expect(meanRate(net0(), 1, 0, 24)).toEqual({ rate: 1, known: false });
    const all = { ...net0(), stations: net0().stations.map((s) => ({ ...s, rate: 10 })) };
    expect(meanRate(all, 1, 0, 24)).toEqual({ rate: 10, known: true });
    const half = { ...net0(), stations: net0().stations.map((s, i) => (i === 0 ? { ...s, rate: 10 } : s)) };
    // S1: 2 people × 10; S2: 1/3 person × 1 → (20 + 1/3) / (7/3)
    expect(meanRate(half, 1, 0, 24).rate).toBeCloseTo((20 + 1 / 3) / (7 / 3), 12);
    expect(meanRate(half, 1, 0, 24).known).toBe(false);
  });
  it('ревью M4: карточка решения считает оптимальную загрузку по ставке ФОТ на окне прогона (замок на вызов)', async () => {
    const { readFileSync } = await import('node:fs');
    const { resolve } = await import('node:path');
    const raw = readFileSync(resolve(process.cwd(), 'apps/web/src/logic/decision.ts'), 'utf8');
    expect(raw).toContain('const mr = meanRate(net, spec.costPerServer, meta.warmup, meta.horizon - meta.warmup);');
    expect(raw).toContain('optimalUtilization(spec.costOfDelayPerUnitTime, mr.rate)');
    expect(raw).not.toMatch(/optimalUtilization\(spec\.costOfDelayPerUnitTime, spec\.costPerServer\)/);
  });
  it('окно экономики — после прогрева: одноразовая смена в прогреве не стоит ничего', () => {
    const once = { ...net0(), stations: net0().stations.map((s) => (s.id === 'S2' ? { ...s, staffing: { steps: [{ until: 8, servers: 2 }] } } : s)) };
    const r = { windowLen: 100, Lsystem: 0, stations: [], leadTimes: [], dropped: 0, dlqCount: 0, departures: 0 } as never;
    const spec = { ...DEFAULT_ECONOMICS, costPerServer: 1, costPerBufferSlot: 0, costPerVisit: 0 };
    expect(evaluateRunEconomics(once, r, spec, 50).serverCost).toBeCloseTo(200, 9);
    expect(evaluateRunEconomics(once, r, spec, 0).serverCost).toBeCloseTo(216, 9);
  });
});

describe('Д4: ФОТ', () => {
  it('свои люди шагов: ставка × время; без ставки — учебная, помечено', () => {
    const n = { ...net0(), stations: net0().stations.map((s) => (s.id === 'S1' ? { ...s, rate: 5 } : s)) };
    const p = payroll(n, 24, 1);
    expect(p.lines.map((l) => [l.id, l.paid, l.rate, l.rateKnown, l.cost])).toEqual([['S1', 48, 5, true, 240], ['S2', 8, 1, false, 8]]);
    expect(p.total).toBe(248);
    expect(p.unknownRates).toBe(1);
  });
  it('пул: платим людям пула (не «приборам» шагов пула); «по звонку» отмечен', () => {
    const p = payroll(pool(), 24, 2);
    expect(p.lines.map((l) => [l.kind, l.id, l.label, l.paid, l.rate, l.cost])).toEqual([['person', 'R1', 'Старший', 24, 10, 240], ['person', 'R2', 'R2', 6, 2, 12]]);
    expect(p.onCallUnpaid).toBe(true);
    expect(payroll({ ...pool(), stations: pool().stations.map((s) => ({ ...s, staffedBy: undefined })) as never }, 24, 2).lines.every((l) => l.kind === 'station')).toBe(true);
  });
  it('экономика: статья ФОТ = payroll (смены учтены; раньше Σ servers × цена × окно)', () => {
    const r = { windowLen: 24, Lsystem: 0, stations: [], leadTimes: [], dropped: 0, dlqCount: 0, departures: 0 } as never;
    const e = evaluateRunEconomics(net0(), r, { ...DEFAULT_ECONOMICS, costPerServer: 1, costPerBufferSlot: 0, costPerVisit: 0 });
    expect(e.serverCost).toBeCloseTo(2 * 24 + 8, 9);
    expect(evaluateRunEconomics(pool(), r, { ...DEFAULT_ECONOMICS, costPerServer: 2 }).serverCost).toBeCloseTo(252, 9);
  });
});

describe('Д4: ставка в файле, хэше, проверке', () => {
  it('переживает экспорт → импорт; в хэш сценария не входит; отрицательная — ошибка', () => {
    const n = { ...pool(), stations: pool().stations.map((s, i) => (i === 0 ? { ...s, rate: 3 } : s)) };
    const back = importSandbox(exportSandbox(n)).net;
    expect(back.stations[0]!.rate).toBe(3);
    expect(back.resources![0]!.rate).toBe(10);
    const { resources, ...rest } = n;
    const plain = { ...rest, stations: rest.stations.map(({ rate: _r, ...s }) => s), resources: resources!.map(({ rate: _r, ...r }) => r) };
    expect(JSON.stringify(hashableNet(n))).toBe(JSON.stringify(hashableNet(plain as SandboxNet)));
    const bad = { ...net0(), stations: net0().stations.map((s, i) => (i === 0 ? { ...s, rate: -1 } : s)) };
    expect(validateSandbox(bad).some((i) => i.severity === 'error' && /ставка/.test(i.text))).toBe(true);
    // a rate given as a string or Infinity in the file — a loud refusal, not a silent teaching price
    const txt = exportSandbox(n);
    expect(() => importSandbox(txt.replace('"rate": 3', '"rate": "15"'))).toThrow(/ставка «15» — нужно число/);
    expect(() => importSandbox(txt.replace('"rate": 10', '"rate": "x"'))).toThrow(/ставка «x» — нужно число/);
    const badR = { ...pool(), resources: pool().resources!.map((r, i) => (i === 0 ? { ...r, rate: Number.NaN } : r)) };
    expect(validateSandbox(badR).some((i) => i.severity === 'error' && /ставка/.test(i.text))).toBe(true);
  });
});

describe('Д4: стор', () => {
  beforeEach(() => { useSandboxStore.setState({ net: net0(), message: '', result: null, decision: null, undoStack: [], redoStack: [], challenge: null }); });
  it('ставка — деньги: прогон жив, решение и кривая сняты; пусто — снять; отрицательная — отказ', () => {
    const result = { fake: true } as never;
    useSandboxStore.setState({ result, decision: { fake: 1 } as never, curve: { fake: 1 } as never });
    expect(useSandboxStore.getState().setRate('station', 'S1', 7)).toBeNull();
    expect(useSandboxStore.getState().net.stations[0]!.rate).toBe(7);
    expect(useSandboxStore.getState().result).toBe(result);
    expect(useSandboxStore.getState().decision).toBeNull();
    expect(useSandboxStore.getState().curve).toBeNull();
    expect(useSandboxStore.getState().setRate('station', 'S1', -2)).toMatch(/≥ 0/);
    expect(useSandboxStore.getState().net.stations[0]!.rate).toBe(7);
    useSandboxStore.getState().setRate('station', 'S1', undefined);
    expect('rate' in useSandboxStore.getState().net.stations[0]!).toBe(false);
  });
  it('ставка шага; ↶ правки числа ставку не откатывает', () => {
    useSandboxStore.getState().updateStation('S2', { serviceMean: 2 });
    expect(useSandboxStore.getState().setRate('station', 'S1', 9)).toBeNull();
    useSandboxStore.getState().undo();
    expect(useSandboxStore.getState().net.stations[1]!.serviceMean).toBe(0.5);
    expect(useSandboxStore.getState().net.stations[0]!.rate).toBe(9);
  });
  it('ставка человека пула; ↶ правки числа ставку не откатывает', () => {
    useSandboxStore.setState({ net: pool() });
    useSandboxStore.getState().updateStation('S1', { serviceMean: 2 });
    expect(useSandboxStore.getState().setRate('person', 'R2', 4)).toBeNull();
    useSandboxStore.getState().undo();
    expect(useSandboxStore.getState().net.stations[0]!.serviceMean).toBe(1);
    expect(useSandboxStore.getState().net.resources![1]!.rate).toBe(4);
    useSandboxStore.getState().redo();
    expect(useSandboxStore.getState().net.resources![1]!.rate).toBe(4);
  });
});

describe('Д4: допущения и показ', () => {
  it('в списке допущений: ставка не задана у N из M; «по звонку» не оплачивается', () => {
    const d = assumptionsOf(pool(), DEFAULT_ECONOMICS).filter((a) => a.kind === 'default').map((a) => a.text);
    expect(d).toContain(`ставка не задана у 1 из 2 (шаги со своими людьми и люди пула) — ФОТ по учебной цене прибора ${DEFAULT_ECONOMICS.costPerServer}`);
    expect(d).toContain('дежурство «по звонку» в ФОТ не входит — если его оплачивают, ФОТ занижен');
    const all = { ...pool(), resources: pool().resources!.map((r) => ({ ...r, rate: 1, staffing: undefined })) };
    expect(assumptionsOf(all, DEFAULT_ECONOMICS).some((a) => /ставка не задана|по звонку/.test(a.text))).toBe(false);
  });
  it('окно показа: неделя при заданной единице; иначе 100 ед. времени', () => {
    expect(payrollWindow(168)).toEqual({ len: 168, word: 'за неделю' });
    expect(payrollWindow(undefined)).toEqual({ len: 100, word: 'за 100 ед. времени (единица не задана)' });
  });
  it('панель: строки, поле ставки, учебная — ⚑; итог', () => {
    const html = renderToStaticMarkup(createElement(PayrollView, { pay: payroll(pool(), 168, 2), unit: 'ч', window: payrollWindow(168), onRate: () => null }));
    expect(html).toContain('data-sec="payroll"');
    expect(html).toContain('aria-label="ставка: Старший"');
    expect(html).toContain('data-rate="training"');
    expect(html).toContain('ставка не задана у 1');
    expect(html).toContain('👤 Старший');
    expect(renderToStaticMarkup(createElement(PayrollView, { pay: { total: 0, lines: [], unknownRates: 0, onCallUnpaid: false, externalSkipped: [] }, unit: 'ч', window: payrollWindow(168), onRate: () => null }))).toBe('');
  });
  it('сводка ставит панель ФОТ; панель берёт ставки из стора (замок на вызов)', async () => {
    const { readFileSync } = await import('node:fs');
    const { resolve } = await import('node:path');
    const raw = readFileSync(resolve(process.cwd(), 'apps/web/src/components/designer/DesignerPanel.tsx'), 'utf8');
    expect(raw.slice(raw.indexOf('if (selectedId === null) {'), raw.indexOf('designer-insp__head'))).toContain('<PayrollPanel />');
    const ui = readFileSync(resolve(process.cwd(), 'apps/web/src/components/designer/payroll-ui.tsx'), 'utf8');
    expect(ui).toContain('pay={payroll(net, w.len, fallback)}');
    expect(ui).toContain('onRate={setRate}');
  });
});
