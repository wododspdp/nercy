/**
 * Ф54 п.3 — ЗАМКИ НА ЭКРАН задач по замеренным данным бизнеса.
 *
 * ЗАМЕР ПЕРЕД ПРАВКОЙ: грепом по `apps/web/src` единственным потребителем
 * `BUSINESS_TASKS` был собственный тест логики. Четыре задачи существовали и
 * были недостижимы человеку — «код есть» ≠ «видно».
 *
 * Что здесь заперто и чего НЕ проверяет `logic/business-tasks.test.ts`:
 *   • ПРОИСХОЖДЕНИЕ каждого числа видно СЛОВОМ (замер против условного) —
 *     инвариант пакета «смешивать их молча запрещено» живёт на экране;
 *   • ГРАНИЦЫ кейса напечатаны, а не подразумеваются;
 *   • напечатаны ВСЕ входные данные, без которых ответ не посчитать (доли
 *     ветвлений потока, смены, параметры сцен) — иначе задача нерешаема и
 *     «неверно» означает недостачу данных, а не незнание;
 *   • вердикт на экране РАЗЛИЧАЕТ верный ответ и правдоподобно-неверный.
 *
 * Видимость проверяется `visibleText` (без содержимого `<details>` и без
 * атрибутов): `toContain` по полной разметке к разнице слеп по построению.
 */
import { describe, it, expect } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { visibleText } from './Why.js';
import { BusinessTaskView } from './BusinessPanel.js';
import {
  BUSINESS_TASKS, checkBusiness, shiftCapacityHours,
  type BusinessTask, type BusinessVerdict, type TransitTask, type LoadTask,
} from '../logic/business-tasks.js';

const noop = (): void => undefined;

function render(task: BusinessTask, verdicts: BusinessVerdict[] | null = null): string {
  return renderToStaticMarkup(createElement(BusinessTaskView, {
    task, answers: {}, verdicts, onAnswer: noop, onCheck: noop, onReset: noop,
  }));
}

const vis = (task: BusinessTask, v: BusinessVerdict[] | null = null): string => visibleText(render(task, v));

/**
 * Текст, как его ПРОЧИТАЕТ человек: пробелы схлопнуты (React ставит границу
 * тега между подписью и числом), сущности развёрнуты обратно.
 *
 * 🔴 Про сущности: разбор задачи начинается со слов «ρ > 1», и React отдаёт это
 * как `&gt;`. Замок, сравнивающий с исходной строкой, краснел бы НЕ ПОТОМУ, что
 * строки нет на экране, — то есть врал бы про предмет проверки.
 */
