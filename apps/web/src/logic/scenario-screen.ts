/**
 * Ф52 п.1 — РЕШЕНИЯ ЭКРАНА «Сравнение сценариев», вынесенные из JSX.
 *
 * Замер, с которого начата фаза: ревьюер вставил `throw new Error('МУТАНТ')` в
 * тела шести панелей и прогнал весь набор — упала ровно одна. `ScenarioCompare`
 * мутанта ПЕРЕЖИЛ: компонент не исполнялся ни одним тестом, а значит всё, что
 * решалось внутри его разметки, не проверялось ничем.
 *
 * Поэтому решения живут здесь, а не в компоненте:
 *
 * 1. **Своё окно называется числами ОБОИХ окон.** Панель считает на СВОЁМ окне
 *    (шире дефолтного: различить два сценария труднее, чем померить один). До
 *    Ф51 окно Конструктора было константой и совпадение/расхождение было
 *    вопросом без смысла. Теперь окно меняется сеттером, и «Окно своё: 2000 /
 *    22000» в одиночку не даёт человеку понять, ЧЕМУ оно не равно.
 * 2. **Подпись отчёта берётся из ОТЧЁТА, а не из живого стора.** Панель держала
 *    отчёт в локальном состоянии, а сид печатала живой (`сид {seed}` из стора).
 *    `setSeed` локальное состояние панели не трогает — значит после смены сида
 *    под живой подписью стояли числа, посчитанные на другом сиде, и отличить это
 *    было нечем. Тот же класс дефекта, что MED-7 у соседей, только по сиду.
 * 3. **Отчёт принадлежит НАБОРУ снимков.** Кнопка «очистить» сносила снимки и
 *    отчёт по одной метрике, а отчёт «по ВСЕМ метрикам» оставляла на экране —
 *    таблица сравнивала сценарии, которых на экране больше нет.
 */
import { isStaleWindow, staleWindowNote, type RunWindow } from './window-freshness.js';
import type {
  MetricPairVerdict, MultiMetricReport, ScenarioReport, ScenarioRunCfg, CompareMetricId,
} from './scenarios.js';
import type { EconomicsSpec } from './economics.js';
import type { SandboxNet } from './sandbox.js';
import { DEFAULT_ECONOMICS, trainingPricesNote } from './economics.js';
import { payroll } from './payroll.js';

/**
 * СОБСТВЕННОЕ ОКНО СРАВНЕНИЯ — шире дефолтного окна Конструктора.
 *
 * Окно своё сознательно: на коротком окне разница двух сценариев тонет в шуме
 * прогона и панель честно отвечает «различить нельзя». Но раз оно своё, оно
 * обязано быть НАПИСАНО на экране, а не жить в исходнике.
 */
export const SCENARIO_RUN: RunWindow = { warmup: 2_000, horizon: 22_000 };

/**
 * Строка своего окна: числа СВОЕГО окна и числа окна Конструктора рядом.
 *
 * `isStaleWindow` — та же функция, которой сравнивают окна соседние панели:
 * второй предикат «а равны ли окна» рядом с первым однажды разошёлся бы с ним.
 */
export function ownWindowLine(own: RunWindow, current: RunWindow): string {
  const head = `Окно этой панели СВОЁ: прогрев ${own.warmup}, горизонт ${own.horizon}.`;
  if (!isStaleWindow(own, current)) {
    // калькулятор 12.11: сравнение считает в окне прогона — «СВОЁ» при совпавших окнах вводило бы в заблуждение
    return `Окно — как у прогона схемы: прогрев ${current.warmup}, горизонт ${current.horizon}; «как есть» здесь — то же число, что в «Сводке».`;
  }
  return `${head} В Конструкторе сейчас прогрев ${current.warmup}, горизонт ${current.horizon} —`
    + ' окна РАЗНЫЕ, и числа этой панели с числами остальных панелей несравнимы.';
}

