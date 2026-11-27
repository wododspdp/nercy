/**
 * Locks for downloading as a file.
 *
 * Download is the foundation of the exchange with GPI (its import takes a file, not text) and
 * the cure for our own pain: the export was handed out through a textarea and the clipboard, while
 * measurements show files up to 126 MB — the tab freezes, and the `catch` around the clipboard
 * reports a false cause, "clipboard unavailable".
 *
 * The PURE part is checked: name and type. Names come from data (node ids,
 * slice names), so they are dangerous not by "ugliness" but because a slash in
 * a name is a PATH.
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
    // the mutation `lastIndexOf → indexOf` survived the first version: all names in the scene
    // had a single dot. A name like "model.v2.json" would go out as text/plain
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
    // the flip side: a sanitizer that changes EVERYTHING breaks normal names
    expect(safeFileName('run-2026-08-12.json')).toBe('run-2026-08-12.json');
  });
});

/**
 * A LOCK ON THE FILE DELIVERY ITSELF. The pure parts — name and type — were locked, while the order of operations,
 * which decides whether the file arrives, was checked by nobody.
 *
 *
 * The ORDER is checked: the link outlives the click, the element is removed from
 * the page, the revoke happens but not in the same tick. Each of these points
 * breaks silently — nothing in the console, the button clicks, there is no file.
 */
interface Log { kind: string; value?: string }

/**
 * The file delivery scene: a substituted environment with a log. It lives at module level —
 * both blocks use it, and the second one (the lock on the default environment)
 * appeared precisely because the first checked only the function body.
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
    // 'href' stands between 'attach' and 'click': the log now records the link address too
    expect(kinds).toEqual(['createUrl', 'attach', 'click', 'href', 'remove']);
    // the revoke is deferred: at the moment of return it has not happened yet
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
 * The previous block checked the BODY of `triggerDownload` through
 * a substituted environment — and three mutations slipped past: dropping `a.href = url`
 * (a click on a link to nowhere, no file), supplying an empty blob (the file downloads
 * empty) and — the nastiest — restoring the synchronous revoke of the link right in
 * `browserEnv()`, i.e. exactly the defect the change was fixing. One cause:
 * no test executed the default environment.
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
    // the mutation `defer: fn => fn()` gives zero timer calls, `setTimeout(fn,0)` — a zero delay
    expect(calls[0]!.delay).toBe(REVOKE_DELAY_MS);
    expect(REVOKE_DELAY_MS).toBeGreaterThanOrEqual(1000);
  });

  it('ссылка в файл ставится и совпадает с созданной', () => {
    const { env, log } = harness();
    triggerDownload('net.json', '{}', env);
    const created = log.find((l) => l.kind === 'createUrl');
    const href = log.find((l) => l.kind === 'href');
    expect(created).toBeDefined();
    // the mutation "remove a.href = url" left the link empty: no file, no error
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
