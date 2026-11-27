/**
 * Ф54 — ЗАДАЧИ УЧАТ ТОМУ, ЧТО ОБЕЩАЮТ.
 *
 * `curated.test.ts` проверяет, что задача решаема, нетривиальна и имеет фронтир.
 * Этого мало: задача может быть решаемой и при этом НЕ содержать той ловушки,
 * ради которой поставлена. Тогда человек пройдёт её, ничего не поняв, а банк
 * будет выглядеть полным.
 *
 * Здесь проверяется САМА ЛОВУШКА — замером, а не текстом постановки.
 */
import { describe, it, expect } from 'vitest';
import { replicate } from '@ops/core';
import { CURATED, type Task } from '@ops/tasks';
import { buildNetwork, configCost } from './build-network.js';
import { solveTraffic } from './traffic.js';

const RUN = { seed: 101, R: 5, warmup: 1000, horizon: 12000 };
const task = (id: string): Task => CURATED.find((t) => t.id === id)!;
const run = (t: Task, servers: Record<string, number>) =>
  replicate(buildNetwork(t, { servers, buffer: {} }), RUN);
const meanP95 = (rs: ReturnType<typeof replicate>): number =>
  rs.reduce((a, r) => a + r.leadP95, 0) / rs.length;

describe('t1-retry-capacity: повторы ЗАНИМАЮТ мощность, а не создают её', () => {
  const t = task('t1-retry-capacity');

  it('поток через узел БОЛЬШЕ входного λ — наивный расчёт занижает загрузку', () => {
    /*
     * Ловушка задачи: человек считает ρ = λ/(c·μ) по входному потоку 0.8 и
     * получает «запас есть». На деле каждая неудачная попытка снова занимает
     * прибор, и поток через узел выше входного.
     */
    const λ = solveTraffic(t)['ОБРАБОТКА']!;
    expect(λ).toBeGreaterThan(t.demand.lambda * 1.2);
  });

  it('потери ВИДНЫ числом и укладываются в названный допуск', () => {
    const rs = run(t, { ОБРАБОТКА: 2 });
    const доля = rs[0]!.dlqCount / (rs[0]!.departures + rs[0]!.dlqCount);
    expect(доля).toBeGreaterThan(0); // потеря существует, а не «ноль на бумаге»
    expect(доля).toBeLessThanOrEqual(t.slo.maxLossRate);
  });

  it('допуск потерь НАЗВАН автором, а не подразумевается', () => {
    // задача с мёртвой очередью и maxLossRate = 0 была бы нерешаемой по построению
    expect(t.slo.maxLossRate).toBeGreaterThan(0);
  });
});

describe('t1-transit-leadtime: плечо доминирует, приборы почти не помогают', () => {
  const t = task('t1-transit-leadtime');

  it('🔴 удвоение мощности сверх достаточной даёт МЕНЬШЕ 10 % выигрыша', () => {
    /*
     * Это и есть обещание постановки, проверенное замером: c=2 → 14.9,
     * c=4 → 14.3. Если однажды кто-то заменит дорогу станцией с большим числом
     * приборов, выигрыш станет заметным — и замок покраснеет.
     */
    const p2 = meanP95(run(t, { ПРИЁМ: 2, ВЫДАЧА: 2 }));
    const p4 = meanP95(run(t, { ПРИЁМ: 4, ВЫДАЧА: 4 }));
    expect(p2 - p4).toBeLessThan(p2 * 0.1);
    // сцена не вырождена: мало приборов — всё плохо, то есть рычаг вообще работает
    expect(meanP95(run(t, { ПРИЁМ: 1, ВЫДАЧА: 1 }))).toBeGreaterThan(p2 * 2);
  });

  it('время цикла БОЛЬШЕ плеча — путь реально проезжается', () => {
    expect(meanP95(run(t, { ПРИЁМ: 2, ВЫДАЧА: 2 }))).toBeGreaterThan(t.transits![0]!.meanTime);
  });

  it('дороже — не значит лучше: лишние приборы стоят и почти ничего не дают', () => {
    const дёшево = configCost(t, { servers: { ПРИЁМ: 2, ВЫДАЧА: 2 }, buffer: {} });
    const дорого = configCost(t, { servers: { ПРИЁМ: 4, ВЫДАЧА: 4 }, buffer: {} });
    expect(дорого).toBeGreaterThan(дёшево * 1.8);
  });
});

describe('t2-forkjoin-slowest: ждут медленную ветвь', () => {
  const t = task('t2-forkjoin-slowest');

  it('🔴 усиление БЫСТРОЙ ветви почти не двигает результат', () => {
    const base = meanP95(run(t, { ПРИЁМ: 2, БЫСТРАЯ: 1, МЕДЛЕННАЯ: 3 }));
    const быстрееБыстрой = meanP95(run(t, { ПРИЁМ: 2, БЫСТРАЯ: 4, МЕДЛЕННАЯ: 3 }));
    expect(base - быстрееБыстрой).toBeLessThan(base * 0.1);
  });

  it('🔴 усиление МЕДЛЕННОЙ ветви двигает результат заметно', () => {
    /*
     * Обратная сторона того же замка. Без неё «ничего не помогает» проходило бы
     * как «ловушка есть»: сцена, где НИ ОДИН рычаг не работает, ничему не учит.
     */
    const base = meanP95(run(t, { ПРИЁМ: 2, БЫСТРАЯ: 1, МЕДЛЕННАЯ: 2 }));
    const быстрееМедленной = meanP95(run(t, { ПРИЁМ: 2, БЫСТРАЯ: 1, МЕДЛЕННАЯ: 6 }));
    expect(base - быстрееМедленной).toBeGreaterThan(base * 0.15);
  });
});
