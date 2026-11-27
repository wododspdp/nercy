/**
 * Е5 — отчёт на одну страницу для заказчика (модуль 5 промта: «клиент видит только результат», «без имён»).
 *
 * Собирается из УЖЕ посчитанного (числа — только из прогона и карточки решения, LLM не считает): главное словами
 * бизнеса, где застревает (согласования, планёрки, контуры), деньги за окно, решение и окупаемость, и — до чисел —
 * что в них условно (учебные цены, допущения). Выход: Markdown и самодостаточная HTML-страница с печатью на A4
 * (в браузере «Печать → Сохранить как PDF»).
 *
 * Без имён по умолчанию: имена людей пула заменяются на «Сотрудник 1…N» во всём тексте отчёта (шаги — не люди,
 * их названия остаются).
 */
import type { HeadlineLine } from './system-headline.js';
import type { ApprovalSummary } from './approval.js';
import type { MeetingSummary } from './meeting.js';
import type { Assumption } from './assumptions.js';
import { moneyIn } from './economics.js';
import type { SandboxNet } from './sandbox.js';

export interface OnePagerInput {
  title: string;
  /** дата отчёта словами (передаётся снаружи — функция чистая) */
  date: string;
  run: { seed: number; replications: number; warmup: number; horizon: number };
  headline: readonly HeadlineLine[];
  unitKnown: boolean;
  money: { revenue: number; totalCost: number; payroll: number; profit: number; /** валюта таблицы цен (нет — «$») */ currency?: string } | null;
  /** прогон есть, но своих цен нет — сумм в отчёте нет (сказано словами в разделе денег) */
  moneyHidden?: boolean;
  /** Б-2: строка потерь — та же, что на экране денег (`lossesText`); нет — потери не показываются */
  losses?: string;
  pricesNote: string | null;
  approvals: readonly ApprovalSummary[];
  meetings: readonly MeetingSummary[];
  rules: ReadonlyArray<{ id: string; fired: number; activeShare: number; addedTime?: number }>;
  decision: { recommended: string | null; verdict: string; payback: string | null; notes?: readonly string[] } | null;
  /** названия шагов — чтобы не затирать шаг, названный как человек, и предупредить об имени в названии шага */
  steps?: ReadonlyArray<{ id: string; label?: string }>;
  assumptions: readonly Assumption[];
  /** люди пула — для обезличивания */
  people: ReadonlyArray<{ id: string; label?: string }>;
  anonymize: boolean;
  /** W4b (М2): названия, которые обезличивание не трогает (отделы/роли, правила, узлы — `anonKeep`); нет — как было */
  keep?: readonly string[];
  /**
   * П3/П9: «на чём держится вывод» и «что измерить дальше» — строки готовы (`robustnessLines`); нет — разделов нет
   * (панель «Отчёт» не меняется, выход бит-в-бит).
   */
  robustness?: { holds: readonly string[]; measure: readonly string[] };
  /** П9: воспроизводимость — версия движка, контракта и хэш модели в подвале; нет — подвал прежний. */
  provenance?: { engine: string; contract: string; modelHash: string };
  /**
   * U3-П1 (критерий 3): строки «деньги с интервалом и источником цен» (`moneyTrustLines`) — в конце раздела денег;
   * нет — раздел прежний (панель «Отчёт» бит-в-бит)
   */
  moneyTrust?: readonly string[];
  /** U3-П1: «держится на одном допущении» — первая строка раздела «На чём держится вывод»; нет — как было */
  singleAssumption?: string;
  /** Б-20/Б-205: готовые разделы в конце отчёта (панель «Отчёт»: отделы, мотивация ролей, «Откуда числа»); нет — как было */
  extra?: readonly OnePagerSection[];
}

/** Псевдоним человека по id: «Сотрудник N» по порядку в пуле. */
export function aliasOf(people: OnePagerInput['people'], id: string): string | null {
  const i = people.findIndex((p) => p.id === id);
  return i < 0 ? null : `Сотрудник ${i + 1}`;
}

