import { useState } from 'react';
import { GATE_BLOCKS, type Problem } from '@ops/tasks';
import { problemsOfBlock, instantiateProblem } from '@ops/solver';
import { useStore } from '../store.js';
import { gateNeeded } from '../logic/gate.js';
import { HintBox } from './HintBox.js';

/**
 * ТРЕБОВАНИЕ БЛОКА ЧИСЛОМ, А НЕ ПРОЦЕНТОМ (аудит 15.09).
 *
 * Экран обещал «порог сдачи ≥80 %». В шести блоках из четырнадцати это на деле
 * означает пройти БЕЗ ЕДИНОЙ ОШИБКИ (при трёх задачах 80 % достигается только
 * на 3/3). Человек читал процент как «одну можно», а нельзя — и узнавал об этом
 * уже после сдачи. Число совпадает с тем, что произойдёт.
 */
export function GateRequirement({ total }: { total: number }): JSX.Element {
  /*
   * ПУСТОЙ БЛОК НЕ СДАЁТСЯ НИКОГДА (независимое ревью 15.09). Раньше эта ветка
   * печатала «порог сдачи ≥80 %» — то самое обещание, ради снятия которого
   * компонент и писался, и вдобавок ложное: `gradeGate([], {})` даёт score 0 и
   * passed=false при ЛЮБОМ пороге. Замок «ни один блок не показывает голый
   * процент» перебирал только блоки с total>0 и эту ветку не видел.
   */
  if (total <= 0) return <>задач в блоке нет — сдавать нечего, пустой блок не засчитывается</>;
  const need = gateNeeded(total);
  return (
    <>
      нужно {need} из {total}
      {need === total ? ' — без единой ошибки' : ` (можно ошибиться ${total - need})`}
    </>
  );
}

function GivenLine({ given }: { given: Record<string, number> }): JSX.Element {
  const parts = Object.entries(given).map(([k, v]) => `${k}=${v}`);
  return <span className="muted" style={{ fontSize: 'var(--t-note)' }}>вводные: {parts.join(', ')}</span>;
}

function ProblemCard({ p, idx }: { p: Problem; idx: number }): JSX.Element {
  const answers = useStore((s) => s.gateAnswers);
  const result = useStore((s) => s.gateResult);
  const setAnswer = useStore((s) => s.setGateAnswer);
  const ans = answers[p.id] ?? {};
  const verdict = result?.verdicts.find((v) => v.id === p.id);
  // order: локальные позиции (1..n) на каждый шаг → перестановка step-индексов
  const [pos, setPos] = useState<Record<number, number>>({});
  const setPosition = (stepIdx: number, position: number) => {
    const next = { ...pos, [stepIdx]: position };
    setPos(next);
    // строим order: order[позиция−1] = индекс шага
    const n = p.ask.steps?.length ?? 0;
    const order: number[] = new Array(n).fill(-1);
    for (const [si, pp] of Object.entries(next)) if (pp >= 1 && pp <= n) order[pp - 1] = Number(si);
    setAnswer(p.id, { order });
  };

  return (
    <div className="panel" style={{ borderColor: verdict ? (verdict.ok ? 'var(--good-text)' : 'var(--crit-text)') : 'var(--line)' }}>
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <b>{idx + 1}. {p.block}{p.trap ? ' · ⚠ ловушка' : ''}</b>
        {verdict && <span>{verdict.ok ? '✅' : '❌'}</span>}
      </div>
      {p.context && <div style={{ fontSize: 13, marginTop: 4 }}>{p.context}</div>}
      <div style={{ marginTop: 4 }}>{p.statement}</div>
      <div style={{ marginTop: 2 }}><GivenLine given={p.given} /></div>
      {p.goal && <div style={{ marginTop: 2, fontWeight: 600 }}>Цель: {p.goal}</div>}
      {/* Справка ПО ЭТОЙ задаче — не нужно уходить в справочник и терять задачу.
          У ЛОВУШЕК её до ответа НЕТ: там правильный ответ и есть «условие
          применимости» (ρ<1, «это аппроксимация», «throughput ≤ μ горлышка»),
          и карточка выдала бы его дословно. После сдачи показываем — это разбор. */}
      {(!p.trap || !!result) && <HintBox expr={p.ask.expr} principleTags={p.principleTags} compact />}
      {p.trap && !result && (
        <div className="muted" style={{ fontSize: 'var(--t-note)', marginTop: 6 }}>
          🔒 Справка по ловушке откроется после сдачи — здесь проверяется, видишь ли ты границы применимости сам.
        </div>
      )}

      {p.ask.kind === 'value' && (
        <div className="row" style={{ marginTop: 6 }}>
          <span className="muted">ответ:</span>
          <input
            type="number" step="any"
            value={ans.value ?? ''}
            disabled={!!result}
            onChange={(e) => setAnswer(p.id, { value: e.target.value === '' ? undefined : parseFloat(e.target.value) })}
            style={{ width: 90 }}
          />
        </div>
      )}
      {p.ask.kind === 'choice' && (
        <div style={{ marginTop: 6 }}>
          {p.ask.options!.map((opt, i) => (
            <label key={i} className="row" style={{ gap: 6, alignItems: 'center' }}>
              <input
                type="radio" name={`q-${p.id}`} checked={ans.choice === i} disabled={!!result}
                onChange={() => setAnswer(p.id, { choice: i })}
              />
              <span style={{ fontSize: 13 }}>{opt}</span>
            </label>
          ))}
        </div>
      )}
      {p.ask.kind === 'order' && (
        <div style={{ marginTop: 6 }}>
          <div className="muted" style={{ fontSize: 'var(--t-note)' }}>проставь позицию (1..{p.ask.steps!.length}) каждому шагу:</div>
          {p.ask.steps!.map((step, i) => (
            <div key={i} className="row" style={{ gap: 6, alignItems: 'center', marginTop: 2 }}>
              <input
                type="number" min={1} max={p.ask.steps!.length} value={pos[i] ?? ''} disabled={!!result}
                onChange={(e) => setPosition(i, parseInt(e.target.value) || 0)}
                style={{ width: 44 }}
              />
              <span style={{ fontSize: 13 }}>{step}</span>
            </div>
          ))}
        </div>
      )}

      {result && (
        <div style={{ marginTop: 6, fontSize: 'var(--t-note)', borderTop: '1px solid var(--line)', paddingTop: 4 }}>
          <div className="muted">
            эталон (движок): {p.ask.kind === 'value' ? p.answer!.value!.toFixed(4)
              : p.ask.kind === 'choice' ? p.ask.options![p.answer!.choice!]
              : `порядок ${p.answer!.order!.map((si) => si + 1).join('→')}`}
          </div>
          {p.takeaway && <div style={{ marginTop: 2 }}>💡 {p.takeaway}</div>}
        </div>
      )}
    </div>
  );
}

