/**
 * DETERMINISTIC validator of the plan the LLM assembled from the owner's utterance.
 *
 * The LLM returns a JSON plan (format — `ASK_PLAN_FORMAT`); here, without the LLM, we check that:
 *   1. the command and flags come only from the allowlist (`ask-catalog.ts`); anything unknown REJECTS the whole plan;
 *   2. every number in the arguments carries a source reference, and the source is checked literally:
 *      `utterance` — the number appears in the owner's utterance (or in their answer to a question),
 *      `model` — exactly this number sits at the given path in the model file,
 *      `output` — at the given path in a previous step's output (checked just before the step runs, `checkDeferred`);
 *      no source / no match — the number is NOT substituted: the flag is dropped and the owner gets a question;
 *   3. step and lever ids come only from the model; files — only those given by the owner or produced by a previous step;
 *   4. output paths (`--out` etc.) are assigned by the executor — an output flag from the LLM is a rejection.
 * LLM texts (questions, refusal reason) are shown to the owner only if they contain no numbers absent from the utterance.
 */
import { ASK_CATALOG, ASK_MAX_STEPS, type AskCommandSpec, type AskFlagSpec } from './ask-catalog.js';
import { extractNumbers, getPath, hiddenNumbers, isJsonPath, parseArgNumber, sameNumber, type TextNumber } from './ask-numbers.js';

export const ASK_PLAN_FORMAT = `{
  "steps": [
    { "cmd": "<команда из каталога>",
      "args": ["@model" | "@f<N>" | "@s<N>", …],
      "flags": { "--флаг": { "value": "<строка>" | true,
                             "from": { "kind": "utterance" } | { "kind": "model", "path": "<путь в модели>" } | { "kind": "output", "step": <N>, "path": "<путь в выводе шага N>" } } } }
  ],
  "questions": ["<вопрос владельцу, если без ответа план не собрать>"],
  "refuse": "<почему ни одна команда не отвечает на вопрос>"
}`;

/** source of a number in an argument */
export type AskSource = { kind: 'utterance'; raw: string } | { kind: 'model'; path: string } | { kind: 'output'; step: number; path: string };

export interface AskFile { id: string; path: string; label: string }

/** the owner's answer: a string (`--answer`, valid for any flag — like the utterance) or an answer to a question about a specific flag */
export type AskAnswer = string | { text: string; flag: string };
const answerText = (a: AskAnswer): string => typeof a === 'string' ? a : a.text;
/** source texts of numbers for a flag: the utterance, free-form answers and answers to the question about this very flag */
function sourceTexts(ctx: Pick<AskContext, 'utterance' | 'answers'>, flag?: string): string[] {
  return [ctx.utterance, ...(ctx.answers ?? []).filter((a) => typeof a === 'string' || flag === undefined || a.flag === flag).map(answerText)];
}
/** source numbers: standalone ones only (not parts of a date/time, not identifier tails) */
const sourceNumbers = (texts: readonly string[]): TextNumber[] => texts.flatMap((t) => extractNumbers(t)).filter((n) => n.kind === 'num');

export interface AskContext {
  utterance: string;
  /** the owner's answers to questions (also a literal source of numbers) */
  answers?: readonly AskAnswer[];
  /** files given by the owner: `@model` — the model, `@f1…` — the others */
  files: readonly AskFile[];
  /** the parsed model (for `from.model` and step/lever ids); no model — empty */
  model?: unknown;
  stations?: readonly string[];
  levers?: readonly string[];
}

export interface PlanFlag { flag: string; value: string | true; source?: AskSource }
export interface PlanStep { n: number; cmd: string; spec: AskCommandSpec; args: string[]; flags: PlanFlag[] }
export interface AskQuestion { step: number; flag?: string; text: string }

export interface PlanCheck {
  status: 'ok' | 'needs-answer' | 'rejected';
  steps: PlanStep[];
  questions: AskQuestion[];
  /** rejection reasons (unknown command/flag, broken JSON, disallowed file…) */
  rejections: string[];
  /** notes about what was dropped, e.g. "number 30 for --R is not from the utterance — dropped" */
  notes: string[];
}

const FILE_REF = /^@(model|f\d+|s\d+)$/;
/** output flags of all commands — assigned by the executor */
const OUTPUT_FLAGS = new Set(['--out', '--net-out', '--variant-out', '--events-out', '--fit-out', '--plot', '--md', '--html', '--write']);

