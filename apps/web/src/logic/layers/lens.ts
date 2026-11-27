/**
 * И5 — ЛИНЗЫ УЗЛА (владелец 05.11: «будто накладываются похожие карточки, а не
 * показываются свойства каждого элемента при своей линзе»).
 *
 * Было: каждая вкладка рисовала ОДНУ и ту же карточку Конструктора и меняла только
 * цвет рамки-кольца; в «Сводке» пунктирные кольца всех слоёв лежали одно на другом.
 * Стало: у каждой линзы СВОЁ содержимое узла — строки «что важно этому слою про этот
 * узел»; «Сводка» — компактный узел с точками-метками слоёв вместо рамок.
 *
 * Здесь только отбор и форматирование готовых чисел слоёв (flow/finance/people):
 * сами числа считают функции слоёв, LLM ничего не считает.
 */
import { layerKey, type LayerId, type LayerInput, type LayerValues, type Zone } from './types.js';
import { LAYERS, layerById } from './registry.js';
import { flowStation } from './flow.js';
import { nodeDelayCost, nodeFailureCost, financeFieldsFor, fmtMoney } from './finance.js';
import { peopleView, pct } from './people.js';
import { perUnit } from '../plain-words.js';

/** Линза = вкладка Проектировщика. Не-слоевые вкладки показывают узел как «Сводка». */
export type Lens = 'summary' | 'rules' | 'fact' | LayerId;

export interface LensLine {
  label: string;
  value: string;
  /** зона строки — цвет точки рядом; нет — строка нейтральная */
  zone?: Zone;
  /** С4 (хвост, 06.11): карточка Справочника, которая объясняет строку (значение — ссылка в неё) */
  ref?: string;
  /** полный текст значения — подсказка (на карточке значение может быть обрезано) */
  title?: string;
}

export interface LensDot {
  layer: LayerId;
  name: string;
  zone: Zone;
}

/** Узел в линзе: акцент (зона активного слоя), строки и — в «Сводке» — точки слоёв. */
export interface LensView {
  /** зона активного слоя на узле; в «Сводке» — худшая из слоёв с данными */
  accent: Zone;
  lines: LensLine[];
  /** только «Сводка»: по точке на активный слой */
  dots: LensDot[];
  /**
   * Несколько линз сразу (владелец 06.11: «информация у ноды расширяется по
   * включённым линзам и уменьшается при отключении»): по блоку на линзу, в которой
   * узел состоит. Нет поля — одна линза (`lines`).
   */
  sections?: Array<{ layer: LayerId; name: string; zone: Zone; lines: LensLine[] }>;
}

/** 3 значащие цифры, большие — целиком (как `short` узла Конструктора) */
const num = (x: number): string => {
  if (!Number.isFinite(x)) return '—';
  return Math.abs(x) >= 1000 ? String(Math.round(x)) : String(Number(x.toPrecision(3)));
};

const ZONE_RANK: Record<Zone, number> = { none: 0, ok: 1, warn: 2, red: 3 };
export function worstZone(zs: readonly Zone[]): Zone {
  return zs.reduce<Zone>((a, z) => (ZONE_RANK[z] > ZONE_RANK[a] ? z : a), 'none');
}

const NO_RUN: LensLine = { label: 'прогон', value: 'нет — нажми ▶' };

/** У3: подписи причин ожидания. */
export const WAIT_CAUSE_LABEL = { offShift: 'нет в смене', busy: 'все заняты', blocked: 'заблокировано', other: 'прочее', asset: 'ждут место/прибор' } as const;

/**
 * У3: главная причина ожидания узла — если ожидание вообще есть. «Нет в смене» красится
 * (это не «мало людей», а «не те часы» — главный управленческий вывод), прочие — нейтрально.
 */
export function mainWaitCause(m: { wq: number; waitCause?: { offShift: number; busy: number; blocked: number; other: number; asset?: number } }): LensLine | null {
  const c = m.waitCause;
  if (c === undefined || !(m.wq > 0)) return null;
  const [k, v] = (Object.entries(c) as Array<[keyof typeof WAIT_CAUSE_LABEL, number]>).reduce((a, x) => (x[1] > a[1] ? x : a));
  if (!(v > 0)) return null;
  return { label: 'ждут, потому что', value: `${WAIT_CAUSE_LABEL[k]} ${pct(v)}`, ref: 't-wait-cause', ...(k === 'offShift' && v >= 0.3 ? { zone: 'warn' as Zone } : {}) };
}

