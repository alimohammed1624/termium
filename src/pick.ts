// The element picker (Ctrl+B g, or `termium ctl pick`): the person points
// at an element on the page, termium outlines it, and a click hands it to
// an agent: its element id (as `termium ctl snapshot` gives them, good for
// `ctl click` / `ctl type`), a CSS selector, its text and HTML (trimmed)
// and the page's address. The click itself never reaches the page.

import type { CDP } from "./cdp";

/** An element the person picked, as `termium ctl picked --json` gives it. */
export interface Picked {
  /** The page's number (a "tab" to `termium ctl`). */
  tab: number;
  /** Element id, like those of `termium ctl snapshot`: valid until the page changes document. */
  ref: string;
  url: string;
  title: string;
  /** Its accessibility role and name (as in the snapshot), when it has them. */
  role: string;
  name: string;
  tag: string;
  /** A CSS selector for it, within its own document (`frame` says which, when not the page's). */
  selector: string;
  /** The address of the frame it's in, when that's not the page itself. */
  frame?: string;
  /** In a shadow root: the selector is within it. */
  shadow?: boolean;
  text: string;
  html: string;
  /** When it was picked (ms since the epoch). */
  at: number;
}

const HIGHLIGHT = {
  showInfo: true,
  contentColor: { r: 111, g: 168, b: 220, a: 0.45 },
  paddingColor: { r: 147, g: 196, b: 125, a: 0.4 },
  borderColor: { r: 255, g: 229, b: 153, a: 0.6 },
  marginColor: { r: 246, g: 178, b: 107, a: 0.4 },
};

