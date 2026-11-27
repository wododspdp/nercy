/**
 * П1 шаг 1.6 — замок «метки сквозь цепочку»: пакет с метками всех видов → вариант → подгонка → оптимизация → отчёт.
 *
 * Ожидание считается НЕЗАВИСИМО от `carryMarks`: какие числа изменил каждый шаг, тест узнаёт сам — сравнением чисел
 * сети до и после шага (файлы, которые отдали команды CLI). Дальше:
 *   • число, которое ни один шаг не тронул, в отчёте — с той же меткой, что в исходном пакете (бит-в-бит);
 *   • тронутое — со следом: шаги по порядку, было → стало каждого шага, и метка ДО первого шага (вид, источники).
 * До П1.6 подгонка снимала источники («эксперт», «MES») и молча перенормировала соседнюю долю, вариант и оптимизация
 * не оставляли ни слова о том, кто поменял число, а отчёт перечислял лишь «Допущений 22: … и ещё 16».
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

/** Мастерская с метками всех видов: замер (2 источника, подтверждено), эксперт с вилкой, интервью, пробел, «решено», система с вилкой у доли. */
function startNet(): SandboxNet {
  let n: SandboxNet = BUSINESS_TEMPLATES.find((t) => t.id === 'biz-workshop')!.make();
  n = setMark(n, 'ORD.serviceMean', { tag: 'measured', sources: [{ kind: 'observation', note: 'хронометраж', date: '2026-11-10' }, { kind: 'document', note: 'регламент' }] });
  n = setMark(n, 'MAKE.serviceMean', { tag: 'assumed', lo: 1.5, hi: 2.5, sources: [{ kind: 'analytics', note: 'эксперт: мастер' }] });
  n = setMark(n, 'QC.serviceMean', { tag: 'interview', sources: [{ kind: 'interview', note: 'старший ОТК', role: 'ОТК' }] });
  n = setMark(n, 'PACK.serviceMean', { tag: 'gap' });
  n = setMark(n, 'PACK.serviceCv', { tag: 'assumed', decided: true, source: 'решили на планёрке' });
  n = setMark(n, 'QC.to.MAKE', { tag: 'assumed', lo: 0.05, hi: 0.3, sources: [{ kind: 'system', note: 'MES' }] });
  // «решено» у числа, которое потом тронет рычаг оптимизации
  n = setMark(n, 'MAKE.servers', { ...n.params!['MAKE.servers']!, decided: true });
  return {
    ...n,
    calibration: [{ metric: 'leadP50', target: 5, tol: 0.5 }],
    levers: [
      // вариант: «замер», пробел и число эксперта (его потом двигает подгонка — след из двух шагов)
      { id: 'ordfix', cost: 10, ops: [{ set: 'ORD.serviceMean', value: 0.08 }, { set: 'PACK.serviceMean', value: 0.12 }, { set: 'MAKE.serviceMean', value: 2.2 }] },
      // оптимизация выбирает из этих
      { id: 'hire', cost: 100, ops: [{ scale: 'MAKE.servers', by: 1.5 }] },
      { id: 'fastqc', cost: 30, ops: [{ set: 'QC.serviceMean', value: 0.15 }] },
    ],
    optimize: { objective: 'leadP95' },
  };
}

const startPackage = (): string => JSON.stringify(migrate(JSON.parse(exportSandbox(startNet())), CREATED));
/** Б-23: вариант пакета — снова пакет (было: файл конструктора); сеть шага — через обратную миграцию */
const netOf = (text: string): SandboxNet => {
  const raw = JSON.parse(text) as { kind?: string };
  return importSandbox(raw.kind === PACKAGE_KIND ? JSON.stringify(unmigrate(raw as ModelPackage)) : text).net;
};

/** Что изменил шаг — по числам, не по меткам (независимо от реализации следа). */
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
    // каждый шаг что-то изменил — иначе замок ничего не стережёт на этом шаге
    for (const s of ch.steps) expect(changedPaths(s.before, s.after).length, `шаг ${s.kind} ничего не изменил`).toBeGreaterThan(0);
    // сценарий держит то, что стерегут мутации: число с двумя шагами и «решено», тронутое шагом
    expect(changedPaths(ch.steps[0]!.before, ch.steps[0]!.after)).toContain('MAKE.serviceMean');
    expect(changedPaths(ch.steps[1]!.before, ch.steps[1]!.after)).toContain('MAKE.serviceMean');
    expect(n0.params!['MAKE.servers']!.decided).toBe(true);
    const touched = new Map<string, Array<{ kind: TrailStepKind; from: number | undefined; to: number }>>();
    for (const s of ch.steps) for (const p of changedPaths(s.before, s.after)) {
      touched.set(p, [...(touched.get(p) ?? []), { kind: s.kind, from: markedNumber(s.before, p), to: markedNumber(s.after, p)! }]);
    }
    // ожидаемые точки цепочки: замер и пробел — вариантом, эксперт и система — подгонкой, соседняя доля — вслед, интервью — рычагом
    for (const p of ['ORD.serviceMean', 'PACK.serviceMean', 'MAKE.serviceMean', 'QC.to.MAKE', 'QC.to.PACK', 'MAKE.servers']) {
      expect(touched.has(p), `${p} не тронут цепочкой — сценарий замка разошёлся с ожиданием`).toBe(true);
    }
    const start: Record<string, ParamMark | undefined> = n0.params ?? {};
    for (const [p, label] of Object.entries(ch.reportLabels)) {
      const t = touched.get(p);
      if (t === undefined) {
        // нетронутое: метка отчёта = метка исходного пакета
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
      // метка ДО первого шага — та, что была в пакете
      const m0 = start[p];
      expect(trail[0]!.was.tag, `${p}: прежний вид`).toBe(m0?.tag ?? null);
      expect(trail[0]!.was.sources, `${p}: прежние источники`).toEqual(m0?.sources);
      // ревью П1.6 (LOW-11): без источников сравнение undefined с undefined пусто — тогда «источников не было» проверяется явно
      if (m0?.sources === undefined) expect(trail[0]!.was, `${p}: источников не было`).not.toHaveProperty('sources'); else expect(trail[0]!.was.sources!.length).toBeGreaterThan(0);
      if (m0?.decided === true) expect(trail[0]!.was.decided).toBe(true);
      // новое число не замерено и не «решено»
      expect(label.status, p).not.toBe('confirmed');
      expect(label.source, `${p}: новое число — не замер`).not.toBe('measurement');
      // число поставил шаг — это уже не пробел
      expect(label.status, `${p}: не пробел`).not.toBe('gap');
      expect(label.value, `${p}: число есть`).not.toBeNull();
      expect(label.confidence, p).not.toBe('decided');
      // каждая запись следа — строкой в разделе отчёта
      for (const e of trail) expect(ch.reportLines, p).toContain(`  ↳ ${trailLine(e)}`);
    }
    // все пути исходных меток — в отчёте (ни одна не выпала)
    for (const p of Object.keys(start)) expect(ch.reportLabels[p], p).toBeDefined();
    // и в Markdown — раздел меток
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
