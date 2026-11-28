/**
 * Locks for case gaps about output and checks (docs/cases/*\/GAPS.md):
 *  the headline names a trip / road / external party and the strongest tornado lever when the jam is not the main factor;
 *  validate ⊇ run refusals (engine probe) — an invariant over all case models and contract examples;
 *  a variant with a hire passes validate (the applied lever is removed from levers);
 *  compare does not reward customers leaving (losses alongside, a verdict accounting for those who left, a warning).
 *
 * The input comes from real producers: committed `ops run`/`ops explain` outputs of the cases, the case models, the CLI itself.
 * Run: npx vitest run apps/web/src/logic/u2p7-gaps.test.ts --minWorkers=1 --maxWorkers=1
 */
import { describe, it, expect } from 'vitest';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Ajv2020 from 'ajv/dist/2020.js';
import { opsMain } from '../cli/ops-run.js';
import { mainFactorOf, type ExplainLever } from '../cli/ops-more.js';
import { runHeadline } from './run-headline.js';
import { mainLine, timeShares } from './system-headline.js';
import { verdictWithLosses, lossWarning, LOSS_MATERIAL_PP, type LossDelta } from './compare-losses.js';
import { engineStartProblem, engineProbe } from './engine-probe.js';
import { lintPackage } from '../contract/lint.js';
import { importSandbox } from './sandbox.js';
import { unmigrate, type ModelPackage } from '../contract/migrate.js';

const CASES = fileURLToPath(new URL('../../../../docs/cases/', import.meta.url));
const CONTRACT = fileURLToPath(new URL('../../../../contract/', import.meta.url));
const readJson = (f: string): any => JSON.parse(readFileSync(f, 'utf8'));
const ajv = new Ajv2020({ allErrors: true, strict: true, strictRequired: false, allowUnionTypes: true });
const outSchema = ajv.compile(readJson(join(CONTRACT, 'output.schema.json')) as object);
const conforms = (doc: unknown): string | true => (outSchema(doc) ? true : ajv.errorsText(outSchema.errors));

async function ops(argv: string[]): Promise<{ code: number; env: any }> {
  let out = '';
  const code = await opsMain(argv, () => {}, (s) => { out += s; });
  return { code, env: JSON.parse(out) };
}
const netOf = (c: string, f = 'net.json') => unmigrate(readJson(join(CASES, c, f)) as ModelPackage).net;

/* ── the headline ─────────────────────────────────────────────────────── */

