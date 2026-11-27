/**
 * Ф54-rt — ПОВТОР И МЁРТВАЯ ОЧЕРЕДЬ В УЧЕБНОЙ ЗАДАЧЕ.
 *
 * Физика есть с Ф29, эталон — в `@ops/analytic/retry`, учебных задач было НОЛЬ.
 *
 * Что стережётся. Потеря обязана быть ВИДИМОЙ: единица, исчерпавшая попытки,
 * уходит в отдельный узел и считается отдельно. Если DLQ не построить, такие
 * единицы уйдут в общий сток и зачтутся как благополучно обслуженные — потеря,
 * неотличимая от успеха. Это ровно тот вид вранья, ради которого DLQ и
 * существует, и увидеть его можно только счётчиком, а не «прогон не упал».
 */
import { describe, it, expect } from 'vitest';
import { simulate } from '@ops/core';
import { dlqShare } from '@ops/analytic';
import { TaskDSL, validateTask, type Task } from '@ops/tasks';
import { buildNetwork, fullConfig } from './build-network.js';

const RUN = { seed: 5150, warmup: 2000, horizon: 42000 };

/**
 * Приём → ДОСТАВКА (петля повторов) → сток; исчерпавшие попытки → БРАК.
 *
 * Петля `ДОСТАВКА → ДОСТАВКА` — это и есть «попытка не удалась, пробуем снова»:
 * доля `pFail` возвращается на тот же узел, и на ребре стоит политика повторов.
 */
function retryRaw(maxAttempts = 3, pFail = 0.3): Record<string, unknown> {
  return {
    id: 't-retry',
    tier: 1,
    title: 'Недоставка и повторы',
    domain: 'classic',
    narrative: 'Часть попыток не удаётся, повторяем, потом возвращаем.',
    source: { id: 'SRC', route: 'ПРИЁМ' },
    stations: [
      {
        id: 'ПРИЁМ',
        serviceMean: 1,
        serviceCv: 1,
        out: [{ to: 'ДОСТАВКА', prob: 1 }],
        servers: { min: 2, max: 4, costPerServer: 10 },
      },
      {
        id: 'ДОСТАВКА',
        serviceMean: 1,
        serviceCv: 1,
        out: [
          { to: 'SINK', prob: 1 - pFail },
          { to: 'ДОСТАВКА', prob: pFail, retry: { maxAttempts, backoffMean: 0.5, dlq: 'БРАК' } },
        ],
        servers: { min: 3, max: 6, costPerServer: 10 },
      },
    ],
    demand: { lambda: 0.8, cv: 1 },
    slo: { p95LeadTime: 30 },
    budget: 200,
    principleTags: ['little'],
  };
}

const task = (maxAttempts?: number, pFail?: number): Task =>
  TaskDSL.parse(retryRaw(maxAttempts, pFail)) as Task;

