/**
 * The public proof of the method: catalog, synthetic cases, anonymized run records, summary, privacy check.
 * Everything here reads files of the repository; nothing reads client data.
 */
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import Ajv2020 from 'ajv/dist/2020.js';
import { cmpCode } from '../logic/cmp.js';
import runSchema from '../../../../schema/run-record.schema.json';

export const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
export const rel = (p: string): string => relative(REPO, p).split(sep).join('/');
export const readJson = <T = unknown>(p: string): T => JSON.parse(readFileSync(p, 'utf8')) as T;

/* ── catalog ─────────────────────────────────────────────────────────── */

export interface CatalogSignal {
  code: string; name: string; state: 'rule' | 'skeleton'; rule: string; thresholds: Record<string, unknown>;
  data: string[]; question: string; verify_fix: string; placement: { allowed: boolean; note: string }; cases: string[];
}
export interface Catalog {
  kind: 'nercy_catalog'; version: string; date: string; note: string;
  severity: { rule: string; thresholds: Record<string, number> }; signals: CatalogSignal[];
}
export interface CatalogVersion { version: string; date: string; fingerprint: string; why: string }

export const loadCatalog = (): Catalog => readJson<Catalog>(join(REPO, 'catalog/catalog.json'));
export const loadVersions = (): CatalogVersion[] => readJson<CatalogVersion[]>(join(REPO, 'catalog/versions.json'));

