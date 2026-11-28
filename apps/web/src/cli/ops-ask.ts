/**
 * CONVERSATIONAL ENTRY POINT — `ops ask "<utterance>"`.
 *
 *   ops ask "what if mechanic 3 takes the evening shift?" --model <model.json> [--file <more.json>]…
 *           [--answer "answer to a question"]… [--yes] [--plan-only] [--work <dir>] [--out <envelope.json>]
 *           [--provider claude|stub] [--stub <records.json>]
 *
 * Path: utterance → the LLM builds a plan from ops COMMANDS (whitelist `logic/ask-catalog.ts`) → deterministic check
 * (`logic/ask-plan.ts`: commands/flags, numbers only with a source, ids from the model) + the command's real argument
 * parser → the plan is shown to the owner → on confirmation (or `--yes`) the steps run through THE SAME `opsMain` as
 * from the console → the LLM retells the JSON output → retelling check (`logic/ask-retell.ts`: every number comes from
 * the output, with its interval) → text for the owner. A rejected retelling is not shown — a code-built summary is.
 *
 * Exit codes: 0 — done; 1 — plan rejected / a step failed / LLM unavailable; 2 — arguments;
 * 4 — an owner answer or confirmation is needed (nothing was run).
 */
import { existsSync, mkdtempSync, readFileSync, writeFileSync, renameSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { envelope, opsMeta, issue, warnIssue, type OpsIssue } from './envelope.js';
import { checkPlan, checkDeferred, sourceText, stepArgv, type AskAnswer, type AskContext, type AskFile, type PlanCheck, type PlanStep } from '../logic/ask-plan.js';
import { checkRetell, fallbackSummary } from '../logic/ask-retell.js';
import { AskLlmError, ClaudeProvider, StubProvider, planSystem, planUser, retellSystem, retellUser, type LlmProvider, type StubRecord } from '../logic/ask-llm.js';

export const ASK_USAGE = 'usage: ops ask "<реплика>" --model <модель.json> [--file f]… [--answer «…»]… [--yes] [--plan-only] [--work <папка>] [--out f] [--provider claude|stub] [--stub <записи.json>]';

export interface AskDeps {
  provider?: LlmProvider;
  /** plan confirmation; absent — readline on a TTY, without a TTY — "--yes required" */
  confirm?: (planText: string) => Promise<boolean>;
  /** question to the owner; null — no answer */
  askOwner?: (q: string) => Promise<string | null>;
  /** command runner (the `opsMain` hub by default) */
  run?: (argv: readonly string[], log: (s: string) => void, stdout: (s: string) => void) => Promise<number>;
}

interface AskArgs { utterance: string; model: string; files: string[]; answers: string[]; yes: boolean; planOnly: boolean; work?: string; out?: string; provider: 'claude' | 'stub'; stub?: string }

export function parseAskArgs(argv: readonly string[]): { ok: true; args: AskArgs } | { ok: false; error: string } {
  const rest = argv.slice(1);
  const a: Partial<AskArgs> & { files: string[]; answers: string[] } = { files: [], answers: [], yes: false, planOnly: false, provider: 'claude' };
  const pos: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const f = rest[i]!;
    if (!f.startsWith('--')) { pos.push(f); continue; }
    if (f === '--yes') { a.yes = true; continue; }
    if (f === '--plan-only') { a.planOnly = true; continue; }
    const v = rest[i + 1];
    if (!['--model', '--file', '--answer', '--work', '--out', '--provider', '--stub'].includes(f)) return { ok: false, error: `неизвестный флаг ${f}` };
    if (v === undefined || v === '') return { ok: false, error: `${f}: нет значения` };
    i++;
    if (f === '--model') a.model = v;
    else if (f === '--file') a.files.push(v);
    else if (f === '--answer') a.answers.push(v);
    else if (f === '--work') a.work = v;
    else if (f === '--out') a.out = v;
    else if (f === '--stub') a.stub = v;
    else if (v === 'claude' || v === 'stub') a.provider = v;
    else return { ok: false, error: `--provider: claude | stub, получено «${v}»` };
  }
  if (pos.length !== 1 || pos[0]!.trim() === '') return { ok: false, error: 'нужна ровно одна реплика в кавычках' };
  if (a.model === undefined) return { ok: false, error: 'нужен --model <модель.json>' };
  if (a.provider === 'stub' && a.stub === undefined) return { ok: false, error: '--provider stub — нужен --stub <записи.json>' };
  if (a.stub !== undefined && a.provider !== 'stub') return { ok: false, error: '--stub — только с --provider stub' };
  if (a.yes && a.planOnly) return { ok: false, error: '--yes и --plan-only — одно из двух' };
  return { ok: true, args: { ...a, utterance: pos[0]!, model: a.model } as AskArgs };
}

