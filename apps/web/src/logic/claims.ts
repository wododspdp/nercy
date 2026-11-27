/**
 * А2 (ввод в моменте, вариант 1 — живая лента): УТВЕРЖДЕНИЕ — сырая запись того, что сказали или увидели:
 * фраза + к какому шагу (и, если названо, к какому числу и само число) + кто (вид источника и роль) + когда.
 *
 * Утверждение — не модель. Число в модели меняется только когда человек «принимает» утверждение (`acceptClaim`
 * → `enterNumber` А1: метка, источник, уверенность). Поэтому утверждения не лезут в движок и в хэш сценария,
 * а противоречащие друг другу утверждения могут жить рядом (А3 сведёт их в вилку и покажет конфликт).
 *
 * Сырое не теряется: шаг удалили — утверждение остаётся в ленте с пометкой «шага нет».
 */
import type { SandboxNet } from './sandbox.js';
import type { SourceKind, SourceTag } from './vars/types.js';
import { edgePathOf, handSourceProblem, markStale, paramValue, setMark, valueProblem, type ParamMark } from './param-marks.js';
import { sourcesDisagree } from './vars/values.js';
import { enterNumber, sourceEnterFields, stationEnterFields, type EnterResult } from './enter-number.js';

export const CLAIM_TEXT_MAX = 200;
/** больше записей в файле — отказ хвоста с предупреждением (лента — не склад) */
export const CLAIMS_MAX = 5000;
/** время записи — ISO с датой и временем (лента сортируется сравнением строк) */
const AT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;
/** форма пути числа у шага / входа (без сети — для файла) */
const pathShape = (about: string, path: string): boolean => (about === 'source'
  ? /^source\.(lambda|cv)$/.test(path)
  : path.startsWith(`${about}.`) && /^(serviceMean|serviceCv|servers|to\.[^.]+)$/.test(path.slice(about.length + 1)));

export interface Claim {
  /** «c1», «c2»… — порядок записи */
  id: string;
  /** фраза как сказали: «приёмка занимает минут двадцать, если без повреждений» */
  text: string;
  /** к чему относится: id шага или «source» (вход) */
  about: string;
  /** к какому числу (путь метки, «S1.serviceMean», «S1.to.S2», «source.lambda»); нет — фраза без числа */
  path?: string;
  /** число из фразы; только вместе с `path` */
  value?: number;
  kind: SourceKind;
  role?: string;
  /** когда сказали (ГГГГ-ММ-ДД); нет — не названо */
  date?: string;
  /** когда записали (ISO) — порядок ленты */
  at: string;
}

export interface ClaimInput {
  text: string;
  about: string;
  path?: string | undefined;
  value?: number | undefined;
  kind: SourceKind;
  role?: string | undefined;
  date?: string | undefined;
}

/** Есть ли в сети то, к чему относится утверждение (шаг или вход). */
export function claimAboutLive(net: SandboxNet, about: string): boolean {
  return about === 'source' || net.stations.some((s) => s.id === about);
}

/** Источник утверждения в формате меток (для уверенности и для принятия в модель). */
export function claimSource(c: Pick<Claim, 'kind' | 'role' | 'date' | 'text'>): SourceTag {
  return { kind: c.kind, note: c.text, ...(c.role !== undefined ? { role: c.role } : {}), ...(c.date !== undefined ? { date: c.date } : {}) };
}

/**
 * Почему утверждение не записать (null — можно). Проверки — как у источника числа (вид, роль или заметка, дата,
 * похожее на ключ) плюс: фраза с буквой, путь — число этого шага, число годится для пути.
 */
