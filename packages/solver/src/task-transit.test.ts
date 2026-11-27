/**
 * Ф54-tr — ДОРОГА В УЧЕБНОЙ ЗАДАЧЕ.
 *
 * До этой фазы `buildNetwork` знал три вида узлов из семи, и банк задач не мог
 * поставить задачу, где ОСНОВНАЯ часть времени цикла — путь, а не обслуживание.
 * Дорога жила только в конструкторе.
 *
 * Что здесь стережётся, и почему именно замером:
 *  · узел, названный в постановке, но не построенный, превращается в СТОК —
 *    заявки исчезают на въезде, время цикла выходит коротким и правдоподобным;
 *  · станция ЗА дорогой в уравнениях потока получает λ = 0, и это не «нет
 *    данных», а утверждение «сюда ничего не приходит»: ρ = 0, узкое место
 *    названо неверно, отбор конфигураций идёт по неверной оценке.
 *
 * Оба дефекта тихие: набор зелёный, числа выглядят разумно.
 */
import { describe, it, expect } from 'vitest';
import { simulate } from '@ops/core';
import { TaskDSL, validateTask, type Task } from '@ops/tasks';
import { buildNetwork, fullConfig } from './build-network.js';
import { solveTraffic } from './traffic.js';

const RUN = { seed: 5150, warmup: 2000, horizon: 42000 };

/**
 * Приём → ДОРОГА (плечо 5) → выдача → сток.
 *
 * Сырой литерал и разобранная задача разведены намеренно: `validateTask`
 * работает с ТЕМ, ЧТО НАПИСАЛ АВТОР (у него `solutionExists` ещё нет — это
 * определяет солвер), а движок — с разобранной.
 */
function rawRoadTask(): Record<string, unknown> {
  return {
    id: 't-road',
    tier: 1,
    title: 'Плечо доставки',
    domain: 'classic',
    narrative: 'Приём, путь, выдача.',
    source: { id: 'SRC', route: 'ПРИЁМ' },
    stations: [
      {
        id: 'ПРИЁМ',
        serviceMean: 1,
        serviceCv: 1,
        out: [{ to: 'ПУТЬ', prob: 1 }],
        servers: { min: 2, max: 4, costPerServer: 10 },
      },
      {
        id: 'ВЫДАЧА',
        serviceMean: 1,
        serviceCv: 1,
        out: [{ to: 'SINK', prob: 1 }],
        servers: { min: 2, max: 4, costPerServer: 10 },
      },
    ],
    /* плечо 7, а НЕ 5: круглая константа в коде сборщика не должна совпадать
       со значением сцены, иначе хардкод `mean: 5` неотличим от параметра
       (мутации T9/T10 второго ревью пережили сцену именно поэтому) */
    transits: [{ id: 'ПУТЬ', meanTime: 7, cv: 0.3, out: [{ to: 'ВЫДАЧА', prob: 1 }] }],
    demand: { lambda: 0.8, cv: 1 },
    slo: { p95LeadTime: 30 },
    budget: 100,
    principleTags: ['little'],
  };
}

function roadTask(): Task {
  return TaskDSL.parse(rawRoadTask()) as Task;
}

