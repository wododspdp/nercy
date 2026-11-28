// Builds spec/examples and validates every example against the normalized schemas.
// usage: node build-examples.cjs <specDir> <ajvDir>
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const [specDir, ajvDir] = process.argv.slice(2);
const Ajv2020 = require(path.join(ajvDir, 'dist/2020.js'));
const Ajv = Ajv2020.default || Ajv2020;
const S = path.join(specDir, 'schemas');
const E = path.join(specDir, 'examples');
fs.mkdirSync(E, { recursive: true });
const write = (name, obj) => fs.writeFileSync(path.join(E, name), JSON.stringify(obj, null, 2) + '\n');

/* ---------- provenanced numbers ---------- */
const numsValid = [
  { value: 12.4, unit: 'min', interval: { lo: 10.9, hi: 14.1, level: 0.95, kind: 'confidence', method: 't-interval over 20 replications' }, basis: 'computed', source: { ref: 'simulation of model sha256:3f1c; seed 7' } },
  { value: 4.2, unit: 'min', interval: { lo: 3.9, hi: 4.5, level: 0.95, method: 'log estimate' }, basis: 'log', source: { ref: 'events.csv', n: 812 } },
  { value: 812, point: 'count', basis: 'log', source: { ref: 'events.csv' } },
  { value: 20, point: 'input', basis: 'input' },
  { value: 0.3, interval: { lo: 0.2, hi: 0.45, kind: 'range' }, basis: 'assumed' },
  { value: 9.5, interval: null, basis: 'computed', source: { ref: 'single replication' } },
  { value: 'NaN', interval: null, basis: 'computed', source: { ref: 'no arrivals in window' } },
  { value: 18, unit: 'min', interval: { lo: 11, hi: 26, kind: 'range', method: 'min-max over 4 cases' }, basis: 'prior', source: { ref: 'class: clinic / step type: consultation', n: 4 } },
];
const numsInvalid = [
  { why: 'neither interval nor point', doc: { value: 4, basis: 'log', source: { ref: 'events.csv' } } },
  { why: 'both interval and point', doc: { value: 4, interval: null, point: 'exact', basis: 'log', source: { ref: 'events.csv' } } },
  { why: 'no basis', doc: { value: 4, interval: { lo: 3, hi: 5 } } },
  { why: 'unknown basis', doc: { value: 4, interval: null, basis: 'guess' } },
  { why: 'measured without a source', doc: { value: 4, interval: { lo: 3, hi: 5 }, basis: 'measured' } },
  { why: 'unknown point reason', doc: { value: 4, point: 'obvious', basis: 'input' } },
];
write('provenanced-numbers.valid.json', numsValid);
write('provenanced-numbers.invalid.json', numsInvalid);

