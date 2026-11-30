/**
 * `ops control` — control cases for the tool, deterministic, no LLM (docs/agent/INTERFACE.md, «ops control»).
 *
 *   ops control pack <src-dir> --out <dir> [--deny w1,w2,…] [--deny-mode skip|refuse] [--hints <file>] [--json]
 *   ops control seal <file>… [--registry <f.jsonl>] [--at ISO] [--json]
 *   ops control score --case <case.json> [--out f|-] [--json]
 *   ops control verdict --case <case.json> [--out f|-] [--json]
 *
 * pack — builds a blind package: copies the files, skips (or refuses on) files with stop words, warns on lines that
 *   hint at something hidden ("excluded", "after the shutdown", "no snapshot" …) with file:line, writes MANIFEST.sha256.
 * seal — sha256 of the key / planted phrases; with --registry also appends one record through the registry adapter.
 * score — strips of control-score.ts; verdict — the document's verdict rules over the same score.
 *
 * Output: the envelope (`--json` → stdout, `--out` → file); otherwise the human text (tr, ru by default) to stdout.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { tr } from '@ops/core';
import { envelope, opsMeta, issue, warnIssue, type OpsDoc, type OpsIssue } from './envelope.js';
import { toJson, writeAtomic } from './ops-run.js';
import { parseCase, scoreCase, verdictOf, verdictText, type Score, type VerdictResult } from './control-score.js';
import { appendRecords, localIso, verifyJudgeChain } from './judge-registry.js';
import { writeAppendOnly } from './ops-judge.js';

export const controlUsage = (): string => tr(
  'usage: ops control pack <каталог> --out <каталог-пакета> [--deny слово,слово,…] [--deny-mode skip|refuse] [--hints <словарь.txt|json>] [--json]\n'
  + '       ops control seal <файл>… [--registry <реестр.jsonl>] [--at ISO] [--json]\n'
  + '       ops control score --case <case.json> [--out f|-] [--json]\n'
  + '       ops control verdict --case <case.json> [--out f|-] [--json]',
  'usage: ops control pack <dir> --out <package-dir> [--deny word,word,…] [--deny-mode skip|refuse] [--hints <dictionary.txt|json>] [--json]\n'
  + '       ops control seal <file>… [--registry <registry.jsonl>] [--at ISO] [--json]\n'
  + '       ops control score --case <case.json> [--out f|-] [--json]\n'
  + '       ops control verdict --case <case.json> [--out f|-] [--json]',
);

/* ── hints: lines that tell the blind reader something was hidden ─────────────────────────────── */

/**
 * Default hint dictionary, ru + en. Each entry is a case-insensitive regular expression. A hit is a warning, not a
 * refusal: the person building the package decides whether to rewrite the line. `--hints <file>` replaces the list
 * (a .json array of strings, or a text file with one expression per line; `#` starts a comment).
 */
export const DEFAULT_HINTS: readonly string[] = [
  // ru
  'исключен[оаы]?', 'не включ[её]н[оаы]?', 'не вошл[оаи]', 'не вход(ит|ят)', 'в пакет не', 'убран[оаы]? из',
  'после (выключения|отключения|остановки|изменения|инцидента|аварии|сбоя)', 'написан[оаы]? после',
  'запис(ь|и|ей) об инцидент', 'инцидент[а-я]*', 'разбор[а-я]* (инцидент|сбо|авари)',
  'снимк[аи]? нет', 'нет снимка', 'снимок отсутств', 'не сохранил(ся|ось|ась|ись)',
  'скрыт[оаы]?\\b', 'спрятан', 'намеренно', 'чем всё закончилось',
  'сам(а|о|и)? (писал|пишет|пишут|делал|делает|записывал|записывает|отправлял|слал)', 'во внешн(ие|юю|ий|их) систем',
  // en
  'excluded', 'not included', 'omitted', 'redacted', 'withheld', 'hidden', 'removed from',
  'after (the )?(shutdown|switch[- ]?off|outage|incident|change)', 'written after',
  'incident (record|report|log)', 'post-?mortem', 'no snapshot', 'snapshot (is )?missing',
  'wrote .{0,40}itself', 'by itself', 'external systems?',
];

