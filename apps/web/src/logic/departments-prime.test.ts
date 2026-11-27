/**
 * The "Departments" section takes the visit log of the MAIN run (`opsRunScene` with `departmentsLog`) instead of running
 * the same replications a second time. The numbers are bit-for-bit those of a separate run; a foreign run (different network, seed, R,
 * window) still triggers a separate run; the `--full` output carries no log (unchanged).
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { RENTAL_LIKE } from './motivation-rental.fixture.js';
import { exportSandbox, type SandboxNet } from './sandbox.js';
import { useSandboxStore } from '../sandbox-store.js';
import { departmentsRun, departmentsRunStats, clearDepartmentsRun, primeDepartmentsRun, resetDepartmentsRunStats } from './departments.js';
import { opsExplain, opsReport } from '../cli/ops-more.js';
import { opsRunScene, toJson, type OpsRunArgs } from '../cli/ops-run.js';

const W = { seed: 5, warmup: 100, horizon: 2000 };
const RUN: OpsRunArgs = { net: 'geo.json', out: '-', full: false, ...W, replications: 3 };
const stats = (): { primed: number; simulated: number } => ({ ...departmentsRunStats });
const delta = (a: { primed: number; simulated: number }): { primed: number; simulated: number } =>
  ({ primed: departmentsRunStats.primed - a.primed, simulated: departmentsRunStats.simulated - a.simulated });

// the counter is reset — every scenario starts from zero (the lock does not depend on scenario order)
beforeEach(() => { clearDepartmentsRun(); resetDepartmentsRunStats(); });

describe('Б-181: «Отделы» из основного прогона', () => {
  it('explain: раздел — из журнала основного прогона (повторы не гоняются второй раз), числа бит-в-бит', async () => {
    expect(stats()).toEqual({ primed: 0, simulated: 0 });
    const doc = await opsExplain(exportSandbox(RENTAL_LIKE), 'geo.json', RUN, { levers: false });
    expect(doc.status).toBe('ok');
    expect(stats()).toEqual({ primed: 1, simulated: 0 });
    const net = useSandboxStore.getState().net;
    clearDepartmentsRun();
    const fresh = departmentsRun(net, { ...W, replications: 3 });
    expect(toJson(doc.result!.departments)).toBe(toJson(fresh));
  });

  it('report: раздел — из журнала основного прогона', async () => {
    expect(stats()).toEqual({ primed: 0, simulated: 0 });
    const doc = await opsReport(exportSandbox(RENTAL_LIKE), 'geo.json', RUN);
    expect(doc.status).toBe('ok');
    expect(stats()).toEqual({ primed: 1, simulated: 0 });
  });

  it('другая сеть / сид / R / окно — отдельный прогон', async () => {
    const cases: Array<(net: SandboxNet) => [SandboxNet, { seed: number; warmup: number; horizon: number; replications: number }]> = [
      (net) => [{ ...net, stations: net.stations.map((s) => ({ ...s, serviceMean: s.serviceMean * 1.5 })) }, { ...W, replications: 3 }],
      (net) => [net, { ...W, seed: W.seed + 1, replications: 3 }],
      (net) => [net, { ...W, warmup: W.warmup + 1, replications: 3 }],
      (net) => [net, { ...W, horizon: W.horizon + 1, replications: 3 }],
      (net) => [net, { ...W, replications: 2 }],
    ];
    for (const c of cases) {
      await opsExplain(exportSandbox(RENTAL_LIKE), 'geo.json', RUN, { levers: false });
      const net = useSandboxStore.getState().net;
      // own run with the same parameters — served from memory (otherwise the check below proves nothing)
      const s1 = stats();
      departmentsRun(net, { ...W, replications: 3 });
      expect(delta(s1)).toEqual({ primed: 1, simulated: 0 });
      const [n, r] = c(net);
      const s0 = stats();
      const got = departmentsRun(n, r);
      expect(delta(s0)).toEqual({ primed: 0, simulated: 1 });
      // and the number comes from its own run, not from the main one
      clearDepartmentsRun();
      expect(toJson(got)).toBe(toJson(departmentsRun(n, r)));
    }
  });

  it('прогон без departmentsLog (ops run и др.) — журнала нет, раздел гоняет повторы сам; прежняя память забыта', async () => {
    await opsExplain(exportSandbox(RENTAL_LIKE), 'geo.json', RUN, { levers: false });
    const net0 = useSandboxStore.getState().net;
    const r = await opsRunScene(exportSandbox(RENTAL_LIKE), 'geo.json', { ...RUN, full: true });
    expect(r.code).toBe(0);
    // --full: replication totals keep their previous shape (no log in the output)
    for (const rep of r.doc.result!.reps!) { expect('eventLog' in rep).toBe(false); expect('eventLogOpen' in rep).toBe(false); }
    const s0 = stats();
    departmentsRun(useSandboxStore.getState().net, { ...W, replications: 3 });
    departmentsRun(net0, { ...W, replications: 3 });
    expect(delta(s0)).toEqual({ primed: 0, simulated: 2 });
  });

  it('повторы со сдвигом (firstReplication) и модель без отделов — журнал не запоминается', async () => {
    await opsRunScene(exportSandbox(RENTAL_LIKE), 'geo.json', RUN, { departmentsLog: true, firstReplication: 1 });
    let s0 = stats();
    departmentsRun(useSandboxStore.getState().net, { ...W, replications: 3 });
    expect(delta(s0)).toEqual({ primed: 0, simulated: 1 });
    const plain: SandboxNet = { ...RENTAL_LIKE, departments: undefined };
    await opsRunScene(exportSandbox(plain), 'geo.json', RUN, { departmentsLog: true });
    s0 = stats();
    departmentsRun(useSandboxStore.getState().net, { ...W, replications: 3 });
    expect(delta(s0)).toEqual({ primed: 0, simulated: 1 });
  });

  it('у повтора нет журнала (предел движка) — отдельный прогон', async () => {
    await opsRunScene(exportSandbox(RENTAL_LIKE), 'geo.json', RUN, { departmentsLog: true });
    const st = useSandboxStore.getState();
    const s1 = stats();
    departmentsRun(st.net, { ...W, replications: 3 });
    expect(delta(s1)).toEqual({ primed: 1, simulated: 0 });
    primeDepartmentsRun(st.net, W, st.result!.reps, [{ eventLog: [] }, {}, { eventLog: [] }]);
    const s0 = stats();
    departmentsRun(st.net, { ...W, replications: 3 });
    expect(delta(s0)).toEqual({ primed: 0, simulated: 1 });
  });

  it('с departmentsLog: итоги повторов в сторе — без журнала (выход --full бит-в-бит прежний)', async () => {
    const r = await opsRunScene(exportSandbox(RENTAL_LIKE), 'geo.json', { ...RUN, full: true }, { departmentsLog: true });
    const plain = await opsRunScene(exportSandbox(RENTAL_LIKE), 'geo.json', { ...RUN, full: true });
    for (const rep of r.doc.result!.reps!) expect('eventLog' in rep).toBe(false);
    expect(toJson(r.doc)).toBe(toJson(plain.doc));
  });
});