/**
 * Замена ПОЛНЫХ имён людей на «Сотрудник N» — только в полях, где имя может стоять (согласующий, допущения,
 * рекомендация, строки итога). Ревью Е5 (H1/H2): замена по всему тексту и по id ломала отчёт — id людей и правил
 * одного вида (`R1`), «R1» съедало часть «R10», а человек «Менеджер» затирал одноимённый шаг. Поэтому: id НИКОГДА
 * не заменяются; имя, совпадающее с названием шага, не трогается (об этом — оговорка); длинные имена раньше коротких.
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
   * W4b (М2) + ревью слияния W4 24.11 (HIGH): совпало имя человека с названием отдела/роли/узла — человек побеждает:
   * название обезличивается вместе с именем (безопасный дефолт: «Анна» в «Отдел «Анна»» — то же имя), а в отчёте —
   * честная оговорка, что название скрыто (`anonymizeCaveats`). Защита названий от замены (была в W4b) убрана: она
   * оставляла имя везде, где речь о человеке, и раскрывала связь «Сотрудник 4 (отдел «Анна»)».
   */
  return (text: string): string => {
    let out = text;
    for (const [from, to] of pairs) out = out.split(from).join(to);
    return out;
  };
}

/** Отделы/роли (id и названия), правила, узлы (fork/join/дорога): их id не обезличиваются как id людей; название, совпавшее с именем, — обезличивается (оговорка). */
export function anonKeep(net: SandboxNet): string[] {
  return [...(net.departments ?? []).flatMap((d) => [d.id, d.title ?? d.id]), ...(net.rules ?? []).map((r) => r.id),
    ...[...(net.forks ?? []), ...(net.joins ?? []), ...(net.transits ?? [])].flatMap((x) => [x.id, x.label?.trim() ?? x.id])];
}

/** Обезличивание всего документа по сети — один путь для `ops report`/`ops explain --anonymize` и панели «Отчёт»
 *  (ревью слияния W1 24.11: панель меняла только подписи, id людей оставались). */
export function netAnonymizer(net: SandboxNet): <T>(x: T) => T {
  const people = (net.resources ?? []).map((r) => ({ id: r.id, ...(r.label !== undefined ? { label: r.label } : {}) }));
  const steps = net.stations.map((s) => ({ id: s.id, ...(s.label !== undefined ? { label: s.label } : {}) }));
  // ревью слияния 23.11: id людей заменяются всегда (и технические) — id правил и прочих узлов не трогать, даже если совпали
  return anonymizeDeep(people, steps, anonKeep(net));
}

/**
 * Ревью ветки П10/Б-175 (MEDIUM): обезличивание ВСЕГО конверта (`warnings[]`, `errors[]`, `result`, `meta` — каждая
 * строка), а не отдельных разделов: тексты линтера и прогона (L026 «у человека «…» не указан отдел», L040…) несут
 * подпись человека. Имена — как `anonymizer`; плюс id КАЖДОГО человека (ревью слияния 23.11: и с подписью, и
 * технический — текст линтера мог нести id вместо подписи), если он не совпадает с шагом или `keep` (правила, узлы,
 * отделы), — только целым словом (`R1` не съедает `R10`). Ключи объектов не трогаются (их обезличивает вызывающий,
 * как `person.<id>` у меток). Числа, NaN и null — как были.
 */
export function anonymizeDeep(people: OnePagerInput['people'], steps: OnePagerInput['steps'] = [], keep: readonly string[] = []): <T>(x: T) => T {
  const A = anonymizer(people, steps);
  const busy = new Set([...(steps ?? []).flatMap((s) => [s.id, s.label?.trim() ?? s.id]), ...keep]);
  const esc = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const ids: Array<[RegExp, string]> = [];
  people.forEach((p, i) => {
    // ревью слияния 23.11 (MEDIUM): id заменяется ВСЕГДА — и при подписи (тексты L030/L031 несли id подписанного
    // человека), и технический (`r0`): целым словом он «R10» не съест; не трогаются только id, совпадающие с шагом/`keep`
    if (busy.has(p.id) || p.id.trim() === '') return;
    ids.push([new RegExp(`(?<![\\p{L}\\p{N}_])${esc(p.id)}(?![\\p{L}\\p{N}_])`, 'gu'), `Сотрудник ${i + 1}`]);
  });
  ids.sort((a, b) => b[0].source.length - a[0].source.length);
  const text = (t: string): string => ids.reduce((s, [re, to]) => s.replace(re, to), A(t));
  const walk = (x: unknown): unknown => (typeof x === 'string' ? text(x) : Array.isArray(x) ? x.map(walk)
    : x !== null && typeof x === 'object' ? Object.fromEntries(Object.entries(x).map(([k, v]) => [k, walk(v)])) : x);
  return <T>(x: T): T => walk(x) as T;
}

