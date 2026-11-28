/**
 * Conversational input: the ALLOWLIST of commands and flags the LLM may assemble from the owner's utterance.
 *
 * This is not a new CLI grammar but a subset of the existing one: every command and flag here is in the hub's
 * usage text (`OPS_USAGE` in `cli/ops-run.ts`) — locked by `cli/ops-ask.test.ts`; before execution argv goes
 * through the hub's real parser once more (`parseOpsArgs` / `parseAgentStepArgs`). Anything unknown is refused,
 * not matched to "something similar".
 *
 * Deliberately NOT included: commands that write or rewrite the owner's files (`calibrate --write`, `migrate`,
 * `import`, `apply-fit`, `forecast record` — appends to the registry), and flags with an output path (`--out`,
 * `--net-out`, `--variant-out`): output paths are assigned by the executor (`ops ask --work`), not by the LLM.
 */
import { SCENARIO_METRICS } from './scenarios.js';

/** kind of flag value: it determines the check (a number — only with a source, an id — only from the model) */
export type AskValueKind =
  | 'bool'      // flag without a value
  | 'int'       // integer — only from the utterance / the model / a previous step's output (ask-plan.ts)
  | 'num'       // number — same rule
  | 'enum'      // one of `values`
  | 'station'   // id of a model step
  | 'levers'    // comma-separated ids of model levers
  | 'file';     // file reference: @model, @f<N> (given by the owner), @s<N> (file of step N)

export interface AskFlagSpec { kind: AskValueKind; values?: readonly string[]; required?: boolean; what: string }

export interface AskCommandSpec {
  /** what it does — in words for the owner (shown in the plan) */
  what: string;
  /** positional arguments — file references only */
  pos: { min: number; max: number; what: string };
  flags: Readonly<Record<string, AskFlagSpec>>;
  /** `artifact`: `--out` is a variant file (it can be fed to the next step), the envelope goes to stdout; `envelope`: `--out` is the envelope */
  produces: 'envelope' | 'artifact';
  /** argument parsing: the hub's (`parseOpsArgs`) or the command's own */
  parser: 'hub' | 'agent-step' | 'modules';
}

/** comparison metrics — the same as `COMPARE_METRICS` in ops-more.ts (locked by a test) */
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
      '--cost': { kind: 'num', what: 'цена агента' }, '--metric': METRIC, ...RUN_FLAGS, // agent-step has no --min-effect in the hub's usage text — not included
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

/** catalog reference for the LLM prompt — deterministic, built from the catalog (key order is fixed) */
export function catalogText(): string {
  const lines: string[] = [];
  for (const [cmd, s] of Object.entries(ASK_CATALOG)) {
    const flags = Object.entries(s.flags).map(([f, v]) => `${f}${v.kind === 'bool' ? '' : ` <${v.kind}${v.values ? ':' + v.values.join('|') : ''}>`}${v.required ? ' (обязательно)' : ''} — ${v.what}`);
    lines.push(`- ${cmd}: ${s.what}. Позиционные: ${s.pos.what} (${s.pos.min}…${s.pos.max} ссылок на файлы).${flags.length ? ' Флаги: ' + flags.join('; ') : ''}${s.produces === 'artifact' ? ' Даёт ФАЙЛ (@s<номер шага>) для следующих шагов.' : ''}`);
  }
  return lines.join('\n');
}