/* ---------- envelopes ---------- */
const meta = { tool: 'example search', engine: '1.1.0', contract: '1.0.0', trustSpec: '0.1', seed: 7, replications: 20 };
const gateClosed = {
  passed: false,
  reasons: ['influence-weighted share of measured inputs 41 % < threshold 70 %; heaviest unmeasured: S2.serviceMean (38 %), S1.to.S3 (12 %)'],
  threshold: { minMeasuredShare: 0.7, minScore: 0.8, requireHoldout: true },
  backtest: { verdict: 'similar', score: 0.86, matched: 6, total: 7, holdout: true, ok: true },
  measuredShare: 0.41,
  heaviestUnmeasured: [{ path: 'S2.serviceMean', share: 0.38 }, { path: 'S1.to.S3', share: 0.12 }],
};
const gatePassed = {
  passed: true, reasons: [],
  threshold: { minMeasuredShare: 0.7, minScore: 0.8, requireHoldout: true },
  backtest: { verdict: 'similar', score: 0.86, matched: 6, total: 7, holdout: true, ok: true },
  measuredShare: 0.83, heaviestUnmeasured: [{ path: 'S1.to.S3', share: 0.09 }],
};
const effect = { value: -3.1, unit: 'min', interval: { lo: -4.4, hi: -1.8, level: 0.95, method: 'paired t-interval, 20 replications, fresh seed' }, basis: 'computed', source: { ref: 'option minus baseline, common random numbers' } };
write('envelope-ok-gate-closed.json', {
  status: 'ok', code: 0, meta, errors: [],
  warnings: [{ code: 'E_GATE', level: 'warn', path: '/', text: 'gate not passed: the options below are hypotheses to test, not a conclusion' }],
  result: { gate: gateClosed, options: [{ id: 'second-operator-evening', status: 'hypothesis', why: 'better than baseline, distinguishable and material, robust to ranges; gate closed', effect }, { id: 'longer-shift', status: 'on-assumption', why: 'the verdict flips inside the range of the assumption S2.serviceMean' }, { id: 'third-desk', status: 'no-gain', why: 'not distinguishable from baseline' }] },
});
write('envelope-ok-gate-passed.json', {
  status: 'ok', code: 0, meta, errors: [], warnings: [],
  result: { gate: gatePassed, options: [{ id: 'second-operator-evening', status: 'recommended', why: 'better than baseline, robust to ranges; gate passed', effect }, { id: 'longer-shift', status: 'alternative', why: 'also holds; smaller gain' }] },
});
write('envelope-refused.json', {
  status: 'refused', code: 1, meta: { tool: 'example forecast record', engine: '1.1.0', contract: '1.0.0' },
  errors: [{ code: 'E_REREGISTER', level: 'error', path: '/', text: 'a forecast for this window and population is already registered (id f-0002); one window, one forecast', hint: 'wait until the window closes, or register a forecast for a later window' }],
  warnings: [],
});
write('envelope-error.json', {
  status: 'error', code: 2, meta: { tool: 'example readiness', engine: '1.1.0', contract: '1.0.0', file: 'nope.json' },
  errors: [{ code: 'E_READ', level: 'error', path: '/', text: 'file "nope.json" cannot be read' }], warnings: [],
});
const envInvalid = [
  { why: 'ok without result', doc: { status: 'ok', code: 0, meta, errors: [], warnings: [] } },
  { why: 'refused with a result', doc: { status: 'refused', code: 1, meta, errors: [{ code: 'E_EMPTY', level: 'error', path: '/', text: 'log is empty' }], warnings: [], result: { value: 0 } } },
  { why: 'refused without a reason', doc: { status: 'refused', code: 1, meta, errors: [], warnings: [] } },
  { why: 'ok with an error', doc: { status: 'ok', code: 0, meta, errors: [{ code: 'E_X', level: 'error', path: '/', text: 'x' }], warnings: [], result: {} } },
  { why: 'status and code disagree', doc: { status: 'error', code: 0, meta, errors: [{ code: 'E_X', level: 'error', path: '/', text: 'x' }], warnings: [] } },
  { why: 'issue with empty text', doc: { status: 'error', code: 2, meta, errors: [{ code: 'E_X', level: 'error', path: '/', text: '' }], warnings: [] } },
];
write('envelopes.invalid.json', envInvalid);

