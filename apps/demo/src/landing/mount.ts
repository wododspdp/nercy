/**
 * MOUNTING THE SECTION INTO THE LANDING PAGE.
 *
 * The only file that knows about the DOM. Everything that can be checked
 * without a browser lives in `render.ts` as strings; here — only events and
 * markup substitution.
 *
 * The language is taken from THE PAGE ITSELF (`<html lang>`) and switches
 * with it: the landing page is multilingual, the header toggle changes
 * `lang`, and the section must follow it instead of living its own life. A
 * `MutationObserver` catches this because the landing page emits no
 * language-change events.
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
  /** where the "full diagnostic" button leads */
  diagnostUrl?: string;
  /** anchor of the contact-form section on the landing page itself */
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

/** What the page uses to control the mounted map from outside. */
export interface OpsMapController {
  /** remove the section and its handlers */
  destroy(): void;
  /**
   * Check a symptom from outside — this is how the pain cards on the page light
   * up their nodes. A repeated call with the same item unchecks it, like a click.
   */
  toggleSymptom(id: string): void;
  /** which items are checked right now */
  picked(): readonly string[];
}

export function mountOpsMap(host: HTMLElement, options: MountOptions = {}): OpsMapController {
  const opts = { ...DEFAULTS, ...options };
  /*
    🔴 STATE COMES FROM THE ADDRESS AND GOES BACK THERE. A visitor arrives from
    a video link (`?pain=chat-leads`) and must see that pain already checked;
    everything they check afterwards must get into the address — otherwise the
    link can be neither copied nor sent, which is the whole point.

    No `localStorage`: the same link must open the same way for everyone, while
    storage makes the browsing history part of the state.
  */
  const view = (): (Window & typeof globalThis) | null => host.ownerDocument.defaultView;
  const из = parseLink(view()?.location.search ?? '');
  // everything the visitor came with (gclid, ref and so on) stays with them
  let чужие = из.extra;
  let state: MapState = stateFromLink({ picked: [], focus: null, lang: langOf(host.ownerDocument) }, из);
  // a node from the link: "look at this one" arrives together with the pains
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
   * 🔴 FOCUS SURVIVES A REDRAW. `draw()` rewrites the markup entirely, the
   * active element is destroyed — and a visitor who tabbed to a cell and
   * pressed Enter was thrown to the start of the document. To check a second
   * item they had to tab through the whole page again. The ARIA markup was
   * flawless, yet the map was unusable from the keyboard.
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
      The section intro is printed by THE PAGE ITSELF (`data-i18n="ops.intro"`) —
      and translated by its own dictionary. The bundle does not draw its own
      intro: on the live page two paragraphs about the same thing stood one under
      the other.
    */
    /*
      The markup is built by pure functions: while it lived here, nobody checked
      it — replacing five English strings with Russian ones left the whole suite
      green.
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
   * 🔴 THE PAGE'S OWN BUTTONS CARRY THE SELECTION TOO. The main hero button
   * "Take the diagnostic" used to leave bare — no pains, no source tags — so a
   * visitor who came from a video link and pressed THE MOST PROMINENT button
   * landed on an empty diagnostic, and the ad lost its tag.
   *
   * The page marks such links with the `data-diagnost` attribute; if the markup
   * does not know about it, nothing happens.
   */
  function обновитьСсылкиСтраницы(): void {
    const адрес = buildDiagnostUrl(opts.diagnostUrl, state.picked, state.utm ?? [], state.lang);
    if (!адрес) return;
    host.ownerDocument.querySelectorAll<HTMLAnchorElement>('a[data-diagnost]').forEach((a) => {
      a.href = адрес;
    });
  }

  /**
   * The address is updated WITHOUT a history entry: otherwise "back" starts
   * rewinding the visitor's own clicks on the map instead of returning to the
   * previous page.
   */
  function syncUrl(): void {
    const w = view();
    if (!w?.history?.replaceState) return;
    /*
      The language goes into the link together with the selection: a cross-check
      showed seven of nine fields diverging — Georgian for the sender, Russian for
      the recipient, because the language lived only in `localStorage`.
    */
    const q = selfQuery(state.picked, state.zone ?? null, чужие, state.lang, state.focus);
    // the hash is not ours — the visitor may have come via an anchor, and we have no right to erase it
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
      // a repeated tap clears the highlight: the visitor is done looking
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
    🔴 "BACK" MUST RESTORE THE MAP TOO. A mismatch was observed: one pain in the
    address bar, two on screen and in the button. The reason is that we write
    state via `replaceState`, while going back in history (including to the
    `#pains` anchor) is a same-document navigation: the address changes, the map
    stays the same. The visitor copies the link and sends something other than
    what they see.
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

  // the page language is changed by the toggle in the landing header; there is no event for it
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
      // an unknown item is silently ignored by the decision in `map-state`: the page and
      // the map evolve separately, and a typo in the markup does not crash the section
      state = togglePain(state, id);
      draw();
      syncUrl();
    },
    picked() {
      return state.picked;
    },
  };
}

/** The last mounted map — the page checks items through it. */
let текущая: OpsMapController | null = null;

/** Auto-start: the section is mounted wherever the page has the container. */
export function autoMount(): void {
  const host = document.getElementById('ops-map');
  if (host instanceof HTMLElement) текущая = mountOpsMap(host);
}

/**
 * Check an item on the mounted map. Needed by the pain cards on the landing
 * page: the visitor recognises their pain in a card, and the map immediately
 * shows what it drags along. Without a map (the script did not run) — quietly
 * nothing.
 */
export function toggleSymptom(id: string): void {
  текущая?.toggleSymptom(id);
}
