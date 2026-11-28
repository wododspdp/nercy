"""SYNTHETIC exports for the ops import tests (deterministic, without network and without real data).

rentprog-bookings.synth.json — the shape of the all_bookings response of the public RentProg API (fields and types as in the client
the booking client of a private shift bot (not in this repository) and its test bk(): id, state, active/in_rent/ride, start_date/end_date "DD-MM-YYYY H:mm",
car{id,number,code}, car_name, car_code, location_*, deposit, the customer's personal data first_name/last_name/client{phone}).
The values are invented. Two pages (an array of pages), with a booking repeated at the boundary, as when pages shift.

clinic-visits.synth.csv — a clinic system export "row = a visit to a step" (; and a DD.MM.YYYY HH:MM date, as in Russian-locale Excel).
autoservice-orders.synth.csv — a car service export "row = a work order", every step has its own columns (ISO without a time zone).

Run: python -X utf8 gen-import-synth.py  (writes the files next to itself)
"""
import json
import os
import random
from datetime import datetime, timedelta

HERE = os.path.dirname(os.path.abspath(__file__))
rnd = random.Random(20261126)


def dmy(t):
    return f"{t.day:02d}-{t.month:02d}-{t.year} {t.hour}:{t.minute:02d}"


def rentprog():
    base = datetime(2026, 10, 1, 9, 0)
    rows = []
    for i in range(48):
        bid = 7001 + i
        start = base + timedelta(hours=rnd.randint(0, 24 * 28))
        end = start + timedelta(hours=rnd.choice([24, 48, 72, 96, 120]) + rnd.randint(0, 5))
        k = i % 8
        if k in (0, 1, 2, 3, 4):
            state, in_rent, ride, active = "Отъездила", False, True, False
        elif k == 5:
            state, in_rent, ride, active = "Активная", True, False, True
        elif k == 6:
            state, in_rent, ride, active = "Подтверждена", False, False, True
        else:
            state, in_rent, ride, active = rnd.choice(["Отмена", "Отказ клиента"]), False, False, False
        car = 1 + i % 6
        rows.append({
            "id": bid, "state": state, "active": active, "in_rent": in_rent, "ride": ride,
            "start_date": dmy(start), "end_date": dmy(end),
            "location_start": "Офис", "location_end": "Аэропорт",
            "car_name": "Синтетика Седан", "car_code": f"S{car}", "car": {"id": 900 + car, "number": f"XX-{car:03d}-XX", "code": f"S{car}"},
            "deposit": 300, "days": (end - start).days, "total": 100 * max(1, (end - start).days),
            "responsible_id": 11, "client_id": 50000 + i,
            "first_name": "Тест", "last_name": "Тестов", "client": {"phone": "+000000000"},
        })
    # special cases
    rows[8]["start_date"] = "31-02-2026 10:00"            # no such date
    rows[9]["end_date"] = "01-10-2026 8:00"               # return before pickup (time goes backwards)
    rows[10]["ride"] = "yes"                              # the flag is not boolean — outside the described values
    rows[11]["start_date"] = "2026-10-03T12:00:00+04:00"  # ISO with a time zone (the second format)
    rows[11]["end_date"] = "2026-10-05T12:30:00+04:00"
    pages = [rows[:30], [rows[29]] + rows[30:]]          # booking 29 — twice at the page boundary
    with open(os.path.join(HERE, "rentprog-bookings.synth.json"), "w", encoding="utf-8", newline="\n") as f:
        json.dump(pages, f, ensure_ascii=False, indent=1)
        f.write("\n")


