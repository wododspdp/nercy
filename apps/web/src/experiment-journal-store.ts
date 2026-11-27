/**
 * Ф51-Б6, ПОЧИНКА ПО РЕВЬЮ — ЖУРНАЛ ЭКСПЕРИМЕНТОВ ПЕРЕЖИВАЕТ ПЕРЕЗАГРУЗКУ.
 *
 * ── 🔴 ЧТО БЫЛО: ХРАНИЛИЩЕ WRITE-ONLY ────────────────────────────────────────
 *
 * `db.listExperiments()` была написана, экспортирована — и НЕ ВЫЗЫВАЛАСЬ НИГДЕ:
 * единственным вхождением имени во всём `src` было её собственное определение.
 * `ExperimentPanel` заводила журнал через `useRef(new ExperimentJournal())`,
 * то есть ПУСТЫМ, и никогда не поднимала записи с диска.
 *
 * Живой замер: прогнать план (на экране 9 записей) → F5 → таблицы нет,
 * `exp-journal-count` отсутствует, а в IndexedDB лежат те же 9 строк с ключами
 * вида `1.1.0|0a0a814b…`. То есть `putExperiments`/`trimExperiments` писали и
 * УДАЛЯЛИ данные, которые никто не прочитает, переиспользование точек
 * (`surface.reused`) работало только внутри одной вкладки, а обещание блока
 * «журнал по хэшам, чтобы через полчаса вспомнить» не выполнялось вовсе.
 *
 * Это был ТРЕТИЙ случай «функция написана и ни разу не позвана» в фазе (до этого
 * `wipPlacementCheck` в витрине законов). Прежний замок такого класса грепал
 * ИСХОДНИК панели — а греп слеп и к `{false && …}`, и к закомментированной
 * строке. Поэтому здесь стоит замок ПОВЕДЕНИЯ: панель РЕНДЕРИТСЯ в разметку, и
 * тест ищет сохранённый хэш в самой разметке (`experiment-journal-store.test.ts`).
 *
 * ── ПОЧЕМУ ВНЕШНИЙ STORE, А НЕ `useEffect` В ПАНЕЛИ ──────────────────────────
 *
 * `useEffect` живёт в компоненте, и «забыть его» — ровно тот же класс ошибки,
 * что чиним. Здесь загрузка висит на ДОСТУПЕ к состоянию: любой, кто читает
 * снимок (в том числе первый же рендер панели), тем самым запускает гидратацию.
 * Пропустить вызов нельзя, не перестав читать данные вовсе — а тогда на экране
 * не будет ничего, и это видно.
 *
 * ⚠ Чисел здесь нет. Store только держит `ExperimentJournal` из `logic/experiment.ts`
 * и таскает записи в/из Dexie — второго числового стека фаза не заводит.
 */
import { ExperimentJournal, type ExperimentRecord } from './logic/experiment.js';
import { listExperiments } from './db.js';

/**
 * Сколько строк поднимать с диска. То же число, что у `listExperiments` по
 * умолчанию: таблица на экране всё равно режется до 40 строк, а держать в
 * памяти весь потолок в 2000 записей незачем — переиспользование точек плана
 * работает по самым свежим.
 */
export const EXPERIMENT_HYDRATE_LIMIT = 200;

export interface ExperimentJournalSnapshot {
  journal: ExperimentJournal;
  /** растёт при КАЖДОМ изменении: по нему React понимает, что пора перерисовать */
  version: number;
  /** гидратация завершилась (успехом или отказом) */
  hydrated: boolean;
  /** сколько строк поднято с диска на старте */
  restored: number;
  /** непустая строка = журнал с диска поднять не удалось, и вот почему */
  error: string | null;
}

let snapshot: ExperimentJournalSnapshot = {
  journal: new ExperimentJournal(),
  version: 0,
  hydrated: false,
  restored: 0,
  error: null,
};

const listeners = new Set<() => void>();
let inFlight: Promise<void> | null = null;

function commit(patch: Partial<ExperimentJournalSnapshot>): void {
  // ССЫЛКА обязана смениться: `useSyncExternalStore` сравнивает снимки по `===`,
  // и мутация на месте не разбудила бы ни одного подписчика
  snapshot = { ...snapshot, ...patch, version: snapshot.version + 1 };
  for (const l of [...listeners]) l();
}

/**
 * Поднять журнал с диска. Идемпотентно: параллельные вызовы ждут одну и ту же
 * загрузку, повторные после завершения не делают ничего.
 */
export async function ensureExperimentJournalHydrated(): Promise<void> {
  if (snapshot.hydrated) return;
  if (inFlight !== null) return inFlight;
  inFlight = (async (): Promise<void> => {
    try {
      const recs = await listExperiments(EXPERIMENT_HYDRATE_LIMIT);
      /*
       * 🔴 ПОРЯДОК: ГИДРАТАЦИЯ ПРОТИВ ПЕРВОГО ПРОГОНА. Кнопка «Прогнать план»
       * доступна с первого кадра, а чтение IndexedDB асинхронно. Если план
       * успел закончиться раньше загрузки, `hydrate` НЕ трогает уже
       * посчитанные ключи (см. `ExperimentJournal.hydrate`) — результат,
       * который человек видит на экране, не может быть затёрт диском.
       */
      const restored = snapshot.journal.hydrate(recs);
      commit({ hydrated: true, restored, error: null });
    } catch (e) {
      /*
       * Отказ хранилища НЕ должен ронять панель: приватный режим, отключённый
       * IndexedDB, гонка апгрейда схемы. Журнал остаётся рабочим в памяти, а
       * причина уходит на экран — «пусто» и «сломалось» обязаны различаться.
       */
      commit({ hydrated: true, restored: 0, error: e instanceof Error ? e.message : String(e) });
    } finally {
      inFlight = null;
    }
  })();
  return inFlight;
}

/** Подписка для `useSyncExternalStore`. Сам факт подписки запускает гидратацию. */
export function subscribeExperimentJournal(cb: () => void): () => void {
  listeners.add(cb);
  void ensureExperimentJournalHydrated();
  return () => { listeners.delete(cb); };
}

/**
 * Снимок для `useSyncExternalStore`.
 *
 * ⚠ Возвращает КЭШИРОВАННУЮ ссылку (React требует стабильности между
 * изменениями) и попутно взводит гидратацию. Побочный эффект здесь намеренный:
 * так «прочитать журнал» и «поднять журнал с диска» становятся одним действием,
 * и второе невозможно забыть, не отказавшись от первого.
 */
export function getExperimentJournalSnapshot(): ExperimentJournalSnapshot {
  void ensureExperimentJournalHydrated();
  return snapshot;
}

/** Журнал как объект — тот же экземпляр, что лежит в снимке. */
export function experimentJournal(): ExperimentJournal {
  return snapshot.journal;
}

/**
 * Сказать подписчикам, что журнал изменили снаружи (`runPlan` пишет в него
 * напрямую — так он и задуман, журнал не знает про React).
 */
export function notifyExperimentJournalChanged(): void {
  commit({});
}

/** Только для тестов: вернуть store в исходное состояние. */
export function resetExperimentJournalStoreForTests(records: readonly ExperimentRecord[] = []): void {
  snapshot = {
    journal: new ExperimentJournal(records),
    version: 0,
    hydrated: false,
    restored: 0,
    error: null,
  };
  listeners.clear();
  inFlight = null;
}
