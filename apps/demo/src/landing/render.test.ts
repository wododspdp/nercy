/**
 * LOCKS ON THE LANDING SECTION.
 *
 * The markup is checked as a string — the very one that goes into the page. A
 * browser is needed later and for something else (that it is visible and
 * clickable); here we guard properties that break silently: the map did not
 * lose nodes, a checked item lights up its node, edges do not hang as a
 * permanent web, the English version is really English.
 */
import { describe, expect, it } from 'vitest';
import { nodeById, TREE_NODES, TREE_ZONES } from '../config/template-tree.js';
import { branchOf } from '../logic/branch.js';
import { diagnose } from '../logic/diagnose.js';
import { fixMix } from '../logic/fix-mix.js';
import { FIX_COPY, LANDING_SYMPTOMS, nodeTitle, symptomTitle } from './copy-landing.js';
import { FIX_ORDER, fixShare } from '../logic/fix-mix.js';
import {
  esc,
  renderActions,
  renderChips,
  renderControls,
  renderLegend,
  renderMap,
  renderMix,
  renderSide,
  type MapState,
  renderPicked,
  renderSummary,
  renderZones,
} from './render.js';

const пусто: MapState = { picked: [], focus: null, lang: 'ru' };
const выбрано: MapState = { picked: ['chat-leads', 'unknown-margin'], focus: null, lang: 'ru' };

