/**
 * ПОЛОСА ИТОГОВ У КНОПКИ «▶ ПРОГОН» — ЗАМКИ НА ЭКРАН.
 *
 * ДВА ЗАМЕРЕННЫХ ДЕФЕКТА, которые она закрывает (CDP, окно 1536×914, дефолтная
 * сеть, 2026-08-11):
 *
 *  1. У кнопки печаталось `lead p95=15.5` — БЕЗ ИМЕНИ. Это `mean(reps.p95)`, а
 *     вердикт SLO и доля за порогом считаются по ОБЪЕДИНЁННОЙ выборке, и в том
 *     же прогоне она даёт 15.8. Тот же дефект «два p95 под одним именем» проект
 *     уже чинил ВНУТРИ панели «Результат» — у кнопки он остался жив.
 *  2. Первое число прогона лежало на 744 px ниже верха правой колонки при
 *     сгибе 693 px: чтобы увидеть итог, надо было прокрутить.
 *
 * ЧИСЛА ЗДЕСЬ — ИЗ НАСТОЯЩИХ ПРОГОНОВ СТОРА, а не литералы: подделка проверяла
 * бы подделку. Видимость проверяется `visibleText` (разметка без содержимого
 * `<details>` и без атрибутов): `toContain` по полной разметке к разнице слеп.
 *
 * JSX не пишется намеренно — раннер собирает только `*.test.ts`.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { visibleText } from './Why.js';
import { RunSummaryView, RunSummaryBar } from './SandboxPanel.js';
import {
  useSandboxStore, SANDBOX_DEFAULTS, MIN_OBSERVATIONS, type SandboxRunResult,
} from '../sandbox-store.js';
import { fmtMetric } from '../logic/sandbox.js';
import { sloVerdict } from '../logic/dist-view.js';

const S = (): ReturnType<typeof useSandboxStore.getState> => useSandboxStore.getState();

/**
 * Пробелы схлопываются: `visibleText` вставляет пробел на КАЖДОЙ границе тега, а
 * подпись и число живут в соседних элементах (подпись приглушена, число жирное).
 * Без этого «имя вплотную к своему числу» проверить нечем — а именно связка
 * «имя ↔ число» тут и есть предмет замка.
 */
const tight = (s: string): string => s.replace(/\s+/g, ' ');

function render(
  result: SandboxRunResult,
  origin: { sloP95: number } | null = null,
  threshold: number | null = null,
): string {
  return renderToStaticMarkup(createElement(RunSummaryView, { result, origin, threshold }));
}

let full: SandboxRunResult;
let fullMessage: string;
/** тот же прогон с заданным порогом: раскладка по SLO считается ПО ПОРОГУ */
let sloOk: SandboxRunResult;
let sloBad: SandboxRunResult;
let thrOk: number;
let thrBad: number;
let scarce: SandboxRunResult;

beforeAll(async () => {
  S().reset();
  useSandboxStore.setState({
    warmup: SANDBOX_DEFAULTS.warmup, horizon: SANDBOX_DEFAULTS.horizon, result: null,
  });
  await S().run();
  full = S().result!;
  fullMessage = S().message;

  /* Порог не выдуман: он взят ОТ СВОЕГО ЗАМЕРА — это p95 ЭТОГО ЖЕ прогона.
     Ровно на нём и живёт случай «по границе уложились, а за порогом стоят
     5 % клиентов»: граница включительна, значит `p95Ok`, а `over` при этом
     заведомо не ноль. Так замок покрывает и плашку «ВЫВОДЫ РАЗНЫЕ». */
  thrOk = full.leadDist.p95;
  S().setSloThreshold(thrOk);
  sloOk = S().result!;
  thrBad = Math.max(0.1, Math.floor(full.leadDist.p95 / 2));
  S().setSloThreshold(thrBad);
  sloBad = S().result!;
  S().setSloThreshold(undefined);

  S().reset();
  S().setSource({ lambda: 0.01 });
  S().setRunWindow(0, 100);
  await S().run();
  scarce = S().result!;
}, 180_000);

describe('сцена замера настоящая', () => {
  it('прогон реальный, скудости нет, и два p95 РАЗОШЛИСЬ', () => {
    expect(full.scarce).toBeNull();
    expect(full.throughput).toBeGreaterThan(0);
    // если бы числа совпадали, разводить их именами было бы не за чем —
    // и весь этот файл проверял бы пустоту
    expect(fmtMetric(full.leadP95, 1)).not.toBe(fmtMetric(full.leadDist.p95, 1));
  });

  it('скудная сцена действительно скудна', () => {
    expect(scarce.scarce).not.toBeNull();
    expect(scarce.scarce!.perReplication).toBeLessThan(MIN_OBSERVATIONS);
  });
});

describe('🔴 дефект 1: у кнопки было БЕЗЫМЯННОЕ p95, и не то, по которому судят', () => {
  it('ОБА p95 на виду, каждое со своим ИМЕНЕМ и своим числом из прогона', () => {
    const vis = tight(visibleText(render(full)));
    expect(vis).toContain('p95 ср.по репликациям= ' + fmtMetric(full.leadP95, 1));
    expect(vis).toContain('p95 объединённой выборки= ' + fmtMetric(full.leadDist.p95, 1));
  });

  it('🔴 сказано, ПО КАКОМУ из них выносится вердикт SLO', () => {
    // без этой строки два имени рядом — это просто два числа, и выбирать между
    // ними человек будет наугад; ровно за этим их и разводили
    expect(visibleText(render(full))).toContain('вердикт SLO по нему');
  });

  it('🔴 статус-строка стора БОЛЬШЕ не печатает безымянное p95', () => {
    expect(fullMessage).toContain('✅ Прогон готов');
    // именно эта подстрока и была дефектом: «p95=» без имени величины
    expect(fullMessage).not.toMatch(/p95\s*=/);
    expect(fullMessage).not.toContain('lead p95');
  });
});

