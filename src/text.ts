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

/** Between a title and the part of its URL that tells it apart. */
const TITLE_SEP = " · ";
/** Columns of the title kept before a long distinguishing part is cut instead. */
const MIN_TITLE = 8;

/**
 * Parts of a URL that can tell it apart: host (and its labels), port and path segments first,
 * then query, fragment and scheme. `whole` is the URL as shown, `id` the URL itself.
 */
function urlParts(url: string): { parts: string[]; extra: string[]; whole: string; id: string } {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return { parts: [], extra: [], whole: "", id: "" };
  }
  const clean = (s: string) => {
    try {
      s = decodeURIComponent(s);
    } catch {}
    return s.replace(CONTROLS, "");
  };
  const host = u.hostname.replace(/^www\./, "");
  const parts: string[] = [host, u.hostname];
  // A name's labels (not the top-level one): "eu" in eu.example.com.
  if (!/^[\d.]+$|^\[/.test(host)) parts.push(...host.split(".").slice(0, -1));
  if (u.port) parts.push(`:${u.port}`, `${host}:${u.port}`);
  // (What follows data: or blob: is no path: one part, and maybe megabytes of it.)
  const isPath = u.pathname.startsWith("/");
  const path = isPath ? u.pathname : ends(u.pathname);
  for (const seg of isPath ? path.split("/") : [path]) parts.push(clean(seg));
  const whole = clean(u.host + path + u.search + u.hash);
  // (A bare "?" or "#", as an href="#" link leaves, makes no other page.)
  const id = `${u.protocol}//${u.host}${u.pathname}${u.search}${u.hash}`;
  return { parts: parts.filter(Boolean), extra: [clean(u.search), clean(u.hash), u.protocol].filter(Boolean), whole, id };
}

/**
 * The fewest of a URL's parts that together no other URL has, as in the URL ("me/termium",
 * when others have one or the other): each time the part that rules out most of those left,
 * the shortest of equals, `extra` (its last: the scheme) after `parts`. Empty if even all of
 * them don't tell it apart.
 */
