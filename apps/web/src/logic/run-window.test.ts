/**
 * Ф51-Б2, ДОЛГ: РЕКОМЕНДАЦИЮ ПРОГРЕВА НЕЧЕМ БЫЛО ПРИМЕНИТЬ.
 *
 * Диагностика меряет, что дефолтного прогрева не хватает (на ρ=0.95 нужно ≈2 850
 * против 1 000), но прогрев жил в сторе константой без сеттера — то есть диагноз
 * можно было прочитать и нельзя было исполнить.
 *
 * Здесь замки на исполнение, а не на текст: после применения ПРОГОН РЕАЛЬНО
 * идёт по другому окну, и это видно в шапке выгрузки. Проверка «в сторе лежит
 * число» ничего не доказывала бы: между стором и движком стоит `run()`, который
 * сам собирает `RunCfg`, — ровно там применение и могло потеряться.
 *
 * Сама кнопка проверяется живым браузером (CDP): она появляется только после
 * запуска диагностики, то есть требует клика, а серверный рендер отдаёт
 * начальное состояние стора и локальный `useState` панели равен null.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { simulate } from '@ops/core';
import {
  useSandboxStore, SANDBOX_DEFAULTS, MIN_OBSERVED_WINDOW, SANDBOX_TELEMETRY_POINTS,
} from '../sandbox-store.js';
import { toNetworkCfg } from './sandbox.js';

const S = () => useSandboxStore.getState();

describe('Ф51-Б2: окно прогона задаётся человеком и доезжает до движка', () => {
  beforeEach(() => {
    S().reset();
    useSandboxStore.setState({
      warmup: SANDBOX_DEFAULTS.warmup,
      horizon: SANDBOX_DEFAULTS.horizon,
      result: null,
      // добор точности — не предмет файла (его стерегут precision/rep-pool/compare-auto/ops-run): с ним этот файл
      // 16 с вместо 0,5 с, под нагрузкой полного прогона — за порог 15 с (замер 16.11)
      autoPrecision: false,
    });
  });

  it('сцена не вырождена: по умолчанию стоит прогрев 1000 из дефолтов', () => {
    expect(S().warmup).toBe(1_000);
    expect(S().horizon).toBe(8_000);
  });

  it('🔴 применение прогрева доезжает до ПРОГОНА, а не только до стора', async () => {
    const window0 = S().horizon - S().warmup;
    await S().run();
    const before = S().result!;
    expect(before.meta.warmup).toBe(1_000);

    S().setRunWindow(2_850, 2_850 + window0);
    // результат старого окна обязан умереть: иначе на экране числа двух прогонов
    expect(S().result).toBeNull();

    await S().run();
    const after = S().result!;
    expect(after.meta.warmup).toBe(2_850);
    expect(after.meta.horizon).toBe(2_850 + window0);
    // окно наблюдения уцелело — за честный старт не заплачено точностью
    expect(after.meta.horizon - after.meta.warmup).toBe(window0);
    // и это ДРУГОЙ прогон, а не тот же самый с переписанной шапкой
    expect(after.ctx.reps[0]!.leadMean).not.toBe(before.ctx.reps[0]!.leadMean);

    /**
     * 🔴 НЕЗАВИСИМЫЙ МАРШРУТ. Проверка выше слепа к подмене самого прогрева:
     * мутация «движок зовётся с дефолтным warmup» её ПЕРЕЖИЛА — горизонт-то
     * поменялся, и числа честно разошлись. Поэтому результат стора сверяется с
     * прямым вызовом движка на ТОМ ЖЕ окне: совпадение бит-в-бит доказывает, что
     * прогон шёл именно по заявленному прогреву, а не по константе.
     */
    const direct = simulate(toNetworkCfg(S().net), {
      seed: S().seed,
      replication: 0,
      warmup: 2_850,
      horizon: 2_850 + window0,
      telemetry: { bucket: (window0) / SANDBOX_TELEMETRY_POINTS },
    });
    expect(after.ctx.reps[0]!.leadMean).toBe(direct.leadMean);
    expect(after.ctx.reps[0]!.throughput).toBe(direct.throughput);
  });

  it('🔴 при ОДНОМ горизонте разный прогрев обязан давать разные числа', async () => {
    S().setRunWindow(500, 9_000);
    await S().run();
    const short = S().result!.ctx.reps[0]!.leadMean;

    S().setRunWindow(4_000, 9_000);
    await S().run();
    const long = S().result!.ctx.reps[0]!.leadMean;

    // если прогон берёт прогрев из константы, оба числа совпадут бит-в-бит:
    // seed, сеть и горизонт здесь одинаковы, отличается ТОЛЬКО прогрев
    expect(long).not.toBe(short);
  });

  it('окно наблюдения не может схлопнуться: горизонт поднимается, и об этом СКАЗАНО', () => {
    S().setRunWindow(9_000, 9_000);
    expect(S().warmup).toBe(9_000);
    expect(S().horizon).toBe(9_000 + MIN_OBSERVED_WINDOW);
    expect(S().message).toContain('горизонт поднят');
    // молчаливый кламп был бы хуже отказа: человек считал бы, что мерит 9000
    expect(S().message).toContain(String(9_000 + MIN_OBSERVED_WINDOW));
  });

  it('обычное применение тоже называет числа, а не «готово»', () => {
    S().setRunWindow(2_000, 9_000);
    expect(S().message).toContain('2000');
    expect(S().message).toContain('9000');
    expect(S().message).toContain('7000'); // наблюдение
  });

  it('мусор на входе не двигает окно (нечисло — не «ноль»)', () => {
    S().setRunWindow(Number.NaN, 12_000);
    expect(S().warmup).toBe(1_000);
    expect(S().horizon).toBe(8_000);
    S().setRunWindow(500, Number.POSITIVE_INFINITY);
    expect(S().warmup).toBe(1_000);
  });

  it('смена окна пересчитывает бюджет событий, а не оставляет чужой', () => {
    const before = S().issues;
    S().setRunWindow(0, 4_000_000);
    // на огромном горизонте валидатор обязан заговорить о бюджете
    expect(S().issues).not.toEqual(before);
    expect(JSON.stringify(S().issues)).toMatch(/событ|бюджет/i);
  });
});
