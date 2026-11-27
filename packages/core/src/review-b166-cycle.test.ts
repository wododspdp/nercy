/**
 * Ревью 7a6d8d8 (Б-161/Б-166) — замки на три починки:
 *
 *  Б-185 (HIGH) → круг «держащий ↔ кабинет цели». Б-166 оставлял заявку в руках у сделавшего, пока кабинет цели
 *    занят. Сеть: S → O (свои приборы, кабинет) → U (пул, буфер 0) → P (пул, кабинет, буфер 0) → K, один человек
 *    на U и P. Человек держит готовую Y к P (кабинет занят), кабинет держит готовая X на O, ждущая входа в U — то есть
 *    его же. Поток вставал навсегда (20/20 сидов). Решение владельца «как в жизни»: человек кладёт заявку в очередь
 *    шага рядом (как до Б-166) — только когда круг доказан; без круга Б-166 в силе.
 *  Б-186 → настоящий тупик (ничем не разрешимый) не молчит: в результате поле `deadlock` и строка в `warnings`.
 *  Б-188 (LOW) → эскалация агента в шаг параллельных веток с шага вне их — отказ конфигурации словами (раньше прогон
 *    падал посреди окна: «заявка пришла на барьер, не пройдя через fork»).
 */
import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import { simulate, type NetworkCfg } from './index.js';

const E = (mean: number) => ({ kind: 'exponential' as const, mean });

/** сеть ревьюера: `people` человек на U и P, `rooms` кабинетов, у O `oServers` своих приборов */
function cycleNet(people: number, rooms: number, oServers: number, ia: number): NetworkCfg {
  return {
    nodes: [
      { id: 'S', kind: 'source', interarrival: E(ia), route: 'O' },
      { id: 'O', kind: 'station', servers: oServers, needs: ['room'], service: E(0.5), out: [{ to: 'U', prob: 1 }] },
      { id: 'U', kind: 'station', servers: 1, staffedBy: 'pool', inputCap: 0, service: E(0.5), out: [{ to: 'P', prob: 1 }] },
      { id: 'P', kind: 'station', servers: 1, staffedBy: 'pool', needs: ['room'], inputCap: 0, service: E(0.5), out: [{ to: 'K', prob: 1 }] },
      { id: 'K', kind: 'sink' },
    ],
    resources: Array.from({ length: people }, (_, i) => ({ id: `r${i}`, skills: { U: 1, P: 1 } })),
    assets: [{ id: 'room', capacity: rooms }],
  } as NetworkCfg;
}

