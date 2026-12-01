/**
 * COMMAND-LINE RUN.
 *
 *   pnpm ops run <net.json> --out <result.json> [--R 30] [--seed N] [--warmup T] [--horizon T] [--full]
 *
 * The same path as the ▶ run button: not a copy of the logic but a CALL to the designer store
 * (`useSandboxStore`): `importJson` → seed/R/window setters → `run()`.
 * Node has no web workers — replications go through `syncExecutor` (or the CLI pool); the numbers
 * are the same (each replication has its own RNG stream, the order is the same).
 *
 * Exit codes: 0 — the run exists; 1 — the network was not accepted (import rejected or validation
 * errors); 2 — argument error (including a value the store would silently not accept — see
 * `applyRunSettings`; nowhere to write the output); 3 — the result was computed but could not be
 * written. ⚠ `pnpm` collapses any non-zero code to 1 — the judge is `status` in the file.
 *
 * The output file is ALWAYS written when the path is known: on refusal it holds `status` and reasons.
 * Writing is atomic (temp file + rename) — an interrupted run leaves no half file.
 * The start time is NOT written: two runs of the same scene give identical bytes.
 */
import { leverCard, objectiveWords, type LeverCard } from '../logic/lever-card.js';
import { renameSync, writeFileSync, readFileSync, unlinkSync, statSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { ENGINE_VERSION, hashNetwork, latenessAcrossReps, getLang, setLang, startsWithPair, takeLang, tr, trp, type TextPair, type AppointmentMetrics } from '@ops/core';
import { useSandboxStore, SANDBOX_DEFAULTS, MIN_OBSERVED_WINDOW, setRepExecutorFactory, type SandboxRunResult } from '../sandbox-store.js';
import { syncExecutor, type RepExecutor } from '../logic/rep-pool.js';
import { cliRepExecutor } from '../logic/replicate-hook.js';
import { hasDepartments, primeDepartmentsRun, clearDepartmentsRun, type RepLogs } from '../logic/departments.js';
import { importSandbox, toNetworkCfg, exportSandbox, validateSandbox, hasClassProfile, SANDBOX_EXPORT_KIND, SANDBOX_EXPORT_VERSION, type SandboxNet } from '../logic/sandbox.js';
import { sweepPlan } from '../logic/param-marks.js';
import { tagOf } from '../logic/origin.js';
import { parseSceneSet, expandScenes } from '../logic/scenes.js';
import { mainWaitCause } from '../logic/layers/lens.js';
import { parseLog, type LogRecord } from '../logic/import-log.js';
import { isSpanRecord, parseRestored } from '../logic/event-journal.js';
import { applyLogToNet, presenceFromLog, type PresenceResult } from '../logic/log-profile.js';
import { calibrate, type CalReport } from '../logic/calibration.js';
import { applyLeversMarked, optimize, staffingChanges, type OptimizeCtx, type OptReport } from '../logic/optimize.js';
import { backtest, type BacktestReport } from '../logic/backtest.js';
import { discoverNet } from '../logic/discover.js';
import { splitLogByTime, holdoutProblem, cutLabel, HOLDOUT_DEFAULT, HOLDOUT_MIN, HOLDOUT_MAX, type LogSplit } from '../logic/holdout.js';
import { splitMark, guardSplit, NET_SPLIT_NOTE } from '../logic/log-split.js';
/** backtest verdict codes (stored, Russian) in English words for the text */
const BACKTEST_VERDICT_EN: Record<string, string> = { 'похоже': 'similar', 'частично': 'partial', 'не похоже': 'not similar', 'нечего сверять': 'nothing to check' };
import { stepFits, fitLines, fitsSvg, type StepFitRow } from '../logic/step-fits.js';
import { arrivalTests, arrivalLine, type ArrivalTest } from '../logic/heterogeneity.js';
import type { RunResult } from '@ops/core';
import { lintPackage, lintHint, edgeLoadErrors, type LintIssue } from '../contract/lint.js';
import { migrate, unmigrate, fnv, PACKAGE_KIND, type ModelPackage } from '../contract/migrate.js';
import { envelope, opsMeta, issue, warnIssue, fromRunRefusal, type OpsDoc, type OpsIssue } from './envelope.js';
import { CONTRACT_VERSION } from '../contract/validate.js';

/**
 * CLI event budget — a CONSTANT multiplier, not "cores − 1" of this machine. With a core-based multiplier the same
 * network and seed were refused on 1 core and computed on 16, and `meta.budgetParallel` differed (breaking
 * bit-for-bit reproducibility). 8 = the UI pool ceiling, so on machines with ≥ 9 cores nothing changes.
 */
export const CLI_BUDGET_PARALLEL = 8;
/** codes that block a run: overload and shifts that do not cover the flow */
const RUN_BLOCKING: ReadonlySet<string> = new Set(['L005_SHIFTS_DONT_COVER', 'L006_OVERLOAD']);

export const OPS_USAGE =
  'usage: ops run <net.json> --out <result.json> [--R n] [--seed n] [--warmup t] [--horizon t] [--full] [--sweep]\n'
  + '       ops scenes <set.json> --template <net.json> --out <table.json> [--R n] [--seed n] [--warmup t] [--horizon t]\n'
  + '       ops log <журнал.csv> --template <net.json> --out <net.json> [--tz часы_от_UTC] [--unit sec|min|hour|ms] [--holdout [доля]]\n'
  + '       ops calibrate <net.json> --out <report.json> [--net-out <net.json>] [--budget n] [--R n] [--seed n] [--warmup t] [--horizon t]\n'
  + '       ops calibrate <net.json> --log <события.csv> --out <report.json> [--holdout д | --windows k [--test-windows i,j]] [--share человек@шаг,шаг[;…]] [--unit sec|min|hour|ms] …   (Б-53: цели из журнала)\n'
  + '         [--fit-weight шаг@человек=мин:макс[;…]]   (Б-502: подгонять вес распределения работы; цель — share.<человек>@<шаг>)\n'
  + '       ops optimize <net.json> --out <table.json> [--R n] [--seed n] [--warmup t] [--horizon t] [--slo-within t --slo-share p] [--recheck k [--recheck-R n]]\n'
  + '       ops backtest <net.json|пакет model.json> --log <журнал.csv> --out <отчёт.json> [--unit sec|min|hour|ms] [--R n] [--seed n] [--warmup t] [--holdout [доля]]\n'
  + '       ops discover <журнал.csv> --out <черновик.json> [--unit sec|min|hour|ms] [--tz часы_от_UTC] [--holdout [доля]] [--fit-out <формы.json>] [--plot <формы.svg>]\n'
  + '       ops apply-fit <модель.json> --fits <формы.json> --out <модель-с-формой.json> [--shape auto|best|quantiles] [--steps A,B]   (Б-51/Б-507: форма работы из discover --fit-out в схему)\n'
  + '         [--performers speed|speed+cv [--to-pool]] [--shape none]   (U2-П2/Б-505: скорость по исполнителю из журнала — только если люди различимы)\n'
  + '         [--performers-mix adjust|raw] [--performers-dispatch check|auto]   (U3-П13/Б-722, Б-723: сверка правила выбора с долями журнала; Б-722: журнал с типом заявки — скорость с поправкой на состав заявок; «медленный» на тяжёлых — не переносится)\n'
  + '       ops search <модель.json> [--metric m] [--budget n] [--slo-within t --slo-share p] [--finalists k] [--log журнал.csv [--holdout д]] [--gate-config f] [--min-effect %] [--R n] [--seed n] [--out f]   (U3-П7: поиск по рычагам; рекомендация — только при гейте backtest + доля измеренных, иначе гипотезы)\n'
  + '       ops slow <модель.json> --step S --out <вариант.json> [--person P] [--mode train|replace] [--to median|скорость] [--as-lever цена]   (U2-П2/Б-505: обучить/заменить медленного → ops compare)\n'
  + '       --holdout: журнал режется по времени — числа схемы по ранней части (log/discover), сверка по поздней (backtest); доля поздней 0.05…0.5, без числа 0.25\n'
  + '       ops validate <пакет.json | net.json> [--out <отчёт.json>]   (без --out — JSON в stdout)\n'
  + '       ops explain <net.json> [--out f] [--no-levers] [--anonymize] [--R n] [--seed n] [--warmup t] [--horizon t]\n'
  + '       ops compare <база.json> <вариант.json>… [--out f] [--metric leadP95|leadMean|throughput|…] [--R n] [--seed n] [--warmup t] [--horizon t] [--min-effect %]\n'
  + '         (устойчивость: каждое число с вилкой — по одному, оба края; затем сочетания — пары краёв первых 6 чисел (до 15 пар,\n'
  + '          у «неразличимо» по 2 угла) и 16 наборов «все вилки сразу»; каждый такой прогон — все варианты на 30 повторах (≤ --R).\n'
  + '          Это основная цена compare. «держится по одному, в сочетании — нет» — вывод хрупкий к совпадению допущений)\n'
  + '       ops agent-step <net.json> --step X --speed k [--cv c] [--parallel n] [--escalate p] [--handoff t] [--rework q] [--cost c] [--slot-rate r — за ОДИН слот, × --parallel] [--people n] [--measured ключи] [--range ключ=мин..макс]… [--metric m] [--variant-out f] [--out f] [--R n] [--seed n] [--warmup t] [--horizon t]   (U2-P3: агент на шаг X против базы)\n'
  + '         [--harder k] [--agent-hours с..до|step] [--mixed]   (U3-П13: Б-742 переданные агентом сложнее средней; Б-743 агент в рабочие часы; Б-740 агент рядом с людьми шага пула)\n'
  // budget for combinations, from the CLI
  + '         [--variant-ranges] — compare: проверить и вилки чисел, которых нет в базе (числа агента из agent-step --variant-out) (U3-П13/Б-741)\n'
  + '         [--joint-budget n|all] — бюджет событий DES на сочетания (по умолчанию 30 млн; all — без бюджета); не влезшее — «не проверено» в выводе (compare, report --vs)\n'
  + '       ops directions <net.json> [--out f] [--metric …] [--R n] [--seed n] [--warmup t] [--horizon t] [--min-effect %]   (только люди / только агенты / смешанно)\n'
  + '       ops diff <a.json> <b.json> [--out f]\n'
  + '       ops report <net.json> [--out f] [--date ДД.ММ.ГГГГ] [--names] [--levers] [--presence-gap] [--vs вариант.json [--metric m] [--min-effect %]] [--R n] [--seed n] [--warmup t] [--horizon t]\n'
  + '       ops report <net.json> --onepager [--vs вариант.json[=Название]]… [--metric m] [--min-effect %] [--forecasts f.jsonl] [--md f.md] [--html f.html] [--out f] [--date ДД.ММ.ГГГГ] [--title «…»] [--R n] [--seed n] [--warmup t] [--horizon t]   (U2-P6: одна страница для собственника — без имён и внутренней кухни)\n'
  + '       ops readiness <net.json> [--out f]\n'
  // value of information for the decision
  + '       ops readiness <net.json> [вариант.json…] --voi [--metric m] [--min-effect %] [--R n] [--seed n] [--warmup t] [--horizon t] [--out f]   (что мерить первым, сколько наблюдений, стоп; варианты — файлы или рычаги модели)\n'
  + '       ops visits <net.json> --out <журнал.csv> [--rep k] [--names] [--R n] [--seed n] [--warmup t] [--horizon t]   (Б-304: журнал визитов модели, все повторы; --rep k — один, его читают log/backtest; конверт — в stdout)\n'
  + '       ops variant <net.json> --levers id[,id…] --out <вариант.json>   (рычаги из net.levers; след в метках; пакет 1.0 → пакет 1.0)\n'
  + '       ops migrate <net-0.x.json> --out <пакет.json> [--time-unit minute|hour|day|week] [--currency ₾] [--meta <x.meta.json> | --no-meta] [--departments-draft]   (0.x → пакет 1.0; числа не меняются)\n'
  + '       ops inventory <запасы.json> [--out f] [--seed n] [--R n]   (П7: (s,S)/(R,Q), contract/inventory.schema.json)\n'
  + '       ops project <проекты.json> [--out f] [--seed n] [--R n]   (П7: CPM/PERT/Монте-Карло, contract/project.schema.json)\n'
  + '       вывод всех команд — единый конверт {status, code, meta, errors[], warnings[], result?} (contract/output.schema.json);\n'
  + '       --lang ru|en (или NERCY_LANG) — язык человекочитаемого текста у любой команды; коды, поля JSON и числа не меняются\n'
  + '       --legacy и --envelope убраны (Б-263): формат всегда конверт; --out - — в stdout у всех команд\n'
  + '       ops calibrate-journal <journal.jsonl|события.csv> --model <net.json> [--map вид=шаг[,…]] [--tz ч] [--with-restored] [--events-out f.csv] [--out f] [--net-out <net.json>] [--write]   (Б-495/У-2: журнал бота «Смена» или общий журнал событий)\n'
  + '       ops agent-fit <модель.json> [--metric leadMean|leadP95] [--config пороги.json] [--exception класс] [--R n] [--seed n] [--warmup t] [--horizon t] [--out f]   (U4-A: каждому шагу — «сначала оформить процесс» / «хватит правила-скрипта» / «кандидат на агента» / «агент не окупится» с причинами и выигрышем всего процесса; перепроизводство у согласующего; пороги — contract/agent-fit.json)\n'
  + '       ops view <модель.json | каталог-workspace> [--port N] [--no-open]   (картина для собственника в браузере: карта шагов по доказанности, затор, полнота и задания из out/next.json; только чтение)\n'
  + '       ops money <net.json> [--R n] [--seed n] [--warmup t] [--horizon t] [--out f]   (U3-П4: обход — во что обходится и во что обойдётся запрет; ABC классов по выручке/марже/нагрузке; цикл денег)\n'
  + '       ops forecast record <net.json> --metric <wait|response>><порог><m|h|d>@<шаги|approval>|senior-response-30m --horizon-days n --forecasts <f.jsonl> [--step id] [--at ISO]  |  ops forecast check <f.jsonl> <journal.jsonl|события.csv> [--id k]\n'
  + '         forecast — реестр прогнозов (U2-П4): запись с хэшем цепочки, без --at — окно с момента записи, повтор окна — отказ; check → попадание в 80 % интервал, track record, критерий ≥ 10 и ≥ 70 %\n'
  + '       ops judge add <реестр.jsonl> --id k --text «…» --event «…» --deadline ГГГГ-ММ-ДД --p 0..1 --author имя --judge имя --min-n n [--opponent taskmap|premortem|owner[:имя]=p] [--window-start …] [--case метка] …  |  ops judge oppose <реестр.jsonl> --id k --opponent имя --p 0..1  |  ops judge resolve <реестр.jsonl> --id k --outcome yes|no|undecidable --basis «…» --judge имя [--n k]  |  ops judge verify|score|anchor <реестр.jsonl> [--today ГГГГ-ММ-ДД] [--case метка]   (все флаги: ops judge --help)\n'
  + '         judge — реестр суждений (прогнозы человека/агента «да/нет к сроку, p»): цепочка sha256 как у Python-реестра метода, только дозапись; судья ≠ автор; провал = отрицание события (ничьей зоны нет); score — Брайер автора и оппонентов на одних событиях; anchor — head и sha256 файла для внешнего якоря\n'
  + '       ops priors build <карточка.json>… [--store f] [--aggregate]  |  ops priors status [--store f] [--industry id]  |  ops priors apply <net.json> --out f (--industry id | --card карточка.json) [--store f] [--allow-synthetic]\n'
  + '         priors — отраслевые приоры (этап 12): вилка неизмеренного числа из ≥ 3 РЕАЛЬНЫХ кейсов отрасли (синтетика не засчитывается); замер/журнал перекрывает приор; хранилище — вне репозитория\n'
  + '       ops funnel <funnel.json> [--out f] [--seed n] [--R n] [--warmup t] [--horizon t] [--no-sim]   (П7: B2B-воронка)\n'
  + '       ops staff-dynamics <staff.json> [--out f] [--seed n] [--runs n]   (П7: люди в динамике)\n'
  + '       ops import <выгрузка> --adapter rentprog|csv|bot [--map <маппинг.json>] [--tz пояс] --out <журнал.csv> [--report f|-]   (U2-П5: сырые данные клиента → журнал событий + отчёт о качестве)\n'
  + '       ops draft <выгрузка> --adapter rentprog|csv|bot|events [--map <маппинг.json>] [--tz пояс] [--spans] --dir <каталог> [--holdout д] [--R n] [--seed n] [--no-voi]   (U3-П5: import → discover → apply-fit → validate → backtest → readiness --voi одной командой; время стадий, отчёт, gaps.json)\n'
  + '       ops lab <модель.json> --knob вид[:цель]=v1,v2,…[|Подпись] (1–5 раз: people|hours:<отдел|человек>, flow, share:<тип>, servers:<шаг>) --out <страница.html> [--json f] [--title «…»] [--date …] [--budget n|all] [--R n] [--seed n] [--warmup t] [--horizon t]   (U3-П11: лаборатория для клиента — только таблица результатов, без модели)\n'
  + '       ops ask "<реплика>" --model <модель.json> [--file f]… [--answer «…»]… [--yes] [--plan-only] [--work <папка>] [--out f] [--provider claude|stub] [--stub <записи.json>]   (U3-П10: вопрос словами → команды ops, показ, запуск по подтверждению, пересказ; числа — только из реплики/модели/вывода)\n'
  + '       ops risks <модель.json> [--R n] [--seed n] [--warmup t] [--horizon t] [--samples k] [--default-rel r] [--cv-factor f] [--no-chaos] [--no-events] [--out f]   (U3-П3: риски узла лучш/сред/худш движком, цена хаоса по узлам, вклад поломок/неявок/пиков)\n'
  + '       ops twin <net.json> <журнал.csv|journal.jsonl> [--window-days 7] [--alpha 0.05] [--since ISO] [--recal-out <новая.json>] [--forecasts f.jsonl] [--state f]   (U3-П8: живой двойник — журнал окнами против модели, дрейф CUSUM, перекалибровка с diff)\n'
  + '       ops field-questions <net.json> [вариант.json…] [--voi <конверт readiness --voi>] [--max n] [--md задание.md] [--form бланк.csv|json] [--out f]  |  ops field-answers <net.json> --questions <конверт field-questions> --answers <бланк> [--net-out f] [--date ГГГГ-ММ-ДД]   (U3-П6: вопросы для поля исполнителю — без модели и чисел; ответы обратно в модель с источником и интервалом)\n'
  + '       ops intake interview-script --roles <роли.json|csv> [--md f.md] [--form бланк.csv]  |  ops intake interviews <ответы.csv> [--out evidence.json]  |  ops intake chat <result.json> [--roles <роли>] [--out evidence.json] [--hours 9-18] [--days 1-5] [--dict f.json] [--quotes] [--max-refs n] [--hub-share p]   (сбор доказательств неформальных функций: интервью и рабочий чат Telegram → evidence.json; без LLM)\n'
  + '       ops start <каталог> [--title «…»] [--json]   (рабочая папка основателя: nercy.json, model.json — заготовка, sources.md, journal.md, data/, out/; существующую не перезаписывает)\n'
  + '       ops next <model.json | рабочая-папка> [--json] [--log <журнал.csv>] [--voi] [--exception класс] [--out f] [--R n] [--seed n] [--warmup t] [--horizon t]   (где мы: полнота 0–100 по частям, что торчит, чего не хватает, что пока нельзя утверждать, 1–3 следующих задания; docs/agent/next.md)\n'
  + '       ops control pack <каталог> --out <пакет> [--deny слово,…] [--deny-mode skip|refuse] [--hints <словарь>] [--json]  |  ops control seal <файл>… [--registry <f.jsonl>] [--at ISO] [--json]\n'
  + '       ops control score --case <case.json> [--out f|-] [--json]  |  ops control verdict --case <case.json> [--out f|-] [--json]   (контрольные кейсы: слепой пакет с проверкой намёков и MANIFEST.sha256, печать хэшей, счёт полосок и вердикт «работает / не работает / нельзя сказать» по правилам документа; без LLM)\n'
  + '       ops scan --in <automation_map.json|папка> [--out карта.json] [--json]  |  ops signals [--ws <рабочая-папка>] [--scan <схема|карта|папка>] [--trace <manual_map.json>] [--intake <evidence.json>]… [--params пороги.json] [--date ГГГГ-ММ-ДД] [--top 20] [--out <папка>] [--json]  |  ops rescan --before <signals.json> --after <signals.json> [--out f] [--json]\n'
  + '         v5: scan — карта «что работает само» (кому сигналит, на чьей учётке); signals — косвенные признаки поломки P1–P12 → signals.json + cards.md; rescan — какие признаки исчезли/появились (docs/method/signals.md)\n'
  + '       ops connect <рабочая-папка> [--repeat] [--json]  |  ops answers --signals <signals.json> --form <ответы.csv|json> [--rescan <rescan.json>] [--out <папка>] [--json]\n'
  + '         v5: connect — адаптеры источников из connect.json → общая схема + манифест, проверки (схема, манифест, доказательства, ключи, имена в кодах, повторяемость) → sources.md; не прошёл — в signals не идёт; answers — ответы людей меняют статусы карточек (только с причиной; fixed — только по rescan; accepted_risk — кто/почему/когда пересмотреть)\n'
  + '       ops sweep … = ops run … --sweep;  ops check-history … = ops backtest …\n'
  + '       ops --help | ops --version\n'
  + 'коды выхода: 0 — готово, 1 — вход отклонён (ошибки модели/линтера), 2 — аргументы, 3 — не записан результат';

export interface OpsRunArgs {
  /** `run` — one network; `scenes` — a set of scenes over a template (`net` — the set file, `template` — the network) */
  cmd?: 'run' | 'scenes' | 'log' | 'calibrate' | 'optimize' | 'backtest' | 'discover' | 'validate' | 'explain' | 'compare' | 'diff' | 'report' | 'readiness' | 'variant' | 'directions' | 'visits';
  /** one replication of the visit journal (from 1; visits only) */
  rep?: number;
  /** `ops readiness --voi` — value of information for the decision */
  voi?: boolean;
  /** `--voi-interior k` — k points inside the range on each side for numbers whose edges agree */
  voiInterior?: number;
  /** variant levers (variant only) — ids from net.levers in order */
  levers?: string[];
  /** files of compare (base first) and diff (exactly two); `net` is the first of them */
  nets?: string[];
  /** comparison metric (compare, directions; report — only with --vs) */
  metric?: string;
  /** report — the variant file: the "variant versus base" decision (same path as ops compare) */
  vs?: string;
  /** report date in words (report only) — without it the report says the date is not set: bit-for-bit output */
  date?: string;
  /** report with people names (anonymised by default) */
  names?: boolean;
  /** explain without the tornado (levers) — fast */
  noLevers?: boolean;
  /** report + the "what to change — model levers" section (the same search as ops optimize; slow) */
  reportLevers?: boolean;
  /** report + the "cost of role presence shortfall" section (a second run per role with a shortfall; slow) */
  presenceGap?: boolean;
  /** explain anonymised (people ids and labels → "Employee N" in Russian across the envelope, as `ops report` by default) */
  anonymize?: boolean;
  /** journal of a past period (backtest); generic event journal — calibration targets (calibrate) */
  log?: string;
  /** calibration over journal windows — number of equal-length windows (calibrate --log only) */
  windows?: number;
  /** numbers of the hold-out windows (from 1; the last one by default) */
  testWindows?: number[];
  /** "share of a person at steps" targets from the journal — `person@step,step` */
  share?: string[];
  /** ranges of dispatch weights to fit — `step@person=min:max` */
  fitWeights?: Array<{ station: string; person: string; lo: number; hi: number }>;
  /**
   * Share of the LATE part of the journal (by time) held out for checking. log/discover take numbers only from the
   * early (training) part, backtest checks against the late part only. Absent — the whole journal.
   */
  holdout?: number;
  /** service-time shape fit per step → JSON (discover only; the model does not change) */
  fitOut?: string;
  /** "journal versus fitted shape" chart → SVG (discover only) */
  plot?: string;
  /** where to write the network with fitted numbers (calibrate) or the network of the best lever set (optimize) */
  netOut?: string;
  /** limit on the number of search runs */
  budget?: number;
  /** SLO "share within deadline ≥ p" on top of net.optimize.slo (optimize only, as a pair) */
  sloWithin?: number;
  sloShare?: number;
  /** recheck the k best on a new seed; `recheckR` — the first recheck batch */
  recheck?: number;
  recheckR?: number;
  /** compare materiality threshold, % of the base mean (`COMPARE_MIN_EFFECT_PCT` by default) */
  minEffect?: number;
  /** event budget for combinations in compare / report --vs (`--joint-budget n|all`; all — Infinity) */
  jointBudget?: number;
  /** compare — also check numbers with a range that the base does not have (introduced by the variant, `--variant-ranges`) */
  variantRanges?: boolean;
  /** journal time zone (h from UTC) — for the hour of week of ISO stamps */
  tz?: number;
  /** unit of NUMERIC journal stamps (not needed for ISO) */
  unit?: 'sec' | 'min' | 'hour' | 'ms';
  template?: string;
  net: string;
  out: string;
  replications?: number;
  seed?: number;
  warmup?: number;
  horizon?: number;
  /** with raw replications and series (`reps`, `ctx`, `timeline`) — megabytes */
  full: boolean;
  /** sweep over `net.params` ranges — each parameter at min and max with the rest at base */
  sweep?: boolean;
}

/**
 * `--legacy` (the old output form) and `--envelope` (a no-op) were removed. The output format is always the envelope
 * `{status, code, meta, errors[], warnings[], result?}` (contract/output.schema.json); the flag is an argument error
 * (code 2, E_ARGS envelope) with a hint.
 */
export const FLAG_REMOVED = (flag: string): string => `флаг ${flag} убран: формат вывода всегда конверт (contract/output.schema.json) — уберите флаг`;

export const ALL_CMDS = ['run', 'scenes', 'log', 'calibrate', 'optimize', 'backtest', 'discover', 'validate', 'explain', 'compare', 'diff', 'report', 'readiness', 'variant', 'directions', 'visits'] as const;

export type ParsedArgs ={ ok: true; args: OpsRunArgs } | { ok: false; error: string; out?: string };

const NUM_FLAGS = { '--windows': 'windows', '--rep': 'rep', '--R': 'replications', '--seed': 'seed', '--warmup': 'warmup', '--horizon': 'horizon', '--tz': 'tz', '--budget': 'budget', '--slo-within': 'sloWithin', '--slo-share': 'sloShare', '--recheck': 'recheck', '--recheck-R': 'recheckR', '--min-effect': 'minEffect' } as const;
type NumFlag = keyof typeof NUM_FLAGS;
const INT_FLAGS: ReadonlySet<string> = new Set(['--windows', '--rep', '--R', '--seed', '--budget', '--recheck', '--recheck-R']);
/** decision flags — ops optimize only */
const OPT_FLAGS: ReadonlySet<string> = new Set(['--slo-within', '--slo-share', '--recheck', '--recheck-R']);

/**
 * Strict parsing: an unknown flag, a repeat, a missing value, "1,5", "30abc" are errors,
 * not a silent default (`parseFloat('30abc')` = 30 would be a silent lie).
 */
export function parseOpsArgs(argv: readonly string[]): ParsedArgs {
  const rest = [...argv];
  // look for the output path first — so that even an argument error has somewhere to write the refusal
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
  let voi = false;
  let voiInterior: number | undefined;
  let levers: string[] | undefined;
  let jointBudget: number | undefined;
  let variantRanges = false;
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
    // compatibility flags were removed — the output format is always the envelope
    if (a === '--envelope' || a === '--legacy') return fail(FLAG_REMOVED(a));
    if (a === '--full' || a === '--sweep') {
      if (val !== undefined) return fail(`${a} не принимает значения`);
      if (a === '--full') full = true; else sweep = true;
      continue;
    }
    // --levers for report takes no value (for variant it is a lever list, below)
    if (a === '--levers' && cmd === 'report') {
      if (val !== undefined) return fail(`${a} не принимает значения`);
      reportLevers = true;
      continue;
    }
    // --presence-gap for report takes no value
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
    // windows and shares — only for journal calibration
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
    // --joint-budget n|all — event budget for combinations (compare, report --vs)
    if (a === '--joint-budget') {
      if (cmd !== 'compare' && cmd !== 'report') return fail('--joint-budget — только для ops compare и ops report --vs');
      if (val === undefined) { val = rest[i + 1]; if (val === undefined || val.startsWith('--')) return fail('у флага --joint-budget нет значения'); i++; }
      const n = val === 'all' ? Infinity : Number(val);
      if (val !== 'all' && (val.trim() === '' || !(Number.isInteger(n) && n >= 0))) return fail(`--joint-budget: целое число событий ≥ 0 или all, получено «${val}»`);
      jointBudget = n;
      continue;
    }
    // --variant-ranges — compare also checks ranges of numbers the base does not have (introduced by the variant)
    if (a === '--variant-ranges') {
      if (cmd !== 'compare') return fail('--variant-ranges — только для ops compare');
      if (val !== undefined) return fail('--variant-ranges — без значения');
      variantRanges = true;
      continue;
    }
    // --vs variant.json — report only, a value is required
    // --voi for readiness takes no value
    if (a === '--voi') {
      if (cmd !== 'readiness') return fail('--voi — только для ops readiness');
      if (val !== undefined) return fail('--voi — без значения');
      voi = true;
      continue;
    }
    // points INSIDE the range for numbers with the same recommendation at both edges (non-monotonic switching)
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
    if ((a === '--metric' && (cmd === 'compare' || cmd === 'directions' || cmd === 'report' || cmd === 'readiness' /* readiness: only with --voi, checked below */)) || (a === '--date' && cmd === 'report')) {
      if (val === undefined) { val = rest[i + 1]; if (val === undefined || val.startsWith('--')) return fail(`у флага ${a} нет значения`); i++; }
      if (a === '--metric') metric = val; else date = val;
      continue;
    }
    if (a !== '--out' && a !== '--unit' && !(a === '--log' && (cmd === 'backtest' || cmd === 'calibrate')) && !(a === '--net-out' && (cmd === 'calibrate' || cmd === 'optimize')) && !(a === '--template' && (cmd === 'scenes' || cmd === 'log')) && !(a in NUM_FLAGS)) return fail(`неизвестный флаг ${a}`);
    if (a === '--budget' && cmd !== 'calibrate') return fail('--budget — только для ops calibrate');
    if (a === '--rep' && cmd !== 'visits') return fail('--rep — только для ops visits');
    if (OPT_FLAGS.has(a) && cmd !== 'optimize') return fail(`${a} — только для ops optimize`);
    if (a === '--min-effect' && cmd !== 'compare' && cmd !== 'directions' && cmd !== 'report' && cmd !== 'readiness' /* readiness --voi */) return fail('--min-effect — только для ops compare, ops directions и ops report --vs');
    if (a === '--unit' && cmd !== 'log' && cmd !== 'backtest' && cmd !== 'discover' && cmd !== 'calibrate') return fail('--unit — только для ops log, backtest, discover и calibrate --log');
    if (a === '--windows' && cmd !== 'calibrate') return fail('--windows — только для ops calibrate --log');
    // the time zone belongs to the journal only; run flags would mean nothing for a journal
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
    // decimal notation only: "1,5", "1e3", "0x10", spaces are refused (Number('0x10') = 16 would be a silent lie)
    if (!/^-?\d+(\.\d+)?$/.test(val)) return fail(`${a}: «${val}» — не число (десятичная точка, без единиц)`);
    const n = Number(val);
    if (INT_FLAGS.has(a) && !Number.isInteger(n)) return fail(`${a}: нужно целое, получено ${val}`);
    // the engine takes the seed modulo 2^32 (`seed >>> 0`) — 42 and 4294967338 give ONE run while meta would
    // name different ones. Accept only what the engine distinguishes.
    if (a === '--seed' && !(n >= 0 && n <= 0xffffffff)) return fail(`--seed: нужно целое 0…4294967295, получено ${val}`);
    if (!Number.isSafeInteger(Math.trunc(n))) return fail(`${a}: «${val}» вне допустимого диапазона`);
    nums[NUM_FLAGS[a as NumFlag]] = n;
  }
  // validate without --out writes JSON to stdout ("-") — an agent needs no file to check a package;
  // agent commands without --out also write to stdout
  const TO_STDOUT: ReadonlySet<string> = new Set(['validate', 'explain', 'compare', 'diff', 'report', 'readiness', 'directions']);
  if (out === undefined && TO_STDOUT.has(cmd)) out = '-';
  if (out === undefined) return fail('нет пути выхода: --out <result.json>');
  // for readiness the metric, threshold and run flags apply only with --voi (there is a run only then)
  if (voiInterior !== undefined && !voi) return fail('--voi-interior — только вместе с --voi');
  if (cmd === 'readiness' && !voi && (metric !== undefined || nums.minEffect !== undefined)) return fail(`${metric !== undefined ? '--metric' : '--min-effect'} у ops readiness — только вместе с --voi`);
  if (cmd === 'readiness' && voi && (sweep || full)) return fail('ops readiness --voi: --sweep и --full — только для ops run');  if ((cmd === 'validate' || cmd === 'diff' || (cmd === 'readiness' && !voi /* readiness without --voi */)) && (sweep || full || Object.keys(nums).length > 0)) return fail(`ops ${cmd}: флаги прогона не нужны — команда без прогона`);
  if ((cmd === 'explain' || cmd === 'compare' || cmd === 'report' || cmd === 'directions' || cmd === 'visits') && (sweep || full)) return fail(`ops ${cmd}: --sweep и --full — только для ops run`);
  // for report the metric and threshold are about the comparison with a variant; without --vs they mean nothing — refuse rather than ignore
  if (cmd === 'report' && vs === undefined && jointBudget !== undefined) return fail('--joint-budget у ops report — только вместе с --vs <вариант.json>');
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
  // there is one stdout — the report goes there (--out -), the network cannot share it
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
  if (cmd === 'readiness' && voi && positional.length < 1) return fail('ops readiness --voi: нужна база (и, по желанию, файлы вариантов)');
  if (cmd !== 'compare' && cmd !== 'diff' && !(cmd === 'readiness' && voi) /* readiness --voi */ && positional.length !== 1) return fail(`нужен ровно один файл сети, получено ${positional.length}`);
  // an output over the input would erase the network
  if (out !== '-' && positional.some((x) => resolve(x) === resolve(out!))) return fail('--out совпадает с файлом сети — результат стёр бы сеть');
  // fit files must not overwrite the journal, the draft or each other
  for (const [flag, path] of [['--fit-out', fitOut], ['--plot', plot]] as const) {
    if (path === undefined) continue;
    if ([...positional, out, ...(flag === '--plot' && fitOut !== undefined ? [fitOut] : [])].some((x) => resolve(x) === resolve(path))) return fail(`${flag} совпадает с журналом, --out или другим файлом подбора — стёр бы его`);
  }
  if (nums.rep !== undefined && nums.rep < 1) return fail(`--rep: номер повтора с 1, получено ${nums.rep}`);
  if (nums.replications !== undefined && nums.replications < 1) return fail(`--R: нужно ≥ 1, получено ${nums.replications}`);
  if (nums.warmup !== undefined && nums.warmup < 0) return fail(`--warmup: нужно ≥ 0, получено ${nums.warmup}`);
  const extra: Partial<OpsRunArgs> = {
    ...(cmd === 'compare' || cmd === 'diff' ? { nets: positional } : {}),
    ...(voi ? { voi: true, nets: positional } : {}),
    ...(voiInterior !== undefined ? { voiInterior } : {}),
    ...(metric !== undefined ? { metric } : {}), ...(date !== undefined ? { date } : {}), ...(vs !== undefined ? { vs } : {}),
    ...(names ? { names } : {}), ...(noLevers ? { noLevers } : {}), ...(reportLevers ? { reportLevers } : {}), ...(presenceGap ? { presenceGap } : {}), ...(anonymize ? { anonymize } : {}),
    ...(levers !== undefined ? { levers } : {}),
    ...(jointBudget !== undefined ? { jointBudget } : {}),
    ...(variantRanges ? { variantRanges } : {}),
    ...(holdout !== undefined ? { holdout } : {}),
    ...(fitOut !== undefined ? { fitOut } : {}),
    ...(plot !== undefined ? { plot } : {}),
    ...(testWindows !== undefined ? { testWindows } : {}),
    ...(share !== undefined ? { share } : {}),
    ...(fitWeights !== undefined ? { fitWeights } : {}),
  };
  return { ok: true, args: { ...extra, ...(cmd === 'scenes' || cmd === 'log' ? { cmd, template: template! } : {}), ...(cmd !== 'run' && cmd !== 'scenes' && cmd !== 'log' ? { cmd } : {}), ...(logPath !== undefined ? { log: logPath } : {}), ...(netOut !== undefined ? { netOut } : {}), net: positional[0]!, out, full, ...(sweep ? { sweep } : {}), ...(unit !== undefined ? { unit } : {}), ...nums } };
}

