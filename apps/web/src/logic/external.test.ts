/** External participants — the passport of a "black box" and of an external performer. */
import { describe, it, expect } from 'vitest';
import { SANDBOX_SINK, exportSandbox, importSandbox, toNetworkCfg, validateSandbox, type SandboxNet } from './sandbox.js';

const net = (): SandboxNet => ({
  source: { lambda: 0.5, cv: 1, route: 'S1' },
  stations: [
    { id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, staffedBy: 'pool', out: [{ to: 'Перевозчик', prob: 1 }] },
  ],
  transits: [{
    id: 'Перевозчик', meanTime: 48, cv: 0.5, out: [{ to: SANDBOX_SINK, prob: 1 }],
    external: { party: 'перевозчик (подрядчик)', contractTime: 36, contract: 'договор п. 4.2', risk: 'один перевозчик на направлении' },
  }],
  resources: [{ id: 'R1', skills: { S1: 1 }, external: { party: 'перевозчик: сам раскладывает' } }],
});

describe('Ф6: внешние участники', () => {
  it('паспорт переживает экспорт → импорт; движок его не видит (физика та же)', () => {
    const n = net();
    const back = importSandbox(exportSandbox(n, {})).net;
    expect(back.transits![0]!.external).toEqual(n.transits![0]!.external);
    expect(back.resources![0]!.external).toEqual({ party: 'перевозчик: сам раскладывает' });
    const plain = { ...n, transits: n.transits!.map(({ external: _e, ...t }) => t), resources: n.resources!.map(({ external: _e, ...r }) => r) };
    expect(JSON.stringify(toNetworkCfg(n))).toBe(JSON.stringify(toNetworkCfg(plain)));
  });

  it('средний срок дольше договорного — предупреждение с именем участника; в срок — тихо', () => {
    const w = validateSandbox(net()).filter((i) => i.severity === 'warn' && i.where === 'Перевозчик');
    expect(w.map((i) => i.text)).toEqual(['внешний участник «перевозчик (подрядчик)»: среднее время 48 дольше договорного 36 — срок срывается в среднем, не только в хвосте']);
    const ok = net();
    ok.transits![0]!.external!.contractTime = 72;
    expect(validateSandbox(ok).some((i) => i.where === 'Перевозчик' && i.text.includes('внешний'))).toBe(false);
  });

  it('импорт: мусор в паспорте — громкая ошибка', () => {
    const file = (ext: unknown): string => JSON.stringify({ net: { ...net(), transits: [{ ...net().transits![0]!, external: ext }] }, positions: {} });
    expect(() => importSandbox(file({ party: '' }))).toThrow(/party/);
    expect(() => importSandbox(file({ party: 'x', contractTime: -1 }))).toThrow(/contractTime/);
    expect(() => importSandbox(file({ party: 'x', risk: 5 }))).toThrow(/risk/);
    expect(() => importSandbox(file('перевозчик'))).toThrow(/объект/);
  });
});

describe('ревью Ф6: паспорт внешнего не делится между копиями сети', () => {
  it('addStation — копия; правка external копии не трогает исходную', async () => {
    const { addStation } = await import('./sandbox.js');
    const a = net();
    const b = addStation(a, 'S1');
    b.transits![0]!.external!.party = 'другой';
    b.resources![0]!.external!.party = 'другой';
    expect(a.transits![0]!.external!.party).toBe('перевозчик (подрядчик)');
    expect(a.resources![0]!.external!.party).toBe('перевозчик: сам раскладывает');
  });
});

describe('Ф8: порядок очереди в песочнице', () => {
  it('order: oldest — доходит до движка и переживает экспорт/импорт; мусор — громко', async () => {
    const { toNetworkCfg: cfgOf, exportSandbox: ex, importSandbox: im } = await import('./sandbox.js');
    const n: SandboxNet = { ...net(), stations: net().stations.map((s) => ({ ...s, order: 'oldest' as const })) };
    const st = cfgOf(n).nodes.find((x) => x.id === 'S1') as { order?: string };
    expect(st.order).toBe('oldest');
    expect(im(ex(n, {})).net.stations[0]!.order).toBe('oldest');
    const bad = JSON.stringify({ net: { ...n, stations: [{ ...n.stations[0]!, order: 'lifo' }] }, positions: {} });
    expect(() => im(bad)).toThrow(/order/);
    const plain = cfgOf(net()).nodes.find((x) => x.id === 'S1') as { order?: string };
    expect(plain.order).toBeUndefined();
  });
});

describe('Ф8: партия и место в песочнице', () => {
  it('доходят до движка, переживают экспорт/импорт, проверяются до прогона и честно говорят «верь DES»', async () => {
    const { toNetworkCfg: cfgOf, exportSandbox: ex, importSandbox: im, validateSandbox: val } = await import('./sandbox.js');
    const n: SandboxNet = net();
    n.transits![0]!.batch = { size: 10, timeout: 24 };
    n.transits![0]!.capacity = 50;
    const node = cfgOf(n).nodes.find((x) => x.id === 'Перевозчик') as { batch?: object; capacity?: number };
    expect(node.batch).toEqual({ size: 10, timeout: 24 });
    expect(node.capacity).toBe(50);
    const back = im(ex(n, {})).net.transits![0]!;
    expect(back.batch).toEqual({ size: 10, timeout: 24 });
    expect(back.capacity).toBe(50);
    expect(val(n).some((i) => i.where === 'Перевозчик' && i.text.includes('верь DES'))).toBe(true);
    const bad: SandboxNet = net();
    bad.transits![0]!.batch = { size: 0 };
    expect(val(bad).some((i) => i.severity === 'error' && i.text.includes('N — целое'))).toBe(true);
    expect(() => im(JSON.stringify({ net: { ...n, transits: [{ ...n.transits![0]!, capacity: 0 }] }, positions: {} }))).toThrow(/capacity/);
  });
});

describe('ревью Ф8: партия и место — проверка до прогона и метрики в результате', () => {
  it('N больше места без таймаута — ошибка; рейс позже горизонта — предупреждение; метрики партии и отказы — в результате стора', async () => {
    const { validateSandbox: val } = await import('./sandbox.js');
    const stuck: SandboxNet = net();
    stuck.transits![0]!.batch = { size: 5 };
    stuck.transits![0]!.capacity = 3;
    expect(val(stuck).some((i) => i.severity === 'error' && i.text.includes('встанет навсегда'))).toBe(true);
    const late: SandboxNet = net();
    late.transits![0]!.batch = { period: 500 };
    expect(val(late, { horizon: 200, replications: 1 }).some((i) => i.severity === 'warn' && i.text.includes('позже конца прогона'))).toBe(true);

    const { useSandboxStore } = await import('../sandbox-store.js');
    const S = useSandboxStore.getState;
    const ok: SandboxNet = net();
    ok.stations[0]!.staffedBy = undefined;
    ok.resources = undefined;
    ok.transits![0]!.batch = { size: 4 };
    ok.transits![0]!.capacity = 20;
    ok.transits![0]!.meanTime = 2;
    S().reset();
    S().importJson(JSON.stringify({ net: ok, positions: {} }));
    useSandboxStore.setState({ warmup: 10, horizon: 300, replications: 1 });
    await S().run();
    const t = S().result!.perTransit[0]!;
    expect(t.meanBatch).toBe(4);
    expect(t.batches).toBeGreaterThan(0);
    expect(t.heldMean).toBeGreaterThan(0);
    expect(t.refusedIn).toBeDefined();
    S().reset();
  }, 60_000);
});
