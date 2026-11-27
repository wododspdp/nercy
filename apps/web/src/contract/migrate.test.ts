/**
 * Locks on the 0.x ⇄ 1.0.0 migration:
 *  1. every network of the corpus passes the contract schema after migration;
 *  2. the way back is lossless: the same network (deep equality + the same hashNetwork), layout and people;
 *  3. migration runs nothing and changes no numbers: a run before and after the round trip is bit for bit;
 *  4. honest meaning: a parameter corrected after a measurement goes out as "conditional", not "measurement";
 *  5. determinism: the same input — the same package bytes.
 */
import { describe, it, expect } from 'vitest';
import { hashNetwork, simulate } from '@ops/core';
import { fullConfig } from '@ops/solver';
import { CURATED } from '@ops/tasks';
import { migrate, unmigrate, MIGRATION_TIME_UNIT_ID, type ModelPackage } from './migrate.js';
import { checkPackageShape } from './validate.js';
import {
  SANDBOX_PRESETS, SANDBOX_EXPORT_KIND, SANDBOX_EXPORT_VERSION, SANDBOX_SINK, toNetworkCfg, taskToSandboxNet,
  type SandboxNet, type SandboxExport,
} from '../logic/sandbox.js';
import { BUSINESS_TEMPLATES, DRAFT_TEMPLATES } from '../logic/business-templates.js';
import { markJournalNumbers } from '../logic/origin.js';
import type { ParamMark } from '../logic/param-marks.js';
import type { SourceTag } from '../logic/vars/types.js';

const OPTS = { packageId: 'test', createdAt: '2026-11-16T00:00:00Z' };
const exp = (net: SandboxNet, extra: Partial<SandboxExport> = {}): SandboxExport =>
  ({ kind: SANDBOX_EXPORT_KIND, version: SANDBOX_EXPORT_VERSION, net, positions: {}, ...extra });

const est = (value: number, half: number, n = 400) => ({ value, ci: { lo: value - half, hi: value + half }, n });
/** a network "as from the journal": provenance with assumptions and diagnoses + journal marks + manual marks of all kinds */
function journalNet(): SandboxNet {
  const base: SandboxNet = {
    source: { lambda: 0.8, cv: 1, route: 'S1' },
    stations: [
      { id: 'S1', serviceMean: 0.5, serviceCv: 0.9, servers: 1, out: [{ to: 'S2', prob: 0.9 }, { to: SANDBOX_SINK, prob: 0.1 }] },
      { id: 'S2', serviceMean: 0.6, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] },
    ],
    provenance: {
      kind: 'log-import', records: 400, window: { from: 0, to: 500 },
      stations: [{ id: 'S1', logNode: 'S1', records: 400, serviceMean: est(0.5, 0.02), lambda: { ...est(0.8, 0.03), window: 500 } }],
      assumptions: ['топология по частым путям', 'cv по умолчанию у S2'],
      diagnoses: [],
    } as unknown as SandboxNet['provenance'],
    idSeq: 7, edgeSeq: 3,
  };
  const n = markJournalNumbers(base);
  return {
    ...n,
    params: {
      ...n.params,
      'S2.serviceMean': { tag: 'interview', sources: [{ kind: 'interview', role: 'мастер', date: '2026-11-03' }], lo: 0.4, hi: 0.9 },
      'S2.serviceCv': { tag: 'gap' },
      'S1.to.S2': { tag: 'assumed', source: 'доля на глаз', hi: 0.95, decided: true },
      'S2.servers': { tag: 'measured', at: 2, sources: [{ kind: 'observation', note: 'хронометраж', date: '2026-10-30' }] }, // corrected: 1 in the network
      'S9.serviceMean': { tag: 'measured' }, // an orphan: there is no step S9
    },
  };
}

