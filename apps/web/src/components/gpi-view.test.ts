/**
 * ЭКРАННЫЕ ЗАМКИ шагов 4-5 связки с GPI.
 *
 * Правило проекта (Ф52): экранный дефект запирается НА ЭКРАНЕ, а не слоем под
 * ним. Текст сверяется через `visibleText` — срез тегов: «замок слеп к тексту в
 * атрибуте» уже ловился в этом проекте (подсказка в `title=` засчитывалась за
 * надпись на экране).
 *
 * ⚠ ПОЧЕМУ ЗАПИРАЮТСЯ VIEW, А НЕ ПАНЕЛИ ЧЕРЕЗ СТОР. На серверном рендере
 * компонент, читающий zustand, отдаёт НАЧАЛЬНОЕ состояние — это уже записано в
 * `distribution-panel.test.ts` и подтвердилось здесь: панель, которой положили
 * сеть с возвратом, печатала стартовую сеть из одной станции. Замок по такой
 * панели проверял бы стартовый экран, что бы в сторе ни лежало. Поэтому
 * содержимое проверяется на чистых View, а ПОДКЛЮЧЕНИЕ обёрток — отдельным
 * блоком ниже (на начальном состоянии, где серверный рендер честен).
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { useSandboxStore } from '../sandbox-store.js';
import { Inspector, BusinessEditorView, GpiExportView, GpiExportPanel } from './SandboxPanel.js';
import { visibleText } from './Why.js';
import { nodeReadiness, setBusinessInfo, type BusinessPatch } from '../logic/business-info.js';
import { buildGpiPatch, gpiExportWarnings } from '../logic/export-gpi.js';
import { buildGpiMetrics, type GpiMetricsPayload } from '../logic/gpi-metrics.js';
import { SANDBOX_SINK, toNetworkCfg, type SandboxNet } from '../logic/sandbox.js';
import { simulate } from '@ops/core';

const reworkNet = (): SandboxNet => ({
  source: { lambda: 0.8, cv: 1 },
  stations: [
    { id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'QC', prob: 1 }] },
    { id: 'QC', serviceMean: 0.5, serviceCv: 1, servers: 1, out: [{ to: 'S1', prob: 0.2 }, { to: SANDBOX_SINK, prob: 0.8 }] },
  ],
});

const editor = (net: SandboxNet, id = 'S1'): string =>
  visibleText(renderToStaticMarkup(createElement(BusinessEditorView, {
    id,
    info: net.business?.[id],
    ready: nodeReadiness(net, id),
    onChange: (_p: BusinessPatch) => undefined,
  })));

const gpiPanel = (net: SandboxNet, metrics?: GpiMetricsPayload, blocked: string | null = null): string =>
  visibleText(renderToStaticMarkup(createElement(GpiExportView, {
    patch: buildGpiPatch(net, metrics),
    warnings: gpiExportWarnings(net, metrics),
    merged: null,
    mergeError: null,
    calibration: { minutesPerUnit: metrics === undefined ? '' : String(metrics.calibration.minutesPerUnit),
      hoursPerMonth: metrics === undefined ? '' : String(metrics.calibration.hoursPerMonth) },
    onCalibration: () => undefined,
    slot: metrics?.slot ?? 'current',
    onSlot: () => undefined,
    metricsBlocked: blocked,
    onDownload: () => undefined,
    onFile: () => undefined,
  })));

describe('панель ввода описания видна человеку', () => {
  it('все пять полей названы, и у каждого — вопрос, на который оно отвечает', () => {
    const t = editor(reworkNet());
    for (const label of ['Название', 'Направление', 'Результат', 'Что сдаётся', 'Приёмка']) {
      expect(t).toContain(label);
    }
    // именно вопрос, а не только подпись: «Приёмка» без критерия заполняется пожеланием
    expect(t).toContain('по какому признаку видно, что работа принята');
    expect(t).toContain('что появляется на выходе этой работы');
  });

  it('счётчик заполненности — ЧИСЛОМ, и он считает заполненное', () => {
    expect(editor(reworkNet())).toContain('заполнено 0 из 5');
    const filled = setBusinessInfo(reworkNet(), 'S1', { title: 'Приёмка заявок', outcome: 'Заявка в системе' });
    expect(editor(filled)).toContain('заполнено 2 из 5');
  });

  /**
   * 🔴 Введённое значение живёт в АТРИБУТЕ `value`, а `visibleText` атрибуты
   * срезает — и правильно делает (замок, читающий `title=`, уже врал в этом
   * проекте). Поэтому здесь единственное место, где проверка идёт по сырой
   * разметке: смотрим, что значение стоит именно в `value` поля ввода, а не в
   * подсказке-`placeholder`.
   */
  it('🔴 введённое значение доезжает до поля ввода, а не теряется по дороге', () => {
    const filled = setBusinessInfo(reworkNet(), 'S1', { title: 'Приёмка заявок' });
    const raw = renderToStaticMarkup(createElement(BusinessEditorView, {
      id: 'S1',
      info: filled.business?.['S1'],
      ready: nodeReadiness(filled, 'S1'),
      onChange: (_p: BusinessPatch) => undefined,
    }));
    expect(raw).toMatch(/<input[^>]*value="Приёмка заявок"/);
    expect(raw).not.toMatch(/placeholder="Приёмка заявок"/);
    // пустое поле не получает value с мусором
    expect(raw).toMatch(/<input[^>]*value=""/);
  });

  it('недостающие поля перечислены поимённо и сказано, чем их заменит GPI', () => {
    const t = editor(setBusinessInfo(reworkNet(), 'S1', { title: 'Приёмка заявок' }));
    expect(t).toContain('Не заполнено');
    expect(t).toContain('Направление');
    expect(t).toContain('Новая функция');
    expect(t).toContain('stage 0');
  });

  it('всё заполнено — предупреждения нет', () => {
    const full = setBusinessInfo(reworkNet(), 'S1', { title: 't', branch: 'client', outcome: 'o', deliverable: 'd', acceptance: 'a' });
    expect(editor(full)).not.toContain('Не заполнено');
  });

  it('🔴 умолчание чужой системы названо ВЕРНО: незаданная видимость у GPI = true', () => {
    const t = editor(reworkNet());
    expect(t).toContain('не задано');
    expect(t).toContain('ВИДИМЫМ клиенту');
    expect(t).not.toContain('покажет «клиент не видит»');
  });

  it('заданная видимость печатается своим состоянием, а не умолчанием', () => {
    expect(editor(setBusinessInfo(reworkNet(), 'S1', { clientVisible: false }))).toContain('внутренний шаг');
    expect(editor(setBusinessInfo(reworkNet(), 'S1', { clientVisible: true }))).toContain('виден снаружи');
  });

  it('сказано, что цена и срок постройки ведутся в GPI, а выгрузка — слияние', () => {
    const t = editor(reworkNet());
    expect(t).toContain('срок ПОСТРОЙКИ');
    expect(t).toContain('слияние по id');
  });

  it('направление — список веток GPI, а не свободный текст', () => {
    const t = editor(reworkNet());
    for (const name of ['Продукт', 'Маркетинг', 'Клиент', 'Система', 'Команда', 'Управление']) {
      expect(t).toContain(name);
    }
  });
});

