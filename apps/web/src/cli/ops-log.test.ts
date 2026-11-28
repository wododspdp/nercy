/**
 * `ops log <journal.csv> --template <model> --out <model>`: journal → model numbers.
 * Judges: a synthetic journal with known parameters (synth-log.ts) and strict flag parsing.
 */
import { describe, it, expect } from 'vitest';
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { opsLogApply, opsMain, parseOpsArgs } from './ops-run.js';
import { exportSandbox, importSandbox, validateSandbox, SANDBOX_SINK, type SandboxNet } from '../logic/sandbox.js';
import { synthLog } from '../logic/synth-log.js';

const template = (): SandboxNet => ({
  source: { lambda: 1, cv: 1, classes: [{ id: 'P', share: 0.5, priority: 1 }, { id: 'R', share: 0.5, priority: 1 }] },
  stations: [
    { id: 'GATE', serviceMean: 0.1, serviceCv: 1, servers: 1, staffedBy: 'pool', out: [{ to: 'ACT', prob: 0.5 }, { to: 'SKIP', prob: 0.5 }] },
    { id: 'ACT', serviceMean: 0.25, serviceCv: 1, servers: 2, out: [{ to: SANDBOX_SINK, prob: 1 }] },
    { id: 'SKIP', serviceMean: 0.25, serviceCv: 1, servers: 2, out: [{ to: SANDBOX_SINK, prob: 1 }] },
  ],
  resources: [{ id: 'Аня', skills: { GATE: 1 } }, { id: 'Боря', skills: { GATE: 1 } }],
});

