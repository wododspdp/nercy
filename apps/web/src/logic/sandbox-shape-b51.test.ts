/**
 * Weibull and the quantile shape of a step in the schema: validation, wiring into the engine, a round trip through a file;
 * the Erlang A card names a shape that is not exponential at cv = 1.
 */
import { describe, it, expect } from 'vitest';
import {
  validateSandbox, toNetworkCfg, exportSandbox, importSandbox, patienceReference, SANDBOX_SINK,
  HEADLINE_EXACT, HEADLINE_OTHER_FORM, type SandboxNet, type SandboxStation,
} from './sandbox.js';
import { checkPackageShape } from '../contract/validate.js';
import { lintPackage } from '../contract/lint.js';
import { migrate } from '../contract/migrate.js';
import { quantilePointsMoments, replicate } from '@ops/core';

/** a 1.0 package — by the real producer (the builder file migration) */
const pkgOf = (n: SandboxNet): unknown => migrate(JSON.parse(exportSandbox(n)), { packageId: 'b51', createdAt: '2026-11-25T00:00:00Z' });
const lintCode = (n: SandboxNet): string[] => lintPackage(pkgOf(n)).issues.filter((i) => i.level === 'error').map((i) => i.code);

const PTS: Array<[number, number]> = [[0, 0.2], [0.5, 1], [0.9, 2.5], [0.99, 8], [1, 14]];
const PTS_CV = quantilePointsMoments(PTS).cv;
const one = (over: Partial<SandboxStation> = {}, src: Partial<SandboxNet['source']> = {}): SandboxNet => ({
  source: { lambda: 0.5, cv: 1, ...src },
  stations: [{ id: 'S', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }], ...over }],
});
const errs = (n: SandboxNet) => validateSandbox(n).filter((i) => i.severity === 'error').map((i) => i.text);
const warns = (n: SandboxNet) => validateSandbox(n).filter((i) => i.severity === 'warn').map((i) => i.text);

describe('Б-51: Вейбулл у шага, прихода и дороги', () => {
  it('принят везде; в движок едет weibull с теми же mean/cv', () => {
    const net: SandboxNet = {
      source: { lambda: 0.5, cv: 0.7, shape: 'weibull' },
      stations: [{ id: 'S', serviceMean: 1.2, serviceCv: 1.4, shape: 'weibull', servers: 1, out: [{ to: 'T', prob: 1 }] }],
      transits: [{ id: 'T', meanTime: 2, cv: 0.4, shape: 'weibull', out: [{ to: SANDBOX_SINK, prob: 1 }] }],
    };
    expect(errs(net)).toEqual([]);
    const cfg = toNetworkCfg(net);
    const st = cfg.nodes.find((n) => n.id === 'S') as { service: unknown };
    expect(st.service).toEqual({ kind: 'weibull', mean: 1.2, cv: 1.4 });
    const tr = cfg.nodes.find((n) => n.id === 'T') as { time: unknown };
    expect(tr.time).toEqual({ kind: 'weibull', mean: 2, cv: 0.4 });
    const src = cfg.nodes.find((n) => n.kind === 'source') as { interarrival: unknown };
    expect(src.interarrival).toEqual({ kind: 'weibull', mean: 2, cv: 0.7 });
  });

  it('cv вне диапазона формы — ошибка на входе (код L008), а не исключение посреди прогона', () => {
    const e = errs(one({ shape: 'weibull', serviceCv: 1e9 }));
    expect(e.some((t) => /форма Вейбулл: .*вне диапазона/.test(t))).toBe(true);
    expect(lintCode(one({ shape: 'weibull', serviceCv: 1e9 }))).toContain('L008_BAD_DISTRIBUTION');
  });

  it('незнакомая форма — ошибка со списком допустимых', () => {
    const e = errs(one({ shape: 'beta' as never }));
    expect(e.some((t) => t.includes('weibull') && t.includes('quantiles'))).toBe(true);
  });
});

