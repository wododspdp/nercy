/**
 * `ops apply-fit` — shape from `ops discover --fit-out` into the model. The input comes from the real producer:
 * engine run → journal (`modelLogCsv`) → `ops discover --fit-out` → this fit file and this draft.
 */
import { describe, it, expect } from 'vitest';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simulate } from '@ops/core';
import { opsDiscoverApply } from './ops-run.js';
import { opsApplyFitApply, opsApplyFitMain, parseApplyFitArgs, chooseShape } from './ops-apply-fit.js';
import type { StepFitRow } from '../logic/step-fits.js';
import { modelLogCsv } from '../logic/backtest.js';
import { importSandbox, exportSandbox, toNetworkCfg, validateSandbox, SANDBOX_SINK, type SandboxNet } from '../logic/sandbox.js';
import { migrate } from '../contract/migrate.js';
import { checkPackageShape } from '../contract/validate.js';

const A = { net: 'l.csv', out: '-', full: false, unit: 'hour' } as const;
/** model journal → draft + fit file (as written by ops discover) */
function discovered(net: SandboxNet, horizon: number, seed = 21): { draft: string; fits: string } {
  const csv = modelLogCsv(simulate(toNetworkCfg(net), { seed, warmup: 0, horizon, telemetry: { bucket: 100, eventLog: true } }));
  const r = opsDiscoverApply(csv, { ...A, fitOut: 'f.json' });
  return { draft: r.netText!, fits: JSON.stringify(r.fits!.doc) };
}

const twoSteps: SandboxNet = {
  source: { lambda: 1, cv: 1 },
  stations: [
    { id: 'A', serviceMean: 0.5, serviceCv: 1, shape: 'gamma', servers: 1, out: [{ to: 'B', prob: 1 }] },
    { id: 'B', serviceMean: 1.2, serviceCv: 2, servers: 3, out: [{ to: SANDBOX_SINK, prob: 1 }] },
  ],
};
const D = discovered(twoSteps, 6000);
const stOf = (text: string, id: string) => importSandbox(text).net.stations.find((s) => s.id === id)!;

