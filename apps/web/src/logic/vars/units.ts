/**
 * ЕДИНИЦЫ И ИЗМЕРЕНИЯ переменных (контракт — ./types.ts).
 *
 * Канон: время — ЧАС, деньги — «деньги» (валюта не единица, курс — переменная),
 * штуки — шт, люди — чел. Значение в единице × scale = значение в каноне.
 *
 * Грамматика единицы (пробелы игнорируются):
 *   unit   := term (('/' | '·' | '*') term)*      — слева направо, как в арифметике:
 *                                                   «a/b·c» = (a/b)·c; для «a/(b·c)» пиши скобки
 *   term   := atom ('^' int)?
 *   atom   := имя из ATOMS | '1' | '(' unit ')'
 *
 * Месяц = год / 12 = 730 ч, год = 365 дней (решение владельца 30.09). Рабочее время —
 * не пересчёт единиц, а переменная системы (рабочие часы в месяц по графику).
 * Год = 8760 ч = 365·24. Неделя = 168 ч. День = 24 ч.
 */
import type { BaseDim, Dims, Unit, VarError } from './types.js';

const EPS = 1e-9;
const BASES: readonly BaseDim[] = ['T', 'M', 'N', 'P', 'W'];

interface Atom {
  dims: Dims;
  scale: number;
}

/** Словарь атомов. Без прототипа — «constructor»/«__proto__» не атомы. */
const ATOMS: Record<string, Atom> = Object.assign(Object.create(null) as Record<string, Atom>, {
  // время, канон — час
  ч: { dims: { T: 1 }, scale: 1 },
  час: { dims: { T: 1 }, scale: 1 },
  мин: { dims: { T: 1 }, scale: 1 / 60 },
  с: { dims: { T: 1 }, scale: 1 / 3600 },
  сек: { dims: { T: 1 }, scale: 1 / 3600 },
  день: { dims: { T: 1 }, scale: 24 },
  дн: { dims: { T: 1 }, scale: 24 },
  нед: { dims: { T: 1 }, scale: 168 },
  /** месяц = год / 12 ≈ 30.42 дня = 730 ч; год = 365 дней (решение владельца 30.09): 100 ₾/мес = 1200 ₾/год */
  мес: { dims: { T: 1 }, scale: (365 * 24) / 12 },
  год: { dims: { T: 1 }, scale: 365 * 24 },
  // деньги, канон — «деньги»
  деньги: { dims: { M: 1 }, scale: 1 },
  // штуки / события
  шт: { dims: { N: 1 }, scale: 1 },
  /** событие («раз в час») — то же измерение, что штуки */
  раз: { dims: { N: 1 }, scale: 1 },
  // люди
  /** исполнители: люди или места обслуживания (решение 30.09) */
  чел: { dims: { P: 1 }, scale: 1 },
  исп: { dims: { P: 1 }, scale: 1 },
  исполнитель: { dims: { P: 1 }, scale: 1 },
  место: { dims: { P: 1 }, scale: 1 },
  // масса, канон — кг (фаза 6, ответ 26): «кг/шт», «₾/т» — законные составные.
  // «г» НЕ атом (ревью Ф6): многие пишут «г» = год — «деньги/г» тихо стало бы ×1000 за грамм;
  // «г» — громкая ошибка с выбором «год» или «грамм» (решение владельца 29.09)
  кг: { dims: { W: 1 }, scale: 1 },
  грамм: { dims: { W: 1 }, scale: 0.001 },
  т: { dims: { W: 1 }, scale: 1000 },
  // безразмерные
  доля: { dims: {}, scale: 1 },
  /** процент — ФОРМАТ ПОКАЗА доли (решение 30.09): хранится 0.2, показывается «20 %» */
  '%': { dims: {}, scale: 1 },
});

function err(code: VarError['code'], message: string): VarError {
  return { code, message };
}

export function isVarError(x: unknown): x is VarError {
  return typeof x === 'object' && x !== null && 'code' in x && 'message' in x && !('dims' in x);
}

/* ── операции над измерениями ─────────────────────────────────────────── */

/** Убирает нули и дребезг плавающей точки (0.5+0.5 = 1, не 0.9999999). */
function norm(d: Dims): Dims {
  const out: Dims = {};
  for (const b of BASES) {
    const v = d[b] ?? 0;
    if (Math.abs(v) < EPS) continue;
    const r = Math.round(v);
    out[b] = Math.abs(v - r) < EPS ? r : v;
  }
  return out;
}

export function sameDims(a: Dims, b: Dims): boolean {
  for (const k of BASES) if (Math.abs((a[k] ?? 0) - (b[k] ?? 0)) > EPS) return false;
  return true;
}

