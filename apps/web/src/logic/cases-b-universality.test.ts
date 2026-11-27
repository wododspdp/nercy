/**
 * Замок кейсов универсальности (docs/cases/warehouse-delivery, manufacturing, b2b-sales): не-прокатные бизнесы.
 *
 * Что стережёт:
 *  1. модели кейсов (и сцены) проходят `ops validate` — без ошибок; варианты рычагов — тоже;
 *  2. ни одно число кейса не выдано за факт: каждая метка — «условно» (кроме единицы времени), заметка — «допущение»;
 *  3. прогон детерминирован на сиде: два прогона `ops run` подряд дают один и тот же результат, и он бит-в-бит равен
 *     закоммиченному `out/run.json` — числа README кейса нельзя тихо разойти с моделью;
 *  4. задокументированные пробелы, которые проверяются машиной (GAPS.md), держатся: preemption + ресурс — validate и
 *     run отказ (U2-П7, Б-821); без ухода лида сеть B2B сходится с `ops funnel`. Починят движок — тест покраснеет и назовёт пункт GAPS.
 *
 * Запуск (машина с малой памятью): pnpm vitest run apps/web/src/logic/cases-b-universality.test.ts --minWorkers=1 --maxWorkers=1
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { opsMain } from '../cli/ops-run.js';

const CASES = fileURLToPath(new URL('../../../../docs/cases/', import.meta.url));
const path = (c: string, f: string): string => `${CASES}${c}/${f}`;
const readJson = (c: string, f: string): any => JSON.parse(readFileSync(path(c, f), 'utf8'));

/** CLI в процессе: конверт из stdout (`--out -` или без `--out`), stderr — в тишину. */
async function ops(argv: string[]): Promise<{ code: number; env: any }> {
  let out = '';
  const code = await opsMain(argv, () => {}, (s) => { out += s; });
  return { code, env: JSON.parse(out) };
}

interface CaseDef { id: string; window: string[]; nets: string[] }
const DEFS: CaseDef[] = [
  { id: 'warehouse-delivery', window: ['--R', '5', '--seed', '1', '--warmup', '168', '--horizon', '840'], nets: ['net.json', 'net-3waves.json', 'net-am7.json', 'net-night3.json'] },
  { id: 'manufacturing', window: ['--R', '5', '--seed', '1', '--warmup', '336', '--horizon', '2016'], nets: ['net.json', 'net-stock.json', 'net-saturday.json', 'net-asm5.json', 'net-cut_fast.json', 'net-preempt.json'] },
  { id: 'b2b-sales', window: ['--R', '5', '--seed', '1', '--warmup', '1344', '--horizon', '5712'], nets: ['net.json', 'net-nopatience.json', 'net-daily-meeting.json', 'net-ae4.json', 'net-sdr3.json', 'net-prop_tpl.json'] },
];

/** U2-П7 (Б-822): варианты найма (`ops variant`) применённый рычаг убирают — проходят validate, как прочие */
/** U2-П7 (Б-821): вытеснение на шаге со станком — validate отказывает так же, как run (проба движка) */
const ENGINE_REFUSED = new Set(['manufacturing/net-preempt.json']);

describe('кейсы универсальности B: модели валидны', () => {
  for (const c of DEFS) {
    for (const n of c.nets) {
      if (ENGINE_REFUSED.has(`${c.id}/${n}`)) continue;
      it(`${c.id}/${n}: ops validate — ok, ошибок нет`, async () => {
        const { code, env } = await ops(['validate', path(c.id, n)]);
        expect(env.errors).toEqual([]);
        expect(env.status).toBe('ok');
        expect(code).toBe(0);
        expect(env.meta.input).toBe('package');
      });
    }
  }
});

describe('кейсы универсальности B: числа — допущения, а не факты', () => {
  for (const c of DEFS) {
    it(`${c.id}: каждая метка числа — «условно» с заметкой-допущением (кроме единицы времени)`, () => {
      const pkg = readJson(c.id, 'net.json');
      const entries = Object.entries(pkg.parameters as Record<string, any>);
      expect(entries.length).toBeGreaterThan(10);
      for (const [p, m] of entries) {
        if (p === 'costs.unitsPerWeek') { expect(m.value.value).toBe(168); continue; }
        expect({ p, source: m.source, status: m.status }).toEqual({ p, source: 'assumed', status: 'assumed' });
        expect(m.note, p).toMatch(/допущение|фиктивн|ребро с окном|не люди/);
      }
      // всё, что пометить нельзя, перечислено словами
      expect(pkg.assumptions.length).toBeGreaterThanOrEqual(5);
    });
  }
});

