/**
 * U2-П4: реестр прогнозов (track record) — `ops forecast record` пишет прогноз ДО факта в append-only файл рядом с
 * проектом клиента, `ops forecast check` сверяет с фактом окна и сводит историю попаданий.
 *
 * Запись реестра (новая, `v: 1` как раньше + поля реестра): `registeredAt` — настоящие часы в момент записи (не `--at`),
 * `seq` — номер в реестре, `prev` — хэш предыдущей строки, `hash` — sha256 канонической записи без `hash`. Цепочка
 * ловит правку и вставку задним числом; дописывание в хвост — штатно. Хвост, СТЁРТЫЙ целиком, цепочка не ловит (якоря
 * снаружи нет) — сверка печатает голову реестра (`seq`, `hash`), её стоит отдавать клиенту вместе с прогнозом.
 *
 * «Задним числом» — окно прогноза началось раньше регистрации (`--at` в прошлом): такая запись пишется (бэктест), но
 * помечена `retro` и в track record не идёт. Перерегистрация — вторая запись той же метрики с перекрывающимся окном
 * (любая модель) — отказ: прогноз на окно один, исправить его после факта нельзя.
 *
 * Попадание — факт окна внутри ПРЕДСКАЗАТЕЛЬНОГО интервала записи (`pred`, по умолчанию 80 %): квантили долей метрики
 * по окнам той же длины в прогоне модели (повторы × окна) — интервал включает и шум выборки окна, а не только
 * неопределённость среднего (t-ДИ `lo..hi` по повторам почти никогда не ловит факт одного окна). Калибровка — доля
 * попаданий против уровня интервала (80 % интервал должен ловить ~80 %; 95 % Уилсона доли), смещение — среднее
 * (факт − прогноз) с 95 % t-ДИ. Критерий финала: ≥ 10 прогнозов в счёте и попадание ≥ 70 %.
 */
import { createHash } from 'node:crypto';
import { confidenceIntervalT, quantile } from '@ops/analytic';

/** уровень предсказательного интервала по умолчанию */
export const PRED_LEVEL = 0.8;
/** минимум окон в прогоне модели для предсказательного интервала */
export const PRED_MIN_WINDOWS = 10;
/** окно прогноза может начаться не раньше регистрации минус эта поправка на часы (с) */
export const RETRO_GRACE_SEC = 60;
/** критерий финала (владелец): прогнозов в счёте и доля попаданий */
export const FINAL_MIN_N = 10;
export const FINAL_MIN_HIT = 0.7;
/** дефолтная метрика промаха сервисного бизнеса: ответ (ожидание + работа) позже 30 мин на шагах согласования (Б-511) */
export const DEFAULT_METRIC = 'response>30m@approval';
/**
 * Ревью u2p4 (блок 2): неинформативный интервал в финал не идёт. Ширина ≥ 0,5 доли — 80 % интервал покрывает половину
 * всей шкалы [0; 1]: он «попадает» почти при любом исходе и о модели не говорит ничего (для сравнения: у доли ~50 % при
 * 30 визитах в окне ширина 80 % интервала одного шума ≈ 0,23). Вырожденный [0; 0] или [1; 1] — метрика, у которой исход
 * известен заранее (порог дальше любого ожидания или ниже любого), — попадание тавтологично.
 */
export const PRED_MAX_WIDTH = 0.5;
/** меньше 5 визитов с известным исходом в окне — доля шагами ≥ 20 п.п., проверкой это не считается (не в счёт) */
export const MIN_WINDOW_VISITS = 5;
/**
 * объём окна несопоставим с моделью: визитов в журнале вне [медиана модели / 2; × 2] И дальше 3·√медиана от неё
 * (пуассоновский шум объёма ~√n, 3σ — не случайность). Такая запись — ПРОМАХ в счёте: модель не описала поток окна,
 * исключать её значило бы прятать ошибку модели.
 */
export const VOLUME_RATIO = 2;
export const VOLUME_Z = 3;

/**
 * Повторное ревью u2p4 (B1): критерий финала проверял КАЛИБРОВКУ (честный 80 % интервал любой ширины < 0,5 ловит ~80 %),
 * а не ТОЧНОСТЬ. К финалу добавлено «модель полезнее наивного прогноза»: средний interval score (Gneiting–Raftery 2007,
 * строго собственное правило для центрального интервала: ширина + штраф 2/α за выход факта) модели МЕНЬШЕ, чем у
 * наивной базы на тех же окнах. Наивная база — то, что сказал бы владелец без модели: «как раньше» — доля метрики в
 * журнале ДО окна (вся история с начала журнала, исход визита — по знанию на начало окна) с шумом выборки окна (80 %
 * Уилсон при ожидаемом числе визитов окна по истории). База есть, если история ≥ длины окна и в ней ≥ NAIVE_MIN_HIST
 * визитов. Окон с базой < FINAL_MIN_N — «не проверено», финал НЕ выполнен.
 */
