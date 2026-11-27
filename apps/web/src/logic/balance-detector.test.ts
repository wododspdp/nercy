/**
 * Ф51-Б4, ВТОРОЙ КРУГ ПОЧИНКИ — замки на находки двух независимых аудитов.
 *
 * ЗАЧЕМ ОТДЕЛЬНЫЙ ФАЙЛ. Здесь заперты не «фичи», а КОНКРЕТНЫЕ дефекты, каждый из
 * которых прошёл мимо зелёного набора. У каждого замка ниже в комментарии стоит
 * ЧИСЛО «до/после» — иначе замок нечем отличить от украшения.
 *
 * 🔴 ГЛАВНОЕ ПРАВИЛО ФАЙЛА: замок обязан краснеть от мутации ИМЕННО СВОЕГО
 * конъюнкта. Мутация одной половины `A && B` даёт зелёный пруф при голой второй,
 * поэтому применимость `hasPool || hasMultitask` проверяется ТРЕМЯ сценами, а
 * слагаемые формулы размещения — по одному.
 *
 * ⚠ Часть замков сознательно портит ОБЪЕКТ `RunResult` — это проверка функции,
 * а не доказательство DoD. Доказательство DoD — только мутация ДВИЖКА; её числа
 * стоят в шапке `balance-wip.test.ts` и в сообщении коммита.
 */
import { describe, it, expect } from 'vitest';
import { simulate, type RunResult, type StationMetrics } from '@ops/core';
import { toNetworkCfg, type SandboxNet } from './sandbox.js';
import {
  WIP_PLACEMENT_TOL, LITTLE_TOL, RHO_UNRELIABLE, SATURATED_RHO,
  sceneOf, flowCheck, littleSystemCheck, littleStationChecks, wipPlacementCheck,
  balanceReport, balanceHeadline, coverageAndon, flowTerms,
} from './balance.js';

const WARMUP = 1_000;
const HORIZON = 8_000;

function reps(net: SandboxNet, r = 3, seed = 42): RunResult[] {
  const out: RunResult[] = [];
  for (let i = 0; i < r; i++) {
    out.push(simulate(toNetworkCfg(net), {
      seed, replication: i, warmup: WARMUP, horizon: HORIZON,
      telemetry: { bucket: (HORIZON - WARMUP) / 100 },
    }));
  }
  return out;
}

/* ───────────────────────────── сцены ───────────────────────────── */

const NET_CLEAN: SandboxNet = {
  source: { lambda: 0.8, cv: 1 },
  stations: [{ id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'SINK', prob: 1 }] }],
};
const NET_PATIENCE: SandboxNet = {
  source: { lambda: 0.95, cv: 1, patienceMean: 2 },
  stations: [{ id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'SINK', prob: 1 }] }],
};
/** ρ=1.15: содержательные законы НЕ работают ни один. */
const NET_OVERLOAD: SandboxNet = {
  source: { lambda: 1.15, cv: 1 },
  stations: [{ id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'SINK', prob: 1 }] }],
};
/** λ=1.0 — граница устойчивости: замеренная ρ̂ гуляет 0.9643…1.0000 по сидам. */
const NET_RHO1: SandboxNet = {
  source: { lambda: 1.0, cv: 1 },
  stations: [{ id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'SINK', prob: 1 }] }],
};
/** ВЕРЁВКА (CONWIP): заявки ждут ВНЕ системы, `entry` ставится при приходе. */
const NET_ROPE: SandboxNet = {
  source: { lambda: 0.9, cv: 1 },
  stations: [{ id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'SINK', prob: 1 }] }],
  rules: [{ id: 'rope', watch: { kind: 'wip' }, above: 5, below: 2 }],
};
/** тандем, где очередь второй станции ПУСТА ВСЕГДА: c=50 при τ=0.01. */
const NET_EMPTYQ: SandboxNet = {
  source: { lambda: 0.8, cv: 1 },
  stations: [
    { id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'S2', prob: 1 }] },
    { id: 'S2', serviceMean: 0.01, serviceCv: 0, servers: 50, out: [{ to: 'SINK', prob: 1 }] },
  ],
};
/** блокировка: буфера у S2 нет вовсе — S1 держит готовую заявку на выходе. */
const NET_BLOCK: SandboxNet = {
  source: { lambda: 0.7, cv: 1 },
  stations: [
    { id: 'S1', serviceMean: 0.5, serviceCv: 1, servers: 1, out: [{ to: 'S2', prob: 1 }] },
    { id: 'S2', serviceMean: 1.2, serviceCv: 1, servers: 1, inputCap: 0, out: [{ to: 'SINK', prob: 1 }] },
  ],
};
/** повтор с ДЛИННОЙ паузой: заявка «нигде» — ни в очереди, ни в работе. */
const NET_RETRY5: SandboxNet = {
  source: { lambda: 0.7, cv: 1 },
  stations: [
    { id: 'S1', serviceMean: 0.5, serviceCv: 1, servers: 1, out: [{ to: 'S2', prob: 1, retry: { maxAttempts: 3, backoff: { kind: 'const', delay: 5 } } }] },
    { id: 'S2', serviceMean: 1.0, serviceCv: 1, servers: 1, inputCap: 1, out: [{ to: 'SINK', prob: 1 }] },
  ],
};
/** расписание смен: приборов 3 полокна и 1 полокна при `servers: 1` в сети. */
const NET_SHIFTS: SandboxNet = {
  source: { lambda: 0.7, cv: 1 },
  stations: [{
    id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1,
    staffing: { steps: [{ until: 500, servers: 3 }, { until: 1_000, servers: 1 }], period: 1_000 },
    out: [{ to: 'SINK', prob: 1 }],
  }],
};
const NET_FORK: SandboxNet = {
  source: { lambda: 0.5, cv: 1, route: 'S1' },
  stations: [
    { id: 'S1', serviceMean: 0.6, serviceCv: 1, servers: 1, out: [{ to: 'F1', prob: 1 }] },
    { id: 'B1', serviceMean: 1.0, serviceCv: 1, servers: 1, out: [{ to: 'J1', prob: 1 }] },
    { id: 'B2', serviceMean: 0.4, serviceCv: 1, servers: 1, out: [{ to: 'J1', prob: 1 }] },
  ],
  forks: [{ id: 'F1', branches: ['B1', 'B2'] }],
  joins: [{ id: 'J1', out: [{ to: 'SINK', prob: 1 }] }],
};
const NET_POOL: SandboxNet = {
  source: { lambda: 0.6, cv: 1 },
  stations: [{ id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, staffedBy: 'pool', out: [{ to: 'SINK', prob: 1 }] }],
  resources: [{ id: 'Аня', skills: { S1: 1 } }],
};
const NET_MULTITASK: SandboxNet = {
  source: { lambda: 0.4, cv: 1 },
  stations: [{ id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, staffedBy: 'pool', out: [{ to: 'SINK', prob: 1 }] }],
  resources: [{ id: 'Аня', skills: { S1: 1 }, concurrency: 3 }],
};

