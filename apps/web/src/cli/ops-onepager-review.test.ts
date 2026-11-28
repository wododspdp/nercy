/**
 * Owner-page regressions, each first reproduced by this file:
 *   1. `--metric profit` with training prices — no money on the page ("no business prices").
 *   2. names — by words of the label: grammatical cases, surname alone, initials, Latin script, a name inside a department name.
 *   3. business labels (steps, departments, process) — the stop-list whitelist; a dropped line gets an honest note.
 *   4. a contractor counterparty → the generic contractor role by substitution, not by dropping the line.
 *   6. stop-list: CV in any case, "coefficient of variation", "replication", "per time unit" (in Russian), a .json file named in Cyrillic.
 * The input is the real car-service case (labels renamed with business words) and a real run.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { opsOnePager, voiLabel, type OnePagerArgs } from './ops-onepager.js';
import { loadNet } from './ops-more.js';
import { SANDBOX_SINK, type SandboxNet } from '../logic/sandbox.js';
import { leakContext, leverOwnerName, ownerLeaks, roleAliases, roleAnonymizer } from '../logic/owner-page.js';

const CASES = fileURLToPath(new URL('../../../../docs/cases/', import.meta.url));
const W = { replications: 2, seed: 1, warmup: 100, horizon: 1500 };
const AUTO = join(CASES, 'autoservice/model.json');
const autoText = readFileSync(AUTO, 'utf8');
const args = (extra: Partial<OnePagerArgs> = {}): OnePagerArgs => ({ net: AUTO, vs: [], out: '-', ...W, voiBudget: 0, ...extra });

/** Model with people: first name with surname, a department with a name, a contractor company. */
const PEOPLE: SandboxNet = {
  source: { lambda: 0.5, cv: 1, route: 'S1' },
  stations: [
    { id: 'S1', label: 'Приём заказа', serviceMean: 1, serviceCv: 1, servers: 1, staffedBy: 'pool', out: [{ to: SANDBOX_SINK, prob: 1 }] },
    { id: 'S2', label: 'Разбор CV кандидата', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] },
  ],
  resources: [
    { id: 'r1', label: 'Марина Соколова', skills: { S1: 1 }, department: 'd1' },
    { id: 'r2', label: 'Олег', skills: { S1: 1 } },
    { id: 'c1', label: 'Доставка', skills: { S1: 1 }, external: { party: 'ООО Ромашка' } },
  ],
  departments: [{ id: 'd1', title: 'Отдел Марины' }],
} as SandboxNet;

