/**
 * Input contract: a failure of ONE section inside examOutput nulls only that section — behaviourally (the analysis module
 * is substituted so that a specific function throws), not by checking the wrapper separately.
 */
import { describe, it, expect, vi } from 'vitest';

const boom = new Set<string>();
vi.mock('./ocel-analysis.js', async (orig) => {
  const real = await orig<typeof import('./ocel-analysis.js')>();
  const wrap = <F extends (...a: never[]) => unknown>(name: string, f: F): F => ((...a: never[]) => { if (boom.has(name)) throw new Error(`сбой ${name}`); return f(...a); }) as F;
  return { ...real, anomalyScan: wrap('anomalyScan', real.anomalyScan), calendar: wrap('calendar', real.calendar), mainTypeCandidates: wrap('mainTypeCandidates', real.mainTypeCandidates), bottlenecks: wrap('bottlenecks', real.bottlenecks), cutoffOf: wrap('cutoffOf', real.cutoffOf), loopScan: wrap('loopScan', real.loopScan) };
});

const { examOutput } = await import('./ocel-exam.js');
const T0 = Date.parse('2024-01-01T00:00:00Z');
const at = (h: number): string => new Date(T0 + h * 3600e3).toISOString();
function log() {
  const objects = []; const events = [];
  for (let i = 0; i < 30; i++) {
    objects.push({ id: `o${i}`, type: 'заказ', attributes: [], relationships: [] });
    events.push({ id: `a${i}`, type: 'А', time: at(i * 3), attributes: [], relationships: [{ objectId: `o${i}`, qualifier: '' }] });
    events.push({ id: `b${i}`, type: 'Б', time: at(i * 3 + 1), attributes: [], relationships: [{ objectId: `o${i}`, qualifier: '' }] });
  }
  return { objectTypes: [{ name: 'заказ', attributes: [] }], eventTypes: [{ name: 'А', attributes: [] }, { name: 'Б', attributes: [] }], objects, events };
}
const rep = { e2o: 0, o2o: 0, e2oDangling: 0, o2oDangling: 0, missingValues: {}, danglingExamples: [], coercedValues: {}, typeMismatchValues: {}, undeclaredAttributes: {}, typeExamples: [], timesWithoutZone: 0, dropped: {}, droppedExamples: [], implicitTypes: [], caseClashTypes: [] };
const META = { log: 'с', commit: 'x', input: 'mem' };

describe('сбой одного раздела не роняет выход', () => {
  for (const [fn, section, dependent] of [
    ['anomalyScan', '5_anomalies', '5_anomalies'],
    ['bottlenecks', '4_bottlenecks', '4_bottlenecks'],
    ['calendar', '3_params.calendar', null],
    ['mainTypeCandidates', '2_map.main_object_type_candidates', null],
    ['cutoffOf', '3_params.fit_window', '4_bottlenecks'],
    ['loopScan', '8_loops', '8_loops'],
  ] as const) {
    it(`${fn} бросает → «${section}» в refused, прочие разделы на месте`, () => {
      boom.clear(); boom.add(fn);
      const out = examOutput(log() as never, rep, META, { main_object_type: 'заказ' });
      boom.clear();
      expect(out.input_check.refused.some((r) => r.section === section && /внутренняя ошибка раздела: сбой/.test(r.reason))).toBe(true);
      expect(out['1_import']!.n_events).toBe(60);
      expect(out['6_replay']).not.toBeNull();
      if (dependent !== null) expect((out as Record<string, unknown>)[dependent]).toBeNull();
      expect(out.input_check.analyst_status).toBe('ok'); // the status is only about decisions
      if (fn === 'anomalyScan') expect(out.input_check.refused.map((r) => r.section)).toContain('5_system_findings');
      if (fn === 'cutoffOf') expect(out.input_check.refused.map((r) => r.section)).toEqual(expect.arrayContaining(['4_bottlenecks', '3_params.arrival', '3_params.activities']));
      if (fn === 'loopScan') expect(out.input_check.refused.map((r) => r.section)).toEqual(expect.arrayContaining(['8_loops_unstable', '7_stability.loops']));
    });
  }
});
