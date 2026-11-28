/**
 * Linter acceptance: a set of deliberately broken models, one per code; each is caught by EXACTLY its own
 * code (the clean base — zero findings, the damage adds only its own code). Plus: the templates are free of errors, the path is a JSON
 * Pointer that really points into the package, the output is deterministic.
 */
import { describe, it, expect } from 'vitest';
import { lintPackage, type LintCode, type LintReport } from './lint.js';
import { flowVisits } from './lint-load.js';
import { arrivalWindows } from './lint-arrival.js';
import { migrate, fnv, type ModelPackage } from './migrate.js';
import { SANDBOX_EXPORT_KIND, SANDBOX_EXPORT_VERSION, SANDBOX_SINK, type SandboxNet } from '../logic/sandbox.js';
import { BUSINESS_TEMPLATES } from '../logic/business-templates.js';
import type { ParamMark } from '../logic/param-marks.js';

const OPTS = { packageId: 'lint', createdAt: '2026-11-16T00:00:00Z' };
const M: ParamMark = { tag: 'measured', sources: [{ kind: 'observation', note: 'хронометраж' }] };

/** the clean base: a tandem S1 → S2 → SINK, ρ = 0.4 / 0.6, all numbers marked */
function base(): SandboxNet {
  return {
    source: { lambda: 0.8, cv: 1, route: 'S1' },
    stations: [
      { id: 'S1', serviceMean: 0.5, serviceCv: 1, servers: 1, out: [{ to: 'S2', prob: 1 }] },
      { id: 'S2', serviceMean: 0.75, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] },
    ],
    params: Object.fromEntries(['source.lambda', 'source.cv', 'S1.serviceMean', 'S1.serviceCv', 'S1.servers', 'S2.serviceMean', 'S2.serviceCv', 'S2.servers'].map((p) => [p, M])),
  };
}
const pkgOf = (net: SandboxNet): ModelPackage =>
  migrate({ kind: SANDBOX_EXPORT_KIND, version: SANDBOX_EXPORT_VERSION, net, positions: {} }, OPTS);
/** a manual package edit — the manifest is recomputed (otherwise L017 would legitimately be added) */
const rehash = (p: ModelPackage): ModelPackage => ({ ...p, manifest: { ...p.manifest, hashes: { model: fnv(p.model), parameters: fnv(p.parameters) } } });
const codes = (r: LintReport): LintCode[] => [...new Set(r.issues.map((i) => i.code))].sort();
const mark = (n: SandboxNet, paths: string[]): SandboxNet => ({ ...n, params: { ...n.params, ...Object.fromEntries(paths.map((p) => [p, M])) } });

/** damage → which code must appear (and only it), at which level */
const CASES: Array<[LintCode, 'error' | 'warn', () => unknown]> = [
  ['L000_SHAPE', 'error', () => ({ ...pkgOf(base()), contractVersion: '2.0.0' })],
  ['L001_UNREACHABLE', 'error', () => { const n = base(); n.stations.push({ id: 'S9', serviceMean: 0.1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] }); return pkgOf(mark(n, ['S9.serviceMean', 'S9.serviceCv', 'S9.servers'])); }],
  ['L002_DEAD_END', 'error', () => { const n = base(); n.stations[1]!.out = []; return pkgOf(n); }],
  ['L003_SHARES_NOT_ONE', 'error', () => { const n = base(); n.stations[0]!.out = [{ to: 'S2', prob: 0.9 }]; return pkgOf(n); }],
  ['L004_NO_STAFF_AT_ARRIVAL', 'warn', () => { const n = base(); n.stations[0]!.servers = 2; n.stations[0]!.staffing = { steps: [{ until: 2, servers: 0 }, { until: 24, servers: 2 }], period: 24 }; return pkgOf(n); }],
  ['L005_SHIFTS_DONT_COVER', 'error', () => { // full staff 2 → ρ 0.6; mean capacity (4·2+20·1)/24 → ρ 1.03; no zero windows
    const n = base(); n.stations[0]!.serviceMean = 1.5; n.stations[0]!.servers = 2; n.stations[0]!.staffing = { steps: [{ until: 4, servers: 2 }, { until: 24, servers: 1 }], period: 24 }; return pkgOf(n); }],
  ['L006_OVERLOAD', 'error', () => { const n = base(); n.stations[1]!.serviceMean = 1.5; return pkgOf(n); }],
  ['L007_PARAM_NO_SOURCE', 'warn', () => { const n = base(); delete n.params!['S2.serviceCv']; return pkgOf(n); }],
  // a spread of −1 is caught by the schema already (L000); a time of 0 passes the shape but not the meaning
  ['L008_BAD_DISTRIBUTION', 'error', () => { const n = base(); n.stations[0]!.serviceMean = 0; return pkgOf(n); }],
  ['L009_SKILL_NOBODY_HAS', 'error', () => {
    const n = base();
    n.stations[1] = { ...n.stations[1]!, staffedBy: 'pool' };
    n.resources = [{ id: 'P1', skills: { S1: 1 } }];
    n.stations[0] = { ...n.stations[0]!, staffedBy: 'pool' };
    delete n.params!['S1.servers']; delete n.params!['S2.servers'];
    return pkgOf(n);
  }],
  ['L010_RETURN_LOOP_NO_EXIT', 'error', () => { const n = base(); n.stations[1]!.out = [{ to: 'S1', prob: 1 }]; return pkgOf(n); }],
  ['L011_MONEY_NO_TIME_UNIT', 'warn', () => { const n = base(); n.costs = { waitPerHour: { '*': 100 } } as SandboxNet['costs']; return pkgOf(n); }],
  ['L012_PARAM_GAP', 'warn', () => { const n = base(); n.params!['S2.serviceCv'] = { tag: 'gap' }; return pkgOf(n); }],
  ['L015_LEGACY_MISMATCH', 'error', () => { // the meaning is "conditional · draft", while the raw data says "measurement · decided"
    const p = pkgOf(base());
    p.parameters['S1.serviceMean'] = { ...p.parameters['S1.serviceMean']!, legacy0x: { tag: 'measured', decided: true, sources: [{ kind: 'observation', note: 'хронометраж' }] }, source: 'assumed', status: 'assumed', confidence: 'draft' };
    return rehash(p);
  }],
  ['L016_TIME_UNIT_MISMATCH', 'error', () => { const p = pkgOf(base()); p.model.timeUnit = 'minute'; (p.model as Record<string, unknown>)['costs'] = { unitsPerWeek: 168 }; return rehash(p); }],
  ['L017_HASH_STALE', 'warn', () => { const p = pkgOf(base()); p.assumptions = []; (p.model['source'] as { cv: number }).cv = 1; p.manifest.hashes.model = 'fnv64:0000000000000000'; return p; }],
  ['L013_PARAM_MISMATCH', 'error', () => {
    const p = pkgOf(base());
    p.parameters['S1.serviceMean'] = { ...p.parameters['S1.serviceMean']!, value: { kind: 'point', value: 0.9 } };
    return rehash(p);
  }],
];

