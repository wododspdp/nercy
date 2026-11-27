/**
 * МОНТИРОВАНИЕ СЕКЦИИ В ЛЕНДИНГ.
 *
 * Единственный файл, знающий про DOM. Всё, что можно проверить без браузера,
 * живёт в `render.ts` строками; здесь — только события и подстановка разметки.
 *
 * Язык берётся у САМОЙ СТРАНИЦЫ (`<html lang>`) и переключается вместе с ней:
 * лендинг двуязычный, тумблер в шапке меняет `lang`, и секция обязана ехать за
 * ним, а не жить своей жизнью. Ловится это `MutationObserver`, потому что
 * события смены языка лендинг не рассылает.
 */
import { buildDiagnostUrl, parseLink, selfQuery } from '../logic/deep-link.js';
import { stateFromLink, toggleNode, togglePain } from './map-state.js';
import { diagnose } from '../logic/diagnose.js';
import type { Lang } from './copy-landing.js';
import {
  renderActions,
  renderControls,
  renderLegend,
  renderPicked,
  renderSummary,
  renderZones,
  renderMap,
  renderSide,
  type MapState,
} from './render.js';

export interface MountOptions {
  /** куда ведёт кнопка «полная диагностика» */
  diagnostUrl?: string;
  /** якорь раздела с формой на самом лендинге */
  contactHref?: string;
}

const DEFAULTS: Required<MountOptions> = {
  diagnostUrl: 'https://diagnost.example.com/',
  contactHref: '#contact',
};

function langOf(root: Document): Lang {
  const lang = root.documentElement.lang.toLowerCase();
  if (lang.startsWith('en')) return 'en';
  if (lang.startsWith('ka')) return 'ka';
  return 'ru';
}

/** Чем страница управляет смонтированной картой снаружи. */
export interface OpsMapController {
  /** снять секцию и обработчики */
  destroy(): void;
  /**
   * Отметить симптом извне — этим карточки болей на странице зажигают свои
   * участки. Повторный вызов с тем же пунктом снимает отметку, как и клик.
   */
  toggleSymptom(id: string): void;
  /** какие пункты отмечены сейчас */
  picked(): readonly string[];
}