/** model steps/levers and a hint for the LLM (with paths — for from.model) */
export function modelInfo(doc: unknown): { stations: string[]; levers: string[]; summary: string } {
  const d = (doc ?? {}) as Record<string, unknown>;
  const isPkg = d['model'] !== undefined && typeof d['model'] === 'object';
  const root = (isPkg ? d['model'] : d['net']) as Record<string, unknown> | undefined;
  const prefix = isPkg ? 'model' : 'net';
  const stations = Array.isArray(root?.['stations']) ? (root!['stations'] as Array<Record<string, unknown>>) : [];
  const levers = Array.isArray(root?.['levers']) ? (root!['levers'] as Array<Record<string, unknown>>) : [];
  const title = ((d['manifest'] as Record<string, unknown> | undefined)?.['title'] as string | undefined) ?? '';
  const lines = [
    ...(title ? [`Название: ${title}`] : []),
    `Единица времени: ${String(root?.['timeUnit'] ?? 'не указана')}`,
    'Шаги (id — подпись, путь):',
    ...stations.map((s, i) => `- ${String(s['id'])} — ${String(s['label'] ?? '')} (${prefix}.stations[${i}])`),
    'Рычаги (id — что меняет, путь):',
    ...(levers.length > 0 ? levers.map((l, i) => `- ${String(l['id'])} — ${String(l['label'] ?? l['title'] ?? '')} (${prefix}.levers[${i}])`) : ['- нет']),
  ];
  return { stations: stations.map((s) => String(s['id'])), levers: levers.map((l) => String(l['id'])), summary: lines.join('\n') };
}

/** the command's real argument parser on stub paths — the whitelist is no wider than what the command accepts */
export async function askDryParser(): Promise<(st: PlanStep) => string | null> {
  const { parseOpsArgs } = await import('./ops-run.js');
  const { parseAgentStepArgs } = await import('./ops-agent-step.js');
  const { parseModuleArgs } = await import('./ops-funnel.js');
  return (st) => {
    const argv = stepArgv(st, (ref) => `__ask__/${ref.slice(1)}.json`, `__ask__/out-${st.n}.json`);
    const r = st.spec.parser === 'hub' ? parseOpsArgs(argv) : st.spec.parser === 'agent-step' ? parseAgentStepArgs(argv) : parseModuleArgs(argv);
    return r.ok ? null : r.error;
  };
}

/** shows the plan to the owner: commands as typed in the console, each number with its source */
export function planText(check: PlanCheck, files: readonly AskFile[]): string {
  const name = (ref: string): string => ref.startsWith('@s') ? `<файл шага ${ref.slice(2)}>` : basename(files.find((f) => f.id === ref)?.path ?? ref);
  const lines: string[] = ['План (команды ops):'];
  for (const st of check.steps) {
    lines.push(`  ${st.n}. ops ${stepArgv(st, name, '…').slice(0, -2).join(' ')}`, `     — ${st.spec.what}`);
    for (const f of st.flags) if (f.source !== undefined) lines.push(`     ${f.flag} ${String(f.value)}: ${sourceText(f.source)}`);
  }
  for (const n of check.notes) lines.push(`  ⚠ ${n}`);
  return lines.join('\n');
}

function writeAtomicJson(path: string, doc: unknown): void {
  const tmp = `${path}.tmp-${process.pid}`;
  writeFileSync(tmp, JSON.stringify(doc, null, 2) + '\n', 'utf-8');
  renameSync(tmp, path);
}

