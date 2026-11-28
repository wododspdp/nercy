/**
 * A lock on the STOP phase of the diagnosis: the network cannot be changed in it BY ANY path.
 *
 * Why the test is built this way and not "let us poke a couple of actions". The lock was inserted
 * by hand into the mutating actions, and the first version missed three: `loadFromTask`
 * (replacing the task), `loadNet` ("My networks") and `setLabel`. The first two are a full
 * bypass of the STOP phase: a player who had not named the cause of the failure replaced the whole network.
 *
 * So the check goes NOT by a list of "what I remember" but by PARSING the source:
 * every action that touches the network (calls `withNet` or writes `net:`) must
 * either contain the lock or be in an explicit list of allowed cosmetics. A new
 * path of editing the network fails here by itself, without a human — a counter or
 * a by-name list of "known actions" does not give that.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const STORE = join(here, '..', 'sandbox-store.ts');

/**
 * Cosmetics allowed to work in the diagnosis phase: they change neither the physics,
 * nor validation, nor the run numbers. Every entry is a deliberate decision, not
 * "forgotten": a node's label and its position on the diagram do not affect the result.
 *
 * `setBusiness` is added here on the same ground:
 * name, direction, result, acceptance and visibility to the customer are TEXTS. No
 * run number depends on them, and forbidding them in the diagnosis phase would
 * hinder wording the cause of the failure in the same words in which it will later
 * be shown to the manager. That this really is cosmetics is checked not by the list but by
 * the test below: the action body has no right to mention physical fields.
 */
// setParamMark — the mark "measured/assumed/interview" and the range of a number; does not change the physics (param-marks.test.ts:
// marks are not physics — the engine network and the scenario hash are the same), like setBusiness
// a step's department is org structure, not physics (like setBusiness); the "by content" check below guards this
// a department label is like a step name (setLabel): edited per keystroke, bypassing the history
const COSMETIC_ALLOWED = new Set(['setLabel', 'setPosition', 'setResourceLabel', 'setBusiness', 'setParamMark', 'setDepartment', 'orgRenameDepartment']);

interface Action { name: string; body: string }

function actionsOf(src: string): Action[] {
  const start = src.indexOf('export const useSandboxStore');
  expect(start).toBeGreaterThan(0);
  const body = src.slice(start);
  const re = /\n {2}([a-zA-Z][a-zA-Z0-9]*): (?:async )?\(/g;
  const marks: Array<{ name: string; at: number }> = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(body)) !== null) marks.push({ name: m[1]!, at: m.index });
  return marks.map((cur, i) => ({
    name: cur.name,
    body: body.slice(cur.at, i + 1 < marks.length ? marks[i + 1]!.at : body.length),
  }));
}

/** Strips comments — otherwise a word from an explanation counts as code. */
function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
}

/**
 * An action touches the network if it calls `withNet` OR anywhere in its body the field
 * `net:` is assigned.
 *
 * The first version of the detector was broken by three realistic styles:
 *   set((s) => ({ net: … }))             — an updater function: `set((` did not match
 *   const apply = n => { set({net:n}) }  — a write in a nested function
 *   set({ origin: {…}, net: … })         — a nested object BEFORE the field: `[^}]*` does not step over `}`
 * So we check not the shape of the call but the fact of assignment itself. A false
 * positive is cheaper than a miss: an extra lock is harmless, a missed edit
 * path is a bypass of the STOP phase.
 */
/**
 * Cuts out the arguments of all `set(...)` calls with balanced brackets.
 *
 * This way the detector looks exactly at a WRITE of state, not at any mention of
 * the field: `saveNet` passes `net: get().net` to Dexie and does not change the network — counting
 * it as mutating would require a lock where there is nothing to change.
 */
function setCalls(body: string): string[] {
  const out: string[] = [];
  const re = /(^|[^A-Za-z0-9_$])set\(/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(body)) !== null) {
    let depth = 1;
    let i = m.index + m[0].length;
    const from = i;
    while (i < body.length && depth > 0) {
      const ch = body[i];
      if (ch === '(') depth++;
      else if (ch === ')') depth--;
      i++;
    }
    out.push(body.slice(from, i - 1));
  }
  return out;
}

