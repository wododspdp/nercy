/**
 * СИНТЕТИЧЕСКИЕ СЦЕНЫ ПЕРЕНОСА (аудит 15.09, второй круг — по разбору оппонента).
 *
 * Первый замок (`sandbox-task-transfer.test.ts`) сверял только ПЕРЕПИСЬ узлов по
 * видам. Оппонент показал, что этого мало: десять мутаций переносчика пережили
 * весь набор — среди них `require → 1` у барьера (время цикла 3680 → 2.31) и
 * `maxAttempts → 1` (мёртвая очередь 79 → 1214). Перепись у таких сетей
 * одинакова, а системы разные.
 *
 * Второе: банк беден. Одна задача с дорогой, одна с барьером, одна с повторами,
 * ни одной с зарезервированным id. Замок, стоящий только на банке, слеп ровно
 * там, где ошибиться легче всего, — поэтому сцены здесь строятся руками.
 *
 * Оба пути сравниваются ЧИСЛАМИ прогона, а не структурой: расхождение физики
 * видно в метриках, даже когда перепись узлов совпадает.
 */
import { describe, it, expect } from 'vitest';
import { replicate, acrossReps, type NetworkCfg } from '@ops/core';
import { validateTask, type Task, type Config } from '@ops/tasks';
import { buildNetwork } from '@ops/solver';
import {
  taskToSandboxNet, toNetworkCfg, validateSandbox, removeStation, sourceRoute, SANDBOX_SINK, type SandboxNet,
} from './sandbox.js';

const OPTS = { seed: 42, R: 3, warmup: 1_000, horizon: 12_000 } as const;

/** Метрики прогона — то, по чему игрок судит систему. */
function metrics(cfg: NetworkCfg): { lead: number; p95: number; thr: number } {
  const reps = replicate(cfg, OPTS);
  return {
    lead: acrossReps(reps, (r) => r.leadMean).mean,
    p95: acrossReps(reps, (r) => r.leadP95).mean,
    thr: acrossReps(reps, (r) => r.throughput).mean,
  };
}

const cfgOf = (t: Task): Config => ({
  servers: Object.fromEntries(t.stations.map((s) => [s.id, s.servers.min])),
  buffer: Object.fromEntries(t.stations.filter((s) => s.buffer).map((s) => [s.id, s.buffer!.min])),
});

/** Заготовка валидной задачи: поля, которых требует DSL, но которые здесь не важны. */
function taskOf(patch: Partial<Task> & Pick<Task, 'stations' | 'source'>): Task {
  return {
    id: 'synth-1',
    tier: 1,
    title: 'Синтетическая сцена',
    domain: 'classic',
    narrative: 'Сцена собрана тестом, чтобы проверить перенос задачи на экран.',
    demand: { lambda: 0.5, cv: 1 },
    slo: { p95LeadTime: 50, passRate: 0.9, maxLossRate: 1 },
    budget: 10_000,
    principleTags: ['little'],
    ...patch,
  } as Task;
}

const station = (id: string, out: Task['stations'][number]['out'], servers = 2): Task['stations'][number] => ({
  id,
  serviceMean: 1,
  serviceCv: 1,
  servers: { min: servers, max: servers, costPerServer: 10 },
  out,
} as Task['stations'][number]);

/** Обе стороны моста на одной задаче. */
function bothWays(task: Task): { solver: NetworkCfg; screen: NetworkCfg } {
  const config = cfgOf(task);
  return { solver: buildNetwork(task, config), screen: toNetworkCfg(taskToSandboxNet(task, config)) };
}

