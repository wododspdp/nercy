/**
 * LOCKS ON THE RESULT LINK.
 *
 * What we guard are the properties the link recipient relies on:
 *  1. the round trip "choices → URL → parse → the same choices" over the WHOLE
 *     preset grid (625) × 3 currencies, with the same number for the recipient;
 *  2. refinements survive the round trip for every symptom and every option;
 *  3. garbage in the URL neither crashes nor opens a result on someone else's answers;
 *  4. there is no money in the URL: not a single digit or currency symbol.
 */
import { describe, expect, it } from 'vitest';
import { CURRENCIES, DEFAULT_CURRENCY } from '../config/estimates.js';
import { SCALE_DEFAULTS, SCALE_QUESTIONS } from '../config/scale.js';
import { SYMPTOMS } from '../config/symptoms.js';
import { buildDiagnostUrl } from './deep-link.js';
import { estimate, type Refinements } from './estimate.js';
import {
  locationFor,
  parseResultHash,
  refineChoices,
  resultFragment,
  safePathname,
  startFromLocation,
} from './result-link.js';
import { buildScale, type PresetChoice } from './scale-answers.js';

const THREE = ['chat-leads', 'owner-decides-all', 'manual-report'];
const CODES = CURRENCIES.map((c) => c.code);

function choices(): PresetChoice[] {
  const ids = (q: string): string[] => SCALE_QUESTIONS.find((x) => x.id === q)!.presets.map((p) => p.id);
  const out: PresetChoice[] = [];
  for (const employees of ids('employees'))
    for (const leads of ids('leads'))
      for (const check of ids('check'))
        for (const margin of ids('margin')) out.push({ employees, leads, check, margin });
  return out;
}
const GRID = choices();

const LOC = { pathname: '/', search: '', hash: '' };

/** Splits a URL from `locationFor` into query and fragment — the way a browser does. */
function split(url: string): { search: string; hash: string } {
  const h = url.indexOf('#');
  const head = h >= 0 ? url.slice(0, h) : url;
  const hash = h >= 0 ? url.slice(h) : '';
  const q = head.indexOf('?');
  return { search: q >= 0 ? head.slice(q) : '', hash };
}

function roundTrip(pains: readonly string[], choice: PresetChoice, currency: string, refinements: Refinements = {}) {
  const url = locationFor(LOC, { pains, choice, currency, refinements, withResult: true });
  const { search, hash } = split(url);
  return { url, start: startFromLocation(search, hash, DEFAULT_CURRENCY) };
}

