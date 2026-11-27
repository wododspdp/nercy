/**
 * U3-П7 (этап 10): `ops search` — поиск по рычагам с гейтом рекомендаций, на настоящих моделях кейсов (docs/cases).
 *  - клиника как есть (числа — допущения, журнала нет): гейт НЕ пройден, варианты — гипотезы, слова «рекоменд» нет;
 *  - та же клиника, числа помечены «замер» (метки — настоящий формат `net.params`), журнал — настоящий производитель
 *    (`simulate` + `modelLogCsv`, как в ops-backtest.test), backtest на отложенной части: гейт пройден;
 *  - журнал от другой модели (время работы ×2): backtest не пройден → гейт закрыт с причиной;
 *  - конфиг гейта порчен / порог 1.0: отказ в рекомендации с причиной;
 *  - Б-824: compare --metric tag:<метка> на B2B.
 *
 * Запуск: npx vitest run apps/web/src/cli/ops-search.test.ts --minWorkers=1 --maxWorkers=1
 */
import { describe, it, expect } from 'vitest';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import Ajv2020 from 'ajv/dist/2020.js';
import { simulate } from '@ops/core';
import { opsMain } from './ops-run.js';
import { loadNet } from './ops-more.js';
import { parseSearchArgs, opsSearch, DEFAULT_GATE_CONFIG } from './ops-search.js';
import { exportSandbox, toNetworkCfg, type SandboxNet } from '../logic/sandbox.js';
import { markablePaths } from '../logic/assumptions.js';
import { modelLogCsv } from '../logic/backtest.js';
import { classifyFinal, influenceOf, parseGateConfig, searchGate, type InfluenceReport } from '../logic/search.js';
import { paramValue, withParam } from '../logic/param-marks.js';
import { economicsOf } from '../logic/economics.js';

const CASES = fileURLToPath(new URL('../../../../docs/cases/', import.meta.url));
const ROOT = fileURLToPath(new URL('../../../../contract/', import.meta.url));
const ajv = new Ajv2020({ allErrors: true, strict: true, strictRequired: false, allowUnionTypes: true });
const check = ajv.compile(JSON.parse(readFileSync(join(ROOT, 'output.schema.json'), 'utf8')) as object);
const TMP = mkdtempSync(join(tmpdir(), 'ops-search-'));

async function ops(argv: string[]): Promise<{ code: number; env: any; err: string[] }> {
  let out = '';
  const err: string[] = [];
  const code = await opsMain(argv, (s) => { err.push(s); }, (s) => { out += s; });
  return { code, env: JSON.parse(out), err };
}

const CLINIC = `${CASES}clinic/model.json`;
// R = 3 ради скорости; финалистов в «выигрышных» тестах — 1: интервал compare одновременный (Бонферрони на m пар), при df = 2 и m = 3 он шире выигрыша −4 %
// таймаут тестов, где ops search идёт внутри it (а не при сборке describe): замер в одиночку через testlock 27.11 —
// 7,3 / 7,4 / 22,4 с (после слияния d2-money-compare 52dd551; до — 8,7 / 9,1 / 26,0 с: работа та же); общий прогон под
// нагрузкой медленнее ≈ 2,4× (сбор файла 520 с против 216) → ≈ 54 с худший; 120 с — запас ×2, а не умолчание 15 с
const SEARCH_IT_MS = 120_000;
const W = ['--R', '3', '--seed', '1', '--warmup', '168', '--horizon', '840', '--joint-budget', '0'];
const clinicNet = (): SandboxNet => (loadNet(readFileSync(CLINIC, 'utf8')) as { net: SandboxNet }).net;

/** все числа, которые модель читает, — с меткой «замер» (тот же вид метки, что ставит ops log по журналу) */
function allMeasured(net: SandboxNet): SandboxNet {
  const n = structuredClone(net);
  n.params = { ...(n.params ?? {}) };
  for (const p of [...markablePaths(n), 'source.lambda']) n.params[p] = { ...(n.params[p] ?? {}), tag: 'measured', source: 'замер (тест)' };
  return n;
}
const put = (name: string, text: string): string => { const f = join(TMP, name); writeFileSync(f, text); return f; };
/** журнал — настоящий производитель: прогон движка с журналом визитов → CSV, который читают log/backtest */
const journalOf = (net: SandboxNet, seed: number, horizon: number): string => modelLogCsv(simulate(toNetworkCfg(net), { seed, warmup: 0, horizon, telemetry: { bucket: 100, eventLog: true } }));

