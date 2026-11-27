/**
 * Мутационный харнесс Ф51-Б2 (диагностика выхода на режим и длины прогона).
 *
 *   node tools/mutate-runlength.mjs         # все 16 мутаций
 *   node tools/mutate-runlength.mjs A7      # одну
 *
 * Зачем он лежит в репозитории, а не удалён после прогона: «замки зелёные» и
 * «замки что-то стерегут» — разные утверждения, и второе проверяется только
 * так. Прогон 2026-08-05: 16 из 16 мутаций УБИТЫ, причём две из них выжили с
 * первого раза и вскрыли настоящие дефекты —
 *   A3: ничья MSER решалась в пользу большего усечения незаметно (на непрерывных
 *       данных точных ничьих не бывает; ловится только постоянным рядом);
 *   A7: конъюнкт по r₁ батч-средних не был ничем накрыт, и текст предупреждения
 *       говорил «интервал ЗАНИЖЕН» даже там, где он ЗАВЫШЕН (цикл в ряду).
 *
 * Три правила, без которых харнесс врёт:
 *  1. БАЗА гоняется ВНУТРИ цикла и ТЕМ ЖЕ запускателем — иначе сломанный
 *     запускатель выглядит как «все мутации красные».
 *  2. Фрагмент обязан встречаться в файле РОВНО ОДИН раз, иначе мутация
 *     молча попадает в соседнюю функцию.
 *  3. Файл восстанавливается из памяти, а не через `git checkout` — тот сносит
 *     незакоммиченное.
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
