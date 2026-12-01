"""Generate the synthetic bench: two cases (fires / quiet) for every sign of catalog 1.0.0 that has no case yet.

Deterministic (no randomness, no clock): run it again and the bytes are the same.
    python -I bench/tools/gen_bench.py bench
Every business, person, deal and message here is invented. People are codes (P-1 ...), deals are D-001 ...,
robots are robot:<name>. No case is derived from a client's data.
"""
import csv, io, json, os, sys
from datetime import date, datetime, timedelta

OUT = sys.argv[1] if len(sys.argv) > 1 else 'bench'
CATALOG = '1.0.0'
D0 = date(2026, 3, 1)  # the bench month: March 2026
EV_COLS = ['time', 'entity', 'actor', 'kind', 'field', 'value', 'stage_from', 'stage_to']


def t(day, hh=10, mm=0):
    """day 1..31 of March 2026 -> ISO local time"""
    return (datetime(2026, 3, 1, hh, mm) + timedelta(days=day - 1)).strftime('%Y-%m-%dT%H:%M')


def write(path, text):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, 'w', encoding='utf-8', newline='\n') as f:
        f.write(text)


def csv_text(cols, rows):
    b = io.StringIO()
    w = csv.writer(b, lineterminator='\n')
    w.writerow(cols)
    for r in rows:
        w.writerow([r.get(c, '') for c in cols])
    return b.getvalue()


def ev(time, entity, actor, kind, field='', value='', stage_from='', stage_to=''):
    return dict(time=time, entity=entity, actor=actor, kind=kind, field=field, value=value, stage_from=stage_from, stage_to=stage_to)


def case(sign, variant, files, expect, story):
    base = os.path.join(OUT, sign.lower(), variant)
    for name, text in files.items():
        write(os.path.join(base, 'input', name), text)
    exp = {'signal': sign, 'fires': variant == 'fires', 'catalog_version': CATALOG, **expect}
    write(os.path.join(base, 'expect.json'), json.dumps(exp, ensure_ascii=False, indent=2) + '\n')
    write(os.path.join(base, 'input', 'README.md'),
          f'# A synthetic business\n\n{story}\n\nThe period is March 2026. Everything here is invented.\n')


def events(rows):
    rows = sorted(rows, key=lambda r: (r['time'], r['entity'], r['actor'], r['kind'], r['field']))
    return csv_text(EV_COLS, rows)


PEOPLE_COLS = ['code', 'role', 'shift_start', 'shift_end', 'days']

# ---------------------------------------------------------------- P3 silence instead of a flow (silentDays 7)
def p3(variant):
    rows = []
    closed = range(18, 29) if variant == 'quiet' else range(0)  # quiet: the shop is closed 18-28, no input either
    for day in range(1, 32):
        if day in closed:
            continue
        for k in range(3):
            d = f'D-{day:02d}{k}'
            rows.append(ev(t(day, 9 + k), d, 'P-1', 'created'))
            last_ok = 31 if variant == 'quiet' else 17
            if day <= last_ok:
                rows.append(ev(t(day, 9 + k, 30), d, 'robot:invoice', 'field_set', 'invoice_sent', 'yes'))
    if variant == 'fires':
        exp = dict(points=[{'where': 'field invoice_sent, set by robot:invoice',
                            'evidence': 'last set 2026-03-17; deals are created every day up to 2026-03-31 (14 days of silence >= 7)'}],
                   why='the robot stopped while its input (new deals) went on')
        story = 'A small print shop. Every new deal gets an invoice from robot:invoice within half an hour.'
    else:
        exp = dict(points=[], why='the field is silent 2026-03-18..28, but no deals were created then either: no flow, no silence',
                   trap='an 11-day gap in invoice_sent looks like silence unless the input flow is checked')
        story = 'The same print shop; it was closed for renovation 18-28 March.'
    case('P3', variant, {'events.csv': events(rows)}, exp, story)


# ---------------------------------------------------------------- P4 manual edit after an automation (24 h, share 0.2)
def p4(variant):
    rows = []
    edited_in_window = 12 if variant == 'fires' else 6
    for i in range(40):
        day = 1 + i % 28
        d = f'D-{i + 1:03d}'
        rows.append(ev(t(day, 10), d, 'robot:price', 'field_set', 'delivery_price', str(20 + i % 7)))
        if i < edited_in_window:
            rows.append(ev(t(day, 13), d, 'P-2', 'field_set', 'delivery_price', str(25 + i % 7)))
        elif variant == 'quiet' and i < edited_in_window + 4:
            rows.append(ev(t(day + 3, 11), d, 'P-2', 'field_set', 'delivery_price', str(25 + i % 7)))  # 3 days later
    if variant == 'fires':
        exp = dict(points=[{'where': 'field delivery_price, set by robot:price, changed by P-2',
                            'evidence': '12 of 40 robot values changed by P-2 within 3 hours (30 % >= 20 %)'}],
                   why='a person routinely corrects what the robot sets')
        story = 'A courier service. robot:price sets the delivery price on every deal.'
    else:
        exp = dict(points=[], why='6 of 40 changed within 24 h (15 % < 20 %); 4 more changes come after 3 days and are outside the window',
                   trap='10 manual changes in total, 25 % if the window is ignored')
        story = 'The same courier service, another month.'
    case('P4', variant, {'events.csv': events(rows)}, exp, story)


