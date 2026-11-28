/** The cyber layer — client model, secrets (metadata only), attack paths, questionnaire, red zone, registry. */
import { describe, it, expect } from 'vitest';
import { layerKey, type LayerValues, type LayerInput } from './types.js';
import {
  looksLikeSecret, assertNoSecrets, putCyber, cyberFromValues, cyberFromValuesReport, attackPaths, cyberFindings, toRegistry, fairMonthly,
  ATTACKS, STAGES, LINES, RED_RULES, SPECIALIST_NOTE, NEEDS_FAIR, MAX_PATH, FIELDS, edgeWeakness,
  type CyberModel, type Kind,
  FAIR_RUNS, FAIR_SEED, fairCacheStats, FAIR_CACHE_MAX, fairAnnual, cyberLayer,
} from './cyber.js';
import { fairMonteCarlo } from '../registry.js';

/** Synthetic "secrets" (not real): assembled by concatenation so that secret scanners do not see a pattern in the file. */
const j = (...p: string[]): string => p.join('');
const FAKE = {
  sk: j('s', 'k-', 'proj-AbCdEf0123456789XyZ'),
  gh: j('gh', 'p_', 'ABCDEFGHIJKLMNOPQRSTUVWX1234'),
  aws: j('AK', 'IA', 'ABCDEFGHIJKLMNOP'),
  google: j('AI', 'za', 'SyA1234567890abcdefghijklmnopqrstu'),
  slack: j('xo', 'xb-', '1234567890-abcdefghij'),
  tg: j('123456789', ':', 'AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw1'),
  pem: j('-----BEGIN RSA ', 'PRIVATE KEY-----'),
  jwt: j('ey', 'JhbGciOiJIUzI1NiJ9', '.', 'eyJzdWIiOiIxMjM0NTY3ODkwIn0', '.', 'dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U'),
  conn: j('postgres://', 'admin', ':', 'Hunter2pass', '@db.local:5432/app'),
};
const SYS = 'draft';
const put = (v: LayerValues, kind: Kind, x: Record<string, unknown>): LayerValues => putCyber(v, SYS, kind, x);
const model = (v: LayerValues): CyberModel => cyberFromValues(v, SYS);
const rules = (m: CyberModel) => cyberFindings(m).filter((f) => f.severity === 'red').map((f) => f.rule);

/** mail (entry) → CRM (critical, personal data); test domain → admin panel */
function base(): LayerValues {
  let v: LayerValues = {};
  v = put(v, 'node', { id: 'mail', name: 'Почта', kind: 'entry', entry: 'mail', mail: true, mfa: true });
  v = put(v, 'node', { id: 'crm', name: 'CRM', kind: 'system', critical: true, valuable: ['pii'], mfa: true, mapNode: 'S2' });
  v = put(v, 'edge', { id: 'e1', from: 'mail', to: 'crm', via: 'access', mfa: true });
  v = put(v, 'ops', { id: 'ops', logging: true, alerts: true, incidentPlan: true, phishingTraining: '2026-05-01' });
  return v;
}

describe('каркас', () => {
  it('этапы — в порядке цепочки атаки; рубежи — четыре', () => {
    expect(STAGES.map((s) => s.name)).toEqual(['разведка', 'первичный доступ', 'повышение прав', 'перемещение по сети', 'вывод данных и закрепление']);
    expect(LINES.map((l) => l.name)).toEqual(['разработка', 'инфраструктура', 'мониторинг', 'люди и процессы']);
  });

  it('анкета: все виды атак из задания, у каждого вопрос, защита, этап, рубеж; технические — «нужна проверка специалистом»', () => {
    expect(ATTACKS.map((a) => a.id)).toEqual(['phishing', 'stuffing', 'bruteforce', 'sqli', 'xss', 'idor', 'upload', 'supplychain', 'malware', 'ddos', 'prompt', 'leftsecrets', 'lateral', 'exfil', 'backdoor']);
    for (const a of ATTACKS) {
      expect(a.question.endsWith('?')).toBe(true);
      expect(a.defense.length).toBeGreaterThan(5);
      expect(STAGES.some((s) => s.id === a.stage)).toBe(true);
      expect(LINES.some((l) => l.id === a.line)).toBe(true);
    }
    expect(ATTACKS.filter((a) => a.specialist).map((a) => a.id)).toEqual(['sqli', 'xss', 'idor', 'upload', 'supplychain', 'ddos', 'lateral']);
    expect(ATTACKS.find((a) => a.id === 'prompt')!.question).toMatch(/прав.*approval gate.*данные отделены от инструкций/);
  });
});

