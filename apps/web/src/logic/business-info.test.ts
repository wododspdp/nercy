/**
 * LOCKS on the business description of a node.
 *
 * Every test here stands against a specific mutation rather than "covering a function":
 * below, in the "mutations" block, it is listed which code edit fails which test.
 */
import { describe, it, expect } from 'vitest';
import {
  setBusinessInfo, nodeReadiness, netReadiness, readinessWarning, businessNodeIds, describableNodeIds, BUSINESS_TEXT_FIELDS,
} from './business-info.js';
import { SANDBOX_SINK, type SandboxNet } from './sandbox.js';

const net = (): SandboxNet => ({
  source: { lambda: 1, cv: 1 },
  stations: [
    { id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'S2', prob: 1 }] },
    { id: 'S2', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] },
  ],
});

describe('кому описание разрешено', () => {
  /**
   * Roads were in the list of "what can be given a description", while
   * there was NOTHING to give it with — the inspector looks for a station, roads are not
   * shown on the canvas. A road got into the patch as a required node and gave an unremovable
   * "⛔ no Result: GPI will reject the whole upload".
   */
  it('задать описание можно СТАНЦИЯМ; дороги и служебные узлы — нет', () => {
    const withRoad: SandboxNet = {
      ...net(),
      transits: [{ id: 'ROAD', meanTime: 3, cv: 0.5, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
    };
    const ids = businessNodeIds(withRoad);
    expect([...ids].sort()).toEqual(['S1', 'S2']);
    expect(ids.has('ROAD')).toBe(false);
    expect(ids.has('SINK')).toBe(false);
    expect(ids.has('SRC')).toBe(false);
    expect(() => setBusinessInfo(withRoad, 'ROAD', { title: 'Доставка' })).toThrow(/такого узла в сети нет/);
  });

  it('описание дороги из чужого файла — НЕ призрак: узел есть, экрана для него нет', () => {
    const withRoad: SandboxNet = {
      ...net(),
      transits: [{ id: 'ROAD', meanTime: 3, cv: 0.5, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
      business: { ROAD: { title: 'Плечо доставки' }, S9: { title: 'Настоящий призрак' } },
    };
    expect(describableNodeIds(withRoad).has('ROAD')).toBe(true);
    expect(netReadiness(withRoad).ghosts).toEqual(['S9']);
  });

  /**
   * On an object literal `x['__proto__'] = v` changes the PROTOTYPE instead of
   * writing a key — the description vanished silently while the action reported success.
   */
  it('id «__proto__» не проваливается в прототип', () => {
    const weird: SandboxNet = {
      source: { lambda: 1, cv: 1 },
      stations: [{ id: '__proto__', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
    };
    const after = setBusinessInfo(weird, '__proto__', { title: 'Название' });
    expect(after.business?.['__proto__']?.title).toBe('Название');
    expect(nodeReadiness(after, '__proto__').filled).toEqual(['title']);
  });

  it('правка по несуществующему узлу — ОТКАЗ, а не тихое создание призрака', () => {
    expect(() => setBusinessInfo(net(), 'S9', { title: 'Призрак' })).toThrow(/такого узла в сети нет/);
    // and the network did not change by a byte
    const before = JSON.stringify(net());
    try { setBusinessInfo(net(), 'S9', { title: 'x' }); } catch { /* ожидаемо */ }
    expect(JSON.stringify(net())).toBe(before);
  });
});

describe('запись и стирание', () => {
  it('значение записывается с trim, исходная сеть не мутируется', () => {
    const before = net();
    const after = setBusinessInfo(before, 'S1', { title: '  Приёмка заявок  ' });
    expect(after.business?.['S1']?.title).toBe('Приёмка заявок');
    expect(before.business).toBeUndefined();
  });

  it('🔴 пустая строка СТИРАЕТ ключ, а не пишет «» (иначе слияние затрёт название в GPI)', () => {
    const one = setBusinessInfo(net(), 'S1', { title: 'Приёмка', branch: 'client' });
    const two = setBusinessInfo(one, 'S1', { title: '   ' });
    expect(two.business?.['S1']).toEqual({ branch: 'client' });
    // structurally: the key is ABSENT, not "present with the value ''"
    expect(Object.prototype.hasOwnProperty.call(two.business!['S1']!, 'title')).toBe(false);
    expect(JSON.stringify(two)).not.toContain('"title"');
  });

  it('опустевшее описание убирает узел, а последний узел — всё поле business', () => {
    const one = setBusinessInfo(net(), 'S1', { title: 'A' });
    expect(one.business).toEqual({ S1: { title: 'A' } });
    const none = setBusinessInfo(one, 'S1', { title: '' });
    expect(none.business).toBeUndefined();
    expect(Object.prototype.hasOwnProperty.call(none, 'business')).toBe(false);
  });

  it('патч трогает ТОЛЬКО присланные ключи и только свой узел', () => {
    let n = setBusinessInfo(net(), 'S1', { title: 'A', outcome: 'O' });
    n = setBusinessInfo(n, 'S2', { title: 'B' });
    n = setBusinessInfo(n, 'S1', { outcome: 'O2' });
    expect(n.business).toEqual({ S1: { title: 'A', outcome: 'O2' }, S2: { title: 'B' } });
  });

  it('clientVisible: false — это ЗНАЧЕНИЕ, undefined — стереть', () => {
    const off = setBusinessInfo(net(), 'S1', { clientVisible: false });
    expect(off.business?.['S1']).toEqual({ clientVisible: false });
    expect(nodeReadiness(off, 'S1').clientVisibleUnset).toBe(false);
    const gone = setBusinessInfo(off, 'S1', { clientVisible: undefined });
    expect(gone.business).toBeUndefined();
    expect(nodeReadiness(gone, 'S1').clientVisibleUnset).toBe(true);
  });
});

describe('готовность названа числом и именами', () => {
  it('заполненные и недостающие поля перечислены поимённо', () => {
    const n = setBusinessInfo(net(), 'S1', { title: 'Приёмка', acceptance: 'Заявка в системе' });
    const r = nodeReadiness(n, 'S1');
    expect(r.filled.sort()).toEqual(['acceptance', 'title']);
    expect(r.missing.sort()).toEqual(['branch', 'deliverable', 'outcome']);
    expect(r.filled.length + r.missing.length).toBe(BUSINESS_TEXT_FIELDS.length);
  });

  it('пустые узлы и всего полей — по всей сети', () => {
    const n = setBusinessInfo(net(), 'S1', { title: 'A' });
    const r = netReadiness(n);
    expect(r.emptyNodes).toEqual(['S2']);
    expect(r.filledFields).toBe(1);
    expect(r.totalFields).toBe(2 * BUSINESS_TEXT_FIELDS.length);
  });

  it('предупреждение называет ЧИСЛО и ИМЕНА, а не «заполните описания»', () => {
    const w = readinessWarning(setBusinessInfo(net(), 'S1', { title: 'A' }))!;
    expect(w).toContain('1 из 2');
    expect(w).toContain('S2');
    expect(w).toContain('Новая функция');
  });

  it('всё заполнено — предупреждения нет вовсе', () => {
    let n = net();
    for (const id of ['S1', 'S2']) {
      n = setBusinessInfo(n, id, { title: 't', branch: 'client', outcome: 'o', deliverable: 'd', acceptance: 'a' });
    }
    expect(readinessWarning(n)).toBeNull();
  });

  /**
   * THE WORDING WAS CORRECTED. The previous text promised that a ghost
   * "will go onto the map as a node that is not in the model". That was a fabrication: the patch
   * is built from the network's nodes, the ghost is NOT in it and does not affect the merge.
   * The tool talked the user out of pressing the button for a non-existent reason.
   */
  it('🔴 призрак назван ПОТЕРЕЙ, а не мнимым узлом на карте', () => {
    // a ghost cannot be created through setBusinessInfo — only by importing a foreign file
    const ghosted: SandboxNet = { ...net(), business: { S1: { title: 'A' }, S9: { title: 'Призрак' } } };
    const r = netReadiness(ghosted);
    expect(r.ghosts).toEqual(['S9']);
    const w = readinessWarning(ghosted)!;
    expect(w).toContain('S9');
    expect(w).toContain('будет потеряно');
    expect(w).not.toContain('узел, которого в модели нет');
  });

  /**
   * The lock "cosmetics is checked by content" looked only
   * at the body of the action in the store, and the body is one line of delegation. The mutation
   * "editing the description doubles serviceMean" passed all tests.
   * The lock is now on the INVARIANT: after a text edit the physical part of the network
   * must be byte for byte the same.
   */
  it('🔴 правка описания НЕ меняет физику: сеть без business идентична', () => {
    const before = net();
    const after = setBusinessInfo(before, 'S1', { title: 'Приёмка', outcome: 'о' });
    const physics = (n: SandboxNet): string => {
      const { business: _drop, ...rest } = n;
      return JSON.stringify(rest);
    };
    expect(physics(after)).toBe(physics(before));
  });
});

/**
 * MUTATIONS (run by hand, each must fail exactly its own test):
 *  1. `if (!businessNodeIds(net).has(id))` → `if (false)` — "a refusal, not a ghost".
 *  2. `if (trimmed === '') delete next[key]` → `next[key] = trimmed` — "an empty string erases".
 *  3. remove `if (Object.keys(next).length === 0) delete business[id]` — "an emptied description".
 *  4. `raw.trim()` → `raw` — "trim".
 *  5. `{ ...net }` → mutating `net.business` in place — "the original network is not mutated".
 *  6. `filter((n) => n.filled.length === 0)` → `length < 2` — "empty nodes".
 *  7. `ghosts` → `[]` — "a ghost is visible as a separate line".
 */
