/**
 * U2-П8 (этап 0, 26.11): БЮДЖЕТ ПАМЯТИ полного прогона — `pnpm test:full` (`scripts/test-full.mjs`).
 *
 * 🔴 Что было. `npx vitest run --minWorkers=1 --maxWorkers=2` из корня на машине с 3–4 ГБ свободной памяти
 * убивался системой («Worker exited unexpectedly» на template-lock.biz-cafe, 26.11, лог full_u1b): два тяжёлых
 * файла шли одновременно, у воркера не было потолка кучи, и ни один тест не говорил, какой файл сколько ест.
 *
 * Теперь полный прогон — ДВЕ стадии подряд (одна `vitest run` на стадию):
 *   · light — все файлы, кроме `HEAVY_MEM_TESTS`, `LIGHT_WORKERS` воркеров, у каждого потолок кучи `LIGHT_HEAP_MB`;
 *   · heavy — `HEAVY_MEM_TESTS` строго по одному (`fileParallelism: false`), потолок кучи `HEAVY_HEAP_MB`.
 * В обеих — pool `forks` + `isolate` (каждый файл — свой процесс, память файла уходит вместе с ним) и проба
 * `scripts/test-mem-probe.ts`: пиковый RSS процесса файла (`process.resourceUsage().maxRSS`) → JSON. Сторож
 * (`checkMemRecords`) после стадии сверяет пики с бюджетом стадии и роняет прогон, если файл вышел за бюджет
 * или не оставил записи (упал/убит раньше конца).
 *
 * Арифметика цели «полный прогон при ~2,5 ГБ свободной» — `stagePeakMb`, замок — `test-mem-budget.test.ts`.
 * Числа бюджета — из ЗАМЕРА по одному файлу (`pnpm test:full --measure <файлы>`), см. `MEASURED`.
 */

/** Цель: полный прогон проходит при столько свободной памяти (МБ). */
export const FREE_TARGET_MB = 2500;
/**
 * Главный процесс vitest (Vite-сервер, граф модулей, репортер). Замер 26.11: 275–350 МБ на 8–18 файлах; на полном
 * списке (544) не замерен — 2× запаса, превышение ловит сторож (`scripts/test-mem-reporter.ts`).
 */
export const MAIN_MB = 700;

/** Лёгкая стадия: воркеров и бюджет пика RSS одного файла (МБ). */
export const LIGHT_WORKERS = 2;
export const LIGHT_FILE_MB = 650;
/** Тяжёлая стадия: один воркер, бюджет пика RSS одного файла (МБ). */
export const HEAVY_WORKERS = 1;
export const HEAVY_FILE_MB = 1500;

/**
 * Потолок кучи V8 воркера (`--max-old-space-size`, МБ). Куча — часть RSS (ещё код, буферы, стек), поэтому потолок
 * ниже бюджета RSS: файл, раздувший кучу, падает «JavaScript heap out of memory» СВОИМ именем, а не уносит систему.
 */
export const LIGHT_HEAP_MB = 512;
export const HEAVY_HEAP_MB = 1280;

/**
 * ЗАМЕР 26.11 (U2-П8, `pnpm test:full --measure <файлы>`: каждый файл своим процессом, по одному, потолок кучи тяжёлой
 * стадии; машина под нагрузкой соседних агентов, свободно 0,5–1,2 ГБ). Пик RSS процесса файла / пик кучи V8, МБ.
 * Тяжёлые по времени из полного прогона 26.11 (лог full_u1b, 544 файла, 1367 с при 2 воркерах) + 18 следующих по
 * времени. Главный процесс: 275 МБ (8 файлов), 350 МБ (18 файлов) — на полном списке НЕ замерен (`MAIN_MB` с запасом,
 * его стережёт репортер при полном прогоне).
 * 🔴 Причина убийства 26.11: кафе (1177) и банк (1070) одновременно — 2,25 ГБ одних воркеров при 3–4 ГБ свободной
 * под нагрузкой соседей. Порознь каждый — в бюджете тяжёлой стадии.
 */
export const MEASURED: Readonly<Record<string, { rssMb: number; heapMb: number; sec: number }>> = {
  'apps/web/src/logic/template-lock.biz-cafe.test.ts': { rssMb: 1177, heapMb: 946, sec: 294 },
  'apps/web/src/logic/template-lock.biz-bank.test.ts': { rssMb: 1070, heapMb: 830, sec: 346 },
  'apps/web/src/logic/precision-lock.test.ts': { rssMb: 664, heapMb: 459, sec: 174 },
  'apps/web/src/logic/template-lock.biz-workshop.test.ts': { rssMb: 610, heapMb: 355, sec: 104 },
  'apps/web/src/logic/template-lock.biz-clinic.test.ts': { rssMb: 556, heapMb: 386, sec: 37 },
  // замер 26.11 после U2 (полный test:full упал по куче 512 МБ в light): 1031 МБ RSS / 844 МБ кучи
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
  // U3-П2: замер 27.11 (`pnpm test:full --measure`) — сторож 540 МБ ≤ 0,85 × 650: лёгкая стадия, но у края
  'apps/web/src/contract/provenance-guard.test.ts': { rssMb: 540, heapMb: 289, sec: 120 },
  'apps/web/src/logic/u3p2-unread-voi.test.ts': { rssMb: 275, heapMb: 123, sec: 1 },
};