export function mulDims(a: Dims, b: Dims): Dims {
  const out: Dims = {};
  for (const k of BASES) out[k] = (a[k] ?? 0) + (b[k] ?? 0);
  return norm(out);
}

export function divDims(a: Dims, b: Dims): Dims {
  const out: Dims = {};
  for (const k of BASES) out[k] = (a[k] ?? 0) - (b[k] ?? 0);
  return norm(out);
}

export function powDims(a: Dims, k: number): Dims {
  const out: Dims = {};
  for (const b of BASES) out[b] = (a[b] ?? 0) * k;
  return norm(out);
}

export function isDimensionless(d: Dims): boolean {
  return sameDims(d, {});
}

const BASE_WORD: Record<BaseDim, string> = { T: 'время', M: 'деньги', N: 'штуки', P: 'люди', W: 'масса' };

function fmtPow(k: number): string {
  if (k === 1) return '';
  return '^' + (Number.isInteger(k) ? String(k) : String(Number(k.toFixed(6))));
}

/** Человеческая запись измерения: «время», «деньги/время», «штуки/время», «время·люди», «1/время». */
export function formatDims(d: Dims): string {
  const n = norm(d);
  const num: string[] = [];
  const den: string[] = [];
  for (const b of BASES) {
    const k = n[b];
    if (k === undefined) continue;
    if (k > 0) num.push(BASE_WORD[b] + fmtPow(k));
    else den.push(BASE_WORD[b] + fmtPow(-k));
  }
  if (num.length === 0 && den.length === 0) return 'безразмерно';
  const top = num.length ? num.join('·') : '1';
  return den.length ? `${top}/${den.join('·')}` : top;
}

/**
 * Имя измерения по ТЗ (семь измерений): время, деньги, штуки, люди, доля,
 * частота (шт/время или 1/время), ставка (деньги/время). Иначе — формула.
 */
export function dimensionName(d: Dims): string {
  const n = norm(d);
  if (sameDims(n, {})) return 'доля';
  if (sameDims(n, { T: 1 })) return 'время';
  if (sameDims(n, { M: 1 })) return 'деньги';
  if (sameDims(n, { N: 1 })) return 'штуки';
  if (sameDims(n, { P: 1 })) return 'исполнители';
  // две частоты — разные измерения: «шт/время» и «1/время» складывать нельзя,
  // и в сообщении об ошибке они обязаны называться по-разному (аудит фазы 3)
  if (sameDims(n, { N: 1, T: -1 })) return 'частота (шт/время)';
  if (sameDims(n, { T: -1 })) return 'частота (1/время)';
  if (sameDims(n, { M: 1, T: -1 })) return 'ставка';
  return formatDims(n);
}

/** Частота: шт/время или 1/время. */
export function isFrequency(d: Dims): boolean {
  return sameDims(d, { N: 1, T: -1 }) || sameDims(d, { T: -1 });
}

/* ── разбор единицы ───────────────────────────────────────────────────── */

const MAX_UNIT_LEN = 200;
const MAX_UNIT_DEPTH = 16;

class UnitParser {
  private i = 0;
  private depth = 0;
  constructor(private readonly s: string) {}

  fail(msg: string): never {
    throw err('parse', `единица «${this.s}»: ${msg} (позиция ${this.i + 1})`);
  }

  parse(): Atom {
    const u = this.unit();
    if (this.i < this.s.length) this.fail(`лишний символ «${this.s[this.i]}»`);
    return u;
  }

  private unit(): Atom {
    let acc = this.term();
    while (this.i < this.s.length) {
      const c = this.s[this.i]!;
      if (c === '/') {
        this.i++;
        const t = this.term();
        acc = { dims: divDims(acc.dims, t.dims), scale: acc.scale / t.scale };
      } else if (c === '·' || c === '*' || c === '×') {
        this.i++;
        const t = this.term();
        acc = { dims: mulDims(acc.dims, t.dims), scale: acc.scale * t.scale };
      } else break;
    }
    return acc;
  }

  private term(): Atom {
    const a = this.atom();
    if (this.s[this.i] === '^') {
      this.i++;
      const m = /^-?\d+/.exec(this.s.slice(this.i));
      if (!m) this.fail('после «^» нужна целая степень');
      this.i += m[0].length;
      const k = Number(m[0]);
      return { dims: powDims(a.dims, k), scale: Math.pow(a.scale, k) };
    }
    return a;
  }