describe('Б-185: круг «держащий ↔ кабинет цели» разрывается', () => {
  for (const [people, rooms, os, ia] of [[1, 1, 1, 2], [2, 2, 2, 1], [3, 2, 2, 1]] as const) {
    it(`${people} чел. / ${rooms} каб. / O×${os}: поток идёт (уходы > 85 % приходов) на сидах 1..5, тупика нет`, () => {
      for (let seed = 1; seed <= 5; seed++) {
        const r = simulate(cycleNet(people, rooms, os, ia), { seed, warmup: 0, horizon: 3000 });
        expect(r.departures, `seed ${seed}`).toBeGreaterThan(0.85 * r.arrivals);
        expect('deadlock' in r, `seed ${seed}`).toBe(false);
      }
    });
  }

  it('с терпением: заявка, положенная сверх буфера 0, своим уходом места не даёт — круг всё равно разрывается', () => {
    // корпус 22.11, сеть 458: после разрыва в очереди P лежит заявка сверх буфера 0; «уйдёт по нетерпению — место
    // освободится» здесь неправда (буфер 0), и круг, замкнувшийся снова, иначе стоял бы до конца окна
    for (let seed = 1; seed <= 5; seed++) {
      const net = cycleNet(1, 1, 1, 2);
      (net.nodes[0] as { patience?: unknown }).patience = E(30);
      const r = simulate(net, { seed, warmup: 0, horizon: 3000 });
      expect('deadlock' in r, `seed ${seed}`).toBe(false);
      expect(r.departures + (r.abandoned ?? 0), `seed ${seed}`).toBeGreaterThan(0.85 * r.arrivals);
    }
  });

  it('со сменой 9–18: круг, замкнувшийся вне смены, разрывается при выходе в смену', () => {
    const DAY = { period: 24, steps: [{ until: 9, servers: 0 }, { until: 18, servers: 1 }, { until: 24, servers: 0 }] };
    for (let seed = 1; seed <= 5; seed++) {
      const net = cycleNet(1, 1, 2, 6);
      net.resources = [{ id: 'r0', skills: { U: 1, P: 1 }, staffing: DAY }];
      const r = simulate(net, { seed, warmup: 0, horizon: 3000 });
      expect('deadlock' in r, `seed ${seed}`).toBe(false);
    }
  });

  it('без круга (у O свой кабинет) Б-166 в силе: буфер P не превышен', () => {
    // тот же поток, но X на O держит не кабинет P — круга нет, разрыв не нужен, и сверх буфера ничего не кладётся
    const net = cycleNet(1, 1, 1, 2);
    (net.nodes[1] as { needs?: string[] }).needs = ['desk'];
    net.assets = [{ id: 'room', capacity: 1 }, { id: 'desk', capacity: 1 }];
    const r = simulate(net, { seed: 3, warmup: 0, horizon: 3000, telemetry: { bucket: 100, eventLog: true } });
    const waitedAtP = r.eventLog!.filter((v) => v.node === 'P' && v.start > v.arrival).length;
    expect(waitedAtP).toBe(0);
    expect(r.departures).toBeGreaterThan(0.85 * r.arrivals);
  });
});

/** Человек пула держит готовую заявку к своей станции без места, а её приборы ждут его же (корпус 22.11, сеть 243). */
function personOwnDeadlock(): NetworkCfg {
  return {
    nodes: [
      { id: 'S', kind: 'source', interarrival: E(1.937), route: 'N0' },
      { id: 'N0', kind: 'station', servers: 1, staffedBy: 'pool', service: E(0.2105), out: [{ to: 'N1', prob: 0.3195 }, { to: 'K', prob: 0.6805 }] },
      { id: 'N1', kind: 'station', servers: 2, inputCap: 0, service: E(0.7173), out: [{ to: 'N2', prob: 0.5865 }, { to: 'K', prob: 0.4135 }] },
      { id: 'N2', kind: 'station', servers: 1, staffedBy: 'pool', inputCap: 0, service: E(0.7607), out: [{ to: 'K', prob: 1 }] },
      { id: 'K', kind: 'sink' },
    ],
    resources: [{ id: 'R0', skills: { N0: 1, N2: 1 } }],
  } as NetworkCfg;
}

/** Классический тупик двух своих станций без буфера с возвратом друг к другу. */
function ownPairDeadlock(): NetworkCfg {
  return {
    nodes: [
      { id: 'S', kind: 'source', interarrival: E(1), route: 'A' },
      { id: 'A', kind: 'station', servers: 1, inputCap: 0, service: E(0.5), out: [{ to: 'B', prob: 0.6 }, { to: 'K', prob: 0.4 }] },
      { id: 'B', kind: 'station', servers: 1, inputCap: 0, service: E(0.5), out: [{ to: 'A', prob: 0.6 }, { to: 'K', prob: 0.4 }] },
      { id: 'K', kind: 'sink' },
    ],
  } as NetworkCfg;
}

