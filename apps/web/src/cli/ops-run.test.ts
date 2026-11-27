/**
 * Locks for the command-line run.
 *
 * The reference for the numbers is NOT the store or the CLI but the bare engine: `simulate(toNetworkCfg(net),
 * {seed, replication: r, warmup, horizon})` and the mean over replications. This catches a CLI that silently fails
 * to pass the seed, R or window to the run — comparing the CLI with itself (same code on both sides) would not.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, readFileSync, readdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simulate } from '@ops/core';
import { SANDBOX_PRESETS, exportSandbox, toNetworkCfg } from '../logic/sandbox.js';
import { SANDBOX_DEFAULTS, useSandboxStore } from '../sandbox-store.js';
import { CHALLENGES } from '../logic/sandbox-challenges.js';

// writing: rename can be made to fail — atomicity check (the old file stays intact)
const fsCtl = vi.hoisted(() => ({ failRename: false }));
vi.mock('node:fs', async (orig) => {
  const real = await orig<typeof import('node:fs')>();
  return {
    ...real,
    renameSync: (a: string, b: string) => {
      if (fsCtl.failRename) throw new Error('rename упал (тест)');
      real.renameSync(a, b);
    },
  };
});

const { parseOpsArgs, opsRunScene, opsMain, toJson, writeAtomic, outPathError } = await import('./ops-run.js');
import { availableParallelism } from 'node:os';

const preset = (id: string) => SANDBOX_PRESETS.find((p) => p.id === id)!.make();
const TANDEM = exportSandbox(preset('preset-tandem3'));
const RUN = { seed: 20261105, replications: 4, warmup: 300, horizon: 2300 };
const args = (o: Partial<Parameters<typeof opsRunScene>[2]> = {}) => ({ net: 'tandem.json', out: 'x.json', full: false, ...RUN, ...o });

/** Bare engine: mean Wq and served count per station over R replications. */
function engineReference(text: string, run: typeof RUN): Record<string, { wq: number; served: number }> {
  const net = preset('preset-tandem3');
  expect(text).toBe(exportSandbox(net));
  const cfg = toNetworkCfg(net);
  const acc: Record<string, { wq: number; served: number }> = {};
  for (let r = 0; r < run.replications; r++) {
    const res = simulate(cfg, { seed: run.seed, replication: r, warmup: run.warmup, horizon: run.horizon });
    for (const s of res.stations) {
      // sum, then divide — the same order as the store's `mean`: exact equality without tolerance
      const a = (acc[s.id] ??= { wq: 0, served: 0 });
      a.wq += s.Wq;
      a.served += s.served;
    }
  }
  for (const a of Object.values(acc)) { a.wq /= run.replications; a.served /= run.replications; }
  return acc;
}

