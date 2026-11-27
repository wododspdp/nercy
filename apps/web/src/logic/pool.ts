/**
 * Ф15 — дешёвый пул из 4 обучающих механик. Истина ВЕЗДЕ считается движком
 * (@ops/analytic), не LLM; генерация детерминирована (mulberry32 из seed).
 *   1. spot-the-error — найди первый враущий шаг worksheet (ошибка движковая).
 *   2. calibration    — 80%-интервал + уверенность; движок ведёт coverage+Brier.
 *   3. forensics      — назови врущую метрику дашборда (Литтл/WIP не сходятся).
 *   4. sensitivity    — ранжируй параметры по влиянию на p95 (конечные разности).
 * p95 — аналитический прокси (M/M/c: p95 ≈ 3·W), как в m5.ts (Прил.E).
 */
import { mulberry32 } from '@ops/core';
import { kingmanWqMultiServer, little, spearman, brierScore, calibration, type CalibrationVerdict } from '@ops/analytic';

// ── общий прокси p95 узла ────────────────────────────────────────────────────
function wqOf(lambda: number, mu: number, c: number, cv: number): number {
  const rho = lambda / (c * mu);
  if (rho >= 1) return Infinity;
  return kingmanWqMultiServer(rho, cv * cv, cv * cv, 1 / mu, c);
}
function ctOf(lambda: number, mu: number, c: number, cv: number): number {
  const wq = wqOf(lambda, mu, c, cv);
  return Number.isFinite(wq) ? wq + 1 / mu : Infinity;
}
function p95Proxy(lambda: number, mu: number, c: number, cv: number): number {
  return 3 * ctOf(lambda, mu, c, cv);
}

// ═══ 1. SPOT-THE-ERROR ═══════════════════════════════════════════════════════
export const WS_STEPS = ['rho', 'wq', 'ct', 'l', 'p95'] as const;
export type WsStep = (typeof WS_STEPS)[number];
export const WS_LABEL: Record<WsStep, string> = {
  rho: 'ρ = λ/(c·μ)', wq: 'Wq (Кингман)', ct: 'CT = Wq + τ', l: 'L = λ·CT', p95: 'p95 ≈ 3·CT',
};
const WS_HINT: Record<WsStep, string> = {
  rho: 'делили не на то число серверов (нужно на c)', wq: 'уронили фактор вариабельности (Ca²+Cs²)/2',
  ct: 'забыли прибавить время обслуживания τ', l: 'перевернули закон Литтла (L=λ·CT, не CT/λ)',
  p95: 'забыли множитель хвоста (p95≈3·CT)',
};

export interface SpotScenario {
  lambda: number; mu: number; c: number; cv: number;
  shown: Record<WsStep, number>;   // worksheet, показанный игроку (один шаг искажён + протечка вниз)
  injected: WsStep;                // истина (скрыта)
}

/** Корректный worksheet из движка. */
function correctWorksheet(lambda: number, mu: number, c: number, cv: number): Record<WsStep, number> {
  const rho = lambda / (c * mu);
  const tau = 1 / mu;
  const wq = kingmanWqMultiServer(rho, cv * cv, cv * cv, tau, c);
  const ct = wq + tau;
  const l = little(lambda, ct);
  return { rho, wq, ct, l, p95: 3 * ct };
}
/** Один шаг по КОРРЕКТНЫМ upstream-значениям, но с искажённой формулой. */
function corruptStep(step: WsStep, up: Record<WsStep, number>, s: { lambda: number; mu: number; c: number }): number {
  const { lambda, mu } = s;
  const tau = 1 / mu;
  switch (step) {
    case 'rho': return lambda / ((s.c + 1) * mu);   // посчитал на один сервер больше (c+1)
    case 'wq': return (up.rho / (1 - up.rho)) * tau; // без фактора вариабельности
    case 'ct': return up.wq;                        // забыл +τ
    case 'l': return up.ct / lambda;                // перевернул Литтла
    case 'p95': return up.ct;                       // забыл ×3
  }
}

