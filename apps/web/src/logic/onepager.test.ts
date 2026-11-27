/**
 * The one-page report. Locks: without names — no person's name leaks (neither into Markdown, nor HTML,
 * nor the preview); the caveats come FIRST; the numbers are from the run (the same as the economics and the totals); the HTML
 * is self-contained and escaped; without a run / without a card — said in words.
 */
import { describe, it, expect } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { SANDBOX_SINK, type SandboxNet } from './sandbox.js';
import { anonymizer, onePagerSections, onePagerMarkdown, onePagerHtml, type OnePagerInput } from './onepager.js';
import { onePagerFromRun } from './onepager-run.js';
import { evaluateEconomics, DEFAULT_ECONOMICS } from './economics.js';
import { OnePagerView } from '../components/SandboxPanel.js';

const people = [{ id: 'anna', label: 'Анна Петрова' }, { id: 'ann', label: 'Анна' }, { id: 'b', label: 'Борис' }];
const base: OnePagerInput = {
  title: 'Отчёт по процессу', date: '11.11.2026',
  run: { seed: 1, replications: 2, warmup: 10, horizon: 110 },
  headline: [{ key: 'lead', label: 'Сколько идёт заявка', value: '5 ч' }],
  unitKnown: true,
  money: { revenue: 1000, totalCost: 600, payroll: 400, profit: 400 },
  pricesNote: null,
  approvals: [{ station: 'B', label: 'Бронь', by: 'anna', byLabel: 'Анна Петрова', approved: 10, waitMean: 1.5, timeMean: 2, leadShare: 0.3, approverUtil: 0.9 }],
  meetings: [{ station: 'C', label: 'Возврат', period: 24, at: 10, decided: 5, meetings: 4, perMeeting: 1.25, waitMean: 12, leadShare: 0.5 }],
  rules: [{ id: 'R1', fired: 3, activeShare: 0.1, addedTime: 7 }],
  decision: { recommended: '+1 человек на «Бронь»', verdict: 'Окупается при любом сценарии.', payback: '≈5 ед. времени' },
  assumptions: [{ kind: 'default', about: '*', text: 'ставка не задана у Борис' }],
  people,
  anonymize: true,
};

describe('🔴 Е5: без имён — имена не просачиваются', () => {
  it('замена полных имён: длинное раньше короткого; id НЕ заменяются (ревью Е5, H1)', () => {
    const A = anonymizer(people);
    expect(A('Анна Петрова согласует, Анна проверяет, Борис платит; id anna')).toBe('Сотрудник 1 согласует, Сотрудник 2 проверяет, Сотрудник 3 платит; id anna');
  });
  it('🔴 ревью Е5 (H1): люди и правила с id одного вида — контур остаётся контуром, R10 цел', () => {
    const inp = { ...base, people: [{ id: 'R1', label: 'Анна' }], rules: [{ id: 'R1', fired: 2, activeShare: 0.1 }, { id: 'R10', fired: 3, activeShare: 0.2 }] };
    const md = onePagerMarkdown(inp);
    expect(md).toContain('Контур «R1»: включался 2 раза');
    expect(md).toContain('Контур «R10»: включался 3 раза');
    expect(md).not.toContain('Контур «Сотрудник');
  });
  it('🔴 ревью Е5 (H2): человек, названный как шаг, шаг не затирает — и это сказано', () => {
    const inp = { ...base, people: [{ id: 'm', label: 'Менеджер' }], steps: [{ id: 'S', label: 'Менеджер' }],
      headline: [{ key: 'bottleneck' as const, label: 'Затор', value: '«Менеджер»' }], decision: { recommended: '+1 прибор на «Менеджер»', verdict: 'v', payback: null } };
    const md = onePagerMarkdown(inp);
    expect(md).toContain('Затор: «Менеджер»');
    expect(md).toContain('Рекомендация: +1 прибор на «Менеджер».');
    expect(md).toContain('Имя «Менеджер» есть в названии шага «Менеджер» — шаг не переименован.');
  });
  it('ревью Е5 (M1): оговорка «без имён» честная; при выключенном — её нет', () => {
    expect(onePagerMarkdown(base)).toContain('названия шагов и падежные формы имён не обезличиваются');
    expect(onePagerMarkdown({ ...base, anonymize: false })).not.toContain('не обезличиваются');
  });
  it('короткое имя раньше длинного в списке — фамилия всё равно не утекает', () => {
    const A = anonymizer([{ id: 'x', label: 'Анна' }, { id: 'y', label: 'Анна Петрова' }]);
    expect(A('согласует Анна Петрова')).toBe('согласует Сотрудник 2');
    expect(A('согласует Анна Петрова')).not.toContain('Петрова');
  });
  it('Markdown и HTML без единого имени; с выключенным — имена есть', () => {
    for (const out of [onePagerMarkdown(base), onePagerHtml(base)]) {
      for (const name of ['Анна', 'Петрова', 'Борис']) expect(out).not.toContain(name);
      expect(out).toContain('Сотрудник 1');
    }
    expect(onePagerMarkdown({ ...base, anonymize: false })).toContain('Анна Петрова');
  });
  it('шаги — не люди: их названия остаются', () => {
    expect(onePagerMarkdown(base)).toContain('после «Бронь»');
  });
});

