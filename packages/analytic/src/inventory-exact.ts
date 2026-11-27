/**
 * П7 — точные эталоны для симулятора запасов (`apps/web/src/logic/inventory-sim.ts`).
 *
 * Соглашение о периоде (общее с симулятором, от него зависят все формулы):
 *   приход → списание по сроку → спрос (FIFO) → пересмотр позиции и заказ;
 *   заказ в конце периода t со сроком L приходит в начале t+1+L.
 *   «середина периода» = (на руках в начале после прихода + на руках в конце) / 2.
 *
 * Здесь только замкнутые формы и точное решение цепи Маркова — без случайности.
 */

/** Пуассоновская функция вероятности p(k) для k = 0…kMax (рекуррентно, без факториалов). */
export function poissonPmfs(mean: number, kMax: number): number[] {
  if (!(mean >= 0) || !Number.isFinite(mean)) throw new Error(`poissonPmfs: среднее должно быть ≥0, получено ${mean}`);
  if (!Number.isInteger(kMax) || kMax < 0) throw new Error('poissonPmfs: kMax — целое ≥0');
  const out: number[] = [Math.exp(-mean)];
  for (let k = 1; k <= kMax; k++) out.push(out[k - 1]! * mean / k);
  return out;
}

export interface DeterministicRQ {
  /** длина цикла заказа, периодов */
  cycle: number;
  ordersPerPeriod: number;
  avgOnHandEnd: number;
  avgOnHandMid: number;
  /** среднее отложенное на конец периода (только backorder) */
  avgBacklog: number;
  /** доля спроса, отгруженная с полки сразу */
  fillRate: number;
  /** потеряно на цикл (только lost) */
  lostPerCycle: number;
  /** страховой запас ss = R − d·L (может быть < 0) */
  safety: number;
}

/**
 * (R,Q) при постоянном спросе d и постоянном сроке L — точный периодический режим.
 * Требует: Q и R кратны d, Q ≥ d, R ≥ 0; для lost с дефицитом — ещё R < Q (один заказ в пути).
 *
 * backorder: чистый запас на конец периода пробегает ss + Q − d·k, k = 1…Q/d (при любом числе заказов в пути);
 *   без дефицита (ss ≥ 0): конец = ss + (Q−d)/2, середина = ss + Q/2 (это EOQ-пила), fill = 1;
 *   с дефицитом: недогруз за цикл = −ss = d·L − R, fill = 1 − (d·L − R)/Q.
 * lost (ss < 0): цикл C = (Q + d·L − R)/d, потеряно за цикл d·L − R, fill = Q/(Q + d·L − R),
 *   конец = Q(Q−d)/(2dC), середина = Q²/(2dC).
 */
export function deterministicRQ(d: number, L: number, R: number, Q: number, mode: 'backorder' | 'lost'): DeterministicRQ {
  if (!(d > 0) || !Number.isInteger(d)) throw new Error('deterministicRQ: d — целое > 0');
  if (!Number.isInteger(L) || L < 0) throw new Error('deterministicRQ: L — целое ≥ 0');
  if (!Number.isInteger(R) || R < 0 || R % d !== 0) throw new Error('deterministicRQ: R — целое ≥ 0, кратное d');
  if (!Number.isInteger(Q) || Q < d || Q % d !== 0) throw new Error('deterministicRQ: Q — целое ≥ d, кратное d');
  const ss = R - d * L;
  const n = Q / d;
  if (mode === 'lost' && ss < 0) {
    // ревью П7 (HIGH): при R ≥ Q позиция «на руках + Q» опускается до R ещё до прихода — в пути больше одного
    // заказа, и формула цикла (Q + d·L − R)/d неверна (контрпример d=10, L=5, R=30, Q=10). Закрытой формы здесь нет.
    if (R >= Q) throw new Error('deterministicRQ: при потере продаж и дефиците (R < d·L) нужна R < Q — иначе в пути несколько заказов');
    const lost = -ss;
    const C = (Q + lost) / d;
    return {
      cycle: C, ordersPerPeriod: 1 / C, avgOnHandEnd: (Q * (Q - d)) / (2 * d * C), avgOnHandMid: (Q * Q) / (2 * d * C),
      avgBacklog: 0, fillRate: Q / (Q + lost), lostPerCycle: lost, safety: ss,
    };
  }
  let end = 0; let mid = 0; let back = 0; let short = 0;
  for (let k = 1; k <= n; k++) {
    const net = ss + Q - d * k;
    end += Math.max(net, 0);
    back += Math.max(-net, 0);
    mid += (Math.max(net + d, 0) + Math.max(net, 0)) / 2;
    short += Math.min(d, Math.max(-net, 0));
  }
  return {
    cycle: n, ordersPerPeriod: d / Q, avgOnHandEnd: end / n, avgOnHandMid: mid / n, avgBacklog: back / n,
    fillRate: 1 - short / Q, lostPerCycle: 0, safety: ss,
  };
}