/**
 * Окно, на котором отчёт РЕАЛЬНО посчитан, против окна панели.
 *
 * Текст берётся у `staleWindowNote` — той же, что у панелей чувствительности и
 * экспериментов: одинаковое расхождение обязано читаться одинаково.
 */
export function reportWindowNote(reportWindow: RunWindow | null, own: RunWindow): string | null {
  return staleWindowNote(reportWindow, own);
}

/** Сид, на котором отчёт посчитан, против живого сида прогона. */
export function seedDriftNote(reportSeed: number | null, currentSeed: number): string | null {
  if (reportSeed === null || reportSeed === currentSeed) return null;
  return `Отчёт посчитан на сиде ${reportSeed}, а в прогоне сейчас сид ${currentSeed}. `
    + 'Сравнение опирается на общие случайные числа — на другом сиде это другие числа, пересчитай.';
}

/** Набор снимков, по которому отчёт посчитан, против набора на экране. */
export function setDriftNote(reportIds: readonly string[], slotIds: readonly string[]): string | null {
  const onScreen = new Set(slotIds);
  const inReport = new Set(reportIds);
  const gone = reportIds.filter((id) => !onScreen.has(id));
  const fresh = slotIds.filter((id) => !inReport.has(id));
  if (gone.length === 0 && fresh.length === 0) return null;
  return `Отчёт посчитан по ДРУГОМУ набору снимков: сравнивалось ${reportIds.length}, на экране ${slotIds.length}`
    + (gone.length > 0 ? `, ${gone.length} из сравнённых удалено` : '')
    + (fresh.length > 0 ? `, ${fresh.length} снято после счёта` : '')
    + '. Пересчитай.';
}

/**
 * Отчёт ОСИРОТЕЛ: он посчитан по снимкам, которых на экране больше нет.
 *
 * Тут мало предупредить: числа относятся к сценариям, которые человек уже
 * удалил, и читать их не по чему. Поэтому таблица не рисуется вовсе — остаётся
 * причина словами.
 */
export function reportIsOrphan(reportIds: readonly string[], slotIds: readonly string[]): boolean {
  return setDriftNote(reportIds, slotIds) !== null;
}

/** Id сценариев, реально вошедших в отчёт по одной метрике. */
export function reportScenarioIds(report: ScenarioReport): string[] {
  return report.run.scenarios.map((s) => s.id);
}

/** Id сценариев, реально вошедших в отчёт по всем метрикам. */
export function multiScenarioIds(multi: MultiMetricReport): string[] {
  return multi.run.byMetric.leadMean.scenarios.map((s) => s.id);
}

/**
 * Все расхождения «подпись против чисел» одним списком — чтобы экран не мог
 * показать одно и промолчать о другом.
 */
export function driftNotes(
  snapshot: { window: RunWindow; seed: number; ids: readonly string[] },
  live: { own: RunWindow; seed: number; slotIds: readonly string[] },
): string[] {
  return [
    reportWindowNote(snapshot.window, live.own),
    seedDriftNote(snapshot.seed, live.seed),
    setDriftNote(snapshot.ids, live.slotIds),
  ].filter((x): x is string => x !== null);
}

/* ── подписи вердиктов: слово, а не только цвет ── */

export const VERDICT_LABEL: Record<string, string> = {
  better: 'лучше базы',
  worse: 'хуже базы',
  indistinguishable: 'различить нельзя',
  baseline: 'база',
};

/** словами, без «стало на 7% лучше» без цены деления */
export const METRIC_VERDICT_LABEL: Record<string, string> = {
  better: 'лучше значимо',
  worse: 'хуже значимо',
  indistinguishable: 'различить нельзя',
  'not-run': 'не прогнан',
};

export const verdictClass = (v: string): string =>
  (v === 'better' ? 't-good' : v === 'worse' ? 't-crit' : v === 'indistinguishable' ? 't-warn' : 'muted');

/** «нет данных» — это подпись, а не ноль и не пустая ячейка */
export const fmt = (x: number, d = 4): string => (Number.isFinite(x) ? x.toFixed(d) : 'не измерено');

