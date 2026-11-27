/**
 * A thread of the CLI replication pool (`sim-pool.ts`). One job — one `simulate` (replication r with its own seed).
 * The answer goes to its own port, then the shared-memory counter is incremented and the main thread is woken (it
 * may be waiting synchronously in `Atomics.wait`, and its event handlers do not run meanwhile).
 */
import { workerData, type MessagePort } from 'node:worker_threads';
import { simulate, type NetworkCfg, type RunCfg } from '@ops/core';

const { port, sig, exitOnJob } = workerData as { port: MessagePort; sig: Int32Array; exitOnJob?: number };
let jobs = 0;
let netKey = -1;
let net: NetworkCfg | null = null;

port.on('message', (m: { id: number; key: number; net?: NetworkCfg; run: RunCfg }) => {
  // pool tests only (`testExitOnJob`): the thread dies on receiving the k-th job — no answer, no wake-up
  if (exitOnJob !== undefined && ++jobs >= exitOnJob) process.exit(1);
  if (m.net !== undefined) { netKey = m.key; net = m.net; }
  try {
    if (net === null || netKey !== m.key) throw new Error('пул повторов: сеть задания не передана в поток');
    const result = simulate(net, m.run);
    port.postMessage({ id: m.id, ok: true, result });
  } catch (e) {
    port.postMessage({ id: m.id, ok: false, error: e instanceof Error ? e.message : String(e) });
  }
  Atomics.add(sig, 0, 1);
  Atomics.notify(sig, 0);
});
