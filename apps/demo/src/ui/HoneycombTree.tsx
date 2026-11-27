/**
 * КАРТА-СОТЫ. Одно взаимодействие — тап по узлу, и оно делает ровно то же, что
 * на операционной карте платформы: подсвечивает ВЕТКУ узла в обе стороны (от
 * чего зависит и на что влияет), а остальную карту гасит. Постоянных стрелок
 * нет — тридцать линий на экране читаются как паутина.
 *
 * Язык карты взят оттуда же: зона-подложка с подписью и счётчиком, сота из
 * кольца и тела, значок зоны штрихом внутри, ступень состояния — отдельным
 * значком в углу.
 *
 * Три канала состояния (WCAG 1.4.1): цвет заливки, толщина обводки и ЗНАЧОК.
 * Цвет здесь никогда не единственный носитель смысла — карта читается и в
 * чёрно-белом кадре.
 *
 * Имён узлов на карте нет вовсе: см. `MAP_PADDING_FACTOR` в honeycomb.ts — на
 * телефоне текст в соте выходит ~7 px. Полный список живёт в легенде под
 * картой, имя выбранного — заголовком разбора, который стоит сразу под картой,
 * имя под курсором — во всплывающей подсказке `<title>`.
 *
 * 🔴 ИМЯ ВЫБРАННОГО УЗЛА С КАРТЫ СНЯТО (24.09). Строка под сотой ложилась на
 * соседние соты и на подпись зоны: замер в Chromium на 360/375/390 — 15 из 18
 * участков задевали соседа или подпись («Деньги и платежи» накрывала
 * «ФИНАНСЫ · 3/3»). Свободного места для строки шириной в треть карты рядом с
 * любой сотой нет, а заголовок разбора (`NodeSheet`) с тем же именем стоит
 * сразу под картой в той же колонке на любой ширине — второй экземпляр имени
 * ничего не добавлял, только закрывал карту.
 */
import { useEffect, useMemo, useState } from 'react';
import { COPY } from '../config/copy.js';
import { MOTION } from '../config/motion.js';
import { nodeById, TREE_CORE, TREE_NODES } from '../config/template-tree.js';
import { zoneIcon } from '../config/zone-icons.js';
import { branchOf, edgeKey, nameToShow } from '../logic/branch.js';
import { cascadeDelay, indexInLevel, levelSizes, painStyle, type Diagnosis } from '../logic/diagnose.js';
import { edgePath, hexPoints, HEX_R, layoutTree } from '../logic/honeycomb.js';

export type MapMode = 'sick' | 'healthy';

/**
 * Значок участка, который в кадре «как может быть» меняется. Отдельный знак, а
 * не цвет: карта обязана читаться в чёрно-белом кадре (WCAG 1.4.1), и «стало
 * спокойно» должно отличаться от «и так было спокойно» без опоры на цвет.
 */
export const MEND_MARK = '✓';

export interface HoneycombTreeProps {
  diagnosis: Diagnosis;
  mode: MapMode;
  selected: string | null;
  onSelect: (nodeId: string) => void;
  /** меняется при перезапуске каскада — иначе CSS-анимация не проигрывается заново */
  runKey: number;
}

/** Значок зоны в соте: сетка 24×24 переносится в единицы карты. */
function ZoneGlyph({ zone, x, y }: { zone: Parameters<typeof zoneIcon>[0]; x: number; y: number }): JSX.Element {
  const scale = (HEX_R * 1.05) / 24;
  return (
    <g className="hx-ic" transform={`translate(${x} ${y}) scale(${scale}) translate(-12 -12)`} aria-hidden="true">
      {zoneIcon(zone).map((d) => (
        <path key={d} d={d} />
      ))}
    </g>
  );
}

