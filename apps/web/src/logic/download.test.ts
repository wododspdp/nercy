/**
 * Замки на скачивание файлом.
 *
 * Скачивание — фундамент обмена с GPI (его импорт принимает файл, а не текст) и
 * лечение собственной боли: выгрузка отдавалась через textarea и буфер, а замер
 * проекта показывает файлы до 126 МБ — вкладка встаёт, и `catch` вокруг буфера
 * сообщает ложную причину «буфер недоступен».
 *
 * Проверяется ЧИСТАЯ часть: имя и тип. Имена приходят из данных (id узлов,
 * названия разрезов), поэтому опасны не «некрасивостью», а тем, что слэш в
 * имени — это ПУТЬ.
 */
import { describe, it, expect } from 'vitest';
import { browserEnv, mimeOf, REVOKE_DELAY_MS, safeFileName, triggerDownload, type DownloadEnv } from './download.js';

describe('тип содержимого по расширению', () => {
  it('json/csv/md различаются — иначе GPI не примет файл как JSON', () => {
    expect(mimeOf('net.json')).toContain('application/json');
    expect(mimeOf('cuts.csv')).toContain('text/csv');
    expect(mimeOf('artifact.md')).toContain('text/markdown');
  });

  it('🔴 расширение берётся по ПОСЛЕДНЕЙ точке', () => {
    // мутация `lastIndexOf → indexOf` пережила первую версию: все имена в сцене
    // были с одной точкой. «модель.v2.json» уехал бы как text/plain
    expect(mimeOf('модель.v2.json')).toContain('application/json');
    expect(mimeOf('run.2026-08-12.csv')).toContain('text/csv');
  });

  it('имя без точки — обычный текст, а не «json на всякий случай»', () => {
    expect(mimeOf('dump')).toContain('text/plain');
  });

  it('регистр расширения не важен', () => {
    expect(mimeOf('NET.JSON')).toBe(mimeOf('net.json'));
  });

  it('неизвестное расширение — текст, а не «application/json на всякий случай»', () => {
    expect(mimeOf('dump.bin')).toContain('text/plain');
  });

  it('во всех типах указана кодировка: имена узлов кириллические', () => {
    for (const n of ['a.json', 'a.csv', 'a.md', 'a.txt']) {
      expect(mimeOf(n)).toContain('charset=utf-8');
    }
  });
});

describe('безопасное имя файла', () => {
  it('🔴 слэш вырезается: иначе это ПУТЬ, а не имя', () => {
    expect(safeFileName('разрез/по классам.csv')).not.toContain('/');
    expect(safeFileName('c:\\temp\\x.csv')).not.toContain('\\');
  });

  it('прочие запрещённые символы Windows тоже вырезаются', () => {
    const out = safeFileName('a:b*c?d"e<f>g|h.csv');
    for (const ch of [':', '*', '?', '"', '<', '>', '|']) expect(out).not.toContain(ch);
  });

  it('кириллица СОХРАНЯЕТСЯ — узлы у владельца названы по-русски', () => {
    expect(safeFileName('приём-разрез.csv')).toBe('приём-разрез.csv');
  });

  it('ведущие точки убираются: «.htaccess»-подобные имена не создаются', () => {
    expect(safeFileName('..hidden.json')).toBe('hidden.json');
  });

  it('пустое имя не даёт файла без имени', () => {
    expect(safeFileName('   ')).toBe('export.txt');
    expect(safeFileName('///')).not.toBe('');
  });

  it('обычное имя не портится', () => {
    // обратная сторона: чистильщик, который меняет ВСЁ, ломает нормальные имена
    expect(safeFileName('run-2026-08-12.json')).toBe('run-2026-08-12.json');
  });
});

/**
 * 🔴 ЗАМОК НА САМУ ВЫДАЧУ ФАЙЛА (долг, названный в коммитах: «triggerDownload
 * без замка»). Чистые части — имя и тип — были заперты, а порядок операций,
 * который и решает, доедет ли файл, не проверял никто.
 *
 * Проверяется ПОРЯДОК: ссылка живёт дольше клика, элемент убирается со
 * страницы, отзыв происходит, но не в том же тике. Каждый из этих пунктов
 * ломается молча — в консоли ничего, кнопка нажимается, файла нет.
 */
interface Log { kind: string; value?: string }

/**
 * Сцена выдачи файла: подменённое окружение с журналом. Живёт на уровне модуля —
 * ею пользуются оба блока, и второй из них (замок на окружение по умолчанию)
 * появился именно потому, что первый проверял только тело функции.
 */
function harness(): { env: DownloadEnv; log: Log[]; deferred: Array<() => void>; blobs: Blob[] } {
  const log: Log[] = [];
  const deferred: Array<() => void> = [];
  const blobs: Blob[] = [];
  const link = {
    href: '',
    download: '',
    click(this: HTMLAnchorElement): void {
      log.push({ kind: 'click', value: this.download });
      log.push({ kind: 'href', value: this.href });
    },
    remove(): void { log.push({ kind: 'remove' }); },
  } as unknown as HTMLAnchorElement;
  const env: DownloadEnv = {
    createUrl: (blob) => {
      log.push({ kind: 'createUrl', value: blob.type });
      blobs.push(blob);
      return 'blob:fake';
    },
    revokeUrl: (url) => log.push({ kind: 'revokeUrl', value: url }),
    createLink: () => link,
    attach: () => log.push({ kind: 'attach' }),
    defer: (fn) => { deferred.push(fn); },
  };
  return { env, log, deferred, blobs };
}

