/**
 * ЭКРАННЫЙ ЗАМОК НА ИНТЕРВАЛ (аудит 15.09 + независимое ревью).
 *
 * Считать интервал и не показать его — то же самое, что не считать. В этом
 * проекте так уже было: `task-graph::layout` умел рисовать дорогу, тест был
 * зелёным, а компонент лежал несмонтированным.
 *
 * 🔴 Ревью нашло здесь ДВЕ дыры сразу.
 *
 * 1. Числа репликаций и уровня «95 %» на экране НЕ БЫЛО — они стояли в атрибуте
 *    `title`, то есть под мышью. Правило проекта: подсказка при наведении — не
 *    текст на экране. Коммит при этом утверждал обратное.
 * 2. Мутация «спрятать интервал в `<span hidden style={{display:'none'}}>`»
 *    пережила ВСЕ ПЯТЬ прежних тестов: `visibleText` резал `<details>` и
 *    атрибуты, но был слеп к `hidden`/`display:none`. Инструмент починен
 *    (`stripHidden`), и на него здесь стоит ОТДЕЛЬНЫЙ замок — иначе экранные
 *    проверки снова опирались бы на инструмент, который никто не стережёт.
 */
import { describe, it, expect } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { P95Line } from './TaskDock.js';
import type { RunSummary } from '../logic/summary.js';
import { visibleText, stripHidden } from './Why.js';

const base: RunSummary = {
  kind: 'visible',
  pass: true,
  passRate: 1,
  p95: 8.2,
  p95Sd: 0.6,
  p95Ci: { lo: 7.6, hi: 8.8 },
  replications: 12,
  p95CiLevel: 0.95,
  slo: 10,
  cost: 200,
  budget: 300,
  withinBudget: true,
  stations: [],
  bottleneck: null,
};

const screen = (s: RunSummary): string => visibleText(renderToStaticMarkup(createElement(P95Line, { s })));

describe('строка вердикта показывает интервал, а не одно число', () => {
  it('границы интервала видны рядом с p95', () => {
    const t = screen(base);
    expect(t).toContain('8.2');
    expect(t).toContain('[7.6; 8.8]');
    expect(t).toContain('/ 10');
  });

  it('🔴 уровень и число репликаций НАПЕЧАТАНЫ, а не спрятаны в подсказке', () => {
    const t = screen(base);
    expect(t).toContain('95 %');
    expect(t).toContain('12 репликациям');
    /*
     * «Номинальные» — не украшение. Замер покрытия на тяжёлом хвосте
     * (`p95-interval.test.ts`) даёт 86…88 % при R=8 даже по собственной цели
     * интервала, а по стационарной истине при R=100 — 60 %. Обещать с экрана
     * ровно 95 % значило бы врать числом.
     */
    expect(t).toContain('номинальные');
  });

  it('🔴 сказано, ЧТО меряет интервал: разброс между репликациями, не истину', () => {
    const t = screen(base);
    expect(t).toContain('между репликациями');
    expect(t).toContain('смещение короткого прогона он не лечит');
  });

  it('🔴 когда SLO внутри интервала — сказано, что разница НЕ доказана', () => {
    const t = screen({ ...base, p95: 9.4, p95Ci: { lo: 8.1, hi: 11.2 }, slo: 10 });
    expect(t).toContain('SLO внутри интервала');
    expect(t).toContain('не доказана');
  });

  /*
   * 🔴 Симметрия оговорки. Прежнее условие (`hi > slo && p95 <= slo`) выдавало её
   * только «прошедшим»: сцена «точка ВЫШЕ SLO, но интервал накрывает SLO» молчала,
   * хотя «не прошли» там ровно так же не доказано. Прежний тест этого не ловил,
   * потому что брал интервал ЦЕЛИКОМ выше SLO — то есть сцену, где решено.
   */
  it('🔴 точка ВЫШЕ SLO, но интервал накрывает SLO — оговорка тоже обязана быть', () => {
    const t = screen({ ...base, pass: false, p95: 11.0, p95Ci: { lo: 9.0, hi: 13.0 }, slo: 10 });
    expect(t).toContain('SLO внутри интервала');
    expect(t).toContain('не доказана');
  });

  it('когда весь интервал ниже SLO — лишней оговорки нет', () => {
    const t = screen({ ...base, p95: 4.0, p95Ci: { lo: 3.5, hi: 4.6 }, slo: 10 });
    expect(t).not.toContain('не доказана');
  });

  it('когда интервал целиком выше SLO — тоже без оговорки: тут всё решено', () => {
    const t = screen({ ...base, pass: false, p95: 14.0, p95Ci: { lo: 12.9, hi: 15.1 }, slo: 10 });
    expect(t).not.toContain('не доказана');
  });

  it('узкое место по-прежнему называется, а доля реплик не потерялась', () => {
    const t = screen({ ...base, bottleneck: 'GATE', passRate: 0.83 });
    expect(t).toContain('GATE');
    expect(t).toContain('83%');
  });
});

