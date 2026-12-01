# Синтетический кейс: признаки P1, P2 и P7, полный цикл

Выдуманная мастерская (`synthetic-workshop`). Никаких реальных данных: коды людей `OWN`, `M1`, `M2`, чаты `CH-sales`, `CH-ops`.
Кейс показывает весь срез этапа Э1 — «карточка → вопрос → ответ → исправление → rescan» — на двух признаках (P1, P7).

| Файл | Что это |
|---|---|
| `automation_map.json` | карта «что работает само» до исправлений (формат `contract/automation-map.schema.json`) |
| `automation_map.after.json` | та же карта через неделю: в `pay-watch` добавлен рабочий чат, бот `reminder-bot` переведён на служебную учётку |
| `answers.csv` | ответы людей (форма `ops answers`) |
| `out/before/` | `signals.json` и `cards.md` до исправлений |
| `out/after/` | то же после исправлений |
| `out/rescan.json` | конверт `ops rescan` — что исчезло |
| `out/answered/` | карточки после ответов |
| `out/answers.txt` | текстовый вывод `ops answers` |

Как воспроизвести (из корня репозитория):

```
pnpm ops signals --scan docs/cases/synthetic-signals/automation_map.json --out out/before
pnpm ops signals --scan docs/cases/synthetic-signals/automation_map.after.json --out out/after
pnpm ops rescan --before out/before/signals.json --after out/after/signals.json --out out/rescan.json
pnpm ops answers --signals out/before/signals.json --form docs/cases/synthetic-signals/answers.csv --rescan out/rescan.json --out out/answered
```

Что видно:

- **До:** 6 карточек — P1 по `pay-watch` (сторож с одним получателем), `nightly-backup` (никто не узнает о сбое), `reminder-bot`; P7 по `OWN`, `M2`, `unknown` (учётка не установлена). Выключенный `old-robot` карточек не даёт. В карте версии 1 нет объёмов, поэтому важность всех карточек `unknown`: она не угадывается, а у каждой карточки есть вопрос «сколько сделок проходит через эту точку за месяц?». Вопросы в `cards.md` ранжированы по числу карточек, которые закрывает ответ.
- **rescan:** исчезли `P1:pay-watch` и `P7:M2` — только они могут стать `fixed`.
- **answers:** 4 строки применены, 2 отклонены: `P1:reminder-bot fixed` — в rescan признак не исчез («мы думаем, что всё хорошо» не считается); `P7:unknown asked` — без причины. `P1:nightly-backup` — принятый риск с полями «кто решил / почему / когда пересмотреть».
- **Доли отдельно:** исправлено 2 из 6 (33 %), риск принят 1 из 6 (17 %) — не суммируются.
- **Слепые зоны** в начале `cards.md`: trace, intake, касса, выгрузки не подключены, поэтому P2–P6 и P8–P12 не проверялись. Отсутствие карточки по ним ничего не значит.

## Рабочая папка версии 2 (`ws/`)

Тот же бизнес через общую схему и адаптеры:

| Файл | Что это |
|---|---|
| `ws/connect.json` | источники: `crm` — готовые схема и манифест (адаптер мастерской, `files`), `chat` — выгрузка Telegram (встроенный адаптер `telegram_json`, с проверкой повторяемости), `till` — бумажная касса (адаптера нет) |
| `ws/adapters/crm/` | `schema.json` (общая схема: автоматизации с объёмом сделок, у `nightly-backup` — прецедент, обнаруженный через 4 дня) и `manifest.json` (период, что прочитано и что нет, весь поток — 120 сделок за ноябрь) |
| `ws/inputs/telegram.json` | выгрузка рабочего чата: бот склада прислал 14 сигналов, на 2 ответили люди |
| `ws.out/` | записанный вывод `ops connect` (`sources.md`) и `ops signals --ws` (`signals.json`, `cards.md`) |

```
pnpm ops connect docs/cases/synthetic-signals/ws --repeat
pnpm ops signals --ws docs/cases/synthetic-signals/ws --out out/ws
```

Что видно: 7 карточек. Важность выведена правилом (`severity_basis` у каждой): `P7:OWN` (0.542) и `P1:pay-watch` (0.333) — high по доле потока ≥ 0.20; `P1:nightly-backup` и `P7:unknown` (на неустановленной учётке работает тот же `nightly-backup`) — high по прецеденту (обнаружили через 4 дня ≥ 3); `P1:reminder-bot`, `P7:M2` — medium (доля ≥ 0.05); `P2:B1` — unknown: объём через бота неизвестен, карточка спрашивает его. Слепые зоны: касса не подключена; что адаптеры не прочитали (тексты и правки сообщений чата, настройки бота, роботы второй воронки CRM, приёмная сторона формы); какие виды данных не подключены и какие признаки не проверялись.

Тест `apps/web/src/cli/ops-signals.test.ts` («synthetic case») прогоняет цепочку заново и сравнивает с записанным побайтно.
