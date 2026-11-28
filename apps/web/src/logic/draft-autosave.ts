/**
 * The network draft used not to be saved at all — localStorage held only `ui.view`, and a reload or a closed tab
 * erased the assembled diagram unless it was saved by hand through "Версии" (Versions). This is the pure part of
 * autosave: the key, the record wrapper, the parsing. The storage is the browser's localStorage (a local tool, one
 * user); secrets do not get here — the record is built by the same export that refuses when layers hold a secret.
 */
export const DRAFT_KEY = 'designer.draft.v1';
export const DRAFT_DEBOUNCE_MS = 600;

export interface DraftStorage {
  getItem(k: string): string | null;
  setItem(k: string, v: string): void;
  removeItem(k: string): void;
}

/** localStorage, if it exists and is accessible (not in node tests or in private mode). */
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

/** A broken or foreign record — null (must not crash application start). */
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

/** "06.11 21:40" — when the draft was saved (for the restore message). */
export function draftTime(at: string): string {
  const d = new Date(at);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getDate())}.${p(d.getMonth() + 1)} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
