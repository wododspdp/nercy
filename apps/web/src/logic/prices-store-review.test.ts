/**
 * The money screen's prices live in `net.costs` — the invariant "screen == net.costs" holds ALWAYS.
 *  - prices are money, not physics (like a rate): they are edited outside history; ↶/↷ of in-network edits do not roll them back;
 *      undoing a network REPLACEMENT restores the previous network with its prices;
 *  - one price check for the screen and for file parsing — what the screen accepted survives export/import;
 *  - editing a price marks the scene as modified (like a rate).
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { economicsOf, DEFAULT_ECONOMICS } from './economics.js';
import { exportSandbox, SANDBOX_SINK, type SandboxNet } from './sandbox.js';
import { useSandboxStore } from '../sandbox-store.js';

const S = () => useSandboxStore.getState();
const netA = (costs?: SandboxNet['costs']): SandboxNet => ({
  source: { lambda: 0.8, cv: 1 },
  stations: [{ id: 'S1', label: 'Касса', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
  ...(costs !== undefined ? { costs } : {}),
});
/** the invariant: what is on screen is in the network (and goes to the file) */
const screenIsNet = (): void => { expect(S().economics).toEqual(economicsOf(S().net)); };

describe('ревью слияния w3-money: цены экрана == net.costs всегда', () => {
  beforeEach(() => { S().importJson(exportSandbox(netA())); });

  it('№2 сценарий А: правка шага → цена потери 100 → ↶ — цена осталась и на экране, и в сети, и в файле', () => {
    S().updateStation('S1', { servers: 2 });
    S().setEconomics({ lostPenalty: 100 });
    screenIsNet();
    S().undo();
    expect(S().net.stations[0]!.servers).toBe(1); // the physics was rolled back
    expect(S().economics.lostPenalty).toBe(100); // the price was not (outside history, like a rate)
    expect(S().net.costs?.lostPenalty).toBe(100);
    screenIsNet();
    expect(JSON.parse(exportSandbox(S().net)).net?.costs?.lostPenalty ?? JSON.parse(exportSandbox(S().net)).costs?.lostPenalty).toBe(100);
    S().redo();
    expect(S().net.stations[0]!.servers).toBe(2);
    expect(S().economics.lostPenalty).toBe(100);
    screenIsNet();
  });

  it('№2 сценарий Б: загрузил файл B → ↶ — сеть A и цены A', () => {
    S().importJson(exportSandbox(netA({ revenuePerUnit: 20 })));
    expect(S().economics.revenuePerUnit).toBe(20);
    S().importJson(exportSandbox(netA({ revenuePerUnit: 50, lostPenalty: 7 })));
    expect(S().economics.revenuePerUnit).toBe(50);
    S().undo();
    expect(S().net.costs?.revenuePerUnit).toBe(20);
    expect(S().economics).toEqual({ ...DEFAULT_ECONOMICS, revenuePerUnit: 20 });
    screenIsNet();
    S().redo();
    expect(S().economics).toEqual({ ...DEFAULT_ECONOMICS, revenuePerUnit: 50, lostPenalty: 7 });
    screenIsNet();
  });

  it('№2: цены находок (не экрана) по-прежнему идут историей — ↶ их откатывает', () => {
    S().setNetExtras({ costs: { ...(S().net.costs ?? {}), perLost: 30 } });
    S().setEconomics({ revenuePerUnit: 12 });
    S().undo(); // undo of a findings price edit
    expect(S().net.costs?.perLost).toBeUndefined();
    expect(S().net.costs?.revenuePerUnit).toBe(12);
    screenIsNet();
  });

  it('№3: битая цена с экрана не принимается — та же проверка, что при разборе файла', () => {
    S().setEconomics({ revenuePerUnit: 15 });
    S().setEconomics({ revenuePerUnit: -5 });
    expect(S().economics.revenuePerUnit).toBe(15);
    expect(S().message).toMatch(/не принята/);
    S().setEconomics({ sloLeadTime: 0 });
    expect(S().economics.sloLeadTime).toBe(DEFAULT_ECONOMICS.sloLeadTime);
    S().setEconomics({ costPerVisit: Number.NaN });
    expect(S().economics.costPerVisit).toBe(DEFAULT_ECONOMICS.costPerVisit);
    screenIsNet();
    // what the screen accepted survives export/import
    S().setEconomics({ costPerVisit: 0, sloLeadTime: 0.5 });
    const before = S().economics;
    S().importJson(exportSandbox(S().net));
    expect(S().economics).toEqual(before);
  });

  it('№3: битая цена в сети, собранной кодом, — учебная, как при разборе файла', () => {
    expect(economicsOf(netA({ revenuePerUnit: -1, sloLeadTime: 0 } as never))).toEqual(DEFAULT_ECONOMICS);
  });

  it('№5: правка цены помечает сцену изменённой (как ставка)', () => {
    useSandboxStore.setState({ origin: { taskId: 't', title: 't', sloP95: 1, budget: 1, modified: false } as never });
    S().setEconomics({ revenuePerUnit: 11 });
    expect(S().origin?.modified).toBe(true);
    useSandboxStore.setState({ origin: null });
  });
});
