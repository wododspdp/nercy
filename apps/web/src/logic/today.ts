import type { JournalEntry } from '../db.js';
import { GATE_BLOCKS } from '@ops/tasks';
import { cmpCode } from './cmp.js';

/**
 * ЭКРАН «СЕГОДНЯ» — планировщик занятия.
 *
 * Проблема, которую решает: девять вкладок = девять входов и ноль маршрутов.
 * Решение «с чего начать» каждый раз перекладывалось на игрока, причём заново.
 * Здесь система сама отвечает: что делать сейчас и ПОЧЕМУ именно это.
 *
 * Второе (важнее первого): тема, сданная однажды, считалась пройденной НАВСЕГДА.
 * Извлечение из памяти работает, только если повторяется с интервалами —
 * иначе через пару недель остаётся ощущение «я это проходил», а не навык.
 * Журнал уже хранит `ts` по каждой сдаче — планировщику больше ничего не нужно.
 *
 * Никакой новой физики: всё считается из существующего журнала.
 */

/**
 * Лестница интервалов (дни). Успешная сдача двигает тему на ступень вперёд,
 * провал — на ступень назад (не в самое начало: полный сброс демотивирует,
 * а тема, сданная трижды и проваленная раз, объективно не равна новой).
 */
export const REVIEW_LADDER_DAYS = [1, 3, 7, 21, 60] as const;

const DAY_MS = 86_400_000;

/**
 * Сколько просроченных тем показывать за раз. Долг ревью, накопленный за паузу,
 * — известный сценарий бросания; вываливать все 11 тем разом нельзя.
 */
export const MAX_DUE_SHOWN = 3;

export interface TopicState {
  /** тема = gate-блок (little, kingman, …) */
  topic: string;
  /** сколько успешных сдач подряд */
  streak: number;
  /** ступень лестницы (индекс в REVIEW_LADDER_DAYS) */
  step: number;
  /** когда последний раз занимался темой */
  lastTs: number;
  /** когда пора повторить */
  dueTs: number;
  /** всего попыток / провалов — для «слабых мест» */
  attempts: number;
  fails: number;
}

/** Тема эпизода: для гейта это блок, для остальных режимов — принцип-теги. */
function topicsOf(e: JournalEntry): string[] {
  if ((e.mode ?? 'design') === 'gate') return e.principleTags.slice(0, 1);
  return e.principleTags.filter((t) => (GATE_BLOCKS as readonly string[]).includes(t));
}

/**
 * ВЕС ЭПИЗОДА в лестнице повторений.
 *
 * Ревью планировщика: без него 10-секундная механика Пула двигала ступень темы
 * так же, как полная design-задача — тема уезжала на «повтор через 60 дней»
 * на дешёвых успехах. Это та же инфляция метрики, от которой в челленджах
 * защищались законом сохранения потока.
 *
 * Полноразмерный эпизод двигает ступень; лёгкие механики обновляют «последний
 * контакт» и закрывают слабое место, но НЕ продлевают интервал забывания.
 */
function advancesLadder(e: JournalEntry): boolean {
  const mode = e.mode ?? 'design';
  return mode === 'gate' || mode === 'design' || mode === 'm3' || mode === 'm5' || mode === 'capstone';
}

/**
 * Состояние всех тем по журналу. Записи обходятся в ХРОНОЛОГИЧЕСКОМ порядке —
 * иначе streak и ступень посчитаются задом наперёд (журнал отдаётся свежими вперёд).
 */
