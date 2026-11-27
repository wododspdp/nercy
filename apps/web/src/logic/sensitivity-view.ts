/**
 * Ф52 п.1 — ВИД панели «🌪 Откуда неопределённость»: решения «что показать и
 * КАКИМ числом» вынесены из JSX.
 *
 * ЗАЧЕМ. Ревьюер вставил `throw new Error('МУТАНТ')` в тело `SensitivityPanel`
 * и прогнал ВЕСЬ набор (158 файлов / 3325 тестов) — не упало ничего: компонент
 * не исполнялся ни одним тестом. Числа панели (эластичности, доли дисперсии,
 * цена прогона, плашка «отчёт на другом окне») жили прямо в разметке, а всё,
 * что живёт в разметке, в этом проекте не проверяется НИЧЕМ — и молча
 * расходится с тем, что посчитал движок.
 *
 * Здесь ровно форматирование и выбор, а не арифметика: числа считают
 * `sensitivity.ts` и `window-freshness.ts`, этот модуль решает, какое из них и
 * в каком виде попадёт человеку на экран. Панель после выноса — проводка
 * стор → `SensitivityView`, и обе половины заперты `sensitivity-panel.test.ts`.
 */
import { fmtMetric } from './sandbox.js';
import {
  tornadoRowText, uncertaintyVerdict, shiftedText, TORNADO_EVENT_BUDGET, VARIANCE_RESIDUAL_ID,
  type TornadoPlan, type SensRunCfg, type SensMetricId, type TornadoReport, type VarianceDecomposition, type UncertaintySplit,
} from './sensitivity.js';
import { staleWindowNote, type RunWindow } from './window-freshness.js';

/**
 * П1.5: настройки торнадо вкладки «Чувствительность» — одна функция для экрана и `ops explain` (сильнейший рычаг
 * в CLI — тем же расчётом, что полоса торнадо на экране). Вилки меток — плечи до краёв (этап 1, аудит 07.11).
 */
export function tornadoCfg(run: { seed: number; R: number; warmup: number; horizon: number }, metric: SensMetricId = 'leadMean', shiftPct = 10): SensRunCfg {
  return { seed: run.seed, R: Math.max(2, Math.round(run.R)), warmup: run.warmup, horizon: run.horizon, metric, shift: Math.abs(shiftPct) / 100, useRanges: true };
}

/**
 * Скорость движка на этой машине по замеру блока (`sensitivity.test.ts`,
 * «бюджет»): ≈1.8 млн событий в секунду. Нужна ровно для одного — сказать
 * ЗАРАНЕЕ, на сколько замрёт вкладка. Ожидание, о котором предупредили,
 * и ожидание, о котором не предупредили, — разные события.
 */
export const EVENTS_PER_SEC = 1_800_000;

export const pct = (x: number, d = 0): string => (Number.isFinite(x) ? `${(x * 100).toFixed(d)} %` : '—');
export const num = (x: number, d = 2): string => (Number.isFinite(x) ? x.toFixed(d) : '—');

/* ── шапка и цена ── */

/** Живое окно прогона в шапке: под ним стоят числа отчёта, и они могут быть с ДРУГОГО окна. */
export function runWindowLine(seed: number, warmup: number, horizon: number): string {
  return `seed=${seed} · прогрев ${warmup} · окно ${horizon}`;
}

/**
 * Плашка «отчёт посчитан на другом окне». Пока отчёта нет, сравнивать нечего —
 * и предупреждения быть не должно: плашка на пустом месте обесценивает плашку
 * по делу.
 */
export function reportStaleNote(
  rep: TornadoReport | null,
  snapshot: RunWindow | null,
  current: RunWindow,
): string | null {
  if (rep === null) return null;
  return staleWindowNote(snapshot, current);
}

export interface CostLine {
  /** торнадо не запускается — цена уступает место причине */
  refused: boolean;
  head: string;
  text: string;
  /** сколько замрёт вкладка; у отказа пусто */
  secondsText: string;
}

