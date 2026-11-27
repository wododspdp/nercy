/**
 * Б-413 (24.11): CLI `ops compare` и `ops optimize` называют единицу своих чисел; у денег — валюта модели
 * (`net.costs.currency`, напр. ₾), без неё — «$», как было. Числа те же бит-в-бит (меняется только подпись).
 * Вход — настоящие команды (`opsCompare`, `opsMain`), модель — шаблон бизнеса.
 */
import { describe, it, expect } from 'vitest';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { opsCompare } from './ops-more.js';
import { opsMain, type OpsRunArgs } from './ops-run.js';
import { BUSINESS_TEMPLATES } from '../logic/business-templates.js';
import { exportSandbox, SANDBOX_SINK, type SandboxNet } from '../logic/sandbox.js';

const RUN: Omit<OpsRunArgs, 'metric'> = { net: 'n.json', out: '-', full: false, seed: 3, replications: 3, warmup: 100, horizon: 3000 };
const ws = (): SandboxNet => BUSINESS_TEMPLATES.find((t) => t.id === 'biz-workshop')!.make();
const withCur = (n: SandboxNet, currency?: string): SandboxNet => ({ ...n, costs: { ...(n.costs ?? {}), ...(currency !== undefined ? { currency } : {}) } });
const pair = (cur?: string) => {
  const a = withCur(ws(), cur);
  const b = structuredClone(a); b.stations[1]!.servers += 1;
  return [{ text: exportSandbox(a), file: 'a.json' }, { text: exportSandbox(b), file: 'b.json' }];
};

describe('Б-413: валюта модели в CLI', () => {
  it('ops compare --metric profit: unit «₾ за окно» у модели в ₾, «$ за окно» без валюты; числа те же', async () => {
    const gel = (await opsCompare(pair('₾'), { ...RUN, metric: 'profit' })).result!;
    const usd = (await opsCompare(pair(), { ...RUN, metric: 'profit' })).result!;
    expect(gel.unit).toBe('₾ за окно');
    expect(usd.unit).toBe('$ за окно');
    expect(JSON.stringify(gel.rows)).toBe(JSON.stringify(usd.rows));
    // валюта — у базы (первого файла): «$» явно — как без валюты
    expect((await opsCompare(pair('$'), { ...RUN, metric: 'profit' })).result!.unit).toBe('$ за окно');
    // не деньги — своя единица, валюта не при чём
    expect((await opsCompare(pair('₾'), { ...RUN, metric: 'leadP95' })).result!.unit).toBe('ед. времени');
  }, 240_000);

  it('ops compare в журнале: «прибыль за окно — в ₾ за окно»', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'b413-'));
    const [a, b] = pair('₾');
    writeFileSync(join(dir, 'a.json'), a!.text);
    writeFileSync(join(dir, 'b.json'), b!.text);
    const lines: string[] = [];
    expect(await opsMain(['compare', join(dir, 'a.json'), join(dir, 'b.json'), '--metric', 'profit', '--R', '3', '--warmup', '100', '--horizon', '3000', '--out', join(dir, 'c.json')], (s) => lines.push(s))).toBe(0);
    expect(lines).toContain('ops: прибыль за окно — в ₾ за окно');
  }, 240_000);

  it('ops optimize: цена рычага — в валюте модели, база и строки — с единицей цели; числа те же', async () => {
    const net: SandboxNet = {
      source: { lambda: 0.9, cv: 1 },
      stations: [{ id: 'S', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
      levers: [
        { id: 'второй', cost: 100, ops: [{ set: 'S.servers', value: 2 }] },
        { id: 'быстрее', cost: 30, ops: [{ scale: 'S.serviceMean', by: 0.8 }] },
      ],
      optimize: { objective: 'S.wq', budget: 50 },
    };
    const dir = mkdtempSync(join(tmpdir(), 'b413o-'));
    const run = async (n: SandboxNet, f: string): Promise<string[]> => {
      writeFileSync(join(dir, f), exportSandbox(n));
      const lines: string[] = [];
      expect(await opsMain(['optimize', join(dir, f), '--out', join(dir, `${f}.out`), '--R', '3', '--horizon', '5200', '--warmup', '200'], (s) => lines.push(s))).toBe(0);
      return lines;
    };
    const gel = await run({ ...net, costs: { currency: '₾', unitsPerWeek: 168 } }, 'g.json');
    const G = gel.join('\n');
    expect(G).toMatch(/, бюджет 50 ₾\/нед ·/);
    expect(G).toMatch(/★ быстрее — цена 30[.,0-9]* ₾\/нед → \S+ \[\S+; \S+\] ч \(/);
    expect(G).toMatch(/ops: база: \S+ \[\S+; \S+\] ч$/m);
    // без валюты — цена без подписи (не «$»: цена рычага — в чём задана); без единицы времени — «ед. времени»
    const plain = await run(net, 'p.json');
    const P = plain.join('\n');
    expect(P).toMatch(/, бюджет 50\/нед ·/);
    expect(P).toMatch(/★ быстрее — цена 30[.,0-9]*\/нед → \S+ \[\S+; \S+\] ед\. времени \(/);
    expect(P).toMatch(/ops: база: \S+ \[\S+; \S+\] ед\. времени$/m);
    expect(P).not.toMatch(/\$/);
    // числа те же: строки совпадают после снятия подписей
    const strip = (xs: string[]) => xs.filter((l) => !l.includes('Что изменить')).map((l) => l.replace(/ ₾/g, '').replace(/\] (ч|ед\. времени)/g, ']'));
    expect(strip(gel)).toEqual(strip(plain));
    // цель «деньги» без валюты — единицы нет: строка кончается скобкой, без висящего пробела
    const money = await run({ ...net, optimize: { objective: 'money' }, costs: { waitPerHour: { '*': 1 } } } as SandboxNet, 'm.json');
    expect(money.join('\n')).toMatch(/ops: база: [^[\n]+ \[[^\]\n]+\]$/m);
  }, 240_000);
});
