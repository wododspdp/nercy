import type { Problem } from '@ops/tasks';
import { buildProblem } from './problem-oracle.js';

/**
 * Problem bank for the theory minimum. Every problem is a full STATEMENT: context
 * (legend), inputs (given), goal. The TAKEAWAY is the author's draft, edited by
 * the owner (for traps: "unsolvable → revisit the goal"). It is shown after the
 * answer.
 *
 *  - VALUE problems: the reference is filled in by the oracle (the engine), not
 *    the author — an invariant.
 *  - CHOICE applicability traps: curated and accepted by the owner (10, 2 per block).
 */

const RAW_VALUE: unknown[] = [
  // ── little ────────────────────────────────────────────────────────────
  {
    id: 'g-little-1', block: 'little',
    context: 'Кофейня утром: поток гостей стабилен, одна стойка выдачи.',
    statement: 'M/M/1: λ={lambda}, μ={mu}.', goal: 'Найди среднее число гостей в системе L.',
    given: { lambda: 0.5, mu: 1 },
    vary: { lambda: { min: 0.3, max: 0.9, step: 0.05 }, mu: { min: 1, max: 2, step: 0.5 } },
    ask: { kind: 'value', expr: 'mm1.L' },
    takeaway: 'L=ρ/(1−ρ) растёт нелинейно: к ρ→1 число в системе взрывается.',
    principleTags: ['little'], syllabusTags: ['hs-ch7'],
  },
  {
    id: 'g-little-2', block: 'little',
    context: 'Агентство: заявки идут потоком, известно среднее время «под ключ».',
    statement: 'λ={lambda} заявки/ч, среднее время в системе W={W} ч.', goal: 'Найди L (закон Литтла).',
    given: { lambda: 2, W: 3 },
    vary: { lambda: { min: 1, max: 5, step: 0.5 }, W: { min: 1, max: 8, step: 0.5 } },
    ask: { kind: 'value', expr: 'little.L' },
    takeaway: 'L=λ·W связывает поток и время БЕЗ модели очереди — работает на любой стационарной системе.',
    principleTags: ['little'], syllabusTags: ['hs-ch7'],
  },
  {
    id: 'g-little-3', block: 'little',
    context: 'Ручная сверка: загрузка высокая, копится очередь.',
    statement: 'M/M/1: λ={lambda}, μ=1.', goal: 'Найди среднюю длину очереди Lq.',
    given: { lambda: 0.8, mu: 1 },
    vary: { lambda: { min: 0.6, max: 0.92, step: 0.02 } },
    ask: { kind: 'value', expr: 'mm1.Lq' },
    takeaway: 'Lq=ρ²/(1−ρ): очередь без обслуживаемого. Разница L−Lq=ρ = среднее занятых серверов.',
    principleTags: ['little'], syllabusTags: ['hs-ch7'],
  },
  // ── kingman ───────────────────────────────────────────────────────────
  {
    id: 'g-kingman-1', block: 'kingman',
    context: 'Платёжный шлюз у кромки перегруза в пик продаж билетов.',
    statement: 'M/M/1: λ=0.9, μ=1.', goal: 'Найди ожидание в очереди Wq.',
    given: { lambda: 0.9, mu: 1 }, ask: { kind: 'value', expr: 'mm1.Wq' },
    takeaway: 'Wq=ρ/(μ−λ): у кромки (ρ=0.9) ожидание в разы больше сервиса — сигнал добавить мощность.',
    principleTags: ['kingman'], syllabusTags: ['hs-ch8'],
  },
  {
    id: 'g-kingman-2', block: 'kingman',
    context: 'Оценка ожидания через VUT-уравнение (Kingman) для маркова.',
    statement: 'ρ=0.8, Ca²=1, Cs²=1, τ=1.', goal: 'Найди Wq (Kingman).',
    given: { rho: 0.8, ca2: 1, cs2: 1, tau: 1 }, ask: { kind: 'value', expr: 'kingman.Wq' },
    takeaway: 'При Ca²=Cs²=1 Kingman совпадает с M/M/1 точно. Множитель (Ca²+Cs²)/2 = вклад вариабельности.',
    principleTags: ['kingman'], syllabusTags: ['hs-ch8'],
  },
  {
    id: 'g-kingman-3', block: 'kingman',
    context: 'Низкая вариабельность сервиса (почти регулярный процесс).',
    statement: 'ρ=0.7, Ca²=1, Cs²=0.25, τ=1.', goal: 'Найди Wq (Kingman).',
    given: { rho: 0.7, ca2: 1, cs2: 0.25, tau: 1 }, ask: { kind: 'value', expr: 'kingman.Wq' },
    takeaway: 'Снижение Cs² режет ожидание: (Ca²+Cs²)/2 падает. Вариабельность — рычаг не хуже мощности.',
    principleTags: ['kingman', 'variability'], syllabusTags: ['hs-ch8'],
  },
  // ── pooling ───────────────────────────────────────────────────────────
  {
    id: 'g-pooling-1', block: 'pooling',
    context: 'Выбор: два раздельных окна (λ=0.6 каждое, μ=1) или общий пул M/M/2.',
    statement: 'Сравни ожидание: пул vs раздельно.', goal: 'Найди отношение Wq_пул / Wq_раздельно.',
    given: { lambda: 0.6, mu: 1, m: 2 }, ask: { kind: 'value', expr: 'pooling.ratio' },
    takeaway: 'Отношение < 1: общий пул при равной загрузке режет ожидание (экономия на объединении дисперсии).',
    principleTags: ['pooling'], syllabusTags: ['cachon-terwiesch'],
  },
  {
    id: 'g-pooling-2', block: 'pooling',
    context: 'Ретейнер-очередь обслуживается общей командой из 2 человек.',
    statement: 'Пул M/M/2: λ=1.2, μ=1 (на сервер), c=2.', goal: 'Найди ожидание Wq.',
    given: { lambda: 1.2, mu: 1, c: 2 }, ask: { kind: 'value', expr: 'mmc.Wq' },
    takeaway: 'Wq=P(wait)/(cμ−λ). Общая очередь к c серверам эффективнее c отдельных M/M/1.',
    principleTags: ['pooling'], syllabusTags: ['cachon-terwiesch'],
  },
  {
    id: 'g-pooling-3', block: 'pooling',
    context: 'Кол-центр: сколько звонков попадёт в ожидание при 2 операторах.',
    statement: 'Offered load a=1.2 эрланга, c=2.', goal: 'Найди P(Wq>0) (Erlang C).',
    given: { a: 1.2, c: 2 }, ask: { kind: 'value', expr: 'erlangC' },
    takeaway: 'Erlang C = доля заявок, попавших в очередь. Основа расчёта числа операторов под SLA.',
    principleTags: ['pooling'], syllabusTags: ['cachon-terwiesch'],
  },
  // ── buffer ────────────────────────────────────────────────────────────
  {
    id: 'g-buffer-1', block: 'buffer',
    context: 'Приёмный покой с ограниченным числом мест: при заполнении отказ.',
    statement: 'M/M/1/K с потерями: λ=0.5, μ=1, K=3.', goal: 'Найди вероятность потери pK.',
    given: { lambda: 0.5, mu: 1, K: 3 }, ask: { kind: 'value', expr: 'mm1k.pK' },
    takeaway: 'pK = доля отказов из-за конечной ёмкости. Растёт с ρ и падает с K.',
    principleTags: ['buffer'], syllabusTags: ['hs-ch9'],
  },
  {
    id: 'g-buffer-2', block: 'buffer',
    context: 'Перегруженный узел с буфером: часть входа теряется, остальное проходит.',
    statement: 'λ=1.2, μ=1, K=5 (ρ=1.2).', goal: 'Найди эффективный throughput.',
    given: { lambda: 1.2, mu: 1, K: 5 }, ask: { kind: 'value', expr: 'mm1k.throughput' },
    takeaway: 'Даже при ρ>1 конечная система стабильна: throughput=μ(1−p0)≤μ. Потолок — мощность сервера.',
    principleTags: ['buffer'], syllabusTags: ['hs-ch9'],
  },
  {
    id: 'g-buffer-3', block: 'buffer',
    context: 'Критическая загрузка ровно на пределе (приход = сервис).',
    statement: 'ρ=1: λ=1, μ=1, K=4.', goal: 'Найди вероятность полной системы pK.',
    given: { lambda: 1, mu: 1, K: 4 }, ask: { kind: 'value', expr: 'mm1k.pK' },
    takeaway: 'При ρ=1 состояния равновероятны: pK=1/(K+1). Особый случай — формула ρ^K/… вырождается.',
    principleTags: ['buffer'], syllabusTags: ['hs-ch9'],
  },
  // ── toc ───────────────────────────────────────────────────────────────
  {
    id: 'g-toc-1', block: 'toc',
    context: 'Линия с явным узким местом и конечной ёмкостью перед ним.',
    statement: 'λ=2, μ=1, K=3.', goal: 'Найди throughput (потолок узкого места).',
    given: { lambda: 2, mu: 1, K: 3 }, ask: { kind: 'value', expr: 'mm1k.throughput' },
    takeaway: 'Throughput упирается в узкое место, не в приход. Лишний вход копит очередь/потери.',
    principleTags: ['toc'], syllabusTags: ['goldratt-goal'],
  },
  {
    id: 'g-toc-2', block: 'toc',
    context: 'Поток подаётся с запасом на узкое место с буфером K=4.',
    statement: 'λ=1.5, μ=1, K=4.', goal: 'Найди throughput системы.',
    given: { lambda: 1.5, mu: 1, K: 4 }, ask: { kind: 'value', expr: 'mm1k.throughput' },
    takeaway: 'Подчинение узкому месту: система выдаёт ≈μ_bottleneck; перекорм входом не помогает.',
    principleTags: ['toc'], syllabusTags: ['goldratt-goal'],
  },
  {
    id: 'g-toc-3', block: 'toc',
    context: 'Узкое место усилили вторым сервером — стало ли легче ожидание.',
    statement: 'λ=1.5, μ=1, c=2 на узком месте.', goal: 'Найди ожидание Wq.',
    given: { lambda: 1.5, mu: 1, c: 2 }, ask: { kind: 'value', expr: 'mmc.Wq' },
    takeaway: 'Расшивка узкого места (c=2) роняет ρ с 1.5 до 0.75 → очередь конечна. Инвестируй в горлышко.',
    principleTags: ['toc'], syllabusTags: ['goldratt-goal'],
  },

  // ── EXTRA TEMPLATES (repetition without fresh structures degenerates into
  //    recognition: "ah, this is the coffee shop one"). Every problem is a DIFFERENT
  //    facet of the topic, not the same numbers: inverse direction, losses, multi-server, turnover.
  {
    id: 'g-little-4', block: 'little',
    context: 'Склад отгрузок: считаем не длину очереди, а время оборота заявки.',
    statement: 'M/M/1: λ={lambda} заявок/ч, μ={mu} заявок/ч.',
    goal: 'Сколько времени заявка проводит в системе целиком (W)?',
    given: { lambda: 3, mu: 4 },
    vary: { lambda: { min: 2, max: 3.6, step: 0.2 }, mu: { min: 4, max: 5, step: 0.5 } },
    ask: { kind: 'value', expr: 'mm1.W' },
    takeaway: 'W — полное время в системе (ожидание + обслуживание), а не «скорость». Через Литтла отсюда сразу получается L = λ·W — время оборота и запас связаны жёстко.',
    principleTags: ['little'], syllabusTags: ['hs-ch7'],
  },
  {
    id: 'g-little-5', block: 'little',
    context: 'Приёмная с ограниченным холлом: кто не поместился — уходит.',
    statement: 'M/M/1/K: λ={lambda}, μ=1, вместимость K={K}.',
    goal: 'Найди фактическую пропускную способность (throughput).',
    given: { lambda: 1.6, mu: 1, K: 2 },
    // The former grid fell into the low-loss zone, where throughput ≈ λ and the
    // naive answer "what came in went out" passed the ±10% tolerance —
    // the problem credited exactly the misconception it targets.
    // The range was chosen NUMERICALLY (not by eye): 27 live instances out of 35,
    // 27 distinct answers, zero leakage of the naive answer.
    vary: { lambda: { min: 1.2, max: 2.4, step: 0.2 }, K: { min: 1, max: 5, step: 1 } },
    ask: { kind: 'value', expr: 'mm1k.throughput' },
    takeaway: 'При потерях в Литтла подставляется λ_eff = throughput, а не входной λ. Иначе L завышен.',
    principleTags: ['little', 'buffer'], syllabusTags: ['hs-ch7'],
  },
  {
    id: 'g-kingman-4', block: 'kingman',
    context: 'Три оператора на общей очереди в пиковый час.',
    statement: 'M/M/c: λ={lambda}, μ=1, c=3.',
    goal: 'Найди среднее ожидание в очереди Wq.',
    given: { lambda: 2.4, mu: 1, c: 3 },
    // c=3 and its own λ zone — otherwise the problem repeats g-toc-3 (λ=1.5, c=2) numerically
    vary: { lambda: { min: 2, max: 2.8, step: 0.1 } },
    ask: { kind: 'value', expr: 'mmc.Wq' },
    takeaway: 'При том же ρ ожидание падает с ростом числа серверов: три поста при ρ=0.8 держат заметно меньшую очередь, чем один при ρ=0.8. Масштаб сам работает буфером.',
    principleTags: ['kingman', 'pooling'], syllabusTags: ['hs-ch8'],
  },
  {
    id: 'g-kingman-5', block: 'kingman',
    context: 'Тот же поток, но обслуживание стало РОВНЕЕ (регламент, шаблоны).',
    statement: 'ρ={rho}, Ca²=1, Cs²={cs2}, τ=1.',
    goal: 'Найди Wq по Кингману.',
    given: { rho: 0.8, ca2: 1, cs2: 0.25, tau: 1 },
    // cs2 strictly < 1: at Cs²=1 service is exactly exponential and the legend "it became SMOOTHER" is false
    vary: { rho: { min: 0.6, max: 0.9, step: 0.05 }, cs2: { min: 0.1, max: 0.7, step: 0.1 } },
    ask: { kind: 'value', expr: 'kingman.Wq' },
    takeaway: 'Wq линейна по Cs²: наклон (ρ/(1−ρ))·τ/2 постоянен. Но ОТНОСИТЕЛЬНОЕ снижение меньше — Ca² остаётся в сумме, поэтому Cs² 1→0.5 режет ожидание на четверть, а не вдвое.',
    principleTags: ['kingman', 'variability'], syllabusTags: ['hs-ch8'],
  },
  {
    id: 'g-pooling-4', block: 'pooling',
    context: 'Вопрос перед реорганизацией: объединять очереди или оставить раздельные.',
    statement: 'На каждого из m={m} операторов идёт λ={lambda}, μ=1.',
    goal: 'Найди отношение Wq_пул / Wq_раздельно (число < 1 = выигрыш пула).',
    given: { lambda: 0.7, mu: 1, m: 2 },
    vary: { lambda: { min: 0.5, max: 0.85, step: 0.05 }, m: { min: 2, max: 4, step: 1 } },
    ask: { kind: 'value', expr: 'pooling.ratio' },
    takeaway: 'Выигрыш пула растёт с числом объединяемых каналов и с загрузкой — но не отменяет ρ<1.',
    principleTags: ['pooling'], syllabusTags: ['hs-ch8'],
  },
  {
    id: 'g-pooling-5', block: 'pooling',
    context: 'Кол-центр: сколько звонков вообще будет ждать, а не попадёт сразу.',
    statement: 'Предложенная нагрузка a={a} эрланг, агентов c={c}.',
    goal: 'Найди вероятность ожидания (Erlang C).',
    given: { a: 3, c: 5 },
    // a is noticeably below c, but not so much that P(wait) drops to 10⁻⁴:
    // such an Erlang tail cannot be computed by hand to 10%, and the legend loses its point
    vary: { a: { min: 2.5, max: 4.5, step: 0.5 }, c: { min: 3, max: 5, step: 1 } },
    ask: { kind: 'value', expr: 'erlangC' },
    takeaway: 'Erlang C отвечает «будет ли ждать», а не «сколько». Для SLA нужны обе величины.',
    principleTags: ['pooling', 'kingman'], syllabusTags: ['hs-ch8'],
  },
  {
    id: 'g-buffer-4', block: 'buffer',
    context: 'Холл приёмной: сколько клиентов разворачивается из-за нехватки мест.',
    statement: 'M/M/1/K: λ={lambda}, μ=1, K={K}.',
    goal: 'Найди долю потерянных (вероятность блокировки pK).',
    given: { lambda: 0.9, mu: 1, K: 4 },
    vary: { lambda: { min: 0.7, max: 1.3, step: 0.1 }, K: { min: 3, max: 7, step: 1 } },
    ask: { kind: 'value', expr: 'mm1k.pK' },
    takeaway: 'Буфер не лечит дефицит мощности: при ρ≥1 потери остаются, растёт лишь ожидание выживших.',
    principleTags: ['buffer'], syllabusTags: ['hs-ch8'],
  },
  {
    id: 'g-buffer-5', block: 'buffer',
    context: 'Холл без ограничения: очередь копится, никого не разворачивают.',
    statement: 'M/M/1 без ограничения ёмкости: λ={lambda}, μ=1.',
    goal: 'Найди среднюю длину очереди Lq.',
    given: { lambda: 0.9, mu: 1 },
    // step 0.02 instead of 0.05: with the former grid the anti-memorization filter left 4 instances
    vary: { lambda: { min: 0.7, max: 0.96, step: 0.02 } },
    ask: { kind: 'value', expr: 'mm1.Lq' },
    takeaway: 'Без ограничения ёмкости очередь конечна лишь при ρ<1 и растёт как ρ²/(1−ρ). Конечный холл обрезает этот хвост, но платит потерями — выбор не «лучше/хуже», а чем платить.',
    principleTags: ['buffer'], syllabusTags: ['hs-ch8'],
  },
  {
    id: 'g-toc-4', block: 'toc',
    context: 'Линия из двух узлов: первый быстрый, второй медленный.',
    statement: 'На узком месте λ={lambda}, μ=1, c=2.',
    goal: 'Найди длину очереди перед узким местом (Lq).',
    given: { lambda: 1.6, mu: 1, c: 2 },
    vary: { lambda: { min: 1.2, max: 1.9, step: 0.1 } },
    ask: { kind: 'value', expr: 'mmc.Lq' },
    takeaway: 'Очередь копится ПЕРЕД ограничением. Ищи запас там, где он растёт, — это и есть указатель на горлышко.',
    principleTags: ['toc'], syllabusTags: ['goldratt-goal'],
  },
  {
    id: 'g-toc-5', block: 'toc',
    context: 'Ограничение работает в одиночку, без второго поста — сколько ждёт заявка.',
    statement: 'Одиночное узкое место: λ={lambda}, μ=1.',
    goal: 'Найди ожидание перед ограничением Wq.',
    given: { lambda: 0.85, mu: 1 },
    vary: { lambda: { min: 0.7, max: 0.95, step: 0.05 } },
    ask: { kind: 'value', expr: 'mm1.Wq' },
    takeaway: 'Ожидание перед ограничением взрывается как ρ/(μ−λ): к ρ→1 каждый процент загрузки дороже предыдущего. Сравни с той же станцией на двух постах (задача выше) — вот цена защитной мощности.',
    principleTags: ['toc', 'kingman'], syllabusTags: ['goldratt-goal'],
  },
];

