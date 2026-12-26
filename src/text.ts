// Small text helpers: URL guessing, display-width-aware truncation and a
// single-line editor used for the URL bar and other prompts.

import type { KeyEvent } from "./input";
import { mix } from "./theme";

export const DEFAULT_SEARCH = "https://duckduckgo.com/?q=%s";

/** Turns what the user typed into a URL: a URL, a bare host, or a search. */
export function toUrl(input: string, search = DEFAULT_SEARCH): string | null {
  const s = input.trim();
  if (!s) return null;
  if (/^(localhost|\d{1,3}(\.\d{1,3}){3}|\[[0-9a-f:]+\])(:\d+)?([/?#].*)?$/i.test(s)) return `http://${s}`;
  if (/^(https?|file|about|chrome|data|view-source|ftp):/i.test(s)) return s;
  if (!/\s/.test(s) && /^[^\s/?#:]+\.[a-z][a-z0-9-]*\.?(:\d+)?([/?#].*)?$/i.test(s)) return `https://${s}`;
  if (!/\s/.test(s) && /^[a-z][a-z0-9+.-]*:\/\//i.test(s)) return s;
  return search.replace("%s", encodeURIComponent(s));
}

const segmenter = new Intl.Segmenter();

/** C0 and C1 control characters: page-supplied text must never reach the terminal as controls. */
const CONTROLS = /[\x00-\x1f\x7f-\x9f]/g;

/**
 * Splits "a b 'c d' e\\ f" into paths, honouring quotes and backslash escapes.
 * A word that is a file as typed (or with only its backslashes undone) keeps
 * its quotes. Otherwise a quote only counts where quoting starts (at a name,
 * or next to another quote) and ends; elsewhere, as in O'Brien.txt, it is
 * part of the name.
 */
export function splitPaths(s: string, isFile: (path: string) => boolean = () => false): string[] {
  const out: string[] = [];
  const closes = (i: number) => i + 1 >= s.length || /[\s/'"\\]/.test(s[i + 1]!);
  const lastClose: Record<string, number> = { "'": -1, '"': -1 };
  for (let i = 0; i < s.length; i++) if (s[i]! in lastClose && closes(i)) lastClose[s[i]!] = i;
  let cur = "";
  let quote: string | null = null;
  let any = false;
  let mayQuote = true;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!;
    if (quote) {
      if (ch === quote && closes(i)) quote = null;
      else cur += ch;
      continue;
    }
    if (!cur && !any && !/\s/.test(ch)) {
      const word = /^\S+/.exec(s.slice(i))![0];
      const escaped = /^(?:\\.|\S)+/s.exec(s.slice(i))![0];
      const plain = escaped.replace(/\\(.)/gs, "$1");
      const asTyped = isFile(word);
      if (asTyped || isFile(plain)) {
        out.push(asTyped ? word : plain);
        i += (asTyped ? word : escaped).length - 1;
        continue;
      }
    }
    if ((ch === "'" || ch === '"') && mayQuote && lastClose[ch]! > i) {
      quote = ch;
      any = true;
    } else if (ch === "\\" && i + 1 < s.length) {
      cur += s[++i];
      any = true;
      mayQuote = /['"]/.test(s[i]!);
    } else if (/\s/.test(ch)) {
      if (cur || any) out.push(cur);
      cur = "";
      any = false;
      mayQuote = true;
    } else {
      cur += ch;
      mayQuote = ch === "/";
    }
  }
  if (cur || any) out.push(cur);
  return out;
}

export function width(s: string): number {
  return Bun.stringWidth(s);
}

/** Cuts `s` to at most `max` display columns, adding an ellipsis when it had to cut. */
export function truncate(s: string, max: number): string {
  if (max <= 0) return "";
  s = s.replace(CONTROLS, " ");
  if (width(s) <= max) return s;
  let outStr = "";
  let w = 0;
  for (const { segment } of segmenter.segment(s)) {
    const sw = width(segment);
    if (w + sw > max - 1) break;
    outStr += segment;
    w += sw;
  }
  return outStr + "…";
}

/** How many cells cut-off text fades over. */
const FADE_CELLS = 3;

/**
 * Like truncate, but cut-off text ends in a fade instead of an ellipsis:
 * its last few cells shade from `from` (the text color) into `to` (the
 * background behind it), both 6-digit hex, in 24-bit color. Leaves the
 * foreground set to `from`. Text that fits comes back as is; text cut
 * where there is no letter to fade (an emoji, a gap) keeps the ellipsis.
 */
export function fade(s: string, max: number, from: string, to: string): string {
  if (max <= 0) return "";
  s = s.replace(CONTROLS, " ");
  if (width(s) <= max) return s;
  // Only blanks cut off: nothing is missing.
  const seen = s.trimEnd();
  if (width(seen) <= max) return seen + " ".repeat(max - width(seen));
  const cells: string[] = [];
  let w = 0;
  for (const { segment } of segmenter.segment(s)) {
    const sw = width(segment);
    if (w + sw > max) break;
    cells.push(segment);
    w += sw;
  }
  // Fade letters, not the blank a cut can end on.
  const kept = cells.length;
  while (cells.length && !cells.at(-1)!.trim()) cells.pop();
  // No letter at the cut to fade: it's in a gap (between columns), or there's
  // room for none, or it's an emoji, drawn in its own colors whatever the text's.
  if (!cells.length || kept - cells.length > 1 || /\p{Emoji_Presentation}|\uFE0F/u.test(cells.at(-1)!)) return truncate(s, max);
  // The last FADE_CELLS columns (fewer letters when they're wide); the first letter stays readable.
  let n = 0;
  for (let tw = 0; n < cells.length - 1 && tw < FADE_CELLS; n++) tw += width(cells[cells.length - 1 - n]!);
  n = Math.max(n, 1);
  const head = cells.slice(0, cells.length - n).join("");
  const tail = cells.slice(cells.length - n).map((c, i) => fgHex(mix(from, to, (i + 1) / (n + 1))) + c);
  return head + tail.join("") + fgHex(from);
}

/** fade(), padded to exactly `n` display columns. */
export function fadeFit(s: string, n: number, from: string, to: string): string {
  const t = fade(s, n, from, to);
  return t + " ".repeat(Math.max(0, n - width(t)));
}

const fgHex = (c: string) => `\x1b[38;2;${[0, 2, 4].map((i) => parseInt(c.slice(i, i + 2), 16)).join(";")}m`;

/** Truncates or pads `s` to exactly `n` display columns. */
export function fit(s: string, n: number): string {
  const t = truncate(s, n);
  return t + " ".repeat(Math.max(0, n - width(t)));
}

export class LineEdit {
  cursor: number;
  selectAll: boolean;

  constructor(
    public text: string,
    selectAll = true,
  ) {
    this.cursor = text.length;
    this.selectAll = selectAll && text.length > 0;
  }

  insert(s: string): void {
    const clean = s.replace(/[\r\n\t]+/g, " ").replace(CONTROLS, "");
    if (this.selectAll) {
      this.text = "";
      this.cursor = 0;
      this.selectAll = false;
    }
    this.text = this.text.slice(0, this.cursor) + clean + this.text.slice(this.cursor);
    this.cursor += clean.length;
  }

  /**
   * Inserts pasted text. If that joins the text after it into one grapheme (a
   * joiner between two emoji), the cursor goes after it. Not so for typed
   * text: it comes a code point at a time, and the next may belong in between.
   */
  paste(s: string): void {
    this.insert(s);
    this.cursor = this.boundaryFrom(this.cursor);
  }

  /** The first grapheme boundary at or after `i`. */
  private boundaryFrom(i: number): number {
    for (const { index } of segmenter.segment(this.text)) {
      if (index >= i) return index;
    }
    return this.text.length;
  }

  private prevBoundary(): number {
    let prev = 0;
    for (const { index } of segmenter.segment(this.text)) {
      if (index >= this.cursor) break;
      prev = index;
    }
    return prev;
  }

  private nextBoundary(): number {
    return this.boundaryFrom(this.cursor + 1);
  }

  private wordLeft(): number {
    let i = this.cursor;
    while (i > 0 && /\s/.test(this.text[i - 1]!)) i--;
    while (i > 0 && !/[\s/.?=&:#-]/.test(this.text[i - 1]!)) i--;
    return i === this.cursor && i > 0 ? i - 1 : i;
  }

  private wordRight(): number {
    let i = this.cursor;
    while (i < this.text.length && /[\s/.?=&:#-]/.test(this.text[i]!)) i++;
    while (i < this.text.length && !/[\s/.?=&:#-]/.test(this.text[i]!)) i++;
    return i;
  }

  /** Handles a key press; returns "submit", "cancel" or null. */
  key(ev: KeyEvent): "submit" | "cancel" | null {
    if (ev.event === "release") return null;
    const { ctrl, alt } = ev.mods;
    const k = ev.key;
    const hadSelection = this.selectAll;
    const clearSel = () => (this.selectAll = false);

    if (k === "Enter") return "submit";
    if (k === "Escape") return "cancel";

    if (hadSelection && (k === "Backspace" || k === "Delete" || (ctrl && (k === "u" || k === "k")))) {
      this.text = "";
      this.cursor = 0;
      clearSel();
      return null;
    }
    if (k === "ArrowLeft") {
      clearSel();
      this.cursor = ctrl || alt ? this.wordLeft() : hadSelection ? 0 : this.prevBoundary();
    } else if (k === "ArrowRight") {
      clearSel();
      this.cursor = ctrl || alt ? this.wordRight() : this.nextBoundary();
    } else if (k === "Home" || (ctrl && k === "a")) {
      clearSel();
      this.cursor = 0;
    } else if (k === "End" || (ctrl && k === "e")) {
      clearSel();
      this.cursor = this.text.length;
    } else if (k === "Backspace") {
      const to = ctrl || alt ? this.wordLeft() : this.prevBoundary();
      this.text = this.text.slice(0, to) + this.text.slice(this.cursor);
      this.cursor = to;
    } else if (k === "Delete" || (ctrl && k === "d")) {
      const to = this.nextBoundary();
      this.text = this.text.slice(0, this.cursor) + this.text.slice(to);
    } else if (ctrl && k === "u") {
      this.text = this.text.slice(this.cursor);
      this.cursor = 0;
    } else if (ctrl && k === "k") {
      this.text = this.text.slice(0, this.cursor);
    } else if (ev.text && !ctrl && !alt && !ev.mods.meta) {
      this.insert(ev.text);
    }
    return null;
  }

  /**
   * The visible slice for a field `n` columns wide, and where the cursor sits
   * in it (0-based column).
   */
  view(n: number): { text: string; cursorCol: number } {
    if (n <= 0) return { text: "", cursorCol: 0 };
    const before = this.text.slice(0, this.cursor);
    const after = this.text.slice(this.cursor);
    let shownBefore = before;
    while (width(shownBefore) > n - 1) {
      // Scroll by whole graphemes: a cut inside one would show half a character.
      const cut = segmenter.segment(shownBefore).containing(Math.ceil(shownBefore.length / 8) - 1)!;
      shownBefore = shownBefore.slice(cut.index + cut.segment.length);
    }
    const cursorCol = width(shownBefore);
    const shown = truncate(shownBefore + after, n);
    return { text: shown, cursorCol };
  }
}
