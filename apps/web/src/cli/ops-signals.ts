/**
 * v5 diagnostic commands over the shared signal core (logic/signals). Deterministic, no LLM, read-only on the inputs.
 *
 *   ops scan    --in <automation_map.json | folder> [--out map.json] [--json]
 *   ops signals [--ws <workspace>] [--scan <file|folder>] [--trace <manual_map.json>] [--intake <evidence.json>]… [--params p.json] [--date d] [--top 20] [--out <dir>] [--json]
 *   ops rescan  --before <signals.json> --after <signals.json> [--out f] [--json]
 *   ops answers --signals <signals.json> --form <answers.csv|json> [--rescan <rescan.json>] [--top 10] [--out <dir>] [--json]
 *   (ops connect lives in ops-connect.ts)
 *
 * Without --json the stdout is a short text in the current language; with --json it is the envelope
 * (contract/output.schema.json). Formats: contract/automation-map.schema.json, manual-map.schema.json,
 * signals.schema.json, signal-card.schema.json; the catalog: docs/method/signals.md.
 */
import { mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { getLang, tr } from '@ops/core';
import { envelope, opsMeta, issue, warnIssue, type OpsDoc, type OpsIssue } from './envelope.js';
import { outPathError, writeAtomic } from './ops-run.js';
import { samePath } from './ops-migrate.js';
import { EVIDENCE_KIND, type EvidenceDoc } from '../logic/intake.js';
import { parseAutomationMap, mergeAutomationMaps, scanSummary, type MapError, type ScanSummary } from '../logic/signals/maps.js';
import { loadParts, type Part } from '../logic/signals/load.js';
import { workspaceParts } from './ops-connect.js';
import { mergeParams } from '../logic/signals/params.js';
import { runSignals, renderCards, signalName, statusShares, plain, type StatusShares } from '../logic/signals/run.js';
import { parseAnswersForm, applyAnswers, type Applied, type Rejected } from '../logic/signals/answers.js';
import { diffSignals, parseSignalsDoc, type RescanDiff } from '../logic/signals/rescan.js';
import type { AutomationMap, SignalCard, SignalsDoc } from '../logic/signals/types.js';

type Cmd = 'scan' | 'signals' | 'rescan' | 'answers';
const FLAGS: Record<Cmd, { value: string[]; multi: string[]; bool: string[] }> = {
  scan: { value: ['--in', '--out'], multi: [], bool: ['--json'] },
  signals: { value: ['--scan', '--trace', '--params', '--top', '--out', '--date', '--ws'], multi: ['--intake'], bool: ['--json'] },
  rescan: { value: ['--before', '--after', '--out'], multi: [], bool: ['--json'] },
  answers: { value: ['--signals', '--form', '--rescan', '--top', '--out'], multi: [], bool: ['--json'] },
};

export const SIGNALS_USAGE = (): string => tr(
  'usage: ops scan --in <automation_map.json|папка> [--out карта.json] [--json]\n'
  + '       ops signals [--ws <рабочая-папка>] [--scan <схема|папка>] [--trace <manual_map.json>] [--intake <evidence.json>]… [--params пороги.json] [--date ГГГГ-ММ-ДД] [--top 20] [--out <папка>] [--json]\n'
  + '       ops rescan --before <signals.json> --after <signals.json> [--out f] [--json]\n'
  + '       ops answers --signals <signals.json> --form <ответы.csv|json> [--rescan <rescan.json>] [--top 10] [--out <папка>] [--json]\n'
  + '       ops connect <рабочая-папка> [--json]',
  'usage: ops scan --in <automation_map.json|folder> [--out map.json] [--json]\n'
  + '       ops signals [--ws <workspace>] [--scan <schema|folder>] [--trace <manual_map.json>] [--intake <evidence.json>]… [--params thresholds.json] [--date YYYY-MM-DD] [--top 20] [--out <folder>] [--json]\n'
  + '       ops rescan --before <signals.json> --after <signals.json> [--out f] [--json]\n'
  + '       ops answers --signals <signals.json> --form <answers.csv|json> [--rescan <rescan.json>] [--top 10] [--out <folder>] [--json]\n'
  + '       ops connect <workspace> [--json]',
);

interface Args { cmd: Cmd; v: Record<string, string>; multi: Record<string, string[]>; json: boolean }

export function parseSignalsArgs(argv: readonly string[]): { ok: true; a: Args } | { ok: false; cmd: Cmd; error: string } {
  const cmd = argv[0] as Cmd;
  const k = FLAGS[cmd];
  const v: Record<string, string> = {}; const multi: Record<string, string[]> = {}; let json = false;
  for (let i = 1; i < argv.length; i++) {
    const f = argv[i]!;
    if (!f.startsWith('--')) return { ok: false, cmd, error: tr(`лишний аргумент «${f}» (файлы — через флаги)`, `unexpected argument "${f}" (files go with flags)`) };
    if (k.bool.includes(f)) { json = true; continue; }
    const isMulti = k.multi.includes(f);
    if (!k.value.includes(f) && !isMulti) return { ok: false, cmd, error: tr(`неизвестный флаг ${f}`, `unknown flag ${f}`) };
    const val = argv[i + 1];
    if (val === undefined || val === '' || val.startsWith('--')) return { ok: false, cmd, error: tr(`${f}: нужно значение`, `${f}: a value is required`) };
    i++;
    if (isMulti) { (multi[f] ??= []).push(val); continue; }
    if (v[f] !== undefined) return { ok: false, cmd, error: tr(`флаг ${f} повторён`, `flag ${f} repeated`) };
    v[f] = val;
  }
  if (cmd === 'scan' && v['--in'] === undefined) return { ok: false, cmd, error: tr('нужен --in <automation_map.json|папка>', '--in <automation_map.json|folder> is required') };
  if (cmd === 'signals' && v['--scan'] === undefined && v['--trace'] === undefined && v['--ws'] === undefined && (multi['--intake'] ?? []).length === 0)
    return { ok: false, cmd, error: tr('нужен хотя бы один вход: --ws, --scan, --trace или --intake', 'at least one input is required: --ws, --scan, --trace or --intake') };
  if (cmd === 'signals' && v['--date'] !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(v['--date'])) return { ok: false, cmd, error: tr(`--date — ГГГГ-ММ-ДД, получено «${v['--date']}»`, `--date: YYYY-MM-DD, got "${v['--date']}"`) };
  if ((cmd === 'signals' || cmd === 'answers') && v['--top'] !== undefined && (!/^\d+$/.test(v['--top']) || Number(v['--top']) < 1)) return { ok: false, cmd, error: tr(`--top — целое ≥ 1, получено «${v['--top']}»`, `--top: an integer ≥ 1, got "${v['--top']}"`) };
  if (cmd === 'answers' && (v['--signals'] === undefined || v['--form'] === undefined)) return { ok: false, cmd, error: tr('нужны --signals <signals.json> и --form <ответы.csv|json>', '--signals <signals.json> and --form <answers.csv|json> are required') };
  if (cmd === 'rescan' && (v['--before'] === undefined || v['--after'] === undefined)) return { ok: false, cmd, error: tr('нужны --before <signals.json> и --after <signals.json>', '--before <signals.json> and --after <signals.json> are required') };
  return { ok: true, a: { cmd, v, multi, json } };
}

const readText = (f: string): string | OpsIssue => {
  try { return readFileSync(f, 'utf-8'); } catch (e) {
    const why = (e as { code?: unknown }).code;
    return issue('E_READ', tr(`файл «${basename(f)}» не читается${typeof why === 'string' ? ` (${why})` : ''}`, `file "${basename(f)}" cannot be read${typeof why === 'string' ? ` (${why})` : ''}`));
  }
};
const toIssues = (errs: readonly MapError[]): OpsIssue[] => errs.map((e) => issue(e.code, e.text, e.path));

type Loaded<T> = { ok: true; value: T; warnings: OpsIssue[] } | { ok: false; status: 'invalid' | 'refused' | 'error'; errors: OpsIssue[]; warnings: OpsIssue[] };

/** a map file, or a folder of them (*.json, one level; other kinds are skipped with a warning) */
export function loadScan(path: string): Loaded<{ map: AutomationMap; files: string[] }> {
  let isDir = false;
  try { isDir = statSync(path).isDirectory(); } catch (e) { const r = readText(path); return { ok: false, status: 'error', errors: [typeof r === 'string' ? issue('E_READ', String(e)) : r], warnings: [] }; }
  const files = isDir ? readdirSync(path).filter((f) => f.toLowerCase().endsWith('.json')).sort().map((f) => join(path, f)) : [path];
  const maps: AutomationMap[] = []; const used: string[] = []; const warnings: OpsIssue[] = [];
  for (const f of files) {
    const t = readText(f);
    if (typeof t !== 'string') return { ok: false, status: 'error', errors: [t], warnings };
    if (isDir) {
      let kind: unknown;
      try { kind = (JSON.parse(t.charCodeAt(0) === 0xfeff ? t.slice(1) : t) as { kind?: unknown }).kind; } catch { kind = undefined; }
      if (kind !== 'automation_map') { warnings.push(warnIssue('W_SCAN_SKIPPED', tr(`${basename(f)}: не automation_map (kind ${JSON.stringify(kind ?? null)}) — пропущен`, `${basename(f)}: not an automation_map (kind ${JSON.stringify(kind ?? null)}) — skipped`))); continue; }
    }
    const r = parseAutomationMap(t, basename(f));
    if ('errors' in r) return { ok: false, status: 'invalid', errors: toIssues(r.errors).map((e) => ({ ...e, text: `${basename(f)}: ${e.text}` })), warnings };
    maps.push(r.map); used.push(basename(f));
  }
  if (maps.length === 0) return { ok: false, status: 'refused', errors: [issue('E_SCAN_EMPTY', tr('в папке нет ни одной automation_map (*.json с kind "automation_map")', 'the folder holds no automation_map (*.json with kind "automation_map")'))], warnings };
  const m = mergeAutomationMaps(maps);
  if ('errors' in m) return { ok: false, status: 'invalid', errors: toIssues(m.errors), warnings };
  const noEv = m.map.automations.filter((a) => a.evidence.length === 0).map((a) => a.id);
  if (noEv.length > 0) warnings.push(warnIssue('W_SCAN_NO_EVIDENCE', tr(`без доказательств (evidence пуст): ${noEv.join(', ')} — карточки по ним будут без ссылки на источник`, `no evidence (evidence is empty): ${noEv.join(', ')} — their cards will carry no source reference`)));
  return { ok: true, value: { map: m.map, files: used }, warnings };
}

/* ── ops scan ─────────────────────────────────────────────────────────── */

export interface ScanResult { files: string[]; summary: ScanSummary; out?: string; map?: AutomationMap }

export function opsScan(path: string, out: string | undefined): { doc: OpsDoc<ScanResult>; mapText?: string } {
  const meta = opsMeta('scan', { in: basename(path) });
  const l = loadScan(path);
  if (!l.ok) return { doc: envelope(l.status, meta, l.errors, l.warnings) };
  const summary = scanSummary(l.value.map);
  const mapText = JSON.stringify(l.value.map, null, 2) + '\n';
  const result: ScanResult = { files: l.value.files, summary, ...(out !== undefined ? { out: basename(out) } : { map: l.value.map }) };
  return { doc: envelope('ok', meta, [], l.warnings, result), mapText };
}

function scanText(r: ScanResult): string {
  const s = r.summary;
  return [
    tr(`Автоматизаций: ${s.automations} (отключено ${s.disabled}); файлы: ${r.files.join(', ')}`, `Automations: ${s.automations} (${s.disabled} disabled); files: ${r.files.join(', ')}`),
    tr(`  без получателя сигналов: ${s.noRecipient}`, `  no signal recipient: ${s.noRecipient}`),
    tr(`  с одним получателем: ${s.singleRecipient}`, `  a single recipient: ${s.singleRecipient}`),
    tr(`  без рабочего чата среди получателей: ${s.noChat}`, `  no work chat among the recipients: ${s.noChat}`),
    tr(`  на личной учётке: ${s.personalAccount}${s.accounts.length > 0 ? ` (${s.accounts.join(', ')})` : ''}; учётка неизвестна: ${s.unknownAccount}`, `  on a personal account: ${s.personalAccount}${s.accounts.length > 0 ? ` (${s.accounts.join(', ')})` : ''}; account unknown: ${s.unknownAccount}`),
    tr(`  без доказательств: ${s.noEvidence}`, `  without evidence: ${s.noEvidence}`),
    ...(r.out !== undefined ? [tr(`Нормализованная карта: ${r.out}`, `Normalised map: ${r.out}`)] : []),
    tr('Дальше: ops signals --scan <карта> [--trace …] [--intake …] --out <папка>', 'Next: ops signals --scan <map> [--trace …] [--intake …] --out <folder>'),
  ].join('\n') + '\n';
}

/* ── ops signals ──────────────────────────────────────────────────────── */

export interface SignalsResult {
  summary: { cards: number; bySeverity: { high: number; medium: number; low: number; unknown: number }; bySignal: Record<string, number>; ran: string[]; noData: string[]; skeleton: string[]; status: StatusShares; blind: number; questions: number };
  top: Array<{ id: string; severity: string; title: string; question: string }>;
  questions: Array<{ id: string; question: string; closes: number }>;
  out?: { signals: string; cards: string };
  signals?: SignalsDoc;
  markdown?: string;
}

export interface SignalsInputs { scan?: string; trace?: string; ws?: string; intake: string[]; params?: string; top: number; date?: string }

/** a file, or a folder of *.json (one level, sorted) */
function partsOf(path: string): { parts: Part[]; dir: boolean } | OpsIssue {
  let isDir = false;
  try { isDir = statSync(path).isDirectory(); } catch { const r = readText(path); return typeof r === 'string' ? issue('E_READ', path) : r; }
  const files = isDir ? readdirSync(path).filter((f) => f.toLowerCase().endsWith('.json')).sort().map((f) => join(path, f)) : [path];
  const parts: Part[] = [];
  for (const f of files) {
    const t = readText(f);
    if (typeof t !== 'string') return t;
    parts.push({ file: basename(f), text: t });
  }
  return { parts, dir: isDir };
}

export function opsSignals(o: SignalsInputs, outDir: string | undefined): { doc: OpsDoc<SignalsResult>; files?: { signals: string; cards: string } } {
  const meta = opsMeta('signals');
  const warnings: OpsIssue[] = [];
  const fail = (status: 'invalid' | 'error' | 'refused', errors: OpsIssue[]): { doc: OpsDoc<SignalsResult> } => ({ doc: envelope(status, meta, errors, warnings) });
  let params = mergeParams(undefined);
  if (o.params !== undefined) {
    const t = readText(o.params);
    if (typeof t !== 'string') return fail('error', [t]);
    let raw: unknown;
    try { raw = JSON.parse(t); } catch { return fail('invalid', [issue('E_SIGNALS_PARAMS', tr(`${basename(o.params)}: не JSON`, `${basename(o.params)}: not JSON`))]); }
    params = mergeParams(raw);
    if ('error' in params) return fail('invalid', [issue('E_SIGNALS_PARAMS', params.error)]);
    meta['params'] = basename(o.params);
  }
  if ('error' in params) return fail('invalid', [issue('E_SIGNALS_PARAMS', params.error)]);
  const parts: Part[] = [];
  let ws: ReturnType<typeof workspaceParts> | undefined;
  if (o.ws !== undefined) {
    ws = workspaceParts(o.ws);
    if ('error' in ws) return fail('invalid', [ws.error]);
    parts.push(...ws.parts);
    for (const s of ws.sources.filter((x) => x.status !== 'connected')) warnings.push(warnIssue('W_SIGNALS_SOURCE', tr(`источник ${s.id}: ${s.status} — в signals не идёт (ops connect покажет почему)`, `source ${s.id}: ${s.status} — not read by signals (ops connect shows why)`), `/sources/${s.id}`));
    meta['ws'] = basename(o.ws);
  }
  let scanDir = false;
  if (o.scan !== undefined) {
    const r = partsOf(o.scan);
    if (!('parts' in r)) return fail('error', [r]);
    parts.push(...r.parts); scanDir = r.dir;
  }
  if (o.trace !== undefined) {
    const t = readText(o.trace);
    if (typeof t !== 'string') return fail('error', [t]);
    parts.push({ file: basename(o.trace), text: t });
  }
  const l = loadParts(parts);
  if ('errors' in l) return fail('invalid', toIssues(l.errors));
  for (const f of l.skipped) {
    if (!scanDir) return fail('invalid', [issue('E_SIGNALS_KIND', tr(`${f}: неизвестный kind — нужны nercy_schema, adapter_manifest, automation_map или manual_map`, `${f}: unknown kind — nercy_schema, adapter_manifest, automation_map or manual_map is required`))]);
    warnings.push(warnIssue('W_SCAN_SKIPPED', tr(`${f}: не схема, не манифест и не карта — пропущен`, `${f}: not a schema, a manifest or a map — skipped`)));
  }
  if (o.scan !== undefined && l.loaded.input.scan === undefined && l.loaded.input.events === undefined)
    return fail('refused', [issue('E_SCAN_EMPTY', tr('в --scan нет ни автоматизаций, ни событий (*.json с kind nercy_schema или automation_map)', '--scan holds no automations and no events (*.json with kind nercy_schema or automation_map)'))]);
  const noEv = (l.loaded.input.scan?.automations ?? []).filter((a) => a.evidence.length === 0).map((a) => a.id);
  if (noEv.length > 0) warnings.push(warnIssue('W_SCAN_NO_EVIDENCE', tr(`без доказательств (evidence пуст): ${noEv.join(', ')} — карточки по ним будут без ссылки на источник`, `no evidence (evidence is empty): ${noEv.join(', ')} — their cards will carry no source reference`)));
  const intake: Array<{ file: string; doc: EvidenceDoc }> = [];
  for (const f of o.intake) {
    const t = readText(f);
    if (typeof t !== 'string') return fail('error', [t]);
    let raw: unknown;
    try { raw = JSON.parse(t.charCodeAt(0) === 0xfeff ? t.slice(1) : t); } catch { raw = null; }
    const d = raw as Partial<EvidenceDoc> | null;
    if (d === null || typeof d !== 'object' || d.kind !== EVIDENCE_KIND || d.version !== 1 || !Array.isArray(d.people) || !Array.isArray(d.items))
      return fail('invalid', [issue('E_SIGNALS_INTAKE', tr(`${basename(f)}: не evidence.json от ops intake (kind "${EVIDENCE_KIND}", version 1)`, `${basename(f)}: not an evidence.json from ops intake (kind "${EVIDENCE_KIND}", version 1)`))]);
    intake.push({ file: basename(f), doc: d as EvidenceDoc });
  }
  const inputs: SignalsDoc['inputs'] = { ...l.loaded.inputs };
  if (intake.length > 0) inputs.intake = intake.map((x) => ({ file: x.file, people: x.doc.people.length, items: x.doc.items.length }));
  const input = { ...l.loaded.input, ...(intake.length > 0 ? { intake } : {}) };
  const blind = [...(ws !== undefined && 'blind' in ws ? ws.blind : []), ...l.loaded.blind];
  const doc = runSignals(input, params.params, inputs, getLang(), {
    date: o.date ?? l.loaded.date, blind,
    ...(ws !== undefined && 'sources' in ws ? { sources: ws.sources.map((s) => ({ id: s.id, status: s.status, adapter: s.adapter })) } : {}),
  });
  for (const c of doc.coverage) {
    if (c.status === 'no_data') warnings.push(warnIssue('E_SIGNAL_NO_DATA', tr(`${c.signal} (${signalName(c.signal)}): нет данных — нужно ${(c.missing ?? []).join(', ')}`, `${c.signal} (${signalName(c.signal)}): no data — needs ${(c.missing ?? []).join(', ')}`), `/${c.signal}`));
    else if (c.status === 'skeleton') warnings.push(warnIssue('W_SIGNAL_SKELETON', tr(`${c.signal} (${signalName(c.signal)}): данные есть, правило будет на следующем этапе — карточек нет`, `${c.signal} (${signalName(c.signal)}): the data is there, the rule comes in a later stage — no cards`), `/${c.signal}`));
  }
  const markdown = renderCards(doc, o.top);
  const bySeverity = { high: 0, medium: 0, low: 0, unknown: 0 };
  const bySignal: Record<string, number> = {};
  for (const c of doc.cards) { bySeverity[c.severity]++; bySignal[c.signal] = (bySignal[c.signal] ?? 0) + 1; }
  const cov = (s: string): string[] => doc.coverage.filter((c) => c.status === s).map((c) => c.signal);
  const result: SignalsResult = {
    summary: { cards: doc.cards.length, bySeverity, bySignal, ran: cov('ran'), noData: cov('no_data'), skeleton: cov('skeleton'), status: statusShares(doc.cards), blind: doc.blind.length, questions: doc.questions.length },
    top: doc.cards.slice(0, o.top).map((c) => ({ id: c.id, severity: c.severity, title: c.title, question: c.ask.question })),
    questions: doc.questions.slice(0, 10).map((q) => ({ id: q.id, question: q.question, closes: q.closes.length })),
    ...(outDir !== undefined ? { out: { signals: 'signals.json', cards: 'cards.md' } } : { signals: doc, markdown }),
  };
  Object.assign(meta, { cards: doc.cards.length });
  return { doc: envelope('ok', meta, [], warnings, result), files: { signals: JSON.stringify(doc, null, 2) + '\n', cards: markdown } };
}

function signalsText(r: SignalsResult): string {
  const s = r.summary;
  const L = [
    tr(`Карточек: ${s.cards} (высокая ${s.bySeverity.high}, средняя ${s.bySeverity.medium}, низкая ${s.bySeverity.low}, неизвестна ${s.bySeverity.unknown})`, `Cards: ${s.cards} (high ${s.bySeverity.high}, medium ${s.bySeverity.medium}, low ${s.bySeverity.low}, unknown ${s.bySeverity.unknown})`),
    tr(`Слепых зон: ${s.blind}; вопросов: ${s.questions}${r.questions.length > 0 ? ` (первый закрывает ${r.questions[0]!.closes} карт.)` : ''}`, `Blind zones: ${s.blind}; questions: ${s.questions}${r.questions.length > 0 ? ` (the first closes ${r.questions[0]!.closes} card(s))` : ''}`),
    tr(`Проверены: ${s.ran.join(', ') || '—'}; нет данных: ${s.noData.join(', ') || '—'}; каркас: ${s.skeleton.join(', ') || '—'}`, `Checked: ${s.ran.join(', ') || '—'}; no data: ${s.noData.join(', ') || '—'}; skeleton: ${s.skeleton.join(', ') || '—'}`),
  ];
  L.push(sharesLine(s.status));
  for (const c of r.top) L.push(`  ${c.id} [${c.severity}] ${plain(c.title)}`, `      ${tr('спросить', 'ask')}: ${plain(c.question)}`);
  if (r.out !== undefined) L.push(tr(`Записано: ${r.out.signals}, ${r.out.cards}`, `Written: ${r.out.signals}, ${r.out.cards}`));
  return L.join('\n') + '\n';
}

/* ── ops rescan ───────────────────────────────────────────────────────── */

type Brief = Pick<SignalCard, 'key' | 'id' | 'signal' | 'severity' | 'title'> & { severityBefore?: SignalCard['severity'] };
export interface RescanResult {
  before: string; after: string;
  summary: { gone: number; appeared: number; kept: number; unchecked: number; severityChanged: number };
  gone: Brief[]; appeared: Brief[]; kept: Brief[]; unchecked: Brief[];
}

const brief = (c: SignalCard & { severityBefore?: SignalCard['severity'] }): Brief => ({ key: c.key, id: c.id, signal: c.signal, severity: c.severity, title: c.title, ...(c.severityBefore !== undefined ? { severityBefore: c.severityBefore } : {}) });

export function opsRescan(beforeText: string, beforeFile: string, afterText: string, afterFile: string): OpsDoc<RescanResult> {
  const meta = opsMeta('rescan', { before: basename(beforeFile), after: basename(afterFile) });
  const b = parseSignalsDoc(beforeText, basename(beforeFile));
  if ('errors' in b) return envelope('invalid', meta, toIssues(b.errors));
  const a = parseSignalsDoc(afterText, basename(afterFile));
  if ('errors' in a) return envelope('invalid', meta, toIssues(a.errors));
  const d: RescanDiff = diffSignals(b.doc, a.doc);
  const warnings: OpsIssue[] = [];
  if (JSON.stringify(b.doc.params) !== JSON.stringify(a.doc.params)) warnings.push(warnIssue('W_RESCAN_PARAMS', tr('пороги в двух прогонах разные — часть разницы может быть из-за порогов, а не из-за исправлений', 'the thresholds differ between the two runs — part of the difference may come from the thresholds, not from fixes')));
  if (d.unchecked.length > 0) warnings.push(warnIssue('W_RESCAN_UNCHECKED', tr(`не проверено: ${d.unchecked.length} карточек — их признаки во втором прогоне не запускались (нет данных); отсутствие данных — не исправление`, `not checked: ${d.unchecked.length} card(s) — their signals did not run in the second run (no data); missing data is not a fix`)));
  const changed = d.kept.filter((c) => c.severity !== c.severityBefore).length;
  return envelope('ok', meta, [], warnings, {
    before: basename(beforeFile), after: basename(afterFile),
    summary: { gone: d.gone.length, appeared: d.appeared.length, kept: d.kept.length, unchecked: d.unchecked.length, severityChanged: changed },
    gone: d.gone.map(brief), appeared: d.appeared.map(brief), kept: d.kept.map(brief), unchecked: d.unchecked.map(brief),
  });
}

function rescanText(r: RescanResult): string {
  const s = r.summary;
  const L = [tr(`Исчезло: ${s.gone}, появилось: ${s.appeared}, осталось: ${s.kept} (сменили важность: ${s.severityChanged}), не проверено: ${s.unchecked}`, `Gone: ${s.gone}, appeared: ${s.appeared}, kept: ${s.kept} (severity changed: ${s.severityChanged}), not checked: ${s.unchecked}`)];
  const list = (head: string, xs: Brief[]): void => { if (xs.length === 0) return; L.push(head); for (const c of xs) L.push(`  ${plain(c.key)} [${c.severityBefore !== undefined && c.severityBefore !== c.severity ? `${c.severityBefore} → ` : ''}${c.severity}] ${plain(c.title)}`); };
  list(tr('Исчезли (признак не найден при том же правиле):', 'Gone (the sign is not found by the same rule):'), r.gone);
  list(tr('Появились:', 'Appeared:'), r.appeared);
  list(tr('Остались:', 'Kept:'), r.kept);
  list(tr('Не проверены (нет данных во втором прогоне):', 'Not checked (no data in the second run):'), r.unchecked);
  return L.join('\n') + '\n';
}

/* ── ops answers ──────────────────────────────────────────────────────── */

const pct = (x: number): number => Math.round(x * 100);
function sharesLine(s: StatusShares): string {
  return tr(`Исправлено: ${s.byStatus.fixed} (${pct(s.fixedShare)} %); риск принят: ${s.byStatus.accepted_risk} (${pct(s.acceptedRiskShare)} %) — отдельно, не сумма`,
    `Fixed: ${s.byStatus.fixed} (${pct(s.fixedShare)} %); risk accepted: ${s.byStatus.accepted_risk} (${pct(s.acceptedRiskShare)} %) — separate, never summed`);
}

export interface AnswersResult {
  summary: { cards: number; applied: number; rejected: number; status: StatusShares };
  applied: Applied[];
  rejected: Rejected[];
  out?: { signals: string; cards: string };
  signals?: SignalsDoc;
  markdown?: string;
}

/** the gone keys of an `ops rescan` envelope (--json or --out) */
function rescanGone(text: string, file: string): { gone: Set<string> } | OpsIssue {
  let raw: unknown;
  try { raw = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text); } catch { raw = null; }
  const e = raw as { meta?: { tool?: unknown }; status?: unknown; result?: { gone?: unknown } } | null;
  const gone = e !== null && typeof e === 'object' ? e.result?.gone : undefined;
  if (e === null || typeof e !== 'object' || e.meta?.tool !== 'ops rescan' || e.status !== 'ok' || !Array.isArray(gone))
    return issue('E_ANSWERS_RESCAN', tr(`${file}: не конверт ops rescan со статусом ok (ops rescan … --json или --out)`, `${file}: not an ops rescan envelope with status ok (ops rescan … --json or --out)`));
  return { gone: new Set(gone.map((g) => String((g as { key?: unknown }).key))) };
}