describe('Б-51: ops apply-fit — форма в схему', () => {
  it('auto: A — экспонента-класс (gamma/weibull), B — логнормаль или квантили; числа шага не тронуты; схема проходит проверку', () => {
    const r = opsApplyFitApply(D.draft, D.fits, 'f.json');
    expect(r.code, r.errors.join(' | ')).toBe(0);
    expect(r.format).toBe('sandbox-net-0.x');
    const a = stOf(r.text!, 'A');
    const b = stOf(r.text!, 'B');
    expect(['gamma', 'weibull']).toContain(a.shape);
    expect(['lognormal', 'quantiles']).toContain(b.shape);
    for (const id of ['A', 'B']) {
      const was = stOf(D.draft, id);
      const now = stOf(r.text!, id);
      expect([now.serviceMean, now.serviceCv, now.servers]).toEqual([was.serviceMean, was.serviceCv, was.servers]);
    }
    expect(validateSandbox(importSandbox(r.text!).net).filter((i) => i.severity === 'error')).toEqual([]);
    expect(r.rows.map((x) => [x.step, x.status])).toEqual([['A', 'applied'], ['B', 'applied']]);
    expect(r.rows[0]!.from).toBeNull();
  });

  it('движок получает перенесённую форму; черновик без формы — логнормаль (то, что чинит Б-51)', () => {
    const r = opsApplyFitApply(D.draft, D.fits, 'f.json', { mode: 'best' });
    const kindOf = (text: string, id: string) => (toNetworkCfg(importSandbox(text).net).nodes.find((n) => n.id === id) as { service: { kind: string } }).service.kind;
    expect(kindOf(D.draft, 'A')).toBe('lognormal');
    expect(['gamma', 'weibull']).toContain(kindOf(r.text!, 'A'));
  });

  it('--steps: только названные шаги; неизвестный шаг — отказ', () => {
    const r = opsApplyFitApply(D.draft, D.fits, 'f.json', { steps: ['B'] });
    expect(stOf(r.text!, 'A').shape).toBeUndefined();
    expect(r.rows.map((x) => x.step)).toEqual(['B']);
    expect(opsApplyFitApply(D.draft, D.fits, 'f.json', { steps: ['Z'] }).errors[0]).toMatch(/шага «Z» в модели нет/);
  });

  it('файл подбора — только выход ops discover --fit-out: чужой JSON и не-JSON — отказ с причиной', () => {
    expect(opsApplyFitApply(D.draft, '{"steps":[]}', 'x.json').errors[0]).toMatch(/не выход ops discover --fit-out/);
    expect(opsApplyFitApply(D.draft, 'nope', 'x.json').errors[0]).toMatch(/не JSON/);
    const bad = JSON.parse(D.fits); bad.meta.unit = 'мин';
    expect(opsApplyFitApply(D.draft, JSON.stringify(bad), 'x.json').errors[0]).toMatch(/ожидались часы/);
  });

  it('шаг из подбора, которого нет в модели — предупреждение; шаг модели без подбора — «не тронут» с причиной', () => {
    const net = importSandbox(D.draft).net;
    const renamed = { ...net, stations: net.stations.map((s) => (s.id === 'A' ? { ...s, id: 'A2' } : s)).map((s) => ({ ...s, out: s.out.map((e) => (e.to === 'A' ? { ...e, to: 'A2' } : e)) })), source: { ...net.source, route: net.source.route === 'A' ? 'A2' : net.source.route } };
    const r = opsApplyFitApply(exportSandbox({ ...renamed, params: {} }), D.fits, 'f.json');
    expect(r.warnings.some((w) => /шаг «A», которого нет в модели/.test(w))).toBe(true);
    expect(r.rows.find((x) => x.step === 'A2')).toMatchObject({ status: 'kept', why: expect.stringMatching(/нет в файле подбора/) });
  });
});

