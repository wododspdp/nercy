/**
 * U2-П8: репортер главного процесса vitest (`vitest.full.config.ts`): в конце стадии пишет пик RSS ГЛАВНОГО
 * процесса (Vite-сервер, граф модулей, репортеры) в `$OPS_MEM_DIR/main.json` — его сверяет `scripts/test-full.ts`
 * с `MAIN_MB`, и список файлов, пропущенных целиком (`isSkippedFile`). Без `OPS_MEM_DIR` молчит.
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
      // файлы, где не запустился ни один тест: у них проба не пишет запись (afterAll не зовётся) — сторож их не винит
      skipped: files.filter(isSkippedFile).map((f) => (f.filepath ?? '').replace(/\\/g, '/')),
    }));
    renameSync(`${out}.tmp`, out);
  }
}
