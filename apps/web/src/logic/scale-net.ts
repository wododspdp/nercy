/**
  * "Scale 200+": generator of a REALISTIC network for measurements
  * (branching, 3 classes, a pool of people with skills, retries). Deterministic
  * in its parameters — the same measurement repeats bit for bit.
 *
  * Shape: entry S1 splits into `lanes` lanes (kinds of work) of ~(n−1)/lanes steps each;
  * a job goes through ONE lane (~20 steps at 200 nodes), not all nodes in a row —
  * otherwise a 200-step route hits the event budget before it hits speed.
  * Every 7th step has a retry; people have the skills for the steps of their lane.
 *
  * Not for client models: this is a performance test bench.
 */
import { SANDBOX_SINK, type SandboxNet, type SandboxStation, type SandboxResource } from './sandbox.js';

export interface ScaleNetOpts {
    /** number of stations (≥ 2) */
  stations: number;
    /** people in the pool (0 — stations have their own servers) */
  people: number;
    /** arrival rate, jobs/h */
  lambda: number;
    /** job classes (default 3; 0 — no classes) */
  classes?: number;
    /** lanes (default 10) */
  lanes?: number;
}

export function scaleNet(o: ScaleNetOpts): SandboxNet {
  const n = Math.max(2, Math.floor(o.stations));
  const lanes = Math.max(1, Math.min(n - 1, o.lanes ?? 10));
  const pooled = o.people > 0;
  const laneOf: number[] = []; // station index (from 2) → lane
  const byLane: string[][] = Array.from({ length: lanes }, () => []);
  for (let i = 2; i <= n; i++) {
    const l = (i - 2) % lanes;
    laneOf[i] = l;
    byLane[l]!.push(`S${i}`);
  }
  const perLaneLambda = o.lambda / lanes;
  const stations: SandboxStation[] = [{
    id: 'S1',
      // entry: ~0.5 utilisation on its own servers (with a pool — like any step)
    serviceMean: pooled ? 0.1 / o.lambda : 0.5 / o.lambda,
    serviceCv: 1,
    servers: 1,
    out: byLane.map((ids) => ({ to: ids[0]!, prob: 1 / lanes })),
    ...(pooled ? { staffedBy: 'pool' as const } : {}),
  }];
  for (const ids of byLane) {
    ids.forEach((id, k) => {
      const next = ids[k + 1] ?? SANDBOX_SINK;
      const i = Number(id.slice(1));
      stations.push({
        id,
          // step utilisation ~0.4–0.7 of its lane's flow; with a pool — such that the lane's people
          // are ~70 % busy (otherwise the pool drowns and the measurement measures a jam, not the engine)
        serviceMean: pooled
          ? ((0.7 * (o.people / lanes)) / ids.length) * (0.85 + 0.1 * (i % 4)) / perLaneLambda
          : (0.4 + 0.1 * (i % 4)) / perLaneLambda,
        serviceCv: 1,
        servers: 1,
        out: [{ to: next, prob: 1, ...(i % 7 === 0 && next !== SANDBOX_SINK ? { retry: { maxAttempts: 3 } } : {}) }],
        ...(pooled ? { staffedBy: 'pool' as const } : {}),
      });
    });
  }
  const resources: SandboxResource[] = [];
  for (let r = 1; r <= o.people; r++) {
    const lane = byLane[(r - 1) % lanes]!;
    const skills: Record<string, number> = r <= lanes ? { S1: 1 } : {};
    for (const id of lane) skills[id] = 1;
    resources.push({ id: `R${r}`, skills });
  }
  const cls = o.classes ?? 3;
  return {
    source: {
      lambda: o.lambda,
      cv: 1,
      route: 'S1',
      ...(cls > 0
        ? { classes: Array.from({ length: cls }, (_, k) => ({ id: `класс ${k + 1}`, share: 1 / cls, priority: k })) }
        : {}),
    },
    stations,
    ...(pooled ? { resources } : {}),
  };
}
