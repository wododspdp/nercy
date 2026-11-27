/**
 * Ф52 п.1 — ПРОВОДКА ПАНЕЛИ «Сравнение сценариев».
 *
 * Замер, с которого начата фаза: `throw new Error('МУТАНТ')` вставили в тела
 * ШЕСТИ панелей и прогнали весь набор (158 файлов / 3325 тестов) — упала ровно
 * одна. `ScenarioCompare` мутанта ПЕРЕЖИЛ: компонент не исполнялся ни одним
 * тестом. Модуль `logic/scenarios.ts` заперт плотно, но то, что панель зовёт его
 * и печатает ЕГО числа под ПРАВИЛЬНОЙ подписью, не проверялось ничем.
 *
 * Здесь рендерится чистая `ScenarioCompareView` (`renderToStaticMarkup`,
 * окружение `node`) — тот же приём, что у `WarmupDiagnosisView` и
 * `DistributionView`; и отдельно рендерится САМА панель — иначе `throw` в её
 * теле снова пережил бы набор.
 *
 * JSX тут не пишется намеренно: раннер собирает только `*.test.ts`
 * (`vitest.config.ts`), и файл с `.tsx` просто не запустился бы — «пруф»
 * существовал бы, ни разу не исполнившись.
 *
 * Данные — из НАСТОЯЩИХ `scenarioReport` / `multiMetricReport` на настоящем
 * окне панели: подделка проверяла бы подделку.
 *
 * ⚠ ЧТО ЗДЕСЬ НЕ ЗАПЕРТО (мутационный прогон: killed 69 / survived 2 / SKIPPED 0).
 * Обе выжившие мутации — в ОБРАБОТЧИКАХ проводки (`slots={slots}` → `[]`,
 * `onClear` без `setMulti(null)`). Окружение тестов — `node`, DOM нет, нажать
 * кнопку нечем, а на статическом рендере начальное состояние панели пустое, и
 * обе мутации в нём эквивалентны честному коду. Последствие второй закрыто НА
 * ЭКРАНЕ: отчёт по снимкам, которых больше нет, чисел не показывает вовсе
 * (`reportIsOrphan`, тест ниже) — так что даже с выжившей мутацией устаревшая
 * таблица на экран не попадёт.
 */
import { describe, it, expect } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ScenarioCompare, ScenarioCompareView } from './ScenarioCompare.js';
import { visibleMarkup } from './Why.js';
import { SANDBOX_SINK, type SandboxNet } from '../logic/sandbox.js';
import {
  scenarioReport, multiMetricReport, scenarioMetric,
  type ScenarioReport, type MultiMetricReport, type ScenarioMetricId, type ScenarioSpec,
} from '../logic/scenarios.js';
import { SCENARIO_RUN } from '../logic/scenario-screen.js';
import { SANDBOX_DEFAULTS } from '../sandbox-store.js';

/* ═══════════════ сцены и настоящие отчёты ═══════════════ */

const tandem = (m1: number, servers: number): SandboxNet => ({
  source: { lambda: 0.8, cv: 1 },
  stations: [
    { id: 'S1', serviceMean: m1, serviceCv: 1, servers, out: [{ to: 'S2', prob: 1 }] },
    { id: 'S2', serviceMean: 0.6, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] },
  ],
});

const SEED = 42;
const R = 3;

/**
 * Набор с ГАРАНТИРОВАННЫМ составом вердиктов:
 *  • `twin` — та же сеть, что база: на общих случайных числах разность ровно
 *    ноль на каждой репликации → «различить нельзя», и бюджет «разницы нет»;
 *  • `faster` — S1 вдвое быстрее → крупный сдвиг.
 * Один сценарий не доказал бы, что панель различает случаи (проект уже платил
 * за «одна сцена скрывает везение»).
 */
const SPECS: ScenarioSpec[] = [
  { id: 'base', label: 'как есть', net: tandem(0.9, 1), baseline: true },
  { id: 'twin', label: 'копия базы', net: tandem(0.9, 1) },
  { id: 'faster', label: 'S1 быстрее', net: tandem(0.45, 1) },
];

