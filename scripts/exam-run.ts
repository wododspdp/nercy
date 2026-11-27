/**
 * Экзамен на открытых OCEL 2.0 (docs/exam): лог → JSON по docs/exam/output-schema.md.
 *
 *   node <tsx> scripts/exam-run.ts <log-name> <input.json> <out.json> [--analyst analyst.json | --analyst=analyst.json] [--check-input]
 *
 * --check-input (регламент criteria.md §10.8): только чтение лога и решений, без анализа; в выход — только input_check
 * с `passed`. Код: 0 — прошла, 3 — не прошла, 1 — лог не читается или внутренняя ошибка проверки, 2 — ошибка аргументов
 * (в т. ч. флаг, похожий на --check-input, но не он).
 *
 * Правила честности (criteria.md §10): на вход — ТОЛЬКО файл лога; имя лога идёт лишь в поле
 * `log` выхода, анализ его не читает. Здесь — только чтение и запись; сборка — logic/ocel-exam.ts.
 *
 * Контракт входа (docs/exam/rationale-input-contract.md, после ФИНАЛА-3): файл выхода пишется ВСЕГДА, если
 * известен путь выхода (третий позиционный аргумент). Сразу после разбора аргументов — заглушка «running»:
 * оборванный прогон оставляет файл. Решения аналитика, которые не прочитались, — причина в `input_check`.
 * Лог не читается или сборщик упал — файл с `input_check.fatal`, код 1. Позиционных меньше трёх — код 2.
 */
import { readFileSync, writeFileSync, renameSync, mkdirSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execSync } from 'node:child_process';
import { parseOcelReport } from '../apps/web/src/logic/ocel.ts';
import { examOutput, checkInputOnly } from '../apps/web/src/logic/ocel-exam.ts';

const USAGE = 'usage: exam-run.ts <log> <input.json> <out.json> [--analyst analyst.json] [--check-input]';
const args = process.argv.slice(2);
// повторное ревью: «похоже на флаг проверки» — и с длинным/коротким тире (автозамена при копировании)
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
    // ревью: опечатка флага проверки запускала ПОЛНЫЙ прогон с кодом 0 — по регламенту сошла бы за «прошла»
    console.error(`флаг «${x.split('=')[0]}» похож на --check-input, но не он — пишите ровно --check-input\n${USAGE}`);
    process.exit(2);
  } else if (x.startsWith('--')) {
    unknownFlags++;
    warnings.push(`неизвестный флаг «${x.split('=')[0]}» — пропущен`); // значение флага — не в выход
  } else pos.push(x);
}
// проверка входа обязана быть ровно командой финала плюс флаг: лишнее — отказ, а не «пропущено»
if (checkOnly && (unknownFlags > 0 || pos.length > 3)) { console.error(`--check-input: неизвестные флаги (${unknownFlags}) или лишние позиционные (${Math.max(0, pos.length - 3)}) — проверка не та команда\n${USAGE}`); process.exit(2); }
if (pos.length < 3) { console.error(`нужно 3 позиционных аргумента, получено ${pos.length} — путь выхода неизвестен\n${USAGE}`); process.exit(2); }
// ревью: лишние позиционные (например, значение чужого флага «--seed 3») — предупреждение, а не отказ без файла
if (pos.length > 3) warnings.push(`лишние позиционные аргументы пропущены: ${pos.length - 3}`); // значения — не в выход
const [logName, input, out] = pos as [string, string, string];
// ревью: заглушка пишется до чтения входа — путь выхода, совпавший с логом или решениями, затёр бы их
for (const [what, p] of [['лог', input], ['analyst.json', analystPath]] as const) {
  if (p !== undefined && resolve(p) === resolve(out)) { console.error(`путь выхода совпадает с входом (${what}) — вход не перезаписываю`); process.exit(2); }
}

/** атомарно: temp + rename — оборванная запись не оставит половину JSON */
function writeOut(obj: unknown): void {
  writeFileSync(`${out}.tmp`, JSON.stringify(obj, null, 1));
  renameSync(`${out}.tmp`, out);
}
/** UTF-8; BOM снимается; UTF-16 с BOM распознаётся (Блокнот, PowerShell 5.1) */
function readText(p: string): string {
  const b = readFileSync(p);
  if (b[0] === 0xff && b[1] === 0xfe) return b.subarray(2).toString('utf16le');
  if (b[0] === 0xfe && b[1] === 0xff) { const sw = Buffer.from(b.subarray(2)); sw.swap16(); return sw.toString('utf16le'); }
  const s = b.toString('utf8');
  return s.charCodeAt(0) === 0xfeff ? s.slice(1) : s;
}
/** причина без путей и содержимого: имя файла и позиция */
const FS_CODES: Record<string, string> = { ENOENT: 'файл не найден', EACCES: 'нет доступа', EPERM: 'нет доступа', EISDIR: 'это каталог', EBUSY: 'файл занят' };
const why = (e: unknown): string => {
  const code = (e as { code?: unknown })?.code;
  if (typeof code === 'string') return FS_CODES[code] ?? `ошибка файловой системы ${code}`;
  const msg = e instanceof Error ? e.message : String(e);
  const posm = /position (\d+)/.exec(msg);
  if (e instanceof SyntaxError) return `не JSON${posm ? ` (позиция ${posm[1]})` : ''}`;
  // ревью: ошибки разбора OCEL несут значения из лога (время, атрибуты, id) — оставляем только место
  return msg.replace(/«[^»]*»/g, '«…»').replace(/ = .*?(?= не подходит|$)/g, ' = …').replace(/[^\s'"]*[\\/][^\s'"]*/g, '…');
};

try { mkdirSync(dirname(resolve(out)), { recursive: true }); } catch (e) { warnings.push(`каталог выхода не создан: ${why(e)}`); }
let commit = 'unknown';
try {
  // ревью: коммит — из каталога ИНСТРУМЕНТА, а не текущего (он может быть чужим git-репозиторием)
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

// решения аналитика: файл не прочитан — не отказ прогона, а причина в input_check (зависимое — null)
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