export function GatesPanel(): JSX.Element {
  const block = useStore((s) => s.gateBlock);
  const result = useStore((s) => s.gateResult);
  const running = useStore((s) => s.running);
  const selectBlock = useStore((s) => s.selectGateBlock);
  const submit = useStore((s) => s.submitGate);
  const regenerate = useStore((s) => s.regenerateGate);
  // ИНСТАНСЫ берём из стора — те же, по которым будет считаться оценка.
  // Строить их здесь заново нельзя: числа разойдутся с эталоном (см. store.gateProblems).
  const stored = useStore((s) => s.gateProblems);
  const problems = block ? (stored.length ? stored : problemsOfBlock(block).map((t) => instantiateProblem(t, 0).problem)) : [];

  return (
    <div style={{ padding: 16, maxWidth: 760, margin: '0 auto', overflowY: 'auto', height: '100%' }}>
      <h2 style={{ marginTop: 0 }}>🎓 Theory Gates</h2>
      <div className="muted" style={{ marginBottom: 8 }}>
        Теорминимум по темам. Симуляция недоступна — только теория.{' '}
        {block ? <>Сдача блока: <b><GateRequirement total={problems.length} /></b>.</> : <>Порог сдачи ≥80%: в коротких блоках это все задачи без ошибки.</>}{' '}
        Эталоны считает движок (аналитика), не ты. Разбор с выводом — после сдачи.
      </div>

      <div className="row" style={{ flexWrap: 'wrap', gap: 6, marginBottom: 10 }}>
        {GATE_BLOCKS.map((b) => (
          <button key={b} className={b === block ? 'primary' : ''} onClick={() => selectBlock(b)}>
            {b}
          </button>
        ))}
      </div>

      {block && (
        <div className="row" style={{ gap: 8, marginBottom: 10, alignItems: 'center' }}>
          <button onClick={regenerate} disabled={running} title="Те же задачи — новые числа. Ответы сбросятся.">
            🎲 Другой вариант
          </button>
          <span className="muted" style={{ fontSize: 'var(--t-note)' }}>
            числа в задачах меняются при каждом заходе — заучить ответ нельзя
          </span>
        </div>
      )}

      {!block && <div className="muted">Выбери блок темы выше.</div>}

      {block && (
        <>
          {result && (
            <div className="panel" style={{ borderColor: result.passed ? 'var(--good-text)' : 'var(--crit-text)' }}>
              <b style={{ color: result.passed ? 'var(--good-text)' : 'var(--crit-text)' }}>
                {result.passed ? 'СДАНО ✅' : 'НЕ СДАНО ❌'}
              </b>{' '}
              {result.correct}/{result.total} ({(result.score * 100).toFixed(0)}%, <GateRequirement total={result.total} />)
            </div>
          )}
          {problems.map((p, i) => <ProblemCard key={p.id} p={p} idx={i} />)}
          <div className="row" style={{ marginTop: 10 }}>
            <button className="go" disabled={running || !!result} onClick={() => void submit()}>
              Сдать гейт
            </button>
            {result && <button onClick={() => selectBlock(block)}>Пройти заново</button>}
          </div>

          {/* Сводка по теме блока — ИЗ КОРПУСА, а не переписанная руками:
              дубль формул в разметке рано или поздно разойдётся с эталоном. */}
          <div style={{ marginTop: 12 }}>
            <HintBox principleTags={[block]} />
          </div>
        </>
      )}
    </div>
  );
}