const report: ScenarioReport = scenarioReport(SPECS, {
  seed: SEED, R, ...SCENARIO_RUN, metric: 'leadP95',
});
const multi: MultiMetricReport = multiMetricReport(SPECS, {
  seed: SEED, R, ...SCENARIO_RUN, metric: 'leadP95',
});

const SLOTS = SPECS.map((s) => ({ id: s.id, label: s.label }));
const CURRENT = { warmup: SANDBOX_DEFAULTS.warmup, horizon: SANDBOX_DEFAULTS.horizon };

function view(patch: Partial<Parameters<typeof ScenarioCompareView>[0]> = {}): string {
  return renderToStaticMarkup(createElement(ScenarioCompareView, {
    own: SCENARIO_RUN,
    current: CURRENT,
    currentSeed: SEED,
    slots: SLOTS,
    metric: 'leadP95' as ScenarioMetricId,
    busy: false,
    err: null,
    report,
    multi: null,
    onAdd: () => undefined,
    onClear: () => undefined,
    onMetric: () => undefined,
    onRun: () => undefined,
    onRunAll: () => undefined,
    ...patch,
  }));
}

/** ВИДИМАЯ часть: `<details>` под «ⓘ» не считается показанным (см. `Why.tsx`). */
const seen = (html: string): string => visibleMarkup(html);

/* ═══════════════ сцена не вырождена ═══════════════ */

describe('сцена: набор реально содержит и «ноль разницы», и крупный сдвиг', () => {
  it('копия базы даёт разность ровно ноль, ускоренная — нет', () => {
    const twin = report.rows.find((r) => r.id === 'twin')!;
    const faster = report.rows.find((r) => r.id === 'faster')!;
    expect(twin.diff).toBe(0);
    expect(twin.verdict).toBe('indistinguishable');
    expect(Math.abs(faster.diff)).toBeGreaterThan(0.5);
    expect(faster.verdict).toBe('better');
  });
});

/* ═══════════════ 1. строка своего окна ═══════════════ */

describe('🔴 Ф52 п.1: панель называет ЧИСЛАМИ оба окна, а не только своё', () => {
  it('своё окно и окно Конструктора стоят рядом, и сказано, что они разные', () => {
    const html = seen(view());
    expect(html).toContain('Окно этой панели СВОЁ: прогрев 2000, горизонт 22000');
    expect(html).toContain('В Конструкторе сейчас прогрев 1000, горизонт 8000');
    expect(html).toContain('окна РАЗНЫЕ');
    expect(html).toContain('несравнимы');
  });

  it('когда окна совпали — сказано именно это, а не «разные»', () => {
    const html = seen(view({ current: { ...SCENARIO_RUN } }));
    expect(html).toContain('Окно — как у прогона схемы: прогрев 2000, горизонт 22000');
    expect(html).not.toContain('окна РАЗНЫЕ');
  });

  it('строка окна ВИДИМА, а не спрятана под «ⓘ»', () => {
    // ⚠ `toContain` по полной разметке не отличил бы «на виду» от «за кликом»
    expect(seen(view())).toContain('sc-window');
    expect(view()).toContain('почему числа совпадают со «Сводкой»'); // объяснение — да, под ⓘ
    expect(seen(view())).not.toContain('почему числа совпадают со «Сводкой»');
  });
});

/* ═══════════════ 2. подпись отчёта — из ОТЧЁТА ═══════════════ */

