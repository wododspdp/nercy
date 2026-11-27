/**
 * КАЛИБРОВКА БАНКА СВЕРЯЕТСЯ НА ТОМ ОКНЕ, НА КОТОРОМ ИДЁТ ВЕРДИКТ.
 *
 * Замер, ради которого замок написан (второй круг ревью 15.09). Калибровочный
 * замок банка живёт в `packages/solver/src/curated.test.ts` и меряет запас
 * эталонного ответа на `DEFAULT_SOLVE_OPTS` — БЫСТРОМ окне перебора
 * (R=20, прогрев 1 000, горизонт 8 000). Вердикт же игроку выносится на профиле
 * `HIDDEN`. Пока окна совпадали, расхождения не было; как только окно вердикта
 * удлинили, калибровка и вердикт РАЗЪЕХАЛИСЬ, и это прошло мимо всех тестов:
 * у `t1-buffer-ward` солверный замок печатал 0.95 («запас есть»), а реальная
 * сдача давала 0.88 («не сдано») — дешёвый верный ответ перестал сдаваться.
 *
 * Замок закрывает саму возможность такого расхождения: он берёт объект `HIDDEN`
 * (а не переписанные числа) и проверяет, что эталонный ответ КАЖДОЙ задачи
 * держит свой порог с запасом ИМЕННО там, где считается вердикт. Сменят профиль
 * — замок пересчитается вместе с ним и покраснеет на задаче, чью калибровку
 * профиль сломал.
 *
 * ⚠ Чего замок НЕ делает: он не перебирает конфигурации заново (это работа
 * солвера на быстром окне) и не доказывает, что эталон ОПТИМАЛЕН на длинном
 * окне — только что он на нём СДАЁТСЯ с запасом.
 */
import { describe, it, expect } from 'vitest';
import { CURATED, type Config, type Task } from '@ops/tasks';
import { solveTask, configCost } from '@ops/solver';
import { simulateTask } from './simulate-task.js';
import { summarize } from './summary.js';
import { HIDDEN } from './profiles.js';

describe('банк калиброван на профиле вердикта', () => {
  for (const task of CURATED) {
    it(`${task.id}: эталонный ответ держит порог на HIDDEN с запасом`, () => {
      const best = solveTask(task).best;
      expect(best, `${task.id}: солвер не нашёл решения`).toBeDefined();
      const cfg: Config = best!.config;
      const s = summarize(task, cfg, simulateTask(task, cfg, HIDDEN), 'hidden');
      expect(s.pass, `${task.id}: эталон НЕ сдаётся на профиле вердикта (pr=${s.passRate.toFixed(2)})`).toBe(true);
      expect(s.passRate, `${task.id}: эталон на кромке порога (pr=${s.passRate.toFixed(2)})`)
        .toBeGreaterThanOrEqual(task.slo.passRate + 0.02);
    }, 300_000);
  }
});

/*
 * 🔴 ОБРАТНАЯ СТОРОНА КАЛИБРОВКИ (проверка 17.09). Замок выше стерёг только, что
 * эталон СДАЁТСЯ. Что дешёвый неверный ответ НЕ сдаётся — не стерёг никто:
 * у `t2-buffer-sizing` буфер 1 (вдвое дешевле эталона) сдавался на боевом сиде
 * ровно по кромке 0.90, хотя на 10 других сидах держал порог лишь на двух.
 * Кандидаты — ВСЕ конфигурации дешевле эталона (полный перебор по диапазонам
 * задачи), перепрогнанные там, где выносится вердикт. Первая версия брала только
 * шортлист солвера (`verified`), и ревью нашло 7 дешёвых конфигураций вне него.
 */
function allConfigs(task: Task): Config[] {
  let acc: Config[] = [{ servers: {}, buffer: {} }];
  for (const st of task.stations) {
    const next: Config[] = [];
    for (const c of acc) {
      for (let n = st.servers.min; n <= st.servers.max; n++) {
        if (st.buffer === undefined) {
          next.push({ servers: { ...c.servers, [st.id]: n }, buffer: c.buffer });
          continue;
        }
        for (let b = st.buffer.min; b <= st.buffer.max; b++) {
          next.push({ servers: { ...c.servers, [st.id]: n }, buffer: { ...c.buffer, [st.id]: b } });
        }
      }
    }
    acc = next;
  }
  return acc;
}

describe('банк: дешевле эталона на профиле вердикта не сдаётся', () => {
  for (const task of CURATED) {
    it(`${task.id}: ни одно решение дешевле эталона не сдаётся на HIDDEN`, () => {
      const solved = solveTask(task);
      const best = solved.best!;
      const cheaper = allConfigs(task).filter((c) => configCost(task, c) < best.cost);
      // шортлист солвера обязан быть подмножеством перебора — иначе перебор неполон
      for (const v of solved.verified.filter((x) => x.cost < best.cost)) {
        expect(cheaper.some((c) => JSON.stringify(c) === JSON.stringify(v.config)), `${task.id}: перебор не видит ${JSON.stringify(v.config)}`).toBe(true);
      }
      const leaks = cheaper
        .map((c) => ({ c, s: summarize(task, c, simulateTask(task, c, HIDDEN), 'hidden') }))
        .filter((x) => x.s.pass)
        .map((x) => `cost ${x.s.cost} pr=${x.s.passRate.toFixed(2)} ${JSON.stringify(x.c)}`);
      expect(leaks, `${task.id}: дешёвый ответ сдаётся мимо эталона`).toEqual([]);
    }, 600_000);
  }
});
