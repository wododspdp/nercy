import { describe, it, expect } from 'vitest';
import {
  parseCsv, detectDelimiter, mapColumns, parseTimeValue, detectTimeMode,
  parseLog, checkFileSize, ImportError, MAX_INPUT_BYTES,
} from './import-log.js';

/* ─────────────────────── CSV as such ─────────────────────── */

describe('разбор CSV', () => {
  it('кавычки, экранированные кавычки и разделитель внутри поля', () => {
    const rows = parseCsv('a,b\n"привет, мир","он сказал ""да"""\n');
    expect(rows[1]).toEqual(['привет, мир', 'он сказал "да"']);
  });

  it('перевод строки внутри кавычек не разрывает запись', () => {
    const rows = parseCsv('a,b\n"две\nстроки",x\n');
    expect(rows).toHaveLength(2);
    expect(rows[1]![0]).toBe('две\nстроки');
  });

  it('CRLF и BOM не мешают — их ставит наш же экспорт и чужой Excel', () => {
    const rows = parseCsv('﻿a,b\r\n1,2\r\n');
    expect(rows[0]).toEqual(['a', 'b']);
    expect(rows[1]).toEqual(['1', '2']);
  });

  it('последняя строка без перевода строки не теряется', () => {
    const rows = parseCsv('a,b\n1,2');
    expect(rows).toHaveLength(2);
    expect(rows[1]).toEqual(['1', '2']);
  });

  it('русский Excel: разделитель ; определяется автоматически', () => {
    expect(detectDelimiter('дата;узел;длительность')).toBe(';');
    expect(detectDelimiter('a,b,c')).toBe(',');
    expect(detectDelimiter('a\tb\tc')).toBe('\t');
  });
});

/* ─────────────────────── column mapping ─────────────────────── */

describe('сопоставление колонок', () => {
  it('находит поля по синонимам, в том числе русским', () => {
    const m = mapColumns(['№', 'дата создания', 'начало', 'завершение', 'участок']);
    expect(m.fields.arrival).toBe(1);
    expect(m.fields.start).toBe(2);
    expect(m.fields.end).toBe(3);
    expect(m.fields.node).toBe(4);
  });

  it('created_at из файла совпадает с синонимом created_at (нормализация с обеих сторон)', () => {
    const m = mapColumns(['id', 'created_at', 'closed_at']);
    expect(m.fields.arrival).toBe(1);
    expect(m.fields.end).toBe(2);
  });

  it('точное совпадение сильнее вхождения: «end» не уходит в «weekend»', () => {
    const m = mapColumns(['weekend', 'end']);
    expect(m.fields.end).toBe(1);
  });

  it('короткий синоним «in» НЕ утаскивает finish_time в поле поступления', () => {
    // regression: 'finish time'.includes('in') === true
    const m = mapColumns(['finish_time', 'arrival']);
    expect(m.fields.arrival).toBe(1);
    expect(m.fields.end).toBe(0);
  });

  it('несопоставленные колонки ПОКАЗЫВАЮТСЯ, а не выбрасываются', () => {
    // ⚠ the expectation was changed DELIBERATELY: a "manager" column is now recognized as the performer
    // (the `resource` field), because the "People" block appeared. The column used to be simply
    // ignored. An unfamiliar "amount" column must still be shown.
    const m = mapColumns(['arrival', 'менеджер', 'сумма']);
    expect(m.unmapped.map((u) => u.title)).toEqual(['сумма']);
    expect(m.fields.resource).toBe(1);
  });
});

/* ─────────────────────── time ─────────────────────── */

describe('разбор времени', () => {
  it('ISO-метка переводится в секунды эпохи', () => {
    expect(parseTimeValue('2026-07-28T00:00:00Z', 'iso')).toBe(Date.parse('2026-07-28T00:00:00Z') / 1000);
  });

  it('число читается в заявленных единицах', () => {
    expect(parseTimeValue('5', 'number', 'min')).toBe(300);
    expect(parseTimeValue('1500', 'number', 'ms')).toBe(1.5);
  });

  it('десятичная запятая и разрядные пробелы (в том числе неразрывные) понимаются', () => {
    expect(parseTimeValue('1,5', 'number', 'sec')).toBe(1.5);
    expect(parseTimeValue('12 345', 'number', 'sec')).toBe(12345);
    expect(parseTimeValue('12 345', 'number', 'sec')).toBe(12345);
    expect(parseTimeValue('12 345,5', 'number', 'sec')).toBe(12345.5);
  });

  it('мусор даёт null, а НЕ ноль', () => {
    // "27 ₾" → Number() → NaN → rounding → 0: the row is in place, the value lies
    expect(parseTimeValue('27 ₾', 'number')).toBeNull();
    expect(parseTimeValue('вчера', 'number')).toBeNull();
    expect(parseTimeValue('', 'number')).toBeNull();
    expect(parseTimeValue('n/a', 'iso')).toBeNull();
  });

  it('режим меток определяется по данным', () => {
    expect(detectTimeMode(['2026-07-28T10:00:00Z', '2026-07-28T11:00:00Z'])).toBe('iso');
    expect(detectTimeMode(['1.5', '2.5', '3'])).toBe('number');
    expect(detectTimeMode(['', '  '])).toBeNull();
  });
});

