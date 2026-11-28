/**
 * A BLOCKER FOUND LIVE IN THE BROWSER: THE RUN BUTTON GAVE A WHITE SCREEN.
 *
 * `RunExportPanel` called `useMemo` BELOW an early `return` on `!result`. Before a run
 * the component executed 10 hooks, after a run — 11, and React brought down THE WHOLE tree:
 * "Rendered more hooks than during the previous render". Measured in the browser:
 * before the click `.sandbox-grid` is alive and the right column has 12 panels, after the click
 * `document.body.innerText.length === 0`. The main action of the tool killed the
 * tool — and the whole test suite did not see it.
 *
 * WHY THE LOCK LOOKS LIKE THIS. A hook order error shows only on the SECOND render of the same
 * fiber, and `renderToStaticMarkup` renders once: an ordinary screen lock is blind to
 * it by construction. The project has no jsdom, and adding it for one test costs
 * more than the defect. So the component body itself is executed here with a substituted
 * hook dispatcher: the ACTUAL call sequence is recorded in both
 * branches. This checks behaviour (which hooks really ran), not a regex
 * over the source: moving `useMemo` back under the `return` fails the test at once.
 *
 * Invariant: a component's hook sequence does NOT depend on data.
 */
import { describe, it, expect } from 'vitest';
import * as React from 'react';
import { RunExportPanel, EdgeClassToggles } from './SandboxPanel.js';

type Dispatcher = Record<string, (...a: unknown[]) => unknown>;

/** The React 18 internal slot through which ALL hooks of the current render go. */
function dispatcherSlot(): { current: Dispatcher | null } {
  const internals = (React as unknown as Record<string, unknown>)[
    '__SECRET_INTERNALS_DO_NOT_USE_OR_YOU_WILL_BE_FIRED'
  ] as { ReactCurrentDispatcher: { current: Dispatcher | null } } | undefined;
  if (!internals?.ReactCurrentDispatcher) {
    throw new Error('React сменил внутренний слот диспетчера — замок надо переписать, а не выключать');
  }
  return internals.ReactCurrentDispatcher;
}

/**
 * Executes the component body and returns the list of executed hooks in order.
 * `store` is what the store subscriptions return in turn (in zustand that is
 * `useSyncExternalStore`): the first call — the first selector, and so on.
 */
function hookTrace(component: () => unknown, store: unknown[]): string[] {
  const seq: string[] = [];
  let storeIdx = 0;
  const note = <T,>(name: string, v: T): T => { seq.push(name); return v; };
  const fake: Dispatcher = {
    useState: (init) => note('useState', [typeof init === 'function' ? (init as () => unknown)() : init, () => undefined]),
    useReducer: (_r, init) => note('useReducer', [init, () => undefined]),
    useRef: (v) => note('useRef', { current: v }),
    useEffect: () => note('useEffect', undefined),
    useLayoutEffect: () => note('useLayoutEffect', undefined),
    useInsertionEffect: () => note('useInsertionEffect', undefined),
    useCallback: (f) => note('useCallback', f),
    // the factory is NOT called: the lock is about hook ORDER, not about the memo content
    useMemo: () => note('useMemo', []),
    useDebugValue: () => note('useDebugValue', undefined),
    useId: () => note('useId', 'id'),
    useContext: (c) => note('useContext', (c as { _currentValue?: unknown })._currentValue),
    useTransition: () => note('useTransition', [false, () => undefined]),
    useDeferredValue: (v) => note('useDeferredValue', v),
    useSyncExternalStore: () => note('useSyncExternalStore', store[storeIdx++]),
  };
  const slot = dispatcherSlot();
  const prev = slot.current;
  slot.current = fake;
  try { component(); } finally { slot.current = prev; }
  return seq;
}

describe('🔴 порядок хуков не зависит от данных — иначе React валит всё дерево', () => {
  // branches: "no run yet" and "a run exists". The store returns result, then net.
  const before = (): string[] => hookTrace(RunExportPanel, [null, {}]);
  const after = (): string[] => hookTrace(RunExportPanel, [{ reps: [], meta: {} }, {}]);

  it('сцена не вырождена: обе ветки реально исполнили тело и хуки записались', () => {
    expect(before().length).toBeGreaterThan(2);
    expect(after().length).toBeGreaterThan(2);
    // both store subscriptions — otherwise the branches differ by something other than we think
    expect(before().filter((h) => h === 'useSyncExternalStore').length).toBe(2);
  });

  it('🔴 «выгружать нечего» и «прогон есть» исполняют ОДНУ И ТУ ЖЕ цепочку хуков', () => {
    expect(after()).toEqual(before());
  });

  it('🔴 `useMemo` цены выгрузки исполняется и ДО прогона (он выше раннего return)', () => {
    // exactly this hook used to go under the `return` and kill the screen on the very first run
    expect(before()).toContain('useMemo');
  });

  it('🔴 ветки действительно разные: без прогона панель короче, чем с прогоном', () => {
    // guard against degeneracy: if `result` did not affect the markup at all, the lock
    // above would be green on nothing
    const short = JSON.stringify(hookTraceMarkup([null, {}]));
    const long = JSON.stringify(hookTraceMarkup([{ reps: [], meta: {} }, {}]));
    expect(short).not.toEqual(long);
  });
});

/** Returns the element tree the component body returned in this branch. */
function hookTraceMarkup(store: unknown[]): unknown {
  let out: unknown;
  hookTrace(() => { out = RunExportPanel(); return out; }, store);
  return out;
}

/**
 * The same invariant for `EdgeClassToggles`.
 *
 * The component has an EARLY RETURN (`classes.length === 0` → null) — exactly the
 * construct under which a hook once slipped in this file and killed the screen. It has
 * no hooks now, and the lock pins exactly that: both branches execute an EMPTY and
 * IDENTICAL chain. The first hook added below the early return will fail the
 * test — before a person sees a white screen.
 */
describe('Ф54-cls: тумблеры маршрута — ранний return не расходится по хукам', () => {
  const props = (n: number) => ({
    stationId: 'S1',
    out: [{ to: 'SINK', prob: 1 }],
    classes: Array.from({ length: n }, (_, i) => ({ id: `к${i}`, share: 1, priority: i + 1 })),
    setEdge: () => {},
  });
  const trace = (n: number): string[] => hookTrace(() => EdgeClassToggles(props(n)), []);

  it('ветка «классов нет» и ветка «классы есть» — одна и та же цепочка хуков', () => {
    expect(trace(2)).toEqual(trace(0));
  });

  it('сцена не вырождена: ветки реально разные по разметке', () => {
    let empty: unknown; let full: unknown;
    hookTrace(() => { empty = EdgeClassToggles(props(0)); return empty; }, []);
    hookTrace(() => { full = EdgeClassToggles(props(2)); return full; }, []);
    expect(empty).toBeNull();
    expect(full).not.toBeNull();
  });
});
