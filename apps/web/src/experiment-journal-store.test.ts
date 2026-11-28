/**
 * WIRING LOCK: THE JOURNAL SURVIVES A RELOAD.
 *
 * ── WHAT IT WAS ─────────────────────────────────────────────────────────────────
 *
 * `db.listExperiments()` was written and exported — and was CALLED NOWHERE:
 * a grep over the whole `src` gave a single occurrence of the name, its own
 * definition. The panel created the journal as `useRef(new ExperimentJournal())`, i.e.
 * EMPTY. A live measurement: run a plan (9 records on screen) → F5 → no table,
 * `exp-journal-count` is absent, while IndexedDB holds the same 9 rows with keys
 * `1.1.0|0a0a814b…`. The storage was write-only: `putExperiments`/`trimExperiments`
 * wrote and DELETED data nobody reads.
 *
 * The third case of "a function written and never called".
 *
 * ── WHY THE LOCK IS EXACTLY THIS ────────────────────────────────────────────────
 *
 * 🔴 NOT A GREP OVER THE SOURCE. An earlier lock of this class (`balance-wip.test.ts`,
 * first version) looked for a substring in the `.tsx` text. Such a lock is blind to
 * `{false && <Table/>}` and to a commented-out line: the name is in the file,
 * the screen is empty, the test is green.
 *
 * 🔴 NOT A GENERAL SEARCH OVER THE WHOLE MARKUP. The value is taken FROM A SPECIFIC NODE
 * (`data-testid`), not searched as a substring over the whole page: the same string could
 * occur in neighbouring text, and the lock would survive a mutation.
 *
 * 🔴 THE REAL PANEL IS RENDERED, not an extracted "pure view". This is possible
 * because the journal is NOT in zustand (which returns the initial state on a server
 * render, and the lock would be fake) but in an external store with an honest
 * `getServerSnapshot`. So exactly the chain that works in the browser is
 * checked: render → read the snapshot → load from disk → re-render.
 *
 * ⚠ A BEHAVIOUR lock does not replace a live proof: "re-rendered after F5"
 * was proven by a CDP run. Here it is proven that data from disk
 * reaches specific markup cells.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { replicate, ENGINE_VERSION } from '@ops/core';
import { toNetworkCfg, SANDBOX_SINK, type SandboxNet } from './logic/sandbox.js';
import type { RunExportMeta } from './logic/export-run.js';
import { makeRecord, journalRows, ExperimentJournal, type ExperimentRecord } from './logic/experiment.js';

/* ── a fake storage: a disk we control ── */

const disk: { rows: ExperimentRecord[]; fail: string | null; reads: number } = { rows: [], fail: null, reads: 0 };

vi.mock('./db.js', () => ({
  listExperiments: async (limit = 200): Promise<ExperimentRecord[]> => {
    disk.reads++;
    if (disk.fail !== null) throw new Error(disk.fail);
    return disk.rows.slice(0, limit);
  },
  putExperiments: async (): Promise<void> => undefined,
  trimExperiments: async (): Promise<number> => 0,
  putExperiment: async (): Promise<void> => undefined,
  clearExperiments: async (): Promise<void> => undefined,
  EXPERIMENTS_MAX: 2000,
  db: {},
  saveConfig: async (): Promise<void> => undefined,
  loadConfig: async (): Promise<undefined> => undefined,
  addJournal: async (): Promise<void> => undefined,
  upsertJournalByTaskId: async (): Promise<void> => undefined,
  listJournal: async (): Promise<never[]> => [],
  saveCapstone: async (): Promise<void> => undefined,
  loadCapstone: async (): Promise<undefined> => undefined,
  saveSandboxNet: async (): Promise<void> => undefined,
  loadSandboxNet: async (): Promise<undefined> => undefined,
  deleteSandboxNet: async (): Promise<void> => undefined,
  listSandboxNets: async (): Promise<never[]> => [],
}));

const {
  resetExperimentJournalStoreForTests, ensureExperimentJournalHydrated,
  getExperimentJournalSnapshot, subscribeExperimentJournal, notifyExperimentJournalChanged,
} = await import('./experiment-journal-store.js');
const { ExperimentPanel } = await import('./components/ExperimentPanel.js');

/* ── scenes and helpers ── */

const NET: SandboxNet = {
  source: { lambda: 0.5, cv: 1 },
  stations: [{ id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
};

const record = (seed: number, ts: number): ExperimentRecord => {
  const meta: RunExportMeta = { seed, replications: 1, warmup: 100, horizon: 900 };
  const reps = replicate(toNetworkCfg(NET), { seed, R: 1, warmup: meta.warmup, horizon: meta.horizon });
  return makeRecord({ net: NET, meta, reps, ts, label: `сид ${seed}` });
};

/** Yields the microtask queue: hydration is one `await` on a disk read. */
const settle = async (): Promise<void> => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); };

/**
 * The content of a SPECIFIC markup node by `data-testid`.
 *
 * A substring search over the whole page will not do: the same value could stand
 * in a neighbouring paragraph, and the mutation "the table was not drawn" would pass the lock.
 */