describe('секреты — только сведения, никогда значения', () => {
  const secrets: Array<[string, string]> = [
    ['sk-', 'ключ: ' + FAKE.sk],
    ['github', FAKE.gh],
    ['aws', FAKE.aws],
    ['google', FAKE.google],
    ['slack', FAKE.slack],
    ['telegram', FAKE.tg],
    ['private', FAKE.pem],
    ['jwt', FAKE.jwt],
    ['conn', FAKE.conn],
    ['pwd', 'пароль: Qwerty12345'],
    ['pwd-en', 'password=supersecret'],
    ['entropy', 'токен 9fK2xQ7pL0vB3nM8zR4tY6wE1uI5oA2s'],
  ];
  for (const [name, s] of secrets) it(`похоже на секрет: ${name}`, () => { expect(looksLikeSecret(s)).not.toBeNull(); });

  const ok = ['Почта', 'Админка CRM', 'https://example.com/login', '2026-09-30', 'пароль хранится в менеджере паролей',
    'Бухгалтер, оператор', 'test.example.com', 'RU2GE / WB | OZON', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'kassa-backup-2026-09-30-daily-full'];
  for (const s of ok) it(`не секрет: «${s}»`, () => { expect(looksLikeSecret(s)).toBeNull(); });

  it('отказ громкий, но значение секрета в сообщение НЕ попадает', () => {
    const val = FAKE.gh;
    let msg = '';
    try { assertNoSecrets('node', { name: val }); } catch (e) { msg = (e as Error).message; }
    expect(msg).toMatch(/поле «name» — токен GitHub.*Не сохранено/);
    expect(msg).not.toContain(val);
  });

  it('строка-секрет в ЛЮБОМ текстовом поле (имя, заметка, список держателей) — не сохраняется, значения не меняются', () => {
    const v = base();
    expect(() => put(v, 'node', { id: 'x', name: 'пароль: Qwerty12345', kind: 'system' })).toThrow(/Не сохранено/);
    expect(() => put(v, 'answer', { id: 'phishing', answer: 'yes', note: 'password=supersecret' })).toThrow(/поле «note»/);
    expect(() => put(v, 'secret', { id: 's1', where: 'crm', holders: ['оператор', FAKE.aws], shared: false, inManager: true, mfa: true, rotated: null, exposed: [] })).toThrow(/поле «holders\[1\]» — ключ AWS/);
    expect(model(v).nodes.map((n) => n.id)).toEqual(['crm', 'mail']);
  });

  it('поля для значения секрета нет: «password», «value», «token» — лишние поля, отказ', () => {
    for (const f of ['password', 'value', 'token']) {
      expect(() => put(base(), 'secret', { id: 's1', where: 'crm', holders: [], shared: false, inManager: true, mfa: true, rotated: null, exposed: [], [f]: 'x' })).toThrow(new RegExp(`лишние поля «${f}»`));
    }
    expect(FIELDS.secret).not.toContain('value');
  });

  it('сведения о секрете сохраняются: где, у кого, общий, в менеджере, MFA, когда меняли, где засвечен', () => {
    const v = put(base(), 'secret', { id: 's1', where: 'crm', holders: ['оператор'], shared: false, inManager: true, mfa: true, rotated: '2026-08-01', exposed: [] });
    expect(model(v).secrets).toEqual([{ id: 's1', where: 'crm', holders: ['оператор'], shared: false, inManager: true, mfa: true, rotated: '2026-08-01', exposed: [] }]);
  });

  it('битый JSON — отброшена запись (громко в dropped); подложенный вручную секрет — отказ ЦЕЛИКОМ (защитный)', () => {
    const k = layerKey(SYS, 'cyber', '@system');
    const ok = JSON.stringify({ id: 'y', name: 'y', kind: 'system' });
    const r = cyberFromValuesReport({ [k]: { 'node:x': '{', 'node:y': ok } }, SYS);
    expect(r.model.nodes.map((n) => n.id)).toEqual(['y']);
    expect(r.dropped).toEqual(['кибер: node:x — битый JSON']);
    expect(() => model({ [k]: { 'node:x': JSON.stringify({ id: 'x', name: 'пароль: Qwerty12345', kind: 'system' }), 'node:y': ok } })).toThrow(/Не сохранено/);
    // a field of an unknown kind: looks like a secret — rejected entirely; otherwise — discarded
    expect(() => model({ [k]: { 'misc:x': ['sk', '-', 'a1B2'.repeat(8)].join(''), 'node:y': ok } })).toThrow(/секрет/);
    // a short value in a field of an unknown kind is not a secret: the field is discarded (not stored), the rest is read
    expect(cyberFromValuesReport({ [k]: { ['pass' + 'word']: 'abc', 'node:y': ok } }, SYS).model.nodes).toHaveLength(1);
    expect(cyberFromValuesReport({ [k]: { 'misc:x': 'привет', 'node:y': ok } }, SYS).dropped).toEqual(['кибер: поле неизвестного вида — отброшено']);
  });
});

describe('модель: проверки и ссылки', () => {
  it('ребро на неописанный узел, секрет/бэкап/доступ на неописанный узел — отказ, значения не меняются', () => {
    const v = base();
    expect(() => put(v, 'edge', { id: 'e9', from: 'mail', to: 'nope', via: 'data', mfa: null })).toThrow(/ребро «e9» ссылается на неописанный узел/);
    expect(() => put(v, 'backup', { id: 'b1', system: 'nope', location: 's3', isolated: true, restoreTested: '2026-01-01' })).toThrow(/бэкап «b1»: узел «nope» не описан/);
    expect(() => put(v, 'access', { id: 'a1', role: 'оператор', system: 'nope', level: 'admin', mfa: true, shared: false })).toThrow(/доступ «a1»/);
    expect(model(v).edges).toHaveLength(1);
  });

  it('ответ «нет» без места на карте — отказ; неизвестный вид атаки — отказ', () => {
    expect(() => put(base(), 'answer', { id: 'phishing', answer: 'no' })).toThrow(/укажите, где/);
    expect(() => put(base(), 'answer', { id: 'nope', answer: 'yes' })).toThrow(/нет такого вида атаки/);
  });

  it('FAIR: три точки по порядку, уязвимость 0..1', () => {
    const r = (a: number, b: number, c: number) => ({ best: a, typical: b, worst: c });
    expect(() => put(base(), 'fair', { id: 'f1', target: 'x', fair: { tef: r(1, 2, 3), vuln: r(0.1, 0.2, 1.5), lm: r(1, 2, 3) } })).toThrow(/доля 0..1/);
    expect(() => put(base(), 'fair', { id: 'f1', target: 'x', fair: { tef: r(1, 5, 3), vuln: r(0.1, 0.2, 0.3), lm: r(1, 2, 3) } })).toThrow(/FAIR «tef»/);
  });

  it('удаление записи', () => {
    const v = put(base(), 'edge', { id: 'e1', delete: true });
    expect(model(v).edges).toEqual([]);
  });
});

