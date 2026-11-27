/**
 * Б1 (фокус 07.11): ОДНО место, где сказано, откуда взялось число сети.
 *
 * Раньше ответ собирался из трёх систем, не знавших друг о друге: метка числа (`net.params`: замер / условно /
 * интервью / не задано, вилка, текст источника), происхождение из журнала (`net.provenance`: оценка с интервалом)
 * и паспорта переменных (вид источника, дата, уверенность). Здесь первые две сводятся в одну запись, а формат
 * источника и правило уверенности — те же, что у переменных (`SourceTag`, `confidenceOf`).
 *
 * Читатели (анализ «Идти МЕРЯТЬ», карточка, отчёт) спрашивают `originOf`, а не лезут в хранилища сами.
 */
import type { SandboxNet, StationProvenance } from './sandbox.js';
import { sourceRoute } from './sandbox.js';
import { edgePathOf, extraParamOf, lateParamOf, markStale, markedNumber, paramValue, setMark, type ParamMark, type ParamTag } from './param-marks.js';
import type { Confidence, SourceTag } from './vars/types.js';
import { confidenceOf } from './vars/values.js';

/** Числа сети, у которых есть происхождение: λ и cv входа, время, разброс и люди шага. */
export type OriginPath = string;

/** Оценка из журнала, которая ОТНОСИТСЯ к числу в сети (число не правили руками после импорта). */
export interface JournalEstimate {
  value: number;
  ci: { lo: number; hi: number };
  n: number;
  /** SE = (hi − lo)/4: интервал строится как θ̂ ± 2·SE (z=2 во всём проекте, `stats.confidenceInterval`); NaN — вырожден */
  se: number;
}

export interface NumberOrigin {
  path: OriginPath;
  /** число в сети; undefined — пути нет (шаг удалён) */
  value: number | undefined;
  /** метка; без метки, но с годной оценкой журнала — «замер» (журнал и есть замер) */
  tag: ParamTag | undefined;
  /** источники в формате паспорта переменных; журнал добавляется сам */
  sources: SourceTag[];
  /** старый свободный текст источника метки (до Б1) — показывается, но в уверенность не идёт: вид неизвестен */
  note?: string;
  lo?: number;
  hi?: number;
  /** оценка журнала, если она относится к этому числу */
  journal?: JournalEstimate;
  /** почему журнала нет / он не относится (для подписей «Идти МЕРЯТЬ») */
  journalNote?: string;
  decided?: true;
  /** метка «из журнала» относится к прежнему числу (его поправили) */
  staleNote?: string;
  /** черновик → подтверждено → решено: то же правило, что у переменных */
  confidence: Confidence;
}

/**
 * Число в сети то же, что оценка журнала (правка руками рвёт связь с интервалом). ОДНО правило на весь проект
 * (Б1 шаг 2: копия в `uncertainty.ts` убрана). `netFromEstimates` кладёт в сеть `sig4(value)`, а в журнал —
 * сырую оценку, точного равенства не бывает: 1e-3 покрывает округление (≤ 5e-4) и ловит осмысленную правку;
 * ниже 1e-6 cv неотличим от нуля (порог `cleanCv`).
 */
export function sameJournalNumber(inNet: number, inEstimate: number): boolean {
  const d = Math.max(Math.abs(inNet), Math.abs(inEstimate));
  return d < 1e-6 || Math.abs(inNet - inEstimate) / d <= 1e-3;
}
const sameNumber = sameJournalNumber;

/**
 * Б1 шаг 2: метка числа, какой её видят ВСЕ экраны (карточка, отчёт, торнадо, калибровка, редактор). Поправленный
 * после замера «замер» — уже «условно». Без метки — undefined (журнал без метки сюда не добавляется: «не помечено»
 * в редакторе остаётся «не помечено»).
 */
export function tagOf(net: SandboxNet, path: OriginPath): ParamTag | undefined {
  return net.params?.[path] === undefined ? undefined : originOf(net, path).tag;
}

function seOf(ci: { lo: number; hi: number }): number {
  const half = (ci.hi - ci.lo) / 2;
  // ревью b873162: интервал нулевой ширины — вырожден (как `usableCi` в uncertainty.ts), а не «измерено идеально»
  return Number.isFinite(half) && half > 0 ? half / 2 : NaN;
}

type Est = { value: number; ci: { lo: number; hi: number }; n: number } | undefined;

function fieldOf(path: OriginPath): { owner: string; field: string } | null {
  // Б2: доли перехода «S1.to.S2» и сдвиг клиента (пункт 1) сюда не доходят — `journalOf` и `valueAt` отвечают за них раньше
  const m = /^(.+)\.(lambda|cv|serviceMean|serviceCv|servers)$/.exec(path);
  return m === null ? null : { owner: m[1]!, field: m[2]! };
}