describe('П1.3 линтер пакета: коды, пути, подсказки', () => {
  it('чистая база — ноль находок', () => {
    expect(lintPackage(pkgOf(base())).issues).toEqual([]);
  });

  it('каждый код покрыт порчей (L000–L017, кроме L014 — отдельный тест)', () => {
    const want: LintCode[] = ['L000_SHAPE', 'L001_UNREACHABLE', 'L002_DEAD_END', 'L003_SHARES_NOT_ONE', 'L004_NO_STAFF_AT_ARRIVAL', 'L005_SHIFTS_DONT_COVER',
      'L006_OVERLOAD', 'L007_PARAM_NO_SOURCE', 'L008_BAD_DISTRIBUTION', 'L009_SKILL_NOBODY_HAS', 'L010_RETURN_LOOP_NO_EXIT', 'L011_MONEY_NO_TIME_UNIT',
      'L012_PARAM_GAP', 'L013_PARAM_MISMATCH', 'L015_LEGACY_MISMATCH', 'L016_TIME_UNIT_MISMATCH', 'L017_HASH_STALE'];
    expect(CASES.map((c) => c[0]).sort()).toEqual(want.sort());
  });

  for (const [code, level, make] of CASES) {
    it(`порча ловится ровно своим кодом: ${code} (${level})`, () => {
      const r = lintPackage(make());
      expect(codes(r), JSON.stringify(r.issues, null, 1)).toEqual([code]);
      for (const i of r.issues) {
        expect(i.level).toBe(level);
        expect(i.path).toMatch(/^\//);
        expect(i.hint.length).toBeGreaterThan(10);
      }
      expect(r.ok).toBe(level !== 'error');
    });
  }

  it('перегруз ОБЩЕГО пула людей — L006 ошибкой на /model/resources', () => {
    const n = base();
    n.stations = n.stations.map((s) => ({ ...s, staffedBy: 'pool' as const }));
    n.resources = [{ id: 'P1', skills: { S1: 1, S2: 1 } }];
    delete n.params!['S1.servers']; delete n.params!['S2.servers'];
    const r = lintPackage(pkgOf(n)); // demand 0.8·(0.5+0.75) = 1.0 person-hours for 1 person
    expect(codes(r)).toEqual(['L006_OVERLOAD']);
    expect(r.issues[0]).toMatchObject({ level: 'error', path: '/model/resources' });
  });

  it('ревью 8a9e9b3 (LOW-14): на узел — ОДНА находка L002, а не две («нет исходящих» + «недостижим SINK»)', () => {
    const r = lintPackage(CASES.find((c) => c[0] === 'L002_DEAD_END')![2]());
    const paths = r.issues.filter((i) => i.code === 'L002_DEAD_END').map((i) => i.path);
    expect(paths).toContain('/model/stations/1');
    expect(new Set(paths).size).toBe(paths.length); // S1 behind the dead end is its own finding, but no more than one per node
  });

  it('путь — JSON Pointer, который реально указывает в пакет', () => {
    const p = CASES.find((c) => c[0] === 'L006_OVERLOAD')![2]() as ModelPackage;
    const i = lintPackage(p).issues[0]!;
    expect(i.path).toBe('/model/stations/1');
    expect((p.model['stations'] as Array<{ id: string }>)[1]!.id).toBe('S2');
    const g = lintPackage(CASES.find((c) => c[0] === 'L012_PARAM_GAP')![2]()).issues[0]!;
    expect(g).toMatchObject({ path: '/parameters/S2.serviceCv', paramId: 'S2.serviceCv' });
  });

  it('загрузка при маршрутах по классам — не молчит: L014 вместо выдуманной ρ', () => {
    const n = base();
    n.source = { ...n.source, classes: [{ id: 'a', share: 0.5, priority: 0 }, { id: 'b', share: 0.5, priority: 0 }] } as SandboxNet['source'];
    n.stations[0]!.out = [{ to: 'S2', prob: 1, classes: ['a', 'b'] } as SandboxNet['stations'][number]['out'][number]];
    const r = lintPackage(pkgOf(n));
    expect(codes(r)).toContain('L014_LOAD_NOT_CHECKED');
  });

  describe('ревью 8a9e9b3: где ρ = λ·τ/c не описывает физику — L014, а не L006 (ни ложного отказа, ни ложного «ок»)', () => {
    /** a base overloaded by the formula: S2 τ = 1.5 → ρ = 1.2 */
    const over = (): SandboxNet => { const n = base(); n.stations[1]!.serviceMean = 1.5; return n; };
    // a road and a profile with repeat left this list — the flow through them is computed, L006 is back (below)
    const COND: Array<[string, (n: SandboxNet) => void]> = [
      ['профиль прихода', (n) => { n.source = { ...n.source, profile: { kind: 'piecewise', steps: [{ until: 10, rate: 0.8 }], after: 'zero' } } as SandboxNet['source']; }],
      ['терпение', (n) => { n.source = { ...n.source, patienceMean: 2 } as SandboxNet['source']; }],
      ['конечный буфер', (n) => { n.stations[1]!.inputCap = 5; }],
      ['смены больше штата', (n) => { n.stations[1]!.staffing = { steps: [{ until: 24, servers: 3 }], period: 24 }; }],
      ['неоднородный пул', (n) => {
        n.stations = n.stations.map((s) => ({ ...s, staffedBy: 'pool' as const }));
        n.resources = [{ id: 'P1', skills: { S1: 1 } }, { id: 'P2', skills: { S1: 1, S2: 1 } }];
        delete n.params!['S1.servers']; delete n.params!['S2.servers'];
      }],
    ];
    it('сама база без условий — L006 ошибкой', () => {
      expect(codes(lintPackage(pkgOf(over())))).toEqual(['L006_OVERLOAD']);
    });
    for (const [name, apply] of COND) {
      it(`${name}: L014 вместо L006`, () => {
        const n = over(); apply(n);
        const r = lintPackage(pkgOf(n));
        expect(codes(r), JSON.stringify(r.issues, null, 1)).toContain('L014_LOAD_NOT_CHECKED');
        expect(codes(r)).not.toContain('L006_OVERLOAD');
        expect(r.issues.find((i) => i.code === 'L014_LOAD_NOT_CHECKED')!.text).toMatch(new RegExp(name === 'профиль прихода' ? 'профилю без повтора' : name === 'неоднородный пул' ? 'навыки неоднородны' : name));
      });
    }

    // the hint follows the actual reason, not "on routes by class / time / tag" for everything
    const hint = (n: SandboxNet): string | undefined => lintPackage(pkgOf(n)).issues.find((i) => i.code === 'L014_LOAD_NOT_CHECKED')?.hint;
    const BASE_HINT = 'аналитикой загрузку здесь не посчитать (причина — в тексте): её покажет только прогон (ops run)';
    const FIXABLE: Array<[string, string, (n: SandboxNet) => void]> = [
      ['профиль прихода', 'у профиля прихода задай after: "repeat" (цикл) или "hold" (последняя ступень навсегда)', (n) => { (n.source.profile as { after: string }).after = 'repeat'; }],
      ['смены больше штата', 'servers шага — полный штат: подними до самой большой смены', (n) => { n.stations[1]!.servers = 3; }],
    ];
    for (const [name, fix, apply] of FIXABLE) {
      it(`Б-355: ${name} — подсказка говорит, что поправить, и поправка правда снимает L014`, () => {
        const n = over(); COND.find(([c]) => c === name)![1](n);
        expect(hint(n)).toBe(`${BASE_HINT}; чтобы линтер посчитал её сам: ${fix}`);
        apply(n);
        expect(hint(n)).toBeUndefined();
      });
    }
    it('Б-355: вместимость дороги — подсказка «убери capacity», и без неё L014 нет', () => {
      const n = over();
      n.stations[0]!.out = [{ to: 'T1', prob: 1 }];
      n.transits = [{ id: 'T1', meanTime: 1, cv: 0.5, capacity: 3, out: [{ to: 'S2', prob: 1 }] }] as SandboxNet['transits'];
      expect(hint(n)).toBe(`${BASE_HINT}; чтобы линтер посчитал её сам: если дорога не переполняется, убери у неё capacity`);
      delete (n.transits![0] as { capacity?: number }).capacity;
      expect(hint(n)).toBeUndefined();
    });
    it('Б-355: терпение — поправки нет, только прогон; про маршруты по классам ни слова', () => {
      const n = over(); COND.find(([c]) => c === 'терпение')![1](n);
      expect(hint(n)).toBe(BASE_HINT);
    });
    it('Б-355: две причины — «причины», поправка только к той, что поправима', () => {
      const n = over(); COND.find(([c]) => c === 'терпение')![1](n); COND.find(([c]) => c === 'смены больше штата')![1](n);
      expect(hint(n)).toBe('аналитикой загрузку здесь не посчитать (причины — в тексте): её покажет только прогон (ops run); чтобы линтер посчитал её сам: servers шага — полный штат: подними до самой большой смены');
    });
  });

  for (const t of BUSINESS_TEMPLATES) {
    it(`проверенная заготовка ${t.id}: ошибок нет`, () => {
      const r = lintPackage(pkgOf(t.make()));
      expect(r.issues.filter((i) => i.level === 'error'), JSON.stringify(r.issues, null, 1)).toEqual([]);
    });
  }

  it('детерминизм: тот же пакет — те же байты отчёта', () => {
    const p = CASES[5]![2]();
    expect(JSON.stringify(lintPackage(p))).toBe(JSON.stringify(lintPackage(p)));
  });
});

describe('Б-11: L004 видит хвост расписания смен (после последней ступени людей 0)', () => {
  const l004 = (r: LintReport) => r.issues.filter((i) => i.code === 'L004_NO_STAFF_AT_ARRIVAL');
  const withStaff = (staffing: NonNullable<SandboxNet['stations'][number]['staffing']>, profile?: SandboxNet['source']['profile']): SandboxNet => {
    const n = base(); n.stations[0]!.servers = 2; n.stations[0]!.staffing = staffing;
    if (profile !== undefined) n.source = { ...n.source, profile };
    return n;
  };

  it('ступени до 18, период 24 — с 18 до 24 людей 0: предупреждение на расписании станции', () => {
    const r = l004(lintPackage(pkgOf(withStaff({ steps: [{ until: 18, servers: 2 }], period: 24 }))));
    expect(r.map((i) => [i.level, i.path])).toEqual([['warn', '/model/stations/0/staffing']]);
    expect(r[0]!.text).toContain('с 18 до конца периода 24');
  });

  it('без периода — после последней ступени людей 0 навсегда: предупреждение', () => {
    const r = l004(lintPackage(pkgOf(withStaff({ steps: [{ until: 10, servers: 2 }] }))));
    expect(r.map((i) => i.path)).toEqual(['/model/stations/0/staffing']);
    expect(r[0]!.text).toContain('после 10');
  });

  it('ступени покрывают период целиком — хвоста нет, молчит', () => {
    expect(l004(lintPackage(pkgOf(withStaff({ steps: [{ until: 18, servers: 2 }, { until: 24, servers: 1 }], period: 24 }))))).toEqual([]);
  });

  // with an arrival profile L004 is no longer muted by the L014 exit (the load is still "not checked")
  const daily = (steps: Array<[number, number]>): NonNullable<SandboxNet['source']['profile']> =>
    ({ kind: 'piecewise', after: 'repeat', steps: steps.map(([until, rate]) => ({ until, rate })) });
  const DAY = { steps: [{ until: 8, servers: 0 }, { until: 22, servers: 2 }, { until: 24, servers: 0 }], period: 24 };

  it('Б-250: профиль прихода, ночью заявки идут, а людей 0 — L004 на ночных ступенях (Б-14: загрузка теперь проверена, L014 нет)', () => {
    const rep = lintPackage(pkgOf(withStaff(DAY, daily([[8, 0.3], [22, 0.8], [24, 0.3]]))));
    expect(l004(rep).map((i) => [i.level, i.path, i.text])).toEqual([
      ['warn', '/model/stations/0/staffing/steps/0', '«S1»: с 0 до 8 людей 0, а заявки приходят'],
      ['warn', '/model/stations/0/staffing/steps/2', '«S1»: с 22 до 24 людей 0, а заявки приходят'],
    ]);
    expect(rep.issues.some((i) => i.code === 'L014_LOAD_NOT_CHECKED')).toBe(false);
  });

  it('Б-250: профиль прихода, ночью заявок нет — молчит (нули людей там, где и потока нет)', () => {
    expect(l004(lintPackage(pkgOf(withStaff(DAY, daily([[8, 0], [22, 0.8], [24, 0]])))))).toEqual([]);
  });

  it('Б-250: хвост расписания при профиле — L004, если в хвост приходят заявки', () => {
    const tail = { steps: [{ until: 18, servers: 2 }], period: 24 };
    expect(l004(lintPackage(pkgOf(withStaff(tail, daily([[18, 0.8], [24, 0.2]]))))).map((i) => i.path)).toEqual(['/model/stations/0/staffing']);
    expect(l004(lintPackage(pkgOf(withStaff(tail, daily([[18, 0.8], [24, 0]])))))).toEqual([]);
    // without a period 0 people after 10 forever; on the same day there are no items from 10 to 24, but the profile repeats — they come next morning
    const forever = l004(lintPackage(pkgOf(withStaff({ steps: [{ until: 10, servers: 2 }] }, daily([[8, 0.8], [24, 0]])))));
    expect(forever.map((i) => i.path)).toEqual(['/model/stations/0/staffing']);
    expect(forever[0]!.text).toContain('после 10 ступеней нет и периода нет');
  });

  it('Б-250: L014 по другой причине (терпение) — L004 тоже не глушится; шаг без смен — молчит', () => {
    const n = withStaff(DAY);
    n.source = { ...n.source, patienceMean: 2 };
    const rep = lintPackage(pkgOf(n));
    expect(rep.issues.some((i) => i.code === 'L014_LOAD_NOT_CHECKED')).toBe(true);
    expect(l004(rep).map((i) => i.path)).toEqual(['/model/stations/0/staffing/steps/0', '/model/stations/0/staffing/steps/2']);
    const plain = base();
    plain.source = { ...plain.source, profile: daily([[8, 0.3], [24, 0.8]]) };
    expect(l004(lintPackage(pkgOf(plain)))).toEqual([]);
  });

  it('Б-250: ветвь fork (доли маршрута там 0) — L004 видит и её', () => {
    const n = base();
    n.source = { ...n.source, route: 'F' };
    n.forks = [{ id: 'F', branches: ['S1', 'S2'] }];
    n.joins = [{ id: 'J', out: [{ to: SANDBOX_SINK, prob: 1 }] }];
    n.stations[0]!.out = [{ to: 'J', prob: 1 }];
    n.stations[1]!.out = [{ to: 'J', prob: 1 }];
    n.stations[1]!.servers = 2;
    n.stations[1]!.staffing = DAY;
    const rep = lintPackage(pkgOf(n));
    expect(rep.issues.filter((i) => i.level === 'error')).toEqual([]);
    expect(l004(rep).map((i) => i.path)).toEqual(['/model/stations/1/staffing/steps/0', '/model/stations/1/staffing/steps/2']);
  });

  it('Б-250 → Б-290: маршрут по времени суток — вход проверяется (ночью заявки приходят и к нему)', () => {
    const n = withStaff(DAY);
    n.stations[0]!.out = [
      { to: 'S2', prob: 0.5, when: { period: 24, windows: [[8, 22]] } },
      { to: SANDBOX_SINK, prob: 0.5, when: { period: 24, windows: [[22, 8]] } },
    ];
    const rep = lintPackage(pkgOf(n));
    expect(rep.issues.filter((i) => i.level === 'error')).toEqual([]);
    expect(rep.issues.some((i) => i.code === 'L014_LOAD_NOT_CHECKED')).toBe(true);
    // step S1 is the entry, at night items arrive at it too: L004 is no longer silent
    expect(l004(rep).map((i) => i.path)).toEqual(['/model/stations/0/staffing/steps/0', '/model/stations/0/staffing/steps/2']);
  });

  it('Б-250: без L014 (нет профиля и прочего) — порядок находок прежний: L004 рядом со своим шагом', () => {
    const n = withStaff(DAY);
    n.stations[1]!.serviceMean = 1.24; // S2: ρ = 0.99 — L006 on the edge
    const rep = lintPackage(pkgOf(n));
    expect(rep.issues.some((i) => i.code === 'L014_LOAD_NOT_CHECKED')).toBe(false);
    expect(rep.issues.filter((i) => i.code === 'L004_NO_STAFF_AT_ARRIVAL' || i.code === 'L006_OVERLOAD').map((i) => [i.code, i.path])).toEqual([
      ['L004_NO_STAFF_AT_ARRIVAL', '/model/stations/0/staffing/steps/0'],
      ['L004_NO_STAFF_AT_ARRIVAL', '/model/stations/0/staffing/steps/2'],
      ['L006_OVERLOAD', '/model/stations/1'],
    ]);
  });
});

describe('Б-291: L004 сравнивает смену шага с приходом НА ШАГ (смены вышестоящих, дороги), а не в систему', () => {
  /** no errors (otherwise L004 would not be reached and "silent" would be empty) */
  const l004 = (n: SandboxNet): Array<[string, string]> => {
    const r = lintPackage(pkgOf(n));
    expect(r.issues.filter((i) => i.level === 'error'), JSON.stringify(r.issues, null, 1)).toEqual([]);
    return r.issues.filter((i) => i.code === 'L004_NO_STAFF_AT_ARRIVAL').map((i) => [i.path, i.text]);
  };
  const day = (on: number, off: number, servers = 2): NonNullable<SandboxNet['stations'][number]['staffing']> =>
    ({ steps: [{ until: on, servers: 0 }, { until: off, servers }, { until: 24, servers: 0 }], period: 24 });
  /** S1 (8–22) → S2 (shifts are given) → SINK, constant flow */
  const chain = (s2: NonNullable<SandboxNet['stations'][number]['staffing']>): SandboxNet => {
    const n = base();
    n.stations[0]!.servers = 2; n.stations[0]!.staffing = day(8, 22);
    n.stations[1]!.servers = 2; n.stations[1]!.staffing = s2;
    return n;
  };

  it('как колл-центр: S1 8–22, S2 9–18 — у S2 окна прихода 8–9 и 18–23,5 (Б-350), у S1 — полные', () => {
    expect(l004(chain(day(9, 18)))).toEqual([
      ['/model/stations/0/staffing/steps/0', '«S1»: с 0 до 8 людей 0, а заявки приходят'],
      ['/model/stations/0/staffing/steps/2', '«S1»: с 22 до 24 людей 0, а заявки приходят'],
      ['/model/stations/1/staffing/steps/0', '«S2»: с 0 до 9 людей 0, а заявки приходят с 8 до 9'],
      // work started at S1 is finished after 22 — it reaches S2 until 22 + 0.5·(1 + 2·1) = 23.5
      ['/model/stations/1/staffing/steps/2', '«S2»: с 18 до 24 людей 0, а заявки приходят с 18 до 23.5'],
    ]);
  });

  it('у вышестоящего в те же часы людей нет — до шага не доходит ничего, молчит', () => {
    expect(l004(chain(day(8, 22))).map((x) => x[0])).toEqual(['/model/stations/0/staffing/steps/0', '/model/stations/0/staffing/steps/2']);
  });

  it('накопленное ночью без людей выходит утром: приход только ночью, S1 с 8 — до S2 доходит с 8', () => {
    const n = chain({ steps: [{ until: 12, servers: 0 }, { until: 24, servers: 2 }], period: 24 });
    n.source = { ...n.source, profile: { kind: 'piecewise', after: 'repeat', steps: [{ until: 6, rate: 0.8 }, { until: 24, rate: 0 }] } };
    expect(l004(n)).toEqual([
      ['/model/stations/0/staffing/steps/0', '«S1»: с 0 до 8 людей 0, а заявки приходят с 0 до 6'],
      ['/model/stations/1/staffing/steps/0', '«S2»: с 0 до 12 людей 0, а заявки приходят с 8 до 12'],
    ]);
  });

  it('дорога сдвигает приход: S1 8–18 → 2 ч в пути → S2 8–18 получает с 10 до 20', () => {
    const n = chain(day(8, 18));
    n.stations[0]!.staffing = day(8, 18);
    n.stations[0]!.out = [{ to: 'T1', prob: 1 }];
    n.transits = [{ id: 'T1', meanTime: 2, cv: 0, out: [{ to: 'S2', prob: 1 }] }] as SandboxNet['transits'];
    expect(l004(n).filter((x) => x[1].startsWith('«S2»'))).toEqual([
      ['/model/stations/1/staffing/steps/2', '«S2»: с 18 до 24 людей 0, а заявки приходят с 18 до 21.5'], // + the work tail of S1 (1.5)
    ]);
  });

  it('приход начинается на вторые сутки (дорога 30 ч) — нули людей ловятся и в следующих циклах смены', () => {
    const n = chain(day(8, 22));
    n.stations[0]!.staffing = undefined; n.stations[0]!.servers = 1;
    n.stations[0]!.out = [{ to: 'T1', prob: 1 }];
    n.transits = [{ id: 'T1', meanTime: 30, cv: 0, out: [{ to: 'S2', prob: 1 }] }] as SandboxNet['transits'];
    expect(l004(n)).toEqual([
      ['/model/stations/1/staffing/steps/0', '«S2»: с 0 до 8 людей 0, а заявки приходят'],
      ['/model/stations/1/staffing/steps/2', '«S2»: с 22 до 24 людей 0, а заявки приходят'],
    ]);
  });

  it('хвост без периода: приход доходит позже трёх длин расписания (дорога 30 ч) — всё равно L004', () => {
    const n = chain({ steps: [{ until: 5, servers: 2 }] });
    n.stations[0]!.staffing = undefined; n.stations[0]!.servers = 1;
    n.stations[0]!.out = [{ to: 'T1', prob: 1 }];
    n.transits = [{ id: 'T1', meanTime: 30, cv: 0, out: [{ to: 'S2', prob: 1 }] }] as SandboxNet['transits'];
    expect(l004(n)).toEqual([['/model/stations/1/staffing', '«S2»: после 5 ступеней нет и периода нет — людей 0 до конца прогона, а заявки приходят']]);
  });

  it('«доработать очередь» (finishQueue): вышестоящий выпускает и после конца смены', () => {
    const n = chain(day(8, 18));
    n.stations[0]!.staffing = day(8, 18);
    expect(l004(n).filter((x) => x[1].startsWith('«S2»'))).toEqual([]);
    // at least one item is worked off (τ of S1 = 0.5) — it reaches S2 after 18; until 18 + the work tail 0.5·3 = 19.5
    n.stations[0]!.finishQueue = true;
    expect(l004(n).filter((x) => x[1].startsWith('«S2»'))).toEqual([['/model/stations/1/staffing/steps/2', '«S2»: с 18 до 24 людей 0, а заявки приходят с 18 до 19.5']]);
  });

  describe('Б-350: начатая работа доделывается — выпуск шага продлён на хвост работы (среднее·(1 + 2·cv))', () => {
    const S2 = (n: SandboxNet): string | undefined => l004(n).find((x) => x[1].startsWith('«S2»'))?.[1];
    /** the end of the arrival window at S2 on the first day by the windows with the tail (`spill`) */
    const spillEnd = (n: SandboxNet, upTo = 24): number => {
      const w = arrivalWindows(n)!;
      return Math.max(...w.spill['S2']!.filter(([a]) => a < upTo).map(([, b]) => b));
    };
    it('cv 0 — хвост ровно среднее: до S2 доходит до 22,5', () => {
      const n = chain(day(9, 18));
      n.stations[0]!.serviceCv = 0;
      expect(l004(n)[3]![1]).toBe('«S2»: с 18 до 24 людей 0, а заявки приходят с 18 до 22.5');
    });
    it('темп шага (servicePace) — берётся самый медленный: ×2 → до 23', () => {
      const n = chain(day(9, 18));
      n.stations[0]!.serviceCv = 0;
      n.stations[0]!.servicePace = { steps: [{ until: 12, factor: 0.5 }, { until: 20, factor: 2 }], period: 24 };
      expect(l004(n)[3]![1]).toBe('«S2»: с 18 до 24 людей 0, а заявки приходят с 18 до 23');
    });
    it('своё время у класса — на всех шагах, как в движке: класс τ = 1, cv 0 → до 23', () => {
      const n = chain(day(9, 18));
      n.stations[0]!.serviceCv = 0;
      n.source = { ...n.source, classes: [{ id: 'a', share: 1, priority: 0, serviceMean: 1, serviceCv: 0 }] } as SandboxNet['source'];
      expect(spillEnd(n)).toBeCloseTo(23, 9);
    });
    it('пул: самый медленный человек с навыком (скорость 0,5) — хвост вдвое: 22 + 0,5·3/0,5 = 25', () => {
      const n = chain(day(9, 18));
      n.stations[0]!.staffedBy = 'pool'; delete n.stations[0]!.staffing;
      n.resources = [{ id: 'P1', skills: { S1: 1 }, staffing: day(8, 22, 1) }, { id: 'P2', skills: { S1: 0.5 }, staffing: day(8, 22, 1) }];
      expect(spillEnd(n, 23)).toBeCloseTo(25, 9);
      n.resources[1]!.skills = { S1: 2 }; // faster — the tail is no shorter than that of the slowest (P1, speed 1)
      expect(spillEnd(n, 23)).toBeCloseTo(23.5, 9);
    });
    it('в одном окне без людей: хвост, касающийся прихода, — в тексте; отдельный «доделанный к концу» кусок — нет', () => {
      // S1 always; arrival 0–10 and 15–17; S2 — people only from 0 to 10. In the window 10–24: the tail from 10 to 11.5 is "finished work"
      // (there is no arrival without the tail there), from 15 to 17 — arrival, and its tail until 18.5
      const n = base();
      n.source = { ...n.source, profile: { kind: 'piecewise', after: 'repeat', steps: [{ until: 10, rate: 0.8 }, { until: 15, rate: 0 }, { until: 17, rate: 0.8 }, { until: 24, rate: 0 }] } };
      n.stations[1]!.servers = 2; n.stations[1]!.staffing = { steps: [{ until: 10, servers: 2 }, { until: 24, servers: 0 }], period: 24 };
      expect(S2(n)).toBe('«S2»: с 10 до 24 людей 0, а заявки приходят с 15 до 18.5');
    });
    it('вышестоящий работает всегда, но приход кончился (как ACT у private reference case): «доделанное к концу» новой находки не рождает', () => {
      // arrival only from 0 to 7; S1 without shifts; S2 — from 0 to 7. The work tail of S1 reaches S2 after 7 (spill), but
      // there is no "real" arrival (without the tail) there — silent, as before: by DES that is a few items over weeks
      const n = base();
      n.source = { ...n.source, profile: { kind: 'piecewise', after: 'repeat', steps: [{ until: 7, rate: 0.8 }, { until: 24, rate: 0 }] } };
      n.stations[1]!.servers = 2; n.stations[1]!.staffing = { steps: [{ until: 7, servers: 2 }, { until: 24, servers: 0 }], period: 24 };
      expect(spillEnd(n, 12)).toBeCloseTo(8.5, 9);
      expect(arrivalWindows(n)!.at['S2']!.filter(([a]) => a < 24)).toEqual([[0, 7]]);
      expect(S2(n)).toBeUndefined();
    });
    it('ревью В3: переделка на себя у шага без смен и долгая пауза прихода — окна сходятся, L004 не пропадает', () => {
      // arrival Mon–Fri 9–18 (cycle 168), S1 without shifts with rework onto itself (τ 0.05, cv 1: tail 0.15). The tail used to be
      // added on every pass of the loop (+0.15 per pass) — the weekend pause (63 h) needed > MAX_ITER passes,
      // arrivalWindows → null, L004 at S2 vanished. Now the tail is added once per release.
      const n = base();
      const steps: Array<{ until: number; rate: number }> = [];
      for (let d = 0; d < 5; d++) steps.push({ until: 24 * d + 9, rate: 0 }, { until: 24 * d + 18, rate: 0.8 });
      steps.push({ until: 168, rate: 0 });
      n.source = { ...n.source, profile: { kind: 'piecewise', after: 'repeat', steps } };
      n.stations[0]!.serviceMean = 0.05;
      n.stations[0]!.out = [{ to: 'S1', prob: 0.1 }, { to: 'S2', prob: 0.9 }];
      n.stations[1]!.servers = 2;
      n.stations[1]!.staffing = { steps: [{ until: 58, servers: 2 }, { until: 67, servers: 0 }, { until: 168, servers: 2 }], period: 168 };
      const w = arrivalWindows(n);
      expect(w).not.toBeNull();
      // the tail of S1 — once: arrival at S2 on Wednesday — from 57 (9:00) to 66.15 (18:00 + 0.15), and no further
      expect(w!.spill['S2']!.filter(([a]) => a >= 48 && a < 72)).toEqual([[57, expect.closeTo(66.15, 9)]]);
      expect(S2(n)).toBe('«S2»: ср с 10 до 19 людей 0, а заявки приходят ср с 10 до 18.15');
    });
  });

  describe('Б-436: свои смены шага на недельном цикле — часы по суткам, а не часы недели', () => {
    /** S2: people always, except the steps [from; to) with 0 people; cycle 168 */
    const weekOff = (offs: Array<[number, number]>, tailFrom?: number): NonNullable<SandboxNet['stations'][number]['staffing']> => {
      const steps: Array<{ until: number; servers: number }> = [];
      for (const [a, b] of offs) steps.push({ until: a, servers: 2 }, { until: b, servers: 0 });
      steps.push({ until: tailFrom ?? 168, servers: 2 });
      return { steps: steps.filter((x, k) => k === 0 ? x.until > 0 : x.until > steps[k - 1]!.until), period: 168 };
    };
    const S2 = (n: SandboxNet): string[] => l004(n).filter((x) => x[1].startsWith('«S2»')).map((x) => x[1]);
    const always = (s2: NonNullable<SandboxNet['stations'][number]['staffing']>): SandboxNet => {
      const n = chain(s2); n.stations[0]!.staffing = undefined; return n;
    };
    /** the same package but with another model.timeUnit (the manifest is recomputed) */
    const withUnit = (n: SandboxNet, unit: 'minute' | 'hour'): string[] => {
      const pk = pkgOf(n);
      return lintPackage(rehash({ ...pk, model: { ...pk.model, timeUnit: unit } })).issues
        .filter((i) => i.code === 'L004_NO_STAFF_AT_ARRIVAL' && i.text.startsWith('«S2»')).map((i) => i.text);
    };

    it('ступень «среда с 10 до 19» — «ср с 10 до 19», а не «с 58 до 67»', () => {
      expect(S2(always(weekOff([[58, 67]])))).toEqual(['«S2»: ср с 10 до 19 людей 0, а заявки приходят']);
    });
    it('ступень через полночь — по дням; приход в часть окна — тоже по дням', () => {
      const n = chain(weekOff([[115, 128]])); // S1 — from 8 to 22 every day, the work tail until 23.5
      expect(S2(n)).toEqual(['«S2»: пт с 19 до 24; сб с 0 до 8 людей 0, а заявки приходят пт с 19 до 23.5']);
    });
    it('хвост цикла после последней ступени — с днём недели в скобках', () => {
      expect(S2(always(weekOff([], 160)))).toEqual(['«S2»: с 160 до конца периода 168 ступеней нет — людей 0 (вс с 16 до 24), а заявки приходят']);
    });
    it('цикл смен не неделя (24) — прежняя запись', () => {
      const n = always({ steps: [{ until: 10, servers: 2 }, { until: 19, servers: 0 }, { until: 24, servers: 2 }], period: 24 });
      expect(S2(n)).toEqual(['«S2»: с 10 до 19 людей 0, а заявки приходят']);
    });
    it('без unitsPerWeek неделю задаёт model.timeUnit: часы — свёртка; минуты — цикл 168 мин не неделя, прежняя запись', () => {
      const n = always(weekOff([[58, 67]]));
      expect(withUnit(n, 'hour')).toEqual(['«S2»: ср с 10 до 19 людей 0, а заявки приходят']);
      expect(withUnit(n, 'minute')).toEqual(['«S2»: с 58 до 67 людей 0, а заявки приходят']);
    });
    it('ревью В3: минутная модель с недельным циклом 10080 — прежний перечень, не «ср с 540 до 1080» (минуты без подписи)', () => {
      // S2: 0 people on Wednesday from 10:00 to 19:00 = minutes 3480–4020 of the week
      const s2 = { steps: [{ until: 3480, servers: 2 }, { until: 4020, servers: 0 }, { until: 10080, servers: 2 }], period: 10080 };
      const n = always(s2);
      expect(withUnit(n, 'minute')).toEqual(['«S2»: с 3480 до 4020 людей 0, а заявки приходят']);
      n.costs = { unitsPerWeek: 10080 };
      expect(S2(n)).toEqual(['«S2»: с 3480 до 4020 людей 0, а заявки приходят']);
    });
    it('unitsPerWeek задан — главнее timeUnit: 10080 при цикле 168 — прежняя запись', () => {
      const n = always(weekOff([[58, 67]]));
      n.costs = { unitsPerWeek: 10080 };
      expect(S2(n)).toEqual(['«S2»: с 58 до 67 людей 0, а заявки приходят']);
      // and the reverse: unitsPerWeek 168 with timeUnit "minutes" (that is L016) — the week is 168, folded by day
      n.costs = { unitsPerWeek: 168 };
      expect(withUnit(n, 'minute')).toEqual(['«S2»: ср с 10 до 19 людей 0, а заявки приходят']);
    });
  });

  it('календарь: в закрытые часы приходов нет — нули людей там молчат', () => {
    const n = base();
    n.stations[0]!.servers = 2; n.stations[0]!.staffing = { steps: [{ until: 8, servers: 0 }, { until: 100, servers: 2 }] };
    const before = l004(n).map((x) => x[0]);
    expect(before).toContain('/model/stations/0/staffing/steps/0');
    n.calendar = { closed: [[0, 8]] };
    expect(l004(n).map((x) => x[0])).not.toContain('/model/stations/0/staffing/steps/0');
  });

  it('профиль «держать последнюю» (hold) доходит до хвоста расписания без периода; «ноль» (zero) — нет', () => {
    const n = base();
    n.stations[0]!.servers = 2; n.stations[0]!.staffing = { steps: [{ until: 50, servers: 2 }] };
    n.source = { ...n.source, profile: { kind: 'piecewise', after: 'hold', steps: [{ until: 8, rate: 0 }, { until: 10, rate: 0.8 }] } };
    expect(l004(n).map((x) => x[0])).toEqual(['/model/stations/0/staffing']);
    n.source = { ...n.source, profile: { kind: 'piecewise', after: 'zero', steps: [{ until: 8, rate: 0 }, { until: 10, rate: 0.8 }] } };
    expect(l004(n)).toEqual([]);
  });
});

describe('Б-290: L004 при маршрутах по времени суток — приход на шаг по окнам рёбер', () => {
  /** no errors (otherwise L004 would not be reached and "silent" would be empty) */
  const l004 = (n: SandboxNet): Array<[string, string]> => {
    const r = lintPackage(pkgOf(n));
    expect(r.issues.filter((i) => i.level === 'error'), JSON.stringify(r.issues, null, 1)).toEqual([]);
    return r.issues.filter((i) => i.code === 'L004_NO_STAFF_AT_ARRIVAL').map((i) => [i.path, i.text]);
  };
  const day = (on: number, off: number): NonNullable<SandboxNet['stations'][number]['staffing']> =>
    ({ steps: [{ until: on, servers: 0 }, { until: off, servers: 2 }, { until: 24, servers: 0 }], period: 24 });
  /** S1 around the clock; by day (8–22) → S2, at night → S3 */
  const split = (s2: NonNullable<SandboxNet['stations'][number]['staffing']>, s3: NonNullable<SandboxNet['stations'][number]['staffing']>): SandboxNet => {
    const n = base();
    n.stations[0]!.out = [
      { to: 'S2', prob: 0.5, when: { period: 24, windows: [[8, 22]] } },
      { to: 'S3', prob: 0.5, when: { period: 24, windows: [[22, 8]] } },
    ];
    n.stations[1]!.servers = 2; n.stations[1]!.staffing = s2;
    n.stations.push({ id: 'S3', serviceMean: 0.5, serviceCv: 1, servers: 2, staffing: s3, out: [{ to: SANDBOX_SINK, prob: 1 }] });
    return mark(n, ['S3.serviceMean', 'S3.serviceCv', 'S3.servers', 'S1.to.S2', 'S1.to.S3']);
  };

  it('дневной шаг с дневной сменой молчит; ночной шаг с дневной сменой — L004 на всю ночь', () => {
    expect(l004(split(day(8, 22), day(8, 22)))).toEqual([
      ['/model/stations/2/staffing/steps/0', '«S3»: с 0 до 8 людей 0, а заявки приходят'],
      ['/model/stations/2/staffing/steps/2', '«S3»: с 22 до 24 людей 0, а заявки приходят'],
    ]);
  });

  it('дневной шаг со сменой уже окна ребра — L004 только на часы, где ребро открыто', () => {
    expect(l004(split(day(9, 18), { steps: [{ until: 8, servers: 2 }, { until: 22, servers: 0 }, { until: 24, servers: 2 }], period: 24 }))).toEqual([
      ['/model/stations/1/staffing/steps/0', '«S2»: с 0 до 9 людей 0, а заявки приходят с 8 до 9'],
      ['/model/stations/1/staffing/steps/2', '«S2»: с 18 до 24 людей 0, а заявки приходят с 18 до 22'],
    ]);
  });

  /** classes: "a" arrives by day and goes to S2, "b" — at night and past S2 */
  const byClass = (edge: (n: SandboxNet) => void): SandboxNet => {
    const n = base();
    n.source = { ...n.source, classes: [
      { id: 'a', share: 0.5, priority: 0, profile: { kind: 'piecewise', after: 'repeat', steps: [{ until: 8, rate: 0 }, { until: 22, rate: 0.5 }, { until: 24, rate: 0 }] } },
      { id: 'b', share: 0.5, priority: 0, profile: { kind: 'piecewise', after: 'repeat', steps: [{ until: 8, rate: 0.3 }, { until: 22, rate: 0 }, { until: 24, rate: 0.3 }] } },
    ] } as SandboxNet['source'];
    n.stations[1]!.servers = 2; n.stations[1]!.staffing = day(8, 22);
    edge(n);
    return n;
  };
  it('ребро закрыто классу (classes) — его ночной поток до шага не доходит', () => {
    expect(l004(byClass((n) => { n.stations[0]!.out = [{ to: 'S2', prob: 0.5, classes: ['a'] }, { to: SANDBOX_SINK, prob: 0.5, classes: ['b'] }]; }))).toEqual([]);
    expect(l004(byClass((n) => { n.stations[0]!.out = [{ to: 'S2', prob: 1, classes: ['a', 'b'] }]; })).map((x) => x[0]))
      .toEqual(['/model/stations/1/staffing/steps/0', '/model/stations/1/staffing/steps/2']);
  });
  it('ребро с долей 0, но единственное открытое ночью, — движок берёт его: ночной поток доходит', () => {
    const n = split(day(8, 22), day(8, 22));
    n.stations[0]!.out = [
      { to: 'S2', prob: 1, when: { period: 24, windows: [[8, 22]] } },
      { to: 'S3', prob: 0, when: { period: 24, windows: [[22, 8]] } },
    ];
    n.stations[1]!.out = [{ to: 'S3', prob: 0.1 }, { to: SANDBOX_SINK, prob: 0.9 }]; // by day S3 is reachable through S2 as well
    n.params = { ...n.params, 'S2.to.S3': M, 'S2.to.SINK': M };
    expect(l004(n).map((x) => x[0])).toEqual(['/model/stations/2/staffing/steps/0', '/model/stations/2/staffing/steps/2']);
  });

  it('ребро с долей 0, открытое меткой пути (probByTag), — поток с меткой доходит', () => {
    const n = base();
    // S1 → S2 (by day, without tags) → S4; S1 → S3 with tag "t" around the clock; S3 → S4 only by the tag
    n.stations[0]!.out = [{ to: 'S2', prob: 0.5 }, { to: 'S3', prob: 0.5, tag: 't' }];
    n.stations[1]!.servers = 2; n.stations[1]!.staffing = day(8, 22);
    n.stations[1]!.out = [{ to: 'S4', prob: 0.1 }, { to: SANDBOX_SINK, prob: 0.9 }];
    n.stations.push({ id: 'S3', serviceMean: 0.1, serviceCv: 1, servers: 1, out: [{ to: 'S4', prob: 0, probByTag: { t: 1 } }, { to: SANDBOX_SINK, prob: 1, probByTag: { t: 0 } }] });
    n.stations.push({ id: 'S4', serviceMean: 0.1, serviceCv: 1, servers: 2, staffing: day(8, 22), out: [{ to: SANDBOX_SINK, prob: 1 }] });
    const m = mark(n, ['S3.serviceMean', 'S3.serviceCv', 'S3.servers', 'S4.serviceMean', 'S4.serviceCv', 'S4.servers', 'S1.to.S2', 'S1.to.S3', 'S2.to.S4', 'S2.to.SINK', 'S3.to.S4', 'S3.to.SINK']);
    expect(l004(m).map((x) => x[0])).toEqual(['/model/stations/1/staffing/steps/0', '/model/stations/1/staffing/steps/2', '/model/stations/3/staffing/steps/0', '/model/stations/3/staffing/steps/2']);
  });

  it('своя доля класса 0 (probByClass) закрывает ребро классу', () => {
    expect(l004(byClass((n) => { n.stations[0]!.out = [{ to: 'S2', prob: 0.5, probByClass: { a: 1, b: 0 } }, { to: SANDBOX_SINK, prob: 0.5, probByClass: { a: 0, b: 1 } }]; }))).toEqual([]);
  });
});

describe('Б-11: L004 у шагов ОБЩЕГО ПУЛА — часы, когда ни у кого из людей с навыком шага нет смены', () => {
  type Res = NonNullable<SandboxNet['resources']>[number];
  const l004 = (n: SandboxNet): Array<[string, string]> => {
    const r = lintPackage(pkgOf(n));
    expect(r.issues.filter((i) => i.level === 'error'), JSON.stringify(r.issues, null, 1)).toEqual([]);
    return r.issues.filter((i) => i.code === 'L004_NO_STAFF_AT_ARRIVAL').map((i) => [i.path, i.text]);
  };
  const DAY = (on: number, off: number): NonNullable<Res['staffing']> => ({ steps: [{ until: on, servers: 0 }, { until: off, servers: 1 }, { until: 24, servers: 0 }], period: 24 });
  const pool = (people: Res[], lambda = 0.4): SandboxNet => {
    const n = base();
    n.source = { ...n.source, lambda };
    n.stations = n.stations.map((s) => ({ ...s, staffedBy: 'pool' as const }));
    n.resources = people;
    delete n.params!['S1.servers']; delete n.params!['S2.servers'];
    return n;
  };

  it('неоднородный пул (L014): S2 умеет только дневной P1 — L004 на S2 с часами без людей; S1 (P2 всегда) молчит', () => {
    const rep = l004(pool([{ id: 'P1', skills: { S1: 1, S2: 1 }, staffing: DAY(8, 20) }, { id: 'P2', skills: { S1: 1 } }]));
    expect(rep).toEqual([['/model/stations/1', '«S2»: ни у кого из людей пула с навыком шага нет смены с 0 до 8, с 20 до 24, а заявки приходят']]);
  });

  it('однородный пул (без L014): вход ловится; второй шаг получает только из смены первого — молчит (Б-291)', () => {
    const n = pool([{ id: 'P1', skills: { S1: 1, S2: 1 }, staffing: DAY(8, 20) }, { id: 'P2', skills: { S1: 1, S2: 1 }, staffing: DAY(8, 20) }]);
    expect(lintPackage(pkgOf(n)).issues.some((i) => i.code === 'L014_LOAD_NOT_CHECKED')).toBe(false);
    expect(l004(n)).toEqual([['/model/stations/0', '«S1»: ни у кого из людей пула с навыком шага нет смены с 0 до 8, с 20 до 24, а заявки приходят']]);
  });

  it('Б-350: хвост работы вышестоящего — и в часах шага пула («с 17 до 19,5», а не «до 18»)', () => {
    const rep = l004(pool([{ id: 'P1', skills: { S2: 1 }, staffing: DAY(9, 17) }, { id: 'P2', skills: { S1: 1 }, staffing: DAY(8, 18) }]));
    expect(rep.find((x) => x[1].startsWith('«S2»'))?.[1]).toBe('«S2»: ни у кого из людей пула с навыком шага нет смены с 8 до 9, с 17 до 19.5, а заявки приходят');
  });

  it('вне смены «по звонку» — человек доступен: молчит', () => {
    const onCall = { kind: 'exponential' as const, mean: 0.5 };
    const st: NonNullable<Res['staffing']> = { steps: [{ until: 8, servers: 0, onCall }, { until: 20, servers: 1 }, { until: 24, servers: 0, onCall }], period: 24 };
    expect(l004(pool([{ id: 'P1', skills: { S1: 1, S2: 1 }, staffing: st }, { id: 'P2', skills: { S1: 1 } }]))).toEqual([]);
  });

  it('смена без периода: после последней ступени человека нет до конца прогона', () => {
    const rep = l004(pool([{ id: 'P1', skills: { S1: 1, S2: 1 }, staffing: { steps: [{ until: 2, servers: 0 }, { until: 10, servers: 1 }] } }, { id: 'P2', skills: { S1: 1 } }]));
    expect(rep).toEqual([['/model/stations/1', '«S2»: ни у кого из людей пула с навыком шага нет смены с 0 до 2, после 10 до конца прогона, а заявки приходят']]);
  });

  it('разные циклы (сутки и неделя) — НОК 168: первые сутки закрыты недельной сменой, дальше ночи пустые', () => {
    const week: NonNullable<Res['staffing']> = { steps: [{ until: 24, servers: 1 }, { until: 168, servers: 0 }], period: 168 };
    const rep = l004(pool([{ id: 'P1', skills: { S1: 1, S2: 1 }, staffing: DAY(8, 20) }, { id: 'P3', skills: { S2: 1 }, staffing: week }, { id: 'P2', skills: { S1: 1 } }]));
    // the cycle = a week — by day (it used to be a list of week hours ending in "… and 1 more (shift cycle 168)")
    expect(rep).toEqual([['/model/stations/1', '«S2»: ни у кого из людей пула с навыком шага нет смены вт–вс с 0 до 8 и с 20 до 24, а заявки приходят']]);
  });

  describe('Б-352: недельный цикл смен — по суткам, а не простынёй часов недели', () => {
    /** a weekly shift: by weekday (0 = Mon) — hours [from; to) or null (a day off) */
    const weekly = (days: Array<[number, number] | null>): NonNullable<Res['staffing']> => {
      const steps: Array<{ until: number; servers: number }> = [];
      days.forEach((d, k) => {
        if (d === null) { steps.push({ until: 24 * (k + 1), servers: 0 }); return; }
        steps.push({ until: 24 * k + d[0], servers: 0 }, { until: 24 * k + d[1], servers: 1 }, { until: 24 * (k + 1), servers: 0 });
      });
      return { steps: steps.filter((s, i) => i === 0 || s.until > steps[i - 1]!.until), period: 168 };
    };
    const S2 = (people: Res[]): string => l004(pool([...people, { id: 'P2', skills: { S1: 1 } }]))[0]?.[1] ?? '';

    it('каждый день одни часы — «каждый день», ночь через полночь одним отрезком', () => {
      expect(S2([{ id: 'P1', skills: { S2: 1 }, staffing: weekly(Array(7).fill([10, 19])) }]))
        .toBe('«S2»: ни у кого из людей пула с навыком шага нет смены каждый день с 19 до 10, а заявки приходят');
    });
    it('будни и выходные: подряд идущие дни — диапазоном, выходной целиком — «весь день»', () => {
      const days: Array<[number, number] | null> = [[9, 18], [9, 18], [9, 18], [9, 18], [9, 18], null, null];
      expect(S2([{ id: 'P1', skills: { S2: 1 }, staffing: weekly(days) }]))
        .toBe('«S2»: ни у кого из людей пула с навыком шага нет смены пн–пт с 0 до 9 и с 18 до 24; сб, вс весь день, а заявки приходят');
    });
    it('дни не подряд — через запятую; два подряд — тоже через запятую (не «ср–чт»)', () => {
      // P1 — always, except Mon from 0 to 12 and all of Wed and Thu
      const off: Array<[number, number] | null> = [[12, 24], [0, 24], null, null, [0, 24], [0, 24], [0, 24]];
      expect(S2([{ id: 'P1', skills: { S2: 1 }, staffing: weekly(off) }]))
        .toBe('«S2»: ни у кого из людей пула с навыком шага нет смены пн с 0 до 12; ср, чт весь день, а заявки приходят');
    });
    it('три дня через день — перечнем, не диапазоном («пн, ср, пт», не «пн–пт»)', () => {
      const off: Array<[number, number] | null> = [null, [0, 24], null, [0, 24], null, [0, 24], [0, 24]];
      expect(S2([{ id: 'P1', skills: { S2: 1 }, staffing: weekly(off) }]))
        .toBe('«S2»: ни у кого из людей пула с навыком шага нет смены пн, ср, пт весь день, а заявки приходят');
    });
    /** the same day 7 times: the day's steps [until, people] → a weekly shift */
    const sameDays = (day: Array<[number, number]>): NonNullable<Res['staffing']> =>
      ({ steps: [0, 1, 2, 3, 4, 5, 6].flatMap((k) => day.map(([u, s]) => ({ until: 24 * k + u, servers: s }))), period: 168 });
    it('каждый день, но пусто не до конца суток — через полночь НЕ склеивает («с 0 до 8 и с 12 до 13»)', () => {
      expect(S2([{ id: 'P1', skills: { S2: 1 }, staffing: sameDays([[8, 0], [12, 1], [13, 0], [24, 1]]) }]))
        .toBe('«S2»: ни у кого из людей пула с навыком шага нет смены каждый день с 0 до 8 и с 12 до 13, а заявки приходят');
    });
    it('каждый день, пусто до конца суток, но не с 0 — тоже не склеивает («с 5 до 6 и с 20 до 24»)', () => {
      expect(S2([{ id: 'P1', skills: { S2: 1 }, staffing: sameDays([[5, 1], [6, 0], [20, 1], [24, 0]]) }]))
        .toBe('«S2»: ни у кого из людей пула с навыком шага нет смены каждый день с 5 до 6 и с 20 до 24, а заявки приходят');
    });
    it('Б-436: без unitsPerWeek, но model.timeUnit = минуты — цикл 168 не неделя: прежний перечень', () => {
      const n = pool([{ id: 'P1', skills: { S2: 1 }, staffing: weekly(Array(7).fill([10, 19])) }, { id: 'P2', skills: { S1: 1 } }]);
      const pk = pkgOf(n);
      const r = lintPackage(rehash({ ...pk, model: { ...pk.model, timeUnit: 'minute' } })).issues.find((i) => i.code === 'L004_NO_STAFF_AT_ARRIVAL')!;
      expect(r.text).toMatch(/^«S2»: ни у кого из людей пула с навыком шага нет смены с 0 до 10, с 19 до 34, .* и ещё 2 \(цикл смен 168\), а заявки приходят$/);
    });
    it('единица времени не часы (unitsPerWeek 10080) — цикл 168 не неделя: прежний перечень', () => {
      const n = pool([{ id: 'P1', skills: { S2: 1 }, staffing: weekly(Array(7).fill([10, 19])) }, { id: 'P2', skills: { S1: 1 } }]);
      n.costs = { unitsPerWeek: 10080 };
      const r = lintPackage(pkgOf(n)).issues.find((i) => i.code === 'L004_NO_STAFF_AT_ARRIVAL')!;
      expect(r.text).toMatch(/^«S2»: ни у кого из людей пула с навыком шага нет смены с 0 до 10, с 19 до 34, .* и ещё 2 \(цикл смен 168\), а заявки приходят$/);
    });
  });
});

describe('Б-14 / Б-18: ρ при профиле прихода и через дороги / развилки — L006 вернулся, где поток считается', () => {
  /** S1 → S2 → SINK; S2 τ = 1.5 → at λ 0.8 ρ = 1.2 */
  const over = (): SandboxNet => { const n = base(); n.stations[1]!.serviceMean = 1.5; return n; };
  const rep = (n: SandboxNet): LintReport => lintPackage(pkgOf(n));
  const l006 = (r: LintReport): Array<[string, string, string]> => r.issues.filter((i) => i.code === 'L006_OVERLOAD').map((i) => [i.level, i.path, i.text]);
  const l014 = (r: LintReport): string | undefined => r.issues.find((i) => i.code === 'L014_LOAD_NOT_CHECKED')?.text;

  it('дорога (в т. ч. партией): поток через неё сохраняется — L006 ошибкой, L014 нет', () => {
    const n = over();
    n.stations[0]!.out = [{ to: 'T1', prob: 1 }];
    n.transits = [{ id: 'T1', meanTime: 1, cv: 0.5, batch: { size: 5, timeout: 24 }, out: [{ to: 'S2', prob: 1 }] }] as SandboxNet['transits'];
    const r = rep(n);
    expect(l014(r)).toBeUndefined();
    expect(l006(r)).toEqual([['error', '/model/stations/1', '«S2»: загрузка ρ = 1.20 ≥ 1']]);
  });

  it('Б-18: мастерская с λ = 9 — перегруз станков ловится (раньше L014 из-за отгрузки партией)', () => {
    const n = BUSINESS_TEMPLATES.find((t) => t.id === 'biz-workshop')!.make();
    n.source = { ...n.source, lambda: 9 };
    const r = rep(n);
    expect(l014(r)).toBeUndefined();
    expect(l006(r).map((x) => [x[0], x[1]])).toContainEqual(['error', '/model/stations/1']);
    expect(r.ok).toBe(false);
  });

  /** entry F → branches S1 and S2 → join J → SINK */
  const forked = (): SandboxNet => {
    const n = over();
    n.source = { ...n.source, route: 'F' };
    n.forks = [{ id: 'F', branches: ['S1', 'S2'] }];
    n.joins = [{ id: 'J', out: [{ to: SANDBOX_SINK, prob: 1 }] }];
    n.stations[0]!.out = [{ to: 'J', prob: 1 }];
    n.stations[1]!.out = [{ to: 'J', prob: 1 }];
    return n;
  };
  it('развилка и сборка: каждой ветви — весь поток; за сборкой — поток развилки', () => {
    const n = forked();
    expect(l006(rep(n))).toEqual([['error', '/model/stations/1', '«S2»: загрузка ρ = 1.20 ≥ 1']]);
    // one more step behind the join: the flow there = the fork flow (0.8), not the sum of the branches (1.6)
    n.stations[1]!.serviceMean = 0.75;
    n.joins![0]!.out = [{ to: 'S3', prob: 1 }];
    n.stations.push({ id: 'S3', serviceMean: 1.2, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] });
    const r = rep(mark(n, ['S3.serviceMean', 'S3.serviceCv', 'S3.servers']));
    expect(l014(r)).toBeUndefined();
    expect(l006(r)).toEqual([['warn', '/model/stations/2', '«S3»: загрузка ρ = 0.96 — на грани насыщения']]);
  });
  it('ветка уходит мимо сборки — L014 с причиной, ρ не выдумывается', () => {
    const n = forked();
    n.stations[0]!.out = [{ to: 'J', prob: 0.9 }, { to: SANDBOX_SINK, prob: 0.1 }];
    const r = rep(mark(n, ['S1.to.J', 'S1.to.SINK']));
    expect(l014(r)).toMatch(/мимо сборки/);
    expect(l006(r)).toEqual([]);
  });
  it('в сборку ведёт ребро не из ветвей её развилки — L014', () => {
    const n = forked();
    n.source = { ...n.source, route: 'S0' };
    n.stations.unshift({ id: 'S0', serviceMean: 0.1, serviceCv: 1, servers: 1, out: [{ to: 'F', prob: 0.5 }, { to: 'J', prob: 0.5 }] });
    expect(l014(rep(mark(n, ['S0.serviceMean', 'S0.serviceCv', 'S0.servers', 'S0.to.F', 'S0.to.J'])))).toMatch(/не из ветвей её развилки/);
  });
  // "a fork inside a branch of another fork" never gets to the load check: the validator rejects it (a branch bypasses the barrier)
  it('вместимость дороги — L014 с причиной', () => {
    const n = over();
    n.stations[0]!.out = [{ to: 'T1', prob: 1 }];
    n.transits = [{ id: 'T1', meanTime: 1, cv: 0.5, capacity: 3, out: [{ to: 'S2', prob: 1 }] }] as SandboxNet['transits'];
    expect(l014(rep(n))).toMatch(/вместимость дороги/);
  });

  const daily = (steps: Array<[number, number]>, after: 'repeat' | 'hold' = 'repeat'): NonNullable<SandboxNet['source']['profile']> =>
    ({ kind: 'piecewise', after, steps: steps.map(([until, rate]) => ({ until, rate })) });
  it('профиль с повтором: ρ по СРЕДНЕЙ λ профиля (а не по source.lambda)', () => {
    const n = over(); // λ̄ = (12·0,4 + 12·1,6)/24 = 1,0 → S2 ρ = 1,5
    n.source = { ...n.source, profile: daily([[12, 0.4], [24, 1.6]]) };
    expect(l006(rep(n))).toEqual([['error', '/model/stations/1', '«S2»: загрузка ρ = 1.50 ≥ 1']]);
    n.source = { ...n.source, profile: daily([[12, 0.2], [24, 0.6]]) }; // λ̄ = 0,4 → ρ = 0,6
    expect(l006(rep(n))).toEqual([]);
  });
  it('профиль «держать последнюю» (hold): в долгую — λ последней ступени', () => {
    const n = over(); // steps 0.1 → 0.8 and then 0.8: S2 ρ = 1.2 (by the mean of the steps it would be 0.68)
    n.source = { ...n.source, profile: daily([[10, 0.1], [20, 0.8]], 'hold') };
    expect(l006(rep(n)).map((x) => `${x[0]} ${x[2]}`)).toEqual(['error «S2»: загрузка ρ = 1.20 ≥ 1']);
  });
  it('пик профиля на входе: в среднем справляемся, в пик — нет: L006 предупреждением; шаг ниже по пути — молчит (пик сглажен)', () => {
    const n = base(); // λ̄ = 1, peak 1.6; S1 τ 0.75 → ρ̄ 0.75, at the peak 1.2; S2 τ 0.75 — also 0.75 on average
    n.stations[0]!.serviceMean = 0.75;
    n.source = { ...n.source, profile: daily([[12, 0.4], [24, 1.6]]) };
    expect(l006(rep(n))).toEqual([['warn', '/model/stations/0', '«S1»: в пик прихода (λ = 1.6) ρ = 1.20 ≥ 1 при среднем 0.75 — очередь копится в пик и рассасывается после']]);
  });
  it('синусоида: средняя — основание, пик — основание + амплитуда', () => {
    const n = base();
    n.stations[0]!.serviceMean = 0.9; // λ̄ 0.8 → ρ̄ 0.72; peak 1.2 → 1.08
    n.source = { ...n.source, profile: { kind: 'sinusoid', base: 0.8, amp: 0.4, period: 24 } };
    expect(l006(rep(n)).map((x) => x[2])).toEqual(['«S1»: в пик прихода (λ = 1.2) ρ = 1.08 ≥ 1 при среднем 0.72 — очередь копится в пик и рассасывается после']);
  });
  it('пик за дорогой — шаг «прямой» (очереди выше нет); за партией — нет (пачка, пик не граница)', () => {
    const n = base();
    n.stations[0]!.serviceMean = 0.1;
    n.stations[1]!.serviceMean = 0.75;
    n.source = { ...n.source, route: 'T1', profile: daily([[12, 0.4], [24, 1.6]]) };
    n.transits = [{ id: 'T1', meanTime: 1, cv: 0, out: [{ to: 'S2', prob: 1 }] }] as SandboxNet['transits'];
    n.stations[1]!.out = [{ to: 'S1', prob: 1 }];
    n.stations[0]!.out = [{ to: SANDBOX_SINK, prob: 1 }];
    expect(l006(rep(n)).map((x) => x[1])).toEqual(['/model/stations/1']);
    n.transits = [{ id: 'T1', meanTime: 1, cv: 0, batch: { size: 5, timeout: 2 }, out: [{ to: 'S2', prob: 1 }] }] as SandboxNet['transits'];
    expect(l006(rep(n))).toEqual([]);
  });
  it('у всех классов свой профиль — общий source.lambda в поток не входит (как в движке)', () => {
    const n = over(); // λ̄ = 0.3 + 0.3 = 0.6 → S2 ρ = 0.9; with source.lambda 0.8 on top it would be 2.1
    n.source = { ...n.source, classes: [
      { id: 'a', share: 1, priority: 0, profile: daily([[24, 0.3]]) },
      { id: 'b', share: 1, priority: 0, profile: daily([[24, 0.3]]) },
    ] } as SandboxNet['source'];
    const r = rep(n);
    expect(l014(r)).toBeUndefined();
    expect(l006(r)).toEqual([]);
  });
  it('классы со своим профилем и своим временем — L014 с причиной', () => {
    const n = base();
    n.source = { ...n.source, classes: [
      { id: 'a', share: 1, priority: 0, serviceMean: 0.3, profile: daily([[12, 0.4], [24, 0.2]]) },
      { id: 'b', share: 1, priority: 0 },
    ] } as SandboxNet['source'];
    expect(l014(rep(n))).toMatch(/свой профиль прихода и своё время/);
  });
  it('повтор «в себя» с пределом попыток: поток с уходом в DLQ (p_eff), как у visitRatios', () => {
    const n = base(); // S2: a loop with p 0.5, 1 retry → v = 1.5 (not 2): ρ = 0.8·1.5·0.7 = 0.84, not 1.12
    n.stations[1]!.serviceMean = 0.7;
    n.stations[1]!.out = [{ to: 'S2', prob: 0.5, retry: { maxAttempts: 1 } }, { to: SANDBOX_SINK, prob: 0.5 }];
    const r = rep(mark(n, ['S2.to.S2', 'S2.to.SINK']));
    expect(r.issues.filter((i) => i.level === 'error')).toEqual([]);
    expect(l006(r)).toEqual([]);
  });
});

