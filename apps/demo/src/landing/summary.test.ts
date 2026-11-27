/**
 * ЗАМКИ НА ПРОДАЮЩУЮ СТРОКУ И КНОПКУ.
 *
 * Строка под картой — то место, где человек решает, идти ли в диагност.
 * Поэтому проверяется не «строка непустая», а что её числа сходятся с тем, что
 * ОДНОВРЕМЕННО нарисовано на карте: расхождение здесь читается как враньё, и
 * заметит его именно тот, кого мы уговариваем.
 */
import { describe, expect, it } from 'vitest';
import { nodeById, TREE_ZONES } from '../config/template-tree.js';
import { symptomById } from '../config/symptoms.js';
import { diagnose } from '../logic/diagnose.js';
import { LANDING_COPY, plural } from './copy-landing.js';
import { renderActions, renderMap, renderSummary, type MapState } from './render.js';

const пусто: MapState = { picked: [], focus: null, lang: 'ru' };
const БАЗА = 'https://diagnost.example.com/';

/** Что реально горит на карте — считаем по разметке, а не по функции рядом. */
function поКарте(html: string): { узлов: number; зон: number } {
  const зоны = new Set<string>();
  let узлов = 0;
  for (const m of html.matchAll(/class="om-hex pain-([1-3])[^"]*" data-node="([^"]+)"/g)) {
    узлов += 1;
    const зона = nodeById(m[2]!)?.zone;
    if (зона) зоны.add(зона);
  }
  return { узлов, зон: зоны.size };
}

describe('сводка под картой', () => {
  it('без выбора молчит', () => {
    expect(renderSummary(diagnose([]), пусто)).toBe('');
  });

  it('одна боль: её слова и охват — числа сходятся с картой', () => {
    const state: MapState = { ...пусто, picked: ['chat-leads'] };
    const d = diagnose(state.picked);
    const html = renderSummary(d, state);
    const карта = поКарте(renderMap(d, state));

    expect(html).toContain('om-summary');
    expect(html).toContain('data-pain="chat-leads"');
    expect(html, 'боль не названа её собственными словами').toContain('Заявки живут в личных чатах');
    // однострочник берётся из конфига диагноста, а не сочиняется здесь
    const начало = symptomById('chat-leads')!.meaning.slice(0, 40);
    expect(html).toContain(начало);
    expect(html, 'охват разошёлся с картой').toContain(
      `Задевает ${карта.узлов} ${plural(карта.узлов, ['участок', 'участка', 'участков'])}`,
    );
    expect(html).toContain(`в ${карта.зон} ${plural(карта.зон, ['зоне', 'зонах', 'зонах'])}`);
  });

  it('несколько болей: счёт копится и сходится с картой', () => {
    const state: MapState = { ...пусто, picked: ['chat-leads', 'manual-report', 'bus-factor'] };
    const d = diagnose(state.picked);
    const html = renderSummary(d, state);
    const карта = поКарте(renderMap(d, state));

    expect(html).toContain('om-reach-many');
    expect(html).toContain(`выбрано 3 ${plural(3, ['боль', 'боли', 'болей'])}`);
    expect(html).toContain(`задето ${карта.узлов} ${plural(карта.узлов, ['участок', 'участка', 'участков'])}`);
    expect(html).toContain(`${карта.зон} ${plural(карта.зон, ['зона', 'зоны', 'зон'])}`);
  });

  /**
   * 🔴 СКЛОНЕНИЕ — НЕ УКРАШЕНИЕ. Строка стоит там, где человек решает, верить
   * ли остальному; «задето 9 участок» подрывает ровно это.
   */
  it('русские формы согласованы с числом', () => {
    expect(plural(1, ['участок', 'участка', 'участков'])).toBe('участок');
    expect(plural(2, ['участок', 'участка', 'участков'])).toBe('участка');
    expect(plural(5, ['участок', 'участка', 'участков'])).toBe('участков');
    expect(plural(11, ['участок', 'участка', 'участков'])).toBe('участков');
    expect(plural(21, ['участок', 'участка', 'участков'])).toBe('участок');
    // 112 — «сто двенадцать»: вторая сотня не отменяет правила для 11–19
    expect(plural(112, ['участок', 'участка', 'участков'])).toBe('участков');
    expect(plural(22, ['участок', 'участка', 'участков'])).toBe('участка');
    expect(plural(0, ['участок', 'участка', 'участков'])).toBe('участков');
  });

  /**
   * 🔴 ЧИСЛО В СТРОКЕ ЗОНЫ СВЕРЯЕТСЯ С КАРТОЙ. Прежний замок проверял лишь
   * НАЛИЧИЕ цифры: ревью подменило счёт на «все узлы дерева», и «Зона
   * «Финансы» — 18 участков» (их три) прошло зелёным.
   */
  it('зона из ссылки описывается своей строкой, и число сходится с картой', () => {
    for (const z of TREE_ZONES) {
      const state: MapState = { ...пусто, zone: z.id };
      const html = renderSummary(diagnose([]), state);
      expect(html).toContain(`data-zone="${z.id}"`);
      expect(html).toContain(z.title);
      // считаем соты этой зоны по РАЗМЕТКЕ карты, а не той же функцией
      const карта = renderMap(diagnose([]), state);
      const своих = [...карта.matchAll(/data-node="([^"]+)"/g)].filter(
        (m) => nodeById(m[1]!)?.zone === z.id,
      ).length;
      expect(своих, `в зоне ${z.id} нет участков`).toBeGreaterThan(0);
      expect(html, `число участков зоны ${z.id} разошлось с картой`).toContain(String(своих));
    }
  });

  it('зона гасит остальную карту, а не подсвечивает всё подряд', () => {
    const html = renderMap(diagnose([]), { ...пусто, zone: 'money' });
    const свои = TREE_ZONES.length;
    expect(свои).toBeGreaterThan(1);
    const тусклых = (html.match(/ dim/g) ?? []).length;
    expect(тусклых, 'карта вне зоны не притушена').toBeGreaterThan(0);
    // участки самой зоны остаются яркими
    for (const n of ['cash', 'debts', 'margin']) {
      expect(html).toMatch(new RegExp(`class="om-hex pain-0 fix-[a-z]+" data-node="${n}"`));
    }
  });
});

