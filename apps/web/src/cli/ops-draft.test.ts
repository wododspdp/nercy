/**
 * `ops draft` — the path "raw client file → draft" in one command, without manual edits, with stage timings; gaps per
 * node (`gaps.json`). Also covered: restored times in discover, the bot journal as an ops import adapter, apply-fit
 * --to-pool with shifts from journal traces.
 *
 * The input comes from real producers: synthetic exports of the same form as the ops import fixtures
 * (__fixtures__/draft/gen-draft-synth.py, mappings in __fixtures__/import), the generic journal
 * docs/cases/synthetic-log, the bot journal __fixtures__/bot-journal-synth.jsonl (by the real writer), engine visits
 * (`modelLogCsv`).
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { mkdtempSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { opsMain, opsDiscoverApply } from './ops-run.js';
import { parseDraftArgs, draftGaps, nodeOf, tzHours, DRAFT_GAPS_KIND, type DraftGaps, type DraftReport } from './ops-draft.js';
import { importApply } from './ops-import.js';
import { botEvents, lifecycles, verifyBotJournal } from './ops-calibrate-journal.js';
import { eventsCsv } from '../logic/event-journal.js';
import { opsApplyFitApply } from './ops-apply-fit.js';
import { importSandbox, exportSandbox, type SandboxNet } from '../logic/sandbox.js';
import { opsMeta } from './envelope.js';
import { poolNet, journalOf } from '../logic/__fixtures__/performer-journal.js';

const FX = 'apps/web/src/cli/__fixtures__';
const tmp = (): string => mkdtempSync(join(tmpdir(), 'ops-draft-'));
const run = async (argv: string[]): Promise<{ code: number; out: string; log: string[] }> => {
  let out = ''; const log: string[] = [];
  const code = await opsMain(argv, (s) => { log.push(s); }, (s) => { out += s; });
  return { code, out, log };
};
const readJson = <T>(f: string): T => JSON.parse(readFileSync(f, 'utf-8')) as T;
type Doc = { status: string; code: number; result: DraftReport; warnings: Array<{ text: string }>; errors: Array<{ text: string }> };

describe('ops draft: аргументы', () => {
  it('нужен адаптер, каталог; events без --map/--tz; доля и R проверяются', () => {
    const p = (x: string[]) => { const r = parseDraftArgs(['draft', ...x]); return r.ok ? r.a : `ERR ${r.error}`; };
    expect(p(['f.csv', '--dir', 'd'])).toMatch(/ERR нужен --adapter/);
    expect(p(['f.csv', '--adapter', 'csv'])).toMatch(/ERR нужен --dir/);
    expect(p(['f.csv', '--adapter', 'xls', '--dir', 'd'])).toMatch(/ERR --adapter: rentprog \| csv \| bot \| events/);
    expect(p(['f.csv', '--adapter', 'events', '--map', 'm', '--dir', 'd'])).toMatch(/ERR --adapter events: вход уже журнал/);
    expect(p(['f.csv', '--adapter', 'events', '--dir', 'd', '--holdout', '0.7'])).toMatch(/ERR --holdout: .*вне/);
    expect(p(['f.csv', '--adapter', 'events', '--dir', 'd', '--R', '0'])).toMatch(/ERR --R: «0»/);
    expect(p(['f.csv', '--adapter', 'events', '--dir', 'd'])).toMatchObject({ holdout: 0.25, voi: true });
    expect(p(['f.csv', '--adapter', 'events', '--dir', 'd', '--no-voi', '--holdout', '0.3'])).toMatchObject({ holdout: 0.3, voi: false });
  });
  it('пояс: число — как есть, IANA — по Intl на начало журнала (летнее время — сказано), UTC — 0', () => {
    expect(tzHours('+03:00', undefined)).toMatchObject({ h: 3 });
    expect(tzHours('UTC', undefined)).toMatchObject({ h: 0 });
    expect(tzHours('Europe/Moscow', '2026-10-05T05:00:00.000Z')).toMatchObject({ h: 3, how: expect.stringMatching(/летнее время .* не учтён/) });
    expect(tzHours('Europe/Berlin', '2026-07-01T00:00:00.000Z')!.h).toBe(2);
    expect(tzHours('Europe/Berlin', '2026-12-01T00:00:00.000Z')!.h).toBe(1);
    expect(tzHours(null, undefined)).toBeNull();
  });
});

describe('ops draft: сырой файл клиники (МИС, 4 недели) → черновик без ручных правок', () => {
  const dir = tmp();
  let r: Awaited<ReturnType<typeof run>>; let doc: Doc; let rep: DraftReport;
  beforeAll(async () => {
    r = await run(['draft', `${FX}/draft/clinic-4w.synth.csv`, '--adapter', 'csv', '--map', `${FX}/import/clinic-visits.map.json`, '--dir', dir, '--R', '5']);
    doc = JSON.parse(r.out) as Doc;
    rep = doc.result;
  }, 120_000);

  it('все шесть стадий — существующие команды, ok; конверт ok, код 0; файлы шагов в каталоге', () => {
    expect(r.code, doc.errors.map((e) => e.text).join(' | ')).toBe(0);
    expect(doc.status).toBe('ok');
    expect(rep.stages.map((s) => [s.id, s.status])).toEqual([['import', 'ok'], ['discover', 'ok'], ['apply-fit', 'ok'], ['validate', 'ok'], ['backtest', 'ok'], ['readiness', 'ok']]);
    expect(rep.stages.map((s) => s.cmd.split(' ').slice(0, 2).join(' '))).toEqual(['ops import', 'ops discover', 'ops apply-fit', 'ops validate', 'ops backtest', 'ops readiness']);
    // discover — with a hold-out part and the clinic's time zone (Europe/Moscow → +3) without a human hint
    expect(rep.stages[1]!.cmd).toBe('ops discover journal.csv --out draft-net.json --holdout 0.25 --fit-out fits.json --tz 3');
    // backtest — without --holdout: the split comes from the network
    expect(rep.stages[4]!.cmd).toBe('ops backtest model.json --log journal.csv --out 05-backtest.json --R 5');
    for (const f of ['journal.csv', 'draft-net.json', 'fits.json', 'model.json', '01-import.json', '02-discover.json', '03-apply-fit.json', '04-validate.json', '05-backtest.json', '06-readiness.json', 'draft-report.json', 'gaps.json']) expect(existsSync(join(dir, f)), f).toBe(true);
    expect(readJson<Doc>(join(dir, 'draft-report.json')).result.stages.length).toBe(6);
  });

  it('время: у каждой стадии ms ≥ 0, сумма ≤ общего, в пределах суток; печатается построчно', () => {
    for (const s of rep.stages) expect(s.ms).toBeGreaterThanOrEqual(0);
    const sum = rep.stages.reduce((a, s) => a + s.ms, 0);
    expect(sum).toBeLessThanOrEqual(rep.timing.totalMs + 1);
    expect(rep.timing.withinDay).toBe(true);
    expect(rep.timing.note).toMatch(/машинное время пути .* с — в пределах суток; время человека .* не мерится/);
    expect(r.log.filter((l) => /^ops draft: \[\d\/6\] \S+ — ok \(код 0\), \d+\.\d с$/.test(l)).length).toBe(6);
    expect(r.log.some((l) => /^ops draft: время пути \d+\.\d с — import \d+\.\d с, discover/.test(l))).toBe(true);
  });

  it('отчёт: из данных (журнал, шаги, формы, замеры), допущения (пояс, присутствие), сверка на отложенной части', () => {
    expect(rep.fromData[0]).toMatch(/^журнал событий из выгрузки: 2530 событий, 860 заявок/);
    expect(rep.fromData.some((l) => /^шаг «Приём»: 645 визитов/.test(l))).toBe(true);
    expect(rep.fromData.some((l) => /^форма времени работы «Приём»/.test(l))).toBe(true);
    expect(rep.fromData.some((l) => /^Приём\.serviceMean = [\d.]+ — замер/.test(l))).toBe(true);
    expect(rep.assumptions[0]).toMatch(/^час недели: пояс Europe\/Moscow на начало журнала = UTC\+3/);
    expect(rep.assumptions.some((l) => /присутствие людей — по следам/.test(l))).toBe(true);
    expect(rep.verified.summary).toMatch(/^модель против прошлого \(отложенная часть журнала\) — /);
    expect(rep.verified.notes[0]).toMatch(/^сверка — по срезу, записанному в сети .* 215 заявок не раньше среза; 645 ранних не сверяются/);
    expect(rep.verified.rows.length).toBeGreaterThan(5);
  });

  it('gaps.json: машиночитаемо по узлам — вход, классы, шаги, модель; у каждого пункта что/почему/вид/источник', () => {
    const g = readJson<DraftGaps>(join(dir, 'gaps.json'));
    expect(g).toMatchObject({ kind: DRAFT_GAPS_KIND, version: 1, model: 'model.json', journal: 'journal.csv' });
    // the flow is set by class profiles — the draft's source.lambda is not a gap; entry nodes are classes
    expect(g.nodes.map((n) => n.node)).toEqual(expect.arrayContaining(['class:первичный', 'class:повторный', 'Регистратура', 'Приём', 'Касса']));
    expect(g.nodes.some((n) => n.node === 'source')).toBe(false);
    expect(g.nodes[0]!.kind).toBe('class');
    for (const n of g.nodes) for (const u of n.unknowns) {
      expect(typeof u.what).toBe('string'); expect(u.why.length).toBeGreaterThan(3);
      expect(['readiness', 'backtest', 'discover', 'import']).toContain(u.source);
    }
    const servers = g.nodes.find((n) => n.node === 'Приём')!.unknowns.find((u) => u.path === 'Приём.servers')!;
    expect(servers).toMatchObject({ kind: 'assumed', source: 'readiness', what: 'сколько человек или мест работают на шаге одновременно', value: 3 });
    expect(servers.voi).toMatchObject({ rank: expect.any(Number), measureFirst: false });
    // numbers measured from the journal are not a gap
    expect(g.nodes.flatMap((n) => n.unknowns).some((u) => u.path.endsWith('.serviceMean') && u.kind !== 'restored')).toBe(false);
    const sum = Object.values(g.counts).reduce((a, b) => a + b, 0);
    expect(sum).toBe(g.nodes.reduce((a, n) => a + n.unknowns.length, 0));
    expect(rep.gaps).toEqual({ file: 'gaps.json', nodes: g.nodes.length, counts: g.counts });
  });
});

describe('ops draft: другие бизнесы и входы', () => {
  it('автосервис (строка = заказ-наряд, свои колонки у шагов) — путь проходит без правок', async () => {
    const dir = tmp();
    const r = await run(['draft', `${FX}/draft/autoservice-4w.synth.csv`, '--adapter', 'csv', '--map', `${FX}/import/autoservice-orders.map.json`, '--dir', dir, '--R', '3', '--no-voi']);
    const doc = JSON.parse(r.out) as Doc;
    expect(doc.status, doc.errors.map((e) => e.text).join(' | ')).toBe('ok');
    expect(doc.result.stages.every((s) => s.status === 'ok')).toBe(true);
    expect(doc.result.stages[1]!.cmd).toMatch(/--tz 3$/);
    expect(readJson<DraftGaps>(join(dir, 'gaps.json')).nodes.map((n) => n.node)).toEqual(expect.arrayContaining(['Ремонт']));
  });

  it('готовый журнал событий (--adapter events) — импорт пропущен со словом, остальное ok', async () => {
    const dir = tmp();
    const r = await run(['draft', 'docs/cases/synthetic-log/events.csv', '--adapter', 'events', '--dir', dir, '--R', '3', '--no-voi']);
    const doc = JSON.parse(r.out) as Doc;
    expect(doc.status, doc.errors.map((e) => e.text).join(' | ')).toBe('ok');
    expect(doc.result.stages[0]).toMatchObject({ id: 'import', status: 'skipped', why: 'вход уже журнал событий (--adapter events)' });
    expect(doc.result.stages.slice(1).every((s) => s.status === 'ok')).toBe(true);
    expect(doc.result.files.journal).toBe('events.csv');
  });

  it('журнал бота короче недели — discover отказывает, дальше «пропущено» с причиной; конверт refused, черновика нет', async () => {
    const dir = tmp();
    const r = await run(['draft', `${FX}/bot-journal-synth.jsonl`, '--adapter', 'bot', '--dir', dir, '--no-voi']);
    const doc = JSON.parse(r.out) as Doc;
    expect(doc.status).toBe('refused');
    expect(r.code).not.toBe(0);
    expect(doc.result.stages.map((s) => s.status)).toEqual(['ok', 'invalid', 'skipped', 'skipped', 'skipped', 'skipped']);
    expect(doc.result.stages[1]!.why).toMatch(/журнал покрывает \d+\.\d+ ч — для ритма недели нужно хотя бы неделя/);
    expect(doc.errors[0]!.text).toMatch(/^путь не прошёл целиком: discover — invalid/);
    expect(existsSync(join(dir, 'model.json'))).toBe(false);
    expect(existsSync(join(dir, 'gaps.json'))).toBe(true);
  });

  it('ревью: повторный прогон в тот же каталог — файлы прошлого прогона стёрты, за свежие не сходят', async () => {
    const dir = tmp();
    const ok = await run(['draft', 'docs/cases/synthetic-log/events.csv', '--adapter', 'events', '--dir', dir, '--R', '3', '--no-voi']);
    expect(ok.code).toBe(0);
    expect(existsSync(join(dir, 'model.json'))).toBe(true);
    const r = await run(['draft', `${FX}/bot-journal-synth.jsonl`, '--adapter', 'bot', '--dir', dir, '--no-voi']);
    const doc = JSON.parse(r.out) as Doc;
    expect(doc.status).toBe('refused');
    expect(doc.result.stages.map((s) => s.status)).toEqual(['ok', 'invalid', 'skipped', 'skipped', 'skipped', 'skipped']);
    for (const f of ['draft-net.json', 'fits.json', '03-apply-fit.json', 'model.json', '04-validate.json', '05-backtest.json', '06-readiness.json']) expect(existsSync(join(dir, f)), f).toBe(false);
  });

  it('ревью: --adapter bot с --map/--tz — ошибка аргументов draft (не молчаливый прогон)', () => {
    const p = parseDraftArgs(['draft', 'x.jsonl', '--adapter', 'bot', '--map', 'm.json', '--dir', '.']);
    expect(p.ok).toBe(false);
    expect(p.ok ? '' : p.error).toMatch(/^--adapter bot: --map и --tz не нужны/);
  });

  it('--dir — файл, а не каталог: ошибка аргументов, ничего не запускается (нет каталога — создаётся: ops-draft-spans.test)', async () => {
    const r = await run(['draft', 'docs/cases/synthetic-log/events.csv', '--adapter', 'events', '--dir', 'docs/cases/synthetic-log/events.csv']);
    expect(r.code).toBe(2);
    expect(JSON.parse(r.out).errors[0].text).toMatch(/--dir: .* — не каталог/);
  });
});

describe('пробелы: узел пути и сборка', () => {
  const net = { stations: [{ id: 'A' }, { id: 'A.b' }] } as unknown as SandboxNet;
  it('узел: вход, класс, человек, шаг (самый длинный id), модель', () => {
    expect(nodeOf('source.lambda', net)).toEqual({ node: 'source', kind: 'source' });
    expect(nodeOf('class.P.lambda', net)).toEqual({ node: 'class:P', kind: 'class' });
    expect(nodeOf('person.P1.presence', net)).toEqual({ node: 'person:P1', kind: 'person' });
    expect(nodeOf('A.b.serviceCv', net)).toEqual({ node: 'A.b', kind: 'step' });
    expect(nodeOf('A.servers', net)).toEqual({ node: 'A', kind: 'step' });
    expect(nodeOf('throughput', net)).toEqual({ node: '*', kind: 'model' });
    // a per-class check metric "<class>.leadP95" maps to the class node if such a class exists
    const withCls = { stations: [{ id: 'A' }], source: { classes: [{ id: 'P' }] } } as unknown as SandboxNet;
    expect(nodeOf('P.leadP95', withCls)).toEqual({ node: 'class:P', kind: 'class' });
    expect(nodeOf('Q.leadP95', withCls)).toEqual({ node: '*', kind: 'model' });
  });
  it('замер — не пробел; не сошлось — пробел шага; мало наблюдений — не в счёт; вопросы импорта — на модель', () => {
    const g = draftGaps({
      net, model: 'm', journal: 'j',
      readiness: { missing: [{ path: 'source.lambda', why: 'поток: не задано' }], params: [
        { path: 'A.serviceMean', value: 1, tag: 'measured', tagLabel: 'замер', core: true, ok: true },
        { path: 'A.servers', value: 2, tag: 'assumed', tagLabel: 'условно', core: false, ok: true },
      ] },
      backtest: { rows: [
        { metric: 'A.wq', label: 'ожидание на шаге «A»', log: 1, model: 0.5, lo: 0.4, hi: 0.6, diffPct: -50, match: false },
        { metric: 'A.service', label: 'работа', log: 1, model: 1, lo: 1, hi: 1, diffPct: 0, match: true },
        { metric: 'leadP95', label: 'p95', log: 1, model: 3, lo: 3, hi: 3, diffPct: 200, match: false, lowN: true },
      ] },
      importQuestions: ['статус «Перенесён» не описан'],
    });
    expect(g.nodes.map((n) => [n.node, n.unknowns.map((u) => `${u.kind}:${u.path}`)])).toEqual([
      ['source', ['missing:source.lambda']], ['A', ['assumed:A.servers', 'mismatch:A.wq']], ['*', ['question:*']],
    ]);
    expect(g.counts).toMatchObject({ missing: 1, assumed: 1, mismatch: 1, question: 1, gap: 0 });
  });
});

describe('Б-781: discover говорит о восстановленных временах', () => {
  it('плановое «Пришёл» (маппинг planned) — строка ⚠ с числом и шагами; в draft — пробел «restored» по шагам', async () => {
    const dir = tmp();
    const r = await run(['draft', `${FX}/draft/clinic-4w.synth.csv`, '--adapter', 'csv', '--map', `${FX}/draft/clinic-4w-planned.map.json`, '--dir', dir, '--R', '3', '--no-voi']);
    const doc = JSON.parse(r.out) as Doc;
    const disc = readJson<{ result?: { report: string[] }; warnings: Array<{ text: string }> }>(join(dir, '02-discover.json'));
    expect(disc.warnings.some((w) => /^1898 из 1898 визитов с восстановленными временами \(плановые или вписанные задним числом, не замер\) — черновик построен в том числе по ним/.test(w.text))).toBe(true);
    expect(disc.warnings.some((w) => /по шагам: «Регистратура» 645 из 645 \(поступление\)/.test(w.text))).toBe(true);
    const g = readJson<DraftGaps>(join(dir, 'gaps.json'));
    expect(g.counts.restored).toBe(3);
    expect(g.nodes.find((n) => n.node === 'Приём')!.unknowns.find((u) => u.kind === 'restored')!.why).toMatch(/у \d+ из \d+ визитов шага времена восстановлены/);
    expect(doc.result.stages[1]!.status).toBe('ok');
  });
  it('без восстановленных — строки нет (вывод discover прежний)', () => {
    const d = opsDiscoverApply(readFileSync('docs/cases/synthetic-log/events.csv', 'utf-8'), { net: 'e.csv', out: '-', full: false });
    expect(d.report.some((l) => /восстановленными/.test(l))).toBe(false);
    expect(d.restored).toBeUndefined();
  });
});

describe('Б-783: журнал бота «Смена» — адаптер ops import', () => {
  const text = readFileSync(`${FX}/bot-journal-synth.jsonl`, 'utf-8');
  it('журнал событий бит-в-бит как calibrate-journal --events-out; отчёт той же формы, восстановленное названо', () => {
    const r = importApply(text, undefined, { adapter: 'bot', journalName: 'j.csv' });
    const chain = verifyBotJournal(text);
    if (!chain.ok) throw new Error('фикстура битая');
    expect(r.csv).toBe(eventsCsv(botEvents(lifecycles(chain.records).cycles)));
    expect(r.doc.status).toBe('ok');
    expect(r.doc.result!.report).toMatchObject({ adapter: 'bot', rows: { total: 209, used: 209, rejected: 0 }, events: { written: 48 }, cases: 48, tz: { applied: 'UTC' } });
    expect(r.doc.result!.report.assumptions[1]).toMatch(/^восстановлено \(не замер\): поступление у 10, взятие у 0 визитов/);
  });
  it('битая цепочка — отказ, журнал не пишется; --map и --tz у bot — ошибка аргументов', async () => {
    const lines = text.split('\n'); lines.splice(5, 1); // a record is deleted — the number is out of sequence
    const bad = importApply(lines.join('\n'), undefined, { adapter: 'bot', journalName: 'j.csv' });
    expect(bad.doc.status).toBe('refused');
    expect(bad.csv).toBeUndefined();
    expect(bad.doc.errors[0]!.text).toMatch(/^цепочка журнала бота битая: строка 6/);
    const a = await run(['import', `${FX}/bot-journal-synth.jsonl`, '--adapter', 'bot', '--map', 'm.json', '--out', join(tmp(), 'j.csv')]);
    expect(JSON.parse(a.out).errors[0].text).toMatch(/--adapter bot: --map не нужен/);
    expect(opsMeta('import').tool).toBeDefined();
  });
});

describe('Б-721: apply-fit --to-pool — смены людей из журнала, а не круглосуточно', () => {
  // true model: A works hours 0–12 of the day, B — 12–24, C — always; speeds are distinguishable
  const truth = poolNet({ A: 1, B: 2, C: 0.5 }, { lambda: 0.5 });
  truth.resources = truth.resources!.map((r) => (r.id === 'A' ? { ...r, staffing: { period: 24, steps: [{ until: 12, servers: 1 }, { until: 24, servers: 0 }] } }
    : r.id === 'B' ? { ...r, staffing: { period: 24, steps: [{ until: 12, servers: 0 }, { until: 24, servers: 1 }] } } : r));
  const d = opsDiscoverApply(journalOf(truth), { net: 'l.csv', out: '-', full: false, unit: 'hour', fitOut: 'f.json' });
  const fits = JSON.stringify(d.fits!.doc);
  const onAt = (net: SandboxNet, label: string, h: number): number => {
    const r = net.resources!.find((x) => x.label === label)!;
    const st = r.staffing!; const t = h % st.period!;
    const x = st.steps.find((s) => s.until > t)!;
    return x.servers * (x.presence ?? 1); // share of weeks "present" in this hour
  };

  it('файл подбора несёт присутствие людей журнала', () => {
    expect(d.fits!.doc.presence!.map((p) => p.resource)).toEqual(['A', 'B', 'C']);
  });

  it('новые люди пула — со сменой по следам: A — в первой половине суток, B — во второй, C — в обеих (средние по половинам)', () => {
    const r = opsApplyFitApply(d.netText!, fits, 'f.json', { mode: 'none', performers: 'speed', toPool: true });
    expect(r.code, r.errors.join(' | ')).toBe(0);
    const net = importSandbox(r.text!).net;
    // presence from traces is a LOWER bound: an hour without a work start/end of a person is not visible (the pool shares
    // the flow with C), so averages over half-days are compared, not each hour against a threshold
    const avg = (who: string, h0: number, h1: number): number => { let s = 0; let n = 0; for (let day = 0; day < 7; day++) for (let h = h0; h < h1; h++) { s += onAt(net, who, day * 24 + h); n++; } return s / n; };
    const A1 = avg('A', 1, 12); const A2 = avg('A', 14, 24); const B1 = avg('B', 1, 12); const B2 = avg('B', 14, 24);
    const C1 = avg('C', 0, 12); const C2 = avg('C', 12, 24);
    const all = JSON.stringify({ A1, A2, B1, B2, C1, C2 });
    expect(A1, all).toBeGreaterThan(4 * A2); expect(B2, all).toBeGreaterThan(4 * B1);
    expect(A2, all).toBeLessThan(0.1); expect(B1, all).toBeLessThan(0.1);
    expect(Math.min(C1, C2), all).toBeGreaterThan(0.5 * Math.max(A1, B2));
    expect(r.warnings.join('\n')).toMatch(/смены новых людей — по следам в журнале .* оценка снизу/);
    expect(r.warnings.join('\n')).not.toMatch(/круглосуточно/);
  });

  it('старый файл подбора без присутствия — как прежде: круглосуточно и предупреждение', () => {
    const { presence: _p, ...old } = d.fits!.doc;
    const r = opsApplyFitApply(d.netText!, JSON.stringify(old), 'f.json', { mode: 'none', performers: 'speed', toPool: true });
    const net = importSandbox(r.text!).net;
    expect(net.resources!.every((x) => x.staffing === undefined)).toBe(true);
    expect(r.warnings.join('\n')).toMatch(/круглосуточно \(смены людей не заданы — задайте\)/);
    expect(exportSandbox(net).length).toBeGreaterThan(0);
  });
});
