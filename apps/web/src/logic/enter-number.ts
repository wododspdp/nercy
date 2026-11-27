/**
 * А1 (ввод в моменте): число одним действием — значение, вилка, источник (вид, роль, дата, заметка) и «решено».
 * Метка выводится из вида источника (замер / из интервью / условно), уверенность — по правилу `confidenceOf`
 * через `originOf`. Человек не выбирает метку отдельно: он говорит «кто и откуда», остальное — следствие.
 *
 * Правила:
 *   • число то же, что в модели → источник ДОБАВЛЯЕТСЯ к прежней метке (второй вид от другой роли — «подтверждено»);
 *   • число другое → прежняя метка о прежнем числе: она заменяется новой (источники, «решено», число замера уходят);
 *   • «не задано» снимается всегда: число названо;
 *   • ничего тихо не подменяется: люди — целые (не округляем), λ при профиле — отказ (поток задаёт профиль),
 *     число вне своей вилки — отказ.
 */
import type { SandboxNet } from './sandbox.js';
import type { SourceKind } from './vars/types.js';
import {
  addSource, edgePath, FIELD_LABEL, markStale, shareMoveProblem, paramValue, sameMarkedNumber, setMark, valueProblem, withParam,
  type ParamMark, type ParamTag,
} from './param-marks.js';

export interface EnterInput {
  value: number;
  lo?: number | undefined;
  hi?: number | undefined;
  kind: SourceKind;
  role?: string | undefined;
  date?: string | undefined;
  note?: string | undefined;
  decided?: boolean | undefined;
}

/** Метка из вида источника: засёк сам или выгрузка системы — замер; со слов — интервью; регламент или расчёт — условно. */
export const TAG_BY_KIND: Record<SourceKind, ParamTag> = {
  observation: 'measured', system: 'measured', log: 'measured',
  interview: 'interview',
  document: 'assumed', analytics: 'assumed',
};

/** Сила метки: замер сильнее слов, слова сильнее допущения. Новый источник метку не понижает. */
const RANK: Record<ParamTag, number> = { gap: 0, assumed: 1, interview: 2, measured: 3 };

export interface EnterResult {
  net: SandboxNet;
  /** число в модели изменилось (прогон и карточка решения — про прежнюю сеть) */
  changed: boolean;
}

/** Записать число с источником. Отказ — Error с причиной словами; сеть не меняется. */
export function enterNumber(net: SandboxNet, path: string, input: EnterInput): EnterResult {
  const v = input.value;
  if (!Number.isFinite(v)) throw new Error('впиши число');
  if (path === 'source.lambda' && net.source.profile !== undefined) {
    throw new Error('поток задан профилем по часам — правь профиль; поле λ здесь только ориентир');
  }
  // ревью b62ebf0 (LOW-3): числа, которые движок не читает, — не записываем (иначе «записано», а модель та же)
  if (path === 'source.cv' && net.source.profile !== undefined) {
    throw new Error('при профиле по часам разброс прихода задаёт сам профиль — это число модель не читает');
  }
  const owner = net.stations.find((s) => `${s.id}.servers` === path);
  if (owner?.staffedBy === 'pool') throw new Error('люди шага берутся из пула — число шага модель не читает; правь пул');
  const before = paramValue(net, path);
  // Б2/Б3: ставку, своё время типа и единицу времени ввод может задать ВПЕРВЫЕ (их «нет» — это «не задано»);
  // у остальных чисел «нет» значит «нет хозяина» — отказ
  const firstTime = /^(?!person\.|class\.)[^.]+\.rate$|^person\.[^.]+\.rate$|^class\.[^.]+\.serviceMean$|^costs\.unitsPerWeek$/.test(path);
  if (before === undefined && !firstTime) throw new Error(`числа «${path}» в модели нет`);
  // ревью 532ba06 (L1): ставку шага пула модель не читает — платят людям пула
  const rateOwner = /^(?!person\.)([^.]+)\.rate$/.exec(path);
  if (rateOwner !== null && net.stations.find((s) => s.id === rateOwner[1])?.staffedBy === 'pool') {
    throw new Error('шаг ведут люди пула — его ставку модель не читает; ставка — у людей пула');
  }
  if (before === undefined && rateOwner !== null && !net.stations.some((s) => `${s.id}.rate` === path)) {
    throw new Error(`числа «${path}» в модели нет: такого шага нет`);
  }
  const bad = valueProblem(path, v);
  if (bad !== null) throw new Error(bad);

  const same = before !== undefined && sameMarkedNumber(path, before, v);
  const old = net.params?.[path];
  // прежняя метка годится только о том же числе; «не задано» — заглушка, от неё остаётся лишь вилка
  // устаревшая метка (число правили после замера) — тоже о прежнем числе
  const base: ParamMark | undefined = same && old !== undefined && old.tag !== 'gap' && !markStale(net, path, old) ? old : undefined;
  const derived = TAG_BY_KIND[input.kind];
  const tag: ParamTag = base !== undefined && RANK[base.tag] >= RANK[derived] ? base.tag : derived;
  const lo = input.lo ?? base?.lo ?? (old?.tag === 'gap' ? old.lo : undefined);
  const hi = input.hi ?? base?.hi ?? (old?.tag === 'gap' ? old.hi : undefined);
  // ревью b62ebf0 (MED-1): унаследованная вилка (прежней метки или заглушки) — тоже вилка этого числа
  if (lo !== undefined && hi !== undefined && lo > hi) throw new Error(`вилка: мин ${lo} больше макс ${hi}`);
  if ((lo !== undefined && v < lo) || (hi !== undefined && v > hi)) {
    throw new Error(`число ${v} вне вилки ${lo ?? '…'}–${hi ?? '…'}${input.lo === undefined || input.hi === undefined ? ' (часть вилки — от прежней метки; задай мин и макс заново)' : ''}`);
  }
  const { lo: _l, hi: _h, decided: _d, tag: _t, ...rest } = base ?? { tag };
  const draft: ParamMark = {
    ...rest,
    tag,
    ...(lo !== undefined ? { lo } : {}),
    ...(hi !== undefined ? { hi } : {}),
    ...(input.decided === true || base?.decided === true ? { decided: true as const } : {}),
  };
  // источник проверяется до любой записи (вид, роль или заметка, дата, похожее на ключ)
  const mark = addSource(draft, { kind: input.kind, role: input.role ?? '', date: input.date ?? '', note: input.note ?? '' });
  const moved = same ? net : withParam(net, path, v);
  // допустимость краёв вилки (λ > 0, доля 0…1) проверяет setMark
  return { net: setMark(moved, path, mark), changed: !same };
}