describe('кнопка меняется вместе с выбором', () => {
  it('пустая карта зовёт на полную диагностику', () => {
    const html = renderActions(пусто, БАЗА, '#contact');
    expect(html).toContain(LANDING_COPY.ru.ctaFull);
    expect(html, 'пустой выбор тащит хвост в адрес').not.toContain('pain=');
  });

  it('одна боль (приход из видео) зовёт проверить остальное', () => {
    const html = renderActions({ ...пусто, picked: ['chat-leads'] }, БАЗА, '#contact');
    expect(html).toContain(LANDING_COPY.ru.ctaDeep);
    expect(html).toContain('pain=chat-leads');
  });

  it('две и больше — человек собрал картину, ему предлагают её забрать', () => {
    const html = renderActions({ ...пусто, picked: ['chat-leads', 'no-status'] }, БАЗА, '#contact');
    expect(html).toContain(LANDING_COPY.ru.ctaMap);
    expect(html, 'в диагност уехала не вся подборка').toContain('chat-leads,no-status');
  });

  it('метки источника доезжают до диагноста', () => {
    const html = renderActions(
      { ...пусто, picked: ['chat-leads'], utm: [['utm_source', 'youtube'], ['utm_campaign', 'v3']] },
      БАЗА,
      '#contact',
    );
    expect(html).toContain('utm_source=youtube');
    expect(html).toContain('utm_campaign=v3');
  });

  it('на английском и грузинском кнопка тоже меняется, а не остаётся русской', () => {
    for (const lang of ['en', 'ka'] as const) {
      const html = renderActions({ ...пусто, picked: ['chat-leads', 'no-status'], lang }, БАЗА, '#contact');
      expect(html).toContain(LANDING_COPY[lang].ctaMap);
      expect(/[А-Яа-яЁё]/.test(html), `кнопка осталась русской на ${lang}`).toBe(false);
    }
  });
});
