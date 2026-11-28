/**
 * A one-page report for the customer ("the client sees only the result", "without names").
 *
 * It is assembled from what is ALREADY computed (numbers come only from the run and the decision card; the LLM computes
 * nothing): the main point in business words, where things get stuck (approvals, meetings, loops), money over the window,
 * the decision and the payback, and — before the numbers — what is conditional in them (teaching prices, assumptions).
 * Output: Markdown and a self-contained HTML page printable on A4 (in the browser: "Print → Save as PDF").
 *
 * Without names by default: the names of pool people are replaced with "Сотрудник 1…N" ("Employee N") throughout the report
 * text (steps are not people, their names stay).
 */
import type { HeadlineLine } from './system-headline.js';
import type { ApprovalSummary } from './approval.js';
import type { MeetingSummary } from './meeting.js';
import type { Assumption } from './assumptions.js';
import { moneyIn } from './economics.js';
import type { SandboxNet } from './sandbox.js';

export interface OnePagerInput {
  title: string;
  /** report date in words (passed from outside — the function is pure) */
  date: string;
  run: { seed: number; replications: number; warmup: number; horizon: number };
  headline: readonly HeadlineLine[];
  unitKnown: boolean;
  money: { revenue: number; totalCost: number; payroll: number; profit: number; /** currency of the price table (absent — "$") */ currency?: string } | null;
  /** there is a run but no own prices — the report has no amounts (said in words in the money section) */
  moneyHidden?: boolean;
  /** the losses line — the same as on the money screen (`lossesText`); absent — losses are not shown */
  losses?: string;
  pricesNote: string | null;
  approvals: readonly ApprovalSummary[];
  meetings: readonly MeetingSummary[];
  rules: ReadonlyArray<{ id: string; fired: number; activeShare: number; addedTime?: number }>;
  decision: { recommended: string | null; verdict: string; payback: string | null; notes?: readonly string[] } | null;
  /** step names — so as not to overwrite a step named like a person and to warn about a name inside a step name */
  steps?: ReadonlyArray<{ id: string; label?: string }>;
  assumptions: readonly Assumption[];
  /** pool people — for anonymization */
  people: ReadonlyArray<{ id: string; label?: string }>;
  anonymize: boolean;
  /** names that anonymization does not touch (departments/roles, rules, nodes — `anonKeep`); absent — nothing is kept */
  keep?: readonly string[];
  /**
   * "what the conclusion rests on" and "what to measure next" — ready lines (`robustnessLines`); absent — the sections are
   * omitted (the "Report" panel does not change, the output is bit-for-bit identical).
   */
  robustness?: { holds: readonly string[]; measure: readonly string[] };
  /** reproducibility — the engine version, the contract version and the model hash in the footer; absent — the footer is unchanged. */
  provenance?: { engine: string; contract: string; modelHash: string };
  /**
   * lines "money with an interval and the source of prices" (`moneyTrustLines`) — at the end of the money section;
   * absent — the section is unchanged (the "Report" panel is bit-for-bit identical)
   */
  moneyTrust?: readonly string[];
  /** "rests on a single assumption" — the first line of the section "what the conclusion rests on"; absent — omitted */
  singleAssumption?: string;
  /** ready sections at the end of the report (the "Report" panel: departments, role motivation, "where the numbers come from"); absent — omitted */
  extra?: readonly OnePagerSection[];
}

/** A person's alias by id: "Сотрудник N" ("Employee N") by order in the pool. */
export function aliasOf(people: OnePagerInput['people'], id: string): string | null {
  const i = people.findIndex((p) => p.id === id);
  return i < 0 ? null : `Сотрудник ${i + 1}`;
}

/**
 * Replaces FULL names of people with the alias — only in fields where a name may appear (approver, assumptions,
 * recommendation, summary lines). Replacing across the whole text and by id used to break the report — ids of people and
 * rules look alike (`R1`), "R1" ate a part of "R10", and a person named like a step overwrote that step. Therefore: ids are
 * NEVER replaced here; a name equal to a step name is not touched (a caveat says so); long names go before short ones.
 */