describe('U3-П7: ops search — гейт не пройден (клиника как есть)', async () => {
  const a = await ops(['search', CLINIC, ...W]);
  const r = a.env.result;
  it('ok, по схеме конверта', () => {
    expect(a.env.status, JSON.stringify(a.env.errors)).toBe('ok');
    expect(check(a.env), JSON.stringify(check.errors?.slice(0, 3))).toBe(true);
    expect(a.env.meta).toMatchObject({ tool: 'ops search', metric: 'profit', seed: 1, gateConfig: 'search-gate.json' });
  });
  it('гейт закрыт с причинами: нет backtest и доля измеренных ниже порога', () => {
    expect(r.gate.passed).toBe(false);
    expect(r.gate.reasons.join(' | ')).toMatch(/backtest не предъявлен/);
    expect(r.influence.measuredShare).toBe(0);
    expect(r.gate.reasons.join(' | ')).toMatch(/доля измеренных вводных \(взвешенно по влиянию на вывод\) 0 % < порога 70 %/);
    expect(r.gate.threshold.minMeasuredShare).toBe(0.7);
  });
  it('ни одной рекомендации: статусы без recommended/alternative, поля recommended нет, слова «рекоменд» в тексте нет', () => {
    expect(r.recommended).toBeUndefined();
    for (const f of r.final) expect(['hypothesis', 'on-assumption', 'no-gain']).toContain(f.status);
    expect(r.text.join('\n')).not.toMatch(/рекоменд/i);
    expect(a.err.join('\n')).not.toMatch(/рекоменд/i);
    expect(r.text[0]).toMatch(/^Гейт НЕ пройден/);
  });
  it('скрининг: оба рычага и пара — на общем сиде, с ДИ разности и потерями', () => {
    expect(r.screen.search).toBe('полный перебор');
    expect(r.screen.rows.map((x: any) => x.levers.join('+')).sort()).toEqual(['draw_evening', 'draw_evening+hire_ther', 'hire_ther']);
    for (const x of r.screen.rows) {
      expect(Number.isFinite(x.diffLo) && Number.isFinite(x.diffHi)).toBe(true);
      expect(x.diffLo).toBeLessThanOrEqual(x.diff);
      expect(typeof x.lossShare).toBe('number');
    }
  });
  it('финал — на другом сиде, чем скрининг', () => {
    expect(r.final.length).toBeGreaterThan(0);
    expect(r.finalSeed).not.toBe(r.screen.seed);
  });
});

describe('U3-П7: гейт не пройден, а выигрыш есть — гипотеза, не рекомендация (клиника + стандарт приёма, числа — допущения)', async () => {
  const n = clinicNet();
  n.levers = [...(n.levers ?? []), { id: 'ther_std', label: 'Стандарт приёма терапевта: −30 % времени', cost: 1000, ops: [{ scale: 'THER.serviceMean', by: 0.7 }] }];
  const a = await ops(['search', put('clinic-std.json', exportSandbox(n)), ...W, '--metric', 'leadP95', '--min-effect', '1', '--finalists', '1']);
  const r = a.env.result;
  it('хотя бы один финалист «лучше» — и он заблокирован гейтом (гипотеза) или помечен «на допущении»', () => {
    expect(a.env.status, JSON.stringify(a.env.errors)).toBe('ok');
    const better = r.final.filter((f: any) => f.verdict === 'better');
    expect(better.length, JSON.stringify(r.final.map((f: any) => [f.label, f.verdict, f.status]))).toBeGreaterThan(0);
    for (const f of better) expect(['hypothesis', 'on-assumption']).toContain(f.status);
    for (const f of r.final) if (f.flips.length > 0 || (f.notChecked ?? []).length > 0) expect(f.status).toBe('on-assumption');
    for (const f of r.final.filter((x: any) => x.status === 'on-assumption')) expect(f.why).toMatch(/на допущении|не проверен|сочетании/);
  });
  it('нет поля recommended и слова «рекоменд» — ни в тексте, ни в журнале, ни в конверте', () => {
    expect(r.recommended).toBeUndefined();
    expect(r.text.join(' ')).not.toMatch(/рекоменд/i);
    expect(a.err.join(' ')).not.toMatch(/рекоменд/i);
    expect(JSON.stringify(a.env.warnings)).not.toMatch(/рекоменд/i);
  });
  it('у неизмеренных без вилки переворот проверен по допущению ±25 % — сказано', () => {
    expect(r.flipSet.length).toBeGreaterThan(0);
    expect(r.flipSet.every((x: any) => x.basis === 'assumed-rel' && !x.measured)).toBe(true);
    expect(r.text.join(' ')).toMatch(/ДОПУЩЕНИЕ ±25 %/);
  });
});

