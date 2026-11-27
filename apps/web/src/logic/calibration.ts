/**
 * У11 — КАЛИБРОВКА ПО ЗАМЕРУ. «Задержка решения старшего 4–10 ч — сходится ли модель?»
 *
 * Цели калибровки (`net.calibration`): показатель модели и замеренное значение с допуском.
 * Подгоняются ТОЛЬКО допущения — числа с меткой «условно»/«интервью» и вилкой (У2); замер
 * не трогается. Подгонка не выходит из вилки по построению: поиск идёт внутри [мин; макс].
 * Если в вилке совпадения нет — это ответ, а не повод расширить вилку молча: отчёт говорит
 * «осталось расхождение» и какое допущение упёрлось в край.
 *
 * Совпадение — по решению владельца (план, вопрос 6): цель внутри 95% ДИ модели по
 * репликациям (или в пределах допуска цели, если он шире). Поиск — по одним и тем же
 * случайным числам (тот же сид на каждом шаге): разница между шагами — от параметра, а не от шума.
 *
 * Поиск — покоординатный (pattern search) в нормированном кубе вилок: шаг ¼ вилки, улучшение —
 * принять, нет улучшения ни по одной координате — шаг пополам. Без градиентов: модель шумная
 * и ступенчатая (целые приборы), градиент там врёт.
 *
 * У11+ (private reference case) — цели по КВАНТИЛЯМ и ДОЛЯМ, а не только по средним:
 *  • `lead.<класс>.p50|p95` — время прохода класса (`leadByClass`, прогон песочницы включает его всегда);
 *  • `<шаг>.wqP95`, `<шаг>.<класс>.wqP95` — p95 ожидания шага, общий и по классу (`byClass`);
 *  • `share.<человек>@<шаг1,шаг2,…>` — доля работы человека: его `servedByStation` на этих шагах / Σ `served`
 *    этих шагов. Обе величины — «взято в обслуживание в окне», считаются в один и тот же момент старта под одним
 *    условием окна (замок — Σ людей по шагу = served шага на живом движке). ⚠ Исключение движка — вытеснение
 *    (возобновление считается человеку вторым разом, шагу — нет), но у `SandboxNet` вытеснения нет;
 *  • `lead.over:<X>` — доля дошедших за окно с временем прохода СТРОГО > X (из сырых `leadTimes`). Знаменатель —
 *    дошедшие (метрика по выжившим: ушедшие по нетерпению и застрявшие не входят);
 *  • `lead.<класс>.over:<X>` — имя зарезервировано: движок поштучного времени прохода по классу не отдаёт; такая
 *    цель исключается с предупреждением, остальные калибруются;
 *  • `lag[.<класс>].p50|p95|over:<X>|early:<X>` — опоздание к плану (приход по записи, `RunResult.appointment`):
 *    знаменатель долей — измеренные заявки (ушедшие до шага замера не входят — предупреждение, если их > 10%).
 * ⚠ Квантиль (p95) считается внутри репликации и усредняется по репликациям — при малой выборке в репликации
 *    это СМЕЩЕНИЕ вниз (проба ревью: ≈25 заявок — −19%, ≈100 — −5%, ≈1000 — −0.5%); при n < 200 на репликацию —
 *    предупреждение. p50 и доли почти не смещены.
 * Совпадение у всех видов одно: |среднее по репликациям − цель| ≤ max(допуск, ½ 95% ДИ). ДИ — t-интервал по
 * значениям показателя В КАЖДОЙ репликации (квантиль/доля считается внутри репликации, ДИ — по их разбросу;
 * бутстрепа квантиля внутри одной репликации нет). При R < 2 ДИ нулевой — решает только допуск. У долей допуск —
 * в абсолютных долях (0.03 = ±3 п.п.), цель и допуск — от 0 до 1.
 */
import { carryMarks } from './mark-trail.js';
import { confidenceIntervalT } from '@ops/analytic';
import type { RunResult } from '@ops/core';
import { deadCvProblem, edgePath, edgePathOf, lateParamOf, paramValue, rangeProblem, shareMoveProblem, withParam, type ParamMark } from './param-marks.js';
import type { SandboxNet } from './sandbox.js';
import { tagOf } from './origin.js';

export interface CalTarget {
  /**
   * `leadP50` | `leadP95` | `throughput` | `<станция>.wq|rho|wqP95` | `<станция>.<класс>.wqP95` |
   * `lead.<класс>.p50|p95` | `lead.over:<X>` | `share.<человек>@<шаг,…>` | зарезервированы: `lead.<класс>.over:<X>`,
   * `lag[.<класс>].p50|p95|over:<X>|early:<X>` (см. шапку файла)
   */
  metric: string;
  /** замеренное значение (в единицах модели; доля — от 0 до 1) */
  target: number;
  /** допуск замера (±, в единицах показателя; у доли — абсолютные доли); совпадение — если цель в пределах max(допуск, ½ ДИ) */
  tol?: number;
  /** откуда замер — для отчёта */
  source?: string;
}