export function HoneycombTree({ diagnosis, mode, selected, onSelect, runKey }: HoneycombTreeProps): JSX.Element {
  const layout = useMemo(() => layoutTree(), []);
  const delays = useMemo(() => {
    const idx = indexInLevel(diagnosis.nodes);
    const sizes = levelSizes(diagnosis.nodes);
    const map = new Map<string, number>();
    for (const n of diagnosis.nodes) {
      map.set(n.nodeId, cascadeDelay(n, idx.get(n.nodeId) ?? 0, MOTION, sizes.get(n.level) ?? 1));
    }
    return map;
  }, [diagnosis]);

  /** наведение — только подпись; выбор ветки делает клик */
  const [hovered, setHovered] = useState<string | null>(null);

  /**
   * 🔴 СБРОС НАВЕДЕНИЯ ПРИ ПЕРЕСБОРКЕ КАРТЫ. Группа сот пересоздаётся по ключу
   * `runKey`/`mode`; сфокусированный элемент при этом удаляется, `focusout` не
   * приходит, и `hovered` оставался жить: имя узла и подпись зоны висели на
   * соте, которую никто не трогает, до следующего наведения.
   */
  useEffect(() => {
    setHovered(null);
  }, [mode, runKey]);

  const sick = mode === 'sick';
  const coords = useMemo(() => new Map(layout.nodes.map((n) => [n.id, n])), [layout]);

  /**
   * Ветка выбранного узла: чем гасить карту и какие связи показать.
   *
   * 🔴 В «как может быть» фокуса НЕТ. Ревью замерило: с выбранным узлом кадр
   * связной системы показывался с одиннадцатью участками из восемнадцати,
   * притушенными до четверти — ровно то, ради чего этот режим и существует,
   * оказывалось разобранным. Снять выбор там было почти негде: легенда-чипы в
   * этом режиме заменяется текстом.
   */
  const branch = useMemo(() => (selected && sick ? branchOf(selected) : null), [selected, sick]);

  // правило живёт в logic и заперто тестом — в разметке его не проверить;
  // имя узла на карту не выводится, по нему выбирается активная зона
  const named = nameToShow(selected, hovered, branch !== null);
  const namedNode = named ? nodeById(named) : undefined;

  const zoneHits = useMemo(() => {
    const hit = new Map<string, number>();
    for (const n of diagnosis.nodes) hit.set(n.zone, (hit.get(n.zone) ?? 0) + 1);
    return hit;
  }, [diagnosis]);

  /**
   * 🔴 «КАК МОЖЕТ БЫТЬ» ПОКАЗЫВАЕТ РАЗНИЦУ, А НЕ ПУСТОТУ. Прежняя редакция
   * гасила все различия: восемнадцать одинаковых сот со значком «спокойно» и
   * зоны без счётчиков. Владелец на живой странице прочитал это как «убирает
   * всё» — и был прав: кадр, где не на что смотреть, не сообщает ничего.
   *
   * Теперь в этом режиме выделены РОВНО те участки, которые меняются (значок
   * «стало спокойно» и спокойное кольцо), а те, что и сейчас в порядке, уходят
   * на второй план. Множество то же самое, что в «как есть», — иначе два кадра
   * говорили бы о разных картах.
   */
  const mending = !sick && diagnosis.nodes.length > 0;

  const zoneSize = useMemo(() => {
    const size = new Map<string, number>();
    for (const n of TREE_NODES) size.set(n.zone, (size.get(n.zone) ?? 0) + 1);
    return size;
  }, []);

  return (
    <div className="map">
      <svg
        viewBox={layout.viewBox}
        className={[branch ? 'focused' : '', mending ? 'mending' : ''].filter(Boolean).join(' ')}
        /*
         * 🔴 НЕ `role="img"`. У этой роли дети объявляются презентационными:
         * восемнадцать сот оставались в табуляции, но их имена, состояние и
         * `aria-pressed` до вспомогательных технологий не доходили — человек
         * проходил 18 остановок, каждая из которых звучала как одна картинка.
         * `group` сохраняет и подпись карты, и доступность её содержимого.
         */
        role="group"
        aria-label={
          sick
            ? `Карта процессов: задето участков ${diagnosis.affected} из ${diagnosis.total}`
            : mending
              ? `Карта процессов в связном состоянии: перестают терять ${diagnosis.affected} участков из ${diagnosis.total}`
              : 'Карта процессов в связном состоянии'
        }
        style={{ ['--sw' as string]: `${MOTION.compareSwitch}ms`, ['--ignite' as string]: `${MOTION.nodeIgnite}ms` }}
      >
        {/*
          Зоны-подложки: группа читается как участок, а не как случайная тройка
          сот. Подпись на карте — ТОЛЬКО у зоны, с которой человек сейчас
          работает. Замер: шесть постоянных подписей вокруг круга ложатся на
          соты соседних кластеров при любом кегле, который дотягивает до
          читаемого; полный список зон живёт под картой обычным текстом.
        */}
        <g className="zones" aria-hidden="true">
          {layout.zones.map((z) => {
            /* счётчик зоны живёт в обоих режимах: в «как есть» он говорит
               «задето», в «как может быть» — «столько здесь меняется». Обнулять
               его во втором кадре означало бы показывать другую карту. */
            const hits = sick || mending ? zoneHits.get(z.id) ?? 0 : 0;
            const active = namedNode?.zone === z.id;
            return (
              <g key={z.id} className={`zone${hits > 0 ? ' touched' : ''}${active ? ' active' : ''}`}>
                <polygon points={hexPoints(z.x, z.y, z.r)} />
                {active && (
                  <text className="zone-cap" x={z.labelX} y={z.labelY} textAnchor={z.labelAnchor}>
                    {z.title}
                    {hits > 0 ? ` · ${hits}/${zoneSize.get(z.id) ?? 0}` : ''}
                  </text>
                )}
              </g>
            );
          })}
        </g>

        {/* связи первого порядка: линия и есть «тянет за собой» */}
        <g key={`edges-${runKey}-${mode}`}>
          {layout.edges.map((e) => {
            const hot = sick && diagnosis.byId.has(e.from) && diagnosis.byId.has(e.to);
            const inBranch = branch?.edges.has(edgeKey(e.from, e.to)) ?? false;
            return (
              <path
                key={`${e.from}~${e.to}`}
                className={`edge${hot ? ' hot' : ''}${inBranch ? ' on' : ''}`}
                d={edgePath(e)}
                fill="none"
              />
            );
          })}
        </g>

        {/* ядро: подпись центра карты */}
        <g className="core" aria-hidden="true">
          <polygon points={hexPoints(layout.core.x, layout.core.y, HEX_R * 0.82)} />
          <text x={layout.core.x} y={layout.core.y + 4} textAnchor="middle">
            {sick ? '△' : '○'}
          </text>
        </g>

        <g key={`nodes-${runKey}-${mode}`}>
          {TREE_NODES.map((node) => {
            const at = coords.get(node.id);
            if (!at) return null;
            const hit = diagnosis.byId.get(node.id);
            const pain = sick && hit ? hit.pain : 0;
            const style = painStyle(pain);
            /* участок, который в этом кадре именно МЕНЯЕТСЯ (был задет — станет
               спокоен). Только он несёт смысл второго кадра. */
            const mend = mending && Boolean(hit);
            const classes = [
              'hx',
              sick && hit ? `pain-${pain}` : '',
              sick ? '' : 'healthy',
              mend ? 'mend' : '',
              selected === node.id ? 'sel' : '',
              branch?.lit.has(node.id) ? 'on' : '',
            ]
              .filter(Boolean)
              .join(' ');

            return (
              <g
                key={node.id}
                className={classes}
                role="button"
                tabIndex={0}
                aria-pressed={selected === node.id}
                aria-label={`${node.title}: ${sick && hit ? style.label : mend ? COPY.result.nodeMendLabel : 'спокойно'}`}
                /* повторный тап по выбранному узлу снимает выбор: иначе с карты
                   нет выхода — фокус-режим залипал до перезапуска */
                onClick={() => onSelect(selected === node.id ? '' : node.id)}
                onMouseEnter={() => setHovered(node.id)}
                onMouseLeave={() => setHovered((cur) => (cur === node.id ? null : cur))}
                onFocus={() => setHovered(node.id)}
                onBlur={() => setHovered((cur) => (cur === node.id ? null : cur))}
                onKeyDown={(ev) => {
                  if (ev.key === 'Enter' || ev.key === ' ') {
                    ev.preventDefault();
                    onSelect(selected === node.id ? '' : node.id);
                  }
                }}
              >
                {/*
                  🔴 КАСКАД ЖИВЁТ НА ВНУТРЕННЕЙ ГРУППЕ, А ГАШЕНИЕ ВЕТКИ — НА
                  САМОЙ СОТЕ. `animation: … both` держит своё значение opacity до
                  конца жизни элемента и перебивает любое обычное правило: пока
                  зажигание висело на `.hx`, режим фокуса просто не гасил
                  задетые узлы, а перенос гашения в анимацию перезапускал бы
                  волну при каждом клике. Два канала — две цели.
                */}
                <g
                  className={`hx-in${sick && hit ? ' cascade lit' : ''}`}
                  style={hit && sick ? { ['--delay' as string]: `${delays.get(node.id) ?? 0}ms` } : undefined}
                >
                  {/* кольцо несёт цвет состояния, тело — поверхность под значок */}
                  <polygon className="hx-ring" points={hexPoints(at.x, at.y, HEX_R * 0.98)} />
                  <polygon className="hx-body" points={hexPoints(at.x, at.y, HEX_R * 0.84)} />
                  <ZoneGlyph zone={node.zone} x={at.x} y={at.y} />
                {/*
                  Ступень состояния — отдельным значком в углу соты, а не цветом
                  значка зоны: значок зоны обязан оставаться узнаваемым, а
                  ступень читаться без цвета. Цвет здесь стоит через токен: тут
                  однажды стоял токен удалённой светлой палитры, невалидная
                  переменная схлопнула fill в чёрный, и на чёрном фоне значки
                  исчезли. Замок — в `tokens.test.ts`. Комментарий снаружи тега:
                  внутри списка атрибутов он ломает сборку, а тесты этого не видят.
                */}
                {/* значок ступени сидит ВНУТРИ тела соты: на замере при выносе
                    0,44·R его срезала граница кольца и от ромба оставался угол */}
                <text
                  className="mark"
                  x={at.x + HEX_R * 0.34}
                  y={at.y - HEX_R * 0.3}
                  textAnchor="middle"
                  style={{ fill: sick && hit ? style.color : mend ? 'var(--mend)' : 'var(--calm)' }}
                >
                  {sick && hit ? style.mark : mend ? MEND_MARK : '·'}
                </text>
                </g>
                {/*
                  🔴 ФОКУС С КЛАВИАТУРЫ — КОНТУРОМ САМОЙ СОТЫ, А НЕ ПРЯМОУГОЛЬНИКОМ.
                  Замер на iPhone (Threads, 375 px) и в Chromium с тач-эмуляцией:
                  после тапа сота получала фокус, и браузер рисовал вокруг неё
                  штатный `outline: auto 5px` — чёрную рамку со скруглёнными
                  углами по прямоугольнику группы, поверх соседних сот. Рамка
                  снята в CSS для любого фокуса, а видимый индикатор для
                  клавиатуры — этот контур, он зажигается только на
                  `:focus-visible` (тап и мышь его не включают). Вне `.hx-in`:
                  каскад держит там opacity 0 до своей очереди.
                */}
                <polygon className="hx-focus" points={hexPoints(at.x, at.y, HEX_R * 1.04)} aria-hidden="true" />
                <title>{node.title}</title>
              </g>
            );
          })}
        </g>
      </svg>
      {/*
        🔴 ПОДПИСИ ЗОН НА ТЕЛЕФОНЕ ЖИВУТ ПОД КАРТОЙ, А НЕ НА НЕЙ. Замер на
        390 px: чтобы подпись дотянула до минимума продукта (13 px), её кегль в
        единицах карты приходится держать таким, что строка ложится на соты
        соседнего кластера — «ДАННЫЕ И УЧЁТ» шло прямо через воронку. Уменьшить
        кегль нельзя (тот самый минимум), поэтому на узком экране список зон
        уходит в обычный текст, где место есть, а на широком остаётся на карте.
        Переключение — в CSS, разметка одна.
      */}
      <ul className="zone-legend">
        {layout.zones.map((z) => {
          /* та же мера, что на самой карте: на узком экране этот список и есть
             единственные подписи зон, и обнулять его во втором кадре — значит
             гасить кадр ровно там, где смотрит человек с телефона */
          const hits = sick || mending ? zoneHits.get(z.id) ?? 0 : 0;
          return (
            <li key={z.id} className={hits > 0 ? 'touched' : ''}>
              {z.title}
              {hits > 0 ? ` · ${hits}/${zoneSize.get(z.id) ?? 0}` : ''}
            </li>
          );
        })}
      </ul>
      <p className="map-cap">
        {sick
          ? `${TREE_CORE.title}: задето ${diagnosis.affected} из ${diagnosis.total} участков`
          : mending
            ? `${TREE_CORE.title}: собраны те же ${diagnosis.affected} участков из ${diagnosis.total}`
            : `${TREE_CORE.title}: ${TREE_CORE.healthy}`}
      </p>
    </div>
  );
}

