import type { Dist } from './dist.js';
import type { NetworkCfg } from './sim.js';

/**
 * Одна станция: источник → станция (c серверов, опц. inputCap) → сток.
 * inputCap = макс. длина очереди ожидания. При переполнении источник теряет
 * заявку (M/M/c/K loss) — это даёт числовой оракул для конечной ёмкости.
 */
export function singleStationNet(
  interarrival: Dist,
  service: Dist,
  servers = 1,
  inputCap?: number,
): NetworkCfg {
  const station: NetworkCfg['nodes'][number] = {
    id: 'A',
    kind: 'station',
    servers,
    service,
    out: [{ to: 'SINK', prob: 1 }],
  };
  if (inputCap !== undefined) (station as { inputCap?: number }).inputCap = inputCap;
  return {
    nodes: [
      { id: 'SRC', kind: 'source', interarrival, route: 'A' },
      station,
      { id: 'SINK', kind: 'sink' },
    ],
  };
}

/** M/M/1 (или M/G/1): один источник → одна станция (1 сервер) → сток. */
export function mm1Net(interarrival: Dist, service: Dist): NetworkCfg {
  return singleStationNet(interarrival, service, 1);
}

/**
 * Тандем n станций. inputCap применяется к станциям 2..n (первая — ∞, чтобы не
 * голодала). Для теста блокировки: inputCap=1, источник насыщает первую станцию.
 */
export function tandemNet(
  interarrival: Dist,
  services: Dist[],
  opts: { inputCap?: number } = {},
): NetworkCfg {
  const n = services.length;
  const nodes: NetworkCfg['nodes'] = [{ id: 'SRC', kind: 'source', interarrival, route: 'S0' }];
  for (let i = 0; i < n; i++) {
    const next = i === n - 1 ? 'SINK' : `S${i + 1}`;
    const st: NetworkCfg['nodes'][number] = {
      id: `S${i}`,
      kind: 'station',
      servers: 1,
      service: services[i]!,
      out: [{ to: next, prob: 1 }],
    };
    if (i >= 1 && opts.inputCap !== undefined) {
      (st as { inputCap?: number }).inputCap = opts.inputCap;
    }
    nodes.push(st);
  }
  nodes.push({ id: 'SINK', kind: 'sink' });
  return { nodes };
}