/* ---------- model package ---------- */
const pkg = {
  kind: 'nts/model-package', contractVersion: '1.0.0',
  manifest: { packageId: 'example-clinic-2026-11', createdAt: '2026-11-20T09:00:00Z', generator: { name: 'example-assembler', version: '0.3.0' }, hashes: { model: 'sha256:' + 'a'.repeat(64), parameters: 'sha256:' + 'b'.repeat(64) }, anonymized: true },
  model: { timeUnit: 'minute', source: { lambda: 0.2, cv: 1 }, steps: [{ id: 'S1', serviceMean: 4.2, servers: 2 }, { id: 'S2', serviceMean: 18, servers: 1 }] },
  parameters: {
    'source.lambda': { value: { kind: 'point', value: 0.2 }, basis: 'log', status: 'confirmed', confidence: 'confirmed', sampleSize: 812, measuredAtValue: 0.2, sources: [{ kind: 'log', note: 'log: n=812' }], evidence: ['e1'] },
    'S1.serviceMean': { value: { kind: 'range', min: 3.5, likely: 4.2, max: 5 }, basis: 'measured', status: 'confirmed', confidence: 'confirmed', rangeBasis: 'declared', date: '2026-11-12', sources: [{ kind: 'observation', role: 'shift lead', date: '2026-11-12' }, { kind: 'system', note: 'ticket timestamps' }] },
    'S2.serviceMean': { value: { kind: 'range', min: 11, likely: 18, max: 26 }, basis: 'assumed', status: 'assumed', confidence: 'draft', rangeBasis: 'prior', prior: { class: 'clinic/consultation', cases: 4, coverage: 0.6 } },
    'S1.to.S2': { value: { kind: 'point', value: 0.7 }, basis: 'stated', statedAs: 'interview', status: 'assumed', confidence: 'draft', sources: [{ kind: 'interview', role: 'administrator', date: '2026-11-10' }] },
    'S2.patienceMean': { value: null, basis: 'default', status: 'gap', confidence: 'draft', question: 'How long do clients wait before leaving?', askWhom: 'administrator' },
  },
  assumptions: [{ id: 'a1', text: 'A queue that forms before the shift starts is normal', paths: ['S1'], origin: 'human' }],
  evidence: [{ id: 'e1', kind: 'log', title: 'visit log, October', date: '2026-11-01', hash: 'sha256:' + 'c'.repeat(64) }],
  eventLog: { format: 'ocel-2.0', ref: 'events.json', events: 812, quality: { origin: 'recorded' } },
};
write('model-package.valid.json', pkg);
const markInvalid = [
  { why: 'gap with a value', doc: { value: { kind: 'point', value: 3 }, basis: 'default', status: 'gap', confidence: 'draft' } },
  { why: 'null value that is not a gap', doc: { value: null, basis: 'assumed', status: 'assumed', confidence: 'draft' } },
  { why: 'gap that claims confidence', doc: { value: null, basis: 'default', status: 'gap', confidence: 'confirmed' } },
  { why: 'prior basis without the prior object', doc: { value: { kind: 'point', value: 3 }, basis: 'prior', status: 'assumed', confidence: 'draft' } },
  { why: 'no status', doc: { value: { kind: 'point', value: 3 }, basis: 'measured', confidence: 'draft' } },
  { why: 'range with neither min nor max', doc: { value: { kind: 'range', likely: 3 }, basis: 'assumed', status: 'assumed', confidence: 'draft' } },
];
write('parameter-marks.invalid.json', markInvalid);

/* ---------- gate config ---------- */
write('gate-config.valid.json', { minMeasuredShare: 0.7, backtest: { minScore: 0.8, minRows: 3, requireHoldout: true }, influenceRel: 0.25 });
const cfgInvalid = [
  { why: 'threshold below the floor 0.5', doc: { minMeasuredShare: 0.1, backtest: { minScore: 0.8, minRows: 3, requireHoldout: true } } },
  { why: 'backtest thresholds missing', doc: { minMeasuredShare: 0.7 } },
  { why: 'minRows missing', doc: { minMeasuredShare: 0.7, backtest: { minScore: 0.8, requireHoldout: true } } },
];
write('gate-configs.invalid.json', cfgInvalid);
const gateInvalid = [
  { why: 'closed gate without a reason', doc: { ...gateClosed, reasons: [] } },
  { why: 'passed gate that still lists reasons', doc: { ...gatePassed, reasons: ['x'] } },
];
write('gate-results.invalid.json', gateInvalid);
write('prior-gate.refused.json', { ok: false, class: 'clinic', real: 2, synthetic: 3, counted: 2, need: 3, syntheticUsed: false, why: 'class "clinic": 2 real cases out of 3 required; 3 synthetic cases are not counted - prior not applied' });
write('twin-gate.not-after-rollout.json', { since: null, afterRollout: false, text: 'deployment date not declared: windows may overlap the period the model was fitted on - alarms and their absence are not evidence' });