/** Список узлов под картой: имена крупным кеглем и нормальные цели нажатия. */
export function NodeLegend({
  diagnosis,
  selected,
  onSelect,
  mode = 'sick',
}: {
  diagnosis: Diagnosis;
  selected: string | null;
  onSelect: (nodeId: string) => void;
  /**
   * 🔴 СПИСОК ЖИВЁТ В ОБОИХ РЕЖИМАХ. Раньше в «как может быть» он заменялся
   * одной фразой, и попасть в разбор участка можно было только тапом по соте
   * 35×40 px — то есть второй кадр оставался нечитаемым и без выхода. Здесь тот
   * же перечень участков, но ступень названа как «станет спокойно»: печатать в
   * кадре связной системы «теряет больше всего» было бы прямой ложью.
   */
  mode?: MapMode;
}): JSX.Element {
  const mend = mode === 'healthy';
  /**
   * 🔴 РАСШИФРОВКА ЗНАКОВ. Ревью на живой странице: в SVG нет ни одной текстовой
   * подписи, `aria-label` пуст, а на чипах стоят символы ◆ ▲ ▫ · , которые
   * нигде не объяснены. Читатель видит паутину безымянных шестиугольников —
   * ровно тот визуальный язык презентаций, которому он не верит. Метки в коде
   * были всегда (`PAIN_STYLES.label`), но на экран не выходили.
   *
   * Показываются только те степени, которые реально есть на карте: легенда из
   * четырёх пунктов при двух задействованных — это шум.
   */
  const степени = [3, 2, 1, 0].filter((p) => diagnosis.nodes.some((d) => d.pain === p)) as Array<0 | 1 | 2 | 3>;

  if (mend) {
    return (
      <div className="chips">
        <div className="chips-key">
          <span className="key-item">
            <span className="glyph" aria-hidden="true" style={{ color: 'var(--mend)' }}>
              {MEND_MARK}
            </span>
            {COPY.result.nodeMendLabel}
          </span>
        </div>
        {diagnosis.nodes.map((d) => {
          const node = nodeById(d.nodeId);
          if (!node) return null;
          return (
            <button
              key={d.nodeId}
              type="button"
              className={`chip mend${selected === d.nodeId ? ' on' : ''}`}
              aria-pressed={selected === d.nodeId}
              aria-label={`${node.title} — ${COPY.result.nodeMendLabel}`}
              onClick={() => onSelect(selected === d.nodeId ? '' : d.nodeId)}
            >
              <span className="glyph" aria-hidden="true" style={{ color: 'var(--mend)' }}>
                {MEND_MARK}
              </span>
              {node.title}
            </button>
          );
        })}
      </div>
    );
  }

  return (
    <div className="chips">
      <div className="chips-key">
        {степени.map((p) => {
          const st = painStyle(p);
          return (
            <span key={p} className="key-item">
              <span className="glyph" aria-hidden="true" style={{ color: st.color }}>
                {st.mark}
              </span>
              {st.label}
            </span>
          );
        })}
      </div>
      {diagnosis.nodes.map((d) => {
        const node = nodeById(d.nodeId);
        if (!node) return null;
        const style = painStyle(d.pain);
        return (
          <button
            key={d.nodeId}
            type="button"
            className={`chip${selected === d.nodeId ? ' on' : ''}`}
            aria-pressed={selected === d.nodeId}
            aria-label={`${node.title} — ${style.label}`}
            onClick={() => onSelect(selected === d.nodeId ? '' : d.nodeId)}
          >
            <span className="glyph" aria-hidden="true" style={{ color: style.color }}>
              {style.mark}
            </span>
            {node.title}
          </button>
        );
      })}
    </div>
  );
}
