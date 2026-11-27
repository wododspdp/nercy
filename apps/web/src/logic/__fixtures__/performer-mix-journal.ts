/**
 * U3-П13 (Б-722): синтетика «тип × человек» — каждому человеку достаётся СВОЙ состав заявок. Журнал каждого — визиты
 * ДВИЖКА (`modelLogCsv` полный, как `ops visits`) отдельной модели шага «S» с одним человеком и своими долями типов
 * (тяжёлый — 2 ч, лёгкий — 0,5 ч при скорости 1); журналы склеены в один (номера заявок разведены приставкой). Так
 * в общем журнале шаг «S» делают несколько людей, а состав их заявок разный — ровно то, что смешивает скорость.
 */
import { modelLogCsv } from '../backtest.js';
import { visitLogRep } from '../org-view.js';
import { SANDBOX_SINK, type SandboxNet } from '../sandbox.js';

export interface MixPerson { id: string; speed: number; heavy: number }

export function mixPersonNet(p: MixPerson, lambda = 0.4): SandboxNet {
  return {
    source: {
      lambda, cv: 1,
      classes: [
        { id: 'тяжёлая', share: p.heavy, priority: 0, serviceMean: 2 },
        { id: 'лёгкая', share: 1 - p.heavy, priority: 0, serviceMean: 0.5 },
      ],
    },
    stations: [{ id: 'S', serviceMean: 1, serviceCv: 1, servers: 1, staffedBy: 'pool', shape: 'gamma', out: [{ to: SANDBOX_SINK, prob: 1 }] }],
    resources: [{ id: p.id, skills: { S: p.speed } }],
  };
}

export function mixJournal(people: readonly MixPerson[], hours = 2000, seed = 7): string {
  const out: string[] = [];
  people.forEach((p, i) => {
    const csv = modelLogCsv(visitLogRep(mixPersonNet(p), { seed: seed + i, warmup: 50, horizon: 50 + hours }, 0), { full: true });
    const lines = csv.trimEnd().split('\n');
    if (i === 0) out.push(lines[0]!);
    for (const l of lines.slice(1)) out.push(`${p.id}-${l}`);
  });
  return out.join('\n') + '\n';
}
