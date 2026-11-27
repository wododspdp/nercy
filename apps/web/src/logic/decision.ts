/**
 * Ф41 — артефакт решения: что менять, сколько это стоит, чем рискуем.
 *
 * Это выход инструмента, а не ещё одна таблица метрик. Отличие принципиальное:
 * таблица показывает состояние, артефакт делает УТВЕРЖДЕНИЕ — и потому обязан
 * нести с собой всё, чем это утверждение можно оспорить: интервалы замера,
 * допущения, сценарий, в котором вердикт переворачивается, и границу применимости.
 *
 * Числа считает только движок и `@ops/analytic`. Языковая модель здесь не
 * участвует вообще — даже как редактор текста отчёта: редактор текста в одном
 * шаге от редактора выводов.
 */
import { meanRate } from './payroll.js';
import { ENGINE_VERSION, hashNetwork, type RunResult } from '@ops/core';
import { paybackPeriod, optimalUtilization, type PaybackResult, type Diagnosis } from '@ops/analytic';
import { toNetworkCfg, type SandboxNet } from './sandbox.js';
import type { RunExportMeta } from './export-run.js';
import {
  evaluateEconomics, evaluateRunEconomics, money as moneyIn, specWarnings, trainingPricesNote, MAX_LOSS_SHARE,
  type EconomicsSpec, type EconomicsResult,
} from './economics.js';
import { economicsCostOk } from './findings-money.js';
import { applyIntervention, paysInModel, type Intervention } from './interventions.js';
import { spreadDisclaimer, type ScenarioId, type ScenarioSet } from './uncertainty.js';
import { confidenceNote, marksNote } from './param-marks.js';
import { approvalOwner, nodeTitle } from './approval.js';
import { lostCount, ECONOMICS_LOSS_BASIS } from './losses.js';
import { paybackProbability, paybackProbabilityText, type PaybackProbability } from './payback-prob.js';
import { decisionRobustness, robustnessLines } from './robustness.js';

const mean = (xs: number[]): number => (xs.length === 0 ? 0 : xs.reduce((a, b) => a + b, 0) / xs.length);
const sd = (xs: number[]): number => {
  if (xs.length < 2) return 0;
  const m = mean(xs);
  return Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / (xs.length - 1));
};

export interface Outcome {
  economics: EconomicsResult;
  /** прибыль по КАЖДОЙ репликации — без этого нельзя посчитать парную разность */
  profitPerRep: number[];
  lossShare: number;
  leadP95: number;
  windowLen: number;
  /** самая загруженная станция — для сверки с экономически оптимальной загрузкой */
  maxRho: number;
  /**
   * Б-410: ЧЕЙ это `maxRho` — станции или человека общего пула (`resources`). Пустой `id` — ни одной определённой
   * загрузки не нашлось (тогда `maxRho` = 0).
   */
  maxRhoOf: { kind: 'station' | 'resource'; id: string };
  /** сколько заявок ВОШЛО: отличает «срезали на входе» от «не успели обслужить» */
  arrivals: number;
  /** сеть, на которой это посчитано — нужна отчёту для хеша и провенанса */
  net: SandboxNet;
}

function outcomeOf(net: SandboxNet, reps: RunResult[], spec: EconomicsSpec, warmup = 0): Outcome {
  // ревью 340b150: ФОТ по сменам — на реальном окне [warmup, warmup + windowLen]
  const economics = evaluateEconomics(net, reps, spec, warmup);
  const profitPerRep = reps.map((r) => evaluateRunEconomics(net, r, spec, warmup).profit);
  const arrivals = reps.reduce((a, r) => a + r.arrivals, 0);
  // П6 6.1: доля потерь — из единого источника, тем же базисом, что у экономики
  const lost = reps.reduce((a, r) => a + lostCount(r, ECONOMICS_LOSS_BASIS), 0);
  /**
   * Загрузка самого занятого узла = максимум по станциям от СРЕДНЕГО по репликациям.
   * Максимум-от-максимума (как было) смещён вверх: он берёт самую неудачную
   * репликацию самой занятой станции и подписывает это как «узел работает на X»
   * (ревью Ф41, L-20).
   */
  const rhoSum = new Map<string, number>();
  for (const r of reps) for (const s of r.stations) rhoSum.set(s.id, (rhoSum.get(s.id) ?? 0) + s.rho);
  let maxRho = 0;
  let maxRhoOf: Outcome['maxRhoOf'] = { kind: 'station', id: '' };
  // ревью волны 1 (3а): «не определена» — ни одной КОНЕЧНОЙ загрузки (пустой id), а не «все нули»: первая
  // определённая (даже 0) занимает место, дальше — только строго больше (значение максимума то же, что раньше)
  for (const [id, total] of rhoSum) {
    const avg = total / Math.max(1, reps.length);
    if (Number.isFinite(avg) && (avg > maxRho || maxRhoOf.id === '')) { maxRho = avg; maxRhoOf = { kind: 'station', id }; }
  }
  /**
   * Б-410: у шагов общего пула `rho` станции = NaN (знаменатель «приборы станции × время» не существует), и
   * максимум по станциям молча давал 0 — «самый загруженный узел работает на 0.00» при живой очереди, и вывод
   * «мощность избыточна». Загрузка людей пула — `RunResult.resources[].utilization` (доля СМЕННОГО времени в
   * работе): та же величина, что ρ у прибора, и сравнивается с тем же ρ*. Среднее по репликациям, где она
   * определена (человек без смены — `utilizationUndefined`, NaN — пропускается, а не считается нулём).
   */
  const utilSum = new Map<string, { sum: number; n: number }>();
  for (const r of reps) {
    for (const p of r.resources ?? []) {
      if (!Number.isFinite(p.utilization)) continue;
      const cur = utilSum.get(p.id) ?? { sum: 0, n: 0 };
      utilSum.set(p.id, { sum: cur.sum + p.utilization, n: cur.n + 1 });
    }
  }
  for (const [id, { sum, n }] of utilSum) {
    const avg = sum / n;
    if (avg > maxRho || maxRhoOf.id === '') { maxRho = avg; maxRhoOf = { kind: 'resource', id }; }
  }
  return {
    economics,
    profitPerRep,
    lossShare: arrivals > 0 ? lost / arrivals : 0,
    leadP95: mean(reps.map((r) => r.leadP95)),
    windowLen: reps[0]?.windowLen ?? 0,
    maxRho,
    maxRhoOf,
    arrivals: arrivals / Math.max(1, reps.length),
    net,
  };
}