// ── Applicability TRAPS (choice, accepted by the owner; 2 per block) ─────────
const RAW_TRAPS: unknown[] = [
  {
    id: 't-little-1', block: 'little', trap: true,
    context: 'Очередь на ручную сверку растёт весь день — приходит больше, чем успевают.',
    statement: 'λ=2/ч > μ=1.5/ч. Хотят оценить L через L=λ·W со средним W.',
    goal: 'Применим ли закон Литтла со стационарным W?',
    given: { lambda: 2, mu: 1.5 },
    ask: { kind: 'choice', options: ['L=λW со средним W', 'неприменимо — нет стационарного W (система растёт)', 'L=∞ автоматически'] },
    answer: { choice: 1, toleranceRule: 'exact' },
    takeaway: 'Литтл требует стационарности. При λ>μ стационарного среднего нет — сначала подними μ / сократи λ, ИЛИ смени цель (мерь throughput, не L).',
    principleTags: ['little'], syllabusTags: ['hs-ch7'],
  },
  {
    id: 't-little-2', block: 'little', trap: true,
    context: 'Шлюз с конечной ёмкостью: при заполнении заявки отклоняются (доля pK теряется).',
    statement: 'Считают L=λ·W. Вопрос — какое λ подставлять.',
    goal: 'Входное λ или эффективное?',
    given: { lambda: 1.2, pK: 0.1 },
    ask: { kind: 'choice', options: ['входное λ', 'эффективное λ(1−pK) — принятый поток', 'μ'] },
    answer: { choice: 1, toleranceRule: 'exact' },
    takeaway: 'В системе с потерями Литтл работает по ПРИНЯТОМУ потоку λ_eff=λ(1−pK). Взял входное — завысил L.',
    principleTags: ['little'], syllabusTags: ['hs-ch7'],
  },
  {
    id: 't-kingman-1', block: 'kingman', trap: true,
    context: 'Платёжный шлюз перегружен: приходит чуть больше, чем сервер тянет.',
    statement: 'ρ=λ/μ=1.05. Хотят Wq=ρ/(μ−λ).',
    goal: 'Применима ли формула M/M/1?',
    given: { lambda: 2.1, mu: 2 },
    ask: { kind: 'choice', options: ['Wq=21', 'Wq отрицателен → 0', 'неприменимо: ρ≥1, нестационарно'] },
    answer: { choice: 2, toleranceRule: 'exact' },
    takeaway: 'M/M/1 определена только при ρ<1. При ρ≥1 очередь растёт неограниченно — цель недостижима, нужна доп. мощность или снижение λ.',
    principleTags: ['kingman'], syllabusTags: ['hs-ch8'],
  },
  {
    id: 't-kingman-2', block: 'kingman', trap: true,
    context: 'Ручной разбор: и приход, и сервис заметно варьируют.',
    statement: 'G/G/1, Ca²=0.5, Cs²=2, ρ=0.85. Посчитали Wq по Кингману.',
    goal: 'Это точное значение или оценка?',
    given: { ca2: 0.5, cs2: 2, rho: 0.85 },
    ask: { kind: 'choice', options: ['точное', 'аппроксимация — точен лишь при Ca²=1 (M/G/1)', 'формула неверна'] },
    answer: { choice: 1, toleranceRule: 'exact' },
    takeaway: 'Kingman (VUT) — АППРОКСИМАЦИЯ для G/G/1, точная только при пуассоновском входе (Ca²=1). Ошибка растёт к ρ→1 — сверяй с симуляцией.',
    principleTags: ['kingman'], syllabusTags: ['hs-ch8'],
  },
  {
    id: 't-pooling-1', block: 'pooling', trap: true,
    context: 'Предлагают слить все клиентские очереди в один общий пул.',
    statement: 'Утверждают: объединение очередей ВСЕГДА сокращает ожидание.',
    goal: 'Верно ли «пул всегда выгоден»?',
    given: { lambda: 0.6, mu: 1, m: 2 },
    ask: { kind: 'choice', options: ['да, всегда', 'нет — теряется специализация/приоритеты, разнородность вредит', 'только при ρ<0.5'] },
    answer: { choice: 1, toleranceRule: 'exact' },
    takeaway: 'Пулинг режет ожидание при ОДНОРОДНЫХ требованиях. При разной специализации/приоритетах общий пул может ухудшить ключевые классы — взвесь, а не применяй вслепую.',
    principleTags: ['pooling'], syllabusTags: ['cachon-terwiesch'],
  },
  {
    id: 't-pooling-2', block: 'pooling', trap: true,
    context: 'Оценивают P(ожидания) в пуле из 2 серверов при высоком спросе.',
    statement: 'λ=2.1, μ=1, c=2 → ρ=1.05. Применяют Erlang C.',
    goal: 'Применима ли Erlang C?',
    given: { lambda: 2.1, mu: 1, c: 2 },
    ask: { kind: 'choice', options: ['да', 'неприменимо: ρ≥1 (нестационарно)', 'P=1 тривиально'] },
    answer: { choice: 1, toleranceRule: 'exact' },
    takeaway: 'Erlang C (M/M/c) требует ρ=λ/(cμ)<1. При ρ≥1 нужен ещё сервер или конечная модель с потерями (Erlang B / M/M/c/K).',
    principleTags: ['pooling'], syllabusTags: ['cachon-terwiesch'],
  },
  {
    id: 't-buffer-1', block: 'buffer', trap: true,
    context: 'Чтобы поднять пропускную способность, хотят просто увеличить буфер.',
    statement: 'Растим ёмкость K. Вопрос — что с throughput.',
    goal: 'Как ведёт себя throughput при росте K?',
    given: { lambda: 1.2, mu: 1, K: 5 },
    ask: { kind: 'choice', options: ['растёт без предела', 'растёт, но упирается в μ и раздувает lead time/WIP', 'не меняется'] },
    answer: { choice: 1, toleranceRule: 'exact' },
    takeaway: 'Буфер не «бесплатный»: throughput насыщается к μ(1−p0)≤μ, а рост K раздувает WIP и время (Литтл). Расшивай мощность, не буфер.',
    principleTags: ['buffer'], syllabusTags: ['hs-ch9'],
  },
  {
    id: 't-buffer-2', block: 'buffer', trap: true,
    context: 'Станция с одним местом: пока обслуживается один, новый отклоняется.',
    statement: 'M/M/1/K при K=1. Это обычная M/M/1?',
    goal: 'Совпадает ли с бесконечной M/M/1?',
    given: { lambda: 0.8, mu: 1, K: 1 },
    ask: { kind: 'choice', options: ['да', 'нет — M/M/1/1 = система с потерями (Erlang B)', 'нет — M/D/1'] },
    answer: { choice: 1, toleranceRule: 'exact' },
    takeaway: 'Конечная ёмкость ≠ бесконечная очередь. K=1 → потери (Erlang B); формулы M/M/1 (беск. очередь) не применяются.',
    principleTags: ['buffer'], syllabusTags: ['hs-ch9'],
  },
  {
    id: 't-toc-1', block: 'toc', trap: true,
    context: 'Команда ускорила быстрый участок, не трогая узкое место.',
    statement: 'Ускорили НЕ-узкое место (μ_other 3→4). Узкое место μ=1.',
    goal: 'Вырос ли throughput системы?',
    given: { muBottleneck: 1, muOther: 3 },
    ask: { kind: 'choice', options: ['да, вырос', 'нет — throughput задаёт узкое место (ToC)', 'вырос вдвое'] },
    answer: { choice: 1, toleranceRule: 'exact' },
    takeaway: 'Локальная оптимизация не-горлышка не поднимает системный throughput. По ToC улучшай ТОЛЬКО узкое место (или подчини ему остальных).',
    principleTags: ['toc'], syllabusTags: ['goldratt-goal'],
  },
  {
    id: 't-toc-2', block: 'toc', trap: true,
    context: 'Узкое место тянет 1 заявку/ед., а на вход валит 2.',
    statement: 'μ_bottleneck=1, λ=2. Утверждают throughput=λ=2.',
    goal: 'Чему равен throughput системы?',
    given: { lambda: 2, muBottleneck: 1 },
    ask: { kind: 'choice', options: ['да, =λ=2', 'нет, ≤μ узкого места =1 (кэп)', '=1.5'] },
    answer: { choice: 1, toleranceRule: 'exact' },
    takeaway: 'Throughput ограничен узким местом: ≤μ_bottleneck. Лишний вход лишь копит очередь/потери, не поднимает выход.',
    principleTags: ['toc'], syllabusTags: ['goldratt-goal'],
  },
];

