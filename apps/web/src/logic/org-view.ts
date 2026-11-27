/**
 * Б-282 / Б-277 (решено владельцем 24.11): вкладка «Отделы и мотивация» — ТАБЛИЦЫ поверх того же расчёта, что
 * разделы отчёта (`departmentsAndMotivation` → `DepartmentsResult` / `MotivationResult`, logic/report-sections.ts).
 * Здесь НЕТ ни одного нового числа: только раскладка полей результата по ячейкам и формат (ДИ, единицы, деньги).
 * Вывод по роли — строкой `motivationLines` (тот же текст, что в отчёте), бейдж — кодом `motivationWarnings`
 * (L041 / L042) — тексты вердиктов здесь не пишутся.
 *
 * «Без имён» — тем же путём, что панель «Отчёт» и `ops report`: имена людей — `reportWho` (псевдоним «Сотрудник N»),
 * всё остальное — `netAnonymizer` по всей готовой таблице (подписи и id людей во всех строках).
 */
import type { SandboxNet } from './sandbox.js';
import { simulate, type RunResult } from '@ops/core';
import { toNetworkCfg } from './sandbox.js';
import type { Ci, DepartmentsResult } from './departments.js';
import { motivationLines, motivationWarnings, SYMPTOM, type MotivationResult } from './motivation.js';
import { netAnonymizer } from './onepager.js';
import { reportWho } from './report-sections.js';
import { modelLogCsv, modelLogCsvReps } from './backtest.js';

export type OrgBadgeCode = ReturnType<typeof motivationWarnings>[number]['code'];
export interface OrgBadge { code: OrgBadgeCode; text: string }

/** Короткая метка бейджа по коду линтера: L041 — роль беднее источника (посчитано), L042 — гипотеза по симптомам. */
export const badgeShort = (code: OrgBadgeCode): string => code.slice(0, 4);

/** Бейджи ролей: id роли (отдела) → предупреждения `motivationWarnings` по этой роли. */
export function roleBadges(m: MotivationResult | null): Map<string, OrgBadge[]> {
  const out = new Map<string, OrgBadge[]>();
  for (const r of m?.roles ?? []) {
    const ws = motivationWarnings({ ...m!, roles: [r] }).map((w) => ({ code: w.code, text: w.text }));
    if (ws.length > 0) out.set(r.role, ws);
  }
  return out;
}

/** Бейджи шагов на холсте: шаг роли (его `department`) несёт бейджи роли. */
export function stationBadges(net: SandboxNet, m: MotivationResult | null): Map<string, OrgBadge[]> {
  const byRole = roleBadges(m);
  const out = new Map<string, OrgBadge[]>();
  for (const s of net.stations) {
    const b = s.department !== undefined ? byRole.get(s.department) : undefined;
    if (b !== undefined) out.set(s.id, b);
  }
  return out;
}

const num = (x: number | null | undefined, d = 2): string =>
  (x != null && Number.isFinite(x) ? x.toLocaleString('ru-RU', { maximumFractionDigits: Math.abs(x) >= 100 ? 0 : d }) : '—');
/** ревью слияния W2: минус — «−» (U+2212), как в отчёте (`pct` motivation.ts), а не дефис */
const minus = (s: string): string => s.replace(/^-/, '−');
const pct = (x: number | null | undefined): string => (x != null && Number.isFinite(x) ? minus(`${Math.round(x * 100)} %`) : '—');
/** « [ДИ a–b]» — только когда интервал есть и не нулевой (как в отчёте) */
const ci = (c: Ci | null | undefined, f: (x: number) => string, k = 1): string =>
  (c == null || !(c.hi - c.lo > 1e-12) ? '' : ` [${f(c.lo * k)}–${f(c.hi * k)}]`);

export interface OrgDepartmentRow { id: string; title: string; steps: string; people: string; perPass: string; wait: string; work: string; share: string; load: string; open: string }
export interface OrgHandoffRow { key: string; from: string; to: string; rate: string; entryWait: string; loss: string; money: string; open: string; top: boolean; rank: number | null; tied: boolean }
export interface OrgIncomeRow { id: string; who: string; role: string; total: string; fixed: string; piece: string; from: 'person' | 'role' }
export interface OrgRoleRow {
  id: string; title: string; source: string; roleIncome: string; sourceIncome: string; gap: string;
  presence: string; wait: string; waitMoney: string; symptoms: string; lines: string[]; badges: OrgBadge[]; verdict: string;
}
export interface OrgView {
  unit: string;
  ratePer: string;
  currency: string;
  departments: OrgDepartmentRow[];
  outside: string | null;
  handoffs: OrgHandoffRow[];
  mode: MotivationResult['mode'] | null;
  incomes: OrgIncomeRow[];
  roles: OrgRoleRow[];
  method: string;
}

