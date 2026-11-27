/**
 * Marks on rates (of a step and of a person), on the time and share of a job type, on the time
 * unit. Locks: reading/writing the number and the bounds; the first entry of an unset number; a mark lives while its owner lives;
 * undo restores the mark; words and groups in the "List of assumptions"; the file; fields of the "model number" form.
 */
import { describe, it, expect } from 'vitest';
import { paramValue, withParam, setMark, pruneMarks, restoreMarks, valueProblem, markOwnerWord, liveMarks } from './param-marks.js';
import { enterNumber, modelEnterFields } from './enter-number.js';
import { assumptionsOf } from './assumptions.js';
import { tagOf } from './origin.js';
import { exportSandbox, importSandbox, SANDBOX_SINK, type SandboxNet } from './sandbox.js';

const net = (): SandboxNet => ({
  source: { lambda: 0.5, cv: 1, classes: [{ id: 'vip', share: 0.3, priority: 1, serviceMean: 2 }, { id: 'std', share: 0.7, priority: 2 }] },
  stations: [
    { id: 'S1', label: 'Выдача', serviceMean: 1, serviceCv: 1, servers: 2, rate: 12, out: [{ to: 'P', prob: 1 }] },
    { id: 'P', label: 'Пул', serviceMean: 1, serviceCv: 1, servers: 1, staffedBy: 'pool', out: [{ to: SANDBOX_SINK, prob: 1 }] },
  ],
  resources: [{ id: 'anna', label: 'Анна', skills: { P: 1 }, rate: 20 }, { id: 'bob', label: 'Борис', skills: { P: 1 } }],
  costs: { unitsPerWeek: 168 } as never,
});
const SRC = { kind: 'interview' as const, role: 'старший', date: '2026-11-11', note: '' };

describe('Б2/Б3: число по пути', () => {
  it('читается: ставка шага и человека, время и доля типа, единица; незаданное — undefined', () => {
    const n = net();
    expect(paramValue(n, 'S1.rate')).toBe(12);
    expect(paramValue(n, 'person.anna.rate')).toBe(20);
    expect(paramValue(n, 'person.bob.rate')).toBeUndefined();
    expect(paramValue(n, 'class.vip.serviceMean')).toBe(2);
    expect(paramValue(n, 'class.std.serviceMean')).toBeUndefined();
    expect(paramValue(n, 'class.vip.share')).toBe(0.3);
    expect(paramValue(n, 'costs.unitsPerWeek')).toBe(168);
  });
  it('пишется туда, куда надо; хозяина нет — отказ с причиной', () => {
    const n = net();
    expect(withParam(n, 'person.bob.rate', 15).resources!.find((r) => r.id === 'bob')!.rate).toBe(15);
    expect(withParam(n, 'class.std.serviceMean', 3).source.classes!.find((c) => c.id === 'std')!.serviceMean).toBe(3);
    expect(withParam(n, 'class.vip.share', 0.4).source.classes!.find((c) => c.id === 'vip')!.share).toBe(0.4);
    expect(withParam(n, 'costs.unitsPerWeek', 7).costs!.unitsPerWeek).toBe(7);
    expect(withParam(n, 'S1.rate', 9).stations[0]!.rate).toBe(9);
    expect(() => withParam(n, 'person.nobody.rate', 1)).toThrow(/человека «nobody» в пуле нет/);
    expect(() => withParam(n, 'class.nope.share', 0.1)).toThrow(/типа заявок «nope» нет/);
  });
  it('границы: ставка ≥ 0 (0 можно), вес типа > 0 (доли нормируются — ревью 532ba06 M1/M2), время типа и единица > 0', () => {
    expect(valueProblem('person.anna.rate', 0)).toBeNull();
    expect(valueProblem('S1.rate', 0)).toBeNull();
    expect(valueProblem('S1.rate', -1)).toContain('≥ 0');
    expect(valueProblem('class.vip.share', 1.2)).toBeNull();
    expect(valueProblem('class.vip.share', 0)).toContain('> 0');
    expect(valueProblem('class.vip.serviceMean', 0)).toContain('> 0');
    expect(valueProblem('costs.unitsPerWeek', 0)).toContain('> 0');
    expect(() => withParam(net(), 'class.vip.share', 0)).toThrow(/> 0/);
  });
});