function partsTogether(parts: string[], extra: string[], others: Set<string>[]): string {
  const shortest = (ps: string[]) => [...new Set(ps)].sort((a, b) => width(ends(a)) - width(ends(b)));
  const choices = [...shortest(parts), ...shortest(extra)];
  const picked: string[] = [];
  while (others.length) {
    let best = "";
    let left = others;
    for (const p of choices) {
      const rest = others.filter((o) => o.has(p));
      if (rest.length < left.length) [best, left] = [p, rest];
    }
    if (!best) return "";
    picked.push(best);
    others = left;
  }
  const scheme = picked.find((p) => p === extra[extra.length - 1]);
  const rest = [...new Set([...parts, ...extra])].filter((p) => p !== scheme && picked.includes(p));
  return (scheme ? scheme + "//" : "") + rest.reduce((s, p) => s + (s && !/^[:?#]/.test(p) ? "/" : "") + p, "");
}

/** A long string's start and end: all that can show in a tab (a data: URL can be megabytes). */
const ends = (s: string) => (s.length > 400 ? s.slice(0, 200) + s.slice(-200) : s);

/** Where `s` first differs from the one of `others` most like it, or the start of the word there. */
function differsAt(s: string, others: string[]): number {
  let at = 0;
  for (const o of others) {
    let i = 0;
    while (i < s.length && s[i] === o[i]) i++;
    if (o !== s) at = Math.max(at, i);
  }
  const word = /[\p{L}\p{N}]{0,6}$/u.exec(s.slice(0, at).slice(-6))![0];
  return at - (word.length < 6 ? word.length : 0);
}

/**
 * `title · suffix` in at most `max` columns; the title gives way first, down to MIN_TITLE.
 * A suffix still too long shows its start, its end (`keepEnd`), or what's `at` that index.
 */
function withSuffix(title: string, suffix: string, max: number, keepEnd: boolean, at?: number): string {
  if (at !== undefined) {
    // Shown from `at` on, unless that's in view from the start or with the end kept.
    const room = max - width(TITLE_SEP) - Math.min(width(title.replace(CONTROLS, " ")), MIN_TITLE);
    keepEnd = width(suffix.slice(0, at + 1).slice(0, 200)) > room - 1;
    if (keepEnd && width(suffix.slice(at, at + 200)) > room - 1) {
      suffix = "…" + suffix.slice(at, at + 200);
      keepEnd = false;
    }
  }
  suffix = ends(suffix);
  const tw = width(title.replace(CONTROLS, " "));
  const titleRoom = Math.max(Math.min(tw, MIN_TITLE), max - width(TITLE_SEP) - width(suffix));
  const suffixRoom = max - width(TITLE_SEP) - titleRoom;
  if (suffixRoom < Math.min(2, width(suffix))) return truncate(title, max);
  let tail = suffix;
  if (width(suffix) > suffixRoom) {
    if (!keepEnd) tail = truncate(suffix, suffixRoom);
    else {
      const segs = [...segmenter.segment(suffix)].map((s) => s.segment);
      tail = "";
      while (segs.length && width(segs[segs.length - 1]! + tail) <= suffixRoom - 1) tail = segs.pop()! + tail;
      tail = "…" + tail;
    }
  }
  return truncate(title, titleRoom).replace(/\s+…$/, "…") + TITLE_SEP + tail;
}

/**
 * Labels for a row of tabs whose titles are cut to `max` columns. Tabs that
 * would look the same get the shortest part of their URL that no other of
 * them has (host, port or path segment; else query or fragment; else a few
 * of these together; else the whole URL), after a " · ", all within `max` columns. If cutting that part
 * makes two labels (or a label and another tab's title) look the same, the
 * part's end or another part is shown instead. Every other title comes back
 * unchanged; tabs on the very same URL can't be told apart by it.
 */
export function distinctTitles(tabs: readonly { title: string; url: string }[], max: number): string[] {
  const out = tabs.map((t) => t.title);
  const key = (s: string) => truncate(s, max);
  const groups = new Map<string, number[]>();
  tabs.forEach((t, i) => groups.set(key(t.title), [...(groups.get(key(t.title)) ?? []), i]));
  /** The URL of each tab in a group (see urlParts). */
  const ids: string[] = [];
  // Each disambiguated tab's labels, best first.
  const options = new Map<number, string[]>();
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const info = group.map((i) => urlParts(tabs[i]!.url));
    group.forEach((i, k) => (ids[i] = info[k]!.id));
    group.forEach((i, k) => {
      const mine = info[k]!;
      const others = info.filter((o) => o.id !== mine.id);
      if (!mine.whole || !others.length) return;
      const taken = new Set(others.flatMap((o) => [...o.parts, ...o.extra]));
      const byWidth = (ps: string[]) => ps.filter((p) => !taken.has(p)).sort((a, b) => width(ends(a)) - width(ends(b)));
      const title = tabs[i]!.title;
      const single = [...byWidth(mine.parts), ...byWidth(mine.extra)];
      const together = single.length ? "" : partsTogether(mine.parts, mine.extra, others.map((o) => new Set([...o.parts, ...o.extra])));
      const theirs = (p: string) => others.flatMap((o) => [...o.parts, ...o.extra]);
      const labels = (together ? [together] : single).flatMap((p) => [
        withSuffix(title, p, max, false, p === together ? 0 : differsAt(p, theirs(p))),
        withSuffix(title, p, max, false),
        withSuffix(title, p, max, true),
      ]);
      const wholeAt = differsAt(mine.whole, others.map((o) => o.whole));
      labels.push(withSuffix(title, mine.whole, max, true), withSuffix(title, mine.whole, max, false, wholeAt), withSuffix(title, mine.whole, max, false));
      labels.push(withSuffix(title, `${mine.extra[mine.extra.length - 1]}//${mine.whole}`, max, false));
      options.set(i, [...new Set(labels)]);
      out[i] = labels[0]!;
    });
  }
  // Labels that still look alike (a part cut short, or another tab's title)
  // move on: together to the first step where all look different, else each
  // to its first label that no other tab shows. Again until nothing changes.
  for (let pass = 0, changed = true; changed && pass < tabs.length; pass++) {
    changed = false;
    const clashes = new Map<string, number[]>();
    out.forEach((o, i) => clashes.set(key(o), [...(clashes.get(key(o)) ?? []), i]));
    for (const clash of clashes.values()) {
      // Tabs on one URL can't differ: they move as one.
      const movers = clash.filter((i, k) => options.has(i) && clash.findIndex((j) => options.has(j) && ids[j] === ids[i]) === k);
      if (new Set(clash.map((i) => (options.has(i) ? ids[i] : i))).size < 2 || !movers.length) continue;
      const taken = new Set(out.filter((_, i) => !clash.includes(i) || !options.has(i)).map(key));
      const steps = Math.max(...movers.map((i) => options.get(i)!.length));
      let next: string[] | undefined;
      for (let step = 1; step < steps && !next; step++) {
        const labels = movers.map((i) => options.get(i)![Math.min(step, options.get(i)!.length - 1)]!);
        const keys = labels.map(key);
        if (new Set(keys).size === keys.length && !keys.some((k) => taken.has(k))) next = labels;
      }
      if (!next) {
        // The tab with the fewest labels left picks first.
        const free = (i: number) => options.get(i)!.filter((l) => !taken.has(key(l))).length;
        const picks = new Map<number, string>();
        for (const i of [...movers].sort((a, b) => free(a) - free(b))) {
          const pick = options.get(i)!.find((l) => !taken.has(key(l))) ?? out[i]!;
          taken.add(key(pick));
          picks.set(i, pick);
        }
        next = movers.map((i) => picks.get(i)!);
      }
      clash.forEach((i) => {
        const m = movers.findIndex((j) => ids[j] === ids[i]);
        if (m < 0 || !options.has(i) || out[i] === next[m]) return;
        out[i] = next[m]!;
        changed = true;
      });
    }
  }
  return out;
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