/** Heavy result fields — only with `--full`. */
const HEAVY = ['reps', 'ctx', 'timeline'] as const;

export interface SweepRow {
  path: string;
  tag: string;
  base: number;
  /** `lint` — linter load errors at this edge (L005/L006…): the number is computed but describes an overloaded network */
  lo: { value: number; leadP95: number; bottleneck: string | null; lint?: string[] };
  hi: { value: number; leadP95: number; bottleneck: string | null; lint?: string[] };
  /** |p95(max) − p95(min)| — how sensitive the conclusion is to this assumption */
  swing: number;
  /** the bottleneck at the range edge differs from the base — the conclusion "breaks" */
  flips: boolean;
}

export interface OpsRunDoc {
  status: 'ok' | 'rejected' | 'args';
  meta: Record<string, unknown>;
  errors?: string[];
  /**
   * `appointment` — arrivals by appointment: "lateness to plan" per class, folded over replications
   * (the core's `latenessAcrossReps`; only for networks with `source.appointment` / `classes[].appointment`).
   */
  result?: Partial<SandboxRunResult> & { appointment?: AppointmentMetrics[] };
  /** sweep over ranges; sorted by `swing` (the strongest assumption first) */
  sweep?: SweepRow[];
  /** machine-readable linter findings (code, path, hint) — the errors that caused the refusal */
  issues?: LintIssue[];
  /** linter warnings, and the run deadlock (`E_DEADLOCK`) */
  warnings?: Array<LintIssue | OpsIssue>;
}

