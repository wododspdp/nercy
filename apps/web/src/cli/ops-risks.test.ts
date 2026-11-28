/**
 * `ops risks` — risks per node, price of chaos, risk events. The input is real docs/cases models (clinic, car
 * service, warehouse, manufacturing) and the designer's M/G/1 (`defaultSandboxNet`) — the price of chaos is checked
 * against Pollaczek–Khinchine (engine versus theory, not code against itself).
 *
 * Run: npx vitest run apps/web/src/cli/ops-risks.test.ts --minWorkers=1 --maxWorkers=1
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import Ajv2020 from 'ajv/dist/2020.js';
import { opsMain } from './ops-run.js';
import { loadNet } from './ops-more.js';
import { defaultSandboxNet, type SandboxNet } from '../logic/sandbox.js';
import { nodeRisks, lessChaos, chaosNodes, flatProfile, pairedGain, nodeScenario, chaosOrder, type NodeRisksReport } from '../logic/node-risks.js';
import type { RateProfile } from '@ops/core';

const CASES = fileURLToPath(new URL('../../../../docs/cases/', import.meta.url));
const ROOT = fileURLToPath(new URL('../../../../contract/', import.meta.url));
const ajv = new Ajv2020({ allErrors: true, strict: true, strictRequired: false, allowUnionTypes: true });
const check = ajv.compile(JSON.parse(readFileSync(join(ROOT, 'output.schema.json'), 'utf8')) as object);

async function ops(argv: string[]): Promise<{ code: number; env: any; err: string[]; raw: string }> {
  let out = '';
  const err: string[] = [];
  const code = await opsMain(argv, (s) => { err.push(s); }, (s) => { out += s; });
  return { code, env: JSON.parse(out), err, raw: out };
}
const W = ['--R', '4', '--samples', '4', '--seed', '1', '--warmup', '100', '--horizon', '600', '--out', '-'];
const num = (x: unknown): number => (typeof x === 'number' ? x : Number(x));

describe('U3-П3: ops risks — клиника (профиль, цены ожидания, пул)', async () => {
  const a = await ops(['risks', `${CASES}clinic/model.json`, ...W]);
  const r = a.env.result as NodeRisksReport;
  it('ok, по схеме; meta — что посчитано', () => {
    expect(a.env.status, JSON.stringify(a.env.errors)).toBe('ok');
    expect(a.code).toBe(0);
    expect(check(a.env), JSON.stringify(check.errors?.slice(0, 3))).toBe(true);
    expect(a.env.meta).toMatchObject({ tool: 'ops risks', seed: 1, replications: 4, samples: 4, worlds: 4 });
    expect(r.priced).toBe(true);
    // no range marks — everything sampled is a ±25 % assumption, and that is said
    expect(r.ranged.length).toBeGreaterThan(0);
    expect(r.ranged.every((x) => x.basis === 'default' && x.hi <= x.value * 1.25 + 1e-9)).toBe(true);
    expect(r.text.join('\n')).toMatch(/ДОПУЩЕНИЕ ±25 %/);
  });
  it('каждый шаг: ожидание/очередь/загрузка/деньги — лучший ≤ средний ≤ худший, у каждого интервал вокруг', () => {
    const steps = r.nodes.filter((x) => x.kind === 'step');
    expect(steps.length).toBe(6);
    for (const s of steps) {
      const pool = s.id === 'REG' || s.id === 'THER' || s.id === 'DRAW' || s.id === 'PAY';
      // a pool step has no step utilisation — the people have it (below)
      if (pool) expect(s.metrics.util).toBeUndefined();
      for (const m of pool ? ['wait', 'queue', 'money'] as const : ['wait', 'queue', 'util', 'money'] as const) {
        const sc = s.metrics[m];
        expect(sc, `${s.id}.${m}`).toBeDefined();
        expect(sc!.best.value).toBeLessThanOrEqual(sc!.mid.value + 1e-12);
        expect(sc!.mid.value).toBeLessThanOrEqual(sc!.worst.value + 1e-12);
        for (const b of [sc!.best, sc!.mid, sc!.worst]) { expect(num(b.lo)).toBeLessThanOrEqual(num(b.hi)); }
        expect(sc!.n).toBe(16);
        if (sc!.inputShare !== null) { expect(sc!.inputShare).toBeGreaterThanOrEqual(0); expect(sc!.inputShare).toBeLessThanOrEqual(1); }
      }
    }
    // pool people and the room — utilisation
    expect(r.nodes.some((x) => x.kind === 'person' && x.metrics.util !== undefined)).toBe(true);
    expect(r.nodes.some((x) => x.kind === 'asset' && x.metrics.util !== undefined)).toBe(true);
  });
  it('цена хаоса — в деньгах, по убыванию выигрыша; cv узла и откуда он', () => {
    expect(r.chaos!.metric).toBe('money');
    // a significant gain ranks above "within noise"; within groups — by descending mean
    const ok = r.chaos!.byNode.filter((x) => x.gain !== null);
    const sig = ok.map((x) => x.gain!.significant && x.gain!.lo > 0);
    expect(sig).toEqual([...sig].sort((x, y) => Number(y) - Number(x)));
    for (const grp of [true, false]) {
      const g = ok.filter((_, i) => sig[i] === grp).map((x) => x.gain!.mean);
      expect(g).toEqual([...g].sort((x, y) => y - x));
    }
    for (const c of r.chaos!.byNode) {
      expect(c.cvTwin).toBe(0);
      expect(c.cvOrigin).toMatch(/допущение|замер|интервью|не задано/);
      if (c.gain !== null) expect(c.gain.lo).toBeLessThanOrEqual(c.gain.hi);
    }
    expect(r.chaos!.system.gain).not.toBeNull();
    expect(r.chaos!.notes.join('\n')).toMatch(/профилю часов/);
  });
  it('риск-событие «пики профиля» посчитано; чего не выражено — названо с Б-номерами', () => {
    const p = r.events.find((e) => e.kind === 'peaks');
    expect(p).toBeDefined();
    expect(p!.refused).toBeUndefined();
    expect(p!.gain).not.toBeNull();
    expect(r.notExpressed.join('\n')).toMatch(/Б-940/);
    expect(r.notExpressed.join('\n')).toMatch(/Б-941/);
  });
  it('детерминировано сидом: второй прогон — те же байты', async () => {
    const b = await ops(['risks', `${CASES}clinic/model.json`, ...W]);
    expect(b.raw).toBe(a.raw);
  });
});

describe('U3-П3: события и двойники на других кейсах', async () => {
  const auto = await ops(['risks', `${CASES}autoservice/model.json`, ...W, '--no-chaos']);
  const manu = await ops(['risks', `${CASES}manufacturing/net.json`, '--R', '4', '--samples', '0', '--seed', '1', '--warmup', '100', '--horizon', '600', '--out', '-']);
  it('автосервис: поломки подъёмника — вклад посчитан, шаг с наибольшим сдвигом назван', () => {
    expect(auto.env.status).toBe('ok');
    expect(auto.env.result.chaos).toBeNull();
    const f = auto.env.result.events.find((e: any) => e.id === 'failure:lift');
    expect(f).toBeDefined();
    expect(f.gain).not.toBeNull();
    expect(f.topNode).not.toBeNull();
  });
  it('производство: профиль уже ровный в открытые часы — «убирать нечего», а не выигрыш 1e-14', () => {
    expect(manu.env.status, JSON.stringify(manu.env.errors)).toBe('ok');
    const p = manu.env.result.events.find((e: any) => e.kind === 'peaks');
    expect(p.refused).toMatch(/совпал с моделью/);
    expect(manu.env.result.events.find((e: any) => e.kind === 'failure')).toBeDefined();
    // --samples 0 — one world: there is no "from ranges" share
    expect(manu.env.result.worlds).toBe(1);
    for (const n of manu.env.result.nodes) for (const m of Object.values(n.metrics) as any[]) expect(m.inputShare).toBeNull();
  });
  it('склад: --default-rel 0 без меток — разыгрывать нечего, сказано', async () => {
    const w = await ops(['risks', `${CASES}warehouse-delivery/net.json`, '--R', '3', '--seed', '1', '--warmup', '50', '--horizon', '250', '--default-rel', '0', '--no-chaos', '--out', '-']);
    expect(w.env.status).toBe('ok');
    expect(w.env.result.ranged).toEqual([]);
    expect(w.env.result.text[0]).toMatch(/разыгрывать нечего/);
  });
});

describe('U3-П3: цена хаоса против теории (M/G/1, Поллачек–Хинчин)', () => {
  // λ 0.8, E[S] 1: Wq = ρ(1 + cv²)/(2(1 − ρ))·E[S] → cv 1: 4; cv 0: 2; cv 0.5: 2.5
  const net: SandboxNet = defaultSandboxNet();
  const cfg = { seed: 3, R: 6, warmup: 500, horizon: 20500, samples: 0, events: false };
  it('убрать разброс целиком: выигрыш ожидания на шаге ≈ 2 (= 4 − 2), значимо', () => {
    const r = nodeRisks(net, cfg) as NodeRisksReport;
    const s = r.chaos!.byNode.find((x) => x.id === 'S1')!;
    expect(s.gainOwnWait!.mean).toBeGreaterThan(1.7);
    expect(s.gainOwnWait!.mean).toBeLessThan(2.3);
    expect(s.gainOwnWait!.significant).toBe(true);
    // arrivals are a chaos node too (cv 1, no profile)
    expect(r.chaos!.byNode.map((x) => x.id).sort()).toEqual(['S1', 'source']);
    // no money set — the metric is mean lead time
    expect(r.chaos!.metric).toBe('leadMean');
  });
  it('уменьшить разброс вдвое (--cv-factor 0.5): выигрыш ≈ 1.5 (= 4 − 2.5)', () => {
    const r = nodeRisks(net, { ...cfg, cvFactor: 0.5 }) as NodeRisksReport;
    const s = r.chaos!.byNode.find((x) => x.id === 'S1')!;
    expect(s.cvTwin).toBe(0.5);
    expect(s.gainOwnWait!.mean).toBeGreaterThan(1.2);
    expect(s.gainOwnWait!.mean).toBeLessThan(1.8);
  });
  it('сценарии M/G/1 по повторам: среднее ожидание ≈ 4, лучший < худший', () => {
    const r = nodeRisks(net, { ...cfg, chaos: false }) as NodeRisksReport;
    const w = r.nodes.find((x) => x.id === 'S1')!.metrics.wait!;
    expect(w.mid.value).toBeGreaterThan(3.4);
    expect(w.mid.value).toBeLessThan(4.6);
    expect(w.best.value).toBeLessThan(w.worst.value);
    expect(w.inputShare).toBeNull();
  });
  it('отказы: cv-factor вне [0; 1), пустое окно', () => {
    expect(nodeRisks(net, { ...cfg, cvFactor: 1 })).toMatchObject({ refused: expect.stringMatching(/cv-factor/) });
    expect(nodeRisks(net, { ...cfg, warmup: 10, horizon: 10 })).toMatchObject({ refused: expect.stringMatching(/окно/) });
  });
});

describe('U3-П3: двойники и статистика — по кирпичам', () => {
  it('lessChaos: f = 0 — cv 0, Вейбулл снят (иначе движок не примет cv 0); квантили при f > 0 — отказ', () => {
    const n: SandboxNet = { ...defaultSandboxNet(), stations: [{ ...defaultSandboxNet().stations[0]!, shape: 'weibull', serviceCv: 0.7 }] };
    const t = lessChaos(n, chaosNodes(n), 0) as SandboxNet;
    expect(t.stations[0]!.serviceCv).toBe(0);
    expect(t.stations[0]!.shape).toBeUndefined();
    expect(t.source.cv).toBe(0);
    expect(n.stations[0]!.serviceCv).toBe(0.7); // the source network is untouched
    const q: SandboxNet = { ...defaultSandboxNet(), stations: [{ ...defaultSandboxNet().stations[0]!, shape: 'quantiles', serviceQuantiles: [[0, 0.5], [1, 1.5]] }] };
    expect(lessChaos(q, chaosNodes(q), 0.5)).toMatch(/по квантилям/);
    const q0 = lessChaos(q, chaosNodes(q), 0) as SandboxNet;
    expect(q0.stations[0]!.shape).toBeUndefined();
    expect(q0.stations[0]!.serviceQuantiles).toBeUndefined();
  });
  it('flatProfile: площадь и закрытые часы сохранены, открытые — ровно', () => {
    const p: RateProfile = { kind: 'piecewise', after: 'repeat', steps: [{ until: 8, rate: 0 }, { until: 10, rate: 6 }, { until: 18, rate: 2 }, { until: 24, rate: 0 }] };
    const f = flatProfile(p) as Extract<RateProfile, { kind: 'piecewise' }>;
    expect(f.steps.map((s) => s.rate)).toEqual([0, 2.8, 2.8, 0]);
    expect(f.after).toBe('repeat');
    const s = flatProfile({ kind: 'sinusoid', base: 3, amp: 2, period: 24 });
    expect(s).toEqual({ kind: 'sinusoid', base: 3, amp: 0, period: 24 });
  });
  it('chaosOrder: значимый выигрыш выше большего «в шуме»; отказы — в конце', () => {
    const g = (mean: number, lo: number, hi: number) => ({ mean, lo, hi, significant: lo > 0 || hi < 0 });
    const xs = [
      { id: 'noisy', gain: g(50, -10, 110) }, { id: 'none', gain: null }, { id: 'sig', gain: g(20, 5, 35) }, { id: 'sig2', gain: g(30, 1, 59) },
    ];
    expect([...xs].sort(chaosOrder).map((x) => x.id)).toEqual(['sig2', 'sig', 'noisy', 'none']);
  });
  it('pairedGain: значимость — интервал не задевает 0; меньше двух пар — null', () => {
    expect(pairedGain([5, 6, 7], [4, 5, 6])!.significant).toBe(true);
    expect(pairedGain([5, 6, 7], [5.5, 5.5, 7.2])!.significant).toBe(false);
    expect(pairedGain([1], [0])).toBeNull();
  });
  it('nodeScenario: мир один — доли от вилок нет; два мира — межмировая доля', () => {
    const one = nodeScenario([[1, 2, 3, 4, 5]], 1, 'x')!;
    expect(one.inputShare).toBeNull();
    expect(one.best.value).toBeCloseTo(1.4, 10);
    expect(one.worst.value).toBeCloseTo(4.6, 10);
    const two = nodeScenario([[1, 1.1], [5, 5.1]], 1, 'x')!;
    expect(two.inputShare!).toBeGreaterThan(0.9);
    // world means differ exactly by replication noise (vb = σ²/n) — the share from ranges is 0, not vb/(vb + σ²) = 0.2
    expect(nodeScenario([[0, 2], [1, 3]], 1, 'x')!.inputShare).toBe(0);
  });
});

describe('U3-П3: ревью — неявки со связностью, свой сид мира, профиль с hold', () => {
  it('неявки с presenceBlock: двойник «выходит всегда» проходит проверку (связность снята вместе с вероятностью)', () => {
    const l = loadNet(readFileSync(`${CASES}clinic/model.json`, 'utf8'));
    if (Array.isArray(l)) throw new Error('модель кейса не читается');
    const net = structuredClone(l.net);
    const adm = net.resources!.find((x) => x.id === 'adm1')!;
    adm.staffing!.steps[1]!.presence = 0.8;
    adm.presenceBlock = 24;
    const r = nodeRisks(net, { seed: 1, R: 3, warmup: 50, horizon: 300, samples: 0, chaos: false }) as NodeRisksReport;
    const e = r.events.find((x) => x.id === 'absence:adm1')!;
    expect(e).toBeDefined();
    expect(e.refused).toBeUndefined();
    expect(e.gain).not.toBeNull();
  });
  it('мир — свой сид: при почти нулевой вилке интервал худшего НЕ схлопывается (шум повторов переигран)', () => {
    // a ±0.1 % range — worlds are almost identical; with a shared seed all worlds would give the same windows and a bootstrap over worlds — a point
    const r = nodeRisks(defaultSandboxNet(), { seed: 3, R: 4, warmup: 100, horizon: 1100, samples: 8, defaultRel: 0.001, chaos: false, events: false }) as NodeRisksReport;
    const w = r.nodes.find((x) => x.id === 'S1')!.metrics.wait!;
    expect(r.worlds).toBe(8);
    expect(num(w.worst.hi) - num(w.worst.lo)).toBeGreaterThan(0.05 * w.worst.value);
    // replication noise, not ranges: the "from ranges" share is small
    expect(w.inputShare!).toBeLessThan(0.4);
  });
  it('flatProfile: after hold — null (ровный двойник поменял бы объём хвоста)', () => {
    expect(flatProfile({ kind: 'piecewise', after: 'hold', steps: [{ until: 8, rate: 0 }, { until: 16, rate: 10 }, { until: 24, rate: 2 }] })).toBeNull();
  });
});

describe('U3-П3: аргументы', () => {
  it('неизвестный флаг — E_ARGS, код 2; --cv-factor 1 — refused', async () => {
    const a = await ops(['risks', `${CASES}clinic/model.json`, '--bogus', '1', '--out', '-']);
    expect(a.code).toBe(2);
    expect(a.env.errors[0].code).toBe('E_ARGS');
    const b = await ops(['risks', `${CASES}clinic/model.json`, '--cv-factor', '1', '--R', '2', '--horizon', '50', '--warmup', '10', '--out', '-']);
    expect(b.env.status).toBe('refused');
  });
});
