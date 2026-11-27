/**
 * "Silent zero": a fork with bufferless branches that do not have enough people for all of them (one person for two
 * pool branches with `inputCap: 0`) NEVER splits — yet the run returned 0 departures without `deadlock`: the detector
 * (`stuckBlocked`) considered any blocking in front of a fork "movable".
 * Now (detector only; physics and the cycle break are unchanged) — a fork that will not split structurally (Hall's
 * condition on people / hands of bufferless branches; more entries into an own-server station than servers per
 * schedule), and a fork with at least one station branch that will not move by the rules of a station target, keep
 * the blocking in front of them. A source feeding directly into such a fork is a deadlock without holders
 * (`held: 0`, steps — the branches). Run numbers are bit-for-bit as before.
 */
import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import { simulate, type NetworkCfg, type RunResult } from './index.js';

const NETS = JSON.parse(readFileSync(new URL('./__fixtures__/merge-fork-never.json', import.meta.url), 'utf-8')) as Record<string, NetworkCfg>;
const run = (k: string, horizon = 1500, eventLog = false): RunResult => simulate(structuredClone(NETS[k]!), {
  seed: k.startsWith('fuzz') ? Number(k.slice(4)) : 1, warmup: 0, horizon, ...(eventLog ? { telemetry: { bucket: 100, eventLog: true } } : {}),
});

/** departures / arrivals / dropped over a 1500 h window — measured on the base before the detector change (physics unchanged) */
const PIN: Record<string, [number, number, number]> = {
  direct: [0, 513, 513], ownUp: [0, 513, 0], ownUpCap0: [0, 513, 512], poolUpHolderSkilled: [0, 513, 0], poolUp2people: [0, 513, 0],
  hallSubset: [0, 513, 0], ownDup: [0, 513, 0],
  twoPeople: [513, 513, 0], bufB: [513, 513, 0], multitask: [513, 513, 0], ownDup2: [513, 513, 0], ownDupShift: [508, 513, 0], ownDupBreak: [119, 513, 0], directOk: [1324, 3746, 2422],
  direct_multitask: [1080, 3746, 2665], direct_ownDup2: [1305, 3746, 2440], direct_ownDupShift: [657, 3746, 3089], direct_ownDupBreak: [76, 3746, 3670],
  direct_bufB1: [1080, 3746, 2665], ownDupRule: [1212, 3017, 0],
  fuzz224: [16, 892, 0], fuzz838: [241, 630, 0], fuzz24: [21, 863, 0],
};

describe('Б-240: fork, который не расщепит никогда, — тупик, а не тихий ноль', () => {
  it('физика прежняя: уходы, приходы, отброшенные — как на базе', () => {
    for (const [k, [dep, arr, drop]] of Object.entries(PIN)) {
      const r = run(k);
      expect([k, r.departures, r.arrivals, r.dropped]).toEqual([k, dep, arr, drop]);
    }
  });

  it('держатель перед fork (своя ∞, своя буфер 0, пул с навыком на ветви, пул на двоих) — deadlock и причина', () => {
    for (const [k, step, held] of [['ownUp', 'U', 1], ['ownUpCap0', 'U', 1], ['poolUpHolderSkilled', 'P', 1], ['poolUp2people', 'P', 2]] as const) {
      const r = run(k);
      expect(r.deadlock, k).toEqual({ at: expect.any(Number), steps: [step], held });
      expect(r.warnings!.join('\n'), k).toMatch(/fork «F» не расщепит никогда: у ветвей без буфера «FA», «FB» людей, умеющих их, 1 — меньше, чем ветвей \(2\)/);
    }
  });

  it('источник прямо в fork: тупик без держащих, шаги — ветви, момент — первый отказ', () => {
    const r = run('direct');
    expect(r.deadlock).toEqual({ at: expect.any(Number), steps: ['FA', 'FB'], held: 0 });
    expect(r.deadlock!.at).toBeLessThan(20);
    expect(r.warnings).toEqual([expect.stringMatching(/^тупик в момент \d+\.\d\d: fork «F» не расщепит никогда: у ветвей без буфера «FA», «FB» людей, умеющих их, 1 — меньше, чем ветвей \(2\) — источник отбрасывает/)]);
  });

  it('источник прямо в fork, который расщепить МОЖНО (отказы от занятости): тупика нет — тем же путём, что «никогда»', () => {
    for (const k of ['direct_multitask', 'direct_ownDup2', 'direct_ownDupShift', 'direct_ownDupBreak', 'direct_bufB1']) {
      const r = run(k);
      expect(r.dropped, k).toBeGreaterThan(1000);
      expect(r.deadlock, k).toBeUndefined();
      expect(r.departures, k).toBeGreaterThan(50);
    }
    const r = run('directOk');
    expect(r.dropped).toBeGreaterThan(1000);
    expect(r.deadlock).toBeUndefined();
    expect(r.warnings).toBeUndefined();
  });

  it('условие Холла по НАБОРУ ветвей: людей на три ветви трое, но на «FA», «FB» — один', () => {
    const r = run('hallSubset');
    expect(r.deadlock?.steps).toEqual(['U']);
    expect(r.warnings!.join('\n')).toMatch(/у ветвей без буфера «FA», «FB» людей, умеющих их, 1 — меньше, чем ветвей \(2\)/);
  });

  it('своя станция без буфера на двух ветвях при одном приборе — не расщепит', () => {
    const r = run('ownDup');
    expect(r.deadlock?.steps).toEqual(['U']);
    expect(r.warnings!.join('\n')).toMatch(/у своей станции «O» без буфера входов ветвей 2, а приборов не бывает больше 1/);
  });

  it('расщепить можно — тупика нет: второй человек, буфер у ветви, две руки, два прибора, смена или перерыв с двумя', () => {
    for (const k of ['twoPeople', 'bufB', 'multitask', 'ownDup2', 'ownDupShift', 'ownDupBreak', 'ownDupRule']) {
      const r = run(k);
      expect(r.deadlock, k).toBeUndefined();
      expect(r.warnings, k).toBeUndefined();
      expect(r.departures, k).toBeGreaterThan(100);
    }
  });

  it('ветвь не сдвинется по правилам цели-станции (сети фаззера ревью) — тупик назван, и он настоящий', () => {
    for (const [k, steps] of [['fuzz224', ['N2', 'N4']], ['fuzz838', ['N3']], ['fuzz24', ['N3']]] as const) {
      const r = run(k);
      expect(r.deadlock?.steps, k).toEqual(steps);
      // a window twice as long: no item was started at the deadlock steps after its moment, the fork's branches did not work
      const L = run(k, 3000, true);
      const at = r.deadlock!.at;
      expect(L.eventLog!.filter((v) => (steps as readonly string[]).includes(v.node) && v.start > at).length, k).toBe(0);
      expect(L.eventLog!.filter((v) => (v.node === 'FA' || v.node === 'FB') && v.start > at).length, k).toBe(0);
    }
  });
});
