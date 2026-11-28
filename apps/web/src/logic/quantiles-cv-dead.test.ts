/**
 * For a step with the "log quantiles" shape (`shape: 'quantiles'`, written by
 * `ops apply-fit`) the spread is set by the points — `serviceCv` has no effect in the simulation. The tornado used to move it ("effect 0"),
 * calibration fitted it, the lever `scale S.serviceCv` was "applied" without a trace, and sweeping its range counted as a check.
 * Now, as with servers: blocked / not fitted / the lever refuses / the range is named in unusedRanges.
 * Control: the same step with the gamma shape — cv is live everywhere.
 */
import { describe, it, expect } from 'vitest';
import { quantilePointsMoments } from '@ops/core';
import { SANDBOX_SINK, toNetworkCfg, validateSandbox, type SandboxNet } from './sandbox.js';
import { listSensitivityParams, unusedRanges, shiftParam } from './sensitivity.js';
import { freeParams } from './calibration.js';
import { leverProblems } from './optimize.js';
import { sweepPlan, withParam } from './param-marks.js';

const PTS: Array<[number, number]> = [[0, 0.2], [0.5, 1], [0.9, 2.5], [0.99, 8], [1, 14]];
const net = (shape: 'quantiles' | 'gamma'): SandboxNet => ({
  source: { lambda: 0.5, cv: 1 },
  stations: [{
    id: 'S', serviceMean: 1, serviceCv: +quantilePointsMoments(PTS).cv.toFixed(4), shape,
    ...(shape === 'quantiles' ? { serviceQuantiles: PTS } : {}), servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }],
  }],
  params: { 'S.serviceCv': { tag: 'assumed', lo: 0.5, hi: 3 } },
} as SandboxNet);

describe('M1: serviceCv при форме по квантилям — мёртвое число, его не двигают', () => {
  it('предпосылка: модель валидна, и cv на симуляцию правда не действует (служба при cv 0,5 и 3 одинакова)', () => {
    const q = net('quantiles');
    expect(validateSandbox(q).filter((i) => i.severity === 'error')).toEqual([]);
    const svc = (v: number): string => JSON.stringify((toNetworkCfg(withParam(q, 'S.serviceCv', v)).nodes.find((n) => n.id === 'S') as { service: unknown }).service);
    expect(svc(0.5)).toBe(svc(3));
  });

  it('торнадо: рычаг S.cv заблокирован с причиной, сдвиг — отказ; при gamma — живой', () => {
    const p = listSensitivityParams(net('quantiles')).find((x) => x.id === 'S.cv')!;
    expect(p.blocked).toMatch(/по квантилям журнала.*serviceCv в симуляции не действует/);
    expect(shiftParam(net('quantiles'), 'S.cv', 0.2)).toMatchObject({ ok: false });
    expect(listSensitivityParams(net('gamma')).find((x) => x.id === 'S.cv')!.blocked).toBeUndefined();
  });

  it('вилка cv: в unusedRanges (не действует на итог), перебор её не берёт — с причиной; при gamma — перебирается', () => {
    expect(unusedRanges(net('quantiles'), true)).toEqual([expect.objectContaining({ path: 'S.serviceCv', acts: false, why: expect.stringMatching(/не действует.*вилка не перебирается/) })]);
    const refused: string[] = [];
    expect(sweepPlan(net('quantiles'), refused).map((x) => x.path)).toEqual([]);
    expect(refused).toEqual([expect.stringMatching(/«S\.serviceCv» не действует/)]);
    expect(unusedRanges(net('gamma'), true)).toEqual([]);
    expect(sweepPlan(net('gamma')).map((x) => x.path)).toEqual(['S.serviceCv']);
  });

  it('калибровка: cv не подгоняется, в заметках причина; при gamma — свободное число', () => {
    const notes: string[] = [];
    expect(freeParams(net('quantiles'), notes)).toEqual([]);
    expect(notes).toEqual([expect.stringMatching(/«S\.serviceCv» не действует.* — не подгоняется$/)]);
    expect(freeParams(net('gamma')).map((x) => x.path)).toEqual(['S.serviceCv']);
  });

  it('рычаг scale/set S.serviceCv: отказ с причиной (как Б-681); при gamma — годен', () => {
    const scale = { id: 'calm', cost: 0, ops: [{ scale: 'S.serviceCv', by: 0.5 }] };
    const set = { id: 'calm2', cost: 0, ops: [{ set: 'S.serviceCv', value: 0.3 }] };
    for (const lv of [scale, set]) {
      expect(leverProblems(net('quantiles'), lv as never)).toEqual([{ op: 0, text: expect.stringMatching(/^«S\.serviceCv» не действует: у шага «S» форма «по квантилям журнала»/) }]);
      expect(leverProblems(net('gamma'), lv as never)).toEqual([]);
    }
  });
});
