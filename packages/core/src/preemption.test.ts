import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { simulate, type NetworkCfg, type RunCfg } from './sim.js';
import { preemptiveResumeWq, cobhamWq, conservationCheck, type PriorityClass } from '@ops/analytic';

/**
 * Ф50-Б7 — ВЫТЕСНЕНИЕ С ВОЗОБНОВЛЕНИЕМ В ДВИЖКЕ.
 *
 * Долг, ради которого блок написан: формула `preemptiveResumeWq` жила в
 * `@ops/analytic` БЕЗ физики — «непроверяемый практикой код гниёт молча», и
 * именно в ней прожила до второго ревью ложная теорема о законе сохранения.
 * Здесь физика появляется, и формула сверяется ЗАМЕРОМ, а не пересказом.
 *
 * ── МУТАЦИОННЫЙ ПРУФ (что именно проверено, а что НЕТ) ─────────────────────
 * Каждая мутация — правка ОДНОГО места движка + прогон этого файла с проверкой
 * КОДА ВОЗВРАТА. Красный = замок живой.
 *
 *   КРАСНЫЕ (замок держит):
 *     • `a.cls <= cls` → `<`   — жертвой становится РАВНЫЙ по важности: 3 теста
 *     • остаток не берётся (repeat вместо resume): 4 теста, ρ ушла в 1.0
 *     • прерванная возвращается в ХВОСТ очереди, а не в голову: 3 теста
 *     • снята проверка версии `ev.qseq !== pent.sseq`: прогон падает
 *       исключением «станция начала обслуживание исчезнувшей заявки»
 *     • возобновление заводит ВТОРУЮ строку ожидания: 4 теста
 *     • жертва — самый ВАЖНЫЙ (`a.cls > vcls` → `<`): 9 тестов
 *     • среди равных прерывают начатого РАНЬШЕ (`a.at > vat` → `<`): 1 тест
 *     • `preemptLower` всегда false (фича выключена): 9 тестов
 *     • остаток обнулён (`ent.rem = 0`): 5 тестов
 *     • конъюнкт `preemptLower(...)` убран из `deposit`: 6 тестов
 *
 *   ЗЕЛЁНЫЕ, И ЭТО НАЗВАНО, А НЕ СПРЯТАНО:
 *     • конъюнкт `st.preempt` в `deposit` — ПЕРФ-ГАРД, а не замок: без
 *       вытеснения карта `inSvc` пуста, и `preemptLower` всё равно вернёт
 *       false. Смысл конъюнкта — не платить обходом Map тем, у кого фичи нет.
 *     • половина `pent === undefined` в проверке устаревания — защитная:
 *       заявка на приборе не может исчезнуть (в очередях её нет, `maxVisits`
 *       срабатывает ПОСЛЕ завершения). Сценария, различающего поведение, я не
 *       построил, поэтому проверка помечена НЕ ПОКРЫТОЙ, а не выдана за
 *       доказанную.
 *
 * ⚠ СЦЕНА НАРОЧНО НЕВЫРОЖДЕННАЯ. Пять раз подряд в этой фазе замки держались на
 * сценах, где утверждение выполнялось СЛУЧАЙНО: одинаковые τ у классов,
 * одинаковые cv, `prob=1` в тандеме. Здесь у классов РАЗЛИЧАЮТСЯ все оси:
 *   λ  0.4 против 0.3
 *   τ  0.5 против 2      (в 4 раза)
 *   cv 2   против 0.3    (в 6.7 раза)
 * Ровно на такой сцене закон сохранения и ломается при вытеснении; на сцене с
 * равными τ и cv он выполнился бы тождественно и не проверил бы ничего.
 */

/** Тот же набор, что читает эталонная формула, — числа не выдуманы, а объявлены один раз. */
const CLASSES: PriorityClass[] = [
  { id: 'hi', lambda: 0.4, meanService: 0.5, cv: 2, priority: 1 },
  { id: 'lo', lambda: 0.3, meanService: 2, cv: 0.3, priority: 2 },
];