/**
 * Б-410: кто «самый загруженный» — словами. Станция — прежняя фраза бит-в-бит; человек общего пула — названный
 * («загрузка» человека — доля его СМЕННОГО времени в работе, не доля суток).
 * Ревью волны 1 (3б): `names: false` — без имени человека (Markdown-выгрузка листа: флага «без имён» у листа нет,
 * на экране имя можно, в файле — нет).
 */
function busiestWho(net: SandboxNet, of: Outcome['maxRhoOf'], names = true): string {
  if (of.kind !== 'resource') return 'самый загруженный узел';
  if (!names) return 'самый загруженный исполнитель общего пула (доля сменного времени в работе)';
  const p = net.resources?.find((r) => r.id === of.id);
  return `самый загруженный исполнитель общего пула («${p?.label ?? of.id}», доля сменного времени в работе)`;
}

/**
 * Б-421 (итог ревью волны 2, решение главного): ρ* листа решения — по ТОЙ ЖЕ цене ожидания, что таблица Δприбыли
 * (`spec.costOfDelayPerUnitTime` из `economicsOf`; деньги без «да» владельца не меняем). Если в модели есть общая
 * цена часа ожидания (`costs.waitPerHour["*"]` — та, что у потерь и отделов), своей цены экрана денег
 * (`costs.costOfDelayPerUnitTime`) нет и цены расходятся — цена модели названа одной строкой-пометкой (число, которое
 * лист НЕ использует); иначе null. Цены только по классам (без `*`) одной цены не дают — пометки нет.
 */
export function waitPriceGap(net: Pick<SandboxNet, 'costs'>, spec: Pick<EconomicsSpec, 'costOfDelayPerUnitTime'>): number | null {
  const c = net.costs;
  if (c?.costOfDelayPerUnitTime !== undefined && economicsCostOk('costOfDelayPerUnitTime', c.costOfDelayPerUnitTime)) return null;
  const w = c?.waitPerHour?.['*'];
  if (typeof w !== 'number' || !Number.isFinite(w) || w < 0) return null;
  return w === spec.costOfDelayPerUnitTime ? null : w;
}

/**
 * Разница прибыли — ПАРНЫМИ разностями по репликациям (CRN).
 *
 * Урок Ф24: сравнивать два независимых средних здесь нельзя, точки гоняются на
 * одних и тех же сидах. И делитель SE — число РЕПЛИКАЦИЙ, а не число вариантов:
 * в Ф24 на этом месте добавление конфигураций «доказывало» значимость, не неся
 * никакой информации о сравниваемой паре.
 */
export function pairedGain(variant: number[], baseline: number[]): { gain: number; se: number; pairs: number } {
  const pairs = Math.min(variant.length, baseline.length);
  const diffs = Array.from({ length: pairs }, (_, i) => variant[i]! - baseline[i]!);
  return { gain: mean(diffs), se: pairs > 1 ? sd(diffs) / Math.sqrt(pairs) : 0, pairs };
}

export interface ScenarioGain {
  scenarioId: ScenarioId;
  label: string;
  gain: number;
  se: number;
  lossShare: number;
  leadP95: number;
}

export interface EvaluatedIntervention {
  intervention: Intervention;
  /** Δприбыли на базовом сценарии (точечные оценки) */
  gain: number;
  /** SE парной разности — ШУМ ПРОГОНА, лечится репликациями */
  se: number;
  /** Δ по всем посчитанным сценариям, включая базовый */
  perScenario: ScenarioGain[];
  /** размах Δ по сценариям — НЕОПРЕДЕЛЁННОСТЬ ПАРАМЕТРОВ, репликациями не лечится */
  range?: { lo: number; hi: number; loScenario: ScenarioId; hiScenario: ScenarioId };
  /** сценарии, где выгода исчезает (Δ ≤ 0), хотя на базе она была */
  flips: ScenarioId[];
  /**
   * Сценарии, где ЛИДИРУЕТ уже другая интервенция.
   *
   * Этого вида неустойчивости не было в плане — его нашёл замер: при c=3 и λ 2.4→3.2
   * лидер менялся с «обработка быстрее» на «+1 прибор», при этом обе выгоды
   * оставались положительными, то есть проверка «Δ сменил знак» молчала. Сменившийся
   * ответ — такая же неустойчивость, как исчезнувшая выгода.
   */
  leaderChanges: ScenarioId[];
  /**
   * Несёт ли модель операционную цену этого рычага. Для `false` Δприбыли — это
   * ВЕРХНЯЯ ГРАНИЦА выгоды: цена внедрения в модель не входит.
   */
  paidInModel: boolean;
  /** доля потерянного потока в этом варианте (на базовом сценарии) */
  lossShare: number;
  /**
   * Сколько заявок ДОВЕДЕНО до выхода. Без этого «срезать спрос» выглядит чистым:
   * уронённых ноль, потому что их и не впустили (ревью Ф41, BLOCKER B-1).
   */
  served: number;
  /** сколько заявок вошло — без этого «меньше обслужено» неотличимо от «меньше принято» */
  arrivals: number;
  leadP95: number;
  payback?: PaybackResult;
  /** П6 6.2: доля репликаций, окупивших разовую цену за горизонт (только при `DecisionInput.paybackHorizon`) */
  paybackProb?: PaybackProbability;
  /** финалист ли — то есть считались ли для него сценарии */
  robustnessChecked: boolean;
}

export type VerdictKind = 'act' | 'act-but-unstable' | 'no-gain' | 'no-candidates';

export interface DecisionArtifact {
  /** W4b (М5): валюта модели (`costs.currency`) — подпись денег карточки; нет — «$» */
  currency?: string;
  verdict: { kind: VerdictKind; text: string };
  /** рекомендуемая интервенция (не выдаётся, если выгода в пределах шума) */
  recommended: EvaluatedIntervention | null;
  ranked: EvaluatedIntervention[];
  /**
   * Рычаги, чью цену модель НЕ несёт: их Δприбыли — верхняя граница выгоды.
   * Показываются отдельным списком с вопросом «сколько стоит этого добиться»,
   * а не смешиваются с оплаченными в общем рейтинге.
   */
  upperBoundOnly: EvaluatedIntervention[];
  /**
   * Почему рекомендация именно такая: оптимальная загрузка ПРИ ЭТИХ ЦЕНАХ против
   * фактической. Без этого вердикт выглядит открытием, будучи следствием прайса —
   * замер показал, что при дефолтных ценах «+1 прибор» лидирует в 93% случайных
   * сетей просто потому, что ρ* = 0.37, а сети живут при ρ ≈ 0.45…0.95.
   */
  economicContext: {
    rhoStar: number;
    /** NaN — загрузка не определена ни у шагов, ни у людей пула (ревью волны 1, 3а) */
    rhoActual: number;
    text: string;
    /** ревью волны 1 (3б): тот же текст без имени человека — для Markdown-выгрузки; нет поля — текст без имён и так */
    textNoNames?: string;
    /**
     * Б-421 (ревью волны 2): в модели своя цена часа ожидания (`costs.waitPerHour`), а деньги листа — по другой;
     * одна строка-пометка на листе и в Markdown. Нет поля — расхождения нет (`waitPriceGap`)
     */
    waitNote?: string;
  };
  baseline: Outcome;
  scenarios: ScenarioSet;
  /** предупреждения: цены, деградация, потеря потока */
  warnings: string[];
  /** что ДОПУЩЕНО, а не измерено */
  assumptions: string[];
  /** диагнозы честности данных (блок A); `stop` — в шапку */
  diagnoses: Diagnosis[];
  bottleneck: { node: string | null; migrations: number };
  meta: RunExportMeta;
  spec: EconomicsSpec;
  /** сколько прогонов DES потрачено — чтобы цена ответа была видна */
  runsUsed: number;
  /** аудит 07.11: какие цены остались учебными — читать до вердикта; null — все цены свои */
  pricesNote: string | null;
  /** честность 07.11: какие числа модели не на замере («не задано», «условно», «из интервью»); null — таких нет */
  marksNote: string | null;
  /** Б4: уверенность помеченных чисел (черновик / подтверждено / решено); null — меток нет */
  confidenceNote: string | null;
}

