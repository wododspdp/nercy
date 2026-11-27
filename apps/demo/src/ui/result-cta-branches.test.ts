/**
 * ЗАМОК НА ОБЕ ВЕТКИ КНОПКИ — НЕЗАВИСИМО ОТ СЕГОДНЯШНЕЙ НАСТРОЙКИ.
 *
 * 🔴 ЗАВЕДЁН ПО ТРЕТЬЕМУ РЕВЬЮ. Замок в `result-cta.test.ts` ветвится по
 * `цель.kind` — и это правильно, но проверяет он ровно ту ветку, которая
 * настроена в `copy.ts` сейчас. В ветке «мессенджер» `цель.label` и
 * `COPY.cta.button` — одно и то же значение, поэтому подмена
 * `{cta.label}` → `{COPY.cta.button}` там поведенчески эквивалентна и
 * мутация выживает: в день, когда владелец впишет handle, главный замок файла
 * замолчит.
 *
 * Здесь цель ПОДМЕНЯЕТСЯ, поэтому обе ветки проверяются всегда: разметка
 * обязана повторять то, что назвала логика, а не то, что зашито рядом.
 */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CURRENCIES } from '../config/estimates.js';
import type { CtaTarget } from '../logic/contact.js';
import type { ScaleAnswers } from '../logic/estimate.js';

const состояние = vi.hoisted(() => ({ цель: null as CtaTarget | null }));

vi.mock('../logic/contact.js', async (importOriginal) => {
  const настоящий = await importOriginal<typeof import('../logic/contact.js')>();
  return { ...настоящий, buildCtaTarget: () => состояние.цель };
});

const USD = CURRENCIES[0]!;
const scale: ScaleAnswers = { employees: 4, leads: 35, check: 1200, margin: 0.4, currency: USD };

const САЙТ: CtaTarget = {
  kind: 'site',
  href: 'https://example.com/?from=diagnost#contact',
  label: 'Обсудить задачу',
};
const МЕССЕНДЖЕР: CtaTarget = {
  kind: 'telegram',
  href: 'https://t.me/probe?text=%D0%BF%D1%80%D0%BE%D0%B1%D0%B0',
  label: 'Написать в Telegram',
};

async function markup(): Promise<string> {
  const { ResultScreen } = await import('./ResultScreen.js');
  return renderToStaticMarkup(
    createElement(ResultScreen, {
      symptomIds: ['chat-leads', 'owner-decides-all'],
      scale,
      onRestart: () => {},
      onBackToScale: () => {},
      refinements: {},
      onRefinements: () => {},
    }),
  );
}

function cta(html: string): { href: string; label: string } {
  const anchor = [...html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/g)].find((m) =>
    /(?:^|\s)class="[^"]*\bcta\b[^"]*"/.test(m[1]!),
  );
  expect(anchor, 'кнопки под расчётом нет в разметке').toBeDefined();
  return {
    href: /(?:^|\s)href="([^"]*)"/.exec(anchor![1]!)?.[1] ?? '',
    label: anchor![2]!.replace(/<[^>]*>/g, '').trim(),
  };
}

describe('разметка повторяет цель в обеих ветках', () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it('ветка «страница»: адрес и подпись взяты у цели', async () => {
    состояние.цель = САЙТ;
    const { href, label } = cta(await markup());
    expect(href).toBe(САЙТ.href);
    expect(label).toBe(САЙТ.label);
  });

  it('ветка «мессенджер»: адрес и подпись взяты у цели', async () => {
    состояние.цель = МЕССЕНДЖЕР;
    const { href, label } = cta(await markup());
    expect(href).toBe(МЕССЕНДЖЕР.href);
    expect(label).toBe(МЕССЕНДЖЕР.label);
  });

  /**
   * Разметка не имеет права «знать» подпись помимо цели: подстановка зашитой
   * строки видна ровно здесь — цель называется иначе, чем константа рядом.
   */
  it('подпись не подменяется зашитой строкой', async () => {
    состояние.цель = { ...САЙТ, label: 'Разобрать карту' };
    expect(cta(await markup()).label).toBe('Разобрать карту');
  });
});
