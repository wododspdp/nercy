/**
 * Замок против ЛОЖНО-ЗЕЛЁНОГО ЧИСЛА: при общем пуле движок возвращает
 * `rho = NaN` (доля занятых приборов станции не существует — приборы ей не
 * принадлежат, людей делят станции), а панель печатала `NaN.toFixed(2)` и
 * рисовала полосу заливки. Репро с sales-team case: PUSH1 `rho=NaN`, очередь
 * 4739 карточек, вердикт движка «расходится (ρ≥1)» — узел насыщен, а на экране
 * «занят=0.18» зелёным.
 *
 * 🔴 ПЕРЕПИСАН (Ф52). Первая версия читала ИСХОДНЫЙ ТЕКСТ `NodeVisuals.tsx`
 * через `indexOf`/`toContain` и стерегла НАПИСАНИЕ, а не поведение. Такой замок
 * обходится тривиально: сохранить строку `Number.isFinite(state.rho)`, но
 * подставить в неё другую величину; оставить текст «загрузка не определена» в
 * мёртвой ветке; вернуть `toFixed` соседним вызовом, которого регулярка не
 * упоминает. Реестр правил проекта прямо запрещает считать такое замком.
 *
 * Теперь рендерится сам компонент (`renderToStaticMarkup`, окружение `node`) —
 * тот же приём, что у `BalanceView` и `WarmupDiagnosisView`. JSX не пишется
 * намеренно: раннер собирает только `*.test.ts`.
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
    /* Ревью Ф52: прежняя версия ассертила `toContain('очередь')` по сырой
       разметке, а слово жило ТОЛЬКО в `title` — замок сертифицировал строку,
       которой на экране нет. Ровно та слепая зона, ради которой в этой же фазе
       и построили `visibleText`. */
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
  /* Ревью Ф52: указание «судить по очереди» одной строкой растило узел с 318 до
     436 px и ПОЛНОСТЬЮ накрывало соседа (шаг раскладки 210 px, у узла нет
     max-width, текст не переносится). Ширина узла берётся по самой длинной
     строке — её и стережём, а не общее число символов. */
  const longestLine = (html: string): number => Math.max(
    // строки в видимом тексте разделены пробелами от снятых тегов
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