/** Run on the element: what describes it, never a field's typed value. */
const DESCRIBE = `function () {
  const el = this;
  // A form's fields hide its own properties of the same name (<input name=children>):
  // everything is read through the DOM's own getters and methods.
  const own = (proto, name) => {
    const d = Object.getOwnPropertyDescriptor(proto, name);
    return d.get ? (n) => d.get.call(n) : (n, ...args) => d.value.apply(n, args);
  };
  const N = (name) => own(Node.prototype, name), E = (name) => own(Element.prototype, name);
  const H = (name) => { const f = own(HTMLElement.prototype, name); return (n) => (n instanceof HTMLElement ? f(n) : undefined); };
  const up = N("parentElement"), childNodes = N("childNodes"), content = N("textContent"), clone = N("cloneNode"), rootOf = N("getRootNode"), docOf = N("ownerDocument");
  const idOf = E("id"), tagOf = E("localName"), attr = E("getAttribute"), is = E("matches"), closest = E("closest"), all = E("querySelectorAll"),
    kids = E("children"), shadowOf = E("shadowRoot"), empty = E("replaceChildren"), outer = E("outerHTML");
  const editableIn = H("isContentEditable"), shown = H("innerText");
  const clip = (s, n) => (s.length > n ? s.slice(0, n - 1) + "…" : s);
  const root = rootOf(el);
  // Unique, and that one is the element itself.
  const unique = (sel, e) => { try { const all = root.querySelectorAll(sel); return all.length === 1 && all[0] === e; } catch { return false; } };
  const hex = (c) => "\\\\" + c.charCodeAt(0).toString(16) + " ";
  const esc = (s) => CSS.escape(s).replace(/[\\x80-\\x9f]/g, hex);
  // A CSS string (not JSON: "\\n" means "n" in CSS).
  const str = (v) => '"' + v.replace(/[\\\\"]/g, "\\\\$&").replace(/[\\x00-\\x1f\\x7f-\\x9f]/g, hex) + '"';
  const part = (e) => {
    const tag = esc(tagOf(e));
    if (idOf(e) && unique("#" + esc(idOf(e)), e)) return { sel: "#" + esc(idOf(e)), done: true };
    for (const a of ["data-testid", "data-test", "data-qa", "name", "aria-label"]) {
      const v = attr(e, a);
      if (v && v.length < 80) {
        const s = tag + "[" + a + "=" + str(v) + "]";
        if (unique(s, e)) return { sel: s, done: true };
      }
    }
    let s = tag;
    const p = up(e);
    const beside = p ? kids(p) : root.nodeType === 11 ? root.children : [];
    const same = [...beside].filter((c) => tagOf(c) === tagOf(e));
    if (same.length > 1) s += ":nth-of-type(" + (same.indexOf(e) + 1) + ")";
    return { sel: s, done: false };
  };
  const parts = [];
  for (let e = el; e; e = up(e)) {
    const p = part(e);
    parts.unshift(p.sel);
    if (p.done || unique(parts.join(" > "), el)) break;
    // At the top of a shadow root (no element above): said so, or it could match elements deeper in it too.
    if (!up(e) && root !== docOf(el)) parts[0] += ":not(* > *)";
  }
  const doc = docOf(el);
  // Nothing typed into a field (its value, an editable's content) ever leaves
  // the page: not in the HTML (inputs lose their value, textareas and
  // editables their content, also inside the element), nor in the text.
  const FIELDS = "input, textarea, [contenteditable]:not([contenteditable=false])";
  // Inside an editable (also a contenteditable=false part of one, a rich-text
  // widget), all of it may have been typed: only the tag, no text, no name.
  const EDITABLE = "[contenteditable]:not([contenteditable=false])";
  const inEditable = editableIn(el) || !!(up(el) && closest(up(el), EDITABLE));
  const clean = clone(el, !inEditable);
  for (const f of [clean, ...all(clean, FIELDS)]) {
    if (!is(f, FIELDS)) continue;
    if (tagOf(f) === "input") f.removeAttribute("value");
    else empty(f);
  }
  const html = outer(clean);
  // What's shown of an element with fields in it, without theirs.
  const read = (n) => {
    if (n.nodeType === 3) return n.data;
    if (!(n instanceof Element)) return "";
    if (is(n, FIELDS + ", select, script, style, template, noscript, br")) return " ";
    const css = getComputedStyle(n);
    if (css.display === "none") return "";
    const text = [...childNodes(n)].map((c) => (c.nodeType === 3 && css.visibility !== "visible" ? "" : read(c))).join("");
    return css.display === "inline" || css.display === "contents" ? text : " " + text + " ";
  };
  let text = "";
  if (inEditable || ["input", "textarea", "select"].includes(tagOf(el))) text = "";
  else if (all(el, FIELDS).length) text = read(el);
  else text = shown(el) ?? content(el) ?? "";
  text = String(text).replace(/\\s+/g, " ").trim();
  // Its accessible name may be made of field contents (its own, as inside an
  // editable, or of what it's labelled by, itself included): then it's left out.
  // (In open shadow roots too; for closed ones, see fieldInside.)
  const inside = (list) => [...list].some((f) => (f !== el && is(f, FIELDS)) || (shadowOf(f) && inside(shadowOf(f).querySelectorAll("*"))));
  const hasField = (n) => !!editableIn(n) || is(n, FIELDS) || inside(all(n, "*")) || (!!shadowOf(n) && inside(shadowOf(n).querySelectorAll("*")));
  const by = (attr(el, "aria-labelledby") || "").split(/\\s+/).filter(Boolean).map((id) => (root.getElementById ? root.getElementById(id) : doc.getElementById(id)));
  // (A form has no labels, though a field of it may be called that.)
  const labels = tagOf(el) === "form" ? [] : [...(el.labels || [])];
  const nameSafe = !inEditable && (is(el, FIELDS) || !hasField(el)) && ![...by, ...labels].some((n) => n && hasField(n));
  return {
    nameSafe,
    tag: tagOf(el),
    selector: parts.join(" > "),
    frame: doc.defaultView && doc.defaultView !== doc.defaultView.top ? String(doc.location.href) : undefined,
    shadow: root !== doc || undefined,
    text: clip(text, 300),
    html: clip(html.replace(/\\s+/g, " ").trim(), 500),
  };
}`;

/** Text of a page on its way to a terminal or the clipboard: control characters (an end-of-paste mark, say) become spaces. */
export const plain = (s: unknown): string => String(s ?? "").replace(/[\x00-\x1f\x7f-\x9f]+/g, " ").replace(/\s+/g, " ").trim();