export const NAIVE_MIN_HIST = 20;
/** z центрального интервала уровня level (0,8 → 1,2816) */
const zOf = (level: number): number => (Math.abs(level - 0.8) < 1e-9 ? 1.2815515655446004 : Math.abs(level - 0.9) < 1e-9 ? 1.6448536269514722 : Math.abs(level - 0.95) < 1e-9 ? 1.959963984540054 : 1.2815515655446004);
/** interval score центрального интервала уровня level (меньше — лучше) */
export function intervalScore(lo: number, hi: number, x: number, level: number): number {
  const a = 1 - level;
  return (hi - lo) + (2 / a) * Math.max(0, lo - x) + (2 / a) * Math.max(0, x - hi);
}
/** наивная база окна: доля истории p, n визитов истории, длина истории и окна (с) → интервал уровня level или причина */
export function naiveBase(p: number | null, histN: number, histSec: number, windowSec: number, level: number): { share: number; n: number; lo: number; hi: number } | string {
  if (!(histSec >= windowSec - 1e-9)) return `история журнала до окна короче окна`;
  if (p === null || histN < NAIVE_MIN_HIST) return `в истории до окна < ${NAIVE_MIN_HIST} визитов с известным исходом`;
  const n = Math.max(1, histN * windowSec / histSec);
  const w = wilsonCi(p * n, n, zOf(level));
  return { share: +p.toPrecision(4), n: +n.toPrecision(4), lo: +w.lo.toPrecision(4), hi: +w.hi.toPrecision(4) };
}

/** интервал информативен: не шире PRED_MAX_WIDTH и не вырожден в 0 или 1 */
export const informative = (p: { lo: number; hi: number }): boolean => p.hi - p.lo < PRED_MAX_WIDTH - 1e-12 && !(p.hi - p.lo < 1e-12 && (p.lo <= 1e-12 || p.hi >= 1 - 1e-12));
/** объём журнала несопоставим с медианой визитов окна в модели */
export const volumeMismatch = (counted: number, medianN: number): boolean =>
  medianN > 0 && (counted > medianN * VOLUME_RATIO || counted < medianN / VOLUME_RATIO) && Math.abs(counted - medianN) > VOLUME_Z * Math.sqrt(medianN);

export interface PredInterval { level: number; lo: number; hi: number; windows: number; windowLen: number; medianN: number }

/** предсказательный интервал уровня `level` по долям окон (≥ PRED_MIN_WINDOWS), иначе причина отказа строкой */
export function predInterval(shares: readonly number[], ns: readonly number[], level: number, windowLen: number): PredInterval | string {
  if (shares.length < PRED_MIN_WINDOWS) return `окон длины прогноза в прогоне ${shares.length} < ${PRED_MIN_WINDOWS} — удлините прогон (--horizon) или сократите срок (--horizon-days)`;
  const s = [...shares].sort((a, b) => a - b);
  const a = (1 - level) / 2;
  const r4 = (x: number) => +x.toPrecision(4);
  const sn = [...ns].sort((x, y) => x - y);
  return { level, lo: r4(quantile(s, a)), hi: r4(quantile(s, 1 - a)), windows: s.length, windowLen: +windowLen.toPrecision(6), medianN: quantile(sn, 0.5) };
}

/* ── цепочка реестра ─────────────────────────────────────────────────────────────── */

const sha = (s: string): string => createHash('sha256').update(s, 'utf8').digest('hex');

/** хэш записи: sha256 JSON записи без поля `hash` (порядок ключей — как записан) */
export function recordHash(rec: Record<string, unknown>): string {
  const { hash: _h, ...body } = rec;
  return sha(JSON.stringify(body));
}

/** хэш строки реестра как звена: у записи с `hash` — он, у старой (без хэша) — sha256 самой строки */
export const lineHash = (line: string, rec: Record<string, unknown>): string => (typeof rec.hash === 'string' ? rec.hash : sha(line));

export interface ChainHead { seq: number; hash: string }