describe('У1: разбор аргументов — строго, без тихих значений', () => {
  it('полная форма и форма «флаг=значение»', () => {
    const p = parseOpsArgs(['run', 'n.json', '--R', '30', '--seed=7', '--warmup', '168', '--horizon', '2184.5', '--out', 'o.json', '--full']);
    expect(p).toEqual({ ok: true, args: { net: 'n.json', out: 'o.json', full: true, replications: 30, seed: 7, warmup: 168, horizon: 2184.5 } });
  });

  it('без числовых флагов — ничего не подставляет сам (умолчания берутся из хранилища)', () => {
    expect(parseOpsArgs(['run', 'n.json', '--out', 'o.json'])).toEqual({ ok: true, args: { net: 'n.json', out: 'o.json', full: false } });
  });

  const bad: Array<[string, string[], RegExp]> = [
    ['нет команды', ['n.json', '--out', 'o'], /команда «run», «scenes», «log», «calibrate», «optimize», «backtest», «discover»/],
    ['неизвестный флаг', ['run', 'n.json', '--reps', '3', '--out', 'o'], /неизвестный флаг --reps/],
    ['одиночный дефис', ['run', 'n.json', '-R', '3', '--out', 'o'], /неизвестный флаг -R/],
    ['повтор флага', ['run', 'n.json', '--R', '3', '--R', '4', '--out', 'o'], /дважды/],
    ['нет значения', ['run', 'n.json', '--R', '--out', 'o'], /нет значения/],
    ['запятая', ['run', 'n.json', '--R', '1,5', '--out', 'o'], /не число/],
    ['хвост', ['run', 'n.json', '--horizon', '30abc', '--out', 'o'], /не число/],
    ['шестнадцатеричное', ['run', 'n.json', '--seed', '0x10', '--out', 'o'], /не число/],
    ['экспонента', ['run', 'n.json', '--horizon', '1e3', '--out', 'o'], /не число/],
    ['дробный R', ['run', 'n.json', '--R', '2.5', '--out', 'o'], /целое/],
    ['R = 0', ['run', 'n.json', '--R', '0', '--out', 'o'], /≥ 1/],
    ['прогрев < 0', ['run', 'n.json', '--warmup', '-1', '--out', 'o'], /≥ 0/],
    ['два файла', ['run', 'a.json', 'b.json', '--out', 'o'], /ровно один файл/],
    ['нет файла', ['run', '--out', 'o'], /ровно один файл/],
    ['нет выхода', ['run', 'n.json'], /нет пути выхода/],
    // the engine takes the seed modulo 2^32 — 42 and 4294967338 are the same run
    ['сид ≥ 2^32', ['run', 'n.json', '--seed', '4294967338', '--out', 'o'], /0…4294967295/],
    ['отрицательный сид', ['run', 'n.json', '--seed', '-5', '--out', 'o'], /0…4294967295/],
    ['выход поверх сети', ['run', 'n.json', '--out', './n.json'], /стёр бы сеть/],
    ['огромное число', ['run', 'n.json', '--horizon', '99999999999999999999999', '--out', 'o'], /диапазона/],
  ];
  for (const [name, argv, re] of bad) {
    it(`отказ: ${name}`, () => {
      const p = parseOpsArgs(argv);
      expect(p.ok).toBe(false);
      if (!p.ok) expect(p.error).toMatch(re);
    });
  }

  it('крайний допустимый сид принимается', () => {
    expect(parseOpsArgs(['run', 'n.json', '--seed', '4294967295', '--out', 'o'])).toMatchObject({ ok: true, args: { seed: 4294967295 } });
    expect(parseOpsArgs(['run', 'n.json', '--seed', '0', '--out', 'o'])).toMatchObject({ ok: true, args: { seed: 0 } });
  });

  it('при ошибке аргументов путь выхода известен — туда пишется отказ', () => {
    expect(parseOpsArgs(['run', 'n.json', '--R', 'x', '--out', 'o.json'])).toMatchObject({ ok: false, out: 'o.json' });
    expect(parseOpsArgs(['run', 'n.json', '--R', 'x', '--out=o2.json'])).toMatchObject({ ok: false, out: 'o2.json' });
  });
});