/** Ревью Е5 (M1): где обезличивание не работает — сказать словами. */
function anonymizeCaveats(i: OnePagerInput): string[] {
  if (!i.anonymize) return [];
  const out = ['Без имён: заменены имена людей пула; названия шагов и падежные формы имён не обезличиваются — проверь текст перед отправкой.'];
  for (const p of i.people) {
    const label = p.label?.trim();
    if (label === undefined || label === '') continue;
    const hit = (i.steps ?? []).filter((s) => (s.label ?? '').includes(label));
    if (hit.length > 0) out.push(`Имя «${label}» есть в названии шага ${hit.map((s) => `«${s.label}»`).join(', ')} — шаг не переименован.`);
  }
  // W4b (М2) + ревью слияния W4: название отдела/роли или узла, совпавшее с подписью человека (целиком или частью), —
  // обезличено вместе с именем; оговорка печатается через тот же обезличиватель (имя в ней не остаётся)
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

/** Содержание отчёта — одно для Markdown и HTML. Порядок: условности → главное → где застревает → деньги → решение. */
export function onePagerSections(i: OnePagerInput): OnePagerSection[] {
  const S: OnePagerSection[] = [];
  const caveats: string[] = [];
  if (i.pricesNote !== null) caveats.push(i.pricesNote);
  if (!i.unitKnown) caveats.push('Единица времени не задана: время — в единицах модели (часы/минуты задаются в «Цели и цены»).');
  // ревью Е5 (M2): оговорки карточки решения — тоже ДО чисел, а не только вердикт
  for (const n of i.decision?.notes ?? []) caveats.push(n);
  if (i.assumptions.length > 0) {
    // ревью Е5 (M3): допущения про деньги (ставки, цены, ФОТ) — первыми, иначе их срезал лимит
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
  // П3/П9: устойчивость вывода — после решения (на чём оно держится и что мерить, чтобы его подтвердить)
  if (i.robustness !== undefined) {
    S.push({ title: 'На чём держится вывод', lines: i.singleAssumption !== undefined ? [...i.robustness.holds.slice(0, 1), i.singleAssumption, ...i.robustness.holds.slice(1)] : [...i.robustness.holds] }); // U3-П1: второй строкой — первая (заголовок переворота) прежняя
    S.push({ title: 'Что измерить дальше', lines: i.robustness.measure.length > 0 ? [...i.robustness.measure] : ['Измерять первым нечего: допущений, двигающих итог, не найдено.'] });
  }
  // Б-20/Б-205: разделы, посчитанные снаружи (панель «Отчёт»: отделы, мотивация, метки) — в конце; нет — как было
  if (i.extra !== undefined) S.push(...i.extra);
  return S;
}

const footer = (i: OnePagerInput): string =>
  `Прогон: сид ${i.run.seed}, повторов ${i.run.replications}, прогрев ${i.run.warmup}, горизонт ${i.run.horizon}. Числа — из имитации, не прогноз.`
  + (i.provenance !== undefined ? ` Движок ${i.provenance.engine}, контракт ${i.provenance.contract}, хэш модели ${i.provenance.modelHash}.` : '');

/** Ревью Е5 (L1): «*», «_», «[», «]», «`», «\\» в названиях шагов не ломают разметку и не делают ссылок. */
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

/** Самодостаточная страница: без внешних скриптов и шрифтов, печать на A4. */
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