/**
 * Проверка цепочки по строкам (пустые пропущены): у записи с `hash` — хэш сходится, `prev` = звено предыдущей строки,
 * `seq` = номер строки (с 1). Старые записи без хэша — как есть (их защищает следующая хэшированная). Ошибка — строкой.
 */
export function verifyChain(lines: readonly string[], recs: ReadonlyArray<Record<string, unknown>>): { ok: true; head: ChainHead | null } | { ok: false; line: number; why: string } {
  let prev: string | null = null;
  let head: ChainHead | null = null;
  for (let i = 0; i < recs.length; i++) {
    const r = recs[i]!;
    if (typeof r.hash === 'string') {
      if (recordHash(r) !== r.hash) return { ok: false, line: i + 1, why: 'хэш записи не сходится — запись правлена после регистрации' };
      if (r.prev !== prev) return { ok: false, line: i + 1, why: 'звено не сходится с предыдущей строкой — строка вставлена, удалена или переставлена' };
      if (r.seq !== i + 1) return { ok: false, line: i + 1, why: `номер в реестре ${String(r.seq)} ≠ ${i + 1}` };
      head = { seq: i + 1, hash: r.hash };
    }
    prev = lineHash(lines[i]!, r);
  }
  return { ok: true, head };
}

/* ── перерегистрация ─────────────────────────────────────────────────────────────── */

/**
 * Ревью u2p4 (блок 1): повтор — по РАЗОБРАННОЙ сути, а не по строке метрики. Строго: одно окно — один прогноз на
 * популяцию визитов. Конфликт — окна перекрываются И наборы шагов (нормализованные id/«шаг: согласование» из `steps`)
 * пересекаются — независимо от measure и порога. Обоснование: track record считает прогнозы независимыми испытаниями;
 * два прогноза по общим визитам в общем времени — это одна ставка, записанная дважды (синоним порога `30m`/`0.5h`,
 * соседний порог, `wait` рядом с `response`, `--step a` рядом с `a,b`): так раздувается n и выбирается удобный
 * вариант после факта. Другая метрика на те же визиты — отдельный реестр (отдельный track record).
 * Записи задним числом (`retro`) и старые без хэша в счёт не идут — ни блокируют, ни блокируются.
 */
interface WinRec { id: string; metric: string; recordedAt: string; horizonDays: number; steps?: string[]; journalSteps?: string[]; retro?: boolean; hash?: string }
const win = (f: WinRec): { from: number; to: number } => { const from = Date.parse(f.recordedAt) / 1000; return { from, to: from + f.horizonDays * 86400 }; };
const normStep = (x: string): string => x.trim().toLowerCase().replace(/ё/g, 'е');
/**
 * Повторное ревью u2p4 (Б1, Б2): ключ повтора — ПОПУЛЯЦИЯ ЖУРНАЛА, которую реально сверяет `check`, а не id шагов:
 *  — метрика согласований (пресет старшего или шаблон `@approval`) без `journalSteps` сверяется по ВСЕМ запросам
 *    согласования (журнал бота — `approvalRequests`, общий журнал — этапы «<шаг>: согласование»), с `--step` или без —
 *    постоянный ключ APPROVAL_POP; он пересекается с любым шагом согласования по имени;
 *  — шаблон со своими шагами сверяется по этапам журнала с id ИЛИ подписью шага (`journalSteps`) — ключ = нормализованное
 *    объединение `journalSteps ∪ steps` (копия модели с новым id и той же подписью — та же популяция).
 * Детектор метрики согласований повторяет разбор `parseForecastMetric` (замок на совпадение — в тесте), без импорта
 * (ops-forecast импортирует этот модуль).
 */
export const APPROVAL_POP = '@approval';
const APPROVAL_PRESETS = new Set(['senior-unanswered-30m', 'senior-response-30m']);
export const isApprovalMetric = (metric: string): boolean => APPROVAL_PRESETS.has(metric) || /^(wait|response)>[^@]*@approval$/.test(metric);
/** имя этапа журнала — шаг согласования («<шаг>: согласование» модели или скрытый id с разделителем) */
const isApprovalName = (x: string): boolean => APPROVAL_POP === x || x.endsWith(': согласование') || x.includes('~согласование~'); // MARK из logic/approval.ts

