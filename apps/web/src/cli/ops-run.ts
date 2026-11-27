/**
 * У1 — ПРОГОН ИЗ КОМАНДНОЙ СТРОКИ (план docs/plans/universal-tools-plan.md).
 *
 *   pnpm ops run <net.json> --out <result.json> [--R 30] [--seed N] [--warmup T] [--horizon T] [--full]
 *
 * Тот же путь, что кнопка «▶ Прогон схемы»: не копия логики, а ВЫЗОВ хранилища
 * Проектировщика (`useSandboxStore`): `importJson` → сеттеры сида/R/окна → `run()`.
 * В Node воркеров нет — реплики идут через `syncExecutor`, числа те же (Ф5а: свой
 * поток ГСЧ на реплику, порядок тот же).
 *
 * Коды выхода: 0 — прогон есть; 1 — сеть не принята (импорт отклонён или ошибки
 * проверки); 2 — ошибка аргументов (в т. ч. значение, которое хранилище не приняло
 * бы молча — см. `applyRunSettings`; выход некуда записать); 3 — результат посчитан,
 * но записать не удалось. ⚠ `pnpm` любой ненулевой код сводит к 1 — судья `status` в файле.
 *
 * Выходной файл пишется ВСЕГДА, когда известен путь: при отказе — `status` и причины.
 * Запись атомарная (временный файл + rename) — оборванный прогон не оставит полфайла.
 * Время запуска в выход НЕ пишется: два прогона одной сцены дают одинаковые байты.
 */