/** Разобранное имя показателя. */
export type MetricSpec =
  | { kind: 'lead'; q: 'p50' | 'p95' }
  | { kind: 'throughput' }
  | { kind: 'station'; station: string; field: 'wq' | 'rho' | 'wqP95' }
  | { kind: 'stationClass'; station: string; cls: string }
  | { kind: 'leadClass'; cls: string; q: 'p50' | 'p95' }
  | { kind: 'leadOver'; x: number; cls?: string }
  | { kind: 'share'; person: string; stations: string[] }
  | { kind: 'lag'; cls?: string; stat: 'p50' | 'p95' | 'over' | 'early'; x?: number };

const FORMS = 'нужно leadP50 / leadP95 / throughput / <станция>.wq|rho|wqP95 / <станция>.<класс>.wqP95 / lead.<класс>.p50|p95 / lead.over:<порог> / share.<человек>@<шаг,…> / lag[.<класс>].p50|p95|over:<X>|early:<X>';
const NUM = '(\\d+(?:\\.\\d+)?)';
const LEAD = new RegExp(`^lead(?:\\.([^.]+))?\\.(?:(p50|p95)|over:${NUM})$`);
const LAG = new RegExp(`^lag(?:\\.([^.]+))?\\.(?:(p50|p95)|(over|early):${NUM})$`);

/** Разбор имени показателя: вид или причина отказа (для предупреждения при загрузке). */
export function parseMetric(m: string): MetricSpec | { why: string } {
  if (m === 'leadP50') return { kind: 'lead', q: 'p50' };
  if (m === 'leadP95') return { kind: 'lead', q: 'p95' };
  if (m === 'throughput') return { kind: 'throughput' };
  // станция по имени «share» с полем (`share.wq`) — станция; доля человека всегда с «@»
  if (m.startsWith('share.') && m.includes('@')) {
    const at = m.indexOf('@');
    const person = m.slice('share.'.length, at);
    const list = m.slice(at + 1);
    if (person.length === 0) return { why: 'share.<человек>@<шаг,…> — не назван человек' };
    if (list.length === 0) return { why: 'share.<человек>@<шаг,…> — после «@» — список шагов через запятую' };
    const stations = list.split(',');
    if (stations.some((s) => s.length === 0)) return { why: `share: пустой шаг в списке «${list}»` };
    if (stations.some((s) => s.includes('.') || s.includes('@'))) return { why: `share: в имени шага точка или «@» («${list}») — шаги через запятую, без поля` };
    if (new Set(stations).size !== stations.length) return { why: `share: повтор шага в списке «${list}» — served посчитался бы дважды` };
    return { kind: 'share', person, stations };
  }
  // ревью 5632899: станция с именем «lead» / «lag» (lead.wq) — показатель станции, а не отказ разбора
  const stn = /^([^.]+)\.(wq|rho|wqP95)$/.exec(m);
  if (stn !== null) return { kind: 'station', station: stn[1]!, field: stn[2] as 'wq' | 'rho' | 'wqP95' };
  if (m.startsWith('lead.')) {
    const g = LEAD.exec(m);
    if (g === null) return { why: 'нужно lead.<класс>.p50 / lead.<класс>.p95 / lead.over:<порог> / lead.<класс>.over:<порог>' };
    const cls = g[1];
    if (g[2] !== undefined) {
      if (cls === undefined) return { why: 'общий квантиль — leadP50 / leadP95; lead.<класс>.p50|p95 — по классу' };
      return { kind: 'leadClass', cls, q: g[2] as 'p50' | 'p95' };
    }
    const x = Number(g[3]);
    if (!(x > 0)) return { why: 'lead.over:<порог> — порог — число > 0 (в единицах модели)' };
    return cls === undefined ? { kind: 'leadOver', x } : { kind: 'leadOver', x, cls };
  }
  if (m.startsWith('lag.')) {
    const g = LAG.exec(m);
    if (g === null) return { why: 'нужно lag.<класс>.p50|p95|over:<X>|early:<X> (класс можно опустить)' };
    const stat = (g[2] ?? g[3]) as 'p50' | 'p95' | 'over' | 'early';
    // ревью 5632899: over:0 — «позже плана вообще» (порог 0 законен в движке); early:0 совпал бы с ним — нельзя
    if (g[4] !== undefined && !(Number(g[4]) > 0 || (g[3] === 'over' && Number(g[4]) === 0))) return { why: 'lag: порог — число > 0 (over:0 — «позже плана вообще»)' };
    return { kind: 'lag', ...(g[1] !== undefined ? { cls: g[1] } : {}), stat, ...(g[4] !== undefined ? { x: Number(g[4]) } : {}) };
  }
  const g = /^([^.]+)\.([^.]+)\.wqP95$/.exec(m);
  if (g !== null) return { kind: 'stationClass', station: g[1]!, cls: g[2]! };
  return { why: FORMS };
}

/**
 * Ревью 5632899 (MED): предупреждения о выборке — квантиль при малом n на репликацию смещён вниз; у опоздания к
 * плану ушедшие до замера не входят в знаменатель.
 */