describe('U3-П7: гейт — чистая логика', () => {
  const cfg = parseGateConfig(JSON.parse(readFileSync(join(ROOT, 'search-gate.json'), 'utf8')));
  const infl = (share: number | null): InfluenceReport => ({ leader: ['x'], rel: 0.25, R: 3, seed: 1, items: [], excluded: [], measuredShare: share, events: { budget: 1, spent: 0 }, method: '' });
  const bt = { verdict: 'похоже', score: 1, matched: 5, total: 5, holdout: true };
  it('конфиг репозитория читается', () => expect('error' in cfg).toBe(false));
  it('всё выполнено — пройден', () => expect(searchGate(cfg, bt, infl(0.8)).passed).toBe(true));
  it('доля ровно на пороге — пройден; ниже — нет', () => {
    expect(searchGate(cfg, bt, infl(0.7)).passed).toBe(true);
    expect(searchGate(cfg, bt, infl(0.69)).reasons.join()).toMatch(/доля измеренных.*69 % < порога 70 %/);
  });
  it('backtest ниже порога / без отложенной части / нечего сверять — не пройден', () => {
    expect(searchGate(cfg, { ...bt, score: 0.79, matched: 4 }, infl(1)).reasons.join()).toMatch(/backtest не пройден/);
    expect(searchGate(cfg, { ...bt, holdout: false }, infl(1)).reasons.join()).toMatch(/без отложенной части/);
    expect(searchGate(cfg, { ...bt, total: 0, matched: 0, score: 0 }, infl(1)).passed).toBe(false);
    expect(searchGate(cfg, { ...bt, total: 0, matched: 0, score: 1 }, infl(1)).backtest!.ok).toBe(false);
    // ровно на пороге совпавших — пройден
    expect(searchGate(cfg, { ...bt, score: 0.8, matched: 4 }, infl(1)).passed).toBe(true);
    expect(searchGate(cfg, { ...bt, score: 0.8, matched: 4 }, infl(1)).backtest!.ok).toBe(true);
  });
  it('нет лидера / влияние не определено — не пройден', () => {
    expect(searchGate(cfg, bt, null).passed).toBe(false);
    expect(searchGate(cfg, bt, infl(null)).passed).toBe(false);
  });
  it('сверено показателей меньше minRows — не пройден, даже при 100 % совпадений', () => {
    expect(searchGate(cfg, { ...bt, total: 1, matched: 1, score: 1 }, infl(1)).reasons.join()).toMatch(/сверено показателей 1 < 3/);
    expect(searchGate(cfg, { ...bt, total: 3, matched: 3, score: 1 }, infl(1)).passed).toBe(true);
  });
  it('порог в конфиге ниже GATE_FLOOR — конфиг отклонён (гейт своим конфигом не обойти)', () => {
    const raw = JSON.parse(readFileSync(join(ROOT, 'search-gate.json'), 'utf8'));
    expect('error' in parseGateConfig({ ...raw, minMeasuredShare: 0 })).toBe(true);
    expect('error' in parseGateConfig({ ...raw, minMeasuredShare: 0.5 })).toBe(false);
    expect('error' in parseGateConfig({ ...raw, backtest: { ...raw.backtest, minScore: 0.4 } })).toBe(true);
    expect('error' in parseGateConfig({ ...raw, backtest: { ...raw.backtest, minRows: 0 } })).toBe(true);
  });
  it('классификация: край числа не проверен — «на допущении», не рекомендация', () => {
    const r0 = { levers: ['a'], cost: 1, label: 'a', verdict: 'better', mean: 1, diff: -3, ciLo: -4, ciHi: -2, flips: [], notChecked: ['X: край не поставить'] };
    expect(classifyFinal([r0], true, true)[0]!.status).toBe('on-assumption');
  });
  it('порчен конфиг — не пройден с причиной', () => {
    const bad = parseGateConfig({ kind: 'ops-search-gate', version: 1, minMeasuredShare: 2 });
    expect('error' in bad).toBe(true);
    expect(searchGate(bad, bt, infl(1)).reasons.join()).toMatch(/без порога гейт не открывается/);
  });
  it('классификация: переворот — «на допущении», при закрытом гейте — гипотеза, при открытом — одна рекомендация', () => {
    const base = { cost: 1, label: 'a', mean: 1, ciLo: -2, ciHi: -1, flips: [] as any[] };
    const rows = [
      { ...base, levers: ['a'], label: 'a', verdict: 'better', diff: -3 },
      { ...base, levers: ['b'], label: 'b', verdict: 'better', diff: -5 },
      { ...base, levers: ['c'], label: 'c', verdict: 'better', diff: -9, flips: [{ paths: ['X.serviceMean'], measured: false, text: 't' }] },
      { ...base, levers: ['d'], label: 'd', verdict: 'better', diff: -9, share: { held: 15, valid: 16 } },
      { ...base, levers: ['e'], label: 'e', verdict: 'trade-off', diff: -9 },
    ];
    const open = classifyFinal(rows, true, true);
    expect(open.map((x) => x.status)).toEqual(['alternative', 'recommended', 'on-assumption', 'on-assumption', 'no-gain']);
    expect(open[2]!.why).toMatch(/на допущении X\.serviceMean/);
    const closed = classifyFinal(rows, false, true);
    expect(closed.map((x) => x.status)).toEqual(['hypothesis', 'hypothesis', 'on-assumption', 'on-assumption', 'no-gain']);
    // больше — лучше: выигрыш — положительная разность
    expect(classifyFinal([{ ...rows[0]!, diff: 3 }, { ...rows[1]!, diff: 5 }], true, false).map((x) => x.status)).toEqual(['alternative', 'recommended']);
  });
});

