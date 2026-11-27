import { describe, it, expect, beforeEach } from 'vitest';
import { replicate } from '@ops/core';
import { mm1, kingmanWqMultiServer, departureScv } from '@ops/analytic';
import { CURATED, type Task } from '@ops/tasks';
import { fullConfig } from '@ops/solver';
import {
  defaultSandboxNet, sourceRoute, validateSandbox, visitRatios, effectiveLambda,
  analyticOverlay, toNetworkCfg, addStation, removeStation, removeStationBlockReason,
  fmtMetric, sandboxLayoutPositions, addBranch, taskToSandboxNet, estimateEventCount,
  SANDBOX_PRESETS, SANDBOX_SINK, exportSandbox, importSandbox,
  type SandboxNet, type SandboxEdge,
} from './sandbox.js';
import { useSandboxStore, SANDBOX_DEFAULTS, UNDO_MAX, type SandboxRunResult } from '../sandbox-store.js';

/* ── fixtures ─────────────────────────────────────────────────────────── */

/** Tandem S1 → S2 → S3 → SINK. */
function tandem3(): SandboxNet {
  return {
    source: { lambda: 0.5, cv: 1 },
    stations: [
      { id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'S2', prob: 1 }] },
      { id: 'S2', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'S3', prob: 1 }] },
      { id: 'S3', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'SINK', prob: 1 }] },
    ],
  };
}

/** Split: S0 → 0.3 A | 0.7 B → SINK. */
function splitNet(): SandboxNet {
  return {
    source: { lambda: 0.8, cv: 1 },
    stations: [
      { id: 'S0', serviceMean: 0.5, serviceCv: 1, servers: 1, out: [{ to: 'A', prob: 0.3 }, { to: 'B', prob: 0.7 }] },
      { id: 'A', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'SINK', prob: 1 }] },
      { id: 'B', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'SINK', prob: 1 }] },
    ],
  };
}

/** Rework loop: S1 → S2 → {0.2 back to S1, 0.8 SINK}. */
function reworkNet(): SandboxNet {
  return {
    source: { lambda: 0.4, cv: 1 },
    stations: [
      { id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'S2', prob: 1 }] },
      { id: 'S2', serviceMean: 0.5, serviceCv: 1, servers: 1, out: [{ to: 'S1', prob: 0.2 }, { to: 'SINK', prob: 0.8 }] },
    ],
  };
}

const errorsOf = (net: SandboxNet) => validateSandbox(net).filter((i) => i.severity === 'error');

/* ── visitRatios ──────────────────────────────────────────────────────── */

describe('sandbox: visitRatios', () => {
  it('тандем → все v = 1', () => {
    const v = visitRatios(tandem3());
    expect(v['S1']).toBeCloseTo(1, 9);
    expect(v['S2']).toBeCloseTo(1, 9);
    expect(v['S3']).toBeCloseTo(1, 9);
  });

  it('сплит 0.3/0.7 → v = 0.3 / 0.7', () => {
    const v = visitRatios(splitNet());
    expect(v['S0']).toBeCloseTo(1, 9);
    expect(v['A']).toBeCloseTo(0.3, 9);
    expect(v['B']).toBeCloseTo(0.7, 9);
  });

  it('rework-петля p=0.2 назад → v = 1/(1−0.2) = 1.25', () => {
    const v = visitRatios(reworkNet());
    expect(v['S1']).toBeCloseTo(1.25, 6);
    expect(v['S2']).toBeCloseTo(1.25, 6);
  });

  it('МУТАЦИЯ-РЕПРО: если бы петля игнорировалась, v был бы 1.0 — ассертим 1.25', () => {
    // a visitRatios "mutant" (ignoring the loop) would return e_j = 1.0 on both stations.
    // The live code must differ from the mutant by at least the loop's contribution (0.25).
    const v = visitRatios(reworkNet());
    expect(Math.abs(v['S1']! - 1.0)).toBeGreaterThan(0.2); // the mutant is killed
    expect(v['S1']).toBeCloseTo(1 / (1 - 0.2), 6);
  });

  it('effectiveLambda = λ·v', () => {
    const lam = effectiveLambda(reworkNet());
    expect(lam['S1']).toBeCloseTo(0.4 * 1.25, 9);
    expect(lam['S2']).toBeCloseTo(0.4 * 1.25, 9);
  });
});

/* ── validateSandbox ──────────────────────────────────────────────────── */

describe('sandbox: validateSandbox', () => {
  it('валидные сети проходят без ошибок (тандем, сплит, петля)', () => {
    expect(errorsOf(tandem3())).toEqual([]);
    expect(errorsOf(splitNet())).toEqual([]);
    expect(errorsOf(reworkNet())).toEqual([]);
    expect(errorsOf(defaultSandboxNet())).toEqual([]);
  });

  it('пустой список станций — ошибка', () => {
    expect(errorsOf({ source: { lambda: 1, cv: 1 }, stations: [] }).length).toBeGreaterThan(0);
  });

  it('дубль id ловится', () => {
    const net = tandem3();
    net.stations[1]!.id = 'S1'; // a duplicate
    expect(errorsOf(net).some((e) => e.text.includes('дублирующийся'))).toBe(true);
  });

  it('Σprob ≠ 1 ловится', () => {
    const net = splitNet();
    net.stations[0]!.out = [{ to: 'A', prob: 0.3 }, { to: 'B', prob: 0.6 }]; // 0.9
    expect(errorsOf(net).some((e) => e.text.includes('Σprob'))).toBe(true);
  });

  it('prob вне [0,1] ловится', () => {
    const net = tandem3();
    net.stations[0]!.out = [{ to: 'S2', prob: 1.5 }];
    expect(errorsOf(net).some((e) => e.text.includes('[0,1]'))).toBe(true);
  });

  it('ребро в несуществующий узел ловится', () => {
    const net = tandem3();
    net.stations[2]!.out = [{ to: 'NOPE', prob: 1 }];
    expect(errorsOf(net).some((e) => e.text.includes('несуществующий'))).toBe(true);
  });

  it('недостижимый SINK ловится (замкнутая петля)', () => {
    const net: SandboxNet = {
      source: { lambda: 0.5, cv: 1 },
      stations: [
        { id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'S2', prob: 1 }] },
        { id: 'S2', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'S1', prob: 1 }] },
      ],
    };
    expect(errorsOf(net).some((e) => e.text.includes('SINK'))).toBe(true);
  });

  it('станция, недостижимая от источника, ловится', () => {
    const net = tandem3();
    // S1 → S3, S2 hangs in the air (nothing leads into it)
    net.stations[0]!.out = [{ to: 'S3', prob: 1 }];
    expect(errorsOf(net).some((e) => e.where === 'S2' && e.text.includes('недостижима'))).toBe(true);
  });

  it('serviceMean ≤ 0 / serviceCv < 0 / servers вне 1..1000 (П2.1: было 1..16) / inputCap < 0 ловятся', () => {
    const bad = tandem3();
    bad.stations[0]!.serviceMean = 0;
    bad.stations[1]!.serviceCv = -1;
    bad.stations[2]!.servers = 1001;
    bad.stations[2]!.inputCap = -3;
    const errs = errorsOf(bad);
    expect(errs.some((e) => e.where === 'S1' && e.text.includes('serviceMean'))).toBe(true);
    expect(errs.some((e) => e.where === 'S2' && e.text.includes('serviceCv'))).toBe(true);
    expect(errs.some((e) => e.where === 'S3' && e.text.includes('servers'))).toBe(true);
    expect(errs.some((e) => e.where === 'S3' && e.text.includes('inputCap'))).toBe(true);
  });

  it('λ ≤ 0 источника ловится', () => {
    const net = tandem3();
    net.source.lambda = 0;
    expect(errorsOf(net).some((e) => e.where === 'SRC')).toBe(true);
  });

  it('ρ ≥ 0.95 — ПРЕДУПРЕЖДЕНИЕ (warn), не блокирует', () => {
    const net = defaultSandboxNet();
    net.source.lambda = 0.97; // ρ = 0.97
    const issues = validateSandbox(net);
    expect(issues.filter((i) => i.severity === 'error')).toEqual([]);
    expect(issues.some((i) => i.severity === 'warn' && i.text.includes('0.95'))).toBe(true);
  });
});

/* ── addStation / removeStation ───────────────────────────────────────── */

