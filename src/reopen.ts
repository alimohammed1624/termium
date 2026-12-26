// Reopening closed tabs and spaces: what's kept of them, their order, and a
// reopened page's back/forward list.
import type { SavedNode } from "./session";

/** Closed tabs and spaces kept for reopening; the oldest goes past this. */
export const CLOSED_MAX = 20;
/** History entries kept behind and ahead of a closed page's current one. */
export const KEEP_ENTRIES = 25;

export interface HistoryEntry {
  id: number;
  url: string;
  title: string;
}

/** A page's history as Page.getNavigationHistory gives it. */
export interface NavHistory {
  currentIndex: number;
  entries: HistoryEntry[];
}

/** What a page had behind and ahead of it when it was closed, oldest first. */
export interface KeptHistory {
  back: HistoryEntry[];
  forward: HistoryEntry[];
}

/** A closed tab: its splits with their addresses, and each page's history (leftmost first) where it could be read. */
export interface ClosedTab {
  root: SavedNode;
  focus: number;
  zoomed: boolean;
  history: Promise<KeptHistory | undefined>[];
  /** Its order key in its space (see Tab.pos in app.ts). */
  pos: number;
  /** It has pages of another DevTools client's own browser context: not reopened. */
  foreign: boolean;
}

/** The entries either side of the current one, without those `blank` says aren't real pages. */
export function keepAround(h: NavHistory, blank: (url: string) => boolean): KeptHistory {
  const real = (list: HistoryEntry[]) => list.filter((e) => !blank(e.url));
  return {
    back: real(h.entries.slice(0, Math.max(0, h.currentIndex))).slice(-KEEP_ENTRIES),
    forward: real(h.entries.slice(h.currentIndex + 1)).slice(0, KEEP_ENTRIES),
  };
}

/**
 * A reopened page's history as the person sees it: what's kept goes either
 * side of the first real entry of its own. Before there is one, `loading`
 * (where the page is going) stands for it; `next` does while the page is on
 * its way to a kept entry, which takes that place.
 */
export function withKept(h: NavHistory, kept: KeptHistory, blank: (url: string) => boolean, loading: HistoryEntry, next?: HistoryEntry): NavHistory {
  const base = h.entries.findIndex((e) => !blank(e.url));
  const { back, forward } = kept;
  if (base < 0) return { entries: [...back, loading, ...forward], currentIndex: back.length };
  const past = h.currentIndex < base ? 0 : back.length + (h.currentIndex > base ? forward.length : 0);
  return {
    entries: [...h.entries.slice(0, base), ...back, next ?? h.entries[base]!, ...forward, ...h.entries.slice(base + 1)],
    currentIndex: h.currentIndex + past,
  };
}

/**
 * Going from the entry they're kept around (`from`) to the kept one with
 * this id: that entry, and what's kept around it then. Null if none has it.
 */
export function stepKept(kept: KeptHistory, id: number, from: HistoryEntry): { entry: HistoryEntry; kept: KeptHistory } | null {
  const all = [...kept.back, from, ...kept.forward];
  const i = all.findIndex((e) => e.id === id && e !== from);
  if (i < 0) return null;
  return { entry: all[i]!, kept: { back: all.slice(0, i), forward: all.slice(i + 1) } };
}

export function countLeaves(n: SavedNode): number {
  return "url" in n ? 1 : countLeaves(n.a) + countLeaves(n.b);
}

/** Nothing in it but blank pages. */
export function isBlank(n: SavedNode): boolean {
  return "url" in n ? !n.url : isBlank(n.a) && isBlank(n.b);
}

/** An order key for something put at `index` in `list`: between its neighbours' keys. */
export function posAt(list: { pos: number }[], index: number): number {
  const a = list[index - 1]?.pos;
  const b = list[index]?.pos;
  if (a !== undefined && b !== undefined) return (a + b) / 2;
  return a !== undefined ? a + 1 : b !== undefined ? b - 1 : 0;
}

/** Moves an item of `list`; the order keys stay in place, so closed ones still fit between the same places. */
export function moveTo(list: { pos: number }[], from: number, to: number): void {
  const keys = list.map((t) => t.pos);
  const [item] = list.splice(from, 1);
  list.splice(to, 0, item!);
  list.forEach((t, i) => (t.pos = keys[i]!));
}