/* ─────────────────────── log parsing: tests FROM THE VIEWPOINT OF LOSS ─────────────────────── */

describe('разбор лога — ничего не теряется молча', () => {
  const good = [
    'id,arrival,start,end,node',
    '1,0,1,3,ПРИЁМ',
    '2,2,3,6,ПРИЁМ',
    '3,5,6,9,ПРИЁМ',
  ].join('\n');

  it('нормальный файл разбирается, время сдвигается к нулю', () => {
    const r = parseLog(good);
    expect(r.records).toHaveLength(3);
    expect(r.unrecognized).toHaveLength(0);
    expect(r.records[0]!.arrival).toBe(0);
    expect(r.records[0]!.service).toBe(2);
    expect(r.records[0]!.node).toBe('ПРИЁМ');
  });

  it('СУММА СХОДИТСЯ: распознано + не распознано === всего строк', () => {
    const dirty = [
      'id,arrival,start,end',
      '1,0,1,3',
      '2,вчера,3,6',      // a broken arrival
      '3,5,6,ой',          // a broken completion
      '4,7,,',             // no start and end — but the arrival is valid
      '',                  // an empty line is not data
      '5,9,10,«скоро»',    // снова битое завершение
    ].join('\n');
    const r = parseLog(dirty);
    expect(r.records.length + r.unrecognized.length).toBe(r.totalRows);
    expect(r.totalRows).toBe(5);
  });

  it('строка с ВАЛИДНЫМ поступлением, но битым вторым полем обязана попасть в unrecognized', () => {
    // the test is deliberately worded from the viewpoint of LOSS: "must be included", not
    // "garbage is ignored" — the latter would cement the loss as the norm
    const r = parseLog(['arrival,end', '0,3', '5,27 ₾'].join('\n'));
    expect(r.unrecognized).toHaveLength(1);
    expect(r.unrecognized[0]!.line).toBe(3);
    expect(r.unrecognized[0]!.reason).toContain('27 ₾');
    expect(r.records).toHaveLength(1);
  });

  it('битое значение НЕ превращается в ноль внутри записи', () => {
    const r = parseLog(['arrival,end', '0,3', '5,мусор'].join('\n'));
    // the only surviving record is the first; the second did not slip through with end=0
    expect(r.records.map((x) => x.end)).toEqual([3]);
    expect(r.records.some((x) => x.end === 0)).toBe(false);
  });

  it('пустая ячейка — это отсутствие значения, а не ошибка строки', () => {
    const r = parseLog(['arrival,start,end', '0,,', '1,2,3'].join('\n'));
    expect(r.unrecognized).toHaveLength(0);
    expect(r.records).toHaveLength(2);
    expect(r.records[0]!.service).toBeUndefined();
  });

  it('завершение раньше начала — это потеря, а не отрицательная длительность', () => {
    const r = parseLog(['arrival,start,end', '0,5,2'].join('\n'));
    expect(r.records).toHaveLength(0);
    expect(r.unrecognized[0]!.reason).toContain('раньше начала');
  });

  it('незавершённые заявки помечаются как цензурированные, а не выбрасываются', () => {
    const r = parseLog(['arrival,start,end', '0,1,3', '2,3,'].join('\n'));
    expect(r.records).toHaveLength(2);
    expect(r.records[1]!.censored).toBe(true);
    expect(r.records[0]!.censored).toBe(false);
  });

  it('номер строки в отчёте указывает на строку ФАЙЛА (с учётом заголовка)', () => {
    const r = parseLog(['arrival', '0', '1', 'сломано'].join('\n'));
    expect(r.unrecognized[0]!.line).toBe(4);
  });

  it('колонка длительности используется напрямую', () => {
    const r = parseLog(['arrival,duration', '0,2.5', '1,3'].join('\n'));
    expect(r.records.map((x) => x.service)).toEqual([2.5, 3]);
  });

  it('без колонки узла всё сваливается в один узел, а не теряется', () => {
    const r = parseLog(['arrival', '0', '1'].join('\n'));
    expect(r.records.every((x) => x.node === 'ВСЯ СИСТЕМА')).toBe(true);
  });

  it('русский Excel: ; как разделитель и запятая как десятичная', () => {
    const r = parseLog(['дата создания;длительность', '0;1,5', '2;2,5'].join('\n'));
    expect(r.records).toHaveLength(2);
    expect(r.records[1]!.service).toBe(2.5);
  });

  it('ISO-метки: ноль сдвигается к первому событию, шаг в секундах', () => {
    const r = parseLog([
      'created_at,closed_at',
      '2026-07-28T10:00:00Z,2026-07-28T10:00:30Z',
      '2026-07-28T10:01:00Z,2026-07-28T10:01:45Z',
    ].join('\n'));
    expect(r.timeMode).toBe('iso');
    expect(r.records[0]!.arrival).toBe(0);
    expect(r.records[1]!.arrival).toBe(60);
    expect(r.originSec).toBe(Date.parse('2026-07-28T10:00:00Z') / 1000);
  });

  it('created→closed даёт ВРЕМЯ В СИСТЕМЕ, а не время обслуживания', () => {
    // the key physical distinction: (closed − created) also contains waiting in the queue.
    // Passing it off as τ means erasing the queue and understating utilization.
    const r = parseLog([
      'created_at,closed_at',
      '2026-07-28T10:00:00Z,2026-07-28T10:00:30Z',
      '2026-07-28T10:01:00Z,2026-07-28T10:01:45Z',
    ].join('\n'));
    expect(r.records[1]!.lead).toBe(45);
    expect(r.records[1]!.service).toBeUndefined();
  });

  it('когда есть момент взятия в работу, τ и W считаются ОБА и различаются', () => {
    // the job arrived at 0, was taken at 4, finished at 6: waited 4, was served 2
    const r = parseLog(['arrival,start,end', '0,4,6'].join('\n'));
    expect(r.records[0]!.service).toBe(2);
    expect(r.records[0]!.lead).toBe(6);
  });

  it('содержимое файла — данные, а не команды', () => {
    const r = parseLog(['arrival,node', '0,=SUM(A1:A9)', '1,"<script>alert(1)</script>"'].join('\n'));
    // goes into the field as ordinary text, nothing is interpreted
    expect(r.records[0]!.node).toBe('=SUM(A1:A9)');
    expect(r.records[1]!.node).toBe('<script>alert(1)</script>');
  });
});

