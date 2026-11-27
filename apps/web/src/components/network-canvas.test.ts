import { describe, it, expect } from 'vitest';
import type { NodeChange } from '@xyflow/react';
import { filterNodeChanges } from './NetworkCanvas.js';

/**
 * A regression of the shared canvas: before the refactoring `GraphCanvas` did not pass
 * `onNodesChange`, and React Flow ignored changes. The shared canvas started
 * applying them — and Backspace began to ERASE a station from the task canvas together with
 * the only servers/buffer steppers.
 *
 * Proof (browser, trusted events): after the refactoring ["SRC","BAR","OUT"] →
 * ["SRC","OUT"]; before the refactoring the composition did not change.
 */
describe('Холст: структуру сети клавиатурой не изменить', () => {
  it('удаление узла с холста отбрасывается', () => {
    const changes: NodeChange[] = [{ type: 'remove', id: 'BAR' }];
    expect(filterNodeChanges(changes)).toHaveLength(0);
  });

  it('добавление и подмена узлов — тоже мимо холста', () => {
    const changes = [
      { type: 'add', item: { id: 'X', position: { x: 0, y: 0 }, data: {} } },
      { type: 'replace', id: 'BAR', item: { id: 'BAR', position: { x: 0, y: 0 }, data: {} } },
    ] as unknown as NodeChange[];
    expect(filterNodeChanges(changes)).toHaveLength(0);
  });

  it('перетаскивание и выделение проходят — иначе сломается драг', () => {
    const changes = [
      { type: 'position', id: 'S1', position: { x: 10, y: 20 }, dragging: true },
      { type: 'select', id: 'S1', selected: true },
      { type: 'dimensions', id: 'S1', dimensions: { width: 100, height: 50 } },
    ] as unknown as NodeChange[];
    expect(filterNodeChanges(changes)).toHaveLength(3);
  });

  it('смешанный пакет: позиция остаётся, удаление уходит', () => {
    const changes = [
      { type: 'position', id: 'S1', position: { x: 1, y: 2 } },
      { type: 'remove', id: 'S2' },
      { type: 'select', id: 'S3', selected: false },
    ] as unknown as NodeChange[];
    const kept = filterNodeChanges(changes);
    expect(kept.map((c) => c.type)).toEqual(['position', 'select']);
  });
});
