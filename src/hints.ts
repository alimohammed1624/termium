// Link hints (Vimium-style): the clickable elements in view get short
// labels; typing one clicks its element. The person gets them with a key
// (see App.startHints), agents with `termium ctl hints`; both get the same
// labels for the same view.
//
// Labels are drawn by the page itself, in a closed shadow root over it, so
// they sit on their elements at any zoom, pixel ratio or pane size, and
// through tmux too (a terminal cell drawn over a kitty picture would be
// hidden under it). The script runs in an isolated world: the page's own
// scripts can't see it or change what it reads.

import type { CDP } from "./cdp";

/** What labels are made of: the home row first, as in Vimium. */
export const HINT_CHARS = "sadfjklewcmpgh";

/** Elements labelled at most (more would need longer labels). */
export const MAX_HINTS = 1000;

/**
 * `n` labels, as short as they can be, none the start of another (so the
 * keys typed so far always narrow them down), the home row first.
 * Vimium's scheme.
 */
export function hintLabels(n: number, chars = HINT_CHARS): string[] {
  if (n <= 0 || chars.length < 2) return [];
  const hints = [""];
  let offset = 0;
  while (hints.length - offset < n || hints.length === 1) {
    const h = hints[offset++]!;
    for (const c of chars) hints.push(c + h);
  }
  // (Built last letter first, then turned around: longer labels share their first letter, so it narrows to them.)
  return hints.slice(offset, offset + n).map((h) => [...h].reverse().join(""));
}

/** One labelled element, in CSS pixels of the page's viewport. */
export interface HintInfo {
  /** Where a click lands on it (a point where it's on top). */
  x: number;
  y: number;
  /** The part of its box in view. */
  left: number;
  top: number;
  width: number;
  height: number;
  tag: string;
  role: string;
  /** Its name (aria-label, title, its text); never what's typed into a field. */
  text: string;
  href: string;
  /** A link (opens in a new tab with a modifier). */
  link: boolean;
}

/**
 * Installed once in each isolated world: globalThis.__termiumHints, the
 * collector and the overlay. Each listing has its own slot (a name given
 * by PageHints), so overlapping ones (the person's and an agent's, or
 * two agents') never mix or take down each other's.
 */
