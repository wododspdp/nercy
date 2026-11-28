/**
 * Fork lint and person labels in lint texts.
 *  L032_FORK_ZERO_BUFFER_HANDS — a fork that will never split (more zero-buffer branches than
 *    people / hands for them — over any set of branches; an own station without a buffer has more entries than servers by schedule).
 *    Reconciliation with the core: on the same models the core's deadlock detector (`forkNeverSplits`) names the same fork, and vice versa.
 *  The texts of L030/L031/L032 name a person by label (as motivation.ts does), the id only when there is no label;
 *    an anonymized `ops report` carries neither ids nor labels of people anywhere in the envelope.
 */
import { describe, it, expect } from 'vitest';
import { simulate } from '@ops/core';
import { bufferProblems } from './buffer-cycle.js';
import { exportSandbox, toNetworkCfg, SANDBOX_SINK, SANDBOX_EXPORT_KIND, SANDBOX_EXPORT_VERSION, type SandboxNet, type SandboxStation } from './sandbox.js';
import { lintPackage } from '../contract/lint.js';
import { migrate } from '../contract/migrate.js';
import { opsReport } from '../cli/ops-more.js';
import { anonymizeDeep } from './onepager.js';
import type { OpsRunArgs } from '../cli/ops-run.js';

const l032 = (net: SandboxNet) => bufferProblems(net).filter((p) => p.code === 'L032_FORK_ZERO_BUFFER_HANDS');
const br = (id: string, extra: Partial<SandboxStation> = {}): SandboxStation => ({
  id, serviceMean: 0.5, serviceCv: 1, servers: 1, staffedBy: 'pool', inputCap: 0, out: [{ to: 'J', prob: 1 }], ...extra,
});
/** S → U (own, buffer ∞) → F[branches] → J → SINK */
function forkNet(branches: SandboxStation[], resources: SandboxNet['resources'], label = false): SandboxNet {
  return {
    source: { lambda: 1 / 3, cv: 1, route: 'U' },
    stations: [{ id: 'U', serviceMean: 0.3, serviceCv: 1, servers: 1, out: [{ to: 'F', prob: 1 }] }, ...branches],
    ...(resources !== undefined ? { resources: label ? resources.map((r, i) => ({ ...r, label: ['Марта Иванова', 'Вера', 'Ольга'][i] })) : resources } : {}),
    forks: [{ id: 'F', branches: branches.map((b) => b.id) }],
    joins: [{ id: 'J', out: [{ to: SANDBOX_SINK, prob: 1 }] }],
  };
}
const one = [{ id: 'r0', skills: { FA: 1, FB: 1 } }];

