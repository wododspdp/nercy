import { useEffect, useRef } from 'react';
import { useDismissDetails } from './components/use-dismiss.js';
import { TASK_VIEWS } from './components/designer/KnowledgeDrawer.js';
import { useStore, type View } from './store.js';
import { SCREENS } from './screens.js';
import { useSandboxStore, restoreDraft, type SandboxOrigin } from './sandbox-store.js';
import { DEFAULT_VIEW, menuGroups, SCREEN_META } from './screens-meta.js';
import { DRAFT_SYSTEM } from './logic/layers/system.js';

/**
 * Шапка приложения. Слева — имя продукта и открытой сети; справа — подсказки и
 * меню «📖 Справочник ▾» (занятия, блоки, экраны «до слияния»).
 *
 * И1 (05.11): «задания и блоки — в справочник, вправо вверх, чтобы не мешало работе».
 * И1б (06.11): вкладки рабочего окна нет — «какой смысл, если это основное окно».
 * Вернуться к схеме с экрана из меню — «← К схеме» (появляется только там) или имя продукта.
 */
const MENU_GROUPS = menuGroups();

/** Что открыто на холсте — словами человека, а не ключом хранилища. */
export function netTitle(systemId: string, origin: SandboxOrigin | null): string {
  // ревью И5 (MED): сохранённая сеть важнее задачи, из которой выросла (saveNet не сбрасывает origin)
  if (systemId.startsWith('net:')) return systemId.slice(4);
  if (systemId.startsWith('task:') && origin !== null) return origin.title;
  if (systemId === DRAFT_SYSTEM) return 'черновик';
  return systemId;
}

/**
 * Метка рядом с именем. Флага «есть несохранённое» в хранилище нет, а `origin.modified` значит
 * «сеть ЗАДАЧИ правилась после загрузки» — поэтому метка только у сети задачи и словами, что она значит.
 */
export function netMark(systemId: string, origin: SandboxOrigin | null): string {
  return systemId.startsWith('task:') && origin?.modified === true ? ' · правлена после загрузки задачи' : '';
}

/**
 * Меню справочника: родной `<details>` (открытие с клавиатуры — Enter/пробел на кнопке).
 * Закрытие — своё: `<details>` сам не закрывается ни по Esc, ни кликом мимо.
 */
export function NavMenu({ view, onGo }: { view: View; onGo: (v: View) => void }): JSX.Element {
  const ref = useRef<HTMLDetailsElement>(null);
  // ревью 07.11: учебный экран открыт из «Обучения» — подсвечивается «Обучение» (иначе не видно, где ты)
  // Б-361: экран, у которого свой пункт меню (Конструктор), подсвечивается своим пунктом, а не «Обучением»
  const shownView: View = SCREEN_META[view].nav === null && TASK_VIEWS.includes(view) ? 'learn' : view;
  const active = MENU_GROUPS.flatMap((g) => g.items).find((it) => it.view === shownView);
  // закрытие по Esc / клику мимо / уходу фокуса — общий хук (ревью И1: pointerdown с перехватом, см. use-dismiss)
  useDismissDetails(ref);
  return (
    <details className="navmenu" ref={ref}>
      <summary className={`navtab navmenu__btn${active ? ' navmenu__btn--active' : ''}`}
        title="справочник, обучение, занятия, блоки">
        📖 Справочник{active && active.view !== 'gloss' ? <span className="topbar__wide">{' · '}<span className="navmenu__cur">{active.title}</span></span> : null} ▾
      </summary>
      {/* Ревью И1 (LOW): не role="menu" — стрелок и roving tabindex нет, скринридер ждал бы их;
          обычные кнопки в группах с подписью, переход — Tab. */}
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

/** Шапка без обращений к хранилищу — данные внутрь, разметка наружу (тестируется рендером). */
export function AppNavView({ view, hints, net, mark, onGo, onToggleHints, expert = false, onToggleExpert = () => {} }: {
  view: View; hints: boolean; net: string; mark: string;
  onGo: (v: View) => void; onToggleHints: () => void;
  /** решение владельца 07.11 (2а): «Эксперт» — обозначения λ/τ/cv на холсте; по умолчанию слова */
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
          Выключатель ОБЪЯСНЕНИЙ. Владелец: «подсказки полезные, но когда понимаешь
          — мешают». Гасится слой `.hint`; предупреждения и оговорки к числам
          остаются — это не подсказки.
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

  // UX-аудит 06.11: черновик сети переживает перезагрузку (автосохранение в sandbox-store)
  useEffect(() => { restoreDraft(); }, []);

  // слой пояснений гасится атрибутом на корне — одним правилом на весь продукт
  useEffect(() => {
    document.documentElement.dataset['hints'] = hints ? 'on' : 'off';
  }, [hints]);

  /* экран — из реестра: забытый вид не компилируется (см. screens.tsx) */
  const Screen = SCREENS[view];
  const panel = <Screen />;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100vh' }}>
      <AppNav />
      <div style={{ flex: 1, minHeight: 0 }}>{panel}</div>
    </div>
  );
}
