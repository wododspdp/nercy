import { describe, it, expect } from 'vitest';
import { replicate, mulberry32 } from '@ops/core';
import { toNetworkCfg, exportSandbox, importSandbox, SANDBOX_SINK, type SandboxNet } from './sandbox.js';
import { DEFAULT_ECONOMICS, economicsOf, evaluateRunEconomics, type EconomicsSpec } from './economics.js';
import { candidateInterventions, applyIntervention, type Intervention } from './interventions.js';
import { buildScenarios } from './uncertainty.js';
import { parseLog } from './import-log.js';
import { estimateFromLog, netFromEstimates } from './estimate-from-log.js';
import { buildDecision, pairedGain, pickFinalists, renderDecisionMarkdown, type EvaluatedIntervention } from './decision.js';

const est = (value: number, lo: number, hi: number, n = 60) => ({ value, ci: { lo, hi }, n });
const rate = (value: number, lo: number, hi: number, n = 60) => ({ ...est(value, lo, hi, n), window: 100, windowGiven: false });
const meta = (r: { seed: number; R: number; warmup: number; horizon: number }) => ({
  seed: r.seed, replications: r.R, warmup: r.warmup, horizon: r.horizon, source: 'тест',
});

const runner = (r: { seed: number; R: number; warmup: number; horizon: number }) =>
  async (net: SandboxNet) => replicate(toNetworkCfg(net), r);

/**
 * A network c=6, λ=2.4, τ=1 (ρ=0.40) with MEASURED provenance: 60 events give a wide
 * interval for λ [1.9…3.4]. The case was found by enumeration: at the point
 * estimate it pays to REMOVE a server, while at the upper bound of the interval that collapses the system.
 */
