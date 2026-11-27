/**
 * П1 шаг 1.6: метки сквозь цепочку «вариант → подгонка → оптимизация → отчёт».
 *
 * Шаг цепочки меняет числа сети. Раньше метка такого числа тихо теряла смысл: источники («эксперт», «MES») относились
 * к прежнему числу и снимались (`originOf` видит `at` ≠ числу), а то, КТО поменял число, не было записано нигде —
 * в отчёте «условно» без единого слова. Доля перехода, перенормированная вслед за подогнанной соседкой, менялась молча.
 *
 * Здесь одно правило на все шаги: число, которое шаг изменил, получает запись следа `trail` — шаг, было → стало, что
 * сделано и КАКОЙ была метка до шага (`was`: вид, источники, вилка, «решено»). Метка после шага — честная для нового
 * числа: «замер» → «условно» (новое число не замерено), «не задано» → «условно» (число поставил шаг), «решено» снято
 * (решали о прежнем числе), источники прежнего числа — в `was`, не в уверенности. `at` = новое число: следующая
 * правка руками снова видна как правка. Числа, которые шаг не тронул, не меняются ни в чём.
 *
 * Метки не входят в хэш сети (`hashNetwork` их вырезает) — результаты прогонов от следа не меняются.
 */
import type { SandboxNet } from './sandbox.js';
import { TAG_LABEL, markedNumber, paramValue, sameMarkedNumber, setMark, type ParamMark, type ParamTag } from './param-marks.js';
import { markablePaths } from './assumptions.js';
import type { SourceTag } from './vars/types.js';

export type TrailStepKind = 'variant' | 'calibration' | 'lever';
export const TRAIL_STEP_LABEL: Record<TrailStepKind, string> = { variant: 'вариант', calibration: 'подгонка', lever: 'оптимизация' };

/** Метка числа до шага — без следа (след хранится один раз, в самой метке). */
export interface TrailWas {
  tag: ParamTag | null;
  source?: string;
  sources?: SourceTag[];
  lo?: number;
  hi?: number;
  decided?: true;
}

export interface TrailEntry {
  step: TrailStepKind;
  /** что сделано словами: «рычаг hire», «подогнано к leadP50=5», «перенормировано вслед за QC.to.MAKE» */
  note: string;
  /** число до шага; null — числа не было (путь появился) */
  from: number | null;
  to: number;
  was: TrailWas;
}

/** Предел длины следа: дольше — старые записи схлопываются (цепочка из сотни правок — не отчёт, а журнал). */
export const TRAIL_MAX = 20;

function wasOf(m: ParamMark | undefined): TrailWas {
  if (m === undefined) return { tag: null };
  return {
    tag: m.tag,
    ...(m.source !== undefined ? { source: m.source } : {}),
    ...(m.sources !== undefined && m.sources.length > 0 ? { sources: m.sources } : {}),
    ...(m.lo !== undefined ? { lo: m.lo } : {}),
    ...(m.hi !== undefined ? { hi: m.hi } : {}),
    ...(m.decided === true ? { decided: true as const } : {}),
  };
}

/** Пути, числа которых могли измениться: все метки и все числа, которые модель читает, — до и после. */
function candidatePaths(before: SandboxNet, after: SandboxNet): string[] {
  // Б-25: при профиле прихода поле λ движок не читает (в `markablePaths` его нет), но метка λ — о масштабе профиля
  // (`markedNumber` — средняя профиля). Правка профиля шагом у λ без метки следа не оставляла — теперь λ в кандидатах
  const lambda = before.source.profile !== undefined || after.source.profile !== undefined ? ['source.lambda'] : [];
  // Б-26: найм — изменение состава, своего числа у человека без ставки нет. Число у нанятого всё же есть — скорости
  // по шагам (`person.<id>.skill.<шаг>`, копия образца): след на них и показывает в отчёте, что шаг добавил человека
  const had = new Set((before.resources ?? []).map((r) => r.id));
  const hired = (after.resources ?? []).filter((r) => !had.has(r.id)).flatMap((r) => Object.keys(r.skills).map((s) => `person.${r.id}.skill.${s}`));
  return [...new Set([...Object.keys(before.params ?? {}), ...Object.keys(after.params ?? {}), ...markablePaths(before), ...markablePaths(after), ...lambda, ...hired])].sort();
}

/**
 * Перенести метки через шаг: `after` — сеть после шага (метки в ней — как были до шага, шаг их не правил).
 * `noteOf(path)` — что шаг сделал с этим числом (по умолчанию `note`).
 */
export function carryMarks(before: SandboxNet, after: SandboxNet, step: TrailStepKind, note: string, noteOf?: (path: string) => string | undefined, copiedFrom?: (path: string) => string | undefined): SandboxNet {
  let out = after;
  for (const p of candidatePaths(before, after)) {
    const a = markedNumber(before, p);
    const b = markedNumber(after, p);
    if (b === undefined || !Number.isFinite(b)) continue; // числа после шага нет — метку некуда относить (pruneMarks решает отдельно)
    // ревью П1.6 (MED-4): допуск устаревания (1e-3) здесь не годится — пять шагов по ×1.0009 молча стирали метку
    // (каждый «тот же», а сумма — устарела); след пишет ЛЮБУЮ правку шага, кроме шума float
    if (a !== undefined && (a === b || (sameMarkedNumber(p, a, b) && Math.abs(a - b) <= 1e-9 * Math.max(Math.abs(a), Math.abs(b), 1)))) continue;
    const src = a === undefined ? copiedFrom?.(p) : undefined;
    const prev = out.params?.[p] ?? (src !== undefined ? before.params?.[src] : undefined);
    // ревью П1.6 (MED-3): в следе — число в тех же единицах, что значение метки (поле λ, а не средняя профиля);
    // устаревание (`at`) по-прежнему сверяется с действующим числом (`markedNumber`)
    const fa = a === undefined ? undefined : paramValue(before, p) ?? a;
    const entry: TrailEntry = { step, note: noteOf?.(p) ?? (src !== undefined ? `${note}; число скопировано с «${src}»` : note), from: fa === undefined ? null : fa, to: paramValue(after, p) ?? b, was: wasOf(prev) };
    const trail = [...(out.params?.[p]?.trail ?? []), entry];
    const tag: ParamTag = prev === undefined || prev.tag === 'measured' || prev.tag === 'gap' ? 'assumed' : prev.tag;
    const next: ParamMark = {
      tag,
      ...(prev?.lo !== undefined ? { lo: prev.lo } : {}),
      ...(prev?.hi !== undefined ? { hi: prev.hi } : {}),
      at: b,
      trail: trail.length > TRAIL_MAX ? trail.slice(trail.length - TRAIL_MAX) : trail,
    };
    // вилка, которую новое число покинуло, — уже не вилка этого числа: держим, но не молча — `setMark` проверит края
    out = setMark(out, p, next);
  }
  return out;
}

/** Строка следа словами (для отчёта и подсказок). */
export function trailLine(e: TrailEntry): string {
  const n = (x: number | null) => (x === null ? '—' : String(+x.toPrecision(6)));
  const was = e.was.tag === null ? 'без метки' : `была «${TAG_LABEL[e.was.tag]}»${(e.was.sources ?? []).length > 0 ? ` (${e.was.sources!.map((s) => s.kind + (s.note !== undefined ? `: ${s.note}` : '')).join('; ')})` : ''}${e.was.decided === true ? ', решено' : ''}`;
  return `${TRAIL_STEP_LABEL[e.step]}: ${n(e.from)} → ${n(e.to)} — ${e.note}; ${was}`;
}