describe('панель выгрузки в GPI печатает недосказанное', () => {
  it('кнопка называет число узлов, которые уедут', () => {
    expect(gpiPanel(reworkNet())).toContain('Патч для GPI (2 узл., без чисел)');
  });

  it('🔴 снятый ради DAG возврат назван на экране с долей', () => {
    expect(gpiPanel(reworkNet())).toContain('QC→S1 (20%)');
  });

  it('🔴 отсутствие метрик объявлено на экране, а не только в файле', () => {
    const t = gpiPanel(reworkNet());
    expect(t).toContain('метрики узлов НЕ выгружаются');
    expect(t).toContain('безразмерно');
  });

  it('незаполненные узлы перечислены поимённо', () => {
    const t = gpiPanel(reworkNet());
    expect(t).toContain('S1');
    expect(t).toContain('QC');
    expect(t).toContain('Новая функция');
  });

  it('сказано, что чужие поля GPI переживают загрузку и его узлы не удаляются', () => {
    const t = gpiPanel(reworkNet());
    expect(t).toContain('Стоимость, сроки, этап');
    expect(t).toContain('переживают загрузку');
    expect(t).toContain('не удаляются');
  });
});

/**
 * ШАГ 4 НА ЭКРАНЕ. Дефект этого шага — не «функция посчитала не то», а «на карте
 * руководителя появилось правдоподобное число», поэтому запирается ровно то, что
 * человек читает перед кнопкой: почему чисел нет, какие числа поедут, в какой
 * слот и КАКИМ прогоном они получены.
 */
