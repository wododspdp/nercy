/**
 * The journal split is stored in the network (discover/log --holdout → `net.logSplit`); backtest on such a network
 * checks only the late part and catches the "built and checked on the same data" leak when the share differs. The
 * input is the real synthetic journal docs/cases/synthetic-log and the real discover/log; without a split in the
 * network the behaviour is unchanged.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { opsBacktestRun, opsDiscoverApply, opsLogApply } from './ops-run.js';
import { importSandbox, exportSandbox, hashableNet } from '../logic/sandbox.js';
import { guardSplit } from '../logic/log-split.js';
import { opsApplyFitApply } from './ops-apply-fit.js';

const SYN_CSV = readFileSync('docs/cases/synthetic-log/events.csv', 'utf-8');
const SYN_TPL = readFileSync('docs/cases/synthetic-log/net.json', 'utf-8');
const H = { net: 'n', out: '-', full: false, replications: 3 } as const;

describe('Б-50: срез журнала в сети', () => {
  const d = opsDiscoverApply(SYN_CSV, { ...H, holdout: 0.25 });
  const net = importSandbox(d.netText!).net;

  it('discover --holdout пишет срез; без флага — поля нет; срез переживает загрузку и не входит в хэш сценария', () => {
    expect(net.logSplit).toMatchObject({ holdout: 0.25, iso: true, trainCases: 1190, testCases: 424, label: '2026-01-26T00:09:47.234Z' });
    expect(net.logSplit!.cut).toBeCloseTo(Date.parse('2026-01-26T00:09:47.234Z') / 1000, 3);
    expect(importSandbox(opsDiscoverApply(SYN_CSV, H).netText!).net.logSplit).toBeUndefined();
    const { logSplit: _l, ...bare } = net;
    expect(JSON.stringify(hashableNet(net))).toBe(JSON.stringify(hashableNet(bare)));
    expect(importSandbox(exportSandbox(net)).net.logSplit).toEqual(net.logSplit);
  });

  it('backtest без --holdout по сети со срезом — сверка только поздней части (как --holdout 0.25)', async () => {
    const auto = await opsBacktestRun(d.netText!, SYN_CSV, H);
    const same = await opsBacktestRun(d.netText!, SYN_CSV, { ...H, holdout: 0.25 });
    expect(auto.code).toBe(0);
    expect(auto.report!.notes[0]).toMatch(/^сверка — по срезу, записанному в сети \(2026-01-26T00:09:47\.234Z, доля 0\.25\): 424 заявок не раньше среза; 1190 ранних не сверяются/);
    expect(auto.report!.rows.map((r) => [r.metric, r.n, r.log])).toEqual(same.report!.rows.map((r) => [r.metric, r.n, r.log]));
    expect(same.report!.notes.some((n) => /срез сети .* проверен/.test(n))).toBe(true);
  });

  it('--holdout с большей долей (сверка залезает в обучающую часть) — отказ «утечка»; с меньшей — можно', async () => {
    const leak = await opsBacktestRun(d.netText!, SYN_CSV, { ...H, holdout: 0.4 });
    expect(leak.code).toBe(1);
    expect(leak.error).toMatch(/^утечка: 181 из 605 заявок сверки \(--holdout 0\.4\) начались раньше среза/);
    const strict = await opsBacktestRun(d.netText!, SYN_CSV, { ...H, holdout: 0.2 });
    expect(strict.code).toBe(0);
  });

  it('журнал целиком до среза — сверять не с чем (отказ), а не «похоже» на обучающей части', async () => {
    const early = SYN_CSV.trimEnd().split('\n').filter((l, i) => i === 0 || l.split(',')[4]! < '2026-01-20').join('\n') + '\n';
    const r = await opsBacktestRun(d.netText!, early, H);
    expect(r.code).toBe(1);
    expect(r.error).toMatch(/нет заявок не раньше среза, записанного в сети/);
  });

  it('сеть без среза — backtest как прежде (весь журнал, без заметки о срезе)', async () => {
    const plain = opsDiscoverApply(SYN_CSV, H);
    const r = await opsBacktestRun(plain.netText!, SYN_CSV, H);
    expect(r.code).toBe(0);
    expect(r.report!.notes.some((n) => /срез/.test(n))).toBe(false);
  });

  it('ops log: --holdout пишет срез; без флага срез шаблона снимается с предупреждением', () => {
    const withSplit = opsLogApply(SYN_CSV, SYN_TPL, 0, undefined, 0.25);
    const n1 = importSandbox(withSplit.netText!).net;
    expect(n1.logSplit?.holdout).toBe(0.25);
    const again = opsLogApply(SYN_CSV, withSplit.netText!, 0);
    expect(importSandbox(again.netText!).net.logSplit).toBeUndefined();
    expect(again.report).toContain('⚠ срез журнала из шаблона снят: числа теперь по всему журналу — сверка на нём же ничего не докажет');
  });

  it('ревью: числовой журнал в другой единице — отказ (моменты не сравнимы), а не молчаливая «утечка» или «ok»', () => {
    const s = { holdout: 0.25, cut: 100, iso: false, unit: 'hour', trainCases: 1, testCases: 1, label: '100' };
    const g = guardSplit(s, [], [], { iso: false, originSec: 0 });
    expect(g.kind).toBe('unit');
    expect(guardSplit(s, [], [], { iso: false, originSec: 0, unit: 'hour' }).kind).not.toBe('unit');
    // an old split without unit — seconds
    expect(guardSplit({ ...s, unit: undefined }, [], [], { iso: false, originSec: 0 }).kind).not.toBe('unit');
  });

  it('ревью: apply-fit с файлом подбора по всему журналу снимает срез сети с предупреждением; с той же долей — сохраняет', () => {
    const fitAll = opsDiscoverApply(SYN_CSV, { ...H, fitOut: 'f.json' });
    const r = opsApplyFitApply(d.netText!, JSON.stringify(fitAll.fits!.doc), 'f.json');
    expect(r.code, r.errors.join(' | ')).toBe(0);
    expect(importSandbox(r.text!).net.logSplit).toBeUndefined();
    expect(r.warnings.some((w) => /^срез журнала \(net\.logSplit, доля 0\.25\) снят: файл подбора построен по журналу целиком/.test(w))).toBe(true);
    const same = opsDiscoverApply(SYN_CSV, { ...H, holdout: 0.25, fitOut: 'f.json' });
    const r2 = opsApplyFitApply(d.netText!, JSON.stringify(same.fits!.doc), 'f.json');
    expect(importSandbox(r2.text!).net.logSplit).toEqual(net.logSplit);
  });

  it('битый срез в файле — предупреждение загрузки, поле отброшено (не молча «нет среза» без слова)', () => {
    const raw = JSON.parse(d.netText!) as { net: Record<string, unknown> };
    raw.net['logSplit'] = { holdout: 'x' };
    const imp = importSandbox(JSON.stringify(raw));
    expect(imp.net.logSplit).toBeUndefined();
    expect(imp.warnings.some((w) => /logSplit/.test(w))).toBe(true);
  });
});
