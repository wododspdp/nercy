import type { Dist } from './dist.js';
import type { NetworkCfg } from './sim.js';

/**
 * A single station: source → station (c servers, optional inputCap) → sink.
 * inputCap = maximum length of the waiting queue. On overflow the source loses
 * the item (M/M/c/K loss) — this gives a numeric oracle for finite capacity.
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

/** M/M/1 (or M/G/1): one source → one station (1 server) → sink. */
export function mm1Net(interarrival: Dist, service: Dist): NetworkCfg {
  return singleStationNet(interarrival, service, 1);
}

/**
 * A tandem of n stations. inputCap applies to stations 2..n (the first is ∞ so that it
 * does not starve). For the blocking test: inputCap=1, the source saturates the first station.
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
