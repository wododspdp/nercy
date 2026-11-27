import Fastify, { type FastifyInstance } from 'fastify';
import { CONFIG } from './config.js';
import { callAnthropic } from './llm.js';
import { SYSTEM_EXPLAIN } from './prompts.js';
import { generateTask, type GenerateInput } from './generate.js';

/** Обрезает текст до n непустых строк (разбор ≤12 строк). */
function trimLines(text: string, n: number): string {
  return text
    .split('\n')
    .map((l) => l.trimEnd())
    .filter((l, i, a) => l.length > 0 || (i > 0 && a[i - 1]!.length > 0))
    .slice(0, n)
    .join('\n');
}

/**
 * ЧЕЙ ORIGIN ПУСКАЕМ (аудит 15.09).
 *
 * Стояло `Access-Control-Allow-Origin: *` — на эндпоинтах, каждый вызов которых
 * стоит денег и идёт под ключом владельца. Любая открытая в браузере страница
 * могла слать сюда POST и жечь ключ: прокси слушает 127.0.0.1, но это защищает
 * от СЕТИ, а не от вкладки на той же машине.
 *
 * Пускаем только локальные origin'ы (любой порт: vite dev 5173/5180, preview
 * 4173/4174 — они меняются), остальным заголовок не выдаём вовсе, и браузер
 * отбивает ответ сам. `file://` и расширения приходят как 'null' — им отказ.
 */
export function isLocalOrigin(origin: string | undefined): boolean {
  if (origin === undefined || origin === '') return true; // не браузер (curl, тесты) — не CORS-случай
  try {
    const u = new URL(origin);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    return u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '[::1]' || u.hostname === '::1';
  } catch {
    return false; // 'null' и прочий мусор — не origin
  }
}

export function buildServer(): FastifyInstance {
  const app = Fastify({ logger: true });

  // CORS для локального web (dev/preview) — только свои origin'ы
  app.addHook('onSend', async (req, reply, payload) => {
    const origin = req.headers.origin;
    if (isLocalOrigin(origin)) {
      if (origin !== undefined && origin !== '') reply.header('Access-Control-Allow-Origin', origin);
      reply.header('Vary', 'Origin'); // ответ зависит от Origin — иначе прокси-кэш отдаст чужой заголовок
      reply.header('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
      reply.header('Access-Control-Allow-Headers', 'content-type');
    }
    return payload;
  });
  app.options('/*', async (_req, reply) => reply.code(204).send());
  return registerRoutes(app);
}

function registerRoutes(app: FastifyInstance): FastifyInstance {
  app.get('/health', async () => ({ ok: true, model: CONFIG.model, hasKey: !!CONFIG.apiKey }));

  app.post('/api/llm/generate', async (req, reply) => {
    const body = (req.body ?? {}) as Partial<GenerateInput>;
    const input: GenerateInput = {
      tier: body.tier === 2 ? 2 : 1,
      weakPrinciples: Array.isArray(body.weakPrinciples) ? body.weakPrinciples.slice(0, 4) : [],
      ...(body.domain ? { domain: String(body.domain) } : {}),
    };
    try {
      const res = await generateTask(input, { maxAttempts: 4 });
      return res; // {ok, task?, attempts, rejections}
    } catch (e) {
      reply.code(502);
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  });

  app.post('/api/llm/explain', async (req, reply) => {
    try {
      const text = await callAnthropic(SYSTEM_EXPLAIN, JSON.stringify(req.body ?? {}), {
        maxTokens: 600,
      });
      return { ok: true, text: trimLines(text, 12) };
    } catch (e) {
      reply.code(502);
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  });

  return app;
}

/*
 * Слушаем порт ТОЛЬКО при прямом запуске: файл импортируется тестами, которые
 * бьют по маршрутам через app.inject() — поднимать при этом сокет незачем,
 * а на занятом порту тест падал бы по причине, не имеющей к нему отношения.
 */
const isDirectRun = process.argv[1] !== undefined && /server\.(ts|js)$/.test(process.argv[1]);

const start = async (): Promise<void> => {
  const app = buildServer();
  try {
    await app.listen({ port: CONFIG.port, host: '127.0.0.1' });
  } catch (err) {
    app.log.error(err);
    process.exit(1);
  }
};
if (isDirectRun) void start();