export interface AnswersInputs { signalsText: string; signalsFile: string; formText: string; formFile: string; rescan?: { text: string; file: string }; top: number }

export function opsAnswers(o: AnswersInputs, outDir: string | undefined): { doc: OpsDoc<AnswersResult>; files?: { signals: string; cards: string } } {
  const meta = opsMeta('answers', { signals: basename(o.signalsFile), form: basename(o.formFile) });
  const s = parseSignalsDoc(o.signalsText, basename(o.signalsFile));
  if ('errors' in s) return { doc: envelope('invalid', meta, toIssues(s.errors)) };
  const f = parseAnswersForm(o.formText, basename(o.formFile));
  if ('error' in f) return { doc: envelope('invalid', meta, [issue('E_ANSWERS_FORM', f.error)]) };
  let rescan: { gone: Set<string> } | null = null;
  if (o.rescan !== undefined) {
    const r = rescanGone(o.rescan.text, basename(o.rescan.file));
    if (!('gone' in r)) return { doc: envelope('invalid', meta, [r]) };
    rescan = r; meta['rescan'] = basename(o.rescan.file);
  }
  if (f.rows.length === 0) return { doc: envelope('refused', meta, [issue('E_ANSWERS_EMPTY', tr('в форме нет ни одного ответа', 'the form holds no answers'))]) };
  const r = applyAnswers(s.doc, f.rows, rescan);
  const warnings = r.rejected.map((x) => warnIssue(x.code, tr(`строка ${x.line} (${plain(x.card)}): ${x.why} — не применена`, `line ${x.line} (${plain(x.card)}): ${x.why} — not applied`), `/rows/${x.line}`));
  const markdown = renderCards(r.doc, o.top);
  const result: AnswersResult = {
    summary: { cards: r.doc.cards.length, applied: r.applied.length, rejected: r.rejected.length, status: statusShares(r.doc.cards) },
    applied: r.applied, rejected: r.rejected,
    ...(outDir !== undefined ? { out: { signals: 'signals.json', cards: 'cards.md' } } : { signals: r.doc, markdown }),
  };
  return { doc: envelope('ok', meta, [], warnings, result), files: { signals: JSON.stringify(r.doc, null, 2) + '\n', cards: markdown } };
}