export function sampleWarnings(reps: readonly RunResult[], metric: string): string[] {
  const s = parseMetric(metric);
  if ('why' in s || reps.length === 0) return [];
  const avg = (f: (r: RunResult) => number | undefined): number => {
    const xs = reps.map(f).filter((x): x is number => x !== undefined && Number.isFinite(x));
    return xs.length === 0 ? NaN : xs.reduce((a, b) => a + b, 0) / xs.length;
  };
  const out: string[] = [];
  const small = (n: number): void => {
    if (Number.isFinite(n) && n < 200) out.push(`цель ${metric}: квантиль по ~${Math.round(n)} значениям на репликацию — среднее p95 по репликациям смещено вниз (≈ −5% при 100, −19% при 25); удлините окно или берите p50`);
  };
  if (s.kind === 'lag') {
    const grp = (r: RunResult) => (s.cls !== undefined ? r.appointment?.find((g) => g.id === s.cls) : r.appointment?.length === 1 ? r.appointment[0] : undefined);
    const n = avg((r) => grp(r)?.n);
    const arrived = avg((r) => grp(r)?.arrived);
    if (s.stat === 'p95') small(n);
    if (Number.isFinite(n) && Number.isFinite(arrived) && arrived > 0 && n / arrived < 0.9) {
      out.push(`цель ${metric}: опоздание измерено у ${Math.round((n / arrived) * 100)}% пришедших — остальные ушли до шага замера или не успели за окно; знаменатель замера (все записи?) может быть другим`);
    }
  } else if (s.kind === 'leadClass' && s.q === 'p95') {
    small(avg((r) => r.leadByClass?.find((c) => c.id === s.cls)?.n));
  } else if ((s.kind === 'station' && s.field === 'wqP95') || s.kind === 'stationClass') {
    small(avg((r) => r.stations.find((x) => x.id === s.station)?.served));
  }
  return out;
}

/** Показатель — доля (цель и допуск в [0;1]). */
function isShareMetric(s: MetricSpec): boolean {
  return s.kind === 'share' || s.kind === 'leadOver' || (s.kind === 'lag' && (s.stat === 'over' || s.stat === 'early'));
}

/** Разбор целей калибровки из файла: битые называются и отбрасываются, годные остаются. */
export function parseCalibration(raw: unknown, warnings: string[]): CalTarget[] | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!Array.isArray(raw)) { warnings.push('net.calibration — не список, цели калибровки не загружены'); return undefined; }
  const out: CalTarget[] = [];
  raw.forEach((x, i) => {
    const o = x as Record<string, unknown>;
    const bad = (why: string) => warnings.push(`net.calibration[${i}]: ${why} — цель не загружена`);
    if (typeof o !== 'object' || o === null) return bad('не объект');
    if (typeof o['metric'] !== 'string') return bad(`показатель «${String(o['metric'])}» — ${FORMS}`);
    const spec = parseMetric(o['metric']);
    if ('why' in spec) return bad(`показатель «${o['metric']}» — ${spec.why}`);
    if (typeof o['target'] !== 'number' || !Number.isFinite(o['target'])) return bad('цель — не число');
    if (o['tol'] !== undefined && !(typeof o['tol'] === 'number' && Number.isFinite(o['tol']) && o['tol'] >= 0)) return bad('допуск — нужно число ≥ 0');
    if (isShareMetric(spec)) {
      // «15» вместо «0.15» — частая ошибка переноса из отчёта в процентах
      if (!(o['target'] >= 0 && o['target'] <= 1)) return bad(`доля — от 0 до 1 (получено ${o['target']}; проценты делите на 100)`);
      if (o['tol'] !== undefined && !((o['tol'] as number) <= 1)) return bad('допуск доли — от 0 до 1 (абсолютные доли: 0.03 = ±3 п.п.)');
    }
    if (o['source'] !== undefined && typeof o['source'] !== 'string') return bad('источник — не строка');
    out.push({ metric: o['metric'], target: o['target'], ...(o['tol'] !== undefined ? { tol: o['tol'] as number } : {}), ...(typeof o['source'] === 'string' ? { source: o['source'].slice(0, 200) } : {}) });
  });
  return out.length > 0 ? out : undefined;
}

/**
 * Показатель одной репликации или причина, почему его нет. `absent: true` — движок такого показателя пока НЕ ОТДАЁТ
 * (не опечатка): цель исключается с предупреждением. Без `absent` — опечатка/несовместимость: отказ калибровки.
 */
export type MetricRead = { value: number } | { why: string; absent?: true };

/** «Опоздание к плану» из прихода по записи (`RunResult.appointment`). */
export function lagOf(rep: RunResult, spec: Extract<MetricSpec, { kind: 'lag' }>): MetricRead {
  /*
   * Приход по записи (движок, `RunResult.appointment`): по классу (или источнику без классов) — p50/p95 опоздания к
   * плану и доли за порогами `appointment.thresholds` (отрицательный порог t — «раньше плана сильнее |t|», x < t;
   * неотрицательный — «позже t», x > t). `early:X` — порог −X, `over:X` — порог X.
   */
  const groups = rep.appointment;
  if (groups === undefined || groups.length === 0) return { why: '«опоздание к плану»: в сети нет прихода по записи (source/classes[].appointment) — мерить не от чего' };
  const g = spec.cls !== undefined ? groups.find((x) => x.id === spec.cls) : groups.length === 1 ? groups[0] : undefined;
  if (g === undefined) {
    return { why: spec.cls !== undefined
      ? `«опоздание к плану»: класса «${spec.cls}» нет среди приходов по записи (есть: ${groups.map((x) => x.id).join(', ')})`
      : `«опоздание к плану»: приходов по записи несколько (${groups.map((x) => x.id).join(', ')}) — укажи класс: lag.<класс>.…` };
  }
  // ревью 5632899: шаг замера не на пути класса — n = 0, все показатели NaN; причина — не «не число вообще»
  if (g.n === 0) return { why: `«опоздание к плану»: у «${g.id}» на шаге «${g.station}» не измерено ни одной заявки — шаг не на пути класса?` };
  if (spec.stat === 'p50') return { value: g.p50 };
  if (spec.stat === 'p95') return { value: g.p95 };
  const t = spec.stat === 'early' ? -spec.x! : spec.x!;
  const sh = g.shares.find((x) => Math.abs(x.threshold - t) < 1e-9);
  if (sh === undefined) return { why: `«опоздание к плану»: порога ${t} нет в appointment.thresholds класса «${g.id}» (есть: ${g.shares.map((x) => x.threshold).join(', ')}) — добавь его в сеть` };
  return { value: sh.share };
}

