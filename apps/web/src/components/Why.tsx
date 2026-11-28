/**
 * "ⓘ why" — an explanation collapsed by default.
 *
 * WHY. Measured on a live screen: the sandbox's right column was 23 panels,
 * **8116 px in a 914 window**, i.e. almost nine screens of scrolling, and 6465
 * characters of explanatory prose. The prose is needed — the trainer teaches, it
 * does not only compute — but it must not stand between a person and a number.
 *
 * A BOUNDARY THAT MUST NOT BE CROSSED. ONLY explanations may be collapsed: "why it
 * is computed this way", "where the formula comes from", "what this threatens in
 * general". Numbers, verdicts and warnings always stay in view — the `Panel.tsx`
 * rule applies here too: "a warning you have to scroll to is not a warning", and
 * one hidden behind a click even less so.
 */
import type { ReactNode } from 'react';

export function Why({ children, label = 'зачем это' }: {
  children: ReactNode;
  /** a short label next to the triangle: the more specific, the fewer needless clicks */
  label?: string;
}): JSX.Element {
  return (
    <details style={{ marginTop: 4, fontSize: 'var(--t-note)' }}>
      <summary style={{ cursor: 'pointer', color: 'var(--ink-2)' }}>ⓘ {label}</summary>
      <div className="note muted" style={{ marginTop: 4 }}>{children}</div>
    </details>
  );
}

/**
 * The VISIBLE part of the markup: everything NOT hidden under "ⓘ".
 *
 * Why. `<details>` keeps its content in the DOM and in a static render, so a
 * `toContain` check on `renderToStaticMarkup(...)` is equally green when the
 * line is in view and when it is behind a click. Because of that blindness the
 * series resolution, the bucket count and the denominator of a green law
 * slipped under ⓘ unnoticed, and the mutation "collapse the breakdown of ANY
 * law, including a failed one" survived the whole suite.
 *
 * Locks that check VISIBILITY must look at this text, not at the full markup.
 */
export function visibleMarkup(html: string): string {
  /*
   * <details> is cut out whole together with its content; summary goes too — it
   * is only the "ⓘ …" label, not something we count as shown.
   *
   * A single non-greedy replace BREAKS ON NESTING — `[\s\S]*?` closes on the FIRST
   * `</details>`, and text hidden under the OUTER block was declared visible.
   * There is no nesting among the components now, but a checking tool must not
   * depend on none appearing. We cut the INNER block and repeat while there is
   * something to cut.
   */
  const inner = /<details\b[^>]*>(?:(?!<details\b)[\s\S])*?<\/details>/;
  /* The safety limit used to be the CONSTANT 100, and on the 101st block the helper
     SILENTLY stopped cutting — the earlier global replace had no such ceiling,
     so the nesting fix introduced a new hole. The limit is taken from the number
     of blocks themselves: the loop cannot run more often than there are blocks,
     and the ceiling stops being an invented number. */
  let out = html;
  const guard = (html.match(/<details\b/g)?.length ?? 0) + 1;
  for (let i = 0; i < guard && inner.test(out); i++) out = out.replace(inner, ' ');
  return out;
}

/**
 * Elements without a closing tag — they must not be pushed onto the nesting stack.
 */
const VOID_TAGS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input',
  'link', 'meta', 'param', 'source', 'track', 'wbr',
]);

/** Whether an element is hidden: the boolean `hidden` or a `style` with `display:none` / `visibility:hidden`. */
function attrsSayHidden(attrs: string): boolean {
  // `aria-hidden` does NOT count: such an element is visible on screen, it is hidden from
  // a screen reader. So the anchor is the start of an attribute, not a substring match.
  if (/(^|\s)hidden(\s|=|$)/i.test(attrs)) return true;
  const st = /(^|\s)style\s*=\s*("([^"]*)"|'([^']*)')/i.exec(attrs);
  const css = st === null ? '' : (st[3] ?? st[4] ?? '');
  return /display\s*:\s*none/i.test(css) || /visibility\s*:\s*hidden/i.test(css);
}