describe('Ф54-rt: мёртвая очередь строится и СЧИТАЕТСЯ отдельно', () => {
  it('узел БРАК появляется в сети как dlq, а не как обычный сток', () => {
    const net = buildNetwork(task(), fullConfig(task()));
    const node = net.nodes.find((n) => n.id === 'БРАК')!;
    expect(node.kind).toBe('dlq');
  });

  it('доля возвратов сходится с ЭТАЛОННОЙ формулой, а не «больше нуля»', () => {
    /*
     * Основание ВНЕШНЕЕ по отношению к движку: `dlqShare(p, m) = p^m` из
     * `@ops/analytic/retry`, проверенной против источника. Замок сверяет замер с
     * ней, а не с числом, подогнанным под текущий прогон: «больше нуля» прошло
     * бы и при повторе, срабатывающем на КАЖДОМ проходе, то есть при физике,
     * которой человек не задавал.
     *
     * ⚠ Доля считается от числа ВОШЕДШИХ в узел заявок, поэтому знаменатель —
     * departures + dlqCount, а не λ·окно: часть заявок на момент отсечки ещё в
     * системе, и деление на λ·окно занижало бы долю на величину незавершёнки.
     */
    const r = simulate(buildNetwork(task(), fullConfig(task())), RUN);
    const прошли = r.departures + r.dlqCount;
    const доля = r.dlqCount / прошли;
    /*
     * ⚠ ЧИСЛО ПОПЫТОК НА ЕДИНИЦУ БОЛЬШЕ, чем `maxAttempts`: первичная обработка
     * ребро НЕ проходит, поэтому `maxAttempts: 3` даёт 4 попытки. Замер это
     * подтверждает числом: доля 0.008172 против p⁴ = 0.0081 (расхождение 0.9 %),
     * тогда как p³ = 0.027 — мимо втрое. Тот, кто прочтёт «3 попытки» буквально,
     * ошибётся ровно на порядок доли потерь.
     */
    const эталон = dlqShare(0.3, 3 + 1);
    expect(прошли).toBeGreaterThan(20_000); // сцена не вырождена
    expect(доля).toBeGreaterThan(эталон * 0.85);
    expect(доля).toBeLessThan(эталон * 1.15);
    /*
     * 🔴 Строка «и НЕ сходится с наивным прочтением» УБРАНА: второе независимое
     * ревью доказало арифметикой, что она тождественно истинна при выполненных
     * ассертах выше (коридор доли [0.006885, 0.009315], минимум расстояния до
     * 0.027 равен 0.017685 > порога 0.0081). Ассерт, который не может упасть,
     * создаёт видимость проверки — различают эти два смысла строки ВЫШЕ.
     */
  });

  it('БОЛЬШЕ попыток — меньше возвратов (рычаг действует в нужную сторону)', () => {
    // сцена отличается ровно ОДНИМ параметром: числом попыток
    const мало = simulate(buildNetwork(task(1), fullConfig(task(1))), RUN);
    const много = simulate(buildNetwork(task(5), fullConfig(task(5))), RUN);
    const d1 = мало.dlqCount;
    const d5 = много.dlqCount;
    expect(d1).toBeGreaterThan(d5 * 3);
  });

  it('пауза перед повтором УДЛИНЯЕТ время цикла — она не декоративна', () => {
    /*
     * Найдено МУТАЦИЕЙ «пауза backoff не переносится»: она пережила первый
     * набор — ни одна сцена не смотрела на время. Пауза 0.5 перед каждой
     * повторной попыткой обязана быть видна во времени прохода: заявка,
     * попавшая в петлю, ждёт её вне обслуживания.
     *
     * Сцены отличаются РОВНО одним параметром — величиной паузы.
     */
    const raw0 = retryRaw();
    (raw0['stations'] as Array<any>)[1]!.out[1]!.retry.backoffMean = 0;
    const t0 = TaskDSL.parse(raw0) as Task;
    const raw5 = retryRaw();
    (raw5['stations'] as Array<any>)[1]!.out[1]!.retry.backoffMean = 5;
    const t5 = TaskDSL.parse(raw5) as Task;

    const без = simulate(buildNetwork(t0, fullConfig(t0)), RUN);
    const с = simulate(buildNetwork(t5, fullConfig(t5)), RUN);
    /*
     * 🔴 Проверяется ВЕЛИЧИНА, а не знак. Прежнее «больше в 1.2 раза» при
     * фактическом отношении 1.77 терпело любое искажение паузы (второе ревью
     * провело мутации ×3 и ×0.4, а также «паузу < 1 выбросить» — все выжили).
     *
     * Внешнее основание: при доле неудач 0.3 и трёх проходах среднее число
     * пауз на заявку = p + p² + p³ ≈ 0.39, значит пауза 5 добавляет ≈1.95 к
     * среднему времени цикла. Допуск ±40 % — на разброс прогона, но он ВТРОЕ
     * уже, чем расстояние до соседних гипотез (пауза ×3 дала бы +5.9).
     */
    const ожидаемыйПрирост = 5 * (0.3 + 0.09 + 0.027);
    const прирост = с.leadMean - без.leadMean;
    expect(прирост).toBeGreaterThan(ожидаемыйПрирост * 0.6);
    expect(прирост).toBeLessThan(ожидаемыйПрирост * 1.4);
    // и это не «стало хуже вообще»: доля потерь от паузы не зависит
    expect(с.dlqCount).toBeGreaterThan(без.dlqCount * 0.7);
    expect(с.dlqCount).toBeLessThan(без.dlqCount * 1.4);
  });

  it('прирост времени ПРОПОРЦИОНАЛЕН паузе — в том числе для пауз меньше 1', () => {
    /*
     * 🔴 Найдено вторым независимым ревью: мутация «паузу < 1 выбрасывать»
     * (`backoffMean > 0` → `> 1`) пережила весь набор — ни одна сцена не
     * использовала маленькую паузу там, где её эффект проверяется.
     *
     * Замок сравнивает ТРИ сцены, отличающиеся только паузой, и проверяет
     * ОТНОШЕНИЕ приростов: 4 / 0.8 = 5. Выброшенная маленькая пауза даёт
     * прирост ≈ 0 и отношение улетает — замок краснеет.
     */
    const с = (b: number): number => {
      const raw = retryRaw();
      (raw['stations'] as Array<any>)[1]!.out[1]!.retry.backoffMean = b;
      const t = TaskDSL.parse(raw) as Task;
      return simulate(buildNetwork(t, fullConfig(t)), RUN).leadMean;
    };
    const база = с(0);
    const малая = с(0.8) - база;
    const большая = с(4) - база;
    expect(малая).toBeGreaterThan(0.1); // маленькая пауза РАБОТАЕТ, а не выбрасывается
    const отношение = большая / малая;
    expect(отношение).toBeGreaterThan(3.5);
    expect(отношение).toBeLessThan(7);
  });

  it('🔴 повторы на выходе ДОРОГИ ОТКЛОНЯЮТСЯ: движок их не исполняет', () => {
    /*
     * Найдено МУТАЦИЕЙ («валидация: повторы дорог не проверяются») и подтверждено
     * ЗАМЕРОМ: движок обрабатывает повторы на рёбрах станций, а выход дороги —
     * нет, заявка просто едет дальше. Прогон дал dlqCount = 0 при политике,
     * которая должна была отправить в возврат ~9 % потока.
     *
     * Принять такое поле молча значило бы показать человеку «надёжность
     * настроена» там, где её нет. Поэтому отказ ДО прогона.
     */
    const raw = retryRaw();
    (raw['stations'] as Array<any>)[1]!.out = [{ to: 'ПУТЬ', prob: 1 }];
    raw['transits'] = [{
      id: 'ПУТЬ',
      meanTime: 2,
      cv: 0.5,
      out: [
        { to: 'SINK', prob: 0.7 },
        { to: 'ПУТЬ', prob: 0.3, retry: { maxAttempts: 2, backoffMean: 0, dlq: 'БРАК' } },
      ],
    }];
    expect(validateTask(raw).issues.map((i) => i.message).join(' '))
      .toContain('повторы на выходе дороги не поддержаны движком');

    // и это не «дороги вообще запрещены»: без политики та же сеть законна
    const ok = JSON.parse(JSON.stringify(raw)) as Record<string, any>;
    delete ok['transits'][0].out[1].retry;
    ok['transits'][0].out = [{ to: 'SINK', prob: 1 }];
    expect(validateTask(ok).issues).toEqual([]);
  });

  it('повторы НЕ бесплатны: заявки, ушедшие в возврат, не считаются обслуженными', () => {
    /*
     * Главный учебный смысл: пропускная способность системы с потерями меньше λ
     * ровно на долю потерь. Если бы DLQ был обычным стоком, throughput сошёлся
     * бы с λ и «надёжность» выглядела бы бесплатной.
     */
    const r = simulate(buildNetwork(task(), fullConfig(task())), RUN);
    const dlq = r.dlqCount;
    const окно = RUN.horizon - RUN.warmup;
    expect(r.throughput).toBeLessThan(0.8);
    // и потерянное сходится с недобором пропускной способности
    expect((0.8 - r.throughput) * окно).toBeGreaterThan(dlq * 0.5);
  });
});