describe('перенос: числа обеих сетей совпадают, а не только перепись узлов', () => {
  const scenes: Array<{ name: string; task: Task }> = [
    {
      name: 'две дороги подряд — плечо не теряется и не удваивается',
      task: taskOf({
        source: { id: 'SRC', route: 'ПРИЁМ' },
        stations: [station('ПРИЁМ', [{ to: 'ДОРОГА1', prob: 1 }]), station('ВЫДАЧА', [{ to: 'OUT', prob: 1 }])],
        transits: [
          { id: 'ДОРОГА1', meanTime: 4, cv: 1, out: [{ to: 'ДОРОГА2', prob: 1 }] },
          { id: 'ДОРОГА2', meanTime: 7, cv: 0.5, out: [{ to: 'ВЫДАЧА', prob: 1 }] },
        ],
      }),
    },
    {
      name: 'барьер «m из k»: require переносится (иначе сборка отпускает по первой ветви)',
      task: taskOf({
        source: { id: 'SRC', route: 'ПРИЁМ' },
        stations: [
          station('ПРИЁМ', [{ to: 'РАЗВИЛКА', prob: 1 }]),
          station('БЫСТРАЯ', [{ to: 'СБОРКА', prob: 1 }]),
          station('СРЕДНЯЯ', [{ to: 'СБОРКА', prob: 1 }]),
          station('МЕДЛЕННАЯ', [{ to: 'СБОРКА', prob: 1 }]),
        ],
        forks: [{ id: 'РАЗВИЛКА', branches: ['БЫСТРАЯ', 'СРЕДНЯЯ', 'МЕДЛЕННАЯ'] }],
        joins: [{ id: 'СБОРКА', require: 2, out: [{ to: 'OUT', prob: 1 }] }],
      }),
    },
    {
      name: 'повторы: число попыток и пауза переносятся (иначе потери считаются не те)',
      task: taskOf({
        source: { id: 'SRC', route: 'ПРИЁМ' },
        stations: [
          station('ПРИЁМ', [
            { to: 'ОБРАБОТКА', prob: 0.7 },
            { to: 'ПРИЁМ', prob: 0.3, retry: { maxAttempts: 3, backoffMean: 0.5, dlq: 'ВОЗВРАТ' } },
          ]),
          station('ОБРАБОТКА', [{ to: 'OUT', prob: 1 }]),
        ],
      }),
    },
    {
      name: 'разные вероятности на рёбрах: доли не перепутаны местами',
      task: taskOf({
        source: { id: 'SRC', route: 'ВХОД' },
        stations: [
          station('ВХОД', [{ to: 'ЛЕВАЯ', prob: 0.25 }, { to: 'ПРАВАЯ', prob: 0.75 }]),
          station('ЛЕВАЯ', [{ to: 'OUT', prob: 1 }], 1),
          station('ПРАВАЯ', [{ to: 'OUT', prob: 1 }], 3),
        ],
      }),
    },
  ];

  for (const { name, task } of scenes) {
    it(`${name}: сцена валидна по DSL`, () => {
      const v = validateTask(JSON.parse(JSON.stringify(task)) as unknown);
      expect(v.issues, `issues: ${JSON.stringify(v.issues)}`).toEqual([]);
    });

    it(`${name}: время цикла, p95 и пропускная способность совпадают`, () => {
      const { solver, screen } = bothWays(task);
      const a = metrics(solver);
      const b = metrics(screen);
      expect(b.lead).toBeCloseTo(a.lead, 9);
      expect(b.p95).toBeCloseTo(a.p95, 9);
      expect(b.thr).toBeCloseTo(a.thr, 9);
    });
  }
});