// ── Problem set: Statistics (sample) + Newsvendor (given) ────────────────
const RAW_STATS: unknown[] = [
  {
    id: 's-stat-1', block: 'statistics',
    context: 'Замерили 5 времён обслуживания.',
    statement: 'Выборка: 2, 4, 6, 8, 10.', goal: 'Найди выборочное среднее x̄.',
    given: {}, sample: [2, 4, 6, 8, 10], ask: { kind: 'value', expr: 'stats.mean' },
    takeaway: 'x̄ = Σx/n — точечная оценка среднего. Её неопределённость меряет SE (см. далее).',
    principleTags: ['statistics'], syllabusTags: ['mit-18.05'],
  },
  {
    id: 's-stat-2', block: 'statistics',
    context: 'Та же выборка времён.',
    statement: 'Выборка: 2, 4, 6, 8, 10.', goal: 'Найди выборочное СКО s (делитель n−1).',
    given: {}, sample: [2, 4, 6, 8, 10], ask: { kind: 'value', expr: 'stats.sampleSd' },
    takeaway: 'Несмещённая дисперсия делит на n−1. s=√10≈3.162 — разброс, не ошибка среднего.',
    principleTags: ['statistics'], syllabusTags: ['mit-18.05'],
  },
  {
    id: 's-stat-3', block: 'statistics',
    context: 'Оценка точности среднего по выборке.',
    statement: 'Выборка: 10, 12, 14, 16, 18.', goal: 'Найди стандартную ошибку среднего SE=s/√n.',
    given: {}, sample: [10, 12, 14, 16, 18], ask: { kind: 'value', expr: 'stats.seMean' },
    takeaway: 'SE=s/√n падает как √n: вчетверо больше данных → вдвое точнее среднее.',
    principleTags: ['statistics'], syllabusTags: ['mit-18.05'],
  },
];