describe('Б-507: apply-fit — форма по квантилям журнала', () => {
  it('--shape quantiles: точки в схеме, хвост журнала в прогоне — доля работы B выше p99 журнала ≈ 1%', () => {
    const r = opsApplyFitApply(D.draft, D.fits, 'f.json', { mode: 'quantiles' });
    expect(r.code, r.errors.join(' | ')).toBe(0);
    const b = stOf(r.text!, 'B');
    expect(b.shape).toBe('quantiles');
    const row = (JSON.parse(D.fits).steps as Array<{ step: string; tail: { empP99: number }; quantiles: { points: Array<[number, number]> } }>).find((s) => s.step === 'B')!;
    expect(b.serviceQuantiles).toEqual(row.quantiles.points);
    // model run with the shape: work at B comes from the points, scale — serviceMean (≈ the journal mean)
    const net = importSandbox(r.text!).net;
    const cfg = toNetworkCfg({ ...net, stations: net.stations.map((s) => ({ ...s, servers: 16 })) });
    const rep = simulate(cfg, { seed: 3, warmup: 10, horizon: 4010, telemetry: { bucket: 100, eventLog: true } });
    const work = (rep.eventLog ?? []).filter((e) => e.node === 'B').map((e) => e.end - e.start);
    expect(work.length).toBeGreaterThan(3000);
    const over = work.filter((x) => x > row.tail.empP99).length / work.length;
    expect(Math.abs(over - 0.01), `доля > p99 журнала: ${over}`).toBeLessThan(0.005);
  });

  it('auto на смеси двух типов (бимодально): параметрика отвергается KS → квантили; неоднородность по типам названа', () => {
    const mix: SandboxNet = {
      source: { lambda: 1, cv: 1, classes: [{ id: 'лёгкий', share: 0.6, priority: 1, serviceMean: 0.2, serviceCv: 0.2 }, { id: 'тяжёлый', share: 0.4, priority: 1, serviceMean: 2, serviceCv: 0.2 }] },
      stations: [{ id: 'M', serviceMean: 1, serviceCv: 0.2, shape: 'gamma', servers: 6, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
    };
    const d = discovered(mix, 3000);
    const rowM = (JSON.parse(d.fits).steps as Array<{ step: string; best: { fits: boolean } }>).find((s) => s.step === 'M')!;
    expect(rowM.best.fits).toBe(false);
    const r = opsApplyFitApply(d.draft, d.fits, 'f.json');
    expect(r.code, r.errors.join(' | ')).toBe(0);
    expect(stOf(r.text!, 'M').shape).toBe('quantiles');
    expect(r.rows[0]!.why).toMatch(/отвергается KS .*по квантилям журнала/);
    // the model journal writes a class column — the heterogeneity check sees the mix and names it
    expect(r.warnings.some((w) => /неоднородно \(тип заявки\)/.test(w))).toBe(true);
  });

  it('мало наблюдений для квантилей — --shape quantiles не трогает шаг и говорит почему', () => {
    const lines = ['заявка,этап,поступление,взято в работу,завершено'];
    for (let i = 0; i < 30; i++) lines.push(`${i},X,${i * 3},${i * 3 + 0.1},${i * 3 + 0.5 + (i % 7) * 0.1}`);
    const r0 = opsDiscoverApply(lines.join('\n') + '\n', { ...A, fitOut: 'f.json' });
    const r = opsApplyFitApply(r0.netText!, JSON.stringify(r0.fits!.doc), 'f.json', { mode: 'quantiles' });
    expect(r.rows[0]).toMatchObject({ step: 'X', status: 'kept', why: expect.stringMatching(/нужно ≥ 50/) });
    expect(stOf(r.text!, 'X').shape).toBeUndefined();
  });
});

describe('apply-fit: пакет 1.0 → пакет 1.0; CLI', () => {
  it('пакет на входе — пакет на выходе: проходит контракт, единица входа, допущение «форма по журналу» с путями шага', () => {
    const exp = JSON.parse(D.draft);
    const pkg = migrate(exp, { packageId: 'p', createdAt: '2026-11-25T00:00:00Z' });
    const r = opsApplyFitApply(JSON.stringify(pkg), D.fits, 'f.json', { mode: 'quantiles', steps: ['B'] });
    expect(r.code, r.errors.join(' | ')).toBe(0);
    expect(r.format).toBe('package');
    const out = JSON.parse(r.text!);
    const chk = checkPackageShape(out);
    expect(chk.ok, JSON.stringify(chk)).toBe(true);
    expect(out.model.timeUnit).toBe(pkg.model.timeUnit);
    expect(out.manifest.packageId).toBe('p');
    const b = out.model.stations.find((s: { id: string }) => s.id === 'B');
    expect(b.shape).toBe('quantiles');
    expect(out.assumptions.find((a: { id: string }) => a.id === 'apply-fit-B')).toMatchObject({ origin: 'log-import', paths: ['B.serviceMean', 'B.serviceCv'] });
    expect(out.parameters).toEqual(pkg.parameters);
  });

  it('разбор аргументов: обязательные --fits и --out, режим из списка, повтор флага — отказ', () => {
    expect(parseApplyFitArgs(['apply-fit', 'm.json', '--fits', 'f.json', '--out', 'o.json'])).toMatchObject({ ok: true, mode: 'auto' });
    expect(parseApplyFitArgs(['apply-fit', 'm.json', '--out', 'o.json'])).toMatchObject({ ok: false, error: expect.stringMatching(/--fits/) });
    expect(parseApplyFitArgs(['apply-fit', 'm.json', '--fits', 'f.json'])).toMatchObject({ ok: false, error: expect.stringMatching(/--out/) });
    expect(parseApplyFitArgs(['apply-fit', 'm.json', '--fits', 'f.json', '--out', 'o', '--shape', 'beta'])).toMatchObject({ ok: false, error: expect.stringMatching(/auto \| best \| quantiles/) });
    expect(parseApplyFitArgs(['apply-fit', 'm.json', '--fits', 'f', '--fits', 'g', '--out', 'o'])).toMatchObject({ ok: false, error: expect.stringMatching(/повторён/) });
    expect(parseApplyFitArgs(['apply-fit', 'm.json', '--fits', 'f', '--out', 'o', '--steps', 'A, B'])).toMatchObject({ ok: true, steps: ['A', 'B'] });
  });

  it('CLI: файлы на диске, конверт ok; --out поверх входа — отказ', () => {
    const dir = mkdtempSync(join(tmpdir(), 'applyfit-'));
    writeFileSync(join(dir, 'd.json'), D.draft);
    writeFileSync(join(dir, 'f.json'), D.fits);
    const log: string[] = []; const out: string[] = [];
    const code = opsApplyFitMain(['apply-fit', join(dir, 'd.json'), '--fits', join(dir, 'f.json'), '--out', join(dir, 'o.json')], (s) => log.push(s), (s) => out.push(s));
    expect(code).toBe(0);
    expect(JSON.parse(out.join('')).status).toBe('ok');
    expect(importSandbox(readFileSync(join(dir, 'o.json'), 'utf-8')).net.stations.every((s) => s.shape !== undefined)).toBe(true);
    expect(log.some((l) => /^ops: шаг «A»: форма не выбрана → /.test(l))).toBe(true);
    const c2 = opsApplyFitMain(['apply-fit', join(dir, 'd.json'), '--fits', join(dir, 'f.json'), '--out', join(dir, 'd.json')], () => {}, (s) => out.push(s));
    expect(c2).toBe(2);
  });

  it('заметка «единица времени не записана» — только когда переносятся точки квантилей', () => {
    const note = /единица времени модели не записана/;
    expect(opsApplyFitApply(D.draft, D.fits, 'f.json', { mode: 'best' }).warnings.some((w) => note.test(w))).toBe(false);
    expect(opsApplyFitApply(D.draft, D.fits, 'f.json', { mode: 'quantiles' }).warnings.filter((w) => note.test(w))).toHaveLength(1);
  });

  it('chooseShape auto: форма не отвергнута, но занижает p99 > 15% — квантили; ≤ 15% — сама форма', () => {
    // the row is real --fit-out output (step A); only the tail underestimate is changed to cover both branches
    const row = (JSON.parse(D.fits).steps as StepFitRow[]).find((s) => s.step === 'A')!;
    expect(row.best!.fits).toBe(true);
    const under = chooseShape({ ...row, tail: { ...row.tail!, p99GapPct: -20 } }, 'auto');
    expect(under.to).toBe('quantiles');
    expect(under.why).toMatch(/занижает p99 журнала на 20%/);
    expect(chooseShape({ ...row, tail: { ...row.tail!, p99GapPct: -14 } }, 'auto').to).not.toBe('quantiles');
  });

  it('chooseShape: отказ подбора и константа — шаг не трогается, причина названа', () => {
    expect(chooseShape({ step: 'X', n: 3, refused: 'подбор формы: 3 наблюдений' }, 'auto')).toEqual({ why: 'подбор не сделан: подбор формы: 3 наблюдений' });
    const lines = ['заявка,этап,поступление,взято в работу,завершено'];
    for (let i = 0; i < 30; i++) lines.push(`${i},K,${i * 3},${i * 3 + 0.1},${i * 3 + 0.6}`);
    const r0 = opsDiscoverApply(lines.join('\n') + '\n', { ...A, fitOut: 'f.json' });
    const c = chooseShape(r0.fits!.doc.steps[0]!, 'auto');
    expect(c.to).toBeUndefined();
    expect(c.why).toMatch(/serviceCv = 0/);
  });
});