describe('sandbox: addStation / removeStation', () => {
  it('addStation(after S1) встраивается в цепочку: S1 → новая → бывший out S1', () => {
    const net = defaultSandboxNet(); // S1 → SINK
    const next = addStation(net, 'S1');
    expect(errorsOf(next)).toEqual([]);
    const s1 = next.stations.find((s) => s.id === 'S1')!;
    const added = next.stations.find((s) => s.id !== 'S1')!;
    expect(s1.out).toEqual([{ to: added.id, prob: 1 }]);
    expect(added.out).toEqual([{ to: 'SINK', prob: 1 }]); // the former out of S1
  });

  it('addStation(null) → перед SINK: все рёбра в SINK перенаправлены на новую', () => {
    const net = splitNet(); // A → SINK, B → SINK
    const next = addStation(net, null);
    expect(errorsOf(next)).toEqual([]);
    const added = next.stations.find((s) => !['S0', 'A', 'B'].includes(s.id))!;
    expect(next.stations.find((s) => s.id === 'A')!.out).toEqual([{ to: added.id, prob: 1 }]);
    expect(next.stations.find((s) => s.id === 'B')!.out).toEqual([{ to: added.id, prob: 1 }]);
    expect(added.out).toEqual([{ to: 'SINK', prob: 1 }]);
  });

  it('removeStation(середина тандема): входящие переподключены на её target', () => {
    const next = removeStation(tandem3(), 'S2');
    expect(errorsOf(next)).toEqual([]);
    expect(next.stations.map((s) => s.id)).toEqual(['S1', 'S3']);
    expect(next.stations.find((s) => s.id === 'S1')!.out).toEqual([{ to: 'S3', prob: 1 }]); // a specific topology
  });

  it('removeStation(первая): источник переходит на её target', () => {
    const next = removeStation(tandem3(), 'S1');
    expect(errorsOf(next)).toEqual([]);
    expect(sourceRoute(next)).toBe('S2');
  });

  it('removeStation(последняя перед SINK): входящие уходят в SINK', () => {
    const next = removeStation(tandem3(), 'S3');
    expect(errorsOf(next)).toEqual([]);
    expect(next.stations.find((s) => s.id === 'S2')!.out).toEqual([{ to: 'SINK', prob: 1 }]);
  });

  it('removeStation единственной станции — отказ (сеть без станций невалидна)', () => {
    const net = defaultSandboxNet();
    const next = removeStation(net, 'S1');
    expect(next.stations.length).toBe(1);
  });

  it('removeStation в rework-петле не создаёт тупиковых self-loop', () => {
    const next = removeStation(reworkNet(), 'S2');
    expect(errorsOf(next)).toEqual([]); // SINK is reachable
  });
});

/* ── analyticOverlay ──────────────────────────────────────────────────── */

describe('sandbox: analyticOverlay', () => {
  it('ρ на сплите учитывает λ_i: A получает 0.3·λ, B — 0.7·λ', () => {
    const ov = analyticOverlay(splitNet()); // λ=0.8
    expect(ov.approx).toBe(false);
    expect(ov.stations['S0']!.rho).toBeCloseTo(0.8 * 0.5, 6);
    expect(ov.stations['A']!.rho).toBeCloseTo(0.8 * 0.3 * 1, 6);
    expect(ov.stations['B']!.rho).toBeCloseTo(0.8 * 0.7 * 1, 6);
  });

  it('ρ ≥ 1 → Wq = Infinity', () => {
    const net = defaultSandboxNet();
    net.source.lambda = 1.2; // ρ = 1.2
    const ov = analyticOverlay(net);
    expect(ov.stations['S1']!.rho).toBeCloseTo(1.2, 6);
    expect(ov.stations['S1']!.wq).toBe(Number.POSITIVE_INFINITY);
  });

  it('M/M/1-узел (cv=1): Wq Кингмана = точное mm1', () => {
    const net = defaultSandboxNet(); // λ=0.8, mean=1
    const ov = analyticOverlay(net);
    expect(ov.stations['S1']!.wq).toBeCloseTo(mm1(0.8, 1).Wq, 6); // = 4
  });

  it('петля помечается approx:true', () => {
    const ov = analyticOverlay(reworkNet());
    expect(ov.approx).toBe(true);
  });
});

/* ── toNetworkCfg + DES ───────────────────────────────────────────────── */

describe('sandbox: toNetworkCfg → @ops/core', () => {
  const RUN = { seed: 42, R: 5, warmup: 1_000, horizon: 8_000 };

  it('M/M/1 λ=0.8 μ=1: rho DES ≈ 0.8 (±0.05), Wq DES ≈ mm1.Wq (±25%)', () => {
    const cfg = toNetworkCfg(defaultSandboxNet());
    const reps = replicate(cfg, RUN);
    const rho = reps.reduce((a, r) => a + r.stations[0]!.rho, 0) / reps.length;
    const wq = reps.reduce((a, r) => a + r.stations[0]!.Wq, 0) / reps.length;
    expect(Math.abs(rho - 0.8)).toBeLessThan(0.05);
    const exact = mm1(0.8, 1).Wq; // 4
    expect(Math.abs(wq - exact) / exact).toBeLessThan(0.25);
  });

  it('inputCap и servers доезжают до NetworkCfg', () => {
    const net = defaultSandboxNet();
    net.stations[0]!.servers = 3;
    net.stations[0]!.inputCap = 5;
    const cfg = toNetworkCfg(net);
    const st = cfg.nodes.find((n) => n.kind === 'station')!;
    expect(st.kind === 'station' && st.servers).toBe(3);
    expect(st.kind === 'station' && st.inputCap).toBe(5);
  });

  it('ДЕТЕРМИНИЗМ: один seed → идентичные результаты; другой seed → отличаются', () => {
    const cfg = toNetworkCfg(reworkNet());
    const a = replicate(cfg, RUN);
    const b = replicate(cfg, RUN);
    expect(a).toEqual(b); // bit for bit
    const c = replicate(cfg, { ...RUN, seed: 43 });
    expect(c[0]!.leadP95).not.toBe(a[0]!.leadP95);
  });
});

/* ── AUDIT FIXES: repro tests ────────────────────────────────────────── */

describe('аудит-1 (HIGH): Wq оверлея для c>1 — Sakasegawa, не G/G/1 с τ/c', () => {
  it('M/M/4, λ=2, τ=1 (ρ=0.5): wq = kingmanWqMultiServer ≈ 0.112; мутант (τ/c) дал бы 0.250', () => {
    const net: SandboxNet = {
      source: { lambda: 2, cv: 1 },
      stations: [{ id: 'S1', serviceMean: 1, serviceCv: 1, servers: 4, out: [{ to: 'SINK', prob: 1 }] }],
    };
    const ov = analyticOverlay(net);
    expect(ov.stations['S1']!.rho).toBeCloseTo(0.5, 9);
    const sakasegawa = kingmanWqMultiServer(0.5, 1, 1, 1, 4); // ≈ 0.1117
    expect(sakasegawa).toBeCloseTo(0.1117, 3);
    expect(ov.stations['S1']!.wq).toBeCloseTo(sakasegawa, 9);
    // the mutant kingmanWq(ρ, ca², cs², τ/c) = ((1+1)/2)·(0.5/0.5)·0.25 = 0.250 — killed:
    expect(Math.abs(ov.stations['S1']!.wq - 0.25)).toBeGreaterThan(0.1);
  });

  it('c=1 не изменился: Кингман = точное M/M/1 (регрессия конвенции)', () => {
    const ov = analyticOverlay(defaultSandboxNet()); // λ=0.8, τ=1, c=1
    expect(ov.stations['S1']!.wq).toBeCloseTo(mm1(0.8, 1).Wq, 6); // = 4
  });
});

describe('аудит-2 (HIGH): removeStation сплит-узла не теряет ветки', () => {
  /** S1 → S2 → {S3: 0.5, S4: 0.5}; S3, S4 → SINK (the audit repro). */
  function splitVictimNet(): SandboxNet {
    return {
      source: { lambda: 0.5, cv: 1 },
      stations: [
        { id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'S2', prob: 1 }] },
        { id: 'S2', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'S3', prob: 0.5 }, { to: 'S4', prob: 0.5 }] },
        { id: 'S3', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'S4', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'SINK', prob: 1 }] },
      ],
    };
  }

  it('репро аудита: remove(S2) → сеть валидна, S4 достижима, входящие p×out = {S3:.5, S4:.5}', () => {
    const next = removeStation(splitVictimNet(), 'S2');
    // a mutant (incoming → the FIRST target) would give S1.out=[{S3:1}] and the error
    // "station unreachable from the source" on S4 — both assertions kill it:
    expect(errorsOf(next)).toEqual([]);
    const s1out = [...next.stations.find((s) => s.id === 'S1')!.out].sort((a, b) => a.to.localeCompare(b.to));
    expect(s1out).toEqual([{ to: 'S3', prob: 0.5 }, { to: 'S4', prob: 0.5 }]);
  });

  it('перемножение вероятностей: вход p=0.4 × out {S3:.5, S4:.5} → рёбра 0.2/0.2, дубли смержены', () => {
    const net = splitVictimNet();
    // S1 → {S2: 0.4, S3: 0.6}: after remove(S2) S1 must have S3: 0.6+0.4·0.5=0.8, S4: 0.4·0.5=0.2
    net.stations[0]!.out = [{ to: 'S2', prob: 0.4 }, { to: 'S3', prob: 0.6 }];
    const next = removeStation(net, 'S2');
    expect(errorsOf(next)).toEqual([]);
    const s1out = [...next.stations.find((s) => s.id === 'S1')!.out].sort((a, b) => a.to.localeCompare(b.to));
    expect(s1out.length).toBe(2);
    expect(s1out[0]).toEqual({ to: 'S3', prob: expect.closeTo(0.8, 9) });
    expect(s1out[1]).toEqual({ to: 'S4', prob: expect.closeTo(0.2, 9) });
  });

  it('источник указывает на сплит-узел → удаление запрещено с понятной причиной', () => {
    const net: SandboxNet = {
      source: { lambda: 0.5, cv: 1 }, // route by default = the first station SP
      stations: [
        { id: 'SP', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'A', prob: 0.5 }, { to: 'B', prob: 0.5 }] },
        { id: 'A', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'B', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'SINK', prob: 1 }] },
      ],
    };
    expect(removeStationBlockReason(net, 'SP')).toContain('несколько выходов');
    expect(removeStation(net, 'SP')).toBe(net); // unchanged
    // while a NON-source split node can be removed:
    expect(removeStationBlockReason(splitVictimNet(), 'S2')).toBeNull();
  });

  it('rework-петля: remove(S2) сохраняет петлю честно (S1→S1 p=0.2, S1→SINK p=0.8)', () => {
    const next = removeStation(reworkNet(), 'S2');
    expect(errorsOf(next)).toEqual([]);
    const s1out = [...next.stations.find((s) => s.id === 'S1')!.out].sort((a, b) => a.to.localeCompare(b.to));
    expect(s1out).toEqual([{ to: 'S1', prob: expect.closeTo(0.2, 9) }, { to: 'SINK', prob: expect.closeTo(0.8, 9) }]);
  });
});