def clinic():
    base = datetime(2026, 11, 2, 8, 0)
    lines = ["Номер визита;Тип;Этап;Врач;Пришёл;Начало;Конец;Статус;Комментарий"]
    fmt = lambda t: t.strftime("%d.%m.%Y %H:%M")
    doctors = ["Врач-1", "Врач-2", "Врач-3"]
    t = base
    for i in range(60):
        vid = f"V{1000 + i}"
        kind = "первичный" if i % 3 else "повторный"
        t = t + timedelta(minutes=rnd.randint(30, 90))  # ~3 days: discover requires a journal of at least one day
        if t.hour >= 19:
            t = (t + timedelta(days=1)).replace(hour=8, minute=0)
        a = t
        s = a + timedelta(minutes=rnd.randint(0, 6)); e = s + timedelta(minutes=rnd.randint(2, 5))
        lines.append(f"{vid};{kind};Регистратура;Администратор;{fmt(a)};{fmt(s)};{fmt(e)};Принят;")
        a2 = e
        s2 = a2 + timedelta(minutes=rnd.randint(0, 25)); e2 = s2 + timedelta(minutes=rnd.randint(10, 30))
        status = "Ушёл без приёма" if i % 17 == 5 else "Принят"
        lines.append(f"{vid};{kind};Приём;{doctors[i % 3]};{fmt(a2)};{fmt(s2)};{fmt(e2)};{status};")
        if status == "Принят":
            a3 = e2
            s3 = a3 + timedelta(minutes=rnd.randint(0, 8)); e3 = s3 + timedelta(minutes=rnd.randint(1, 4))
            lines.append(f"{vid};{kind};Касса;Кассир;{fmt(a3)};{fmt(s3)};{fmt(e3)};Принят;")
    # special cases
    lines.append(f"V2000;первичный;Регистратура;Администратор;{fmt(base)};;;Отменён;звонок")          # a cancellation — an exclusion
    lines.append(f"V2001;первичный;Регистратура;Администратор;05.11.2026 10:30;05.11.2026 10:20;05.11.2026 10:40;Принят;")  # taken before arrival
    lines.append(f"V2001;первичный;Приём;Врач-1;05.11.2026 10:40;05.11.2026 10:45;05.11.2026 11:00;Принят;")               # its second step — the whole item
    lines.append(f";первичный;Приём;Врач-2;05.11.2026 12:00;05.11.2026 12:05;05.11.2026 12:20;Принят;")                  # no number
    lines.append(f"V2002;первичный;Приём;Врач-2;05.11.2026 13:00;05.11.2026 13:05;05.11.2026 13:20;Перенесён;")         # the status is not described
    lines.append(f"V2003;первичный;Приём;Врач-3;5 ноября 13:00;05.11.2026 13:05;05.11.2026 13:20;Принят;")              # the time is in the wrong format
    with open(os.path.join(HERE, "clinic-visits.synth.csv"), "w", encoding="utf-8", newline="\n") as f:
        f.write("\n".join(lines) + "\n")


def autoservice():
    base = datetime(2026, 11, 9, 9, 0)
    hdr = "Заказ-наряд,Вид работ,Приёмка: приехал,Приёмка: начал,Приёмка: закончил,Мастер приёмки,Ремонт: поставлен,Ремонт: начат,Ремонт: окончен,Механик,Выдача: готов,Выдача: выдан"
    lines = [hdr]
    iso = lambda t: t.strftime("%Y-%m-%dT%H:%M:%S")
    t = base
    for i in range(40):
        t = t + timedelta(minutes=rnd.randint(20, 70))
        if t.hour >= 18:
            t = (t + timedelta(days=1)).replace(hour=9, minute=0)
        a = t; s = a + timedelta(minutes=rnd.randint(0, 15)); e = s + timedelta(minutes=rnd.randint(10, 20))
        ra = e; rs = ra + timedelta(minutes=rnd.randint(10, 120)); re = rs + timedelta(minutes=rnd.randint(40, 180))
        ga = re; gs = ga + timedelta(minutes=rnd.randint(5, 60))
        kind = "ТО" if i % 2 else "ремонт"
        if i % 9 == 4:  # diagnostics without a repair: the repair step is empty
            lines.append(f"ЗН-{500 + i},{kind},{iso(a)},{iso(s)},{iso(e)},Приёмщик-1,,,,,{iso(e)},{iso(e + timedelta(minutes=10))}")
            continue
        lines.append(f"ЗН-{500 + i},{kind},{iso(a)},{iso(s)},{iso(e)},Приёмщик-{1 + i % 2},{iso(ra)},{iso(rs)},{iso(re)},Механик-{1 + i % 3},{iso(ga)},{iso(gs)}")
    with open(os.path.join(HERE, "autoservice-orders.synth.csv"), "w", encoding="utf-8", newline="\n") as f:
        f.write("\n".join(lines) + "\n")


rentprog()
clinic()
autoservice()
