/**
 * RENDERING OF THE LANDING SECTION — PURE FUNCTIONS THAT RETURN MARKUP.
 *
 * No DOM, no React: a string into the test and a string out. This is not
 * asceticism but a consequence of two things. The landing page is a single
 * static file with no build step, and pulling React in for one map (203 KB
 * against 61 KB for the whole page) is not worth it. And markup can be checked
 * as a string without a browser — with the same kind of lock that already
 * guards the button below the estimate.
 *
 * 🔴 GEOMETRY, TREE, ICONS AND CASCADE ARE TAKEN FROM THE DIAGNOSTIC AS IS.
 * There is not a single layout formula of its own here: two diverging maps
 * are two different maps, and a visitor coming from the landing page to the
 * diagnostic would see a different picture of their business. Hence `fix`
 * too: the "who fixes it" axis is marked on the nodes.
 */
import { zoneIcon } from '../config/zone-icons.js';
import { buildDiagnostUrl } from '../logic/deep-link.js';
import { nodeById, type FixKind } from '../config/template-tree.js';
import { branchOf, edgeKey } from '../logic/branch.js';
import { painStyle, type Diagnosis } from '../logic/diagnose.js';
import { edgePath, hexPoints, HEX_R, layoutTree } from '../logic/honeycomb.js';
import { fixMix, fixShare, FIX_ORDER } from '../logic/fix-mix.js';
import {
  FIX_COPY,
  nodeRole,
  painMeaning,
  LANDING_COPY,
  LANDING_SYMPTOMS,
  nodeTitle,
  painLabel,
  symptomTitle,
  zoneTitle,
  type Lang,
} from './copy-landing.js';

