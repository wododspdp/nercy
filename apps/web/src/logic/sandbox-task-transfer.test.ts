/**
 * ЗАМОК НА ЭКВИВАЛЕНТНОСТЬ ДВУХ ПУТЕЙ (аудит 15.09).
 *
 * Одну и ту же задачу в сеть движка превращают ДВА независимых пути:
 *   - `buildNetwork` (@ops/solver) — по нему считается СДАЧА;
 *   - `taskToSandboxNet` + `toNetworkCfg` — по нему игрок ВИДИТ и щупает задачу.
 *
 * Пока у них не было общей проверки, второй путь читал только `task.stations`:
 * дорога, расщепление, барьер и повторы исчезали, а рёбра в них молча
 * переклеивались в сток. Человек диагностировал одну систему, а сдавал другую,
 * и оба пути были покрыты своими зелёными тестами.
 *
 * Поэтому замок стоит НЕ на каждом пути по отдельности, а на их совпадении:
 * новый вид узла, добавленный в один путь и забытый в другом, роняет этот файл.
 */
import { describe, it, expect } from 'vitest';
import { replicate, acrossReps, type NetworkCfg, type NodeCfg } from '@ops/core';
import { CURATED, type Task, type Config } from '@ops/tasks';
import { buildNetwork } from '@ops/solver';
import { taskToSandboxNet, toNetworkCfg } from './sandbox.js';
import { summarize } from './summary.js';

const cfgOf = (t: Task): Config => ({
  servers: Object.fromEntries(t.stations.map((s) => [s.id, s.servers.min])),
  buffer: Object.fromEntries(t.stations.filter((s) => s.buffer).map((s) => [s.id, s.buffer!.min])),
});

/** Сколько узлов каждого вида в сети движка. */
function kindCount(cfg: NetworkCfg): Record<string, number> {
  const acc: Record<string, number> = {};
  for (const n of cfg.nodes) acc[n.kind] = (acc[n.kind] ?? 0) + 1;
  return acc;
}

/** Сколько рёбер несут политику повторов (имя DLQ у двух путей своё — считаем факт). */
function retryEdges(cfg: NetworkCfg): number {
  let n = 0;
  for (const node of cfg.nodes) {
    const out = (node as NodeCfg & { out?: { retry?: unknown }[] }).out ?? [];
    for (const e of out) if (e.retry !== undefined) n++;
  }
  return n;
}

const bothWays = (task: Task): { solver: NetworkCfg; screen: NetworkCfg } => {
  const config = cfgOf(task);
  return { solver: buildNetwork(task, config), screen: toNetworkCfg(taskToSandboxNet(task, config)) };
};

describe('задача → экран: экран показывает ТУ ЖЕ сеть, что зачтёт сдача', () => {
  /*
   * Виды узлов сравниваются поимённо, кроме `sink` и `dlq`: у задачи стоки
   * именованные (их может быть несколько), у конструктора сток один и мёртвая
   * очередь одна на сеть. Это осознанная разница представления — а вот
   * пропавшая дорога или барьер разницей представления не являются.
   */
  for (const task of CURATED) {
    it(`${task.id}: станции, дороги, расщепления и барьеры совпадают на обоих путях`, () => {
      const { solver, screen } = bothWays(task);
      for (const kind of ['station', 'transit', 'fork', 'join'] as const) {
        expect(kindCount(screen)[kind] ?? 0, `узлов вида ${kind}`).toBe(kindCount(solver)[kind] ?? 0);
      }
      // сток обязан быть у обоих (иначе заявкам некуда выходить)
      expect((kindCount(screen)['sink'] ?? 0) > 0).toBe(kindCount(solver)['sink']! > 0);
      // мёртвая очередь: есть/нет должно совпадать, число — нет (в конструкторе она одна)
      expect((kindCount(screen)['dlq'] ?? 0) > 0).toBe((kindCount(solver)['dlq'] ?? 0) > 0);
    });

    it(`${task.id}: повторы на рёбрах не теряются при переносе`, () => {
      const { solver, screen } = bothWays(task);
      expect(retryEdges(screen)).toBe(retryEdges(solver));
    });
  }
});

