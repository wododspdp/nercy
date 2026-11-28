/**
 * SCREEN LOCKS for the GPI link (export of metrics and business description).
 *
 * Project rule: a screen defect is locked ON THE SCREEN, not a layer below it.
 * Text is checked through `visibleText` — tag stripping: "a lock blind to text in
 * an attribute" has already been caught in this project (a hint in `title=` was
 * counted as on-screen text).
 *
 * ⚠ WHY VIEWS ARE LOCKED, NOT PANELS THROUGH THE STORE. On a server render a
 * component reading zustand returns the INITIAL state — recorded in
 * `distribution-panel.test.ts` and confirmed here: a panel given a network with
 * a return edge printed the start network of one station. A lock on such a
 * panel would check the start screen whatever the store holds. So the content
 * is checked on pure Views, and the WIRING of wrappers — in a separate block
 * below (on the initial state, where a server render is honest).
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
    // a question, not only a label: an acceptance field without a criterion gets filled with a wish
    expect(t).toContain('по какому признаку видно, что работа принята');
    expect(t).toContain('что появляется на выходе этой работы');
  });

  it('счётчик заполненности — ЧИСЛОМ, и он считает заполненное', () => {
    expect(editor(reworkNet())).toContain('заполнено 0 из 5');
    const filled = setBusinessInfo(reworkNet(), 'S1', { title: 'Приёмка заявок', outcome: 'Заявка в системе' });
    expect(editor(filled)).toContain('заполнено 2 из 5');
  });

  /**
   * An entered value lives in the `value` ATTRIBUTE, and `visibleText` strips
   * attributes — rightly so (a lock reading `title=` has already lied in this
   * project). So this is the only place where the check goes over raw markup:
   * we check that the value stands in the input's `value`, not in the
   * `placeholder` hint.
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
    // an empty field does not get a value with garbage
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
 * METRICS EXPORT ON SCREEN. The defect here is not "the function computed the wrong
 * thing" but "a plausible number appeared on a manager's map", so exactly what a
 * person reads before the button is locked: why there are no numbers, which
 * numbers will go, into which slot and BY WHICH run they were obtained.
 */
describe('справочник направлений виден на экране', () => {
  /**
   * The on-screen part of the `branch` boundary: if a person does not see WHOSE
   * directory is in effect, they will pick a branch from the default six and not
   * learn that their tenant has no such domain — the node will go to "system",
   * which may not exist either, and the GPI domain editor will start answering 409.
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
    // the default branches are no longer in the list — otherwise the choice would again miss the tenant
    expect(t).not.toContain('Маркетинг');
  });
});

describe('панель выгрузки показывает числа замера и их провенанс', () => {
  const measured = (netArg = reworkNet(), slot: 'baseline' | 'current' = 'current'): GpiMetricsPayload => {
    const cfg = toNetworkCfg(netArg);
    // telemetry is mandatory: the volume is computed from the REAL node output (the output series)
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
    // and the button honestly says it will go without numbers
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
   * THE LOCK WAS REWRITTEN AFTER A MUTATION. The earlier one checked `toContain('—')` and was blind:
   * a dash is also present in the explanations on the page, so replacing the dash
   * with a zero ("0.0" instead of "—") passed green. And that is exactly the defect
   * this export guards against: in GPI a zero means "no losses" and is painted green.
   * Now table CELLS are counted: two nodes have no measured losses and manual
   * hours — exactly four dashes, and not a single cell with a zero.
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
 * WIRING. A lock on a View does not prove that someone draws the View: the
 * project has been burnt by exactly this ("the code exists" ≠ "it is visible").
 * Here we check that the wrappers stand in the real panels — on the INITIAL
 * store state, where a server render is honest.
 */
describe('секции подключены к реальным панелям', () => {
  it('инспектор станции содержит секцию бизнес-описания', () => {
    /*
     * The section is COLLAPSED (1193px of the 4032px left column — a third of the
     * scroll for an export to the GPI map that has nothing to do with training),
     * so `visibleText` does not count its content as printed — it cuts
     * `details` out whole, and rightly so: text under the fold is not printed.
     * The lock guards REACHABILITY: the heading in the collapse header is visible,
     * the form and its fields are in the inspector markup and open with one click.
     */
    const html = renderToStaticMarkup(createElement(Inspector));
    expect(html).toContain('🏷 Бизнес-описание');
    expect(html).toContain('заполнено 0 из 5');
    expect(html).toContain('Приёмка');
    // a collapse, not hiding: a person cannot open `hidden`/`display:none`
    const i = html.indexOf('🏷 Бизнес-описание');
    const open = html.lastIndexOf('<details', i);
    expect(open, 'секция обязана лежать в раскрывающемся блоке').toBeGreaterThan(0);
    expect(html.slice(open, i)).toContain('<summary');
    expect(html.slice(open, i)).not.toMatch(/hidden|display:\s*none/);
  });

  /**
   * A MUTATION SURVIVED: "the inspector takes GPI_BRANCHES instead of the tenant
   * directory" passed green — the locks stood on the pure View, and nobody
   * checked the WIRING of the wrapper to the store.
   *
   * Why the lock is on the SOURCE, not on a render: under a server render zustand
   * returns the INITIAL state whatever the store holds. Measured:
   * `setState({gpiDomains:[…]})` → `getState()` shows the domains, while the
   * component gets `null` through the hook. So "put into the store and render"
   * does not work here in principle, and the technique is the same as in
   * `capstone.test.ts` — the invariant is checked on the component text.
   */
  it('🔴 обёртка инспектора берёт направления ИЗ СТОРА, а не дефолтную шестёрку', () => {
    const src = readFileSync(resolve(process.cwd(), 'apps/web/src/components/SandboxPanel.tsx'), 'utf8');
    const wrapper = src.slice(src.indexOf('function BusinessEditor({ st }'), src.indexOf('/* ── таблица результатов'));
    expect(wrapper).toMatch(/useSandboxStore\(\(s\) => s\.gpiDomains\)/);
    expect(wrapper).toMatch(/useSandboxStore\(\(s\) => s\.gpiDomainsSource\)/);
    expect(wrapper).toMatch(/branches=\{branchesFor\(domains\)\}/);
    expect(wrapper).toMatch(/branchesSource=\{domainsSource\}/);
    // a default right in the wrapper = the tenant directory has no effect
    expect(wrapper).not.toMatch(/branches=\{GPI_BRANCHES\}/);
  });

  /**
   * A MUTATION SURVIVED: removing the "tenant has an empty map" guard passed green —
   * the guard lives in the file handler, which a test cannot reach (it needs the store and a File).
   * The same technique as with the inspector: a lock on the SOURCE (under a server render
   * zustand returns the initial state).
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
