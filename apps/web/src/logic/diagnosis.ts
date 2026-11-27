import type { RunSummary, StationView } from './summary.js';

/** Таксономия причин (диагноз-до-правки). */
export type Cause = 'rho_high' | 'arrival_cv' | 'service_cv' | 'buffer_blocking' | 'wrong_split';

export const CAUSES: { id: Cause; label: string }[] = [
  { id: 'rho_high', label: 'Утилизация выше порога (ρ→1)' },
  { id: 'arrival_cv', label: 'Вариабельность прихода (CV)' },
  { id: 'service_cv', label: 'Вариабельность обслуживания (CV)' },
  { id: 'buffer_blocking', label: 'Блокировка буфером' },
  { id: 'wrong_split', label: 'Ошибочный сплит' },
];

export interface Diagnosis {
  nodeId: string;
  cause: Cause;
}

/** Истина движка: узел с макс. вкладом в задержку. */
export function trueBottleneck(summary: RunSummary): string | null {
  return summary.bottleneck;
}

/**
 * Минимум задачи, который нужен эвристике. `source`/`demand`/`out` необязательны
 * ради рукописных сцен в тестах: без них соответствующая причина просто не выводится.
 */
export interface CauseTask {
  stations: { id: string; serviceCv: number; out?: { to: string; prob: number; retry?: unknown }[]; buffer?: unknown }[];
  demand?: { cv: number };
}

/** Порог «вариабельность высокая» — тот же, что был у сервисного CV. */
const HIGH_CV = 1.5;
/** Сплит «ошибочный»: горлышко перегружено, а соседняя ветвь того же сплита простаивает. */
const SPLIT_HOT_RHO = 0.85;
const SPLIT_GAP_RHO = 0.4;

/**
 * Истинная причина по метрикам узла-горлышка (эвристика движка):
 * блокировка > высокая вариабельность (прихода или обслуживания, что больше) >
 * перекошенный сплит > высокий ρ.
 *
 * 🔴 Проверка 17.09: эвристика умела только три причины из пяти, а кнопок было
 * пять. «Вариабельность прихода» и «Ошибочный сплит» не могли быть засчитаны
 * НИКОГДА — даже на сгенерированной задаче с cv прихода 3 или со сплитом 90/10.
 * В курированном банке ни того, ни другого нет (cv прихода везде 1, самый
 * перекошенный сплит — 0.72 против 0.48), и замок `diagnosis.test.ts` держит,
 * что вердикты банка от этой правки не изменились.
 */
export function inferCause(station: StationView, task: CauseTask, all: readonly StationView[] = []): Cause {
  if (station.blockedShare > 0.05) return 'buffer_blocking';
  const cfg = task.stations.find((s) => s.id === station.id);
  const cs = cfg?.serviceCv ?? 0;
  /*
   * CV прихода берётся одинаковым на всех узлах — ТА ЖЕ модель, что у солвера
   * (`estimateConfig`: «SCV входа одинаков по узлам»). Первая версия видела его
   * только у узла при источнике, и это было физически неверно: слабо загруженная
   * станция почти не сглаживает поток (cd² = ρ²cs² + (1−ρ²)ca²), и рваный приход
   * доезжает до горлышка ниже по течению.
   */
  const ca = task.demand?.cv ?? 0;
  if (ca >= HIGH_CV && ca > cs) return 'arrival_cv';
  if (cs >= HIGH_CV) return 'service_cv';
  if (station.rho >= SPLIT_HOT_RHO && idleSibling(station, task, all)) return 'wrong_split';
  return 'rho_high';
}

/** Есть ли у горлышка соседняя ветвь того же сплита, которая простаивает (ρ соседей из `all`). */
function idleSibling(station: StationView, task: CauseTask, all: readonly StationView[]): boolean {
  for (const parent of task.stations) {
    const branches = (parent.out ?? []).filter((e) => e.retry === undefined && e.to !== parent.id);
    if (branches.length < 2 || !branches.some((e) => e.to === station.id)) continue;
    for (const e of branches) {
      if (e.to === station.id) continue;
      const r = all.find((x) => x.id === e.to)?.rho;
      if (r !== undefined && r <= station.rho - SPLIT_GAP_RHO) return true;
    }
  }
  return false;
}

export interface DiagnosisGrade {
  nodeCorrect: boolean;
  causeCorrect: boolean;
  /** диагноз верен = узел И причина совпали */
  correct: boolean;
  trueNode: string | null;
  trueCause: Cause | null;
  /**
   * При блокировке — станция, чей конечный буфер держит горлышко. Засчитывается
   * наравне с `trueNode`: см. `blockingBufferOf`.
   */
  blockingBuffer?: string;
}

/**
 * 🔴 Проверка 17.09: в буферных задачах «узкое место» по вкладу в задержку — это
 * узел ПЕРЕД буфером (он стоит заблокированный: t1-buffer-ward → TRIAGE,
 * t2-buffer-sizing → S1), а рычаг задачи — буфер СЛЕДУЮЩЕЙ станции (WARD, S2).
 * Ученик, указавший «WARD + блокировка», понимал задачу верно и получал «неверно».
 * Теперь засчитываются оба узла пары «заблокированный → держащий буфер», и экран
 * называет эту пару словами.
 */
function blockingBufferOf(nodeId: string, task: CauseTask): string | undefined {
  const st = task.stations.find((s) => s.id === nodeId);
  for (const e of st?.out ?? []) {
    if (e.retry !== undefined) continue;
    if (task.stations.find((s) => s.id === e.to)?.buffer !== undefined) return e.to;
  }
  return undefined;
}

export function causeLabel(c: Cause | null): string {
  return CAUSES.find((x) => x.id === c)?.label ?? '—';
}

/** Истина диагноза словами: узел (и держащий его буфер) + причина по-русски, не id. */
export function diagnosisTruth(g: DiagnosisGrade): string {
  const node = g.blockingBuffer !== undefined
    ? `узел ${g.trueNode} стоит заблокированным буфером ${g.blockingBuffer} (засчитывается любой из двух)`
    : `узел ${g.trueNode}`;
  return `${node}, причина «${causeLabel(g.trueCause)}»`;
}

export function gradeDiagnosis(
  d: Diagnosis,
  summary: RunSummary,
  task: CauseTask,
): DiagnosisGrade {
  const trueNode = trueBottleneck(summary);
  const st = summary.stations.find((s) => s.id === trueNode);
  const trueCause = st ? inferCause(st, task, summary.stations) : null;
  const blockingBuffer = trueCause === 'buffer_blocking' && trueNode !== null ? blockingBufferOf(trueNode, task) : undefined;
  const nodeCorrect = d.nodeId === trueNode || (blockingBuffer !== undefined && d.nodeId === blockingBuffer);
  const causeCorrect = d.cause === trueCause;
  return {
    nodeCorrect, causeCorrect, correct: nodeCorrect && causeCorrect, trueNode, trueCause,
    ...(blockingBuffer !== undefined ? { blockingBuffer } : {}),
  };
}
