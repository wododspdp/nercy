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

/** Быстрые опции скрининга при генерации (баланс скорость/устойчивость). */
const GEN_OPTS: SolveOpts = { seed: 101, R: 12, warmup: 800, horizon: 6_000, verifyLimit: 12, maxEnum: 20_000 };

/**
 * STRING-AWARE ремонт LLM-JSON за ОДИН проход (ревью HIGH: раздельные регекс-стрипперы
 * молча портили URL/пути с «//»). ВНУТРИ строк — экранирует сырые переносы/табы; ВНЕ
 * строк — режет //-комментарии и висячие запятые. Строки с «//»/«,]» не трогает.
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
    if (ch === '/' && s[i + 1] === '/') { while (i < s.length && s[i] !== '\n') i++; continue; } // //-коммент
    if (ch === ',') { // висячая запятая перед } или ]
      let j = i + 1;
      while (j < s.length && /\s/.test(s[j]!)) j++;
      if (s[j] === '}' || s[j] === ']') continue;
    }
    out += ch;
  }
  return out;
}

/**
 * Достаёт JSON из ответа LLM: снимает markdown-заборы, берёт {…}, и ЗАЩИЩАЕТСЯ
 * от типовых огрехов LLM-JSON — `//`-комментариев, висячих запятых и СЫРЫХ переносов
 * строк внутри строк (наблюдались в бенчмарках: «Expected ',' or '}'», «Bad control
 * character in string literal»). parse-first: валидный JSON не трогаем.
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
    return JSON.parse(body); // валидный JSON — парсим как есть (строки не трогаем)
  } catch {
    // fallback ТОЛЬКО на битом JSON: string-aware ремонт (parse-first не портит валидный).
    return JSON.parse(repairJsonLoose(body));
  }
}

/**
 * Пайплайн генерации: LLM → zod → screen (solvable/нетривиальна/закидывание>бюджета)
 * → solver считает frontier. Невалидные генерации отбрасываются молча (только счётчик
 * причин). Инвариант: LLM не считает — frontier/solutionExists ставит движок.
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
      // ФИДЕЛИТИ: проверяем найденное решение на hidden-подобном профиле (λ-джиттер),
      // иначе solutionExists=true может лгать (screen груб, без джиттера).
      if (sol.best) {
        const phr = passRateJitter(v.task, sol.best.config, {
          seed: 8_675_309, R: 24, warmup: 800, horizon: 6_000, jitter: 0.1,
        });
        if (phr < v.task.slo.passRate) {
          rejections.push(`#${attempt}: не держит hidden-джиттер (pass_rate ${(phr * 100).toFixed(0)}%)`);
          continue;
        }
      }
      // id: гарантируем префикс gen- (не коллизирует с curated)
      const id = v.task.id.startsWith('gen-') ? v.task.id : `gen-${v.task.id}`;
      const task: Task = { ...v.task, id, frontier: sol.frontier, solutionExists: true };
      return { ok: true, task, attempts: attempt, rejections };
    } catch (e) {
      /*
       * Отказ КОНФИГУРАЦИИ повтором не лечится: без ключа все попытки упадут
       * одинаково, а наружу уйдёт `{ok:false}` с HTTP 200 — «модель четыре раза
       * сгенерила брак» вместо «сервер не настроен». Пропускаем наружу, там
       * server.ts отдаёт честный 502 (аудит 15.09).
       */
      if (e instanceof LlmConfigError) throw e;
      rejections.push(`#${attempt}: сбой — ${e instanceof Error ? e.message : String(e)}`);
      continue;
    }
  }
  return { ok: false, attempts: maxAttempts, rejections };
}