function mkStation(p: Partial<StationMetrics> & { id: string }): StationMetrics {
  return {
    rho: 0.5, Lq: 1, Wq: 1, WqP50: 1, WqP95: 2, blockedShare: 0,
    delayContribution: 0, served: 100, ...p,
  };
}
function mkRun(p: Partial<RunResult> = {}): RunResult {
  const windowLen = p.windowLen ?? 1_000;
  return {
    throughput: 1, departures: 1_000, leadTimes: [], leadMean: 2, leadP50: 2, leadP95: 4,
    Lsystem: 2, stations: [mkStation({ id: 'S1' })], dropped: 0, arrivals: 1_000,
    dlq: [], dlqCount: 0,
    retry: { attempts: 0, succeeded: 0, successByAttempt: [], exhausted: 0, rejected: 0, backoffTime: 0 },
    windowLen, ...p,
  };
}
const SCENE_PLAIN = sceneOf(NET_CLEAN);

/* ══════════════ 1. КАЛИБРОВКА СОБСТВЕННОГО ПОРОГА ══════════════ */

describe('Ф51-Б4: у закона размещения WIP СВОЙ порог, а не одолженный у Литтла', () => {
  /**
   * 🔴 БЫЛО: сравнение с `LITTLE_TOL` (3%) — порогом СОСЕДНЕГО закона, чья
   * честная полоса 1.14…1.99%. Собственный шум размещения на два порядка меньше,
   * и в щель пролезала мутация движка «интеграл занятости завышен на 2.9%»:
   * витрина печатала ✅ 2.82%, а полный набор тестов краснел семью файлами.
   */
  it('КАЛИБРОВКА размещения WIP: 8 честных сцен НИЖЕ порога, ломающие — ВЫШЕ', () => {
    const честные: Array<[string, SandboxNet]> = [
      ['чистая', NET_CLEAN], ['терпение', NET_PATIENCE], ['перегруз', NET_OVERLOAD],
      ['ρ=1', NET_RHO1], ['верёвка', NET_ROPE], ['пустая очередь', NET_EMPTYQ],
      ['блокировка', NET_BLOCK], ['повтор с паузой 5', NET_RETRY5], ['смены', NET_SHIFTS],
    ];
    let worst = 0;
    for (const [имя, net] of честные) {
      for (const seed of [1, 42, 777]) {
        const c = wipPlacementCheck(reps(net, 3, seed), sceneOf(net));
        expect(c.status, `${имя}@${seed}`).toBe('ok');
        worst = Math.max(worst, c.gap);
      }
    }
    // ЗАМЕР: худшая честная невязка 0.0772% (сцена «повтор с паузой 5»)
    expect(worst).toBeLessThan(0.001);
    expect(worst).toBeLessThan(WIP_PLACEMENT_TOL / 5);

    // ЛОМАЮЩАЯ полоса: занижение интеграла занятости на 2.9% — самая слабая из
    // ошибок, которую закон обязан ловить. Прежний порог 3% её пропускал.
    const дрейф = reps(NET_PATIENCE).map((r) => ({ ...r, Lsystem: r.Lsystem * 1.029 }));
    const c = wipPlacementCheck(дрейф, sceneOf(NET_PATIENCE));
    expect(c.status).toBe('fail');
    expect(c.gap).toBeGreaterThan(WIP_PLACEMENT_TOL * 5);
    // и порог лежит МЕЖДУ полосами, а не касается их
    expect(worst).toBeLessThan(WIP_PLACEMENT_TOL);
    expect(WIP_PLACEMENT_TOL).toBeLessThan(c.gap);
  });

  it('порог НЕ одолжен: 2.9% дрейфа краснит размещение и НЕ краснит Литтла', () => {
    // ровно та мутация, что раньше проходила незамеченной: 2.82% < 3% = LITTLE_TOL
    const дрейф = reps(NET_PATIENCE).map((r) => ({ ...r, Lsystem: r.Lsystem * 1.029 }));
    const scene = sceneOf(NET_PATIENCE);
    expect(wipPlacementCheck(дрейф, scene).status).toBe('fail');
    // Литтл при потерях монотонен в неверную сторону — он это и не увидит
    expect(littleSystemCheck(дрейф, flowCheck(дрейф, scene), scene).status).not.toBe('fail');
    expect(2.82 / 100).toBeLessThan(LITTLE_TOL); // почему прежний порог молчал — числом
  });

  it('порог сам ЗАПЕРТ числом: его нельзя раздвинуть или схлопнуть незаметно', () => {
    expect(WIP_PLACEMENT_TOL).toBe(0.005);
    // раздвинуть до чужого: тогда дрейф 2.9% снова пройдёт
    const дрейф = wipPlacementCheck(
      reps(NET_PATIENCE).map((r) => ({ ...r, Lsystem: r.Lsystem * 1.029 })), sceneOf(NET_PATIENCE),
    );
    expect(дрейф.gap).toBeLessThan(LITTLE_TOL);
    expect(дрейф.gap).toBeGreaterThan(WIP_PLACEMENT_TOL);
    // схлопнуть до нуля: тогда честная сцена перестанет проходить
    const честно = wipPlacementCheck(reps(NET_RETRY5), sceneOf(NET_RETRY5));
    expect(честно.gap).toBeGreaterThan(0);
    expect(честно.gap).toBeLessThan(WIP_PLACEMENT_TOL);
  });
});

