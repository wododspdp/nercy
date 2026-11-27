/**
 * Замки на диагноз пиковой загрузки.
 *
 * Главный из них — «режим считается по сети, а не берётся из текста»: именно на
 * этом панель профиля соврала на экране (обещала ×3.7–6.8, живой замер дал
 * ×120.5, потому что дефолтный пик уводил узкое место на ρ≈2).
 */
import { describe, it, expect } from 'vitest';
import { peakLoad, peakHeadroom, profileMean, profilePeak } from './peak-load.js';
import { defaultSandboxNet, type SandboxNet } from './sandbox.js';
import type { RateProfile } from '@ops/core';

/** «Утренний пик» в точности как его строит панель: low=0.5λ, peak=2.5λ. */
function morningPeak(lambda: number): RateProfile {
  return {
    kind: 'piecewise',
    steps: [
      { until: 3000, rate: lambda * 0.5 },
      { until: 5000, rate: lambda * 2.5 },
      { until: 8000, rate: lambda * 0.5 },
    ],
    after: 'repeat',
  };
}

function netWith(lambda: number, serviceMean: number, servers: number): SandboxNet {
  const net = defaultSandboxNet();
  return {
    ...net,
    source: { ...net.source, lambda },
    stations: net.stations.map((s, i) => (i === 0 ? { ...s, serviceMean, servers } : s)),
  };
}

describe('средняя профиля', () => {
  it('у «утреннего пика» равна полю λ — иначе аналитика была бы про другую систему', () => {
    // 3000·0.4 + 2000·2.0 + 3000·0.4 = 1200+4000+1200 = 6400; 6400/8000 = 0.8
    expect(profileMean(morningPeak(0.8))).toBeCloseTo(0.8, 12);
    expect(profilePeak(morningPeak(0.8))).toBeCloseTo(2.0, 12);
  });

  it('у синуса равна середине, а пик — середина плюс амплитуда', () => {
    const p: RateProfile = { kind: 'sinusoid', base: 0.8, amp: 0.64, period: 4000 };
    expect(profileMean(p)).toBeCloseTo(0.8, 12);
    expect(profilePeak(p)).toBeCloseTo(1.44, 12);
  });
});

describe('режим пика', () => {
  it('дефолтный пресет при ρ=0.8 даёт ПЕРЕГРУЗКУ на пике — тот случай, где панель врала', () => {
    // λ=0.8, τ=1, c=1 → ρ_ср = 0.8; пик ×2.5 → ρ_пик = 2.0
    const d = peakLoad(netWith(0.8, 1, 1), morningPeak(0.8));
    expect(d.meanRho).toBeCloseTo(0.8, 9);
    expect(d.peakRho).toBeCloseTo(2.0, 9);
    expect(d.regime).toBe('over');
    expect(d.bottleneck).toBe('S1');
  });

  it('тот же пресет при ρ=0.3 остаётся ВНУТРИ мощности — эффект уходит в хвост', () => {
    const d = peakLoad(netWith(0.3, 1, 1), morningPeak(0.3));
    expect(d.peakRho).toBeCloseTo(0.75, 9);
    expect(d.regime).toBe('within');
  });

  it('граница ρ_пик = 1 относится к перегрузке, а чуть ниже — уже нет', () => {
    // λ=0.4, τ=1, c=1 → ρ_ср=0.4, пик ×2.5 → ровно 1.0
    expect(peakLoad(netWith(0.4, 1, 1), morningPeak(0.4)).regime).toBe('over');
    expect(peakLoad(netWith(0.39, 1, 1), morningPeak(0.39)).regime).toBe('within');
  });

  it('второй прибор ополовинивает ρ пика, но НЕ снимает перегрузку — нужен третий', () => {
    // Ловушка «прибавил прибор — стало нормально»: 2.0/2 = ровно 1.0, а при ρ=1
    // очередь не стабилизируется (растёт как √t), поэтому режим ещё over.
    const one = peakLoad(netWith(0.8, 1, 1), morningPeak(0.8));
    const two = peakLoad(netWith(0.8, 1, 2), morningPeak(0.8));
    expect(two.peakRho).toBeCloseTo(one.peakRho / 2, 9);
    expect(two.peakRho).toBeCloseTo(1.0, 9);
    expect(two.regime).toBe('over');

    const three = peakLoad(netWith(0.8, 1, 3), morningPeak(0.8));
    expect(three.peakRho).toBeCloseTo(2 / 3, 9);
    expect(three.regime).toBe('within');
  });

  it('кратность профиля отделена от загрузки: ×2.5 к средней при любой мощности', () => {
    for (const [tau, c] of [[1, 1], [0.5, 1], [1, 4]] as const) {
      expect(peakLoad(netWith(0.8, tau, c), morningPeak(0.8)).ratio).toBeCloseTo(2.5, 9);
    }
  });
});

describe('замки на дыры, найденные ревью', () => {
  it('узкое место ищется по МАКСИМУМУ, а не берётся первая станция', () => {
    // мутация «вместо максимума брать первую станцию» проходила 9/9: все тесты
    // работали с сетью из ОДНОЙ станции, где «первая» и «худшая» совпадают
    const net = defaultSandboxNet();
    const three: SandboxNet = {
      ...net,
      source: { ...net.source, lambda: 0.2, route: 'A' },
      stations: [
        { id: 'A', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'B', prob: 1 }] },
        { id: 'B', serviceMean: 4, serviceCv: 1, servers: 1, out: [{ to: 'C', prob: 1 }] }, // худшая
        { id: 'C', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'SINK', prob: 1 }] },
      ],
    };
    const d = peakLoad(three, morningPeak(0.2));
    expect(d.bottleneck).toBe('B');
    expect(d.meanRho).toBeCloseTo(0.8, 9);   // 0.2 · 4 / 1
    expect(d.peakRho).toBeCloseTo(2.0, 9);   // ×2.5 пика
    expect(d.regime).toBe('over');
    expect(peakHeadroom(three)).toBeCloseTo(1.25, 9);
  });

  it('пик синусоиды по МОДУЛЮ амплитуды: знак не уменьшает пик', () => {
    // мутация «Math.abs(p.amp) → p.amp» проходила 9/9
    const neg: RateProfile = { kind: 'sinusoid', base: 0.8, amp: -0.64, period: 4000 };
    const pos: RateProfile = { kind: 'sinusoid', base: 0.8, amp: 0.64, period: 4000 };
    expect(profilePeak(neg)).toBeCloseTo(1.44, 12);
    expect(profilePeak(neg)).toBeCloseTo(profilePeak(pos), 12);
    // и «пик ниже средней» физически невозможен — это был симптом на экране
    expect(profilePeak(neg)).toBeGreaterThanOrEqual(profileMean(neg));
  });
});

describe('запас по пику', () => {
  it('говорит, во сколько раз можно поднять поток до ρ=1', () => {
    expect(peakHeadroom(netWith(0.8, 1, 1))).toBeCloseTo(1.25, 9);
    expect(peakHeadroom(netWith(0.8, 1, 2))).toBeCloseTo(2.5, 9);
    expect(peakHeadroom(netWith(0.2, 1, 1))).toBeCloseTo(5, 9);
  });

  it('согласован с режимом: пик выше запаса ⇔ перегрузка', () => {
    const net = netWith(0.8, 1, 1);
    const head = peakHeadroom(net); // 1.25
    const d = peakLoad(net, morningPeak(0.8));
    expect(d.ratio > head).toBe(true);
    expect(d.regime).toBe('over');
  });
});
