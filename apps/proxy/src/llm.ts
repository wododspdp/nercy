import { CONFIG } from './config.js';

export interface LlmOpts {
  maxTokens?: number;
  timeoutMs?: number;
  retries?: number;
}

/** Тип функции LLM — для инъекции мока в тестах (сеть не дёргается). */
export type LlmFn = (system: string, userText: string, opts?: LlmOpts) => Promise<string>;

/**
 * НЕУСТРАНИМЫЙ ОТКАЗ КОНФИГУРАЦИИ — отдельный тип, а не обычная ошибка.
 *
 * Аудит 15.09: без ключа `/api/llm/generate` отдавал HTTP 200 и
 * `{ok:false, attempts:4, rejections:["#1: сбой — ANTHROPIC_API_KEY не задан", …×4]}`,
 * тогда как `/api/llm/explain` на том же инстансе честно отдавал 502. Отказ
 * настройки выглядел как «модель четыре раза сгенерила брак» — и на него
 * тратилось 4 попытки × (1 + 2 ретрая). Повтор не лечит отсутствие ключа:
 * такую ошибку цикл обязан пропускать наружу, а не складывать в счётчик.
 */
export class LlmConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LlmConfigError';
  }
}

/**
 * Вызов Anthropic Messages API (claude-sonnet-5). Ключ из env.
 * Ретраи с backoff на 429/5xx/сетевые; таймаут через AbortController.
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
          // temperature НЕ отправляем: модели Claude 5 (claude-sonnet-5) его депрекейтнули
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