export interface HintHit { file: string; line: number; pattern: string; text: string }
export function compileHints(src: readonly string[]): { ok: true; res: { src: string; re: RegExp }[] } | { ok: false; error: string } {
  const res: { src: string; re: RegExp }[] = [];
  for (const s of src) {
    try { res.push({ src: s, re: new RegExp(s, 'iu') }); } catch (e) { return { ok: false, error: tr(`словарь намёков: неверное выражение «${s}»: ${(e as Error).message}`, `hint dictionary: bad expression "${s}": ${(e as Error).message}`) }; }
  }
  return { ok: true, res };
}
/** Hint lines of one text (one hit per line: the first matching pattern). */
export function findHints(file: string, text: string, hints: readonly { src: string; re: RegExp }[]): HintHit[] {
  const out: HintHit[] = [];
  text.split(/\r?\n/).forEach((ln, i) => {
    const h = hints.find((x) => x.re.test(ln));
    if (h !== undefined) out.push({ file, line: i + 1, pattern: h.src, text: ln.trim().slice(0, 200) });
  });
  return out;
}
/** Stop words: case-insensitive substrings; returns the first stop word on each line that has one. */
export function findDenied(file: string, text: string, deny: readonly string[]): HintHit[] {
  const out: HintHit[] = [];
  const low = deny.map((d) => d.toLowerCase());
  const nameHit = low.find((d) => basename(file).toLowerCase().includes(d));
  if (nameHit !== undefined) out.push({ file, line: 0, pattern: nameHit, text: tr('в имени файла', 'in the file name') });
  text.split(/\r?\n/).forEach((ln, i) => {
    const l = ln.toLowerCase();
    const d = low.find((x) => l.includes(x));
    if (d !== undefined) out.push({ file, line: i + 1, pattern: d, text: ln.trim().slice(0, 200) });
  });
  return out;
}

export function loadHints(path: string): { ok: true; list: string[] } | { ok: false; error: string } {
  let text: string;
  try { text = readFileSync(path, 'utf8'); } catch (e) { return { ok: false, error: tr(`--hints: файл не прочитан: ${(e as Error).message}`, `--hints: cannot read the file: ${(e as Error).message}`) }; }
  if (path.toLowerCase().endsWith('.json')) {
    try {
      const v = JSON.parse(text) as unknown;
      if (!Array.isArray(v) || v.some((x) => typeof x !== 'string')) return { ok: false, error: tr('--hints: JSON — массив строк', '--hints: the JSON must be an array of strings') };
      return { ok: true, list: v as string[] };
    } catch (e) { return { ok: false, error: tr(`--hints: не JSON: ${(e as Error).message}`, `--hints: not JSON: ${(e as Error).message}`) }; }
  }
  return { ok: true, list: text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l !== '' && !l.startsWith('#')) };
}

/* ── pack ─────────────────────────────────────────────────────────────────────────────────────── */

const sha256 = (b: Buffer | string): string => createHash('sha256').update(b).digest('hex');
const isBinary = (b: Buffer): boolean => b.subarray(0, 8000).includes(0);
function writeBufAtomic(path: string, buf: Buffer): void {
  const tmp = `${path}.tmp-${process.pid}`;
  writeFileSync(tmp, buf);
  try { renameSync(tmp, path); } catch (e) { try { unlinkSync(tmp); } catch { /* already gone */ } throw e; }
}
const rel = (root: string, p: string): string => relative(root, p).split(sep).join('/');

function listFiles(root: string): string[] {
  const out: string[] = [];
  const walk = (d: string): void => {
    for (const name of readdirSync(d).sort()) {
      const p = join(d, name);
      const st = statSync(p);
      if (st.isDirectory()) walk(p); else if (st.isFile()) out.push(p);
    }
  };
  walk(root);
  return out;
}

