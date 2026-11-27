/**
 * WIRING OF THE EXPORT BUTTONS.
 *
 * The promise about the size limit: "a person learns the price BEFORE the click". While that
 * promise lived in JSX it rested on trust — a `throw` inserted into the body of
 * `RunExportPanel` went unnoticed by the whole suite.
 *
 * Here the pure `ExportButtons` is rendered (`renderToStaticMarkup`, the `node`
 * environment, no new dependencies) — the same technique as `BalanceView`,
 * `DistributionView` and `WarmupDiagnosisView`.
 */
import { describe, it, expect } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ExportButtons } from './SandboxPanel.js';
import { EXPORT_ROWS_HARD_LIMIT, EXPORT_BYTES_HARD_LIMIT } from '../logic/export-run.js';
import { visibleMarkup } from './Why.js';

const render = (files: Array<{ name: string; rows?: number; bytes?: number }>): string =>
  renderToStaticMarkup(createElement(ExportButtons, { files, onPick: () => undefined }));

describe('🔴 Ф52 п.4: файл, который меряется ВЕСОМ, называет вес, а не строки', () => {
  /* JSON has no rows. The button used to print "1010 rows" for 21 957 physical
     lines in the file — a number not about this file at all, and the gate in the same units
     refused only at ~450 MB with a threshold that was set for 31 MB. */
  it('под пределом: вес видимым текстом в мегабайтах', () => {
    const vis = visibleMarkup(render([{ name: 'run.json', bytes: 3 * 1024 * 1024 }]));
    expect(vis).toContain('run.json');
    expect(vis).toContain('3.0 МБ');
    expect(vis).not.toContain('строк');
  });

  it('за пределом веса: видимое ⛔ с ЧИСЛОМ, а не обычная кнопка', () => {
    const heavy = EXPORT_BYTES_HARD_LIMIT * 2;
    const vis = visibleMarkup(render([{ name: 'run.json', bytes: heavy }]));
    expect(vis).toContain('⛔');
    expect(vis).toContain('не выгрузится');
    /* ⚠ "contains MB" is NOT a check: the mutation "print ~0.0 MB" survived it.
       The same relapse was once fixed in export-review.test.ts — it remained
       here. The button must state the SIZE. */
    expect(vis).toMatch(/~\d+\.\d+ МБ/);
    expect(vis).toContain(`~${(heavy / 1048576).toFixed(1)} МБ`);
  });

  it('ровно на пределе — ещё выдаётся: граница не съезжает', () => {
    const vis = visibleMarkup(render([{ name: 'run.json', bytes: EXPORT_BYTES_HARD_LIMIT }]));
    expect(vis).not.toContain('⛔');
  });
});

describe('проводка: цена выгрузки видна ДО клика', () => {
  it('🔴 число строк — ВИДИМЫМ текстом, а не только в подсказке', () => {
    // the price used to live in `title`, i.e. it opened on mouse hover
    const vis = visibleMarkup(render([{ name: 'series.csv', rows: 25_000 }]));
    expect(vis).toContain('series.csv');
    expect(vis).toContain('25');
    expect(vis).toContain('строк');
  });

  it('🔴 за пределом выдачи — видимое ⛔, а не обычная кнопка', () => {
    const vis = visibleMarkup(render([{ name: 'lead-times.csv', rows: EXPORT_ROWS_HARD_LIMIT * 2 }]));
    expect(vis).toContain('⛔');
    expect(vis).toContain('не выгрузится');
  });

  it('🔴 СЛЕПАЯ ПОЛОСА закрыта: 900 000 строк тоже кричит видимо', () => {
    // earlier the visible banner lit up at the Excel limit (1 048 576), while the refusal
    // came at 800 000 — in between the button looked ordinary
    const vis = visibleMarkup(render([{ name: 'lead-times.csv', rows: 900_000 }]));
    expect(vis).toContain('⛔');
    expect(vis).toContain('900');
  });

  it('лёгкий файл называет цену спокойно, без тревоги', () => {
    const vis = visibleMarkup(render([{ name: 'meta.csv', rows: 12 }]));
    expect(vis).toContain('12');
    expect(vis).not.toContain('⛔');
    expect(vis).not.toContain('не выгрузится');
  });

  it('файл без объявленного числа строк рисуется без «undefined»', () => {
    const vis = visibleMarkup(render([{ name: 'meta.csv' }]));
    expect(vis).toContain('meta.csv');
    expect(vis).not.toContain('undefined');
  });
});