function nodeText(html: string, testid: string): string | null {
  const at = html.indexOf(`data-testid="${testid}"`);
  if (at < 0) return null;
  const open = html.lastIndexOf('<', at);
  const tag = /^<([a-zA-Z0-9]+)/.exec(html.slice(open))?.[1];
  if (tag === undefined) return null;
  let i = html.indexOf('>', at) + 1;
  let depth = 1;
  const start = i;
  while (i < html.length && depth > 0) {
    const nextOpen = html.indexOf(`<${tag}`, i);
    const nextClose = html.indexOf(`</${tag}>`, i);
    if (nextClose < 0) return null;
    if (nextOpen >= 0 && nextOpen < nextClose) { depth++; i = nextOpen + tag.length + 1; continue; }
    depth--;
    if (depth === 0) return html.slice(start, nextClose).replace(/<[^>]*>/g, '');
    i = nextClose + tag.length + 3;
  }
  return null;
}

const render = (): string => renderToStaticMarkup(createElement(ExperimentPanel, { defaultOpen: true }));

beforeEach(() => {
  disk.rows = [];
  disk.fail = null;
  disk.reads = 0;
  resetExperimentJournalStoreForTests();
});

/* ═══════════ 1. WIRING: disk → screen ═══════════ */

describe('Ф51-Б6 🔴 проводка: журнал поднимается с диска и доезжает до разметки', () => {
  it('пустой диск — таблицы нет вовсе (иначе следующий замок ничего не доказывает)', async () => {
    render();
    await settle();
    const html = render();
    expect(nodeText(html, 'exp-journal')).toBeNull();
    expect(nodeText(html, 'exp-journal-count')).toBeNull();
  });

  it('🔴 РЕПРО+ПОЧИНКА: три строки на диске → три строки на экране после загрузки', async () => {
    const recs = [record(1, 1000), record(2, 2000), record(3, 3000)];
    disk.rows = recs;

    // BEFORE: the journal is empty, but the render ITSELF must arm the disk read
    const before = render();
    expect(disk.reads, 'рендер панели не позвал listExperiments — проводки нет').toBeGreaterThanOrEqual(1);
    expect(nodeText(before, 'exp-journal-count'), 'диск ещё не прочитан — таблицы быть не должно').toBeNull();

    await settle();

    // AFTER: the numbers from disk stand in SPECIFIC cells
    const after = render();
    expect(nodeText(after, 'exp-journal-count')).toBe('3');
    expect(nodeText(after, 'exp-journal-restored')).toBe('3');
    for (const r of recs) {
      const short = r.runHash.slice(0, 8);
      const row = nodeText(after, `exp-row-${short}`);
      expect(row, `строка ${short} не отрисована`).not.toBeNull();
      expect(row!).toContain(short);
      expect(row!).toContain(r.label!);
    }
  });

  it('🔴 мутация проводки: диск отдал пусто → тех же строк на экране НЕТ', async () => {
    /*
     * The reverse side of the previous lock. Without it "the row was found" could
     * mean anything: for example, that the panel draws it from its own state.
     * Here the same render with an empty disk must stay without these rows.
     */
    const r = record(1, 1000);
    disk.rows = [];
    render();
    await settle();
    expect(nodeText(render(), `exp-row-${r.runHash.slice(0, 8)}`)).toBeNull();
  });

  it('повторные рендеры не перечитывают диск (гидратация идемпотентна)', async () => {
    disk.rows = [record(1, 1000)];
    render();
    await settle();
    render();
    render();
    await settle();
    expect(disk.reads).toBe(1);
  });

  it('подписка тоже взводит загрузку — а не только чтение снимка', async () => {
    disk.rows = [record(9, 1000)];
    const seen: number[] = [];
    const off = subscribeExperimentJournal(() => seen.push(getExperimentJournalSnapshot().version));
    await settle();
    expect(disk.reads).toBe(1);
    // the subscriber is woken — that is exactly how React re-renders the table after F5
    expect(seen.length).toBeGreaterThanOrEqual(1);
    expect(getExperimentJournalSnapshot().journal.size).toBe(1);
    off();
  });

  it('запись, добавленная снаружи, будит подписчиков и меняет снимок по ССЫЛКЕ', async () => {
    await ensureExperimentJournalHydrated();
    const before = getExperimentJournalSnapshot();
    let woken = 0;
    const off = subscribeExperimentJournal(() => { woken++; });
    getExperimentJournalSnapshot().journal.put(record(4, 4000));
    notifyExperimentJournalChanged();
    const after = getExperimentJournalSnapshot();
    expect(woken).toBe(1);
    // useSyncExternalStore compares snapshots by ===; an in-place mutation will not wake it
    expect(after).not.toBe(before);
    expect(after.version).toBeGreaterThan(before.version);
    off();
  });
});

/* ═══════════ 2. ORDER: hydration against the first run ═══════════ */

