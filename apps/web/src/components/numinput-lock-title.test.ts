/**
 * Number fields (`NumInput`) disabled in the STOP phase of a diagnosis carry the reason label at the field itself
 * (like buttons through `lockAttrs`), not only as a line above the panel. A field disabled for another reason outside STOP
 * carries no lock label; one enabled under the lock (not a network edit) — neither.
 */
import { describe, expect, it } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { RENTAL_LIKE } from '../logic/motivation-rental.fixture.js';
import { MotivationEditorView, type OrgActions } from './MotivationEditor.js';
import { NetEditLockOverride, NET_EDIT_LOCK_TITLE } from './sandbox-tools.js';
import { NumInput } from './SandboxPanel.js';

const NOOP: OrgActions = { rename: () => {}, add: () => {}, remove: () => {}, updateRole: () => {}, setPersonDepartment: () => {}, setPersonIncome: () => {} };
const render = (el: React.ReactElement, locked: boolean): string =>
  renderToStaticMarkup(React.createElement(NetEditLockOverride.Provider, { value: locked }, el));
const inputs = (html: string): string[] => html.match(/<input[^>]*>/g) ?? [];

describe('Б-414: выключенное в СТОП числовое поле подписано', () => {
  it('NumInput: выключено под замком — title замка; выключено вне замка или включено под замком — без него', () => {
    const num = (disabled: boolean): React.ReactElement => React.createElement(NumInput, { value: 3, onCommit: () => {}, disabled });
    const on = inputs(render(num(true), true))[0]!;
    expect(on).toMatch(/\sdisabled=""/);
    expect(on).toContain(`title="${NET_EDIT_LOCK_TITLE}"`);
    expect(inputs(render(num(true), false))[0]).not.toContain('title=');
    expect(inputs(render(num(false), true))[0]).not.toContain('title=');
  });

  it('панель «Отделы» под замком: каждое выключенное числовое поле подписано', () => {
    const html = render(React.createElement(MotivationEditorView, { net: RENTAL_LIKE, on: NOOP, locked: true }), true);
    const nums = inputs(html).filter((t) => t.includes('inputMode=') && t.includes('disabled=""'));
    expect(nums.length).toBeGreaterThan(0);
    for (const t of nums) expect(t).toContain(`title="${NET_EDIT_LOCK_TITLE}"`);
    // without the lock — no lock label anywhere
    expect(render(React.createElement(MotivationEditorView, { net: RENTAL_LIKE, on: NOOP, locked: false }), false)).not.toContain(NET_EDIT_LOCK_TITLE);
  });
});
