import { describe, expect, it } from 'vitest';
import { CURRENCIES } from '../config/estimates.js';
import { SCALE_QUESTIONS } from '../config/scale.js';
import { buildScale, checkInCurrency, currencyByCode, INITIAL_CHOICE } from './scale-answers.js';

describe('ответы масштаба', () => {
  it('пресеты по умолчанию превращаются в числа конфига', () => {
    const s = buildScale(INITIAL_CHOICE, 'USD');
    const leads = SCALE_QUESTIONS.find((q) => q.id === 'leads')!.presets.find((p) => p.id === INITIAL_CHOICE.leads)!;
    expect(s.leads).toBe(leads.value);
    expect(s.employees).toBeGreaterThan(0);
    expect(s.check).toBeGreaterThan(0);
  });

  it('чек переводится в выбранную валюту и теряет ложную точность', () => {
    const gel = CURRENCIES.find((c) => c.code === 'GEL')!;
    const base = SCALE_QUESTIONS.find((q) => q.id === 'check')!.presets.find((p) => p.id === INITIAL_CHOICE.check)!.value;
    const converted = buildScale(INITIAL_CHOICE, 'GEL').check;
    expect(converted).toBe(checkInCurrency(base, gel));
    // 1200 × 2,7 = 3240 → на экране «3200», а не «3240»
    expect(converted % 100).toBe(0);
  });

  it('неизвестная валюта не роняет экран, а падает на базовую', () => {
    expect(currencyByCode('XXX').code).toBe('USD');
    expect(buildScale(INITIAL_CHOICE, 'XXX').currency.code).toBe('USD');
  });

  it('неизвестный пресет откатывается к значению по умолчанию, а не к нулю', () => {
    const s = buildScale({ ...INITIAL_CHOICE, leads: 'нет-такого' }, 'USD');
    expect(s.leads).toBe(buildScale(INITIAL_CHOICE, 'USD').leads);
  });

  it('смена валюты не меняет число заявок и людей', () => {
    const usd = buildScale(INITIAL_CHOICE, 'USD');
    const rub = buildScale(INITIAL_CHOICE, 'RUB');
    expect(rub.leads).toBe(usd.leads);
    expect(rub.employees).toBe(usd.employees);
  });
});
