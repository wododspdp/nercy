import { describe, it, expect } from 'vitest';
import { planToday, topicStates, nextReviewIn, REVIEW_LADDER_DAYS, MAX_DUE_SHOWN, stumbleSteps } from './today.js';
import type { JournalEntry } from '../db.js';

const DAY = 86_400_000;
const T0 = 1_700_000_000_000;

const gate = (topic: string, passed: boolean, daysAgo: number): JournalEntry => ({
  taskId: `gate-${topic}`,
  tier: 1,
  principleTags: [topic],
  journal: passed ? '🟢' : '🔴',
  passed,
  cost: 0,
  passRate: passed ? 1 : 0,
  fails: 0,
  diagnosisCorrect: passed,
  ts: T0 - daysAgo * DAY,
  mode: 'gate',
});

describe('состояние тем по журналу', () => {
  it('успех двигает интервал вперёд, провал — назад', () => {
    const s = topicStates([gate('little', true, 30), gate('little', true, 20), gate('little', false, 10)]);
    const little = s.find((x) => x.topic === 'little')!;
    expect(little.attempts).toBe(3);
    expect(little.fails).toBe(1);
    expect(little.streak, 'провал обнуляет серию').toBe(0);
    // two successes: step 0→1→2, a failure: 2→1
    expect(little.step).toBe(1);
  });

  it('порядок записей не влияет на результат (журнал приходит свежими вперёд)', () => {
    const asc = [gate('kingman', true, 30), gate('kingman', true, 20), gate('kingman', false, 5)];
    const desc = [...asc].reverse();
    expect(topicStates(desc)).toEqual(topicStates(asc));
  });

  it('провал НЕ сбрасывает прогресс в ноль (только на ступень назад)', () => {
    const many = [gate('toc', true, 90), gate('toc', true, 80), gate('toc', true, 70), gate('toc', false, 1)];
    const toc = topicStates(many).find((x) => x.topic === 'toc')!;
    expect(toc.step, 'три успеха дали ступень 3, провал вернул на 2').toBe(2);
  });
});

describe('план на сегодня', () => {
  it('без истории предлагает НОВУЮ тему, а не пустоту', () => {
    const p = planToday([], T0);
    expect(p.primary.kind).toBe('new');
    expect(p.primary.topic).toBeTruthy();
    expect(p.started).toBe(0);
    expect(p.total).toBeGreaterThan(0);
  });

  it('просроченное повторение важнее новой темы', () => {
    // passed 40 days ago, the first-step interval = 1 day → long overdue
    const p = planToday([gate('little', true, 40)], T0);
    expect(p.primary.kind).toBe('review');
    expect(p.primary.topic).toBe('little');
    expect(p.primary.overdueDays).toBeGreaterThan(30);
  });

  it('свежесданная тема НЕ предлагается к повторению', () => {
    const p = planToday([gate('little', true, 0)], T0);
    expect(p.primary.kind).not.toBe('review');
  });

  it('слабое место попадает в план, когда провалов больше половины', () => {
    // 3 attempts, 2 failures; the last one is a pass and recent → not "review"
    const entries = [gate('buffer', false, 5), gate('buffer', false, 4), gate('buffer', true, 0)];
    const p = planToday(entries, T0);
    const all = [p.primary, ...p.queue];
    expect(all.some((a) => a.kind === 'drill' && a.topic === 'buffer'), JSON.stringify(all)).toBe(true);
  });

  it('у КАЖДОГО действия есть человекочитаемая причина', () => {
    const p = planToday([gate('little', true, 40), gate('kingman', false, 2)], T0);
    for (const a of [p.primary, ...p.queue]) {
      expect(a.reason.length, `пустая причина у ${a.kind}`).toBeGreaterThan(10);
    }
  });

  it('когда всё закрыто — честный idle, а не выдуманная задача', async () => {
    // all blocks passed just now
    const { GATE_BLOCKS } = await importBlocks();
    const entries = GATE_BLOCKS.map((b) => gate(b, true, 0));
    const p = planToday(entries, T0);
    expect(p.primary.kind).toBe('idle');
    expect(p.started).toBe(GATE_BLOCKS.length);
  });

  it('детерминизм: один вход → один план (порядок не прыгает)', () => {
    const entries = [gate('little', true, 40), gate('toc', true, 40), gate('kingman', false, 3)];
    expect(planToday(entries, T0)).toEqual(planToday(entries, T0));
  });

  it('интервалы растут по лестнице: после n успехов повтор дальше', () => {
    const one = nextReviewIn([gate('little', true, 0)], 'little', T0);
    const three = nextReviewIn(
      [gate('little', true, 2), gate('little', true, 1), gate('little', true, 0)],
      'little',
      T0,
    );
    expect(one).toBe(REVIEW_LADDER_DAYS[1]);
    expect(three!, 'три успеха → интервал заметно длиннее').toBeGreaterThan(one!);
  });
});

async function importBlocks(): Promise<{ GATE_BLOCKS: readonly string[] }> {
  const m = await import('@ops/tasks');
  return { GATE_BLOCKS: m.GATE_BLOCKS };
}

const pool = (topic: string, passed: boolean, daysAgo: number): JournalEntry => ({
  ...gate(topic, passed, daysAgo),
  taskId: 'pool-spot',
  mode: 'pool',
  poolMechanic: 'spot',
});