import { leverCard, objectiveWords, type LeverCard } from '../logic/lever-card.js';
import { renameSync, writeFileSync, readFileSync, unlinkSync, statSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { ENGINE_VERSION, hashNetwork, latenessAcrossReps, type AppointmentMetrics } from '@ops/core';
import { useSandboxStore, SANDBOX_DEFAULTS, setRepExecutorFactory, type SandboxRunResult } from '../sandbox-store.js';
import { syncExecutor, type RepExecutor } from '../logic/rep-pool.js';
import { cliRepExecutor } from '../logic/replicate-hook.js'; // U3-П12 (Б-845)
import { hasDepartments, primeDepartmentsRun, clearDepartmentsRun, type RepLogs } from '../logic/departments.js';
import { importSandbox, toNetworkCfg, exportSandbox, validateSandbox, hasClassProfile, SANDBOX_EXPORT_KIND, SANDBOX_EXPORT_VERSION, type SandboxNet } from '../logic/sandbox.js';
import { sweepPlan } from '../logic/param-marks.js';
import { tagOf } from '../logic/origin.js';
import { parseSceneSet, expandScenes } from '../logic/scenes.js';
import { mainWaitCause } from '../logic/layers/lens.js';
import { parseLog, type LogRecord } from '../logic/import-log.js';
import { parseRestored } from '../logic/event-journal.js'; // U3-П5 (Б-781)
import { applyLogToNet, presenceFromLog, type PresenceResult } from '../logic/log-profile.js';
import { calibrate, type CalReport } from '../logic/calibration.js';
import { applyLeversMarked, optimize, staffingChanges, type OptimizeCtx, type OptReport } from '../logic/optimize.js';
import { backtest, type BacktestReport } from '../logic/backtest.js';
import { discoverNet } from '../logic/discover.js';
import { splitLogByTime, holdoutProblem, cutLabel, HOLDOUT_DEFAULT, type LogSplit } from '../logic/holdout.js';
import { splitMark, guardSplit } from '../logic/log-split.js'; // U3-П5 (Б-50)
import { stepFits, fitLines, fitsSvg, type StepFitRow } from '../logic/step-fits.js';
import { arrivalTests, arrivalLine, type ArrivalTest } from '../logic/heterogeneity.js';
import type { RunResult } from '@ops/core';
import { lintPackage, lintHint, edgeLoadErrors, type LintIssue } from '../contract/lint.js';
import { migrate, unmigrate, fnv, PACKAGE_KIND, type ModelPackage } from '../contract/migrate.js';
import { envelope, opsMeta, issue, warnIssue, fromRunRefusal, type OpsDoc, type OpsIssue } from './envelope.js';
import { CONTRACT_VERSION } from '../contract/validate.js';

/**
 * П1 шаг 1.4: бюджет событий CLI — ПОСТОЯННЫЙ множитель, а не «ядра − 1» этой машины. Было: на 1 ядре та же сеть и
 * тот же сид давали отказ, на 16 — результат, и `meta.budgetParallel` расходился (принцип 1 «бит-в-бит», находка 9
 * аудита 16.11). 8 = потолок пула UI, поэтому на машинах с ≥ 9 ядрами (и на этой, 16) всё как раньше.
 */
export const CLI_BUDGET_PARALLEL = 8;
/** коды, при которых прогон не идёт: перегруз и смены, не покрывающие поток (решение владельца Р4) */
const RUN_BLOCKING: ReadonlySet<string> = new Set(['L005_SHIFTS_DONT_COVER', 'L006_OVERLOAD']);

export const OPS_USAGE =
  'usage: ops run <net.json> --out <result.json> [--R n] [--seed n] [--warmup t] [--horizon t] [--full] [--sweep]\n'
  + '       ops scenes <set.json> --template <net.json> --out <table.json> [--R n] [--seed n] [--warmup t] [--horizon t]\n'
  + '       ops log <журнал.csv> --template <net.json> --out <net.json> [--tz часы_от_UTC] [--unit sec|min|hour|ms] [--holdout [доля]]\n'
  + '       ops calibrate <net.json> --out <report.json> [--net-out <net.json>] [--budget n] [--R n] [--seed n] [--warmup t] [--horizon t]\n'
  + '       ops calibrate <net.json> --log <события.csv> --out <report.json> [--holdout д | --windows k [--test-windows i,j]] [--share человек@шаг,шаг[;…]] [--unit sec|min|hour|ms] …   (Б-53: цели из журнала)\n'
  + '         [--fit-weight шаг@человек=мин:макс[;…]]   (Б-502: подгонять вес распределения работы; цель — share.<человек>@<шаг>)\n'
  + '       ops optimize <net.json> --out <table.json> [--R n] [--seed n] [--warmup t] [--horizon t] [--slo-within t --slo-share p] [--recheck k [--recheck-R n]]\n'
  + '       ops backtest <net.json> --log <журнал.csv> --out <отчёт.json> [--unit sec|min|hour|ms] [--R n] [--seed n] [--warmup t] [--holdout [доля]]\n'
  + '       ops discover <журнал.csv> --out <черновик.json> [--unit sec|min|hour|ms] [--tz часы_от_UTC] [--holdout [доля]] [--fit-out <формы.json>] [--plot <формы.svg>]\n'
  + '       ops apply-fit <модель.json> --fits <формы.json> --out <модель-с-формой.json> [--shape auto|best|quantiles] [--steps A,B]   (Б-51/Б-507: форма работы из discover --fit-out в схему)\n'
  + '         [--performers speed|speed+cv [--to-pool]] [--shape none]   (U2-П2/Б-505: скорость по исполнителю из журнала — только если люди различимы)\n'
  + '         [--performers-mix adjust|raw] [--performers-dispatch check|auto]   (U3-П13/Б-722, Б-723: сверка правила выбора с долями журнала; Б-722: журнал с типом заявки — скорость с поправкой на состав заявок; «медленный» на тяжёлых — не переносится)\n' // U3-П13
  + '       ops search <модель.json> [--metric m] [--budget n] [--slo-within t --slo-share p] [--finalists k] [--log журнал.csv [--holdout д]] [--gate-config f] [--min-effect %] [--R n] [--seed n] [--out f]   (U3-П7: поиск по рычагам; рекомендация — только при гейте backtest + доля измеренных, иначе гипотезы)\n'  // U3-П7
  + '       ops slow <модель.json> --step S --out <вариант.json> [--person P] [--mode train|replace] [--to median|скорость] [--as-lever цена]   (U2-П2/Б-505: обучить/заменить медленного → ops compare)\n'
  + '       --holdout: журнал режется по времени — числа схемы по ранней части (log/discover), сверка по поздней (backtest); доля поздней 0.05…0.5, без числа 0.25\n'
  + '       ops validate <пакет.json | net.json> [--out <отчёт.json>]   (без --out — JSON в stdout)\n'
  + '       ops explain <net.json> [--out f] [--no-levers] [--anonymize] [--R n] [--seed n] [--warmup t] [--horizon t]\n'
  + '       ops compare <база.json> <вариант.json>… [--out f] [--metric leadP95|leadMean|throughput|…] [--R n] [--seed n] [--warmup t] [--horizon t] [--min-effect %]\n'
  + '         (устойчивость: каждое число с вилкой — по одному, оба края; затем сочетания — пары краёв первых 6 чисел (до 15 пар,\n'
  + '          у «неразличимо» по 2 угла) и 16 наборов «все вилки сразу»; каждый такой прогон — все варианты на 30 повторах (≤ --R).\n'
  + '          Это основная цена compare. «держится по одному, в сочетании — нет» — вывод хрупкий к совпадению допущений)\n'
  + '       ops agent-step <net.json> --step X --speed k [--cv c] [--parallel n] [--escalate p] [--handoff t] [--rework q] [--cost c] [--slot-rate r — за ОДИН слот, × --parallel] [--people n] [--measured ключи] [--range ключ=мин..макс]… [--metric m] [--variant-out f] [--out f] [--R n] [--seed n] [--warmup t] [--horizon t]   (U2-P3: агент на шаг X против базы)\n'
  + '         [--harder k] [--agent-hours с..до|step] [--mixed]   (U3-П13: Б-742 переданные агентом сложнее средней; Б-743 агент в рабочие часы; Б-740 агент рядом с людьми шага пула)\n' // U3-П13
  // U2-П8 (Б-841): бюджет сочетаний из CLI
  + '         [--variant-ranges] — compare: проверить и вилки чисел, которых нет в базе (числа агента из agent-step --variant-out) (U3-П13/Б-741)\n' // U3-П13
  + '         [--joint-budget n|all] — бюджет событий DES на сочетания (по умолчанию 30 млн; all — без бюджета); не влезшее — «не проверено» в выводе (compare, report --vs)\n'
  + '       ops directions <net.json> [--out f] [--metric …] [--R n] [--seed n] [--warmup t] [--horizon t] [--min-effect %]   (только люди / только агенты / смешанно)\n'
  + '       ops diff <a.json> <b.json> [--out f]\n'
  + '       ops report <net.json> [--out f] [--date ДД.ММ.ГГГГ] [--names] [--levers] [--presence-gap] [--vs вариант.json [--metric m] [--min-effect %]] [--R n] [--seed n] [--warmup t] [--horizon t]\n'
  + '       ops report <net.json> --onepager [--vs вариант.json[=Название]]… [--metric m] [--min-effect %] [--forecasts f.jsonl] [--md f.md] [--html f.html] [--out f] [--date ДД.ММ.ГГГГ] [--title «…»] [--R n] [--seed n] [--warmup t] [--horizon t]   (U2-P6: одна страница для собственника — без имён и внутренней кухни)\n'
  + '       ops readiness <net.json> [--out f]\n'
  // U2-P1: ценность информации по решению
  + '       ops readiness <net.json> [вариант.json…] --voi [--metric m] [--min-effect %] [--R n] [--seed n] [--warmup t] [--horizon t] [--out f]   (что мерить первым, сколько наблюдений, стоп; варианты — файлы или рычаги модели)\n'
  + '       ops visits <net.json> --out <журнал.csv> [--rep k] [--names] [--R n] [--seed n] [--warmup t] [--horizon t]   (Б-304: журнал визитов модели, все повторы; --rep k — один, его читают log/backtest; конверт — в stdout)\n'
  + '       ops variant <net.json> --levers id[,id…] --out <вариант.json>   (рычаги из net.levers; след в метках; пакет 1.0 → пакет 1.0)\n'
  + '       ops migrate <net-0.x.json> --out <пакет.json> [--time-unit minute|hour|day|week] [--currency ₾] [--meta <x.meta.json> | --no-meta] [--departments-draft]   (0.x → пакет 1.0; числа не меняются)\n'
  + '       ops inventory <запасы.json> [--out f] [--seed n] [--R n]   (П7: (s,S)/(R,Q), contract/inventory.schema.json)\n'
  + '       ops project <проекты.json> [--out f] [--seed n] [--R n]   (П7: CPM/PERT/Монте-Карло, contract/project.schema.json)\n'
  + '       вывод всех команд — единый конверт {status, code, meta, errors[], warnings[], result?} (contract/output.schema.json);\n'
  + '       --legacy и --envelope убраны (Б-263): формат всегда конверт; --out - — в stdout у всех команд\n'
  + '       ops calibrate-journal <journal.jsonl|события.csv> --model <net.json> [--map вид=шаг[,…]] [--tz ч] [--with-restored] [--events-out f.csv] [--out f] [--net-out <net.json>] [--write]   (Б-495/У-2: журнал бота «Смена» или общий журнал событий)\n'
  + '       ops money <net.json> [--R n] [--seed n] [--warmup t] [--horizon t] [--out f]   (U3-П4: обход — во что обходится и во что обойдётся запрет; ABC классов по выручке/марже/нагрузке; цикл денег)\n' // U3-П4
  + '       ops forecast record <net.json> --metric <wait|response>><порог><m|h|d>@<шаги|approval>|senior-response-30m --horizon-days n --forecasts <f.jsonl> [--step id] [--at ISO]  |  ops forecast check <f.jsonl> <journal.jsonl|события.csv> [--id k]\n'
  + '         forecast — реестр прогнозов (U2-П4): запись с хэшем цепочки, без --at — окно с момента записи, повтор окна — отказ; check → попадание в 80 % интервал, track record, критерий ≥ 10 и ≥ 70 %\n' // U2-П4
  + '       ops priors build <карточка.json>… [--store f] [--aggregate]  |  ops priors status [--store f] [--industry id]  |  ops priors apply <net.json> --out f (--industry id | --card карточка.json) [--store f] [--allow-synthetic]\n' // U3-P9
  + '         priors — отраслевые приоры (этап 12): вилка неизмеренного числа из ≥ 3 РЕАЛЬНЫХ кейсов отрасли (синтетика не засчитывается); замер/журнал перекрывает приор; хранилище — вне репозитория\n' // U3-P9
  + '       ops funnel <funnel.json> [--out f] [--seed n] [--R n] [--warmup t] [--horizon t] [--no-sim]   (П7: B2B-воронка)\n'
  + '       ops staff-dynamics <staff.json> [--out f] [--seed n] [--runs n]   (П7: люди в динамике)\n'
  + '       ops import <выгрузка> --adapter rentprog|csv|bot [--map <маппинг.json>] [--tz пояс] --out <журнал.csv> [--report f|-]   (U2-П5: сырые данные клиента → журнал событий + отчёт о качестве)\n' // U2-П5
  + '       ops draft <выгрузка> --adapter rentprog|csv|bot|events [--map <маппинг.json>] [--tz пояс] --dir <каталог> [--holdout д] [--R n] [--seed n] [--no-voi]   (U3-П5: import → discover → apply-fit → validate → backtest → readiness --voi одной командой; время стадий, отчёт, gaps.json)\n' // U3-П5
  + '       ops lab <модель.json> --knob вид[:цель]=v1,v2,…[|Подпись] (1–5 раз: people|hours:<отдел|человек>, flow, share:<тип>, servers:<шаг>) --out <страница.html> [--json f] [--title «…»] [--date …] [--budget n|all] [--R n] [--seed n] [--warmup t] [--horizon t]   (U3-П11: лаборатория для клиента — только таблица результатов, без модели)\n' // U3-П11
  + '       ops ask "<реплика>" --model <модель.json> [--file f]… [--answer «…»]… [--yes] [--plan-only] [--work <папка>] [--out f] [--provider claude|stub] [--stub <записи.json>]   (U3-П10: вопрос словами → команды ops, показ, запуск по подтверждению, пересказ; числа — только из реплики/модели/вывода)\n' // U3-П10
  + '       ops risks <модель.json> [--R n] [--seed n] [--warmup t] [--horizon t] [--samples k] [--default-rel r] [--cv-factor f] [--no-chaos] [--no-events] [--out f]   (U3-П3: риски узла лучш/сред/худш движком, цена хаоса по узлам, вклад поломок/неявок/пиков)\n' // U3-P3
  + '       ops twin <net.json> <журнал.csv|journal.jsonl> [--window-days 7] [--alpha 0.05] [--since ISO] [--recal-out <новая.json>] [--forecasts f.jsonl] [--state f]   (U3-П8: живой двойник — журнал окнами против модели, дрейф CUSUM, перекалибровка с diff)\n' // U3-П8
  + '       ops field-questions <net.json> [вариант.json…] [--voi <конверт readiness --voi>] [--max n] [--md задание.md] [--form бланк.csv|json] [--out f]  |  ops field-answers <net.json> --questions <конверт field-questions> --answers <бланк> [--net-out f] [--date ГГГГ-ММ-ДД]   (U3-П6: вопросы для поля исполнителю — без модели и чисел; ответы обратно в модель с источником и интервалом)\n' // U3-П6
  + '       ops sweep … = ops run … --sweep;  ops check-history … = ops backtest …\n'
  + '       ops --help | ops --version\n'
  + 'коды выхода: 0 — готово, 1 — вход отклонён (ошибки модели/линтера), 2 — аргументы, 3 — не записан результат';

export interface OpsRunArgs {
  /** У4: `run` — одна сеть; `scenes` — набор сцен по шаблону (`net` — файл набора, `template` — сеть) */
  cmd?: 'run' | 'scenes' | 'log' | 'calibrate' | 'optimize' | 'backtest' | 'discover' | 'validate' | 'explain' | 'compare' | 'diff' | 'report' | 'readiness' | 'variant' | 'directions' | 'visits';
  /** Б-304: один повтор журнала визитов (с 1; только visits) */
  rep?: number;
  /** U2-P1: `ops readiness --voi` — ценность информации по решению */
  voi?: boolean;
  /** U3-П2 (Б-703): `--voi-interior k` — k точек внутри вилки с каждой стороны у чисел с одинаковыми краями */
  voiInterior?: number;
  /** П1.6: рычаги варианта (только variant) — id из net.levers по порядку */
  levers?: string[];
  /** П1.5: файлы compare (база первой) и diff (ровно два); `net` — первый из них */
  nets?: string[];
  /** П1.5: метрика сравнения (compare, directions; report — только с --vs) */
  metric?: string;
  /** Б-40: report — файл варианта: решение «вариант против базы» (тот же путь, что ops compare) */
  vs?: string;
  /** П1.5: дата отчёта словами (только report) — без неё «дата не указана»: выход бит-в-бит */
  date?: string;
  /** П1.5: отчёт с именами людей (по умолчанию обезличен) */
  names?: boolean;
  /** П1.5: explain без торнадо (рычагов) — быстро */
  noLevers?: boolean;
  /** Б-395: report + раздел «Что изменить — рычаги модели» (тот же перебор, что ops optimize; медленно) */
  reportLevers?: boolean;
  /** Б-394: report + раздел «Цена недобора присутствия ролей» (второй прогон на роль с недобором; медленно) */
  presenceGap?: boolean;
  /** Б-206: explain обезличен (id и подписи людей → «Сотрудник N» во всём конверте, как `ops report` по умолчанию) */
  anonymize?: boolean;
  /** П1: журнал прошлого периода (backtest); Б-53: общий журнал событий — цели калибровки (calibrate) */
  log?: string;
  /** Б-509: калибровка по окнам журнала — число окон равной длины (только calibrate --log) */
  windows?: number;
  /** Б-509: номера отложенных окон (с 1; по умолчанию последнее) */
  testWindows?: number[];
  /** Б-502: цели «доля человека на шагах» из журнала — `человек@шаг,шаг` */
  share?: string[];
  /** Б-502: вилки весов распределения для подгонки — `шаг@человек=мин:макс` */
  fitWeights?: Array<{ station: string; person: string; lo: number; hi: number }>;
  /**
   * П5.1: доля ПОЗДНЕЙ части журнала по времени, отложенной для проверки. log/discover берут числа только с ранней
   * (обучающей) части, backtest сверяет только с поздней. Нет — весь журнал (как было).
   */
  holdout?: number;
  /** П5.4: подбор формы времени работы по шагам → JSON (только discover; схема не меняется) */
  fitOut?: string;
  /** П5.4: график «журнал против подобранной формы» → SVG (только discover) */
  plot?: string;
  /** У11: куда записать сеть с подогнанными числами (calibrate); П1.6: сеть лучшего набора рычагов (optimize) */
  netOut?: string;
  /** У11: предел числа прогонов поиска */
  budget?: number;
  /** П4.1: SLO «доля в сроке ≥ p» поверх net.optimize.slo (только optimize, парой) */
  sloWithin?: number;
  sloShare?: number;
  /** П4.2: перепроверить k лучших на новом сиде; `recheckR` — первая пачка перепроверки */
  recheck?: number;
  recheckR?: number;
  /** п.9 сквозной 24.11: порог существенности compare, % от среднего базы (по умолчанию `COMPARE_MIN_EFFECT_PCT`) */
  minEffect?: number;
  /** U2-П8 (Б-841): бюджет событий сочетаний compare / report --vs (`--joint-budget n|all`; all — Infinity) */
  jointBudget?: number;
  /** U3-П13 (Б-741): compare — проверять и числа с вилкой, которых нет в базе (ввёл вариант, `--variant-ranges`) */
  variantRanges?: boolean;
  /** У10: часовой пояс журнала (ч от UTC) — для часа недели у ISO-меток */
  tz?: number;
  /** У10: единица ЧИСЛОВЫХ меток журнала (ISO — не нужна) */
  unit?: 'sec' | 'min' | 'hour' | 'ms';
  template?: string;
  net: string;
  out: string;
  replications?: number;
  seed?: number;
  warmup?: number;
  horizon?: number;
  /** с сырыми репликами и рядами (`reps`, `ctx`, `timeline`) — мегабайты */
  full: boolean;
  /** У2: перебор по вилкам `net.params` — каждый параметр на мин и макс при прочих базовых */
  sweep?: boolean;
}

/**
 * Б-263 / Б-222 (владелец 24.11, «пользователь один» — совместимость не нужна): `--legacy` (прежний вид вывода Б-12) и
 * `--envelope` (no-op) убраны. Формат вывода всегда конверт `{status, code, meta, errors[], warnings[], result?}`
 * (contract/output.schema.json); флаг — ошибка аргументов (код 2, конверт E_ARGS) с подсказкой.
 */
export const FLAG_REMOVED = (flag: string): string => `флаг ${flag} убран: формат вывода всегда конверт (contract/output.schema.json) — уберите флаг`;

export const ALL_CMDS = ['run', 'scenes', 'log', 'calibrate', 'optimize', 'backtest', 'discover', 'validate', 'explain', 'compare', 'diff', 'report', 'readiness', 'variant', 'directions', 'visits'] as const;

export type ParsedArgs ={ ok: true; args: OpsRunArgs } | { ok: false; error: string; out?: string };

const NUM_FLAGS = { '--windows': 'windows', '--rep': 'rep', '--R': 'replications', '--seed': 'seed', '--warmup': 'warmup', '--horizon': 'horizon', '--tz': 'tz', '--budget': 'budget', '--slo-within': 'sloWithin', '--slo-share': 'sloShare', '--recheck': 'recheck', '--recheck-R': 'recheckR', '--min-effect': 'minEffect' } as const;
type NumFlag = keyof typeof NUM_FLAGS;
const INT_FLAGS: ReadonlySet<string> = new Set(['--windows', '--rep', '--R', '--seed', '--budget', '--recheck', '--recheck-R']);
/** П4: флаги решения — только у ops optimize */
const OPT_FLAGS: ReadonlySet<string> = new Set(['--slo-within', '--slo-share', '--recheck', '--recheck-R']);

/**
 * Строгий разбор: неизвестный флаг, повтор, пропущенное значение, «1,5», «30abc» —
 * ошибка, а не тихое значение по умолчанию (`parseFloat('30abc')` = 30 — тихая ложь).
 */
export function parseOpsArgs(argv: readonly string[]): ParsedArgs {
  const rest = [...argv];
  // путь выхода ищем первым — чтобы даже при ошибке аргументов было куда написать отказ
  let out: string | undefined;
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i]!;
    if (a === '--out' && rest[i + 1] !== undefined && !rest[i + 1]!.startsWith('--')) out = rest[i + 1];
    else if (a.startsWith('--out=') && a.length > 6) out = a.slice(6);
  }
  const fail = (error: string): ParsedArgs => (out === undefined ? { ok: false, error } : { ok: false, error, out });

  const CMDS = ALL_CMDS;
  if (!(CMDS as readonly string[]).includes(rest[0] ?? '')) return fail(`первым словом ожидалась команда ${CMDS.map((c) => `«${c}»`).join(', ')}, получено «${rest[0] ?? ''}»`);
  const cmd = rest.shift() as (typeof CMDS)[number];
  let logPath: string | undefined;
  let netOut: string | undefined;
  let template: string | undefined;
  const seen = new Set<string>();
  const positional: string[] = [];
  const nums: Partial<Record<(typeof NUM_FLAGS)[NumFlag], number>> = {};
  let full = false;
  let sweep = false;
  let names = false;
  let noLevers = false;
  let reportLevers = false;
  let presenceGap = false;
  let anonymize = false;
  let metric: string | undefined;
  let date: string | undefined;
  let vs: string | undefined;
  let voi = false; // U2-P1
  let voiInterior: number | undefined; // U3-П2 (Б-703)
  let levers: string[] | undefined;
  let jointBudget: number | undefined; // U2-П8 (Б-841)
  let variantRanges = false; // U3-П13 (Б-741)
  let unit: OpsRunArgs['unit'];
  let holdout: number | undefined;
  let fitOut: string | undefined;
  let plot: string | undefined;
  let testWindows: number[] | undefined;
  let share: string[] | undefined;
  let fitWeights: OpsRunArgs['fitWeights'];
  for (let i = 0; i < rest.length; i++) {
    let a = rest[i]!;
    let val: string | undefined;
    if (a.startsWith('--') && a.includes('=')) { val = a.slice(a.indexOf('=') + 1); a = a.slice(0, a.indexOf('=')); }
    if (!a.startsWith('-')) { positional.push(a); continue; }
    if (seen.has(a)) return fail(`флаг ${a} указан дважды`);
    seen.add(a);
    // Б-263 (владелец 24.11): флаги совместимости Б-12 убраны — формат вывода всегда конверт
    if (a === '--envelope' || a === '--legacy') return fail(FLAG_REMOVED(a));
    if (a === '--full' || a === '--sweep') {
      if (val !== undefined) return fail(`${a} не принимает значения`);
      if (a === '--full') full = true; else sweep = true;
      continue;
    }
    // Б-395: --levers у report — без значения (у variant — список рычагов, ниже)
    if (a === '--levers' && cmd === 'report') {
      if (val !== undefined) return fail(`${a} не принимает значения`);
      reportLevers = true;
      continue;
    }
    // Б-394: --presence-gap у report — без значения
    if (a === '--presence-gap' && cmd === 'report') {
      if (val !== undefined) return fail(`${a} не принимает значения`);
      presenceGap = true;
      continue;
    }
    if ((a === '--names' && (cmd === 'report' || cmd === 'visits')) || ((a === '--no-levers' || a === '--anonymize') && cmd === 'explain')) {
      if (val !== undefined) return fail(`${a} не принимает значения`);
      if (a === '--names') names = true; else if (a === '--anonymize') anonymize = true; else noLevers = true;
      continue;
    }
    if (a === '--holdout') {
      if (cmd !== 'log' && cmd !== 'discover' && cmd !== 'backtest' && cmd !== 'calibrate') return fail('--holdout — только для ops log, discover, backtest и calibrate --log');
      if (val === undefined && rest[i + 1] !== undefined && /^\d+(\.\d+)?$/.test(rest[i + 1]!)) { val = rest[i + 1]; i++; }
      if (val !== undefined && !/^\d+(\.\d+)?$/.test(val)) return fail(`--holdout: «${val}» — не доля (десятичная точка, 0.05…0.5)`);
      const h = val === undefined ? HOLDOUT_DEFAULT : Number(val);
      const bad = holdoutProblem(h);
      if (bad !== null) return fail(`--holdout: ${bad}`);
      holdout = h;
      continue;
    }
    // Б-509 / Б-502: окна и доли — только у калибровки по журналу
    if (a === '--fit-weight') {
      if (cmd !== 'calibrate') return fail('--fit-weight — только для ops calibrate');
      if (val === undefined) { val = rest[i + 1]; if (val === undefined || val.startsWith('--')) return fail('у флага --fit-weight нет значения'); i++; }
      fitWeights = [];
      for (const part of val.split(';').map((x) => x.trim())) {
        const m = /^([^@=]+)@([^@=]+)=([0-9.]+):([0-9.]+)$/.exec(part);
        if (m === null || !Number.isFinite(Number(m[3])) || !Number.isFinite(Number(m[4]))) return fail(`--fit-weight: «шаг@человек=мин:макс», несколько — через «;», получено «${part}»`);
        if (!(Number(m[4]) > Number(m[3]))) return fail(`--fit-weight: мин < макс, получено «${part}»`);
        fitWeights.push({ station: m[1]!.trim(), person: m[2]!.trim(), lo: Number(m[3]), hi: Number(m[4]) });
      }
      continue;
    }
    if (a === '--test-windows' || a === '--share') {
      if (cmd !== 'calibrate') return fail(`${a} — только для ops calibrate --log`);
      if (val === undefined) { val = rest[i + 1]; if (val === undefined || val.startsWith('--')) return fail(`у флага ${a} нет значения`); i++; }
      if (a === '--test-windows') {
        const xs = val.split(',');
        if (xs.some((x) => !/^\d+$/.test(x))) return fail(`--test-windows: номера окон через запятую (1, 2, …), получено «${val}»`);
        testWindows = xs.map(Number);
        if (new Set(testWindows).size !== testWindows.length) return fail(`--test-windows: окно указано дважды в «${val}»`);
      } else {
        share = val.split(';').map((x) => x.trim());
        if (share.some((x) => !/^[^@]+@[^@]+$/.test(x))) return fail(`--share: «человек@шаг[,шаг…]», несколько — через «;», получено «${val}»`);
      }
      continue;
    }
    if (a === '--fit-out' || a === '--plot') {
      if (cmd !== 'discover') return fail(`${a} — только для ops discover`);
      if (val === undefined) { val = rest[i + 1]; if (val === undefined || val.startsWith('--')) return fail(`у флага ${a} нет значения`); i++; }
      if (val === '') return fail(`у флага ${a} пустой путь`);
      if (a === '--fit-out') fitOut = val; else plot = val;
      continue;
    }
    if (a === '--levers' && cmd === 'variant') {
      if (val === undefined) { val = rest[i + 1]; if (val === undefined || val.startsWith('--')) return fail(`у флага ${a} нет значения`); i++; }
      const ids = val.split(',');
      if (ids.some((x) => x === '')) return fail(`--levers: пустой id в «${val}» (через запятую, без пробелов)`);
      if (new Set(ids).size !== ids.length) return fail(`--levers: рычаг указан дважды в «${val}»`);
      levers = ids;
      continue;
    }
    // U2-П8 (Б-841): --joint-budget n|all — бюджет событий сочетаний (compare, report --vs)
    if (a === '--joint-budget') {
      if (cmd !== 'compare' && cmd !== 'report') return fail('--joint-budget — только для ops compare и ops report --vs');
      if (val === undefined) { val = rest[i + 1]; if (val === undefined || val.startsWith('--')) return fail('у флага --joint-budget нет значения'); i++; }
      const n = val === 'all' ? Infinity : Number(val);
      if (val !== 'all' && (val.trim() === '' || !(Number.isInteger(n) && n >= 0))) return fail(`--joint-budget: целое число событий ≥ 0 или all, получено «${val}»`);
      jointBudget = n;
      continue;
    }
    // U3-П13 (Б-741): --variant-ranges — compare проверяет и вилки чисел, которых нет в базе (ввёл вариант)
    if (a === '--variant-ranges') {
      if (cmd !== 'compare') return fail('--variant-ranges — только для ops compare');
      if (val !== undefined) return fail('--variant-ranges — без значения');
      variantRanges = true;
      continue;
    }
    // Б-40: --vs вариант.json — только у report, значение обязательно
    // U2-P1: --voi у readiness — без значения
    if (a === '--voi') {
      if (cmd !== 'readiness') return fail('--voi — только для ops readiness');
      if (val !== undefined) return fail('--voi — без значения');
      voi = true;
      continue;
    }
    // U3-П2 (Б-703): точки ВНУТРИ вилки у чисел с одинаковой рекомендацией на краях (немонотонное переключение)
    if (a === '--voi-interior') {
      if (cmd !== 'readiness') return fail('--voi-interior — только для ops readiness --voi');
      if (val === undefined) { val = rest[i + 1]; if (val === undefined || val.startsWith('--')) return fail('у флага --voi-interior нет значения'); i++; }
      const k = Number(val);
      if (!(Number.isInteger(k) && k >= 1 && k <= 4)) return fail(`--voi-interior: нужно целое 1…4 (точек с каждой стороны от числа), получено ${val}`);
      voiInterior = k;
      continue;
    }
    if (a === '--vs') {
      if (cmd !== 'report') return fail('--vs — только для ops report');
      if (val === undefined) { val = rest[i + 1]; if (val === undefined || val.startsWith('--')) return fail('у флага --vs нет значения'); i++; }
      if (val === '') return fail('у флага --vs пустой путь');
      vs = val;
      continue;
    }
    if ((a === '--metric' && (cmd === 'compare' || cmd === 'directions' || cmd === 'report' || cmd === 'readiness' /* U2-P1: только с --voi, проверка ниже */)) || (a === '--date' && cmd === 'report')) {
      if (val === undefined) { val = rest[i + 1]; if (val === undefined || val.startsWith('--')) return fail(`у флага ${a} нет значения`); i++; }
      if (a === '--metric') metric = val; else date = val;
      continue;
    }
    if (a !== '--out' && a !== '--unit' && !(a === '--log' && (cmd === 'backtest' || cmd === 'calibrate')) && !(a === '--net-out' && (cmd === 'calibrate' || cmd === 'optimize')) && !(a === '--template' && (cmd === 'scenes' || cmd === 'log')) && !(a in NUM_FLAGS)) return fail(`неизвестный флаг ${a}`);
    if (a === '--budget' && cmd !== 'calibrate') return fail('--budget — только для ops calibrate');
    if (a === '--rep' && cmd !== 'visits') return fail('--rep — только для ops visits');
    if (OPT_FLAGS.has(a) && cmd !== 'optimize') return fail(`${a} — только для ops optimize`);
    if (a === '--min-effect' && cmd !== 'compare' && cmd !== 'directions' && cmd !== 'report' && cmd !== 'readiness' /* U2-P1 */) return fail('--min-effect — только для ops compare, ops directions и ops report --vs');
    if (a === '--unit' && cmd !== 'log' && cmd !== 'backtest' && cmd !== 'discover' && cmd !== 'calibrate') return fail('--unit — только для ops log, backtest, discover и calibrate --log');
    if (a === '--windows' && cmd !== 'calibrate') return fail('--windows — только для ops calibrate --log');
    // У10: часовой пояс — только у журнала; прогонные флаги у журнала ничего не значили бы
    if (a === '--tz' && cmd !== 'log' && cmd !== 'discover') return fail('--tz — только для ops log и ops discover');
    if ((cmd === 'log' || cmd === 'discover') && a in NUM_FLAGS && a !== '--tz') return fail(`${a} — флаг прогона, у ops ${cmd} его нет`);
    if (val === undefined) {
      val = rest[i + 1];
      if (val === undefined || val.startsWith('--')) return fail(`у флага ${a} нет значения`);
      i++;
    }
    if (a === '--out') { if (val === '') return fail('у флага --out пустой путь'); continue; }
    if (a === '--template') { if (val === '') return fail('у флага --template пустой путь'); template = val; continue; }
    if (a === '--net-out') { if (val === '') return fail('у флага --net-out пустой путь'); netOut = val; continue; }
    if (a === '--log') { if (val === '') return fail('у флага --log пустой путь'); logPath = val; continue; }
    if (a === '--unit') {
      if (val !== 'sec' && val !== 'min' && val !== 'hour' && val !== 'ms') return fail(`--unit: sec | min | hour | ms, получено «${val}»`);
      unit = val; continue;
    }
    // только десятичная запись: «1,5», «1e3», «0x10», пробелы — отказ (Number('0x10') = 16 — тихая ложь)
    if (!/^-?\d+(\.\d+)?$/.test(val)) return fail(`${a}: «${val}» — не число (десятичная точка, без единиц)`);
    const n = Number(val);
    if (INT_FLAGS.has(a) && !Number.isInteger(n)) return fail(`${a}: нужно целое, получено ${val}`);
    // ревью У1: движок берёт сид по модулю 2^32 (`seed >>> 0`) — 42 и 4294967338 дают
    // ОДИН прогон, а meta называла бы разные. Принимаем только то, что движок различает.
    if (a === '--seed' && !(n >= 0 && n <= 0xffffffff)) return fail(`--seed: нужно целое 0…4294967295, получено ${val}`);
    if (!Number.isSafeInteger(Math.trunc(n))) return fail(`${a}: «${val}» вне допустимого диапазона`);
    nums[NUM_FLAGS[a as NumFlag]] = n;
  }
  // П1.4: validate без --out пишет JSON в stdout («-») — агенту не нужен файл, чтобы проверить пакет
  // П1.5: у команд агента без --out — тоже stdout
  const TO_STDOUT: ReadonlySet<string> = new Set(['validate', 'explain', 'compare', 'diff', 'report', 'readiness', 'directions']);
  if (out === undefined && TO_STDOUT.has(cmd)) out = '-';
  if (out === undefined) return fail('нет пути выхода: --out <result.json>');
  // U2-P1: у readiness метрика, порог и флаги прогона — только с --voi (прогон есть только там)
  if (voiInterior !== undefined && !voi) return fail('--voi-interior — только вместе с --voi'); // U3-П2 (Б-703)
  if (cmd === 'readiness' && !voi && (metric !== undefined || nums.minEffect !== undefined)) return fail(`${metric !== undefined ? '--metric' : '--min-effect'} у ops readiness — только вместе с --voi`);
  if (cmd === 'readiness' && voi && (sweep || full)) return fail('ops readiness --voi: --sweep и --full — только для ops run');  if ((cmd === 'validate' || cmd === 'diff' || (cmd === 'readiness' && !voi /* U2-P1 */)) && (sweep || full || Object.keys(nums).length > 0)) return fail(`ops ${cmd}: флаги прогона не нужны — команда без прогона`);
  if ((cmd === 'explain' || cmd === 'compare' || cmd === 'report' || cmd === 'directions' || cmd === 'visits') && (sweep || full)) return fail(`ops ${cmd}: --sweep и --full — только для ops run`);
  // Б-40: у report метрика и порог — о сравнении с вариантом; без --vs они ничего бы не значили — отказ, а не молча
  if (cmd === 'report' && vs === undefined && jointBudget !== undefined) return fail('--joint-budget у ops report — только вместе с --vs <вариант.json>'); // U2-П8 (Б-841)
  if (cmd === 'report' && vs === undefined && (metric !== undefined || nums.minEffect !== undefined)) return fail(`${metric !== undefined ? '--metric' : '--min-effect'} у ops report — только вместе с --vs <вариант.json>`);
  if (vs !== undefined && ((out !== '-' && resolve(vs) === resolve(out)) || positional.some((x) => resolve(x) === resolve(vs!)))) return fail('--vs совпадает с --out или с базой — вариант должен быть отдельным файлом');
  if (cmd === 'variant' && levers === undefined) return fail('ops variant: нужны рычаги --levers id[,id…] (из net.levers)');
  if (cmd === 'variant' && (sweep || full || Object.keys(nums).length > 0)) return fail('ops variant: флаги прогона не нужны — вариант строится без прогона');
  if (cmd === 'scenes' && template === undefined) return fail('ops scenes: нужна сеть-шаблон --template <net.json>');
  if (cmd === 'log' && template === undefined) return fail('ops log: нужна схема --template <net.json> — топология от человека, журнал даёт только числа');
  if (cmd === 'log' && sweep) return fail('--sweep — только для ops run');
  if ((cmd === 'calibrate' || cmd === 'optimize' || cmd === 'backtest' || cmd === 'discover') && sweep) return fail('--sweep — только для ops run');
  if (cmd === 'backtest' && logPath === undefined) return fail('ops backtest: нужен журнал прошлого периода --log <журнал.csv>');
  if (cmd === 'calibrate' && logPath === undefined) {
    const need = [...(holdout !== undefined ? ['--holdout'] : []), ...(unit !== undefined ? ['--unit'] : []), ...(nums.windows !== undefined ? ['--windows'] : []), ...(testWindows !== undefined ? ['--test-windows'] : []), ...(share !== undefined ? ['--share'] : [])];
    if (need.length > 0) return fail(`${need.join(', ')} — только с журналом: ops calibrate <net> --log <события.csv>`);
  }
  if (cmd === 'calibrate' && holdout !== undefined && nums.windows !== undefined) return fail('--holdout и --windows — одно из двух (отложенная часть — последняя доля или окна)');
  if (testWindows !== undefined && nums.windows === undefined) return fail('--test-windows — только вместе с --windows <k>');
  if (nums.budget !== undefined && nums.budget < 2) return fail(`--budget: нужно ≥ 2 прогонов, получено ${nums.budget}`);
  // Б-31: stdout один — в него идёт отчёт (--out -), сеть рядом туда не поместить
  if (netOut === '-') return fail('--net-out -: stdout занят отчётом — укажите файл сети');
  if ((nums.sloWithin === undefined) !== (nums.sloShare === undefined)) return fail('SLO задаётся парой: --slo-within <срок> --slo-share <доля>');
  if (nums.sloWithin !== undefined && !(nums.sloWithin > 0)) return fail(`--slo-within: нужен срок > 0, получено ${nums.sloWithin}`);
  if (nums.sloShare !== undefined && !(nums.sloShare > 0 && nums.sloShare <= 1)) return fail(`--slo-share: нужна доля в (0; 1], получено ${nums.sloShare}`);
  if (nums.minEffect !== undefined && !(nums.minEffect >= 0 && nums.minEffect < 100)) return fail(`--min-effect: порог существенности в % от базы, 0…<100, получено ${nums.minEffect}`);
  if (nums.recheck !== undefined && nums.recheck < 1) return fail(`--recheck: нужно ≥ 1 лучших, получено ${nums.recheck}`);
  if (nums.recheckR !== undefined && nums.recheck === undefined) return fail('--recheck-R — только вместе с --recheck <k>');
  if (nums.recheckR !== undefined && nums.recheckR < 2) return fail(`--recheck-R: нужно ≥ 2, получено ${nums.recheckR}`);
  if (netOut !== undefined && (resolve(netOut) === resolve(positional[0] ?? '') || resolve(netOut) === resolve(out))) return fail('--net-out совпадает с входной сетью или с отчётом — стёр бы их');
  if (nums.tz !== undefined && !(nums.tz >= -12 && nums.tz <= 14)) return fail(`--tz: часовой пояс −12…+14, получено ${nums.tz}`);
  if (cmd === 'log' && template !== undefined && resolve(template) === resolve(out)) return fail('--out совпадает со схемой --template — результат стёр бы исходную схему');
  if (cmd === 'scenes' && sweep) return fail('--sweep — только для ops run');
  if (cmd === 'compare' && positional.length < 2) return fail(`ops compare: нужны база и хотя бы один вариант, получено файлов ${positional.length}`);
  if (cmd === 'diff' && positional.length !== 2) return fail(`ops diff: нужны ровно два файла, получено ${positional.length}`);
  if (cmd === 'readiness' && voi && positional.length < 1) return fail('ops readiness --voi: нужна база (и, по желанию, файлы вариантов)'); // U2-P1
  if (cmd !== 'compare' && cmd !== 'diff' && !(cmd === 'readiness' && voi) /* U2-P1 */ && positional.length !== 1) return fail(`нужен ровно один файл сети, получено ${positional.length}`);
  // ревью У1: выход поверх входа стёр бы сеть
  if (out !== '-' && positional.some((x) => resolve(x) === resolve(out!))) return fail('--out совпадает с файлом сети — результат стёр бы сеть');
  // П5.4: файлы подбора не должны стирать журнал, черновик или друг друга
  for (const [flag, path] of [['--fit-out', fitOut], ['--plot', plot]] as const) {
    if (path === undefined) continue;
    if ([...positional, out, ...(flag === '--plot' && fitOut !== undefined ? [fitOut] : [])].some((x) => resolve(x) === resolve(path))) return fail(`${flag} совпадает с журналом, --out или другим файлом подбора — стёр бы его`);
  }
  if (nums.rep !== undefined && nums.rep < 1) return fail(`--rep: номер повтора с 1, получено ${nums.rep}`);
  if (nums.replications !== undefined && nums.replications < 1) return fail(`--R: нужно ≥ 1, получено ${nums.replications}`);
  if (nums.warmup !== undefined && nums.warmup < 0) return fail(`--warmup: нужно ≥ 0, получено ${nums.warmup}`);
  const extra: Partial<OpsRunArgs> = {
    ...(cmd === 'compare' || cmd === 'diff' ? { nets: positional } : {}),
    ...(voi ? { voi: true, nets: positional } : {}), // U2-P1
    ...(voiInterior !== undefined ? { voiInterior } : {}), // U3-П2 (Б-703)
    ...(metric !== undefined ? { metric } : {}), ...(date !== undefined ? { date } : {}), ...(vs !== undefined ? { vs } : {}),
    ...(names ? { names } : {}), ...(noLevers ? { noLevers } : {}), ...(reportLevers ? { reportLevers } : {}), ...(presenceGap ? { presenceGap } : {}), ...(anonymize ? { anonymize } : {}),
    ...(levers !== undefined ? { levers } : {}),
    ...(jointBudget !== undefined ? { jointBudget } : {}), // U2-П8 (Б-841)
    ...(variantRanges ? { variantRanges } : {}), // U3-П13 (Б-741)
    ...(holdout !== undefined ? { holdout } : {}),
    ...(fitOut !== undefined ? { fitOut } : {}),
    ...(plot !== undefined ? { plot } : {}),
    ...(testWindows !== undefined ? { testWindows } : {}),
    ...(share !== undefined ? { share } : {}),
    ...(fitWeights !== undefined ? { fitWeights } : {}),
  };
  return { ok: true, args: { ...extra, ...(cmd === 'scenes' || cmd === 'log' ? { cmd, template: template! } : {}), ...(cmd !== 'run' && cmd !== 'scenes' && cmd !== 'log' ? { cmd } : {}), ...(logPath !== undefined ? { log: logPath } : {}), ...(netOut !== undefined ? { netOut } : {}), net: positional[0]!, out, full, ...(sweep ? { sweep } : {}), ...(unit !== undefined ? { unit } : {}), ...nums } };
}

