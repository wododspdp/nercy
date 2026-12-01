# Карточки сигналов

## Слепые зоны

Нет карточки — не значит нет проблемы. Здесь не смотрели:

- **источники не подключены:** trace, intake, касса, выгрузки двух источников
- **признаки не проверены:** P2 — нет данных (E_SIGNAL_NO_DATA): нужно intake; P3 — нет данных (E_SIGNAL_NO_DATA): нужно trace; P4 — нет данных (E_SIGNAL_NO_DATA): нужно trace; P5 — нет данных (E_SIGNAL_NO_DATA): нужно intake; P6 — нет данных (E_SIGNAL_NO_DATA): нужно intake; P8 — нет данных (E_SIGNAL_NO_DATA): нужно intake, касса; P9 — нет данных (E_SIGNAL_NO_DATA): нужно trace; P10 — нет данных (E_SIGNAL_NO_DATA): нужно выгрузки двух источников; P11 — нет данных (E_SIGNAL_NO_DATA): нужно trace; P12 — нет данных (E_SIGNAL_NO_DATA): нужно trace
- **всегда:** знание в головах и то, чего нет ни в одной подключённой системе, скан не видит — только вопросы людям.

## Карточки

Карточек: 6; ниже первые 6 по последствиям. Каждая карточка — повод спросить, не вывод: подтвердите её чтением контекста и ответом человека.

Исправлено (fixed): 2 (33 %) · риск принят (accepted_risk): 1 (17 %) — две доли отдельно, не сумма.

| Признак | Статус | Карточек |
|---|---|---|
| P1 Единственный получатель тревог | проверен | 3 |
| P2 Сигнал без ответа | нет данных (E_SIGNAL_NO_DATA): нужно intake | 0 |
| P3 Тишина вместо потока | нет данных (E_SIGNAL_NO_DATA): нужно trace | 0 |
| P4 Ручная правка после автоматики | нет данных (E_SIGNAL_NO_DATA): нужно trace | 0 |
| P5 Параллельный журнал | нет данных (E_SIGNAL_NO_DATA): нужно intake | 0 |
| P6 Упоминаемый, но молчащий | нет данных (E_SIGNAL_NO_DATA): нужно intake | 0 |
| P7 Учётка/ключ на человеке | проверен | 3 |
| P8 Деньги вне системы | нет данных (E_SIGNAL_NO_DATA): нужно intake, касса | 0 |
| P9 Застревание на этапе | нет данных (E_SIGNAL_NO_DATA): нужно trace | 0 |
| P10 Расхождение источников | нет данных (E_SIGNAL_NO_DATA): нужно выгрузки двух источников | 0 |
| P11 Оборванный поток после ухода | нет данных (E_SIGNAL_NO_DATA): нужно trace | 0 |
| P12 Один человек вне смены | нет данных (E_SIGNAL_NO_DATA): нужно trace | 0 |

### P1-002 · высокая · Сигналы «Payment watch: unpaid order after 3 days» идут одному человеку

**Где:** Payment watch: unpaid order after 3 days

**Доказательства:**
- scan pay-watch: получатели сигналов: OWN \(человек\), рабочего чата нет
- crm robot:pay-watch: the robot card lists one recipient

**Что сломается:** если OWN недоступен \(отпуск, болезнь, уход\), сбой «Payment watch: unpaid order after 3 days» заметят по последствиям, а не по сигналу

**Спросить** (руководитель): Кто узнает о сбое «Payment watch: unpaid order after 3 days», когда OWN недоступен? Последний случай?

**Проверка исправления:** rescan: у «Payment watch: unpaid order after 3 days» не меньше 2 получателей, один из них — рабочий чат

Статус: fixed (2026-12-09: work chat CH-ops added to the robot) · уровень: trace · ключ: P1:pay-watch

### P7-002 · высокая · На личной учётке OWN работают автоматизации: 2

**Где:** Payment watch: unpaid order after 3 days, Stock sheet sync

**Доказательства:**
- scan pay-watch: «Payment watch: unpaid order after 3 days» работает на учётке OWN
- crm robot:pay-watch: the robot card lists one recipient
- scan stock-sync: «Stock sheet sync» работает на учётке OWN
- crm integration:stock-sync: connected under the owner's login

**Что сломается:** если учётку OWN отключат \(уход, смена пароля, блокировка\), остановятся: Payment watch: unpaid order after 3 days, Stock sheet sync

**Спросить** (руководитель): Что перестанет работать, если учётку OWN отключат? Кто ещё может войти в неё?

**Проверка исправления:** rescan: у Payment watch: unpaid order after 3 days, Stock sheet sync учётка service, не OWN

Статус: confirmed (2026-12-03: owner: yes the sync runs under my login) · уровень: trace · ключ: P7:OWN

### P1-001 · средняя · О сбое «Nightly export» никто не узнает

**Где:** Nightly export

**Доказательства:**
- scan nightly-backup: получателей сигналов нет
- server crontab:line 4: no MAILTO, no log

**Что сломается:** если «Nightly export» остановится, об этом никто не узнает, пока не всплывут последствия

**Спросить** (руководитель): Кто узнает, что «Nightly export» перестала работать? Последний случай?

**Проверка исправления:** rescan: у «Nightly export» не меньше 2 получателей, один из них — рабочий чат

**Риск принят:** OWN, причина: orders also live in the CRM; losing one night costs nothing; пересмотреть до 2027-03-01

Статус: accepted_risk (2026-12-03: export is a spare copy) · уровень: trace · ключ: P1:nightly-backup

### P1-003 · средняя · Сигналы «Client reminder bot» идут одному человеку

**Где:** Client reminder bot

**Доказательства:**
- scan reminder-bot: получатели сигналов: M2 \(человек\), рабочего чата нет
- server process:reminder-bot: token from the manager's account; errors go to the manager

**Что сломается:** если M2 недоступен \(отпуск, болезнь, уход\), сбой «Client reminder bot» заметят по последствиям, а не по сигналу

**Спросить** (руководитель): Кто узнает о сбое «Client reminder bot», когда M2 недоступен? Последний случай?

**Проверка исправления:** rescan: у «Client reminder bot» не меньше 2 получателей, один из них — рабочий чат

Статус: open · уровень: trace · ключ: P1:reminder-bot

### P7-001 · средняя · На личной учётке M2 работают автоматизации: 1

**Где:** Client reminder bot

**Доказательства:**
- scan reminder-bot: «Client reminder bot» работает на учётке M2
- server process:reminder-bot: token from the manager's account; errors go to the manager

**Что сломается:** если учётку M2 отключат \(уход, смена пароля, блокировка\), остановятся: Client reminder bot

**Спросить** (руководитель): Что перестанет работать, если учётку M2 отключат? Кто ещё может войти в неё?

**Проверка исправления:** rescan: у Client reminder bot учётка service, не M2

Статус: fixed (2026-12-09: bot token moved to the service account) · уровень: trace · ключ: P7:M2

### P7-003 · низкая · Неизвестно, на чьей учётке работают автоматизации: 1

**Где:** Nightly export

**Доказательства:**
- scan nightly-backup: «Nightly export» работает на учётке unknown
- server crontab:line 4: no MAILTO, no log

**Что сломается:** нельзя сказать, что остановится, когда чью-то учётку отключат

**Спросить** (руководитель): На чьей учётке работают: Nightly export?

**Проверка исправления:** rescan: у каждой автоматизации учётка указана; на людях — ни одной

Статус: open · уровень: trace · ключ: P7:unknown
