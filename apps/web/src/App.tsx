import { useEffect, useRef } from 'react';
import { useDismissDetails } from './components/use-dismiss.js';
import { TASK_VIEWS } from './components/designer/KnowledgeDrawer.js';
import { useStore, type View } from './store.js';
import { SCREENS } from './screens.js';
import { useSandboxStore, restoreDraft, type SandboxOrigin } from './sandbox-store.js';
import { DEFAULT_VIEW, menuGroups, SCREEN_META } from './screens-meta.js';
import { DRAFT_SYSTEM } from './logic/layers/system.js';

/**
 * Application header. Left: product name and the open network; right: hints and
 * the "📖 Reference ▾" menu with lessons, blocks and legacy screens.
 *
 * Lessons and blocks live in the reference menu so they do not get in the way of work.
 * There is no tab for the main workspace: it is the default screen.
 * To return to the canvas from a menu screen use the "← Back to canvas" link (shown only there) or the product name.
 */
const MENU_GROUPS = menuGroups();

/** What is open on the canvas, in human words rather than as a storage key. */
export function netTitle(systemId: string, origin: SandboxOrigin | null): string {
  // a saved network wins over the task it grew from (saveNet does not reset origin)
  if (systemId.startsWith('net:')) return systemId.slice(4);
  if (systemId.startsWith('task:') && origin !== null) return origin.title;
  if (systemId === DRAFT_SYSTEM) return 'черновик';
  return systemId;
}

/**
 * Mark next to the name. The store has no "unsaved changes" flag, and `origin.modified` means
 * "the TASK network was edited after loading" — so only a task network gets a mark, spelled out in words.
 */
export function netMark(systemId: string, origin: SandboxOrigin | null): string {
  return systemId.startsWith('task:') && origin?.modified === true ? ' · правлена после загрузки задачи' : '';
}

/**
 * Reference menu: a native `<details>` (opens from the keyboard with Enter/Space on the button).
 * Closing is custom: `<details>` does not close on Esc or on an outside click by itself.
 */
export function NavMenu({ view, onGo }: { view: View; onGo: (v: View) => void }): JSX.Element {
  const ref = useRef<HTMLDetailsElement>(null);
  // a learning screen opened from "Learning" highlights "Learning" (otherwise you cannot see where you are);
  // a screen with its own menu item (the designer) highlights that item instead
  const shownView: View = SCREEN_META[view].nav === null && TASK_VIEWS.includes(view) ? 'learn' : view;
  const active = MENU_GROUPS.flatMap((g) => g.items).find((it) => it.view === shownView);
  // close on Esc / outside click / focus leaving — shared hook (pointerdown in the capture phase, see use-dismiss)
  useDismissDetails(ref);
  return (
    <details className="navmenu" ref={ref}>
      <summary className={`navtab navmenu__btn${active ? ' navmenu__btn--active' : ''}`}
        title="справочник, обучение, занятия, блоки">
        📖 Справочник{active && active.view !== 'gloss' ? <span className="topbar__wide">{' · '}<span className="navmenu__cur">{active.title}</span></span> : null} ▾
      </summary>
      {/* Not role="menu" — there are no arrow keys or roving tabindex, and a screen reader would expect them;
          plain buttons in labelled groups, navigation by Tab. */}
      <div className="navmenu__body" aria-label="Справочник и занятия">
        {MENU_GROUPS.map((g, i) => (
          <div className="navmenu__group" key={g.label === '' ? `g${i}` : g.label}
            role="group" aria-label={g.label === '' ? 'Справочник' : g.label}>
            {g.label !== '' && <div className="navmenu__label" aria-hidden="true">{g.label}</div>}
            {g.items.map((it) => (
              <button key={it.view} className="navmenu__item"
                aria-current={shownView === it.view ? 'page' : undefined}
                onClick={() => { onGo(it.view); if (ref.current) ref.current.open = false; }}>
                {it.title}
              </button>
            ))}
          </div>
        ))}
      </div>
    </details>
  );
}

