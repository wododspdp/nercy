import { useState } from 'react';
import { GATE_BLOCKS, type Problem } from '@ops/tasks';
import { problemsOfBlock, instantiateProblem } from '@ops/solver';
import { useStore } from '../store.js';
import { gateNeeded } from '../logic/gate.js';
import { HintBox } from './HintBox.js';

/**
 * THE BLOCK REQUIREMENT AS A NUMBER, NOT A PERCENTAGE.
 *
 * The screen promised a pass threshold of ≥80 %. In six blocks of fourteen this
 * actually means passing WITHOUT A SINGLE MISTAKE (with three tasks 80 % is
 * reached only at 3/3). People read the percentage as "one miss is allowed", it
 * is not — and they learnt that after submitting. The number matches what will happen.
 */
export function GateRequirement({ total }: { total: number }): JSX.Element {
  /*
   * AN EMPTY BLOCK IS NEVER PASSED. This branch used to print the ≥80 % pass
   * threshold — the very promise this component was written to remove, and a false
   * one: `gradeGate([], {})` gives score 0 and passed=false at ANY threshold. The
   * lock "no block shows a bare percentage" iterated only over blocks with total>0
   * and did not see this branch.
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
  // order: local positions (1..n) per step → a permutation of step indices
  const [pos, setPos] = useState<Record<number, number>>({});
  const setPosition = (stepIdx: number, position: number) => {
    const next = { ...pos, [stepIdx]: position };
    setPos(next);
    // build order: order[position−1] = step index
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
      {/* Help ON THIS task — no need to leave for the reference and lose the task.
          TRAPS do NOT have it before the answer: there the correct answer is the
          "applicability condition" (ρ<1, "this is an approximation", "throughput ≤
          μ of the bottleneck"), and the card would give it away verbatim. After submission we show it — it is the breakdown. */}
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
  // The INSTANCES come from the store — the same ones the score is computed on.
  // They must not be rebuilt here: the numbers would diverge from the reference (see store.gateProblems).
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

          {/* The block topic summary comes FROM THE CORPUS, not rewritten by hand:
              a copy of the formulas in the markup will sooner or later drift from the reference. */}
          <div style={{ marginTop: 12 }}>
            <HintBox principleTags={[block]} />
          </div>
        </>
      )}
    </div>
  );
}
