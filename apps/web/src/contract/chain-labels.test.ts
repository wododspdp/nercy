/**
 * The "marks through the chain" lock: a package with marks of all kinds → variant → fit → optimisation → report.
 *
 * The expectation is computed INDEPENDENTLY of `carryMarks`: which numbers each step changed the test finds out itself — by comparing the
 * network numbers before and after the step (the files the CLI commands returned). Then:
 *   • a number no step touched is in the report with the same mark as in the source package (bit for bit);
 *   • a touched one — with a trail: steps in order, was → became for each step, and the mark BEFORE the first step (kind, sources).
 * Earlier the fit dropped the sources ("expert", "MES") and silently renormalised the neighbouring share, the variant and the optimisation
 * left no word about who changed the number, and the report listed only "22 assumptions: … and 16 more".
 */
import { describe, it, expect } from 'vitest';
import { BUSINESS_TEMPLATES } from '../logic/business-templates.js';
import { exportSandbox, importSandbox, type SandboxNet } from '../logic/sandbox.js';
import { markedNumber, sameMarkedNumber, setMark, type ParamMark } from '../logic/param-marks.js';
import { markablePaths } from '../logic/assumptions.js';
import { trailLine, type TrailStepKind } from '../logic/mark-trail.js';
import { meaningOf, migrate, unmigrate, PACKAGE_KIND, type ModelPackage } from './migrate.js';
import { checkPackageShape } from './validate.js';
import { opsCalibrateRun, opsOptimizeRun, opsVariantApply, parseOpsArgs, type OpsRunArgs } from '../cli/ops-run.js';
import { opsReport } from '../cli/ops-more.js';

const RUN: OpsRunArgs = { net: 'n.json', out: '-', full: false, seed: 3, replications: 3, warmup: 100, horizon: 3000 };
const CREATED = { packageId: 'chain-1.6', createdAt: '2026-11-21T00:00:00Z' };

/** A workshop with marks of all kinds: a measurement (2 sources, confirmed), an expert with a range, an interview, a gap, "decided", a system with a range at a share. */
function startNet(): SandboxNet {
  let n: SandboxNet = BUSINESS_TEMPLATES.find((t) => t.id === 'biz-workshop')!.make();
  n = setMark(n, 'ORD.serviceMean', { tag: 'measured', sources: [{ kind: 'observation', note: 'хронометраж', date: '2026-11-10' }, { kind: 'document', note: 'регламент' }] });
  n = setMark(n, 'MAKE.serviceMean', { tag: 'assumed', lo: 1.5, hi: 2.5, sources: [{ kind: 'analytics', note: 'эксперт: мастер' }] });
  n = setMark(n, 'QC.serviceMean', { tag: 'interview', sources: [{ kind: 'interview', note: 'старший ОТК', role: 'ОТК' }] });
  n = setMark(n, 'PACK.serviceMean', { tag: 'gap' });
  n = setMark(n, 'PACK.serviceCv', { tag: 'assumed', decided: true, source: 'решили на планёрке' });
  n = setMark(n, 'QC.to.MAKE', { tag: 'assumed', lo: 0.05, hi: 0.3, sources: [{ kind: 'system', note: 'MES' }] });
  // "decided" on a number the optimisation lever will touch later
  n = setMark(n, 'MAKE.servers', { ...n.params!['MAKE.servers']!, decided: true });
  return {
    ...n,
    calibration: [{ metric: 'leadP50', target: 5, tol: 0.5 }],
    levers: [
      // variant: "measurement", a gap and the expert's number (the fit moves it later — a trail of two steps)
      { id: 'ordfix', cost: 10, ops: [{ set: 'ORD.serviceMean', value: 0.08 }, { set: 'PACK.serviceMean', value: 0.12 }, { set: 'MAKE.serviceMean', value: 2.2 }] },
      // the optimisation chooses among these
      { id: 'hire', cost: 100, ops: [{ scale: 'MAKE.servers', by: 1.5 }] },
      { id: 'fastqc', cost: 30, ops: [{ set: 'QC.serviceMean', value: 0.15 }] },
    ],
    optimize: { objective: 'leadP95' },
  };
}