describe('поведенческий замок: дорога на экране реально задерживает', () => {
  /*
   * Структурного совпадения мало: узел мог доехать, но с нулевым временем.
   * Здесь смотрим НА ЧИСЛА — время цикла в сети экрана не может быть меньше
   * времени, которое заявка обязана провести в дороге. Именно этим ломалась
   * `t1-transit-leadtime`: без дороги lead выглядел коротким и «правильным».
   */
  const withTransit = CURATED.filter((t) => (t.transits?.length ?? 0) > 0);

  it('в банке есть задача с дорогой (иначе замок ничего не стережёт)', () => {
    expect(withTransit.length).toBeGreaterThan(0);
  });

  for (const task of withTransit) {
    it(`${task.id}: время цикла на экране покрывает плечо дороги`, () => {
      const net = taskToSandboxNet(task, cfgOf(task));
      const reps = replicate(toNetworkCfg(net), { seed: 7, R: 3, warmup: 500, horizon: 6_000 });
      const lead = acrossReps(reps, (r) => r.leadMean).mean;
      const roadTime = (task.transits ?? []).reduce((a, t) => Math.max(a, t.meanTime), 0);
      expect(lead).toBeGreaterThan(roadTime);
    });
  }
});

/**
 * ДИАГНОЗ ОСТАЁТСЯ ДОСТИЖИМЫМ (аудит 15.09).
 *
 * После провала задачи стор переходит в фазу `diagnosing`: «Прогон» и «Сдать»
 * заперты, пока игрок не назовёт узел и причину. Дорога теперь видна на схеме,
 * но выбрать её узлом диагноза нельзя — это `io`-узел, как расщепитель и барьер.
 * Значит истина движка (`summary.bottleneck`) обязана оставаться СТАНЦИЕЙ:
 * иначе от игрока требовали бы назвать узел, который он не может выбрать, и
 * задача запиралась бы насмерть.
 *
 * Проверка выглядит избыточной ровно до того дня, когда кто-нибудь включит
 * дороги в перебор горлышка «для полноты».
 */
describe('после провала игрок не заперт: горлышко — всегда станция', () => {
  for (const task of CURATED.filter((t) => (t.transits?.length ?? 0) > 0)) {
    it(`${task.id}: bottleneck назван и он не дорога`, () => {
      const config = cfgOf(task);
      const reps = replicate(buildNetwork(task, config), { seed: 11, R: 3, warmup: 500, horizon: 6_000 });
      const s = summarize(task, config, reps, 'visible');
      expect(s.bottleneck, 'горлышко названо').not.toBeNull();
      const transitIds = new Set((task.transits ?? []).map((t) => t.id));
      expect(transitIds.has(s.bottleneck!), `${s.bottleneck} — дорога`).toBe(false);
      expect(task.stations.some((st) => st.id === s.bottleneck)).toBe(true);
      // при этом вклад дороги ЧЕЛОВЕКУ показан отдельно — иначе он не поймёт,
      // почему «зелёные» станции дают долгий цикл
      expect(s.transits?.length ?? 0).toBeGreaterThan(0);
    });
  }
});

/**
 * ЗАМОК НА ЧИСЛА, А НЕ НА ПЕРЕПИСЬ УЗЛОВ (аудит 15.09, третий круг).
 *
 * Перепись узлов по видам совпадает у ЛЮБОЙ подмены ПАРАМЕТРА узла — виды-то
 * на месте. Замер независимого ревью: мутация `serviceCv: st.serviceCv` →
 * `serviceCv: 1` пережила ВЕСЬ набор (221 файл, 4544 теста, exit 0), а на
 * `t1-variability-manual` (единственная задача банка с cv = 2.0) развела пути
 * на 56 %: сдача давала p95 = 14.901, экран — 6.492. Игрок диагностировал
 * систему, укладывающуюся в SLO, и сдавал ту, которая его валит.
 *
 * Поэтому здесь сверяются ЧИСЛА прогона и сверяются ТОЧНО (`toBe`, а не
 * «близко»): при одном сиде две ОДИНАКОВЫЕ сети обязаны дать побитово
 * одинаковый ответ. Ослабление до «в пределах процента» вернуло бы ровно ту
 * дыру, через которую прошла подмена cv, — разница физики прячется в допуске.
 *
 * Точность держится потому, что в CURATED нет задач с зарезервированным id:
 * переименование узла сдвигает поток случайных чисел (см. describe
 * «ИЗВЕСТНОЕ ОГРАНИЧЕНИЕ» в `sandbox-task-transfer-synth.test.ts`). Если такая
 * задача появится в банке, замок покраснеет — и это правильный сигнал: его
 * надо будет расщепить на «эта задача — отдельно», а не смягчить для всех.
 */
const NUMBERS_OPTS = { seed: 4242, R: 3, warmup: 400, horizon: 5_000 } as const;

