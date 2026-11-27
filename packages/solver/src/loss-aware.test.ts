/**
 * Ф54-rt/tr — ПОТЕРИ И ПЛЕЧО В ГЛАЗАХ СОЛВЕРА.
 *
 * Все три замка ниже написаны по находкам НЕЗАВИСИМОГО РЕВЬЮ, и все три ловят
 * один класс дефекта: числа сходятся, набор зелёный, а решение принимается по
 * системе, которой нет.
 *
 *  1. λ уравнений не знала про отсечку повторов → нагрузка завышалась в разы,
 *     и решаемая задача объявлялась нерешаемой;
 *  2. p95 считался ПО ВЫЖИВШИМ → выбрасывать треть спроса было «выгодно»;
 *  3. время в пути не входило в эталон времени цикла → predict-режим ставил
 *     жёлтый вердикт за ПРАВИЛЬНЫЙ ответ.
 */
import { describe, it, expect } from 'vitest';
import { simulate, replicate } from '@ops/core';
import { TaskDSL, type Task } from '@ops/tasks';
import { buildNetwork, fullConfig } from './build-network.js';
import { solveTraffic } from './traffic.js';
import { estimateConfig } from './estimate.js';
import { passRateWithLoss } from './pass-rate.js';
import { solveTask, DEFAULT_SOLVE_OPTS } from './solve.js';

const RUN = { seed: 5150, warmup: 2000, horizon: 42000 };

/** Петля повторов с высокой долей неудач — там завышение λ максимально. */
function loopTask(pFail: number, maxAttempts: number, maxLossRate = 1): Task {
  return TaskDSL.parse({
    id: 't-loop',
    tier: 1,
    title: 'Повторы',
    domain: 'classic',
    narrative: 'Часть попыток не удаётся.',
    source: { id: 'SRC', route: 'ПРИЁМ' },
    stations: [
      {
        id: 'ПРИЁМ',
        serviceMean: 1,
        serviceCv: 1,
        out: [
          { to: 'SINK', prob: 1 - pFail },
          { to: 'ПРИЁМ', prob: pFail, retry: { maxAttempts, backoffMean: 0, dlq: 'ОТКАЗ' } },
        ],
        servers: { min: 3, max: 6, costPerServer: 10 },
      },
    ],
    demand: { lambda: 0.8, cv: 1 },
    slo: { p95LeadTime: 30, maxLossRate },
    budget: 200,
    principleTags: ['little'],
  }) as Task;
}

describe('🔴 λ уравнений знает про отсечку повторов', () => {
  it('поток по узлу с петлёй сходится с замером, а не завышается в разы', () => {
    /*
     * Замер ревьюера ДО починки (p=0.9, maxAttempts=1): уравнения давали
     * λ = 8.0 при фактических 1.52 — завышение в 5.25 раза. Следствие было не
     * «неточность»: solveTask резал ВСЕ конфигурации по ρ≥1 и объявлял задачу
     * нерешаемой, хотя стартовая конфигурация укладывалась в SLO вчетверо.
     */
    const t = loopTask(0.9, 1);
    const λ = solveTraffic(t)['ПРИЁМ']!;
    const r = simulate(buildNetwork(t, fullConfig(t)), RUN);
    const факт = (r.stations.find((s) => s.id === 'ПРИЁМ')!.served) / (RUN.horizon - RUN.warmup);
    expect(λ).toBeGreaterThan(факт * 0.8);
    expect(λ).toBeLessThan(факт * 1.25);
    // и это НЕ совпадает с наивным λ/(1−p): иначе замок не различал бы две формулы
    expect(λ).toBeLessThan(0.8 / (1 - 0.9) * 0.5);
  });

  it('без повторов формула прежняя (бит-в-бит для существующих задач)', () => {
    // защита от «поправили везде»: у ребра без retry доля берётся как есть
    const t = loopTask(0.9, 1);
    const noRetry = JSON.parse(JSON.stringify(t)) as Task;
    delete (noRetry.stations[0]!.out[1] as { retry?: unknown }).retry;
    expect(solveTraffic(noRetry)['ПРИЁМ']).toBeCloseTo(0.8 / (1 - 0.9), 6);
  });
});