describe('🔴 Б2/Б3: первый ввод незаданного числа', () => {
  it('ставка человека, своё время типа — задаются вводом вместе с источником и меткой', () => {
    const r = enterNumber(net(), 'person.bob.rate', { value: 14, ...SRC });
    expect(r.changed).toBe(true);
    expect(r.net.resources!.find((x) => x.id === 'bob')!.rate).toBe(14);
    expect(tagOf(r.net, 'person.bob.rate')).toBe('interview');
    const c = enterNumber(net(), 'class.std.serviceMean', { value: 3, ...SRC });
    expect(c.net.source.classes!.find((x) => x.id === 'std')!.serviceMean).toBe(3);
  });
  it('ставка у несуществующего шага, доля несуществующего типа — отказ, сеть не меняется', () => {
    expect(() => enterNumber(net(), 'S9.rate', { value: 1, ...SRC })).toThrow(/такого шага нет/);
    expect(() => enterNumber(net(), 'class.nope.share', { value: 0.1, ...SRC })).toThrow(/в модели нет/);
    expect(() => enterNumber(net(), 'S1.foo', { value: 1, ...SRC })).toThrow();
  });
  it('то же число — источник добавлен, число не правлено', () => {
    const r = enterNumber(net(), 'S1.rate', { value: 12, ...SRC });
    expect(r.changed).toBe(false);
    expect(tagOf(r.net, 'S1.rate')).toBe('interview');
  });
});

describe('Б2/Б3: метка живёт, пока жив хозяин; откат', () => {
  it('убрали человека / тип — метка ушла; единица — живёт всегда', () => {
    let n = net();
    for (const p of ['person.anna.rate', 'class.vip.share', 'costs.unitsPerWeek', 'S1.rate']) n = setMark(n, p, { tag: 'assumed' });
    expect(liveMarks(n).sort()).toEqual(['S1.rate', 'class.vip.share', 'costs.unitsPerWeek', 'person.anna.rate']);
    const gone = pruneMarks({ ...n, resources: n.resources!.filter((r) => r.id !== 'anna'), source: { ...n.source, classes: [] } });
    expect(Object.keys(gone.params ?? {}).sort()).toEqual(['S1.rate', 'costs.unitsPerWeek']);
  });
  it('↶ вернул прежний вес типа — вернулась и его метка (тип — в истории сети)', () => {
    const before = setMark(net(), 'class.vip.share', { tag: 'measured', sources: [{ kind: 'log', note: 'журнал' }] });
    const edited = enterNumber(before, 'class.vip.share', { value: 0.5, ...SRC }).net;
    const back = restoreMarks(before, before.params, edited);
    expect(paramValue(back, 'class.vip.share')).toBe(0.3);
    expect(tagOf(back, 'class.vip.share')).toBe('measured');
  });
});

describe('Б2/Б3: слова и «Список допущений»', () => {
  it('хозяин и число словами', () => {
    const n = net();
    expect(markOwnerWord(n, 'person.anna.rate')).toEqual({ owner: 'человек «Анна»', word: 'ставка' });
    expect(markOwnerWord(n, 'class.vip.serviceMean')).toEqual({ owner: 'класс «vip»', word: 'время' });
    expect(markOwnerWord(n, 'class.vip.share')).toEqual({ owner: 'класс «vip»', word: 'вес типа' });
    expect(markOwnerWord(n, 'costs.unitsPerWeek')).toEqual({ owner: 'модель', word: 'единица времени' });
    expect(markOwnerWord(n, 'S1.rate')).toEqual({ owner: 'Выдача', word: 'ставка' });
  });
  it('заданные без метки — «без метки» по хозяину; незаданная ставка — не «без метки» (о ней правило ФОТ)', () => {
    const t = assumptionsOf(net()).filter((a) => a.kind === 'unmarked').map((a) => a.text);
    expect(t).toContain('человек «Анна» — ставка');
    expect(t).toContain('класс «vip» — вес типа, время');
    expect(t).toContain('класс «std» — вес типа');
    expect(t).toContain('модель — единица времени');
    expect(t.join(' ')).not.toContain('Борис');
    expect(t.join(' ')).not.toContain('пометить нельзя: доли типов');
  });
  it('помеченные — уходят из «без метки»; «условно» — в «условно» с числом', () => {
    let n = net();
    n = setMark(n, 'person.anna.rate', { tag: 'assumed' });
    n = setMark(n, 'costs.unitsPerWeek', { tag: 'measured', sources: [{ kind: 'document', note: 'регламент' }] , decided: true } as never);
    const list = assumptionsOf(n);
    expect(list.filter((a) => a.kind === 'unmarked').map((a) => a.text)).not.toContain('человек «Анна» — ставка');
    expect(list.filter((a) => a.kind === 'assumed').map((a) => a.text)).toContain('человек «Анна» — ставка (сейчас 20)');
  });
});