/** Порог тяжёлой стадии: замеренный пик выше этой доли бюджета файла лёгкой стадии — запас под шум замера < 15 %. */
export const HEAVY_SHARE = 0.85;

/**
 * Файлы тяжёлой стадии — РОВНО замеренные с пиком RSS > `HEAVY_SHARE × LIGHT_FILE_MB` (замок в
 * `test-mem-budget.test.ts`: список выводится из `MEASURED`, не руками). Путь — от корня, прямой слэш. Каждый файл
 * обязан существовать — иначе переименованный файл молча вернётся в лёгкую стадию. Тяжёлые по ВРЕМЕНИ, но лёгкие по
 * памяти (склад, compare-auto, precision.test) — в лёгкой стадии: время стадии считает очередь (`vitest.sequencer.ts`).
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

/** Худший пик памяти стадии (МБ): главный процесс + все воркеры на бюджете файла одновременно. */
export function stagePeakMb(stage: Stage): number {
  const s = STAGES[stage];
  return MAIN_MB + s.workers * s.fileMb;
}

/** Запись пробы: файл (от корня, прямой слэш) и пик RSS его процесса, МБ. */
export interface MemRecord {
  file: string;
  maxRssMb: number;
  /** пик использованной кучи V8 по выборке пробы, МБ (приближение снизу) */
  heapPeakMb?: number;
}

export interface MemViolation {
  file: string;
  why: string;
}

/**
 * Сторож: каждый файл стадии оставил запись и не вышел за бюджет стадии (`overrides` — бюджет отдельного файла,
 * если когда-нибудь понадобится; пусто — у всех бюджет стадии). Нет записи — файл упал/убит до конца: это тоже
 * нарушение (иначе убитый системой файл выглядел бы «в бюджете»).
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
    // файл, где не запустился ни один тест (describe.skipIf без данных, фильтр -t), vitest не зовёт afterAll пробы —
    // записи нет законно; отчитанный репортером как «пропущен целиком» в нарушения не идёт
    if (r === undefined && skipped.has(f)) continue;
    if (r === undefined) { out.push({ file: f, why: 'нет записи пробы памяти — файл не дошёл до конца (упал, убит, не собран)' }); continue; }
    if (!(r.maxRssMb <= budget)) {
      out.push({ file: f, why: `пик RSS ${Math.round(r.maxRssMb)} МБ > бюджета стадии ${stage} ${budget} МБ — ${stage === 'light' ? `перенеси в HEAVY_MEM_TESTS (vitest.budget.ts)` : 'раздели файл или вынеси в медленный набор (*.slow.test.ts)'}` });
    }
  }
  return out;
}

/** Путь файла теста → ключ записи: от корня `root`, прямой слэш. */
export function relKey(root: string, file: string): string {
  const r = root.replace(/\\/g, '/').replace(/\/$/, '');
  const f = file.replace(/\\/g, '/');
  return f.toLowerCase().startsWith(`${r.toLowerCase()}/`) ? f.slice(r.length + 1) : f;
}

/** Узел дерева задач vitest (File/Suite/Test) — нужное сторожу подмножество. */
export interface TaskLike {
  type?: string;
  mode?: string;
  filepath?: string;
  result?: { state?: string };
  tasks?: readonly TaskLike[];
}

/**
 * Файл пропущен целиком: собран без ошибки, тесты в нём есть и ни один не в режиме запуска (skip/todo). Такому файлу
 * vitest не вызывает afterAll из setupFiles — проба памяти не пишет запись (ревью u2p8: real-data.test.ts без
 * test-data давал «нет записи пробы» и EXIT=1). Файл, упавший при сборе (`result.state === 'fail'`), или без тестов —
 * НЕ пропущен: пусть сторож его покажет.
 */
export function isSkippedFile(file: TaskLike): boolean {
  if (file.result?.state === 'fail') return false;
  const leaves: TaskLike[] = [];
  const walk = (t: TaskLike): void => { if (t.tasks !== undefined && t.type !== 'test' && t.type !== 'custom') t.tasks.forEach(walk); else leaves.push(t); };
  (file.tasks ?? []).forEach(walk);
  return leaves.length > 0 && leaves.every((t) => t.mode === 'skip' || t.mode === 'todo');
}
