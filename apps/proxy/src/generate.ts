import { validateTask, type Task } from '@ops/tasks';
import { screenTask, solveTask, passRateJitter, type SolveOpts } from '@ops/solver';
import { callAnthropic, LlmConfigError, type LlmFn } from './llm.js';
import { SYSTEM_GENERATE } from './prompts.js';

export interface GenerateInput {
  tier: 1 | 2;
  weakPrinciples: string[];
  domain?: string;
}

export interface GenerateResult {
  ok: boolean;
  task?: Task;
  attempts: number;
  rejections: string[];
}

/** Fast screening options for generation (a balance of speed and stability). */
const GEN_OPTS: SolveOpts = { seed: 101, R: 12, warmup: 800, horizon: 6_000, verifyLimit: 12, maxEnum: 20_000 };

/**
 * STRING-AWARE repair of LLM JSON in ONE pass (separate regex strippers silently
 * corrupted URLs/paths containing "//"). INSIDE strings it escapes raw line breaks/tabs;
 * OUTSIDE strings it removes // comments and trailing commas. Strings containing "//" or ",]" are left alone.
 */
function repairJsonLoose(s: string): string {
  let out = '', inStr = false, esc = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!;
    if (inStr) {
      if (esc) { out += ch; esc = false; continue; }
      if (ch === '\\') { out += ch; esc = true; continue; }
      if (ch === '"') { inStr = false; out += ch; continue; }
      if (ch === '\n') { out += '\\n'; continue; }
      if (ch === '\r') { out += '\\r'; continue; }
      if (ch === '\t') { out += '\\t'; continue; }
      out += ch;
      continue;
    }
    if (ch === '"') { inStr = true; out += ch; continue; }
    if (ch === '/' && s[i + 1] === '/') { while (i < s.length && s[i] !== '\n') i++; continue; } // a // comment
    if (ch === ',') { // a trailing comma before } or ]
      let j = i + 1;
      while (j < s.length && /\s/.test(s[j]!)) j++;
      if (s[j] === '}' || s[j] === ']') continue;
    }
    out += ch;
  }
  return out;
}

/**
 * Extracts JSON from an LLM reply: strips markdown fences, takes {…}, and GUARDS against
 * typical LLM-JSON flaws — `//` comments, trailing commas and RAW line breaks inside
 * strings (seen in benchmarks: "Expected ',' or '}'", "Bad control character in string
 * literal"). Parse-first: valid JSON is left untouched.
 */
export function extractJson(text: string): unknown {
  let t = text.trim();
  const fence = t.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fence?.[1]) t = fence[1].trim();
  const start = t.indexOf('{');
  const end = t.lastIndexOf('}');
  if (start < 0 || end < 0) throw new Error('в ответе нет JSON');
  const body = t.slice(start, end + 1);
  try {
    return JSON.parse(body); // valid JSON — parse as is (strings untouched)
  } catch {
    // fallback ONLY for broken JSON: string-aware repair (parse-first never spoils valid JSON).
    return JSON.parse(repairJsonLoose(body));
  }
}

/**
 * Generation pipeline: LLM → zod → screen (solvable / non-trivial / brute force exceeds the budget)
 * → the solver computes the frontier. Invalid generations are dropped silently (only a counter
 * of reasons is kept). Invariant: the LLM does not compute — frontier/solutionExists are set by the engine.
 */
export async function generateTask(
  input: GenerateInput,
  deps: { llm?: LlmFn; maxAttempts?: number; opts?: SolveOpts } = {},
): Promise<GenerateResult> {
  const llm = deps.llm ?? callAnthropic;
  const maxAttempts = deps.maxAttempts ?? 3;
  const opts = deps.opts ?? GEN_OPTS;
  const rejections: string[] = [];

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const text = await llm(SYSTEM_GENERATE, JSON.stringify(input), { maxTokens: 2200 });
      const json = extractJson(text);
      const v = validateTask(json);
      if (!v.ok || !v.task) {
        rejections.push(`#${attempt}: невалидна — ${v.issues[0]?.path}: ${v.issues[0]?.message}`);
        continue;
      }
      const screen = screenTask(v.task, opts);
      if (!screen.accepted) {
        rejections.push(`#${attempt}: отбракована — ${screen.reason}`);
        continue;
      }
      const sol = solveTask(v.task, opts);
      // FIDELITY: check the found solution on a hidden-like profile (λ jitter),
      // otherwise solutionExists=true may lie (the screen is coarse, without jitter).
      if (sol.best) {
        const phr = passRateJitter(v.task, sol.best.config, {
          seed: 8_675_309, R: 24, warmup: 800, horizon: 6_000, jitter: 0.1,
        });
        if (phr < v.task.slo.passRate) {
          rejections.push(`#${attempt}: не держит hidden-джиттер (pass_rate ${(phr * 100).toFixed(0)}%)`);
          continue;
        }
      }
      // id: guarantee the gen- prefix (no collision with curated tasks)
      const id = v.task.id.startsWith('gen-') ? v.task.id : `gen-${v.task.id}`;
      const task: Task = { ...v.task, id, frontier: sol.frontier, solutionExists: true };
      return { ok: true, task, attempts: attempt, rejections };
    } catch (e) {
      /*
       * A CONFIGURATION failure is not cured by a retry: without a key every attempt fails
       * the same way, and the caller would get `{ok:false}` with HTTP 200 — "the model generated
       * garbage four times" instead of "the server is not configured". Let it propagate;
       * server.ts answers with an honest 502.
       */
      if (e instanceof LlmConfigError) throw e;
      rejections.push(`#${attempt}: сбой — ${e instanceof Error ? e.message : String(e)}`);
      continue;
    }
  }
  return { ok: false, attempts: maxAttempts, rejections };
}