function flowLines(input: LayerInput, id: string): LensLine[] {
  const m = flowStation(input, id);
  if (m === null) return [NO_RUN];
  const zone = layerById('flow')!.zone(input, id);
  const lines: LensLine[] = [
    // общий пул: ρ станции не определена (люди делят станции) — загрузка людей в линзе «Люди»
    { label: 'загрузка ρ', value: Number.isFinite(m.rho) ? pct(m.rho) : 'общий пул → Люди', zone },
    { label: 'ожидание Wq', value: num(m.wq) },
    { label: 'очередь Lq', value: num(m.lq) },
  ];
  if (id === input.bottleneckId) lines.push({ label: 'узкое место', value: 'да', zone: 'red' });
  const why = mainWaitCause(m);
  if (why !== null) lines.push(why);
  return lines;
}

function financeLines(input: LayerInput, id: string): LensLine[] {
  // UX-аудит 07.11: без заданных цен — не учебные суммы, а «не заданы»
  if (input.noPrices === true) return [{ label: 'цены', value: 'не заданы' }];
  const f = financeFieldsFor(input, id);
  const zone = layerById('finance')!.zone(input, id);
  const delay = nodeDelayCost(input, id);
  const fail = nodeFailureCost(input, id);
  // UX-аудит 07.11: «/ед.» читалось как «за штуку» — это в единицу времени
  const per = perUnit(input.net.costs?.unitsPerWeek);
  return [
    { label: 'цена задержки', value: delay === null ? 'нет прогона' : `${fmtMoney(delay)}${per}`, zone },
    { label: 'ставка задержки', value: `${fmtMoney(f.delayCostRate)}${per}${f.inherited.delayCostRate ? ' (общая)' : ''}` },
    { label: 'цена визита', value: `${fmtMoney(f.unitCost)}${f.inherited.unitCost ? ' (общая)' : ''}` },
    ...(fail !== null && fail > 0 ? [{ label: 'потери от сбоев', value: `${fmtMoney(fail)}${per}` }] : []),
  ];
}

const ISSUE_MAX = 60;
/** Обрезка по символам (не по UTF-16 половинкам) с «…». */
function clip(s: string, max: number): string {
  const cs = [...s];
  return cs.length <= max ? s : `${cs.slice(0, max).join('').trimEnd()}…`;
}

function peopleLines(input: LayerInput, id: string): LensLine[] {
  const st = input.net.stations.find((s) => s.id === id);
  if (st === undefined) return [];
  const v = peopleView(input);
  /*
   * Ревью 9e39c4f (LOW-4): при битых данных слоя (семья не текст, флаг не да/нет, штраф не 0..1) зона нейтральна,
   * сводка слоя — «⛔ Данные слоя «Люди»»; линза — то же, без чисел по испорченному штрафу.
   */
  // аудит MED-1/LOW-3: причина на карточке — до ISSUE_MAX символов (таблица штрафа бывает на сотни) и «(+N)»
  // при нескольких; все причины целиком — в подсказке
  if (v.issues.length > 0) {
    return [{ label: '⛔ данные слоя', value: `${clip(v.issues[0]!, ISSUE_MAX)}${v.issues.length > 1 ? ` (+${v.issues.length - 1})` : ''}`, title: v.issues.join('; ') }];
  }
  const zone = layerById('people')!.zone(input, id);
  if (st.staffedBy !== 'pool') {
    // UX-аудит 07.11: «приборы» — язык теории очередей; на холсте — люди шага
    return [{ label: 'исполнители', value: `свои: ${st.servers}`, zone }];
  }
  const who = v.people.filter((p) => p.stations.includes(id));
  if (who.length === 0) return [{ label: 'исполнители', value: 'никто не умеет', zone: 'red' }];
  const lines: LensLine[] = who.slice(0, 4).map((p) => ({
    label: p.id,
    // private reference case 09.11: «загрузка выше 100 %» при гораздо меньшей в прогоне — штраф переключения подписан «с переключениями»
    value: p.loadAfter === null ? `${p.processes} проц.` : p.penalty > 0 ? `с переключениями ${pct(p.loadAfter)}` : `загрузка ${pct(p.loadAfter)}`,
    zone: p.loadAfter === null ? 'none' : p.loadAfter >= input.config.people.loadRed ? 'red' : 'ok',
  }));
  if (who.length > 4) lines.push({ label: 'ещё', value: `${who.length - 4} чел.` });
  if (who.length === 1) lines.push({ label: 'замена', value: 'нет (автобус = 1)', zone: 'warn' });
  return lines;
}

