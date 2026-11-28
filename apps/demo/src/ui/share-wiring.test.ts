/**
 * REGRESSION TESTS FOR CALL SITES: the `Diagnostic` root and the "Forward"
 * button in action.
 *
 * Mutations survived exactly where the pure functions were already locked but
 * their call site was not: `withResult: seenResult` → `true` and an `href`
 * without `#` failed nothing (a test on a function is not a test on the
 * feature).
 *
 * The repo has no DOM, so a tiny hooks environment stands in for React: the
 * same rules (state by call order, effects on dependency change), the root is
 * called as a function, and child screens remain elements from whose props
 * the test takes the REAL handlers and invokes them. The URL is written by a
 * fake `history.replaceState` which, like a browser, throws SecurityError on
 * an attempt to move the URL to a foreign origin.
 */
import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

interface Slot {
  value?: unknown;
  deps?: readonly unknown[];
}
const hooks = { slots: [] as Slot[], i: 0, effects: [] as Array<() => void>, dirty: false };

function changed(prev: readonly unknown[] | undefined, next: readonly unknown[] | undefined): boolean {
  if (!prev || !next) return true;
  return next.some((d, j) => !Object.is(d, prev[j]));
}

vi.mock('react', async (orig) => {
  const real = await orig<typeof import('react')>();
  function useState<T>(init: T | (() => T)): [T, (v: T | ((c: T) => T)) => void] {
    const k = hooks.i++;
    if (!hooks.slots[k]) hooks.slots[k] = { value: typeof init === 'function' ? (init as () => T)() : init };
    const slot = hooks.slots[k]!;
    const set = (v: T | ((c: T) => T)): void => {
      const next = typeof v === 'function' ? (v as (c: T) => T)(slot.value as T) : v;
      if (!Object.is(next, slot.value)) {
        slot.value = next;
        hooks.dirty = true;
      }
    };
    return [slot.value as T, set];
  }
  function useMemo<T>(fn: () => T, deps: readonly unknown[]): T {
    const k = hooks.i++;
    const slot = hooks.slots[k];
    if (!slot || changed(slot.deps, deps)) hooks.slots[k] = { value: fn(), deps };
    return hooks.slots[k]!.value as T;
  }
  function useCallback<T>(fn: T, deps: readonly unknown[]): T {
    return useMemo(() => fn, deps);
  }
  function useEffect(fn: () => void, deps?: readonly unknown[]): void {
    const k = hooks.i++;
    const slot = hooks.slots[k];
    if (!slot || changed(slot.deps, deps)) {
      hooks.slots[k] = { deps };
      hooks.effects.push(fn);
    }
  }
  return { ...real, default: real, useState, useMemo, useCallback, useEffect };
});

const { Diagnostic } = await import('../Diagnostic.js');
const { ResultScreen } = await import('./ResultScreen.js');
const { ScaleScreen } = await import('./ScaleScreen.js');
const { SymptomsScreen } = await import('./SymptomsScreen.js');
const { ShareResult } = await import('./ShareResult.js');
const { refineChoices } = await import('../logic/result-link.js');

const ORIGIN = 'https://diagnost.example.com';

/** Fake browser: URL, `replaceState` with an origin check, a log of writes. */
function installWindow(href: string): { writes: string[]; loc: URL } {
  const loc = new URL(href);
  const writes: string[] = [];
  const g = globalThis as Record<string, unknown>;
  g.window = {
    get location() {
      return {
        href: loc.href,
        origin: loc.origin,
        pathname: loc.pathname,
        search: loc.search,
        hash: loc.hash,
      };
    },
    history: {
      replaceState: (_s: unknown, _t: string, url: string) => {
        const next = new URL(url, loc.href);
        if (next.origin !== loc.origin) {
          throw Object.assign(new Error(`SecurityError: ${url}`), { name: 'SecurityError' });
        }
        writes.push(url);
        loc.href = next.href;
      },
    },
    scrollTo: () => {},
  };
  return { writes, loc };
}

/** One "render": root → effects → repeat while the state keeps changing. */
function render<P>(component: (p: P) => ReactNode, props: P): ReactNode {
  let tree: ReactNode = null;
  for (let pass = 0; pass < 20; pass++) {
    hooks.i = 0;
    hooks.dirty = false;
    tree = component(props);
    const effects = hooks.effects.splice(0);
    effects.forEach((fn) => fn());
    if (!hooks.dirty) return tree;
  }
  throw new Error('рендер не сошёлся за 20 проходов');
}

function findByType(n: ReactNode, type: unknown): ReactElement | null {
  if (Array.isArray(n)) {
    for (const x of n) {
      const r = findByType(x, type);
      if (r) return r;
    }
    return null;
  }
  if (!isValidElement(n)) return null;
  if (n.type === type) return n;
  return findByType((n.props as { children?: ReactNode }).children, type);
}