describe('🔴 Ф52 п.1: под числами стоят условия, на которых они посчитаны', () => {
  it('сид, окно и R берутся из отчёта, а не из живого стора', () => {
    const html = seen(view());
    expect(html).toContain(`R=${R}, сид ${SEED}`);
    expect(html).toContain('окно: прогрев 2000, горизонт 22000');
  });

  it('🔴 смена сида после счёта объявляется ВСЛУХ, а числа остаются со своим сидом', () => {
    // прежде панель печатала `сид {seed}` ЖИВЬЁМ из стора: `setSeed` локальный
    // отчёт панели не трогает, и под живой подписью стояли чужие числа
    const html = seen(view({ currentSeed: 777 }));
    expect(html).toContain('сид 42'); // подпись отчёта — сид ОТЧЁТА
    expect(html).toContain('sc-drift');
    expect(html).toContain('Отчёт посчитан на сиде 42, а в прогоне сейчас сид 777');
    expect(html).toContain('пересчитай');
  });

  it('при совпавшем сиде предупреждения НЕТ (крик по любому поводу перестают читать)', () => {
    expect(seen(view())).not.toContain('sc-drift');
  });

  it('🔴 отчёт, посчитанный на ДРУГОМ окне, помечен — а подпись остаётся своей', () => {
    const html = seen(view({ own: { warmup: 1_000, horizon: 8_000 }, multi }));
    expect(html).toContain('Отчёт посчитан на ДРУГОМ окне (прогрев 2000, горизонт 22000)');
    expect(html).toContain('а в прогоне сейчас прогрев 1000, горизонт 8000');
    // числа отчёта подписаны ОКНОМ ОТЧЁТА, а не окном панели
    expect(html).toContain('R=3, сид 42, окно: прогрев 2000, горизонт 22000');
    expect(html).toContain(`R=${multi.R} · сид ${SEED} · окно: прогрев 2000, горизонт 22000`);
  });

  it('🔴 отчёт по снятым и УДАЛЁННЫМ снимкам помечен И ЧИСЕЛ НЕ ПОКАЗЫВАЕТ', () => {
    // прежде «очистить» сносило снимки, а отчёт «по всем метрикам» оставляло:
    // таблица сравнивала сценарии, которых на экране больше нет
    const html = seen(view({ slots: [], multi }));
    expect(html).toContain('Отчёт посчитан по ДРУГОМУ набору снимков: сравнивалось 3, на экране 0');
    expect(html).toContain('3 из сравнённых удалено');
    expect(html).not.toContain('sc-head');
    expect(html).not.toContain('sc-multi-head');
    expect(html).not.toContain('база отсчёта');
    expect(html).not.toContain(multi.headline);
    for (const r of report.rows) expect(html).not.toContain(r.mean.toFixed(4));
  });

  it('🔴 снимок, снятый ПОСЛЕ счёта, тоже расхождение', () => {
    const html = seen(view({ slots: [...SLOTS, { id: 'new', label: 'вариант 3' }] }));
    expect(html).toContain('1 снято после счёта');
  });

  it('🔴 подпись метрики — из отчёта, а не из живого селектора', () => {
    const html = view({ metric: 'throughput' as ScenarioMetricId });
    expect(html).toContain('<b>p95 времени прохода</b>');
    expect(html).not.toContain('<b>поток на выходе</b>');
  });
});

/* ═══════════════ 3. знаменатель ═══════════════ */

describe('🔴 Ф52 п.1: знаменатель метрики ВИДЕН, а не подразумевается', () => {
  it('таблица по одной метрике называет свой знаменатель', () => {
    const html = seen(view());
    expect(html).toContain('знаменатель: ');
    expect(html).toContain(scenarioMetric('leadP95').denominator);
    expect(html).toContain('застрявшие в знаменатель не входят');
  });

  it('и он меняется вместе с метрикой отчёта', () => {
    const rep = scenarioReport(SPECS, { seed: SEED, R, ...SCENARIO_RUN, metric: 'lossShare' });
    const html = seen(view({ report: rep }));
    // Б-2: знаменатель тот же (вошедшие), числитель назван полностью — с ушедшими, не дождавшись
    expect(html).toContain('от ВОШЕДШИХ заявок за окно: не приняты + погибли в DLQ + ушли, не дождавшись');
    expect(html).toContain(scenarioMetric('lossShare').denominator);
    expect(html).not.toContain('застрявшие в знаменатель не входят');
  });
});

/* ═══════════════ 4. числа и вердикты таблицы ═══════════════ */