/** Узел в слое? Нет записи или поля — в слое (поведение до И5); `false` — не в слое. */
export function inLayer(values: LayerValues, systemId: string, nodeId: string, layer: LayerId): boolean {
  // «Поток» — мастер-слой физики: в нём все физические шаги, всегда (владелец 06.11)
  if (layer === 'flow') return true;
  return values[layerKey(systemId, 'lenses', nodeId)]?.[layer] !== false;
}

/** Слои узла (активные, в порядке реестра). */
export function nodeLayers(values: LayerValues, systemId: string, nodeId: string): LayerId[] {
  return LAYERS.filter((l) => l.status === 'active' && inLayer(values, systemId, nodeId, l.id)).map((l) => l.id);
}

/**
 * Ревью 9e39c4f (MED): цвет карточки «Люди» красный по оценке С ПЕРЕКЛЮЧЕНИЯМИ (`loadAfter ≥ loadRed`), а подпись —
 * загрузка из прогона. Если красное дала именно эта оценка, а в прогоне ниже порога — карточка называет причину.
 */
function switchLine(input: LayerInput, id: string, busiest: { id: string; load: number } | null): LensLine[] {
  if (busiest === null || busiest.load >= input.config.people.loadRed) return [];
  const v = peopleView(input);
  if (v.issues.length > 0) return [];
  const worst = v.people
    .filter((p) => p.stations.includes(id) && p.loadAfter !== null && p.loadAfter >= input.config.people.loadRed)
    .reduce<{ id: string; after: number } | null>((a, p) => (a === null || p.loadAfter! > a.after ? { id: p.id, after: p.loadAfter! } : a), null);
  return worst === null ? [] : [{ label: `с переключениями ${worst.id}`, value: pct(worst.after), zone: 'red' }];
}

/** Содержимое узла в линзе. Деньги — тем же форматом, что сводка слоя «Деньги». */
export function lensView(input: LayerInput, id: string, lens: Lens): LensView {
  const active = LAYERS.filter((l) => l.status === 'active');
  if (lens === 'summary' || lens === 'rules' || lens === 'fact') {
    /*
     * И6 (владелец 06.11): «Сводка — без линз, у ноды только самые важные параметры;
     * поверхностный взгляд на процесс». Две строки (ожидание, загрузка) и «узкое место»;
     * цвет — худшая зона по слоям, в которых узел состоит. Точек-слоёв больше нет.
     */
    const zones = active.filter((l) => inLayer(input.values, input.systemId, id, l.id)).map((l) => l.zone(input, id));
    const m = flowStation(input, id);
    /*
     * общий пул: загрузка шага не определена — показываем самого загруженного человека на нём. private reference case 09.11:
     * здесь — загрузка ИЗ ПРОГОНА; оценка со штрафом переключения («с переключениями») — в линзе «Люди»
     * (раньше на карточке стояло «загрузка line1 выше 100 %» при гораздо меньшей в прогоне).
     */
    // аудит MED-5: при битых данных слоя «Люди» человека не называем — «загрузка: общий пул», как линза
    const pv = peopleView(input);
    const busiest = Number.isFinite(m?.rho ?? NaN) || pv.issues.length > 0 ? null : pv.people
      .filter((p) => p.stations.includes(id) && p.load !== null)
      .reduce<{ id: string; load: number } | null>((a, p) => (a === null || p.load! > a.load ? { id: p.id, load: p.load! } : a), null);
    const lines: LensLine[] = m === null ? [] : [
      { label: 'ожидание', value: num(m.wq) },
      Number.isFinite(m.rho) ? { label: 'загрузка', value: pct(m.rho) }
        : busiest !== null ? { label: `загрузка ${busiest.id}`, value: pct(busiest.load) } : { label: 'загрузка', value: 'общий пул' },
      ...(id === input.bottleneckId ? [{ label: 'узкое место', value: 'да', zone: 'red' as Zone }] : []),
      ...switchLine(input, id, busiest),
    ];
    return { accent: worstZone(zones), lines, dots: [] };
  }
  const def = layerById(lens);
  const zone = def !== undefined && def.status === 'active' ? def.zone(input, id) : 'none';
  const lines = lens === 'flow' ? flowLines(input, id)
    : lens === 'finance' ? financeLines(input, id)
      : lens === 'people' ? peopleLines(input, id)
        : [{ label: def?.name ?? lens, value: ZONE_TEXT[zone], zone }];
  return { accent: zone, lines, dots: [] };
}

const ZONE_TEXT: Record<Zone, string> = { none: 'нет данных', ok: 'в норме', warn: 'внимание', red: 'красная зона' };

/* ── видимость в линзе ──────────────────────────────────────────────────── */

