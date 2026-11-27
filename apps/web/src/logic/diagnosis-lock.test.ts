/**
 * Замок на СТОП-фазу диагноза: сеть в ней изменить нельзя НИКАКИМ путём.
 *
 * Почему тест устроен так, а не «подёргаем пару экшенов». Замок вставлялся
 * руками в мутирующие экшены, и первая версия пропустила три: `loadFromTask`
 * (подмена задачи), `loadNet` («Мои сети») и `setLabel`. Первые два — полноценный
 * обход СТОП-фазы: игрок, не назвав причину провала, подменял сеть целиком.
 *
 * Поэтому проверка идёт НЕ по списку «что я помню», а по РАЗБОРУ исходника:
 * каждый экшен, который трогает сеть (зовёт `withNet` или пишет `net:`), обязан
 * либо содержать замок, либо быть в явном списке разрешённой косметики. Новый
 * 17-й путь правки сети упадёт здесь сам, без участия человека — счётчик или
 * поимённый список «известных экшенов» этого не дают.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const STORE = join(here, '..', 'sandbox-store.ts');

/**
 * Косметика, которой разрешено работать в фазе диагноза: не меняет ни физику,
 * ни валидацию, ни числа прогона. Каждая запись — осознанное решение, а не
 * «забыли»: метка узла и его позиция на схеме не влияют на результат.
 *
 * `setBusiness` (шаг 4 связки с GPI) сюда добавлен по тому же основанию:
 * название, направление, результат, приёмка и видимость клиенту — ТЕКСТЫ. Ни
 * одно число прогона от них не зависит, и запрещать их в фазе диагноза значило
 * бы мешать формулировать причину провала теми же словами, которыми её потом
 * покажут руководителю. Что это действительно косметика, проверяет не список, а
 * тест ниже: тело экшена не имеет права упоминать физические поля.
 */
// У2: setParamMark — метка «замер/условно/интервью» и вилка числа; физику не меняет (param-marks.test.ts:
// «метки — не физика: сеть движка и хэш сценария те же»), как setBusiness
// П10: отдел шага — орг-структура, не физика (как setBusiness); «по содержимому» ниже это стережёт
// Б-281: подпись отдела — как имя шага (setLabel): правится по букве, мимо истории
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

/** Убирает комментарии — иначе слово из пояснения считается кодом. */
function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
}

/**
 * Экшен трогает сеть, если зовёт `withNet` ИЛИ где-либо в его теле присваивается
 * поле `net:`.
 *
 * 🔴 Верификатор пробил первую версию детектора тремя реалистичными стилями:
 *   set((s) => ({ net: … }))             — апдейтер функцией: `set((` не матчился
 *   const apply = n => { set({net:n}) }  — запись во вложенной функции
 *   set({ origin: {…}, net: … })         — вложенный объект ДО поля: `[^}]*` не шагает через `}`
 * Поэтому проверяем не форму вызова, а сам факт присваивания. Ложное
 * срабатывание дешевле пропуска: лишний замок безвреден, пропущенный путь
 * правки — это обход СТОП-фазы.
 */
/**
 * Вырезает аргументы всех вызовов `set(...)` со сбалансированными скобками.
 *
 * Так детектор смотрит именно на ЗАПИСЬ состояния, а не на любое упоминание
 * поля: `saveNet` передаёт `net: get().net` в Dexie и сеть не меняет — считать
 * его мутирующим значило бы требовать замок там, где менять нечего.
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
  // Б-281: и любая обёртка «with…Net(» (withOrgNet — правка орг-структуры в историю ↶/↷)
  if (/\bwith\w*Net\(/.test(body)) return true;
  return setCalls(body).some((arg) => /(^|[{,(\s])net\s*:/.test(arg));
}

/**
 * Правит ли экшен ФИЗИКУ, а не только метку/позицию.
 *
 * Белый список косметики обязан проверяться по СОДЕРЖИМОМУ: верификатор дописал
 * в `setLabel` правку `serviceMean` и `servers` — протащил изменение физики мимо
 * СТОП-фазы — и тест остался зелёным, потому что смотрел лишь на отсутствие
 * `withNet(`.
 */
const PHYSICS_FIELDS = [
  'serviceMean', 'serviceCv', 'servers', 'inputCap', 'lambda',
  'profile', 'prob', 'forks', 'joins', 'retry',
  /**
   * Ф50-Б3: пул людей — тоже физика. Без этих полей «косметический» экшен мог бы
   * переставить навык или снять смену (то есть изменить мощность системы) и
   * пройти мимо СТОП-фазы — ровно тот обход, ради которого замок и написан.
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
    // регрессия на конкретные промахи: подмена задачи и загрузка своей сети
    // Б-281: смысловые правки отделов и дохода (бывший editOrg) — заперты поимённо
    for (const name of ['loadFromTask', 'loadNet', 'importJson', 'applyPreset', 'undo', 'reset',
      'orgAddDepartment', 'orgRemoveDepartment', 'orgUpdateRole', 'orgSetPersonDepartment', 'orgSetPersonIncome']) {
      const a = actions.find((x) => x.name === name);
      expect(a, `экшен ${name} исчез — проверь, не переименован ли`).toBeDefined();
      expect(a!.body.includes('netEditBlocked()'), `${name} без замка`).toBe(true);
    }
  });

  it('замок читает фазу ГЛАВНОГО стора, а не локальный флаг', () => {
    // локальный флаг рассинхронизировался бы с фазой задачи — а именно она
    // определяет, был ли уже дан диагноз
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
   * 🔴 Ревью Ф50-Б3: список PHYSICS_FIELDS не проверялся НИЧЕМ — `touchesPhysics`
   * вызывается только по белому списку косметики, а те три экшена этих слов не
   * содержат. Мутация «убрать skills из списка» не роняла ни одного теста, то
   * есть замок был декоративным ровно там, где охраняет физику пула.
   */
  it('список физики СОДЕРЖИТ поля, без которых косметика протащит изменение', () => {
    /*
     * 🔴 Первая версия этого замка перебирала сам PHYSICS_FIELDS — и потому была
     * декорацией: удаление поля из списка просто убирало его из цикла, и тест
     * оставался зелёным. Обязательный состав проверяется ЯВНЫМ перечислением.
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
    // и не срабатывает на невинном теле — иначе «ловит всё» означало бы «ловит ничего»
    expect(touchesPhysics({ name: 'r', body: 'r: (id, label) => { set({ net: { ...n, label } }); },' })).toBe(false);
  });

  it('детектор ловит ВСЕ стили записи сети, которыми его пробивали', () => {
    /*
     * Положительный контроль на сам детектор. Без него «все экшены заперты»
     * означало бы лишь «детектор ничего не нашёл» — и тест был бы декорацией.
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
    // и не срабатывает на чтении сети
    expect(touchesNet({ name: 'r', body: 'const x = get().net.stations;' })).toBe(false);
    // и не путается на слове net в комментарии
    expect(touchesNet({ name: 'c', body: '// тут про net: ничего не пишем\n  return 1;' })).toBe(false);
  });
});