/* ---------- VOI ---------- */
const voi = {
  metric: 'lead-p95', unit: 'min', lowerIsBetter: true, seed: 7, replications: 20, minEffectPct: 5, defaultRel: 0.25,
  decision: { id: 'v1', label: 'second operator in the evening' },
  items: [
    { path: 'S2.serviceMean', value: 18, lo: 11, hi: 26, rangeBasis: 'prior', basis: 'assumed', evppi: 2.6, evppiRel: 0.07, switchShare: 0.4, threshold: { at: 14.5, side: 'lo' }, sample: { n: 46, unit: 'timed consultations', formula: 'n = (t * s / d)^2, d = |18 - 14.5|', conditions: ['observations independent', 'dispersion cv = 0.8 is itself an assumption'] }, why: 'below 14.5 min the baseline is as good; measuring can change the choice' },
    { path: 'S1.to.S2', value: 0.7, lo: 0.525, hi: 0.875, rangeBasis: 'default', basis: 'stated', evppi: 0, evppiRel: 0, switchShare: 0, threshold: null, sample: { n: 0, unit: '-', conditions: [] }, why: 'moves the result, not the decision' },
    { path: 'S2.patienceMean', value: 30, lo: 22.5, hi: 37.5, rangeBasis: 'default', basis: 'default', evppi: 0.4, evppiRel: 0.01, switchShare: 0.2, threshold: { at: 24, side: 'lo' }, sample: { n: null, unit: 'abandonments', conditions: [], refused: 'patience is censored by service start: the mean-of-a-duration formula does not apply' }, why: 'changes the choice only near the lower edge' },
  ],
  measureFirst: 'S2.serviceMean',
  joint: { samples: 16, valid: 16, switchShare: 0.31, evpi: 3.0, evpiRel: 0.08 },
  stop: { stop: false, why: 'expected loss of choosing without measurement (joint EVPI) 3.0 min > materiality threshold 1.9 min; measure S2.serviceMean first', threshold: { value: 1.9, unit: 'min', pct: 5, from: 'config', basis: '5 % of the baseline mean' } },
  excluded: [{ path: 'source.lambda', kind: 'measured', why: 'already measured (log)' }, { path: 'S1.servers', kind: 'structural', why: 'number of people is a design choice, not an estimate' }],
  method: ['each unmeasured input at both edges of its range, others as modelled', 'inputs that switch the choice: 5 equiprobable grid points of a triangular distribution', 'joint: 16 samples of all ranges at once', 'common random numbers, 20 replications per point'],
};
write('voi-report.valid.json', voi);
const voiInvalid = [
  { why: 'sample size null without a refusal reason', doc: { ...voi, items: [{ ...voi.items[2], sample: { n: null, unit: 'x', conditions: [] } }] } },
  { why: 'excluded input without a reason', doc: { ...voi, excluded: [{ path: 'x', kind: 'dead' }] } },
  { why: 'no stop rule', doc: (({ stop, ...r }) => r)(voi) },
];
write('voi-reports.invalid.json', voiInvalid);

