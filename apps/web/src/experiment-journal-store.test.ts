/**
 * Ф51-Б6, ПОЧИНКА ПО РЕВЬЮ — 🔴 ЗАМОК ПРОВОДКИ: ЖУРНАЛ ПЕРЕЖИВАЕТ ПЕРЕЗАГРУЗКУ.
 *
 * ── ЧТО БЫЛО ─────────────────────────────────────────────────────────────────
 *
 * `db.listExperiments()` была написана и экспортирована — и НЕ ВЫЗЫВАЛАСЬ НИГДЕ:
 * греп по всему `src` давал единственное вхождение имени, её собственное
 * определение. Панель заводила журнал `useRef(new ExperimentJournal())`, то есть
 * ПУСТЫМ. Живой замер: прогнать план (9 записей на экране) → F5 → таблицы нет,
 * `exp-journal-count` отсутствует, а в IndexedDB лежат те же 9 строк с ключами
 * `1.1.0|0a0a814b…`. Хранилище было write-only: `putExperiments`/`trimExperiments`
 * писали и УДАЛЯЛИ данные, которых никто не читает.
 *
 * Третий случай «функция написана и ни разу не позвана» в фазе.
 *
 * ── ПОЧЕМУ ЗАМОК ИМЕННО ТАКОЙ ────────────────────────────────────────────────
 *
 * 🔴 НЕ ГРЕП ПО ИСХОДНИКУ. Прежний замок такого класса (`balance-wip.test.ts`,
 * первая редакция) искал подстроку в тексте `.tsx`. Такой замок слеп к
 * `{false && <Таблица/>}` и к закомментированной строке: имя в файле есть,
 * на экране пусто, тест зелен.
 *
 * 🔴 НЕ ОБЩИЙ ПОИСК ПО ВСЕЙ РАЗМЕТКЕ. Значение вынимается ИЗ КОНКРЕТНОГО УЗЛА
 * (`data-testid`), а не ищется подстрокой по всей странице: та же строка могла
 * бы встретиться в соседнем тексте, и замок пережил бы мутацию.
 *
 * 🔴 РЕНДЕРИТСЯ НАСТОЯЩАЯ ПАНЕЛЬ, а не вынесенная «чистая вьюха». Это возможно
 * потому, что журнал НЕ в zustand (тот на серверном рендере отдаёт начальное
 * состояние и замок вышел бы фиктивным), а во внешнем store с честным
 * `getServerSnapshot`. То есть проверяется ровно та цепочка, что работает в
 * браузере: рендер → чтение снимка → загрузка с диска → перерисовка.
 *
 * ⚠ Замок ПОВЕДЕНИЯ не заменяет живого пруфа: «перерисовалось после F5»
 * доказано CDP-прогоном (числа в отчёте). Здесь доказано, что данные с диска
 * доезжают до конкретных ячеек разметки.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { replicate, ENGINE_VERSION } from '@ops/core';
import { toNetworkCfg, SANDBOX_SINK, type SandboxNet } from './logic/sandbox.js';
import type { RunExportMeta } from './logic/export-run.js';
import { makeRecord, journalRows, ExperimentJournal, type ExperimentRecord } from './logic/experiment.js';

/* ── подставное хранилище: диск, который мы контролируем ── */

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

/* ── сцены и помощники ── */

const NET: SandboxNet = {
  source: { lambda: 0.5, cv: 1 },
  stations: [{ id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
};

const record = (seed: number, ts: number): ExperimentRecord => {
  const meta: RunExportMeta = { seed, replications: 1, warmup: 100, horizon: 900 };
  const reps = replicate(toNetworkCfg(NET), { seed, R: 1, warmup: meta.warmup, horizon: meta.horizon });
  return makeRecord({ net: NET, meta, reps, ts, label: `сид ${seed}` });
};

/** Отдать поток микрозадач: гидратация — это один `await` на чтение диска. */
const settle = async (): Promise<void> => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); };

/**
 * Содержимое КОНКРЕТНОГО узла разметки по `data-testid`.
 *
 * Поиск подстроки по всей странице не годится: то же значение могло бы стоять
 * в соседнем абзаце, и мутация «таблица не отрисовалась» прошла бы мимо замка.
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

/* ═══════════ 1. ПРОВОДКА: диск → экран ═══════════ */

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

    // ДО: журнал пуст, но САМ рендер обязан взвести чтение диска
    const before = render();
    expect(disk.reads, 'рендер панели не позвал listExperiments — проводки нет').toBeGreaterThanOrEqual(1);
    expect(nodeText(before, 'exp-journal-count'), 'диск ещё не прочитан — таблицы быть не должно').toBeNull();

    await settle();

    // ПОСЛЕ: числа с диска стоят в КОНКРЕТНЫХ ячейках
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
     * Обратная сторона предыдущего замка. Без неё «строка нашлась» могло бы
     * означать что угодно: например, что панель рисует её из своего состояния.
     * Здесь тот же рендер при пустом диске обязан остаться без этих строк.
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
    // подписчик разбужен — именно так React перерисовывает таблицу после F5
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
    // useSyncExternalStore сравнивает снимки по ===; мутация на месте его не разбудит
    expect(after).not.toBe(before);
    expect(after.version).toBeGreaterThan(before.version);
    off();
  });
});

/* ═══════════ 2. ПОРЯДОК: гидратация против первого прогона ═══════════ */

describe('Ф51-Б6 гидратация не затирает уже посчитанное', () => {
  it('🔴 план, закончившийся РАНЬШЕ загрузки, остаётся на экране', async () => {
    const fromDisk = record(1, 1000);
    const freshKeySeed = 2;
    disk.rows = [fromDisk];

    // первый рендер взвёл чтение диска, но оно ещё не доехало
    render();
    // …а план уже закончился и положил свою точку в журнал
    const fresh = record(freshKeySeed, 9999);
    getExperimentJournalSnapshot().journal.put(fresh);
    notifyExperimentJournalChanged();

    await settle();

    const html = render();
    // обе строки на месте: диск ДОБАВИЛ, а не заменил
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

/* ═══════════ 3. ВЕРСИЯ ДВИЖКА В КЛЮЧЕ ═══════════ */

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
    // …и при этом lookup её НЕ находит: ключ считается с текущей версией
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
    // а своя — не помечена, иначе метка обесценивается
    expect(journalRows([mine], 'leadP95')[0]!.stale).toBe(false);
  });
});

/* ═══════════ 4. ОТКАЗ ХРАНИЛИЩА ═══════════ */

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
    // журнал остался рабочим: прогон в этой вкладке считается и показывается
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