describe('Б2/Б3: файл и форма', () => {
  it('экспорт → импорт: метки новых путей сохраняются', () => {
    let n = net();
    for (const p of ['person.anna.rate', 'class.vip.share', 'class.vip.serviceMean', 'costs.unitsPerWeek', 'S1.rate']) n = setMark(n, p, { tag: 'assumed' });
    const back = importSandbox(exportSandbox(n)).net;
    expect(Object.keys(back.params ?? {}).sort()).toEqual(['S1.rate', 'class.vip.serviceMean', 'class.vip.share', 'costs.unitsPerWeek', 'person.anna.rate']);
  });
  it('форма «число модели»: ставки людей, доли и времена типов, единица; незаданное — без значения', () => {
    expect(modelEnterFields(net()).map((f) => [f.path, f.value])).toEqual([
      ['person.anna.rate', 20], ['person.bob.rate', undefined],
      ['class.vip.share', 0.3], ['class.vip.serviceMean', 2], ['class.std.share', 0.7], ['class.std.serviceMean', undefined],
      ['costs.unitsPerWeek', 168],
    ]);
  });
  it('шаг по имени «costs» — его ставка путь шага, единица — только `costs.unitsPerWeek`', () => {
    const n: SandboxNet = { ...net(), stations: [...net().stations, { id: 'costs', serviceMean: 1, serviceCv: 1, servers: 1, rate: 5, out: [{ to: SANDBOX_SINK, prob: 1 }] }] };
    expect(paramValue(n, 'costs.rate')).toBe(5);
    expect(paramValue(n, 'costs.unitsPerWeek')).toBe(168);
  });
});

describe('🔴 ревью 532ba06', () => {
  it('H1: тип удалён и создан снова с тем же id — чужой «замер» не наследуется (стор)', async () => {
    const { useSandboxStore } = await import('../sandbox-store.js');
    const S = useSandboxStore.getState;
    S().reset();
    S().addClass();
    const ids = S().net.source.classes!.map((c) => c.id);
    const victim = ids[ids.length - 1]!;
    useSandboxStore.setState({ net: enterNumber(S().net, `class.${victim}.share`, { value: S().net.source.classes!.find((c) => c.id === victim)!.share, kind: 'observation', role: 'замерщик', date: '', note: '' }).net });
    expect(tagOf(S().net, `class.${victim}.share`)).toBe('measured');
    S().removeClass(ids[0]!);
    S().addClass();
    expect(S().net.source.classes!.some((c) => c.id === victim)).toBe(true);
    expect(tagOf(S().net, `class.${victim}.share`)).toBeUndefined();
  });
  it('H1: человек удалён — метка его ставки снята (стор)', async () => {
    const { useSandboxStore } = await import('../sandbox-store.js');
    useSandboxStore.getState().reset();
    useSandboxStore.setState({ net: setMark(net(), 'person.anna.rate', { tag: 'assumed' }) });
    useSandboxStore.getState().removeResource('anna');
    expect(Object.keys(useSandboxStore.getState().net.params ?? {})).not.toContain('person.anna.rate');
  });
  it('M3: вилки ставок, типа и единицы — названы в «не посчитано», а не пропадают', async () => {
    const { unusedRanges } = await import('./sensitivity.js');
    let n = net();
    for (const p of ['S1.rate', 'person.anna.rate', 'class.vip.serviceMean', 'class.vip.share', 'costs.unitsPerWeek']) {
      n = setMark(n, p, { tag: 'assumed', lo: paramValue(n, p)! * 0.5, hi: paramValue(n, p)! * 1.5 });
    }
    const u = unusedRanges(n, false);
    expect(u.map((x) => x.path).sort()).toEqual(['S1.rate', 'class.vip.serviceMean', 'class.vip.share', 'costs.unitsPerWeek', 'person.anna.rate']);
    expect(u.find((x) => x.path === 'class.vip.share')!.acts).toBe(true);
    expect(u.find((x) => x.path === 'S1.rate')!.acts).toBe(false);
  });
  it('M4: ↶ после ввода ставки не снимает её метку (ставка вне истории — метка остаётся при числе)', () => {
    const before = net();
    const edited = enterNumber(before, 'S1.rate', { value: 50, kind: 'observation', role: 'бухгалтер', date: '', note: '' }).net;
    // the store keeps the current rate on undo (keepDescriptions) — simulated: the network reverts to "before", the rate stays current
    const restored = { ...before, stations: before.stations.map((s) => (s.id === 'S1' ? { ...s, rate: 50 } : s)) };
    const back = restoreMarks(restored, before.params, edited);
    expect(tagOf(back, 'S1.rate')).toBe('measured');
  });
  it('L1: ставка шага пула — отказ; L2: ставку сняли — метка мёртвая', () => {
    expect(() => enterNumber(net(), 'P.rate', { value: 5, ...SRC })).toThrow(/люди пула/);
    let n = setMark(net(), 'S1.rate', { tag: 'assumed' });
    n = { ...n, stations: n.stations.map(({ rate: _r, ...s }) => s) };
    expect(liveMarks(n)).not.toContain('S1.rate');
  });
  it('L3: класс и человек с id «to» — это не доля перехода', () => {
    const n: SandboxNet = { ...net(), source: { ...net().source, classes: [{ id: 'to', share: 1, priority: 1 }, { id: 'b', share: 1, priority: 2 }] }, resources: [{ id: 'to', skills: { P: 1 }, rate: 3 }] };
    expect(paramValue(n, 'class.to.share')).toBe(1);
    expect(paramValue(n, 'person.to.rate')).toBe(3);
  });
});