/** ρ = 0.4·0.5 + 0.3·2 = 0.8 — загрузка одна и та же у обеих дисциплин. */
const RHO = 0.8;

function scene(preempt: boolean): NetworkCfg {
  return {
    nodes: [
      {
        id: 'SRC',
        kind: 'source',
        // суммарный поток λ = 0.7; доли 0.4 и 0.3 нормируются движком
        interarrival: { kind: 'exponential', mean: 1 / 0.7 },
        route: 'S',
        classes: [
          { id: 'hi', share: 0.4, priority: 1, service: { kind: 'lognormal', mean: 0.5, cv: 2 } },
          { id: 'lo', share: 0.3, priority: 2, service: { kind: 'lognormal', mean: 2, cv: 0.3 } },
        ],
      },
      {
        id: 'S',
        kind: 'station',
        servers: 1,
        // распределение станции здесь не используется: у обоих классов своё
        service: { kind: 'exponential', mean: 1 },
        out: [{ to: 'SINK', prob: 1 }],
        ...(preempt ? { preemption: 'resume' as const } : {}),
      },
      { id: 'SINK', kind: 'sink' },
    ],
  };
}

const SEEDS = [1, 2, 3, 4, 5];
const HORIZON = 400_000;

interface Measured {
  hi: number;
  lo: number;
  rho: number;
  preemptions: number;
  servedTotal: number;
  servedByClass: number;
}

function measure(preempt: boolean): Measured {
  const acc: Measured = { hi: 0, lo: 0, rho: 0, preemptions: 0, servedTotal: 0, servedByClass: 0 };
  for (const seed of SEEDS) {
    const cfg: RunCfg = { seed, warmup: HORIZON * 0.1, horizon: HORIZON };
    const st = simulate(scene(preempt), cfg).stations[0]!;
    const bc = st.byClass!;
    acc.hi += bc[0]!.Wq;
    acc.lo += bc[1]!.Wq;
    acc.rho += st.rho;
    acc.preemptions += st.preemptions ?? 0;
    acc.servedTotal += st.served;
    acc.servedByClass += bc[0]!.served + bc[1]!.served;
  }
  const n = SEEDS.length;
  return {
    hi: acc.hi / n, lo: acc.lo / n, rho: acc.rho / n,
    preemptions: acc.preemptions / n, servedTotal: acc.servedTotal, servedByClass: acc.servedByClass,
  };
}

const PRE = measure(true);
const COB = measure(false);
const fPre = preemptiveResumeWq(CLASSES);
const fCob = cobhamWq(CLASSES);
const wqOf = (r: typeof fPre, id: string): number => r.classes.find((c) => c.id === id)!.Wq;

describe('Ф50-Б7 вытеснение: дисциплина ДЕЙСТВИТЕЛЬНО срабатывает', () => {
  it(`прерываний за прогон: ${PRE.preemptions.toFixed(0)} (у невытесняющей — ${COB.preemptions})`, () => {
    // ноль здесь означал бы «вытеснение объявлено, но не работает», и любой
    // вывод «важный класс ускорился» был бы куплен невытесняющим прогоном
    expect(PRE.preemptions).toBeGreaterThan(1_000);
    expect(COB.preemptions).toBe(0);
  });

  it('поле `preemptions` УСЛОВНОЕ: у сети без вытеснения его нет вовсе', () => {
    const withP = simulate(scene(true), { seed: 7, warmup: 100, horizon: 2_000 }).stations[0]!;
    const noP = simulate(scene(false), { seed: 7, warmup: 100, horizon: 2_000 }).stations[0]!;
    expect(Object.prototype.hasOwnProperty.call(withP, 'preemptions')).toBe(true);
    expect(Object.prototype.hasOwnProperty.call(noP, 'preemptions')).toBe(false);
  });

  it('возобновление НЕ удваивает счётчик: Σ по классам = served станции', () => {
    // если бы возобновлённая заявка заводила вторую строку ожидания, она попала
    // бы в `served` дважды — и «Wq упал» оказался бы арифметикой, а не физикой
    expect(PRE.servedByClass).toBe(PRE.servedTotal);
    expect(COB.servedByClass).toBe(COB.servedTotal);
  });
});

