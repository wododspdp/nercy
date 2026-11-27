/** Циклы, шаг 2: возврат на доработку одним действием — доли перенормируются, сумма = 1. */
import { describe, it, expect } from 'vitest';
import { withRework, parseShare, withRetryLoop, retryText, attemptsText, timesWord, readRetryForm } from './rework.js';

const sum = (es: { prob: number }[]) => es.reduce((a, e) => a + e.prob, 0);

describe('withRework', () => {
  it('один выход 100% → выход 80% + возврат 20%', () => {
    const out = withRework([{ to: 'SINK', prob: 1 }], 'S1', 0.2);
    expect(out).toEqual([{ to: 'SINK', prob: 0.8 }, { to: 'S1', prob: 0.2 }]);
  });
  it('два выхода 60/40 → делят 70% в прежней пропорции (42/28), возврат 30%', () => {
    const out = withRework([{ to: 'A', prob: 0.6 }, { to: 'B', prob: 0.4 }], 'S1', 0.3);
    expect(out[0]!.prob).toBeCloseTo(0.42, 12);
    expect(out[1]!.prob).toBeCloseTo(0.28, 12);
    expect(sum(out)).toBeCloseTo(1, 12);
  });
  it('возврат уже есть — меняется его доля, нового ребра нет', () => {
    const out = withRework([{ to: 'SINK', prob: 0.8 }, { to: 'S1', prob: 0.2 }], 'S1', 0.1);
    expect(out).toHaveLength(2);
    expect(out[1]!.prob).toBe(0.1);
    expect(out[0]!.prob).toBeCloseTo(0.9, 12);
  });
  it('ребро повтора (retry) на ту же цель не переписывается — возврат добавляется отдельно', () => {
    const out = withRework([{ to: 'SINK', prob: 0.7 }, { to: 'S1', prob: 0.3, retry: { maxAttempts: 3 } }], 'S1', 0.1);
    expect(out).toHaveLength(3);
    expect(out[1]!.retry).toEqual({ maxAttempts: 3 });
    expect(sum(out)).toBeCloseTo(1, 12);
  });
  it('доля вне (0; 1) и шаг без другого выхода — громкая ошибка', () => {
    expect(() => withRework([{ to: 'SINK', prob: 1 }], 'S1', 1)).toThrow(/больше 0% и меньше 100%/);
    expect(() => withRework([{ to: 'SINK', prob: 1 }], 'S1', 0)).toThrow(/больше 0% и меньше 100%/);
    expect(() => withRework([{ to: 'S1', prob: 1 }], 'S1', 0.5)).toThrow(/вечной петлёй/);
  });
});

describe('parseShare', () => {
  it('20 / 20% / 0,2 → 0,2; мусор — ошибка', () => {
    expect(parseShare('20')).toBe(0.2);
    expect(parseShare('20%')).toBe(0.2);
    expect(parseShare('0,2')).toBe(0.2);
    expect(() => parseShare('много')).toThrow(/нужно число/);
  });
});