/** популяция журнала, по которой check сверяет запись */
export function journalPopulation(f: Pick<WinRec, 'metric' | 'steps' | 'journalSteps'>): Set<string> {
  if (isApprovalMetric(f.metric) && f.journalSteps === undefined) return new Set([APPROVAL_POP]);
  return new Set([...(f.journalSteps ?? []), ...(f.steps ?? [])].map(normStep));
}
const popsMeet = (a: Set<string>, b: Set<string>): boolean => {
  for (const x of a) if (b.has(x)) return true;
  if (a.has(APPROVAL_POP)) for (const x of b) if (isApprovalName(x)) return true;
  if (b.has(APPROVAL_POP)) for (const x of a) if (isApprovalName(x)) return true;
  return false;
};

/** уже зарегистрированный (с хэшем, не задним числом) прогноз с перекрывающимся окном и общей популяцией журнала — или null */
export function reregistration(existing: readonly WinRec[], rec: WinRec): WinRec | null {
  if (rec.retro === true) return null;
  const w = win(rec);
  const mine = journalPopulation(rec);
  for (const e of existing) {
    if (e.retro === true || typeof e.hash !== 'string') continue;
    const x = win(e);
    if (!(x.from < w.to && w.from < x.to)) continue;
    if (popsMeet(journalPopulation(e), mine)) return e;
  }
  return null;
}

/* ── track record ────────────────────────────────────────────────────────────────── */

export interface TrackRow {
  id: string; verdict: string; forecast: number; share: number | null;
  pred?: { level: number; lo: number; hi: number }; registered: boolean; retro: boolean;
  /** визитов с известным исходом в окне журнала и медиана визитов окна в модели (pred.medianN) */
  counted?: number; medianN?: number;
  /** повторное ревью u2p4 (B1): interval score модели и наивной базы на этом окне (нет — базы нет) */
  is?: { model: number; naive: number };
}

export interface TrackRecord {
  /** записей в сверке; из них в счёте — `n` */
  total: number; n: number;
  excluded: { unregistered: number; retro: number; noPred: number; early: number; noData: number; incomparable: number; uninformative: number; lowVolume: number };
  /** в счёте как промах: объём окна несопоставим с моделью */
  volumeMismatch: number;
  hits: number; hitRate: number | null; hitCi: { lo: number; hi: number } | null;
  calibration: { nominal: number | null; coverage: number | null; ci: { lo: number; hi: number } | null; below: number; above: number; verdict: 'consistent' | 'narrow' | 'wide' | 'too-few' | 'none'; text: string };
  bias: { mean: number | null; ci: { lo: number; hi: number } | null; mae: number | null; text: string };
  final: { minN: number; minHitRate: number; passed: boolean; text: string };
  /** повторное ревью u2p4 (B1): модель против наивной базы по interval score на окнах в счёте, где база есть */
  skill: { n: number; model: number | null; naive: number | null; diffCi: { lo: number; hi: number } | null; verdict: 'better' | 'worse' | 'not-checked'; text: string };
  head: ChainHead | null;
}

const pct = (x: number | null): string => (x === null ? '—' : `${Math.round(x * 1000) / 10} %`);
const pp = (x: number): string => `${x >= 0 ? '+' : ''}${Math.round(x * 1000) / 10} п.п.`;

