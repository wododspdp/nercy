/**
 * U3-П8 (этап 11): ДВУСТОРОННИЙ CUSUM с порогом под заданную долю ложных тревог за весь горизонт.
 *
 * Зачем не карта Шухарта (`spc.ts`): сдвиг на 0,5–1 σ карта «3 σ» ловит в среднем за 44–155 точек (ARL), CUSUM с
 * k = 0,5 — за 10–17; у двойника точка — окно журнала (неделя), а «увидеть раньше собственника» значит за единицы окон.
 *
 * Вход — стандартизованный ряд z (при неизменном процессе ≈ N(0, 1), независимые точки). Порог h подбирается НЕ по
 * таблице ARL, а под вопрос владельца: «вероятность хотя бы одной ложной тревоги за T окон по любому из M рядов ≤ α».
 * Для ряда — α₁ = 1 − (1 − α)^(1/M) (Шидак: для положительно связанных рядов не хуже), h — (1 − α₁)-квантиль
 * max_t max(S⁺, S⁻) на T точках, по Монте-Карло на N(0, 1) со своим сидом (детерминирован).
 *
 * S⁺_t = max(0, S⁺_{t−1} + z_t − k), S⁻_t = max(0, S⁻_{t−1} − z_t − k). Тревога — первое t, где S⁺ или S⁻ > h; начало
 * сдвига — окно после последнего нуля той суммы, что сработала (оценка точки изменения Пейджа).
 */

/** опорное значение k: оптимально для сдвига 2k = 1 σ */
export const CUSUM_K = 0.5;

function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** N(0, 1) по Боксу — Мюллеру из равномерного генератора */
export function normalStream(seed: number): () => number {
  const u = rng(seed);
  let spare: number | null = null;
  return () => {
    if (spare !== null) { const s = spare; spare = null; return s; }
    let a = u(); while (a <= 1e-300) a = u();
    const b = u();
    const r = Math.sqrt(-2 * Math.log(a));
    spare = r * Math.sin(2 * Math.PI * b);
    return r * Math.cos(2 * Math.PI * b);
  };
}

export interface CusumStep { up: number; down: number }

/** путь обеих сумм; null в ряду — окно без данных: суммы не меняются */
export function cusumPath(z: ReadonlyArray<number | null>, k = CUSUM_K): CusumStep[] {
  let up = 0; let down = 0;
  return z.map((x) => {
    if (x !== null) { up = Math.max(0, up + x - k); down = Math.max(0, down - x - k); }
    return { up, down };
  });
}

/** max_t max(S⁺, S⁻) ряда */
export function cusumMax(z: ReadonlyArray<number | null>, k = CUSUM_K): number {
  let up = 0; let down = 0; let m = 0;
  for (const x of z) {
    if (x === null) continue;
    up = Math.max(0, up + x - k); down = Math.max(0, down - x - k);
    if (up > m) m = up; if (down > m) m = down;
  }
  return m;
}

export interface CusumNull { T: number; k: number; sims: number; seed: number; /** отсортированные max-статистики под нулём */ sorted: Float64Array }

const NULL_CACHE = new Map<string, CusumNull>();

/** распределение max-статистики на T независимых N(0, 1) (Монте-Карло, детерминировано сидом) */
export function cusumNull(T: number, o: { k?: number; sims?: number; seed?: number } = {}): CusumNull {
  const k = o.k ?? CUSUM_K; const sims = o.sims ?? 20000; const seed = o.seed ?? 20261127;
  if (!(Number.isInteger(T) && T >= 1)) throw new Error(`cusumNull: T — целое ≥ 1, получено ${T}`);
  const key = `${T}|${k}|${sims}|${seed}`;
  const hit = NULL_CACHE.get(key);
  if (hit !== undefined) return hit;
  const g = normalStream(seed);
  const out = new Float64Array(sims);
  for (let s = 0; s < sims; s++) {
    let up = 0; let down = 0; let m = 0;
    for (let t = 0; t < T; t++) {
      const x = g();
      up = Math.max(0, up + x - k); down = Math.max(0, down - x - k);
      if (up > m) m = up; if (down > m) m = down;
    }
    out[s] = m;
  }
  out.sort();
  const r = { T, k, sims, seed, sorted: out };
  NULL_CACHE.set(key, r);
  return r;
}

/** доля ложной тревоги на ОДИН ряд при общей α на M рядов (Шидак) */
export const perSeriesAlpha = (alpha: number, M: number): number => 1 - Math.pow(1 - alpha, 1 / Math.max(1, M));

/** порог h: P(max-статистика > h | нет сдвига) ≤ α₁ на T точках */
export function cusumThreshold(T: number, alpha1: number, o: { k?: number; sims?: number; seed?: number } = {}): number {
  if (!(alpha1 > 0 && alpha1 < 1)) throw new Error(`cusumThreshold: доля ложных тревог в (0, 1), получено ${alpha1}`);
  const n = cusumNull(T, o);
  const i = Math.min(n.sims - 1, Math.ceil((1 - alpha1) * n.sims) - 1);
  return n.sorted[Math.max(0, i)]!;
}

/** P(max-статистика ≥ x | нет сдвига) по тому же Монте-Карло (с поправкой +1: никогда не 0) */
export function cusumNullP(T: number, x: number, o: { k?: number; sims?: number; seed?: number } = {}): number {
  const n = cusumNull(T, o);
  let lo = 0; let hi = n.sims;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (n.sorted[mid]! < x) lo = mid + 1; else hi = mid; }
  return (n.sims - lo + 1) / (n.sims + 1);
}

export interface CusumAlarm {
  /** индекс окна тревоги (0 — первое) */
  at: number;
  /** оценка начала сдвига: окно после последнего нуля сработавшей суммы */
  from: number;
  dir: 'up' | 'down';
  /** значение суммы в момент тревоги */
  stat: number;
}

/** первая тревога ряда или null */
export function cusumDetect(z: ReadonlyArray<number | null>, h: number, k = CUSUM_K): CusumAlarm | null {
  let up = 0; let down = 0; let lastUp0 = -1; let lastDown0 = -1;
  for (let t = 0; t < z.length; t++) {
    const x = z[t];
    if (x === null || x === undefined) continue;
    up = Math.max(0, up + x - k); down = Math.max(0, down - x - k);
    if (up === 0) lastUp0 = t;
    if (down === 0) lastDown0 = t;
    if (up > h || down > h) {
      const dir = up > h && (up >= down) ? 'up' : 'down';
      return { at: t, from: (dir === 'up' ? lastUp0 : lastDown0) + 1, dir, stat: dir === 'up' ? up : down };
    }
  }
  return null;
}

/**
 * Оценка начала сдвига по ВСЕМУ ряду (ОМП для сдвига среднего с известным нулём): τ ≤ `upTo`, максимизирующий
 * dir·Σ_{t ≥ τ} z_t / √(число точек с τ). Последний ноль суммы Пейджа (`cusumDetect.from`) на шумном ряду часто
 * уходит раньше настоящего начала — тогда «свежее окно» перекалибровки смешало бы старый режим с новым.
 */
export function changePointMle(z: ReadonlyArray<number | null>, upTo: number, dir: 'up' | 'down'): number {
  const sg = dir === 'up' ? 1 : -1;
  let best = 0; let bestV = -Infinity; let sum = 0; let n = 0;
  for (let t = z.length - 1; t >= 0; t--) {
    const x = z[t];
    if (x !== null && x !== undefined) { sum += x; n++; }
    if (t <= upTo && n > 0) { const v = (sg * sum) / Math.sqrt(n); if (v >= bestV) { bestV = v; best = t; } }
  }
  return best;
}
