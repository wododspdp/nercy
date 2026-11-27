import { mulberry32 } from '@ops/core';
import { kingmanWqMultiServer, little } from '@ops/analytic';

/**
 * ЦЕПОЧКА ПОСЛЕДСТВИЙ (междисциплинарная механика).
 *
 * Отличие от существующих задач: темы связаны НЕ последовательностью этапов
 * (как в капстоуне), а внутри ОДНОГО расчёта — выход шага k является входом
 * шага k+1. Четыре темы в одной задаче:
 *   1) поток и петли возврата → λ_eff = λ/(1−p)   [ToC / законы потока]
 *   2) загрузка              → ρ = λ_eff/(c·μ)    [Utilization]
 *   3) очередь               → Wq (Кингман)        [вариабельность]
 *   4) закон Литтла          → L = λ_eff·(Wq+1/μ)  [Литтл]
 *
 * ГЛАВНОЕ, ЧЕМУ УЧИТ: ошибка РАСПРОСТРАНЯЕТСЯ. Забыл петлю на шаге 1 —
 * шаги 2–4 могут быть безупречны «по своему входу», а ответ всё равно неверен.
 * Поэтому вердикт различает «ошибся в формуле» и «формулы верны, но корень
 * ошибки выше по цепочке» — второе видно только при сквозной проверке.
 *
 * Истину везде считает движок (@ops/analytic), генерация детерминирована.
 */

export const CHAIN_STEPS = ['lambdaEff', 'rho', 'wq', 'l'] as const;
export type ChainStep = (typeof CHAIN_STEPS)[number];

export const CHAIN_LABEL: Record<ChainStep, string> = {
  lambdaEff: 'λ_eff — эффективный поток на станцию (с учётом возвратов)',
  rho: 'ρ — загрузка станции',
  wq: 'Wq — среднее ожидание в очереди',
  l: 'L — среднее число заявок в системе (Литтл)',
};

export const CHAIN_HINT: Record<ChainStep, string> = {
  lambdaEff: 'Доля p возвращается на ту же станцию: каждый возврат снова занимает сервер.',
  rho: 'Загрузка считается по ЭФФЕКТИВНОМУ потоку, не по входному.',
  wq: 'Кингман: множитель вариабельности × ρ/(1−ρ) × время обслуживания.',
  l: 'Литтл связывает поток и время: L = λ·W, где W — полное время в системе.',
};

export interface ChainScenario {
  seed: number;
  /** входной поток в станцию (заявок/ед. времени) */
  lambda: number;
  /** доля возврата на ту же станцию (rework) */
  p: number;
  /** число серверов */
  c: number;
  /** интенсивность обслуживания одного сервера */
  mu: number;
  /** коэффициент вариации прихода и обслуживания */
  cv: number;
  /** истина по шагам — считает движок */
  truth: Record<ChainStep, number>;
}

/** Истина цепочки: каждый шаг — из движка, по эффективному потоку. */
function truthOf(lambda: number, p: number, c: number, mu: number, cv: number): Record<ChainStep, number> {
  const lambdaEff = lambda / (1 - p); // геометрия визитов: 1 + p + p² + … = 1/(1−p)
  const rho = lambdaEff / (c * mu);
  const wq = kingmanWqMultiScoped(rho, cv, mu, c);
  const w = wq + 1 / mu;
  return { lambdaEff, rho, wq, l: little(lambdaEff, w) };
}

/**
 * Кингман с защитой: analytic БРОСАЕТ при ρ≥1, а сюда прилетают ЧИСЛА ИГРОКА —
 * он вправе ввести чепуху. Для проверки его цепочки исключение бесполезно,
 * нужен NaN, который честно не совпадёт ни с истиной, ни с его же входом.
 */
function kingmanWqMultiScoped(rho: number, cv: number, mu: number, c: number): number {
  if (!Number.isFinite(rho) || rho <= 0 || rho >= 1) return NaN;
  return kingmanWqMultiServer(rho, cv * cv, cv * cv, 1 / mu, c);
}

/**
 * Генерирует сценарий с ГАРАНТИЕЙ осмысленности: ρ в рабочей зоне (0.55…0.9),
 * доля возврата заметная (иначе ловушка «забыл петлю» не различима численно).
 */
export function generateChain(seed: number): ChainScenario {
  const rng = mulberry32(seed);
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rng() * xs.length)]!;
  for (let attempt = 0; attempt < 200; attempt++) {
    const p = pick([0.1, 0.15, 0.2, 0.25, 0.3] as const);
    const c = pick([1, 2, 3] as const);
    const mu = pick([1, 1.5, 2] as const);
    const cv = pick([1, 1.5] as const);
    const lambda = Number((pick([0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1.0, 1.2, 1.5] as const) * c).toFixed(3));
    const t = truthOf(lambda, p, c, mu, cv);
    if (!(t.rho > 0.55 && t.rho < 0.9)) continue;
    // наивный ответ (без петли) обязан заметно отличаться — иначе ловушки нет
    const naiveRho = lambda / (c * mu);
    // РЕВЬЮ cdc7009 (H3): прежний порог 0.06 был мёртвым — при ρ>0.55 и p≥0.1
    // разница ρ·p ≥ 0.055 выполняется сама. Поднят до различимого невооружённым глазом.
    if (t.rho - naiveRho < 0.1) continue;
    if (!Number.isFinite(t.wq) || !Number.isFinite(t.l)) continue;
    return { seed, lambda, p, c, mu, cv, truth: t };
  }
  // детерминированный запасной сценарий (ρ≈0.83, различимая петля)
  const fb = truthOf(1, 0.2, 1, 1.5, 1);
  return { seed, lambda: 1, p: 0.2, c: 1, mu: 1.5, cv: 1, truth: fb };
}