const RAW_NEWSVENDOR: unknown[] = [
  {
    id: 's-nv-1', block: 'newsvendor',
    context: 'Заказ скоропорта: недобор дороже перебора.',
    statement: 'Cu=80 (недобор), Co=20 (перебор).', goal: 'Найди критический фрактиль Cu/(Cu+Co).',
    given: { cu: 80, co: 20 }, ask: { kind: 'value', expr: 'newsvendor.criticalFractile' },
    takeaway: 'CR=0.8 → заказывай на 80-й перцентиль спроса. Асимметрия издержек двигает заказ.',
    principleTags: ['newsvendor'], syllabusTags: ['cachon-terwiesch'],
  },
  {
    id: 's-nv-2', block: 'newsvendor',
    context: 'Спрос ~ Normal(μ=100, σ=20). Cu=3, Co=1.',
    statement: 'μ=100, σ=20, Cu=3, Co=1 (CR=0.75).', goal: 'Найди оптимальный заказ Q*.',
    given: { mu: 100, sigma: 20, cu: 3, co: 1 }, ask: { kind: 'value', expr: 'newsvendor.Q' },
    takeaway: 'Q*=μ+z·σ, z=Φ⁻¹(CR)=Φ⁻¹(0.75)≈0.674 → Q*≈113.5. Больше μ, т.к. CR>0.5.',
    principleTags: ['newsvendor'], syllabusTags: ['cachon-terwiesch'],
  },
  {
    id: 's-nv-3', block: 'newsvendor',
    context: 'Партия: спрос D=1000/год, заказ K=10, хранение h=2.',
    statement: 'D=1000, K=10, h=2.', goal: 'Найди экономичный размер заказа EOQ.',
    given: { D: 1000, K: 10, h: 2 }, ask: { kind: 'value', expr: 'eoq' },
    takeaway: 'EOQ=√(2DK/h)=100. В оптимуме издержки заказа = издержки хранения.',
    principleTags: ['newsvendor'], syllabusTags: ['cachon-terwiesch'],
  },
];

// ── Forecasting: MASE/baseline/interval concepts (choice, curated) ─────
const RAW_FORECASTING: unknown[] = [
  {
    id: 's-fc-1', block: 'forecasting',
    context: 'Оценка качества прогноза относительно простого эталона.',
    statement: 'Прогноз даёт MASE = 0.7 против сезонного наивного.',
    goal: 'Что это значит?',
    given: {},
    ask: { kind: 'choice', options: ['прогноз ХУЖЕ наивного', 'прогноз ЛУЧШЕ наивного (ошибка 70% от него)', 'прогноз идеален'] },
    answer: { choice: 1, toleranceRule: 'exact' },
    takeaway: 'MASE<1 ⇔ бьёт наивный бейслайн; =1 не лучше него; >1 хуже. Всегда сравнивай с простым эталоном.',
    principleTags: ['forecasting'], syllabusTags: ['fpp3'],
  },
  {
    id: 's-fc-2', block: 'forecasting',
    context: 'Выбор бейслайна для недельно-сезонного ряда.',
    statement: 'Какой наивный бейслайн честен для ряда с недельной сезонностью?',
    goal: 'Выбери бейслайн.',
    given: {},
    ask: { kind: 'choice', options: ['среднее всей истории', 'вчерашнее значение', 'значение неделю назад (сезонный наивный)'] },
    answer: { choice: 2, toleranceRule: 'exact' },
    takeaway: 'При сезонности бейслайн = «то же значение прошлого сезона». Побить его труднее, чем среднее — честная планка.',
    principleTags: ['forecasting'], syllabusTags: ['fpp3'],
  },
  {
    id: 's-fc-3', block: 'forecasting',
    context: 'Ширина прогнозного интервала p10–p90.',
    statement: 'На день анонсированной акции (всплеск) интервал прогноза стоит…',
    goal: 'Как задать интервал под всплеск?',
    given: {},
    ask: { kind: 'choice', options: ['сузить (уверены в росте)', 'расширить (выше неопределённость)', 'оставить как в обычный день'] },
    answer: { choice: 1, toleranceRule: 'exact' },
    takeaway: 'Событие поднимает уровень И неопределённость — интервал шире. Pinball штрафует и промах точки, и неверную ширину.',
    principleTags: ['forecasting'], syllabusTags: ['fpp3'],
  },
];