describe('Б-14: flowVisits — формы сборок, которые валидатор сегодня отклоняет, всё равно не дают выдуманной ρ', () => {
  const st = (id: string, to: string): SandboxNet['stations'][number] => ({ id, serviceMean: 0.1, serviceCv: 1, servers: 1, out: [{ to, prob: 1 }] });
  const why = (n: SandboxNet): string | undefined => { const f = flowVisits(n); return 'why' in f ? f.why : undefined; };
  const src = { lambda: 0.5, cv: 1, route: 'F' };
  it('развилка внутри ветки', () => {
    expect(why({ source: src, stations: [st('S1', 'F2'), st('S2', 'J'), st('S3', 'J'), st('S4', 'J')],
      forks: [{ id: 'F', branches: ['S1', 'S2'] }, { id: 'F2', branches: ['S3', 'S4'] }], joins: [{ id: 'J', out: [{ to: SANDBOX_SINK, prob: 1 }] }] })).toMatch(/развилка внутри ветки/);
  });
  it('ветки одной развилки — в разные сборки', () => {
    expect(why({ source: src, stations: [st('S1', 'J1'), st('S2', 'J2')], forks: [{ id: 'F', branches: ['S1', 'S2'] }],
      joins: [{ id: 'J1', out: [{ to: SANDBOX_SINK, prob: 1 }] }, { id: 'J2', out: [{ to: SANDBOX_SINK, prob: 1 }] }] })).toMatch(/разные сборки/);
  });
  it('к одной сборке — две развилки', () => {
    expect(why({ source: { ...src, route: 'F' }, stations: [st('S1', 'J'), st('S2', 'F2'), st('S3', 'J'), st('S4', 'J')],
      forks: [{ id: 'F', branches: ['S1', 'S2'] }, { id: 'F2', branches: ['S3', 'S4'] }], joins: [{ id: 'J', out: [{ to: SANDBOX_SINK, prob: 1 }] }] })).toBeDefined();
    expect(why({ source: { ...src, route: 'S0' }, stations: [{ ...st('S0', 'F'), out: [{ to: 'F', prob: 0.5 }, { to: 'F2', prob: 0.5 }] }, st('S1', 'J'), st('S2', 'J'), st('S3', 'J'), st('S4', 'J')],
      forks: [{ id: 'F', branches: ['S1', 'S2'] }, { id: 'F2', branches: ['S3', 'S4'] }], joins: [{ id: 'J', out: [{ to: SANDBOX_SINK, prob: 1 }] }] })).toMatch(/несколько развилок/);
  });
  it('сборка без развилки', () => {
    expect(why({ source: { ...src, route: 'S1' }, stations: [st('S1', 'J')], joins: [{ id: 'J', out: [{ to: SANDBOX_SINK, prob: 1 }] }] })).toMatch(/сборка без развилки/);
  });
});

