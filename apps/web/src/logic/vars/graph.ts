/**
 * ГРАФ ЗАВИСИМОСТЕЙ ЭКЗЕМПЛЯРОВ ПЕРЕМЕННЫХ — круги, порядок пересчёта, итерация.
 *
 * Модуль НЕ знает формул: он работает с абстрактным графом «ключ → от чего зависит».
 * Кто строит рёбра (разборщик формул expr.ts + связи модели) — не его забота.
 *
 * Узел — строковый ключ экземпляра `instKey(ref)` = `${varId}@${target}`.
 *   ЭКРАНИРОВАНИЯ НЕТ, И ОНО НЕ НУЖНО: id переменной по контракту — только
 *   латиница/цифры/подчёркивание (types.ts, VarDef.id), символа '@' в нём быть не
 *   может. Поэтому разделитель — ПЕРВЫЙ '@' ключа, а target берётся целиком после
 *   него и может содержать что угодно, включая '@' (цель области system —
 *   '@system', ключ выходит `rate@@system`). instKey ОТКАЗЫВАЕТ (бросает), если в
 *   varId попал '@' или он пуст: иначе ключ перестал бы однозначно разбираться.
 *
 * Направление рёбер: deps.get(k) = список ключей, ОТ КОТОРЫХ зависит k
 * (ребро k → d значит «чтобы посчитать k, нужен d»).
 */
import type { VarError, VarRef } from './types';

/* ── ключ экземпляра ───────────────────────────────────────────────────── */

export function instKey(ref: VarRef): string {
  if (ref.varId === '' || ref.varId.includes('@')) {
    throw new Error(`instKey: недопустимый varId «${ref.varId}» (пустой или содержит '@')`);
  }
  return `${ref.varId}@${ref.target}`;
}

/** Обратное к instKey: разбор по ПЕРВОМУ '@'. Ключ без '@' → target ''. */
export function parseInstKey(key: string): VarRef {
  const i = key.indexOf('@');
  if (i < 0) return { varId: key, target: '' };
  return { varId: key.slice(0, i), target: key.slice(i + 1) };
}

/* ── обход ─────────────────────────────────────────────────────────────── */

/** Все узлы графа: ключи deps и все, на кого они ссылаются (в порядке появления). */
function allNodes(deps: Map<string, string[]>): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const [k, ds] of deps) {
    if (!seen.has(k)) {
      seen.add(k);
      out.push(k);
    }
    for (const d of ds) {
      if (!seen.has(d)) {
        seen.add(d);
        out.push(d);
      }
    }
  }
  return out;
}

/**
 * Компоненты сильной связности (Тарьян), ИТЕРАТИВНО — без рекурсии, 10⁴+ узлов цепочкой
 * не переполняют стек.
 *
 * Порядок выдачи: компонента выдаётся только после всех, ОТ КОТОРЫХ она зависит
 * (свойство Тарьяна при рёбрах «k → зависимость»). То есть список уже в порядке
 * пересчёта: зависимости раньше зависимых. Внутри компоненты ключи отсортированы
 * лексикографически (детерминизм).
 */
export function sccs(deps: Map<string, string[]>): string[][] {
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const out: string[][] = [];
  let counter = 0;

  for (const root of allNodes(deps)) {
    if (index.has(root)) continue;
    // кадр: узел + позиция следующего ребра
    const frames: Array<{ v: string; i: number }> = [{ v: root, i: 0 }];
    index.set(root, counter);
    low.set(root, counter);
    counter++;
    stack.push(root);
    onStack.add(root);

    while (frames.length > 0) {
      const fr = frames[frames.length - 1];
      const edges = deps.get(fr.v) ?? [];
      if (fr.i < edges.length) {
        const w = edges[fr.i++];
        if (!index.has(w)) {
          index.set(w, counter);
          low.set(w, counter);
          counter++;
          stack.push(w);
          onStack.add(w);
          frames.push({ v: w, i: 0 });
        } else if (onStack.has(w)) {
          low.set(fr.v, Math.min(low.get(fr.v)!, index.get(w)!));
        }
        continue;
      }
      // все рёбра fr.v пройдены
      frames.pop();
      if (low.get(fr.v) === index.get(fr.v)) {
        const comp: string[] = [];
        let w: string;
        do {
          w = stack.pop()!;
          onStack.delete(w);
          comp.push(w);
        } while (w !== fr.v);
        comp.sort();
        out.push(comp);
      }
      if (frames.length > 0) {
        const parent = frames[frames.length - 1].v;
        low.set(parent, Math.min(low.get(parent)!, low.get(fr.v)!));
      }
    }
  }
  return out;
}