// ── Markov (value) ───────────────────────────────────────────────────────
const RAW_MARKOV: unknown[] = [
  {
    id: 's-mk-1', block: 'markov',
    context: 'Погода как цепь Маркова: солнце остаётся солнцем с 0.7, дождь дождём с 0.6.',
    statement: 'P = [[0.7,0.3],[0.4,0.6]] (строки: солнце, дождь).', goal: 'Найди стационарную долю солнца π0.',
    given: { p00: 0.7, p11: 0.6 }, ask: { kind: 'value', expr: 'markov.pi0' },
    takeaway: 'π решает πP=π, Σπ=1 (линейная система). π0=(1−p11)/((1−p00)+(1−p11))=0.4/0.7≈0.571.',
    principleTags: ['markov'], syllabusTags: ['mit-6.041'],
  },
  {
    id: 's-mk-2', block: 'markov',
    context: 'Симметричная цепь: обе стороны удерживаются с 0.5.',
    statement: 'P = [[0.5,0.5],[0.5,0.5]].', goal: 'Найди π1.',
    given: { p00: 0.5, p11: 0.5 }, ask: { kind: 'value', expr: 'markov.pi1' },
    takeaway: 'Симметрия → равновероятно, π=[0.5,0.5]. Стационар не зависит от старта.',
    principleTags: ['markov'], syllabusTags: ['mit-6.041'],
  },
  {
    id: 's-mk-3', block: 'markov',
    context: 'M/M/1 как birth-death: стационарное число клиентов геометрично.',
    statement: 'ρ=0.5. Вероятность ровно 2 клиентов в системе.', goal: 'Найди π2 = ρ²(1−ρ).',
    given: { rho: 0.5, n: 2 }, ask: { kind: 'value', expr: 'birthdeath.pn' },
    takeaway: 'π_n=ρⁿ(1−ρ) — вывод M/M/1 из birth-death. Σπ_n=1 (геом. ряд). π2=0.25·0.5=0.125.',
    principleTags: ['markov'], syllabusTags: ['mit-6.041'],
  },
];

// ── Derivation puzzles (order — restore the order of the derivation) ──────
const RAW_DERIVATIONS: unknown[] = [
  {
    id: 's-dv-1', block: 'derivations',
    context: 'Вывод закона Литтла из потока и накопления.',
    statement: 'Расставь шаги вывода L=λ·W по порядку.', goal: 'Верный порядок шагов.',
    given: {},
    ask: { kind: 'order', steps: [
      '⇒ L = λ·W (закон Литтла)',
      'λ — темп прихода = темп ухода (стационар)',
      'L — среднее число в системе, W — среднее время в ней',
      'за время пребывания W при потоке λ накоплено λ·W',
    ] },
    answer: { order: [2, 1, 3, 0], toleranceRule: 'exact' },
    takeaway: 'Литтл — тождество баланса: определения → стационарный поток → накопление → вывод. Не зависит от модели очереди.',
    principleTags: ['derivations', 'little'], syllabusTags: ['hs-ch7'],
  },
  {
    id: 's-dv-2', block: 'derivations',
    context: 'Вывод среднего времени в M/M/1.',
    statement: 'Расставь шаги вывода W=1/(μ−λ).', goal: 'Верный порядок.',
    given: {},
    ask: { kind: 'order', steps: [
      '⇒ W = 1/(μ−λ)',
      'ρ=λ/μ, стационар ρ<1',
      'L = ρ/(1−ρ) (среднее число в системе)',
      'W = L/λ (по Литтлу)',
    ] },
    answer: { order: [1, 2, 3, 0], toleranceRule: 'exact' },
    takeaway: 'Сначала ρ, затем L=ρ/(1−ρ), затем Литтл W=L/λ, упрощение → 1/(μ−λ). Кингман — обобщение с (Ca²+Cs²)/2.',
    principleTags: ['derivations', 'kingman'], syllabusTags: ['hs-ch8'],
  },
];

// ── Simulation literacy (value: replications; choice: warm-up/independence) ─
const RAW_SIMLIT: unknown[] = [
  {
    id: 's-sl-1', block: 'sim-literacy',
    context: 'Сколько независимых прогонов нужно для нужной точности CI.',
    statement: 'z=2, оценка σ разброса метрики =5, нужна полуширина CI E=1.', goal: 'Найди число репликаций n.',
    given: { z: 2, sigma: 5, E: 1 }, ask: { kind: 'value', expr: 'sim.replications' },
    takeaway: 'n=⌈(z·σ/E)²⌉. Точность растёт как √n: вчетверо у́же CI → вчетверо больше прогонов.',
    principleTags: ['sim-literacy'], syllabusTags: ['law-kelton'],
  },
  {
    id: 's-sl-2', block: 'sim-literacy',
    context: 'Определение конца прогрева (warmup) в стационарной симуляции.',
    statement: 'Warmup заканчивается, когда…', goal: 'Выбери критерий.',
    given: {},
    ask: { kind: 'choice', options: ['прошло фикс. число событий', 'скользящее среднее метрики перестаёт тренд (вышло на плато)', 'очередь впервые опустела'] },
    answer: { choice: 1, toleranceRule: 'exact' },
    takeaway: 'Warmup режем по выходу метрики на плато (нет тренда), не по фикс. числу — иначе начальный transient смещает оценку.',
    principleTags: ['sim-literacy'], syllabusTags: ['law-kelton'],
  },
  {
    id: 's-sl-3', block: 'sim-literacy',
    context: 'Что делает репликации НЕЗАВИСИМЫМИ (для честного CI).',
    statement: 'Репликации независимы, если…', goal: 'Выбери условие.',
    given: {},
    ask: { kind: 'choice', options: ['разный warmup', 'независимые сиды RNG (непересекающиеся потоки)', 'разный горизонт'] },
    answer: { choice: 1, toleranceRule: 'exact' },
    takeaway: 'Независимость = независимые потоки RNG. Иначе CI занижен (коррелированные прогоны врут о точности).',
    principleTags: ['sim-literacy'], syllabusTags: ['law-kelton'],
  },
];

/* ══════════════════════════════════════════════════════════════════════════
 * THREE CORES BECOME SUBJECTS.
 *
 * `spc.ts`, `inventory.ts`, `lp.ts` were written, covered by tests and given
 * mechanics — but none was a gate block. There were no problems on them, and
 * the "Today" planner walks EXACTLY over GATE_BLOCKS: a topic missing from the
 * list is never shown.
 *
 * The problems here are DELIBERATELY built around what breaks intuition, not
 * around plugging into a formula. The anchor numbers come from measurements
 * already verified, not invented anew: the reference is set by the engine anyway.
 * ══════════════════════════════════════════════════════════════════════════ */

/**
 * The same series in problems 2 and 3 is not economy but design: Cpk and Ppk
 * must diverge on the SAME data, otherwise the lesson "divergence is a signal,
 * not noise" is replaced by "different data give different numbers".
 */
const SPC_DRIFT_SERIES = [20, 22, 21, 23, 22, 28, 29, 27];

