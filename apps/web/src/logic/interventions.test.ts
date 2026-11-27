import { describe, it, expect } from 'vitest';
import {
  applyIntervention, candidateInterventions, focusFromTimeline, InterventionError,
  MAX_SERVERS, type Intervention,
} from './interventions.js';
import { SANDBOX_SINK, type SandboxNet } from './sandbox.js';
import type { HeatFrame } from './heatmap.js';

const net: SandboxNet = {
  source: { lambda: 2.4, cv: 1 },
  stations: [
    { id: 'A', serviceMean: 1, serviceCv: 1.2, servers: 3, inputCap: 4, out: [{ to: 'B', prob: 1 }] },
    { id: 'B', serviceMean: 0.5, serviceCv: 0, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] },
  ],
};

const iv = (o: Partial<Intervention> & Pick<Intervention, 'kind'>): Intervention => ({
  id: `${o.kind}:${o.stationId ?? '-'}`,
  amount: 1,
  label: 'тест',
  ...o,
});

describe('Ф41: применение интервенций', () => {
  it('каждый рычаг меняет ровно своё поле и не трогает остальные', () => {
    const plus = applyIntervention(net, iv({ kind: 'add-server', stationId: 'A' }));
    expect(plus.stations[0]!.servers).toBe(4);
    expect(plus.stations[0]!.serviceMean).toBe(1);
    expect(plus.stations[1]!.servers).toBe(1);

    const faster = applyIntervention(net, iv({ kind: 'faster', stationId: 'A', amount: 0.2 }));
    expect(faster.stations[0]!.serviceMean).toBeCloseTo(0.8, 12);
    expect(faster.stations[0]!.servers).toBe(3);

    const calmer = applyIntervention(net, iv({ kind: 'less-variable', stationId: 'A', amount: 0.3 }));
    expect(calmer.stations[0]!.serviceCv).toBeCloseTo(0.9, 12);

    const buf = applyIntervention(net, iv({ kind: 'buffer', stationId: 'A', amount: 5 }));
    expect(buf.stations[0]!.inputCap).toBe(9);

    const shed = applyIntervention(net, iv({ kind: 'shed-demand', amount: 0.2 }));
    expect(shed.source.lambda).toBeCloseTo(1.92, 12);
    expect(shed.stations[0]!.servers).toBe(3);
  });

  it('исходная сеть НЕ мутируется (иначе перебор вариантов накапливал бы правки)', () => {
    applyIntervention(net, iv({ kind: 'add-server', stationId: 'A' }));
    applyIntervention(net, iv({ kind: 'faster', stationId: 'A', amount: 0.5 }));
    expect(net.stations[0]!.servers).toBe(3);
    expect(net.stations[0]!.serviceMean).toBe(1);
  });

  it('cv не уходит в минус, приборы не уходят выше потолка', () => {
    const calm = applyIntervention(net, iv({ kind: 'less-variable', stationId: 'B', amount: 5 }));
    expect(calm.stations[1]!.serviceCv).toBe(0);
    const many: SandboxNet = { ...net, stations: [{ ...net.stations[0]!, servers: MAX_SERVERS }, net.stations[1]!] };
    expect(applyIntervention(many, iv({ kind: 'add-server', stationId: 'A' })).stations[0]!.servers).toBe(MAX_SERVERS);
  });

  it('физически невозможное отбивается ошибкой, а не молчаливой правкой', () => {
    expect(() => applyIntervention(net, iv({ kind: 'remove-server', stationId: 'B' }))).toThrow(InterventionError);
    expect(() => applyIntervention(net, iv({ kind: 'buffer', stationId: 'B', amount: 5 }))).toThrow(/буфер не ограничен/);
    expect(() => applyIntervention(net, iv({ kind: 'add-server', stationId: 'НЕТ' }))).toThrow(/нет в сети/);
    expect(() => applyIntervention(net, iv({ kind: 'add-server' }))).toThrow(/требует узла/);
  });

  it('пауза перед повтором добавляется только там, где повторы есть и они БЕЗ паузы', () => {
    const retryNet: SandboxNet = {
      ...net,
      stations: [
        { ...net.stations[0]!, out: [{ to: 'B', prob: 1, retry: { maxAttempts: 3 } }] },
        net.stations[1]!,
      ],
    };
    const withPause = applyIntervention(retryNet, iv({ kind: 'retry-backoff', stationId: 'A', amount: 0 }));
    const backoff = withPause.stations[0]!.out[0]!.retry!.backoff!;
    expect(backoff.kind).toBe('expo');
    expect(backoff).toMatchObject({ jitter: 'full' });
    // a repeated attempt spoils nothing: the pause is already set
    const again = applyIntervention(withPause, iv({ kind: 'retry-backoff', stationId: 'A', amount: 0 }));
    expect(again.stations[0]!.out[0]!.retry!.backoff).toEqual(backoff);
  });
});

