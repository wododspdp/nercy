/**
 * WIRING OF THE RESULT TABLE.
 *
 * BASELINE MEASUREMENT (before this file): a `throw` was inserted into the bodies
 * of six panels and the WHOLE suite was run — 158 files / 3325 tests. Exactly one
 * file failed: `ExperimentPanel` (it is locked by `experiment-journal-store.test.ts`).
 * `ResultsView` SURVIVED the mutant: nothing executed the component.
 *
 * This is the third round of the same mistake. SCREEN defects were fixed — "the served
 * column is empty", "the ⚠ few mark is never drawn", "the scarce flag is not
 * printed" — and each time the lock was put on the layer BELOW the screen: on a pure
 * function the panel may never call. The markup was moved into the pure
 * `ResultsView`, but it was not locked by a render in time.
 *
 * All numbers here come from REAL store runs, not literals: a fake
 * would check a fake. The scarcity scene is the one where a review
 * caught "✅ ready on zero observations" (λ small, a short window).
 *
 * JSX is not written on purpose: the runner collects only `*.test.ts`
 * (`vitest.config.ts`), a `.tsx` file would not run at all — the "proof"
 * would exist without ever having executed.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  useSandboxStore, SANDBOX_DEFAULTS, MIN_OBSERVATIONS, STATION_TAIL_MIN,
  type SandboxRunResult,
} from '../sandbox-store.js';
import { fmtMetric } from '../logic/sandbox.js';
import { ResultsView, ResultsTable } from './SandboxPanel.js';

const S = () => useSandboxStore.getState();

function render(result: SandboxRunResult, origin: { sloP95: number } | null = null): string {
  return renderToStaticMarkup(createElement(ResultsView, { result, origin }));
}

/** A number in a CELL, not somewhere in the text: `>5571<`. */
function cell(value: string): RegExp {
  return new RegExp(`>${value.replace(/[.\\+*?[^\]$(){}=!<>|:#-]/g, '\\$&')}<`);
}

/** A run of the default network — many observations. */
async function runFull(): Promise<SandboxRunResult> {
  S().reset();
  useSandboxStore.setState({
    warmup: SANDBOX_DEFAULTS.warmup, horizon: SANDBOX_DEFAULTS.horizon, result: null,
  });
  await S().run();
  return S().result!;
}

/** A run with almost nothing to measure on. */
async function runScarce(lambda: number): Promise<SandboxRunResult> {
  S().reset();
  S().setSource({ lambda });
  S().setRunWindow(0, 100);
  await S().run();
  return S().result!;
}

let full: SandboxRunResult;
let fewPerRep: SandboxRunResult;
let fewPooled: SandboxRunResult;

beforeAll(async () => {
  full = await runFull();
  fewPerRep = await runScarce(0.01);
  fewPooled = await runScarce(0.001);
}, 180_000);

describe('сцены замера настоящие, а не подогнанные', () => {
  it('полная: наблюдений вдоволь, скудости нет', () => {
    expect(full.scarce).toBeNull();
    expect(full.perStation[0].served).toBeGreaterThan(STATION_TAIL_MIN);
  });

  it('скудная «на реплику»: горстка на реплику, но объединённая выборка ещё жива', () => {
    expect(fewPerRep.scarce).not.toBeNull();
    expect(fewPerRep.scarce!.perReplication).toBeLessThan(MIN_OBSERVATIONS);
    expect(fewPerRep.scarce!.affects).toBe('per-replication');
    expect(fewPerRep.scarce!.observed).toBeGreaterThanOrEqual(MIN_OBSERVATIONS);
  });

  it('скудная «обе»: и объединённой выборки нет', () => {
    expect(fewPooled.scarce!.affects).toBe('both');
    expect(fewPooled.scarce!.observed).toBeLessThan(MIN_OBSERVATIONS);
  });
});

describe('🔴 колонка «обслужено» — знаменатель станции на экране', () => {
  it('заголовок колонки есть, и в ячейке стоит ЧИСЛО ИЗ РЕЗУЛЬТАТА', () => {
    const html = render(full);
    expect(html).toContain('обслужено');
    // not "some number" but exactly what the engine returned
    expect(html).toMatch(cell(fmtMetric(full.perStation[0].served, 0)));
  });

  it('при достаточной выборке пометки «⚠ мало» НЕТ', () => {
    expect(full.perStation.every((s) => s.served >= STATION_TAIL_MIN)).toBe(true);
    expect(render(full)).not.toContain('⚠ мало');
  });

  it('🔴 у станции с горсткой обслуженных пометка «⚠ мало» РИСУЕТСЯ', () => {
    expect(fewPerRep.perStation[0].served).toBeLessThan(STATION_TAIL_MIN);
    expect(render(fewPerRep)).toContain('⚠ мало');
  });
});