/**
 * Хвост вердикта «различить нельзя» в таблице по одной метрике.
 *
 * `replicationsNeeded` бывает `Infinity` (разность ровно ноль на каждой
 * репликации), и панель печатала это дословно: «нужно R≈Infinity». Читается как
 * «нужно очень много», хотя означает ровно обратное — добавлять репликации
 * бессмысленно, различать нечего.
 */
export function neededLabel(replicationsNeeded: number | null): string {
  if (replicationsNeeded === null) return '';
  if (!Number.isFinite(replicationsNeeded)) return ' · разницы нет: различать нечего ни при каком R';
  return ` · нужно R≈${replicationsNeeded}`;
}

/**
 * Бюджет репликаций словами. Три случая РАЗНЫЕ и путать их нельзя: различили
 * (хватило), разница ровно ноль (не лечится никаким R), разброс не измерен.
 */
export const fmtBudget = (v: MetricPairVerdict): string => {
  if (v.verdict !== 'indistinguishable') return `хватило ≈${v.replicationsForEffect}`;
  if (v.replicationsForEffect === Infinity) return 'разницы нет';
  if (!Number.isFinite(v.replicationsForEffect)) return 'не измерено';
  return `нужно ≈${v.replicationsForEffect}`;
};

/**
 * Д2: условия прогона сравнения — сид и R из Конструктора, окно своё, ЦЕНЫ из Конструктора. Без цен денежная
 * метрика молча считала бы по учебным, а экран под ней говорил бы о ценах, которых не было.
 */
export function compareRunCfg(
  live: { seed: number; replications: number; economics: EconomicsSpec },
  metric: CompareMetricId,
): ScenarioRunCfg {
  return { seed: live.seed, R: Math.max(2, live.replications), ...SCENARIO_RUN, metric, economics: live.economics };
}

/**
 * Д2: деньги в сравнении вариантов — что в них УСЛОВНО, до чисел. Цены — из отчёта (на чём посчитано), ставки —
 * у каждого варианта свои: вариант, где ставка не задана, платит людям учебную цену прибора, и разница «вариант −
 * база» по деньгам тогда отчасти выдумана. Пусто — денежная метрика не выбрана или всё задано.
 */
export function moneyNotes(
  report: ScenarioReport | null,
  nets: ReadonlyArray<{ id: string; label: string; net: SandboxNet }>,
  current?: RunWindow,
): string[] {
  if (report === null || report.run.metric !== 'profit') return [];
  const spec = report.run.economics ?? DEFAULT_ECONOMICS;
  const out: string[] = [];
  const prices = trainingPricesNote(spec);
  if (prices !== null) out.push(prices);
  const window = report.run.horizon - report.run.warmup;
  const ran = new Set(report.run.scenarios.filter((s) => s.issues.length === 0).map((s) => s.id));
  const noRate = nets
    .filter((n) => ran.has(n.id))
    .map((n) => ({ label: n.label, pay: payroll(n.net, window, spec.costPerServer, report.run.warmup) }))
    .filter((x) => x.pay.unknownRates > 0)
    .map((x) => `${x.label} — у ${x.pay.unknownRates} из ${x.pay.lines.length}`);
  if (noRate.length > 0) out.push(`Ставка не задана (ФОТ по цене прибора ${spec.costPerServer}): ${noRate.join('; ')}.`);
  // ревью 8e6fa8e (MED-2): окно сравнения своё — сумма «за окно» в разы больше сводки Конструктора на той же сети
  if (current !== undefined && (current.warmup !== report.run.warmup || current.horizon !== report.run.horizon)) {
    out.push(`Суммы — за окно сравнения ${window} ед. времени (прогрев ${report.run.warmup}, горизонт ${report.run.horizon}); `
      + `сводка Конструктора считает за ${current.horizon - current.warmup} — с её суммами напрямую не сравнивать.`);
  }
  return out;
}
