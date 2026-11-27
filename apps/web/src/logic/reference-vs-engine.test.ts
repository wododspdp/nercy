/**
 * КАРТОЧКА СПРАВОЧНИКА ПРОТИВ ДВИЖКА.
 *
 * Функция потерь была починена в движке — и осталась неверной в карточке,
 * которую игрок читает рядом с задачей, в выгрузке vault и в `corpus.md`,
 * откуда карточки пересобирают. Починка «в коде» ничего не изменила бы для
 * человека, а следующая пересборка вернула бы ошибку и в код-справку.
 *
 * Здесь сходятся текст справочника и поведение движка: `@ops/tasks` не зависит
 * от `@ops/analytic`. (Числовые сверки карточек с движком есть и в
 * `packages/solver`, который тянет оба пакета; здесь — те, что про ТЕКСТ.)
 *
 * ПЕРЕПИСАН ПО НЕЗАВИСИМОМУ РЕВЬЮ 15.09. Прежняя редакция держала ряд
 * ПЕРЕПИСАННЫМ ОТ РУКИ внутри теста и сверяла с движком эту копию, а от карточки
 * требовала лишь наличия подстроки. Мутация «поменять знаки ряда в карточке»
 * такой замок переживала. Теперь ряд разбирается ИЗ ТЕКСТА карточки.
 *
 * Второе: «движок против карточки» нельзя рассудить их взаимным допуском — при
 * усечении ряда движок становится РАВЕН карточке, и допуск зеленеет ровно тогда,
 * когда движок стал хуже. Судья — НЕЗАВИСИМЫЙ маршрут: квадратура
 * L(z) = phi(z)*Integral(u*exp(-z*u-u^2/2) du), без вычитания близких величин
 * (сверена с erfc-эталоном: z=6 даёт 1.5635698e-10).
 */
import { describe, it, expect } from 'vitest';
import { REF_FORMULAS } from '@ops/tasks';
import { stdNormalLoss, normPdf, departureScv, eoq, seCv, estimateCv } from '@ops/analytic';

const card = (id: string): (typeof REF_FORMULAS)[number] => {
  const f = REF_FORMULAS.find((x) => x.id === id);
  if (!f) throw new Error(`карточка ${id} не найдена`);
  return f;
};

const SUP: Readonly<Record<string, number>> = { '²': 2, '³': 3, '⁴': 4, '⁵': 5, '⁶': 6, '⁷': 7, '⁸': 8, '⁹': 9 };

interface Term { coef: number; power: number }

/** Достаёт члены ряда из записи вида `φ(z)·(1/z² − 3/z⁴ + 15/z⁶ − 105/z⁸)`. */
const termsFromCard = (text: string): Term[] => {
  const inside = /φ\(z\)·\(([^)]*)\)/.exec(text);
  if (!inside) throw new Error('в карточке f-loss-function нет ряда вида φ(z)·(…)');
  const out: Term[] = [];
  const re = /([+−-])?\s*(\d+)\/z([²³⁴⁵⁶⁷⁸⁹])/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(inside[1] ?? '')) !== null) {
    const sign = m[1] === '−' || m[1] === '-' ? -1 : 1;
    out.push({ coef: sign * Number(m[2]), power: SUP[m[3] ?? ''] ?? 0 });
  }
  return out;
};

const seriesFromCard = (z: number): number =>
  normPdf(z) * termsFromCard(card('f-loss-function').onViolation ?? '')
    .reduce((s, t) => s + t.coef / z ** t.power, 0);

/** Независимый маршрут: квадратура Симпсона, без вычитания близких величин. */
const lossByQuadrature = (z: number): number => {
  const n = 200_000;
  const h = 60 / z / n;
  let s = 0;
  for (let i = 0; i <= n; i++) {
    const u = i * h;
    const w = i === 0 || i === n ? 1 : i % 2 === 1 ? 4 : 2;
    s += w * u * Math.exp(-z * u - (u * u) / 2);
  }
  return normPdf(z) * ((s * h) / 3);
};

