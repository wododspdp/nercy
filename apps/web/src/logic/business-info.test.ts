/**
 * ЗАМКИ ШАГА 4 — бизнес-описание узла.
 *
 * Каждый тест здесь стоит против конкретной мутации, а не «покрывает функцию»:
 * ниже, в блоке «мутации», перечислено, какая правка кода какой тест роняет.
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
   * 🔴 BLOCKER РЕВЬЮ: дороги были в списке «кому можно задать описание», а
   * задать его было НЕЧЕМ — инспектор ищет станцию, на холст дороги не
   * выводятся. Дорога попадала в патч обязательным узлом и давала неснимаемое
   * «⛔ без Результата: GPI отклонит загрузку целиком».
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
   * 🔴 LOW РЕВЬЮ: на объектном литерале `x['__proto__'] = v` меняет ПРОТОТИП, а
   * не пишет ключ — описание исчезало молча, а экшен отчитывался успехом.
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
    // и сеть не изменилась ни на байт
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
    // структурно: ключа НЕТ, а не «есть со значением ''»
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
   * 🔴 ФОРМУЛИРОВКА ИСПРАВЛЕНА ПО РЕВЬЮ. Прежний текст обещал, что призрак
   * «уедет на карту узлом, которого в модели нет». Это фабрикация: патч
   * строится из узлов сети, призрака в нём НЕТ и на слияние он не влияет.
   * Инструмент отговаривал жать кнопку по несуществующей причине.
   */
  it('🔴 призрак назван ПОТЕРЕЙ, а не мнимым узлом на карте', () => {
    // призрак нельзя создать через setBusinessInfo — только импортом чужого файла
    const ghosted: SandboxNet = { ...net(), business: { S1: { title: 'A' }, S9: { title: 'Призрак' } } };
    const r = netReadiness(ghosted);
    expect(r.ghosts).toEqual(['S9']);
    const w = readinessWarning(ghosted)!;
    expect(w).toContain('S9');
    expect(w).toContain('будет потеряно');
    expect(w).not.toContain('узел, которого в модели нет');
  });

  /**
   * 🔴 HIGH РЕВЬЮ: замок «косметика проверяется по содержимому» смотрел только
   * на тело экшена в сторе, а тело — одна строка делегирования. Мутация
   * «правка описания удваивает serviceMean» проходила все 68 тестов.
   * Замок теперь на ИНВАРИАНТЕ: после правки текста физическая часть сети
   * обязана быть той же побайтово.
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
 * МУТАЦИИ (прогнаны руками, каждая обязана ронять именно свой тест):
 *  1. `if (!businessNodeIds(net).has(id))` → `if (false)` — «отказ, а не призрак».
 *  2. `if (trimmed === '') delete next[key]` → `next[key] = trimmed` — «пустая строка стирает».
 *  3. `if (Object.keys(next).length === 0) delete business[id]` снять — «опустевшее описание».
 *  4. `raw.trim()` → `raw` — «trim».
 *  5. `{ ...net }` → мутация `net.business` на месте — «исходная сеть не мутируется».
 *  6. `filter((n) => n.filled.length === 0)` → `length < 2` — «пустые узлы».
 *  7. `ghosts` → `[]` — «призрак виден отдельной строкой».
 */