describe('Ф54-rt: ошибки повторов называются ДО прогона', () => {
  const issues = (patch: (t: Record<string, any>) => void): string[] => {
    const raw = retryRaw();
    patch(raw);
    return validateTask(raw).issues.map((i) => `${i.path}: ${i.message}`);
  };

  it('исправная задача с повторами ошибок НЕ даёт', () => {
    expect(validateTask(retryRaw()).issues).toEqual([]);
  });

  it('dlq, совпавшая со станцией, — ошибка (два узла с одним именем)', () => {
    const msgs = issues((t) => {
      (t['stations'] as Array<any>)[1]!.out[1]!.retry.dlq = 'ПРИЁМ';
    });
    expect(msgs.join(' ')).toContain('уже узел сети');
  });

  it('dlq, совпавшая с целью ребра, — ошибка (потеря = успех)', () => {
    const msgs = issues((t) => {
      (t['stations'] as Array<any>)[1]!.out[1]!.retry.dlq = 'ДОСТАВКА';
    });
    expect(msgs.join(' ')).toContain('уже узел сети');
  });

  it('dlq, используемая ещё и как обычный выход, — ошибка (потери смешались бы с успехом)', () => {
    const msgs = issues((t) => {
      (t['stations'] as Array<any>)[0]!.out = [{ to: 'ДОСТАВКА', prob: 0.9 }, { to: 'БРАК', prob: 0.1 }];
    });
    expect(msgs.join(' ')).toContain('потери смешались бы с успехом');
  });

  it('нулевое число попыток не проходит схему', () => {
    const raw = retryRaw();
    (raw['stations'] as Array<any>)[1]!.out[1]!.retry.maxAttempts = 0;
    expect(TaskDSL.safeParse(raw).success).toBe(false);
  });
});
