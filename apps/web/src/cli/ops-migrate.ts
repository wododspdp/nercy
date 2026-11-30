/**
 * `ops migrate` — a 0.x designer file → a 1.0 model package with what the owner used to add to the JSON by hand:
 *
 *   ops migrate <net-0.x.json> --out <package.json> [--time-unit minute|hour|day|week] [--currency ₾]
 *                              [--meta <sibling.meta.json>] [--departments-draft]
 *
 * - `--time-unit` → `costs.unitsPerWeek` (hour — 168): the summary stops printing a generic "time unit"; a different
 *   unit already recorded is refused (no silent rewrite).
 * - `--currency` → `costs.currency` — the money label (label only: no price appears or changes).
 * - `.meta.json` next to the file (or `--meta`): number marks in the `params` form (like `net.params`: tag, lo, hi,
 *   sources) are transferred by the same parser as import, only where the number has no mark; simple fields
 *   (string/number/boolean) become one "build information" assumption; nested objects are named, not transferred.
 * - `--departments-draft` — a departments draft by step "families" (`people[].family`): one department per family, a
 *   person goes to the family where they have the most skills. A department is not physics: the engine input (and
 *   the run numbers) stay the same.
 *
 * Engine numbers are untouched: only labels and the time unit enter the model (`hashableNet` without descriptions is the same).
 */
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { envelope, opsMeta, issue, warnIssue, type OpsDoc, type OpsIssue } from './envelope.js';
import { emitArtifactEnvelope, outPathError } from './ops-run.js';
import { importSandbox, SANDBOX_EXPORT_KIND, SANDBOX_EXPORT_VERSION, type SandboxNet, type PeopleExport } from '../logic/sandbox.js';
import { migrate, PACKAGE_KIND, type TimeUnit } from '../contract/migrate.js';
import { paramValue } from '../logic/param-marks.js';
import { getLang, tr } from '@ops/core';

export const TIME_UNIT_PER_WEEK: Record<TimeUnit, number> = { minute: 10080, hour: 168, day: 7, week: 1 };
const UNIT_WORD_RU: Record<TimeUnit, string> = { minute: 'минута', hour: 'час', day: 'день', week: 'неделя' };
const UNIT_WORD_EN: Record<TimeUnit, string> = { minute: 'minute', hour: 'hour', day: 'day', week: 'week' };
const unitWord = (u: TimeUnit): string => (getLang() === 'en' ? UNIT_WORD_EN : UNIT_WORD_RU)[u];

export interface MigrateArgs {
  timeUnit?: TimeUnit;
  currency?: string;
  /** text of the accompanying `.meta.json` and its file name */
  meta?: { text: string; file: string };
  departmentsDraft?: boolean;
  /** for reproducibility (tests); absent — file name and current time */
  packageId?: string;
  createdAt?: string;
}

export interface MigrateResult {
  format: 'package';
  timeUnit: TimeUnit;
  timeUnitSource: 'file' | 'flag' | 'assumed';
  currency: string | null;
  /** what was done, in words, in order */
  changes: string[];
  meta: null | { file: string; adoptedMarks: string[]; keptMarks: string[]; unknownMarks: string[]; facts: string[]; notCarried: string[]; skipped: Array<{ field: string; why: string }> };
  departmentsDraft: null | Array<{ id: string; title: string; stations: string[]; people: string[] }>;
}

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);

/** Latin letters/digits for a department id from the family name; empty — d<n> */
const slug = (s: string, n: number): string => {
  const t = s.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  return t !== '' ? t : `d${n}`;
};