describe('Ф50-Б7 RESUME, а не REPEAT: работа не переделывается', () => {
  it(`загрузка станции ${PRE.rho.toFixed(4)} (вытеснение) против ${COB.rho.toFixed(4)} (Кобхэм), теория ${RHO}`, () => {
    /**
     * ГЛАВНЫЙ различитель дисциплин. При `preemptive-repeat` прерванная заявка
     * начиналась бы ЗАНОВО, и сделанная работа выбрасывалась: при ~86 тыс.
     * прерываний за прогон загрузка ушла бы много выше 0.8. Равенство ρ обеим
     * дисциплинам — прямое доказательство, что остаток НЕ пересэмплируется.
     */
    expect(PRE.rho).toBeGreaterThan(RHO - 0.01);
    expect(PRE.rho).toBeLessThan(RHO + 0.01);
    expect(Math.abs(PRE.rho - COB.rho)).toBeLessThan(0.01);
  });
});

describe('Ф50-Б7 приоритет ПЕРЕКЛАДЫВАЕТ ожидание, а не создаёт мощность', () => {
  it(`важный класс: Кобхэм ${COB.hi.toFixed(4)} → вытеснение ${PRE.hi.toFixed(4)} (в ${(COB.hi / PRE.hi).toFixed(2)} раза быстрее)`, () => {
    // при вытеснении высший класс НЕ ВИДИТ низших вовсе: в его ожидание входит
    // только остаточная работа своих же — отсюда трёхкратный разрыв
    expect(PRE.hi).toBeLessThan(COB.hi / 2.5);
  });

  it(`ЦЕНА названа: низший класс ${COB.lo.toFixed(4)} → ${PRE.lo.toFixed(4)} (+${((PRE.lo / COB.lo - 1) * 100).toFixed(1)} %)`, () => {
    // обе половины, а не только выгодная: ускорение важного оплачено низшим
    expect(PRE.lo).toBeGreaterThan(COB.lo);
  });
});

describe('Ф50-Б7 движок против эталонных формул @ops/analytic', () => {
  const relErr = (a: number, b: number): number => Math.abs(a - b) / b;

  it(`preemptive-resume: hi DES ${PRE.hi.toFixed(4)} vs формула ${wqOf(fPre, 'hi').toFixed(4)}; lo DES ${PRE.lo.toFixed(4)} vs ${wqOf(fPre, 'lo').toFixed(4)}`, () => {
    expect(relErr(PRE.hi, wqOf(fPre, 'hi'))).toBeLessThan(0.03);
    expect(relErr(PRE.lo, wqOf(fPre, 'lo'))).toBeLessThan(0.03);
  });

  it(`ФОРМУЛА НЕ ПОДХОДИТ ЧУЖОЙ ДИСЦИПЛИНЕ: hi по Кобхэму ${wqOf(fCob, 'hi').toFixed(4)} — это ${(wqOf(fCob, 'hi') / PRE.hi).toFixed(2)}× от замера`, () => {
    /**
     * Замок «сверено» обязан УМЕТЬ КРАСНЕТЬ. Если бы сцена была вырожденной,
     * обе формулы дали бы одно и то же, и совпадение с любой из них ничего не
     * значило бы. Здесь чужая формула промахивается втрое.
     */
    expect(relErr(PRE.hi, wqOf(fCob, 'hi'))).toBeGreaterThan(0.5);
    expect(relErr(COB.hi, wqOf(fPre, 'hi'))).toBeGreaterThan(0.5);
  });

  it(`non-preemptive (Cobham): hi DES ${COB.hi.toFixed(4)} vs ${wqOf(fCob, 'hi').toFixed(4)}; lo DES ${COB.lo.toFixed(4)} vs ${wqOf(fCob, 'lo').toFixed(4)}`, () => {
    expect(relErr(COB.hi, wqOf(fCob, 'hi'))).toBeLessThan(0.03);
    expect(relErr(COB.lo, wqOf(fCob, 'lo'))).toBeLessThan(0.03);
  });
});