export function metricRead(rep: RunResult, metric: string): MetricRead {
  const s = parseMetric(metric);
  if ('why' in s) return { why: `показатель «${metric}»: ${s.why}` };
  const station = (id: string) => rep.stations.find((x) => x.id === id);
  switch (s.kind) {
    case 'lead': return { value: s.q === 'p50' ? rep.leadP50 : rep.leadP95 };
    case 'throughput': return { value: rep.throughput };
    case 'station': {
      const st = station(s.station);
      if (st === undefined) return { why: `показатель «${metric}» не найден в модели — опечатка в станции?` };
      return { value: s.field === 'wq' ? st.Wq : s.field === 'rho' ? st.rho : st.WqP95 };
    }
    case 'stationClass': {
      const st = station(s.station);
      if (st === undefined) return { why: `показатель «${metric}» не найден в модели — опечатка в станции?` };
      if (st.byClass === undefined) return { why: `«${metric}»: у шага «${s.station}» нет разреза по классам (в сети нет классов заявок)` };
      const c = st.byClass.find((x) => x.id === s.cls);
      if (c === undefined) return { why: `«${metric}»: класса «${s.cls}» нет у шага «${s.station}» (есть: ${st.byClass.map((x) => x.id).join(', ')})` };
      return { value: c.WqP95 };
    }
    case 'leadClass': {
      if (rep.leadByClass === undefined) return { why: `«${metric}»: в результате нет времени прохода по классам (нужны классы заявок и telemetry.leadByClass)` };
      const c = rep.leadByClass.find((x) => x.id === s.cls);
      if (c === undefined) return { why: `«${metric}»: класса «${s.cls}» нет (есть: ${rep.leadByClass.map((x) => x.id).join(', ')})` };
      return { value: s.q === 'p50' ? c.p50 : c.p95 };
    }
    case 'leadOver': {
      if (s.cls !== undefined) {
        return { absent: true, why: `«${metric}»: доля класса выше порога — движок не отдаёт время прохода по классу поштучно (только p50/p95); пока только общий lead.over:<X>` };
      }
      // дошедших нет — 0/0 = NaN: показатель не определён (как p95 пустой выборки), не «ноль за порогом»
      return { value: rep.leadTimes.filter((x) => x > s.x).length / rep.leadTimes.length };
    }
    case 'share': {
      if (rep.resources === undefined) return { why: `«${metric}»: в модели нет людей (пула исполнителей) — доля человека не определена` };
      const p = rep.resources.find((x) => x.id === s.person);
      if (p === undefined) return { why: `«${metric}»: человека «${s.person}» нет в модели (есть: ${rep.resources.map((x) => x.id).join(', ')})` };
      let mine = 0; let all = 0;
      for (const id of s.stations) {
        const st = station(id);
        if (st === undefined) return { why: `«${metric}»: шага «${id}» нет в модели — опечатка?` };
        all += st.served;
        mine += p.servedByStation.find((x) => x.station === id)?.served ?? 0;
      }
      return { value: mine / all }; // на шагах никто не обслужен — 0/0 = NaN (не определено), не «доля 0»
    }
    case 'lag': return lagOf(rep, s);
  }
}

/** Показатель одной репликации; `undefined` — показателя нет (опечатка, или движок его не отдаёт — см. `metricRead`). */
export function metricOf(rep: RunResult, metric: string): number | undefined {
  const r = metricRead(rep, metric);
  return 'value' in r ? r.value : undefined;
}

export interface MetricFit {
  mean: number;
  lo: number;
  hi: number;
}

function measure(reps: readonly RunResult[], metric: string): MetricFit {
  const xs = reps.map((r) => metricOf(r, metric)).filter((x): x is number => x !== undefined && Number.isFinite(x));
  if (xs.length === 0) return { mean: NaN, lo: NaN, hi: NaN };
  const m = xs.reduce((a, b) => a + b, 0) / xs.length;
  if (xs.length < 2) return { mean: m, lo: m, hi: m };
  const ci = confidenceIntervalT(xs);
  return { mean: m, lo: ci.lo, hi: ci.hi };
}

