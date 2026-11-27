/**
 * 🔴 БЛОКЕР, НАЙДЕННЫЙ ЖИВЬЁМ (CDP, 2026-08-11): «▶ ПРОГОН» ДАВАЛ БЕЛЫЙ ЭКРАН.
 *
 * `RunExportPanel` звала `useMemo` НИЖЕ раннего `return` по `!result`. До прогона
 * компонент исполнял 10 хуков, после прогона — 11, и React валил ВСЁ дерево:
 * «Rendered more hooks than during the previous render». Замер в браузере:
 * до клика `.sandbox-grid` жив и в правой колонке 12 панелей, после клика
 * `document.body.innerText.length === 0`. Главное действие инструмента убивало
 * инструмент — и набор из ~3083 тестов этого не видел.
 *
 * ПОЧЕМУ ЗАМОК ТАКОЙ. Ошибка порядка хуков видна только на ВТОРОМ рендере той же
 * фибры, а `renderToStaticMarkup` рендерит один раз: обычный экранный замок к
 * ней слеп по построению. jsdom в проекте нет и заводить его ради одного теста —
 * дороже дефекта. Поэтому здесь исполняется само тело компонента с подменённым
 * диспетчером хуков: записывается ФАКТИЧЕСКАЯ последовательность вызовов в обеих
 * ветках. Это проверка поведения (какие хуки реально исполнились), а не регулярка
 * по исходнику: перенос `useMemo` обратно под `return` красит тест мгновенно.
 *
 * Инвариант: последовательность хуков компонента НЕ зависит от данных.
 */
import { describe, it, expect } from 'vitest';
import * as React from 'react';
import { RunExportPanel, EdgeClassToggles } from './SandboxPanel.js';

type Dispatcher = Record<string, (...a: unknown[]) => unknown>;

/** Внутренний слот React 18, через который идут ВСЕ хуки текущего рендера. */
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
 * Исполняет тело компонента и возвращает список исполненных хуков по порядку.
 * `store` — то, что подряд отдают подписки на стор (у зустанда это
 * `useSyncExternalStore`): первый вызов — первый селектор, и так далее.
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
    // фабрику НЕ зовём: замок про ПОРЯДОК хуков, а не про содержимое мемо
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
  // ветки: «прогона ещё не было» и «прогон есть». Стор отдаёт result, затем net.
  const before = (): string[] => hookTrace(RunExportPanel, [null, {}]);
  const after = (): string[] => hookTrace(RunExportPanel, [{ reps: [], meta: {} }, {}]);

  it('сцена не вырождена: обе ветки реально исполнили тело и хуки записались', () => {
    expect(before().length).toBeGreaterThan(2);
    expect(after().length).toBeGreaterThan(2);
    // подписки на стор — обе, иначе ветки различает не то, что мы думаем
    expect(before().filter((h) => h === 'useSyncExternalStore').length).toBe(2);
  });

  it('🔴 «выгружать нечего» и «прогон есть» исполняют ОДНУ И ТУ ЖЕ цепочку хуков', () => {
    expect(after()).toEqual(before());
  });

  it('🔴 `useMemo` цены выгрузки исполняется и ДО прогона (он выше раннего return)', () => {
    // именно этот хук уезжал под `return` и убивал экран на первом же прогоне
    expect(before()).toContain('useMemo');
  });

  it('🔴 ветки действительно разные: без прогона панель короче, чем с прогоном', () => {
    // защита от вырождения: если бы `result` не влиял на разметку вовсе, замок
    // выше зеленел бы на пустом месте
    const short = JSON.stringify(hookTraceMarkup([null, {}]));
    const long = JSON.stringify(hookTraceMarkup([{ reps: [], meta: {} }, {}]));
    expect(short).not.toEqual(long);
  });
});

/** Возвращает дерево элементов, которое отдало тело компонента в этой ветке. */
function hookTraceMarkup(store: unknown[]): unknown {
  let out: unknown;
  hookTrace(() => { out = RunExportPanel(); return out; }, store);
  return out;
}

/**
 * Ф54-cls — тот же инвариант для `EdgeClassToggles`.
 *
 * У компонента есть РАННИЙ RETURN (`classes.length === 0` → null) — ровно та
 * конструкция, под которой в этом файле уже уезжал хук и убивал экран. Хуков в
 * нём сейчас нет, и замок закрепляет именно это: обе ветки исполняют ПУСТУЮ и
 * ОДИНАКОВУЮ цепочку. Первый же добавленный ниже раннего return хук покрасит
 * тест — до того, как человек увидит белый экран.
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
