/**
 * Ф51-Б3 — ОТКУДА неопределённость, а не только ГДЕ долго.
 *
 * ── Три РАЗНЫХ вопроса, которые до сих пор сливались в один ──────────────────
 *
 * `StationMetrics.delayContribution` отвечает ровно на один вопрос: ГДЕ КОПИТСЯ
 * ОЖИДАНИЕ. Это вопрос про УРОВЕНЬ. Из него не следует ни второй вопрос, ни
 * третий, и подмена одного другим — самая дорогая ошибка чтения отчёта:
 *
 *  1. ГДЕ ДОЛГО      → `delayContribution` (сумма ожиданий на узле).
 *  2. ЧТО ДВИГАЕТ РЕЗУЛЬТАТ → торнадо: на сколько процентов изменится итог, если
 *     параметр сдвинуть на процент (`tornado`). Это вопрос про ПРОИЗВОДНУЮ, и
 *     максимум производной не обязан стоять там же, где максимум уровня.
 *  3. КТО ИСТОЧНИК РАЗБРОСА → разложение дисперсии итога по узлам
 *     (`decomposeVariance`). Это вопрос про ВТОРОЙ МОМЕНТ, и он тоже свой.
 *
 * Замер сцены `DIVERGENT_SCENE` (см. `sensitivity.test.ts`) показывает все три
 * ответа РАЗНЫМИ узлами на одной сети — иначе фаза не имела бы смысла.
 *
 * ── Почему эластичность считается ПРОГОНОМ, а не производной ─────────────────
 *
 * Закрытых форм для этих сетей нет (в этом весь проект: Кингман — приближение и
 * только для одного узла). Поэтому δрезультат/δпараметр берётся ЧЕСТНО: сеть со
 * сдвинутым параметром прогоняется движком.
 *
 * ── CRN обязателен, иначе эффект тонет в шуме ────────────────────────────────
 *
 * Движок выводит субсиды как `hashSeed(root, rep, nodeId, поток)` (`sim.ts`).
 * Значит при ОДНОМ корневом сиде и ОДНИХ индексах репликаций сдвинутая сеть
 * получает ТЕ ЖЕ потоки случайности, что и база: разность «сдвиг вверх минус
 * сдвиг вниз» считается ПО РЕПЛИКАЦИИ и только потом усредняется — тот же
 * приём, что в `scenarios.ts` (парные разности на общих сидах).
 *
 * ⚠ Граница честности CRN НАЗЫВАЕТСЯ ЗАМЕРОМ, А НЕ ДОГАДКОЙ. Напрашивается
 * рассуждение «на приборах и буфере порядок потребления потоков плывёт, значит
 * выигрыш меньше, чем на τ/cv/λ». Ревью Ф51-Б3 его ПРОВЕРИЛО и ОПРОВЕРГЛО:
 * лучшим рычагом сети по выигрышу CRN оказался как раз буфер (×63.5), а худшими
 * — два τ/cv (×1.8). Поэтому выигрыш теперь МЕРЯЕТСЯ на каждом рычаге
 * (`TornadoEntry.crnGain`, оценка без единого лишнего прогона — см. `crnGainOf`),
 * а умозрительная метка strong/weak удалена. Подробности и таблица замера — над
 * `listSensitivityParams`.
 *
 * ── Сопоставимость параметров РАЗНОЙ РАЗМЕРНОСТИ ─────────────────────────────
 *
 * λ измеряется в 1/время, τ — во времени, cv безразмерен, приборы — штуки.
 * Складывать их сдвиги нельзя. Сопоставимость достигается ДВУМЯ шагами:
 *
 *  (а) КАЖДЫЙ параметр двигается на ОДНУ И ТУ ЖЕ ОТНОСИТЕЛЬНУЮ величину
 *      (`shift`, дефолт ±10 %), а не на «плюс единицу»;
 *  (б) отклик нормируется на базовое значение метрики, и в отчёт идёт
 *      БЕЗРАЗМЕРНАЯ эластичность E = (Δy/ȳ) / (Δθ/θ) — «на сколько процентов
 *      изменится итог, если параметр изменить на процент».
 *
 * ⚠ Целочисленные параметры (приборы, буфер) округляются, и фактический сдвиг
 * получается НЕ равным номинальному: 1 прибор нельзя сдвинуть на 10 %. Поэтому
 * делится на ФАКТИЧЕСКИЙ сдвиг (`relUp`/`relDown`), а сам факт округления
 * помечается флагом `rounded` — ранг такого параметра получен на другом плече,
 * и молчать об этом нельзя.
 *
 * ⚠ И всё равно: РАНГ ЗАДАЁТСЯ РАЗМЕРОМ СДВИГА. При ±1 % и ±30 % порядок может
 * отличаться (сети нелинейны, вблизи ρ→1 особенно). Величина `shift` печатается
 * в отчёте и в подписи UI — рейтинг без неё не имеет смысла.
 */
import { type RunResult } from '@ops/core';
import { replicateReps } from './replicate-hook.js'; // U3-П12 (Б-845): пул повторов CLI, числа те же
import { tCritical95 } from '@ops/analytic';
import { QUANTILES_CV_DEAD, TAG_LABEL, deadCvProblem, edgePath, edgePathOf, extraParamOf, lateParamOf, paramValue, presenceMean, rangeProblem, shareLeverProblem, withParam, type ParamMark } from './param-marks.js';
import { originOf, tagOf } from './origin.js';
import {
  toNetworkCfg, validateSandbox, estimateEventCount,
  SANDBOX_SRC, SANDBOX_SINK,
  type SandboxNet, type SandboxStation,
} from './sandbox.js';

/* ═══════════════════════ 0. метрики ═══════════════════════ */

export type SensMetricId = 'leadMean' | 'leadP95' | 'throughput' | 'Lsystem';

export interface SensMetricDef {
  id: SensMetricId;
  label: string;
  /** «меньше — лучше»: нужно только для словесной части вердикта */
  lowerIsBetter: boolean;
  pick: (r: RunResult) => number;
}

export const SENS_METRICS: readonly SensMetricDef[] = [
  { id: 'leadMean', label: 'среднее время в системе', lowerIsBetter: true, pick: (r) => r.leadMean },
  { id: 'leadP95', label: 'p95 времени в системе', lowerIsBetter: true, pick: (r) => r.leadP95 },
  { id: 'throughput', label: 'пропускная способность', lowerIsBetter: false, pick: (r) => r.throughput },
  { id: 'Lsystem', label: 'среднее число в системе', lowerIsBetter: true, pick: (r) => r.Lsystem },
];

export function sensMetric(id: SensMetricId): SensMetricDef {
  const m = SENS_METRICS.find((x) => x.id === id);
  if (!m) throw new Error(`sensMetric: неизвестная метрика «${id}»`);
  return m;
}

/* ═══════════════════════ 1. параметры сети ═══════════════════════ */

/** W4b (М4): `presence` — присутствие человека пула в смене (`person.<id>.presence`, id рычага = путь метки). */
export type SensParamKind = 'lambda' | 'sourceCv' | 'tau' | 'cv' | 'servers' | 'buffer' | 'route' | 'presence';

/**
 * Один «рычаг» сети. Заблокированные рычаги в список ВХОДЯТ (с причиной):
 * пустое место в торнадо читается как «этот параметр не важен», а на деле он
 * может быть просто не сдвигаемым — и это другой ответ.
 */
export interface SensParam {
  /** стабильный ключ: `SRC.lambda`, `S1.tau`, `S1>S2.route` */
  id: string;
  label: string;
  kind: SensParamKind;
  /** узел-владелец (для сравнения с `delayContribution`) */
  nodeId: string;
  value: number;
  /** непустая строка = двигать нельзя, и вот почему */
  blocked?: string;
  /**
   * Аудит 41217ee (MED-3): доля 0 с вилкой — относительный сдвиг от нуля не определён, но перебор её считает;
   * торнадо «по вилкам» двигает её АБСОЛЮТНО до края вилки (`withParam`): размах есть, эластичности нет.
   */
  absolute?: true;
}

/** Целочисленные рычаги: их нельзя сдвинуть на произвольный процент. */
const INT_KINDS: ReadonlySet<SensParamKind> = new Set<SensParamKind>(['servers', 'buffer']);

export function isIntegerParam(kind: SensParamKind): boolean {
  return INT_KINDS.has(kind);
}

/**
 * ⚠ ЗДЕСЬ БЫЛА ФУНКЦИЯ `crnStrengthOf(kind)`, ДЕЛИВШАЯ РЫЧАГИ НА strong/weak
 * ПО ВИДУ. Она УДАЛЕНА ревью Ф51-Б3 (H-4), потому что ЗАМЕР её опроверг.
 *
 * Рассуждение было такое: τ и cv меняют длину обслуживания, но розыгрыш всё
 * равно один на заявку, поэтому нумерация не сбивается («strong»); приборы,
 * буфер и доли меняют, КТО и КОГДА попадёт на обслуживание («weak»). Звучит
 * убедительно — и не соответствует действительности.
 *
 * ЗАМЕР (выигрыш = SE эластичности на независимых сидах / SE на общих; сцена
 * SRC→A(буфер 20)→{B 0.6, C 0.4}→SINK, R=10, seed=42, 11 подвижных рычагов):
 *
 *   «weak»   A.buffer      ×63.5   ← ЛУЧШИЙ рычаг сети носил подпись «CRN слабый»
 *   «strong» B.cv          ×46.4
 *   «strong» B.tau         ×33.8
 *   «strong» A.cv          ×20.8
 *   «strong» SRC.cv        ×17.3
 *   «strong» A.tau         ×7.4
 *   «strong» SRC.lambda    ×2.6
 *   «weak»   A>B.route     ×2.0
 *   «weak»   A>C.route     ×1.9
 *   «strong» C.tau         ×1.8
 *   «strong» C.cv          ×1.8   ← ХУДШИЙ рычаг сети носил подпись «CRN сильный»
 *
 * Средний выигрыш «слабых» 22.5 против 16.5 у «сильных»: метка не просто
 * бесполезна, она смотрит В ДРУГУЮ СТОРОНУ. На `divergentScene` то же самое:
 * «weak» FRAGILE.servers ×2.1 неотличим от «strong» FRAGILE.tau ×1.8, а «weak»
 * FRAGILE>SINK.route даёт ×0.66 — там CRN РЕАЛЬНО ХУЖЕ независимых сидов, и
 * старая подпись «слабый» не отличала «слабый» от «вредный».
 *
 * Собственный замок блока мерил ОДИН рычаг (FRAGILE.tau, ×2.65) и обобщал его
 * на таксономию из шести видов — ровно тот вид пруфа, который проект запрещает.
 *
 * Замена — `TornadoEntry.crnGain`: ИЗМЕРЕННЫЙ выигрыш, см. `pairedElasticity`.
 * Врущая подпись хуже отсутствующей, а измеренная лучше обеих.
 */

const stationLabel = (st: SandboxStation): string => (st.label ? `${st.id} «${st.label}»` : st.id);

/**
 * Ф54-cls: «доля этого ребра ни на что не влияет».
 *
 * Так бывает, когда узел размечен по классам и КАЖДОМУ классу доступен ровно
 * один выход: движок в этом случае не разыгрывает ребро вовсе (`pickEdge`
 * возвращает единственное доступное, не трогая ГСЧ), и сдвиг `prob` даёт
 * бит-в-бит тот же прогон.
 */
function classRouteDead(net: SandboxNet, st: SandboxStation): boolean {
  if (!st.out.some((e) => e.classes !== undefined)) return false;
  const classes = net.source.classes ?? [];
  if (classes.length === 0) return false;
  // рычаг честен, если хоть один класс реально выбирает между двумя доступными рёбрами
  return !classes.some(
    (c) => st.out.filter((e) => (e.classes === undefined || e.classes.includes(c.id)) && e.prob > 0).length >= 2,
  );
}

/**
 * Все рычаги сети — и подвижные, и заблокированные.
 * Порядок стабилен: источник, затем станции в порядке сети.
 */
