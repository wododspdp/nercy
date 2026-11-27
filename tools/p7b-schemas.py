# -*- coding: utf-8 -*-
"""Input schemas for the funnel/staff modules + the ops funnel / ops staff-dynamics envelope in output.schema.json.

Run: python tools/p7b-schemas.py  (from the root). Writes CRLF, atomically (temp + os.replace), without invisible characters.
A repeated run is idempotent: the tool and the envelope rule are not duplicated.
"""
import json, os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
C = os.path.join(ROOT, 'contract')


def write(path, obj):
    s = json.dumps(obj, ensure_ascii=False, indent=2).replace('\n', '\r\n') + '\r\n'
    for ch in tuple(chr(c) for c in (0x2028, 0x2029, 0x200B, 0xFEFF, 0x00A0, 0x202F)):
        assert ch not in s, (path, hex(ord(ch)))
    tmp = path + '.tmp'
    with open(tmp, 'w', encoding='utf-8', newline='') as f:
        f.write(s)
    os.replace(tmp, path)


nn = {'type': 'number', 'minimum': 0}
pos = {'type': 'number', 'exclusiveMinimum': 0}
prob = {'type': 'number', 'minimum': 0, 'maximum': 1}
ident = {'type': 'string', 'pattern': '^[A-Za-z][A-Za-z0-9_]{0,23}$'}
time = {'type': 'object', 'required': ['mean'], 'additionalProperties': False,
        'properties': {'mean': pos, 'cv': {**nn, 'description': 'разброс: 1 — экспонента (случайно), 0 — ровно, иначе гамма'}}}
marks = {'type': 'object', 'description': 'метки источника: JSON Pointer числа (или объекта — покрывает его числа) → {status, source?}; число без метки — допущение «условно»',
         'additionalProperties': {'type': 'object', 'required': ['status'], 'properties': {'status': {'type': 'string'}, 'source': {'type': 'string'}}}}

funnel = {
    '$schema': 'https://json-schema.org/draft/2020-12/schema',
    '$id': 'https://ops-architect.local/contract/funnel.schema.json',
    'title': 'Вход ops funnel (П7): B2B-воронка — этапы, конверсии, время, типы лидов, продавцы',
    'description': 'ФОРМА входа. Смысл (доли типов в сумме 1, длина конверсий типа = числу этапов, уникальность id, продавцы этапа ИЛИ общий пул) проверяет validateFunnel (apps/web/src/logic/b2b-funnel.ts) кодами E_FUNNEL_*. Время — в единицах timeUnit.',
    'type': 'object', 'required': ['kind', 'leads', 'stages'], 'additionalProperties': False,
    'properties': {
        'kind': {'const': 'ops-architect/funnel'},
        'timeUnit': {'type': 'string', 'description': 'подпись единицы времени (день, неделя) — в расчёт не идёт'},
        'leads': {'type': 'object', 'required': ['rate'], 'additionalProperties': False,
                  'properties': {'rate': {**pos, 'description': 'лидов в единицу времени'}, 'cv': {**pos, 'description': 'разброс промежутков прихода (1 — пуассоновский)'}}},
        'stages': {'type': 'array', 'minItems': 1, 'items': {
            'type': 'object', 'required': ['id', 'work', 'conversion'], 'additionalProperties': False,
            'properties': {
                'id': ident, 'label': {'type': 'string'},
                'work': {**time, 'description': 'работа продавца на этапе (время его рук)'},
                'delay': {**time, 'description': 'ожидание клиента после работы — продавца не занимает'},
                'conversion': {**prob, 'description': 'доля перешедших дальше; у последнего этапа — доля выигранных'},
                'sellers': {'anyOf': [{'type': 'integer', 'minimum': 1}, {'const': 'unlimited'}], 'description': 'продавцов на этапе; при общем пуле /sellers не задаётся'},
            }}},
        'sellers': {'type': 'object', 'required': ['count'], 'additionalProperties': False,
                    'properties': {'count': {'type': 'integer', 'minimum': 1}}, 'description': 'общий пул продавцов на всех этапах'},
        'classes': {'type': 'array', 'minItems': 1, 'items': {
            'type': 'object', 'required': ['id', 'share'], 'additionalProperties': False,
            'properties': {'id': ident, 'share': pos, 'conversion': {'type': 'array', 'items': prob, 'description': 'свои конверсии по этапам'},
                           'dealValue': {**nn, 'description': 'выручка выигранной сделки этого типа'}}},
            'description': 'типы лидов (качество) — классы движка'},
        'dealValue': {**nn, 'description': 'выручка выигранной сделки по умолчанию'},
        'marks': marks,
    },
}