const corpus: Array<[string, SandboxExport]> = [
  ...BUSINESS_TEMPLATES.map((t) => [`заготовка ${t.id}`, exp(t.make())] as [string, SandboxExport]),
  ...DRAFT_TEMPLATES.map((t) => [`черновик ${t.id}`, exp(t.make())] as [string, SandboxExport]),
  ...SANDBOX_PRESETS.map((p) => [`пресет ${p.id}`, exp(p.make())] as [string, SandboxExport]),
  ...CURATED.slice(0, 6).map((t) => [`задача ${t.id}`, exp(taskToSandboxNet(t, fullConfig(t)))] as [string, SandboxExport]),
  ['сеть из журнала с метками всех видов', exp(journalNet(), {
    positions: { S1: { x: 10, y: 20 }, S2: { x: 200, y: 20 } },
    people: { S1: { family: 'приём', critical: true } },
  })],
];

describe('П1.2 миграция 0.x ⇄ «Пакет модели» 1.0.0', () => {
  it('корпус не пустой и разнообразный', () => {
    expect(corpus.length).toBeGreaterThanOrEqual(20);
  });

  for (const [name, x] of corpus) {
    it(`${name}: пакет проходит схему, путь назад — без потерь`, () => {
      const pkg = migrate(x, OPTS);
      const shape = checkPackageShape(pkg);
      expect(shape.ok ? [] : shape.errors).toEqual([]);
      const back = unmigrate(pkg);
      expect(back.net).toEqual(x.net);
      expect(hashNetwork(back.net)).toBe(hashNetwork(x.net));
      expect(back.positions).toEqual(x.positions);
      expect(back.people).toEqual(x.people);
    });
  }

  it('миграция не меняет числа: прогон до и после круга — бит-в-бит', () => {
    for (const [name, x] of corpus.slice(0, 3)) {
      const opts = { seed: 7, replication: 0, warmup: 200, horizon: 2_000 };
      const a = simulate(toNetworkCfg(x.net), opts);
      const b = simulate(toNetworkCfg(unmigrate(migrate(x, OPTS)).net), opts);
      expect(JSON.stringify(b), name).toBe(JSON.stringify(a));
    }
  });

  it('детерминизм: тот же вход — те же байты пакета', () => {
    const x = corpus[corpus.length - 1]![1];
    expect(JSON.stringify(migrate(x, OPTS))).toBe(JSON.stringify(migrate(x, OPTS)));
  });

  describe('ревью 71fcdcb: находки — замки', () => {
    const one = (mark: ParamMark): ModelPackage['parameters'][string] => {
      const n = journalNet(); n.params = { 'S1.serviceMean': mark }; delete n.provenance;
      return migrate(exp(n), OPTS).parameters['S1.serviceMean']!;
    };
    it('HIGH-1 Р2: вид источника → источник контракта (наблюдение→замер, система→журнал, аналитика→эксперт, документ)', () => {
      const src = (kind: SourceTag['kind'], tag: ParamMark['tag'] = 'assumed') => one({ tag, sources: [{ kind, role: 'кто-то', note: 'n' }] }).source;
      expect(src('analytics')).toBe('expert');
      expect(src('document')).toBe('document');
      expect(src('observation', 'measured')).toBe('measurement');
      expect(src('system', 'measured')).toBe('log');
      expect(src('interview', 'interview')).toBe('interview');
      expect(one({ tag: 'assumed' }).source).toBe('assumed');
    });
    it('MED-4: «подтверждён» — только при уверенности выше черновика', () => {
      expect(one({ tag: 'measured' })).toMatchObject({ status: 'assumed', confidence: 'draft' });
    });
    it('HIGH-2: пакет агента без legacy0x переводится назад по смыслу (вилка, решено, заметка)', () => {
      const pkg = migrate(exp(journalNet()), OPTS);
      pkg.parameters['S2.serviceMean'] = { value: { kind: 'range', min: 0.4, likely: 0.6, max: 0.9 }, source: 'interview', status: 'assumed', confidence: 'decided', note: 'со слов мастера' };
      expect(unmigrate(pkg).net.params!['S2.serviceMean']).toEqual({ tag: 'interview', source: 'со слов мастера', lo: 0.4, hi: 0.9, decided: true });
    });
    it('MED-6: число журнала без метки (файл до Б1) — в пакете есть, путь назад метку не создаёт', () => {
      const n = journalNet(); delete n.params;
      const pkg = migrate(exp(n), OPTS);
      expect(pkg.parameters['S1.serviceMean']).toMatchObject({ source: 'log', legacy0x: { absent: true } });
      expect(checkPackageShape(pkg).ok).toBe(true);
      expect(unmigrate(pkg).net).toEqual(n);
    });
    it('MED-5: единица времени — из costs.unitsPerWeek; допущение миграции — только когда её нет', () => {
      const n = journalNet(); n.costs = { unitsPerWeek: 10080 } as SandboxNet['costs'];
      const pkg = migrate(exp(n), OPTS);
      expect(pkg.model.timeUnit).toBe('minute');
      expect(pkg.assumptions.some((a) => a.id === MIGRATION_TIME_UNIT_ID)).toBe(false);
    });
  });

  describe('честный смысл меток (через originOf, не копия tag)', () => {
    const pkg: ModelPackage = migrate(exp(journalNet()), OPTS);
    const P = pkg.parameters;
    it('замер журнала → источник «журнал», подтверждён', () => {
      expect(P['S1.serviceMean']).toMatchObject({ source: 'log', status: 'confirmed', value: { kind: 'point', value: 0.5 } });
    });
    it('🔴 поправленный после замера (at=2, в сети 1) → «условно», а не «замер»', () => {
      expect(P['S2.servers']).toMatchObject({ source: 'assumed', status: 'assumed', legacy0x: { tag: 'measured', at: 2 } });
      // evidence of the earlier number (source, date) lives only in the raw data, not in the live fields
      expect(P['S2.servers']).not.toHaveProperty('sources');
      expect(P['S2.servers']).not.toHaveProperty('date');
    });
    it('«не задано» → пробел: значение null, источник unset', () => {
      expect(P['S2.serviceCv']).toMatchObject({ value: null, status: 'gap', source: 'unset', confidence: 'draft' });
    });
    it('вилка → range с вероятным = число сети; интервью — условно, черновик; дата — из источника', () => {
      expect(P['S2.serviceMean']).toMatchObject({
        value: { kind: 'range', min: 0.4, likely: 0.6, max: 0.9 }, source: 'interview', status: 'assumed', date: '2026-11-03',
      });
    });
    it('«решено» руками → confidence decided; заметка — в note', () => {
      expect(P['S1.to.S2']).toMatchObject({ confidence: 'decided', note: 'доля на глаз', value: { kind: 'range', likely: 0.9, max: 0.95 } });
    });
    it('сирота (метка без числа) — пробел с объяснением, но путь назад цел', () => {
      expect(P['S9.serviceMean']).toMatchObject({ value: null, status: 'gap' });
      expect(P['S9.serviceMean']!.question).toMatch(/метка без числа/);
    });
    it('допущения журнала + допущение миграции про единицу времени; журнал — в journalImport без допущений', () => {
      expect(pkg.assumptions.map((a) => a.origin)).toEqual(['log-import', 'log-import', 'migration']);
      expect(pkg.assumptions[2]!.id).toBe(MIGRATION_TIME_UNIT_ID);
      expect(pkg.model.timeUnit).toBe('hour');
      expect(pkg.journalImport).not.toHaveProperty('assumptions');
      expect(pkg.model).toMatchObject({ counters: { idSeq: 7, edgeSeq: 3 } });
      expect(pkg.model).not.toHaveProperty('params');
      expect(pkg.model).not.toHaveProperty('provenance');
    });
    it('хэши манифеста — от содержимого частей (правка модели меняет хэш модели, не меток)', () => {
      const x2 = journalNet(); x2.stations[0]!.serviceMean = 0.55;
      const pkg2 = migrate(exp(x2), OPTS);
      expect(pkg2.manifest.hashes.model).not.toBe(pkg.manifest.hashes.model);
      expect(pkg.manifest.hashes.model).toMatch(/^fnv64:[0-9a-f]{16}$/);
    });
  });
});