export function listSensitivityParams(net: SandboxNet): SensParam[] {
  const out: SensParam[] = [];
  const src = net.source;
  const profiled = src.profile !== undefined;

  out.push({
    id: `${SANDBOX_SRC}.lambda`,
    label: 'λ источника',
    kind: 'lambda',
    nodeId: SANDBOX_SRC,
    value: src.lambda,
    ...(profiled
      ? { blocked: 'λ задана профилем λ(t): среднее — только ориентир, сдвигать его нечестно' }
      : src.lambda > 0 ? {} : { blocked: 'λ = 0: относительный сдвиг от нуля не определён' }),
  });
  out.push({
    id: `${SANDBOX_SRC}.cv`,
    label: 'cv источника',
    kind: 'sourceCv',
    nodeId: SANDBOX_SRC,
    value: src.cv,
    ...(profiled
      ? { blocked: 'при профиле λ(t) cv источника не действует (NSPP задаёт разброс сам)' }
      : src.cv > 0 ? {} : { blocked: 'cv = 0: относительный сдвиг от нуля не определён (поток детерминирован)' }),
  });

  for (const st of net.stations) {
    out.push({
      id: `${st.id}.tau`,
      label: `τ ${stationLabel(st)}`,
      kind: 'tau',
      nodeId: st.id,
      value: st.serviceMean,
      ...(st.serviceMean > 0 ? {} : { blocked: 'τ = 0: относительный сдвиг от нуля не определён' }),
    });
    out.push({
      id: `${st.id}.cv`,
      label: `cv ${stationLabel(st)}`,
      kind: 'cv',
      nodeId: st.id,
      value: st.serviceCv,
      // ревью слияния U1 (M1): при форме по квантилям cv мёртв — сдвиг дал бы «нулевой эффект», а не знание
      ...(st.shape === 'quantiles'
        ? { blocked: QUANTILES_CV_DEAD }
        : st.serviceCv > 0
          ? {}
          : { blocked: 'cv = 0: относительный сдвиг от нуля не определён (обслуживание детерминировано)' }),
    });
    out.push({
      id: `${st.id}.servers`,
      label: `приборы ${stationLabel(st)}`,
      kind: 'servers',
      nodeId: st.id,
      value: st.servers,
      ...(st.staffedBy === 'pool'
        ? { blocked: 'станция берёт людей из пула: собственных приборов у неё нет' }
        : st.staffing !== undefined
          ? { blocked: 'у станции расписание смен: число приборов задаётся ступенями, а не полем' }
          : {}),
    });
    out.push({
      id: `${st.id}.buffer`,
      label: `буфер ${stationLabel(st)}`,
      kind: 'buffer',
      nodeId: st.id,
      value: st.inputCap ?? Number.POSITIVE_INFINITY,
      ...(st.inputCap === undefined
        ? { blocked: 'буфер ∞: относительный сдвиг бесконечности не определён (задай ёмкость)' }
        : {}),
    });
    if (st.out.length >= 2) {
      // аудит 41217ee (MED-4): два ребра в одну цель давали ДВА рычага с одним id (и сдвиг Σ = 1.4) — рычаг один на цель
      const seen = new Set<string>();
      for (const e of st.out) {
        if (seen.has(e.to)) continue;
        seen.add(e.to);
        const rest = st.out.reduce((a, x) => a + (x.to === e.to ? 0 : x.prob), 0);
        /*
         * аудит 41217ee (MED-2): доли по типам заявок / меткам пути / окна времени — выход разыгрывается не по `prob`,
         * сдвиг давал эластичность 0 и «неопределённость 0». Тот же текст, что у отказа перебора (`shareLeverProblem`).
         */
        const lever = shareLeverProblem(net, edgePath(st.id, e.to));
        out.push({
          id: `${st.id}>${e.to}.route`,
          label: `доля ${st.id}→${e.to}`,
          kind: 'route',
          nodeId: st.id,
          value: e.prob,
          /*
           * 🔴 Ф54-cls (найдено независимым ревью): рычаг доли выдавался и на
           * рёбрах, закрытых по классу. Замер ревьюера: сдвиг доли ПРИЁМ→FAST с
           * 0.5 до 0.7 дал результат БИТ-В-БИТ тот же (TH 1.2003, p95 3.7397),
           * потому что каждому классу доступно ровно одно ребро и розыгрыш
           * вообще не происходит. Торнадо тратил R·2 прогонов на пустышку и
           * ставил её в рейтинг рядом с настоящими рычагами.
           *
           * Блокируется не «есть classes», а именно случай «у каждого типа
           * здесь один выход»: пока хоть один класс выбирает между двумя
           * доступными рёбрами, доля работает и рычаг честен.
           */
          ...(lever !== null ? { blocked: lever } : e.prob > 0 && rest > 0
            ? (classRouteDead(net, st)
              ? { blocked: 'ребро закрыто по классу заявки, и каждому типу здесь доступен ровно один выход: доля не разыгрывается вовсе' }
              : {})
            : { blocked: 'долю нельзя двигать: она нулевая или все остальные рёбра нулевые (нечего перераспределять)' }),
        });
      }
    }
  }
  /*
   * W4b (М4, сквозная проверка private reference case 24.11): присутствие людей пула — 92 % ожидания на private reference case («никого нет в
   * смене»), а рычагов у торнадо не было: «что измерить» и «держится» его не видели. Рычаг — только у тех, чьё
   * расписание задаёт вероятность «на месте» (иначе числа нет). Сдвиг — среднего по часам смен (форма сохраняется).
   */
  for (const r of net.resources ?? []) {
    const p = presenceMean(r.staffing);
    if (p === undefined) continue;
    out.push({ id: `person.${r.id}.presence`, label: `присутствие ${r.label?.trim() ? `${r.id} «${r.label.trim()}»` : r.id}`, kind: 'presence', nodeId: r.id, value: p });
  }
  return out;
}

/* ═══════════════════════ 2. сдвиг параметра ═══════════════════════ */

export type ShiftResult =
  | { ok: true; net: SandboxNet; actualRel: number; rounded: boolean }
  | { ok: false; reason: string };

/**
 * Плечо засчитывается, только если ФАКТИЧЕСКИЙ сдвиг набрал хотя бы половину
 * запрошенного. Иначе получается тихая подмена: доля 0.995 при запросе +10 %
 * упирается в единицу и сдвигается на +0.5 %, а центральная разность делится на
 * почти целый размах — и «двустороннее» плечо на деле измеряет только нижнее.
 * Лучше честно объявить плечо несостоявшимся и посчитать одностороннюю оценку.
 */
export const MIN_ARM_FRACTION = 0.5;

const cloneStations = (net: SandboxNet): SandboxStation[] => net.stations.map((s) => ({ ...s, out: s.out.map((e) => ({ ...e })) }));

/**
 * Сдвиг ОДНОГО параметра на относительную величину `rel` (0.1 = +10 %).
 * Возвращает ФАКТИЧЕСКИЙ относительный сдвиг: у целочисленных рычагов он не
 * равен запрошенному, и делить эластичность надо именно на фактический.
 */
export function shiftParam(net: SandboxNet, paramId: string, rel: number): ShiftResult {
  if (!Number.isFinite(rel) || rel === 0) return { ok: false, reason: `сдвиг ${rel} не имеет смысла` };
  const param = listSensitivityParams(net).find((p) => p.id === paramId);
  if (!param) return { ok: false, reason: `параметр «${paramId}» в этой сети не найден` };
  if (param.blocked !== undefined) return { ok: false, reason: param.blocked };

  /** целочисленный сдвиг: округление + гарантия РЕАЛЬНОГО движения хотя бы на 1 */
  const intTarget = (value: number, min: number): number | null => {
    let next = Math.round(value * (1 + rel));
    if (next === value) next = value + (rel > 0 ? 1 : -1);
    if (next < min) return null;
    return next;
  };

  switch (param.kind) {
    case 'lambda': {
      const v = net.source.lambda * (1 + rel);
      return { ok: true, net: { ...net, source: { ...net.source, lambda: v } }, actualRel: rel, rounded: false };
    }
    case 'sourceCv': {
      const v = net.source.cv * (1 + rel);
      return { ok: true, net: { ...net, source: { ...net.source, cv: v } }, actualRel: rel, rounded: false };
    }
    case 'tau':
    case 'cv': {
      const stations = cloneStations(net);
      const st = stations.find((s) => s.id === param.nodeId);
      if (!st) return { ok: false, reason: `станция «${param.nodeId}» исчезла` };
      if (param.kind === 'tau') st.serviceMean = st.serviceMean * (1 + rel);
      else st.serviceCv = st.serviceCv * (1 + rel);
      return { ok: true, net: { ...net, stations }, actualRel: rel, rounded: false };
    }
    case 'servers': {
      const stations = cloneStations(net);
      const st = stations.find((s) => s.id === param.nodeId);
      if (!st) return { ok: false, reason: `станция «${param.nodeId}» исчезла` };
      const next = intTarget(st.servers, 1);
      if (next === null) return { ok: false, reason: 'прибор уже один: вниз двигать некуда (нулевой мощности не бывает)' };
      const actual = (next - st.servers) / st.servers;
      st.servers = next;
      return { ok: true, net: { ...net, stations }, actualRel: actual, rounded: Math.abs(actual - rel) > 1e-9 };
    }
    case 'buffer': {
      const stations = cloneStations(net);
      const st = stations.find((s) => s.id === param.nodeId);
      if (!st || st.inputCap === undefined) return { ok: false, reason: `у станции «${param.nodeId}» нет конечного буфера` };
      const next = intTarget(st.inputCap, 1);
      if (next === null) return { ok: false, reason: 'буфер уже 1: вниз двигать некуда' };
      const actual = (next - st.inputCap) / st.inputCap;
      st.inputCap = next;
      return { ok: true, net: { ...net, stations }, actualRel: actual, rounded: Math.abs(actual - rel) > 1e-9 };
    }
    case 'route': {
      const [from, to] = param.id.replace(/\.route$/, '').split('>');
      const stations = cloneStations(net);
      const st = stations.find((s) => s.id === from);
      if (!st) return { ok: false, reason: `станция «${from ?? '?'}» исчезла` };
      const edge = st.out.find((e) => e.to === to);
      if (!edge) return { ok: false, reason: `ребро ${from}→${to} исчезло` };
      const total = st.out.reduce((a, e) => a + e.prob, 0);
      const restOld = total - edge.prob;
      if (!(restOld > 0)) return { ok: false, reason: 'остальные рёбра нулевые: перераспределять нечего' };
      /*
       * Доля живёт в симплексе: подняли одно ребро — обязаны опустить остальные,
       * иначе сумма перестанет быть 1 и валидатор сети отвергнет сдвиг. Остальные
       * рёбра ужимаются ПРОПОРЦИОНАЛЬНО — это единственный способ не внести
       * посторонний эффект (иначе часть отклика была бы от произвольного выбора,
       * какое ребро подвинуть за компанию).
       */
      const rawNew = edge.prob * (1 + rel);
      const capped = Math.min(Math.max(rawNew, 1e-6), total - 1e-6);
      const scale = (total - capped) / restOld;
      for (const e of st.out) e.prob = e.to === to ? capped : e.prob * scale;
      const actual = (capped - param.value) / param.value;
      return { ok: true, net: { ...net, stations }, actualRel: actual, rounded: Math.abs(actual - rel) > 1e-9 };
    }
    case 'presence': {
      // вероятность не выше 1: плечо вверх упирается в «всегда на месте» — фактический сдвиг назван (MIN_ARM_FRACTION)
      const target = Math.min(1, param.value * (1 + rel));
      if (!(target > 0)) return { ok: false, reason: 'присутствие 0 — человека нет вовсе (вероятность «на месте» нужна > 0)' };
      if (target === param.value) return { ok: false, reason: 'присутствие уже 1 (всегда на месте): вверх двигать некуда' };
      return { ok: true, net: withParam(net, param.id, target), actualRel: (target - param.value) / param.value, rounded: false };
    }
    default:
      return { ok: false, reason: `вид параметра «${String(param.kind)}» не поддержан` };
  }
}

/* ═══════════════════════ 3. бюджет прогонов ═══════════════════════ */

/**
 * Торнадо — это МНОГО прогонов: базовый набор + два плеча на КАЖДЫЙ параметр.
 * Стоимость в симуляциях: R·(2·P+1). На сети из 4 станций рычагов 22, и при
 * R=10 это 450 прогонов — вкладка замёрзнет, если не поставить гейт.
 *
 * Гейт стоит на СОБЫТИЯХ, а не на числе прогонов: прогон короткой сети и прогон
 * сети с рекуррентными петлями отличаются на порядки. Считаем по той же оценке,
 * что и `validateSandbox` (`estimateEventCount`), и требуем, чтобы ВЕСЬ торнадо
 * уложился в бюджет.
 *
 * Число 20 млн = 10 × `SANDBOX_EVENT_BUDGET` (2 млн на один прогон-набор).
 * ЗАМЕР, на котором оно выбрано (см. `sensitivity.test.ts` «бюджет назван
 * числом»): движок даёт ≈0.9–1.4 млн событий в секунду на этой машине, то есть
 * 20 млн ≈ 15–22 с непрерывного счёта. Это верхняя граница того, что человек
 * готов ждать, не считая вкладку зависшей.
 */
export const TORNADO_EVENT_BUDGET = 20_000_000;

/**
 * Второй гейт — по ЧИСЛУ РЫЧАГОВ. Событийный бюджет не спасает от сети из
 * 40 станций с крошечной λ: событий мало, а прогонов 1600, и накладные расходы
 * съедят вкладку. 16 рычагов = 4–5 станций; торнадо длиннее всё равно не
 * читается человеком (классические диаграммы обрезают на 10–15 полосах).
 */
export const TORNADO_MAX_PARAMS = 16;

/** Относительный сдвиг по умолчанию. ±10 % — компромисс, названный числом. */
export const TORNADO_DEFAULT_SHIFT = 0.10;

export interface SensRunCfg {
  seed: number;
  R: number;
  warmup: number;
  horizon: number;
  metric: SensMetricId;
  /** относительный сдвиг каждого параметра, дефолт `TORNADO_DEFAULT_SHIFT` */
  shift?: number;
  maxVisits?: number;
  /** ограничение на число рычагов; дефолт `TORNADO_MAX_PARAMS` */
  maxParams?: number;
  /**
   * Этап 1 (аудит 07.11): у параметра с вилкой в метке («замер / условно / интервью», мин–макс) плечи — ровно
   * его вилка, а не ±shift; ранг — по размаху итога внутри вилок («что сильнее двигает итог при том, что мы
   * про него знаем»). Без вилок — как раньше.
   */
  useRanges?: boolean;
  /**
   * П3 шаг 3.1: под лимит рычагов первыми — числа со слабой меткой («условно», «оценка эксперта», «не задано»): их
   * и мерить первыми. Ключ — ВНУТРИ прежней группы очереди (вилка вокруг числа / на краю / без вилки); порядок групп
   * и порядок равных — прежние. Без флага — как раньше (результаты существующих моделей не меняются).
   */
  markPriority?: boolean;
}

/** Вилка параметра торнадо из метки сети (`net.params`). */
export interface ParamRange { lo: number; hi: number; tag: ParamMark['tag'] }

/** Б1: путь числа сети для рычага торнадо; null — рычаг не из пяти чисел с происхождением (буфер, доля). */
export function originPathOf(p: SensParam): string | null {
  switch (p.kind) {
    case 'lambda': return 'source.lambda';
    case 'sourceCv': return 'source.cv';
    case 'tau': return `${p.nodeId}.serviceMean`;
    case 'cv': return `${p.nodeId}.serviceCv`;
    case 'servers': return `${p.nodeId}.servers`;
    // Б2: доля перехода `S1>S2.route` ↔ метка `S1.to.S2`
    case 'route': {
      const to = p.id.slice(p.nodeId.length + 1, -'.route'.length);
      return edgePath(p.nodeId, to);
    }
    case 'presence': return `person.${p.nodeId}.presence`;
    default: return null;
  }
}

/** Тег числа рычага — из общего «откуда число» (метка, а без неё — журнал). */
function markTagOf(net: SandboxNet, p: SensParam): ParamMark['tag'] | undefined {
  const path = originPathOf(p);
  return path === null ? undefined : originOf(net, path).tag;
}

/**
 * П3 шаг 3.1: число рычага со слабой меткой — «условно» (`assumed`), «не задано» (`gap`) или с источником «оценка
 * эксперта» (вид `analytics` в паспорте — `expert` в контракте), а также число без метки. Рычаг без пути метки
 * (буфер) — не слабый: о нём метка ничего не говорит.
 */
export function isWeakMark(net: SandboxNet, p: SensParam): boolean {
  const path = originPathOf(p);
  if (path === null) return false;
  const o = originOf(net, path);
  // без метки — то же, что «условно» (так его читает контракт: `meaningOf` → source `assumed`)
  return o.tag === undefined || o.tag === 'assumed' || o.tag === 'gap' || o.sources.some((s) => s.kind === 'analytics');
}