/**
 * A run deadlock is not silent in the CLI either. The core puts `deadlock` into every replication where the flow
 * stalled for good; here it becomes one warning per run (how many replications stalled, the steps and the first
 * moment). It is added to the other warnings, the envelope shape does not change; without a deadlock the output is unchanged.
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
 * Seed, R and window go through the store SETTERS (like the UI fields), then are READ BACK.
 * A setter may refuse (window shorter than MIN_OBSERVED_WINDOW, a calculation in progress) — then the
 * store keeps the old value and the run would silently use something other than what was asked.
 */
function applyRunSettings(want: { seed: number; replications: number; warmup: number; horizon: number }, explicitR = true): string | null {
  const st = useSandboxStore.getState();
  st.setSeed(want.seed);
  // without --R — like the ▶ button (precision top-up); with --R — exactly that many replications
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
 * "The number has no mark" for every number is 20–40 lines of noise in each `ops run`. In the run output it is one
 * line with a count and the paths in `paramIds`; itemised output is in `ops validate`.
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

/** Run of one scene. Free of the file system: network text in, document out. */
export async function opsRunScene(
  textIn: string,
  file: string,
  a: OpsRunArgs,
  /**
   * The linter gate with refusal applies ONLY to the `ops run` command. scenes / optimize / calibrate / backtest call
   * this same function on candidates: one overloaded lever would otherwise bring down the whole search (evals=0, no table).
   */
  /**
   * `departmentsLog` — for a model with departments the main run writes a visit journal (accounting only); the
   * departments section (`departmentsRun`) takes it instead of running the same replications again. explain / report only.
   */
  opts: { lintGate?: boolean; firstReplication?: number; departmentsLog?: boolean } = {},
): Promise<{ code: 0 | 1 | 2; doc: OpsRunDoc }> {
  clearDepartmentsRun();
  if ((opts.firstReplication ?? 0) === 0) return opsRunSceneAt(textIn, file, a, opts);
  // the executor with shifted replication numbers is for this run only; afterwards (also on refusal / exception) the
  // regular one is restored, otherwise the next run of the process (calculator, comparison) would use shifted replications
  try {
    return await opsRunSceneAt(textIn, file, a, opts);
  } finally {
    setRepExecutorFactory(() => cliRepExecutor(), CLI_BUDGET_PARALLEL); // CLI pool or the sync executor
  }
}

/**
 * Executor of the main run with a visit journal (accounting only). If the journal exceeds the engine limit, this
 * replication goes without a journal (the section then runs the replications itself and refuses); the run does not fail.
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
   * The UI event budget is "per wave of workers": 2M × min(pool, R), pool = min(8, cores − 1) (main.tsx).
   * Without the same multiplier the CLI would refuse networks that the ▶ button runs on THE SAME machine.
   * Replications go one at a time (syncExecutor): the numbers do not depend on the executor
   * (own RNG per replication).
   */
  const pool = CLI_BUDGET_PARALLEL;
  /*
   * Recheck top-up — replications from number `firstReplication` (R replications of the run = numbers first…first+R−1).
   * The replication number selects its RNG stream, so replication k here is the same as replication k of a batch from scratch.
   */
  const first = opts.firstReplication ?? 0;
  // executor — the CLI pool (`--workers`) or syncExecutor; the replication number sets the seed — the numbers are the same
  const baseExec = cliRepExecutor();
  setRepExecutorFactory(() => (first > 0 ? { parallel: baseExec.parallel, run: (cfg, run) => baseExec.run(cfg, { ...run, replication: (run.replication ?? 0) + first }) } : baseExec), pool);
  meta['budgetParallel'] = pool;
  const st0 = useSandboxStore.getState();
  // a previous challenge in this process would replace the source of the imported network
  if (st0.challenge !== null) st0.exitChallenge();

  // a 1.0 package is the same input as for validate (so "validate ok, run — wrong file kind" cannot happen)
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
  // a refusal is detected not only by "⛔": an early import exit with another text (replacement cancelled,
  // diagnosis lock) would leave the PREVIOUS network, and the CLI would run it
  if (afterImport.message.startsWith('⛔') || afterImport.net === netBefore) {
    return { code: 1, doc: { status: 'rejected', meta, errors: [afterImport.message] } };
  }
  // import warnings go to the output as a list (what was not loaded from the file)
  const { warnings } = importSandbox(text);
  meta['importWarnings'] = warnings;
  meta['netHash'] = hashNetwork(toNetworkCfg(afterImport.net));

  const settingsError = applyRunSettings(want, a.replications !== undefined);
  if (settingsError !== null) return { code: 2, doc: { status: 'args', meta, errors: [settingsError] } };

  const errors = useSandboxStore.getState().issues.filter((i) => i.severity === 'error').map((i) => i.text);
  if (errors.length > 0) return { code: 1, doc: { status: 'rejected', meta, errors } };
  // contract linter — overload (ρ ≥ 1) is no longer "ok" (λ=9 at ρ=1.8 used to come out as a p50 number).
  // Only with `lintGate` (the run command); where ρ is unreliable the linter gives L014 and does not block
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

  // visit journal in the main run — only for models with departments, only replications from zero (the ones the section runs)
  const logNet = opts.departmentsLog === true && first === 0 && hasDepartments(useSandboxStore.getState().net) ? useSandboxStore.getState().net : null;
  if (logNet === null) await useSandboxStore.getState().run();
  else {
    setRepExecutorFactory(() => loggingExecutor, pool);
    try { await useSandboxStore.getState().run(); } finally { setRepExecutorFactory(() => cliRepExecutor(), pool); }
  }
  const done = useSandboxStore.getState();
  if (done.result === null) return { code: 1, doc: { status: 'rejected', meta, errors: [done.message] } };
  if (logNet !== null) {
    // journals move from the replication results into separate memory (replication results keep their shape, `--full` is bit-for-bit)
    const logs: RepLogs[] = done.result.reps.map((r) => {
      const l: RepLogs = r.eventLog !== undefined ? { eventLog: r.eventLog, ...(r.eventLogOpen !== undefined ? { eventLogOpen: r.eventLogOpen } : {}) } : {};
      delete r.eventLog;
      delete r.eventLogOpen;
      return l;
    });
    primeDepartmentsRun(logNet, want, done.result.reps, logs);
  }
  meta['sloThreshold'] = done.sloThreshold;
  // the header has the actually computed replications (without --R the run tops up precision)
  meta['replications'] = done.result.replications;
  const baseResult = done.result;
  const dead = deadlockIssue(baseResult.reps);
  const runWarnings: Array<LintIssue | OpsIssue> = dead !== undefined ? [...lintWarnings, dead] : lintWarnings;
  // arrivals by appointment: folded from RAW replications before `reps` is cut as heavy
  const appointment = latenessAcrossReps(baseResult.reps);
  const result: NonNullable<OpsRunDoc['result']> = { ...baseResult, ...(appointment !== undefined ? { appointment } : {}) };
  if (!a.full) for (const k of HEAVY) delete (result as Record<string, unknown>)[k];
  if (a.sweep !== true) return { code: 0, doc: { status: 'ok', meta, result, ...(runWarnings.length > 0 ? { warnings: runWarnings } : {}) } };

  /*
   * Sweep over ranges. The same path as the base run (import → same seed/R/window → run),
   * with one number at a range edge. Common random numbers (same seed) — the difference comes from
   * the assumption, not from noise.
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
  // a range edge is not gated by the linter — overload at an edge would look like an ordinary number; the row is flagged, not blocked
  const lintAt = (net: typeof baseNet): { lint?: string[] } => { const c = edgeLoadErrors(net); return c.length > 0 ? { lint: c } : {}; };
  // a transition share with a range is a row with a tag like other numbers; a non-shiftable one (shares by class) goes to sweepErrors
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
  // NaN in the swing (no data) goes to the end instead of breaking the sort
  rows.sort((x, y) => (Number.isFinite(y.swing) ? y.swing : -1) - (Number.isFinite(x.swing) ? x.swing : -1));
  // the store is back on the base network (otherwise a network at a range edge would stay in the same process)
  useSandboxStore.getState().importJson(exportSandbox(baseNet, done.positions));
  meta['sweepBaseBottleneck'] = baseBottleneck;
  if (errs.length > 0) meta['sweepErrors'] = errs;
  return { code: 0, doc: { status: 'ok', meta, result, sweep: rows, ...(runWarnings.length > 0 ? { warnings: runWarnings } : {}) } };
}

/** NaN/±∞ would silently become null in JSON — written as strings so that "no data" does not read as zero. */
export function toJson(doc: unknown): string {
  return JSON.stringify(doc, (_k, v: unknown) => (typeof v === 'number' && !Number.isFinite(v) ? String(v) : v), 2) + '\n';
}

export function writeAtomic(path: string, text: string): void {
  const tmp = `${path}.tmp-${process.pid}`;
  writeFileSync(tmp, text, 'utf-8');
  try { renameSync(tmp, path); } catch (e) { try { unlinkSync(tmp); } catch { /* already gone */ } throw e; }
}

/** "-" means stdout for ALL commands (not a file named "-" in the current directory). */
export function putOut(out: string, text: string, stdout: (s: string) => void): void {
  if (out === '-') stdout(text);
  else writeAtomic(out, text);
}

/** The output path is usable: not a directory, the parent directory exists. null — usable. */
export function outPathError(out: string): string | null {
  try { if (statSync(out).isDirectory()) return tr(`--out указывает на каталог: ${out}`, `--out points to a directory: ${out}`); } catch { /* no file — fine */ }
  const noDir = (): string => tr(`--out: нет каталога ${dirname(resolve(out))}`, `--out: no directory ${dirname(resolve(out))}`);
  try { if (!statSync(dirname(resolve(out))).isDirectory()) return noDir(); } catch {
    return noDir();
  }
  return null;
}

/** "unreadable" — the envelope has the file name and the OS code, no absolute path (as in the agent commands) */
export function readIssue(file: string, e: unknown): OpsIssue {
  const why = (e as { code?: unknown }).code;
  return issue('E_READ', tr(`файл «${basename(file)}» не читается${typeof why === 'string' ? ` (${why})` : ''}`, `file "${basename(file)}" is not readable${typeof why === 'string' ? ` (${why})` : ''}`));
}

/**
 * Envelope of an older command → --out (file or stdout). Exit code = `doc.code`; 3 — not written.
 * `headline` — the command's own summary (backtest: "similar / not similar"); printed as the FIRST log line,
 * before the generic "ops: … — ok" line. stdout (the envelope) does not change.
 */
export function emitEnvelope(doc: OpsDoc, out: string, log: (s: string) => void, stdout: (s: string) => void, headline?: string): number {
  try { putOut(out, toJson(doc), stdout); } catch (e) { log(`ops: результат не записан в ${out}: ${e instanceof Error ? e.message : String(e)}`); return 3; }
  if (headline !== undefined) log(headline);
  log(`ops: ${doc.meta.tool} — ${doc.status}${doc.errors.length > 0 ? `: ${doc.errors.map((x) => `${x.code} ${x.text}`).join(' | ')}` : ''}`);
  return doc.code;
}

/**
 * A command whose --out is a FILE artefact (a network: discover, log, variant). The artefact goes to --out, the
 * envelope to stdout; with `--out -` the artefact travels inside the envelope (`result.net`) since there is one stdout.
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

/** `ops run` document → envelope. Refusals are folded the same way as in the agent commands (`fromRunRefusal`). */
export function runEnvelope(code: 0 | 1 | 2, doc: OpsRunDoc): OpsDoc {
  if (code !== 0 || doc.result === undefined) return fromRunRefusal('run', { code, doc });
  return envelope('ok', opsMeta('run', { ...doc.meta, tool: 'ops run' }), [], (doc.warnings ?? []) as OpsIssue[], { ...doc.result, ...(doc.sweep !== undefined ? { sweep: doc.sweep } : {}) });
}

/* ── ops validate ───────────────────────────────────────────────────────── */

export interface ValidateDoc {
  status: 'ok' | 'invalid';
  /** exit code in the document itself — as in the envelope of the other commands */
  code: 0 | 1;
  meta: { tool: 'ops validate'; engine: string; contract: string; file: string; input: 'package' | 'sandbox-net-0.x' | 'unknown' };
  errors: LintIssue[];
  warnings: LintIssue[];
  /** for `ok` — what was checked (envelope: `ok` always has a result) */
  result?: { input: 'package' | 'sandbox-net-0.x' | 'unknown' };
}

/** Check without a run: a 1.0 package as is; a 0.x designer file via migration. Pure: text → document. */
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
    // a lever dropped by the 0.x import (no id / price / edits) is reported, not silent: it will not get into the package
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
    // "unreadable" — an `error` envelope with code 2 (not just a stderr line and code 1 like "invalid")
    log(`ops: файл не читается: ${e instanceof Error ? e.message : String(e)}`);
    return emitEnvelope(envelope('error', opsMeta('validate', { file: basename(a.net) }), [readIssue(a.net, e)]), a.out, log, stdout);
  }
  const { code, doc } = opsValidate(text, a.net);
  try { putOut(a.out, toJson(doc), stdout); } catch (e) { log(`ops: отчёт не записан в ${a.out}: ${e instanceof Error ? e.message : String(e)}`); return 3; }
  log(`ops: validate ${doc.meta.file} — ${doc.status}: ошибок ${doc.errors.length}, предупреждений ${doc.warnings.length}`);
  return code;
}

