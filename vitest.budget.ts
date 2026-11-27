/**
 * MEMORY BUDGET of the full run — `pnpm test:full` (`scripts/test-full.ts`).
 *
 * Why. `npx vitest run --minWorkers=1 --maxWorkers=2` from the root, on a machine with 3–4 GB of free memory,
 * was killed by the OS ("Worker exited unexpectedly" on template-lock.biz-cafe): two heavy files ran at the same
 * time, the worker had no heap ceiling, and no test reported how much memory each file takes.
 *
 * The full run is now TWO stages in a row (one `vitest run` per stage):
 *   · light — every file except `HEAVY_MEM_TESTS`, `LIGHT_WORKERS` workers, each with a heap ceiling `LIGHT_HEAP_MB`;
 *   · heavy — `HEAVY_MEM_TESTS` strictly one at a time (`fileParallelism: false`), heap ceiling `HEAVY_HEAP_MB`.
 * Both use pool `forks` + `isolate` (each file is its own process, so its memory goes away with it) and the probe
 * `scripts/test-mem-probe.ts`: peak RSS of the file's process (`process.resourceUsage().maxRSS`) → JSON. After a
 * stage the guard (`checkMemRecords`) compares the peaks with the stage budget and fails the run if a file went
 * over budget or left no record (crashed or was killed before the end).
 *
 * The arithmetic of the goal "the full run fits in ~2.5 GB of free memory" is `stagePeakMb`; the lock is
 * `test-mem-budget.test.ts`. Budget numbers come from a per-file MEASUREMENT (`pnpm test:full --measure <files>`),
 * see `MEASURED`.
 */

/** Goal: the full run passes with this much free memory (MB). */
export const FREE_TARGET_MB = 2500;
/**
 * The main vitest process (Vite server, module graph, reporter). Measured: 275–350 MB on 8–18 files; not measured
 * on the full list (544 files) — 2× headroom; an overrun is caught by the guard (`scripts/test-mem-reporter.ts`).
 */
export const MAIN_MB = 700;

/** Light stage: number of workers and the peak-RSS budget of one file (MB). */
export const LIGHT_WORKERS = 2;
export const LIGHT_FILE_MB = 650;
/** Heavy stage: one worker, the peak-RSS budget of one file (MB). */
export const HEAVY_WORKERS = 1;
export const HEAVY_FILE_MB = 1500;

/**
 * V8 heap ceiling of a worker (`--max-old-space-size`, MB). The heap is only part of RSS (there is also code,
 * buffers, stack), so the ceiling is below the RSS budget: a file that bloats the heap fails with "JavaScript heap
 * out of memory" under ITS OWN name instead of taking the system down.
 */
export const LIGHT_HEAP_MB = 512;
export const HEAVY_HEAP_MB = 1280;

/**
 * MEASUREMENT (`pnpm test:full --measure <files>`: each file in its own process, one at a time, heap ceiling of the
 * heavy stage; the machine was under load from other processes, 0.5–1.2 GB free). Peak RSS of the file's process /
 * peak V8 heap, MB. The list is the slowest files of a full run (544 files, 1367 s with 2 workers) plus the next 18
 * by time. Main process: 275 MB (8 files), 350 MB (18 files) — NOT measured on the full list (`MAIN_MB` has
 * headroom; the reporter guards it during the full run).
 * Cause of the original kill: cafe (1177) and bank (1070) at the same time — 2.25 GB of workers alone with 3–4 GB
 * free on a loaded machine. Separately each fits the heavy-stage budget.
 */