describe('дыры, найденные ревью планировщика', () => {
  it('ИНФЛЯЦИЯ: лёгкая механика Пула НЕ двигает ступень лестницы', () => {
    // 5 successes in the Pool must not send the topic to "review in 60 days"
    const light = [0, 1, 2, 3, 4].map((d) => pool('little', true, 10 - d));
    const s = topicStates(light).find((x) => x.topic === 'little')!;
    expect(s.step, 'дешёвые успехи не продлевают интервал забывания').toBe(0);

    // whereas full-size episodes do move it
    const heavy = [0, 1, 2].map((d) => gate('little', true, 10 - d));
    const h = topicStates(heavy).find((x) => x.topic === 'little')!;
    expect(h.step).toBe(3);
  });

  it('ИНФЛЯЦИЯ: срок повтора не отодвигается лёгким успехом', () => {
    // passed the gate 30 days ago, solved a quick Pool task yesterday
    const mixed = [gate('little', true, 30), pool('little', true, 1)];
    const p = planToday(mixed, T0);
    expect(p.primary.kind, 'тема всё ещё требует настоящего повторения').toBe('review');
    expect(p.primary.topic).toBe('little');
  });

  it('ПРОВАЛ в любом режиме двигает ступень назад', () => {
    const s = topicStates([gate('toc', true, 30), gate('toc', true, 20), pool('toc', false, 1)])
      .find((x) => x.topic === 'toc')!;
    expect(s.step, 'не смог — значит не помнишь, независимо от режима').toBe(1);
  });

  it('ДЕМОРАЛИЗАЦИЯ: после долгой паузы показываем не более MAX_DUE_SHOWN долгов', async () => {
    const { GATE_BLOCKS } = await importBlocks();
    // all topics passed 200 days ago → all overdue
    const entries = GATE_BLOCKS.map((b) => gate(b, true, 200));
    const p = planToday(entries, T0);
    const reviews = [p.primary, ...p.queue].filter((a) => a.kind === 'review');
    expect(reviews.length).toBeLessThanOrEqual(MAX_DUE_SHOWN);
  });

  it('ДЕМОРАЛИЗАЦИЯ: формулировка без счётчика долга', async () => {
    const { GATE_BLOCKS } = await importBlocks();
    const entries = GATE_BLOCKS.map((b) => gate(b, true, 200));
    const p = planToday(entries, T0);
    for (const a of [p.primary, ...p.queue]) {
      expect(a.reason, `счётчик вины в тексте: ${a.reason}`).not.toContain('просрочен');
    }
    expect(p.primary.reason).toContain('освежить');
  });
});

describe('телеметрия и маршрутизация (пропуски, названные оппонентом)', () => {
  const predictFail = (topic: string, step: string | null, daysAgo: number): JournalEntry => ({
    ...gate(topic, false, daysAgo),
    taskId: `p-${topic}`,
    mode: 'predict',
    predictFirstDivergent: step,
  });

  it('stumbleSteps: считает, на каком шаге расчёт ломается чаще всего', () => {
    const e = [
      predictFail('kingman', 'wq', 5),
      predictFail('kingman', 'wq', 4),
      predictFail('little', 'rho', 3),
      predictFail('little', null, 2), // сошлось — не считается
    ];
    const top = stumbleSteps(e);
    expect(top[0]).toEqual({ step: 'wq', count: 2 });
    expect(top.find((s) => s.step === 'rho')?.count).toBe(1);
    expect(top.some((s) => s.step === null as unknown as string)).toBe(false);
  });

  it('слабое место называет КОНКРЕТНЫЙ шаг, а не только тему', () => {
    const e = [
      predictFail('kingman', 'wq', 6),
      predictFail('kingman', 'wq', 5),
      gate('kingman', true, 0), // свежая сдача → не review, останется drill
    ];
    const p = planToday(e, T0);
    const drill = [p.primary, ...p.queue].find((a) => a.kind === 'drill');
    expect(drill, 'слабое место не найдено').toBeTruthy();
    expect(drill!.reason, 'диагноз без телеметрии — просто «провалил тему»').toContain('ожидание в очереди Wq');
  });

  it('МАРШРУТ: тема, практиковавшаяся в M3, возвращает в M3, а не в гейты', () => {
    const m3 = { ...gate('toc', true, 40), taskId: 'm3-x', mode: 'm3' as const };
    const p = planToday([m3], T0);
    expect(p.primary.kind).toBe('review');
    expect(p.primary.route, 'навык M3 повторяется в гейтах — навык так не тренируется').toBe('m3');
  });

  it('МАРШРУТ: прогноз ведёт в F, многоэтапный план — в M5', () => {
    const f = { ...gate('forecasting', true, 40), taskId: 'f-x', mode: 'f' as const };
    const m5 = { ...gate('toc', true, 40), taskId: 'm5-x', mode: 'm5' as const };
    expect(planToday([f], T0).primary.route).toBe('f');
    expect(planToday([m5], T0).primary.route).toBe('m5');
  });

  it('МАРШРУТ: новая тема всегда ведёт в гейты (теория до практики)', () => {
    const p = planToday([], T0);
    expect(p.primary.kind).toBe('new');
    expect(p.primary.route).toBe('gates');
  });

  it('у каждого действия есть маршрут (иначе кнопка ведёт в никуда)', () => {
    const e = [gate('little', true, 40), predictFail('kingman', 'rho', 3), predictFail('kingman', 'rho', 2)];
    const p = planToday(e, T0);
    for (const a of [p.primary, ...p.queue]) {
      expect(['gates', 'trainer', 'm3', 'f', 'm5']).toContain(a.route);
    }
  });
});