export interface DecisionInput {
  net: SandboxNet;
  spec: EconomicsSpec;
  candidates: Intervention[];
  scenarios: ScenarioSet;
  /** прогон одной сети: R репликаций на общих сидах (CRN обеспечивает вызывающий) */
  run: (net: SandboxNet, tag: string) => Promise<RunResult[]>;
  meta: RunExportMeta;
  bottleneck?: { node: string | null; migrations: number };
  /**
   * Сквозной прогон private reference case (11.11): ГЛАВНАЯ причина ожидания, если её лекарства в каталоге рычагов нет («нет в
   * смене» — лечится сменами, а рычаги карточки — про мощность и скорость). Встаёт первой оговоркой: без неё «текущая
   * конфигурация лучше всех рассмотренных» читалось как «делать нечего».
   */
  causeNote?: string;
  diagnoses?: Diagnosis[];
  assumptions?: string[];
  /** сколько интервенций проверять на робастность (защита от взрыва прогонов) */
  maxFinalists?: number;
  /**
   * П6 6.2: горизонт окупаемости в единицах модельного времени («за N месяцев» → N × единиц в месяце). Задан —
   * у финалистов с разовой ценой появляется `paybackProb`; не задан — артефакт прежний до бита.
   */
  paybackHorizon?: number;
  onProgress?: (done: number, total: number, what: string) => void;
}

export const DEFAULT_MAX_FINALISTS = 4;

/**
 * Отбор финалистов: топ-N по выгоде ПЛЮС все, чей интервал ±2·SE пересекается с
 * интервалом лидера.
 *
 * Отсекать по точке нельзя — это ровно тот дефект, ради которого пишется фаза:
 * интервенция, отставшая на величину меньше шума, отстала недоказуемо, и выкинуть
 * её значило бы принять шум за результат.
 */
export function pickFinalists(ranked: EvaluatedIntervention[], maxFinalists: number): EvaluatedIntervention[] {
  if (ranked.length === 0) return [];
  const leader = ranked[0]!;
  const leaderLo = leader.gain - 2 * leader.se;
  const out: EvaluatedIntervention[] = [];
  /**
   * Без `break`: `ranked` отсортирован по ТОЧКЕ, а пересечение зависит ещё и от
   * ширины интервала, поэтому оно НЕ монотонно (ревью Ф41, M-8). Ранний выход
   * терял именно тех, ради кого правило писалось, — отставших с широким
   * интервалом, то есть самых недоказуемо отставших. Список кандидатов измеряется
   * десятками, полный проход ничего не стоит.
   */
  for (const iv of ranked) {
    if (out.length < maxFinalists || iv.gain + 2 * iv.se >= leaderLo) out.push(iv);
  }
  return out;
}

