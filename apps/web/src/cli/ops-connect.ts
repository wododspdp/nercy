/**
 *   ops connect <workspace> [--json]
 *
 * Minimal v5 connect: reads <workspace>/connect.json (contract/connect.schema.json) and checks each source against its
 * adapter's contract — is the file there, does it parse in the normalised format. No network, no system APIs: a source
 * is whatever an adapter already wrote into the workspace. Writes only the generated block of <workspace>/sources.md
 * (between markers; the founder's notes around it stay). Nothing is written outside the workspace.
 */
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';
import Ajv2020 from 'ajv/dist/2020.js';
import { tr } from '@ops/core';
import connectSchema from '../../../../contract/connect.schema.json';
import { envelope, opsMeta, issue, warnIssue, type OpsDoc, type OpsIssue } from './envelope.js';
import { writeAtomic } from './ops-run.js';
import { loadScan } from './ops-signals.js';
import { EVIDENCE_KIND } from '../logic/intake.js';
import { parseManualMap } from '../logic/signals/maps.js';
import { DETECTORS } from '../logic/signals/detect.js';
import { plain } from '../logic/signals/run.js';
import type { DataKind, SignalCode } from '../logic/signals/types.js';

type Adapter = 'automation_map' | 'manual_map' | 'ops_intake' | 'none';
interface Source { id: string; kind: DataKind; adapter: Adapter; path: string; note?: string }
export type SourceStatus = 'connected' | 'missing' | 'invalid' | 'unchecked';
export interface SourceRow { id: string; kind: DataKind; adapter: Adapter; path: string; status: SourceStatus; detail: string }
export interface ConnectResult {
  sources: SourceRow[];
  connected: DataKind[];
  signals: { ready: SignalCode[]; skeleton: SignalCode[]; blocked: Array<{ signal: SignalCode; missing: DataKind[] }> };
  written: string;
}

/** which data kind each adapter can feed: an adapter's contract */
const FEEDS: Record<Exclude<Adapter, 'none'>, DataKind> = { automation_map: 'scan', manual_map: 'trace', ops_intake: 'intake' };
const BEGIN = '<!-- ops connect: begin -->';
const END = '<!-- ops connect: end -->';

export const CONNECT_USAGE = (): string => tr('usage: ops connect <рабочая-папка> [--json]   (источники из connect.json → sources.md)', 'usage: ops connect <workspace> [--json]   (the sources of connect.json → sources.md)');

let check: ReturnType<Ajv2020['compile']> | null = null;

/** a relative path that stays inside the workspace, also through symlinks; null — fine */
function pathError(ws: string, p: string): string | null {
  if (isAbsolute(p) || /^[A-Za-z]:/.test(p) || p.startsWith('\\\\')) return tr(`«${p}»: путь должен быть относительным к рабочей папке`, `"${p}": the path must be relative to the workspace`);
  const inside = (root: string, target: string): boolean => { const r = relative(root, target); return r === '' || (!r.startsWith('..') && !isAbsolute(r)); };
  const full = resolve(ws, p);
  if (!inside(resolve(ws), full)) return tr(`«${p}»: путь выходит за рабочую папку`, `"${p}": the path leaves the workspace`);
  if (existsSync(full)) { try { if (!inside(realpathSync(ws), realpathSync(full))) return tr(`«${p}»: ссылка ведёт за рабочую папку`, `"${p}": a link leads outside the workspace`); } catch { /* checked below as missing */ } }
  return null;
}

