/**
 * "Empty means empty" and the assumptions list: placeholders, assumed values, drafts, unmarked numbers (including those that
 * cannot be marked), tool rules standing in for data — all in one list. Numbers the model does not read are not listed.
 * Shares and the customer shift are numbers too; a draft is not presented as "named"; the class comes from the entry step.
 */
import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import { assumptionsOf, assumptionCounts, unreadNumber } from './assumptions.js';
import { setMark } from './param-marks.js';
import { DEFAULT_ECONOMICS } from './economics.js';
import type { SandboxNet } from './sandbox.js';
import { AssumptionsView } from '../components/designer/assumptions-ui.js';

// the variability shape is chosen explicitly — otherwise the list gets a "shape not chosen" line (it has its own test below)
const net0 = (): SandboxNet => ({
  source: { lambda: 0.5, cv: 1, shape: 'lognormal' },
  stations: [
    { id: 'S1', label: 'Выдача', serviceMean: 1, serviceCv: 1, shape: 'lognormal', servers: 2, out: [{ to: 'S2', prob: 0.8 }, { to: 'SINK', prob: 0.2 }] },
    { id: 'S2', label: 'Приёмка', serviceMean: 0.5, serviceCv: 1, shape: 'lognormal', servers: 1, out: [{ to: 'SINK', prob: 1 }] },
  ],
});
const LOG = [{ kind: 'log' as const, note: 'журнал' }];
// step rates and the time unit are marked model numbers as well
const PATHS = ['source.lambda', 'source.cv', 'S1.serviceMean', 'S1.serviceCv', 'S1.servers', 'S1.to.S2', 'S1.to.SINK', 'S2.serviceMean', 'S2.serviceCv', 'S2.servers', 'S1.rate', 'S2.rate', 'costs.unitsPerWeek'];
/** everything is named and confirmed by the log; unit, patience and queue capacity are set */
function full(): SandboxNet {
  const b = net0();
  let n: SandboxNet = { ...b, source: { ...b.source, patienceMean: 4 }, stations: b.stations.map((s) => ({ ...s, inputCap: 10, rate: 12 })), costs: { unitsPerWeek: 168 } as never };
  for (const p of PATHS) n = setMark(n, p, { tag: 'measured', sources: LOG });
  return n;
}
/** own prices: every number differs from the teaching default */
const own = Object.fromEntries(Object.entries(DEFAULT_ECONOMICS).map(([k, v]) => [k, typeof v === 'number' ? v + 1 : v])) as typeof DEFAULT_ECONOMICS;
const texts = (n: SandboxNet, kind?: string) => assumptionsOf(n).filter((a) => kind === undefined || a.kind === kind).map((a) => a.text);

describe('А7: полный и пустой случаи', () => {
  it('всё подтверждено, единица, цены, терпение, места заданы — допущений нет', () => {
    expect(assumptionsOf(full(), own)).toEqual([]);
  });
  it('пустая модель: числа без метки по шагам (с долями) и вход; правила инструмента', () => {
    const list = assumptionsOf(net0(), DEFAULT_ECONOMICS);
    expect(list.filter((a) => a.kind === 'unmarked').map((a) => [a.about, a.text])).toEqual([
      ['S1', 'Выдача — время, разброс, люди, доля → Приёмка, доля → выход'],
      ['S2', 'Приёмка — время, разброс, люди'],
      ['source', 'вход — поток, разброс прихода'],
    ]);
    const def = list.filter((a) => a.kind === 'default').map((a) => a.text);
    expect(def[0]).toMatch(/^Цены не заданы/);
    expect(def.slice(1)).toEqual([
      `ставка не задана у 2 из 2 (шаги со своими людьми и люди пула) — ФОТ по учебной цене прибора ${DEFAULT_ECONOMICS.costPerServer}`,
      'единица времени не задана — время везде в «ед. времени» (час? минута?), ставки в час к ним не привязать',
      'терпение не задано — клиент ждёт сколько угодно, никто не уходит из очереди',
      'очередь без предела у 2 из 2 шагов — места в очереди не задано',
    ]);
    expect(assumptionCounts(list)).toEqual({ gap: 0, assumed: 0, draft: 0, unmarked: 3, default: 5 });
  });
});

