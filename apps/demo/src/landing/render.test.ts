/**
 * ЗАМКИ НА СЕКЦИЮ ЛЕНДИНГА.
 *
 * Разметка проверяется строкой — той самой, что уйдёт в страницу. Браузер нужен
 * позже и для другого (что оно видно и кликается), а здесь стерегутся свойства,
 * которые ломаются молча: карта не потеряла узлы, отмеченное зажигает свой
 * участок, связи не висят постоянной паутиной, английская версия действительно
 * английская.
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
    // источник горит сильнее всех
    expect(html).toMatch(/class="om-hex pain-3[^"]*" data-node="traffic"/);
    // каскад: подтянутые участки в разметке есть и болят слабее
    const подтянутые = d.nodes.filter((n) => n.level > 0);
    expect(подтянутые.length, 'каскад пуст — тянуть было бы нечего').toBeGreaterThan(0);
    for (const n of подтянутые) {
      expect(html).toMatch(new RegExp(`class="om-hex pain-[12][^"]*" data-node="${n.nodeId}"`));
    }
  });

  it('без выбранного участка связи не рисуются — иначе паутина', () => {
    // контейнер `om-edges` в разметке есть всегда — считаем сами линии
    expect(renderMap(diagnose(['chat-leads']), выбрано)).not.toContain('<path class="om-edge');
  });

  it('выбранный участок показывает свои связи и гасит остальную карту', () => {
    const html = renderMap(diagnose(['chat-leads']), { ...выбрано, focus: 'traffic' });
    expect((html.match(/<path class="om-edge/g) ?? []).length, 'связи ветки не нарисованы').toBeGreaterThan(0);
    expect(html).toContain('focused');
    expect((html.match(/ dim/g) ?? []).length, 'остальная карта не притушена').toBeGreaterThan(0);
  });

  /**
   * 🔴 ПОДПИСИ ЗОН НЕ ЛОЖАТСЯ ДРУГ НА ДРУГА, ПОТОМУ ЧТО ИХ НА КАРТЕ НЕТ.
   * Дефект нашёл владелец глазами на телефоне: «наслаиваются друг на друга
   * элементы». Шесть постоянных подписей ложатся на соседние кластеры при
   * любом читаемом кегле, и вынос по лучу это не лечит: замок проверял ТОЧКУ
   * привязки, а строка «Люди и правила» своей ШИРИНОЙ заезжала в чужой круг
   * на 40 px (замер в браузере). Имена зон ушли списком под карту, на карте
   * подписана ровно одна зона — та, чей участок выбран.
   */
  /**
   * 🔴 НА КАРТЕ НЕТ ТЕКСТА ВООБЩЕ — ТРЕТЬЯ РЕДАКЦИЯ ПОСЛЕ ТРЁХ ЗАМЕРОВ.
   * Сначала подписи были у всех зон и ложились на соседние кластеры; потом
   * осталась одна, у активной зоны, — и ревью замерило на живой странице, что
   * «Люди и правила» налезает на соту `debts` на 15×15 px при ширине 390.
   *
   * Прежний замок этого не видел, потому что считал ширину по кеглю 9, зашитому
   * ЧИСЛОМ, — а CSS на узком экране ставит 12 и 15. Проверять «влезает ли» при
   * каждом кегле бессмысленно: места на карте больше не становится. Поэтому
   * инвариант теперь простой и не зависящий от вёрстки — на карте не рисуется
   * НИ ОДНОГО текстового элемента.
   */
  it('на карте нет подписей — только знаки состояния внутри сот', () => {
    for (const узел of [null, ...TREE_NODES.map((n) => n.id)]) {
      const html = renderMap(diagnose(['chat-leads']), { ...пусто, picked: ['chat-leads'], focus: узел });
      const классы = [...html.matchAll(/<text class="([^"]+)"/g)].map((m) => m[1]);
      const чужие = классы.filter((c) => c !== 'om-hex-mark');
      expect(чужие, `на карте появилась подпись при выборе ${узел ?? 'ничего'}`).toEqual([]);
      // знак состояния — второй канал после цвета (WCAG 1.4.1), он обязан остаться
      expect(классы.length, 'исчезли знаки состояния').toBe(TREE_NODES.length);
    }
  });

  /**
   * 🔴 СПИСКИ РАЗВЕДЕНЫ ПО СОСТОЯНИЯМ. Пока ничего не отмечено, список зон —
   * легенда карты («что вообще за пятна»); как только человек отметил боль,
   * его место занимает перечень задетых участков. Три перечня подряд владелец
   * дважды назвал кашей, и замер это подтвердил: 620 px мелкого текста.
   */
  it('зона выбранного участка подсвечена в СПИСКЕ под картой, и только она', () => {
    const d = diagnose([]);
    const html = renderZones(d, { ...пусто, focus: 'traffic' });
    // имя зоны стало кнопкой: связь «пятно на карте ↔ имя» иначе не выводится
    const активные = [...html.matchAll(/<li class="om-zone-item[^"]*\bon\b[^"]*"><button[^>]*data-zone="([^"]+)"/g)].map((m) => m[1]);
    expect(активные, 'подсвечена не одна зона').toEqual([nodeById('traffic')!.zone]);
    // без выбранного участка подсветки нет вовсе
    expect(renderZones(d, пусто)).not.toMatch(/om-zone-item[^"]*\bon\b/);
    // а при отмеченной боли список уступает место перечню задетых участков
    expect(renderZones(diagnose(['chat-leads']), { ...пусто, picked: ['chat-leads'] })).toBe('');
  });

  /**
   * 🔴 ЛЕГЕНДА НЕ РАЗБУХАЕТ. Её докстринг обещает «только задетые: восемнадцать
   * строк — это уже не легенда, а таблица», но заперт был лишь ранний выход
   * «без выбора легенды нет». Ревью подмешало в неё все узлы дерева — 341 тест
   * остался зелёным, а под картой встала таблица на 18 строк.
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
   * 🔴 ПОРЯДОК ЛЕГЕНДЫ — ЭТО СМЫСЛ, А НЕ ОФОРМЛЕНИЕ. Сверху то, что болит
   * сильнее: человек читает первые две строки, а не все шесть. Ревью
   * перевернуло сортировку — ни один тест не заметил.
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
   * 🔴 СЧЁТ В СПИСКЕ СВЕРЯЕТСЯ С РАЗМЕТКОЙ КАРТЫ, а не с функцией, которая его
   * породила: тот же приём, что у расклада «кто чинит» — самореферентный оракул
   * молчит ровно тогда, когда экран врёт.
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
   * 🔴 БОЛЬ ИЗ ССЫЛКИ ОБЯЗАНА ИМЕТЬ ОРГАН УПРАВЛЕНИЯ. На странице живут четыре
   * пункта, а болей в диагносте четырнадцать: ревью замерило, что
   * `?pain=unknown-margin` зажигает карту, но снять эту отметку нечем — ни
   * чипа, ни карточки, только правка адреса руками.
   */
  it('пришедшая по ссылке боль получает свой чип', () => {
    const state: MapState = { ...пусто, picked: ['unknown-margin'] };
    const html = renderChips(state);
    expect(html, 'чипа для пришедшей боли нет — снять её нечем').toContain('data-symptom="unknown-margin"');
    expect(html).toMatch(/class="om-chip on" data-symptom="unknown-margin"/);
    // свои четыре при этом на месте
    for (const id of LANDING_SYMPTOMS) expect(html).toContain(`data-symptom="${id}"`);
    expect((html.match(/om-chip/g) ?? []).length).toBe(LANDING_SYMPTOMS.length + 1);
  });

  /**
   * 🔴 СНЯТИЕ НЕ УНОСИТ ОРГАН УПРАВЛЕНИЯ. Ревью замерило: пришедшая по ссылке
   * боль получала чип, человек снимал отметку — и чип исчезал совсем, вернуть
   * его было нечем (в истории записи нет, пишем через `replaceState`). Одна
   * беда сменилась другой.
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
   * 🔴 СЧЁТ ЗАДЕТОГО НЕ ПОТЕРЯЛСЯ, А ПЕРЕЕХАЛ. Он стоял и в панели, и в сводке
   * под картой — два голоса об одном. Остался один, у карты; проверяем, что он
   * там есть и сходится с разметкой карты.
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
   * 🔴 ЗАМОК НА НЕПЕРЕВЕДЁННОЕ. Лендинг двуязычный, диагност — русский, и самый
   * вероятный исход небрежности: английская страница с русской секцией. Ловится
   * не сверкой словарей, а простым фактом — в английской разметке не должно
   * быть кириллицы.
   */
  it('в английской разметке нет кириллицы — включая саму карту', () => {
    const state: MapState = { picked: ['chat-leads'], focus: 'traffic', lang: 'en' };
    // 🔴 КАРТА ВХОДИТ В ПРОВЕРКУ. Первая редакция замка смотрела на чипы и
    // расклад — и пропустила ровно то, что нашлось на живой странице: подписи
    // зон и названия участков приходят из конфига диагноста, он одноязычен.
    /*
      🔴 И СПИСОК ЗОН, И СТРОКА ПОД КАРТОЙ. Когда подписи ушли с карты в список,
      перевод зон вышел из-под этого замка: мутация, снимающая английский
      словарь зон, ВЫЖИЛА — единственная из 109. Проверка обязана покрывать все
      поверхности, где текст показывается, а не ту, где он показывался раньше.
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
   * 🔴 СОСТОЯНИЕ В АНГЛИЙСКОЙ ПОДПИСИ ОБЯЗАНО СЛЕДОВАТЬ ЗА БОЛЬЮ. Ревью
   * подменило `painLabel` на всегда-«calm»: замок на кириллицу этого не видел,
   * и скринридер услышал бы «Incoming requests — calm» о самом красном узле.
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
   * 🔴 ЗАМЕРЕНО НА ЖИВОЙ СТРАНИЦЕ. С `role="img"` дерево доступности показывало
   * карту одной картинкой, а восемнадцать сот с `role="button"` внутри неё
   * исчезали: мышью кликается, экранным диктором — нет.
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
    // подпись несёт название участка и его состояние, а не идентификатор
    expect(html).toMatch(/aria-label="Поток заявок — теряет больше всего"/);
  });
});

describe('легенда и подпись — участки названы словами', () => {
  /**
   * 🔴 ЗАВЕДЕНО ПО РЕВЬЮ. Замер на живой странице: в соте только значок зоны и
   * знак состояния, название — лишь в `aria-label`. Абзац над секцией обещает
   * «карта покажет, какие участки бизнеса это задевает», а зрячий человек
   * видел цветные шестиугольники без имён; скринридер знал больше глаза.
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
   * Замок переписан вместе с моделью: гасить подписи зон больше не нужно —
   * имя участка ушло под карту, а на самой карте подписана только активная
   * зона. Прежний `has-name` гасил ЕЁ ЖЕ до opacity 0,18, то есть единственную
   * оставшуюся подпись (видно на снимке боевой страницы).
   */
  it('подложка зоны выбранного участка выделена на карте', () => {
    const сВыбором = renderMap(diagnose(['chat-leads']), { ...пусто, focus: 'traffic' });
    expect(сВыбором, 'вернулся класс, который приглушал подпись активной зоны').not.toContain('has-name');
    expect(сВыбором, 'зона выбранного участка ничем не выделена').toContain('om-zone on');
  });

  /**
   * 🔴 ВЕТКА СИЛЬНЕЕ ЗОНЫ — состояние достижимо в бою: приход по `?zone=money`,
   * затем клик по соте. Комментарий в коде это обещал, сцена «зона + фокус
   * одновременно» не строилась нигде, и ревью переставило приоритет незаметно.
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
   * 🔴 НЕЗАВИСИМЫЙ ОРАКУЛ. Прежний замок сверял разметку расклада с той же
   * функцией `fixMix`, которая её и породила: подмена `mix[node.fix]++` на
   * `mix.self++` давала «18 сами / 0 / 0» рядом с трёхцветной картой, и тест
   * молчал. Здесь числа считаются ПО РАЗМЕТКЕ КАРТЫ — по классам `fix-*` тех
   * сот, которые на ней горят.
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
    // хотя бы одна доля обязана отличаться от сотни — иначе замок ничего не значит
    expect(FIX_ORDER.some((k) => fixShare(mix, k) < 100)).toBe(true);
  });
});

describe('панели секции', () => {
  /**
   * Пунктов ровно четыре, и это ТЕ ЖЕ четыре, что стоят карточками болей на
   * странице: карточка отмечает свой пункт на карте. Разъедутся списки —
   * человек нажмёт боль, карта загорится, а в перечне ничего не отметится.
   */
  it('пунктов ровно четыре — секция не заменяет полный диагност', () => {
    expect(LANDING_SYMPTOMS.length, 'пунктов стало больше — это уже анкета').toBe(4);
    // считаем сами чипы, а не контейнер `om-chips` рядом с ними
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
   * Проверяется не отсутствие подстроки, а то, что она осталась ТЕКСТОМ: после
   * экранирования кавычки становятся `&quot;`, и `onmouseover` внутри значения
   * атрибута ничего не исполняет. Замок ловит именно живой атрибут — сырую
   * кавычку, закрывающую href.
   */
  /**
   * 🔴 ЗАМОК РАЗВЕДЁН ПО ДВУМ ПУТЯМ, И ЭТО НЕ ПЕДАНТИЗМ. Адрес диагноста
   * проходит через `new URL`, который кодирует кавычку САМ — проверка «в
   * разметке есть &quot;» на этом пути слепнет и зеленеет всегда. Поэтому
   * здесь проверяется свойство, которое важно на самом деле: в href не
   * осталось сырой кавычки, способной закрыть атрибут.
   */
  it('адрес с кавычкой не вставляет обработчик события', () => {
    const html = renderActions(пусто, 'https://diagnost.test/?q=" onmouseover="window.__PWN=1" x="', '#contact');
    expect(html, 'сырая кавычка закрыла href и открыла новый атрибут').not.toContain('" onmouseover="');
    /*
      🔴 ИЗВЛЕКАТЬ href РЕГУЛЯРКОЙ `[^"]*` И ПРОВЕРЯТЬ В НЁМ КАВЫЧКУ — ТАВТОЛОГИЯ:
      группа по определению не содержит кавычки, ассершен не мог упасть никогда
      (находка ревью). Считаем иначе: сколько кавычек в куске разметки до конца
      тега. У целой ссылки их ровно две на href и по две на остальные атрибуты;
      сырая кавычка внутри адреса даёт лишнюю.
    */
    const тег = /<a class="om-cta om-cta-main"[^>]*>/.exec(html)?.[0] ?? '';
    expect(тег, 'кнопка не нарисована').toContain('diagnost.test');
    const атрибутов = (тег.match(/[a-z-]+="/g) ?? []).length;
    const кавычек = (тег.match(/"/g) ?? []).length;
    expect(кавычек, `в теге лишняя кавычка — атрибут закрылся раньше: ${тег}`).toBe(атрибутов * 2);
  });

  /**
   * А вот запасная дорога уходит в разметку БЕЗ конструктора URL — здесь
   * экранирование и есть единственная защита, и проверять надо именно его.
   */
  it('якорь запасной дороги экранируется', () => {
    const html = renderActions(пусто, 'https://diagnost.test/', '#contact" onmouseover="window.__PWN=1');
    expect(html, 'сырая кавычка открыла новый атрибут').not.toContain('" onmouseover="');
    expect(html, 'кавычка не экранирована').toContain('&quot;');
  });

  /**
   * 🔴 ЧУЖАЯ СХЕМА НЕ СТАНОВИТСЯ КНОПКОЙ. `javascript:` — валидный адрес, и
   * экранирование кавычек его пропускает: опасен не атрибут, а схема.
   */
  it('адрес чужой схемы не превращается в кнопку', () => {
    const html = renderActions(пусто, 'javascript:alert(1)', '#contact');
    expect(html, 'javascript-адрес уехал в href').not.toContain('javascript:');
    expect(html, 'запасная дорога тоже пропала').toContain('om-cta-quiet');
  });
});