describe('🔴 потерянная заявка НЕ считается выполнившей SLO', () => {
  const reps = (t: Task) => replicate(buildNetwork(t, fullConfig(t)), {
    seed: RUN.seed, R: 5, warmup: RUN.warmup, horizon: RUN.horizon,
  });

  it('конфигурация с потерями НЕ проходит, пока автор не разрешил терять', () => {
    /*
     * Замер ревьюера ДО починки: солвер называл лучшим решением конфигурацию,
     * выбрасывающую 34.5 % спроса — она была вдвое дешевле, а p95 отличался на
     * 7 %, потому что p95 берётся по ВЫЖИВШИМ. Тот же класс дефекта («метрика по
     * выжившим») в этом проекте ловили четырежды.
     */
    const t = loopTask(0.5, 2, 0); // терять нельзя
    const rs = reps(t);
    const потери = rs[0]!.dlqCount / (rs[0]!.departures + rs[0]!.dlqCount);
    expect(потери).toBeGreaterThan(0.05); // сцена не вырождена: потери реальны
    expect(rs.every((r) => r.leadP95 <= 30)).toBe(true); // по выжившим SLO выполнен
    // и всё равно НЕ проходит — именно потому, что потери не разрешены
    expect(passRateWithLoss(rs, 30, 0)).toBe(0);
  });

  it('но с НАЗВАННЫМ допуском та же конфигурация проходит', () => {
    // обратная сторона: правило не «запретить потери вообще», а «назови сколько»
    const rs = reps(loopTask(0.5, 2, 1));
    expect(passRateWithLoss(rs, 30, 0.5)).toBe(1);
  });

  it('задача без потерь ведёт себя как раньше', () => {
    const t = TaskDSL.parse({
      id: 't-plain', tier: 1, title: 'Без потерь', domain: 'classic', narrative: '.',
      source: { id: 'SRC', route: 'A' },
      stations: [{
        id: 'A', serviceMean: 1, serviceCv: 1, out: [{ to: 'SINK', prob: 1 }],
        servers: { min: 2, max: 4, costPerServer: 10 },
      }],
      demand: { lambda: 0.8, cv: 1 }, slo: { p95LeadTime: 30 }, budget: 100,
      principleTags: ['little'],
    }) as Task;
    expect(passRateWithLoss(reps(t), 30, 0)).toBe(1);
  });
});

describe('🔴 находки мутаций: сцены, которых не хватало', () => {
  it('отсечка применяется ТОЛЬКО к петле, а не к любому ребру с retry', () => {
    /*
     * Мутация «применять отсечку и к не-петле» выжила: сцен с retry на ребре
     * A→B не было. На прямом ребре `prob` — это доля маршрутизации, и
     * корректировать её нельзя (в конструкторе этот же дефект уже ловили).
     */
    const t = TaskDSL.parse({
      id: 't-fwd', tier: 1, title: 'Повтор на прямом ребре', domain: 'classic', narrative: '.',
      source: { id: 'SRC', route: 'A' },
      stations: [
        { id: 'A', serviceMean: 1, serviceCv: 1, out: [
          { to: 'B', prob: 0.5, retry: { maxAttempts: 3, backoffMean: 0, dlq: 'ОТКАЗ' } },
          { to: 'SINK', prob: 0.5 },
        ], servers: { min: 2, max: 2, costPerServer: 10 } },
        { id: 'B', serviceMean: 1, serviceCv: 1, out: [{ to: 'SINK', prob: 1 }], servers: { min: 2, max: 2, costPerServer: 10 } },
      ],
      demand: { lambda: 0.8, cv: 1 }, slo: { p95LeadTime: 30 }, budget: 100, principleTags: ['little'],
    }) as Task;
    /*
     * prob НАМЕРЕННО < 1: при prob = 1 формула отсечки вырождается (возвращает
     * ту же единицу), и мутация «применять отсечку везде» пережила первую
     * версию замка, ничего не сломав. Здесь половина потока идёт в B, и
     * ошибочная корректировка сразу занизила бы λ.
     */
    expect(solveTraffic(t)['B']).toBeCloseTo(0.4, 6);
  });

  it('репликация с превышением p95 не проходит ДАЖЕ без потерь', () => {
    // мутация «не проверять p95» выжила: не было сцены, где SLO нарушен, а потерь нет
    const t = loopTask(0.1, 5, 1);
    const rs = replicate(buildNetwork(t, fullConfig(t)), { seed: RUN.seed, R: 3, warmup: RUN.warmup, horizon: RUN.horizon });
    const p95 = rs[0]!.leadP95;
    expect(passRateWithLoss(rs, p95 / 10, 1)).toBe(0);
    expect(passRateWithLoss(rs, p95 * 2, 1)).toBe(1);
  });

  it('доля потерь считается от ПРОШЕДШИХ, а не от доставленных', () => {
    /*
     * Мутация «знаменатель = departures» выжила: при малых потерях разница
     * незаметна. Здесь потери велики, и знаменатели расходятся заметно —
     * допуск выбран между двумя значениями доли.
     */
    const t = loopTask(0.7, 1, 1);
    const rs = replicate(buildNetwork(t, fullConfig(t)), { seed: RUN.seed, R: 3, warmup: RUN.warmup, horizon: RUN.horizon });
    const r = rs[0]!;
    const верно = r.dlqCount / (r.departures + r.dlqCount);
    const неверно = r.dlqCount / r.departures;
    expect(неверно).toBeGreaterThan(верно * 1.2); // сцена различает формулы
    // допуск ровно между ними: верная формула проходит, ошибочная — нет
    const порог = (верно + неверно) / 2;
    expect(passRateWithLoss(rs, 1e9, порог)).toBe(1);
  });

  it('🔴 СОЛВЕР целиком не называет решением конфигурацию с потерями', () => {
    /*
     * Мутация «solve: вердикт снова без потерь» выжила, потому что замки звали
     * `passRateWithLoss` напрямую — то есть проверяли функцию, а не решение,
     * которое принимает солвер. Это и есть та дыра, из-за которой дефект жил
     * под 24 зелёными замками.
     */
    const t = loopTask(0.5, 2, 0);
    const res = solveTask(t, { ...DEFAULT_SOLVE_OPTS, R: 4, warmup: 1000, horizon: 12000, verifyLimit: 6 });
    for (const v of res.verified) {
      if (!v.passes) continue;
      const rs = replicate(buildNetwork(t, v.config), { seed: 101, R: 2, warmup: 1000, horizon: 12000 });
      for (const r of rs) {
        expect(r.dlqCount / (r.departures + r.dlqCount)).toBeLessThanOrEqual(1e-9);
      }
    }
  });
});

