/**
 * Ф51-Б2, НАХОДКИ АДВЕРСАРИАЛЬНОГО РЕВЬЮ коммита 772c8c0.
 *
 * Каждая сцена здесь — дословное репро ревьюера, воспроизведённое до починки.
 * Замки стоят отдельно от `run-window.test.ts` намеренно: тот файл проверяет,
 * что окно РАБОТАЕТ, этот — что оно не врёт в трёх местах, где врало.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import {
  useSandboxStore, SANDBOX_DEFAULTS, MIN_OBSERVATIONS, STATION_TAIL_MIN,
} from '../sandbox-store.js';
import { validateSandbox } from './sandbox.js';
import { CHALLENGE_RUN, CHALLENGES } from './sandbox-challenges.js';

const S = () => useSandboxStore.getState();
const toDefaults = (): void => {
  S().reset();
  useSandboxStore.setState({
    warmup: SANDBOX_DEFAULTS.warmup, horizon: SANDBOX_DEFAULTS.horizon, result: null,
    // добор точности — не предмет файла (его стерегут precision/rep-pool/compare-auto/ops-run): с ним прогон
    // стора ~4 с, под нагрузкой полного прогона — за порог 15 с (замер 16.11)
    autoPrecision: false,
  });
};

describe('HIGH-3: окно нельзя сменить ПОСРЕДИ чанкованного прогона', () => {
  beforeEach(toDefaults);

  it('🔴 репро ревью: стор 3000/10000 против шапки 1000/8000 под «✅ Прогон готов»', async () => {
    const p = S().run(); // намеренно без await: прогон идёт репликациями через макротик
    S().setRunWindow(3_000, 10_000);
    await p;

    const st = S();
    // окно НЕ изменилось: сеттер отверг вызов, пока шёл прогон
    expect(st.warmup).toBe(1_000);
    expect(st.horizon).toBe(8_000);
    // и главное — шапка результата совпадает с тем, что стоит в сторе
    expect(st.result!.meta.warmup).toBe(st.warmup);
    expect(st.result!.meta.horizon).toBe(st.horizon);
  });

  it('отказ НАЗЫВАЕТ причину, а не молчит', async () => {
    const p = S().run();
    S().setRunWindow(3_000, 10_000);
    const msgWhileRunning = S().message;
    await p;
    expect(msgWhileRunning).toContain('Идёт расчёт');
    // после прогона тот же вызов проходит — запрет временный, а не вечный
    S().setRunWindow(3_000, 10_000);
    expect(S().warmup).toBe(3_000);
  });
});

describe('HIGH-4: вердикт смотрит на НАБЛЮДЕНИЯ, а не на длину окна', () => {
  beforeEach(toDefaults);

  it('🔴 репро ревью: окно 100 при λ=0.001 → ноль дошедших, и это НЕ «✅ готов»', async () => {
    S().setSource({ lambda: 0.001 });
    S().setRunWindow(0, 100);
    await S().run();

    const observed = S().result!.ctx.reps.reduce((a, r) => a + r.leadTimes.length, 0);
    expect(observed).toBe(0); // сцена та самая: мерить действительно не на чем
    expect(S().message).not.toContain('✅');
    expect(S().message).toContain('Мерить не на чем');
    // и в тексте стоит ЧИСЛО, а не «мало данных»
    expect(S().message).toMatch(/дошло 0 заявок/);
  });

  it('граница порога: ниже — предупреждение, выше — обычный вердикт', async () => {
    // λ подобрана так, чтобы наблюдений было мало, но не ноль
    S().setSource({ lambda: 0.01 });
    S().setRunWindow(0, 100);
    await S().run();
    const few = S().result!.ctx.reps.reduce((a, r) => a + r.leadTimes.length, 0) / S().result!.ctx.reps.length;
    expect(few).toBeLessThan(MIN_OBSERVATIONS);
    expect(S().message).toContain('Мерить не на чем');

    toDefaults();
    await S().run();
    const many = S().result!.ctx.reps.reduce((a, r) => a + r.leadTimes.length, 0) / S().result!.ctx.reps.length;
    expect(many).toBeGreaterThan(MIN_OBSERVATIONS);
    expect(S().message).toContain('✅ Прогон готов');
  });
});

describe('MED-6: ↺ Сброс возвращает и окно прогона', () => {
  beforeEach(toDefaults);

  it('после сброса прогрев и горизонт — дефолтные, а не чужие', () => {
    S().setRunWindow(2_850, 9_850);
    expect(S().warmup).toBe(2_850);
    S().reset();
    expect(S().warmup).toBe(SANDBOX_DEFAULTS.warmup);
    expect(S().horizon).toBe(SANDBOX_DEFAULTS.horizon);
  });
});

describe('HIGH-2: гейт сдачи челленджа мерит СВОЁ окно, а не окно конструктора', () => {
  beforeEach(toDefaults);

  it('🔴 репро ревью: растянутое окно не даёт ложного отказа сдачи', { timeout: 120_000 }, async () => {
    S().startChallenge('c1-tandem-cheap');
    // окно конструктора вчетверо длиннее — сдача при этом идёт на CHALLENGE_RUN
    S().setRunWindow(0, 30_000);
    await S().submitChallenge();
    expect(S().message).not.toContain('слишком тяжёлая');
    expect(S().challengeResult).not.toBeNull();
  });

  /**
   * ⏱ Явный таймаут, а не дефолтные 5 с: тест делает ДВЕ полные сдачи челленджа
   * (каждая — R=100 скрытых реплик), и это дорого по построению, а не из-за
   * медленного кода. Под параллельной нагрузкой он честно не укладывался —
   * ослаблять проверку до одной сдачи нельзя, весь её смысл в СРАВНЕНИИ двух.
   */
  it('и сжатое окно не снимает защиту от фриза: гейт от него не зависит', { timeout: 60_000 }, async () => {
    S().startChallenge('c1-tandem-cheap');
    S().setRunWindow(0, 100);
    await S().submitChallenge();
    // вердикт получен на СВОЁМ окне — тот же, что и при любом окне конструктора
    expect(S().challengeResult).not.toBeNull();
    const passRate = S().challengeResult!.passRate;
    S().setRunWindow(0, 30_000);
    await S().submitChallenge();
    expect(S().challengeResult!.passRate).toBe(passRate);
  });
});

