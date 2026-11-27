/**
 * U3-П12 (Б-845): поток пула повторов CLI (`sim-pool.ts`). Одно задание — один `simulate` (повтор r со своим сидом).
 * Ответ — в свой порт, затем счётчик в общей памяти +1 и пробуждение главного потока (он может ждать синхронно,
 * `Atomics.wait`, — обработчики событий у него в это время не работают).
 */
import { workerData, type MessagePort } from 'node:worker_threads';
import { simulate, type NetworkCfg, type RunCfg } from '@ops/core';

const { port, sig, exitOnJob } = workerData as { port: MessagePort; sig: Int32Array; exitOnJob?: number };
let jobs = 0;
let netKey = -1;
let net: NetworkCfg | null = null;

port.on('message', (m: { id: number; key: number; net?: NetworkCfg; run: RunCfg }) => {
  // только тесты пула (`testExitOnJob`): поток умирает, получив k-е задание, — без ответа и без пробуждения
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