function probe(ws: string, s: Source): Pick<SourceRow, 'status' | 'detail'> {
  if (s.adapter === 'none') return { status: 'unchecked', detail: tr('адаптера нет — источник записан, но не проверяется', 'no adapter yet — the source is listed but not checked') };
  if (FEEDS[s.adapter] !== s.kind) return { status: 'invalid', detail: tr(`адаптер ${s.adapter} даёт ${FEEDS[s.adapter]}, а не ${s.kind}`, `adapter ${s.adapter} feeds ${FEEDS[s.adapter]}, not ${s.kind}`) };
  const full = join(ws, s.path);
  if (!existsSync(full)) return { status: 'missing', detail: tr('файла нет', 'no file') };
  if (s.adapter === 'automation_map') {
    const l = loadScan(full);
    return l.ok ? { status: 'connected', detail: tr(`автоматизаций: ${l.value.map.automations.length}`, `automations: ${l.value.map.automations.length}`) }
      : { status: 'invalid', detail: l.errors.map((e) => e.text).slice(0, 3).join('; ') };
  }
  let text: string;
  try { if (statSync(full).isDirectory()) return { status: 'invalid', detail: tr('ожидался файл, а не папка', 'a file was expected, not a folder') }; text = readFileSync(full, 'utf-8'); } catch (e) { return { status: 'missing', detail: String((e as { code?: unknown }).code ?? e) }; }
  if (s.adapter === 'manual_map') {
    const r = parseManualMap(text, s.path);
    return 'errors' in r ? { status: 'invalid', detail: r.errors.map((e) => e.text).slice(0, 3).join('; ') } : { status: 'connected', detail: tr(`записей: ${r.map.entries.length}`, `entries: ${r.map.entries.length}`) };
  }
  let raw: unknown;
  try { raw = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text); } catch { raw = null; }
  const d = raw as { kind?: unknown; version?: unknown; items?: unknown } | null;
  if (d === null || typeof d !== 'object' || d.kind !== EVIDENCE_KIND || d.version !== 1 || !Array.isArray(d.items)) return { status: 'invalid', detail: tr(`не evidence.json от ops intake (kind "${EVIDENCE_KIND}")`, `not an evidence.json from ops intake (kind "${EVIDENCE_KIND}")`) };
  return { status: 'connected', detail: tr(`свидетельств: ${d.items.length}`, `items: ${d.items.length}`) };
}

