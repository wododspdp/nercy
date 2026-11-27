/**
 * The LLM is a pluggable provider. The LLM only ASSEMBLES commands and RETELLS output; everything it returns
 * goes through deterministic checks (`ask-plan.ts`, `ask-retell.ts`) — it is not trusted.
 *
 * Providers:
 *   - `StubProvider` — recorded answers (tests, demo): deterministic, no network;
 *   - `ClaudeProvider` — Claude API (Messages API, POST /v1/messages). The key comes ONLY from the environment
 *     (`ANTHROPIC_API_KEY`); without a key — a clear refusal. The key never reaches a log or an error message.
 *     Model — `claude-opus-5-5` (default) or `claude-sonnet-5-5` (`OPS_ASK_MODEL`); anything else is refused.
 *     Raw HTTP via `fetch` rather than the SDK: the SDK is not in the repository lockfile and installs are offline.
 */
import { ASK_PLAN_FORMAT } from './ask-plan.js';
import { catalogText } from './ask-catalog.js';

export type AskPurpose = 'plan' | 'retell';
export interface LlmRequest { purpose: AskPurpose; system: string; user: string; utterance: string }
export interface LlmProvider { readonly name: string; complete(req: LlmRequest): Promise<string> }

export class AskLlmError extends Error {}

/** stub record: for an utterance — the plan answer and (optionally) the retelling; `planAfterAnswer` — after the owner's reply */
export interface StubRecord { utterance: string; plan: string; retell?: string; planAfterAnswer?: string }

export class StubProvider implements LlmProvider {
  readonly name = 'stub';
  readonly calls: LlmRequest[] = [];
  constructor(private readonly records: readonly StubRecord[]) {}
  complete(req: LlmRequest): Promise<string> {
    this.calls.push(req);
    const r = this.records.find((x) => x.utterance === req.utterance);
    if (r === undefined) return Promise.reject(new AskLlmError(`заглушка: нет записи для реплики «${req.utterance}»`));
    if (req.purpose === 'retell') {
      return r.retell !== undefined ? Promise.resolve(r.retell) : Promise.reject(new AskLlmError('заглушка: нет записанного пересказа'));
    }
    const answered = req.user.includes('ОТВЕТЫ ВЛАДЕЛЬЦА:');
    return Promise.resolve(answered && r.planAfterAnswer !== undefined ? r.planAfterAnswer : r.plan);
  }
}

export const ASK_MODELS = ['claude-opus-5-5', 'claude-sonnet-5-5'] as const;
export const ASK_DEFAULT_MODEL = 'claude-opus-5-5';

export interface ClaudeOpts { env?: Record<string, string | undefined>; fetch?: typeof fetch; model?: string }

export class ClaudeProvider implements LlmProvider {
  readonly name: string;
  private readonly key: string;
  private readonly model: string;
  private readonly f: typeof fetch;
  constructor(opts: ClaudeOpts = {}) {
    const env = opts.env ?? process.env;
    const key = env['ANTHROPIC_API_KEY'];
    if (key === undefined || key.trim() === '') {
      throw new AskLlmError('нет ключа Claude API: задайте переменную окружения ANTHROPIC_API_KEY (ключ не хранится ни в коде, ни в файлах). Без LLM: ops ask … --provider stub --stub <записи.json>');
    }
    const model = opts.model ?? env['OPS_ASK_MODEL'] ?? ASK_DEFAULT_MODEL;
    if (!(ASK_MODELS as readonly string[]).includes(model)) throw new AskLlmError(`модель «${model}» не разрешена: ${ASK_MODELS.join(' | ')}`);
    this.key = key.trim();
    this.model = model;
    this.name = `claude:${model}`;
    this.f = opts.fetch ?? fetch;
  }
  async complete(req: LlmRequest): Promise<string> {
    let res: Response;
    try {
      res = await this.f('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-api-key': this.key,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify({
          model: this.model,
          max_tokens: 16000,
          system: req.system,
          messages: [{ role: 'user', content: req.user }],
          output_config: { effort: req.purpose === 'plan' ? 'medium' : 'low' },
          // no server-side fallbacks: only the allowed model may answer; a refusal stays a refusal
        }),
      });
    } catch (e) {
      throw new AskLlmError(`Claude API недоступен: ${e instanceof Error ? e.message : String(e)}`);
    }
    const body = await res.text();
    if (!res.ok) throw new AskLlmError(`Claude API: HTTP ${res.status}${safeErr(body)}`);
    let j: { model?: string; stop_reason?: string; content?: Array<{ type: string; text?: string }> };
    try { j = JSON.parse(body) as typeof j; } catch { throw new AskLlmError('Claude API: ответ не JSON'); }
    if (j.stop_reason === 'refusal') throw new AskLlmError('Claude API отказал в ответе (refusal)');
    if (typeof j.model === 'string' && !j.model.startsWith(this.model)) throw new AskLlmError(`Claude API ответил моделью «${j.model}», а не ${this.model} — ответ не принят`);
    const text = (j.content ?? []).filter((b) => b.type === 'text').map((b) => b.text ?? '').join('');
    if (text.trim() === '') throw new AskLlmError(`Claude API: пустой ответ (stop_reason ${j.stop_reason ?? '—'})`);
    return text;
  }
}

