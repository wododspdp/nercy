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

// DES в Web Worker — Run без фриза UI
try {
  const worker = new Worker(new URL('./worker/sim.worker.ts', import.meta.url), { type: 'module' });
  useStore.getState().setRunner(new WorkerRunner(worker));
} catch {
  /* фолбэк — SyncRunner по умолчанию */
}
// Ф5а: реплики прогона песочницы — пулом воркеров (создаётся при первом ▶)
const poolSize = Math.max(1, Math.min(8, (navigator.hardwareConcurrency || 2) - 1));
setRepExecutorFactory(() => new WorkerPoolExecutor(new WorkerPool(() =>
  new Worker(new URL('./worker/sandbox-rep.worker.ts', import.meta.url), { type: 'module' }), poolSize)), poolSize);
// Ф5а: Монте-Карло переменных — кусками в воркерах (пул создаётся при первом «P50/P90»)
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