export function generateSpot(seed: number): SpotScenario {
  const rng = mulberry32(seed);
  const c = 2 + Math.floor(rng() * 2);            // 2..3 (чтобы ρ-ошибка была видна)
  const mu = 1 + rng() * 1.5;
  const cv = 0.6 + rng() * 0.9;                    // 0.6..1.5
  const rhoTarget = 0.55 + rng() * 0.3;            // 0.55..0.85
  const lambda = rhoTarget * c * mu;
  const injected = WS_STEPS[Math.floor(rng() * WS_STEPS.length)]!;

  const correct = correctWorksheet(lambda, mu, c, cv);
  // строим показанный worksheet: до injected — корректно; на injected — искажённая формула
  // по корректным upstream; ПОСЛЕ injected — корректная формула, но по «протёкшим» вниз значениям.
  const shown = { ...correct };
  const idx = WS_STEPS.indexOf(injected);
  shown[injected] = corruptStep(injected, shown, { lambda, mu, c });
  const tau = 1 / mu;
  for (let i = idx + 1; i < WS_STEPS.length; i++) {
    const st = WS_STEPS[i]!;
    if (st === 'wq') shown.wq = kingmanWqMultiServer(shown.rho, cv * cv, cv * cv, tau, c);
    else if (st === 'ct') shown.ct = shown.wq + tau;
    else if (st === 'l') shown.l = little(lambda, shown.ct);
    else if (st === 'p95') shown.p95 = 3 * shown.ct;
  }
  return { lambda, mu, c, cv, shown, injected };
}

/**
 * Дедукция движка: пересчитывает КАЖДЫЙ шаг из ПОКАЗАННЫХ upstream-значений
 * корректной формулой; первый расошедшийся с показанным = корень ошибки.
 * Это и есть «истина» — доказывает однозначную решаемость (тест сверяет с injected).
 */
export function deduceFirstError(sc: SpotScenario): WsStep | null {
  const { lambda, mu, c, cv, shown } = sc;
  const tau = 1 / mu;
  const REL = 1e-6;
  const recompute: Record<WsStep, number> = {
    rho: lambda / (c * mu),
    wq: kingmanWqMultiServer(shown.rho, cv * cv, cv * cv, tau, c),
    ct: shown.wq + tau,
    l: little(lambda, shown.ct),
    p95: 3 * shown.ct,
  };
  for (const st of WS_STEPS) {
    const denom = Math.abs(recompute[st]) + 1e-12;
    if (Math.abs(shown[st] - recompute[st]) / denom > REL) return st;
  }
  return null;
}

export interface SpotVerdict { correct: boolean; injected: WsStep; picked: WsStep; hint: string; }
export function gradeSpot(sc: SpotScenario, picked: WsStep): SpotVerdict {
  return { correct: picked === sc.injected, injected: sc.injected, picked, hint: WS_HINT[sc.injected] };
}

// ═══ 2. CALIBRATION ══════════════════════════════════════════════════════════
export interface CalibItem { id: string; prompt: string; truth: number; unit: string; }
export interface CalibAnswer { lo: number; hi: number; confPct: number; } // confPct 50..99

export function generateCalibItems(seed: number, n = 8): CalibItem[] {
  const rng = mulberry32(seed);
  const items: CalibItem[] = [];
  for (let i = 0; i < n; i++) {
    const c = 1 + Math.floor(rng() * 3);
    const mu = 1 + rng() * 2;
    const cv = 0.5 + rng() * 1.0;
    const lambda = (0.5 + rng() * 0.4) * c * mu;
    const kind = Math.floor(rng() * 3);
    if (kind === 0) items.push({ id: `c${i}`, prompt: `Система: λ=${lambda.toFixed(2)}, μ=${mu.toFixed(2)}, c=${c}. Загрузка ρ?`, truth: lambda / (c * mu), unit: '' });
    else if (kind === 1) items.push({ id: `c${i}`, prompt: `λ=${lambda.toFixed(2)}, μ=${mu.toFixed(2)}, c=${c}, CV=${cv.toFixed(2)}. Среднее время в системе CT?`, truth: ctOf(lambda, mu, c, cv), unit: 'ед.' });
    else items.push({ id: `c${i}`, prompt: `λ=${lambda.toFixed(2)}, μ=${mu.toFixed(2)}, c=${c}, CV=${cv.toFixed(2)}. Число в системе L?`, truth: little(lambda, ctOf(lambda, mu, c, cv)), unit: '' });
  }
  return items;
}

export interface CalibResult {
  perItem: Array<{ id: string; hit: boolean; truth: number }>;
  cov: CalibrationVerdict;      // coverage 80%-интервалов vs номинал
  brier: number;               // по заявленной уверенности confPct
  pass: boolean;               // калибровка ок (номинал в CI покрытия)
}
export function gradeCalibration(items: CalibItem[], answers: Record<string, CalibAnswer>, nominal = 0.8): CalibResult {
  const perItem = items.map((it) => {
    const a = answers[it.id];
    const hit = !!a && it.truth >= Math.min(a.lo, a.hi) && it.truth <= Math.max(a.lo, a.hi);
    return { id: it.id, hit, truth: it.truth };
  });
  const hits = perItem.filter((p) => p.hit).length;
  const cov = calibration(hits, items.length, nominal);
  const probs = items.map((it) => {
    const a = answers[it.id];
    return a ? Math.min(0.99, Math.max(0.5, a.confPct / 100)) : 0.5;
  });
  const outcomes = perItem.map((p) => (p.hit ? 1 : 0) as 0 | 1);
  const brier = brierScore(probs, outcomes);
  return { perItem, cov, brier, pass: cov.ok };
}

