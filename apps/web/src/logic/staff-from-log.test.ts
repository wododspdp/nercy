/**
 * Locks on "people from the log".
 *
 * The truth of the scene is set by hand, so every number here can be checked on paper:
 * no expected result is taken from the module itself (otherwise the test would agree
 * with any product error).
 */
import { describe, it, expect } from 'vitest';
import { parseLog } from './import-log.js';
import type { LogRecord } from './import-log.js';
import {
  staffFromLog, occupancy, crossDirectionCount,
  MULTITASK_MIX_THRESHOLD, PARTIAL_WINDOW_THRESHOLD, MIN_SKILL_OBSERVATIONS,
} from './staff-from-log.js';

function rec(o: Partial<LogRecord> & { arrival: number }): LogRecord {
  return { node: 'ПРОДАЖИ', censored: false, ...o };
}

/** A job with an interval: start, end and the computed duration — as the parser returns it. */
function work(who: string, node: string, start: number, end: number): LogRecord {
  return { node, resource: who, arrival: start, start, end, service: end - start, lead: end - start, censored: false };
}

/**
 * A scene with a KNOWN truth:
 *   Anya  — 5 jobs in a row, back to back: [0,2] [2,4] [4,6] [6,8] [8,10]
 *   Boris — 3 overlapping:                 [0,6] [1,7] [2,8]
 *   Vera  — 2 jobs with no start-of-work moment at all
 * Observation window: 0…10.
 */
function scene(): LogRecord[] {
  return [
    work('Аня', 'ПРОДАЖИ', 0, 2), work('Аня', 'ПРОДАЖИ', 2, 4), work('Аня', 'ПРОДАЖИ', 4, 6),
    work('Аня', 'ПРОДАЖИ', 6, 8), work('Аня', 'ПРОДАЖИ', 8, 10),
    work('Борис', 'ПРОДАЖИ', 0, 6), work('Борис', 'ПРОДАЖИ', 1, 7), work('Борис', 'ПРОДАЖИ', 2, 8),
    rec({ arrival: 1, resource: 'Вера' }), rec({ arrival: 3, resource: 'Вера' }),
  ];
}

const WINDOW = { from: 0, to: 10 };

describe('Ф50-Б0 занятость: два разных числа, а не одно', () => {
  it('последовательный работник: занятость 100%, нагрузка 100%, в руках ровно одно дело', () => {
    const s = staffFromLog(scene(), { window: WINDOW });
    const anya = s.members.find((m) => m.id === 'Аня')!;
    expect(anya.busyShare).toBeCloseTo(1, 12);       // the union [0,10] = 10 of 10
    expect(anya.workloadShare).toBeCloseTo(1, 12);   // the sum 5×2 = 10 of 10
    expect(anya.meanConcurrentBusy).toBeCloseTo(1, 12);
    expect(anya.maxConcurrent).toBe(1);
    expect(anya.multitaskShare).toBeCloseTo(0, 12);
  });

  it('🔴 МУТАЦИЯ-РЕПРО: сумма вместо объединения. У многозадачного они РАЗНЫЕ числа', () => {
    const s = staffFromLog(scene(), { window: WINDOW });
    const boris = s.members.find((m) => m.id === 'Борис')!;
    // the union [0,8] = 8 → 0.8; the sum 6+6+6 = 18 → 1.8
    expect(boris.busyShare).toBeCloseTo(0.8, 12);
    expect(boris.workloadShare).toBeCloseTo(1.8, 12);
    // if busyShare were computed as a sum it would be 1.8 — i.e. "busy 180% of the time"
    expect(boris.busyShare).toBeLessThanOrEqual(1);
    expect(boris.workloadShare).toBeGreaterThan(1); // and this is NOT an error: it is parallel work
    // the ratio = the mean number of jobs in hand
    expect(boris.meanConcurrentBusy).toBeCloseTo(18 / 8, 12);
  });

  it('доля времени с ≥2 делами: у Бориса перекрытие [1,7] = 6 из 8 занятых', () => {
    const s = staffFromLog(scene(), { window: WINDOW });
    const boris = s.members.find((m) => m.id === 'Борис')!;
    expect(boris.multitaskShare).toBeCloseTo(6 / 8, 12);
    expect(boris.maxConcurrent).toBe(3);
  });
});