describe('таблица печатает числа ИЗ отчёта, а не свои', () => {
  const html = seen(view());

  it('среднее каждого сценария — на экране', () => {
    for (const r of report.rows) expect(html).toContain(r.mean.toFixed(4));
  });

  it('разница и интервал — только у небазовых строк, у базы прочерк', () => {
    const faster = report.rows.find((r) => r.id === 'faster')!;
    expect(html).toContain(faster.diff.toFixed(4));
    expect(html).toContain(`${faster.ciLo.toFixed(3)} … ${faster.ciHi.toFixed(3)}`);
    expect(html).toContain('база отсчёта');
    // у базы обе ячейки разности — прочерк: «0.0000» рядом с ней прочиталось бы
    // как измеренная нулевая разница
    expect(html).toMatch(/<td>как есть<\/td><td class="n">[\d.]+<\/td><td class="n">—<\/td><td class="n">—<\/td>/);
  });

  it('вердикты названы СЛОВАМИ обоих видов и покрашены по смыслу', () => {
    // слово, а не только цвет — но и цвет обязан соответствовать слову
    expect(html).toContain('<td class="t-good">лучше базы');
    expect(html).toContain('<td class="t-warn">различить нельзя');
  });

  it('🔴 «сколько ещё репликаций» не превращается в «нужно R≈Infinity»', () => {
    // разность ровно ноль лечится НЕ репликациями; дословный Infinity читается
    // как «нужно очень много», то есть ровно наоборот
    expect(report.rows.find((r) => r.id === 'twin')!.replicationsNeeded).toBe(Infinity);
    expect(html).not.toContain('Infinity');
    expect(html).toContain('различать нечего ни при каком R');
  });

  it('а когда бюджет не посчитан — хвоста нет вовсе, а не «нужно R≈null»', () => {
    const broken: ScenarioReport = {
      ...report,
      rows: report.rows.map((r) => (r.id === 'twin' ? { ...r, replicationsNeeded: null } : r)),
    };
    const h = seen(view({ report: broken }));
    expect(h).toContain('<td class="t-warn">различить нельзя</td>');
    expect(h).not.toContain('null');
  });

  it('а конечный бюджет печатается числом', () => {
    const rep = scenarioReport(SPECS, { seed: 7, R: 2, ...SCENARIO_RUN, metric: 'wip' });
    const need = rep.rows.find((r) => r.verdict === 'indistinguishable' && Number.isFinite(r.replicationsNeeded ?? NaN));
    expect(need).toBeTruthy();
    expect(seen(view({ report: rep }))).toContain(`нужно R≈${need!.replicationsNeeded}`);
  });

  it('потери — доля В ПРОЦЕНТАХ у каждой строки, и заметные потери подсвечены', () => {
    for (const r of report.rows) expect(html).toContain(`${(r.lossShare * 100).toFixed(1)}%`);
    // ⚠ на сцене без потерь «доля» и «проценты» неразличимы (0.0% и там и там) —
    // мутация «печатать долю вместо процентов» пережила бы замок
    const lossy: ScenarioReport = {
      ...report,
      rows: report.rows.map((r) => (r.id === 'faster' ? { ...r, lossShare: 0.0731 } : r)),
    };
    const h = seen(view({ report: lossy }));
    expect(h).toContain('<td class="n t-warn">7.3%</td>');
    expect(h).not.toContain('0.1%'); // это была бы доля, а не процент
  });

  it('«не измерено» вместо NaN в ячейке среднего', () => {
    const broken: ScenarioReport = {
      ...report,
      rows: report.rows.map((r) => (r.id === 'twin' ? { ...r, mean: NaN } : r)),
    };
    const h = seen(view({ report: broken }));
    expect(h).toContain('не измерено');
    expect(h).not.toContain('NaN');
  });

  it('направление метрики названо словами, а не подразумевается', () => {
    expect(html).toContain('(меньше — лучше)');
    const rep = scenarioReport(SPECS, { seed: SEED, R, ...SCENARIO_RUN, metric: 'throughput' });
    expect(seen(view({ report: rep }))).toContain('(больше — лучше)');
  });

  it('вердикт ранжирования и цена множественности — на экране числами', () => {
    expect(html).toContain(report.ranking.verdict);
    expect(html).toContain(report.ranking.strictOrder ? '✅' : '⚠');
    expect(report.ranking.strictOrder).toBe(false); // сцена реально без строгого порядка
    const m = report.comparison.multiplicity!;
    expect(html).toContain(`сравнений: ${m.comparisons}`);
    // ОБА порога: без поправки и с ней — иначе цена поправки не видна
    expect(html).toContain(`${m.criticalPlain.toFixed(3)} → <b>${m.criticalAdjusted.toFixed(3)}</b>`);
    expect(html).toContain(`(×${m.thresholdFactor.toFixed(3)})`);
    expect(html).toContain(`${(m.fwerUncorrected * 100).toFixed(1)}%`);
  });

  it('колонка значения названа МЕТРИКОЙ, а не «значением»', () => {
    expect(html).toContain('<th class="n">p95 времени прохода</th>');
  });

  it('предупреждения отчёта доезжают до экрана дословно', () => {
    const warned: ScenarioReport = {
      ...report,
      warnings: [{ scenarioId: 'faster', text: 'выигрыш по времени куплен потерей потока' }],
    };
    expect(seen(view({ report: warned }))).toContain('⚠ выигрыш по времени куплен потерей потока');
  });

  it('синхронность CRN названа для каждой пары', () => {
    expect(report.crnSync.length).toBeGreaterThan(0);
    for (const c of report.crnSync) expect(html).toContain(`${c.bId.slice(0, 6)} — ${c.strength}`);
  });
});