function numbersOf(cfg: NetworkCfg): { lead: number; p95: number; thr: number } {
  const reps = replicate(cfg, NUMBERS_OPTS);
  return {
    lead: acrossReps(reps, (r) => r.leadMean).mean,
    p95: acrossReps(reps, (r) => r.leadP95).mean,
    thr: acrossReps(reps, (r) => r.throughput).mean,
  };
}

describe('задача → экран: числа прогона совпадают ТОЧНО, а не «похожи»', () => {
  it('в банке есть задача с разбросом cv ≠ 1 — иначе замок слеп к подмене cv', () => {
    const odd = CURATED.filter((t) => t.stations.some((s) => s.serviceCv !== 1)).map((t) => t.id);
    expect(odd.length, `задачи с cv ≠ 1: ${odd.join(', ')}`).toBeGreaterThan(0);
  });

  for (const task of CURATED) {
    it(`${task.id}: время цикла, p95 и пропускная способность экрана равны сдаче`, () => {
      const { solver, screen } = bothWays(task);
      const a = numbersOf(solver);
      const b = numbersOf(screen);
      expect(b.lead, `время цикла: сдача ${a.lead} — экран ${b.lead}`).toBe(a.lead);
      expect(b.p95, `p95: сдача ${a.p95} — экран ${b.p95}`).toBe(a.p95);
      expect(b.thr, `пропускная способность: сдача ${a.thr} — экран ${b.thr}`).toBe(a.thr);
    });
  }
});

/**
 * ЗАМОК НА ДОСТИЖИМОСТЬ (аудит 15.09, третий круг).
 *
 * Обещание в шапке этого файла — «новый вид узла, забытый в одном из путей,
 * роняет этот файл» — было НЕВЕРНЫМ, и ревью это показало: реинъекция ИСХОДНОГО
 * дефекта (`knownIds` только по станциям, из-за чего рёбра в дорогу/расщепитель/
 * барьер молча переклеивались в сток) оставила файл ЗЕЛЁНЫМ — 33 из 33.
 *
 * Причина: перепись считает НАРИСОВАННЫЕ узлы. Дорога при этом дефекте в сети
 * есть, но в неё никто не ведёт — она стоит мёртвым островом, а заявка уходит
 * из системы на въезде. Перепись такого не видит; видит достижимость.
 */
function reachableKinds(cfg: NetworkCfg): Record<string, number> {
  const byId = new Map(cfg.nodes.map((n) => [n.id, n] as const));
  const start = cfg.nodes.find((n) => n.kind === 'source');
  const seen = new Set<string>(start === undefined ? [] : [start.id]);
  const stack: string[] = start === undefined ? [] : [start.id];
  while (stack.length > 0) {
    const node = byId.get(stack.pop()!);
    if (node === undefined) continue;
    const next: string[] = [];
    if (node.kind === 'source') next.push(node.route);
    else if (node.kind === 'fork') next.push(...node.branches);
    else if (node.kind === 'station' || node.kind === 'transit' || node.kind === 'join') {
      for (const e of node.out) {
        if (e.prob > 0) next.push(e.to); // ребро с нулевой вероятностью — не путь
        if (e.retry !== undefined) next.push(e.retry.dlq);
      }
    }
    for (const id of next) if (!seen.has(id)) { seen.add(id); stack.push(id); }
  }
  const acc: Record<string, number> = {};
  for (const id of seen) {
    const n = byId.get(id);
    if (n !== undefined) acc[n.kind] = (acc[n.kind] ?? 0) + 1;
  }
  return acc;
}

describe('задача → экран: узел не просто нарисован — до него ДОХОДИТ заявка', () => {
  for (const task of CURATED) {
    it(`${task.id}: достижимых из источника станций, дорог, расщеплений и барьеров столько же, сколько у сдачи`, () => {
      const { solver, screen } = bothWays(task);
      const a = reachableKinds(solver);
      const b = reachableKinds(screen);
      for (const kind of ['station', 'transit', 'fork', 'join'] as const) {
        expect(b[kind] ?? 0, `достижимых узлов вида ${kind}`).toBe(a[kind] ?? 0);
      }
    });
  }

  it('в банке есть задача, у которой достижимость строже переписи (дорога/барьер)', () => {
    const rich = CURATED.filter((t) => (t.transits?.length ?? 0) + (t.forks?.length ?? 0) + (t.joins?.length ?? 0) > 0);
    expect(rich.map((t) => t.id).length, `задачи с дорогой/расщеплением/барьером: ${rich.map((t) => t.id).join(', ')}`)
      .toBeGreaterThan(0);
  });
});