describe('U3-П7: ops search — гейт пройден (числа замерены, backtest на отложенной части)', async () => {
  // + рычаг «стандарт приёма терапевта» (тот же вид рычага, что у кейсов: scale числа с ценой) — заметный выигрыш по p95
  const net = allMeasured(clinicNet());
  net.levers = [...(net.levers ?? []), { id: 'ther_std', label: 'Стандарт приёма терапевта: −30 % времени', cost: 1000, ops: [{ scale: 'THER.serviceMean', by: 0.7 }] }];
  const f = put('clinic-measured.json', exportSandbox(net));
  const log = put('clinic-journal.csv', journalOf(clinicNet(), 7, 840));
  const a = await ops(['search', f, ...W, '--metric', 'leadP95', '--min-effect', '1', '--finalists', '1', '--log', log, '--holdout', '0.25', '--unit', 'hour']);
  const r = a.env.result;
  it('ok; backtest пройден, доля измеренных 100 %', () => {
    expect(a.env.status, JSON.stringify(a.env.errors)).toBe('ok');
    expect(r.gate.backtest, JSON.stringify(r.gate)).toMatchObject({ ok: true, holdout: true });
    expect(r.influence.measuredShare).toBe(1);
    expect(r.gate.passed, r.gate.reasons.join(' | ')).toBe(true);
    expect(r.text[0]).toMatch(/^Гейт пройден/);
  });
  it('ровно одна рекомендация — вариант «лучше» без переворота, лучший по выигрышу; слово «рекомендую» есть', () => {
    const rec = r.final.filter((x: any) => x.status === 'recommended');
    expect(rec.length, JSON.stringify(r.final.map((x: any) => [x.label, x.verdict, x.status]))).toBe(1);
    expect(rec[0].verdict).toBe('better');
    expect(rec[0].flips).toEqual([]);
    expect(rec[0].levers).toContain('ther_std');
    expect(r.recommended.levers).toEqual(rec[0].levers);
    for (const x of r.final.filter((y: any) => y.status === 'alternative')) expect(x.diff).toBeGreaterThanOrEqual(rec[0].diff);
    expect(r.text.join(' ')).toMatch(/★ рекомендую: «/);
  });
  it('у каждого финалиста с переворотом — статус «на допущении», не рекомендация', () => {
    for (const x of r.final) if (x.flips.length > 0) expect(x.status).toBe('on-assumption');
  });

  it('журнал другой модели (время терапевта ×2): backtest не пройден — гейт закрыт', async () => {
    const other = clinicNet();
    other.stations = other.stations.map((s) => (s.id === 'THER' ? { ...s, serviceMean: s.serviceMean * 2 } : s));
    const bad = put('clinic-journal-other.csv', journalOf(other, 7, 840));
    const b = await ops(['search', f, ...W, '--metric', 'leadP95', '--log', bad, '--holdout', '0.25', '--unit', 'hour']);
    expect(b.env.status).toBe('ok');
    expect(b.env.result.gate.passed).toBe(false);
    expect(b.env.result.gate.reasons.join()).toMatch(/backtest не пройден/);
    expect(b.env.result.recommended).toBeUndefined();
    expect(b.env.result.text.join('\n')).not.toMatch(/рекоменд/i);
  }, SEARCH_IT_MS);

  it('свой конфиг с порогом сверху (1.01 нельзя — отказ конфига): гейт закрыт с причиной', async () => {
    const cfgFile = put('gate-bad.json', JSON.stringify({ ...JSON.parse(readFileSync(join(ROOT, 'search-gate.json'), 'utf8')), minMeasuredShare: 1.01 }));
    const b = await ops(['search', f, ...W, '--metric', 'leadP95', '--log', log, '--holdout', '0.25', '--unit', 'hour', '--gate-config', cfgFile]);
    expect(b.env.result.gate.passed).toBe(false);
    expect(b.env.result.gate.reasons.join()).toMatch(/minMeasuredShare/);
    expect(b.env.warnings.map((w: any) => w.code)).toContain('E_GATE_CONFIG');
  }, SEARCH_IT_MS);
});

