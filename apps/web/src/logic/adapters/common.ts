/**
 * The adapter contract (project section 3.2) and the checks `ops connect` runs on every adapter's output.
 *
 * An adapter is a pure function: the files of a source in, a nercy_schema v2 + an adapter_manifest out (+ a local
 * code map that never leaves the workspace). No network, no clock, no randomness: the same input gives the same
 * bytes. Knowledge of a concrete system lives only in its adapter. No `@ops/core` here: repository adapters
 * (adapters/<name>/) import this module from outside the app.
 */
import type { Manifest, SchemaDoc } from '../signals/types.js';

export interface InputFile { path: string; text: string }
export interface AdapterInput { id: string; files: InputFile[]; options: Record<string, unknown> }
export interface AdapterOutput { schema: SchemaDoc; manifest: Manifest; codes?: Record<string, string> }
export interface Adapter { name: string; version: string; run: (input: AdapterInput) => AdapterOutput | { error: string } }

/** stable codes by first appearance: the same input order gives the same codes */
export class Coder {
  private readonly map = new Map<string, string>();
  constructor(private readonly prefix: string, private readonly width = 0) {}
  code(raw: string): string {
    let c = this.map.get(raw);
    if (c === undefined) { c = `${this.prefix}${String(this.map.size + 1).padStart(this.width, '0')}`; this.map.set(raw, c); }
    return c;
  }
  has(raw: string): boolean { return this.map.has(raw); }
  entries(): Array<[string, string]> { return [...this.map.entries()].map(([raw, code]) => [code, raw]); }
}

export const json = (text: string): unknown => JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
export const baseName = (f: string): string => f.replace(/\\/g, '/').split('/').pop()!;
export const datePart = (at: string): string => at.slice(0, 10);
export function periodOf(dates: readonly string[], fallback = '1970-01-01'): { from: string; to: string } {
  const ds = dates.map(datePart).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort();
  return ds.length === 0 ? { from: fallback, to: fallback } : { from: ds[0]!, to: ds[ds.length - 1]! };
}

/* ── checks (ops connect) ─────────────────────────────────────────────── */