describe('отказы импорта внятны', () => {
  it('нет колонки поступления → ошибка перечисляет, что нашлось', () => {
    expect(() => parseLog(['менеджер,сумма', 'Иван,100'].join('\n'))).toThrow(ImportError);
    try {
      parseLog(['менеджер,сумма', 'Иван,100'].join('\n'));
    } catch (e) {
      expect((e as Error).message).toContain('менеджер');
    }
  });

  it('пустой файл не притворяется успешным импортом', () => {
    expect(() => parseLog('arrival\n')).toThrow(ImportError);
  });

  it('размер проверяется ДО чтения файла, а не после', () => {
    // a guard standing BEHIND the place it is supposed to protect does not protect:
    // by the time of parseLog FileReader already holds the whole file in memory
    expect(checkFileSize(1024)).toBeNull();
    expect(checkFileSize(MAX_INPUT_BYTES)).toBeNull();
    const msg = checkFileSize(MAX_INPUT_BYTES + 1);
    expect(msg).toContain('МБ');
    expect(checkFileSize(700 * 1024 * 1024)).toContain('700.0 МБ');
  });

  it('слишком большой файл отклоняется явно, а не вешает вкладку', () => {
    const huge = 'arrival\n' + '1\n'.repeat(1);
    const fake = huge + ' '.repeat(MAX_INPUT_BYTES);
    expect(() => parseLog(fake)).toThrow(/МБ/);
  });

  it('ручное переопределение колонок сильнее автоугадывания', () => {
    const r = parseLog(['a,b', '0,5', '1,7'].join('\n'), { fields: { arrival: 1 } });
    expect(r.records.map((x) => x.arrival)).toEqual([0, 2]);
  });
});

