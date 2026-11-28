/**
 * What parallelisation cost (fork-join in the UI).
 *
 * The panel exists for one number found nowhere else: the JOIN time versus the
 * branch times. Intuition promises that k branches give a k-fold speed-up; the
 * barrier waits for the SLOWEST one, so the join is compared not with the branch
 * mean but with the maximum — and turns out worse than any of them.
 *
 * The bounds `max_i W_i ≤ W_join ≤ Σ_i W_i` (see `@ops/analytic/forkjoin`) are
 * shown next to it as a frame: a network with a barrier has no closed form, and
 * an analytic overlay must not stand in for it — it would compute the flow per
 * station without knowing about the fork and print zeros. An honest frame
 * instead of false precision.
 *
 * `abortedParents` is shown separately and in red: a parent whose branch died
 * will never be joined. It is invisible in the metric sums — it is not "slow",
 * it is lost, and that is what phantom WIP looks like.
 */
import { useSandboxStore } from '../sandbox-store.js';
import { fmtMetric } from '../logic/sandbox.js';

export function AssemblyPanel(): JSX.Element | null {
  const result = useSandboxStore((s) => s.result);
  const joins = result?.joins;
  if (result === undefined || result === null || joins === undefined || joins.length === 0) return null;

  return (
    <div className="panel">
      <h3>⑂ Сборка веток (Ф27)</h3>
      {joins.map((j) => {
        const k = j.branchSojournMean.length;
        // NaN = "this branch was not observed in the window". It must not count as zero: that
        // produced "mean branch 0.00 · slowest ∞" and the frame "∞ ≤ join ≤ 0".
        const known = j.branchSojournMean.filter((x) => Number.isFinite(x));
        const enough = known.length === k && k > 0 && Number.isFinite(j.assemblyMean);
        const slowest = known.length > 0 ? Math.max(...known) : NaN;
        const sum = known.reduce((a, b) => a + b, 0);
        const avg = known.length > 0 ? sum / known.length : NaN;
        const penalty = enough && avg > 0 ? j.assemblyMean / avg : NaN;
        // an index, not a comparison by value: with equal times ALL branches got the mark
        const slowestIdx = j.branchSojournMean.reduce(
          (best, x, i) => (Number.isFinite(x) && (best < 0 || x > (j.branchSojournMean[best] ?? -Infinity)) ? i : best),
          -1,
        );

        if (!enough) {
          return (
            <div key={j.id} className="callout callout--warn" style={{ marginBottom: 10 }}>
              <b className="t-warn">⚠ {j.id}: данных о сборке недостаточно</b>
              <div className="note" style={{ marginTop: 4 }}>
                собрано родителей: <b className="num">{j.assembled}</b>; ветвей с наблюдениями{' '}
                <b className="num">{known.length}</b> из <b className="num">{k || '?'}</b>. За окно
                прогона сборка либо не успела произойти, либо прошла не по всем ветвям — числа
                показать нечем. Увеличьте горизонт или ослабьте узкое место; фальшивых нулей здесь
                не будет.
              </div>
            </div>
          );
        }

        return (
          <div key={j.id} style={{ marginBottom: 10 }}>
            <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
              <b>{j.id}</b>
              <span className="note muted">{k} ветви</span>
            </div>

            <div className="row" style={{ gap: 12, flexWrap: 'wrap', marginTop: 4 }}>
              <span>
                сборка <b className="num big">{fmtMetric(j.assemblyMean)}</b>
              </span>
              <span className="note">
                p95 <b className="num">{fmtMetric(j.assemblyP95)}</b>
              </span>
              <span className="note">
                средняя ветвь <b className="num">{fmtMetric(avg)}</b> · медленнейшая{' '}
                <b className="num">{fmtMetric(slowest)}</b>
              </span>
            </div>

            <div className="callout" style={{ marginTop: 6 }}>
              <div className="note">
                Рамка вместо формулы: <b className="num">{fmtMetric(slowest)}</b> ≤ сборка ≤{' '}
                <b className="num">{fmtMetric(sum)}</b> — замкнутой формы для сети с барьером нет,
                поэтому эталон здесь рамка, а не число.
              </div>
              <div className="note" style={{ marginTop: 4 }}>
                Сборка в <b className="num">{penalty.toFixed(2)}</b>× дольше средней ветви. Ускорения
                в {k}× нет и быть не может: ждут самую медленную, а не среднюю. Разброс между
                ветвями дороже их среднего времени — уменьшайте худшую ветвь, а не все сразу.
              </div>
            </div>

            <table className="data" style={{ marginTop: 6, maxWidth: 360 }}>
              <thead>
                <tr><th>ветвь</th><th className="n">W ветви</th><th className="n">доля от сборки</th></tr>
              </thead>
              <tbody>
                {j.branchSojournMean.map((w, i) => (
                  <tr key={i}>
                    <td>#{i + 1}{i === slowestIdx && k > 1 ? ' ← медленнейшая' : ''}</td>
                    <td className="n num">{fmtMetric(w)}</td>
                    <td className="n num">
                      {j.assemblyMean > 0 ? `${((w / j.assemblyMean) * 100).toFixed(0)}%` : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>

            <div className="note muted" style={{ marginTop: 4 }}>
              ожидание ветви на барьере <b className="num">{fmtMetric(j.branchWaitMean)}</b>
              {j.lateBranches > 0.005 && <> · опоздавших ветвей <b className="num">{j.lateBranches.toFixed(1)}</b>/реп</>}
              {j.orphanBranches > 0.005 && <> · сирот <b className="num">{j.orphanBranches.toFixed(1)}</b>/реп</>}
            </div>
          </div>
        );
      })}

      {(result.abortedParents ?? 0) > 0.005 && (
        <div className="callout callout--crit">
          <b className="t-crit">⛔ Не собрано: {result.abortedParents!.toFixed(1)}/реп</b>
          <div className="note" style={{ marginTop: 4 }}>
            У этих заявок погибла ветвь (DLQ или предохранитель), поэтому родитель не соберётся
            НИКОГДА. В средних временах его нет — он не медленный, он пропавший. Это и есть
            фантомный WIP: работа считается идущей, а ждать её бессмысленно.
          </div>
        </div>
      )}
    </div>
  );
}
