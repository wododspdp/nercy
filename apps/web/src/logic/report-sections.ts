/**
 * Б-20 / Б-44 / Б-205 (23.11.2026): разделы отчёта, которые были только в `ops report`, — общим модулем для CLI и
 * панели «Отчёт» (логика одна, не копия): «На чём держится вывод» / «Что измерить дальше» (торнадо по вилкам +
 * разброс входа), «Отделы и передачи между ними», «Мотивация ролей», «Откуда числа (метки)».
 *
 * Перенесено из `cli/ops-more.ts` без изменений (выход `ops report` бит-в-бит; `ops-more` реэкспортирует).
 * Модуль без node-зависимостей — его берёт и браузер.
 */
import type { SandboxNet } from './sandbox.js';
import { runTornado, sensMetric, type SensMetricId, type SensRunCfg, type TornadoReport } from './sensitivity.js';
import { tornadoCfg } from './sensitivity-view.js';
import { INPUT_SAMPLES, inputSpread, modelRobustness, type Robustness } from './robustness.js';
import { markablePaths } from './assumptions.js';
import { CONFIDENCE_LABEL } from './param-marks.js';
import { meaningOf } from '../contract/migrate.js';
import { trailLine } from './mark-trail.js';
import { aliasOf, anonymizer, mdEsc, type OnePagerInput, type OnePagerSection } from './onepager.js';
import { hasDepartments, departmentsRun, departmentsLines, type DepartmentsResult } from './departments.js';
import { motivationFromDepartments, motivationLines, presenceGapPlans, presenceGapRow, presenceGapLines, PRESENCE_GAP_METHOD, type MotivationResult, type PresenceGapResult } from './motivation.js';
import { presenceMean, withParam } from './param-marks.js';

/** П1.6: метка каждого числа модели — тот же смысл, что в пакете (`meaningOf`), со следом шагов цепочки */
export type ReportLabel = ReturnType<typeof meaningOf>;

/** П1.6: все метки модели — пути меток и все числа, которые модель читает; по алфавиту (выход бит-в-бит). */
export function reportLabels(net: SandboxNet): Record<string, ReportLabel> {
  const paths = [...new Set([...Object.keys(net.params ?? {}), ...markablePaths(net)])].sort();
  return Object.fromEntries(paths.map((p) => [p, meaningOf(net, p)]));
}

const SOURCE_WORD: Record<string, string> = { measurement: 'замер', log: 'журнал', interview: 'интервью', document: 'документ', expert: 'эксперт', assumed: 'условно', unset: 'не задано', vendor_promise: 'обещание вендора', reconstructed: 'восстановлено' };
const STATUS_WORD: Record<string, string> = { confirmed: 'подтверждено', gap: 'пробел', assumed: 'условно', conflict: 'противоречие' };

/** Раздел отчёта «Откуда числа»: строка на число + строки следа. */
export function labelsSection(labels: Record<string, ReportLabel>): OnePagerSection {
  const lines: string[] = [];
  for (const [p, l] of Object.entries(labels)) {
    const v = l.value === null ? '—' : l.value.kind === 'point' ? String(l.value.value) : `${l.value.likely} (вилка ${l.value.min ?? '…'}–${l.value.max ?? '…'})`;
    lines.push(`${p} = ${v}: ${SOURCE_WORD[l.source] ?? l.source}, ${STATUS_WORD[l.status] ?? l.status}, ${CONFIDENCE_LABEL[l.confidence]}${l.sources !== undefined ? ` · источники: ${l.sources.map((x) => x.kind + (x.note !== undefined ? ` (${x.note})` : '')).join('; ')}` : ''}`);
    for (const e of l.trail ?? []) lines.push(`  ↳ ${trailLine(e)}`);
  }
  return { title: 'Откуда числа (метки)', lines };
}

/**
 * Метки для отчёта: в обезличенном — те же замены имён, что в остальных разделах (в заметках источников бывают имена
 * людей), а путь числа человека (`person.<id>.…`, id часто = имя) — с псевдонимом (ревью П1.6, HIGH-1).
 */
export function reportLabelsFor(net: SandboxNet, input: Pick<OnePagerInput, 'anonymize' | 'people' | 'steps'>): Record<string, ReportLabel> {
  const A = input.anonymize ? anonymizer(input.people, input.steps) : (t: string): string => t;
  const labels0 = JSON.parse(JSON.stringify(reportLabels(net), (_k, v: unknown) => (typeof v === 'string' ? A(v) : v))) as Record<string, ReportLabel>;
  const keyOf = (k: string): string => {
    const m = /^person\.(.+)\.(\w+)$/.exec(k);
    const alias = m !== null && input.anonymize ? aliasOf(input.people, m[1]!) : null;
    return alias === null ? k : `person.${alias}.${m![2]}`;
  };
  return Object.fromEntries(Object.entries(labels0).map(([k, v]) => [keyOf(k), v]));
}

