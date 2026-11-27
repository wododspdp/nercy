/**
 * Ф52 п.1 — ПРОВОДКА ПАНЕЛИ «🌪 Откуда неопределённость».
 *
 * ЗАМЕР, С КОТОРОГО ВСЁ НАЧАЛОСЬ. Ревьюер вставил `throw new Error('МУТАНТ')` в
 * тела шести панелей и прогнал ВЕСЬ набор (158 файлов / 3325 тестов): упала
 * ровно одна — `ExperimentPanel`. `SensitivityPanel` мутанта ПЕРЕЖИЛ: компонент
 * не исполнялся ни одним тестом. Числа торнадо, доли дисперсии, вердикты про
 * шум прогона и плашка «отчёт на другом окне» жили в JSX — то есть могли молча
 * разойтись с тем, что посчитал движок, и никто бы не узнал.
 *
 * ЧТО ЗДЕСЬ ЗАПЕРТО:
 *  1. тело `SensitivityPanel` РЕАЛЬНО исполняется (базовая мутация `throw` умирает);
 *  2. чистая `SensitivityView` печатает ИМЕННО те числа и тексты, которые вернули
 *     `planTornado`/`runTornado`/`decomposeVariance`/`splitUncertainty`/
 *     `staleWindowNote` — а не пересчитанные по дороге.
 *
 * ⚠ Вложенные отчёты берутся из НАСТОЯЩИХ функций, а не из литералов: подделка
 * проверяла бы подделку (тот же приём, что в `runlength-panel.test.ts`).
 *
 * ⚠ JSX тут не пишется намеренно: раннер собирает только `apps/*∕src/**∕*.test.ts`
 * (`vitest.config.ts`), и файл с `.tsx` просто не запустился бы — «пруф»
 * существовал бы, ни разу не исполнившись. Поэтому только `createElement`.
 */