export async function buildDecision(input: DecisionInput): Promise<DecisionArtifact> {
  const { net, spec, candidates, scenarios, run, meta } = input;
  // W4b (М5): подпись валюты — из модели (`costs.currency`); числа те же. Нет валюты — «$», как было
  const currency = net.costs?.currency;
  const money = (x: number): string => moneyIn(x, currency);
  /** цена без округления до целого (ставки бывают дробными) — с подписью валюты модели */
  const cur = (x: number): string => (currency !== undefined && currency !== '' && currency !== '$' ? `${x} ${currency}` : `$${x}`);
  const maxFinalists = input.maxFinalists ?? DEFAULT_MAX_FINALISTS;
  const base = scenarios.scenarios.find((s) => s.id === 'base') ?? { id: 'base' as const, label: 'база', net, shifts: [] };
  const others = scenarios.scenarios.filter((s) => s.id !== 'base');

  let runsUsed = 0;
  /**
   * Оценка на фазе 1 заведомо приблизительна: финалистов может оказаться БОЛЬШЕ квоты
   * (правило пересечения интервалов ±2·SE их добирает). Поэтому total пересчитывается,
   * как только состав финалистов известен — счётчик «45 из 41» подрывал бы доверие
   * к отчёту раньше, чем читатель дойдёт до вердикта.
   */
  let totalEstimate = 1 + candidates.length + others.length * (1 + Math.min(maxFinalists, candidates.length));
  const progress = (what: string): void => {
    runsUsed++;
    input.onProgress?.(runsUsed, totalEstimate, what);
  };

  /* ── фаза 1: отбор на базовом сценарии ── */
  const baseReps = await run(base.net, 'база');
  progress('база');
  const baseline = outcomeOf(base.net, baseReps, spec, meta.warmup);

  /**
   * Неприменимые рычаги и пропуски сценариев НЕ исчезают: они собираются сюда и
   * попадают в отчёт. Молчаливый `continue` был бы тем же дефектом, что закрывал
   * парсер Ф40 — потеря, задокументированная как норма.
   */
  const skipped: string[] = [];
  const evaluated: EvaluatedIntervention[] = [];
  /** П6 6.2: парные Δприбыли по репликациям на базе — вне артефакта, чтобы без горизонта он не менялся */
  const baseDiffs = new Map<Intervention, number[]>();
  for (const iv of candidates) {
    let variantNet: SandboxNet;
    try {
      variantNet = applyIntervention(base.net, iv);
    } catch (e) {
      skipped.push(`«${iv.label}» не рассматривался: ${e instanceof Error ? e.message : String(e)}`);
      continue;
    }
    const reps = await run(variantNet, iv.label);
    progress(iv.label);
    const o = outcomeOf(variantNet, reps, spec, meta.warmup);
    const { gain, se } = pairedGain(o.profitPerRep, baseline.profitPerRep);
    const pairs = Math.min(o.profitPerRep.length, baseline.profitPerRep.length);
    baseDiffs.set(iv, Array.from({ length: pairs }, (_, i) => o.profitPerRep[i]! - baseline.profitPerRep[i]!));
    evaluated.push({
      intervention: iv,
      gain,
      se,
      perScenario: [{ scenarioId: 'base', label: base.label, gain, se, lossShare: o.lossShare, leadP95: o.leadP95 }],
      flips: [],
      leaderChanges: [],
      paidInModel: paysInModel(iv),
      lossShare: o.lossShare,
      served: o.economics.served,
      arrivals: o.arrivals,
      leadP95: o.leadP95,
      robustnessChecked: false,
    });
  }
  evaluated.sort((a, b) => b.gain - a.gain);

  /* ── фаза 2: робастность финалистов по сценариям параметров ── */
  /**
   * Финалисты набираются ПО ГРУППАМ: оплаченные моделью рычаги отдельно от тех,
   * чью цену модель не несёт. Иначе бесплатные рычаги, систематически выигрывающие
   * по Δприбыли (замер: 70% лидерства), забили бы весь бюджет прогонов, и ни один
   * оплаченный вариант не получил бы проверки на робастность.
   */
  const paidRanked = evaluated.filter((e) => e.paidInModel);
  const freeRanked = evaluated.filter((e) => !e.paidInModel);
  const finalists = [...pickFinalists(paidRanked, maxFinalists), ...pickFinalists(freeRanked, 1)];
  totalEstimate = 1 + candidates.length + others.length * (1 + finalists.length);
  for (const sc of others) {
    const scBaseReps = await run(sc.net, `${sc.label} · база`);
    progress(`${sc.label} · база`);
    const scBase = outcomeOf(sc.net, scBaseReps, spec, meta.warmup);
    for (const ev of finalists) {
      let variantNet: SandboxNet;
      try {
        variantNet = applyIntervention(sc.net, ev.intervention);
      } catch (e) {
        /**
         * Пропуск сценария у ФИНАЛИСТА опаснее, чем пропуск кандидата: диапазон
         * «по сценариям» посчитается по неполному набору и окажется УЖЕ реального,
         * то есть риск будет занижен. Сценарии двигают только числа, структуру не
         * трогают, поэтому попасть сюда нечем — но если попадём, это будет сказано.
         */
        skipped.push(`«${ev.intervention.label}» не проверен в сценарии «${sc.label}»: ${e instanceof Error ? e.message : String(e)} — диапазон по сценариям НЕПОЛНЫЙ и занижает риск`);
        continue;
      }
      const reps = await run(variantNet, `${sc.label} · ${ev.intervention.label}`);
      progress(`${sc.label} · ${ev.intervention.label}`);
      const o = outcomeOf(variantNet, reps, spec, meta.warmup);
      const { gain, se } = pairedGain(o.profitPerRep, scBase.profitPerRep);
      ev.perScenario.push({ scenarioId: sc.id, label: sc.label, gain, se, lossShare: o.lossShare, leadP95: o.leadP95 });
    }
  }

  for (const ev of finalists) {
    ev.robustnessChecked = ev.perScenario.length > 1;
    if (!ev.robustnessChecked) continue;
    let lo = ev.perScenario[0]!;
    let hi = ev.perScenario[0]!;
    for (const p of ev.perScenario) {
      if (p.gain < lo.gain) lo = p;
      if (p.gain > hi.gain) hi = p;
    }
    ev.range = { lo: lo.gain, hi: hi.gain, loScenario: lo.scenarioId, hiScenario: hi.scenarioId };
    // переворот считается только для тех, у кого выгода на базе БЫЛА: если её не
    // было и там, «переворот» — не новость, а повтор того же вывода
    ev.flips = ev.gain > 0 ? ev.perScenario.filter((p) => p.gain <= 0).map((p) => p.scenarioId) : [];
  }

  /* ── окупаемость ── */
  for (const ev of finalists) {
    const capex = ev.intervention.capex;
    if (capex === undefined) continue;
    const win = baseline.windowLen;
    if (!(win > 0)) continue;
    /**
     * Границы выгоды берутся ШИРЕ из двух источников — шума прогона (±2·SE) и
     * разброса по сценариям. Взять один значило бы занизить неопределённость
     * ровно на величину второго.
     */
    const lo = Math.min(ev.gain - 2 * ev.se, ev.range?.lo ?? Number.POSITIVE_INFINITY);
    const hi = Math.max(ev.gain + 2 * ev.se, ev.range?.hi ?? Number.NEGATIVE_INFINITY);
    ev.payback = paybackPeriod(capex, ev.gain / win, { lo: lo / win, hi: hi / win });
    const diffs = baseDiffs.get(ev.intervention);
    if (input.paybackHorizon !== undefined && diffs !== undefined && diffs.length > 0) {
      ev.paybackProb = paybackProbability(capex, diffs, win, input.paybackHorizon);
    }
  }

  /* ── вердикт ── */
  const warnings: string[] = input.causeNote !== undefined ? [input.causeNote] : [];
  /*
   * ⚠ ЗДЕСЬ БЫЛ `best = finalists.find((e) => e.paidInModel)` — выбор
   * рекомендации ДО гарда деградации: первый оплаченный рычаг без сортировки
   * и без проверки, не режет ли он поток. Ровно это и был BLOCKER Ф41
   * («Менять: срезать спрос на 20%», и ни слова про пятую часть клиентов).
   * Значение перестало читаться, когда появились `clean` и `recommendedRaw`
   * ниже. Убрано намеренно: живая переменная с таким именем — приглашение
   * вернуть прежнее поведение. Замок на замену: decision.test.ts, «Ф41 ·
   * ревью B-1/B-2: „срезать спрос“ — это тоже потеря клиентов».
   */
  /**
   * Деградация: интервенция может выигрывать по деньгам, ТЕРЯЯ поток (время в
   * системе оплачивают все заявки, поэтому отсечение части разгружает остальных).
   * Ф24 закрыл это на U-кривой; здесь тот же гард обязателен, иначе артефакт
   * порекомендует ронять клиентов, не сказав этого вслух.
   *
   * 🔴 Ревью Ф41 (BLOCKER): доли `dropped` НЕДОСТАТОЧНО. Рычаг «срезать спрос»
   * режет поток НА ИСТОЧНИКЕ — уронённых ноль, `arrivals` уже уменьшены, и
   * `lossShare` выходит ровно 0.0000. Замер: λ=3.8, c=4, дорогой прибор →
   * вердикт «Менять: срезать спрос на 20%», прибыль $123 158, и НИ СЛОВА о том,
   * что пятая часть клиентов не обслужена. Тот же чит, что закрывали в Ф24,
   * только через другую дверь.
   *
   * Поэтому меряем ОБСЛУЖЕННЫХ относительно базы: сколько заявок довели до
   * выхода. Это ловит и «уронить», и «не впустить» — а разница между ними
   * клиенту не видна.
   */
  const servedShortfall = (ev: EvaluatedIntervention): number =>
    baseline.economics.served > 0 ? (baseline.economics.served - ev.served) / baseline.economics.served : 0;
  const degrades = (ev: EvaluatedIntervention): boolean =>
    ev.lossShare > Math.max(MAX_LOSS_SHARE, baseline.lossShare + 1e-12) ||
    servedShortfall(ev) > MAX_LOSS_SHARE;
  /**
   * Рекомендация берётся ТОЛЬКО из рычагов, чью цену модель несёт. «Ускорить
   * обработку на 20%» в модели бесплатно — если бы это было бесплатно и в жизни,
   * это уже было бы сделано. Такие варианты уходят в отдельный список верхних границ.
   */
  // сортировка ЯВНАЯ: полагаться на порядок конкатенации групп нельзя — мутационный
  // пруф показал, что при таком порядке снятие фильтра `paidInModel` проходило мимо тестов
  const clean = finalists.filter((ev) => ev.paidInModel && !degrades(ev)).sort((a, b) => b.gain - a.gain);
  const recommendedRaw = clean[0] ?? null;
  // список ТОТ ЖЕ, что печатается в отчёте: раньше поле артефакта и таблица
  // Markdown собирались по разным правилам под одним названием (ревью Ф41, L-19)
  const upperBoundOnly = evaluated.filter((ev) => !ev.paidInModel);
  const significantUpper = upperBoundOnly.filter((ev) => ev.gain > 2 * ev.se);
  if (significantUpper.length > 0) {
    const top = significantUpper[0]!;
    warnings.push(
      `«${top.intervention.label}» даёт по модели ${money(top.gain)} — но это ВЕРХНЯЯ ГРАНИЦА: ` +
        'операционной цены такого улучшения в модели нет (за приборы и буфер она платит, за ускорение и снижение разброса — нет). ' +
        'Прежде чем сравнивать с остальными, нужно знать, сколько стоит этого добиться.',
    );
  }

  /** Все деградирующие финалисты, а не только лучший: молчать нельзя ни о ком. */
  for (const bad of finalists.filter((ev) => ev.paidInModel && degrades(ev))) {
    const gap = recommendedRaw ? bad.gain - recommendedRaw.gain : 0;
    const short = servedShortfall(bad);
    // причина называется ЯВНО: «уронили» и «не впустили» — разные механизмы,
    // но клиенту одинаково не помогли, и путать их в отчёте нельзя
    /**
     * Недообслуживание бывает трёх видов, и путать их в отчёте нельзя:
     * заявки ОТБРОШЕНЫ (буфер/DLQ), НЕ ВПУЩЕНЫ (срезан спрос на источнике) или
     * НЕ УСПЕЛИ выйти (перегруз, очередь висит на горизонте). Первая версия
     * подписывала все три как «срезан на входе» — и врала на перегруженной сети.
     */
    const inflowCut = baseline.arrivals > 0 && (baseline.arrivals - bad.arrivals) / baseline.arrivals > MAX_LOSS_SHARE;
    const how = bad.lossShare > MAX_LOSS_SHARE
      ? `теряет ${(bad.lossShare * 100).toFixed(1)}% потока (не приняты, ушли не дождавшись или погибли в DLQ)`
      : inflowCut
        ? `обслуживает на ${(short * 100).toFixed(1)}% заявок МЕНЬШЕ базовой конфигурации — поток срезан на входе, а не отброшен`
        : `обслуживает на ${(short * 100).toFixed(1)}% заявок МЕНЬШЕ базовой конфигурации при том же входящем потоке — заявки не успевают выйти (очередь висит на горизонте)`;
    warnings.push(
      `«${bad.intervention.label}» ${how}` +
        (recommendedRaw && gap > 0 ? ` и при этом обходит лучший честный вариант на ${money(gap)}` : '') +
        '. В рекомендацию он не вынесен: время в системе оплачивают все заявки, поэтому отсечение части потока ' +
        'разгружает остальных — это законный расчёт, но не то, что можно молча предложить руководителю.',
    );
  }

  /**
   * Смена лидера по сценариям — вторая форма неустойчивости, найденная замером.
   * Сравниваются только сопоставимые варианты (оплаченные моделью, без деградации):
   * иначе «лидером» в сценарии объявлялся бы бесплатный рычаг, которого нет в
   * рекомендации по построению.
   */
  const comparable = finalists.filter((ev) => ev.paidInModel && !degrades(ev));
  if (recommendedRaw && comparable.length > 1) {
    const changed: ScenarioId[] = [];
    for (const sc of others) {
      let leader: EvaluatedIntervention | null = null;
      let bestGain = Number.NEGATIVE_INFINITY;
      for (const ev of comparable) {
        const p = ev.perScenario.find((x) => x.scenarioId === sc.id);
        if (p && p.gain > bestGain) {
          bestGain = p.gain;
          leader = ev;
        }
      }
      if (leader && leader !== recommendedRaw) changed.push(sc.id);
    }
    recommendedRaw.leaderChanges = changed;
  }

  /**
   * Экономический контекст: при ЭТИХ ценах оптимальная загрузка равна
   * ρ* = 1/(1+√(h/k)) и от физики системы не зависит вовсе (μ сокращается, Ф24).
   * Замер показал, зачем это в отчёте: при дефолтных ценах ρ*=0.37, и потому
   * «+1 прибор» лидировал в 93% случайных сетей — не как открытие про систему,
   * а как следствие прайса. Читатель обязан видеть, чем задан ответ.
   */
  let economicContext: DecisionArtifact['economicContext'];
  try {
    // ревью 340b150 (M4): цена человека — ставка из ФОТ (средняя по оплачиваемому времени), а не учебный «прибор»
    const mr = meanRate(net, spec.costPerServer, meta.warmup, meta.horizon - meta.warmup);
    // Б-421 (ревью волны 2): ρ* — по той же цене ожидания, что таблица Δприбыли; цена модели — пометкой ниже
    const rhoStar = optimalUtilization(spec.costOfDelayPerUnitTime, mr.rate);
    // ревью волны 1 (3а): загрузки нет ни у шагов, ни у людей пула — числа «0.00» и вывода об избытке нет
    const loadKnown = baseline.maxRhoOf.id !== '';
    const rhoActual = loadKnown ? baseline.maxRho : NaN;
    const head =
      `При ваших ценах (ожидание ${cur(spec.costOfDelayPerUnitTime)} против ${cur(Number(mr.rate.toPrecision(4)))} за человека в единицу времени${mr.known ? ' — средняя ставка ФОТ' : ' — часть ставок не задана, по цене прибора'}) ` +
      `экономически оптимальная загрузка ρ* = ${rhoStar.toFixed(2)}`;
    const tail = rhoActual > rhoStar + 0.05
      ? 'Система загружена выше экономического оптимума — почти любое добавление мощности будет окупаться, и это следствие соотношения цен, а не открытие про вашу систему.'
      : rhoActual < rhoStar - 0.05
        ? 'Система загружена НИЖЕ экономического оптимума — мощность избыточна при этих ценах.'
        : 'Загрузка близка к экономическому оптимуму при этих ценах.';
    const textOf = (names: boolean): string => (loadKnown
      ? `${head}, а ${busiestWho(net, baseline.maxRhoOf, names)} работает на ${rhoActual.toFixed(2)}. ${tail}`
      : `${head}; загрузка не определена ни у шагов, ни у людей общего пула — сравнивать с оптимумом нечего, вывода об избытке или нехватке мощности нет.`);
    const text = textOf(true);
    const textNoNames = textOf(false);
    const gap = waitPriceGap(net, spec);
    const waitNote = gap === null ? undefined
      : `в модели цена часа ожидания ${cur(gap)} (costs.waitPerHour) — денежные расчёты листа пока по ${cur(spec.costOfDelayPerUnitTime)}; чтобы учесть — задайте costs.costOfDelayPerUnitTime`;
    economicContext = { rhoStar, rhoActual, text, ...(textNoNames !== text ? { textNoNames } : {}), ...(waitNote !== undefined ? { waitNote } : {}) };
  } catch {
    economicContext = { rhoStar: NaN, rhoActual: baseline.maxRhoOf.id !== '' ? baseline.maxRho : NaN, text: 'Оптимальная загрузка не определена: цена прибора должна быть > 0.' };
  }

  /**
   * Оценён ли вообще шум прогона. При R=1 парных разностей нет, `pairedGain`
   * честно отдаёт se=0 — но порог значимости `gain ≤ 2·se` превращается в
   * `gain ≤ 0`, и ЛЮБАЯ выгода объявляется доказанной (ревью Ф41, H-7).
   * Ноль здесь означает «не измерено», и вердикт обязан это сказать.
   */
  const noiseEstimated = baseline.profitPerRep.length > 1;

  let verdict: DecisionArtifact['verdict'];
  let recommended: EvaluatedIntervention | null = null;
  if (evaluated.length === 0) {
    verdict = { kind: 'no-candidates', text: 'Ни одна интервенция из словаря к этой сети неприменима — менять нечего.' };
  } else if (!recommendedRaw) {
    /**
     * Пустая рекомендация при непустом рейтинге — это НЕ «выгоды нет». Причина
     * другая, и называть её обязательно (ревью Ф41, H-6): раньше здесь печаталось
     * «не даёт выгоды, отличимой от шума» даже когда лучший вариант зарабатывал
     * $13 326 при 2·SE = $0 и был отсеян за потерю 29.7% потока.
     */
    const degraded = finalists.filter((ev) => ev.paidInModel && degrades(ev));
    const freeOnly = evaluated.every((ev) => !ev.paidInModel);
    verdict = {
      kind: 'no-gain',
      text: degraded.length > 0
        ? `Рекомендации нет: варианты, которые зарабатывают (лучший — «${degraded[0]!.intervention.label}», ${money(degraded[0]!.gain)}), ` +
          'делают это за счёт НЕОБСЛУЖЕННЫХ заявок. Это не «выгоды нет» — это «выгода есть, но такой ценой её нельзя предлагать». ' +
          'Подробности в разделе рисков.'
        : freeOnly
          ? 'Рекомендации нет: все рассмотренные рычаги — те, чью операционную цену модель не несёт. ' +
            'Их эффект показан как верхняя граница; чтобы сравнивать всерьёз, нужна цена внедрения.'
          : 'Рекомендации нет: ни один применимый рычаг не даёт положительной выгоды на этих ценах.',
    };
  } else if (!(recommendedRaw.gain > 2 * recommendedRaw.se) || !noiseEstimated) {
    const b = recommendedRaw;
    verdict = {
      kind: 'no-gain',
      text: !noiseEstimated
        ? `Шум прогона НЕ ОЦЕНЁН: репликация всего одна, парных разностей нет, и 2·SE = $0 означает «не измерено», а не «нулевая погрешность». ` +
          `Лучший вариант — «${b.intervention.label}» (${money(b.gain)}), но доказать, что это не случайность одного прогона, нечем: подними число репликаций.`
        : b.gain <= 0
          // «лучшая — минус два миллиона» читается как насмешка: при отрицательной
          // выгоде честнее сказать, что улучшений не нашлось вовсе. Сквозной прогон private reference case: при выгоде ровно 0
          // («УХУДШАЕТ на $0») — не меняет результат
          ? `Ни одна из ${evaluated.length} рассмотренных интервенций не улучшает ситуацию: даже лучшая — ` +
            (Math.round(b.gain) === 0
              ? `«${b.intervention.label}» — результат не меняет. Среди рассмотренных изменений лучше текущей конфигурации нет.`
              : `«${b.intervention.label}» — УХУДШАЕТ результат на ${money(-b.gain)}. Текущая конфигурация лучше всех рассмотренных изменений.`)
          : `Ни одна из ${evaluated.length} рассмотренных интервенций не даёт выгоды, отличимой от шума прогона. ` +
            `Лучшая — «${b.intervention.label}»: ${money(b.gain)} при 2·SE = ${money(2 * b.se)}. ` +
            'Это НЕ «всё хорошо»: это значит, что на текущих данных и ценах разницу доказать нельзя — ' +
            'нужны либо более длинные прогоны, либо разведённые цены, либо другой рычаг.',
    };
  } else {
    recommended = recommendedRaw;
    const unstable = recommended.flips.length > 0 || recommended.leaderChanges.length > 0;
    verdict = unstable
      ? {
          kind: 'act-but-unstable',
          text:
            `«${recommended.intervention.label}» выигрывает ${money(recommended.gain)} на точечных оценках, но ответ НЕ УСТОЙЧИВ внутри интервала замера: ` +
            (recommended.flips.length > 0 ? `выгода исчезает в сценарии(ях) ${recommended.flips.join(', ')}. ` : '') +
            (recommended.leaderChanges.length > 0 ? `в сценарии(ях) ${recommended.leaderChanges.join(', ')} выигрывает уже другой вариант. ` : '') +
            'Сузить это можно только данными (более длинный лог), а не более длинным прогоном: ' +
            'репликации лечат шум прогона, а не незнание параметров.',
        }
      : {
          kind: 'act',
          text:
            `Менять: «${recommended.intervention.label}». Выгода ${money(recommended.gain)} за окно ` +
            `(2·SE = ${money(2 * recommended.se)})` +
            (recommended.range
              ? `, по сценариям параметров ${money(recommended.range.lo)}…${money(recommended.range.hi)}`
              : '') +
            '.',
        };
  }

  warnings.push(...skipped);
  warnings.push(
    ...specWarnings(spec, {
      meanLeadTime: mean(baseReps.map((r) => r.leadP50)),
      tailLeadTime: mean(baseReps.map((r) => r.leadP95)),
      anyMeetsSlo: baseReps.some((r) => r.leadP95 <= spec.sloLeadTime),
    }),
  );

  return {
    verdict,
    recommended,
    ranked: evaluated,
    ...(currency !== undefined ? { currency } : {}),
    upperBoundOnly,
    economicContext,
    baseline,
    scenarios,
    warnings,
    assumptions: input.assumptions ?? net.provenance?.assumptions ?? [],
    diagnoses: input.diagnoses ?? net.provenance?.diagnoses ?? [],
    bottleneck: input.bottleneck ?? { node: null, migrations: 0 },
    meta,
    spec,
    runsUsed,
    pricesNote: trainingPricesNote(spec),
    marksNote: marksNote(net),
    confidenceNote: confidenceNote(net),
  };
}