describe('🔴 РЕВЬЮ-2 (BLOCKER): окно защищено у ВСЕХ длинных операций, а не у run()', () => {
  beforeEach(toDefaults);

  /**
   * Прежний гард смотрел только на `running`, а долгих операций три. Замок
   * поэтому проверяет ИНВАРИАНТ — «результат, посчитанный на другом окне, в стор
   * не ложится», — а не конкретный флаг: путь, который завтра забудет выставить
   * свой флаг, обязан всё равно упереться в проверку на выходе.
   */
  it('кривая: смена окна во время расчёта — сеттер отвергнут', { timeout: 120_000 }, async () => {
    const p = S().buildCurve('S1');
    expect(S().curveRunning).toBe(true);   // сцена не вырождена: расчёт правда идёт
    S().setRunWindow(3_000, 10_000);
    const msgWhileBusy = S().message;
    await p;
    expect(msgWhileBusy).toContain('Идёт расчёт');
    expect(S().warmup).toBe(1_000);        // окно не сдвинулось
    expect(S().curve).not.toBeNull();      // а расчёт состоялся честно
  });

  it('артефакт решения: то же самое', { timeout: 120_000 }, async () => {
    await S().run(); // артефакту нужен посчитанный прогон, иначе он не стартует
    const p = S().buildDecisionArtifact();
    expect(S().decisionRunning, 'сцена вырождена: артефакт не начался').toBe(true);
    S().setRunWindow(4_000, 12_000);
    const msgWhileBusy = S().message;
    await p;
    expect(msgWhileBusy).toContain('Идёт расчёт');
    expect(S().warmup).toBe(1_000);
  });

  it('🔴 проверка НА ВЫХОДЕ ловит путь, который не выставил флаг', { timeout: 120_000 }, async () => {
    // имитируем «забытый флаг»: меняем окно напрямую в сторе во время расчёта,
    // минуя setRunWindow — ровно так поведёт себя будущая операция без гарда
    const p = S().buildCurve('S1');
    useSandboxStore.setState({ warmup: 3_000, horizon: 10_000 });
    await p;
    expect(S().curve).toBeNull();          // результат чужого окна НЕ лёг
    expect(S().message).toContain('Окно прогона изменилось');
  });
});

describe('🔴 РЕВЬЮ-2 (MED): «мерить не на чем» переживает следующий клик', () => {
  beforeEach(toDefaults);

  it('признак едет с РЕЗУЛЬТАТОМ, а не только в статус-строке', { timeout: 120_000 }, async () => {
    S().setSource({ lambda: 0.01 });
    S().setRunWindow(0, 100);
    await S().run();

    const scarce = S().result!.scarce;
    expect(scarce).not.toBeNull();
    expect(scarce!.observed).toBeGreaterThanOrEqual(0);
    expect(scarce!.perReplication).toBeLessThan(scarce!.threshold);
    expect(S().message).toContain('Мерить не на чем');

    // 🔴 репро ревью: соседняя кнопка перетирает сообщение своим
    await S().buildCurve('S1');
    expect(S().message).not.toContain('Мерить не на чем'); // сообщение действительно ушло
    expect(S().result!.scarce).not.toBeNull();             // а признак остался при данных
  });

  it('на честном прогоне признака НЕТ — предупреждение не должно стать фоном', async () => {
    await S().run();
    expect(S().result!.scarce).toBeNull();
    expect(S().message).toContain('✅ Прогон готов');
  });
});