describe('аудит-3 (MED): cd² по Whitt с фактическим c', () => {
  it('ρ=0.8, ca²=1, cs²=4, c=4 → cd²=1.96; мутант (c=1-форма) дал бы 2.92', () => {
    // λ=3.2, τ=1, c=4 → ρ=0.8; source cv=1 → ca²=1 at the entry
    const net: SandboxNet = {
      source: { lambda: 3.2, cv: 1 },
      stations: [{ id: 'S1', serviceMean: 1, serviceCv: 2, servers: 4, out: [{ to: 'SINK', prob: 1 }] }],
    };
    const ov = analyticOverlay(net);
    expect(ov.stations['S1']!.rho).toBeCloseTo(0.8, 9);
    expect(ov.stations['S1']!.ca2).toBeCloseTo(1, 9);
    expect(ov.stations['S1']!.cd2).toBeCloseTo(departureScv(0.8, 1, 4, 4), 9); // = 1.96
    expect(ov.stations['S1']!.cd2).toBeCloseTo(1.96, 6);
    // the mutant (1−ρ²)·ca² + ρ²·cs² = 0.36 + 2.56 = 2.92 — killed:
    expect(Math.abs(ov.stations['S1']!.cd2 - 2.92)).toBeGreaterThan(0.5);
  });
});

describe('аудит-4 (MED): сплит-коррекция Уитта в mergeCa2', () => {
  it('ветка p=0.1 получает 1 + 0.1·(cd²−1), не cd² целиком (cd²(S0)=4 → ca²(A)=1.3, мутант дал бы 4.0)', () => {
    // S0: ρ=0.4, ca²=4 (source cv=2), cs²=4 → cd² = 1 + (1−0.16)·3 + 0.16·3 = 4.0
    const net: SandboxNet = {
      source: { lambda: 0.8, cv: 2 },
      stations: [
        { id: 'S0', serviceMean: 0.5, serviceCv: 2, servers: 1, out: [{ to: 'A', prob: 0.1 }, { to: 'B', prob: 0.9 }] },
        { id: 'A', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'B', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'SINK', prob: 1 }] },
      ],
    };
    const ov = analyticOverlay(net);
    const cd0 = ov.stations['S0']!.cd2;
    expect(cd0).toBeCloseTo(4.0, 6);
    expect(ov.stations['A']!.ca2).toBeCloseTo(1 + 0.1 * (cd0 - 1), 9); // = 1.3
    expect(ov.stations['B']!.ca2).toBeCloseTo(1 + 0.9 * (cd0 - 1), 9); // = 3.7
    // a mutant (the branch takes cd² entirely) would give ca²(A) = 4.0 — killed:
    expect(Math.abs(ov.stations['A']!.ca2 - cd0)).toBeGreaterThan(1);
  });
});

describe('аудит-5 (MED): конечный inputCap — warn + пометка approx в оверлее', () => {
  it('validateSandbox: конечный inputCap → warn «верь DES», не error', () => {
    const net = defaultSandboxNet();
    net.stations[0]!.inputCap = 0;
    const issues = validateSandbox(net);
    expect(issues.filter((i) => i.severity === 'error')).toEqual([]);
    // a mutant (no warning) — .some() === false:
    expect(issues.some((i) => i.severity === 'warn' && i.where === 'S1' && i.text.includes('верь DES'))).toBe(true);
    // without inputCap there is no warning:
    expect(validateSandbox(defaultSandboxNet()).some((i) => i.text.includes('верь DES'))).toBe(false);
  });

  it('analyticOverlay: capApprox=true только у станций с конечным inputCap', () => {
    const net = tandem3();
    net.stations[1]!.inputCap = 3;
    const ov = analyticOverlay(net);
    expect(ov.stations['S1']!.capApprox).toBe(false);
    expect(ov.stations['S2']!.capApprox).toBe(true);
    expect(ov.stations['S3']!.capApprox).toBe(false);
  });
});

describe('аудит-6 (LOW): оверлей не зависит от порядка вставки нод', () => {
  it('две перестановки массива станций (сеть с петлёй) → идентичный оверлей', () => {
    // asymmetric cv so that the fixed point is sensitive to order
    const stations: SandboxNet['stations'] = [
      { id: 'S1', serviceMean: 1, serviceCv: 2, servers: 1, out: [{ to: 'S2', prob: 1 }] },
      { id: 'S2', serviceMean: 0.5, serviceCv: 0.3, servers: 2, out: [{ to: 'S1', prob: 0.2 }, { to: 'SINK', prob: 0.8 }] },
    ];
    const netA: SandboxNet = { source: { lambda: 0.4, cv: 1.5, route: 'S1' }, stations };
    const netB: SandboxNet = {
      source: { lambda: 0.4, cv: 1.5, route: 'S1' },
      stations: [stations[1]!, stations[0]!].map((s) => ({ ...s, out: s.out.map((e) => ({ ...e })) })),
    };
    const a = analyticOverlay(netA);
    const b = analyticOverlay(netB);
    expect(a.approx).toBe(true);
    // a mutant (iterating in array order) gives a divergence of a few percent — toEqual kills it:
    expect(b.stations).toEqual(a.stations);
  });
});

/* ── store ─────────────────────────────────────────────── */

describe('аудит-7/8 (LOW): sandbox-store', () => {
  beforeEach(() => {
    useSandboxStore.getState().reset();
  });

  it('7: dropped в результате — СРЕДНЕЕ по репликациям, не сумма', async () => {
    // inputCap=0, λ=0.9 → stable drops at the source (the audit repro)
    const capNet: SandboxNet = {
      source: { lambda: 0.9, cv: 1 },
      stations: [{ id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, inputCap: 0, out: [{ to: 'SINK', prob: 1 }] }],
    };
    useSandboxStore.setState({ net: capNet, issues: validateSandbox(capNet), result: null });
    useSandboxStore.getState().setReplications(3);
    // deliberate: run became async (chunks per replication)
    await useSandboxStore.getState().run();
    const res = useSandboxStore.getState().result;
    expect(res).not.toBeNull();
    const reps = replicate(toNetworkCfg(capNet), {
      seed: SANDBOX_DEFAULTS.seed, R: 3, warmup: SANDBOX_DEFAULTS.warmup, horizon: SANDBOX_DEFAULTS.horizon,
    });
    const per = reps.map((r) => r.dropped);
    const sum = per.reduce((a, b) => a + b, 0);
    const avg = sum / per.length;
    expect(sum).toBeGreaterThan(0); // drops really happened — otherwise the test checks nothing
    expect(res!.dropped).toBeCloseTo(avg, 9);
    // a mutant (the sum over replications) would give ≈ 3·avg — killed:
    expect(res!.dropped).not.toBeCloseTo(sum, 0);
  });

  it('8: правка label НЕ инвалидирует прогон; правка числа — инвалидирует', () => {
    const fake = { perStation: [], leadP50: 0, leadP95: 0, throughput: 0, dropped: 0, replications: 1 } as unknown as SandboxRunResult;
    useSandboxStore.setState({ result: fake });
    useSandboxStore.getState().setLabel('S1', 'касса');
    expect(useSandboxStore.getState().net.stations[0]!.label).toBe('касса');
    // a mutant (label through the withNet reset) would null result — toBe(fake) kills it:
    expect(useSandboxStore.getState().result).toBe(fake);
    useSandboxStore.getState().updateStation('S1', { serviceMean: 2 });
    expect(useSandboxStore.getState().result).toBeNull(); // numbers still reset it
  });
});

/* ── UI helpers ────────────────────────────────────────────── */

describe('аудит-9 (LOW): fmtMetric', () => {
  it('NaN → «—» (нет данных), Infinity → «∞», число → toFixed', () => {
    expect(fmtMetric(Number.NaN)).toBe('—'); // a mutant (the old fmt) would return '∞'
    expect(fmtMetric(Number.POSITIVE_INFINITY)).toBe('∞');
    expect(fmtMetric(1.2345)).toBe('1.23');
    expect(fmtMetric(1.2345, 1)).toBe('1.2');
  });
});

/* ── node dragging — positions as cosmetics ──────────────────────────── */

const FAKE_RESULT = {
  perStation: [], leadP50: 0, leadP95: 0, throughput: 0, dropped: 0, replications: 1,
} as unknown as SandboxRunResult;