/* ═══════════════ 5. отчёт по ВСЕМ метрикам ═══════════════ */

describe('отчёт по всем метрикам: вердикт, знаменатели и бюджет', () => {
  const html = seen(view({ report: null, multi }));

  it('вывод словами и условия прогона — из отчёта', () => {
    expect(html).toContain(multi.headline);
    expect(html).toContain(`база: <b>${multi.baselineLabel}</b>`);
    expect(html).toContain(`R=${multi.R} · сид ${SEED}`);
    expect(html).toContain('окно: прогрев 2000, горизонт 22000');
  });

  it('каждая из пяти метрик — со своим Δ, вердиктом и текстом со знаменателем', () => {
    expect(multi.verdicts.length).toBe(2 * 5);
    for (const v of multi.verdicts) {
      expect(html).toContain(v.metricLabel);
      expect(html).toContain(`, ${v.unit}</span>`); // единица рядом с именем метрики
      expect(html).toContain(v.text);
      expect(v.text).toContain('знаменатель: ');
      /*
       * ⚠ Δ и полуширина проверяются В ЯЧЕЙКЕ. Голый `toContain('−2.5302 ± 0.5558')`
       * зеленел и с мутацией «всегда плюс», и с подменой полуширины на SE: ровно
       * та же строка стоит в тексте вердикта абзацем ниже, и совпадение ловилось
       * ТАМ. Замер: обе мутации пережили набор, пока в шаблоне не было <td>.
       */
      const sign = v.diff >= 0 ? '+' : '−';
      expect(html).toContain(`<td class="n">${sign}${Math.abs(v.diff).toFixed(4)} ± ${v.half.toFixed(4)}</td>`);
    }
  });

  it('каждый вариант подписан своим именем, а вывод — иконкой по смыслу', () => {
    expect(html).toContain('<b>S1 быстрее</b> против базы');
    expect(html).toContain('<b>копия базы</b> против базы');
    expect(html).toContain(multi.multiplicity.findings > 0 ? '✅' : '⚠');
    expect(multi.multiplicity.findings).toBeGreaterThan(0); // сцена реально с находками
    expect(html).toContain(`${multi.multiplicity.criticalAdjusted.toFixed(3)}·SE парных разностей`);
  });

  it('бюджет репликаций различает «разницы нет» и «хватило»', () => {
    const zero = multi.verdicts.find((v) => v.bId === 'twin')!;
    expect(zero.diff).toBe(0);
    expect(html).toContain('разницы нет');
    expect(html).toContain('хватило ≈');
  });

  it('вердикт каждой строки назван словом и покрашен по смыслу', () => {
    expect(html).toContain('<td class="t-good">лучше значимо</td>');
    expect(html).toContain('<td class="t-warn">различить нельзя</td>');
    expect(multi.verdicts.some((v) => v.verdict === 'better')).toBe(true);
    expect(multi.verdicts.some((v) => v.verdict === 'indistinguishable')).toBe(true);
  });

  it('несогласие метрик и цена семьи сравнений — на экране', () => {
    expect(html).toContain(multi.multiplicity.note);
    expect(html).toContain(multi.budget.text);
    expect(html).toContain(multi.agreement.text);
  });

  it('непрогнанные сценарии и предупреждения названы, а не пропущены молча', () => {
    const patched: MultiMetricReport = {
      ...multi,
      skipped: [{ id: 'кривой', issues: ['нет стока'] }],
      warnings: [{ scenarioId: 'twin', text: 'сравнение структурное: CRN тут почти не помогает' }],
    };
    const h = seen(view({ report: null, multi: patched }));
    expect(h).toContain('не прогнаны: кривой (нет стока)');
    expect(h).toContain('⚠ сравнение структурное: CRN тут почти не помогает');
  });

  it('🔴 смена сида после счёта помечена и здесь, а подпись держит сид ОТЧЁТА', () => {
    const h = seen(view({ report: null, multi, currentSeed: 999 }));
    expect(h).toContain('Отчёт посчитан на сиде 42, а в прогоне сейчас сид 999');
    expect(h).toContain(`R=${multi.R} · сид ${SEED} · окно`);
    expect(h).not.toContain(`сид 999 · окно`);
  });
});