export interface SsPoissonL0 {
  /** стационарное распределение уровня в начале периода y = s+1…S */
  levels: number[];
  probs: number[];
  /** доля периодов без нехватки: Σπ(y)·P(D ≤ y) */
  readyRate: number;
  /** доля спроса с полки: Σπ(y)·E[min(D,y)] / λ */
  fillRate: number;
  ordersPerPeriod: number;
  avgOnHandEnd: number;
  avgOnHandMid: number;
  /** E[(D−y)+]: потеряно за период (lost) = отложено на конец периода (backorder) */
  shortPerPeriod: number;
}

/**
 * (s,S), пересмотр каждый период, спрос Пуассон(λ), срок 0 (заказ приходит к следующему периоду).
 * Уровень в начале периода y ∈ {s+1…S} — цепь Маркова: y → y−k при y−k > s, иначе → S.
 * При сроке 0 ожидание и потеря дают одну и ту же цепь (отложенное гасится приходом до следующего спроса).
 * Стационарное распределение — точным решением линейной системы (Гаусс с выбором ведущего).
 */
export function exactSsPoissonL0(lambda: number, s: number, S: number): SsPoissonL0 {
  if (!(lambda > 0) || !Number.isFinite(lambda)) throw new Error('exactSsPoissonL0: λ > 0');
  if (!Number.isInteger(s) || !Number.isInteger(S) || s < 0 || S <= s) throw new Error('exactSsPoissonL0: целые 0 ≤ s < S');
  const n = S - s;
  const pmf = poissonPmfs(lambda, S);
  const cdf: number[] = [];
  pmf.reduce((acc, p, i) => { cdf[i] = acc + p; return cdf[i]!; }, 0);
  const lv = (i: number): number => s + 1 + i;
  // P[i][j] — переход из уровня lv(i) в lv(j)
  const P: number[][] = Array.from({ length: n }, () => new Array<number>(n).fill(0));
  for (let i = 0; i < n; i++) {
    const y = lv(i);
    let stay = 0;
    for (let k = 0; y - k > s; k++) { P[i]![y - k - s - 1]! += pmf[k]!; stay += pmf[k]!; }
    P[i]![n - 1]! += 1 - stay;
  }
  // (Pᵀ − I)π = 0, последняя строка заменена на Σπ = 1
  const A: number[][] = Array.from({ length: n }, (_, r) => Array.from({ length: n + 1 }, (_, c) => (c === n ? 0 : P[c]![r]! - (r === c ? 1 : 0))));
  for (let c = 0; c <= n; c++) A[n - 1]![c] = 1;
  for (let c = 0; c < n; c++) {
    let piv = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(A[r]![c]!) > Math.abs(A[piv]![c]!)) piv = r;
    [A[c], A[piv]] = [A[piv]!, A[c]!];
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = A[r]![c]! / A[c]![c]!;
      if (f === 0) continue;
      for (let k = c; k <= n; k++) A[r]![k]! -= f * A[c]![k]!;
    }
  }
  const pi = A.map((row, i) => row[n]! / row[i]!);
  let ready = 0; let served = 0; let orders = 0; let end = 0; let mid = 0;
  for (let i = 0; i < n; i++) {
    const y = lv(i);
    ready += pi[i]! * cdf[y]!;
    // E[min(D,y)] = Σ_{k<y} k·p(k) + y·P(D ≥ y);  E[(y−D)+] = y − E[min(D,y)]
    let em = 0;
    for (let k = 0; k < y; k++) em += k * pmf[k]!;
    em += y * (1 - (y > 0 ? cdf[y - 1]! : 0));
    served += pi[i]! * em;
    end += pi[i]! * (y - em);
    mid += pi[i]! * (y + (y - em)) / 2;
    orders += pi[i]! * (1 - (y - s - 1 >= 0 ? cdf[y - s - 1]! : 0));
  }
  return {
    levels: Array.from({ length: n }, (_, i) => lv(i)), probs: pi, readyRate: ready, fillRate: served / lambda,
    ordersPerPeriod: orders, avgOnHandEnd: end, avgOnHandMid: mid, shortPerPeriod: lambda - served,
  };
}

