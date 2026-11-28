/**
 * LOCKS ON THE MAP DECISIONS.
 *
 * 🔴 ADDED AFTER THE WHOLE FEATURE COULD BE SWITCHED OFF WITH THE SUITE STAYING
 * GREEN. What is checked is not "the function was called" but the transitions
 * themselves: what checking an item does, what a repeated tap does, what
 * happens to the focus and the zone, and that the state really comes from the
 * link.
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
   * 🔴 A FOREIGN ID DOES NOT CHANGE THE STATE. The pain cards on the page and
   * the map config live in different files: a typo in the markup must neither
   * crash the section nor check something that does not exist.
   */
  it('неизвестный пункт не меняет ничего', () => {
    const s = togglePain({ ...пусто, picked: ['chat-leads'] }, 'leads-intake');
    expect(s.picked).toEqual(['chat-leads']);
    expect(знаемПункт('leads-intake')).toBe(false);
    expect(знаемПункт('chat-leads')).toBe(true);
  });

  /**
   * The selected node may have stopped being lit, and the zone highlight came
   * from the link — the visitor started choosing personally, so both go away.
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
   * 🔴 EXACTLY WHAT COULD BE SWITCHED OFF UNNOTICED: `picked: []` instead of
   * parsing the address. An arrival from a video link turned into an empty map,
   * and no test failed.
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
   * 🔴 `gclid` IS A TAG TOO. Google Ads auto-tagging does not ask permission
   * and sets exactly this one; it was preserved on the landing page and lost on
   * the transition to the diagnostic — right where the conversion is counted.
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