describe('У1: прогон — тот же движок, параметры доходят до него', () => {
  it('калькулятор 12.11 (ревью 87ba3fb №1): без --R — как кнопка ▶ (добор точности, в шапке фактическое R); с --R — ровно R', async () => {
    const { replications: _r, ...noR } = args();
    const auto = await opsRunScene(TANDEM, 't', noR as Parameters<typeof opsRunScene>[2]);
    expect(auto.code).toBe(0);
    const n = (auto.doc.result as { replications: number }).replications;
    expect(n).toBeGreaterThanOrEqual(10);
    expect(auto.doc.meta['replications']).toBe(n);
    const fixed = await opsRunScene(TANDEM, 't', args({ replications: 3 }));
    expect([(fixed.doc.result as { replications: number }).replications, fixed.doc.meta['replications']]).toEqual([3, 3]);
  }, 120_000);

  it('числа CLI = голый движок с теми же сидом, R и окном', async () => {
    const { code, doc } = await opsRunScene(TANDEM, 'tandem.json', args());
    expect(code).toBe(0);
    const ref = engineReference(TANDEM, RUN);
    const ids = Object.keys(ref);
    expect(ids.length).toBe(3);
    for (const id of ids) {
      const m = doc.result!.perStation!.find((s) => s.id === id)!;
      expect(m.wq, `Wq ${id}`).toBe(ref[id]!.wq);
      expect(m.served, `served ${id}`).toBe(ref[id]!.served);
    }
    expect(doc.result!.replications).toBe(RUN.replications);
    expect(doc.meta).toMatchObject({ tool: 'ops run', file: 'tandem.json', ...RUN });
    expect(doc.meta['netHash']).toMatch(/\S/);
  });

  it('другой сид — другие числа (сид не игнорируется)', async () => {
    const a = await opsRunScene(TANDEM, 't', args());
    const b = await opsRunScene(TANDEM, 't', args({ seed: RUN.seed + 1 }));
    expect(a.doc.result!.perStation![0]!.wq).not.toBe(b.doc.result!.perStation![0]!.wq);
  });

  it('без флагов — умолчания хранилища, и они названы в meta', async () => {
    const { code, doc } = await opsRunScene(TANDEM, 't', { net: 't', out: 'o', full: false });
    expect(code).toBe(0);
    expect(doc.meta).toMatchObject({
      seed: SANDBOX_DEFAULTS.seed,
      warmup: SANDBOX_DEFAULTS.warmup, horizon: SANDBOX_DEFAULTS.horizon,
    });
    // without --R the run tops up precision — the header has the actual R (not below the default)
    expect(doc.meta['replications']).toBe((doc.result as { replications: number }).replications);
    expect(doc.meta['replications'] as number).toBeGreaterThanOrEqual(SANDBOX_DEFAULTS.replications);
    // the path WITH precision top-up (the one under test): ~6.5 s alone, up to 15 s under full-suite load
  }, 60_000);

  it('челлендж, открытый в этом процессе, не подменяет источник импортированной сети', async () => {
    useSandboxStore.getState().startChallenge(CHALLENGES[0]!.id);
    expect(useSandboxStore.getState().challenge).not.toBeNull();
    const { code, doc } = await opsRunScene(TANDEM, 't', args());
    expect(code).toBe(0);
    const ref = engineReference(TANDEM, RUN);
    expect(doc.result!.perStation![0]!.wq).toBe(ref['S1']!.wq);
  });

  it('два прогона подряд — одинаковые байты', async () => {
    const a = toJson((await opsRunScene(TANDEM, 't', args())).doc);
    const b = toJson((await opsRunScene(TANDEM, 't', args())).doc);
    expect(a).toBe(b);
  });

  it('сводка без сырых реплик и рядов; --full — с ними', async () => {
    const s = (await opsRunScene(TANDEM, 't', args())).doc.result!;
    for (const k of ['reps', 'ctx', 'timeline']) expect(s).not.toHaveProperty(k);
    const f = (await opsRunScene(TANDEM, 't', args({ full: true }))).doc.result!;
    expect(f.reps).toHaveLength(RUN.replications);
    expect(f).toHaveProperty('timeline');
  });
});

describe('У1: паритет с UI — бюджет событий на волну воркеров', () => {
  it('П1.4: множитель бюджета — постоянный 8, а не «ядра − 1» этой машины (бит-в-бит на любой машине)', async () => {
    const { doc } = await opsRunScene(TANDEM, 't', args({ replications: 1 }));
    expect(doc.meta['budgetParallel']).toBe(8);
    // must not depend on hardware: on a machine where "cores − 1" < 8 a core-based formula would give another number
    expect(availableParallelism()).toBeGreaterThan(0);
  });

  it('сеть тяжелее 2 млн событий, но в бюджете волны (8 × 2 млн) — проходит на ЛЮБОЙ машине', async () => {
    // the event estimate is linear in the horizon: take it on a deliberately heavy window
    const probe = await opsRunScene(TANDEM, 't', args({ replications: 2, warmup: 0, horizon: 50_000_000 }));
    const est = Number(/~(\d+) событий/.exec(probe.doc.errors!.join(' '))![1]);
    const horizon = Math.round(50_000_000 * 3_000_000 / est); // ≈ 3M for two replications: > 2M, < 4M
    const { code, doc } = await opsRunScene(TANDEM, 't', args({ replications: 2, warmup: 0, horizon }));
    expect(code, String(doc.errors)).toBe(0);
  }, 120_000);
});