import { describe, it, expect, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { SensitivityPanel, SensitivityView } from './SensitivityPanel.js';
import {
  planTornado, runTornado, decomposeVariance, splitUncertainty,
  tornadoCaption, tornadoRowText, divergenceVerdict, uncertaintyVerdict,
  type SensRunCfg, type TornadoReport,
} from '../logic/sensitivity.js';
import { reportStaleNote } from '../logic/sensitivity-view.js';
import { staleWindowNote } from '../logic/window-freshness.js';
import { toNetworkCfg, SANDBOX_SINK, type SandboxNet } from '../logic/sandbox.js';
import { replicate } from '@ops/core';

/**
 * Маленькая сцена с ПРОВЕНАНСОМ, на которой ответы РАСХОДЯТСЯ — иначе панель
 * нечего проверять: весь её смысл в том, что «где долго» и «кто источник
 * разброса» — разные узлы.
 *
 *  • `A` — УЗКОЕ МЕСТО ПО УРОВНЮ: через него идут все заявки при ρ=0.7,
 *    суммарное ожидание на нём больше всех (замер: 8 995 против 4 921).
 *  • `RARE` — ИСТОЧНИК РАЗБРОСА: туда попадает 1 заявка из 100, но сидит долго
 *    (τ=50, cv=2), и он забирает 73 % дисперсии итога при уровне вдвое меньше.
 *  • `B` даёт ОТРИЦАТЕЛЬНУЮ долю (−4.9 %) — узел, который итог стабилизирует.
 *
 * ЗАМЕР УСТОЙЧИВОСТИ (не «повезло с сидом»): на сидах 1, 7, 11, 42, 99 разбор
 * даёт ОДНО И ТО ЖЕ — источник разброса `RARE`, узкое место `A`, три значимых
 * рычага из трёх.
 *
 * Сцена НЕ вырождена и с другой стороны: у `A` конечный буфер (рычаг есть), у
 * `B` и `RARE` буфер ∞ (рычаги заблокированы), а лимит рычагов 3 отрезает
 * измеренный логом `B.tau` — иначе списки «не двигаются» и «учтено не всё»
 * были бы пусты, и их проверки ничего бы не значили.
 */
function scene(): SandboxNet {
  return {
    source: { lambda: 1, cv: 1 },
    stations: [
      {
        id: 'A', label: 'приём',
        serviceMean: 0.7, serviceCv: 1, servers: 1, inputCap: 20,
        out: [{ to: 'RARE', prob: 0.01 }, { to: 'B', prob: 0.99 }],
      },
      {
        id: 'B', label: 'разбор',
        serviceMean: 0.5, serviceCv: 1, servers: 1,
        out: [{ to: SANDBOX_SINK, prob: 1 }],
      },
      {
        id: 'RARE', label: 'редкий и длинный',
        serviceMean: 50, serviceCv: 2, servers: 1,
        out: [{ to: SANDBOX_SINK, prob: 1 }],
      },
    ],
    provenance: {
      kind: 'log-import',
      records: 200,
      window: { from: 0, to: 200 },
      stations: [
        { id: 'A', logNode: 'A', records: 100, serviceMean: { value: 0.7, ci: { lo: 0.55, hi: 0.85 }, n: 100 } },
        { id: 'B', logNode: 'B', records: 100, serviceMean: { value: 0.5, ci: { lo: 0.30, hi: 0.70 }, n: 100 } },
      ],
      assumptions: [],
      diagnoses: [],
    },
  };
}

/** Лимит рычагов 3 — чтобы измеренный `B.tau` был ОТРЕЗАН и попал в «учтено не всё». */
const CFG: SensRunCfg = { seed: 42, R: 4, warmup: 200, horizon: 6_000, metric: 'leadMean', maxParams: 3 };
const NET = scene();
const PLAN = planTornado(NET, CFG);
const REP = runTornado(NET, CFG);
const VD = decomposeVariance(REP.baseReps);
const SPLIT = splitUncertainty(NET, REP);
const WINDOW = { warmup: CFG.warmup, horizon: CFG.horizon };

interface ViewOpts {
  rep?: TornadoReport | null;
  plan?: typeof PLAN;
  staleNote?: string | null;
  vd?: typeof VD | null;
  split?: typeof SPLIT | null;
  busy?: boolean;
  msg?: string;
}

/** Рендер ровно так, как эту View собирает `SensitivityPanel`. */
function view(o: ViewOpts = {}): string {
  const rep = o.rep === undefined ? REP : o.rep;
  return renderToStaticMarkup(createElement(SensitivityView, {
    plan: o.plan ?? PLAN,
    staleNote: o.staleNote ?? null,
    seed: CFG.seed,
    warmup: CFG.warmup,
    horizon: CFG.horizon,
    metric: CFG.metric,
    shiftPct: 10,
    R: CFG.R,
    busy: o.busy ?? false,
    msg: o.msg ?? '',
    rep,
    vd: o.vd === undefined ? VD : o.vd,
    split: o.split === undefined ? SPLIT : o.split,
    onMetric: () => undefined,
    onShiftPct: () => undefined,
    onR: () => undefined,
    onRun: () => undefined,
  }));
}

/**
 * Содержимое ОДНОЙ строки — чтобы число и маркер проверялись В СВОЕЙ строке, а
 * не «где-то на экране»: `toContain` по всей разметке не отличает свою ячейку
 * от соседской.
 */
function row(html: string, testid: string, close = '</tr>'): string {
  const i = html.indexOf(`data-testid="${testid}"`);
  expect(i).toBeGreaterThanOrEqual(0);
  const end = html.indexOf(close, i);
  expect(end).toBeGreaterThan(i);
  return html.slice(i, end);
}

/* ═══════════ 0. сцена состоялась ═══════════ */

describe('сцена замка не вырождена (иначе проверять было бы нечего)', () => {
  it('торнадо построено, лимит что-то отрезал, буферы заблокированы', () => {
    expect(REP.refusal).toBeUndefined();
    expect(REP.entries.length).toBe(3);
    expect(PLAN.dropped.length).toBeGreaterThan(0);
    expect(PLAN.blocked.length).toBeGreaterThan(0);
    expect(VD.note).toBeUndefined();
    expect(VD.shares.length).toBeGreaterThan(2);
    // разделение неопределённости РЕАЛЬНО посчиталось и знает про отсечённое
    expect(SPLIT.counted).toBeGreaterThan(0);
    expect(SPLIT.omitted.length).toBeGreaterThan(0);
  });

  it('🔴 «где долго» и «источник разброса» — РАЗНЫЕ узлы (иначе маркеры не различить)', () => {
    expect(VD.bottleneckNodeId).toBe('A');
    expect(VD.topVarianceNodeId).toBe('RARE');
    expect(VD.topVarianceNodeId).not.toBe(VD.bottleneckNodeId);
    // и уровень с долей смотрят в РАЗНЫЕ стороны — иначе расхождение мнимое
    const a = VD.shares.find((s) => s.nodeId === 'A')!;
    const rare = VD.shares.find((s) => s.nodeId === 'RARE')!;
    expect(a.delayContribution).toBeGreaterThan(rare.delayContribution);
    expect(rare.share).toBeGreaterThan(a.share);
  });
});

/* ═══════════ 1. панель исполняется ═══════════ */

describe('🔴 базовое: тело панели РЕАЛЬНО исполняется', () => {
  it('SensitivityPanel рендерится и печатает свой заголовок', () => {
    const html = renderToStaticMarkup(createElement(SensitivityPanel));
    expect(html).toContain('🌪 Откуда неопределённость');
  });

  /**
   * ЗОНД, ОБЪЯСНЯЮЩИЙ ФОРМУ ФАЙЛА: панель свёрнута (`defaultOpen={false}`), и
   * `Panel` детей не рендерит вовсе. Замок «через панель» проверял бы пустой
   * экран — поэтому числа проверяются на чистой View.
   */
  it('свёрнутая панель НЕ печатает ни одного числа отчёта', () => {
    const html = renderToStaticMarkup(createElement(SensitivityPanel));
    expect(html).not.toContain('sens-cost');
    expect(html).not.toContain('sens-intro');
  });

  /**
   * 🔴 ПРОВОДКА СТОР → View. Развернуть панель кликом здесь нечем (окружение
   * `node`, DOM нет), поэтому `Panel` подменяется оболочкой, которая ВСЕГДА
   * рисует детей. Тогда видно то единственное, что иначе не проверить: панель
   * отдаёт View ЖИВЫЕ поля прогона из стора и план, посчитанный по ним, — а не
   * соседние числа.
   */
  it('🔴 панель отдаёт View живое окно прогона и план, посчитанный по нему', async () => {
    vi.resetModules();
    vi.doMock('./Panel.js', () => ({
      Panel: ({ children }: { children: unknown }) => createElement('div', null, children as never),
    }));
    try {
      const mod = await import('./SensitivityPanel.js');
      const store = await import('../sandbox-store.js');
      const s = store.useSandboxStore.getState();
      const html = renderToStaticMarkup(createElement(mod.SensitivityPanel));
      expect(html).toContain('sens-intro');
      expect(html).toContain(`seed=${s.seed} · прогрев ${s.warmup} · окно ${s.horizon}`);
      // сцена не вырождена: прогрев и горизонт РАЗНЫЕ числа, их подмену видно
      expect(s.warmup).not.toBe(s.horizon);
      // план — по сети и окну ИЗ СТОРА, с той же нижней границей R, что у панели
      const live = planTornado(s.net, {
        seed: s.seed, R: Math.max(2, s.replications), warmup: s.warmup, horizon: s.horizon, metric: 'leadMean',
      });
      expect(html).toContain(`${live.params.length} рычагов × 2 плеча + база = ${live.runs} прогонов`);
      // отчёта ещё нет: ни плашки «другое окно», ни метрики итога
      expect(html).not.toContain('sens-stale');
      expect(html).toContain('Метрика итога: —.');
    } finally {
      vi.doUnmock('./Panel.js');
      vi.resetModules();
    }
  });
});

/* ═══════════ 2. плашка «отчёт на ДРУГОМ окне» (Ф52 п.1) ═══════════ */

describe('🔴 плашка «отчёт посчитан на другом окне» доезжает до разметки', () => {
  const live = { warmup: 500, horizon: 9_000 };
  /** ⚠ через `reportStaleNote`, а не мимо: иначе перестановка её аргументов пережила бы замок */
  const note = reportStaleNote(REP, WINDOW, live);

  it('окна разошлись — предупреждение с ОБОИМИ окнами числами на экране', () => {
    expect(note).not.toBeNull();
    // снимок отчёта — первым аргументом, живое окно — вторым, и не наоборот
    expect(note).toBe(staleWindowNote(WINDOW, live));
    const html = view({ staleNote: note });
    expect(html).toContain('sens-stale');
    // дословно то, что вернул чистый модуль, — без пересчёта по дороге
    expect(html).toContain(note!);
    // и оба окна ЧИСЛАМИ: «пересчитай» без чисел не даёт понять, что изменилось
    expect(html).toContain(`прогрев ${CFG.warmup}, горизонт ${CFG.horizon}`);
    expect(html).toContain('прогрев 500, горизонт 9000');
  });

  it('окна совпали — предупреждения НЕТ (плашка на пустом месте обесценивает плашку по делу)', () => {
    expect(reportStaleNote(REP, WINDOW, WINDOW)).toBeNull();
    const html = view({ staleNote: reportStaleNote(REP, WINDOW, WINDOW) });
    expect(html).not.toContain('sens-stale');
    expect(html).not.toContain('ДРУГОМ окне');
  });

  it('отчёта ещё нет — сравнивать нечего, плашки нет даже при разных окнах', () => {
    expect(reportStaleNote(null, WINDOW, live)).toBeNull();
    const html = view({ rep: null, staleNote: reportStaleNote(null, WINDOW, live), vd: null, split: null });
    expect(html).not.toContain('sens-stale');
  });

  it('живое окно прогона напечатано в шапке — под ним и стоят числа отчёта', () => {
    expect(view()).toContain(`seed=${CFG.seed} · прогрев ${CFG.warmup} · окно ${CFG.horizon}`);
  });
});

/* ═══════════ 3. цена прогона — ЧИСЛОМ до запуска ═══════════ */

describe('цена названа числом ДО запуска', () => {
  it('рычаги, прогоны и события — из плана, а не «на глаз»', () => {
    const html = view();
    expect(html).toContain('data-state="ok"');
    expect(html).toContain(`${PLAN.params.length} рычагов × 2 плеча + база = ${PLAN.runs} прогонов`);
    expect(html).toContain(`~${Math.round(PLAN.events).toLocaleString('ru-RU')} событий`);
    expect(html).toContain('вкладка замрёт примерно на');
  });

  /**
   * 🔴 СКОЛЬКО ЗАМРЁТ ВКЛАДКА — ЧИСЛОМ. Скорость движка на этой машине по
   * замеру блока (`sensitivity.test.ts`, «бюджет») ≈1.8 млн событий/с; здесь
   * она написана ЛИТЕРАЛОМ намеренно: если константа в коде уедет, секунды на
   * экране разойдутся с замером, и замок обязан это увидеть.
   */
  it('секунды считаются из событий плана — обе ветки', () => {
    // короткий прогон: «меньше секунды» не округляется в «0 с» (это читалось бы как «мгновенно»)
    expect(PLAN.events / 1_800_000).toBeLessThan(1);
    expect(view()).toContain('&lt;1 с'); // '<' в разметке экранирован
    // длинный: горизонт ×10 — тот же план, одно отличие
    const slow = planTornado(NET, { ...CFG, horizon: CFG.horizon * 10 });
    expect(slow.refusal).toBeUndefined();
    const secs = Math.round(slow.events / 1_800_000);
    expect(secs).toBeGreaterThanOrEqual(2);
    const html = view({ plan: slow });
    expect(html).toContain(`${secs} с`);
    expect(html).not.toContain('&lt;1 с');
  });

  it('события округляются до целого — «189 031,5 события» не бывает', () => {
    // одно отличие от штатной сцены: дробная λ и нечётный горизонт дают дробную оценку
    const odd = planTornado({ ...NET, source: { ...NET.source, lambda: 0.5 } }, { ...CFG, R: 3, horizon: 6_001 });
    expect(Number.isInteger(odd.events)).toBe(false); // сцена не вырождена
    const html = view({ plan: odd });
    expect(html).toContain(`~${Math.round(odd.events).toLocaleString('ru-RU')} событий`);
    expect(html).not.toContain(`~${odd.events.toLocaleString('ru-RU')} событий`);
  });

  it('🔴 отказ вытесняет цену и ГАСИТ кнопку — причина названа', () => {
    const bad = planTornado(NET, { ...CFG, R: 1 });
    expect(bad.refusal).toBeDefined();
    const html = view({ plan: bad });
    expect(html).toContain('data-state="refused"');
    expect(html).toContain('⛔ Торнадо не запускается.');
    expect(html).toContain(bad.refusal!);
    expect(html).not.toContain('× 2 плеча + база');
    expect(html).toContain('disabled');
  });

  it('пока считаем — кнопка отключена и сообщение видно', () => {
    const html = view({ busy: true, msg: '76 прогонов движка — считаю, вкладка замрёт…' });
    expect(html).toContain('…считаю');
    expect(html).toContain('disabled');
    expect(html).toContain('76 прогонов движка');
    expect(view()).not.toContain('disabled');
  });

  it('заблокированные и отрезанные рычаги названы с причиной, а не выброшены в тишину', () => {
    const html = view();
    expect(html).toContain(`Не двигаются (${PLAN.blocked.length}):`);
    expect(html).toContain(PLAN.blocked[0]!.blocked!);
    expect(html).toContain(`⚠ Отрезаны лимитом рычагов (${PLAN.dropped.length}):`);
    expect(html).toContain(PLAN.dropped[0]!.label);
  });
});

/* ═══════════ 4. торнадо ═══════════ */

describe('🔴 торнадо печатает ИЗМЕРЕННЫЕ числа', () => {
  const html = view();

  it('подпись — дословно из модуля (без неё рейтинг не имеет смысла)', () => {
    expect(html).toContain(tornadoCaption(REP));
    expect(html).toContain('sens-tornado');
  });

  it('у КАЖДОЙ полосы своё число эластичности и своя строка разбора', () => {
    for (const e of REP.entries) {
      expect(html).toContain(`>${e.elasticity.toFixed(2)}<`);
      expect(html).toContain(tornadoRowText(e));
    }
  });

  it('верхний рычаг занимает полуось целиком, остальные — пропорционально |E|', () => {
    const top = REP.entries[0]!;
    const max = Math.max(...REP.entries.map((e) => Math.abs(e.elasticity)));
    expect(Math.abs(top.elasticity)).toBeCloseTo(max, 12);
    expect(html).toContain('width:50.00%');
    const second = REP.entries[1]!;
    expect(html).toContain(`width:${((Math.abs(second.elasticity) / max) * 50).toFixed(2)}%`);
    // сцена не вырождена: полосы РАЗНОЙ длины, иначе проверка ширины пустая
    expect(Math.abs(second.elasticity)).toBeLessThan(max);
  });

  it('заливка полосы соответствует значимости (а не наоборот)', () => {
    const sig = REP.entries.filter((e) => e.significant).length;
    expect(sig).toBeGreaterThan(0);
    expect(html.split('var(--s1)').length - 1).toBe(sig);
  });

  it('🔴 знак читается ГЕОМЕТРИЕЙ: отрицательная полоса уходит ВЛЕВО от нуля', () => {
    // сцена с ОДНИМ отличием: тот же отчёт, у верхнего рычага перевёрнут знак
    const flipped: TornadoReport = {
      ...REP,
      entries: REP.entries.map((e, i) => (i === 0 ? { ...e, elasticity: -e.elasticity } : e)),
    };
    expect(REP.entries.every((e) => e.elasticity > 0)).toBe(true);
    expect(html).not.toContain('right:50%');
    expect(view({ rep: flipped })).toContain('right:50%');
  });
});

/* ═══════════ 5. разложение дисперсии ═══════════ */

describe('🔴 разложение дисперсии: три ответа НЕ путаются', () => {
  const html = view();

  it('вердикт о расхождении — дословно из модуля', () => {
    expect(html).toContain(divergenceVerdict(VD, REP));
  });

  it('доли, уровни, суммарное ожидание и число репликаций — из разложения', () => {
    for (const s of VD.shares) {
      const r = row(html, `sens-var-${s.nodeId}`);
      expect(r).toContain(`${(s.share * 100).toFixed(1)} %`);
      expect(r).toContain(s.meanLevel.toFixed(3));
      // Σ ожидания — ЦЕЛЫМ числом: доли секунды в сумме за окно ничего не решают
      if (Number.isFinite(s.delayContribution)) expect(r).toContain(`>${s.delayContribution.toFixed(0)}<`);
    }
    expect(html).toContain(`Ковариации оценены по ${VD.R} репликациям.`);
  });

  it('🔴 маркеры стоят В СВОИХ строках: «источник разброса» ≠ «где долго»', () => {
    expect(VD.topVarianceNodeId).not.toBeNull();
    expect(VD.bottleneckNodeId).not.toBeNull();
    expect(VD.topVarianceNodeId).not.toBe(VD.bottleneckNodeId);
    expect(row(html, `sens-var-${VD.topVarianceNodeId!}`)).toContain('← источник разброса');
    expect(row(html, `sens-var-${VD.bottleneckNodeId!}`)).toContain('← где долго');
    // и НЕ наоборот: маркер в чужой строке — это ровно та подмена, ради которой панель написана
    expect(row(html, `sens-var-${VD.topVarianceNodeId!}`)).not.toContain('← где долго');
    expect(row(html, `sens-var-${VD.bottleneckNodeId!}`)).not.toContain('← источник разброса');
    // у остатка тождества суммарного ожидания нет по построению — прочерк, а не 0
    expect(row(html, 'sens-var-(остаток)')).toContain('>—<');
  });

  /**
   * 🔴 ВТОРОЙ КОНЪЮНКТ УСЛОВИЯ. Плашка вместо таблицы положена ТОЛЬКО когда
   * строк нет вовсе. На детерминированной сцене (D/D/1) дисперсия итога равна
   * нулю: `note` ЕСТЬ, а строки есть тоже — и съедать их плашкой нельзя,
   * причина при этом всё равно названа вслух вердиктом о расхождении.
   */
  it('дисперсия нулевая: причина названа, но строки НЕ съедены', () => {
    const flat = decomposeVariance(replicate(
      toNetworkCfg({
        source: { lambda: 1, cv: 0 },
        stations: [{ id: 'D', serviceMean: 0.5, serviceCv: 0, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
      }),
      { seed: 42, R: 4, warmup: 100, horizon: 2_000 },
    ));
    expect(flat.note).toBeDefined();
    expect(flat.shares.length).toBeGreaterThan(0);
    const html2 = view({ vd: flat });
    expect(html2).toContain('sens-var-table');
    expect(html2).not.toContain('sens-var-note');
    expect(html2).toContain(divergenceVerdict(flat, REP));
    expect(html2).toContain(flat.note!);
    // ⚠ подпись под таблицей называет ЧИСЛО РЕПЛИКАЦИЙ, а не число строк:
    //   на штатной сцене они совпадают (4 и 4), здесь — нет (4 против 2)
    expect(flat.shares.length).not.toBe(flat.R);
    expect(html2).toContain(`Ковариации оценены по ${flat.R} репликациям.`);
  });

  it('разложения нет — на экране ПРИЧИНА, а не пустая таблица', () => {
    const none = decomposeVariance([]);
    expect(none.note).toBeDefined();
    const html2 = view({ vd: none });
    expect(html2).toContain('sens-var-note');
    expect(html2).toContain(none.note!);
    expect(html2).not.toContain('sens-var-table');
  });
});

/* ═══════════ 6. шум прогона против неопределённости параметров ═══════════ */

describe('🔴 разделение неопределённости доезжает до экрана целиком', () => {
  const html = view();

  it('вердикт — дословно из модуля', () => {
    expect(html).toContain(uncertaintyVerdict(SPLIT));
  });

  it('в таблице только ИЗМЕРЕННЫЕ рычаги, и у них свои три числа', () => {
    const measured = SPLIT.terms.filter((t) => Number.isFinite(t.contribution));
    expect(measured.length).toBeGreaterThan(0);
    for (const t of measured) {
      const r = row(html, `sens-term-${t.paramId}`);
      expect(r).toContain(t.elasticity.toFixed(2));
      expect(r).toContain(`${(t.relSe * 100).toFixed(1)} %`);
      expect(r).toContain(`${(t.contribution * 100).toFixed(1)} %`);
    }
    // рычаг без замера в таблицу НЕ попадает: строка с прочерками читалась бы как «измерено 0»
    const unmeasured = SPLIT.terms.filter((t) => !Number.isFinite(t.contribution));
    expect(unmeasured.length).toBeGreaterThan(0);
    for (const t of unmeasured) expect(html).not.toContain(`sens-term-${t.paramId}`);
  });

  it('🔴 отсечённое НАЗВАНО: ±X — нижняя граница, а не полный ответ', () => {
    expect(html).toContain(`⚠ Неточность известна, но в сумму НЕ вошли (${SPLIT.omitted.length}):`);
    for (const o of SPLIT.omitted) {
      const li = row(html, `sens-omit-${o.paramId}`, '</li>');
      expect(li).toContain(o.label);
      expect(li).toContain(`SE замера ${(o.relSe * 100).toFixed(1)} %`);
      expect(li).toContain(o.reason);
    }
  });

  it('отсекать было нечего — плашки «учтено не всё» НЕТ', () => {
    const clean = splitUncertainty(NET, { ...REP, dropped: [], blocked: [] });
    expect(clean.omitted.length).toBe(0);
    expect(view({ split: clean })).not.toContain('sens-omitted');
  });
});

/* ═══════════ 7. отказ и хвост ═══════════ */

describe('отказ торнадо и метрика итога', () => {
  it('🔴 отказавший отчёт печатает ПРИЧИНУ и ни одной таблицы', () => {
    const refused = runTornado(NET, { ...CFG, R: 1 });
    expect(refused.refusal).toBeDefined();
    const html = view({ rep: refused, vd: null, split: null });
    expect(html).toContain('sens-refusal');
    expect(html).toContain(tornadoCaption(refused));
    expect(html).not.toContain('sens-tornado');
    expect(html).not.toContain('sens-var-table');
  });

  it('метрика итога — из отчёта; отчёта нет — прочерк, а не выдуманный ноль', () => {
    expect(view()).toContain(`Метрика итога: ${REP.baseMean.toFixed(3)}.`);
    expect(view({ rep: null, vd: null, split: null })).toContain('Метрика итога: —.');
  });
});

// ревью 9038832: числа без годной неточности — отдельным списком на экране, не только в строке вердикта
describe('список «неточность не посчитана»', () => {
  it('сдвиги и «на замере» без точности — на экране; без них блока нет', () => {
    expect(view()).not.toContain('data-testid="sens-gaps"');
    const html = view({ split: { ...SPLIT, shifted: [{ paramId: 'A.servers', label: 'приборы A', lo: 1, hi: 3, value: 1, inTornado: false }], unsized: [{ paramId: 'B.tau', label: 'τ B' }] } });
    expect(html).toContain('data-testid="sens-gaps"');
    expect(html).toContain('⚠ Неточность не посчитана — в сумму НЕ вошли (2):');
    expect(html).toMatch(/data-testid="sens-gap-A.servers">приборы A — число 1[.,]00, вилка 1[.,]00…3[.,]00, не в торнадо: вилка не вокруг числа/);
    expect(html).toMatch(/data-testid="sens-gap-B.tau">τ B — на замере, но точность неизвестна/);
  });
});