/** Departments draft by step families. Empty — no families. Departments already exist — left alone (null). */
export function departmentsDraftOf(net: SandboxNet, people: PeopleExport): MigrateResult['departmentsDraft'] {
  if ((net.departments ?? []).length > 0) return null;
  const fam = new Map<string, string>();
  for (const st of net.stations) { const f = people[st.id]?.family?.trim(); if (f !== undefined && f !== '') fam.set(st.id, f); }
  const titles = [...new Set(fam.values())];
  const used = new Set<string>();
  const idOf = new Map<string, string>();
  titles.forEach((t, i) => {
    let id = slug(t, i + 1);
    while (used.has(id)) id = `${id}_${i + 1}`;
    used.add(id); idOf.set(t, id);
  });
  const out = titles.map((t) => ({ id: idOf.get(t)!, title: t, stations: [...fam.entries()].filter(([, f]) => f === t).map(([s]) => s), people: [] as string[] }));
  for (const r of net.resources ?? []) {
    const count = new Map<string, number>();
    // skill > 0 is guaranteed by import (the file format rejects skill 0)
    for (const st of Object.keys(r.skills ?? {})) { const f = fam.get(st); if (f !== undefined) count.set(f, (count.get(f) ?? 0) + 1); }
    let best: string | null = null;
    for (const t of titles) if ((count.get(t) ?? 0) > 0 && (best === null || count.get(t)! > count.get(best)!)) best = t;
    if (best !== null) out.find((d) => d.title === best)!.people.push(r.id);
  }
  return out;
}

/**
 * A .meta.json field name that looks like a secret or personal data: a word of the name (camelCase / snake_case /
 * kebab) from the list — or a "strong" word anywhere in the name (`apitoken`). Whole words only: "hotel", "planning" are not "tel", "inn".
 */
const SENSITIVE_WORD = /^(tokens?|keys?|apikey|secrets?|pass|passwords?|passwd|pwd|auth|authorization|cookies?|session|credentials?|bearer|e?mails?|phones?|tel|telephone|mobile|authors?|owners?|users?|username|login|names?|fullname|contacts?|address|iban|card|account|passport|inn|snils)$/;
const SENSITIVE_PART = /(token|secret|password|passwd|apikey|cookie|credential|bearer|email)/;
const sensitiveKey = (key: string): boolean => {
  const words = key.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/).filter((w) => w !== '');
  return words.some((w) => SENSITIVE_WORD.test(w)) || SENSITIVE_PART.test(key.toLowerCase());
};
const SENSITIVE_VALUE: Array<[RegExp, string, string]> = [
  [/eyJ[A-Za-z0-9_-]{8,}/, 'значение похоже на JWT', 'the value looks like a JWT'],
  [/(^|[^A-Za-z0-9])(sk-|gh[pousr]_|AIza|xox[abp]-)/, 'значение похоже на ключ API', 'the value looks like an API key'],
  [/-----BEGIN/, 'значение похоже на закрытый ключ', 'the value looks like a private key'],
  [/[^\s@]+@[^\s@]+\.[^\s@]+/, 'значение похоже на e-mail', 'the value looks like an e-mail'],
  [/^(?=(?:\D*\d){9})\+?[\d\s()-]+$/, 'значение похоже на телефон', 'the value looks like a phone number'], // ≥ 9 digits: a date like "2026-11-24" is not a phone number
  [/^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/, 'значение похоже на номер счёта (IBAN)', 'the value looks like an account number (IBAN)'],
  [/^(?=.*\d)(?=.*[A-Za-z])[A-Za-z0-9_+/=-]{24,}$/, 'значение похоже на ключ или токен', 'the value looks like a key or a token'],
];

/** Reason not to transfer a .meta.json field (secret / personal data) or null. The value never gets into the reason. */
export function sensitiveMetaField(key: string, value: unknown): string | null {
  if (sensitiveKey(key)) return tr('имя поля', 'field name');
  if (typeof value !== 'string') return null;
  for (const [re, ru, en] of SENSITIVE_VALUE) if (re.test(value.trim())) return tr(ru, en);
  return null;
}

