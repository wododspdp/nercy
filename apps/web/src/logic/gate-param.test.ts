import { describe, it, expect, beforeEach } from 'vitest';
import { useStore } from '../store.js';
import { mm1 } from '@ops/analytic';

/**
 * ПАРАМЕТРИЗАЦИЯ ГЕЙТОВ: числа задачи меняются при каждом заходе.
 *
 * Главный риск механики: панель показывает одни числа, а оценка считает эталон
 * по другим (если инстанцировать в двух местах независимо). Тогда игрок,
 * решивший ПРАВИЛЬНО, получает fail — вердикт лжёт. Инстанс обязан быть один.
 */

describe('гейты: числа обновляются, оценка идёт по показанным числам', () => {
  beforeEach(() => {
    useStore.setState({ persist: false, gateBlock: null, gateProblems: [], gateAnswers: {}, gateResult: null });
  });

  it('заход в блок даёт инстансы с пересчитанным эталоном', () => {
    useStore.getState().selectGateBlock('little', 111);
    const ps = useStore.getState().gateProblems;
    expect(ps.length).toBeGreaterThan(0);
    expect(useStore.getState().gateSeed).toBe(111);
    for (const p of ps) {
      if (p.ask.kind !== 'value') continue;
      expect(p.answer?.value).toBeDefined();
      expect(Number.isFinite(p.answer!.value!)).toBe(true);
      expect(p.statement).not.toContain('{'); // плейсхолдеры разрешены
    }
  });

  it('РАЗНЫЕ заходы → разные числа (заучить ответ нельзя)', () => {
    const snapshots = new Set<string>();
    for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
      useStore.getState().selectGateBlock('little', seed);
      snapshots.add(useStore.getState().gateProblems.map((p) => p.statement).join('|'));
    }
    expect(snapshots.size, 'условия обязаны различаться между заходами').toBeGreaterThan(3);
  });

  it('ответ, посчитанный ИЗ ТЕКСТА условия, засчитывается (вердикт не лжёт)', async () => {
    // АНТИ-ЦИРКУЛЯРНОСТЬ: отвечать `p.answer.value` нельзя — это эталон против
    // самого себя, такой тест проходит даже когда текст и oracle разошлись.
    // Играем как игрок: читаем числа ИЗ УСЛОВИЯ и считаем по формуле сами.
    for (const seed of [777, 31337, 2024, 55]) {
      useStore.setState({ gateAnswers: {}, gateResult: null });
      useStore.getState().selectGateBlock('little', seed);
      const ps = useStore.getState().gateProblems;
      let checkedFromText = 0;
      for (const p of ps) {
        if (p.ask.kind !== 'value') {
          // ловушки/порядок — курируемые, берём их эталон как есть
          if (p.ask.kind === 'choice') useStore.getState().setGateAnswer(p.id, { choice: p.answer!.choice! });
          else useStore.getState().setGateAnswer(p.id, { order: p.answer!.order! });
          continue;
        }
        // ВНИМАНИЕ: число, а не «[\d.]+» — жадный класс схватит точку конца
        // предложения («μ=1.5.» → Number('1.5.') = NaN) и тест соврёт про код.
        const num = (re: RegExp): number => {
          const m = p.statement.match(re);
          if (!m) throw new Error(`не нашёл ${re} в «${p.statement}»`);
          const v = Number(m[1]);
          if (!Number.isFinite(v)) throw new Error(`распарсил «${m[1]}» из «${p.statement}» → NaN`);
          return v;
        };
        let answer: number;
        if (p.ask.expr === 'mm1.L') {
          const rho = num(/λ=(\d+(?:\.\d+)?)/) / num(/μ=(\d+(?:\.\d+)?)/);
          answer = rho / (1 - rho); // формула из учебника, НЕ из движка
        } else if (p.ask.expr === 'mm1.Lq') {
          const rho = num(/λ=(\d+(?:\.\d+)?)/) / num(/μ=(\d+(?:\.\d+)?)/);
          answer = (rho * rho) / (1 - rho);
        } else if (p.ask.expr === 'little.L') {
          answer = num(/λ=(\d+(?:\.\d+)?)/) * num(/W=(\d+(?:\.\d+)?)/); // L = λ·W
        } else {
          useStore.getState().setGateAnswer(p.id, { value: p.answer!.value! });
          continue;
        }
        checkedFromText++;
        useStore.getState().setGateAnswer(p.id, { value: answer });
      }
      expect(checkedFromText, 'ни одной задачи не проверено по тексту').toBeGreaterThan(0);
      await useStore.getState().submitGate();
      const res = useStore.getState().gateResult!;
      expect(res.score, `сид ${seed}: счёт по тексту условия должен быть 100%, а вышло ${JSON.stringify(res.verdicts)}`).toBe(1);
    }
  });

  it('ответ по СТАРЫМ (дефолтным) числам шаблона НЕ проходит', async () => {
    // защита от «заучил ответ прошлого варианта»
    useStore.getState().selectGateBlock('little', 4242);
    const ps = useStore.getState().gateProblems;
    const varied = ps.find((p) => p.id === 'g-little-1')!;
    // дефолт шаблона: λ=0.5, μ=1 → L=1. Если инстанс дал другие числа — ответ 1 неверен.
    const defaultAnswer = mm1(0.5, 1).L;
    if (Math.abs((varied.answer!.value ?? 0) - defaultAnswer) < 1e-9) return; // сид совпал с дефолтом — пропускаем
    useStore.getState().setGateAnswer(varied.id, { value: defaultAnswer });
    await useStore.getState().submitGate();
    const res = useStore.getState().gateResult!;
    const detail = res.verdicts.find((d) => d.id === varied.id);
    expect(detail?.ok, 'старый ответ обязан не пройти на новых числах').toBe(false);
  });

  it('«Другой вариант» меняет числа и сбрасывает ответы', () => {
    useStore.getState().selectGateBlock('little', 5);
    const before = useStore.getState().gateProblems.map((p) => p.statement).join('|');
    useStore.getState().setGateAnswer('g-little-1', { value: 123 });
    useStore.getState().regenerateGate();
    expect(useStore.getState().gateAnswers, 'ответы обязаны сброситься').toEqual({});
    expect(useStore.getState().gateResult).toBeNull();
    // числа почти наверняка другие (проверяем, что сид сменился)
    expect(useStore.getState().gateSeed).not.toBe(5);
    const after = useStore.getState().gateProblems.map((p) => p.statement).join('|');
    expect(typeof after).toBe('string');
    expect(before.length).toBeGreaterThan(0);
  });

  it('детерминизм: один сид → одинаковые условия и эталоны', () => {
    useStore.getState().selectGateBlock('little', 31337);
    const a = useStore.getState().gateProblems.map((p) => `${p.statement}=${p.answer?.value}`);
    useStore.getState().selectGateBlock('little', 31337);
    const b = useStore.getState().gateProblems.map((p) => `${p.statement}=${p.answer?.value}`);
    expect(a).toEqual(b);
  });
});
