/**
 * Режим «Все слои»: ключевой узел — тот, где красных слоёв не меньше порога.
 *
 * Порог = min(config.keyNodeMinRed, число включённых АКТИВНЫХ слоёв): при двух
 * включённых слоях требовать три красных значит, что ключевых не бывает никогда.
 * `soon`-слои не считаются ни в пороге, ни в красных (их зона всегда `none`).
 */
import type { LayerId, LayerInput, LayersConfig } from './types.js';
import { layerById } from './registry.js';

/**
 * Эффективный порог. При 0 включённых активных слоях → 0, что означает
 * «ключевых узлов нет» (см. `keyNodes`); иначе значение ≥ 1, даже если в
 * конфиге keyNodeMinRed < 1 (иначе ключевым стал бы каждый узел).
 */
export function effectiveKeyThreshold(config: LayersConfig, enabledActiveCount: number): number {
  if (enabledActiveCount <= 0) return 0;
  return Math.max(1, Math.min(config.keyNodeMinRed, enabledActiveCount));
}

/**
 * Слои, которые СЧИТАЮТСЯ: включённые, активные, без повторов и с данными. Слой без
 * данных (`hasData` → false) нейтрален — ни в пороге, ни в красных (решение владельца
 * 29.09: выключение «Систем» по умолчанию прятало этот баг, а не чинило).
 */
export function countedLayers(input: LayerInput, enabled: LayerId[]): LayerId[] {
  return [...new Set(enabled)].filter((id) => {
    const l = layerById(id);
    return l?.status === 'active' && (l.hasData === undefined || l.hasData(input));
  });
}

/** Слои (из включённых активных), в которых узел `targetId` в красной зоне. */
export function redLayersAt(input: LayerInput, enabled: LayerId[], targetId: string): LayerId[] {
  return countedLayers(input, enabled).filter((id) => layerById(id)!.zone(input, targetId) === 'red');
}

/**
 * Порог узла (ревью слоя «Люди», HIGH): считаются слои, ПРИМЕНИМЫЕ к узлу — зона не `none`.
 * Слой с данными, но не про этот узел («Люди» на станции со своими приборами), порог узла
 * не поднимает: иначе станция вне пула не могла стать ключевой. Узел, к которому применим
 * лишь один слой из нескольких, ключевым не считается — ключевой узел = схождение слоёв.
 */
export function keyThresholdAt(input: LayerInput, enabled: LayerId[], targetId: string): number {
  const counted = countedLayers(input, enabled);
  const here = counted.filter((id) => layerById(id)!.zone(input, targetId) !== 'none').length;
  if (here < Math.min(2, counted.length)) return 0;
  return effectiveKeyThreshold(input.config, here);
}

/** Id узлов, у которых красных слоёв ≥ порога узла. */
export function keyNodes(input: LayerInput, enabled: LayerId[], nodeIds: string[]): string[] {
  return nodeIds.filter((id) => {
    const t = keyThresholdAt(input, enabled, id);
    return t > 0 && redLayersAt(input, enabled, id).length >= t;
  });
}
