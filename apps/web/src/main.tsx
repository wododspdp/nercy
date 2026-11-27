import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@xyflow/react/dist/style.css';
import './styles.css';
import { App } from './App.js';
import { useStore } from './store.js';
import { WorkerRunner } from './logic/runner.js';
import { WorkerPool, WorkerPoolExecutor } from './logic/rep-pool.js';
import { setMcExecutorFactory } from './components/designer/vars-ui.js';
import { setRepExecutorFactory } from './sandbox-store.js';

// DES in a Web Worker — Run without freezing the UI
try {
  const worker = new Worker(new URL('./worker/sim.worker.ts', import.meta.url), { type: 'module' });
  useStore.getState().setRunner(new WorkerRunner(worker));
} catch {
  /* fallback — SyncRunner by default */
}
// replications of a sandbox run — on a worker pool (created at the first ▶)
const poolSize = Math.max(1, Math.min(8, (navigator.hardwareConcurrency || 2) - 1));
setRepExecutorFactory(() => new WorkerPoolExecutor(new WorkerPool(() =>
  new Worker(new URL('./worker/sandbox-rep.worker.ts', import.meta.url), { type: 'module' }), poolSize)), poolSize);
// Monte Carlo of variables — in chunks on workers (the pool is created at the first "P50/P90")
let mcPool: WorkerPool | null = null;
setMcExecutorFactory(() => {
  mcPool ??= new WorkerPool(() =>
    new Worker(new URL('./worker/vars-mc.worker.ts', import.meta.url), { type: 'module' }), poolSize);
  const pool = mcPool;
  return { parallel: pool.size, evalChunk: (chunk, signal) => pool.call({ chunk }, signal) };
});
void useStore.getState().init();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