describe('кейсы универсальности B: прогон детерминирован и совпадает с out/run.json', () => {
  for (const c of DEFS) {
    it(`${c.id}: два прогона на сиде 1 — одно и то же, бит-в-бит как закоммиченный выход`, async () => {
      const argv = ['run', path(c.id, 'net.json'), '--out', '-', ...c.window];
      const a = await ops(argv);
      const b = await ops(argv);
      expect(a.code).toBe(0);
      expect(a.env.status).toBe('ok');
      expect(b.env.result).toEqual(a.env.result);
      const committed = readJson(c.id, 'out/run.json');
      expect(a.env.result).toEqual(committed.result);
      expect(a.env.result.replications).toBe(5);
    });
  }
});

describe('кейсы универсальности B: машинно проверяемые пункты GAPS.md', () => {
  // U2-П7 (Б-821): было «validate ok, run отказ» — теперь validate отказывает тем же текстом движка
  it('manufacturing GAPS № 2: срочный прерывает раскрой на станке — validate отказ L100, run отказ E_MODEL', async () => {
    const v = await ops(['validate', path('manufacturing', 'net-preempt.json')]);
    expect(v.env.status).toBe('invalid');
    expect(v.env.errors.map((e: any) => e.code)).toEqual(['L100_MODEL_ERROR']);
    expect(v.env.errors[0].text).toMatch(/совместные ресурсы вместе с вытеснением/);
    const r = await ops(['run', path('manufacturing', 'net-preempt.json'), '--out', '-', '--R', '2', '--seed', '1', '--warmup', '168', '--horizon', '672']);
    expect(r.code).toBe(1);
    expect(r.env.status).toBe('invalid');
    expect(r.env.errors[0].code).toBe('E_MODEL');
    expect(r.env.errors[0].text).toMatch(/совместные ресурсы вместе с вытеснением/);
  });

  // П3 волны U1 (Б-17): время дороги — число с меткой, путь `DELIV.meanTime` рычагу доступен; ресурс — по-прежнему нет
  it('warehouse GAPS № 12: рычаг на ресурс — L022 «в сети нет пути»; на дорогу — работает (П3)', async () => {
    const pkg = readJson('warehouse-delivery', 'net.json');
    pkg.model.levers.push({ id: 'gate4', cost: 0, ops: [{ set: 'gate.capacity', value: 4 }] }, { id: 'van', cost: 0, ops: [{ set: 'DELIV.meanTime', value: 2.5 }] });
    const { opsValidate } = await import('../cli/ops-run.js');
    const { doc } = opsValidate(JSON.stringify(pkg), 'lv.json');
    const codes = (doc as any).errors.map((e: any) => `${e.code} ${e.path}`);
    expect(codes).toEqual(['L022_LEVER_BROKEN /model/levers/2/ops/0']);
    expect((doc as any).errors[0].text).toMatch(/в сети нет «gate\.capacity»/);
  });

  it('b2b GAPS № 2: без ухода лида доля выигрыша сети совпадает с ops funnel (±1,5 п.п.), с уходом — вдвое ниже', () => {
    const won = (f: string): number => {
      const r = readJson('b2b-sales', f).result;
      const q = r.perStation.find((s: any) => s.id === 'QUAL');
      const leads = q.served + (q.abandoned ?? 0);
      return r.tagged.find((t: any) => t.tag === 'выиграно').departed / leads;
    };
    const funnel = readJson('b2b-sales', 'out/funnel.json').result.formula.winProb;
    expect(funnel).toBeCloseTo(0.1407, 4);
    expect(Math.abs(won('out/run-nopatience.json') - funnel)).toBeLessThan(0.015);
    expect(won('out/run.json')).toBeLessThan(funnel / 2);
  });
});