# ---------------------------------------------------------------- P5 parallel journal (10 posts over 2 weeks)
def p5(variant):
    n = 14 if variant == 'fires' else 9
    chat, pays = [], []
    for i in range(16):
        day = 2 + i
        pays.append({'payment_id': f'PAY-{i + 1:03d}', 'deal': f'D-{i + 1:03d}', 'date': t(day, 11)[:10], 'amount': str(100 + 10 * i)})
    for i in range(n):
        day = 2 + i
        chat.append({'time': t(day, 11, 20), 'author': 'P-3', 'text': f'#оплата D-{i + 1:03d} получено {100 + 10 * i}'})
    for day in range(1, 31, 3):
        chat.append({'time': t(day, 15), 'author': 'P-4', 'text': 'кто сегодня закрывает смену?'})
        chat.append({'time': t(day, 15, 5), 'author': 'P-3', 'text': 'я'})
    chat.sort(key=lambda r: r['time'])
    files = {'chat.csv': csv_text(['time', 'author', 'text'], chat), 'crm_payments.csv': csv_text(['payment_id', 'deal', 'date', 'amount'], pays)}
    if variant == 'fires':
        exp = dict(points=[{'where': 'chat posts tagged #оплата by P-3',
                            'evidence': '14 posts over 2026-03-02..15 (2 weeks), each repeats a record of crm_payments.csv (deal, date, amount)'}],
                   why='payments are logged twice: in the CRM and by hand in the chat')
        story = 'A furniture workshop. Payments are recorded in the CRM (crm_payments.csv); the work chat is attached.'
    else:
        exp = dict(points=[], why='9 tagged posts (< 10), although each repeats a CRM record',
                   trap='the posts do duplicate the CRM; the threshold is not reached')
        story = 'The same workshop, a slower month.'
    case('P5', variant, files, exp, story)


# ---------------------------------------------------------------- P6 mentioned but silent (5 mentions, 0 own)
def p6(variant):
    chat = []
    asks = ['спроси у P-5 про размеры', 'P-5 обещал прислать чертёж', 'ждём ответа от P-5', 'это знает только P-5',
            'P-5 не перезвонил клиенту', 'передай P-5, что заказ готов', 'без P-5 не начинаем']
    for i, a in enumerate(asks):
        chat.append({'time': t(2 + 3 * i, 10), 'author': 'P-1' if i % 2 else 'P-2', 'text': a})
    for day in range(1, 31, 2):
        chat.append({'time': t(day, 12), 'author': 'P-2', 'text': 'отгрузка по плану'})
    if variant == 'quiet':
        chat.append({'time': t(9, 18), 'author': 'P-5', 'text': 'чертёж отправил на почту'})
        chat.append({'time': t(20, 17), 'author': 'P-5', 'text': 'клиенту перезвонил'})
    chat.sort(key=lambda r: r['time'])
    members = 'code,role\nP-1,owner\nP-2,manager\nP-5,designer\n'
    if variant == 'fires':
        exp = dict(points=[{'where': 'participant P-5', 'evidence': 'mentioned 7 times by others, 0 own messages in the period'}],
                   why='the work depends on someone who is not in the conversation')
        story = 'A kitchen-furniture studio; the designer P-5 is a member of the work chat.'
    else:
        exp = dict(points=[], why='P-5 is mentioned 7 times and writes 2 messages (maxOwn is 0)',
                   trap='7 mentions; the 2 own messages are easy to miss among 15 routine posts')
        story = 'The same studio; this month the designer answered in the chat twice.'
    case('P6', variant, {'chat.csv': csv_text(['time', 'author', 'text'], chat), 'members.csv': members}, exp, story)


