/**
 * Locks on the departments and motivation tab and the visits journal CSV.
 *  • the tables are a layout of the same computation as the report section (`departmentsAndMotivation`), no new number;
 *  • the conclusion per role — the report lines of role motivation (ops report), the badge — the linter code L041/L042 (also at the role's steps);
 *  • "no names" — neither labels nor ids of people; computed on a button, "stale" after an edit, without a run the button is disabled;
 *  • the model journal CSV: the performer (`by`) and items unfinished by the end of the window; without the flag — the earlier format bit for bit;
 *    ops log / ops backtest read it (unfinished items are right-censored).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { simulate } from '@ops/core';
import { RENTAL_LIKE, RENTAL_LIKE_NO_INCOME } from '../logic/motivation-rental.fixture.js';
import { departmentsAndMotivation, departmentSections } from '../logic/report-sections.js';
import { orgView, roleBadges, stationBadges, visitLogCsv } from '../logic/org-view.js';
import { modelLogCsv, OPEN_AT_END_COLUMN } from '../logic/backtest.js';
import { parseLog } from '../logic/import-log.js';
import { exportSandbox, toNetworkCfg, type SandboxNet } from '../logic/sandbox.js';
import { orgCalcFor, orgKey } from '../org-store.js';
import { OrgView } from './OrgPanel.js';
import { ResultsTabs } from './SandboxPanel.js';
import { opsBacktestRun } from '../cli/ops-run.js';

const W = { seed: 5, warmup: 100, horizon: 2000, replications: 3 };
type DM = NonNullable<ReturnType<typeof departmentsAndMotivation>>;
let geo: DM;
let hyp: DM;
beforeAll(() => {
  geo = departmentsAndMotivation(RENTAL_LIKE, W)!;
  hyp = departmentsAndMotivation(RENTAL_LIKE_NO_INCOME, W)!;
});

const render = (view: ReturnType<typeof orgView> | null, state: Parameters<typeof OrgView>[0]['state'], hasDeps = true): string =>
  renderToStaticMarkup(React.createElement(OrgView, { view, state, hasDeps, anonymize: false, onToggle: () => {}, onCompute: () => {}, onCsv: () => {} }));

describe('Б-282: таблицы — тот же расчёт, что раздел отчёта', () => {
  it('отделы: строка на отдел результата, время на проход с ДИ, незаконченные к концу окна', () => {
    const v = orgView(RENTAL_LIKE, geo.dep, geo.mot, { anonymize: false });
    expect(v.departments.map((d) => d.title)).toEqual(geo.dep.departments.map((d) => d.title));
    const senior = v.departments.find((d) => d.id === 'senior')!;
    const row = geo.dep.departments.find((d) => d.id === 'senior')!;
    expect(row.timePerPassCi).not.toBeNull();
    expect(senior.perPass).toMatch(/\[.+–.+\]/);
    expect(senior.open).toBe(row.openAtEnd!.toLocaleString('ru-RU', { maximumFractionDigits: 1 }));
    expect(senior.people).toBe('Старший Г');
    expect(senior.steps).toBe('Согласование, Акт');
  });

  it('передачи: строка на передачу результата, топ помечен, деньги ожидания с ДИ', () => {
    const v = orgView(RENTAL_LIKE, geo.dep, geo.mot, { anonymize: false });
    expect(v.handoffs).toHaveLength(geo.dep.handoffs.length);
    expect(v.handoffs.filter((h) => h.top)).toHaveLength(geo.dep.handoffs.filter((h) => h.top).length);
    expect(v.handoffs.some((h) => h.money.includes('₾'))).toBe(true);
    expect(v.ratePer).toBe('в неделю');
  });

  it('роли: строки вывода — те же, что раздел «Мотивация ролей» отчёта', () => {
    const v = orgView(RENTAL_LIKE, geo.dep, geo.mot, { anonymize: false });
    const who = (id: string): string => RENTAL_LIKE.resources!.find((r) => r.id === id)?.label ?? id;
    const report = departmentSections(RENTAL_LIKE, geo.dep, geo.mot, who).mot!.lines;
    const ours = v.roles.flatMap((r) => r.lines);
    expect(ours.length).toBeGreaterThan(0);
    for (const l of ours) expect(report).toContain(l);
    // the last line of the section is the method note: it is not in the roles table (it is shared, at the bottom of the tab)
    expect(ours).not.toContain(report.at(-1));
    expect(v.incomes).toHaveLength(geo.mot!.people.length);
    // the difference: the share in %, the CI of the difference — in money and labelled (units are not mixed)
    const senior = v.roles.find((r) => r.id === 'senior')!;
    expect(geo.mot!.roles.find((r) => r.role === 'senior')!.gapCi).not.toBeNull();
    // the minus is "−" (U+2212), as in the report; no hyphen in the share or in the difference
    expect(senior.gap).toMatch(/^−\d+ % \(разница −[\d\s]+₾…−[\d\s]+₾\)$/);
    expect(senior.gap.includes('-')).toBe(false);
  });

  it('бейдж L041 — у роли «беднее» и у её шагов на холсте; L042 — у гипотезы', () => {
    const poorer = geo.mot!.roles.filter((r) => r.verdict === 'poorer').map((r) => r.role);
    expect(poorer).toEqual(['senior']);
    expect(roleBadges(geo.mot).get('senior')!.map((b) => b.code)).toEqual(['L041_ROLE_POORER']);
    const st = stationBadges(RENTAL_LIKE, geo.mot);
    expect([...st.keys()].sort()).toEqual(['ACT', 'DEPOSIT']);
    const html = render(orgView(RENTAL_LIKE, geo.dep, geo.mot, { anonymize: false }), 'fresh');
    expect(html).toContain('data-org-badge="L041_ROLE_POORER"');
    expect(html).toMatch(/data-org-role="senior"[^>]*><td[^>]*><span data-org-badge="L041_ROLE_POORER"/);
    const h2 = render(orgView(RENTAL_LIKE_NO_INCOME, hyp.dep, hyp.mot, { anonymize: false }), 'fresh');
    expect(h2).toContain('data-org-badge="L042_ROLE_INCOME_HYPOTHESIS"');
    expect(h2).not.toContain('data-org-table="incomes"');
    expect(h2).not.toContain('L041');
  });

  it('роль «не беднее» — без бейджа (ни у роли, ни у шагов)', () => {
    const rich = { ...RENTAL_LIKE, departments: RENTAL_LIKE.departments!.map((d) => (d.id === 'senior' ? { ...d, income: { base: 5000 } } : d)) };
    const dm = departmentsAndMotivation(rich, W)!;
    expect(dm.mot!.roles.find((r) => r.role === 'senior')!.verdict).not.toBe('poorer');
    expect(roleBadges(dm.mot).size).toBe(0);
    expect(stationBadges(rich, dm.mot).size).toBe(0);
  });

  it('ревью слияния W2: «не различимо» (indistinct) — без бейджа L041, data-verdict="indistinct"; шумные симптомы видны', () => {
    // the senior has a 38 % bonus: almost level with the source by income, the difference is within noise (seed 5, 3 replications)
    const near = { ...RENTAL_LIKE, departments: RENTAL_LIKE.departments!.map((d) => (d.id === 'senior' ? { ...d, income: { ...d.income!, roleBonusPct: 38 } } : d)) };
    const dm = departmentsAndMotivation(near, W)!;
    const role = dm.mot!.roles.find((r) => r.role === 'senior')!;
    expect([role.gapSure, role.verdict]).toEqual([false, 'indistinct']);
    expect(roleBadges(dm.mot).size).toBe(0);
    expect(stationBadges(near, dm.mot).size).toBe(0);
    const v = orgView(near, dm.dep, dm.mot, { anonymize: false });
    const html = render(v, 'fresh');
    expect(html).toContain('data-verdict="indistinct"');
    expect(html).not.toContain('L041');
    expect(v.roles.find((r) => r.id === 'senior')!.lines[0]).toContain('по доходу не различимы');
    expect(v.roles.find((r) => r.id === 'senior')!.symptoms).toBe('присутствие роли ниже нужного; у роли самое долгое ожидание среди отделов (на проход или на входе передачи в роль)');
  });

  it('ревью слияния W2: шумные симптомы (Б-270) — в столбце «симптомы» с пометкой и в строке вывода — и при «не различимо», и при «не беднее»', () => {
    // presence in RENTAL_LIKE has no noise (the same in every replication) — a noisy symptom is put into the result by hand:
    // the layout is checked, not the noise physics (other locks guard it)
    const noisy = (m: NonNullable<DM['mot']>): NonNullable<DM['mot']> => ({
      ...m, roles: m.roles.map((r) => (r.role !== 'senior' ? r : { ...r, symptoms: r.symptoms.filter((s) => s !== 'longestWait'), noisySymptoms: ['longestWait' as const] })),
    });
    const near = { ...RENTAL_LIKE, departments: RENTAL_LIKE.departments!.map((d) => (d.id === 'senior' ? { ...d, income: { ...d.income!, roleBonusPct: 38 } } : d)) };
    const rich = { ...RENTAL_LIKE, departments: RENTAL_LIKE.departments!.map((d) => (d.id === 'senior' ? { ...d, income: { base: 5000 } } : d)) };
    for (const [net, verdict] of [[near, 'indistinct'], [rich, 'ok']] as const) {
      const dm = departmentsAndMotivation(net, W)!;
      const mot = noisy(dm.mot!);
      expect(mot.roles.find((r) => r.role === 'senior')!.verdict).toBe(verdict);
      const v = orgView(net, dm.dep, mot, { anonymize: false });
      const row = v.roles.find((r) => r.id === 'senior')!;
      expect(row.symptoms, verdict).toContain('у роли самое долгое ожидание среди отделов (на проход или на входе передачи в роль) (в пределах шума)');
      expect(row.lines[0], verdict).toContain('; в пределах шума повторов (не засчитано): у роли самое долгое ожидание среди отделов (на проход или на входе передачи в роль)');
      const html = render(v, 'fresh');
      expect(html).toContain(`data-verdict="${verdict}"`);
      expect(html).toContain('(в пределах шума)');
    }
    // neither counted nor noisy — a dash, as before
    const bare = { ...geo.mot!, roles: geo.mot!.roles.map((r) => ({ ...r, symptoms: [], noisySymptoms: [] })) };
    expect(orgView(RENTAL_LIKE, geo.dep, bare, { anonymize: false }).roles.map((r) => r.symptoms)).toEqual(geo.mot!.roles.map(() => '—'));
  });

  it('рендер: четыре таблицы, ДИ, незаконченные, кнопка CSV', () => {
    const html = render(orgView(RENTAL_LIKE, geo.dep, geo.mot, { anonymize: false }), 'fresh');
    for (const t of ['departments', 'handoffs', 'incomes', 'roles']) expect(html).toContain(`data-org-table="${t}"`);
    expect(html).toContain('не закончено');
    expect(html).toContain('Журнал визитов CSV');
    expect(html).toContain('Менеджер А');
  });
});

describe('Б-282: «без имён» — как панель «Отчёт»', () => {
  it('ни подписи, ни id людей нигде в таблицах; отделы и шаги — на месте', () => {
    const v = orgView(RENTAL_LIKE, geo.dep, geo.mot, { anonymize: true });
    const text = JSON.stringify(v);
    for (const r of RENTAL_LIKE.resources!) {
      expect(text).not.toContain(r.label!);
      expect(text).not.toMatch(new RegExp(`(?<![\\p{L}\\p{N}_])${r.id}(?![\\p{L}\\p{N}_])`, 'u'));
    }
    expect(text).toContain('Сотрудник 4');
    expect(text).toContain('Старший');
    expect(text).toContain('Согласование');
  });

  it('CSV журнала «без имён» — исполнитель обезличен', () => {
    const csv = visitLogCsv(RENTAL_LIKE, W, { anonymize: true });
    expect(csv).not.toMatch(/,m1,|,s1,/);
    expect(csv).toMatch(/,Сотрудник \d,/);
  });
});

describe('Б-282: по кнопке и «устарело»', () => {
  it('состояние: свежо / устарело после правки / без прогона / не считалось', () => {
    const run = { seed: W.seed, warmup: W.warmup, horizon: W.horizon };
    const result = { replications: W.replications };
    const live = { key: orgKey(RENTAL_LIKE, run, W.replications), net: RENTAL_LIKE, data: geo };
    const st = { live, saved: [] };
    expect(orgCalcFor(st, RENTAL_LIKE, run, result).state).toBe('fresh');
    const edited: SandboxNet = { ...RENTAL_LIKE, stations: RENTAL_LIKE.stations.map((s, i) => (i === 0 ? { ...s, label: 'другой' } : s)) };
    expect(orgCalcFor(st, edited, run, result).state).toBe('stale');
    expect(orgCalcFor(st, RENTAL_LIKE, run, { replications: 2 }).state).toBe('stale');
    expect(orgCalcFor({ live: null, saved: [] }, RENTAL_LIKE, run, null).state).toBe('no-run');
    expect(orgCalcFor({ live: null, saved: [] }, RENTAL_LIKE, run, result).state).toBe('none');
  });

  it('ревью W3: посчитанное в «Отчёте» (его run несёт replications) — «свежо» во вкладке «Отделы»', () => {
    const run = { seed: W.seed, warmup: W.warmup, horizon: W.horizon };
    const reportRun = { ...run, replications: W.replications };
    const result = { replications: W.replications };
    // this is how SandboxPanel writes it (the path report → departments): a variable with an extra field
    const live = { key: orgKey(RENTAL_LIKE, reportRun, W.replications), net: RENTAL_LIKE, data: geo };
    expect(orgCalcFor({ live, saved: [] }, RENTAL_LIKE, run, result).state).toBe('fresh');
    expect(orgCalcFor({ live: null, saved: [{ ...live, at: '2026-11-24T00:00:00Z' }] }, RENTAL_LIKE, run, result).state).not.toBe('none');
  });

  it('рендер состояний: без прогона кнопка выключена, устаревшее — с предупреждением, не посчитано — таблиц нет', () => {
    const v = orgView(RENTAL_LIKE, geo.dep, geo.mot, { anonymize: false });
    expect(render(null, 'no-run')).toMatch(/<button[^>]*disabled=""[^>]*>∑ Посчитать/);
    const stale = render(v, 'stale');
    expect(stale).toContain('устарели');
    expect(stale).toContain('data-org-tables');
    expect(render(null, 'none')).not.toContain('data-org-tables');
    expect(render(v, 'fresh')).toContain('↻ Пересчитать');
    expect(render(null, 'none', false)).toContain('нет отделов');
  });

  it('вкладка «Отделы» есть среди показателей', () => {
    expect(renderToStaticMarkup(React.createElement(ResultsTabs))).toContain('>Отделы<');
  });
});

describe('Б-277: CSV журнала модели — исполнитель и незаконченные', () => {
  const rep = simulate(toNetworkCfg(RENTAL_LIKE), { seed: 5, replication: 0, warmup: 100, horizon: 2000, telemetry: { bucket: 1900, eventLog: true } });

  it('без флага — прежний формат бит-в-бит', () => {
    const csv = modelLogCsv(rep);
    const lines = csv.trimEnd().split('\n');
    expect(lines[0]).toBe('заявка,класс,этап,поступление,взято в работу,завершено');
    expect(lines).toHaveLength(1 + rep.eventLog!.length);
    const e = rep.eventLog![0]!;
    expect(lines[1]).toBe(`${e.id},${e.cls ?? ''},${e.node},${e.arrival},${e.start},${e.end}`);
  });

  it('full: колонки «исполнитель» и «незаконченный к концу окна», открытые визиты в конце', () => {
    expect(rep.eventLogOpen!.length).toBeGreaterThan(0);
    const lines = modelLogCsv(rep, { full: true }).trimEnd().split('\n');
    expect(lines[0]).toBe(`заявка,класс,этап,исполнитель,поступление,взято в работу,завершено,${OPEN_AT_END_COLUMN}`);
    expect(lines).toHaveLength(1 + rep.eventLog!.length + rep.eventLogOpen!.length);
    const withBy = rep.eventLog!.find((e) => e.by !== undefined)!;
    expect(lines).toContain(`${withBy.id},${withBy.cls ?? ''},${withBy.node},${withBy.by},${withBy.arrival},${withBy.start},${withBy.end},`);
    const open = lines.filter((l) => l.endsWith(',да'));
    expect(open).toHaveLength(rep.eventLogOpen!.length);
    const o = rep.eventLogOpen![0]!;
    expect(open[0]).toBe(`${o.id},${o.cls ?? ''},${o.node},${o.by ?? ''},${o.arrival},${o.start ?? ''},,да`);
  });

  it('разбор журнала читает: исполнитель — ресурс, начатые незаконченные — цензурированные, колонка-признак не привязана', () => {
    const p = parseLog(modelLogCsv(rep, { full: true }), { timeUnit: 'hour' });
    expect(p.mapping.fields.resource).toBe(3);
    expect(p.mapping.unmapped.map((x) => x.title)).toEqual([OPEN_AT_END_COLUMN]);
    expect(p.records.filter((r) => r.resource !== undefined).length).toBe(rep.eventLog!.filter((e) => e.by !== undefined).length + rep.eventLogOpen!.filter((e) => e.by !== undefined).length);
    expect(p.records.filter((r) => r.censored).length).toBe(rep.eventLogOpen!.filter((e) => e.start !== undefined).length);
  });

  it('ops backtest принимает полный журнал', async () => {
    const r = await opsBacktestRun(exportSandbox(RENTAL_LIKE), modelLogCsv(rep, { full: true }), { net: 'n.json', out: '-', full: false, replications: 2, seed: 3, warmup: 100, unit: 'hour' } as never);
    expect(r.error).toBeUndefined();
    expect(r.code).toBe(0);
  }, 120_000);
});