describe('Б-186: детектор тупика', () => {
  for (const [name, mk, steps, seed] of [
    ['человек пула ↔ своя станция без буфера', personOwnDeadlock, ['N0', 'N1'], 6],
    ['две свои станции без буфера с возвратом', ownPairDeadlock, ['A', 'B'], 1],
  ] as const) {
    it(`${name}: поле deadlock и предупреждение; момент правдоподобен`, () => {
      const run = { seed, warmup: 0, horizon: 2000, telemetry: { bucket: 100, eventLog: true } };
      const r = simulate(mk(), run);
      expect(r.deadlock).toBeDefined();
      const d = r.deadlock!;
      expect(d.steps).toEqual(steps);
      expect(d.held).toBeGreaterThan(0);
      expect(d.at).toBeGreaterThan(0);
      expect(d.at).toBeLessThan(2000);
      expect(r.warnings?.some((w) => w.startsWith(`тупик в момент ${d.at.toFixed(2)}:`))).toBe(true);
      // после момента тупика на застрявших шагах ни один визит не закончился
      const after = r.eventLog!.filter((v) => d.steps.includes(v.node) && v.end > d.at + 1e-9);
      expect(after).toEqual([]);
      // и последняя блокировка встала ровно тогда: визит, закончившийся в момент `at`, есть
      expect(r.eventLog!.some((v) => d.steps.includes(v.node) && Math.abs(v.end - d.at) < 1e-9)).toBe(true);
      // тупик навсегда: на окне втрое длиннее — тот же момент и те же уходы
      const r2 = simulate(mk(), { ...run, horizon: 6000 });
      expect(r2.deadlock?.at).toBe(d.at);
      expect(r2.departures).toBe(r.departures);
    });
  }

  it('без тупика ключей нет вовсе (результат прежний до бита)', () => {
    const r = simulate(cycleNet(2, 2, 2, 1), { seed: 1, warmup: 0, horizon: 2000 });
    expect('deadlock' in r).toBe(false);
    expect('warnings' in r).toBe(false);
    const healthy = ownPairDeadlock();
    for (const n of healthy.nodes) if (n.kind === 'station') (n as { inputCap?: number }).inputCap = undefined;
    const h = simulate(healthy, { seed: 1, warmup: 0, horizon: 2000 });
    expect('deadlock' in h).toBe(false);
  });
});

/** fork после N0: ветви N1 и N2 (пул) → барьер J → N3 (пул) → K; агент `ag` на шаге `agentAt`, эскалация в `to` */
function forkNet(agentAt: string, to: string): NetworkCfg {
  return {
    nodes: [
      { id: 'S', kind: 'source', interarrival: E(1), route: 'N0' },
      { id: 'N0', kind: 'station', servers: 1, staffedBy: 'pool', service: E(0.3), out: [{ to: 'F', prob: 1 }] },
      { id: 'F', kind: 'fork', branches: ['N1', 'N2'] },
      { id: 'N1', kind: 'station', servers: 1, staffedBy: 'pool', service: E(0.3), out: [{ to: 'J', prob: 1 }] },
      { id: 'N2', kind: 'station', servers: 1, staffedBy: 'pool', service: E(0.3), out: [{ to: 'J', prob: 1 }] },
      { id: 'J', kind: 'join', from: 'F', out: [{ to: 'N3', prob: 1 }] },
      { id: 'N3', kind: 'station', servers: 1, staffedBy: 'pool', service: E(0.3), out: [{ to: 'K', prob: 1 }] },
      { id: 'K', kind: 'sink' },
    ],
    resources: [
      { id: 'ag', skills: { [agentAt]: 1 }, agent: { escalateShare: 0.3, escalateTo: to } },
      { id: 'h', skills: { N0: 1, N1: 1, N2: 1, N3: 1 } },
    ],
  } as NetworkCfg;
}

describe('Б-188: эскалация агента в шаг параллельных веток', () => {
  const run = { seed: 1, warmup: 0, horizon: 500 };
  it('с шага до fork в ветвь — отказ конфигурации словами, а не падение посреди прогона', () => {
    expect(() => simulate(forkNet('N0', 'N1'), run)).toThrow(/эскалация «N1» — этот шаг ведёт на барьер «J».*«N0» через fork не проходила/);
    // с шага после барьера — так же
    expect(() => simulate(forkNet('N3', 'N2'), run)).toThrow(/барьер «J».*«N3»/);
  });
  it('агент внутри тех же веток или эскалация вне веток — принимается и считается', () => {
    expect(simulate(forkNet('N1', 'N2'), run).departures).toBeGreaterThan(0);
    expect(simulate(forkNet('N0', 'N3'), run).departures).toBeGreaterThan(0);
  });
});