describe('Ф50-Б7 закон сохранения Клейнрока ПО ЗАМЕРУ, а не по формуле', () => {
  /**
   * 🔴 ЗДЕСЬ ЖИЛА ЛОЖНАЯ ТЕОРЕМА. Docstring `priority.ts` до второго ревью
   * обещал, что `Σ ρ_k·Wq_k = ρ·R/(1−ρ)` держится «для любой work-conserving
   * дисциплины, в том числе preemptive-resume». Неверно: у прерванной заявки
   * остаточная работа МЕНЬШЕ полной S_k, и разложение ломается.
   *
   * До этого блока утверждение было проверено только формулой против самой
   * себя. Теперь в левую часть подставлены ЗАМЕРЕННЫЕ движком ожидания — это
   * независимая проверка, и невязка обязана быть НЕ НУЛЕВОЙ.
   */
  const consPre = conservationCheck(CLASSES, { hi: PRE.hi, lo: PRE.lo });
  const consCob = conservationCheck(CLASSES, { hi: COB.hi, lo: COB.lo });

  it(`вытеснение: Σρ·Wq = ${consPre.weighted.toFixed(4)} против инварианта ${consPre.invariant.toFixed(4)} — невязка ${(consPre.gap * 100).toFixed(2)} %`, () => {
    // ожидание блока — «около 3.8 %»; ноль означал бы, что вытеснения нет
    expect(consPre.gap).toBeGreaterThan(0.02);
    expect(consPre.gap).toBeLessThan(0.06);
  });

  it(`невытесняющая на ТОЙ ЖЕ сцене: невязка ${(consCob.gap * 100).toFixed(2)} % — закон держится`, () => {
    /**
     * Контроль, без которого предыдущий замок бессодержателен: невязка 3.8 %
     * должна быть СВОЙСТВОМ ДИСЦИПЛИНЫ, а не общей погрешностью замера. На той
     * же сцене, тем же движком, теми же сидами невытесняющий прогон даёт
     * невязку на порядок с лишним меньше.
     */
    expect(consCob.gap).toBeLessThan(0.01);
    expect(consPre.gap / consCob.gap).toBeGreaterThan(5);
  });
});

