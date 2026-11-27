/**
 * Ф54-fj — РАСЩЕПЛЕНИЕ И СБОРКА В УЧЕБНОЙ ЗАДАЧЕ.
 *
 * Последний из четырёх видов узлов, которых банк задач не знал. Физика с Ф27.
 *
 * Учебный смысл, ради которого это нужно: время сборки — МАКСИМУМ по ветвям, а
 * не сумма и не среднее. Отсюда неочевидное следствие: ускорение одной ветви
 * часто не даёт ничего, потому что ждут другую. Проверить это можно только
 * замером — интуиция здесь systematically ошибается.
 *
 * Ошибки топологии здесь особенно тихие: ветвь, ушедшая мимо барьера, не роняет
 * прогон — родитель просто ждёт её вечно, и на метриках это выглядит как
 * перегрузка, а не как ошибка постановки.
 */
import { describe, it, expect } from 'vitest';
import { simulate } from '@ops/core';
import { TaskDSL, validateTask, type Task } from '@ops/tasks';
import { buildNetwork, fullConfig } from './build-network.js';

const RUN = { seed: 5150, warmup: 2000, horizon: 42000 };

/** ПРИЁМ → ⑂ (A ‖ B) → сборка → сток. `slowB` замедляет вторую ветвь. */
function forkRaw(slowB = 1): Record<string, unknown> {
  return {
    id: 't-fork',
    tier: 1,
    title: 'Две параллельные проверки',
    domain: 'classic',
    narrative: 'Заявку проверяют две службы одновременно; готово — когда готовы обе.',
    source: { id: 'SRC', route: 'ПРИЁМ' },
    stations: [
      {
        id: 'ПРИЁМ',
        serviceMean: 0.5,
        serviceCv: 1,
        out: [{ to: 'F1', prob: 1 }],
        servers: { min: 2, max: 4, costPerServer: 10 },
      },
      {
        id: 'A',
        serviceMean: 1,
        serviceCv: 1,
        out: [{ to: 'J1', prob: 1 }],
        servers: { min: 3, max: 6, costPerServer: 10 },
      },
      {
        id: 'B',
        serviceMean: slowB,
        serviceCv: 1,
        out: [{ to: 'J1', prob: 1 }],
        servers: { min: 3, max: 6, costPerServer: 10 },
      },
    ],
    forks: [{ id: 'F1', branches: ['A', 'B'] }],
    joins: [{ id: 'J1', out: [{ to: 'SINK', prob: 1 }] }],
    demand: { lambda: 0.8, cv: 1 },
    slo: { p95LeadTime: 30 },
    budget: 200,
    principleTags: ['little'],
  };
}

const task = (slowB?: number): Task => TaskDSL.parse(forkRaw(slowB)) as Task;