/** Б-301: метрика и сдвиг торнадо «держится» у «Отчёта» / `ops report` / `ops explain` (те же — дефолт вкладки). */
export const ROBUST_METRIC: SensMetricId = 'leadMean';
export const ROBUST_SHIFT_PCT = 10;

/**
 * Б-301: ОДИН вход торнадо для «держится / что измерить» — у «Отчёта» и у вкладки «Чувствительность»: торнадо по
 * вилкам меток с приоритетом слабых меток под лимит рычагов (`markPriority`). Раньше вкладка шла без приоритета —
 * при рычагах сверх лимита в торнадо попадали другие числа, и «что измерить» двух мест расходились.
 */
export function robustTornadoCfg(run: { seed: number; R: number; warmup: number; horizon: number }, metric: SensMetricId = ROBUST_METRIC, shiftPct = ROBUST_SHIFT_PCT): SensRunCfg {
  return { ...tornadoCfg(run, metric, shiftPct), markPriority: true };
}

/** П3: торнадо по вилкам с приоритетом слабых меток + разброс входа → «держится / измерить» модели. */
export function modelRobustnessOf(net: SandboxNet, w: { seed: number; warmup: number; horizon: number }, R: number): { rep: TornadoReport; robustness: Robustness | null } {
  const rep = runTornado(net, robustTornadoCfg({ ...w, R }));
  if (rep.refusal !== undefined) return { rep, robustness: null };
  const inp = inputSpread(net, { ...w, R: rep.R, metric: rep.metric });
  return { rep, robustness: modelRobustness(net, rep, inp.spread, inp.notUsed) };
}

/**
 * Б-280: «держится / что измерить» по УЖЕ посчитанному торнадо (вкладка «Чувствительность»: свои метрика и сдвиг) —
 * тот же `modelRobustness`, без второго расчёта: разброса входа (все вилки сразу, `inputSpread`) здесь нет — он в
 * «Отчёте». Торнадо отказано — null.
 */
export function tornadoRobustness(net: SandboxNet, rep: TornadoReport): Robustness | null {
  return rep.refusal !== undefined ? null : modelRobustness(net, rep, null);
}

/** Б-301: вход «держится» словами — у вкладки и у «Отчёта» одной формулой, чтобы различие входов было видно. */
export function robustBasis(x: { metric: SensMetricId; shiftPct: number; R: number; inputSamples: number | null }): string {
  const t = `торнадо по вилкам меток («${sensMetric(x.metric).label}», без вилки — сдвиг ±${x.shiftPct} %, R=${x.R}, слабые метки первыми)`;
  return x.inputSamples === null
    ? `Вход: ${t}; без разброса «все вилки сразу».`
    : `Вход: ${t} + все вилки сразу (${x.inputSamples} наборов).`;
}

/**
 * Б-301: что показать во вкладке «Чувствительность». Если вход вкладки совпал с входом «Отчёта» (те же модель и
 * прогон, метрика, сдвиг, R) и «Отчёт» уже посчитан, — его вывод (тот же торнадо + разброс входа): формулировки двух
 * мест совпадают дословно. Иначе — свой по торнадо вкладки, с подписью входа и чем он отличается от «Отчёта».
 */
export function sensRobustness(
  own: Robustness | null,
  tab: { metric: SensMetricId; shiftPct: number; R: number },
  report: { robust: Robustness | null; R: number } | null,
): { robust: Robustness | null; basis: string; same: boolean } {
  const same = report !== null && report.robust !== null && tab.metric === ROBUST_METRIC && tab.shiftPct === ROBUST_SHIFT_PCT && tab.R === report.R;
  if (same) {
    const r = report.robust!;
    return { robust: r, same: true, basis: `${robustBasis({ ...tab, inputSamples: r.input?.samples ?? null })} Тот же вход, что в «Отчёте», — вывод оттуда дословно.` };
  }
  const reportBasis = robustBasis({ metric: ROBUST_METRIC, shiftPct: ROBUST_SHIFT_PCT, R: report?.R ?? tab.R, inputSamples: INPUT_SAMPLES });
  return {
    robust: own, same: false,
    basis: `${robustBasis({ ...tab, inputSamples: null })} В «Отчёте» — другой: ${reportBasis.replace(/^Вход: /, '')} Формулировки «что измерить» совпадают, когда входы одинаковы (метрика «${sensMetric(ROBUST_METRIC).label}», сдвиг ${ROBUST_SHIFT_PCT} %, R — как поле повторов) и «Отчёт» посчитан.`,
  };
}