describe('Ф50-Б0 переключения: только те взятия, когда руки уже заняты', () => {
  it('🔴 МУТАЦИЯ-РЕПРО: «все старты» дали бы 5 у Ани и 3 у Бориса — верно 0 и 2', () => {
    const s = staffFromLog(scene(), { window: WINDOW });
    expect(s.members.find((m) => m.id === 'Аня')!.interleavedStarts).toBe(0);
    expect(s.members.find((m) => m.id === 'Борис')!.interleavedStarts).toBe(2);
  });

  it('соглашение о совпадающих метках: конец одной = начало другой это НЕ параллельность', () => {
    // exactly back to back: [0,2] and [2,4]. A naive event order would count max=2 and one switch
    const o = occupancy([{ from: 0, to: 2 }, { from: 2, to: 4 }]);
    expect(o.max).toBe(1);
    expect(o.interleavedStarts).toBe(0);
    expect(o.union).toBeCloseTo(4, 12);
    expect(o.atLeast2).toBeCloseTo(0, 12);
  });

  it('вырожденные интервалы не дают ни времени, ни одновременности и не роняют счёт', () => {
    const o = occupancy([{ from: 1, to: 1 }, { from: 2, to: 1 }, { from: 0, to: 3 }]);
    expect(o.max).toBe(1);
    expect(o.union).toBeCloseTo(3, 12);
    expect(o.sum).toBeCloseTo(3, 12);
  });
});

describe('Ф50-Б0 диагноз смешения: наблюдаемое время ≠ время работы', () => {
  it('у многозадачного диагноз ЕСТЬ и несёт число', () => {
    const s = staffFromLog(scene(), { window: WINDOW });
    const boris = s.members.find((m) => m.id === 'Борис')!;
    const d = boris.diagnoses.find((x) => x.code === 'multitask-mixed');
    expect(d).toBeDefined();
    expect(d!.detail).toBeCloseTo(2.25, 12);
    expect(d!.detail).toBeGreaterThan(MULTITASK_MIX_THRESHOLD);
  });

  it('🔴 ПОЛОЖИТЕЛЬНЫЙ КОНТРОЛЬ: у однозадачного диагноза НЕТ (иначе «все заперты» = «детектор всегда врёт»)', () => {
    const s = staffFromLog(scene(), { window: WINDOW });
    const anya = s.members.find((m) => m.id === 'Аня')!;
    expect(anya.diagnoses.find((x) => x.code === 'multitask-mixed')).toBeUndefined();
  });
});

describe('Ф50-Б0 «нет данных» — это NaN, а не ноль', () => {
  it('человек без момента взятия в работу: метрики NaN + диагноз, а не «занят 0%»', () => {
    const s = staffFromLog(scene(), { window: WINDOW });
    const vera = s.members.find((m) => m.id === 'Вера')!;
    expect(vera.handled).toBe(2);
    expect(vera.intervals).toBe(0);
    // a zero here would read as "perfectly free" — the most dangerous lie
    expect(Number.isNaN(vera.busyShare)).toBe(true);
    expect(Number.isNaN(vera.meanConcurrentBusy)).toBe(true);
    expect(vera.diagnoses.some((d) => d.code === 'no-service')).toBe(true);
  });
});

describe('Ф50-Б0 цензурирование: начатая и не закрытая занята до конца окна', () => {
  it('незакрытая заявка не исчезает из занятости', () => {
    const open: LogRecord = { node: 'ПРОДАЖИ', resource: 'Аня', arrival: 0, start: 0, censored: true };
    const s = staffFromLog([open], { window: WINDOW });
    const anya = s.members[0]!;
    expect(anya.busyShare).toBeCloseTo(1, 12); // [0,10] of a window of 10
    expect(anya.maxConcurrent).toBe(1);
  });
});

