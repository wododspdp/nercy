import { describe, it, expect } from 'vitest';
import type { Unit, VarError } from './types.js';
import {
  convert,
  dimensionName,
  divDims,
  formatDims,
  isDimensionless,
  mulDims,
  parseUnit,
  powDims,
  sameDims,
} from './units.js';

function u(text: string): Unit {
  const r = parseUnit(text);
  if ('code' in r) throw new Error(`не разобралось «${text}»: ${r.message}`);
  return r;
}
function e(text: string): VarError {
  const r = parseUnit(text);
  if (!('code' in r)) throw new Error(`«${text}» должно было упасть, а разобралось`);
  return r;
}

describe('parseUnit: атомы и канон', () => {
  it('время — канон час', () => {
    expect(u('ч')).toMatchObject({ dims: { T: 1 }, scale: 1 });
    expect(u('мин').scale).toBeCloseTo(1 / 60, 15);
    expect(u('с').scale).toBeCloseTo(1 / 3600, 15);
    expect(u('день').scale).toBe(24);
    expect(u('нед').scale).toBe(168);
    expect(u('мес').scale).toBe(730); // год / 12 — решение владельца 30.09
    expect(u('год').scale).toBe(8760);
  });
  it('деньги, шт, чел, раз', () => {
    expect(u('деньги').dims).toEqual({ M: 1 });
    expect(u('шт').dims).toEqual({ N: 1 });
    expect(u('раз').dims).toEqual({ N: 1 });
    expect(u('чел').dims).toEqual({ P: 1 });
  });
  it('доля, % и «1» — безразмерны; % — формат показа доли, масштаб 1 (решение 30.09)', () => {
    expect(u('доля').dims).toEqual({});
    expect(u('1').dims).toEqual({});
    expect(u('%')).toMatchObject({ dims: {}, scale: 1 });
  });
});

describe('parseUnit: составные', () => {
  it('шт/ч — частота', () => {
    const x = u('шт/ч');
    expect(x.dims).toEqual({ N: 1, T: -1 });
    expect(dimensionName(x.dims)).toMatch(/^частота/);
  });
  it('деньги/мес — ставка со множителем 1/730', () => {
    const x = u('деньги/мес');
    expect(x.dims).toEqual({ M: 1, T: -1 });
    expect(x.scale).toBeCloseTo(1 / 730, 15);
    expect(dimensionName(x.dims)).toBe('ставка');
  });
  it('ч·чел, ч*чел — одно и то же', () => {
    expect(u('ч·чел').dims).toEqual({ T: 1, P: 1 });
    expect(sameDims(u('ч*чел').dims, u('ч·чел').dims)).toBe(true);
  });
  it('1/ч — тоже частота', () => {
    expect(u('1/ч').dims).toEqual({ T: -1 });
    expect(dimensionName(u('1/ч').dims)).toMatch(/^частота/);
  });
  it('степень ^2 и пробелы игнорируются', () => {
    expect(u(' ч ^ 2 ').dims).toEqual({ T: 2 });
    expect(u('деньги / ч').dims).toEqual({ M: 1, T: -1 });
    expect(u('мин^2').scale).toBeCloseTo(1 / 3600, 15);
  });
  it('слева направо: деньги/ч·чел = (деньги/ч)·чел; скобки — для знаменателя', () => {
    expect(u('деньги/ч·чел').dims).toEqual({ M: 1, T: -1, P: 1 });
    expect(u('деньги/(ч·чел)').dims).toEqual({ M: 1, T: -1, P: -1 });
  });
  it('text сохраняется как написано', () => {
    expect(u('шт / ч').text).toBe('шт / ч');
  });
});

describe('parseUnit: ошибки', () => {
  it('неизвестная единица → parse с именем и позицией', () => {
    const x = e('шт/попугай');
    expect(x.code).toBe('parse');
    expect(x.message).toContain('попугай');
    expect(x.message).toContain('позиция 4');
  });
  it('пусто, обрыв, мусор', () => {
    expect(e('').code).toBe('parse');
    expect(e('шт/').code).toBe('parse');
    expect(e('ч^').code).toBe('parse');
    expect(e('(ч').code).toBe('parse');
    expect(e('ч)').code).toBe('parse');
  });
  it('прототипные имена — не единицы', () => {
    expect(e('constructor').code).toBe('parse');
    expect(e('__proto__').code).toBe('parse');
    expect(e('toString').code).toBe('parse');
  });
  it('валюта — не единица', () => {
    expect(e('usd').code).toBe('parse');
  });
});

