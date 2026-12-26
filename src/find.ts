// Find in page: the scripts termium runs in a page to find text, highlight
// the matches and say where they are (for the find bar's count and the
// scrollbar's landmarks).

/** Highlight names (the CSS Custom Highlight API: nothing is added to the page's DOM). */
const ALL = "termium-find";
const CURRENT = "termium-find-current";

/** At most this many matches are found (the count then reads "N+"). */
export const FIND_LIMIT = 10000;

/** How the highlights look. */
const STYLE = `::highlight(${ALL}) { background-color: #f9e2af; color: #11111b; } ::highlight(${CURRENT}) { background-color: #fab387; color: #11111b; }`;

/** Which match becomes the current one (see findScript). */
export type FindMode = "near" | "goto" | "keep" | "settle";

/** What a find in the page answers. */
export interface FindResult {
  /** Matches found (at most FIND_LIMIT). */
  total: number;
  /** The current match (0-based), -1 if none. */
  index: number;
  /** Each match's document position (CSS px from the top), in document order. */
  ys: number[];
}

/**
 * The regular expression (matched ignoring case) that finds `query`: literal
 * text, but any run of white space matches any other (a page's source lines
 * break anywhere).
 */
export function findPattern(query: string): string {
  return query.split(/\s+/).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("\\s+");
}

/**
 * An expression that finds `query` in the page's document (case-insensitive,
 * within a block, rendered text only; not in frames), highlights every match and
 * the current one, and returns a FindResult. The current match is:
 * - "near": the first one at or below the top of the viewport (as you type);
 * - "goto": match `index` (wrapping around), scrolled into view if it isn't;
 * - "keep": the same match again (or match `index`), without scrolling (the layout changed);
 * - "settle": the same, scrolled into view again if the layout moved it out of it.
 * Meant for termium's isolated world: a page may have its own Highlight or scrollY.
 */