staff = {
    '$schema': 'https://json-schema.org/draft/2020-12/schema',
    '$id': 'https://ops-architect.local/contract/staff-dynamics.schema.json',
    'title': 'Вход ops staff-dynamics (П7): люди в динамике — текучка, найм, разгон, отсутствие, переработки',
    'description': 'ФОРМА входа. Смысл (отпуск + больничный < 1, шаг не больше горизонта, не больше 10 000 ступеней) проверяет validateStaff (apps/web/src/logic/staff-dynamics.ts) кодами E_STAFF_*.',
    'type': 'object', 'required': ['kind', 'positions', 'attrition', 'hiring', 'rampUp'], 'additionalProperties': False,
    'properties': {
        'kind': {'const': 'ops-architect/staff-dynamics'},
        'timeUnit': {'type': 'string'},
        'positions': {'type': 'integer', 'minimum': 1, 'description': 'штатных должностей N'},
        'attrition': {'type': 'object', 'required': ['rate'], 'additionalProperties': False,
                      'properties': {'rate': {**nn, 'description': 'интенсивность ухода μ на человека в единицу времени'}}},
        'hiring': {'type': 'object', 'required': ['mean'], 'additionalProperties': False,
                   'properties': {'mean': {**nn, 'description': 'срок найма — задержка до замены'}, 'cv': nn}},
        'rampUp': {'type': 'object', 'required': ['time'], 'additionalProperties': False,
                   'properties': {'time': {**nn, 'description': 'за сколько новичок выходит на полную производительность'},
                                  'shape': {'enum': ['linear', 'step']}, 'start': {**prob, 'description': 'производительность в первый день'}}},
        'absence': {'type': 'object', 'additionalProperties': False,
                    'properties': {'vacation': {'type': 'number', 'minimum': 0, 'exclusiveMaximum': 1}, 'sick': {'type': 'number', 'minimum': 0, 'exclusiveMaximum': 1}}},
        'overtime': {**nn, 'description': 'доля часов сверх нормы (0.1 = +10%)'},
        'path': {'type': 'object', 'required': ['horizon', 'step'], 'additionalProperties': False,
                 'properties': {'horizon': pos, 'step': pos, 'runs': {'type': 'integer', 'minimum': 1, 'maximum': 10000}, 'rounding': {'enum': ['round', 'floor']}}},
        'marks': marks,
    },
}
write(os.path.join(C, 'funnel.schema.json'), funnel)
write(os.path.join(C, 'staff-dynamics.schema.json'), staff)

# ── output envelope ──
p = os.path.join(C, 'output.schema.json')
raw = open(p, encoding='utf-8', newline='').read()
d = json.loads(raw)
assert json.dumps(d, ensure_ascii=False, indent=2).replace('\n', '\r\n') + '\r\n' == raw, 'форматирование output.schema.json не воспроизводится'
tools = d['properties']['meta']['properties']['tool']['enum']
for t in ('ops funnel', 'ops staff-dynamics'):
    if t not in tools:
        tools.insert(tools.index('ops'), t)