/** Совпало ли: цель в пределах max(допуск, ½ ширины ДИ) от среднего модели. */
export function matched(fit: MetricFit, t: CalTarget): boolean {
  if (!Number.isFinite(fit.mean)) return false;
  const half = Number.isFinite(fit.hi) ? (fit.hi - fit.lo) / 2 : 0;
  return Math.abs(fit.mean - t.target) <= Math.max(t.tol ?? 0, half);
}

export interface CalParam {
  path: string;
  mark: ParamMark;
  base: number;
  lo: number;
  hi: number;
  fitted: number;
  /** подгонка упёрлась в край вилки — может быть, вилка неверна (решает человек) */
  atBound: 'lo' | 'hi' | null;
}

export interface CalReport {
  status: 'matched' | 'partial' | 'refused';
  reason?: string;
  /** оговорки к результату (малое R, исключённые числа) — показывать рядом со статусом */
  warnings?: string[];
  params: CalParam[];
  targets: Array<{ metric: string; target: number; tol?: number; source?: string; base: MetricFit; fitted: MetricFit; matched: boolean }>;
  evals: number;
  /** сеть с подогнанными числами (метка числа остаётся «условно», источник дописан) */
  net?: SandboxNet;
}

export type RunReps = (net: SandboxNet) => Promise<RunResult[]>;

/**
 * Свободные числа калибровки: допущения (не замер) с вилкой, путь которых есть в сети.
 * Ревью У11 (HIGH): число приборов — целое, и `withParam` его округляет; при нецелой вилке
 * округление выводило значение ЗА вилку (вилка 1.2–1.4 → 1). Поэтому у приборов вилка сжимается
 * до целых внутри неё; нет ни одного целого — число не подгоняется, и это сказано.
 */
export function freeParams(net: SandboxNet, notes: string[] = []): Array<{ path: string; mark: ParamMark; base: number; lo: number; hi: number }> {
  const out = [];
  const shareOwners = new Set<string>();
  for (const [path, mark] of Object.entries(net.params ?? {})) {
    // Б1 шаг 2: замер не подгоняется — но поправленный после замера «замер» уже «условно» (`tagOf`), его можно
    if (tagOf(net, path) === 'measured' || mark.lo === undefined || mark.hi === undefined) continue;
    const base = paramValue(net, path);
    if (base === undefined || !(mark.hi > mark.lo)) continue;
    // ревью слияния U1 (M1): cv шага с формой по квантилям в симуляции не действует — «подогнанное» значение было бы произвольным
    const deadCv = deadCvProblem(net, path);
    if (deadCv !== null) { notes.push(`${deadCv} — не подгоняется`); continue; }
    /*
     * Б2: доля перехода двигается с перенормировкой остальных выходов шага — значит двигает и их числа. Поэтому:
     * сдвиг невозможен (доли по классам) — не подгоняется; у соседнего выхода «замер» — подгонка тронула бы замер;
     * вторая доля того же шага — её подгонка сдвигала бы первую (одна свободная доля на шаг).
     */
    // пункт 1: сдвиг клиента (приход по записи) — подгоняется, если края вилки приложимы (у exponential/lognormal сдвиг — только 0)
    if (lateParamOf(path) !== null) {
      const why = rangeProblem(net, path, mark);
      if (why !== null) { notes.push(`${why} — не подгоняется`); continue; }
    }
    const edge = edgePathOf(path);
    if (edge !== null) {
      const why = shareMoveProblem(net, path);
      if (why !== null) { notes.push(`${path}: ${why} — не подгоняется`); continue; }
      /*
       * Аудит 41217ee (HIGH-1): доля, которую к краю вилки не сдвинуть (единственный выход, соседи с долей 0), роняла
       * `build` исключением «отдать некому» — и CLI отказывал в калибровке ЦЕЛИКОМ. Проверка — на обоих краях (сдвиг
       * вниз невозможен ровно тогда, когда соседи нулевые, — внутренние точки вилки края не хуже). Одна доля на шаг —
       * значит соседей двигает только она: проверка на базовой сети верна и для `build`.
       */
      const edgeWhy = rangeProblem(net, path, mark);
      if (edgeWhy !== null) { notes.push(`${path}: ${edgeWhy} — не подгоняется`); continue; }
      const sib = net.stations.find((s) => s.id === edge.from)!.out
        .map((e) => edgePath(edge.from, e.to)).find((p) => tagOf(net, p) === 'measured'); // сама доля — не «замер» (отсеяна выше)
      if (sib !== undefined) { notes.push(`${path}: у соседнего выхода ${sib} «замер» — подгонка доли сдвинула бы его; не подгоняется`); continue; }
      if (shareOwners.has(edge.from)) { notes.push(`${path}: у шага ${edge.from} уже подгоняется другая доля — вторая сдвигала бы первую; не подгоняется`); continue; }
      shareOwners.add(edge.from);
    }
    let lo = mark.lo; let hi = mark.hi;
    if (edge === null && path.endsWith('.servers')) {
      lo = Math.ceil(mark.lo); hi = Math.floor(mark.hi);
      if (lo > hi) { notes.push(`${path}: в вилке ${mark.lo}–${mark.hi} нет ни одного целого числа приборов — не подгоняется`); continue; }
      if (lo === hi) { notes.push(`${path}: в вилке одно целое (${lo}) — подгонять нечего`); continue; }
    }
    out.push({ path, mark, base, lo, hi });
  }
  return out;
}