export function anonymizer(people: OnePagerInput['people'], steps: OnePagerInput['steps'] = []): (text: string) => string {
  const stepNames = new Set((steps ?? []).map((s) => s.label?.trim() ?? s.id));
  const pairs: Array<[string, string]> = [];
  people.forEach((p, i) => {
    const label = p.label?.trim();
    if (label !== undefined && label !== '' && !stepNames.has(label)) pairs.push([label, `Сотрудник ${i + 1}`]);
  });
  pairs.sort((a, b) => b[0].length - a[0].length);
  /*
   * A person's name that coincides with the name of a department/role/node: the person wins —
   * the name is anonymized together with the person's name (the safe default: a person's name inside a department name is
   * the same name), and the report carries an honest caveat that the name is hidden (`anonymizeCaveats`). Protecting such
   * names from replacement would leave the name wherever the person is discussed and reveal the link "Employee 4 (department X)".
   */
  return (text: string): string => {
    let out = text;
    for (const [from, to] of pairs) out = out.split(from).join(to);
    return out;
  };
}

/** Departments/roles (ids and names), rules, nodes (fork/join/road): their ids are not anonymized as people's ids; a name that coincides with a person's name is anonymized (with a caveat). */
export function anonKeep(net: SandboxNet): string[] {
  return [...(net.departments ?? []).flatMap((d) => [d.id, d.title ?? d.id]), ...(net.rules ?? []).map((r) => r.id),
    ...[...(net.forks ?? []), ...(net.joins ?? []), ...(net.transits ?? [])].flatMap((x) => [x.id, x.label?.trim() ?? x.id])];
}

/** Anonymization of a whole document by the network — one path for `ops report`/`ops explain --anonymize` and the "Report" panel
 *  (the panel used to change only labels, people's ids stayed). */
export function netAnonymizer(net: SandboxNet): <T>(x: T) => T {
  const people = (net.resources ?? []).map((r) => ({ id: r.id, ...(r.label !== undefined ? { label: r.label } : {}) }));
  const steps = net.stations.map((s) => ({ id: s.id, ...(s.label !== undefined ? { label: s.label } : {}) }));
  // people's ids are always replaced (technical ones too) — ids of rules and other nodes are not touched even if they coincide
  return anonymizeDeep(people, steps, anonKeep(net));
}

/**
 * Anonymization of the WHOLE envelope (`warnings[]`, `errors[]`, `result`, `meta` — every
 * string), not of separate sections: linter and run texts (L026 about a person without a department, L040…) carry
 * a person's label. Names — as in `anonymizer`; plus the id of EVERY person (both with a label and
 * technical — a linter text could carry the id instead of the label) unless it coincides with a step or `keep` (rules, nodes,
 * departments) — as a whole word only (`R1` does not eat `R10`). Object keys are not touched (the caller anonymizes them,
 * like `person.<id>` in marks). Numbers, NaN and null stay as they are.
 */
export function anonymizeDeep(people: OnePagerInput['people'], steps: OnePagerInput['steps'] = [], keep: readonly string[] = []): <T>(x: T) => T {
  const A = anonymizer(people, steps);
  const busy = new Set([...(steps ?? []).flatMap((s) => [s.id, s.label?.trim() ?? s.id]), ...keep]);
  const esc = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const ids: Array<[RegExp, string]> = [];
  people.forEach((p, i) => {
    // an id is ALWAYS replaced — both with a label (L030/L031 texts carried the id of a labelled
    // person) and a technical one (`r0`): as a whole word it will not eat "R10"; only ids that coincide with a step/`keep` are left alone
    if (busy.has(p.id) || p.id.trim() === '') return;
    ids.push([new RegExp(`(?<![\\p{L}\\p{N}_])${esc(p.id)}(?![\\p{L}\\p{N}_])`, 'gu'), `Сотрудник ${i + 1}`]);
  });
  ids.sort((a, b) => b[0].source.length - a[0].source.length);
  const text = (t: string): string => ids.reduce((s, [re, to]) => s.replace(re, to), A(t));
  const walk = (x: unknown): unknown => (typeof x === 'string' ? text(x) : Array.isArray(x) ? x.map(walk)
    : x !== null && typeof x === 'object' ? Object.fromEntries(Object.entries(x).map(([k, v]) => [k, walk(v)])) : x);
  return <T>(x: T): T => walk(x) as T;
}

