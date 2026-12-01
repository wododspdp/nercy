/**
 * The public proof, one command (`pnpm proof`, also part of `pnpm test` and CI):
 *  - the catalog: every field filled, thresholds equal to the tool's, the version bumped on any rule change;
 *  - synthetic cases: every signal with a rule has a case where it must fire and one where it must not;
 *  - run records: valid by schema; the summary is built by the script, not by hand;
 *  - anonymization: the privacy gate fails on everything forbidden in evidence/.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DETECTORS, runDetector } from '../logic/signals/detect.js';
import { loadParts } from '../logic/signals/load.js';
import { DEFAULT_PARAMS } from '../logic/signals/params.js';
import { check } from './check-private.js';
import {
  buildSummary, FORBIDDEN, fingerprint, listFiles, loadCatalog, loadPolicy, loadVersions, readJson, readSeal, REPO, rel, runFiles, sealSummary,
  validateRun, type RunRecord,
} from './lib.js';

const catalog = loadCatalog();
const filled = (v: unknown): boolean => (typeof v === 'string' ? v.trim().length > 0 : Array.isArray(v) ? v.length > 0 : v !== null && v !== undefined);

describe('catalog', () => {
  it('has the twelve signals, each code once', () => {
    expect(catalog.signals.map((s) => s.code)).toEqual(DETECTORS.map((d) => d.code));
  });
  it('every record is filled: code, name, rule, thresholds, data, question, check of the fix, placement', () => {
    for (const s of catalog.signals) {
      for (const k of ['code', 'name', 'rule', 'data', 'question', 'verify_fix'] as const) expect(filled(s[k]), `${s.code}.${k}`).toBe(true);
      expect(Object.keys(s.thresholds).length, `${s.code}.thresholds`).toBeGreaterThan(0);
      expect(typeof s.placement.allowed, `${s.code}.placement`).toBe('boolean');
      expect(filled(s.placement.note), `${s.code}.placement.note`).toBe(true);
    }
  });
  it('thresholds are the ones the tool runs with', () => {
    const params = DEFAULT_PARAMS as unknown as Record<string, unknown>;
    for (const s of catalog.signals) expect(s.thresholds, s.code).toEqual(params[s.code]);
    expect(catalog.severity.thresholds).toEqual(DEFAULT_PARAMS.severity);
  });
  it('a signal has state "rule" exactly when its detector is built', () => {
    for (const d of DETECTORS) expect(catalog.signals.find((s) => s.code === d.code)!.state, d.code).toBe(d.implemented ? 'rule' : 'skeleton');
  });
  it('placement follows principle 11: no placement for P1, P3, P7', () => {
    expect(catalog.signals.filter((s) => !s.placement.allowed).map((s) => s.code)).toEqual(['P1', 'P3', 'P7']);
  });
  it('the version changes with any rule or threshold: the fingerprint of the current version is recorded', () => {
    const vs = loadVersions();
    const last = vs[vs.length - 1]!;
    expect(last.version, 'catalog.json version = last line of versions.json').toBe(catalog.version);
    expect(fingerprint(catalog), 'a rule, threshold, state or placement changed: bump the version, add a line to versions.json and CHANGELOG.md').toBe(last.fingerprint);
    expect(new Set(vs.map((v) => v.fingerprint)).size, 'two versions with the same content').toBe(vs.length);
    for (const v of vs) expect(filled(v.why), `${v.version}.why`).toBe(true);
  });
  it('CHANGELOG.md names the catalog version', () => {
    expect(readFileSync(join(REPO, 'CHANGELOG.md'), 'utf8')).toContain(`Catalog ${catalog.version}`);
  });
  it('the fingerprint reacts to a threshold change (the guard is not blind)', () => {
    const changed = JSON.parse(JSON.stringify(catalog)) as typeof catalog;
    (changed.signals[0]!.thresholds as Record<string, number>)['maxPersons'] = 2;
    expect(fingerprint(changed)).not.toBe(fingerprint(catalog));
  });
});

describe('synthetic cases', () => {
  const caseDirs = [...new Set(listFiles(join(REPO, 'cases')).filter((f) => f.endsWith('expect.json')).map((f) => rel(join(f, '..'))))];
  it('every signal with a rule has at least one case where it fires and one where it does not', () => {
    for (const s of catalog.signals.filter((x) => x.state === 'rule')) {
      const exp = s.cases.map((c) => readJson<{ signal: string; fires: boolean }>(join(REPO, c, 'expect.json')));
      expect(exp.every((e) => e.signal === s.code), s.code).toBe(true);
      expect(exp.some((e) => e.fires), `${s.code}: a case where it must fire`).toBe(true);
      expect(exp.some((e) => !e.fires), `${s.code}: a case where it must not fire`).toBe(true);
    }
  });
  it('every case folder is listed in the catalog', () => {
    const listed = new Set(catalog.signals.flatMap((s) => s.cases));
    for (const c of caseDirs) expect(listed.has(c), c).toBe(true);
  });
  for (const dir of caseDirs) {
    it(`${dir}: the detector does what the case expects`, () => {
      const exp = readJson<{ signal: string; fires: boolean; why: string }>(join(REPO, dir, 'expect.json'));
      const parts = listFiles(join(REPO, dir)).filter((f) => !f.endsWith('expect.json')).map((f) => ({ file: rel(f), text: readFileSync(f, 'utf8'), group: dir }));
      const r = loadParts(parts);
      if ('errors' in r) throw new Error(JSON.stringify(r.errors));
      const d = DETECTORS.find((x) => x.code === exp.signal)!;
      const res = runDetector(d, r.loaded.input);
      expect(res.status, `${dir}: the detector must run on this data`).toBe('ran');
      const cards = res.status === 'ran' ? res.cards.filter((c) => c.signal === exp.signal) : [];
      expect(cards.length > 0, `${dir}: ${exp.why}`).toBe(exp.fires);
    });
  }
  it('cases are invented: every piece of evidence is marked synthetic or is a synthetic chat', () => {
    for (const f of listFiles(join(REPO, 'cases')).filter((x) => x.endsWith('schema.json'))) {
      const t = readFileSync(f, 'utf8');
      expect(t, rel(f)).not.toMatch(/https?:\/\/|@[A-Za-z]/);
      expect(t, rel(f)).toMatch(/synthetic/);
    }
  });
});

describe('bench (synthetic cases for the signs without a rule, independent of the ops code)', () => {
  const skeleton = catalog.signals.filter((s) => s.state === 'skeleton');
  it('every skeleton sign has a case where it must fire and one where it must not', () => {
    for (const s of skeleton) {
      for (const v of ['fires', 'quiet'] as const) {
        const f = join(REPO, 'bench', s.code.toLowerCase(), v, 'expect.json');
        expect(existsSync(f), rel(f)).toBe(true);
        const e = readJson<{ signal: string; fires: boolean; catalog_version: string; points: unknown[]; why: string }>(f);
        expect(e.signal, rel(f)).toBe(s.code);
        expect(e.fires, rel(f)).toBe(v === 'fires');
        expect(e.catalog_version, rel(f)).toBe(catalog.version);
        expect(e.points.length > 0, `${rel(f)}: points only when it fires`).toBe(e.fires);
        expect(e.why.length > 0, rel(f)).toBe(true);
      }
    }
  });
  it('bench inputs are invented and do not give the answer away', () => {
    const inputs = listFiles(join(REPO, 'bench')).filter((f) => /[\\/]input[\\/]/.test(f));
    expect(inputs.length).toBeGreaterThan(0);
    for (const f of inputs) {
      const t = readFileSync(f, 'utf8');
      expect(t, rel(f)).not.toMatch(/https?:\/\/|@[A-Za-z]|\bP(?:[1-9]|1[0-2])\b|fires|quiet|expect/);
    }
  });
});

const good: RunRecord = {
  kind: 'nercy_run', version: 1, business: { code: 'B01', type: 'services', size: '6-15', access_step: 1, systems: ['chat', 'crm'] },
  period: '2026-Q4', catalog_version: '1.0.0', tool_commit: 'abc1234',
  signals: [{ code: 'P1', fired: 3, confirmed: 2, false: 1, fixed: 1, accepted_risk: 1, open: 0 }],
  opponent: { top_n: 20, hits: { ops: 9, opponent: 6 }, precision: { ops: 0.8, opponent: 0.6 }, stability: { ops: 0.9, opponent: 0.5 } },
  placement: { recommended: 2, done: 1 }, consent: 'yes', consent_month: '2026-11',
};

describe('run records and summary', () => {
  const runs = runFiles(join(REPO, 'evidence/runs'));
  it('every published record is valid by the schema', () => {
    for (const f of runs) expect(validateRun(readJson(f)), rel(f)).toEqual([]);
  });
  it('the schema accepts a good record and rejects free text, exact dates and broken counts', () => {
    expect(validateRun(good)).toEqual([]);
    expect(validateRun({ ...good, business: { ...good.business, type: 'Acme Rentals' } }).length).toBeGreaterThan(0);
    expect(validateRun({ ...good, business: { ...good.business, name: 'Acme' } }).length).toBeGreaterThan(0);
    expect(validateRun({ ...good, period: '2026-11-14' }).length).toBeGreaterThan(0);
    expect(validateRun({ ...good, note: 'the owner said …' }).length).toBeGreaterThan(0);
    expect(validateRun({ ...good, signals: [{ ...good.signals[0]!, open: 5 }] }).length).toBeGreaterThan(0);
    expect(validateRun({ ...good, signals: [{ ...good.signals[0]!, fixed: 2, accepted_risk: 1 }] }).length).toBeGreaterThan(0);
  });
  it('SUMMARY.md is built by the script: sealed, and equal to a rebuild when built from published records', () => {
    const text = readFileSync(join(REPO, 'evidence/SUMMARY.md'), 'utf8');
    const seal = readSeal(text);
    expect(seal, 'no seal line: rebuild with pnpm proof:summary').not.toBeNull();
    expect(seal!.ok, 'SUMMARY.md was edited by hand: rebuild with pnpm proof:summary').toBe(true);
    expect(seal!.body.split('\n')[0]).toMatch(/^Businesses: \d+ · runs: \d+ · generated: \d{4}-\d{2}-\d{2}$/);
    if (seal!.source === 'repo') {
      const date = /generated: (\d{4}-\d{2}-\d{2})/.exec(seal!.body)![1]!;
      expect(seal!.records).toBe(runs.length);
      expect(seal!.body).toBe(buildSummary(runs.map((f) => readJson<RunRecord>(f)), catalog, loadPolicy(), date));
    }
  });
  it('the summary counts per signal, keeps fixed and accepted risk apart, and hides types below the threshold', () => {
    const b2: RunRecord = { ...good, business: { ...good.business, code: 'B02', type: 'clinic' }, signals: [{ code: 'P1', fired: 0, confirmed: 0, false: 0, fixed: 0, accepted_risk: 0, open: 0 }] };
    const closed = buildSummary([good, b2], catalog, { publish_per_run_from_businesses: null, consent_method: null, note: '' }, '2026-12-01');
    expect(closed.split('\n')[0]).toBe('Businesses: 2 · runs: 2 · generated: 2026-12-01');
    expect(closed).toContain('| P1 | A single recipient of alarms | 1 of 2 | 67 % | 50 % | 50 % |');
    expect(closed).not.toContain('clinic');
    expect(closed).not.toContain('services');
    const open = buildSummary([good, b2], catalog, { publish_per_run_from_businesses: 2, consent_method: 'x', note: '' }, '2026-12-01');
    expect(open).toContain('| B02 | clinic |');
    const noConsent = buildSummary([{ ...good, consent: 'no' }], catalog, { publish_per_run_from_businesses: 1, consent_method: 'x', note: '' }, '2026-12-01');
    expect(noConsent.split('\n')[0]).toBe('Businesses: 0 · runs: 0 · generated: 2026-12-01');
  });
  it('a hand edit of a sealed summary is caught', () => {
    const s = sealSummary('Businesses: 1 · runs: 1 · generated: 2026-12-01\n', 'local', 1);
    expect(readSeal(s)!.ok).toBe(true);
    expect(readSeal(s.replace('Businesses: 1', 'Businesses: 9'))!.ok).toBe(false);
  });
});

describe('anonymization gate', () => {
  const file = (path: string, text: string) => ({ path, read: () => Buffer.from(text) });
  const samples: Record<string, string> = {
    email: 'write to owner@example.com', 'url or domain': 'see acme-rent.ge', handle: 'ask @acme_manager', phone: 'call +995 555 12 34 56',
    'exact date': 'it broke on 2026-11-14', 'long number or identifier': 'deal 4812231', 'amount with currency': 'lost 1 200 ₾',
    'token or key': 'sk-abcdefghijklmnopqrstuv', 'IBAN or card': 'GE29NB0000000123456789', quote: '«we never check it»', 'log line reference': 'see bot.log:120',
  };
  it('every forbidden pattern catches its sample', () => {
    for (const [name, text] of Object.entries(samples)) expect(FORBIDDEN.find((f) => f.name === name)!.rx.test(text), name).toBe(true);
  });
  it('clean words pass', () => {
    for (const t of ['P1 fired 3, confirmed 2', 'Businesses: 2 · runs: 2', 'type services, size 6-15, period 2026-Q4']) {
      for (const f of FORBIDDEN) expect(f.rx.test(t), `${f.name}: ${t}`).toBe(false);
    }
  });
  it('anything forbidden written into evidence/ fails the gate', () => {
    for (const [name, text] of Object.entries(samples)) {
      expect(check([file('evidence/README.md', `# Evidence\n${text}\n`)], []).length, name).toBeGreaterThan(0);
    }
  });
  it('a denylisted word (local list of businesses and people) fails anywhere, and is not printed', () => {
    const hits = check([file('docs/x.md', 'A case from Northwind Rentals')], ['northwind']);
    expect(hits.map((h) => h.what)).toContain('denylisted word');
    expect(hits.every((h) => !h.text.includes('Northwind'))).toBe(true);
  });
  it('raw exports, keys and working folders fail by name', () => {
    for (const p of ['data/result.json', 'cases/KEY_case.md', '.env', 'x/raw/a.json', 'w/derived_agent/f.md', 'a/b.sqlite']) {
      expect(check([file(p, '{}')], []).length, p).toBeGreaterThan(0);
    }
    expect(check([file('.env.example', 'TOKEN=')], [])).toEqual([]);
  });
  it('per-run records are refused while the owner has not decided the threshold and the consent method', () => {
    const rec = JSON.stringify({ kind: 'nercy_run' });
    const hits = check([file('evidence/runs/B01-2026-Q4.json', rec)], []);
    if (loadPolicy().publish_per_run_from_businesses === null || loadPolicy().consent_method === null) expect(hits.length).toBeGreaterThan(0);
  });
  it('per-run records wait for the threshold of businesses with consent, and consent needs its month', () => {
    const pol = { publish_per_run_from_businesses: 5, consent_method: 'written', note: '' };
    const rec = (code: string, extra: object = {}) => file(`evidence/runs/${code}-2026-Q4.json`, JSON.stringify({ ...good, business: { ...good.business, code }, ...extra }));
    const four = ['B01', 'B02', 'B03', 'B04'].map((c) => rec(c));
    expect(check(four, [], pol).filter((h) => /only from 5 businesses/.test(h.what))).toHaveLength(4);
    expect(check([...four, rec('B05')], [], pol)).toEqual([]);
    // a fifth record without consent does not open the threshold
    expect(check([...four, rec('B05', { consent: 'no', consent_month: undefined })], [], pol).length).toBeGreaterThan(0);
    expect(validateRun({ ...good, consent_month: undefined })).not.toEqual([]);
    expect(validateRun({ ...good, consent_month: '2026-13' })).not.toEqual([]);
    expect(validateRun({ ...good, consent: 'no', consent_month: undefined })).toEqual([]);
  });
  it('only allowed files live under evidence/', () => {
    expect(check([file('evidence/runs/acme.json', '{}')], []).length).toBeGreaterThan(0);
    expect(check([file('evidence/notes.md', 'ok')], []).length).toBeGreaterThan(0);
  });
  it('the repository itself passes the gate', () => {
    const tracked = listFiles(join(REPO, 'evidence')).map((f) => file(rel(f), readFileSync(f, 'utf8')));
    expect(check(tracked, [])).toEqual([]);
    expect(existsSync(join(REPO, 'docs/privacy.md'))).toBe(true);
  });
});