function propsOf<T>(tree: ReactNode, type: unknown): T {
  const el = findByType(tree, type);
  if (!el) throw new Error('экран не найден в дереве');
  return el.props as T;
}

interface ResultProps {
  received: unknown;
  onStartOwn: () => void;
  onRestart: () => void;
  onRefinements: (r: Record<string, unknown>) => void;
  onBackToScale: () => void;
  onBackToSymptoms: () => void;
}
interface ScaleProps {
  onChoose: (q: string, id: string) => void;
  onCurrency: (code: string) => void;
  onNext: () => void;
}
interface SymptomsProps {
  onToggle: (id: string) => void;
  onNext: () => void;
}

const FULL = `${ORIGIN}/#pain=chat-leads,manual-report&employees=mid&leads=many&check=l&margin=high&cur=GEL`;

const g = globalThis as Record<string, unknown>;
const saved = { window: g.window, navigator: g.navigator };

beforeEach(() => {
  hooks.slots = [];
  hooks.effects = [];
});
afterEach(() => {
  g.window = saved.window;
  Object.defineProperty(globalThis, 'navigator', { value: saved.navigator, configurable: true, writable: true });
});

/** Mount the root afresh (a new tab) at the given URL. */
function mount(href: string): { tree: () => ReactNode; writes: string[]; loc: URL } {
  hooks.slots = [];
  hooks.effects = [];
  const w = installWindow(href);
  // first frame and mount effects: this is where `?pain=` moves into the fragment
  render(Diagnostic, {});
  return {
    tree: () => render(Diagnostic, {}),
    writes: w.writes,
    loc: w.loc,
  };
}

describe('режим получателя: место вызова в Diagnostic', () => {
  it('открыт по ссылке — ResultScreen получает ответы отправителя', () => {
    const m = mount(FULL);
    const r = propsOf<ResultProps>(m.tree(), ResultScreen);
    expect(r.received).toEqual({ employees: 'mid', leads: 'many', check: 'l', margin: 'high' });
  });

  it('пройден сам — режима нет', () => {
    const m = mount(`${ORIGIN}/`);
    propsOf<SymptomsProps>(m.tree(), SymptomsScreen).onToggle('chat-leads');
    propsOf<SymptomsProps>(m.tree(), SymptomsScreen).onNext();
    propsOf<ScaleProps>(m.tree(), ScaleScreen).onNext();
    expect(propsOf<ResultProps>(m.tree(), ResultScreen).received).toBeNull();
  });

  it('переход между экранами без правки режим НЕ снимает', () => {
    const m = mount(FULL);
    propsOf<ResultProps>(m.tree(), ResultScreen).onBackToScale();
    propsOf<ScaleProps>(m.tree(), ScaleScreen).onNext();
    propsOf<ResultProps>(m.tree(), ResultScreen).onBackToSymptoms();
    propsOf<SymptomsProps>(m.tree(), SymptomsScreen).onNext();
    propsOf<ScaleProps>(m.tree(), ScaleScreen).onNext();
    expect(propsOf<ResultProps>(m.tree(), ResultScreen).received).not.toBeNull();
  });

  it('своё уточнение снимает режим', () => {
    const m = mount(FULL);
    propsOf<ResultProps>(m.tree(), ResultScreen).onRefinements({ 'chat-leads': refineChoices('chat-leads')[1]! });
    expect(propsOf<ResultProps>(m.tree(), ResultScreen).received).toBeNull();
  });

  it('свой пресет масштаба снимает режим', () => {
    const m = mount(FULL);
    propsOf<ResultProps>(m.tree(), ResultScreen).onBackToScale();
    propsOf<ScaleProps>(m.tree(), ScaleScreen).onChoose('employees', 'small');
    propsOf<ScaleProps>(m.tree(), ScaleScreen).onNext();
    expect(propsOf<ResultProps>(m.tree(), ResultScreen).received).toBeNull();
  });

  it('своя валюта снимает режим', () => {
    const m = mount(FULL);
    propsOf<ResultProps>(m.tree(), ResultScreen).onBackToScale();
    propsOf<ScaleProps>(m.tree(), ScaleScreen).onCurrency('USD');
    propsOf<ScaleProps>(m.tree(), ScaleScreen).onNext();
    expect(propsOf<ResultProps>(m.tree(), ResultScreen).received).toBeNull();
  });

  it('своя галочка снимает режим', () => {
    const m = mount(FULL);
    propsOf<ResultProps>(m.tree(), ResultScreen).onBackToSymptoms();
    propsOf<SymptomsProps>(m.tree(), SymptomsScreen).onToggle('no-status');
    propsOf<SymptomsProps>(m.tree(), SymptomsScreen).onNext();
    propsOf<ScaleProps>(m.tree(), ScaleScreen).onNext();
    expect(propsOf<ResultProps>(m.tree(), ResultScreen).received).toBeNull();
  });

  it('«Пройти самому»: первый экран, пустой выбор, чистый адрес', () => {
    const m = mount(`${ORIGIN}/?utm_source=yt#x=1&pain=chat-leads&employees=mid&leads=many&check=l&margin=high&cur=GEL`);
    propsOf<ResultProps>(m.tree(), ResultScreen).onStartOwn();
    const tree = m.tree();
    expect(findByType(tree, ResultScreen)).toBeNull();
    const s = propsOf<{ selected: string[] }>(tree, SymptomsScreen);
    expect(s.selected).toEqual([]);
    // nothing of ours is left in the URL; foreign tags and a foreign anchor stay with the person
    expect(m.loc.search).toBe('?utm_source=yt');
    expect(m.loc.hash).toBe('#x=1');
    // and after going through again they are no longer a "recipient" — even without
    // touching a single checkbox (a checkbox would clear the mode itself and mask the reset in `restart`)
    propsOf<SymptomsProps>(tree, SymptomsScreen).onNext();
    propsOf<ScaleProps>(m.tree(), ScaleScreen).onNext();
    expect(propsOf<ResultProps>(m.tree(), ResultScreen).received).toBeNull();
  });
});

