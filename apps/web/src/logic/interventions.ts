/**
 * Ф41 — словарь интервенций: чем вообще можно чинить систему.
 *
 * Ранжируются КОНКРЕТНЫЕ интервенции с величинами («+1 прибор на ПРИЁМ»,
 * «τ −20%»), а не абстрактные параметры. Это прямое следствие урока Ф15: у
 * гладкой модели очереди ранг параметров по влиянию почти фиксирован структурно
 * (дискретный шаг c=+1 доминирует почти всегда), поэтому «проранжируй параметры»
 * игрируется одним зашитым ответом. Ранг интервенций зависит от их масштабов —
 * его приходится считать, а не помнить.
 *
 * Модуль ЧИСТЫЙ и без функций внутри данных: интервенция — запись, применение —
 * отдельная функция. Замыкание, таскающее сеть за собой, рано или поздно
 * применилось бы к устаревшей копии.
 */
import { MAX_SERVERS, SANDBOX_DLQ, type SandboxNet, type SandboxStation } from './sandbox.js';
import { bottleneckTrace, type HeatFrame } from './heatmap.js';

export type LeverKind =
  | 'add-server'
  | 'remove-server'
  | 'buffer'
  | 'faster'
  | 'less-variable'
  | 'shed-demand'
  | 'retry-backoff';

export interface Intervention {
  /** уникальный id: рычаг + узел */
  id: string;
  kind: LeverKind;
  /** узел, к которому применяется (у `shed-demand` — нет) */
  stationId?: string;
  /** величина рычага: +1 прибор, +5 слотов, 0.2 = «на 20%» */
  amount: number;
  label: string;
  /**
   * Разовая цена внедрения. `undefined` — НЕ ноль, а «не задана»: срок
   * окупаемости в этом случае не считается вовсе. Ноль означал бы «окупается
   * сразу», то есть выдавал бы незнание за хорошую новость.
   */
  capex?: number;
}

/** Потолок числа приборов — тот же, что у U-кривой Ф24, чтобы ответы были сравнимы. */
export { MAX_SERVERS };

/**
 * Несёт ли модель ОПЕРАЦИОННУЮ цену рычага.
 *
 * Асимметрия, вскрытая замером (30 случайных сетей): за приборы и буфер экономика
 * Ф24 платит каждый шаг (`serverCost`, `bufferCost`), а за «τ −20%» и «cv −0.3» —
 * не платит НИЧЕГО. В сравнении по Δприбыли бесплатный рычаг побеждал в 70%
 * случаев просто потому, что бесплатный.
 *
 * Мешать эти рычаги в один рейтинг нельзя: для «оплаченных» Δприбыли — полный
 * ответ, для «неоплаченных» — лишь ВЕРХНЯЯ ГРАНИЦА выгоды, из которой ещё
 * вычитается цена того, чтобы этого добиться. Артефакт обязан показывать их
 * раздельно и спрашивать цену, а не выдавать «ускорьтесь на 20%» за находку.
 */
export const LEVER_PAYS_IN_MODEL: Record<LeverKind, boolean> = {
  'add-server': true,
  'remove-server': true,
  buffer: true,
  'shed-demand': true,
  faster: false,
  'less-variable': false,
  'retry-backoff': false,
};

export function paysInModel(iv: Intervention): boolean {
  return LEVER_PAYS_IN_MODEL[iv.kind];
}

export interface LeverScales {
  /** насколько ускоряем обработку, доля (0.2 = на 20% быстрее) */
  fasterPct: number;
  /** абсолютное снижение cv обслуживания */
  cvDrop: number;
  /** насколько срезаем спрос, доля */
  shedPct: number;
  /** сколько слотов добавляем в буфер */
  bufferAdd: number;
}

export const DEFAULT_SCALES: LeverScales = {
  fasterPct: 0.2,
  cvDrop: 0.3,
  shedPct: 0.2,
  bufferAdd: 5,
};

function mapStation(net: SandboxNet, id: string, f: (s: SandboxStation) => SandboxStation): SandboxNet {
  return { ...net, stations: net.stations.map((s) => (s.id === id ? f({ ...s, out: s.out.map((e) => ({ ...e })) }) : s)) };
}

export class InterventionError extends Error {}