describe('Ф19-1: sandboxLayoutPositions + позиции в store', () => {
  beforeEach(() => {
    useSandboxStore.getState().reset();
  });

  it('автолэйаут: SRC в (40,40), слои слева направо, SINK правее всех', () => {
    const pos = sandboxLayoutPositions(tandem3());
    expect(pos['SRC']).toEqual({ x: 40, y: 40 });
    expect(pos['S1']!.x).toBeLessThan(pos['S2']!.x);
    expect(pos['S2']!.x).toBeLessThan(pos['S3']!.x);
    expect(pos['SINK']!.x).toBeGreaterThan(pos['S3']!.x);
  });

  it('сохранённая позиция уважается; авто-раскладка остальных НЕ переезжает', () => {
    const base = sandboxLayoutPositions(tandem3());
    const pos = sandboxLayoutPositions(tandem3(), { S2: { x: 999, y: -5 } });
    // a mutant (ignoring saved) would return base.S2 — toEqual({999,-5}) kills it:
    expect(pos['S2']).toEqual({ x: 999, y: -5 });
    // auto-positions of the rest are identical to the layout without saved (slots are always consumed):
    expect(pos['S1']).toEqual(base['S1']);
    expect(pos['S3']).toEqual(base['S3']);
    expect(pos['SINK']).toEqual(base['SINK']);
  });

  it('store: setPosition НЕ инвалидирует result (позиция — косметика, как label)', () => {
    useSandboxStore.setState({ result: FAKE_RESULT });
    useSandboxStore.getState().setPosition('S1', { x: 10, y: 20 });
    // a mutant (setPosition through the withNet reset) would null result — toBe kills it:
    expect(useSandboxStore.getState().result).toBe(FAKE_RESULT);
    expect(useSandboxStore.getState().positions['S1']).toEqual({ x: 10, y: 20 });
    // while editing NUMBERS still resets result, but positions survive:
    useSandboxStore.getState().updateStation('S1', { serviceMean: 2 });
    expect(useSandboxStore.getState().result).toBeNull();
    expect(useSandboxStore.getState().positions['S1']).toEqual({ x: 10, y: 20 });
  });

  it('store: removeStation чистит позицию удалённой ноды; reset — все позиции', () => {
    const net = tandem3();
    useSandboxStore.setState({ net, issues: validateSandbox(net), result: null });
    useSandboxStore.getState().setPosition('S1', { x: 3, y: 4 });
    useSandboxStore.getState().setPosition('S2', { x: 1, y: 2 });
    useSandboxStore.getState().removeStation('S2');
    // a mutant (the position is not cleared) would hand it to a future S2 from freshId:
    expect(useSandboxStore.getState().positions['S2']).toBeUndefined();
    expect(useSandboxStore.getState().positions['S1']).toEqual({ x: 3, y: 4 });
    useSandboxStore.getState().reset();
    expect(useSandboxStore.getState().positions).toEqual({});
  });
});

/* ── addBranch (a 50/50 branch) ───────────────────────────────── */

describe('Ф19-2: addBranch', () => {
  const sortOut = (out: SandboxEdge[]): SandboxEdge[] => [...out].sort((a, b) => a.to.localeCompare(b.to));
  const sumOut = (out: SandboxEdge[]): number => out.reduce((a, e) => a + e.prob, 0);

  it('линейный: S1→SINK ⇒ S1→{new:0.5, SINK:0.5}, new→SINK 1.0; сеть валидна', () => {
    const next = addBranch(defaultSandboxNet(), 'S1');
    expect(errorsOf(next)).toEqual([]);
    const s1 = next.stations.find((s) => s.id === 'S1')!;
    const nova = next.stations.find((s) => s.id !== 'S1')!;
    expect(nova.id).toBe('S2'); // freshId
    expect(sortOut(s1.out)).toEqual([{ to: 'S2', prob: 0.5 }, { to: 'SINK', prob: 0.5 }]);
    expect(nova.out).toEqual([{ to: 'SINK', prob: 1 }]); // the parent's former out in full
    // defaults of the new one — as in addStation:
    expect(nova.serviceMean).toBe(1);
    expect(nova.serviceCv).toBe(1);
    expect(nova.servers).toBe(1);
  });

  it('несколько out у родителя: прежние prob × 0.5, новая копирует весь набор', () => {
    const next = addBranch(splitNet(), 'S0'); // S0 → {A:0.3, B:0.7}
    expect(errorsOf(next)).toEqual([]);
    const s0 = next.stations.find((s) => s.id === 'S0')!;
    const nova = next.stations.find((s) => !['S0', 'A', 'B'].includes(s.id))!;
    expect(sortOut(s0.out)).toEqual([
      { to: 'A', prob: expect.closeTo(0.15, 9) },
      { to: 'B', prob: expect.closeTo(0.35, 9) },
      { to: nova.id, prob: expect.closeTo(0.5, 9) },
    ]);
    // a mutant (the new one sends only to the first target) would fail toEqual of the full set:
    expect(sortOut(nova.out)).toEqual([{ to: 'A', prob: 0.3 }, { to: 'B', prob: 0.7 }]);
    expect(sumOut(s0.out)).toBeCloseTo(1, 9);
    expect(sumOut(nova.out)).toBeCloseTo(1, 9);
  });

  it('rework-петля у родителя: петля делится ×0.5, новая копирует петлю как есть', () => {
    const next = addBranch(reworkNet(), 'S2'); // S2 → {S1:0.2, SINK:0.8}
    expect(errorsOf(next)).toEqual([]);
    const s2 = next.stations.find((s) => s.id === 'S2')!;
    const nova = next.stations.find((s) => !['S1', 'S2'].includes(s.id))!;
    expect(sortOut(s2.out)).toEqual([
      { to: 'S1', prob: expect.closeTo(0.1, 9) },
      { to: nova.id, prob: expect.closeTo(0.5, 9) },
      { to: 'SINK', prob: expect.closeTo(0.4, 9) },
    ]);
    expect(sortOut(nova.out)).toEqual([
      { to: 'S1', prob: expect.closeTo(0.2, 9) },
      { to: 'SINK', prob: expect.closeTo(0.8, 9) },
    ]);
    expect(sumOut(s2.out)).toBeCloseTo(1, 9);
    expect(sumOut(nova.out)).toBeCloseTo(1, 9);
  });

  it('В2 (утро 29.09): политика повторов едет с ребром — и у родителя, и у копии; self-петля копии — на себя', () => {
    const retry = { maxAttempts: 3, backoff: { kind: 'const' as const, delay: 2 } };
    const base = reworkNet();
    const s2 = base.stations.find((s) => s.id === 'S2')!;
    s2.out = [
      { to: 'S1', prob: 0.2, retry: { ...retry, backoff: { ...retry.backoff } } },
      { to: 'S2', prob: 0.1, retry: { maxAttempts: 2 } },
      { to: 'SINK', prob: 0.7 },
    ];
    const next = addBranch(base, 'S2');
    expect(errorsOf(next)).toEqual([]);
    const p = next.stations.find((s) => s.id === 'S2')!;
    const nova = next.stations.find((s) => !['S1', 'S2'].includes(s.id))!;
    const r = (st: typeof p, to: string) => st.out.find((e) => e.to === to)?.retry;
    expect(r(p, 'S1')).toEqual(retry);
    expect(r(p, 'S2')).toEqual({ maxAttempts: 2 });
    expect(r(p, 'SINK')).toBeUndefined();
    expect(r(p, nova.id)).toBeUndefined();
    expect(r(nova, 'S1')).toEqual(retry);
    expect(r(nova, nova.id)).toEqual({ maxAttempts: 2 });
    expect(r(nova, 'S2')).toBeUndefined();
    // the copy is its own: editing retries on the copy touches neither the parent nor the original network
    r(nova, 'S1')!.maxAttempts = 5;
    (r(nova, 'S1')!.backoff as { delay: number }).delay = 99;
    expect(r(p, 'S1')).toEqual(retry);
    expect(s2.out[0]!.retry).toEqual(retry);
  });

  it('операции цепочкой: после КАЖДОЙ валидно и Σprob=1 на всех станциях', () => {
    let net = defaultSandboxNet();
    for (let k = 0; k < 2; k++) {
      net = addBranch(net, 'S1');
      expect(errorsOf(net)).toEqual([]);
      for (const st of net.stations) expect(sumOut(st.out)).toBeCloseTo(1, 9);
    }
  });

  it('несуществующий родитель → та же сеть (тот же объект, без клона)', () => {
    const net = defaultSandboxNet();
    expect(addBranch(net, 'NOPE')).toBe(net);
  });

  it('store.addBranch: выбирает новую станцию и сбрасывает result', () => {
    useSandboxStore.getState().reset();
    useSandboxStore.setState({ result: FAKE_RESULT });
    useSandboxStore.getState().addBranch('S1');
    const st = useSandboxStore.getState();
    expect(st.result).toBeNull(); // the topology changed → the run is stale
    expect(st.net.stations.map((s) => s.id)).toEqual(['S1', 'S2']);
    expect(st.selectedId).toBe('S2');
  });
});

/* ── merging with the trainer ──────────────────────────────────────── */

