/**
 * Runs THIS engine (packages/core/src/sim.ts) on the shared spec scenarios.json.
 *
 * Run (from the repository root):
 *   node --experimental-strip-types --import ./tools/crossval/ts_register.mjs tools/crossval/run_ts.ts
 *
 * Nothing is mocked or rewritten: it uses exactly the simulate() function that ships in the project.
 * Output: out/ts_results.json — per metric, an array of R numbers (one per replication).
 * It also exports closed-form values from @ops/analytic — compare.py checks them against
 * independently written Python formulas (the route "TS analytics ≡ Py analytics").
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { simulate, type NetworkCfg, type RunResult } from '../../packages/core/src/sim.ts';
import { mm1, mmc, mmck, pollaczekKhinchineWq, erlangC } from '../../packages/analytic/src/queues.ts';
import { cobhamWq, type PriorityClass } from '../../packages/analytic/src/priority.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = join(HERE, 'out');

interface Scenario {
  id: string;
  group: string;
  title: string;
  warmup: number;
  horizon: number;
  closed_form: Record<string, number | string> | null;
  metrics: string[];
  net: NetworkCfg;
}
interface Spec {
  R: number;
  seed_ts: number;
  seed_py: number;
  scenarios: Scenario[];
}

const spec: Spec = JSON.parse(readFileSync(join(HERE, 'scenarios.json'), 'utf8'));

/* ── arguments: --R N (override the number of replications), --only ID, --out FILE ── */
const argv = process.argv.slice(2);
const argOf = (name: string): string | undefined => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};
const rArg = argOf('--R');
if (rArg) spec.R = Number(rArg);
const onlyArg = argOf('--only');
if (onlyArg) spec.scenarios = spec.scenarios.filter((s) => s.id === onlyArg);
const outFile = argOf('--out') ?? 'ts_results.json';
const seedArg = argOf('--seed');
if (seedArg) spec.seed_ts = Number(seedArg);

/**
 * Extracts a metric by key: `<station>.<field>`, `<join>.<field>`,
 * `<join>.branchSojournMean[i]` or a top-level field.
 */
function pick(r: RunResult, key: string): number {
  if (key === 'lossFraction') return r.arrivals > 0 ? r.dropped / r.arrivals : 0;
  const dot = key.indexOf('.');
  if (dot < 0) {
    const v = (r as unknown as Record<string, unknown>)[key];
    if (typeof v !== 'number') throw new Error(`run_ts: нет числовой метрики «${key}»`);
    return v;
  }
  const nodeId = key.slice(0, dot);
  const field = key.slice(dot + 1);
  const st = r.stations.find((s) => s.id === nodeId);
  if (st) {
    // a CLASS metric — `A.cls[VIP].Wq`
    const cm = /^cls\[([^\]]+)\]\.(\w+)$/.exec(field);
    if (cm) {
      const bc = st.byClass?.find((x) => x.id === cm[1]);
      if (!bc) throw new Error(`run_ts: у станции ${nodeId} нет класса «${cm[1]}»`);
      const v = (bc as unknown as Record<string, unknown>)[cm[2]!];
      if (typeof v !== 'number') throw new Error(`run_ts: нет числового поля «${cm[2]}» у класса ${cm[1]}`);
      return v;
    }
    const v = (st as unknown as Record<string, unknown>)[field];
    if (typeof v !== 'number') throw new Error(`run_ts: нет числового поля «${field}» у станции ${nodeId}`);
    return v;
  }
  const j = r.joins?.find((x) => x.id === nodeId);
  if (j) {
    const m = /^branchSojournMean\[(\d+)\]$/.exec(field);
    if (m) {
      const v = j.branchSojournMean[Number(m[1])];
      if (typeof v !== 'number') throw new Error(`run_ts: у барьера ${nodeId} нет ветви ${m[1]}`);
      return v;
    }
    const v = (j as unknown as Record<string, unknown>)[field];
    if (typeof v !== 'number') throw new Error(`run_ts: нет числового поля «${field}» у барьера ${nodeId}`);
    return v;
  }
  throw new Error(`run_ts: нет узла «${nodeId}» (метрика ${key})`);
}

const t0 = Date.now();
const results: Record<string, Record<string, number[]>> = {};