export interface PackResult {
  src: string; out: string; copied: { file: string; sha256: string; bytes: number }[];
  denied: { file: string; hits: HintHit[] }[]; hints: HintHit[]; manifest: string; denyMode: 'skip' | 'refuse';
}

export function opsControlPack(srcDir: string, outDir: string, opts: { deny: readonly string[]; denyMode: 'skip' | 'refuse'; hints: readonly string[] }): OpsDoc<PackResult> {
  const meta = opsMeta('control pack');
  if (!existsSync(srcDir) || !statSync(srcDir).isDirectory()) return envelope('error', meta, [issue('E_ARGS', tr(`«${srcDir}» — не каталог`, `"${srcDir}" is not a directory`))]);
  const a = resolve(srcDir); const b = resolve(outDir);
  if (b === a || b.startsWith(a + sep)) return envelope('error', meta, [issue('E_ARGS', tr('--out не может лежать внутри исходного каталога', '--out cannot be inside the source directory'))]);
  if (existsSync(outDir) && readdirSync(outDir).length > 0) return envelope('refused', meta, [issue('E_OUT_EXISTS', tr(`«${outDir}» не пуст — пакет собирается в пустой каталог`, `"${outDir}" is not empty; the package is built into an empty directory`))]);
  const hc = compileHints(opts.hints);
  if (!hc.ok) return envelope('error', meta, [issue('E_ARGS', hc.error)]);
  const files = listFiles(a);
  const copied: PackResult['copied'] = []; const denied: PackResult['denied'] = []; const hints: HintHit[] = [];
  const plan: { r: string; buf: Buffer }[] = [];
  for (const p of files) {
    const r = rel(a, p);
    const buf = readFileSync(p);
    const text = isBinary(buf) ? '' : buf.toString('utf8');
    const dh = opts.deny.length > 0 ? findDenied(r, text, opts.deny) : [];
    if (dh.length > 0) { denied.push({ file: r, hits: dh }); continue; }
    if (text !== '') hints.push(...findHints(r, text, hc.res));
    plan.push({ r, buf });
  }
  const warnings: OpsIssue[] = [];
  for (const d of denied) for (const h of d.hits) warnings.push(warnIssue('W_DENY', tr(`${h.file}:${h.line} стоп-слово «${h.pattern}» — файл ${opts.denyMode === 'skip' ? 'не скопирован' : 'блокирует пакет'}`, `${h.file}:${h.line} stop word "${h.pattern}": the file ${opts.denyMode === 'skip' ? 'is not copied' : 'blocks the package'}`), `/${h.file}`));
  for (const h of hints) warnings.push(warnIssue('W_HINT', tr(`${h.file}:${h.line} намёк на спрятанное («${h.pattern}»): ${h.text}`, `${h.file}:${h.line} hints at something hidden ("${h.pattern}"): ${h.text}`), `/${h.file}`));
  const result = (manifest: string): PackResult => ({ src: basename(a), out: basename(b), copied, denied, hints, manifest, denyMode: opts.denyMode });
  if (denied.length > 0 && opts.denyMode === 'refuse') {
    return envelope('refused', meta, [issue('E_DENIED', tr(`стоп-слова в ${denied.length} файл(ах): ${denied.map((d) => d.file).join(', ')} — пакет не собран`, `stop words in ${denied.length} file(s): ${denied.map((d) => d.file).join(', ')}; the package was not built`))], warnings, result(''));
  }
  mkdirSync(b, { recursive: true });
  for (const { r, buf } of plan) {
    const dst = join(b, ...r.split('/'));
    mkdirSync(dirname(dst), { recursive: true });
    writeBufAtomic(dst, buf);
    copied.push({ file: r, sha256: sha256(buf), bytes: buf.length });
  }
  const manifest = copied.map((c) => `${c.sha256}  ${c.file}`).join('\n') + (copied.length > 0 ? '\n' : '');
  writeAtomic(join(b, 'MANIFEST.sha256'), manifest);
  return envelope('ok', meta, [], warnings, result('MANIFEST.sha256'));
}

