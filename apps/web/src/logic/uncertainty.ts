/**
 * Ф41 — неопределённость ПАРАМЕТРОВ как набор сценариев.
 *
 * Разделение, ради которого модуль существует отдельно от прогонов: у ответа
 * «что менять» два независимых источника разброса, и смешивать их нельзя.
 *
 * 1. **Шум прогона** — стохастика DES. Лечится репликациями, падает как 1/√R,
 *    считается парными разностями на общих сидах (CRN, механика Ф24).
 * 2. **Неопределённость параметров** — сколько данных было в логе. От числа
 *    репликаций НЕ зависит вообще: хоть тысяча прогонов при λ̂=0.72 не расскажет,
 *    что истинная λ могла быть 0.98. Лечится только новыми замерами.
 *
 * Если сложить их в одну «погрешность», пользователь сделает ровно неверный
 * вывод: добавит репликаций, увидит, как «погрешность» падает, и решит, что стало
 * точнее — хотя доминирующая часть разброса не сдвинулась ни на доллар.
 *
 * ЧТО ЭТО НЕ ЕСТЬ: доверительная область. Сценарии одно-параметрические (движется
 * один параметр, остальные в точке), а `worst-corner` — угол, совместная
 * уверенность которого НИЖЕ 95%. Слово «вероятность» здесь не употребляется.
 */
import type { Estimate } from '@ops/analytic';
import { sourceRoute, type SandboxNet, type SandboxProvenance, type StationProvenance } from './sandbox.js';
import { sameJournalNumber } from './origin.js';

/**
 * Б-422: число в подписи сдвига — не больше `d` знаков после запятой и без хвоста нулей («λ 2.4 → 3.4», а не «→ 3.4000»);
 * то же округление, что было у `toFixed(d)`, — меняется только запись.
 */
export function shiftNum(x: number, d: number): string {
  return Number.isFinite(x) ? String(Number(x.toFixed(d))) : String(x);
}

export type ScenarioId =
  | 'base'
  | 'lambda-lo' | 'lambda-hi'
  | 'tau-lo' | 'tau-hi'
  | 'cv-lo' | 'cv-hi'
  | 'worst-corner';

export interface Scenario {
  id: ScenarioId;
  label: string;
  /** сеть с подставленными параметрами сценария (структура НЕ меняется) */
  net: SandboxNet;
  /** что именно сдвинуто — для отчёта, чтобы вердикт можно было оспорить */
  shifts: string[];
}

export interface ScenarioSet {
  /** всегда непустой: первый элемент — `base` (точечные оценки) */
  scenarios: Scenario[];
  /** известно ли вообще, откуда числа */
  hasProvenance: boolean;
  /**
   * Почему сценариев меньше, чем могло быть. Пустой список при `hasProvenance=false`
   * недопустим: «не знаю» обязано быть сказано вслух.
   */
  notes: string[];
}

/**
 * Допуск сверки «число в сети ↔ число в замере».
 *
 * `netFromEstimates` кладёт в сеть `sig4(value)` (4 значащих цифры), а в провенанс —
 * сырую оценку, поэтому точного равенства не бывает никогда. 1e-3 с запасом
 * покрывает округление (относительная ошибка sig4 ≤ 5e-4) и при этом ловит любую
 * осмысленную ручную правку.
 */
// Б1 шаг 2: правило «то же число» — одно, в origin.ts (раньше здесь была своя копия)
const sameNumber = sameJournalNumber;

/** Интервал пригоден, если он конечен и не вырожден. */
function usableCi<T extends Estimate>(e: T | undefined): e is T {
  return (
    e !== undefined &&
    Number.isFinite(e.value) &&
    Number.isFinite(e.ci.lo) &&
    Number.isFinite(e.ci.hi) &&
    e.ci.hi > e.ci.lo
  );
}

interface StationShift {
  id: string;
  lo: number;
  hi: number;
}

