/** Фаза 9: карточки путей, статусы щупалец, тип ребра, хранение. */
import { describe, it, expect } from 'vitest';
import { SANDBOX_SINK, type SandboxNet } from './sandbox.js';
import type { LogMap } from './log-map.js';
import { cardsFromLog, edgeKinds, setPathStatus, pathsFromValues, putPath, type PathCard } from './map-paths.js';
import { layerKey } from './layers/types.js';

const MAIN = ['приём', 'проверка', 'сборка', 'выдача'];
const map: LogMap = {
  route: { kind: 'all' }, caseAttributes: {}, noRoute: [], cases: 100, mainline: MAIN, mainlineShare: 0.7,
  tentacles: [
    { route: ['приём', 'проверка', 'доработка', 'проверка', 'сборка', 'выдача'], count: 15, share: 0.15, divergeAt: 2, significant: true },
    { route: ['приём', 'звонок клиенту'], count: 10, share: 0.1, divergeAt: 1, significant: true },
    { route: ['приём', 'сборка', 'выдача'], count: 3, share: 0.03, divergeAt: 1, significant: false },
  ],
  returns: {}, skips: {}, unfinished: [], dark: {}, noEvents: [],
};
const st = (id: string, to: string[]): SandboxNet['stations'][number] =>
  ({ id, serviceMean: 1, serviceCv: 1, servers: 1, out: to.map((t) => ({ to: t, prob: 1 / to.length })) });
const net: SandboxNet = {
  source: { lambda: 0.5, cv: 1, route: 'приём' },
  stations: [st('приём', ['проверка']), st('проверка', ['сборка', 'доработка']), st('доработка', ['проверка']), st('сборка', ['выдача']), st('выдача', [SANDBOX_SINK])],
};

describe('Ф9: карточки путей', () => {
  it('из лога: точка ответвления, шаги, возвращение или обрыв; статус по наличию шагов в сети', () => {
    const cards = cardsFromLog(map, net);
    expect(cards.map((c) => [c.from, c.steps, c.rejoin, c.status, c.share])).toEqual([
      ['проверка', ['доработка'], 'проверка', 'drawn', 0.15],
      ['приём', ['звонок клиенту'], null, 'raw', 0.1],
    ]);
    expect(cards[0]!.sources[0]).toEqual({ kind: 'log', note: '15 случаев из 100' });
  });

  it('тип ребра: магистраль — соседние шаги магистрали, прочее — щупальце', () => {
    const k = edgeKinds(net, MAIN);
    expect(k['приём>проверка']).toBe('mainline');
    expect(k['проверка>сборка']).toBe('mainline');
    expect(k['проверка>доработка']).toBe('tentacle');
    expect(k['доработка>проверка']).toBe('tentacle');
    expect(k['выдача>SINK']).toBe('tentacle');
  });

  it('статусы: не оцифровано → прорисовано → решено; перескок и решено→решено — громко; пересмотр — через «прорисовано»', () => {
    const c: PathCard = cardsFromLog(map, net)[1]!;
    expect(() => setPathStatus(c, 'cut')).toThrow(/такого перехода нет/);
    const d = setPathStatus(c, 'drawn');
    const cut = setPathStatus(d, 'cut');
    expect(cut.status).toBe('cut');
    expect(() => setPathStatus(cut, 'mainline')).toThrow(/перехода нет/);
    expect(setPathStatus(setPathStatus(cut, 'drawn'), 'mainline').status).toBe('mainline');
  });

  it('хранение в значениях системы: запись → чтение; мусор громко', () => {
    const c = cardsFromLog(map, net)[0]!;
    let v = putPath({}, 'net:A', c);
    expect(pathsFromValues(v, 'net:A')).toEqual([c]);
    expect(() => putPath(v, 'net:A', { ...c, id: 'плохой id' })).toThrow(/латиница/);
    expect(() => putPath(v, 'net:A', { ...c, steps: [], rejoin: null })).toThrow(/нет шагов/);
    expect(() => putPath(v, 'net:A', { ...c, steps: [] })).not.toThrow(); // чистая петля назад
    const key = layerKey('net:A', 'flow', '@system');
    expect(() => pathsFromValues({ [key]: { [`path:${c.id}`]: JSON.stringify({ ...c, status: 'готово' }) } }, 'net:A')).toThrow(/статус/);
    v = putPath(v, 'net:A', { id: c.id, delete: true });
    expect(pathsFromValues(v, 'net:A')).toEqual([]);
  });
});

