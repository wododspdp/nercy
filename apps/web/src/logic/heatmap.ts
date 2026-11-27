/**
 * Ф23 — тепловая карта во времени: запись прогона по бакетам Ф21.
 *
 * ЧИСТЫЕ функции, без React. Два принципа, ради которых это вообще делается:
 *
 * 1. **Цвет и размер — РАЗНЫЕ каналы.** Красный отвечает за загрузку ρ (узел работает
 *    на пределе), толщина индикатора — за длину очереди Lq (сколько накопилось).
 *    Это разные вещи: узел с ρ=0.95 и коротким буфером горячий, но очереди почти нет.
 * 2. **Цвет — не единственный носитель смысла** (WCAG 1.4.1): у каждого уровня есть
 *    значок и штриховка, поэтому карта читается и без различения красного/зелёного.
 */
import type { RunResult, SeriesPoint } from '@ops/core';

export type HeatLevel = 0 | 1 | 2 | 3 | 4;

export interface HeatStyle {
  level: HeatLevel;
  color: string;
  /** не-цветовой канал: значок уровня (основной — читается и в ч/б) */
  mark: string;
  /** не-цветовой канал: штриховка заливки */
  pattern: 'none' | 'sparse' | 'diagonal' | 'dense' | 'solid';
  label: string;
}

/**
 * Пороги 0.6/0.8/0.9 те же, что у `rhoColor` в StationNode.
 * Уровень 4 добавлен сверх той шкалы: `ρ ≥ 1` — это не «очень загружен», а
 * ОТСУТСТВИЕ стационарного режима, очередь растёт без предела. Смешивать его
 * с 0.95 нельзя, иначе кадр не отличает «под завязку» от «расходится».
 */
const HEAT: readonly HeatStyle[] = [
  { level: 0, color: '#16a34a', mark: '·', pattern: 'none', label: 'запас есть' },
  { level: 1, color: '#eab308', mark: '▪', pattern: 'sparse', label: 'загружен' },
  { level: 2, color: '#f59e0b', mark: '▲', pattern: 'diagonal', label: 'на пределе' },
  { level: 3, color: '#ef4444', mark: '⛔', pattern: 'dense', label: 'насыщен' },
  { level: 4, color: '#7f1d1d', mark: '∞', pattern: 'solid', label: 'расходится (ρ≥1)' },
];

/** Нет данных — это НЕ «всё хорошо» и не «всё плохо». Отдельное состояние. */
/**
 * 🔴 Ревью 17.09: цвет ступени служил и рамкой, и ТЕКСТОМ метрик узла, а
 * «запас есть» (#16a34a) на белом даёт 3.30:1 — ниже порога 4.5:1 для текста.
 * Рамке и значку 3:1 достаточно (WCAG 1.4.11), тексту — нет. Токены ниже
 * замерены (styles.css): 6.76 / 4.79 / 6.21 / 6.66:1.
 */
export const HEAT_TEXT: readonly string[] = [
  'var(--good-text)', 'var(--caution-text)', 'var(--warn-text)', 'var(--crit-text)', 'var(--crit-text)',
];

/** Цвет ТЕКСТА для ступени: по уровню, а не по заливке. */
export function heatTextColor(level: number | undefined): string | undefined {
  return level === undefined ? undefined : HEAT_TEXT[level] ?? undefined;
}

export const HEAT_UNKNOWN: HeatStyle = {
  level: 0,
  color: '#94a3b8',
  mark: '—',
  pattern: 'none',
  label: 'нет данных',
};

export function heatOf(rho: number): HeatStyle {
  if (Number.isNaN(rho)) return HEAT_UNKNOWN;
  if (rho >= 1) return HEAT[4]!; // включая +Infinity
  if (rho >= 0.9) return HEAT[3]!;
  if (rho >= 0.8) return HEAT[2]!;
  if (rho >= 0.6) return HEAT[1]!;
  if (rho < 0) return HEAT_UNKNOWN;
  return HEAT[0]!;
}

export const HEAT_LEGEND = HEAT;

export interface HeatFrameNode {
  id: string;
  /** обслуживание: busy / servers */
  rho: number;
  /**
   * ЗАНЯТОСТЬ узла: `(busy + blocked) / servers`. Именно она красит узел.
   * Сервер, заблокированный на выходе, не свободен — он держит готовую сущность
   * и никого не берёт. Пока цвет считался по одному `busy`, заблокированный узел
   * (истинное узкое место) горел зелёным «запас есть» в 98 кадрах из 100.
   */
  utilization: number;
  /** доля серверов, стоящих в блокировке */
  blocked: number;
  /** средняя длина очереди за бакет */
  qLen: number;
  busy: number;
  arrivals: number;
  departures: number;
}

export interface HeatFrame {
  /** левая граница бакета */
  t: number;
  dt: number;
  nodes: HeatFrameNode[];
}