describe('Ф50-Б7 выбор жертвы: прерывают САМОГО НЕВАЖНОГО из работающих', () => {
  /**
   * ⚠ ЗАЧЕМ ОТДЕЛЬНАЯ СЦЕНА. На станции с ОДНИМ прибором правило выбора жертвы
   * непроверяемо: работающий один, выбирать не из кого. Замок на такой сцене
   * зеленел бы при ЛЮБОМ правиле — ровно та вырожденность, на которой в этой
   * фазе уже пять раз держались мёртвые замки. Здесь ДВА прибора и ТРИ класса,
   * и все три оси различаются: τ 0.5 / 1.5 / 2.5, cv 0.8 / 1.2 / 1.8.
   */
  const multi = (preempt: boolean): NetworkCfg => ({
    nodes: [
      {
        // λ = 1.0, доли равные ⇒ работа (0.5+1.5+2.5)/3 = 1.5 на 2 прибора: ρ = 0.75.
        // Выше (ρ = 0.9) низший класс почти голодает, и «он платит» тонет в шуме
        id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 }, route: 'S',
        classes: [
          { id: 'p1', share: 1, priority: 1, service: { kind: 'lognormal', mean: 0.5, cv: 0.8 } },
          { id: 'p2', share: 1, priority: 2, service: { kind: 'lognormal', mean: 1.5, cv: 1.2 } },
          { id: 'p3', share: 1, priority: 3, service: { kind: 'lognormal', mean: 2.5, cv: 1.8 } },
        ],
      },
      {
        id: 'S', kind: 'station', servers: 2, service: { kind: 'exponential', mean: 1 },
        out: [{ to: 'SINK', prob: 1 }],
        ...(preempt ? { preemption: 'resume' as const } : {}),
      },
      { id: 'SINK', kind: 'sink' },
    ],
  });

  const wq = (preempt: boolean): { w: number[]; pre: number } => {
    const acc = [0, 0, 0];
    let pre = 0;
    for (const seed of SEEDS) {
      const st = simulate(multi(preempt), { seed, warmup: 20_000, horizon: 200_000 }).stations[0]!;
      for (let k = 0; k < 3; k++) acc[k]! += st.byClass![k]!.Wq;
      pre += st.preemptions ?? 0;
    }
    return { w: acc.map((x) => x / SEEDS.length), pre: pre / SEEDS.length };
  };
  const mp = wq(true);
  const mc = wq(false);

  it(`Wq по классам при вытеснении: ${mp.w.map((x) => x.toFixed(3)).join(' / ')} (прерываний ${mp.pre.toFixed(0)})`, () => {
    expect(mp.pre).toBeGreaterThan(100);
    // порядок строгий и с ЗАЗОРОМ: если жертвой выбирать не самого неважного,
    // средний класс платит за низший и порядок ломается
    expect(mp.w[0]!).toBeLessThan(mp.w[1]! / 2);
    expect(mp.w[1]!).toBeLessThan(mp.w[2]! / 2);
  });

  it(`и вытеснение сдвигает ожидание СИЛЬНЕЕ, чем невытесняющая: Кобхэм ${mc.w.map((x) => x.toFixed(3)).join(' / ')}`, () => {
    // высший класс выигрывает, низший платит — на двух приборах тоже
    expect(mp.w[0]!).toBeLessThan(mc.w[0]!);
    expect(mp.w[2]!).toBeGreaterThan(mc.w[2]!);
  });
});

describe('Ф50-Б7 конфигурация падает ГРОМКО, а не работает молча', () => {
  it('вытеснение без классов — прерывать некого', () => {
    const net: NetworkCfg = {
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 2 }, route: 'S' },
        { id: 'S', kind: 'station', servers: 1, preemption: 'resume', service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
    };
    expect(() => simulate(net, { seed: 1, warmup: 0, horizon: 100 })).toThrow(/без классов/);
  });

  it('вытеснение на станции из пула — не поддержано', () => {
    const net: NetworkCfg = {
      nodes: [
        {
          id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 2 }, route: 'S',
          classes: [{ id: 'a', share: 1, priority: 1 }, { id: 'b', share: 1, priority: 2 }],
        },
        { id: 'S', kind: 'station', staffedBy: 'pool', servers: 1, preemption: 'resume', service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
      resources: [{ id: 'R', skills: { S: 1 } }],
    };
    expect(() => simulate(net, { seed: 1, warmup: 0, horizon: 100 })).toThrow(/пулом исполнителей/);
  });

  it('неизвестный вид вытеснения — не «примерно resume»', () => {
    const net = scene(false);
    // П2.4: 'repeat' стал известным видом (preemption-repeat.test.ts) — неизвестный теперь другой
    (net.nodes[1] as { preemption?: string }).preemption = 'restart';
    expect(() => simulate(net as NetworkCfg, { seed: 1, warmup: 0, horizon: 100 })).toThrow(/не поддержана/);
  });
});