export interface BaseStockPoisson {
  /** E[N] — среднее «спрос периода + в пути»: λ·(E[L] + 1) */
  mean: number;
  /** P(конец периода без отложенных) = P(N ≤ S) */
  probNoBacklog: number;
  avgBacklog: number;
  avgOnHandEnd: number;
}

/**
 * Base-stock (заказ каждый период до S, т.е. (s,S) с s = S−1), ожидание, спрос Пуассон(λ), срок СЛУЧАЙНЫЙ iid
 * (обгон заказов разрешён), `leadProbs[l]` = P(L = l), l = 0…Lmax.
 *
 * Чистый запас на конец периода t = S − N, N = D_t + Σ_{j≥1} D_{t−j}·B_j, B_j ~ Бернулли(P(L ≥ j)) — заказ периода
 * t−j (он равен спросу D_{t−j}) ещё в пути. Слагаемые независимы, но заказ едет ЦЕЛИКОМ: это НЕ разреживание по
 * штукам, и N — не Пуассон (первый вариант эталона так считал и разошёлся с симуляцией на 3–7 п.п. — это поймал
 * тест). Распределение N — точная свёртка: слагаемое j равно 0 с вероятностью 1 − p_j + p_j·e^{−λ}, k > 0 — p_j·Pois(k).
 * Для P(N ≤ S) и E[(S−N)+] нужны вероятности только до S — свёртка, усечённая на S, для них точна.
 * Среднее E[N] = λ·(E[L]+1) верно всегда; при постоянном L ответ совпадает с Пуассоном(λ(L+1)).
 */
export function exactBaseStockPoisson(lambda: number, S: number, leadProbs: readonly number[]): BaseStockPoisson {
  if (!(lambda > 0)) throw new Error('exactBaseStockPoisson: λ > 0');
  if (!Number.isInteger(S) || S < 0) throw new Error('exactBaseStockPoisson: S — целое ≥ 0');
  if (leadProbs.length === 0 || leadProbs.some((p) => !(p >= 0)) || Math.abs(leadProbs.reduce((a, b) => a + b, 0) - 1) > 1e-9) {
    throw new Error('exactBaseStockPoisson: leadProbs — распределение срока (P(L=l) ≥ 0, сумма 1)');
  }
  const pois = poissonPmfs(lambda, S);
  let meanLead = 0;
  leadProbs.forEach((p, l) => { meanLead += p * l; });
  // слагаемое j = 0 — спрос самого периода
  let acc = pois.slice();
  for (let j = 1; j < leadProbs.length; j++) {
    let pj = 0;
    for (let l = j; l < leadProbs.length; l++) pj += leadProbs[l]!;
    if (pj === 0) continue;
    const f = pois.map((p, k) => (k === 0 ? 1 - pj + pj * p : pj * p));
    const next = new Array<number>(S + 1).fill(0);
    for (let a = 0; a <= S; a++) for (let b = 0; a + b <= S; b++) next[a + b]! += acc[a]! * f[b]!;
    acc = next;
  }
  const mu = lambda * (meanLead + 1);
  let cdf = 0; let onHand = 0;
  for (let k = 0; k <= S; k++) { cdf += acc[k]!; onHand += (S - k) * acc[k]!; }
  return { mean: mu, probNoBacklog: cdf, avgOnHandEnd: onHand, avgBacklog: mu - S + onHand };
}