export async function opsAskMain(argv: readonly string[], log: (s: string) => void, stdout: (s: string) => void, deps: AskDeps = {}): Promise<number> {
  const p = parseAskArgs(argv);
  const finish = (status: 'ok' | 'invalid' | 'refused' | 'error', code: 0 | 1 | 2 | 4, errors: OpsIssue[], warnings: OpsIssue[], result: Record<string, unknown>, out?: string): number => {
    if (out !== undefined) {
      const doc = { ...envelope(status, opsMeta('ask'), errors, warnings, result), code };
      try { if (out === '-') stdout(JSON.stringify(doc, null, 2) + '\n'); else writeAtomicJson(out, doc); } catch (e) { log(`ops ask: конверт не записан в ${out}: ${e instanceof Error ? e.message : String(e)}`); return 3; }
    }
    return code;
  };
  if (!p.ok) { log(`ops ask: ${p.error}\n${ASK_USAGE}`); return finish('error', 2, [issue('E_ARGS', p.error)], [], {}); }
  const a = p.args;
  const say = (s: string): void => { if (a.out !== '-') stdout(s + '\n'); else log(s); };

  // model and files
  const files: AskFile[] = [{ id: '@model', path: resolve(a.model), label: `модель ${basename(a.model)}` }, ...a.files.map((f, i) => ({ id: `@f${i + 1}`, path: resolve(f), label: basename(f) }))];
  let model: unknown;
  try { model = JSON.parse(readFileSync(a.model, 'utf-8')) as unknown; } catch (e) {
    const t = `модель не читается: ${e instanceof Error ? e.message : String(e)}`;
    log(`ops ask: ${t}`);
    return finish('error', 2, [issue('E_READ', t)], [], {}, a.out);
  }
  const info = modelInfo(model);

  // provider
  let provider: LlmProvider;
  try {
    if (deps.provider !== undefined) provider = deps.provider;
    else if (a.provider === 'stub') provider = new StubProvider(JSON.parse(readFileSync(a.stub!, 'utf-8')) as StubRecord[]);
    else provider = new ClaudeProvider();
  } catch (e) {
    const t = e instanceof Error ? e.message : String(e);
    log(`ops ask: ⛔ ${t}`);
    return finish('refused', 1, [issue('E_LLM', t)], [], { utterance: a.utterance }, a.out);
  }
  log(`ops ask: LLM — ${provider.name}`);

  const ctx: AskContext = { utterance: a.utterance, answers: [...a.answers], files, model, stations: info.stations, levers: info.levers };
  const dry = await askDryParser();
  const interactive = !a.yes && (deps.askOwner !== undefined || process.stdin.isTTY === true);
  const rl = deps.askOwner === undefined && deps.confirm === undefined && interactive ? createInterface({ input: process.stdin, output: process.stderr }) : undefined;
  const askOwner = deps.askOwner ?? (rl ? async (q: string) => { const s = (await rl.question(`${q}\n> `)).trim(); return s === '' ? null : s; } : undefined);
  try {
    // plan (+ up to two rounds of questions to the owner)
    let check: PlanCheck | undefined;
    for (let round = 0; round < 3; round++) {
      let text: string;
      try { text = await provider.complete({ purpose: 'plan', system: planSystem(), user: planUser(a.utterance, info.summary, files, (ctx.answers ?? []).map((x) => typeof x === 'string' ? x : `${x.flag}: ${x.text}`)), utterance: a.utterance }); } catch (e) {
        const t = e instanceof AskLlmError ? e.message : `LLM: ${e instanceof Error ? e.message : String(e)}`;
        log(`ops ask: ⛔ ${t}`);
        return finish('refused', 1, [issue('E_LLM', t)], [], { utterance: a.utterance }, a.out);
      }
      check = checkPlan(text, ctx, dry);
      if (check.status !== 'needs-answer' || askOwner === undefined || !interactive) break;
      // an answer is bound to the flag of its question: "10" about --R cannot become a source for --speed
      const got: AskAnswer[] = [];
      for (const q of check.questions) { const ans = await askOwner(q.text); if (ans !== null) got.push(q.flag !== undefined ? { text: ans, flag: q.flag } : ans); }
      if (got.length === 0) break;
      (ctx.answers as AskAnswer[]).push(...got);
    }
    const plan = check!;
    const planDoc = { status: plan.status, steps: plan.steps.map((s) => ({ n: s.n, cmd: s.cmd, args: s.args, flags: s.flags })), questions: plan.questions, rejections: plan.rejections, notes: plan.notes };
    if (plan.status === 'rejected') {
      say(`⛔ План отклонён:\n${plan.rejections.map((r) => `  - ${r}`).join('\n')}`);
      return finish('invalid', 1, plan.rejections.map((r) => issue('E_PLAN', r)), [], { utterance: a.utterance, plan: planDoc }, a.out);
    }
    if (plan.steps.length > 0) say(planText(plan, files));
    if (plan.status === 'needs-answer') {
      say(`❓ Нужен ваш ответ (ничего не запущено):\n${plan.questions.map((q) => `  - ${q.text}`).join('\n')}\n  Ответ — в реплике или флагом --answer «…»`);
      return finish('refused', 4, [], plan.questions.map((q) => warnIssue('W_NEEDS_ANSWER', q.text)), { utterance: a.utterance, plan: planDoc }, a.out);
    }
    if (a.planOnly) return finish('ok', 0, [], [], { utterance: a.utterance, plan: planDoc, executed: false }, a.out);
    let go = a.yes;
    if (!go) {
      if (deps.confirm !== undefined) go = await deps.confirm(planText(plan, files));
      else if (rl !== undefined) go = /^(да|д|y|yes)$/i.test((await rl.question('Выполнить? [да/нет] ')).trim());
      else {
        say('Нужно подтверждение: запустите с --yes (или в терминале — ответьте «да»). Ничего не запущено.');
        return finish('refused', 4, [], [warnIssue('W_NOT_CONFIRMED', 'нужно подтверждение (--yes)')], { utterance: a.utterance, plan: planDoc, executed: false }, a.out);
      }
      if (!go) { say('Отменено владельцем. Ничего не запущено.'); return finish('refused', 4, [], [warnIssue('W_CANCELLED', 'отменено владельцем')], { utterance: a.utterance, plan: planDoc, executed: false }, a.out); }
    }

    // execution — through the same hub
    const run = deps.run ?? (async (av: readonly string[], lg: (s: string) => void, so: (s: string) => void) => (await import('./ops-run.js')).opsMain(av, lg, so));
    const work = a.work !== undefined ? resolve(a.work) : mkdtempSync(join(tmpdir(), 'ops-ask-'));
    mkdirSync(work, { recursive: true });
    const outputs = new Map<number, unknown>();
    const stepFiles = new Map<number, string>();
    const ran: Array<{ n: number; cmd: string; argv: string[]; code: number; out: string }> = [];
    const errors: OpsIssue[] = [];
    const resolveFile = (ref: string): string => ref.startsWith('@s') ? stepFiles.get(Number(ref.slice(2)))! : files.find((f) => f.id === ref)!.path;
    for (const st of plan.steps) {
      const def = checkDeferred(st, outputs);
      if (def.length > 0) { errors.push(...def.map((d) => issue('E_PLAN', d))); say(`⛔ ${def.join('\n⛔ ')}`); break; }
      const outPath = join(work, `step-${st.n}-${st.cmd}.json`);
      if (existsSync(outPath)) { const t = `${outPath} уже есть — не затираю (укажите пустую папку --work)`; errors.push(issue('E_WORK', t)); say(`⛔ ${t}`); break; }
      const av = stepArgv(st, resolveFile, outPath);
      let captured = '';
      log(`ops ask: шаг ${st.n}: ops ${av.map((x) => x.startsWith(work) ? basename(x) : x).join(' ')}`);
      const code = await run(av, (s) => log(`  ${s}`), (s) => { captured += s; });
      let doc: unknown;
      try { doc = JSON.parse(st.spec.produces === 'artifact' ? captured : readFileSync(outPath, 'utf-8')) as unknown; } catch { doc = undefined; }
      ran.push({ n: st.n, cmd: st.cmd, argv: av, code, out: outPath });
      if (doc !== undefined) outputs.set(st.n, doc);
      if (st.spec.produces === 'artifact') stepFiles.set(st.n, outPath);
      if (code !== 0 || doc === undefined || (doc as Record<string, unknown>)['status'] !== 'ok') {
        const t = `шаг ${st.n} (${st.cmd}) не прошёл: код ${code}, статус ${String((doc as Record<string, unknown> | undefined)?.['status'] ?? 'нет конверта')}`;
        errors.push(issue('E_STEP', t));
        say(`⛔ ${t}`);
        break;
      }
    }

    // retelling
    const shown = ran.map((r) => ({ n: r.n, cmd: r.cmd, argv: r.argv.map((x) => x.startsWith(work) ? basename(x) : files.find((f) => f.path === x) ? basename(x) : x) }));
    let retell: { ok: boolean; text: string; problems: string[]; by: string };
    try {
      const t = await provider.complete({ purpose: 'retell', system: retellSystem(), user: retellUser(a.utterance, shown, outputs), utterance: a.utterance });
      const c = checkRetell(t, outputs);
      retell = { ...c, by: c.ok ? provider.name : 'code' };
    } catch (e) {
      retell = { ok: false, text: '', problems: [`LLM: ${e instanceof Error ? e.message : String(e)}`], by: 'code' };
    }
    const warnings: OpsIssue[] = [];
    if (retell.ok) say(`\n${retell.text}`);
    else {
      warnings.push(...retell.problems.map((x) => warnIssue('W_RETELL_REJECTED', x)));
      const fb = fallbackSummary(ran, outputs);
      say(`\n⚠ Пересказ LLM отклонён проверкой:\n${retell.problems.map((x) => `  - ${x}`).join('\n')}\nСводка кодом:\n${fb}`);
      retell = { ...retell, text: fb };
    }
    say(`\nФайлы вывода: ${work}`);
    const result = { utterance: a.utterance, plan: planDoc, executed: true, work, steps: ran.map((r) => ({ n: r.n, cmd: r.cmd, code: r.code, out: basename(r.out) })), retell };
    return errors.length > 0 ? finish('invalid', 1, errors, warnings, result, a.out) : finish('ok', 0, [], warnings, result, a.out);
  } finally {
    rl?.close();
  }
}