/** Escapes text that goes into the markup as a string. */
export function esc(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export interface MapState {
  /** checked symptoms */
  picked: readonly string[];
  /** the selected node — shows its branch in both directions */
  focus: string | null;
  lang: Lang;
  /** a whole zone — arrival via a `?zone=` link */
  zone?: string | null;
  /** source tags from the incoming address: passed on to the diagnostic as is */
  utm?: ReadonlyArray<readonly [string, string]>;
  /**
   * Items that CAME FROM THE LINK — even if the visitor has already unchecked them.
   *
   * 🔴 WITHOUT THIS, UNCHECKING = DELETING. `?pain=unknown-margin` drew a fifth
   * chip, the visitor unchecked it — and the chip disappeared from the markup
   * completely, with no way to bring it back (there is no history entry, we
   * write via `replaceState`). One problem was replaced by another.
   */
  fromLink?: readonly string[];
}

/**
 * The map as SVG. Cells, zone backdrops, edges of the selected node's branch.
 *
 * Edges are drawn ONLY for the selected node — as in the diagnostic: thirty
 * lines on screen read as a web, and that has been verified on the live page.
 */
export function renderMap(diagnosis: Diagnosis, state: MapState): string {
  const layout = layoutTree();
  const задето = new Map(diagnosis.nodes.map((n) => [n.nodeId, n]));
  const ветка = state.focus ? branchOf(state.focus) : null;

  /*
    🔴 A LABEL ON THE MAP — ONLY FOR THE ACTIVE ZONE. On a phone the elements
    overlapped each other. Six permanent labels land on neighbouring clusters
    at ANY readable font size — this was measured in the diagnostic and solved
    there: zone names live in a list below the map, and on the map itself only
    the zone whose node is selected is labelled.

    The first attempt was weaker: the label was moved out along the layout ray,
    and the lock checked its anchor POINT. The point was honestly outside the
    foreign circle, while the line «Люди и правила» ran 40 px into it with its
    WIDTH — measured on the live page. The lock measured something other than
    what the eye sees.
  */
  /*
    🔴 THERE IS NO TEXT ON THE MAP AT ALL — THE THIRD AND FINAL ATTEMPT. First
    all zones had labels and they landed on neighbouring clusters. Then one
    remained, on the active zone — and on the live page «Люди и правила»
    overlapped the `debts` cell by 15×15 px at a width of 390 and by 20×20 at 520.

    The cause is not the offset: the label font size is set in CSS and grows on
    a narrow screen (9 → 12 → 15), while the map does not get any roomier. The
    lock did not see it because it was nailed to the number 9 — i.e. it checked
    the only width at which the defect did not occur.

    The active zone's name is now highlighted in the list BELOW the map, where
    text has room and a proper font size on any screen.
  */
  // the backdrop is highlighted both when a node is selected and when the zone itself is selected in the list
  const зонаАктивного = state.focus ? nodeById(state.focus)?.zone ?? null : state.zone ?? null;
  const зоны = layout.zones
    .map((z) => `<circle class="om-zone${z.id === зонаАктивного ? ' on' : ''}" ` +
      `cx="${z.x.toFixed(2)}" cy="${z.y.toFixed(2)}" r="${z.r.toFixed(2)}"/>`)
    .join('');

  const связи = ветка
    ? layout.edges
        .filter((e) => ветка.edges.has(edgeKey(e.from, e.to)))
        .map((e) => `<path class="om-edge on" d="${edgePath(e)}"/>`)
        .join('')
    : '';

  const соты = layout.nodes
    .map((n) => {
      const узел = nodeById(n.id);
      const бол = задето.get(n.id);
      const стиль = painStyle(бол?.pain ?? 0);
      /*
        A zone from a `?zone=` link is highlighted as a whole: its nodes stay
        bright, the rest of the map dims with the same technique as the branch of
        the selected node. The two dimmings do not conflict — the branch is
        stronger because it is about the visitor's specific choice, while the zone
        is about what they came with.
      */
      const внеЗоны = !ветка && state.zone ? узел?.zone !== state.zone : false;
      const тусклый = (ветка && !ветка.lit.has(n.id)) || внеЗоны ? ' dim' : '';
      const активный = state.focus === n.id ? ' focused' : '';
      const значок = zoneIcon(узел?.zone ?? 'data')
        .map((d) => `<path d="${d}"/>`)
        .join('');
      const масштаб = ((HEX_R * 1.05) / 24).toFixed(4);
      return (
        `<g class="om-hex pain-${бол?.pain ?? 0} fix-${узел?.fix ?? 'self'}${тусклый}${активный}" ` +
        `data-node="${esc(n.id)}" tabindex="0" role="button" ` +
        `aria-label="${esc(nodeTitle(n.id, state.lang))} — ${esc(painLabel(бол?.pain ?? 0, state.lang, стиль.label))}">` +
        `<polygon class="om-hex-body" points="${hexPoints(n.x, n.y, HEX_R)}"/>` +
        `<g class="om-hex-icon" transform="translate(${n.x.toFixed(2)} ${n.y.toFixed(2)}) scale(${масштаб}) translate(-12 -12)" aria-hidden="true">${значок}</g>` +
        `<text class="om-hex-mark" x="${(n.x + HEX_R * 0.52).toFixed(2)}" y="${(n.y - HEX_R * 0.46).toFixed(2)}" aria-hidden="true">${esc(стиль.mark)}</text>` +
        `</g>`
      );
    })
    .join('');

  /*
    🔴 NOT `role="img"`. Measured on the live page: with it the accessibility
    tree shows the map as a single image, and the eighteen cells with
    `role="button"` inside disappear — a screen-reader user can neither learn
    about the nodes nor select them, although they are clickable with a mouse.
    `group` keeps the label on the map and does not hide its contents.
  */
  /*
    🔴 THE LABEL OF THE SELECTED NODE. Measured on the live page: a cell holds
    only the zone icon and the state glyph, while the name lives only in
    `aria-label` — a sighted visitor sees "something red in the top circle" and
    cannot find out that it is «Поток заявок». The screen reader knew more about
    the map than the eye.

    The name is shown for ONE node at a time (the selected one) — eighteen
    labels inside cells come out at ~7px on a phone; this was measured in the
    diagnostic and recorded there in `honeycomb.ts`. The full list is the legend
    below the map.
  */
  /*
    🔴 THERE ARE NO NAMES ON THE MAP AT ALL — neither zones nor nodes. The node
    label stood below the cell at 1.75 radii, while neighbouring centres are
    √3·R ≈ 1.73 apart: it landed exactly on a neighbour's state glyph (measured
    in production: 16×3 px). Moving it outside the zone circle took it into the
    neighbouring cluster — the distance to a foreign cell became 0. Two tuning
    rounds in a row mean that room is being sought where there is none: the map
    is dense by construction.

    The selected node's name is now a LINE BELOW THE MAP (`renderPicked`), where
    text has both room and a proper font size.
  */

  return (
    `<svg class="om-map" viewBox="${layout.viewBox}" ` +
    `role="group" aria-label="${esc(LANDING_COPY[state.lang].eyebrow)}">` +
    `<g class="om-zones">${зоны}</g><g class="om-edges">${связи}</g><g class="om-hexes">${соты}</g></svg>`
  );
}

/**
 * ZONE LIST BELOW THE MAP — permanent names as ordinary text.
 *
 * On the map the label font size is set by its geometry and drops to
 * unreadable on a narrow screen; here it is proper on any screen. Next to the
 * name — how many nodes of the zone are affected: the same measure that is
 * lit on the map, otherwise the list and the map tell different stories.
 */
export function renderZones(diagnosis: Diagnosis, state: MapState): string {
  /*
    🔴 TWO LISTS IN A ROW ARE A MESS, NOT DETAIL. Measured on the live page:
    below the map came the summary, the zone list and the node legend — three
    lists about the same thing, 620 px of small text.

    The lists are split by state: while nothing is checked, the zone list is
    the map legend ("what are these blobs"); once the visitor checks a pain, its
    place is taken by the list of affected nodes, which answers a new question —
    "what exactly hurts".
  */
  if (diagnosis.nodes.length > 0) return '';
  const layout = layoutTree();
  const задето = new Set(diagnosis.nodes.map((n) => n.nodeId));
  const строки = layout.zones
    .map((z) => {
      const свои = layout.nodes.filter((n) => n.zone === z.id);
      const горит = свои.filter((n) => задето.has(n.id)).length;
      const счёт = горит > 0 ? ` · ${горит}/${свои.length}` : '';
      // the zone of the selected node is named here: there is no text on the map any more
      const активна = state.focus
        ? nodeById(state.focus)?.zone === z.id
        : state.zone === z.id;
      /*
        🔴 THE LIST IS A CONTROL, NOT A CAPTION. Without names on the map the six
        grey blobs are connected to nothing, and "which blob is which zone" cannot
        be inferred from the interface. Names cannot return to the map (they
        overlap there at any font size), so the link goes the other way: tapping a
        name highlights its zone on the map.
      */
      return (
        `<li class="om-zone-item${горит > 0 ? ' touched' : ''}${активна ? ' on' : ''}">` +
        `<button type="button" class="om-zone-btn" data-zone="${esc(z.id)}" aria-pressed="${активна}">` +
        `${esc(zoneTitle(z.id, state.lang))}${счёт}</button></li>`
      );
    })
    .join('');
  return `<ul class="om-zone-list">${строки}</ul>`;
}

/**
 * LINE BELOW THE MAP: what exactly is selected and what this node does in the business.
 *
 * Without a selection there is no line — an empty caption would take space
 * and flicker on every click. The node's role is taken from the diagnostic's
 * tree, so the explanation on the landing page and in the diagnostic is the same.
 */
export function renderPicked(state: MapState): string {
  if (!state.focus) return '';
  const узел = nodeById(state.focus);
  if (!узел) return '';
  // the role is translated into all three languages: previously only Russian readers saw it
  const роль = nodeRole(state.focus, state.lang);
  return (
    `<p class="om-picked" data-node="${esc(state.focus)}">` +
    `<b>${esc(nodeTitle(state.focus, state.lang))}</b>` +
    (роль ? ` — ${esc(роль)}` : '') +
    `</p>`
  );
}

/** How many zones are affected — counted over the same nodes that are lit on the map. */
function зонЗадето(diagnosis: Diagnosis): number {
  const зоны = new Set<string>();
  for (const n of diagnosis.nodes) {
    const зона = nodeById(n.nodeId)?.zone;
    if (зона) зоны.add(зона);
  }
  return зоны.size;
}

/**
 * SUMMARY BELOW THE MAP — THE MAIN SALES LINE.
 *
 * It answers the question the visitor tapped for: "so what?". One pain — in
 * its own words plus its reach; several — a running tally, which is the
 * argument for going to the diagnostic. The numbers come from the same
 * diagnosis that draws the map, so the line and the picture cannot diverge.
 */
export function renderSummary(diagnosis: Diagnosis, state: MapState): string {
  const copy = LANDING_COPY[state.lang];
  const зона = state.zone ? layoutTree().zones.find((z) => z.id === state.zone) : null;
  if (зона) {
    // count the nodes of THIS zone specifically: the lock used to guard only the
    // presence of a digit, and "18 nodes" in a zone of three passed green
    const своих = layoutTree().nodes.filter((n) => n.zone === зона.id).length;
    return `<p class="om-summary" data-zone="${esc(зона.id)}">${esc(copy.zoneLine(zoneTitle(зона.id, state.lang), своих))}</p>`;
  }

  if (state.picked.length === 0) return '';

  const узлов = diagnosis.nodes.length;
  const зон = зонЗадето(diagnosis);

  if (state.picked.length === 1) {
    const id = state.picked[0]!;
    // the meaning of the pain — in the page language; English and Georgian used to
    // get the bare heading the visitor had just tapped anyway
    const строка = painMeaning(id, state.lang);
    return (
      `<p class="om-summary" data-pain="${esc(id)}">` +
      `<b>${esc(symptomTitle(id, state.lang))}</b>` +
      (строка ? ` — ${esc(строка)}` : '') +
      `<span class="om-reach">${esc(copy.reachOne(узлов, зон))}</span>` +
      `</p>`
    );
  }

  return (
    `<p class="om-summary" data-pains="${esc(state.picked.join(','))}">` +
    `<span class="om-reach om-reach-many">${esc(copy.reachMany(state.picked.length, узлов, зон))}</span>` +
    `</p>`
  );
}

/**
 * LEGEND BELOW THE MAP — THE ONLY PLACE WHERE NODES ARE NAMED IN WORDS.
 *
 * Without it the paragraph above the section promises "the map will show
 * which areas of the business this affects" but shows coloured hexagons
 * without names. The "who fixes it" level is named here too: the breakdown on
 * the right gives numbers, the legend ties a number to a specific node.
 *
 * Only AFFECTED nodes are listed: eighteen rows below the map is no longer a
 * legend but a table, and nobody reads it.
 */
export function renderLegend(diagnosis: Diagnosis, state: MapState): string {
  if (diagnosis.nodes.length === 0) return '';
  const порядок = [...diagnosis.nodes].sort((a, b) => b.pain - a.pain || a.order - b.order);
  /*
    🔴 THE FIRST FIVE, THE REST COLLAPSED. Eleven rows of fifty pixels each gave
    a 544 px list nobody reads: people look at the top two or three. The order
    here is by pain strength, so the top rows are the main ones, and the tail
    is available on tap.
  */
  const ПОКАЗЫВАЕМ = 5;
  const видимые = порядок.slice(0, ПОКАЗЫВАЕМ);
  const скрытые = порядок.slice(ПОКАЗЫВАЕМ);
  const строки = видимые
    .map((n) => {
      const узел = nodeById(n.nodeId);
      const стиль = painStyle(n.pain);
      const ступень = FIX_COPY[state.lang][узел?.fix ?? 'self'].title;
      const выбран = state.focus === n.nodeId ? ' on' : '';
      return (
        `<li class="om-leg pain-${n.pain}${выбран}"><button type="button" class="om-leg-btn" data-node="${esc(n.nodeId)}">` +
        `<span class="om-leg-mark" aria-hidden="true">${esc(стиль.mark)}</span>` +
        `<span class="om-leg-name">${esc(nodeTitle(n.nodeId, state.lang))}</span>` +
        `<span class="om-leg-fix">${esc(ступень)}</span>` +
        `</button></li>`
      );
    })
    .join('');
  const хвост =
    скрытые.length > 0
      ? `<li class="om-leg-more"><details><summary>${esc(LANDING_COPY[state.lang].more(скрытые.length))}</summary>` +
        `<ul class="om-legend om-legend-rest">${скрытые
          .map((n) => {
            const узел = nodeById(n.nodeId);
            const стиль = painStyle(n.pain);
            const ступень = FIX_COPY[state.lang][узел?.fix ?? 'self'].title;
            return (
              `<li class="om-leg pain-${n.pain}"><button type="button" class="om-leg-btn" data-node="${esc(n.nodeId)}">` +
              `<span class="om-leg-mark" aria-hidden="true">${esc(стиль.mark)}</span>` +
              `<span class="om-leg-name">${esc(nodeTitle(n.nodeId, state.lang))}</span>` +
              `<span class="om-leg-fix">${esc(ступень)}</span>` +
              `</button></li>`
            );
          })
          .join('')}</ul></details></li>`
      : '';
  return `<ul class="om-legend">${строки}${хвост}</ul>`;
}

/**
 * Symptom chips: what the visitor checks.
 *
 * 🔴 WHAT CAME FROM THE LINK IS SHOWN TOO. The page has four items, while the
 * diagnostic has fourteen pains: a video link like `?pain=unknown-margin`
 * checked a pain that could not be unchecked — no chip, no card, only editing
 * the address by hand. A pain from the link is appended to the end of the
 * list: the visitor sees what exactly is checked and can uncheck it.
 */
export function renderChips(state: MapState): string {
  // show both what the visitor checked and what they came with: unchecking
  // must not take the control itself away
  const извне = [...new Set([...(state.fromLink ?? []), ...state.picked])].filter(
    (id) => !LANDING_SYMPTOMS.includes(id),
  );
  return [...LANDING_SYMPTOMS, ...извне].map((id) => {
    const выбран = state.picked.includes(id);
    return (
      `<button type="button" class="om-chip${выбран ? ' on' : ''}" data-symptom="${esc(id)}" ` +
      `aria-pressed="${выбран}">${esc(symptomTitle(id, state.lang))}</button>`
    );
  }).join('');
}

/** Control panel: items to check and a privacy reminder. */
export function renderControls(state: MapState): string {
  return (
    `<div class="om-chips">${renderChips(state)}</div>` +
    `<p class="om-hint">${esc(LANDING_COPY[state.lang].hint)}</p>`
  );
}

/** Right column: the breakdown and the disclaimer about a typical estimate. */
export function renderSide(diagnosis: Diagnosis, state: MapState): string {
  return (
    renderMix(diagnosis, state.lang) +
    `<p class="om-disclaimer">${esc(LANDING_COPY[state.lang].disclaimer)}</p>`
  );
}

/**
 * Two routes below the section: the full estimate and a conversation.
 *
 * The addresses are escaped although today they are constants: `mountOpsMap`
 * is exported as a global onto the production page, and an address with a
 * quote injected a live event handler — verified on the live page.
 */
export function renderActions(state: MapState, diagnostUrl: string, contactHref: string): string {
  const copy = LANDING_COPY[state.lang];
  /*
    🔴 THE BUTTON SPEAKS ABOUT WHAT THE VISITOR HAS ALREADY DONE. An empty map —
    "full diagnostic"; one pain (usually an arrival from a video link) — "check
    the other areas"; two or more — the visitor has already assembled their
    picture and is offered to take it along. The same text in all three states
    looks like a banner that hangs there regardless of what is going on.
  */
  const надпись =
    state.picked.length >= 2 ? copy.ctaMap : state.picked.length === 1 ? copy.ctaDeep : copy.ctaFull;
  const адрес = buildDiagnostUrl(diagnostUrl, state.picked, state.utm ?? [], state.lang);
  // nowhere to lead — no button: a link with an empty href leads to the page
  // itself and reads as "I clicked and nothing happened"
  const главная = адрес
    ? `<a class="om-cta om-cta-main" href="${esc(адрес)}" target="_blank" rel="noopener noreferrer">${esc(надпись)}</a>`
    : '';
  return главная + `<a class="om-cta om-cta-quiet" href="${esc(contactHref)}">${esc(copy.ctaTalk)}</a>`;
}

/**
 * The "who fixes it" breakdown. Shown ONLY when something is checked: an
 * empty breakdown of three zeros looks like a bug, not an invitation.
 */
export function renderMix(diagnosis: Diagnosis, lang: Lang): string {
  const mix = fixMix(diagnosis);
  const copy = LANDING_COPY[lang];
  if (mix.total === 0) return `<p class="om-empty">${esc(copy.empty)}</p>`;

  const строки = FIX_ORDER.map((kind: FixKind) => {
    const c = FIX_COPY[lang][kind];
    const доля = fixShare(mix, kind);
    return (
      `<li class="om-fix fix-${kind}"${mix[kind] === 0 ? ' data-zero="1"' : ''}>` +
      `<span class="om-fix-count">${mix[kind]}</span>` +
      `<span class="om-fix-title">${esc(c.title)}</span>` +
      `<span class="om-fix-hint">${esc(c.hint)}</span>` +
      `<span class="om-fix-bar" style="--share:${доля}%"></span>` +
      `</li>`
    );
  }).join('');

  return (
    `<div class="om-mix"><h3 class="om-mix-title">${esc(copy.mixTitle)}</h3>` +
    // the affected count is in the summary below the map; here it was a second
    // voice about the same thing
    '' +
    `<ul class="om-fix-list">${строки}</ul></div>`
  );
}
