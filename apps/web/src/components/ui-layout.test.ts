/**
 * LOCKS ON THE SCREEN REBUILD.
 *
 * Three decisions easily lost at the next edit:
 *  1. the decision step is derived FROM THE STATE, not from the player's memory;
 *  2. metrics are in tabs, and a panel outside its tab is NOT mounted;
 *  3. explanations are the dismissible `.hint` layer, while warnings and caveats to numbers
 *     do not carry this class (otherwise the switch would hide the truth about a number).
 */
import { describe, it, expect } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { CURATED } from '@ops/tasks';
import { TaskSteps, TaskGoal, P95Line, CanvasDiffNote } from './TaskDock.js';
import type { RunSummary } from '../logic/summary.js';
import { ResultsTabs, IssueLine } from './SandboxPanel.js';
import { visibleText } from './Why.js';

const here = dirname(fileURLToPath(import.meta.url));
const flat = (el: ReturnType<typeof createElement>): string => visibleText(renderToStaticMarkup(el)).replace(/\s+/g, ' ');

describe('шаг решения', () => {
  const cases = [
    { name: 'до прогона', props: { phase: 'build', hasRun: false, runPassed: false, submitted: null }, on: '1', say: 'Запусти прогон' },
    { name: 'фаза диагноза', props: { phase: 'diagnosing', hasRun: true, runPassed: false, submitted: null }, on: '2', say: 'Назови узел и причину' },
    { name: 'провальный прогон', props: { phase: 'build', hasRun: true, runPassed: false, submitted: null }, on: '3', say: 'Прогон не прошёл' },
    { name: 'прогон прошёл', props: { phase: 'build', hasRun: true, runPassed: true, submitted: null }, on: '4', say: 'можно сдавать' },
    { name: 'сдано', props: { phase: 'passed', hasRun: true, runPassed: true, submitted: 'pass' as const }, on: '4', say: 'Задача сдана' },
    { name: 'не сдано', props: { phase: 'build', hasRun: true, runPassed: true, submitted: 'fail' as const }, on: '4', say: 'Сдача не прошла' },
  ];
  for (const c of cases) {
    it(`${c.name}: активен шаг ${c.on} и сказано, что делать`, () => {
      const html = renderToStaticMarkup(createElement(TaskSteps, c.props));
      const m = /steps__item steps__item--on[^>]*><span class="steps__num">(\d)/.exec(html);
      expect(m, 'активный шаг не найден в разметке').not.toBeNull();
      expect(m![1]).toBe(c.on);
      expect(flat(createElement(TaskSteps, c.props))).toContain(c.say);
    });
  }

  it('подсказка шага — не слой `hint`: она гаснуть не должна', () => {
    const html = renderToStaticMarkup(createElement(TaskSteps, cases[0]!.props));
    expect(html).not.toMatch(/class="[^"]*\bhint\b/);
  });
});

describe('цель задачи числами', () => {
  it('порог, бюджет и доля реплик напечатаны; лимит потерь — когда он есть', () => {
    const withLoss = CURATED.find((t) => t.slo.maxLossRate > 0)!;
    const t = flat(createElement(TaskGoal, { task: withLoss }));
    expect(t).toContain(`p95 ≤ ${withLoss.slo.p95LeadTime}`);
    expect(t).toContain(`бюджет ${withLoss.budget}`);
    expect(t).toContain('потери ≤');
    const noLoss = CURATED.find((x) => x.slo.maxLossRate === 0)!;
    expect(flat(createElement(TaskGoal, { task: noLoss }))).not.toContain('потери ≤');
  });
});