describe('возврат одним действием: стор и вид', () => {
  it('addRework: доли перенормированы, сообщение названо словами; ошибка — громко, сеть не тронута', async () => {
    const { useSandboxStore } = await import('../sandbox-store.js');
    const s = useSandboxStore.getState();
    s.reset();
    s.addStation('S1');
    const net0 = useSandboxStore.getState().net;
    const last = net0.stations[net0.stations.length - 1]!.id;
    useSandboxStore.getState().addRework(last, 'S1', 0.15);
    const st = useSandboxStore.getState().net.stations.find((x) => x.id === last)!;
    expect(st.out.reduce((a, e) => a + e.prob, 0)).toBeCloseTo(1, 12);
    expect(st.out.find((e) => e.to === 'S1')!.prob).toBe(0.15);
    expect(useSandboxStore.getState().message).toContain('↩ Возврат на доработку');
    const before = useSandboxStore.getState().net;
    useSandboxStore.getState().addRework(last, 'S1', 1.5);
    expect(useSandboxStore.getState().net).toBe(before);
    expect(useSandboxStore.getState().message).toMatch(/^⛔ Возврат: доля возврата/);
  });

  it('вид: цели списком, доля по умолчанию 20%, подсказка про перенормировку', async () => {
    const React = await import('react');
    const { renderToStaticMarkup } = await import('react-dom/server');
    const { ReworkEditorView } = await import('../components/designer/mechanisms-ui.js');
    const h = renderToStaticMarkup(React.createElement(ReworkEditorView, {
      station: { id: 'S3', serviceMean: 1, serviceCv: 1, servers: 1, out: [] },
      targets: [{ id: 'S1', label: 'Приём (S1)' }, { id: 'S3', label: 'S3 — этот же шаг' }], onAdd: () => {},
    }));
    expect(h).toContain('data-sec="rework"');
    expect(h).toMatch(/<option value="S1"[^>]*>Приём \(S1\)<\/option>/);
    expect(h).toMatch(/<input[^>]*aria-label="доля возврата"[^>]*value="20%"/);
    expect(h).toContain('сумма долей останется 100%');
  });
});

describe('ревью шага 2: доли и особые выходы', () => {
  it('«%» решает: 0,5% → 0,005; «1» и «1%» → 1%; «0,2» → 20%', () => {
    expect(parseShare('0,5%')).toBeCloseTo(0.005, 12);
    expect(parseShare('1')).toBeCloseTo(0.01, 12);
    expect(parseShare('1%')).toBeCloseTo(0.01, 12);
    expect(parseShare('0,2')).toBe(0.2);
  });
  it('доли по типам заявок / метки / окна у выходов — честный отказ, а не сломанная сеть', () => {
    expect(() => withRework([{ to: 'SINK', prob: 1, probByClass: { R: 1 } }], 'S1', 0.2)).toThrow(/вручную/);
    expect(() => withRework([{ to: 'SINK', prob: 1, probByTag: { x: 1 } }], 'S1', 0.2)).toThrow(/вручную/);
    expect(() => withRework([{ to: 'SINK', prob: 1, classes: ['R'] }], 'S1', 0.2)).toThrow(/вручную/);
    expect(() => withRework([{ to: 'SINK', prob: 1, when: { period: 24, windows: [[9, 18]] } as never }], 'S1', 0.2)).toThrow(/вручную/);
  });
  it('сообщение — без ложного «100%» при 99,5%', async () => {
    const { pctText } = await import('./rework.js');
    expect(pctText(0.995)).toBe('99,5%');
    expect(pctText(0.2)).toBe('20%');
  });
});

describe('повторное ревью: проценты у краёв', () => {
  it('0,05% и остаток 99,95% — не «0,1%» и не «100%»', async () => {
    const { pctText } = await import('./rework.js');
    expect(pctText(0.0005)).toBe('0,05%');
    expect(pctText(1 - 0.0005)).toBe('99,95%');
    expect(pctText(0.25)).toBe('25%');
  });
});

describe('CDP 07.11: второй возврат не ужимает первый', () => {
  it('прежний возврат 15% остаётся 15%; остаток делят выходы вперёд', () => {
    const out = withRework([{ to: 'SINK', prob: 0.85 }, { to: 'S1', prob: 0.15 }], 'S2', 0.005, new Set(['S1']));
    expect(out.find((e) => e.to === 'S1')!.prob).toBe(0.15);
    expect(out.find((e) => e.to === 'S2')!.prob).toBe(0.005);
    expect(out.find((e) => e.to === 'SINK')!.prob).toBeCloseTo(0.845, 12);
  });
  it('вместе с прежними возвратами 100% и больше — громкая ошибка', () => {
    expect(() => withRework([{ to: 'SINK', prob: 0.4 }, { to: 'S1', prob: 0.6 }], 'S2', 0.5, new Set(['S1']))).toThrow(/100% и больше/);
  });
  it('стор: прежний возврат шага сохраняется при добавлении второго', async () => {
    const { useSandboxStore } = await import('../sandbox-store.js');
    const s = useSandboxStore.getState();
    s.reset(); s.addStation('S1'); s.addStation('S2');
    const last = useSandboxStore.getState().net.stations.at(-1)!.id;
    useSandboxStore.getState().addRework(last, 'S1', 0.15);
    useSandboxStore.getState().addRework(last, 'S2', 0.05);
    const st = useSandboxStore.getState().net.stations.find((x) => x.id === last)!;
    expect(st.out.find((e) => e.to === 'S1')!.prob).toBe(0.15);
    expect(st.out.reduce((a, e) => a + e.prob, 0)).toBeCloseTo(1, 12);
  });
});

