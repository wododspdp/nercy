/**
 * THE WHITELIST of the provenance guard (`provenance-guard.ts`). Only output numbers that have no "interval/source" form
 * next to them go here, with a reason on EVERY row:
 *   · legitimate points — exact (exact from data), count (a counter), input (an echo of the input), meta (service data), shape (a description
 *     of a distribution/series — the spread is visible from the form itself), part (a part of a number that has an interval next to it/above);
 *   · KNOWN GAPS — `gap` + a backlog id: output without an interval that MUST be fixed. Whoever adds the interval will see
 *     the failure "the gap is closed — remove the row" and remove it (so a merge costs one deleted row).
 *
 * The rule: a new output number without a form and without a row here fails the guard. The test rejects a gap row without a backlog id.
 * Paths are as the guard prints them: `[]` — an array element, `*` — a dictionary key (step/person/parameter id), `**` — anything.
 */
import type { WhiteRow } from './provenance-guard.js';

/** backlog ids of the gaps */
const RUN_CI = 'Б-920'; // ops run / scenes: the main run metrics — a mean over replications without a CI
const MONEY = 'Б-921'; // money as a point (losses, money of hand-offs/roles, the money verdict)
const DECOMP = 'Б-922'; // explain/report: breakdowns (waiting causes, time shares, departments, roles) without a CI
const CMP_MEAN = 'Б-923'; // compare/agent-step/voi: the variant's mean without its own CI (only the difference has a CI)
const VOI_CI = 'Б-924'; // voi: EVPPI/loss/switch share — without an interval for run noise
const JOURNAL_EST = 'Б-925'; // calibrate-journal: a new model number from the journal — a median/mean without a CI (only n)
const MODULES = 'Б-926'; // modules (the funnel formula, people, CPM projects): numbers from the input without input ranges
const MEASURE_HEUR = 'Б-700'; // "what to measure" — the heuristic range × weight
const P1 = 'U3-П1 чинит';
const SINGLE_AT = 'Б-937'; // the "rests on one assumption" threshold (single.items[].at) — as a point
const RISKS = 'Б-938'; // ops risks: the share from input ranges, the shift of the event expectation — as a point
const MONEY_ABC = 'Б-939'; // ops money: ABC shares without a CI
const TWIN_RHO = 'Б-1160'; // ops twin: the lag-1 correlation of model windows — as a point