describe('Ф50-Б0 частичное присутствие в окне', () => {
  it('человек, работавший 2 из 10 единиц окна, помечен — его загрузку делить на всё окно нечестно', () => {
    const s = staffFromLog([work('Ольга', 'ПРОДАЖИ', 0, 2)], { window: WINDOW });
    const d = s.members[0]!.diagnoses.find((x) => x.code === 'partial-window');
    expect(d).toBeDefined();
    expect(d!.detail).toBeCloseTo(0.2, 12);
    expect(d!.detail).toBeLessThan(PARTIAL_WINDOW_THRESHOLD);
  });

  it('положительный контроль: работавший всё окно НЕ помечен', () => {
    const s = staffFromLog([work('Ольга', 'ПРОДАЖИ', 0, 10)], { window: WINDOW });
    expect(s.members[0]!.diagnoses.find((x) => x.code === 'partial-window')).toBeUndefined();
  });
});

describe('Ф50-Б0 квалификация: скорость по паре (человек, узел)', () => {
  it('быстрый и медленный на одном узле: относительная скорость 0.5 и 1.5 от среднего', () => {
    const recs: LogRecord[] = [];
    // 6 jobs of 1 for the fast one and 6 of 3 for the slow one, back to back, so as not to confuse it with multitasking
    for (let i = 0; i < 6; i++) recs.push(work('Быстрый', 'ПРОДАЖИ', i * 1, i * 1 + 1));
    for (let i = 0; i < 6; i++) recs.push(work('Медленный', 'ПРОДАЖИ', i * 3, i * 3 + 3));
    const s = staffFromLog(recs, { window: { from: 0, to: 18 } });
    const fast = s.members.find((m) => m.id === 'Быстрый')!.nodes[0]!;
    const slow = s.members.find((m) => m.id === 'Медленный')!.nodes[0]!;
    // ⚠ the expectation was CORRECTED: the baseline is computed WITHOUT the person
    // themselves. It used to be "(6×1+6×3)/12 = 2 → ×0.5", which compared a person with
    // themselves. Correct: for the fast one the baseline = 3 (others only), for the slow one = 1.
    expect(fast.serviceMean!.value).toBeCloseTo(1, 12);
    expect(fast.relSpeed).toBeCloseTo(1 / 3, 12);
    expect(slow.relSpeed).toBeCloseTo(3, 12);
  });

  it('при малом числе наблюдений относительная скорость НЕ показывается', () => {
    const recs = [work('Кто-то', 'ПРОДАЖИ', 0, 1), work('Кто-то', 'ПРОДАЖИ', 1, 2)];
    const s = staffFromLog(recs, { window: { from: 0, to: 2 } });
    const skill = s.members[0]!.nodes[0]!;
    expect(skill.serviceMean).toBeDefined();
    expect(skill.relSpeed).toBeUndefined(); // 2 observations are no reason to declare a person slow
  });

  it('🔴 база сравнения раздута многозадачным коллегой — это ПОМЕЧЕНО, иначе «×0.57» читается как оценка человека', () => {
    const recs: LogRecord[] = [];
    // Boris: 5 in a row of 2 each — honest observations
    for (let i = 0; i < 5; i++) recs.push(work('Борис', 'ПРОДАЖИ', i * 2, i * 2 + 2));
    // Anya: 5 overlapping of 6 each — her "service time" is inflated by parallelism
    for (let i = 0; i < 5; i++) recs.push(work('Аня', 'ПРОДАЖИ', i, i + 6));
    const s = staffFromLog(recs, { window: { from: 0, to: 11 } });
    const boris = s.members.find((m) => m.id === 'Борис')!.nodes[0]!;
    expect(boris.relSpeed).toBeLessThan(1);   // looks "fast"…
    expect(boris.baseMixed).toBe(true);       // …but only because the baseline is inflated
    expect(s.members.find((m) => m.id === 'Аня')!.diagnoses.some((d) => d.code === 'multitask-mixed')).toBe(true);
  });

  it('положительный контроль: когда все работали последовательно, пометки НЕТ', () => {
    const recs: LogRecord[] = [];
    for (let i = 0; i < 5; i++) recs.push(work('Борис', 'ПРОДАЖИ', i * 2, i * 2 + 2));
    for (let i = 0; i < 5; i++) recs.push(work('Аня', 'ПРОДАЖИ', 20 + i * 6, 20 + i * 6 + 6));
    const s = staffFromLog(recs, { window: { from: 0, to: 50 } });
    expect(s.members.find((m) => m.id === 'Борис')!.nodes[0]!.relSpeed).toBeLessThan(1);
    expect(s.members.find((m) => m.id === 'Борис')!.nodes[0]!.baseMixed).toBeUndefined();
  });

  it('🔴 ВТОРОЙ КОНЪЮНКТ: при нулевом среднем τ узла скорость не считается (а не ∞ на экране)', () => {
    // instant services: baseline = 0. The mutation "remove base > 0" gives Infinity/NaN
    const recs = Array.from({ length: 6 }, (_, i) => work('Кто-то', 'ПРОДАЖИ', i, i));
    const s = staffFromLog(recs, { window: { from: 0, to: 6 } });
    const skill = s.members[0]!.nodes[0]!;
    expect(skill.serviceMean!.value).toBe(0);
    expect(skill.relSpeed).toBeUndefined();
  });
});