export function findScript(query: string, mode: FindMode, index = 0): string {
  const pattern = findPattern(query);
  return `(() => {
  const reg = CSS.highlights;
  const out = { total: 0, index: -1, ys: [] };
  const q = ${JSON.stringify(query)};
  if (!reg || !q) { reg?.delete(${JSON.stringify(ALL)}); reg?.delete(${JSON.stringify(CURRENT)}); return out; }
  // A constructed stylesheet, which a page's Content-Security-Policy can't
  // block and which adds no element to the page.
  try {
    if (!document.adoptedStyleSheets.some((s) => s.cssRules[0]?.selectorText === "::highlight(${ALL})")) {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(${JSON.stringify(STYLE)});
      document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
    }
  } catch {}
  const re = new RegExp(${JSON.stringify(pattern)}, "gi");
  const skip = /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|TEXTAREA|SELECT|OPTION)$/;
  const ranges = [];
  const tops = [];
  // Each element's block (the nearest one that isn't inline), whether its own
  // text shows (shown, on), and whether its box does (around: a closed
  // <details> shows its summary, but none of the rest).
  const infos = new Map();
  const info = (e) => {
    let v = infos.get(e);
    if (!v) {
      const s = getComputedStyle(e);
      const p = e.parentElement;
      const up = p ? info(p) : { block: e, on: true, around: true };
      const summary = e.tagName === "SUMMARY" && p?.tagName === "DETAILS" && p.querySelector(":scope > summary") === e;
      const around = (summary ? up.around : up.on) && s.display !== "none" && s.contentVisibility !== "hidden" && !skip.test(e.tagName);
      v = {
        block: s.display === "inline" || s.display === "contents" ? up.block : e,
        around,
        on: around && !(e.tagName === "DETAILS" && !e.open),
        shown: s.visibility === "visible",
      };
      infos.set(e, v);
    }
    return v;
  };
  // The text of one block, as its text nodes and where each starts in it:
  // a match may run across them (part of it in bold, or a link).
  let nodes = [], starts = [], text = "", block = null;
  const search = () => {
    let k = 0;
    re.lastIndex = 0;
    for (let m; ranges.length < ${FIND_LIMIT} && (m = re.exec(text)); ) {
      while (k + 1 < nodes.length && starts[k + 1] <= m.index) k++;
      const end = m.index + m[0].length;
      let l = k;
      while (l + 1 < nodes.length && starts[l + 1] < end) l++;
      const r = new Range();
      r.setStart(nodes[k], m.index - starts[k]);
      r.setEnd(nodes[l], end - starts[l]);
      const rect = r.getBoundingClientRect();
      if (!rect.width && !rect.height) continue; // not rendered
      ranges.push(r);
      tops.push(rect.top);
    }
    nodes = []; starts = []; text = "";
  };
  const walker = document.createTreeWalker(document.body || document.documentElement, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  for (let n; ranges.length < ${FIND_LIMIT} && (n = walker.nextNode()); ) {
    if (n.nodeType !== 3) {
      if (/^(BR|HR|IMG|INPUT)$/.test(n.tagName)) search(); // text isn't joined across these
      continue;
    }
    const at = n.parentElement && info(n.parentElement);
    if (at && !(at.on && at.shown)) continue;
    if (at && at.block !== block) { search(); block = at.block; }
    nodes.push(n);
    starts.push(text.length);
    text += n.data;
  }
  search();
  if (!ranges.length) { reg.delete(${JSON.stringify(ALL)}); reg.delete(${JSON.stringify(CURRENT)}); return out; }
  const mode = ${JSON.stringify(mode)};
  const n = ranges.length;
  // The current match as it was, if it's still there (matches may have come or gone before it).
  const was = mode === "keep" || mode === "settle" ? [...(reg.get(${JSON.stringify(CURRENT)}) ?? [])][0] : null;
  const same = was ? ranges.findIndex((r) => r.startContainer === was.startContainer && r.startOffset === was.startOffset) : -1;
  const below = tops.findIndex((t) => t >= 0);
  // The limit was reached above the viewport: what's on from here isn't known,
  // so the page stays put (the next letters search from here again).
  const short = mode === "near" && below < 0 && n >= ${FIND_LIMIT};
  const i = same >= 0 ? same : mode === "near" ? (short ? n - 1 : Math.max(0, below)) : ((${Math.trunc(index)} % n) + n) % n;
  reg.set(${JSON.stringify(ALL)}, new Highlight(...ranges));
  const cur = new Highlight(ranges[i]);
  cur.priority = 1;
  reg.set(${JSON.stringify(CURRENT)}, cur);
  if (mode !== "keep" && !short) {
    // The match itself into view: each scroll box it's inside (innermost
    // first) that clips it is centred on it, then the page.
    const r = ranges[i];
    const centre = (b, scroll) => {
      const c = r.getBoundingClientRect();
      const dy = c.top < b.top || c.bottom > b.bottom ? c.top + c.height / 2 - (b.top + b.bottom) / 2 : 0;
      const dx = c.left < b.left || c.right > b.right ? c.left + c.width / 2 - (b.left + b.right) / 2 : 0;
      if (dx || dy) scroll(dx, dy);
    };
    // (The body can be a scroll box of its own, when the root has an overflow too.)
    for (let e = r.startContainer.parentElement; e && e !== document.documentElement; e = e.parentElement) {
      if (e === document.scrollingElement) continue;
      if (e.scrollHeight <= e.clientHeight && e.scrollWidth <= e.clientWidth) continue;
      const s = getComputedStyle(e);
      if (!/auto|scroll|hidden/.test(s.overflowX + s.overflowY)) continue;
      const b = e.getBoundingClientRect();
      const inner = { top: b.top + e.clientTop, left: b.left + e.clientLeft, bottom: b.top + e.clientTop + e.clientHeight, right: b.left + e.clientLeft + e.clientWidth };
      centre(inner, (dx, dy) => e.scrollBy({ left: dx, top: dy, behavior: "instant" }));
    }
    centre({ top: 0, left: 0, bottom: innerHeight, right: innerWidth }, (dx, dy) => scrollBy({ left: dx, top: dy, behavior: "instant" }));
  }
  // Document positions, measured once any box above has scrolled (that moves what's in it).
  out.ys = ranges.map((r) => Math.round(r.getBoundingClientRect().top + scrollY));
  out.total = n;
  out.index = i;
  return out;
})()`;
}

/** An expression that removes find's highlights from the page. */
export const CLEAR_FIND = `CSS.highlights?.delete(${JSON.stringify(ALL)}), CSS.highlights?.delete(${JSON.stringify(CURRENT)}), undefined`;

/** The find bar's count: "3/17", "No matches", or "" before the first answer. */
export function findCount(r: FindResult | undefined): string {
  if (!r) return "";
  if (!r.total) return "No matches";
  return `${r.index + 1}/${r.total}${r.total >= FIND_LIMIT ? "+" : ""}`;
}
