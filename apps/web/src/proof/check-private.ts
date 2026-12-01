/**
 * `pnpm check:private [--staged]` — the privacy gate, the same in the pre-commit hook and in CI.
 *
 * Whole repository: no raw exports or keys by file name, no key-like strings, no personal paths, no word from the
 * local denylist (NERCY_DENYLIST, a file outside the repository). evidence/: only the allowed files; run records
 * only when the owner's publishing policy allows them (threshold of businesses with consent), valid by schema, with
 * consent and its month, and nothing forbidden inside.
 *
 * Exit 0 — clean; 1 — findings (printed without the matched text for denylisted words).
 */
import { execFileSync } from 'node:child_process';
import { denylist, EVIDENCE_ALLOWED, FORBIDDEN, loadPolicy, readSeal, REPO, scanRecordStrings, scanText, validateRun, type Hit, type Policy } from './lib.js';

const git = (...a: string[]): string => execFileSync('git', ['-C', REPO, ...a], { encoding: 'utf8', maxBuffer: 1 << 28 });

/** file names that are raw data, keys or working folders — never committed */
export const FORBIDDEN_PATHS: ReadonlyArray<{ name: string; rx: RegExp }> = [
  { name: 'control-case key', rx: /(^|\/)KEY_[^/]*$/i },
  { name: 'chat export', rx: /(^|\/)(result\.json|messages\d*\.html|_chat\.txt)$/i },
  { name: 'environment file', rx: /(^|\/)\.env(\.[^/]*)?$/ },
  { name: 'database file', rx: /\.(sqlite3?|db)$/i },
  { name: 'raw or working folder', rx: /(^|\/)(raw|private|snapshots?|work|derived_agent|sealed)\// },
  { name: 'key file', rx: /\.(pem|p12|pfx|key)$/i },
];
const ALLOWED_PATHS = [/(^|\/)\.env\.example$/];

const KEYLIKE = FORBIDDEN.find((f) => f.name === 'token or key')!.rx;
/** a real home folder; placeholders used in docs and fixtures (you, me, someone, user, …) are fine */
const PERSONAL_PATH = /\b[A-Z]:[\\/]+Users[\\/]+(?!(?:Public|runneradmin|someone|you|me|user|username|name|USER)\b|<)[A-Za-z0-9._-]+|(?<![\w/.])\/home\/(?!(?:runner|user|me|you|someone)\b|<)[a-z0-9._-]+\//;

/** files where key-like strings are fixtures of the checks themselves */
const KEYLIKE_FIXTURES = [/\.test\.ts$/, /(^|\/)__fixtures__\//, /^apps\/web\/src\/proof\/lib\.ts$/];

function isText(buf: Buffer): boolean { return !buf.subarray(0, 4000).includes(0); }

const RUN_FILE = /^evidence\/runs\/B/;

/** businesses with a consented record among the files — the publishing threshold counts these */
function consentedBusinesses(files: ReadonlyArray<{ path: string; read: () => Buffer }>): number {
  const codes = new Set<string>();
  for (const f of files) {
    if (!RUN_FILE.test(f.path)) continue;
    try {
      const d = JSON.parse(f.read().toString('utf8')) as { consent?: string; business?: { code?: unknown } };
      if (d.consent === 'yes' && typeof d.business?.code === 'string') codes.add(d.business.code);
    } catch { /* not JSON: reported below */ }
  }
  return codes.size;
}

export function check(files: ReadonlyArray<{ path: string; read: () => Buffer }>, deny: readonly string[], policy: Policy = loadPolicy()): Hit[] {
  const hits: Hit[] = [];
  const consented = consentedBusinesses(files);
  for (const f of files) {
    const p = f.path;
    for (const fp of FORBIDDEN_PATHS) if (fp.rx.test(p) && !ALLOWED_PATHS.some((a) => a.test(p))) hits.push({ file: p, line: 0, what: fp.name, text: '' });
    const buf = f.read();
    if (!isText(buf)) continue;
    const text = buf.toString('utf8');
    text.split(/\r?\n/).forEach((l, i) => {
      if (KEYLIKE.test(l) && !KEYLIKE_FIXTURES.some((r) => r.test(p))) hits.push({ file: p, line: i + 1, what: 'token or key', text: '(hidden)' });
      if (PERSONAL_PATH.test(l)) hits.push({ file: p, line: i + 1, what: 'personal path', text: l.trim().slice(0, 80) });
      const low = l.toLowerCase();
      for (const d of deny) if (low.includes(d.toLowerCase())) hits.push({ file: p, line: i + 1, what: 'denylisted word', text: '(hidden)' });
    });
    if (!p.startsWith('evidence/')) continue;
    if (!EVIDENCE_ALLOWED.test(p)) { hits.push({ file: p, line: 0, what: 'file not allowed under evidence/', text: '' }); continue; }
    if (RUN_FILE.test(p)) {
      if (policy.publish_per_run_from_businesses === null || policy.consent_method === null) {
        hits.push({ file: p, line: 0, what: 'per-run records are not published until the owner decides the threshold and the consent method (evidence/policy.json)', text: '' });
        continue;
      }
      if (consented < policy.publish_per_run_from_businesses) {
        hits.push({ file: p, line: 0, what: `per-run records are published only from ${policy.publish_per_run_from_businesses} businesses with consent (here ${consented}); until then the summary is aggregate only`, text: '' });
        continue;
      }
      let doc: unknown;
      try { doc = JSON.parse(text); } catch { hits.push({ file: p, line: 0, what: 'not JSON', text: '' }); continue; }
      for (const e of validateRun(doc)) hits.push({ file: p, line: 0, what: `schema: ${e}`, text: '' });
      if ((doc as { consent?: string }).consent !== 'yes') hits.push({ file: p, line: 0, what: 'no consent: the record stays local', text: '' });
      hits.push(...scanRecordStrings(p, doc, deny).filter((h) => h.what !== 'long number or identifier' || !/tool_commit/.test(h.file)));
      continue;
    }
    if (p === 'evidence/SUMMARY.md') {
      const seal = readSeal(text);
      if (seal === null || !seal.ok) { hits.push({ file: p, line: 0, what: 'SUMMARY.md is edited by hand or not sealed: rebuild it with pnpm proof:summary', text: '' }); continue; }
      // the generation date in the first line is the one date allowed
      hits.push(...scanText(p, seal.body.replace(/^(.*generated: )\d{4}-\d{2}-\d{2}/, '$1DATE'), deny));
      continue;
    }
    if (p.endsWith('.json') && p !== 'evidence/policy.json') continue;
    hits.push(...scanText(p, text, deny));
  }
  return hits;
}

function main(): void {
  const staged = process.argv.includes('--staged');
  const names = staged
    ? git('diff', '--cached', '--name-only', '--diff-filter=ACMR', '-z').split('\0').filter(Boolean)
    : git('ls-files', '-z').split('\0').filter(Boolean);
  // the index: what is (or would be) committed; CI checks out the commit, so the index equals HEAD there
  const files = names.map((path) => ({ path, read: (): Buffer => { try { return execFileSync('git', ['-C', REPO, 'show', `:${path}`], { maxBuffer: 1 << 28 }); } catch { return Buffer.alloc(0); } } }));
  const hits = check(files, denylist());
  for (const h of hits) console.error(`${h.file}${h.line > 0 ? `:${h.line}` : ''}  ${h.what}${h.text !== '' ? `  ${h.text}` : ''}`);
  console.log(hits.length === 0 ? `check:private — clean (${names.length} files${staged ? ', staged' : ''})` : `check:private — ${hits.length} finding(s)`);
  process.exit(hits.length === 0 ? 0 : 1);
}

if (process.argv[1] !== undefined && /check-private\.ts$/.test(process.argv[1])) main();