/**
 * Оценка журнала для числа. λ и cv входа — у ВХОДНОГО шага (так их пишет импорт; ревью Ф51-Б3 L-5: «первая
 * станция с λ» — чужой узел). Люди журналом не меряются (одновременность — оценка снизу), это не замер.
 */
export function journalOf(net: SandboxNet, path: OriginPath, value: number | undefined): { est?: JournalEstimate; note?: string } {
  /*
   * Б2: долю перехода журнал не оценивает с интервалом. Импорт журнала (`applyLogToNet`) ставит доли рёбер в сеть,
   * но ни n, ни интервала, ни метки не пишет (в `net.provenance` долей нет) — назвать её «замер · журнал» нечем.
   */
  if (edgePathOf(path) !== null) return { note: 'долю перехода журнал не оценивает (импорт ставит доли без числа заявок и интервала): назови источник руками' };
  // пункт 1: сдвиг/растяжку клиента у прихода по записи журнал не оценивает — их подгоняет калибровка по опозданию к плану
  if (lateParamOf(path) !== null) return { note: 'сдвиг клиента (приход по записи) журнал не оценивает: его дают замер опоздания к плану и калибровка (цели lag.*) — назови источник руками' };
  const prov = net.provenance;
  if (prov === undefined) return { note: 'у сети нет журнала' };
  const f = fieldOf(path);
  if (f === null) return { note: 'это число журнал не оценивает' };
  const byId = (id: string): StationProvenance | undefined => prov.stations.find((s) => s.id === id);
  let raw: Est;
  let where: string;
  if (f.owner === 'source') {
    const entry = sourceRoute(net);
    const st = byId(entry);
    if (st === undefined) return { note: `входной шаг ${entry} в журнале не встречался: число ДОПУЩЕНО, а не измерено` };
    raw = f.field === 'lambda' ? st.lambda : f.field === 'cv' ? st.arrivalCv : undefined;
    where = `входной шаг ${entry}`;
  } else {
    const st = byId(f.owner);
    if (st === undefined) return { note: `шаг ${f.owner} в журнале не встречался: число ДОПУЩЕНО, а не измерено` };
    if (f.field === 'servers') return { note: 'людей журнал не меряет (одновременность — оценка снизу): число назначается' };
    raw = f.field === 'serviceMean' ? st.serviceMean : f.field === 'serviceCv' ? st.serviceCv : undefined;
    where = `шаг ${f.owner}`;
  }
  if (raw === undefined) return { note: `${where}: журнал это число не оценил` };
  // ревью Ф41 (uncertainty.ts): число поправили руками — интервал замера к нему больше не относится
  if (value === undefined || !sameNumber(value, raw.value)) {
    return { note: `число правлено после импорта (в сети ${value ?? '—'}, в журнале ${raw.value}): интервал журнала к нему не относится` };
  }
  return { est: { value: raw.value, ci: { lo: raw.ci.lo, hi: raw.ci.hi }, n: raw.n, se: seOf(raw.ci) } };
}

function valueAt(net: SandboxNet, path: OriginPath): number | undefined {
  // Б2: доля ребра — то же чтение, что у меток (ребра нет или их в ту цель несколько — undefined)
  if (edgePathOf(path) !== null) return paramValue(net, path);
  // пункт 1: сдвиг клиента — то же чтение, что у меток (нет поля — 0 / 1; нет прихода по записи — undefined)
  if (lateParamOf(path) !== null) return paramValue(net, path);
  // Б-17/Б-95/Б-141 (U1 П3): дорога, поток класса, числа агента, скорость в пуле — то же чтение, что у меток
  if (extraParamOf(path) !== null) return paramValue(net, path);
  const f = fieldOf(path);
  if (f === null) return undefined;
  if (f.owner === 'source') return f.field === 'lambda' || f.field === 'cv' ? (net.source as unknown as Record<string, number>)[f.field] : undefined;
  const st = net.stations.find((s) => s.id === f.owner);
  return st === undefined ? undefined : (st as unknown as Record<string, number>)[f.field];
}

/**
 * Б1 шаг 2: импорт журнала пишет метку «замер · журнал» у каждого числа, которое журнал оценил и к которому оценка
 * относится — в редакторе оно видно как замер, а не «не помечено». Чужую метку не трогает; число замера (`at`)
 * ставит `setMark`.
 */
