"""SYNTHETIC 4-week exports for the `ops draft` test (the "raw file → draft" path without manual edits).

The shapes are the same as in the ops import fixtures (../import): a clinic system "row = a visit to a step" (mapping clinic-visits.map.json)
and a car service "row = a work order" (mapping autoservice-orders.map.json). The difference is the length: 4 weeks, so that discover
(the weekly rhythm needs at least a week) and the backtest on the hold-out quarter (window ≥ 100 h) work. The queues are real (FIFO by
free worker), the work time is known: reception 2–5 min, appointment 10–30, cash desk 1–4; intake 10–20,
repair 40–180, handover — the customer picks up within 5–60 min. Arrivals are Poisson on weekdays, clinic 8–19 (4/h), service 9–18 (1.2/h).
The data is invented, deterministic (seeded), there is no personal data.

Run: python -X utf8 gen-draft-synth.py  (writes the files next to itself)
"""
import os
import random
from datetime import datetime, timedelta

HERE = os.path.dirname(os.path.abspath(__file__))
rnd = random.Random(20261127)


def arrivals(start, days, h0, h1, rate):
    out = []
    for d in range(days):
        day = start + timedelta(days=d)
        if day.weekday() >= 5:
            continue
        t = day.replace(hour=h0, minute=0)
        end = day.replace(hour=h1, minute=0)
        while True:
            t = t + timedelta(hours=rnd.expovariate(rate))
            if t >= end:
                break
            out.append(t)
    return out


class Pool:
    """FIFO: an item takes the worker that became free earliest."""

    def __init__(self, names):
        self.free = {n: datetime.min for n in names}

    def take(self, at, minutes):
        who = min(self.free, key=lambda n: (max(self.free[n], at), n))
        s = max(self.free[who], at)
        e = s + timedelta(minutes=minutes)
        self.free[who] = e
        return who, s, e


def clinic():
    fmt = lambda t: t.strftime("%d.%m.%Y %H:%M")
    lines = ["Номер визита;Тип;Этап;Врач;Пришёл;Начало;Конец;Статус;Комментарий"]
    reg, doc, cash = Pool(["Администратор"]), Pool(["Врач-1", "Врач-2", "Врач-3"]), Pool(["Кассир"])
    rows = []
    for i, a in enumerate(arrivals(datetime(2026, 10, 5), 28, 8, 19, 4.0)):
        vid = f"V{10000 + i}"
        kind = "первичный" if rnd.random() < 0.6 else "повторный"
        w, s, e = reg.take(a, rnd.uniform(2, 5))
        rows.append((a, f"{vid};{kind};Регистратура;{w};{fmt(a)};{fmt(s)};{fmt(e)};Принят;"))
        left = rnd.random() < 0.05
        w2, s2, e2 = doc.take(e, rnd.uniform(10, 30) if not left else 1)
        rows.append((e, f"{vid};{kind};Приём;{w2};{fmt(e)};{fmt(s2)};{fmt(e2)};{'Ушёл без приёма' if left else 'Принят'};"))
        if not left:
            w3, s3, e3 = cash.take(e2, rnd.uniform(1, 4))
            rows.append((e2, f"{vid};{kind};Касса;{w3};{fmt(e2)};{fmt(s3)};{fmt(e3)};Принят;"))
    rows.sort(key=lambda x: x[0])
    lines += [r for _, r in rows]
    lines.append(f"V99999;первичный;Регистратура;Администратор;{fmt(datetime(2026, 10, 6, 9, 0))};;;Отменён;звонок")
    with open(os.path.join(HERE, "clinic-4w.synth.csv"), "w", encoding="utf-8", newline="\n") as f:
        f.write("\n".join(lines) + "\n")


def autoservice():
    iso = lambda t: t.strftime("%Y-%m-%dT%H:%M:%S")
    hdr = "Заказ-наряд,Вид работ,Приёмка: приехал,Приёмка: начал,Приёмка: закончил,Мастер приёмки,Ремонт: поставлен,Ремонт: начат,Ремонт: окончен,Механик,Выдача: готов,Выдача: выдан"
    lines = [hdr]
    rec, mech = Pool(["Приёмщик-1", "Приёмщик-2"]), Pool(["Механик-1", "Механик-2", "Механик-3"])
    for i, a in enumerate(arrivals(datetime(2026, 10, 5), 28, 9, 18, 1.2)):
        kind = "ТО" if rnd.random() < 0.5 else "ремонт"
        m, s, e = rec.take(a, rnd.uniform(10, 20))
        k, rs, re = mech.take(e, rnd.uniform(40, 90) if kind == "ТО" else rnd.uniform(60, 180))
        gs = re + timedelta(minutes=rnd.uniform(5, 60))
        lines.append(f"ЗН-{5000 + i},{kind},{iso(a)},{iso(s)},{iso(e)},{m},{iso(e)},{iso(rs)},{iso(re)},{k},{iso(re)},{iso(gs)}")
    with open(os.path.join(HERE, "autoservice-4w.synth.csv"), "w", encoding="utf-8", newline="\n") as f:
        f.write("\n".join(lines) + "\n")


clinic()
autoservice()
