# Импорт сырых данных клиента: `ops import` (U2-П5)

Код: `apps/web/src/logic/import-adapters.ts` (маппинг, правила, отчёт), `logic/import-rentprog.ts` (адаптер RentProg),
`cli/ops-import.ts` (команда). Тесты: `cli/ops-import.test.ts`, фикстуры — `cli/__fixtures__/import/` (синтетика).

```
ops import <выгрузка> --adapter rentprog|csv [--map <маппинг.json>] [--tz пояс] [--spans] --out <журнал.csv> [--report <отчёт.json>|-]
ops discover <журнал.csv> --out <черновик.json> --holdout
```

Результат — общий журнал событий (`event-journal.ts`). Его читают `ops discover`, `log`, `backtest` и
`calibrate-journal`. Отчёт о качестве приходит конвертом (`result.report`). Если импорт отказан, журнал не пишется,
и уже лежащий на диске журнал не затирается.

## Маппинг (JSON)

| ключ | что значит |
|---|---|
| `case` | поле номера заявки (обязательно) |
| `cls` | поле типа заявки |
| `step`, `arrival`, `start?`, `end?`, `by?` | вид «строка = событие»: поле имени шага, поля поступления / взято / завершено / исполнителя |
| `steps: [{name, arrival, start?, end?, by?}]` | вид «строка = заявка»: у каждого шага свои поля. Шаг без единого времени заявка не проходила |
| `outcome` + `outcomeMap: {значение: "done"\|"not-done"}` | исход. Без словаря будет отказ: слова исхода не угадываются |
| `time.format` | `iso` · `number` (+ `unit`: sec/min/hour/ms) · шаблон из `YYYY MM DD HH H mm ss`; части вплотную (`YYYYMMDDHHmm`) — по две цифры, `H` вплотную — отказ. Можно дать список форматов |
| `time.tz` | пояс для времён без пояса: `UTC`, `+04:00`, имя IANA (`Europe/Moscow`). Флаг `--tz` его перекрывает |
| `domain: {поле: [значения]}` | допустимые значения. Иное значение — строка отброшена |
| `exclude: [{all: [{field, in}], reason}]` | намеренное исключение (например, отмена); проверяется раньше `domain`. Не ошибка: остальные шаги заявки остаются |
| `when.end: [{field, in}]` | «завершено» считается фактом только при этих условиях, иначе визит не закончен |
| `planned: [arrival\|start\|end]` | плановые времена. В журнал идут с пометкой «восстановлено», калибровка их не берёт |
| `dropPartialCases` | по умолчанию `true`: заявка, у которой шаг отброшен по ошибке данных, отбрасывается целиком |
| `spans` | milestone mode (same as `--spans`), only with `steps`: see "Milestone exports" below |

Неизвестный ключ маппинга даёт отказ, чтобы опечатка не выключила правило молча.

## Отказ целиком

Импорт отказывается целиком в таких случаях:

- маппинг не годен;
- поля маппинга нет в заголовке CSV или ни в одной записи JSON;
- колонка с нужным именем в заголовке встречается дважды;
- есть время без пояса, а пояс не задан;
- не получилось ни одного события.

## Строка отброшена

Отброшенная строка попадает в отчёт: код причины, номер строки файла (или номер записи JSON) и текст.

| код | причина |
|---|---|
| `format` | строку не дал прочитать формат: незакрытая кавычка, сдвиг колонок, запись не объект. Чья это заявка, не определить — отчёт громко предупреждает |
| `no-case` / `no-step` / `no-arrival` / `no-steps` | нет номера заявки, шага, поступления; ни один шаг не заполнен |
| `bad-time` | время не читается ни одним форматом, включая несуществующую дату (31-02) |
| `ambiguous-time` | форматы читают одно значение по-разному (03.04: ДД.ММ или ММ.ДД) |
| `dst-gap` / `dst-overlap` | местного времени нет из-за перевода часов, или оно было дважды |
| `start-before-arrival` / `end-before-start` / `end-before-arrival` | время идёт назад |
| `out-of-domain` | значения нет в `domain`, исход не описан в `outcomeMap` |
| `conflict-duplicate` | строки противоречат: «строка = событие» — тот же шаг с тем же поступлением, разное содержимое; «строка = заявка» — тот же шаг заявки в разных строках (другое поступление тоже). Отбрасываются все такие строки и их полные дубли |
| `partial-case` | другой шаг этой заявки отброшен |