/** Says in words where anonymization does not work. */
function anonymizeCaveats(i: OnePagerInput): string[] {
  if (!i.anonymize) return [];
  const out = ['Без имён: заменены имена людей пула; названия шагов и падежные формы имён не обезличиваются — проверь текст перед отправкой.'];
  for (const p of i.people) {
    const label = p.label?.trim();
    if (label === undefined || label === '') continue;
    const hit = (i.steps ?? []).filter((s) => (s.label ?? '').includes(label));
    if (hit.length > 0) out.push(`Имя «${label}» есть в названии шага ${hit.map((s) => `«${s.label}»`).join(', ')} — шаг не переименован.`);
  }
  // a department/role or node name that coincides with a person's label (in whole or in part) is
  // anonymized together with the name; the caveat is printed through the same anonymizer (the name does not stay in it)
  const kept = [...new Set((i.keep ?? []).map((k) => k.trim()).filter((k) => k !== '' && i.people.some((p) => { const l = p.label?.trim(); return l !== undefined && l !== '' && k.includes(l); })))];
  for (const k of kept) out.push(`Название отдела, роли или узла «${k}» совпадает с именем человека — скрыто вместе с именем (человек важнее названия).`);
  return out;
}

const MONEY_HINT = /ставк|цен|ФОТ|деньг|\$/i;

const pct = (x: number): string => (Number.isFinite(x) ? `${(x * 100).toLocaleString('ru-RU', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%` : 'не измерено');
const times = (n: number): string => {
  const k = Math.round(n) % 100;
  return k % 10 >= 2 && k % 10 <= 4 && (k < 12 || k > 14) ? 'раза' : 'раз';
};
const num = (x: number): string => (Number.isFinite(x) ? x.toLocaleString('ru-RU', { maximumFractionDigits: x >= 100 ? 0 : 2 }) : 'не измерено');

export interface OnePagerSection { title: string; lines: string[] }

/** Report content — the same for Markdown and HTML. Order: caveats → the main point → where things get stuck → money → decision. */
export function onePagerSections(i: OnePagerInput): OnePagerSection[] {
  const S: OnePagerSection[] = [];
  const caveats: string[] = [];
  if (i.pricesNote !== null) caveats.push(i.pricesNote);
  if (!i.unitKnown) caveats.push('Единица времени не задана: время — в единицах модели (часы/минуты задаются в «Цели и цены»).');
  // the caveats of the decision card also go BEFORE the numbers, not only the verdict
  for (const n of i.decision?.notes ?? []) caveats.push(n);
  if (i.assumptions.length > 0) {
    // assumptions about money (rates, prices, payroll) go first, otherwise the limit cut them off
    const sorted = [...i.assumptions].sort((a, b) => Number(MONEY_HINT.test(b.text)) - Number(MONEY_HINT.test(a.text)));
    const shown = sorted.slice(0, 6).map((a) => a.text);
    caveats.push(`Допущений в модели: ${i.assumptions.length}: ${shown.join('; ')}${i.assumptions.length > shown.length ? `; и ещё ${i.assumptions.length - shown.length}` : ''}.`);
  }
  caveats.push(...anonymizeCaveats(i));
  if (caveats.length > 0) S.push({ title: '⚠ Что в цифрах условно', lines: caveats });

  S.push({
    title: 'Главное',
    lines: i.headline.length > 0 ? i.headline.map((l) => `${l.label}: ${l.value}${l.note !== undefined ? ` (${l.note})` : ''}`) : ['Прогона нет — цифр нет.'],
  });

  const stuck: string[] = [];
  for (const a of i.approvals) {
    const who = i.anonymize ? aliasOf(i.people, a.by) ?? a.byLabel : a.byLabel;
    stuck.push(`Согласование после «${a.label}» (согласует ${who}): ждут ${num(a.waitMean)}, это ${pct(a.leadShare)} времени в системе; загрузка согласующего ${pct(a.approverUtil)}.`);
  }
  for (const m of i.meetings) {
    stuck.push(`Планёрка после «${m.label}» (раз в ${num(m.period)}): ждут решения ${num(m.waitMean)}, это ${pct(m.leadShare)} времени в системе; решений на планёрке ${num(m.perMeeting)}.`);
  }
  for (const r of i.rules) {
    stuck.push(`Контур «${r.id}»: включался ${num(r.fired)} ${times(r.fired)}, ${pct(r.activeShare)} времени${r.addedTime !== undefined ? `, добавил ${num(r.addedTime)} человеко-времени` : ''}.`);
  }
  if (stuck.length > 0) S.push({ title: 'Где застревает решение', lines: stuck });

  if (i.money === null && i.moneyHidden === true) {
    S.push({ title: 'Деньги за окно прогона', lines: ['Свои цены не заданы — сумм в отчёте нет: учебные цены тренажёра — не деньги этого бизнеса.', ...(i.losses !== undefined ? [i.losses] : [])] });
  }
  if (i.money !== null) {
    const cur = i.money.currency ?? '$';
    const m$ = (x: number): string => moneyIn(x, cur);
    S.push({
      title: 'Деньги за окно прогона',
      lines: [
        `Выручка ${m$(i.money.revenue)}, затраты ${m$(i.money.totalCost)} (из них ФОТ ${m$(i.money.payroll)}), прибыль ${m$(i.money.profit)}.`,
        ...(i.losses !== undefined ? [i.losses] : []),
        ...(i.moneyTrust ?? []), // U3-П1
      ],
    });
  }

  S.push({
    title: 'Решение',
    lines: i.decision === null
      ? ['Карточка решения не собрана — рекомендации нет (собери её во вкладке «Решение»).']
      : [
        i.decision.recommended !== null ? `Рекомендация: ${i.decision.recommended}.` : 'Рекомендации нет.',
        i.decision.verdict,
        ...(i.decision.payback !== null ? [`Окупаемость: ${i.decision.payback}.`] : []),
      ],
  });
  // robustness of the conclusion — after the decision (what it rests on and what to measure to confirm it)
  if (i.robustness !== undefined) {
    S.push({ title: 'На чём держится вывод', lines: i.singleAssumption !== undefined ? [...i.robustness.holds.slice(0, 1), i.singleAssumption, ...i.robustness.holds.slice(1)] : [...i.robustness.holds] }); // the single-assumption line goes second — the first line (the heading of the flip) keeps its place
    S.push({ title: 'Что измерить дальше', lines: i.robustness.measure.length > 0 ? [...i.robustness.measure] : ['Измерять первым нечего: допущений, двигающих итог, не найдено.'] });
  }
  // sections computed outside (the "Report" panel: departments, motivation, marks) — at the end; absent — omitted
  if (i.extra !== undefined) S.push(...i.extra);
  return S;
}

