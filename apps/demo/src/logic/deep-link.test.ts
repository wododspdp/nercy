/**
 * LOCKS ON THE LINK.
 *
 * Links end up in videos and outlive the code, so we test not "the function
 * returned something" but the properties the person on the other side relies
 * on: an unknown slug does not break the page, state survives the round trip
 * "URL → map → URL", and source tags reach the diagnostic unchanged.
 */
import { describe, expect, it } from 'vitest';
import { SYMPTOMS } from '../config/symptoms.js';
import { TREE_ZONES } from '../config/template-tree.js';
import { buildDiagnostUrl, parseLink, selfQuery } from './deep-link.js';

const БАЗА = 'https://diagnost.example.com/';

describe('разбор адреса', () => {
  it('берёт одну боль', () => {
    expect(parseLink('?pain=chat-leads').pains).toEqual(['chat-leads']);
  });

  it('берёт несколько болей через запятую и хранит порядок', () => {
    expect(parseLink('?pain=no-status,chat-leads').pains).toEqual(['no-status', 'chat-leads']);
  });

  /**
   * 🔴 AN UNKNOWN SLUG IS NORMAL, NOT AN ERROR. An old video, a typo, someone
   * else's mailing: the page must open, just without marks.
   */
  it('молча отбрасывает неизвестное и не роняет остальное', () => {
    const s = parseLink('?pain=leads-intake,chat-leads,,%20');
    expect(s.pains).toEqual(['chat-leads']);
    expect(parseLink('?pain=').pains).toEqual([]);
    expect(parseLink('').pains).toEqual([]);
    expect(parseLink('?zone=нет-такой').zone).toBeNull();
  });

  it('дубликат в адресе не отмечает дважды', () => {
    expect(parseLink('?pain=chat-leads,chat-leads').pains).toEqual(['chat-leads']);
  });

  it('берёт зону, если она есть в дереве', () => {
    expect(parseLink('?zone=money').zone).toBe('money');
    expect(parseLink('?zone=finance').zone).toBeNull();
  });

  it('собирает метки источника и не трогает остальные параметры', () => {
    const s = parseLink('?pain=chat-leads&utm_source=youtube&utm_campaign=video-3&ref=friend');
    expect(s.utm).toEqual([
      ['utm_source', 'youtube'],
      ['utm_campaign', 'video-3'],
    ]);
  });
});

describe('адрес диагноста', () => {
  it('несёт выбранные боли тем же параметром', () => {
    const url = buildDiagnostUrl(БАЗА, ['chat-leads', 'no-status']);
    // the comma stays readable: people send the link in a messenger and read it by eye
    expect(url).toBe('https://diagnost.example.com/?pain=chat-leads,no-status');
    // and it parses back — the round trip is closed
    expect(parseLink(new URL(url).search).pains).toEqual(['chat-leads', 'no-status']);
  });

  /**
   * 🔴 THE COMMA IS READABLE. `URLSearchParams` encodes it as `%2C` — formally
   * correct, but people send the link in a messenger:
   * `?pain=chat-leads%2Cmanual-report` looks like an error.
   */
  it('в адресе стоит запятая, а не %2C', () => {
    expect(buildDiagnostUrl(БАЗА, ['chat-leads', 'no-status'])).not.toContain('%2C');
    expect(selfQuery(['chat-leads', 'no-status'], null)).not.toContain('%2C');
    expect(selfQuery(['chat-leads', 'no-status'], null)).toContain('chat-leads,no-status');
  });

  it('без выбора не тащит пустой хвост', () => {
    expect(buildDiagnostUrl(БАЗА, [])).toBe(БАЗА);
  });

  it('пробрасывает метки источника как есть', () => {
    const url = buildDiagnostUrl(БАЗА, ['chat-leads'], [['utm_source', 'youtube'], ['utm_medium', 'shorts']]);
    const q = new URL(url).searchParams;
    expect(q.get('utm_source')).toBe('youtube');
    expect(q.get('utm_medium')).toBe('shorts');
  });

  it('чужой slug не уезжает в диагност', () => {
    expect(buildDiagnostUrl(БАЗА, ['leads-intake'])).toBe(БАЗА);
  });

  /**
   * 🔴 THE URL COMES FROM OUTSIDE. `mountOpsMap` is exposed as a global on the
   * production page; `new URL` throws on garbage and kills the whole map render
   * with it. Garbage must come back as is — escaping further down the path is
   * done by the markup.
   */
  it('мусорный адрес не роняет карту и не становится ссылкой', () => {
    const мусор = '" onmouseover="window.__PWN=1" x="';
    expect(() => buildDiagnostUrl(мусор, ['chat-leads'])).not.toThrow();
    expect(buildDiagnostUrl(мусор, ['chat-leads'])).toBe('');
    expect(buildDiagnostUrl('', ['chat-leads'])).toBe('');
  });

  /**
   * 🔴 `javascript:` PARSES AS A VALID URL, and quote escaping does not help:
   * the scheme itself is dangerous, the browser executes it on click.
   */
  it('чужая схема отбрасывается целиком', () => {
    for (const адрес of ['javascript:alert(1)', 'data:text/html,<script>x</script>', 'file:///etc/passwd']) {
      expect(buildDiagnostUrl(адрес, ['chat-leads']), `схема ${адрес} прошла`).toBe('');
    }
    expect(buildDiagnostUrl('http://nercy.test/', [])).toBe('http://nercy.test/');
  });
});

