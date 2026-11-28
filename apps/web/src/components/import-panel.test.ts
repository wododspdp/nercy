/**
 * Browser check on a slice of the sales-team case: the refusal of "build a network from these measurements" was drawn at
 * the top of the panel — 50 000 px above the button, and the person saw "nothing happened". Now it is at the button.
 * The proof is in the browser (the error at 903–941 px in a 950 window); here is a lock on the place.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('./ImportPanel.tsx', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');

describe('Факт: отказ сборки сети — у кнопки', () => {
  it('buildNet пишет свою ошибку (не общую в начале панели) и сбрасывает её перед попыткой', () => {
    const body = src.slice(src.indexOf('const buildNet'), src.indexOf('return (', src.indexOf('const buildNet')));
    expect(body).toMatch(/setBuildError\(null\);\s*try \{/);
    expect(body).toMatch(/setBuildError\(e instanceof InsufficientDataError \? e\.message : String\(e\)\);/);
    expect(body).not.toMatch(/setError\(/);
  });

  it('ошибка рисуется сразу после ряда с кнопкой и прокручивается в зону видимости', () => {
    const btn = src.indexOf('Собрать сеть по этим замерам →');
    const err = src.indexOf('{buildError !== null && (');
    expect(btn).toBeGreaterThan(0);
    expect(err).toBeGreaterThan(btn);
    expect(src.slice(btn, err)).not.toMatch(/est\.nodes\.map|StaffSection/); // no long blocks between them
    expect(src.slice(err, err + 300)).toMatch(/role="alert" data-build-error ref=\{buildErrRef\}/);
    // scrolling — by an effect on the refusal appearing, not by a callback ref on every render
    expect(src).toMatch(/useEffect\(\(\) => \{ if \(buildError !== null\) buildErrRef\.current\?\.scrollIntoView\?\.\(\{ block: 'nearest' \}\); \}, \[buildError\]\);/);
  });

  it('ревью В2: новый файл или новый разбор снимают прежний отказ сборки', () => {
    const run = src.slice(src.indexOf('const run = '), src.indexOf('const onFile'));
    expect(run).toMatch(/setBuildError\(null\);/);
    const onFile = src.slice(src.indexOf('const onFile'), src.indexOf('const buildNet'));
    expect(onFile).toMatch(/if \(!f\) return;\s*setBuildError\(null\);/);
  });
});

describe('раскладка на сети 200+ (браузерная проверка 30.09: 211 пересечений → 0)', () => {
  it('подпись узла: τ и cv — не больше 4 значащих цифр (длинное число раздувало узел шире шага раскладки)', async () => {
    const { short } = await import('./SandboxPanel.js');
    expect(short(0.50113636363636)).toBe('0.5011');
    expect(short(1)).toBe('1');
    expect(short(12345.678)).toBe('12346'); // the integer part of large values is not distorted
    expect(short(999.94)).toBe('999.9');
    const sp = readFileSync(new URL('./SandboxPanel.tsx', import.meta.url), 'utf8');
    expect(sp).toContain('τ={short(st.serviceMean)} · cv={short(st.serviceCv)}');
  });

  it('холст: «вписать» не упирается в масштаб 0.5 — сеть на 200+ узлов видна целиком', () => {
    const nc = readFileSync(new URL('./NetworkCanvas.tsx', import.meta.url), 'utf8');
    expect(nc).toMatch(/minZoom=\{0\.05\}/);
  });
});

describe('владелец 01.10: предупреждения разбора и многострочные записи — на экране импорта', () => {
  it('ParseNotes рисует предупреждения и строки файла; пусто — ничего', async () => {
    const { createElement } = await import('react');
    const { renderToStaticMarkup } = await import('react-dom/server');
    const { ParseNotes } = await import('./ImportPanel.js');
    const html = renderToStaticMarkup(createElement(ParseNotes, { warnings: ['справа безымянная колонка'], multilineLines: [3, 17] }));
    expect(html).toContain('⚠ справа безымянная колонка');
    expect(html).toMatch(/Записей с многострочным полем: <b class="num">2<\/b>/);
    expect(html).toContain('строки файла: 3, 17');
    const many = renderToStaticMarkup(createElement(ParseNotes, { warnings: [], multilineLines: Array.from({ length: 53 }, (_, i) => i + 2) }));
    expect(many).toContain('…и ещё 3');
    expect(renderToStaticMarkup(createElement(ParseNotes, { warnings: [], multilineLines: [] }))).toBe('');
  });
  it('панель передаёт в ParseNotes разбор файла', () => {
    expect(src).toContain('<ParseNotes warnings={parsed.warnings} multilineLines={parsed.multilineLines} />');
  });
});
