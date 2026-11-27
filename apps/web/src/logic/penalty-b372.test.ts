/**
 * Б-372 (решение владельца 24.11.2026): штраф за срыв обещания платят ТОЛЬКО опоздавшие; потерянная заявка
 * платит потерю (выручка + цена потери), второй раз — нет. Замки:
 *  1. penaltyCost = штраф × опоздавшие (потерянные не входят), считается независимо от кода;
 *  2. на учебных ценах затраты те же, что при прежней формуле (цена потери 45 = 40 + штраф 5);
 *  3. предупреждение о ценах: потеря не включает штраф, обслуживание в хвосте за обещанием — включает.
 */
import { describe, it, expect } from 'vitest';
import { simulate, type RunResult } from '@ops/core';
import { evaluateRunEconomics, specWarnings, DEFAULT_ECONOMICS, type EconomicsSpec } from './economics.js';
import { toNetworkCfg, SANDBOX_SINK, type SandboxNet } from './sandbox.js';

const net: SandboxNet = {
  source: { lambda: 1.6, cv: 1, patienceMean: 3 },
  stations: [{ id: 'S', serviceMean: 0.6, serviceCv: 1, servers: 1, inputCap: 3, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
};
const reps: RunResult[] = [0, 1].map((r) => simulate(toNetworkCfg(net), { seed: 9, replication: r, warmup: 100, horizon: 3100 }));
const SPEC: EconomicsSpec = { ...DEFAULT_ECONOMICS, slaBreachPenalty: 7, sloLeadTime: 2 };

describe('Б-372: штраф за срыв обещания — только опоздавшим', () => {
  it('судья годится: есть и опоздавшие, и потерянные', () => {
    for (const r of reps) {
      expect(r.leadTimes.filter((x) => x > SPEC.sloLeadTime).length).toBeGreaterThan(0);
      expect(r.dropped + (r.abandoned ?? 0)).toBeGreaterThan(0);
    }
  });

  it('penaltyCost = штраф × опоздавшие; потерянные штраф не платят', () => {
    for (const r of reps) {
      const e = evaluateRunEconomics(net, r, SPEC, 100);
      const late = r.leadTimes.filter((x) => x > SPEC.sloLeadTime).length;
      expect(e.penaltyCost).toBe(SPEC.slaBreachPenalty * late);
      expect(e.lossCost).toBe(SPEC.lostPenalty * e.lost);
      // доля нарушивших обещание — диагностика: потерянные в ней остаются
      expect(e.breachShare).toBeCloseTo((late + e.lost) / (r.leadTimes.length + e.lost), 12);
    }
  });

  it('учебные цены: затраты те же, что при прежней формуле (штраф 5 с потерянной + цена потери 40)', () => {
    expect(DEFAULT_ECONOMICS.lostPenalty).toBe(45);
    for (const r of reps) {
      const e = evaluateRunEconomics(net, r, DEFAULT_ECONOMICS, 100);
      const late = r.leadTimes.filter((x) => x > DEFAULT_ECONOMICS.sloLeadTime).length;
      const oldPenalty = 5 * (late + e.lost);
      const oldLoss = 40 * e.lost;
      expect(e.penaltyCost + e.lossCost).toBeCloseTo(oldPenalty + oldLoss, 9);
    }
  });

  it('предупреждение о ценах: потеря без штрафа, обслуживание за обещанием — со штрафом', () => {
    // потеря 10+20=30; обслуживание в хвосте 3·6+0.2 = 18.2 (+ штраф 15 за обещанием 5 → 33.2)
    const spec: EconomicsSpec = { ...DEFAULT_ECONOMICS, lostPenalty: 20, revenuePerUnit: 10, slaBreachPenalty: 15, sloLeadTime: 5 };
    expect(specWarnings(spec, { meanLeadTime: 6, anyMeetsSlo: true, tailLeadTime: 6 }).join(' ')).toMatch(/ронять заявку/);
    expect(specWarnings({ ...spec, sloLeadTime: 7 }, { meanLeadTime: 6, anyMeetsSlo: true, tailLeadTime: 6 }).join(' ')).not.toMatch(/ронять заявку/);
  });
});