/* ══════════════ 2. СЛАГАЕМЫЕ ФОРМУЛЫ РАЗМЕЩЕНИЯ ══════════════ */

describe('Ф51-Б4: каждое слагаемое формулы размещения WIP заперто ОТДЕЛЬНО', () => {
  /**
   * Каждый замок ниже краснеет ровно от «убрать своё слагаемое» — сцена подобрана
   * так, чтобы БЕЗ него невязка вылетала за порог, а с ним лежала в шуме.
   */
  it('ЗАБЛОКИРОВАННЫЕ приборы входят в «в работе» (иначе 🔴 ~8%)', () => {
    const r = reps(NET_BLOCK);
    // сцена не вырождена: блокировка реально есть
    const blocked = Math.max(...r.map((x) => Math.max(...x.stations.map((s) => s.blockedShare))));
    expect(blocked).toBeGreaterThan(0.05);
    expect(wipPlacementCheck(r, sceneOf(NET_BLOCK)).status).toBe('ok');
    // мутация «blockedShare не считаем» — воспроизводим её данными
    const без = r.map((x) => ({ ...x, stations: x.stations.map((s) => ({ ...s, blockedShare: 0 })) }));
    const c = wipPlacementCheck(без, sceneOf(NET_BLOCK));
    expect(c.status).toBe('fail');
    expect(c.gap).toBeGreaterThan(0.05);
  });

  it('ПАУЗА ПОВТОРА входит в сумму (иначе 🔴 в десятки процентов)', () => {
    const r = reps(NET_RETRY5);
    const backoff = Math.max(...r.map((x) => x.retry.backoffTime / x.windowLen));
    expect(backoff).toBeGreaterThan(0.5); // заявки реально висят в паузе
    expect(wipPlacementCheck(r, sceneOf(NET_RETRY5)).status).toBe('ok');
    const без = r.map((x) => ({ ...x, retry: { ...x.retry, backoffTime: 0 } }));
    const c = wipPlacementCheck(без, sceneOf(NET_RETRY5));
    expect(c.status).toBe('fail');
    expect(c.gap).toBeGreaterThan(0.2);
    // и слагаемое НАЗВАНО в знаменателе, а не растворено в сумме
    expect(wipPlacementCheck(r, sceneOf(NET_RETRY5)).basis).toContain('пауза повтора');
  });

  it('serversMean ПОБЕЖДАЕТ штатное число приборов при сменах (иначе 🔴 ~6%)', () => {
    const r = reps(NET_SHIFTS);
    const sm = r[0]!.stations[0]!.serversMean;
    expect(sm).toBeDefined();
    expect(Math.abs(sm! - 1)).toBeGreaterThan(0.5); // смены реально меняют мощность
    expect(wipPlacementCheck(r, sceneOf(NET_SHIFTS)).status).toBe('ok');
    // мутация «игнорировать serversMean» → берётся servers: 1 из сети
    const без = r.map((x) => ({
      ...x,
      stations: x.stations.map((s) => { const { serversMean: _drop, ...rest } = s; return rest; }),
    }));
    const c = wipPlacementCheck(без, sceneOf(NET_SHIFTS));
    expect(c.status).toBe('fail');
    expect(c.gap).toBeGreaterThan(0.02);
  });

  it('берётся ХУДШАЯ реплика, а не первая: дефект во 2-й из 3 не прячется', () => {
    const r = reps(NET_CLEAN);
    const порча = r.map((x, i) => (i === 1 ? { ...x, Lsystem: x.Lsystem * 1_000 } : x));
    const c = wipPlacementCheck(порча, SCENE_PLAIN);
    expect(c.status).toBe('fail');
    expect(c.gap).toBeGreaterThan(0.9);
    // контракт знаменателя: названа ИМЕННО та реплика, чьи числа напечатаны
    expect(c.basis).toContain('(№2)');
    // а первая реплика по-прежнему честная — значит «по первой» дало бы ✅
    expect(wipPlacementCheck([r[0]!], SCENE_PLAIN).status).toBe('ok');
  });
});