export const WHITELIST: readonly WhiteRow[] = [
  /* ── all commands ── */
  { cmd: '*', path: '.code', kind: 'meta', why: 'код выхода процесса' },
  { cmd: '*', path: '.meta.**', kind: 'input', why: 'эхо входа и настроек прогона (файл, сид, R, окно, бюджет, единица) — источник = вход команды' },

  /* ── ops run (and scenes — the same run result) ── */
  ...['run', 'scenes'].flatMap((cmd): WhiteRow[] => [
    { cmd, path: '.result.replications', kind: 'input', why: 'число повторов — настройка прогона' },
    // `run --full` — raw replications, the time series and the run context
    { cmd, path: '.result.reps[].**', kind: 'shape', why: 'сырые повторы (--full): значения ОДНОГО повтора — разброс виден по самим повторам; вывод-оценка — агрегат выше' },
    { cmd, path: '.result.ctx.reps[].**', kind: 'shape', why: 'сырые повторы в контексте (--full) — значения одного повтора' },
    { cmd, path: '.result.timeline[].**', kind: 'shape', why: 'ряд по времени (--full): траектория очередей/загрузки по корзинам — описание, не оценка' },
    { cmd, path: '.result.ctx.timeline[].**', kind: 'shape', why: 'ряд по времени в контексте (--full)' },
    { cmd, path: '.result.ctx.net.**', kind: 'input', why: 'модель прогона в контексте (--full) — эхо входа' },
    { cmd, path: '.result.ctx.meta.**', kind: 'input', why: 'настройки прогона в контексте (--full)' },
    { cmd, path: '.result.ctx.replications', kind: 'input', why: 'число повторов в контексте (--full)' },
    { cmd, path: '.result.ctx.agreement.**', kind: 'meta', why: 'самопроверка согласия агрегатов в контексте (--full)' },
    { cmd, path: '.result.ctx.migrations', kind: 'gap', why: 'миграции в контексте (--full) — счётчик прогона, усреднён по повторам: оценка без ДИ', b: RUN_CI },
    { cmd, path: '.result.ctx.maxQueue', kind: 'gap', why: 'наибольшая очередь в контексте (--full) — без разброса по повторам', b: RUN_CI },
    { cmd, path: '.result.meta.**', kind: 'input', why: 'эхо настроек прогона внутри результата' },
    { cmd, path: '.result.leadDist.hist.**', kind: 'shape', why: 'гистограмма времени цикла — само распределение, разброс виден из формы' },
    { cmd, path: '.result.leadDist.*', kind: 'shape', why: 'описание распределения времени цикла по всем заявкам всех повторов (n, среднее, СО, квантили, асимметрия)' },
    { cmd, path: '.result.leadP50', kind: 'gap', why: 'медиана времени цикла — среднее по повторам без ДИ (полуширина есть только в «Сводке» UI, precision.ts)', b: RUN_CI },
    { cmd, path: '.result.leadP95', kind: 'gap', why: 'p95 времени цикла — без ДИ по повторам', b: RUN_CI },
    { cmd, path: '.result.throughput', kind: 'gap', why: 'выпуск — без ДИ по повторам', b: RUN_CI },
    { cmd, path: '.result.maxQueue', kind: 'gap', why: 'наибольшая очередь — без разброса по повторам', b: RUN_CI },
    { cmd, path: '.result.*Share', kind: 'gap', why: 'доли ушедших/DLQ — без ДИ', b: RUN_CI },
    { cmd, path: '.result.retryAttemptsPerEntity', kind: 'gap', why: 'повторов на заявку — без ДИ', b: RUN_CI },
    { cmd, path: '.result.dropped', kind: 'gap', why: 'счётчик отброшенных заявок прогона — счётчик прогона, усреднён по повторам: оценка модели без ДИ (ревью U3-П2 п.4)', b: RUN_CI },
    { cmd, path: '.result.dlq', kind: 'gap', why: 'счётчик заявок в DLQ — счётчик прогона, усреднён по повторам: оценка модели без ДИ (ревью U3-П2 п.4)', b: RUN_CI },
    { cmd, path: '.result.abandoned', kind: 'gap', why: 'счётчик ушедших от ожидания — счётчик прогона, усреднён по повторам: оценка модели без ДИ (ревью U3-П2 п.4)', b: RUN_CI },
    { cmd, path: '.result.abortedParents', kind: 'gap', why: 'счётчик прерванных родителей fork/join — счётчик прогона, усреднён по повторам: оценка модели без ДИ (ревью U3-П2 п.4)', b: RUN_CI },
    { cmd, path: '.result.migrations', kind: 'gap', why: 'счётчик миграций (переходов заявок между шагами) — счётчик прогона, усреднён по повторам: оценка модели без ДИ (ревью U3-П2 п.4)', b: RUN_CI },
    { cmd, path: '.result.agreement.**', kind: 'meta', why: 'самопроверка согласия агрегатов (покрытие) — служебная, не вывод о бизнесе' },
    { cmd, path: '.result.perStation[].served', kind: 'gap', why: 'обслужено на шаге — счётчик прогона, усреднён по повторам: оценка модели без ДИ (ревью U3-П2 п.4)', b: RUN_CI },
    { cmd, path: '.result.perStation[].abandoned', kind: 'gap', why: 'ушло с шага — счётчик прогона, усреднён по повторам: оценка модели без ДИ (ревью U3-П2 п.4)', b: RUN_CI },
    { cmd, path: '.result.perStation[].byClass[].served', kind: 'gap', why: 'обслужено по типу заявки — счётчик прогона, усреднён по повторам: оценка модели без ДИ (ревью U3-П2 п.4)', b: RUN_CI },
    { cmd, path: '.result.perStation[].byClass[].replications', kind: 'input', why: 'повторов всего' },
    { cmd, path: '.result.perStation[].byClass[].replicationsWithData', kind: 'count', why: 'повторов, где тип был на шаге' },
    { cmd, path: '.result.perStation[].byClass[].priority', kind: 'input', why: 'приоритет типа — вход модели' },
    { cmd, path: '.result.perStation[].byClass[].*', kind: 'gap', why: 'ожидание типа на шаге (Wq, WqP95) — без ДИ', b: RUN_CI },
    { cmd, path: '.result.perStation[].waitCause.*', kind: 'gap', why: 'доли причин ожидания на шаге — без ДИ', b: RUN_CI },
    { cmd, path: '.result.perStation[].*', kind: 'gap', why: 'показатели шага (wq, lq, ρ, загрузка пула, доля блокировки, люди) — без ДИ по повторам', b: RUN_CI },
    { cmd, path: '.result.perTransit[].entered', kind: 'gap', why: 'вошло в дорогу — счётчик прогона, усреднён по повторам: оценка модели без ДИ (ревью U3-П2 п.4)', b: RUN_CI },
    { cmd, path: '.result.perTransit[].exited', kind: 'gap', why: 'вышло из дороги — счётчик прогона, усреднён по повторам: оценка модели без ДИ (ревью U3-П2 п.4)', b: RUN_CI },
    { cmd, path: '.result.perTransit[].refusedIn', kind: 'gap', why: 'не принято дорогой — счётчик прогона, усреднён по повторам: оценка модели без ДИ (ревью U3-П2 п.4)', b: RUN_CI },
    { cmd, path: '.result.perTransit[].batches', kind: 'gap', why: 'рейсов (партий) за окно — счётчик прогона, усреднён по повторам: оценка модели без ДИ (ревью U3-П2 п.4)', b: RUN_CI },
    { cmd, path: '.result.perTransit[].*', kind: 'gap', why: 'дорога: в пути, время, ожидание партии — без ДИ', b: RUN_CI },
    { cmd, path: '.result.perResource[].served', kind: 'gap', why: 'обслужено человеком — счётчик прогона, усреднён по повторам: оценка модели без ДИ (ревью U3-П2 п.4)', b: RUN_CI },
    { cmd, path: '.result.perResource[].switches', kind: 'gap', why: 'переключений человека между шагами — счётчик прогона, усреднён по повторам: оценка модели без ДИ (ревью U3-П2 п.4)', b: RUN_CI },
    { cmd, path: '.result.perResource[].byStation[].*', kind: 'gap', why: 'обслужено человеком на шаге — счётчик прогона, усреднён по повторам: оценка модели без ДИ (ревью U3-П2 п.4)', b: RUN_CI },
    { cmd, path: '.result.perResource[].*', kind: 'gap', why: 'загрузка и доступность человека — без ДИ (ДИ загрузки есть в explain: departments.people[].utilizationCi)', b: RUN_CI },
    { cmd, path: '.result.leadByClass[].n', kind: 'gap', why: 'заявок типа — счётчик прогона, усреднён по повторам: оценка модели без ДИ (ревью U3-П2 п.4)', b: RUN_CI },
    { cmd, path: '.result.leadByClass[].*', kind: 'gap', why: 'время цикла по типу — без ДИ', b: RUN_CI },
    { cmd, path: '.result.tagged[].departed', kind: 'gap', why: 'ушло заявок с меткой — счётчик прогона, усреднён по повторам: оценка модели без ДИ (ревью U3-П2 п.4)', b: RUN_CI },
    { cmd, path: '.result.tagged[].*', kind: 'gap', why: 'время цикла по метке — без ДИ', b: RUN_CI },
    { cmd, path: '.result.joins[].assembled', kind: 'gap', why: 'собрано на join — счётчик прогона, усреднён по повторам: оценка модели без ДИ (ревью U3-П2 п.4)', b: RUN_CI },
    { cmd, path: '.result.joins[].lateBranches', kind: 'gap', why: 'опоздавших веток — счётчик прогона, усреднён по повторам: оценка модели без ДИ (ревью U3-П2 п.4)', b: RUN_CI },
    { cmd, path: '.result.joins[].orphanBranches', kind: 'gap', why: 'веток без родителя — счётчик прогона, усреднён по повторам: оценка модели без ДИ (ревью U3-П2 п.4)', b: RUN_CI },
    { cmd, path: '.result.joins[].**', kind: 'gap', why: 'время сборки и ветвей join — без ДИ', b: RUN_CI, only: ['.result.joins[].assemblyMean', '.result.joins[].assemblyP95', '.result.joins[].branchSojournMean[]', '.result.joins[].branchWaitMean'] },
    { cmd, path: '.result.perApproval[].approved', kind: 'gap', why: 'согласовано — счётчик прогона, усреднён по повторам: оценка модели без ДИ (ревью U3-П2 п.4)', b: RUN_CI },
    { cmd, path: '.result.perApproval[].*', kind: 'gap', why: 'ожидание и время согласования — без ДИ', b: RUN_CI },
    { cmd, path: '.result.perMeeting[].period', kind: 'input', why: 'период планёрки — вход модели' },
    { cmd, path: '.result.perMeeting[].at', kind: 'input', why: 'время планёрки — вход модели' },
    { cmd, path: '.result.perMeeting[].decided', kind: 'gap', why: 'решено на планёрках — счётчик прогона, усреднён по повторам: оценка модели без ДИ (ревью U3-П2 п.4)', b: RUN_CI },
    { cmd, path: '.result.perMeeting[].*', kind: 'gap', why: 'планёрки: число, на одной, ожидание, доля — без ДИ', b: RUN_CI },
    { cmd, path: '.result.appointment[].arrived', kind: 'gap', why: 'пришло по записи — счётчик прогона, усреднён по повторам: оценка модели без ДИ (ревью U3-П2 п.4)', b: RUN_CI },
    { cmd, path: '.result.appointment[].n', kind: 'gap', why: 'заявок с опозданием — счётчик прогона, усреднён по повторам: оценка модели без ДИ (ревью U3-П2 п.4)', b: RUN_CI },
    { cmd, path: '.result.appointment[].shares[].threshold', kind: 'input', why: 'порог опоздания — определение строки' },
    { cmd, path: '.result.appointment[].**', kind: 'shape', why: 'распределение опоздания к записи (среднее, квантили, мин/макс, доли за порогом) по всем визитам' },
    { cmd, path: '.result.money.lines[].byCause.*', kind: 'part', why: 'разложение строки денег по причинам — у строки ДИ lo/hi' },
    { cmd, path: '.result.money.losses.lostCount', kind: 'gap', why: 'потерянных заявок за окно — счётчик прогона, усреднён по повторам: оценка модели без ДИ (ревью U3-П2 п.4)', b: RUN_CI },
    { cmd, path: '.result.money.losses.*', kind: 'gap', why: 'потери в деньгах (ожидание + потерянные) — точкой', b: MONEY, owner: P1 },
  ]),
  // scenes: a row is the summary of a scene run
  { cmd: 'scenes', path: '.result.scenes[].*', kind: 'gap', why: 'сцена: p50/p95/выпуск — без ДИ (как ops run)', b: RUN_CI },

  /* ── explain / report (the shared analysis) ── */
  ...['explain', 'report'].flatMap((cmd): WhiteRow[] => [
    { cmd, path: '.result.bottleneck.rho', kind: 'gap', why: 'загрузка узкого места — без ДИ', b: DECOMP },
    { cmd, path: '.result.waitCauses.*', kind: 'gap', why: 'доли причин ожидания — без ДИ', b: DECOMP },
    { cmd, path: '.result.lever.swing', kind: 'shape', why: 'размах итога между краями вилки рычага — сам интервал (оба края в торнадо)' },
    { cmd, path: '.result.levers[].swing', kind: 'shape', why: 'размах итога между краями вилки — сам интервал' },
    { cmd, path: '.result.tornado.shift', kind: 'input', why: 'сдвиг торнадо (±доля) — настройка' },
    { cmd, path: '.result.tornado.seed', kind: 'input', why: 'сид торнадо' },
    { cmd, path: '.result.tornado.R', kind: 'input', why: 'повторов торнадо' },
    { cmd, path: '.result.tornado.runs', kind: 'meta', why: 'прогонов торнадо' },
    { cmd, path: '.result.tornado.rows[].**', kind: 'shape', why: 'торнадо: итог на краях вилки каждого числа — сам интервал' },
    { cmd, path: '.result.robustness.measureFirst[].value', kind: 'input', why: 'число модели — эхо входа (у него метка)' },
    { cmd, path: '.result.robustness.measureFirst[].weight', kind: 'input', why: 'вес источника — правило инструмента (SOURCE_WEIGHT)' },
    { cmd, path: '.result.robustness.measureFirst[].score', kind: 'gap', why: '«что измерить» — эвристика размах × вес, без интервала выгоды', b: MEASURE_HEUR },
    { cmd, path: '.result.robustness.**', kind: 'gap', why: 'устойчивость вывода: доли/края без интервала', b: DECOMP, only: [] },
    { cmd, path: '.result.timeShares.**', kind: 'gap', why: 'доли времени цикла по частям — без ДИ', b: DECOMP, only: ['.result.timeShares.parts[].count', '.result.timeShares.parts[].perJob', '.result.timeShares.parts[].share', '.result.timeShares.total'] },
    { cmd, path: '.result.departments.unitsPerWeek', kind: 'input', why: 'единица времени модели (часов в неделе)' },
    { cmd, path: '.result.departments.replications', kind: 'input', why: 'повторов' },
    { cmd, path: '.result.departments.window', kind: 'input', why: 'окно счёта' },
    { cmd, path: '.result.departments.**.openAtEnd', kind: 'gap', why: 'не закончено к концу окна — счётчик прогона, усреднён по повторам: оценка модели без ДИ (ревью U3-П2 п.4)', b: RUN_CI, only: ['.result.departments.departments[].openAtEnd', '.result.departments.handoffs[].openAtEnd'] },
    { cmd, path: '.result.departments.people[].bySteps[].served', kind: 'gap', why: 'обслужено человеком на шаге — счётчик прогона, усреднён по повторам: оценка модели без ДИ (ревью U3-П2 п.4)', b: RUN_CI },
    { cmd, path: '.result.departments.handoffs[].perWeek', kind: 'part', why: 'передач в неделю = на единицу (ДИ perUnitCi) × поток' },
    { cmd, path: '.result.departments.handoffs[].money.perUnit', kind: 'gap', why: 'деньги стыка на единицу — точкой (в неделю — с ДИ)', b: MONEY, owner: P1 },
    { cmd, path: '.result.departments.**', kind: 'gap', why: 'отделы/стыки/люди: доли, работа, ожидание на входе, разрыв — без ДИ (ДИ есть у времени на проход, потерь, загрузки)', b: DECOMP, only: ['.result.departments.departments[].leadShare', '.result.departments.departments[].peopleLoad', '.result.departments.departments[].transitPerPass', '.result.departments.departments[].workPerPass', '.result.departments.handoffs[].entryWait', '.result.departments.handoffs[].gap', '.result.departments.handoffs[].openWaitSoFar', '.result.departments.people[].*', '.result.departments.people[].*[].served', '.result.departments.people[].*[].timeShare', '.result.departments.unaccountedShare'] },
    { cmd, path: '.result.motivation.roles[].presence', kind: 'input', why: 'присутствие роли — вход модели (расписание)' },
    { cmd, path: '.result.motivation.roles[].offStepsServed', kind: 'gap', why: 'обслужено вне своих шагов — счётчик прогона, усреднён по повторам: оценка модели без ДИ (ревью U3-П2 п.4)', b: RUN_CI },
    { cmd, path: '.result.motivation.roles[].entryLossPerWeek', kind: 'gap', why: 'деньги роли — точкой', b: MONEY, owner: P1 },
    { cmd, path: '.result.motivation.roles[].entryLossPerUnit', kind: 'gap', why: 'деньги роли на единицу — точкой', b: MONEY, owner: P1 },
    { cmd, path: '.result.motivation.roles[].waitMoneyPerWeek', kind: 'gap', why: 'деньги ожидания роли — точкой', b: MONEY, owner: P1 },
    { cmd, path: '.result.motivation.**', kind: 'gap', why: 'роли: ожидание, доли — без ДИ', b: DECOMP, only: ['.result.motivation.roles[].entryWait', '.result.motivation.roles[].waitPerPass', '.result.motivation.roles[].waitShare'] },
    { cmd, path: '.result.mainFactor.bottleneckElasticity', kind: 'gap', why: 'эластичность узкого места — без СО (у главной — elasticitySe есть)', b: DECOMP },
  ]),
  // money with an interval (money-trust) — bands[].mean is covered by the "value + noise" form
  { cmd: 'report', path: '.result.money.replications', kind: 'input', why: 'повторов для интервала денег' },
  { cmd: 'report', path: '.result.money.inputs[].value', kind: 'input', why: 'денежный вход модели (цена/ставка) — эхо входа; источник (source) и вилка lo/hi — рядом' },
  { cmd: 'report', path: '.result.labels.**', kind: 'input', why: 'метки чисел модели (значение, вилка) — эхо входа' },
  { cmd: 'report', path: '.result.decision.baseMean', kind: 'gap', why: 'среднее базы — без своего ДИ (ДИ — у разности)', b: CMP_MEAN },

  /* ── comparison (compare, report --vs, agent-step) ── */
  ...([['compare', '.result'], ['report', '.result.decision'], ['agent-step', '.result.time'], ['agent-step', '.result.money']] as const).flatMap(([cmd, at]): WhiteRow[] => [
    { cmd, path: `${at}.rows[].mean`, kind: 'gap', why: 'среднее варианта — без своего ДИ (ДИ ciLo/ciHi — у разности с базой)', b: at.endsWith('money') ? MONEY : CMP_MEAN, ...(at.endsWith('money') ? { owner: P1 } : {}) },
    { cmd, path: `${at}.rows[].relDiff`, kind: 'part', why: 'разность в долях среднего базы — ДИ у разности (ciLo/ciHi рядом)' },
    { cmd, path: `${at}.rows[].lossShare`, kind: 'gap', why: 'доля потерянных у варианта — без ДИ (ДИ — у разности loss)', b: CMP_MEAN },
    { cmd, path: `${at}.rows[].loss.share`, kind: 'gap', why: 'доля потерянных — без ДИ', b: CMP_MEAN },
    { cmd, path: `${at}.materiality.minEffectPct`, kind: 'input', why: 'порог существенности — настройка (--min-effect)' },
  ]),
  { cmd: 'report', path: '.result.decision.row.mean', kind: 'gap', why: 'среднее варианта — без своего ДИ (ДИ ciLo/ciHi — у разности)', b: CMP_MEAN },
  { cmd: 'report', path: '.result.decision.row.relDiff', kind: 'part', why: 'разность в долях среднего базы — ДИ у разности рядом' },
  { cmd: 'report', path: '.result.decision.row.lossShare', kind: 'gap', why: 'доля потерянных у варианта — без ДИ', b: CMP_MEAN },
  { cmd: 'report', path: '.result.decision.row.loss.share', kind: 'gap', why: 'доля потерянных — без ДИ', b: CMP_MEAN },
  ...(['compare', 'report'] as const).flatMap((cmd): WhiteRow[] => [
    { cmd, path: `${cmd === 'report' ? '.result.decision' : '.result'}.precision.reps`, kind: 'input', why: 'повторов' },
    // "rests on one assumption" at the verdict
    { cmd, path: `${cmd === 'report' ? '.result.decision' : '.result'}.single.checked`, kind: 'count', why: 'чисел с вилкой, проверенных по одному (точный счёт)' },
    { cmd, path: `${cmd === 'report' ? '.result.decision' : '.result'}.single.unchecked`, kind: 'count', why: 'чисел без проверки (без вилки, лимит, отказ края) — точный счёт' },
    { cmd, path: `${cmd === 'report' ? '.result.decision' : '.result'}.single.items[].at`, kind: 'gap', why: 'порог переворота вывода по одному числу — середина бисекции, скобка и шум прогона не выданы', b: SINGLE_AT },
    { cmd, path: `${cmd === 'report' ? '.result.decision' : '.result'}.precision.display.*.*`, kind: 'gap', why: 'показанное значение варианта (округлённое среднее) — без ДИ', b: CMP_MEAN },
    { cmd, path: `${cmd === 'report' ? '.result.decision' : '.result'}.precision.display.*`, kind: 'meta', why: 'знаков после запятой для показа' },
    { cmd, path: `${cmd === 'report' ? '.result.decision' : '.result'}.robustness.**`, kind: 'shape', why: 'устойчивость вердикта: края вилок, пары краёв, доля наборов входа — сами края' },
  ]),
  { cmd: 'agent-step', path: '.result.numbers[].**', kind: 'input', why: 'числа агента — вход с явным статусом (assumed — допущение / measured — замер)' },
  { cmd: 'agent-step', path: '.result.perRequest.**', kind: 'input', why: 'цифры на заявку — по формуле из чисел агента (у каждого статус в numbers[])', only: ['.result.perRequest.agentTime', '.result.perRequest.callCost', '.result.perRequest.escalatedShare', '.result.perRequest.humanTimeAfter', '.result.perRequest.humanTimeBefore', '.result.perRequest.passes', '.result.perRequest.selfShare'] },
  { cmd: 'agent-step', path: '.result.edges.**', kind: 'shape', why: 'края вилок чисел агента — сами края' },

  /* ── diff, variant, validate, migrate, log, discover, apply-fit ── */
  { cmd: 'diff', path: '.result.**', kind: 'input', why: 'разница двух моделей — их собственные входные числа (метки — в моделях)', only: ['.result.diff.other[].from.*.at', '.result.diff.other[].from[].cost', '.result.diff.other[].from[].ops[].by', '.result.diff.other[].from[].ops[].hire.hours[][]', '.result.diff.other[].from[].ops[].hours[][]', '.result.diff.other[].to.*.at', '.result.diff.other[].to.*.trail[].to', '.result.diff.other[].to[].cost', '.result.diff.other[].to[].ops[].by', '.result.diff.other[].to[].ops[].hire.hours[][]', '.result.diff.other[].to[].ops[].hours[][]', '.result.diff.people.*[].from.period', '.result.diff.people.*[].from.steps[].servers', '.result.diff.people.*[].from.steps[].until', '.result.diff.people.*[].to.period', '.result.diff.people.*[].to.steps[].servers', '.result.diff.people.*[].to.steps[].until'] },
  { cmd: 'apply-fit', path: '.result.rows[].n', kind: 'count', why: 'наблюдений журнала у формы' },
  { cmd: 'apply-fit', path: '.result.**', kind: 'input', why: 'форма из discover --fit-out — эхо входа (ДИ/AIC — в файле форм)' },
  { cmd: 'log', path: '.result.**', kind: 'exact', why: 'разбор журнала: счёт строк/заявок — точные числа из данных', only: [] },
  { cmd: 'discover', path: '.result.**', kind: 'exact', why: 'разбор журнала: счёт строк/заявок — точные числа из данных', only: [] },
  { cmd: 'import', path: '.result.**', kind: 'exact', why: 'отчёт о качестве выгрузки: счёт строк/событий/пропусков — точные числа из данных', only: ['.result.report.cases', '.result.report.events.built', '.result.report.events.duplicates', '.result.report.events.written', '.result.report.excluded[].n', '.result.report.missing.by', '.result.report.missing.cls', '.result.report.missing.end', '.result.report.missing.endNotFact', '.result.report.missing.start', '.result.report.rejected[].examples[].line', '.result.report.rejected[].n', '.result.report.rows.excluded', '.result.report.rows.rejected', '.result.report.rows.total', '.result.report.rows.used', '.result.report.tz.converted', '.result.report.tz.ownOffset'] },
  { cmd: 'visits', path: '.result.replications', kind: 'input', why: 'повторов' },
  { cmd: 'visits', path: '.result.visits', kind: 'count', why: 'строк журнала визитов' },
  { cmd: 'visits', path: '.result.openAtEnd', kind: 'count', why: 'визитов, открытых к концу окна' },
  { cmd: 'visits', path: '.result.rep', kind: 'input', why: 'номер повтора (--rep)' },
  { cmd: 'slow', path: '.result.**', kind: 'input', why: 'вариант «обучить/заменить»: скорости до/после — вход (--to) и модель', only: ['.result.change.from', '.result.change.steps[].from', '.result.change.steps[].to', '.result.change.to'] },

  /* ── optimize ── */
  { cmd: 'optimize', path: '.result.**.cost', kind: 'input', why: 'цена рычага — вход модели' },
  { cmd: 'optimize', path: '.result.**.deltaPct', kind: 'part', why: 'разность средних в % базы — у обоих средних ДИ lo/hi рядом' },
  { cmd: 'optimize', path: '.result.evals', kind: 'meta', why: 'прогонов поиска' },

  /* ── backtest / calibrate ── */
  { cmd: 'backtest', path: '.result.rows[].log', kind: 'exact', why: 'факт журнала — точное из данных (n рядом)' },
  { cmd: 'backtest', path: '.result.rows[].n', kind: 'count', why: 'наблюдений журнала' },
  { cmd: 'backtest', path: '.result.rows[].diffPct', kind: 'part', why: 'расхождение модели и журнала в % — у модели ДИ lo/hi рядом' },
  { cmd: 'backtest', path: '.result.matched', kind: 'count', why: 'строк сверки в допуске' },
  { cmd: 'backtest', path: '.result.total', kind: 'count', why: 'строк сверки' },
  { cmd: 'backtest', path: '.result.score', kind: 'exact', why: 'доля строк в допуске = matched/total' },
  { cmd: 'backtest', path: '.result.incompleteCases', kind: 'count', why: 'неполных заявок журнала' },
  { cmd: 'backtest', path: '.result.tolPct', kind: 'input', why: 'допуск сверки — правило инструмента' },
  { cmd: 'calibrate', path: '.result.**', kind: 'gap', why: 'калибровка: подогнанные числа и цели — без ДИ подбора (см. Б-762)', b: JOURNAL_EST, only: ['.result.evals', '.result.journal.check[].censored.openCases', '.result.journal.check[].censored.openVisits', '.result.journal.check[].matched', '.result.journal.check[].rows[].journal', '.result.journal.check[].rows[].n', '.result.journal.check[].rows[].tol', '.result.journal.check[].total', '.result.journal.check[].window', '.result.journal.targets[].n', '.result.journal.targets[].target', '.result.journal.targets[].tol', '.result.journal.unitSec', '.result.journal.windows[].cases', '.result.journal.windows[].from', '.result.journal.windows[].index', '.result.journal.windows[].to', '.result.journal.windows[].values.*', '.result.journal.windows[].values.leadP50', '.result.journal.windows[].values.leadP95', '.result.params[].base', '.result.params[].fitted', '.result.params[].hi', '.result.params[].lo', '.result.params[].mark.hi', '.result.params[].mark.lo', '.result.targets[].target', '.result.targets[].tol'] },

  /* ── calibrate-journal ── */
  { cmd: 'calibrate-journal', path: '.result.changes[].from', kind: 'input', why: 'число модели до правки — вход' },
  { cmd: 'calibrate-journal', path: '.result.changes[].to', kind: 'gap', why: 'новое число модели из журнала — медиана/среднее без ДИ (только n)', b: JOURNAL_EST },
  { cmd: 'calibrate-journal', path: '.result.tz', kind: 'input', why: 'часовой пояс журнала' },
  { cmd: 'calibrate-journal', path: '.result.modelUnit.**', kind: 'input', why: 'единица времени модели' },
  { cmd: 'calibrate-journal', path: '.result.**', kind: 'exact', why: 'описательная статистика журнала (n, медиана, p90, среднее, cv, по часам) — точные числа из данных', only: ['.result.cases', '.result.changes[].n', '.result.kinds[].bornBefore', '.result.kinds[].cycles', '.result.kinds[].openAtEnd', '.result.kinds[].takeUnknown', '.result.kinds[].wait.cv', '.result.kinds[].wait.mean', '.result.kinds[].wait.median', '.result.kinds[].wait.n', '.result.kinds[].wait.p90', '.result.kinds[].waitByHour[].hour', '.result.kinds[].waitByHour[].median', '.result.kinds[].waitByHour[].n', '.result.kinds[].work.cv', '.result.kinds[].work.mean', '.result.kinds[].work.median', '.result.kinds[].work.n', '.result.kinds[].work.p90', '.result.kinds[].workByHour[].hour', '.result.kinds[].workByHour[].median', '.result.kinds[].workByHour[].n', '.result.people', '.result.period.days', '.result.rejectedRows'] },

  /* ── forecast ── */
  { cmd: 'forecast record', path: '.result.v', kind: 'meta', why: 'версия записи реестра' },
  { cmd: 'forecast record', path: '.result.seq', kind: 'meta', why: 'номер записи реестра' },
  { cmd: 'forecast record', path: '.result.thresholdH', kind: 'input', why: 'порог метрики — определение (--metric)' },
  { cmd: 'forecast record', path: '.result.thresholdModel', kind: 'input', why: 'порог в единицах модели' },
  { cmd: 'forecast record', path: '.result.horizonDays', kind: 'input', why: 'окно прогноза (--horizon-days)' },
  { cmd: 'forecast record', path: '.result.run.**', kind: 'input', why: 'настройки прогона' },
  { cmd: 'forecast record', path: '.result.modelUnit.**', kind: 'input', why: 'единица времени модели' },
  { cmd: 'forecast record', path: '.result.perRep[]', kind: 'shape', why: 'значение по повторам — сам разброс' },
  { cmd: 'forecast record', path: '.result.pred.level', kind: 'input', why: 'уровень предсказательного интервала' },
  { cmd: 'forecast record', path: '.result.pred.windows', kind: 'count', why: 'окон в прогоне для интервала' },
  { cmd: 'forecast record', path: '.result.pred.windowLen', kind: 'input', why: 'длина окна' },
  { cmd: 'forecast record', path: '.result.pred.medianN', kind: 'count', why: 'медиана заявок в окне' },
  { cmd: 'forecast check', path: '.result.checks[].pred.level', kind: 'input', why: 'уровень интервала' },
  { cmd: 'forecast check', path: '.result.checks[].pred.**', kind: 'count', why: 'служебные числа интервала (окна, длина)', only: [] },
  { cmd: 'forecast check', path: '.result.checks[].measured.**', kind: 'exact', why: 'факт окна из журнала (доля, счёт, задержки) — точные числа из данных', only: ['.result.checks[].measured.counted', '.result.checks[].measured.delays.cv', '.result.checks[].measured.delays.mean', '.result.checks[].measured.delays.median', '.result.checks[].measured.delays.n', '.result.checks[].measured.delays.p90', '.result.checks[].measured.openEarly', '.result.checks[].measured.over', '.result.checks[].measured.requests', '.result.checks[].measured.share', '.result.checks[].measured.withdrawnEarly'] },
  { cmd: 'forecast check', path: '.result.checks[].error', kind: 'part', why: 'факт − прогноз: у прогноза интервал lo/hi и pred рядом' },
  { cmd: 'forecast check', path: '.result.tolerance', kind: 'input', why: 'допуск владельца (±30 %) — правило' },
  { cmd: 'forecast check', path: '.result.trackRecord.final.**', kind: 'input', why: 'критерий финала (≥ 10, ≥ 70 %) — правило' },
  { cmd: 'forecast check', path: '.result.trackRecord.**', kind: 'count', why: 'счёт реестра: записей, попаданий, исключённых по причинам (Уилсон — в rate.ci)', only: ['.result.trackRecord.calibration.above', '.result.trackRecord.calibration.below', '.result.trackRecord.excluded.early', '.result.trackRecord.excluded.incomparable', '.result.trackRecord.excluded.lowVolume', '.result.trackRecord.excluded.noData', '.result.trackRecord.excluded.noPred', '.result.trackRecord.excluded.retro', '.result.trackRecord.excluded.uninformative', '.result.trackRecord.excluded.unregistered', '.result.trackRecord.head.seq', '.result.trackRecord.hits', '.result.trackRecord.n', '.result.trackRecord.skill.n', '.result.trackRecord.total', '.result.trackRecord.volumeMismatch'] },

  /* ── readiness / readiness --voi ── */
  { cmd: 'readiness', path: '.result.index', kind: 'exact', why: 'доля чисел модели с меткой «замер» — точная по меткам' },
  { cmd: 'readiness', path: '.result.coreIndex', kind: 'exact', why: 'доля ядра правила с замером — точная по меткам' },
  { cmd: 'readiness', path: '.result.counts.*', kind: 'count', why: 'чисел модели по меткам' },
  { cmd: 'readiness', path: '.result.params[].value', kind: 'input', why: 'число модели — эхо входа с меткой (tag) рядом' },
  { cmd: 'readiness', path: '.result.unread[].value', kind: 'input', why: 'мёртвое число модели — эхо входа (Б-701)' },
  /* readiness --voi and report (decisionVoi) — one and the same VOI form */
  ...([['readiness', '.result.voi'], ['report', '.result.decisionVoi']] as const).flatMap(([cmd, at]): WhiteRow[] => [
    { cmd, path: `${at}.seed`, kind: 'input', why: 'сид' },
    { cmd, path: `${at}.R`, kind: 'input', why: 'повторов' },
    { cmd, path: `${at}.warmup`, kind: 'input', why: 'разгон' },
    { cmd, path: `${at}.horizon`, kind: 'input', why: 'окно' },
    { cmd, path: `${at}.minEffectPct`, kind: 'input', why: 'порог существенности' },
    { cmd, path: `${at}.defaultRel`, kind: 'input', why: 'ДОПУЩЕНИЕ ±доля у числа без вилки — правило инструмента (подписано rangeBasis: default)' },
    { cmd, path: `${at}.interior`, kind: 'input', why: 'точек внутри вилки (--voi-interior)' },
    { cmd, path: `${at}.runs`, kind: 'meta', why: 'прогонов набора' },
    { cmd, path: `${at}.alternatives[].mean`, kind: 'gap', why: 'среднее варианта — без ДИ', b: CMP_MEAN },
    { cmd, path: `${at}.items[].spread`, kind: 'shape', why: 'размах итога между краями вилки — сам интервал' },
    { cmd, path: `${at}.items[].grid[].q`, kind: 'input', why: 'квантиль точки сетки — метод' },
    { cmd, path: `${at}.items[].grid[].value`, kind: 'input', why: 'значение числа в точке сетки — метод' },
    { cmd, path: `${at}.items[].interiorSwitch.value`, kind: 'input', why: 'значение числа в пробе внутри вилки (Б-703)' },
    { cmd, path: `${at}.items[].threshold.*`, kind: 'shape', why: 'порог выбора задан скобкой holdsUpTo…flipsAt (бисекция), at — её середина' },
    { cmd, path: `${at}.items[].sample.n`, kind: 'gap', why: 'наблюдений до порога — по формуле при условиях (conditions), без интервала на неточность σ', b: VOI_CI },
    { cmd, path: `${at}.joint.samples`, kind: 'input', why: 'наборов «все вилки сразу»' },
    { cmd, path: `${at}.joint.valid`, kind: 'count', why: 'посчитанных наборов' },
    { cmd, path: `${at}.**`, kind: 'gap', why: 'EVPPI/EVPI, потеря в точке, доля переключения — без интервала по шуму прогона и числу точек сетки', b: VOI_CI, only: [`${at}.items[].evppi`, `${at}.items[].evppiRel`, `${at}.items[].grid[].regret`, `${at}.items[].switchShare`, `${at}.joint.evpi`, `${at}.joint.evpiRel`, `${at}.joint.switchShare`] },
    // the VOI stop, "rests on one assumption", the lever price
    { cmd, path: `${at}.stop.threshold.pct`, kind: 'input', why: 'порог существенности, % (--min-effect) — правило' },
    { cmd, path: `${at}.stop.threshold.value`, kind: 'gap', why: 'порог существенности в единицах метрики = % × среднее базы — среднее базы без ДИ', b: CMP_MEAN },
    { cmd, path: `${at}.single.checked`, kind: 'count', why: 'чисел с вилкой, проверенных по одному (точный счёт)' },
    { cmd, path: `${at}.single.unchecked`, kind: 'count', why: 'чисел без проверки (без вилки, лимит, отказ края) — точный счёт' },
    { cmd, path: `${at}.single.items[].at`, kind: 'gap', why: 'порог переворота вывода по одному числу — середина бисекции, скобка и шум прогона не выданы', b: SINGLE_AT },
    { cmd, path: `${at}.leverCost[].perWeek`, kind: 'input', why: 'цена рычага в неделю — вход (--lever-cost / модель)' },
    { cmd, path: `${at}.leverCost[].perWindow`, kind: 'input', why: 'цена рычага за окно = в неделю × окно / costs.unitsPerWeek — пересчёт входа' },
  ]),

  /* ── directions (an agent in the pool) ── */
  { cmd: 'directions', path: '.result.rows[].*', kind: 'gap', why: 'направление: среднее — без своего ДИ', b: CMP_MEAN },
  { cmd: 'directions', path: '.result.**', kind: 'gap', why: 'направления: числа без интервала', b: CMP_MEAN, only: ['.result.materiality.minEffectPct', '.result.precision.display.*', '.result.precision.display.*.*', '.result.precision.reps', '.result.rows[].loss.share'] },

  /* ── commands added to the hub later ── */
  // ops risks: node scenarios — {value, lo, hi} (a form); the input and counts are points
  ...['seed', 'R', 'warmup', 'horizon', 'window', 'samples', 'defaultRel'].map((k): WhiteRow => ({ cmd: 'risks', path: `.result.${k}`, kind: 'input', why: 'настройка прогона рисков (сид, повторы, окно, миров, ±доля без вилки)' })),
  { cmd: 'risks', path: '.result.worlds', kind: 'count', why: 'миров посчитано' },
  { cmd: 'risks', path: '.result.worldsSkipped', kind: 'count', why: 'миров, не прошедших проверку сети' },
  { cmd: 'risks', path: '.result.runs', kind: 'meta', why: 'прогонов' },
  { cmd: 'risks', path: '.result.nodes[].metrics.*.n', kind: 'count', why: 'окон в выборке (миров × повторов)' },
  { cmd: 'risks', path: '.result.nodes[].metrics.*.inputShare', kind: 'gap', why: 'доля разброса окон от вилок входа — точкой, без интервала', b: RISKS },
  { cmd: 'risks', path: '.result.chaos.cvFactor', kind: 'input', why: 'множитель cv двойника — настройка (--cv-factor)' },
  { cmd: 'risks', path: '.result.chaos.byNode[].cv', kind: 'input', why: 'cv узла в модели — вход; откуда — cvOrigin рядом' },
  { cmd: 'risks', path: '.result.chaos.byNode[].cvTwin', kind: 'input', why: 'cv двойника = cv × множитель — пересчёт входа' },
  { cmd: 'risks', path: '.result.events[].topNode.dWait', kind: 'gap', why: 'сдвиг ожидания на главном шаге события — разность средних без ДИ (ДИ — у gain рядом)', b: RISKS },
  // ops money: money by layers — values {value, lo, hi}; ABC shares — without a CI
  ...['seed', 'R', 'warmup', 'horizon'].map((k): WhiteRow => ({ cmd: 'money', path: `.result.${k}`, kind: 'input', why: 'настройка прогона' })),
  { cmd: 'money', path: '.result.economics.abc[].rows[].share', kind: 'gap', why: 'доля класса в итоге ABC — отношение средних без ДИ (значение класса value — с ДИ)', b: MONEY_ABC },
  { cmd: 'money', path: '.result.economics.abc[].rows[].stable', kind: 'shape', why: 'доля повторов, где класс в той же группе ABC — сама мера устойчивости по повторам' },
  { cmd: 'money', path: '.result.economics.cash[].terms.*', kind: 'input', why: 'условия оплаты (предоплата, отсрочка, безнадёжный долг) — вход модели; assumed рядом' },
  // ops search: the variants screen — the CI of the difference diffLo/diffHi; the variant's mean without its own CI (as in compare)
  { cmd: 'search', path: '.result.gate.threshold.*', kind: 'input', why: 'порог гейта рекомендаций (contract/search-gate.json) — правило' },
  { cmd: 'search', path: '.result.screen.seed', kind: 'input', why: 'сид' },
  { cmd: 'search', path: '.result.screen.R', kind: 'input', why: 'повторов' },
  { cmd: 'search', path: '.result.screen.rows[].cost', kind: 'input', why: 'цена рычага — вход модели' },
  { cmd: 'search', path: '.result.screen.rows[].diffLo', kind: 'shape', why: 'нижний край 95 % ДИ разности с базой' },
  { cmd: 'search', path: '.result.screen.rows[].diffHi', kind: 'shape', why: 'верхний край 95 % ДИ разности с базой' },
  { cmd: 'search', path: '.result.screen.rows[].lossDiffLo', kind: 'shape', why: 'нижний край ДИ разности доли потерь' },
  { cmd: 'search', path: '.result.screen.rows[].lossDiffHi', kind: 'shape', why: 'верхний край ДИ разности доли потерь' },
  { cmd: 'search', path: '.result.screen.rows[].gain', kind: 'part', why: 'выигрыш = разность с базой по знаку метрики — ДИ разности diffLo/diffHi рядом' },
  { cmd: 'search', path: '.result.screen.rows[].deltaPct', kind: 'part', why: 'разность в % базы — ДИ разности рядом' },
  { cmd: 'search', path: '.result.screen.rows[].mean', kind: 'gap', why: 'среднее варианта — без своего ДИ (ДИ — у разности)', b: CMP_MEAN },
  { cmd: 'search', path: '.result.screen.rows[].lossShare', kind: 'gap', why: 'доля потерь варианта — без ДИ (ДИ — у разности)', b: CMP_MEAN },
  { cmd: 'search', path: '.result.screen.base.lossShare', kind: 'gap', why: 'доля потерь базы — без ДИ', b: CMP_MEAN },
  { cmd: 'search', path: '.result.screen.planned', kind: 'count', why: 'вариантов в плане экрана' },
  { cmd: 'search', path: '.result.screen.evals', kind: 'count', why: 'посчитано вариантов' },
  { cmd: 'search', path: '.result.screen.overBudget', kind: 'count', why: 'вариантов сверх бюджета событий' },
  { cmd: 'search', path: '.result.screen.events.budget', kind: 'input', why: 'бюджет событий — настройка' },
  { cmd: 'search', path: '.result.screen.events.spent', kind: 'meta', why: 'событий потрачено — служебное' },
  // ops lab
  { cmd: 'lab', path: '.result.knobs[].now', kind: 'input', why: 'значение ручки в модели сейчас — эхо входа' },
  { cmd: 'lab', path: '.result.cells', kind: 'count', why: 'сочетаний ручек' },
  { cmd: 'lab', path: '.result.cost', kind: 'meta', why: 'объём счёта (приходов клиентов) — служебное, для потолка --budget' },
  // ops priors: the card count and the industry gate
  { cmd: 'priors build', path: '.result.cases[].points', kind: 'count', why: 'чисел в карточке кейса' },
  { cmd: 'priors build', path: '.result.cases[].measured', kind: 'count', why: 'из них замеров' },
  { cmd: 'priors build', path: '.result.cases[].skipped', kind: 'count', why: 'пропущено чисел' },
  ...(['priors build', 'priors status', 'priors apply'] as const).flatMap((cmd): WhiteRow[] => [
    { cmd, path: '.result.gates[].real', kind: 'count', why: 'настоящих кейсов отрасли' },
    { cmd, path: '.result.gates[].synthetic', kind: 'count', why: 'синтетических кейсов (не засчитываются)' },
    { cmd, path: '.result.gates[].counted', kind: 'count', why: 'засчитано кейсов' },
    { cmd, path: '.result.gates[].need', kind: 'input', why: 'нужно кейсов — правило гейта' },
    { cmd, path: '.result.gate.real', kind: 'count', why: 'настоящих кейсов отрасли' },
    { cmd, path: '.result.gate.synthetic', kind: 'count', why: 'синтетических кейсов' },
    { cmd, path: '.result.gate.counted', kind: 'count', why: 'засчитано кейсов' },
    { cmd, path: '.result.gate.need', kind: 'input', why: 'нужно кейсов — правило гейта' },
  ]),
  // ops twin: the model band by windows — a form; the journal windows are exact
  { cmd: 'twin', path: '.result.period.windows', kind: 'count', why: 'окон журнала' },
  { cmd: 'twin', path: '.result.period.windowDays', kind: 'input', why: 'длина окна, сут (--window-days)' },
  { cmd: 'twin', path: '.result.run.**', kind: 'input', why: 'настройки прогона модели и единица времени', only: ['.result.run.replications', '.result.run.seed', '.result.run.warmup', '.result.run.horizon', '.result.run.windowsPerRep', '.result.run.modelUnit.unitsPerWeek', '.result.run.modelUnit.perHour'] },
  { cmd: 'twin', path: '.result.drift.*', kind: 'count', why: 'окон T / рядов M в проверке' },
  { cmd: 'twin', path: '.result.drift.alpha', kind: 'input', why: 'общая α (--alpha)' },
  { cmd: 'twin', path: '.result.drift.alpha1', kind: 'input', why: 'α на ряд (поправка на число рядов) — правило' },
  { cmd: 'twin', path: '.result.drift.k', kind: 'input', why: 'допуск CUSUM — метод' },
  { cmd: 'twin', path: '.result.drift.h', kind: 'input', why: 'порог CUSUM под общую α — метод' },
  { cmd: 'twin', path: '.result.series[].rho', kind: 'gap', why: 'лаг-1 связь окон модели (поправка z) — оценка точкой без интервала', b: TWIN_RHO },
  { cmd: 'twin', path: '.result.series[].windows[].win', kind: 'count', why: 'номер окна' },
  { cmd: 'twin', path: '.result.series[].windows[].v', kind: 'exact', why: 'значение окна журнала — точное из данных' },
  { cmd: 'twin', path: '.result.series[].windows[].n', kind: 'count', why: 'событий в окне журнала' },
  // ops draft: pipeline stages — service data; the check against the past — the journal fact against the model with a CI
  { cmd: 'draft', path: '.result.stages[].code', kind: 'meta', why: 'код выхода этапа' },
  { cmd: 'draft', path: '.result.stages[].ms', kind: 'meta', why: 'время этапа, мс — служебное' },
  { cmd: 'draft', path: '.result.timing.totalMs', kind: 'meta', why: 'время всего конвейера, мс — служебное' },
  { cmd: 'draft', path: '.result.verified.rows[].log', kind: 'exact', why: 'факт отложенной части журнала — точный из данных (модель — с ДИ lo/hi рядом)' },
  { cmd: 'draft', path: '.result.gaps.nodes', kind: 'count', why: 'узлов черновика' },
  { cmd: 'draft', path: '.result.gaps.counts.*', kind: 'count', why: 'чисел черновика по видам пробелов (допущение, без метки, расхождение…)' },
  // ops priors apply
  { cmd: 'priors apply', path: '.result.items[].value', kind: 'input', why: 'значение приора отрасли из карточки — вход с источником (карточка, синтетика помечена)' },
  { cmd: 'priors apply', path: '.result.applied', kind: 'count', why: 'применено приоров' },
  // ops field-questions / field-answers: the field assignment by VOI and the import of answers
  { cmd: 'field-questions', path: '.result.plan.questions[].priority', kind: 'meta', why: 'очередь вопроса (1 — меняет выбор)' },
  { cmd: 'field-questions', path: '.result.plan.questions[].was.*', kind: 'input', why: 'число модели сейчас — эхо входа' },
  { cmd: 'field-questions', path: '.result.plan.questions[].asked', kind: 'gap', why: 'сколько наблюдений просить — из VOI sample.n (без интервала) или правило по умолчанию (askedFrom рядом)', b: VOI_CI },
  { cmd: 'field-questions', path: '.result.plan.questions[].options[].n', kind: 'count', why: 'номер варианта ответа' },
  { cmd: 'field-questions', path: '.result.plan.questions[].k', kind: 'input', why: 'перевод единицы ответа в единицу модели' },
  { cmd: 'field-questions', path: '.result.plan.stop.threshold.pct', kind: 'input', why: 'порог существенности, % — правило' },
  { cmd: 'field-questions', path: '.result.plan.stop.threshold.value', kind: 'gap', why: 'порог существенности в единицах = % × среднее базы — среднее без ДИ', b: CMP_MEAN },
  { cmd: 'field-questions', path: '.result.plan.hoursPerUnit', kind: 'input', why: 'часов в единице модели' },
  { cmd: 'field-answers', path: '.result.import.applied[].n', kind: 'count', why: 'ответов принято по вопросу' },
  { cmd: 'field-answers', path: '.result.import.applied[].asked', kind: 'input', why: 'сколько просили — эхо задания' },
  { cmd: 'field-answers', path: '.result.import.diff[].before.value', kind: 'input', why: 'число модели до ответов — эхо входа' },
  // ops ask: the plan — step numbers; the numbers are computed by the executed commands (their envelopes are under the guard separately)
  { cmd: 'ask', path: '.result.plan.steps[].n', kind: 'count', why: 'номер шага плана' },

  /* ── modules ── */
  { cmd: 'funnel', path: '.result.formula.**', kind: 'gap', why: 'воронка по формуле — от входа без вилок входа', b: MODULES, only: ['.result.formula.classes[].revenueRate', '.result.formula.classes[].share', '.result.formula.classes[].winProb', '.result.formula.classes[].wonRate', '.result.formula.cycle', '.result.formula.cycleNoQueue', '.result.formula.leadTime', '.result.formula.leadTimeNoQueue', '.result.formula.maxRho', '.result.formula.revenueRate', '.result.formula.stages[].arrivalRate', '.result.formula.stages[].load', '.result.formula.stages[].reach', '.result.formula.stages[].rho', '.result.formula.stages[].sellers', '.result.formula.stages[].time', '.result.formula.stages[].wq', '.result.formula.winProb', '.result.formula.wip', '.result.formula.wipNoQueue', '.result.formula.wonRate'] },
  { cmd: 'funnel', path: '.result.sim.run.**', kind: 'input', why: 'настройки прогона' },
  { cmd: 'funnel', path: '.result.sim.littleGap', kind: 'meta', why: 'самопроверка закона Литтла' },
  { cmd: 'funnel', path: '.result.agreement.**', kind: 'meta', why: 'согласие формулы и прогона (разность, z) — самопроверка' },
  { cmd: 'staff-dynamics', path: '.result.stationary.positions', kind: 'input', why: 'штатных позиций — вход' },
  { cmd: 'staff-dynamics', path: '.result.stationary.absenceShare', kind: 'input', why: 'доля отсутствий — вход' },
  { cmd: 'staff-dynamics', path: '.result.stationary.overtime', kind: 'input', why: 'сверхурочные — вход' },
  { cmd: 'staff-dynamics', path: '.result.stationary.waterfall.nominal', kind: 'input', why: 'штат по списку — вход' },
  { cmd: 'staff-dynamics', path: '.result.stationary.**', kind: 'gap', why: 'люди в динамике: стационарная формула от входа без вилок', b: MODULES, only: ['.result.stationary.effective', '.result.stationary.employed', '.result.stationary.hiresPerTime', '.result.stationary.rampEfficiency', '.result.stationary.rampLossPerHire', '.result.stationary.vacancies', '.result.stationary.vacancyShare', '.result.stationary.waterfall.absence', '.result.stationary.waterfall.effective', '.result.stationary.waterfall.overtime', '.result.stationary.waterfall.ramp', '.result.stationary.waterfall.vacancies'] },
  { cmd: 'staff-dynamics', path: '.result.path.horizon', kind: 'input', why: 'горизонт' },
  { cmd: 'staff-dynamics', path: '.result.path.step', kind: 'input', why: 'шаг ряда' },
  { cmd: 'staff-dynamics', path: '.result.path.runs', kind: 'input', why: 'прогонов' },
  { cmd: 'staff-dynamics', path: '.result.path.seed', kind: 'input', why: 'сид' },
  { cmd: 'staff-dynamics', path: '.result.path.series[].from', kind: 'input', why: 'начало отрезка ряда' },
  { cmd: 'staff-dynamics', path: '.result.path.series[].to', kind: 'input', why: 'конец отрезка ряда' },
  { cmd: 'staff-dynamics', path: '.result.path.staffing.**', kind: 'input', why: 'ступени смен из ряда — перенос в модель (вход для ops)' },
  { cmd: 'staff-dynamics', path: '.result.path.**', kind: 'gap', why: 'ряд «люди в динамике»: среднее по прогонам без разброса', b: MODULES, only: ['.result.path.meanEffective', '.result.path.series[].effective', '.result.path.series[].employed', '.result.path.serversMax'] },
  { cmd: 'inventory', path: '.result.policy.**', kind: 'input', why: 'политика (s,S)/(R,Q) — вход' },
  { cmd: 'inventory', path: '.result.periodsCounted', kind: 'count', why: 'периодов в счёте' },
  { cmd: 'inventory', path: '.result.replications', kind: 'input', why: 'повторов' },
  { cmd: 'inventory', path: '.result.seed', kind: 'input', why: 'сид' },
  { cmd: 'inventory', path: '.result.demandMean', kind: 'input', why: 'спрос — вход' },
  { cmd: 'inventory', path: '.result.leadTimeMean', kind: 'input', why: 'срок поставки — вход' },
  { cmd: 'project', path: '.result.replications', kind: 'input', why: 'повторов' },
  { cmd: 'project', path: '.result.seed', kind: 'input', why: 'сид' },
  { cmd: 'project', path: '.result.bucket', kind: 'input', why: 'ширина корзины загрузки' },
  { cmd: 'project', path: '.result.buckets', kind: 'count', why: 'корзин' },
  { cmd: 'project', path: '.result.projects[].start', kind: 'input', why: 'старт проекта — вход' },
  { cmd: 'project', path: '.result.projects[].deadline', kind: 'input', why: 'срок — вход' },
  { cmd: 'project', path: '.result.projects[].cpm.**', kind: 'gap', why: 'CPM — по ожидаемым длительностям, без разброса (разброс — в pert/mc рядом)', b: MODULES, only: ['.result.projects[].cpm.finish', '.result.projects[].cpm.tasks[].duration', '.result.projects[].cpm.tasks[].ef', '.result.projects[].cpm.tasks[].es', '.result.projects[].cpm.tasks[].lf', '.result.projects[].cpm.tasks[].ls', '.result.projects[].cpm.tasks[].slack'] },
  { cmd: 'project', path: '.result.projects[].pert.probByDeadline', kind: 'shape', why: 'вероятность успеть — сама мера неопределённости' },
  { cmd: 'project', path: '.result.projects[].mc.**', kind: 'shape', why: 'Монте-Карло: мин/макс, квантили, вероятность, критичность — само распределение' },
  { cmd: 'project', path: '.result.portfolio.**', kind: 'shape', why: 'портфель: квантили Монте-Карло рядом со средним — само распределение' },
  { cmd: 'project', path: '.result.load[].count', kind: 'count', why: 'проектов на ресурсе' },
  { cmd: 'project', path: '.result.load[].**', kind: 'shape', why: 'загрузка по корзинам — среднее и вероятность перегруза по прогонам Монте-Карло' },
];

/** hub commands without a guard run — with a reason (empty: all commands are run) */
export const GUARD_EXEMPT: Readonly<Record<string, string>> = {};
