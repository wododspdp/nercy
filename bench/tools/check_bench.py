"""Check every bench case against the rule and thresholds of catalog/catalog.json, independently of the ops code.

    python -I bench/tools/check_bench.py .        (from the repository root)
Prints one line per case and exits 1 if a computed verdict differs from expect.json.
The rules are read as plain text from the catalog; this file is a second, separate reading of them.
"""
import csv, json, os, re, sys
from collections import Counter, defaultdict
from datetime import datetime, timedelta

ROOT = sys.argv[1] if len(sys.argv) > 1 else '.'
CAT = json.load(open(os.path.join(ROOT, 'catalog', 'catalog.json'), encoding='utf-8'))
TH = {s['code']: s['thresholds'] for s in CAT['signals']}
END = datetime(2026, 3, 31, 23, 59)


def rows(d, name):
    p = os.path.join(d, 'input', name)
    return list(csv.DictReader(open(p, encoding='utf-8'))) if os.path.exists(p) else []


def ts(s):
    return datetime.strptime(s, '%Y-%m-%dT%H:%M')


def p3(d, th):
    ev = rows(d, 'events.csv')
    created = sorted(ts(r['time']).date() for r in ev if r['kind'] == 'created')
    by_field = defaultdict(list)
    for r in ev:
        if r['kind'] == 'field_set' and r['actor'].startswith('robot:'):
            by_field[r['field']].append(ts(r['time']).date())
    for days in by_field.values():
        days = sorted(set(days))
        marks = days + [END.date() + timedelta(days=1)]
        for a, b in zip(marks, marks[1:]):
            gap = (b - a).days - 1
            inflow = [c for c in created if a < c < b]
            if gap >= th['silentDays'] and inflow:
                return True
    return False


def p4(d, th):
    ev = rows(d, 'events.csv')
    robot = {}
    for r in ev:
        if r['kind'] == 'field_set' and r['actor'].startswith('robot:'):
            robot[(r['entity'], r['field'])] = ts(r['time'])
    per_field = Counter(f for (_, f) in robot)
    hit = Counter()
    for r in ev:
        k = (r['entity'], r['field'])
        if r['kind'] == 'field_set' and not r['actor'].startswith('robot:') and k in robot:
            if timedelta(0) < ts(r['time']) - robot[k] <= timedelta(hours=th['windowHours']):
                hit[r['field']] += 1
    return any(hit[f] / n >= th['minShare'] for f, n in per_field.items())


def p5(d, th):
    chat = rows(d, 'chat.csv')
    recs = {(r['deal'], r['amount']) for r in rows(d, 'crm_payments.csv')}
    dup = []
    for r in chat:
        m = re.match(r'#\S+\s+(D-\d+)\D+(\d+)', r['text'])
        if m and (m.group(1), m.group(2)) in recs:
            dup.append(ts(r['time']))
    if len(dup) < th['minPosts']:
        return False
    return (max(dup) - min(dup)).days + 1 >= 7 * th['minWeeks']


def p6(d, th):
    chat = rows(d, 'chat.csv')
    for m in rows(d, 'members.csv'):
        code = m['code']
        mentions = sum(1 for r in chat if r['author'] != code and re.search(rf'\b{re.escape(code)}\b', r['text']))
        own = sum(1 for r in chat if r['author'] == code)
        if mentions >= th['minMentions'] and own <= th['maxOwn']:
            return True
    return False


OUTSIDE = re.compile(r'на (мою )?карту|мне на карту|в кассу не пробивал|из своих|наличными[^,]*, в кассу не')


def p8(d, th):
    chat = rows(d, 'chat.csv')
    receipts = {r['receipt'] for r in rows(d, 'till.csv')}
    outside = 0
    for r in chat:
        named = re.findall(r'R-\d+', r['text'])
        if named and all(x in receipts for x in named):
            continue
        if OUTSIDE.search(r['text']):
            outside += 1
    return outside >= th['minMentions']


def p9(d, th):
    ev = rows(d, 'events.csv')
    enter, left = {}, {}
    for r in ev:
        if r['kind'] == 'stage_change':
            enter[(r['entity'], r['stage_to'])] = ts(r['time'])
            left[(r['entity'], r['stage_from'])] = ts(r['time'])
    closed = {r['stage'] for r in rows(d, 'stages.csv') if r['closed'] == 'yes'}
    per_stage = defaultdict(list)
    for (e, st), t0 in enter.items():
        if st in closed:
            continue
        t1 = left.get((e, st), END)
        per_stage[st].append((t1 - t0).total_seconds() / 86400 > th['stageDays'])
    return any(sum(v) / len(v) >= th['minShare'] for v in per_stage.values())


def norm_amount(s):
    return round(float(s.replace(',', '.')), 2)


def p10(d, th):
    crm = {r['order']: norm_amount(r['amount']) for r in rows(d, 'crm_orders.csv')}
    acc = {r['order_ref']: norm_amount(r['sum']) for r in rows(d, 'accounting.csv')}
    mism = [k for k in crm if k in acc and crm[k] != acc[k]]
    return len(mism) >= th['minMismatches']


def p11(d, th):
    ev = rows(d, 'events.csv')
    acts = defaultdict(list)
    fields = defaultdict(set)
    for r in ev:
        if r['actor'].startswith('robot:'):
            continue
        acts[r['actor']].append(ts(r['time']))
        if r['kind'] == 'field_set':
            fields[r['actor']].add(r['field'])
    for p, tt in acts.items():
        if len(tt) < th['minActions']:
            continue
        last = max(tt)
        if (END - last).days < th['silentDays']:
            continue
        others = any(max(v) > last for q, v in acts.items() if q != p)
        orphans = [f for f in fields[p] if not any(r['field'] == f and ts(r['time']) > last for r in ev)]
        if others and len(orphans) >= th['minOrphans']:
            return True
    return False


def p12(d, th):
    ev = rows(d, 'events.csv')
    shift = {r['code']: (r['shift_start'], r['shift_end']) for r in rows(d, 'people.csv')}
    off = Counter(); total = Counter()
    for r in ev:
        a = r['actor']
        if a not in shift:
            continue
        total[a] += 1
        hm = r['time'][11:16]
        if not (shift[a][0] <= hm < shift[a][1]):
            off[a] += 1
    heavy = [a for a in total if total[a] >= th['minActions'] and off[a] / total[a] >= th['minOffShare']]
    return len(heavy) == 1 and all(off[b] == 0 for b in total if b != heavy[0])


RULES = {'P3': p3, 'P4': p4, 'P5': p5, 'P6': p6, 'P8': p8, 'P9': p9, 'P10': p10, 'P11': p11, 'P12': p12}
bad = 0
for sign in sorted(RULES, key=lambda s: int(s[1:])):
    for v in ('fires', 'quiet'):
        d = os.path.join(ROOT, 'bench', sign.lower(), v)
        exp = json.load(open(os.path.join(d, 'expect.json'), encoding='utf-8'))
        got = RULES[sign](d, TH[sign])
        ok = got == exp['fires'] and exp['catalog_version'] == CAT['version']
        bad += not ok
        print(f'{sign:4} {v:5} expect={exp["fires"]!s:5} computed={got!s:5} {"ok" if ok else "MISMATCH"}')
sys.exit(1 if bad else 0)