describe('informalPaths[].decision "undecided" and agentFit.physical (e2e friction F3/F10)', () => {
  const withInformal = (decision: string): unknown => ({ ...pkgOf(base()), informalPaths: [{ id: 'promise-time', description: 'обещают срок, ни у кого не спросив', decision }] });
  it('"undecided" passes the schema and gives exactly L044 (warn) at the decision; "risk" — clean; an unknown word — L000', () => {
    const r = lintPackage(withInformal('undecided'));
    expect(r.ok).toBe(true);
    expect(r.issues.map((i) => [i.code, i.level, i.path])).toEqual([['L044_INFORMAL_UNDECIDED', 'warn', '/informalPaths/0/decision']]);
    expect(r.issues[0]!.text).toMatch(/«promise-time»: решение не принято/);
    expect(lintPackage(withInformal('risk')).issues).toEqual([]);
    expect(codes(lintPackage(withInformal('later')))).toEqual(['L000_SHAPE']);
  });
  it('agentFit.physical: a boolean passes the schema and the import; a string is a shape error', () => {
    const p = (v: unknown): unknown => { const x = pkgOf(base()); (x.model['stations'] as Array<Record<string, unknown>>)[0]!['agentFit'] = { physical: v }; return rehash(x); };
    expect(lintPackage(p(true)).issues).toEqual([]);
    expect(lintPackage(p(false)).issues).toEqual([]);
    expect(codes(lintPackage(p('yes')))).toEqual(['L000_SHAPE']);
  });
});