const footer = (i: OnePagerInput): string =>
  `Прогон: сид ${i.run.seed}, повторов ${i.run.replications}, прогрев ${i.run.warmup}, горизонт ${i.run.horizon}. Числа — из имитации, не прогноз.`
  + (i.provenance !== undefined ? ` Движок ${i.provenance.engine}, контракт ${i.provenance.contract}, хэш модели ${i.provenance.modelHash}.` : '');

/** "*", "_", "[", "]", "`", "\\" in step names must not break the markup or create links. */
export const mdEsc = (t: string): string => t.replace(/[\\`*_[\]]/g, (c) => `\\${c}`);

export function onePagerMarkdown(i: OnePagerInput): string {
  const A = i.anonymize ? anonymizer(i.people, i.steps) : (t: string): string => t;
  const L: string[] = [`# ${mdEsc(i.title)}`, '', `_${i.date}_`, ''];
  for (const s of onePagerSections(i)) {
    L.push(`## ${s.title}`, '');
    for (const l of s.lines) L.push(`- ${mdEsc(A(l))}`);
    L.push('');
  }
  L.push(`_${footer(i)}_`);
  return L.join('\n');
}

const esc = (t: string): string => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** A self-contained page: no external scripts or fonts, printable on A4. */
export function onePagerHtml(i: OnePagerInput): string {
  const A = i.anonymize ? anonymizer(i.people, i.steps) : (t: string): string => t;
  const body = onePagerSections(i).map((s) => `<section${s.title.startsWith('⚠') ? ' class="warn"' : ''}><h2>${esc(s.title)}</h2><ul>${s.lines.map((l) => `<li>${esc(A(l))}</li>`).join('')}</ul></section>`).join('');
  return `<!doctype html><html lang="ru"><head><meta charset="utf-8"><title>${esc(i.title)}</title>
<style>
@page { size: A4; margin: 14mm; }
body { font: 11pt/1.4 system-ui, sans-serif; color: #1b1b1b; background: #fff; max-width: 180mm; margin: 0 auto; padding: 8mm 0; }
h1 { font-size: 16pt; margin: 0 0 2mm; } h2 { font-size: 12pt; margin: 4mm 0 1mm; }
.date, .foot { color: #666; font-size: 9pt; } ul { margin: 0; padding-left: 5mm; } li { margin: 0.6mm 0; }
section.warn { border-left: 3px solid #c77800; padding-left: 3mm; background: #fff8ec; }
</style></head><body><h1>${esc(i.title)}</h1><div class="date">${esc(i.date)}</div>${body}<p class="foot">${esc(footer(i))}</p></body></html>`;
}