describe('Ф54-tr: дорога строится как узел-задержка, а не как сток', () => {
  it('заявки ПРОХОДЯТ через дорогу и доходят до выдачи', () => {
    const net = buildNetwork(roadTask(), fullConfig(roadTask()));
    const kinds = Object.fromEntries(net.nodes.map((n) => [n.id, n.kind]));
    expect(kinds['ПУТЬ']).toBe('transit');
    // ключевой замер: выдача РАБОТАЕТ. Если бы «ПУТЬ» стал стоком, сюда бы никто
    // не дошёл, а ошибок не было бы ни одной
    const r = simulate(net, RUN);
    const выдача = r.stations.find((s) => s.id === 'ВЫДАЧА')!;
    expect(выдача.served).toBeGreaterThan(25_000);
  });

  it('дорога, ведущая ПРЯМО в сток, тоже доводит заявки до конца', () => {
    /*
     * Найдено МУТАЦИЕЙ «выходы дороги не ведут в сток»: она пережила первый
     * набор, потому что во всех сценах дорога вела в станцию, а сток создавался
     * из её выхода. Здесь последний шаг — сама дорога: если её цель не попадёт
     * в список стоков, узла «SINK» в сети не будет, и заявки упрутся в никуда.
     */
    const t = roadTask();
    t.stations.find((s) => s.id === 'ВЫДАЧА')!.out = [{ to: 'ПОСЛЕДНЯЯ', prob: 1 }];
    t.transits!.push({ id: 'ПОСЛЕДНЯЯ', meanTime: 2, cv: 0.5, out: [{ to: 'SINK', prob: 1 }] });
    const r = simulate(buildNetwork(t, fullConfig(t)), RUN);
    expect(r.throughput).toBeGreaterThan(0.75);
    expect(r.leadMean).toBeGreaterThan(8); // 7 + 2 плеча минимум
  });

  it('время прохода включает плечо: оно не «почти как без дороги»', () => {
    /*
     * Внешнее основание, посчитанное вне движка: плечо 5 единиц времени при
     * обслуживании 1 и ρ≈0.4 на обеих станциях. Время цикла обязано быть больше
     * 5 — то есть дорога вносит БОЛЬШЕ, чем оба обслуживания вместе.
     * Сцена намеренно не сравнивает «с дорогой» и «без дороги» по одному
     * параметру: у сети без дороги другой набор узлов, и разошлись бы сразу два
     * отличия.
     */
    const t = roadTask();
    const плечо = t.transits![0]!.meanTime;
    const r = simulate(buildNetwork(t, fullConfig(t)), RUN);
    /*
     * 🔴 Допуск СУЖЕН и привязан к ПАРАМЕТРУ, а не к одному замеренному числу.
     * Второе независимое ревью обмануло прежнюю версию («> 5 и < 12» при замере
     * 7.29): в этот коридор влезало масштабирование плеча от ×0.85 до ×1.6 и
     * даже полный хардкод `mean: 5`. Теперь проверяется, что время цикла
     * отстоит от ЗАДАННОГО плеча на величину обслуживания двух станций
     * (≈2 при ρ≈0.4), то есть ±25 % вокруг «плечо + 2».
     */
    const ожидание = плечо + 2;
    expect(r.leadMean).toBeGreaterThan(ожидание * 0.75);
    expect(r.leadMean).toBeLessThan(ожидание * 1.25);

    /*
     * И отдельно — САМО ПЛЕЧО, а не только сумма: замер времени в пути обязан
     * совпасть с заданным. Без этого `meanTime` можно было умножить на 1.4 или
     * захардкодить константой, и набор оставался зелёным.
     */
    const inTransit = r.transits?.[0];
    // проверка БЕЗУСЛОВНАЯ: «если поле есть» молча пропускало бы замок целиком,
    // а отсутствие метрик дороги — это и есть дефект, а не повод не проверять
    expect(inTransit, 'метрик дороги нет — проверять нечего').toBeDefined();
    expect(inTransit!.meanTime).toBeGreaterThan(плечо * 0.95);
    expect(inTransit!.meanTime).toBeLessThan(плечо * 1.05);
  });
});

describe('Ф54-tr: уравнения потока знают про дорогу', () => {
  it('станция ЗА дорогой получает λ источника, а не ноль', () => {
    const lam = solveTraffic(roadTask());
    expect(lam['ПРИЁМ']).toBeCloseTo(0.8, 6);
    expect(lam['ПУТЬ']).toBeCloseTo(0.8, 6);
    // 🔴 это и есть замок: до Ф54-tr здесь был бы 0, и «узкое место» назвали бы неверно
    expect(lam['ВЫДАЧА']).toBeCloseTo(0.8, 6);
  });

  it('замер сходится с уравнениями: λ выдачи ≈ пропускная способность', () => {
    // независимая проверка того же числа ДРУГИМ маршрутом — движком, а не формулой
    const r = simulate(buildNetwork(roadTask(), fullConfig(roadTask())), RUN);
    expect(r.throughput).toBeGreaterThan(0.75);
    expect(r.throughput).toBeLessThan(0.85);
  });
});