const RAW_SPC: unknown[] = [
  {
    id: 's-spc-1', block: 'spc',
    context: 'Время реакции на заявку меряют раз в день. В середине ряда процесс уехал вверх.',
    statement: 'Ряд (мин): 15, 16, 15, 17, 16, 22, 23, 21.',
    goal: 'Найди верхний предел UCL X-карты individuals.',
    given: {},
    /**
     * A series WITH A SHIFT was chosen by measurement, not for the story. On a
     * stable series (20,22,21,23,22,21,23,20) the naive "UCL = X̄ + 3s" gives 25.09
     * against the correct 26.06 — 3.7%, so the wrong method passes the ±10% grader
     * and the problem credits exactly the misconception it targets. Here the same
     * naive move gives 28.07 against 23.45 (19.7%) and fails honestly.
     */
    sample: [15, 16, 15, 17, 16, 22, 23, 21],
    ask: { kind: 'value', expr: 'spc.xmrUcl' },
    takeaway:
      'UCL = X̄ + 2.66·mR̄ — по СОСЕДНИМ разностям, а не X̄ + 3s по общему СКО ряда. Разница не косметическая: здесь 3s дало бы 28.07 вместо 23.45, то есть предел раздулся бы настолько, что накрыл бы сам сдвиг — карта перестала бы видеть то, ради чего строится. Скользящий размах слеп к дрейфу уровня, и именно поэтому годится как база пределов, а обычное СКО — нет.',
    principleTags: ['spc', 'variability'],
  },
  {
    id: 's-spc-2', block: 'spc',
    context: 'Тот же замер, но за смену процесс уехал: середина ряда идёт заметно выше начала.',
    statement: 'Ряд: 20, 22, 21, 23, 22, 28, 29, 27. Допуск: LSL=15, USL=35.',
    goal: 'Найди Cpk (по σ ВНУТРИ подгрупп, σ_within = mR̄/1.128).',
    given: { lsl: 15, usl: 35 }, sample: SPC_DRIFT_SERIES,
    ask: { kind: 'value', expr: 'spc.cpk' },
    takeaway:
      'Cpk считается по σ_within и отвечает на вопрос «на что процесс СПОСОБЕН, если убрать дрейф». Это потенциал, а не факт. Рапортовать заказчику один Cpk — значит рапортовать потенциал вместо того, что он получает (см. Ppk в следующей задаче: на этих же данных 1.58 против 0.87).',
    principleTags: ['spc'],
  },
  {
    id: 's-spc-3', block: 'spc',
    context: 'Тот же ряд и тот же допуск — меняется только то, каким σ мерить.',
    statement: 'Ряд: 20, 22, 21, 23, 22, 28, 29, 27. Допуск: LSL=15, USL=35.',
    goal: 'Найди Ppk (по ОБЩЕМУ σ ряда, σ_overall).',
    given: { lsl: 15, usl: 35 }, sample: SPC_DRIFT_SERIES,
    ask: { kind: 'value', expr: 'spc.ppk' },
    takeaway:
      'Ppk = 0.87 при Cpk = 1.58 на ОДНИХ данных. По отраслевому порогу 1.33 первый говорит «процесс годен», второй — «не годен», и прав второй: клиент получает общий разброс, а не разброс «точка к точке». Расхождение Cp/Cpk и Pp/Ppk — это ИЗМЕРЕНИЕ нестабильности, а не шум округления; если оно велико, чинить надо стабильность, а не допуск.',
    principleTags: ['spc'],
  },
  {
    id: 's-spc-4', block: 'spc',
    context: 'Спорят, за сколько точек карта Шухарта заметит сдвиг — и заметит ли вообще.',
    statement: 'Карта с пределами ±3σ. Среднее сместилось на δ={delta} сигм (δ=0 — процесс не менялся).',
    goal: 'Найди ARL — среднее число точек до первого сигнала.',
    given: { delta: 1 },
    // grid 0…3 with step 0.5: measurement showed step 1 gave ONLY 2 live
    // instances over 60 seeds (three grid nodes are too few for replayability)
    vary: { delta: { min: 0, max: 3, step: 0.5 } },
    ask: { kind: 'value', expr: 'spc.arl' },
    takeaway:
      'ARL(0)=370.4, ARL(1)=43.9, ARL(2)=6.3. Отсюда два симметричных вывода, и оба контринтуитивны. Первый: стабильная карта кричит САМА примерно раз в 370 точек — «сработало правило» ≠ «что-то случилось». Второй: сдвиг ровно в одну сигму карта ловит в среднем через 44 точки — «правило молчит» ≠ «сдвига нет». Чувствительность и ложные тревоги — одна ручка, повёрнутая в разные стороны.',
    principleTags: ['spc'],
  },
  {
    id: 's-spc-5', block: 'spc',
    context: 'Оператор добросовестно подкручивает установку после каждого измерения — «чтобы не уплывало».',
    statement: 'Стабильный процесс с дисперсией σ²={sigma2}. После каждой точки установку смещают на величину последнего отклонения (правило 2 воронки Деминга).',
    goal: 'Найди дисперсию результата при такой политике.',
    given: { rule: 2, sigma2: 4, steps: 1 },
    vary: { sigma2: { min: 1, max: 6, step: 1 } },
    ask: { kind: 'value', expr: 'spc.funnelVar' },
    takeaway:
      'Ровно 2σ². Не «примерно столько же», не «чуть лучше» — вдвое хуже, и это алгебра, а не мнение: результат становится X_k = ε_k − ε_(k−1), дисперсия разности двух независимых шумов складывается. Правило 1 (не трогать) даёт σ², правило 4 («целься туда, куда попал прошлый раз») — случайное блуждание n·σ². Наивный ответ «ничего не изменится, останется σ²» и есть та ошибка, которую фаза ловит: вмешательство в стабильный процесс не нейтрально, оно ВРЕДИТ измеримо.',
    principleTags: ['spc', 'variability'],
  },
];

const RAW_SPC_TRAPS: unknown[] = [
  {
    id: 't-spc-1', block: 'spc', trap: true,
    context: 'На карте из 300 точек одна вышла за 3σ. Линию останавливают и запускают разбор причин.',
    statement: 'До этого процесс шёл ровно, других срабатываний нет.',
    goal: 'Что означает это одиночное срабатывание?',
    given: { points: 300, sigmaExceeded: 3 },
    ask: { kind: 'choice', options: [
      'Особая причина найдена: выход за 3σ по определению означает сбой процесса.',
      'Ничего не означает: на стабильном процессе пределы 3σ не срабатывают вовсе.',
      'Ожидаемый фон: одно срабатывание на 370 точках даёт и полностью стабильный процесс.',
    ] },
    answer: { choice: 2, toleranceRule: 'exact' },
    takeaway:
      'ARL(0)=370 — на 300 точках вероятность хотя бы одной ложной тревоги ≈55%. Требовать «ни одного сигнала» значит объявлять нестабильным любой достаточно длинный ряд. Судить надо не по факту срабатывания, а по тому, БОЛЬШЕ ли сигналов, чем даёт фон: наблюдённое против n/ARL с пуассоновским запасом. Обратная крайность так же вредна — разбирать каждое срабатывание значит заниматься tampering из задачи про воронку.',
    principleTags: ['spc'],
  },
  {
    id: 't-spc-2', block: 'spc', trap: true,
    context: 'Поставщик прислал отчёт о способности процесса; в отчёте два индекса.',
    statement: 'Cpk = 2.10 (по σ_within), Ppk = 1.05 (по σ_overall). Порог приёмки — 1.33.',
    goal: 'Какому числу верить и что означает их расхождение?',
    given: { cpk: 2.1, ppk: 1.05, threshold: 1.33 },
    ask: { kind: 'choice', options: [
      'Cpk: он очищен от помех и показывает настоящую способность оборудования.',
      'Ppk: клиент получает общий разброс, а двукратный разрыв меряет нестабильность.',
      'Обоим: это одна величина двумя способами, разница — методика округления.',
    ] },
    answer: { choice: 1, toleranceRule: 'exact' },
    takeaway:
      'Cpk определён только для статистически управляемого процесса: на нестабильном он описывает прошлое и ничего не обещает про будущее — а считают его ровно ради обещания. Разрыв Cpk/Ppk вдвое означает, что половину поля допуска съедает дрейф уровня. Правильный ответ поставщику — не «пересчитайте индекс», а «стабилизируйте процесс, потом посчитаем».',
    principleTags: ['spc'],
  },
];