Строка, все события которой уже есть с тем же содержимым, — полный дубль: остаётся одна, в отчёте есть счёт дублей. Подсказка `next` в конверте даёт `ops discover … --tz N` для пояса с целым сдвигом (журнал в UTC). Строки всегда сходятся:
`rows.total = used + rejected + excluded`. Отчёт также содержит:

- пропуски значений: взято, завершено, исполнитель, тип, «не факт по when.end»;
- пояс: какой применён, сколько времён было переведено, сколько несли свой пояс;
- период;
- неиспользованные колонки;
- допущения и вопросы адаптера;
- `daily`: jobs per day and per weekday (see "Jobs per day" below).

## Milestone exports: `spans` / `--spans`

Many small-business exports (CRM, shop systems) hold only **milestone timestamps** per job: received, first reply,
approved, assembled, delivered. There is no "taken into work" time, so work and waiting cannot be separated. Without
`start`, `ops import` warns and `ops discover` leaves every step time as a gap.

With `"spans": true` in the mapping (or `--spans` on the command line) and the wide layout (`steps`):

- every step **without** its own `start` gets start := its `arrival`. Point each step's `arrival` at the previous
  step's `end` column (the previous milestone of the same job); if it does not, the report warns;
- the start is written as restored (`восстановлено: взято` in the journal). The step time is therefore the **time
  between marks, waiting included** — an upper bound on work, never pure service time. `calibrate-journal` does not
  take it as a measurement; `ops discover` marks such a step's `serviceMean`/`serviceCv`/`servers` as `assumed` with
  the wording "время между отметками, ожидание включено (не чистая работа)", flags the step `between: true` and prints
  the same wording in its text;
- **zero-length rule**: a step whose mark equals the previous mark (`end = arrival`, e.g. a standard order with
  `approved_at = first_reply_at` because it needs no approval) is **not visited**: no event is written, so it creates
  no edge. The job's **first** recorded step is the exception: it is kept as a visit shorter than the marks'
  resolution, because dropping it would invent a second entry. The report gives the counts
  (`report.spans.skipped` per step, `report.spans.entryZero`);
- steps that do have a `start` column keep it and stay measured.

Without `spans`, the "no `start`" warning names this option and counts the zero-length marks per step.

## Jobs per day

`report.daily` (and two text lines) count jobs from the data only: a job is counted once, on the **local day of its
earliest arrival**, in the zone applied to the export (`tz.applied`; none — UTC). Every day from the first to the last
job day is listed; a day without jobs inside the period is `0`. Per weekday: number of such days, total, min, max and
mean per day. This lets an agent check a founder's "20–30 a day, 40 on Fridays" against the export instead of
estimating it.

## RentProg

Формат взят из клиента публичного API RentProg (OpenAPI v1.4.0).
`all_bookings` отдаёт массив броней: `id`, `state`, `active/in_rent/ride`, `start_date/end_date` в виде
`DD-MM-YYYY H:mm`, без пояса. Персональные данные клиента в журнал не попадают: из записи берутся только поля
маппинга.

Маппинг по умолчанию — `RENTPROG_MAPPING`:

- бронь — это заявка;
- шаг один, «аренда», от `start_date` до `end_date`;
- отмена (`state` «Отмена» или «Отказ клиента») исключается;
- бронь, которая не выдана (`in_rent` и `ride` ложны), исключается;
- «завершено» ставится только при `ride = true`;
- все времена плановые.

`--tz` обязателен. Своя схема задаётся через `--map`, она заменяет маппинг по умолчанию целиком.

⚠ **Живой выгрузки не было, формат проверен только по документации и коду клиента.** Открыты три вопроса, они
выводятся в отчёте:

1. В каком поясе даты.
2. Даты — это план брони или факт выдачи и приёмки.
3. Есть ли в выгрузке время создания брони.