function withStations(net: SandboxNet, patch: (id: string) => Partial<{ serviceMean: number; serviceCv: number }>): SandboxNet {
  return {
    ...net,
    stations: net.stations.map((s) => ({ ...s, ...patch(s.id), out: s.out.map((e) => ({ ...e })) })),
  };
}

/**
 * Сценарии из провенанса. Чистая функция: прогонов не делает, только собирает
 * варианты сети.
 *
 * ГЛАВНАЯ ЧЕСТНОСТЬ ЗДЕСЬ — проверка на ручную правку. Провенанс живёт в сети и
 * переживает копии, поэтому пользователь мог поправить τ узла руками, а интервал
 * остался бы от замера — и артефакт двигал бы параметр вокруг числа, которого в
 * сети уже нет. Сверяем значение в сети со значением замера в момент
 * использования; расходится — интервал к этому параметру больше не относится,
 * и об этом пишется отдельная строка.
 */
export function buildScenarios(net: SandboxNet): ScenarioSet {
  const base: Scenario = { id: 'base', label: 'база (точечные оценки)', net, shifts: [] };
  const prov: SandboxProvenance | undefined = net.provenance;
  if (!prov) {
    return {
      scenarios: [base],
      hasProvenance: false,
      notes: [
        'Неопределённость параметров НЕИЗВЕСТНА: сеть собрана вручную, интервалов замера у неё нет. ' +
        'Показан только шум прогона — это НЕ значит, что параметры точны, это значит, что про их точность ничего не известно.',
      ],
    };
  }

  const notes: string[] = [];
  const byId = new Map<string, StationProvenance>();
  for (const p of prov.stations) byId.set(p.id, p);

  /* ── λ входа ── */
  const headId = sourceRoute(net);
  const headProv = byId.get(headId);
  let lambdaCi: { lo: number; hi: number } | null = null;
  const lamEst = headProv?.lambda;
  const lamN = lamEst?.n ?? 0;
  if (lamEst === undefined) {
    notes.push(`Интервал λ недоступен: у входного узла «${headId}» нет замера интенсивности.`);
  } else if (!usableCi(lamEst)) {
    notes.push(`Интервал λ вырожден или бесконечен (n=${lamN}) — сценарии по λ не строятся.`);
  } else if (!sameNumber(net.source.lambda, lamEst.value)) {
    notes.push(
      `λ правлена вручную (в сети ${net.source.lambda}, в замере ${lamEst.value.toFixed(4)}) — ` +
      'интервал замера к этому числу больше не относится, сценарии по λ не строятся.',
    );
  } else if (lamEst.ci.lo <= 0) {
    /**
     * Раньше сюда подставлялась сама база — и получался сценарий «λ 2.4 → 2.4»:
     * отчёт одновременно писал «пропущен» и печатал строку сдвига, а на дубликат
     * уходило (1+F) прогонов DES (ревью Ф41, M-11). Теперь сторона действительно
     * пропускается, и остаётся только верхняя.
     */
    notes.push('Нижняя граница λ не положительна — сценарий «спрос слабее» НЕ строится (нулевой поток не моделируется), считается только верхняя граница.');
    lambdaCi = { lo: Number.NaN, hi: lamEst.ci.hi };
  } else {
    lambdaCi = { lo: lamEst.ci.lo, hi: lamEst.ci.hi };
  }

  /* ── τ станций ── */
  const tauShifts: StationShift[] = [];
  let tauEdited = 0;
  for (const st of net.stations) {
    const p = byId.get(st.id);
    if (!p || !usableCi(p.serviceMean)) continue;
    if (!sameNumber(st.serviceMean, p.serviceMean.value)) {
      tauEdited++;
      continue;
    }
    if (p.serviceMean.ci.lo > 0) tauShifts.push({ id: st.id, lo: p.serviceMean.ci.lo, hi: p.serviceMean.ci.hi });
  }
  if (tauEdited > 0) {
    notes.push(`τ правлено вручную у ${tauEdited} узл(ов) — их интервалы в сценарии не входят.`);
  }

  /* ── cv (обслуживания и входа) ── */
  const cvShifts: StationShift[] = [];
  let cvEdited = 0;
  for (const st of net.stations) {
    const p = byId.get(st.id);
    if (!p || !usableCi(p.serviceCv)) continue;
    if (!sameNumber(st.serviceCv, p.serviceCv.value)) {
      cvEdited++;
      continue;
    }
    cvShifts.push({ id: st.id, lo: Math.max(0, p.serviceCv.ci.lo), hi: p.serviceCv.ci.hi });
  }
  if (cvEdited > 0) {
    notes.push(`cv обслуживания правлен вручную у ${cvEdited} узл(ов) — их интервалы в сценарии не входят.`);
  }
  let srcCv: { lo: number; hi: number } | null = null;
  if (headProv && usableCi(headProv.arrivalCv) && sameNumber(net.source.cv, headProv.arrivalCv.value)) {
    srcCv = { lo: Math.max(0, headProv.arrivalCv.ci.lo), hi: headProv.arrivalCv.ci.hi };
  }

  const scenarios: Scenario[] = [base];

  const lambdaNet = (side: 'lo' | 'hi'): SandboxNet => ({
    ...net,
    source: { ...net.source, lambda: lambdaCi![side] },
  });
  if (lambdaCi && Number.isFinite(lambdaCi.lo)) {
    scenarios.push({
      id: 'lambda-lo',
      label: 'спрос слабее замера (λ на нижней границе)',
      net: lambdaNet('lo'),
      shifts: [`λ ${net.source.lambda} → ${shiftNum(lambdaCi.lo, 4)}`],
    });
  }
  if (lambdaCi) {
    scenarios.push({
      id: 'lambda-hi',
      label: 'спрос сильнее замера (λ на верхней границе)',
      net: lambdaNet('hi'),
      shifts: [`λ ${net.source.lambda} → ${shiftNum(lambdaCi.hi, 4)}`],
    });
  }

  const tauNet = (side: 'lo' | 'hi'): SandboxNet => {
    const m = new Map(tauShifts.map((s) => [s.id, s]));
    return withStations(net, (id) => (m.has(id) ? { serviceMean: m.get(id)![side] } : {}));
  };
  /**
   * Ревью Ф41 (M-10): при нескольких узлах «τ на верхней границе» двигает τ у ВСЕХ
   * сразу, то есть это K-мерный угол с совместной уверенностью ≈0.95^K (для K=3
   * это 0.86), а подпись обещала одно-параметрический сдвиг. Плодить сценарий на
   * каждый узел — умножать прогоны на число узлов; честнее назвать вещи именами.
   */
  const jointNote = (k: number): string =>
    k > 1 ? ` · сдвинуты ${k} узла(ов) СРАЗУ, совместная уверенность ниже 95%` : '';

  if (tauShifts.length > 0) {
    for (const side of ['lo', 'hi'] as const) {
      scenarios.push({
        id: side === 'lo' ? 'tau-lo' : 'tau-hi',
        label: (side === 'lo' ? 'обработка быстрее замера (τ на нижней границе)' : 'обработка медленнее замера (τ на верхней границе)') + jointNote(tauShifts.length),
        net: tauNet(side),
        shifts: tauShifts.map((s) => `τ «${s.id}» → ${shiftNum(s[side], 4)}`),
      });
    }
  }

  const cvNet = (side: 'lo' | 'hi'): SandboxNet => {
    const m = new Map(cvShifts.map((s) => [s.id, s]));
    const shifted = withStations(net, (id) => (m.has(id) ? { serviceCv: m.get(id)![side] } : {}));
    return srcCv ? { ...shifted, source: { ...shifted.source, cv: srcCv[side] } } : shifted;
  };
  if (cvShifts.length > 0 || srcCv) {
    for (const side of ['lo', 'hi'] as const) {
      const shifts = cvShifts.map((s) => `cv «${s.id}» → ${shiftNum(s[side], 3)}`);
      if (srcCv) shifts.push(`cv входа → ${shiftNum(srcCv[side], 3)}`);
      scenarios.push({
        id: side === 'lo' ? 'cv-lo' : 'cv-hi',
        label: (side === 'lo' ? 'разброс меньше замера (cv на нижней границе)' : 'разброс больше замера (cv на верхней границе)') + jointNote(cvShifts.length + (srcCv ? 1 : 0)),
        net: cvNet(side),
        shifts,
      });
    }
  }

  /**
   * Пессимистичный угол. СОВМЕСТНАЯ уверенность здесь НИЖЕ 95%: это произведение
   * границ независимых интервалов, а не 95%-область. Он нужен как ответ на вопрос
   * «а если не повезёт во всём сразу», и обязан быть подписан именно так.
   * Строится только когда сдвигается минимум два параметра — иначе он дубль.
   */
  const cornerDirections = [lambdaCi ? 1 : 0, tauShifts.length > 0 ? 1 : 0, cvShifts.length > 0 || srcCv ? 1 : 0].reduce(
    (a, b) => a + b,
    0,
  );
  if (cornerDirections >= 2) {
    let corner = net;
    const shifts: string[] = [];
    if (lambdaCi) {
      corner = { ...corner, source: { ...corner.source, lambda: lambdaCi.hi } };
      shifts.push(`λ → ${shiftNum(lambdaCi.hi, 4)}`);
    }
    if (tauShifts.length > 0) {
      const m = new Map(tauShifts.map((s) => [s.id, s]));
      const patched = withStations(corner, (id) => (m.has(id) ? { serviceMean: m.get(id)!.hi } : {}));
      corner = { ...patched, source: corner.source };
      shifts.push(...tauShifts.map((s) => `τ «${s.id}» → ${shiftNum(s.hi, 4)}`));
    }
    if (cvShifts.length > 0 || srcCv) {
      const m = new Map(cvShifts.map((s) => [s.id, s]));
      const patched = withStations(corner, (id) => (m.has(id) ? { serviceCv: m.get(id)!.hi } : {}));
      corner = srcCv ? { ...patched, source: { ...patched.source, cv: srcCv.hi } } : patched;
      shifts.push(...cvShifts.map((s) => `cv «${s.id}» → ${shiftNum(s.hi, 3)}`));
      if (srcCv) shifts.push(`cv входа → ${shiftNum(srcCv.hi, 3)}`);
    }
    scenarios.push({
      id: 'worst-corner',
      label: 'пессимистичный угол (совместная уверенность НИЖЕ 95%)',
      net: corner,
      shifts,
    });
  }

  if (scenarios.length === 1) {
    notes.push('Ни один параметр не даёт пригодного интервала — показан только базовый сценарий.');
  }
  return { scenarios, hasProvenance: true, notes };
}

/**
 * Подпись про природу разброса. Выносится сюда, а не в компонент: формулировка
 * — часть смысла, и она обязана быть одинаковой на экране и в выгрузке.
 */
export function spreadDisclaimer(set: ScenarioSet): string {
  if (!set.hasProvenance) {
    return 'Диапазон по сценариям не построен: интервалов замера у этой сети нет. Показан только шум прогона.';
  }
  if (set.scenarios.length < 2) {
    return (
      'Диапазон по сценариям НЕ построен: ни один параметр не дал пригодного интервала — ' +
      'посчитан только базовый случай. Показан лишь шум прогона.'
    );
  }
  return (
    `Диапазон по ${set.scenarios.length} сценариям параметров — это НЕ доверительный интервал и не вероятность. ` +
    'Сценарии двигают по одной ВЕЛИЧИНЕ (λ, τ, cv) на границу её интервала; если узлов несколько, τ и cv ' +
    'сдвигаются у всех сразу — такой сценарий, как и «пессимистичный угол», имеет совместную уверенность НИЖЕ 95% ' +
    '(это помечено в его названии). Репликациями этот разброс не лечится — только новыми данными.'
  );
}