/** JSON from the LLM answer: the whole text or the first {…} block (LLMs like to wrap it in ```json) */
export function parsePlanJson(text: string): unknown {
  const t = text.trim();
  try { return JSON.parse(t) as unknown; } catch { /* fall through */ }
  const a = t.indexOf('{');
  const b = t.lastIndexOf('}');
  if (a >= 0 && b > a) { try { return JSON.parse(t.slice(a, b + 1)) as unknown; } catch { /* none */ } }
  return undefined;
}

/** numbers from the utterance and the owner's answers — the literal source */
export function utteranceNumbers(ctx: Pick<AskContext, 'utterance' | 'answers'>): number[] {
  return sourceNumbers(sourceTexts(ctx)).map((n) => n.value);
}

/** LLM text without numbers absent from the utterance — safe to show; otherwise null */
export function cleanText(s: unknown, ctx: AskContext): string | null {
  if (typeof s !== 'string' || s.trim() === '') return null;
  const ok = utteranceNumbers(ctx);
  if (hiddenNumbers(s).length > 0) return null; // "вдвое" (twice), "３０" — a number that cannot be checked
  return extractNumbers(s, { strict: true }).every((n) => ok.some((v) => sameNumber(Math.abs(v), Math.abs(n.value)))) ? s.trim() : null;
}

function fileRefError(ref: unknown, ctx: AskContext, stepN: number, steps: readonly PlanStep[]): string | null {
  if (typeof ref !== 'string' || !FILE_REF.test(ref)) return `не ссылка на файл: ${JSON.stringify(ref)} (нужно @model, @f<N> или @s<N>)`;
  if (ref.startsWith('@s')) {
    const k = Number(ref.slice(2));
    const st = steps.find((s) => s.n === k);
    if (!(k >= 1 && k < stepN) || st === undefined) return `${ref}: шага ${k} до шага ${stepN} нет`;
    if (st.spec.produces !== 'artifact') return `${ref}: шаг ${k} (${st.cmd}) не даёт файла модели`;
    return null;
  }
  return ctx.files.some((f) => f.id === ref) ? null : `${ref}: такого файла владелец не давал`;
}

/** checks a number with its source; null — accepted, a string — why it was dropped */
function numberProblem(v: number, from: unknown, ctx: AskContext, stepN: number, steps: readonly PlanStep[], flag: string): { source?: AskSource; problem?: string } {
  const f = (from ?? { kind: 'utterance' }) as Record<string, unknown>;
  if (f['kind'] === 'utterance') {
    const hit = sourceNumbers(sourceTexts(ctx, flag)).find((n) => sameNumber(n.value, v)); // the sign is literal too: "5" does not yield "−5"
    return hit ? { source: { kind: 'utterance', raw: hit.raw } } : { problem: 'в вашей реплике этого числа нет' };
  }
  if (f['kind'] === 'model') {
    const path = f['path'];
    if (typeof path !== 'string' || !isJsonPath(path)) return { problem: 'ссылка на модель без пути' };
    if (ctx.model === undefined) return { problem: 'модели нет — ссылаться не на что' };
    const mv = getPath(ctx.model, path);
    return typeof mv === 'number' && sameNumber(mv, v) ? { source: { kind: 'model', path } } : { problem: `в модели по пути ${path} ${typeof mv === 'number' ? 'другое число' : 'числа нет'}` };
  }
  if (f['kind'] === 'output') {
    const k = f['step'];
    const path = f['path'];
    if (typeof k !== 'number' || !Number.isInteger(k) || k < 1 || k >= stepN || !steps.some((s) => s.n === k)) return { problem: `ссылка на вывод шага ${String(k)} — такого шага до этого нет` };
    if (typeof path !== 'string' || !isJsonPath(path)) return { problem: 'ссылка на вывод без пути' };
    return { source: { kind: 'output', step: k, path } }; // the value is checked by checkDeferred before the step runs
  }
  return { problem: 'источник числа не указан или неизвестен' };
}