describe('Ф50-Б7 сеть БЕЗ вытеснения идёт бит-в-бит как прежде', () => {
  /**
   * Отпечаток снят С ДВИЖКА ДО ЭТОГО БЛОКА (прямым сравнением с модулем,
   * восстановленным из HEAD) и здесь ЗАПИНАН. Любая правка, задевшая горячий
   * путь сетей без вытеснения, покрасит этот замок.
   */
  const RUN: RunCfg = { seed: 4242, warmup: 500, horizon: 20_000 };
  const fp = (r: unknown): string => createHash('sha256').update(JSON.stringify(r)).digest('hex');

  it('классы + приоритеты БЕЗ preemption — тот же sha256, что у движка до Б7', () => {
    expect(fp(simulate(scene(false), RUN)))
      .toBe('b4ce88c257febd1d46dc65b12622a9eae213abf3ed57b4cc182d2dc4fc3a8a42');
  });

  it('обычная сеть без единой фичи — тот же sha256', () => {
    const plain: NetworkCfg = {
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 / 0.8 }, route: 'A' },
        { id: 'A', kind: 'station', servers: 1, service: { kind: 'lognormal', mean: 0.9, cv: 1.3 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
    };
    expect(fp(simulate(plain, RUN)))
      .toBe('f7585222bd0aea6f7c3d8508f9fcb9647001aa114b9dadfb61b68462323e784a');
  });
});

/**
 * 🔴 АУДИТ 4 (ось «мутации», свежий агент): ВЫТЕСНЕНИЕ И ТЕРПЕНИЕ НЕ ВСТРЕЧАЛИСЬ
 * НИ В ОДНОМ ЗАМКЕ.
 *
 * `grep preemption` по тестам давал один файл, и слова `patience` в нём было
 * НОЛЬ. Из-за этого мутация «убрать `armPatience` у прерванной заявки» выживала
 * на ПОЛНОМ наборе — а она даёт ровно тот обман, который докстринг движка
 * обещает не допустить: заявку выкинули из обслуживания обратно в очередь, а
 * таймер ухода на неё больше не завели.
 *
 * Замер аудитора (λ=0.7, классы hi{τ=0.5,cv=2} / lo{τ=2,cv=0.3}, терпение
 * exp(8), окно 200 000): ушедших **13 685 против 11 782 у мутанта (−13.9%)**,
 * Lq 0.608 против 0.651 (+7.1%). То есть без замка система, где важные
 * постоянно прерывают неважных, показывала бы отвал ЛУЧШЕ, чем он есть.
 *
 * Заодно закрываются ещё два выживших мутанта на той же сцене: окно у счётчика
 * прерываний и согласие `delayContribution` со своей же второй копией.
 */
