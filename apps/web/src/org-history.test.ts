/**
 * Edits of departments and income go into the ↶/↷ history and set "scene changed"; the run
 * stays alive (not physics) — both on an edit and on its undo/redo. In the STOP phase of a diagnosis semantic edits (income,
 * requirements, source role, department membership, a person's department/income) are locked; a department label and a step's department are not.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { useSandboxStore, onlyOrgDiffers } from './sandbox-store.js';
import { useStore } from './store.js';
import { RENTAL_LIKE } from './logic/motivation-rental.fixture.js';
import type { SandboxNet } from './logic/sandbox.js';

type Result = NonNullable<ReturnType<typeof useSandboxStore.getState>['result']>;
const FAKE = { marker: 'прогон' } as unknown as Result;
const S = (): ReturnType<typeof useSandboxStore.getState> => useSandboxStore.getState();
const dep = (n: SandboxNet, id: string) => n.departments!.find((d) => d.id === id)!;
const person = (n: SandboxNet, id: string) => n.resources!.find((r) => r.id === id)!;

beforeEach(() => {
  useStore.setState({ phase: 'build' });
  useSandboxStore.setState({
    net: structuredClone(RENTAL_LIKE), result: FAKE, undoStack: [], redoStack: [], message: '',
    origin: { taskId: 't', title: 'T', sloP95: 1, budget: 1, modified: false },
  });
});
afterEach(() => { useStore.setState({ phase: 'build' }); });

describe('Б-281: правка отделов и дохода — в историю ↶/↷, прогон жив', () => {
  it('доход роли: правка → в стеке отката, сцена изменена, прогон тот же', () => {
    S().orgUpdateRole('senior', { income: { base: 1500, roleBonusPct: 15 } });
    expect(dep(S().net, 'senior').income).toEqual({ base: 1500, roleBonusPct: 15 });
    expect(S().undoStack).toHaveLength(1);
    expect(S().origin!.modified).toBe(true);
    expect(S().result).toBe(FAKE);
  });

  it('↶ возвращает прежний доход и НЕ снимает прогон; ↷ повторяет, прогон тот же', () => {
    S().orgUpdateRole('senior', { income: { base: 1500 } });
    S().undo();
    expect(dep(S().net, 'senior').income).toEqual({ base: 1000, roleBonusPct: 15 });
    expect(S().result).toBe(FAKE);
    expect(S().redoStack).toHaveLength(1);
    S().redo();
    expect(dep(S().net, 'senior').income).toEqual({ base: 1000 + 500 });
    expect(S().result).toBe(FAKE);
    expect(S().undoStack).toHaveLength(1);
  });

  it('отдел и доход человека, состав отделов — тоже в историю; ↶ по шагу', () => {
    S().orgSetPersonDepartment('m1', 'senior');
    S().orgSetPersonIncome('m2', { base: 7 });
    S().orgAddDepartment('Склад');
    expect(S().undoStack).toHaveLength(3);
    S().undo();
    expect(S().net.departments).toHaveLength(2);
    S().undo();
    expect('income' in person(S().net, 'm2')).toBe(false);
    S().undo();
    expect(person(S().net, 'm1').department).toBe('branch');
    expect(S().result).toBe(FAKE);
  });

  it('удаление отдела откатывается целиком (ссылки шагов и людей возвращаются)', () => {
    S().orgRemoveDepartment('senior');
    expect(S().net.stations.find((s) => s.id === 'ACT')!.department).toBeUndefined();
    S().undo();
    expect(S().net.stations.find((s) => s.id === 'ACT')!.department).toBe('senior');
    expect(person(S().net, 's1').department).toBe('senior');
  });

  it('отдел шага (setDepartment) — в историю, прогон жив', () => {
    S().setDepartment('ISSUE', 'Старший');
    expect(S().net.stations[0]!.department).toBe('senior');
    expect(S().undoStack).toHaveLength(1);
    S().undo();
    expect(S().net.stations[0]!.department).toBe('branch');
    expect(S().result).toBe(FAKE);
  });

  it('правка без изменений историю не засоряет', () => {
    S().orgSetPersonDepartment('m1', 'branch');
    expect(S().undoStack).toHaveLength(0);
    expect(S().origin!.modified).toBe(false);
  });

  it('контроль: откат ФИЗИКИ прогон по-прежнему снимает', () => {
    S().updateStation('ISSUE', { serviceMean: 0.6 });
    useSandboxStore.setState({ result: FAKE });
    S().undo();
    expect(S().result).toBeNull();
  });

  it('подпись отдела — как имя шага: мимо истории, сцену не меняет, ↶ другой правки её не стирает', () => {
    S().orgUpdateRole('senior', { income: { base: 2 } });
    S().orgRenameDepartment('senior', 'Старший смены');
    expect(S().undoStack).toHaveLength(1);
    useSandboxStore.setState({ origin: { ...S().origin!, modified: false } });
    S().orgRenameDepartment('branch', 'Филиал 1');
    expect(S().origin!.modified).toBe(false);
    S().undo();
    expect(dep(S().net, 'senior').title).toBe('Старший смены');
    expect(dep(S().net, 'branch').title).toBe('Филиал 1');
    expect(dep(S().net, 'senior').income).toEqual({ base: 1000, roleBonusPct: 15 });
  });

  it('onlyOrgDiffers: орг — да; число шага или порядок ключей — нет/да', () => {
    const a = structuredClone(RENTAL_LIKE);
    const b = { ...a, departments: [], resources: a.resources!.map(({ department: _d, ...r }) => ({ ...r, income: { base: 1 } })) };
    expect(onlyOrgDiffers(a, b)).toBe(true);
    const c = { ...a, stations: a.stations.map((s, i) => (i === 0 ? { ...s, serviceMean: 9 } : s)) };
    expect(onlyOrgDiffers(a, c)).toBe(false);
    const d = { ...a, stations: a.stations.map(({ label, ...s }) => ({ ...s, label })) };
    expect(onlyOrgDiffers(a, d)).toBe(true);
  });
});

describe('Б-281: СТОП-фаза диагноза — смысл заперт, подписи можно', () => {
  beforeEach(() => { useStore.setState({ phase: 'diagnosing' }); });

  it('смысловые правки отделов и дохода заперты (сеть та же, сообщение замка)', () => {
    const before = S().net;
    S().orgUpdateRole('senior', { income: { base: 1 } });
    S().orgAddDepartment('X');
    S().orgRemoveDepartment('senior');
    S().orgSetPersonIncome('m1', { base: 1 });
    expect(S().net).toBe(before);
    expect(S().message).toMatch(/диагноз/i);
  });

  it('подпись отдела и отдел шага — разрешены', () => {
    S().orgRenameDepartment('senior', 'Старший смены');
    expect(dep(S().net, 'senior').title).toBe('Старший смены');
    S().setDepartment('ISSUE', 'Старший смены');
    expect(S().net.stations[0]!.department).toBe('senior');
  });

  it('Б-300: отдел шага в СТОП — только заведённый: новое имя — отказ (сеть та же, отдела не прибавилось); id и «снять» — можно', () => {
    const before = S().net;
    S().setDepartment('ISSUE', 'Новый отдел');
    expect(S().net).toBe(before);
    expect(S().net.departments!.length).toBe(RENTAL_LIKE.departments!.length);
    expect(S().message).toMatch(/диагноз/i);
    expect(S().message).toContain('«Новый отдел» нет');
    // an existing one — by id (as the dropdown sends it) and by name, case-insensitively
    S().setDepartment('ISSUE', 'senior');
    expect(S().net.stations[0]!.department).toBe('senior');
    S().setDepartment('ISSUE', `  ${dep(RENTAL_LIKE, 'branch').title!.toUpperCase()} `);
    expect(S().net.stations[0]!.department).toBe('branch');
    S().setDepartment('ISSUE', '');
    expect(S().net.stations[0]!.department).toBeUndefined();
    // outside STOP — a new name creates a department, as before
    useStore.setState({ phase: 'build' });
    S().setDepartment('ISSUE', 'Новый отдел');
    expect(S().net.departments!.length).toBe(RENTAL_LIKE.departments!.length + 1);
  });

  it('Б-326: отдел человека в СТОП — выбор из заведённых и «снять» можно; незаведённый — отказ с сообщением замка', () => {
    const before = S().net;
    S().orgSetPersonDepartment('m1', 'Новый');
    expect(S().net).toBe(before);
    expect(S().net.departments!.length).toBe(RENTAL_LIKE.departments!.length);
    expect(S().message).toMatch(/диагноз/i);
    expect(S().message).toContain('«Новый» нет');
    // an existing one is selectable (the dropdown sends the id), goes into the ↶/↷ history, the run stays alive
    S().orgSetPersonDepartment('m1', 'senior');
    expect(person(S().net, 'm1').department).toBe('senior');
    expect(S().undoStack).toHaveLength(1);
    expect(S().result).toBe(FAKE);
    S().orgSetPersonDepartment('m1', undefined);
    expect(person(S().net, 'm1').department).toBeUndefined();
    // outside STOP a non-existing one is still a model error (no such department), the network is the same
    useStore.setState({ phase: 'build' });
    const b2 = S().net;
    S().orgSetPersonDepartment('m1', 'Новый');
    expect(S().net).toBe(b2);
    expect(S().message).toContain('нет в модели');
  });
});
