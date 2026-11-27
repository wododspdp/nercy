import type { JSX } from 'react';
import { useMemo } from 'react';
import { useStore } from '../store.js';
import { planToday, topicStates, type TodayAction } from '../logic/today.js';

/**
 * THE "TODAY" SCREEN — the single entry point.
 *
 * Before: nine tabs and a dropdown of 19 tasks — the "where to start" decision was
 * on the player every time. Now: one action and an explanation of WHY this one.
 * The other tabs are still there — they become free access, not a mandatory
 * choice at the start.
 */

const KIND_LABEL: Record<TodayAction['kind'], string> = {
  review: '🔁 Повторение',
  drill: '🎯 Слабое место',
  new: '🆕 Новая тема',
  idle: '✅ Долгов нет',
};

export function TodayPanel(): JSX.Element {
  const journal = useStore((s) => s.journalEntries);
  const setView = useStore((s) => s.setView);
  const selectGateBlock = useStore((s) => s.selectGateBlock);

  // now is taken once per render: the plan must be stable within a screen
  const now = useMemo(() => Date.now(), [journal]);
  const plan = useMemo(() => planToday(journal, now), [journal, now]);
  const states = useMemo(() => topicStates(journal), [journal]);

  const go = (a: TodayAction): void => {
    if (!a.topic) return;
    // not only theory is repeated: a topic leads back to where it was practised
    if (a.route === 'gates') selectGateBlock(a.topic);
    setView(a.route);
  };

  return (
    <div style={{ padding: 16, maxWidth: 760, margin: '0 auto', overflowY: 'auto', height: '100%' }}>
      <h2 style={{ marginTop: 0 }}>📅 Сегодня</h2>

      <div className="panel" style={{ borderColor: plan.primary.kind === 'idle' ? 'var(--good-text)' : 'var(--accent)' }}>
        <div className="muted" style={{ fontSize: 'var(--t-note)' }}>{KIND_LABEL[plan.primary.kind]}</div>
        <div style={{ fontSize: 18, fontWeight: 600, marginTop: 4 }}>
          {plan.primary.topic ?? 'Свободная практика'}
        </div>
        <div style={{ marginTop: 6, fontSize: 13 }}>{plan.primary.reason}</div>

        <div className="row" style={{ marginTop: 10, gap: 8 }}>
          {plan.primary.topic ? (
            <button className="primary" onClick={() => go(plan.primary)}>
              Начать →
            </button>
          ) : (
            <>
              <button onClick={() => setView('sandbox')}>🛠 Конструктор</button>
              <button onClick={() => setView('capstone')}>🎓 Капстоун</button>
            </>
          )}
        </div>
      </div>

      {plan.queue.length > 0 && (
        <div className="panel">
          <div className="muted" style={{ fontSize: 'var(--t-note)', marginBottom: 6 }}>Дальше в очереди</div>
          {plan.queue.map((a, i) => (
            <div key={`${a.kind}-${a.topic}-${i}`} className="row" style={{ gap: 8, alignItems: 'center', marginTop: 4 }}>
              <span style={{ fontSize: 'var(--t-note)', width: 130 }}>{KIND_LABEL[a.kind]}</span>
              <b style={{ width: 110 }}>{a.topic}</b>
              <span className="muted" style={{ fontSize: 'var(--t-note)', width: 60 }}>{a.route}</span>
              <button onClick={() => go(a)} style={{ fontSize: 'var(--t-note)' }}>перейти</button>
            </div>
          ))}
        </div>
      )}

      <div className="panel">
        <div className="muted" style={{ fontSize: 'var(--t-note)', marginBottom: 6 }}>
          Темы: начато {plan.started} из {plan.total}
        </div>
        {states.length === 0 && <div className="muted" style={{ fontSize: 13 }}>История пуста — начни с первой темы выше.</div>}
        {states
          .slice()
          .sort((a, b) => a.dueTs - b.dueTs)
          .map((s) => {
            const overdue = s.dueTs <= now;
            const days = Math.abs(Math.ceil((s.dueTs - now) / 86_400_000));
            return (
              <div key={s.topic} className="row" style={{ gap: 8, alignItems: 'center', fontSize: 13, marginTop: 3 }}>
                <b style={{ width: 110 }}>{s.topic}</b>
                <span className="muted" style={{ width: 150 }}>
                  {'●'.repeat(Math.min(s.streak, 5))}
                  {'○'.repeat(Math.max(0, 5 - Math.min(s.streak, 5)))} серия {s.streak}
                </span>
                {/* no debt counter: "30 days overdue" in red on all topics after a
                    break is a scenario for quitting, not for motivation */}
                <span style={{ color: overdue ? 'var(--warn-text)' : 'var(--good-text)', fontSize: 'var(--t-note)' }}>
                  {overdue ? 'пора освежить' : `повтор через ${days} дн.`}
                </span>
                {s.fails > 0 && <span className="muted" style={{ fontSize: 'var(--t-note)' }}>провалов {s.fails}/{s.attempts}</span>}
              </div>
            );
          })}
      </div>

      <div className="muted" style={{ fontSize: 'var(--t-note)', marginTop: 8 }}>
        ⓘ Интервалы повторения растут после каждой успешной сдачи и сокращаются после провала.
        Тема, сданная однажды, не считается пройденной навсегда — без повторения она забывается.
      </div>
    </div>
  );
}
