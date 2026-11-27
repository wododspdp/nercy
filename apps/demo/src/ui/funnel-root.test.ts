/**
 * BEHAVIOURAL TESTS FOR THE FUNNEL: what is sent to Plausible when a person
 * goes through the diagnostic themselves and when they open a forwarded link.
 *
 * 🔴 The earlier tests (`track.test.ts`) were regexes over the shape of the
 * code: "the step effect contains track('finish')". That very call was the
 * defect — it fired on mount from a link, so a recipient produced
 * ["pageview","finish"] without "start": more people finishing than starting.
 * After "Do it yourself" their own run produced ["pageview","finish","start"]
 * — their own 'finish' was swallowed by deduplication. The regex guarded the
 * spelling and did not see the behaviour.
 *
 * Here the `Diagnostic` root runs in a tiny hooks environment (the technique
 * from `share-wiring.test.ts`), the test invokes the REAL screen handlers and
 * reads events from a fake `window.plausible` through the real `track` — with
 * real deduplication. Analytics are enabled by mocking the module: the
 * `config/analytics.ts` in the repository must stay empty.
 *
 * Also here: the "Now it adds up" feedback near the buttons of the scale
 * screen. It depends on the "hint was already shown" hook state and can only
 * be checked by a sequence of renders, not by a single static markup.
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
  function useRef<T>(init: T): { current: T } {
    const k = hooks.i++;
    if (!hooks.slots[k]) hooks.slots[k] = { value: { current: init } };
    return hooks.slots[k]!.value as { current: T };
  }
  function useEffect(fn: () => void, deps?: readonly unknown[]): void {
    const k = hooks.i++;
    const slot = hooks.slots[k];
    if (!slot || changed(slot.deps, deps)) {
      hooks.slots[k] = { deps };
      hooks.effects.push(fn);
    }
  }
  return { ...real, default: real, useState, useMemo, useCallback, useRef, useEffect };
});

vi.mock('../config/analytics.js', async (orig) => {
  const real = await orig<typeof import('../config/analytics.js')>();
  const on = { domain: 'diagnost.example.org', scriptSrc: 'https://plausible.example.org/js/script.manual.js' };
  return { ...real, ANALYTICS: on, analyticsEnabled: (cfg = on) => real.analyticsEnabled(cfg) };
});

const { Diagnostic } = await import('../Diagnostic.js');
const { ResultScreen } = await import('./ResultScreen.js');
const { ScaleScreen } = await import('./ScaleScreen.js');
const { SymptomsScreen } = await import('./SymptomsScreen.js');
const { resetTrackForTests } = await import('../logic/track.js');
const { COPY } = await import('../config/copy.js');
const { buildScale, currencyByCode, showsGap } = await import('../logic/scale-answers.js');

const ORIGIN = 'https://diagnost.example.org';
const LINK = `${ORIGIN}/#pain=chat-leads,manual-report&employees=mid&leads=many&check=l&margin=high&cur=GEL`;

/** Fake browser: URL, `replaceState`, a Plausible log. */
function installWindow(href: string): string[] {
  const loc = new URL(href);
  const sent: string[] = [];
  const g = globalThis as Record<string, unknown>;
  g.window = {
    plausible: (name: string) => void sent.push(name),
    get location() {
      return { href: loc.href, origin: loc.origin, pathname: loc.pathname, search: loc.search, hash: loc.hash };
    },
    history: {
      replaceState: (_s: unknown, _t: string, url: string) => {
        loc.href = new URL(url, loc.href).href;
      },
    },
    scrollTo: () => {},
    scrollBy: () => {},
    innerHeight: 844,
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  g.document = { referrer: '', querySelector: () => null };
  return sent;
}

/** One "render": component → effects → repeat while the state keeps changing. */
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

function findAll(n: ReactNode, test: (el: ReactElement) => boolean, out: ReactElement[] = []): ReactElement[] {
  if (Array.isArray(n)) n.forEach((x) => findAll(x, test, out));
  else if (isValidElement(n)) {
    if (test(n)) out.push(n);
    findAll((n.props as { children?: ReactNode }).children, test, out);
  }
  return out;
}

function propsOf<T>(tree: ReactNode, type: unknown): T {
  const el = findAll(tree, (x) => x.type === type)[0];
  if (!el) throw new Error('экран не найден в дереве');
  return el.props as T;
}

interface SymptomsProps {
  onToggle: (id: string) => void;
  onNext: () => void;
  onResume: (() => void) | null;
}
interface ScaleProps {
  onChoose: (q: string, id: string) => void;
  onNext: () => void;
}
interface ResultProps {
  onStartOwn: () => void;
  onBackToScale: () => void;
  onBackToSymptoms: () => void;
  onRefinements: (r: Record<string, unknown>) => void;
}

const g = globalThis as Record<string, unknown>;
const saved = { window: g.window, document: g.document };

beforeEach(() => {
  hooks.slots = [];
  hooks.effects = [];
  resetTrackForTests();
});
afterEach(() => {
  g.window = saved.window;
  g.document = saved.document;
});

/** A new tab at the given URL: what went to Plausible and how to drive the screens. */
function open(href: string): { sent: string[]; tree: () => ReactNode } {
  const sent = installWindow(href);
  render(Diagnostic, {});
  return { sent, tree: () => render(Diagnostic, {}) };
}

/** Funnel invariant: 'finish' never comes before 'start', and never without it. */
function finishAfterStart(sent: readonly string[]): void {
  const f = sent.indexOf('finish');
  if (f >= 0) expect(sent.indexOf('start'), `'finish' без 'start' раньше него: ${sent.join(',')}`).toBeGreaterThanOrEqual(0);
  if (f >= 0) expect(sent.indexOf('start')).toBeLessThan(f);
}

describe('воронка: свой проход', () => {
  it("галочка → «Дальше» → «Показать диагноз»: pageview, start, finish — и finish только на последнем шаге", () => {
    const p = open(`${ORIGIN}/`);
    expect(p.sent).toEqual(['pageview']);
    propsOf<SymptomsProps>(p.tree(), SymptomsScreen).onToggle('chat-leads');
    expect(p.sent).toEqual(['pageview', 'start']);
    propsOf<SymptomsProps>(p.tree(), SymptomsScreen).onNext();
    propsOf<ScaleProps>(p.tree(), ScaleScreen).onChoose('employees', 'mid');
    expect(p.sent, 'расчёт ещё не показан — finish рано').toEqual(['pageview', 'start']);
    propsOf<ScaleProps>(p.tree(), ScaleScreen).onNext();
    p.tree();
    expect(p.sent).toEqual(['pageview', 'start', 'finish']);
  });

  it("боль пришла отмеченной с лендинга: 'start' уходит на «Дальше», без галочки", () => {
    const p = open(`${ORIGIN}/?pain=chat-leads`);
    propsOf<SymptomsProps>(p.tree(), SymptomsScreen).onNext();
    expect(p.sent).toEqual(['pageview', 'start']);
    propsOf<ScaleProps>(p.tree(), ScaleScreen).onNext();
    p.tree();
    expect(p.sent).toEqual(['pageview', 'start', 'finish']);
  });
});

describe('воронка: получатель пересланной ссылки', () => {
  it("открыл ссылку — 'received', без 'start' и без 'finish'", () => {
    const p = open(LINK);
    p.tree();
    expect(findAll(p.tree(), (x) => x.type === ResultScreen)).toHaveLength(1);
    expect(p.sent).toEqual(['pageview', 'received']);
  });

  it("пролистал вопросы и вернулся к расчёту без правки — это не его проход: 'finish' нет", () => {
    const p = open(LINK);
    propsOf<ResultProps>(p.tree(), ResultScreen).onBackToScale();
    propsOf<ScaleProps>(p.tree(), ScaleScreen).onNext();
    propsOf<ResultProps>(p.tree(), ResultScreen).onBackToSymptoms();
    propsOf<SymptomsProps>(p.tree(), SymptomsScreen).onResume!();
    p.tree();
    expect(p.sent).not.toContain('finish');
    finishAfterStart(p.sent);
  });

  it("поправил пресет и открыл расчёт — его 'start' уходит раньше 'finish'", () => {
    const p = open(LINK);
    propsOf<ResultProps>(p.tree(), ResultScreen).onBackToScale();
    propsOf<ScaleProps>(p.tree(), ScaleScreen).onChoose('employees', 'small');
    propsOf<ScaleProps>(p.tree(), ScaleScreen).onNext();
    p.tree();
    expect(p.sent).toEqual(['pageview', 'received', 'start', 'finish']);
  });

  it("своё уточнение на расчёте — 'start', но не 'finish': расчёт он не проходил", () => {
    const p = open(LINK);
    propsOf<ResultProps>(p.tree(), ResultScreen).onRefinements({});
    p.tree();
    expect(p.sent).toEqual(['pageview', 'received', 'start']);
  });

  it("«Пройти самому» и свой проход — его 'finish' уходит, а не съедается", () => {
    const p = open(LINK);
    propsOf<ResultProps>(p.tree(), ResultScreen).onStartOwn();
    expect(p.sent).toEqual(['pageview', 'received']);
    propsOf<SymptomsProps>(p.tree(), SymptomsScreen).onToggle('no-status');
    propsOf<SymptomsProps>(p.tree(), SymptomsScreen).onNext();
    propsOf<ScaleProps>(p.tree(), ScaleScreen).onNext();
    p.tree();
    expect(p.sent).toEqual(['pageview', 'received', 'start', 'finish']);
  });

  it("«Пройти самому» без галочки: 'start' приходит с «Дальше»", () => {
    const p = open(LINK);
    propsOf<ResultProps>(p.tree(), ResultScreen).onStartOwn();
    propsOf<SymptomsProps>(p.tree(), SymptomsScreen).onNext();
    propsOf<ScaleProps>(p.tree(), ScaleScreen).onNext();
    p.tree();
    expect(p.sent).toEqual(['pageview', 'received', 'start', 'finish']);
  });
});

describe('воронка: кнопка разговора', () => {
  it("нажатие кнопки под расчётом шлёт 'contact'", () => {
    installWindow(`${ORIGIN}/`);
    hooks.slots = [];
    const tree = render(ResultScreen, {
      symptomIds: ['chat-leads'],
      scale: buildScale({ employees: 'mid', leads: 'many', check: 'l', margin: 'high' }, 'USD'),
      onRestart: () => {},
      onBackToScale: () => {},
      refinements: {},
      onRefinements: () => {},
    });
    const cta = findAll(tree, (x) => x.type === 'a' && (x.props as { className?: string }).className === 'cta');
    expect(cta, 'кнопки разговора нет — сцена ничего не проверяет').toHaveLength(1);
    const sent: string[] = [];
    (g.window as { plausible: (n: string) => void }).plausible = (n) => void sent.push(n);
    (cta[0]!.props as { onClick: () => void }).onClick();
    expect(sent).toEqual(['contact']);
  });
});

/**
 * "NOW IT ADDS UP" WHERE THE TAP HAPPENED. After "Fix the answers" the hint
 * sits at the top, while the usual fix is in the lower questions — the
 * feedback ended up off-screen. Scenario: the scale screen with the hint at
 * the top, then a fix that removes the discrepancy — the line must appear in
 * the bottom panel.
 */
describe('отклик правки у кнопок экрана масштаба', () => {
  const BAD = { employees: 'xl', leads: 'few', check: 'xs', margin: 'thin' };
  const GOOD = { employees: 'small', leads: 'some', check: 'm', margin: 'mid' };

  function screen(choice: typeof BAD, place: 'top' | 'bottom'): ReactNode {
    return render(ScaleScreen, {
      choice,
      currency: currencyByCode('USD'),
      gap: showsGap(buildScale(choice, 'USD')),
      culprit: null,
      notePlacement: place,
      onChoose: () => {},
      onCurrency: () => {},
      onBack: () => {},
      onNext: () => {},
    });
  }

  it('сцена настоящая: первый расклад расходится, второй сходится', () => {
    expect(showsGap(buildScale(BAD, 'USD'))).toBe(true);
    expect(showsGap(buildScale(GOOD, 'USD'))).toBe(false);
  });

  function dockText(tree: ReactNode): string {
    const dock = findAll(tree, (x) => (x.props as { className?: string }).className === 'dock')[0];
    expect(dock, 'нижней панели нет').toBeDefined();
    const notes = findAll(dock!, (x) => (x.props as { className?: string }).className === 'dock-note');
    return notes.map((n) => String((n.props as { children?: unknown }).children)).join('|');
  }

  it('подсказка сверху: после правки «Теперь сходится» стоит и в нижней панели', () => {
    installWindow(`${ORIGIN}/`);
    hooks.slots = [];
    expect(dockText(screen(BAD, 'top')), 'пока расходится — в панели ничего').toBe('');
    expect(dockText(screen(GOOD, 'top'))).toBe(COPY.scale.gapFixed);
  });

  it('подсказка снизу: она и так у кнопок — второй строки в панели нет', () => {
    installWindow(`${ORIGIN}/`);
    hooks.slots = [];
    screen(BAD, 'bottom');
    expect(dockText(screen(GOOD, 'bottom'))).toBe('');
  });

  it('расхождения не было — хвалить не за что', () => {
    installWindow(`${ORIGIN}/`);
    hooks.slots = [];
    expect(dockText(screen(GOOD, 'top'))).toBe('');
  });
});