describe('Ф51-Б6 гидратация не затирает уже посчитанное', () => {
  it('🔴 план, закончившийся РАНЬШЕ загрузки, остаётся на экране', async () => {
    const fromDisk = record(1, 1000);
    const freshKeySeed = 2;
    disk.rows = [fromDisk];

    // the first render armed the disk read, but it has not arrived yet
    render();
    // …while the plan has already finished and put its point into the journal
    const fresh = record(freshKeySeed, 9999);
    getExperimentJournalSnapshot().journal.put(fresh);
    notifyExperimentJournalChanged();

    await settle();

    const html = render();
    // both rows are in place: the disk ADDED, not replaced
    expect(nodeText(html, 'exp-journal-count')).toBe('2');
    expect(nodeText(html, `exp-row-${fresh.runHash.slice(0, 8)}`)).not.toBeNull();
    expect(nodeText(html, `exp-row-${fromDisk.runHash.slice(0, 8)}`)).not.toBeNull();
  });

  it('🔴 при совпадении ключа побеждает СВЕЖАЯ запись, а не поднятая с диска', async () => {
    const fresh = record(1, 9999);
    const stale = { ...fresh, ts: 1, label: 'старая с диска' };
    expect(stale.key, 'ключи обязаны совпасть — иначе замок про другое').toBe(fresh.key);
    disk.rows = [stale];

    getExperimentJournalSnapshot().journal.put(fresh);
    await ensureExperimentJournalHydrated();

    const snap = getExperimentJournalSnapshot();
    expect(snap.journal.size).toBe(1);
    expect(snap.journal.get(fresh.key)!.ts).toBe(9999);
    expect(snap.journal.get(fresh.key)!.label).toBe('сид 1');
    expect(snap.restored, 'ничего нового не поднято — ключ уже был').toBe(0);
  });

  it('`hydrate` возвращает, сколько строк реально добавлено', () => {
    const a = record(1, 1);
    const b = record(2, 2);
    const j = new ExperimentJournal([a]);
    expect(j.hydrate([a, b])).toBe(1);
    expect(j.hydrate([a, b])).toBe(0);
    expect(j.size).toBe(2);
  });
});

/* ═══════════ 3. THE ENGINE VERSION IN THE KEY ═══════════ */

describe('Ф51-Б6 записи чужого движка: подняты, помечены, но НЕ переиспользуются', () => {
  it('🔴 строка прошлой версии движка не может быть выдана за сегодняшнюю', async () => {
    const mine = record(1, 1000);
    const alien: ExperimentRecord = {
      ...mine,
      engineVersion: '0.0.1-старый',
      key: `0.0.1-старый|${mine.runHash}`,
      ts: 2000,
      label: 'из прошлой физики',
      metrics: { ...mine.metrics, leadP95: 999_999 },
    };
    disk.rows = [alien];
    await ensureExperimentJournalHydrated();

    const j = getExperimentJournalSnapshot().journal;
    expect(j.size, 'запись обязана быть поднята, а не выброшена').toBe(1);
    // …and yet lookup does NOT find it: the key is computed with the current version
    expect(j.lookup(NET, { seed: 1, replications: 1, warmup: 100, horizon: 900 })).toBeUndefined();
    expect(ENGINE_VERSION).not.toBe('0.0.1-старый');
  });

  it('🔴 и на экране она помечена ⚠ — в общий график её складывать нельзя', async () => {
    const mine = record(1, 1000);
    const alien: ExperimentRecord = {
      ...mine, engineVersion: '0.0.1-старый', key: `0.0.1-старый|${mine.runHash}`, label: 'из прошлой физики',
    };
    disk.rows = [alien];
    render();
    await settle();

    const row = nodeText(render(), `exp-row-${alien.runHash.slice(0, 8)}`);
    expect(row).not.toBeNull();
    expect(row!, 'строка чужого движка обязана нести ⚠ прямо в ячейке хэша').toContain('⚠');
    expect(journalRows([alien], 'leadP95')[0]!.stale).toBe(true);
    // and its own is not flagged, otherwise the flag loses its value
    expect(journalRows([mine], 'leadP95')[0]!.stale).toBe(false);
  });
});

/* ═══════════ 4. STORAGE FAILURE ═══════════ */

describe('Ф51-Б6 отказ хранилища отличим от «журнал пуст»', () => {
  it('🔴 IndexedDB упал → панель жива, причина НА ЭКРАНЕ, и это не «пусто»', async () => {
    disk.fail = 'InvalidStateError: приватный режим';
    render();
    await settle();

    const html = render();
    const err = nodeText(html, 'exp-journal-error');
    expect(err, 'отказ обязан быть виден, а не выглядеть как пустой журнал').not.toBeNull();
    expect(err!).toContain('InvalidStateError');
    expect(err!).toContain('НЕ «журнал пуст»');
    expect(getExperimentJournalSnapshot().error).toContain('InvalidStateError');
    // the journal stayed usable: a run in this tab is computed and shown
    getExperimentJournalSnapshot().journal.put(record(1, 1));
    notifyExperimentJournalChanged();
    expect(nodeText(render(), 'exp-journal-count')).toBe('1');
  });

  it('успешная загрузка ошибку НЕ печатает', async () => {
    disk.rows = [record(1, 1)];
    render();
    await settle();
    expect(nodeText(render(), 'exp-journal-error')).toBeNull();
  });
});