/**
 * Entry point: argv without `node` and the script name. Returns the exit code.
 * `--lang ru|en` (or `NERCY_LANG`) sets the language of the human text for the duration of the call (`@ops/core` i18n).
 */
export async function opsMain(
  argv: readonly string[],
  log: (s: string) => void = (s) => process.stderr.write(s + '\n'),
  stdout: (s: string) => void = (s) => process.stdout.write(s),
  /** threads of the replication pool without the flag and `OPS_WORKERS` (CLI entry — auto; tests — 1) */
  mainOpts: { defaultWorkers?: number | 'auto'; pooled?: boolean } = {},
): Promise<number> {
  if (mainOpts.pooled === true) return opsMainBody(argv, log, stdout, mainOpts);
  // a nested call (ops draft / ops view run other commands through opsMain) inherits the caller's language unless its
  // argv says otherwise; only the outermost call reads NERCY_LANG
  const l = takeLang(argv, langDepth > 0 ? getLang() : process.env['NERCY_LANG']);
  if ('error' in l) { log(`ops: ${l.error}`); return 2; }
  const prev = getLang();
  setLang(l.lang);
  langDepth++;
  try { return await opsMainBody(l.argv, log, stdout, mainOpts); } finally { langDepth--; setLang(prev); }
}

/** how many opsMain calls are in progress: > 0 means the current call is nested and inherits the language */
let langDepth = 0;