describe('перенос: зарезервированные id конструктора', () => {
  /*
   * В конструкторе заняты три имени: SRC, SINK и DLQ (sandbox.ts:22-25). Задача
   * вправе назвать станцию любым из них — `validateTask` это пропускает. Первый
   * круг правки переименовывал только SRC и SINK, а DLQ забыл: станция «DLQ» с
   * повторами давала В ОДНОЙ сети два узла с этим id (станция и мёртвая
   * очередь), и движок падал. Раньше поломка была недостижима лишь потому, что
   * повторы не переносились вовсе, — то есть её внесла сама починка.
   */
  const withDlqStation = taskOf({
    id: 'synth-dlq',
    source: { id: 'SRC', route: 'ПРИЁМ' },
    stations: [
      station('ПРИЁМ', [
        { to: 'DLQ', prob: 0.6 },
        { to: 'ПРИЁМ', prob: 0.4, retry: { maxAttempts: 2, backoffMean: 0, dlq: 'ПОТЕРИ' } },
      ]),
      station('DLQ', [{ to: 'OUT', prob: 1 }]),
    ],
  });

  it('сцена валидна по DSL (станция с именем DLQ законна)', () => {
    const v = validateTask(JSON.parse(JSON.stringify(withDlqStation)) as unknown);
    expect(v.issues, `issues: ${JSON.stringify(v.issues)}`).toEqual([]);
  });

  it('🔴 станция с именем DLQ и повторы в одной задаче не роняют конструктор', () => {
    const net = taskToSandboxNet(withDlqStation, cfgOf(withDlqStation));
    const ids = toNetworkCfg(net).nodes.map((n) => n.id);
    expect(new Set(ids).size, `дубли id: ${ids.join(', ')}`).toBe(ids.length);
    expect(() => metrics(toNetworkCfg(net))).not.toThrow();
  });

  it('переименованная станция подписана «из задачи» — иначе имя на схеме необъяснимо', () => {
    const net = taskToSandboxNet(withDlqStation, cfgOf(withDlqStation));
    const renamed = net.stations.find((s) => s.id !== 'ПРИЁМ')!;
    expect(renamed.id).not.toBe('DLQ');
    expect(renamed.label ?? '').toContain('из задачи');
  });
});

describe('перенос: повторы кладутся только туда, где движок их исполняет', () => {
  /*
   * Движок исполняет политику повторов ТОЛЬКО на рёбрах станций: на выходе
   * дороги и барьера `toNetworkCfg` её не передаёт, а `validateSandbox` прямо
   * называет ошибкой. Первый круг правки клал поле на все рёбра подряд — сеть
   * выглядела собранной с повторами, считалась без них, и экран показывал
   * правдоподобные, но чужие числа (найдено независимым ревью).
   */
  const retryOnJoin = taskOf({
    id: 'synth-retry-join',
    source: { id: 'SRC', route: 'ПРИЁМ' },
    stations: [
      station('ПРИЁМ', [{ to: 'РАЗВИЛКА', prob: 1 }]),
      station('ЛЕВАЯ', [{ to: 'СБОРКА', prob: 1 }]),
      station('ПРАВАЯ', [{ to: 'СБОРКА', prob: 1 }]),
    ],
    forks: [{ id: 'РАЗВИЛКА', branches: ['ЛЕВАЯ', 'ПРАВАЯ'] }],
    joins: [{ id: 'СБОРКА', out: [{ to: 'OUT', prob: 1, retry: { maxAttempts: 3, backoffMean: 0, dlq: 'ПОТЕРИ' } }] }],
  });

  it('повторы на выходе барьера не переносятся — и конструктор не объявляет сеть сломанной', () => {
    const net = taskToSandboxNet(retryOnJoin, cfgOf(retryOnJoin));
    expect(net.joins![0]!.out[0]!.retry, 'retry на ребре барьера').toBeUndefined();
    const errors = validateSandbox(net).filter((i) => i.severity === 'error');
    expect(errors.map((e) => e.text), 'конструктор не должен ругаться на собранную им же сеть').toEqual([]);
  });

  it('повторы на рёбрах станций переносятся полностью: попытки и пауза', () => {
    const t = taskOf({
      id: 'synth-retry-station',
      source: { id: 'SRC', route: 'ПРИЁМ' },
      stations: [
        station('ПРИЁМ', [
          { to: 'ОБРАБОТКА', prob: 0.6 },
          { to: 'ПРИЁМ', prob: 0.4, retry: { maxAttempts: 4, backoffMean: 1.5, dlq: 'ПОТЕРИ' } },
        ]),
        station('ОБРАБОТКА', [{ to: 'OUT', prob: 1 }]),
      ],
    });
    const net = taskToSandboxNet(t, cfgOf(t));
    const e = net.stations[0]!.out.find((x) => x.retry)!;
    expect(e.retry!.maxAttempts, 'число попыток').toBe(4);
    expect(e.retry!.backoff, 'пауза перед попыткой').toEqual({ kind: 'const', delay: 1.5 });
  });

  it('повторы на ПЕРВОМ ребре станции тоже переносятся (ловушка .map(fn) с индексом)', () => {
    // `out.map(edgeOf)` передал бы индекс вторым аргументом: у ребра №0 он равен 0,
    // то есть «повторы запрещены» — и первое ребро молча теряло бы политику
    const t = taskOf({
      id: 'synth-retry-first-edge',
      source: { id: 'SRC', route: 'ПРИЁМ' },
      stations: [
        station('ПРИЁМ', [
          { to: 'ПРИЁМ', prob: 0.4, retry: { maxAttempts: 2, backoffMean: 0, dlq: 'ПОТЕРИ' } },
          { to: 'ОБРАБОТКА', prob: 0.6 },
        ]),
        station('ОБРАБОТКА', [{ to: 'OUT', prob: 1 }]),
      ],
    });
    const net = taskToSandboxNet(t, cfgOf(t));
    expect(net.stations[0]!.out[0]!.retry?.maxAttempts, 'политика на ребре №0').toBe(2);
  });
});