/* ---------- forecast registry with a real chain ---------- */
const sha = (s) => crypto.createHash('sha256').update(s, 'utf8').digest('hex');
const lines = [];
let prev = null;
const mk = (i, body) => {
  const rec = { kind: 'nts/forecast', v: 1, id: `f-000${i}`, metric: 'share-late>30m', label: 'share of requests answered later than 30 min', population: ['approval'], ...body, model: { file: 'model.json', sha256: 'd'.repeat(64) }, run: { replications: 20, seed: 7, warmup: 480, horizon: 40320 }, seq: i, prev };
  const full = { ...rec, hash: sha(JSON.stringify(rec)) };
  const line = JSON.stringify(full);
  lines.push(line);
  prev = full.hash;
  return full;
};
const r1 = mk(1, { value: 0.21, lo: 0.19, hi: 0.23, level: 0.95, pred: { level: 0.8, lo: 0.12, hi: 0.31, windows: 240, windowLen: 10080, medianN: 61 }, recordedAt: '2026-11-02T00:00:00.000Z', horizonDays: 7, checkAfter: '2026-11-09T00:00:00.000Z', registeredAt: '2026-11-01T18:04:11.000Z', retro: false });
const r2 = mk(2, { value: 0.2, lo: 0.18, hi: 0.22, level: 0.95, pred: { level: 0.8, lo: 0.11, hi: 0.3, windows: 240, windowLen: 10080, medianN: 61 }, recordedAt: '2026-11-09T00:00:00.000Z', horizonDays: 7, checkAfter: '2026-11-16T00:00:00.000Z', registeredAt: '2026-11-08T17:40:02.000Z', retro: false });
const r3 = mk(3, { value: 0.24, lo: 0.22, hi: 0.26, level: 0.95, pred: { level: 0.8, lo: 0.14, hi: 0.35, windows: 240, windowLen: 10080, medianN: 61 }, recordedAt: '2026-10-19T00:00:00.000Z', horizonDays: 7, checkAfter: '2026-10-26T00:00:00.000Z', registeredAt: '2026-11-08T17:41:30.000Z', retro: true });
fs.writeFileSync(path.join(E, 'forecast-registry.valid.jsonl'), lines.join('\n') + '\n');
// tampered copy: value of record 2 edited after registration
fs.writeFileSync(path.join(E, 'forecast-registry.tampered.jsonl'), [lines[0], lines[1].replace('"value":0.2,', '"value":0.29,'), lines[2]].join('\n') + '\n');
// reordered copy
fs.writeFileSync(path.join(E, 'forecast-registry.reordered.jsonl'), [lines[1], lines[0], lines[2]].join('\n') + '\n');

write('track-record.valid.json', {
  checks: [
    { id: 'f-0001', metric: 'share-late>30m', forecast: 0.21, window: { from: '2026-11-02T00:00:00.000Z', to: '2026-11-09T00:00:00.000Z' }, observed: 0.26, observations: 58, verdict: 'match', pred: { level: 0.8, lo: 0.12, hi: 0.31 }, inPred: true, error: 0.05, registered: true, retro: false, text: 'log 15 of 58 (26 %), forecast 21 %' },
    { id: 'f-0002', metric: 'share-late>30m', forecast: 0.2, window: { from: '2026-11-09T00:00:00.000Z', to: '2026-11-16T00:00:00.000Z' }, observed: null, observations: 0, verdict: 'early', registered: true, retro: false, text: 'the window is not closed yet' },
    { id: 'f-0003', metric: 'share-late>30m', forecast: 0.24, window: { from: '2026-10-19T00:00:00.000Z', to: '2026-10-26T00:00:00.000Z' }, observed: 0.22, observations: 63, verdict: 'match', pred: { level: 0.8, lo: 0.14, hi: 0.35 }, inPred: true, error: -0.02, registered: true, retro: true, text: 'registered after the window started: not scored' },
  ],
  trackRecord: {
    total: 3, n: 1,
    excluded: { unregistered: 0, retro: 1, noPred: 0, early: 1, noData: 0, incomparable: 0, uninformative: 0, lowVolume: 0 },
    volumeMismatch: 0, hits: 1, hitRate: 1, hitCi: { lo: 0.2065, hi: 1 },
    calibration: { nominal: 0.8, coverage: 1, ci: { lo: 0.2065, hi: 1 }, below: 0, above: 0, verdict: 'too-few', text: '1 of 1 facts inside 80 % intervals - fewer than 10 forecasts, too early to judge calibration' },
    bias: { mean: 0.05, ci: null, mae: 0.05, text: 'bias from a single forecast: no interval' },
    skill: { n: 1, model: 0.19, naive: 0.24, diffCi: null, verdict: 'not-checked', text: 'a naive baseline exists for 1 scored window out of 10 required' },
    final: { minN: 10, minHitRate: 0.7, passed: false, text: 'NOT met: 1 scored forecast out of 10 required' },
    head: { seq: 3, hash: r3.hash },
  },
});

