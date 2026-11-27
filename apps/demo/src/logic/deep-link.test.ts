/**
 * ЗАМКИ НА ССЫЛКУ.
 *
 * Ссылки уезжают в видео и живут дольше кода, поэтому проверяется не «функция
 * что-то вернула», а свойства, на которые опирается человек с той стороны:
 * чужой slug не ломает страницу, состояние переживает круг «адрес → карта →
 * адрес», метки источника доезжают до диагноста как есть.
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
   * 🔴 ЧУЖОЙ SLUG — ЭТО НОРМА, А НЕ ОШИБКА. Старый ролик, опечатка, чужая
   * рассылка: страница обязана открыться, просто без отметок.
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
    // запятая остаётся читаемой: ссылку человек шлёт в мессенджер и читает глазами
    expect(url).toBe('https://diagnost.example.com/?pain=chat-leads,no-status');
    // и разбирается обратно — круг замкнулся
    expect(parseLink(new URL(url).search).pains).toEqual(['chat-leads', 'no-status']);
  });

  /**
   * 🔴 ЗАПЯТАЯ ЧИТАЕМАЯ. `URLSearchParams` кодирует её в `%2C` — формально верно,
   * но ссылку человек шлёт в мессенджер: `?pain=chat-leads%2Cmanual-report`
   * выглядит как ошибка (находка ревью).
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
   * 🔴 АДРЕС ПРИХОДИТ СНАРУЖИ. `mountOpsMap` вынесен глобалом на боевую
   * страницу; `new URL` на мусоре бросает исключение и убивает всю отрисовку
   * карты вместе с собой. Мусор обязан вернуться как есть — экранирование
   * дальше по пути делает разметка.
   */
  it('мусорный адрес не роняет карту и не становится ссылкой', () => {
    const мусор = '" onmouseover="window.__PWN=1" x="';
    expect(() => buildDiagnostUrl(мусор, ['chat-leads'])).not.toThrow();
    expect(buildDiagnostUrl(мусор, ['chat-leads'])).toBe('');
    expect(buildDiagnostUrl('', ['chat-leads'])).toBe('');
  });

  /**
   * 🔴 `javascript:` ПАРСИТСЯ КАК ВАЛИДНЫЙ АДРЕС, и экранирование кавычек от
   * него не спасает: опасна сама схема, браузер выполнит её при клике.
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
   * 🔴 БОЛЬ ГЛАВНЕЕ ЗОНЫ — НАХОДКА РЕВЬЮ. Вместе они давали экран, который врёт
   * в четыре голоса: сводка про зону, карта гасит всё вне неё, легенда под
   * картой называет задетые участки (включая потушенные), расклад справа
   * считает «6 из 18». Показываем что-то одно.
   */
  it('боль вытесняет зону: вместе они дают противоречивый экран', () => {
    const s = parseLink('?pain=chat-leads&zone=sales');
    expect(s.pains).toEqual(['chat-leads']);
    expect(s.zone, 'зона осталась вместе с болью').toBeNull();
    // и в адрес зона тоже не возвращается
    expect(selfQuery(['chat-leads'], 'sales')).not.toContain('zone=');
    // а сама по себе зона по-прежнему работает
    expect(parseLink('?zone=sales').zone).toBe('sales');
  });

  /**
   * 🔴 ЧУЖИЕ ПАРАМЕТРЫ НЕ ТЕРЯЮТСЯ — НАХОДКА РЕВЬЮ. Реклама приводит человека с
   * `gclid`/`fbclid`, автотегирование Google Ads не спрашивает разрешения.
   * Прежняя версия собирала адрес заново из одних наших ключей, и первый клик
   * по карте стирал атрибуцию: клик оплачен, источник потерян.
   */
  it('чужие параметры переживают клик по карте', () => {
    const пришёл = parseLink('?pain=chat-leads&gclid=abc123&ref=friend&utm_source=yt');
    expect(пришёл.extra.map(([k]) => k).sort()).toEqual(['gclid', 'ref', 'utm_source']);
    const адрес = selfQuery(['chat-leads', 'no-status'], null, пришёл.extra);
    expect(адрес, 'gclid стёрт').toContain('gclid=abc123');
    expect(адрес, 'ref стёрт').toContain('ref=friend');
    expect(адрес).toContain('utm_source=yt');
    // наши ключи не задваиваются
    expect(адрес.match(/pain=/g)).toHaveLength(1);
  });

  /**
   * 🔴 ЯЗЫК ЕДЕТ С ЧЕЛОВЕКОМ — НАХОДКА РЕВЬЮ. Грузиноязычный посетитель нажимал
   * кнопку на грузинской странице и попадал на русский диагност: язык хранится
   * у него в браузере, а не в ссылке.
   */
  it('язык страницы доезжает до диагноста', () => {
    const url = buildDiagnostUrl(БАЗА, ['chat-leads'], [], 'ka');
    expect(new URL(url).searchParams.get('lang')).toBe('ka');
    // без языка хвоста нет
    expect(buildDiagnostUrl(БАЗА, ['chat-leads'])).not.toContain('lang=');
  });

  /**
   * Каждый slug в отдельности обязан пережить круг: одна опечатка в конфиге —
   * и ссылка из видео на эту боль открывает пустую карту.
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
   * 🔴 «СМОТРИ ВОТ СЮДА» ПЕРЕСЫЛАЕТСЯ ССЫЛКОЙ. Ревью замерило: клик по соте
   * менял экран, но не адрес — кадр, который человек хочет показать коллеге,
   * передать было нельзя.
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