/**
 * Таблицы вкладки из посчитанного. `anonymize` — «без имён» (как панель «Отчёт»): `who` даёт псевдоним человека,
 * `netAnonymizer` проходит по всей готовой таблице.
 */
export function orgView(net: SandboxNet, dep: DepartmentsResult, mot: MotivationResult | null, opts: { anonymize: boolean }): OrgView {
  const people = (net.resources ?? []).map((r) => ({ id: r.id, ...(r.label !== undefined ? { label: r.label } : {}) }));
  const who = reportWho(net, { anonymize: opts.anonymize, people });
  const u = dep.unitShort;
  const upw = dep.unitsPerWeek;
  const cur = net.costs?.currency ?? '';
  const title = (id: string | null): string => (id === null ? 'без отдела' : dep.departments.find((d) => d.id === id)?.title ?? (net.departments ?? []).find((d) => d.id === id)?.title ?? id);
  const step = (id: string): string => net.stations.find((s) => s.id === id)?.label ?? id;
  const money = (x: number | null | undefined): string => (x != null && Number.isFinite(x) ? `${minus((Math.round(x) || 0).toLocaleString('ru-RU'))}${cur !== '' ? ` ${cur}` : ''}` : '—');
  const t = (x: number): string => num(x, Math.abs(x) < 0.1 ? 3 : 2);

  const departments: OrgDepartmentRow[] = dep.departments.map((d) => ({
    id: d.id ?? '—',
    title: d.title,
    steps: d.steps.map(step).join(', ') || '—',
    people: d.people.map(who).join(', ') || '—',
    perPass: `${t(d.timePerPass)}${ci(d.timePerPassCi, t)}`,
    wait: `${t(d.waitPerPass)}${ci(d.waitPerPassCi, t)}`,
    work: `${t(d.workPerPass)}${d.transitPerPass !== undefined ? ` + в пути ${t(d.transitPerPass)}` : ''}`,
    share: pct(d.leadShare),
    load: pct(d.peopleLoad),
    open: d.openAtEnd === undefined ? '—' : num(d.openAtEnd, 1),
  }));

  let rank = 0;
  const handoffs: OrgHandoffRow[] = dep.handoffs.map((h) => {
    const wk = h.perWeek !== null && upw !== null;
    const r = h.top ? ++rank : null;
    return {
      key: `${h.from ?? '-'}>${h.to ?? '-'}`,
      from: title(h.from),
      to: title(h.to),
      rate: wk ? `${num(h.perWeek, 1)}${ci(h.perUnitCi, (x) => num(x, 1), upw!)}` : `${num(h.perUnit, 3)}${ci(h.perUnitCi, (x) => num(x, 3))}`,
      entryWait: `${t(h.entryWait)}${h.gap > 1e-9 ? ` + стык ${t(h.gap)}` : ''}`,
      loss: wk ? `${num(h.lossPerUnit * upw!, 1)}${ci(h.lossPerUnitCi, (x) => num(x, 1), upw!)}` : `${num(h.lossPerUnit, 3)}${ci(h.lossPerUnitCi, (x) => num(x, 3))}`,
      money: h.money === undefined ? '—'
        : h.money.perWeek !== null ? `${money(h.money.perWeek)}${ci(h.money.perWeekCi, (x) => Math.round(x).toLocaleString('ru-RU'))}${h.money.unpriced.length > 0 ? ` (без цены: ${h.money.unpriced.join(', ')})` : ''}`
          : `${num(h.money.perUnit, 3)}${cur !== '' ? ` ${cur}` : ''} за ${u}`,
      open: h.openAtEnd === undefined ? '—' : `${num(h.openAtEnd, 1)}${h.openAtEnd >= 0.05 && h.openWaitSoFar != null ? ` (ждут ≥ ${t(h.openWaitSoFar)} ${u})` : ''}`,
      top: h.top,
      rank: r,
      tied: h.top && h.aheadOfNext === false,
    };
  });

  const incomes: OrgIncomeRow[] = mot?.mode === 'income'
    ? mot.people.map((p) => ({
      id: p.id,
      who: who(p.id),
      role: p.role === null ? '—' : title(p.role),
      total: `${money(p.total)}${ci(p.totalCi, (x) => Math.round(x).toLocaleString('ru-RU'))}`,
      fixed: money(p.fixed),
      piece: p.pieceBySteps.length === 0 ? '—' : p.piece === null ? 'не перевести в месяц' : money(p.piece),
      from: p.from,
    }))
    : [];

  const badges = roleBadges(mot);
  const roles: OrgRoleRow[] = (mot?.roles ?? []).map((r) => {
    // строка вывода — та же, что в отчёте: motivationLines по одной роли (без людей); последняя — «Метод», её не берём
    const lines = motivationLines({ ...mot!, people: [], roles: [r] }, dep, who).slice(0, -1);
    return {
      id: r.role,
      title: r.title,
      source: r.sourceTitle === null ? '—' : `${r.sourceTitle}${r.sourceInferred ? ' (по журналу)' : ''}`,
      roleIncome: `${money(r.roleIncome)}${ci(r.roleIncomeCi, (x) => Math.round(x).toLocaleString('ru-RU'))}${r.roleFromFormula ? ' (по формуле)' : ''}`,
      sourceIncome: `${money(r.sourceIncome)}${ci(r.sourceIncomeCi, (x) => Math.round(x).toLocaleString('ru-RU'))}`,
      // доля — в %, а ДИ разницы (Б-203) — в деньгах: подписан словами, чтобы единицы не смешались
      gap: `${pct(r.gapShare)}${r.gapCi == null || !(r.gapCi.hi - r.gapCi.lo > 1e-12) ? '' : ` (разница ${money(r.gapCi.lo)}…${money(r.gapCi.hi)})`}`,
      presence: r.presence === null ? '—' : `${pct(r.presence)}${r.presenceRequired !== null ? ` из ${pct(r.presenceRequired)}` : ''}`,
      wait: `${t(r.waitPerPass)} ${u} (${pct(r.waitShare)})`,
      waitMoney: r.waitMoneyPerWeek === null ? '—' : money(r.waitMoneyPerWeek),
      // ревью слияния W2: и симптомы в пределах шума (Б-270, не засчитаны) — с пометкой, чтобы их было видно и при «не беднее»
      symptoms: [...r.symptoms.map((s) => SYMPTOM[s]), ...(r.noisySymptoms ?? []).map((s) => `${SYMPTOM[s]} (в пределах шума)`)].join('; ') || '—',
      lines,
      badges: badges.get(r.role) ?? [],
      verdict: r.verdict,
    };
  });

  const outside = Math.abs(dep.unaccountedShare) >= 0.005 ? pct(dep.unaccountedShare) : null;
  const view: OrgView = {
    unit: u,
    ratePer: upw !== null ? 'в неделю' : `за ${u}`,
    currency: cur,
    departments, outside, handoffs,
    mode: mot?.mode ?? null,
    incomes, roles,
    method: `${dep.method.join('; ')}. Повторов ${dep.replications}, окно ${num(dep.window, 0)} ${u}.`,
  };
  return opts.anonymize ? netAnonymizer(net)(view) : view;
}