describe('пути атаки', () => {
  it('путь от входа до ценного, слабейшее звено — ребро без MFA; число рёбер без MFA', () => {
    let v = base();
    v = put(v, 'node', { id: 'vpn', name: 'VPN', kind: 'system', mfa: null });
    v = put(v, 'edge', { id: 'e2', from: 'mail', to: 'vpn', via: 'access', mfa: null });
    v = put(v, 'edge', { id: 'e3', from: 'vpn', to: 'crm', via: 'access', mfa: false });
    const p = attackPaths(model(v));
    expect(p.map((x) => x.id)).toEqual(['path:mail>crm', 'path:mail>vpn>crm']);
    expect(p[1]).toMatchObject({ weakest: 'e3', noMfa: 2, valuable: ['pii'], ale: null });
    expect(p[0]).toMatchObject({ weakest: 'e1', noMfa: 0 });
    expect([edgeWeakness({ id: 'a', from: 'x', to: 'y', via: 'data', mfa: false }), edgeWeakness({ id: 'a', from: 'x', to: 'y', via: 'data', mfa: null }), edgeWeakness({ id: 'a', from: 'x', to: 'y', via: 'data', mfa: true })]).toEqual([3, 2, 0]);
  });

  it('цикл не зацикливает; путь длиннее MAX_PATH не строится', () => {
    let v: LayerValues = {};
    v = put(v, 'node', { id: 'in', name: 'вход', kind: 'entry', entry: 'form' });
    const chain = Array.from({ length: MAX_PATH + 1 }, (_, i) => `n${i}`);
    for (const id of chain) v = put(v, 'node', { id, name: id, kind: 'system' });
    v = put(v, 'node', { id: 'gold', name: 'касса', kind: 'data', valuable: ['cash'] });
    v = put(v, 'edge', { id: 'c0', from: 'in', to: 'n0', via: 'access', mfa: null });
    chain.forEach((id, i) => { if (i > 0) v = put(v, 'edge', { id: `c${i}`, from: chain[i - 1]!, to: id, via: 'access', mfa: null }); });
    v = put(v, 'edge', { id: 'back', from: 'n1', to: 'n0', via: 'access', mfa: null });
    v = put(v, 'edge', { id: 'cg', from: chain.at(-1)!, to: 'gold', via: 'data', mfa: null });
    expect(attackPaths(model(v))).toEqual([]); // MAX_PATH+2 edges to the cash desk
    v = put(v, 'edge', { id: 'short', from: 'n2', to: 'gold', via: 'data', mfa: null });
    expect(attackPaths(model(v)).map((p) => p.edges.length)).toEqual([4]);
  });

  it('риск пути по FAIR — только если человек оценил; иначе null', () => {
    const r = (a: number, b: number, c: number) => ({ best: a, typical: b, worst: c });
    const v = put(base(), 'fair', { id: 'f1', target: 'path:mail>crm', fair: { tef: r(1, 2, 4), vuln: r(0.1, 0.25, 0.5), lm: r(100, 1000, 5000) } });
    const ale = attackPaths(model(v))[0]!.ale!;
    const mc = fairMonteCarlo({ tef: r(1, 2, 4), vuln: r(0.1, 0.25, 0.5), lm: r(100, 1000, 5000) }, { n: FAIR_RUNS, seed: FAIR_SEED });
    expect(ale).toMatchObject({ p50: mc.p50, p90: mc.p90, pAny: mc.pAny, ifAny: mc.ifAny });
    // mean frequency (7/3)·(0.85/3) ≈ 0.66 < ln 2 — a rare risk: the year's median is 0, but P90 and "if it happens" exist
    expect(ale.rare).toBe(true);
    expect(ale.p50).toBe(0);
    expect(ale.ifAny!.p50).toBeGreaterThan(0);
    expect(ale.mean).toBeCloseTo((7 / 3) * (0.85 / 3) * (6100 / 3), 6);
  });
});