describe('Е5: содержание', () => {
  it('условности ПЕРВЫМИ; без условностей первым идёт «Главное»', () => {
    const withCaveats = onePagerSections({ ...base, pricesNote: 'Цены не заданы: учебные.', unitKnown: false });
    expect(withCaveats[0]!.title).toBe('⚠ Что в цифрах условно');
    expect(withCaveats[0]!.lines.join(' ')).toContain('Цены не заданы');
    expect(withCaveats[0]!.lines.join(' ')).toContain('Единица времени не задана');
    expect(withCaveats[0]!.lines.join(' ')).toContain('Допущений в модели: 1');
    const clean = onePagerSections({ ...base, assumptions: [], anonymize: false });
    expect(clean[0]!.title).toBe('Главное');
  });
  it('где застревает, деньги, решение — строками с числами', () => {
    const md = onePagerMarkdown(base);
    expect(md).toContain('Согласование после «Бронь» (согласует Сотрудник 1): ждут 1,5, это 30,0% времени в системе; загрузка согласующего 90,0%.');
    expect(md).toContain('Планёрка после «Возврат» (раз в 24): ждут решения 12, это 50,0% времени в системе; решений на планёрке 1,25.');
    expect(md).toContain('Контур «R1»: включался 3 раза, 10,0% времени, добавил 7 человеко-времени.');
    expect(md).toContain('Выручка $1\u00a0000, затраты $600 (из них ФОТ $400), прибыль $400.');
    expect(md).toContain('Рекомендация: +1 человек на «Бронь».');
    expect(md).toContain('Окупаемость: ≈5 ед. времени.');
    expect(md).toContain('сид 1, повторов 2, прогрев 10, горизонт 110');
  });
  it('нет прогона / нет карточки / нет денег — словами, не пустотой', () => {
    const md = onePagerMarkdown({ ...base, headline: [], money: null, decision: null, approvals: [], meetings: [], rules: [] });
    expect(md).toContain('Прогона нет — цифр нет.');
    expect(md).toContain('Карточка решения не собрана');
    expect(md).not.toContain('Деньги за окно');
    expect(md).not.toContain('Где застревает');
  });
});