describe('🔴 признак скудости печатается НАД числами, а не в статус-строке', () => {
  it('плашки нет, когда наблюдений хватает', () => {
    expect(render(full)).not.toContain('sandbox-scarce');
  });

  it('плашка несёт ВСЕ ЧЕТЫРЕ числа замера, а не слово «мало»', () => {
    const html = render(fewPerRep);
    const s = fewPerRep.scarce!;
    expect(html).toContain('sandbox-scarce');
    expect(html).toContain(`дошло ${s.observed} заявок`);
    expect(html).toContain(`на ${fewPerRep.replications} реплик`);
    expect(html).toContain(`${s.perReplication.toFixed(1)} на реплику`);
    expect(html).toContain(`при пороге ${s.threshold}`);
  });

  it('🔴 «на реплику» НЕ выносит приговор объединённой выборке: знаменатели разные', () => {
    const html = render(fewPerRep);
    expect(html).toContain('средние ПО РЕПЛИКАМ');
    expect(html).toContain('ОБЪЕДИНЁННОЙ выборке');
    // one verdict for the whole screen would be a lie — these words must not be here
    expect(html).not.toContain('Мерить не на чем');
  });

  it('🔴 «обе» — вот там приговор общий, и он назван', () => {
    const html = render(fewPooled);
    expect(html).toContain('Мерить не на чем');
    expect(html).toContain('одна горстка');
  });
});

describe('🔴 два p95 живут под РАЗНЫМИ именами', () => {
  it('оба числа на экране, каждое своим и подписью, чем отличаются', () => {
    const html = render(full);
    expect(html).toContain('p95 ср.по репликациям=' + fmtMetric(full.leadP95, 1));
    expect(html).toContain('p95 объединённой выборки=' + fmtMetric(full.leadDist.p95, 1));
    expect(html).toContain('sandbox-p95-note');
  });

  it('это РАЗНЫЕ величины — иначе разводить их было бы не за чем', () => {
    // if the engine ever starts returning the same value, telling the names apart
    // loses its meaning, and a test must say so, not a person
    expect(full.leadP95).not.toBe(full.leadDist.p95);
  });
});

describe('🔴 «НЕ критерий сдачи» — только когда задача из тренажёра', () => {
  it('с происхождением: SLO назван числом И оговорка про сдачу стоит', () => {
    const html = render(full, { sloP95: 12 });
    expect(html).toContain('при SLO ≤ 12');
    expect(html).toContain(`реплик с p95≤SLO: ${full.sloRepsOk ?? 0}/${full.replications}`);
    expect(html).toContain('НЕ критерий сдачи');
  });

  it('без происхождения: ни SLO, ни оговорки', () => {
    const html = render(full, null);
    expect(html).not.toContain('при SLO ≤');
    expect(html).not.toContain('НЕ критерий сдачи');
  });
});

/**
 * ⚠ THE LIMIT OF THIS FILE — MEASURED, NOT ASSUMED.
 *
 * At first a lock "the wrapper gives the View a LIVE result from the store" stood here.
 * It failed: after a real run (`served = 5571`) the `ResultsTable` markup
 * stays an EMPTY string. The cause is not the wiring — on a server render zustand
 * gives `useSyncExternalStore` the INITIAL state as the server snapshot, and
 * `result` there is always `null`. The same observation is recorded in the header of
 * `distribution-panel.test.ts`; here it is reproduced with a number.
 *
 * Hence the limit: the end-to-end "store → View" hand-over CANNOT be checked this way.
 * What is locked: the wrapper body EXECUTES (a `throw` mutation in it fails) and
 * with an empty store it stays silent rather than drawing an empty table. Everything the
 * user sees with numbers is locked above — by a direct render of `ResultsView`.
 */
describe('проводка стор → View: что этим приёмом проверяемо', () => {
  it('обёртка молчит, пока результата нет (а не падает и не рисует пустую таблицу)', () => {
    S().reset();
    useSandboxStore.setState({ result: null });
    expect(renderToStaticMarkup(createElement(ResultsTable))).toBe('');
  });

  it('🔴 замер границы: даже после настоящего прогона серверный снимок — начальный', async () => {
    const r = await runFull();
    expect(r.perStation[0].served).toBeGreaterThan(STATION_TAIL_MIN); // the run is real
    // and still the wrapper is empty — so the numbers are locked by a direct render of the View,
    // not through it; if this ever changes, the test must fail and
    // force the caveat to be removed
    expect(renderToStaticMarkup(createElement(ResultsTable))).toBe('');
  }, 120_000);
});
