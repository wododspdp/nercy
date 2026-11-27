/**
 * In the STOP phase of a diagnosis (`phase === 'diagnosing'`) the store locks network editing, while the buttons
 * of the network tab (add person, add department, add station, add rule…) stayed active and silently did
 * nothing. The lock has two layers:
 *  1) render: under the lock (`NetEditLockOverride` = true) the buttons are disabled and labelled "network editing
 *     is closed until the diagnosis", without the lock — active (a control that the test sees the difference);
 *  2) source parsing: EVERY edit control (button/select/input/NumInput) in the panels of the network tab must
 *     carry the lock — otherwise a new control added tomorrow will again "silently do nothing". Exceptions are
 *     listed by name: node selection and cosmetics the store allows in STOP (a person's name, a department name, a
 *     person's department from the existing ones). The detector has a positive control on a deliberately unlocked button.
 */
import { describe, expect, it } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { RENTAL_LIKE } from '../logic/motivation-rental.fixture.js';
import { MotivationEditorView, type OrgActions } from './MotivationEditor.js';
import { NodesPanel, NetEditLockOverride, NET_EDIT_LOCK_TITLE } from './sandbox-tools.js';
import { ResourcePoolEditor, RulesEditor, SourceInspector, Inspector, ApprovalEditorView, MeetingEditorView, EdgeClassToggles } from './SandboxPanel.js';
import { defaultSandboxNet, type SandboxClass } from '../logic/sandbox.js';

const NOOP: OrgActions = { rename: () => {}, add: () => {}, remove: () => {}, updateRole: () => {}, setPersonDepartment: () => {}, setPersonIncome: () => {} };

function render(el: React.ReactElement, locked: boolean): string {
  return renderToStaticMarkup(React.createElement(NetEditLockOverride.Provider, { value: locked }, el));
}

/** The opening tag of the button with this text (between `<button` and `>text</button>`). */
function buttonTag(html: string, text: string): string {
  const end = html.indexOf(`>${text}</button>`);
  expect(end, `кнопка «${text}» не найдена`).toBeGreaterThan(0);
  const start = html.lastIndexOf('<button', end);
  return html.slice(start, end + 1);
}

describe('Б-363: кнопки правки сети в СТОП-фазе выключены и подписаны', () => {
  // Departments: the view takes the lock as a prop (the `MotivationEditor` wrapper reads it from `useNetEditLocked`)
  const cases: Array<[string, (locked: boolean) => React.ReactElement, string[]]> = [
    ['Ноды', () => React.createElement(NodesPanel), ['+ станция', '− удалить']],
    ['Пул людей', () => React.createElement(ResourcePoolEditor), ['+ человек']],
    ['Контуры', () => React.createElement(RulesEditor), ['+ правило']],
    ['Отделы', (locked) => React.createElement(MotivationEditorView, { net: RENTAL_LIKE, on: NOOP, locked }), ['+ отдел']],
  ];
  for (const [name, el, buttons] of cases) {
    it(`${name}: ${buttons.join(', ')}`, () => {
      const on = render(el(true), true);
      const off = render(el(false), false);
      for (const b of buttons) {
        const tOn = buttonTag(on, b);
        expect(tOn).toMatch(/\sdisabled=""/);
        expect(tOn).toContain(`title="${NET_EDIT_LOCK_TITLE}"`);
        // control: without the lock "add station" and the others (except "remove" with a single station) are active and have no lock label
        const tOff = buttonTag(off, b);
        expect(tOff).not.toContain(NET_EDIT_LOCK_TITLE);
        if (b !== '− удалить') expect(tOff).not.toMatch(/\sdisabled=""/);
      }
    });
  }

  it('Отделы под замком: роль, доход, сдельная часть, «+ свой доход» выключены; название отдела и отдел человека — нет', () => {
    const html = render(React.createElement(MotivationEditorView, { net: RENTAL_LIKE, on: NOOP, locked: true }), true);
    for (const b of ['✕ доход', '+ сдельная часть']) expect(buttonTag(html, b)).toMatch(/\sdisabled=""/);
    expect(html).toMatch(/<select[^>]*aria-label="роль-источник"[^>]*disabled=""/);
    expect(html).toMatch(/<input type="checkbox"[^>]*disabled=""/);
    // cosmetics: the store allows it in STOP — the field is not disabled
    expect(html).not.toMatch(/<input[^>]*aria-label="название отдела"[^>]*disabled=""/);
    expect(html).not.toMatch(/<select[^>]*aria-label="отдел: [^"]*"[^>]*disabled=""/);
    const free = render(React.createElement(MotivationEditorView, { net: RENTAL_LIKE, on: NOOP, locked: false }), false);
    expect(free).not.toContain('disabled=""');
  });

  it('строка-объяснение над инструментами — только под замком', () => {
    expect(render(React.createElement(NodesPanel), true)).toContain('data-net-edit-lock');
    expect(render(React.createElement(NodesPanel), false)).not.toContain('data-net-edit-lock');
  });
});