  private atom(): Atom {
    const c = this.s[this.i];
    if (c === undefined) this.fail('единица оборвалась');
    if (c === '(') {
      if (++this.depth > MAX_UNIT_DEPTH) this.fail('слишком глубокие скобки');
      this.i++;
      const u = this.unit();
      if (this.s[this.i] !== ')') this.fail('нет закрывающей скобки');
      this.i++;
      this.depth--;
      return u;
    }
    if (c === '1') {
      this.i++;
      return { dims: {}, scale: 1 };
    }
    const m = /^[a-zA-Zа-яА-ЯёЁ_]+/.exec(this.s.slice(this.i));
    if (!m) this.fail(`неожиданный символ «${c}»`);
    const name = m[0].toLowerCase();
    const a = Object.prototype.hasOwnProperty.call(ATOMS, name) ? ATOMS[name] : undefined;
    // решение владельца 29.09: «г» не угадывается — громкая ошибка с выбором (как решения 17/18)
    if (name === 'г') {
      throw err('parse', `единица «${this.s}»: «г» — год или грамм? Напиши «год» или «грамм»`);
    }
    if (!a) {
      throw err(
        'parse',
        `единица «${this.s}»: неизвестно «${m[0]}» (позиция ${this.i + 1}); ` +
          `известны: ${Object.keys(ATOMS).join(', ')}`,
      );
    }
    this.i += m[0].length;
    return a;
  }
}

/** Разбор единицы: «шт/ч», «деньги/мес», «ч·чел», «1/ч», «%», «доля». */
export function parseUnit(text: string): Unit | VarError {
  if (typeof text !== 'string') return err('parse', 'единица должна быть строкой');
  if (text.length > MAX_UNIT_LEN) return err('parse', `единица длиннее ${MAX_UNIT_LEN} символов`);
  // пробелы любого рода (включая неразрывные) игнорируем
  const s = text.replace(/\s+/g, '');
  if (s === '') return err('parse', 'пустая единица (для безразмерной пиши «1» или «доля»)');
  // «%» — только самостоятельно: доля, которую экран показывает ×100 (решение 30.09)
  if (s === '%') return { text, dims: {}, scale: ATOMS['%']!.scale };
  // «п.п.» — процентный пункт: 5[п.п.] = 0.05 доли (прибавка к доле пунктами, решение 30.09)
  if (s === 'п.п.' || s === 'пп') return { text, dims: {}, scale: 0.01 };
  // «%/мес» — ставка: совет в ТОМ ЖЕ периоде. Прежний общий совет «1/год» для «5 %/мес» вёл к
  // 0.05[1/год] — в 12 раз меньше (ревью 30.09, третий заход)
  if (s.includes('%')) {
    const rate = /^%\/(.+)$/.exec(s);
    const per = rate !== null ? rate[1]! : undefined;
    const perUnit = per !== undefined && !per.includes('%') ? parseUnit(`1/${per}`) : undefined;
    // ставка — только «% за время» («%/мес»); «%/шт» — не ставка, совет «1/шт» не по смыслу
    if (per !== undefined && perUnit !== undefined && !isVarError(perUnit) && sameDims(perUnit.dims, { T: -1 })) {
      return err('parse', `единица «${text}»: «%» — только вся единица целиком; ставку храни в долях за тот же период — единица «1/${per}», 5 % → 0.05`);
    }
    return err('parse', `единица «${text}»: «%» — только вся единица целиком (формат показа доли); долю вынеси в отдельную переменную с единицей «%»`);
  }
  try {
    const a = new UnitParser(s).parse();
    if (!Number.isFinite(a.scale) || a.scale <= 0) return err('parse', `единица «${text}»: вырожденный множитель`);
    return { text, dims: norm(a.dims), scale: a.scale };
  } catch (e) {
    if (isVarError(e)) return e;
    throw e;
  }
}

/**
 * Хвост двоичной арифметики — не значение: «lm / 1[шт/мес]» при lm = 1000 идёт через канон
 * (÷730) и выходит 999.9999999999999 — floor молча давал 999 (ревью 30.09, третий заход);
 * «0.7 + 0.2 + 0.1» = 0.9999999999999999; «round(1.005, 2)»: 1.005·100 = 100.49999999999999.
 * Снимаем хвост ТОЛЬКО на краю округления: число ближе допуска к кратному `step` (1 — целое у
 * floor/ceil, 0.5 — «.5» у round) считаем этим кратным.
 *   допуск = max(min(64·ε·|x|, ½ единицы 15-й значащей цифры x), 1024·ε)
 * Относительная часть — несколько ulp числа, но не грубее 15-й цифры: честная запись до 15
 * значащих цифр не притягивается (floor(599999999.999999), ceil(9000000000000.125)). Граница
 * «доля шага» (0842a20) при |x| > ~2e9 становилась меньше ulp и возвращала хвосты и «.5»
 * (round(711792.43335, 4)); без границы (ca35014) допуск рос с числом. Абсолютный пол ~2e-13 —
 * хвост сокращения «999.9999999999999 − 1000» (результат у нуля, ошибка от тысячи).
 * Формула проверена на 109 500 случаях с точным ответом по десятичной записи (проверка 0842a20).
 * Промежуточные «*», «/» не трогаем: 15 цифр на каждом шаге ломали floor в 175 из 2200 случаев.
 * ЦЕНА (честно): при |x| < ~100 число ближе ~2e-13 к кратному считается кратным —
 * floor(99.9999999999999) = 100, floor(-2.0000000000001) = −2, ceil(1e-13) = 0; для денег и
 * часов это шум. Ввод длиннее 15 значащих цифр контрактом не покрыт (round(1.0000000000000002, 15)
 * = 1.000000000000001). НЕ снимается хвост сокращения крупных слагаемых («ceil(449.06 + 5901.39 −
 * 6314.45)» = 37): ошибку задают слагаемые, а допуск видит только результат — лечится
 * переносом оценки погрешности вместе со значением (вопрос 19, §14 плана).
 */
