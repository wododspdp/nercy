/**
 * Б-332 / Б-334 (w3-speed 24.11): замки проверенной заготовки × 5 сидов — ОДИН файл на заготовку
 * (`template-lock.<id>.test.ts`, свой воркер в общем прогоне), тело — здесь. Не тест (vitest его не собирает).
 *
 * Что было (замер 24.11, `--maxWorkers=5`): два замка гоняли ОДИН И ТОТ ЖЕ прогон стора (сброс → заготовка → сид →
 * ▶) в разных файлах — «одна запись при любом сиде» в precision.test.ts и «как есть = p95 „Сводки“» в
 * compare-auto.test.ts; все заготовки, кроме банка, сидели в одном compare-auto.test.ts (17 мин на одном воркере —
 * хвост прогона). Теперь:
 *   · один прогон стора на сид — общий для обоих замков (проверки те же, в том же порядке данных);
 *   · копия «Как есть» в сравнении (`structuredClone` той же сети → тот же `NetworkCfg` и те же `RunCfg`) берёт
 *     повторы базы из памяти (`memoExecutor`): `simulate` — чистая функция, повтор тех же входов даёт те же числа.
 *     Что копия, прогнанная по-настоящему, неотличима от базы — стережёт отдельный тест клиники в compare-auto.test.ts
 *     (там `syncExecutor` без памяти);
 *   · стоимость замка (событий на 5 сидах) — под бюджетом `LOCK_EVENT_BUDGET`: следующая тяжёлая заготовка не
 *     удлинит прогон молча — тест упадёт и скажет, что делать (`template-lock.guard.test.ts` стережёт реестры).
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import type { NetworkCfg, RunCfg, RunResult } from '@ops/core';
import { autoCompare } from './compare-auto.js';
import { syncExecutor, type RepExecutor } from './rep-pool.js';
import type { ScenarioSpec } from './scenarios.js';
import { DEFAULT_ECONOMICS } from './economics.js';
import { BUSINESS_TEMPLATES, type BusinessTemplate } from './business-templates.js';
import { useSandboxStore } from '../sandbox-store.js';
import { ScenarioCompareView, summaryHwFor } from '../components/ScenarioCompare.js';
import { systemHeadline } from './system-headline.js';
import { roundingUnit, displayHw } from './precision.js';
import { estimateEventCount } from './sandbox.js';

export const LOCK_SEEDS = [1, 2, 3, 4, 5] as const;
/** имя файла замков заготовки: по одному на каждую проверенную (`template-lock.guard.test.ts`) */
export const lockFileName = (id: string): string => `template-lock.${id}.test.ts`;
/**
 * Б-320: исключены из замка «одна запись × 5 сидов» при потолке ПРОДУКТА (200): банк ±1% за 200 не добирает
 * (±1,3% на сиде 1); его замок точности — медленный, при потолке 800 / 80 млн (`precision-lock-bank.slow.test.ts`,
 * `pnpm test:slow`, Б-310). Каждое исключение обязано иметь медленный замок (guard).
 */
export const SLOW_LOCKED: readonly string[] = ['biz-bank'];
/**
 * Б-334: бюджет файла замков — событий DES за прогоны стора на 5 сидах (повторов после добора × событий на повтор,
 * `estimateEventCount`). Детерминирован (не время — оно плавает под нагрузкой). Замер 24.11 (w3-speed, млн событий;
 * время файла — под чужой нагрузкой, 5 воркеров): склад 9,2 (72 с) · клиника 26,4 (56 с) · мастерская 30,0 (129 с) ·
 * кафе 47,3 (406 с) · банк 69,7 (505 с — самый долгий файл общего прогона). Бюджет 80 млн ≈ банк + 15%: файл
 * заметно тяжелее банка удлинил бы стену прогона. Тяжелее — тест падает: разбей замок или вынеси в медленный
 * набор и внеси в `LOCK_BUDGET_EXCEPTIONS` (у каждого исключения — медленный замок, guard проверяет).
 * ⚠ События — приближение времени, не время: событие кафе в замере ~2× дороже события банка.
 */
export const LOCK_EVENT_BUDGET = 80_000_000;
export const LOCK_BUDGET_EXCEPTIONS: readonly string[] = [];

/**
 * Повторы по одним и тем же (сеть, повтор) — из памяти: `simulate` чистая, числа те же; копия-клон не гоняется дважды.
 *
 * U3-П12 (Б-842, память): было — в памяти КОПИЯ каждого повтора (`structuredClone`) и ещё копия на выдачу: у кафе
 * повтор ≈ 1,3 МБ (`leadTimes` — время каждой заявки), × до 200 повторов × 3 набора (база, память, копия) + повторы
 * прогона стора — пик кучи 946 МБ. Теперь копия получает ТОТ ЖЕ объект, что база (сравнение повторы не меняет —
 * только читает), и запись памяти отдаётся один раз (ключ (сеть, повтор) у копии ровно один): наборов 1 вместо 3.
 */