/**
 * Б-502: вес распределения работы на шаге (`dispatch: {mode:'weighted', weights}`) — подгоняется по ЯВНОЙ вилке
 * (`opts.weights`, CLI `--fit-weight`): в `net.params` путь веса не размечается (разметка путей — param-marks.ts),
 * значит ни метки, ни следа у веса нет — подогнанный вес виден только в отчёте (`params[]`), это сказано.
 * Цель для веса — `share.<человек>@<шаг>` (доля работы человека, в т. ч. из журнала: `ops calibrate --log --share`).
 */
export interface WeightRange { station: string; person: string; lo: number; hi: number }
const W_MID = '.dispatch.weights.';
export const weightPath = (station: string, person: string): string => `${station}${W_MID}${person}`;
function weightOf(path: string): { station: string; person: string } | null {
  const i = path.indexOf(W_MID);
  return i <= 0 ? null : { station: path.slice(0, i), person: path.slice(i + W_MID.length) };
}
/** число по пути калибровки: вес распределения — здесь, прочее — `paramValue` */
function calValue(net: SandboxNet, path: string): number | undefined {
  const w = weightOf(path);
  if (w === null) return paramValue(net, path);
  const d = net.stations.find((s) => s.id === w.station)?.dispatch;
  // читается только после `withCal` (вес уже записан); вес по умолчанию (1, Б-273) — в `freeWeights`
  return d?.mode === 'weighted' ? d.weights[w.person] : undefined;
}
function withCal(net: SandboxNet, path: string, value: number): SandboxNet {
  const w = weightOf(path);
  if (w === null) return withParam(net, path, value);
  return { ...net, stations: net.stations.map((s) => (s.id === w.station && s.dispatch?.mode === 'weighted' ? { ...s, dispatch: { ...s.dispatch, weights: { ...s.dispatch.weights, [w.person]: value } } } : s)) };
}
/** вилки весов → свободные числа (непригодная вилка — заметка, не число) */
export function freeWeights(net: SandboxNet, ranges: readonly WeightRange[], notes: string[] = []): Array<{ path: string; mark: ParamMark; base: number; lo: number; hi: number }> {
  const out = [];
  const seen = new Set<string>();
  for (const r of ranges) {
    const path = weightPath(r.station, r.person);
    const st = net.stations.find((s) => s.id === r.station);
    if (st === undefined) { notes.push(`вес ${path}: шага «${r.station}» нет — не подгоняется`); continue; }
    if (st.dispatch?.mode !== 'weighted') { notes.push(`вес ${path}: у шага «${r.station}» распределение не по весам (dispatch.mode ≠ weighted) — не подгоняется`); continue; }
    const pool = (net.resources ?? []).filter((x) => x.skills?.[r.station] !== undefined);
    if (!pool.some((x) => x.id === r.person)) { notes.push(`вес ${path}: «${r.person}» нет среди людей с навыком шага «${r.station}» — не подгоняется`); continue; }
    const base = st.dispatch.weights[r.person] ?? 1;
    if (!(Number.isFinite(r.lo) && Number.isFinite(r.hi) && r.lo >= 0 && r.hi > r.lo)) { notes.push(`вес ${path}: вилка ${r.lo}–${r.hi} — нужно 0 ≤ мин < макс — не подгоняется`); continue; }
    if (seen.has(path)) { notes.push(`вес ${path}: вилка задана дважды — берётся первая`); continue; }
    if (pool.length < 2) { notes.push(`вес ${path}: на шаге один человек — доля от веса не зависит, не подгоняется`); continue; }
    seen.add(path);
    out.push({ path, mark: { tag: 'assumed', lo: r.lo, hi: r.hi, source: 'вилка веса из --fit-weight (у веса нет метки в net.params)' } as ParamMark, base, lo: r.lo, hi: r.hi });
  }
  return out;
}

/** Меньше — ДИ по репликациям так широк, что «совпало» почти ничего не значит. */
export const MIN_REPS_FOR_MATCH = 5;