describe('Ф50-Б0 🔴 живой замер поймал враньё панели: «нет длительности» ≠ «одно наблюдение»', () => {
  it('одно наблюдение с длительностью: withDuration=1, а не 0', () => {
    const s = staffFromLog([work('Аня', 'ЛОГИСТИКА', 3, 9)], { window: { from: 0, to: 10 } });
    const skill = s.members[0]!.nodes[0]!;
    expect(skill.withDuration).toBe(1);      // the duration EXISTS
    expect(skill.serviceMean).toBeUndefined(); // but an interval cannot be built from one point
  });

  it('положительный контроль: длительности нет вовсе → withDuration=0', () => {
    const s = staffFromLog([rec({ arrival: 1, resource: 'Аня' })], { window: { from: 0, to: 10 } });
    expect(s.members[0]!.nodes[0]!.withDuration).toBe(0);
  });
});

describe('Ф50-Б0 нестандартизованность: один человек на нескольких направлениях', () => {
  it('считается число людей, работающих больше чем на одном узле', () => {
    const recs = [
      work('Аня', 'ПРОДАЖИ', 0, 1), work('Аня', 'ЛОГИСТИКА', 1, 2),
      work('Борис', 'ПРОДАЖИ', 0, 1),
    ];
    const s = staffFromLog(recs, { window: { from: 0, to: 2 } });
    expect(crossDirectionCount(s)).toBe(1);
    expect(s.members.find((m) => m.id === 'Аня')!.nodes.map((n) => n.node).sort())
      .toEqual(['ЛОГИСТИКА', 'ПРОДАЖИ']);
  });
});

describe('Ф50-Б0 учёт: ничего не теряется молча', () => {
  it('с исполнителем + без исполнителя == всего записей', () => {
    const recs = [...scene(), rec({ arrival: 5 }), rec({ arrival: 6 })];
    const s = staffFromLog(recs, { window: WINDOW });
    expect(s.withResource + s.withoutResource).toBe(recs.length);
    expect(s.withoutResource).toBe(2);
    expect(s.members.reduce((a, m) => a + m.handled, 0)).toBe(s.withResource);
  });

  it('безымянные записи не сваливаются в «неизвестного сотрудника»', () => {
    const s = staffFromLog([rec({ arrival: 1 }), rec({ arrival: 2 })], { window: WINDOW });
    expect(s.members).toHaveLength(0);
    expect(s.diagnoses.some((d) => d.message.includes('Без исполнителя'))).toBe(true);
  });
});

/* ───────────── findings of an independent review ───────────── */