describe('выдача файла', () => {
  it('ссылка отзывается ПОСЛЕ клика и не в том же тике', () => {
    const { env, log, deferred } = harness();
    triggerDownload('net.json', '{}', env);
    const kinds = log.map((l) => l.kind);
    // 'href' стоит между 'attach' и 'click': журнал теперь пишет и адрес ссылки
    expect(kinds).toEqual(['createUrl', 'attach', 'click', 'href', 'remove']);
    // отзыв отложен: в момент возврата его ещё не было
    expect(kinds).not.toContain('revokeUrl');
    expect(deferred).toHaveLength(1);
    deferred[0]!();
    expect(log.at(-1)).toEqual({ kind: 'revokeUrl', value: 'blob:fake' });
  });

  it('в файл уходит очищенное имя, а не сырое из данных', () => {
    const { env, log } = harness();
    const saved = triggerDownload('разрез/по классам.csv', 'a;b', env);
    expect(saved).toBe('разрез-по классам.csv');
    expect(log.find((l) => l.kind === 'click')?.value).toBe(saved);
  });

  it('тип берётся по ОЧИЩЕННОМУ имени: иначе GPI не примет json', () => {
    const { env, log } = harness();
    triggerDownload('модель.v2.json', '{}', env);
    expect(log.find((l) => l.kind === 'createUrl')?.value).toContain('application/json');
  });

  it('ссылка убирается со страницы, даже если имя пустое', () => {
    const { env, log } = harness();
    expect(triggerDownload('   ', 'x', env)).toBe('export.txt');
    expect(log.map((l) => l.kind)).toContain('remove');
  });
});

/**
 * 🔴 ЗАМКИ ПО РЕВЬЮ. Прежний блок проверял ТЕЛО `triggerDownload` через
 * подменённое окружение — и три мутации проходили мимо: снять `a.href = url`
 * (клик по ссылке в никуда, файла нет), подложить пустой blob (файл скачался
 * пустым) и — самое неприятное — вернуть синхронный отзыв ссылки прямо в
 * `browserEnv()`, то есть ровно тот дефект, который правка чинила. Причина одна:
 * окружение по умолчанию не исполнял ни один тест.
 */
describe('окружение по умолчанию — то, что исполняется у человека', () => {
  it('отзыв ссылки отложен, и заметно дольше одного тика', () => {
    const calls: Array<{ delay: number }> = [];
    const realTimeout = globalThis.setTimeout;
    (globalThis as { setTimeout: unknown }).setTimeout = ((fn: () => void, delay?: number) => {
      calls.push({ delay: delay ?? 0 });
      return 0 as unknown as ReturnType<typeof setTimeout>;
    }) as typeof setTimeout;
    try {
      browserEnv().defer(() => {});
    } finally {
      (globalThis as { setTimeout: unknown }).setTimeout = realTimeout;
    }
    expect(calls).toHaveLength(1);
    // мутация `defer: fn => fn()` даёт ноль вызовов таймера, `setTimeout(fn,0)` — нулевую задержку
    expect(calls[0]!.delay).toBe(REVOKE_DELAY_MS);
    expect(REVOKE_DELAY_MS).toBeGreaterThanOrEqual(1000);
  });

  it('ссылка в файл ставится и совпадает с созданной', () => {
    const { env, log } = harness();
    triggerDownload('net.json', '{}', env);
    const created = log.find((l) => l.kind === 'createUrl');
    const href = log.find((l) => l.kind === 'href');
    expect(created).toBeDefined();
    // мутация «убрать a.href = url» оставляла ссылку пустой: файла нет, ошибки нет
    expect(href?.value).toBe('blob:fake');
  });

  it('в blob уходит СОДЕРЖИМОЕ, а не пустота', async () => {
    const { env, blobs } = harness();
    triggerDownload('cuts.csv', 'узел;значение', env);
    expect(blobs).toHaveLength(1);
    expect(blobs[0]!.size).toBeGreaterThan(0);
    expect(await blobs[0]!.text()).toBe('узел;значение');
  });

  it('отзыв планируется, даже если по дороге бросило', () => {
    const deferred: Array<() => void> = [];
    let revoked = false;
    const env: DownloadEnv = {
      createUrl: () => 'blob:fake',
      revokeUrl: () => { revoked = true; },
      createLink: () => { throw new Error('нет DOM'); },
      attach: () => {},
      defer: (fn) => { deferred.push(fn); },
    };
    expect(() => triggerDownload('net.json', '{}', env)).toThrow('нет DOM');
    expect(deferred, 'блоб остался бы жить до перезагрузки вкладки').toHaveLength(1);
    deferred[0]!();
    expect(revoked).toBe(true);
  });
});