describe('А7: метки', () => {
  it('заглушка и «условно» с числом; поправленный замер — «условно»', () => {
    let n = full();
    n = setMark(n, 'S1.serviceCv', { tag: 'gap' });
    n = setMark(n, 'S2.serviceMean', { tag: 'assumed' });
    n = setMark(n, 'S1.to.S2', { tag: 'assumed' });
    n = setMark(n, 'S1.serviceMean', { tag: 'measured', sources: LOG, at: 1 });
    n = { ...n, stations: n.stations.map((s) => (s.id === 'S1' ? { ...s, serviceMean: 3 } : s)) };
    expect(assumptionsOf(n).map((a) => [a.kind, a.about, a.text])).toEqual([
      ['gap', 'S1', 'Выдача — разброс (сейчас 1)'],
      ['assumed', 'S1', 'Выдача — время (сейчас 3)'],
      // the order follows how marks are stored in the network (the share is marked before the receiving step's time)
      ['assumed', 'S1', 'Выдача — доля → Приёмка (сейчас 0.8)'],
      ['assumed', 'S2', 'Приёмка — время (сейчас 0.5)'],
    ]);
  });
  it('H2: «из интервью» и «замер» без подтверждения — черновик; подтверждённые и решённые — нет', () => {
    let n = full();
    n = setMark(n, 'S1.serviceMean', { tag: 'interview', sources: [{ kind: 'interview', role: 'старший' }] });
    n = setMark(n, 'S2.serviceMean', { tag: 'measured' });
    n = setMark(n, 'S2.serviceCv', { tag: 'interview', sources: [{ kind: 'interview', role: 'а' }, { kind: 'document', role: 'б' }] });
    n = setMark(n, 'S1.serviceCv', { tag: 'interview', decided: true });
    expect(assumptionsOf(n).map((a) => [a.kind, a.text])).toEqual([
      ['draft', 'Выдача — время (сейчас 1) — из интервью, не подтверждено'],
      ['draft', 'Приёмка — время (сейчас 0.5) — замер, не подтверждено'],
    ]);
  });
  it('M1: метка на числе, которое модель не читает (пул, смены, профиль), — не в списке', () => {
    let n = full();
    n = setMark(n, 'S1.servers', { tag: 'gap' });
    n = setMark(n, 'source.cv', { tag: 'assumed' });
    n = { ...n, stations: n.stations.map((s) => (s.id === 'S1' ? { ...s, staffedBy: 'pool' as const } : s)), source: { ...n.source, profile: { kind: 'piecewise', steps: [{ until: 24, rate: 1 }], after: 'repeat' } as never } };
    expect(assumptionsOf(n).map((a) => a.kind)).toEqual(['unmarked']);
    expect(texts(n)).toEqual(['вход — поток по часам (профиль): пометить нельзя (метка λ — о масштабе профиля)']);
    expect(unreadNumber(n, 'S1.servers')).toBe(true);
    expect(unreadNumber(n, 'source.lambda')).toBe(true);
    expect(unreadNumber(n, 'S2.servers')).toBe(false);
  });
  it('L2: число из журнала (provenance) без метки — не «без метки»', () => {
    const { params, ...rest } = full();
    const n: SandboxNet = { ...rest, params: Object.fromEntries(Object.entries(params!).filter(([p]) => p !== 'S2.serviceMean')) };
    expect(texts(n, 'unmarked')).toEqual(['Приёмка — время']);
    const prov = { kind: 'log-import', records: 100, window: { from: 0, to: 100 }, assumptions: [], diagnoses: [],
      stations: [{ id: 'S2', logNode: 'S2', records: 100, serviceMean: { value: 0.5, ci: { lo: 0.45, hi: 0.55 }, n: 100 } }] } as unknown as SandboxNet['provenance'];
    expect(texts({ ...n, provenance: prov }, 'unmarked')).toEqual([]);
  });
  it('метка «не задано» на людях шага со сменами — не в списке (число не читается)', () => {
    const n = setMark({ ...full(), stations: full().stations.map((s) => (s.id === 'S2' ? { ...s, staffing: { kind: 'piecewise', steps: [{ until: 24, servers: 2 }], after: 'repeat' } as never } : s)) }, 'S2.servers', { tag: 'gap' });
    expect(assumptionsOf(n).map((a) => a.kind)).toEqual(['unmarked']);
  });
});