describe('Ф50-Б0 ревью BLOCKER-1: занятость по измеренным — знаменатель обязан быть назван', () => {
  it('99 заявок без момента взятия в работу + 1 с ним: диагноз называет ДЫРУ В ДАННЫХ, а не отпуск', () => {
    const recs: LogRecord[] = [work('Аня', 'ПРОДАЖИ', 0, 100)];
    for (let i = 0; i < 99; i++) recs.push(rec({ arrival: i, resource: 'Аня' }));
    const s = staffFromLog(recs, { window: { from: 0, to: 100 } });
    const m = s.members[0]!;
    expect(m.handled).toBe(100);
    expect(m.intervals).toBe(1);          // the denominator of occupancy
    expect(m.busyShare).toBeCloseTo(1, 12); // "busy 100%" — on ONE job out of a hundred
    const d = m.diagnoses.find((x) => x.code === 'partial-measured');
    expect(d).toBeDefined();
    expect(d!.detail).toBeCloseTo(0.01, 12);
    expect(d!.message).toContain('1 заявкам из 100');
  });

  it('положительный контроль: когда измерены ВСЕ, диагноза нет', () => {
    const s = staffFromLog([work('Аня', 'ПРОДАЖИ', 0, 5)], { window: { from: 0, to: 10 } });
    expect(s.members[0]!.diagnoses.find((x) => x.code === 'partial-measured')).toBeUndefined();
  });
});

describe('Ф50-Б0 ревью BLOCKER-2: незакрытый тикет достраивается до конца окна — и это ВИДНО', () => {
  it('один забытый в CRM тикет делает «занят 100%» — обязан быть счётчик и диагноз', () => {
    const recs: LogRecord[] = [];
    for (let i = 0; i < 5; i++) recs.push(work('Аня', 'ПРОДАЖИ', i, i + 0.5));
    recs.push({ node: 'ПРОДАЖИ', resource: 'Аня', arrival: 0, start: 0, censored: true });
    const s = staffFromLog(recs, { window: { from: 0, to: 1000 } });
    const m = s.members[0]!;
    expect(m.busyShare).toBeCloseTo(1, 12); // the physics is like that — but the caption is required
    expect(m.openTickets).toBe(1);
    expect(m.diagnoses.some((d) => d.code === 'censored')).toBe(true);
  });

  it('положительный контроль: все заявки закрыты → счётчик 0 и диагноза нет', () => {
    const s = staffFromLog([work('Аня', 'ПРОДАЖИ', 0, 5)], { window: { from: 0, to: 10 } });
    expect(s.members[0]!.openTickets).toBe(0);
    expect(s.members[0]!.diagnoses.find((d) => d.code === 'censored')).toBeUndefined();
  });
});

describe('Ф50-Б0 ревью HIGH-3: «доля окна» не может быть больше 100%', () => {
  it('интервал вдвое длиннее окна обрезается по окну, а не даёт 200%', () => {
    // a job [0,20] with a window [0,10]: without clipping busyShare = 2.0 and the caption "share of the window" lies
    const s = staffFromLog([work('Аня', 'ПРОДАЖИ', 0, 20)], { window: { from: 0, to: 10 } });
    const m = s.members[0]!;
    expect(m.busyShare).toBeCloseTo(1, 12);
    expect(m.workloadShare).toBeCloseTo(1, 12);
    expect(m.diagnoses.some((d) => d.code === 'clipped')).toBe(true);
  });

  it('интервал целиком вне окна не даёт занятости вовсе', () => {
    const s = staffFromLog([work('Аня', 'ПРОДАЖИ', 50, 60)], { window: { from: 0, to: 10 } });
    const m = s.members[0]!;
    expect(m.intervals).toBe(0);
    expect(Number.isNaN(m.busyShare)).toBe(true);
    expect(m.diagnoses.some((d) => d.code === 'clipped')).toBe(true);
  });

  it('положительный контроль: интервал внутри окна не обрезается', () => {
    const s = staffFromLog([work('Аня', 'ПРОДАЖИ', 2, 6)], { window: { from: 0, to: 10 } });
    expect(s.members[0]!.diagnoses.find((d) => d.code === 'clipped')).toBeUndefined();
    expect(s.members[0]!.busyShare).toBeCloseTo(0.4, 12);
  });
});