/** Тяжёлые поля результата — только по `--full`. */
const HEAVY = ['reps', 'ctx', 'timeline'] as const;

export interface SweepRow {
  path: string;
  tag: string;
  base: number;
  /** Б-13: `lint` — ошибки загрузки линтера на этом краю (L005/L006…): число посчитано, но про перегруженную сеть */
  lo: { value: number; leadP95: number; bottleneck: string | null; lint?: string[] };
  hi: { value: number; leadP95: number; bottleneck: string | null; lint?: string[] };
  /** |p95(макс) − p95(мин)| — насколько вывод чувствителен к этому допущению */
  swing: number;
  /** узкое место на краю вилки не то, что в базе — вывод «ломается» */
  flips: boolean;
}

export interface OpsRunDoc {
  status: 'ok' | 'rejected' | 'args';
  meta: Record<string, unknown>;
  errors?: string[];
  /**
   * `appointment` — приход по записи: «опоздание к плану» по классам, свёрнутое по репликациям
   * (`latenessAcrossReps` ядра; есть только у сетей с `source.appointment` / `classes[].appointment`).
   */
  result?: Partial<SandboxRunResult> & { appointment?: AppointmentMetrics[] };
  /** У2: перебор по вилкам; отсортирован по `swing` (сильнейшее допущение — первым) */
  sweep?: SweepRow[];
  /** П1.4: машинные находки линтера (код, путь, подсказка) — ошибки, из-за которых отказ */
  issues?: LintIssue[];
  /** П1.4: предупреждения линтера — раньше в выход не попадали вовсе; Б-186: и тупик прогона (`E_DEADLOCK`) */
  warnings?: Array<LintIssue | OpsIssue>;
}

/**
 * Б-186 (ревью ветки, LOW): тупик прогона не молчит и в CLI. Ядро кладёт `deadlock` в каждый повтор, где поток встал
 * навсегда; здесь — одно предупреждение на прогон (сколько повторов встало, шаги и момент первого). Поле добавляется
 * к прежним предупреждениям, вид конверта не меняется; без тупика выход прежний до бита.
 */
export function deadlockIssue(reps: readonly RunResult[] | undefined): OpsIssue | undefined {
  const dead = (reps ?? []).filter((r) => r.deadlock !== undefined);
  if (dead.length === 0) return undefined;
  const d = dead[0]!.deadlock!;
  return {
    code: 'E_DEADLOCK', level: 'warn', path: '/',
    text: `тупик: поток встал навсегда в ${dead.length} из ${reps!.length} повторов — шаги ${d.steps.map((s) => `«${s}»`).join(', ')}, ` +
      `в первом с момента ${d.at.toFixed(2)} (держат готовое: ${d.held}); числа прогона после этого момента — не процесс, а стоящая сеть`,
    hint: 'круг шагов без места для готового: см. находку линтера L030 (fork, который не расщепит никогда, — L032; ops validate) и contract/recipes.md «Буфер 0 в круге»',
  };
}

/**
 * Сид, R и окно — через СЕТТЕРЫ хранилища (как поля в UI), затем ЧТЕНИЕ НАЗАД.
 * Сеттер вправе отказать (окно короче MIN_OBSERVED_WINDOW, идёт расчёт) — тогда в
 * хранилище остаётся прежнее значение, и прогон молча шёл бы не с тем, что просили.
 */
function applyRunSettings(want: { seed: number; replications: number; warmup: number; horizon: number }, explicitR = true): string | null {
  const st = useSandboxStore.getState();
  st.setSeed(want.seed);
  // калькулятор 12.11 (ревью 87ba3fb №1): без --R — как кнопка ▶ (добор точности), с --R — ровно столько повторов
  if (explicitR) { st.setReplications(want.replications); useSandboxStore.setState({ autoPrecision: false }); }
  else useSandboxStore.setState({ replications: want.replications, autoPrecision: true });
  st.setRunWindow(want.warmup, want.horizon);
  const got = useSandboxStore.getState();
  const bad: string[] = [];
  for (const k of ['seed', 'replications', 'warmup', 'horizon'] as const) {
    if (got[k] !== want[k]) bad.push(`${k}: просили ${want[k]}, принято ${got[k]}`);
  }
  return bad.length === 0 ? null : `хранилище не приняло параметры прогона (${bad.join('; ')}). ${got.message}`;
}

/**
 * Ревью 8a9e9b3 (MED-13): «у числа нет метки» на каждое число — 20–40 строк шума в каждом `ops run`. В выходе прогона —
 * одной строкой со счётом и путями в `paramIds`; поштучно — у `ops validate`.
 */