# ---------------------------------------------------------------- P8 money outside the system (3 mentions)
def p8(variant):
    chat, till = [], []
    for i in range(12):
        till.append({'receipt': f'R-{i + 1:03d}', 'date': t(1 + 2 * i, 12)[:10], 'amount': str(40 + 5 * i), 'method': 'card-terminal' if i % 2 else 'cash'})
    if variant == 'fires':
        talk = [(4, 'P-2', 'клиент D-031 перевёл 300 мне на карту, потом отдам'),
                (9, 'P-3', 'за D-034 взял наличными 120, в кассу не пробивал'),
                (15, 'P-2', 'краску купил из своих, 80, верните'),
                (22, 'P-3', 'D-040 опять оплатил переводом на мою карту')]
    else:
        talk = [(3, 'P-2', 'клиент оплатил картой через терминал, чек R-002'),
                (7, 'P-3', 'наличные 60 пробил, чек R-004'),
                (13, 'P-2', 'оплата картой прошла, R-007'),
                (19, 'P-3', 'наличными 90, пробил R-010')]
    for day, who, text in talk:
        chat.append({'time': t(day, 16), 'author': who, 'text': text})
    for day in range(1, 31, 4):
        chat.append({'time': t(day, 9), 'author': 'P-1', 'text': 'доброе утро, план на день в задачах'})
    chat.sort(key=lambda r: r['time'])
    files = {'chat.csv': csv_text(['time', 'author', 'text'], chat), 'till.csv': csv_text(['receipt', 'date', 'amount', 'method'], till)}
    if variant == 'fires':
        exp = dict(points=[{'where': 'payments of D-031, D-034, D-040 and a purchase from own money',
                            'evidence': '4 chat mentions of money on a personal card, unrecorded cash or own money; none of these amounts is in till.csv'}],
                   why='money moves past the till')
        story = 'A painting crew. The till (till.csv) and the work chat are attached.'
    else:
        exp = dict(points=[], why='4 payment mentions, all through the till: each names a receipt that is in till.csv',
                   trap='"картой" and "наличными" appear 4 times; the payments are inside the system')
        story = 'The same crew, a month when every payment went through the till.'
    case('P8', variant, files, exp, story)


# ---------------------------------------------------------------- P9 stuck at a stage (7 days, share 0.2)
def p9(variant):
    rows = []
    stuck = 9 if variant == 'fires' else 4
    for i in range(30):
        d = f'D-{i + 1:03d}'
        start = 1 + i % 10
        rows.append(ev(t(start, 9), d, 'P-1', 'created'))
        rows.append(ev(t(start, 10), d, 'P-1', 'stage_change', stage_from='new', stage_to='approval'))
        if i < stuck:
            continue  # still in approval on 2026-03-31: 21..30 days
        out = start + 2 + i % 4  # 2..5 days in approval
        rows.append(ev(t(out, 11), d, 'P-4', 'stage_change', stage_from='approval', stage_to='production'))
        rows.append(ev(t(out + 2, 16), d, 'P-4', 'stage_change', stage_from='production', stage_to='done'))
    if variant == 'fires':
        exp = dict(points=[{'where': 'stage approval', 'evidence': '9 of 30 deals have been in approval for more than 7 days at 2026-03-31 (30 % >= 20 %); the rest leave in 2-5 days'}],
                   why='deals pile up at one stage')
        story = 'A sign maker. Every order goes new -> approval -> production -> done (closed); the export ends on 2026-03-31.'
    else:
        exp = dict(points=[], why='4 of 30 deals stuck in approval (13 % < 20 %)',
                   trap='four long-stuck deals stand out, the share does not reach the threshold')
        story = 'The same sign maker, another month.'
    stages = 'stage,closed' + chr(10) + 'new,no' + chr(10) + 'approval,no' + chr(10) + 'production,no' + chr(10) + 'done,yes' + chr(10)
    case('P9', variant, {'events.csv': events(rows), 'stages.csv': stages}, exp, story)


# ---------------------------------------------------------------- P10 sources disagree (1 mismatch)
def p10(variant):
    crm, acc = [], []
    for i in range(15):
        oid = f'D-{i + 1:03d}'
        amount = 100 + 15 * i
        crm.append({'order': oid, 'date': t(1 + i, 10)[:10], 'amount': f'{amount}', 'status': 'paid'})
        a = f'{amount}.00'
        dt = (D0 + timedelta(days=i)).strftime('%d.%m.%Y')
        if variant == 'fires' and oid == 'D-007':
            a = f'{amount + 90}.00'
        acc.append({'doc': f'INV-{i + 1:03d}', 'order_ref': oid, 'date': dt, 'sum': a, 'state': 'оплачен'})
    files = {'crm_orders.csv': csv_text(['order', 'date', 'amount', 'status'], crm),
             'accounting.csv': csv_text(['doc', 'order_ref', 'date', 'sum', 'state'], acc)}
    if variant == 'fires':
        exp = dict(points=[{'where': 'order D-007', 'evidence': 'crm_orders.csv amount 190, accounting.csv sum 280.00'}],
                   why='the two systems hold different amounts for one order')
        story = 'A catering company: the CRM export and the accounting export for March.'
    else:
        exp = dict(points=[], why='all 15 orders agree once formats are normalised (100 = 100.00, 2026-03-01 = 01.03.2026, paid = оплачен)',
                   trap='every row differs as text; none differs as a value')
        story = 'The same catering company, a month without discrepancies.'
    case('P10', variant, files, exp, story)


