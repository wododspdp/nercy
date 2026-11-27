import type { NetworkCfg, NodeCfg } from '@ops/core';
import type { Task, Config } from '@ops/tasks';

/** Полный конфиг из решаемых переменных: fixed-станции ставятся в min. */
export function fullConfig(task: Task, partial?: Partial<Config>): Config {
  const servers: Record<string, number> = {};
  const buffer: Record<string, number> = {};
  for (const st of task.stations) {
    servers[st.id] = partial?.servers?.[st.id] ?? st.servers.min;
    if (st.buffer) buffer[st.id] = partial?.buffer?.[st.id] ?? st.buffer.min;
  }
  return { servers, buffer };
}

/** Стоимость конфигурации: серверы + буферы. */
export function configCost(task: Task, config: Config): number {
  let cost = 0;
  for (const st of task.stations) {
    cost += (config.servers[st.id] ?? st.servers.min) * st.servers.costPerServer;
    if (st.buffer) cost += (config.buffer[st.id] ?? st.buffer.min) * st.buffer.costPerUnit;
  }
  return cost;
}

/**
 * Ребро задачи → ребро движка. Политика повторов переносится ЯВНО: собирать её
 * россыпью в двух местах (станции и дороги) — приглашение забыть одно из них,
 * а забытый повтор выглядит как «надёжность работает», пока не посчитаешь DLQ.
 */
function edgeOf(e: { to: string; prob: number; retry?: { maxAttempts: number; backoffMean: number; dlq: string } }):
{ to: string; prob: number; retry?: { maxAttempts: number; dlq: string; backoff?: { kind: 'const'; delay: number } } } {
  if (!e.retry) return { to: e.to, prob: e.prob };
  const policy: { maxAttempts: number; dlq: string; backoff?: { kind: 'const'; delay: number } } = {
    maxAttempts: e.retry.maxAttempts,
    dlq: e.retry.dlq,
  };
  if (e.retry.backoffMean > 0) policy.backoff = { kind: 'const', delay: e.retry.backoffMean };
  return { to: e.to, prob: e.prob, retry: policy };
}

/** TaskDSL + Config → исполняемая сеть DES. */
export function buildNetwork(task: Task, config: Config): NetworkCfg {
  const stationIds = new Set(task.stations.map((s) => s.id));
  const nodes: NodeCfg[] = [
    {
      id: task.source.id,
      kind: 'source',
      interarrival: { kind: 'lognormal', mean: 1 / task.demand.lambda, cv: task.demand.cv },
      route: task.source.route,
    },
  ];

  /**
   * Ф54-tr: узлы-задержки — полноправная часть сети задачи. Без этого набора
   * дорога, названная в постановке, не появлялась бы в прогоне вовсе, а её
   * цель считалась бы СТОКОМ: заявки исчезали бы на въезде, и время цикла
   * выглядело бы коротким.
   */
  const transitIds = new Set((task.transits ?? []).map((t) => t.id));
  /*
   * Ф54-fj: расщепитель и барьер — тоже узлы сети. Не включить их в «известные»
   * значит объявить их СТОКАМИ: заявка, посланная на расщепление, выходила бы
   * из системы, время цикла оказалось бы коротким, а ветвей не было бы вовсе.
   */
  const forkIds = new Set((task.forks ?? []).map((f) => f.id));
  const joinIds = new Set((task.joins ?? []).map((j) => j.id));
  const known = new Set([...stationIds, ...transitIds, ...forkIds, ...joinIds]);

  /**
   * Ф54-rt: мёртвые очереди. Узел, названный в `retry.dlq`, обязан появиться в
   * сети как `kind:'dlq'`, а не как обычный сток: иначе исчерпавшие попытки
   * уходили бы в общий выход и считались БЛАГОПОЛУЧНО ОБСЛУЖЕННЫМИ — потеря,
   * неотличимая от успеха, ровно тот вид вранья, против которого стоит DLQ.
   */
  const dlqIds = new Set<string>();
  for (const st of task.stations) {
    for (const e of st.out) if (e.retry) dlqIds.add(e.retry.dlq);
  }
  /*
   * 🔴 Сбор dlq с рёбер ДОРОГ убран: `validateTask` такие задачи отвергает
   * (движок повторы на выходе дороги не исполняет), поэтому ветка недостижима.
   * Второе независимое ревью показало это мутацией: «снять» пережила ВЕСЬ набор
   * из 3809 тестов. Код, который не ломается ничем, ничего и не держит.
   */
  /*
   * Строка «добавить dlq в известные» здесь НЕ НУЖНА и потому не стоит: мёртвая
   * очередь не бывает целью обычного ребра (`validateTask` это запрещает), а
   * значит в детекцию стоков она не попадает. Мутация, снимавшая такую строку,
   * выживала — верный признак кода, который ничего не держит.
   */

  const sinks = new Set<string>();
  for (const st of task.stations) {
    const c = config.servers[st.id] ?? st.servers.min;
    const node: NodeCfg = {
      id: st.id,
      kind: 'station',
      servers: c,
      service: { kind: 'lognormal', mean: st.serviceMean, cv: st.serviceCv },
      out: st.out.map((e) => edgeOf(e)),
    };
    if (st.buffer) (node as { inputCap?: number }).inputCap = config.buffer[st.id] ?? st.buffer.min;
    nodes.push(node);
    for (const e of st.out) if (!known.has(e.to)) sinks.add(e.to);
  }
  for (const tr of task.transits ?? []) {
    /* Форма времени берётся тем же семейством, что у станции (лог-нормаль по
       среднему и cv), чтобы `cv` значил во всей модели одно и то же. */
    nodes.push({
      id: tr.id,
      kind: 'transit',
      time: { kind: 'lognormal', mean: tr.meanTime, cv: tr.cv },
      out: tr.out.map((e) => edgeOf(e)),
    });
    for (const e of tr.out) if (!known.has(e.to)) sinks.add(e.to);
  }
  for (const f of task.forks ?? []) {
    nodes.push({ id: f.id, kind: 'fork', branches: [...f.branches] });
  }
  for (const j of task.joins ?? []) {
    const node: NodeCfg = { id: j.id, kind: 'join', out: j.out.map((e) => edgeOf(e)) };
    if (j.require !== undefined) (node as { require?: number }).require = j.require;
    nodes.push(node);
    for (const e of j.out) if (!known.has(e.to)) sinks.add(e.to);
  }
  for (const sinkId of sinks) nodes.push({ id: sinkId, kind: 'sink' });
  for (const id of dlqIds) nodes.push({ id, kind: 'dlq' });

  return { nodes };
}