/** Путь метки → id рычага торнадо (у них разные имена одних и тех же чисел). */
export function markPathToParamId(path: string): string | null {
  // Б2: вилка доли перехода идёт в плечи рычага доли (сдвиг — `shiftParam`, остальные выходы ужимаются пропорционально)
  const e = edgePathOf(path);
  if (e !== null) return `${e.from}>${e.to}.route`;
  // W4b (М4): присутствие человека — id рычага совпадает с путём метки
  if (/^person\.[^.]+\.presence$/.test(path)) return path;
  const m =/^(.+)\.(lambda|cv|serviceMean|serviceCv|servers)$/.exec(path);
  if (m === null) return null;
  const [, owner, field] = m;
  if (owner === 'source') return field === 'lambda' ? `${SANDBOX_SRC}.lambda` : field === 'cv' ? `${SANDBOX_SRC}.cv` : null;
  if (field === 'serviceMean') return `${owner}.tau`;
  if (field === 'serviceCv') return `${owner}.cv`;
  if (field === 'servers') return `${owner}.servers`;
  return null;
}

/** Вилки меток сети по id рычагов торнадо; метки без мин и макс не входят. */
export function paramRanges(net: SandboxNet): Map<string, ParamRange> {
  const out = new Map<string, ParamRange>();
  for (const [path, mark] of Object.entries(net.params ?? {})) {
    if (mark.lo === undefined || mark.hi === undefined) continue;
    // аудит 41217ee: вилку, которую перебор не берёт (cv при профиле, неоднозначная / несдвигаемая доля), торнадо
    // тоже не прикладывает — она названа в `unusedRanges`
    if (rangeProblem(net, path, mark) !== null) continue;
    const id = markPathToParamId(path);
    // Б1 шаг 2: метка — через `tagOf` (поправленный «замер» в торнадо — «условно», не «(замер)»)
    // (у числа с меткой tagOf не бывает undefined — запасной ветки нет)
    if (id !== null) out.set(id, { lo: mark.lo, hi: mark.hi, tag: tagOf(net, path)! });
  }
  return out;
}

/**
 * Аудит 41217ee (MED-3): вилка метки, которую торнадо не приложил ни к одному рычагу. Раньше пропадала молча
 * (рычага нет — единственный выход шага; рычаг заблокирован; доля 0) — и «неопределённость» читалась полной.
 * `acts` — число действует на итог (неучтённая вилка делает сумму неточности «не менее»); false — не действует
 * или двигать нечестно (cv при профиле, люди из пула): такие названы, но нижней границей итог не делают (как и раньше).
 */
export interface UnusedRange { path: string; paramId: string | null; why: string; acts: boolean }

/** Доля 0 с годной вилкой: торнадо «по вилкам» двигает её абсолютно (`SensParam.absolute`). */
function absoluteEligible(p: SensParam, ranged: ReadonlyMap<string, ParamRange>): boolean {
  const r = ranged.get(p.id);
  return p.kind === 'route' && p.blocked !== undefined && p.value === 0 && r !== undefined && Math.max(r.lo, r.hi) > 0;
}

/**
 * Вилки меток, не попавшие в торнадо. `useRanges` — торнадо «по вилкам» (только он двигает долю 0 абсолютно).
 * Вилка-точка (мин = макс) ничего о разбросе не говорит — не называется (как в `rangeOf`).
 */
export function unusedRanges(net: SandboxNet, useRanges: boolean): UnusedRange[] {
  const out: UnusedRange[] = [];
  const levers = listSensitivityParams(net);
  const ranged = paramRanges(net);
  for (const [path, mark] of Object.entries(net.params ?? {})) {
    if (mark.lo === undefined || mark.hi === undefined || mark.lo === mark.hi) continue;
    const id = markPathToParamId(path);
    const rp = rangeProblem(net, path, mark);
    if (rp !== null) {
      // ревью e276393 L3: метка сдвига клиента без прихода по записи — мёртвая (о числе сети не говорит); вилка сдвига,
      // которую приложить нельзя (сдвиг у exponential/lognormal), на итог не действует — не «не менее»
      if (lateParamOf(path) !== null) {
        if (paramValue(net, path) === undefined) continue;
        out.push({ path, paramId: id, why: rp, acts: false });
        continue;
      }
      out.push({ path, paramId: id, why: rp, acts: !(path === 'source.cv' && net.source.profile !== undefined) && deadCvProblem(net, path) === null });
      continue;
    }
    /*
     * Пункт 1: сдвиг клиента (приход по записи). Рычага в торнадо нет сознательно: рычаги торнадо двигают число на
     * ±% от базы, а база сдвига — 0 ч (относительный сдвиг от нуля не определён), и торнадо меряет время прохода, а
     * не опоздание к плану (на него сдвиг действует через сдвиг прихода). Вилка честно уходит в перебор и калибровку;
     * число на итог действует — неучтённая вилка делает сумму неточности «не менее».
     */
    if (lateParamOf(path) !== null) {
      out.push({ path, paramId: null, why: 'сдвиг клиента: рычаг торнадо не заведён — вилка идёт в перебор и калибровку', acts: true });
      continue;
    }
    // ревью 532ba06 (M3): вилки ставок, типа заявок и единицы — у торнадо рычага нет; раньше пропадали молча
    if (/^person\.[^.]+\.rate$|^[^.]+\.rate$/.test(path)) {
      out.push({ path, paramId: null, why: 'ставка: на время прохода не действует (деньги) — торнадо по времени её не считает', acts: false });
      continue;
    }
    if (/^class\.[^.]+\.(?:serviceMean|share)$/.test(path)) {
      out.push({ path, paramId: null, why: 'тип заявок: рычага в торнадо нет — вилка идёт в перебор', acts: true });
      continue;
    }
    // Б-17/Б-95/Б-141 (U1 П3): дорога, поток класса по профилю, числа агента, скорость в пуле — рычага в торнадо нет;
    // вилка идёт в перебор и в переворот вердикта (`withParam`). Цена вызова агента — деньги, на время не действует
    const extra = extraParamOf(path);
    if (extra !== null) {
      if (paramValue(net, path) === undefined) continue;
      const money = (extra.kind === 'stAgent' || extra.kind === 'poolAgent') && extra.field === 'costPerCall';
      out.push({ path, paramId: null, why: money ? 'цена вызова агента: на время прохода не действует (деньги) — торнадо по времени её не считает' : 'рычага в торнадо нет — вилка идёт в перебор и в проверку «держится ли вывод»', acts: !money });
      continue;
    }
    if (path === 'costs.unitsPerWeek') {
      out.push({ path, paramId: null, why: 'единица времени: не число процесса — на время прохода не действует', acts: false });
      continue;
    }
    const lever = id === null ? undefined : levers.find((p) => p.id === id);
    // рычаг есть у каждого числа сети; нет — метка мёртвая (шага нет), о числе сети она не говорит (её снимет pruneMarks).
    // Доля без рычага (единственный выход) сюда не доходит: её вилку не перебрать — отказ выше (`rangeProblem`)
    if (lever === undefined) continue;
    if (lever.blocked === undefined) continue;
    if (absoluteEligible(lever, ranged)) {
      if (useRanges) continue;
      out.push({ path, paramId: id, why: 'доля 0: относительный сдвиг от нуля не определён — абсолютно до края вилки её двигает только торнадо «по вилкам»', acts: true });
      continue;
    }
    out.push({ path, paramId: id, why: `рычаг заблокирован: ${lever.blocked}`, acts: false });
  }
  return out;
}

/** Строка о вилках, которых торнадо не коснулся (пусто — таких нет). */
export function unusedRangeNote(u: { unusedRanges?: readonly UnusedRange[] }): string {
  const xs = u.unusedRanges ?? [];
  if (xs.length === 0) return '';
  const named = xs.slice(0, 3).map((x) => `${x.path} (${x.why})`).join('; ');
  const more = xs.length > 3 ? ` и ещё ${xs.length - 3}` : '';
  const acts = xs.some((x) => x.acts);
  return ` ⚠ Вилки без рычага в торнадо: ${named}${more}.${acts ? ' Их неточность в сумму не вошла — сумма неполная.' : ''}`;
}

export interface TornadoPlan {
  /** рычаги, которые реально пойдут в торнадо */
  params: SensParam[];
  /** рычаги, которые двигать нельзя — с причинами (в отчёт, не в тишину) */
  blocked: SensParam[];
  /** рычаги, отрезанные лимитом `maxParams` */
  dropped: SensParam[];
  /** число прогонов движка: R·(2P+1) */
  runs: number;
  /** оценка суммарного числа событий */
  events: number;
  /** непустая строка = торнадо не запускается, и вот почему (с числами) */
  refusal?: string;
}

/**
 * План и гейт. Отдельная функция, потому что отказ обязан быть ВИДЕН ДО того,
 * как вкладка встанет: «⛔ дорого» с числом полезнее, чем 40 секунд белого экрана.
 */
export function planTornado(net: SandboxNet, cfg: SensRunCfg): TornadoPlan {
  // этап 1: параметры с вилкой — первыми, иначе лимит рычагов отрезает именно их (порядок внутри групп прежний)
  const ranged = cfg.useRanges === true ? paramRanges(net) : new Map<string, ParamRange>();
  // аудит 41217ee (MED-3): доля 0 с вилкой — рычаг абсолютного сдвига до края вилки (как в переборе)
  const all = listSensitivityParams(net).map((p): SensParam => {
    if (!absoluteEligible(p, ranged)) return p;
    const { blocked: _b, ...rest } = p;
    return { ...rest, absolute: true };
  });
  const free = all.filter((p) => p.blocked === undefined);
  // ревью d2f0933: внутри группы с вилкой — от самой широкой (относительно числа), чтобы лимит резал узкие
  /*
   * ревью dd3ed54 / 9038832: очередь под лимит рычагов —
   *   0) вилка вокруг числа (по относительному разбросу, шире — раньше);
   *   1) вилка «на краю»: в неточность не идёт, но торнадо она нужна (плечо до края — «а если правда там»);
   *   2) рычаги без вилки — в прежнем порядке;
   *   3) вилка без плеч (точка, нет целого): торнадо по ней пусто — в самый конец (ревью 1e5f9b1).
   * Замер журнала, отрезанный лимитом, не теряется: splitUncertainty называет его, итог — «не менее» (H-3).
   */
  const rank = (p: SensParam): number => {
    const r = ranged.get(p.id);
    // W4b (М4): присутствие без вилки — раньше прочих рычагов без вилки: модель, где оно задано, ждёт «не в те часы»
    // (private reference case — 92 % ожидания), и лимит рычагов не должен резать именно его
    if (r === undefined) return p.kind === 'presence' ? 1.5 : 2;
    // доля 0 — число на краю вилки: как вилка «на краю»
    if (p.absolute === true) return 1;
    const g = rangeOf(net, p);
    if (g !== null && g.inside) return 0;
    // ревью 05edf2f: вилка без плеч (нулевая ширина, нет целого) торнадо ничего не даёт — место не занимает
    const arms = rangeArms(p.value, r, p.kind === 'servers');
    // ревью 1e5f9b1: плечо −1.5e-16 (0.1+0.2 против вилки 0.3…0.3) — не плечо
    return Math.abs(arms.down) > ARM_EPS || Math.abs(arms.up) > ARM_EPS ? 1 : 3;
  };
  const spread = (p: SensParam): number => {
    const g = rangeOf(net, p);
    return g !== null && g.inside ? g.sd / p.value : 0;
  };
  // П3 шаг 3.1: слабая метка (0) раньше сильной (1) — только с `markPriority`
  const weak = (p: SensParam): number => (cfg.markPriority === true && !isWeakMark(net, p) ? 1 : 0);
  const movable = [...free].sort((a, b) => rank(a) - rank(b) || weak(a) - weak(b) || (rank(a) === 0 ? spread(b) - spread(a) : 0));
  const blocked = all.filter((p) => p.blocked !== undefined);
  const cap = cfg.maxParams ?? TORNADO_MAX_PARAMS;
  const params = movable.slice(0, cap);
  const dropped = movable.slice(cap);
  const runs = cfg.R * (2 * params.length + 1);
  const perRun = cfg.R > 0 ? estimateEventCount(net, cfg.horizon, cfg.R) / cfg.R : 0;
  const events = perRun * runs;

  let refusal: string | undefined;
  if (!(cfg.R >= 2)) {
    refusal = `репликаций ${cfg.R}: парные разности и SE эластичности требуют R ≥ 2`;
  } else if (params.length === 0) {
    refusal = `подвижных параметров нет (${blocked.length} заблокировано) — двигать нечего`;
  } else if (events > TORNADO_EVENT_BUDGET) {
    refusal =
      `торнадо на ${params.length} рычагах × R=${cfg.R} даёт ~${Math.round(events).toLocaleString('ru-RU')} событий ` +
      `(бюджет ${TORNADO_EVENT_BUDGET.toLocaleString('ru-RU')}); снизь R/horizon/λ или число рычагов`;
  }
  return { params, blocked, dropped, runs, events, ...(refusal !== undefined ? { refusal } : {}) };
}

/* ═══════════════════════ 4. торнадо ═══════════════════════ */

export interface TornadoEntry {
  param: SensParam;
  /** фактический относительный сдвиг вниз (< 0) и вверх (> 0); NaN — плечо не удалось */
  relDown: number;
  relUp: number;
  /** причина, по которой плечо не удалось (NaN обязан называть причину) */
  downNote?: string;
  upNote?: string;
  /** средние метрики на плечах */
  yDown: number;
  yUp: number;
  /** БЕЗРАЗМЕРНАЯ эластичность (Δy/ȳ)/(Δθ/θ) — центральная, либо односторонняя */
  elasticity: number;
  /** SE эластичности по ПАРНЫМ (CRN) разностям */
  elasticitySe: number;
  /** |E| > t₉₅·SE — эффект отличим от шума прогона */
  significant: boolean;
  /** одностороннее плечо (второе заблокировано) */
  oneSided: boolean;
  /** сдвиг округлён (целочисленный рычаг) — ранг получен на другом плече */
  rounded: boolean;
  /**
   * ИЗМЕРЕННЫЙ выигрыш общих случайных чисел на этом рычаге (`crnGainOf`).
   * Пришёл на смену умозрительной метке `crnStrength`, которую замер опроверг.
   * NaN — мерить не из чего; < 1 — парность на этом рычаге ВРЕДИТ.
   */
  crnGain: number;
  /** абсолютный размах итога между плечами, в единицах метрики (классическая полоса) */
  swing: number;
  /** плечи взяты из вилки метки (этап 1), а не ±shift */
  range?: ParamRange;
  /** оговорка о вилке: база вне вилки, край вилки у целого числа совпал с базой */
  rangeNote?: string;
}