describe('Б-240: L032 — fork, который не расщепит никогда', () => {
  it('один человек на две ветви пула без буфера: находка, путь — inputCap первой, текст с причиной и рычагом', () => {
    const [p, ...rest] = l032(forkNet([br('FA'), br('FB')], one));
    expect(rest).toEqual([]);
    expect(p!.steps).toEqual(['FA', 'FB']);
    expect(p!.path).toBe('/model/stations/1/inputCap');
    expect(p!.text).toBe('fork «F» не расщепит никогда: у ветвей без буфера «FA», «FB» людей, умеющих их, 1 («r0») — меньше, чем ветвей (2). '
      + 'Каждая ветвь без буфера должна начаться в миг расщепления — заявки перед fork встанут навсегда (или источник отбросит все), поток через fork — ноль');
  });
  it('с подписью — подпись, а не id', () => {
    const [p] = l032(forkNet([br('FA'), br('FB')], one, true));
    expect(p!.text).toContain('(«Марта Иванова»)');
    expect(p!.text).not.toMatch(/r0/);
  });
  it('условие Холла по набору: на три ветви трое, но на «FA», «FB» — один', () => {
    const [p] = l032(forkNet([br('FA'), br('FB'), br('FC')], [{ id: 'r0', skills: { FA: 1, FB: 1 } }, { id: 'r1', skills: { FC: 1 } }, { id: 'r2', skills: { FC: 1 } }]));
    expect(p!.text).toMatch(/у ветвей без буфера «FA», «FB» людей, умеющих их, 1 \(«r0»\) — меньше, чем ветвей \(2\)/);
    expect(p!.steps).toEqual(['FA', 'FB', 'FC']);
  });
  it('ветвь без умеющих вовсе — тоже никогда (людей 0)', () => {
    const [p] = l032(forkNet([br('FA'), br('FB')], [{ id: 'r0', skills: { FA: 1 } }]));
    expect(p!.text).toMatch(/у ветвей без буфера «FB» людей, умеющих их, 0 — меньше, чем ветвей \(1\)/);
  });
  it('расщепить можно — молчит: второй человек, буфер у ветви (пусто и 1), две руки', () => {
    expect(l032(forkNet([br('FA'), br('FB')], [{ id: 'r0', skills: { FA: 1, FB: 1 } }, { id: 'r1', skills: { FB: 1 } }]))).toEqual([]);
    const noCap = br('FB'); delete noCap.inputCap;
    expect(l032(forkNet([br('FA'), noCap], one))).toEqual([]);
    expect(l032(forkNet([br('FA'), br('FB', { inputCap: 1 })], one))).toEqual([]);
    expect(l032(forkNet([br('FA'), br('FB')], [{ id: 'r0', skills: { FA: 1, FB: 1 }, concurrency: 2 }]))).toEqual([]);
    expect(l032(forkNet([br('FA'), br('FB'), br('FC')], [{ id: 'r0', skills: { FA: 1, FB: 1 }, concurrency: 2 }, { id: 'r1', skills: { FC: 1 } }]))).toEqual([]);
  });
  it('вложенный fork: листья раскрываются', () => {
    const n = forkNet([br('FA'), br('FB')], one);
    n.forks = [{ id: 'F', branches: ['FA', 'G'] }, { id: 'G', branches: ['FB'] }];
    // F has leaves FA and FB — one person for the two; G has a single leaf FB — one person is enough for it
    expect(l032(n).map((p) => p.text.slice(0, 10) + p.steps.join())).toEqual(['fork «F» н' + 'FA,FB']);
  });
  it('своя станция без буфера на двух ветвях (вложенный fork): приборов 1 — находка; 2, смена или перерыв с двумя — нет', () => {
    const own = (extra: Partial<SandboxStation> = {}): SandboxStation => ({ id: 'O', serviceMean: 0.5, serviceCv: 1, servers: 1, inputCap: 0, out: [{ to: 'J', prob: 1 }], ...extra });
    const mk = (o: SandboxStation): SandboxNet => ({ ...forkNet([o], undefined), forks: [{ id: 'F', branches: ['O', 'G'] }, { id: 'G', branches: ['O'] }] });
    expect(l032(mk(own())).map((p) => p.text)).toEqual([expect.stringMatching(/у своей станции «O» без буфера входов ветвей 2, а приборов не бывает больше 1/)]);
    expect(l032(mk(own({ servers: 2 })))).toEqual([]);
    expect(l032(mk(own({ staffing: { period: 24, steps: [{ until: 12, servers: 1 }, { until: 24, servers: 2 }] } })))).toEqual([]);
    expect(l032(mk(own({ staffing: { period: 24, steps: [{ until: 24, servers: 1 }], breaks: [{ from: 12, to: 13, servers: 2 }] } })))).toEqual([]);
    // a rule changes servers — be careful, stay silent (as the core does)
    expect(l032({ ...mk(own()), rules: [{ id: 'X', watch: { kind: 'wip' }, above: 5, action: { kind: 'addServers', station: 'U', servers: 1 } } as never] })).toEqual([]);
  });
  it('линтер пакета: предупреждение (пакет годен), подсказка — буфер ветви или человек', () => {
    const pkg = migrate({ kind: SANDBOX_EXPORT_KIND, version: SANDBOX_EXPORT_VERSION, net: forkNet([br('FA'), br('FB')], one), positions: {} }, { packageId: 'b240', createdAt: '2026-11-23T00:00:00Z' });
    const rep = lintPackage(pkg);
    const hit = rep.issues.filter((i) => i.code === 'L032_FORK_ZERO_BUFFER_HANDS');
    expect(hit.length).toBe(1);
    expect(hit[0]!.level).toBe('warn');
    expect(hit[0]!.path).toBe('/model/stations/1/inputCap');
    expect(hit[0]!.hint).toMatch(/поставьте буфер ветви/);
    expect(rep.ok).toBe(true);
  });
  it('сверка с ядром: находка там и только там, где детектор называет этот fork «не расщепит никогда»', () => {
    const cases: SandboxNet[] = [
      forkNet([br('FA'), br('FB')], one),
      forkNet([br('FA'), br('FB'), br('FC')], [{ id: 'r0', skills: { FA: 1, FB: 1 } }, { id: 'r1', skills: { FC: 1 } }, { id: 'r2', skills: { FC: 1 } }]),
      forkNet([br('FA'), br('FB')], [{ id: 'r0', skills: { FA: 1, FB: 1 } }, { id: 'r1', skills: { FB: 1 } }]),
      forkNet([br('FA'), br('FB', { inputCap: 1 })], one),
      forkNet([br('FA'), br('FB')], [{ id: 'r0', skills: { FA: 1, FB: 1 }, concurrency: 2 }]),
    ];
    for (const n of cases) {
      const r = simulate(toNetworkCfg(n), { seed: 1, warmup: 0, horizon: 1500 });
      const core = (r.warnings ?? []).some((w) => w.includes('fork «F» не расщепит никогда'));
      expect(l032(n).length > 0).toBe(core);
      if (core) { expect(r.departures).toBe(0); expect(r.deadlock).toBeDefined(); } else expect(r.departures).toBeGreaterThan(100);
    }
  });
});