describe('У1: отказы — громко, с причиной', () => {
  it('импорт вышел, не сменив сеть (без «⛔»), — отказ, а не прогон прежней сети', async () => {
    const real = useSandboxStore.getState().importJson;
    useSandboxStore.setState({ importJson: () => useSandboxStore.setState({ message: 'Замена отменена.' }) });
    try {
      const { code, doc } = await opsRunScene(TANDEM, 't', args());
      expect(code).toBe(1);
      expect(doc.result).toBeUndefined();
    } finally { useSandboxStore.setState({ importJson: real }); }
  });

  it('нечитаемая сеть — код 1, «rejected», причина названа', async () => {
    const { code, doc } = await opsRunScene('{"stations": 5', 'g.json', args());
    expect(code).toBe(1);
    expect(doc.status).toBe('rejected');
    expect(doc.errors!.join(' ')).toMatch(/Импорт отклонён/);
  });

  it('невалидная сеть (Σprob ≠ 1) — код 1, прогона нет', async () => {
    const bad = JSON.parse(TANDEM) as { net: { stations: Array<{ out: Array<{ prob: number }> }> } };
    bad.net.stations[0]!.out[0]!.prob = 0.3;
    const { code, doc } = await opsRunScene(JSON.stringify(bad), 'b.json', args());
    expect(code).toBe(1);
    expect(doc.result).toBeUndefined();
    expect(doc.errors!.join(' ')).toMatch(/Σprob/);
  });

  it('импорт принял, проверка прогона — нет (бюджет событий): код 1, прогона нет', async () => {
    const { code, doc } = await opsRunScene(TANDEM, 't', args({ horizon: 90_000_000 }));
    expect(code).toBe(1);
    expect(doc.result).toBeUndefined();
    expect(doc.errors!.join(' ')).toMatch(/слишком тяжёлая/);
    // network errors are listed, not a retelling of the "run impossible" button message
    expect(doc.errors![0]).not.toMatch(/^⛔/);
  });

  it('хранилище поправило окно (наблюдение < минимума) — код 2, а не прогон с другим горизонтом', async () => {
    const { code, doc } = await opsRunScene(TANDEM, 't', args({ warmup: 168, horizon: 200 }));
    expect(code).toBe(2);
    expect(doc.status).toBe('args');
    expect(doc.result).toBeUndefined();
    expect(doc.errors!.join(' ')).toMatch(/horizon: просили 200/);
  });
});