/**
 * Применение интервенции к сети. Чистая функция: возвращает НОВУЮ сеть.
 *
 * Провенанс переносится вместе с сетью — и это НЕ противоречие: сверка
 * «число в сети ↔ число замера» (`uncertainty.ts`) делается по БАЗОВОЙ сети,
 * а варианты интервенций уходят только в движок.
 */
export function applyIntervention(net: SandboxNet, iv: Intervention): SandboxNet {
  const need = (): string => {
    if (iv.stationId === undefined) throw new InterventionError(`${iv.kind}: интервенция требует узла`);
    if (!net.stations.some((s) => s.id === iv.stationId)) {
      throw new InterventionError(`${iv.kind}: узла «${iv.stationId}» нет в сети`);
    }
    return iv.stationId;
  };
  switch (iv.kind) {
    case 'add-server':
      return mapStation(net, need(), (s) => ({ ...s, servers: Math.min(MAX_SERVERS, s.servers + iv.amount) }));
    case 'remove-server': {
      const id = need();
      const st = net.stations.find((s) => s.id === id)!;
      if (st.servers - iv.amount < 1) throw new InterventionError(`${id}: нельзя убрать прибор — останется меньше одного`);
      return mapStation(net, id, (s) => ({ ...s, servers: s.servers - iv.amount }));
    }
    case 'buffer': {
      const id = need();
      const st = net.stations.find((s) => s.id === id)!;
      if (st.inputCap === undefined) throw new InterventionError(`${id}: буфер не ограничен — расширять нечего`);
      return mapStation(net, id, (s) => ({ ...s, inputCap: Math.max(1, (s.inputCap ?? 0) + iv.amount) }));
    }
    case 'faster':
      return mapStation(net, need(), (s) => ({ ...s, serviceMean: s.serviceMean * (1 - iv.amount) }));
    case 'less-variable':
      return mapStation(net, need(), (s) => ({ ...s, serviceCv: Math.max(0, s.serviceCv - iv.amount) }));
    case 'shed-demand':
      return { ...net, source: { ...net.source, lambda: net.source.lambda * (1 - iv.amount) } };
    case 'retry-backoff': {
      const id = need();
      const st = net.stations.find((s) => s.id === id)!;
      /**
       * Пауза перед повтором с полным джиттером (Brooker/AWS) — физика Ф29:
       * без паузы повтор при отказе «занято» бесполезен, а лавина повторов топит
       * систему сильнее исходного сбоя. База берётся от времени обслуживания узла:
       * ждать заметно меньше, чем длится обработка, бессмысленно.
       */
      return mapStation(net, id, (s) => ({
        ...s,
        out: s.out.map((e) =>
          e.retry && !e.retry.backoff
            ? { ...e, retry: { ...e.retry, backoff: { kind: 'expo' as const, base: st.serviceMean, factor: 2, jitter: 'full' as const } } }
            : e,
        ),
      }));
    }
    default: {
      const never: never = iv.kind;
      throw new InterventionError(`неизвестный рычаг: ${String(never)}`);
    }
  }
}

/**
 * Узлы, на которых имеет смысл чинить — из СЛЕДА затора (Ф23), а не из средней
 * загрузки. В стохастической системе горлышко переезжает (Roser et al.), и узел,
 * лидировавший треть времени, — такой же кандидат, как «главный»: средняя загрузка
 * этого не показывает, запись показывает.
 *
 * `minShare` — доля времени лидерства, ниже которой узел не рассматривается.
 */
export function focusFromTimeline(timeline: HeatFrame[], minShare = 0.15): string[] {
  const spans = bottleneckTrace(timeline);
  if (spans.length === 0) return [];
  const held = new Map<string, number>();
  let total = 0;
  for (const s of spans) {
    const d = s.to - s.from;
    held.set(s.node, (held.get(s.node) ?? 0) + d);
    total += d;
  }
  if (total <= 0) return [];
  return [...held.entries()]
    .filter(([, d]) => d / total >= minShare)
    .sort((a, b) => b[1] - a[1])
    .map(([id]) => id);
}

export interface CandidateOptions {
  /** узлы-кандидаты; пусто — берутся все станции сети */
  focus?: string[];
  scales?: Partial<LeverScales>;
  capex?: Partial<Record<LeverKind, number>>;
  /** потолок числа интервенций (защита от взрыва прогонов) */
  max?: number;
}

