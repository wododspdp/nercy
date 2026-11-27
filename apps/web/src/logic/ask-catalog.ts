/**
 * U3-П10 (этап 13, разговорный вход): БЕЛЫЙ СПИСОК команд и флагов, которые LLM может собрать из реплики владельца.
 *
 * Это не новая грамматика CLI, а подмножество существующей: каждая команда и каждый флаг здесь есть в справке хаба
 * (`OPS_USAGE` в `cli/ops-run.ts`) — замок `cli/ops-ask.test.ts`; перед запуском argv ещё раз проходит настоящий
 * разбор хаба (`parseOpsArgs` / `parseAgentStepArgs`). Неизвестное — отказ, а не «примерно похожее».
 *
 * Что сознательно НЕ входит: команды, которые пишут или переписывают файлы владельца (`calibrate --write`, `migrate`,
 * `import`, `apply-fit`, `forecast record` — дописывает реестр), и флаги с путём вывода (`--out`, `--net-out`,
 * `--variant-out`): пути вывода назначает исполнитель (`ops ask --work`), не LLM.
 */
import { SCENARIO_METRICS } from './scenarios.js';

/** вид значения флага: от него зависит проверка (число — только с источником, id — только из модели) */
export type AskValueKind =
  | 'bool'      // флаг без значения
  | 'int'       // целое — только из реплики / модели / вывода прошлого шага (ask-plan.ts)
  | 'num'       // число — то же
  | 'enum'      // одно из `values`
  | 'station'   // id шага модели
  | 'levers'    // id рычагов модели через запятую
  | 'file';     // ссылка на файл: @model, @f<N> (дан владельцем), @s<N> (файл шага N)

export interface AskFlagSpec { kind: AskValueKind; values?: readonly string[]; required?: boolean; what: string }

export interface AskCommandSpec {
  /** что делает — словами для владельца (показ плана) */
  what: string;
  /** позиционные аргументы — только ссылки на файлы */
  pos: { min: number; max: number; what: string };
  flags: Readonly<Record<string, AskFlagSpec>>;
  /** `artifact`: `--out` — файл-вариант (его можно подать следующему шагу), конверт — в stdout; `envelope`: `--out` — конверт */
  produces: 'envelope' | 'artifact';
  /** разбор аргументов: хаба (`parseOpsArgs`) или свой у команды */
  parser: 'hub' | 'agent-step' | 'modules';
}

/** метрики сравнения — те же, что `COMPARE_METRICS` в ops-more.ts (замок в тесте) */
export const ASK_METRICS: readonly string[] = [...SCENARIO_METRICS.map((m) => m.id), 'profit', 'appointment'];

const RUN_FLAGS: Readonly<Record<string, AskFlagSpec>> = {
  '--R': { kind: 'int', what: 'повторы прогона' },
  '--seed': { kind: 'int', what: 'сид' },
  '--warmup': { kind: 'num', what: 'разгон (ед. времени модели)' },
  '--horizon': { kind: 'num', what: 'горизонт (ед. времени модели)' },
};
const METRIC: AskFlagSpec = { kind: 'enum', values: ASK_METRICS, what: 'метрика сравнения' };
const MIN_EFFECT: AskFlagSpec = { kind: 'num', what: 'порог существенности, % от базы' };