export function topicStates(entries: JournalEntry[]): TopicState[] {
  const byTopic = new Map<string, TopicState>();
  const chronological = [...entries].sort((a, b) => a.ts - b.ts);

  for (const e of chronological) {
    for (const topic of topicsOf(e)) {
      let s = byTopic.get(topic);
      if (!s) {
        s = { topic, streak: 0, step: 0, lastTs: e.ts, dueTs: e.ts, attempts: 0, fails: 0 };
        byTopic.set(topic, s);
      }
      s.attempts++;
      const heavy = advancesLadder(e);
      if (e.passed) {
        s.streak++;
        // ступень двигает только полноразмерный эпизод (см. advancesLadder)
        if (heavy) s.step = Math.min(s.step + 1, REVIEW_LADDER_DAYS.length - 1);
      } else {
        s.streak = 0;
        s.fails++;
        // провал возвращает назад в ЛЮБОМ режиме: не смог — значит не помнишь
        s.step = Math.max(s.step - 1, 0);
      }
      s.lastTs = e.ts;
      // срок повтора отсчитывается от последнего ПОЛНОГО контакта с темой,
      // иначе лёгкая механика бесконечно отодвигала бы повторение
      if (heavy || !e.passed) s.dueTs = e.ts + REVIEW_LADDER_DAYS[s.step]! * DAY_MS;
    }
  }
  return [...byTopic.values()];
}

/**
 * Где именно спотыкается игрок — по телеметрии, а не по бинарному «сдал/не сдал».
 *
 * `predictFirstDivergent` (первый разошедшийся шаг расчёта: ρ → Wq → CT → L → p95)
 * писался в журнал с самого начала, но не читался НИКЕМ, кроме теста. Это
 * готовая карта пробелов: «провалил kingman» и «systematически спотыкается на
 * шаге Wq» — разные диагнозы, и второй указывает, что чинить.
 */
export interface StumbleStat {
  step: string;
  count: number;
}