function overProvisioned(): SandboxNet {
  return {
    source: { lambda: 2.4, cv: 1, route: 'S1' },
    stations: [{ id: 'S1', serviceMean: 1, serviceCv: 1, servers: 6, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
    provenance: {
      kind: 'log-import',
      records: 60,
      window: { from: 0, to: 100 },
      stations: [{
        id: 'S1', logNode: 'ПРИЁМ', records: 60,
        lambda: rate(2.4, 1.9, 3.4),
        serviceMean: est(1, 0.8, 1.5),
        serviceCv: est(1, 0.8, 1.3),
        arrivalCv: est(1, 0.85, 1.2),
      }],
      assumptions: ['«ПРИЁМ»: приборов 6 — это НАБЛЮДЁННЫЙ максимум одновременных обработок, то есть оценка снизу.'],
      diagnoses: [],
    },
  };
}

const RUN_A = { seed: 20260728, R: 5, warmup: 500, horizon: 4_000 };

describe('Ф41 · DoD-1: переворот рекомендации внутри интервала ЛОВИТСЯ', () => {
  it('«убрать прибор» выгодно в точке и убыточно на границе — вердикт это называет', async () => {
    const net = overProvisioned();
    const a = await buildDecision({
      net,
      spec: DEFAULT_ECONOMICS,
      candidates: candidateInterventions(net),
      scenarios: buildScenarios(net),
      run: runner(RUN_A),
      meta: meta(RUN_A),
    });
    const r = a.recommended!;
    expect(r.intervention.kind).toBe('remove-server');
    // the gain at the base is SIGNIFICANT — otherwise the "flip" would be just noise
    expect(r.gain).toBeGreaterThan(2 * r.se);
    expect(r.gain).toBeGreaterThan(1_000);
    // ...and vanishes at the upper bound of BOTH λ AND τ
    expect(r.flips).toContain('lambda-hi');
    expect(r.flips).toContain('tau-hi');
    expect(a.verdict.kind).toBe('act-but-unstable');
    expect(a.verdict.text).toMatch(/НЕ УСТОЙЧИВ/);
    expect(a.verdict.text).toMatch(/lambda-hi/);
    // and the main thing: it says WHAT cures this — data, not replications
    expect(a.verdict.text).toMatch(/более длинный лог/);
    const scen = r.perScenario.find((p) => p.scenarioId === 'lambda-hi')!;
    expect(scen.gain).toBeLessThan(0);
  }, 300_000);

  it('смена лидера — ОТДЕЛЬНАЯ форма неустойчивости, не сводимая к смене знака', async () => {
    const net = overProvisioned();
    const a = await buildDecision({
      net,
      spec: DEFAULT_ECONOMICS,
      candidates: candidateInterventions(net),
      scenarios: buildScenarios(net),
      run: runner(RUN_A),
      meta: meta(RUN_A),
    });
    const r = a.recommended!;
    // measured: flips = [lambda-hi, tau-hi, worst-corner], leaderChanges = [tau-hi, worst-corner]
    // the sets are DIFFERENT — a check by sign only would miss part of the instability
    expect(r.leaderChanges.length).toBeGreaterThan(0);
    expect(new Set(r.flips)).not.toEqual(new Set(r.leaderChanges));
    expect(a.verdict.text).toMatch(/выигрывает уже другой вариант/);
  }, 300_000);
});

describe('Ф41 · DoD-2: шум прогона и неопределённость параметров НЕ смешаны', () => {
  const RUN_N = { seed: 555, R: 4, warmup: 400, horizon: 3_000 };
  const only = (net: SandboxNet): Intervention[] =>
    candidateInterventions(net).filter((c) => c.kind === 'add-server');

  function netWithLambdaCi(lo: number, hi: number): SandboxNet {
    return {
      source: { lambda: 2.4, cv: 1, route: 'S1' },
      stations: [{ id: 'S1', serviceMean: 1, serviceCv: 1, servers: 3, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
      provenance: {
        kind: 'log-import', records: 200, window: { from: 0, to: 100 },
        stations: [{ id: 'S1', logNode: 'S1', records: 200, lambda: rate(2.4, lo, hi), serviceMean: est(1, 0.99, 1.01) }],
        assumptions: [], diagnoses: [],
      },
    };
  }

  const width = (ev: EvaluatedIntervention): number => (ev.range ? ev.range.hi - ev.range.lo : 0);

  const build = async (net: SandboxNet, run: typeof RUN_N) =>
    buildDecision({
      net, spec: DEFAULT_ECONOMICS, candidates: only(net), scenarios: buildScenarios(net),
      run: runner(run), meta: meta(run),
    });

  it('шире интервал замера → шире диапазон по сценариям, а ШУМ ПРОГОНА тот же', async () => {
    const narrow = await build(netWithLambdaCi(2.35, 2.45), RUN_N);
    const wide = await build(netWithLambdaCi(1.7, 3.1), RUN_N);
    const n = narrow.ranked[0]!;
    const w = wide.ranked[0]!;
    // the scenario spread grew severalfold
    expect(width(w)).toBeGreaterThan(width(n) * 3);
    // while the run noise did not notice the difference: it is about seeds, not about data
    expect(Math.abs(w.se - n.se) / Math.max(n.se, 1e-9)).toBeLessThan(0.5);
  }, 300_000);

  it('рост репликаций сжимает ШУМ, но НЕ трогает разброс по сценариям', async () => {
    const net = netWithLambdaCi(1.7, 3.1);
    const few = await build(net, { ...RUN_N, R: 4 });
    const many = await build(net, { ...RUN_N, R: 16 });
    const f = few.ranked[0]!;
    const m = many.ranked[0]!;
    // ×4 replications → SE must drop about twofold (1/√R)
    expect(m.se).toBeLessThan(f.se * 0.75);
    // while the range over scenarios is a property of the DATA, replications do not move it
    const ratio = width(m) / width(f);
    expect(ratio).toBeGreaterThan(0.7);
    expect(ratio).toBeLessThan(1.4);
  }, 600_000);
});

describe('Ф41 · DoD-3: ранг интервенций задаётся ЦЕНАМИ (замер, а не вера)', () => {
  /**
   * The first version of the acceptance criterion required "the best fixed answer < 30%". A measurement
   * refuted it: at DEFAULT prices "+1 server" led in 93% of random networks.
   * The reason is not gameability but the price list: ρ* = 1/(1+√(h/k)) = 0.37 at h=3, k=1,
   * while the sampled networks live at ρ 0.45…0.95 — i.e. ALWAYS above the economic
   * optimum. With random prices there were 4 leaders, the best fixed one — 50%.
   */
  const RUN_R = { seed: 4242, R: 3, warmup: 500, horizon: 3_000 };
  const PAID = new Set(['add-server', 'remove-server', 'buffer', 'shed-demand']);
  const mean = (xs: number[]): number => xs.reduce((a, b) => a + b, 0) / xs.length;

  function sweep(randomPrices: boolean): { share: number; leaders: number } {
    const rng = mulberry32(20260728);
    const winners: string[] = [];
    const N = 30;
    for (let i = 0; i < N; i++) {
      const c = 1 + Math.floor(rng() * 4);
      const tau = 0.5 + rng() * 1.5;
      const rho = 0.45 + rng() * 0.5;
      const cv = 0.2 + rng() * 1.6;
      const cap = rng() < 0.5 ? 3 + Math.floor(rng() * 12) : undefined;
      const net: SandboxNet = {
        source: { lambda: (rho * c) / tau, cv: 0.5 + rng() * 1.2, route: 'S1' },
        stations: [{
          id: 'S1', serviceMean: tau, serviceCv: cv, servers: c,
          ...(cap !== undefined ? { inputCap: cap } : {}),
          out: [{ to: SANDBOX_SINK, prob: 1 }],
        }],
      };
      const scales = {
        fasterPct: 0.05 + rng() * 0.35,
        cvDrop: 0.1 + rng() * 0.9,
        shedPct: 0.05 + rng() * 0.35,
        bufferAdd: 1 + Math.floor(rng() * 10),
      };
      const cands = candidateInterventions(net, { scales }).filter((x) => PAID.has(x.kind));
      const spec: EconomicsSpec = randomPrices
        ? {
            ...DEFAULT_ECONOMICS,
            costPerServer: 0.2 + rng() * 20,
            costOfDelayPerUnitTime: 0.2 + rng() * 20,
            costPerBufferSlot: 0.01 + rng(),
            revenuePerUnit: 5 + rng() * 45,
            lostPenalty: 10 + rng() * 70,
            slaBreachPenalty: rng() * 10,
            sloLeadTime: 2 + rng() * 18,
          }
        : DEFAULT_ECONOMICS;
      const profit = (n: SandboxNet): number =>
        mean(replicate(toNetworkCfg(n), RUN_R).map((r) => evaluateRunEconomics(n, r, spec).profit));
      const pb = profit(net);
      const rows = cands.map((iv) => ({ kind: iv.kind, g: profit(applyIntervention(net, iv)) - pb }));
      rows.sort((a, b) => b.g - a.g);
      winners.push(rows[0]!.kind);
    }
    const counts = new Map<string, number>();
    for (const w of winners) counts.set(w, (counts.get(w) ?? 0) + 1);
    const top = [...counts.values()].sort((a, b) => b - a)[0]!;
    return { share: top / N, leaders: counts.size };
  }

  it('при СЛУЧАЙНЫХ ценах лидер варьируется: ≥3 разных, лучший фиксированный ≤60%', () => {
    const { share, leaders } = sweep(true);
    expect(leaders).toBeGreaterThanOrEqual(3);
    expect(share).toBeLessThanOrEqual(0.6); // measured: 0.50
  }, 600_000);

  it('при ФИКСИРОВАННЫХ ценах ответ почти предопределён — и это свойство прайса, не физики', () => {
    const { share } = sweep(false);
    expect(share).toBeGreaterThan(0.8); // measured: 0.93 (add-server)
  }, 600_000);

  it('артефакт ПОКАЗЫВАЕТ ρ* по ценам — иначе вердикт выглядит открытием', async () => {
    const net = overProvisioned();
    const a = await buildDecision({
      net, spec: DEFAULT_ECONOMICS, candidates: candidateInterventions(net),
      scenarios: buildScenarios(net), run: runner(RUN_A), meta: meta(RUN_A),
    });
    // ρ* = 1/(1+√(3/1)) = 0.366
    expect(a.economicContext.rhoStar).toBeCloseTo(0.366, 2);
    expect(a.economicContext.rhoActual).toBeCloseTo(0.4, 1);
    expect(renderDecisionMarkdown(a)).toMatch(/оптимальная загрузка ρ\* = 0\.37/);
    // a network without a pool — the phrase is bit for bit the previous one
    expect(a.economicContext.text).toMatch(/, а самый загруженный узел работает на 0\.\d\d\. /);
  }, 300_000);
});

describe('Б-410: «самый загруженный узел» у сети с общим пулом — загрузка людей, а не 0.00', () => {
  it('RENTAL_LIKE (все шаги — пул): ρ факт = максимум средней по репликациям загрузки исполнителей, названный по имени', async () => {
    const { RENTAL_LIKE } = await import('./motivation-rental.fixture.js');
    const RUN = { seed: 5, R: 5, warmup: 100, horizon: 2000 };
    const a = await buildDecision({
      net: RENTAL_LIKE, spec: economicsOf(RENTAL_LIKE), candidates: candidateInterventions(RENTAL_LIKE),
      scenarios: buildScenarios(RENTAL_LIKE), run: runner(RUN), meta: meta(RUN),
    });
    // independently: the same base runs, people's utilization from RunResult.resources
    const reps = replicate(toNetworkCfg(RENTAL_LIKE), RUN);
    expect(reps.every((r) => r.stations.every((s) => Number.isNaN(s.rho)))).toBe(true); // premise: pool stations have no ρ
    const per = RENTAL_LIKE.resources!.map((p) => {
      const xs = reps.map((r) => r.resources!.find((x) => x.id === p.id)!.utilization).filter(Number.isFinite);
      return { id: p.id, label: p.label!, u: xs.reduce((s, x) => s + x, 0) / xs.length };
    });
    const top = per.reduce((b, x) => (x.u > b.u ? x : b));
    expect(top.u).toBeGreaterThan(0.1);
    expect(a.economicContext.rhoActual).toBe(top.u);
    expect(a.economicContext.text).toContain(
      `а самый загруженный исполнитель общего пула («${top.label}», доля сменного времени в работе) работает на ${top.u.toFixed(2)}. `,
    );
    expect(a.economicContext.text).not.toContain('работает на 0.00');
  }, 120_000);

  it('NaN загрузки человека без смены пропускается, а не обнуляет и не отравляет максимум', async () => {
    const { RENTAL_LIKE } = await import('./motivation-rental.fixture.js');
    const RUN = { seed: 5, R: 3, warmup: 100, horizon: 1000 };
    const real = replicate(toNetworkCfg(RENTAL_LIKE), RUN);
    const avgOf = (reps: typeof real, id: string): number => {
      const xs = reps.map((r) => r.resources!.find((x) => x.id === id)!.utilization).filter(Number.isFinite);
      return xs.reduce((s, x) => s + x, 0) / xs.length;
    };
    const topId = RENTAL_LIKE.resources!.map((p) => p.id).reduce((b, id) => (avgOf(real, id) > avgOf(real, b) ? id : b));
    // real runs; the MOST loaded one has NaN in one replication (as with `utilizationUndefined: 'no-shift-time'`)
    const poisoned = real.map((r, i) => (i === 0
      ? { ...r, resources: r.resources!.map((p) => (p.id === topId ? { ...p, utilization: NaN } : p)) }
      : r));
    const a = await buildDecision({
      net: RENTAL_LIKE, spec: economicsOf(RENTAL_LIKE), candidates: candidateInterventions(RENTAL_LIKE).slice(0, 1),
      scenarios: buildScenarios(RENTAL_LIKE), meta: meta(RUN),
      run: async (n: SandboxNet, what?: string) => (what === 'база' ? poisoned : replicate(toNetworkCfg(n), RUN)),
    });
    const want = Math.max(...RENTAL_LIKE.resources!.map((p) => avgOf(poisoned, p.id)));
    expect(want).toBe(avgOf(poisoned, topId)); // NaN in one replication did not displace the leader — we check exactly its mean
    expect(a.economicContext.rhoActual).toBe(want);
  }, 120_000);
});

describe('Ф41 · DoD-4: бесплатные в модели рычаги не выдаются за рекомендацию', () => {
  it('«обработка быстрее» уходит в верхние границы, а не в вердикт', async () => {
    const net: SandboxNet = {
      source: { lambda: 2.4, cv: 1.2, route: 'S1' },
      stations: [{ id: 'S1', serviceMean: 1, serviceCv: 1.4, servers: 3, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
    };
    const a = await buildDecision({
      net, spec: DEFAULT_ECONOMICS, candidates: candidateInterventions(net),
      scenarios: buildScenarios(net), run: runner(RUN_A), meta: meta(RUN_A),
    });
    expect(a.recommended?.intervention.kind).not.toBe('faster');
    expect(a.recommended?.paidInModel).not.toBe(false);
    expect(a.upperBoundOnly.map((e) => e.intervention.kind)).toContain('faster');
    expect(a.warnings.join(' ')).toMatch(/ВЕРХНЯЯ ГРАНИЦА/);
    const md = renderDecisionMarkdown(a);
    expect(md).toMatch(/цены этих улучшений модель не несёт/);
  }, 300_000);
});

describe('Ф41 · DoD-5: окупаемость', () => {
  it('цена задана → срок считается; не задана → так и написано', async () => {
    const net = overProvisioned();
    const priced = candidateInterventions(net, { capex: { 'add-server': 20_000 } });
    const a = await buildDecision({
      net, spec: DEFAULT_ECONOMICS, candidates: priced,
      scenarios: buildScenarios(net), run: runner(RUN_A), meta: meta(RUN_A),
    });
    const add = a.ranked.find((e) => e.intervention.kind === 'add-server')!;
    const remove = a.ranked.find((e) => e.intervention.kind === 'remove-server')!;
    expect(add.intervention.capex).toBe(20_000);
    expect(add.payback).toBeDefined();
    expect(remove.payback).toBeUndefined(); // the price is not set — and not invented
    const md = renderDecisionMarkdown(a);
    expect(md).toMatch(/цена не задана/);
  }, 300_000);
});

describe('Ф41 · DoD-7: сеть без провенанса НЕ притворяется точной', () => {
  it('артефакт прямо говорит, что неопределённость параметров неизвестна', async () => {
    const net: SandboxNet = {
      source: { lambda: 2.4, cv: 1, route: 'S1' },
      stations: [{ id: 'S1', serviceMean: 1, serviceCv: 1, servers: 3, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
    };
    const a = await buildDecision({
      net, spec: DEFAULT_ECONOMICS, candidates: candidateInterventions(net),
      scenarios: buildScenarios(net), run: runner(RUN_A), meta: meta(RUN_A),
    });
    expect(a.scenarios.hasProvenance).toBe(false);
    // nobody has a range — and this is SAID, not shown as a zero
    expect(a.ranked.every((e) => e.range === undefined)).toBe(true);
    const md = renderDecisionMarkdown(a);
    expect(md).toMatch(/Диапазон по сценариям не построен/);
    expect(md).toMatch(/заданы вручную, интервалов замера нет/);
    expect(md).not.toMatch(/вероятность/i);
  }, 300_000);
});

describe('Ф41 · DoD-8: отчёт воспроизводим', () => {
  it('в Markdown есть seed, репликации, окно, источник и цена ответа в прогонах', async () => {
    const net = overProvisioned();
    const a = await buildDecision({
      net, spec: DEFAULT_ECONOMICS, candidates: candidateInterventions(net),
      scenarios: buildScenarios(net), run: runner(RUN_A), meta: meta(RUN_A),
      bottleneck: { node: 'S1', migrations: 0 },
    });
    const md = renderDecisionMarkdown(a);
    expect(md).toMatch(new RegExp(`seed: ${RUN_A.seed}`));
    expect(md).toMatch(new RegExp(`репликаций: ${RUN_A.R}`));
    expect(md).toMatch(new RegExp(`горизонт: ${RUN_A.horizon}`));
    expect(md).toMatch(/прогонов DES потрачено: \d+/);
    expect(md).toMatch(/источник: тест/);
    // the assumptions reach the report instead of being lost on the way
    expect(md).toMatch(/оценка снизу/);
    expect(a.runsUsed).toBe(41); // measured: 6 candidates + 7 scenarios × (base + 4 finalists)
  }, 300_000);
});

describe('Ф41: отбор финалистов', () => {
  const ev = (id: string, gain: number, se: number): EvaluatedIntervention => ({
    intervention: { id, kind: 'add-server', amount: 1, label: id },
    gain, se, perScenario: [], flips: [], leaderChanges: [], paidInModel: true,
    lossShare: 0, served: 100, arrivals: 100, leadP95: 0, robustnessChecked: false,
  });

  it('отставший НЕДОКАЗУЕМО проходит в финал СВЕРХ квоты — иначе шум решал бы за нас', () => {
    // c and d stand BEYOND maxFinalists=2 and can get in only by the overlap
    // of the ±2·SE intervals with the leader. Selection by the point would cut them off — and the test catches that.
    const ranked = [ev('a', 100, 10), ev('b', 99, 10), ev('c', 98, 10), ev('d', 97, 10), ev('e', 5, 1)];
    const picked = pickFinalists(ranked, 2).map((e) => e.intervention.id);
    expect(picked).toEqual(['a', 'b', 'c', 'd']);
    expect(picked).not.toContain('e');
  });

  it('отставший ДОКАЗУЕМО отсекается — иначе бюджет прогонов уходит в шум', () => {
    const ranked = [ev('a', 100, 1), ev('b', 10, 1), ev('c', 5, 1)];
    expect(pickFinalists(ranked, 1).map((e) => e.intervention.id)).toEqual(['a']);
  });

  it('пустой список не роняет', () => {
    expect(pickFinalists([], 3)).toEqual([]);
  });
});

describe('Ф41 · DoD-6: провенанс доезжает от CSV до артефакта', () => {
  /** The log is written by an independent generator (anti-circularity). */
  function csvOfMMc(opts: { lambda: number; serviceMean: number; servers: number; horizon: number; seed: number }): string {
    const rng = mulberry32(opts.seed);
    const exp = (rate: number): number => -Math.log(1 - rng()) / rate;
    const freeAt = new Array<number>(opts.servers).fill(0);
    const rows: string[] = ['arrival,start,end,node'];
    let t = exp(opts.lambda);
    while (t < opts.horizon) {
      let k = 0;
      for (let i = 1; i < freeAt.length; i++) if (freeAt[i]! < freeAt[k]!) k = i;
      const start = Math.max(t, freeAt[k]!);
      const end = start + exp(1 / opts.serviceMean);
      freeAt[k] = end;
      rows.push(`${t.toFixed(4)},${start.toFixed(4)},${end.toFixed(4)},ПРИЁМ`);
      t += exp(opts.lambda);
    }
    return rows.join('\n');
  }

  const csv = csvOfMMc({ lambda: 1.2, serviceMean: 0.6, servers: 2, horizon: 800, seed: 11 });

  it('CSV → оценки → сеть: интервалы в сети ТЕ ЖЕ, что показала вкладка Данные', () => {
    const parsed = parseLog(csv, { timeUnit: 'sec' });
    const est = estimateFromLog(parsed.records, { seed: 3 });
    const { net } = netFromEstimates(est);
    const prov = net.provenance!;
    const node = est.nodes[0]!;
    expect(prov.kind).toBe('log-import');
    expect(prov.records).toBe(est.totalRecords);
    // not "similar" numbers but THE SAME: otherwise the report would argue with the panel
    expect(prov.stations[0]!.serviceMean).toEqual(node.serviceMean);
    expect(prov.stations[0]!.lambda).toEqual(node.lambda);
    expect(prov.stations[0]!.logNode).toBe('ПРИЁМ');
    // and the point in the network is a rounding of THE SAME value, not another number
    expect(net.source.lambda).toBeCloseTo(node.lambda.value, 3);
  });

  it('сценарии строятся по настоящему интервалу лога, а не по выдуманному', () => {
    const est = estimateFromLog(parseLog(csv, { timeUnit: 'sec' }).records, { seed: 3 });
    const { net } = netFromEstimates(est);
    const set = buildScenarios(net);
    expect(set.hasProvenance).toBe(true);
    const hi = set.scenarios.find((s) => s.id === 'lambda-hi')!;
    expect(hi.net.source.lambda).toBeCloseTo(est.nodes[0]!.lambda.ci.hi, 6);
  });

  it('круг экспорт→импорт СОХРАНЯЕТ провенанс — иначе отчёт после сохранения врёт об уверенности', () => {
    const est = estimateFromLog(parseLog(csv, { timeUnit: 'sec' }).records, { seed: 3 });
    const { net } = netFromEstimates(est);
    const back = importSandbox(exportSandbox(net)).net;
    expect(back.provenance).toBeDefined();
    expect(back.provenance!.stations[0]!.serviceMean).toEqual(net.provenance!.stations[0]!.serviceMean);
    expect(back.provenance!.stations[0]!.lambda).toEqual(net.provenance!.stations[0]!.lambda);
    // and the scenarios after the round trip are the same
    expect(buildScenarios(back).scenarios.map((s) => s.id)).toEqual(buildScenarios(net).scenarios.map((s) => s.id));
  });

  it('битый провенанс — не тихая потеря: отброшен с названной причиной (01.10: громко, но локально)', () => {
    const broken = JSON.stringify({
      net: {
        source: { lambda: 1, cv: 1 },
        stations: [{ id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
        provenance: { kind: 'log-import', records: 10, window: { from: 0, to: 10 }, stations: [{ id: 'S1', logNode: 'S1' }] },
      },
    });
    const r = importSandbox(broken);
    expect(r.net.provenance).toBeUndefined();
    expect(r.warnings.join(' ')).toMatch(/^net\.provenance \(происхождение из лога\): .*records.* — отброшено$/);
  });
});

describe('Ф41: счётчик прогресса не врёт', () => {
  it('done никогда не превышает total, а в конце совпадает с числом прогонов', async () => {
    const net = overProvisioned();
    const seen: Array<{ done: number; total: number }> = [];
    const a = await buildDecision({
      net, spec: DEFAULT_ECONOMICS, candidates: candidateInterventions(net),
      scenarios: buildScenarios(net), run: runner(RUN_A), meta: meta(RUN_A),
      onProgress: (done, total) => seen.push({ done, total }),
    });
    // there may be MORE finalists than the quota (the ±2·SE overlap rule adds them),
    // and without recomputing total the counter would show "45 of 41"
    expect(seen.every((p) => p.done <= p.total)).toBe(true);
    expect(seen[seen.length - 1]!.done).toBe(a.runsUsed);
    expect(seen[seen.length - 1]!.total).toBe(a.runsUsed);
  }, 300_000);
});

describe('Ф41: неприменимый рычаг не исчезает молча', () => {
  it('интервенция, невозможная на этой сети, попадает в предупреждения с причиной', async () => {
    const net: SandboxNet = {
      source: { lambda: 1.5, cv: 1, route: 'S1' },
      // c=1: a server physically cannot be removed
      stations: [{ id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
    };
    const forced: Intervention[] = [
      { id: 'remove-server:S1', kind: 'remove-server', stationId: 'S1', amount: 1, label: '−1 прибор на «S1»' },
      { id: 'add-server:S1', kind: 'add-server', stationId: 'S1', amount: 1, label: '+1 прибор на «S1»' },
    ];
    const a = await buildDecision({
      net, spec: DEFAULT_ECONOMICS, candidates: forced, scenarios: buildScenarios(net),
      run: runner(RUN_A), meta: meta(RUN_A),
    });
    // the variant itself did not get into the ranking...
    expect(a.ranked.map((e) => e.intervention.id)).not.toContain('remove-server:S1');
    // ...but did not dissolve either: the reason is named (the same rule as in the log parser)
    expect(a.warnings.join(' ')).toMatch(/не рассматривался/);
    expect(a.warnings.join(' ')).toMatch(/меньше одного/);
  }, 300_000);
});

describe('Ф41 · ревью B-1/B-2: «срезать спрос» — это тоже потеря клиентов', () => {
  /**
   * An expensive server + overload: for the economics it pays NOT TO ADMIT a fifth of the jobs.
   * The dropped count is zero (they were not accepted rather than discarded), so the guard on
   * `dropped` stayed silent — and the verdict read "Change: cut demand by 20%".
   */
  const NET: SandboxNet = {
    source: { lambda: 3.8, cv: 1, route: 'S1' },
    stations: [{ id: 'S1', serviceMean: 1, serviceCv: 1, servers: 4, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
  };
  const SPEC: EconomicsSpec = { ...DEFAULT_ECONOMICS, costPerServer: 400 };
  const RUN_B = { seed: 777, R: 5, warmup: 500, horizon: 4_000 };

  const build = async () => buildDecision({
    net: NET, spec: SPEC, candidates: candidateInterventions(NET),
    scenarios: buildScenarios(NET), run: runner(RUN_B), meta: meta(RUN_B),
  });

  it('вариант, обслуживающий меньше заявок, НЕ становится рекомендацией', async () => {
    const a = await build();
    const shed = a.ranked.find((e) => e.intervention.kind === 'shed-demand')!;
    // it really earns — and that is exactly why it is dangerous
    expect(shed.gain).toBeGreaterThan(0);
    // ...and its "losses" by dropped are zero: the flow is cut at the entry
    expect(shed.lossShare).toBeCloseTo(0, 6);
    // ...but noticeably fewer are served than in the base
    expect(shed.served).toBeLessThan(a.baseline.economics.served * 0.9);
    expect(a.recommended?.intervention.kind).not.toBe('shed-demand');
  }, 300_000);

  it('и он не исчезает молча: сказано, что поток срезан на входе, а не отброшен', async () => {
    const a = await build();
    const w = a.warnings.join(' ');
    expect(w).toMatch(/срезать спрос/);
    expect(w).toMatch(/МЕНЬШЕ базовой конфигурации/);
    expect(w).not.toMatch(/⚠ ⚠/);
    expect(w).toMatch(/срезан на входе, а не отброшен/);
    expect(renderDecisionMarkdown(a)).toMatch(/срезан на входе/);
  }, 300_000);
});

describe('Ф41 · ревью H-7: при R=1 шум НЕ оценён — и это говорится', () => {
  it('нулевой SE не превращается в «выгода доказана»', async () => {
    const net: SandboxNet = {
      source: { lambda: 2.4, cv: 1, route: 'S1' },
      stations: [{ id: 'S1', serviceMean: 1, serviceCv: 1, servers: 3, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
    };
    const R1 = { seed: 11, R: 1, warmup: 300, horizon: 2_000 };
    const a = await buildDecision({
      net, spec: DEFAULT_ECONOMICS, candidates: candidateInterventions(net),
      scenarios: buildScenarios(net), run: runner(R1), meta: meta(R1),
    });
    expect(a.ranked[0]!.se).toBe(0);
    expect(a.verdict.kind).not.toBe('act');
    expect(a.verdict.text).toMatch(/НЕ ОЦЕНЁН/);
    expect(a.verdict.text).toMatch(/«не измерено», а не «нулевая погрешность»/);
  }, 300_000);
});

describe('Ф41 · ревью H-4: отсутствие оплаченных рычагов не роняет расчёт', () => {
  it('только «бесплатные» кандидаты → вердикт, а не крэш', async () => {
    const net: SandboxNet = {
      source: { lambda: 2.4, cv: 1.2, route: 'S1' },
      stations: [{ id: 'S1', serviceMean: 1, serviceCv: 1.4, servers: 3, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
    };
    const onlyFree = candidateInterventions(net).filter((c) => c.kind === 'faster' || c.kind === 'less-variable');
    const a = await buildDecision({
      net, spec: DEFAULT_ECONOMICS, candidates: onlyFree, scenarios: buildScenarios(net),
      run: runner(RUN_A), meta: meta(RUN_A),
    });
    expect(a.recommended).toBeNull();
    expect(a.verdict.kind).toBe('no-gain');
    // the reason is named CORRECTLY: not "no gain" but "nothing to pay the implementation price with"
    expect(a.verdict.text).toMatch(/операционную цену модель не несёт/);
    expect(a.verdict.text).toMatch(/нужна цена внедрения/);
  }, 300_000);
});

describe('Ф41 · ревью H-3: форма шума пришпилена, а не только направление', () => {
  it('SE падает как 1/√R — сверка ЧИСЛОМ на R=4 и R=16', async () => {
    const net: SandboxNet = {
      source: { lambda: 2.4, cv: 1, route: 'S1' },
      stations: [{ id: 'S1', serviceMean: 1, serviceCv: 1, servers: 3, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
    };
    const cand = candidateInterventions(net).filter((c) => c.kind === 'add-server');
    const at = async (R: number) => {
      const run = { seed: 909, R, warmup: 400, horizon: 3_000 };
      const a = await buildDecision({
        net, spec: DEFAULT_ECONOMICS, candidates: cand, scenarios: buildScenarios(net),
        run: runner(run), meta: meta(run),
      });
      return a.ranked[0]!.se;
    };
    const [se4, se16] = [await at(4), await at(16)];
    // ×4 replications → SE exactly half. A threshold "merely decreases" would let through
    // both 1/R and 1/R² — and the advice "add replications" depends on the form of the dependence
    const ratio = se16 / se4;
    expect(ratio).toBeGreaterThan(0.5 / 2.2);
    expect(ratio).toBeLessThan(0.5 * 2.2);
  }, 600_000);
});

describe('Ф41 · ревью M-8: финалист с широким интервалом не теряется', () => {
  it('пересекающийся с лидером проходит, даже если стоит ПОСЛЕ непересекающегося', () => {
    const ev = (id: string, gain: number, se: number): EvaluatedIntervention => ({
      intervention: { id, kind: 'add-server', amount: 1, label: id },
      gain, se, perScenario: [], flips: [], leaderChanges: [], paidInModel: true,
      lossShare: 0, served: 100, arrivals: 100, leadP95: 0, robustnessChecked: false,
    });
    // d lags most by the point, but its ±2·SE interval covers the leader:
    // an early exit at the first non-overlapping one (c) discarded exactly it
    const ranked = [ev('a', 100, 1), ev('b', 99, 1), ev('c', 50, 1), ev('d', 10, 100)];
    const picked = pickFinalists(ranked, 2).map((e) => e.intervention.id);
    expect(picked).toContain('d');
    expect(picked).not.toContain('c');
  });
});

describe('Ф41 · ревью H-3: форма SE пришпилена ЧИСЛОМ, а не направлением', () => {
  /**
   * The integration check "SE decreases as R grows" let through both 1/R and 1/R²
   * (the mutation sd/√R → sd/R passed all tests). The form is pinned on a pure
   * function with exact numbers: the advice "add replications" depends on the form of the dependence.
   */
  it('se = sd(разностей)/√R — ручной расчёт', () => {
    const { gain, se, pairs } = pairedGain([10, 20, 30, 40], [0, 0, 0, 0]);
    expect(pairs).toBe(4);
    expect(gain).toBeCloseTo(25, 12);
    // sd = √(((−15)²+(−5)²+5²+15²)/3) = √(500/3) = 12.909944…
    const sdExpected = Math.sqrt(500 / 3);
    expect(se).toBeCloseTo(sdExpected / Math.sqrt(4), 10);
    expect(se).toBeCloseTo(6.4549722436, 8);
    // the mutation sd/R would give 3.2275 — half as much
    expect(se).not.toBeCloseTo(sdExpected / 4, 6);
  });

  it('те же данные, вчетверо больше пар → SE ровно вдвое меньше', () => {
    const one = pairedGain([10, 20, 30, 40], [0, 0, 0, 0]);
    // the same values repeated 4 times: sd does not change, only √R does
    const four = pairedGain([10, 20, 30, 40, 10, 20, 30, 40, 10, 20, 30, 40, 10, 20, 30, 40], new Array(16).fill(0));
    expect(four.pairs).toBe(16);
    // the sample sd is slightly different (divisor n−1), so we compare with the exact formula
    const sd16 = Math.sqrt((4 * (225 + 25 + 25 + 225)) / 15);
    expect(four.se).toBeCloseTo(sd16 / 4, 10);
    /**
     * The ratio is NOT exactly 0.5 but 0.4472: the sample sd is computed with the divisor n−1
     * (Bessel's correction), and when the same values are repeated it itself slightly
     * decreases. We write the measured number, not a round "half" — rounding here
     * would hide a correction that really takes part in the SE.
     */
    expect(four.se / one.se).toBeCloseTo(0.4472135955, 8);
    // but definitely NOT 0.25, as the form sd/R would give
    expect(four.se / one.se).not.toBeCloseTo(0.25, 2);
  });

  it('одна репликация → SE не выдумывается', () => {
    expect(pairedGain([10], [0]).se).toBe(0);
    expect(pairedGain([], []).pairs).toBe(0);
  });
});

describe('Ф41: «лучшая» с отрицательной выгодой не выдаётся за находку', () => {
  it('когда все варианты хуже текущего — так и сказано', async () => {
    const net: SandboxNet = {
      source: { lambda: 2.4, cv: 1, route: 'S1' },
      stations: [{ id: 'S1', serviceMean: 1, serviceCv: 1, servers: 3, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
    };
    // an expensive server: adding capacity is clearly loss-making
    const spec: EconomicsSpec = { ...DEFAULT_ECONOMICS, costPerServer: 400 };
    const a = await buildDecision({
      net, spec, candidates: candidateInterventions(net).filter((c) => c.kind === 'add-server'),
      scenarios: buildScenarios(net), run: runner(RUN_A), meta: meta(RUN_A),
    });
    expect(a.ranked[0]!.gain).toBeLessThan(0);
    expect(a.verdict.text).toMatch(/УХУДШАЕТ результат на/);
    expect(a.verdict.text).toMatch(/Текущая конфигурация лучше всех рассмотренных изменений/);
    expect(a.verdict.text).not.toMatch(/Лучшая —/);
  }, 300_000);
});