const INSTALL = String.raw`(() => {
  if (globalThis.__termiumHints) return;
  // (An SVG link's address may be an xlink:href.)
  const ACTS = 'a[*|href],area[href],button,input:not([type=hidden]),select,textarea,summary,' +
    '[contenteditable]:not([contenteditable=false]),[onclick],[onmousedown],' +
    'video[controls],audio[controls],' +
    ['button','link','checkbox','radio','tab','menuitem','menuitemcheckbox','menuitemradio','option','switch',
     'treeitem','combobox','textbox','searchbox','slider','spinbutton'].map((r) => '[role=' + r + ']').join(',');
  const SEL = ACTS + ',label,[tabindex]:not([tabindex^="-"])';
  // A form's fields hide its own properties of the same name (<input name=matches>): read through the DOM's getters.
  const own = (proto, name) => { const d = Object.getOwnPropertyDescriptor(proto, name); return d.get ? (n) => d.get.call(n) : (n, ...a) => d.value.apply(n, a); };
  const is = own(Element.prototype, 'matches'), attrOf = own(Element.prototype, 'getAttribute'), localName = own(Element.prototype, 'localName'),
    shadowOf = own(Element.prototype, 'shadowRoot'), parentOf = own(Node.prototype, 'parentNode');
  // (tagName is in lower case in SVG and XHTML.)
  const tag = (el) => localName(el).toUpperCase();
  // What an element is drawn in: the slot it's put in (a web component's), its parent, or its shadow root's host.
  const above = (n) => n.assignedSlot || parentOf(n) || n.host;
  const NATIVE = new Set(['A','AREA','BUTTON','INPUT','SELECT','TEXTAREA','SUMMARY','VIDEO','AUDIO']);
  // Whether a click on n is the element's: not another target's inside it (a button in a clickable card).
  const owns = (el, n, targets) => {
    for (; n; n = above(n)) {
      if (n === el) return true;
      if (targets && targets.has(n)) return false;
    }
    return false;
  };
  // A same-origin frame's document (null for another origin's).
  const inner = (f) => { try { return f.contentDocument; } catch { return null; } };
  // Where a frame's content starts in its parent's viewport, and its scale there (a CSS transform).
  // (The same in agent.ts's coverAt.)
  const frameBox = (f) => {
    const b = f.getBoundingClientRect();
    const sx = f.offsetWidth > 0 && b.width > 0 ? b.width / f.offsetWidth : 1;
    const sy = f.offsetHeight > 0 && b.height > 0 ? b.height / f.offsetHeight : 1;
    const cs = f.ownerDocument.defaultView.getComputedStyle(f);
    const px = (v) => parseFloat(v) || 0;
    return { dx: b.left + (f.clientLeft + px(cs.paddingLeft)) * sx, dy: b.top + (f.clientTop + px(cs.paddingTop)) * sy, sx, sy };
  };
  const textBoxes = (t) => {
    const range = t.ownerDocument.createRange();
    range.selectNodeContents(t);
    return [...range.getClientRects()];
  };
  // What's been put in the slots in an element.
  const slotted = (el) => (el.querySelectorAll ? [...el.querySelectorAll('slot')] : []).flatMap((s) => s.assignedNodes({ flatten: true }));
  // What a click at (x, y) of the top viewport lands on: through shadow roots and same-origin frames.
  const hitAt = (x, y) => {
    let e = document.elementFromPoint(x, y);
    for (let i = 0; e && i < 32; i++) {
      if (e.shadowRoot) {
        const s = e.shadowRoot.elementFromPoint(x, y);
        if (s && s !== e) { e = s; continue; }
      }
      const d = (tag(e) === 'IFRAME' || tag(e) === 'FRAME') && inner(e);
      if (!d) break;
      const f = frameBox(e);
      x = (x - f.dx) / f.sx;
      y = (y - f.dy) / f.sy;
      const s = d.elementFromPoint(x, y);
      if (!s) break;
      e = s;
    }
    // Text put straight in a web component's slot is hit as the component: it's the slot that was meant. (The same in coverAt.)
    if (e && e.shadowRoot) {
      for (const t of e.childNodes) {
        if (t.nodeType === 3 && t.assignedSlot && textBoxes(t).some((r) => x >= r.left && x < r.right && y >= r.top && y < r.bottom)) return t.assignedSlot;
      }
    }
    return e;
  };
  // A box of the element's own frame, in the top viewport, cut to every frame's view on the way up.
  const toTop = (el, r) => {
    let { left, top, right, bottom } = r;
    for (let w = el.ownerDocument.defaultView, i = 0; w && i < 8; i++) {
      left = Math.max(0, left); top = Math.max(0, top);
      right = Math.min(w.innerWidth, right); bottom = Math.min(w.innerHeight, bottom);
      const f = w.frameElement;
      if (!f) return { left, top, right, bottom };
      const { dx, dy, sx, sy } = frameBox(f);
      left = dx + left * sx; right = dx + right * sx; top = dy + top * sy; bottom = dy + bottom * sy;
      w = f.ownerDocument.defaultView;
    }
    return null;
  };
  // An image map's area, on each image that uses the map (Chrome counts its coords from the image's border box).
  const areaBoxes = (el) => {
    const map = el.closest('map');
    if (!map) return [];
    const c = el.coords.split(/[\s,;]+/).map(Number);
    return [...el.getRootNode().querySelectorAll('img[usemap]')]
      .filter((m) => m.useMap.length > 1 && (m.useMap.slice(1) === map.name || m.useMap.slice(1) === map.id))
      .map((m) => {
        const b = m.getBoundingClientRect();
        const sx = m.offsetWidth > 0 ? b.width / m.offsetWidth : 1, sy = m.offsetHeight > 0 ? b.height / m.offsetHeight : 1;
        const shape = (el.shape || 'rect').toLowerCase();
        let xs, ys;
        if (shape === 'default') return b;
        if (shape.startsWith('circ')) { xs = [c[0] - c[2], c[0] + c[2]]; ys = [c[1] - c[2], c[1] + c[2]]; }
        else { xs = c.filter((_, i) => i % 2 === 0); ys = c.filter((_, i) => i % 2 === 1); }
        return { left: b.left + Math.min(...xs) * sx, right: b.left + Math.max(...xs) * sx,
          top: b.top + Math.min(...ys) * sy, bottom: b.top + Math.max(...ys) * sy };
      });
  };
  // Where the element shows, in its own frame's viewport: its boxes, or what's in it if it has none
  // to speak of (display: contents, or only a floated or positioned child).
  const boxes = (el) => {
    if (tag(el) === 'AREA') return areaBoxes(el);
    const own = [...el.getClientRects()].filter((r) => r.width >= 1 && r.height >= 1);
    if (own.length || !el.firstChild) return own;
    return [...textBoxes(el), ...slotted(el).flatMap((n) => (n.nodeType === 3 ? textBoxes(n) : n.nodeType === 1 ? [...n.getClientRects()] : []))];
  };
  // The part of the element in view, and a point there where it's on top (top viewport CSS px).
  const place = (el, targets) => {
    if (!el.isConnected) return null;
    for (const r of boxes(el)) {
      const b = toTop(el, r);
      if (!b) continue;
      const { left, top, right, bottom } = b;
      if (right - left < 3 || bottom - top < 3) continue;
      const cx = (left + right) / 2, cy = (top + bottom) / 2;
      const pts = [[cx, cy], [left + 2, top + 2], [right - 2, top + 2], [left + 2, bottom - 2], [right - 2, bottom - 2], [cx, top + 2], [left + 2, cy]]
        .map((p) => p.map(Math.round)); // (whole pixels, as ctl hints gives them: the point tried is the point clicked)
      for (const [x, y] of pts) if (owns(el, hitAt(x, y), targets)) return { x, y, left, top, width: right - left, height: bottom - top };
    }
    return null;
  };
  const hrefOf = (el) => {
    if (!/^(A|AREA)$/.test(tag(el)) || !el.href) return '';
    if (typeof el.href === 'string') return el.href;
    try { return new URL(el.href.baseVal, el.baseURI).href; } catch { return ''; }
  };
  const isLink = (el) => !!hrefOf(el);
  const clip = (s) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, 80);
  const nameOf = (el) => {
    const field = tag(el) === 'INPUT' || tag(el) === 'TEXTAREA' || tag(el) === 'SELECT' || el.isContentEditable;
    const attr = (a) => el.getAttribute(a) || '';
    if (attr('aria-label') || attr('title')) return clip(attr('aria-label') || attr('title'));
    if (tag(el) === 'INPUT' && /^(button|submit|reset)$/i.test(el.type)) return clip(el.value);
    if (field) return clip(attr('placeholder') || attr('name'));
    if (tag(el) === 'AREA') return clip(el.alt);
    const img = el.querySelector && el.querySelector('img[alt]');
    return clip((el.innerText ?? el.textContent) || slotted(el).map((n) => n.textContent).join(' ') || (img && img.alt) || '');
  };
  // A label stands in for a checkbox, radio or file field that can't be clicked itself (hidden, for a styled one).
  const standsIn = (el) => {
    const c = el.control;
    return !!c && /^(checkbox|radio|file)$/.test(c.type) && !c.matches(':disabled') && !place(c);
  };
  // What a click inside it is a click on: a link or a button.
  const single = (el) => /^(A|AREA|BUTTON)$/.test(tag(el)) || /^(button|link)$/.test(attrOf(el, 'role') || '');
  // Each listing's elements (els), and everything clickable then (targets).
  const sets = {};
  // The labels on screen, and whose (the slot that drew them).
  let host = null, owner = null, spans = [];
  const takeDown = () => { if (host) host.remove(); host = null; owner = null; spans = []; };
  const api = {
    collect(slot, max) {
      const found = [];
      const walk = (root, depth) => {
        const tw = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
        for (let n = tw.nextNode(); n; n = tw.nextNode()) {
          if (is(n, SEL)) found.push(n);
          if (shadowOf(n)) walk(shadowOf(n), depth);
          if ((tag(n) === 'IFRAME' || tag(n) === 'FRAME') && depth < 3) {
            const d = inner(n);
            if (d && d.documentElement) walk(d.documentElement, depth + 1);
          }
        }
      };
      if (document.documentElement) walk(document.documentElement, 0);
      const cand = new Set(found);
      const targets = new Set(found.filter((el) => {
        if (el === el.ownerDocument.body) return false;
        if (NATIVE.has(tag(el))) return true;
        // Something in a link or button that can only take the focus (a span with a tabindex): the outer
        // one is enough. (One that does something of its own, a card's save button, isn't that.)
        for (let n = is(el, ACTS) ? null : above(el); n; n = above(n)) if (cand.has(n) && single(n)) return false;
        return tag(el) !== 'LABEL' || el.matches('[onclick],[onmousedown],[tabindex],[role]') || standsIn(el);
      }));
      const items = [];
      for (const el of targets) {
        if (items.length >= max) break;
        if (is(el, ':disabled') || attrOf(el, 'aria-disabled') === 'true') continue;
        let p = null;
        try { p = place(el, targets); } catch {} // (a page's odd element doesn't take the others' labels)
        if (p) items.push({ el, p });
      }
      sets[slot] = { els: items.map((i) => i.el), targets };
      return items.map(({ el, p }) => ({ x: Math.round(p.x), y: Math.round(p.y), left: Math.round(p.left), top: Math.round(p.top),
        width: Math.round(p.width), height: Math.round(p.height), tag: el.localName,
        role: el.getAttribute('role') || '', text: nameOf(el), href: hrefOf(el), link: isLink(el) }));
    },
    elements(slot) { return sets[slot] ? sets[slot].els : []; },
    draw(slot, labels, fontPx, colors) {
      takeDown();
      const { els, targets } = sets[slot] || { els: [] };
      owner = slot;
      // (HTML's also in an SVG or XML document.)
      const make = (name) => document.createElementNS('http://www.w3.org/1999/xhtml', name);
      host = make('termium-hints');
      const css = (el, props) => { for (const k in props) el.style.setProperty(k, props[k], 'important'); };
      css(host, { all: 'initial', display: 'block', position: 'fixed', left: '0', top: '0', width: '0', height: '0',
        margin: '0', padding: '0', border: '0', overflow: 'visible', 'z-index': '2147483647', 'pointer-events': 'none' });
      const root = host.attachShadow({ mode: 'closed' });
      const corners = [];
      labels.forEach((label, i) => {
        const p = els[i] && place(els[i], targets);
        if (!p) return;
        // (Beside the label already in that corner, a card's whose first button starts there.)
        let left = p.left;
        const wide = label.length * fontPx * 0.62 + 8;
        for (const c of corners) {
          if (Math.abs(c.left - left) < 4 && Math.abs(c.top - p.top) < 4) left = c.right + 1 + wide > innerWidth ? c.left - wide - 1 : c.right + 1;
        }
        corners.push({ left, top: p.top, right: left + wide });
        const s = make('span');
        css(s, { position: 'absolute', left: left + 'px', top: p.top + 'px', 'box-sizing': 'border-box',
          font: 'bold ' + fontPx + 'px/1 ui-monospace, "JetBrains Mono", "DejaVu Sans Mono", monospace',
          padding: '1px 3px', background: colors.bg, color: colors.text, border: '1px solid ' + colors.text,
          'border-radius': '3px', 'box-shadow': '0 1px 3px rgba(0,0,0,.45)', 'white-space': 'nowrap',
          'text-transform': 'uppercase', 'letter-spacing': '0', 'pointer-events': 'none' });
        s.textContent = label;
        root.appendChild(s);
        spans.push({ s, label });
      });
      (document.body || document.documentElement).appendChild(host);
      // Above modal dialogs and popovers too (the top layer), where that's supported.
      try { host.setAttribute('popover', 'manual'); host.showPopover(); } catch {}
      // A CSS zoom of the page around it isn't the labels'.
      if (host.currentCSSZoom && host.currentCSSZoom !== 1) css(host, { zoom: String(1 / host.currentCSSZoom) });
      // Kept whole at the right and bottom edges.
      const drawn = spans.map(({ s }) => s.getBoundingClientRect());
      spans.forEach(({ s }, i) => {
        const b = drawn[i];
        if (b.right > innerWidth) css(s, { left: Math.max(0, innerWidth - b.width) + 'px' });
        if (b.bottom > innerHeight) css(s, { top: Math.max(0, innerHeight - b.height) + 'px' });
      });
      return drawn.filter((b) => b.width > 0).length;
    },
    narrow(slot, typed) {
      if (owner !== slot) return;
      for (const { s, label } of spans) {
        const on = label.startsWith(typed);
        s.style.setProperty('display', on ? 'block' : 'none', 'important');
        if (!on) continue;
        s.textContent = '';
        if (typed) {
          const done = document.createElementNS('http://www.w3.org/1999/xhtml', 'span');
          done.style.setProperty('opacity', '0.4', 'important');
          done.textContent = typed;
          s.appendChild(done);
        }
        s.appendChild(document.createTextNode(label.slice(typed.length)));
      }
    },
    // Takes the slot's labels down; where to click its element i now (null: it's gone or covered).
    target(slot, i) {
      if (owner === slot) takeDown();
      const { els, targets } = sets[slot] || { els: [] };
      const el = els[i];
      delete sets[slot];
      const p = el && place(el, targets);
      return p ? { x: p.x, y: p.y, link: isLink(el) } : null;
    },
    clear(slot) { if (owner === slot) takeDown(); delete sets[slot]; },
  };
  // A page left with its labels up, and come back to, would still have them.
  addEventListener('pagehide', () => { takeDown(); for (const slot in sets) delete sets[slot]; });
  Object.defineProperty(globalThis, '__termiumHints', { value: api });
})()`;