/* ─────────────────────────── рендер артефакта ─────────────────────────── */

const fmtNum = (x: number, d = 2): string => (Number.isFinite(x) ? x.toFixed(d) : '—');

export function paybackText(p: PaybackResult, windowLen: number): string {
  switch (p.kind) {
    case 'never':
      return 'не окупается (выгода неположительна)';
    case 'immediate':
      return 'окупается сразу (разовая цена нулевая)';
    case 'uncertain':
      return (
        `≈${fmtNum(p.periods, 1)} ед. времени (${fmtNum(p.periods / windowLen, 2)} окна наблюдения)` +
        (p.range ? `, при благоприятном исходе от ${fmtNum(p.range.lo, 1)}` : '') +
        ', но при неблагоприятном сценарии НЕ окупается вовсе — интервал выгоды накрывает ноль'
      );
    default:
      return (
        `≈${fmtNum(p.periods, 1)} ед. времени (${fmtNum(p.periods / windowLen, 2)} окна наблюдения)` +
        (p.range ? `, диапазон ${fmtNum(p.range.lo, 1)}…${fmtNum(p.range.hi, 1)}` : '')
      );
  }
}

/**
 * Б-360/Б-420: подпись входа блока «держится» — ОДНА строка на Markdown и лист на экране (`components/DecisionPanel.tsx`
 * её импортирует; второй копии нет).
 */
