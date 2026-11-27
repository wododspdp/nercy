import { checkAnalytic, checkExact } from '@ops/analytic';
import type { Problem } from '@ops/tasks';

/**
 * Theory gate (Ф8): оценка теорминимума блока. Симуляция НЕдоступна — только
 * теория + справочник. Порог сдачи ≥80%.
 *  - value: ответ игрока против ЭТАЛОНА ДВИЖКА (oracle) по toleranceRule (Прил.E);
 *  - choice (ловушка): точное совпадение индекса.
 *
 * ОСОЗНАННО: value-задачи по умолчанию грейдятся 'analytic' (±10%), даже если
 * величина — точное тождество (L, Wq). Это поблажка под РУЧНОЙ счёт игрока (8.9 вместо
 * 9 не должно валить знающего формулу). Внутренняя точность движка тут ни при чём —
 * это допуск на ЧЕЛОВЕЧЕСКИЙ ответ, а не на аналитику vs аналитику.
 */

export const GATE_PASS = 0.8;

/**
 * СКОЛЬКО ЗАДАЧ НУЖНО РЕШИТЬ ВЕРНО в блоке из `total`.
 *
 * Аудит 15.09: экран обещал «≥80 %», и это обещание расходилось с правдой. При
 * блоке из трёх задач 0.8 означает 3 из 3 — без единой ошибки; таких блоков
 * шесть из четырнадцати. Процент честен как формула и лжив как обещание:
 * человек читает «можно ошибиться раз», а ошибиться нельзя. Поэтому число.
 *
 * ВТОРОЙ КРУГ (независимое ревью). Здесь стояло `Math.ceil(total*GATE_PASS - 1e-9)`
 * с обоснованием «эпсилон против двоичного представления: 0.8·5 = 4.000000000000001».
 * Обоснование ЛОЖНО, а сам эпсилон при этом пороге МЁРТВ — замерено:
 *   • `5 * 0.8 === 4` → true (произведение точное, никакого хвоста нет);
 *   • перебор n = 1..1 000 000: расхождений между `ceil(n*0.8 - 1e-9)` и
 *     `ceil(n*0.8)` — НОЛЬ; n, где `n*0.8` хоть на волосок выше целого, — НОЛЬ.
 * При ДРУГОМ пороге подпорка была бы жива: при 0.55 и n = 100 произведение равно
 * 55.00000000000001, и голый `ceil` дал бы 56 вместо 55. То есть эпсилон лечил
 * симптом выбранной формулы, а не причину, и делал это под ложным объяснением.
 *
 * Поэтому здесь не формула с подпоркой, а ТО ЖЕ САМОЕ УСЛОВИЕ, по которому судит
 * `gradeGate`: наименьшее k, при котором `k / total >= GATE_PASS`. Число на экране
 * совпадает с исходом сдачи по построению — при любом пороге и без плавающей
 * арифметики над произведением. Цикл дёшев: в блоке банка единицы задач.
 */
export function gateNeeded(total: number): number {
  if (total <= 0) return 0;
  for (let k = 0; k <= total; k++) if (k / total >= GATE_PASS) return k;
  return total; // недостижимо при GATE_PASS <= 1; страховка от порога > 1
}

export interface GateAnswer {
  value?: number;
  choice?: number;
  order?: number[];
}

export interface GateVerdict {
  id: string;
  ok: boolean;
}

export interface GateResult {
  verdicts: GateVerdict[];
  correct: number;
  total: number;
  score: number;
  passed: boolean;
}

/** Верна ли одна задача. value → допуск Прил.E; choice → точный индекс. */
export function gradeProblem(p: Problem, ans: GateAnswer): boolean {
  if (p.ask.kind === 'value') {
    if (ans.value === undefined || p.answer?.value === undefined) return false;
    const chk = p.answer.toleranceRule === 'exact'
      ? checkExact(ans.value, p.answer.value)
      : checkAnalytic(ans.value, p.answer.value);
    return chk.ok;
  }
  if (p.ask.kind === 'order') {
    // order — точное совпадение перестановки шагов (детерминир. чек)
    const truth = p.answer?.order;
    if (!ans.order || !truth || ans.order.length !== truth.length) return false;
    return ans.order.every((v, i) => v === truth[i]);
  }
  return ans.choice !== undefined && ans.choice === p.answer?.choice;
}

/** Оценка гейта блока. passed ⇔ score ≥ 0.8. */
export function gradeGate(problems: Problem[], answers: Record<string, GateAnswer>): GateResult {
  const verdicts = problems.map((p) => ({ id: p.id, ok: gradeProblem(p, answers[p.id] ?? {}) }));
  const correct = verdicts.filter((v) => v.ok).length;
  const total = problems.length;
  const score = total > 0 ? correct / total : 0;
  return { verdicts, correct, total, score, passed: score >= GATE_PASS };
}