function collapseNoSource(ws: LintIssue[]): LintIssue[] {
  const noSrc = ws.filter((w) => w.code === 'L007_PARAM_NO_SOURCE');
  if (noSrc.length <= 1) return ws;
  const head = noSrc.slice(0, 5).map((w) => w.paramId).join(', ');
  return [
    ...ws.filter((w) => w.code !== 'L007_PARAM_NO_SOURCE'),
    { code: 'L007_PARAM_NO_SOURCE', level: 'warn', path: '/parameters', text: `у ${noSrc.length} чисел нет метки источника (${head}${noSrc.length > 5 ? ', …' : ''}); поштучно — ops validate`, hint: noSrc[0]!.hint },
  ];
}

/** Прогон одной сцены. Чистый от файловой системы: текст сети на вход, документ на выход. */
export async function opsRunScene(
  textIn: string,
  file: string,
  a: OpsRunArgs,
  /**
   * Ревью 8a9e9b3 (HIGH-5): проверка линтера с отказом — ТОЛЬКО у команды `ops run`. scenes / optimize / calibrate /
   * backtest зовут эту же функцию на кандидатах: один перегруженный рычаг валил весь перебор (evals=0, таблицы нет).
   */
  /**
   * Б-181: `departmentsLog` — у модели с отделами основной прогон пишет журнал визитов (только учёт), раздел «Отделы»
   * (`departmentsRun`) берёт его, а не гоняет те же повторы второй раз. Только explain / report.
   */
  opts: { lintGate?: boolean; firstReplication?: number; departmentsLog?: boolean } = {},
): Promise<{ code: 0 | 1 | 2; doc: OpsRunDoc }> {
  clearDepartmentsRun();
  if ((opts.firstReplication ?? 0) === 0) return opsRunSceneAt(textIn, file, a, opts);
  // ревью волны 2 (Б-82): исполнитель со сдвигом номеров повторов — только на этот прогон; после (и при отказе /
  // исключении) — обычный, иначе следующий прогон процесса (калькулятор, сравнение) шёл бы со сдвинутых повторов
  try {
    return await opsRunSceneAt(textIn, file, a, opts);
  } finally {
    setRepExecutorFactory(() => cliRepExecutor(), CLI_BUDGET_PARALLEL); // U3-П12 (Б-845): пул CLI или прежний syncExecutor
  }
}

/**
 * Б-181: исполнитель основного прогона с журналом визитов (только учёт). Журнал больше предела движка — этот повтор
 * без журнала (раздел тогда прогонит повторы сам и откажет, как было), прогон не падает.
 */
const loggingExecutor: RepExecutor = {
  parallel: syncExecutor.parallel,
  async run(cfg, run) {
    try {
      return await syncExecutor.run(cfg, run.telemetry === undefined ? run : { ...run, telemetry: { ...run.telemetry, eventLog: true } });
    } catch {
      return syncExecutor.run(cfg, run);
    }
  },
};

async function opsRunSceneAt(
  textIn: string,
  file: string,
  a: OpsRunArgs,
  opts: { lintGate?: boolean; firstReplication?: number; departmentsLog?: boolean },
): Promise<{ code: 0 | 1 | 2; doc: OpsRunDoc }> {
  let text = textIn;
  const want = {
    seed: a.seed ?? SANDBOX_DEFAULTS.seed,
    replications: a.replications ?? SANDBOX_DEFAULTS.replications,
    warmup: a.warmup ?? SANDBOX_DEFAULTS.warmup,
    horizon: a.horizon ?? SANDBOX_DEFAULTS.horizon,
  };
  const meta: Record<string, unknown> = { tool: 'ops run', engine: ENGINE_VERSION, file: basename(file), ...want };
  /*
   * Ревью У1 (MED): бюджет событий в UI — «на волну воркеров»: 2 млн × min(пул, R),
   * пул = min(8, ядер − 1) (main.tsx). Без этого CLI отказывал сетям, которые кнопка ▶
   * на ЭТОЙ ЖЕ машине прогоняет. Множитель — тот же расчёт; реплики идут по одной
   * (syncExecutor): числа от исполнителя не зависят (своя ГСЧ на реплику).
   */
  const pool = CLI_BUDGET_PARALLEL;
  /*
   * Б-82: добор перепроверки — повторы с номера `firstReplication` (R повторов прогона = номера first…first+R−1).
   * Номер повтора задаёт его поток ГСЧ, поэтому повтор k здесь — тот же, что повтор k пачки с нуля.
   */
  const first = opts.firstReplication ?? 0;
  // U3-П12 (Б-845): исполнитель — пул CLI (`--workers`) или прежний syncExecutor; номер повтора задаёт сид — числа те же
  const baseExec = cliRepExecutor();
  setRepExecutorFactory(() => (first > 0 ? { parallel: baseExec.parallel, run: (cfg, run) => baseExec.run(cfg, { ...run, replication: (run.replication ?? 0) + first }) } : baseExec), pool);
  meta['budgetParallel'] = pool;
  const st0 = useSandboxStore.getState();
  // прошлый челлендж в этом процессе подменил бы источник импортированной сети
  if (st0.challenge !== null) st0.exitChallenge();

  // ревью 8a9e9b3 (MED-6): пакет 1.0 — тот же вход, что у validate («validate ok, run — файл другого вида» было)
  let kind: unknown;
  try { kind = (JSON.parse(text) as { kind?: unknown } | null)?.kind; } catch { kind = undefined; }
  if (kind === PACKAGE_KIND) {
    const pkg = JSON.parse(text) as ModelPackage;
    const shape = lintPackage(pkg).issues.filter((i) => i.code === 'L000_SHAPE' || i.code === 'L018_BLOCK_UNKNOWN' || i.code === 'L019_BLOCK_BROKEN' || i.code === 'L020_BLOCK_ID_CLASH');
    if (shape.length > 0) return { code: 1, doc: { status: 'rejected', meta, errors: shape.map((i) => `${i.code} ${i.path}: ${i.text}`), issues: shape } };
    const back = unmigrate(pkg);
    text = exportSandbox(back.net, back.positions, back.people);
    meta['input'] = 'package';
  }

  const netBefore = useSandboxStore.getState().net;
  useSandboxStore.getState().importJson(text);
  const afterImport = useSandboxStore.getState();
  // ревью У1: отказ узнаём не только по «⛔» — ранний выход импорта с другим текстом
  // (отмена замены, блокировка диагноза) оставил бы ПРЕЖНЮЮ сеть, и CLI прогнал бы её
  if (afterImport.message.startsWith('⛔') || afterImport.net === netBefore) {
    return { code: 1, doc: { status: 'rejected', meta, errors: [afterImport.message] } };
  }
  // предупреждения импорта — в выход списком (что из файла не загружено)
  const { warnings } = importSandbox(text);
  meta['importWarnings'] = warnings;
  meta['netHash'] = hashNetwork(toNetworkCfg(afterImport.net));

  const settingsError = applyRunSettings(want, a.replications !== undefined);
  if (settingsError !== null) return { code: 2, doc: { status: 'args', meta, errors: [settingsError] } };

  const errors = useSandboxStore.getState().issues.filter((i) => i.severity === 'error').map((i) => i.text);
  if (errors.length > 0) return { code: 1, doc: { status: 'rejected', meta, errors } };
  // П1.4: линтер контракта — перегруз (ρ ≥ 1) больше не «ok» (аудит 16.11: λ=9 при ρ=1,8 уходило числом p50).
  // Только при `lintGate` (команда run); там, где ρ ненадёжна, линтер даёт L014 и не блокирует (ревью 8a9e9b3)
  const lint = opts.lintGate === true
    ? lintPackage(migrate(
      { kind: SANDBOX_EXPORT_KIND, version: SANDBOX_EXPORT_VERSION, net: useSandboxStore.getState().net, positions: {} },
      { packageId: basename(file), createdAt: '1970-01-01T00:00:00Z' },
    ))
    : { issues: [] as LintIssue[] };
  const blocking = lint.issues.filter((i) => i.level === 'error' && RUN_BLOCKING.has(i.code));
  const lintWarnings = collapseNoSource(lint.issues.filter((i) => i.level === 'warn'));
  if (blocking.length > 0) {
    return { code: 1, doc: { status: 'rejected', meta, errors: blocking.map((i) => `${i.code}: ${i.text}`), issues: blocking, warnings: lintWarnings } };
  }

  // Б-181: журнал визитов в основном прогоне — только модели с отделами, только повторы с нуля (их и гоняет раздел)
  const logNet = opts.departmentsLog === true && first === 0 && hasDepartments(useSandboxStore.getState().net) ? useSandboxStore.getState().net : null;
  if (logNet === null) await useSandboxStore.getState().run();
  else {
    setRepExecutorFactory(() => loggingExecutor, pool);
    try { await useSandboxStore.getState().run(); } finally { setRepExecutorFactory(() => cliRepExecutor(), pool); } // U3-П12
  }
  const done = useSandboxStore.getState();
  if (done.result === null) return { code: 1, doc: { status: 'rejected', meta, errors: [done.message] } };
  if (logNet !== null) {
    // журналы — из итогов повторов в отдельную память (итоги повторов — прежнего вида, `--full` бит-в-бит)
    const logs: RepLogs[] = done.result.reps.map((r) => {
      const l: RepLogs = r.eventLog !== undefined ? { eventLog: r.eventLog, ...(r.eventLogOpen !== undefined ? { eventLogOpen: r.eventLogOpen } : {}) } : {};
      delete r.eventLog;
      delete r.eventLogOpen;
      return l;
    });
    primeDepartmentsRun(logNet, want, done.result.reps, logs);
  }
  meta['sloThreshold'] = done.sloThreshold;
  // калькулятор 12.11: в шапке — фактически посчитанные повторы (без --R прогон добирает точность)
  meta['replications'] = done.result.replications;
  const baseResult = done.result;
  const dead = deadlockIssue(baseResult.reps);
  const runWarnings: Array<LintIssue | OpsIssue> = dead !== undefined ? [...lintWarnings, dead] : lintWarnings;
  // приход по записи: свёртка из СЫРЫХ реплик до того, как `reps` срежется как тяжёлое
  const appointment = latenessAcrossReps(baseResult.reps);
  const result: NonNullable<OpsRunDoc['result']> = { ...baseResult, ...(appointment !== undefined ? { appointment } : {}) };
  if (!a.full) for (const k of HEAVY) delete (result as Record<string, unknown>)[k];
  if (a.sweep !== true) return { code: 0, doc: { status: 'ok', meta, result, ...(runWarnings.length > 0 ? { warnings: runWarnings } : {}) } };

  /*
   * У2: перебор по вилкам. Тот же путь, что базовый прогон (импорт → тот же сид/R/окно → run),
   * только одно число на краю вилки. Общие случайные числа (тот же сид) — разница от
   * допущения, а не от шума.
   */
  const baseNet = done.net;
  const baseBottleneck = baseResult.agreement.bySeries ?? null;
  const rows: SweepRow[] = [];
  const runAt = async (net: typeof baseNet): Promise<{ leadP95: number; bottleneck: string | null } | string> => {
    useSandboxStore.getState().importJson(exportSandbox(net, done.positions));
    if (useSandboxStore.getState().message.startsWith('⛔')) return useSandboxStore.getState().message;
    const settings = applyRunSettings(want, a.replications !== undefined);
    if (settings !== null) return settings;
    await useSandboxStore.getState().run();
    const r = useSandboxStore.getState().result;
    return r === null ? useSandboxStore.getState().message : { leadP95: r.leadP95, bottleneck: r.agreement.bySeries ?? null };
  };
  const errs: string[] = [];
  // Б-13: край вилки линтером не проверялся — перегруз на краю отдавал число как обычное; строка помечается, не блокируется
  const lintAt = (net: typeof baseNet): { lint?: string[] } => { const c = edgeLoadErrors(net); return c.length > 0 ? { lint: c } : {}; };
  // Б2: доля перехода с вилкой идёт строкой с тегом, как прочие числа; несдвигаемая (доли по классам) — в sweepErrors
  for (const p of sweepPlan(baseNet, errs)) {
    const lo = await runAt(p.lo.net);
    const hi = await runAt(p.hi.net);
    if (typeof lo === 'string' || typeof hi === 'string') { errs.push(`${p.path}: ${typeof lo === 'string' ? lo : hi as string}`); continue; }
    rows.push({
      path: p.path, tag: tagOf(baseNet, p.path)!, base: p.base,
      lo: { value: p.lo.value, ...lo, ...lintAt(p.lo.net) }, hi: { value: p.hi.value, ...hi, ...lintAt(p.hi.net) },
      swing: Math.abs(hi.leadP95 - lo.leadP95),
      flips: lo.bottleneck !== baseBottleneck || hi.bottleneck !== baseBottleneck,
    });
  }
  // NaN в разбросе (нет данных) — в конец, а не ломать сортировку
  rows.sort((x, y) => (Number.isFinite(y.swing) ? y.swing : -1) - (Number.isFinite(x.swing) ? x.swing : -1));
  // ревью У2: хранилище — снова на базовой сети (иначе в том же процессе осталась бы сеть на краю вилки)
  useSandboxStore.getState().importJson(exportSandbox(baseNet, done.positions));
  meta['sweepBaseBottleneck'] = baseBottleneck;
  if (errs.length > 0) meta['sweepErrors'] = errs;
  return { code: 0, doc: { status: 'ok', meta, result, sweep: rows, ...(runWarnings.length > 0 ? { warnings: runWarnings } : {}) } };
}

/** NaN/±∞ в JSON молча стали бы null — пишем строкой, чтобы «нет данных» не читалось нулём. */
export function toJson(doc: unknown): string {
  return JSON.stringify(doc, (_k, v: unknown) => (typeof v === 'number' && !Number.isFinite(v) ? String(v) : v), 2) + '\n';
}

export function writeAtomic(path: string, text: string): void {
  const tmp = `${path}.tmp-${process.pid}`;
  writeFileSync(tmp, text, 'utf-8');
  try { renameSync(tmp, path); } catch (e) { try { unlinkSync(tmp); } catch { /* уже нет */ } throw e; }
}

/** Б-31: «-» — stdout у ВСЕХ команд (было: файл с именем «-» в текущем каталоге у run/scenes/calibrate/…). */
export function putOut(out: string, text: string, stdout: (s: string) => void): void {
  if (out === '-') stdout(text);
  else writeAtomic(out, text);
}

/** Путь выхода годен: не каталог, родительский каталог существует. null — годен. */
export function outPathError(out: string): string | null {
  try { if (statSync(out).isDirectory()) return `--out указывает на каталог: ${out}`; } catch { /* файла нет — нормально */ }
  try { if (!statSync(dirname(resolve(out))).isDirectory()) return `--out: нет каталога ${dirname(resolve(out))}`; } catch {
    return `--out: нет каталога ${dirname(resolve(out))}`;
  }
  return null;
}

/** «не читается» — в конверте имя файла и код ОС, без абсолютного пути (как у команд агента) */
export function readIssue(file: string, e: unknown): OpsIssue {
  const why = (e as { code?: unknown }).code;
  return issue('E_READ', `файл «${basename(file)}» не читается${typeof why === 'string' ? ` (${why})` : ''}`);
}

/**
 * Б-12: конверт старой команды → --out (файл или stdout). Код выхода = `doc.code`; 3 — не записан.
 * Б-335: `headline` — собственный итог команды (backtest: «похоже / не похоже»); печатается ПЕРВОЙ строкой журнала,
 * перед общей строкой «ops: … — ok». stdout (конверт) не меняется.
 */
export function emitEnvelope(doc: OpsDoc, out: string, log: (s: string) => void, stdout: (s: string) => void, headline?: string): number {
  try { putOut(out, toJson(doc), stdout); } catch (e) { log(`ops: результат не записан в ${out}: ${e instanceof Error ? e.message : String(e)}`); return 3; }
  if (headline !== undefined) log(headline);
  log(`ops: ${doc.meta.tool} — ${doc.status}${doc.errors.length > 0 ? `: ${doc.errors.map((x) => `${x.code} ${x.text}`).join(' | ')}` : ''}`);
  return doc.code;
}

/**
 * Б-12: команда, у которой --out — ФАЙЛ-артефакт (сеть: discover, log, variant). Артефакт пишется в --out, конверт — в
 * stdout; при `--out -` артефакт едет внутри конверта (`result.net`), stdout один.
 */
export function emitArtifactEnvelope(
  doc: OpsDoc<Record<string, unknown>>, artifact: string | undefined, out: string, log: (s: string) => void, stdout: (s: string) => void,
): number {
  if (artifact !== undefined) {
    if (out === '-') doc.result = { ...(doc.result ?? {}), net: JSON.parse(artifact) as unknown };
    else {
      try { writeAtomic(out, artifact); } catch (e) { log(`ops: результат не записан в ${out}: ${e instanceof Error ? e.message : String(e)}`); return 3; }
      if (doc.result !== undefined) doc.result = { ...doc.result, out: basename(out) };
    }
  }
  return emitEnvelope(doc, '-', log, stdout);
}

/** Б-12: документ `ops run` → конверт. Отказы — та же свёртка, что у команд агента (`fromRunRefusal`). */
export function runEnvelope(code: 0 | 1 | 2, doc: OpsRunDoc): OpsDoc {
  if (code !== 0 || doc.result === undefined) return fromRunRefusal('run', { code, doc });
  return envelope('ok', opsMeta('run', { ...doc.meta, tool: 'ops run' }), [], (doc.warnings ?? []) as OpsIssue[], { ...doc.result, ...(doc.sweep !== undefined ? { sweep: doc.sweep } : {}) });
}

/* ── П1.4: ops validate ─────────────────────────────────────────────────── */

