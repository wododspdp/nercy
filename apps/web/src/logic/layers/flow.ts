/**
 * The "Flow" layer: station utilization from the run.
 *
 * Node zone:
 *  - no run (`stations === null`) → `none`;
 *  - the node is not a station (SRC, SINK, DLQ, fork, join barrier, transit) → `none`;
 *  - the station is not in the run → `none`;
 *  - ρ ≥ `config.flow.rhoRed` OR the node is the run's bottleneck WITH A QUEUE → `red`
 *    (the bottleneck is red even at a low ρ: it was named by the run, not by a threshold;
 *    but without a queue there is no "bottleneck" — with zero delays
 *    `compareBottleneck` names the first station, and a healthy system would turn red);
 *  - ρ ≥ `config.flow.rhoWarn` → `warn`;
 *  - otherwise `ok`.
 */
import type { LayerDef, LayerFigure, LayerInput, StationMetrics, Zone } from './types.js';

/** Metrics of station `id`, if it is a station of the network and is present in the run. */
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
    // ρ of a shared pool is undefined (NaN) — it does not take part in the maximum (it used to print "NaN% (RP)")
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
