/**
 * Б-379 / Б-386 (24.11.2026): подписи денег — в валюте модели (`net.costs.currency`), а не жёстким «$»:
 * ФОТ (payroll), цены внедрения (rollout), сравнение сценариев (прибыль за окно), цена задержки узла, поле разовой
 * цены вкладки «Решение». Только подписи: числа те же (сравниваем цифры с «$»-версией). Нет валюты — «$», как было.
 */
import { describe, it, expect } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { SANDBOX_SINK, type SandboxNet } from '../logic/sandbox.js';
import { payroll } from '../logic/payroll.js';
import { PayrollView, payrollWindow } from './designer/payroll-ui.js';
import { RolloutView } from './designer/rollout-ui.js';
import { ScenarioCompareView } from './ScenarioCompare.js';
import { scenarioReport, scenarioMetric, metricInCurrency, PROFIT_METRIC, type ScenarioSpec } from '../logic/scenarios.js';
import { SCENARIO_RUN } from '../logic/scenario-screen.js';
import { SANDBOX_DEFAULTS } from '../sandbox-store.js';

const digits = (s: string): string => s.replace(/[^\d−-]/g, '');
const net0 = (): SandboxNet => ({
  source: { lambda: 0.5, cv: 1 },
  stations: [{ id: 'S1', label: 'Выдача', serviceMean: 1, serviceCv: 1, servers: 2, rate: 7, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
});

describe('Б-379: метрика денег сравнения — в валюте модели', () => {
  it('прибыль в ₾: формат и единица с ₾, цифры те же, что у «$»', () => {
    const d = metricInCurrency(PROFIT_METRIC, '₾');
    expect(d.format!(-1234.4)).toBe('−1 234 ₾');
    expect(digits(d.format!(-1234.4))).toBe(digits(PROFIT_METRIC.format!(-1234.4)));
    expect(d.unit).toBe('₾ за окно');
  });
  it('без валюты, пусто или «$» — та же метрика; не деньги — без изменений', () => {
    for (const c of [undefined, '', '  ', '$']) expect(metricInCurrency(PROFIT_METRIC, c)).toBe(PROFIT_METRIC);
    const lead = scenarioMetric('leadP95');
    expect(metricInCurrency(lead, '₾')).toBe(lead);
  });

  const specs: ScenarioSpec[] = [
    { id: 'base', label: 'как есть', net: net0(), baseline: true },
    { id: 'more', label: '+1 человек', net: { ...net0(), stations: [{ ...net0().stations[0]!, servers: 3 }] } },
  ];
  const report = scenarioReport(specs, { seed: 7, R: 2, ...SCENARIO_RUN, metric: 'profit' });
  const view = (currency?: string): string => renderToStaticMarkup(createElement(ScenarioCompareView, {
    own: SCENARIO_RUN, current: { warmup: SANDBOX_DEFAULTS.warmup, horizon: SANDBOX_DEFAULTS.horizon }, currentSeed: 7,
    slots: specs.map((s) => ({ id: s.id, label: s.label })), metric: 'profit', busy: false, err: null, report, multi: null,
    onAdd: () => undefined, onClear: () => undefined, onMetric: () => undefined, onRun: () => undefined, onRunAll: () => undefined,
    ...(currency !== undefined ? { currency } : {}),
  }));
  it('экран сравнения: прибыль подписана ₾, «$»-сумм нет; без валюты — «$», цифры те же', () => {
    const gel = view('₾');
    const usd = view();
    expect(gel).toMatch(/\d ₾/);
    expect(gel).not.toMatch(/\$\d/);
    expect(usd).toMatch(/\$\d/);
    expect(digits(gel.replace(/<[^>]*>/g, ''))).toBe(digits(usd.replace(/<[^>]*>/g, '')));
  });
});

describe('Б-379: ФОТ и цены внедрения — в валюте модели', () => {
  it('ФОТ в ₾: итог и строки с ₾, без «$»; цифры те же', () => {
    const pay = payroll(net0(), 168, 2);
    const props = { pay, unit: 'ч', window: payrollWindow(168), onRate: () => null };
    const gel = renderToStaticMarkup(createElement(PayrollView, { ...props, currency: '₾' }));
    const usd = renderToStaticMarkup(createElement(PayrollView, props));
    expect(gel).toMatch(/\d ₾/);
    expect(gel).not.toContain('$');
    expect(usd).toMatch(/\$\d/);
    expect(digits(gel)).toBe(digits(usd));
  });

  it('внедрение в ₾: итог, статьи и подсказки полей — ₾; без валюты — «$»', () => {
    const props = {
      variants: [{ id: 'v0', name: 'Как есть' }, { id: 'v1', name: 'Вариант 1', rollout: [{ label: 'обучение', lo: 500, hi: 800 }, { label: 'CRM', lo: 2000, hi: 2000 }] }],
      errors: {}, onAdd: () => true, onRemove: () => undefined,
    };
    const gel = renderToStaticMarkup(createElement(RolloutView, { ...props, currency: '₾' }));
    expect(gel).toMatch(/итого 2 500 ₾ … 2 800 ₾/);
    expect(gel).toContain('CRM: 2 000 ₾<');
    expect(gel).toContain('placeholder="от, ₾"');
    expect(gel).toContain('placeholder="до, ₾"');
    expect(gel).not.toContain('$');
    const usd = renderToStaticMarkup(createElement(RolloutView, props));
    expect(usd).toContain('placeholder="от, $"');
    expect(usd).toMatch(/итого \$2 500 … \$2 800/);
  });
});

describe('Б-379/Б-386: проводка из стора (рендер видит начальный стор — проверяем передачу валюты)', () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const src = (f: string): string => readFileSync(join(here, f), 'utf8');
  it('панели передают net.costs.currency в представление', () => {
    expect(src('designer/payroll-ui.tsx')).toMatch(/currency: net\.costs\.currency/);
    expect(src('designer/rollout-ui.tsx')).toMatch(/useSandboxStore\(\(s\) => s\.net\.costs\?\.currency\)/);
    expect(src('designer/rollout-ui.tsx')).toMatch(/\{\.\.\.\(currency !== undefined \? \{ currency \} : \{\}\)\}/);
    expect(src('ScenarioCompare.tsx')).toMatch(/currency: net\.costs\.currency/);
    expect(src('designer/layers-ui.tsx')).toMatch(/money\(delay, input\.net\.costs\?\.currency\)/);
    expect(src('DecisionPanel.tsx')).toMatch(/Разовая цена внедрения, \{cur \?\? '\$'\}\./);
  });
});