export async function calibrate(net: SandboxNet, run: RunReps, opts: { budget?: number; weights?: readonly WeightRange[] } = {}): Promise<CalReport> {
  let targets = net.calibration ?? [];
  const budget = Math.max(1, opts.budget ?? 40);
  const warnings: string[] = [];
  const free = [...freeParams(net, warnings), ...freeWeights(net, opts.weights ?? [], warnings)];
  if (free.some((p) => weightOf(p.path) !== null)) warnings.push('веса распределения подгоняются без следа в net.params (путь веса не размечается) — подогнанное значение только в отчёте и в сети');
  const empty = (reason: string): CalReport => ({ status: 'refused', reason, params: [], targets: [], evals: 0, ...(warnings.length > 0 ? { warnings } : {}) });
  if (targets.length === 0) return empty('целей калибровки нет — задайте net.calibration (показатель, замер, допуск)');
  if (free.length === 0) return empty('подгонять нечего: нет допущений («условно»/«интервью») с вилкой мин–макс — замер не подгоняется');

  // цели с несуществующей станцией — отказ ДО прогонов: молча «не совпало» было бы ложью о модели
  const probe = await run(net);
  let evals = 1;
  const live: CalTarget[] = [];
  for (const t of targets) {
    const r0 = probe.length > 0 ? metricRead(probe[0]!, t.metric) : undefined;
    // У11+: показатель, которого движок пока не отдаёт (опоздание к плану), — не опечатка: цель исключается,
    // остальные калибруются; молча «не совпало» было бы ложью о модели, отказ целиком — потерей годных целей
    if (r0 !== undefined && 'why' in r0 && r0.absent === true) { warnings.push(`цель ${t.metric}: ${r0.why} — не калибруется`); continue; }
    live.push(t);
    for (const w of sampleWarnings(probe, t.metric)) warnings.push(w);
    if (r0 !== undefined && 'why' in r0) return empty(r0.why);
    // ревью У11 (MED): показатель есть, но НЕ ОПРЕДЕЛЁН (ρ станции общего пула — NaN): поиск
    // сжёг бы весь бюджет на «расхождение» без объяснения
    if (probe.length > 0 && probe.every((r) => !Number.isFinite(metricOf(r, t.metric)!))) {
      return empty(`показатель «${t.metric}» в этой модели не определён (не число — например ρ станции общего пула: мощность делят несколько станций); выберите другой показатель`);
    }
  }
  if (live.length === 0) return empty('ни одной цели, которую движок умеет посчитать, — все исключены (см. предупреждения)');
  targets = live;
  if (probe.length < MIN_REPS_FOR_MATCH) {
    warnings.push(`репликаций ${probe.length} — 95% ДИ очень широк, «совпало» почти ничего не значит; нужно R ≥ ${MIN_REPS_FOR_MATCH}`);
  }
  const score = (reps: readonly RunResult[]): { f: number; fits: MetricFit[]; hits: number } => {
    const fits = targets.map((t) => measure(reps, t.metric));
    const hits = targets.filter((t, i) => matched(fits[i]!, t)).length;
    // относительная ошибка; совпавшая цель не тянет поиск дальше (внутри допуска — 0)
    const f = targets.reduce((acc, t, i) => {
      const fit = fits[i]!;
      if (!Number.isFinite(fit.mean)) return acc + 1e6;
      if (matched(fit, t)) return acc;
      const e = (fit.mean - t.target) / Math.max(Math.abs(t.target), 1e-9);
      return acc + e * e;
    }, 0);
    return { f, fits, hits };
  };
  /*
   * Ревью У11 (MED): принимать шаг только по сумме ошибок — значит позволять поиску «разлюбить»
   * уже совпавшую цель (совпавшая весит 0 и ничего не защищает). Порядок: сначала больше совпавших
   * целей, при равенстве — меньше ошибка несовпавших.
   */
  const better = (a: { f: number; hits: number }, b: { f: number; hits: number }): boolean => a.hits > b.hits || (a.hits === b.hits && a.f < b.f);
  const build = (u: number[]): SandboxNet => free.reduce((n, p, i) => withCal(n, p.path, p.lo + u[i]! * (p.hi - p.lo)), net);
  const clamp = (x: number) => Math.min(1, Math.max(0, x));

  const base = score(probe);
  let u = free.map((p) => clamp((p.base - p.lo) / (p.hi - p.lo)));
  // стартовая точка — база (она внутри вилки или прижата к краю); её оценка — уже сделанный прогон
  let best = base;
  if (free.some((p, i) => p.lo + u[i]! * (p.hi - p.lo) !== p.base)) {
    best = score(await run(build(u)));
    evals++;
  }
  let step = 0.25;
  // ⚠ `evals < budget` здесь дублирует проверку внутреннего цикла (мутация «убрать» эквивалентна —
  // поведение то же); оставлено, чтобы граница бюджета читалась в условии самого поиска
  while (step >= 1 / 128 && evals < budget && best.f > 0) {
    let improved = false;
    for (let i = 0; i < free.length && evals < budget; i++) {
      for (const dir of [1, -1]) {
        const v = clamp(u[i]! + dir * step);
        if (v === u[i]) continue;
        const cand = [...u]; cand[i] = v;
        // целочисленное число (приборы) может не сдвинуться — такой шаг не тратит прогон
        if (calValue(build(cand), free[i]!.path) === calValue(build(u), free[i]!.path)) continue;
        const s = score(await run(build(cand)));
        evals++;
        if (better(s, best)) { best = s; u = cand; improved = true; break; }
        if (evals >= budget) break;
      }
    }
    if (!improved) step /= 2;
  }

  /*
   * Пункт 1 (сдвиг клиента): фаза 2 — СЦЕПЛЕННЫЕ числа. Замер 09.11: цели lag.p50 и lag.over:3 при подгонке
   * lateShift и lateScale — p50 = shift + scale·m зависит от обоих; фаза 1 «совпала» по p50 и застряла: любой шаг
   * по одной координате ломал совпавшую цель (правило «сначала больше совпавших»), а цель over:3 оставалась мимо.
   * Двигаться нужно вдоль гребня — по диагонали (замок: мутация «без диагоналей» роняет живую калибровку). Ошибка
   * фазы 2 у совпавшей цели не обнуляется — НЕСУЩЕЕ (ревью e276393: мутация «обнулять» проваливает 6 из 12
   * сочетаний сидов; тест держит два сочетания).
   * Фаза 2 включается только если фаза 1 не свела все цели, чисел ≥ 2 и хоть одно не упёрлось в край вилки (ревью
   * e276393 L1: в углу куба фаза 2 жгла весь бюджет без пользы); диагонали — первыми; идёт по сумме квадратов ошибок ВСЕХ целей
   * в единицах допуска (нет допуска — 0.1% цели) по координатам и парам (±,±). Итог берётся, только если он лучше
   * фазы 1 по прежнему правилу (`better`) — совпавшую цель фаза 2 не отдаёт (замок ревью У11 держится).
   */
  if (best.hits < targets.length && free.length >= 2 && evals < budget && u.some((x) => x > 0 && x < 1)) {
    const unit = targets.map((t) => Math.max(t.tol ?? 0, Math.abs(t.target) * 1e-3, 1e-9));
    const ls = (fits: readonly MetricFit[]): number => fits.reduce((a, fit, i) => a + (Number.isFinite(fit.mean) ? ((fit.mean - targets[i]!.target) / unit[i]!) ** 2 : Infinity), 0);
    const dirs: number[][] = [];
    // диагонали — первыми: осевые направления фаза 1 уже прошла (ревью e276393 L1)
    for (let i = 0; i < free.length; i++) for (let j = i + 1; j < free.length; j++) {
      for (const [a, b] of [[1, 1], [1, -1], [-1, 1], [-1, -1]] as const) { const v = free.map(() => 0); v[i] = a; v[j] = b; dirs.push(v); }
    }
    for (let i = 0; i < free.length; i++) for (const d of [1, -1]) { const v = free.map(() => 0); v[i] = d; dirs.push(v); }
    let w = u; let cur = ls(best.fits);
    const valuesAt = (x: number[]): string => JSON.stringify(free.map((p) => calValue(build(x), p.path)));
    let step2 = 0.25;
    while (step2 >= 1 / 128 && evals < budget && best.hits < targets.length) {
      let moved = false;
      for (const d of dirs) {
        if (evals >= budget) break;
        const cand = w.map((x, i) => clamp(x + d[i]! * step2));
        if (valuesAt(cand) === valuesAt(w)) continue;
        const s = score(await run(build(cand)));
        evals++;
        if (better(s, best)) { best = s; u = cand; }
        const l = ls(s.fits);
        // удачное направление — первым в следующем круге: вдоль гребня идём им же, а не перебором всех заново
        if (l < cur) { cur = l; w = cand; moved = true; dirs.splice(dirs.indexOf(d), 1); dirs.unshift(d); break; }
      }
      if (!moved) step2 /= 2;
    }
  }

  const fittedNet = build(u);
  const params: CalParam[] = free.map((p, i) => {
    const fitted = calValue(fittedNet, p.path)!;
    const eps = (p.hi - p.lo) * 1e-9;
    return { path: p.path, mark: p.mark, base: p.base, lo: p.lo, hi: p.hi, fitted, atBound: fitted <= p.lo + eps ? 'lo' : fitted >= p.hi - eps ? 'hi' : null };
  });
  // метка числа остаётся допущением; источник дописан — видно, что число подогнано, а не замерено
  const note = `подогнано калибровкой к ${targets.map((t) => `${t.metric}=${t.target}`).join(', ')}`;
  /*
   * П1.6: след подгонки — у каждого изменённого числа (и у доли, перенормированной вслед за подогнанной соседкой:
   * раньше она менялась молча и теряла источник) запись «подгонка: было → стало», прежняя метка — в `was`.
   */
  const fittedPaths = new Set(params.map((p) => p.path));
  const carried = carryMarks(net, fittedNet, 'calibration', note, (path) => {
    if (fittedPaths.has(path)) return note;
    const e = edgePathOf(path);
    const by = e === null ? undefined : params.find((p) => edgePathOf(p.path)?.from === e.from);
    return by !== undefined ? `перенормировано вслед за ${by.path} (${note})` : undefined;
  });
  const outNet: SandboxNet = { ...carried, params: { ...(carried.params ?? {}) } };
  for (const p of params) {
    const prev = outNet.params![p.path];
    if (prev === undefined) continue;
    // прежний свободный текст источника + запись подгонки (как до П1.6: «со слов старшего; подогнано калибровкой …»)
    // ревью П1.6 (LOW-10): источник из следа — только если след дописан ЭТИМ шагом; иначе вернулся бы источник
    // прошлого шага к числу, которое подгонка не сдвинула
    const last = prev.trail?.[prev.trail.length - 1];
    const grew = last !== undefined && last !== net.params?.[p.path]?.trail?.at(-1); // по записи, не по длине: след обрезается до TRAIL_MAX
    const was = grew ? last.was.source : prev.source;
    outNet.params![p.path] = { ...prev, source: `${was ? `${was}; ` : ''}${note}`.slice(0, 200) };
  }
  const rows = targets.map((t, i) => ({ ...t, base: base.fits[i]!, fitted: best.fits[i]!, matched: matched(best.fits[i]!, t) }));
  return { status: rows.every((r) => r.matched) ? 'matched' : 'partial', params, targets: rows, evals, net: outNet, ...(warnings.length > 0 ? { warnings } : {}) };
}