describe('показатели — вкладками, лента не вернулась', () => {
  it('по умолчанию открыты «Итоги»; панели других вкладок НЕ смонтированы', () => {
    const html = renderToStaticMarkup(createElement(ResultsTabs));
    expect(html).toContain('aria-selected="true"');
    const tabs = [...html.matchAll(/aria-selected="true"[^>]*>([^<]+)</g)].map((m) => m[1]);
    expect(tabs).toEqual(['Итоги']);
    // the export panel exists, but it is not in this tab
    expect(flat(createElement(ResultsTabs))).not.toContain('Выгрузка прогона');
  });

  it('все семь вкладок перечислены как кнопки', () => {
    const t = flat(createElement(ResultsTabs));
    for (const label of ['Итоги', 'Форма', 'Где долго', 'Решение', 'Деньги', 'Запись', 'Выгрузка']) {
      expect(t).toContain(label);
    }
  });
});

describe('слой пояснений', () => {
  const css = readFileSync(join(here, '..', 'styles.css'), 'utf-8');

  /*
   * Three first versions of these locks were refuted:
   *  — "the rule hides exactly .hint" did not check "nothing else": an added
   *    rule `[data-hints='off'] .callout--warn {display:none}` hid ALL
   *    warnings, and the lock was green;
   *  — the lock on the switch grepped the source and was green on a COMMENTED-OUT
   *    call (the project has hit this before — comments are stripped);
   *  — the lock "a caveat does not carry hint" read the NESTED `<b>` tag, not the wrapper,
   *    and a hint on the wrapper of the diagram-mismatch warning slipped through.
   * Now: a whitelist of selectors, parsing without comments and a RENDER instead of
   * reading the source wherever a render is possible.
   */
  const stripComments = (src: string): string =>
    src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

  it('под выключателем НЕТ правил, кроме гашения слоя hint', () => {
    const rules = [...css.matchAll(/:root\[data-hints='off'\]([^{]*)\{([^}]*)\}/g)]
      .flatMap((m) => m[1]!.split(',').map((sel) => sel.trim()));
    expect(rules.length).toBeGreaterThan(0);
    const allowed = new Set(['.hint', 'td.hint', 'th.hint']);
    for (const sel of rules) {
      const tail = sel.replace(":root[data-hints='off']", '').trim();
      expect(allowed.has(tail), `выключатель гасит постороннее: «${tail}»`).toBe(true);
    }
  });

  it('🔴 РЕНДЕРОМ: при выключенных подсказках оговорка к p95 остаётся на экране', () => {
    const s: RunSummary = {
      kind: 'visible', pass: false, passRate: 0.4, p95: 12.3, p95Sd: 1, p95Ci: { lo: 11, hi: 13 },
      replications: 20, p95CiLevel: 0.95, slo: 10, cost: 100, budget: 300, withinBudget: true,
      stations: [], bottleneck: null, p95Weak: { usable: 3, clampedAtZero: false },
      loss: { count: 9, share: 0.4, maxAllowed: 0 },
    };
    const html = renderToStaticMarkup(createElement(P95Line, { s }));
    // everything without which a number lies must be OUTSIDE the hint layer
    for (const needle of ['интервал — разброс между репликациями', 'мало данных', 'потеряно', 'номинальные']) {
      const idx = html.indexOf(needle);
      expect(idx, `нет на экране: ${needle}`).toBeGreaterThan(0);
      const open = html.lastIndexOf('<', idx);
      const wrappers = [...html.slice(0, idx).matchAll(/<(span|div|b)\b[^>]*>/g)].slice(-4).map((m) => m[0]).join(' ');
      expect(`${html.slice(open, idx)} ${wrappers}`, `оговорка «${needle}» гасится подсказками`).not.toMatch(/\bhint\b/);
    }
  });

  it('🔴 РЕНДЕРОМ: предупреждение о расхождении схемы со сдачей не гасится', () => {
    const html = renderToStaticMarkup(createElement(CanvasDiffNote, {
      diff: { kind: 'differs', diffs: ['приборы BAR: на схеме 2, сдаётся 1'] }, canApply: true, onApply: () => {},
    }));
    expect(html).toContain('Схема не совпадает');
    expect(html, 'предупреждение целиком под слоем hint').not.toMatch(/<div[^>]*class="[^"]*\bhint\b[^"]*"[^>]*>[\s\S]*Схема не совпадает/);
    expect(html).not.toMatch(/\bhint\b/);
  });

  /*
   * Caveats living in branches that cannot be rendered without the store. The TAG
   * STANDING IMMEDIATELY BEFORE the text is checked: the first version took the nearest
   * '<' on the left and hit the NESTED <b>, so a hint on the wrapper slipped
   * through. The list is not "what came to mind" but a rule: if a number
   * reads wrongly without the line, it is not a hint.
   */
  const NEVER_HIDDEN: Array<[string, string]> = [
    ['TaskDock.tsx', 'вклад в задержку считается при СТАРТЕ'],
    ['TaskDock.tsx', 'Без задачи Конструктор'],
    ['TaskDock.tsx', 'T2 откроется'],
    ['SandboxPanel.tsx', 'НЕ критерий сдачи'],
    ['SandboxPanel.tsx', 'Два p95 — РАЗНЫЕ величины'],
  ];
  for (const [file, needle] of NEVER_HIDDEN) {
    it(`«${needle.slice(0, 32)}…» не гасится подсказками (${file})`, () => {
      const src = readFileSync(join(here, file), 'utf-8');
      const i = src.indexOf(needle);
      expect(i, `текста нет в ${file} — замок стережёт пустоту`).toBeGreaterThan(0);
      // the nearest OPENING tag before the text, skipping closing tags and text
      const before = src.slice(0, i);
      const tags = [...before.matchAll(/<[a-zA-Z][^>]*>/g)];
      const owner = tags[tags.length - 1]![0];
      expect(owner, `обёртка «${needle.slice(0, 20)}…» под слоем hint`).not.toMatch(/className="[^"]*\bhint\b/);
    });
  }

  it('переключатель подсказок жив: вызов не закомментирован и атрибут ставится', () => {
    const app = stripComments(readFileSync(join(here, '..', 'App.tsx'), 'utf-8'));
    expect(app).toMatch(/onClick=\{\(\) => toggleHints\(\)\}/);
    expect(app).toMatch(/dataset\['hints'\] = hints \? 'on' : 'off'/);
    const store = stripComments(readFileSync(join(here, '..', 'store.ts'), 'utf-8'));
    expect(store).toMatch(/toggleHints: \(\) => \{/);
    expect(store).toMatch(/localStorage\.setItem\(HINTS_KEY/);
  });
});

describe('два прогона на экране различимы (замер CDP 17.09)', () => {
  const src = readFileSync(join(here, 'SandboxPanel.tsx'), 'utf-8');
  const dock = readFileSync(join(here, 'TaskDock.tsx'), 'utf-8');

  it('кнопки называют, ЧТО гоняют: схему или задачу', () => {
    expect(src).toContain('>▶ Прогон схемы</button>');
    expect(src).not.toMatch(/>▶ Прогон<\/button>/);
    expect(dock).toContain('>▶ Прогон задачи</button>');
  });

  it('пустое состояние колонки показателей называет нужную кнопку и отличает её от прогона задачи', () => {
    const i = src.indexOf('Показателей пока нет');
    const block = src.slice(i, i + 700);
    expect(block).toContain('▶ Прогон схемы');
    expect(block).toContain('▶ Прогон задачи');
  });
});

describe('🔴 схема не из этой задачи — сказано прямо (ревью 17.09)', () => {
  it('предупреждение называет последствие и даёт открыть схему задачи', () => {
    const t = flat(createElement(CanvasDiffNote, { diff: { kind: 'not-loaded' }, canApply: true, onApply: () => {} }));
    expect(t).toContain('На схеме не сеть этой задачи');
    expect(t).toContain('правки холста на вердикт не влияют');
    expect(t).toContain('Открыть схему задачи');
  });

  it('оно не гасится подсказками', () => {
    const html = renderToStaticMarkup(createElement(CanvasDiffNote, { diff: { kind: 'not-loaded' }, canApply: true, onApply: () => {} }));
    expect(html).not.toMatch(/\bhint\b/);
  });

  it('панель задачи считает состояние «не загружено», когда origin чужой', () => {
    const src = readFileSync(join(here, 'TaskDock.tsx'), 'utf-8')
      .replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
    expect(src).toMatch(/origin !== null && origin\.taskId === task\.id[\s\S]{0,120}\{ kind: 'not-loaded' \}/);
    expect(src).toMatch(/if \(canvasDiff\?\.kind === 'not-loaded'\) \{[\s\S]{0,120}loadFromTask\(task, config\)/);
  });
});

describe('мелочи, которые ревью замерило (17.09)', () => {
  const css = readFileSync(join(here, '..', 'styles.css'), 'utf-8');

  it('цели нажатия вкладок не ниже порога проекта', () => {
    const tab = /\.tab \{([^}]*)\}/.exec(css)![1]!;
    expect(tab).toMatch(/min-height: var\(--tap\)/);
  });

  it('на телефоне инструменты прогона идут сразу за схемой, а выключатель подсказок доступен', () => {
    // there may be several rule blocks for one width — read ALL
    const mq = [...css.matchAll(/@media \(max-width: 1020px\) \{([\s\S]*?)\n\}/g)].map((m) => m[1]).join('\n');
    /* No regex from a template: `${sel} \{ order: (\d+)` in a template string
       loses its escaping — `\d` becomes the letter d, and the lock looks for "d+". */
    const ord = (sel: string): number => {
      const line = mq.split('\n').find((l) => l.includes(sel) && l.includes('order:'));
      expect(line, `нет правила порядка для ${sel}`).toBeTruthy();
      return Number(/order:\s*(-?\d+)/.exec(line!)![1]);
    };
    expect(ord('.sandbox-side--task')).toBe(1);
    expect(ord('.center')).toBeLessThan(ord('.work-bar'));
    expect(ord('.work-bar')).toBeLessThan(ord('.sandbox-side--results'));
    expect(ord('.hints-toggle')).toBe(-1);
  });

  it('числовые поля просят числовую клавиатуру', () => {
    const src = readFileSync(join(here, 'SandboxPanel.tsx'), 'utf-8');
    expect(src).toMatch(/inputMode=\{int \? 'numeric' : 'decimal'\}/);
  });

  it('текст метрик узла красится измеренным токеном, а не заливкой ступени', () => {
    const vis = readFileSync(join(here, 'NodeVisuals.tsx'), 'utf-8');
    expect(vis).toMatch(/color: heatTextColor\(state\.heat\?\.level\)/);
    const heat = readFileSync(join(here, '..', 'logic', 'heatmap.ts'), 'utf-8');
    for (const token of ['--good-text', '--caution-text', '--warn-text', '--crit-text']) {
      expect(heat).toContain(token);
    }
  });

  it('единица измерения поля НЕ гаснет подсказками, имя поля — в подсказке при наведении', () => {
    const src = readFileSync(join(here, 'SandboxPanel.tsx'), 'utf-8');
    expect(src).toMatch(/<span className="field__unit">\{unit\}<\/span>/);
    expect(src).not.toMatch(/field__unit hint/);
    expect(src).toMatch(/title=\{code !== undefined \? `в выгрузке: \$\{code\}` : undefined\}/);
  });

  it('открытая вкладка переживает перезагрузку', () => {
    const store = readFileSync(join(here, '..', 'store.ts'), 'utf-8')
      .replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
    expect(store).toMatch(/localStorage\.setItem\(VIEW_KEY, v\)/);
    expect(store).toMatch(/view: readView\(\)/);
  });
});

describe('шапка управления компактна и ничего не прячет (18.09)', () => {
  const src = readFileSync(join(here, 'SandboxPanel.tsx'), 'utf-8');
  const css = readFileSync(join(here, '..', 'styles.css'), 'utf-8');

  it('органы управления живут в ОДНОМ ряду шапки', () => {
    const i = src.indexOf('className="appbar__row"');
    const j = src.indexOf('</div>', src.indexOf('appbar__numbers'));
    const block = src.slice(i, j);
    for (const control of ['▶ Прогон схемы', '↶ (', '↺ Сброс', '⚙ Параметры']) {
      expect(block, `орган «${control}» ушёл из шапки`).toContain(control);
    }
  });

  it('параметры прогона доступны одним кликом, а не спрятаны', () => {
    const i = src.indexOf('className="pop"');
    const block = src.slice(i, i + 700);
    expect(block).toContain('<summary');           // opens with a click
    expect(block).toContain('сид');
    expect(block).toContain('репликаций');
    expect(css).not.toMatch(/\.pop__body \{[^}]*display: none/);
  });

  it('🔴 первая проблема валидации напечатана, а не свёрнута', () => {
    const t = flat(createElement(IssueLine, {
      items: [{ where: 'S1', text: 'узел на грани насыщения' }, { text: 'вторая беда' }], kind: 'warn' as const,
    }));
    expect(t).toContain('⚠ [S1] узел на грани насыщения');
    // "N more" is a summary: `visibleText` cuts details out whole, though a person
    // sees the disclosure header. So the disclosure is checked on the markup.
    const two = renderToStaticMarkup(createElement(IssueLine, {
      items: [{ where: 'S1', text: 'узел на грани насыщения' }, { text: 'вторая беда' }], kind: 'warn' as const,
    }));
    expect(two).toContain('ещё 1');
    // the second is under the disclosure, but the first must always be visible
    const html = renderToStaticMarkup(createElement(IssueLine, {
      items: [{ text: 'первая' }, { text: 'вторая' }], kind: 'error' as const,
    }));
    expect(html.indexOf('первая')).toBeLessThan(html.indexOf('<details'));
  });

  it('одна проблема — без «ещё», ноль проблем — без строки', () => {
    expect(renderToStaticMarkup(createElement(IssueLine, { items: [{ text: 'одна' }], kind: 'warn' as const }))).not.toContain('ещё');
    expect(renderToStaticMarkup(createElement(IssueLine, { items: [], kind: 'warn' as const }))).toBe('');
  });

  it('числа прогона стоят в шапке своей строкой, а не в тесном ряду', () => {
    // the meaning, not the exact string: the numbers are a DIRECT child of the header, not an element of the tight row
    const row = src.indexOf('className="appbar__row"');
    const rowEnd = src.indexOf('</div>', src.indexOf('challengeOn === null && <ChallengeSection />'));
    const numbers = src.indexOf('className="appbar__numbers"');
    expect(numbers).toBeGreaterThan(rowEnd);
    expect(row).toBeLessThan(rowEnd);
    expect(css).toMatch(/\.appbar__numbers \{[^}]*min-width: 0/);
    expect(css).not.toMatch(/\.appbar__numbers \{[^}]*flex: 1 1 320px/);
  });
});

describe('вердикт задачи живёт в колонке показателей (18.09)', () => {
  const dock = readFileSync(join(here, 'TaskDock.tsx'), 'utf-8');
  const sand = readFileSync(join(here, 'SandboxPanel.tsx'), 'utf-8');

  it('панель вердикта смонтирована НАД вкладками и не спрятана ни в одну', () => {
    const i = sand.indexOf('<TaskVerdictPanel />');
    const tabs = sand.indexOf('role="tablist" aria-label="Показатели прогона схемы"');
    expect(i).toBeGreaterThan(0);
    expect(i).toBeLessThan(tabs);
    expect(sand.slice(i - 200, i)).not.toMatch(/tab === '/);
  });

  it('без прогона панели нет, с прогоном — есть вердикт, таблица вклада и диагноз', () => {
    for (const needle of ['Результат задачи', 'вклад в задержку считается при СТАРТЕ', 'Сначала диагноз', '🏁 СДАНО']) {
      expect(dock, `ушло из панели вердикта: ${needle}`).toContain(needle);
    }
    expect(dock).toMatch(/if \(task === null \|\| \(visible === null && hidden === null\)\) return null;/);
  });

  it('панель задачи больше не держит вердикт у себя', () => {
    const i = dock.indexOf('export function TaskDock()');
    const body = dock.slice(i);
    expect(body).not.toContain('Результат задачи');
    expect(body).not.toContain('Сначала диагноз');
    // and the action controls stayed on the left
    expect(body).toContain('▶ Прогон задачи');
    expect(body).toContain('🏁 Сдать');
  });
});

describe('левая колонка вкладками (18.09)', () => {
  const sand = readFileSync(join(here, 'SandboxPanel.tsx'), 'utf-8');

  it('три вкладки настроек, узел — по умолчанию', () => {
    expect(sand).toMatch(/\['node', '🔧 Узел'\], \['net', '🕸 Сеть'\], \['store', '💾 Пресеты'\]/);
    expect(sand).toMatch(/useState<'node' \| 'net' \| 'store'>\('node'\)/);
  });

  it('клик по узлу на схеме открывает вкладку «Узел» — лишнего хода нет', () => {
    expect(sand).toMatch(/useEffect\(\(\) => \{ if \(selectedId !== null\) setLeftTab\('node'\); \}, \[selectedId\]\)/);
  });

  it('инспектор и пресеты монтируются по своей вкладке', () => {
    expect(sand).toContain("{leftTab === 'node' && <Inspector />}");
    expect(sand).toMatch(/\{leftTab === 'store' && \(/);
  });
});

describe('находки ревью 18.09 закрыты', () => {
  const sand = readFileSync(join(here, 'SandboxPanel.tsx'), 'utf-8');
  const css = readFileSync(join(here, '..', 'styles.css'), 'utf-8');
  const vis = readFileSync(join(here, 'NodeVisuals.tsx'), 'utf-8');

  it('холодный вход открывает схему задачи сам, пока человек ничего не строил (В3: и терять нечего)', () => {
    expect(sand).toMatch(/if \(taskNow !== null && coldLoadAllowed\(true, useSandboxStore\.getState\(\)\)\) loadFromTask\(taskNow, configNow\)/);
    // loadFromTask is no longer called anywhere in the Constructor outside this condition
    expect((sand.match(/loadFromTask\(taskNow, configNow\)/g) ?? []).length).toBe(1);
  });

  it('статус в шапке — одна строка: длинный текст не ломает ряд', () => {
    const rule = /\.appbar__status \{([^}]*)\}/.exec(css)![1]!;
    expect(rule).toMatch(/white-space: nowrap/);
    expect(rule).toMatch(/text-overflow: ellipsis/);
  });

  it('раскрытие параметров сдвигает содержимое, а не накрывает его', () => {
    const body = /\.pop__body \{([^}]*)\}/.exec(css)![1]!;
    expect(body, 'всплывающий слой закрывал вход в челлендж и числа').not.toMatch(/position: absolute/);
    expect(css).toMatch(/\.pop\[open\] \{ flex: 1 1 100%; \}/);
  });

  it('сказано, ЧЕЙ прогон: схемы — во вкладках, задачи — в блоке «Результат задачи»', () => {
    expect(sand).toContain('Показатели прогона СХЕМЫ');
    expect(sand).toContain('прогон схемы:');
    const i = sand.indexOf('Показателей пока нет');
    expect(sand.slice(i, i + 900)).toContain('в блоке «Результат задачи»');
  });

  it('значок ступени красится текстовым токеном (был контраст 1.92:1)', () => {
    expect(vis).toMatch(/color: heatTextColor\(heat\.level\)/);
    expect(vis).not.toMatch(/color: heat\.color/);
  });
});
