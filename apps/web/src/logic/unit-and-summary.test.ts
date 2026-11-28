/**
 * The model time unit is set in "Goals and prices"; without a single price there is no money (rather than "0 per week");
 * the system summary gives the main point in words, the technical line goes under "Details".
 */
import { describe, it, expect } from 'vitest';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { simulate } from '@ops/core';
import { editCosts } from './mechanisms-edit.js';
import { moneyOfFindings } from './findings-money.js';
import { toNetworkCfg, SANDBOX_SINK, type SandboxNet } from './sandbox.js';
import { SystemSummaryView } from '../components/designer/SystemSummary.js';
import { NetMechanismsView } from '../components/designer/mechanisms-ui.js';

describe('единица времени', () => {
  it('мин / ч / дн → единиц в неделе; пусто — снять; мусор — громкая ошибка', () => {
    expect(editCosts(undefined, 'unit', 'мин')).toEqual({ unitsPerWeek: 10080 });
    expect(editCosts({ unitsPerWeek: 10080 }, 'unit', 'ч')).toEqual({ unitsPerWeek: 168 });
    expect(editCosts({ unitsPerWeek: 168, perLost: 5 }, 'unit', '')).toEqual({ perLost: 5 });
    expect(editCosts({ unitsPerWeek: 168 }, 'unit', '')).toBeUndefined();
    expect(editCosts({ unitsPerWeek: 168 }, 'unit', 'ч')).toBeNull();
    expect(() => editCosts(undefined, 'unit', 'сек')).toThrow(/мин, ч или дн/);
  });

  it('выбор единицы стоит в «Ценах находок» и показывает текущую', () => {
    const net: SandboxNet = { source: { lambda: 1, cv: 1 }, stations: [], costs: { unitsPerWeek: 10080 } };
    const h = renderToStaticMarkup(React.createElement(NetMechanismsView, { net, onPatch: () => {}, result: null }));
    expect(h).toMatch(/aria-label="единица времени"/);
    expect(h).toMatch(/<option value="мин" selected="">минута<\/option>/);
  });
});

describe('деньги без цен', () => {
  const net = (costs: SandboxNet['costs']): SandboxNet => ({
    source: { lambda: 0.8, cv: 1 },
    stations: [{ id: 'S', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
    ...(costs !== undefined ? { costs } : {}),
  });
  const reps = (n: SandboxNet) => [0, 1].map((r) => simulate(toNetworkCfg(n), { seed: 3, replication: r, warmup: 100, horizon: 5100 }));
  it('только единица времени — денег нет (undefined), а не «0 в неделю»', () => {
    const n = net({ unitsPerWeek: 168 });
    expect(moneyOfFindings(n, reps(n), 5000)).toBeUndefined();
  });
  it('цена ожидания задана — деньги считаются, как раньше', () => {
    const n = net({ unitsPerWeek: 168, waitPerHour: { '*': 10 } });
    expect(moneyOfFindings(n, reps(n), 5000)!.total.perWeek).toBeGreaterThan(0);
  });
});

describe('сводка по системе (вид)', () => {
  it('нет прогона — приглашение нажать «Прогон», без технической строки', () => {
    const h = renderToStaticMarkup(React.createElement(SystemSummaryView, { lines: null, unitKnown: false, detail: React.createElement('span', null, 'TECH') }));
    expect(h).toContain('Прогон схемы');
    expect(h).not.toContain('TECH');
  });
  it('строки словами, техническое — в свёрнутом «Подробно»; без единицы — подсказка, где её задать', () => {
    const h = renderToStaticMarkup(React.createElement(SystemSummaryView, {
      lines: [{ key: 'bottleneck', label: 'Затор', value: '«Проверка»', note: 'загрузка 87%', zone: 'red' }],
      unitKnown: false, detail: React.createElement('span', null, 'TECH'),
    }));
    expect(h).toMatch(/data-key="bottleneck" data-zone="red"/);
    expect(h).toMatch(/<details class="ssum__detail"><summary>Подробно \(для проверки\)<\/summary><span>TECH<\/span><\/details>/);
    expect(h).toContain('Единица (час, минута) задаётся в «Цели и цены»');
    const known = renderToStaticMarkup(React.createElement(SystemSummaryView, { lines: [], unitKnown: true, detail: null }));
    expect(known).not.toContain('Единица (час, минута)');
  });
});

describe('ревью UX (В2): подпись цены следует за единицей', () => {
  it('минута / час / день; не задана — час (так считает движок по умолчанию)', async () => {
    const { unitPriceLabel } = await import('../components/designer/mechanisms-ui.js');
    expect(unitPriceLabel(10080)).toBe('минута ожидания');
    expect(unitPriceLabel(168)).toBe('час ожидания');
    expect(unitPriceLabel(undefined)).toBe('час ожидания');
    expect(unitPriceLabel(7)).toBe('день ожидания');
    const net: SandboxNet = { source: { lambda: 1, cv: 1 }, stations: [], costs: { unitsPerWeek: 10080 } };
    const h = renderToStaticMarkup(React.createElement(NetMechanismsView, { net, onPatch: () => {}, result: null }));
    expect(h).toMatch(/минута ожидания <input aria-label="цена часа ожидания"/);
  });
});
