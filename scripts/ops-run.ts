/**
 * Runs a scene from the command line — a thin wrapper over apps/web/src/cli/ops-run.ts.
 *
 *   pnpm ops run <net.json> --out <result.json> [--R 30] [--seed N] [--warmup T] [--horizon T] [--full]
 *
 * An earlier "is this file run directly" check (path comparison) did not recognise
 * itself in a junction directory — the run silently did not happen, exit code 0.
 * This file is ONLY the entry point: tests and other scripts import
 * `apps/web/src/cli/ops-run.ts`, not this file, so main always runs.
 */
import { opsMain } from '../apps/web/src/cli/ops-run.ts';

// CLI entry point — the replication pool defaults to auto (cores and free memory); --workers 1 runs sequentially
opsMain(process.argv.slice(2), undefined, undefined, { defaultWorkers: 'auto' }).then(
  (code) => { process.exitCode = code; },
  (e: unknown) => { process.stderr.write(`ops: внутренняя ошибка: ${e instanceof Error ? e.stack ?? e.message : String(e)}\n`); process.exitCode = 1; },
);