describe('У10: ops log', () => {
  it('журнал → схема: доли, классы, расписания; схема валидна; отчёт называет изменения и допущения', () => {
    const r = opsLogApply(synthLog(), exportSandbox(template()), 0);
    expect(r.code).toBe(0);
    const net = importSandbox(r.netText!).net;
    expect(Math.abs(net.stations[0]!.out.find((e) => e.to === 'ACT')!.prob - 0.7)).toBeLessThan(0.02);
    expect(net.source.classes!.every((c) => c.profile !== undefined)).toBe(true);
    expect(validateSandbox(net).filter((i) => i.severity === 'error')).toEqual([]);
    expect(r.report.some((l) => l.startsWith('✓ «GATE»: доли выходов'))).toBe(true);
    expect(r.report.some((l) => /допущение: присутствие людей/.test(l))).toBe(true);
    // regression: the "finished" column was not recognised and the report was silent — all sample columns must be used
    expect(r.report.find((l) => l.startsWith('журнал:'))).toMatch(/end/);
    expect(r.report.some((l) => /не распознаны/.test(l))).toBe(false);
  });

  it('часовой пояс доходит до часа недели: при UTC+4 будний пик 9–18 UTC — это 13–22 местного', () => {
    const rate = (tz: number, bin: number) => {
      const net = importSandbox(opsLogApply(synthLog(), exportSandbox(template()), tz).netText!).net;
      return (net.source.classes![0]!.profile as { steps: Array<{ rate: number }> }).steps[bin]!.rate;
    };
    // Monday 10:00 local: at UTC it is the peak (≈ 6·0.6), at UTC+4 it is 06:00 UTC — quiet (≈ 0.6)
    expect(rate(0, 10)).toBeGreaterThan(2.5);
    expect(rate(4, 10)).toBeLessThan(1.2);
    expect(rate(4, 14)).toBeGreaterThan(2.5);
  });

  it('ревью HIGH: числовой журнал в часах без --unit — отказ с подсказкой, не мёртвая схема; с --unit hour — работает', () => {
    // the same synthetic journal, but time is hours from Monday 00:00 as a number
    const mon = Date.UTC(2026, 0, 5) / 1000;
    const num = synthLog(4).split('\n').map((l, i) => (i === 0 ? l : l.replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, (s) => String((Date.parse(s) / 1000 - mon) / 3600)))).join('\n');
    const bad = opsLogApply(num, exportSandbox(template()), 0);
    expect(bad.code).toBe(1);
    expect(bad.netText).toBeUndefined();
    expect(bad.report.join('\n')).toMatch(/прочитаны как СЕКУНДЫ/);
    expect(bad.report.join('\n')).toMatch(/покрывает 0\.\d+ ч — для ритма недели нужно хотя бы неделя/);
    const ok = opsLogApply(num, exportSandbox(template()), 0, 'hour');
    expect(ok.code).toBe(0);
    const net = importSandbox(ok.netText!).net;
    expect(Math.abs(net.stations[0]!.out.find((e) => e.to === 'ACT')!.prob - 0.7)).toBeLessThan(0.03);
  });

  it('ревью HIGH: ребро схемы закрыто классу — доля класса на него не пишется, по открытым нормируется, схема валидна', () => {
    const tpl = template();
    tpl.stations[0]!.out = [{ to: 'ACT', prob: 0.5 }, { to: 'SKIP', prob: 0.5, classes: ['R'] }];
    const r = opsLogApply(synthLog(), exportSandbox(tpl), 0);
    expect(r.code).toBe(0);
    const gate = importSandbox(r.netText!).net.stations[0]!;
    expect(gate.out.find((e) => e.to === 'SKIP')!.probByClass!['P']).toBeUndefined();
    expect(gate.out.find((e) => e.to === 'ACT')!.probByClass!['P']).toBe(1);
    expect(r.report.join('\n')).toMatch(/класс «P» шёл по →SKIP, а на схеме это ребро ему закрыто/);
  });

  it('ревью HIGH: схема, которую инструмент сам отверг бы, не записывается — шаг SKIP в журнале не встречается', () => {
    const allAct = synthLog(4).replace(/,SKIP,/g, ',ACT,');
    const r = opsLogApply(allAct, exportSandbox(template()), 0);
    expect(r.code).toBe(1);
    expect(r.netText).toBeUndefined();
    expect(r.report.join('\n')).toMatch(/⛔ «SKIP»: станция недостижима/);
    expect(r.report.join('\n')).toMatch(/не прошла проверку — не записана/);
  });

  it('ревью MED: журнал без номера заявки — доли переходов не применяются, сказано почему', () => {
    const noId = synthLog(2).split('\n').map((l) => l.slice(l.indexOf(',') + 1)).join('\n');
    const r = opsLogApply(noId, exportSandbox(template()), 0);
    expect(r.report.join('\n')).toMatch(/нет номера заявки — шаги одной заявки не связать/);
    // for no step: without a job number "transitions" are an artefact (every row goes to SINK)
    expect(r.report.some((l) => /: доли выходов из журнала/.test(l))).toBe(false);
  });

  it('нераспознанная колонка названа в отчёте, а не выброшена молча', () => {
    // an extra "note" column at the end of every row
    const csv = synthLog(2).split('\n').map((l, i) => (i === 0 ? `${l},примечание` : `${l},x`)).join('\n');
    const r = opsLogApply(csv, exportSandbox(template()), 0);
    expect(r.report).toContain('⚠ колонки не распознаны и не использованы: «примечание»');
  });

  it('пустой журнал — отказ, схема не тронута и не записана', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'opslog-'));
    // rows exist but none parsed (time is garbage): the export is "effectively empty"
    writeFileSync(join(dir, 'log.csv'), 'заявка,этап,поступление\n1,GATE,вчера\n2,GATE,позавчера\n');
    writeFileSync(join(dir, 'net.json'), exportSandbox(template()));
    const lines: string[] = [];
    const code = await opsMain(['log', join(dir, 'log.csv'), '--template', join(dir, 'net.json'), '--out', join(dir, 'out.json')], (s) => lines.push(s));
    expect(code).toBe(1);
    expect(lines.join('\n')).toMatch(/нет ни одной распознанной строки .* схема не тронута/);
    expect(existsSync(join(dir, 'out.json'))).toBe(false);
    expect(readFileSync(join(dir, 'net.json'), 'utf-8')).toBe(exportSandbox(template()));
  });

  it('файлы: журнал → новая схема на диске (атомарно), код 0', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'opslog-'));
    writeFileSync(join(dir, 'log.csv'), synthLog());
    writeFileSync(join(dir, 'net.json'), exportSandbox(template()));
    const code = await opsMain(['log', join(dir, 'log.csv'), '--template', join(dir, 'net.json'), '--out', join(dir, 'out.json'), '--tz', '0'], () => {});
    expect(code).toBe(0);
    expect(importSandbox(readFileSync(join(dir, 'out.json'), 'utf-8')).net.resources!.find((x) => x.id === 'Аня')!.staffing).toBeDefined();
  });

  it('разбор флагов: схема обязательна, --tz только у log и в диапазоне, флаги прогона у log — отказ, выход поверх схемы — отказ', () => {
    const bad = (argv: string[]) => { const p = parseOpsArgs(argv); return p.ok ? '' : p.error; };
    expect(bad(['log', 'l.csv', '--out', 'o.json'])).toMatch(/нужна схема --template/);
    expect(bad(['run', 'n.json', '--out', 'o.json', '--tz', '3'])).toMatch(/--tz — только для ops log и ops discover/);
    expect(bad(['log', 'l.csv', '--template', 'n.json', '--out', 'o.json', '--tz', '20'])).toMatch(/часовой пояс −12…\+14/);
    expect(bad(['log', 'l.csv', '--template', 'n.json', '--out', 'o.json', '--R', '5'])).toMatch(/флаг прогона, у ops log его нет/);
    expect(bad(['log', 'l.csv', '--template', 'n.json', '--out', 'n.json'])).toMatch(/стёр бы исходную схему/);
    const ok = parseOpsArgs(['log', 'l.csv', '--template', 'n.json', '--out', 'o.json', '--tz', '-3']);
    expect(ok.ok && ok.args.tz).toBe(-3);
  });
});