describe('У1: файл выхода', () => {
  let dir = '';
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'ops-run-')); fsCtl.failRename = false; });
  afterEach(() => { fsCtl.failRename = false; rmSync(dir, { recursive: true, force: true }); });

  it('успех: код 0, файл — разбираемый JSON со статусом ok, временных файлов нет', async () => {
    writeFileSync(join(dir, 'n.json'), TANDEM);
    const code = await opsMain(['run', join(dir, 'n.json'), '--R', '2', '--out', join(dir, 'r.json')], () => {});
    expect(code).toBe(0);
    const doc = JSON.parse(readFileSync(join(dir, 'r.json'), 'utf-8')) as { status: string };
    expect(doc.status).toBe('ok');
    expect(readdirSync(dir).sort()).toEqual(['n.json', 'r.json']);
  });

  it('ошибка аргументов: код 2 и файл-отказ по известному пути', async () => {
    // always an envelope (error / E_ARGS); there is no legacy form — --legacy itself is an argument error
    const code = await opsMain(['run', 'n.json', '--R', '1,5', '--out', join(dir, 'r.json')], () => {});
    expect(code).toBe(2);
    expect(JSON.parse(readFileSync(join(dir, 'r.json'), 'utf-8'))).toMatchObject({ status: 'error', code: 2, errors: [{ code: 'E_ARGS' }] });
  });

  it('файла сети нет: файл-отказ — конверт error/E_READ код 2', async () => {
    const code = await opsMain(['run', join(dir, 'нет.json'), '--out', join(dir, 'r.json')], () => {});
    expect(code).toBe(2);
    expect(JSON.parse(readFileSync(join(dir, 'r.json'), 'utf-8'))).toMatchObject({ status: 'error', code: 2, errors: [{ code: 'E_READ' }] });
  });

  it('запись атомарна: упала на подмене — прежний файл цел, временного не осталось', () => {
    const target = join(dir, 'r.json');
    writeFileSync(target, 'СТАРОЕ');
    fsCtl.failRename = true;
    expect(() => writeAtomic(target, 'НОВОЕ')).toThrow(/rename упал/);
    expect(readFileSync(target, 'utf-8')).toBe('СТАРОЕ');
    expect(readdirSync(dir)).toEqual(['r.json']);
  });

  it('выход — каталог или нет каталога: код 2 до прогона', async () => {
    expect(outPathError(dir)).toMatch(/каталог/);
    expect(outPathError(join(dir, 'нет', 'r.json'))).toMatch(/нет каталога/);
    expect(outPathError(join(dir, 'r.json'))).toBeNull();
    writeFileSync(join(dir, 'n.json'), TANDEM);
    expect(await opsMain(['run', join(dir, 'n.json'), '--out', dir], () => {})).toBe(2);
  });

  it('результат посчитан, но не записался — код 3', async () => {
    writeFileSync(join(dir, 'n.json'), TANDEM);
    fsCtl.failRename = true;
    expect(await opsMain(['run', join(dir, 'n.json'), '--R', '1', '--out', join(dir, 'r.json')], () => {})).toBe(3);
  });

  it('NaN не превращается в null (null читался бы как ноль)', () => {
    expect(toJson({ status: 'ok', meta: { x: NaN, y: Infinity } })).toContain('"x": "NaN"');
  });
});

describe('У2: перебор по вилкам (--sweep)', () => {
  it('флаг разбирается; без значения', () => {
    expect(parseOpsArgs(['run', 'n.json', '--sweep', '--out', 'o'])).toMatchObject({ ok: true, args: { sweep: true } });
    expect(parseOpsArgs(['run', 'n.json', '--sweep=1', '--out', 'o'])).toMatchObject({ ok: false });
  });

  it('строка на параметр с вилкой; сильнейшее допущение первым; база — тот же сид', async () => {
    const { setMark } = await import('../logic/param-marks.js');
    let net = preset('preset-tandem3');
    // the weak assumption is marked FIRST — the output order must come from sorting by spread
    net = setMark(net, 'S1.serviceCv', { tag: 'measured', lo: 0.9, hi: 1.1 });
    net = setMark(net, 'S2.serviceMean', { tag: 'assumed', lo: 0.5, hi: 1.3 });
    const text = exportSandbox(net);
    const base = await opsRunScene(text, 't', args());
    const { code, doc } = await opsRunScene(text, 't', args({ sweep: true }));
    expect(code).toBe(0);
    expect(doc.result!.leadP95).toBe(base.doc.result!.leadP95);
    expect(doc.sweep!.map((r) => r.path)).toEqual(['S2.serviceMean', 'S1.serviceCv']);
    const s2 = doc.sweep![0]!;
    expect(s2.lo.value).toBe(0.5);
    expect(s2.hi.leadP95).toBeGreaterThan(s2.lo.leadP95);
    expect(s2.swing).toBeCloseTo(s2.hi.leadP95 - s2.lo.leadP95, 12);
    expect(typeof s2.flips).toBe('boolean');
    expect(doc.sweep![0]!.swing).toBeGreaterThanOrEqual(doc.sweep![1]!.swing);
    // after the sweep the store is back on the base network, not at a range edge
    expect(useSandboxStore.getState().net.stations.find((x) => x.id === 'S2')!.serviceMean).toBe(net.stations.find((x) => x.id === 'S2')!.serviceMean);
    // edges within capacity — no linter note
    expect(doc.sweep!.every((r) => r.lo.lint === undefined && r.hi.lint === undefined)).toBe(true);
  }, 120_000);

  it('Б-13: перегруз на краю вилки — строка помечена кодом линтера, а не отдана как обычное число', async () => {
    const { setMark } = await import('../logic/param-marks.js');
    let net = preset('preset-tandem3');
    const s2 = net.stations.find((x) => x.id === 'S2')!;
    const lam = net.source.lambda;
    // upper edge: λ·τ/c = 1.5 — overload; lower — half the number
    net = setMark(net, 'S2.serviceMean', { tag: 'assumed', lo: s2.serviceMean / 2, hi: (1.5 * s2.servers) / lam });
    const { code, doc } = await opsRunScene(exportSandbox(net), 't', args({ sweep: true }));
    expect(code).toBe(0);
    const row = doc.sweep!.find((r) => r.path === 'S2.serviceMean')!;
    expect(row.hi.lint).toEqual(['L006_OVERLOAD']);
    expect(row.lo.lint).toBeUndefined();
    expect(Number.isFinite(row.hi.leadP95)).toBe(true); // the number at the edge exists — a note, not a refusal
  }, 120_000);
});

