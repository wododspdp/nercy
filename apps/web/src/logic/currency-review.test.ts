/**
 * ONE currency — that of the network's price table (`net.costs.currency`) — on all money captions whose prices come
 * from this table: losses (also when they use the money screen's prices), the "Money over the window" report. No currency — "$", as before.
 */
import { describe, it, expect } from 'vitest';
import { lossPricesOf } from './losses.js';
import { currencyOf, evaluateEconomics, lossesText, moneyIn, DEFAULT_ECONOMICS } from './economics.js';
import { exportSandbox, SANDBOX_SINK, type SandboxNet } from './sandbox.js';
import { opsReport } from '../cli/ops-more.js';
import { useSandboxStore } from '../sandbox-store.js';

const base = (costs?: SandboxNet['costs']): SandboxNet => ({
  source: { lambda: 0.9, cv: 1, patienceMean: 2 },
  stations: [{ id: 'S', label: 'Касса', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
  ...(costs !== undefined ? { costs } : {}),
});
const RUN = { net: 'n.json', out: '-', full: false, seed: 3, replications: 2, warmup: 50, horizon: 1050 } as const;

describe('ревью слияния №4: одна валюта таблицы цен', () => {
  it('currencyOf: валюта таблицы; нет / пустая — «$»', () => {
    expect(currencyOf(base({ currency: '₾' }))).toBe('₾');
    expect(currencyOf(base())).toBe('$');
    expect(currencyOf(base({ currency: ' ' }))).toBe('$');
  });

  it('потери по ценам экрана денег при валюте ₾ — в ₾, не в «$»', () => {
    const p = lossPricesOf(base({ currency: '₾', revenuePerUnit: 12 }), DEFAULT_ECONOMICS);
    expect(p.source).toBe('economics');
    expect(p.currency).toBe('₾');
    expect(lossPricesOf(base(), DEFAULT_ECONOMICS).currency).toBe('$');
  });

  it('отчёт: «Деньги за окно» — выручка, затраты, прибыль и потери в ОДНОЙ валюте ₾', async () => {
    const net = base({ currency: '₾', revenuePerUnit: 12, costPerServer: 2 });
    const rep = await opsReport(exportSandbox(net), 'n.json', RUN);
    expect(rep.status, JSON.stringify(rep.errors)).toBe('ok');
    const sec = rep.result!.sections.find((s) => s.title === 'Деньги за окно прогона')!;
    const text = sec.lines.join('\n');
    const st = useSandboxStore.getState();
    const e = evaluateEconomics(st.net, st.result!.ctx.reps, st.economics, RUN.warmup);
    expect(text).toContain(`Выручка ${moneyIn(e.revenue, '₾')}`);
    expect(text).toContain(`прибыль ${moneyIn(e.profit, '₾')}`);
    expect(text).toContain(lossesText(e.losses, e.lost));
    expect(text).toContain('₾');
    expect(text).not.toContain('$');
  }, 120_000);

  it('отчёт старого файла с ценами, без валюты — «$», как раньше', async () => {
    const rep = await opsReport(exportSandbox(base({ revenuePerUnit: 12 })), 'n.json', RUN);
    const sec = rep.result!.sections.find((s) => s.title === 'Деньги за окно прогона')!;
    expect(sec.lines[0]).toMatch(/^Выручка \$/);
  }, 120_000);
});