describe('справочник направлений виден на экране', () => {
  /**
   * 🔴 Экранная часть границы `branch`: если человек не видит, ЧЕЙ справочник
   * действует, он выберет «Клиент» из дефолтной шестёрки и не узнает, что у его
   * тенанта такого домена нет — узел уедет в «system», которого тоже может не
   * быть, и редактор доменов в GPI начнёт отвечать 409.
   */
  it('пока выгрузка тенанта не загружена — сказано, что справочник ДЕФОЛТНЫЙ', () => {
    const t = editor(reworkNet());
    expect(t).toContain('справочник ДЕФОЛТНЫЙ');
    expect(t).toContain('загрузите выгрузку GPI');
  });

  it('со справочником тенанта видно его имя, число направлений и сами ветки', () => {
    const t = visibleText(renderToStaticMarkup(createElement(BusinessEditorView, {
      id: 'S1',
      info: reworkNet().business?.['S1'],
      ready: nodeReadiness(reworkNet(), 'S1'),
      onChange: (_p: BusinessPatch) => undefined,
      branches: [{ id: 'sales', name: 'Продажи' }, { id: 'ops', name: 'Операции' }],
      branchesSource: 'state-branches.json',
    })));
    expect(t).toContain('state-branches.json');
    expect(t).toContain('2 направлений');
    expect(t).toContain('Продажи');
    expect(t).toContain('Операции');
    // дефолтных веток в списке больше нет — иначе выбор снова уедет мимо тенанта
    expect(t).not.toContain('Маркетинг');
  });
});

describe('панель выгрузки показывает числа замера и их провенанс', () => {
  const measured = (netArg = reworkNet(), slot: 'baseline' | 'current' = 'current'): GpiMetricsPayload => {
    const cfg = toNetworkCfg(netArg);
    // телеметрия обязательна: объём считается по РЕАЛЬНОМУ выходу узла (ряд Ф21)
    const reps = [0, 1].map((r) => simulate(cfg, { seed: 42, replication: r, warmup: 500, horizon: 4000, telemetry: { bucket: 40 } }));
    return buildGpiMetrics({
      net: netArg, reps, cal: { minutesPerUnit: 6, hoursPerMonth: 168 }, slot,
      meta: { seed: 42, replications: reps.length, warmup: 500, horizon: 4000, telemetryBucket: 40 },
    });
  };

  it('🔴 пока калибровки нет — на экране сказано, ЧТО именно ввести, а не просто «нельзя»', () => {
    const t = gpiPanel(reworkNet(), undefined, 'калибровка не задана — введите «1 ед. модели = … мин» и «часов в месяце»');
    expect(t).toContain('Чисел в файле не будет');
    expect(t).toContain('1 ед. модели');
    expect(t).toContain('часов в месяце');
    // и кнопка честно говорит, что уедет без чисел
    expect(t).toContain('без чисел');
  });

  it('числа напечатаны с единицами GPI, а кнопка называет слот', () => {
    const t = gpiPanel(reworkNet(), measured(reworkNet(), 'baseline'));
    expect(t).toContain('мин / операция');
    expect(t).toContain('шт / мес');
    expect(t).toContain('ч / мес');
    expect(t).toContain('+ числа «Было»');
    expect(t).toContain('слот «Было»');
  });

  it('🔴 провенанс замера ВИДЕН на экране: сид, окно, репликации, калибровка', () => {
    const t = gpiPanel(reworkNet(), measured());
    expect(t).toContain('сид 42');
    expect(t).toContain('окно 4000');
    expect(t).toContain('репликаций 2');
    expect(t).toContain('1 ед. модели = 6 мин');
    expect(t).toContain('168 ч/мес');
  });

  /**
   * 🔴 ЗАМОК ПЕРЕПИСАН ПО МУТАЦИИ. Прежний проверял `toContain('—')` и был слеп:
   * тире на странице есть и в пояснениях, поэтому подмена прочерка нулём
   * («0.0» вместо «—») проходила зелёной. А это ровно тот дефект, против
   * которого сделан шаг: у GPI ноль означает «потерь нет» и красится зелёным.
   * Теперь считаются КЛЕТКИ таблицы: у двух узлов не измерены потери и ручные
   * часы — ровно четыре прочерка, и ни одной клетки с нулём.
   */
  it('🔴 неизмеренное показано ПРОЧЕРКОМ в клетке, а не нулём', () => {
    const raw = renderToStaticMarkup(createElement(GpiExportView, {
      patch: buildGpiPatch(reworkNet(), measured()),
      warnings: gpiExportWarnings(reworkNet(), measured()),
      merged: null, mergeError: null,
      calibration: { minutesPerUnit: '6', hoursPerMonth: '168' },
      onCalibration: () => undefined, slot: 'current', onSlot: () => undefined, metricsBlocked: null,
      onDownload: () => undefined, onFile: () => undefined,
    }));
    const dashCells = raw.match(/<td[^>]*>—<\/td>/g) ?? [];
    expect(dashCells).toHaveLength(4);
    expect(raw).not.toMatch(/<td[^>]*>0\.0<\/td>/);
  });

  it('🔴 причины пустых метрик объяснены, а не оставлены прочерком без слов', () => {
    const t = gpiPanel(reworkNet(), measured());
    expect(t).toContain('потери не измерены');
    expect(t).toContain('а не «потерь нет»');
    expect(t).toContain('ручные часы не выгружены');
    expect(t).toContain('деньги (₾/мес) не выгружаются');
  });

  it('на экране узла есть флаг «делают люди» и сказано, чем грозит его отсутствие', () => {
    const t = editor(reworkNet());
    expect(t).toContain('Делают люди');
    expect(t).toContain('ПУСТЫМ');
    const marked = setBusinessInfo(reworkNet(), 'S1', { manual: true });
    expect(editor(marked)).toContain('ручные часы уедут в GPI');
  });
});