export interface ValidateDoc {
  status: 'ok' | 'invalid';
  /** Б-12: код выхода в самом документе — как у конверта остальных команд */
  code: 0 | 1;
  meta: { tool: 'ops validate'; engine: string; contract: string; file: string; input: 'package' | 'sandbox-net-0.x' | 'unknown' };
  errors: LintIssue[];
  warnings: LintIssue[];
  /** Б-12: у `ok` — что проверено (конверт: `ok` всегда с result) */
  result?: { input: 'package' | 'sandbox-net-0.x' | 'unknown' };
}

/** Проверка без прогона: пакет 1.0 — как есть; файл конструктора 0.x — через миграцию. Чистая: текст → документ. */
export function opsValidate(text: string, file: string): { code: 0 | 1; doc: ValidateDoc } {
  const meta: ValidateDoc['meta'] = { tool: 'ops validate', engine: ENGINE_VERSION, contract: CONTRACT_VERSION, file: basename(file), input: 'unknown' };
  const shapeFail = (why: string): { code: 1; doc: ValidateDoc } => ({
    code: 1,
    doc: { status: 'invalid', code: 1, meta, errors: [{ code: 'L000_SHAPE', level: 'error', path: '/', text: why, hint: 'нужен JSON: пакет модели (contract/package.schema.json) или файл конструктора 0.x' }], warnings: [] },
  });
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { return shapeFail('это не JSON (синтаксическая ошибка разбора)'); }
  const kind = raw !== null && typeof raw === 'object' ? (raw as { kind?: unknown }).kind : undefined;
  let pkg: unknown = raw;
  const dropped: LintIssue[] = [];
  if (kind === SANDBOX_EXPORT_KIND) {
    meta.input = 'sandbox-net-0.x';
    let imp: ReturnType<typeof importSandbox>;
    try { imp = importSandbox(text); } catch (e) { return shapeFail(`файл конструктора не загружен: ${e instanceof Error ? e.message : String(e)}`); }
    // Б-24: рычаг, который импорт 0.x отбросил (нет id / цены / правок), — не молча: в пакет он уже не попадёт
    for (const w of imp.warnings) {
      const m = /^net\.levers(?:\[(\d+)\])?/.exec(w);
      if (m !== null) dropped.push({ code: 'L022_LEVER_BROKEN', level: 'error', path: `/model/levers${m[1] !== undefined ? `/${m[1]}` : ''}`, text: w, hint: lintHint('L022_LEVER_BROKEN') });
    }
    pkg = migrate(
      { kind: SANDBOX_EXPORT_KIND, version: SANDBOX_EXPORT_VERSION, net: imp.net, positions: imp.positions, ...(Object.keys(imp.people).length > 0 ? { people: imp.people } : {}) },
      { packageId: basename(file), createdAt: '1970-01-01T00:00:00Z' },
    );
  } else if (kind === PACKAGE_KIND) {
    meta.input = 'package';
  }
  const r = lintPackage(pkg as ModelPackage);
  const errors = [...dropped, ...r.issues.filter((i) => i.level === 'error')];
  const bad = errors.length > 0;
  const warnings = r.issues.filter((i) => i.level === 'warn');
  return { code: bad ? 1 : 0, doc: bad ? { status: 'invalid', code: 1, meta, errors, warnings } : { status: 'ok', code: 0, meta, errors, warnings, result: { input: meta.input } } };
}

async function opsValidateMain(a: OpsRunArgs, log: (s: string) => void, stdout: (s: string) => void): Promise<number> {
  let text: string;
  try { text = readFileSync(a.net, 'utf-8'); } catch (e) {
    // Б-12: «не читается» — конверт `error` с кодом 2 (было: только строка в stderr и код 1, как у «невалидно»)
    log(`ops: файл не читается: ${e instanceof Error ? e.message : String(e)}`);
    return emitEnvelope(envelope('error', opsMeta('validate', { file: basename(a.net) }), [readIssue(a.net, e)]), a.out, log, stdout);
  }
  const { code, doc } = opsValidate(text, a.net);
  try { putOut(a.out, toJson(doc), stdout); } catch (e) { log(`ops: отчёт не записан в ${a.out}: ${e instanceof Error ? e.message : String(e)}`); return 3; }
  log(`ops: validate ${doc.meta.file} — ${doc.status}: ошибок ${doc.errors.length}, предупреждений ${doc.warnings.length}`);
  return code;
}

/** Точка входа: argv без `node` и имени скрипта. Возвращает код выхода. */
export async function opsMain(
  argv: readonly string[],
  log: (s: string) => void = (s) => process.stderr.write(s + '\n'),
  stdout: (s: string) => void = (s) => process.stdout.write(s),
  /** U3-П12 (Б-845): потоков пула повторов без флага и `OPS_WORKERS` (точка входа CLI — auto; тесты — 1, как было) */
  mainOpts: { defaultWorkers?: number | 'auto'; pooled?: boolean } = {},
): Promise<number> {
  // U3-П12 (Б-845): --workers n|auto / OPS_WORKERS — пул повторов на весь вызов; числа от числа потоков не зависят
  if (mainOpts.pooled !== true) {
    const { takeWorkers } = await import('./ops-workers.js');
    const wk = takeWorkers(argv, process.env['OPS_WORKERS'], mainOpts.defaultWorkers ?? 1);
    if (typeof wk === 'string') { log(`ops: ${wk}`); return 2; }
    argv = wk.argv;
    if (wk.n > 1) {
      const { useSimPool } = await import('./sim-pool.js');
      // потоки поднимаются при первом задании (`--help`, validate — без пула); в лог — когда поднялись
      const pool = await useSimPool(wk.n, { onStart: (n, engine) => log(`ops: повторы — ${n} потоков (--workers ${wk.spec}, движок ${engine === 'bundle' ? 'собран' : 'tsx'}; числа те же, что подряд)`) });
      try { return await opsMain(argv, log, stdout, { pooled: true }); } finally {
        // поток упал (память) — его повторы досчитаны здесь же, числа те же; сказать, почему было медленнее
        if (pool !== null && pool.fallbacks > 0) log(`ops: ${pool.fallbacks} повтор(ов) досчитано в главном потоке — поток пула упал (нехватка памяти?); числа те же`);
        await useSimPool(1);
      }
    }
  }
  // П1.4: справка и версия — для агента, без файла и без «первым словом ожидалась команда»
  if (argv.length === 1 && (argv[0] === '--help' || argv[0] === '-h' || argv[0] === 'help')) { stdout(OPS_USAGE + '\n'); return 0; }
  if (argv.length === 1 && argv[0] === '--version') { stdout(JSON.stringify({ engine: ENGINE_VERSION, contract: CONTRACT_VERSION }) + '\n'); return 0; }
  // П1.5: отдельные имена — алиасы (`sweep` = run --sweep, `check-history` = backtest), логика одна
  // ревью П1.5 (LOW): `ops sweep --help` — справка; `--sweep` у алиаса не дублируется
  if (argv.length === 2 && (argv[1] === '--help' || argv[1] === '-h')) { stdout(OPS_USAGE + '\n'); return 0; }
  // П7 (часть Б): модули воронки и людей — свой разбор аргументов в ops-funnel.ts
  if (argv[0] === 'funnel' || argv[0] === 'staff-dynamics') return (await import('./ops-funnel.js')).opsModulesMain(argv, log, stdout);
  // М6/М7/п.8 (сквозная private reference case 24.11): 0.x → пакет 1.0 с единицей, валютой, метками .meta.json, черновиком отделов
  if (argv[0] === 'migrate') return (await import('./ops-migrate.js')).opsMigrateMain(argv, log, stdout);
  // Б-495: журнал бота «Смена» → времена шагов; прогноз вперёд с проверкой по журналу — свой разбор аргументов
  if (argv[0] === 'calibrate-journal') return (await import('./ops-calibrate-journal.js')).opsCalibrateJournalMain(argv, log, stdout);
  if (argv[0] === 'forecast') return (await import('./ops-forecast.js')).opsForecastMain(argv, log, stdout);
  // U2-П5: сырая выгрузка клиента → общий журнал событий — свой разбор аргументов
  if (argv[0] === 'import') return (await import('./ops-import.js')).opsImportMain(argv, log, stdout); // U2-П5
  if (argv[0] === 'draft') return (await import('./ops-draft.js')).opsDraftMain(argv, log, stdout); // U3-П5: сырой файл → черновик одной командой
  if (argv[0] === 'priors') return (await import('./ops-priors.js')).opsPriorsMain(argv, log, stdout); // U3-P9: отраслевые приоры
  if (argv[0] === 'twin') return (await import('./ops-twin.js')).opsTwinMain(argv, log, stdout); // U3-П8: живой двойник
  // U3-П6: вопросы для поля и импорт ответов — свой разбор аргументов (ops-field.ts)
  if (argv[0] === 'field-questions' || argv[0] === 'field-answers') return (await import('./ops-field.js')).opsFieldMain(argv, log, stdout); // U3-П6
  // Б-51/Б-507 (Б-623): форма времени работы из ops discover --fit-out → в схему — свой разбор аргументов
  if (argv[0] === 'apply-fit') return (await import('./ops-apply-fit.js')).opsApplyFitMain(argv, log, stdout);
  // U2-P6: страница собственника — ops report … --onepager (свой разбор аргументов, logic/owner-page.ts)
  if (argv[0] === 'report' && argv.includes('--onepager')) return (await import('./ops-onepager.js')).opsOnePagerMain(argv, log, stdout);
  // U2-P3: «поставить ИИ-агента на шаг X» — вариант против базы, вердикт и допущения агента (ops-agent-step.ts)
  if (argv[0] === 'agent-step') return (await import('./ops-agent-step.js')).opsAgentStepMain(argv, log, stdout);
  // U3-P3: риски на узле и цена хаоса — свой разбор аргументов (ops-risks.ts)
  if (argv[0] === 'risks') return (await import('./ops-risks.js')).opsRisksMain(argv, log, stdout); // U3-P3
  // U2-П2 (Б-505): вариант «обучить/заменить медленного» на шаге пула (или рычаг с ценой) — для ops compare
  if (argv[0] === 'slow') return (await import('./ops-slow.js')).opsSlowMain(argv, log, stdout);
  // U3-П4: слои денег движком — обход (отслеживать vs запретить), ABC классов и маршрутов, цикл денег
  if (argv[0] === 'money') return (await import('./ops-money.js')).opsMoneyMain(argv, log, stdout); // U3-П4
  // U3-П10 (этап 13): разговорный вход — реплика владельца → команды ops (белый список) → подтверждение → пересказ
  if (argv[0] === 'ask') return (await import('./ops-ask.js')).opsAskMain(argv, log, stdout); // U3-П10
  // U3-П11 (этап 14): лаборатория для клиента — сетка ручек → статическая страница (ops-lab.ts, logic/lab.ts)
  if (argv[0] === 'lab') return (await import('./ops-lab.js')).opsLabMain(argv, log, stdout); // U3-П11
  // U3-П7 (этап 10): поиск вариантов по рычагам с гейтом рекомендаций — свой разбор аргументов (ops-search.ts)
  if (argv[0] === 'search') return (await import('./ops-search.js')).opsSearchMain(argv, log, stdout);
  if (argv[0] === 'sweep') argv = ['run', ...argv.slice(1).filter((x) => x !== '--sweep'), '--sweep'];
  else if (argv[0] === 'check-history') argv = ['backtest', ...argv.slice(1)];
  // П7: модули «Запасы» и «Проекты» — свой разбор аргументов и вход (не сеть), конверт тот же
  if (argv[0] === 'inventory' || argv[0] === 'project') {
    const { opsModulesMain } = await import('./ops-modules.js');
    return opsModulesMain(argv, log, stdout);
  }
  /**
   * ревью П1.5 (MED): ошибка аргументов у команд агента — тот же конверт (файл или stdout), а не старый «args» молча.
   * Б-12 / Б-263: у validate и у старых команд — тоже (прежнего вида больше нет); `meta.tool` — команда, а не «ops run».
   */
  const agentArgsError = (cmd: string, out: string | undefined, error: string): number => {
    const meta = (ALL_CMDS as readonly string[]).includes(cmd) ? opsMeta(cmd) : { ...opsMeta('run'), tool: 'ops' };
    const json = toJson(envelope('error', meta, [issue('E_ARGS', error)]));
    if (out === undefined || out === '-') stdout(json);
    else { try { writeAtomic(out, json); } catch { /* некуда — код 2 всё равно */ } }
    return 2;
  };
  const p = parseOpsArgs(argv);
  if (!p.ok) {
    log(`ops: ${p.error}\n${OPS_USAGE}`);
    return agentArgsError(argv[0] ?? 'run', p.out, p.error);
  }
  // выход некуда записать — сказать ДО прогона, а не после минуты счёта
  const outErr = p.args.out === '-' ? null : outPathError(p.args.out);
  if (outErr !== null) {
    log(`ops: ${outErr}\n${OPS_USAGE}`);
    return agentArgsError(p.args.cmd ?? 'run', '-', outErr);
  }
  if (p.args.cmd === 'validate') return opsValidateMain(p.args, log, stdout);
  if (p.args.cmd === 'explain' || p.args.cmd === 'compare' || p.args.cmd === 'diff' || p.args.cmd === 'report' || p.args.cmd === 'readiness' || p.args.cmd === 'directions' || p.args.cmd === 'visits') {
    const { opsMoreMain } = await import('./ops-more-main.js');
    return opsMoreMain(p.args, log, stdout);
  }
  if (p.args.cmd === 'scenes') return opsScenesMain(p.args, log, stdout);
  if (p.args.cmd === 'log') return opsLogMain(p.args, log, stdout);
  if (p.args.cmd === 'calibrate') return opsCalibrateMain(p.args, log, stdout);
  if (p.args.cmd === 'optimize') return opsOptimizeMain(p.args, log, stdout);
  if (p.args.cmd === 'variant') return opsVariantMain(p.args, log, stdout);
  if (p.args.cmd === 'backtest') return opsBacktestMain(p.args, log, stdout);
  if (p.args.cmd === 'discover') return opsDiscoverMain(p.args, log, stdout);
  let text: string;
  try { text = readFileSync(p.args.net, 'utf-8'); } catch (e) {
    log(`ops: файл сети не читается: ${e instanceof Error ? e.message : String(e)}`);
    return emitEnvelope(envelope('error', opsMeta('run', { file: basename(p.args.net) }), [readIssue(p.args.net, e)]), p.args.out, log, stdout);
  }
  const { code, doc } = await opsRunScene(text, p.args.net, p.args, { lintGate: true });
  const outDoc = runEnvelope(code, doc);
  try { putOut(p.args.out, toJson(outDoc), stdout); } catch (e) {
    log(`ops: результат не записан в ${p.args.out}: ${e instanceof Error ? e.message : String(e)}`);
    return 3;
  }
  if (code === 0) {
    const r = doc.result!;
    log(`ops: ${doc.meta['file']} · R=${doc.meta['replications']} seed=${doc.meta['seed']} · p50=${r.leadP50} p95=${r.leadP95} → ${p.args.out}`);
    for (const w of doc.warnings ?? []) if (w.code === 'E_DEADLOCK') log(`ops: ⛔ ${w.text}`);
    // У12: деньги на находках — самые дорогие сверху; итог и ДИ — по репликациям
    if (r.money !== undefined) {
      const cur = r.money.currency !== '' ? ` ${r.money.currency}` : '';
      const fmt = (x: number) => Math.round(x).toLocaleString('ru-RU');
      const CAUSE: Record<string, string> = { offShift: 'нет в смене', busy: 'все заняты', blocked: 'заблокировано', other: 'прочее', asset: 'ждут место/прибор' };
      const ci = (lo: number, hi: number) => (Number.isFinite(lo) && Number.isFinite(hi) ? `[${fmt(lo)}; ${fmt(hi)}]` : '[разброс неизвестен: нужно R ≥ 2]');
      log(`ops: деньги на находках — итого ≈ ${fmt(r.money.total.perWeek)}${cur}/нед ${ci(r.money.total.lo, r.money.total.hi)}`);
      for (const l of r.money.lines.slice(0, 5)) {
        const what = l.kind === 'wait' ? `очередь «${l.subject}»` : l.kind === 'tag' ? `пропуск «${l.subject}»` : l.subject;
        const causes = l.byCause !== undefined ? ` (из них ${Object.entries(l.byCause).sort((x, y) => (y[1] ?? 0) - (x[1] ?? 0)).map(([k, v]) => `${CAUSE[k] ?? k} ${fmt(v ?? 0)}`).join(', ')})` : '';
        log(`ops:   ${what}: ${fmt(l.perWeek)}${cur}/нед ${ci(l.lo, l.hi)}${causes}`);
      }
      for (const n of r.money.notes) log(`ops:   ⚠ ${n}`);
      // Б-2: потери — та же формула и цены, что у экрана денег и отчёта (losses.ts)
      const L = r.money.losses;
      if (L !== undefined) {
        const lostPart = L.lost !== null ? `потерянные ${fmt(L.lost)}${cur} (за окно потеряно ${fmt(L.lostCount)} заявок)` : `потерянные — цены потери нет (за окно потеряно ${fmt(L.lostCount)} заявок)`;
        log(`ops: потери ≈ ${fmt(L.total)}${cur}/нед = ожидание в очередях ${fmt(L.wait)}${cur} + ${lostPart}`);
      }
    }
  } else {
    log(`ops: ${doc.status}: ${(doc.errors ?? []).join(' | ')}`);
  }
  return outDoc.code;
}
/* ── У4: сцены по шаблону ─────────────────────────────────────────────── */