describe('Б-820: «Главное» видит рейс, дорогу и внешнего участника', () => {
  it('склад (GAPS № 1): первая строка — ждут утреннего рейса, а не «все заняты»', () => {
    const r = readJson(join(CASES, 'warehouse-delivery/out/run.json')).result;
    const net = netOf('warehouse-delivery');
    const h = runHeadline(r, net);
    expect(h.lines[0]!.key).toBe('main');
    expect(h.lines[0]!.value).toMatch(/^ждут рейса «.+» — \d+% всего времени ожидания и пути \(≈ [\d,]+ ч в среднем на вышедшую заявку\)$/);
    const ts = timeShares(r, net)!;
    expect(ts.parts[0]).toMatchObject({ kind: 'trip', id: 'WAVE_AM' });
    // the same scale: Σ of shares = 1; per job — by Little (heldMean ÷ flow); GAPS: "the morning trip — 7.6 h per job"
    expect(ts.parts.reduce((a, p) => a + p.share, 0)).toBeCloseTo(1, 12);
    expect(ts.parts[0]!.perJob!).toBeCloseTo(r.perTransit.find((t: any) => t.id === 'WAVE_AM').heldMean / r.throughput, 12);
    expect(ts.parts[0]!.perJob!).toBeGreaterThan(7);
    // those that arrived but were not accepted are a part of their own (in the denominator sum), not lost
    const blk = r.perTransit.find((t: any) => t.id === 'WAVE_AM').blockedMean;
    expect(ts.parts.find((p) => p.kind === 'blocked' && p.id === 'WAVE_AM')!.count).toBe(blk);
    expect(ts.total).toBeCloseTo(ts.parts.reduce((a, p) => a + p.count, 0), 12);
    // the previous lines are in place and unchanged (the new line is only added)
    expect(h.lines.slice(1).map((l) => l.key)).toEqual(runHeadline({ ...r, perTransit: [] }, net).lines.map((l) => l.key));
    expect(h.lines.slice(1)).toEqual(runHeadline({ ...r, perTransit: [] }, net).lines);
  });

  it('B2B (GAPS № 5): дороги клиента больше очередей — названа дорога', () => {
    const r = readJson(join(CASES, 'b2b-sales/out/run.json')).result;
    const l = mainLine(r, netOf('b2b-sales'), 'ч')!;
    expect(l.key).toBe('main');
    expect(l.value).toMatch(/^(в пути|у внешнего участника) «/);
  });

  it('очереди шагов главнее дорог — строки «Главное» нет (производство: выход прежний)', () => {
    const r = readJson(join(CASES, 'manufacturing/out/run.json')).result;
    const net = netOf('manufacturing');
    expect(timeShares(r, net)!.parts[0]!.kind).toBe('queue');
    expect(mainLine(r, net, 'ч')).toBeNull();
    expect(runHeadline(r, net).lines.some((x) => x.key === 'main')).toBe(false);
  });

  it('сеть без дорог — timeShares null, строки нет', () => {
    const r = readJson(join(CASES, 'warehouse-delivery/out/run.json')).result;
    const net = { ...netOf('warehouse-delivery'), transits: [] };
    expect(timeShares(r, net)).toBeNull();
    expect(timeShares({ ...r, perTransit: undefined }, netOf('warehouse-delivery'))).toBeNull();
  });

  it('производство (GAPS № 1): сильнейший рычаг торнадо — поставщик, не затор «Сборка» → «Главное»', () => {
    const ex = readJson(join(CASES, 'manufacturing/out/explain.json')).result;
    const net = netOf('manufacturing');
    const mf = mainFactorOf(net, ex.bottleneck.id, ex.lever as ExplainLever, ex.levers as ExplainLever[], ex.headline)!;
    expect(mf).toMatchObject({ paramId: 'SUPPLY.tau', bottleneck: 'ASM' });
    expect(mf.bottleneckElasticity).toBeCloseTo(ex.levers.find((x: any) => x.paramId === 'ASM.tau').elasticity, 12);
    expect(mf.text).toMatch(/Поставщик/);
    // a lever on the jam is not "the main factor"; half as strong — not either
    expect(mainFactorOf(net, 'SUPPLY', ex.lever, ex.levers, ex.headline)).toBeNull();
    expect(mainFactorOf(net, ex.bottleneck.id, { ...ex.lever, elasticity: 0.19 }, ex.levers, ex.headline)).toBeNull();
    expect(mainFactorOf(net, ex.bottleneck.id, { ...ex.lever, elasticity: 0.21 }, ex.levers, ex.headline)).not.toBeNull();
  });

  it('склад: «Главное» по времени уже есть — рычаг торнадо вторым «главным» не спорит', () => {
    const ex = readJson(join(CASES, 'warehouse-delivery/out/explain.json')).result;
    const net = netOf('warehouse-delivery');
    const r = readJson(join(CASES, 'warehouse-delivery/out/run.json')).result;
    const h = runHeadline(r, net).lines;
    expect(mainFactorOf(net, ex.bottleneck.id, ex.lever, ex.levers, h)).toBeNull();
  });
});

/* ── validate ⊇ run refusals ───────────────────────────────────────────── */

/** all case models and contract examples: 1.0 packages and 0.x builder files */
function allModels(): string[] {
  const out: string[] = [];
  for (const c of readdirSync(CASES)) {
    const dir = join(CASES, c);
    for (const d of [dir, join(dir, 'out')]) {
      if (!existsSync(d)) continue;
      for (const f of readdirSync(d)) {
        if (!f.endsWith('.json')) continue;
        // a known issue: the run of a pool with shifts hangs — the lock does not run `run` on it; the probe has a separate test
        if (c === 'sales-team' && f === 'net-wait.json') continue;
        const kind = (() => { try { return readJson(join(d, f)).kind; } catch { return undefined; } })();
        if (kind === 'ops-architect/model-package' || kind === 'ops-architect/sandbox-net') out.push(join(d, f));
      }
    }
  }
  for (const f of readdirSync(join(CONTRACT, 'examples/valid'))) out.push(join(CONTRACT, 'examples/valid', f));
  return out.sort();
}