/**
 * Ряды Ф21 → кадры записи. `servers` нужны, чтобы получить ρ: в ряду лежит
 * абсолютное число занятых серверов, и делить его на число серверов обязан
 * тот, кто знает конфигурацию, а не движок.
 */
export function buildTimeline(result: RunResult, servers: Record<string, number>): HeatFrame[] {
  const series: SeriesPoint[] = result.series ?? [];
  const byTime = new Map<number, HeatFrame>();
  const seen = new Set<string>();
  for (const p of series) {
    // jidoka: неизвестное число серверов раньше подставлялось как 1, и ρ узла с c=5
    // показывалось как 3.9 вместо 0.79 — тихая ложь вместо ошибки
    /**
     * Ф50-Б2 (находка ревью): при сменах мощность меняется во времени, и делить
     * занятость на ШТАТ нельзя — забитая станция красится «зелёной». Ряд теперь
     * несёт мощность момента; статическое число остаётся запасным вариантом для
     * сетей без расписания.
     */
    // ноль из РЯДА — смена в нерабочие часы (состояние); ноль из НАСТРОЙКИ — ошибка конфигурации (громко, ревью-L4)
    const c0 = p.servers ?? servers[p.node];
    if (c0 === undefined || !(p.servers !== undefined ? c0 >= 0 : c0 > 0)) {
      throw new Error(`buildTimeline: не задано число серверов узла «${p.node}» — ρ посчитать не из чего`);
    }
    /*
     * Матрица «любой бизнес» (11.11): шаг со своими сменами в нерабочие часы — 0 людей, это состояние, а не «не задано»
     * (раньше прогон падал у любого бизнеса с закрытыми часами). Никто не работает — занятость 0; доделывают начатое
     * после конца смены — занятость полная (делим на тех, кто ещё работает).
     */
    const c = c0 > 0 ? c0 : Math.max(1, p.busy + p.blocked);
    const key = `${p.t}|${p.node}`;
    if (seen.has(key)) {
      throw new Error(`buildTimeline: точка ряда ${key} встречается дважды — ряды разных прогонов смешаны`);
    }
    seen.add(key);
    let frame = byTime.get(p.t);
    if (!frame) {
      frame = { t: p.t, dt: p.dt, nodes: [] };
      byTime.set(p.t, frame);
    }
    frame.nodes.push({
      id: p.node,
      rho: p.busy / c,
      utilization: (p.busy + p.blocked) / c,
      blocked: p.blocked / c,
      qLen: p.qLen,
      busy: p.busy,
      arrivals: p.arrivals,
      departures: p.departures,
    });
  }
  return [...byTime.values()].sort((a, b) => a.t - b.t);
}

/** Максимум очереди по всей записи — масштаб для толщины индикатора. */
export function maxQueue(timeline: HeatFrame[]): number {
  let max = 0;
  for (const f of timeline) for (const n of f.nodes) if (n.qLen > max) max = n.qLen;
  return max;
}

/**
 * Доля 0..1 для размера индикатора очереди. Отдельно от цвета: цвет = ρ, размер = Lq.
 * Шкала корневая — иначе мелкие, но ненулевые очереди визуально исчезают рядом с пиком.
 */
export function queueScale(qLen: number, max: number): number {
  if (!(max > 0) || !(qLen > 0)) return 0;
  return Math.min(1, Math.sqrt(qLen / max));
}

/** Самый «затóрный» узел кадра — по длине очереди, а не по цвету. */
export function hottestOfFrame(frame: HeatFrame): string | null {
  let best: string | null = null;
  let max = -Infinity;
  for (const n of frame.nodes) {
    if (n.qLen > max) {
      max = n.qLen;
      best = n.id;
    }
  }
  return max > 0 ? best : null;
}

/**
 * Узкое место по всей записи: максимум интеграла очереди `Σ qLen·dt`.
 * По закону Литтла это то же самое, что суммарное ожидание на узле
 * (`delayContribution` агрегатов) — значит запись и диагноз обязаны сходиться,
 * и расхождение означает баг визуализации, а не «другой взгляд».
 */
export function bottleneckOfTimeline(timeline: HeatFrame[]): string | null {
  const acc = new Map<string, number>();
  for (const f of timeline) {
    for (const n of f.nodes) acc.set(n.id, (acc.get(n.id) ?? 0) + n.qLen * f.dt);
  }
  let best: string | null = null;
  let max = -Infinity;
  for (const [id, v] of acc) {
    if (v > max) {
      max = v;
      best = id;
    }
  }
  return max > 0 ? best : null;
}

export interface BottleneckSpan {
  node: string;
  from: number;
  to: number;
}

/**
 * След узкого места во времени: где затор рождается и куда переползает.
 * В стохастической системе горлышко НЕ стоит на месте (Roser, Nakano, Tanaka, WSC 2002) —
 * средняя загрузка этого не показывает, а запись показывает.
 */
