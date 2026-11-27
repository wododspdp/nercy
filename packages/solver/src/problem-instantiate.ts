import { mulberry32, hashSeed } from '@ops/core';
import type { Problem } from '@ops/tasks';
import { buildProblem } from './problem-oracle.js';

/**
 * ПАРАМЕТРИЗАЦИЯ задач (реиграбельность).
 *
 * Задача с полем `vary` — ШАБЛОН: конкретные числа выбирает движок по сиду на
 * заданной сетке, текст условия собирается подстановкой плейсхолдеров, а эталон
 * ПЕРЕСЧИТЫВАЕТ oracle. Инвариант «автор/LLM не считает» держится: автор задаёт
 * только границы и шаг.
 *
 * Без `vary` возвращается дефолтный инстанс — полная обратная совместимость.
 */

/** Сколько раз пробуем подобрать осмысленный инстанс, прежде чем откатиться к дефолту. */
const MAX_ATTEMPTS = 24;

/**
 * Допуск грейдера для value-задач (Прил. E: analytic ±10%). Инстанс, чей эталон
 * лежит внутри этого допуска от ДЕФОЛТНОГО, отбраковывается: иначе заученный
 * ответ пройдёт на «новых» числах и реиграбельность станет декорацией.
 */
const ANSWER_TOLERANCE = 0.1;

/** Значение на сетке [min, max] с шагом step — «круглое», без 0.30000000000000004. */
function pickOnGrid(rng: () => number, min: number, max: number, step: number): number {
  const steps = Math.floor((max - min) / step + 1e-9);
  const k = Math.floor(rng() * (steps + 1));
  const raw = min + Math.min(k, steps) * step;
  // знаков после запятой — по шагу (step=0.05 → 2 знака), затем срезаем хвост float
  const decimals = Math.max(0, Math.min(6, Math.ceil(-Math.log10(step) + 1e-9)));
  return Number(raw.toFixed(decimals));
}

/** Подставляет {key} в тексте условия. Числа печатаются как есть (уже округлены). */
function fillPlaceholders(text: string, given: Record<string, number>): string {
  return text.replace(/\{(\w+)\}/g, (m, key: string) => {
    const v = given[key];
    return v === undefined ? m : String(v);
  });
}

/**
 * Осмысленность инстанса. Формулы очередей взрываются при ρ≥1 — такие числа
 * дают ∞/NaN и «нерешаемую» задачу, которую игрок не должен видеть.
 * Проверка структурная (по given), до вызова oracle.
 */
function isSane(given: Record<string, number>, expr: string | undefined): boolean {
  const { lambda, mu, c, rho } = given;
  if (rho !== undefined && (rho <= 0 || rho >= 1)) return false;
  if (lambda !== undefined && mu !== undefined) {
    const servers = c ?? 1;
    // M/M/1/K — конечная очередь, там ρ≥1 допустим (система теряет заявки)
    const finiteQueue = expr?.startsWith('mm1k') ?? false;
    if (!finiteQueue && lambda / (servers * mu) >= 0.98) return false;
    if (lambda <= 0 || mu <= 0) return false;
  }
  return true;
}

export interface InstantiateResult {
  problem: Problem;
  /** был ли реально применён шаблон (false — вернули дефолт) */
  varied: boolean;
  /** сид, по которому собран инстанс (для воспроизводимости разбора) */
  seed: number;
}

/**
 * Собирает конкретный инстанс задачи по сиду.
 * Детерминированно: один и тот же (id, seed) → бит-в-бит один и тот же инстанс.
 */
/**
 * 🔴 АНТИ-ГЕЙМИНГ ВЫБОРА: ПОЗИЦИЯ ВЕРНОГО ВАРИАНТА НЕ ДОЛЖНА БЫТЬ ПОДСКАЗКОЙ.
 *
 * Замер банка (21 задача с выбором, по три варианта): верный стоял вторым в 16
 * случаях, третьим в пяти, ПЕРВЫМ — НИ РАЗУ. Стратегия «всегда второй» давала
 * **76.2 %** без всякого знания предмета против 33 % случайного угадывания, а
 * правило «первый никогда не верен» выучивается с двух задач.
 *
 * Это не косметика: тренажёр, где можно набрать три четверти, не читая условие,
 * измеряет не понимание, а память о вёрстке банка. Порядок вариантов теперь
 * перемешивается ДЕТЕРМИНИРОВАННО по сиду инстанса — тот же (id, seed) даёт тот
 * же порядок (разбор воспроизводим), но по банку позиция больше ничего не
 * значит.
 *
 * Перестановка — Фишер–Йейтс на собственном потоке ГСЧ: он не сдвигает поток,
 * которым подбираются числа `vary`, иначе value-задачи поехали бы вместе с
 * choice-задачами.
 */