export const DECISION_MD_ROBUST_BASIS = 'По сценариям интервалов замера этой карточки (Δприбыли — в таблице выше), без нового прогона. У «Чувствительности» и «Отчёта» вход другой — вилки меток чисел.';

/**
 * Markdown-отчёт. Порядок разделов тот же, что на экране: вердикт → что менять →
 * сколько стоит → чем рискуем → воспроизводимость. Раздел рисков не сворачивается
 * и не уезжает в подвал — предупреждение, до которого надо доскроллить, не
 * предупреждение (правило вкладки 📥 из Ф40).
 */
export function renderDecisionMarkdown(a: DecisionArtifact): string {
  const money = (x: number): string => moneyIn(x, a.currency);
  const L: string[] = [];
  const win = a.baseline.windowLen;
  L.push('# Артефакт решения');
  L.push('');
  // аудит 07.11: учебные цены — до вердикта, иначе суммы читаются как деньги бизнеса
  if (a.pricesNote) {
    L.push(`> ⚠ ${a.pricesNote}`);
    L.push('');
  }
  if (a.marksNote) {
    L.push(`> ⚑ ${a.marksNote}`);
    L.push('');
  }
  if (a.confidenceNote) {
    L.push(`> ◐ ${a.confidenceNote}`);
    L.push('');
  }
  L.push(`**Вердикт.** ${a.verdict.text}`);
  L.push('');

  const stops = a.diagnoses.filter((d) => d.level === 'stop');
  if (stops.length > 0) {
    L.push('## ⛔ Данные под вопросом — читать до вердикта');
    L.push('');
    for (const d of stops) L.push(`- ${d.message}`);
    L.push('');
  }

  L.push('## Что менять');
  L.push('');
  if (a.recommended) {
    const r = a.recommended;
    L.push(`**${r.intervention.label}**`);
    L.push('');
    if (a.bottleneck.node) {
      L.push(
        (approvalOwner(a.bottleneck.node) !== null
          // ревью 9d7ca8a (H3): затор на согласовании — рычагов для него в каталоге нет, и это сказано
          ? `Узкое место по записи прогона — ${nodeTitle(a.bottleneck.node)}: рычагов согласования в каталоге нет `
            + '(снизить долю согласований, второй согласующий — правкой схемы и сравнением вариантов)'
          : `Узкое место по записи прогона — «${a.bottleneck.node}»`) +
          (a.bottleneck.migrations > 0 ? `; за прогон затор переезжал ${a.bottleneck.migrations} раз(а), поэтому кандидаты строились не по одному узлу` : ''),
      );
      L.push('');
    }
  } else {
    L.push('_Рекомендации нет — см. вердикт._');
    L.push('');
  }

  L.push('## Сколько это стоит');
  L.push('');
  // ревью волны 1 (3б): в файле — без имени человека (на экране лист его называет)
  L.push(`_${a.economicContext.textNoNames ?? a.economicContext.text}_`);
  if (a.economicContext.waitNote !== undefined) {
    L.push('');
    L.push(`_${a.economicContext.waitNote}_`);
  }
  L.push('');
  const row = (ev: EvaluatedIntervention): string => {
    const range = ev.range ? `${money(ev.range.lo)}…${money(ev.range.hi)}` : '_не считался_';
    /**
     * Три РАЗНЫХ состояния, которые нельзя схлопывать в одну фразу (ревью Ф41, M-14):
     * цена не задана · цена задана, но робастность не считалась (не финалист) ·
     * срок посчитан.
     */
    const pay = ev.payback
      ? paybackText(ev.payback, win)
      : ev.intervention.capex === undefined
        ? '_цена не задана_'
        : '_срок не считался: вариант не проходил проверку на робастность_';
    return (
      `| ${ev.intervention.label} | ${money(ev.gain)} | ±${money(2 * ev.se)} | ${range} | ` +
      `${(ev.lossShare * 100).toFixed(1)}% | ${fmtNum(ev.leadP95, 1)} | ${pay} |`
    );
  };
  L.push('| вариант | Δприбыли за окно | шум прогона (2·SE) | диапазон по сценариям | потери потока | p95 | окупаемость |');
  L.push('|---|---|---|---|---|---|---|');
  L.push(
    `| _текущая конфигурация_ | — | — | — | ${(a.baseline.lossShare * 100).toFixed(1)}% | ${fmtNum(a.baseline.leadP95, 1)} | — |`,
  );
  for (const ev of a.ranked.filter((e) => e.paidInModel)) L.push(row(ev));
  L.push('');

  const free = a.upperBoundOnly;
  if (free.length > 0) {
    L.push('### Верхние границы — цены этих улучшений модель не несёт');
    L.push('');
    L.push(
      'За приборы и буфер экономика платит каждый шаг, за «обработка быстрее» и «меньше разброса» — не платит ничего. ' +
      'Поэтому числа ниже — это МАКСИМУМ выгоды, из которого ещё вычитается цена того, чтобы этого добиться. ' +
      'В рекомендацию они не выносятся: если бы ускорение было бесплатным, оно бы уже произошло.',
    );
    L.push('');
    L.push('| вариант | Δприбыли за окно (верхняя граница) | шум прогона (2·SE) | диапазон по сценариям | потери потока | p95 | окупаемость |');
    L.push('|---|---|---|---|---|---|---|');
    for (const ev of free) L.push(row(ev));
    L.push('');
  }
  if (a.recommended?.payback) {
    L.push(`**Окупаемость.** Разовая цена ${money(a.recommended.intervention.capex ?? 0)} → ${paybackText(a.recommended.payback, win)}.`);
    L.push('');
    if (a.recommended.paybackProb !== undefined) {
      L.push(`**Шанс окупиться:** ${paybackProbabilityText(a.recommended.paybackProb)}.`);
      L.push('');
    }
    L.push('_Простая окупаемость без дисконтирования: цена ÷ выгода за период. Это не NPV._');
    L.push('');
  } else if (a.recommended) {
    L.push('**Окупаемость не считалась:** разовая цена интервенции не задана. Пустое поле — это «неизвестно», а не «бесплатно».');
    L.push('');
  }

  L.push('## Чем рискуем');
  L.push('');
  L.push(`_${spreadDisclaimer(a.scenarios)}_`);
  L.push('');
  if (a.recommended && a.recommended.perScenario.length > 1) {
    L.push('| сценарий параметров | Δприбыли рекомендации |');
    L.push('|---|---|');
    for (const p of a.recommended.perScenario) {
      const flag = a.recommended.flips.includes(p.scenarioId)
        ? ' ⛔ выгода исчезает'
        : a.recommended.leaderChanges.includes(p.scenarioId)
          ? ' ⚠ выигрывает другой вариант'
          : '';
      L.push(`| ${p.label} | ${money(p.gain)}${flag} |`);
    }
    L.push('');
  }
  // Б-360: «держится / что измерить» — те же строки (`robustnessLines`) и тот же вход, что блок карточки на экране
  const robust = decisionRobustness(a);
  if (robust !== null) {
    const rl = robustnessLines(robust);
    L.push('### На чём держится вывод');
    L.push('');
    for (const x of rl.holds) L.push(`- ${x}`);
    L.push('');
    L.push('### Что измерить дальше');
    L.push('');
    if (rl.measure.length === 0) L.push('_измерять первым нечего_');
    else for (const x of rl.measure) L.push(x);
    L.push('');
    L.push(`_${DECISION_MD_ROBUST_BASIS}_`);
    L.push('');
  }
  for (const n of a.scenarios.notes) L.push(`- ⚠ ${n}`);
  for (const w of a.warnings) L.push(`- ${w}`);
  const warns = a.diagnoses.filter((d) => d.level !== 'stop');
  for (const d of warns) L.push(`- ⚠ ${d.message}`);
  L.push('');

  L.push('### Допущения, а не измерения');
  L.push('');
  if (a.assumptions.length === 0) {
    L.push('- _не зафиксированы_');
  } else {
    for (const s of a.assumptions) L.push(`- ${s}`);
  }
  if (a.recommended?.intervention.capex !== undefined) {
    L.push('- Разовая цена интервенции введена вами, а не измерена.');
  }
  L.push('');

  L.push('## Воспроизводимость');
  L.push('');
  L.push(`- seed: ${a.meta.seed} · репликаций: ${a.meta.replications} · разогрев: ${a.meta.warmup} · горизонт: ${a.meta.horizon}`);
  L.push(`- прогонов DES потрачено: ${a.runsUsed}`);
  L.push(`- источник: ${a.meta.source}`);
  // хеш сети и версия движка: без них «воспроизводимость» — обещание без опоры
  // (тот же комплект, что в выгрузке Ф22), ревью Ф41 H-5
  L.push(`- версия движка: ${ENGINE_VERSION} · хеш сети: ${hashNetwork(toNetworkCfg(a.baseline.net))}`);

  const prov = a.baseline.net.provenance;
  if (prov) {
    L.push(`- происхождение параметров: импортированный лог, ${prov.records} записей, окно ${fmtNum(prov.window.to - prov.window.from, 1)} ед. времени`);
    L.push('');
    L.push('### Параметры, на которых всё построено');
    L.push('');
    /**
     * Раздел обязателен: раньше отчёт писал «интервалы ниже», а ниже не было
     * ничего (ревью Ф41, H-5). Обещание интервала без интервала хуже, чем его
     * отсутствие, — читатель решает, что интервал видел.
     */
    L.push('| узел | наблюдений | λ | τ | cv обслуживания | приборов |');
    L.push('|---|---|---|---|---|---|');
    const ci = (e?: { value: number; ci: { lo: number; hi: number }; n: number }): string =>
      e === undefined ? '—' : `${fmtNum(e.value, 3)} [${fmtNum(e.ci.lo, 3)}…${fmtNum(e.ci.hi, 3)}] n=${e.n}`;
    for (const s of prov.stations) {
      L.push(`| ${s.logNode} | ${s.records} | ${ci(s.lambda)} | ${ci(s.serviceMean)} | ${ci(s.serviceCv)} | ` +
        `${s.observedConcurrency === undefined ? '—' : `≥${s.observedConcurrency} (оценка снизу)`} |`);
    }
  } else {
    L.push('- происхождение параметров: заданы вручную, интервалов замера нет');
  }
  L.push('');
  return L.join('\n');
}
