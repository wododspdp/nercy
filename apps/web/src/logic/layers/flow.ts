/**
 * Слой «Поток» (этап 3): загрузка станций по прогону.
 *
 * Зона узла:
 *  - прогона нет (`stations === null`) → `none`;
 *  - узел не станция (SRC, SINK, DLQ, развилка, барьер, дорога) → `none`;
 *  - станции нет в прогоне → `none`;
 *  - ρ ≥ `config.flow.rhoRed` ИЛИ узел — узкое место прогона С ОЧЕРЕДЬЮ → `red`
 *    (узкое место красное даже при низком ρ: его назначил прогон, а не порог;
 *    но без очереди «узкого места» нет — ревью Ф-П2: при нулевых задержках
 *    `compareBottleneck` называет первую станцию, и здоровая система краснела);
 *  - ρ ≥ `config.flow.rhoWarn` → `warn`;
 *  - иначе `ok`.
 */
import type { LayerDef, LayerFigure, LayerInput, StationMetrics, Zone } from './types.js';

/** Метрики станции `id`, если это станция сети и она есть в прогоне. */
export function flowStation(input: LayerInput, id: string): StationMetrics | null {
  if (input.stations === null) return null;
  if (!input.net.stations.some((s) => s.id === id)) return null;
  return input.stations.find((m) => m.id === id) ?? null;
}

export function flowZone(input: LayerInput, id: string): Zone {
  const m = flowStation(input, id);
  if (m === null) return 'none';
  const { rhoRed, rhoWarn } = input.config.flow;
  if (m.rho >= rhoRed || (id === input.bottleneckId && m.lq > 0)) return 'red';
  if (m.rho >= rhoWarn) return 'warn';
  return 'ok';
}

const pct = (x: number): string => `${Math.round(x * 100)}%`;

export function flowSummary(input: LayerInput): LayerFigure[] {
  if (input.stations === null) return [{ label: 'Поток', value: 'нет прогона' }];
  const stationIds = input.net.stations.map((s) => s.id);
  let max: StationMetrics | null = null;
  for (const id of stationIds) {
    const m = flowStation(input, id);
    // ρ общего пула не определена (NaN) — в максимум не идёт (было «NaN% (RP)», CDP 06.11)
    if (m !== null && Number.isFinite(m.rho) && (max === null || m.rho > max.rho)) max = m;
  }
  const anyPool = stationIds.some((id) => { const m = flowStation(input, id); return m !== null && !Number.isFinite(m.rho); });
  const red = stationIds.filter((id) => flowZone(input, id) === 'red').length;
  return [
    { label: 'Макс. загрузка ρ', value: max !== null ? `${pct(max.rho)} (${max.id})` : anyPool ? 'общий пул → Люди' : '—' },
    { label: 'Узкое место', value: input.bottleneckId ?? '—' },
    { label: 'В красной зоне', value: String(red) },
  ];
}

export const flowLayer: LayerDef = {
  id: 'flow',
  name: 'Поток',
  color: 'var(--layer-flow, #2f6fdf)',
  stages: [3],
  status: 'active',
  targets: ['node'],
  summary: flowSummary,
  zone: flowZone,
};
