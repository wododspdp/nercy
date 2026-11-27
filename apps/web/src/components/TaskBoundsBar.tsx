/**
 * Ф48 — полоса «задача ↔ Конструктор»: единственное место, где видно, остаётся
 * ли построенное решением ЭТОЙ задачи.
 *
 * Слияние выбрано полным: топологию можно править и внутри задачи. Раньше об
 * этом сообщала одна фраза «(ИЗМЕНЕНО — сравнение с SLO ориентировочно)», в
 * которой не различались две совершенно разные ситуации: решение вышло за
 * бюджет (задача та же, решение дорогое) и постановка подменена (дорисована
 * станция, изменено τ или λ — задача другая). Первое сравнимо с чужими
 * решениями и с фронтиром, второе нет.
 *
 * Вторая дыра — односторонность. Вход был («🛠 В конструктор» в LeftPanel), а
 * выхода нет: построенное решение возвращалось в задачу только руками, заново.
 * Поэтому Конструктор читался как площадка для эскизов («журнал не пишется»), а
 * не как рабочий инструмент, которым решают задачу.
 *
 * Обратный перенос честно частичный. Сдача идёт через `runner.run({task,
 * config})`: раннер строит сеть сам, поэтому дорисованную станцию журнал
 * принять физически не может. Переносятся приборы и буфер — то, что задача
 * умеет оценивать; всё остальное перенос отклоняет с объяснением, а не тихо
 * теряет. И если существующие гарды задачи зажали значение в разрешённый
 * диапазон, полоса говорит, что именно урезано: перенос, молча ополовинивший
 * решение, был бы худшей версией той же лжи.
 */
import { useState } from 'react';
import { useSandboxStore } from '../sandbox-store.js';
import { useStore } from '../store.js';
import { checkTaskBounds, taskSpend, breachSeverity, configFromNet } from '../logic/task-bounds.js';
import type { SandboxNet } from '../logic/sandbox.js';
import type { Config, Task } from '@ops/tasks';

/**
 * Перенос приборов и буфера со схемы в решение задачи. Возвращает, что гарды
 * задачи урезали (сверка ФАКТА, а не намерения), или null, если постановка
 * изменена и переносить нечего. Общий для полосы над схемой и для
 * предупреждения у «🏁 Сдать» — чтобы две кнопки не разошлись в поведении.
 */
export function applyNetToTask(task: Task, net: SandboxNet): string[] | null {
  const cfg = configFromNet(task, net);
  if (cfg === null) return null;
  const { setServers, setBuffer } = useStore.getState();
  for (const [id, n] of Object.entries(cfg.servers)) setServers(id, n);
  for (const [id, n] of Object.entries(cfg.buffer)) setBuffer(id, n);
  const after = useStore.getState().config;
  const cut: string[] = [];
  for (const [id, n] of Object.entries(cfg.servers)) {
    if (after.servers[id] !== n) cut.push(`приборы ${id}: ${n} → ${after.servers[id]}`);
  }
  for (const [id, n] of Object.entries(cfg.buffer)) {
    if (after.buffer[id] !== n) cut.push(`буфер ${id}: ${n} → ${after.buffer[id]}`);
  }
  return cut;
}

export function TaskBoundsBar(): JSX.Element | null {
  const net = useSandboxStore((s) => s.net);
  const origin = useSandboxStore((s) => s.origin);
  const task = useStore((s) => s.task);
  const config = useStore((s) => s.config);
  const phase = useStore((s) => s.phase);
  const [applied, setApplied] = useState<{ text: string; net: SandboxNet; cfg: Config } | null>(null);

  if (origin === null) return null;

  // задача могла быть сменена в Тренажёре после загрузки: тогда границы считать не по чему
  const sameTask = task !== null && task.id === origin.taskId;
  const report = sameTask ? checkTaskBounds(task, net, config) : null;
  const severity = report === null ? null : breachSeverity(report.breaches);
  const spent = sameTask ? taskSpend(task, net) : null;

  const apply = (): void => {
    if (task === null) return;
    const cut = applyNetToTask(task, net);
    if (cut === null) return;
    const after = useStore.getState().config;
    /*
     * Отчёт запоминается ВМЕСТЕ с сетью и решением, к которым относится: строка
     * «урезано: приборы BAR 16 → 4» продолжала висеть после того, как приборы
     * стали 2, и читалась как описание текущего состояния (ревью).
     */
    setApplied({
      text: cut.length === 0
        ? 'Решение перенесено в задачу целиком. Прогон задачи сброшен — «Сдать» требует свежего.'
        : `Перенесено с урезанием до разрешённых диапазонов: ${cut.join('; ')}.`,
      net,
      cfg: after,
    });
  };

  const canApply = sameTask && severity !== 'changed-problem' && phase === 'build';

  return (
    <div
      /*
        Ревью нашло здесь две вещи. Первая: класса `callout--ok` в токенах НЕТ
        (есть `--good`), то есть «зелёный» блок был просто бесцветным. Вторая
        серьёзнее — ветка `severity === null` (сверять не с чем: в задаче открыто
        другое) попадала в тот же случай, что `'none'`, и панель писала зелёное
        «✓ В условиях задачи» рядом с предупреждением «границы недоступны».
        НЕ СВЕРЕНО ≠ СВЕРЕНО И ХОРОШО.
      */
      className={`callout callout--${
        severity === 'changed-problem' ? 'crit'
          : severity === 'over-budget' ? 'warn'
            : severity === null ? 'warn'
              : 'good'
      } bounds-bar`}
    >
      <div className="row" style={{ flexWrap: 'wrap', gap: 8 }}>
        <b>
          {severity === 'changed-problem' ? '⛔ Это уже другая задача'
            : severity === 'over-budget' ? '⚠ В условиях задачи, но за бюджетом'
              : severity === null ? '⚠ Сеть с задачей НЕ сверена'
                : '✓ В условиях задачи'}
        </b>
        <span className="note">
          «{origin.title}» · SLO p95 ≤ <b className="num">{origin.sloP95}</b> · бюджет{' '}
          <b className="num">{origin.budget}</b>
          {spent !== null && <> · потрачено <b className="num">{spent.toFixed(0)}</b></>}
        </span>
        <button
          className={canApply ? 'go' : ''}
          disabled={!canApply}
          title={
            !sameTask ? 'в панели задачи открыта другая задача'
              : severity === 'changed-problem' ? 'постановка изменена — переносить нечего'
                : phase !== 'build' ? 'задача уже сдана или считается'
                  : 'перенести приборы и буфер в решение задачи'
          }
          onClick={apply}
        >↩ применить к задаче</button>
      </div>

      {report !== null && !report.withinTask && (
        <div className="note" style={{ marginTop: 4 }}>{report.summary}</div>
      )}

      {severity === 'changed-problem' && (
        <div className="note" style={{ marginTop: 4 }}>
          Строить так можно и это полезно — но журнал такое решение не зачтёт: сдача считает
          сеть по условию задачи, а не по вашей. Чтобы сравнить две сети между собой,
          пользуйтесь панелью сравнения сценариев ниже.
        </div>
      )}

      {!sameTask && (
        <div className="note t-warn" style={{ marginTop: 4 }}>
          ⚠ Открыта другая задача — сверять эту сеть не с чем: границы и перенос недоступны.
        </div>
      )}

      {applied !== null && applied.net === net && applied.cfg === config && (
        <div className="note" style={{ marginTop: 4 }}>↩ {applied.text}</div>
      )}
    </div>
  );
}