/**
 * Плечи по вилке (ревью 07.11). Плечо вниз — только к краю НИЖЕ базы, вверх — только к краю ВЫШЕ; если оба края
 * по одну сторону (база вне вилки, или мин = макс), плечо одно — до дальнего края, с оговоркой. У целых чисел
 * (люди) край округляется сам, чтобы плечо не уехало за вилку; совпал с базой — плеча нет (rel 0).
 */
export function rangeArms(base: number, range: { lo: number; hi: number }, integer: boolean): { down: number; up: number; note?: string } {
  // ревью cba0ad1: у целых — ближайшие целые ВНУТРИ вилки (как в калибровке), а не округление наружу
  let lo = integer ? Math.max(1, Math.ceil(Math.min(range.lo, range.hi))) : Math.min(range.lo, range.hi);
  let hi = integer ? Math.floor(Math.max(range.lo, range.hi)) : Math.max(range.lo, range.hi);
  if (integer && lo > hi) return { down: 0, up: 0, note: 'в вилке нет ни одного целого числа — двигать некуда; поправь вилку' };
  const rel = (x: number): number => x / base - 1;
  // ревью c7f592e: допуск float — и в исполнителе, не только в очереди (0.1+0.2 против 0.3 давало плечо 2e-16 и
  // «эластичность» шум/1e-16). Край, совпавший с базой, — это база.
  if (near(lo, base)) lo = base;
  if (near(hi, base)) hi = base;
  if (lo < base && hi > base) return { down: rel(lo), up: rel(hi) };
  if (lo >= base && hi > base) {
    return { down: 0, up: rel(hi), ...(lo > base ? { note: `база ${numText(base, integer)} ниже вилки — плечо одно, до верхнего края; поправь вилку или число` } : {}) };
  }
  if (hi <= base && lo < base) {
    return { down: rel(lo), up: 0, ...(hi < base ? { note: `база ${numText(base, integer)} выше вилки — плечо одно, до нижнего края; поправь вилку или число` } : {}) };
  }
  return { down: 0, up: 0, note: integer ? 'вилка у целого числа после округления совпала с базой — двигать некуда' : 'вилка совпала с базой — двигать некуда' };
}

export interface TornadoReport {
  metric: SensMetricId;
  metricLabel: string;
  shift: number;
  seed: number;
  R: number;
  warmup: number;
  horizon: number;
  baseMean: number;
  baseSe: number;
  /** значение метрики базовой сети ПО РЕПЛИКАЦИЯМ (сырьё для остальных блоков) */
  basePerRep: number[];
  /** сырые результаты базового прогона — из них считается разложение дисперсии */
  baseReps: RunResult[];
  entries: TornadoEntry[];
  blocked: SensParam[];
  dropped: SensParam[];
  runs: number;
  events: number;
  refusal?: string;
  /** аудит 41217ee (MED-3): вилки меток, которых торнадо не коснулся, — с причиной */
  unusedRanges?: UnusedRange[];
}

const meanOf = (xs: readonly number[]): number => (xs.length === 0 ? NaN : xs.reduce((a, b) => a + b, 0) / xs.length);

const sdOf = (xs: readonly number[]): number => {
  if (xs.length < 2) return NaN;
  const m = meanOf(xs);
  return Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / (xs.length - 1));
};

/**
 * Максимум по ЧИСЛОВОМУ ключу, устойчивый к NaN (ревью Ф51-Б3, M-4).
 *
 * Наивный `reduce` со сравнением `v > best` выбирает победителем ПЕРВЫЙ элемент,
 * если его ключ NaN: любое сравнение с NaN ложно, и ни один следующий кандидат
 * не может его сместить. Замер до починки: узел с NaN-долей объявлялся и
 * «источником разброса», и «узким местом», хотя единственный узел с настоящими
 * числами стоял рядом. Не-числа здесь ПРОПУСКАЮТСЯ: «не посчитано» не может
 * выиграть у посчитанного, а если не посчитан никто — ответ null, а не мусор.
 */
function maxByFinite<T>(xs: readonly T[], key: (x: T) => number): T | null {
  let best: T | null = null;
  let bestV = -Infinity;
  for (const x of xs) {
    const v = key(x);
    if (!Number.isFinite(v)) continue;
    if (best === null || v > bestV) { best = x; bestV = v; }
  }
  return best;
}

export interface PairedElasticity {
  /** безразмерная эластичность (Δy/ȳ)/(Δθ/θ) */
  elasticity: number;
  /** SE по парным (CRN) разностям */
  elasticitySe: number;
  /** |E| > t₉₅·SE — эффект отличим от шума прогона */
  significant: boolean;
  /** число пар, по которым посчитано */
  pairs: number;
  /**
   * ИЗМЕРЕННЫЙ выигрыш общих случайных чисел на ЭТОМ рычаге: во сколько раз SE
   * парной оценки у́же той, что дали бы независимые прогоны. NaN — мерить не из
   * чего (разностей нет вовсе). См. `crnGainOf`.
   */
  crnGain: number;
}

/**
 * ВЫИГРЫШ CRN, ИЗМЕРЕННЫЙ БЕЗ ЕДИНОГО ЛИШНЕГО ПРОГОНА.
 *
 * Тождество: Var(hi − lo) = Var(hi) + Var(lo) − 2·Cov(hi, lo). Если бы плечи
 * снимались на РАЗНЫХ сидах, ковариация была бы нулевой и разность имела бы
 * дисперсию Var(hi) + Var(lo). Значит отношение
 *     √(Var(hi) + Var(lo)) / SD(hi − lo)
 * и есть во сколько раз общие сиды сузили оценку — из ТЕХ ЖЕ чисел, что уже
 * посчитаны. Платить вторым набором прогонов (а это ещё R·2P симуляций и выход
 * за событийный бюджет) не нужно.
 *
 * ПРОВЕРКА ОЦЕНКИ ПЕРЕПРОГОНОМ (замер ревью Ф51-Б3): для каждого рычага двух
 * сцен выигрыш посчитан и этой формулой, и честным перепрогоном нижнего плеча
 * на трёх независимых сидах. Ранговая корреляция Спирмена = **0.991** на обеих
 * сценах (n=11 каждая), отношение оценок 0.81–1.07 на девяти рычагах из
 * одиннадцати. Расходится оценка только на рычагах-долях с обрезанным плечом
 * (A>B.route: ×2.04 против ×4.17) — там разности негауссовы, и обе оценки
 * шумны. Порядок рычагов формула воспроизводит, число — с точностью ±20 %.
 *
 * < 1 означает, что на ЭТОМ рычаге парность ВРЕДИТ (плечи антикоррелированы).
 * Это не гипотетика: `FRAGILE>SINK.route` на `divergentScene` даёт ×0.66.
 */
export function crnGainOf(hi: readonly number[], lo: readonly number[]): number {
  const n = Math.min(hi.length, lo.length);
  if (n < 2) return NaN;
  const d: number[] = [];
  for (let r = 0; r < n; r++) d.push(hi[r]! - lo[r]!);
  const sPaired = sdOf(d);
  const sIndep = Math.hypot(sdOf(hi.slice(0, n)), sdOf(lo.slice(0, n)));
  // разностей нет вовсе (мёртвый рычаг, побитово те же прогоны): 0/0 — не «×∞»,
  // а «сравнивать нечего», и это NaN, а не выдуманное число
  if (!(sPaired > 0) || !Number.isFinite(sIndep)) return NaN;
  return sIndep / sPaired;
}

/**
 * Оценка эластичности по ПАРНЫМ разностям — вынесена отдельно, потому что на
 * ней стоит вся защита от ЛОЖНЫХ СРАБАТЫВАНИЙ, и её надо уметь запереть без
 * прогона движка.
 *
 * `hi`/`lo` — значения метрики ПО РЕПЛИКАЦИЯМ на двух плечах, снятые на ОДНИХ
 * сидах; `span` — разность фактических относительных сдвигов (для одностороннего
 * плеча это просто сам сдвиг, а вторым массивом идёт база).
 *
 * Нормировка на ОБЩЕЕ `baseMean`, а не на пореплекационное значение: деление на
 * шумный знаменатель делает оценку отношением двух случайных величин и вносит
 * смещение, которого в парной схеме быть не должно.
 *
 * Порог значимости — t₉₅·SE (правило проекта, то же, что в сравнении сценариев).
 * SE = 0 при НУЛЕВЫХ разностях означает «эффекта нет ВООБЩЕ» (побитово те же
 * прогоны) — это НЕ значимость, а её отсутствие, и ветка `se > 0` обязательна.
 */
export function pairedElasticity(
  hi: readonly number[],
  lo: readonly number[],
  baseMean: number,
  span: number,
): PairedElasticity {
  const n = Math.min(hi.length, lo.length);
  if (!(n >= 2) || !Number.isFinite(baseMean) || baseMean === 0 || !Number.isFinite(span) || span === 0) {
    return { elasticity: NaN, elasticitySe: NaN, significant: false, pairs: n, crnGain: NaN };
  }
  const per: number[] = [];
  for (let r = 0; r < n; r++) per.push((hi[r]! - lo[r]!) / baseMean / span);
  const elasticity = meanOf(per);
  const sd = sdOf(per);
  const se = Number.isFinite(sd) ? sd / Math.sqrt(per.length) : NaN;
  const tCrit = tCritical95(per.length - 1);
  const significant = Number.isFinite(elasticity) && Number.isFinite(se) && se > 0
    ? Math.abs(elasticity) > tCrit * se
    : false;
  return { elasticity, elasticitySe: se, significant, pairs: n, crnGain: crnGainOf(hi, lo) };
}

function runNet(net: SandboxNet, cfg: SensRunCfg): RunResult[] {
  return replicateReps(toNetworkCfg(net), {
    seed: cfg.seed,
    R: cfg.R,
    warmup: cfg.warmup,
    horizon: cfg.horizon,
    ...(cfg.maxVisits !== undefined ? { maxVisits: cfg.maxVisits } : {}),
  });
}

/**
 * Торнадо. Прогоняет базу один раз и по два плеча на каждый подвижный рычаг.
 *
 * `onProgress` нужен только вкладке: R·(2P+1) прогонов — это секунды, и молчащий
 * интерфейс в это время неотличим от зависшего.
 */