describe('Ф19-3: taskToSandboxNet / loadFromTask', () => {
  const task0 = CURATED[0]!; // t1-little-cafe: BAR → OUT (the task's sink ≠ 'SINK')

  beforeEach(() => {
    useSandboxStore.getState().reset();
    // adding replications for precision is not the subject here: with it the store run takes ~4 s and under load exceeds the 15 s limit
    useSandboxStore.setState({ autoPrecision: false });
  });

  it('CURATED[0]: сеть валидна; λ/cv из demand; route из source; сток задачи → SINK', () => {
    const net = taskToSandboxNet(task0, fullConfig(task0));
    expect(errorsOf(net)).toEqual([]);
    expect(net.source.lambda).toBe(task0.demand.lambda);
    expect(net.source.cv).toBe(task0.demand.cv);
    expect(net.source.route).toBe(task0.source.route);
    expect(net.stations.map((s) => s.id)).toEqual(task0.stations.map((s) => s.id));
    // the build-network convention: out.to outside the stations ('OUT' in curated tasks) = sink → mapped to 'SINK'.
    // a mutant (carrying 'OUT' over as is) would give the error "edge to a non-existent node" above.
    const ids = new Set(net.stations.map((s) => s.id));
    for (const st of net.stations) {
      for (const e of st.out) expect(e.to === 'SINK' || ids.has(e.to)).toBe(true);
    }
    expect(net.stations.some((st) => st.out.some((e) => e.to === 'SINK'))).toBe(true);
  });

  it('servers — из Config (фактическое решение игрока), не servers.min задачи', () => {
    const st0 = task0.stations[0]!;
    expect(st0.servers.max).toBeGreaterThan(st0.servers.min); // otherwise the test distinguishes nothing
    const cfg = fullConfig(task0, { servers: { [st0.id]: st0.servers.max } });
    const net = taskToSandboxNet(task0, cfg);
    expect(net.stations.find((s) => s.id === st0.id)!.servers).toBe(st0.servers.max);
  });

  it('buffer → inputCap из config.buffer; станция без buffer — без cap (∞)', () => {
    const bt = CURATED.find((t) => t.stations.some((s) => s.buffer))!; // t1-buffer-ward
    const bSt = bt.stations.find((s) => s.buffer)!;
    const noBufSt = bt.stations.find((s) => !s.buffer)!;
    const cfg = fullConfig(bt, { buffer: { [bSt.id]: 3 } });
    const net = taskToSandboxNet(bt, cfg);
    expect(net.stations.find((s) => s.id === bSt.id)!.inputCap).toBe(3);
    expect(net.stations.find((s) => s.id === noBufSt.id)!.inputCap).toBeUndefined();
    expect(errorsOf(net)).toEqual([]);
  });

  it('прогон загруженной сети (toNetworkCfg + @ops/core) не падает; ρ в разумных пределах', () => {
    const net = taskToSandboxNet(task0, fullConfig(task0));
    const reps = replicate(toNetworkCfg(net), { seed: 42, R: 2, warmup: 500, horizon: 4_000 });
    expect(reps.length).toBe(2);
    const st0 = net.stations[0]!;
    const rho = reps.reduce((a, r) => a + (r.stations.find((x) => x.id === st0.id)?.rho ?? 0), 0) / reps.length;
    // t1-little-cafe at servers.min: λ=0.8, τ=1, c=1 → ρ≈0.8 — the bottleneck is in (0, 1):
    expect(rho).toBeGreaterThan(0.5);
    expect(rho).toBeLessThan(1);
  });

  it('store.loadFromTask: сброс result/positions, origin заполнен; run работает; reset чистит origin', async () => {
    useSandboxStore.setState({ result: FAKE_RESULT, positions: { S1: { x: 1, y: 2 } } });
    useSandboxStore.getState().loadFromTask(task0, fullConfig(task0));
    const st = useSandboxStore.getState();
    expect(st.result).toBeNull();
    expect(st.positions).toEqual({});
    expect(st.origin).toEqual({
      // deliberate: + modified:false
      taskId: task0.id, title: task0.title, sloP95: task0.slo.p95LeadTime, budget: task0.budget, modified: false,
    });
    expect(st.net.stations.map((s) => s.id)).toEqual(task0.stations.map((s) => s.id));
    expect(st.selectedId).toBe(task0.stations[0]!.id);
    // running the loaded network through the store does not fail and gives a result:
    // (deliberate: run became async)
    await useSandboxStore.getState().run();
    expect(useSandboxStore.getState().result).not.toBeNull();
    // "↺ Reset" breaks the link with the task:
    useSandboxStore.getState().reset();
    expect(useSandboxStore.getState().origin).toBeNull();
  });
});

/* ── BUILDER AUDIT (second wave, 8 findings) ────────────────────────── */

describe('конструктор-аудит-1 (HIGH): бюджет событий + чанкованный run', () => {
  beforeEach(() => {
    useSandboxStore.getState().reset();
  });

  it('estimateEventCount: M/M/1 = λ·horizon·2·R; rework учитывает Σv (петли)', () => {
    // M/M/1: Σv=1 → (1+1) = 2
    expect(estimateEventCount(defaultSandboxNet(), 8_000, 5)).toBeCloseTo(0.8 * 8_000 * 2 * 5, 6); // 64 000
    // rework: v(S1)=v(S2)=1.25 → (1+2.5)=3.5 — a mutant without visitRatios would give ×3
    expect(estimateEventCount(reworkNet(), 1_000, 2)).toBeCloseTo(0.4 * 1_000 * 3.5 * 2, 6); // 2 800
  });

  it('validateSandbox({horizon,replications}): λ=10000 → error «слишком тяжёлая» (прогон блокируется)', () => {
    const net = defaultSandboxNet();
    net.source.lambda = 10_000; // 10000·8000·2·5 = 8·10⁸ >> 2·10⁶
    const errs = validateSandbox(net, { horizon: 8_000, replications: 5 }).filter((i) => i.severity === 'error');
    // a mutant (no budget check) would give 0 errors — a tab freeze for minutes:
    expect(errs.some((e) => e.text.includes('слишком тяжёлая'))).toBe(true);
    // structural validation WITHOUT run parameters does not block (backward compatibility):
    expect(errorsOf(net)).toEqual([]);
    // a light network passes with parameters too:
    expect(validateSandbox(defaultSandboxNet(), { horizon: 8_000, replications: 5 })
      .filter((i) => i.severity === 'error')).toEqual([]);
  });

  it('store.run (async, чанками): БИТ-В-БИТ = прежний синхронный replicate-путь; running переключается', async () => {
    useSandboxStore.setState({ autoPrecision: false }); // a lock on the "exactly R replications" path (adding for precision is separate)
    const p = useSandboxStore.getState().run();
    // running was set BEFORE completion (the previous synchronous path did not yield a frame):
    expect(useSandboxStore.getState().running).toBe(true);
    await p;
    expect(useSandboxStore.getState().running).toBe(false);
    const res = useSandboxStore.getState().result;
    expect(res).not.toBeNull();
    // the reference of the PREVIOUS path: replicate(cfg, {seed, R, ...}) + mean — the seeding of
    // simulate(cfg, {seed, replication: r}) must match bit for bit (toBe, not closeTo):
    const reps = replicate(toNetworkCfg(defaultSandboxNet()), {
      seed: SANDBOX_DEFAULTS.seed, R: SANDBOX_DEFAULTS.replications,
      warmup: SANDBOX_DEFAULTS.warmup, horizon: SANDBOX_DEFAULTS.horizon,
    });
    const avg = (xs: number[]): number => xs.reduce((a, b) => a + b, 0) / xs.length;
    expect(res!.leadP95).toBe(avg(reps.map((r) => r.leadP95)));
    expect(res!.leadP50).toBe(avg(reps.map((r) => r.leadP50)));
    expect(res!.throughput).toBe(avg(reps.map((r) => r.throughput)));
    expect(res!.perStation[0]!.wq).toBe(avg(reps.map((r) => r.stations[0]!.Wq)));
    // pinning the numbers (determinism at seed=42, M/M/1 λ=0.8): a change in chunk seeding would break it
    expect([res!.leadP95, res!.throughput]).toMatchInlineSnapshot(`
      [
        15.516338102025282,
        0.7959142857142857,
      ]
    `);
  });

  it('store.run: правка сети ВО ВРЕМЯ чанкованного прогона → результат отброшен, не ложь про новую сеть', async () => {
    const p = useSandboxStore.getState().run();
    useSandboxStore.getState().updateStation('S1', { serviceMean: 2 }); // between chunks
    await p;
    expect(useSandboxStore.getState().result).toBeNull();
    expect(useSandboxStore.getState().message).toContain('изменилась во время прогона');
  });
});

describe('конструктор-аудит-2 (MED): sandboxLayoutPositions — недостижимые ПОСЛЕ фикспойнта BFS', () => {
  it('репро: массив [C,B,A], цепочка A→B→C→SINK → слои 0/1/2, x монотонно (мутант дал бы x(C)=x(A)=250)', () => {
    const net: SandboxNet = {
      source: { lambda: 0.5, cv: 1, route: 'A' },
      stations: [
        { id: 'C', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'B', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'C', prob: 1 }] },
        { id: 'A', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'B', prob: 1 }] },
      ],
    };
    const pos = sandboxLayoutPositions(net);
    // a mutant (the branch "detached → layer 0" INSIDE the while) assigned C layer 0 before
    // the BFS wave arrived: x(C)=250=x(A); the fix keeps C in its honest layer 2 (x=670):
    expect(pos['A']!.x).toBe(40 + 1 * 210); // layer 0 → 250
    expect(pos['B']!.x).toBe(40 + 2 * 210); // layer 1 → 460
    expect(pos['C']!.x).toBe(40 + 3 * 210); // layer 2 → 670
    expect(pos['SINK']!.x).toBeGreaterThan(pos['C']!.x);
  });

  it('реально отвязанная станция (невалидная сеть) всё же видима — слой 0', () => {
    const net = tandem3();
    net.stations[0]!.out = [{ to: 'S3', prob: 1 }]; // S2 is detached
    const pos = sandboxLayoutPositions(net);
    expect(pos['S2']).toBeDefined();
    expect(pos['S2']!.x).toBe(40 + 1 * 210); // layer 0
  });
});