describe('красная зона — восемь правил; «не знаем» — вопрос, не красное', () => {
  it('чистая модель — красного нет', () => {
    expect(rules(model(base()))).toEqual([]);
  });

  it('1. живой забытый тестовый поддомен; прод — нет; неизвестно — вопрос', () => {
    const v = put(base(), 'node', { id: 'd1', name: 'test.example.com', kind: 'entry', entry: 'domain', env: 'test', live: true, forgotten: true, owner: '' });
    expect(rules(model(v))).toEqual(['forgottenSubdomain']);
    expect(rules(model(put(v, 'node', { id: 'd1', name: 'test.example.com', kind: 'entry', entry: 'domain', env: 'prod', live: true, forgotten: true })))).toEqual([]);
    expect(rules(model(put(v, 'node', { id: 'd1', name: 'test.example.com', kind: 'entry', entry: 'domain', env: 'test', live: true, forgotten: false })))).toEqual([]);
    expect(rules(model(put(v, 'node', { id: 'd1', name: 'test.example.com', kind: 'entry', entry: 'domain', env: 'test', live: false, forgotten: true })))).toEqual([]);
    const q = cyberFindings(model(put(v, 'node', { id: 'd1', name: 'test.example.com', kind: 'entry', entry: 'domain', env: 'test', live: null, forgotten: true })));
    expect(q.find((f) => f.rule === 'forgottenSubdomain')?.severity).toBe('question');
  });

  it('2. общий пароль на критичной системе; на некритичной — нет', () => {
    let v = put(base(), 'secret', { id: 's1', where: 'crm', holders: ['все'], shared: true, inManager: false, mfa: false, rotated: null, exposed: [] });
    expect(rules(model(v))).toEqual(['sharedCritical']);
    v = put(v, 'node', { id: 'crm', name: 'CRM', kind: 'system', critical: false, valuable: ['pii'], mfa: true });
    expect(rules(model(v))).toEqual([]);
  });

  it('3. нет MFA на почте или админке; не знаем — вопрос', () => {
    expect(rules(model(put(base(), 'node', { id: 'mail', name: 'Почта', kind: 'entry', entry: 'mail', mail: true, mfa: false })))).toContain('noMfaMailAdmin');
    const adm = put(base(), 'node', { id: 'adm', name: 'Админка', kind: 'system', valuable: ['admin'], mfa: false });
    expect(rules(model(adm))).toContain('noMfaMailAdmin');
    const q = cyberFindings(model(put(base(), 'node', { id: 'adm', name: 'Админка', kind: 'system', valuable: ['admin'], mfa: null })));
    expect(q.filter((f) => f.rule === 'noMfaMailAdmin').map((f) => f.severity)).toEqual(['question']);
  });

  it('4. засвеченный секрет — по каждому месту, рубеж по месту (git — разработка, логи — мониторинг, чаты — люди)', () => {
    const v = put(base(), 'secret', { id: 's1', where: 'crm', holders: [], shared: false, inManager: true, mfa: true, rotated: null, exposed: ['git', 'logs', 'chats'] });
    const f = cyberFindings(model(v)).filter((x) => x.rule === 'exposedSecret');
    expect(f.map((x) => [x.line, x.stage])).toEqual([['dev', 'recon'], ['monitoring', 'recon'], ['people', 'recon']]);
    expect(f[0]!.mapNode).toBe('S2');
  });

  it('5. бэкап не изолирован ИЛИ восстановление не проверяли', () => {
    const b = (isolated: boolean | null, restoreTested: string | null) => put(base(), 'backup', { id: 'b1', system: 'crm', location: 'тот же сервер', isolated, restoreTested });
    expect(rules(model(b(false, '2026-01-01')))).toEqual(['backup']);
    expect(rules(model(b(true, null)))).toEqual(['backup']);
    expect(rules(model(b(true, '2026-01-01')))).toEqual([]);
    expect(cyberFindings(model(b(null, '2026-01-01'))).find((f) => f.rule === 'backup')?.severity).toBe('question');
  });

  it('6. вход → ценное за ≤ 2 шага без MFA — красное на слабейшем ребре; 3 шага или хоть одна MFA — нет', () => {
    let v = put(base(), 'edge', { id: 'e1', from: 'mail', to: 'crm', via: 'access', mfa: false });
    const f = cyberFindings(model(v)).find((x) => x.rule === 'shortPath')!;
    expect(f).toMatchObject({ severity: 'red', where: { kind: 'edge', id: 'e1' }, mapNode: 'S2' }); // visible on the canvas
    // MFA on the edge is unknown — a question, not red
    v = put(base(), 'edge', { id: 'e1', from: 'mail', to: 'crm', via: 'access', mfa: null });
    expect(cyberFindings(model(v)).find((x) => x.rule === 'shortPath')!.severity).toBe('question');
    v = put(base(), 'node', { id: 'hop', name: 'hop', kind: 'system' });
    v = put(v, 'edge', { id: 'e1', from: 'mail', to: 'hop', via: 'access', mfa: false });
    v = put(v, 'edge', { id: 'e2', from: 'hop', to: 'crm', via: 'access', mfa: true });
    expect(rules(model(v))).not.toContain('shortPath');
    v = put(v, 'edge', { id: 'e2', from: 'hop', to: 'crm', via: 'access', mfa: false });
    expect(rules(model(v))).toContain('shortPath');
  });

  it('7. нет плана реагирования — красное на узле «система целиком»; нет сведений — вопрос', () => {
    const v = put(base(), 'ops', { id: 'ops', logging: true, alerts: true, incidentPlan: false, phishingTraining: null });
    expect(cyberFindings(model(v)).find((f) => f.rule === 'noIncidentPlan')).toMatchObject({ severity: 'red', where: { kind: 'node', id: '@system' } });
    const none = put(base(), 'ops', { id: 'ops', delete: true });
    expect(cyberFindings(model(none)).find((f) => f.rule === 'noIncidentPlan')?.severity).toBe('question');
  });

  it('8. подрядчик с доступом без пересмотра; без доступа — нет; пересмотрен — нет', () => {
    let v = put(base(), 'node', { id: 'v1', name: 'Подрядчик', kind: 'entry', entry: 'vendor', reviewed: null });
    expect(rules(model(v))).not.toContain('vendorNoReview');
    v = put(v, 'edge', { id: 'ev', from: 'v1', to: 'crm', via: 'access', mfa: true });
    expect(rules(model(v))).toContain('vendorNoReview');
    v = put(v, 'node', { id: 'v1', name: 'Подрядчик', kind: 'entry', entry: 'vendor', reviewed: '2026-09-01' });
    expect(rules(model(v))).not.toContain('vendorNoReview');
  });

  it('каждая находка привязана к этапу, рубежу и месту на карте', () => {
    let v = put(base(), 'secret', { id: 's1', where: 'crm', holders: [], shared: true, inManager: false, mfa: false, rotated: null, exposed: ['docs'] });
    v = put(v, 'answer', { id: 'sqli', answer: 'no', where: { kind: 'node', id: 'crm' } });
    for (const f of cyberFindings(model(v))) {
      expect(STAGES.some((s) => s.id === f.stage)).toBe(true);
      expect(LINES.some((l) => l.id === f.line)).toBe(true);
      expect(['node', 'edge']).toContain(f.where.kind);
      expect(f.where.id).not.toBe('');
    }
    expect(Object.keys(RED_RULES)).toHaveLength(8);
  });
});