/** Цена прогона ЧИСЛОМ до запуска, а не после: секунды считаются из событий плана. */
export function costLine(plan: TornadoPlan): CostLine {
  if (plan.refusal !== undefined) {
    return { refused: true, head: '⛔ Торнадо не запускается.', text: plan.refusal, secondsText: '' };
  }
  const seconds = plan.events / EVENTS_PER_SEC;
  return {
    refused: false,
    head: 'Цена:',
    text: `${plan.params.length} рычагов × 2 плеча + база = ${plan.runs} прогонов, `
      + `~${Math.round(plan.events).toLocaleString('ru-RU')} событий `
      + `(бюджет ${TORNADO_EVENT_BUDGET.toLocaleString('ru-RU')}) — вкладка замрёт примерно на`,
    secondsText: `${seconds < 1 ? '<1' : String(Math.round(seconds))} с`,
  };
}

export interface ParamsNote { header: string; text: string; }

/**
 * Заблокированные рычаги — на экран ВСЕГДА, ещё до запуска: пустое место в
 * торнадо читается как «параметр не важен», а он может быть просто несдвигаемым.
 */
export function blockedNote(plan: TornadoPlan): ParamsNote | null {
  if (plan.blocked.length === 0) return null;
  return {
    header: `Не двигаются (${plan.blocked.length}):`,
    text: plan.blocked.map((p) => `${p.label} — ${p.blocked ?? ''}`).join('; '),
  };
}

/** Отрезанные лимитом рычагов — тоже названы: их нет ни в торнадо, ни в параметрической части. */
export function droppedNote(plan: TornadoPlan): ParamsNote | null {
  if (plan.dropped.length === 0) return null;
  return {
    header: `⚠ Отрезаны лимитом рычагов (${plan.dropped.length}):`,
    text: plan.dropped.map((p) => p.label).join(', '),
  };
}

/* ── торнадо ── */

export interface TornadoBar {
  paramId: string;
  label: string;
  /** эластичность, как она печатается справа от полосы */
  value: string;
  /** ширина полосы в процентах ПОЛУОСИ (максимум по модулю занимает всю половину) */
  widthPct: string;
  /** полоса влево от нуля: «параметр вверх — итог ВНИЗ» */
  negative: boolean;
  significant: boolean;
  /** значимость и оговорки СЛОВАМИ: цвет один информацию не несёт (WCAG 1.4.1) */
  rowText: string;
}

/**
 * Геометрия полос. Пустой список = рисовать нечего (ни одной конечной
 * эластичности либо все нули) — это не «пустая диаграмма», а её отсутствие.
 */
export function tornadoBars(rep: TornadoReport): TornadoBar[] {
  const finite = rep.entries.filter((e) => Number.isFinite(e.elasticity));
  if (finite.length === 0) return [];
  // ревью 07.11: по вилкам ранг — по размаху итога, значит и длина полосы по нему (иначе торнадо не убывает)
  const byRange = rep.entries.some((e) => e.range !== undefined);
  const size = (e: TornadoReport['entries'][number]): number => (byRange ? (Number.isFinite(e.swing) ? e.swing : 0) : Math.abs(e.elasticity));
  const max = Math.max(...finite.map(size));
  if (!(max > 0)) return [];
  return rep.entries.map((e) => {
    const ok = Number.isFinite(e.elasticity);
    const frac = ok ? size(e) / max : 0;
    return {
      paramId: e.param.id,
      label: e.param.label,
      value: ok ? e.elasticity.toFixed(2) : '—',
      widthPct: `${(frac * 50).toFixed(2)}%`,
      negative: ok && e.elasticity < 0,
      significant: e.significant,
      rowText: tornadoRowText(e),
    };
  });
}

/* ── разложение дисперсии ── */