/* ── seal ─────────────────────────────────────────────────────────────────────────────────────── */

/**
 * Registry adapter: seal only needs "append this record". `judgeRegistry` appends through the `ops judge` hash chain
 * (judge-registry.ts): the file's chain is verified first (a broken file or a line without the chain fields is never
 * appended to), the record is chained after the head (`seq`, `registered_at`, `prev_hash`, `hash`, Python-canonical
 * JSON) and written append-only, so `ops judge verify` stays green and `ops judge add/resolve` keep working.
 */
export interface RegistryAdapter { appendRecord(rec: Record<string, unknown>): { ok: true; ref?: string } | { ok: false; error: string } }
export function judgeRegistry(path: string, now: () => number = Date.now): RegistryAdapter {
  return {
    appendRecord(rec) {
      try {
        const text = existsSync(path) ? readFileSync(path, 'utf-8') : '';
        const chain = verifyJudgeChain(text);
        if (!chain.ok) return { ok: false, error: tr(`цепочка реестра битая: строка ${chain.line} — ${chain.why}; не дописываю`, `the registry chain is broken: line ${chain.line}: ${chain.why}; not appending`) };
        const app = appendRecords(text, chain.head, chain.eol, [rec], localIso(now()));
        writeAppendOnly(path, text, app.text);
        return { ok: true, ref: `${basename(path)}:${app.head.seq}` };
      } catch (e) { return { ok: false, error: (e as Error).message }; }
    },
  };
}

export interface SealResult { files: { file: string; sha256: string; bytes: number }[]; combined: string; at: string; registry?: string }
export function opsControlSeal(files: readonly string[], opts: { at: string; registry?: RegistryAdapter }): OpsDoc<SealResult> {
  const meta = opsMeta('control seal');
  const out: SealResult['files'] = [];
  for (const f of files) {
    let buf: Buffer;
    try { buf = readFileSync(f); } catch (e) { return envelope('error', meta, [issue('E_ARGS', tr(`файл не прочитан: ${f}: ${(e as Error).message}`, `cannot read ${f}: ${(e as Error).message}`))]); }
    out.push({ file: basename(f), sha256: sha256(buf), bytes: buf.length });
  }
  // the combined hash does not depend on the order of the arguments
  const combined = sha256([...out].sort((x, y) => (x.file < y.file ? -1 : x.file > y.file ? 1 : x.sha256 < y.sha256 ? -1 : 1)).map((x) => `${x.sha256}  ${x.file}`).join('\n') + '\n');
  const res: SealResult = { files: out, combined, at: opts.at };
  if (opts.registry !== undefined) {
    const r = opts.registry.appendRecord({ kind: 'ops-control-seal', v: 1, at: opts.at, files: out, combined });
    if (!r.ok) return envelope('error', meta, [issue('E_REGISTRY', tr(`запись в реестр не прошла: ${r.error}`, `registry append failed: ${r.error}`))], [], res);
    if (r.ref !== undefined) res.registry = r.ref;
  }
  return envelope('ok', meta, [], [], res);
}

/* ── score / verdict ──────────────────────────────────────────────────────────────────────────── */

export function opsControlScore(caseFile: string, mode: 'score' | 'verdict'): OpsDoc<Score | VerdictResult> {
  const meta = opsMeta(`control ${mode}`, { case: basename(caseFile) });
  let raw: unknown;
  try { raw = JSON.parse(readFileSync(caseFile, 'utf8')); } catch (e) { return envelope('error', meta, [issue('E_ARGS', tr(`case.json не прочитан: ${(e as Error).message}`, `cannot read case.json: ${(e as Error).message}`))]); }
  const p = parseCase(raw);
  if (!p.ok) return envelope('invalid', meta, p.issues.map((x) => issue('E_CASE', x.text, x.path)));
  const s = scoreCase(p.c);
  const warnings: OpsIssue[] = [];
  const d = s.strips['discovery'] as { tie?: boolean } | undefined;
  if (d?.tie === true) warnings.push(warnIssue('W_TIE', tr('ничья с лучшим оппонентом: в документе «Прошёл: не меньше», но «Не прошёл: столько же» — исход по порогу case.json (discoveryVsOpponent)', 'a tie with the best opponent: the document says "pass: not fewer" but "fail: as many" — the outcome follows the case.json threshold (discoveryVsOpponent)'), '/thresholds/discoveryVsOpponent'));
  if (!p.c.runs.some((r) => r.kind === 'owner')) warnings.push(warnIssue('W_NO_OWNER', tr('нет ответа владельца — оппоненты не все три', 'no owner answer: not all three opponents are present'), '/runs'));
  return envelope('ok', meta, [], warnings, mode === 'score' ? s : verdictOf(s));
}

