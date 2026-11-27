import type { JSX } from 'react';
import { hintsFor, type ProblemExpr } from '@ops/tasks';

/**
 * КОНТЕКСТНАЯ СПРАВКА рядом с задачей.
 *
 * Раньше, чтобы вспомнить формулу, надо было уйти на вкладку «Справочник»,
 * потерять задачу и искать руками среди 28 формул и 95 терминов.
 *
 * ГРАНИЦА: показываем формулу, смысл переменных и условия применимости —
 * НИКОГДА подставленные числа (иначе задача решается копипастой).
 * Свёрнуто по умолчанию: сначала думай, потом подглядывай.
 */
export function HintBox({
  expr,
  principleTags,
  compact = false,
}: {
  expr?: ProblemExpr;
  principleTags?: readonly string[];
  compact?: boolean;
}): JSX.Element | null {
  const h = hintsFor({ expr, principleTags });
  if (!h.formulas.length && !h.terms.length && !h.principles.length && !h.gap) return null;

  // Пробел корпуса сообщаем ЧЕСТНО: «иди в справочник» бесполезно, если там
  // по этой теме ничего нет — пусть игрок не ищет впустую.
  if (!h.formulas.length && h.gap) {
    return (
      <div className="muted" style={{ fontSize: 'var(--t-note)', marginTop: 6 }}>
        📖 Формулы по теме в справочнике пока нет ({h.gap}).
        {h.terms.length > 0 && (
          <div style={{ marginTop: 4 }}>
            {h.terms.map((t) => (
              <div key={t.id}>
                <b>{t.ru}</b> — {t.definition}
              </div>
            ))}
          </div>
        )}
      </div>
    );
  }

  // compact уменьшал кегль до 12px — экономия места за счёт читаемости;
  // теперь компактность даёт только меньший отступ
  return (
    <details className="hint" style={{ marginTop: compact ? 6 : 10, fontSize: 'var(--t-note)' }}>
      <summary style={{ cursor: 'pointer', color: 'var(--ink-2)' }}>
        📖 Справка по теме{' '}
        <span className="muted" style={{ fontWeight: 400 }}>
          (формулы и условия — без ответа)
        </span>
      </summary>

      <div style={{ padding: '8px 0 4px 12px', borderLeft: '2px solid var(--line)', marginTop: 6 }}>
        {h.formulas.map((f) => (
          <div key={f.id} style={{ marginBottom: 10 }}>
            <div style={{ fontWeight: 600 }}>{f.ru}</div>
            <code style={{ display: 'block', margin: '3px 0', background: 'var(--surface-sunken)', padding: '4px 6px', borderRadius: 4 }}>
              {f.formula}
            </code>
            {f.variables.length > 0 && (
              <div className="muted" style={{ fontSize: 'var(--t-note)' }}>
                {f.variables.map((v) => `${v.sym} — ${v.meaning}`).join('; ')}
              </div>
            )}
            {f.conditions && (
              <div style={{ fontSize: 'var(--t-note)', marginTop: 2 }}>
                <b>Когда применимо:</b> {f.conditions}
              </div>
            )}
            {f.onViolation && (
              <div style={{ fontSize: 'var(--t-note)', color: 'var(--warn-text)' }}>
                <b>Если предпосылки нарушены:</b> {f.onViolation}
              </div>
            )}
          </div>
        ))}

        {h.principles.length > 0 && (
          <div style={{ marginBottom: 8 }}>
            {h.principles.map((p) => (
              <div key={p.id} style={{ fontSize: 'var(--t-note)', marginBottom: 4 }}>
                <b>{p.ru}</b> — {p.statement}
              </div>
            ))}
          </div>
        )}

        {h.terms.length > 0 && (
          <div className="muted" style={{ fontSize: 'var(--t-note)' }}>
            {h.terms.map((t) => (
              <div key={t.id}>
                <b>{t.ru}</b> ({t.en}) — {t.definition}
              </div>
            ))}
          </div>
        )}
      </div>
    </details>
  );
}