describe('Е5: HTML', () => {
  it('самодостаточный (без скриптов и внешних ссылок), A4, экранирование', () => {
    const html = onePagerHtml({ ...base, title: '<script>alert(1)</script> & "x"' });
    expect(html).not.toMatch(/<script/i);
    expect(html).not.toMatch(/https?:\/\//);
    expect(html).toContain('@page { size: A4');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;x&quot;');
  });
});

describe('🔴 Е5: вход из настоящего прогона — те же числа', () => {
  it('деньги = evaluateEconomics, «Главное» не пустое, люди из пула', async () => {
    const { useSandboxStore } = await import('../sandbox-store.js');
    const net: SandboxNet = {
      source: { lambda: 0.6, cv: 1 },
      stations: [{ id: 'S', label: 'Приём', serviceMean: 1, serviceCv: 1, servers: 1, staffedBy: 'pool', out: [{ to: SANDBOX_SINK, prob: 1 }] }],
      resources: [{ id: 'p1', label: 'Ирина', skills: { S: 1 } }],
    };
    useSandboxStore.getState().reset();
    useSandboxStore.setState({ net, replications: 2, warmup: 50, horizon: 1050 });
    await useSandboxStore.getState().run();
    const st = useSandboxStore.getState();
    expect(st.result).not.toBeNull();
    // without own prices — no sums at all (an end-to-end check showed a "profit" at training prices), said in words
    const inp = onePagerFromRun({ net, result: st.result, economics: DEFAULT_ECONOMICS, decision: null, run: { seed: st.seed, replications: 2, warmup: 50, horizon: 1050 }, title: 'т', date: 'д', anonymize: true });
    expect(inp.money).toBeNull();
    expect(inp.moneyHidden).toBe(true);
    expect(onePagerMarkdown(inp)).toContain('Свои цены не заданы — сумм в отчёте нет');
    expect(onePagerMarkdown(inp)).not.toMatch(/прибыль [−-]?\$/);
    // own prices — the sums are the same as in the run's economics
    const own = Object.fromEntries(Object.entries(DEFAULT_ECONOMICS).map(([k, v]) => [k, v + 1])) as typeof DEFAULT_ECONOMICS;
    const withPrices = onePagerFromRun({ net, result: st.result, economics: own, decision: null, run: { seed: st.seed, replications: 2, warmup: 50, horizon: 1050 }, title: 'т', date: 'д', anonymize: true });
    const e = evaluateEconomics(net, st.result!.ctx.reps, own, 50);
    expect(withPrices.money).toEqual({ revenue: e.revenue, totalCost: e.totalCost, payroll: e.serverCost, profit: e.profit });
    expect(withPrices.moneyHidden).toBeUndefined();
    expect(inp.headline.length).toBeGreaterThan(0);
    expect(inp.pricesNote).toMatch(/^Цены не заданы/);
    expect(inp.people).toEqual([{ id: 'p1', label: 'Ирина' }]);
    expect(onePagerMarkdown(inp)).not.toContain('Ирина');
  }, 60_000);
  it('без прогона — ни денег, ни «Главного»', () => {
    const inp = onePagerFromRun({ net: { source: { lambda: 1, cv: 1 }, stations: [] }, result: null, economics: DEFAULT_ECONOMICS, decision: null, run: { seed: 1, replications: 1, warmup: 0, horizon: 1 }, title: 'т', date: 'д', anonymize: true });
    expect(inp.money).toBeNull();
    expect(inp.headline).toEqual([]);
  });
});

describe('Е5: панель', () => {
  it('без имён по умолчанию отмечено; предпросмотр обезличен; кнопки печати и Markdown', () => {
    const html = renderToStaticMarkup(createElement(OnePagerView, { input: base, onToggle: () => undefined, onPrint: () => undefined, onMarkdown: () => undefined }));
    expect(html).toContain('checked=""');
    expect(html).toContain('🖨 Печать / PDF');
    expect(html).toContain('⤓ Markdown');
    expect(html).not.toContain('Анна');
    expect(html).toContain('Сотрудник 1');
  });
});

describe('ревью Е5: оговорки и разметка', () => {
  it('M2: оговорки карточки решения — в условностях, ДО чисел', () => {
    const secs = onePagerSections({ ...base, decision: { ...base.decision!, notes: ['Не на замере: время шага «Бронь».', 'Деградация: поток теряется.'] } });
    expect(secs[0]!.title).toBe('⚠ Что в цифрах условно');
    expect(secs[0]!.lines).toContain('Не на замере: время шага «Бронь».');
    expect(secs[0]!.lines).toContain('Деградация: поток теряется.');
  });
  it('M3: допущения про деньги — первыми, остальные посчитаны', () => {
    const many = Array.from({ length: 8 }, (_, k) => ({ kind: 'default' as const, about: '*', text: `заглушка ${k}` }));
    const inp = { ...base, assumptions: [...many, { kind: 'default' as const, about: '*', text: 'ставка не задана у 3 из 4' }] };
    const line = onePagerSections(inp)[0]!.lines.find((l) => l.startsWith('Допущений'))!;
    expect(line).toMatch(/^Допущений в модели: 9: ставка не задана у 3 из 4; заглушка 0/);
    expect(line).toContain('и ещё 3');
  });
  it('L1: разметка Markdown в названиях экранирована', () => {
    const md = onePagerMarkdown({ ...base, approvals: [{ ...base.approvals[0]!, label: '*важно* [x](y) _z_' }] });
    const bs = String.fromCharCode(92);
    expect(md).toContain(`${bs}*важно${bs}* ${bs}[x${bs}](y) ${bs}_z${bs}_`);
  });
});

describe('ревью Е5: добивка мутаций', () => {
  it('согласующий обезличивается по id, даже если его имя совпало с названием шага', () => {
    const inp = { ...base, people: [{ id: 'm', label: 'Менеджер' }], steps: [{ id: 'S', label: 'Менеджер' }],
      approvals: [{ ...base.approvals[0]!, by: 'm', byLabel: 'Менеджер' }] };
    expect(onePagerMarkdown(inp)).toContain('(согласует Сотрудник 1)');
  });
  it('сборка из прогона несёт оговорки карточки и названия шагов', () => {
    const net: SandboxNet = { source: { lambda: 1, cv: 1 }, stations: [{ id: 'S', label: 'Приём', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] }] };
    const decision = { recommended: null, verdict: { kind: 'x', text: 'вердикт' }, baseline: { windowLen: 100 }, marksNote: 'Не на замере: «Приём».', confidenceNote: 'Уверенность: черновик 1.', warnings: ['Деградация.'] } as never;
    const inp = onePagerFromRun({ net, result: null, economics: DEFAULT_ECONOMICS, decision, run: { seed: 1, replications: 1, warmup: 0, horizon: 1 }, title: 'т', date: 'д', anonymize: true });
    expect(inp.decision!.notes).toEqual(['Не на замере: «Приём».', 'Уверенность: черновик 1.', 'Деградация.']);
    expect(inp.steps).toEqual([{ id: 'S', label: 'Приём' }]);
  });
});