describe('Ф50-Б0 ревью HIGH-4: сравнивать с самим собой нельзя', () => {
  it('единственный исполнитель узла НЕ получает «×1.00» — сравнивать не с кем', () => {
    const recs: LogRecord[] = [];
    const durs = [1, 2, 3, 1, 2, 3];
    let t = 0;
    for (const d of durs) { recs.push(work('Соло', 'ПРОДАЖИ', t, t + d)); t += d; }
    const s = staffFromLog(recs, { window: { from: 0, to: t } });
    const skill = s.members[0]!.nodes[0]!;
    expect(skill.serviceMean).toBeDefined();
    expect(skill.relSpeed).toBeUndefined(); // a mutant with "the mean over everyone" would give exactly 1.0
  });

  it('база считается БЕЗ самого человека: 5 своих по 1 против 5 чужих по 3 → ×0.33, а не ×0.5', () => {
    const recs: LogRecord[] = [];
    for (let i = 0; i < 5; i++) recs.push(work('Быстрый', 'ПРОДАЖИ', i, i + 1));
    for (let i = 0; i < 5; i++) recs.push(work('Медленный', 'ПРОДАЖИ', 100 + i * 3, 100 + i * 3 + 3));
    const s = staffFromLog(recs, { window: { from: 0, to: 200 } });
    // with "everyone" the baseline would be (5·1+5·3)/10 = 2 → ×0.5; without oneself the baseline = 3 → ×0.333
    expect(s.members.find((m) => m.id === 'Быстрый')!.nodes[0]!.relSpeed).toBeCloseTo(1 / 3, 12);
  });
});

describe('Ф50-Б0 ревью MED-5: «коллег» — значит кроме него самого', () => {
  it('единственный многозадачный исполнитель НЕ получает пометку про коллег', () => {
    const recs: LogRecord[] = [];
    for (let i = 0; i < 6; i++) recs.push(work('Соло', 'ПРОДАЖИ', i, i + 6)); // overlapping
    const s = staffFromLog(recs, { window: { from: 0, to: 12 } });
    const skill = s.members[0]!.nodes[0]!;
    expect(skill.baseMixed).toBeUndefined(); // no colleagues at all
    expect(s.members[0]!.diagnoses.some((d) => d.code === 'multitask-mixed')).toBe(true);
  });
});

describe('Ф50-Б0 ревью LOW-8/LOW-9/M8: битые записи, написания имени, уровень диагноза', () => {
  it('конец раньше начала: запись выброшена, но ПОСЧИТАНА и названа', () => {
    const bad: LogRecord = { node: 'ПРОДАЖИ', resource: 'Аня', arrival: 0, start: 5, end: 1, censored: false };
    const s = staffFromLog([bad, work('Аня', 'ПРОДАЖИ', 0, 2)], { window: { from: 0, to: 10 } });
    expect(s.members[0]!.intervals).toBe(1);
    expect(s.members[0]!.diagnoses.some((d) => d.code === 'inverted')).toBe(true);
  });

  it('«Аня», «аня» и «Аня  Иванова» — разные люди только по написанию; склейка объявляется', () => {
    const s = staffFromLog(
      [work('Аня', 'ПРОДАЖИ', 0, 1), work('аня', 'ПРОДАЖИ', 1, 2), work('  Аня  ', 'ПРОДАЖИ', 2, 3)],
      { window: { from: 0, to: 10 } },
    );
    expect(s.members).toHaveLength(1);
    expect(s.members[0]!.handled).toBe(3);
    expect(s.members[0]!.id).toBe('Аня'); // the most frequent spelling
    expect(s.diagnoses.some((d) => d.code === 'name-variants')).toBe(true);
  });

  it('уровень диагноза «без исполнителя» зависит от доли: 5% → ok, 50% → warn', () => {
    const many: LogRecord[] = [];
    for (let i = 0; i < 19; i++) many.push(work('Аня', 'ПРОДАЖИ', i, i + 1));
    many.push(rec({ arrival: 0 }));
    const small = staffFromLog(many, { window: { from: 0, to: 20 } });
    expect(small.diagnoses.find((d) => d.message.includes('Без исполнителя'))!.level).toBe('ok');

    const half = staffFromLog([work('Аня', 'ПРОДАЖИ', 0, 1), rec({ arrival: 0 })], { window: { from: 0, to: 10 } });
    expect(half.diagnoses.find((d) => d.message.includes('Без исполнителя'))!.level).toBe('warn');
  });
});