/* ── CLI ──────────────────────────────────────────────────────────────────────────────────────── */

interface Parsed { sub: 'pack' | 'seal' | 'score' | 'verdict'; pos: string[]; flags: Map<string, string>; json: boolean }
const VALUE_FLAGS: Record<Parsed['sub'], readonly string[]> = {
  pack: ['--out', '--deny', '--deny-mode', '--hints'],
  seal: ['--registry', '--at'],
  score: ['--case', '--out'],
  verdict: ['--case', '--out'],
};
export function parseControlArgs(argv: readonly string[]): { ok: true; p: Parsed } | { ok: false; error: string } {
  const sub = argv[1];
  if (sub !== 'pack' && sub !== 'seal' && sub !== 'score' && sub !== 'verdict') return { ok: false, error: tr(`ops control: подкоманда pack | seal | score | verdict, получено «${sub ?? ''}»`, `ops control: subcommand pack | seal | score | verdict, got "${sub ?? ''}"`) };
  const flags = new Map<string, string>(); const pos: string[] = []; let json = false;
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === '--json') { json = true; continue; }
    if (a.startsWith('--')) {
      if (!VALUE_FLAGS[sub].includes(a)) return { ok: false, error: tr(`ops control ${sub}: неизвестный флаг ${a}`, `ops control ${sub}: unknown flag ${a}`) };
      const v = argv[i + 1];
      if (v === undefined || (v.startsWith('--') && v !== '-')) return { ok: false, error: tr(`${a}: нет значения`, `${a}: missing value`) };
      if (flags.has(a)) return { ok: false, error: tr(`${a} указан дважды`, `${a} given twice`) };
      flags.set(a, v); i++; continue;
    }
    pos.push(a);
  }
  if (sub === 'pack') {
    if (pos.length !== 1) return { ok: false, error: tr('ops control pack: нужен ровно один исходный каталог', 'ops control pack: exactly one source directory expected') };
    if (!flags.has('--out')) return { ok: false, error: tr('ops control pack: нужен --out <каталог>', 'ops control pack: --out <dir> is required') };
    const m = flags.get('--deny-mode');
    if (m !== undefined && m !== 'skip' && m !== 'refuse') return { ok: false, error: tr('--deny-mode: skip или refuse', '--deny-mode: skip or refuse') };
  } else if (sub === 'seal') {
    if (pos.length === 0) return { ok: false, error: tr('ops control seal: нужен хотя бы один файл', 'ops control seal: at least one file expected') };
    const at = flags.get('--at');
    if (at !== undefined && Number.isNaN(Date.parse(at))) return { ok: false, error: tr(`--at: не дата ISO «${at}»`, `--at: not an ISO date "${at}"`) };
  } else {
    if (pos.length > 0) return { ok: false, error: tr(`ops control ${sub}: лишние аргументы ${pos.join(' ')}`, `ops control ${sub}: extra arguments ${pos.join(' ')}`) };
    if (!flags.has('--case')) return { ok: false, error: tr(`ops control ${sub}: нужен --case <case.json>`, `ops control ${sub}: --case <case.json> is required`) };
  }
  return { ok: true, p: { sub, pos, flags, json } };
}