export function runTornado(
  net: SandboxNet,
  cfg: SensRunCfg,
  onProgress?: (done: number, total: number, label: string) => void,
): TornadoReport {
  const metric = sensMetric(cfg.metric);
  const shift = Math.abs(cfg.shift ?? TORNADO_DEFAULT_SHIFT);
  const plan = planTornado(net, cfg);
  const head = {
    metric: cfg.metric,
    metricLabel: metric.label,
    shift,
    seed: cfg.seed,
    R: cfg.R,
    warmup: cfg.warmup,
    horizon: cfg.horizon,
    blocked: plan.blocked,
    dropped: plan.dropped,
    runs: plan.runs,
    events: plan.events,
    unusedRanges: unusedRanges(net, cfg.useRanges === true),
  };
  const errors = validateSandbox(net, { horizon: cfg.horizon, replications: cfg.R })
    .filter((i) => i.severity === 'error');
  const refusal = plan.refusal ?? (errors.length > 0
    ? `базовая сеть невалидна: ${errors.map((e) => (e.where ? `[${e.where}] ${e.text}` : e.text)).join('; ')}`
    : undefined);
  if (refusal !== undefined) {
    return {
      ...head, baseMean: NaN, baseSe: NaN, basePerRep: [], baseReps: [], entries: [], refusal,
    };
  }

  const ranges = cfg.useRanges === true ? paramRanges(net) : new Map<string, ParamRange>();
  const total = plan.params.length * 2 + 1;
  onProgress?.(0, total, 'база');
  const baseReps = runNet(net, cfg);
  const basePerRep = baseReps.map(metric.pick);
  const baseMean = meanOf(basePerRep);
  const baseSd = sdOf(basePerRep);
  const baseSe = Number.isFinite(baseSd) ? baseSd / Math.sqrt(basePerRep.length) : NaN;
  let done = 1;

  /*
   * Аудит 41217ee (MED-3): доля 0 с вилкой. Относительного сдвига от нуля нет — плечо одно, абсолютное, до верхнего
   * края вилки, тем же `withParam`, что у перебора (остальные выходы ужимаются пропорционально). Эластичности нет
   * (NaN, причина в `rangeNote`), есть размах от базы; значимость — по парным разностям с базой на тех же сидах.
   */
  const absoluteEntry = (param: SensParam, range: ParamRange): TornadoEntry => {
    const lo = Math.min(range.lo, range.hi);
    const hi = Math.max(range.lo, range.hi);
    onProgress?.(done, total, param.label);
    done++;
    const downNote = 'доля 0 — ниже некуда';
    onProgress?.(done, total, param.label);
    done++;
    let upNote: string | undefined;
    let per: number[] = [];
    try {
      const shifted = withParam(net, originPathOf(param)!, hi);
      const issues = validateSandbox(shifted, { horizon: cfg.horizon, replications: cfg.R }).filter((i) => i.severity === 'error');
      if (issues.length > 0) upNote = `сдвинутая сеть невалидна: ${issues[0]!.text}`;
      else per = runNet(shifted, cfg).map(metric.pick);
    } catch (x) {
      upNote = x instanceof Error ? x.message : String(x);
    }
    const est = per.length > 0 ? pairedElasticity(per, basePerRep, baseMean, 1) : null;
    const yUp = per.length > 0 ? meanOf(per) : NaN;
    const swing = Number.isFinite(yUp) ? Math.abs(yUp - baseMean) : NaN;
    return {
      param,
      relDown: NaN, relUp: NaN,
      downNote,
      ...(upNote !== undefined ? { upNote } : {}),
      yDown: NaN, yUp,
      elasticity: NaN, elasticitySe: NaN,
      significant: est?.significant ?? false,
      oneSided: true,
      rounded: false,
      crnGain: est?.crnGain ?? NaN,
      swing,
      range,
      rangeNote: `доля 0 на краю вилки ${lo}…${hi}: относительный сдвиг от нуля не определён — плечо одно, абсолютное, до ${hi}; ` +
        (Number.isFinite(swing) ? `эластичности нет, размах итога ${fmt(swing)}` : `плечо не удалось: ${upNote ?? '—'}`) +
        (lo > 0 ? '; база ниже вилки — поправь вилку или число' : ''),
    };
  };

  const entries: TornadoEntry[] = plan.params.map((param) => {
    /**
     * Одно плечо: сдвиг → прогон → значения по репликациям.
     *
     * ⚠ Счётчик `done` растёт на КАЖДОЕ плечо, включая несостоявшиеся (ревью
     * Ф51-Б3, L-4). Раньше он рос только на удавшихся, а знаменатель был всегда
     * 2P+1 — на `divergentScene` полоса замирала на 23/27 и не доходила до
     * конца НИКОГДА (три плеча из двадцати шести отказные по построению сцены:
     * упёршаяся доля и два одноприборных узла). Прогресс, который штатно не
     * дочитывается до конца, читается как «зависло».
     */
    const arm = (rel: number): { rel: number; per: number[]; rounded: boolean; note?: string } => {
      onProgress?.(done, total, param.label);
      done++;
      if (Math.abs(rel) <= ARM_EPS) return { rel: NaN, per: [], rounded: false, note: 'вилка с этой стороны совпадает с базой — плеча нет' };
      const sh = shiftParam(net, param.id, rel);
      if (!sh.ok) return { rel: NaN, per: [], rounded: false, note: sh.reason };
      if (Math.abs(sh.actualRel) < MIN_ARM_FRACTION * Math.abs(rel)) {
        return {
          rel: NaN, per: [], rounded: sh.rounded,
          note: `плечо ${rel > 0 ? 'вверх' : 'вниз'} набрало лишь ${(sh.actualRel * 100).toFixed(1)} % вместо ${(rel * 100).toFixed(1)} % ` +
            '(параметр упёрся в границу) — плечо не засчитано, оценка односторонняя',
        };
      }
      const issues = validateSandbox(sh.net, { horizon: cfg.horizon, replications: cfg.R })
        .filter((i) => i.severity === 'error');
      if (issues.length > 0) {
        return {
          rel: NaN, per: [], rounded: sh.rounded,
          note: `сдвинутая сеть невалидна: ${issues[0]!.text}`,
        };
      }
      return { rel: sh.actualRel, per: runNet(sh.net, cfg).map(metric.pick), rounded: sh.rounded };
    };
    // вилка из метки — плечи ровно до её краёв (база > 0, иначе относительный сдвиг не определён)
    const range = ranges.get(param.id);
    if (param.absolute === true && range !== undefined) return absoluteEntry(param, range);
    const useRange = range !== undefined && param.value > 0;
    const plan = useRange ? rangeArms(param.value, range, param.kind === 'servers') : null;
    const down = arm(plan !== null ? plan.down : -shift);
    const up = arm(plan !== null ? plan.up : +shift);

    /*
     * Парные разности НА ОБЩИХ СИДАХ (CRN): для каждой репликации r берётся
     * (y⁺ᵣ − y⁻ᵣ), и только потом усредняется. Усреднять сначала, а вычитать
     * потом — значит выбросить ровно ту корреляцию, ради которой CRN и заведён.
     * Если одно плечо не состоялось, вторым членом пары идёт БАЗА — она снята на
     * тех же сидах, значит парность сохраняется.
     */
    let relDown = down.rel;
    let relUp = up.rel;
    let oneSided = false;
    let est: PairedElasticity;
    if (down.per.length > 0 && up.per.length > 0) {
      est = pairedElasticity(up.per, down.per, baseMean, relUp - relDown);
    } else if (up.per.length > 0) {
      oneSided = true;
      relDown = NaN;
      est = pairedElasticity(up.per, basePerRep, baseMean, relUp);
    } else if (down.per.length > 0) {
      oneSided = true;
      relUp = NaN;
      est = pairedElasticity(down.per, basePerRep, baseMean, relDown);
    } else {
      est = { elasticity: NaN, elasticitySe: NaN, significant: false, pairs: 0, crnGain: NaN };
    }
    const { elasticity, elasticitySe: se, significant } = est;

    const yDown = down.per.length > 0 ? meanOf(down.per) : NaN;
    const yUp = up.per.length > 0 ? meanOf(up.per) : NaN;
    return {
      param,
      relDown, relUp,
      ...(down.note !== undefined ? { downNote: down.note } : {}),
      ...(up.note !== undefined ? { upNote: up.note } : {}),
      yDown, yUp,
      elasticity,
      elasticitySe: se,
      significant,
      oneSided,
      rounded: down.rounded || up.rounded,
      crnGain: est.crnGain,
      // ревью 07.11: одно плечо — размах от базы (раньше NaN → такой рычаг тонул в ранге по вилкам)
      swing: Number.isFinite(yUp) && Number.isFinite(yDown) ? Math.abs(yUp - yDown)
        : Number.isFinite(yUp) ? Math.abs(yUp - baseMean)
          : Number.isFinite(yDown) ? Math.abs(yDown - baseMean) : NaN,
      ...(useRange ? { range } : {}),
      ...(plan?.note !== undefined ? { rangeNote: plan.note } : {}),
    };
  });

  /*
   * Ранжирование по |E| — то есть по БЕЗРАЗМЕРНОЙ эластичности, а не по размаху
   * в единицах метрики. Размах при равном относительном сдвиге даёт тот же
   * порядок ровно до целочисленных рычагов, у которых фактический сдвиг другой;
   * там |E| честнее. Незначимые уходят вниз: «эффект в пределах шума» не должен
   * стоять выше измеренного эффекта из-за случайного всплеска.
   */
  // по вилкам — ранг по размаху итога (вилки разной ширины и есть предмет вопроса); иначе — по |E|, как раньше
  const byRange = entries.some((e) => e.range !== undefined);
  entries.sort((a, b) => {
    if (a.significant !== b.significant) return a.significant ? -1 : 1;
    if (byRange) {
      const sa = Number.isFinite(a.swing) ? a.swing : -1;
      const sb = Number.isFinite(b.swing) ? b.swing : -1;
      return sb - sa;
    }
    const ea = Number.isFinite(a.elasticity) ? Math.abs(a.elasticity) : -1;
    const eb = Number.isFinite(b.elasticity) ? Math.abs(b.elasticity) : -1;
    return eb - ea;
  });

  // полоса обязана дойти до конца: незакрытый прогресс неотличим от зависшего
  onProgress?.(total, total, 'готово');
  return { ...head, baseMean, baseSe, basePerRep, baseReps, entries };
}

/** Верхний рычаг торнадо (значимый); null — значимых нет. */
export function tornadoTop(rep: TornadoReport): TornadoEntry | null {
  const e = rep.entries.find((x) => x.significant);
  return e ?? null;
}

/* ═══════════════════════ 5. разложение дисперсии ═══════════════════════ */

export interface VarianceShare {
  nodeId: string;
  label: string;
  /** Cov(y, xₖ)/Var(y) — доля дисперсии ИТОГА, приходящаяся на узел */
  share: number;
  covariance: number;
  /** средний УРОВЕНЬ вклада узла в итог (для контраста с долей дисперсии) */
  meanLevel: number;
  /** суммарное ожидание на узле (`delayContribution`), усреднённое по репликациям */
  delayContribution: number;
}

export interface VarianceDecomposition {
  /** разложение определено ТОЛЬКО для аддитивной метрики — среднего времени */
  metric: 'leadMean';
  varTotal: number;
  R: number;
  shares: VarianceShare[];
  /** узел с максимальной ДОЛЕЙ ДИСПЕРСИИ — источник разброса */
  topVarianceNodeId: string | null;
  /** узел с максимальным `delayContribution` — узкое место (ГДЕ ДОЛГО) */
  bottleneckNodeId: string | null;
  /** причина, по которой разложения нет */
  note?: string;
}

/** Подпись остатка тождества: сюда падает обслуживание и краевые эффекты окна. */
export const VARIANCE_RESIDUAL_ID = '(остаток)';

/**
 * Разложение дисперсии ИТОГА по узлам — ТОЧНОЕ, без единого лишнего прогона.
 *
 * Идея. Для каждой репликации r определим вклад узла k в среднее время:
 *   xₖ(r) = delayContributionₖ(r) / departures(r)   — «сколько ожидания на узле k
 *   пришлось на одну ушедшую заявку»,
 * а остаток — ровно то, что не объяснено ожиданиями:
 *   res(r) = leadMean(r) − Σₖ xₖ(r)   (обслуживание + заявки, не успевшие уйти).
 * Тогда y(r) = Σₖ xₖ(r) + res(r) ТОЖДЕСТВЕННО, и по билинейности ковариации
 *   Var(y) = Σₖ Cov(y, xₖ) + Cov(y, res).
 * Доли складываются в 1 РОВНО — это не приближение и не эвристика.
 *
 * ⚠ Доля может быть ОТРИЦАТЕЛЬНОЙ: если ожидание на узле k растёт там, где итог
 * падает (переток нагрузки между узлами), ковариация отрицательна. Это не
 * ошибка — это узел, который итог СТАБИЛИЗИРУЕТ. Отрицательные доли не
 * обрезаются: обрезка сломала бы сумму, а сумма — единственная гарантия
 * честности разложения.
 *
 * ⚠ Разложение отвечает на вопрос «кто источник разброса ИТОГА», а НЕ «где
 * большое ожидание». Второй вопрос — это `delayContribution`, он тут же рядом
 * (`bottleneckNodeId`), чтобы расхождение было видно, а не воображалось.
 */
export function decomposeVariance(reps: readonly RunResult[]): VarianceDecomposition {
  const R = reps.length;
  const empty: VarianceDecomposition = {
    metric: 'leadMean', varTotal: NaN, R, shares: [],
    topVarianceNodeId: null, bottleneckNodeId: null,
  };
  if (R < 2) return { ...empty, note: `репликаций ${R}: дисперсию итога считать не из чего (нужно ≥ 2)` };
  if (reps.some((r) => !(r.departures > 0))) {
    return { ...empty, note: 'в окне есть репликации без уходов: вклад «на одну заявку» не определён' };
  }

  const y = reps.map((r) => r.leadMean);
  if (y.some((v) => !Number.isFinite(v))) {
    return { ...empty, note: 'среднее время в системе не определено хотя бы в одной репликации' };
  }
  const ids: string[] = [];
  for (const r of reps) for (const s of r.stations) if (!ids.includes(s.id)) ids.push(s.id);

  const my = meanOf(y);
  const cov = (x: readonly number[]): number => {
    let c = 0;
    for (let i = 0; i < R; i++) c += (x[i]! - meanOf(x)) * (y[i]! - my);
    return c / (R - 1);
  };
  const varTotal = cov(y);

  const perNode = new Map<string, number[]>();
  for (const id of ids) {
    perNode.set(id, reps.map((r) => (r.stations.find((s) => s.id === id)?.delayContribution ?? 0) / r.departures));
  }
  const residual = reps.map((r, i) => {
    let s = 0;
    for (const id of ids) s += perNode.get(id)![i]!;
    return y[i]! - s;
  });

  const shares: VarianceShare[] = ids.map((id) => {
    const x = perNode.get(id)!;
    const c = cov(x);
    return {
      nodeId: id,
      label: id,
      share: varTotal > 0 ? c / varTotal : NaN,
      covariance: c,
      meanLevel: meanOf(x),
      delayContribution: meanOf(reps.map((r) => r.stations.find((s) => s.id === id)?.delayContribution ?? 0)),
    };
  });
  const cRes = cov(residual);
  shares.push({
    nodeId: VARIANCE_RESIDUAL_ID,
    label: 'обслуживание + незавершённые (остаток тождества)',
    share: varTotal > 0 ? cRes / varTotal : NaN,
    covariance: cRes,
    meanLevel: meanOf(residual),
    delayContribution: NaN,
  });

  const stationShares = shares.filter((s) => s.nodeId !== VARIANCE_RESIDUAL_ID);
  const topVar = maxByFinite(stationShares, (s) => s.share);
  const bottleneck = maxByFinite(stationShares, (s) => s.delayContribution);

  const note = varTotal > 0
    ? undefined
    : 'дисперсия итога равна нулю: разброса нет, делить нечего (доли — NaN, а не нули)';
  return {
    metric: 'leadMean',
    varTotal,
    R,
    shares: shares.sort((a, b) => (Number.isFinite(b.share) ? b.share : -Infinity) - (Number.isFinite(a.share) ? a.share : -Infinity)),
    topVarianceNodeId: topVar?.nodeId ?? null,
    bottleneckNodeId: bottleneck?.nodeId ?? null,
    ...(note !== undefined ? { note } : {}),
  };
}

/* ═══════════════════════ 6. два источника неопределённости ═══════════════════════ */

/**
 * ── КАК Я ПОНЯЛ РАЗДЕЛЕНИЕ (постановка владельца пришла ОБОРВАННОЙ) ─────────
 *
 * В постановке фраза про это разделение обрывается на «…разделение двумя
 * геометриями — но считается только для одной метрики». Додумывать за владельца
 * я не стал; ниже — как разделение сделано, и что осталось неуточнённым.
 *
 * Разделены ДВА источника разброса ответа, у которых РАЗНОЕ ЛЕКАРСТВО:
 *
 *  1. ШУМ ПРОГОНА (Monte-Carlo error). Параметры считаются ТОЧНО известными,
 *     разброс идёт от случайности самой симуляции. Оценка — SE среднего по
 *     репликациям: s/√R. Убывает как 1/√R ⇒ ЛЕЧИТСЯ РЕПЛИКАЦИЯМИ, и мы даже
 *     можем сказать, сколько их надо.
 *
 *  2. НЕОПРЕДЕЛЁННОСТЬ ПАРАМЕТРОВ (input uncertainty). Сами τ, cv, λ — не числа,
 *     а ОЦЕНКИ по конечной выборке (`SandboxNet.provenance`, Ф41), у каждой свой
 *     интервал. Перенос на выход — через уже посчитанные эластичности:
 *         SD_param = ȳ · √Σ_θ ( E_θ · SE(θ)/θ )²
 *     (дельта-метод: относительная ошибка параметра × эластичность = относительная
 *     ошибка выхода; слагаемые складываются в квадратуре, предполагая, что оценки
 *     параметров независимы — они снимались с разных узлов лога).
 *     Эта часть НЕ убывает с R ВОВСЕ ⇒ РЕПЛИКАЦИИ НЕ ПОМОГУТ, надо идти МЕРЯТЬ.
 *
 * Это и есть два принципиально разных ответа человеку. Отличить их «на глаз»
 * нельзя: обе выглядят как «число прыгает».
 *
 * ⚠ ЧТО ОСТАЛОСЬ НЕУТОЧНЁННЫМ (не додумываю):
 *  • «двумя геометриями» — в постановке не раскрыто. Возможно имелось в виду
 *    сравнение двух ТОПОЛОГИЙ сети (разделение считать на паре геометрий и
 *    сравнивать), возможно — что-то другое. Здесь разделение считается для ОДНОЙ
 *    сети; на паре сетей его надо звать дважды и сравнивать руками.
 *  • «считается только для одной метрики» — здесь оно считается для той метрики,
 *    которую человек выбрал в торнадо (`SensRunCfg.metric`), по одной за раз.
 *    Одновременный многометричный вариант НЕ сделан.
 *  • Корреляция между оценками параметров игнорируется (квадратура). Если τ и cv
 *    одного узла оценивались по одной выборке, они коррелированы, и сумма в
 *    квадратуре смещена. Провенанс корреляций не хранит — посчитать нечем.
 */