export type ChainOutcome =
  | { kind: 'pass' }
  /**
   * Есть корень ошибки. `propagatedTo` — шаги, которые стали неверными ИЗ-ЗА него,
   * хотя формулы там применены правильно (к неверному входу). Именно это и есть
   * урок механики: одна неучтённая деталь портит всё, что ниже по цепочке.
   */
  | { kind: 'error'; root: ChainStep; propagatedTo: ChainStep[] }
  /**
   * Все формулы применены верно (каждый шаг согласован со своим входом), но
   * накопленные округления вывели результат за допуск. Это НЕ ошибка метода.
   */
  | { kind: 'rounding'; firstOff: ChainStep };

export interface ChainVerdict {
  outcome: ChainOutcome;
  /** по каждому шагу: совпал ли с истиной и согласован ли с ВВОДОМ игрока */
  perStep: Array<{ step: ChainStep; matchesTruth: boolean; consistentWithInput: boolean }>;
  message: string;
}

const REL_TOL = 0.1; // Прил. E: analytic ±10%
const close = (a: number, b: number): boolean =>
  Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= REL_TOL * Math.max(1e-9, Math.abs(b));

/**
 * Проверяет цепочку СКВОЗНО. Ключевая идея: каждый шаг пересчитывается дважды —
 * от истины и от ЧИСЕЛ ИГРОКА. Если шаг согласован с собственным входом, но не
 * с истиной, значит формула верна, а ошибка пришла сверху: показываем корень.
 */
export function checkChain(sc: ChainScenario, ans: Partial<Record<ChainStep, number>>): ChainVerdict {
  const a = (s: ChainStep): number => (ans[s] === undefined ? NaN : ans[s]!);

  // что ДОЛЖНО получиться на каждом шаге, если считать по вводу игрока
  const fromInput: Record<ChainStep, number> = {
    lambdaEff: sc.lambda / (1 - sc.p),
    rho: a('lambdaEff') / (sc.c * sc.mu),
    wq: kingmanWqMultiScoped(a('rho'), sc.cv, sc.mu, sc.c),
    l: little(a('lambdaEff'), a('wq') + 1 / sc.mu),
  };

  const perStep = CHAIN_STEPS.map((step) => ({
    step,
    matchesTruth: close(a(step), sc.truth[step]),
    consistentWithInput: close(a(step), fromInput[step]),
  }));

  if (perStep.every((s) => s.matchesTruth)) {
    return { outcome: { kind: 'pass' }, perStep, message: '✅ Цепочка сошлась целиком — и по шагам, и по сквозной проверке.' };
  }

  // РЕВЬЮ cdc7009 (B2): если КАЖДЫЙ шаг согласован с собственным входом, значит
  // формулы применены верно везде, а расхождение с истиной накопилось из
  // округлений (Кингман усиливает ошибку ρ через ρ/(1−ρ)). Обвинять игрока в
  // поломке формулы здесь — ложь: его же per-step диагностика показывает ✅.
  const broken = perStep.find((s) => !s.consistentWithInput);
  if (!broken) {
    const firstOff = perStep.find((s) => !s.matchesTruth)!;
    return {
      outcome: { kind: 'rounding', firstOff: firstOff.step },
      perStep,
      message:
        `🟡 Формулы применены верно на каждом шаге, но точности не хватило: расхождение с эталоном ` +
        `появилось на «${CHAIN_LABEL[firstOff.step]}». Округление ρ бьёт больнее всего — множитель ρ/(1−ρ) ` +
        `усиливает его. Считай промежуточные значения без округления.`,
    };
  }

  // КОРЕНЬ — первый шаг, где число не следует из собственного входа игрока
  // (для первого шага «вход» — это данные задачи, поэтому там корень = ошибка формулы).
  const rootStep = broken.step;
  const rootIdx = CHAIN_STEPS.indexOf(rootStep);

  // Что утащило за собой: шаги НИЖЕ корня, неверные по истине, но корректно
  // посчитанные от собственного (неверного) входа.
  const propagatedTo = perStep
    .filter((s) => CHAIN_STEPS.indexOf(s.step) > rootIdx && !s.matchesTruth && s.consistentWithInput)
    .map((s) => s.step);

  const base = `❌ Корень ошибки — шаг «${CHAIN_LABEL[rootStep]}»: ${CHAIN_HINT[rootStep]}`;
  const tail = propagatedTo.length
    ? ` 🔗 Дальше формулы применены ВЕРНО, но к неверному входу — и ошибка утащила ${propagatedTo.length === 1 ? 'шаг' : 'шаги'}: ` +
      `${propagatedTo.map((s) => CHAIN_LABEL[s].split(' —')[0]).join(', ')}. Это и есть цена одной неучтённой детали.`
    : '';

  return { outcome: { kind: 'error', root: rootStep, propagatedTo }, perStep, message: base + tail };
}

/** Наивный ответ «забыл петлю» — для теста ловушки и для разбора. */
export function naiveNoLoop(sc: ChainScenario): Record<ChainStep, number> {
  const rho = sc.lambda / (sc.c * sc.mu);
  const wq = kingmanWqMultiScoped(rho, sc.cv, sc.mu, sc.c);
  return { lambdaEff: sc.lambda, rho, wq, l: little(sc.lambda, wq + 1 / sc.mu) };
}