describe('ревью 07.11: повтор на выходе вперёд — не «прежний возврат»', () => {
  it('единственный выход с повтором — возврат добавляется (раньше ложное «вечная петля»)', () => {
    const out = withRework([{ to: 'API', prob: 1, retry: { maxAttempts: 3 } }], 'S1', 0.1);
    expect(out.find((e) => e.to === 'API')!.prob).toBeCloseTo(0.9, 12);
    expect(out.find((e) => e.to === 'API')!.retry).toEqual({ maxAttempts: 3 });
  });
  it('выходы вперёд с повтором и без делят остаток в прежней пропорции', () => {
    const out = withRework([{ to: 'B', prob: 0.5, retry: { maxAttempts: 2 } }, { to: 'C', prob: 0.5 }], 'S1', 0.2);
    expect(out.find((e) => e.to === 'B')!.prob).toBeCloseTo(0.4, 12);
    expect(out.find((e) => e.to === 'C')!.prob).toBeCloseTo(0.4, 12);
  });
});

describe('циклы, шаг 3: повтор попытки словами', () => {
  it('самопетля-повтор: доля неудачи p, N повторов, пауза; выходы вперёд делят остаток', () => {
    const out = withRetryLoop([{ to: 'SINK', prob: 1 }], 'S2', 0.3, 3, 1);
    expect(out).toEqual([{ to: 'SINK', prob: 0.7 }, { to: 'S2', prob: 0.3, retry: { maxAttempts: 3, backoff: { kind: 'const', delay: 1 } } }]);
  });
  it('повтор уже есть — меняется он, нового ребра нет; пауза 0 — без паузы', () => {
    const out = withRetryLoop([{ to: 'SINK', prob: 0.7 }, { to: 'S2', prob: 0.3, retry: { maxAttempts: 3 } }], 'S2', 0.1, 5, 0);
    expect(out).toHaveLength(2);
    expect(out[1]).toEqual({ to: 'S2', prob: 0.1, retry: { maxAttempts: 5 } });
    expect(out[0]!.prob).toBeCloseTo(0.9, 12);
  });
  it('прежний возврат на себя (без повтора) не ужимается', () => {
    const out = withRetryLoop([{ to: 'SINK', prob: 0.8 }, { to: 'S2', prob: 0.2 }], 'S2', 0.1, 2, 1, new Set(['S2']));
    expect(out.find((e) => e.to === 'S2' && !e.retry)!.prob).toBe(0.2);
    expect(out.find((e) => e.to === 'SINK')!.prob).toBeCloseTo(0.7, 12);
  });
  it('число повторов — целое 1…20, пауза ≥ 0 — иначе громкая ошибка', () => {
    expect(() => withRetryLoop([{ to: 'SINK', prob: 1 }], 'S2', 0.3, 0, 1)).toThrow(/от 1 до 20/);
    expect(() => withRetryLoop([{ to: 'SINK', prob: 1 }], 'S2', 0.3, 2.5, 1)).toThrow(/от 1 до 20/);
    expect(() => withRetryLoop([{ to: 'SINK', prob: 1 }], 'S2', 0.3, 3, -1)).toThrow(/0 или больше/);
  });
  it('словами: всего попыток на одну больше (maxAttempts — число ПОВТОРОВ в ядре); склонение', () => {
    const e = { to: 'S2', prob: 0.3, retry: { maxAttempts: 3, backoff: { kind: 'const' as const, delay: 1 } } };
    expect(retryText(e, 'S2', 'ч', (x) => x)).toBe('не получилось 30% → повтор через 1 ч, до 3 раз (всего 4 попытки), потом — потерян');
    expect(attemptsText(2)).toBe('2 попытки');
    expect(attemptsText(5)).toBe('5 попыток');
    expect(attemptsText(21)).toBe('21 попытка');
    expect(timesWord(1)).toBe('раза');
    expect(timesWord(3)).toBe('раз');
    expect(timesWord(11)).toBe('раз');
    expect(timesWord(21)).toBe('раза');
  });
  it('повтор на выходе вперёд — своими словами', () => {
    const e = { to: 'API', prob: 1, retry: { maxAttempts: 4, backoff: { kind: 'expo' as const, base: 1, factor: 2, cap: 16 } } };
    // ядро: первая доставка в другой узел без паузы, повторы ждут base·factor, base·factor² (ревью шага 3, Д2)
    expect(retryText(e, 'GATE', 'мин', (x) => x)).toBe('→ API: не принят — повтор через 2, 4, … мин (не дольше 16), всего до 4 попыток доставки, потом — потерян');
  });
  it('стор: задать и снять повтор — доля возвращается выходам вперёд', async () => {
    const { useSandboxStore } = await import('../sandbox-store.js');
    const s = useSandboxStore.getState();
    s.reset();
    useSandboxStore.getState().setRetryLoop('S1', 0.3, 3, 1);
    let st = useSandboxStore.getState().net.stations[0]!;
    expect(st.out.find((e) => e.to === 'S1')!.retry!.maxAttempts).toBe(3);
    expect(useSandboxStore.getState().message).toContain('всего 4 попытки');
    useSandboxStore.getState().removeRetryLoop('S1');
    st = useSandboxStore.getState().net.stations[0]!;
    expect(st.out.some((e) => e.retry !== undefined)).toBe(false);
    expect(st.out.reduce((a, e) => a + e.prob, 0)).toBeCloseTo(1, 12);
  });
});