type Send = Pick<CDP, "send">["send"];

/**
 * A page as hints need it: its main frame, and the isolated world made there
 * (kept on the page; whoever has the page forgets it when the frame gets a
 * new document, since in another renderer the same number is another world).
 */
export interface HintTarget {
  sessionId: string;
  targetId: string;
  hintWorld?: number | null;
}

let slots = 0;

/**
 * One listing of a page's hints (the person's, or an agent's), in an
 * isolated world of its main frame, made once and kept on the page (made
 * again after it loads a new document).
 */
export class PageHints {
  /** This listing's own slot in the world (see INSTALL). */
  private slot = `s${++slots}`;

  constructor(
    private send: Send,
    private page: HintTarget,
  ) {}

  private get sid(): string {
    return this.page.sessionId;
  }

  /** Calls `__termiumHints[fn](slot, ...args)` in the world; with `install`, makes the world (and its script) first if needed. */
  private async call(fn: string, args: unknown[], install: boolean, byValue = true): Promise<any> {
    const expr = `__termiumHints.${fn}(${[this.slot, ...args].map((a) => JSON.stringify(a)).join(", ")})`;
    for (let attempt = 0; attempt < 2; attempt++) {
      if (this.page.hintWorld == null) {
        if (!install) return null;
        const w = await this.send("Page.createIsolatedWorld", { frameId: this.page.targetId, worldName: "termium-hints" }, this.sid);
        this.page.hintWorld = w.executionContextId as number;
      }
      const r = await this.send(
        "Runtime.evaluate",
        { expression: install ? `${INSTALL}, ${expr}` : expr, contextId: this.page.hintWorld, returnByValue: byValue, objectGroup: this.slot },
        this.sid,
      ).catch((e: unknown) => {
        // The world went with its document: made again (once).
        if (/Cannot find context|context was destroyed|Execution context/i.test(String(e))) return null;
        throw e;
      });
      if (r === null) {
        this.page.hintWorld = null;
        continue;
      }
      if (r.exceptionDetails) throw new Error(String(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text));
      return byValue ? r.result?.value : r.result;
    }
    return null;
  }