describe('ревью п.2: имена — по словам подписи, не точной строкой', () => {
  const A = roleAnonymizer(PEOPLE);
  const ctx = leakContext([PEOPLE]);
  const FORMS = ['Позвонили Марине', 'Ждут Марину', 'У Марины отпуск', 'Отчёт Соколовой', 'Соколова на смене', 'Звонит М. Соколова', 'Соколова М. В. проверяет', 'Marina on duty', 'Sokolova checks', 'Олегу передали', 'Отдел Марины'];
  it.each(FORMS)('«%s» — в замене имя уходит, в фильтре ловится', (t) => {
    expect(A(t)).not.toMatch(/Марин|Соколов|Marin|Sokolov|Олег|М\. |М\. В\./u);
    expect(ownerLeaks(t, ctx).some((l) => l.kind === 'name'), t).toBe(true);
  });
  it('обычные слова и названия не трогаются', () => {
    for (const t of ['Приём заказа', 'Мойка и выдача', 'Маринад для шашлыка', 'сотрудник «Цех»', 'Дольше всего ждут на «Разбор CV кандидата»']) {
      expect(A(t)).toBe(t);
      expect(ownerLeaks(t, ctx), t).toEqual([]);
    }
  });
  it('фамилия на -ов: «Иван Петров» → «Петрова», «Петровым» ловятся (основы «петр»/«петров» — по префиксу); строчное «марина» — не имя', () => {
    const N = { ...PEOPLE, resources: [...(PEOPLE.resources ?? []), { id: 'p1', label: 'Иван Петров', skills: { S1: 1 } }] } as SandboxNet;
    const B = roleAnonymizer(N); const cx = leakContext([N]);
    for (const t of ['Нет Петрова', 'Говорили с Петровым']) {
      expect(B(t), t).not.toMatch(/Петров/u);
      expect(ownerLeaks(t, cx).some((l) => l.kind === 'name'), t).toBe(true);
    }
    for (const t of ['Яхты стоят в марине', 'причал и марина']) {
      expect(B(t), t).toBe(t);
      expect(ownerLeaks(t, cx), t).toEqual([]);
    }
  });
  it('подпись-должность из слов бизнеса («Мастер-приёмщик» при шаге «Контроль мастера») — целиком узнаётся, по одному слову — нет', () => {
    const N = { ...PEOPLE, stations: [...PEOPLE.stations, { id: 'S3', label: 'Контроль мастера', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] }], resources: [...(PEOPLE.resources ?? []), { id: 'm1', label: 'Мастер-приёмщик', skills: { S3: 1 } }] } as SandboxNet;
    const B = roleAnonymizer(N);
    expect(B('Мастер-приёмщик на вызове')).not.toMatch(/Мастер|приёмщик/u);
    for (const t of ['Мастер проверяет', 'приёмщик на месте', 'Контроль мастера']) expect(B(t), t).toBe(t);
  });
  it('отдел, в названии которого имя (падеж), — не роль; рычаг с таким человеком — без имени', () => {
    expect(roleAliases(PEOPLE).get('r1')).not.toMatch(/Марин/u);
    const nm = leverOwnerName({ label: 'Марина работает 12–21', ops: [{ resource: 'r1', hours: [[12, 21]], daily: true, mode: 'present' }] }, PEOPLE);
    expect(nm).not.toBeNull();
    expect(nm).not.toMatch(/Марин/u);
    expect(nm).toMatch(/: смена 12–21$/u);
  });
});

describe('ревью п.4: подрядчик — заменой на роль', () => {
  it('«ООО Ромашка» → «Подрядчик», строка остаётся (фильтру снимать нечего)', () => {
    const A = roleAnonymizer(PEOPLE);
    const line = A('Дольше всего ждут ответа ООО Ромашка');
    expect(line).toMatch(/Подрядчик/u);
    expect(line).not.toMatch(/Ромашк/u);
    expect(ownerLeaks(line, leakContext([PEOPLE]))).toEqual([]);
  });
});

/** Car service with business-word labels that look like tool terms. */
function bizzWords(): string {
  const d = JSON.parse(autoText) as { manifest: { title: string }; model: { stations: Array<{ id: string; label: string }>; departments: Array<{ id: string; title: string }> } };
  d.manifest.title = 'Горизонт';
  const lbl: Record<string, string> = { LIFT_REP: 'Ремонт движка', LIFT_TO: 'Прогрев двигателя', DIAG: 'Подбор модели авто', RECV: 'Запись через iPhone', TIRE: 'Заявки с site.ru' };
  for (const s of d.model.stations) if (lbl[s.id] !== undefined) s.label = lbl[s.id]!;
  for (const x of d.model.departments) if (x.id === 'shop') x.title = 'Корпус Б-2';
  return JSON.stringify(d);
}

describe('ревью п.3: подписи бизнеса — белый список, снятое — с пометкой', () => {
  it('автосервис «Горизонт»: «Ремонт движка», «Прогрев двигателя», «модели авто», «Корпус Б-2», iPhone, site.ru — на странице, ничего не снято', async () => {
    const text = bizzWords();
    const doc = await opsOnePager({ text, file: AUTO }, [], { ...args(), net: AUTO });
    expect(doc.status, JSON.stringify(doc.errors)).toBe('ok');
    const r = doc.result!;
    expect(r.dropped, JSON.stringify(r.dropped)).toEqual([]);
    expect(r.title).toBe('Горизонт');
    expect(r.markdown).toMatch(/Ремонт движка/u);
    expect(r.markdown).toMatch(/Прогрев двигателя|Подбор модели авто/u);
    // the tool's own words are still caught
    const ctx = leakContext([(loadNet(text) as { net: SandboxNet }).net]);
    expect(ownerLeaks('Расчёт по модели на горизонте прогона', ctx).length).toBeGreaterThan(0);
    expect(ownerLeaks('Дольше всего ждут на «Ремонт движка»', ctx)).toEqual([]);
  }, 300_000);
});

