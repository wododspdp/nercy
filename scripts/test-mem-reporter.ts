/**
 * Reporter of the main vitest process (`vitest.full.config.ts`): at the end of a stage it writes the peak RSS of
 * the MAIN process (Vite server, module graph, reporters) to `$OPS_MEM_DIR/main.json` — `scripts/test-full.ts`
 * compares it with `MAIN_MB` — and the list of files skipped entirely (`isSkippedFile`). Silent without `OPS_MEM_DIR`.
 */
import { renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isSkippedFile, type TaskLike } from '../vitest.budget.js';

export default class MemMainReporter {
  onFinished(files: readonly TaskLike[] = []): void {
    const dir = process.env['OPS_MEM_DIR'];
    if (dir === undefined || dir === '') return;
    const out = join(dir, 'main.json');
    writeFileSync(`${out}.tmp`, JSON.stringify({
      maxRssMb: process.resourceUsage().maxRSS / 1024,
      // files where no test started: the probe writes no record for them (afterAll is not called) — the guard does not blame them
      skipped: files.filter(isSkippedFile).map((f) => (f.filepath ?? '').replace(/\\/g, '/')),
    }));
    renameSync(`${out}.tmp`, out);
  }
}