function sourcesBlock(r: Omit<ConnectResult, 'written'>): string {
  const L = [BEGIN, tr('## Подключение источников (ops connect)', '## Connected sources (ops connect)'), '',
    tr('Блок пишет ops connect и перезаписывает при каждом запуске; заметки вне блока не трогаются.', 'ops connect writes this block and replaces it on every run; notes outside the block are left alone.'), '',
    tr('| Источник | Данные | Адаптер | Путь | Статус | Подробно |', '| Source | Data | Adapter | Path | Status | Detail |'), '|---|---|---|---|---|---|'];
  const cell = (s: string): string => plain(s).replace(/[|\\`<>]/g, (c) => `\\${c}`);
  for (const s of r.sources) L.push(`| ${cell(s.id)} | ${s.kind} | ${s.adapter} | ${cell(s.path)} | ${s.status} | ${cell(s.detail)} |`);
  L.push('', tr(`Можно запускать: ${r.signals.ready.join(', ') || '—'}; каркас (данные есть, правила нет): ${r.signals.skeleton.join(', ') || '—'}`, `Ready: ${r.signals.ready.join(', ') || '—'}; skeleton (data there, no rule yet): ${r.signals.skeleton.join(', ') || '—'}`));
  L.push(tr(`Не хватает данных: ${r.signals.blocked.map((b) => `${b.signal} (${b.missing.join(', ')})`).join('; ') || '—'}`, `Data missing: ${r.signals.blocked.map((b) => `${b.signal} (${b.missing.join(', ')})`).join('; ') || '—'}`), END);
  return L.join('\n');
}

export function opsConnect(ws: string): { doc: OpsDoc<ConnectResult>; sourcesMd?: string } {
  const meta = opsMeta('connect');
  const f = join(ws, 'connect.json');
  let text: string;
  try { text = readFileSync(f, 'utf-8'); } catch { return { doc: envelope('error', meta, [issue('E_CONNECT_MISSING', tr('в рабочей папке нет connect.json (формат: contract/connect.schema.json)', 'the workspace has no connect.json (format: contract/connect.schema.json)'))]) }; }
  let raw: unknown;
  try { raw = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text); } catch (e) { return { doc: envelope('invalid', meta, [issue('E_CONNECT_SCHEMA', tr(`connect.json: не JSON (${e instanceof Error ? e.message : String(e)})`, `connect.json: not JSON (${e instanceof Error ? e.message : String(e)})`))]) }; }
  check ??= new Ajv2020({ allErrors: true, strict: true, strictRequired: false, allowUnionTypes: true }).compile(connectSchema);
  if (!check(raw)) return { doc: envelope('invalid', meta, (check.errors ?? []).slice(0, 20).map((e) => issue('E_CONNECT_SCHEMA', `${e.instancePath || '/'}: ${e.message ?? e.keyword}`, e.instancePath || '/'))) };
  const sources = (raw as { sources: Source[] }).sources;
  const pathErrs: OpsIssue[] = [];
  sources.forEach((s, i) => { const e = pathError(ws, s.path); if (e !== null) pathErrs.push(issue('E_CONNECT_PATH', e, `/sources/${i}/path`)); });
  if (pathErrs.length > 0) return { doc: envelope('invalid', meta, pathErrs) };
  const ids = new Set<string>(); const dup = sources.find((s) => (ids.has(s.id) ? true : (ids.add(s.id), false)));
  if (dup !== undefined) return { doc: envelope('invalid', meta, [issue('E_CONNECT_SCHEMA', tr(`источник ${dup.id} повторён`, `source ${dup.id} repeated`), '/sources')]) };
  const rows: SourceRow[] = sources.map((s) => ({ id: s.id, kind: s.kind, adapter: s.adapter, path: s.path, ...probe(ws, s) }));
  const connected = [...new Set(rows.filter((r) => r.status === 'connected').map((r) => r.kind))];
  const ready: SignalCode[] = []; const skeleton: SignalCode[] = []; const blocked: Array<{ signal: SignalCode; missing: DataKind[] }> = [];
  for (const d of DETECTORS) {
    const missing = d.needs.filter((n) => !connected.includes(n));
    if (missing.length > 0) blocked.push({ signal: d.code, missing });
    else (d.implemented ? ready : skeleton).push(d.code);
  }
  const partial = { sources: rows, connected, signals: { ready, skeleton, blocked } };
  const warnings = rows.filter((r) => r.status === 'invalid' || r.status === 'missing').map((r) => warnIssue(r.status === 'invalid' ? 'W_CONNECT_INVALID' : 'W_CONNECT_MISSING', `${plain(r.id)}: ${plain(r.detail)}`, `/sources/${sources.findIndex((s) => s.id === r.id)}`));
  let md = '';
  try { md = readFileSync(join(ws, 'sources.md'), 'utf-8'); } catch { md = ''; }
  const block = sourcesBlock(partial);
  const b = md.indexOf(BEGIN); const e = md.indexOf(END);
  const next = b >= 0 && e > b ? md.slice(0, b) + block + md.slice(e + END.length) : `${md}${md === '' || md.endsWith('\n\n') ? '' : md.endsWith('\n') ? '\n' : '\n\n'}${block}\n`;
  return { doc: envelope('ok', meta, [], warnings, { ...partial, written: 'sources.md' }), sourcesMd: next };
}

function connectText(r: ConnectResult): string {
  const L = r.sources.map((s) => `  ${s.status.padEnd(9)} ${plain(s.id)} (${s.kind}, ${s.adapter}): ${plain(s.detail)}`);
  L.unshift(tr(`Источников: ${r.sources.length}; подключены данные: ${r.connected.join(', ') || '—'}`, `Sources: ${r.sources.length}; data connected: ${r.connected.join(', ') || '—'}`));
  L.push(tr(`Можно запускать: ${r.signals.ready.join(', ') || '—'}`, `Ready to run: ${r.signals.ready.join(', ') || '—'}`));
  L.push(tr(`Записано: ${r.written}`, `Written: ${r.written}`));
  return L.join('\n') + '\n';
}

export function opsConnectMain(argv: readonly string[], log: (s: string) => void, stdout: (s: string) => void): number {
  if (argv.length === 2 && (argv[1] === '--help' || argv[1] === '-h')) { stdout(CONNECT_USAGE() + '\n'); return 0; }
  const json = argv.includes('--json');
  const rest = argv.slice(1).filter((a) => a !== '--json');
  const emit = (doc: OpsDoc): number => {
    stdout(json || doc.result === undefined ? JSON.stringify(doc, null, 2) + '\n' : connectText(doc.result as ConnectResult));
    if (doc.errors.some((x) => x.code === 'E_ARGS')) log(CONNECT_USAGE());
    log(`ops: ops connect — ${doc.status}${doc.errors.length > 0 ? `: ${doc.errors.map((x) => `${x.code} ${x.text}`).join(' | ')}` : ''}`);
    return doc.code;
  };
  if (rest.length !== 1 || rest[0]!.startsWith('--')) return emit(envelope('error', opsMeta('connect'), [issue('E_ARGS', tr('нужна ровно одна рабочая папка', 'exactly one workspace is required'))]));
  const ws = rest[0]!;
  try { if (!statSync(ws).isDirectory()) throw new Error('not a dir'); } catch { return emit(envelope('error', opsMeta('connect'), [issue('E_ARGS', tr(`нет рабочей папки ${ws}`, `no workspace ${ws}`))])); }
  const r = opsConnect(ws);
  if (r.doc.status === 'ok' && r.sourcesMd !== undefined) {
    try { writeAtomic(join(ws, 'sources.md'), r.sourcesMd); } catch (e) { log(tr(`ops: sources.md не записан: ${e instanceof Error ? e.message : String(e)}`, `ops: sources.md not written: ${e instanceof Error ? e.message : String(e)}`)); return 3; }
  }
  return emit(r.doc);
}
