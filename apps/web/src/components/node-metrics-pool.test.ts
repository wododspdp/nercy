/**
 * A lock against a FALSELY GREEN NUMBER: with a shared pool the engine returns
 * `rho = NaN` (the share of busy servers of a station does not exist — the servers do not
 * belong to it, people are shared between stations), while the panel printed `NaN.toFixed(2)` and
 * drew a fill bar. Reproduced on the sales-team case: PUSH1 `rho=NaN`, a queue of
 * 4739 cards, the engine verdict "diverges (ρ≥1)" — the node is saturated, while the screen
 * showed "busy=0.18" in green.
 *
 * REWRITTEN. The first version read the SOURCE TEXT of `NodeVisuals.tsx`
 * through `indexOf`/`toContain` and guarded the SPELLING, not the behaviour. Such a lock
 * is bypassed trivially: keep the string `Number.isFinite(state.rho)` but
 * put another quantity into it; leave the "utilisation undefined" text in a
 * dead branch; bring `toFixed` back by a neighbouring call the regex does not
 * mention. The project rules explicitly forbid counting that as a lock.
 *
 * Now the component itself is rendered (`renderToStaticMarkup`, the `node` environment) —
 * the same technique as `BalanceView` and `WarmupDiagnosisView`. JSX is not written
 * on purpose: the runner collects only `*.test.ts`.
 */
import { describe, it, expect } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NodeMetrics, QueueBar, type NodeHeat } from './NodeVisuals.js';
import { visibleText } from './Why.js';

const BASE: NodeHeat = { heat: null, live: false, rho: 0.42, qLen: 3.5, blocked: 0, fill: 0.42 };

const render = (patch: Partial<NodeHeat> = {}, extra?: string): string =>
  renderToStaticMarkup(createElement(NodeMetrics, { state: { ...BASE, ...patch }, extra }));

describe('обычная станция: число печатается', () => {
  it('ρ и очередь на экране, обе величины из состояния', () => {
    const html = render();
    expect(html).toContain('ρ=0.42');
    expect(html).toContain('Lq=3.5');
    expect(html).not.toContain('не определена');
  });

  it('в режиме записи подписи другие — это МОМЕНТ, а не итог', () => {
    const html = render({ live: true });
    expect(html).toContain('занят=0.42');
    expect(html).toContain('q=3.5');
  });

  it('нет ρ вовсе — строки нет (станция ещё не считалась)', () => {
    expect(render({ rho: undefined })).toBe('');
  });
});

describe('🔴 общий пул: величины НЕТ — и она не печатается', () => {
  it('вместо числа названа причина, а не «занят=NaN» и не ложный ноль', () => {
    const html = render({ rho: NaN });
    expect(html).toContain('загрузка не определена (общий пул)');
    expect(html).not.toContain('NaN');
    expect(html).not.toMatch(/ρ=|занят=/);
  });

  it('🔴 сказано, ПО ЧЕМУ судить, — В ВИДИМОМ ТЕКСТЕ, а не в подсказке', () => {
    /* The earlier version asserted a `toContain` of the queue word on the raw
       markup, while the word lived ONLY in `title` — the lock certified a line
       that is not on screen. Exactly the blind spot `visibleText` was built
       for. */
    const seen = visibleText(render({ rho: NaN, qLen: 4739 }));
    expect(seen).toContain('Lq=4739.0');
    expect(seen).toContain('судить по очереди');
  });

  it('бесконечность — тоже не число для экрана', () => {
    const html = render({ rho: Number.POSITIVE_INFINITY });
    expect(html).toContain('загрузка не определена');
    expect(html).not.toContain('Infinity');
  });

  it('строка приглушена — «нет величины» не должно выглядеть как показание', () => {
    expect(render({ rho: NaN })).toContain('muted');
  });
});

describe('🔴 строка «нет величины» не растит узел на холсте', () => {
  /* As one line the "judge by the queue" instruction grew the node from 318 to
     436 px and FULLY covered its neighbour (layout step 210 px, the node has no
     max-width, the text does not wrap). The node width follows the longest
     line — that is what we guard, not the total character count. */
  const longestLine = (html: string): number => Math.max(
    // lines in the visible text are separated by spaces left by the removed tags
    ...visibleText(html).split(/\s{2,}/).map((l) => l.trim().length),
  );

  it('самая длинная строка пулового узла не длиннее обычного', () => {
    const pool = longestLine(render({ rho: NaN, qLen: 4739 }));
    const plain = longestLine(render({ qLen: 4739 }));
    expect(pool).toBeGreaterThan(0);
    expect(pool).toBeLessThanOrEqual(Math.max(plain, 40));
  });

  it('указание не потерялось ради краткости — оно на второй строке', () => {
    const seen = visibleText(render({ rho: NaN, qLen: 4739 }));
    expect(seen).toContain('загрузка не определена (общий пул)');
    expect(seen).toContain('судить по очереди');
  });
});

describe('🔴 полоса заливки при неопределённой загрузке НЕ рисуется', () => {
  const bar = (fill: number): string =>
    renderToStaticMarkup(createElement(QueueBar, { heat: null, fill }));

  it('обычное заполнение даёт ширину в процентах', () => {
    expect(bar(0.42)).toContain('width:42%');
  });

  it('🔴 NaN не схлопывается в 0 % (это читалось бы как «пусто»)', () => {
    const html = bar(NaN);
    expect(html).not.toContain('width:0%');
    expect(html).not.toContain('NaN');
  });

  it('бесконечность тоже не рисуется', () => {
    expect(bar(Number.POSITIVE_INFINITY)).not.toContain('width:Infinity');
  });
});

describe('дополнение к строке', () => {
  it('extra доезжает до экрана, когда величина есть', () => {
    expect(render({}, 'Wq=1.23')).toContain('Wq=1.23');
  });
});