/** FS-free: 0.x text (+ options) → 1.0 package and a summary in words, or a refusal. */
export function opsMigrateApply(text: string, file: string, a: MigrateArgs): { doc: OpsDoc<MigrateResult>; pkgText?: string } {
  const meta = opsMeta('migrate', { file: basename(file), ...(a.timeUnit !== undefined ? { timeUnit: a.timeUnit } : {}), ...(a.currency !== undefined ? { currency: a.currency } : {}) });
  const refuse = (code: string, t: string, path = '/', hint?: string): { doc: OpsDoc<MigrateResult> } => ({ doc: envelope('invalid', meta, [issue(code, t, path, hint)]) });
  let raw: unknown;
  try { raw = JSON.parse(text); } catch (e) { return refuse('L000_SHAPE', tr(`файл не JSON: ${e instanceof Error ? e.message : String(e)}`, `the file is not JSON: ${e instanceof Error ? e.message : String(e)}`)); }
  if (!isObj(raw)) return refuse('L000_SHAPE', tr('ожидался объект файла конструктора 0.x', 'a 0.x designer file object was expected'));
  if (raw['kind'] === PACKAGE_KIND) return refuse('E_MIGRATE', tr('это уже пакет модели 1.0 — переводить нечего', 'this is already a 1.0 model package: nothing to convert'), '/kind', tr('единицу и валюту пакета задают в model.costs (contract/recipes.md)', 'the package unit and currency are set in model.costs (contract/recipes.md)'));
  if (raw['kind'] !== SANDBOX_EXPORT_KIND || !isObj(raw['net'])) return refuse('L000_SHAPE', tr(`ожидался файл конструктора 0.x (kind «${SANDBOX_EXPORT_KIND}», поле net)`, `a 0.x designer file was expected (kind "${SANDBOX_EXPORT_KIND}", field net)`), '/kind');
  const warnings: OpsIssue[] = [];
  const changes: string[] = [];
  const rawNet = raw['net'] as Record<string, unknown>;
  const fileParams = isObj(rawNet['params']) ? rawNet['params'] : {};

  // marks from .meta.json — before import: they are parsed by the same import as the file's marks
  let metaRes: MigrateResult['meta'] = null;
  if (a.meta !== undefined) {
    let m: unknown;
    try { m = JSON.parse(a.meta.text); } catch (e) { return refuse('E_META', tr(`${a.meta.file}: не JSON (${e instanceof Error ? e.message : String(e)})`, `${a.meta.file}: not JSON (${e instanceof Error ? e.message : String(e)})`)); }
    if (!isObj(m)) return refuse('E_META', tr(`${a.meta.file}: ожидался объект`, `${a.meta.file}: an object was expected`));
    const adopted: string[] = []; const kept: string[] = [];
    const add: Record<string, unknown> = {};
    if (isObj(m['params'])) {
      for (const [p, mark] of Object.entries(m['params'])) {
        if (fileParams[p] !== undefined) kept.push(p); else { add[p] = mark; adopted.push(p); }
      }
    }
    if (adopted.length > 0) rawNet['params'] = { ...fileParams, ...add };
    const facts: string[] = []; const notCarried: string[] = []; const skipped: Array<{ field: string; why: string }> = [];
    for (const [k, v] of Object.entries(m)) {
      if (k === 'params') continue;
      // .meta.json is picked up automatically — a secret or personal data in plain text must not get into the package
      const why = sensitiveMetaField(k, v);
      if (why !== null) { skipped.push({ field: k, why }); continue; }
      if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') facts.push(`${k}=${String(v)}`);
      else if (v !== null) notCarried.push(k);
    }
    metaRes = { file: basename(a.meta.file), adoptedMarks: adopted.sort(), keptMarks: kept.sort(), unknownMarks: [], facts, notCarried, skipped };
  }

  let imp: ReturnType<typeof importSandbox>;
  try { imp = importSandbox(JSON.stringify(raw)); } catch (e) { return refuse('L000_SHAPE', tr(`сеть не загружена: ${e instanceof Error ? e.message : String(e)}`, `the network is not loaded: ${e instanceof Error ? e.message : String(e)}`)); }
  for (const w of imp.warnings) warnings.push(warnIssue('E_IMPORT', w));
  const net: SandboxNet = structuredClone(imp.net);
  if (metaRes !== null) {
    // a mark that import dropped (no such number / malformed) is not "transferred"
    // (import keeps a well-formed mark even without a number — "NOPE.serviceMean"; such a mark is not taken from .meta.json)
    const lands = (p: string): boolean => net.params?.[p] !== undefined && paramValue(net, p) !== undefined;
    metaRes.unknownMarks = metaRes.adoptedMarks.filter((p) => !lands(p));
    for (const p of metaRes.unknownMarks) if (net.params?.[p] !== undefined) delete net.params[p];
    metaRes.adoptedMarks = metaRes.adoptedMarks.filter(lands);
    if (metaRes.adoptedMarks.length > 0) changes.push(tr(`метки из ${metaRes.file}: ${metaRes.adoptedMarks.join(', ')}`, `marks from ${metaRes.file}: ${metaRes.adoptedMarks.join(', ')}`));
    for (const p of metaRes.keptMarks) warnings.push(warnIssue('E_META', tr(`${metaRes.file}: метка «${p}» не перенесена — в файле у числа своя метка`, `${metaRes.file}: mark "${p}" is not moved: the number has its own mark in the file`), `/params/${p}`));
    for (const p of metaRes.unknownMarks) warnings.push(warnIssue('E_META', tr(`${metaRes.file}: метка «${p}» не перенесена — такого числа в модели нет или форма метки битая`, `${metaRes.file}: mark "${p}" is not moved: the model has no such number or the mark shape is broken`), `/params/${p}`));
    if (metaRes.notCarried.length > 0) warnings.push(warnIssue('E_META', tr(`${metaRes.file}: вложенные сведения не перенесены (в пакете для них нет места): ${metaRes.notCarried.join(', ')}`, `${metaRes.file}: nested facts are not moved (the package has no place for them): ${metaRes.notCarried.join(', ')}`)));
    if (metaRes.skipped.length > 0) warnings.push(warnIssue('E_META', tr(`${metaRes.file}: не перенесены — похоже на секрет или персональные данные (значения не печатаем): ${metaRes.skipped.map((x) => `${x.field} (${x.why})`).join(', ')}`, `${metaRes.file}: not moved, looks like a secret or personal data (values are not printed): ${metaRes.skipped.map((x) => `${x.field} (${x.why})`).join(', ')}`)));
  }

  // time unit: from the file, from the flag, or the "hour" assumption (as in migrate)
  const have = net.costs?.unitsPerWeek;
  const fileUnit = (Object.keys(TIME_UNIT_PER_WEEK) as TimeUnit[]).find((u) => TIME_UNIT_PER_WEEK[u] === have);
  let timeUnit: TimeUnit;
  let timeUnitSource: MigrateResult['timeUnitSource'];
  if (a.timeUnit !== undefined) {
    if (have !== undefined && have !== TIME_UNIT_PER_WEEK[a.timeUnit]) {
      return refuse('E_MIGRATE', tr(`--time-unit ${a.timeUnit}: в файле уже записано costs.unitsPerWeek = ${have}${fileUnit !== undefined ? ` (${UNIT_WORD_RU[fileUnit]})` : ''} — молча не переписываем`, `--time-unit ${a.timeUnit}: the file already has costs.unitsPerWeek = ${have}${fileUnit !== undefined ? ` (${unitWord(fileUnit)})` : ''}; not overwritten silently`), '/net/costs/unitsPerWeek', tr('уберите флаг или поправьте файл', 'remove the flag or fix the file'));
    }
    if (have === undefined) { net.costs = { ...(net.costs ?? {}), unitsPerWeek: TIME_UNIT_PER_WEEK[a.timeUnit] }; changes.push(tr(`единица времени — ${UNIT_WORD_RU[a.timeUnit]} (costs.unitsPerWeek = ${TIME_UNIT_PER_WEEK[a.timeUnit]})`, `time unit: ${unitWord(a.timeUnit)} (costs.unitsPerWeek = ${TIME_UNIT_PER_WEEK[a.timeUnit]})`)); }
    timeUnit = a.timeUnit; timeUnitSource = have === undefined ? 'flag' : 'file';
  } else if (fileUnit !== undefined) { timeUnit = fileUnit; timeUnitSource = 'file'; } else {
    timeUnit = 'hour'; timeUnitSource = 'assumed';
    warnings.push(warnIssue('E_TIME_UNIT', tr('единица времени в файле не записана — принят час (допущение в пакете); задайте --time-unit, иначе итог пишет «ед. времени»', 'the file has no time unit: an hour is taken (an assumption in the package); give --time-unit, otherwise the result says "time units"'), '/net/costs/unitsPerWeek'));
  }
  // currency — label only
  const curHave = net.costs?.currency;
  if (a.currency !== undefined) {
    if (curHave !== undefined && curHave !== a.currency) return refuse('E_MIGRATE', tr(`--currency ${a.currency}: в файле уже записана валюта «${curHave}» — молча не переписываем`, `--currency ${a.currency}: the file already has the currency "${curHave}"; not overwritten silently`), '/net/costs/currency');
    if (curHave === undefined) { net.costs = { ...(net.costs ?? {}), currency: a.currency }; changes.push(tr(`валюта — «${a.currency}» (costs.currency; только подпись, цены не меняются)`, `currency "${a.currency}" (costs.currency; only a label, prices do not change)`)); }
  }
  let draft: MigrateResult['departmentsDraft'] = null;
  if (a.departmentsDraft === true) {
    draft = departmentsDraftOf(net, imp.people);
    if (draft === null) warnings.push(warnIssue('E_DEPARTMENTS', tr('отделы в файле уже есть — черновик не нужен', 'the file already has departments: no draft needed'), '/net/departments'));
    else if (draft.length === 0) { warnings.push(warnIssue('E_DEPARTMENTS', tr('у шагов нет «семей» (people[].family) — черновик отделов не из чего собрать; отделы — contract/recipes.md «Отделы»', 'the steps have no "families" (people[].family): nothing to build a departments draft from; departments: contract/recipes.md "Отделы"'), '/people')); draft = null; }
    else {
      net.departments = draft.map((d) => ({ id: d.id, title: d.title }));
      for (const d of draft) {
        for (const s of d.stations) net.stations.find((x) => x.id === s)!.department = d.id;
        for (const p of d.people) (net.resources ?? []).find((x) => x.id === p)!.department = d.id;
      }
      changes.push(tr(`черновик отделов по семьям шагов: ${draft.map((d) => `«${d.title}» (${d.id}: шагов ${d.stations.length}, людей ${d.people.length})`).join(', ')} — переименуйте и проверьте`, `departments draft by step families: ${draft.map((d) => `"${d.title}" (${d.id}: ${d.stations.length} steps, ${d.people.length} people)`).join(', ')}; rename and check`));
    }
  }
  const pkg = migrate(
    { kind: SANDBOX_EXPORT_KIND, version: SANDBOX_EXPORT_VERSION, net, positions: imp.positions, ...(Object.keys(imp.people).length > 0 ? { people: imp.people } : {}) },
    { packageId: a.packageId ?? basename(file).replace(/\.json$/i, ''), createdAt: a.createdAt ?? new Date().toISOString() },
  );
  if (metaRes !== null && metaRes.facts.length > 0) {
    pkg.assumptions.push({ id: 'migration-meta-facts', text: tr(`Сведения построения (${metaRes.file}): ${metaRes.facts.join('; ')}`, `Build facts (${metaRes.file}): ${metaRes.facts.join('; ')}`), origin: 'migration' });
    changes.push(tr(`сведения построения из ${metaRes.file} — допущением «migration-meta-facts» (${metaRes.facts.length})`, `build facts from ${metaRes.file} as the assumption "migration-meta-facts" (${metaRes.facts.length})`));
  }
  if (changes.length === 0) changes.push(tr('только перевод формата: подписи, единица и метки — как в файле', 'only a format conversion: labels, unit and marks as in the file'));
  const res: MigrateResult = { format: 'package', timeUnit, timeUnitSource, currency: net.costs?.currency ?? null, changes, meta: metaRes, departmentsDraft: draft };
  return { doc: envelope('ok', meta, [], warnings, res), pkgText: JSON.stringify(pkg, null, 2) + '\n' };
}