export function claimProblem(net: SandboxNet | null, c: ClaimInput): string | null {
  const text = c.text.trim();
  if (!/\p{L}/u.test(text)) return 'впиши фразу — что сказали или увидели';
  // длина (200), похожее на ключ и «журнал руками» — правила источника: фраза идёт в него заметкой
  const why = handSourceProblem({ kind: c.kind, note: text, ...(c.role?.trim() ? { role: c.role.trim() } : {}), ...(c.date ? { date: c.date } : {}) });
  if (why !== null) return why;
  if (c.about.trim() === '') return 'к какому шагу относится — не названо';
  if (c.value !== undefined && c.path === undefined) return 'число без «к какому числу» — выбери, о чём оно';
  if (c.path !== undefined) {
    const owner = c.about === 'source' ? 'source.' : `${c.about}.`;
    if (!c.path.startsWith(owner)) return `число «${c.path}» не этого ${c.about === 'source' ? 'входа' : 'шага'}`;
    // ревью a69554e (LOW): в файле — только пути чисел (время, разброс, люди, доля; у входа λ и cv)
    if (!pathShape(c.about, c.path)) return `«${c.path}» — не число шага (время, разброс, люди, доля) и не λ/cv входа`;
    if (c.value !== undefined) {
      if (!Number.isFinite(c.value)) return 'число — не число';
      const bad = valueProblem(c.path, c.value);
      if (bad !== null) return bad;
    }
  }
  // при записи руками (net задан) шаг обязан быть; в файле (null) — утверждение об удалённом шаге сохраняется
  if (net !== null) {
    if (!claimAboutLive(net, c.about)) return `шага «${c.about}» нет`;
    if (c.path !== undefined && paramValue(net, c.path) === undefined) return `числа «${c.path}» в модели нет`;
    // ревью a69554e (LOW): число, которое модель не читает или не даст принять (единственный выход, пул, профиль),
    // — то же правило, что у формы ввода: утверждение о нём записывается без числа
    if (c.path !== undefined && !(c.about === 'source' ? sourceEnterFields(net) : stationEnterFields(net, c.about)).some((f) => f.path === c.path)) {
      return `это число здесь не вводится (единственный выход, люди из пула или поток по профилю) — запиши фразу без числа`;
    }
    // браузер 11.11: двойное нажатие писало ту же запись второй раз — дубль не пишем, говорим почему
    const same = (x: Claim): boolean => x.text === text && x.about === c.about && x.path === c.path && x.value === c.value
      && x.kind === c.kind && (x.role ?? '') === (c.role?.trim() ?? '') && (x.date ?? '') === (c.date ?? '');
    if ((net.claims ?? []).some(same)) return 'такое утверждение уже записано';
  }
  return null;
}

function nextId(claims: readonly Claim[]): string {
  let n = 0;
  for (const c of claims) { const m = /^c(\d+)$/.exec(c.id); if (m) n = Math.max(n, Number(m[1])); }
  return `c${n + 1}`;
}

/** Записать утверждение в ленту. Отказ — Error с причиной; сеть не меняется. */
export function addClaim(net: SandboxNet, input: ClaimInput, now: Date = new Date()): SandboxNet {
  const why = claimProblem(net, input);
  if (why !== null) throw new Error(why);
  const claims = net.claims ?? [];
  const role = input.role?.trim();
  const claim: Claim = {
    id: nextId(claims),
    text: input.text.trim(),
    about: input.about,
    ...(input.path !== undefined ? { path: input.path } : {}),
    ...(input.value !== undefined ? { value: input.value } : {}),
    kind: input.kind,
    ...(role ? { role } : {}),
    ...(input.date ? { date: input.date } : {}),
    at: now.toISOString(),
  };
  return { ...net, claims: [...claims, claim] };
}

/** Убрать утверждение (ошибся при записи). Нет такого — сеть та же. */
export function removeClaim(net: SandboxNet, id: string): SandboxNet {
  const claims = (net.claims ?? []).filter((c) => c.id !== id);
  if (claims.length === (net.claims ?? []).length) return net;
  const { claims: _c, ...rest } = net;
  return claims.length > 0 ? { ...rest, claims } : rest;
}

/**
 * Принять утверждение в модель: его число становится числом модели с этим источником (`enterNumber` — метка из вида,
 * то же число — источник добавляется). Утверждение остаётся в ленте. Без числа — нечего принимать.
 */