/*
 * ДЕГРАДАЦИИ НА ЭКРАНЕ: воспроизведены ревьюером рендером и доезжали до человека
 * молча — «[NaN; NaN]», отрицательная нижняя граница, `p95 NaN`.
 */
describe('мало данных — сказано словами, а не показано как число', () => {
  it('🔴 интервала нет (R=1): вместо «[NaN; NaN]» написано, что его нет', () => {
    const t = screen({ ...base, p95Ci: { lo: NaN, hi: NaN }, replications: 1, p95Weak: { usable: 1, clampedAtZero: false } });
    expect(t).not.toContain('NaN');
    expect(t).toContain('интервала нет');
    expect(t).toContain('годных репликаций 1 из 1');
  });

  it('🔴 подрезка нулём названа, а не выдана за настоящую границу', () => {
    const t = screen({ ...base, p95: 21.0, p95Ci: { lo: 0, hi: 55.4 }, replications: 3, p95Weak: { usable: 3, clampedAtZero: true } });
    expect(t).toContain('нижняя граница упёрлась в ноль');
  });

  it('🔴 реплики без выходов посчитаны вслух', () => {
    const t = screen({ ...base, replications: 20, p95Weak: { usable: 17, clampedAtZero: false } });
    expect(t).toContain('годных репликаций 17 из 20');
  });

  it('p95 без единой годной реплики не печатается числом', () => {
    const t = screen({ ...base, p95: NaN, p95Ci: { lo: NaN, hi: NaN }, replications: 2, p95Weak: { usable: 0, clampedAtZero: false } });
    expect(t).not.toContain('NaN');
    expect(t).toContain('—');
  });
});

/*
 * ЗАМОК НА САМ ИНСТРУМЕНТ. Без него экранные проверки выше опираются на
 * `visibleText`, про который ревью показало, что он врал: мутация «спрятать
 * интервал» прошла мимо всех пяти тестов.
 */
describe('visibleText не считает видимым то, что спрятано', () => {
  it('🔴 `hidden` и `display:none` вырезаются вместе с содержимым', () => {
    expect(visibleText('<span>ВИДНО</span><span hidden>СПРЯТАНО</span>')).not.toContain('СПРЯТАНО');
    expect(visibleText('<span style="display:none">СПРЯТАНО</span>')).not.toContain('СПРЯТАНО');
    expect(visibleText('<span style="visibility: hidden">СПРЯТАНО</span>')).not.toContain('СПРЯТАНО');
    expect(visibleText('<span>ВИДНО</span><span hidden>СПРЯТАНО</span>')).toContain('ВИДНО');
  });

  it('🔴 режется ПАРНЫЙ тег, а не первый попавшийся: текст ПОСЛЕ вложенности виден', () => {
    const t = stripHidden('<div hidden><span>А</span>Б</div>ПОСЛЕ');
    expect(t).not.toContain('А');
    expect(t).not.toContain('Б');
    expect(t).toContain('ПОСЛЕ');
  });

  it('`aria-hidden` НЕ прячет: такой элемент на экране виден', () => {
    expect(visibleText('<span aria-hidden="true">ВИДНО</span>')).toContain('ВИДНО');
  });

  it('`>` внутри значения атрибута не сбивает разбор', () => {
    const t = visibleText('<span title="стоимость > бюджета" hidden>СПРЯТАНО</span>ВИДНО');
    expect(t).not.toContain('СПРЯТАНО');
    expect(t).toContain('ВИДНО');
  });

  it('🔴 строка вердикта НЕ прячет интервал: мутация «в hidden-спан» обязана умереть', () => {
    const html = renderToStaticMarkup(createElement(P95Line, { s: base }));
    expect(html).not.toMatch(/hidden|display\s*:\s*none/i);
    expect(visibleText(html)).toContain('[7.6; 8.8]');
  });
});

/** разметка вокруг тегов даёт лишние пробелы — сверяем по схлопнутым */
const flat = (s: RunSummary): string => screen(s).replace(/\s+/g, ' ');

describe('🔴 строка вердикта называет потери (проверка 17.09)', () => {
  it('доля потерь и лимит напечатаны, превышение объяснено', () => {
    const t = flat({ ...base, pass: false, passRate: 0, loss: { count: 330, share: 0.408, maxAllowed: 0 } });
    expect(t).toContain('потеряно 40.8% спроса');
    expect(t).toContain('лимит 0.0%');
    expect(t).toContain('не засчитаны');
  });

  it('потери в пределах лимита — названы, но без обвинения', () => {
    const t = flat({ ...base, loss: { count: 4, share: 0.008, maxAllowed: 0.01 } });
    expect(t).toContain('потеряно 0.8% спроса');
    expect(t).not.toContain('не засчитаны');
  });

  it('без потерь строки о потерях нет', () => {
    expect(flat(base)).not.toContain('потеряно');
  });
});
