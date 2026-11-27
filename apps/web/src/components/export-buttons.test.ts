/**
 * Ф51 (ревью-2, LOW-12): ПРОВОДКА КНОПОК ВЫГРУЗКИ.
 *
 * Обещание коммита про предел размера: «человек узнаёт цену ДО клика». Пока это
 * обещание жило в JSX, оно держалось на честном слове — ревьюер вставил `throw`
 * в тело `RunExportPanel`, и набор из 3260 тестов не заметил.
 *
 * Здесь рендерится чистая `ExportButtons` (`renderToStaticMarkup`, окружение
 * `node`, без новых зависимостей) — тот же приём, что у `BalanceView`,
 * `DistributionView` и `WarmupDiagnosisView`.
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
  /* У JSON строк нет. Кнопка печатала «1010 строк» при 21 957 физических
     строках в файле — число не про этот файл вовсе, и гейт в тех же единицах
     давал отказ только на ~450 МБ при пороге, который ставился ради 31 МБ. */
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
    /* ⚠ «содержит МБ» — НЕ проверка: мутация «печатать ~0.0 МБ» её пережила
       (ревью Ф52). Тот же рецидив уже чинили в export-review.test.ts — здесь он
       остался. Кнопка обязана назвать РАЗМЕР. */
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
    // ревью-3: цена жила в `title`, то есть открывалась наведением мыши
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
    // раньше видимая плашка зажигалась по лимиту Excel (1 048 576), а отказ
    // наступал на 800 000 — в промежутке кнопка выглядела обычной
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