function touchesNet(a: Action): boolean {
  const body = stripComments(a.body);
  // and any "with…Net(" wrapper (withOrgNet — an org-structure edit that goes into the ↶/↷ history)
  if (/\bwith\w*Net\(/.test(body)) return true;
  return setCalls(body).some((arg) => /(^|[{,(\s])net\s*:/.test(arg));
}

/**
 * Whether an action edits the PHYSICS, not only a label/position.
 *
 * The cosmetics whitelist must be checked BY CONTENT: an edit of `serviceMean` and `servers`
 * added to `setLabel` — a physics change carried past
 * the STOP phase — left the test green, because it looked only at the absence of
 * `withNet(`.
 */
const PHYSICS_FIELDS = [
  'serviceMean', 'serviceCv', 'servers', 'inputCap', 'lambda',
  'profile', 'prob', 'forks', 'joins', 'retry',
  /**
   * The people pool is physics too. Without these fields a "cosmetic" action could
   * move a skill or remove a shift (i.e. change the system's capacity) and
   * pass the STOP phase — exactly the bypass the lock was written against.
   */
  'skills', 'staffedBy', 'staffing',
];
function touchesPhysics(a: Action): boolean {
  const body = stripComments(a.body);
  return PHYSICS_FIELDS.some((f) => body.includes(f));
}

describe('замок СТОП-фазы диагноза', () => {
  const src = readFileSync(STORE, 'utf8');
  const actions = actionsOf(src);

  it('исходник вообще разобрался (иначе тест был бы пустым и «зелёным»)', () => {
    expect(actions.length).toBeGreaterThan(20);
    expect(actions.map((a) => a.name)).toContain('makeParallel');
    expect(actions.filter(touchesNet).length).toBeGreaterThanOrEqual(18);
  });

  it('КАЖДЫЙ экшен, меняющий сеть, содержит замок — кроме явной косметики', () => {
    const holes = actions
      .filter(touchesNet)
      .filter((a) => !a.body.includes('netEditBlocked()'))
      .map((a) => a.name)
      .filter((n) => !COSMETIC_ALLOWED.has(n));
    expect(holes).toEqual([]);
  });

  it('пути, которыми замок уже пробивали, заперты поимённо', () => {
    // a regression for the specific misses: replacing the task and loading one's own network
    // semantic edits of departments and income — locked by name
    for (const name of ['loadFromTask', 'loadNet', 'importJson', 'applyPreset', 'undo', 'reset',
      'orgAddDepartment', 'orgRemoveDepartment', 'orgUpdateRole', 'orgSetPersonDepartment', 'orgSetPersonIncome']) {
      const a = actions.find((x) => x.name === name);
      expect(a, `экшен ${name} исчез — проверь, не переименован ли`).toBeDefined();
      expect(a!.body.includes('netEditBlocked()'), `${name} без замка`).toBe(true);
    }
  });

  it('замок читает фазу ГЛАВНОГО стора, а не локальный флаг', () => {
    // a local flag would get out of sync with the task phase — and it is the phase
    // that determines whether the diagnosis was already given
    expect(src).toMatch(/function netEditBlocked\(\)[\s\S]{0,200}useStore\.getState\(\)\.phase === 'diagnosing'/);
  });

  it('косметика остаётся косметикой ПО СОДЕРЖИМОМУ, а не по имени', () => {
    for (const name of COSMETIC_ALLOWED) {
      const a = actions.find((x) => x.name === name);
      if (a === undefined) continue;
      expect(a.body.includes('withNet('), `${name} стал инвалидировать прогон`).toBe(false);
      expect(touchesPhysics(a), `${name} трогает физику — это уже не косметика`).toBe(false);
    }
  });

  /**
   * The PHYSICS_FIELDS list was checked BY NOTHING — `touchesPhysics`
   * is called only on the cosmetics whitelist, and those actions do not contain these
   * words. The mutation "remove skills from the list" failed no test, i.e.
   * the lock was decorative exactly where it guards the pool physics.
   */
  it('список физики СОДЕРЖИТ поля, без которых косметика протащит изменение', () => {
    /*
     * The first version of this lock iterated over PHYSICS_FIELDS itself — and so was
     * decoration: removing a field from the list simply removed it from the loop, and the test
     * stayed green. The required content is checked by EXPLICIT enumeration.
     */
    for (const must of ['servers', 'serviceMean', 'lambda', 'skills', 'staffedBy', 'staffing']) {
      expect(PHYSICS_FIELDS, `поле ${must} выпало из списка физики`).toContain(must);
    }
  });

  it('детектор физики ловит КАЖДОЕ поле списка (иначе список — декорация)', () => {
    for (const field of PHYSICS_FIELDS) {
      const fake: Action = { name: 'hack', body: `hack: (id) => { set({ net: { ...n, ${field}: v } }); },` };
      expect(touchesPhysics(fake), `поле ${field} не ловится детектором`).toBe(true);
    }
    // and does not fire on an innocent body — otherwise "catches everything" would mean "catches nothing"
    expect(touchesPhysics({ name: 'r', body: 'r: (id, label) => { set({ net: { ...n, label } }); },' })).toBe(false);
  });

  it('детектор ловит ВСЕ стили записи сети, которыми его пробивали', () => {
    /*
     * A positive control on the detector itself. Without it "all actions are locked"
     * would mean only "the detector found nothing" — and the test would be decoration.
     */
    const styles: Array<[string, string]> = [
      ['прямой объект', 'hackA: () => set({ net: n }),'],
      ['апдейтер функцией', 'hackB: () => set((s) => ({ net: n })),'],
      ['во вложенной функции', 'hackC: () => { const apply = (n) => { set({ net: n }); }; apply(x); },'],
      ['вложенный объект до поля', 'hackD: () => set({ origin: { taskId: 1 }, net: n }),'],
      ['многострочный set', 'hackE: () => set({\n    message: "x",\n    net: n,\n  }),'],
      ['через withNet', 'hackF: () => set({ ...withNet(next, get()) }),'],
      ['через withOrgNet (Б-281)', 'hackG: () => set(withOrgNet(next, get())),'],
    ];
    for (const [label, body] of styles) {
      expect(touchesNet({ name: 'hack', body }), `не пойман стиль: ${label}`).toBe(true);
    }
    // and does not fire on reading the network
    expect(touchesNet({ name: 'r', body: 'const x = get().net.stations;' })).toBe(false);
    // and is not confused by the word net in a comment
    expect(touchesNet({ name: 'c', body: '// тут про net: ничего не пишем\n  return 1;' })).toBe(false);
  });
});