const fmtPct = (x: number): string => `${Math.round(x * 100)}%`;

/**
 * Генерация кандидатов. Рычаг предлагается только там, где он ФИЗИЧЕСКИ применим:
 * убрать прибор можно лишь при c≥2, расширить буфер — лишь при конечном буфере,
 * снизить разброс — лишь когда есть что снижать. Иначе список «рекомендаций»
 * наполовину состоял бы из вариантов, эквивалентных бездействию, и рейтинг
 * выглядел бы содержательнее, чем он есть.
 */
export function candidateInterventions(net: SandboxNet, opts: CandidateOptions = {}): Intervention[] {
  const sc: LeverScales = { ...DEFAULT_SCALES, ...opts.scales };
  const capex = opts.capex ?? {};
  const focus = opts.focus && opts.focus.length > 0 ? opts.focus : net.stations.map((s) => s.id);
  const targets = net.stations.filter((s) => focus.includes(s.id));
  const out: Intervention[] = [];
  const push = (iv: Omit<Intervention, 'capex'>): void => {
    const c = capex[iv.kind];
    out.push({ ...iv, ...(c !== undefined ? { capex: c } : {}) });
  };

  for (const st of targets) {
    const name = st.label ?? st.id;
    /**
     * 🔴 Ф50-Б3 (ревью, HIGH): у станции из пула приборов НЕТ — её мощность это
     * люди с навыком, и `servers` движок переписывает. Рычаги «+1/−1 прибор»
     * там физически неприменимы: замер ревьюера показал одинаковую физику при
     * растущей цене, то есть «−1 прибор» выглядел бы бесплатной экономией.
     * Правило этого модуля («рычаг предлагается только там, где применим»)
     * здесь просто не знало про пул.
     */
    const pooled = st.staffedBy === 'pool';
    if (!pooled && st.servers < MAX_SERVERS) {
      push({ id: `add-server:${st.id}`, kind: 'add-server', stationId: st.id, amount: 1, label: `+1 прибор на «${name}» (${st.servers}→${st.servers + 1})` });
    }
    if (!pooled && st.servers >= 2) {
      push({ id: `remove-server:${st.id}`, kind: 'remove-server', stationId: st.id, amount: 1, label: `−1 прибор на «${name}» (${st.servers}→${st.servers - 1})` });
    }
    if (st.inputCap !== undefined) {
      push({ id: `buffer:${st.id}`, kind: 'buffer', stationId: st.id, amount: sc.bufferAdd, label: `буфер «${name}» +${sc.bufferAdd} слотов (${st.inputCap}→${st.inputCap + sc.bufferAdd})` });
    }
    if (sc.fasterPct > 0) {
      push({ id: `faster:${st.id}`, kind: 'faster', stationId: st.id, amount: sc.fasterPct, label: `обработка на «${name}» быстрее на ${fmtPct(sc.fasterPct)} (τ ${st.serviceMean.toFixed(2)}→${(st.serviceMean * (1 - sc.fasterPct)).toFixed(2)})` });
    }
    if (st.serviceCv > 0.05 && sc.cvDrop > 0) {
      const to = Math.max(0, st.serviceCv - sc.cvDrop);
      push({ id: `less-variable:${st.id}`, kind: 'less-variable', stationId: st.id, amount: sc.cvDrop, label: `меньше разброса на «${name}» (cv ${st.serviceCv.toFixed(2)}→${to.toFixed(2)})` });
    }
    // Ф29: пауза добавляется только там, где повторы уже есть и они БЕЗ паузы
    if (st.out.some((e) => e.retry && !e.retry.backoff && e.to !== SANDBOX_DLQ)) {
      push({ id: `retry-backoff:${st.id}`, kind: 'retry-backoff', stationId: st.id, amount: 0, label: `пауза с джиттером перед повтором на «${name}»` });
    }
  }
  if (sc.shedPct > 0) {
    push({ id: 'shed-demand', kind: 'shed-demand', amount: sc.shedPct, label: `срезать спрос на ${fmtPct(sc.shedPct)} (λ ${net.source.lambda.toFixed(2)}→${(net.source.lambda * (1 - sc.shedPct)).toFixed(2)})` });
  }
  return opts.max !== undefined ? out.slice(0, opts.max) : out;
}