/** strings that look like a key, a token or a private key; a long letters+digits run counts too */
export const SECRET_PATTERNS: ReadonlyArray<[string, RegExp]> = [
  ['openai-like key', /\bsk-[A-Za-z0-9_-]{16,}/],
  ['github token', /\bgh[pousr]_[A-Za-z0-9]{20,}/],
  ['telegram bot token', /\b\d{8,10}:[A-Za-z0-9_-]{30,}/],
  ['jwt', /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/],
  ['bearer', /\bBearer\s+[A-Za-z0-9._~+/-]{16,}/i],
  ['private key', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  // a solid run of letters and digits (a hex hash, an API key); identifiers joined by _ or - are not tokens
  ['long token', /(?<![A-Za-z0-9])(?=[A-Za-z0-9]*\d)(?=[A-Za-z0-9]*[A-Za-z])[A-Za-z0-9]{32,}(?![A-Za-z0-9])/],
];
export function findSecret(s: string): string | null {
  for (const [name, re] of SECRET_PATTERNS) if (re.test(s)) return name;
  return null;
}
/** masks secret-looking runs and KEY=value pairs: for adapters, before anything is written */
export function maskSecrets(s: string): string {
  let out = s.replace(/\b([A-Z][A-Z0-9_]{2,})=("[^"]*"|'[^']*'|\S+)/g, '$1=***');
  out = out.replace(/\?[^\s"']*/g, '?***');
  for (const [, re] of SECRET_PATTERNS) out = out.replace(new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`), '***');
  return out;
}

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+\.[A-Za-z0-9.-]+/;
const PHONE = /(?<![\d-])\+?\d{10,15}(?![\d-])/;
/** a code must be a code: no Cyrillic, no capitalised word (a name), no @, no phone number */
export function codeProblem(code: string): string | null {
  if (/[Ѐ-ӿ]/.test(code)) return 'cyrillic';
  if (code.includes('@')) return '@';
  if (code.split(/[:._\-/]/).some((t) => /^\+?\d{7,}$/.test(t))) return 'phone';
  if (code.split(/[:._\-/\s]/).some((t) => /^[A-Z][a-z]{2,}$/.test(t))) return 'name';
  if (/\s/.test(code)) return 'space';
  return null;
}

export interface CheckResult { ok: boolean; problems: Array<{ check: 'evidence' | 'secrets' | 'pii' | 'codes' | 'volume'; where: string; what: string }> }

function walk(x: unknown, path: string, f: (s: string, path: string) => void): void {
  if (typeof x === 'string') f(x, path);
  else if (Array.isArray(x)) x.forEach((v, i) => walk(v, `${path}/${i}`, f));
  else if (x !== null && typeof x === 'object') for (const [k, v] of Object.entries(x)) walk(v, `${path}/${k}`, f);
}

/** the content checks of section 3.2 over a schema and its manifest that already passed their JSON schemas */
export function checkOutput(schema: SchemaDoc, manifest: Manifest): CheckResult {
  const problems: CheckResult['problems'] = [];
  const p = (check: CheckResult['problems'][number]['check'], where: string, what: string): void => { if (problems.length < 50) problems.push({ check, where, what }); };
  // evidence: every record carries a reference to its place in the source
  const evs: Array<[string, Array<{ ref: string }>]> = [
    ...schema.automations.map((a, i): [string, Array<{ ref: string }>] => [`/automations/${i}`, a.evidence]),
    ...schema.performers.map((a, i): [string, Array<{ ref: string }>] => [`/performers/${i}`, a.evidence]),
    ...schema.accounts.map((a, i): [string, Array<{ ref: string }>] => [`/accounts/${i}`, a.evidence]),
    ...schema.recipients.map((a, i): [string, Array<{ ref: string }>] => [`/recipients/${i}`, a.evidence]),
    ...schema.events.map((e, i): [string, Array<{ ref: string }>] => [`/events/${i}`, [e.evidence]]),
  ];
  for (const [w, list] of evs) if (list.length === 0 || list.some((e) => e.ref.trim() === '')) p('evidence', w, 'no evidence');
  // secrets and personal data: anywhere in the output
  for (const [name, doc] of [['schema', schema], ['manifest', manifest]] as const) {
    walk(doc, `${name}:`, (s, path) => {
      const sec = findSecret(s);
      if (sec !== null) p('secrets', path, sec);
      if (EMAIL.test(s)) p('pii', path, 'email');
      else if (PHONE.test(s)) p('pii', path, 'phone');
    });
  }
  // code fields: codes, not names
  const codes: Array<[string, string]> = [
    ...schema.performers.map((x, i): [string, string] => [`/performers/${i}/code`, x.code]),
    ...schema.accounts.flatMap((x, i): Array<[string, string]> => [[`/accounts/${i}/code`, x.code], ...(x.holder !== undefined ? [[`/accounts/${i}/holder`, x.holder] as [string, string]] : [])]),
    ...schema.recipients.map((x, i): [string, string] => [`/recipients/${i}/code`, x.code]),
    ...schema.automations.flatMap((a, i): Array<[string, string]> => [[`/automations/${i}/account`, a.account], ...a.notifies.map((n, k): [string, string] => [`/automations/${i}/notifies/${k}/id`, n.id])]),
    ...schema.events.map((e, i): [string, string] => [`/events/${i}/performer`, e.performer]),
  ];
  for (const [w, c] of codes) { const why = codeProblem(c); if (why !== null) p('codes', w, why); }
  // completeness: the manifest's volume is the records of the schema
  const records = schema.automations.length + schema.events.length;
  if (manifest.volume.records !== records) p('volume', '/volume/records', `manifest says ${manifest.volume.records}, schema holds ${records} (automations + events)`);
  return { ok: problems.length === 0, problems };
}