/**
 * Порог «часть разброса можно игнорировать». 0.2 доли ДИСПЕРСИИ значит, что её
 * полное устранение сожмёт суммарное СКО всего на 1 − √0.8 = 10.6 %. Меньше
 * десятой части — не повод менять действие, поэтому граница именно здесь, а не
 * «на глаз». Симметричная граница 0.8 — то же самое с другой стороны.
 */
export const UNCERTAINTY_DOMINANCE = 0.8;
export const UNCERTAINTY_NEGLIGIBLE = 0.2;

/** Целевая полуширина ответа по умолчанию: ±2 % от значения метрики. */
export const UNCERTAINTY_TARGET_REL = 0.02;

export interface ParamUncertaintyTerm {
  paramId: string;
  label: string;
  /** эластичность из торнадо */
  elasticity: number;
  /** относительная SE замера параметра: SE(θ)/θ */
  relSe: number;
  /** откуда неточность: замер журнала или вилка «мин–макс» из метки (условно / интервью) */
  basis?: RelSeBasis;
  /** вклад в относительную неопределённость выхода: |E·relSe| */
  contribution: number;
  /** причина, по которой вклад NaN */
  note?: string;
}

/**
 * ИЗМЕРЕННЫЙ рычаг, чей вклад в `paramSd` НЕ учтён (ревью Ф51-Б3, H-3).
 *
 * Такой рычаг — это дыра в ответе: лог знает его точность, но эластичности у
 * него нет, значит перенести неточность на выход нечем. Молчать об этом нельзя:
 * без списка «±X» читается как ПОЛНАЯ параметрическая неопределённость, хотя
 * это её ЧАСТЬ. Правило проекта: что отброшено, обязано быть НАЗВАНО.
 */
/** Рычаг, у которого вилка не вокруг числа: число на краю или вне её. */
export interface ShiftedLever {
  paramId: string; label: string; lo: number; hi: number; value: number;
  /** в торнадо есть ПОСЧИТАННАЯ полоса (ревью 1e5f9b1: рычаг без плеч в торнадо есть, а размаха нет) */
  inTornado: boolean;
  /** не в торнадо из-за лимита рычагов (иначе — в торнадо, но плеча нет) */
  cut?: boolean;
  integer?: boolean;
}

export interface OmittedLever {
  paramId: string;
  label: string;
  /** относительная SE замера — то, что известно и НЕ использовано */
  relSe: number;
  /** откуда неточность: журнал или вилка */
  basis?: RelSeBasis;
  /** почему эластичности нет */
  reason: string;
}

export interface UncertaintySplit {
  metric: SensMetricId;
  metricLabel: string;
  mean: number;
  R: number;
  /** ШУМ ПРОГОНА: SE среднего по репликациям */
  runSe: number;
  /** НЕОПРЕДЕЛЁННОСТЬ ПАРАМЕТРОВ: SD выхода от неточности замеров; NaN = не посчитана */
  paramSd: number;
  terms: ParamUncertaintyTerm[];
  /** измеренные рычаги, НЕ вошедшие в `paramSd` — с причиной у каждого */
  omitted: OmittedLever[];
  /** аудит 41217ee (MED-3): вилки меток без рычага в торнадо (из `rep.unusedRanges`) — с причиной */
  unusedRanges?: UnusedRange[];
  /** сколько измеренных рычагов реально сложено в `paramSd` */
  counted: number;
  /** рычаги «на замере», чья точность неизвестна — в сумму не вошли */
  unsized: Array<{ paramId: string; label: string }>;
  /** рычаги с вилкой не вокруг числа (край / вне) — сдвиг, а не разброс; в сумму не вошли */
  shifted: ShiftedLever[];
  /** true = учтены НЕ все измеренные рычаги, `paramSd` — НИЖНЯЯ ГРАНИЦА */
  paramSdIsLowerBound: boolean;
  /** √(runSe² + paramSd²); NaN если параметрическая часть не посчитана */
  totalSd: number;
  /** доля ДИСПЕРСИИ, приходящаяся на неопределённость параметров */
  paramShare: number;
  /** целевая полуширина, к которой считается «сколько репликаций надо» */
  target: number;
  /** сколько репликаций нужно для цели; null = целью репликаций не достичь */
  repsForTarget: number | null;
  /** почему параметрическая часть NaN */
  paramNote?: string;
}

/**
 * Откуда известна неточность числа: `journal` — SE замера из журнала (провенанс Ф41),
 * `range` — вилка «мин–макс» из метки (`net.params`): условно / интервью / замер руками.
 */
export type RelSeBasis = { kind: 'journal' } | { kind: 'range'; tag: ParamMark['tag']; lo: number; hi: number };

/**
 * Честность 07.11: «Идти МЕРЯТЬ» видит не только журнал, но и вилки из интерфейса.
 * Сначала замер журнала (он статистический); нет его — вилка метки. Вилка «мин–макс» читается
 * как равномерная: SD = (макс − мин)/√12 — грубое и явно подписанное допущение, а не замер.
 * Вилка нулевой ширины ничего не говорит о разбросе — не берётся.
 */
export function paramRelSe(net: SandboxNet, param: SensParam): { relSe: number; note?: string; basis?: RelSeBasis } {
  const j = journalRelSe(net, param);
  if (Number.isFinite(j.relSe)) return { ...j, basis: { kind: 'journal' } };
  const g = rangeOf(net, param);
  if (g !== null && g.inside) return { relSe: g.sd / param.value, basis: { kind: 'range', tag: g.tag, lo: g.lo, hi: g.hi } };
  const shown = g !== null ? distinct(param.value, [g.lo, g.hi], param.kind === 'servers') : [];
  if (g !== null) return { relSe: NaN, note: `число ${shown[0]} на краю или вне вилки ${shown[1]}…${shown[2]}: вилка задаёт сдвиг, а не разброс вокруг числа — в неточность не идёт` };
  return j;
}

/**
 * Вилка рычага из метки: края, стоит ли число СТРОГО внутри и SD равномерного распределения на ней.
 * ревью d2f0933: число на краю или вне вилки — вилка говорит о СДВИГЕ («не меньше s», «не там»), а не о разбросе
 * вокруг числа (схема из журнала ставит людям вилку s…s+2 = «оценка снизу»).
 * ревью dd3ed54: люди — целые; дискретная равномерная на k значениях: SD = √((k²−1)/12), а не (макс−мин)/√12.
 * null — вилки нет, она нулевой ширины или число ≤ 0.
 */
export function rangeOf(net: SandboxNet, param: SensParam): { lo: number; hi: number; tag: ParamMark['tag']; inside: boolean; sd: number } | null {
  const r = paramRanges(net).get(param.id);
  if (r === undefined || !(param.value > 0)) return null;
  const rawLo = Math.min(r.lo, r.hi);
  const rawHi = Math.max(r.lo, r.hi);
  // ревью 9038832: у людей края — целые, как в плечах торнадо (`rangeArms`): 1.5…3.2 = {2, 3}, людей не меньше 1
  const integer = param.kind === 'servers';
  const lo = integer ? Math.max(1, Math.ceil(rawLo)) : rawLo;
  const hi = integer ? Math.floor(rawHi) : rawHi;
  /*
   * ревью 05edf2f: у людей после округления может не остаться ширины (4 при 1.5…2.5 = {2}; 2.2…2.8 = ни одного
   * целого). Это не «вилки нет», а СДВИГ: число не там, где вилка, — рычаг обязан попасть в список (inside=false).
   * Молчать (null) — значит потерять его и снять «не менее».
   */
  if (!(hi > lo)) {
    // вилка-точка (или одно целое) = само число: о разбросе ничего. ревью 1e5f9b1: «равно» — с допуском на float
    if (hi === lo && near(param.value, lo)) return null;
    return hi >= lo ? { lo, hi, tag: r.tag, inside: false, sd: 0 } : { lo: rawLo, hi: rawHi, tag: r.tag, inside: false, sd: 0 };
  }
  const inside = param.value > lo && param.value < hi;
  const k = hi - lo + 1;
  const sd = integer ? Math.sqrt((k * k - 1) / 12) : (hi - lo) / Math.sqrt(12);
  return { lo, hi, tag: r.tag, inside, sd };
}

/** Относительный допуск «то же число» (float: 0.1 + 0.2 против 0.3). */
const ARM_EPS = 1e-9;
function near(a: number, b: number): boolean {
  return Math.abs(a - b) <= ARM_EPS * Math.max(1, Math.abs(a), Math.abs(b));
}

/** relSe(θ) для рычага — только там, где параметр РЕАЛЬНО измерен (провенанс Ф41). */
function journalRelSe(net: SandboxNet, param: SensParam): { relSe: number; note?: string } {
  /*
   * Б1: оценка журнала — из общего «откуда число» (`originOf`), а не прямым чтением `net.provenance`. Заодно две
   * старые дыры: cv входа брался у ПЕРВОГО шага с оценкой (чужой узел, как λ до ревью L-5), и число, правленное
   * руками после импорта, сохраняло интервал журнала (в сценариях `uncertainty.ts` это уже проверялось, здесь — нет).
   */
  const path = originPathOf(param);
  // доля имеет путь метки (Б2), но журнал её с интервалом не оценивает — подпись прежняя
  if (path === null || param.kind === 'route') return { relSe: NaN, note: 'структурный параметр (буфер/доля) не измеряется журналом, а назначается' };
  if (!net.provenance) return { relSe: NaN, note: 'у сети нет происхождения параметров: SE замера неизвестна' };
  const o = originOf(net, path);
  if (o.journal === undefined) return { relSe: NaN, note: o.journalNote ?? 'журнал это число не оценил' };
  if (!Number.isFinite(o.journal.se) || !(param.value > 0)) return { relSe: NaN, note: 'интервал журнала вырожден — SE неизвестна' };
  return { relSe: o.journal.se / param.value };
}

/**
 * Разделение источников неопределённости для ОДНОЙ выбранной метрики.
 * Требует готового торнадо: эластичности — это и есть мост от неточности входа
 * к неточности выхода.
 */
