/**
 * UX-аудит 06.11: сравнение вариантов заканчивалось таблицей (30.8201 / −23.0388) и строкой «порог поднят поправкой
 * на 1 сравнение (критический множитель 2.78·SE)» — фаундер не мог пересказать результат. Здесь — вывод одной
 * фразой на вариант: было → стало, во сколько раз, словами вердикта. Вердикт — тот же, что в таблице (статистика
 * не меняется), числа — из отчёта сравнения.
 */
export interface CompareRow { id: string; label: string; mean: number; verdict: string; replicationsNeeded?: number | null }

const num = (x: number): string =>
  x.toLocaleString('ru-RU', { maximumFractionDigits: Math.abs(x) >= 100 ? 0 : 1, minimumFractionDigits: 0 });

export function compareHeadline(
  rows: readonly CompareRow[],
  baselineId: string,
  metric: { label: string; lowerIsBetter: boolean; format?: (x: number) => string },
): Array<{ id: string; tone: 'good' | 'bad' | 'neutral'; text: string }> {
  const base = rows.find((r) => r.id === baselineId);
  if (base === undefined || !Number.isFinite(base.mean)) return [];
  // Д2: деньги — деньгами («$41 041 → $52 300»), разница — «на $11 259»; «в N раз» у прибыли не считается
  const n = metric.format ?? num;
  return rows.filter((r) => r.id !== baselineId).map((r) => {
    if (!Number.isFinite(r.mean)) return { id: r.id, tone: 'neutral' as const, text: `${r.label}: ${metric.label} не измерено` };
    const was = `${n(base.mean)} → ${n(r.mean)}`;
    if (r.verdict === 'better' || r.verdict === 'worse') {
      const good = r.verdict === 'better';
      const ratio = metric.format === undefined && base.mean > 0 && r.mean > 0 ? (r.mean > base.mean ? r.mean / base.mean : base.mean / r.mean) : NaN;
      const dir = r.mean < base.mean ? 'меньше' : 'больше';
      const times = Number.isFinite(ratio) && ratio >= 1.1 ? `в ${n(ratio)} раза ${dir}` : `${dir} на ${n(Math.abs(r.mean - base.mean))}`;
      return { id: r.id, tone: good ? 'good' as const : 'bad' as const, text: `${r.label} ${good ? 'лучше' : 'хуже'}: ${metric.label} ${was} (${times})` };
    }
    const need = typeof r.replicationsNeeded === 'number' && Number.isFinite(r.replicationsNeeded) ? ` — чтобы различить, нужно ≈${r.replicationsNeeded} повторов` : '';
    return { id: r.id, tone: 'neutral' as const, text: `${r.label}: разница не видна на этой точности (${was})${need}` };
  });
}