/**
 * Б-277: журнал визитов модели CSV — один повтор (первый: тот же сид и окно, что у раздела) с исполнителем и
 * незаконченными к концу окна (`modelLogCsv(…, { full: true })`); «без имён» — `netAnonymizer` (id людей в «исполнитель»).
 */
export function visitLogCsv(net: SandboxNet, run: { seed: number; warmup: number; horizon: number }, opts: { anonymize: boolean }): string {
  const csv = modelLogCsv(visitLogRep(net, run, 0), { full: true });
  return opts.anonymize ? netAnonymizer(net)(csv) : csv;
}

/** Повтор `k` (с 0) прогона с журналом визитов — те же сид, окно и номер повтора, что у раздела «Отделы» (`departmentsRun`). */
export function visitLogRep(net: SandboxNet, run: { seed: number; warmup: number; horizon: number }, k: number): RunResult {
  return simulate(toNetworkCfg(net), { seed: run.seed, replication: k, warmup: run.warmup, horizon: run.horizon, telemetry: { bucket: run.horizon - run.warmup, eventLog: true } });
}

/**
 * Б-304: журнал визитов модели ВСЕХ повторов (колонка «повтор» первой) — то, на чём стоят таблицы «Отделов»;
 * `rep` (с 1) — один повтор в формате `visitLogCsv` (его читают `ops log` / `ops backtest`). «Без имён» — как там.
 */
export function visitLogCsvAll(net: SandboxNet, run: { seed: number; warmup: number; horizon: number; replications: number }, opts: { anonymize: boolean; rep?: number }): string {
  const csv = opts.rep !== undefined
    ? modelLogCsv(visitLogRep(net, run, opts.rep - 1), { full: true })
    : modelLogCsvReps(Array.from({ length: run.replications }, (_x, k) => visitLogRep(net, run, k)));
  return opts.anonymize ? netAnonymizer(net)(csv) : csv;
}