for (const sc of spec.scenarios) {
  const cols: Record<string, number[]> = {};
  for (const m of sc.metrics) cols[m] = [];
  for (let rep = 0; rep < spec.R; rep++) {
    const r = simulate(sc.net, {
      seed: spec.seed_ts,
      replication: rep,
      warmup: sc.warmup,
      horizon: sc.horizon,
    });
    for (const m of sc.metrics) cols[m]!.push(pick(r, m));
  }
  results[sc.id] = cols;
  process.stderr.write(`  ts ${sc.id}: R=${spec.R} ok\n`);
}

/* ── closed forms from @ops/analytic — to cross-check against the independent Python route ── */
const analytic: Record<string, Record<string, number>> = {};
for (const sc of spec.scenarios) {
  const cf = sc.closed_form;
  if (!cf) continue;
  const t = cf['type'] as string;
  if (t === 'mm1') {
    const { lambda, mu } = cf as unknown as { lambda: number; mu: number };
    const a = mm1(lambda, mu);
    analytic[sc.id] = { rho: a.rho, L: a.L, Lq: a.Lq, W: a.W, Wq: a.Wq, throughput: lambda };
  } else if (t === 'mmc') {
    const { lambda, mu, c } = cf as unknown as { lambda: number; mu: number; c: number };
    const a = mmc(lambda, mu, c);
    analytic[sc.id] = { rho: a.rho, L: a.L, Lq: a.Lq, W: a.W, Wq: a.Wq, pWait: a.pWait, erlangC: erlangC(lambda / mu, c), throughput: lambda };
  } else if (t === 'mmck') {
    const { lambda, mu, c, K } = cf as unknown as { lambda: number; mu: number; c: number; K: number };
    const a = mmck(lambda, mu, c, K);
    analytic[sc.id] = { rho: a.rho, L: a.L, Lq: a.Lq, Wq: a.Wq, pBlock: a.pBlock, throughput: a.throughput, p0: a.p0 };
  } else if (t === 'mg1') {
    const { lambda, meanService, cs2 } = cf as unknown as { lambda: number; meanService: number; cs2: number };
    const wq = pollaczekKhinchineWq(lambda, meanService, cs2);
    const rho = lambda * meanService;
    analytic[sc.id] = { rho, Wq: wq, Lq: lambda * wq, W: wq + meanService, L: lambda * (wq + meanService), throughput: lambda };
  } else if (t === 'priority_np') {
    /**
     * Non-preemptive priority. This deliberately uses the project's own formula
     * `cobhamWq`, so that route 0 checks it against the independently written
     * `closed_form.priority_nonpreempt` (a different derivation — via the cycle delay,
     * plus a lock on Kleinrock's conservation law).
     *
     * The spec stores cs² (that is how P–K reads it), while `PriorityClass` expects cv — hence the √.
     */
    const cls = (cf as unknown as {
      classes: Array<{ id: string; lambda: number; meanService: number; cs2: number }>;
    }).classes;
    const built: PriorityClass[] = cls.map((c, i) => ({
      id: c.id,
      lambda: c.lambda,
      meanService: c.meanService,
      cv: Math.sqrt(c.cs2),
      priority: i + 1,
    }));
    const res = cobhamWq(built);
    const acc: Record<string, number> = { rho: res.rho, residual: res.residual };
    let lamTot = 0;
    let wqMix = 0;
    for (const c of res.classes) {
      acc[`cls[${c.id}].Wq`] = c.Wq;
      const lam = built.find((b) => b.id === c.id)!.lambda;
      lamTot += lam;
      wqMix += lam * c.Wq;
    }
    acc['Wq'] = wqMix / lamTot;
    acc['throughput'] = lamTot;
    analytic[sc.id] = acc;
  } else {
    throw new Error(`run_ts: неизвестный тип закрытой формы «${t}»`);
  }
}

mkdirSync(OUT, { recursive: true });
writeFileSync(
  join(OUT, outFile),
  JSON.stringify({ engine: 'ts/packages/core/sim.ts', R: spec.R, seed: spec.seed_ts, results, analytic_ts: analytic }, null, 1),
);
process.stderr.write(`ts: готово за ${((Date.now() - t0) / 1000).toFixed(1)} с\n`);