function shuffleChoice(template: Problem, seed: number): Problem | null {
  const ask = template.ask;
  if (ask.kind !== 'choice') return null;
  const correct = template.answer?.choice;
  if (correct === undefined) return null;
  // `options` в схеме опционально: у задачи с выбором без вариантов
  // перемешивать нечего, и падать здесь молча нельзя
  if (ask.options === undefined || ask.options.length < 2) return null;
  const opts = [...ask.options];
  const rng = mulberry32(hashSeed(seed, template.id, 'choice-order'));
  const order = opts.map((_, i) => i);
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const t = order[i]!;
    order[i] = order[j]!;
    order[j] = t;
  }
  const moved = order.indexOf(correct);
  if (moved < 0) return null;
  return {
    ...template,
    ask: { ...ask, options: order.map((i) => opts[i]!) },
    answer: { ...template.answer!, choice: moved },
  };
}

export function instantiateProblem(template: Problem, seed: number): InstantiateResult {
  /* Порядок вариантов перемешивается ДО разбора `vary`: у задач с выбором его
     обычно нет, и без этой ветки они возвращались бы шаблоном как есть — с
     заученной позицией верного ответа. */
  const shuffled = shuffleChoice(template, seed);
  if (shuffled !== null) return { problem: shuffled, varied: true, seed };
  // Задачи банка УЖЕ построены (oracle заполнил answer.value). Повторный
  // buildProblem уткнулся бы в собственный барьер «автор не задаёт value»,
  // поэтому answer снимается перед пересборкой, а без vary задача идёт как есть.
  if (!template.vary || Object.keys(template.vary).length === 0) {
    return { problem: template, varied: false, seed };
  }
  const keys = Object.keys(template.vary).sort(); // порядок фиксирован → детерминизм
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const rng = mulberry32(hashSeed(seed, template.id, attempt));
    const given: Record<string, number> = { ...template.given };
    for (const key of keys) {
      const spec = template.vary[key]!;
      given[key] = pickOnGrid(rng, spec.min, spec.max, spec.step);
    }
    if (!isSane(given, template.ask.expr)) continue;
    // vary не попадает в инстанс (свойство ШАБЛОНА); answer снимается — его
    // заново поставит oracle под новые числа, иначе сработает барьер инварианта
    const { vary: _vary, answer: _answer, ...rest } = template;
    const raw = {
      ...rest,
      given,
      statement: fillPlaceholders(template.statement, given),
      ...(template.goal ? { goal: fillPlaceholders(template.goal, given) } : {}),
    };
    try {
      const problem = buildProblem(raw, `${template.id}#${seed}`);
      const v = problem.answer?.value;
      // oracle обязан дать конечное число — иначе инстанс нерешаем, берём следующий
      if (v === undefined || !Number.isFinite(v)) continue;
      // АНТИ-ЗАУЧИВАНИЕ: если новый эталон попадает в допуск от эталона ДЕФОЛТНОГО
      // инстанса, заученный с прошлого раза ответ пройдёт — числа сменились
      // для вида. Такие комбинации отбрасываем (грейдер судит по ±10%).
      const def = template.answer?.value;
      if (def !== undefined && Number.isFinite(def) && def !== 0) {
        if (Math.abs(v - def) <= ANSWER_TOLERANCE * Math.abs(def)) continue;
      }
      return { problem, varied: true, seed };
    } catch {
      continue; // невалидный подбор — пробуем другой
    }
  }
  // не удалось подобрать — честно откатываемся к дефолтному инстансу шаблона
  const { vary: _v, answer: _a, ...base } = template;
  const fallback = buildProblem(
    {
      ...base,
      statement: fillPlaceholders(template.statement, template.given),
      ...(template.goal ? { goal: fillPlaceholders(template.goal, template.given) } : {}),
    },
    template.id,
  );
  return { problem: fallback, varied: false, seed };
}
