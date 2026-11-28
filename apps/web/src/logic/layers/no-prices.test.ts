/** The Designer does not show the trainer's teaching prices as business money ("$26.54" without a single price set). */
import { describe, it, expect } from 'vitest';
import { pricesSet, financeSummary, financeZone } from './finance.js';
import { buildLayerInput } from './view.js';
import { layerKey } from './types.js';
import { lensView } from './lens.js';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { FinanceSectionView } from '../../components/designer/layers-ui.js';
import { DEFAULT_ECONOMICS } from '../economics.js';
import { DEFAULT_LAYERS_CONFIG } from './config.js';
import { SANDBOX_SINK, type SandboxNet } from '../sandbox.js';

const net: SandboxNet = { source: { lambda: 0.8, cv: 1 }, stations: [{ id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] }] };
const base = (over: Partial<Parameters<typeof buildLayerInput>[0]> = {}) => buildLayerInput({
  systemId: 'draft', net, result: null, warmup: 0, horizon: 100, economics: DEFAULT_ECONOMICS, layerValues: {}, layersConfig: DEFAULT_LAYERS_CONFIG, bound: { finance: {}, errors: [] }, ...over,
} as never);

describe('цены заданы?', () => {
  it('учебная экономика и ни одной цены у узлов — не заданы', () => {
    expect(pricesSet(base())).toBe(false);
  });
  it('своя цена у узла — заданы', () => {
    expect(pricesSet(base({ layerValues: { [layerKey('draft', 'finance', 'S1')]: { delayCostRate: 5 } } } as never))).toBe(true);
  });
  it('экономика изменена — заданы', () => {
    expect(pricesSet(base({ economics: { ...DEFAULT_ECONOMICS, costOfDelayPerUnitTime: 4 } } as never))).toBe(true);
  });
  it('привязанная переменная — заданы', () => {
    expect(pricesSet(base({ bound: { finance: { S1: { delayCostRate: 2 } }, errors: [] } } as never))).toBe(true);
  });
});

describe('признак «цены не заданы» во входе слоя', () => {
  const r = { stations: [{ id: 'S1', rho: 0.8, wq: 2, lq: 1.6 }] };
  it('сводка «Денег» — «не заданы»; зона — серая; без признака — как раньше (суммы)', () => {
    const withRun = { ...base(), stations: r.stations } as never;
    expect(financeSummary({ ...(withRun as object), noPrices: true } as never)).toEqual([{ label: 'Цены', value: 'не заданы' }]);
    expect(financeZone({ ...(withRun as object), noPrices: true } as never, 'S1')).toBe('none');
    expect(financeSummary(withRun)[0]!.label).toBe('Цена задержки в ед. времени');
  });
});

describe('ревью 07.11: признак и его края', () => {
  it('«обещание ≤» и цена прибора — не цены слоя: признак не снимается', () => {
    expect(pricesSet(base({ economics: { ...DEFAULT_ECONOMICS, sloLeadTime: 20 } } as never))).toBe(false);
    expect(pricesSet(base({ economics: { ...DEFAULT_ECONOMICS, costPerServer: 2 } } as never))).toBe(false);
  });
  it('каждая из трёх цен слоя снимает признак', () => {
    for (const k of ['costPerVisit', 'costOfDelayPerUnitTime', 'lostPenalty'] as const) {
      expect(pricesSet(base({ economics: { ...DEFAULT_ECONOMICS, [k]: DEFAULT_ECONOMICS[k] + 1 } } as never))).toBe(true);
    }
  });
  it('ошибка привязки переменной видна и при «цены не заданы»', () => {
    const r = { stations: [{ id: 'S1', rho: 0.8, wq: 2, lq: 1.6 }] };
    const inp = { ...base({ bound: { finance: {}, errors: ['x: нет значения'] } } as never), stations: r.stations, noPrices: true } as never;
    expect(financeSummary(inp)).toEqual([{ label: 'Цены', value: 'не заданы' }, { label: '⚠ Привязка переменных', value: 'x: нет значения' }]);
  });
  it('линза узла «Деньги» — «цены: не заданы», без сумм', () => {
    const r = { stations: [{ id: 'S1', rho: 0.8, wq: 2, lq: 1.6 }] };
    const v = lensView({ ...base(), stations: r.stations, noPrices: true } as never, 'S1', 'finance');
    expect(v.lines).toEqual([{ label: 'цены', value: 'не заданы' }]);
  });
  it('инспектор узла: без учебных сумм и учебных цен в подсказках', () => {
    const r = { stations: [{ id: 'S1', rho: 0.8, wq: 2, lq: 1.6 }] };
    const html = renderToStaticMarkup(createElement(FinanceSectionView, { input: { ...base(), stations: r.stations, noPrices: true } as never, nodeId: 'S1', onField: () => {} }));
    expect(html).not.toContain('$');
    expect(html).not.toContain('(сеть)');
    expect(html).toContain('placeholder="не задана"');
    expect(html).toContain('Цены не заданы');
    const withPrices = renderToStaticMarkup(createElement(FinanceSectionView, { input: { ...base(), stations: r.stations } as never, nodeId: 'S1', onField: () => {} }));
    expect(withPrices).toContain('(сеть)');
  });
});