/** hand-made combinations that the engine rejects only at the start of a run */
function mutants(dir: string): string[] {
  const files = [join(CASES, 'manufacturing/net-preempt.json')];
  // a place resource that no step requires: the engine would "silently ignore" it
  const ghost = readJson(join(CASES, 'manufacturing/net.json'));
  ghost.model.assets.push({ id: 'ghost', capacity: 1 });
  const g = join(dir, 'ghost-asset.json');
  writeFileSync(g, JSON.stringify(ghost));
  files.push(g);
  return files;
}

describe('Б-821: validate ⊇ отказы run — инвариант по всем моделям кейсов и примерам', () => {
  it('manufacturing GAPS № 2: срочный прерывает раскрой на станке — validate тоже отказ (L100, текст движка)', async () => {
    const v = await ops(['validate', join(CASES, 'manufacturing/net-preempt.json')]);
    expect(v.env.status).toBe('invalid');
    expect(v.env.errors.map((e: any) => e.code)).toEqual(['L100_MODEL_ERROR']);
    expect(v.env.errors[0].text).toMatch(/^движок отклонит прогон: .*совместные ресурсы вместе с вытеснением/);
    expect(conforms(v.env)).toBe(true);
  });

  it('проба не виснет: предел событий/времени → «проба не завершилась» (предупреждение L190), а не отказ модели', () => {
    const net = netOf('warehouse-delivery');
    const p = engineProbe(net, { maxEvents: 2, maxMs: 60_000 });
    expect(p).toMatchObject({ limit: expect.stringMatching(/^проба не завершилась: больше 2 событий/) });
    expect(engineProbe(net)).toBeNull();
    // the model on which the run hangs (pool + shifts) — the probe returns within the limit
    const t0 = Date.now();
    const w = importSandbox(readFileSync(join(CASES, 'sales-team/net-wait.json'), 'utf8')).net;
    const pw = engineProbe(w);
    expect(pw === null || 'limit' in pw).toBe(true);
    expect(Date.now() - t0).toBeLessThan(20_000);
    // in the linter the limit is warning L190, the probe gives no errors
    const lim = lintPackage(readJson(join(CASES, 'manufacturing/net.json')));
    expect(lim.issues.filter((i) => /^движок отклонит/.test(i.text))).toEqual([]);
  }, 60_000);

  it('проба движка: годная сеть — null; сеть кейса со станком без вытеснения — null', () => {
    expect(engineStartProblem(netOf('manufacturing'))).toBeNull();
    expect(engineStartProblem(netOf('manufacturing', 'net-preempt.json'))).toMatch(/вытеснением/);
  });

  it('каждая модель: run отказал → validate invalid (и прогон, и проверка — CLI)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'u2p7-'));
    try {
      const files = [...allModels(), ...mutants(dir)];
      expect(files.length).toBeGreaterThan(30);
      const refusedByRun: string[] = [];
      let ran = 0;
      for (const f of files) {
        const r = await ops(['run', f, '--out', '-', '--R', '1', '--seed', '1', '--warmup', '0', '--horizon', '100']);
        // one window for all models; exit code 2 (arguments) would make the lock worthless — it must not occur
        expect({ f, code: r.code }).not.toEqual({ f, code: 2 });
        if (r.code === 0) { ran++; continue; }
        refusedByRun.push(f);
        const v = await ops(['validate', f]);
        expect({ f, status: v.env.status, run: r.env.errors }).toMatchObject({ f, status: 'invalid' });
      }
      // the lock is not empty: the set does contain run refusals (both mutants)
      expect(refusedByRun.length).toBeGreaterThanOrEqual(2);
      expect(ran).toBeGreaterThan(20);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, 600_000);
});

/* ── a variant with a hire ─────────────────────────────────────────────── */

describe('Б-822: вариант с наймом — законный рычаг', () => {
  const HIRE: Array<[string, string]> = [['warehouse-delivery', 'night3'], ['manufacturing', 'asm5'], ['b2b-sales', 'ae4'], ['b2b-sales', 'sdr3']];
  for (const [c, lever] of HIRE) {
    it(`${c} --levers ${lever}: вариант проходит validate, применённый рычаг убран, прочие на месте`, async () => {
      const dir = mkdtempSync(join(tmpdir(), 'u2p7v-'));
      try {
        const out = join(dir, 'v.json');
        const r = await ops(['variant', join(CASES, c, 'net.json'), '--levers', lever, '--out', out]);
        expect(r.code).toBe(0);
        const base = readJson(join(CASES, c, 'net.json'));
        const v = readJson(out);
        const ids = (p: any): string[] => (p.model.levers ?? []).map((l: any) => l.id);
        expect(ids(v)).toEqual(ids(base).filter((x) => x !== lever));
        const val = await ops(['validate', out]);
        expect(val.env.errors).toEqual([]);
        expect(val.env.status).toBe('ok');
        // the committed case variant is the same file (regenerated by the same ops variant)
        expect(v).toEqual(readJson(join(CASES, c, `net-${lever}.json`)));
      } finally { rmSync(dir, { recursive: true, force: true }); }
    });
  }
});

/* ── compare and losses ────────────────────────────────────────────────── */

const loss = (verdict: LossDelta['verdict'], diff: number): LossDelta => ({ share: 0.3, diff, ciLo: diff - 0.001, ciHi: diff + 0.001, verdict, material: (verdict === 'better' || verdict === 'worse') && Math.abs(diff) >= LOSS_MATERIAL_PP });

describe('Б-823: вердикт с учётом ушедших', () => {
  it('правило: куплено уходом → trade-off; дождались → trade-off; без разницы по времени → по потерям', () => {
    expect(verdictWithLosses('leadP95', 'better', loss('worse', 0.29))).toBe('trade-off');
    expect(verdictWithLosses('leadMean', 'worse', loss('better', -0.2))).toBe('trade-off');
    expect(verdictWithLosses('leadP95', 'immaterial', loss('worse', 0.05))).toBe('worse');
    expect(verdictWithLosses('leadP95', 'indistinguishable', loss('better', -0.05))).toBe('better');
    expect(verdictWithLosses('leadP95', 'better', loss('better', -0.05))).toBe('better');
    expect(verdictWithLosses('leadP95', 'worse', loss('worse', 0.05))).toBe('worse');
    // insignificant (< 1 p.p.) or indistinguishable — the metric's verdict
    expect(verdictWithLosses('leadP95', 'better', loss('worse', 0.009))).toBe('better');
    expect(verdictWithLosses('leadP95', 'better', loss('indistinguishable', 0.2))).toBe('better');
    // a metric where those who left are already accounted for — as is
    expect(verdictWithLosses('throughput', 'better', loss('worse', 0.29))).toBe('better');
    expect(verdictWithLosses('profit', 'better', loss('worse', 0.29))).toBe('better');
    expect(verdictWithLosses('leadP95', 'not-run', loss('worse', 0.29))).toBe('not-run');
    expect(lossWarning('v.json', 'p95', 'better', 'better', loss('worse', 0.009))).toBeNull();
    expect(lossWarning('v.json', 'p95', 'better', 'trade-off', loss('worse', 0.29))).toMatch(/куплено уходом/);
    expect(lossWarning('v.json', 'p95', 'worse', 'trade-off', loss('better', -0.2))).toMatch(/дожидаются/);
  });

  it('ресторан (GAPS № 2): терпение 20 мин — p95 «лучше», но с учётом ушедших — размен, предупреждение с ДИ', async () => {
    const r = await ops(['compare', join(CASES, 'restaurant/model.json'), join(CASES, 'restaurant/out/variant-patience.json'),
      '--metric', 'leadP95', '--out', '-', '--R', '3', '--seed', '1', '--warmup', '500', '--horizon', '3000']);
    expect(r.code).toBe(0);
    expect(conforms(r.env)).toBe(true);
    const [b, v] = r.env.result.rows;
    expect(b.loss).toMatchObject({ diff: 0, verdict: 'indistinguishable', material: false });
    expect(v.verdict).toBe('better');
    expect(v.loss.verdict).toBe('worse');
    expect(v.loss.diff).toBeGreaterThan(0.1);
    expect(v.loss.ciLo).toBeGreaterThan(0);
    // the same share as in the row (the mean over replications ≈ the pooled one)
    expect(v.loss.share).toBeCloseTo(v.lossShare, 1);
    expect(v.verdictWithLosses).toBe('trade-off');
    expect(r.env.result.warnings.some((w: string) => /куплено уходом клиентов/.test(w))).toBe(true);
  }, 300_000);
});