export function markJournalNumbers(net: SandboxNet): SandboxNet {
  const paths = ['source.lambda', 'source.cv', ...net.stations.flatMap((s) => [`${s.id}.serviceMean`, `${s.id}.serviceCv`])];
  let out = net;
  for (const p of paths) {
    if (out.params?.[p] !== undefined) continue;
    const j = journalOf(out, p, valueAt(out, p));
    if (j.est === undefined) continue;
    const weak = weakJournal(p, j.est);
    out = setMark(out, p, weak === null
      ? { tag: 'measured', sources: [{ kind: 'log', note: `журнал: n=${j.est.n}` }] }
      : { tag: 'assumed', source: weak });
  }
  return out;
}

/** меньше визитов — разброс (cv) по выборке неустойчив: метка «условно», а не «замер» (ревью П2; тот же порог у discover) */
export const CV_MIN_N = 100;

/**
 * Ревью 28b58b8 (MED): оценка журнала, на которой «замер · подтверждено» — неправда: вырожденный интервал (n=3
 * одинаковых), интервал через ноль (время/поток может быть отрицательным), разброс по малой выборке. null — годна.
 */
function weakJournal(path: OriginPath, e: JournalEstimate): string | null {
  if (!Number.isFinite(e.se)) return `журнал: интервал вырожден (n=${e.n}) — точность неизвестна`;
  if (/\.(cv|serviceCv)$/.test(path)) {
    return e.n < CV_MIN_N ? `журнал: разброс по ${e.n} записям — неустойчив (нужно от ${CV_MIN_N})` : null;
  }
  return e.ci.lo > 0 ? null : `журнал: интервал захватывает ноль (n=${e.n}) — выборка мала`;
}

/** Откуда это число. Одна функция на все экраны. */
export function originOf(net: SandboxNet, path: OriginPath): NumberOrigin {
  const value = valueAt(net, path);
  const mark: ParamMark | undefined = net.params?.[path];
  const j = journalOf(net, path, value);
  /*
   * ревью b873162: метка «из журнала» записана при числе `at`; число с тех пор поправили — журнал о НОВОМ числе
   * ничего не говорит (как и `net.provenance` при правке руками). Источники «журнал» снимаются, «замер» → «условно».
   */
  const stale = markStale(net, path, mark);
  const hadLog = (mark?.sources ?? []).some((s) => s.kind === 'log');
  // ревью a5061b5: «решено» — о прежнем числе; к поправленному оно не относится (как у dropGaps)
  const decided = mark?.decided === true && !stale;
  // ревью 0a9bb7b: у поправленного числа уходят ВСЕ источники — и ручные (о прежнем числе), не только журнал
  const sources: SourceTag[] = stale ? [] : (mark?.sources ?? []);
  // ревью 28b58b8: метка «условно» / «не задано» — человек или импорт уже сказали «не на замере» (слабый журнал);
  // журнал не дописывается сам и не поднимает уверенность до «подтверждено»
  const notMeasured = mark?.tag === 'assumed' || mark?.tag === 'gap';
  if (j.est !== undefined && !notMeasured && !sources.some((s) => s.kind === 'log')) sources.push({ kind: 'log', note: `журнал: n=${j.est.n}` });
  // «из интервью» остаётся интервью (ревью a5061b5) — но без источников и потому «черновик»
  const marked: ParamTag | undefined = stale && mark?.tag === 'measured' ? 'assumed' : mark?.tag;
  const was = hadLog ? 'журнала' : mark?.tag === 'measured' ? 'замера' : 'источника';
  const says = hadLog ? 'журнал о нём не говорит' : mark?.tag === 'measured' ? 'замер о нём не говорит' : 'источники о нём не говорят';
  const tag: ParamTag | undefined = marked ?? (j.est !== undefined ? 'measured' : undefined);
  return {
    path,
    value,
    tag,
    sources,
    // ревью a5061b5: текст «журнал: N визитов» у поправленного числа — о прежнем числе, не показываем
    ...(mark?.source !== undefined && !(stale && hadLog) ? { note: mark.source } : {}),
    ...(mark?.lo !== undefined ? { lo: mark.lo } : {}),
    ...(mark?.hi !== undefined ? { hi: mark.hi } : {}),
    ...(j.est !== undefined ? { journal: j.est } : {}),
    ...(j.note !== undefined ? { journalNote: j.note } : {}),
    ...(decided ? { decided: true as const } : {}),
    // ДОП (б) аудита 41217ee: «было / стало» — в тех же единицах, что `at` (при профиле λ(t) — средняя профиля)
    ...(stale ? { staleNote: `число правлено после ${was} (было ${mark!.at}, стало ${markedNumber(net, path) ?? '—'}): ${says}` } : {}),
    // «не задано» — заглушка: подтверждённой она не бывает, сколько бы источников ни назвали
    confidence: tag === 'gap' ? 'draft' : confidenceOf(sources, decided),
  };
}
