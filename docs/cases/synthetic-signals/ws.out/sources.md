<!-- ops connect: begin -->
## Подключение источников (ops connect)

Блок пишет ops connect и перезаписывает при каждом запуске; заметки вне блока не трогаются.

| Источник | Адаптер | Данные | Папка | Статус | Проверки | Подробно |
|---|---|---|---|---|---|---|
| crm | files | scan | adapters/crm | connected | schema ok, manifest ok, evidence ok, secrets ok, pii ok, codes ok, volume ok, repeat skipped | автоматизаций 6, событий 0; не прочитано: 2 |
| chat | telegram_json | scan+chat | adapters/chat | connected | schema ok, manifest ok, evidence ok, secrets ok, pii ok, codes ok, volume ok, repeat ok | автоматизаций 1, событий 30; не прочитано: 4 |
| till | none | — | adapters/till | unchecked | — | адаптера нет — источник записан, но не проверяется |

Можно запускать: P1, P2, P7; каркас (данные есть, правила нет): P5, P6
Не хватает данных: P3 (trace); P4 (trace); P8 (cash); P9 (trace); P10 (exports); P11 (trace); P12 (trace)
<!-- ops connect: end -->
