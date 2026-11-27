/**
 * "Arrival by appointment" — a BYTE-FOR-BYTE regression lock: networks WITHOUT `appointment` give the same result
 * as before the feature. The sha256 references were taken on the code BEFORE the engine change and are
 * hard-coded: comparing a result with itself would be a tautology. The six `net-*.json` scenes are the
 * synthetic sales-team case (docs/cases/sales-team); their hashes were taken on the public snapshot.
 */
import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { simulate, type NetworkCfg } from '@ops/core';
import { importSandbox, toNetworkCfg } from './sandbox.js';

const sha = (x: unknown): string => createHash('sha256').update(JSON.stringify(x)).digest('hex');
const RUN = { seed: 7, warmup: 50, horizon: 1500, telemetry: { bucket: 50, leadByClass: true, waitCause: true } };

const scene = (name: string): NetworkCfg =>
  toNetworkCfg(importSandbox(readFileSync(resolve(__dirname, '../../../../docs/cases/sales-team', name), 'utf8')).net);

/** core: classes + patience + rope (release hold-back) — the arrival path the feature touches */
const coreNet: NetworkCfg = {
  nodes: [
    { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1.1 }, route: 'A',
      patience: { kind: 'exponential', mean: 6 },
      classes: [{ id: 'срочно', share: 0.3, priority: 1 }, { id: 'обычно', share: 0.7, priority: 2 }] },
    { id: 'A', kind: 'station', servers: 1, service: { kind: 'exponential', mean: 1 }, out: [{ to: 'B', prob: 1 }] },
    { id: 'B', kind: 'station', servers: 2, service: { kind: 'lognormal', mean: 1.5, cv: 0.7 }, out: [{ to: 'SINK', prob: 1 }] },
    { id: 'SINK', kind: 'sink' },
  ],
  rules: [{ id: 'r', when: { kind: 'queue', station: 'A', above: 4, below: 2 }, then: { kind: 'hold', source: 'SRC' } }],
};

const EXPECTED: Record<string, string> = {
  'core:classes+patience+rules': '175881d9114be9adce0fff79b71c88e4bc64c4a11dfe6294c5032b4fb554289f',
  'net-branches.json': 'b90f1cc72d01f5ac85a4cc2fc6b837a7e8566f7bd486cc5b1d6672317a3fc95e',
  'net-front.json': '8f75b34396b4ba97826c9ef2b0aa5b52fc26a3a3178835dd5afe1844952bba3e',
  'net-funnel.json': '1bb7adbb1e7c604e9e6a17e0693cebbe2cb5ae54104069593b322b67db2a780e',
  'net-live.json': '1e8f552066ed7b90ab54bc15a06925b4026fa77d74aa7a8f01f07aa62f83bd57',
  'net-shifts.json': 'f362e7560fbe4149acf2955551f758769011b4892a7fd6ebf3082cf2848433dc',
  'net-split.json': '5f6781586196745264028ff150ce8bf2deb6252dd4ad5cd8dabbdf2f6c1146a9',
};

describe('приход по записи: без поля — результат байт-в-байт прежний', () => {
  for (const key of Object.keys(EXPECTED)) {
    it(key, () => {
      const net = key.startsWith('core:') ? coreNet : scene(key);
      const r = simulate(net, RUN);
      const h = sha(r);
      expect(h).toBe(EXPECTED[key]);
    });
  }
});