export interface SceneRow {
  name: string;
  coords: Record<string, string>;
  status: 'ok' | 'rejected' | 'args';
  leadP50?: number;
  leadP95?: number;
  throughput?: number;
  bottleneck?: string | null;
  /** главная причина ожидания у узкого места (У3) */
  bottleneckWait?: string | null;
  errors?: string[];
  /**
   * Б-242 (ревью слияния 23.11, LOW): тупик прогона сцены (`E_DEADLOCK`, как у `ops run`) — раньше строка сцены его
   * теряла, и стоящая сеть читалась как «поток мал». Поле есть только при тупике (без него строки прежние до бита).
   */
  warnings?: OpsIssue[];
}

/** Прогон набора сцен: каждая — тем же путём, что `ops run` (тот же сид/R/окно). */
export async function opsScenesRun(setText: string, templateText: string, a: OpsRunArgs): Promise<{ code: 0 | 1; rows: SceneRow[]; error?: string }> {
  let scenes;
  try {
    const { net } = importSandbox(templateText);
    scenes = expandScenes(net, parseSceneSet(setText));
  } catch (e) {
    return { code: 1, rows: [], error: e instanceof Error ? e.message : String(e) };
  }
  const rows: SceneRow[] = [];
  for (const sc of scenes) {
    const { doc } = await opsRunScene(exportSandbox(sc.net), sc.name, { ...a, full: false });
    if (doc.status !== 'ok') { rows.push({ name: sc.name, coords: sc.coords, status: doc.status, errors: doc.errors ?? [] }); continue; }
    const r = doc.result!;
    const bn = r.agreement?.bySeries ?? null;
    const bst = bn === null ? undefined : r.perStation?.find((x) => x.id === bn);
    const why = bst === undefined ? null : mainWaitCause(bst);
    const dead = (doc.warnings ?? []).filter((w): w is OpsIssue => w.code === 'E_DEADLOCK');
    rows.push({ name: sc.name, coords: sc.coords, status: 'ok', leadP50: r.leadP50!, leadP95: r.leadP95!, throughput: r.throughput!, bottleneck: bn, bottleneckWait: why === null ? null : why.value,
      ...(dead.length > 0 ? { warnings: dead } : {}) });
  }
  return { code: rows.every((x) => x.status === 'ok') ? 0 : 1, rows };
}

/** П5.4: файл подбора формы (`ops discover --fit-out`) */
export interface FitsDoc { meta: Record<string, unknown>; steps: StepFitRow[]; /** Б-52: ровность прихода (часы суток / дни недели / типы по часам) */ arrival: ArrivalTest[]; /** U3-П5 (Б-721): присутствие людей журнала по часам недели (ступени в часах) — для apply-fit --to-pool */ presence?: PresenceResult[] }

/* ── П5.1: отложенная выборка — строки отчёта ───────────────────────── */

/** Что взято для чисел схемы (log / discover). */
export function trainLine(sp: LogSplit, iso: boolean, originSec: number): string {
  return `числа — по ОБУЧАЮЩЕЙ части журнала: ${sp.trainCases} заявок, поступивших до ${cutLabel(sp, iso, originSec)}; `
    + `последние ${(sp.holdout * 100).toFixed(0)}% окна (${sp.testCases} заявок) отложены для ops backtest --holdout ${sp.holdout}`;
}

/** На чём шла сверка (backtest). */
export function testLine(sp: LogSplit, iso: boolean, originSec: number): string {
  return `сверка — только по ОТЛОЖЕННОЙ части журнала: ${sp.testCases} заявок, поступивших с ${cutLabel(sp, iso, originSec)} (последние ${(sp.holdout * 100).toFixed(0)}% окна); `
    + `${sp.trainCases} ранних заявок не сверяются — по ним строилась схема${sp.straddling > 0 ? `; ${sp.straddling} из них ещё в работе после среза (заняты, но в сверке не видны)` : ''}`;
}

/* ── П2: черновик схемы из журнала ───────────────────────────────────── */

/** U3-П5 (Б-781): визиты с восстановленными временами (колонка «восстановлено»), всего и по шагам */
export interface RestoredCount { n: number; of: number; bySteps: Record<string, { n: number; of: number; fields: string[] }> }

export function restoredCount(records: readonly LogRecord[]): RestoredCount | undefined {
  const by: RestoredCount['bySteps'] = {};
  let n = 0;
  for (const r of records) {
    const b = (by[r.node] ??= { n: 0, of: 0, fields: [] });
    b.of++;
    const f = r.restored !== undefined ? parseRestored(r.restored).fields : [];
    if (f.length === 0) continue;
    n++; b.n++;
    for (const x of f) if (!b.fields.includes(x)) b.fields.push(x);
  }
  if (n === 0) return undefined;
  for (const k of Object.keys(by)) if (by[k]!.n === 0) delete by[k];
  return { n, of: records.length, bySteps: by };
}

const RESTORED_WORD: Record<string, string> = { arrival: 'поступление', start: 'взято', end: 'завершено' };
export function restoredLine(c: RestoredCount): string {
  const steps = Object.entries(c.bySteps).map(([k, v]) => `«${k}» ${v.n} из ${v.of} (${v.fields.map((f) => RESTORED_WORD[f] ?? f).join(', ')})`).join('; ');
  return `⚠ ${c.n} из ${c.of} визитов с восстановленными временами (плановые или вписанные задним числом, не замер) — черновик построен в том числе по ним, а калибровка (calibrate-journal) их исключает; по шагам: ${steps}`;
}

/** U3-П5 (Б-721): присутствие людей по следам журнала (как у ops log) — только если в журнале есть исполнитель */
function fitPresence(records: readonly LogRecord[], clock: { unitSec: number; iso: boolean; originSec: number; tzOffsetH: number }): { presence?: PresenceResult[] } {
  if (!records.some((r) => r.resource !== undefined)) return {};
  // ревью: без spread — на сотнях тысяч строк Math.min(...) падает RangeError
  let from = Infinity; let to = -Infinity;
  for (const r of records) { from = Math.min(from, r.arrival); to = Math.max(to, r.arrival, r.start ?? -Infinity, r.end ?? -Infinity); }
  if (!(to - from >= 24 * 3600)) return {};
  return { presence: presenceFromLog(records, { from, to }, clock) };
}

/** Черновик пишется всегда (это материал для правки человеком); ошибки проверки — в отчёте и кодом 1. */
export function opsDiscoverApply(csv: string, a: OpsRunArgs): { code: 0 | 1; netText?: string; report: string[]; fits?: { doc: FitsDoc; svg: string }; restored?: RestoredCount } {
  const report: string[] = [];
  let parsed;
  try { parsed = parseLog(csv, a.unit !== undefined ? { timeUnit: a.unit } : {}); } catch (e) { return { code: 1, report: [`журнал не разобран: ${e instanceof Error ? e.message : String(e)}`] }; }
  if (parsed.records.length === 0) return { code: 1, report: ['в журнале нет ни одной распознанной строки — черновик строить не из чего'] };
  if (parsed.unrecognized.length > 0) report.push(`⚠ не разобрано строк: ${parsed.unrecognized.length} из ${parsed.totalRows}`);
  if (parsed.mapping.unmapped.length > 0) report.push(`⚠ колонки не распознаны и не использованы: ${parsed.mapping.unmapped.map((u) => `«${u.title}»`).join(', ')}`);
  let records = parsed.records;
  let dSplit: LogSplit | undefined; // U3-П5 (Б-50)
  if (a.holdout !== undefined) {
    let sp: LogSplit;
    try { sp = splitLogByTime(parsed.records, a.holdout); } catch (e) { return { code: 1, report: [...report, `⛔ --holdout: ${e instanceof Error ? e.message : String(e)}`] }; }
    report.push(trainLine(sp, parsed.timeMode === 'iso', parsed.originSec));
    records = sp.train;
    dSplit = sp;
  }
  let d: ReturnType<typeof discoverNet>;
  const clock = { unitSec: 3600, iso: parsed.timeMode === 'iso', originSec: parsed.originSec, tzOffsetH: a.tz ?? 0 };
  try {
    d = discoverNet(records, clock);
  } catch (e) { return { code: 1, report: [...report, `⛔ ${e instanceof Error ? e.message : String(e)}`] }; }
  const r = d.report;
  report.push(`журнал${a.holdout !== undefined ? ' (обучающая часть)' : ''}: ${records.length} записей, ${r.cases} заявок; вход — «${r.entries[0]!.node}»`);
  // U3-П5 (Б-781): восстановленные (плановые, вписанные задним числом) времена — не замер; черновик строится и по ним — сказать
  const restored = restoredCount(records);
  if (restored !== undefined) report.push(restoredLine(restored));
  for (const s of r.steps) report.push(`шаг «${s.id}»: ${s.visits} визитов, работа ${Number.isFinite(s.serviceMean) ? s.serviceMean.toFixed(2) : '—'} ч (cv ${s.serviceCv.toFixed(2)}), одновременно до ${s.servers}`);
  for (const e of r.edges) report.push(`связь ${e.from} → ${e.to}: ${(e.share * 100).toFixed(0)}% (${e.n} переходов)`);
  if (r.rare.length > 0) report.push(`⚠ редкие переходы не в схеме: ${r.rare.slice(0, 6).map((e) => `${e.from}→${e.to} ×${e.n}`).join(', ')}${r.rare.length > 6 ? '…' : ''}`);
  for (const c of r.changes) report.push(`✓ ${c}`);
  for (const w of r.warnings) report.push(`⚠ ${w}`);
  for (const x of r.assumptions) report.push(`допущение: ${x}`);
  for (const e of r.errors) report.push(`⛔ ${e}`);
  if (r.errors.length > 0) report.push('черновик записан, но не проходит проверку схемы — поправьте перечисленное');
  let fits: { doc: FitsDoc; svg: string } | undefined;
  if (a.fitOut !== undefined || a.plot !== undefined) {
    // П5.4: те же записи, что у черновика (с --holdout — только обучающая часть)
    // Б-623: с часами журнала — иначе разбиение «по часам суток» пропускается; ⚠ неоднородности — отдельными строками (предупреждения конверта)
    const sf = stepFits(records, 3600, clock);
    for (const row of sf.rows) report.push(...fitLines(row));
    // Б-52: ровность прихода; черновик discover несёт профиль по часам недели (общий или по типам заявок)
    const arrival = arrivalTests(records, clock);
    const hasProfile = d.net.source.profile !== undefined || hasClassProfile(d.net);
    for (const t of arrival) { const l = arrivalLine(t, hasProfile); if (l !== undefined) report.push(l); }
    report.push('допущение: в черновике среднее и cv времени работы, форма разброса не меняется; перенести подобранную форму в схему — ops apply-fit <черновик.json> --fits <формы.json> --out <модель.json>');
    const part = a.holdout !== undefined ? `обучающая часть журнала (последние ${(a.holdout * 100).toFixed(0)}% отложены)` : 'весь журнал';
    fits = {
      doc: { meta: { tool: 'ops discover --fit-out', engine: ENGINE_VERSION, file: basename(a.net), part, ...(a.holdout !== undefined ? { holdout: a.holdout } : {}), unit: 'ч', criterion: 'AIC; KS α = 0.05 — проверка «не отвергается»' }, steps: sf.rows, arrival, ...fitPresence(records, clock) },
      svg: fitsSvg(sf.fits, `Время работы по шагам: журнал против подобранной формы — ${part}`),
    };
  }
  // U3-П5 (Б-50): срез — в сеть; backtest по ней сверяет только позднюю часть
  if (dSplit !== undefined) d.net.logSplit = splitMark(dSplit, parsed.timeMode === 'iso', parsed.originSec, cutLabel(dSplit, parsed.timeMode === 'iso', parsed.originSec), a.unit);
  return { code: r.errors.length > 0 ? 1 : 0, netText: exportSandbox(d.net), report, ...(fits !== undefined ? { fits } : {}), ...(restored !== undefined ? { restored } : {}) };
}

/**
 * Б-12: отчёт журнала (строки с ⚠ / ⛔ / ✓) → конверт. Код 0 — ok, строки отчёта в `result.report`, ⚠ — предупреждения;
 * код 1 — invalid: ⛔-строки (или весь отчёт, если их нет) — ошибки `code`.
 */
function reportEnvelope(tool: string, meta: Record<string, unknown>, code: 0 | 1, report: string[], errCode: string): OpsDoc<Record<string, unknown>> {
  const m = opsMeta(tool, meta);
  const warns = report.filter((l) => l.startsWith('⚠')).map((l) => warnIssue(errCode, l.replace(/^⚠\s*/, '')));
  if (code === 0) return envelope('ok', m, [], warns, { report });
  const bad = report.filter((l) => l.startsWith('⛔'));
  return envelope('invalid', m, (bad.length > 0 ? bad : report).map((l) => issue(errCode, l.replace(/^⛔\s*/, ''))), warns);
}

async function opsDiscoverMain(a: OpsRunArgs, log: (s: string) => void, stdout: (s: string) => void): Promise<number> {
  const meta = { file: basename(a.net) };
  let csv: string;
  try { csv = readFileSync(a.net, 'utf-8'); } catch (e) {
    log(`ops: журнал не читается: ${e instanceof Error ? e.message : String(e)}`);
    return emitEnvelope(envelope('error', opsMeta('discover', meta), [readIssue(a.net, e)]), '-', log, stdout);
  }
  const r = opsDiscoverApply(csv, a);
  for (const line of r.report) log(`ops: ${line}`);
  const c = emitArtifactEnvelope(reportEnvelope('discover', meta, r.code, r.report, 'E_LOG'), r.netText, a.out, log, stdout);
  if (c !== 0) return c;
  // Б-330: подбор формы (--fit-out / --plot) раньше писался только в прежнем виде (--legacy) — в конверте молча терялся
  try {
    if (r.fits !== undefined && a.fitOut !== undefined) { writeAtomic(a.fitOut, toJson(r.fits.doc as never)); log(`ops: подбор формы → ${a.fitOut}`); }
    if (r.fits !== undefined && a.plot !== undefined) { writeAtomic(a.plot, r.fits.svg); log(`ops: график «журнал против формы» → ${a.plot}`); }
  } catch (e) { log(`ops: подбор формы не записан: ${e instanceof Error ? e.message : String(e)}`); return 3; }
  log(a.holdout !== undefined
    ? `ops: черновик схемы → ${a.out} (проверьте и поправьте; затем ops backtest --holdout ${a.holdout} на том же журнале — сверка на отложенной части)`
    : `ops: черновик схемы → ${a.out} (проверьте и поправьте; черновик построен по ВСЕМУ журналу — сверка на нём же ничего не докажет: ops discover --holdout, затем ops backtest --holdout)`);
  return r.code;
}

/* ── П1: проверка модели на прошлом ─────────────────────────────────── */

/**
 * Окно прогона = длина журнала (в единицах модели, часы): модель смотрит тот же срок, что и прошлое.
 * Явный --horizon у backtest не принимается молча — окно задаёт журнал.
 */
export async function opsBacktestRun(netText: string, csv: string, a: OpsRunArgs): Promise<{ code: 0 | 1; report?: BacktestReport; error?: string; split?: LogSplit & { iso: boolean; originSec: number } }> {
  let imp: ReturnType<typeof importSandbox>;
  try { imp = importSandbox(netText); } catch (e) { return { code: 1, error: `сеть не загружена: ${e instanceof Error ? e.message : String(e)}` }; }
  let parsed;
  try { parsed = parseLog(csv, a.unit !== undefined ? { timeUnit: a.unit } : {}); } catch (e) { return { code: 1, error: `журнал не разобран: ${e instanceof Error ? e.message : String(e)}` }; }
  if (parsed.records.length === 0) return { code: 1, error: 'в журнале нет ни одной распознанной строки — сверять не с чем' };
  let records = parsed.records;
  let sp: LogSplit | undefined;
  if (a.holdout !== undefined) {
    try { sp = splitLogByTime(parsed.records, a.holdout); } catch (e) { return { code: 1, error: `--holdout: ${e instanceof Error ? e.message : String(e)}` }; }
    records = sp.test;
  }
  // U3-П5 (Б-50): срез, записанный в сети, — сверка не по обучающей части
  const guard = guardSplit(imp.net.logSplit, parsed.records, records, { iso: parsed.timeMode === 'iso', originSec: parsed.originSec, ...(a.holdout !== undefined ? { holdout: a.holdout } : {}), ...(a.unit !== undefined ? { unit: a.unit } : {}) });
  if (guard.kind === 'leak' || guard.kind === 'unit') return { code: 1, error: guard.error };
  if (guard.kind === 'net-cut') {
    if (guard.records.length === 0) return { code: 1, error: `в журнале нет заявок не раньше среза, записанного в сети (${imp.net.logSplit!.label}): все они — обучающая часть схемы, сверять не с чем` };
    records = guard.records;
  }
  const guardNote = guard.kind === 'net-cut' || guard.kind === 'ok' || guard.kind === 'mismatch' ? guard.note : undefined;
  const unitSec = 3600;
  const from = Math.min(...records.map((r) => r.arrival));
  const to = Math.max(...records.map((r) => r.end ?? r.arrival));
  // хранилище принимает целый горизонт — окно округляется до целой единицы модели (часа)
  const windowLen = Math.round((to - from) / unitSec);
  if (!((to - from) / unitSec >= 24)) return { code: 1, error: `${sp !== undefined ? 'отложенная часть журнала' : 'журнал'} покрывает ${windowLen.toFixed(2)} ч — для сверки нужен хотя бы день; если время числами — проверьте --unit${sp !== undefined ? ', или увеличьте --holdout' : ''}` };
  const warmup = a.warmup ?? SANDBOX_DEFAULTS.warmup;
  const { code, doc } = await opsRunScene(exportSandbox(imp.net, imp.positions), 'backtest.json', { ...a, full: true, warmup, horizon: warmup + windowLen });
  if (code !== 0 || doc.result?.reps === undefined) return { code: 1, error: `прогон модели отклонён: ${(doc.errors ?? []).join(' | ')}` };
  const report = backtest(imp.net, records, doc.result.reps, { unitSec, windowLen });
  // ревью П1 (MED): журнал в минутах без --unit читался как секунды и тихо проходил порог «≥ суток»
  if (parsed.timeMode === 'number' && a.unit === undefined) report.notes.unshift('числовые метки времени прочитаны как СЕКУНДЫ — если журнал в минутах или часах, укажите --unit');
  if (parsed.unrecognized.length > 0) report.notes.unshift(`в журнале не разобрано строк: ${parsed.unrecognized.length} из ${parsed.totalRows}`);
  if (guardNote !== undefined) report.notes.unshift(guardNote); // U3-П5 (Б-50)
  if (sp !== undefined) {
    const iso = parsed.timeMode === 'iso';
    report.notes.unshift(testLine(sp, iso, parsed.originSec));
    return { code: 0, report, split: { ...sp, iso, originSec: parsed.originSec } };
  }
  return { code: 0, report };
}