describe('ревью п.1: --metric profit при учебных ценах — денег нет', () => {
  it('автосервис (цены выручки/ставок — учебные): ни одной суммы в «Что предлагаем», честное «нет цен бизнеса»', async () => {
    const v = join(CASES, 'autoservice/out/variant-hire_mech.json');
    const doc = await opsOnePager({ text: autoText, file: AUTO }, [{ text: readFileSync(v, 'utf8'), file: v }], args({ vs: [{ file: v }], metric: 'profit' }));
    expect(doc.status, JSON.stringify(doc.errors)).toBe('ok');
    const offer = doc.result!.sections.find((s) => s.title === 'Что предлагаем')!.lines.join('\n').replace(/ Цена изменения — [^.]*\(ваша оценка\)\./gu, ''); // the price of the change is the customer's estimate, not training prices
    expect(offer).not.toMatch(/RUB|₽|\$|прибыл/u);
    expect(offer).toMatch(/нет цен бизнеса/u);
    expect(doc.warnings.some((w) => w.code === 'W_ONEPAGER_MONEY')).toBe(true);
  }, 300_000);
});

describe('бэклог 6: стоп-лист — термины инструмента', () => {
  const ctx = leakContext([PEOPLE]);
  it.each(['разброс CV 0,3', 'разброс cv 0,3', 'коэффициент вариации 0,3', 'пять повторов', 'заявок за единицу времени', 'файл Журнал заявок.json'])('«%s» ловится', (t) => {
    expect(ownerLeaks(t, ctx).filter((l) => l.kind === 'term').length, t).toBeGreaterThan(0);
  });
});

describe('ревью п.8: id человека, совпавший с обычным словом, — не внутри подписей бизнеса', () => {
  const N: SandboxNet = {
    source: { lambda: 0.5, cv: 1, route: 'S1' },
    stations: [{ id: 'S1', label: 'Осмотр мастер-приёмщиком', serviceMean: 1, serviceCv: 1, servers: 1, staffedBy: 'pool', out: [{ to: SANDBOX_SINK, prob: 1 }] }],
    resources: [{ id: 'мастер', label: 'Иван Петров', skills: { S1: 1 }, department: 'd1' }],
    departments: [{ id: 'd1', title: 'Цех, старший мастер' }],
  } as SandboxNet;
  const A = roleAnonymizer(N);
  it('подпись шага и отдела с этим словом — как есть', () => {
    expect(A('Дольше всего ждут на «Осмотр мастер-приёмщиком»')).toBe('Дольше всего ждут на «Осмотр мастер-приёмщиком»');
    expect(A('Отдел «Цех, старший мастер» перегружен')).toBe('Отдел «Цех, старший мастер» перегружен');
  });
  it('вне подписей id по-прежнему заменяется ролью', () => {
    expect(A('мастер на смене')).toBe(`${roleAliases(N).get('мастер')!} на смене`);
    expect(roleAliases(N).get('мастер')).not.toBe('мастер');
    expect(A('Иван Петров и мастер на «Осмотр мастер-приёмщиком»')).toMatch(/«Осмотр мастер-приёмщиком»$/u);
    expect(A('Иван Петров и мастер на «Осмотр мастер-приёмщиком»')).not.toMatch(/Петров|и мастер/u);
  });
});

describe('ревью п.9: «что замерить» — без внутреннего id варианта', () => {
  it('известный вариант — по названию, неизвестный — «другой вариант», не «v3»', () => {
    const f = voiLabel(['как сейчас', 'Четвёртый механик']);
    expect(f('v0')).toBe('как сейчас');
    expect(f('v1')).toBe('Четвёртый механик');
    expect(f('v3')).toBe('другой вариант');
    expect(f('x7')).toBe('другой вариант');
    expect(f('nv1')).toBe('другой вариант');
  });
});
