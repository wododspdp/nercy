/**
 * REGRESSION TEST FOR BOTH BUTTON BRANCHES — INDEPENDENT OF TODAY'S CONFIG.
 *
 * 🔴 The test in `result-cta.test.ts` branches on `цель.kind` — correctly, but
 * it checks only the branch currently configured in `copy.ts`. In the
 * "messenger" branch `цель.label` and `COPY.cta.button` are the same value,
 * so replacing `{cta.label}` → `{COPY.cta.button}` is behaviourally
 * equivalent there and the mutation survives: on the day a handle is
 * configured, the main test of that file goes silent.
 *
 * Here the target is MOCKED, so both branches are always checked: the markup
 * must repeat what the logic named, not what is hard-coded nearby.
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
   * The markup has no right to "know" the label other than from the target: a
   * hard-coded string shows up exactly here — the target is named differently
   * from the constant nearby.
   */
  it('подпись не подменяется зашитой строкой', async () => {
    состояние.цель = { ...САЙТ, label: 'Разобрать карту' };
    expect(cta(await markup()).label).toBe('Разобрать карту');
  });
});