export function acceptClaim(net: SandboxNet, id: string): EnterResult {
  const c = (net.claims ?? []).find((x) => x.id === id);
  if (c === undefined) throw new Error(`утверждения ${id} нет`);
  if (c.path === undefined || c.value === undefined) throw new Error('в утверждении нет числа — принимать нечего');
  try {
    return enterNumber(net, c.path, { value: c.value, kind: c.kind, role: c.role, date: c.date, note: c.text });
  } catch (e) {
    const why = e instanceof Error ? e.message : String(e);
    // ревью a69554e (M2): у утверждения нет полей вилки — скажем, где её поправить
    if (/вне вилки/.test(why)) throw new Error(`${why.replace(/ \(часть вилки.*\)$/, '')} — поправь вилку в «Происхождении чисел» или введи число с новой вилкой в «Ввести число»`);
    throw e;
  }
}

/**
 * А3: порог расхождения — утверждения об одном числе расходятся больше чем на 20 % от большего (правило
 * `sourcesDisagree` паспорта переменных). Допущение инструмента, видно в интерфейсе.
 */
export const CLAIM_CONFLICT_SHARE = 0.2;
/**
 * Ревью d8de4bb (M3): у долей (0…1) относительный разброс у нуля бессмыслен (0 и 0.1 — «100 %») — для долей
 * порог абсолютный: расходятся больше чем на 10 процентных пунктов.
 */
export const CLAIM_CONFLICT_SHARE_PP = 0.1;

export interface ClaimSpread {
  path: string;
  about: string;
  /** утверждения с числом об этом пути (по порядку записи) */
  claims: Claim[];
  min: number;
  max: number;
  /** (max − min) / max(|max|, |min|) */
  spread: number;
  /** расхождение больше порога и говорили хотя бы двое — конфликт */
  conflict: boolean;
  /** доля перехода — порог абсолютный (п.п.), иначе относительный */
  share: boolean;
  /** сколько разных говоривших (роль без регистра/ё/пробелов; без роли — каждый отдельно) */
  speakers: number;
  /** число модели сейчас */
  model: number;
}

/**
 * А3: вилка из утверждений — по каждому числу, о котором два и больше утверждения с числом (шаг и число в модели
 * есть). Расхождение больше порога — конфликт: кто-то из говоривших ошибается или говорит о разных случаях.
 */
export function claimSpreads(net: SandboxNet, about?: string): ClaimSpread[] {
  const by = new Map<string, Claim[]>();
  for (const c of net.claims ?? []) {
    if (c.path === undefined || c.value === undefined) continue;
    if (about !== undefined && c.about !== about) continue;
    if (!claimAboutLive(net, c.about) || paramValue(net, c.path) === undefined) continue;
    by.set(c.path, [...(by.get(c.path) ?? []), c]);
  }
  const out: ClaimSpread[] = [];
  for (const [path, cs] of by) {
    if (cs.length < 2) continue;
    const d = sourcesDisagree(cs.map((c) => ({ source: claimSource(c), value: { kind: 'number' as const, value: c.value! } })), CLAIM_CONFLICT_SHARE);
    const share = edgePathOf(path) !== null;
    // ревью d8de4bb (L1): один человек, сказавший два числа, — не «кто-то ошибается»: вилка есть, конфликта нет
    const norm = (r: string | undefined): string | null => { const x = r?.trim().toLowerCase().replace(/ё/g, 'е').replace(/\s+/g, ' '); return x ? x : null; };
    const speakers = new Set(cs.map((c, i) => norm(c.role) ?? `#${i}`)).size;
    const wide = share ? d.max - d.min > CLAIM_CONFLICT_SHARE_PP + 1e-12 : d.disagree;
    out.push({ path, about: cs[0]!.about, claims: cs, min: d.min, max: d.max, spread: share ? d.max - d.min : d.spread, conflict: wide && speakers >= 2, share, speakers, model: paramValue(net, path)! });
  }
  return out;
}

/**
 * А3: взять вилку из утверждений в метку числа (мин–макс = крайние утверждения). Прочее в метке не меняется; меток
 * не было — «из интервью»/«условно» не придумываем: метка «условно» (вилка — разброс слов, не замер).
 * Число модели вне этой вилки — отказ: сначала прими одно из утверждений (иначе вилка не о числе модели).
 */