function checkValue(flag: string, spec: AskFlagSpec, raw: Record<string, unknown>, ctx: AskContext, stepN: number, steps: readonly PlanStep[]):
  { ok: PlanFlag } | { reject: string } | { question: string; note: string } {
  const value = raw['value'];
  if (spec.kind === 'bool') return value === true || value === undefined ? { ok: { flag, value: true } } : { reject: `${flag} — флаг без значения, получено ${JSON.stringify(value)}` };
  if (typeof value !== 'string' && typeof value !== 'number') return { reject: `${flag}: значение должно быть строкой` };
  const s = String(value);
  if (spec.kind === 'enum') return spec.values!.includes(s) ? { ok: { flag, value: s } } : { reject: `${flag}: «${s}» нет среди ${spec.values!.join(' | ')}` };
  if (spec.kind === 'station') return (ctx.stations ?? []).includes(s) ? { ok: { flag, value: s } } : { reject: `${flag}: шага «${s}» в модели нет` };
  if (spec.kind === 'levers') {
    const ids = s.split(',').map((x) => x.trim());
    const bad = ids.filter((x) => !(ctx.levers ?? []).includes(x));
    return ids.length > 0 && bad.length === 0 ? { ok: { flag, value: ids.join(',') } } : { reject: `${flag}: рычагов ${bad.map((b) => `«${b}»`).join(', ') || '(пусто)'} в модели нет` };
  }
  if (spec.kind === 'file') {
    const e = fileRefError(s, ctx, stepN, steps);
    return e === null ? { ok: { flag, value: s } } : { reject: `${flag}: ${e}` };
  }
  // int / num — only with a source
  const v = parseArgNumber(s);
  const ask = (why: string) => ({ question: `Шаг ${stepN}, ${flag} (${spec.what}): какое значение? Я не подставляю число сам — ${why}.`, note: `${flag} ${s} снят: ${why}` });
  if (v === null) return ask(`«${s}» — не число`);
  if (spec.kind === 'int' && !Number.isInteger(v)) return ask(`нужно целое, а «${s}» — нет`);
  const r = numberProblem(v, raw['from'], ctx, stepN, steps, flag);
  if (r.problem !== undefined) return ask(r.problem);
  return { ok: { flag, value: String(v), source: r.source! } }; // canonical form: "007" → "7"
}

/**
 * Checks the LLM plan. `dryParse` is the command's real argument parser (the hub's / the command's own): argv with
 * stub files; if it returns an error, the step is rejected with that text (the allowlist ⊂ what the command really accepts).
 */
export function checkPlan(llmText: string, ctx: AskContext, dryParse?: (step: PlanStep) => string | null): PlanCheck {
  const res: PlanCheck = { status: 'ok', steps: [], questions: [], rejections: [], notes: [] };
  const plan = parsePlanJson(llmText);
  if (plan === null || typeof plan !== 'object' || Array.isArray(plan)) return { ...res, status: 'rejected', rejections: ['ответ LLM — не JSON-план'] };
  const p = plan as Record<string, unknown>;
  for (const q of Array.isArray(p['questions']) ? p['questions'] : []) {
    const t = cleanText(q, ctx);
    res.questions.push({ step: 0, text: t ?? 'LLM задала вопрос с числом не из вашей реплики — вопрос скрыт; уточните реплику.' });
  }
  const steps = p['steps'];
  if (p['refuse'] !== undefined) { // an LLM refusal alongside steps is still a refusal: a plan the LLM itself is unsure about is not executed
    return { ...res, status: 'rejected', rejections: [`LLM: ни одна команда не подходит${cleanText(p['refuse'], ctx) !== null ? ' — ' + cleanText(p['refuse'], ctx)! : ''}`] };
  }
  if (!Array.isArray(steps) || steps.length === 0) {
    return res.questions.length > 0 ? { ...res, status: 'needs-answer' } : { ...res, status: 'rejected', rejections: ['в плане нет шагов'] };
  }
  if (steps.length > ASK_MAX_STEPS) return { ...res, status: 'rejected', rejections: [`шагов ${steps.length} — больше ${ASK_MAX_STEPS}`] };
  steps.forEach((raw, i) => {
    const n = i + 1;
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) { res.rejections.push(`шаг ${n}: не объект`); return; }
    const r = raw as Record<string, unknown>;
    for (const k of Object.keys(r)) if (k !== 'cmd' && k !== 'args' && k !== 'flags') res.rejections.push(`шаг ${n}: неизвестное поле «${k}»`);
    const cmd = r['cmd'];
    const spec = typeof cmd === 'string' && Object.prototype.hasOwnProperty.call(ASK_CATALOG, cmd) ? ASK_CATALOG[cmd]! : undefined;
    if (spec === undefined) { res.rejections.push(`шаг ${n}: неизвестная команда ${JSON.stringify(cmd)} (белый список: ${Object.keys(ASK_CATALOG).join(', ')})`); return; }
    const step: PlanStep = { n, cmd: cmd as string, spec, args: [], flags: [] };
    const args = Array.isArray(r['args']) ? r['args'] : r['args'] === undefined ? [] : null;
    if (args === null) { res.rejections.push(`шаг ${n}: args — не список`); return; }
    for (const a of args) {
      const e = fileRefError(a, ctx, n, res.steps);
      if (e !== null) res.rejections.push(`шаг ${n} (${step.cmd}): ${e}`); else step.args.push(a as string);
    }
    if (step.args.length < spec.pos.min || step.args.length > spec.pos.max) res.rejections.push(`шаг ${n} (${step.cmd}): файлов ${step.args.length}, нужно ${spec.pos.min}…${spec.pos.max} (${spec.pos.what})`);
    const flags = r['flags'] ?? {};
    if (flags === null || typeof flags !== 'object' || Array.isArray(flags)) { res.rejections.push(`шаг ${n}: flags — не объект`); return; }
    for (const [flag, fv] of Object.entries(flags as Record<string, unknown>)) {
      if (OUTPUT_FLAGS.has(flag)) { res.rejections.push(`шаг ${n} (${step.cmd}): ${flag} — путь вывода назначает исполнитель, не LLM`); continue; }
      const fs = Object.prototype.hasOwnProperty.call(spec.flags, flag) ? spec.flags[flag] : undefined;
      if (fs === undefined) { res.rejections.push(`шаг ${n} (${step.cmd}): неизвестный флаг ${flag}`); continue; }
      const rawFlag = fv !== null && typeof fv === 'object' && !Array.isArray(fv) ? fv as Record<string, unknown> : { value: fv };
      for (const k of Object.keys(rawFlag)) if (k !== 'value' && k !== 'from') res.rejections.push(`шаг ${n} (${step.cmd}): ${flag} — неизвестное поле «${k}»`);
      const c = checkValue(flag, fs, rawFlag, ctx, n, res.steps);
      if ('ok' in c) step.flags.push(c.ok);
      else if ('reject' in c) res.rejections.push(`шаг ${n} (${step.cmd}): ${c.reject}`);
      else { res.questions.push({ step: n, flag, text: c.question }); res.notes.push(`шаг ${n}: ${c.note}`); }
    }
    for (const [flag, fs] of Object.entries(spec.flags)) {
      if (fs.required && !step.flags.some((f) => f.flag === flag) && !res.questions.some((q) => q.step === n && q.flag === flag)) {
        if (fs.kind === 'int' || fs.kind === 'num') res.questions.push({ step: n, flag, text: `Шаг ${n}, ${flag} (${fs.what}): какое значение? Без него команду не собрать.` });
        else res.rejections.push(`шаг ${n} (${step.cmd}): нет обязательного ${flag} (${fs.what})`);
      }
    }
    res.steps.push(step);
  });
  if (res.rejections.length === 0 && dryParse !== undefined) {
    for (const st of res.steps) {
      if (res.questions.some((q) => q.step === st.n)) continue; // too early to parse an incomplete step
      const e = dryParse(st);
      if (e !== null) res.rejections.push(`шаг ${st.n} (${st.cmd}): команда не принимает аргументы — ${e}`);
    }
  }
  res.status = res.rejections.length > 0 ? 'rejected' : res.questions.length > 0 ? 'needs-answer' : 'ok';
  return res;
}

