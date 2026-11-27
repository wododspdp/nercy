import { describe, it, expect } from 'vitest';
import { M5_TASKS } from './m5-tasks.js';
import { runTrajectory, solveM5, verifyTrajectoryDES, submitM5Stage, stageP95, type M5Decision } from './m5.js';

const growth = M5_TASKS.find((t) => t.id === 'm5-growth')!;
const trap = M5_TASKS.find((t) => t.id === 'm5-trap')!;

describe('M5 стадия p95 (прокси M/M/c)', () => {
  it('ρ≥1 → Infinity; стабильно → 3·W', () => {
    expect(stageP95(2, 1, 1)).toBe(Infinity); // ρ=2
    expect(stageP95(0.5, 1, 1)).toBeGreaterThan(0);
    expect(stageP95(0.5, 1, 1)).toBeLessThan(Infinity);
  });
});

describe('M5 траектория: перенос состояния + лаг найма', () => {
  it('найм приходит через lag k (мощность растёт на t+k)', () => {
    // hire на этапе 0, lag=1 → мощность +hire на этапе 1
    const decisions: M5Decision[] = growth.stages.map(() => ({ hire: 0, fire: 0 }));
    decisions[0] = { hire: 2, fire: 0 };
    const traj = runTrajectory(growth, decisions);
    expect(traj.stages[0]!.capacity).toBe(growth.initialCapacity); // ещё не пришли
    expect(traj.stages[1]!.capacity).toBe(growth.initialCapacity + 2); // пришли на t+1
  });

  it('детерминизм: одни решения → одна траектория', () => {
    const d: M5Decision[] = growth.stages.map(() => ({ hire: 1, fire: 0 }));
    expect(runTrajectory(growth, d)).toEqual(runTrajectory(growth, d));
  });

  it('hireLag=0: найм приходит В ТОТ ЖЕ этап (ревью LOW — не теряется)', () => {
    const instant = { ...growth, hireLag: 0 };
    const d: M5Decision[] = growth.stages.map(() => ({ hire: 0, fire: 0 }));
    d[0] = { hire: 2, fire: 0 };
    const traj = runTrajectory(instant, d);
    expect(traj.stages[0]!.capacity).toBe(growth.initialCapacity + 2); // пришли сразу
  });
});

describe('M5 необратимая ловушка (cheap запирает потолок)', () => {
  it('cheap-технология → поздний спрос (λ=4>потолок3) ПРОВАЛИВАЕТ SLO (нестабильно)', () => {
    // выбрать cheap на этапе 0, нанимать по максимуму — всё равно потолок 3
    const d: M5Decision[] = trap.stages.map(() => ({ hire: 3, fire: 0 }));
    d[0] = { hire: 3, fire: 0, tech: 'cheap' };
    const traj = runTrajectory(trap, d);
    expect(traj.tech).toBe('cheap');
    // этапы с λ=4 (индексы 4,5): потолок 3 → ρ=4/3≥1 → p95=Infinity → провал
    expect(traj.stages[4]!.pass).toBe(false);
    expect(traj.stages[5]!.pass).toBe(false);
    expect(traj.feasible).toBe(false);
  });

  it('flex-технология → та же ловушка ПРОХОДИМА (потолок 10)', () => {
    const { trajectory } = solveM5(trap);
    expect(trajectory.tech).toBe('flex'); // солвер выбирает flex (cheap нефизична поздно)
    expect(trajectory.feasible).toBe(true);
  });
});

describe('M5 солвер: эталонная траектория бьёт наивное «нанять максимум сразу»', () => {
  it('growth: солвер feasible и дешевле, чем держать max всё время', () => {
    const sol = solveM5(growth);
    expect(sol.trajectory.feasible).toBe(true);
    // наивно: сразу нанять до потолка и держать
    const naive: M5Decision[] = growth.stages.map((_, i) => ({ hire: i === 0 ? 3 : 0, fire: 0 }));
    // держим max: начинаем с init, добираем до maxCapacity наймом рано
    const holdMax: M5Decision[] = growth.stages.map((_, i) => ({ hire: i < 2 ? 3 : 0, fire: 0 }));
    const tHold = runTrajectory(growth, holdMax);
    expect(sol.trajectory.totalCost).toBeLessThanOrEqual(tHold.totalCost); // JIT не дороже удержания max
    void naive;
  });
});

describe('M5 DES-верификация финала', () => {
  it('верифицирует p95 солвер-траектории реальным DES (согласуется с прокси-feasible)', () => {
    const sol = solveM5(growth);
    const des = verifyTrajectoryDES(growth, sol.trajectory);
    // прокси сказал feasible → DES не должен провалить ВСЕ этапы (грубая согласованность)
    const passed = des.filter((d) => d.pass).length;
    expect(passed).toBeGreaterThanOrEqual(des.length - 1); // допускаем 1 пограничный
  });

  /**
   * 🔴 СИД СЦЕНЫ ОБЯЗАН ДОХОДИТЬ ДО DES.
   *
   * Параметр `seed` у `verifyTrajectoryDES` добавлен ради того, чтобы у каждой
   * попытки был СВОЙ прогон, а не один и тот же. Стерёг его до этой правки
   * никто: мутация «убрать `+ seed`» пережила полный прогон apps/web (113
   * файлов, 2316 тестов, exit 0) — то есть сцена меняла данные, но проверка
   * оставалась дословно той же, и подогнанный под её шум ответ переносился.
   */
  it('🔴 разный сид сцены — разный прогон DES (детерминизм при этом сохранён)', () => {
    const sol = solveM5(growth);
    const a = verifyTrajectoryDES(growth, sol.trajectory, 0).map((s) => s.p95);
    const b = verifyTrajectoryDES(growth, sol.trajectory, 7).map((s) => s.p95);
    const again = verifyTrajectoryDES(growth, sol.trajectory, 0).map((s) => s.p95);
    expect(a.every((p) => Number.isFinite(p)), 'на плане солвера p95 обязан быть конечным').toBe(true);
    expect(again, 'тот же сид — байт-в-байт тот же прогон').toEqual(a);
    expect(b, 'другой сид — другие реплики, иначе сцена до проверки не доходит').not.toEqual(a);
  });

  it('🔴 submitM5Stage проводит сид сцены ВНУТРЬ верификации, а не теряет его', () => {
    const sol = solveM5(growth);
    const seen: number[] = [];
    const sub = submitM5Stage(growth, sol.decisions, 4_242_424, (t, tr, s) => {
      seen.push(s);
      return verifyTrajectoryDES(t, tr, s);
    });
    expect(sub.des, 'прокси feasible → DES обязан был запуститься').not.toBeNull();
    expect(seen, 'верификатор обязан получить сид сцены, а не 0').toEqual([4_242_424]);
  });
});