describe('Ф41: генерация кандидатов', () => {
  it('не предлагает того, что физически неприменимо', () => {
    const ids = candidateInterventions(net).map((c) => c.id);
    expect(ids).toContain('add-server:A');
    expect(ids).toContain('remove-server:A'); // c=3, one can be removed
    expect(ids).not.toContain('remove-server:B'); // c=1, nothing to remove
    expect(ids).toContain('buffer:A'); // the buffer is finite
    expect(ids).not.toContain('buffer:B'); // the buffer is ∞ — nothing to extend
    expect(ids).toContain('less-variable:A'); // cv=1.2
    expect(ids).not.toContain('less-variable:B'); // cv=0, nothing to reduce
    expect(ids).not.toContain('retry-backoff:A'); // no retries
    expect(ids).toContain('shed-demand');
  });

  it('каждый кандидат ПРИМЕНИМ — список рекомендаций не содержит нерабочих', () => {
    for (const c of candidateInterventions(net)) {
      expect(() => applyIntervention(net, c)).not.toThrow();
    }
  });

  it('метка называет «из» и «в» — вердикт без чисел нечем оспорить', () => {
    const add = candidateInterventions(net).find((c) => c.id === 'add-server:A')!;
    expect(add.label).toMatch(/3→4/);
    const fast = candidateInterventions(net).find((c) => c.id === 'faster:A')!;
    expect(fast.label).toMatch(/1\.00→0\.80/);
  });

  it('фокус ограничивает узлы, потолок ограничивает число вариантов', () => {
    const onlyB = candidateInterventions(net, { focus: ['B'] });
    expect(onlyB.every((c) => c.stationId === undefined || c.stationId === 'B')).toBe(true);
    expect(candidateInterventions(net, { max: 3 })).toHaveLength(3);
  });

  it('разовая цена не задана по умолчанию: пустое поле = «неизвестно», не «бесплатно»', () => {
    expect(candidateInterventions(net).every((c) => c.capex === undefined)).toBe(true);
    const priced = candidateInterventions(net, { capex: { 'add-server': 5000 } });
    expect(priced.find((c) => c.kind === 'add-server')!.capex).toBe(5000);
    expect(priced.find((c) => c.kind === 'faster')!.capex).toBeUndefined();
  });
});

describe('Ф41: кандидаты берутся из СЛЕДА затора, а не из средней загрузки', () => {
  const frame = (t: number, q: Record<string, number>): HeatFrame => ({
    t,
    dt: 1,
    nodes: Object.entries(q).map(([id, qLen]) => ({
      id, rho: 0.5, utilization: 0.5, blocked: 0, qLen, busy: 0.5, arrivals: 1, departures: 1,
    })),
  });

  it('узел, лидировавший заметную долю времени, попадает в фокус — даже если он не «главный»', () => {
    // A holds the jam for 6 frames, B for 4: the bottleneck MOVED, and B is a candidate too
    const timeline = [
      ...[0, 1, 2, 3, 4, 5].map((t) => frame(t, { A: 5, B: 1 })),
      ...[6, 7, 8, 9].map((t) => frame(t, { A: 1, B: 7 })),
    ];
    expect(focusFromTimeline(timeline)).toEqual(['A', 'B']);
  });

  it('редкий всплеск ниже порога в фокус не берётся', () => {
    const timeline = [
      ...Array.from({ length: 19 }, (_, t) => frame(t, { A: 5, B: 1 })),
      frame(19, { A: 1, B: 7 }),
    ];
    expect(focusFromTimeline(timeline)).toEqual(['A']);
  });

  it('пустая запись и запись без очередей фокуса не дают (кандидаты возьмутся из всей сети)', () => {
    expect(focusFromTimeline([])).toEqual([]);
    expect(focusFromTimeline([frame(0, { A: 0, B: 0 })])).toEqual([]);
  });
});
