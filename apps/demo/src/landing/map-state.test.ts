/**
 * ЗАМКИ НА РЕШЕНИЯ КАРТЫ.
 *
 * 🔴 ПОЯВИЛИСЬ ПОСЛЕ РЕВЬЮ, КОТОРОЕ ВЫКЛЮЧИЛО ФИЧУ ЦЕЛИКОМ И ОСТАЛОСЬ ЗЕЛЁНЫМ.
 * Проверяется не «функция вызвана», а сами переходы: что делает отметка пункта,
 * что делает повторное нажатие, что происходит с фокусом и зоной, и что
 * состояние действительно берётся из ссылки.
 */
import { describe, expect, it } from 'vitest';
import { parseLink } from '../logic/deep-link.js';
import { знаемПункт, stateFromLink, toggleNode, togglePain } from './map-state.js';
import type { MapState } from './render.js';

const пусто: MapState = { picked: [], focus: null, lang: 'ru' };

describe('отметка пункта', () => {
  it('первое нажатие отмечает, второе снимает', () => {
    const один = togglePain(пусто, 'chat-leads');
    expect(один.picked).toEqual(['chat-leads']);
    expect(togglePain(один, 'chat-leads').picked).toEqual([]);
  });

  it('порядок отметок сохраняется — он уезжает в ссылку', () => {
    const s = togglePain(togglePain(togglePain(пусто, 'no-status'), 'chat-leads'), 'bus-factor');
    expect(s.picked).toEqual(['no-status', 'chat-leads', 'bus-factor']);
  });

  /**
   * 🔴 ЧУЖОЙ ID НЕ МЕНЯЕТ СОСТОЯНИЕ. Карточки болей на странице и конфиг карты
   * живут в разных файлах: опечатка в разметке не должна ни ронять секцию, ни
   * отмечать несуществующее.
   */
  it('неизвестный пункт не меняет ничего', () => {
    const s = togglePain({ ...пусто, picked: ['chat-leads'] }, 'leads-intake');
    expect(s.picked).toEqual(['chat-leads']);
    expect(знаемПункт('leads-intake')).toBe(false);
    expect(знаемПункт('chat-leads')).toBe(true);
  });

  /**
   * Выбранный участок мог перестать гореть, а подсветка зоны пришла из ссылки —
   * человек начал выбирать сам, значит и то и другое уходит.
   */
  it('отметка снимает фокус участка и подсветку зоны', () => {
    const s = togglePain({ ...пусто, focus: 'traffic', zone: 'money' }, 'chat-leads');
    expect(s.focus).toBeNull();
    expect(s.zone).toBeNull();
  });

  it('исходное состояние не портится — возвращается новое', () => {
    const было: MapState = { ...пусто, picked: ['chat-leads'] };
    const стало = togglePain(было, 'no-status');
    expect(было.picked).toEqual(['chat-leads']);
    expect(стало.picked).toEqual(['chat-leads', 'no-status']);
  });
});

describe('нажатие на участок', () => {
  it('выбирает, повторное — снимает', () => {
    const s = toggleNode(пусто, 'traffic');
    expect(s.focus).toBe('traffic');
    expect(toggleNode(s, 'traffic').focus).toBeNull();
    expect(toggleNode(s, 'cash').focus).toBe('cash');
  });

  it('не трогает отмеченные пункты', () => {
    const s = toggleNode({ ...пусто, picked: ['chat-leads'] }, 'traffic');
    expect(s.picked).toEqual(['chat-leads']);
  });
});

describe('состояние из ссылки', () => {
  /**
   * 🔴 ИМЕННО ЭТО РЕВЬЮ И ВЫКЛЮЧИЛО: `picked: []` вместо разбора адреса. Приход
   * по ссылке из видео превращался в пустую карту, и ни один тест не падал.
   */
  it('боли из адреса становятся отмеченными', () => {
    const s = stateFromLink(пусто, parseLink('?pain=chat-leads,no-status'));
    expect(s.picked).toEqual(['chat-leads', 'no-status']);
    expect(s.focus, 'фокус не должен приезжать из ссылки').toBeNull();
  });

  it('зона из адреса подхватывается, метки источника сохраняются', () => {
    const s = stateFromLink(пусто, parseLink('?zone=money&utm_source=youtube'));
    expect(s.zone).toBe('money');
    expect(s.utm).toEqual([['utm_source', 'youtube']]);
  });

  /**
   * 🔴 `gclid` — ЭТО ТОЖЕ МЕТКА. Автотегирование Google Ads не спрашивает
   * разрешения и ставит именно его; ревью замерило, что он сохранялся на
   * лендинге и терялся на переходе в диагност — там, где считается конверсия.
   */
  it('в диагност уезжают все метки, а не только utm_*', () => {
    const s = stateFromLink(пусто, parseLink('?pain=chat-leads&gclid=G1&fbclid=F2&ref=friend&utm_source=yt'));
    const ключи = (s.utm ?? []).map(([k]) => k).sort();
    expect(ключи).toEqual(['fbclid', 'gclid', 'ref', 'utm_source']);
  });

  it('пустой адрес даёт пустую карту, а не мусор', () => {
    const s = stateFromLink(пусто, parseLink(''));
    expect(s.picked).toEqual([]);
    expect(s.zone).toBeNull();
    expect(s.utm).toEqual([]);
  });

  it('язык страницы не перебивается ссылкой', () => {
    const s = stateFromLink({ ...пусто, lang: 'ka' }, parseLink('?pain=chat-leads'));
    expect(s.lang).toBe('ka');
  });
});