function reverse(deps: Map<string, string[]>): Map<string, string[]> {
  const rev = new Map<string, string[]>();
  for (const [k, ds] of deps) {
    for (const d of ds) {
      const arr = rev.get(d);
      if (arr) arr.push(k);
      else rev.set(d, [k]);
    }
  }
  return rev;
}

function reach(adj: Map<string, string[]>, starts: string[]): Set<string> {
  const seen = new Set<string>();
  const todo: string[] = [];
  for (const s of starts) {
    for (const n of adj.get(s) ?? []) {
      if (!seen.has(n)) {
        seen.add(n);
        todo.push(n);
      }
    }
  }
  while (todo.length > 0) {
    const v = todo.pop()!;
    for (const n of adj.get(v) ?? []) {
      if (!seen.has(n)) {
        seen.add(n);
        todo.push(n);
      }
    }
  }
  return seen;
}

/**
 * Всё, что меняется от key (транзитивно ВНИЗ по зависимым). Сам key входит
 * только если он в круге (зависит сам от себя).
 */
export function dependents(deps: Map<string, string[]>, key: string): Set<string> {
  return reach(reverse(deps), [key]);
}

/** От чего зависит key (транзитивно ВВЕРХ). Сам key — только если он в круге. */
export function dependencies(deps: Map<string, string[]>, key: string): Set<string> {
  return reach(deps, [key]);
}

/* ── план пересчёта ────────────────────────────────────────────────────── */

export type PlanStep =
  | {
      kind: 'single';
      key: string;
      /** прямые зависимости ключа (для проверки ошибок входа и для «только зависимых») */
      deps: string[];
      /**
       * true — накопитель внутри круга: НЕ вычисляется, берёт своё сохранённое
       * значение (opts.prev). Бывает только внутри `inner` шага viaStock.
       */
      stored?: boolean;
    }
  | {
      kind: 'loop';
      /** участники круга, отсортированы */
      keys: string[];
      /**
       * true — круг проходит через накопитель. Это динамика: считается в будущей
       * фазе шагами времени. СЕЙЧАС накопитель читает своё сохранённое значение,
       * т.е. его рёбра к участникам ЭТОГО ЖЕ круга разорваны, и круг не итерируется,
       * а считается один раз по `inner`.
       */
      viaStock: boolean;
      /** прямые зависимости каждого участника (полные, до разрыва) */
      deps: Record<string, string[]>;
      /** только при viaStock: порядок пересчёта круга после разрыва */
      inner?: PlanStep[];
    };

/**
 * Порядок пересчёта: компоненты сильной связности в порядке «зависимости раньше».
 * Одиночный узел без самопетли → 'single'. Компонента из ≥2 узлов или узел с
 * самопетлёй → 'loop'. Если среди участников круга есть накопитель (stocks) →
 * viaStock:true, и внутри круга у каждого накопителя удаляются рёбра к участникам
 * этого круга (накопитель берёт сохранённое значение). Оставшийся подграф
 * планируется заново (`inner`): там может остаться обычный круг без накопителя —
 * он станет вложенным 'loop' с viaStock:false и будет итерироваться.
 */
export function plan(deps: Map<string, string[]>, stocks: Set<string>): PlanStep[] {
  const steps: PlanStep[] = [];
  for (const comp of sccs(deps)) {
    steps.push(stepFor(comp, deps, stocks, false));
  }
  return steps;
}