// ═══ 3. FORENSICS (дашборд) ══════════════════════════════════════════════════
export const DASH_METRICS = ['lambda', 'th', 'w', 'ct', 'l', 'wip'] as const;
export type DashMetric = (typeof DASH_METRICS)[number];
export const DASH_LABEL: Record<DashMetric, string> = {
  lambda: 'λ (приход)', th: 'Throughput', w: 'W (ожидание)', ct: 'CT (время в системе)', l: 'L (в системе)', wip: 'WIP',
};
export interface DashScenario { tau: number; shown: Record<DashMetric, number>; injected: DashMetric; }

/** Тождества дашборда: TH=λ, CT=W+τ, L=λ·CT, WIP=TH·CT. τ дан. */
function dashIdentities(m: Record<DashMetric, number>, tau: number): Array<{ id: string; members: DashMetric[]; ok: boolean }> {
  const rel = (a: number, b: number) => Math.abs(a - b) / (Math.abs(b) + 1e-12) < 1e-6;
  return [
    { id: 'TH=λ', members: ['th', 'lambda'], ok: rel(m.th, m.lambda) },
    { id: 'CT=W+τ', members: ['ct', 'w'], ok: rel(m.ct, m.w + tau) },
    { id: 'L=λ·CT', members: ['l', 'lambda', 'ct'], ok: rel(m.l, m.lambda * m.ct) },
    { id: 'WIP=TH·CT', members: ['wip', 'th', 'ct'], ok: rel(m.wip, m.th * m.ct) },
  ];
}

export function generateForensics(seed: number): DashScenario {
  const rng = mulberry32(seed);
  const c = 1 + Math.floor(rng() * 3);
  const mu = 1 + rng() * 2;
  const cv = 0.5 + rng() * 1.0;
  const lambda = (0.5 + rng() * 0.35) * c * mu;
  const tau = 1 / mu;
  const w = kingmanWqMultiServer(lambda / (c * mu), cv * cv, cv * cv, tau, c);
  const ct = w + tau;
  const consistent: Record<DashMetric, number> = { lambda, th: lambda, w, ct, l: lambda * ct, wip: lambda * ct };
  const injected = DASH_METRICS[Math.floor(rng() * DASH_METRICS.length)]!;
  const factor = 1 + (rng() < 0.5 ? -1 : 1) * (0.25 + rng() * 0.4); // ±(25..65)%
  const shown = { ...consistent, [injected]: consistent[injected] * factor };
  return { tau, shown, injected };
}

/**
 * Дедукция виноватого: кандидат — метрика, для которой ВСЕ сломанные тождества
 * её содержат И все тождества без неё выполняются. При одиночном искажении такой
 * ровно один (доказывается тестом deduce==injected). null если сломанных нет.
 */
export function deduceLiar(sc: DashScenario): DashMetric | null {
  const ids = dashIdentities(sc.shown, sc.tau);
  const broken = ids.filter((i) => !i.ok);
  if (broken.length === 0) return null;
  // виноватый: тождество сломано ТОГДА И ТОЛЬКО ТОГДА, когда содержит эту метрику.
  // (метрику, «оправданную» несломанным тождеством с её участием, это отсеивает.)
  const candidates = DASH_METRICS.filter((m) =>
    ids.every((i) => i.members.includes(m) === !i.ok),
  );
  return candidates.length === 1 ? candidates[0]! : null;
}

export interface ForensicsView { rows: Array<{ metric: DashMetric; value: number }>; brokenIds: string[]; }
export function forensicsView(sc: DashScenario): ForensicsView {
  return {
    rows: DASH_METRICS.map((m) => ({ metric: m, value: sc.shown[m] })),
    brokenIds: dashIdentities(sc.shown, sc.tau).filter((i) => !i.ok).map((i) => i.id),
  };
}
export interface ForensicsVerdict { correct: boolean; injected: DashMetric; picked: DashMetric; }
export function gradeForensics(sc: DashScenario, picked: DashMetric): ForensicsVerdict {
  return { correct: picked === sc.injected, injected: sc.injected, picked };
}