describe('повтор словами × движок: «всего N + 1 попыток» — правда', () => {
  it('доля потерянных ≈ p^(N+1) (замер 07.11: N=2 → 0,0271 при 0,0270; N=3 → 0,0077 при 0,0081)', async () => {
    const { simulate } = await import('@ops/core');
    const { toNetworkCfg, SANDBOX_SINK } = await import('./sandbox.js');
    for (const m of [2, 3]) {
      const net = { source: { lambda: 0.3, cv: 1 }, stations: [{ id: 'S1', serviceMean: 1, serviceCv: 1, servers: 2, out: withRetryLoop([{ to: SANDBOX_SINK, prob: 1 }], 'S1', 0.3, m, 1) }] };
      let dlq = 0; let arr = 0;
      for (let r = 0; r < 6; r++) {
        const res = simulate(toNetworkCfg(net), { seed: 7, replication: r, warmup: 200, horizon: 30200 });
        dlq += res.dlqCount ?? 0; arr += res.arrivals;
      }
      const expected = Math.pow(0.3, m + 1);
      // если бы попыток было N (а не N + 1), доля была бы 0,3^N — в 3,3 раза больше
      expect(Math.abs(dlq / arr - expected) / expected, `N=${m}`).toBeLessThan(0.2);
    }
  });
});

