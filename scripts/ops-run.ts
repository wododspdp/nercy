/**
 * У1: прогон сцены из командной строки — тонкая обёртка над apps/web/src/cli/ops-run.ts.
 *
 *   pnpm ops run <net.json> --out <result.json> [--R 30] [--seed N] [--warmup T] [--horizon T] [--full]
 *
 * Ревью У1 (MED): прежняя проверка «запущен ли файл напрямую» (сравнение путей)
 * на junction-каталоге не узнавала себя — прогон молча не шёл, код выхода 0.
 * Этот файл — ТОЛЬКО точка входа: тесты и другие скрипты импортируют
 * `apps/web/src/cli/ops-run.ts`, а не его, поэтому main запускается всегда.
 */
import { opsMain } from '../apps/web/src/cli/ops-run.ts';

// U3-П12 (Б-845): точка входа CLI — пул повторов по умолчанию auto (ядра и свободная память); --workers 1 — подряд
opsMain(process.argv.slice(2), undefined, undefined, { defaultWorkers: 'auto' }).then(
  (code) => { process.exitCode = code; },
  (e: unknown) => { process.stderr.write(`ops: внутренняя ошибка: ${e instanceof Error ? e.stack ?? e.message : String(e)}\n`); process.exitCode = 1; },
);