/**
 * Сети корпуса ревью 22.11 (генератор `corpus.ts`, сид прогона 1 + номер, окно 1500 ч). Числа — замер на этой ветке;
 * у № 27, 208, 265 они те же, что на 0c17e21 (до бита), у № 458 — после разрыва круга (на 0c17e21: 624 ушедших).
 * Каждая стережёт своё условие `stuckBlocked`, которое замки выше не различают (мутации выжили на них, убил корпус):
 *  № 458 — круг с терпением: заявка, положенная сверх буфера 0, уходом места не даёт («cap > 0» в правиле терпения);
 *  № 208 — человек с навыком шага не застрял (в работе/свободен) — круга нет, Б-166 в силе (ложный разрыв менял поток);
 *  № 265 — своя станция со сменой: тупик НАСТОЯЩИЙ (по расписанию приборов не больше, чем застрявших; ревью fix-b189-lint);
 *  № 27  — настоящий тупик, где держащий без навыка на шаг цели: продолжить сам он не может (детектор его видит).
 */
const CORPUS = JSON.parse(readFileSync(new URL('./__fixtures__/b166-corpus.json', import.meta.url), 'utf-8')) as Record<string, NetworkCfg>;
describe('Б-185/Б-186: сети корпуса — разрыв только в круге, тупик только настоящий', () => {
  const run = (i: number) => simulate(structuredClone(CORPUS[String(i)]!), { seed: 1 + i, warmup: 0, horizon: 1500 });
  it('№ 458: круг с терпением разрывается — 948 ушедших из 962, тупика нет', () => {
    const r = run(458);
    expect([r.arrivals, r.departures]).toEqual([962, 948]);
    expect('deadlock' in r).toBe(false);
  });
  it('№ 208: круга нет — решения прежние (838 ушедших из 1698), тупика нет', () => {
    const r = run(208);
    expect([r.arrivals, r.departures]).toEqual([1698, 838]);
    expect('deadlock' in r).toBe(false);
  });
  it('№ 265: своя станция со сменой — настоящий тупик (675 из 854 и на окне 6000 ч), детектор его теперь видит', () => {
    // ревью fix-b189-lint: прежний замок считал, что «приборы смены вернутся», — но у N2 по расписанию максимум 2 прибора,
    // и оба держат готовое к N1 без буфера; уходов не прибавляется ни на 3000, ни на 6000 ч (замер 23.11)
    const r = run(265);
    expect([r.arrivals, r.departures]).toEqual([854, 675]);
    expect(r.deadlock?.steps).toEqual(['N0', 'N1', 'N2']);
    expect(r.deadlock?.at).toBeCloseTo(1232.638, 2);
    const long = simulate(structuredClone(CORPUS['265']!), { seed: 266, warmup: 0, horizon: 6000 });
    expect(long.departures).toBe(675);
  });
  it('№ 27: настоящий тупик (держащий без навыка на шаг цели) — виден с момента 16,68', () => {
    const r = run(27);
    expect(r.departures).toBe(10);
    expect(r.deadlock?.steps).toEqual(['N0', 'N1', 'N3']);
    expect(r.deadlock?.at).toBeCloseTo(16.6814, 3);
  });
});

/**
 * Ревью ветки fix-b189-lint (HIGH): детектор Б-186 пропускал тупики (фаззер ревьюера: 31 из 1439 сетей вставали без
 * `deadlock`). A — кабинет цели проверялся только на ветке «держащий сам продолжит»: свободный человек пула кабинет,
 * который держит застрявшая, не откроет. B — любая смена у цели считалась «сдвинется», хотя прибор по расписанию
 * один и он же держит готовое. Числа прогонов не меняются (детектор — на конце окна; разрыв круга — по-прежнему).
 */