// ── Inventory (the inventory.ts core) ─────────────────────────────────────
const RAW_INVENTORY: unknown[] = [
  {
    id: 's-inv-1', block: 'inventory',
    context: 'Товар возят с материка: срок доставки плавает не меньше самого спроса.',
    statement: 'Спрос D̄=100 шт/день (σ_D=20). Срок поставки L̄=9 дней, σ_L={sigmaLead} дней.',
    goal: 'Найди СКО спроса за время поставки σ_DDLT.',
    given: { leadMean: 9, sigmaDemand: 20, demandMean: 100, sigmaLead: 3 },
    vary: { sigmaLead: { min: 1, max: 6, step: 1 } },
    ask: { kind: 'value', expr: 'inv.sigmaDDLT' },
    takeaway:
      'σ_DDLT = √(L̄·σ_D² + D̄²·σ_L²). При σ_L=3 это √(3600 + 90000) = 305.9. Отбросить второе слагаемое («срок возьмём средний») — получить √3600 = 60, то есть занижение в 5.1 раза, и страховой запас вместе с ним: 503 против 99. Причина видна прямо в формуле: σ_L входит умноженной на СРЕДНИЙ спрос, а он почти всегда много больше собственного разброса спроса. Разброс СРОКА доминирует, и именно его чаще всего не измеряют.',
    principleTags: ['inventory'], syllabusTags: ['cachon-terwiesch'],
  },
  {
    id: 's-inv-2', block: 'inventory',
    context: 'Дистрибьютор держит одну политику пополнения и отчитывается «уровнем сервиса».',
    /**
     * MEASUREMENT OVERRULED THE PLAN. The canonical anchor (SS=1000 → CSL 92.1%,
     * fill 99.75%) does not work as a gate problem: the 7.6 p.p. gap is SMALLER
     * than the ±10% grader tolerance, so the answer "CSL" would be credited as fill
     * rate and vice versa — the lesson "these are DIFFERENT metrics" would be
     * uncheckable by construction. At SS=500 the same formulas give 76.0% and
     * 99.0%, and the grader fails both substitutions. The original anchor is still
     * pinned in problem.test.ts as an oracle check.
     */
    statement: 'D̄=2500 шт/нед, σ_D=500, срок L=2 нед (стабилен, σ_L=0), партия Q=10000, страховой запас SS=500.',
    goal: 'Найди уровень сервиса ПО ЦИКЛАМ (CSL) — долю циклов пополнения без дефицита.',
    given: { demandMean: 2500, sigmaDemand: 500, leadMean: 2, sigmaLead: 0, orderQty: 10000, ss: 500 },
    ask: { kind: 'value', expr: 'inv.csl' },
    takeaway:
      'CSL = Φ(SS/σ_DDLT) = Φ(500/707.1) = Φ(0.707) = 76.0%. Это доля ЦИКЛОВ, в которых дефицита не случилось ни разу: считаются СОБЫТИЯ, а не штуки. Один день нехватки в конце длинного цикла портит весь цикл целиком — неважно, десять штук не отгрузили или тысячу. Следующая задача берёт ТУ ЖЕ политику и меряет сервис иначе.',
    principleTags: ['inventory'], syllabusTags: ['cachon-terwiesch'],
  },
  {
    id: 's-inv-3', block: 'inventory',
    context: 'Та же политика, тот же квартал — но сервис считает коммерческий отдел, а не логистика.',
    statement: 'D̄=2500 шт/нед, σ_D=500, срок L=2 нед (σ_L=0), партия Q=10000, страховой запас SS=500.',
    goal: 'Найди уровень сервиса ПО ОБЪЁМУ (fill rate) — долю спроса, отгруженную сразу.',
    given: { demandMean: 2500, sigmaDemand: 500, leadMean: 2, sigmaLead: 0, orderQty: 10000, ss: 500 },
    ask: { kind: 'value', expr: 'inv.fillRate' },
    takeaway:
      'fill rate = 1 − σ_DDLT·L(z)/Q = 99.0%. Одна политика, два «уровня сервиса»: 76.0% и 99.0%. Это не спор о фактах, а спор об ОПРЕДЕЛЕНИИ, и договор со словами «сервис не ниже 95%» без указания метрики — неопределённая постановка: одна и та же политика его одновременно выполняет и проваливает. Разрыв растёт с размером партии Q: редкий дефицит в конце длинного цикла убивает «долю циклов» целиком, а «долю спроса» задевает чуть-чуть.',
    principleTags: ['inventory'], syllabusTags: ['cachon-terwiesch'],
  },
  {
    id: 's-inv-4', block: 'inventory',
    context: 'Коммерческий директор просит «поднять сервис» и хочет заранее знать цену вопроса.',
    statement: 'Целевой уровень сервиса по циклам CSL={csl}.',
    goal: 'Найди множитель z, на который умножается σ_DDLT в страховом запасе.',
    given: { csl: 0.95 },
    vary: { csl: { min: 0.9, max: 0.99, step: 0.01 } },
    ask: { kind: 'value', expr: 'inv.zForCsl' },
    takeaway:
      'z(90%)=1.282, z(95%)=1.645, z(99%)=2.326, z(99.9%)=3.090. Отношение z(99.9)/z(95) = 1.88: последние 4.9 п.п. сервиса требуют почти вдвое большего запаса, чем весь путь от нуля до 95%. Сервис дорожает НЕЛИНЕЙНО, потому что платить приходится за хвост нормали. Поэтому «поднимем сервис ещё на процент» — не линейная поправка к бюджету, а отдельное решение.',
    principleTags: ['inventory'], syllabusTags: ['cachon-terwiesch'],
  },
  {
    id: 's-inv-5', block: 'inventory',
    context: 'Закупщик возит партиями по привычке; финансист считает, во сколько это обходится.',
    statement: 'Экономичный размер партии Q*=100. Фактически возят Q={q}.',
    goal: 'Во сколько раз суммарные издержки выше оптимальных: TC(Q)/TC(Q*)?',
    given: { q: 200, qStar: 100 },
    vary: { q: { min: 50, max: 250, step: 25 } },
    ask: { kind: 'value', expr: 'inv.eoqCostRatio' },
    takeaway:
      'TC(Q)/TC(Q*) = ½·(Q/Q* + Q*/Q). Ошибка ВДВОЕ в любую сторону стоит ровно 25%, промах на 20% — 1.7%. Кривая EOQ плоская, и это освобождает: доводить размер партии до третьего знака бессмысленно. Узкое место точности — не эта формула, а оценка спроса и СРОКА, где та же невнимательность (см. задачу про σ_L) занижает запас в пять раз, а не на проценты.',
    principleTags: ['inventory'], syllabusTags: ['cachon-terwiesch'],
  },
];

const RAW_INVENTORY_TRAPS: unknown[] = [
  {
    id: 't-inv-1', block: 'inventory', trap: true,
    context: 'В договоре с сетью записано «уровень сервиса не ниже 95%». Планирование настроило политику под 95%.',
    statement: 'По итогам квартала сеть выставила штраф: по её подсчётам сервис 92%.',
    goal: 'Кто прав и в чём корень спора?',
    given: { targetService: 0.95, claimedService: 0.92 },
    ask: { kind: 'choice', options: [
      'Планирование: 95% посчитано по формуле, а сеть считает как ей удобно.',
      'Оба правы: доля циклов без дефицита и доля отгруженного спроса — разные метрики.',
      'Сеть: 95% всегда означает долю отгруженного спроса, планирование взяло не ту формулу.',
    ] },
    answer: { choice: 1, toleranceRule: 'exact' },
    takeaway:
      'CSL и fill rate — два разных числа ИЗ ОДНОЙ политики, и fill rate почти всегда выше. Спор чинится не пересчётом, а определением метрики в договоре: пока метрика не названа, «95%» не является требованием. Практический признак: если разговор про долю ЦИКЛОВ — это CSL; если про долю ШТУК — fill rate.',
    principleTags: ['inventory'],
  },
  {
    id: 't-inv-2', block: 'inventory', trap: true,
    context: 'Поставщик называет срок «9 дней в среднем, бывает 6, бывает 15». В расчёте взяли L=9 как константу.',
    statement: 'Спрос D̄=100 шт/день, σ_D=20. Страховой запас посчитали как z·σ_D·√L.',
    goal: 'Насколько такой расчёт неверен?',
    given: { leadMean: 9, sigmaDemand: 20, demandMean: 100 },
    ask: { kind: 'choice', options: [
      'Верно: L входит под корнем, среднего срока достаточно для оценки разброса.',
      'Занижает умеренно: нужна поправка на вариацию срока, порядка 10–20%.',
      'Занижает в разы: пропущено слагаемое D̄²·σ_L², при σ_L=3 оно вчетверо больше первого.',
    ] },
    answer: { choice: 2, toleranceRule: 'exact' },
    takeaway:
      'Подстановка СРЕДНЕГО вместо распределения (flaw of averages) здесь стоит дороже всего: при D̄=100, σ_D=20, L̄=9, σ_L=3 слагаемые равны 3600 и 90000, запас занижается в 5.1 раза. Ошибка не «на проценты», а в разы, и заметить её по одному среднему сроку невозможно — нужен замер РАЗБРОСА срока, которого обычно никто не ведёт.',
    principleTags: ['inventory'],
  },
];

// ── LP (the lp.ts core) ───────────────────────────────────────────────────
/**
 * Wyndor Glass (Hillier & Lieberman, ch. 3) — the canonical anchor: x*=(2,6),
 * Z*=36, shadow prices y*=(0, 1.5, 1), verified by hand via complementary slackness.
 * The matrix is flattened into `given` keys (see REQUIRED_GIVEN in problem.ts).
 */
const WYNDOR = {
  n: 2, m: 3,
  c0: 3, c1: 5,
  a00: 1, a01: 0, b0: 4,
  a10: 0, a11: 2, b1: 12,
  a20: 3, a21: 2, b2: 18,
};