describe('🔴 дефект 2: ключевые числа прогона — в полосе, а не за прокруткой', () => {
  it('поток и потери названы и стоят числами ИЗ ПРОГОНА', () => {
    const vis = tight(visibleText(render(full)));
    expect(vis).toContain('поток TH= ' + fmtMetric(full.throughput, 3));
    expect(vis).toContain('потери= ' + fmtMetric(full.dropped, 1));
    expect(vis).toContain('на реплику'); // знаменатель потерь назван
  });

  it('🔴 В ПОЛОСЕ НЕТ НИ ОДНОГО СВЁРНУТОГО БЛОКА: сворачивать здесь нечего', () => {
    // граница проекта: прятать можно объяснение, а в полосе одни числа и
    // вердикты. Появится `<details>` — значит под клик уехал факт.
    const html = render(full, { sloP95: 12 }, 12);
    expect(html).not.toContain('<details');
    // и видимый текст совпадает с полным по составу фактов
    expect(visibleText(html)).toContain('p95 объединённой выборки=');
  });

  it('обёртка молчит, пока прогона не было (а не рисует пустую полосу)', () => {
    S().reset();
    useSandboxStore.setState({ result: null });
    expect(renderToStaticMarkup(createElement(RunSummaryBar))).toBe('');
  });
});

describe('🔴 «мерить не на чем» — в полосе, ПЕРВЫМ и со знаменателями', () => {
  it('на честном прогоне плашки НЕТ (иначе предупреждение станет фоном)', () => {
    expect(render(full)).not.toContain('bar-scarce');
  });

  it('🔴 на скудном — есть, и несёт ЧИСЛА замера, а не слово «мало»', () => {
    const vis = visibleText(render(scarce));
    const s = scarce.scarce!;
    expect(vis).toContain('Мерить не на чем');
    expect(vis).toContain(`${s.observed} заявок на ${scarce.replications} реплик`);
    expect(vis).toContain(`${s.perReplication.toFixed(1)} на реплику`);
    expect(vis).toContain(`порог ${s.threshold}`);
  });

  it('🔴 приговор не шире, чем есть: знаменатели у средних и у формы РАЗНЫЕ', () => {
    const vis = visibleText(render(scarce));
    expect(scarce.scarce!.affects).toBe('per-replication');
    expect(vis).toContain('про средние ПО РЕПЛИКАМ');
    expect(vis).not.toContain('и по объединённой выборке');
  });

  it('плашка стоит ПЕРЕД числами, а не после них', () => {
    const vis = visibleText(render(scarce));
    expect(vis.indexOf('Мерить не на чем')).toBeLessThan(vis.indexOf('поток TH='));
  });
});

describe('🔴 вердикт SLO и его знаменатели — на виду', () => {
  it('порог задан: вердикт, доля за порогом и ОБА знаменателя доли', () => {
    const v = sloVerdict(sloOk.leadDist, thrOk);
    expect(v, 'порога нет в раскладке прогона — сцена не про то').not.toBeNull();
    expect(v!.p95Ok, 'сцена должна быть «уложились», иначе замок не про эту ветку').toBe(true);
    const vis = tight(visibleText(render(sloOk, null, thrOk)));
    expect(vis).toContain('p95 ≤ SLO ' + fmtMetric(thrOk, 3));
    expect(vis).toContain(`(${v!.over} из ${v!.completed} дошедших)`);
    expect(vis).toContain((v!.overShare * 100).toFixed(2) + '%');
  });

  it('🔴 «ВЫВОДЫ РАЗНЫЕ» не молчит: по границе уложились, а за порогом — люди', () => {
    const v = sloVerdict(sloOk.leadDist, thrOk)!;
    expect(v.disagree, 'сцена обязана быть спорной, иначе замок пуст').toBe(true);
    expect(visibleText(render(sloOk, null, thrOk))).toContain('ВЫВОДЫ РАЗНЫЕ');
  });

  it('на бесспорной сцене плашки «ВЫВОДЫ РАЗНЫЕ» НЕТ', () => {
    expect(sloVerdict(sloBad.leadDist, thrBad)!.disagree).toBe(false);
    expect(render(sloBad, null, thrBad)).not.toContain('bar-disagree');
  });

  it('🔴 порога НЕТ — это не ноль, и полоса говорит об этом словами', () => {
    const vis = visibleText(render(full, null, null));
    expect(vis).toContain('порог SLO не задан');
    expect(vis).toContain('это не ноль');
  });

  it('вердикт краснеет, когда p95 ВЫШЕ порога (а не всегда зелёный)', () => {
    const v = sloVerdict(sloBad.leadDist, thrBad);
    expect(v!.p95Ok, 'сцена должна быть «не уложились»').toBe(false);
    const vis = visibleText(render(sloBad, null, thrBad));
    expect(vis).toContain('p95 ВЫШЕ SLO');
    expect(vis).not.toContain('p95 ≤ SLO');
  });

  it('задача-источник: SLO и знаменатель «реплик из R» названы', () => {
    const vis = visibleText(render(full, { sloP95: 12 }, null));
    expect(vis).toContain('SLO ≤ 12');
    expect(vis).toContain(`${full.sloRepsOk ?? 0}/${full.replications}`);
  });

  it('без задачи-источника этой строки нет', () => {
    expect(render(full, null, null)).not.toContain('bar-origin');
  });
});