/** API error text without echoing the request (it contains no key, but the request body is not repeated either) */
function safeErr(body: string): string {
  try {
    const m = (JSON.parse(body) as { error?: { message?: string } }).error?.message;
    return typeof m === 'string' ? ` — ${m.slice(0, 300)}` : '';
  } catch { return ''; }
}

/* ── LLM prompts ──────────────────────────────────────────────────── */

export function planSystem(): string {
  return [
    'Ты собираешь КОМАНДЫ инструмента ops (моделирование операционных процессов) по вопросу владельца бизнеса.',
    'Ты НЕ считаешь и НЕ придумываешь числа. Число в аргументе допустимо, только если оно буквально есть в реплике владельца',
    '(from.kind = "utterance"), в файле модели по пути (from.kind = "model", path) или в выводе прошлого шага (from.kind = "output", step, path).',
    'Числа, которого нет в этих источниках, не ставь — оставь флаг пустым и задай вопрос в "questions". Порядковые слова («второй») — не числа.',
    'Флаги, которые не нужны, не ставь: у команд есть свои значения по умолчанию. Пути вывода (--out) не ставь — их назначает исполнитель.',
    'Только команды и флаги из каталога; если ничего не подходит — верни "refuse".',
    'Изменение процесса («взять ещё человека», «вечерняя смена») выражай рычагами модели: variant --levers <id> → compare @model @s<N>.',
    '',
    'КАТАЛОГ:',
    catalogText(),
    '',
    'Ответ — ТОЛЬКО JSON такого вида:',
    ASK_PLAN_FORMAT,
  ].join('\n');
}

export function planUser(utterance: string, modelSummary: string, files: ReadonlyArray<{ id: string; label: string }>, answers: readonly string[] = []): string {
  return [
    `РЕПЛИКА ВЛАДЕЛЬЦА: ${utterance}`,
    ...(answers.length > 0 ? [`ОТВЕТЫ ВЛАДЕЛЬЦА: ${answers.join(' | ')}`] : []),
    '',
    'ФАЙЛЫ:',
    ...files.map((f) => `- ${f.id}: ${f.label}`),
    '',
    'МОДЕЛЬ:',
    modelSummary,
  ].join('\n');
}

export function retellSystem(): string {
  return [
    'Перескажи владельцу бизнеса результат команд ops простым русским языком, коротко (3–6 предложений), ответ на его вопрос — первой фразой.',
    'Числа САМ НЕ ПИШИ и не пересчитывай (никаких сумм, процентов, разниц, округлений, перевода единиц).',
    'Каждое число вставляй ссылкой {{s<номер шага>:<путь в JSON-выводе шага>}} — например {{s2:result.rows[1].diff}}; код подставит',
    'число вместе с его интервалом. Если вывод говорит «неразличимо» / «не проверено» / «допущение» — скажи это прямо.',
    'Ответ — JSON: {"text": "…"}',
  ].join('\n');
}

export function retellUser(utterance: string, steps: ReadonlyArray<{ n: number; cmd: string; argv: readonly string[] }>, outputs: ReadonlyMap<number, unknown>, maxChars = 60000): string {
  const parts = [`ВОПРОС ВЛАДЕЛЬЦА: ${utterance}`, ''];
  for (const s of steps) {
    const j = JSON.stringify(outputs.get(s.n) ?? null);
    parts.push(`ШАГ ${s.n}: ops ${s.argv.join(' ')}`, j.length > maxChars ? j.slice(0, maxChars) + ' …(обрезано)' : j, '');
  }
  return parts.join('\n');
}
