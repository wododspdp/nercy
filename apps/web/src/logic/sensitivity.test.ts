/**
 * Ф51-Б3 — замки на «откуда неопределённость».
 *
 * Главная болезнь проекта — ВЫРОЖДЕННАЯ СЦЕНА: утверждение выполняется
 * случайно. Для торнадо это особенно опасно — на сети, где все станции
 * одинаковы, «торнадо работает» неотличимо от «торнадо вернуло первый узел».
 * Поэтому основная сцена (`divergentScene`) построена так, что три вопроса
 * дают ТРИ РАЗНЫХ узла, и это проверяется числами, а не на глаз.
 */
import { describe, it, expect } from 'vitest';
import { replicate, type RunResult } from '@ops/core';
import { toNetworkCfg, SANDBOX_SINK, SANDBOX_SRC, defaultSandboxNet, type SandboxNet } from './sandbox.js';
import {
  listSensitivityParams, shiftParam, isIntegerParam,
  planTornado, runTornado, tornadoTop, pairedElasticity, crnGainOf,
  decomposeVariance, VARIANCE_RESIDUAL_ID,
  splitUncertainty, uncertaintyVerdict, divergenceVerdict, tornadoCaption, tornadoRowText,
  omissionNote, overHundredNote,
  paramRelSe,
  divergentScene, DIVERGENT_CFG, DIVERGENT_SEEDS,
  TORNADO_EVENT_BUDGET, TORNADO_MAX_PARAMS, TORNADO_DEFAULT_SHIFT, MIN_ARM_FRACTION,
  UNCERTAINTY_DOMINANCE, UNCERTAINTY_NEGLIGIBLE,
  type SensRunCfg,
} from './sensitivity.js';

const leadsOf = (net: SandboxNet, cfg: SensRunCfg, seed = cfg.seed): number[] =>
  replicate(toNetworkCfg(net), { seed, R: cfg.R, warmup: cfg.warmup, horizon: cfg.horizon }).map((r) => r.leadMean);

/* ═══════════ 1. рычаги: заблокированные ВИДНЫ, а не выброшены ═══════════ */