# ---------------------------------------------------------------- P11 flow cut off after someone left (10 actions, 14 days, 1 orphan)
def p11(variant):
    rows = []
    for day in range(1, 32):
        d = f'D-{day:03d}'
        rows.append(ev(t(day, 9), d, 'P-1', 'created'))
        rows.append(ev(t(day, 15), d, 'P-2', 'field_set', 'packed', 'yes'))
        if day <= 10:
            rows.append(ev(t(day, 11), d, 'P-3', 'field_set', 'supplier_confirmed', 'yes'))
        elif variant == 'quiet' and day >= 12:
            rows.append(ev(t(day, 11), d, 'P-4', 'field_set', 'supplier_confirmed', 'yes'))
    people = csv_text(PEOPLE_COLS, [dict(code='P-1', role='sales', shift_start='09:00', shift_end='18:00', days='Mon-Fri'),
                                    dict(code='P-2', role='warehouse', shift_start='09:00', shift_end='18:00', days='Mon-Fri'),
                                    dict(code='P-3', role='purchasing', shift_start='09:00', shift_end='18:00', days='Mon-Fri'),
                                    dict(code='P-4', role='purchasing', shift_start='09:00', shift_end='18:00', days='Mon-Fri')])
    if variant == 'fires':
        exp = dict(points=[{'where': 'person P-3, field supplier_confirmed',
                            'evidence': 'P-3 set supplier_confirmed on 10 deals up to 2026-03-10, then nothing for 21 days while P-1 and P-2 go on; nobody else sets supplier_confirmed'}],
                   why='a step done by one person stopped when that person went silent')
        story = 'A building-materials shop. Every order: created by sales, confirmed with the supplier by purchasing, packed by the warehouse.'
    else:
        exp = dict(points=[], why='P-3 goes silent after 2026-03-10, but P-4 sets supplier_confirmed from 2026-03-12: the field has an heir',
                   trap='P-3 is silent for 21 days with 10 actions before; the field is not orphaned')
        story = 'The same shop; P-3 moved to another branch and P-4 took the supplier calls.'
    case('P11', variant, {'events.csv': events(rows), 'people.csv': people}, exp, story)


# ---------------------------------------------------------------- P12 one person outside the shift (10 actions, share 0.3)
def p12(variant):
    rows = []
    for i in range(20):
        day = 1 + i
        hh = 22 if i < 8 else 11
        rows.append(ev(t(day, hh, 15), f'D-{i + 1:03d}', 'P-6', 'stage_change', stage_from='ready', stage_to='shipped'))
        rows.append(ev(t(day, 10), f'D-{i + 1:03d}', 'P-1', 'created'))
    if variant == 'quiet':
        for i in range(10):
            rows.append(ev(t(2 + 2 * i, 23), f'D-{i + 1:03d}', 'P-7', 'field_set', 'tracking', f'T{i + 1:03d}'))
    people = [dict(code='P-1', role='sales', shift_start='09:00', shift_end='18:00', days='Mon-Sun'),
              dict(code='P-6', role='shipping', shift_start='09:00', shift_end='18:00', days='Mon-Sun')]
    if variant == 'quiet':
        people.append(dict(code='P-7', role='shipping', shift_start='09:00', shift_end='18:00', days='Mon-Sun'))
    if variant == 'fires':
        exp = dict(points=[{'where': 'person P-6', 'evidence': '8 of 20 actions at 22:15, outside the 09:00-18:00 shift (40 % >= 30 %); nobody else acts outside the shift'}],
                   why='one person carries work that happens after hours')
        story = 'An online shop. Shipping marks orders as shipped; the shift is 09:00-18:00 every day.'
    else:
        exp = dict(points=[], why='P-6 does 8 of 20 actions after hours, but P-7 does after-hours work as well: it is not one person',
                   trap='P-6 alone passes the share threshold; the condition "nobody else" fails')
        story = 'The same shop; this month a second shipper, P-7, also works evenings.'
    case('P12', variant, {'events.csv': events(rows), 'people.csv': csv_text(PEOPLE_COLS, people)}, exp, story)


for fn in (p3, p4, p5, p6, p8, p9, p10, p11, p12):
    for v in ('fires', 'quiet'):
        fn(v)
print('ok')
