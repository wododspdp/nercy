/**
 * SYNTHETIC TRANSFER SCENES.
 *
 * The first lock (`sandbox-task-transfer.test.ts`) compared only the CENSUS of nodes by
 * kind. That is not enough: ten mutations of the transfer code survived
 * the whole suite — among them `require → 1` at a barrier (cycle time 3680 → 2.31) and
 * `maxAttempts → 1` (dead-letter queue 79 → 1214). Such networks have the same
 * census but are different systems.
 *
 * Second: the bank is poor. One task with a road, one with a barrier, one with retries,
 * none with a reserved id. A lock standing only on the bank is blind exactly
 * where mistakes are easiest — so the scenes here are built by hand.
 *
 * Both paths are compared by run NUMBERS, not by structure: a divergence in physics
 * shows in the metrics even when the node census matches.
 */
import { describe, it, expect } from 'vitest';
import { replicate, acrossReps, type NetworkCfg } from '@ops/core';
import { validateTask, type Task, type Config } from '@ops/tasks';
import { buildNetwork } from '@ops/solver';
import {
  taskToSandboxNet, toNetworkCfg, validateSandbox, removeStation, sourceRoute, SANDBOX_SINK, type SandboxNet,
} from './sandbox.js';

const OPTS = { seed: 42, R: 3, warmup: 1_000, horizon: 12_000 } as const;

/** Run metrics — what the player judges the system by. */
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

/** A valid task stub: fields the DSL requires but that do not matter here. */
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

/** Both sides of the bridge on one task. */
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
   * The builder reserves three names: SRC, SINK and DLQ (sandbox.ts). A task
   * may name a station any of them — `validateTask` lets it through. The first
   * version of the fix renamed only SRC and SINK and forgot DLQ: a station "DLQ" with
   * retries gave two nodes with this id IN ONE network (the station and the dead-letter
   * queue), and the engine crashed. The breakage used to be unreachable only because
   * retries were not transferred at all — i.e. the fix itself introduced it.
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
   * The engine executes a retry policy ONLY on station edges: on the output
   * of a road or a barrier `toNetworkCfg` does not pass it, and `validateSandbox` explicitly
   * calls it an error. The first version of the fix put the field on all edges — the network
   * looked assembled with retries, was computed without them, and the screen showed
   * plausible but foreign numbers.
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
    // `out.map(edgeOf)` would pass the index as the second argument: for edge #0 it equals 0,
    // i.e. "retries forbidden" — and the first edge would silently lose its policy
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
   * `removeStation` merges edges "into the removed one" with its outputs and used to rebuild them
   * as {to, prob, classes} — the retry policy vanished. The loss share on screen
   * dropped without a single edit by the player: they removed a station, and the reliability
   * of the route changed.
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
   * The pseudo-random stream is tied to the node's NAME (`sim.ts`: the seed is derived
   * from the id). So a rename the builder is forced to make for
   * reserved names changes the specific values at the same seed: the networks
   * remain one and the same SYSTEM but do not give bitwise identical numbers.
   *
   * This is a limitation, not a transfer defect — but it must not be passed over in silence: the equivalence
   * lock compares numbers, and on such a task it must weaken
   * deliberately rather than "pass by chance". The test pins both the fact of the divergence
   * and its order: what diverges is the NOISE OF ONE SYSTEM, not the physics.
   *
   * The bank has no such tasks; if they appear, this test explains why the screen and
   * the submission show slightly different numbers, instead of a hunt for a breakage.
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
    // the input flow is the same — there must be no divergence in throughput
    expect(b.thr).toBeCloseTo(a.thr, 2);
    // while the cycle time wanders: another random stream on the renamed node
    const rel = Math.abs(b.lead - a.lead) / a.lead;
    expect(rel, `lead solver=${a.lead.toFixed(4)} screen=${b.lead.toFixed(4)}`).toBeLessThan(0.2);
  });
});

/** Builder errors on a network assembled by the transfer. */
const errorsOfNet = (net: SandboxNet): string[] =>
  validateSandbox(net).filter((i) => i.severity === 'error').map((i) => i.text);

/**
 * FORBIDDEN JS NAMES — THE SECOND, FORGOTTEN SET.
 *
 * The rename fixed only SRC/SINK/DLQ, while the builder forbids 16 more
 * built-in object names (`FORBIDDEN_IDS`). `validateTask` lets them through, and
 * tasks are written by an LLM — so the input is reachable without a single manual edit.
 *
 * MEASURED ON CLEAN CODE (before the fix): a task with a station "constructor" gave
 * `validateTask` issues = [], `taskToSandboxNet` left the id as is, and
 * `validateSandbox` answered that the id "constructor" is forbidden (a built-in name of
 * a JS object breaks the stores). The task opened and was locked for good:
 * the run is blocked and there is nothing to edit — the name came from the task.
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
      // the neighbour's edge is rewritten to the new name, not lost in the sink
      expect(net.stations[0]!.out).toEqual([{ to: `${bad}_1`, prob: 1 }]);
      // the label must explain to the person where the unfamiliar name came from
      expect(net.stations[1]!.label ?? '').toContain('из задачи');
      // and the network must compute instead of failing with an engine exception
      expect(() => metrics(toNetworkCfg(net))).not.toThrow();
    });
  }
});

/**
 * FOUR RENAME MUTATIONS THAT SURVIVED THE WHOLE SUITE.
 *
 * Renaming a reserved name is four separate decisions, and three of
 * them were guarded by nobody: a control run showed that the mutations
 * "remove the conjunct `id !== SANDBOX_SRC`", "remove the search for a free suffix
 * (`while`)" and "`branches: f.branches.map(mapId)` → `[...f.branches]`"
 * left the WHOLE suite green.
 *
 * One cause for all: the CURATED bank has no tasks with reserved names,
 * and synthetic scenes existed only for SINK and DLQ on a STATION. Below is a scene
 * for each decision, each named after what it guards.
 */
describe('перенос: каждое решение переименования стережётся своей сценой', () => {
  /** A flat list of engine network node ids — duplicates are visible on it. */
  const nodeIds = (net: SandboxNet): string[] => toNetworkCfg(net).nodes.map((n) => n.id);

  /*
   * SCENE 1 — a station named SRC. The source in the builder is always called
   * SANDBOX_SRC, so a station "SRC" from a task must be renamed, otherwise
   * the engine network gets TWO "SRC" nodes: the source and the station. A task may
   * name a station so — the task's source has its own id.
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
   * SCENE 2 — stations SINK and SINK_1 in one task. The first free name for
   * "SINK" is NOT "SINK_1": another station holds it. Without the search for
   * a free suffix the rename itself creates a duplicate.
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
    // the neighbour's edge leads to the NEW name, not to the foreign station SINK_1
    expect(net.stations[0]!.out).toEqual([{ to: 'SINK_2', prob: 1 }]);
  });

  /*
   * SCENE 3 — a fork branch on a renamed station. Branches are a separate
   * list of REFERENCES, not edges: they are rewritten by a separate line, and forgetting it
   * leaves the fork pointing at a vanished name (in the engine network
   * that name belongs to the sink — the job would leave the system instead of the branch).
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
   * SCENE 4 — a ROAD with a reserved name. The set of "known" targets is
   * shared by renaming and by sink recognition. Narrowing it to
   * stations means two breakages at once: a road "SINK" is not renamed (a duplicate of
   * the sink node), and an edge into it is re-attached to the sink — the job leaves the system
   * at the road entry.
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