describe('конструктор-аудит-3 (MED): taskToSandboxNet — станция задачи с зарезервированным id', () => {
  it('станция id=SINK → переименована в SINK_1 (label «SINK (из задачи)»), сеть валидна, config по старому id', () => {
    const t = structuredClone(CURATED[0]) as Task; // t1-little-cafe: BAR → OUT
    t.stations[0]!.id = 'SINK';
    t.source.route = 'SINK';
    const cfg = fullConfig(t); // servers are keyed by 'SINK' (the task's original id)
    const net = taskToSandboxNet(t, cfg);
    // a mutant (without the rename) would give the error "id SINK is reserved" — a permanent dead end:
    expect(errorsOf(net)).toEqual([]);
    const st = net.stations.find((s) => s.id === 'SINK_1');
    expect(st).toBeDefined();
    expect(st!.label).toBe('SINK (из задачи)');
    expect(st!.servers).toBe(cfg.servers['SINK']); // the player's config is not lost
    expect(st!.out).toEqual([{ to: 'SINK', prob: 1 }]); // the task's sink ('OUT') → SANDBOX_SINK
    expect(sourceRoute(net)).toBe('SINK_1'); // route is rewritten
  });

  it('рёбра ДРУГИХ станций в переименованную переписываются (TRIAGE→WARD, WARD→SINK_1)', () => {
    const t = structuredClone(CURATED.find((x) => x.id === 't1-buffer-ward')!) as Task; // TRIAGE → WARD → OUT
    t.stations[1]!.id = 'SINK'; // WARD → 'SINK'
    t.stations[0]!.out = [{ to: 'SINK', prob: 1 }];
    const cfg = fullConfig(t, { buffer: { SINK: 3 } });
    const net = taskToSandboxNet(t, cfg);
    expect(errorsOf(net)).toEqual([]);
    expect(net.stations.map((s) => s.id)).toEqual(['TRIAGE', 'SINK_1']);
    // the TRIAGE edge points to the RENAMED station, not to the sink:
    expect(net.stations.find((s) => s.id === 'TRIAGE')!.out).toEqual([{ to: 'SINK_1', prob: 1 }]);
    // buffer from config is also keyed by the original id:
    expect(net.stations.find((s) => s.id === 'SINK_1')!.inputCap).toBe(3);
  });

  it('обычные задачи (без конфликтных id) — без переименований (регрессия)', () => {
    const t = CURATED[0]!;
    const net = taskToSandboxNet(t, fullConfig(t));
    expect(net.stations.map((s) => s.id)).toEqual(t.stations.map((s) => s.id));
    expect(net.stations.every((s) => s.label === undefined)).toBe(true);
  });
});

describe('конструктор-аудит-4 (MED): sloRepsOk — per-replication счёт вместо лживого ✅/❌', () => {
  beforeEach(() => {
    useSandboxStore.getState().reset();
    // adding replications for precision is not the subject here: with it the store run takes ~4 s and under load exceeds the 15 s limit
    useSandboxStore.setState({ autoPrecision: false });
  });

  it('k/R считается по репликациям (SLO между 2-й и 3-й порядковой p95 → ровно 2/5)', async () => {
    // reference p95 of the replications of the same run (replicate ≡ the chunked run bit for bit):
    const reps = replicate(toNetworkCfg(defaultSandboxNet()), {
      seed: SANDBOX_DEFAULTS.seed, R: 5, warmup: SANDBOX_DEFAULTS.warmup, horizon: SANDBOX_DEFAULTS.horizon,
    });
    const p95s = reps.map((r) => r.leadP95).sort((a, b) => a - b);
    expect(p95s[1]).not.toBe(p95s[2]); // otherwise the threshold distinguishes nothing
    const slo = (p95s[1]! + p95s[2]!) / 2;
    useSandboxStore.setState({ origin: { taskId: 't', title: 'т', sloP95: slo, budget: 0, modified: false }, autoPrecision: false });
    await useSandboxStore.getState().run();
    const res = useSandboxStore.getState().result!;
    // a mutant (a binary mean(p95) criterion) does not produce k at all; k must be exactly 2:
    expect(res.sloRepsOk).toBe(2);
    expect(res.replications).toBe(5);
  });

  it('без origin sloRepsOk === null (нечего сравнивать)', async () => {
    await useSandboxStore.getState().run();
    expect(useSandboxStore.getState().result!.sloRepsOk).toBeNull();
  });
});

describe('конструктор-аудит-5 (MED): origin.modified — плашка «из задачи» не лжёт', () => {
  const task0 = CURATED[0]!;
  beforeEach(() => {
    useSandboxStore.getState().reset();
  });

  it('loadFromTask → modified=false; addStation → modified=true', () => {
    useSandboxStore.getState().loadFromTask(task0, fullConfig(task0));
    expect(useSandboxStore.getState().origin!.modified).toBe(false);
    useSandboxStore.getState().addStation(null);
    // a mutant (origin untouched in withNet) would leave false — the badge would lie:
    expect(useSandboxStore.getState().origin!.modified).toBe(true);
  });

  it('параметрические правки (setSource/updateStation/setEdge) тоже ставят modified', () => {
    useSandboxStore.getState().loadFromTask(task0, fullConfig(task0));
    useSandboxStore.getState().setSource({ lambda: 1.1 });
    expect(useSandboxStore.getState().origin!.modified).toBe(true);
  });

  it('setLabel / setPosition — косметика: modified НЕ ставится', () => {
    useSandboxStore.getState().loadFromTask(task0, fullConfig(task0));
    const first = useSandboxStore.getState().net.stations[0]!.id;
    useSandboxStore.getState().setLabel(first, 'касса');
    useSandboxStore.getState().setPosition(first, { x: 1, y: 2 });
    expect(useSandboxStore.getState().origin!.modified).toBe(false);
  });
});

describe('конструктор-аудит-7 (LOW): setPosition — гард незнакомых id', () => {
  beforeEach(() => {
    useSandboxStore.getState().reset();
  });

  it('GHOST игнорируется (нет ghost-ключа); SRC/SINK/станции двигаются', () => {
    useSandboxStore.getState().setPosition('GHOST', { x: 1, y: 2 });
    // a mutant (without the guard) would accumulate the GHOST key in positions:
    expect(useSandboxStore.getState().positions).not.toHaveProperty('GHOST');
    useSandboxStore.getState().setPosition('SRC', { x: 3, y: 4 });
    useSandboxStore.getState().setPosition('SINK', { x: 5, y: 6 });
    useSandboxStore.getState().setPosition('S1', { x: 7, y: 8 });
    expect(useSandboxStore.getState().positions).toEqual({
      SRC: { x: 3, y: 4 }, SINK: { x: 5, y: 6 }, S1: { x: 7, y: 8 },
    });
  });
});

describe('конструктор-аудит-8 (LOW): addBranch — self-петля родителя у копии крутится на СЕБЯ', () => {
  it('S1→{S1:.3,SINK:.7} + ветка ⇒ S1:{S1:.15,S2:.5,SINK:.35}, S2:{S2:.3,SINK:.7}; Σ=1', () => {
    const net: SandboxNet = {
      source: { lambda: 0.5, cv: 1 },
      stations: [
        { id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'S1', prob: 0.3 }, { to: 'SINK', prob: 0.7 }] },
      ],
    };
    const next = addBranch(net, 'S1');
    expect(errorsOf(next)).toEqual([]);
    const sortOut = (out: SandboxEdge[]): SandboxEdge[] => [...out].sort((a, b) => a.to.localeCompare(b.to));
    const s1 = next.stations.find((s) => s.id === 'S1')!;
    const s2 = next.stations.find((s) => s.id === 'S2')!;
    expect(sortOut(s1.out)).toEqual([
      { to: 'S1', prob: expect.closeTo(0.15, 9) },
      { to: 'S2', prob: expect.closeTo(0.5, 9) },
      { to: 'SINK', prob: expect.closeTo(0.35, 9) },
    ]);
    // a mutant (copying the loop onto the PARENT) would give S2.out = {S1:.3, SINK:.7} — toEqual kills it:
    expect(sortOut(s2.out)).toEqual([
      { to: 'S2', prob: expect.closeTo(0.3, 9) },
      { to: 'SINK', prob: expect.closeTo(0.7, 9) },
    ]);
    expect(s1.out.reduce((a, e) => a + e.prob, 0)).toBeCloseTo(1, 9);
    expect(s2.out.reduce((a, e) => a + e.prob, 0)).toBeCloseTo(1, 9);
  });

  it('back-edge ОТ ДРУГОЙ станции (rework S2→S1) — прежнее поведение не тронуто (регрессия Ф19-2)', () => {
    const next = addBranch(reworkNet(), 'S2'); // S2 → {S1:0.2, SINK:0.8}; S1 ≠ parent
    const nova = next.stations.find((s) => !['S1', 'S2'].includes(s.id))!;
    // the copy points to S1 (a foreign station), NOT to itself:
    expect([...nova.out].sort((a, b) => a.to.localeCompare(b.to))).toEqual([
      { to: 'S1', prob: expect.closeTo(0.2, 9) },
      { to: 'SINK', prob: expect.closeTo(0.8, 9) },
    ]);
  });
});

/* ── presets ───────────────────────────────────────── */