/** stable JSON: object keys sorted at every level */
export function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`;
  if (v !== null && typeof v === 'object') return `{${Object.keys(v as object).sort().map((k) => `${JSON.stringify(k)}:${stable((v as Record<string, unknown>)[k])}`).join(',')}}`;
  return JSON.stringify(v);
}

/** what a catalog version stands for: every rule, threshold and state, and the severity thresholds */
export function fingerprint(c: Catalog): string {
  const core = { severity: c.severity, signals: c.signals.map((s) => ({ code: s.code, state: s.state, rule: s.rule, thresholds: s.thresholds, data: s.data, placement: s.placement.allowed })) };
  return createHash('sha256').update(stable(core)).digest('hex');
}

/* ── run records ─────────────────────────────────────────────────────── */

export interface RunRecord {
  kind: 'nercy_run'; version: 1; business: { code: string; type: string; size: string; access_step: number; systems: string[] };
  period: string; catalog_version: string; tool_commit: string;
  signals: Array<{ code: string; fired: number; confirmed: number; false: number; fixed: number; accepted_risk: number; open: number }>;
  opponent: null | { top_n: number; hits: { ops: number; opponent: number }; precision: { ops: number; opponent: number }; stability: { ops: number; opponent: number } };
  placement: { recommended: number; done: number };
  consent: 'yes' | 'no';
  /** YYYY-MM of the written consent; required when consent is yes */
  consent_month?: string;
}

let validate: ReturnType<Ajv2020['compile']> | null = null;
export function validateRun(doc: unknown): string[] {
  if (validate === null) validate = new Ajv2020({ allErrors: true, strict: true }).compile(runSchema);
  if (validate(doc)) {
    const r = doc as RunRecord; const errs: string[] = [];
    for (const s of r.signals) {
      const decided = s.confirmed + s.false + s.open;
      if (decided !== s.fired) errs.push(`${s.code}: confirmed + false + open (${decided}) must equal fired (${s.fired})`);
      if (s.fixed + s.accepted_risk > s.confirmed) errs.push(`${s.code}: fixed + accepted_risk (${s.fixed + s.accepted_risk}) exceed confirmed (${s.confirmed})`);
    }
    if (new Set(r.signals.map((s) => s.code)).size !== r.signals.length) errs.push('a signal code appears twice');
    if (r.placement.done > r.placement.recommended) errs.push('placement: done exceeds recommended');
    if (r.consent === 'yes' && r.consent_month === undefined) errs.push('consent is yes but consent_month (YYYY-MM of the written consent) is missing');
    return errs;
  }
  return (validate.errors ?? []).map((e) => `${e.instancePath || '/'} ${e.message ?? ''}`);
}

export function listFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const n of readdirSync(dir)) { const p = join(dir, n); if (statSync(p).isDirectory()) out.push(...listFiles(p)); else out.push(p); }
  return out.sort();
}

/** run records of a folder: every `*.json` except policy files */
export const runFiles = (dir: string): string[] => listFiles(dir).filter((f) => f.endsWith('.json'));

/* ── policy (owner's decisions) ──────────────────────────────────────── */

export interface Policy { publish_per_run_from_businesses: number | null; consent_method: string | null; note: string }
export const loadPolicy = (): Policy => readJson<Policy>(join(REPO, 'evidence/policy.json'));

/* ── summary ─────────────────────────────────────────────────────────── */

const pct = (a: number, b: number): string => (b === 0 ? '—' : `${Math.round((a / b) * 100)} %`);

/**
 * SUMMARY.md from run records. Only records with consent count. Below the publishing threshold (or while it is not
 * decided) the summary is aggregate only: no business types, no per-run rows.
 */
export function buildSummary(records: readonly RunRecord[], catalog: Catalog, policy: Policy, date: string): string {
  const rs = records.filter((r) => r.consent === 'yes');
  const businesses = new Set(rs.map((r) => r.business.code));
  const n = businesses.size;
  const perRun = policy.publish_per_run_from_businesses !== null && n >= policy.publish_per_run_from_businesses;
  const L: string[] = [];
  L.push(`Businesses: ${n} · runs: ${rs.length} · generated: ${date}`);
  L.push('');
  L.push('<!-- generated by `pnpm proof:summary` from run records; do not edit by hand -->');
  L.push('');
  L.push('# Summary of runs');
  L.push('');
  if (n === 0) {
    L.push('No published runs yet. The method is checked on synthetic cases only (`cases/`, `pnpm proof`).');
  } else {
    L.push(`Catalog versions in these runs: ${[...new Set(rs.map((r) => r.catalog_version))].sort().join(', ')}.`);
    L.push('');
    L.push('| Signal | Name | Businesses where found | Confirmed of found | Fixed of confirmed | Accepted risk of confirmed |');
    L.push('|---|---|---|---|---|---|');
    for (const s of catalog.signals) {
      const rows = rs.flatMap((r) => r.signals.filter((x) => x.code === s.code).map((x) => ({ r, x })));
      const found = new Set(rows.filter(({ x }) => x.fired > 0).map(({ r }) => r.business.code)).size;
      const sum = (k: 'fired' | 'confirmed' | 'fixed' | 'accepted_risk'): number => rows.reduce((a, { x }) => a + x[k], 0);
      L.push(`| ${s.code} | ${s.name} | ${found} of ${n} | ${pct(sum('confirmed'), sum('fired'))} | ${pct(sum('fixed'), sum('confirmed'))} | ${pct(sum('accepted_risk'), sum('confirmed'))} |`);
    }
    L.push('');
    L.push('Fixed counts only after a rescan shows the sign gone; accepted risk only with a recorded decision. The two shares are reported separately, never summed.');
    const opp = rs.filter((r) => r.opponent !== null);
    if (opp.length > 0) {
      const hit = opp.reduce((a, r) => a + (r.opponent!.hits.ops - r.opponent!.hits.opponent), 0);
      L.push('');
      L.push(`Against an agent without the tool: ${opp.length} run(s); the tool found ${hit >= 0 ? '+' : ''}${hit} more hits in the top-N in total.`);
    }
    const pl = rs.reduce((a, r) => ({ rec: a.rec + r.placement.recommended, done: a.done + r.placement.done }), { rec: 0, done: 0 });
    L.push('');
    L.push(`Placement: ${pl.rec} recommendation(s), ${pl.done} carried out.`);
    if (perRun) {
      L.push('');
      L.push('## Runs');
      L.push('');
      L.push('| Business | Type | Size | Step | Period | Catalog |');
      L.push('|---|---|---|---|---|---|');
      for (const r of [...rs].sort((a, b) => cmpCode(a.business.code, b.business.code) || cmpCode(a.period, b.period))) {
        L.push(`| ${r.business.code} | ${r.business.type} | ${r.business.size} | ${r.business.access_step} | ${r.period} | ${r.catalog_version} |`);
      }
    } else {
      L.push('');
      L.push('Per-run records and business types are not published yet (see `evidence/policy.json`).');
    }
  }
  return `${L.join('\n')}\n`;
}

const SEAL = /\n<!-- source: (repo|local) · records: (\d+) · body-sha256: ([0-9a-f]{64}) -->\n$/;
const sha = (s: string): string => createHash('sha256').update(s).digest('hex');

/** the summary with a seal line: where the records came from and a hash of the body, so a hand edit is caught */
export function sealSummary(body: string, source: 'repo' | 'local', records: number): string {
  return `${body}\n<!-- source: ${source} · records: ${records} · body-sha256: ${sha(body)} -->\n`;
}
export function readSeal(text: string): { body: string; source: 'repo' | 'local'; records: number; ok: boolean } | null {
  const t = text.replace(/\r\n/g, '\n');
  const m = SEAL.exec(t);
  if (m === null) return null;
  const body = t.slice(0, m.index);
  return { body, source: m[1] as 'repo' | 'local', records: Number(m[2]), ok: sha(body) === m[3] };
}

/* ── privacy ─────────────────────────────────────────────────────────── */

/** forbidden in anything under evidence/: each pattern names what it catches */
export const FORBIDDEN: ReadonlyArray<{ name: string; rx: RegExp }> = [
  { name: 'email', rx: /[\w.+-]+@[\w-]+\.[\w.-]+/ },
  { name: 'url or domain', rx: /\b(?:https?:\/\/|www\.)|\b[a-z0-9-]+\.(?:com|org|net|ru|ge|io|ai|app|dev|me|co|uk|de|ua|kz|by|info|biz|online|site|store|shop|pro)\b/i },
  { name: 'handle', rx: /(?<![\w.])@[A-Za-z][A-Za-z0-9_]{2,}/ },
  { name: 'phone', rx: /(?<![\w.])\+?\d[\d\s().-]{8,}\d(?![\w.])/ },
  { name: 'exact date', rx: /\b(?:19|20)\d{2}-\d{2}-\d{2}\b|\b\d{1,2}[./]\d{1,2}[./](?:19|20)?\d{2}\b/ },
  { name: 'long number or identifier', rx: /\b\d{5,}\b/ },
  { name: 'amount with currency', rx: /\d[\d\s.,]*\s?(?:₾|₽|\$|€|£|GEL|RUB|USD|EUR|руб|лари)/i },
  { name: 'token or key', rx: /\b(?:sk-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,}|xox[abp]-[A-Za-z0-9-]{10,}|eyJ[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{8,}|\d{8,10}:AA[A-Za-z0-9_-]{20,})/ },
  { name: 'IBAN or card', rx: /\b[A-Z]{2}\d{2}[A-Z0-9]{11,30}\b|\b(?:\d{4}[ -]?){3}\d{4}\b/ },
  { name: 'quote', rx: /[«»“”„]/ },
  { name: 'log line reference', rx: /\b[\w./-]+\.(?:log|jsonl|txt|py|sh|js|ts):\d+\b|\bmsg[:#]?\d+/i },
];

/** words that must never appear (names of businesses, people, domains): a local file outside the repository */
export function denylist(): string[] {
  const p = process.env['NERCY_DENYLIST'];
  if (p === undefined || p === '' || !existsSync(p)) return [];
  return readFileSync(p, 'utf8').split(/\r?\n/).map((s) => s.trim()).filter((s) => s.length >= 3 && !s.startsWith('#'));
}

export interface Hit { file: string; line: number; what: string; text: string }

export function scanText(file: string, text: string, deny: readonly string[] = []): Hit[] {
  const hits: Hit[] = [];
  const lines = text.split(/\r?\n/);
  lines.forEach((l, i) => {
    for (const f of FORBIDDEN) if (f.rx.test(l)) hits.push({ file, line: i + 1, what: f.name, text: l.trim().slice(0, 80) });
    const low = l.toLowerCase();
    for (const d of deny) if (low.includes(d.toLowerCase())) hits.push({ file, line: i + 1, what: 'denylisted word', text: '(hidden)' });
  });
  return hits;
}

/** the fields of a run record a person could write free text into are enums and patterns; strings are re-checked anyway */
export function scanRecordStrings(file: string, doc: unknown, deny: readonly string[] = []): Hit[] {
  const out: Hit[] = [];
  const walk = (v: unknown, path: string): void => {
    if (typeof v === 'string') out.push(...scanText(`${file}#${path}`, v, deny).map((h) => ({ ...h, line: 0 })));
    else if (Array.isArray(v)) v.forEach((x, i) => walk(x, `${path}/${i}`));
    else if (v !== null && typeof v === 'object') for (const [k, x] of Object.entries(v)) walk(x, `${path}/${k}`);
  };
  walk(doc, '');
  return out;
}

/** files allowed under evidence/ */
export const EVIDENCE_ALLOWED = /^evidence\/(?:SUMMARY\.md|policy\.json|README\.md|runs\/README\.md|runs\/B\d{2,}-(?:\d{4}-(?:\d{2}|Q[1-4]))\.json)$/;
