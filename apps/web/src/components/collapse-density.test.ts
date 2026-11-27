/**
 * УПЛОТНЕНИЕ 2026-08-11: ЧТО УШЛО ПОД ⓘ, А ЧТО ОБЯЗАНО ОСТАТЬСЯ НА ВИДУ.
 *
 * ЗАМЕР ЖИВЬЁМ (CDP, окно 1536×914, правая колонка Конструктора после прогона).
 * Свёрнутой прозы в колонке было 1386 px на 15 блоков. Свернули три самых
 * дорогих, у которых ПОД прозой не лежит ни числа, ни вердикта:
 *
 *   • подпись про два p95 в итогах прогона — 176 px, самый крупный блок колонки;
 *   • пустой «Пул людей» — 76 px про то, чего в сети нет;
 *   • пустые «Правила запуска» — 94 px про то же.
 *
 * Итог замера: колонка 6413 → 6193 px, панель итогов 396 → 261 px, прокрутка до
 * полного показа итогов 533 → 312 px.
 *
 * 🔴 ГРАНИЦА, КОТОРУЮ СТЕРЕЖЁТ ЭТОТ ФАЙЛ. Сворачивать разрешено только
 * ОБЪЯСНЕНИЕ. Числа, вердикты, предупреждения и знаменатели — на виду всегда.
 * Здесь это проверяется `visibleText` (разметка БЕЗ содержимого `<details>` и
 * без атрибутов): `toContain` по полной разметке к разнице слеп по построению —
 * `<details>` держит спрятанное в DOM, а `title` держит текст, которого человек
 * не видит.
 *
 * Каждый случай заперт С ОБЕИХ сторон: что осталось видимым И что реально
 * свернулось. Односторонний замок зеленел бы и на «ничего не сворачивали», и на
 * «свернули всё вместе с числами».
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { visibleText } from './Why.js';
import { ResultsView, PoolEmptyNote, RulesEmptyNote } from './SandboxPanel.js';
import { useSandboxStore, SANDBOX_DEFAULTS, type SandboxRunResult } from '../sandbox-store.js';
import { SANDBOX_P95_NOTE } from '../logic/dist-view.js';
import { fmtMetric } from '../logic/sandbox.js';

const S = (): ReturnType<typeof useSandboxStore.getState> => useSandboxStore.getState();

describe('итоги прогона: оба p95 с ИМЕНАМИ на виду, разбор — под ⓘ', () => {
  let full: SandboxRunResult;
  let html: string;
  let vis: string;

  beforeAll(async () => {
    S().reset();
    useSandboxStore.setState({
      warmup: SANDBOX_DEFAULTS.warmup, horizon: SANDBOX_DEFAULTS.horizon, result: null,
    });
    await S().run();
    full = S().result!;
    html = renderToStaticMarkup(createElement(ResultsView, { result: full, origin: null }));
    vis = visibleText(html);
  });

  it('сцена не вырождена: прогон реальный и два p95 РАЗОШЛИСЬ', () => {
    // если бы числа совпадали, вся возня с двумя именами была бы ни о чём
    expect(full.leadDist.p95).toBeGreaterThan(0);
    expect(fmtMetric(full.leadP95, 1)).not.toBe(fmtMetric(full.leadDist.p95, 1));
  });

  it('🔴 ОБА числа и ОБА имени — на виду, без клика', () => {
    expect(vis).toContain('p95 ср.по репликациям=' + fmtMetric(full.leadP95, 1));
    expect(vis).toContain('p95 объединённой выборки=' + fmtMetric(full.leadDist.p95, 1));
  });

  /**
   * 🔴 ПОДПИСЬ `<summary>` — НЕ ЭКРАН. Первая версия правки несла этот факт в
   * подписи ⓘ, и замок покраснел: `visibleText` режет `<summary>` вместе с
   * содержимым. Оракул прав — у треугольника читается «тут что-то свёрнуто», а
   * не строка экрана, — поэтому факт вынесен ОТДЕЛЬНОЙ видимой строкой.
   */
  it('🔴 ФАКТ «величины разные и какая решает» — ВИДИМОЙ строкой, вне ⓘ', () => {
    // именно это спасает от «одно слово p95 на два разных числа»; спрятать
    // ЭТО за клик значило бы вернуть дефект, ради которого имена и разводили
    expect(vis).toContain('РАЗНЫЕ величины');
    expect(vis).toContain('вердикт SLO');
    expect(vis).toContain('ОБЪЕДИНЁННОЙ выборке');
  });

  it('🔴 а РАЗБОР (390 символов) действительно свернулся, а не остался лежать', () => {
    expect(html).toContain('ранжировать');          // из разметки не удалён — один клик
    expect(vis).not.toContain('ранжировать');       // но не занимает экран
    expect(vis).not.toContain('квантиль всех наблюдений сразу');
    expect(vis.length).toBeLessThan(visibleText(html.replace(/<\/?details[^>]*>|<\/?summary[^>]*>/g, '')).length);
  });

  it('🔴 знаменатель R и «DES = истина» из-под ⓘ НЕ уехали', () => {
    expect(vis).toContain('DES = истина');
    expect(vis).toContain('R=' + full.replications);
  });

  it('текст подписи целиком по-прежнему приходит из SANDBOX_P95_NOTE', () => {
    // мутация «печатать вместо подписи что-нибудь своё» иначе выживет
    expect(html).toContain(SANDBOX_P95_NOTE.slice(-40));
  });
});

describe('пустой «Пул людей»: факт на виду, обучение под ⓘ', () => {
  const html = renderToStaticMarkup(createElement(PoolEmptyNote));
  const vis = visibleText(html);

  it('🔴 ФАКТ состояния виден без клика — иначе непонятно, почему пусто', () => {
    expect(vis).toContain('Пула нет');
    expect(vis).toContain('servers');
  });

  it('🔴 обучающая проза свёрнута, но из разметки не выброшена', () => {
    expect(html).toContain('ДЕЛИТЬ исполнителей');
    expect(vis).not.toContain('ДЕЛИТЬ исполнителей');
    expect(vis).not.toContain('у каждого своя скорость');
  });

  /* Подпись ⓘ проверяется по ПОЛНОЙ разметке намеренно: `visibleText` режет
     `<summary>`, и «видимой» она по правилам проекта не считается. Требование
     к ней другое — она обязана существовать и называть содержимое, иначе клик
     делается наугад. */
  it('подпись ⓘ называет, что там лежит — иначе клик наугад', () => {
    expect(html).toContain('что даст общий пул');
  });
});

describe('пустые «Правила запуска»: факт на виду, обучение под ⓘ', () => {
  const html = renderToStaticMarkup(createElement(RulesEmptyNote));
  const vis = visibleText(html);

  it('🔴 ФАКТ состояния виден без клика', () => {
    expect(vis).toContain('Правил нет');
    expect(vis).toContain('заявки входят, как только приходят');
  });

  it('🔴 обучающая проза свёрнута, но из разметки не выброшена', () => {
    expect(html).toContain('незавершёнка перестаёт расти');
    expect(vis).not.toContain('незавершёнка перестаёт расти');
    expect(vis).not.toContain('НЕ ускоряет систему');
  });

  it('подпись ⓘ называет, что там лежит', () => {
    expect(html).toContain('что даст правило запуска');
  });
});
