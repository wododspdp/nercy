# Синтетический кейс: признаки P1 и P7, полный цикл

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

- **До:** 6 карточек — P1 по `pay-watch` (high, сторож с одним получателем), `nightly-backup` (никто не узнает о сбое), `reminder-bot`; P7 по `OWN` (две автоматизации на личной учётке, high), `M2`, `unknown` (учётка не установлена, low). Выключенный `old-robot` карточек не даёт.
- **rescan:** исчезли `P1:pay-watch` и `P7:M2` — только они могут стать `fixed`.
- **answers:** 4 строки применены, 2 отклонены: `P1:reminder-bot fixed` — в rescan признак не исчез («мы думаем, что всё хорошо» не считается); `P7:unknown asked` — без причины. `P1:nightly-backup` — принятый риск с полями «кто решил / почему / когда пересмотреть».
- **Доли отдельно:** исправлено 2 из 6 (33 %), риск принят 1 из 6 (17 %) — не суммируются.
- **Слепые зоны** в начале `cards.md`: trace, intake, касса, выгрузки не подключены, поэтому P2–P6 и P8–P12 не проверялись. Отсутствие карточки по ним ничего не значит.

Тест `apps/web/src/cli/ops-signals.test.ts` («synthetic case») прогоняет цепочку заново и сравнивает с записанным побайтно.
