# Builds model.json of the "car service" case (the numbers are assumptions, see README).
# python build-model.py model.json            — the model
# python build-model.py out/variant-faster_parts-manual.json v — the variant "supplier within a day" (cannot be expressed by a lever, GAPS item 4)
import json, os, sys
out = sys.argv[1]
def sh(a, b, n=1): return {"period": 24, "steps": [{"until": a, "servers": 0}, {"until": b, "servers": n}, {"until": 24, "servers": 0}]}
def pt(v, note): return {"value": {"kind": "point", "value": v}, "source": "assumed", "status": "assumed", "confidence": "draft", "note": "ДОПУЩЕНИЕ: " + note}
NS = "не приехал / отменил запись"
m = {
 "timeUnit": "hour",
 "source": {"lambda": 0.94, "cv": 0.7, "route": "RECV",
  "profile": {"kind": "piecewise", "after": "repeat", "steps": [{"until": 8, "rate": 0}, {"until": 10, "rate": 1.5}, {"until": 18, "rate": 0.8}, {"until": 24, "rate": 0}]},
  "classes": [
   {"id": "ТО", "share": 0.4, "priority": 2, "appointment": {"lateness": {"kind": "empirical", "points": [[0, -0.5], [0.5, 0], [0.9, 0.5], [1, 1.5]]}, "measureAt": {"station": "LIFT_TO", "at": "start"}}},
   {"id": "ремонт", "share": 0.45, "priority": 2},
   {"id": "шины", "share": 0.15, "priority": 2}]},
 "departments": [{"id": "front", "title": "Приёмка и выдача"}, {"id": "shop", "title": "Цех"}, {"id": "aux", "title": "Шиномонтаж и мойка"}],
 "assets": [
  {"id": "lift", "capacity": 3, "schedule": sh(8, 20, 3),
   "failure": {"up": {"kind": "exponential", "mean": 336}, "down": {"kind": "exponential", "mean": 8}}},
  {"id": "tire_bay", "capacity": 1, "schedule": sh(9, 19, 1)}],
 "stations": [
  {"id": "RECV", "label": "Приёмка: осмотр, заказ-наряд", "department": "front", "serviceMean": 0.25, "serviceCv": 0.6, "servers": 1, "staffedBy": "pool",
   "out": [
    {"to": "LIFT_TO", "prob": 0.372, "probByClass": {"ТО": 0.93, "ремонт": 0, "шины": 0}},
    {"to": "DIAG", "prob": 0.4185, "probByClass": {"ТО": 0, "ремонт": 0.93, "шины": 0}},
    {"to": "TIRE", "prob": 0.1395, "probByClass": {"ТО": 0, "ремонт": 0, "шины": 0.93}},
    {"to": "SINK", "prob": 0.07, "tag": NS}]},
  {"id": "DIAG", "label": "Диагностика на подъёмнике", "department": "shop", "serviceMean": 0.75, "serviceCv": 0.6, "servers": 1, "staffedBy": "pool", "needs": ["lift"],
   "queueUntilShift": "машины приезжают с 8, механики с 9 — утренняя очередь норма",
   "out": [{"to": "APPROVE", "prob": 0.85}, {"to": "SINK", "prob": 0.15, "tag": "отказ от ремонта после диагностики"}]},
  {"id": "LIFT_TO", "label": "ТО на подъёмнике", "department": "shop", "serviceMean": 1.5, "serviceCv": 0.4, "servers": 1, "staffedBy": "pool", "needs": ["lift"],
   "queueUntilShift": "машины приезжают с 8, механики с 9 — утренняя очередь норма",
   "out": [{"to": "QC", "prob": 1}]},
  {"id": "LIFT_REP", "label": "Ремонт на подъёмнике", "department": "shop", "serviceMean": 3.5, "serviceCv": 0.9, "servers": 1, "staffedBy": "pool", "needs": ["lift"],
   "queueUntilShift": "запчасти и согласования приходят в любое время — ремонт ждёт смены",
   "out": [{"to": "QC", "prob": 1}]},
  {"id": "TIRE", "label": "Шиномонтаж", "department": "aux", "serviceMean": 0.75, "serviceCv": 0.4, "servers": 1, "needs": ["tire_bay"], "staffing": sh(9, 19, 1),
   "queueUntilShift": "приезд с 8, шиномонтажник с 9",
   "out": [{"to": "WASH", "prob": 1}]},
  {"id": "QC", "label": "Контроль мастера, тест-драйв", "department": "shop", "serviceMean": 0.25, "serviceCv": 0.5, "servers": 1, "staffedBy": "pool",
   "out": [{"to": "WASH", "prob": 0.9}, {"to": "LIFT_REP", "prob": 0.1, "tag": "переделка после контроля"}]},
  {"id": "WASH", "label": "Мойка (один пост)", "department": "aux", "serviceMean": 0.5, "serviceCv": 0.3, "servers": 1, "inputCap": 0, "staffing": sh(9, 20, 1),
   "out": [{"to": "PICKUP", "prob": 1}]}],
 "transits": [
  {"id": "APPROVE", "label": "Клиент согласует смету по телефону", "meanTime": 3, "cv": 1, "external": {"party": "владелец машины"},
   "out": [{"to": "PARTS", "prob": 0.35}, {"to": "LIFT_REP", "prob": 0.65}]},
  {"id": "PARTS", "label": "Ожидание запчастей от поставщика (машина на стоянке)", "meanTime": 36, "cv": 0.6, "capacity": 10,
   "external": {"party": "поставщик запчастей", "contractTime": 48, "risk": "нет на складе — неделя"},
   "out": [{"to": "LIFT_REP", "prob": 1, "tag": "после запчастей"}]},
  {"id": "PICKUP", "label": "Машина готова, ждёт владельца", "meanTime": 6, "cv": 1, "external": {"party": "владелец машины"},
   "out": [{"to": "SINK", "prob": 1}]}],
 "resources": [
  {"id": "adv", "label": "Мастер-приёмщик", "department": "front", "skills": {"RECV": 1, "QC": 1}, "staffing": sh(8, 19)},
  {"id": "foreman", "label": "Мастер цеха", "department": "shop", "skills": {"QC": 1, "DIAG": 1.2}, "staffing": sh(9, 18)},
  {"id": "mech1", "label": "Механик 1", "department": "shop", "skills": {"DIAG": 0.8, "LIFT_TO": 1, "LIFT_REP": 1}, "staffing": {**sh(9, 18), "breaks": [{"from": 13, "to": 14}]}},
  {"id": "mech2", "label": "Механик 2", "department": "shop", "skills": {"DIAG": 0.8, "LIFT_TO": 1, "LIFT_REP": 1}, "staffing": {**sh(9, 18), "breaks": [{"from": 13, "to": 14}]}},
  {"id": "mech3", "label": "Механик 3", "department": "shop", "skills": {"LIFT_TO": 1, "LIFT_REP": 1}, "staffing": {**sh(9, 18), "breaks": [{"from": 14, "to": 15}]}},
  {"id": "elec", "label": "Автоэлектрик-диагност", "department": "shop", "skills": {"DIAG": 1.3, "LIFT_REP": 0.8}, "staffing": sh(10, 19)}],
 "costs": {"currency": "RUB", "unitsPerWeek": 168, "waitPerHour": {"*": 200}, "revenuePerUnit": 9000},
 "levers": [
  {"id": "hire_mech", "label": "Четвёртый механик 9–18", "cost": 25000, "ops": [{"hire": {"id": "mech4", "like": "mech3", "hours": [[9, 18]], "daily": True}}]},
  {"id": "late_shift", "label": "Механик 3 работает 12–21", "cost": 5000, "ops": [{"resource": "mech3", "hours": [[12, 21]], "daily": True, "mode": "present"}]}]
}
params = {
 "source.lambda": pt(0.94, "≈10 машин в день (профиль 8–10: 1,5/ч, 10–18: 0,8/ч; λ — средняя за 8–18 ≈ 0,94); данных сервиса нет"),
 "source.cv": pt(0.7, "запись ровнее случайного"),
 "RECV.serviceMean": pt(0.25, "приёмка 15 мин"),
 "DIAG.serviceMean": pt(0.75, "диагностика 45 мин (0,75 норма-часа)"),
 "LIFT_TO.serviceMean": pt(1.5, "ТО 1,5 норма-часа"),
 "LIFT_REP.serviceMean": pt(3.5, "ремонт в среднем 3,5 ч, разброс большой (cv 0,9)"),
 "TIRE.serviceMean": pt(0.75, "шиномонтаж 4 колёс 45 мин"),
 "QC.serviceMean": pt(0.25, "контроль и тест-драйв 15 мин"),
 "WASH.serviceMean": pt(0.5, "мойка 30 мин"),
 "DIAG.to.SINK": pt(0.15, "15 % отказываются от ремонта после диагностики"),
 "QC.to.LIFT_REP": pt(0.1, "10 % возвращают на переделку"),
}
d = {"kind": "ops-architect/model-package", "contractVersion": "1.0.0",
 "manifest": {"packageId": "case-autoservice", "title": "Кейс универсальности: автосервис (подъёмники, запчасти, мойка)", "createdAt": "2026-11-25T00:00:00Z",
  "hashes": {"model": "sha256:" + "0" * 64, "parameters": "sha256:" + "0" * 64}, "anonymized": True},
 "model": m, "parameters": params,
 "assumptions": [
  {"id": "a1", "text": "ДОПУЩЕНИЕ: все числа — типичные значения для небольшого сервиса (3 подъёмника, 3 механика + электрик); данных реального сервиса нет; кейс проверяет выразимость", "origin": "human"},
  {"id": "a2", "text": "ДОПУЩЕНИЕ: профиль прихода 8–18, утренний пик 8–10; без выходных", "paths": ["source.lambda"], "origin": "human"},
  {"id": "a3", "text": "ДОПУЩЕНИЕ: смены — приёмщик 8–19, мастер 9–18, механики 9–18 с обедом, электрик 10–19, шиномонтаж 9–19, мойка 9–20", "origin": "human"},
  {"id": "a4", "text": "ДОПУЩЕНИЕ: подъёмник ломается в среднем раз в 2 недели (MTBF 336 ч) на 8 ч", "origin": "human"},
  {"id": "a5", "text": "ДОПУЩЕНИЕ: 35 % согласованных ремонтов ждут запчасти ~1,5 суток; стоянка на 10 машин; согласование сметы ~3 ч; владелец забирает готовую машину в среднем через 6 ч", "origin": "human"},
  {"id": "a6", "text": "ДОПУЩЕНИЕ (обход): ТО и ремонт — разные шаги (LIFT_TO, LIFT_REP) на общем подъёмнике: своё время класса движок берёт только на входном шаге", "origin": "human"},
  {"id": "a7", "text": "ДОПУЩЕНИЕ: средний чек 9000 ₽ на машину одинаков для ТО, ремонта и шин", "origin": "human"}]}
if len(sys.argv) > 2:
    for tr in d["model"]["transits"]:
        if tr["id"] == "PARTS": tr["meanTime"] = 20
    d["manifest"]["packageId"] = "case-autoservice-faster-parts"
    d["assumptions"].append({"id": "v1", "text": "ВАРИАНТ ВРУЧНУЮ: поставщик с доставкой за сутки (PARTS.meanTime 36 → 20) — рычагом не выразить: путь дороги в рычагах не поддержан (L022)", "origin": "human"})
json.dump(d, open(out + '.tmp', 'w', encoding='utf-8'), ensure_ascii=False, indent=2)
os.replace(out + '.tmp', out)
