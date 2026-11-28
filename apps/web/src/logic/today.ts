import type { JournalEntry } from '../db.js';
import { GATE_BLOCKS } from '@ops/tasks';
import { cmpCode } from './cmp.js';

/**
 * THE "TODAY" SCREEN — session planner.
 *
 * The problem it solves: nine tabs = nine entry points and zero routes.
 * The "where to start" decision was pushed onto the player every time, anew.
 * Here the system itself answers: what to do now and WHY exactly this.
 *
 * Second (more important than the first): a topic passed once counted as done FOREVER.
 * Retrieval from memory works only if repeated at intervals —
 * otherwise in a couple of weeks only the feeling "I covered this" remains, not the skill.
 * The journal already stores `ts` for every submission — the planner needs nothing else.
 *
 * No new physics: everything is computed from the existing journal.
 */

/**
 * Interval ladder (days). A successful submission moves the topic one step forward,
 * a failure one step back (not to the very start: a full reset is demotivating,
 * and a topic passed three times and failed once is objectively not a new one).
 */
export const REVIEW_LADDER_DAYS = [1, 3, 7, 21, 60] as const;

const DAY_MS = 86_400_000;

/**
 * How many overdue topics to show at once. Review debt accumulated over a break
 * is a known drop-out scenario; dumping all 11 topics at once is not acceptable.
 */
export const MAX_DUE_SHOWN = 3;

export interface TopicState {
  /** topic = gate block (little, kingman, …) */
  topic: string;
  /** number of successful submissions in a row */
  streak: number;
  /** ladder step (index into REVIEW_LADDER_DAYS) */
  step: number;
  /** when the topic was last practised */
  lastTs: number;
  /** when it is due for review */
  dueTs: number;
  /** total attempts / failures — for "weak spots" */
  attempts: number;
  fails: number;
}

/** Topic of an episode: the block for a gate, principle tags for other modes. */
function topicsOf(e: JournalEntry): string[] {
  if ((e.mode ?? 'design') === 'gate') return e.principleTags.slice(0, 1);
  return e.principleTags.filter((t) => (GATE_BLOCKS as readonly string[]).includes(t));
}

/**
 * WEIGHT OF AN EPISODE in the review ladder.
 *
 * Without it a 10-second Pool mechanic moved a topic's step
 * just like a full design task — the topic drifted to "review in 60 days"
 * on cheap successes. This is the same metric inflation the challenges
 * guard against with the flow conservation law.
 *
 * A full-size episode moves the step; light mechanics update the "last
 * contact" and close a weak spot but do NOT extend the forgetting interval.
 */
function advancesLadder(e: JournalEntry): boolean {
  const mode = e.mode ?? 'design';
  return mode === 'gate' || mode === 'design' || mode === 'm3' || mode === 'm5' || mode === 'capstone';
}

/**
 * State of all topics from the journal. Entries are walked in CHRONOLOGICAL order —
 * otherwise streak and step are computed backwards (the journal is returned newest first).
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
        // only a full-size episode moves the step (see advancesLadder)
        if (heavy) s.step = Math.min(s.step + 1, REVIEW_LADDER_DAYS.length - 1);
      } else {
        s.streak = 0;
        s.fails++;
        // a failure moves back in ANY mode: could not do it — do not remember it
        s.step = Math.max(s.step - 1, 0);
      }
      s.lastTs = e.ts;
      // the review date counts from the last FULL contact with the topic,
      // otherwise a light mechanic would push the review back indefinitely
      if (heavy || !e.passed) s.dueTs = e.ts + REVIEW_LADDER_DAYS[s.step]! * DAY_MS;
    }
  }
  return [...byTopic.values()];
}

/**
 * Where exactly the player stumbles — from telemetry, not from a binary "passed/failed".
 *
 * `predictFirstDivergent` (the first diverging calculation step: ρ → Wq → CT → L → p95)
 * was written to the journal from the start but read by NOBODY except a test. It is
 * a ready map of gaps: "failed kingman" and "systematically stumbles on the
 * Wq step" are different diagnoses, and the second points at what to fix.
 */
export interface StumbleStat {
  step: string;
  count: number;
}

/** Top steps where the calculation first diverges from the truth. */
export function stumbleSteps(entries: JournalEntry[]): StumbleStat[] {
  const counts = new Map<string, number>();
  for (const e of entries) {
    const step = e.predictFirstDivergent;
    if (!step) continue; // null = matched everywhere
    counts.set(step, (counts.get(step) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([step, count]) => ({ step, count }))
    .sort((a, b) => b.count - a.count || cmpCode(a.step, b.step));
}

/** Human name of a calculation step (matches the worksheet of the predict mode). */
const STEP_LABEL: Record<string, string> = {
  rho: 'загрузка ρ',
  wq: 'ожидание в очереди Wq',
  ct: 'время цикла CT',
  l: 'число заявок в системе L',
  p95: 'хвост p95',
};

export type ActionKind = 'review' | 'drill' | 'new' | 'idle';

/** Where to send the player: not only theory but skills need review too. */
export type ActionRoute = 'gates' | 'trainer' | 'm3' | 'f' | 'm5';

export interface TodayAction {
  kind: ActionKind;
  /** topic (gate block) or null for 'idle' */
  topic: string | null;
  /** human-readable "why exactly this" — without it the screen becomes a menu again */
  reason: string;
  /** how overdue (days), for sorting and display */
  overdueDays?: number;
  /**
   * Destination screen. If the planner sent EVERYTHING to the gates, the
   * M3/F/M5 skills (building a model from a log, forecasting, multi-stage planning) would have
   * no review path at all — although the trainer was built for them.
   * We send the player where the topic was last practised.
   */
  route: ActionRoute;
}

/** The mode the topic was last practised in — that is where we return. */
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
  /** queue for later — 2-3 are shown as a line so the horizon is visible */
  queue: TodayAction[];
  /** how many topics are "in progress" and how many not started — progress without scores */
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
 * What to do now. The priority is deliberate:
 *   1. OVERDUE review — knowledge is leaking, this costs the most;
 *   2. WEAK spot — a topic with more than half failures (a mistake must
 *      turn into work, not into a journal entry);
 *   3. NEW topic — only when the debts are closed.
 * On ties — the more overdue topic (then the one with more failures),
 * so the order is deterministic and does not "jump" between visits.
 */
export function planToday(entries: JournalEntry[], now: number): TodayPlan {
  const states = topicStates(entries);
  const seen = new Set(states.map((s) => s.topic));
  const actions: TodayAction[] = [];

  // 1. overdue reviews
  //
  // IMPORTANT: a guilt counter is demotivating. After a month's break a screen with a
  // wall of "30 days overdue" on every topic is the main drop-out scenario,
  // especially with ADHD. So: (a) the wording is neutral, with no number of days
  // of debt, (b) the plan includes not ALL debts but the MAX_DUE_SHOWN oldest —
  // the rest wait silently.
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

  // 2. weak spots (failures in more than half of the attempts)
  //
  // The diagnosis is refined by telemetry: if the step where the calculation
  // first diverges from the truth is known, name exactly that — "you stumble on Wq"
  // is more useful than "you failed the topic".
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

  // 3. new topics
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

/** When the next review of a topic is due (to show "come back in N days"). */
export function nextReviewIn(entries: JournalEntry[], topic: string, now: number): number | null {
  const s = topicStates(entries).find((x) => x.topic === topic);
  if (!s) return null;
  return Math.max(0, Math.ceil((s.dueTs - now) / DAY_MS));
}