/** "All or nothing" → local: an unclosed quote used to SILENTLY swallow the whole rest of the file. */
describe('CSV: незакрытая кавычка — отказ одной строки, не остатка файла', () => {
  it('разбор: строка с незакрытой кавычкой — одна ячейка с её текстом, следующие строки целы', async () => {
    const { parseCsvReport } = await import('./import-log.js');
    const r = parseCsvReport('id,arrival\n1,"x\n2,10\n3,20\n');
    expect(r.broken).toEqual([1]);
    expect(r.rows).toEqual([['id', 'arrival'], ['1,"x'], ['2', '10'], ['3', '20']]);
    // a closed multi-line field — as before, not "broken"
    const ok = parseCsvReport('id,note\n1,"a\nb"\n2,c\n');
    expect(ok.broken).toEqual([]);
    expect(ok.rows).toEqual([['id', 'note'], ['1', 'a\nb'], ['2', 'c']]);
    // a quote in the last line without a newline
    expect(parseCsvReport('id,arrival\n1,10\n2,"x').broken).toEqual([2]);
    // CRLF
    expect(parseCsvReport('id,arrival\r\n1,"x\r\n2,10\r\n').rows).toEqual([['id', 'arrival'], ['1,"x'], ['2', '10']]);
  });

  it('импорт лога: строка с незакрытой кавычкой — в «нераспознанные» с причиной; остальные — записи; сверка сходится', () => {
    const res = parseLog('id,arrival\n1,"5\n2,10\n3,20\n');
    expect(res.records.map((x) => x.id)).toEqual(['2', '3']);
    expect(res.unrecognized).toEqual([{ line: 2, reason: 'незакрытая кавычка — строка не разобрана (остальные строки целы)', raw: '1,"5' }]);
    expect(res.records.length + res.unrecognized.length).toBe(res.totalRows);
    expect(() => parseLog('id,"arrival\n1,2\n')).toThrow(/Заголовок не разобрался/);
  });
});

describe('CSV: кавычка посреди поля — символ (RFC 4180), строки не склеиваются', () => {
  it('две «дюймовые» кавычки в разных строках — все строки целы, сверка по физическим строкам', async () => {
    const { parseCsvReport } = await import('./import-log.js');
    const text = 'case,activity,arrival\n1,Труба 5" сталь,10\n2,ок,20\n3,Труба 3" медь,30\n4,ок,40\n';
    const r = parseCsvReport(text);
    expect(r.broken).toEqual([]);
    expect(r.rows).toEqual([['case', 'activity', 'arrival'], ['1', 'Труба 5" сталь', '10'], ['2', 'ок', '20'], ['3', 'Труба 3" медь', '30'], ['4', 'ок', '40']]);
    const res = parseLog(text);
    expect(res.records).toHaveLength(4);
    expect(res.totalRows).toBe(4);
    // a field quoted from its start is still quoted (a separator inside, a doubled quote)
    expect(parseCsvReport('a,b\n"x,y","он сказал ""да"""\n').rows).toEqual([['a', 'b'], ['x,y', 'он сказал "да"']]);
  });
});

describe('CSV: кавычка после пробелов в начале поля — открывает поле (регрессия ревью)', () => {
  it('`1, 10, "Иванов, Петров", R1` — четыре колонки, запятая внутри кавычек — часть значения', async () => {
    const { parseCsvReport } = await import('./import-log.js');
    const r = parseCsvReport('id,arr,node,res\n1, 10, "Иванов, Петров", R1\n');
    expect(r.rows[1]).toEqual(['1', ' 10', 'Иванов, Петров', ' R1']);
    expect(r.broken).toEqual([]);
    // a quote after text is still a character
    expect(parseCsvReport('a,b\nx 5" y,2\n').rows[1]).toEqual(['x 5" y', '2']);
  });
});