/* ---------- exemption registry, LLM plan ---------- */
write('exemption-registry.valid.json', {
  kind: 'nts/exemption-registry', v: 1,
  rows: [
    { tool: '*', path: '.code', kind: 'meta', why: 'process exit code' },
    { tool: '*', path: '.meta.**', kind: 'input', why: 'echo of inputs and run settings (file, seed, replications, window)', only: ['.meta.seed', '.meta.replications'] },
    { tool: 'example run', path: '.result.rows', kind: 'count', why: 'rows read from the input file' },
    { tool: 'example run', path: '.result.histogram[].count', kind: 'shape', why: 'histogram bins of one run: the spread is the histogram itself' },
    { tool: 'example run', path: '.result.leadP95', kind: 'gap', why: 'p95 of cycle time: mean over replications, no interval yet', issue: 'tracker#412' },
  ],
});
write('exemption-registries.invalid.json', [
  { why: 'gap without a tracker reference', doc: { kind: 'nts/exemption-registry', v: 1, rows: [{ tool: 'x', path: '.result.a', kind: 'gap', why: 'no interval yet' }] } },
  { why: 'row without a reason', doc: { kind: 'nts/exemption-registry', v: 1, rows: [{ tool: 'x', path: '.result.a', kind: 'count', why: '' }] } },
]);
write('llm-plan.valid.json', {
  steps: [
    { cmd: 'variant', args: ['@model'], flags: { '--servers': { value: '3', from: { kind: 'utterance' } }, '--step': { value: 'S1' } } },
    { cmd: 'compare', args: ['@model', '@s1'], flags: { '--min-effect': { value: '5', from: { kind: 'model', path: 'settings.minEffectPct' } } } },
  ],
});
write('llm-plans.invalid.json', [
  { why: 'number source of an unknown kind (model knowledge is not a source)', doc: { steps: [{ cmd: 'variant', flags: { '--servers': { value: '3', from: { kind: 'typical' } } } }] } },
  { why: 'output source without a step', doc: { steps: [{ cmd: 'compare', flags: { '--x': { value: '3', from: { kind: 'output', path: 'result.a' } } } }] } },
]);

/* ---------- validation ---------- */
const ajv = new Ajv({ allErrors: true, strict: false, allowUnionTypes: true });
const schemas = {};
for (const f of fs.readdirSync(S).filter((x) => x.endsWith('.schema.json'))) {
  const s = JSON.parse(fs.readFileSync(path.join(S, f), 'utf8'));
  schemas[f] = s;
  ajv.addSchema(s, s.$id);
}
const base = 'https://github.com/wododspdp/nercy/trust-spec/0.1/';
const V = (ref) => ajv.getSchema(base + ref) || ajv.compile({ $ref: base + ref });
const read = (n) => JSON.parse(fs.readFileSync(path.join(E, n), 'utf8'));
let fail = 0; let okN = 0; let badN = 0;
const mustOk = (name, v, doc) => { if (v(doc)) okN++; else { fail++; console.log('UNEXPECTED INVALID', name, JSON.stringify(v.errors).slice(0, 400)); } };
const mustBad = (name, v, doc) => { if (!v(doc)) badN++; else { fail++; console.log('UNEXPECTED VALID', name); } };