export function mountOpsMap(host: HTMLElement, options: MountOptions = {}): OpsMapController {
  const opts = { ...DEFAULTS, ...options };
  /*
    🔴 СОСТОЯНИЕ ПРИХОДИТ ИЗ АДРЕСА И ТУДА ЖЕ ВОЗВРАЩАЕТСЯ. Человек приходит по
    ссылке из видео (`?pain=chat-leads`) и обязан увидеть свою боль уже
    отмеченной; всё, что он отметит дальше, обязано попасть в адрес — иначе
    ссылку нельзя ни скопировать, ни прислать, а именно на это всё и рассчитано.

    Никакого `localStorage`: одна и та же ссылка должна открываться одинаково у
    всех, а хранилище делает историю просмотра частью состояния.
  */
  const view = (): (Window & typeof globalThis) | null => host.ownerDocument.defaultView;
  const из = parseLink(view()?.location.search ?? '');
  // всё, с чем человек пришёл (gclid, ref и прочее), остаётся при нём
  let чужие = из.extra;
  let state: MapState = stateFromLink({ picked: [], focus: null, lang: langOf(host.ownerDocument) }, из);
  // участок из ссылки: «смотри на этот» приходит вместе с болями
  state = { ...state, focus: из.node };

  host.classList.add('om-root');
  host.innerHTML =
    '<div class="om-controls"></div>' +
    '<div class="om-canvas"></div>' +
    '<div class="om-side"></div>' +
    '<div class="om-actions"></div>';

  const controls = host.querySelector<HTMLElement>('.om-controls')!;
  const canvas = host.querySelector<HTMLElement>('.om-canvas')!;
  const side = host.querySelector<HTMLElement>('.om-side')!;
  const actions = host.querySelector<HTMLElement>('.om-actions')!;

  /**
   * 🔴 ФОКУС ПЕРЕЖИВАЕТ ПЕРЕРИСОВКУ. Замер ревью: `draw()` переписывает разметку
   * целиком, активный элемент уничтожается — и человек, дотабавшийся до соты и
   * нажавший Enter, улетал в начало документа. Чтобы отметить второй пункт,
   * надо было табаться через всю страницу заново. ARIA-разметка при этом
   * безупречна, а пользоваться с клавиатуры нельзя.
   */
  function keepFocus(fn: () => void): void {
    const было = host.ownerDocument.activeElement as HTMLElement | null;
    const ключ = было?.closest<HTMLElement>('[data-node],[data-symptom]');
    const селектор = ключ?.dataset.node
      ? `[data-node="${CSS.escape(ключ.dataset.node)}"]`
      : ключ?.dataset.symptom
        ? `[data-symptom="${CSS.escape(ключ.dataset.symptom)}"]`
        : null;
    fn();
    if (селектор) host.querySelector<HTMLElement>(селектор)?.focus();
  }

  function draw(): void {
    const d = diagnose(state.picked);
    /*
      Интро секции печатает САМА страница (`data-i18n="ops.intro"`) — она же
      переводит его своим словарём. Бандл своё вступление не рисует: на живой
      странице два абзаца об одном стояли друг под другом.
    */
    /*
      Разметку собирают чистые функции: пока она жила здесь, её не проверял
      никто — ревью подменило пять английских строк русскими, и вся сюита
      осталась зелёной.
    */
    controls.innerHTML = renderControls(state);
    canvas.innerHTML =
      renderMap(d, state) +
      renderPicked(state) +
      renderSummary(d, state) +
      renderZones(d, state) +
      renderLegend(d, state);
    side.innerHTML = renderSide(d, state);
    actions.innerHTML = renderActions(state, opts.diagnostUrl, opts.contactHref);
    обновитьСсылкиСтраницы();
  }

  /**
   * 🔴 КНОПКИ САМОЙ СТРАНИЦЫ ТОЖЕ ВЕДУТ С ВЫБОРОМ. Ревью замерило: главная
   * кнопка героя «Пройти диагност» уходила голой — ни болей, ни меток
   * источника, — то есть человек, пришедший по ссылке из видео и нажавший
   * САМУЮ ЗАМЕТНУЮ кнопку, попадал на пустой диагност, а реклама теряла метку.
   *
   * Страница помечает такие ссылки атрибутом `data-diagnost`; если разметка о
   * нём не знает, ничего не происходит.
   */
  function обновитьСсылкиСтраницы(): void {
    const адрес = buildDiagnostUrl(opts.diagnostUrl, state.picked, state.utm ?? [], state.lang);
    if (!адрес) return;
    host.ownerDocument.querySelectorAll<HTMLAnchorElement>('a[data-diagnost]').forEach((a) => {
      a.href = адрес;
    });
  }

  /**
   * Адрес обновляется БЕЗ записи в историю: иначе «назад» у человека начинает
   * отматывать его же клики по карте вместо возврата на предыдущую страницу.
   */
  function syncUrl(): void {
    const w = view();
    if (!w?.history?.replaceState) return;
    /*
      Язык кладётся в ссылку вместе с выбором: ревью сделало кросс-проверку и
      получило расхождение семи полей из девяти — у отправителя грузинский, у
      получателя русский, потому что язык жил только в `localStorage`.
    */
    const q = selfQuery(state.picked, state.zone ?? null, чужие, state.lang, state.focus);
    // хеш не наш — человек мог прийти по якорю, и стирать его мы не вправе
    const хеш = w.location.hash || '';
    w.history.replaceState(null, '', (q || w.location.pathname) + хеш);
  }

  function onClick(e: Event): void {
    const target = e.target as HTMLElement | null;
    const chip = target?.closest<HTMLElement>('[data-symptom]');
    if (chip) {
      state = togglePain(state, chip.dataset.symptom!);
      keepFocus(draw);
      syncUrl();
      return;
    }
    const зонаКнопка = target?.closest<HTMLElement>('[data-zone]');
    if (зонаКнопка) {
      const id = зонаКнопка.dataset.zone!;
      // повторное нажатие снимает подсветку: человек закончил разглядывать
      state = { ...state, zone: state.zone === id ? null : id, focus: null };
      keepFocus(draw);
      syncUrl();
      return;
    }
    const hex = target?.closest<HTMLElement>('[data-node]');
    if (hex) {
      state = toggleNode(state, hex.dataset.node!);
      keepFocus(draw);
      syncUrl();
    }
  }

  function onKey(e: KeyboardEvent): void {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const hex = (e.target as HTMLElement | null)?.closest<HTMLElement>('[data-node]');
    if (!hex) return;
    e.preventDefault();
    state = toggleNode(state, hex.dataset.node!);
    keepFocus(draw);
    syncUrl();
  }

  /*
    🔴 «НАЗАД» ОБЯЗАН ВЕРНУТЬ И КАРТУ. Ревью показало расхождение: в адресной
    строке одна боль, на экране и в кнопке — две. Причина в том, что мы пишем
    состояние через `replaceState`, а возврат по истории (в том числе к
    якорю `#pains`) — это same-document навигация: адрес меняется, а карта
    остаётся прежней. Человек копирует ссылку и отправляет не то, что видит.
  */
  function onPop(): void {
    const снова = parseLink(view()?.location.search ?? '');
    state = stateFromLink(state, снова);
    чужие = снова.extra;
    draw();
  }

  host.addEventListener('click', onClick);
  host.addEventListener('keydown', onKey);
  view()?.addEventListener('popstate', onPop);

  // язык страницы меняется тумблером в шапке лендинга, события об этом нет
  const observer = new MutationObserver(() => {
    const next = langOf(host.ownerDocument);
    if (next === state.lang) return;
    state = { ...state, lang: next };
    draw();
  });
  observer.observe(host.ownerDocument.documentElement, { attributes: true, attributeFilter: ['lang'] });

  draw();

  return {
    destroy() {
      observer.disconnect();
      host.removeEventListener('click', onClick);
      host.removeEventListener('keydown', onKey);
      view()?.removeEventListener('popstate', onPop);
      host.innerHTML = '';
    },
    toggleSymptom(id: string) {
      // неизвестный пункт молча игнорируется решением в `map-state`: страница и
      // карта развиваются отдельно, и опечатка в разметке не роняет секцию
      state = togglePain(state, id);
      draw();
      syncUrl();
    },
    picked() {
      return state.picked;
    },
  };
}

/** Последняя смонтированная карта — через неё страница отмечает пункты. */
let текущая: OpsMapController | null = null;

/** Автозапуск: секция ставится там, где на странице стоит контейнер. */
export function autoMount(): void {
  const host = document.getElementById('ops-map');
  if (host instanceof HTMLElement) текущая = mountOpsMap(host);
}

/**
 * Отметить пункт на смонтированной карте. Нужна карточкам болей на лендинге:
 * человек узнаёт свою боль в карточке, а карта тут же показывает, что она
 * тянет за собой. Без карты (скрипт не отработал) — тихо ничего.
 */
export function toggleSymptom(id: string): void {
  текущая?.toggleSymptom(id);
}
