/**
 * An end-to-end run of the private reference case: the main conclusion of the case — "they wait not because people are busy but because nobody is
 * on shift" — must be stated in words in the summary. Locks: the cause shares are weighted by queue area; the "more than half" threshold;
 * without a measurement of causes there is no line; on a real scene with a gap in shifts — "nobody is on shift".
 */
import { describe, it, expect } from 'vitest';
import { whyWait } from './system-headline.js';

const st = (lq: number, c: { offShift: number; busy: number; blocked?: number; other?: number }) =>
  ({ id: 'x', rho: 0.5, wq: 1, lq, waitCause: { blocked: 0, other: 0, ...c } });

describe('🔴 «Почему ждут»', () => {
  it('больше половины — нет в смене: красным и подсказкой про смены', () => {
    const l = whyWait([st(9, { offShift: 1, busy: 0 }), st(1, { offShift: 0, busy: 1 })])!;
    expect(l.value).toBe('никого нет в смене — 90% всего ожидания');
    expect(l.zone).toBe('red');
    expect(l.note).toContain('людей хватает, но не в те часы');
  });
  it('вес — площадь очереди, а не число шагов: один длинный «заняты» перевешивает три коротких «нет в смене»', () => {
    const l = whyWait([st(0.1, { offShift: 1, busy: 0 }), st(0.1, { offShift: 1, busy: 0 }), st(0.1, { offShift: 1, busy: 0 }), st(5, { offShift: 0, busy: 1 })])!;
    expect(l.value).toBe('все заняты — 94% всего ожидания');
    expect(l.zone).toBe('warn');
  });
  it('блокировка большей частью — названа; смесь — доли словами', () => {
    expect(whyWait([st(1, { offShift: 0.1, busy: 0.2, blocked: 0.7 })])!.value).toBe('готовое некуда отдать — 70% всего ожидания');
    expect(whyWait([st(1, { offShift: 0.4, busy: 0.4, blocked: 0.1, other: 0.1 })])!.value).toBe('нет в смене 40%, заняты 40%, блокировка 10%, прочее 10%');
  });
  it('причины не замерялись или очередей нет — строки нет', () => {
    expect(whyWait([{ id: 'x', rho: 0.5, wq: 1 }])).toBeNull();
    expect(whyWait([st(0, { offShift: 1, busy: 0 })])).toBeNull();
  });
});

describe('🔴 карточка решения называет причину, которую её рычаги не лечат', () => {
  it('нет в смене > половины — оговорка; иначе — нет', async () => {
    const { causeNoteOf } = await import('../sandbox-store.js');
    expect(causeNoteOf([st(9, { offShift: 1, busy: 0 }), st(1, { offShift: 0, busy: 1 })]))
      .toBe('Главная причина ожидания — никого нет в смене — 90% всего ожидания. Рычаги ниже — про мощность и скорость шагов, а не про смены: лекарство по этой причине — смены и присутствие людей (проверяйте вариантами в «⇔ Сравнить»).');
    expect(causeNoteOf([st(1, { offShift: 0, busy: 1 })])).toBeUndefined();
    expect(causeNoteOf([{ id: 'x', rho: 0.5, wq: 1 }])).toBeUndefined();
  });
  it('оговорка — первой в карточке и в её Markdown до вердикта', async () => {
    const { buildDecision, renderDecisionMarkdown } = await import('./decision.js');
    const { candidateInterventions } = await import('./interventions.js');
    const { buildScenarios } = await import('./uncertainty.js');
    const { DEFAULT_ECONOMICS } = await import('./economics.js');
    const { replicate } = await import('@ops/core');
    const { toNetworkCfg, SANDBOX_SINK } = await import('./sandbox.js');
    const net = { source: { lambda: 0.6, cv: 1, route: 'S1' }, stations: [{ id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] }] };
    const R = { seed: 7, R: 2, warmup: 50, horizon: 400 };
    const a = await buildDecision({
      net, spec: DEFAULT_ECONOMICS, candidates: candidateInterventions(net as never).slice(0, 2), scenarios: buildScenarios(net as never),
      run: async (x: never) => replicate(toNetworkCfg(x), R), meta: { seed: 7, replications: 2, warmup: 50, horizon: 400, source: 'тест' },
      causeNote: 'Главная причина ожидания — никого нет в смене — 90% всего ожидания.',
    } as never);
    expect(a.warnings[0]).toBe('Главная причина ожидания — никого нет в смене — 90% всего ожидания.');
    const md = renderDecisionMarkdown(a);
    expect(md).toContain('никого нет в смене — 90%');
    const b = await buildDecision({
      net, spec: DEFAULT_ECONOMICS, candidates: candidateInterventions(net as never).slice(0, 2), scenarios: buildScenarios(net as never),
      run: async (x: never) => replicate(toNetworkCfg(x), R), meta: { seed: 7, replications: 2, warmup: 50, horizon: 400, source: 'тест' },
    } as never);
    expect(b.warnings.join(' ')).not.toContain('Главная причина ожидания');
  }, 120_000);
});

describe('сравнение вариантов без своих цен открывается на времени, а не на учебных деньгах', () => {
  it('учебные цены → p95; свои → прибыль', async () => {
    const { compareDefaultMetric } = await import('../components/designer/rollout-ui.js');
    const { DEFAULT_ECONOMICS } = await import('./economics.js');
    expect(compareDefaultMetric(DEFAULT_ECONOMICS)).toBe('leadP95');
    const own = Object.fromEntries(Object.entries(DEFAULT_ECONOMICS).map(([k, v]) => [k, v + 1])) as typeof DEFAULT_ECONOMICS;
    expect(compareDefaultMetric(own)).toBe('profit');
    expect(compareDefaultMetric({ ...DEFAULT_ECONOMICS, revenuePerUnit: 99 })).toBe('profit');
  });
});

describe('«Почему ждут» стоит в самой «Сводке»', () => {
  it('systemHeadline ставит строку сразу после «Дольше всего ждут»', async () => {
    const { systemHeadline } = await import('./system-headline.js');
    const r = { perStation: [{ ...st(9, { offShift: 1, busy: 0 }), id: 'A' }], leadDist: { p50: 1, p95: 2 }, throughput: 1, abandonedShare: 0, dlqShare: 0, dropped: 0, scarce: null } as never;
    const keys = systemHeadline(r, { stations: [{ id: 'A' }] }, null).lines.map((l) => l.key);
    expect(keys.indexOf('why-wait')).toBe(keys.indexOf('longest-wait') + 1);
  });
});
