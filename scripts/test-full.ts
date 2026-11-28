/**
 * Full run with a memory budget — `pnpm test:full` (budget and stages: `vitest.budget.ts`).
 *
 *   pnpm test:full                        — the light stage, then heavy; the guard runs after each
 *   pnpm test:full --stage heavy [files…] — one stage (with filters — only those of its files)
 *   pnpm test:full --measure <files…>     — measurement: each file in its own process, one at a time; prints RSS
 *                                           peaks; the guard uses the HEAVY-stage budget (a heavier file must be split)
 *   --report <path.json>                  — write a summary (peaks per file, main process, violations)
 *
 * Exit ≠ 0: a test failed, a file went over the stage budget, a file left no probe record (killed/crashed before
 * the end; except files skipped entirely — the reporter accounts for those) or the main process exceeded `MAIN_MB`.
 * A selection that does not touch the stage is not an error. Test checks are the same as in `pnpm test`
 * (`vitest.full.config.ts`).
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { freemem, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  FREE_TARGET_MB, MAIN_MB, STAGES, checkMemRecords, relKey, stagePeakMb, type MemRecord, type MemViolation, type Stage,
} from '../vitest.budget.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const vitestBin = join(root, 'node_modules', 'vitest', 'vitest.mjs');
const argv = process.argv.slice(2);
const opt = (name: string): string | undefined => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
const measureAt = argv.indexOf('--measure');
const measureFiles = measureAt >= 0 ? argv.slice(measureAt + 1).filter((x) => !x.startsWith('--')) : [];
/** `--stage s <filters…>` — the stage restricted to these files (guard check on a selection); no filters — the whole stage */
const stageFilters = argv.filter((x, i) => !x.startsWith('--') && !['--stage', '--report'].includes(argv[i - 1] ?? '') && measureAt < 0);
const only = opt('--stage') as Stage | undefined;
const reportPath = opt('--report');

interface StageResult {
  stage: Stage | 'measure';
  exit: number;
  files: number;
  main: number | null;
  top: MemRecord[];
  violations: MemViolation[];
}

function vitest(args: string[], env: NodeJS.ProcessEnv, inherit: boolean): number {
  const r = spawnSync(process.execPath, [vitestBin, ...args], { cwd: root, env, stdio: inherit ? 'inherit' : 'pipe', encoding: 'utf-8' });
  if (!inherit && r.status !== 0) process.stderr.write(`${r.stdout ?? ''}${r.stderr ?? ''}`);
  return r.status ?? 1;
}

function runStage(stage: Stage | 'measure', filters: string[]): StageResult {
  const dir = mkdtempSync(join(tmpdir(), `ops-mem-${stage}-`));
  const env = { ...process.env, OPS_TEST_STAGE: stage, OPS_MEM_DIR: dir };
  const cfg = ['--config', 'vitest.full.config.ts'];
  const listPath = join(dir, 'list.json.txt');
  vitest(['list', ...cfg, '--filesOnly', '--json', listPath, ...filters], env, false);
  const files = existsSync(listPath) ? (JSON.parse(readFileSync(listPath, 'utf-8')) as Array<{ file: string }>).map((x) => relKey(root, x.file)) : [];
  console.log(`\n── стадия ${stage}: файлов ${files.length}; свободно ${Math.round(freemem() / 1048576)} МБ ──`);
  if (files.length === 0) {
    rmSync(dir, { recursive: true, force: true });
    // a filtered selection that missed the stage (e.g. `--stage heavy` with light files) is not an error; an entirely empty stage is
    const empty: MemViolation[] = filters.length > 0 ? [] : [{ file: `(стадия ${stage})`, why: 'нет ни одного файла — сбор сломан' }];
    console.log(filters.length > 0 ? '   выборка не задевает стадию — пропуск' : `   ⛔ ${empty[0]!.why}`);
    return { stage, exit: 0, files: 0, main: null, top: [], violations: empty };
  }
  const exit = vitest(['run', ...cfg, ...filters], env, true);
  const records: MemRecord[] = readdirSync(dir).filter((f) => /^\d+-\d+\.json$/.test(f))
    .map((f) => JSON.parse(readFileSync(join(dir, f), 'utf-8')) as MemRecord).map((r) => ({ ...r, file: relKey(root, r.file) }));
  const mainPath = join(dir, 'main.json');
  const mainRec = existsSync(mainPath) ? (JSON.parse(readFileSync(mainPath, 'utf-8')) as { maxRssMb: number; skipped?: string[] }) : null;
  const main = mainRec?.maxRssMb ?? null;
  const skipped = new Set((mainRec?.skipped ?? []).map((f) => relKey(root, f)));
  if (skipped.size > 0) console.log(`   пропущены целиком (ни один тест не запущен — записи пробы нет законно): ${[...skipped].join(', ')}`);
  const violations = checkMemRecords(stage === 'measure' ? 'heavy' : stage, files, records, {}, skipped);
  if (main === null) violations.push({ file: '(главный процесс)', why: 'нет записи репортера — прогон оборвался' });
  else if (main > MAIN_MB) violations.push({ file: '(главный процесс)', why: `пик RSS ${Math.round(main)} МБ > MAIN_MB ${MAIN_MB} МБ` });
  const top = [...records].sort((a, b) => b.maxRssMb - a.maxRssMb);
  console.log(`\n── память стадии ${stage}: главный процесс ${main === null ? '—' : Math.round(main)} МБ; пики файлов (МБ RSS / куча):`);
  for (const r of top.slice(0, stage === 'measure' ? top.length : 12)) console.log(`   ${String(Math.round(r.maxRssMb)).padStart(5)} / ${String(Math.round(r.heapPeakMb ?? 0)).padStart(4)}  ${r.file}`);
  for (const v of violations) console.log(`   ⛔ ${v.file}: ${v.why}`);
  rmSync(dir, { recursive: true, force: true });
  return { stage, exit, files: files.length, main, top, violations };
}

const free = Math.round(freemem() / 1048576);
console.log(`бюджет: цель — свободно ${FREE_TARGET_MB} МБ; худший пик light ${stagePeakMb('light')} МБ (${STAGES.light.workers}×${STAGES.light.fileMb} + главный ${MAIN_MB}), heavy ${stagePeakMb('heavy')} МБ; свободно сейчас ${free} МБ`);
if (free < Math.max(stagePeakMb('light'), stagePeakMb('heavy'))) console.log(`⚠ свободно меньше худшего пика стадии — прогон может упереться в память машины (бюджет файла это не изменит)`);

const results: StageResult[] = measureFiles.length > 0
  ? [runStage('measure', measureFiles)]
  : (only !== undefined ? [only] : (['light', 'heavy'] as const)).map((s) => runStage(s, stageFilters));

if (reportPath !== undefined) {
  const out = resolve(reportPath);
  writeFileSync(`${out}.tmp`, JSON.stringify({ free, results }, null, 2));
  renameSync(`${out}.tmp`, out);
}
const bad = results.filter((r) => r.exit !== 0 || r.violations.length > 0);
console.log(bad.length === 0 ? '\n✅ test:full — тесты зелёные, память в бюджете' : `\n⛔ test:full — ${bad.map((r) => `${r.stage}: exit ${r.exit}, нарушений бюджета ${r.violations.length}`).join('; ')}`);
process.exit(bad.length === 0 ? 0 : 1);