function roomPair(room: boolean): NetworkCfg {
  return {
    nodes: [
      { id: 'S', kind: 'source', interarrival: E(1.2), route: 'P' },
      { id: 'P', kind: 'station', servers: 1, staffedBy: 'pool', ...(room ? { needs: ['room'] } : {}), inputCap: 0, service: E(0.2), out: [{ to: 'O', prob: 0.55 }, { to: 'K', prob: 0.45 }] },
      { id: 'O', kind: 'station', servers: 1, inputCap: 0, service: E(0.6), out: [{ to: 'P', prob: 0.15 }, { to: 'K', prob: 0.85 }] },
      { id: 'K', kind: 'sink' },
    ],
    resources: [{ id: 'r0', skills: { P: 1 } }, { id: 'r1', skills: { P: 1 } }],
    ...(room ? { assets: [{ id: 'room', capacity: 1 }] } : {}),
  } as NetworkCfg;
}
function shiftPair(daySeats: number): NetworkCfg {
  const net = ownPairDeadlock();
  const a = net.nodes[1] as { servers: number; staffing?: unknown };
  a.servers = daySeats;
  a.staffing = { period: 24, steps: [{ until: 8, servers: 0 }, { until: 20, servers: daySeats }, { until: 24, servers: 0 }] };
  return net;
}