describe('Ф54-fj: расщепитель и барьер строятся как узлы, а не как стоки', () => {
  it('в сети есть fork и join, и заявки доходят до стока', () => {
    const net = buildNetwork(task(), fullConfig(task()));
    const kinds = Object.fromEntries(net.nodes.map((n) => [n.id, n.kind]));
    expect(kinds['F1']).toBe('fork');
    expect(kinds['J1']).toBe('join');
    const r = simulate(net, RUN);
    // если бы F1 стал стоком, заявки уходили бы из системы на расщеплении:
    // throughput остался бы прежним, а ветви пустыми — поэтому смотрим обе
    expect(r.throughput).toBeGreaterThan(0.75);
    expect(r.stations.find((s) => s.id === 'A')!.served).toBeGreaterThan(25_000);
    expect(r.stations.find((s) => s.id === 'B')!.served).toBeGreaterThan(25_000);
  });

  it('🔴 ждут САМУЮ МЕДЛЕННУЮ ветвь: время цикла растёт от медленной, а не усредняется', () => {
    /*
     * Главный учебный замок. Сцены отличаются РОВНО одним параметром — временем
     * обслуживания ветви B (1 против 3).
     *
     * Если бы сборка усредняла (или брала любую готовую), время цикла выросло бы
     * умеренно. Раз ждут максимум — оно обязано вырасти ЗАМЕТНО, и именно это
     * отличает физику барьера от «двух станций подряд».
     */
    const быстро = simulate(buildNetwork(task(1), fullConfig(task(1))), RUN);
    const медленно = simulate(buildNetwork(task(3), fullConfig(task(3))), RUN);
    expect(медленно.leadMean).toBeGreaterThan(быстро.leadMean * 1.5);
  });

  it('🔴 «хватит 1 из 2» СНИМАЕТ ожидание медленной ветви', () => {
    /*
     * Найдено МУТАЦИЕЙ «require не переносится»: сцен с `require` не было вовсе,
     * и поле можно было выбросить незаметно — на экране «достаточно одной
     * проверки», в физике «ждём обе».
     *
     * Сцены отличаются РОВНО одним полем: `require`. Медленная ветвь (3) в обеих
     * одна и та же, поэтому разница во времени цикла может быть вызвана только
     * правилом сборки.
     */
    const ждёмОбе = forkRaw(3);
    const хватитОдной = forkRaw(3);
    (хватитОдной['joins'] as Array<any>)[0]!.require = 1;
    const t0 = TaskDSL.parse(ждёмОбе) as Task;
    const t1 = TaskDSL.parse(хватитОдной) as Task;
    const r0 = simulate(buildNetwork(t0, fullConfig(t0)), RUN);
    const r1 = simulate(buildNetwork(t1, fullConfig(t1)), RUN);
    expect(r1.leadMean).toBeLessThan(r0.leadMean * 0.7);
  });

  it('ускорение БЫСТРОЙ ветви почти ничего не даёт — это и есть ловушка сборки', () => {
    /*
     * Наивное заблуждение: «ускорим любую ветвь — станет лучше». При ожидании
     * максимума выигрыш даёт только медленная. Замок сравнивает две сцены, где
     * медленная ветвь одинакова, а быстрая ускорена вдвое.
     */
    const base = forkRaw(3);
    const faster = forkRaw(3);
    (faster['stations'] as Array<any>)[1]!.serviceMean = 0.5; // A вдвое быстрее
    const t0 = TaskDSL.parse(base) as Task;
    const t1 = TaskDSL.parse(faster) as Task;
    const r0 = simulate(buildNetwork(t0, fullConfig(t0)), RUN);
    const r1 = simulate(buildNetwork(t1, fullConfig(t1)), RUN);
    // выигрыш меньше 15 % — при том что мощность одной из ветвей выросла вдвое
    expect(r1.leadMean).toBeGreaterThan(r0.leadMean * 0.85);
  });
});

describe('Ф54-fj: ошибки сборки называются ДО прогона', () => {
  const issues = (patch: (t: Record<string, any>) => void): string[] => {
    const raw = forkRaw();
    patch(raw);
    return validateTask(raw).issues.map((i) => `${i.path}: ${i.message}`);
  };

  it('исправная задача со сборкой ошибок НЕ даёт', () => {
    expect(validateTask(forkRaw()).issues).toEqual([]);
  });

  it('🔴 ветвь, уходящая МИМО барьера, названа (иначе родитель ждёт вечно)', () => {
    const msgs = issues((t) => {
      (t['stations'] as Array<any>).find((s: any) => s.id === 'B')!.out = [{ to: 'SINK', prob: 1 }];
    });
    expect(msgs.join(' ')).toContain('уходит мимо барьера');
  });

  it('ветвь, которой нет в сети, названа', () => {
    const msgs = issues((t) => { (t['forks'] as Array<any>)[0]!.branches = ['A', 'НЕТУ']; });
    expect(msgs.join(' ')).toContain('не узел сети');
  });

  it('одна ветвь дважды — ошибка (обе копии пошли бы в один узел)', () => {
    const msgs = issues((t) => { (t['forks'] as Array<any>)[0]!.branches = ['A', 'A']; });
    expect(msgs.join(' ')).toContain('указана дважды');
  });

  it('require больше числа ветвей — сборка не состоится никогда', () => {
    const msgs = issues((t) => { (t['joins'] as Array<any>)[0]!.require = 5; });
    expect(msgs.join(' ')).toContain('не состоится никогда');
  });

  it('Σprob барьера ≠ 1 названо вместе с его id', () => {
    const msgs = issues((t) => { (t['joins'] as Array<any>)[0]!.out = [{ to: 'SINK', prob: 0.5 }]; });
    expect(msgs.join(' ')).toContain('joins.J1.out');
  });
});