describe('ревью шага 3', () => {
  it('Д1: «Изменить» с pause = null сохраняет растущую паузу и джиттер', () => {
    const expo = { kind: 'expo' as const, base: 1, factor: 3, jitter: 'full' as const };
    const out = withRetryLoop([{ to: 'SINK', prob: 0.7 }, { to: 'S1', prob: 0.3, retry: { maxAttempts: 3, backoff: expo } }], 'S1', 0.25, 3, null);
    expect(out.find((e) => e.to === 'S1')!.retry).toEqual({ maxAttempts: 3, backoff: expo });
  });
  it('самопетля expo — паузы с первого прохода; factor по умолчанию 2 (как в ядре); джиттер назван', () => {
    const e = { to: 'S1', prob: 0.3, retry: { maxAttempts: 2, backoff: { kind: 'expo' as const, base: 1, jitter: 'full' as const } } };
    expect(retryText(e, 'S1', 'ч', (x) => x)).toBe('не получилось 30% → повтор через (случайно, до) 1, 2, … ч, до 2 раз (всего 3 попытки), потом — потерян');
  });
  it('границы: 21 повтор и пауза ∞ — ошибка; склонение 11–14 и 21 попытка', () => {
    expect(() => withRetryLoop([{ to: 'SINK', prob: 1 }], 'S1', 0.3, 21, 1)).toThrow(/от 1 до 20/);
    expect(() => withRetryLoop([{ to: 'SINK', prob: 1 }], 'S1', 0.3, 3, Infinity)).toThrow(/0 или больше/);
    expect(attemptsText(11)).toBe('11 попыток');
    expect(attemptsText(12)).toBe('12 попыток');
    expect(attemptsText(14)).toBe('14 попыток');
    expect(attemptsText(22)).toBe('22 попытки');
  });
  it('снять повтор при наличии возврата: возврат не трогается, доля уходит выходам вперёд', async () => {
    const { useSandboxStore } = await import('../sandbox-store.js');
    useSandboxStore.getState().reset();
    useSandboxStore.getState().addRework('S1', 'S1', 0.2);
    useSandboxStore.getState().setRetryLoop('S1', 0.1, 2, 1);
    useSandboxStore.getState().removeRetryLoop('S1');
    const st = useSandboxStore.getState().net.stations[0]!;
    expect(st.out.find((e) => e.to === 'S1' && !e.retry)!.prob).toBe(0.2);
    expect(st.out.find((e) => e.to !== 'S1')!.prob).toBeCloseTo(0.8, 12);
  });
  it('вид: растущая пауза — без поля и с пояснением; места в очереди ограничены — предупреждение', async () => {
    const React = await import('react');
    const { renderToStaticMarkup } = await import('react-dom/server');
    const { RetryEditorView } = await import('../components/designer/mechanisms-ui.js');
    const h = renderToStaticMarkup(React.createElement(RetryEditorView, {
      station: { id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, out: [], inputCap: 2 }, unit: 'ч', lines: [],
      current: { p: 0.3, repeats: 3, pause: null }, onSet: () => {}, onRemove: () => {},
    }));
    expect(h).toContain('data-grow=""');
    expect(h).not.toContain('aria-label="пауза повтора"');
    expect(h).toContain('data-cap-note=""');
  });
});

describe('повторное ревью шага 3', () => {
  it('форма: растущая пауза → pause null (не «1» из пустого поля); обычная — число; пустая — ошибка', () => {
    expect(readRetryForm({ share: '25%', repeats: '3', pause: '1', grow: true })).toEqual({ p: 0.25, repeats: 3, pause: null });
    expect(readRetryForm({ share: '30', repeats: '2', pause: '1,5', grow: false })).toEqual({ p: 0.3, repeats: 2, pause: 1.5 });
    expect(() => readRetryForm({ share: '30', repeats: '2', pause: ' ', grow: false })).toThrow(/пауза — число/);
  });
  it('выход вперёд: 1 попытка — «без повторов»; 21 — «до 21 попытки»; потолок паузы соблюдён', () => {
    const one = { to: 'API', prob: 1, retry: { maxAttempts: 1, backoff: { kind: 'const' as const, delay: 1 } } };
    expect(retryText(one, 'G', 'ч', (x) => x)).toBe('→ API: не принят — без повторов, сразу потерян');
    const many = { to: 'API', prob: 1, retry: { maxAttempts: 21, backoff: { kind: 'expo' as const, base: 1, factor: 2, cap: 3 } } };
    expect(retryText(many, 'G', 'ч', (x) => x)).toBe('→ API: не принят — повтор через 2, 3, … ч (не дольше 3), всего до 21 попытки доставки, потом — потерян');
  });
});