describe('ссылка на результат: круг по всей сетке', () => {
  it('выборы → адрес → разбор → те же выборы и то же число (625 × 3 валюты)', () => {
    expect(GRID.length).toBe(625);
    for (const currency of CODES) {
      for (const choice of GRID) {
        const { url, start } = roundTrip(THREE, choice, currency);
        const tag = `${currency} ${url}`;
        expect(start.pains, tag).toEqual(THREE);
        expect(start.choice, tag).toEqual(choice);
        expect(start.currency, tag).toBe(currency);
        expect(start.openResult, tag).toBe(true);
        // privacy: neither ticks nor choices in the query — only in the fragment
        expect(split(url).search, tag).toBe('');
        expect([...start.touched].sort(), tag).toEqual(SCALE_QUESTIONS.map((q) => q.id).sort());
        const a = estimate(THREE, buildScale(choice, currency));
        const b = estimate(start.pains, buildScale(start.choice, start.currency), start.refinements);
        expect(b.moneyRounded, tag).toEqual(a.moneyRounded);
      }
    }
  });

  it('уточнения переживают круг: каждый симптом × каждый вариант', () => {
    const all = SYMPTOMS.map((s) => s.id);
    let checked = 0;
    for (const id of all) {
      const options = refineChoices(id);
      expect(options.length, id).toBeGreaterThan(0);
      for (const option of options) {
        const refinements: Refinements = { [id]: option };
        const { url, start } = roundTrip(all, SCALE_DEFAULTS, 'GEL', refinements);
        expect(start.refinements, url).toEqual(refinements);
        const a = estimate(all, buildScale(SCALE_DEFAULTS, 'GEL'), refinements);
        const b = estimate(start.pains, buildScale(start.choice, start.currency), start.refinements);
        expect(b.moneyRounded, url).toEqual(a.moneyRounded);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(SYMPTOMS.length);
  });

  it('несколько уточнений сразу — все на месте', () => {
    const refinements: Refinements = {
      'chat-leads': refineChoices('chat-leads')[1]!,
      'manual-report': refineChoices('manual-report')[3]!,
    };
    const { start } = roundTrip(THREE, SCALE_DEFAULTS, 'USD', refinements);
    expect(start.refinements).toEqual(refinements);
  });

  it('уточнение для неотмеченного симптома в ссылку не едет', () => {
    const frag = resultFragment(SCALE_DEFAULTS, 'USD', { 'no-status': refineChoices('no-status')[0]! }, THREE);
    expect(frag).not.toContain('no-status');
  });
});

describe('ссылка на результат: мусор не роняет', () => {
  const GARBAGE = [
    '',
    '#',
    '#%',
    '#%E0%A4%A',
    '#employees=zzz&leads=&check=%00&margin=mid%20x',
    '#cur=XXX',
    '#cur=usd&employees=SMALL&leads=Some&check=M&margin=MID',
    '#ref=chat-leads.z,chat-leads.,.a,chat-leads.aa,unknown.a,,,&employees=small',
    '#ref=' + 'chat-leads.a,'.repeat(500),
    '#employees=small&employees=xl',
    '#<script>alert(1)</script>',
    '#employees=__proto__&ref=__proto__.a,constructor.a',
  ];

  it('любой мусор даёт осмысленный старт и не бросает', () => {
    for (const hash of GARBAGE) {
      expect(() => startFromLocation('?pain=chat-leads', hash, DEFAULT_CURRENCY), hash).not.toThrow();
      const s = startFromLocation('?pain=chat-leads', hash, DEFAULT_CURRENCY);
      for (const q of SCALE_QUESTIONS) {
        expect(q.presets.some((p) => p.id === s.choice[q.id]), `${hash} ${q.id}`).toBe(true);
      }
      expect(CODES, hash).toContain(s.currency);
      // the estimate is computed for the recipient rather than crashing
      expect(() => estimate(s.pains, buildScale(s.choice, s.currency), s.refinements), hash).not.toThrow();
    }
  });

  it('битое значение — пресет по умолчанию, и результат сразу НЕ открывается', () => {
    const s = startFromLocation('?pain=chat-leads', '#employees=zzz&leads=many&check=m&margin=mid&cur=USD', DEFAULT_CURRENCY);
    expect(s.choice.employees).toBe(SCALE_DEFAULTS.employees);
    expect(s.choice.leads).toBe('many');
    expect(s.touched.has('employees')).toBe(false);
    expect(s.touched.has('leads')).toBe(true);
    expect(s.openResult).toBe(false);
  });

  it('чужая валюта — базовая, и результат сразу не открывается', () => {
    const s = startFromLocation('?pain=chat-leads', '#employees=small&leads=many&check=m&margin=mid&cur=EUR', DEFAULT_CURRENCY);
    expect(s.currency).toBe(DEFAULT_CURRENCY);
    expect(s.openResult).toBe(false);
  });

  it('без галочек результат сразу не открывается даже при полном наборе', () => {
    const s = startFromLocation('', '#employees=small&leads=many&check=m&margin=mid&cur=USD', DEFAULT_CURRENCY);
    expect(s.openResult).toBe(false);
  });

  it('регистр ключей и значений не делает их чужими', () => {
    const l = parseResultHash('#Employees=SMALL&CUR=gel', []);
    expect(l.choice.employees).toBe('small');
    expect(l.currency).toBe('GEL');
  });

  it('уточнение для симптома без галочки при разборе отбрасывается', () => {
    const l = parseResultHash('#ref=no-status.a,chat-leads.b', ['chat-leads']);
    expect(Object.keys(l.refinements)).toEqual(['chat-leads']);
  });

  it('уточнение с чужой буквой или чужим симптомом отбрасывается', () => {
    const l = parseResultHash('#ref=chat-leads.z,unknown.a,manual-report.b', ['chat-leads', 'manual-report']);
    expect(Object.keys(l.refinements)).toEqual(['manual-report']);
  });
});

describe('ссылка на результат: в адресе нет денег', () => {
  it('ни одной цифры и ни одного символа валюты — по всей сетке и всем валютам', () => {
    const all = SYMPTOMS.map((s) => s.id);
    const refinements: Refinements = Object.fromEntries(all.map((id) => [id, refineChoices(id).at(-1)!]));
    for (const currency of CODES) {
      for (const choice of GRID) {
        const url = locationFor(LOC, { pains: all, choice, currency, refinements, withResult: true });
        expect(url, url).not.toMatch(/\d/);
        expect(url, url).not.toMatch(/[$₾₽€£%]/);
        // and no text: only our keys and ids — Latin letters, hyphen, dot, comma
        expect(url, url).toMatch(/^[a-zA-Z/?=&,.#-]+$/);
      }
    }
  });

  it('до показа расчёта во фрагмент идут только галочки, чужой хвост цел', () => {
    const url = locationFor(
      { pathname: '/', search: '?utm_source=yt', hash: '#section' },
      { pains: ['chat-leads'], choice: SCALE_DEFAULTS, currency: 'USD', refinements: {}, withResult: false },
    );
    expect(url).toBe('/?utm_source=yt#section&pain=chat-leads');
  });

  it('наши ключи заменяются, чужие во фрагменте остаются', () => {
    const url = locationFor(
      { pathname: '/', search: '', hash: '#x=1&employees=xl&cur=RUB' },
      { pains: ['chat-leads'], choice: SCALE_DEFAULTS, currency: 'USD', refinements: {}, withResult: true },
    );
    expect(url).toBe('/#x=1&pain=chat-leads&employees=small&leads=some&check=m&margin=mid&cur=USD');
  });

  it('наш ключ в ЧУЖОМ регистре снимается, а не побеждает свежий ответ', () => {
    // an old URL with `Employees=xl` and `CUR=RUB`; the user chose small and USD
    const url = locationFor(
      { pathname: '/', search: '', hash: '#Employees=xl&x=1&CUR=RUB&PAIN=no-status&%52EF=chat-leads.a' },
      { pains: ['chat-leads'], choice: SCALE_DEFAULTS, currency: 'USD', refinements: {}, withResult: true },
    );
    const { hash } = split(url);
    const keys = hash.slice(1).split('&').map((p) => decodeURIComponent(p.split('=')[0]!).toLowerCase());
    for (const k of ['employees', 'cur', 'pain', 'ref']) {
      expect(keys.filter((x) => x === k).length, `${k} в ${url}`).toBeLessThanOrEqual(1);
    }
    expect(keys).toContain('x');
    const back = startFromLocation('', hash, DEFAULT_CURRENCY);
    expect(back.choice.employees).toBe('small');
    expect(back.currency).toBe('USD');
    expect(back.pains).toEqual(['chat-leads']);
    expect(back.refinements).toEqual({});
  });

  it('снятие всех галочек и рестарт возвращают адрес к чистому виду', () => {
    const url = locationFor(
      { pathname: '/diag', search: '?pain=chat-leads', hash: '#employees=xl&cur=RUB' },
      { pains: [], choice: SCALE_DEFAULTS, currency: 'USD', refinements: {}, withResult: false },
    );
    expect(url).toBe('/diag');
  });

  it('контракт лендинга цел: ?pain= от buildDiagnostUrl читается', () => {
    const landing = new URL(buildDiagnostUrl('https://diagnost.example.com/', THREE, [['utm_source', 'yt']]));
    const s = startFromLocation(landing.search, landing.hash, DEFAULT_CURRENCY);
    expect(s.pains).toEqual(THREE);
    expect(s.openResult).toBe(false);
  });
});

describe('ссылка на результат: беды не уходят на сервер', () => {
  it('?pain= после чтения переезжает во фрагмент, чужой query цел', () => {
    const loc = { pathname: '/', search: '?utm_source=yt&pain=chat-leads,manual-report&gclid=g', hash: '' };
    const s = startFromLocation(loc.search, loc.hash, DEFAULT_CURRENCY);
    const url = locationFor(loc, { pains: s.pains, choice: s.choice, currency: s.currency, refinements: {}, withResult: false });
    expect(url).toBe('/?utm_source=yt&gclid=g#pain=chat-leads,manual-report');
    const { search, hash } = split(url);
    expect(search).not.toMatch(/pain/i);
    expect(startFromLocation(search, hash, DEFAULT_CURRENCY).pains).toEqual(['chat-leads', 'manual-report']);
  });

  it('?pain= в любом регистре снимается из query', () => {
    const url = locationFor(
      { pathname: '/', search: '?PAIN=chat-leads&Pain=x&%20pain=y&utm_source=yt', hash: '' },
      { pains: ['chat-leads'], choice: SCALE_DEFAULTS, currency: 'USD', refinements: {}, withResult: false },
    );
    expect(split(url).search).toBe('?utm_source=yt');
  });

  it('галочки без показа расчёта — во фрагменте, query пуст', () => {
    const url = locationFor(LOC, { pains: THREE, choice: SCALE_DEFAULTS, currency: 'USD', refinements: {}, withResult: false });
    expect(url).toBe('/#pain=chat-leads,owner-decides-all,manual-report');
  });

  it('чужой slug в состоянии в адрес не пишется', () => {
    const url = locationFor(LOC, { pains: ['chat-leads', 'nope'], choice: SCALE_DEFAULTS, currency: 'USD', refinements: {}, withResult: false });
    expect(url).toBe('/#pain=chat-leads');
  });

  it('фрагмент главнее query: адрес, записанный страницей, побеждает вход с лендинга', () => {
    expect(startFromLocation('?pain=no-status', '#pain=chat-leads', DEFAULT_CURRENCY).pains).toEqual(['chat-leads']);
    expect(startFromLocation('?pain=no-status', '#PAIN=chat-leads,zzz,chat-leads', DEFAULT_CURRENCY).pains).toEqual(['chat-leads']);
    expect(startFromLocation('?pain=no-status', '#x=1', DEFAULT_CURRENCY).pains).toEqual(['no-status']);
  });

  it('старая ссылка ?pain=…#employees=… (до переезда) открывается по-прежнему', () => {
    const s = startFromLocation('?pain=chat-leads', '#employees=mid&leads=many&check=l&margin=high&cur=GEL', DEFAULT_CURRENCY);
    expect(s.pains).toEqual(['chat-leads']);
    expect(s.openResult).toBe(true);
  });
});

describe('ссылка на результат: лишний слэш не роняет страницу', () => {
  it('safePathname схлопывает ведущие слэши, прямые и обратные', () => {
    expect(safePathname('//evil.example/x')).toBe('/evil.example/x');
    expect(safePathname('///evil.example')).toBe('/evil.example');
    expect(safePathname('/\\evil.example')).toBe('/evil.example');
    expect(safePathname('')).toBe('/');
    expect(safePathname('/diagnost/')).toBe('/diagnost/');
  });

  it('адрес от locationFor остаётся на своём origin при //evil в пути', () => {
    const page = 'https://diagnost.example.com//evil.example/x';
    for (const search of ['', '?utm_source=yt', '?pain=chat-leads']) {
      for (const withResult of [false, true]) {
        for (const pains of [[], THREE]) {
          const url = locationFor(
            { pathname: '//evil.example/x', search, hash: '' },
            { pains, choice: SCALE_DEFAULTS, currency: 'USD', refinements: {}, withResult },
          );
          const tag = `${search} ${withResult} ${pains.length} → ${url}`;
          expect(url.startsWith('//'), tag).toBe(false);
          expect(new URL(url, page).origin, tag).toBe('https://diagnost.example.com');
        }
      }
    }
  });
});
