/**
 * Exam on open OCEL 2.0 logs: log → JSON in the exam output schema.
 *
 *   node <tsx> scripts/exam-run.ts <log-name> <input.json> <out.json> [--analyst analyst.json | --analyst=analyst.json] [--check-input]
 *
 * --check-input: only reads the log and the analyst decisions, no analysis; the output holds only input_check
 * with `passed`. Exit code: 0 — passed, 3 — failed, 1 — the log is unreadable or the check failed internally,
 * 2 — argument error (including a flag that looks like --check-input but is not).
 *
 * Fairness rules: the input is ONLY the log file; the log name goes only into the `log` field of the output,
 * the analysis never reads it. This file only reads and writes; the assembly lives in logic/ocel-exam.ts.
 *
 * Input contract: the output file is ALWAYS written when the output path is known (the third positional
 * argument). Right after argument parsing a "running" stub is written, so an interrupted run still leaves a file.
 * Analyst decisions that could not be read become a reason in `input_check`. If the log is unreadable or the
 * builder crashed — a file with `input_check.fatal`, exit code 1. Fewer than three positionals — exit code 2.
 */
import { readFileSync, writeFileSync, renameSync, mkdirSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execSync } from 'node:child_process';
import { parseOcelReport } from '../apps/web/src/logic/ocel.ts';
import { examOutput, checkInputOnly } from '../apps/web/src/logic/ocel-exam.ts';

const USAGE = 'usage: exam-run.ts <log> <input.json> <out.json> [--analyst analyst.json] [--check-input]';
const args = process.argv.slice(2);
// "looks like the check flag" also covers long/short dashes (autocorrect when copy-pasting)
const LIKE_CHECK = /^[-\u2010-\u2015\u2212]+check[-_ \u2010-\u2015]?input/i;
let unknownFlags = 0;
const warnings: string[] = [];
let analystPath: string | undefined;
let analystFlagEmpty = false;
let checkOnly = false;
const pos: string[] = [];
for (let i = 0; i < args.length; i++) {
  const x = args[i]!;
  if (x === '--analyst') {
    const p = args[i + 1];
    if (p !== undefined && LIKE_CHECK.test(p)) { console.error(`после --analyst стоит «${p.split('=')[0]}» вместо пути к решениям\n${USAGE}`); process.exit(2); }
    if (p === undefined || p.startsWith('--')) analystFlagEmpty = true;
    else { if (analystPath !== undefined) warnings.push(`--analyst повторён — взят последний: ${basename(p)}`); analystPath = p; i++; }
  } else if (x.startsWith('--analyst=')) {
    if (analystPath !== undefined) warnings.push('--analyst повторён — взят последний');
    analystPath = x.slice('--analyst='.length);
  } else if (x === '--check-input') {
    checkOnly = true;
  } else if (LIKE_CHECK.test(x)) {
    // a typo in the check flag used to start a FULL run with exit code 0 — which would pass for "passed"
    console.error(`флаг «${x.split('=')[0]}» похож на --check-input, но не он — пишите ровно --check-input\n${USAGE}`);
    process.exit(2);
  } else if (x.startsWith('--')) {
    unknownFlags++;
    warnings.push(`неизвестный флаг «${x.split('=')[0]}» — пропущен`); // the flag value is not echoed to the output
  } else pos.push(x);
}
// an input check must be exactly the final command plus the flag: anything extra is a refusal, not "skipped"
if (checkOnly && (unknownFlags > 0 || pos.length > 3)) { console.error(`--check-input: неизвестные флаги (${unknownFlags}) или лишние позиционные (${Math.max(0, pos.length - 3)}) — проверка не та команда\n${USAGE}`); process.exit(2); }
if (pos.length < 3) { console.error(`нужно 3 позиционных аргумента, получено ${pos.length} — путь выхода неизвестен\n${USAGE}`); process.exit(2); }
// extra positionals (e.g. the value of a foreign flag "--seed 3") are a warning, not a refusal without a file
if (pos.length > 3) warnings.push(`лишние позиционные аргументы пропущены: ${pos.length - 3}`); // values are not echoed to the output
const [logName, input, out] = pos as [string, string, string];
// the stub is written before the input is read — an output path equal to the log or the decisions would overwrite them
for (const [what, p] of [['лог', input], ['analyst.json', analystPath]] as const) {
  if (p !== undefined && resolve(p) === resolve(out)) { console.error(`путь выхода совпадает с входом (${what}) — вход не перезаписываю`); process.exit(2); }
}

