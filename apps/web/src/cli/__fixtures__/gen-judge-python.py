# Synthetic judgment registry written exactly like the method's Python registry scripts (text mode on Windows -> CRLF).
# Run: python -X utf8 apps/web/src/cli/__fixtures__/gen-judge-python.py apps/web/src/cli/__fixtures__/judge-python.jsonl
import hashlib, json, os, sys
OUT = sys.argv[1]
sha = lambda s: hashlib.sha256(s.encode('utf-8')).hexdigest()
recs = [
    {'kind': 'forecast', 'case': 'S', 'id': 'S-П1', 'text_verbatim': 'Синтетика: доля «через бот» к 11.12 < 80%\nвторая строка\t"кавычки" \\', 'text_sha256': sha('x')},
    {'kind': 'binary_event', 'ref': 'S-П1', 'event': {'id': 'S-П1', 'p': 0.85, 'min_n': '8', 'dead_zone_before': None, 'tiny': 1e-05, 'one': 1.0}},
    {'kind': 'author_decisions', 'decisions': {'3а-1': 'синтетика', '2': 'г'}},
]
prev = '0' * 64
lines = []
for n, r in enumerate(recs, 1):
    r.update({'seq': n, 'registered_at': '2026-11-30T20:00:00+04:00', 'origin': 'синтетический пример', 'prev_hash': prev})
    r['hash'] = sha(json.dumps(r, ensure_ascii=False, sort_keys=True))
    prev = r['hash']
    lines.append(json.dumps(r, ensure_ascii=False, sort_keys=True))
with open(OUT, 'w', encoding='utf-8') as f:
    f.write('\n'.join(lines) + '\n')
print('head', prev)
print('sha256', hashlib.sha256(open(OUT, 'rb').read()).hexdigest())