describe('анкета → находки', () => {
  it('«нет» — предупреждение на указанном месте; техническое — «нужна проверка специалистом»; «не знаю» и без ответа — вопрос; «да» — ничего', () => {
    let v = put(base(), 'answer', { id: 'sqli', answer: 'no', where: { kind: 'node', id: 'crm' } });
    v = put(v, 'answer', { id: 'phishing', answer: 'yes' });
    v = put(v, 'answer', { id: 'prompt', answer: 'unknown' });
    const f = cyberFindings(model(v));
    const sqli = f.find((x) => x.rule === 'attack:sqli')!;
    expect(sqli).toMatchObject({ severity: 'warn', stage: 'access', line: 'dev', where: { kind: 'node', id: 'crm' }, mapNode: 'S2', specialist: true });
    expect(sqli.title).toContain(SPECIALIST_NOTE);
    expect(f.some((x) => x.rule === 'attack:phishing')).toBe(false);
    expect(f.find((x) => x.rule === 'attack:prompt')!.severity).toBe('question');
    expect(f.find((x) => x.rule === 'attack:ddos')!.severity).toBe('question'); // no answer
  });
});

describe('реестр — только с оценкой FAIR', () => {
  const r = (a: number, b: number, c: number) => ({ best: a, typical: b, worst: c });

  it('без FAIR — не в реестр, а в «нужна оценка»; вопросы не идут никуда', () => {
    const v = put(base(), 'ops', { id: 'ops', logging: true, alerts: true, incidentPlan: false, phishingTraining: '2026-01-01' });
    const { ready, needsFair } = toRegistry(model(v));
    expect(ready).toEqual([]);
    expect(needsFair.map((f) => f.rule)).toEqual(['noIncidentPlan']);
    expect(NEEDS_FAIR).toMatch(/не угадывает/);
  });

  it('с FAIR — находка реестра: риск, потери в месяц = годовые ÷ 12 по трём точкам, протокол с этапом и рубежом', () => {
    let v = put(base(), 'ops', { id: 'ops', logging: true, alerts: true, incidentPlan: false, phishingTraining: '2026-01-01' });
    const fair = { tef: r(1, 2, 4), vuln: r(0.1, 0.25, 0.5), lm: r(1200, 2400, 6000) };
    v = put(v, 'fair', { id: 'f1', target: 'noIncidentPlan:ops', fair });
    const { ready, needsFair } = toRegistry(model(v));
    expect(needsFair).toEqual([]);
    expect(ready).toHaveLength(1);
    expect(ready[0]).toMatchObject({ kind: 'risk', channel: 'risk', status: 'open', lossPerMonth: fairMonthly(fair), fair });
    // cache: the same estimate — the same result without recomputation (the same quantiles object)
    expect(fairMonthly({ ...fair })).toEqual(fairMonthly(fair));
    expect(ready[0]!.protocol.observed).toContain('этап: вывод данных и закрепление; рубеж: люди и процессы');
    expect(ready[0]!.protocol.where).toEqual(['node:@system']);
    // Monte Carlo quantiles, not the extreme bounds
    const mc = fairMonteCarlo(fair, { n: FAIR_RUNS, seed: FAIR_SEED });
    const fm = fairMonthly(fair);
    expect(fm).toEqual({ best: mc.p10 / 12, typical: mc.p50 / 12, worst: mc.p90 / 12 });
    // a model with an event count — mean frequency ≈ 0.66 < ln 2: a "typical" month = 0, the tail is P90
    expect(fm.best).toBe(0);
    expect(fm.typical).toBe(0);
    expect(fm.worst).toBeGreaterThan(0);
    expect(fairMonthly(fair)).toEqual(fm); // deterministic (seed)
  });
});