describe('адрес: место вызова locationFor в Diagnostic', () => {
  it('с первого экрана в адрес идут только галочки, без выборов масштаба', () => {
    const m = mount(`${ORIGIN}/`);
    propsOf<SymptomsProps>(m.tree(), SymptomsScreen).onToggle('chat-leads');
    propsOf<SymptomsProps>(m.tree(), SymptomsScreen).onNext();
    propsOf<ScaleProps>(m.tree(), ScaleScreen).onChoose('employees', 'xl');
    expect(m.loc.hash).toBe('#pain=chat-leads');
    expect(m.loc.search).toBe('');
  });

  it('после показа расчёта адрес несёт весь расчёт — и открывается у получателя', () => {
    const m = mount(`${ORIGIN}/`);
    propsOf<SymptomsProps>(m.tree(), SymptomsScreen).onToggle('chat-leads');
    propsOf<SymptomsProps>(m.tree(), SymptomsScreen).onNext();
    propsOf<ScaleProps>(m.tree(), ScaleScreen).onChoose('employees', 'xl');
    propsOf<ScaleProps>(m.tree(), ScaleScreen).onNext();
    m.tree();
    const sent = m.loc.href;
    expect(sent).toBe(`${ORIGIN}/#pain=chat-leads&employees=xl&leads=some&check=m&margin=mid&cur=USD`);
    const other = mount(sent);
    expect(propsOf<ResultProps>(other.tree(), ResultScreen).received).toEqual({
      employees: 'xl',
      leads: 'some',
      check: 'm',
      margin: 'mid',
    });
  });

  it('?pain= с лендинга сразу после монтирования уходит из query во фрагмент', () => {
    const m = mount(`${ORIGIN}/?utm_source=yt&pain=chat-leads`);
    m.tree();
    expect(m.writes.length).toBeGreaterThan(0);
    expect(m.loc.search).toBe('?utm_source=yt');
    expect(m.loc.hash).toBe('#pain=chat-leads');
    expect(propsOf<{ selected: string[] }>(m.tree(), SymptomsScreen).selected).toEqual(['chat-leads']);
  });

  it('//evil в пути: адрес пишется на своём origin, страница жива', () => {
    const m = mount(`${ORIGIN}//evil.example/x?pain=chat-leads`);
    expect(m.writes.length).toBeGreaterThan(0);
    expect(m.loc.origin).toBe(ORIGIN);
    expect(m.loc.search).toBe('');
    expect(findByType(m.tree(), SymptomsScreen)).not.toBeNull();
  });
});

describe('адрес: отказ браузера записать его не роняет экран', () => {
  it('replaceState бросает на любой адрес — результат по ссылке всё равно показан', () => {
    hooks.slots = [];
    hooks.effects = [];
    installWindow(FULL);
    const w = (globalThis as unknown as { window: { history: { replaceState: () => void } } }).window;
    w.history.replaceState = () => {
      throw Object.assign(new Error('SecurityError'), { name: 'SecurityError' });
    };
    let tree: ReactNode = null;
    expect(() => (tree = render(Diagnostic, {}))).not.toThrow();
    expect(findByType(tree, ResultScreen)).not.toBeNull();
  });
});

describe('«Переслать»: место вызова в ShareResult', () => {
  it('в share уходит адрес ЦЕЛИКОМ, с фрагментом расчёта', async () => {
    installWindow(FULL);
    const got: string[] = [];
    Object.defineProperty(globalThis, 'navigator', {
      value: { share: async (d: { url?: string }) => void got.push(d.url ?? '') },
      configurable: true,
      writable: true,
    });
    hooks.slots = [];
    const view = render(ShareResult, {}) as ReactElement<{ onShare: () => void }>;
    view.props.onShare();
    await new Promise((r) => setTimeout(r, 0));
    expect(got).toEqual([FULL]);
  });
});