/** 95 % интервал Уилсона доли k из n (n > 0) — та же формула, что у сверки (ops-forecast.wilson) */
export function wilsonCi(k: number, n: number, z = 1.96): { lo: number; hi: number } {
  const p = k / n; const z2 = z * z;
  const c = (p + z2 / (2 * n)) / (1 + z2 / n);
  const h = (z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / (1 + z2 / n);
  return { lo: Math.max(0, c - h), hi: Math.min(1, c + h) };
}

/** попал ли факт в предсказательный интервал (границы включительно) */
export const inPred = (share: number, p: { lo: number; hi: number }): boolean => share >= p.lo - 1e-12 && share <= p.hi + 1e-12;

export function trackRecord(rows: readonly TrackRow[], head: ChainHead | null): TrackRecord {
  const ex = { unregistered: 0, retro: 0, noPred: 0, early: 0, noData: 0, incomparable: 0, uninformative: 0, lowVolume: 0 };
  const inCount: Array<TrackRow & { share: number; pred: NonNullable<TrackRow['pred']> }> = [];
  for (const r of rows) {
    if (!r.registered) { ex.unregistered++; continue; }
    if (r.retro) { ex.retro++; continue; }
    if (r.verdict === 'early') { ex.early++; continue; }
    if (r.verdict === 'incomparable') { ex.incomparable++; continue; }
    if (r.verdict === 'no-data' || r.share === null) { ex.noData++; continue; }
    if (r.pred === undefined) { ex.noPred++; continue; }
    if (!informative(r.pred)) { ex.uninformative++; continue; }
    if (r.counted !== undefined && r.counted < MIN_WINDOW_VISITS) { ex.lowVolume++; continue; }
    inCount.push(r as TrackRow & { share: number; pred: NonNullable<TrackRow['pred']> });
  }
  const n = inCount.length;
  const mism = (r: TrackRow) => r.counted !== undefined && r.medianN !== undefined && volumeMismatch(r.counted, r.medianN);
  const volumeMism = inCount.filter(mism).length;
  const hits = inCount.filter((r) => !mism(r) && inPred(r.share, r.pred)).length;
  const below = inCount.filter((r) => r.share < r.pred.lo - 1e-12).length;
  const above = inCount.filter((r) => r.share > r.pred.hi + 1e-12).length;
  const hitRate = n > 0 ? hits / n : null;
  const hitCi = n > 0 ? wilsonCi(hits, n) : null;
  const r4 = (x: number) => +x.toPrecision(4);
  const nominal = n > 0 ? inCount.reduce((s, r) => s + r.pred.level, 0) / n : null;
  let calVerdict: TrackRecord['calibration']['verdict'] = 'none';
  let calText = 'в счёте нет ни одного прогноза — калибровку не по чему судить';
  if (n > 0 && nominal !== null && hitCi !== null) {
    const where = `${hits} из ${n} фактов внутри ${pct(nominal)} интервалов (${pct(hitRate)}, 95 % [${pct(hitCi.lo)}; ${pct(hitCi.hi)}]); ниже интервала ${below}, выше ${above}`;
    if (n < FINAL_MIN_N) { calVerdict = 'too-few'; calText = `${where} — прогнозов меньше ${FINAL_MIN_N}, о калибровке судить рано`; }
    else if (nominal >= hitCi.lo - 1e-12 && nominal <= hitCi.hi + 1e-12) { calVerdict = 'consistent'; calText = `${where} — согласуется с уровнем ${pct(nominal)}`; }
    else if (hitRate! < nominal) { calVerdict = 'narrow'; calText = `${where} — интервалы УЗКИЕ: ловят меньше заявленного${above > below ? ' (факт чаще выше — модель занижает)' : below > above ? ' (факт чаще ниже — модель завышает)' : ''}`; }
    else { calVerdict = 'wide'; calText = `${where} — интервалы ШИРОКИЕ: ловят больше заявленного, прогноз осторожнее, чем нужно`; }
  }
  const errs = inCount.map((r) => r.share - r.forecast);
  const mean = n > 0 ? errs.reduce((s, x) => s + x, 0) / n : null;
  const ci = n >= 2 ? confidenceIntervalT(errs) : null;
  const mae = n > 0 ? errs.reduce((s, x) => s + Math.abs(x), 0) / n : null;
  const biasText = mean === null ? 'смещение: прогнозов в счёте нет'
    : ci === null ? `смещение (факт − прогноз): ${pp(mean)} по одному прогнозу — интервала нет`
      : `смещение (факт − прогноз): ${pp(mean)}, 95 % [${pp(ci.lo)}; ${pp(ci.hi)}]${ci.lo > 0 ? ' — модель систематически ЗАНИЖАЕТ' : ci.hi < 0 ? ' — модель систематически ЗАВЫШАЕТ' : ' — систематического смещения не видно'}; средняя |ошибка| ${pp(mae!).replace('+', '')}`;
  // повторное ревью u2p4 (B1): точность против наивной базы
  const sk = inCount.filter((r) => r.is !== undefined);
  const skM = sk.length > 0 ? sk.reduce((s2, r) => s2 + r.is!.model, 0) / sk.length : null;
  const skB = sk.length > 0 ? sk.reduce((s2, r) => s2 + r.is!.naive, 0) / sk.length : null;
  const skCi = sk.length >= 2 ? confidenceIntervalT(sk.map((r) => r.is!.model - r.is!.naive)) : null;
  const skVerdict: TrackRecord['skill']['verdict'] = sk.length < FINAL_MIN_N ? 'not-checked' : skM! < skB! - 1e-12 ? 'better' : 'worse';
  const f3 = (x: number) => String(+x.toFixed(3)).replace('.', ',');
  const skText = skVerdict === 'not-checked'
    ? `точность против наивного прогноза НЕ проверена: наивная база (доля в журнале до окна) есть у ${sk.length} окон в счёте из нужных ${FINAL_MIN_N}`
    : `interval score модели ${f3(skM!)} против наивного «как раньше» ${f3(skB!)} (${sk.length} окон; меньше — лучше; 95 % разности [${f3(skCi!.lo)}; ${f3(skCi!.hi)}]) — модель ${skVerdict === 'better' ? 'точнее' : 'НЕ точнее'} наивного прогноза`;
  // ревью u2p4: «широкие» интервалы (ловят больше заявленного) — способ набрать попадания; финал не засчитывается
  const calibOk = n >= FINAL_MIN_N && hitRate !== null && hitRate >= FINAL_MIN_HIT - 1e-12 && calVerdict !== 'wide';
  const passed = calibOk && skVerdict === 'better';
  const crit = `критерий финала (≥ ${FINAL_MIN_N} прогнозов, попадание ≥ ${pct(FINAL_MIN_HIT)})`;
  const crit2 = `${crit} и модель точнее наивного прогноза`;
  const finalText = passed
    ? `${crit2}: ВЫПОЛНЕН — ${n} прогнозов, попало ${hits} (${pct(hitRate)}, 95 % Уилсона [${pct(hitCi!.lo)}; ${pct(hitCi!.hi)}]); ${skText}`
    : calibOk
      ? `${crit2}: НЕ выполнен — попало ${hits} из ${n} (${pct(hitRate)}), но ${skText}`
    : n < FINAL_MIN_N
      ? `${crit}: НЕ выполнен — в счёте ${n} прогнозов из нужных ${FINAL_MIN_N}${n > 0 ? `, попало ${hits} (${pct(hitRate)})` : ''}`
      : hitRate !== null && hitRate >= FINAL_MIN_HIT - 1e-12
        ? `${crit}: НЕ выполнен — попало ${hits} из ${n} (${pct(hitRate)}), но интервалы ШИРОКИЕ (ловят больше заявленного ${pct(nominal)}) — попадания набраны осторожностью, а не точностью`
        : `${crit}: НЕ выполнен — попало ${hits} из ${n} (${pct(hitRate)} < ${pct(FINAL_MIN_HIT)})`;
  return {
    total: rows.length, n, excluded: ex, volumeMismatch: volumeMism, hits, hitRate: hitRate === null ? null : r4(hitRate), hitCi: hitCi === null ? null : { lo: r4(hitCi.lo), hi: r4(hitCi.hi) },
    calibration: { nominal: nominal === null ? null : r4(nominal), coverage: hitRate === null ? null : r4(hitRate), ci: hitCi === null ? null : { lo: r4(hitCi.lo), hi: r4(hitCi.hi) }, below, above, verdict: calVerdict, text: calText },
    bias: { mean: mean === null ? null : r4(mean), ci: ci === null ? null : { lo: r4(ci.lo), hi: r4(ci.hi) }, mae: mae === null ? null : r4(mae), text: biasText },
    final: { minN: FINAL_MIN_N, minHitRate: FINAL_MIN_HIT, passed, text: finalText },
    skill: { n: sk.length, model: skM === null ? null : r4(skM), naive: skB === null ? null : r4(skB), diffCi: skCi === null ? null : { lo: r4(skCi.lo), hi: r4(skCi.hi) }, verdict: skVerdict, text: skText },
    head,
  };
}

/** строка «не в счёте» для лога */
export function excludedText(t: TrackRecord): string {
  const e = t.excluded;
  const parts = [
    e.unregistered > 0 ? `без регистрации в реестре (нет хэша) ${e.unregistered}` : '',
    e.retro > 0 ? `задним числом (окно раньше регистрации) ${e.retro}` : '',
    e.early > 0 ? `окно не закрыто ${e.early}` : '',
    e.noData > 0 ? `нет данных в окне ${e.noData}` : '',
    e.incomparable > 0 ? `не сверяется ${e.incomparable}` : '',
    e.noPred > 0 ? `без предсказательного интервала ${e.noPred}` : '',
    e.uninformative > 0 ? `неинформативный интервал (ширина ≥ ${PRED_MAX_WIDTH} или вырожден в 0/1) ${e.uninformative}` : '',
    e.lowVolume > 0 ? `в окне < ${MIN_WINDOW_VISITS} визитов ${e.lowVolume}` : '',
  ].filter((x) => x !== '');
  const mm = t.volumeMismatch > 0 ? `; в счёте как промах — объём окна несопоставим с моделью: ${t.volumeMismatch}` : '';
  return (parts.length > 0 ? `не в счёте: ${parts.join('; ')}` : 'не в счёте: нет') + mm;
}