describe('А7: что пометить нельзя и правила инструмента', () => {
  it('M3: смены шага — «люди» не числятся, смены названы', () => {
    const n = { ...full(), stations: full().stations.map((s) => (s.id === 'S2' ? { ...s, staffing: { kind: 'piecewise', steps: [{ until: 8, servers: 1 }, { until: 24, servers: 2 }], after: 'repeat' } as never } : s)) };
    expect(texts(n)).toEqual(['Приёмка — смены (сколько людей по часам): пометить нельзя']);
  });
  it('доли без метки и сдвиг клиента без метки — в «без метки»; единственный выход — не число', () => {
    let n = full();
    const { params, ...rest } = n;
    n = { ...rest, params: Object.fromEntries(Object.entries(params!).filter(([p]) => !p.includes('.to.'))) };
    expect(texts(n, 'unmarked')).toEqual(['Выдача — доля → Приёмка, доля → выход']);
    // two edges to the same target — the share path is ambiguous, not a number (as in the input form)
    const dup: SandboxNet = { ...n, stations: n.stations.map((s) => (s.id === 'S1' ? { ...s, out: [{ to: 'S2', prob: 0.5 }, { to: 'S2', prob: 0.3 }, { to: 'SINK', prob: 0.2 }] } : s)) };
    expect(texts(dup, 'unmarked')).toEqual(['Выдача — доля → выход']);
    const appt = { ...full(), source: { ...full().source, appointment: { lateness: { kind: 'deterministic', value: 0 } } as never } };
    expect(texts(appt, 'unmarked')).toEqual(['вход — сдвиг клиента, растяжка опоздания', 'опоздание клиента к записи (вход): распределение пометить нельзя']);
  });
  it('M2: класс без своих чисел — по каждому шагу; со своим — на ВСЕХ шагах, недостающее с входного шага', () => {
    const base = full();
    const n = { ...base, source: { ...base.source, route: 'S2', classes: [
      { id: 'vip', share: 0.3, priority: 1 },
      { id: 'half', share: 0.2, priority: 2, serviceMean: 2 },
      { id: 'own', share: 0.4, priority: 3, serviceMean: 1, serviceCv: 0.5 },
      { id: 'cvonly', share: 0.1, priority: 4, serviceCv: 0.3 },
    ] } } as SandboxNet;
    expect(texts(n, 'default')).toEqual([
      'тип заявок «vip»: время и разброс — как у каждого шага (своих нет)',
      'тип заявок «half»: одно обслуживание на ВСЕХ шагах; разброс 1 — с входного шага «Приёмка»',
      'тип заявок «own»: одно обслуживание на ВСЕХ шагах',
      'тип заявок «cvonly»: одно обслуживание на ВСЕХ шагах; время 0.5 — с входного шага «Приёмка»',
    ]);
    // shares and per-type service times are marked numbers now; unmarked ones are listed per class, not as a single line
    expect(texts(n, 'unmarked')).toEqual([
      'класс «vip» — вес типа', 'класс «half» — вес типа, время', 'класс «own» — вес типа, время', 'класс «cvonly» — вес типа',
    ]);
  });
  it('люди пула: смены — пометить нельзя; дорога — числа без метки (Б-17); терпение и места — правила инструмента', () => {
    const n = { ...full(), resources: [{ id: 'R1', skills: { S1: 1 } }], transits: [{ id: 'T1', label: 'Перегон', meanTime: 1, cv: 0.5, out: [] }] } as unknown as SandboxNet;
    expect(texts(n, 'unmarked')).toEqual(['дорога «Перегон» — время в пути, разброс', 'люди пула (1): смены, присутствие — пометить нельзя; скорости по шагам — число «person.<id>.skill.<шаг>»']);
    // a marked road leaves the "unmarked" list
    const marked = setMark(setMark(n, 'T1.meanTime', { tag: 'measured', sources: LOG }), 'T1.cv', { tag: 'measured', sources: LOG });
    expect(texts(marked, 'unmarked')).toEqual(['люди пула (1): смены, присутствие — пометить нельзя; скорости по шагам — число «person.<id>.skill.<шаг>»']);
    const m = { ...full(), source: { ...full().source, patienceMean: undefined }, stations: full().stations.map((s, i) => (i === 0 ? { ...s, inputCap: undefined } : s)) } as SandboxNet;
    expect(texts(m, 'default')).toEqual(['терпение не задано — клиент ждёт сколько угодно, никто не уходит из очереди', 'очередь без предела у 1 из 2 шагов — места в очереди не задано']);
  });
  it('L1: два шага с одной подписью — различаются по id', () => {
    const b = net0();
    const n: SandboxNet = { ...b, stations: b.stations.map((s) => ({ ...s, label: 'Выдача' })) };
    expect(texts(n, 'unmarked').slice(0, 2)).toEqual(['Выдача (S1) — время, разброс, люди, доля → Выдача, доля → выход', 'Выдача (S2) — время, разброс, люди']);
  });
  it('мёртвая метка (ребра нет) — не в списке; доля, ставшая 1 после замера 0.2, — «условно» (честно)', () => {
    const n = setMark(full(), 'S1.to.S2', { tag: 'assumed' });
    const cut: SandboxNet = { ...n, stations: n.stations.map((s) => (s.id === 'S1' ? { ...s, out: [{ to: 'SINK', prob: 1 }] } : s)) };
    expect(assumptionsOf(cut).map((a) => [a.kind, a.text])).toEqual([['assumed', 'Выдача — доля → выход (сейчас 1)']]);
  });
});