describe('Ф54-tr: ошибки в дороге называются ДО прогона', () => {
  const schemaErrors = (patch: (t: Record<string, unknown>) => void): number => {
    const raw = rawRoadTask();
    patch(raw);
    const res = TaskDSL.safeParse(raw);
    return res.success ? 0 : res.error.issues.length;
  };
  const semanticIssues = (patch: (t: Record<string, any>) => void): string[] => {
    const t = rawRoadTask();
    patch(t);
    return validateTask(t).issues.map((i) => `${i.path}: ${i.message}`);
  };

  it('дорога без выходов не проходит схему', () => {
    expect(schemaErrors((t) => { (t['transits'] as Array<{ out: unknown[] }>)[0]!.out = []; })).toBeGreaterThan(0);
  });

  it('нулевое время в пути не проходит схему', () => {
    expect(schemaErrors((t) => { (t['transits'] as Array<{ meanTime: number }>)[0]!.meanTime = 0; })).toBeGreaterThan(0);
  });

  it('исправная задача с дорогой ошибок НЕ даёт', () => {
    // обратная сторона: проверка, которая ругается всегда, не значит ничего
    expect(validateTask(rawRoadTask()).issues).toEqual([]);
  });

  it('Σprob дороги ≠ 1 названо вместе с её id', () => {
    const msgs = semanticIssues((t) => { t.transits![0]!.out = [{ to: 'ВЫДАЧА', prob: 0.5 }]; });
    expect(msgs.join(' ')).toContain('transits.ПУТЬ.out');
  });

  it('тупиковая ДОРОГА названа своим путём (transits.X), а не только станцией', () => {
    /*
     * Найдено МУТАЦИЕЙ «тупиковая дорога не называется»: прежний замок ловил
     * сообщение «не достигает стока», но приходило оно от СТАНЦИИ — про саму
     * дорогу можно было молчать, и набор оставался зелёным. Человек чинил бы
     * не тот узел.
     */
    const msgs = semanticIssues((t) => {
      (t['transits'] as Array<Record<string, unknown>>).push({
        id: 'ТУПИК', meanTime: 1, cv: 0.5, out: [{ to: 'ТУПИК2', prob: 1 }],
      });
      (t['transits'] as Array<Record<string, unknown>>).push({
        id: 'ТУПИК2', meanTime: 1, cv: 0.5, out: [{ to: 'ТУПИК', prob: 1 }],
      });
    });
    expect(msgs.join(' ')).toContain('transits.ТУПИК: дорога не достигает стока');
  });

  it('замкнутый цикл через дорогу назван, а не оставлен предохранителю', () => {
    const msgs = semanticIssues((t) => {
      (t['transits'] as Array<Record<string, unknown>>)[0]!['out'] = [{ to: 'ПРИЁМ', prob: 1 }];
      (t['stations'] as Array<Record<string, unknown>>).find((s) => s['id'] === 'ВЫДАЧА')!['out'] = [{ to: 'ПУТЬ', prob: 1 }];
    });
    expect(msgs.join(' ')).toContain('не достигает стока');
  });

  it('id, занятый станцией, не может быть у дороги', () => {
    const msgs = semanticIssues((t) => { t.transits![0]!.id = 'ПРИЁМ'; });
    expect(msgs.join(' ')).toContain('занят станцией');
  });

  it('🔴 станция, отдающая поток в дорогу, НЕ считается тупиковой', () => {
    /*
     * Ложная ошибка на КАЖДОЙ корректной задаче с плечом: путь до стока идёт
     * через дорогу, и обход, не знающий о ней, объявил бы «ПРИЁМ не достигает
     * стока». Ровно этот дефект уже ловили в конструкторе на Ф53.
     */
    expect(validateTask(rawRoadTask()).issues.map((i) => i.message).join(' ')).not.toContain('не достигает стока');
  });
});
