import { CONFIG } from './config.js';

export interface LlmOpts {
  maxTokens?: number;
  timeoutMs?: number;
  retries?: number;
}

/** LLM function type — lets tests inject a mock (no network calls). */
export type LlmFn = (system: string, userText: string, opts?: LlmOpts) => Promise<string>;

/**
 * AN UNRECOVERABLE CONFIGURATION FAILURE — a separate type, not an ordinary error.
 *
 * Without a key `/api/llm/generate` returned HTTP 200 and
 * `{ok:false, attempts:4, rejections:["#1: сбой — ANTHROPIC_API_KEY не задан", …×4]}`,
 * while `/api/llm/explain` on the same instance honestly returned 502. A configuration
 * failure looked like "the model generated garbage four times" — and 4 attempts ×
 * (1 + 2 retries) were spent on it. Retrying does not cure a missing key:
 * the loop must let such an error propagate instead of adding it to the counter.
 */
export class LlmConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LlmConfigError';
  }
}

/**
 * Calls the Anthropic Messages API (claude-sonnet-5). The key comes from env.
 * Retries with backoff on 429/5xx/network errors; timeout via AbortController.
 */
export const callAnthropic: LlmFn = async (system, userText, opts = {}) => {
  const key = CONFIG.apiKey;
  if (!key) throw new LlmConfigError('ANTHROPIC_API_KEY не задан (apps/proxy/.env)');
  const maxTokens = opts.maxTokens ?? 1500;
  const timeoutMs = opts.timeoutMs ?? 60_000;
  const retries = opts.retries ?? 2;

  let lastErr: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const resp = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
          'x-api-key': key,
          'anthropic-version': '2023-06-01',
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          model: CONFIG.model,
          max_tokens: maxTokens,
          // temperature is NOT sent: Claude 5 models (claude-sonnet-5) deprecated it
          system,
          messages: [{ role: 'user', content: userText }],
        }),
        signal: ctrl.signal,
      });
      if (!resp.ok) {
        const body = await resp.text();
        if ((resp.status === 429 || resp.status >= 500) && attempt < retries) {
          lastErr = new Error(`LLM ${resp.status}: ${body.slice(0, 200)}`);
          await sleep(500 * 2 ** attempt);
          continue;
        }
        throw new Error(`LLM ${resp.status}: ${body.slice(0, 300)}`);
      }
      const data = (await resp.json()) as { content?: Array<{ type: string; text?: string }> };
      const text = data.content?.filter((c) => c.type === 'text').map((c) => c.text ?? '').join('');
      if (!text) throw new Error('LLM: пустой ответ');
      return text;
    } catch (e) {
      lastErr = e;
      if (attempt < retries && !(e instanceof Error && e.message.startsWith('LLM 4'))) {
        await sleep(500 * 2 ** attempt);
        continue;
      }
      throw e;
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('LLM: неизвестная ошибка');
};

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