describe('А7: панель', () => {
  it('по видам со счётчиками; шаг — ссылкой; правило модели — текстом; пусто — так и сказано', () => {
    const html = renderToStaticMarkup(createElement(AssumptionsView, { list: assumptionsOf(setMark(net0(), 'S1.serviceCv', { tag: 'gap' }), DEFAULT_ECONOMICS), onPick: () => {} }));
    expect(html).toContain('data-sec="assumptions"');
    expect(html).toContain('не задано 1 · без метки 3 · правила инструмента 5');
    expect(html).toContain('data-kind="gap"');
    expect(html).toContain('<button type="button" class="linklike">Выдача — разброс (сейчас 1)</button>');
    expect(html).toMatch(/<li>Цены не заданы/);
    const dr = renderToStaticMarkup(createElement(AssumptionsView, { list: assumptionsOf(setMark(full(), 'S1.serviceMean', { tag: 'interview' })), onPick: () => {} }));
    expect(dr).toContain('черновик 1');
    expect(dr).toContain('data-kind="draft"');
    const none = renderToStaticMarkup(createElement(AssumptionsView, { list: [], onPick: () => {} }));
    expect(none).toContain('допущений нет — каждое число подтверждено или решено');
    expect(none).not.toContain('open=""');
  });
  it('сводка ставит список допущений (замок на вызов)', async () => {
    const { readFileSync } = await import('node:fs');
    const { resolve } = await import('node:path');
    const raw = readFileSync(resolve(process.cwd(), 'apps/web/src/components/designer/DesignerPanel.tsx'), 'utf8');
    const summary = raw.slice(raw.indexOf('if (selectedId === null) {'), raw.indexOf('designer-insp__head'));
    expect(summary).toContain('<Assumptions />');
    const ui = readFileSync(resolve(process.cwd(), 'apps/web/src/components/designer/assumptions-ui.tsx'), 'utf8');
    expect(ui).toContain('list={assumptionsOf(net, economics)}');
  });
});