describe('конструктор: удаление станции не снимает повторы молча', () => {
  /*
   * `removeStation` склеивает рёбра «в удаляемую» с её выходами и пересобирал их
   * как {to, prob, classes} — политика повторов исчезала. Доля потерь на экране
   * падала без единой правки игрока: он удалил станцию, а изменилась надёжность
   * маршрута (найдено независимым ревью).
   */
  it('политика повторов наследуется склеенным ребром', () => {
    const net: SandboxNet = {
      source: { lambda: 0.5, cv: 1, route: 'A' },
      stations: [
        { id: 'A', serviceMean: 1, serviceCv: 1, servers: 1,
          out: [{ to: 'B', prob: 1, retry: { maxAttempts: 3, backoff: { kind: 'const', delay: 0.5 } } }] },
        { id: 'B', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'C', prob: 1 }] },
        { id: 'C', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] },
      ],
    };
    const after = removeStation(net, 'B');
    const edge = after.stations.find((s) => s.id === 'A')!.out[0]!;
    expect(edge.to, 'ребро переклеено на C').toBe('C');
    expect(edge.retry?.maxAttempts, 'попытки сохранены').toBe(3);
    expect(edge.retry?.backoff, 'пауза сохранена').toEqual({ kind: 'const', delay: 0.5 });
  });
});

describe('ИЗВЕСТНОЕ ОГРАНИЧЕНИЕ: переименование узла сдвигает случайность', () => {
  /*
   * Поток псевдослучайных чисел привязан к ИМЕНИ узла (`sim.ts`: сид считается
   * от id). Значит переименование, которое конструктор вынужден делать для
   * зарезервированных имён, меняет конкретные значения при том же сиде: сети
   * остаются одной и той же СИСТЕМОЙ, но не дают побитово одинаковых чисел.
   *
   * Это ограничение, а не дефект переноса, — но молчать о нём нельзя: замок
   * эквивалентности сравнивает числа, и на такой задаче он обязан ослабнуть
   * осознанно, а не «случайно пройти». Тест фиксирует и сам факт расхождения,
   * и его порядок: расходится ШУМ ОДНОЙ СИСТЕМЫ, а не физика.
   *
   * В банке таких задач нет; если появятся — этот тест объяснит, почему экран и
   * сдача показывают чуть разные числа, вместо того чтобы искать поломку.
   */
  const withReservedId = taskOf({
    id: 'synth-reserved',
    source: { id: 'SRC', route: 'ПРИЁМ' },
    stations: [station('ПРИЁМ', [{ to: 'SINK', prob: 1 }]), station('SINK', [{ to: 'OUT', prob: 1 }])],
  });

  it('сцена валидна по DSL (станция с именем SINK законна)', () => {
    const v = validateTask(JSON.parse(JSON.stringify(withReservedId)) as unknown);
    expect(v.issues, `issues: ${JSON.stringify(v.issues)}`).toEqual([]);
  });

  it('переименование происходит и подписано', () => {
    const net = taskToSandboxNet(withReservedId, cfgOf(withReservedId));
    const renamed = net.stations.find((s) => s.id.startsWith('SINK_'));
    expect(renamed, 'станция SINK переименована').toBeDefined();
    expect(renamed!.label ?? '').toContain('из задачи');
  });

  it('числа расходятся как ШУМ, а не как другая физика: пропускная способность совпадает, время цикла — в пределах 20 %', () => {
    const { solver, screen } = bothWays(withReservedId);
    const a = metrics(solver);
    const b = metrics(screen);
    // поток на входе один и тот же — расхождения по пропускной способности быть не должно
    expect(b.thr).toBeCloseTo(a.thr, 2);
    // а время цикла гуляет: другой поток случайных чисел на переименованном узле
    const rel = Math.abs(b.lead - a.lead) / a.lead;
    expect(rel, `lead solver=${a.lead.toFixed(4)} screen=${b.lead.toFixed(4)}`).toBeLessThan(0.2);
  });
});