describe('У4: ops scenes', () => {
  const SET = JSON.stringify({ kind: 'ops-scenes', axes: [
    { name: 'вариант', values: { 'как есть': [], 'как надо': [{ set: 'S2.servers', value: 2 }] } },
  ] });

  it('разбор: scenes требует --template; --sweep — только для run; run не знает --template', () => {
    expect(parseOpsArgs(['scenes', 's.json', '--template', 'n.json', '--out', 'o'])).toMatchObject({ ok: true, args: { cmd: 'scenes', template: 'n.json', net: 's.json' } });
    expect(parseOpsArgs(['scenes', 's.json', '--out', 'o'])).toMatchObject({ ok: false });
    expect(parseOpsArgs(['scenes', 's.json', '--template', 'n.json', '--sweep', '--out', 'o'])).toMatchObject({ ok: false });
    expect(parseOpsArgs(['run', 'n.json', '--template', 't', '--out', 'o'])).toMatchObject({ ok: false });
  });

  it('сцена на сцену = отдельный ops run той же сети (тот же сид); «как надо» с двумя приборами — p95 ниже', async () => {
    const { opsScenesRun } = await import('./ops-run.js');
    const { rows, code } = await opsScenesRun(SET, TANDEM, args());
    expect(code).toBe(0);
    expect(rows.map((r) => r.name)).toEqual(['как есть', 'как надо']);
    const single = await opsRunScene(TANDEM, 't', args());
    expect(rows[0]!.leadP95).toBe(single.doc.result!.leadP95);
    expect(rows[1]!.leadP95!).toBeLessThan(rows[0]!.leadP95!);
    expect(rows[0]!.coords).toEqual({ 'вариант': 'как есть' });
  });

  it('опечатка в наборе — отказ с местом, ни одной сцены', async () => {
    const { opsScenesRun } = await import('./ops-run.js');
    const bad = JSON.stringify({ kind: 'ops-scenes', axes: [{ name: 'вариант', values: { x: [{ set: 'S9.servers', value: 2 }] } }] });
    const r = await opsScenesRun(bad, TANDEM, args());
    expect(r.code).toBe(1);
    expect(r.rows).toEqual([]);
    expect(r.error).toMatch(/нет «S9.servers»/);
  });
});

describe('Б1 шаг 2: --sweep печатает метку как её видит originOf', () => {
  it('«замер», поправленный после замера, в строке перебора — «условно»', async () => {
    const { setMark } = await import('../logic/param-marks.js');
    let net = preset('preset-tandem3');
    net = setMark(net, 'S2.serviceMean', { tag: 'measured', lo: 0.5, hi: 1.3 });
    const at = net.params!['S2.serviceMean']!.at!;
    net = { ...net, stations: net.stations.map((s) => (s.id === 'S2' ? { ...s, serviceMean: at * 1.2 } : s)) };
    const { code, doc } = await opsRunScene(exportSandbox(net), 't', args({ sweep: true }));
    expect(code).toBe(0);
    expect(doc.sweep!.find((r) => r.path === 'S2.serviceMean')!.tag).toBe('assumed');
  });
});