export function memoExecutor(): RepExecutor & { hits: number } {
  const memo = new Map<string, RunResult>();
  const ex = {
    parallel: 1,
    hits: 0,
    async run(cfg: NetworkCfg, run: RunCfg): Promise<RunResult> {
      const key = JSON.stringify([cfg, run]);
      const have = memo.get(key);
      if (have !== undefined) { ex.hits++; memo.delete(key); return have; }
      const r = await syncExecutor.run(cfg, run);
      memo.set(key, r);
      return r;
    },
  };
  return ex;
}

const nums = (t: string): Array<{ v: number; d: number }> => (t.match(/\d+(?:,\d+)?/g) ?? [])
  .map((x) => ({ v: Number(x.replace(',', '.')), d: x.includes(',') ? x.split(',')[1]!.length : 0 }));

interface SeedLock {
  seed: number;
  loadedIds: string[];
  met: boolean;
  message: string;
  row: Array<{ v: number; d: number }>;
  units: number[];
  events: number;
  /** «как есть» в сравнении: значение и полуширина; «Сводка» — p95 и его текст; ячейка таблицы */
  cmpValue: number | undefined;
  leadP95: number;
  hw: number | undefined;
  summaryP95: string;
  cell: string;
  memoHits: number;
}

/** один прогон стора на сид (как пользователь: «↺ Сброс» → кнопка заготовки → сид → ▶) и всё, что из него берут замки */
async function runSeeds(t: BusinessTemplate, withPrecision: boolean): Promise<SeedLock[]> {
  (globalThis as { confirm?: () => boolean }).confirm = () => true;
  const out: SeedLock[] = [];
  for (const seed of LOCK_SEEDS) {
    useSandboxStore.getState().reset(); useSandboxStore.getState().applyPreset(t.id); useSandboxStore.setState({ seed });
    const loadedIds = useSandboxStore.getState().net.stations.map((x) => x.id);
    await useSandboxStore.getState().run();
    const s = useSandboxStore.getState(); const r = s.result!;
    // замок «одна запись»: строки «Сводки» и шаг округления каждого числа (ревью 87ba3fb №7)
    let row: Array<{ v: number; d: number }> = []; let units: number[] = [];
    if (withPrecision) {
      const lines = systemHeadline(r, s.net, r.agreement.bySeries ?? null).lines.filter((l) => ['lead', 'output', 'longest-wait'].includes(l.key));
      row = nums(lines.map((l) => `${l.value} ${l.note ?? ''}`).join(' ').replace(/95 из 100/g, ''));
      const wqKey = Object.keys(r.precision!.byKey).find((k) => k.startsWith('wq:'))!;
      units = [wqKey, 'leadP50', 'leadP95', 'throughput'].map((k) => roundingUnit(2 * displayHw(r.precision!.byKey[k], r.precision!.met, k)!));
    }
    // замок «как есть = p95 „Сводки“» (ревью c788f80 №1) — на том же прогоне, пока стор на этом сиде
    const summaryP95 = systemHeadline(r, s.net, r.agreement.bySeries ?? null).lines.find((l) => l.key === 'lead')!.note!.match(/не дольше (\S+)/)![1]!;
    const specs: ScenarioSpec[] = [{ id: 'a', label: 'Как есть', net: s.net, baseline: true }, { id: 'b', label: 'Копия', net: structuredClone(s.net) }];
    const exec = memoExecutor();
    const cmp = await autoCompare(specs, { seed, warmup: s.warmup, horizon: s.horizon, metric: 'leadP95', economics: DEFAULT_ECONOMICS, startR: r.replications }, exec);
    const hw = summaryHwFor(r, { seed, warmup: s.warmup, horizon: s.horizon }, 'leadP95', cmp.precision);
    const html = hw === undefined ? '' : renderToStaticMarkup(createElement(ScenarioCompareView, {
      own: { warmup: s.warmup, horizon: s.horizon }, current: { warmup: s.warmup, horizon: s.horizon }, currentSeed: seed,
      slots: specs, metric: 'leadP95', busy: false, err: null, report: cmp.report, multi: null, precision: cmp.precision, summaryHw: hw,
      onAdd: () => undefined, onClear: () => undefined, onMetric: () => undefined, onRun: () => undefined, onRunAll: () => undefined,
    }));
    out.push({
      seed, loadedIds, met: r.precision?.met === true, message: s.message, row, units,
      events: estimateEventCount(s.net, s.horizon, r.replications),
      cmpValue: cmp.precision.display.value['a'], leadP95: r.leadDist.p95, hw, summaryP95,
      cell: html.match(/<td>Как есть<\/td><td class="n">([^<]+)<\/td>/)?.[1] ?? '(нет ячейки)',
      memoHits: exec.hits,
    });
  }
  return out;
}