export function splitUncertainty(
  net: SandboxNet,
  rep: TornadoReport,
  targetRel: number = UNCERTAINTY_TARGET_REL,
): UncertaintySplit {
  const metric = sensMetric(rep.metric);
  const mean = rep.baseMean;
  const runSe = rep.baseSe;
  const terms: ParamUncertaintyTerm[] = rep.entries.map((e) => {
    const { relSe, note, basis } = paramRelSe(net, e.param);
    const contribution = Number.isFinite(relSe) && Number.isFinite(e.elasticity)
      ? Math.abs(e.elasticity * relSe)
      : NaN;
    /*
     * Рычаг ИЗМЕРЕН, но эластичность не посчиталась (оба плеча не удались) —
     * это отдельная причина пропуска, и подпись обязана назвать именно её, а не
     * молчать: `paramRelSe` тут возвращает note=undefined, потому что с его
     * точки зрения всё в порядке.
     */
    const why = note ?? (Number.isFinite(relSe) && !Number.isFinite(e.elasticity)
      ? 'замер есть, но эластичность НЕ ПОСЧИТАНА (плечи торнадо не удались) — перенести неточность на выход нечем'
      : undefined);
    return {
      paramId: e.param.id,
      label: e.param.label,
      elasticity: e.elasticity,
      relSe,
      ...(basis !== undefined ? { basis } : {}),
      contribution,
      ...(why !== undefined ? { note: why } : {}),
    };
  });
  const measured = terms.filter((t) => Number.isFinite(t.contribution));

  /*
   * ⚠ H-3. `paramSd` складывается ТОЛЬКО из рычагов торнадо. За его бортом
   * остаются три категории, и среди них бывают ИЗМЕРЕННЫЕ логом:
   *   • отрезанные лимитом `maxParams` (`plan.dropped`),
   *   • заблокированные (`plan.blocked`) — например λ под профилем λ(t),
   *   • вошедшие, но без эластичности (плечи не удались).
   * Раньше первые две категории не попадали в отчёт ВООБЩЕ, а `paramNote`
   * ставился, только если измеренных ноль. Замер до починки: сеть из 6 станций,
   * все с провенансом; лимит 16 отрезал 4 рычага, среди них ИЗМЕРЕННЫЙ S6.tau
   * (relSe = 0.20), и вердикт печатал «⛔ РЕПЛИКАЦИИ НЕ ПОМОГУТ: останется
   * ±3.59, идти МЕРЯТЬ τ S5» — число с урезанного набора, поданное как полная
   * параметрическая неопределённость, без единого слова об отсечении.
   */
  const omitted: OmittedLever[] = [];
  const collect = (params: readonly SensParam[], reason: string, blockedList = false): void => {
    for (const p of params) {
      const { relSe, basis } = paramRelSe(net, p);
      // ревью d2f0933: заблокированный рычаг с одной лишь вилкой (люди из пула, cv под профилем λ(t)) — число
      // не действует или его двигать нельзя; нижней границей итог из-за него не объявляем (как и до вилок)
      if (blockedList && basis?.kind === 'range') continue;
      if (Number.isFinite(relSe)) omitted.push({ paramId: p.id, label: p.label, relSe, ...(basis !== undefined ? { basis } : {}), reason });
    }
  };
  collect(rep.dropped, `отрезан лимитом рычагов (${rep.entries.length + rep.dropped.length} подвижных, в торнадо вошло ${rep.entries.length})`);
  collect(rep.blocked, 'рычаг заблокирован — двигать его нечестно, а значит и эластичности у него нет', true);
  for (const t of terms) {
    if (Number.isFinite(t.relSe) && !Number.isFinite(t.contribution)) {
      omitted.push({ paramId: t.paramId, label: t.label, relSe: t.relSe, ...(t.basis !== undefined ? { basis: t.basis } : {}), reason: 'эластичность не посчитана (плечи торнадо не удались)' });
    }
  }
  /*
   * ⚠ «Нет данных» — это NaN И ПОДПИСЬ, а не ноль. Сеть без провенанса не
   * «идеально точна» — про её параметры просто ничего не известно, и подставить
   * сюда 0 значило бы объявить руками собранную сеть точнее измеренной.
   */
  const paramSd = measured.length > 0
    ? Math.abs(mean) * Math.sqrt(measured.reduce((a, t) => a + t.contribution * t.contribution, 0))
    : NaN;
  /*
   * ревью d2f0933 / dd3ed54: что ещё не вошло в сумму — по ВСЕМ подвижным рычагам (вошедшим в торнадо и отрезанным
   * лимитом; заблокированные не действуют или их двигать нельзя):
   *   • shifted — вилка есть, но число на её краю или вне: это сдвиг («не меньше s»), а не разброс;
   *   • unsized — «на замере», но точность замера неизвестна (схема из журнала: τ измерено, SE не пишется).
   * И то и другое делает сумму неполной: «не менее».
   */
  const pool = [...rep.entries.map((e) => e.param), ...rep.dropped];
  // аудит 41217ee: у доли 0 (абсолютное плечо) эластичности нет по построению — полоса посчитана, если есть размах
  const inTornado = new Set(rep.entries.filter((e) => Number.isFinite(e.elasticity) || (e.param.absolute === true && Number.isFinite(e.swing))).map((e) => e.param.id));
  const ranges = paramRanges(net);
  const unused = rep.unusedRanges ?? unusedRanges(net, false);
  const cutIds = new Set(rep.dropped.map((p) => p.id));
  const shifted: ShiftedLever[] = [];
  const unsized: Array<{ paramId: string; label: string }> = [];
  for (const p of pool) {
    if (Number.isFinite(paramRelSe(net, p).relSe)) continue;
    const g = rangeOf(net, p);
    if (g !== null) shifted.push({ paramId: p.id, label: p.label, lo: g.lo, hi: g.hi, value: p.value, inTornado: inTornado.has(p.id), ...(cutIds.has(p.id) ? { cut: true } : {}), ...(p.kind === 'servers' ? { integer: true } : {}) });
    // доля 0 с вилкой (rangeOf молчит при числе 0): число на краю вилки — сдвиг, а не разброс
    else if (p.absolute === true && ranges.has(p.id)) {
      const r = ranges.get(p.id)!;
      shifted.push({ paramId: p.id, label: p.label, lo: Math.min(r.lo, r.hi), hi: Math.max(r.lo, r.hi), value: p.value, inTornado: inTornado.has(p.id), ...(cutIds.has(p.id) ? { cut: true } : {}) });
    }
    else if (markTagOf(net, p) === 'measured') unsized.push({ paramId: p.id, label: p.label });
  }
  const paramNote = measured.length > 0
    ? undefined
    : (omitted.length + shifted.length + unsized.length + unused.length > 0
      ? 'в сумму не вошёл ни один рычаг (почему — ниже): параметрическая неопределённость НЕ ПОСЧИТАНА (это не ноль)'
      : 'ни у одного рычага неточность не известна (нет SE замера из журнала и нет вилки «мин–макс» вокруг числа): ' +
        'параметрическая неопределённость НЕ ПОСЧИТАНА (это не ноль)');

  const totalSd = Number.isFinite(paramSd) ? Math.sqrt(runSe * runSe + paramSd * paramSd) : NaN;
  const paramShare = Number.isFinite(paramSd) && totalSd > 0 ? (paramSd * paramSd) / (totalSd * totalSd) : NaN;
  const target = Math.abs(mean) * targetRel;

  /*
   * Сколько репликаций нужно: SE ∝ 1/√R ⇒ R' = R·(SE/цель)². Но если цель уже
   * перекрыта ПАРАМЕТРИЧЕСКОЙ частью, ответ «добавь прогонов» — ложь: сколько ни
   * гоняй, ниже SD_param не опустишься. Тогда честно null.
   */
  let repsForTarget: number | null = null;
  if (Number.isFinite(runSe) && target > 0) {
    if (Number.isFinite(paramSd) && paramSd >= target) repsForTarget = null;
    else if (runSe <= target) repsForTarget = rep.R;
    else repsForTarget = Math.ceil(rep.R * (runSe / target) ** 2);
  }

  return {
    metric: rep.metric,
    metricLabel: metric.label,
    mean,
    R: rep.R,
    runSe,
    paramSd,
    terms: terms.sort((a, b) => (Number.isFinite(b.contribution) ? b.contribution : -1) - (Number.isFinite(a.contribution) ? a.contribution : -1)),
    omitted: omitted.sort((a, b) => b.relSe - a.relSe),
    counted: measured.length,
    paramSdIsLowerBound: omitted.length > 0 || unsized.length > 0 || shifted.length > 0 || unused.some((x) => x.acts),
    unusedRanges: unused,
    unsized,
    shifted,
    totalSd,
    paramShare,
    target,
    repsForTarget,
    ...(paramNote !== undefined ? { paramNote } : {}),
  };
}

/* ═══════════════════════ 7. текст — ЧИСТЫЕ функции ═══════════════════════ */

/*
 * Компонентных тестов в проекте нет, поэтому весь текст, который человек читает
 * и по которому ДЕЙСТВУЕТ, живёт здесь чистыми функциями — и замки стоят на них,
 * а не на разметке. Замок на видимой строке через регулярку по JSX был бы
 * декорацией.
 */

const fmt = (x: number, d = 2): string => (Number.isFinite(x) ? x.toFixed(d) : '—');
const pct = (x: number, d = 0): string => (Number.isFinite(x) ? `${(x * 100).toFixed(d)} %` : '—');

/**
 * Приписка об ОТСЕЧЁННЫХ рычагах — пустая строка, если отсекать было нечего.
 *
 * Стоит отдельной функцией, потому что её обязаны печатать ВСЕ ветки вердикта:
 * приписка, которую видно только в одном исходе из четырёх, — это и есть
 * молчаливое отсечение, только замаскированное (ревью Ф51-Б3, H-3).
 */
export function omissionNote(u: UncertaintySplit): string {
  if (u.omitted.length === 0) return '';
  const named = u.omitted.slice(0, 3).map((o) => `${o.label} (${o.basis?.kind === 'range' ? 'по вилке' : 'SE'} ${pct(o.relSe, 1)})`).join(', ');
  const more = u.omitted.length > 3 ? ` и ещё ${u.omitted.length - 3}` : '';
  /*
   * Хвост зависит от того, есть ли вообще что называть нижней границей: при
   * paramSd = NaN фраза «±— это НИЖНЯЯ ГРАНИЦА» была бы бессмыслицей, а смысл
   * там другой и более резкий — не посчитано НИЧЕГО при живых замерах на руках.
   */
  const tail = Number.isFinite(u.paramSd)
    ? `Значит ±${fmt(u.paramSd)} — это НИЖНЯЯ ГРАНИЦА, а не полная неопределённость параметров.`
    : 'Параметрическая часть при этом НЕ ПОСЧИТАНА ВООБЩЕ — хотя неточность этих рычагов известна.';
  return ` ⚠ УЧТЕНО НЕ ВСЁ: сложено ${u.counted} рычагов с известной неточностью, а ещё ${u.omitted.length} с замером или вилкой в сумму НЕ вошли — ${named}${more}. ` +
    `Причина первого: ${u.omitted[0]!.reason}. ${tail}`;
}

/** Оговорка: числа «на замере» без известной точности в сумму не вошли. */
export function unsizedNote(u: UncertaintySplit): string {
  if (u.unsized.length === 0) return '';
  const named = u.unsized.slice(0, 3).map((x) => x.label).join(', ');
  const more = u.unsized.length > 3 ? ` и ещё ${u.unsized.length - 3}` : '';
  return ` ⚠ На замере, но точность замера неизвестна — в сумму не вошли: ${named}${more}. Задай им вилку «мин–макс» вокруг числа.`;
}

/** Оговорка: вилка не вокруг числа — это сдвиг, в сумму разброса не идёт. */
export function shiftedNote(u: UncertaintySplit): string {
  if (u.shifted.length === 0) return '';
  const named = u.shifted.slice(0, 3).map((x) => `${x.label} (${shiftedText(x)})`).join(', ');
  const more = u.shifted.length > 3 ? ` и ещё ${u.shifted.length - 3}` : '';
  const outs = u.shifted.filter((x) => !x.inTornado);
  const out = outs.length;
  const cut = outs.filter((x) => x.cut === true).length;
  const why = cut === out ? 'лимит рычагов' : cut === 0 ? 'полоса не посчитана — причина в строке торнадо' : 'лимит рычагов или полоса не посчитана';
  return ` ⚠ Вилка не вокруг числа — это сдвиг, а не разброс; в сумму не вошли: ${named}${more}. Настоящее значение может лежать в стороне` +
    (out === 0 ? ' — насколько это двигает итог, видно в торнадо.' : ` — в торнадо их ${out === u.shifted.length ? 'нет' : `нет у ${out}`} (${why}).`);
}

/** «число 1, вилка 1…3» (+ «не в торнадо») — общий текст для вердикта и списка. */
export function shiftedText(x: ShiftedLever): string {
  const [v, lo, hi] = distinct(x.value, [x.lo, x.hi], x.integer === true);
  return `число ${v}, вилка ${lo}…${hi}${x.inTornado ? '' : ', не в торнадо'}`;
}

/** ревью 05edf2f: люди — целые, печатаются без дробной части («2», а не «2.00»). */
function numText(v: number, integer: boolean, d = 2): string {
  return integer && Number.isInteger(v) ? String(v) : fmt(v, d);
}

/**
 * ревью 1e5f9b1: число и края вилки — столько знаков, чтобы разные числа и печатались разными (0.6123 против
 * 0.61 при 2 знаках — «0.61 вне вилки 0.61…0.61»). [число, край, край].
 */
function distinct(v: number, edges: readonly number[], integer: boolean): string[] {
  for (let d = 2; d <= 8; d++) {
    const t = numText(v, integer, d);
    // ревью c7f592e: различимы и края между собой (0.6101…0.6102 — не «0.61…0.61», то есть не вилка-точка)
    const all = [v, ...edges];
    const ok = all.every((a, i) => all.every((b, j) => j <= i || near(a, b) || numText(a, integer, d) !== numText(b, integer, d)));
    if (ok) return [t, ...edges.map((e) => numText(e, integer, d))];
  }
  return [String(v), ...edges.map(String)];
}

/** Пометка у «Идти МЕРЯТЬ»: число известно только вилкой — это не замер. */
function basisNote(b: RelSeBasis | undefined): string {
  if (b === undefined || b.kind !== 'range') return '';
  return ` (сейчас только вилка ${fmt(b.lo)}…${fmt(b.hi)}, ${TAG_LABEL[b.tag]})`;
}

/** Оговорка: часть неточности взята из вилок, а не из журнала. */
export function rangeNote(u: UncertaintySplit): string {
  const n = u.terms.filter((t) => Number.isFinite(t.contribution) && t.basis?.kind === 'range').length;
  if (n === 0) return '';
  return ` ⚠ ${n} из ${u.counted} — по вилкам «мин–макс», не по журналу: вилка считается равномерной, это грубая оценка.`;
}

/** Строка вердикта по разделению источников неопределённости. */
export function uncertaintyVerdict(u: UncertaintySplit): string {
  if (!(u.R >= 2)) return `Репликаций ${u.R}: шум прогона не оценён — сравнивать нечего.`;
  if (!Number.isFinite(u.runSe)) return 'Шум прогона не оценён (метрика не определена на репликациях).';
  const head = `${u.metricLabel} = ${fmt(u.mean)}; шум прогона ±${fmt(u.runSe)} (R=${u.R}).`;
  const cut = omissionNote(u) + shiftedNote(u) + unsizedNote(u) + unusedRangeNote(u);
  if (!Number.isFinite(u.paramSd)) {
    return `${head} ⚠ ${u.paramNote ?? 'параметрическая часть не посчитана'} — доля неизвестна, ` +
      'и «добавь прогонов» тут отвечает только за ПОЛОВИНУ картины.' + cut;
  }
  const bound = u.paramSdIsLowerBound ? 'не менее ' : '';
  const tail = `Параметры ${bound}±${fmt(u.paramSd)}, вместе ${bound}±${fmt(u.totalSd)}; на параметры приходится ${u.paramSdIsLowerBound ? 'не менее ' : ''}${pct(u.paramShare)} дисперсии${u.paramSdIsLowerBound ? ' (по неполной сумме)' : ''}.${rangeNote(u)}`;
  if (u.paramShare >= UNCERTAINTY_DOMINANCE) {
    const worst = u.terms.find((t) => Number.isFinite(t.contribution));
    return `${head} ${tail} ⛔ РЕПЛИКАЦИИ НЕ ПОМОГУТ: даже при R=∞ останется ${bound}±${fmt(u.paramSd)}. ` +
      `Идти МЕРЯТЬ: ${worst?.label ?? 'параметры сети'}${worst !== undefined ? basisNote(worst.basis) : ''}.` + cut;
  }
  /*
   * ревью 05edf2f: сумма неполная (сдвиги, неизмеренные, отрезанные) — малая доля ничего не доказывает: неучтённый
   * рычаг может двигать итог сильнее шума. «✔ лечится репликациями» и «R=N» тут — ложное обещание.
   */
  if (u.paramShare <= UNCERTAINTY_NEGLIGIBLE && u.paramSdIsLowerBound) {
    return `${head} ${tail} ⚠ В ПОСЧИТАННОЙ части почти всё — шум прогона, но сумма НЕПОЛНАЯ: рычаги ниже в неё не вошли ` +
      'и могут двигать итог сильнее шума — что с каждым делать, сказано ниже. «Добавь прогонов» пока не вывод.' + cut;
  }
  if (u.paramShare <= UNCERTAINTY_NEGLIGIBLE) {
    const need = u.repsForTarget;
    return `${head} ${tail} ✔ Это почти целиком ШУМ ПРОГОНА — лечится репликациями: ` +
      (need === null
        ? `цель ±${fmt(u.target)} репликациями не достижима.`
        : `до ±${fmt(u.target)} нужно R=${need}.`) + cut;
  }
  return `${head} ${tail} ⚖ Источники сопоставимы: репликации ужмут только ${pct(1 - u.paramShare)} дисперсии, ` +
    `ниже ${bound}±${fmt(u.paramSd)} без новых замеров не опуститься.` + cut;
}

/**
 * Оговорка к доле дисперсии больше 100 % (ревью Ф51-Б3, M-3).
 *
 * Тождество Var(y) = Σ Cov(y, xₖ) + Cov(y, res) допускает доли > 1, если
 * какие-то слагаемые ОТРИЦАТЕЛЬНЫ: узел, чьё ожидание растёт там, где итог
 * падает, разброс СТАБИЛИЗИРУЕТ. Замер: seed=7, R=6 на `divergentScene` даёт
 * RARE 1.097 при FRAGILE −0.134 — и человеку печаталось голое «110 % дисперсии
 * итога», то есть арифметическая нелепость без объяснения. Обрезать долю
 * нельзя (сломается сумма), значит остаётся объяснить.
 */