/** Имя человека в отчёте: в обезличенном — «Сотрудник N», иначе подпись (как во всём отчёте). */
export function reportWho(net: SandboxNet, input: Pick<OnePagerInput, 'anonymize' | 'people'>): (id: string) => string {
  return (id) => (input.anonymize ? aliasOf(input.people, id) ?? id : (net.resources ?? []).find((r) => r.id === id)?.label ?? id);
}

/** Отделы (прогон с журналом визитов — те же сид, повторы, окно) и мотивация поверх них; без отделов — null. */
export function departmentsAndMotivation(net: SandboxNet, run: { seed: number; replications: number; warmup: number; horizon: number }): { dep: DepartmentsResult; mot: MotivationResult | null } | null {
  if (!hasDepartments(net)) return null;
  const dep = departmentsRun(net, run);
  return { dep, mot: motivationFromDepartments(net, dep) };
}

/** Б-273: пометка у загрузки людей общего пула — распределение заявок между людьми не сверено с реальностью. */
export const POOL_PICK_NOTE = 'Загрузка людей общего пула: распределение заявок между людьми — как в модели (первый свободный); с реальностью не сверено';

/** Разделы «Отделы и передачи между ними» и «Мотивация ролей» (последний — только когда есть что сказать). */
export function departmentSections(net: SandboxNet, dep: DepartmentsResult, mot: MotivationResult | null, who: (id: string) => string, A: (t: string) => string = (t) => t): { dep: OnePagerSection; mot: OnePagerSection | null } {
  const lines = departmentsLines(net, dep, who);
  // Б-273 (решено главным по поручению владельца 24.11): кто из пула берёт заявку — правило модели, не замер.
  // Пометка перед строкой метода; людей в пуле меньше двух — делить нечего, строки нет
  if (dep.people.length >= 2) lines.splice(lines.length - 1, 0, POOL_PICK_NOTE);
  return {
    dep: { title: 'Отделы и передачи между ними', lines: lines.map(A) },
    mot: mot === null ? null : { title: 'Мотивация ролей', lines: motivationLines(mot, dep, who).map(A) },
  };
}

/** Markdown раздела; `nested` — строки с двумя пробелами в начале становятся вложенными пунктами. */
export function sectionMarkdown(sec: OnePagerSection, nested: boolean): string[] {
  return [`## ${sec.title}`, '', ...sec.lines.map((l) => (nested && l.startsWith('  ') ? `  - ${mdEsc(l.trim())}` : `- ${mdEsc(l)}`)), ''];
}

/** Строка мотивации — гипотеза (дохода нет, вывод по симптомам), а не посчитанный вывод. */
export const isHypothesisLine = (l: string): boolean => l.startsWith('ГИПОТЕЗА');

/**
 * Б-394: цена недобора присутствия ролей (`requires.presence` против факта) — по второму прогону на роль с недобором
 * (те же сид, повторы, окно; присутствие людей роли поднято, `withParam(person.<id>.presence)`). Только по флагу
 * `ops report --presence-gap`: основной прогон и все прежние числа не трогает.
 */
export function presenceGapRun(net: SandboxNet, dep: DepartmentsResult, run: { seed: number; replications: number; warmup: number; horizon: number }): PresenceGapResult {
  const scheduledOf = (id: string): number | undefined => presenceMean((net.resources ?? []).find((r) => r.id === id)?.staffing);
  const plans = presenceGapPlans(net, dep, scheduledOf);
  const roles = plans.filter((p) => p.gap).map((p) => {
    if (p.reason !== null) return presenceGapRow(net, dep, p, null);
    // ревью волны 2: отказ второго прогона ОДНОЙ роли — причина у этой роли, а не падение всего отчёта
    let after: DepartmentsResult;
    try {
      after = departmentsRun(p.moves.reduce((n, m) => withParam(n, m.path, m.value), net), run);
    } catch (e) {
      return presenceGapRow(net, dep, { ...p, reason: `второй прогон не удался: ${e instanceof Error ? e.message : String(e)}` }, null);
    }
    return presenceGapRow(net, dep, p, after);
  });
  const noGap = plans.filter((p) => !p.gap).map((p) => ({ role: p.role, title: p.title, presence: p.presence, required: p.required, reason: p.reason }));
  return { roles, noGap, currency: net.costs?.currency ?? null, unitShort: dep.unitShort, method: [...PRESENCE_GAP_METHOD] };
}

/** Раздел «Цена недобора присутствия ролей». */
export function presenceGapSection(r: PresenceGapResult, who: (id: string) => string, A: (t: string) => string = (t) => t): OnePagerSection {
  return { title: 'Цена недобора присутствия ролей (второй прогон)', lines: presenceGapLines(r, who).map(A) };
}