function stepFor(
  comp: string[],
  deps: Map<string, string[]>,
  stocks: Set<string>,
  storedStocks: boolean,
): PlanStep {
  if (comp.length === 1) {
    const k = comp[0];
    const ds = deps.get(k) ?? [];
    if (!ds.includes(k)) {
      const st: PlanStep = { kind: 'single', key: k, deps: [...ds] };
      if (storedStocks && stocks.has(k)) st.stored = true;
      return st;
    }
  }
  const members = new Set(comp);
  const rec: Record<string, string[]> = {};
  for (const k of comp) rec[k] = [...(deps.get(k) ?? [])];
  const viaStock = comp.some((k) => stocks.has(k));
  if (!viaStock) return { kind: 'loop', keys: comp, viaStock: false, deps: rec };

  // РАЗРЫВ: у накопителя-участника убираем рёбра к участникам этого же круга.
  // Подграф для внутреннего плана — только рёбра между участниками (внешние входы
  // уже посчитаны раньше по внешнему порядку), у накопителя их нет вовсе.
  const broken = new Map<string, string[]>();
  for (const k of comp) {
    broken.set(k, stocks.has(k) ? [] : rec[k].filter((d) => members.has(d)));
  }
  const inner: PlanStep[] = [];
  for (const sub of sccs(broken)) {
    const s = stepFor(sub, broken, stocks, true);
    // шагу нужны ПОЛНЫЕ прямые зависимости (для проверки ошибок входа)
    if (s.kind === 'single') s.deps = [...rec[s.key]];
    else for (const k of s.keys) s.deps[k] = [...rec[k]];
    inner.push(s);
  }
  return { kind: 'loop', keys: comp, viaStock: true, deps: rec, inner };
}

/* ── пересчёт ──────────────────────────────────────────────────────────── */

export type Val = number | VarError;

export interface RecomputeOpts {
  /** изменённые ключи: пересчитываются только они и их зависимые, остальное — из prev */
  changed?: string[];
  /** предел итераций для круга без накопителя (по умолчанию 200) */
  maxIter?: number;
  /** относительный допуск сходимости (по умолчанию 1e-9) */
  tol?: number;
  /** прошлые значения: база для «только зависимых», старт итерации, сохранённые значения накопителей */
  prev?: Map<string, Val>;
}

export function isVarError(v: unknown): v is VarError {
  return typeof v === 'object' && v !== null && typeof (v as VarError).code === 'string';
}

function refsOf(keys: string[]): VarRef[] {
  return keys.map(parseInstKey);
}

function inputError(key: string, dep: string, e: VarError): VarError {
  return {
    code: 'missing-input',
    message: `${key}: вход ${dep} не посчитан — ${e.code}: ${e.message}`,
    refs: [parseInstKey(dep), ...(e.refs ?? [])],
  };
}

/**
 * Пересчёт по плану.
 *
 *  · changed задан → считаются ТОЛЬКО changed ∪ dependents(changed); остальные
 *    значения копируются из prev без вызова compute (нет в prev → считаются).
 *  · Ошибка входа: если хоть одна ПРЯМАЯ зависимость ключа — ошибка, compute не
 *    вызывается, ключ получает 'missing-input' с причиной (код и текст исходной
 *    ошибки). Так ошибка течёт вниз по графу.
 *  · get(k) для ключа, которого нет ни в значениях, ни в prev → 'missing-input'.
 *  · compute бросил исключение → 'domain' с текстом исключения.
 *  · Круг без накопителя: Гаусс–Зейдель от prev (или 0), участники по порядку
 *    ключей, до max_k |новое−старое| ≤ tol·max(|новое|,|старое|); не более maxIter
 *    проходов. Не сошлось (или получилось не-конечное) → у ВСЕХ участников
 *    'cycle-no-converge', refs = участники. Ошибка compute внутри круга → у всех
 *    участников 'missing-input' с этой причиной.
 *  · Круг через накопитель: один проход по inner без итерации; накопитель берёт
 *    prev (нет → 'missing-input' «накопитель без сохранённого значения»).
 */
