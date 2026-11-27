/**
 * КНОПКА «ПЕРЕСЛАТЬ РЕЗУЛЬТАТ».
 *
 * 🔴 МЫ НИЧЕГО НЕ ОТПРАВЛЯЕМ. Кнопка либо открывает системное окно
 * «Поделиться» (`navigator.share`) — и дальше человек сам выбирает, кому и
 * куда, — либо кладёт ссылку в буфер обмена. Сети кнопка не касается.
 *
 * Устроено тремя слоями, чтобы замок видел каждое решение без DOM:
 *  - `pickShareChannel` — чистая функция: какой канал доступен;
 *  - `shareLink` — выполняет выбранный канал и говорит, чем кончилось;
 *  - `ShareResultView` — разметка БЕЗ ХУКОВ (образец — `GapFinding`), замок
 *    вызывает её как функцию и проверяет, что на кнопке висит именно `onShare`.
 * `ShareResult` — тонкая обёртка со статусом.
 */
import { useState } from 'react';
import { COPY } from '../config/copy.js';
import { track } from '../logic/track.js';

export type ShareChannel = 'share' | 'clipboard' | 'manual';
export type ShareStatus = 'idle' | 'shared' | 'copied' | 'manual';

/** То, что нам нужно от `navigator`, — в форме, которую тест подменяет целиком. */
export interface ShareNavigator {
  share?: (data: { title?: string; text?: string; url?: string }) => Promise<void>;
  clipboard?: { writeText?: (text: string) => Promise<void> };
}

export function pickShareChannel(nav: ShareNavigator | undefined): ShareChannel {
  if (nav && typeof nav.share === 'function') return 'share';
  if (nav?.clipboard && typeof nav.clipboard.writeText === 'function') return 'clipboard';
  return 'manual';
}

function isAbort(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { name?: unknown }).name === 'AbortError';
}

async function copy(url: string, nav: ShareNavigator | undefined): Promise<ShareStatus> {
  const write = nav?.clipboard?.writeText;
  if (typeof write !== 'function') return 'manual';
  try {
    await write.call(nav!.clipboard, url);
    return 'copied';
  } catch {
    // буфер закрыт (не https, запрет браузера) — показываем ссылку глазами
    return 'manual';
  }
}

/**
 * Выполняет канал. Отказ человека в окне «Поделиться» (AbortError) — это его
 * решение, а не сбой: ничего не копируем и ничего не показываем. Любой другой
 * отказ `share` (нет жеста пользователя, запрет политики) — падаем на буфер.
 */
export async function shareLink(url: string, nav: ShareNavigator | undefined): Promise<ShareStatus> {
  const channel = pickShareChannel(nav);
  if (channel === 'share') {
    try {
      await nav!.share!.call(nav, { title: COPY.share.shareTitle, text: COPY.share.shareText, url });
      return 'shared';
    } catch (err) {
      if (isAbort(err)) return 'idle';
      return copy(url, nav);
    }
  }
  if (channel === 'clipboard') return copy(url, nav);
  return 'manual';
}

export interface ShareResultViewProps {
  status: ShareStatus;
  /** ссылка, которую показать для ручного копирования в статусе `manual` */
  url: string;
  onShare: () => void;
}

export function ShareResultView({ status, url, onShare }: ShareResultViewProps): JSX.Element {
  return (
    /* 🔴 БЕЗ ВИДИМОГО ЗАГОЛОВКА: «Переслать результат» над кнопкой «Переслать
       результат» — одно и то же дважды (UX-аудит 2026-09-24). Имя блока
       остаётся экранному чтецу через aria-label. Стоит в одном ряду с PDF,
       на печати уходит целиком (`no-print`). */
    <section className="share no-print" aria-label={COPY.share.title}>
      <button type="button" className="opt" onClick={onShare}>
        {COPY.share.button}
      </button>
      <p className="note muted">{COPY.share.hint}</p>
      {/* подтверждение обязано быть видно и слышно: без него кнопка «ничего не делает» */}
      <p className="note share-status" role="status" aria-live="polite">
        {status === 'copied' && COPY.share.copied}
        {status === 'manual' && (
          <>
            {COPY.share.manual}{' '}
            <input
              className="share-url"
              readOnly
              value={url} aria-label={COPY.share.title} onFocus={(e) => e.currentTarget.select()} />
          </>
        )}
      </p>
    </section>
  );
}

export function ShareResult(): JSX.Element {
  const [status, setStatus] = useState<ShareStatus>('idle');
  const [url, setUrl] = useState('');
  const onShare = (): void => {
    if (typeof window === 'undefined') return;
    track('share');
    // адрес берётся В МОМЕНТ НАЖАТИЯ: его держит в актуальном виде `Diagnostic`.
    // 🔴 ЦЕЛИКОМ, С `#`: во фрагменте лежит весь расчёт — галочки, масштаб,
    // валюта, уточнения. `origin + pathname + search` переслал бы пустую страницу
    // (замок — `share-wiring.test.ts`).
    const href = window.location.href;
    setUrl(href);
    const nav = typeof navigator === 'undefined' ? undefined : (navigator as unknown as ShareNavigator);
    void shareLink(href, nav).then(setStatus);
  };
  return <ShareResultView status={status} url={url} onShare={onShare} />;
}
