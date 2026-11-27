/**
 * Memory probe of a test file (setupFiles of `vitest.full.config.ts`). With `pool: forks` + `isolate` each file is
 * its own process, so `process.resourceUsage().maxRSS` at the end of the file = the peak RSS of THIS file (on
 * Windows libuv reports PeakWorkingSetSize). Writes `{file, maxRssMb, heapPeakMb}` to `$OPS_MEM_DIR/<pid>.json`
 * (atomic: temp + rename); silent without `OPS_MEM_DIR`. `scripts/test-full.ts` → `checkMemRecords` compares the
 * records with the budget.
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