export const MEASURED: Readonly<Record<string, { rssMb: number; heapMb: number; sec: number }>> = {
  'apps/web/src/logic/template-lock.biz-cafe.test.ts': { rssMb: 1177, heapMb: 946, sec: 294 },
  'apps/web/src/logic/template-lock.biz-bank.test.ts': { rssMb: 1070, heapMb: 830, sec: 346 },
  'apps/web/src/logic/precision-lock.test.ts': { rssMb: 664, heapMb: 459, sec: 174 },
  'apps/web/src/logic/template-lock.biz-workshop.test.ts': { rssMb: 610, heapMb: 355, sec: 104 },
  'apps/web/src/logic/template-lock.biz-clinic.test.ts': { rssMb: 556, heapMb: 386, sec: 37 },
  // measured after the full test:full failed on the 512 MB heap in the light stage: 1031 MB RSS / 844 MB heap
  'apps/web/src/logic/telemetry-ceiling.test.ts': { rssMb: 1031, heapMb: 844, sec: 9 },
  'apps/web/src/cli/ops-more.test.ts': { rssMb: 530, heapMb: 347, sec: 14 },
  'apps/web/src/logic/servers-cap.test.ts': { rssMb: 510, heapMb: 163, sec: 41 },
  'apps/web/src/logic/business-templates.test.ts': { rssMb: 491, heapMb: 310, sec: 30 },
  'apps/web/src/logic/capstone-clinic.test.ts': { rssMb: 422, heapMb: 151, sec: 30 },
  'apps/web/src/logic/template-lock.biz-warehouse.test.ts': { rssMb: 402, heapMb: 226, sec: 39 },
  'apps/web/src/cli/ops-run.test.ts': { rssMb: 400, heapMb: 199, sec: 15 },
  'apps/web/src/logic/capstone.test.ts': { rssMb: 399, heapMb: 93, sec: 40 },
  'apps/web/src/logic/sensitivity.test.ts': { rssMb: 396, heapMb: 139, sec: 84 },
  'apps/web/src/logic/precision.test.ts': { rssMb: 395, heapMb: 207, sec: 18 },
  'apps/web/src/logic/hidden-window-coverage.test.ts': { rssMb: 374, heapMb: 97, sec: 28 },
  'packages/core/src/patience.test.ts': { rssMb: 370, heapMb: 129, sec: 24 },
  'apps/web/src/sandbox-store-dist.test.ts': { rssMb: 366, heapMb: 163, sec: 16 },
  'apps/web/src/logic/decision.test.ts': { rssMb: 361, heapMb: 87, sec: 23 },
  'apps/web/src/logic/curated-verdict-calibration.test.ts': { rssMb: 353, heapMb: 125, sec: 72 },
  'apps/web/src/logic/compare-auto.test.ts': { rssMb: 341, heapMb: 180, sec: 45 },
  'apps/web/src/logic/appointment-calib.test.ts': { rssMb: 340, heapMb: 140, sec: 25 },
  'apps/web/src/logic/run-length.test.ts': { rssMb: 333, heapMb: 106, sec: 24 },
  'packages/core/src/forkjoin.test.ts': { rssMb: 324, heapMb: 50, sec: 54 },
  'apps/web/src/cli/ops-robustness.test.ts': { rssMb: 319, heapMb: 152, sec: 8 },
  'apps/demo/src/ui/joints.test.ts': { rssMb: 297, heapMb: 64, sec: 19 },
  'packages/solver/src/fit.test.ts': { rssMb: 294, heapMb: 65, sec: 10 },
  'apps/web/src/logic/robustness-locks.test.ts': { rssMb: 153, heapMb: 50, sec: 6 },
  'apps/web/src/logic/ocel-exam.test.ts': { rssMb: 147, heapMb: 36, sec: 18 },
  // measured with `pnpm test:full --measure`: 540 MB ≤ 0.85 × 650 — light stage, but close to the edge
  'apps/web/src/contract/provenance-guard.test.ts': { rssMb: 540, heapMb: 289, sec: 120 },
  'apps/web/src/logic/u3p2-unread-voi.test.ts': { rssMb: 275, heapMb: 123, sec: 1 },
};

/** Heavy-stage threshold: a measured peak above this share of the light-stage file budget — headroom for measurement noise < 15 %. */
export const HEAVY_SHARE = 0.85;

/**
 * Heavy-stage files — EXACTLY the measured ones with peak RSS > `HEAVY_SHARE × LIGHT_FILE_MB` (locked by
 * `test-mem-budget.test.ts`: the list is derived from `MEASURED`, not written by hand). Paths are from the root,
 * with forward slashes. Every file must exist — otherwise a renamed file would silently return to the light stage.
 * Files heavy in TIME but light in memory (warehouse, compare-auto, precision.test) stay in the light stage: stage
 * time is handled by the queue (`vitest.sequencer.ts`).
 */
export const HEAVY_MEM_TESTS: readonly string[] = [
  'apps/web/src/logic/template-lock.biz-cafe.test.ts',
  'apps/web/src/logic/template-lock.biz-bank.test.ts',
  'apps/web/src/logic/precision-lock.test.ts',
  'apps/web/src/logic/template-lock.biz-workshop.test.ts',
  'apps/web/src/logic/template-lock.biz-clinic.test.ts',
  'apps/web/src/logic/telemetry-ceiling.test.ts',
];

