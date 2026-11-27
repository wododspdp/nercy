/**
 * Mutation harness for the warm-up and run-length diagnostics.
 *
 *   node tools/mutate-runlength.mjs         # all 16 mutations
 *   node tools/mutate-runlength.mjs A7      # one
 *
 * Why it lives in the repository instead of being deleted after a run: "the locks are
 * green" and "the locks guard something" are different claims, and the second can only
 * be checked this way. In the reference run all 16 mutations were KILLED, and two of
 * them survived at first and exposed real defects —
 *   A3: an MSER tie was silently resolved in favour of the larger truncation (exact ties
 *       do not occur on continuous data; only a constant series catches it);
 *   A7: the conjunct on r₁ of the batch means was not covered by anything, and the warning
 *       text said "the interval is UNDERSTATED" even where it is OVERSTATED (a cycle in the series).
 *
 * Three rules without which the harness lies:
 *  1. The BASELINE runs INSIDE the loop and with THE SAME launcher — otherwise a broken
 *     launcher looks like "all mutations are red".
 *  2. The fragment must occur in the file EXACTLY ONCE, otherwise the mutation
 *     silently lands in a neighbouring function.
 *  3. The file is restored from memory, not via `git checkout` — that would wipe
 *     uncommitted changes.
 */
import { execSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';

const ROOT = process.cwd();
const AN = `${ROOT}/packages/analytic/src/runlength.ts`;
const WEB = `${ROOT}/apps/web/src/logic/run-length.ts`;
const T_AN = 'packages/analytic/src/runlength.test.ts';
const T_WEB = 'apps/web/src/logic/run-length.test.ts';

const MUTS = [
  { id: 'A1 MSER argmin выключен', f: AN, t: T_AN,
    from: '    if (v < best) {', to: '    if (false) {' },
  { id: 'A2 MSER без потолка усечения', f: AN, t: T_AN,
    from: '  const dMax = Math.floor(m * MSER_MAX_DISCARD);', to: '  const dMax = m - 2;' },
  { id: 'A3 MSER ничья в пользу БОЛЬШЕГО усечения', f: AN, t: T_AN,
    from: '    if (v < best) {', to: '    if (v <= best) {' },
  { id: 'A4 Уэлч: полоса убрана (возврат к первому пересечению)', f: AN, t: T_AN,
    from: '  const band = Math.max(WELCH_BAND_SD * (Number.isFinite(plateauSd) ? plateauSd : 0), 1e-12);',
    to: '  const band = 1e-12;' },
  { id: 'A5 Уэлч: проверка «это плато» выключена', f: AN, t: T_AN,
    from: '  if (crossings < WELCH_MIN_CROSSINGS) {', to: '  if (false) {' },
  { id: 'A6 батчи: конъюнкт lengthOk убран', f: AN, t: T_AN,
    from: '  const independent = batchOk && lengthOk;', to: '  const independent = batchOk;' },
  { id: 'A7 батчи: конъюнкт batchOk убран', f: AN, t: T_AN,
    from: '  const independent = batchOk && lengthOk;', to: '  const independent = lengthOk;' },
  { id: 'A8 последовательная: всегда «достигнуто»', f: AN, t: T_AN,
    from: '    if (Number.isFinite(half) && half <= goal) {', to: '    if (Number.isFinite(half)) {' },
  { id: 'A9 совет: конъюнкт про not-reached убран', f: AN, t: T_AN,
    from: "  const enough = verdict !== 'not-reached' && configured >= recommended;",
    to: '  const enough = configured >= recommended;' },
  { id: 'A10 совет: конъюнкт про сравнение чисел убран', f: AN, t: T_AN,
    from: "  const enough = verdict !== 'not-reached' && configured >= recommended;",
    to: "  const enough = verdict !== 'not-reached';" },
  { id: 'A11 батчи: полуширина по НАИВНОЙ формуле', f: AN, t: T_AN,
    from: '  const halfWidth = t * se;',
    to: '  const halfWidth = tCritical95(used - 1) * (sampleSd(raw) / Math.sqrt(used));' },
  { id: 'B1 рекомендация = МЕНЬШИЙ из двух методов', f: WEB, t: T_WEB,
    from: "  const recommendedWarmup = verdict === 'not-reached' ? cfg.horizon : hi;",
    to: "  const recommendedWarmup = verdict === 'not-reached' ? cfg.horizon : lo;" },
  { id: 'B2 Литтл: всегда сходится', f: WEB, t: T_WEB,
    from: '  const holds = Number.isFinite(gap) && Math.abs(gap) <= LITTLE_TOLERANCE;',
    to: '  const holds = true;' },
  { id: 'B3 наблюдаемая: только очередь, без обслуживаемых', f: WEB, t: T_WEB,
    from: "    const v = observable === 'queue' ? p.qLen : p.qLen + p.busy;",
    to: '    const v = p.qLen;' },
  { id: 'B4 предупреждение «прогрев съедает пилот» убрано', f: WEB, t: T_WEB,
    from: "  if (verdict !== 'not-reached' && recommendedWarmup > PILOT_WARMUP_SHARE_WARN * cfg.horizon) {",
    to: '  if (false) {' },
  { id: 'B5 пилот идёт С прогревом (разгон отрезан ДО замера)', f: WEB, t: T_WEB,
    from: '        warmup: 0,\n        horizon: cfg.horizon,\n        telemetry: { bucket },',
    to: '        warmup: cfg.configuredWarmup,\n        horizon: cfg.horizon,\n        telemetry: { bucket },' },
];

function run(testFile) {
  try {
    execSync(`npx vitest run ${testFile}`, { cwd: ROOT, stdio: 'pipe', timeout: 900_000 });
    return 'PASS';
  } catch (e) {
    const out = String(e.stdout ?? '') + String(e.stderr ?? '');
    return /failed/.test(out) ? 'FAIL' : `ERR(${e.status})`;
  }
}

const only = process.argv[2];
const results = [];
for (const m of MUTS) {
  if (only !== undefined && !m.id.startsWith(only)) continue;
  const base = run(m.t);
  const orig = readFileSync(m.f, 'utf8');
  const count = orig.split(m.from).length - 1;
  if (count !== 1) {
    results.push(`${m.id}: ⛔ ФРАГМЕНТ ВСТРЕЧАЕТСЯ ${count} РАЗ — мутация НЕ применена`);
    console.log(results[results.length - 1]);
    continue;
  }
  writeFileSync(m.f, orig.replace(m.from, m.to), 'utf8');
  const mutated = run(m.t);
  writeFileSync(m.f, orig, 'utf8');
  const verdict = base === 'PASS' && mutated === 'FAIL' ? '✅ УБИТА' : `🔴 ВЫЖИЛА (база=${base}, мутант=${mutated})`;
  results.push(`${m.id}: ${verdict}`);
  console.log(results[results.length - 1]);
}
console.log('\n===== ИТОГ =====');
for (const r of results) console.log(r);