/** atomic: temp + rename — an interrupted write never leaves half a JSON */
function writeOut(obj: unknown): void {
  writeFileSync(`${out}.tmp`, JSON.stringify(obj, null, 1));
  renameSync(`${out}.tmp`, out);
}
/** UTF-8; the BOM is stripped; UTF-16 with a BOM is recognised (Notepad, PowerShell 5.1) */
function readText(p: string): string {
  const b = readFileSync(p);
  if (b[0] === 0xff && b[1] === 0xfe) return b.subarray(2).toString('utf16le');
  if (b[0] === 0xfe && b[1] === 0xff) { const sw = Buffer.from(b.subarray(2)); sw.swap16(); return sw.toString('utf16le'); }
  const s = b.toString('utf8');
  return s.charCodeAt(0) === 0xfeff ? s.slice(1) : s;
}
/** a reason without paths or contents: the file name and position */
const FS_CODES: Record<string, string> = { ENOENT: 'файл не найден', EACCES: 'нет доступа', EPERM: 'нет доступа', EISDIR: 'это каталог', EBUSY: 'файл занят' };
const why = (e: unknown): string => {
  const code = (e as { code?: unknown })?.code;
  if (typeof code === 'string') return FS_CODES[code] ?? `ошибка файловой системы ${code}`;
  const msg = e instanceof Error ? e.message : String(e);
  const posm = /position (\d+)/.exec(msg);
  if (e instanceof SyntaxError) return `не JSON${posm ? ` (позиция ${posm[1]})` : ''}`;
  // OCEL parse errors carry values from the log (time, attributes, ids) — keep only the location
  return msg.replace(/«[^»]*»/g, '«…»').replace(/ = .*?(?= не подходит|$)/g, ' = …').replace(/[^\s'"]*[\\/][^\s'"]*/g, '…');
};

try { mkdirSync(dirname(resolve(out)), { recursive: true }); } catch (e) { warnings.push(`каталог выхода не создан: ${why(e)}`); }
let commit = 'unknown';
try {
  // the commit is taken from the TOOL's directory, not the current one (which may be someone else's git repository)
  commit = execSync('git rev-parse HEAD', { cwd: dirname(fileURLToPath(import.meta.url)), stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
} catch { warnings.push('git rev-parse не сработал — коммит неизвестен'); }
for (const w of warnings) console.error(`⚠ ${w}`);
const t0 = Date.now();
const stub = { schema_version: '1.1', log: logName, tool: { name: 'ops-architect', version: '0.0.0', commit }, run: { input_file: basename(input) } };
writeOut({ ...stub, input_check: { status: 'running', analyst_status: 'none', errors: [], warnings, refused: [] } });

function fatal(msg: string): never {
  console.error(`⛔ ${msg}`);
  writeOut({ ...stub, input_check: { ...(checkOnly ? { check_only: true, passed: false } : {}), fatal: msg, analyst_status: 'unknown', errors: [msg], warnings, refused: [] } });
  process.exit(1);
}

let parsed: ReturnType<typeof parseOcelReport>;
try { parsed = parseOcelReport(readText(input)); } catch (e) { fatal(`лог не читается: ${why(e)}`); }

// analyst decisions: an unreadable file is not a run failure but a reason in input_check (dependent fields — null)
let analyst: unknown;
const inputErrors: string[] = [];
if (analystFlagEmpty && analystPath === undefined) inputErrors.push('--analyst без пути — решения не прочитаны');
if (analystPath !== undefined) {
  try { analyst = JSON.parse(readText(analystPath)); } catch (e) { inputErrors.push(`analyst.json не прочитан (${basename(analystPath)}): ${why(e)}`); }
} else if (!analystFlagEmpty) {
  console.error('⚠ без --analyst: главный тип, ресурсы и «не случай» не подтверждены — зависимые разделы не посчитаны (requires_confirmation)');
}

if (checkOnly) {
  let ic: ReturnType<typeof checkInputOnly>;
  try { ic = checkInputOnly(parsed!.ocel, parsed!.report, analyst, inputErrors); } catch (e) { fatal(`внутренняя ошибка проверки входа: ${why(e)}`); }
  writeOut({ ...stub, input_check: { ...ic!, warnings: [...warnings, ...ic!.warnings] } });
  for (const e of ic!.errors) console.error(`⛔ ${e}`);
  for (const w of [...ic!.warnings, ...ic!.import_warnings]) console.error(`⚠ ${w}`);
  console.log(out, 'проверка входа:', ic!.passed ? 'ПРОШЛА' : 'НЕ ПРОШЛА', 'решения:', ic!.analyst_status, `${Date.now() - t0} мс`);
  process.exit(ic!.passed ? 0 : 3);
}

let res: ReturnType<typeof examOutput>;
try { res = examOutput(parsed!.ocel, parsed!.report, { log: logName, commit, input: basename(input) }, analyst, inputErrors); } catch (e) { fatal(`внутренняя ошибка сборщика: ${why(e)}`); }
writeOut({ ...res!, input_check: { ...res!.input_check, warnings: [...warnings, ...res!.input_check.warnings] } });
for (const e of res!.input_check.errors) console.error(`⛔ ${e}`);
for (const w of res!.input_check.warnings) console.error(`⚠ ${w}`);
for (const r of res!.input_check.refused) console.error(`∅ ${r.section}: ${r.reason}`);
console.log(out, 'главный тип:', res!['2_map'].main_object_type, 'решения:', res!.input_check.analyst_status, 'аномалий:', res!['5_anomalies']?.length ?? null, 'петель:', res!['8_loops']?.length ?? null, `${Date.now() - t0} мс`);