export function takeClaimRange(net: SandboxNet, path: string): SandboxNet {
  const sp = claimSpreads(net).find((x) => x.path === path);
  if (sp === undefined) throw new Error('вилку дают два и больше утверждения с числом об этом числе');
  if (sp.model < sp.min || sp.model > sp.max) {
    throw new Error(`число модели ${sp.model} вне вилки утверждений ${sp.min}–${sp.max} — сначала прими одно из утверждений («в модель»)`);
  }
  // ревью d8de4bb (M1): утверждения сходятся в одно число — вилки нет (иначе прежняя неопределённость исчезла бы молча)
  if (sp.min === sp.max) throw new Error(`утверждения сходятся в одно число ${sp.min} — вилки нет; прими его «в модель»`);
  const old: ParamMark | undefined = net.params?.[path];
  // ревью d8de4bb (H1): вилка замера — из измерений; слова её не заменяют (иначе слова стояли бы под «замером»)
  if (old?.tag === 'measured' && !markStale(net, path, old)) {
    throw new Error('у числа метка «замер» — вилку замера словами не заменяю; если замер устарел, смени метку в «Происхождении чисел»');
  }
  // устаревшая метка (число правили после замера) — о прежнем числе: не основа (как в enterNumber)
  const base: ParamMark = old !== undefined && old.tag !== 'gap' && !markStale(net, path, old) ? old : { tag: 'assumed' };
  return setMark(net, path, { ...base, lo: sp.min, hi: sp.max });
}

/** Лента: новые сверху. С `about` — только утверждения этого шага. */
export function claimFeed(net: SandboxNet, about?: string): Claim[] {
  const xs = (net.claims ?? []).filter((c) => about === undefined || c.about === about);
  return [...xs].sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : b.id.localeCompare(a.id, 'en', { numeric: true })));
}

/** Утверждения из файла: годные — остаются (и об удалённом шаге), битые — называются и отбрасываются. */
export function parseClaims(raw: unknown, warnings: string[]): Claim[] | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!Array.isArray(raw)) { warnings.push('net.claims: ожидался список утверждений — отброшено'); return undefined; }
  const out: Claim[] = [];
  const ids = new Set<string>();
  if (raw.length > CLAIMS_MAX) warnings.push(`net.claims: ${raw.length} записей — загружены первые ${CLAIMS_MAX}`);
  raw.slice(0, CLAIMS_MAX).forEach((r, i) => {
    const o = (typeof r === 'object' && r !== null && !Array.isArray(r) ? r : {}) as Record<string, unknown>;
    const s = (k: string): string | undefined => (typeof o[k] === 'string' ? (o[k] as string) : undefined);
    const id = s('id');
    const at = s('at');
    const input: ClaimInput = {
      text: s('text') ?? '',
      about: s('about') ?? '',
      path: s('path'),
      value: typeof o['value'] === 'number' ? o['value'] : o['value'] === undefined ? undefined : Number.NaN,
      kind: (s('kind') ?? '') as SourceKind,
      role: s('role'),
      date: s('date'),
    };
    const why = id === undefined || !/^c\d+$/.test(id) ? 'id «cN» нет'
      : ids.has(id) ? `id ${id} повторяется`
        : at === undefined || !AT.test(at) || Number.isNaN(Date.parse(at)) ? 'время записи (at) — не ГГГГ-ММ-ДДTчч:мм…'
          : o['role'] !== undefined && typeof o['role'] !== 'string' ? 'роль — не текст'
            : o['date'] !== undefined && typeof o['date'] !== 'string' ? 'дата — не текст'
          : claimProblem(null, input);
    if (why !== null) { warnings.push(`net.claims[${i}]: ${why} — отброшено`); return; }
    ids.add(id!);
    const role = input.role?.trim();
    out.push({
      id: id!, text: input.text.trim(), about: input.about,
      ...(input.path !== undefined ? { path: input.path } : {}),
      ...(input.value !== undefined ? { value: input.value } : {}),
      kind: input.kind, ...(role ? { role } : {}), ...(input.date ? { date: input.date } : {}), at: at!,
    });
  });
  return out.length > 0 ? out : undefined;
}
