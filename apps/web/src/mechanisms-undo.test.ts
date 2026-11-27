/** Ревью-2 П3: новое расписание + снятие связности — ОДНА запись отмены; откат возвращает валидную сеть. */
import { describe, it, expect } from 'vitest';
import { useSandboxStore } from './sandbox-store.js';
import { SANDBOX_SINK, type SandboxNet } from './logic/sandbox.js';
import { applyShiftText, rulesToStaffing, parseRuleLine } from './logic/mechanisms-edit.js';

const S = () => useSandboxStore.getState();

describe('П3: смены и связность — одна правка', () => {
  it('одна запись отмены; после одного отката связность и вероятность на месте, ошибок нет', () => {
    const st = rulesToStaffing([parseRuleLine('будни 9-18 на месте 0.8')]);
    const net: SandboxNet = {
      source: { lambda: 0.5, cv: 1 },
      stations: [{ id: 'S', serviceMean: 1, serviceCv: 1, servers: 1, staffedBy: 'pool', out: [{ to: SANDBOX_SINK, prob: 1 }] }],
      resources: [{ id: 'A', skills: { S: 1 }, staffing: st, presenceBlock: 24 }, { id: 'B', skills: { S: 1 } }],
    };
    S().loadVariantNet(net, {}, 't');
    const r = applyShiftText(S().net.resources![0]!, 'будни 9-18 на месте')!;
    expect(r.dropBlock).toBe(true);
    const d0 = S().undoStack.length;
    S().setResourceShift('A', r.staffing, r.dropBlock);
    expect(S().undoStack.length - d0).toBe(1);
    expect(S().net.resources![0]!.presenceBlock).toBeUndefined();
    expect(S().issues.filter((i) => i.severity === 'error')).toEqual([]);
    S().undo();
    expect(S().net.resources![0]!.presenceBlock).toBe(24);
    expect(S().issues.filter((i) => i.severity === 'error')).toEqual([]);
  });

  it('без dropBlock связность остаётся (снятие — только по флагу)', () => {
    const st = rulesToStaffing([parseRuleLine('будни 9-18 на месте 0.8')]);
    S().loadVariantNet({
      source: { lambda: 0.5, cv: 1 },
      stations: [{ id: 'S', serviceMean: 1, serviceCv: 1, servers: 1, staffedBy: 'pool', out: [{ to: SANDBOX_SINK, prob: 1 }] }],
      resources: [{ id: 'A', skills: { S: 1 }, staffing: st, presenceBlock: 24 }],
    }, {}, 't');
    S().setResourceShift('A', rulesToStaffing([parseRuleLine('все 8-20 на месте 0.7')]));
    expect(S().net.resources![0]!.presenceBlock).toBe(24);
  });
});