// ═══ 4. SENSITIVITY — ранжирование ИНТЕРВЕНЦИЙ по эффекту на p95 ═══════════════
// Не «ранжируй 4 параметра» (у гладкой очереди рычаги почти фиксированы → игрируемо,
// ревью Ф15: зашитый ответ сдавал 99.5%), а «какой проект улучшения даёт больший
// выигрыш p95» при СЛУЧАЙНЫХ масштабах — ответ зависит от заданных величин, надо считать.
export const INTERVENTIONS = ['cutLambda', 'addServers', 'speedMu', 'cutCv'] as const;
export type Intervention = (typeof INTERVENTIONS)[number];
export interface SensScenario {
  lambda: number; mu: number; c: number; cv: number;
  /** масштабы интервенций (случайные, свои на сценарий). */
  mag: { cutLambdaPct: number; addServers: number; speedMuPct: number; cutCvAbs: number };
}
export function interventionLabel(sc: SensScenario, iv: Intervention): string {
  const m = sc.mag;
  switch (iv) {
    case 'cutLambda': return `Сжать спрос λ на ${(m.cutLambdaPct * 100).toFixed(0)}%`;
    case 'addServers': return `Добавить ${m.addServers} сервер(а) (c→${sc.c + m.addServers})`;
    case 'speedMu': return `Ускорить сервис μ на ${(m.speedMuPct * 100).toFixed(0)}%`;
    case 'cutCv': return `Стандартизировать: CV −${m.cutCvAbs.toFixed(2)} (→${Math.max(0.1, sc.cv - m.cutCvAbs).toFixed(2)})`;
  }
}
/** Применяет интервенцию → новые (λ,μ,c,cv). */
function applyIntervention(sc: SensScenario, iv: Intervention): { lambda: number; mu: number; c: number; cv: number } {
  const { lambda, mu, c, cv, mag } = sc;
  switch (iv) {
    case 'cutLambda': return { lambda: lambda * (1 - mag.cutLambdaPct), mu, c, cv };
    case 'addServers': return { lambda, mu, c: c + mag.addServers, cv };
    case 'speedMu': return { lambda, mu: mu * (1 + mag.speedMuPct), c, cv };
    case 'cutCv': return { lambda, mu, c, cv: Math.max(0.1, cv - mag.cutCvAbs) };
  }
}
/** Выигрыш p95 от интервенции = p95(base) − p95(после). Больше = лучше. */
export function sensitivityTruth(sc: SensScenario): Record<Intervention, number> {
  const base = p95Proxy(sc.lambda, sc.mu, sc.c, sc.cv);
  const out = {} as Record<Intervention, number>;
  for (const iv of INTERVENTIONS) {
    const a = applyIntervention(sc, iv);
    const after = p95Proxy(a.lambda, a.mu, a.c, a.cv);
    out[iv] = Number.isFinite(base) && Number.isFinite(after) ? base - after : (Number.isFinite(base) ? base : 0);
  }
  return out;
}

export function generateSensitivity(seed: number): SensScenario {
  const rng = mulberry32(seed);
  const c = 1 + Math.floor(rng() * 3);
  const mu = 0.8 + rng() * 1.7;
  const cv = 0.6 + rng() * 1.7;                    // 0.6..2.3
  const rhoTarget = 0.45 + rng() * 0.4;            // 0.45..0.85 (разные режимы)
  const lambda = rhoTarget * c * mu;
  const mag = {
    cutLambdaPct: 0.12 + rng() * 0.33,             // 12..45%
    addServers: 1,                                  // ровно 1 (мощный дискретный рычаг — не давать ×2)
    speedMuPct: 0.12 + rng() * 0.43,               // 12..55%
    cutCvAbs: 0.3 + rng() * 0.7,                     // 0.3..1.0
  };
  return { lambda, mu, c, cv, mag };
}

export interface SensVerdict { rho: number; pass: boolean; truthRank: Intervention[]; improvement: Record<Intervention, number>; }
/** playerOrder: интервенции по убыванию ожидаемого выигрыша (0 = лучшая).
 *  Порог 0.85 ⇒ для n=4 нужен ТОЧНЫЙ порядок (ρ Спирмена дискретен: 1, 0.8, …);
 *  так фикс.ответ не проходит (репро: лучший фикс сдаёт ~16%, истинный — 100%). */
export function gradeSensitivity(sc: SensScenario, playerOrder: Intervention[], threshold = 0.85): SensVerdict {
  const impr = sensitivityTruth(sc);
  const truthVals = INTERVENTIONS.map((iv) => impr[iv]);
  const playerScore = INTERVENTIONS.map((iv) => {
    const rank = playerOrder.indexOf(iv);
    return rank < 0 ? 0 : INTERVENTIONS.length - rank;
  });
  const rho = spearman(truthVals, playerScore);
  const truthRank = [...INTERVENTIONS].sort((a, b) => impr[b] - impr[a]);
  return { rho, pass: rho >= threshold, truthRank, improvement: impr };
}