function answersText(r: AnswersResult): string {
  const s = r.summary;
  const L = [
    tr(`Применено: ${s.applied}, отклонено: ${s.rejected}; карточек ${s.cards} (не удаляются)`, `Applied: ${s.applied}, rejected: ${s.rejected}; ${s.cards} cards (never deleted)`),
    sharesLine(s.status),
  ];
  for (const a of r.applied) L.push(`  ${plain(a.card)}: ${a.from} → ${a.to}`);
  for (const x of r.rejected) L.push(`  x ${tr('строка', 'line')} ${x.line} ${plain(x.card)}: ${x.code}`);
  if (r.out !== undefined) L.push(tr(`Записано: ${r.out.signals}, ${r.out.cards}`, `Written: ${r.out.signals}, ${r.out.cards}`));
  return L.join('\n') + '\n';
}

/* ── entry ────────────────────────────────────────────────────────────── */

function emit(doc: OpsDoc, json: boolean, text: (r: never) => string, log: (s: string) => void, stdout: (s: string) => void, outEnvelope?: string): number {
  const env = JSON.stringify(doc, null, 2) + '\n';
  if (outEnvelope !== undefined) { try { writeAtomic(outEnvelope, env); } catch (e) { log(tr(`ops: результат не записан в ${outEnvelope}: ${e instanceof Error ? e.message : String(e)}`, `ops: result not written to ${outEnvelope}: ${e instanceof Error ? e.message : String(e)}`)); return 3; } }
  stdout(json || doc.result === undefined ? env : text(doc.result as never));
  if (doc.errors.some((e) => e.code === 'E_ARGS')) log(SIGNALS_USAGE());
  log(`ops: ${doc.meta.tool} — ${doc.status}${doc.errors.length > 0 ? `: ${doc.errors.map((e) => `${e.code} ${e.text}`).join(' | ')}` : ''}`);
  return doc.code;
}