const startPackage = (): string => JSON.stringify(migrate(JSON.parse(exportSandbox(startNet())), CREATED));
/** a package variant is a package again (it used to be a constructor file); the step's network — through the reverse migration */
const netOf = (text: string): SandboxNet => {
  const raw = JSON.parse(text) as { kind?: string };
  return importSandbox(raw.kind === PACKAGE_KIND ? JSON.stringify(unmigrate(raw as ModelPackage)) : text).net;
};

/** What a step changed — by numbers, not by marks (independent of the trail implementation). */
function changedPaths(a: SandboxNet, b: SandboxNet): string[] {
  const paths = [...new Set([...markablePaths(a), ...markablePaths(b), ...Object.keys(a.params ?? {})])];
  return paths.filter((p) => {
    const x = markedNumber(a, p); const y = markedNumber(b, p);
    return y !== undefined && (x === undefined || !sameMarkedNumber(p, x, y));
  }).sort();
}

interface Chain { steps: Array<{ kind: TrailStepKind; before: SandboxNet; after: SandboxNet }>; reportLabels: Record<string, ReturnType<typeof meaningOf>>; reportLines: string[]; markdown: string; finalNet: SandboxNet }

async function runChain(): Promise<Chain> {
  const pkgText = startPackage();
  const n0 = netOf(JSON.stringify(unmigrate(JSON.parse(pkgText))));
  const v = opsVariantApply(pkgText, ['ordfix']);
  expect(v.code, v.errors.join(' | ')).toBe(0);
  const c = await opsCalibrateRun(v.netText!, 'v.json', { ...RUN, budget: 6 });
  expect(c.code, String(c.report.reason)).toBe(0);
  const o = await opsOptimizeRun(c.netText!, 'c.json', RUN);
  expect(o.error).toBeUndefined();
  expect(o.netText, 'оптимизация не отдала сеть лучшего набора').toBeDefined();
  const r = await opsReport(o.netText!, 'o.json', { ...RUN, names: true });
  expect(r.status, JSON.stringify(r.errors)).toBe('ok');
  const nv = netOf(v.netText!); const nc = netOf(c.netText!); const no = netOf(o.netText!);
  const sec = r.result!.sections.find((s) => s.title === 'Откуда числа (метки)');
  return {
    steps: [{ kind: 'variant', before: n0, after: nv }, { kind: 'calibration', before: nv, after: nc }, { kind: 'lever', before: nc, after: no }],
    reportLabels: r.result!.labels, reportLines: sec?.lines ?? [], markdown: r.result!.markdown, finalNet: no,
  };
}