describe('ревью Ф9: карточки и тип ребра', () => {
  it('id карточки — из содержания: добавился случай, порядок вариантов сменился — id тот же', () => {
    const a = cardsFromLog(map, net);
    const more = { ...map, tentacles: [map.tentacles[1]!, { ...map.tentacles[0]!, count: 16, share: 0.16 }, map.tentacles[2]!] };
    const b = cardsFromLog(more, net);
    const byFrom = (cs: PathCard[]) => Object.fromEntries(cs.map((c) => [c.steps.join('/'), c.id]));
    expect(byFrom(b)).toEqual(byFrom(a));
    expect(a[0]!.id).toMatch(/^p-[0-9a-f]{12}$/);
  });

  it('имена шагов лога → id станций через provenance (обрезка до 24, «…_2»)', () => {
    const long = 'Проверка документов клиента полная';
    const logNet: SandboxNet = {
      ...net,
      stations: net.stations.map((s) => (s.id === 'доработка' ? { ...s, id: long.slice(0, 24) } : s)),
      provenance: {
        kind: 'log-import', records: 1, window: { from: 0, to: 1 }, assumptions: [], diagnoses: [],
        stations: net.stations.map((s) => ({ id: s.id === 'доработка' ? long.slice(0, 24) : s.id, logNode: s.id === 'доработка' ? long : s.id, records: 1 })),
      } as never,
    };
    const m2 = { ...map, tentacles: [{ ...map.tentacles[0]!, route: ['приём', 'проверка', long, 'проверка', 'сборка', 'выдача'] }] };
    expect(cardsFromLog(m2, logNet)[0]!.status).toBe('drawn');
  });

  it('второй уход после возврата — карточка это говорит (не молчит)', () => {
    const m3 = { ...map, tentacles: [{ route: ['приём', 'X', 'проверка', 'Y', 'выдача'], count: 20, share: 0.2, divergeAt: 1, significant: true }] };
    expect(cardsFromLog(m3, net)[0]!.moreAfterRejoin).toBe(true);
    expect(cardsFromLog(map, net)[0]!.moreAfterRejoin).toBeUndefined();
  });

  it('тип ребра — по целям значений: дороги и параллельные рёбра тоже', () => {
    const n2: SandboxNet = {
      ...net,
      stations: net.stations.map((s) => (s.id === 'выдача' ? { ...s, out: [{ to: 'R', prob: 1 }] } : s)),
      transits: [{ id: 'R', meanTime: 1, cv: 0, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
    };
    const k = edgeKinds(n2, [...MAIN, 'R']);
    expect(k['выдача>R']).toBe('mainline');
    expect(k['R>SINK']).toBe('tentacle');
  });
});

describe('пути из значений: запись с дефектом — отказ записи (01.10)', () => {
  it('битый JSON и неизвестный статус — в rejected; годные читаются', async () => {
    const { pathsFromValuesReport, pathsFromValues } = await import('./map-paths.js');
    const { layerKey } = await import('./layers/types.js');
    const k = layerKey('sys', 'flow', '@system');
    const ok = { id: 'p1', status: 'raw', steps: ['S1', 'S2'] };
    const v = { [k]: { 'path:p1': JSON.stringify(ok), 'path:p2': '{', 'path:p3': JSON.stringify({ ...ok, id: 'p3', status: 'магия' }) } };
    const r = pathsFromValuesReport(v, 'sys');
    expect(r.rejected.map((x) => x.key)).toEqual(['path:p2', 'path:p3']);
    expect(r.items.map((x) => x.id)).toEqual(['p1']);
    expect(() => pathsFromValues(v, 'sys')).toThrow(/битый JSON/);
  });
});