/**
 * Before a step runs: numbers "from the output of step k" are checked against the real output. On a mismatch the
 * step does not run. `outputs[k]` is the envelope of step k.
 */
export function checkDeferred(step: PlanStep, outputs: ReadonlyMap<number, unknown>): string[] {
  const errs: string[] = [];
  for (const f of step.flags) {
    if (f.source?.kind !== 'output' || typeof f.value !== 'string') continue;
    const out = outputs.get(f.source.step);
    const v = getPath(out, f.source.path);
    const want = parseArgNumber(f.value);
    if (typeof v !== 'number' || want === null || !sameNumber(v, want)) {
      errs.push(`шаг ${step.n}: ${f.flag} ${f.value} — в выводе шага ${f.source.step} по пути ${f.source.path} ${typeof v === 'number' ? `другое число (${v})` : 'числа нет'}; шаг не запущен`);
    }
  }
  return errs;
}

/** where a number came from — in words, for showing the plan */
export function sourceText(s: AskSource | undefined): string {
  if (s === undefined) return '';
  if (s.kind === 'utterance') return `из вашей реплики («${s.raw}»)`;
  if (s.kind === 'model') return `из модели: ${s.path}`;
  return `из вывода шага ${s.step}: ${s.path}`;
}

/** argv of a step: files by reference, `--out` — the executor's path */
export function stepArgv(step: PlanStep, resolveFile: (ref: string) => string, out: string): string[] {
  const argv = [step.cmd, ...step.args.map(resolveFile)];
  for (const f of step.flags) {
    argv.push(f.flag);
    if (f.value !== true) argv.push(step.spec.flags[f.flag]!.kind === 'file' ? resolveFile(f.value) : f.value);
  }
  argv.push('--out', out);
  return argv;
}