describe('CSV, третий раунд ревью: сдвиг колонок и кавычка через перевод строки — громко, не молча', () => {
  it('кавычка посреди поля с разделителями внутри — строка «нераспознана» (сдвиг), время не берётся из чужой ячейки', () => {
    const res = parseLog('id,note,arrival,tag\n1,Труба "2,3,4" дюйма,100,a\n2,норм,200,b\n');
    expect(res.records.map((x) => x.id)).toEqual(['2']);
    expect(res.unrecognized).toHaveLength(1);
    expect(res.unrecognized[0]!.reason).toBe('6 ячеек при 4 колонках — колонки сдвинулись (кавычка или разделитель внутри поля?)');
    expect(res.records.length + res.unrecognized.length).toBe(res.totalRows);
    // a trailing separator (an empty extra cell) is not a shift
    expect(parseLog('id,arrival\n1,10,\n2,20\n').records).toHaveLength(2);
  });
  it('незакрытая кавычка при другой кавычке ниже — строка «битая», следующие строки целы', async () => {
    const { parseCsvReport } = await import('./import-log.js');
    const text = 'id,arrival,name,start,end\n1,10,"Иванов,11,12\n2,20,"Петров",21,22\n3,30,Сидоров,31,32\n';
    const r = parseCsvReport(text);
    expect(r.broken).toEqual([1]);
    expect(r.rows.slice(2)).toEqual([['2', '20', 'Петров', '21', '22'], ['3', '30', 'Сидоров', '31', '32']]);
    const res = parseLog(text);
    expect(res.records.map((x) => x.id)).toEqual(['2', '3']);
    expect(res.unrecognized.map((x) => x.line)).toEqual([2]);
    // a legitimate multi-line field — as before
    expect(parseCsvReport('id,note\n1,"a\nb",x\n2,c,y\n').rows).toEqual([['id', 'note'], ['1', 'a\nb', 'x'], ['2', 'c', 'y']]);
  });
});

/** The heuristic "a field swallowed a record" was removed — valid files are not refused. */
describe('CSV: годные многострочные поля — без ложных отказов; линейное время на злом файле', () => {
  it('выгрузка CRM: многострочный комментарий с числами и датами — обе записи', () => {
    const res = parseLog('created_at,closed_at,comment\n2024-01-05 10:00,2024-01-05 11:00,"Комментарий:\nПерезвонить после 12"\n2024-01-06 10:00,2024-01-06 12:00,ок\n');
    expect(res.records).toHaveLength(2);
    expect(res.unrecognized).toEqual([]);
    const narrow = 'id,arrival,comment\r\n' + Array.from({ length: 200 }, (_, i) => `${i + 1},${(i + 1) * 10},"г. Москва, ул. Ленина, д. 5\nкв. 12, подъезд 3, этаж 4"`).join('\r\n') + '\r\n';
    expect(parseLog(narrow).records).toHaveLength(200);
  });
  it('длинное ОДНОСТРОЧНОЕ поле в кавычках (JSON > 64 КБ) — как прежде, не откат', async () => {
    const { parseCsvReport } = await import('./import-log.js');
    const big = '"' + 'x'.repeat(70 * 1024) + '"';
    const r = parseCsvReport(`id,arrival,json\n1,10,${big}\n2,20,{}\n`);
    expect(r.broken).toEqual([]);
    expect(r.rows).toHaveLength(3);
  });
  it('злой файл (16 000 строк, каждая открывает кавычку) — линейное время; поле длиннее 200 строк — откат', async () => {
    const { parseCsvReport, CSV_FIELD_MAX_LINES } = await import('./import-log.js');
    const t0 = performance.now();
    const r = parseCsvReport('a,b\n' + '5,"""\n'.repeat(16000));
    expect(performance.now() - t0).toBeLessThan(2000);
    expect(r.rows.length).toBe(8001);
    expect(CSV_FIELD_MAX_LINES).toBe(200);
    expect(parseCsvReport('a,b\n1,"' + 'x\n'.repeat(250) + '",2\n').broken).toContain(1);
  });
});

describe('CSV — замки выживших мутантов (01.10)', () => {
  it('однострочное «"a"b» — не откат (кавычка без перевода строки), склейка как прежде', async () => {
    const { parseCsvReport } = await import('./import-log.js');
    const r = parseCsvReport('id,note,arrival\n1,"a"b,10\n');
    expect(r.broken).toEqual([]);
    expect(r.rows[1]).toEqual(['1', 'ab', '10']);
  });
  it('многострочное поле длиннее 64 КБ — откат (предел длины)', async () => {
    const { parseCsvReport } = await import('./import-log.js');
    const r = parseCsvReport('a,b\n1,"' + 'x'.repeat(70 * 1024) + '\ny",2\n3,4\n');
    expect(r.broken).toContain(1);
    expect(r.rows.at(-1)).toEqual(['3', '4']);
  });
});
