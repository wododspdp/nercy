/**
 * Ф52 п.1: ПРОВОДКА ТАБЛИЦЫ РЕЗУЛЬТАТА.
 *
 * ЗАМЕР БАЗЫ (перед этим файлом): `throw new Error('МУТАНТ')` вставлен в тела
 * шести панелей, прогнан ВЕСЬ набор — 158 файлов / 3325 тестов. Упал ровно один
 * файл: `ExperimentPanel` (он заперт `experiment-journal-store.test.ts`).
 * `ResultsView` мутанта ПЕРЕЖИЛ: компонент не исполнялся ничем.
 *
 * Это третий круг одной и той же ошибки. Ф51 чинила ЭКРАННЫЕ дефекты — «колонка
 * обслужено пуста», «пометка ⚠ мало не рисуется никогда», «признак scarce не
 * печатается» — а замок каждый раз ставился на слой ПОД экраном: на чистую
 * функцию, которую панель может и не позвать. Разметку вынесли в чистую
 * `ResultsView`, но запереть её рендером не успели.
 *
 * Все числа здесь — из НАСТОЯЩИХ прогонов стора, а не литералы: подделка
 * проверяла бы подделку. Сцену скудости берём ту же, на которой ревью Ф51
 * поймало «✅ готов по нулю наблюдений» (λ мало, окно короткое).
 *
 * JSX не пишется намеренно: раннер собирает только `*.test.ts`
 * (`vitest.config.ts`), файл с `.tsx` не запустился бы вовсе — «пруф»
 * существовал бы, ни разу не исполнившись.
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

/** Число в ЯЧЕЙКЕ, а не где-то в тексте: `>5571<`. */
function cell(value: string): RegExp {
  return new RegExp(`>${value.replace(/[.\\+*?[^\]$(){}=!<>|:#-]/g, '\\$&')}<`);
}

/** Прогон дефолтной сети — наблюдений много. */
async function runFull(): Promise<SandboxRunResult> {
  S().reset();
  useSandboxStore.setState({
    warmup: SANDBOX_DEFAULTS.warmup, horizon: SANDBOX_DEFAULTS.horizon, result: null,
  });
  await S().run();
  return S().result!;
}

/** Прогон, в котором мерить почти не на чем (сцена ревью HIGH-4). */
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
    // не «какое-то число», а ровно то, что вернул движок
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
    // один приговор всему экрану был бы ложью — этих слов тут быть не должно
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
    // если движок вдруг начнёт возвращать одно и то же, различение имён
    // потеряет смысл и об этом надо узнать от теста, а не от человека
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
 * ⚠ ГРАНИЦА ЭТОГО ФАЙЛА, ЗАМЕРЕННАЯ, А НЕ ПРЕДПОЛОЖЕННАЯ.
 *
 * Сначала здесь стоял замок «обёртка отдаёт View ЖИВОЙ результат из стора».
 * Он упал: после настоящего прогона (`served = 5571`) разметка `ResultsTable`
 * остаётся ПУСТОЙ строкой. Причина не в проводке — zustand на серверном рендере
 * отдаёт `useSyncExternalStore` НАЧАЛЬНОЕ состояние как серверный снимок, и
 * `result` там `null` всегда. То же наблюдение записано в шапке
 * `distribution-panel.test.ts`; здесь оно воспроизведено числом.
 *
 * Отсюда предел: сквозную передачу «стор → View» этим приёмом проверить НЕЛЬЗЯ.
 * Заперт факт, что тело обёртки ИСПОЛНЯЕТСЯ (мутация `throw` в нём падает) и
 * что при пустом сторе она молчит, а не рисует пустую таблицу. Всё, что видно
 * пользователю с числами, заперто выше — прямым рендером `ResultsView`.
 */
describe('проводка стор → View: что этим приёмом проверяемо', () => {
  it('обёртка молчит, пока результата нет (а не падает и не рисует пустую таблицу)', () => {
    S().reset();
    useSandboxStore.setState({ result: null });
    expect(renderToStaticMarkup(createElement(ResultsTable))).toBe('');
  });

  it('🔴 замер границы: даже после настоящего прогона серверный снимок — начальный', async () => {
    const r = await runFull();
    expect(r.perStation[0].served).toBeGreaterThan(STATION_TAIL_MIN); // прогон настоящий
    // и всё же обёртка пуста — поэтому числа заперты прямым рендером View,
    // а не через неё; если это когда-нибудь изменится, тест обязан упасть и
    // заставить снять оговорку
    expect(renderToStaticMarkup(createElement(ResultsTable))).toBe('');
  }, 120_000);
});