describe('Ф50-Б7 × Б1: вытеснение ВМЕСТЕ с терпением', () => {
  const scene = (preempt: boolean, patience: boolean): NetworkCfg => ({
    nodes: [
      {
        id: 'SRC',
        kind: 'source',
        interarrival: { kind: 'exponential', mean: 1 / 0.7 },
        route: 'A',
        ...(patience ? { patience: { kind: 'exponential' as const, mean: 8 } } : {}),
        classes: [
          { id: 'hi', share: 0.4, priority: 1, service: { kind: 'lognormal', mean: 0.5, cv: 2 } },
          { id: 'lo', share: 0.6, priority: 2, service: { kind: 'lognormal', mean: 2, cv: 0.3 } },
        ],
      },
      {
        id: 'A',
        kind: 'station',
        servers: 1,
        service: { kind: 'exponential', mean: 1 },
        ...(preempt ? { preemption: 'resume' as const } : {}),
        out: [{ to: 'SINK', prob: 1 }],
      },
      { id: 'SINK', kind: 'sink' },
    ],
  });
  const LONGRUN: RunCfg = { seed: 4242, warmup: 20_000, horizon: 220_000 };

  it('прерванная заявка СНОВА ждёт — и отвал ПЕРЕКЛАДЫВАЕТСЯ на низший класс', () => {
    const c = simulate(scene(true, true), LONGRUN);
    const без = simulate(scene(false, true), LONGRUN);
    const st = c.stations[0]!;
    expect(st.preemptions!, 'сцена вырождена, если никого не прерывали').toBeGreaterThan(1000);

    const доля = (r: ReturnType<typeof simulate>, id: string): number => {
      const x = r.stations[0]!.byClass!.find((k) => k.id === id)!;
      return (x.abandonedCls ?? 0) / ((x.abandonedCls ?? 0) + x.served);
    };

    /*
     * УРОК ЗАМЕРОМ (сид 4242, окно 220 000): вытеснение перекладывает не только
     * ожидание, но и ОТВАЛ.
     *   высший: ушли 10.5% -> 1.7%   (защищён)
     *   низший: ушли 22.7% -> 24.6%  (заплатил)
     * Общий отвал при этом ПАДАЕТ (25 015 -> 22 214), поэтому односторонний
     * замок «ушедших стало больше» был бы просто неверен — я на нём и споткнулся.
     *
     * Мутанта («не заводить таймер ухода прерванной заявке») убивает именно
     * нижняя строка: прерывают низший класс, и без таймера его отвал ПАДАЕТ
     * вместо роста. Аудит намерил у мутанта -13.9% ушедших.
     */
    expect(доля(c, 'hi')).toBeLessThan(доля(без, 'hi') / 3);

    /*
     * ⚠ ПОРОГ СТОИТ У ГРАНИЦЫ, а не «где-то рядом» — первая версия этого замка
     * требовала лишь «доля низшего выросла», и МУТАНТ ЕЁ ПЕРЕЖИЛ: он тоже даёт
     * рост, просто вдвое меньший. Замер (сид 4242, окно 220 000):
     *   честный движок: 24.56% против 22.70% без вытеснения → разрыв 1.86 п.п.
     *   мутант без таймера: 23.34% → разрыв 0.64 п.п.
     * Отсюда порог 1.2 п.п. — между ними, а не за компанию.
     */
    const разрыв = доля(c, 'lo') - доля(без, 'lo');
    expect(разрыв, 'прерванные обязаны уходить ЗАМЕТНО чаще').toBeGreaterThan(0.012);

    // и ожидание низшего тоже выросло — дисциплина действительно давит на него
    const lo = st.byClass!.find((k) => k.id === 'lo')!;
    const loБез = без.stations[0]!.byClass!.find((k) => k.id === 'lo')!;
    expect(lo.Wq).toBeGreaterThan(loБез.Wq);
  });

  it('`delayContribution` согласуется со СВОЕЙ ЖЕ второй копией (Σ Wq_k·served_k)', () => {
    const st = simulate(scene(true, true), LONGRUN).stations[0]!;
    const поКлассам = st.byClass!.reduce((a, c) => a + (Number.isFinite(c.Wq) ? c.Wq * c.served : 0), 0);
    expect(поКлассам).toBeGreaterThan(0);
    /*
     * Аудит показал мутацию, при которой эти две величины расходились на 7.6%
     * (655 969 против 709 913), а `Wq` станции при этом оставался ВЕРНЫМ — то
     * есть на экране врало бы только ранжирование узких мест, которым это поле
     * и служит (`RightPanel`, `TaskDock`, `capstone-clinic`).
     */
    expect(Math.abs(st.delayContribution - поКлассам) / поКлассам).toBeLessThan(0.02);
  });

  it('счётчик прерываний уважает ПРОГРЕВ, как и все соседние накопители', () => {
    const сПрогревом = simulate(scene(true, false), { seed: 4242, warmup: 20_000, horizon: 220_000 });
    const безПрогрева = simulate(scene(true, false), { seed: 4242, warmup: 0, horizon: 220_000 });
    const a = сПрогревом.stations[0]!.preemptions!;
    const b = безПрогрева.stations[0]!.preemptions!;
    expect(a).toBeGreaterThan(1000);
    // окно вдвое короче полного ⇒ прерываний ощутимо меньше; без гейта они бы совпали
    expect(a).toBeLessThan(b * 0.98);
  });
});