describe('адрес самой страницы', () => {
  it('пустой выбор даёт пустую строку, а не хвост без значения', () => {
    expect(selfQuery([], null)).toBe('');
  });

  it('круг «выбор → адрес → выбор» ничего не теряет', () => {
    const выбор = ['chat-leads', 'manual-report', 'bus-factor'];
    const назад = parseLink(selfQuery(выбор, null, [['utm_source', 'tg']]));
    expect(назад.pains).toEqual(выбор);
    expect(назад.utm).toEqual([['utm_source', 'tg']]);
  });

  /**
   * 🔴 PAIN OUTRANKS ZONE. Together they produced a screen that lied four ways:
   * the summary talks about the zone, the map dims everything outside it, the
   * legend under the map names the affected areas (including dimmed ones), and
   * the breakdown on the right counts "6 of 18". We show only one of the two.
   */
  it('боль вытесняет зону: вместе они дают противоречивый экран', () => {
    const s = parseLink('?pain=chat-leads&zone=sales');
    expect(s.pains).toEqual(['chat-leads']);
    expect(s.zone, 'зона осталась вместе с болью').toBeNull();
    // and the zone does not return to the URL either
    expect(selfQuery(['chat-leads'], 'sales')).not.toContain('zone=');
    // while a zone on its own still works
    expect(parseLink('?zone=sales').zone).toBe('sales');
  });

  /**
   * 🔴 FOREIGN PARAMETERS ARE NOT LOST. Ads bring people in with `gclid`/`fbclid`;
   * Google Ads auto-tagging does not ask permission. An earlier version rebuilt
   * the URL from our own keys only, and the first click on the map erased the
   * attribution: the click was paid for, the source lost.
   */
  it('чужие параметры переживают клик по карте', () => {
    const пришёл = parseLink('?pain=chat-leads&gclid=abc123&ref=friend&utm_source=yt');
    expect(пришёл.extra.map(([k]) => k).sort()).toEqual(['gclid', 'ref', 'utm_source']);
    const адрес = selfQuery(['chat-leads', 'no-status'], null, пришёл.extra);
    expect(адрес, 'gclid стёрт').toContain('gclid=abc123');
    expect(адрес, 'ref стёрт').toContain('ref=friend');
    expect(адрес).toContain('utm_source=yt');
    // our keys are not duplicated
    expect(адрес.match(/pain=/g)).toHaveLength(1);
  });

  /**
   * 🔴 THE LANGUAGE TRAVELS WITH THE USER. A Georgian-speaking visitor clicked
   * the button on the Georgian page and landed on the Russian diagnostic: the
   * language was stored in their browser, not in the link.
   */
  it('язык страницы доезжает до диагноста', () => {
    const url = buildDiagnostUrl(БАЗА, ['chat-leads'], [], 'ka');
    expect(new URL(url).searchParams.get('lang')).toBe('ka');
    // no language — no suffix
    expect(buildDiagnostUrl(БАЗА, ['chat-leads'])).not.toContain('lang=');
  });

  /**
   * Every slug must survive the round trip individually: one typo in the config
   * and a video link to that pain opens an empty map.
   */
  it('каждая боль и каждая зона переживают круг по одному', () => {
    for (const s of SYMPTOMS) {
      expect(parseLink(selfQuery([s.id], null)).pains, `боль ${s.id} потерялась`).toEqual([s.id]);
    }
    for (const z of TREE_ZONES) {
      expect(parseLink(selfQuery([], z.id)).zone, `зона ${z.id} потерялась`).toBe(z.id);
    }
  });

  /**
   * 🔴 "LOOK RIGHT HERE" IS SHARED AS A LINK. Clicking a cell used to change the
   * screen but not the URL — the very frame a user wants to show a colleague
   * could not be passed on.
   */
  it('выбранный участок переживает круг, чужой отбрасывается', () => {
    const назад = parseLink(selfQuery(['chat-leads'], null, [], null, 'traffic'));
    expect(назад.node).toBe('traffic');
    expect(parseLink(selfQuery([], null, [], null, 'no-such-node')).node).toBeNull();
    expect(selfQuery(['chat-leads'], null), 'без участка хвоста нет').not.toContain('node=');
  });

  it('язык в адресе: русский по умолчанию хвоста не оставляет', () => {
    expect(selfQuery(['chat-leads'], null, [], 'ru')).not.toContain('lang=');
    expect(parseLink(selfQuery(['chat-leads'], null, [], 'ka')).lang).toBe('ka');
    expect(parseLink('?lang=de').lang, 'чужой язык не принимается').toBeNull();
  });

  it('slug не содержит того, что придётся кодировать в адресе', () => {
    for (const s of SYMPTOMS) {
      expect(s.id, `slug ${s.id} требует кодирования`).toMatch(/^[a-z0-9-]+$/);
    }
    for (const z of TREE_ZONES) {
      expect(z.id, `slug зоны ${z.id} требует кодирования`).toMatch(/^[a-z0-9-]+$/);
    }
  });
});