describe('операции над измерениями', () => {
  it('mul/div/pow/sameDims', () => {
    expect(mulDims({ M: 1, T: -1 }, { T: 1 })).toEqual({ M: 1 });
    expect(divDims({ N: 1, T: -1 }, { N: 1, T: -1 })).toEqual({});
    expect(powDims({ T: 2 }, 0.5)).toEqual({ T: 1 });
    expect(sameDims({ T: 1, M: 0 }, { T: 1 })).toBe(true);
    expect(sameDims({ T: 1 }, { M: 1 })).toBe(false);
    expect(isDimensionless({ T: 0 })).toBe(true);
    expect(isDimensionless({ T: 1 })).toBe(false);
  });
  it('formatDims — по-человечески', () => {
    expect(formatDims({ T: 1 })).toBe('время');
    expect(formatDims({ M: 1, T: -1 })).toBe('деньги/время');
    expect(formatDims({ T: 1, P: 1 })).toBe('время·люди');
    expect(formatDims({ T: -1 })).toBe('1/время');
    expect(formatDims({ T: 2 })).toBe('время^2');
    expect(formatDims({})).toBe('безразмерно');
  });
  it('dimensionName — семь измерений ТЗ + формула для прочих', () => {
    expect(dimensionName({ T: 1 })).toBe('время');
    expect(dimensionName({ M: 1 })).toBe('деньги');
    expect(dimensionName({ N: 1 })).toBe('штуки');
    expect(dimensionName({ P: 1 })).toBe('исполнители'); // люди или места обслуживания — решение 30.09
    expect(dimensionName({})).toBe('доля');
    expect(dimensionName({ N: 1, T: -1 })).toMatch(/^частота/);
    expect(dimensionName({ M: 1, T: -1 })).toBe('ставка');
    expect(dimensionName({ T: 1, P: 1 })).toBe('время·люди');
  });
});

describe('convert', () => {
  it('90 мин = 1.5 ч и обратно', () => {
    expect(convert(90, u('мин'), u('ч'))).toBeCloseTo(1.5, 12);
    expect(convert(1.5, u('ч'), u('мин'))).toBeCloseTo(90, 12);
  });
  it('деньги/мес → деньги/ч: делим на 730', () => {
    expect(convert(730, u('деньги/мес'), u('деньги/ч'))).toBeCloseTo(1, 12);
  });
  it('% → доля: одно и то же число (процент — только формат показа, решение 30.09)', () => {
    expect(convert(0.25, u('%'), u('доля'))).toBeCloseTo(0.25, 15);
  });
  it('разные измерения → unit-mismatch с понятным текстом', () => {
    const r = convert(1, u('ч'), u('деньги'));
    expect(typeof r).toBe('object');
    const er = r as VarError;
    expect(er.code).toBe('unit-mismatch');
    expect(er.message).toContain('время');
    expect(er.message).toContain('деньги');
  });
});

describe('две частоты называются по-разному (аудит фазы 3)', () => {
  it('«шт/время» и «1/время» — разные имена, иначе сообщение «частота + частота» не объясняет ошибку', () => {
    const a = parseUnit('шт/ч');
    const b = parseUnit('1/ч');
    if ('code' in a || 'code' in b) throw new Error('не разобралось');
    expect(dimensionName(a.dims)).not.toBe(dimensionName(b.dims));
  });
});


describe('Ф6: масса — базовое измерение (ответ 26)', () => {
  it('кг, г, т — одно измерение; перевод; ₾/т и кг/шт — составные; кг + шт — громкая ошибка', async () => {
    const { parseUnit, isVarError, convert, dimensionName } = await import('./units.js');
    const kg = parseUnit('кг'); const t = parseUnit('т');
    if (isVarError(kg) || isVarError(t)) throw new Error('масса не разобрана');
    expect(kg.dims).toEqual({ W: 1 });
    expect(convert(2, t, kg)).toBe(2000);
    // «г» не атом: для многих это «год» — громкая ошибка, а не тихо ×1000 за грамм
    // решение 29.09: ошибка называет оба прочтения, и оба пишутся явно
    for (const u of ['г', 'деньги/г', 'Г', 'кг/г']) {
      const e = parseUnit(u);
      expect(isVarError(e) && e.message).toMatch(/«г» — год или грамм\? Напиши «год» или «грамм»/);
    }
    const gram = parseUnit('грамм'); const perYear = parseUnit('деньги/год');
    if (isVarError(gram) || isVarError(perYear)) throw new Error('грамм / деньги/год');
    expect(convert(1500, gram, kg)).toBe(1.5);
    expect(perYear.dims).toEqual({ M: 1, T: -1 });
    expect(dimensionName(kg.dims)).toContain('масса');
    const perT = parseUnit('деньги/т');
    if (isVarError(perT)) throw new Error('деньги/т');
    expect(perT.dims).toEqual({ M: 1, W: -1 });
    const perPiece = parseUnit('кг/шт');
    if (isVarError(perPiece)) throw new Error('кг/шт');
    expect(perPiece.dims).toEqual({ W: 1, N: -1 });
  });
});