/* ══════════════ 3. ГАРДЫ ПРИМЕНИМОСТИ — КАЖДЫЙ КОНЪЮНКТ ══════════════ */

describe('Ф51-Б4: гарды применимости размещения WIP заперты по одному', () => {
  it('СБОРКА → «неприменим», а НЕ зелёная галочка с «нет числа»', () => {
    const c = wipPlacementCheck(reps(NET_FORK), sceneOf(NET_FORK));
    expect(c.status).toBe('n/a');
    expect(Number.isNaN(c.gap)).toBe(true);
    expect(c.text).toContain('НЕПРИМЕНИМ');
    expect(c.text).toContain('сборка');
    // и шапка не считает это успехом
    const h = balanceHeadline([c]);
    expect(h).not.toContain('Сошлось');
  });

  it('КОНЪЮНКТ 1/3 пула: общий пул БЕЗ многозадачности → «неприменим»', () => {
    const s = sceneOf(NET_POOL);
    expect(s.hasPool).toBe(true);
    expect(s.hasMultitask).toBe(false);
    const c = wipPlacementCheck(reps(NET_POOL), s);
    expect(c.status).toBe('n/a');
    expect(c.text).toContain('НЕПРИМЕНИМ');
    expect(c.basis).toContain('общий пул');
  });

  it('КОНЪЮНКТ 2/3 пула: многозадачность → «неприменим» и причина ДРУГАЯ', () => {
    const s = sceneOf(NET_MULTITASK);
    expect(s.hasMultitask).toBe(true);
    const c = wipPlacementCheck(reps(NET_MULTITASK), s);
    expect(c.status).toBe('n/a');
    expect(c.basis).toContain('многозадачность');
  });

  it('КОНЪЮНКТ 3/3 пула: НИ пула, НИ многозадачности → закон считается', () => {
    const s = sceneOf(NET_CLEAN);
    expect(s.hasPool).toBe(false);
    expect(s.hasMultitask).toBe(false);
    const c = wipPlacementCheck(reps(NET_CLEAN), s);
    expect(c.status).toBe('ok');
    expect(Number.isFinite(c.gap)).toBe(true);
  });

  it('нет ρ / нет числа приборов / нет Lq — КАЖДОЕ по отдельности даёт отказ с ПРИЧИНОЙ', () => {
    const базовый = mkRun({ Lsystem: 1.5, stations: [mkStation({ id: 'S1', rho: 0.5, Lq: 1 })] });
    // (а) не определена загрузка
    const безРо = wipPlacementCheck(
      [{ ...базовый, stations: [mkStation({ id: 'S1', rho: NaN, Lq: 1 })] }], SCENE_PLAIN,
    );
    expect(безРо.status).toBe('n/a');
    expect(безРо.text).toContain('загрузка');
    // (б) станции нет в сети → число приборов неизвестно
    const безПриборов = wipPlacementCheck(
      [{ ...базовый, stations: [mkStation({ id: 'ЧУЖАЯ', rho: 0.5, Lq: 1 })] }], SCENE_PLAIN,
    );
    expect(безПриборов.status).toBe('n/a');
    expect(безПриборов.text).toContain('число приборов');
    // (в) не определена очередь
    const безОчереди = wipPlacementCheck(
      [{ ...базовый, stations: [mkStation({ id: 'S1', rho: 0.5, Lq: NaN })] }], SCENE_PLAIN,
    );
    expect(безОчереди.status).toBe('n/a');
    expect(безОчереди.text).toContain('очередь');
    // и НИ ОДИН из трёх не даёт зелёного: раньше испорченная реплика молча выпадала
    for (const c of [безРо, безПриборов, безОчереди]) {
      expect(c.status).not.toBe('ok');
      expect(c.basis).toContain('реплика 1 из 1');
      expect(c.basis.length).toBeGreaterThan(30);
    }
  });

  it('ничего не посчиталось → «нет данных», а НЕ «✅ невязка −100%»', () => {
    // L=0 и сумма 0: relGap(0,0)=NaN на каждой реплике, worstGap остаётся -1
    const пусто = mkRun({
      Lsystem: 0, stations: [mkStation({ id: 'S1', rho: 0, Lq: 0, blockedShare: 0 })],
    });
    const c = wipPlacementCheck([пусто], SCENE_PLAIN);
    expect(c.status).toBe('n/a');
    expect(Number.isNaN(c.gap)).toBe(true);
    expect(c.text).not.toContain('✅');
    // MED-6: знаменатель на этой ветке НЕ пустой хвост «слагаемые: »
    expect(c.basis).not.toMatch(/слагаемые: $/);
    expect(c.basis).toContain('ни на одной');
  });

  it('без прогона размещение WIP тоже зовёт нажать ▶ Прогон', () => {
    const rep = balanceReport(NET_CLEAN, []);
    expect(rep.wip.status).toBe('n/a');
    expect(rep.wip.text).toContain('▶ Прогон');
  });
});

