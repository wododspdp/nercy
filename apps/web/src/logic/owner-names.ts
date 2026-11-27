/**
 * Finds people's names in the text of the owner page — not by the exact label but by the WORDS of the label:
 * Russian case forms («Анне», «Петровой»), the surname alone, initials («А. Петрова», «Петрова А. В.»), Latin script ("Anna",
 * "Petrova"), a name inside another name («Отдел Анны»). No external libraries: the stem of a word is obtained by cutting Russian
 * inflectional endings (and Latin ones after transliteration); a match is equal stems or a common prefix of ≥ 4 letters with a tail of ≤ 2.
 *
 * A label word that occurs in step/process names (e.g. "Master", "Mechanic") is "weak": by itself it does not count as a name,
 * only next to a strong word or together with other words of the same label ("Mechanic 3"). Numbers of a label also count
 * only in combination; a lowercase label word is weak too. A word of the text must start with a capital letter (names are capitalized; a lowercase "mechanic" is not a name).
 */

const CYR_END = ['ами', 'ями', 'ого', 'его', 'ому', 'ему', 'ыми', 'ими', 'ым', 'им', 'ою', 'ею', 'ой', 'ей', 'ом', 'ем', 'ам', 'ям', 'ах', 'ях', 'ов', 'ев', 'ую', 'юю', 'ая', 'яя', 'ий', 'ый', 'ое', 'ее', 'а', 'я', 'у', 'ю', 'е', 'ы', 'и', 'о', 'ь', 'й'];
const LAT_END = ['oy', 'oi', 'ey', 'ei', 'ya', 'ia', 'yu', 'iu', 'ym', 'im', 'om', 'em', 'a', 'y', 'u', 'e', 'i', 'o'];
const MIN_STEM = 2;
const ENDS = new Set([...CYR_END, ...LAT_END, 'ов', 'ев', 'ин', 'ын', 'ov', 'ev', 'in']);

const isCyr = (w: string): boolean => /^[\p{Script=Cyrillic}]+$/u.test(w);
const isNum = (w: string): boolean => /^\p{N}+$/u.test(w);

/** Stem of a word: lower case, ё → е, the longest ending cut off (the stem is at least 2 letters long). */
export function nameStem(w: string): string {
  const l = w.toLowerCase().replace(/ё/g, 'е');
  if (isNum(l)) return l;
  const ends = isCyr(l) ? CYR_END : LAT_END;
  for (const e of ends) if (l.endsWith(e) && l.length - e.length >= MIN_STEM) return l.slice(0, -e.length);
  return l;
}

const TR1: Record<string, string> = { а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'kh', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'shch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya' };
const TR2: Record<string, string> = { ...TR1, й: 'i', х: 'h', ц: 'c', щ: 'sch', ю: 'iu', я: 'ia', ж: 'j' };
const tr = (s: string, t: Record<string, string>): string => [...s].map((c) => t[c] ?? c).join('');

/** Latin stems of a Cyrillic word (two common transliterations). */
export function latinStems(w: string): string[] {
  const l = w.toLowerCase().replace(/ё/g, 'е');
  if (!isCyr(l)) return [];
  return [...new Set([tr(l, TR1), tr(l, TR2)].map(nameStem))];
}

const near = (a: string, b: string): boolean => {
  if (a === b) return a.length >= MIN_STEM;
  const [s, l] = a.length <= b.length ? [a, b] : [b, a];
  // a common prefix of ≥ 4 letters where the tail is an ending («петр» ~ «петров»), not another word («марин» ≁ «маринад»)
  return s.length >= 4 && l.startsWith(s) && l.length - s.length <= 2 && ENDS.has(l.slice(s.length));
};

interface Tok { stem: string; lat: string[]; num: boolean; weak: boolean; low: boolean }
export interface NameEntry { key: string; label: string; extra?: string[] }
export interface NameSpan { start: number; end: number; key: string }

const words = (s: string): string[] => s.match(/[\p{L}]+|\p{N}+/gu) ?? [];

/**
 * Name matcher. `entries` — people (key — id, label — the label, extra — other labels: a contractor's counterparty);
 * `common` — business texts (step names, the process name): their words are weak in labels.
 */