describe('Ф20-б: SANDBOX_PRESETS', () => {
  it('5 пресетов с уникальными id; каждый make() даёт валидную сеть', () => {
    expect(SANDBOX_PRESETS.length).toBe(5); // +1: "Retry storm →DLQ"
    expect(new Set(SANDBOX_PRESETS.map((p) => p.id)).size).toBe(5);
    for (const p of SANDBOX_PRESETS) {
      expect(errorsOf(p.make())).toEqual([]);
    }
  });

  it('make() детерминирован: два вызова дают структурно одинаковую сеть, но разные объекты', () => {
    for (const p of SANDBOX_PRESETS) {
      const a = p.make();
      const b = p.make();
      expect(b).toEqual(a);
      expect(b).not.toBe(a); // no shared mutable reference
    }
  });

  it('содержимое по ТЗ: Тандем×3 (3 станции), Сплит 50/50, Rework 20%, Пул M/M/3', () => {
    const byId = (id: string) => SANDBOX_PRESETS.find((p) => p.id === id)!.make();
    expect(byId('preset-tandem3').stations.length).toBe(3);
    const split = byId('preset-split-5050').stations[0]!;
    expect([...split.out].map((e) => e.prob).sort()).toEqual([0.5, 0.5]);
    const rw = byId('preset-rework-20');
    expect(visitRatios(rw)['S1']).toBeCloseTo(1 / (1 - 0.2), 6); // the 20% loop really exists
    const pool = byId('preset-pool-mm3').stations[0]!;
    expect(pool.servers).toBe(3);
  });

  it('store.applyPreset кладёт сеть и сбрасывает result', () => {
    useSandboxStore.getState().reset();
    useSandboxStore.setState({ result: FAKE_RESULT });
    useSandboxStore.getState().applyPreset('preset-tandem3');
    expect(useSandboxStore.getState().result).toBeNull();
    expect(useSandboxStore.getState().net.stations.map((s) => s.id)).toEqual(['S1', 'S2', 'S3']);
  });
});

/* ── JSON export/import ───────────────────────────── */

describe('Ф20-в: exportSandbox / importSandbox', () => {
  it('round-trip: import(export(net, positions)) → те же данные', () => {
    const net = splitNet();
    const positions = { S0: { x: 1, y: 2 }, SINK: { x: 700, y: 40 } };
    const { net: net2, positions: pos2 } = importSandbox(exportSandbox(net, positions));
    expect(net2).toEqual(net);
    expect(pos2).toEqual(positions);
  });

  it('битый JSON → понятная ошибка, не крэш', () => {
    expect(() => importSandbox('{оборванный')).toThrow(/не JSON/);
    expect(() => importSandbox('42')).toThrow(/объект/);
    expect(() => importSandbox('{"foo": 1}')).toThrow(/source/);
    expect(() => importSandbox('{"net": {"source": {"lambda": "x", "cv": 1}, "stations": []}}')).toThrow(/числами/);
  });

  it('структурно битая сеть отклоняется через validateSandbox (Σprob≠1)', () => {
    const bad = splitNet();
    bad.stations[0]!.out = [{ to: 'A', prob: 0.3 }, { to: 'B', prob: 0.3 }]; // Σ=0.6
    expect(() => importSandbox(exportSandbox(bad))).toThrow(/Σprob/);
  });

  it('чужие поля отбрасываются, мусорные позиции фильтруются', () => {
    const raw = JSON.parse(exportSandbox(defaultSandboxNet(), { S1: { x: 5, y: 6 } })) as Record<string, unknown>;
    (raw as Record<string, unknown>)['__proto__polution'] = { evil: true };
    (raw['net'] as Record<string, unknown>)['hack'] = 'ignored';
    (raw['positions'] as Record<string, unknown>)['BAD'] = { x: 'nope' };
    const { net, positions } = importSandbox(JSON.stringify(raw));
    expect(net).toEqual(defaultSandboxNet());
    expect(positions).toEqual({ S1: { x: 5, y: 6 } }); // BAD is discarded
  });

  it('принимает и голый SandboxNet (без обёртки {net})', () => {
    const { net } = importSandbox(JSON.stringify(tandem3()));
    expect(net).toEqual(tandem3());
  });

  it('store.importJson: битый текст → message «⛔ Импорт отклонён», сеть не тронута', () => {
    useSandboxStore.getState().reset();
    const before = useSandboxStore.getState().net;
    useSandboxStore.getState().importJson('{битый');
    expect(useSandboxStore.getState().net).toBe(before); // unchanged
    expect(useSandboxStore.getState().message).toContain('⛔ Импорт отклонён');
    // valid text loads:
    useSandboxStore.getState().importJson(exportSandbox(tandem3()));
    expect(useSandboxStore.getState().net.stations.length).toBe(3);
  });
});

/* ── undo ──────────────────────────────────────────── */

describe('Ф20-г: undo-стек', () => {
  beforeEach(() => {
    useSandboxStore.getState().reset();
  });

  it('undo возвращает предыдущую сеть и инвалидирует result', () => {
    useSandboxStore.getState().updateStation('S1', { serviceMean: 2 });
    useSandboxStore.getState().updateStation('S1', { serviceMean: 3 });
    useSandboxStore.setState({ result: FAKE_RESULT });
    useSandboxStore.getState().undo();
    // a mutant (undo without invalidation) would keep result — then the numbers lie about the network:
    expect(useSandboxStore.getState().result).toBeNull();
    expect(useSandboxStore.getState().net.stations[0]!.serviceMean).toBe(2);
    useSandboxStore.getState().undo();
    expect(useSandboxStore.getState().net.stations[0]!.serviceMean).toBe(1);
    // the stack is empty → a message, the network does not change:
    useSandboxStore.getState().undo();
    expect(useSandboxStore.getState().net.stations[0]!.serviceMean).toBe(1);
    expect(useSandboxStore.getState().message).toContain('нечего');
  });

  it('стек ограничен UNDO_MAX=20 (25 правок → 20 в стеке)', () => {
    for (let k = 1; k <= 25; k++) {
      useSandboxStore.getState().updateStation('S1', { serviceMean: 1 + k });
    }
    expect(useSandboxStore.getState().undoStack.length).toBe(UNDO_MAX);
    // undoing all 20 brings the state to serviceMean=1+5 (the first 5 were evicted):
    for (let k = 0; k < UNDO_MAX; k++) useSandboxStore.getState().undo();
    expect(useSandboxStore.getState().net.stations[0]!.serviceMean).toBe(6);
    expect(useSandboxStore.getState().undoStack.length).toBe(0);
  });

  it('позиции НЕ откатываются (косметика); удалённый selectedId переназначается', () => {
    const net = tandem3();
    useSandboxStore.setState({ net, issues: validateSandbox(net), result: null, undoStack: [] });
    useSandboxStore.getState().setPosition('S2', { x: 9, y: 9 });
    useSandboxStore.getState().addStation('S3'); // pushes tandem3 onto the stack; S4 appeared
    useSandboxStore.getState().select('S4');
    useSandboxStore.getState().undo(); // S4 is gone
    expect(useSandboxStore.getState().net.stations.map((s) => s.id)).toEqual(['S1', 'S2', 'S3']);
    expect(useSandboxStore.getState().positions['S2']).toEqual({ x: 9, y: 9 }); // the position is alive
    expect(useSandboxStore.getState().selectedId).toBe('S1'); // does not hang on a ghost
  });

  it('reset очищает undo-стек', () => {
    useSandboxStore.getState().updateStation('S1', { serviceMean: 2 });
    expect(useSandboxStore.getState().undoStack.length).toBeGreaterThan(0);
    useSandboxStore.getState().reset();
    expect(useSandboxStore.getState().undoStack).toEqual([]);
  });
});

/* ── persisting networks ─────────────────────────────────── */

describe('Ф20-а: 💾 мои сети (store-обвязка; IndexedDB в node недоступен)', () => {
  beforeEach(() => {
    useSandboxStore.getState().reset();
  });

  it('saveNet с пустым именем отклоняется без обращения к БД', async () => {
    await useSandboxStore.getState().saveNet('   ');
    expect(useSandboxStore.getState().message).toContain('имя');
  });

  it('saveNet/loadNet/deleteNet/refreshNets в среде без IndexedDB не кидают (ошибка → message)', async () => {
    // In the browser this is Dexie put/get/delete (a round trip cannot be checked by hand
    // here); we pin the robustness contract:
    // no unhandled reject, the failure goes into message.
    await expect(useSandboxStore.getState().saveNet('тест')).resolves.toBe(false); // the refusal is reported by the result
    expect(useSandboxStore.getState().message.startsWith('⚠')).toBe(true);
    await expect(useSandboxStore.getState().loadNet('тест')).resolves.toBeUndefined();
    await expect(useSandboxStore.getState().deleteNet('тест')).resolves.toBeUndefined();
    await expect(useSandboxStore.getState().refreshNets()).resolves.toBeUndefined();
    expect(useSandboxStore.getState().savedNets).toEqual([]);
  });
});

/* ── id '__proto__' — a ban + null-prototype stores ── */