/* ══════════════ 4. ШАПКА: СТРУКТУРА НЕ ГАСИТ ЗАКОНЫ ══════════════ */

describe('Ф51-Б4: структурная проверка НЕ гасит предупреждение шапки', () => {
  /**
   * 🔴 ЗАМЕР, ρ=1.15, seed 42. БЫЛО (до подключения размещения):
   * «⚠ Проверено: 0 из 4 — ни один закон не сработал в полной форме… Это НЕ
   * „всё хорошо“». СТАЛО (после подключения, до этой починки):
   * «Сошлось 1 из 5, с оговоркой 3, неприменимо 1» — на перегрузе панель
   * начинала со слова «Сошлось», потому что зелена была ОДНА структурная строка.
   */
  it('перегруз: ни один ЗАКОН не сработал → шапка предупреждает, хотя структура зелена', () => {
    const rep = balanceReport(NET_OVERLOAD, reps(NET_OVERLOAD));
    expect(rep.wip.status).toBe('ok'); // структура честно сходится
    expect(rep.all.filter((c) => c.role === 'закон' && c.status === 'ok')).toHaveLength(0);
    expect(rep.headline).toContain('Проверено: 0 из');
    expect(rep.headline).toContain('НЕ «всё хорошо»');
    expect(rep.headline).not.toMatch(/^Сошлось/);
    // и структурная строка не замолчала — про неё сказано отдельно
    expect(rep.headline).toContain('Бухгалтерия модели');
  });

  it('роль проставлена у КАЖДОЙ строки, и структурная ровно одна', () => {
    const rep = balanceReport(NET_CLEAN, reps(NET_CLEAN));
    for (const c of rep.all) expect(['закон', 'структура']).toContain(c.role);
    expect(rep.all.filter((c) => c.role === 'структура').map((c) => c.id)).toEqual(['wip-placement']);
  });

  it('на честной сцене шапка по-прежнему говорит «Сошлось»', () => {
    const rep = balanceReport(NET_CLEAN, reps(NET_CLEAN));
    expect(rep.headline).toMatch(/^Сошлось/);
  });

  it('🔴 при расхождении шапка красная независимо от ролей', () => {
    const порча = reps(NET_CLEAN).map((r) => ({ ...r, Lsystem: r.Lsystem * 1_000 }));
    expect(balanceReport(NET_CLEAN, порча).headline).toContain('ПРОТИВОРЕЧИТ СЕБЕ');
  });
});