/** Ошибки конструктора на собранной переносом сети. */
const errorsOfNet = (net: SandboxNet): string[] =>
  validateSandbox(net).filter((i) => i.severity === 'error').map((i) => i.text);

/**
 * ЗАПРЕТНЫЕ ИМЕНА JS — ВТОРОЙ, ЗАБЫТЫЙ НАБОР (независимое ревью 15.09).
 *
 * Переименование чинило только SRC/SINK/DLQ, а конструктор запрещает ещё 16
 * служебных имён объекта (`FORBIDDEN_IDS`). `validateTask` их пропускает, и
 * задачи пишет LLM — значит вход достижим без единой правки руками.
 *
 * ЗАМЕР НА ЧИСТОМ КОДЕ (до починки): задача со станцией «constructor» давала
 * `validateTask` issues = [], `taskToSandboxNet` оставлял id как есть, а
 * `validateSandbox` отвечал «id «constructor» запрещён (служебное имя
 * JS-объекта ломает хранилища)». Задача открывалась и запиралась насмерть:
 * прогон заблокирован, а править нечего — имя пришло из задачи.
 */
describe('перенос: служебные имена JS переименовываются наравне с резервом сети', () => {
  const FORBIDDEN_SAMPLE = ['constructor', '__proto__', 'prototype', 'toString', 'hasOwnProperty', 'valueOf'];

  const withForbiddenStation = (bad: string): Task => taskOf({
    id: 'synth-forbidden',
    source: { id: 'SRC', route: 'ПРИЁМ' },
    stations: [station('ПРИЁМ', [{ to: bad, prob: 1 }]), station(bad, [{ to: 'OUT', prob: 1 }])],
  });

  for (const bad of FORBIDDEN_SAMPLE) {
    it(`сцена со станцией «${bad}» валидна по DSL — значит такую задачу LLM вправе прислать`, () => {
      const v = validateTask(JSON.parse(JSON.stringify(withForbiddenStation(bad))) as unknown);
      expect(v.issues, `issues: ${JSON.stringify(v.issues)}`).toEqual([]);
    });

    it(`🔴 станция «${bad}» не запирает задачу: имя переименовано, конструктор молчит`, () => {
      const task = withForbiddenStation(bad);
      const net = taskToSandboxNet(task, cfgOf(task));
      expect(net.stations.map((s) => s.id), 'служебное имя не должно доехать до сети').toEqual(['ПРИЁМ', `${bad}_1`]);
      expect(errorsOfNet(net), 'вечный тупик «id запрещён»').toEqual([]);
      // ребро соседа переписано на новое имя, а не потеряно в стоке
      expect(net.stations[0]!.out).toEqual([{ to: `${bad}_1`, prob: 1 }]);
      // подпись обязана объяснить человеку, откуда взялось незнакомое имя
      expect(net.stations[1]!.label ?? '').toContain('из задачи');
      // и сеть обязана считаться, а не падать исключением движка
      expect(() => metrics(toNetworkCfg(net))).not.toThrow();
    });
  }
});