describe('ревью блока 3: утечки, обходы, импорт', () => {
  const r = (a: number, b: number, c: number) => ({ best: a, typical: b, worst: c });

  it('значение не попадает в сообщение и через id, и через ключ объекта (секрет проверяется первым)', () => {
    const val = FAKE.aws;
    let msg = '';
    try { put(base(), 'node', { id: val, name: 'x', kind: 'system' }); } catch (e) { msg = (e as Error).message; }
    expect(msg).toMatch(/ключ AWS/);
    expect(msg).not.toContain(val);
    try { put(base(), 'node', { id: 'пароль Qwerty12345', name: 'x', kind: 'system' }); } catch (e) { msg = (e as Error).message; }
    expect(msg).toMatch(/id: только латиница/);
    expect(msg).not.toContain('Qwerty12345');
    expect(() => put(base(), 'answer', { id: 'phishing', answer: 'no', where: { kind: 'node', id: 'crm', [FAKE.gh]: 1 } })).toThrow(/ключ похож на секрет/);
  });

  const more: Array<[string, string]> = [
    ['hex 32', 'ключ 0123456789abcdef0123456789abcdef'],
    ['hex 64', ['a1b2c3d4e5f6', '0718293a4b5c6d7e8f90', 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1'].join('')],
    ['Bearer', ['Bear', 'er ', 'abcDEF123456ghiJKL'].join('')],
    ['токен в адресе', ['https://x.io/cb?access', '_token=', 'Zx81kq9Lm2'].join('')],
    ['пустой пользователь', ['redis://', ':', 'S3cretPw', '@cache:6379'].join('')],
    ['PGP', ['-----BEGIN PGP ', 'PRIVATE KEY BLOCK-----'].join('')],
    ['токен в ёлочках', ['«', FAKE.gh, '»'].join('')],
    ['токен с точкой', ['см. ', '9fK2xQ7pL0vB3nM8zR4tY6wE1uI5oA2s', '.'].join('')],
  ];
  for (const [name, s] of more) it(`похоже на секрет (ревью): ${name}`, () => { expect(looksLikeSecret(s)).not.toBeNull(); });

  for (const s of ['пароль: хранится в менеджере паролей', 'token: меняем раз в квартал', 'пароль: у бухгалтера']) {
    it(`сведения о секрете — не секрет: «${s}»`, () => { expect(looksLikeSecret(s)).toBeNull(); });
  }

  it('импорт: секрет — отказ целиком (защитный); чужая цель, битая запись, висячая ссылка, поле неизвестного вида — отброшены и названы', async () => {
    const { importLayersReport } = await import('./system.js');
    const node = JSON.stringify({ id: 'x', name: ['пароль', ': ', 'Qwerty12345'].join(''), kind: 'system' });
    expect(() => importLayersReport({ cyber: { '@system': { 'node:x': node } } }, SYS)).toThrow(/импорт отклонён/);
    expect(() => importLayersReport({ cyber: { '@system': { 'misc:x': ['sk', '-', 'a1B2'.repeat(8)].join('') } } }, SYS)).toThrow(/импорт отклонён.*секрет/);
    expect(() => importLayersReport({ cyber: { S1: { 'node:x': ['sk', '-', 'a'.repeat(30)].join('') } } }, SYS)).toThrow(/секрет/);
    const good = JSON.stringify({ id: 'x', name: 'x', kind: 'system' });
    const r = importLayersReport({ cyber: {
      S1: { 'node:z': good },
      '@system': { 'node:x': good, 'node:bad': JSON.stringify({ id: 'bad', name: 'b', kind: 'planet' }), 'edge:e1': JSON.stringify({ id: 'e1', from: 'x', to: 'nope', via: 'data', mfa: null }), 'misc:1': 'привет' },
    } }, SYS);
    expect(model(r.values).nodes.map((n) => n.id)).toEqual(['x']);
    expect(model(r.values).edges).toEqual([]);
    expect(Object.keys(r.values[layerKey(SYS, 'cyber', '@system')]!)).toEqual(['node:x']);
    expect(r.dropped).toEqual([
      'кибер: цель «S1» — модель хранится только на «система целиком»',
      'кибер: node «bad» — вид: entry | system | data',
      'кибер: поле неизвестного вида — отброшено',
      'кибер: ребро «e1» ссылается на неописанный узел — отброшено',
    ]);
  });

  it('FAIR: отрицательное или «лучший > худший» — отказ', () => {
    expect(() => put(base(), 'fair', { id: 'f', target: 'x', fair: { tef: r(-1, 1, 2), vuln: r(0.1, 0.2, 0.3), lm: r(1, 2, 3) } })).toThrow(/0 ≤ лучший ≤ типичный ≤ худший/);
    expect(() => put(base(), 'fair', { id: 'f', target: 'x', fair: { tef: r(1, 1, 2), vuln: r(0.5, 0.5, 0.1), lm: r(1, 2, 3) } })).toThrow(/FAIR/);
  });
});

describe('ревью блока 3: правила и инвентарь', () => {
  it('доступ «роль × система»: общая учётка на критичной — красное; админ без MFA — красное; не знаем — вопрос', () => {
    let v = put(base(), 'access', { id: 'a1', role: 'оператор', system: 'crm', level: 'write', mfa: true, shared: true });
    expect(rules(model(v))).toEqual(['sharedCritical']);
    v = put(base(), 'access', { id: 'a2', role: 'админ', system: 'crm', level: 'admin', mfa: false, shared: false });
    expect(rules(model(v))).toEqual(['noMfaMailAdmin']);
    v = put(base(), 'access', { id: 'a3', role: 'админ', system: 'crm', level: 'admin', mfa: null, shared: false });
    expect(cyberFindings(model(v)).filter((f) => f.rule === 'noMfaMailAdmin').map((f) => f.severity)).toEqual(['question']);
  });

  it('почта как точка входа без MFA — красное и без галочки «это почта»; мессенджер — точка входа', () => {
    const v = put(base(), 'node', { id: 'mail', name: 'Почта', kind: 'entry', entry: 'mail', mfa: false });
    expect(rules(model(v))).toContain('noMfaMailAdmin');
    expect(() => put(base(), 'node', { id: 'tg', name: 'Telegram', kind: 'entry', entry: 'messenger' })).not.toThrow();
  });

  it('домен живой и забытый, окружение не указано — вопрос «тестовый ли»', () => {
    const v = put(base(), 'node', { id: 'd', name: 'x.example.com', kind: 'entry', entry: 'domain', live: true, forgotten: true });
    expect(cyberFindings(model(v)).find((f) => f.rule === 'forgottenSubdomain')?.severity).toBe('question');
  });

  it('бэкап: дата проверки восстановления не известна — вопрос, не красное', () => {
    const v = put(base(), 'backup', { id: 'b1', system: 'crm', location: 's3', isolated: true });
    expect(cyberFindings(model(v)).filter((x) => x.rule === 'backup').map((x) => x.severity)).toEqual(['question']);
  });

  it('инвентарь в находках: нет логов/оповещений — мониторинг; обучение ни разу; секрет вне менеджера; зависимости не проверяются', () => {
    let v = put(base(), 'ops', { id: 'ops', logging: false, alerts: false, incidentPlan: true, phishingTraining: null });
    v = put(v, 'secret', { id: 's1', where: 'crm', holders: [], shared: false, inManager: false, mfa: true, rotated: null, exposed: [] });
    v = put(v, 'repo', { id: 'r1', name: 'Сайт', depsTracked: false });
    const f = cyberFindings(model(v)).filter((x) => x.severity === 'warn').map((x) => `${x.rule}:${x.line}`);
    expect(f).toEqual(expect.arrayContaining(['ops:logging:monitoring', 'ops:alerts:monitoring', 'ops:phishing:people', 'secret:manager:people', 'repo:deps:dev']));
  });

  it('FAIR пути идёт и в находку «короткий путь»', () => {
    const r = (a: number, b: number, c: number) => ({ best: a, typical: b, worst: c });
    let v = put(base(), 'edge', { id: 'e1', from: 'mail', to: 'crm', via: 'access', mfa: false });
    v = put(v, 'fair', { id: 'fp', target: 'path:mail>crm', fair: { tef: r(1, 2, 4), vuln: r(0.1, 0.25, 0.5), lm: r(1200, 2400, 6000) } });
    expect(toRegistry(model(v)).ready.map((x) => x.id)).toContain('cyber-shortPath_path_mail_crm');
  });
});

describe('замки по выжившим мутациям кибер-слоя', () => {
  it('2: критичная, но НЕ общий — не красное', () => {
    const v = put(base(), 'secret', { id: 's1', where: 'crm', holders: [], shared: false, inManager: true, mfa: true, rotated: null, exposed: [] });
    expect(rules(model(v))).toEqual([]);
  });

  it('6: три шага без MFA — не красное; слабейшее звено — второе ребро', () => {
    let v = put(base(), 'node', { id: 'h1', name: 'h1', kind: 'system' });
    v = put(v, 'node', { id: 'h2', name: 'h2', kind: 'system' });
    v = put(v, 'edge', { id: 'e1', from: 'mail', to: 'h1', via: 'access', mfa: false });
    v = put(v, 'edge', { id: 'e2', from: 'h1', to: 'h2', via: 'access', mfa: false });
    v = put(v, 'edge', { id: 'e3', from: 'h2', to: 'crm', via: 'access', mfa: false });
    expect(rules(model(v))).not.toContain('shortPath');
    let w = put(base(), 'node', { id: 'h', name: 'h', kind: 'system' });
    w = put(w, 'edge', { id: 'e1', from: 'mail', to: 'h', via: 'access', mfa: null });
    w = put(w, 'edge', { id: 'e2', from: 'h', to: 'crm', via: 'access', mfa: false });
    expect(attackPaths(model(w)).find((p) => p.edges.length === 2)!.weakest).toBe('e2');
  });

  it('8: подрядчик с доступом, пересмотр не указан — вопрос, не красное', () => {
    let v = put(base(), 'node', { id: 'v1', name: 'Подрядчик', kind: 'entry', entry: 'vendor' });
    v = put(v, 'edge', { id: 'ev', from: 'v1', to: 'crm', via: 'access', mfa: true });
    expect(cyberFindings(model(v)).find((f) => f.rule === 'vendorNoReview')?.severity).toBe('question');
  });
});

describe('замки по выжившим мутациям кибер-слоя (прогон 2)', () => {
  it('длинное имя из букв (высокая энтропия, без цифр) — не секрет; короткий JWT (сегменты < 24) — секрет', () => {
    expect(looksLikeSecret('ConfigurationBackupMonitoringScheduler')).toBeNull();
    expect(looksLikeSecret(['ey', 'JhbGciOiJIUzI1', '.', 'eyJzdWIiOjEy', '.', 'dozjgNryP4J3'].join(''))).toBe('JWT');
  });

  it('6: одно ребро с MFA — находки «короткий путь» нет вовсе (ни красной, ни вопроса)', () => {
    let v = put(base(), 'node', { id: 'h', name: 'h', kind: 'system' });
    v = put(v, 'edge', { id: 'e1', from: 'mail', to: 'h', via: 'access', mfa: true });
    v = put(v, 'edge', { id: 'e2', from: 'h', to: 'crm', via: 'access', mfa: false });
    expect(cyberFindings(model(v)).filter((f) => f.rule === 'shortPath' && f.id.includes('mail>h>crm'))).toEqual([]);
  });

  it('6: находка «короткий путь» лежит на СЛАБЕЙШЕМ ребре (не на первом)', () => {
    let v = put(base(), 'node', { id: 'h', name: 'h', kind: 'system' });
    v = put(v, 'edge', { id: 'e1', from: 'mail', to: 'h', via: 'access', mfa: null });
    v = put(v, 'edge', { id: 'e2', from: 'h', to: 'crm', via: 'access', mfa: false });
    const f = cyberFindings(model(v)).find((x) => x.rule === 'shortPath' && x.id.includes('mail>h>crm'))!;
    expect(f.where).toEqual({ kind: 'edge', id: 'e2' });
  });

  it('доступ: общая учётка на НЕкритичной — не красное; запись без MFA (не админ) — не красное', () => {
    let v = put(base(), 'node', { id: 'wiki', name: 'Wiki', kind: 'system', critical: false });
    v = put(v, 'access', { id: 'a1', role: 'все', system: 'wiki', level: 'write', mfa: true, shared: true });
    expect(rules(model(v))).toEqual([]);
    v = put(base(), 'access', { id: 'a2', role: 'оператор', system: 'crm', level: 'write', mfa: false, shared: false });
    expect(rules(model(v))).toEqual([]);
  });
});

describe('FAIR: кэш Монте-Карло (решение владельца 01.10 — не пересчитывать на каждое нажатие)', () => {
  const r = (best: number, typical: number, worst: number) => ({ best, typical, worst });
  const f = (lm: number) => ({ tef: r(1, 2, 4), vuln: r(0.1, 0.25, 0.5), lm: r(lm, lm * 2, lm * 5) });
  it('та же оценка — из кэша (размер не растёт); любая другая точка — новая запись и свой результат', () => {
    const a = fairMonthly(f(1000));
    const n = fairCacheStats();
    expect(fairMonthly(f(1000))).toEqual(a);
    expect(fairAnnual(f(1000)).p50).toBe(a.typical * 12);
    expect(fairCacheStats()).toEqual(n); // a repeat — without recomputing Monte Carlo
    const b = fairMonthly(f(1001));
    expect(fairCacheStats()).toEqual({ size: n.size + 1, misses: n.misses + 1 });
    expect(b).not.toEqual(a);
    for (const k of ['tef', 'vuln', 'lm'] as const) for (const p of ['best', 'typical', 'worst'] as const) {
      const g = structuredClone(f(1000));
      g[k][p] = k === 'vuln' ? Math.min(1, g[k][p] * 1.1) : g[k][p] * 1.1;
      if (k === 'vuln' && p === 'worst') g.vuln.worst = 0.45;
      expect(fairMonthly(g), `${k}.${p}`).not.toEqual(a);
    }
  });
  it('кэш ограничен: при переполнении сбрасывается, результат тот же', () => {
    const a = fairMonthly(f(77));
    for (let i = 0; i < FAIR_CACHE_MAX + 5; i++) fairAnnual(f(5000 + i));
    expect(fairCacheStats().size).toBeLessThanOrEqual(FAIR_CACHE_MAX);
    expect(fairMonthly(f(77))).toEqual(a);
  }, 60000);
});

describe('ревью 01.10: защитный отказ перед любым отбрасыванием; отброшенное не красит «норма»', () => {
  // the synthetic key is assembled from parts — the source has no string resembling a real secret
  const fake = (): string => ['gh', 'p_', 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8'].join('');
  it('секрет в цели, ключе записи, вложенном объекте или неизвестном слое — отказ ЦЕЛИКОМ, значение не в сообщении', async () => {
    const { importLayersReport } = await import('./system.js');
    const node = JSON.stringify({ id: 'x', name: 'x', kind: 'system' });
    const cases: unknown[] = [
      { cyber: { [fake()]: { a: 'b' } } },
      { cyber: { S1: { [fake()]: 'b' } } },
      { cyber: { '@system': { ['secret:' + fake()]: 42, 'node:x': node } } },
      { cyber: { '@system': { ['node:' + fake()]: '{' } } },
      { people: { S1: { note: { deep: fake() } } } },
      { magic: { S1: { x: fake() } } },
      { finance: { [fake()]: 5 } },
    ];
    for (const raw of cases) {
      let msg = '';
      try { importLayersReport(raw, SYS); } catch (e) { msg = (e as Error).message; }
      expect(msg, JSON.stringify(Object.keys(raw as object))).toMatch(/отклонён|секрет/);
      expect(msg).not.toContain(fake());
    }
  });
  it('часть записей отброшена — станции «внимание», не «норма»; сводка и секция называют отброшенное', () => {
    const k = layerKey(SYS, 'cyber', '@system');
    const good = JSON.stringify({ id: 'x', name: 'x', kind: 'system', mapNode: 'S1' });
    const values = { [k]: { 'node:x': good, 'node:bad': JSON.stringify({ id: 'bad', name: 'b', kind: 'planet', mapNode: 'S2' }) } };
    const input = { values, systemId: SYS, net: { stations: [{ id: 'S1' }, { id: 'S2' }] } } as unknown as LayerInput;
    expect(cyberLayer.zone(input, 'S2')).toBe('warn');
    expect(cyberLayer.summary(input)[0]).toEqual({ label: '⚠ Не загружено записей: 1', value: 'кибер: node «bad» — вид: entry | system | data' });
    const clean = { values: { [k]: { 'node:x': good } }, systemId: SYS, net: { stations: [{ id: 'S1' }, { id: 'S2' }] } } as unknown as LayerInput;
    expect(cyberLayer.zone(clean, 'S2')).toBe('ok');
    expect(cyberLayer.summary(clean)[0]!.label).not.toMatch(/Не загружено/);
  });
});