describe('Ф51-Б3 рычаги сети', () => {
  it('перечисляет рычаги источника и каждой станции', () => {
    const net = divergentScene();
    const ids = listSensitivityParams(net).map((p) => p.id);
    expect(ids).toContain(`${SANDBOX_SRC}.lambda`);
    expect(ids).toContain(`${SANDBOX_SRC}.cv`);
    for (const st of ['SLOW', 'FRAGILE', 'RARE']) {
      expect(ids).toContain(`${st}.tau`);
      expect(ids).toContain(`${st}.cv`);
      expect(ids).toContain(`${st}.servers`);
      expect(ids).toContain(`${st}.buffer`);
    }
    // развилка есть только там, где рёбер ≥ 2
    expect(ids).toContain('FRAGILE>RARE.route');
    expect(ids).toContain(`FRAGILE>${SANDBOX_SINK}.route`);
    expect(ids.some((i) => i.startsWith('SLOW>'))).toBe(false);
  });

  it('«нет ответа» названо ПРИЧИНОЙ, а не молчаливым пропуском', () => {
    const net = divergentScene();
    const buf = listSensitivityParams(net).find((p) => p.id === 'SLOW.buffer')!;
    expect(buf.value).toBe(Number.POSITIVE_INFINITY);
    expect(buf.blocked).toContain('буфер ∞');

    const det: SandboxNet = {
      source: { lambda: 1, cv: 0 },
      stations: [{ id: 'A', serviceMean: 0.5, serviceCv: 0, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
    };
    const ps = listSensitivityParams(det);
    expect(ps.find((p) => p.id === `${SANDBOX_SRC}.cv`)!.blocked).toContain('cv = 0');
    expect(ps.find((p) => p.id === 'A.cv')!.blocked).toContain('cv = 0');
    // а вот τ и λ у этой же сети — подвижны: блокируется ИМЕННО нулевой параметр
    expect(ps.find((p) => p.id === 'A.tau')!.blocked).toBeUndefined();
    expect(ps.find((p) => p.id === `${SANDBOX_SRC}.lambda`)!.blocked).toBeUndefined();
  });

  it('профиль λ(t) блокирует и λ, и cv источника — с разными причинами', () => {
    const net: SandboxNet = {
      source: { lambda: 1, cv: 1, profile: { kind: 'piecewise', steps: [{ until: 100, rate: 1 }], after: 'repeat' } },
      stations: [{ id: 'A', serviceMean: 0.5, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
    };
    const ps = listSensitivityParams(net);
    expect(ps.find((p) => p.id === `${SANDBOX_SRC}.lambda`)!.blocked).toContain('профилем');
    expect(ps.find((p) => p.id === `${SANDBOX_SRC}.cv`)!.blocked).toContain('не действует');
  });

  it('станция на пуле: собственных приборов нет — рычаг заблокирован', () => {
    const net: SandboxNet = {
      source: { lambda: 0.5, cv: 1 },
      stations: [{ id: 'A', serviceMean: 1, serviceCv: 1, servers: 1, staffedBy: 'pool', out: [{ to: SANDBOX_SINK, prob: 1 }] }],
      resources: [{ id: 'P1', skills: { A: 1 } }],
    };
    expect(listSensitivityParams(net).find((p) => p.id === 'A.servers')!.blocked).toContain('пула');
  });

  it('целочисленные рычаги названы', () => {
    expect(isIntegerParam('servers')).toBe(true);
    expect(isIntegerParam('buffer')).toBe(true);
    expect(isIntegerParam('tau')).toBe(false);
  });
});

/* ═══════════ 2. сдвиг параметра ═══════════ */

describe('Ф51-Б3 сдвиг параметра', () => {
  it('непрерывный рычаг двигается РОВНО на запрошенный процент', () => {
    const net = divergentScene();
    const up = shiftParam(net, 'SLOW.tau', +0.1);
    expect(up.ok).toBe(true);
    if (!up.ok) return;
    expect(up.actualRel).toBeCloseTo(0.1, 12);
    expect(up.rounded).toBe(false);
    expect(up.net.stations.find((s) => s.id === 'SLOW')!.serviceMean).toBeCloseTo(0.858, 12);
    // соседи НЕ тронуты: иначе отклик был бы смесью двух сдвигов
    expect(up.net.stations.find((s) => s.id === 'FRAGILE')!.serviceMean).toBe(9.36);
    expect(up.net.source.lambda).toBe(1);
  });

  it('целочисленный рычаг: фактический сдвиг НЕ равен номинальному и помечен', () => {
    const net = divergentScene();
    const up = shiftParam(net, 'FRAGILE.servers', +0.1);
    const dn = shiftParam(net, 'FRAGILE.servers', -0.1);
    expect(up.ok && dn.ok).toBe(true);
    if (!up.ok || !dn.ok) return;
    // 12 приборов, ±10 % → 13 и 11, то есть ±1/12 = ±8.33 %, а не ±10 %
    expect(up.net.stations.find((s) => s.id === 'FRAGILE')!.servers).toBe(13);
    expect(dn.net.stations.find((s) => s.id === 'FRAGILE')!.servers).toBe(11);
    expect(up.actualRel).toBeCloseTo(1 / 12, 12);
    expect(dn.actualRel).toBeCloseTo(-1 / 12, 12);
    expect(up.rounded).toBe(true);
    expect(dn.rounded).toBe(true);
  });

  it('округление до нуля не проглатывается: 1 прибор идёт в 2, а вниз — отказ', () => {
    const net = divergentScene();
    const up = shiftParam(net, 'SLOW.servers', +0.1);
    expect(up.ok).toBe(true);
    if (up.ok) {
      expect(up.net.stations.find((s) => s.id === 'SLOW')!.servers).toBe(2);
      expect(up.actualRel).toBeCloseTo(1, 12);
    }
    const dn = shiftParam(net, 'SLOW.servers', -0.1);
    expect(dn.ok).toBe(false);
    if (!dn.ok) expect(dn.reason).toContain('вниз двигать некуда');
  });

  it('доля живёт в симплексе: сумма рёбер остаётся 1, остальные ужимаются ПРОПОРЦИОНАЛЬНО', () => {
    const net: SandboxNet = {
      source: { lambda: 1, cv: 1 },
      stations: [
        { id: 'A', serviceMean: 0.5, serviceCv: 1, servers: 1, out: [{ to: 'B', prob: 0.2 }, { to: 'C', prob: 0.3 }, { to: SANDBOX_SINK, prob: 0.5 }] },
        { id: 'B', serviceMean: 0.5, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] },
        { id: 'C', serviceMean: 0.5, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] },
      ],
    };
    const r = shiftParam(net, 'A>B.route', +0.5);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const out = r.net.stations.find((s) => s.id === 'A')!.out;
    const p = (to: string): number => out.find((e) => e.to === to)!.prob;
    expect(p('B')).toBeCloseTo(0.3, 12);
    expect(out.reduce((a, e) => a + e.prob, 0)).toBeCloseTo(1, 12);
    // C и SINK ужаты в одинаковое число раз (0.7/0.8), их отношение не изменилось
    expect(p('C') / p(SANDBOX_SINK)).toBeCloseTo(0.3 / 0.5, 12);
    expect(p('C')).toBeCloseTo(0.3 * 0.7 / 0.8, 12);
    expect(r.actualRel).toBeCloseTo(0.5, 12);
  });

  it('доля у потолка: сдвиг обрезается и это ВИДНО в actualRel', () => {
    const net = divergentScene();
    const r = shiftParam(net, `FRAGILE>${SANDBOX_SINK}.route`, +0.1);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    // 0.995 · 1.1 = 1.0945 > 1 → упирается в 1−1e-6, фактический сдвиг ≈ +0.5 %
    expect(r.actualRel).toBeGreaterThan(0);
    expect(r.actualRel).toBeLessThan(MIN_ARM_FRACTION * 0.1);
    expect(r.rounded).toBe(true);
  });

  it('бесконечный буфер и нулевой параметр двигать отказывается с ПРИЧИНОЙ', () => {
    const net = divergentScene();
    const b = shiftParam(net, 'SLOW.buffer', +0.1);
    expect(b.ok).toBe(false);
    if (!b.ok) expect(b.reason).toContain('буфер ∞');
    const nope = shiftParam(net, 'НЕТ_ТАКОГО', +0.1);
    expect(nope.ok).toBe(false);
    if (!nope.ok) expect(nope.reason).toContain('не найден');
    const zero = shiftParam(net, 'SLOW.tau', 0);
    expect(zero.ok).toBe(false);
  });
});

/* ═══════════ 3. сопоставимость рычагов разной размерности ═══════════ */

describe('Ф51-Б3 эластичность БЕЗРАЗМЕРНА', () => {
  /**
   * Сильнейший замок на сопоставимость: если растянуть ЕДИНИЦУ ВРЕМЕНИ всей
   * сети вдвое (τ×2, λ/2, окно×2), метрика удваивается, а ВСЕ эластичности
   * обязаны остаться теми же ДО ПОСЛЕДНЕГО ЗНАКА. Числа с разной размерностью
   * (1/время, время, безразмерный cv, штуки приборов) складываются в один
   * рейтинг только при этом свойстве.
   *
   * ЗАМЕР: расхождение эластичностей 0 (побитово), метрика ×2.000000.
   */
  it('растяжение единицы времени ×2 не меняет НИ ОДНУ эластичность', () => {
    const base = divergentScene();
    const k = 2;
    const scaled: SandboxNet = {
      source: { ...base.source, lambda: base.source.lambda / k },
      stations: base.stations.map((s) => ({ ...s, serviceMean: s.serviceMean * k, out: s.out.map((e) => ({ ...e })) })),
    };
    const cfgA: SensRunCfg = { ...DIVERGENT_CFG, R: 5 };
    const cfgB: SensRunCfg = { ...cfgA, warmup: cfgA.warmup * k, horizon: cfgA.horizon * k };
    const a = runTornado(base, cfgA);
    const b = runTornado(scaled, cfgB);

    expect(a.refusal).toBeUndefined();
    expect(b.baseMean / a.baseMean).toBeCloseTo(k, 9);
    expect(a.entries.length).toBeGreaterThanOrEqual(13);
    for (const e of a.entries) {
      const m = b.entries.find((x) => x.param.id === e.param.id);
      expect(m, e.param.id).toBeDefined();
      expect(m!.elasticity, e.param.id).toBeCloseTo(e.elasticity, 9);
    }
    // и сцена не вырождена: рычаги отличаются друг от друга на порядки
    const mags = a.entries.map((e) => Math.abs(e.elasticity)).filter((x) => Number.isFinite(x));
    expect(Math.max(...mags) / Math.min(...mags)).toBeGreaterThan(100);
  }, 300_000);

  it('один и тот же ОТНОСИТЕЛЬНЫЙ сдвиг у всех непрерывных рычагов', () => {
    const rep = runTornado(divergentScene(), { ...DIVERGENT_CFG, R: 2 });
    const cont = rep.entries.filter((e) => !isIntegerParam(e.param.kind) && e.param.kind !== 'route');
    expect(cont.length).toBeGreaterThanOrEqual(6);
    for (const e of cont) {
      expect(e.relUp, e.param.id).toBeCloseTo(TORNADO_DEFAULT_SHIFT, 12);
      expect(e.relDown, e.param.id).toBeCloseTo(-TORNADO_DEFAULT_SHIFT, 12);
      expect(e.rounded).toBe(false);
    }
    // а у целочисленных сдвиг ДРУГОЙ и это помечено
    const srv = rep.entries.find((e) => e.param.id === 'FRAGILE.servers')!;
    expect(srv.rounded).toBe(true);
    expect(Math.abs(srv.relUp)).toBeCloseTo(1 / 12, 12);
  }, 300_000);
});

/* ═══════════ 4. CRN ═══════════ */

describe('Ф51-Б3 общие случайные числа', () => {
  it('сдвиг τ станции НЕ трогает поток прибытий (сид тот же)', () => {
    const net = divergentScene();
    const cfg: SensRunCfg = { ...DIVERGENT_CFG, R: 3 };
    const up = shiftParam(net, 'FRAGILE.tau', +0.1);
    expect(up.ok).toBe(true);
    if (!up.ok) return;
    const a = replicate(toNetworkCfg(net), { seed: cfg.seed, R: cfg.R, warmup: cfg.warmup, horizon: cfg.horizon });
    const b = replicate(toNetworkCfg(up.net), { seed: cfg.seed, R: cfg.R, warmup: cfg.warmup, horizon: cfg.horizon });
    expect(b.map((r) => r.arrivals)).toEqual(a.map((r) => r.arrivals));
    // но САМА метрика при этом изменилась — иначе замок ничего не проверял бы
    expect(b[0]!.leadMean).not.toBe(a[0]!.leadMean);
  }, 300_000);

  /**
   * ЗАМЕР (divergentScene, R=10, seed=42, рычаг FRAGILE.tau): SE эластичности
   * на общих сидах 0.0644 против 0.1686 на независимых — CRN точнее в 2.62 раза.
   * Порог 1.8 взят с запасом ниже замера: одна реализация независимой схемы сама
   * шумная, и замок не должен падать от её везения.
   */
  it('парная схема на общих сидах точнее независимой — в 2.62 раза (порог 1.8)', () => {
    const net = divergentScene();
    const cfg: SensRunCfg = { ...DIVERGENT_CFG, R: 10 };
    const up = shiftParam(net, 'FRAGILE.tau', +0.1);
    const dn = shiftParam(net, 'FRAGILE.tau', -0.1);
    expect(up.ok && dn.ok).toBe(true);
    if (!up.ok || !dn.ok) return;
    const base = leadsOf(net, cfg);
    const mean = base.reduce((a, b) => a + b, 0) / base.length;
    const crn = pairedElasticity(leadsOf(up.net, cfg), leadsOf(dn.net, cfg), mean, 0.2);
    const ind = pairedElasticity(leadsOf(up.net, cfg, cfg.seed), leadsOf(dn.net, cfg, cfg.seed + 500_003), mean, 0.2);
    expect(crn.elasticitySe).toBeGreaterThan(0);
    expect(ind.elasticitySe / crn.elasticitySe).toBeGreaterThan(1.8);
    // и обе схемы всё же меряют ОДНО И ТО ЖЕ — расхождение внутри интервала
    expect(Math.abs(crn.elasticity - ind.elasticity)).toBeLessThan(3 * ind.elasticitySe);

    /*
     * И ТА ЖЕ ВЕЛИЧИНА — ВНУТРИВЫБОРОЧНОЙ ОЦЕНКОЙ, БЕЗ ВТОРОГО НАБОРА ПРОГОНОВ.
     * Именно на ней стоит `crnGain` в отчёте: платить ещё R·2P симуляциями за
     * подпись нельзя (это выход за событийный бюджет).
     * ЗАМЕР: внутривыборочная ×2.91 против ×2.62 перепрогоном (расхождение 11 %).
     */
    expect(crn.crnGain).toBeGreaterThan(1.8);
    expect(crn.crnGain / (ind.elasticitySe / crn.elasticitySe)).toBeGreaterThan(0.7);
    expect(crn.crnGain / (ind.elasticitySe / crn.elasticitySe)).toBeLessThan(1.4);
  }, 300_000);

  /**
   * 🔴 ЗАМОК НА H-4: ВЫИГРЫШ CRN — ЗАМЕР, А НЕ ВИД РЫЧАГА.
   *
   * Удалённая `crnStrengthOf` объявляла «weak» всё, что меняет порядок
   * обслуживания (приборы, буфер, доли), и «strong» всё остальное (τ, cv, λ).
   * Замер на этой же сцене (seed=42, R=10) ставит подпись с ног на голову:
   *
   *   «weak»   SLOW.servers      ×7.92
   *   «weak»   FRAGILE.servers   ×3.38
   *   «strong» FRAGILE.tau       ×2.91   ← «сильный» ХУЖЕ обоих «слабых»
   *   «strong» SRC.lambda        ×1.60
   *   «weak»   FRAGILE>SINK.route ×0.98  ← не «слабый», а ВРЕДНЫЙ
   *
   * Замок держит именно ту пару, которая ломает таксономию, и требует, чтобы
   * подпись пришла ИЗ ЧИСЛА. Мутация: вернуть метку по виду — и «servers выше
   * tau» станет недостижимым.
   */
  it('выигрыш CRN ИЗМЕРЕН: «weak»-приборы обгоняют «strong»-τ', () => {
    const rep = runTornado(divergentScene(), DIVERGENT_CFG);
    const by = (id: string) => rep.entries.find((e) => e.param.id === id)!;
    const servers = by('FRAGILE.servers');
    const tau = by('FRAGILE.tau');
    // старая метка: servers = weak, tau = strong. Замер говорит обратное.
    expect(servers.crnGain).toBeGreaterThan(tau.crnGain);
    expect(by('SLOW.servers').crnGain).toBeGreaterThan(tau.crnGain);
    // и разброс выигрыша по сети — ПОРЯДОК величины, а не две градации
    const gains = rep.entries.map((e) => e.crnGain).filter((g) => Number.isFinite(g));
    expect(gains.length).toBeGreaterThanOrEqual(12);
    expect(Math.max(...gains) / Math.min(...gains)).toBeGreaterThan(10);
    // подпись строки печатает ЧИСЛО, а не слово «слабый»
    expect(tornadoRowText(servers)).toMatch(/CRN сузил SE в \d+\.\d+ раза/);
    expect(tornadoRowText(servers)).not.toContain('CRN слабый');
  }, 300_000);

  /**
   * Выигрыш < 1 — это НЕ «слабый CRN», это ВРЕДНЫЙ: парность на таком рычаге
   * даёт интервал ШИРЕ независимых сидов. Старая метка их не различала.
   * ЗАМЕР: `FRAGILE>SINK.route` даёт ×0.98 (перепрогоном на старой сцене ×0.66).
   */
  it('вредная парность названа вредной, а не «слабой»', () => {
    const rep = runTornado(divergentScene(), DIVERGENT_CFG);
    const route = rep.entries.find((e) => e.param.id === `FRAGILE>${SANDBOX_SINK}.route`)!;
    expect(route.crnGain).toBeLessThan(1.05);
    expect(tornadoRowText(route)).toContain('CRN ВРЕДИТ');
  }, 300_000);

  /**
   * Оценка выигрыша обязана быть ТОЖДЕСТВОМ, а не подгонкой: на искусственных
   * рядах ответ известен точно. Замок ловит замену формулы на «похожую».
   */
  it('оценка выигрыша считается из тождества Var(hi−lo) = Var(hi)+Var(lo)−2Cov', () => {
    // ИДЕАЛЬНАЯ синхронизация: hi = lo + const ⇒ разность постоянна, SD=0 ⇒ ×∞…
    // но SD(hi)=SD(lo)>0, значит числитель конечен, знаменатель 0 → NaN, а не ложь
    expect(Number.isNaN(crnGainOf([1, 2, 3, 4], [0, 1, 2, 3]))).toBe(true);
    // ПОЛНАЯ независимость подделать нельзя, а вот АНТИкорреляцию — можно:
    // hi и lo зеркальны ⇒ разность вдвое шумнее каждого ⇒ выигрыш < 1
    const anti = crnGainOf([1, 2, 3, 4], [4, 3, 2, 1]);
    expect(anti).toBeCloseTo(Math.hypot(1, 1) / 2, 12);
    expect(anti).toBeLessThan(1);
    // мёртвый рычаг (побитово те же прогоны): разностей нет — NaN, а не «×∞»
    expect(Number.isNaN(crnGainOf([1, 2, 3], [1, 2, 3]))).toBe(true);
    // меньше двух пар мерить не из чего
    expect(Number.isNaN(crnGainOf([1], [2]))).toBe(true);
  });
});

/* ═══════════ 5. DoD: три вопроса — три РАЗНЫХ узла ═══════════ */

/**
 * 🔴 ЗАМОК НА H-1: DoD ДЕРЖИТСЯ НА N СИДАХ, А НЕ НА ОДНОМ.
 *
 * ЧТО БЫЛО. Ревью поменяло ОДИН сид 42 → 11 — и этот блок упал: `ГДЕ ДОЛГО`
 * дал `RARE` вместо `SLOW`, три узла схлопнулись в два. Свип по 16 сидам на
 * прежней сцене (ρ SLOW = 0.70, окно 12 000): три разных узла лишь на 11 из 16;
 * на сидах 2, 5, 11, 64 уровень ожидания RARE ПЕРЕГОНЯЛ SLOW (отношение падало
 * до 0.72 при докблоке, обещавшем «втрое больше»), на сиде 8 источником
 * разброса оказывался FRAGILE. То есть DoD был артефактом сида — дефект,
 * который в этом проекте уже случался и записан как урок.
 *
 * ЧТО СТАЛО. Сцена усилена ПО ФИЗИКЕ (окно 12 000 → 20 000 даёт RARE ≈90 визитов
 * вместо ≈50 и режет разброс его УРОВНЯ; ρ SLOW 0.70 → 0.78 поднимает уровень
 * узкого места с ≈14 700 до ≈46 000) — обоснование в докблоке `divergentScene`.
 * Замок гоняет ВСЕ 12 сидов `DIVERGENT_SEEDS`, и среди них ВСЕ ПЯТЬ, ломавших
 * прежнюю сцену. Утверждение, которое ломается сменой сида, здесь больше не
 * пройдёт: оно упадёт на замке, а не у человека.
 *
 * ЗАМЕР ПОСЛЕ ПОЧИНКИ (12 сидов, R=10, warmup=2000, horizon=20000, leadMean):
 *   три разных узла — 12 из 12;
 *   уровень SLOW/RARE ∈ [1.21, 4.47], SLOW/FRAGILE ≥ 2.11;
 *   доля дисперсии RARE ∈ [0.437, 0.992], SLOW ≤ 0.345;
 *   min (доля RARE − доля FRAGILE) = 0.211.
 * На штатном сиде 42: delayContribution SLOW 46 230 > RARE 22 896 > FRAGILE
 * 19 608; доли RARE 99.2 % ≫ FRAGILE −2.1 % ≈ SLOW −4.5 %; верх торнадо — доля
 * FRAGILE→SINK, E = −59.9 ± 4.4 (узел FRAGILE).
 */
describe('Ф51-Б3 DoD: узкое место, источник разброса и рычаг — РАЗНЫЕ узлы', () => {
  const rep = runTornado(divergentScene(), DIVERGENT_CFG);
  const vd = decomposeVariance(rep.baseReps);

  it('торнадо построено, отказа нет', () => {
    expect(rep.refusal).toBeUndefined();
    expect(rep.baseReps.length).toBe(DIVERGENT_CFG.R);
  });

  /**
   * ГЛАВНЫЙ ЗАМОК ФАЗЫ. Уровень и разброс — на КАЖДОМ из 12 сидов. Здесь хватает
   * `replicate` (R прогонов), торнадо не нужно: «где долго» и «кто источник
   * разброса» считаются из базового набора.
   */
  it('на ВСЕХ 12 сидах: ГДЕ ДОЛГО — SLOW, ИСТОЧНИК РАЗБРОСА — RARE', () => {
    expect(DIVERGENT_SEEDS.length).toBeGreaterThanOrEqual(10);
    // сиды, ломавшие прежнюю сцену, обязаны быть в наборе — иначе замок декоративен
    for (const broke of [2, 5, 8, 11, 64]) expect(DIVERGENT_SEEDS).toContain(broke);

    const ratios: number[] = [];
    const rareShares: number[] = [];
    for (const seed of DIVERGENT_SEEDS) {
      const reps = replicate(toNetworkCfg(divergentScene()), {
        seed, R: DIVERGENT_CFG.R, warmup: DIVERGENT_CFG.warmup, horizon: DIVERGENT_CFG.horizon,
      });
      const v = decomposeVariance(reps);
      const g = (id: string): (typeof v.shares)[number] => v.shares.find((s) => s.nodeId === id)!;
      expect(v.bottleneckNodeId, `сид ${seed}: ГДЕ ДОЛГО`).toBe('SLOW');
      expect(v.topVarianceNodeId, `сид ${seed}: ИСТОЧНИК РАЗБРОСА`).toBe('RARE');
      // и это не «на волосок»: уровень узкого места с запасом, доля разброса с отрывом
      expect(g('SLOW').delayContribution / g('RARE').delayContribution, `сид ${seed}: SLOW/RARE`).toBeGreaterThan(1.15);
      expect(g('SLOW').delayContribution / g('FRAGILE').delayContribution, `сид ${seed}: SLOW/FRAGILE`).toBeGreaterThan(1.8);
      expect(g('RARE').share - g('FRAGILE').share, `сид ${seed}: отрыв RARE от FRAGILE`).toBeGreaterThan(0.15);
      expect(g('SLOW').share, `сид ${seed}: доля SLOW`).toBeLessThan(0.5);
      ratios.push(g('SLOW').delayContribution / g('RARE').delayContribution);
      rareShares.push(g('RARE').share);
    }
    // сцена НЕ вырождена в другую сторону: на разных сидах числа реально разные,
    // иначе «держится на 12 сидах» означало бы «сид ни на что не влияет»
    expect(Math.max(...ratios) / Math.min(...ratios)).toBeGreaterThan(2);
    expect(Math.min(...rareShares)).toBeGreaterThan(0.4);
  }, 900_000);

  it('ГДЕ ДОЛГО — SLOW, и это НЕ источник разброса (штатный сид)', () => {
    expect(vd.bottleneckNodeId).toBe('SLOW');
    const byId = (id: string): number => vd.shares.find((s) => s.nodeId === id)!.delayContribution;
    expect(byId('SLOW')).toBeGreaterThan(byId('FRAGILE'));
    expect(byId('SLOW')).toBeGreaterThan(byId('RARE'));
    expect(byId('SLOW') / byId('RARE')).toBeGreaterThan(1.5);
  });

  it('КТО ИСТОЧНИК РАЗБРОСА — RARE, и это НЕ узкое место', () => {
    expect(vd.topVarianceNodeId).toBe('RARE');
    expect(vd.topVarianceNodeId).not.toBe(vd.bottleneckNodeId);
    const rare = vd.shares.find((s) => s.nodeId === 'RARE')!;
    const slow = vd.shares.find((s) => s.nodeId === 'SLOW')!;
    expect(rare.share).toBeGreaterThan(0.5);
    expect(slow.share).toBeLessThan(0.25);
    // и при этом уровень ожидания у RARE МЕНЬШЕ: «где долго» и «где трясёт» разошлись
    expect(rare.delayContribution).toBeLessThan(slow.delayContribution);
  });

  it('ЧТО ДВИГАЕТ РЕЗУЛЬТАТ — рычаг на FRAGILE, ни узкое место, ни источник разброса', () => {
    const top = tornadoTop(rep);
    expect(top).not.toBeNull();
    expect(top!.param.nodeId).toBe('FRAGILE');
    expect(top!.param.nodeId).not.toBe(vd.bottleneckNodeId);
    expect(top!.param.nodeId).not.toBe(vd.topVarianceNodeId);
    expect(Math.abs(top!.elasticity)).toBeGreaterThan(20);
    // и лучший рычаг на самом узком месте ЗАМЕТНО слабее верхнего
    const bestOnSlow = Math.max(...rep.entries.filter((e) => e.param.nodeId === 'SLOW').map((e) => Math.abs(e.elasticity)));
    expect(bestOnSlow).toBeLessThan(Math.abs(top!.elasticity) / 10);
    // три ответа — ровно три разных узла
    expect(new Set([vd.bottleneckNodeId, vd.topVarianceNodeId, top!.param.nodeId]).size).toBe(3);
  });

  /**
   * ⚠ ЗАМОК ПЕРЕПИСАН ПО ЗАМЕРУ, А НЕ ПОДОГНАН. На прежней сцене верхним
   * рычагом без развилок был `FRAGILE.tau`. На усиленной верх забирает
   * `SRC.lambda` (E = 2.06 против 1.48) — и это ФИЗИКА, а не поломка: λ
   * двигает загрузку ВСЕХ узлов сразу, и вблизи ρ→1 её эластичность обязана
   * быть наибольшей. Утверждение поэтому разделено на два честных:
   *   • верх без развилок — внешний спрос, а не узел сети;
   *   • верх среди рычагов САМИХ УЗЛОВ — по-прежнему FRAGILE, не узкое место.
   * ЗАМЕР (seed=42): SRC.lambda 2.06 > FRAGILE.tau 1.48 > SLOW.tau 1.13.
   */
  it('и без развилки верх торнадо всё равно НЕ на узком месте', () => {
    const noRoute = rep.entries.filter((e) => e.param.kind !== 'route' && e.significant);
    expect(noRoute[0]!.param.id).toBe(`${SANDBOX_SRC}.lambda`);
    expect(noRoute[0]!.param.nodeId).not.toBe(vd.bottleneckNodeId);
    // среди рычагов самих СТАНЦИЙ верх — на FRAGILE, а не на узком месте
    const onStations = noRoute.filter((e) => e.param.nodeId !== SANDBOX_SRC);
    expect(onStations[0]!.param.id).toBe('FRAGILE.tau');
    expect(onStations[0]!.param.nodeId).not.toBe(vd.bottleneckNodeId);
    expect(onStations[0]!.param.nodeId).not.toBe(vd.topVarianceNodeId);
  });
}, 900_000);

/* ═══════════ 6. разложение дисперсии — ТОЧНОЕ тождество ═══════════ */

describe('Ф51-Б3 разложение дисперсии', () => {
  it('доли складываются в 1 РОВНО (это тождество, а не эвристика)', () => {
    const reps = replicate(toNetworkCfg(divergentScene()), {
      seed: DIVERGENT_CFG.seed, R: DIVERGENT_CFG.R, warmup: DIVERGENT_CFG.warmup, horizon: DIVERGENT_CFG.horizon,
    });
    const vd = decomposeVariance(reps);
    expect(vd.note).toBeUndefined();
    const sum = vd.shares.reduce((a, s) => a + s.share, 0);
    expect(Math.abs(sum - 1)).toBeLessThan(1e-9);
    expect(vd.shares.some((s) => s.nodeId === VARIANCE_RESIDUAL_ID)).toBe(true);
    // остаток НЕ выдаётся за узел и не участвует в выборе виновника
    expect(vd.topVarianceNodeId).not.toBe(VARIANCE_RESIDUAL_ID);
    expect(vd.bottleneckNodeId).not.toBe(VARIANCE_RESIDUAL_ID);
    // и разложение действительно РАЗЛИЧАЕТ узлы, а не размазывает поровну
    const st = vd.shares.filter((s) => s.nodeId !== VARIANCE_RESIDUAL_ID).map((s) => s.share);
    expect(Math.max(...st)).toBeGreaterThan(4 * Math.max(...st.filter((x) => x !== Math.max(...st))));
  }, 300_000);

  it('R < 2 — не ноль, а NaN с ПРИЧИНОЙ', () => {
    const reps = replicate(toNetworkCfg(defaultSandboxNet()), { seed: 1, R: 1, warmup: 100, horizon: 600 });
    const vd = decomposeVariance(reps);
    expect(Number.isNaN(vd.varTotal)).toBe(true);
    expect(vd.shares).toEqual([]);
    expect(vd.note).toContain('репликаций 1');
    expect(vd.topVarianceNodeId).toBeNull();
  });

  it('нет уходов — вклад «на заявку» не определён, и это сказано вслух', () => {
    const stub = (departures: number): RunResult => ({
      departures, leadMean: 1, stations: [{ id: 'A', delayContribution: 1 }],
    } as unknown as RunResult);
    const vd = decomposeVariance([stub(5), stub(0)]);
    expect(vd.note).toContain('без уходов');
    expect(Number.isNaN(vd.varTotal)).toBe(true);
  });

  it('нулевая дисперсия итога: доли NaN с подписью, а не нули', () => {
    const stub = (): RunResult => ({
      departures: 10, leadMean: 3, stations: [{ id: 'A', delayContribution: 10 }],
    } as unknown as RunResult);
    const vd = decomposeVariance([stub(), stub(), stub()]);
    expect(vd.varTotal).toBe(0);
    expect(vd.note).toContain('дисперсия итога равна нулю');
    expect(vd.shares.every((s) => Number.isNaN(s.share))).toBe(true);
  });

  /**
   * 🔴 ЗАМОК НА M-4: NaN У ПЕРВОГО УЗЛА НЕ ДЕЛАЕТ ЕГО «ТОПОМ».
   *
   * Прежний `reduce` сравнивал `s.share > best.share`. Любое сравнение с NaN
   * ложно, значит узел с NaN, попавший первым, оставался победителем НАВСЕГДА:
   * ни один настоящий кандидат не мог его сместить.
   *
   * РЕПРО (замер до починки): узел A с NaN-вкладом в одной репликации и здоровый
   * узел B → `topVarianceNodeId = A`, `bottleneckNodeId = A`. Человеку
   * печаталось «источник разброса: A (— % дисперсии)» при живом B рядом.
   * Порядок узлов в списке задаёт `reps[0].stations`, то есть движок, — и
   * ответ зависел от него, а не от чисел.
   */
  it('узел с NaN не побеждает здоровый — ни по доле, ни по уровню', () => {
    const mk = (a: number, b: number, lead: number): RunResult => ({
      departures: 10, leadMean: lead,
      stations: [{ id: 'A', delayContribution: a }, { id: 'B', delayContribution: b }],
    } as unknown as RunResult);
    // A стоит ПЕРВЫМ и даёт NaN — ровно та ловушка, что была
    const vd = decomposeVariance([mk(NaN, 1, 3), mk(2, 5, 4), mk(3, 9, 6)]);
    expect(Number.isNaN(vd.shares.find((s) => s.nodeId === 'A')!.share)).toBe(true);
    expect(vd.topVarianceNodeId).toBe('B');
    expect(vd.bottleneckNodeId).toBe('B');
    // и когда НИ ОДИН узел не посчитан — ответ null, а не первый попавшийся
    const allNaN = decomposeVariance([mk(NaN, NaN, 3), mk(NaN, NaN, 4), mk(NaN, NaN, 6)]);
    expect(allNaN.topVarianceNodeId).toBeNull();
    expect(allNaN.bottleneckNodeId).toBeNull();
  });

  /**
   * 🔴 ЗАМОК НА M-3: ДОЛЯ БОЛЬШЕ 100 % ОБЯЗАНА БЫТЬ ОБЪЯСНЕНА.
   *
   * Тождество это допускает: отрицательные ковариации у узлов, которые итог
   * СТАБИЛИЗИРУЮТ, перебрасывают вес на остальных. Но человеку печаталось голое
   * «КТО ИСТОЧНИК РАЗБРОСА: RARE (110 % дисперсии итога)» — арифметическая
   * нелепость без единого слова.
   * ЗАМЕР: seed=7, R=6 на этой сцене даёт RARE 111 % при SLOW −7 %, FRAGILE −8 %.
   */
  /*
   * Основной замок — ДЕТЕРМИНИРОВАННЫЙ: доли заданы арифметикой, а не удачей
   * сида. Ловушка «>100 % бывает только на некоторых сидах» иначе сделала бы
   * замок сам себе артефактом — ровно тем, что чинили в H-1.
   * A: dc = [1, 2.5, 4], B: dc = [3, 2, 1], y = [1, 2, 3] ⇒
   *   Var(y) = 1; Cov(y,A) = 1.5; Cov(y,B) = −1; Cov(y,остаток) = 0.5;
   *   сумма долей 1.5 − 1 + 0.5 = 1 РОВНО, а верхняя доля = 150 %.
   */
  it('доля > 100 % названа объяснением, а не оставлена нелепостью', () => {
    const mk = (a: number, b: number, y: number): RunResult => ({
      departures: 1, leadMean: y,
      stations: [{ id: 'A', delayContribution: a }, { id: 'B', delayContribution: b }],
    } as unknown as RunResult);
    const vd = decomposeVariance([mk(1, 3, 1), mk(2.5, 2, 2), mk(4, 1, 3)]);
    expect(vd.shares.reduce((s, x) => s + x.share, 0)).toBeCloseTo(1, 12);
    expect(vd.topVarianceNodeId).toBe('A');
    expect(vd.shares.find((s) => s.nodeId === 'A')!.share).toBeCloseTo(1.5, 12);
    expect(vd.shares.find((s) => s.nodeId === 'B')!.share).toBeCloseTo(-1, 12);

    const t = divergenceVerdict(vd, null);
    expect(t).toContain('150 % дисперсии итога');
    expect(t).toContain('Больше 100 %');
    expect(t).toContain('ОТРИЦАТЕЛЕН');
    // назван КОНКРЕТНЫЙ узел, ушедший в минус, а не «где-то есть минус»
    expect(t).toContain('B -100 %');
    // а когда доля в норме — приписки НЕТ (иначе она стала бы фоновым шумом)
    expect(overHundredNote(vd, 0.7)).toBe('');

    // ЗАМЕР НА ЖИВОЙ СЦЕНЕ: seed=42, R=6 даёт RARE 111 % при SLOW −7 %,
    // FRAGILE −8 % — то есть >100 % это не только теоретическая возможность.
    const rep6 = runTornado(divergentScene(), { ...DIVERGENT_CFG, R: 6 });
    const vd6 = decomposeVariance(rep6.baseReps);
    const top6 = vd6.shares.find((s) => s.nodeId === vd6.topVarianceNodeId)!;
    expect(top6.share).toBeGreaterThan(1);
    expect(divergenceVerdict(vd6, rep6)).toContain('Больше 100 %');
  }, 300_000);
});

/* ═══════════ 7. ложные срабатывания ═══════════ */

describe('Ф51-Б3 ложные срабатывания', () => {
  /**
   * МЁРТВЫЙ РЫЧАГ. Буфер 100 000 на станции с ρ≈0.5 не связывает НИКОГДА:
   * прогоны со сдвинутым буфером совпадают с базой ПОБИТОВО. Торнадо обязан
   * вернуть ровно 0 и НЕ объявить эффект.
   */
  it('параметр без влияния: E = 0 ровно, значимости НЕТ', () => {
    const net: SandboxNet = {
      source: { lambda: 1, cv: 1 },
      stations: [{ id: 'A', serviceMean: 0.5, serviceCv: 1, servers: 1, inputCap: 100_000, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
    };
    const cfg: SensRunCfg = { seed: 7, R: 8, warmup: 1_000, horizon: 6_000, metric: 'leadMean' };
    const up = shiftParam(net, 'A.buffer', +0.1);
    const dn = shiftParam(net, 'A.buffer', -0.1);
    expect(up.ok && dn.ok).toBe(true);
    if (!up.ok || !dn.ok) return;
    expect(up.net.stations[0]!.inputCap).toBe(110_000);
    expect(dn.net.stations[0]!.inputCap).toBe(90_000);
    const base = leadsOf(net, cfg);
    const hi = leadsOf(up.net, cfg);
    const lo = leadsOf(dn.net, cfg);
    expect(hi).toEqual(base);
    expect(lo).toEqual(base);
    const est = pairedElasticity(hi, lo, base.reduce((a, b) => a + b, 0) / base.length, up.actualRel - dn.actualRel);
    expect(est.elasticity).toBe(0);
    expect(est.elasticitySe).toBe(0);
    expect(est.significant).toBe(false);
  }, 300_000);

  /**
   * А это уже проверка САМОГО ГЕЙТА, а не сети. Контраст ПУСТОЙ по построению:
   * одна и та же сеть, но два плеча сняты на РАЗНЫХ сидах, поэтому истинная
   * разность ноль, а наблюдаемая — чистый шум. Доля срабатываний обязана быть
   * около номинальных 5 %.
   *
   * ЗАМЕР: 100 повторов, R=8 → 5 ложных, то есть 5.0 %. Полоса замка 0–15 %
   * учитывает биномиальный разброс: при истинных 5 % и n=100 верхняя граница
   * 95 % интервала ≈ 10 %, взято с запасом.
   */
  it('пустой контраст: доля ложных срабатываний ≈ 5 % (полоса 0–15 %)', () => {
    const net: SandboxNet = {
      source: { lambda: 0.8, cv: 1 },
      stations: [{ id: 'A', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
    };
    const cfg: SensRunCfg = { seed: 1, R: 8, warmup: 500, horizon: 3_000, metric: 'leadMean' };
    const N = 100;
    let fp = 0;
    for (let i = 0; i < N; i++) {
      const a = leadsOf(net, cfg, 1_000 + i * 7_919);
      const b = leadsOf(net, cfg, 5_000_003 + i * 7_919);
      const mean = [...a, ...b].reduce((x, y) => x + y, 0) / (a.length + b.length);
      if (pairedElasticity(a, b, mean, 0.2).significant) fp++;
    }
    expect(fp / N).toBeLessThanOrEqual(0.15);
    // и гейт не «всегда молчит»: на РЕАЛЬНОМ эффекте он обязан сработать
    const up = shiftParam(net, 'A.tau', +0.1);
    const dn = shiftParam(net, 'A.tau', -0.1);
    expect(up.ok && dn.ok).toBe(true);
    if (!up.ok || !dn.ok) return;
    const base = leadsOf(net, cfg);
    const mean = base.reduce((x, y) => x + y, 0) / base.length;
    expect(pairedElasticity(leadsOf(up.net, cfg), leadsOf(dn.net, cfg), mean, 0.2).significant).toBe(true);
  }, 900_000);

  it('незначимые рычаги уходят ВНИЗ рейтинга, а не наверх по случайному всплеску', () => {
    const rep = runTornado(divergentScene(), { ...DIVERGENT_CFG, R: 4 });
    const firstInsignificant = rep.entries.findIndex((e) => !e.significant);
    if (firstInsignificant >= 0) {
      expect(rep.entries.slice(firstInsignificant).every((e) => !e.significant)).toBe(true);
    }
  }, 300_000);
});

/* ═══════════ 8. бюджет прогонов ═══════════ */

describe('Ф51-Б3 бюджет', () => {
  /**
   * ЗАМЕР скорости на этой машине: торнадо на `divergentScene` (270 прогонов,
   * ~9.74 млн событий) занимает 5.3 с → ≈1.84 млн событий/с. Бюджет 20 млн
   * событий = ≈11 с непрерывного счёта: верхняя граница ожидания, после которой
   * вкладка читается как зависшая.
   */
  it('бюджет назван ЧИСЛОМ и основная сцена в него влезает', () => {
    expect(TORNADO_EVENT_BUDGET).toBe(20_000_000);
    expect(TORNADO_MAX_PARAMS).toBe(16);
    const plan = planTornado(divergentScene(), DIVERGENT_CFG);
    expect(plan.refusal).toBeUndefined();
    expect(plan.runs).toBe(DIVERGENT_CFG.R * (2 * plan.params.length + 1));
    expect(plan.events).toBeLessThan(TORNADO_EVENT_BUDGET);
    expect(plan.events).toBeGreaterThan(TORNADO_EVENT_BUDGET / 4);
  });

  it('перебор бюджета — ОТКАЗ с числами, а не замёрзшая вкладка', () => {
    const plan = planTornado(divergentScene(), { ...DIVERGENT_CFG, R: 40 });
    expect(plan.refusal).toBeDefined();
    expect(plan.refusal).toContain('бюджет');
    expect(plan.events).toBeGreaterThan(TORNADO_EVENT_BUDGET);
    const rep = runTornado(divergentScene(), { ...DIVERGENT_CFG, R: 40 });
    expect(rep.entries).toEqual([]);
    expect(rep.baseReps).toEqual([]);
    expect(tornadoCaption(rep)).toContain('⛔');
  });

  it('R < 2 — отказ: парных разностей не из чего строить', () => {
    const plan = planTornado(divergentScene(), { ...DIVERGENT_CFG, R: 1 });
    expect(plan.refusal).toContain('R ≥ 2');
  });

  it('лимит рычагов отрезает хвост ВИДИМО (dropped), а не молча', () => {
    const plan = planTornado(divergentScene(), { ...DIVERGENT_CFG, maxParams: 3 });
    expect(plan.params.length).toBe(3);
    expect(plan.dropped.length).toBeGreaterThan(0);
    expect(plan.runs).toBe(DIVERGENT_CFG.R * 7);
  });

  it('невалидная база — отказ с текстом валидатора, а не пустое торнадо', () => {
    /*
     * ⚠ СЦЕНА ПОПРАВЛЕНА: прежняя брала ρ=5.00 и считала её «невалидной». Это
     * неверно — валидатор на перегрузку даёт ПРЕДУПРЕЖДЕНИЕ, а не ошибку, и
     * отказа тут не должно быть по построению. Тест проверял не то, что заявлял.
     * Настоящая невалидность — висячее ребро в несуществующий узел.
     */
    const bad: SandboxNet = {
      source: { lambda: 1, cv: 1 },
      stations: [{ id: 'A', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'НЕТ_ТАКОГО_УЗЛА', prob: 1 }] }],
    };
    const rep = runTornado(bad, { ...DIVERGENT_CFG, R: 4, horizon: 3_000, warmup: 500 });
    expect(rep.refusal).toBeDefined();
    expect(rep.entries).toEqual([]);
  });
});

/* ═══════════ 9. два источника неопределённости ═══════════ */

const provScene = (): SandboxNet => ({
  ...divergentScene(),
  provenance: {
    kind: 'log-import',
    records: 900,
    window: { from: 0, to: 900 },
    stations: [
      { id: 'SLOW', logNode: 'SLOW', records: 400, serviceMean: { value: 0.78, ci: { lo: 0.70, hi: 0.86 }, n: 400 } },
      { id: 'FRAGILE', logNode: 'FRAGILE', records: 400, serviceMean: { value: 9.36, ci: { lo: 8.4, hi: 10.3 }, n: 400 } },
      { id: 'RARE', logNode: 'RARE', records: 12, serviceMean: { value: 100, ci: { lo: 40, hi: 160 }, n: 12 } },
    ],
    assumptions: ['топология допущена'],
    diagnoses: [],
  },
});

describe('Ф51-Б3 шум прогона против неопределённости параметров', () => {
  it('SE замера берётся из провенанса как (hi−lo)/4, структурные поля — НЕ измеряются', () => {
    const net = provScene();
    const ps = listSensitivityParams(net);
    const tau = paramRelSe(net, ps.find((p) => p.id === 'RARE.tau')!);
    // ci 40..160 → SE = 30, relSe = 0.30
    expect(tau.relSe).toBeCloseTo(0.3, 12);
    expect(tau.note).toBeUndefined();
    const srv = paramRelSe(net, ps.find((p) => p.id === 'FRAGILE.servers')!);
    expect(Number.isNaN(srv.relSe)).toBe(true);
    expect(srv.note).toContain('назначается');
    const cv = paramRelSe(net, ps.find((p) => p.id === 'SLOW.cv')!);
    expect(Number.isNaN(cv.relSe)).toBe(true);
    expect(cv.note).toContain('журнал это число не оценил');
  });

  it('сеть БЕЗ происхождения: параметрическая часть NaN с подписью, а НЕ ноль', () => {
    const net = divergentScene();
    const rep = runTornado(net, { ...DIVERGENT_CFG, R: 4 });
    const u = splitUncertainty(net, rep);
    expect(Number.isNaN(u.paramSd)).toBe(true);
    expect(Number.isNaN(u.totalSd)).toBe(true);
    expect(Number.isNaN(u.paramShare)).toBe(true);
    expect(u.paramNote).toContain('НЕ ПОСЧИТАНА (это не ноль)');
    expect(u.runSe).toBeGreaterThan(0);
    const v = uncertaintyVerdict(u);
    expect(v).toContain('НЕ ПОСЧИТАНА');
    expect(v).not.toContain('РЕПЛИКАЦИИ НЕ ПОМОГУТ');
  }, 300_000);

  /**
   * ЗАМЕР (провенанс выше, R=8): шум прогона ±0.28, неопределённость параметров
   * ±1.43 — на параметры приходится 96 % дисперсии. Вердикт обязан сказать
   * «репликации не помогут» и назвать, ЧТО мерить (τ FRAGILE — у него и
   * эластичность высокая, и замер грубый).
   */
  it('сеть С грубым замером: разброс от ПАРАМЕТРОВ, «добавь прогонов» — ложь', () => {
    const net = provScene();
    const rep = runTornado(net, { ...DIVERGENT_CFG, R: 8 });
    const u = splitUncertainty(net, rep);
    expect(u.runSe).toBeGreaterThan(0);
    expect(u.paramSd).toBeGreaterThan(u.runSe);
    expect(u.paramShare).toBeGreaterThan(UNCERTAINTY_DOMINANCE);
    expect(u.totalSd).toBeCloseTo(Math.hypot(u.runSe, u.paramSd), 12);
    // цель ±2 % репликациями недостижима — и это НЕ null «по забывчивости»
    expect(u.target).toBeCloseTo(Math.abs(u.mean) * 0.02, 9);
    expect(u.repsForTarget).toBeNull();
    const v = uncertaintyVerdict(u);
    expect(v).toContain('РЕПЛИКАЦИИ НЕ ПОМОГУТ');
    expect(v).toContain('Идти МЕРЯТЬ');
  }, 300_000);

  it('когда параметры точны — вердикт называет ЧИСЛО репликаций, а не «добавь ещё»', () => {
    const net = provScene();
    // сузим интервалы в 100 раз: замер точный, остаётся только шум прогона
    const tight: SandboxNet = {
      ...net,
      provenance: {
        ...net.provenance!,
        stations: net.provenance!.stations.map((s) => ({
          ...s,
          ...(s.serviceMean
            ? {
              serviceMean: {
                value: s.serviceMean.value,
                n: s.serviceMean.n,
                ci: {
                  lo: s.serviceMean.value - (s.serviceMean.value - s.serviceMean.ci.lo) / 100,
                  hi: s.serviceMean.value + (s.serviceMean.ci.hi - s.serviceMean.value) / 100,
                },
              },
            }
            : {}),
        })),
      },
    };
    const rep = runTornado(tight, { ...DIVERGENT_CFG, R: 8 });
    const u = splitUncertainty(tight, rep);
    expect(u.paramShare).toBeLessThan(UNCERTAINTY_NEGLIGIBLE);
    expect(u.repsForTarget).not.toBeNull();
    expect(u.repsForTarget!).toBeGreaterThan(u.R);
    // R' = R·(SE/цель)² — формула, а не «на глаз»
    expect(u.repsForTarget!).toBe(Math.ceil(u.R * (u.runSe / u.target) ** 2));
    const v = uncertaintyVerdict(u);
    expect(v).toContain('ШУМ ПРОГОНА');
    expect(v).toContain(`R=${u.repsForTarget}`);
  }, 300_000);

  /**
   * 🔴 ЗАМОК НА H-3: ОТСЕЧЁННЫЙ ИЗМЕРЕННЫЙ РЫЧАГ ОБЯЗАН БЫТЬ НАЗВАН.
   *
   * ЧТО БЫЛО. `terms` строился ТОЛЬКО из `rep.entries`, а `plan.dropped` —
   * рычаги, отрезанные лимитом `TORNADO_MAX_PARAMS` — не попадали в отчёт
   * вообще. `paramNote` ставился, лишь когда измеренных ноль. Поэтому на сети,
   * где лимит что-то отрезал, вердикт печатал «⛔ РЕПЛИКАЦИИ НЕ ПОМОГУТ: даже
   * при R=∞ останется ±3.59. Идти МЕРЯТЬ: τ S5» — число, посчитанное на
   * УРЕЗАННОМ наборе, поданное как ПОЛНАЯ параметрическая неопределённость.
   *
   * РЕПРО (замер до починки): 6 станций, у всех провенанс `serviceMean`; из 20
   * подвижных рычагов лимит 16 отрезал четыре, среди них ИЗМЕРЕННЫЙ `S6.tau`
   * с relSe = 0.20. В вердикте про отсечение не было НИ СЛОВА.
   *
   * Правило проекта: молчаливых отсечений не бывает — что отброшено, обязано
   * быть названо, иначе «покрыли всё» читается там, где покрыли часть.
   */
  it('измеренный рычаг, отрезанный лимитом, НАЗВАН, а ±X объявлен нижней границей', () => {
    const ids = ['S1', 'S2', 'S3', 'S4', 'S5', 'S6'];
    const many: SandboxNet = {
      source: { lambda: 0.5, cv: 1 },
      stations: ids.map((id, i) => ({
        id, serviceMean: 0.4 + i * 0.25, serviceCv: 1, servers: 1,
        out: [{ to: ids[i + 1] ?? SANDBOX_SINK, prob: 1 }],
      })),
      provenance: {
        kind: 'log-import', records: 600, window: { from: 0, to: 600 },
        stations: ids.map((id, i) => ({
          id, logNode: id, records: 100,
          serviceMean: {
            value: 0.4 + i * 0.25,
            ci: { lo: (0.4 + i * 0.25) * 0.6, hi: (0.4 + i * 0.25) * 1.4 },
            n: 100,
          },
        })),
        assumptions: [], diagnoses: [],
      },
    };
    const cfg: SensRunCfg = { seed: 42, R: 6, warmup: 500, horizon: 4_000, metric: 'leadMean' };

    // ПРЕДУСЛОВИЕ: лимит действительно что-то отрезал, и среди отрезанного —
    // ИЗМЕРЕННЫЙ рычаг. Без этой проверки тест зеленел бы на пустом множестве.
    const plan = planTornado(many, cfg);
    expect(plan.params.length).toBe(TORNADO_MAX_PARAMS);
    const droppedMeasured = plan.dropped.filter((p) => Number.isFinite(paramRelSe(many, p).relSe));
    expect(droppedMeasured.length).toBeGreaterThan(0);
    expect(droppedMeasured.map((p) => p.id)).toContain('S6.tau');

    const rep = runTornado(many, cfg);
    const u = splitUncertainty(many, rep);

    // 1. отсечённое ПОПАЛО В ОТЧЁТ как данные, а не потерялось
    expect(u.omitted.map((o) => o.paramId)).toContain('S6.tau');
    expect(u.omitted.find((o) => o.paramId === 'S6.tau')!.relSe).toBeCloseTo(0.2, 9);
    expect(u.omitted.find((o) => o.paramId === 'S6.tau')!.reason).toContain('лимит');
    expect(u.paramSdIsLowerBound).toBe(true);
    expect(u.counted).toBeGreaterThan(0);

    // 2. и в ТЕКСТЕ, который человек читает, — с названием рычага и с оговоркой
    const v = uncertaintyVerdict(u);
    expect(v).toContain('УЧТЕНО НЕ ВСЁ');
    expect(v).toContain('НИЖНЯЯ ГРАНИЦА');
    expect(v).toContain('S6');
    expect(v).toContain('не менее');
    expect(omissionNote(u)).not.toBe('');

    // 3. а когда отсекать НЕЧЕГО — приписки нет: она не должна стать фоном
    const clean = splitUncertainty(provScene(), runTornado(provScene(), { ...DIVERGENT_CFG, R: 4 }));
    expect(clean.omitted).toEqual([]);
    expect(clean.paramSdIsLowerBound).toBe(false);
    expect(omissionNote(clean)).toBe('');
    expect(uncertaintyVerdict(clean)).not.toContain('УЧТЕНО НЕ ВСЁ');
  }, 900_000);

  /**
   * 🔴 ЗАМОК НА L-5: λ БЕРЁТСЯ У ВХОДНОГО УЗЛА, А НЕ У ПЕРВОГО ВСТРЕЧНОГО.
   *
   * Прежний код искал `prov.stations.find((s) => s.lambda !== undefined)` —
   * первую станцию с непустой λ, чья бы она ни была. Сцена ниже подобрана так,
   * что боковой узел стоит в провенансе ПЕРВЫМ и имеет λ, измеренную грубо
   * (n=5), а входной — точно (n=100). Разные числа обязаны различаться.
   */
  it('relSe для λ приходит от ВХОДНОЙ станции', () => {
    const withSide: SandboxNet = {
      source: { lambda: 1, cv: 1, route: 'ENTRY' },
      stations: [
        { id: 'SIDE', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] },
        { id: 'ENTRY', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] },
      ],
      provenance: {
        kind: 'log-import', records: 105, window: { from: 0, to: 100 },
        stations: [
          { id: 'SIDE', logNode: 'SIDE', records: 5, lambda: { value: 0.02, ci: { lo: 0.004, hi: 0.036 }, n: 5, window: 100, windowGiven: true } },
          { id: 'ENTRY', logNode: 'ENTRY', records: 100, lambda: { value: 1, ci: { lo: 0.98, hi: 1.02 }, n: 100, window: 100, windowGiven: true } },
        ],
        assumptions: [], diagnoses: [],
      },
    };
    const p = listSensitivityParams(withSide).find((x) => x.id === `${SANDBOX_SRC}.lambda`)!;
    // ENTRY: SE = (1.02−0.98)/4 = 0.01 → relSe = 0.01. SIDE дал бы (0.036−0.004)/4 = 0.008.
    expect(paramRelSe(withSide, p).relSe).toBeCloseTo(0.01, 12);
    expect(paramRelSe(withSide, p).relSe).not.toBeCloseTo(0.008, 6);

    // а если ВХОДНОЙ станции в логе нет — это «допущено», а не «взять соседнюю»
    const noEntry: SandboxNet = {
      ...withSide,
      provenance: { ...withSide.provenance!, stations: [withSide.provenance!.stations[0]!] },
    };
    const r = paramRelSe(noEntry, p);
    expect(Number.isNaN(r.relSe)).toBe(true);
    expect(r.note).toContain('ENTRY');
  });

  it('пороги доминирования названы числами и обоснованы', () => {
    // 0.2 доли дисперсии = 1−√0.8 = 10.6 % суммарного СКО: меньше десятой части
    expect(UNCERTAINTY_NEGLIGIBLE).toBe(0.2);
    expect(UNCERTAINTY_DOMINANCE).toBe(0.8);
    expect(1 - Math.sqrt(1 - UNCERTAINTY_NEGLIGIBLE)).toBeCloseTo(0.1056, 4);
  });
});

/* ═══════════ 10. тексты — ЧИСТЫЕ функции (компонентных тестов в проекте нет) ═══════════ */

describe('Ф51-Б3 тексты', () => {
  const rep = runTornado(divergentScene(), { ...DIVERGENT_CFG, R: 6 });
  const vd = decomposeVariance(rep.baseReps);

  it('вердикт расхождения называет ВСЕ ТРИ ответа и говорит, что они разные', () => {
    const t = divergenceVerdict(vd, rep);
    expect(t).toContain('ГДЕ ДОЛГО: SLOW');
    expect(t).toContain('КТО ИСТОЧНИК РАЗБРОСА: RARE');
    expect(t).toContain('ЧТО ДВИГАЕТ РЕЗУЛЬТАТ');
    expect(t).toContain('FRAGILE');
    expect(t).toContain('Ответы РАЗНЫЕ');
  }, 300_000);

  it('когда узел один — текст НЕ врёт про расхождение', () => {
    const one: SandboxNet = {
      source: { lambda: 0.8, cv: 1 },
      stations: [{ id: 'A', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
    };
    const cfg: SensRunCfg = { seed: 3, R: 6, warmup: 500, horizon: 4_000, metric: 'leadMean' };
    const r = runTornado(one, cfg);
    const v = decomposeVariance(r.baseReps);
    const t = divergenceVerdict(v, r);
    expect(v.bottleneckNodeId).toBe('A');
    expect(v.topVarianceNodeId).toBe('A');
    expect(t).toContain('Все три ответа указывают на один узел');
    expect(t).not.toContain('Ответы РАЗНЫЕ');
  }, 300_000);

  it('подпись торнадо обязана назвать РАЗМЕР СДВИГА — без него рейтинг не имеет смысла', () => {
    const c = tornadoCaption(rep);
    expect(c).toContain('±10 %');
    expect(c).toContain('Ранг зависит от размера сдвига');
    expect(c).toContain(`seed=${rep.seed}`);
    expect(c).toContain(`R=${rep.R}`);
    expect(c).toContain(`Прогонов ${rep.runs}`);
  }, 300_000);

  it('строка рычага помечает и незначимость, и округление, и ИЗМЕРЕННЫЙ выигрыш CRN', () => {
    const srv = rep.entries.find((e) => e.param.id === 'FRAGILE.servers')!;
    const s = tornadoRowText(srv);
    expect(s).toContain('E =');
    expect(s).toContain('сдвиг округлён');
    // выигрыш CRN — ЧИСЛОМ из замера; слова «слабый» по виду рычага больше нет
    expect(s).toMatch(/CRN сузил SE в \d+\.\d+ раза/);
    expect(s).not.toContain('CRN слабый');
    const one = rep.entries.find((e) => e.param.id === 'SLOW.servers')!;
    expect(tornadoRowText(one)).toContain('одностороннее плечо');
    const tau = rep.entries.find((e) => e.param.id === 'SLOW.tau')!;
    expect(tornadoRowText(tau)).not.toContain('сдвиг округлён');
    expect(tornadoRowText(tau)).toMatch(/CRN сузил SE в \d+\.\d+ раза/);
  }, 300_000);

  /**
   * 🔴 ЗАМОК НА L-4: ПОЛОСА ПРОГРЕССА ДОХОДИТ ДО КОНЦА.
   *
   * `done` рос только на УДАВШИХСЯ плечах, а знаменатель всегда равен 2P+1.
   * На этой сцене три плеча отказные по построению (упёршаяся доля
   * FRAGILE→SINK и два одноприборных узла, которым некуда вниз), поэтому
   * прогресс замирал на 23/27 и не дочитывался НИКОГДА.
   * ЗАМЕР до починки: {done: 23, total: 27}. После: {27, 27}.
   */
  it('прогресс доходит до 100 %, даже когда часть плеч отказная', () => {
    const seen: Array<{ done: number; total: number }> = [];
    const r = runTornado(divergentScene(), { ...DIVERGENT_CFG, R: 2 }, (done, total) => {
      seen.push({ done, total });
    });
    // ПРЕДУСЛОВИЕ: отказные плечи на сцене действительно есть, иначе замок пуст
    expect(r.entries.some((e) => e.downNote !== undefined || e.upNote !== undefined)).toBe(true);
    const total = 2 * r.entries.length + 1;
    const last = seen[seen.length - 1]!;
    expect(last.total).toBe(total);
    expect(last.done).toBe(total);
    /*
     * ⚠ «Последнее событие = total» ОДНОГО МАЛО: закрывающий вызов
     * `onProgress(total, total)` вернул бы это и при полностью замершем
     * счётчике. Поэтому замок на ВСЮ последовательность: ровно total+1 событий
     * (ноль, по одному на каждое плечо, закрывающее), и k-е несёт done = k.
     * Мутация «не считать отказные плечи» рвёт именно её.
     */
    expect(seen.length).toBe(total + 1);
    seen.forEach((s, i) => {
      expect(s.done, `событие ${i}`).toBe(i);
      expect(s.total, `событие ${i}`).toBe(total);
    });
  }, 300_000);

  it('вердикт разложения не молчит, когда считать нечего', () => {
    expect(divergenceVerdict({
      metric: 'leadMean', varTotal: NaN, R: 1, shares: [],
      topVarianceNodeId: null, bottleneckNodeId: null, note: 'репликаций 1',
    }, null)).toContain('не посчитано');
  });
});
