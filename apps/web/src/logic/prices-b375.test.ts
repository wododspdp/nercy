/**
 * ONE price table — in the network file (`net.costs`). The prices of the money screen live there
 * too under the names of `EconomicsSpec`. Locks:
 *  1. BACKWARD COMPATIBILITY: an old file without these keys reads as before — the spec = training prices to the bit,
 *     the previous finding prices parse into the same object, the report still hides the sums;
 *  2. a new file: prices from the file become the prices of the money screen (and `ops report` shows profit for the first time);
 *  3. a price edit on screen goes into the file: exported → imported → the same prices; a price edit does not reset the run;
 *  4. broken prices are named and discarded (the training one is taken).
 */
import { describe, it, expect } from 'vitest';
import { economicsOf, DEFAULT_ECONOMICS, evaluateEconomics } from './economics.js';
import { parseCosts } from './findings-money.js';
import { exportSandbox, importSandbox, SANDBOX_SINK, type SandboxNet } from './sandbox.js';
import { BUSINESS_TEMPLATES } from './business-templates.js';
import { RENTAL_LIKE } from './motivation-rental.fixture.js';
import { opsReport } from '../cli/ops-more.js';
import { useSandboxStore } from '../sandbox-store.js';

const base = (): SandboxNet => ({
  source: { lambda: 0.8, cv: 1 },
  stations: [{ id: 'S', label: 'Касса', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
});
const RUN = { net: 'n.json', out: '-', full: false, seed: 3, replications: 2, warmup: 50, horizon: 1050 } as const;

describe('Б-375: одна таблица цен в файле сети', () => {
  it('старый файл без цен экрана денег: спека = учебные цены до бита (шаблоны, RENTAL_LIKE, сеть без costs)', () => {
    for (const net of [base(), RENTAL_LIKE, ...BUSINESS_TEMPLATES.map((t) => t.make())]) {
      const back = importSandbox(exportSandbox(net)).net;
      expect(economicsOf(back)).toEqual(DEFAULT_ECONOMICS);
    }
  });

  it('старый файл: прежние цены находок разбираются в тот же объект, без новых предупреждений', () => {
    const old = { currency: '₾', unitsPerWeek: 168, waitPerHour: { '*': 2 }, perLost: 30, perTag: { x: 1 }, perPreemption: 4 };
    const w: string[] = [];
    expect(parseCosts(old, w)).toEqual(old);
    expect(w).toEqual([]);
  });

  it('старый файл в стор (как в UI): цены экрана денег сбрасываются в учебные, в сеть ничего не дописано', () => {
    const st = useSandboxStore.getState();
    st.setEconomics({ revenuePerUnit: 77 });
    expect(useSandboxStore.getState().economics.revenuePerUnit).toBe(77);
    st.importJson(exportSandbox(RENTAL_LIKE));
    const after = useSandboxStore.getState();
    expect(after.economics).toEqual(DEFAULT_ECONOMICS);
    expect(after.net.costs).toEqual(RENTAL_LIKE.costs);
  });

  it('старый файл в ops report: суммы по-прежнему спрятаны (учебные цены — не деньги бизнеса)', async () => {
    const rep = await opsReport(exportSandbox(base()), 'n.json', RUN);
    expect(rep.status).toBe('ok');
    expect(useSandboxStore.getState().economics).toEqual(DEFAULT_ECONOMICS);
    expect(rep.result!.markdown).toContain('Свои цены не заданы');
  }, 120_000);

  it('новый файл: цены из файла = цены экрана денег; ops report показывает прибыль по ним', async () => {
    const net: SandboxNet = { ...base(), costs: { revenuePerUnit: 20, costPerServer: 3, slaBreachPenalty: 0 } };
    expect(economicsOf(net)).toEqual({ ...DEFAULT_ECONOMICS, revenuePerUnit: 20, costPerServer: 3, slaBreachPenalty: 0 });
    const rep = await opsReport(exportSandbox(net), 'n.json', RUN);
    expect(rep.status, JSON.stringify(rep.errors)).toBe('ok');
    const st = useSandboxStore.getState();
    expect(st.economics.revenuePerUnit).toBe(20);
    const e = evaluateEconomics(st.net, st.result!.ctx.reps, st.economics, RUN.warmup);
    expect(rep.result!.markdown).toContain(`прибыль ${e.profit < 0 ? '−' : ''}$${Math.round(Math.abs(e.profit)).toLocaleString('ru-RU')}`);
  }, 120_000);

  it('правка цены на экране уходит в файл сети: выгрузил → загрузил → те же цены; прогон жив', async () => {
    await opsReport(exportSandbox(base()), 'n.json', RUN);
    const st = useSandboxStore.getState();
    expect(st.result).not.toBeNull();
    st.setEconomics({ revenuePerUnit: 33, sloLeadTime: 4 });
    const s1 = useSandboxStore.getState();
    expect(s1.result).not.toBeNull(); // prices are not physics — the run is not reset
    expect(s1.net.costs).toMatchObject({ revenuePerUnit: 33, sloLeadTime: 4 });
    const text = exportSandbox(s1.net);
    useSandboxStore.getState().importJson(exportSandbox(base())); // a foreign file — training prices
    expect(useSandboxStore.getState().economics).toEqual(DEFAULT_ECONOMICS);
    useSandboxStore.getState().importJson(text);
    expect(useSandboxStore.getState().economics).toEqual({ ...DEFAULT_ECONOMICS, revenuePerUnit: 33, sloLeadTime: 4 });
  }, 120_000);

  it('битые цены названы и отброшены — взята учебная', () => {
    const w: string[] = [];
    const c = parseCosts({ revenuePerUnit: -1, sloLeadTime: 0, lostPenalty: 'x', costPerVisit: 0.5 }, w)!;
    expect(c).toEqual({ costPerVisit: 0.5 });
    expect(w).toHaveLength(3);
    expect(w.join(' ')).toMatch(/sloLeadTime/);
    expect(economicsOf({ costs: c })).toEqual({ ...DEFAULT_ECONOMICS, costPerVisit: 0.5 });
  });
});