/** Набор замков заготовки `id` — вызывается из её файла `template-lock.<id>.test.ts`. */
export function templateLockSuite(id: string): void {
  const t = BUSINESS_TEMPLATES.find((x) => x.id === id);
  const withPrecision = !SLOW_LOCKED.includes(id);
  describe(`🔴 замки заготовки «${id}» × 5 сидов (один прогон стора на сид — общий для замков)`, () => {
    it(`${id}: проверенная заготовка`, () => { expect(t, `${id} не в проверенных`).toBeDefined(); });
    if (t === undefined) return;
    let runs: SeedLock[] = [];
    beforeAll(async () => { runs = await runSeeds(t, withPrecision); }, 1_800_000);

    if (withPrecision) {
      // 🔴 калькулятор: одна запись при любом сиде (было: precision.test.ts, «три заготовки × 5 сидов»)
      it(`${t.label}: формат одинаковый, числа расходятся не больше чем на шаг округления`, () => {
        expect(runs.length).toBe(LOCK_SEEDS.length);
        const rows = runs.map((x) => x.row); const units = runs.map((x) => x.units);
        for (const x of runs) expect(x.met, `${t.id} seed ${x.seed}: ${x.message}`).toBe(true);
        for (let k = 0; k < rows[0]!.length; k++) {
          const col = rows.map((r) => r[k]!);
          // формат (число знаков) одинаковый на всех сидах
          expect(new Set(col.map((c) => c.d)).size, `${t.id}: знаки числа №${k}: ${col.map((c) => c.v).join(' / ')}`).toBe(1);
          // расхождение — не больше ОДНОГО шага округления этого числа (а не «5·10^−d»: ревью 87ba3fb №7)
          const span = Math.max(...col.map((c) => c.v)) - Math.min(...col.map((c) => c.v));
          const step = Math.max(...units.map((u) => u[k]!));
          expect(span, `${t.id}: число №${k} ${col.map((c) => c.v).join(' / ')} (шаг ${step})`).toBeLessThanOrEqual(step + 1e-9);
        }
      });
    }

    // 🔴 ревью c788f80 №1: «как есть» в таблице сравнения — ТОТ ЖЕ текст, что p95 в «Сводке» (было: compare-auto.test.ts
    // и compare-auto-bank.test.ts)
    it(`${t.label}: «как есть» в сравнении — тот же текст, что p95 в «Сводке» (× 5 сидов)`, () => {
      expect(runs.length).toBe(LOCK_SEEDS.length);
      for (const x of runs) {
        // Б-322: заготовка реально загружена (а не молчаливый отказ и сеть по умолчанию)
        expect(x.loadedIds, t.id).toEqual(t.make().stations.map((s) => s.id));
        // значение «как есть» — та же оценка по тем же повторам, что «Сводка» (бит-в-бит)
        expect(x.cmpValue).toBe(x.leadP95);
        expect(x.hw).toBeDefined();
        expect(x.cell, `${t.id} сид ${x.seed}: «Сводка» ${x.summaryP95}, сравнение ${x.cell}`).toBe(x.summaryP95);
      }
    });

    // Б-334: стоимость замка — под бюджетом (иначе следующая тяжёлая заготовка молча удлиняет общий прогон)
    it(`${id}: стоимость замка (событий DES на ${LOCK_SEEDS.length} сидах) — в бюджете общего прогона`, () => {
      expect(runs.length).toBe(LOCK_SEEDS.length);
      const cost = runs.reduce((a, x) => a + x.events, 0);
      console.log(`[Б-334] ${id}: событий ${Math.round(cost)}; повторов ${runs.map((x) => Math.round(x.events / estimateEventCount(t.make(), useSandboxStore.getState().horizon, 1))).join('/')}; копия из памяти ${runs.map((x) => x.memoHits).join('/')}`);
      if (LOCK_BUDGET_EXCEPTIONS.includes(id)) return;
      expect(cost, `${id}: замок дороже бюджета ${LOCK_EVENT_BUDGET} событий — разбей его на файлы или вынеси в медленный набор `
        + `(*.slow.test.ts, pnpm test:slow) и внеси в LOCK_BUDGET_EXCEPTIONS`).toBeLessThanOrEqual(LOCK_EVENT_BUDGET);
    });
  });
}
