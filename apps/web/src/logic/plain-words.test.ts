/** By default the canvas shows words; notation appears in "Expert" mode. */
import { describe, it, expect } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { cvWord, nodeParamsText, sourceLabel, requestsWord, SINK_LABEL, PLAIN_LINE_LABEL, transitLabel } from './plain-words.js';
import { LensNodeView } from '../components/designer/layers-ui.js';
import { AppNavView } from '../App.js';
import type { LensView } from './layers/lens.js';

describe('слова вместо обозначений', () => {
  it('разброс словами: 0 / 0,3 / 1 / 2', () => {
    expect(cvWord(0)).toBe('без разброса');
    expect(cvWord(0.3)).toBe('малый разброс');
    expect(cvWord(1)).toBe('обычный разброс');
    expect(cvWord(2)).toBe('большой разброс');
  });
  it('параметры шага: время в единицах сети, разброс, люди; без единицы — «ед. времени» (как вход и сводка)', () => {
    expect(nodeParamsText({ serviceMean: 1.1, serviceCv: 1, servers: 2 }, 168, 0)).toBe('1,1 ч на заявку · обычный разброс · 2 исполн.');
    expect(nodeParamsText({ serviceMean: 0.5, serviceCv: 0, servers: 1, staffedBy: 'pool', inputCap: 3 }, undefined, 1))
      .toBe('0,5 ед. времени на заявку · без разброса · люди из пула · мест в очереди 3 · ⚑ 1 условно');
  });
  it('вход и выход: «Вход: 0,8 заявки в ч», «Выход»', () => {
    expect(sourceLabel(0.8, 168)).toBe('◍ Вход: 0,8 заявки в ч');
    expect(sourceLabel(0.8, undefined)).toBe('◍ Вход: 0,8 заявки в ед. времени');
    expect(SINK_LABEL).toBe('▣ Выход');
  });
  it('узел: подписи строк словами при plain, обозначения — без него (режим «Эксперт»)', () => {
    const view = { accent: 'ok', lines: [{ label: 'загрузка ρ', value: '40%' }, { label: 'ожидание Wq', value: '0,2' }], dots: [] } as unknown as LensView;
    const plain = renderToStaticMarkup(createElement(LensNodeView, { id: 'S1', params: 'x', view, selected: false, plain: true }));
    expect(plain).toContain(`<dt>${PLAIN_LINE_LABEL['загрузка ρ']}</dt>`);
    expect(plain).toContain('<dt>время в очереди</dt>');
    expect(plain).not.toContain('ρ');
    const expert = renderToStaticMarkup(createElement(LensNodeView, { id: 'S1', params: 'x', view, selected: false }));
    expect(expert).toContain('<dt>загрузка ρ</dt>');
  });
  it('шапка: переключатель «Эксперт» рядом с подсказками, состояние видно', () => {
    const off = renderToStaticMarkup(createElement(AppNavView, { view: 'designer', hints: true, net: 'черновик', mark: '', onGo: () => {}, onToggleHints: () => {}, expert: false }));
    expect(off).toMatch(/aria-pressed="false" aria-label="Эксперт: выкл"/);
    const on = renderToStaticMarkup(createElement(AppNavView, { view: 'designer', hints: true, net: 'черновик', mark: '', onGo: () => {}, onToggleHints: () => {}, expert: true }));
    expect(on).toMatch(/aria-pressed="true" aria-label="Эксперт: вкл"/);
  });
});

describe('ревью 07.11: подписи без лжи', () => {
  it('Wq — «время в очереди», а не «ждут» (не число людей)', () => {
    expect(PLAIN_LINE_LABEL['ожидание Wq']).toBe('время в очереди');
    expect(PLAIN_LINE_LABEL['ожидание']).toBe('время в очереди');
  });
  it('профиль λ(t) — вход без ложного числа; малые λ не округляются до нуля; склонение', () => {
    expect(sourceLabel(0.8, 168, true)).toBe('◍ Вход: поток меняется по часам (профиль)');
    expect(sourceLabel(0.004, 168)).toBe('◍ Вход: 0,004 заявки в ч');
    expect(sourceLabel(1, 168)).toBe('◍ Вход: 1 заявка в ч');
    expect(sourceLabel(5, 168)).toBe('◍ Вход: 5 заявок в ч');
    expect(requestsWord(2)).toBe('заявки');
    expect(requestsWord(11)).toBe('заявок');
    expect(requestsWord(21)).toBe('заявка');
  });
  it('разброс NaN / минус — «не задан», а не «без разброса»', () => {
    expect(cvWord(NaN)).toBe('разброс не задан');
    expect(cvWord(-1)).toBe('разброс не задан');
  });
});

describe('UX-аудит 07.11: узел-дорога словами', () => {
  it('имя, время в пути с единицей, разброс словами — без «cv=»', () => {
    expect(transitLabel({ id: 'T1', label: 'Доставка', meanTime: 2, cv: 0.3 }, 168)).toBe('🛣 Доставка · в пути 2 ч · малый разброс');
    expect(transitLabel({ id: 'T1', meanTime: 1.5, cv: 1 }, undefined)).toBe('🛣 T1 · в пути 1,5 ед. времени · обычный разброс');
    // an empty name or whitespace only — fall back to the id
    expect(transitLabel({ id: 'T1', label: '  ', meanTime: 2, cv: 1 }, 168)).toBe('🛣 T1 · в пути 2 ч · обычный разброс');
    expect(transitLabel({ id: 'T1', label: '', meanTime: 2, cv: 1 }, 168)).toBe('🛣 T1 · в пути 2 ч · обычный разброс');
    // a batch — it is visible that jobs wait for a departure
    expect(transitLabel({ id: 'T1', meanTime: 2, cv: 1, batch: { size: 10, period: 24 } }, 168)).toBe('🛣 T1 · в пути 2 ч · обычный разброс · партиями: уходит, когда набралось 10 или рейс (раз в 24 ч) (+ ждут отправки)');
    // the timeout is visible; the conditions are joined by "or" (the engine releases on the first one met)
    expect(transitLabel({ id: 'T1', meanTime: 2, cv: 1, batch: { timeout: 4 } }, 168)).toBe('🛣 T1 · в пути 2 ч · обычный разброс · партиями: уходит, когда прошло 4 ч с первой (+ ждут отправки)');
    expect(transitLabel({ id: 'T1', meanTime: 2, cv: 1, batch: {} }, 168)).toBe('🛣 T1 · в пути 2 ч · обычный разброс · партиями (+ ждут отправки)');
  });
});