describe('Б-241: тексты линтера — подпись человека, id только без подписи', () => {
  const n243 = (label: boolean): SandboxNet => ({
    source: { lambda: 1 / 1.937, cv: 1, route: 'N0' },
    stations: [
      { id: 'N0', serviceMean: 0.2105, serviceCv: 1, servers: 1, staffedBy: 'pool', out: [{ to: 'N1', prob: 0.3195 }, { to: SANDBOX_SINK, prob: 0.6805 }] },
      { id: 'N1', serviceMean: 0.7173, serviceCv: 1, servers: 2, inputCap: 0, out: [{ to: 'N2', prob: 0.5865 }, { to: SANDBOX_SINK, prob: 0.4135 }] },
      { id: 'N2', serviceMean: 0.7607, serviceCv: 1, servers: 1, staffedBy: 'pool', inputCap: 0, out: [{ to: SANDBOX_SINK, prob: 1 }] },
    ],
    resources: [{ id: 'olga', ...(label ? { label: 'Ольга Петрова' } : {}), skills: { N0: 1, N2: 1 } }],
  });
  /** the same network without an agent (edge A → B, as the lock "not an escalation but an ordinary edge" in buffer-cycle.test.ts) */
  const b171 = (label: boolean): SandboxNet => ({
    source: { lambda: 1 / 0.8, cv: 1, route: 'A' },
    stations: [
      { id: 'A', serviceMean: 0.3, serviceCv: 1, servers: 1, staffedBy: 'pool', out: [{ to: 'B', prob: 0.25 }, { to: SANDBOX_SINK, prob: 0.75 }] },
      { id: 'B', serviceMean: 0.5, serviceCv: 1, servers: 1, staffedBy: 'pool', inputCap: 0, out: [{ to: SANDBOX_SINK, prob: 1 }] },
    ],
    resources: [
      { id: 'bot', ...(label ? { label: 'Бот Вася' } : {}), skills: { A: 2 } },
      { id: 'helen', ...(label ? { label: 'Елена' } : {}), skills: { A: 1, B: 1 }, staffing: { period: 24, steps: [{ until: 9, servers: 0 }, { until: 18, servers: 1 }, { until: 24, servers: 0 }] } },
    ],
  });
  it('L030: человек и список умеющих шаг пула — подписью', () => {
    const t = bufferProblems(n243(true)).find((p) => p.code === 'L030_ZERO_BUFFER_CYCLE')!.text;
    expect(t).toContain('человек «Ольга Петрова»');
    expect(t).toContain('«Ольга Петрова» с «N0» → «N1»');
    expect(t).toContain('шаг пула: «Ольга Петрова»');
    expect(t).not.toMatch(/olga/);
    expect(bufferProblems(n243(false)).find((p) => p.code === 'L030_ZERO_BUFFER_CYCLE')!.text).toContain('человек «olga»');
  });
  it('L031: держатель, общий человек и смена — подписью', () => {
    const t = bufferProblems(b171(true)).find((p) => p.code === 'L031_POOL_ZERO_BUFFER_SHARED')!.text;
    expect(t).toBe('«A» → «B» (шаг пула без буфера): «Бот Вася» держит готовое к «B» и ждёт «Елена», а он(и) же ведёт «A» — готовое стоит за всей очередью «A»; у «Елена» смена — за время вне смены очередь копится, и поток почти не лечится');
    expect(bufferProblems(b171(false)).find((p) => p.code === 'L031_POOL_ZERO_BUFFER_SHARED')!.text).toContain('«bot» держит готовое к «B» и ждёт «helen»');
  });

  const RUN: Omit<OpsRunArgs, 'metric'> = { net: 'x.json', out: '-', full: false, seed: 1, replications: 2, warmup: 0, horizon: 400 };
  const esc = (t: string): string => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const word = (t: string): RegExp => new RegExp(`(?<![\\p{L}\\p{N}_])${esc(t)}(?![\\p{L}\\p{N}_])`, 'gu');
  for (const [name, net, codes] of [
    ['L030, с подписью', n243(true), ['L030_ZERO_BUFFER_CYCLE']], ['L030, без подписи', n243(false), ['L030_ZERO_BUFFER_CYCLE']],
    ['L031, с подписью', b171(true), ['L031_POOL_ZERO_BUFFER_SHARED']], ['L031, без подписи', b171(false), ['L031_POOL_ZERO_BUFFER_SHARED']],
    ['L032, с подписью', forkNet([br('FA'), br('FB')], one, true), ['L032_FORK_ZERO_BUFFER_HANDS', 'E_DEADLOCK']],
    ['L032, без подписи (технический id r0)', forkNet([br('FA'), br('FB')], one), ['L032_FORK_ZERO_BUFFER_HANDS', 'E_DEADLOCK']],
  ] as const) {
    it(`обезличенный ops report (${name}): ни id, ни подписи людей нигде в конверте`, async () => {
      const doc = await opsReport(exportSandbox(net), 'x.json', RUN);
      expect(doc.status).toBe('ok');
      expect((doc.result as { anonymized?: boolean }).anonymized).toBe(true);
      const ws = doc.warnings.map((w) => w.code);
      for (const c of codes) expect(ws).toContain(c);
      const s = JSON.stringify(doc);
      for (const r of net.resources ?? []) for (const t of [r.id, r.label].filter((x): x is string => x !== undefined)) expect(s.match(word(t)), t).toBeNull();
      expect(s).toContain('Сотрудник 1');
    }, 60_000);
  }
  it('anonymizeDeep: id человека с подписью и технический id — тоже заменяются (целым словом; шаг с тем же id не трогается)', () => {
    const A = anonymizeDeep([{ id: 'olga', label: 'Ольга' }, { id: 'r0' }, { id: 'N1' }], [{ id: 'N1' }]);
    expect(A({ t: 'olga и Ольга; r0, r01; шаг N1' })).toEqual({ t: 'Сотрудник 1 и Сотрудник 1; Сотрудник 2, r01; шаг N1' });
  });
  it('с --names имена остаются (обезличивание только по умолчанию)', async () => {
    const doc = await opsReport(exportSandbox(n243(true)), 'x.json', { ...RUN, names: true });
    expect(JSON.stringify(doc)).toContain('Ольга Петрова');
  }, 60_000);
});