describe('калькулятор 11.11: форма разброса — выбор модели, названный в списке', () => {
  it('не выбрана — правило инструмента с именами узлов; выбрана (любая) или cv 0 — строки нет', () => {
    const b = net0();
    const bare: SandboxNet = { ...b, source: { lambda: 0.5, cv: 1 }, stations: b.stations.map(({ shape: _s, ...st }) => st), transits: [{ id: 'T', label: 'Курьер', meanTime: 1, cv: 0.5, out: [{ to: 'SINK', prob: 1 }] }] };
    const line = texts(bare, 'default').find((t) => t.startsWith('форма разброса не выбрана'));
    expect(line).toBe('форма разброса не выбрана (4: вход, Выдача, Приёмка, Курьер) — длинный хвост (логнормаль); калькуляторы очередей (Эрланг) считают иначе: ожидание в очереди расходится на 5–25% (больше при большом разбросе)');
    const chosen: SandboxNet = { ...bare, source: { ...bare.source, shape: 'gamma' }, stations: bare.stations.map((s) => ({ ...s, shape: 'gamma' as const })), transits: [{ ...bare.transits![0]!, shape: 'lognormal' }] };
    expect(texts(chosen).some((t) => t.startsWith('форма разброса'))).toBe(false);
    // cv 0 — no variability and no shape; with a profile arrivals are Poisson and the shape has no effect
    const flat: SandboxNet = { ...bare, source: { lambda: 0.5, cv: 1, profile: { kind: 'piecewise', after: 'repeat', steps: [{ until: 24, rate: 0.5 }] } }, stations: bare.stations.map((s) => ({ ...s, serviceCv: 0 })), transits: [] };
    expect(texts(flat).some((t) => t.startsWith('форма разброса'))).toBe(false);
    // arrivals without a profile but cv 0 (even flow) — the entry has no shape; a step with variability is named
    const evenIn: SandboxNet = { ...bare, source: { lambda: 0.5, cv: 0 }, transits: [] };
    expect(texts(evenIn, 'default').find((t) => t.startsWith('форма разброса'))).toBe('форма разброса не выбрана (2: Выдача, Приёмка) — длинный хвост (логнормаль); калькуляторы очередей (Эрланг) считают иначе: ожидание в очереди расходится на 5–25% (больше при большом разбросе)');
  });
});

describe('ревью 192f5fe: форма у типа заявок и у согласования', () => {
  it('№1: тип со своими числами — форма входного шага на ВСЕХ шагах; шаги с другой формой названы', () => {
    const b = net0();
    const n: SandboxNet = { ...b, source: { ...b.source, classes: [{ id: 'C', share: 1, priority: 0, serviceCv: 1 }] }, stations: [b.stations[0]!, { ...b.stations[1]!, shape: 'gamma' }] };
    const t = texts(n, 'default').find((x) => x.startsWith('тип заявок «C»'))!;
    expect(t).toContain('форма разброса — «длинный хвост» с входного шага, в том числе у шагов с другой формой (Приёмка)');
    // one shape everywhere — no caveat about the shape
    expect(texts(net0()).length).toBeGreaterThan(0);
    const same: SandboxNet = { ...n, stations: b.stations };
    expect(texts(same, 'default').find((x) => x.startsWith('тип заявок «C»'))).not.toContain('форма разброса');
  });
});