describe('Ф50-Б0 ревью M1—M4, M7: пороги и соглашения заперты ЛИТЕРАЛАМИ, а не собой', () => {
  it('🔴 M1: порядок событий при равных метках — интервалы поданы В ОБРАТНОМ порядке', () => {
    // the previous lock fed [0,2] and [2,4] in ascending order, and a stable sort
    // kept the right order BY ITSELF — the tie-break could be removed with impunity
    const o = occupancy([{ from: 5, to: 10 }, { from: 0, to: 5 }]);
    expect(o.max).toBe(1);
    expect(o.interleavedStarts).toBe(0);
    expect(o.atLeast2).toBeCloseTo(0, 12);
  });

  it('🔴 M2: порог многозадачности пришпилен числом 1.05 с ОБЕИХ сторон', () => {
    expect(MULTITASK_MIX_THRESHOLD).toBe(1.05);
    // mean 1.02 — BELOW the threshold: an overlap of 0.1 on a union of 5.0 → sum/union = 1.02
    const below = staffFromLog(
      [work('А', 'S', 0, 3), work('А', 'S', 2.9, 5)],
      { window: { from: 0, to: 5 } },
    );
    expect(below.members[0]!.meanConcurrentBusy).toBeCloseTo(1.02, 12);
    expect(below.members[0]!.diagnoses.find((d) => d.code === 'multitask-mixed')).toBeUndefined();
    // mean 1.10 — ABOVE the threshold: an overlap of 0.5 on a union of 5.0
    const above = staffFromLog(
      [work('А', 'S', 0, 3), work('А', 'S', 2.5, 5)],
      { window: { from: 0, to: 5 } },
    );
    expect(above.members[0]!.meanConcurrentBusy).toBeCloseTo(1.1, 12);
    expect(above.members[0]!.diagnoses.some((d) => d.code === 'multitask-mixed')).toBe(true);
  });

  it('🔴 M3: порог присутствия пришпилен числом 0.7 с ОБЕИХ сторон', () => {
    expect(PARTIAL_WINDOW_THRESHOLD).toBe(0.7);
    const below = staffFromLog([work('А', 'S', 0, 6.5)], { window: { from: 0, to: 10 } }); // 0.65
    expect(below.members[0]!.diagnoses.some((d) => d.code === 'partial-window')).toBe(true);
    const above = staffFromLog([work('А', 'S', 0, 7.5)], { window: { from: 0, to: 10 } }); // 0.75
    expect(above.members[0]!.diagnoses.find((d) => d.code === 'partial-window')).toBeUndefined();
  });

  it('🔴 M4: порог наблюдений пришпилен числом 5 с ОБЕИХ сторон', () => {
    expect(MIN_SKILL_OBSERVATIONS).toBe(5);
    const make = (n: number): LogRecord[] => {
      const recs: LogRecord[] = [];
      for (let i = 0; i < n; i++) recs.push(work('А', 'S', i, i + 1));
      for (let i = 0; i < 8; i++) recs.push(work('Б', 'S', 100 + i * 2, 100 + i * 2 + 2)); // the baseline
      return recs;
    };
    const four = staffFromLog(make(4), { window: { from: 0, to: 200 } });
    expect(four.members.find((m) => m.id === 'А')!.nodes[0]!.relSpeed).toBeUndefined();
    const five = staffFromLog(make(5), { window: { from: 0, to: 200 } });
    expect(five.members.find((m) => m.id === 'А')!.nodes[0]!.relSpeed).toBeCloseTo(0.5, 12);
  });

  it('🔴 M7: окно по умолчанию (без опций) — публичный путь, который не был покрыт', () => {
    const s = staffFromLog([work('А', 'S', 0, 4), work('А', 'S', 4, 8)]);
    expect(s.window).toEqual({ from: 0, to: 8 });
    expect(s.members[0]!.busyShare).toBeCloseTo(1, 12);
  });

  it('🔴 M6: узел, где у многозадачного НЕТ длительностей, базу не пачкает', () => {
    // ⚠ the first version of this lock was DECORATION: Boris had no baseline at all on the
    // logistics node (Anya gave no durations, there was no third person), so
    // relSpeed was not computed and baseMixed could not be set UNDER ANY mutation.
    // A third person giving a clean baseline on this node is needed.
    const recs: LogRecord[] = [];
    // Anya multitasks on the sales node…
    for (let i = 0; i < 6; i++) recs.push(work('Аня', 'ПРОДАЖИ', i, i + 6));
    // …while on the logistics node her records have NO duration
    for (let i = 0; i < 6; i++) recs.push(rec({ arrival: i, node: 'ЛОГИСТИКА', resource: 'Аня' }));
    // Boris — honest, on both nodes
    for (let i = 0; i < 6; i++) recs.push(work('Борис', 'ПРОДАЖИ', 100 + i * 2, 100 + i * 2 + 2));
    for (let i = 0; i < 6; i++) recs.push(work('Борис', 'ЛОГИСТИКА', 200 + i * 2, 200 + i * 2 + 2));
    // Vera — a clean baseline for the logistics node (sequential, no parallelism)
    for (let i = 0; i < 6; i++) recs.push(work('Вера', 'ЛОГИСТИКА', 300 + i * 4, 300 + i * 4 + 4));
    const s = staffFromLog(recs, { window: { from: 0, to: 400 } });
    const boris = s.members.find((m) => m.id === 'Борис')!;
    expect(boris.nodes.find((n) => n.node === 'ПРОДАЖИ')!.baseMixed).toBe(true);
    const log = boris.nodes.find((n) => n.node === 'ЛОГИСТИКА')!;
    expect(log.relSpeed).toBeCloseTo(0.5, 12); // the baseline EXISTS (Vera, τ=4) — otherwise the lock is empty
    expect(log.baseMixed).toBeUndefined();     // but Anya gave no durations here
  });
});

