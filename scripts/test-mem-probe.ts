/**
 * U2-П8: проба памяти файла теста (setupFiles `vitest.full.config.ts`). При `pool: forks` + `isolate` каждый файл —
 * свой процесс, поэтому `process.resourceUsage().maxRSS` в конце файла = пик RSS ЭТОГО файла (на Windows libuv берёт
 * PeakWorkingSetSize). Пишет `{file, maxRssMb, heapPeakMb}` в `$OPS_MEM_DIR/<pid>.json` (атомарно: temp + rename);
 * без `OPS_MEM_DIR` молчит. Сверяет записи с бюджетом `scripts/test-full.mjs` → `checkMemRecords`.
 */
import { afterAll } from 'vitest';
import { renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const dir = process.env['OPS_MEM_DIR'];
if (dir !== undefined && dir !== '') {
  let heapPeak = process.memoryUsage().heapUsed;
  const timer = setInterval(() => { heapPeak = Math.max(heapPeak, process.memoryUsage().heapUsed); }, 200);
  timer.unref();
  afterAll((suite) => {
    clearInterval(timer);
    heapPeak = Math.max(heapPeak, process.memoryUsage().heapUsed);
    const s = suite as unknown as { filepath?: string; file?: { filepath?: string } };
    const file = (s.filepath ?? s.file?.filepath ?? '?').replace(/\\/g, '/');
    const rec = { file, maxRssMb: process.resourceUsage().maxRSS / 1024, heapPeakMb: heapPeak / 1048576 };
    const out = join(dir, `${process.pid}-${Date.now()}.json`);
    writeFileSync(`${out}.tmp`, JSON.stringify(rec));
    renameSync(`${out}.tmp`, out);
  });
}