export function bottleneckTrace(timeline: HeatFrame[]): BottleneckSpan[] {
  const spans: BottleneckSpan[] = [];
  for (const f of timeline) {
    const node = hottestOfFrame(f);
    if (node === null) continue; // кадр без очередей: заторa нет ни у кого
    const last = spans[spans.length - 1];
    // склеиваем ЧЕРЕЗ дыру: если после пустых кадров лидирует тот же узел, это
    // не переезд. Иначе на слабо загруженной сети «переездов» насчитывалось
    // 918, из них 53 — возвраты того же узла (ревью-4)
    if (last && last.node === node) last.to = f.t + f.dt;
    else spans.push({ node, from: f.t, to: f.t + f.dt });
  }
  return spans;
}

/** Сколько раз узкое место переезжало на ДРУГОЙ узел за запись. */
export function migrationCount(timeline: HeatFrame[]): number {
  return Math.max(0, bottleneckTrace(timeline).length - 1);
}

/** Доля времени записи, когда затора не было ни у кого. */
export function idleShare(timeline: HeatFrame[]): number {
  let idle = 0;
  let total = 0;
  for (const f of timeline) {
    total += f.dt;
    if (hottestOfFrame(f) === null) idle += f.dt;
  }
  return total > 0 ? idle / total : 0;
}

export interface BottleneckAgreement {
  /** узкое место по записи: максимум интеграла очереди */
  bySeries: string | null;
  /** узкое место по агрегатам: максимум `delayContribution` */
  byAggregate: string | null;
  agree: boolean;
  /**
   * Доля ожидания, которую агрегат НЕ увидел: заявки, оставшиеся в очереди на
   * горизонте, в `delayContribution` не попадают (он копится при СТАРТЕ
   * обслуживания). Чем ближе ρ к 1, тем больше усечение.
   */
  aggregateCoverage: number;
  reason: string;
}

/**
 * Сверка двух вердиктов — БЕЗ предположения, что они обязаны совпасть.
 *
 * Ревью Ф23 воспроизвело расхождение на обычных параметрах: сеть со сплитом,
 * где редкая тяжёлая ветка (5%, τ=40) насыщена, а частая лёгкая — нет. Запись
 * назвала SLOW (∫qLen·dt = 709 575), агрегат — FAST (delayContribution = 507 206),
 * при этом у SLOW агрегат увидел лишь 48% фактического ожидания: остальные заявки
 * на горизонте всё ещё стояли в очереди.
 *
 * Закон Литтла `L = λ·W` верен для дренированной стационарной системы; при `ρ → 1`
 * на конечном окне он не выполняется, и расходятся эти метрики ЗАКОНОМЕРНО.
 * Честнее здесь запись: она видит застрявших, агрегат считает только доехавших —
 * ровно тот же дефект «метрики по выжившим», что закрывали в Ф29.
 */
export function compareBottleneck(
  timeline: HeatFrame[],
  stations: Array<{ id: string; delayContribution: number }>,
): BottleneckAgreement {
  const bySeries = bottleneckOfTimeline(timeline);
  let byAggregate: string | null = null;
  let max = -Infinity;
  for (const s of stations) {
    if (s.delayContribution > max) {
      max = s.delayContribution;
      byAggregate = s.id;
    }
  }
  const integral = new Map<string, number>();
  for (const f of timeline) {
    for (const n of f.nodes) integral.set(n.id, (integral.get(n.id) ?? 0) + n.qLen * f.dt);
  }
  const totalIntegral = [...integral.values()].reduce((a, b) => a + b, 0);
  const totalAggregate = stations.reduce((a, s) => a + s.delayContribution, 0);
  const coverage = totalIntegral > 0 ? Math.min(1, totalAggregate / totalIntegral) : 1;
  const agree = bySeries === byAggregate;
  return {
    bySeries,
    byAggregate,
    agree,
    aggregateCoverage: coverage,
    reason: agree
      ? 'запись и итоги указывают на один узел'
      : `запись видит накопленную очередь целиком, а итоги считают только дождавшихся: ими учтено ${(coverage * 100).toFixed(0)}% ожидания. При ρ→1 это расхождение закономерно — верить записи.`,
  };
}

/**
 * Честная подпись к воспроизведению: между кадрами движок НИЧЕГО не делает.
 * DES событийный, «плавность» — свойство рисования, а не системы; решения
 * принимаются по числам, а не по мультфильму.
 */
export function playbackDisclaimer(bucket: number, replications?: number): string {
  const digits = bucket < 1 ? 3 : 1;
  const rep =
    replications !== undefined && replications > 1
      ? ` Показана РЕПЛИКА 1 из ${replications} — таблица итогов усреднена по всем, поэтому вердикты могут не совпасть.`
      : '';
  return `Кадр = среднее за бакет ${bucket.toFixed(digits)} ед. времени. Между кадрами движок ничего не «доигрывает» — DES событийный, плавность здесь рисуется, а не происходит.${rep}`;
}