describe('U3-П7 (ревью п.3): неизмеренное, до которого не дошёл бюджет влияния, — с наибольшим весом, не выкинуто из знаменателя', () => {
  it('последнее по порядку число не досчитано (бюджет на 1 событие меньше) — доля измеренных < 1, а не 100 %', () => {
    const base = allMeasured(clinicNet());
    const leader = withParam(base, 'THER.serviceMean', (paramValue(base, 'THER.serviceMean') as number) * 0.7);
    const cfg = { seed: 1, R: 2, warmup: 168, horizon: 840, metric: 'leadP95' as const, economics: economicsOf(base), rel: 0.25 };
    const full = influenceOf(base, leader, ['ther_std'], { ...cfg, eventBudget: 1e12 });
    expect(full.measuredShare).toBe(1);
    const last = [...full.items].sort((a, b) => (a.path < b.path ? -1 : 1)).at(-1)!.path;
    const part = structuredClone(base);
    part.params = { ...part.params };
    delete part.params[last];
    const leaderPart = withParam(part, 'THER.serviceMean', (paramValue(part, 'THER.serviceMean') as number) * 0.7);
    const r = influenceOf(part, leaderPart, ['ther_std'], { ...cfg, eventBudget: full.events.spent - 1 });
    expect(r.excluded.find((e) => e.path === last), JSON.stringify(r.excluded)).toMatchObject({ kind: 'budget', measured: false });
    expect(r.items.every((x) => x.measured)).toBe(true);
    // вес неизвестен → приписан наибольший: доля = Σизмеренных / (Σизмеренных + max) < 1
    const sum = r.items.reduce((a, x) => a + x.weight, 0);
    const max = Math.max(...r.items.map((x) => x.weight));
    expect(r.measuredShare).toBeCloseTo(sum / (sum + max), 12);
    expect(r.measuredShare!).toBeLessThan(1);
  }, 300000);
});