const tight = (s: string): string => s
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
  .replace(/&#(?:39|x27);/g, "'").replace(/&amp;/g, '&')
  .replace(/\s+/g, ' ');

const byId = (id: string): BusinessTask => {
  const t = BUSINESS_TASKS.find((x) => x.id === id);
  if (!t) throw new Error(`нет задачи ${id}`);
  return t;
};
const load = byId('b4-sales-demand-vs-shifts') as LoadTask;
const leg = byId('b1-leg-road-or-station') as TransitTask;

describe('сцена не вырождена: задачи есть и они разного вида', () => {
  it('четыре задачи, среди них и транзитные, и нагрузочная', () => {
    expect(BUSINESS_TASKS).toHaveLength(4);
    expect(BUSINESS_TASKS.filter((t) => t.kind === 'transit')).toHaveLength(3);
    expect(BUSINESS_TASKS.filter((t) => t.kind === 'load')).toHaveLength(1);
  });

  it('и там ЕСТЬ оба вида чисел — иначе различать их было бы не за чем', () => {
    const kinds = new Set(BUSINESS_TASKS.flatMap((t) => t.figures.map((f) => f.kind)));
    expect([...kinds].sort()).toEqual(['замер', 'условное']);
  });
});

describe('🔴 каждая задача целиком доезжает до экрана', () => {
  for (const task of BUSINESS_TASKS) {
    it(`«${task.title}»: условие, все числа, все вопросы — на виду`, () => {
      const v = tight(vis(task));
      expect(v).toContain(task.title);
      // условие печатается целиком, а не первой строкой
      for (const line of task.narrative.split('\n').filter((l) => l.trim() !== '')) {
        expect(v, `строка условия пропала: ${line}`).toContain(tight(line));
      }
      for (const f of task.figures) {
        expect(v, `величина ${f.label} пропала`).toContain(f.label);
        expect(v, `значение ${f.label} пропало`).toContain(String(f.value));
        // первоисточник числа — часть самого числа: без него «замер» это слово
        expect(v, `источник ${f.label} пропал`).toContain(f.source);
      }
      for (const q of task.questions) expect(v, `вопрос ${q.id} пропал`).toContain(q.prompt);
    });

    it(`«${task.title}»: ГРАНИЦЫ кейса напечатаны, а не подразумеваются`, () => {
      const v = tight(vis(task));
      expect(task.boundaries.length, 'пустой список границ запрещён пакетом').toBeGreaterThan(0);
      for (const b of task.boundaries) expect(v, `граница пропала: ${b}`).toContain(tight(b));
    });
  }
});

describe('🔴 замер против условного: различие ВИДНО СЛОВОМ, а не значком и не цветом', () => {
  /**
   * 🔴 ЭТОТ ЗАМОК БЫЛ СЛЕП, И ЭТО ПОКАЗАЛА МУТАЦИЯ. Первая версия проверяла
   * `toContain('УСЛОВНОЕ')` — и ПЕРЕЖИЛА мутацию «печатать все числа как
   * замер»: слово «УСЛОВНОЕ» стоит ещё и в тексте условия задачи («Поток 30
   * отправлений в сутки — УСЛОВНОЕ число»). Присутствие слова на экране не
   * значит, что помечено ТО САМОЕ число.
   *
   * Поэтому считается КОЛИЧЕСТВО пометок и сверяется с составом задачи. Подмена
   * пометки у одного числа меняет оба счёта сразу.
   */
  const times = (hay: string, needle: string): number => hay.split(needle).length - 1;

  for (const task of BUSINESS_TASKS) {
    it(`«${task.title}»: пометок ровно столько, сколько чисел каждого рода`, () => {
      const v = vis(task);
      const measured = task.figures.filter((f) => f.kind === 'замер').length;
      const assumed = task.figures.filter((f) => f.kind === 'условное').length;
      expect(times(v, '📏 ЗАМЕР')).toBe(measured);
      expect(times(v, '~ УСЛОВНОЕ')).toBe(assumed);
    });
  }

  it('🔴 сцена не вырождена: есть задача СМЕШАННОГО состава', () => {
    // если бы у всех задач числа были одного рода, счёт выше зеленел бы и на
    // экране, который печатает одно слово на всех
    expect(leg.figures.some((f) => f.kind === 'замер')).toBe(true);
    expect(leg.figures.some((f) => f.kind === 'условное')).toBe(true);
  });

  it('🔴 счёт замеренных из общего числа — на виду (иначе «часть» это оценка)', () => {
    const measured = leg.figures.filter((f) => f.kind === 'замер').length;
    expect(tight(vis(leg))).toContain(`Замеренных ${measured} из ${leg.figures.length}`);
  });

  it('у задачи, где всё замерено, слова «условное» нет', () => {
    expect(load.figures.every((f) => f.kind === 'замер')).toBe(true);
    expect(vis(load)).not.toContain('УСЛОВНОЕ');
  });
});

describe('🔴 задача обязана быть РЕШАЕМОЙ: всё нужное для счёта — на экране', () => {
  it('нагрузочная: ВСЕ доли ветвлений и все τ, включая те, чего нет в легенде', () => {
    const v = tight(vis(load));
    // легенда не называет доли дожимов — без них спрос на труд не посчитать
    for (const n of load.flow) {
      expect(v, `узла ${n.id} нет на экране`).toContain(n.id);
      expect(v, `τ узла ${n.id} нет на экране`).toContain(String(n.tauHours));
      for (const e of n.out) {
        expect(v, `доля ${n.id}→${e.to} пропала`).toContain((e.prob * 100).toFixed(4) + '%');
      }
    }
  });

  it('🔴 «люди или робот» видно у КАЖДОГО узла — от этого зависит ответ', () => {
    const v = vis(load);
    expect(load.flow.some((n) => n.pool)).toBe(true);
    expect(load.flow.some((n) => !n.pool)).toBe(true);
    expect(v).toContain('люди из пула');
    expect(v).toContain('робот');
    expect(v).toContain('людей не занимает');
  });

  it('смены: каждый человек, его часы и СУММА мощности', () => {
    const v = tight(vis(load));
    for (const s of load.shifts) {
      expect(v, `смены ${s.label} нет`).toContain(s.label);
      expect(v).toContain(String(s.hoursPerDay * s.daysPerWeek));
    }
    expect(v).toContain(shiftCapacityHours(load.shifts).toFixed(1));
  });

  it('транзитная: параметры сцен числами (λ, приборы, среднее и cv дороги)', () => {
    for (const task of BUSINESS_TASKS.filter((t): t is TransitTask => t.kind === 'transit')) {
      const v = tight(vis(task));
      for (const [name, net] of Object.entries(task.scenes)) {
        expect(v, `сцены ${name} нет`).toContain(name);
        expect(v).toContain(`λ=${net.source.lambda}`);
        for (const st of net.stations) expect(v, `станции ${st.id} нет`).toContain(st.id);
        for (const tr of net.transits ?? []) {
          expect(v, `дороги ${tr.id} нет`).toContain(`${tr.id}: ср=${tr.meanTime}, cv=${tr.cv}`);
        }
      }
    }
  });

  it('🔴 сцена БЕЗ дороги названа словами, а не пустой ячейкой', () => {
    // «дороги нет» — это факт сцены, ради которого задача и построена;
    // пустое место читалось бы как «забыли напечатать»
    const noRoad = Object.values(leg.scenes).find((n) => (n.transits ?? []).length === 0);
    expect(noRoad, 'в задаче «дорога или станция» обязана быть сцена без дороги').toBeDefined();
    expect(vis(leg)).toContain('дороги нет');
  });

  it('правило допуска названо ДО ответа — иначе «неверно» читается как произвол', () => {
    expect(vis(leg)).toContain('2·SD между репликациями');
    expect(vis(load)).toContain('±10 % эталона');
  });
});

describe('🔴 вердикт на экране РАЗЛИЧАЕТ верный ответ и правдоподобно-неверный', () => {
  // эталон считает движок/уравнения задачи, не автор теста
  const truth = checkBusiness(load, {});
  const right: Record<string, number> = {};
  const wrong: Record<string, number> = {};
  for (const t of truth) {
    right[t.question] = t.expected;
    // соседнее правдоподобное: та же величина, промах за полосой допуска
    wrong[t.question] = t.expected + t.band * 2 + 1;
  }

  it('сцена не вырождена: эталоны конечны и полосы допуска положительны', () => {
    expect(truth.length).toBeGreaterThan(0);
    for (const t of truth) {
      expect(Number.isFinite(t.expected)).toBe(true);
      expect(t.band).toBeGreaterThan(0);
    }
  });

  it('🔴 верные ответы → «Сошлось N из N» на экране', () => {
    const v = checkBusiness(load, right);
    expect(v.every((x) => x.ok)).toBe(true);
    expect(tight(vis(load, v))).toContain(`Сошлось ${v.length} из ${v.length}`);
  });

  it('🔴 соседние правдоподобные → «Сошлось 0 из N», а не молчание', () => {
    const v = checkBusiness(load, wrong);
    expect(v.every((x) => !x.ok)).toBe(true);
    expect(tight(vis(load, v))).toContain(`Сошлось 0 из ${v.length}`);
  });

  it('🔴 в вердикте видны ЭТАЛОН и ПОЛОСА ДОПУСКА, а не только ✅/❌', () => {
    const v = checkBusiness(load, right);
    const t = tight(vis(load, v));
    for (const x of v) {
      expect(t, `эталона вопроса ${x.question} нет`).toContain(x.expected.toPrecision(4));
      expect(t, `полосы вопроса ${x.question} нет`).toContain(x.band.toPrecision(3));
    }
  });

  it('пропущенный ответ назван словами, а не пустой ячейкой', () => {
    const v = checkBusiness(load, {});
    expect(Number.isFinite(v[0]!.actual)).toBe(false);
    expect(vis(load, v)).toContain('не введён');
  });

  it('разбор появляется ТОЛЬКО после ответа — до него он и есть ответ', () => {
    expect(render(load, null)).not.toContain('business-lesson');
    expect(tight(vis(load, checkBusiness(load, right)))).toContain(tight(load.lesson));
  });
});
