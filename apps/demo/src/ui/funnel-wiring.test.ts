/**
 * INTEGRATION TESTS: funnel events on buttons built in OTHER branches.
 *
 * Analytics, PDF/offer and "forward" were developed in parallel in three
 * branches, and nobody wired `track('pdf' | 'share' | 'offer')` — each stayed
 * within their own area. A seam like this does not fail in any single suite.
 *
 * Print and the offer line are hook-free and are checked behaviourally (a
 * mocked `track`, a call to the real handler). "Forward" uses hooks and the
 * repo has no DOM, so it is checked against the comment-stripped source
 * (weaker: it guards the spelling).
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