describe('взлом-аудит-5 (MED): id __proto__/constructor/prototype', () => {
  /** A network with a single station with a "built-in" id (built bypassing validation). */
  const evilNet = (id: string): SandboxNet => ({
    source: { lambda: 0.5, cv: 1, route: id },
    stations: [{ id, serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'SINK', prob: 1 }] }],
  });

  it('validateSandbox: служебные id → понятная ошибка «запрещён»', () => {
    for (const bad of ['__proto__', 'constructor', 'prototype']) {
      const errs = errorsOf(evilNet(bad));
      // BEFORE the fix: the network passed validation while visitRatios silently gave NaN
      expect(errs.some((i) => i.text.includes('запрещён'))).toBe(true);
    }
  });

  it('importSandbox отклоняет сеть с id __proto__ (ошибка валидации, не тихий NaN)', () => {
    const json =
      '{"source":{"lambda":0.5,"cv":1,"route":"__proto__"},"stations":[{"id":"__proto__",' +
      '"serviceMean":1,"serviceCv":1,"servers":1,"out":[{"to":"SINK","prob":1}]}]}';
    expect(() => importSandbox(json)).toThrow(/запрещён/);
  });

  it('глубинная защита: visitRatios/effectiveLambda с id __proto__ отдают ЧИСЛА', () => {
    // Object.create(null): writing out['__proto__']=x is an own property,
    // not a prototype substitution. BEFORE the fix: v['__proto__'] === Object.prototype →
    // effectiveLambda = 0.5·Object.prototype = NaN without a single error.
    const net = evilNet('__proto__');
    expect(visitRatios(net)['__proto__']).toBe(1);
    expect(effectiveLambda(net)['__proto__']).toBeCloseTo(0.5, 12);
  });

  it('sandboxLayoutPositions: ключ __proto__ — собственное свойство с конечными XY', () => {
    const pos = sandboxLayoutPositions(evilNet('__proto__'));
    expect(Object.keys(pos)).toContain('__proto__');
    expect(Number.isFinite(pos['__proto__']!.x)).toBe(true);
    expect(Number.isFinite(pos['__proto__']!.y)).toBe(true);
  });

  it('importSandbox: ключ __proto__ в positions пишется как данные, не как прототип', () => {
    const json =
      '{"kind":"ops-architect/sandbox-net","version":1,"net":{"source":{"lambda":0.5,"cv":1},' +
      '"stations":[{"id":"S1","serviceMean":1,"serviceCv":1,"servers":1,"out":[{"to":"SINK","prob":1}]}]},' +
      '"positions":{"__proto__":{"x":1,"y":2}}}';
    const { positions } = importSandbox(json);
    // BEFORE the fix: positions['__proto__']={x,y} replaced the prototype of the local
    // object — the key did not appear in Object.keys, the data was lost
    expect(Object.keys(positions)).toContain('__proto__');
    expect(positions['__proto__']).toEqual({ x: 1, y: 2 });
  });
});

/**
 * RESERVED NAMES — FOR ALL NODES, NOT ONLY STATIONS.
 *
 * The "id is reserved" check lived in the loop over stations, while a road, a fork
 * and a barrier go into the same FLAT list of engine nodes.
 *
 * MEASURED ON CLEAN CODE (before the fix): a network with one station and a road with the id
 * "SINK" gave 0 validation errors, and `toNetworkCfg` gave the nodes
 * `SRC:source | <station>:station | SINK:transit | SINK:sink`, i.e. TWO nodes with
 * one id: the run silently computed the wrong network. The same JSON was silently accepted by
 * `importSandbox` — the input is reachable by hand, through a file import.
 */
describe('аудит 15.09: зарезервированный id у дороги/расщепителя/барьера — ошибка, а не молчание', () => {
  /** One station + a road with the given id; the road leads to the sink. */
  const netWithTransit = (id: string): SandboxNet => ({
    source: { lambda: 0.5, cv: 1, route: 'ЦЕХ' },
    stations: [{ id: 'ЦЕХ', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: id, prob: 1 }] }],
    transits: [{ id, meanTime: 2, cv: 1, out: [{ to: 'SINK', prob: 1 }] }],
  });

  /** A fork and a barrier with the given ids; the branches are stations A and B. */
  const netWithForkJoin = (forkId: string, joinId: string): SandboxNet => ({
    source: { lambda: 0.3, cv: 1, route: 'ПРИЁМ' },
    stations: [
      { id: 'ПРИЁМ', serviceMean: 1, serviceCv: 1, servers: 2, out: [{ to: forkId, prob: 1 }] },
      { id: 'A', serviceMean: 1, serviceCv: 1, servers: 2, out: [{ to: joinId, prob: 1 }] },
      { id: 'B', serviceMean: 1, serviceCv: 1, servers: 2, out: [{ to: joinId, prob: 1 }] },
    ],
    forks: [{ id: forkId, branches: ['A', 'B'] }],
    joins: [{ id: joinId, out: [{ to: 'SINK', prob: 1 }] }],
  });

  it('дорога с id SRC/SINK/DLQ → ошибка «зарезервирован»', () => {
    for (const bad of ['SRC', 'SINK', 'DLQ']) {
      const errs = errorsOf(netWithTransit(bad));
      expect(errs.some((e) => e.text.includes('зарезервирован')), `дорога «${bad}»: ${JSON.stringify(errs)}`).toBe(true);
    }
  });

  it('дорога со служебным именем JS → ошибка «запрещён»', () => {
    for (const bad of ['__proto__', 'constructor', 'toString']) {
      const errs = errorsOf(netWithTransit(bad));
      expect(errs.some((e) => e.text.includes('запрещён')), `дорога «${bad}»: ${JSON.stringify(errs)}`).toBe(true);
    }
  });

  it('расщепитель «SRC» и барьер «DLQ» → по ошибке на каждого (раньше было 0)', () => {
    const errs = errorsOf(netWithForkJoin('SRC', 'DLQ'));
    expect(errs.some((e) => e.text.includes('расщепителя «SRC»')), JSON.stringify(errs)).toBe(true);
    expect(errs.some((e) => e.text.includes('барьера «DLQ»')), JSON.stringify(errs)).toBe(true);
  });

  it('обычные имена узлов остаются валидными (проверка не бьёт по живым сетям)', () => {
    expect(errorsOf(netWithTransit('ДОРОГА'))).toEqual([]);
    expect(errorsOf(netWithForkJoin('РАЗВИЛКА', 'СБОРКА'))).toEqual([]);
  });

  it('importSandbox отклоняет файл с дорогой «SINK», а не принимает сеть с дублем узлов', () => {
    const json = JSON.stringify({
      source: { lambda: 0.5, cv: 1, route: 'ЦЕХ' },
      stations: [{ id: 'ЦЕХ', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'SINK', prob: 1 }] }],
      transits: [{ id: 'SINK', meanTime: 2, cv: 1, out: [{ to: 'SINK', prob: 1 }] }],
    });
    expect(() => importSandbox(json)).toThrow(/зарезервирован/);
  });
});

/** "All or nothing" → local refusals: the descriptive parts of the network. */
describe('импорт сети: описательные части — локально, ядро — целиком', () => {
  const base = (): Record<string, unknown> => JSON.parse(exportSandbox({
    source: { lambda: 0.5, cv: 1, route: 'S1' },
    stations: [
      { id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'S2', prob: 1 }] },
      { id: 'S2', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] },
    ],
    business: { S1: { title: 'Приём' }, S2: { title: 'Выдача' } },
  }, {})) as Record<string, unknown>;
  const net = (f: Record<string, unknown>): Record<string, unknown> => f['net'] as Record<string, unknown>;

  it('битое описание узла — отброшено ОНО, остальные описания и сеть целы', () => {
    const f = base();
    (net(f)['business'] as Record<string, unknown>)['S2'] = { title: 'Выдача', clientVisible: 'yes' };
    const r = importSandbox(JSON.stringify(f));
    expect(r.net.business).toEqual({ S1: { title: 'Приём' } });
    expect(r.warnings).toEqual(['business["S2"]: business["S2"].clientVisible: ожидалось true/false — отброшено']);
    expect(r.net.stations.map((x) => x.id)).toEqual(['S1', 'S2']);
  });

  it('правила запуска управляют симуляцией — ядро: дефект правила — отказ целиком (вопрос владельцу)', () => {
    const f = base();
    net(f)['rules'] = [{ id: 'r1', watch: { kind: 'wip' }, above: 5 }, { id: 'r2', watch: { kind: 'wip' }, above: '80' }];
    expect(() => importSandbox(JSON.stringify(f))).toThrow(/порог срабатывания не число/);
    const g = base();
    net(g)['rules'] = { r1: 1 };
    expect(() => importSandbox(JSON.stringify(g))).toThrow(/ожидался массив правил/);
  });

  it('контроль находки и происхождение с дефектом — отброшены, станция и сеть целы', () => {
    const f = base();
    ((net(f)['stations'] as Array<Record<string, unknown>>)[0]!)['control'] = { findingId: 'f1', kind: 'fix' };
    net(f)['provenance'] = { kind: 'мусор' };
    const r = importSandbox(JSON.stringify(f));
    expect(r.net.stations[0]!.control).toBeUndefined();
    expect(r.net.provenance).toBeUndefined();
    expect(r.warnings[0]).toBe('stations[0] (S1): control — { findingId, kind: prevent | detect | correct } — связь с находкой отброшена');
    expect(r.warnings[1]).toMatch(/^net\.provenance \(происхождение из лога\): .* — отброшено$/);
  });

  it('ядро сети — по-прежнему отказ целиком (вопрос владельцу): станция без serviceMean, ребро в никуда', () => {
    const f = base();
    delete ((net(f)['stations'] as Array<Record<string, unknown>>)[0]!)['serviceMean'];
    expect(() => importSandbox(JSON.stringify(f))).toThrow(/serviceMean/);
    const g = base();
    ((net(g)['stations'] as Array<Record<string, unknown>>)[0]!)['out'] = [{ to: 'NOPE', prob: 1 }];
    expect(() => importSandbox(JSON.stringify(g))).toThrow(/невалидна|NOPE/);
    expect(importSandbox(JSON.stringify(base())).warnings).toEqual([]);
  });

  it('store.importJson: сеть загружена, отброшенное названо в сообщении', () => {
    const f = base();
    (net(f)['business'] as Record<string, unknown>)['S2'] = { title: 'Выдача', clientVisible: 'yes' };
    useSandboxStore.getState().importJson(JSON.stringify(f));
    const m = useSandboxStore.getState().message;
    expect(m).toContain('📥 Импорт: сеть загружена');
    expect(m).toContain('⚠ Сеть: не загружено 1 — business["S2"]: business["S2"].clientVisible: ожидалось true/false — отброшено');
  });
});
