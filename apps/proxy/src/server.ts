import Fastify, { type FastifyInstance } from 'fastify';
import { CONFIG } from './config.js';
import { callAnthropic } from './llm.js';
import { SYSTEM_EXPLAIN } from './prompts.js';
import { generateTask, type GenerateInput } from './generate.js';

/** Trims text to n non-empty lines (an explanation is ≤12 lines). */
function trimLines(text: string, n: number): string {
  return text
    .split('\n')
    .map((l) => l.trimEnd())
    .filter((l, i, a) => l.length > 0 || (i > 0 && a[i - 1]!.length > 0))
    .slice(0, n)
    .join('\n');
}

/**
 * WHICH ORIGINS ARE ALLOWED.
 *
 * It used to be `Access-Control-Allow-Origin: *` — on endpoints where every call costs
 * money and runs under the owner's key. Any page open in the browser could POST here
 * and burn the key: the proxy listens on 127.0.0.1, but that protects against the
 * NETWORK, not against a tab on the same machine.
 *
 * Only local origins are allowed (any port: vite dev 5173/5180, preview 4173/4174 —
 * they change); others get no header at all, and the browser rejects the response
 * itself. `file://` and extensions arrive as 'null' — they are refused.
 */
export function isLocalOrigin(origin: string | undefined): boolean {
  if (origin === undefined || origin === '') return true; // not a browser (curl, tests) — not a CORS case
  try {
    const u = new URL(origin);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    return u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '[::1]' || u.hostname === '::1';
  } catch {
    return false; // 'null' and other junk — not an origin
  }
}

export function buildServer(): FastifyInstance {
  const app = Fastify({ logger: true });

  // CORS for the local web app (dev/preview) — local origins only
  app.addHook('onSend', async (req, reply, payload) => {
    const origin = req.headers.origin;
    if (isLocalOrigin(origin)) {
      if (origin !== undefined && origin !== '') reply.header('Access-Control-Allow-Origin', origin);
      reply.header('Vary', 'Origin'); // the response depends on Origin — otherwise a caching proxy would serve someone else's header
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
 * Listen on the port ONLY when run directly: the file is imported by tests that hit
 * the routes through app.inject() — no socket is needed for that, and on a busy
 * port the test would fail for a reason unrelated to it.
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