/** Whether there's a field in the node, whose content its name may repeat (from DOM.describeNode, closed shadow roots included). */
export function fieldInside(node: any): boolean {
  const attrs: string[] = node?.attributes ?? [];
  const editable = attrs.some((a, i) => i % 2 === 0 && a === "contenteditable" && attrs[i + 1] !== "false");
  if (node?.nodeName === "INPUT" || node?.nodeName === "TEXTAREA" || editable) return true;
  return (node?.children ?? []).some(fieldInside) || (node?.shadowRoots ?? []).some((r: any) => r.shadowRootType !== "user-agent" && fieldInside(r));
}

/**
 * Outlines what's under the pointer, and reads the element under a click.
 * DOM and Overlay are on for a page only while it's being picked from.
 */
export class Picker {
  private enabled = new Map<string, Promise<boolean>>();
  private busy = false;
  /** Bumped with every position outlined, and when picking stops: an outline that comes late isn't drawn. */
  private turn = 0;
  /** The latest pointer position to outline at (sid null: outline nothing). */
  private next: { sid: string | null; x: number; y: number } | null = null;

  constructor(private cdp: CDP) {}

  private enable(sid: string): Promise<boolean> {
    let p = this.enabled.get(sid);
    if (!p) {
      p = this.cdp
        .send("DOM.enable", {}, sid)
        .then(() => this.cdp.send("Overlay.enable", {}, sid))
        .then(() => true, () => false);
      this.enabled.set(sid, p);
    }
    return p;
  }

  /** The node at (x, y), CSS px of the page's viewport (looking into same-process frames). */
  private async nodeAt(sid: string, x: number, y: number): Promise<number | null> {
    // DOM.getNodeForLocation takes a point on the document: the viewport's scroll offset added.
    const m = await this.cdp.send("Page.getLayoutMetrics", {}, sid).catch(() => null);
    const v = m?.cssVisualViewport;
    const dx = Number(v?.pageX) || 0;
    const dy = Number(v?.pageY) || 0;
    const r = await this.cdp
      .send("DOM.getNodeForLocation", { x: Math.round(x + dx), y: Math.round(y + dy), includeUserAgentShadowDOM: false, ignorePointerEventsNone: false }, sid)
      .catch(() => null);
    return r?.backendNodeId ?? null;
  }

  /** Outlines the element at (x, y) (sid null: nothing, the pointer left the pages); motion is coalesced (latest wins). */
  hover(sid: string | null, x = 0, y = 0): void {
    this.next = { sid, x, y };
    if (this.busy) return;
    this.busy = true;
    void (async () => {
      try {
        while (this.next) {
          const { sid, x, y } = this.next;
          this.next = null;
          for (const other of this.enabled.keys()) {
            if (other !== sid) this.cdp.send("Overlay.hideHighlight", {}, other).catch(() => {});
          }
          const turn = ++this.turn;
          if (!sid) continue;
          const outline = async () => {
            if (!(await this.enable(sid))) return;
            const node = await this.nodeAt(sid, x, y);
            if (turn !== this.turn) return;
            if (node) await this.cdp.send("Overlay.highlightNode", { highlightConfig: HIGHLIGHT, backendNodeId: node }, sid).catch(() => {});
            else await this.cdp.send("Overlay.hideHighlight", {}, sid).catch(() => {});
          };
          // (A page that doesn't answer, held by its dialog say, mustn't take the outline from the others.)
          await Promise.race([outline(), Bun.sleep(1000)]);
        }
      } finally {
        this.busy = false;
      }
    })();
  }