describe('ревью fix-b189-lint: детектор видит тупик через кабинет и через смену', () => {
  for (const [name, mk, steps] of [
    ['A: пул с кабинетом ↔ своя станция без буфера (второй человек свободен, кабинет держит застрявшая)', () => roomPair(true), ['P', 'O']],
    ['B: две свои станции без буфера с возвратом, у A смена 8–20 на одного', () => shiftPair(1), ['A', 'B']],
  ] as const) {
    it(`${name}: deadlock на сидах 1–5, после него ни один визит не кончился, на двойном окне — те же уходы`, () => {
      for (let seed = 1; seed <= 5; seed++) {
        const run = { seed, warmup: 0, horizon: 1500, telemetry: { bucket: 100, eventLog: true } };
        const r = simulate(mk(), run);
        expect(r.deadlock?.steps, `seed ${seed}`).toEqual(steps);
        const r2 = simulate(mk(), { ...run, horizon: 3000 });
        expect(r2.departures, `seed ${seed}`).toBe(r.departures);
        expect(r2.deadlock?.at, `seed ${seed}`).toBe(r.deadlock!.at);
        expect(r2.eventLog!.filter((v) => steps.includes(v.node as never) && v.end > r.deadlock!.at + 1e-9), `seed ${seed}`).toEqual([]);
      }
    });
  }
  it('без предела буфера у O (A) — тупика нет, поток идёт; со сменой на двоих (B) — где детектор молчит, поток идёт', () => {
    for (let seed = 1; seed <= 5; seed++) {
      const net = roomPair(true);
      delete (net.nodes[2] as { inputCap?: number }).inputCap;
      const a = simulate(net, { seed, warmup: 0, horizon: 1500 });
      expect('deadlock' in a, `A seed ${seed}`).toBe(false);
      expect(a.departures, `A seed ${seed}`).toBeGreaterThan(0.8 * a.arrivals);
    }
    // B на двоих: тупик возможен (оба прибора застрянут), но где детектор его не назвал — уходы растут
    for (let seed = 1; seed <= 5; seed++) {
      const r = simulate(shiftPair(2), { seed, warmup: 0, horizon: 1500 });
      const r2 = simulate(shiftPair(2), { seed, warmup: 0, horizon: 3000 });
      if ('deadlock' in r) expect(r2.departures, `B2 seed ${seed}`).toBe(r.departures);
      else expect(r2.departures, `B2 seed ${seed}`).toBeGreaterThan(r.departures);
    }
  });
  it('без кабинета A тоже встаёт (оба человека держат готовое к O, прибор O — к P) — детектор видит и это', () => {
    for (let seed = 1; seed <= 5; seed++) {
      const r = simulate(roomPair(false), { seed, warmup: 0, horizon: 3000 });
      if (!('deadlock' in r)) continue;
      const r2 = simulate(roomPair(false), { seed, warmup: 0, horizon: 6000 });
      expect(r2.departures, `seed ${seed}`).toBe(r.departures);
    }
  });
  it('своя цель с кабинетом: свободный второй прибор O не начнёт — кабинет держит застрявшая на O; детектор видит', () => {
    // P (пул, буфер 0, r0) ↔ O (свои ×2, кабинет 1 шт., буфер 0): прибор O держит готовое к P (и кабинет), r0 — готовое к O
    const net = {
      nodes: [
        { id: 'S', kind: 'source', interarrival: E(1.2), route: 'P' },
        { id: 'P', kind: 'station', servers: 1, staffedBy: 'pool', inputCap: 0, service: E(0.3), out: [{ to: 'O', prob: 0.6 }, { to: 'K', prob: 0.4 }] },
        { id: 'O', kind: 'station', servers: 2, needs: ['room'], inputCap: 0, service: E(0.5), out: [{ to: 'P', prob: 0.3 }, { to: 'K', prob: 0.7 }] },
        { id: 'K', kind: 'sink' },
      ],
      resources: [{ id: 'r0', skills: { P: 1 } }],
      assets: [{ id: 'room', capacity: 1 }],
    } as NetworkCfg;
    let seen = 0;
    for (let seed = 1; seed <= 5; seed++) {
      const r = simulate(structuredClone(net), { seed, warmup: 0, horizon: 1500 });
      const r2 = simulate(structuredClone(net), { seed, warmup: 0, horizon: 3000 });
      if ('deadlock' in r) { seen++; expect(r2.departures, `seed ${seed}`).toBe(r.departures); }
      else expect(r2.departures, `seed ${seed}`).toBeGreaterThan(r.departures);
    }
    expect(seen).toBeGreaterThan(0);
  });
  it('кабинет цели держит НЕ застрявший (идёт обслуживание) — не тупик: тот закончит и отпустит (фаззер ревью: № 43, 370)', () => {
    // r0 умеет только N0 и держит готовое к N1 (пул, буфер 0, кабинет 1 шт.); кабинет — у r1, который ведёт N1 прямо сейчас
    const net = {
      nodes: [
        { id: 'S', kind: 'source', interarrival: E(1.85), route: 'N0' },
        { id: 'N0', kind: 'station', servers: 1, staffedBy: 'pool', service: E(0.745), out: [{ to: 'N1', prob: 0.4726 }, { to: 'K', prob: 0.5274 }] },
        { id: 'N1', kind: 'station', servers: 1, staffedBy: 'pool', inputCap: 0, needs: ['room'], service: E(0.372), out: [{ to: 'N0', prob: 0.15 }, { to: 'K', prob: 0.85 }] },
        { id: 'K', kind: 'sink' },
      ],
      resources: [{ id: 'r0', skills: { N0: 1 } }, { id: 'r1', skills: { N0: 1, N1: 1 } }],
      assets: [{ id: 'room', capacity: 1 }],
    } as NetworkCfg;
    // сиды 107…540 — те, где окно кончается в такой момент (мутант «кабинет занят — значит застрял» на них лжёт)
    for (const seed of [1, 2, 3, 107, 172, 256, 270, 410, 540]) {
      const r = simulate(structuredClone(net), { seed, warmup: 0, horizon: 1500 });
      expect('deadlock' in r, `seed ${seed}`).toBe(false);
      expect(r.departures, `seed ${seed}`).toBeGreaterThan(0.9 * r.arrivals);
    }
  });
  it('разрыв круга (breakHeldCycles) — по прежним правилам: сеть фаззера № 352 стоит на 43 ушедших, как до правки детектора', () => {
    // Физику ветка не меняет. Если распространить проверку кабинета и на разрыв круга, эта сеть поедет (43 → 707) —
    // это решение физики (Б-211), не детектора; замок ловит такую подмену молча
    const net = {
      nodes: [
        { id: 'S', kind: 'source', interarrival: E(1.4019568629562855), route: 'N0' },
        { id: 'N0', kind: 'station', servers: 1, service: E(0.8126420432236046), out: [{ to: 'N3', prob: 0.765961909876205 }, { to: 'K', prob: 0.23403809012379495 }], inputCap: 1, needs: ['room'] },
        { id: 'N1', kind: 'station', servers: 1, service: E(0.4677628299454227), out: [{ to: 'N2', prob: 0.7507973528467119 }, { to: 'K', prob: 0.2492026471532881 }], staffedBy: 'pool', inputCap: 0, needs: ['room'] },
        { id: 'N2', kind: 'station', servers: 1, service: E(0.523375678807497), out: [{ to: 'N1', prob: 0.15 }, { to: 'N3', prob: 0.7183899523841683 }, { to: 'K', prob: 0.13161004761583173 }], staffedBy: 'pool' },
        { id: 'N3', kind: 'station', servers: 1, service: E(0.796163247898221), out: [{ to: 'N1', prob: 0.15 }, { to: 'K', prob: 0.85 }], staffedBy: 'pool', inputCap: 0 },
        { id: 'K', kind: 'sink' },
      ],
      resources: [
        { id: 'r0', skills: { N2: 1, N3: 1 } },
        { id: 'r1', skills: { N1: 1, N3: 1 }, staffing: { period: 24, steps: [{ until: 9, servers: 0 }, { until: 18, servers: 1 }, { until: 24, servers: 0 }] } },
        { id: 'r2', skills: { N1: 1 } },
      ],
      assets: [{ id: 'room', capacity: 1 }],
    } as NetworkCfg;
    const r = simulate(structuredClone(net), { seed: 352, warmup: 0, horizon: 1500 });
    expect([r.arrivals, r.departures]).toEqual([1142, 43]);
  });
  it('перерыв с БОЛЬШИМ числом приборов, чем у ступени, — детектор его видит (ревью: ложный тупик на сидах 1, 3)', () => {
    // смена A: весь день 1 прибор, в перерыв 12–13 — 2; движок разворачивает перерывы (expandBreaks) — детектор тоже
    const mk = (viaBreaks: boolean): NetworkCfg => {
      const net = ownPairDeadlock();
      const a = net.nodes[1] as { servers: number; staffing?: unknown };
      a.servers = 2;
      a.staffing = viaBreaks
        ? { period: 24, steps: [{ until: 24, servers: 1 }], breaks: [{ from: 12, to: 13, servers: 2 }] }
        : { period: 24, steps: [{ until: 12, servers: 1 }, { until: 13, servers: 2 }, { until: 24, servers: 1 }] };
      return net;
    };
    for (const seed of [1, 2, 3]) {
      for (const h of [14.4, 27.5, 35.5]) {
        const b = simulate(mk(true), { seed, warmup: 0, horizon: h });
        const st = simulate(mk(false), { seed, warmup: 0, horizon: h });
        expect(b.departures, `seed ${seed} h ${h}`).toBe(st.departures);
        expect(b.deadlock, `seed ${seed} h ${h}`).toEqual(st.deadlock);
      }
    }
  });
  it('кабинет с расписанием (единиц может прибавиться) — детектор осторожен и молчит: это пропуск, не ложное «тупик»', () => {
    const net = roomPair(true);
    net.assets = [{ id: 'room', capacity: 1, schedule: { period: 24, steps: [{ until: 24, servers: 1 }] } }];
    const r = simulate(net, { seed: 1, warmup: 0, horizon: 1500 });
    expect('deadlock' in r).toBe(false);
  });
});