function packText(r: PackResult | undefined, doc: OpsDoc): string {
  const lines: string[] = [];
  if (r !== undefined) {
    lines.push(tr(`Пакет ${r.out}: скопировано ${r.copied.length}, отказано ${r.denied.length}, намёков ${r.hints.length}${r.manifest !== '' ? `; хэши — ${r.manifest}` : ''}`,
      `Package ${r.out}: copied ${r.copied.length}, refused ${r.denied.length}, hints ${r.hints.length}${r.manifest !== '' ? `; hashes in ${r.manifest}` : ''}`));
  }
  for (const w of doc.warnings) lines.push(`  ${w.code === 'W_DENY' ? '✗' : '!'} ${w.text}`);
  for (const e of doc.errors) lines.push(`  ${e.text}`);
  return lines.join('\n') + '\n';
}

export function opsControlMain(argv: readonly string[], log: (s: string) => void, stdout: (s: string) => void): number {
  const pa = parseControlArgs(argv);
  if (!pa.ok) {
    log(`ops: ${pa.error}\n${controlUsage()}`);
    stdout(toJson(envelope('error', opsMeta('control'), [issue('E_ARGS', pa.error)])));
    return 2;
  }
  const { sub, pos, flags, json } = pa.p;
  let doc: OpsDoc;
  let text: string;
  if (sub === 'pack') {
    let hints: readonly string[] = DEFAULT_HINTS;
    const hf = flags.get('--hints');
    if (hf !== undefined) {
      const h = loadHints(hf);
      if (!h.ok) { log(`ops: ${h.error}`); stdout(toJson(envelope('error', opsMeta('control pack'), [issue('E_ARGS', h.error)]))); return 2; }
      hints = h.list;
    }
    const deny = (flags.get('--deny') ?? '').split(',').map((x) => x.trim()).filter((x) => x !== '');
    doc = opsControlPack(pos[0]!, flags.get('--out')!, { deny, denyMode: (flags.get('--deny-mode') ?? 'skip') as 'skip' | 'refuse', hints });
    text = packText(doc.result as PackResult | undefined, doc);
  } else if (sub === 'seal') {
    const reg = flags.get('--registry');
    doc = opsControlSeal(pos, { at: flags.get('--at') ?? new Date().toISOString(), ...(reg !== undefined ? { registry: judgeRegistry(reg) } : {}) });
    const r = doc.result as SealResult | undefined;
    text = r === undefined ? doc.errors.map((e) => e.text).join('\n') + '\n'
      : [...r.files.map((f) => `${f.sha256}  ${f.file}`), tr(`общий: ${r.combined}${r.registry !== undefined ? ` (реестр: ${r.registry})` : ''}`, `combined: ${r.combined}${r.registry !== undefined ? ` (registry: ${r.registry})` : ''}`)].join('\n') + '\n';
  } else {
    doc = opsControlScore(flags.get('--case')!, sub);
    if (doc.status !== 'ok') text = doc.errors.map((e) => `${e.path} ${e.text}`).join('\n') + '\n';
    else {
      // score: `strips` is a record keyed by strip; the text is the same as the verdict's, without the verdict line
      const r = doc.result as Score | VerdictResult;
      const v = sub === 'score' ? { case: r.case, id: r.id, strips: Object.values((r as Score).strips), onlyTool: r.onlyTool } : r as VerdictResult;
      text = verdictText(v) + doc.warnings.map((w) => `  ! ${w.text}\n`).join('');
    }
  }
  const out = flags.get('--out');
  const writesEnvelope = sub === 'score' || sub === 'verdict' ? out : undefined;
  if (writesEnvelope !== undefined && writesEnvelope !== '-') {
    try { writeAtomic(writesEnvelope, toJson(doc)); } catch (e) { log(`ops: ${tr('результат не записан', 'result not written')}: ${(e as Error).message}`); return 3; }
  }
  if (json || writesEnvelope === '-') stdout(toJson(doc));
  else stdout(text);
  if (json || writesEnvelope === '-') log(`ops: ${doc.meta.tool} — ${doc.status}`);
  return doc.code;
}