export interface VarianceRow {
  nodeId: string;
  /** строка остатка тождества — служебная, не узел сети */
  residual: boolean;
  /** «← источник разброса» / «← где долго»: ответы РАЗНЫЕ, и оба видны */
  marks: Array<{ text: string; warn: boolean }>;
  share: string;
  delay: string;
  level: string;
}

export interface VarianceView {
  /** непустая строка = разложения нет, и вот почему (таблицы тогда тоже нет) */
  note: string | null;
  rows: VarianceRow[];
  footer: string;
}

export function varianceView(vd: VarianceDecomposition): VarianceView {
  if (vd.note !== undefined && vd.shares.length === 0) {
    return { note: vd.note, rows: [], footer: '' };
  }
  const rows = vd.shares.map((s) => {
    const residual = s.nodeId === VARIANCE_RESIDUAL_ID;
    const marks: Array<{ text: string; warn: boolean }> = [];
    if (s.nodeId === vd.topVarianceNodeId) marks.push({ text: '← источник разброса', warn: true });
    if (s.nodeId === vd.bottleneckNodeId) marks.push({ text: '← где долго', warn: false });
    return {
      nodeId: s.nodeId,
      residual,
      marks,
      share: pct(s.share, 1),
      // у остатка тождества суммарного ожидания нет по построению — «—», а не 0
      delay: residual ? '—' : num(s.delayContribution, 0),
      level: num(s.meanLevel, 3),
    };
  });
  return { note: null, rows, footer: `Ковариации оценены по ${vd.R} репликациям.` };
}

/* ── два источника неопределённости ── */

export interface TermRow {
  paramId: string;
  label: string;
  elasticity: string;
  relSe: string;
  contribution: string;
}

export interface OmittedView {
  header: string;
  items: Array<{ paramId: string; text: string }>;
}

export interface UncertaintyView {
  verdict: string;
  terms: TermRow[];
  /** null = отсекать было нечего; иначе ±X — НИЖНЯЯ ГРАНИЦА, и это сказано */
  omitted: OmittedView | null;
  /** ревью 9038832: числа без годной неточности (вилка не вокруг числа / «на замере» без точности) — списком, не только в строке */
  gaps: OmittedView | null;
}

export function uncertaintyView(u: UncertaintySplit): UncertaintyView {
  const measured = u.terms.filter((t) => Number.isFinite(t.contribution));
  return {
    verdict: uncertaintyVerdict(u),
    terms: measured.map((t) => ({
      paramId: t.paramId,
      label: t.label,
      elasticity: num(t.elasticity),
      relSe: pct(t.relSe, 1) + (t.basis?.kind === 'range' ? ' (вилка)' : ''),
      contribution: pct(t.contribution, 1),
    })),
    omitted: u.omitted.length === 0 ? null : {
      header: `⚠ Неточность известна, но в сумму НЕ вошли (${u.omitted.length}):`,
      items: u.omitted.map((o) => ({
        paramId: o.paramId,
        text: `${o.label} — ${o.basis?.kind === 'range' ? `по вилке ${num(o.basis.lo)}…${num(o.basis.hi)}` : 'SE замера'} ${pct(o.relSe, 1)}; ${o.reason}`,
      })),
    },
    gaps: u.shifted.length + u.unsized.length === 0 ? null : {
      header: `⚠ Неточность не посчитана — в сумму НЕ вошли (${u.shifted.length + u.unsized.length}):`,
      items: [
        ...u.shifted.map((x) => ({ paramId: x.paramId, text: `${x.label} — ${shiftedText(x)}: вилка не вокруг числа, это сдвиг, а не разброс` })),
        ...u.unsized.map((x) => ({ paramId: x.paramId, text: `${x.label} — на замере, но точность неизвестна: задай вилку вокруг числа` })),
      ],
    },
  };
}

/** Хвост панели: метрика итога. Отчёта нет — «—», а не выдуманный ноль. */
export function metricFooter(rep: TornadoReport | null): string {
  return `Метрика итога: ${fmtMetric(rep?.baseMean ?? NaN, 3)}.`;
}