/* ═══════════════ 6. состояния без отчёта ═══════════════ */

describe('состояния без чисел', () => {
  it('меньше двух снимков — сказано, чего не хватает', () => {
    const html = seen(view({ report: null, slots: [SLOTS[0]!] }));
    expect(html).toContain('нужно хотя бы два');
    expect(html).toContain('disabled'); // кнопка сравнения недоступна
  });

  it('во время счёта кнопки заняты и это написано', () => {
    expect(seen(view({ busy: true }))).toContain('считаю…');
    expect(seen(view({ busy: false }))).toContain('▶ сравнить (3)');
  });

  it('ошибка прогона показывается текстом, а не молчанием', () => {
    expect(seen(view({ report: null, err: 'сеть невалидна' }))).toContain('⛔ сеть невалидна');
  });
});

/* ═══════════════ 7. САМА ПАНЕЛЬ: проводка стор → View ═══════════════ */

describe('🔴 Ф52 п.1: тело панели ИСПОЛНЯЕТСЯ тестом', () => {
  it('панель рендерится и берёт окно прогона ИЗ СТОРА', () => {
    const html = seen(renderToStaticMarkup(createElement(ScenarioCompare)));
    // калькулятор 12.11: окно панели — окно прогона из стора (было своё 2000/22000)
    expect(html).toContain(`Окно — как у прогона схемы: прогрев ${SANDBOX_DEFAULTS.warmup}, горизонт ${SANDBOX_DEFAULTS.horizon}`);
    expect(html).not.toContain('СВОЁ');
    expect(html).toContain('⚖ Сравнение сценариев');
    expect(html).toContain('＋ снять текущую сеть');
  });

  it('панель берёт из стора и сид, и метрику, и состояние кнопок', () => {
    const html = renderToStaticMarkup(createElement(ScenarioCompare));
    expect(html).toContain(`Сид прогона: ${SANDBOX_DEFAULTS.seed}.`);
    expect(html).toContain('<option value="leadP95" selected="">'); // метрика по умолчанию
    expect(html).toContain('▶ сравнить (0)'); // не «считаю…»: счёт не идёт
    expect(html).not.toContain('⛔'); // и ошибки на пустом месте нет
  });

  it('без снимков панель не печатает ни таблицы, ни вердиктов', () => {
    const html = renderToStaticMarkup(createElement(ScenarioCompare));
    expect(html).not.toContain('sc-head');
    expect(html).not.toContain('база отсчёта');
  });
});