describe('Ф50-Б0 колонка исполнителя в CSV', () => {
  it('«исполнитель» и «assignee» распознаются', () => {
    const p = parseLog('arrival,start,end,node,исполнитель\n0,1,3,ПРИЁМ,Аня\n2,3,6,ПРИЁМ,Борис\n');
    expect(p.records.map((r) => r.resource)).toEqual(['Аня', 'Борис']);
    const p2 = parseLog('created_at,taken,closed,stage,assignee\n0,1,3,ПРИЁМ,Аня\n');
    expect(p2.records[0]!.resource).toBe('Аня');
  });

  it('🔴 РЕГРЕСС Ф50-Б0: колонка «resource» — это ЧЕЛОВЕК, а не узел', () => {
    // before the synonyms fix "resource" was treated as the node: managers' names became
    // process stages, and the network was assembled by people instead of stages
    const p = parseLog('arrival,start,end,stage,resource\n0,1,3,ПРИЁМ,Аня\n');
    expect(p.records[0]!.node).toBe('ПРИЁМ');
    expect(p.records[0]!.resource).toBe('Аня');
  });

  it('пустая ячейка исполнителя — это отсутствие, а не имя ""', () => {
    const p = parseLog('arrival,start,end,node,исполнитель\n0,1,3,ПРИЁМ,\n');
    expect(p.records[0]!.resource).toBeUndefined();
  });
});