/* ══════════════ 5. ВЕРЁВКА: L и W НА ОДНОМ ЗНАМЕНАТЕЛЕ ══════════════ */

describe('Ф51-Б4: верёвка — витрина больше не обвиняет исправный движок', () => {
  /**
   * 🔴 БЫЛО на ЧЕСТНОМ движке: «🔴 МОДЕЛЬ ПРОТИВОРЕЧИТ СЕБЕ… Литтл: L=3.122
   * против λ·W=10.415, невязка 70.03%. Объяснить нечем» — на 6 сидах из 6
   * (58.4/61.6/70.0/65.3/68.6/63.3%). Причина стояла СТРОКОЙ ВЫШЕ на том же
   * экране: «Снаружи, не войдя, ждут ещё 11 заявок (верёвка)».
   * СТАЛО: расширенная форма `L + ждут_снаружи = λ·W`, невязка 0.001…1.03%
   * на 18 прогонах (6 сидов × 3 реплики).
   */
  it('РЕАЛЬНАЯ верёвка (не синтетика): Литтл сходится на ВСЕХ сидах', () => {
    for (const seed of [1, 7, 42, 101, 777, 2024]) {
      const r = reps(NET_ROPE, 3, seed);
      // сцена не вырождена: верёвка реально срабатывала за окно
      const held = r.reduce((a, x) => a + flowTerms(x).held, 0);
      expect(held, `seed ${seed}`).toBeGreaterThan(1_000);
      const rep = balanceReport(NET_ROPE, r);
      expect(rep.little.status, `seed ${seed}`).toBe('ok');
      expect(rep.little.gap, `seed ${seed}`).toBeLessThan(LITTLE_TOL);
      expect(rep.headline, `seed ${seed}`).not.toContain('ПРОТИВОРЕЧИТ');
    }
  });

  it('прежняя, УЗКАЯ форма на той же сцене расходилась бы в разы — сцена не вырождена', () => {
    const r = reps(NET_ROPE, 3, 42);
    // то, что печаталось раньше: L БЕЗ ждущих снаружи против λ·W
    const узко = Math.max(...r.map((x) => {
      const lw = x.throughput * x.leadMean;
      return Math.abs(x.Lsystem - lw) / Math.max(x.Lsystem, lw);
    }));
    expect(узко).toBeGreaterThan(0.5); // замер: 70.03%
    // а расширенная форма — в шуме
    expect(balanceReport(NET_ROPE, r).little.gap).toBeLessThan(0.02);
  });

  it('слагаемое НАЗВАНО: и в вердикте, и в знаменателе', () => {
    const rep = balanceReport(NET_ROPE, reps(NET_ROPE, 3, 42));
    expect(rep.little.text).toContain('L+снаружи=');
    expect(rep.little.text).toContain('верёвка');
    expect(rep.little.basis).toContain('ждут СНАРУЖИ');
    expect(rep.little.basis).toContain('придержала');
  });

  it('признак верёвки читается ИЗ СЕТИ, а не из факта срабатывания', () => {
    expect(sceneOf(NET_ROPE).hasGate).toBe(true);
    expect(sceneOf(NET_CLEAN).hasGate).toBe(false);
  });

  it('верёвка объявлена, а замера удержания нет → «неприменим», а не 🔴 «объяснить нечем»', () => {
    // старая выгрузка: rules в сети есть, hold в результате отсутствует
    const r = [mkRun({ Lsystem: 3, throughput: 1, leadMean: 10, departures: 1_000 })];
    const c = littleSystemCheck(r, flowCheck(r, SCENE_PLAIN), sceneOf(NET_ROPE));
    expect(c.status).toBe('n/a');
    expect(c.text).toContain('НЕПРИМЕНИМ');
    expect(c.text).toContain('верёвка');
    // а без признака верёвки та же пара чисел — честное расхождение
    const без = littleSystemCheck(r, flowCheck(r, SCENE_PLAIN), SCENE_PLAIN);
    expect(без.status).toBe('fail');
  });

  it('MED-7: строка размещения WIP объясняет, почему ждущих снаружи она НЕ считает', () => {
    const rep = balanceReport(NET_ROPE, reps(NET_ROPE, 3, 42));
    expect(rep.wip.status).toBe('ok');
    expect(rep.wip.text).toContain('Ждущие СНАРУЖИ');
    expect(rep.wip.text).toContain('знаменатель у этой строки');
    // на сцене без верёвки этой оговорки нет — она не декорация
    expect(balanceReport(NET_CLEAN, reps(NET_CLEAN)).wip.text).not.toContain('Ждущие СНАРУЖИ');
  });
});