  /**
   * Reads the element at (x, y): its backend node id and what describes it.
   * "cross-site" for a point in a cross-site frame (another process): what's
   * in it can't be named from here, and the frame itself isn't what was meant.
   */
  async pick(sid: string, x: number, y: number): Promise<{ node: number; role: string; name: string; info: any } | "cross-site" | null> {
    await this.enable(sid);
    const hit = await this.nodeAt(sid, x, y);
    if (!hit) return null;
    const { node: hitNode } = await this.cdp.send("DOM.describeNode", { backendNodeId: hit, depth: 1 }, sid);
    if ((hitNode?.nodeName === "IFRAME" || hitNode?.nodeName === "FRAME") && !hitNode.contentDocument) return "cross-site";
    const group = "termium-pick";
    try {
      const { object } = await this.cdp.send("DOM.resolveNode", { backendNodeId: hit, objectGroup: group }, sid);
      // (A text node stands for its element, and what ::before or ::after draws for the one it's on.)
      const el = await this.cdp.send(
        "Runtime.callFunctionOn",
        { objectId: object.objectId, functionDeclaration: "function () { return this instanceof Element ? this : this instanceof Node ? this.parentElement : this.element ?? null; }", objectGroup: group },
        sid,
      );
      const elId = el?.result?.objectId;
      if (!elId) return null;
      const { node } = await this.cdp.send("DOM.describeNode", { objectId: elId }, sid);
      const r = await this.cdp.send("Runtime.callFunctionOn", { objectId: elId, functionDeclaration: DESCRIBE, returnByValue: true, objectGroup: group }, sid);
      const info = r?.result?.value;
      if (!info || !node?.backendNodeId) return null;
      const ax = await this.cdp
        .send("Accessibility.getPartialAXTree", { backendNodeId: node.backendNodeId, fetchRelatives: false }, sid)
        .catch(() => null);
      const a = ax?.nodes?.find((n: any) => n.backendDOMNodeId === node.backendNodeId) ?? ax?.nodes?.[0];
      const role = a && !a.ignored ? String(a.role?.value ?? "") : "";
      let name = a && !a.ignored && info.nameSafe ? plain(a.name?.value) : "";
      if (name && !["input", "textarea"].includes(info.tag)) {
        const all = await this.cdp.send("DOM.describeNode", { objectId: elId, depth: -1, pierce: true }, sid).catch(() => null);
        if (!all || fieldInside(all.node)) name = "";
      }
      for (const k of ["tag", "text", "html", "frame"]) if (info[k] !== undefined) info[k] = plain(info[k]);
      return { node: node.backendNodeId, role: role === "generic" || role === "none" ? "" : role, name, info };
    } finally {
      this.cdp.send("Runtime.releaseObjectGroup", { objectGroup: group }, sid).catch(() => {});
    }
  }

  /** Takes the outline down and turns DOM and Overlay off again, on every page picked from. */
  stop(): void {
    this.next = null;
    this.turn++;
    for (const [sid, on] of this.enabled) {
      void on.then((ok) => {
        if (!ok) return;
        this.cdp.send("Overlay.hideHighlight", {}, sid).catch(() => {});
        this.cdp.send("Overlay.disable", {}, sid).catch(() => {});
        this.cdp.send("DOM.disable", {}, sid).catch(() => {});
      });
    }
    this.enabled.clear();
  }
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** The element in a line, as the snapshot shows it: `button "Sign in" [3:142@2]`. */
export function pickedLine(p: Picked): string {
  return `${p.role || p.tag}${p.name ? ` "${clip(p.name, 80)}"` : ""} [${p.ref}]`;
}

/** What goes on the clipboard (and `termium ctl picked` prints): short, for pasting to an agent. */
export function pickedText(p: Picked, session?: string): string {
  const ctl = `termium ctl${session && session !== "default" ? ` -s ${session}` : ""}`;
  return [
    `Picked in termium: ${pickedLine(p)}`,
    `page: ${p.url}`,
    p.frame ? `frame: ${p.frame}` : "",
    `selector: ${p.selector}${p.shadow ? " (in a shadow root)" : ""}`,
    p.text ? `text: ${clip(p.text, 200)}` : "",
    `html: ${clip(p.html, 200)}`,
    `act on it: ${ctl} click ${p.ref} (or type ${p.ref} TEXT)`,
  ]
    .filter(Boolean)
    .join("\n");
}