/**
 * ПОДКЛЮЧЕНИЕ. Замок на View не доказывает, что View кто-то рисует: ровно на
 * этом в проекте уже горели («код есть» ≠ «видно»). Здесь проверяется, что
 * обёртки стоят в реальных панелях — на НАЧАЛЬНОМ состоянии стора, где
 * серверный рендер честен.
 */
describe('секции подключены к реальным панелям', () => {
  it('инспектор станции содержит секцию бизнес-описания', () => {
    /*
     * Секция СВЁРНУТА (ревью 17.09: 1193px из 4032px левой колонки — треть
     * прокрутки ради выгрузки на карту GPI, к тренировке отношения не имеющей),
     * поэтому `visibleText` её содержимое не считает напечатанным — он режет
     * `details` целиком, и это правильно: текст под катом не напечатан.
     * Замок стережёт ДОСТИЖИМОСТЬ: заголовок в шапке свёртки виден, форма и её
     * поля лежат в разметке инспектора и открываются одним кликом.
     */
    const html = renderToStaticMarkup(createElement(Inspector));
    expect(html).toContain('🏷 Бизнес-описание');
    expect(html).toContain('заполнено 0 из 5');
    expect(html).toContain('Приёмка');
    // именно свёртка, а не скрытие: `hidden`/`display:none` человек не откроет
    const i = html.indexOf('🏷 Бизнес-описание');
    const open = html.lastIndexOf('<details', i);
    expect(open, 'секция обязана лежать в раскрывающемся блоке').toBeGreaterThan(0);
    expect(html.slice(open, i)).toContain('<summary');
    expect(html.slice(open, i)).not.toMatch(/hidden|display:\s*none/);
  });

  /**
   * 🔴 МУТАЦИЯ ВЫЖИЛА: «инспектор берёт GPI_BRANCHES вместо справочника тенанта»
   * проходило зелёным — замки стояли на чистом View, а ПОДКЛЮЧЕНИЕ обёртки к
   * стору не проверял никто.
   *
   * Почему замок по ИСХОДНИКУ, а не по рендеру: под серверным рендером zustand
   * отдаёт НАЧАЛЬНОЕ состояние, что бы ни лежало в сторе. Замер (свой, в этой же
   * сессии): `setState({gpiDomains:[…]})` → `getState()` показывает домены, а
   * компонент через хук получает `null`. Значит «положить в стор и отрендерить»
   * здесь не работает в принципе, и приём тот же, что в `capstone.test.ts`, —
   * инвариант проверяется по тексту компонента.
   */
  it('🔴 обёртка инспектора берёт направления ИЗ СТОРА, а не дефолтную шестёрку', () => {
    const src = readFileSync(resolve(process.cwd(), 'apps/web/src/components/SandboxPanel.tsx'), 'utf8');
    const wrapper = src.slice(src.indexOf('function BusinessEditor({ st }'), src.indexOf('/* ── таблица результатов'));
    expect(wrapper).toMatch(/useSandboxStore\(\(s\) => s\.gpiDomains\)/);
    expect(wrapper).toMatch(/useSandboxStore\(\(s\) => s\.gpiDomainsSource\)/);
    expect(wrapper).toMatch(/branches=\{branchesFor\(domains\)\}/);
    expect(wrapper).toMatch(/branchesSource=\{domainsSource\}/);
    // дефолт напрямую в обёртке = справочник тенанта не действует
    expect(wrapper).not.toMatch(/branches=\{GPI_BRANCHES\}/);
  });

  /**
   * 🔴 МУТАЦИЯ ВЫЖИЛА: снятие гарда «у тенанта пустая карта» проходило зелёным —
   * гард живёт в обработчике файла, который тестом не достать (нужны стор и File).
   * Тот же приём, что с инспектором: замок по ИСХОДНИКУ (под серверным рендером
   * zustand отдаёт начальное состояние, замер в этой же сессии).
   */
  it('🔴 панель проверяет пустую карту тенанта и показывает предупреждение', () => {
    const src = readFileSync(resolve(process.cwd(), 'apps/web/src/components/SandboxPanel.tsx'), 'utf8');
    expect(src).toMatch(/if \(tenantHasNoMap\(raw\)\) \{/);
    expect(src).toMatch(/setEmptyMapWarning\(/);
    expect(src).toMatch(/emptyMapWarning=\{emptyMapWarning\}/);
  });

  it('🔴 предупреждение про пустую карту ВИДНО на экране и называет цену', () => {
    const t = visibleText(renderToStaticMarkup(createElement(GpiExportView, {
      patch: buildGpiPatch(reworkNet()),
      warnings: [],
      merged: null, mergeError: null,
      calibration: { minutesPerUnit: '', hoursPerMonth: '' },
      onCalibration: () => undefined, slot: 'current', onSlot: () => undefined, metricsBlocked: null,
      onDownload: () => undefined, onFile: () => undefined,
      emptyMapWarning: '⛔ у этого тенанта карта ПУСТА. Импорт патча в GPI сохранит ему не только ваши узлы: 83 узла станут сиротами.',
    })));
    expect(t).toContain('карта ПУСТА');
    expect(t).toContain('83 узла');
  });

  it('панель выгрузки в GPI существует и печатает предупреждения', () => {
    const t = visibleText(renderToStaticMarkup(createElement(GpiExportPanel)));
    expect(t).toContain('Выгрузка в GPI');
    expect(t).toContain('Патч для GPI');
    expect(t).toContain('метрики узлов НЕ выгружаются');
  });
});

describe('правка описания не трогает физику', () => {
  const S = () => useSandboxStore.getState();
  beforeEach(() => {
    S().reset();
    useSandboxStore.setState({ net: reworkNet(), selectedId: 'S1' });
  });

  it('🔴 описание НЕ сбрасывает прогон: тексты не меняют ни одного числа', () => {
    const fake = { seed: 1 } as unknown as ReturnType<typeof useSandboxStore.getState>['result'];
    useSandboxStore.setState({ result: fake });
    S().setBusiness('S1', { title: 'Приёмка' });
    expect(S().result).toBe(fake);
    expect(S().net.business?.['S1']?.title).toBe('Приёмка');
  });

  it('правка по несуществующему узлу — причина в статус-строке, сеть цела', () => {
    const before = JSON.stringify(S().net);
    S().setBusiness('S9', { title: 'Призрак' });
    expect(S().message).toContain('такого узла в сети нет');
    expect(JSON.stringify(S().net)).toBe(before);
  });
});