export function opsSignalsMain(argv: readonly string[], log: (s: string) => void, stdout: (s: string) => void): number {
  const cmd = argv[0] as Cmd;
  if (argv.length === 2 && (argv[1] === '--help' || argv[1] === '-h')) { stdout(SIGNALS_USAGE() + '\n'); return 0; }
  const p = parseSignalsArgs(argv);
  const json = argv.includes('--json');
  if (!p.ok) return emit(envelope('error', opsMeta(cmd), [issue('E_ARGS', p.error)]), json, () => '', log, stdout);
  const a = p.a;
  if (cmd === 'scan') {
    const out = a.v['--out'];
    if (out !== undefined) { const e = outPathError(out); if (e !== null) return emit(envelope('error', opsMeta('scan'), [issue('E_ARGS', e)]), a.json, () => '', log, stdout); }
    const r = opsScan(a.v['--in']!, out);
    if (out !== undefined && r.mapText !== undefined) {
      try { writeAtomic(out, r.mapText); } catch (e) { log(tr(`ops: карта не записана в ${out}: ${e instanceof Error ? e.message : String(e)}`, `ops: map not written to ${out}: ${e instanceof Error ? e.message : String(e)}`)); return 3; }
    }
    return emit(r.doc, a.json, scanText as (r: never) => string, log, stdout);
  }
  if (cmd === 'signals') {
    const outDir = a.v['--out'];
    if (outDir !== undefined) {
      try { mkdirSync(outDir, { recursive: true }); } catch (e) { return emit(envelope('error', opsMeta('signals'), [issue('E_ARGS', tr(`--out: каталог не создаётся: ${e instanceof Error ? e.message : String(e)}`, `--out: the folder cannot be created: ${e instanceof Error ? e.message : String(e)}`))]), a.json, () => '', log, stdout); }
    }
    const r = opsSignals({ ...(a.v['--scan'] !== undefined ? { scan: a.v['--scan'] } : {}), ...(a.v['--trace'] !== undefined ? { trace: a.v['--trace'] } : {}), ...(a.v['--ws'] !== undefined ? { ws: a.v['--ws'] } : {}), ...(a.v['--date'] !== undefined ? { date: a.v['--date'] } : {}), intake: a.multi['--intake'] ?? [], ...(a.v['--params'] !== undefined ? { params: a.v['--params'] } : {}), top: a.v['--top'] !== undefined ? Number(a.v['--top']) : 20 }, outDir);
    if (outDir !== undefined && r.doc.status === 'ok' && r.files !== undefined) {
      try { writeAtomic(join(outDir, 'signals.json'), r.files.signals); writeAtomic(join(outDir, 'cards.md'), r.files.cards); } catch (e) { log(tr(`ops: карточки не записаны в ${outDir}: ${e instanceof Error ? e.message : String(e)}`, `ops: cards not written to ${outDir}: ${e instanceof Error ? e.message : String(e)}`)); return 3; }
    }
    return emit(r.doc, a.json, signalsText as (r: never) => string, log, stdout);
  }
  if (cmd === 'answers') {
    const outDir = a.v['--out'];
    const fail = (i: OpsIssue): number => emit(envelope('error', opsMeta('answers'), [i]), a.json, () => '', log, stdout);
    // the input signals.json is never overwritten: a status change is a new file
    if (outDir !== undefined && samePath(join(outDir, 'signals.json'), a.v['--signals']!)) return fail(issue('E_ARGS', tr('--out: signals.json там же, где вход — выберите другую папку (вход не перезаписывается)', '--out: signals.json would overwrite the input — choose another folder (the input is never overwritten)')));
    if (outDir !== undefined) {
      try { mkdirSync(outDir, { recursive: true }); } catch (e) { return fail(issue('E_ARGS', tr(`--out: каталог не создаётся: ${e instanceof Error ? e.message : String(e)}`, `--out: the folder cannot be created: ${e instanceof Error ? e.message : String(e)}`))); }
    }
    const texts: Record<string, string> = {};
    for (const k of ['--signals', '--form', '--rescan']) {
      if (a.v[k] === undefined) continue;
      const t = readText(a.v[k]!);
      if (typeof t !== 'string') return fail(t);
      texts[k] = t;
    }
    const r = opsAnswers({ signalsText: texts['--signals']!, signalsFile: a.v['--signals']!, formText: texts['--form']!, formFile: a.v['--form']!, ...(texts['--rescan'] !== undefined ? { rescan: { text: texts['--rescan'], file: a.v['--rescan']! } } : {}), top: a.v['--top'] !== undefined ? Number(a.v['--top']) : 10 }, outDir);
    if (outDir !== undefined && r.doc.status === 'ok' && r.files !== undefined) {
      try { writeAtomic(join(outDir, 'signals.json'), r.files.signals); writeAtomic(join(outDir, 'cards.md'), r.files.cards); } catch (e) { log(tr(`ops: карточки не записаны в ${outDir}: ${e instanceof Error ? e.message : String(e)}`, `ops: cards not written to ${outDir}: ${e instanceof Error ? e.message : String(e)}`)); return 3; }
    }
    return emit(r.doc, a.json, answersText as (r: never) => string, log, stdout);
  }
  const out = a.v['--out'];
  if (out !== undefined) { const e = outPathError(out); if (e !== null) return emit(envelope('error', opsMeta('rescan'), [issue('E_ARGS', e)]), a.json, () => '', log, stdout); }
  const bt = readText(a.v['--before']!);
  if (typeof bt !== 'string') return emit(envelope('error', opsMeta('rescan'), [bt]), a.json, () => '', log, stdout);
  const at = readText(a.v['--after']!);
  if (typeof at !== 'string') return emit(envelope('error', opsMeta('rescan'), [at]), a.json, () => '', log, stdout);
  return emit(opsRescan(bt, a.v['--before']!, at, a.v['--after']!), a.json, rescanText as (r: never) => string, log, stdout, out);
}