export const ASK_CATALOG: Readonly<Record<string, AskCommandSpec>> = {
  validate: { what: 'проверить модель (ошибки и предупреждения линтера)', pos: { min: 1, max: 1, what: 'модель' }, flags: {}, produces: 'envelope', parser: 'hub' },
  run: { what: 'прогнать модель: время, выпуск, очереди по шагам', pos: { min: 1, max: 1, what: 'модель' }, flags: { ...RUN_FLAGS }, produces: 'envelope', parser: 'hub' },
  explain: {
    what: 'объяснить: где затор, почему ждут, главный рычаг', pos: { min: 1, max: 1, what: 'модель' },
    flags: { '--no-levers': { kind: 'bool', what: 'без перебора рычагов (быстро)' }, ...RUN_FLAGS }, produces: 'envelope', parser: 'hub',
  },
  report: {
    what: 'отчёт по процессу (по желанию — решение «вариант против базы»)', pos: { min: 1, max: 1, what: 'модель' },
    flags: {
      '--levers': { kind: 'bool', what: 'раздел «что изменить — рычаги» (медленно)' },
      '--presence-gap': { kind: 'bool', what: 'цена недобора присутствия ролей (медленно)' },
      '--vs': { kind: 'file', what: 'вариант для решения' },
      '--metric': METRIC, '--min-effect': MIN_EFFECT, ...RUN_FLAGS,
    },
    produces: 'envelope', parser: 'hub',
  },
  compare: {
    what: 'сравнить варианты с базой: разница с интервалом, вердикт, устойчивость', pos: { min: 2, max: 6, what: 'база, варианты…' },
    flags: { '--metric': METRIC, '--min-effect': MIN_EFFECT, ...RUN_FLAGS }, produces: 'envelope', parser: 'hub',
  },
  directions: {
    what: 'три направления: только люди / только агенты / смешанно', pos: { min: 1, max: 1, what: 'модель' },
    flags: { '--metric': METRIC, '--min-effect': MIN_EFFECT, ...RUN_FLAGS }, produces: 'envelope', parser: 'hub',
  },
  readiness: {
    what: 'готовность модели; с --voi — что мерить первым ради решения', pos: { min: 1, max: 6, what: 'модель [варианты…]' },
    flags: { '--voi': { kind: 'bool', what: 'ценность информации по решению' }, '--metric': METRIC, '--min-effect': MIN_EFFECT, ...RUN_FLAGS },
    produces: 'envelope', parser: 'hub',
  },
  optimize: {
    what: 'перебрать рычаги модели и найти лучший набор', pos: { min: 1, max: 1, what: 'модель' },
    flags: {
      '--slo-within': { kind: 'num', what: 'обещание: уложиться в t' }, '--slo-share': { kind: 'num', what: 'доля уложившихся (0…1)' },
      '--recheck': { kind: 'int', what: 'перепроверить k лучших' }, ...RUN_FLAGS,
    },
    produces: 'envelope', parser: 'hub',
  },
  variant: {
    what: 'собрать вариант модели из её рычагов (файл для compare / report --vs)', pos: { min: 1, max: 1, what: 'модель' },
    flags: { '--levers': { kind: 'levers', required: true, what: 'рычаги модели' } }, produces: 'artifact', parser: 'hub',
  },
  diff: { what: 'чем отличаются две модели', pos: { min: 2, max: 2, what: 'две модели' }, flags: {}, produces: 'envelope', parser: 'hub' },
  'agent-step': {
    what: 'поставить ИИ-агента на шаг: вариант против базы', pos: { min: 1, max: 1, what: 'модель' },
    flags: {
      '--step': { kind: 'station', required: true, what: 'шаг модели' },
      '--speed': { kind: 'num', required: true, what: 'во сколько раз агент быстрее человека' },
      '--cv': { kind: 'num', what: 'разброс времени агента' }, '--parallel': { kind: 'int', what: 'слотов агента' },
      '--cost': { kind: 'num', what: 'цена агента' }, '--metric': METRIC, ...RUN_FLAGS, // --min-effect у agent-step в справке хаба нет — не берём
    },
    produces: 'envelope', parser: 'agent-step',
  },
  funnel: {
    what: 'B2B-воронка: где теряются сделки', pos: { min: 1, max: 1, what: 'файл воронки' },
    flags: { '--no-sim': { kind: 'bool', what: 'без имитации (только формула)' }, '--R': RUN_FLAGS['--R']!, '--seed': RUN_FLAGS['--seed']!, '--warmup': RUN_FLAGS['--warmup']!, '--horizon': RUN_FLAGS['--horizon']! },
    produces: 'envelope', parser: 'modules',
  },
};

export const ASK_MAX_STEPS = 6;

/** справка каталога для подсказки LLM — детерминированно из каталога (порядок ключей фиксирован) */
export function catalogText(): string {
  const lines: string[] = [];
  for (const [cmd, s] of Object.entries(ASK_CATALOG)) {
    const flags = Object.entries(s.flags).map(([f, v]) => `${f}${v.kind === 'bool' ? '' : ` <${v.kind}${v.values ? ':' + v.values.join('|') : ''}>`}${v.required ? ' (обязательно)' : ''} — ${v.what}`);
    lines.push(`- ${cmd}: ${s.what}. Позиционные: ${s.pos.what} (${s.pos.min}…${s.pos.max} ссылок на файлы).${flags.length ? ' Флаги: ' + flags.join('; ') : ''}${s.produces === 'artifact' ? ' Даёт ФАЙЛ (@s<номер шага>) для следующих шагов.' : ''}`);
  }
  return lines.join('\n');
}