export function recompute(
  steps: PlanStep[],
  compute: (key: string, get: (k: string) => Val) => Val,
  opts: RecomputeOpts = {},
): Map<string, Val> {
  const maxIter = opts.maxIter ?? 200;
  const tol = opts.tol ?? 1e-9;
  const prev = opts.prev ?? new Map<string, Val>();
  const out = new Map<string, Val>();

  let dirty: Set<string> | null = null;
  if (opts.changed) {
    const full = new Map<string, string[]>();
    const collect = (ss: PlanStep[]) => {
      for (const s of ss) {
        if (s.kind === 'single') full.set(s.key, s.deps);
        else for (const k of s.keys) full.set(k, s.deps[k]);
      }
    };
    collect(steps);
    const d = reach(reverse(full), opts.changed);
    for (const c of opts.changed) d.add(c);
    dirty = d;
  }

  const get = (k: string): Val => {
    if (out.has(k)) return out.get(k)!;
    if (prev.has(k)) return prev.get(k)!;
    return { code: 'missing-input', message: `нет значения для ${k}`, refs: [parseInstKey(k)] };
  };

  const safeCompute = (key: string, g: (k: string) => Val): Val => {
    try {
      return compute(key, g);
    } catch (e) {
      return { code: 'domain', message: `${key}: ${e instanceof Error ? e.message : String(e)}`, refs: [parseInstKey(key)] };
    }
  };

  /** первая ошибочная прямая зависимость вне множества exclude */
  const badInput = (key: string, ds: string[], exclude?: Set<string>): VarError | null => {
    for (const d of ds) {
      if (exclude?.has(d)) continue;
      const v = get(d);
      if (isVarError(v)) return inputError(key, d, v);
    }
    return null;
  };

  const runSteps = (ss: PlanStep[]) => {
    for (const s of ss) {
      if (s.kind === 'single') {
        if (dirty && !dirty.has(s.key) && prev.has(s.key)) {
          out.set(s.key, prev.get(s.key)!);
          continue;
        }
        if (s.stored) {
          out.set(
            s.key,
            prev.has(s.key)
              ? prev.get(s.key)!
              : { code: 'missing-input', message: `накопитель ${s.key} в круге без сохранённого значения`, refs: [parseInstKey(s.key)] },
          );
          continue;
        }
        const bad = badInput(s.key, s.deps);
        out.set(s.key, bad ?? safeCompute(s.key, get));
        continue;
      }
      // круг
      if (dirty && s.keys.every((k) => !dirty!.has(k) && prev.has(k))) {
        for (const k of s.keys) out.set(k, prev.get(k)!);
        continue;
      }
      if (s.viaStock) {
        runSteps(s.inner ?? []);
        continue;
      }
      runLoop(s.keys, s.deps);
    }
  };

  const runLoop = (keys: string[], ds: Record<string, string[]>) => {
    const members = new Set(keys);
    // ошибка ВНЕШНЕГО входа любого участника → у всех missing-input
    for (const k of keys) {
      const bad = badInput(k, ds[k], members);
      if (bad) {
        for (const m of keys) out.set(m, m === k ? bad : inputError(m, k, bad));
        return;
      }
    }
    const cur = new Map<string, number>();
    for (const k of keys) {
      const p = prev.get(k);
      cur.set(k, typeof p === 'number' && Number.isFinite(p) ? p : 0);
    }
    const loopGet = (k: string): Val => (members.has(k) ? cur.get(k)! : get(k));
    for (let it = 0; it < maxIter; it++) {
      let converged = true;
      for (const k of keys) {
        const v = safeCompute(k, loopGet);
        if (isVarError(v)) {
          for (const m of keys) out.set(m, m === k ? v : inputError(m, k, v));
          return;
        }
        const old = cur.get(k)!;
        if (!Number.isFinite(v)) {
          converged = false;
          it = maxIter; // не-конечное — дальше итерировать бессмысленно
          break;
        }
        if (Math.abs(v - old) > tol * Math.max(Math.abs(v), Math.abs(old))) converged = false;
        cur.set(k, v);
      }
      if (converged) {
        for (const k of keys) out.set(k, cur.get(k)!);
        return;
      }
    }
    const err: VarError = {
      code: 'cycle-no-converge',
      message: `круг ${keys.join(', ')} не сошёлся за ${maxIter} итераций`,
      refs: refsOf(keys),
    };
    for (const k of keys) out.set(k, err);
  };

  runSteps(steps);
  return out;
}