/**
 * CUTS OUT HIDDEN SUBTREES (`hidden`, `display:none`, `visibility:hidden`).
 *
 * Measured: the mutation "show the interval inside
 * `<span hidden style={{display:'none'}}>`" survived ALL FIVE screen tests of the
 * verdict line. `visibleMarkup` cuts only `<details>`, and the tag stripping in
 * `visibleText` threw away the attributes — and with them the sign that the text
 * is not shown. So the "visible text" tool counted as visible a text that is
 * physically not on screen: the same hole as with `title`, from the other side.
 *
 * Parsing goes tag by tag with a nesting stack, not by a regex: a regex has no
 * way to find the MATCHING closing tag, and on `<span hidden><span>…</span>x</span>`
 * it would cut the wrong thing. A `>` inside an attribute value is handled — the
 * tag end is searched with regard to quotes (the same pitfall as in `visibleText` below).
 */
export function stripHidden(html: string): string {
  let out = '';
  let i = 0;
  const stack: string[] = [];
  /** stack depth at which the hidden subtree started; null — nothing is being hidden */
  let hideAt: number | null = null;

  while (i < html.length) {
    const lt = html.indexOf('<', i);
    if (lt < 0) {
      if (hideAt === null) out += html.slice(i);
      break;
    }
    if (hideAt === null) out += html.slice(i, lt);

    let j = lt + 1;
    let quote: string | null = null;
    while (j < html.length) {
      const ch = html[j]!;
      if (quote !== null) {
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'") quote = ch;
      else if (ch === '>') break;
      j++;
    }
    const raw = html.slice(lt, Math.min(j + 1, html.length));
    const m = /^<\s*(\/?)\s*([a-zA-Z][\w:-]*)([\s\S]*?)>$/.exec(raw);
    if (m === null) {
      if (hideAt === null) out += raw;
      i = j + 1;
      continue;
    }
    const isClose = m[1] === '/';
    const name = m[2]!.toLowerCase();
    const attrs = m[3] ?? '';

    if (isClose) {
      const idx = stack.lastIndexOf(name);
      if (idx >= 0) {
        stack.length = idx;
        if (hideAt !== null && stack.length <= hideAt) {
          hideAt = null;
          i = j + 1;
          continue;
        }
      }
      if (hideAt === null) out += raw;
      i = j + 1;
      continue;
    }

    const selfClose = /\/\s*>$/.test(raw) || VOID_TAGS.has(name);
    if (hideAt === null && attrsSayHidden(attrs)) {
      if (!selfClose) {
        hideAt = stack.length;
        stack.push(name);
      }
      i = j + 1;
      continue; // the hidden tag itself does not reach the screen either
    }
    if (!selfClose) stack.push(name);
    if (hideAt === null) out += raw;
    i = j + 1;
  }
  return out;
}

/**
 * VISIBLE TEXT: `visibleMarkup` plus stripping of the tags together with their attributes.
 *
 * Why a SECOND tool was needed. `visibleMarkup` cuts only `<details>`, while text
 * also lives in attributes — `title`, `aria-label`, `data-*`. Measured: the lock
 * "the reason for the ban is visible on screen" stayed GREEN under the mutation
 * "do not print reasons at all", because the same string stood in the button's
 * `title`; that mutation was the only survivor of sixteen. A hover hint is not
 * on-screen text: it is seen neither by touch, nor from a keyboard, nor on a phone.
 *
 * Locks on what a person will READ look here. `visibleMarkup` stays for checks
 * about collapsing, where attributes do matter (`data-testid`).
 */
export function visibleText(html: string): string {
  /*
   * `replace(/<[^>]*>/g, ' ')` BREAKS ON A `>` INSIDE AN ATTRIBUTE VALUE — a button
   * whose `title` contains " > " gave visible text made of the tail of the hint,
   * i.e. the hint leaked as on-screen text. Such a byte does not come through
   * React (it escapes `>` as `&gt;`), but `collapse-boundary.test.ts` feeds this
   * tool hand-written markup, and a checking tool must not lie on any input.
   *
   * So tags are removed by a quote-aware parse, not by a regex.
   */
  const src = stripHidden(visibleMarkup(html));
  let out = '';
  let quote: string | null = null;
  let inTag = false;
  for (const ch of src) {
    if (!inTag) {
      if (ch === '<') { inTag = true; out += ' '; } else out += ch;
      continue;
    }
    if (quote !== null) { if (ch === quote) quote = null; continue; }
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    if (ch === '>') inTag = false;
  }
  return out;
}