/** Топ шагов, на которых расчёт впервые расходится с истиной. */
export function stumbleSteps(entries: JournalEntry[]): StumbleStat[] {
  const counts = new Map<string, number>();
  for (const e of entries) {
    const step = e.predictFirstDivergent;
    if (!step) continue; // null = сошлось везде
    counts.set(step, (counts.get(step) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([step, count]) => ({ step, count }))
    .sort((a, b) => b.count - a.count || cmpCode(a.step, b.step));
}

/** Человеческое имя шага расчёта (совпадает с worksheet predict-режима). */
const STEP_LABEL: Record<string, string> = {
  rho: 'загрузка ρ',
  wq: 'ожидание в очереди Wq',
  ct: 'время цикла CT',
  l: 'число заявок в системе L',
  p95: 'хвост p95',
};

export type ActionKind = 'review' | 'drill' | 'new' | 'idle';

/** Куда вести игрока: повторять надо не только теорию, но и навыки. */
export type ActionRoute = 'gates' | 'trainer' | 'm3' | 'f' | 'm5';

export interface TodayAction {
  kind: ActionKind;
  /** тема (gate-блок) или null для 'idle' */
  topic: string | null;
  /** человекочитаемое «почему именно это» — без него экран снова станет меню */
  reason: string;
  /** насколько просрочено (дни), для сортировки и показа */
  overdueDays?: number;
  /**
   * Экран назначения. Ревью: планировщик вёл ВСЁ в гейты, поэтому навыки
   * M3/F/M5 (построение модели по логу, прогноз, многоэтапный план) не имели
   * пути повторения вообще — хотя ради них тренажёр и делался.
   * Ведём туда, где тема последний раз практиковалась.
   */
  route: ActionRoute;
}

/** В каком режиме тема практиковалась последний раз — туда и возвращаем. */
function lastRouteOf(entries: JournalEntry[], topic: string): ActionRoute {
  const chrono = [...entries].sort((a, b) => b.ts - a.ts);
  for (const e of chrono) {
    if (!topicsOf(e).includes(topic)) continue;
    switch (e.mode) {
      case 'm3':
        return 'm3';
      case 'f':
        return 'f';
      case 'm5':
        return 'm5';
      case 'design':
      case 'predict':
      case 'estimate':
        return 'trainer';
      default:
        return 'gates';
    }
  }
  return 'gates';
}

export interface TodayPlan {
  primary: TodayAction;
  /** очередь на потом — показываем 2-3 строкой, чтобы был виден горизонт */
  queue: TodayAction[];
  /** сколько тем «в работе» и сколько ещё не начато — прогресс без баллов */
  started: number;
  total: number;
}

const plural = (n: number, one: string, few: string, many: string): string => {
  const m10 = n % 10;
  const m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return one;
  if (m10 >= 2 && m10 <= 4 && (m100 < 10 || m100 >= 20)) return few;
  return many;
};

/**
 * Что делать сейчас. Приоритет осознанный:
 *   1. ПРОСРОЧЕННОЕ повторение — знание утекает, это дороже всего;
 *   2. СЛАБОЕ место — тема, где провалов больше половины (ошибка обязана
 *      превращаться в работу, а не в запись журнала);
 *   3. НОВАЯ тема — только когда долги закрыты.
 * При равенстве — тема, просроченная сильнее (потом — та, где больше провалов),
 * чтобы порядок был детерминирован и не «прыгал» между заходами.
 */
export function planToday(entries: JournalEntry[], now: number): TodayPlan {
  const states = topicStates(entries);
  const seen = new Set(states.map((s) => s.topic));
  const actions: TodayAction[] = [];

  // 1. просроченные повторения
  //
  // ВАЖНО (ревью): счётчик вины демотивирует. После месяца паузы экран со
  // стеной «просрочено на 30 дней» по всем темам — главный сценарий бросания,
  // особенно при СДВГ. Поэтому: (а) формулировка нейтральная, без числа дней
  // долга, (б) в план попадают не ВСЕ долги, а MAX_DUE_SHOWN самых старых —
  // остальные ждут молча.
  const due = states
    .filter((s) => s.dueTs <= now)
    .sort((a, b) => a.dueTs - b.dueTs || cmpCode(a.topic, b.topic))
    .slice(0, MAX_DUE_SHOWN);
  for (const s of due) {
    const days = Math.floor((now - s.dueTs) / DAY_MS);
    const sinceLast = Math.floor((now - s.lastTs) / DAY_MS);
    actions.push({
      kind: 'review',
      topic: s.topic,
      overdueDays: days,
      route: lastRouteOf(entries, s.topic),
      reason: `Пора освежить «${s.topic}» — последний заход ${sinceLast} ${plural(sinceLast, 'день', 'дня', 'дней')} назад.`,
    });
  }

  // 2. слабые места (провалов больше половины попыток)
  //
  // Диагноз уточняется телеметрией: если известен шаг, на котором расчёт
  // впервые расходится с истиной, называем именно его — «спотыкаешься на Wq»
  // полезнее, чем «провалил тему».
  const stumbles = stumbleSteps(entries);
  const topStumble = stumbles[0];
  const weak = states
    .filter((s) => s.attempts >= 2 && s.fails * 2 > s.attempts && s.dueTs > now)
    .sort((a, b) => b.fails - a.fails || cmpCode(a.topic, b.topic));
  for (const s of weak) {
    const base = `Слабое место: «${s.topic}» — ${s.fails} ${plural(s.fails, 'провал', 'провала', 'провалов')} из ${s.attempts}.`;
    const hint =
      topStumble && topStumble.count >= 2
        ? ` Чаще всего расчёт ломается на шаге «${STEP_LABEL[topStumble.step] ?? topStumble.step}» (${topStumble.count} ${plural(topStumble.count, 'раз', 'раза', 'раз')}) — начни с него.`
        : ' Разбери, пока не закрепилось неверно.';
    actions.push({ kind: 'drill', topic: s.topic, route: lastRouteOf(entries, s.topic), reason: base + hint });
  }

  // 3. новые темы
  for (const b of GATE_BLOCKS) {
    if (seen.has(b)) continue;
    actions.push({ kind: 'new', topic: b, route: 'gates', reason: `Новая тема: «${b}» — ещё не бралась.` });
  }

  const primary: TodayAction = actions[0] ?? {
    kind: 'idle',
    topic: null,
    route: 'gates',
    reason: 'Всё закрыто: долгов по повторению нет, слабых мест нет, темы пройдены. Возьми конструктор или капстоун.',
  };

  return {
    primary,
    queue: actions.slice(1, 4),
    started: seen.size,
    total: GATE_BLOCKS.length,
  };
}

/** Когда следующее повторение по теме (для показа «вернись через N дней»). */
export function nextReviewIn(entries: JournalEntry[], topic: string, now: number): number | null {
  const s = topicStates(entries).find((x) => x.topic === topic);
  if (!s) return null;
  return Math.max(0, Math.ceil((s.dueTs - now) / DAY_MS));
}
