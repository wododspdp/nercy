/**
 * Ф42 — как показывать интервал, чтобы его нельзя было прочитать неправильно.
 *
 * Чистая логика без React: степень широты интервала и геометрия его отрисовки
 * считаются здесь и здесь же тестируются.
 *
 * Правило фазы: **широкий интервал обязан выглядеть тревожно, а не аккуратно.**
 * Поэтому степень широты — не украшение, а канал информации, и она кодируется
 * ДВУМЯ независимыми каналами (подпись + геометрия), а не цветом (WCAG 1.4.1).
 */

/** Степень широты — по отношению ширины интервала к самой оценке. */
export type IntervalGrade = 'narrow' | 'moderate' | 'wide' | 'wider-than-estimate' | 'unbounded';

export interface GradeInfo {
  grade: IntervalGrade;
  /** (hi−lo)/|value|. Infinity, если оценка нулевая или граница бесконечна. */
  relative: number;
  /** Подпись — второй канал помимо геометрии. */
  label: string;
  /** Значок — третий канал; для спокойных степеней его нет. */
  icon: string;
}

/**
 * Пороги выбраны так, чтобы «широкий» начинался там, где интервал перестаёт
 * позволять принять решение: при ширине больше половины оценки верхняя и нижняя
 * границы отличаются в полтора раза и более, и рекомендация на одной границе
 * может не совпадать с рекомендацией на другой (это ровно то, что Ф41 проверяет
 * прогонами по сценариям).
 */
export function gradeInterval(value: number, lo: number, hi: number): GradeInfo {
  if (!Number.isFinite(lo) || !Number.isFinite(hi) || !Number.isFinite(value) || value === 0) {
    return { grade: 'unbounded', relative: Infinity, label: 'интервал не ограничен', icon: '⚠' };
  }
  const relative = (hi - lo) / Math.abs(value);
  if (relative > 1) {
    return { grade: 'wider-than-estimate', relative, label: 'интервал шире самой оценки', icon: '⛔' };
  }
  if (relative > 0.5) {
    return { grade: 'wide', relative, label: 'широкий интервал', icon: '⚠' };
  }
  if (relative > 0.2) return { grade: 'moderate', relative, label: 'умеренный интервал', icon: '' };
  return { grade: 'narrow', relative, label: 'узкий интервал', icon: '' };
}

/** Домен оси. Пустой домен схлопнут не будет: иначе делить не на что. */
export interface Domain { min: number; max: number }

/**
 * Полуширина относительной шкалы: ось идёт от −50% до +50% от оценки.
 *
 * Абсолютная шкала здесь была ошибкой первого захода: у λ, τ, cv и W разные
 * единицы и разные порядки, поэтому длина уса в абсолютных координатах ничего
 * не сообщала — сравнить строки между собой было нельзя, а без сравнения
 * картинка не давала ничего сверх текста. На относительной шкале длина уса
 * означает одно и то же в каждой строке: «на сколько процентов гуляет оценка».
 */
export const REL_SPAN = 0.5;

export interface RelWhisker {
  /** Отклонение границы от оценки в долях оценки; знак сохранён. */
  loRel: number;
  hiRel: number;
  /** Позиция [0..1] на относительной оси после зажима. */
  loPos: number;
  hiPos: number;
  /** Граница вышла за шкалу — ус упирается в край, и это само по себе сигнал. */
  loClamped: boolean;
  hiClamped: boolean;
}

/** Раскладка уса на относительной шкале. Асимметрия интервала сохраняется. */
export function relWhisker(value: number, lo: number, hi: number): RelWhisker {
  const bad = !Number.isFinite(value) || value === 0;
  const rel = (b: number): number => {
    if (bad || !Number.isFinite(b)) return NaN;
    return (b - value) / Math.abs(value);
  };
  const loRel = rel(lo);
  const hiRel = rel(hi);
  const pos = (r: number, fallback: number): { p: number; clamped: boolean } => {
    if (!Number.isFinite(r)) return { p: fallback, clamped: true };
    const c = r < -REL_SPAN ? -REL_SPAN : r > REL_SPAN ? REL_SPAN : r;
    return { p: (c + REL_SPAN) / (2 * REL_SPAN), clamped: c !== r };
  };
  const l = pos(loRel, 0);
  const h = pos(hiRel, 1);
  return { loRel, hiRel, loPos: l.p, hiPos: h.p, loClamped: l.clamped, hiClamped: h.clamped };
}

/**
 * Домен для величины со знаком (Δприбыли).
 *
 * Обязателен ровно один инвариант: **ноль в кадре и не на самом краю** — за ним
 * выгода становится убытком, и «интервал дотягивается до нуля» должно читаться
 * геометрией, а не подписью.
 *
 * Симметричным домен НЕ делается. Первая редакция брала ±max по модулю, и на
 * типичном артефакте (все выгоды положительные) ровно половина кадра всегда
 * пустовала — замер геометрии показал планки в диапазоне x 124…188 при ширине
 * 210 и нуле на 105. Половина ширины впустую — это вдвое меньше разрешения там,
 * где варианты как раз и надо сравнивать между собой.
 */
export function signedDomain(values: Array<{ lo: number; hi: number }>): Domain {
  let lo = 0;
  let hi = 0;
  for (const v of values) {
    if (Number.isFinite(v.lo)) { lo = Math.min(lo, v.lo); hi = Math.max(hi, v.lo); }
    if (Number.isFinite(v.hi)) { lo = Math.min(lo, v.hi); hi = Math.max(hi, v.hi); }
  }
  const span = hi - lo;
  if (!(span > 0)) return { min: -1, max: 1 };
  // отступ с каждой стороны, чтобы ни ноль, ни крайняя засечка не липли к рамке
  const pad = span * 0.08;
  return { min: lo - pad, max: hi + pad };
}

/** Доля [0..1] позиции точки на домене. За пределы не выходит — иначе ус уедет из кадра. */
export function fraction(domain: Domain, v: number): number {
  const span = domain.max - domain.min;
  if (!(span > 0) || !Number.isFinite(v)) return 0;
  const f = (v - domain.min) / span;
  return f < 0 ? 0 : f > 1 ? 1 : f;
}

/** Пересекает ли интервал ноль — то есть меняется ли знак вывода на границах. */
export function crossesZero(lo: number, hi: number): boolean {
  return Number.isFinite(lo) && Number.isFinite(hi) && lo <= 0 && hi >= 0;
}