const vNum = V('provenanced-number.schema.json');
read('provenanced-numbers.valid.json').forEach((d, i) => mustOk('num#' + i, vNum, d));
read('provenanced-numbers.invalid.json').forEach((d) => mustBad('num: ' + d.why, vNum, d.doc));
const vEnv = V('output-envelope.schema.json');
for (const n of ['envelope-ok-gate-closed.json', 'envelope-ok-gate-passed.json', 'envelope-refused.json', 'envelope-error.json']) mustOk(n, vEnv, read(n));
read('envelopes.invalid.json').forEach((d) => mustBad('env: ' + d.why, vEnv, d.doc));
const vGate = V('gates.schema.json#/$defs/gateResult');
const vOpt = V('gates.schema.json#/$defs/option');
for (const n of ['envelope-ok-gate-closed.json', 'envelope-ok-gate-passed.json']) { const r = read(n).result; mustOk(n + ' gate', vGate, r.gate); r.options.forEach((o, i) => mustOk(n + ' option#' + i, vOpt, o)); }
read('gate-results.invalid.json').forEach((d) => mustBad('gate: ' + d.why, vGate, d.doc));
const vCfg = V('gates.schema.json#/$defs/gateConfig');
mustOk('gate-config', vCfg, read('gate-config.valid.json'));
read('gate-configs.invalid.json').forEach((d) => mustBad('cfg: ' + d.why, vCfg, d.doc));
mustOk('prior gate', V('gates.schema.json#/$defs/priorGateResult'), read('prior-gate.refused.json'));
mustOk('twin gate', V('gates.schema.json#/$defs/twinGateResult'), read('twin-gate.not-after-rollout.json'));
const vPkg = V('model-package.schema.json');
mustOk('package', vPkg, read('model-package.valid.json'));
const vMark = V('parameter-mark.schema.json');
read('parameter-marks.invalid.json').forEach((d) => mustBad('mark: ' + d.why, vMark, d.doc));
const vVoi = V('voi-report.schema.json');
mustOk('voi', vVoi, read('voi-report.valid.json'));
read('voi-reports.invalid.json').forEach((d) => mustBad('voi: ' + d.why, vVoi, d.doc));
const vRec = V('forecast-record.schema.json');
fs.readFileSync(path.join(E, 'forecast-registry.valid.jsonl'), 'utf8').split('\n').filter((l) => l.trim() !== '').forEach((l, i) => mustOk('forecast line ' + (i + 1), vRec, JSON.parse(l)));
mustOk('track record', V('track-record.schema.json'), read('track-record.valid.json'));
const vEx = V('exemption-registry.schema.json');
mustOk('exemptions', vEx, read('exemption-registry.valid.json'));
read('exemption-registries.invalid.json').forEach((d) => mustBad('exemptions: ' + d.why, vEx, d.doc));
const vPlan = V('llm-plan.schema.json');
mustOk('plan', vPlan, read('llm-plan.valid.json'));
read('llm-plans.invalid.json').forEach((d) => mustBad('plan: ' + d.why, vPlan, d.doc));

/* ---------- chain verification exactly as written in 06 section 4.3 (textual hash input) ---------- */
function verify(file) {
  const ls = fs.readFileSync(path.join(E, file), 'utf8').split('\n').filter((l) => l.trim() !== '');
  let link = null; let head = null;
  for (let i = 0; i < ls.length; i++) {
    const rec = JSON.parse(ls[i]);
    if (typeof rec.hash === 'string') {
      const m = /^(.*),"hash":"([0-9a-f]{64})"\}$/s.exec(ls[i]);
      if (m === null) return { ok: false, line: i + 1, why: 'hash is not the last member' };
      if (sha(m[1] + '}') !== rec.hash) return { ok: false, line: i + 1, why: 'record edited after registration' };
      if (rec.prev !== link) return { ok: false, line: i + 1, why: 'line inserted, removed, or reordered' };
      if (rec.seq !== i + 1) return { ok: false, line: i + 1, why: 'seq mismatch' };
      head = { seq: i + 1, hash: rec.hash };
    }
    link = typeof rec.hash === 'string' ? rec.hash : sha(ls[i]);
  }
  return { ok: true, head };
}
const c1 = verify('forecast-registry.valid.jsonl');
const c2 = verify('forecast-registry.tampered.jsonl');
const c3 = verify('forecast-registry.reordered.jsonl');
console.log('chain valid   :', JSON.stringify(c1));
console.log('chain tampered:', JSON.stringify(c2));
console.log('chain reorder :', JSON.stringify(c3));
if (!c1.ok || c2.ok || c3.ok || c2.line !== 2 || c1.head.hash !== r3.hash) fail++;
console.log(`schemas: ${Object.keys(schemas).length}; valid examples accepted: ${okN}; invalid examples rejected: ${badN}; failures: ${fail}`);
process.exit(fail === 0 ? 0 : 1);
