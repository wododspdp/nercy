# Builds model.json of the "restaurant" case (all numbers are ASSUMPTIONS, see README and assumptions[]).
# python build-model.py model.json                      — the model
# python build-model.py out/variant-patience.json patience — the variant with guest patience (GAPS item 2)
import json, os, sys
out = sys.argv[1]
def sh(a, b, n=1): return {"period": 24, "steps": [{"until": a, "servers": 0}, {"until": b, "servers": n}] + ([{"until": 24, "servers": 0}] if b < 24 else [])}
def pt(v, note): return {"value": {"kind": "point", "value": v}, "source": "assumed", "status": "assumed", "confidence": "draft", "note": "ДОПУЩЕНИЕ: " + note}
HALL, DEL = "зал", "доставка"
OPEN, CLOSE = 11, 23
m = {
 "timeUnit": "hour",
 "source": {"lambda": 9.64, "cv": 1, "route": "HOST",
  "profile": {"kind": "piecewise", "after": "repeat", "steps": [
   {"until": 11, "rate": 0}, {"until": 12, "rate": 4}, {"until": 15, "rate": 14}, {"until": 18, "rate": 4},
   {"until": 22, "rate": 12}, {"until": 24, "rate": 0}]},
  "classes": [{"id": HALL, "share": 0.75, "priority": 2}, {"id": DEL, "share": 0.25, "priority": 2}]},
 "departments": [{"id": "hall", "title": "Зал"}, {"id": "kitchen", "title": "Кухня и бар"}, {"id": "delivery", "title": "Доставка"}],
 "assets": [{"id": "table", "capacity": 14, "schedule": sh(OPEN, 24, 14)}],
 "stations": [
  {"id": "HOST", "label": "Хостес: встреча и посадка / приём заказа доставки", "department": "hall", "serviceMean": 0.03, "serviceCv": 0.5, "servers": 1,
   "staffing": sh(OPEN, CLOSE),
   "out": [{"to": "ORDER", "prob": 0.75, "probByClass": {HALL: 1, DEL: 0}}, {"to": "SPLIT", "prob": 0.25, "probByClass": {HALL: 0, DEL: 1}}]},
  {"id": "ORDER", "label": "Официант принимает заказ (стол занят)", "department": "hall", "serviceMean": 0.08, "serviceCv": 0.5, "servers": 1, "staffedBy": "pool", "needs": ["table"],
   "out": [{"to": "SPLIT", "prob": 1}]},
  # hot-kitchen cooks are pool people (cook1–3), not shift levels of the step: "one more cook" is expressed by
  # hiring by template (lever cook4), while `set HOT.servers` on a step with a shift does not change the physics (L022)
  {"id": "HOT", "label": "Горячий цех", "department": "kitchen", "serviceMean": 0.18, "serviceCv": 0.5, "servers": 1, "staffedBy": "pool",
   "out": [{"to": "JOIN", "prob": 1}]},
  {"id": "COLD", "label": "Холодный цех", "department": "kitchen", "serviceMean": 0.06, "serviceCv": 0.5, "servers": 1, "staffing": sh(OPEN, CLOSE),
   "out": [{"to": "JOIN", "prob": 1}]},
  {"id": "BAR", "label": "Бар: напитки", "department": "kitchen", "serviceMean": 0.04, "serviceCv": 0.5, "servers": 1, "staffing": sh(OPEN, CLOSE),
   "out": [{"to": "JOIN", "prob": 1}]},
  {"id": "SERVE", "label": "Подача блюд (стол)", "department": "hall", "serviceMean": 0.05, "serviceCv": 0.5, "servers": 1, "staffedBy": "pool", "needs": ["table"],
   "out": [{"to": "EAT", "prob": 1}]},
  {"id": "EAT", "label": "Гости едят (стол занят; обход: шаг с 40 «приборами»)", "department": "hall", "serviceMean": 0.6, "serviceCv": 0.4, "servers": 40, "needs": ["table"],
   "servicePace": {"period": 24, "steps": [{"until": 17, "factor": 1}, {"until": 24, "factor": 1.8}]},
   "out": [{"to": "BILL", "prob": 1}]},
  {"id": "BILL", "label": "Счёт и оплата (стол)", "department": "hall", "serviceMean": 0.08, "serviceCv": 0.6, "servers": 1, "staffedBy": "pool", "needs": ["table"],
   "out": [{"to": "CLEAN", "prob": 1}]},
  {"id": "CLEAN", "label": "Уборка и сервировка стола", "department": "hall", "serviceMean": 0.08, "serviceCv": 0.4, "servers": 1, "staffedBy": "pool", "needs": ["table"],
   "out": [{"to": "SINK", "prob": 1}]},
  {"id": "PACK", "label": "Упаковка доставки", "department": "delivery", "serviceMean": 0.04, "serviceCv": 0.5, "servers": 1, "staffing": sh(OPEN, CLOSE),
   "out": [{"to": "RIDE", "prob": 1}]},
  {"id": "RIDE", "label": "Курьер: рейс туда и обратно", "department": "delivery", "serviceMean": 0.6, "serviceCv": 0.4, "servers": 1, "staffedBy": "pool",
   "out": [{"to": "SINK", "prob": 1}]}],
 "forks": [{"id": "SPLIT", "label": "Заказ на кухню: горячее, холодное, напитки", "branches": ["HOT", "COLD", "BAR"]}],
 "joins": [{"id": "JOIN", "label": "Заказ собран на раздаче", "out": [
  {"to": "SERVE", "prob": 0.75, "probByClass": {HALL: 1, DEL: 0}}, {"to": "PACK", "prob": 0.25, "probByClass": {HALL: 0, DEL: 1}}]}],
 "resources": [
  {"id": "w1", "label": "Официант 1", "department": "hall", "skills": {"ORDER": 1, "SERVE": 1, "BILL": 1, "CLEAN": 1}, "staffing": sh(11, 24)},
  {"id": "w2", "label": "Официант 2", "department": "hall", "skills": {"ORDER": 1, "SERVE": 1, "BILL": 1, "CLEAN": 1}, "staffing": sh(11, 23)},
  {"id": "w3", "label": "Официант 3 (обед)", "department": "hall", "skills": {"ORDER": 1, "SERVE": 1, "BILL": 1, "CLEAN": 1}, "staffing": sh(11, 17)},
  {"id": "w4", "label": "Официант 4 (вечер)", "department": "hall", "skills": {"ORDER": 1, "SERVE": 1, "BILL": 1, "CLEAN": 1}, "staffing": sh(17, 24)},
  {"id": "bus", "label": "Помощник официанта", "department": "hall", "skills": {"CLEAN": 1.3, "SERVE": 1}, "staffing": sh(12, 24)},
  {"id": "c1", "label": "Курьер 1", "department": "delivery", "skills": {"RIDE": 1}, "staffing": sh(11, 24)},
  {"id": "c2", "label": "Курьер 2", "department": "delivery", "skills": {"RIDE": 1}, "staffing": sh(12, 22)},
  *[{"id": f"cook{i}", "label": f"Повар горячего цеха {i}", "department": "kitchen", "skills": {"HOT": 1}, "staffing": sh(OPEN, CLOSE)} for i in (1, 2, 3)]],
 "costs": {"currency": "RUB", "unitsPerWeek": 168, "waitPerHour": {"*": 400}, "revenuePerUnit": 3200, "perLost": 3200},
 "levers": [
  {"id": "cook4", "label": "Четвёртый повар горячего цеха в пики 12–15 и 18–22", "cost": 30000, "ops": [{"hire": {"id": "cook4", "like": "cook1", "hours": [[12, 15], [18, 22]], "daily": True}}]},
  {"id": "courier3", "label": "Третий курьер 18–22", "cost": 12000, "ops": [{"hire": {"id": "c3", "like": "c2", "hours": [[18, 22]], "daily": True}}]},
  {"id": "waiter_lunch", "label": "Официант 4 выходит и на обед 12–15", "cost": 9000, "ops": [{"resource": "w4", "hours": [[12, 15], [17, 24]], "daily": True, "mode": "present"}]}]
}
params = {
 "source.lambda": pt(9.64, "компаний (столов-заказов) в час — средняя за часы приёма 11–22 (поток задаёт профиль, λ — ориентир): обед 12–15 — 14/ч, ужин 18–22 — 12/ч, межпик 4/ч; после 22 — не принимаем"),
 "source.cv": pt(1, "компании приходят случайно (Пуассон)"),
 "class.зал.share": pt(0.75, "75 % заказов — в зале"),
 "HOST.serviceMean": pt(0.03, "встреча и посадка ~2 мин"),
 "ORDER.serviceMean": pt(0.08, "приём заказа ~5 мин"),
 "HOT.serviceMean": pt(0.18, "горячее на заказ компании ~11 мин рабочего времени повара"),
 "COLD.serviceMean": pt(0.06, "холодное ~4 мин"),
 "BAR.serviceMean": pt(0.04, "напитки ~2–3 мин"),
 "SERVE.serviceMean": pt(0.05, "подача ~3 мин"),
 "EAT.serviceMean": pt(0.6, "обед за столом ~36 мин; вечером ×1,8 (servicePace) ≈ 65 мин"),
 "BILL.serviceMean": pt(0.08, "счёт и оплата ~5 мин"),
 "CLEAN.serviceMean": pt(0.08, "уборка и сервировка ~5 мин"),
 "PACK.serviceMean": pt(0.04, "упаковка ~2–3 мин"),
 "RIDE.serviceMean": pt(0.6, "рейс курьера туда-обратно ~36 мин"),
}
d = {"kind": "ops-architect/model-package", "contractVersion": "1.0.0",
 "manifest": {"packageId": "case-restaurant", "title": "Кейс универсальности: ресторан с залом и доставкой", "createdAt": "2026-11-25T00:00:00Z",
  "hashes": {"model": "sha256:" + "0" * 64, "parameters": "sha256:" + "0" * 64}, "anonymized": True},
 "model": m, "parameters": params,
 "assumptions": [
  {"id": "r1", "text": "ДОПУЩЕНИЕ: все числа — типичные значения для ресторана на 14 столов с доставкой; данных реального ресторана нет; кейс проверяет выразимость", "origin": "human"},
  {"id": "r2", "text": "ДОПУЩЕНИЕ: заявка = компания гостей (стол-заказ), размер компании не моделируется — все столы одинаковые", "origin": "human"},
  {"id": "r3", "text": "ДОПУЩЕНИЕ: гостей принимаем 11–22 без выходных (обед и ужин), кухня и бар 11–23, зал и курьер 1 работают до 24 — «пока не уйдёт последний гость» (обход: finishQueue у людей пула не поддержан, GAPS № 4)", "paths": ["source.lambda"], "origin": "human"},
  {"id": "r4", "text": "ДОПУЩЕНИЕ: каждый заказ идёт во все три цеха (горячий, холодный, бар) и ждёт самый долгий", "origin": "human"},
  {"id": "r5", "text": "ДОПУЩЕНИЕ (обход): «гости едят» — шаг с 40 приборами и столом в needs; стол держится только на шагах с needs — пока готовит кухня, стол в модели свободен (см. GAPS № 1)", "origin": "human"},
  {"id": "r6", "text": "ДОПУЩЕНИЕ: смены — официанты 11–24, 11–23, 11–17, 17–24, помощник 12–24, курьеры 11–24 и 12–22, кухня и бар 11–23 (три повара горячего цеха — люди пула cook1–3, 11–23)", "origin": "human"},
  {"id": "r7", "text": "ДОПУЩЕНИЕ: средний чек 3200 ₽ на компанию одинаков для зала и доставки; ушедший без стола — потеря чека", "origin": "human"}]}
if len(sys.argv) > 2 and sys.argv[2] == "patience":
    # demo variant for GAPS item 2: guest patience is one budget for the whole path, not only for waiting for a table
    m["source"]["patienceMean"] = 0.33
    params["source.patienceMean"] = pt(0.33, "гость ждёт свободный стол в среднем 20 мин и уходит")
    d["manifest"]["packageId"] = "case-restaurant-patience"
    d["assumptions"].append({"id": "v1", "text": "ВАРИАНТ: терпение гостя 20 мин (source.patienceMean) — движок применяет его ко ВСЕМ очередям пути, включая кухню, счёт и курьера", "origin": "human"})
json.dump(d, open(out + '.tmp', 'w', encoding='utf-8'), ensure_ascii=False, indent=2)
os.replace(out + '.tmp', out)