  /** The clickable elements in view, in document order (labels go to them in this order). */
  async collect(): Promise<HintInfo[]> {
    return ((await this.call("collect", [MAX_HINTS], true)) ?? []) as HintInfo[];
  }

  /** Draws labels for the elements collected (replacing any others'), in these colors; how many could be drawn. */
  async draw(labels: string[], fontPx: number, colors: { bg: string; text: string }): Promise<number> {
    return Number(await this.call("draw", [labels, fontPx, colors], false)) || 0;
  }

  /** Shows only the labels starting with `typed`, its letters dimmed. */
  async narrow(typed: string): Promise<void> {
    await this.call("narrow", [typed], false).catch(() => {});
  }

  /** Takes the labels down; where to click element `i` now (null: gone, covered or scrolled away). */
  async target(i: number): Promise<{ x: number; y: number; link: boolean } | null> {
    return ((await this.call("target", [i], false).catch(() => null)) ?? null) as { x: number; y: number; link: boolean } | null;
  }

  /** Forgets this listing (and takes its labels down, if they're the ones up). */
  async clear(): Promise<void> {
    await this.call("clear", [], false).catch(() => {});
  }

  /** The backend node ids of the elements collected, in order (0 where one can't be had). */
  async nodes(): Promise<number[]> {
    const arr = await this.call("elements", [], false, false);
    if (!arr?.objectId) return [];
    try {
      const { result } = await this.send("Runtime.getProperties", { objectId: arr.objectId, ownProperties: true }, this.sid);
      const els = (result as any[]).filter((p) => /^\d+$/.test(p.name) && p.value?.objectId).sort((a, b) => Number(a.name) - Number(b.name));
      return await Promise.all(
        els.map((p) =>
          this.send("DOM.describeNode", { objectId: p.value.objectId }, this.sid).then(
            (d: any) => Number(d?.node?.backendNodeId) || 0,
            () => 0,
          ),
        ),
      );
    } finally {
      this.send("Runtime.releaseObjectGroup", { objectGroup: this.slot }, this.sid).catch(() => {});
    }
  }
}

/** The label size in CSS px for a pane: about a terminal row tall on screen, whatever the zoom. */
export function hintFontPx(cellH: number, dsf: number): number {
  return Math.max(8, Math.round((cellH / Math.max(0.25, dsf)) * 0.7));
}