describe('U3-П7: выигрыш, купленный уходом клиентов, — не выигрыш (ресторан, терпение 20 мин, как variant-patience кейса)', async () => {
  const n = (loadNet(readFileSync(`${CASES}restaurant/model.json`, 'utf8')) as { net: SandboxNet }).net;
  // рычаг `set` двигает только существующее число: в базе терпение «бесконечное» (1000 ч — не уходит никто), рычаг — 0,33 ч
  n.source = { ...n.source, patienceMean: 1000 };
  n.levers = [{ id: 'patience', label: 'Гости уходят, прождав ~20 мин', cost: 0, ops: [{ set: 'source.patienceMean', value: 0.33 }] }];
  const a = await ops(['search', put('rest-patience.json', exportSandbox(n)), '--R', '3', '--seed', '1', '--warmup', '500', '--horizon', '3000', '--joint-budget', '0', '--metric', 'leadP95', '--finalists', '1']);
  it('скрининг видит «быстрее», финал compare с потерями — «размен», статус «нет выигрыша»', () => {
    expect(a.env.status, JSON.stringify(a.env.errors)).toBe('ok');
    const f = a.env.result.final;
    expect(f.length, JSON.stringify(a.env.result.screen)).toBe(1);
    expect(f[0].verdict).toBe('trade-off');
    expect(f[0].status).toBe('no-gain');
    expect(a.env.result.text.join(' ')).not.toMatch(/рекоменд/i);
  });
}, 600000);

describe('U3-П7: аргументы', () => {
  it('разбор', () => {
    expect(parseSearchArgs(['search', 'a.json', '--budget', '100']).ok).toBe(true);
    expect(parseSearchArgs(['search', 'a.json', '--slo-within', '2']).ok).toBe(false);
    expect(parseSearchArgs(['search', 'a.json', '--holdout', '0.2']).ok).toBe(false);
    expect(parseSearchArgs(['search', 'a.json', '--nope', '1']).ok).toBe(false);
    expect(parseSearchArgs(['search']).ok).toBe(false);
  });
  it('конфиг гейта по умолчанию испорчен (битый JSON или {}) — команда не падает, гейт закрыт с причиной', async () => {
    for (const bad of ['{не json', '{}']) {
      const d = await opsSearch(readFileSync(CLINIC, 'utf8'), CLINIC, { file: CLINIC, out: '-', R: 3, seed: 1, warmup: 168, horizon: 840, jointBudget: 0 },
        () => {}, (p) => (p === DEFAULT_GATE_CONFIG ? bad : readFileSync(p, 'utf8')));
      expect(d.status).toBe('ok');
      expect(d.result!.gate.passed).toBe(false);
      expect(d.result!.gate.reasons.join()).toMatch(/без порога гейт не открывается/);
      expect(d.warnings.map((w) => w.code)).toContain('E_GATE_CONFIG');
    }
  }, SEARCH_IT_MS);
  it('нет рычагов — отказ с причиной', async () => {
    const n = clinicNet(); delete n.levers;
    const a = await ops(['search', put('nolevers.json', exportSandbox(n)), ...W]);
    expect(a.env.status).toBe('refused');
    expect(a.env.errors[0].text).toMatch(/рычагов нет/);
  });
});

describe('U3-П7 (Б-824): compare --metric tag:<метка>', async () => {
  const B2B = `${CASES}b2b-sales/net.json`;
  const WB = ['--R', '3', '--seed', '1', '--warmup', '168', '--horizon', '1176', '--joint-budget', '0'];
  const flow = await ops(['compare', B2B, `${CASES}b2b-sales/net-ae4.json`, '--metric', 'tag:выиграно', ...WB]);
  const time = await ops(['compare', B2B, `${CASES}b2b-sales/net-ae4.json`, '--metric', 'tag:выиграно:time', ...WB]);
  it('поток с меткой — больше лучше, число > 0; время — по дождавшимся, с потерями рядом', () => {
    expect(flow.env.status, JSON.stringify(flow.env.errors)).toBe('ok');
    expect(flow.env.result.rows[0].mean).toBeGreaterThan(0);
    expect(flow.env.result.rows[0].loss).toBeUndefined();
    expect(time.env.status, JSON.stringify(time.env.errors)).toBe('ok');
    expect(time.env.result.rows[0].mean).toBeGreaterThan(0);
    expect(time.env.result.rows[1].loss).toBeDefined();
    expect(check(flow.env)).toBe(true);
  });
  it('метки нет на рёбрах — отказ с перечнем меток', async () => {
    const x = await ops(['compare', B2B, `${CASES}b2b-sales/net-ae4.json`, '--metric', 'tag:нет-такой', ...WB]);
    expect(x.env.status).toBe('refused');
    expect(x.env.errors[0].hint).toMatch(/выиграно/);
  });
});
