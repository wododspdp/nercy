/**
 * Общий визуальный слой узла: покраска, значок уровня, полоса очереди.
 *
 * Этап 2 слияния (вариант «а» из docs/plans/merge-canvas.md): холст и редакторы
 * узлов у вкладок разные — в задаче степперы в границах, в песочнице полный
 * микроменеджмент — а ВИД узла обязан быть одинаковым. Иначе один и тот же затор
 * в двух вкладках выглядит по-разному, и игрок учится читать не систему, а UI.
 *
 * Два канала (правило Ф23): цвет = занятость `(busy+blocked)/c`, толщина полосы =
 * длина очереди. Значок и штриховка — не-цветовой канал (WCAG 1.4.1).
 */
import { heatOf, heatTextColor, queueScale, type HeatStyle } from '../logic/heatmap.js';
import type { RunContext } from '../logic/run-context.js';

export interface NodeHeat {
  /** стиль уровня: цвет + значок + штриховка */
  heat: HeatStyle | null;
  /** true — показан МОМЕНТ записи, а не итог прогона */
  live: boolean;
  /** занятость для подписи (в режиме кадра) либо ρ итогов */
  rho: number | undefined;
  /** очередь: мгновенная в кадре, средняя в итогах */
  qLen: number | undefined;
  /** доля заблокированных серверов (0..1) */
  blocked: number;
  /** заполнение полосы очереди 0..1 */
  fill: number;
}

/**
 * Состояние узла для отрисовки. `fallback` — то, что показывать без записи
 * (итоги прогона); при заданном кадре берётся момент.
 */
export function nodeHeat(
  ctx: RunContext | null,
  frame: number | null,
  stationId: string,
  fallback?: { rho: number; qLen: number; blocked?: number },
): NodeHeat {
  const live = frame !== null && ctx !== null ? ctx.timeline[frame]?.nodes.find((n) => n.id === stationId) : undefined;
  if (live) {
    return {
      heat: heatOf(live.utilization),
      live: true,
      rho: live.utilization,
      qLen: live.qLen,
      blocked: live.blocked,
      fill: ctx ? queueScale(live.qLen, ctx.maxQueue) : 0,
    };
  }
  if (fallback) {
    return {
      heat: heatOf(fallback.rho),
      live: false,
      rho: fallback.rho,
      qLen: fallback.qLen,
      blocked: fallback.blocked ?? 0,
      fill: 0,
    };
  }
  return { heat: null, live: false, rho: undefined, qLen: undefined, blocked: 0, fill: 0 };
}

/**
 * Значок уровня — тот самый не-цветовой канал.
 *
 * 🔴 Ревью 18.09: значок красился ЗАЛИВКОЙ ступени, и «загружен» (#eab308) дал
 * контраст 1.92:1 — символ это ТЕКСТ, ему нужен порог 4.5:1, а не 3:1 рамки.
 * Форма значка (·/▪/▲/⛔/∞) от этого не меняется: канал остаётся не-цветовым.
 */
export function HeatMark({ heat }: { heat: HeatStyle | null }): JSX.Element | null {
  if (!heat) return null;
  return (
    <span style={{ color: heatTextColor(heat.level), marginLeft: 4 }} title={heat.label}>
      {heat.mark}
    </span>
  );
}

/** Полоса очереди: РАЗМЕР отвечает за длину очереди, цвет — за загрузку. */
export function QueueBar({ heat, fill }: { heat: HeatStyle | null; fill: number }): JSX.Element {
  const pattern =
    heat?.pattern === 'solid' ? 'repeating-linear-gradient(90deg, rgba(255,255,255,.5) 0 2px, transparent 2px 4px)'
    : heat?.pattern === 'dense' ? 'repeating-linear-gradient(45deg, rgba(0,0,0,.35) 0 3px, transparent 3px 6px)'
    : heat?.pattern === 'diagonal' ? 'repeating-linear-gradient(45deg, rgba(0,0,0,.2) 0 2px, transparent 2px 8px)'
    : heat?.pattern === 'sparse' ? 'repeating-linear-gradient(45deg, rgba(0,0,0,.15) 0 1px, transparent 1px 10px)'
    : 'none';
  return (
    <div style={{ height: 6, background: 'var(--surface-sunken)', borderRadius: 3, overflow: 'hidden', margin: '2px 0' }}>
      <div
        style={{
          /* NaN-заливка молча схлопывалась в 0 % и читалась как «пусто»:
             при неопределённой загрузке полоса не рисуется вовсе */
          height: '100%',
          width: Number.isFinite(fill) ? `${Math.round(fill * 100)}%` : 0,
          background: heat?.color ?? 'var(--ink-3)',
          backgroundImage: pattern,
        }}
      />
    </div>
  );
}

/** Строка метрик узла — одинаковая в обеих вкладках. */
export function NodeMetrics({ state, extra }: { state: NodeHeat; extra?: string }): JSX.Element | null {
  if (state.rho === undefined) return null;
  /**
   * 🔴 ЛОЖНО-ЗЕЛЁНОЕ ЧИСЛО. При общем пуле движок возвращает `rho = NaN`
   * (`rhoUndefined: 'shared-pool'`): доля занятых ПРИБОРОВ станции не существует
   * как величина, потому что приборы ей не принадлежат — людей делят станции.
   *
   * Панель печатала `NaN.toFixed(2)` и рисовала полоску заливки, и «занят=0.18»
   * читалось как «свободен», когда человек забит под завязку. Замер на кейсе
   * sales-team case: PUSH1 `rho=NaN` при очереди 4739 карточек и вердикте движка
   * «расходится (ρ≥1)» — то есть узел насыщен, а панель показывала спокойствие.
   *
   * Здесь величина НЕ печатается вовсе: вместо неё — прямое указание, по чему
   * судить о загрузке (очередь), потому что молчание хуже отказа.
   */
  if (!Number.isFinite(state.rho)) {
    return (
      <div className="m muted" title="приборы станции ей не принадлежат: людей делят станции. Смотри очередь и вердикт прогона">
        {/* 🔴 Ревью Ф52: указание «по чему судить» жило ТОЛЬКО в `title`, то есть
            открывалось наведением мыши. Обещание комментария «молчание хуже
            отказа» держалось на честном слове, а замок сертифицировал строку,
            которой на экране нет. Слово стоит в видимом тексте. */}
        {/* 🔴 Ревью Ф52: одной строкой указание растило узел с 318 до 436 px и
            полностью накрывало соседа (шаг раскладки 210 px, у узла нет
            max-width, текст не переносится). Двумя строками ширина берётся по
            САМОЙ ДЛИННОЙ — она короче прежней, а слова остаются на экране. */}
        <div>загрузка не определена (общий пул)</div>
        <div>судить по очереди: {state.live ? 'q' : 'Lq'}={(state.qLen ?? 0).toFixed(1)}</div>
      </div>
    );
  }
  return (
    <div className="m" style={{ color: heatTextColor(state.heat?.level) }}>
      {state.live ? 'занят' : 'ρ'}={state.rho.toFixed(2)} · {state.live ? 'q' : 'Lq'}={(state.qLen ?? 0).toFixed(1)}
      {extra !== undefined && !state.live ? ` · ${extra}` : ''}
      {state.blocked > 0.01 && <span title="серверы заблокированы на выходе"> · 🔒{(state.blocked * 100).toFixed(0)}%</span>}
    </div>
  );
}