/** `value` нет — число ещё не задано (ставка, своё время типа, единица): ввод задаёт его впервые. */
export interface EnterFieldSpec { path: string; label: string; value?: number }

/**
 * Какие числа шага можно ввести формой: время, разброс, люди (если не пул) и доли переходов — по одной на цель
 * (в цель с двумя рёбрами путь доли не однозначен — такую долю не предлагаем).
 */
export function stationEnterFields(net: SandboxNet, id: string): EnterFieldSpec[] {
  const st = net.stations.find((s) => s.id === id);
  if (st === undefined) return [];
  const name = (to: string): string => (to === 'SINK' ? 'выход' : net.stations.find((s) => s.id === to)?.label?.trim() || to);
  const out: EnterFieldSpec[] = [
    { path: `${id}.serviceMean`, label: FIELD_LABEL.serviceMean, value: st.serviceMean },
    { path: `${id}.serviceCv`, label: FIELD_LABEL.serviceCv, value: st.serviceCv },
  ];
  // люди из пула — число шага движок не берёт; вводить его — тихо ничего не изменить
  if (st.staffedBy !== 'pool') out.push({ path: `${id}.servers`, label: FIELD_LABEL.servers, value: st.servers });
  // Б2/Б3: ставка своих людей шага (у шага пула платят людям пула — их ставки в «числах модели»)
  if (st.staffedBy !== 'pool') out.push({ path: `${id}.rate`, label: 'ставка', value: st.rate });
  const targets = st.out.map((e) => e.to);
  for (const to of new Set(targets)) {
    if (targets.filter((t) => t === to).length !== 1) continue;
    // ревью b62ebf0 (LOW-2): долю, которую не сдвинуть (единственный выход, доли по классам), — не предлагаем
    if (st.out.length < 2 || shareMoveProblem(net, edgePath(id, to)) !== null) continue;
    out.push({ path: edgePath(id, to), label: `доля → ${name(to)}`, value: st.out.find((e) => e.to === to)!.prob });
  }
  return out;
}

/** Числа входа для формы: λ и cv; при профиле λ(t) — ни одного (поток и разброс задаёт профиль). */
export function sourceEnterFields(net: SandboxNet): EnterFieldSpec[] {
  if (net.source.profile !== undefined) return [];
  return [
    { path: 'source.lambda', label: FIELD_LABEL.lambda, value: net.source.lambda },
    { path: 'source.cv', label: FIELD_LABEL.cv, value: net.source.cv },
  ];
}

/**
 * Б2/Б3: числа модели вне шагов — ставки людей пула, доли и времена типов заявок, единица времени. Нет значения
 * (ставка не задана) — поле пустое: ввод задаёт число вместе с источником.
 */
export function modelEnterFields(net: SandboxNet): EnterFieldSpec[] {
  const out: EnterFieldSpec[] = [];
  for (const r of net.resources ?? []) out.push({ path: `person.${r.id}.rate`, label: `ставка: ${r.label?.trim() || r.id}`, value: r.rate });
  for (const c of net.source.classes ?? []) {
    out.push({ path: `class.${c.id}.share`, label: `вес типа «${c.id}» (доли нормируются)`, value: c.share });
    out.push({ path: `class.${c.id}.serviceMean`, label: `время типа «${c.id}»`, value: c.serviceMean });
  }
  out.push({ path: 'costs.unitsPerWeek', label: 'единица времени (ед. в неделе: 168 — часы)', value: net.costs?.unitsPerWeek });
  return out;
}