describe('Б-507: форма по квантилям у шага', () => {
  it('в движок — quantiles с масштабом serviceMean и точками как есть', () => {
    const net = one({ shape: 'quantiles', serviceQuantiles: PTS, serviceMean: 3, serviceCv: +PTS_CV.toFixed(4), servers: 4 });
    expect(errs(net)).toEqual([]);
    expect(warns(net), JSON.stringify(warns(net))).toEqual([]);
    const st = toNetworkCfg(net).nodes.find((n) => n.id === 'S') as { service: unknown };
    expect(st.service).toEqual({ kind: 'quantiles', mean: 3, points: PTS });
  });

  it('у прихода и дороги — ошибка «только время работы шага»', () => {
    expect(errs(one({}, { shape: 'quantiles' as never })).some((t) => /только время работы шага/.test(t))).toBe(true);
    const tnet: SandboxNet = { ...one({ out: [{ to: 'T', prob: 1 }] }), transits: [{ id: 'T', meanTime: 1, cv: 1, shape: 'quantiles' as never, out: [{ to: SANDBOX_SINK, prob: 1 }] }] };
    expect(errs(tnet).some((t) => /только время работы шага/.test(t))).toBe(true);
  });

  it('без точек / кривые точки — ошибка с причиной (L008)', () => {
    const a = errs(one({ shape: 'quantiles' }));
    expect(a.some((t) => /нет точек serviceQuantiles/.test(t))).toBe(true);
    expect(lintCode(one({ shape: 'quantiles' }))).toContain('L008_BAD_DISTRIBUTION');
    expect(errs(one({ shape: 'quantiles', serviceQuantiles: [[0, 2], [0.5, 1], [1, 3]] })).some((t) => /не может убывать/.test(t))).toBe(true);
    expect(errs(one({ shape: 'quantiles', serviceQuantiles: [[0, -1], [1, 3]] })).some((t) => /отрицательным/.test(t))).toBe(true);
  });

  it('serviceCv не равен cv точек (> 2%) — предупреждение с нужным числом; ≤ 2% — тихо', () => {
    const w = warns(one({ shape: 'quantiles', serviceQuantiles: PTS, serviceCv: 1 }));
    expect(w.some((t) => t.includes(`cv ${+PTS_CV.toFixed(3)}`) && /формулы/.test(t))).toBe(true);
    expect(warns(one({ shape: 'quantiles', serviceQuantiles: PTS, serviceCv: PTS_CV * 1.015 }))).toEqual([]);
  });

  it('точки без формы quantiles — предупреждение «не действуют»; движок берёт логнормаль', () => {
    const net = one({ serviceQuantiles: PTS });
    expect(warns(net).some((t) => /точки не действуют/.test(t))).toBe(true);
    const st = toNetworkCfg(net).nodes.find((n) => n.id === 'S') as { service: { kind: string } };
    expect(st.service.kind).toBe('lognormal');
  });

  it('свой cv класса при форме по квантилям у входа — предупреждение «не действует»', () => {
    const net = one({ shape: 'quantiles', serviceQuantiles: PTS, serviceCv: PTS_CV }, { classes: [{ id: 'a', share: 1, priority: 1, serviceCv: 0.3 }] });
    expect(warns(net).some((t) => /класс «a»: свой разброс cv не действует/.test(t))).toBe(true);
    // a class's own time stretches THE SAME points of the entry step (the shape belongs to the work, the class is a scale)
    const withMean = one({ shape: 'quantiles', serviceQuantiles: PTS, serviceCv: PTS_CV }, { classes: [{ id: 'a', share: 1, priority: 1, serviceMean: 4 }] });
    const src = toNetworkCfg(withMean).nodes.find((n) => n.kind === 'source') as { classes: Array<{ service?: unknown }> };
    expect(src.classes[0]!.service).toEqual({ kind: 'quantiles', mean: 4, points: PTS });
  });

  it('круг через файл: форма и точки сохраняются; пакет проходит контракт', () => {
    const net = one({ shape: 'quantiles', serviceQuantiles: PTS, serviceCv: PTS_CV });
    const text = exportSandbox(net);
    const chk = checkPackageShape(pkgOf(net));
    expect(chk.ok, JSON.stringify(chk)).toBe(true);
    const back = importSandbox(text).net.stations[0]!;
    expect(back.shape).toBe('quantiles');
    expect(back.serviceQuantiles).toEqual(PTS);
    const wb = importSandbox(exportSandbox(one({ shape: 'weibull', serviceCv: 0.6 }))).net.stations[0]!;
    expect(wb.shape).toBe('weibull');
  });

  it('битые точки в файле — отказ импорта с путём поля', () => {
    const doc = JSON.parse(exportSandbox(one({ shape: 'quantiles', serviceQuantiles: PTS, serviceCv: PTS_CV })));
    const stations = doc.net.stations as Array<Record<string, unknown>>;
    stations[0]!['serviceQuantiles'] = [[0, 1], ['x', 2]];
    expect(() => importSandbox(JSON.stringify(doc))).toThrow(/serviceQuantiles/);
  });

  it('хвост журнала доходит до прогона: доля > 8 = 1%, > 2,5 = 10%; логнормаль тех же mean/cv — 17% (на 4000 ч)', () => {
    const mean = quantilePointsMoments(PTS).mean;
    const net = one({ shape: 'quantiles', serviceQuantiles: PTS, serviceMean: mean, serviceCv: PTS_CV, servers: 30 }, { lambda: 5 });
    const r = replicate(toNetworkCfg(net), { seed: 7, R: 1, warmup: 10, horizon: 4010 })[0]!;
    // M/G/30 at ρ ≈ 0.2: no waiting, time in system = work; the share > 8 is the 0.99 quantile of the points
    const lt = r.leadTimes;
    expect(lt.length).toBeGreaterThan(15_000);
    const share = lt.filter((x) => x > 8).length / lt.length;
    expect(Math.abs(share - 0.01), `доля > 8: ${share}`).toBeLessThan(0.003);
    // a lognormal with the same mean and cv gives a different share — exactly what the quantile shape fixes
    const ln = replicate(toNetworkCfg({ ...net, stations: [{ ...net.stations[0]!, shape: undefined, serviceQuantiles: undefined }] }), { seed: 7, R: 1, warmup: 10, horizon: 4010 })[0]!.leadTimes;
    expect(Math.abs(lt.filter((x) => x > 2.5).length / lt.length - 0.1)).toBeLessThan(0.008);
    expect(ln.filter((x) => x > 2.5).length / ln.length).toBeGreaterThan(0.15); // the closed-form lognormal value: 0.169
    expect(r.stations[0]!.Wq).toBeLessThan(1e-3);
  });
});