N = {'$ref': '#/$defs/num'}
NN = {'anyOf': [{'$ref': '#/$defs/num'}, {'type': 'null'}]}
MS = {'type': 'object', 'required': ['mean', 'sd'], 'properties': {'mean': N, 'sd': N}}
MSN = {'anyOf': [MS, {'type': 'null'}]}
assum = {'type': 'array', 'items': {'type': 'object', 'required': ['path', 'status'], 'properties': {'path': {'type': 'string'}, 'status': {'const': 'условно'}}}}
marks_out = {'type': ['object', 'null']}
d['$defs']['funnel'] = {
    'type': 'object', 'required': ['formula', 'sim', 'agreement', 'marks', 'assumptions'],
    'properties': {
        'formula': {'type': 'object',
                    'required': ['stages', 'classes', 'wonRate', 'winProb', 'revenueRate', 'poolRho', 'maxRho', 'cycleNoQueue', 'cycle', 'leadTimeNoQueue', 'leadTime', 'wipNoQueue', 'wip', 'wqWhyNot'],
                    'properties': {
                        'stages': {'type': 'array', 'items': {'type': 'object', 'required': ['id', 'reach', 'arrivalRate', 'load', 'sellers', 'rho', 'wq', 'time'],
                                                              'properties': {'id': {'type': 'string'}, 'reach': N, 'arrivalRate': N, 'load': N,
                                                                             'sellers': {'anyOf': [{'type': 'integer'}, {'enum': ['unlimited', 'pool']}]}, 'rho': NN, 'wq': NN, 'time': N}}},
                        'classes': {'type': 'array', 'items': {'type': 'object', 'required': ['id', 'share', 'winProb', 'wonRate', 'revenueRate']}},
                        'wonRate': N, 'winProb': N, 'revenueRate': N, 'poolRho': NN, 'maxRho': N, 'cycleNoQueue': N, 'cycle': NN,
                        'leadTimeNoQueue': N, 'leadTime': NN, 'wipNoQueue': N, 'wip': NN, 'wqWhyNot': {'type': ['string', 'null']},
                    }},
        'sim': {'anyOf': [{'type': 'null'}, {'type': 'object', 'required': ['run', 'wonRate', 'winShare', 'revenueRate', 'cycle', 'leadTime', 'wip', 'littleGap', 'classes', 'stages', 'poolRho'],
                                             'properties': {'wonRate': MS, 'winShare': MS, 'revenueRate': MS, 'cycle': MS, 'leadTime': MS, 'wip': MS, 'littleGap': N, 'poolRho': MSN,
                                                            'stages': {'type': 'array', 'items': {'type': 'object', 'required': ['id', 'arrivalRate', 'rho', 'wq', 'wqP95', 'queue'],
                                                                                                  'properties': {'arrivalRate': MS, 'rho': MSN, 'wq': MSN, 'wqP95': MSN, 'queue': MSN}}}}}]},
        'agreement': {'anyOf': [{'type': 'null'}, {'type': 'object', 'required': ['wonRateGap', 'wonRateZ', 'cycleGap', 'littleGap'],
                                                   'properties': {'wonRateGap': N, 'wonRateZ': N, 'cycleGap': NN, 'littleGap': N}}]},
        'marks': marks_out, 'assumptions': assum,
    },
}
d['$defs']['staffDynamics'] = {
    'type': 'object', 'required': ['stationary', 'path', 'marks', 'assumptions'],
    'properties': {
        'stationary': {'type': 'object', 'required': ['positions', 'vacancyShare', 'vacancies', 'employed', 'hiresPerTime', 'rampLossPerHire', 'rampEfficiency', 'absenceShare', 'overtime', 'effective', 'waterfall'],
                       'properties': {'effective': N, 'vacancies': N, 'employed': N,
                                      'waterfall': {'type': 'object', 'required': ['nominal', 'vacancies', 'ramp', 'absence', 'overtime', 'effective']}}},
        'path': {'anyOf': [{'type': 'null'}, {'type': 'object', 'required': ['horizon', 'step', 'runs', 'seed', 'series', 'staffing', 'serversMax', 'meanEffective'],
                                              'properties': {'series': {'type': 'array', 'items': {'type': 'object', 'required': ['from', 'to', 'employed', 'effective']}},
                                                             'staffing': {'type': 'object', 'required': ['steps'], 'properties': {'steps': {'type': 'array', 'items': {
                                                                 'type': 'object', 'required': ['until', 'servers'], 'properties': {'until': {'type': 'number'}, 'servers': {'type': 'integer', 'minimum': 0}}}}}},
                                                             'serversMax': {'type': 'integer', 'minimum': 0}}}]},
        'marks': marks_out, 'assumptions': assum,
    },
}
have = {json.dumps(x.get('if'), sort_keys=True) for x in d['allOf']}
for tool, ref in (('ops funnel', 'funnel'), ('ops staff-dynamics', 'staffDynamics')):
    rule = {'if': {'required': ['result'], 'properties': {'meta': {'properties': {'tool': {'const': tool}}, 'type': 'object'}}, 'type': 'object'},
            'then': {'properties': {'result': {'$ref': f'#/$defs/{ref}'}}, 'type': 'object'}}
    if json.dumps(rule['if'], sort_keys=True) not in have:
        d['allOf'].append(rule)
write(p, d)
print('ok')