const сот = (html: string): number => (html.match(/class="om-hex /g) ?? []).length;

describe('карта секции', () => {
  it('рисует все узлы дерева, а не подмножество', () => {
    const html = renderMap(diagnose([]), пусто);
    expect(сот(html)).toBe(TREE_NODES.length);
    for (const n of TREE_NODES) expect(html).toContain(`data-node="${n.id}"`);
  });

  it('отмеченный пункт зажигает свой участок и тянет соседние', () => {
    const d = diagnose(['chat-leads']);
    const html = renderMap(d, { ...пусто, picked: ['chat-leads'] });
    // the source is lit the strongest
    expect(html).toMatch(/class="om-hex pain-3[^"]*" data-node="traffic"/);
    // cascade: pulled-along nodes are in the markup and hurt less
    const подтянутые = d.nodes.filter((n) => n.level > 0);
    expect(подтянутые.length, 'каскад пуст — тянуть было бы нечего').toBeGreaterThan(0);
    for (const n of подтянутые) {
      expect(html).toMatch(new RegExp(`class="om-hex pain-[12][^"]*" data-node="${n.nodeId}"`));
    }
  });

  it('без выбранного участка связи не рисуются — иначе паутина', () => {
    // the `om-edges` container is always in the markup — count the lines themselves
    expect(renderMap(diagnose(['chat-leads']), выбрано)).not.toContain('<path class="om-edge');
  });

  it('выбранный участок показывает свои связи и гасит остальную карту', () => {
    const html = renderMap(diagnose(['chat-leads']), { ...выбрано, focus: 'traffic' });
    expect((html.match(/<path class="om-edge/g) ?? []).length, 'связи ветки не нарисованы').toBeGreaterThan(0);
    expect(html).toContain('focused');
    expect((html.match(/ dim/g) ?? []).length, 'остальная карта не притушена').toBeGreaterThan(0);
  });

  /**
   * 🔴 ZONE LABELS DO NOT OVERLAP BECAUSE THEY ARE NOT ON THE MAP. The defect
   * was seen on a phone: elements overlapping each other. Six permanent labels
   * land on neighbouring clusters at any readable font size, and moving them
   * out along a ray does not cure it: the lock checked the anchor POINT, while
   * the line «Люди и правила» ran 40 px into a foreign circle with its WIDTH
   * (measured in the browser). Zone names moved to a list below the map; on the
   * map exactly one zone is labelled — the one whose node is selected.
   */
  /**
   * 🔴 THERE IS NO TEXT ON THE MAP AT ALL — THE THIRD REVISION AFTER THREE
   * MEASUREMENTS. First all zones had labels and they landed on neighbouring
   * clusters; then one remained, on the active zone — and on the live page
   * «Люди и правила» overlapped the `debts` cell by 15×15 px at a width of 390.
   *
   * The earlier lock did not see it because it computed the width for font size
   * 9, hard-coded as a NUMBER — while the CSS sets 12 and 15 on a narrow
   * screen. Checking "does it fit" at every font size is pointless: the map
   * does not get any roomier. So the invariant is now simple and
   * layout-independent — NOT A SINGLE text element is drawn on the map.
   */
  it('на карте нет подписей — только знаки состояния внутри сот', () => {
    for (const узел of [null, ...TREE_NODES.map((n) => n.id)]) {
      const html = renderMap(diagnose(['chat-leads']), { ...пусто, picked: ['chat-leads'], focus: узел });
      const классы = [...html.matchAll(/<text class="([^"]+)"/g)].map((m) => m[1]);
      const чужие = классы.filter((c) => c !== 'om-hex-mark');
      expect(чужие, `на карте появилась подпись при выборе ${узел ?? 'ничего'}`).toEqual([]);
      // the state glyph is the second channel after colour (WCAG 1.4.1); it must stay
      expect(классы.length, 'исчезли знаки состояния').toBe(TREE_NODES.length);
    }
  });

  /**
   * 🔴 THE LISTS ARE SPLIT BY STATE. While nothing is checked, the zone list is
   * the map legend ("what are these blobs"); once the visitor checks a pain,
   * the list of affected nodes takes its place. Three lists in a row read as a
   * mess, and the measurement confirmed it: 620 px of small text.
   */
  it('зона выбранного участка подсвечена в СПИСКЕ под картой, и только она', () => {
    const d = diagnose([]);
    const html = renderZones(d, { ...пусто, focus: 'traffic' });
    // the zone name became a button: otherwise the link "blob on the map ↔ name" cannot be inferred
    const активные = [...html.matchAll(/<li class="om-zone-item[^"]*\bon\b[^"]*"><button[^>]*data-zone="([^"]+)"/g)].map((m) => m[1]);
    expect(активные, 'подсвечена не одна зона').toEqual([nodeById('traffic')!.zone]);
    // without a selected node there is no highlight at all
    expect(renderZones(d, пусто)).not.toMatch(/om-zone-item[^"]*\bon\b/);
    // and with a checked pain the list gives way to the list of affected nodes
    expect(renderZones(diagnose(['chat-leads']), { ...пусто, picked: ['chat-leads'] })).toBe('');
  });

  /**
   * 🔴 THE LEGEND DOES NOT BLOAT. Its docstring promises "affected only:
   * eighteen rows is no longer a legend but a table", but only the early exit
   * "no selection — no legend" was locked. Mixing all tree nodes into it left
   * 341 tests green while an 18-row table appeared below the map.
   */
  it('в легенде ровно столько строк, сколько участков задето', () => {
    for (const набор of [['chat-leads'], ['chat-leads', 'manual-report'], [...LANDING_SYMPTOMS]]) {
      const d = diagnose(набор);
      const html = renderLegend(d, { ...пусто, picked: набор });
      const строк = (html.match(/<li class="om-leg /g) ?? []).length;
      expect(строк, `легенда разошлась с диагнозом на наборе ${набор.join(',')}`).toBe(d.nodes.length);
      expect(строк, 'легенда распечатала всё дерево').toBeLessThan(TREE_NODES.length);
    }
  });

  /**
   * 🔴 THE LEGEND ORDER IS MEANING, NOT DECORATION. What hurts most is on top:
   * people read the first two rows, not all six. Reversing the sort went
   * unnoticed by every test.
   */
  it('легенда идёт от самого больного к спокойному', () => {
    const набор = [...LANDING_SYMPTOMS];
    const html = renderLegend(diagnose(набор), { ...пусто, picked: набор });
    const боли = [...html.matchAll(/<li class="om-leg pain-([1-3])/g)].map((m) => Number(m[1]));
    expect(боли.length).toBeGreaterThan(1);
    for (let k = 1; k < боли.length; k++) {
      expect(боли[k]!, `строка ${k} болит сильнее предыдущей — порядок перевёрнут`).toBeLessThanOrEqual(боли[k - 1]!);
    }
  });

  it('список зон под картой называет ВСЕ зоны, а не только задетые', () => {
    const html = renderZones(diagnose([]), пусто);
    const строки = [...html.matchAll(/data-zone="([^"]+)"[^>]*>([^<]+)</g)];
    expect(строки.length).toBe(TREE_ZONES.length);
    for (const z of TREE_ZONES) {
      expect(строки.some((m) => m[1] === z.id && m[2]!.startsWith(z.title)), `зоны «${z.title}» нет в списке`).toBe(true);
    }
  });

  /**
   * 🔴 THE COUNT IN THE LIST IS CHECKED AGAINST THE MAP MARKUP, not against the
   * function that produced it: the same technique as for the "who fixes it"
   * breakdown — a self-referential oracle is silent exactly when the screen lies.
   */
  it('счётчик зоны в списке сходится с горящими сотами на карте', () => {
    const d = diagnose(['chat-leads', 'unknown-margin']);
    const state: MapState = { ...пусто, picked: ['chat-leads', 'unknown-margin'] };
    const карта = renderMap(d, state);
    const поКарте = new Map<string, number>();
    for (const m of карта.matchAll(/class="om-hex pain-([1-3])[^"]*" data-node="([^"]+)"/g)) {
      const зона = nodeById(m[2]!)?.zone;
      if (зона) поКарте.set(зона, (поКарте.get(зона) ?? 0) + 1);
    }
    expect([...поКарте.values()].reduce((a, b) => a + b, 0), 'на карте ничего не горит').toBeGreaterThan(0);
    for (const m of renderZones(d, state).matchAll(/data-zone="([^"]+)">([^<]+)</g)) {
      const [, id, текст] = m;
      const счёт = /· (\d+)\//.exec(текст!);
      expect(Number(счёт?.[1] ?? 0), `зона ${id}: список и карта расходятся («${текст}»)`).toBe(поКарте.get(id!) ?? 0);
    }
  });

  it('ступень «кто чинит» попадает в разметку узла — по ней красится сота', () => {
    const html = renderMap(diagnose([]), пусто);
    for (const kind of ['self', 'setup', 'build']) {
      expect(html, `ни одного узла со ступенью ${kind}`).toContain(`fix-${kind}`);
    }
  });
});

describe('чипы симптомов', () => {
  /**
   * 🔴 A PAIN FROM THE LINK MUST HAVE A CONTROL. The page has four items, while
   * the diagnostic has fourteen pains: `?pain=unknown-margin` lit up the map,
   * but there was nothing to uncheck it with — no chip, no card, only editing
   * the address by hand.
   */
  it('пришедшая по ссылке боль получает свой чип', () => {
    const state: MapState = { ...пусто, picked: ['unknown-margin'] };
    const html = renderChips(state);
    expect(html, 'чипа для пришедшей боли нет — снять её нечем').toContain('data-symptom="unknown-margin"');
    expect(html).toMatch(/class="om-chip on" data-symptom="unknown-margin"/);
    // its own four are still in place
    for (const id of LANDING_SYMPTOMS) expect(html).toContain(`data-symptom="${id}"`);
    expect((html.match(/om-chip/g) ?? []).length).toBe(LANDING_SYMPTOMS.length + 1);
  });

  /**
   * 🔴 UNCHECKING DOES NOT TAKE THE CONTROL AWAY. A pain from the link got a
   * chip, the visitor unchecked it — and the chip disappeared completely, with
   * no way to bring it back (there is no history entry, we write via
   * `replaceState`). One problem was replaced by another.
   */
  it('чип пришедшей боли остаётся и после снятия отметки', () => {
    const снято: MapState = { ...пусто, picked: [], fromLink: ['unknown-margin'] };
    const html = renderChips(снято);
    expect(html, 'чип исчез вместе с отметкой').toContain('data-symptom="unknown-margin"');
    expect(html).toMatch(/class="om-chip" data-symptom="unknown-margin"/);
    expect((html.match(/om-chip/g) ?? []).length).toBe(LANDING_SYMPTOMS.length + 1);
  });

  it('без пришедших болей список не разбухает', () => {
    expect((renderChips(пусто).match(/om-chip/g) ?? []).length).toBe(LANDING_SYMPTOMS.length);
  });


  it('показывают ровно отобранные пункты', () => {
    const html = renderChips(пусто);
    expect((html.match(/om-chip/g) ?? []).length).toBe(LANDING_SYMPTOMS.length);
    for (const id of LANDING_SYMPTOMS) expect(html).toContain(`data-symptom="${id}"`);
  });

  it('отмеченный пункт помечен и для глаза, и для скринридера', () => {
    const html = renderChips({ ...пусто, picked: ['chat-leads'] });
    expect(html).toMatch(/class="om-chip on" data-symptom="chat-leads" aria-pressed="true"/);
    expect(html).toMatch(/class="om-chip" data-symptom="no-status" aria-pressed="false"/);
  });
});

describe('расклад «кто чинит»', () => {
  it('на пустом выборе приглашает, а не показывает три нуля', () => {
    const html = renderMix(diagnose([]), 'ru');
    expect(html).toContain('om-empty');
    expect(html).not.toContain('om-fix-list');
  });

  it('числа в разметке — те же, что посчитал расклад', () => {
    const d = diagnose(['chat-leads', 'unknown-margin']);
    const mix = fixMix(d);
    const html = renderMix(d, 'ru');
    expect(html).toContain(`<span class="om-fix-count">${mix.self}</span>`);
    expect(html).toContain(`<span class="om-fix-count">${mix.setup}</span>`);
    expect(html).toContain(`<span class="om-fix-count">${mix.build}</span>`);
  });

  /**
   * 🔴 THE AFFECTED COUNT WAS NOT LOST, IT MOVED. It stood both in the panel
   * and in the summary below the map — two voices about one thing. One
   * remains, by the map; we check that it is there and matches the map markup.
   */
  it('счёт задетого стоит ровно в одном месте — в сводке под картой', () => {
    const state: MapState = { ...пусто, picked: ['chat-leads', 'unknown-margin'] };
    const d = diagnose(state.picked);
    const карта = renderMap(d, state);
    const горит = (карта.match(/class="om-hex pain-[1-3]/g) ?? []).length;
    expect(renderSummary(d, state), 'сводка не называет число задетых').toContain(String(горит));
    expect(renderMix(d, 'ru'), 'счёт задетого вернулся вторым голосом').not.toContain('om-affected');
  });
});

describe('английская версия', () => {
  /**
   * 🔴 LOCK ON UNTRANSLATED TEXT. The landing page is bilingual, the diagnostic
   * is Russian, and the most likely result of carelessness is an English page
   * with a Russian section. It is caught not by comparing dictionaries but by a
   * simple fact — the English markup must contain no Cyrillic.
   */
  it('в английской разметке нет кириллицы — включая саму карту', () => {
    const state: MapState = { picked: ['chat-leads'], focus: 'traffic', lang: 'en' };
    // 🔴 THE MAP IS PART OF THE CHECK. The first revision of the lock looked at
    // the chips and the breakdown — and missed exactly what turned up on the live
    // page: zone labels and node names come from the diagnostic's config, which
    // is monolingual.
    /*
      🔴 BOTH THE ZONE LIST AND THE LINE BELOW THE MAP. When the labels moved from
      the map to the list, the zone translation fell out of this lock: the
      mutation removing the English zone dictionary SURVIVED — the only one of
      109. The check must cover every surface where text is shown, not the one
      where it used to be shown.
    */
    const d = diagnose(state.picked);
    const html =
      renderControls(state) +
      renderMap(d, state) +
      renderZones(d, state) +
      renderSummary(d, state) +
      renderPicked(state) +
      renderLegend(d, state) +
      renderSide(d, state) +
      renderActions(state, 'https://diagnost.example.com/', '#contact');
    expect(html, `непереведённый текст: ${html.match(/[а-яё]+/i)?.[0] ?? ''}`).not.toMatch(/[а-яё]/i);
  });

  it('у каждой зоны и каждого участка есть английское имя, а не идентификатор', () => {
    const state: MapState = { picked: [], focus: null, lang: 'en' };
    const html = renderMap(diagnose([]), state);
    for (const n of TREE_NODES) {
      expect(html, `участок «${n.id}» без перевода`).not.toContain(`aria-label="${n.id} `);
    }
  });

  /**
   * 🔴 THE STATE IN THE ENGLISH LABEL MUST FOLLOW THE PAIN. Replacing
   * `painLabel` with an always-"calm" went unseen by the Cyrillic lock, and a
   * screen reader would have heard "Incoming requests — calm" about the reddest
   * node.
   */
  it('английская подпись участка называет его настоящее состояние', () => {
    const state: MapState = { picked: ['chat-leads'], focus: null, lang: 'en' };
    const html = renderMap(diagnose(state.picked), state);
    expect(html, 'горящий узел назван спокойным').toContain('Incoming requests — losing the most');
    const спокойных = (html.match(/— calm"/g) ?? []).length;
    expect(спокойных, 'все узлы объявлены спокойными — подпись не следует за болью').toBeLessThan(TREE_NODES.length);
    expect(спокойных, 'ни одного спокойного узла — сцена не различает состояния').toBeGreaterThan(0);
  });

  it('те же пункты названы по-английски, а не подставлены идентификаторы', () => {
    for (const id of LANDING_SYMPTOMS) {
      const en = symptomTitle(id, 'en');
      expect(en, `нет перевода для «${id}»`).not.toBe(id);
      expect(en).toMatch(/[a-z]/i);
    }
  });
});

describe('экранирование', () => {
  it('текст не разрывает разметку', () => {
    expect(esc('<b>«шеф» & "co"</b>')).toBe('&lt;b&gt;«шеф» &amp; &quot;co&quot;&lt;/b&gt;');
  });
});

describe('доступность карты', () => {
  /**
   * 🔴 MEASURED ON THE LIVE PAGE. With `role="img"` the accessibility tree
   * showed the map as a single image, and the eighteen cells with
   * `role="button"` inside it disappeared: clickable with a mouse, not with a
   * screen reader.
   */
  it('карта не выдаёт себя за одну картинку, скрывая участки', () => {
    const html = renderMap(diagnose(['chat-leads']), пусто);
    expect(html).not.toMatch(/<svg[^>]*role="img"/);
    expect(html).toMatch(/<svg[^>]*aria-label="/);
  });

  it('каждый участок называет себя и доступен с клавиатуры', () => {
    const html = renderMap(diagnose(['chat-leads']), пусто);
    expect((html.match(/role="button"/g) ?? []).length).toBe(TREE_NODES.length);
    expect((html.match(/tabindex="0"/g) ?? []).length).toBe(TREE_NODES.length);
    // the label carries the node name and its state, not an identifier
    expect(html).toMatch(/aria-label="Поток заявок — теряет больше всего"/);
  });
});

describe('легенда и подпись — участки названы словами', () => {
  /**
   * 🔴 Measured on the live page: a cell holds only the zone icon and the state
   * glyph; the name is only in `aria-label`. The paragraph above the section
   * promises "the map will show which areas of the business this affects",
   * while a sighted visitor saw coloured hexagons without names; the screen
   * reader knew more than the eye.
   */
  it('каждый задетый участок назван в легенде словами', () => {
    const d = diagnose(['chat-leads']);
    const html = renderLegend(d, { ...пусто, picked: ['chat-leads'] });
    expect(d.nodes.length).toBeGreaterThan(0);
    for (const n of d.nodes) {
      expect(html, `участок «${n.nodeId}» не назван в легенде`).toContain(nodeTitle(n.nodeId, 'ru'));
    }
  });

  it('легенда называет и ступень «кто чинит» — иначе числа справа ни к чему не привязаны', () => {
    const html = renderLegend(diagnose(['chat-leads', 'unknown-margin']), выбрано);
    for (const kind of FIX_ORDER) {
      const есть = html.includes(FIX_COPY.ru[kind].title);
      if (!есть) continue;
      expect(html).toContain(FIX_COPY.ru[kind].title);
    }
    expect(html).toContain('Нужна разработка');
  });

  it('без выбора легенды нет — пустой список под картой это мусор', () => {
    expect(renderLegend(diagnose([]), пусто)).toBe('');
  });

  it('выбранный участок назван строкой под картой', () => {
    const строка = renderPicked({ ...пусто, focus: 'traffic' });
    expect(строка).toContain('om-picked');
    expect(строка).toContain('Поток заявок');
    expect(строка, 'роль участка не показана — имя без объяснения').toContain(nodeById('traffic')!.role);
  });

  it('без выбора строки под картой нет — пустая подпись мигала бы на каждом клике', () => {
    expect(renderPicked(пусто)).toBe('');
  });

  it('английская строка выбранного не остаётся русской', () => {
    const строка = renderPicked({ ...пусто, focus: 'traffic', lang: 'en' });
    expect(строка).toContain('Incoming requests');
    expect(/[А-Яа-яЁё]/.test(строка), `в английской строке кириллица: ${строка}`).toBe(false);
  });

  /**
   * The lock was rewritten together with the model: dimming zone labels is no
   * longer needed — the node name moved below the map, and on the map itself
   * only the active zone is marked. The earlier `has-name` dimmed THAT VERY zone
   * to opacity 0.18, i.e. the only remaining label.
   */
  it('подложка зоны выбранного участка выделена на карте', () => {
    const сВыбором = renderMap(diagnose(['chat-leads']), { ...пусто, focus: 'traffic' });
    expect(сВыбором, 'вернулся класс, который приглушал подпись активной зоны').not.toContain('has-name');
    expect(сВыбором, 'зона выбранного участка ничем не выделена').toContain('om-zone on');
  });

  /**
   * 🔴 THE BRANCH BEATS THE ZONE — the state is reachable in production:
   * arrival via `?zone=money`, then a click on a cell. A code comment promised
   * this, but the scene "zone + focus at the same time" was built nowhere, and
   * the priority could be swapped unnoticed.
   */
  it('при выбранном участке гасит ветка, а не зона', () => {
    const state: MapState = { ...пусто, focus: 'traffic', zone: 'money' };
    const html = renderMap(diagnose([]), state);
    const ветка = branchOf('traffic');
    for (const n of TREE_NODES) {
      const свой = new RegExp(`class="om-hex pain-0 fix-[a-z]+( dim)?( focused)?" data-node="${n.id}"`);
      const m = свой.exec(html);
      expect(m, `участок ${n.id} не найден в разметке`).not.toBeNull();
      const притушен = (m![0] ?? '').includes(' dim');
      expect(притушен, `участок ${n.id}: гасит зона вместо ветки`).toBe(!ветка.lit.has(n.id));
    }
  });

  it('без выбора подписи на карте нет — восемнадцать имён не читаются', () => {
    expect(renderMap(diagnose(['chat-leads']), пусто)).not.toContain('om-hex-name');
  });
});

describe('расклад сходится с картой', () => {
  /**
   * 🔴 AN INDEPENDENT ORACLE. The earlier lock compared the breakdown markup
   * with the same `fixMix` function that produced it: replacing
   * `mix[node.fix]++` with `mix.self++` gave "18 self / 0 / 0" next to a
   * three-colour map, and the test was silent. Here the numbers are counted
   * FROM THE MAP MARKUP — by the `fix-*` classes of the cells lit on it.
   */
  it('числа в раскладе совпадают с тем, что нарисовано на карте', () => {
    const picked = ['chat-leads', 'unknown-margin'];
    const d = diagnose(picked);
    const карта = renderMap(d, { ...пусто, picked });
    const расклад = renderMix(d, 'ru');

    const поКарте: Record<string, number> = { self: 0, setup: 0, build: 0 };
    for (const m of карта.matchAll(/class="om-hex pain-([1-3]) fix-(self|setup|build)/g)) {
      поКарте[m[2]!]!++;
    }
    const числа = [...расклад.matchAll(/<span class="om-fix-count">(\d+)<\/span>/g)].map((m) => Number(m[1]));
    expect(числа.length, 'в раскладе не три строки').toBe(3);
    expect(числа, 'расклад разошёлся с картой').toEqual([поКарте.self, поКарте.setup, поКарте.build]);
    expect(числа.reduce((a, b) => a + b, 0)).toBe(d.nodes.length);
  });


  it('порядок ступеней ведёт от «сами» к «нужна разработка», а не наоборот', () => {
    const html = renderMix(diagnose(['chat-leads']), 'ru');
    const self = html.indexOf(FIX_COPY.ru.self.title);
    const setup = html.indexOf(FIX_COPY.ru.setup.title);
    const build = html.indexOf(FIX_COPY.ru.build.title);
    expect(self).toBeGreaterThan(-1);
    expect(self, 'разговор начинается с «нужна разработка» — это тон продавца').toBeLessThan(setup);
    expect(setup).toBeLessThan(build);
  });

  it('полоска доли отражает расчёт, а не рисуется на всю ширину', () => {
    const d = diagnose(['chat-leads']);
    const mix = fixMix(d);
    const html = renderMix(d, 'ru');
    for (const kind of FIX_ORDER) {
      expect(html).toContain(`--share:${fixShare(mix, kind)}%`);
    }
    // at least one share must differ from a hundred — otherwise the lock means nothing
    expect(FIX_ORDER.some((k) => fixShare(mix, k) < 100)).toBe(true);
  });
});

describe('панели секции', () => {
  /**
   * Exactly four items, and they are THE SAME four that appear as pain cards on
   * the page: a card checks its item on the map. If the lists diverge, the
   * visitor taps a pain, the map lights up, and nothing gets checked in the list.
   */
  it('пунктов ровно четыре — секция не заменяет полный диагност', () => {
    expect(LANDING_SYMPTOMS.length, 'пунктов стало больше — это уже анкета').toBe(4);
    // count the chips themselves, not the `om-chips` container next to them
    expect((renderControls(пусто).match(/data-symptom="/g) ?? []).length).toBe(4);
    for (const id of ['chat-leads', 'manual-report', 'no-status', 'bus-factor']) {
      expect(LANDING_SYMPTOMS, `боль ${id} исчезла из карты`).toContain(id);
    }
  });

  it('обе дороги на месте: полный расчёт и разговор', () => {
    const html = renderActions(пусто, 'https://diagnost.example.com/', '#contact');
    expect(html).toContain('https://diagnost.example.com/');
    expect(html).toContain('#contact');
    expect(html).toContain('rel="noopener noreferrer"');
  });

  /**
   * What is checked is not the absence of a substring but that it stayed TEXT:
   * after escaping, quotes become `&quot;`, and `onmouseover` inside an
   * attribute value executes nothing. The lock catches a live attribute — a raw
   * quote closing the href.
   */
  /**
   * 🔴 THE LOCK IS SPLIT INTO TWO PATHS, AND THAT IS NOT PEDANTRY. The
   * diagnostic address goes through `new URL`, which encodes the quote ITSELF —
   * a check "the markup contains &quot;" goes blind on this path and is always
   * green. So the property that really matters is checked here: no raw quote
   * capable of closing the attribute remains in the href.
   */
  it('адрес с кавычкой не вставляет обработчик события', () => {
    const html = renderActions(пусто, 'https://diagnost.test/?q=" onmouseover="window.__PWN=1" x="', '#contact');
    expect(html, 'сырая кавычка закрыла href и открыла новый атрибут').not.toContain('" onmouseover="');
    /*
      🔴 EXTRACTING href WITH THE REGEX `[^"]*` AND CHECKING IT FOR A QUOTE IS A
      TAUTOLOGY: the group contains no quote by definition, so the assertion could
      never fail. Count differently: how many quotes are in the markup fragment up
      to the end of the tag. An intact link has exactly two for the href and two
      for each other attribute; a raw quote inside the address adds an extra one.
    */
    const тег = /<a class="om-cta om-cta-main"[^>]*>/.exec(html)?.[0] ?? '';
    expect(тег, 'кнопка не нарисована').toContain('diagnost.test');
    const атрибутов = (тег.match(/[a-z-]+="/g) ?? []).length;
    const кавычек = (тег.match(/"/g) ?? []).length;
    expect(кавычек, `в теге лишняя кавычка — атрибут закрылся раньше: ${тег}`).toBe(атрибутов * 2);
  });

  /**
   * The fallback route, however, goes into the markup WITHOUT the URL
   * constructor — here escaping is the only protection, and that is what must
   * be checked.
   */
  it('якорь запасной дороги экранируется', () => {
    const html = renderActions(пусто, 'https://diagnost.test/', '#contact" onmouseover="window.__PWN=1');
    expect(html, 'сырая кавычка открыла новый атрибут').not.toContain('" onmouseover="');
    expect(html, 'кавычка не экранирована').toContain('&quot;');
  });

  /**
   * 🔴 A FOREIGN SCHEME DOES NOT BECOME A BUTTON. `javascript:` is a valid
   * address and quote escaping lets it through: the danger is the scheme, not
   * the attribute.
   */
  it('адрес чужой схемы не превращается в кнопку', () => {
    const html = renderActions(пусто, 'javascript:alert(1)', '#contact');
    expect(html, 'javascript-адрес уехал в href').not.toContain('javascript:');
    expect(html, 'запасная дорога тоже пропала').toContain('om-cta-quiet');
  });
});
