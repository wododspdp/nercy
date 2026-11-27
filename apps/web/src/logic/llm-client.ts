import type { Task } from '@ops/tasks';
import { validateTask } from '@ops/tasks';
import type { ExplainInput } from './explain-input.js';

const PROXY_URL =
  (typeof import.meta !== 'undefined' && (import.meta as { env?: Record<string, string> }).env?.['VITE_PROXY_URL']) ||
  'http://127.0.0.1:8790';

/** Запрос разбора у proxy. Возвращает null при недоступности (фолбэк на движок). */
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

/** Запрос генерации задачи у proxy. Возвращает валидную Task или null (фолбэк curated). */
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
    // Повторная валидация на клиенте («доверяй, но проверяй»), НО барьер инварианта
    // «автор/LLM не считает» проверяет ТОЛЬКО авторскую часть: frontier и solutionExists
    // ставит движок (solver) на стороне proxy — если не отделить их до проверки,
    // валидатор зарубит легитимный ответ собственного сервера и генерация умрёт молча.
    const raw = data.task as Record<string, unknown>;
    const { frontier, solutionExists, ...authored } = raw;
    const v = validateTask(authored);
    if (!v.ok || !v.task) return null;
    // поля движка возвращаем как есть — их считал solver, не LLM
    return { ...v.task, ...(frontier !== undefined ? { frontier } : {}), ...(solutionExists !== undefined ? { solutionExists } : {}) } as Task;
  } catch {
    return null;
  }
}
