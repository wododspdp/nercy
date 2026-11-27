/**
 * И6 — СВЯЗИ (владелец 06.11: «тема связей слабо раскрыта, важная составляющая, а она блёклая»).
 *
 * Связь несёт три вещи, которые раньше не было видно:
 *  - СКОЛЬКО идёт: поток по ребру = интенсивность выхода источника × доля ребра
 *    (выход станции — обслужено за окно наблюдения; у источника — λ);
 *  - КУДА упирается: зона ожидания получателя (та же, что у слоя «Поток»);
 *  - КАКАЯ доля: подпись «45% · 0,34/ч» (без единицы — «в ед. времени»).
 * Толщина — относительно самого толстого ребра сети. Числа — только из прогона и сети,
 * эта функция ничего не моделирует.
 */
import type { LayerInput, Zone } from './types.js';
import { flowStation, flowZone } from './flow.js';
import { SANDBOX_SRC, effectiveLambda } from '../sandbox.js';
import { perUnit } from '../plain-words.js';

export interface EdgeIn { id: string; source: string; target: string }

export interface EdgeLook {
  /** доля ребра у источника (0..1); null — ребро не из станции/источника (развилка, сборка) */
  share: number | null;
  /** поток по ребру в единицу времени модели; null — прогона нет или не из чего считать */
  rate: number | null;
  /** зона получателя (ожидание на его входе) */
  zone: Zone;
  /** толщина линии, px */
  width: number;
  label: string | undefined;
}

export const EDGE_W_MIN = 1.5;
export const EDGE_W_MAX = 7;

const pct = (x: number): string => `${Math.round(x * 100)}%`;
const num = (x: number): string => (Math.abs(x) >= 100 ? String(Math.round(x)) : String(Number(x.toPrecision(2)))).replace('.', ',');

/** Доля ребра source→target у станции (сумма, если рёбер к одной цели несколько). */
function shareOf(input: LayerInput, source: string, target: string): number | null {
  if (source === SANDBOX_SRC) return 1;
  const st = input.net.stations.find((s) => s.id === source);
  if (st === undefined) {
    const tr = (input.net.transits ?? []).find((t) => t.id === source);
    if (tr === undefined) return null;
    return tr.out.filter((e) => e.to === target).reduce((a, e) => a + e.prob, 0);
  }
  const p = st.out.filter((e) => e.to === target).reduce((a, e) => a + e.prob, 0);
  return p > 0 ? p : null;
}

/** Выход узла в единицу времени: у источника — λ, у станции — обслужено / окно. */
function outRate(input: LayerInput, source: string): number | null {
  if (source === SANDBOX_SRC) return input.stations === null ? null : input.net.source.lambda;
  const m = flowStation(input, source);
  if (m === null || input.window === null || input.window <= 0) return null;
  return m.served / input.window;
}

/**
 * Владелец 09.11: «потерял жирность потока — чем больше идёт по связи, тем жирнее». До прогона толщина была
 * у всех минимальной. Теперь до прогона — по схеме: поток входа × посещения шага (уравнения потока,
 * `effectiveLambda`) × доля ребра. Подпись с числом — только из прогона (оценку по схеме не выдаём за замер).
 */
function schemeRates(input: LayerInput): Record<string, number> | null {
  try { return effectiveLambda(input.net); } catch { return null; }
}

export function edgeLooks(input: LayerInput, edges: readonly EdgeIn[]): Record<string, EdgeLook> {
  const scheme = input.stations === null ? schemeRates(input) : null;
  const raw = edges.map((e) => {
    const share = shareOf(input, e.source, e.target);
    const r = outRate(input, e.source);
    const rate = share === null || r === null ? null : r * share;
    // до прогона — поток по схеме, только для толщины
    const est = rate !== null || share === null || scheme === null ? null
      : (e.source === SANDBOX_SRC ? input.net.source.lambda : scheme[e.source] ?? null);
    const weight = rate ?? (est === null ? null : est * share!);
    const isStation = input.net.stations.some((s) => s.id === e.target);
    return { e, share, rate, weight, zone: isStation ? flowZone(input, e.target) : ('none' as Zone) };
  });
  const max = Math.max(0, ...raw.map((x) => x.weight ?? 0));
  const out: Record<string, EdgeLook> = {};
  for (const x of raw) {
    const width = x.weight === null || !Number.isFinite(x.weight) || max <= 0 ? EDGE_W_MIN : EDGE_W_MIN + (EDGE_W_MAX - EDGE_W_MIN) * (x.weight / max);
    const parts: string[] = [];
    if (x.share !== null && x.share < 1) parts.push(pct(x.share));
    if (x.rate !== null) parts.push(`${num(x.rate)}${perUnit(input.net.costs?.unitsPerWeek)}`);
    out[x.e.id] = { share: x.share, rate: x.rate, zone: x.zone, width: Math.round(width * 10) / 10, label: parts.length > 0 ? parts.join(' · ') : undefined };
  }
  return out;
}
