/**
 * UX-аудит 06.11 (CDP): черновик сети не сохранялся вообще — в localStorage был только `ui.view`, перезагрузка
 * или закрытая вкладка стирали собранную схему, если её не сохранили руками через «Версии». Здесь — чистая часть
 * автосохранения: ключ, обёртка записи, разбор. Хранилище — localStorage браузера (локальный инструмент, один
 * пользователь); секреты сюда не попадают — запись строится тем же экспортом, что отказывает при секрете в слоях.
 */
export const DRAFT_KEY = 'designer.draft.v1';
export const DRAFT_DEBOUNCE_MS = 600;

export interface DraftStorage {
  getItem(k: string): string | null;
  setItem(k: string, v: string): void;
  removeItem(k: string): void;
}

/** localStorage, если он есть и доступен (в тестах node и в приватном режиме — нет). */
export function draftStorage(): DraftStorage | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

export interface DraftRecord { v: 1; at: string; text: string }

export function packDraft(text: string, at: Date): string {
  const rec: DraftRecord = { v: 1, at: at.toISOString(), text };
  return JSON.stringify(rec);
}

/** Битая или чужая запись — null (не ронять старт приложения). */
export function unpackDraft(raw: string | null): DraftRecord | null {
  if (raw === null) return null;
  try {
    const o = JSON.parse(raw) as Partial<DraftRecord>;
    if (o.v !== 1 || typeof o.text !== 'string' || o.text === '' || typeof o.at !== 'string') return null;
    if (!Number.isFinite(Date.parse(o.at))) return null;
    return { v: 1, at: o.at, text: o.text };
  } catch {
    return null;
  }
}

/** «06.11 21:40» — когда сохранён черновик (для сообщения о восстановлении). */
export function draftTime(at: string): string {
  const d = new Date(at);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getDate())}.${p(d.getMonth() + 1)} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
