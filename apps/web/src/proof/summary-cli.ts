/**
 * `pnpm proof:summary [--runs <dir>] [--date YYYY-MM-DD]` — builds evidence/SUMMARY.md from run records.
 * Default records: evidence/runs/ (published). `--runs` points at a local folder outside the repository: the
 * records stay there, only the aggregate summary is written (source: local).
 */
import { writeFileSync, renameSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { buildSummary, loadCatalog, loadPolicy, readJson, REPO, runFiles, sealSummary, validateRun, type RunRecord } from './lib.js';

const args = process.argv.slice(2);
const opt = (k: string): string | undefined => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : undefined; };
const dirArg = opt('--runs');
const dir = dirArg !== undefined ? resolve(dirArg) : join(REPO, 'evidence/runs');
const date = opt('--date') ?? new Date().toISOString().slice(0, 10);
if (dirArg !== undefined && resolve(dirArg).startsWith(REPO)) { console.error('--runs must be outside the repository (local records)'); process.exit(2); }
const records: RunRecord[] = [];
for (const f of runFiles(dir)) {
  const doc = readJson(f); const errs = validateRun(doc);
  if (errs.length > 0) { console.error(`${f}: ${errs.join('; ')}`); process.exit(1); }
  records.push(doc as RunRecord);
}
const body = buildSummary(records, loadCatalog(), loadPolicy(), date);
const out = join(REPO, 'evidence/SUMMARY.md');
writeFileSync(`${out}.tmp`, sealSummary(body, dirArg !== undefined ? 'local' : 'repo', records.length));
renameSync(`${out}.tmp`, out);
console.log(`evidence/SUMMARY.md: ${records.length} record(s), ${dirArg !== undefined ? 'local' : 'repo'}`);
