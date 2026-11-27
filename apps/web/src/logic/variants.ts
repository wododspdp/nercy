/**
 * И7 — ВАРИАНТЫ «как есть / как может быть» (владелец 06.11: «создать альтернативы —
 * как есть и как может быть, несколько вариантов, переключая сравнить неправильный и
 * правильный процесс или несколько решений, чтобы сверить риски»).
 *
 * Здесь — только отличия варианта от «как есть»: что на холсте пометить «Δ». Сравнение
 * рисков считает существующий `ScenarioCompare` (поправка на множественность, «различить
 * нельзя» — ответ), не эта функция.
 */
import type { SandboxNet, SandboxStation } from './sandbox.js';

export type NodeDiff = 'new' | 'changed';

/** Физика станции без косметики (подпись и ключи рёбер не меняют процесс). */
function physics(st: SandboxStation): string {
  const { label: _l, ...rest } = st;
  return JSON.stringify({ ...rest, out: rest.out.map(({ key: _k, ...e }) => e) });
}

/** Чем станции варианта отличаются от «как есть»: новая или изменённая. Удалённые — в `removed`. */
export function diffVariant(base: SandboxNet, cur: SandboxNet): { nodes: Record<string, NodeDiff>; removed: string[]; source: boolean } {
  const b = new Map(base.stations.map((s) => [s.id, physics(s)]));
  const nodes: Record<string, NodeDiff> = {};
  for (const s of cur.stations) {
    const was = b.get(s.id);
    if (was === undefined) nodes[s.id] = 'new';
    else if (was !== physics(s)) nodes[s.id] = 'changed';
  }
  const curIds = new Set(cur.stations.map((s) => s.id));
  const removed = base.stations.map((s) => s.id).filter((id) => !curIds.has(id));
  const source = JSON.stringify(base.source) !== JSON.stringify(cur.source)
    || JSON.stringify(base.resources ?? []) !== JSON.stringify(cur.resources ?? []);
  return { nodes, removed, source };
}
