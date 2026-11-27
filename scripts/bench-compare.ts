/**
 * U2-П8 (Б-41, этап 0): замер времени `ops compare` на большой модели — сколько стоят сочетания допущений
 * (пары краёв + наборы входа, включены по умолчанию с U1).
 *
 *   npx tsx scripts/bench-compare.ts <база.json> <вариант.json>… [--R n] [--seed n] [--warmup t] [--horizon t] [--metric m]
 *   npx tsx scripts/bench-compare.ts --template biz-cafe [--ranges 0.3] [--out-dir папка] …   — синтетика: заготовка
 *       + вилки ±доля у времени работы шагов и у потока (метка «допущение») + вариант «+1 исполнитель на первом шаге»
 *
 * Печатает JSON: время всей команды `opsCompare` (как CLI, сочетания включены) и отдельно `verdictFlips` с
 * сочетаниями и без (те же R, сид, окно) — разница = цена сочетаний. Числа сравнения не меняет: только замер.
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import { opsCompare, loadNet, lastCompareTimings } from '../apps/web/src/cli/ops-more.js';
import { verdictFlips } from '../apps/web/src/logic/robustness.js';
import { useSandboxStore, SANDBOX_DEFAULTS } from '../apps/web/src/sandbox-store.js';
import { BUSINESS_TEMPLATES } from '../apps/web/src/logic/business-templates.js';
import { exportSandbox, type SandboxNet } from '../apps/web/src/logic/sandbox.js';
import type { CompareMetricId, ScenarioSpec } from '../apps/web/src/logic/scenarios.js';

const argv = process.argv.slice(2);
const opt = (n: string): string | undefined => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined; };
const num = (n: string): number | undefined => { const v = opt(n); return v === undefined ? undefined : Number(v); };
const flagged = new Set(['--R', '--seed', '--warmup', '--horizon', '--metric', '--template', '--ranges', '--out-dir']);
const positional = argv.filter((x, i) => !x.startsWith('--') && !flagged.has(argv[i - 1] ?? ''));

function synthetic(id: string, rel: number, dir: string): string[] {
  const t = BUSINESS_TEMPLATES.find((x) => x.id === id);
  if (t === undefined) throw new Error(`нет заготовки ${id}`);
  const net: SandboxNet = t.make();
  const params: NonNullable<SandboxNet['params']> = { ...(net.params ?? {}) };
  for (const s of net.stations) {
    if (typeof s.serviceMean === 'number' && s.serviceMean > 0) params[`${s.id}.serviceMean`] = { tag: 'assumed', lo: +(s.serviceMean * (1 - rel)).toPrecision(6), hi: +(s.serviceMean * (1 + rel)).toPrecision(6) };
  }
  const lam = (net.source as { lambda?: number }).lambda;
  if (typeof lam === 'number' && lam > 0) params['source.lambda'] = { tag: 'assumed', lo: +(lam * (1 - rel / 2)).toPrecision(6), hi: +(lam * (1 + rel / 2)).toPrecision(6) };
  const base: SandboxNet = { ...net, params };
  const v = structuredClone(base);
  const first = v.stations.find((s) => typeof s.servers === 'number')!;
  first.servers = (first.servers as number) + 1;
  mkdirSync(dir, { recursive: true });
  const a = join(dir, `${id}-ranges.json`); const b = join(dir, `${id}-plus1.json`);
  writeFileSync(a, exportSandbox(base)); writeFileSync(b, exportSandbox(v));
  return [a, b];
}

const files = opt('--template') !== undefined ? synthetic(opt('--template')!, num('--ranges') ?? 0.3, opt('--out-dir') ?? '.') : positional;
if (files.length < 2) { console.error('нужны база и хотя бы один вариант (или --template id)'); process.exit(2); }
const metric = (opt('--metric') ?? 'leadP95') as CompareMetricId;
const a = { net: files[0]!, out: '-', full: false, seed: num('--seed'), replications: num('--R'), warmup: num('--warmup'), horizon: num('--horizon'), metric };
const inputs = files.map((f) => ({ file: f, text: readFileSync(f, 'utf-8') }));

const t0 = Date.now();
const doc = await opsCompare(inputs, a as Parameters<typeof opsCompare>[1]);
const compareMs = Date.now() - t0;
if (doc.status !== 'ok') { console.log(JSON.stringify({ status: doc.status, errors: doc.errors }, null, 2)); process.exit(1); }
const R = Number(doc.meta['replications']);
const specs: ScenarioSpec[] = inputs.map((x, i) => {
  const l = loadNet(x.text);
  if (Array.isArray(l)) throw new Error(JSON.stringify(l));
  return { id: `v${i}`, label: basename(x.file), net: l.net, ...(i === 0 ? { baseline: true } : {}) };
});
const cfg = {
  seed: a.seed ?? SANDBOX_DEFAULTS.seed, warmup: a.warmup ?? SANDBOX_DEFAULTS.warmup, horizon: a.horizon ?? SANDBOX_DEFAULTS.horizon,
  R, metric, economics: useSandboxStore.getState().economics, eventBudget: Infinity,
};
// --split: переворот отдельно с сочетаниями и без (ещё два полных прохода — долго); иначе — только фазы команды
const split = argv.includes('--split');
const t1 = Date.now();
const solo = split ? verdictFlips(specs, { ...cfg, joint: false }) : null;
const soloMs = Date.now() - t1;
const t2 = Date.now();
const joint = split ? verdictFlips(specs, cfg) : null;
const jointMs = Date.now() - t2;
void solo;
const rb = doc.result!.robustness;
console.log(JSON.stringify({
  files: files.map((f) => basename(f)), stations: specs[0]!.net.stations.length, metric, R, edgeR: joint?.R ?? null,
  checked: rb.checked.length, notChecked: rb.notChecked.length, jointBudget: rb.jointBudget ?? null,
  sec: {
    compareCommand: compareMs / 1000,
    phases: Object.fromEntries(Object.entries(lastCompareTimings).map(([k, v]) => [k, (v ?? 0) / 1000])),
    ...(split ? { flipsSolo: soloMs / 1000, flipsJoint: jointMs / 1000, jointExtra: (jointMs - soloMs) / 1000 } : {}),
  },
  headline: rb.headline,
}, null, 2));
process.exit(0);