describe('UX-аудит 07.11: в Проектировщике абзац «как считается» свёрнут', () => {
  it('compactIntro — абзац внутри свёрнутого «Как считается сравнение»; подписи окна и сида на месте', () => {
    const h = view({ compactIntro: true });
    expect(h).toMatch(/<details class="sc-intro"><summary class="note muted">Как считается сравнение<\/summary><div class="note muted">Снимите текущую сеть/);
    expect(h).toContain('data-testid="sc-window"');
    expect(h).not.toMatch(/<details class="sc-intro" open/);
  });
  it('без compactIntro (Конструктор) — абзац как раньше, на виду', () => {
    expect(view()).not.toContain('sc-intro');
  });
});

/* ═══════════════ Д2: деньги в сравнении ═══════════════ */

describe('Д2: прибыль на экране — деньгами, условности — до чисел', () => {
  const MONEY_SPECS: ScenarioSpec[] = [
    { id: 'base', label: 'как есть', net: tandem(0.9, 1), baseline: true },
    { id: 'pricey', label: 'дороже люди', net: { ...tandem(0.9, 1), stations: tandem(0.9, 1).stations.map((s) => ({ ...s, rate: 3 })) } },
  ];
  const moneyReport = scenarioReport(MONEY_SPECS, { seed: SEED, R, ...SCENARIO_RUN, metric: 'profit' });
  const html = (patch: Partial<Parameters<typeof ScenarioCompareView>[0]> = {}): string => seen(view({
    slots: MONEY_SPECS.map((s) => ({ id: s.id, label: s.label })), metric: 'profit', report: moneyReport, ...patch,
  }));

  it('прибыль в списке метрик и выбрана', () => {
    expect(html()).toMatch(/<option value="profit" selected="">прибыль за окно<\/option>/);
  });

  it('среднее, разница и интервал — в долларах; разница со знаком', () => {
    const h = html();
    const row = h.slice(h.indexOf('<td>дороже люди</td>'));
    expect(row).toMatch(/<td class="n">−?\$[\d\u00a0]+<\/td><td class="n">−\$[\d\u00a0]+<\/td><td class="n">−\$[\d\u00a0]+ … −\$[\d\u00a0]+<\/td>/);
    expect(h).toMatch(/<td class="t-crit">хуже/);
  });

  it('выигрыш — со знаком «+»', () => {
    const cheap: ScenarioSpec[] = [MONEY_SPECS[0]!, { ...MONEY_SPECS[1]!, label: 'дешевле люди', net: { ...tandem(0.9, 1), stations: tandem(0.9, 1).stations.map((s) => ({ ...s, rate: 0.1 })) } }];
    const r = scenarioReport(cheap, { seed: SEED, R, ...SCENARIO_RUN, metric: 'profit' });
    const h = html({ slots: cheap.map((s) => ({ id: s.id, label: s.label })), report: r });
    expect(h.slice(h.indexOf('<td>дешевле люди</td>'))).toMatch(/<td class="n">\+\$[\d\u00a0]+<\/td><td class="n">\+\$[\d\u00a0]+ … \+\$[\d\u00a0]+<\/td>/);
  });

  it('условности денег — видимой строкой ДО вывода', () => {
    const h = html({ money: ['Цены не заданы: учебные'] });
    const at = h.indexOf('data-testid="sc-money-note"');
    expect(at).toBeGreaterThan(-1);
    expect(at).toBeLessThan(h.indexOf('data-testid="sc-headline"'));
    expect(h).toContain('⚠ Цены не заданы: учебные');
  });

  it('контейнер открывается на метрике, которую попросили (Проектировщик — прибыль)', () => {
    const m = renderToStaticMarkup(createElement(ScenarioCompare, { preset: MONEY_SPECS, defaultMetric: 'profit' }));
    expect(m).toMatch(/<option value="profit" selected="">/);
    const d = renderToStaticMarkup(createElement(ScenarioCompare, { preset: MONEY_SPECS }));
    expect(d).toMatch(/<option value="leadP95" selected="">/);
  });
});