async function opsBacktestMain(a: OpsRunArgs, log: (s: string) => void, stdout: (s: string) => void): Promise<number> {
  const meta0 = { tool: 'ops backtest', engine: ENGINE_VERSION, file: basename(a.net), log: basename(a.log!), seed: a.seed ?? SANDBOX_DEFAULTS.seed, replications: a.replications ?? SANDBOX_DEFAULTS.replications };
  let netText: string; let csv: string;
  try { netText = readFileSync(a.net, 'utf-8'); csv = readFileSync(a.log!, 'utf-8'); } catch (e) {
    log(`ops: файл не читается: ${e instanceof Error ? e.message : String(e)}`);
    const path = (e as { path?: unknown }).path;
    return emitEnvelope(envelope('error', opsMeta('backtest', meta0), [readIssue(typeof path === 'string' ? path : a.net, e)]), a.out, log, stdout);
  }
  const r = await opsBacktestRun(netText, csv, a);
  const sp = r.split;
  const meta = {
    ...meta0,
    // П5.1: на какой части журнала сверка — только с --holdout (без флага meta бит-в-бит прежняя)
    ...(sp !== undefined ? { split: { part: 'holdout', holdout: sp.holdout, cut: cutLabel(sp, sp.iso, sp.originSec), trainCases: sp.trainCases, testCases: sp.testCases, testRecords: sp.test.length, straddling: sp.straddling } } : {}),
  };
  // Б-335: итог сверки словами — первой строкой журнала и в `result.summary` (первое поле отчёта)
  const summary = r.report === undefined ? undefined
    : `модель против прошлого${sp !== undefined || r.report.notes.some((n) => n.startsWith('сверка — по срезу, записанному в сети')) /* U3-П5 */ ? ' (отложенная часть журнала)' : ''} — ${r.report.verdict.toUpperCase()}: совпало ${r.report.matched} из ${r.report.total} (допуск ${r.report.tolPct}% или ½ ДИ модели)`;
  // любой отказ backtest — про вход (сеть, журнал, окно, прогон модели): invalid
  const doc = r.report !== undefined
    ? envelope('ok', opsMeta('backtest', meta), [], r.report.notes.map((n) => warnIssue('E_BACKTEST', n)), { summary, ...r.report })
    : envelope('invalid', opsMeta('backtest', meta), [issue('E_BACKTEST', r.error ?? '')]);
  const c = emitEnvelope(doc, a.out, log, stdout, summary === undefined ? undefined : `ops: ${summary}`);
  if (c === 3 || r.report === undefined) return c;
  const rep = r.report;
  const f = (x: number) => (Number.isFinite(x) ? x.toFixed(2) : '—');
  if (sp === undefined && !rep.notes.some((n) => n.startsWith('сверка — по срезу, записанному в сети'))) log('ops: ⚠ сверка на ВСЁМ журнале: если схема построена по этому же журналу (ops log / discover), совпадение ничего не доказывает — постройте по ранней части и сверьте с поздней: --holdout у обеих команд');
  for (const row of rep.rows) log(`ops:   ${row.match ? '✓' : '✗'} ${row.label}: журнал ${f(row.log)} (n=${row.n}), модель ${f(row.model)} [${f(row.lo)}; ${f(row.hi)}] (${row.diffPct >= 0 ? '+' : ''}${Number.isFinite(row.diffPct) ? row.diffPct.toFixed(0) : '—'}%)`);
  for (const n of rep.notes) log(`ops:   ⚠ ${n}`);
  return 0;
}

/* ── Оптимизация рычагов ────────────────────────────────────────────── */

/**
 * Каждый вариант — тот же прогон, что `ops run` и кнопка ▶, на одном сиде (общие случайные числа).
 * Б-12: `invalid` — вход не загружен (форма пакета, файл конструктора); прочий отказ — поиск не смог посчитать.
 */
export async function opsOptimizeRun(text: string, file: string, a: OpsRunArgs): Promise<{ code: 0 | 1; report?: OptReport; card?: LeverCard; error?: string; netText?: string; invalid?: true; units?: { price: string; value: string } }> {
  let imp: ReturnType<typeof importSandbox>;
  const t = packageAsSandboxText(text);
  if ('error' in t) return { code: 1, error: t.error, invalid: true };
  try { imp = importSandbox(t.text); } catch (e) { return { code: 1, error: `сеть не загружена: ${e instanceof Error ? e.message : String(e)}`, invalid: true }; }
  // П4.2: перепроверка зовёт с другим сидом и ровно `replications` повторов (без добора точности);
  // Б-82: с `from` — только повторы from…replications−1 (добор KN не гоняет уже посчитанные)
  const runReps = async (n: SandboxNet, opts?: { seed: number; replications: number; from?: number }): Promise<RunResult[]> => {
    const from = opts?.from ?? 0;
    const { code, doc } = await opsRunScene(exportSandbox(n, imp.positions), file, { ...a, full: true, ...(opts !== undefined ? { seed: opts.seed, replications: opts.replications - from } : {}) }, from > 0 ? { firstReplication: from } : {});
    if (code !== 0 || doc.result?.reps === undefined) throw new Error(`прогон отклонён: ${(doc.errors ?? []).join(' | ')}`);
    return doc.result.reps;
  };
  const windowLen = (a.horizon ?? SANDBOX_DEFAULTS.horizon) - (a.warmup ?? SANDBOX_DEFAULTS.warmup);
  const ctx: OptimizeCtx = {
    seed: a.seed ?? SANDBOX_DEFAULTS.seed,
    ...(a.sloWithin !== undefined && a.sloShare !== undefined ? { slo: { within: a.sloWithin, share: a.sloShare } } : {}),
    // флаг поверх файла: k и R — из флагов, остальное (maxR, уверенность, δ) — из net.optimize.recheck, если есть
    ...(a.recheck !== undefined ? { recheck: { ...imp.net.optimize?.recheck, top: a.recheck, ...(a.recheckR !== undefined ? { R: a.recheckR } : {}) } } : {}),
  };
  try {
    const report = await optimize(imp.net, runReps, windowLen, ctx);
    // П1.6: сеть лучшего набора рычагов — со следом в метках изменённых чисел; П4.2: при перепроверке — ИТОГ после неё
    const pick = report.recheck !== undefined ? report.final : report.best;
    const best = pick !== undefined ? applyLeversMarked(imp.net, pick.levers, 'lever') : undefined;
    // W4b (М5): карточка «что изменить» словами модели (подписи рычагов, валюта) — те же числа перебора
    // Б-413: подписи печати — валюта цены рычага и единица цели, те же, что у карточки (числа те же)
    const cur = imp.net.costs?.currency;
    const units = { price: cur !== undefined && cur !== '' ? ` ${cur}` : '', value: objectiveWords(imp.net, report.objective).unit };
    return { code: 0, report, card: leverCard(imp.net, report, a.minEffect), units, ...(best !== undefined ? { netText: exportSandbox(best, imp.positions) } : {}) };
  } catch (e) {
    return { code: 1, error: e instanceof Error ? e.message : String(e) };
  }
}

async function opsOptimizeMain(a: OpsRunArgs, log: (s: string) => void, stdout: (s: string) => void): Promise<number> {
  const meta = { tool: 'ops optimize', engine: ENGINE_VERSION, file: basename(a.net), seed: a.seed ?? SANDBOX_DEFAULTS.seed, replications: a.replications ?? SANDBOX_DEFAULTS.replications };
  let text: string;
  try { text = readFileSync(a.net, 'utf-8'); } catch (e) {
    log(`ops: файл сети не читается: ${e instanceof Error ? e.message : String(e)}`);
    return emitEnvelope(envelope('error', opsMeta('optimize', meta), [readIssue(a.net, e)]), a.out, log, stdout);
  }
  const r = await opsOptimizeRun(text, a.net, a);
  const doc = r.report !== undefined
    ? envelope('ok', opsMeta('optimize', meta), [], r.report.notes.map((n) => warnIssue('E_OPTIMIZE', n)), { ...r.report, ...(r.card !== undefined ? { card: r.card } : {}) })
    : envelope(r.invalid === true ? 'invalid' : 'refused', opsMeta('optimize', meta), [issue(r.invalid === true ? 'E_MODEL' : 'E_OPTIMIZE', r.error ?? '')]);
  try {
    putOut(a.out, toJson(doc), stdout);
    if (r.netText !== undefined && a.netOut !== undefined) writeAtomic(a.netOut, r.netText);
  } catch (e) {
    log(`ops: результат не записан: ${e instanceof Error ? e.message : String(e)}`);
    return 3;
  }
  if (r.report !== undefined && a.netOut !== undefined && r.netText === undefined) log('ops: ⚠ лучшего набора рычагов нет — сеть в --net-out не записана');
  if (r.report === undefined) { log(`ops: оптимизация отказана: ${r.error ?? ''}`); return 1; }
  const rep = r.report;
  const f = (x: number) => (Number.isFinite(x) ? (Math.abs(x) >= 100 ? Math.round(x).toLocaleString('ru-RU') : x.toFixed(2)) : '—');
  // Б-413: цена рычага — в валюте модели (costs.currency), число цели — с её единицей; числа те же
  const pu = r.units?.price ?? '';
  const vu = r.units !== undefined && r.units.value !== '' ? ` ${r.units.value}` : '';
  log(`ops: цель ${rep.objective}${rep.budget !== undefined ? `, бюджет ${rep.budget}${pu}/нед` : ''} · ${rep.search} · прогонов ${rep.evals}`);
  log(`ops: база: ${f(rep.base.mean)} [${f(rep.base.lo)}; ${f(rep.base.hi)}]${vu}`);
  // Б-86: при перепроверке ★ — у ИТОГА (`final`), лидер первых прогонов назван словами; без перепроверки — как прежде
  const sameLevers = (x: { levers: string[] }, y: { levers: string[] } | undefined): boolean => y !== undefined && x.levers.join('\u0000') === y.levers.join('\u0000');
  const starred = (row: (typeof rep.rows)[number]): boolean => (rep.recheck !== undefined ? sameLevers(row, rep.final) : row === rep.best);
  // итог перепроверки печатается, даже если по первым прогонам он не на Парето (иначе ★ не у кого)
  for (const row of rep.rows.filter((x) => x.pareto || starred(x))) {
    const firstLeader = rep.recheck !== undefined && row === rep.best && !starred(row) ? ' (лидер первых прогонов, не итог)' : '';
    log(`ops: ${starred(row) ? '★' : '·'} ${row.levers.length === 0 ? 'без изменений' : row.levers.join(' + ')} — цена ${f(row.cost)}${pu}/нед → ${f(row.mean)} [${f(row.lo)}; ${f(row.hi)}]${vu} (${row.deltaPct >= 0 ? '+' : ''}${row.deltaPct.toFixed(0)}%)${row.inBudget ? '' : ' (вне бюджета)'}${firstLeader}`);
  }
  if (r.card !== undefined) { log(`ops: ${r.card.title}: ${r.card.verdict}`); }
  for (const c of rep.cut ?? []) log(`ops: ✗ SLO отсёк ${c.levers.length === 0 ? 'без изменений' : c.levers.join(' + ')}: ${c.reason}`);
  if (rep.recheck !== undefined) {
    const rc = rep.recheck;
    log(`ops: перепроверка: ${rc.candidates.length} лучших, сид ${rc.seed}, R ${rc.R0}…${rc.maxR} · ${rc.method}`);
    for (const rd of rc.rounds) log(`ops:   R=${rd.R}: остались ${rd.alive.join(' | ') || '—'}${rd.out.map((o) => `; выбыл ${o.levers.length === 0 ? 'без изменений' : o.levers.join(' + ')} — ${o.reason}`).join('')}`);
    log(`ops: ИТОГ: ${rc.verdict}`);
    log(`ops:   ${rc.guarantee}`);
  }
  for (const n of rep.notes) log(`ops: ⚠ ${n}`);
  return 0;
}

/**
 * П1.6: пакет 1.0 — законный вход и у шагов цепочки (variant / calibrate / optimize), как у run и validate.
 * Не пакет — текст как есть. Пакет с битой формой — ошибка с кодами L000.
 */
export function packageAsSandboxText(text: string): { text: string } | { error: string } {
  let kind: unknown;
  try { kind = (JSON.parse(text) as { kind?: unknown } | null)?.kind; } catch { return { text }; }
  if (kind !== PACKAGE_KIND) return { text };
  const pkg = JSON.parse(text) as ModelPackage;
  const shape = lintPackage(pkg).issues.filter((i) => i.code === 'L000_SHAPE' || i.code === 'L018_BLOCK_UNKNOWN' || i.code === 'L019_BLOCK_BROKEN' || i.code === 'L020_BLOCK_ID_CLASH');
  if (shape.length > 0) return { error: shape.map((i) => `${i.code} ${i.path}: ${i.text}`).join(' | ') };
  const back = unmigrate(pkg);
  return { text: exportSandbox(back.net, back.positions, back.people) };
}

/* ── П1.6: вариант — рычаги из net.levers, след в метках ─────────── */

/** Б-23: в каком виде записан вариант — тем же словом, что `meta.input` у validate */
export type VariantFormat = 'package' | 'sandbox-net-0.x';
export const VARIANT_FORMAT_LABEL: Record<VariantFormat, string> = {
  package: `пакет модели ${CONTRACT_VERSION} (${PACKAGE_KIND})`,
  'sandbox-net-0.x': `файл конструктора 0.x (${SANDBOX_EXPORT_KIND})`,
};

/**
 * Б-23: вариант пакета — снова пакет. Всё, что пакет несёт сверх модели (допущения, вид, манифест, метки нетронутых
 * чисел), — как во входе; модель — с применёнными рычагами; метки ИЗМЕНЁННЫХ чисел — со следом (через `migrate`);
 * единица времени — входа; хэши манифеста пересчитаны.
 */
function variantPackage(inPkg: ModelPackage, net: SandboxNet, positions: Record<string, unknown>, changed: readonly string[]): ModelPackage {
  const m = migrate({ kind: SANDBOX_EXPORT_KIND, version: SANDBOX_EXPORT_VERSION, net, positions: positions as never }, { packageId: inPkg.manifest.packageId, createdAt: inPkg.manifest.createdAt });
  const parameters = { ...inPkg.parameters };
  for (const p of changed) if (m.parameters[p] !== undefined) parameters[p] = m.parameters[p]!;
  const { blockUses: _b, ...rest } = m.model as Record<string, unknown>;
  const model = { ...rest, timeUnit: inPkg.model.timeUnit } as ModelPackage['model'];
  return { ...inPkg, manifest: { ...inPkg.manifest, hashes: { model: fnv(model), parameters: fnv(parameters) } }, model, parameters };
}

/** U2-П7 (Б-822): сеть без рычагов `ids` (пустой список рычагов — без поля, как у модели, где их не задавали). */
export function withoutLevers(net: SandboxNet, ids: readonly string[]): SandboxNet {
  if (net.levers === undefined) return net;
  const { levers, ...rest } = net;
  const kept = levers.filter((l) => !ids.includes(l.id));
  return kept.length > 0 ? { ...rest, levers: kept } : rest;
}