/**
 * ЧЕТЫРЕ МУТАЦИИ ПЕРЕИМЕНОВАНИЯ, ПЕРЕЖИВШИЕ ВЕСЬ НАБОР (независимое ревью 15.09).
 *
 * Переименование зарезервированного имени — четыре отдельных решения, и три из
 * них не стерёг никто: контрольный прогон показал, что мутации
 * «снять конъюнкт `id !== SANDBOX_SRC`», «убрать поиск свободного суффикса
 * (`while`)» и «`branches: f.branches.map(mapId)` → `[...f.branches]`»
 * оставляли ВЕСЬ набор зелёным (221 файл, 4544 теста, exit 0).
 *
 * Причина у всех одна: в банке CURATED нет задач с зарезервированными именами,
 * а синтетические сцены были только для SINK и DLQ у СТАНЦИИ. Ниже — по сцене
 * на каждое решение, и каждая названа тем, что стережёт.
 */
describe('перенос: каждое решение переименования стережётся своей сценой', () => {
  /** Плоский список id узлов сети движка — на нём видно дубли. */
  const nodeIds = (net: SandboxNet): string[] => toNetworkCfg(net).nodes.map((n) => n.id);

  /*
   * СЦЕНА 1 — станция с именем SRC. Источник в конструкторе всегда зовётся
   * SANDBOX_SRC, поэтому станция «SRC» из задачи обязана переименоваться, иначе
   * в сети движка окажутся ДВА узла «SRC»: источник и станция. Задача вправе
   * так назвать станцию — id источника задачи свой («ИСТОЧНИК»).
   */
  const withSrcStation = taskOf({
    id: 'synth-src-station',
    source: { id: 'ИСТОЧНИК', route: 'SRC' },
    stations: [station('SRC', [{ to: 'ВЫДАЧА', prob: 1 }]), station('ВЫДАЧА', [{ to: 'OUT', prob: 1 }])],
  });

  it('сцена «станция SRC» валидна по DSL', () => {
    const v = validateTask(JSON.parse(JSON.stringify(withSrcStation)) as unknown);
    expect(v.issues, `issues: ${JSON.stringify(v.issues)}`).toEqual([]);
  });

  it('🔴 станция с именем SRC переименована — иначе источник и станция дают один id', () => {
    const net = taskToSandboxNet(withSrcStation, cfgOf(withSrcStation));
    expect(net.stations.map((s) => s.id), 'имя источника не должно достаться станции').toEqual(['SRC_1', 'ВЫДАЧА']);
    expect(sourceRoute(net), 'вход источника переписан на новое имя').toBe('SRC_1');
    const ids = nodeIds(net);
    expect(new Set(ids).size, `дубли id: ${ids.join(', ')}`).toBe(ids.length);
    expect(errorsOfNet(net)).toEqual([]);
  });

  /*
   * СЦЕНА 2 — станции SINK и SINK_1 в одной задаче. Первое свободное имя для
   * «SINK» — уже НЕ «SINK_1»: его занимает другая станция. Без поиска
   * свободного суффикса переименование само создаёт дубль.
   */
  const withSinkCollision = taskOf({
    id: 'synth-sink-collision',
    source: { id: 'SRC', route: 'ПРИЁМ' },
    stations: [
      station('ПРИЁМ', [{ to: 'SINK', prob: 1 }]),
      station('SINK', [{ to: 'SINK_1', prob: 1 }]),
      station('SINK_1', [{ to: 'OUT', prob: 1 }]),
    ],
  });

  it('сцена «SINK и SINK_1» валидна по DSL', () => {
    const v = validateTask(JSON.parse(JSON.stringify(withSinkCollision)) as unknown);
    expect(v.issues, `issues: ${JSON.stringify(v.issues)}`).toEqual([]);
  });

  it('🔴 новое имя ищется свободным: SINK рядом с SINK_1 становится SINK_2, а не дублем', () => {
    const net = taskToSandboxNet(withSinkCollision, cfgOf(withSinkCollision));
    expect(net.stations.map((s) => s.id)).toEqual(['ПРИЁМ', 'SINK_2', 'SINK_1']);
    const ids = nodeIds(net);
    expect(new Set(ids).size, `дубли id: ${ids.join(', ')}`).toBe(ids.length);
    expect(errorsOfNet(net)).toEqual([]);
    // ребро соседа ведёт на НОВОЕ имя, а не на чужую станцию SINK_1
    expect(net.stations[0]!.out).toEqual([{ to: 'SINK_2', prob: 1 }]);
  });

  /*
   * СЦЕНА 3 — ветвь расщепителя на переименованной станции. Ветви — отдельный
   * список ССЫЛОК, а не рёбра: их переписывают отдельной строкой, и забыть её
   * значит оставить расщепитель указывающим на исчезнувшее имя (в сети движка
   * это имя занято стоком — заявка ушла бы из системы вместо ветви).
   */
  const forkBranchReserved = taskOf({
    id: 'synth-fork-branch-reserved',
    source: { id: 'SRC', route: 'ПРИЁМ' },
    stations: [
      station('ПРИЁМ', [{ to: 'РАЗВИЛКА', prob: 1 }]),
      station('SINK', [{ to: 'СБОРКА', prob: 1 }]),
      station('ПРАВАЯ', [{ to: 'СБОРКА', prob: 1 }]),
    ],
    forks: [{ id: 'РАЗВИЛКА', branches: ['SINK', 'ПРАВАЯ'] }],
    joins: [{ id: 'СБОРКА', out: [{ to: 'OUT', prob: 1 }] }],
  });

  it('сцена «ветвь на станции SINK» валидна по DSL', () => {
    const v = validateTask(JSON.parse(JSON.stringify(forkBranchReserved)) as unknown);
    expect(v.issues, `issues: ${JSON.stringify(v.issues)}`).toEqual([]);
  });

  it('🔴 ветви расщепителя переписываются вместе со станцией, а не остаются на старом имени', () => {
    const net = taskToSandboxNet(forkBranchReserved, cfgOf(forkBranchReserved));
    expect(net.forks![0]!.branches, 'ветвь обязана указывать на переименованную станцию').toEqual(['SINK_1', 'ПРАВАЯ']);
    const stationSet = new Set(net.stations.map((s) => s.id));
    for (const b of net.forks![0]!.branches) {
      expect(stationSet.has(b), `ветвь «${b}» не станция сети`).toBe(true);
    }
    expect(errorsOfNet(net)).toEqual([]);
  });

  /*
   * СЦЕНА 4 — ДОРОГА с зарезервированным именем. Набор «известных» целей —
   * общий и для переименования, и для распознавания стока. Сузить его до
   * станций значит сразу две поломки: дорога «SINK» не переименуется (дубль с
   * узлом-стоком), а ребро в неё переклеится в сток — заявка выйдет из системы
   * на въезде.
   */
  const transitReserved = taskOf({
    id: 'synth-transit-reserved',
    source: { id: 'SRC', route: 'ПРИЁМ' },
    stations: [station('ПРИЁМ', [{ to: 'SINK', prob: 1 }]), station('ВЫДАЧА', [{ to: 'OUT', prob: 1 }])],
    transits: [{ id: 'SINK', meanTime: 3, cv: 1, out: [{ to: 'ВЫДАЧА', prob: 1 }] }],
  });

  it('сцена «дорога SINK» валидна по DSL', () => {
    const v = validateTask(JSON.parse(JSON.stringify(transitReserved)) as unknown);
    expect(v.issues, `issues: ${JSON.stringify(v.issues)}`).toEqual([]);
  });

  it('🔴 дорога с зарезервированным именем переименована, и ребро в неё не ушло в сток', () => {
    const net = taskToSandboxNet(transitReserved, cfgOf(transitReserved));
    expect(net.transits![0]!.id, 'дорога обязана переименоваться наравне со станцией').toBe('SINK_1');
    expect(net.stations[0]!.out, 'ребро ведёт в дорогу, а не в сток').toEqual([{ to: 'SINK_1', prob: 1 }]);
    const ids = nodeIds(net);
    expect(new Set(ids).size, `дубли id: ${ids.join(', ')}`).toBe(ids.length);
    expect(errorsOfNet(net)).toEqual([]);
  });
});
