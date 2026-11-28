/**
 * Sample event log for `pnpm ops log` — synthetic data with KNOWN parameters (see
 * apps/web/src/logic/synth-log.ts) and a matching template network. Deterministic: the same file every time.
 *
 *   pnpm tsx scripts/gen-synth-log.ts   → docs/cases/synthetic-log/{events.csv, net.json}
 */
import { writeFileSync, renameSync } from 'node:fs';
import { synthLog } from '../apps/web/src/logic/synth-log.ts';
import { exportSandbox, SANDBOX_SINK } from '../apps/web/src/logic/sandbox.ts';

const dir = 'docs/cases/synthetic-log';
const atomic = (path: string, text: string): void => { writeFileSync(`${path}.tmp`, text); renameSync(`${path}.tmp`, path); };

atomic(`${dir}/events.csv`, synthLog(4) + '\n');
atomic(`${dir}/net.json`, exportSandbox({
  source: { lambda: 1, cv: 1, classes: [{ id: 'P', share: 0.5, priority: 1 }, { id: 'R', share: 0.5, priority: 1 }] },
  stations: [
    { id: 'GATE', label: 'Приём', serviceMean: 0.1, serviceCv: 1, servers: 1, staffedBy: 'pool', out: [{ to: 'ACT', prob: 0.5 }, { to: 'SKIP', prob: 0.5 }] },
    { id: 'ACT', label: 'С актом', serviceMean: 0.25, serviceCv: 1, servers: 2, out: [{ to: SANDBOX_SINK, prob: 1 }] },
    { id: 'SKIP', label: 'Без акта', serviceMean: 0.25, serviceCv: 1, servers: 2, out: [{ to: SANDBOX_SINK, prob: 1 }] },
  ],
  resources: [{ id: 'Аня', skills: { GATE: 1 } }, { id: 'Боря', skills: { GATE: 1 } }],
}));
process.stdout.write(`записано: ${dir}/events.csv, ${dir}/net.json\n`);