type Parsed = { ok: true; file: string; out: string; a: MigrateArgs; metaPath?: string; noMeta: boolean } | { ok: false; out: string; error: string };

export function parseMigrateArgs(argv: readonly string[]): Parsed {
  let out: string | undefined; let file: string | undefined; let metaPath: string | undefined; let noMeta = false;
  const a: MigrateArgs = {};
  const seen = new Set<string>();
  const fail = (error: string): Parsed => ({ ok: false, out: out ?? '-', error });
  for (let i = 1; i < argv.length; i++) {
    const f = argv[i]!;
    if (!f.startsWith('--')) { if (file !== undefined) return fail(tr(`нужен ровно один файл, лишний «${f}»`, `exactly one file is needed, extra "${f}"`)); file = f; continue; }
    if (seen.has(f)) return fail(tr(`флаг ${f} повторён`, `flag ${f} repeated`));
    seen.add(f);
    if (f === '--departments-draft') { a.departmentsDraft = true; continue; }
    if (f === '--no-meta') { noMeta = true; continue; }
    if (f !== '--out' && f !== '--time-unit' && f !== '--currency' && f !== '--meta') return fail(tr(`неизвестный флаг ${f} (у ops migrate: --out, --time-unit, --currency, --meta, --no-meta, --departments-draft)`, `unknown flag ${f} (ops migrate has: --out, --time-unit, --currency, --meta, --no-meta, --departments-draft)`));
    const v = argv[i + 1];
    if (v === undefined || v.startsWith('--')) return fail(tr(`${f}: нужно значение`, `${f}: a value is needed`));
    i++;
    if (f === '--out') out = v;
    else if (f === '--meta') metaPath = v;
    else if (f === '--currency') { if (v.trim() === '' || v.length > 8) return fail(tr('--currency: подпись валюты 1–8 знаков (₾, ₽, $, EUR)', '--currency: a currency label of 1–8 characters (₾, ₽, $, EUR)')); a.currency = v.trim(); }
    else { if (!(v in TIME_UNIT_PER_WEEK)) return fail(tr(`--time-unit: minute | hour | day | week, получено «${v}»`, `--time-unit: minute | hour | day | week, got "${v}"`)); a.timeUnit = v as TimeUnit; }
  }
  if (file === undefined) return fail(tr('ops migrate: нужен файл конструктора 0.x', 'ops migrate: a 0.x designer file is needed'));
  if (out === undefined) return fail(tr('ops migrate: нужен --out <пакет.json> (или --out - — пакет внутри конверта)', 'ops migrate: --out <package.json> is needed (or --out -, the package inside the envelope)'));
  if (noMeta && metaPath !== undefined) return fail(tr('--meta и --no-meta вместе', '--meta and --no-meta together'));
  return { ok: true, file, out, a, ...(metaPath !== undefined ? { metaPath } : {}), noMeta };
}