export interface LensEdge { id: string; source: string; target: string }
export interface BypassEdge { source: string; target: string; via: number }
/** Возврат (переделка) из узла в него же через скрытые — на холсте не ребро, а отметка на узле. */
export interface LoopMark { node: string; via: number }

/**
 * Что видно в линзе: в линзе слоя — только станции слоя (не-станции: источник, сток,
 * развилки, сборки, дороги — всегда, это каркас); связи — между видимыми. Путь через
 * скрытые станции — одна связь-перемычка «через N» (кратчайший путь), чтобы схема
 * слоя не распадалась на куски. В «Сводке», «Правилах», «Факте» видно всё.
 */
export function lensVisibility(
  stationIds: readonly string[],
  edges: readonly LensEdge[],
  values: LayerValues,
  systemId: string,
  lens: Lens,
): LensVis {
  const hidden = new Set<string>();
  if (lens !== 'summary' && lens !== 'rules' && lens !== 'fact') {
    for (const id of stationIds) if (!inLayer(values, systemId, id, lens)) hidden.add(id);
  }
  return edgesAround(hidden, edges);
}

/** Ядро: при данных скрытых — какие связи остаются и какие перемычки «через N» нужны. */
export interface LensVis { hidden: Set<string>; keepEdges: Set<string>; bypass: BypassEdge[]; loops: LoopMark[] }

export function edgesAround(hidden: Set<string>, edges: readonly LensEdge[]): LensVis {
  const keepEdges = new Set(edges.filter((e) => !hidden.has(e.source) && !hidden.has(e.target)).map((e) => e.id));
  if (hidden.size === 0) return { hidden, keepEdges, bypass: [], loops: [] };
  const succ = new Map<string, string[]>();
  for (const e of edges) succ.set(e.source, [...(succ.get(e.source) ?? []), e.target]);
  const direct = new Set(edges.filter((e) => keepEdges.has(e.id)).map((e) => `${e.source}→${e.target}`));
  const bypass: BypassEdge[] = [];
  const loops: LoopMark[] = [];
  const sources = [...new Set(edges.map((e) => e.source))].filter((s) => !hidden.has(s));
  for (const s of sources) {
    // BFS только сквозь скрытые; первая видимая на пути — конец перемычки
    const best = new Map<string, number>();
    const seen = new Set<string>([s]);
    let frontier = (succ.get(s) ?? []).filter((t) => hidden.has(t));
    let depth = 1;
    while (frontier.length > 0) {
      const next: string[] = [];
      for (const h of frontier) {
        if (seen.has(h)) continue;
        seen.add(h);
        for (const t of succ.get(h) ?? []) {
          if (hidden.has(t)) next.push(t);
          else if (t !== s && !best.has(t)) best.set(t, depth);
          // ревью И5: возврат в сам узел через скрытые (переделка) не должен пропадать бесследно
          else if (t === s && !loops.some((l) => l.node === s)) loops.push({ node: s, via: depth });
        }
      }
      frontier = next;
      depth++;
    }
    for (const [t, via] of best) if (!direct.has(`${s}→${t}`)) bypass.push({ source: s, target: t, via });
  }
  return { hidden, keepEdges, bypass, loops };
}

/**
 * Несколько линз сразу: блок на каждую включённую линзу, в которой узел состоит;
 * акцент — худшая зона по этим блокам. Одна линза — то же, что `lensView`.
 */
export function lensStack(input: LayerInput, id: string, lenses: readonly LayerId[]): LensView {
  if (lenses.length === 1) return lensView(input, id, lenses[0]!);
  const sections = lenses.filter((l) => inLayer(input.values, input.systemId, id, l)).map((l) => {
    const v = lensView(input, id, l);
    return { layer: l, name: layerById(l)?.name ?? l, zone: v.accent, lines: v.lines };
  });
  return { accent: worstZone(sections.map((x) => x.zone)), lines: [], dots: [], sections };
}

/** Видимость для набора линз: узел скрыт, только если не состоит НИ в одной из них. */
export function lensSetVisibility(
  stationIds: readonly string[], edges: readonly LensEdge[], values: LayerValues, systemId: string, lenses: readonly Lens[],
): LensVis {
  if (lenses.length === 1) return lensVisibility(stationIds, edges, values, systemId, lenses[0]!);
  // объединение: скрыт только тот, кто скрыт во ВСЕХ линзах набора
  const per = lenses.map((l) => lensVisibility(stationIds, [], values, systemId, l).hidden);
  return edgesAround(new Set(stationIds.filter((id) => per.every((h) => h.has(id)))), edges);
}