/* ══════════════ 6. СТАНЦИЯ БЕЗ ОЧЕРЕДИ: ГАЛОЧКА НА НЕПОСЧИТАННОМ ══════════════ */

describe('Ф51-Б4: станционный Литтл не ставит ✅ на законе, который не считался', () => {
  /**
   * 🔴 БЫЛО: «✅ сходится: Lq=— против λ·Wq=—, невязка -100.00% ≤ 3.00%»,
   * знаменатель рядом — «по 16791 заявкам». Гарда «нет данных» (он есть в
   * `littleSystemCheck`) здесь не было, `wGap` оставался инициализирующим −1 и
   * проходил порог.
   */
  it('очередь пуста всегда → «нет данных», а не ✅ с невязкой −100%', () => {
    const r = reps(NET_EMPTYQ);
    const cs = littleStationChecks(r, flowCheck(r, sceneOf(NET_EMPTYQ)));
    const s2 = cs.find((c) => c.id === 'little-station-S2')!;
    // сцена не вырождена: станция реально обслуживает тысячи заявок
    const served = r.reduce((a, x) => a + x.stations.find((s) => s.id === 'S2')!.served, 0);
    expect(served).toBeGreaterThan(10_000);
    expect(s2.status).toBe('n/a');
    expect(Number.isNaN(s2.gap)).toBe(true);
    expect(s2.text).not.toContain('✅');
    expect(s2.text).toContain('НЕ «сошлось»');
    // соседняя станция при этом считается честно — гард не выключил закон целиком
    expect(cs.find((c) => c.id === 'little-station-S1')!.status).toBe('ok');
  });

  it('отрицательная невязка не имеет права проходить порог НИ НА ОДНОЙ строке', () => {
    const rep = balanceReport(NET_EMPTYQ, reps(NET_EMPTYQ));
    for (const c of rep.all) {
      if (c.status === 'ok') expect(c.gap).toBeGreaterThanOrEqual(0);
    }
  });

  it('λ станции берётся из ОКНА СВОЕЙ реплики, а не из первой', () => {
    // две реплики с РАЗНЫМИ окнами: по reps[0].windowLen вторая дала бы λ вдвое меньше
    const a = mkRun({ windowLen: 1_000, stations: [mkStation({ id: 'S1', rho: 0.5, Lq: 1, Wq: 10, served: 100 })] });
    const b = mkRun({ windowLen: 2_000, stations: [mkStation({ id: 'S1', rho: 0.5, Lq: 1, Wq: 10, served: 200 })] });
    // у обеих λ=0.1 и Lq=λ·Wq=1 → закон сходится ТОЧНО
    const c = littleStationChecks([a, b], flowCheck([a], SCENE_PLAIN))[0]!;
    expect(c.status).toBe('ok');
    expect(c.gap).toBeLessThan(1e-9);
    // а если бы окно брали у первой реплики, у второй вышло бы λ=0.2 и невязка 50%
    expect(Math.abs(1 - (200 / 1_000) * 10) / Math.max(1, (200 / 1_000) * 10)).toBeCloseTo(0.5, 6);
  });
});

/* ══════════════ 7. ЯРЛЫК ЧИСЛА И ЗНАМЕНАТЕЛЬ ХУДШЕЙ РЕПЛИКИ ══════════════ */

describe('Ф51-Б4: «невязка» и «запас» — разные ярлыки, знаменатель от той же реплики', () => {
  it('при потерях число называется ЗАПАСОМ, а не невязкой', () => {
    const r = reps(NET_PATIENCE);
    const c = littleSystemCheck(r, flowCheck(r, sceneOf(NET_PATIENCE)), sceneOf(NET_PATIENCE));
    expect(c.gapKind).toBe('запас');
    expect(c.gap).toBeGreaterThan(0.1);
    // на честной сцене — обычная невязка с порогом
    const clean = balanceReport(NET_CLEAN, reps(NET_CLEAN)).little;
    expect(clean.gapKind).toBe('невязка');
    expect(Number.isFinite(clean.threshold)).toBe(true);
  });

  it('односторонняя форма ПРЯМО говорит, что в эту сторону она не детектор', () => {
    const r = reps(NET_PATIENCE);
    const c = littleSystemCheck(r, flowCheck(r, sceneOf(NET_PATIENCE)), sceneOf(NET_PATIENCE));
    expect(c.text).toContain('НЕ ДЕТЕКТОР');
    expect(c.text).toContain('монотонно');
    expect(c.text).toContain('Баланс WIP');
    // и это НЕ пустое обещание: раздутое в 1000 раз L оставляет её 🟡, а wip краснеет
    const порча = r.map((x) => ({ ...x, Lsystem: x.Lsystem * 1_000 }));
    const scene = sceneOf(NET_PATIENCE);
    expect(littleSystemCheck(порча, flowCheck(порча, scene), scene).status).toBe('warn');
    expect(wipPlacementCheck(порча, scene).status).toBe('fail');
  });

  it('знаменатель называет ТУ ЖЕ реплику, чьи числа напечатаны рядом', () => {
    const r = reps(NET_CLEAN);
    const порча = r.map((x, i) => (i === 2 ? { ...x, Lsystem: x.Lsystem * 1.5 } : x));
    const c = littleSystemCheck(порча, flowCheck(порча, SCENE_PLAIN), SCENE_PLAIN);
    expect(c.basis).toContain('(№3)');
    expect(c.basis).toContain('ЭТОЙ реплики');
    // и число departures в знаменателе — одной реплики, а не суммы трёх
    const сумма = r.reduce((a, x) => a + x.departures, 0);
    expect(c.basis).not.toContain(String(сумма));
    expect(c.basis).toContain(String(r[2]!.departures));
  });
});