// ── source parsing: every edit control in the network panels carries the lock ──

const here = dirname(fileURLToPath(import.meta.url));
const src = (f: string): string => readFileSync(join(here, f), 'utf8').replace(/\r\n/g, '\n');

function bodyOf(file: string, fn: string): string {
  const s = src(file);
  const at = s.indexOf(`function ${fn}(`);
  expect(at, `${file}: нет function ${fn}`).toBeGreaterThan(0);
  const next = s.indexOf('\nfunction ', at + 10);
  const nextExp = s.indexOf('\nexport function ', at + 10);
  const ends = [next, nextExp].filter((x) => x > 0);
  return s.slice(at, ends.length > 0 ? Math.min(...ends) : s.length);
}

/** Opening tags of controls without the lock (`lockAttrs` / `disabled={locked`) and not in the allowed list. */
function unlockedControls(body: string, allowed: RegExp[]): string[] {
  const out: string[] = [];
  const re = /<(button|select|input|NumInput)\b/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(body)) !== null) {
    // end of the opening tag: the first `>` outside curly braces
    let depth = 0;
    let i = m.index + 1;
    for (; i < body.length; i++) {
      const c = body[i];
      if (c === '{') depth++;
      else if (c === '}') depth--;
      else if (c === '>' && depth === 0 && body[i - 1] !== '=') break;
    }
    const tag = body.slice(m.index, i + 1);
    // also `disabled={other || locked}` (the field is disabled for its own reason too — a challenge, a curve computation);
    // in the step window the lock flag is called `netLocked`
    if (/lockAttrs\(\s*(?:locked|netLocked)\b|disabled=\{(?:locked|netLocked)\b|disabled=\{[^{}]*\|\|\s*(?:locked|netLocked)\}/.test(tag)) continue;
    if (allowed.some((a) => a.test(tag))) continue;
    out.push(tag.replace(/\s+/g, ' ').slice(0, 160));
  }
  return out;
}

describe('Б-363: разбор исходника — новый контрол правки сети без замка упадёт здесь', () => {
  const panels: Array<[string, string, RegExp[]]> = [
    // node selection is not an edit
    ['sandbox-tools.tsx', 'NodesPanel', [/onClick=\{\(\) => select\(/]],
    // a person's name is cosmetic (setResourceLabel is allowed in STOP)
    ['SandboxPanel.tsx', 'ResourcePoolEditor', [/setResourceLabel/]],
    ['SandboxPanel.tsx', 'RulesEditor', []],
    ['MotivationEditor.tsx', 'IncomeEditorView', []],
    // a department name (orgRenameDepartment) is cosmetic
    ['MotivationEditor.tsx', 'DepartmentCard', [/aria-label="название отдела"/]],
    // a person's department from the existing ones — allowed in STOP
    ['MotivationEditor.tsx', 'MotivationEditorView', [/aria-label=\{`отдел: /]],
    // the source (λ, CV, shape, patience; the profile — by the `disabled` prop in SourceProfile) and the 8 prices of the money screen
    ['SandboxPanel.tsx', 'SourceInspector', []],
    // the U-curve button is a computation, not a network edit
    ['SandboxPanel.tsx', 'EconomicsPanel', [/buildCurve\(target\)/]],
    // the step window and its nested editors; the step name (setLabel) is cosmetic, the store allows it in STOP
    ['SandboxPanel.tsx', 'Inspector', [/setLabel\(/]],
    ['SandboxPanel.tsx', 'PoolSwitch', []],
    ['SandboxPanel.tsx', 'StaffingEditor', []],
    ['SandboxPanel.tsx', 'ApprovalEditorView', []],
    ['SandboxPanel.tsx', 'MeetingEditorView', []],
    ['SandboxPanel.tsx', 'EdgeClassToggles', []],
    ['SandboxPanel.tsx', 'RetryEditor', []],
  ];
  for (const [file, fn, allowed] of panels) {
    it(`${fn}: все контролы правки заперты`, () => {
      const body = bodyOf(file, fn);
      expect(body).toMatch(/<(button|select|input|NumInput)\b/);
      expect(unlockedControls(body, allowed)).toEqual([]);
    });
  }

  it('положительный контроль детектора: незапертая кнопка и NumInput находятся, запертые — нет', () => {
    const sample = [
      '<button onClick={() => add()}>+ x</button>',
      '<NumInput width={44} value={v} onCommit={(v) => set(v)} />',
      '<button {...lockAttrs(locked)} onClick={() => add()}>+ y</button>',
      '<NumInput value={v} disabled={locked} onCommit={(v) => v !== undefined && set(v)} />',
    ].join('\n');
    const found = unlockedControls(sample, []);
    expect(found).toHaveLength(2);
    expect(found[0]).toContain('add()');
    expect(found[1]).toContain('NumInput');
    // "own reason || locked" — locked; own reason without the lock — not
    const b430 = unlockedControls('<NumInput value={v} disabled={busy || locked} onCommit={(v) => set(v)} />\n<NumInput value={v} disabled={busy} onCommit={(v) => set(v)} />', []);
    expect(b430).toHaveLength(1);
    expect(b430[0]).toContain('disabled={busy}');
    // `netLocked` is the lock; a similar name (`netLockedHint`) is not
    const b452 = unlockedControls('<NumInput disabled={netLocked} value={v} />\n<select {...lockAttrs(netLocked)} />\n<button {...lockAttrs(netLockedHint)} />', []);
    expect(b452).toHaveLength(1);
    expect(b452[0]).toContain('netLockedHint');
  });

  it('Б-452: окно шага берёт замок из СТОП-фазы и раздаёт его вложенным редакторам', () => {
    const insp = bodyOf('SandboxPanel.tsx', 'Inspector');
    expect(insp).toMatch(/const netLocked = useNetEditLocked\(\);/);
    for (const el of ['PoolSwitch', 'StaffingEditor', 'ApprovalEditor', 'MeetingEditor', 'EdgeClassToggles', 'RetryEditor']) {
      expect(insp, el).toMatch(new RegExp(`<${el} [^>]*locked=\\{netLocked\\}`));
    }
    expect(bodyOf('SandboxPanel.tsx', 'ApprovalEditor')).toMatch(/<ApprovalEditorView [^]*locked=\{locked\} \/>/);
    expect(bodyOf('SandboxPanel.tsx', 'MeetingEditor')).toMatch(/<MeetingEditorView [^]*locked=\{locked\} \/>/);
  });

  it('Б-430: у источника и цен экрана денег замок — признак СТОП-фазы (`useNetEditLocked`), а не константа', () => {
    const ec = bodyOf('SandboxPanel.tsx', 'EconomicsPanel');
    expect(ec).toMatch(/const locked = useNetEditLocked\(\);/);
    expect(ec.match(/<NumInput [^>]*disabled=\{curveRunning \|\| locked\}/g)).toHaveLength(8);
    expect(ec).toContain('{locked && <div className="note t-warn" data-net-edit-lock=""');
    expect(bodyOf('SandboxPanel.tsx', 'Inspector')).toMatch(/const netLocked = useNetEditLocked\(\);[\s\S]*<SourceInspector [^>]*locked=\{netLocked\} \/>/);
  });
});

describe('Б-430: источник в СТОП-фазе — поля выключены и подписаны (рендер)', () => {
  const net = defaultSandboxNet();
  // as in the app: the `locked` prop and the lock flag of `NumInput` (context) come from the same STOP phase
  const html = (locked: boolean): string =>
    render(React.createElement(SourceInspector, { net, challenge: null, setSource: () => {}, locked }), locked);
  const numInputs = (h: string): string[] => [...h.matchAll(/<input inputMode="decimal"[^>]*>/g)].map((m) => m[0]);
  it('под замком: λ, CV, терпение выключены с title замка; форма и профиль — тоже; строка-объяснение есть', () => {
    const on = html(true);
    const ins = numInputs(on);
    expect(ins.length).toBeGreaterThanOrEqual(3);
    for (const t of ins.slice(0, 3)) {
      expect(t).toMatch(/\sdisabled=""/);
      expect(t).toContain(`title="${NET_EDIT_LOCK_TITLE}"`);
    }
    const shape = /<select data-testid="shape-source"[^>]*>/.exec(on)![0];
    expect(shape).toMatch(/\sdisabled=""/);
    expect(shape).toContain(`title="${NET_EDIT_LOCK_TITLE}"`);
    expect(on).toContain('data-net-edit-lock=""');
    expect(on).toContain(`λ, разброс, форма, профиль, терпение: ${NET_EDIT_LOCK_TITLE}`);
    expect(on).toMatch(/<select disabled=""/); // the λ(t) profile mode
  });
  it('без замка: поля активны, подписи замка нет', () => {
    const off = html(false);
    expect(numInputs(off).length).toBeGreaterThanOrEqual(3);
    for (const t of numInputs(off)) expect(t).not.toMatch(/\sdisabled=""/);
    expect(off).not.toContain(NET_EDIT_LOCK_TITLE);
    expect(/<select data-testid="shape-source"[^>]*>/.exec(off)![0]).not.toMatch(/disabled=""/);
    expect(off).not.toMatch(/<select disabled=""/);
  });
});

describe('Б-452: окно шага в СТОП-фазе — поля выключены и подписаны (рендер)', () => {
  // the store returns the initial state on a server render: the default network, step S1 selected — we draw its window;
  // the step's business description (`setBusiness`) is text, not physics: the store allows it in STOP, it is open — we cut it off
  const BUSINESS = '🏷 Бизнес-описание';
  const html = (locked: boolean): string => {
    const h = render(React.createElement(Inspector), locked);
    expect(h).toContain(BUSINESS);
    return h.slice(0, h.indexOf(BUSINESS));
  };
  const numInputs = (h: string): string[] => [...h.matchAll(/<input inputMode="(?:decimal|numeric)"[^>]*>/g)].map((m) => m[0]);
  const selects = (h: string): string[] => [...h.matchAll(/<select[^>]*>/g)].map((m) => m[0]);

  it('под замком: время, разброс, исполнители, места, доля связи, форма, «куда», 🔁, + куда ещё, смены, пул — выключены с подписью', () => {
    const on = html(true);
    expect(on).toContain('<h3>Станция S1</h3>');
    const ins = numInputs(on);
    expect(ins.length).toBeGreaterThanOrEqual(5); // time, spread, performers, places, share
    for (const t of ins) {
      expect(t).toMatch(/\sdisabled=""/);
      expect(t).toContain(`title="${NET_EDIT_LOCK_TITLE}"`);
    }
    const sel = selects(on);
    expect(sel.length).toBeGreaterThanOrEqual(2); // shape + "where next"
    for (const t of sel.filter((s) => !/aria-label="отдел/.test(s))) {
      expect(t, t).toMatch(/\sdisabled=""/);
      expect(t, t).toContain(`title="${NET_EDIT_LOCK_TITLE}"`);
    }
    for (const b of ['🔁', '+ куда ещё', '→ брать людей из пула', '+ рабочий день', '+ планёрка', '+ согласование']) {
      const t = buttonTag(on, b);
      expect(t, b).toMatch(/\sdisabled=""/);
      expect(t, b).toContain(`title="${NET_EDIT_LOCK_TITLE}"`);
    }
    expect(on).toContain(`🔒 Время, разброс, форма, исполнители, места, связи: ${NET_EDIT_LOCK_TITLE}`);
    // the step name is cosmetic: open
    expect(on).toMatch(/<input style="[^"]*" value="[^"]*"\/>/);
    expect(on).not.toMatch(/<input style="[^"]*" value="[^"]*" disabled=""/);
  });

  it('без замка: поля и кнопки активны, подписи замка нет (контроль)', () => {
    const off = html(false);
    expect(off).toContain('<h3>Станция S1</h3>');
    for (const t of numInputs(off)) expect(t).not.toMatch(/\sdisabled=""/);
    for (const t of selects(off)) expect(t).not.toMatch(/\sdisabled=""/);
    for (const b of ['🔁', '+ куда ещё', '→ брать людей из пула', '+ рабочий день', '+ планёрка']) {
      expect(buttonTag(off, b), b).not.toMatch(/\sdisabled=""/);
    }
    expect(off).not.toContain(NET_EDIT_LOCK_TITLE);
    expect(off).not.toContain('data-net-edit-lock');
  });

  it('вложенные: согласование и планёрка (заданы), тумблеры классов — под замком выключены, без замка активны', () => {
    const st = { ...defaultSandboxNet().stations[0]!, approval: { share: 0.5, by: 'P1', mean: 0.25 }, meeting: { share: 0.3, period: 24, at: 10, mean: 0.5 } };
    const people = [{ id: 'P1', label: 'Аня' }];
    const classes: SandboxClass[] = [{ id: 'срочный', share: 0.5, priority: 0 }, { id: 'обычный', share: 0.5, priority: 1 }];
    const views = (locked: boolean): string => render(React.createElement('div', null,
      React.createElement(ApprovalEditorView, { st, people, onChange: () => {}, locked }),
      React.createElement(MeetingEditorView, { st, onChange: () => {}, locked }),
      React.createElement(EdgeClassToggles, { stationId: st.id, out: st.out, classes, setEdge: () => {}, locked }),
    ), locked);
    const on = views(true);
    expect(numInputs(on).length).toBe(7); // share, time, approval cv + 4 fields of the stand-up meeting
    for (const t of [...numInputs(on), ...selects(on)]) expect(t, t).toMatch(/\sdisabled=""/);
    for (const b of ['✕', 'срочный', 'обычный']) expect(buttonTag(on, b), b).toContain(`title="${NET_EDIT_LOCK_TITLE}"`);
    const off = views(false);
    expect(numInputs(off).length).toBe(7);
    expect(off).not.toContain('disabled=""');
    expect(off).not.toContain(NET_EDIT_LOCK_TITLE);
  });
});
