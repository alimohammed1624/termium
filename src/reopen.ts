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

/** A page's history as Page.getNavigationHistory gives it (`kept`: the ids of those withKept added). */
export interface NavHistory {
  currentIndex: number;
  entries: HistoryEntry[];
  kept?: Set<number>;
}

/**
 * What a page had behind and ahead of it when it was closed, oldest first.
 * Reopened, they go either side of `base`, an entry of its own list (its
 * first real one if not given); its own before that are among these already.
 */
export interface KeptHistory {
  back: HistoryEntry[];
  forward: HistoryEntry[];
  base?: { id: number; index: number };
  /** The page went back before that entry. */
  left?: boolean;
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

/** Where in a reopened page's own list what's kept goes; -1 while it has no real entry yet. */
export function baseOf(h: NavHistory, kept: KeptHistory, blank: (url: string) => boolean): number {
  if (!kept.base) return h.entries.findIndex((e) => !blank(e.url));
  const i = h.entries.findIndex((e) => e.id === kept.base!.id);
  // (The page may have replaced that entry with another.)
  return i >= 0 ? i : Math.min(kept.base.index, h.entries.length - 1);
}

/**
 * A reopened page's history as the person sees it: what's kept either side
 * of its base entry. `going` stands for that one before there is one, or
 * when the page is `leaving` for it (a kept entry): what's kept is around
 * that then, and nothing of the page's own list is.
 */
export function withKept(h: NavHistory, k: KeptHistory, blank: (url: string) => boolean, going: HistoryEntry, leaving = false): NavHistory {
  const base = leaving ? -1 : baseOf(h, k, blank);
  const { back, forward } = k;
  const kept = new Set([...back, ...forward].map((e) => e.id));
  // The blank page a tab starts with stays first.
  const start = h.entries[0] && base !== 0 && blank(h.entries[0].url) ? [h.entries[0]] : [];
  if (base < 0) return { entries: [...start, ...back, going, ...forward], currentIndex: start.length + back.length, kept };
  const entries = [...start, ...back, h.entries[base]!, ...forward, ...h.entries.slice(base + 1)];
  const id = h.entries[h.currentIndex]?.id;
  // (Somewhere before the base only by the page's own doing: shown as the base.)
  const at = entries.findIndex((e) => e.id === id && !kept.has(e.id));
  return { entries, currentIndex: at >= 0 ? at : entries.indexOf(h.entries[base]!), kept };
}

export function countLeaves(n: SavedNode): number {
  return "url" in n ? 1 : countLeaves(n.a) + countLeaves(n.b);
}

/** Nothing in it but blank pages. */
export function isBlank(n: SavedNode): boolean {
  return "url" in n ? !n.url : isBlank(n.a) && isBlank(n.b);
}

/**
 * An order key for something put at `index` in `list`: between its
 * neighbours' keys, and after those of `closed` ones that were there. When
 * there's no number left between them, they are all numbered anew.
 */
export function posAt(list: { pos: number }[], index: number, closed: { pos: number }[] = []): number {
  const gone = closed.filter((c) => !list.includes(c));
  const key = () => {
    const before = list[index - 1]?.pos;
    const b = list[index]?.pos;
    const a = gone.reduce<number | undefined>((m, { pos: k }) => ((m === undefined || k > m) && (b === undefined || k < b) ? k : m), before);
    const pos = a !== undefined && b !== undefined ? (a + b) / 2 : a !== undefined ? a + 1 : b !== undefined ? b - 1 : 0;
    return pos === a || pos === b ? null : pos;
  };
  const pos = key();
  if (pos !== null) return pos;
  [...new Set([...list, ...gone])].sort((x, y) => x.pos - y.pos).forEach((t, i) => (t.pos = i));
  return key()!;
}

/** Moves an item of `list`; the order keys stay in place, so closed ones still fit between the same places. */
export function moveTo(list: { pos: number }[], from: number, to: number): void {
  const keys = list.map((t) => t.pos);
  const [item] = list.splice(from, 1);
  list.splice(to, 0, item!);
  list.forEach((t, i) => (t.pos = keys[i]!));
}