const EDGE_REL = 64 * Number.EPSILON;
const EDGE_ABS = 1024 * Number.EPSILON;
export function edgeSnap(x: number, step: number): number {
  if (!Number.isFinite(x) || x === 0) return x;
  const n = Math.round(x / step) * step;
  const digit15 = 0.5 * 10 ** (Math.floor(Math.log10(Math.abs(x))) - 14);
  const tol = Math.max(Math.min(EDGE_REL * Math.abs(x), digit15), EDGE_ABS);
  return Math.abs(x - n) <= tol ? n : x;
}

/**
 * Точность по умолчанию в единице паспорта — ТОЛЬКО для вывода шага перед округлением (ввод
 * не трогает: 0.0045 ₾ за штуку молча стало бы 0 — независимое ревью eeb4dc7): денежная сумма —
 * до сотых (решение владельца 30.09), штуки — целые, «%» — сотые процента. Неверное умолчание
 * не подменит число: приводится только шум в 256 ulp слагаемых (evaluate).
 */
export function defaultPrecision(u: Unit): number | undefined {
  if (u.text.replace(/\s+/g, '') === '%') return 0.0001;
  if (sameDims(u.dims, { M: 1 })) return 0.01;
  if (sameDims(u.dims, { N: 1 })) return 1;
  return undefined;
}

/**
 * Привести x к сетке шага `step`: ближайшее кратное. При 1/step целом делим на него, а не
 * умножаем на step: 3600 / 100 = 36 ровно, 3600 · 0.01 — не всегда.
 */
/**
 * Половина — ОТ НУЛЯ (решение владельца 29.09, У1, коммерческая практика): 0.005 → 0.01 и
 * −0.005 → −0.01. `Math.round` вёл половину к +∞ (−0.01 / 2 давало 0), f(−x) ≠ −f(x).
 */
export function roundHalfAway(x: number): number {
  return x < 0 ? -Math.round(-x) : Math.round(x);
}

export function toGrid(x: number, step: number): number {
  // «2.05 / 0.1» = 20.499999999999996: без снятия хвоста «.5» 2.05 при точности 0.1 становилось 2.0
  const n = roundHalfAway(edgeSnap(x / step, 0.5));
  const inv = 1 / step;
  const ri = Math.round(inv);
  const q = ri >= 1 && Math.abs(inv - ri) <= 1e-9 * inv ? n / ri : n * step;
  return q === 0 ? 0 : q;
}

/** Перевод значения между единицами одного измерения. */
export function convert(value: number, from: Unit, to: Unit): number | VarError {
  if (!sameDims(from.dims, to.dims)) {
    return err(
      'unit-mismatch',
      `нельзя перевести «${from.text}» (${dimensionName(from.dims)}) в «${to.text}» (${dimensionName(to.dims)})`,
    );
  }
  return (value * from.scale) / to.scale;
}

/** Текст единицы для подсказки: канонические атомы измерения («деньги/ч», «шт/ч/исп»). */
export function unitTextOf(d: Dims): string {
  const names: Record<string, string> = { T: 'ч', M: 'деньги', N: 'шт', P: 'исп', W: 'кг' };
  const num: string[] = [];
  const den: string[] = [];
  for (const b of ['M', 'N', 'W', 'P', 'T'] as const) {
    const k = d[b] ?? 0;
    if (k === 0) continue;
    const t = Math.abs(k) === 1 ? names[b]! : `${names[b]}^${Math.abs(k)}`;
    (k > 0 ? num : den).push(t);
  }
  if (num.length === 0 && den.length === 0) return 'доля';
  return `${num.length > 0 ? num.join('·') : '1'}${den.length > 0 ? `/${den.join('/')}` : ''}`;
}
