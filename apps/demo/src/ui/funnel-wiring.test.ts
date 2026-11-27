/**
 * ЗАМОК НА СТЫК: события воронки у кнопок, сделанных ДРУГИМИ ветками.
 *
 * Аналитика, PDF/оффер и «переслать» делались параллельно в трёх ветках, и
 * `track('pdf' | 'share' | 'offer')` не подключил ни один исполнитель — каждый
 * держался своей зоны. Такой стык не краснеет ни в одном наборе по отдельности.
 *
 * Печать и строка оффера — без хуков: проверяются поведенчески (подменённый
 * `track`, вызов настоящего обработчика). «Переслать» на хуках, DOM в репо
 * нет — там сверка кода без комментариев (слабее, стережёт написание).
 */
import { readFileSync } from 'node:fs';
import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const calls: string[] = [];
vi.mock('../logic/track.js', async (orig) => ({
  ...(await orig<typeof import('../logic/track.js')>()),
  track: (e: string) => {
    calls.push(e);
  },
}));
vi.mock('../config/offer.js', async (orig) => ({
  ...(await orig<typeof import('../config/offer.js')>()),
  OFFER: { price: '$900', url: 'https://example.com/map' },
}));

const { OfferLine, printPage } = await import('./OfferBlock.js');

function find(n: ReactNode, tag: string, out: ReactElement[] = []): ReactElement[] {
  if (Array.isArray(n)) n.forEach((x) => find(x, tag, out));
  else if (isValidElement(n)) {
    if (n.type === tag) out.push(n);
    find((n.props as { children?: ReactNode }).children, tag, out);
  }
  return out;
}

beforeEach(() => {
  calls.length = 0;
});

describe('воронка у кнопок соседних веток', () => {
  it("печать шлёт 'pdf'", () => {
    printPage();
    expect(calls).toEqual(['pdf']);
  });

  it("ссылка платной ступени шлёт 'offer'", () => {
    const links = find(OfferLine({}), 'a');
    expect(links).toHaveLength(1);
    (links[0]!.props as { onClick: () => void }).onClick();
    expect(calls).toEqual(['offer']);
  });

  it("«переслать» шлёт 'share' в обработчике нажатия", () => {
    const src = readFileSync(new URL('./ShareResult.tsx', import.meta.url), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/.*$/gm, '');
    expect(src).toMatch(/const onShare = \(\): void => \{[^}]*track\('share'\);/);
  });
});