export function overHundredNote(vd: VarianceDecomposition, share: number): string {
  if (!(Number.isFinite(share) && share > 1)) return '';
  const negatives = vd.shares.filter((s) => Number.isFinite(s.share) && s.share < 0);
  const who = negatives.length > 0
    ? negatives.map((s) => `${s.nodeId} ${pct(s.share)}`).join(', ')
    : 'остаток тождества';
  return ` ⚠ Больше 100 % — не ошибка: доли складываются в 1 РОВНО, а этот узел перевесил, потому что ` +
    `вклад других ОТРИЦАТЕЛЕН (${who}) — они итог СТАБИЛИЗИРУЮТ. Обрезать долю до 100 % значило бы сломать сумму.`;
}

/** Строка про расхождение «где долго» и «кто источник разброса». */
export function divergenceVerdict(
  vd: VarianceDecomposition,
  rep: TornadoReport | null,
): string {
  if (vd.note !== undefined) return `Разложение дисперсии не посчитано: ${vd.note}`;
  const b = vd.bottleneckNodeId;
  const v = vd.topVarianceNodeId;
  const top = rep ? tornadoTop(rep) : null;
  const topNode = top?.param.nodeId ?? null;
  const varShare = vd.shares.find((s) => s.nodeId === v);
  const parts: string[] = [];
  parts.push(`ГДЕ ДОЛГО: ${b ?? '—'} (максимум delayContribution).`);
  parts.push(`КТО ИСТОЧНИК РАЗБРОСА: ${v ?? '—'} (${pct(varShare?.share ?? NaN)} дисперсии итога).${overHundredNote(vd, varShare?.share ?? NaN)}`);
  parts.push(top
    ? `ЧТО ДВИГАЕТ РЕЗУЛЬТАТ: ${top.param.label} (эластичность ${fmt(top.elasticity)}), узел ${topNode ?? '—'}.`
    : 'ЧТО ДВИГАЕТ РЕЗУЛЬТАТ: значимых рычагов не найдено — все сдвиги в пределах шума прогона.');
  const distinct = new Set([b, v, topNode].filter((x): x is string => x !== null));
  if (distinct.size >= 2) {
    parts.push('⚠ Ответы РАЗНЫЕ: чинить узкое место и гасить разброс — разные работы на разных узлах.');
  } else {
    parts.push('Все три ответа указывают на один узел — редкий и удобный случай.');
  }
  return parts.join(' ');
}

/**
 * Подпись про общие случайные числа — ПО ЗАМЕРУ, а не по виду рычага.
 *
 * Пороги названы числами: ×1.2 — та граница, ниже которой сужение интервала
 * меньше, чем разброс самой оценки выигрыша (±20 % по проверке перепрогоном),
 * то есть говорить «CRN помог» не на чем.
 */
export const CRN_GAIN_USEFUL = 1.2;

export function crnGainText(gain: number): string {
  if (!Number.isFinite(gain)) return ' · CRN: мерить не из чего (разностей нет)';
  if (gain < 1) return ` · ⚠ CRN ВРЕДИТ: ×${gain.toFixed(2)} — на этом рычаге парность ХУЖЕ независимых сидов`;
  if (gain < CRN_GAIN_USEFUL) return ` · CRN не помог (×${gain.toFixed(2)})`;
  return ` · CRN сузил SE в ${gain.toFixed(2)} раза`;
}

/** Однострочник для полосы торнадо (значимость обязана быть в тексте, а не в цвете). */
export function tornadoRowText(e: TornadoEntry): string {
  const sig = e.significant ? '' : ' · в пределах шума';
  const rounded = e.rounded ? ' · сдвиг округлён (целочисленный рычаг)' : '';
  const one = e.oneSided ? ' · одностороннее плечо' : '';
  if (!Number.isFinite(e.elasticity)) {
    // ревью 1e5f9b1: у вилки причина своя («в вилке нет ни одного целого») — она главнее общей «плеча нет»
    return `${e.param.label}: эластичность НЕ ПОСЧИТАНА — ${e.rangeNote ?? e.downNote ?? e.upNote ?? 'оба плеча не удались'}`;
  }
  // ревью 05edf2f: у людей — те же целые края, что в плечах и в вердикте (1.5…3.2 → 2…3)
  const int = e.param.kind === 'servers';
  const eLo = Math.min(e.range?.lo ?? 0, e.range?.hi ?? 0);
  const eHi = Math.max(e.range?.lo ?? 0, e.range?.hi ?? 0);
  const iLo = int ? Math.max(1, Math.ceil(eLo)) : eLo;
  const iHi = int ? Math.floor(eHi) : eHi;
  const [shLo, shHi] = int && iLo > iHi ? [eLo, eHi] : [iLo, iHi];
  const byRange = e.range !== undefined ? ` · по вилке ${numText(shLo, int)}…${numText(shHi, int)} (${TAG_LABEL[e.range.tag]}), размах итога ${fmt(e.swing)}${e.rangeNote !== undefined ? ` · ⚠ ${e.rangeNote}` : ''}` : '';
  return `${e.param.label}: E = ${fmt(e.elasticity)} ± ${fmt(e.elasticitySe)}${byRange}${sig}${one}${rounded}${crnGainText(e.crnGain)}`;
}

/** Подпись под торнадо: без размера сдвига рейтинг не имеет смысла. */
export function tornadoCaption(rep: TornadoReport): string {
  if (rep.refusal !== undefined) return `⛔ Торнадо не построено: ${rep.refusal}`;
  const sig = rep.entries.filter((e) => e.significant).length;
  const ranged = rep.entries.filter((e) => e.range !== undefined).length;
  if (ranged > 0) {
    return (
      `Метрика: ${rep.metricLabel}. По вилкам: ${ranged} параметр(ов) двигались до краёв своей вилки из меток ` +
      `(замер / условно / интервью), остальные ±${pct(rep.shift)}. Ранг — по размаху итога: что сильнее двигает ` +
      `результат при том, что мы про параметр знаем. Общие случайные числа (seed=${rep.seed}, R=${rep.R}). ` +
      `Значимых ${sig} из ${rep.entries.length}; ${rep.blocked.length} заблокировано. Прогонов ${rep.runs}. ` +
      `⚠ Параметры без вилки (±${pct(rep.shift)}) и с вилкой сравнимы лишь условно — задай вилки, где знаешь разброс.`
    );
  }
  return (
    `Метрика: ${rep.metricLabel}. Сдвиг КАЖДОГО параметра ±${pct(rep.shift)} — одинаковый ОТНОСИТЕЛЬНЫЙ, ` +
    `поэтому рычаги разной размерности сопоставимы; E безразмерна (Δитог/итог на Δпараметр/параметр). ` +
    `Общие случайные числа (seed=${rep.seed}, R=${rep.R}), разности парные. ` +
    `Значимых рычагов ${sig} из ${rep.entries.length}; ${rep.blocked.length} заблокировано. ` +
    `Прогонов ${rep.runs}, событий ~${Math.round(rep.events).toLocaleString('ru-RU')}. ` +
    `⚠ Ранг зависит от размера сдвига: при другом ±% порядок может измениться.`
  );
}

/* ═══════════════════════ 8. эталонная сцена расхождения ═══════════════════════ */

/**
 * СЦЕНА, НА КОТОРОЙ ТРИ ОТВЕТА УКАЗЫВАЮТ НА ТРИ РАЗНЫХ УЗЛА.
 * Построена намеренно; замер — в `sensitivity.test.ts` (блок «DoD»).
 *
 * Топология: SRC → SLOW → FRAGILE →(0.5 %)→ RARE → SINK, иначе прямо в SINK.
 *
 *  • `SLOW` — УЗКОЕ МЕСТО ПО УРОВНЮ. Одиночный прибор при ρ=0.78: через него
 *    проходят ВСЕ заявки, и суммарное ожидание (`delayContribution`) на нём
 *    больше всех. При этом ожидание копится ровно, от прогона к прогону мало
 *    пляшет и рычаг его посредственный (ρ далеко от единицы).
 *
 *  • `RARE` — ИСТОЧНИК РАЗБРОСА. Заходит туда 1 заявка из 200, но сидит долго
 *    (τ=100 при τ соседей ≈1 и ≈9). Суммарное ожидание там МЕНЬШЕ, чем на
 *    `SLOW`, — узким местом его никто не назовёт. Но именно он швыряет итог от
 *    прогона к прогону: разброс среднего по узлу ∝ cv²/n, и при ≈90 визитах за
 *    окно (против ≈18 000 у соседей) он забирает бо́льшую часть дисперсии итога.
 *
 *  • `FRAGILE` — РЫЧАГ. Многоприборный узел (12 приборов) при ρ≈0.78. Ожидания
 *    на нём меньше, чем на `SLOW` (много приборов хорошо усредняют), но он ближе
 *    всех к обрыву: относительное изменение его τ или числа приборов бьёт по
 *    итогу сильнее любого другого рычага. Плюс на нём висит развилка в `RARE` —
 *    самая чувствительная доля сети.
 *
 * ⚠ Сцена НЕ вырождена: узлы различаются τ (0.78 / 9.36 / 100), числом приборов
 * (1 / 12 / 1) и долей потока (1 / 1 / 0.005). Сцена, где станции одинаковы, не
 * отличила бы «торнадо работает» от «торнадо вернуло первый узел».
 *
 * ── 🔴 ПОЧЕМУ ЗДЕСЬ ρ=0.78 И ОКНО 20 000, А НЕ 0.70 И 12 000 ────────────────
 *
 * Ревью Ф51-Б3 (H-1) поменяло ОДИН только сид 42 → 11 — и штатный DoD-тест
 * упал: `ГДЕ ДОЛГО` дал `RARE` вместо `SLOW`, три узла схлопнулись в два.
 * Свип по 16 сидам на СТАРОЙ сцене (ρ=0.70, окно 12 000, R=10):
 *
 *   три разных узла — 11 сидов из 16;
 *   сломано 5: на сидах 2, 5, 11, 64 `delayContribution` у RARE ПЕРЕГНАЛ SLOW
 *   (отношение SLOW/RARE падало до 0.72 при заявленном «втрое больше»),
 *   на сиде 8 источником разброса оказался FRAGILE, а не RARE.
 *
 * То есть DoD держался на везении сида — ровно тот дефект, который в проекте
 * уже случался (DoD оказывался артефактом seed=7) и записан как урок.
 *
 * ПРИЧИНА, а не симптом. Уровень ожидания на RARE — это СУММА по ≈50 визитам за
 * старое окно, каждый из которых при cv=2 и τ=100 огромен: относительный
 * разброс такой суммы ∝ 1/√n ≈ 14 %, и хвост легко перекрывал полуторакратный
 * зазор до SLOW. Через SLOW за то же окно проходят ВСЕ заявки (≈10 000 тогда,
 * ≈18 000 теперь), и его сумма стоит как вкопанная — замер по 12 сидам на
 * нынешней сцене: 44 758–48 559, разброс 8 %.
 *
 * ЧИНЕНО ДВУМЯ ЛЕЗВИЯМИ ПО ФИЗИКЕ, а не подбором сида:
 *
 *  1. ОКНО 12 000 → 20 000. Визитов в RARE становится ≈90 вместо ≈50, и
 *     относительный разброс его УРОВНЯ падает в √(90/50) ≈ 1.34 раза. На ДОЛИ
 *     дисперсии окно почти не влияет: и числитель, и знаменатель — средние по
 *     окну, их дисперсии убывают одинаково, так что RARE остаётся источником
 *     разброса. Замер это подтверждает (см. ниже).
 *  2. ρ SLOW 0.70 → 0.78. Ожидание на M/G/1 растёт как ρ/(1−ρ)·(1+cv²)/2·τ, то
 *     есть на заявку с 1.63 до 2.77 (×1.7).
 *
 * Вместе (больше заявок × дольше каждая) уровень SLOW поднимается с ≈14 700 до
 * ≈46 200 — замер даёт 46 230 на штатном сиде, и зазор до RARE перестаёт быть
 * полуторакратным.
 *
 * ЗАМЕР ПОСЛЕ ПОЧИНКИ (12 сидов, включая ВСЕ ПЯТЬ ломавших старую сцену):
 *
 *   три разных узла — 12 из 12;
 *   min SLOW/RARE по уровню = 1.21 (было 0.72), max = 4.47;
 *   min SLOW/FRAGILE = 2.11 (было 1.23);
 *   доля дисперсии RARE ≥ 0.437 (было 0.28), доля SLOW ≤ 0.345;
 *   min (доля RARE − доля FRAGILE) = 0.211 — источник разброса не «на волосок».
 *
 * ⚠ И ВСЁ РАВНО ЭТО УТВЕРЖДЕНИЕ ПРО СЦЕНУ, А НЕ ПРО МИР. Замок в тесте гоняет
 * ВСЕ 12 сидов, а не один: если следующая правка движка вернёт неустойчивость,
 * упадёт замок, а не пользователь. Формулировка «ВТРОЕ меньше» из прежнего
 * докблока УБРАНА как не соответствовавшая замеру (там было 1.54×).
 */
export function divergentScene(): SandboxNet {
  return {
    source: { lambda: 1, cv: 1 },
    stations: [
      {
        id: 'SLOW', label: 'узкое место',
        serviceMean: 0.78, serviceCv: 1, servers: 1,
        out: [{ to: 'FRAGILE', prob: 1 }],
      },
      {
        id: 'FRAGILE', label: 'у края',
        serviceMean: 9.36, serviceCv: 1, servers: 12,
        out: [{ to: 'RARE', prob: 0.005 }, { to: SANDBOX_SINK, prob: 0.995 }],
      },
      {
        id: 'RARE', label: 'редкий и длинный',
        serviceMean: 100, serviceCv: 2, servers: 1,
        out: [{ to: SANDBOX_SINK, prob: 1 }],
      },
    ],
  };
}

/** Параметры прогона, на которых замерена `divergentScene` (и DoD, и бюджет). */
export const DIVERGENT_CFG: SensRunCfg = {
  seed: 42, R: 10, warmup: 2_000, horizon: 20_000, metric: 'leadMean',
};

/**
 * Сиды, на КАЖДОМ из которых сцена обязана давать три разных узла.
 *
 * Список НЕ случайный: 2, 5, 8, 11 и 64 — ровно те, на которых ломалась старая
 * сцена. Замок, собранный из сидов, где и так всё хорошо, не замок.
 */
export const DIVERGENT_SEEDS: readonly number[] = [42, 1, 2, 3, 5, 7, 8, 11, 13, 64, 99, 2026];