const RAW_LP: unknown[] = [
  {
    id: 's-lp-1', block: 'lp',
    context: 'Два продукта, три участка с ограниченной недельной мощностью (Wyndor Glass).',
    statement: 'max 3x₁+5x₂ при x₁≤4; 2x₂≤12; 3x₁+2x₂≤18; x≥0.',
    goal: 'Найди оптимальное значение цели Z*.',
    given: { ...WYNDOR },
    ask: { kind: 'value', expr: 'lp.z' },
    takeaway:
      'Z*=36 при x*=(2,6). Оптимум ЛП всегда лежит в ВЕРШИНЕ допустимого многогранника — перебирать внутренность бессмысленно, и на этом стоит весь симплекс. Независимая проверка без решателя: двойственная цель 4·0 + 12·1.5 + 18·1 = 36 совпала с прямой (сильная двойственность), и это доказательство оптимальности, а не совпадение.',
    principleTags: ['lp'], syllabusTags: ['mit-15.053'],
  },
  {
    id: 's-lp-2', block: 'lp',
    context: 'Тот же цех. Начальник первого участка просит бюджет на расширение своей мощности.',
    statement: 'max 3x₁+5x₂ при x₁≤4; 2x₂≤12; 3x₁+2x₂≤18. Первый участок — ограничение x₁≤4.',
    goal: 'Найди теневую цену ПЕРВОГО ограничения (прирост Z* на единицу его правой части).',
    given: { ...WYNDOR, i: 0 },
    ask: { kind: 'value', expr: 'lp.dual' },
    takeaway:
      'y₁=0: в оптимуме x₁=2 при лимите 4 — ограничение НЕ упирается, и лишняя мощность там не стоит ровно ничего. Это комплементарная нежёсткость: есть запас ⇒ цена нулевая, есть цена ⇒ запаса нет. Отсюда практический вывод, который трудно принять на глаз: расширять надо не самый шумный и не самый «загруженный по ощущению» участок, а тот, у кого теневая цена больше нуля.',
    principleTags: ['lp'], syllabusTags: ['mit-15.053'],
  },
  {
    id: 's-lp-3', block: 'lp',
    context: 'Тот же цех, второй участок: там мощность расходуется полностью.',
    statement: 'max 3x₁+5x₂ при x₁≤4; 2x₂≤12; 3x₁+2x₂≤18. Второй участок — ограничение 2x₂≤12.',
    goal: 'Найди теневую цену ВТОРОГО ограничения.',
    given: { ...WYNDOR, i: 1 },
    ask: { kind: 'value', expr: 'lp.dual' },
    takeaway:
      'y₂=1.5. Вывести можно без решателя, одной комплементарной нежёсткостью: ограничение 1 неактивно ⇒ y₁=0; x₁>0 ⇒ y₁+3y₃=3 ⇒ y₃=1; x₂>0 ⇒ 2y₂+2y₃=5 ⇒ y₂=1.5. Полный вектор цен (0, 1.5, 1) и задаёт ранг «что расширять» — заметь, что он никак не следует ни из размера ограничений (4, 12, 18), ни из коэффициентов цели.',
    principleTags: ['lp'], syllabusTags: ['mit-15.053'],
  },
  {
    id: 's-lp-4', block: 'lp',
    context: 'Предлагают докупить на второй участок сразу 8 единиц мощности и обосновывают выгоду теневой ценой.',
    statement: 'max 3x₁+5x₂ при x₁≤4; 2x₂≤12; 3x₁+2x₂≤18. Правая часть второго ограничения растёт с 12 до 20.',
    goal: 'На сколько РЕАЛЬНО вырастет Z*?',
    given: { ...WYNDOR, i: 1, delta: 8 },
    ask: { kind: 'value', expr: 'lp.deltaZ' },
    takeaway:
      'Прирост 9, а не 1.5·8=12. Теневая цена — ПРОИЗВОДНАЯ, и верна лишь в диапазоне, где не меняется базис: здесь он меняется на δ=6, после чего упирается третье ограничение и y₂ обнуляется. Линейная экстраполяция теневой цены на крупный шаг систематически ЗАВЫШАЕТ выигрыш — и это самая частая ошибка в обоснованиях бюджета: цена посчитана верно, применена вне своего диапазона.',
    principleTags: ['lp'], syllabusTags: ['mit-15.053'],
  },
  {
    id: 's-lp-5', block: 'lp',
    context: 'Три продукта, три ресурса. В оптимальном плане второй продукт не выпускается вовсе.',
    statement: 'max 5x₁+4x₂+3x₃ при 2x₁+3x₂+x₃≤5; 4x₁+x₂+2x₃≤11; 3x₁+4x₂+2x₃≤8; x≥0.',
    goal: 'Найди reduced cost ВТОРОГО продукта (x₂).',
    given: {
      n: 3, m: 3,
      c0: 5, c1: 4, c2: 3,
      a00: 2, a01: 3, a02: 1, b0: 5,
      a10: 4, a11: 1, a12: 2, b1: 11,
      a20: 3, a21: 4, a22: 2, b2: 8,
      j: 1,
    },
    ask: { kind: 'value', expr: 'lp.reducedCost' },
    takeaway:
      'reduced cost x₂ = −3. Продукт выпал из плана НЕ потому, что невыгоден сам по себе: его маржа 4 выше, чем у третьего продукта с маржой 3, который в план вошёл. Он выпал потому, что ресурсы, которые он съест, в теневых ценах (1, 0, 1) стоят 3·1+1·0+4·1 = 7, а приносит он 4. Чтобы стал безразличен, цену надо поднять ровно на 3. Ранг продуктов задают ЦЕНЫ ресурсов, а не собственная маржа продукта.',
    principleTags: ['lp'], syllabusTags: ['mit-15.053'],
  },
];

const RAW_LP_TRAPS: unknown[] = [
  {
    id: 't-lp-1', block: 'lp', trap: true,
    context: 'Бюджет на расширение один, участков три. Решение принимают по отчёту ЛП.',
    statement: 'Теневые цены y=(0; 1.5; 1). Единица мощности стоит: участок 2 — 4 у.е., участок 3 — 0.5 у.е.',
    goal: 'Куда вкладывать деньги?',
    given: { y1: 0, y2: 1.5, y3: 1, cost2: 4, cost3: 0.5 },
    ask: { kind: 'choice', options: [
      'В участок 2: у него максимальная теневая цена, он и есть узкое место системы.',
      'В участок 3: отдача на рубль 1/0.5 = 2 против 1.5/4 = 0.375 у второго участка.',
      'В участок 1: там нулевая цена, то есть нетронутый резерв, который надо раскрыть.',
    ] },
    answer: { choice: 1, toleranceRule: 'exact' },
    takeaway:
      'Теневая цена отвечает «сколько даст единица ресурса», но НЕ «стоит ли её покупать». Ранг интервенций задаёт отношение y_i к цене расширения, а не сама y_i и тем более не физический размер участка. Поэтому дешёвый рычаг регулярно обходит «главное узкое место» — это не парадокс, а арифметика, и она же объясняет, почему сравнение вариантов без ЦЕН всегда даёт неверный порядок.',
    principleTags: ['lp'],
  },
  {
    id: 't-lp-2', block: 'lp', trap: true,
    context: 'Рюкзак: три предмета весом 10, 20, 30 и ценностью 60, 100, 120; вместимость 50.',
    statement: 'ЛП-релаксация даёт 240 при дробном решении. Предлагают округлить его вниз до целых.',
    goal: 'Что даёт округление вниз?',
    given: { relaxation: 240, capacity: 50 },
    ask: { kind: 'choice', options: [
      'Целочисленный оптимум: округление вниз сохраняет и допустимость, и оптимальность.',
      'Верхнюю оценку 240: дробность здесь несущественна, ответ уже получен.',
      'Допустимое решение на 160 при истинном целочисленном оптимуме 220.',
    ] },
    answer: { choice: 2, toleranceRule: 'exact' },
    takeaway:
      'ЛП-релаксация даёт ВЕРХНЮЮ ГРАНИЦУ (240), а не ответ. Округление вниз действительно допустимо — и теряет 27% (160 против 220). Разрыв целочисленности — самостоятельная величина задачи, и закрывается он branch&bound, а не округлением. Общий урок: «решил непрерывную задачу и округлил» — это не решение дискретной задачи, а её верхняя оценка плюс произвольная допустимая точка.',
    principleTags: ['lp'],
  },
];

export const PROBLEM_BANK: Problem[] = [
  ...RAW_VALUE.map((r) => buildProblem(r, 'problem-bank')),
  ...RAW_TRAPS.map((r) => buildProblem(r, 'problem-trap')),
  ...RAW_STATS.map((r) => buildProblem(r, 'problem-stats')),
  ...RAW_NEWSVENDOR.map((r) => buildProblem(r, 'problem-newsvendor')),
  ...RAW_FORECASTING.map((r) => buildProblem(r, 'problem-forecasting')),
  ...RAW_MARKOV.map((r) => buildProblem(r, 'problem-markov')),
  ...RAW_DERIVATIONS.map((r) => buildProblem(r, 'problem-derivations')),
  ...RAW_SIMLIT.map((r) => buildProblem(r, 'problem-simlit')),
  // the three cores as subjects
  ...RAW_SPC.map((r) => buildProblem(r, 'problem-spc')),
  ...RAW_SPC_TRAPS.map((r) => buildProblem(r, 'problem-spc-trap')),
  ...RAW_INVENTORY.map((r) => buildProblem(r, 'problem-inventory')),
  ...RAW_INVENTORY_TRAPS.map((r) => buildProblem(r, 'problem-inventory-trap')),
  ...RAW_LP.map((r) => buildProblem(r, 'problem-lp')),
  ...RAW_LP_TRAPS.map((r) => buildProblem(r, 'problem-lp-trap')),
];

/** Problems of one gate block. */
export function problemsOfBlock(block: string): Problem[] {
  return PROBLEM_BANK.filter((p) => p.block === block);
}
