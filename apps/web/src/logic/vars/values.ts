/**
 * ЗНАЧЕНИЯ ПЕРЕМЕННЫХ: точечное значение, уверенность из источников, расхождение
 * источников, ряды снимков по датам. Чистые функции, входы не мутируются.
 */
import type { Confidence, Snapshot, SourceTag, VarValue } from './types';

/**
 * Точечное значение: число → оно; три точки → typical; ряд → значение с самой
 * поздней датой (при равных датах — последнее в массиве). Пустой ряд → NaN.
 */
export function pointValue(v: VarValue): number {
  switch (v.kind) {
    case 'number':
      return v.value;
    case 'range':
      return v.range.typical;
    case 'series': {
      let best: Snapshot | null = null;
      for (const p of v.points) if (best === null || p.date >= best.date) best = p;
      return best === null ? NaN : best.value;
    }
  }
}

/**
 * Уверенность:
 *   decided=true                          → 'decided' (ставит человек);
 *   хоть один источник вида 'log'         → 'confirmed' (лог — объективный замер);
 *   ≥2 РАЗНЫХ источника                   → 'confirmed';
 *   иначе (0 или 1 источник)              → 'draft'.
 * «Разные» = разный ВИД (kind). Два интервью — всё ещё один вид источника
 * (слова людей), подтверждением это не считается: иначе одно и то же мнение,
 * записанное дважды, поднимало бы уверенность. Б4: и два вида от одной роли —
 * один человек, не подтверждение.
 */
export function confidenceOf(sources: SourceTag[], decided?: boolean): Confidence {
  if (decided) return 'decided';
  if (sources.some((s) => s.kind === 'log')) return 'confirmed';
  // Б4: два вида от ОДНОЙ роли — всё ещё один человек («диспетчер» сказал и сам же записал в таблицу); нужны
  // два источника разного вида, которые не названы одной и той же ролью (роль без регистра и крайних пробелов)
  // ревью 90383e1 (LOW-3): ё=е и пробелы внутри схлопнуты — «приёмщик» и «приемщик  » один человек
  const who = (s: SourceTag): string | null => { const r = s.role?.trim().toLowerCase().replace(/ё/g, 'е').replace(/\s+/g, ' '); return r ? r : null; };
  for (let i = 0; i < sources.length; i++) {
    for (let j = i + 1; j < sources.length; j++) {
      const a = sources[i]!; const b = sources[j]!;
      if (a.kind === b.kind) continue;
      const ra = who(a); const rb = who(b);
      if (ra !== null && ra === rb) continue;
      return 'confirmed';
    }
  }
  return 'draft';
}

export interface Disagreement {
  disagree: boolean;
  /** относительный разброс (max−min)/max(|max|,|min|); 0, если сравнивать нечего */
  spread: number;
  min: number;
  max: number;
}

/**
 * Маркер расхождения источников. Правило: берутся точечные значения (pointValue)
 * всех записей, отбрасываются не-конечные; разброс = (max−min)/max(|max|,|min|).
 * Расхождение — если разброс СТРОГО больше threshold (доля, например 0.2 = 20%).
 * Меньше двух конечных значений или все нули → расхождения нет (spread 0).
 * Смысл величин не трактуется — только числа.
 */
export function sourcesDisagree(
  values: Array<{ source: SourceTag; value: VarValue }>,
  threshold: number,
): Disagreement {
  const xs = values.map((v) => pointValue(v.value)).filter(Number.isFinite);
  if (xs.length < 2) return { disagree: false, spread: 0, min: xs[0] ?? NaN, max: xs[0] ?? NaN };
  const min = Math.min(...xs);
  const max = Math.max(...xs);
  const denom = Math.max(Math.abs(max), Math.abs(min));
  const spread = denom === 0 ? 0 : (max - min) / denom;
  return { disagree: spread > threshold, spread, min, max };
}

/** Новый ряд с добавленным снимком: упорядочен по дате, та же дата — замена. */
export function addSnapshot(series: Snapshot[], snap: Snapshot): Snapshot[] {
  const out = series.filter((p) => p.date !== snap.date);
  out.push({ ...snap });
  out.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  return out;
}

/**
 * Значение ряда на дату: последний снимок с датой ≤ date (значение действует до
 * следующего снимка). Раньше первого снимка → undefined. Даты ISO yyyy-mm-dd
 * сравниваются как строки.
 */
export function valueAt(series: Snapshot[], date: string): number | undefined {
  let best: Snapshot | undefined;
  for (const p of series) if (p.date <= date && (best === undefined || p.date >= best.date)) best = p;
  return best?.value;
}
