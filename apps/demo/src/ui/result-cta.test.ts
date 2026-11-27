/**
 * ЗАМОК НА РАЗМЕТКУ КНОПКИ ПОД РАСЧЁТОМ.
 *
 * 🔴 ЗАВЕДЁН ПО РЕВЬЮ, КОТОРОЕ СЛОМАЛО ЭКРАН, НЕ УРОНИВ НИ ОДНОГО ТЕСТА.
 * Логика выбора канала была заперта в `contact.ts`, а разметку не проверял
 * никто: подмена подписи на `COPY.cta.button` возвращала кнопку «Написать в
 * Telegram», открывающую форму на странице, — ровно тот дефект, ради которого
 * правка делалась, — и 242 теста оставались зелёными. То же с `href`.
 *
 * 🔴 ЗАМОК ВЕТВИТСЯ ПО КАНАЛУ, А НЕ ПО СЕГОДНЯШНЕЙ НАСТРОЙКЕ. Второе ревью
 * нашло мину: первая редакция считала свойством ЭКРАНА то, что верно только
 * для ветки «страница» — и в день, когда владелец впишет handle (а комментарий
 * в `copy.ts` прямо велит это сделать), сюита покраснела бы на исправном коде,
 * с сообщением, которое ещё и врёт: «кнопка обещает мессенджер, а открывает
 * страницу». В мессенджер расчёт едет НАМЕРЕННО — там текст стоит в поле ввода
 * и человек его видит; в адресную строку не едет ничего.
 *
 * Экран рендерится статически (`renderToStaticMarkup`): эффекты не нужны —
 * кнопка присутствует в первом же кадре, и именно её видит человек.
 *
 * Файл назван `.test.ts`, а не `.tsx`, намеренно: корневой `vitest.config.ts`
 * собирает только файлы с окончанием `.test.ts`, и тест в `.tsx` не
 * запускался бы вовсе — молча, что для замка хуже его отсутствия.
 */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { COPY } from '../config/copy.js';
import { CURRENCIES } from '../config/estimates.js';
import { buildCtaTarget } from '../logic/contact.js';
import { estimate, type ScaleAnswers } from '../logic/estimate.js';
import { ResultScreen } from './ResultScreen.js';

const USD = CURRENCIES[0]!;
const scale: ScaleAnswers = { employees: 4, leads: 35, check: 1200, margin: 0.4, currency: USD };
const symptomIds = ['chat-leads', 'owner-decides-all', 'manual-report'];

function markup(): string {
  return renderToStaticMarkup(
    createElement(ResultScreen, {
      symptomIds,
      scale,
      onRestart: () => {},
      onBackToScale: () => {},
      refinements: {},
      onRefinements: () => {},
    }),
  );
}

/**
 * Разбор кнопки-ссылки. Порядок атрибутов и вложенные теги внутри подписи —
 * безобидные правки разметки: ревью показало, что жёсткий шаблон валит все
 * проверки с ложным «кнопки нет в разметке вовсе». Имя атрибута берётся по
 * границе, иначе `data-href` поймался бы вместо `href`.
 */
function cta(html: string): { href: string; label: string; target: string; rel: string } {
  const anchor = [...html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/g)].find((m) =>
    /(?:^|\s)class="[^"]*\bcta\b[^"]*"/.test(m[1]!),
  );
  expect(anchor, 'кнопки под расчётом нет в разметке вовсе').toBeDefined();
  const attrs = anchor![1]!;
  const at = (name: string): string =>
    new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(attrs)?.[1] ?? '';
  return {
    href: at('href'),
    label: anchor![2]!.replace(/<[^>]*>/g, '').trim(),
    target: at('target'),
    rel: at('rel'),
  };
}

describe('кнопка под расчётом в разметке', () => {
  const est = estimate(symptomIds, scale);
  const цель = buildCtaTarget(est, scale)!;

  it('сцена осмысленна: расчёт непуст и кнопке есть куда вести', () => {
    expect(est.lines.length, 'пустой расчёт — проверять было бы нечего').toBeGreaterThan(0);
    expect(цель, 'ни один адрес не задан — замок смотрел бы в пустоту').not.toBeNull();
  });

  it('в разметку уходит именно тот адрес, что собрала логика', () => {
    expect(cta(markup()).href).toBe(цель.href);
  });

  it('подпись в разметке — та, что назвала цель, а не зашитая', () => {
    const { label } = cta(markup());
    expect(label).toBe(цель.label);
    if (цель.kind === 'site') {
      expect(label, 'кнопка обещает мессенджер, а открывает страницу').not.toBe(COPY.cta.button);
    } else {
      expect(label, 'кнопка ведёт в мессенджер — так и должна называться').toBe(COPY.cta.button);
    }
  });

  /**
   * Переход в том же окне стирает расчёт: состояние живёт в памяти, возврата
   * к своим числам у человека нет. `noreferrer` назван отдельно и целиком:
   * именно он не даёт утечь адресу диагноста в логи принимающей стороны, а
   * проверка вхождением принимала и мусорное значение вроде `xnoopener-nope`.
   */
  it('открывается в новой вкладке, без доступа к открывшей странице и без Referer', () => {
    const { target, rel } = cta(markup());
    expect(target).toBe('_blank');
    const токены = rel.split(/\s+/);
    expect(токены, 'без noopener открытая вкладка получает доступ к этой').toContain('noopener');
    expect(токены, 'без noreferrer адрес диагноста уходит принимающей стороне').toContain('noreferrer');
  });

  /**
   * Обещание первого экрана («ничего не отправляется — считает ваш браузер»)
   * держится на выходе в DOM, а не только в логике. Для мессенджера обратное:
   * текст расчёта уходит НАМЕРЕННО и обязан быть на месте — иначе разговор
   * начнётся с «расскажите о себе».
   */
  it('в адресе из разметки расчёт есть ровно там, где задуман', () => {
    const открытым = decodeURIComponent(cta(markup()).href);
    if (цель.kind === 'site') {
      expect(открытым, 'сумма ушла в адресную строку').not.toContain('Вышло');
      expect(открытым, 'штат ушёл в адресную строку').not.toContain('В компании');
      for (const l of est.lines) {
        expect(открытым, `название проблемы «${l.title}» ушло в адресную строку`).not.toContain(l.title);
      }
    } else {
      expect(открытым, 'первое сообщение без цифр — разговор начнётся с нуля').toContain('Вышло');
    }
  });
});