describe('🔴 РЕВЬЮ-2 (HIGH): сдача челленджа не блокируется окном конструктора', () => {
  beforeEach(toDefaults);

  it('растянутое окно не гасит кнопку: бюджет считается по СДАЧНОМУ окну', { timeout: 120_000 }, async () => {
    S().startChallenge('c1-tandem-cheap');
    // ревьюер замерил: при R=50 кнопка гасла с горизонта ≈25 040
    S().setReplications(50);
    S().setRunWindow(1_000, 30_000);

    // то, что читает кнопка: ошибки по окну СДАЧИ, а не конструктора
    const forSubmit = validateSandbox(S().net, {
      horizon: CHALLENGE_RUN.horizon, replications: CHALLENGES[0]!.hiddenSeeds,
    }).filter((i) => i.severity === 'error');
    expect(forSubmit).toHaveLength(0);

    // а окно конструктора при этом действительно тяжёлое — сцена не вырождена
    const forBuilder = S().issues.filter((i) => i.severity === 'error');
    expect(forBuilder.length).toBeGreaterThan(0);

    // и сама сдача проходит
    await S().submitChallenge();
    expect(S().challengeResult).not.toBeNull();
  });
});

describe('🔴 ХВОСТ-1: у гейта и у формы РАЗНЫЕ знаменатели, и это сказано', () => {
  beforeEach(toDefaults);

  it('репро ревью: 101 наблюдение на 50 реплик — форма считается, средние шумны', { timeout: 120_000 }, async () => {
    S().setSource({ lambda: 0.02 });
    S().setReplications(50);
    S().setRunWindow(0, 110);
    await S().run();

    const r = S().result!;
    expect(r.scarce).not.toBeNull();
    expect(r.scarce!.perReplication).toBeLessThan(MIN_OBSERVATIONS); // гейт сработал
    // а объединённая выборка при этом НЕ горстка — и признак это различает
    expect(r.scarce!.observed).toBeGreaterThan(MIN_OBSERVATIONS);
    expect(r.scarce!.affects).toBe('per-replication');
    // панель распределения действительно построила форму по пулу
    expect(r.leadDist.n).toBe(r.scarce!.observed);
  });

  it('когда мало И в пуле — приговор общий', async () => {
    S().setSource({ lambda: 0.001 });
    S().setRunWindow(0, 100);
    await S().run();
    expect(S().result!.scarce!.affects).toBe('both');
  });
});

describe('🔴 ХВОСТ-2: у станции есть свой знаменатель', () => {
  beforeEach(toDefaults);

  it('репро ревью: редкий маршрут — 🔴 мало наблюдений, а не «тут не ждут»', { timeout: 120_000 }, async () => {
    // SRC → MAIN → (0.1 %) RARE: узел с горсткой заявок при тысячах на главном
    const main = S().net.stations[0]!;
    S().addBranch(main.id);                    // ветка 50/50…
    const rare = S().net.stations.find((x) => x.id !== main.id)!;
    const toRare = S().net.stations.find((x) => x.id === main.id)!
      .out.findIndex((e) => e.to === rare.id);
    S().setEdge(main.id, toRare, { prob: 0.001 });   // …становится редким маршрутом
    const toSink = S().net.stations.find((x) => x.id === main.id)!
      .out.findIndex((e) => e.to !== rare.id);
    S().setEdge(main.id, toSink, { prob: 0.999 });
    await S().run();

    const st = S().result!.perStation.find((x) => x.id === rare!.id)!;
    const mainSt = S().result!.perStation.find((x) => x.id === main!.id)!;
    expect(mainSt.served).toBeGreaterThan(1_000);   // сцена не вырождена
    /**
     * 🔴 РЕВЬЮ-3: ПРЕЖНИЙ ЗАМОК БЫЛ МЯГКИМ — «меньше 60». Он проходил и при
     * пороге, который на этой сцене НЕ СРАБАТЫВАЕТ: замер дал 7.4 обслуженных
     * при пороге 3, и пометка «⚠ мало» молчала. Теперь требуется именно
     * СРАБАТЫВАНИЕ на сцене, ради которой пометка сделана.
     */
    expect(st.served).toBeLessThan(STATION_TAIL_MIN);        // пометка загорается
    expect(mainSt.served).toBeGreaterThan(STATION_TAIL_MIN); // а на главной — нет
    // глобальный признак молчит — прогон в целом богатый, и в этом суть находки
    expect(S().result!.scarce).toBeNull();
  });

  it('на обычной станции число обслуженных есть и оно большое', async () => {
    await S().run();
    for (const st of S().result!.perStation) {
      expect(Number.isFinite(st.served)).toBe(true);
      expect(st.served).toBeGreaterThan(MIN_OBSERVATIONS);
    }
  });
});