describe('П1.6: метки сквозь цепочку вариант → подгонка → оптимизация → отчёт', () => {
  it('нетронутые числа — та же метка, тронутые — след каждого шага и метка до него', async () => {
    const ch = await runChain();
    const n0 = ch.steps[0]!.before;
    // every step changed something — otherwise the lock guards nothing at this step
    for (const s of ch.steps) expect(changedPaths(s.before, s.after).length, `шаг ${s.kind} ничего не изменил`).toBeGreaterThan(0);
    // the scenario holds what the mutations guard: a number with two steps and a "decided" one touched by a step
    expect(changedPaths(ch.steps[0]!.before, ch.steps[0]!.after)).toContain('MAKE.serviceMean');
    expect(changedPaths(ch.steps[1]!.before, ch.steps[1]!.after)).toContain('MAKE.serviceMean');
    expect(n0.params!['MAKE.servers']!.decided).toBe(true);
    const touched = new Map<string, Array<{ kind: TrailStepKind; from: number | undefined; to: number }>>();
    for (const s of ch.steps) for (const p of changedPaths(s.before, s.after)) {
      touched.set(p, [...(touched.get(p) ?? []), { kind: s.kind, from: markedNumber(s.before, p), to: markedNumber(s.after, p)! }]);
    }
    // expected chain points: the measurement and the gap — by the variant, the expert and the system — by the fit, the neighbouring share — following it, the interview — by the lever
    for (const p of ['ORD.serviceMean', 'PACK.serviceMean', 'MAKE.serviceMean', 'QC.to.MAKE', 'QC.to.PACK', 'MAKE.servers']) {
      expect(touched.has(p), `${p} не тронут цепочкой — сценарий замка разошёлся с ожиданием`).toBe(true);
    }
    const start: Record<string, ParamMark | undefined> = n0.params ?? {};
    for (const [p, label] of Object.entries(ch.reportLabels)) {
      const t = touched.get(p);
      if (t === undefined) {
        // untouched: the report mark = the source package mark
        expect(label, p).toEqual(meaningOf(n0, p));
        continue;
      }
      const trail = label.trail ?? [];
      expect(trail.map((e) => e.step), `${p}: шаги следа`).toEqual(t.map((x) => x.kind));
      trail.forEach((e, k) => {
        expect(e.from, `${p}: было на шаге ${k}`).toBe(t[k]!.from ?? null);
        expect(e.to, `${p}: стало на шаге ${k}`).toBe(t[k]!.to);
        expect(e.note.length, `${p}: что сделано на шаге ${k}`).toBeGreaterThan(0);
      });
      // the mark BEFORE the first step is the one that was in the package
      const m0 = start[p];
      expect(trail[0]!.was.tag, `${p}: прежний вид`).toBe(m0?.tag ?? null);
      expect(trail[0]!.was.sources, `${p}: прежние источники`).toEqual(m0?.sources);
      // without sources a comparison of undefined with undefined is empty — then "there were no sources" is checked explicitly
      if (m0?.sources === undefined) expect(trail[0]!.was, `${p}: источников не было`).not.toHaveProperty('sources'); else expect(trail[0]!.was.sources!.length).toBeGreaterThan(0);
      if (m0?.decided === true) expect(trail[0]!.was.decided).toBe(true);
      // the new number is neither measured nor "decided"
      expect(label.status, p).not.toBe('confirmed');
      expect(label.source, `${p}: новое число — не замер`).not.toBe('measurement');
      // a step set the number — it is no longer a gap
      expect(label.status, `${p}: не пробел`).not.toBe('gap');
      expect(label.value, `${p}: число есть`).not.toBeNull();
      expect(label.confidence, p).not.toBe('decided');
      // every trail entry is a line in the report section
      for (const e of trail) expect(ch.reportLines, p).toContain(`  ↳ ${trailLine(e)}`);
    }
    // all paths of the source marks are in the report (none dropped out)
    for (const p of Object.keys(start)) expect(ch.reportLabels[p], p).toBeDefined();
    // and in Markdown — the marks section
    expect(ch.markdown).toContain('## Откуда числа (метки)');
  }, 600_000);

  it('сеть конца цепочки → пакет: след проходит схему и обратный путь без потерь', async () => {
    const ch = await runChain();
    const pkg = migrate(JSON.parse(exportSandbox(ch.finalNet)), CREATED);
    const shape = checkPackageShape(pkg);
    expect(shape.ok, JSON.stringify(shape)).toBe(true);
    expect(Object.values(pkg.parameters).some((m) => (m.trail?.length ?? 0) > 0)).toBe(true);
    const again = migrate(JSON.parse(exportSandbox(netOf(JSON.stringify(unmigrate(pkg))))), CREATED);
    expect(again.parameters).toEqual(pkg.parameters);
  }, 600_000);

  it('ops variant: аргументы строгие', () => {
    expect(parseOpsArgs(['variant', 'n.json', '--out', 'v.json'])).toMatchObject({ ok: false });
    expect(parseOpsArgs(['variant', 'n.json', '--levers', 'a,,b', '--out', 'v.json'])).toMatchObject({ ok: false });
    expect(parseOpsArgs(['variant', 'n.json', '--levers', 'a,a', '--out', 'v.json'])).toMatchObject({ ok: false });
    expect(parseOpsArgs(['variant', 'n.json', '--levers', 'a', '--R', '3', '--out', 'v.json'])).toMatchObject({ ok: false });
    expect(parseOpsArgs(['variant', 'n.json', '--levers', 'a,b', '--out', 'v.json'])).toMatchObject({ ok: true, args: { cmd: 'variant', levers: ['a', 'b'] } });
    expect(parseOpsArgs(['optimize', 'n.json', '--out', 'r.json', '--net-out', 'best.json'])).toMatchObject({ ok: true, args: { netOut: 'best.json' } });
    const bad = opsVariantApply(exportSandbox(startNet()), ['nope']);
    expect(bad.code).toBe(1);
    expect(bad.errors.join(' ')).toMatch(/рычага «nope» нет/);
  });
});