/** Header without store access: data in, markup out (tested by rendering). */
export function AppNavView({ view, hints, net, mark, onGo, onToggleHints, expert = false, onToggleExpert = () => {} }: {
  view: View; hints: boolean; net: string; mark: string;
  onGo: (v: View) => void; onToggleHints: () => void;
  /** "Expert" mode shows the λ/τ/cv notation on the canvas; words by default */
  expert?: boolean; onToggleExpert?: () => void;
}): JSX.Element {
  const onSchema = view === DEFAULT_VIEW;
  const setView = onGo;
  const toggleHints = onToggleHints;
  return (
    <nav className="topbar" aria-label="Разделы">
      <button className="brand" onClick={() => setView(DEFAULT_VIEW)}
        aria-current={onSchema ? 'page' : undefined} title="к схеме">
        <span className="brand__mark" aria-hidden="true">◆</span>
        <span className="brand__name">Операционный архитектор</span>
      </button>
      <span className="brand__net" title="открытая сеть">
        {net}{mark}
      </span>
      {!onSchema && (
        <button className="navtab back-to-schema" onClick={() => setView(DEFAULT_VIEW)}>← К схеме</button>
      )}
      <div className="topbar__right">
        {/*
          The EXPLANATIONS switch: hints are useful, but once understood they get
          in the way. The `.hint` layer is turned off; warnings and caveats to
          numbers stay — they are not hints.
        */}
        <button
          className={`navtab hints-toggle${hints ? '' : ' sel'}`}
          aria-pressed={!hints}
          aria-label={hints ? 'Подсказки: вкл' : 'Подсказки: выкл'}
          title={hints ? 'скрыть пояснения — останутся числа, предупреждения и ошибки' : 'вернуть пояснения'}
          onClick={() => toggleHints()}
        >💡<span className="topbar__wide">{hints ? ' Подсказки: вкл' : ' Подсказки: выкл'}</span></button>
        <button
          className={`navtab expert-toggle${expert ? ' sel' : ''}`}
          aria-pressed={expert}
          aria-label={expert ? 'Эксперт: вкл' : 'Эксперт: выкл'}
          title={expert ? 'вернуть слова на схеме' : 'показать на схеме обозначения λ, τ, cv, ρ, Wq, Lq'}
          onClick={() => onToggleExpert()}
        >λ<span className="topbar__wide">{expert ? ' Эксперт: вкл' : ' Эксперт: выкл'}</span></button>
        <NavMenu view={view} onGo={setView} />
      </div>
    </nav>
  );
}

function AppNav(): JSX.Element {
  const view = useStore((s) => s.view);
  const setView = useStore((s) => s.setView);
  const hints = useStore((s) => s.hints);
  const toggleHints = useStore((s) => s.toggleHints);
  const systemId = useSandboxStore((s) => s.systemId);
  const origin = useSandboxStore((s) => s.origin);
  const expert = useStore((s) => s.expert);
  const toggleExpert = useStore((s) => s.toggleExpert);
  return <AppNavView view={view} hints={hints} net={netTitle(systemId, origin)} mark={netMark(systemId, origin)}
    onGo={setView} onToggleHints={toggleHints} expert={expert} onToggleExpert={toggleExpert} />;
}

export function App(): JSX.Element {
  const view = useStore((s) => s.view);
  const hints = useStore((s) => s.hints);

  // the network draft survives a page reload (autosave in sandbox-store)
  useEffect(() => { restoreDraft(); }, []);

  // the explanation layer is switched off by an attribute on the root — one rule for the whole product
  useEffect(() => {
    document.documentElement.dataset['hints'] = hints ? 'on' : 'off';
  }, [hints]);

  /* the screen comes from the registry: a forgotten view does not compile (see screens.tsx) */
  const Screen = SCREENS[view];
  const panel = <Screen />;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100vh' }}>
      <AppNav />
      <div style={{ flex: 1, minHeight: 0 }}>{panel}</div>
    </div>
  );
}