/** sibling file: `x.json` → `x.meta.json` */
export const siblingMetaPath = (file: string): string => file.replace(/\.json$/i, '') + '.meta.json';

/** Same file? By the real path (links, "..") and case-insensitive on Windows. */
export function samePath(a: string, b: string, platform: string = process.platform): boolean {
  const norm = (x: string): string => {
    let r = resolve(x);
    try { r = realpathSync.native(r); } catch { /* the file does not exist yet — compare by path */ }
    return platform === 'win32' ? r.toLowerCase() : r;
  };
  return norm(a) === norm(b);
}

export function opsMigrateMain(argv: readonly string[], log: (s: string) => void, stdout: (s: string) => void): number {
  const p = parseMigrateArgs(argv);
  const fail = (doc: OpsDoc): number => { stdout(JSON.stringify(doc, null, 2) + '\n'); log(`ops: ops migrate — ${doc.status}: ${doc.errors.map((e) => `${e.code} ${e.text}`).join(' | ')}`); return doc.code; };
  if (!p.ok) return fail(envelope('error', opsMeta('migrate'), [issue('E_ARGS', p.error)]));
  const outErr = p.out === '-' ? null : outPathError(p.out);
  if (outErr !== null) return fail(envelope('error', opsMeta('migrate'), [issue('E_ARGS', outErr)]));
  // --out over the input would erase the 0.x source (or its .meta.json) — refuse before reading ("-" never equals the input)
  {
    const metaGuess = p.noMeta ? undefined : p.metaPath ?? siblingMetaPath(p.file);
    for (const [what, src] of [[tr('файл конструктора', 'designer file'), p.file], ['.meta.json', metaGuess]] as const) {
      if (src !== undefined && samePath(p.out, src)) return fail(envelope('error', opsMeta('migrate'), [issue('E_ARGS', tr(`--out совпадает с входом (${what} «${basename(src)}») — пакет стёр бы исходник; укажите другой файл`, `--out is the same as an input (${what} "${basename(src)}"): the package would erase the source; give another file`))]));
    }
  }
  let text: string;
  try { text = readFileSync(p.file, 'utf-8'); } catch (e) {
    const why = (e as { code?: unknown }).code;
    return fail(envelope('error', opsMeta('migrate', { file: basename(p.file) }), [issue('E_READ', tr(`файл «${basename(p.file)}» не читается${typeof why === 'string' ? ` (${why})` : ''}`, `file "${basename(p.file)}" is not readable${typeof why === 'string' ? ` (${why})` : ''}`))]));
  }
  const metaPath = p.noMeta ? undefined : p.metaPath ?? (existsSync(siblingMetaPath(p.file)) ? siblingMetaPath(p.file) : undefined);
  let metaText: string | undefined;
  if (metaPath !== undefined) {
    try { metaText = readFileSync(metaPath, 'utf-8'); } catch (e) {
      const why = (e as { code?: unknown }).code;
      return fail(envelope('error', opsMeta('migrate', { file: basename(p.file) }), [issue('E_READ', tr(`файл «${basename(metaPath)}» не читается${typeof why === 'string' ? ` (${why})` : ''}`, `file "${basename(metaPath)}" is not readable${typeof why === 'string' ? ` (${why})` : ''}`))]));
    }
  }
  const r = opsMigrateApply(text, p.file, { ...p.a, ...(metaText !== undefined ? { meta: { text: metaText, file: metaPath! } } : {}) });
  if (r.doc.status !== 'ok' || r.pkgText === undefined) return fail(r.doc);
  const c = emitArtifactEnvelope(r.doc as unknown as OpsDoc<Record<string, unknown>>, r.pkgText, p.out, log, stdout);
  if (c !== 0) return c;
  const res = r.doc.result!;
  log(tr(`ops: пакет 1.0 → ${p.out}; единица: ${UNIT_WORD_RU[res.timeUnit]}${res.timeUnitSource === 'assumed' ? ' (допущение)' : ''}; валюта: ${res.currency ?? '—'}; сделано: ${res.changes.join('; ')}`, `ops: package 1.0 → ${p.out}; unit: ${unitWord(res.timeUnit)}${res.timeUnitSource === 'assumed' ? ' (an assumption)' : ''}; currency: ${res.currency ?? '—'}; done: ${res.changes.join('; ')}`));
  return 0;
}
