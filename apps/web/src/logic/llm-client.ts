import type { Task } from '@ops/tasks';
import { validateTask } from '@ops/tasks';
import type { ExplainInput } from './explain-input.js';

const PROXY_URL =
  (typeof import.meta !== 'undefined' && (import.meta as { env?: Record<string, string> }).env?.['VITE_PROXY_URL']) ||
  'http://127.0.0.1:8790';

/** Requests an explanation from the proxy. Returns null when it is unavailable (fallback to the engine). */
export async function fetchExplain(input: ExplainInput): Promise<string | null> {
  try {
    const resp = await fetch(`${PROXY_URL}/api/llm/explain`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(input),
    });
    if (!resp.ok) return null;
    const data = (await resp.json()) as { ok?: boolean; text?: string };
    return data.ok && data.text ? data.text : null;
  } catch {
    return null;
  }
}

/** Requests task generation from the proxy. Returns a valid Task or null (fallback to curated tasks). */
export async function fetchGenerate(input: { tier: 1 | 2; weakPrinciples: string[]; domain?: string }): Promise<Task | null> {
  try {
    const resp = await fetch(`${PROXY_URL}/api/llm/generate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(input),
    });
    if (!resp.ok) return null;
    const data = (await resp.json()) as { ok?: boolean; task?: unknown };
    if (!data.ok || !data.task) return null;
    // The task is validated again on the client ("trust but verify"), BUT the barrier of the invariant
    // "the author/LLM does not compute" checks ONLY the authored part: frontier and solutionExists
    // are set by the engine (solver) on the proxy side — if they are not separated before the check,
    // the validator rejects a legitimate answer of our own server and generation dies silently.
    const raw = data.task as Record<string, unknown>;
    const { frontier, solutionExists, ...authored } = raw;
    const v = validateTask(authored);
    if (!v.ok || !v.task) return null;
    // engine fields are returned as is — they were computed by the solver, not the LLM
    return { ...v.task, ...(frontier !== undefined ? { frontier } : {}), ...(solutionExists !== undefined ? { solutionExists } : {}) } as Task;
  } catch {
    return null;
  }
}