export type Stage = 'light' | 'heavy';

export const STAGES: Record<Stage, { workers: number; fileMb: number; heapMb: number }> = {
  light: { workers: LIGHT_WORKERS, fileMb: LIGHT_FILE_MB, heapMb: LIGHT_HEAP_MB },
  heavy: { workers: HEAVY_WORKERS, fileMb: HEAVY_FILE_MB, heapMb: HEAVY_HEAP_MB },
};

/** Worst-case memory peak of a stage (MB): the main process + all workers at the file budget at the same time. */
export function stagePeakMb(stage: Stage): number {
  const s = STAGES[stage];
  return MAIN_MB + s.workers * s.fileMb;
}

/** Probe record: the file (from the root, forward slashes) and the peak RSS of its process, MB. */
export interface MemRecord {
  file: string;
  maxRssMb: number;
  /** peak used V8 heap as sampled by the probe, MB (a lower bound) */
  heapPeakMb?: number;
}

export interface MemViolation {
  file: string;
  why: string;
}

/**
 * Guard: every file of the stage left a record and stayed within the stage budget (`overrides` is a per-file
 * budget, should one ever be needed; empty — every file gets the stage budget). No record means the file crashed or
 * was killed before the end: that is a violation too (otherwise a file killed by the OS would look "within budget").
 */
export function checkMemRecords(
  stage: Stage, files: readonly string[], records: readonly MemRecord[], overrides: Readonly<Record<string, number>> = {},
  skipped: ReadonlySet<string> = new Set(),
): MemViolation[] {
  const byFile = new Map<string, MemRecord>();
  for (const r of records) {
    const prev = byFile.get(r.file);
    if (prev === undefined || r.maxRssMb > prev.maxRssMb) byFile.set(r.file, r);
  }
  const out: MemViolation[] = [];
  for (const f of files) {
    const r = byFile.get(f);
    const budget = overrides[f] ?? STAGES[stage].fileMb;
    // vitest does not call the probe's afterAll for a file where no test started (describe.skipIf without data,
    // a -t filter) — the record is legitimately missing; a file the reporter marked "skipped entirely" is not a violation
    if (r === undefined && skipped.has(f)) continue;
    if (r === undefined) { out.push({ file: f, why: 'нет записи пробы памяти — файл не дошёл до конца (упал, убит, не собран)' }); continue; }
    if (!(r.maxRssMb <= budget)) {
      out.push({ file: f, why: `пик RSS ${Math.round(r.maxRssMb)} МБ > бюджета стадии ${stage} ${budget} МБ — ${stage === 'light' ? `перенеси в HEAVY_MEM_TESTS (vitest.budget.ts)` : 'раздели файл или вынеси в медленный набор (*.slow.test.ts)'}` });
    }
  }
  return out;
}

/** Test file path → record key: relative to `root`, forward slashes. */
export function relKey(root: string, file: string): string {
  const r = root.replace(/\\/g, '/').replace(/\/$/, '');
  const f = file.replace(/\\/g, '/');
  return f.toLowerCase().startsWith(`${r.toLowerCase()}/`) ? f.slice(r.length + 1) : f;
}

/** A node of the vitest task tree (File/Suite/Test) — the subset the guard needs. */
export interface TaskLike {
  type?: string;
  mode?: string;
  filepath?: string;
  result?: { state?: string };
  tasks?: readonly TaskLike[];
}

/**
 * The file is skipped entirely: collected without error, has tests, and none of them is in run mode (skip/todo).
 * Vitest does not call afterAll from setupFiles for such a file, so the memory probe writes no record (e.g.
 * real-data.test.ts without test data used to produce "no probe record" and EXIT=1). A file that failed at
 * collection (`result.state === 'fail'`) or has no tests is NOT skipped: let the guard show it.
 */
export function isSkippedFile(file: TaskLike): boolean {
  if (file.result?.state === 'fail') return false;
  const leaves: TaskLike[] = [];
  const walk = (t: TaskLike): void => { if (t.tasks !== undefined && t.type !== 'test' && t.type !== 'custom') t.tasks.forEach(walk); else leaves.push(t); };
  (file.tasks ?? []).forEach(walk);
  return leaves.length > 0 && leaves.every((t) => t.mode === 'skip' || t.mode === 'todo');
}