/* ══════════════ 8. АНДОН ПОКРЫТИЯ ══════════════ */

describe('Ф51-Б4: чего витрина НЕ проверяет — сказано вслух', () => {
  it('вытеснение названо непокрытым, пока ручки нет в конструкторе', () => {
    const a = coverageAndon(NET_CLEAN);
    expect(a.length).toBeGreaterThan(0);
    expect(a.join(' ')).toContain('Вытеснение');
    expect(a.join(' ')).toContain('не покрыто');
  });

  it('появится ручка `preemption` — андон станет КРАСНЫМ сам', () => {
    const сВытеснением = {
      ...NET_CLEAN,
      stations: [{ ...NET_CLEAN.stations[0]!, preemption: 'resume' } as never],
    } as SandboxNet;
    const a = coverageAndon(сВытеснением).join(' ');
    expect(a).toContain('🔴');
    expect(a).toContain('НЕ ПОКРЫТО');
    expect(a).toContain('S1');
  });

  it('андон доезжает до отчёта', () => {
    expect(balanceReport(NET_CLEAN, reps(NET_CLEAN)).andon.length).toBeGreaterThan(0);
  });
});

/* ══════════════ 9. ПОЛОСА ρ ══════════════ */

describe('Ф51-Б4: полоса неопределённости ρ откалибрована ЗАМЕРОМ', () => {
  /**
   * 🔴 Прежняя подпись порога («на дренированных сценах максимум 0.978, порог
   * 0.995 не касается ни одной») собрана БЕЗ сцены ρ=1 и опровергнута замером.
   */
  it('КАЛИБРОВКА ρ: честные сцены ниже 0.95, сцена λ=1.0 — вся выше', () => {
    const честные: SandboxNet[] = [NET_CLEAN, NET_PATIENCE, NET_ROPE, NET_BLOCK, NET_RETRY5, NET_SHIFTS];
    let maxЧестных = 0;
    for (const net of честные) {
      for (const seed of [1, 42, 777]) {
        for (const r of reps(net, 3, seed)) {
          for (const s of r.stations) if (Number.isFinite(s.rho)) maxЧестных = Math.max(maxЧестных, s.rho);
        }
      }
    }
    let minКритической = 1;
    for (const seed of [1, 7, 42, 101, 777, 2024]) {
      for (const r of reps(NET_RHO1, 3, seed)) {
        for (const s of r.stations) minКритической = Math.min(minКритической, s.rho);
      }
    }
    // ЗАМЕР: честные ≤ 0.9108, λ=1.0 ≥ 0.9643 — порог 0.95 лежит в зазоре
    expect(maxЧестных).toBeLessThan(RHO_UNRELIABLE);
    expect(minКритической).toBeGreaterThan(RHO_UNRELIABLE);
    // и прежний единственный порог этот зазор НЕ разделял
    expect(minКритической).toBeLessThan(SATURATED_RHO);
  });

  it('на λ=1.0 вердикт станции ОДИН И ТОТ ЖЕ на всех сидах (раньше скакал)', () => {
    for (const seed of [1, 7, 42, 101, 777, 2024]) {
      const r = reps(NET_RHO1, 3, seed);
      const c = littleStationChecks(r, flowCheck(r, sceneOf(NET_RHO1)))[0]!;
      expect(c.status, `seed ${seed}`).toBe('warn');
      expect(c.status, `seed ${seed}`).not.toBe('ok');
    }
  });

  it('на честной ρ=0.8 полоса не срабатывает — гард не съел здоровую сцену', () => {
    const r = reps(NET_CLEAN);
    expect(littleStationChecks(r, flowCheck(r, SCENE_PLAIN))[0]!.status).toBe('ok');
  });
});