/** Вариант без прогона: рычаги по порядку, у каждого изменённого числа — запись следа. Чистая от ФС. */
export function opsVariantApply(text: string, levers: readonly string[]): { code: 0 | 1; netText?: string; errors: string[]; changed: string[]; hours?: string[]; format?: VariantFormat } {
  let imp: ReturnType<typeof importSandbox>;
  const t = packageAsSandboxText(text);
  if ('error' in t) return { code: 1, errors: [t.error], changed: [] };
  try { imp = importSandbox(t.text); } catch (e) { return { code: 1, errors: [`сеть не загружена: ${e instanceof Error ? e.message : String(e)}`], changed: [] }; }
  let net: SandboxNet;
  try { net = applyLeversMarked(imp.net, levers, 'variant'); } catch (e) { return { code: 1, errors: [e instanceof Error ? e.message : String(e)], changed: [] }; }
  // U2-П7 (Б-822, GAPS склада № 16): вариант — новое «как есть»; применённый рычаг уже сделан и из `levers` убран (иначе
  // найм «n3» в варианте — L022 «человек уже есть» у validate/optimize/report, а scale применился бы второй раз).
  // След — в метках изменённых чисел («рычаг «id», цена …»); оставшиеся рычаги — то, что ещё можно сделать
  net = withoutLevers(net, levers);
  const n0 = imp.net.params ?? {};
  const changed = Object.keys(net.params ?? {}).filter((p) => (net.params![p]!.trail?.length ?? 0) > (n0[p]?.trail?.length ?? 0)).sort();
  // Б2 (сквозная 24.11): рычаг часов меняет расписание людей, а не числа — печатается отдельно
  const hours = staffingChanges(imp.net, net);
  if (t.text !== text) {
    const pkg = variantPackage(JSON.parse(text) as ModelPackage, net, imp.positions, changed);
    return { code: 0, netText: JSON.stringify(pkg, null, 2) + '\n', errors: [], changed, hours, format: 'package' };
  }
  return { code: 0, netText: exportSandbox(net, imp.positions), errors: [], changed, hours, format: 'sandbox-net-0.x' };
}

async function opsVariantMain(a: OpsRunArgs, log: (s: string) => void, stdout: (s: string) => void): Promise<number> {
  const meta = { file: basename(a.net), levers: a.levers ?? [] };
  let text: string;
  try { text = readFileSync(a.net, 'utf-8'); } catch (e) {
    log(`ops: файл сети не читается: ${e instanceof Error ? e.message : String(e)}`);
    return emitEnvelope(envelope('error', opsMeta('variant', meta), [readIssue(a.net, e)]), '-', log, stdout);
  }
  const r = opsVariantApply(text, a.levers ?? []);
  if (r.code !== 0 || r.netText === undefined) {
    for (const e of r.errors) log(`ops: ⛔ ${e}`);
    return emitEnvelope(envelope('invalid', opsMeta('variant', meta), r.errors.map((e) => issue('E_LEVERS', e))), '-', log, stdout);
  }
  const fmt = VARIANT_FORMAT_LABEL[r.format!];
  const c = emitArtifactEnvelope(envelope('ok', opsMeta('variant', meta), [], [], { format: r.format!, formatLabel: fmt, changed: r.changed, changedHours: r.hours ?? [] }), r.netText, a.out, log, stdout);
  if (c !== 0) return c;
  log(`ops: вариант (${(a.levers ?? []).join(' + ')}) → ${a.out}; формат: ${fmt}; изменены числа: ${r.changed.join(', ') || '—'}; изменены часы: ${(r.hours ?? []).join('; ') || '—'}`);
  return 0;
}

/* ── У11: калибровка по замеру ─────────────────────────────────────── */

/**
 * Калибровка через ТОТ ЖЕ прогон, что `ops run` и кнопка ▶ (хранилище, бюджет, сид): каждый
 * шаг поиска — `opsRunScene` с сырыми репликами. Сид один на весь поиск — общие случайные числа.
 */
export async function opsCalibrateRun(text: string, file: string, a: OpsRunArgs): Promise<{ code: 0 | 1; report: CalReport; netText?: string; errors?: string[] }> {
  let imp: ReturnType<typeof importSandbox>;
  // ревью У11 (LOW): битый файл ронял команду исключением без отчёта и кода выхода
  const t = packageAsSandboxText(text);
  if ('error' in t) return { code: 1, report: { status: 'refused', reason: t.error, params: [], targets: [], evals: 0 }, errors: [t.error] };
  try { imp = importSandbox(t.text); } catch (e) {
    const msg = `сеть не загружена: ${e instanceof Error ? e.message : String(e)}`;
    return { code: 1, report: { status: 'refused', reason: msg, params: [], targets: [], evals: 0 }, errors: [msg] };
  }
  const runReps = async (n: SandboxNet): Promise<RunResult[]> => {
    const { code, doc } = await opsRunScene(exportSandbox(n, imp.positions), file, { ...a, full: true });
    if (code !== 0 || doc.result?.reps === undefined) throw new Error(`прогон отклонён: ${(doc.errors ?? []).join(' | ')}`);
    return doc.result.reps;
  };
  let report: CalReport;
  try { report = await calibrate(imp.net, runReps, { ...(a.budget !== undefined ? { budget: a.budget } : {}), ...(a.fitWeights !== undefined ? { weights: a.fitWeights } : {}) }); } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return { code: 1, report: { status: 'refused', reason: msg, params: [], targets: [], evals: 0 }, errors: [msg] };
  }
  if (report.status === 'refused') return { code: 1, report };
  return { code: 0, report, netText: exportSandbox(report.net!, imp.positions) };
}

/**
 * Б-12: отчёт калибровки → конверт. `matched` / `partial` — `ok` (вердикт — `result.verdict`); `refused` — `refused`
 * с причиной `E_CALIBRATE`; вход не загружен (`errors` у загрузки) — `invalid`. Оговорки — предупреждения.
 */
export function calibrateEnvelope(meta: Record<string, unknown>, r: { report: CalReport; errors?: string[] }): OpsDoc {
  const { net: _n, status, reason, warnings, ...rest } = r.report;
  const m = opsMeta('calibrate', meta);
  const warns = (warnings ?? []).map((w) => warnIssue('E_CALIBRATE', w));
  if (status !== 'refused') return envelope('ok', m, [], warns, { verdict: status, ...rest });
  const loadFail = r.errors !== undefined && r.errors.length > 0 && /^(L0\d\d|сеть не загружена)/.test(r.errors[0]!);
  return envelope(loadFail ? 'invalid' : 'refused', m, [issue(loadFail ? 'E_MODEL' : 'E_CALIBRATE', reason ?? '')], warns);
}

async function opsCalibrateMain(a: OpsRunArgs, log: (s: string) => void, stdout: (s: string) => void): Promise<number> {
  // Б-53: цели из журнала — отдельный модуль (журнал, окна, проверка на отложенных окнах)
  if (a.log !== undefined) return (await import('./ops-calibrate-log.js')).opsCalibrateLogMain(a, log, stdout);
  const meta = { tool: 'ops calibrate', engine: ENGINE_VERSION, file: basename(a.net), seed: a.seed ?? SANDBOX_DEFAULTS.seed, replications: a.replications ?? SANDBOX_DEFAULTS.replications };
  let text: string;
  try { text = readFileSync(a.net, 'utf-8'); } catch (e) {
    log(`ops: файл сети не читается: ${e instanceof Error ? e.message : String(e)}`);
    return emitEnvelope(envelope('error', opsMeta('calibrate', meta), [readIssue(a.net, e)]), a.out, log, stdout);
  }
  const r = await opsCalibrateRun(text, a.net, a);
  const { net: _n, ...rep } = r.report;
  try {
    putOut(a.out, toJson(calibrateEnvelope(meta, r)), stdout);
    if (r.netText !== undefined && a.netOut !== undefined) writeAtomic(a.netOut, r.netText);
  } catch (e) {
    log(`ops: результат не записан: ${e instanceof Error ? e.message : String(e)}`);
    return 3;
  }
  for (const w of rep.warnings ?? []) log(`ops: ⚠ ${w}`);
  if (rep.status === 'refused') { log(`ops: калибровка отказана: ${rep.reason ?? ''}`); return 1; }
  for (const p of rep.params) log(`ops: ${p.path}: ${p.base} → ${+p.fitted.toPrecision(4)} (вилка ${p.lo}–${p.hi})${p.atBound !== null ? ` ⚠ упёрлось в ${p.atBound === 'lo' ? 'нижний' : 'верхний'} край — проверьте вилку` : ''}`);
  for (const t of rep.targets) log(`ops: ${t.metric}: замер ${t.target}, было ${+t.base.mean.toPrecision(4)}, стало ${+t.fitted.mean.toPrecision(4)} [${+t.fitted.lo.toPrecision(4)}; ${+t.fitted.hi.toPrecision(4)}] — ${t.matched ? 'совпало' : 'РАСХОЖДЕНИЕ'}`);
  log(`ops: ${rep.status === 'matched' ? 'все цели совпали' : 'не все цели совпали в пределах вилок'} · прогонов ${rep.evals}${a.netOut !== undefined ? ` · сеть → ${a.netOut}` : ''}`);
  return 0;
}

/* ── У10: журнал событий → числа схемы ─────────────────────────────── */

/**
 * Применить журнал к схеме и записать новую схему. Чистая от ФС: текст журнала и схемы на вход.
 * Пустой или нераспознанный журнал — отказ, а не схема с нулями (пустая выгрузка не затирает).
 */
export function opsLogApply(csv: string, tplText: string, tz: number, unit?: OpsRunArgs['unit'], holdout?: number): { code: 0 | 1; netText?: string; report: string[] } {
  const report: string[] = [];
  let parsed;
  try { parsed = parseLog(csv, unit !== undefined ? { timeUnit: unit } : {}); } catch (e) { return { code: 1, report: [`журнал не разобран: ${e instanceof Error ? e.message : String(e)}`] }; }
  if (parsed.records.length === 0) return { code: 1, report: [`в журнале нет ни одной распознанной строки (не разобрано ${parsed.unrecognized.length}) — схема не тронута`] };
  if (parsed.unrecognized.length > 0) {
    report.push(`⚠ не разобрано строк: ${parsed.unrecognized.length} из ${parsed.totalRows} (первые: ${parsed.unrecognized.slice(0, 3).map((u) => `стр. ${u.line} — ${u.reason}`).join('; ')})`);
  }
  let records = parsed.records;
  let lSplit: LogSplit | undefined; // U3-П5 (Б-50)
  if (holdout !== undefined) {
    let sp: LogSplit;
    try { sp = splitLogByTime(parsed.records, holdout); } catch (e) { return { code: 1, report: [...report, `⛔ --holdout: ${e instanceof Error ? e.message : String(e)}`, 'схема не тронута'] }; }
    report.push(trainLine(sp, parsed.timeMode === 'iso', parsed.originSec));
    records = sp.train;
    lSplit = sp;
  }
  const imp = importSandbox(tplText);
  let res: ReturnType<typeof applyLogToNet>;
  try {
    res = applyLogToNet(imp.net, records, { unitSec: 3600, iso: parsed.timeMode === 'iso', originSec: parsed.originSec, tzOffsetH: tz });
  } catch (e) {
    report.push(`⛔ ${e instanceof Error ? e.message : String(e)}`);
    if (parsed.timeMode === 'number' && unit === undefined) report.push('допущение: числовые метки времени прочитаны как СЕКУНДЫ — если это часы или минуты, укажите --unit');
    report.push('схема не тронута');
    return { code: 1, report };
  }
  report.push(`журнал${holdout !== undefined ? ' (обучающая часть)' : ''}: ${records.length} записей; колонки — ${Object.keys(parsed.mapping.fields).join(', ')}`);
  // нераспознанная колонка — не молча: «завершено» без синонима выпадало, и отчёт об этом молчал
  if (parsed.mapping.unmapped.length > 0) report.push(`⚠ колонки не распознаны и не использованы: ${parsed.mapping.unmapped.map((u) => `«${u.title}»`).join(', ')}`);
  for (const c of res.changes) report.push(`✓ ${c}`);
  for (const w of res.warnings) report.push(`⚠ ${w}`);
  for (const a of res.assumptions) report.push(`допущение: ${a}`);
  if (parsed.timeMode === 'number' && unit === undefined) report.push('допущение: числовые метки времени прочитаны как СЕКУНДЫ — если это часы или минуты, укажите --unit');
  /* ревью У10 (HIGH): схема, которую инструмент сам отвергнет, — не результат. Раньше код 0 и
     запись мёртвой схемы (λ = 0, недостижимые шаги) — теперь отказ с причинами, файл не пишется. */
  const errs = validateSandbox(res.net).filter((i) => i.severity === 'error');
  if (errs.length > 0) {
    for (const e of errs) report.push(`⛔ ${e.where !== undefined ? `«${e.where}»: ` : ''}${e.text}`);
    report.push('схема из журнала не прошла проверку — не записана');
    return { code: 1, report };
  }
  // U3-П5 (Б-50): срез — в сеть; без --holdout прежний срез шаблона устарел (числа теперь по всему журналу) — снят
  if (lSplit !== undefined) res.net.logSplit = splitMark(lSplit, parsed.timeMode === 'iso', parsed.originSec, cutLabel(lSplit, parsed.timeMode === 'iso', parsed.originSec), unit);
  else if (res.net.logSplit !== undefined) { delete res.net.logSplit; report.push('⚠ срез журнала из шаблона снят: числа теперь по всему журналу — сверка на нём же ничего не докажет'); }
  return { code: 0, netText: exportSandbox(res.net, imp.positions), report };
}

async function opsLogMain(a: OpsRunArgs, log: (s: string) => void, stdout: (s: string) => void): Promise<number> {
  const meta = { file: basename(a.net), template: basename(a.template!) };
  let csv: string; let tpl: string;
  try { csv = readFileSync(a.net, 'utf-8'); tpl = readFileSync(a.template!, 'utf-8'); } catch (e) {
    log(`ops: файл не читается: ${e instanceof Error ? e.message : String(e)}`);
    const path = (e as { path?: unknown }).path;
    return emitEnvelope(envelope('error', opsMeta('log', meta), [readIssue(typeof path === 'string' ? path : a.net, e)]), '-', log, stdout);
  }
  let r: ReturnType<typeof opsLogApply>;
  try { r = opsLogApply(csv, tpl, a.tz ?? 0, a.unit, a.holdout); } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    log(`ops: ${msg}`);
    return emitEnvelope(envelope('invalid', opsMeta('log', meta), [issue('E_MODEL', msg)]), '-', log, stdout);
  }
  for (const line of r.report) log(`ops: ${line}`);
  const c = emitArtifactEnvelope(reportEnvelope('log', meta, r.code, r.report, 'E_LOG'), r.netText, a.out, log, stdout);
  if (c !== 0) return c;
  log(`ops: схема из журнала → ${a.out}`);
  return 0;
}

/** Б-12: таблица сцен → конверт. Все сцены прошли — `ok` с `result.scenes`; иначе `invalid`, по находке на сцену. */
export function scenesEnvelope(meta: Record<string, unknown>, rows: SceneRow[], error?: string): OpsDoc {
  const m = opsMeta('scenes', meta);
  if (error !== undefined) return envelope('invalid', m, [issue('E_SCENES', error)]);
  const bad = rows.map((r, i) => [r, i] as const).filter(([r]) => r.status !== 'ok');
  // Б-242: тупик сцены — и в предупреждениях конверта (путь — сцена), как у `ops run`
  const warns = rows.flatMap((r, i) => (r.warnings ?? []).map((w) => ({ ...w, path: `/scenes/${i}`, text: `сцена «${r.name}»: ${w.text}` })));
  if (bad.length === 0) return envelope('ok', m, [], warns, { scenes: rows });
  return envelope('invalid', m, bad.map(([r, i]) => issue('E_MODEL', `сцена «${r.name}»: ${(r.errors ?? []).join(' | ')}`, `/scenes/${i}`)), warns);
}

async function opsScenesMain(a: OpsRunArgs, log: (s: string) => void, stdout: (s: string) => void): Promise<number> {
  const outErr = a.out === '-' ? null : outPathError(a.out);
  if (outErr !== null) { log(`ops: ${outErr}`); return 2; }
  const meta = { tool: 'ops scenes', engine: ENGINE_VERSION, set: basename(a.net), template: basename(a.template!),
    seed: a.seed ?? SANDBOX_DEFAULTS.seed, replications: a.replications ?? SANDBOX_DEFAULTS.replications,
    warmup: a.warmup ?? SANDBOX_DEFAULTS.warmup, horizon: a.horizon ?? SANDBOX_DEFAULTS.horizon };
  let setText: string; let tplText: string;
  try { setText = readFileSync(a.net, 'utf-8'); tplText = readFileSync(a.template!, 'utf-8'); } catch (e) {
    log(`ops: файл не читается: ${e instanceof Error ? e.message : String(e)}`);
    const path = (e as { path?: unknown }).path;
    return emitEnvelope(envelope('error', opsMeta('scenes', meta), [readIssue(typeof path === 'string' ? path : a.net, e)]), a.out, log, stdout);
  }
  const { code, rows, error } = await opsScenesRun(setText, tplText, a);
  const doc = scenesEnvelope(meta, rows, error);
  try { putOut(a.out, toJson(doc), stdout); } catch (e) {
    log(`ops: результат не записан: ${e instanceof Error ? e.message : String(e)}`);
    return 3;
  }
  if (error !== undefined) { log(`ops: ${error}`); return 1; }
  for (const r of rows) log(`ops: ${r.name.padEnd(28)} ${r.status === 'ok' ? `p95=${r.leadP95!.toFixed(2)} узкое=${r.bottleneck ?? '—'}${r.bottleneckWait ? ` (${r.bottleneckWait})` : ''}${(r.warnings ?? []).length > 0 ? ' ⛔ тупик' : ''}` : `${r.status}: ${(r.errors ?? []).join(' | ')}`}`);
  return code;
}
