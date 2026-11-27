import { describe, it, expect } from 'vitest';
import { buildScenarios, shiftNum, spreadDisclaimer } from './uncertainty.js';
import { SANDBOX_SINK, type SandboxNet, type SandboxProvenance } from './sandbox.js';

const est = (value: number, lo: number, hi: number, n = 120) => ({ value, ci: { lo, hi }, n });
const rate = (value: number, lo: number, hi: number, n = 120) => ({ ...est(value, lo, hi, n), window: 100, windowGiven: false });

function netWith(prov?: Partial<SandboxProvenance>): SandboxNet {
  const net: SandboxNet = {
    source: { lambda: 2.4, cv: 1, route: 'S1' },
    stations: [{ id: 'S1', serviceMean: 1, serviceCv: 1.2, servers: 3, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
  };
  if (!prov) return net;
  return {
    ...net,
    provenance: {
      kind: 'log-import',
      records: 240,
      window: { from: 0, to: 100 },
      stations: [
        {
          id: 'S1',
          logNode: 'S1',
          records: 240,
          lambda: rate(2.4, 2.1, 2.75),
          serviceMean: est(1, 0.9, 1.1),
          serviceCv: est(1.2, 1.0, 1.45),
          arrivalCv: est(1, 0.88, 1.15),
        },
      ],
      assumptions: [],
      diagnoses: [],
      ...prov,
    },
  };
}

describe('Ф41: сценарии неопределённости', () => {
  it('сеть без провенанса → «неизвестно», а НЕ нулевая неопределённость', () => {
    const set = buildScenarios(netWith());
    expect(set.hasProvenance).toBe(false);
    expect(set.scenarios).toHaveLength(1);
    expect(set.scenarios[0]!.id).toBe('base');
    // silence here would be a lie: the absence of an interval would read as precision
    expect(set.notes.length).toBeGreaterThan(0);
    expect(set.notes.join(' ')).toMatch(/НЕИЗВЕСТНА/);
    expect(spreadDisclaimer(set)).toMatch(/не построен/);
  });

  it('полный провенанс даёт 8 сценариев, включая пессимистичный угол', () => {
    const set = buildScenarios(netWith({}));
    expect(set.hasProvenance).toBe(true);
    const ids = set.scenarios.map((s) => s.id);
    expect(ids).toEqual([
      'base', 'lambda-lo', 'lambda-hi', 'tau-lo', 'tau-hi', 'cv-lo', 'cv-hi', 'worst-corner',
    ]);
    const hi = set.scenarios.find((s) => s.id === 'lambda-hi')!;
    expect(hi.net.source.lambda).toBeCloseTo(2.75, 12);
    const tauLo = set.scenarios.find((s) => s.id === 'tau-lo')!;
    expect(tauLo.net.stations[0]!.serviceMean).toBeCloseTo(0.9, 12);
    // the corner moves everything at once and is labelled as a corner, not as "the 95% worst case"
    const corner = set.scenarios.find((s) => s.id === 'worst-corner')!;
    expect(corner.net.source.lambda).toBeCloseTo(2.75, 12);
    expect(corner.net.stations[0]!.serviceMean).toBeCloseTo(1.1, 12);
    expect(corner.net.stations[0]!.serviceCv).toBeCloseTo(1.45, 12);
    expect(corner.label).toMatch(/НИЖЕ 95%/);
  });

  it('исходная сеть НЕ мутируется сценариями', () => {
    const net = netWith({});
    buildScenarios(net);
    expect(net.source.lambda).toBe(2.4);
    expect(net.stations[0]!.serviceMean).toBe(1);
    expect(net.stations[0]!.serviceCv).toBe(1.2);
  });

  it('слово «вероятность» в подписи не употребляется — это диапазон сценариев', () => {
    const text = spreadDisclaimer(buildScenarios(netWith({})));
    expect(text).toMatch(/НЕ доверительный интервал/);
    expect(text).toMatch(/репликациями этот разброс не лечится/i);
  });

  it('РУЧНАЯ ПРАВКА τ отрезает его интервал — иначе сценарий двигал бы число, которого в сети нет', () => {
    const net = netWith({});
    // the user corrected the service time by hand: the measurement said 1.0, the network has 3.0
    const edited: SandboxNet = {
      ...net,
      stations: [{ ...net.stations[0]!, serviceMean: 3 }],
    };
    const set = buildScenarios(edited);
    expect(set.scenarios.map((s) => s.id)).not.toContain('tau-hi');
    expect(set.notes.join(' ')).toMatch(/τ правлено вручную у 1/);
    // and untouched parameters keep working
    expect(set.scenarios.map((s) => s.id)).toContain('lambda-hi');
  });

  it('РУЧНАЯ ПРАВКА λ отрезает сценарии по λ и называет оба числа', () => {
    const net = netWith({});
    const edited: SandboxNet = { ...net, source: { ...net.source, lambda: 9 } };
    const set = buildScenarios(edited);
    expect(set.scenarios.map((s) => s.id)).not.toContain('lambda-hi');
    expect(set.notes.join(' ')).toMatch(/λ правлена вручную \(в сети 9, в замере 2\.4000\)/);
  });

  it('округление sig4 правкой НЕ считается (иначе сценарии умирали бы всегда)', () => {
    const net = netWith({});
    // exactly what netFromEstimates does: 4 significant digits
    const rounded: SandboxNet = { ...net, source: { ...net.source, lambda: 2.4001 } };
    const set = buildScenarios(rounded);
    expect(set.scenarios.map((s) => s.id)).toContain('lambda-hi');
  });

  it('вырожденный интервал (lo==hi) сценариев не даёт и говорит об этом', () => {
    const net = netWith({
      stations: [{ id: 'S1', logNode: 'S1', records: 5, lambda: rate(2.4, 2.4, 2.4, 5), serviceMean: est(1, 1, 1, 5) }],
    });
    const set = buildScenarios(net);
    expect(set.scenarios).toHaveLength(1);
    expect(set.notes.join(' ')).toMatch(/вырожден|Ни один параметр/);
  });

  it('угол не строится, когда двигается только один параметр (он был бы дублем)', () => {
    const net = netWith({
      stations: [{ id: 'S1', logNode: 'S1', records: 240, lambda: rate(2.4, 2.1, 2.75) }],
    });
    const set = buildScenarios(net);
    expect(set.scenarios.map((s) => s.id)).toEqual(['base', 'lambda-lo', 'lambda-hi']);
  });
});

describe('Ф41 · ревью M-10/M-11/M-12: подписи не обещают больше, чем считается', () => {
  const prov = (stations: SandboxProvenance['stations']): SandboxProvenance => ({
    kind: 'log-import', records: 300, window: { from: 0, to: 100 }, stations, assumptions: [], diagnoses: [],
  });

  it('M-10: сдвиг τ у НЕСКОЛЬКИХ узлов помечен как совместный, а не одно-параметрический', () => {
    const net: SandboxNet = {
      source: { lambda: 2, cv: 1, route: 'A' },
      stations: [
        { id: 'A', serviceMean: 1, serviceCv: 1, servers: 2, out: [{ to: 'B', prob: 1 }] },
        { id: 'B', serviceMean: 1, serviceCv: 1, servers: 2, out: [{ to: SANDBOX_SINK, prob: 1 }] },
      ],
      provenance: prov([
        { id: 'A', logNode: 'A', records: 150, lambda: rate(2, 1.7, 2.4), serviceMean: est(1, 0.8, 1.3) },
        { id: 'B', logNode: 'B', records: 150, serviceMean: est(1, 0.8, 1.3) },
      ]),
    };
    const set = buildScenarios(net);
    const tauHi = set.scenarios.find((s) => s.id === 'tau-hi')!;
    // BOTH nodes are shifted — so this is a two-dimensional corner, and it is labelled so
    expect(tauHi.net.stations.map((s) => s.serviceMean)).toEqual([1.3, 1.3]);
    expect(tauHi.label).toMatch(/сдвинуты 2 узла\(ов\) СРАЗУ/);
    expect(tauHi.label).toMatch(/совместная уверенность ниже 95%/);
    expect(spreadDisclaimer(set)).toMatch(/τ и cv сдвигаются у всех сразу/);
  });

  it('M-10: у ОДНОГО узла пометки нет — там сценарий действительно одно-параметрический', () => {
    const set = buildScenarios(netWith({}));
    expect(set.scenarios.find((s) => s.id === 'tau-hi')!.label).not.toMatch(/СРАЗУ/);
  });

  it('M-11: непригодная нижняя граница λ не превращается в сценарий-дубль базы', () => {
    const net = netWith({
      stations: [{ id: 'S1', logNode: 'S1', records: 240, lambda: rate(2.4, -0.5, 5), serviceMean: est(1, 0.9, 1.1) }],
    });
    const set = buildScenarios(net);
    const ids = set.scenarios.map((s) => s.id);
    expect(ids).not.toContain('lambda-lo'); // there used to be a duplicate "λ 2.4 → 2.4"
    expect(ids).toContain('lambda-hi');
    expect(set.notes.join(' ')).toMatch(/НЕ строится/);
  });

  it('M-12: при единственном сценарии подпись не обещает диапазон', () => {
    const net = netWith({
      stations: [{ id: 'S1', logNode: 'S1', records: 5, lambda: rate(2.4, 2.4, 2.4, 5) }],
    });
    const set = buildScenarios(net);
    expect(set.scenarios).toHaveLength(1);
    expect(spreadDisclaimer(set)).toMatch(/НЕ построен/);
    expect(spreadDisclaimer(set)).not.toMatch(/Диапазон по 1 сценариям/);
  });
  it('Б-422: подписи сдвигов — без хвоста нулей («λ 2.4 → 3.4», а не «→ 3.4000»), округление прежнее', () => {
    const net = netWith({
      stations: [{
        id: 'S1', logNode: 'S1', records: 240, lambda: rate(2.4, 2.1, 3.4),
        serviceMean: est(1, 0.9, 1.5), serviceCv: est(1.2, 1.0, 1.5), arrivalCv: est(1, 0.88, 1.15),
      }],
    });
    const set = buildScenarios(net);
    const sh = (id: string) => set.scenarios.find((s) => s.id === id)!.shifts;
    expect(sh('lambda-lo')).toEqual(['λ 2.4 → 2.1']);
    expect(sh('lambda-hi')).toEqual(['λ 2.4 → 3.4']);
    expect(sh('tau-hi')).toEqual(['τ «S1» → 1.5']);
    expect(sh('cv-hi')).toEqual(['cv «S1» → 1.5', 'cv входа → 1.15']);
    expect(sh('worst-corner')).toEqual(['λ → 3.4', 'τ «S1» → 1.5', 'cv «S1» → 1.5', 'cv входа → 1.15']);
    for (const s of set.scenarios) for (const t of s.shifts) expect(t).not.toMatch(/\.\d*0(?!\d)/);
    // rounding is the same as toFixed: 4 digits (λ, τ) and 3 (cv); only the notation changes
    expect(shiftNum(3.123456, 4)).toBe('3.1235');
    expect(shiftNum(1.23456, 3)).toBe('1.235');
    expect(shiftNum(2, 4)).toBe('2');
  });
});