describe('Б-72: Erlang A называет форму, которая при cv = 1 не экспонента', () => {
  const pat = (over: Partial<SandboxStation> = {}, src: Partial<SandboxNet['source']> = {}): SandboxNet => one({ serviceMean: 0.5, servers: 2, ...over }, { lambda: 1.6, patienceMean: 3, ...src });

  it('форма не выбрана — шапка «другая форма», подпись называет логнормаль; числа — те же, что при gamma', () => {
    const dflt = patienceReference(pat())!;
    const gam = patienceReference(pat({ shape: 'gamma' }, { shape: 'gamma' }))!;
    expect(gam.headline).toBe(HEADLINE_EXACT);
    expect(dflt.headline).toBe(HEADLINE_OTHER_FORM);
    expect(dflt.applicable).toBe(true);
    expect(dflt.note).toMatch(/работы — логнормаль \(форма не выбрана\), прихода — логнормаль/);
    expect(dflt.note).toMatch(/gamma/);
    expect(dflt.lines).toEqual(gam.lines);
  });

  it('Вейбулл при cv = 1 — экспонента: шапка «точное»; только приход логнормальный — назван только приход', () => {
    expect(patienceReference(pat({ shape: 'weibull' }, { shape: 'weibull' }))!.headline).toBe(HEADLINE_EXACT);
    const onlySrc = patienceReference(pat({ shape: 'gamma' }))!;
    expect(onlySrc.headline).toBe(HEADLINE_OTHER_FORM);
    expect(onlySrc.note).toMatch(/прихода — логнормаль/);
    expect(onlySrc.note).not.toMatch(/работы —/);
  });
});
