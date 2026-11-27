/**
 * РЕНДЕР СЕКЦИИ ЛЕНДИНГА — ЧИСТЫЕ ФУНКЦИИ, ВОЗВРАЩАЮЩИЕ РАЗМЕТКУ.
 *
 * Ни DOM, ни React: строка на входе теста и строка на выходе. Это не аскеза, а
 * следствие двух вещей. Лендинг example.com — один статический файл без сборки, и
 * тащить туда React ради одной карты (203 КБ против 61 КБ всей страницы) не за
 * что. А проверять разметку строкой можно без браузера — тем самым замком, что
 * уже стоит на кнопке под расчётом.
 *
 * 🔴 ГЕОМЕТРИЯ, ДЕРЕВО, ЗНАЧКИ И КАСКАД БЕРУТСЯ ИЗ ДИАГНОСТА КАК ЕСТЬ. Здесь
 * нет ни одной своей формулы раскладки: расхождение двух карт — это две разные
 * карты, и человек, пришедший с лендинга в диагност, увидел бы другой рисунок
 * своего бизнеса. Отсюда же и `fix`: ось «кто чинит» размечена на узлах.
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

/** Экранирование текста, уходящего в разметку строкой. */
export function esc(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export interface MapState {
  /** отмеченные симптомы */
  picked: readonly string[];
  /** выбранный узел — показывает свою ветку в обе стороны */
  focus: string | null;
  lang: Lang;
  /** зона целиком — приход по ссылке `?zone=` */
  zone?: string | null;
  /** метки источника из входного адреса: проезжают в диагност как есть */
  utm?: ReadonlyArray<readonly [string, string]>;
  /**
   * Пункты, ПРИШЕДШИЕ ПО ССЫЛКЕ, — даже если человек их уже снял.
   *
   * 🔴 БЕЗ ЭТОГО СНЯТИЕ = УДАЛЕНИЕ. Ревью замерило: `?pain=unknown-margin`
   * рисовал пятый чип, человек снимал отметку — и чип исчезал из разметки
   * совсем, вернуть его было нечем (в истории записи нет, писали через
   * `replaceState`). Одна беда сменилась другой.
   */
  fromLink?: readonly string[];
}

/**
 * Карта в SVG. Соты, подложки зон, связи ветки выбранного узла.
 *
 * Связи рисуются ТОЛЬКО для выбранного узла — как в диагносте: тридцать линий
 * на экране читаются как паутина, и это уже проверено на живой странице.
 */
export function renderMap(diagnosis: Diagnosis, state: MapState): string {
  const layout = layoutTree();
  const задето = new Map(diagnosis.nodes.map((n) => [n.nodeId, n]));
  const ветка = state.focus ? branchOf(state.focus) : null;

  /*
    🔴 ПОДПИСЬ НА КАРТЕ — ТОЛЬКО У АКТИВНОЙ ЗОНЫ. Владелец увидел на телефоне
    ровно то, что здесь и было: «наслаиваются друг на друга элементы». Шесть
    постоянных подписей ложатся на соседние кластеры при ЛЮБОМ читаемом кегле —
    это уже замерено в диагносте и решено там же: имена зон живут списком под
    картой, а на самой карте подписана та зона, чей участок выбран.

    Первая попытка была слабее: подпись выносилась по лучу раскладки, а замок
    проверял ТОЧКУ её привязки. Точка честно оказывалась снаружи чужого круга, а
    строка «Люди и правила» своей ШИРИНОЙ заезжала в него на 40 px — замер на
    живой странице. Замок мерил не то, что видит глаз.
  */
  /*
    🔴 НА КАРТЕ НЕТ ТЕКСТА ВООБЩЕ — ТРЕТЬЯ И ПОСЛЕДНЯЯ ПОПЫТКА. Сначала подписи
    были у всех зон и ложились на соседние кластеры. Потом осталась одна, у
    активной зоны, — и ревью замерило на живой странице, что «Люди и правила»
    налезает на соту `debts` на 15×15 px при ширине 390 и на 20×20 при 520.

    Причина не в отступе: кегль подписи задан в CSS и растёт на узком экране
    (9 → 12 → 15), а места на карте больше не становится. Замок этого не видел,
    потому что был прибит к числу 9 — то есть проверял единственную ширину, на
    которой дефекта и не было.

    Имя активной зоны теперь подсвечивается в списке ПОД картой, где у текста
    есть место и честный кегль на любом экране.
  */
  // подложка выделяется и при выборе участка, и при выборе самой зоны в списке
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
        Зона из ссылки `?zone=` подсвечивается целиком: её участки остаются
        яркими, остальная карта гаснет тем же приёмом, что и ветка выбранного
        узла. Два гашения не спорят — ветка сильнее, потому что она про
        конкретный выбор человека, а зона про то, с чем он пришёл.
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
    🔴 НЕ `role="img"`. Замер на живой странице: с ним дерево доступности
    показывает карту одной картинкой, а восемнадцать сот с `role="button"`
    внутри исчезают — человек с экранным диктором не может ни узнать про
    участки, ни выбрать их, хотя мышью они кликаются. `group` оставляет
    подпись карте и не прячет её содержимое.
  */
  /*
    🔴 ПОДПИСЬ ВЫБРАННОГО УЧАСТКА. Ревью замерило на живой странице: в соте
    только значок зоны и знак состояния, а название живёт лишь в `aria-label` —
    зрячий человек видит «что-то красное в верхнем круге» и не может узнать,
    что это «Поток заявок». Скринридер знал о карте больше, чем глаз.

    Имя показывается у ОДНОГО узла за раз (у выбранного) — восемнадцать
    подписей внутри сот на телефоне дают ~7px, это замерено в диагносте и
    записано там же в `honeycomb.ts`. Полный список стоит легендой под картой.
  */
  /*
    🔴 НА КАРТЕ ИМЁН НЕТ ВООБЩЕ — ни зон, ни участков. Подпись участка стояла
    под сотой на 1,75 радиуса, а центры соседей отстоят на √3·R ≈ 1,73: она
    ложилась ровно на чужой значок состояния (замер на бою: 16×3 px). Вынос за
    круг зоны увёл её в соседний кластер — расстояние до чужой соты стало 0.
    Два подбора подряд означают, что место ищется там, где его нет: карта
    плотная по построению.

    Имя выбранного участка теперь стоит СТРОКОЙ ПОД КАРТОЙ (`renderPicked`),
    где у текста есть и место, и честный кегль.
  */

  return (
    `<svg class="om-map" viewBox="${layout.viewBox}" ` +
    `role="group" aria-label="${esc(LANDING_COPY[state.lang].eyebrow)}">` +
    `<g class="om-zones">${зоны}</g><g class="om-edges">${связи}</g><g class="om-hexes">${соты}</g></svg>`
  );
}

/**
 * СПИСОК ЗОН ПОД КАРТОЙ — постоянные имена участков обычным текстом.
 *
 * На карте кегль подписи задан её геометрией и на узком экране падает до
 * нечитаемого; здесь он честный на любом экране. Рядом с именем — сколько
 * участков зоны задето: та же мера, что горит на карте, иначе список и карта
 * рассказывают разное.
 */
export function renderZones(diagnosis: Diagnosis, state: MapState): string {
  /*
    🔴 ДВА СПИСКА ПОДРЯД — ЭТО КАША, А НЕ ПОДРОБНОСТЬ. Замер на живой странице:
    под картой шли сводка, список зон и легенда участков — три перечня об одном
    и том же, 620 px мелкого текста. Владелец назвал это кашей дважды.

    Списки разведены по состояниям: пока ничего не отмечено, список зон — это
    легенда карты («что вообще за пятна»); как только человек отметил боль,
    его место занимает перечень задетых участков, который отвечает на новый
    вопрос — «что именно болит».
  */
  if (diagnosis.nodes.length > 0) return '';
  const layout = layoutTree();
  const задето = new Set(diagnosis.nodes.map((n) => n.nodeId));
  const строки = layout.zones
    .map((z) => {
      const свои = layout.nodes.filter((n) => n.zone === z.id);
      const горит = свои.filter((n) => задето.has(n.id)).length;
      const счёт = горит > 0 ? ` · ${горит}/${свои.length}` : '';
      // зона выбранного участка называется здесь: на карте текста больше нет
      const активна = state.focus
        ? nodeById(state.focus)?.zone === z.id
        : state.zone === z.id;
      /*
        🔴 СПИСОК — ЭТО ОРГАН УПРАВЛЕНИЯ, А НЕ ПОДПИСЬ. Ревью продажи заметило
        главное: без имён на карте шесть серых пятен не связаны ни с чем, и
        «какое пятно — какая зона» из интерфейса не выводится. Имена на карту
        вернуть нельзя (они там налезают при любом кегле), поэтому связь идёт с
        другой стороны: нажатие на имя подсвечивает свою зону на карте.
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
 * СТРОКА ПОД КАРТОЙ: что именно выбрано и что этот участок делает в бизнесе.
 *
 * Без выбора строки нет — пустая подпись занимала бы место и мигала при каждом
 * клике. Роль участка берётся из дерева диагноста, поэтому объяснение на
 * лендинге и в диагносте — одно и то же.
 */
export function renderPicked(state: MapState): string {
  if (!state.focus) return '';
  const узел = nodeById(state.focus);
  if (!узел) return '';
  // роль переведена на все три языка: раньше её видел только русский
  const роль = nodeRole(state.focus, state.lang);
  return (
    `<p class="om-picked" data-node="${esc(state.focus)}">` +
    `<b>${esc(nodeTitle(state.focus, state.lang))}</b>` +
    (роль ? ` — ${esc(роль)}` : '') +
    `</p>`
  );
}

/** Сколько зон задето — считается по тем же узлам, что горят на карте. */
function зонЗадето(diagnosis: Diagnosis): number {
  const зоны = new Set<string>();
  for (const n of diagnosis.nodes) {
    const зона = nodeById(n.nodeId)?.zone;
    if (зона) зоны.add(зона);
  }
  return зоны.size;
}

/**
 * СВОДКА ПОД КАРТОЙ — ГЛАВНАЯ ПРОДАЮЩАЯ СТРОКА.
 *
 * Она отвечает на вопрос, ради которого человек и нажал: «и что с того?».
 * Одна боль — её собственными словами плюс охват; несколько — копящийся счёт,
 * который и есть аргумент идти в диагност. Числа берутся из того же расклада,
 * что рисует карту, поэтому строка и картинка не могут разойтись.
 */
export function renderSummary(diagnosis: Diagnosis, state: MapState): string {
  const copy = LANDING_COPY[state.lang];
  const зона = state.zone ? layoutTree().zones.find((z) => z.id === state.zone) : null;
  if (зона) {
    // считаем участки ИМЕННО этой зоны: ревью показало, что замок стерёг лишь
    // наличие цифры, и «18 участков» в зоне из трёх проходило зелёным
    const своих = layoutTree().nodes.filter((n) => n.zone === зона.id).length;
    return `<p class="om-summary" data-zone="${esc(зона.id)}">${esc(copy.zoneLine(zoneTitle(зона.id, state.lang), своих))}</p>`;
  }

  if (state.picked.length === 0) return '';

  const узлов = diagnosis.nodes.length;
  const зон = зонЗадето(diagnosis);

  if (state.picked.length === 1) {
    const id = state.picked[0]!;
    // смысл боли — на языке страницы; раньше английский и грузинский получали
    // голый заголовок, который человек и так только что нажал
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
 * ЛЕГЕНДА ПОД КАРТОЙ — ЕДИНСТВЕННОЕ МЕСТО, ГДЕ УЧАСТКИ НАЗВАНЫ СЛОВАМИ.
 *
 * Без неё абзац над секцией обещает «карта покажет, какие участки бизнеса это
 * задевает», а показывает цветные шестиугольники без имён. Здесь же названа и
 * ступень «кто чинит»: расклад справа даёт числа, легенда — привязку числа к
 * конкретному участку.
 *
 * Перечисляются только ЗАДЕТЫЕ: восемнадцать строк под картой — это уже не
 * легенда, а таблица, и её никто не читает.
 */
export function renderLegend(diagnosis: Diagnosis, state: MapState): string {
  if (diagnosis.nodes.length === 0) return '';
  const порядок = [...diagnosis.nodes].sort((a, b) => b.pain - a.pain || a.order - b.order);
  /*
    🔴 ПЕРВЫЕ ПЯТЬ, ОСТАЛЬНОЕ — СВЁРНУТО. Одиннадцать строк по полсотни
    пикселей давали 544 px списка, который никто не читает: человек смотрит
    два-три верхних. Порядок здесь по силе боли, значит верхние и есть
    главные, а хвост доступен по нажатию.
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
 * Чипы симптомов: то, что человек отмечает.
 *
 * 🔴 ПОКАЗЫВАЕМ И ТО, ЧТО ПРИШЛО ИЗ ССЫЛКИ. На странице живут четыре пункта, а
 * болей в диагносте четырнадцать: ссылка из видео вида `?pain=unknown-margin`
 * отмечала боль, которую нечем снять — ни чипа, ни карточки, только правка
 * адреса руками (находка ревью). Пришедшая боль дописывается в конец списка:
 * человек видит, что именно отмечено, и может это снять.
 */
export function renderChips(state: MapState): string {
  // показываем и то, что человек отметил, и то, с чем пришёл: снятая отметка
  // не должна уносить с собой сам орган управления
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

/** Панель управления: пункты для отметки и напоминание про приватность. */
export function renderControls(state: MapState): string {
  return (
    `<div class="om-chips">${renderChips(state)}</div>` +
    `<p class="om-hint">${esc(LANDING_COPY[state.lang].hint)}</p>`
  );
}

/** Правая колонка: расклад и оговорка про типовую оценку. */
export function renderSide(diagnosis: Diagnosis, state: MapState): string {
  return (
    renderMix(diagnosis, state.lang) +
    `<p class="om-disclaimer">${esc(LANDING_COPY[state.lang].disclaimer)}</p>`
  );
}

/**
 * Две дороги под секцией: полный расчёт и разговор.
 *
 * Адреса экранируются, хотя сегодня они константы: `mountOpsMap` экспортирован
 * глобалом на боевую страницу, и адрес с кавычкой вставлял живой обработчик
 * события — это проверено на живой странице.
 */
export function renderActions(state: MapState, diagnostUrl: string, contactHref: string): string {
  const copy = LANDING_COPY[state.lang];
  /*
    🔴 КНОПКА ГОВОРИТ О ТОМ, ЧТО ЧЕЛОВЕК УЖЕ СДЕЛАЛ. Пустая карта — «полная
    диагностика»; одна боль (обычно приход по ссылке из видео) — «проверить
    остальные участки»; две и больше — человек уже собрал свою картину, и ему
    предлагается её забрать. Один и тот же текст на всех трёх состояниях
    выглядит как баннер, который висит независимо от происходящего.
  */
  const надпись =
    state.picked.length >= 2 ? copy.ctaMap : state.picked.length === 1 ? copy.ctaDeep : copy.ctaFull;
  const адрес = buildDiagnostUrl(diagnostUrl, state.picked, state.utm ?? [], state.lang);
  // некуда вести — кнопки нет: ссылка с пустым href ведёт на саму страницу и
  // читается человеком как «нажал, и ничего не произошло»
  const главная = адрес
    ? `<a class="om-cta om-cta-main" href="${esc(адрес)}" target="_blank" rel="noopener noreferrer">${esc(надпись)}</a>`
    : '';
  return главная + `<a class="om-cta om-cta-quiet" href="${esc(contactHref)}">${esc(copy.ctaTalk)}</a>`;
}

/**
 * Расклад «кто чинит». Показывается ТОЛЬКО когда что-то отмечено: пустой
 * расклад из трёх нулей выглядит как поломка, а не как приглашение.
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
    // счёт задетого стоит в сводке под картой; здесь он был вторым голосом
    // о том же самом
    '' +
    `<ul class="om-fix-list">${строки}</ul></div>`
  );
}