export function namesMatcher(entries: readonly NameEntry[], common: readonly string[] = []): { spans: (text: string) => NameSpan[]; has: (text: string) => boolean } {
  const commonStems = new Set(common.flatMap(words).filter((w) => !isNum(w)).map(nameStem));
  const people = entries.map((e) => {
    const all = [e.label, ...(e.extra ?? [])].map((x) => x.trim()).filter((x) => x.length >= 2);
    const toks: Tok[] = [];
    for (const w of all.flatMap(words)) {
      if (!isNum(w) && w.length < 2) continue;
      const stem = nameStem(w);
      toks.push({ stem, lat: latinStems(w), num: isNum(w), weak: isNum(w) || commonStems.has(stem) || !/^\p{Lu}/u.test(w), low: !isNum(w) && !/^\p{Lu}/u.test(w) });
    }
    return { key: e.key, toks, count: all.length > 0 ? words(all[0]!).length : 0 };
  }).filter((p) => p.toks.length > 0);
  /** which tokens of which people matched the word */
  const hitsOf = (w: string): Array<{ key: string; weak: boolean; tok: number }> => {
    const out: Array<{ key: string; weak: boolean; tok: number }> = [];
    const num = isNum(w);
    // a lowercase word of the text matches only a lowercase label word; it is weak and counts only in combination
    const low = !num && !/^\p{Lu}/u.test(w);
    const st = nameStem(w);
    for (const p of people) {
      p.toks.forEach((t, i) => {
        if (low && !t.low) return;
        const ok = t.num ? num && t.stem === st : !num && (near(t.stem, st) || t.lat.some((x) => near(x, st)));
        if (ok) out.push({ key: p.key, weak: t.weak, tok: i });
      });
    }
    return out;
  };
  const spans = (text: string): NameSpan[] => {
    const toks = [...text.matchAll(/[\p{L}]+|\p{N}+/gu)].map((m) => ({ w: m[0], start: m.index!, end: m.index! + m[0].length, hits: hitsOf(m[0]) }));
    const out: NameSpan[] = [];
    let i = 0;
    while (i < toks.length) {
      if (toks[i]!.hits.length === 0) { i++; continue; }
      // consecutive matched words (only spaces/a hyphen between them) are one person
      let j = i;
      while (j + 1 < toks.length && toks[j + 1]!.hits.length > 0 && /^[\s-]*$/u.test(text.slice(toks[j]!.end, toks[j + 1]!.start))) j++;
      const run = toks.slice(i, j + 1);
      const score = new Map<string, { strong: number; all: Set<number> }>();
      for (const t of run) for (const h of t.hits) {
        const s = score.get(h.key) ?? { strong: 0, all: new Set<number>() };
        if (!h.weak) s.strong++;
        s.all.add(h.tok);
        score.set(h.key, s);
      }
      let best: string | null = null; let bestN = -1; let bestExact = false;
      for (const p of people) {
        const s = score.get(p.key);
        if (s === undefined) continue;
        // weak words count only in combination: a strong word or ≥ 2 words of the label
        if (s.strong === 0 && s.all.size < 2) continue;
        const n = s.all.size; const exact = n === p.count;
        if (n > bestN || (n === bestN && exact && !bestExact)) { best = p.key; bestN = n; bestExact = exact; }
      }
      if (best !== null) {
        let start = run[0]!.start; let end = run[run.length - 1]!.end;
        // initials: «А. Петрова», «А.В. Петрова», «Петрова А.», «Петрова А. В.»
        const before = /(?:\p{Lu}\.\s?){1,2}\s*$/u.exec(text.slice(Math.max(0, start - 8), start));
        if (before !== null) start -= before[0].length;
        const after = /^\s(?:\p{Lu}\.\s?){1,2}/u.exec(text.slice(end, end + 8));
        if (after !== null) end += after[0].replace(/\s$/u, '').length;
        out.push({ start, end, key: best });
      }
      i = j + 1;
    }
    return out;
  };
  return { spans, has: (text: string) => spans(text).length > 0 };
}

/** Replaces the found names: span → `to(key)`. */
export function replaceNames(text: string, spans: readonly NameSpan[], to: (key: string) => string): string {
  let s = text;
  for (const sp of [...spans].sort((a, b) => b.start - a.start)) s = s.slice(0, sp.start) + to(sp.key) + s.slice(sp.end);
  return s;
}