describe('🔴 время в пути входит в эталон времени цикла', () => {
  const roadTask = (): Task => TaskDSL.parse({
    id: 't-road2', tier: 1, title: 'Плечо', domain: 'classic', narrative: '.',
    source: { id: 'SRC', route: 'ПРИЁМ' },
    stations: [
      { id: 'ПРИЁМ', serviceMean: 1, serviceCv: 1, out: [{ to: 'ПУТЬ', prob: 1 }], servers: { min: 2, max: 2, costPerServer: 10 } },
      { id: 'ВЫДАЧА', serviceMean: 1, serviceCv: 1, out: [{ to: 'SINK', prob: 1 }], servers: { min: 2, max: 2, costPerServer: 10 } },
    ],
    transits: [{ id: 'ПУТЬ', meanTime: 5, cv: 0.5, out: [{ to: 'ВЫДАЧА', prob: 1 }] }],
    demand: { lambda: 0.8, cv: 1 }, slo: { p95LeadTime: 30 }, budget: 100,
    principleTags: ['little'],
  }) as Task;

  it('эталон CT сходится с замером DES, а не отстаёт втрое', () => {
    /*
     * Замер ревьюера ДО починки: эталон 2.4416 против DES 7.2947 (×2.99).
     * Человек, ответивший ВЕРНО, получал «расхождение 198 %» и жёлтый вердикт —
     * тренажёр учил неверному числу.
     */
    const t = roadTask();
    const est = estimateConfig(t, fullConfig(t), solveTraffic(t));
    const des = simulate(buildNetwork(t, fullConfig(t)), RUN).leadMean;
    expect(est.meanLead).toBeGreaterThan(des * 0.8);
    expect(est.meanLead).toBeLessThan(des * 1.2);
    // и НЕ совпадает с прежним значением «только станции» (≈2.44)
    expect(est.meanLead).toBeGreaterThan(5);
  });

  it('без дороги эталон прежний', () => {
    const t = roadTask();
    const plain = JSON.parse(JSON.stringify(t)) as Task;
    plain.stations[0]!.out = [{ to: 'ВЫДАЧА', prob: 1 }];
    delete (plain as { transits?: unknown }).transits;
    const est = estimateConfig(plain, fullConfig(plain), solveTraffic(plain));
    expect(est.meanLead).toBeLessThan(3);
  });
});