describe('справочник не расходится с движком: функция потерь', () => {
  it('ряд в карточке подчиняется правилу (2k−1)!! со знакочередованием, а не переписан наугад', () => {
    const terms = termsFromCard(card('f-loss-function').onViolation ?? '');
    expect(terms.length).toBeGreaterThanOrEqual(4);
    terms.forEach((t, i) => {
      const k = i + 1;
      let dd = 1;
      for (let j = 2 * k - 1; j > 0; j -= 2) dd *= j;
      expect(t.power, `степень ${k}-го члена`).toBe(2 * k);
      expect(t.coef, `коэффициент ${k}-го члена`).toBe((k % 2 === 1 ? 1 : -1) * dd);
    });
  });

  it('ни одна карточка не выдаёт разложение хвоста за функцию потерь', () => {
    const suspects = REF_FORMULAS.filter((f) => `${f.onViolation ?? ''} ${f.conditions ?? ''} ${f.formula}`.includes('1/z − 1/z³'));
    expect(suspects.map((f) => f.id)).toEqual([]);
  });

  it('ряд, СОБРАННЫЙ ИЗ ТЕКСТА карточки, численно сходится с движком', () => {
    for (const z of [6, 7, 8, 10, 12]) {
      expect(Math.abs(seriesFromCard(z) / stdNormalLoss(z) - 1), `z=${z}`).toBeLessThan(1e-3);
    }
  });

  it('движок ближе к независимой квадратуре, чем усечённый ряд карточки', () => {
    for (const z of [6, 7, 8]) {
      const ref = lossByQuadrature(z);
      const errEngine = Math.abs(stdNormalLoss(z) / ref - 1);
      const errCard = Math.abs(seriesFromCard(z) / ref - 1);
      expect(errEngine, `z=${z}: движок обязан быть точнее карточки`).toBeLessThan(errCard);
    }
  });

  it('стык ветвей стоит ровно на z = 6', () => {
    const asSeries = (z: number): number => {
      const iz2 = 1 / (z * z);
      return normPdf(z) * (iz2 - 3 * iz2 ** 2 + 15 * iz2 ** 3 - 105 * iz2 ** 4 + 945 * iz2 ** 5);
    };
    expect(stdNormalLoss(6), 'при z=6 движок обязан идти рядом').toBe(asSeries(6));
    expect(stdNormalLoss(6.5)).toBe(asSeries(6.5));
    expect(stdNormalLoss(5.9), 'при z<6 движок обязан идти прямой формулой').not.toBe(asSeries(5.9));
  });

  it('и оба они — НЕ хвост распределения (ровно этой подменой и был баг)', () => {
    expect(stdNormalLoss(6)).toBeLessThan(2e-10);
    expect(seriesFromCard(6)).toBeLessThan(2e-10);
  });
});

describe('справочник не расходится с движком: распространение вариабельности', () => {
  it('карточка Cd² держит член с числом приборов и объясняет его', () => {
    expect(card('f-propagation-cd2').formula).toContain('√c');
    expect(card('f-propagation-cd2').variables.map((v) => v.sym)).toContain('c');
  });

  it('карточка Cd² согласна с движком И ПРИ НЕСКОЛЬКИХ приборах, а не только при c = 1', () => {
    const cases: Array<[number, number, number, number]> = [
      [0.8, 1, 4, 1], [0.8, 1, 4, 2], [0.6, 2, 0.25, 4], [0.95, 1.5, 3, 3],
    ];
    for (const [rho, ca2, cs2, c] of cases) {
      const fromCard = 1 + (1 - rho ** 2) * (ca2 - 1) + ((rho ** 2) / Math.sqrt(c)) * (cs2 - 1);
      expect(departureScv(rho, ca2, cs2, c), `rho=${rho}, c=${c}`).toBeCloseTo(fromCard, 12);
    }
  });

  it('расхождение одноприборной и многоприборной форм названо числом', () => {
    const single = departureScv(0.8, 1, 4, 1);
    const multi = departureScv(0.8, 1, 4, 4);
    expect(single).toBeCloseTo(2.92, 10);
    expect(multi).toBeCloseTo(1.96, 10);
    expect(single / multi).toBeGreaterThan(1.4);
  });
});

describe('справочник не расходится с движком: U-кривая батча', () => {
  it('в оптимуме карточки стоит СПРОС, и он совпадает с EOQ движка', () => {
    const m = /Q\*\s*=\s*√\(\s*2([A-Z]+)\s*\/\s*([A-Z])\s*\)/.exec(card('f-batch-ucurve').conditions ?? '');
    expect(m, 'в карточке нет выражения вида Q* = √(2DS/H)').not.toBeNull();
    const numerRaw = m?.[1] ?? '';
    const denom = m?.[2] ?? '';
    expect([...numerRaw].sort().join(''), 'под корнем обязаны быть И спрос D, И стоимость батча S').toBe('DS');
    expect(denom).toBe('H');
    const vals: Readonly<Record<string, number>> = { D: 12_000, S: 250, H: 3 };
    const fromCard = Math.sqrt((2 * [...numerRaw].reduce((p, ch) => p * (vals[ch] ?? NaN), 1)) / (vals[denom] ?? NaN));
    expect(eoq(12_000, 250, 3)).toBeCloseTo(fromCard, 10);
  });
});

describe('справочник не расходится с движком: ошибка оценки CV', () => {
  it('карточка SE(CV) согласна с движком seCv, а короткая форма занижает', () => {
    expect(card('f-se-cv').formula).toContain('CV²/n');
    const xs = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
    const n = xs.length;
    const cv = estimateCv(xs);
    const fromCard = cv * Math.sqrt(1 / (2 * (n - 1)) + (cv * cv) / n);
    expect(seCv(xs)).toBeCloseTo(fromCard, 12);
    expect(cv / Math.sqrt(2 * n) / seCv(xs), 'короткая форма обязана занижать').toBeLessThan(0.8);
  });
});