async function opsMainBody(
  argv: readonly string[],
  log: (s: string) => void,
  stdout: (s: string) => void,
  mainOpts: { defaultWorkers?: number | 'auto'; pooled?: boolean },
): Promise<number> {
  // --workers n|auto / OPS_WORKERS — replication pool for the whole call; the numbers do not depend on the thread count
  if (mainOpts.pooled !== true) {
    const { takeWorkers } = await import('./ops-workers.js');
    const wk = takeWorkers(argv, process.env['OPS_WORKERS'], mainOpts.defaultWorkers ?? 1);
    if (typeof wk === 'string') { log(`ops: ${wk}`); return 2; }
    argv = wk.argv;
    if (wk.n > 1) {
      const { useSimPool } = await import('./sim-pool.js');
      // threads start on the first job (`--help`, validate — no pool); logged when started
      const pool = await useSimPool(wk.n, { onStart: (n, engine) => log(tr(`ops: повторы — ${n} потоков (--workers ${wk.spec}, движок ${engine === 'bundle' ? 'собран' : 'tsx'}; числа те же, что подряд)`, `ops: replications on ${n} threads (--workers ${wk.spec}, engine ${engine === 'bundle' ? 'bundled' : 'tsx'}; the numbers are the same as sequential)`)) });
      try { return await opsMain(argv, log, stdout, { pooled: true }); } finally {
        // a thread crashed (memory) — its replications were finished here, the numbers are the same; say why it was slower
        if (pool !== null && pool.fallbacks > 0) log(tr(`ops: ${pool.fallbacks} повтор(ов) досчитано в главном потоке — поток пула упал (нехватка памяти?); числа те же`, `ops: ${pool.fallbacks} replication(s) finished in the main thread; a pool thread crashed (out of memory?); the numbers are the same`));
        await useSimPool(1);
      }
    }
  }
  // help and version — for an agent, without a file and without "a command was expected as the first word"
  if (argv.length === 1 && (argv[0] === '--help' || argv[0] === '-h' || argv[0] === 'help')) { stdout(OPS_USAGE + '\n'); return 0; }
  if (argv.length === 1 && argv[0] === '--version') { stdout(JSON.stringify({ engine: ENGINE_VERSION, contract: CONTRACT_VERSION }) + '\n'); return 0; }
  // separate names are aliases (`sweep` = run --sweep, `check-history` = backtest), one logic;
  // `ops sweep --help` prints help; `--sweep` is not duplicated for the alias
  // `ops judge --help` / `ops judge <sub> --help` — the judge usage, not the general one (ops-judge.ts)
  if (argv[0] === 'judge') return (await import('./ops-judge.js')).opsJudgeMain(argv, log, stdout);
  // v5 diagnostics: what works by itself, signs of breakage, rescan — own usage and argument parsing (ops-signals.ts)
  if (argv[0] === 'scan' || argv[0] === 'signals' || argv[0] === 'rescan' || argv[0] === 'answers') return (await import('./ops-signals.js')).opsSignalsMain(argv, log, stdout);
  if (argv[0] === 'connect') return (await import('./ops-connect.js')).opsConnectMain(argv, log, stdout);
  if (argv.length === 2 && (argv[1] === '--help' || argv[1] === '-h')) { stdout(OPS_USAGE + '\n'); return 0; }
  // funnel and staff modules — own argument parsing in ops-funnel.ts
  if (argv[0] === 'funnel' || argv[0] === 'staff-dynamics') return (await import('./ops-funnel.js')).opsModulesMain(argv, log, stdout);
  // 0.x → 1.0 package with unit, currency, .meta.json marks, departments draft
  if (argv[0] === 'migrate') return (await import('./ops-migrate.js')).opsMigrateMain(argv, log, stdout);
  // shift-bot journal → step times; forward forecast checked against the journal — own argument parsing
  if (argv[0] === 'calibrate-journal') return (await import('./ops-calibrate-journal.js')).opsCalibrateJournalMain(argv, log, stdout);
  if (argv[0] === 'forecast') return (await import('./ops-forecast.js')).opsForecastMain(argv, log, stdout);
  // judgments (person/agent forecasts on yes/no events) — Python-compatible chain, own argument parsing (ops-judge.ts)
  if (argv[0] === 'judge') return (await import('./ops-judge.js')).opsJudgeMain(argv, log, stdout);
  // raw client export → generic event journal — own argument parsing
  if (argv[0] === 'import') return (await import('./ops-import.js')).opsImportMain(argv, log, stdout);
  if (argv[0] === 'draft') return (await import('./ops-draft.js')).opsDraftMain(argv, log, stdout); // raw file → draft in one command
  if (argv[0] === 'priors') return (await import('./ops-priors.js')).opsPriorsMain(argv, log, stdout); // industry priors
  if (argv[0] === 'twin') return (await import('./ops-twin.js')).opsTwinMain(argv, log, stdout); // live twin
  // field questions and answer import — own argument parsing (ops-field.ts)
  if (argv[0] === 'field-questions' || argv[0] === 'field-answers') return (await import('./ops-field.js')).opsFieldMain(argv, log, stdout);
  // service-time shape from ops discover --fit-out → into the model — own argument parsing
  if (argv[0] === 'apply-fit') return (await import('./ops-apply-fit.js')).opsApplyFitMain(argv, log, stdout);
  // owner page — ops report … --onepager (own argument parsing, logic/owner-page.ts)
  if (argv[0] === 'report' && argv.includes('--onepager')) return (await import('./ops-onepager.js')).opsOnePagerMain(argv, log, stdout);
  // "put an AI agent on step X" — variant versus base, verdict and agent assumptions (ops-agent-step.ts)
  if (argv[0] === 'agent-step') return (await import('./ops-agent-step.js')).opsAgentStepMain(argv, log, stdout);
  // risks per node and the price of chaos — own argument parsing (ops-risks.ts)
  if (argv[0] === 'risks') return (await import('./ops-risks.js')).opsRisksMain(argv, log, stdout);
  // the "train/replace the slow one" variant at a pool step (or a lever with a price) — for ops compare
  if (argv[0] === 'slow') return (await import('./ops-slow.js')).opsSlowMain(argv, log, stdout);
  // money layers by the engine — bypass (track vs ban), ABC of classes and routes, cash cycle
  if (argv[0] === 'money') return (await import('./ops-money.js')).opsMoneyMain(argv, log, stdout);
  // conversational entry — owner's utterance → ops commands (whitelist) → confirmation → retelling
  if (argv[0] === 'ask') return (await import('./ops-ask.js')).opsAskMain(argv, log, stdout);
  // client-facing lab — knob grid → static page (ops-lab.ts, logic/lab.ts)
  if (argv[0] === 'lab') return (await import('./ops-lab.js')).opsLabMain(argv, log, stdout);
  // variant search over levers with a recommendation gate — own argument parsing (ops-search.ts)
  if (argv[0] === 'search') return (await import('./ops-search.js')).opsSearchMain(argv, log, stdout);
  // where to put an agent / a script / formalize the process first — own argument parsing (ops-agent-fit.ts)
  if (argv[0] === 'agent-fit') return (await import('./ops-agent-fit.js')).opsAgentFitMain(argv, log, stdout);
  // the founder's picture in the browser — local read-only server over the workspace (ops-view.ts)
  if (argv[0] === 'view') return (await import('./ops-view.js')).opsViewMain(argv, log, stdout);
  // founder's-agent loop: create a workspace / the "where are we" report (docs/agent/INTERFACE.md)
  // evidence of informal functions from interviews and Telegram chats (ops-intake.ts, logic/intake.ts)
  if (argv[0] === 'intake') return (await import('./ops-intake.js')).opsIntakeMain(argv, log, stdout);
  if (argv[0] === 'start') return (await import('./ops-start.js')).opsStartMain(argv, log, stdout);
  if (argv[0] === 'next') return (await import('./ops-next.js')).opsNextMain(argv, log, stdout);
  // control cases: blind package, seals, strip scoring and verdict (ops-control.ts, control-score.ts)
  if (argv[0] === 'control') return (await import('./ops-control.js')).opsControlMain(argv, log, stdout);
  if (argv[0] === 'sweep') argv = ['run', ...argv.slice(1).filter((x) => x !== '--sweep'), '--sweep'];
  else if (argv[0] === 'check-history') argv = ['backtest', ...argv.slice(1)];
  // inventory and project modules — own argument parsing and input (not a network), same envelope
  if (argv[0] === 'inventory' || argv[0] === 'project') {
    const { opsModulesMain } = await import('./ops-modules.js');
    return opsModulesMain(argv, log, stdout);
  }
  /**
   * An argument error in any command — agent commands, validate and the older ones — yields the same envelope (file
   * or stdout); `meta.tool` is the command, not "ops run".
   */
  const agentArgsError = (cmd: string, out: string | undefined, error: string): number => {
    const meta = (ALL_CMDS as readonly string[]).includes(cmd) ? opsMeta(cmd) : { ...opsMeta('run'), tool: 'ops' };
    const json = toJson(envelope('error', meta, [issue('E_ARGS', error)]));
    if (out === undefined || out === '-') stdout(json);
    else { try { writeAtomic(out, json); } catch { /* nowhere to write — exit code 2 anyway */ } }
    return 2;
  };
  const p = parseOpsArgs(argv);
  if (!p.ok) {
    log(`ops: ${p.error}\n${OPS_USAGE}`);
    return agentArgsError(argv[0] ?? 'run', p.out, p.error);
  }
  // nowhere to write the output — say so BEFORE the run, not after a minute of computing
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
    // money on findings — the most expensive first; total and CI over replications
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
      // losses — the same formula and prices as the money screen and the report (losses.ts)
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
/* ── scenes over a template ───────────────────────────────────────────── */

export interface SceneRow {
  name: string;
  coords: Record<string, string>;
  status: 'ok' | 'rejected' | 'args';
  leadP50?: number;
  leadP95?: number;
  throughput?: number;
  bottleneck?: string | null;
  /** main wait cause at the bottleneck */
  bottleneckWait?: string | null;
  errors?: string[];
  /**
   * Deadlock of a scene run (`E_DEADLOCK`, as in `ops run`) — without it a stalled network would read as "low flow".
   * Present only on a deadlock (otherwise rows are unchanged).
   */
  warnings?: OpsIssue[];
}

/** Run of a scene set: each along the same path as `ops run` (same seed/R/window). */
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

/** shape fit file (`ops discover --fit-out`) */
export interface FitsDoc { meta: Record<string, unknown>; steps: StepFitRow[]; /** arrival evenness (hours of day / days of week / types by hour) */ arrival: ArrivalTest[]; /** presence of journal people by hour of week (steps in hours) — for apply-fit --to-pool */ presence?: PresenceResult[] }

/* ── hold-out sample — report lines ─────────────────────────────────── */

/**
 * Prefixes of the discover report lines that `ops draft` sorts into "from data" and "assumptions" (the envelope
 * carries the report as text lines only). Producer and reader use these pairs, so the sorting works in both languages.
 */
export const DISCOVER_LINE = {
  train: ['числа — по', 'numbers are from'],
  journal: ['журнал', 'journal'],
  step: ['шаг «', 'step "'],
  edge: ['связь ', 'edge '],
  change: ['✓ ', '✓ '],
  assumption: ['допущение: ', 'assumption: '],
} as const satisfies Record<string, TextPair>;
/** a discover report line that states what came from the data (the draft report's "from data") */
export const isDiscoverDataLine = (l: string): boolean => (['train', 'journal', 'step', 'edge', 'change'] as const).some((k) => startsWithPair(l, DISCOVER_LINE[k]));

/** What was taken for the model numbers (log / discover). */
export function trainLine(sp: LogSplit, iso: boolean, originSec: number): string {
  return tr(`числа — по ОБУЧАЮЩЕЙ части журнала: ${sp.trainCases} заявок, поступивших до ${cutLabel(sp, iso, originSec)}; `
    + `последние ${(sp.holdout * 100).toFixed(0)}% окна (${sp.testCases} заявок) отложены для ops backtest --holdout ${sp.holdout}`,
    `numbers are from the TRAINING part of the journal: ${sp.trainCases} items that arrived before ${cutLabel(sp, iso, originSec)}; `
    + `the last ${(sp.holdout * 100).toFixed(0)}% of the window (${sp.testCases} items) are held out for ops backtest --holdout ${sp.holdout}`);
}

/** What the check ran on (backtest). */
export function testLine(sp: LogSplit, iso: boolean, originSec: number): string {
  return `сверка — только по ОТЛОЖЕННОЙ части журнала: ${sp.testCases} заявок, поступивших с ${cutLabel(sp, iso, originSec)} (последние ${(sp.holdout * 100).toFixed(0)}% окна); `
    + `${sp.trainCases} ранних заявок не сверяются — по ним строилась схема${sp.straddling > 0 ? `; ${sp.straddling} из них ещё в работе после среза (заняты, но в сверке не видны)` : ''}`;
}

/* ── model draft from a journal ──────────────────────────────────────── */

/** visits with restored times (the "restored" column), total and per step */
export interface RestoredCount { n: number; of: number; bySteps: Record<string, { n: number; of: number; fields: string[] }> }

export function restoredCount(records: readonly LogRecord[]): RestoredCount | undefined {
  const by: RestoredCount['bySteps'] = {};
  let n = 0;
  for (const r of records) {
    // milestone visits (--spans) are not "planned or entered after the fact" — discover reports them separately
    if (isSpanRecord(r)) continue;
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
const RESTORED_WORD_EN: Record<string, string> = { arrival: 'arrival', start: 'taken', end: 'finished' };
export function restoredLine(c: RestoredCount): string {
  const W = getLang() === 'en' ? RESTORED_WORD_EN : RESTORED_WORD;
  const steps = Object.entries(c.bySteps).map(([k, v]) => tr(`«${k}» ${v.n} из ${v.of}`, `"${k}" ${v.n} of ${v.of}`) + ` (${v.fields.map((f) => W[f] ?? f).join(', ')})`).join('; ');
  return tr(`⚠ ${c.n} из ${c.of} визитов с восстановленными временами (плановые или вписанные задним числом, не замер) — черновик построен в том числе по ним, а калибровка (calibrate-journal) их исключает; по шагам: ${steps}`,
    `⚠ ${c.n} of ${c.of} visits have restored times (planned or entered after the fact, not measured); the draft is built on them too, while calibration (calibrate-journal) excludes them; by step: ${steps}`);
}

/** presence of people from journal traces (as in ops log) — only if the journal has a performer */
function fitPresence(records: readonly LogRecord[], clock: { unitSec: number; iso: boolean; originSec: number; tzOffsetH: number }): { presence?: PresenceResult[] } {
  if (!records.some((r) => r.resource !== undefined)) return {};
  // no spread — on hundreds of thousands of rows Math.min(...) throws RangeError
  let from = Infinity; let to = -Infinity;
  for (const r of records) { from = Math.min(from, r.arrival); to = Math.max(to, r.arrival, r.start ?? -Infinity, r.end ?? -Infinity); }
  if (!(to - from >= 24 * 3600)) return {};
  return { presence: presenceFromLog(records, { from, to }, clock) };
}

/** The draft is always written (it is material for a human to edit); validation errors go to the report and exit code 1. */
export function opsDiscoverApply(csv: string, a: OpsRunArgs): { code: 0 | 1; netText?: string; report: string[]; fits?: { doc: FitsDoc; svg: string }; restored?: RestoredCount } {
  const report: string[] = [];
  let parsed;
  try { parsed = parseLog(csv, a.unit !== undefined ? { timeUnit: a.unit } : {}); } catch (e) { return { code: 1, report: [tr(tr(`журнал не разобран: ${e instanceof Error ? e.message : String(e)}`, `the journal is not parsed: ${e instanceof Error ? e.message : String(e)}`), `journal not parsed: ${e instanceof Error ? e.message : String(e)}`)] }; }
  if (parsed.records.length === 0) return { code: 1, report: [tr('в журнале нет ни одной распознанной строки — черновик строить не из чего', 'the journal has no recognized row: nothing to build a draft from')] };
  if (parsed.unrecognized.length > 0) report.push(tr(`⚠ не разобрано строк: ${parsed.unrecognized.length} из ${parsed.totalRows}`, `⚠ rows not parsed: ${parsed.unrecognized.length} of ${parsed.totalRows}`));
  if (parsed.mapping.unmapped.length > 0) report.push(tr(`⚠ колонки не распознаны и не использованы: ${parsed.mapping.unmapped.map((u) => `«${u.title}»`).join(', ')}`, `⚠ columns not recognized and not used: ${parsed.mapping.unmapped.map((u) => `"${u.title}"`).join(', ')}`));
  let records = parsed.records;
  let dSplit: LogSplit | undefined;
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
  report.push(tr(`журнал${a.holdout !== undefined ? ' (обучающая часть)' : ''}: ${records.length} записей, ${r.cases} заявок; вход — «${r.entries[0]!.node}»`,
    `journal${a.holdout !== undefined ? ' (training part)' : ''}: ${records.length} records, ${r.cases} items; entry: "${r.entries[0]!.node}"`));
  // restored times (planned, entered after the fact) are not measurements; the draft is built on them too — say so
  const restored = restoredCount(records);
  if (restored !== undefined) report.push(restoredLine(restored));
  for (const s of r.steps) {
    const mean = Number.isFinite(s.serviceMean) ? s.serviceMean.toFixed(2) : '—';
    report.push(tr(`шаг «${s.id}»: ${s.visits} визитов, ${s.between === true ? 'время между отметками (ожидание включено, не чистая работа)' : 'работа'} ${mean} ч (cv ${s.serviceCv.toFixed(2)}), одновременно до ${s.servers}`,
      `step "${s.id}": ${s.visits} visits, ${s.between === true ? 'time between marks (waiting included, not pure work)' : 'work'} ${mean} h (cv ${s.serviceCv.toFixed(2)}), up to ${s.servers} at once`));
  }
  for (const e of r.edges) report.push(tr(`связь ${e.from} → ${e.to}: ${(e.share * 100).toFixed(0)}% (${e.n} переходов)`, `edge ${e.from} → ${e.to}: ${(e.share * 100).toFixed(0)}% (${e.n} transitions)`));
  const rare = r.rare.slice(0, 6).map((e) => `${e.from}→${e.to} ×${e.n}`).join(', ') + (r.rare.length > 6 ? '…' : '');
  if (r.rare.length > 0) report.push(tr(`⚠ редкие переходы не в схеме: ${rare}`, `⚠ rare transitions not in the scheme: ${rare}`));
  for (const c of r.changes) report.push(`✓ ${c}`);
  for (const w of r.warnings) report.push(`⚠ ${w}`);
  for (const x of r.assumptions) report.push(`${trp(DISCOVER_LINE.assumption)}${x}`);
  for (const e of r.errors) report.push(`⛔ ${e}`);
  if (r.errors.length > 0) report.push(tr('черновик записан, но не проходит проверку схемы — поправьте перечисленное', 'the draft is written but does not pass the scheme check: fix what is listed'));
  let fits: { doc: FitsDoc; svg: string } | undefined;
  if (a.fitOut !== undefined || a.plot !== undefined) {
    // the same records as for the draft (with --holdout — the training part only);
    // with journal hours — otherwise the "by hour of day" split is skipped; heterogeneity warnings are separate lines (envelope warnings)
    const sf = stepFits(records, 3600, clock);
    for (const row of sf.rows) report.push(...fitLines(row));
    // arrival evenness; the discover draft carries a profile by hour of week (overall or per job type)
    const arrival = arrivalTests(records, clock);
    const hasProfile = d.net.source.profile !== undefined || hasClassProfile(d.net);
    for (const t of arrival) { const l = arrivalLine(t, hasProfile); if (l !== undefined) report.push(l); }
    report.push(trp(DISCOVER_LINE.assumption) + tr('в черновике среднее и cv времени работы, форма разброса не меняется; перенести подобранную форму в схему — ops apply-fit <черновик.json> --fits <формы.json> --out <модель.json>',
      'the draft has the mean and cv of work time, the spread shape is not changed; to move the fitted shape into the scheme: ops apply-fit <draft.json> --fits <shapes.json> --out <model.json>'));
    const part = a.holdout !== undefined ? tr(`обучающая часть журнала (последние ${(a.holdout * 100).toFixed(0)}% отложены)`, `training part of the journal (the last ${(a.holdout * 100).toFixed(0)}% held out)`) : tr('весь журнал', 'the whole journal');
    fits = {
      doc: { meta: { tool: 'ops discover --fit-out', engine: ENGINE_VERSION, file: basename(a.net), part, ...(a.holdout !== undefined ? { holdout: a.holdout } : {}), unit: 'ч', criterion: 'AIC; KS α = 0.05 — проверка «не отвергается»' }, steps: sf.rows, arrival, ...fitPresence(records, clock) },
      svg: fitsSvg(sf.fits, tr(`Время работы по шагам: журнал против подобранной формы — ${part}`, `Work time by step: journal vs the fitted shape, ${part}`)),
    };
  }
  // the split goes into the network; backtest on it checks only the late part
  if (dSplit !== undefined) d.net.logSplit = splitMark(dSplit, parsed.timeMode === 'iso', parsed.originSec, cutLabel(dSplit, parsed.timeMode === 'iso', parsed.originSec), a.unit);
  return { code: r.errors.length > 0 ? 1 : 0, netText: exportSandbox(d.net), report, ...(fits !== undefined ? { fits } : {}), ...(restored !== undefined ? { restored } : {}) };
}

/**
 * Journal report (lines with ⚠ / ⛔ / ✓) → envelope. Code 0 — ok, report lines in `result.report`, ⚠ lines are
 * warnings; code 1 — invalid: ⛔ lines (or the whole report if there are none) are `code` errors.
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
  // the shape fit (--fit-out / --plot) must also be written in envelope mode
  try {
    if (r.fits !== undefined && a.fitOut !== undefined) { writeAtomic(a.fitOut, toJson(r.fits.doc as never)); log(tr(`ops: подбор формы → ${a.fitOut}`, `ops: shape fit → ${a.fitOut}`)); }
    if (r.fits !== undefined && a.plot !== undefined) { writeAtomic(a.plot, r.fits.svg); log(tr(`ops: график «журнал против формы» → ${a.plot}`, `ops: plot "journal vs shape" → ${a.plot}`)); }
  } catch (e) { log(tr(`ops: подбор формы не записан: ${e instanceof Error ? e.message : String(e)}`, `ops: the shape fit is not written: ${e instanceof Error ? e.message : String(e)}`)); return 3; }
  log(a.holdout !== undefined
    ? tr(`ops: черновик схемы → ${a.out} (проверьте и поправьте; затем ops backtest --holdout ${a.holdout} на том же журнале — сверка на отложенной части)`,
      `ops: scheme draft → ${a.out} (check and fix it; then ops backtest --holdout ${a.holdout} on the same journal checks the held-out part)`)
    : tr(`ops: черновик схемы → ${a.out} (проверьте и поправьте; черновик построен по ВСЕМУ журналу — сверка на нём же ничего не докажет: ops discover --holdout, затем ops backtest --holdout)`,
      `ops: scheme draft → ${a.out} (check and fix it; the draft is built on the WHOLE journal, a check on the same journal proves nothing: ops discover --holdout, then ops backtest --holdout)`));
  return r.code;
}

/* ── checking the model against the past ────────────────────────────── */

/**
 * Run window = journal length (in model units, hours): the model looks at the same span as the past.
 * An explicit --horizon for backtest is not silently accepted — the journal sets the window.
 * The input may be a 1.0 model package (as for ops next --log) or a 0.x designer file.
 * A checked window shorter than the engine's minimum observed window (MIN_OBSERVED_WINDOW, model hours) is refused
 * with `windowShort` (the store would silently stretch the horizon and the run would not match the journal span).
 */
export async function opsBacktestRun(netText: string, csv: string, a: OpsRunArgs): Promise<{ code: 0 | 1; report?: BacktestReport; error?: string; split?: LogSplit & { iso: boolean; originSec: number }; windowShort?: { hours: number; need: number } }> {
  let imp: ReturnType<typeof importSandbox>;
  const t = packageAsSandboxText(netText);
  if ('error' in t) return { code: 1, error: tr(`пакет модели не годен: ${t.error}`, `the model package is not usable: ${t.error}`) };
  try { imp = importSandbox(t.text); } catch (e) { return { code: 1, error: `сеть не загружена: ${e instanceof Error ? e.message : String(e)}` }; }
  let parsed;
  try { parsed = parseLog(csv, a.unit !== undefined ? { timeUnit: a.unit } : {}); } catch (e) { return { code: 1, error: tr(`журнал не разобран: ${e instanceof Error ? e.message : String(e)}`, `the journal is not parsed: ${e instanceof Error ? e.message : String(e)}`) }; }
  if (parsed.records.length === 0) return { code: 1, error: tr('в журнале нет ни одной распознанной строки — сверять не с чем', 'the journal has no recognised row: nothing to check against') };
  let records = parsed.records;
  let sp: LogSplit | undefined;
  if (a.holdout !== undefined) {
    try { sp = splitLogByTime(parsed.records, a.holdout); } catch (e) { return { code: 1, error: `--holdout: ${e instanceof Error ? e.message : String(e)}` }; }
    records = sp.test;
  }
  // a split recorded in the network — the check must not use the training part
  const guard = guardSplit(imp.net.logSplit, parsed.records, records, { iso: parsed.timeMode === 'iso', originSec: parsed.originSec, ...(a.holdout !== undefined ? { holdout: a.holdout } : {}), ...(a.unit !== undefined ? { unit: a.unit } : {}) });
  if (guard.kind === 'leak' || guard.kind === 'unit') return { code: 1, error: guard.error };
  if (guard.kind === 'net-cut') {
    if (guard.records.length === 0) return { code: 1, error: tr(`в журнале нет заявок не раньше среза, записанного в сети (${imp.net.logSplit!.label}): все они — обучающая часть схемы, сверять не с чем`, `the journal has no items not before the split recorded in the network (${imp.net.logSplit!.label}): all of them are the training part of the scheme, nothing to check against`) };
    records = guard.records;
  }
  const guardNote = guard.kind === 'net-cut' || guard.kind === 'ok' || guard.kind === 'mismatch' ? guard.note : undefined;
  const unitSec = 3600;
  const from = Math.min(...records.map((r) => r.arrival));
  const to = Math.max(...records.map((r) => r.end ?? r.arrival));
  // the store accepts an integer horizon — the window is rounded to a whole model unit (hour)
  const windowLen = Math.round((to - from) / unitSec);
  if (!((to - from) / unitSec >= 24)) return { code: 1, error: tr(`${sp !== undefined ? 'отложенная часть журнала' : 'журнал'} покрывает ${windowLen.toFixed(2)} ч — для сверки нужен хотя бы день; если время числами — проверьте --unit${sp !== undefined ? ', или увеличьте --holdout' : ''}`, `${sp !== undefined ? 'the held-out part of the journal' : 'the journal'} covers ${windowLen.toFixed(2)} h; a check needs at least a day; if time is numeric, check --unit${sp !== undefined ? ', or raise --holdout' : ''}`) };
  if (windowLen < MIN_OBSERVED_WINDOW) {
    // the run window must be at least MIN_OBSERVED_WINDOW model hours; a shorter check part cannot be run at its own
    // length. Suggest the smallest hold-out share whose check part (by the same time split) reaches that window.
    const split = sp !== undefined || guard.kind === 'net-cut';
    let share: number | null = null;
    if (split) {
      for (let k = Math.round(HOLDOUT_MIN * 100); k <= Math.round(HOLDOUT_MAX * 100) && share === null; k++) {
        let t: LogRecord[];
        try { t = splitLogByTime(parsed.records, k / 100).test; } catch { continue; }
        let lo = Infinity; let hi = -Infinity;
        for (const r of t) { lo = Math.min(lo, r.arrival); hi = Math.max(hi, r.end ?? r.arrival); }
        if (Math.round((hi - lo) / unitSec) >= MIN_OBSERVED_WINDOW) share = k / 100;
      }
    }
    const part = split ? tr('проверяемая (отложенная) часть журнала', 'the checked (held-out) part of the journal') : tr('журнал', 'the journal');
    const hint = split
      ? (share !== null ? tr(`; доля отложенной части, дающая окно ≥ ${MIN_OBSERVED_WINDOW} ч на этом журнале, — ${share} (--holdout ${share} у discover / draft), или журнал длиннее`, `; the held-out share giving a window ≥ ${MIN_OBSERVED_WINDOW} h on this journal is ${share} (--holdout ${share} for discover / draft), or a longer journal`) : tr(`; даже доля ${HOLDOUT_MAX} не даёт такого окна — нужен журнал длиннее`, `; even share ${HOLDOUT_MAX} does not give such a window: a longer journal is needed`))
      : tr('; нужен журнал длиннее', '; a longer journal is needed');
    return { code: 1, error: tr(`${part} покрывает ${windowLen} ч, а окно прогона модели — не короче ${MIN_OBSERVED_WINDOW} ч (минимум наблюдения движка): сверка на таком отрезке не ставится${hint}`, `${part} covers ${windowLen} h, while the model run window is at least ${MIN_OBSERVED_WINDOW} h (the engine observation minimum): no check on such a stretch${hint}`), windowShort: { hours: windowLen, need: MIN_OBSERVED_WINDOW } };
  }
  const warmup = a.warmup ?? SANDBOX_DEFAULTS.warmup;
  const { code, doc } = await opsRunScene(exportSandbox(imp.net, imp.positions), 'backtest.json', { ...a, full: true, warmup, horizon: warmup + windowLen });
  if (code !== 0 || doc.result?.reps === undefined) return { code: 1, error: tr(`прогон модели отклонён: ${(doc.errors ?? []).join(' | ')}`, `the model run is refused: ${(doc.errors ?? []).join(' | ')}`) };
  const report = backtest(imp.net, records, doc.result.reps, { unitSec, windowLen });
  // a journal in minutes without --unit would be read as seconds and quietly pass the "≥ a day" threshold
  if (parsed.timeMode === 'number' && a.unit === undefined) report.notes.unshift(tr('числовые метки времени прочитаны как СЕКУНДЫ — если журнал в минутах или часах, укажите --unit', 'numeric timestamps are read as SECONDS; if the journal is in minutes or hours, give --unit'));
  if (parsed.unrecognized.length > 0) report.notes.unshift(tr(`в журнале не разобрано строк: ${parsed.unrecognized.length} из ${parsed.totalRows}`, `journal rows not parsed: ${parsed.unrecognized.length} of ${parsed.totalRows}`));
  if (guardNote !== undefined) report.notes.unshift(guardNote);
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
    // which part of the journal the check used — only with --holdout (without the flag meta is unchanged)
    ...(sp !== undefined ? { split: { part: 'holdout', holdout: sp.holdout, cut: cutLabel(sp, sp.iso, sp.originSec), trainCases: sp.trainCases, testCases: sp.testCases, testRecords: sp.test.length, straddling: sp.straddling } } : {}),
  };
  // check summary in words — the first log line and `result.summary` (first field of the report)
  const heldOut = sp !== undefined || (r.report?.notes.some((n) => startsWithPair(n, NET_SPLIT_NOTE)) ?? false); // split from the network
  const summary = r.report === undefined ? undefined
    : tr(`модель против прошлого${heldOut ? ' (отложенная часть журнала)' : ''} — ${r.report.verdict.toUpperCase()}: совпало ${r.report.matched} из ${r.report.total} (допуск ${r.report.tolPct}% или ½ ДИ модели)`,
      `model against the past${heldOut ? ' (held-out part of the journal)' : ''}: ${BACKTEST_VERDICT_EN[r.report.verdict].toUpperCase()}: ${r.report.matched} of ${r.report.total} matched (tolerance ${r.report.tolPct}% or ½ model CI)`);
  // any backtest refusal is about the input (network, journal, window, model run): invalid
  const doc = r.report !== undefined
    ? envelope('ok', opsMeta('backtest', meta), [], r.report.notes.map((n) => warnIssue('E_BACKTEST', n)), { summary, ...r.report })
    : envelope('invalid', opsMeta('backtest', meta), [issue(r.windowShort !== undefined ? 'E_BACKTEST_WINDOW' : 'E_BACKTEST', r.error ?? '')]);
  const c = emitEnvelope(doc, a.out, log, stdout, summary === undefined ? undefined : `ops: ${summary}`);
  if (c === 3 || r.report === undefined) return c;
  const rep = r.report;
  const f = (x: number) => (Number.isFinite(x) ? x.toFixed(2) : '—');
  if (sp === undefined && !rep.notes.some((n) => startsWithPair(n, NET_SPLIT_NOTE))) log(tr('ops: ⚠ сверка на ВСЁМ журнале: если схема построена по этому же журналу (ops log / discover), совпадение ничего не доказывает — постройте по ранней части и сверьте с поздней: --holdout у обеих команд', 'ops: ⚠ check on the WHOLE journal: if the scheme was built on this same journal (ops log / discover), a match proves nothing; build on the early part and check against the late one: --holdout for both commands'));
  for (const row of rep.rows) log(tr(`ops:   ${row.match ? '✓' : '✗'} ${row.label}: журнал ${f(row.log)} (n=${row.n}), модель ${f(row.model)} [${f(row.lo)}; ${f(row.hi)}] (${row.diffPct >= 0 ? '+' : ''}${Number.isFinite(row.diffPct) ? row.diffPct.toFixed(0) : '—'}%)`, `ops:   ${row.match ? '✓' : '✗'} ${row.label}: journal ${f(row.log)} (n=${row.n}), model ${f(row.model)} [${f(row.lo)}; ${f(row.hi)}] (${row.diffPct >= 0 ? '+' : ''}${Number.isFinite(row.diffPct) ? row.diffPct.toFixed(0) : '—'}%)`));
  for (const n of rep.notes) log(`ops:   ⚠ ${n}`);
  return 0;
}

/* ── Lever optimisation ─────────────────────────────────────────────── */

/**
 * Every candidate is the same run as `ops run` and the ▶ button, on one seed (common random numbers).
 * `invalid` — the input was not loaded (package shape, designer file); any other refusal — the search could not compute.
 */
export async function opsOptimizeRun(text: string, file: string, a: OpsRunArgs): Promise<{ code: 0 | 1; report?: OptReport; card?: LeverCard; error?: string; netText?: string; invalid?: true; units?: { price: string; value: string } }> {
  let imp: ReturnType<typeof importSandbox>;
  const t = packageAsSandboxText(text);
  if ('error' in t) return { code: 1, error: t.error, invalid: true };
  try { imp = importSandbox(t.text); } catch (e) { return { code: 1, error: `сеть не загружена: ${e instanceof Error ? e.message : String(e)}`, invalid: true }; }
  // the recheck calls with another seed and exactly `replications` replications (no precision top-up);
  // with `from` — only replications from…replications−1 (the KN top-up does not rerun computed ones)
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
    // flag over file: k and R come from the flags, the rest (maxR, confidence, δ) from net.optimize.recheck if present
    ...(a.recheck !== undefined ? { recheck: { ...imp.net.optimize?.recheck, top: a.recheck, ...(a.recheckR !== undefined ? { R: a.recheckR } : {}) } } : {}),
  };
  try {
    const report = await optimize(imp.net, runReps, windowLen, ctx);
    // network of the best lever set — with a trace in the marks of changed numbers; with a recheck — the RESULT after it
    const pick = report.recheck !== undefined ? report.final : report.best;
    const best = pick !== undefined ? applyLeversMarked(imp.net, pick.levers, 'lever') : undefined;
    // the "what to change" card in the model's words (lever labels, currency) — the same search numbers;
    // print labels — currency of the lever price and unit of the objective, the same as on the card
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
  // lever price in the model currency (costs.currency), the objective number with its unit; the numbers are the same
  const pu = r.units?.price ?? '';
  const vu = r.units !== undefined && r.units.value !== '' ? ` ${r.units.value}` : '';
  log(`ops: цель ${rep.objective}${rep.budget !== undefined ? `, бюджет ${rep.budget}${pu}/нед` : ''} · ${rep.search} · прогонов ${rep.evals}`);
  log(`ops: база: ${f(rep.base.mean)} [${f(rep.base.lo)}; ${f(rep.base.hi)}]${vu}`);
  // with a recheck the ★ marks the RESULT (`final`) and the leader of the first runs is named in words; without a recheck — as before
  const sameLevers = (x: { levers: string[] }, y: { levers: string[] } | undefined): boolean => y !== undefined && x.levers.join('\u0000') === y.levers.join('\u0000');
  const starred = (row: (typeof rep.rows)[number]): boolean => (rep.recheck !== undefined ? sameLevers(row, rep.final) : row === rep.best);
  // the recheck result is printed even if it is not on the Pareto front of the first runs (otherwise nothing gets the ★)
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
 * A 1.0 package is a legitimate input for the chain steps too (variant / calibrate / optimize), as for run and
 * validate. Not a package — the text as is. A package with a broken shape — an error with L000 codes.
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

/* ── variant — levers from net.levers, trace in the marks ─────────── */

/** the form the variant is written in — the same word as `meta.input` of validate */
export type VariantFormat = 'package' | 'sandbox-net-0.x';
export const VARIANT_FORMAT_LABEL: Record<VariantFormat, string> = {
  package: `пакет модели ${CONTRACT_VERSION} (${PACKAGE_KIND})`,
  'sandbox-net-0.x': `файл конструктора 0.x (${SANDBOX_EXPORT_KIND})`,
};

/**
 * A variant of a package is a package again. Everything the package carries beyond the model (assumptions, view,
 * manifest, marks of untouched numbers) stays as in the input; the model has the levers applied; marks of CHANGED
 * numbers carry the trace (via `migrate`); the time unit is the input's; manifest hashes are recomputed.
 */
function variantPackage(inPkg: ModelPackage, net: SandboxNet, positions: Record<string, unknown>, changed: readonly string[]): ModelPackage {
  const m = migrate({ kind: SANDBOX_EXPORT_KIND, version: SANDBOX_EXPORT_VERSION, net, positions: positions as never }, { packageId: inPkg.manifest.packageId, createdAt: inPkg.manifest.createdAt });
  const parameters = { ...inPkg.parameters };
  for (const p of changed) if (m.parameters[p] !== undefined) parameters[p] = m.parameters[p]!;
  const { blockUses: _b, ...rest } = m.model as Record<string, unknown>;
  const model = { ...rest, timeUnit: inPkg.model.timeUnit } as ModelPackage['model'];
  return { ...inPkg, manifest: { ...inPkg.manifest, hashes: { model: fnv(model), parameters: fnv(parameters) } }, model, parameters };
}

/** Network without the levers `ids` (an empty lever list — no field, as in a model that never had them). */
export function withoutLevers(net: SandboxNet, ids: readonly string[]): SandboxNet {
  if (net.levers === undefined) return net;
  const { levers, ...rest } = net;
  const kept = levers.filter((l) => !ids.includes(l.id));
  return kept.length > 0 ? { ...rest, levers: kept } : rest;
}

/** Variant without a run: levers in order, every changed number gets a trace record. Free of the file system. */
export function opsVariantApply(text: string, levers: readonly string[]): { code: 0 | 1; netText?: string; errors: string[]; changed: string[]; hours?: string[]; format?: VariantFormat } {
  let imp: ReturnType<typeof importSandbox>;
  const t = packageAsSandboxText(text);
  if ('error' in t) return { code: 1, errors: [t.error], changed: [] };
  try { imp = importSandbox(t.text); } catch (e) { return { code: 1, errors: [`сеть не загружена: ${e instanceof Error ? e.message : String(e)}`], changed: [] }; }
  let net: SandboxNet;
  try { net = applyLeversMarked(imp.net, levers, 'variant'); } catch (e) { return { code: 1, errors: [e instanceof Error ? e.message : String(e)], changed: [] }; }
  // a variant is the new "as is"; an applied lever is done and removed from `levers` (otherwise hiring "n3" in the
  // variant gives L022 "the person already exists" in validate/optimize/report, and scale would apply a second time).
  // The trace is in the marks of changed numbers ("lever «id», price …"); the remaining levers are what can still be done
  net = withoutLevers(net, levers);
  const n0 = imp.net.params ?? {};
  const changed = Object.keys(net.params ?? {}).filter((p) => (net.params![p]!.trail?.length ?? 0) > (n0[p]?.trail?.length ?? 0)).sort();
  // an hours lever changes people's schedules, not numbers — printed separately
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

/* ── calibration against a measurement ─────────────────────────────── */

/**
 * Calibration through THE SAME run as `ops run` and the ▶ button (store, budget, seed): every search
 * step is an `opsRunScene` with raw replications. One seed for the whole search — common random numbers.
 */
export async function opsCalibrateRun(text: string, file: string, a: OpsRunArgs): Promise<{ code: 0 | 1; report: CalReport; netText?: string; errors?: string[] }> {
  let imp: ReturnType<typeof importSandbox>;
  // a broken file must not crash the command with an exception and no report or exit code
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
 * Calibration report → envelope. `matched` / `partial` — `ok` (the verdict is `result.verdict`); `refused` — `refused`
 * with reason `E_CALIBRATE`; input not loaded (`errors` from loading) — `invalid`. Caveats are warnings.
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
  // targets from a journal — a separate module (journal, windows, check on hold-out windows)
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

/* ── event journal → model numbers ─────────────────────────────────── */

/**
 * Apply a journal to a model and write the new model. Free of the file system: journal and model text in.
 * An empty or unrecognised journal is refused rather than producing a model of zeros (an empty export does not overwrite).
 */
export function opsLogApply(csv: string, tplText: string, tz: number, unit?: OpsRunArgs['unit'], holdout?: number): { code: 0 | 1; netText?: string; report: string[] } {
  const report: string[] = [];
  let parsed;
  try { parsed = parseLog(csv, unit !== undefined ? { timeUnit: unit } : {}); } catch (e) { return { code: 1, report: [tr(`журнал не разобран: ${e instanceof Error ? e.message : String(e)}`, `the journal is not parsed: ${e instanceof Error ? e.message : String(e)}`)] }; }
  if (parsed.records.length === 0) return { code: 1, report: [`в журнале нет ни одной распознанной строки (не разобрано ${parsed.unrecognized.length}) — схема не тронута`] };
  if (parsed.unrecognized.length > 0) {
    report.push(`⚠ не разобрано строк: ${parsed.unrecognized.length} из ${parsed.totalRows} (первые: ${parsed.unrecognized.slice(0, 3).map((u) => `стр. ${u.line} — ${u.reason}`).join('; ')})`);
  }
  let records = parsed.records;
  let lSplit: LogSplit | undefined;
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
  // an unrecognised column is reported: a "finished" column without a synonym used to drop out silently
  if (parsed.mapping.unmapped.length > 0) report.push(`⚠ колонки не распознаны и не использованы: ${parsed.mapping.unmapped.map((u) => `«${u.title}»`).join(', ')}`);
  for (const c of res.changes) report.push(`✓ ${c}`);
  for (const w of res.warnings) report.push(`⚠ ${w}`);
  for (const a of res.assumptions) report.push(`допущение: ${a}`);
  if (parsed.timeMode === 'number' && unit === undefined) report.push('допущение: числовые метки времени прочитаны как СЕКУНДЫ — если это часы или минуты, укажите --unit');
  /* a model that the tool itself would reject is not a result: instead of code 0 and a dead model
     (λ = 0, unreachable steps) this is a refusal with reasons, and no file is written. */
  const errs = validateSandbox(res.net).filter((i) => i.severity === 'error');
  if (errs.length > 0) {
    for (const e of errs) report.push(`⛔ ${e.where !== undefined ? `«${e.where}»: ` : ''}${e.text}`);
    report.push('схема из журнала не прошла проверку — не записана');
    return { code: 1, report };
  }
  // the split goes into the network; without --holdout the template's old split is stale (numbers now use the whole journal) — dropped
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

/** Scene table → envelope. All scenes passed — `ok` with `result.scenes`; otherwise `invalid`, one finding per scene. */
export function scenesEnvelope(meta: Record<string, unknown>, rows: SceneRow[], error?: string): OpsDoc {
  const m = opsMeta('scenes', meta);
  if (error !== undefined) return envelope('invalid', m, [issue('E_SCENES', error)]);
  const bad = rows.map((r, i) => [r, i] as const).filter(([r]) => r.status !== 'ok');
  // a scene deadlock also goes into the envelope warnings (path — the scene), as in `ops run`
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
