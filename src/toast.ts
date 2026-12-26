// Toasts: short notes stacked in the bottom-right corner of the pages, each
// with a line along its bottom that shrinks until the toast goes. Hovering
// one pauses its timer; clicking it dismisses it (or runs its action).
import type { Rect } from "./layout";
import { truncate, width } from "./text";

export interface ToastAction {
  label: string;
  run: () => void;
}

export interface Toast {
  id: number;
  text: string;
  /** Its full time, ms. */
  ms: number;
  /** Time left when the timer last (re)started or paused, ms. */
  left: number;
  /** When the timer last started; null while paused (hovered). */
  since: number | null;
  action?: ToastAction;
}

/** Where a toast is drawn: rows of text, then its timer line. */
export interface ToastBox {
  toast: Toast;
  row: number;
  col: number;
  cols: number;
  rows: number;
  lines: string[];
  /** What ends the first row: the action's label as shown ("" if none), then the close mark. */
  action: string;
  close: string;
  /** Columns [start, end) of the action label on the first row. */
  actionHit: [number, number] | null;
}

export const TOAST_MAX_COLS = 60;
export const TOAST_MAX_LINES = 3;
/** Most toasts kept at once (see dropToast). */
export const TOAST_MAX = 5;
/** A pointer left still over a toast holds its timer this long, ms (it may have left the window from there: terminals don't say). */
export const HOVER_MS = 10_000;
/** A press this soon after one that dismissed a toast, in the same place, is that click's double-click, ms. */
export const AGAIN_MS = 400;
const CLOSE = " ✕ ";

export function remaining(t: Toast, now: number): number {
  return t.since === null ? t.left : t.left - (now - t.since);
}

export function pause(t: Toast, now: number): void {
  if (t.since === null) return;
  t.left = remaining(t, now);
  t.since = null;
}

export function resume(t: Toast, now: number): void {
  if (t.since !== null) return;
  t.since = now;
}

/** Which toast goes when there are too many: the oldest, but one with an action or under the pointer only if all others are (never the newest). */
export function dropToast(toasts: Toast[], hovered: Toast | null): Toast {
  const newest = Math.max(...toasts.map((t) => t.id));
  const old = toasts.filter((t) => t.id !== newest).sort((a, b) => a.id - b.id);
  return old.find((t) => t !== hovered && !t.action) ?? old.find((t) => t !== hovered) ?? old[0] ?? toasts[0]!;
}

/** Wraps text at spaces into lines at most `max` columns wide; past `most` lines, the last ends with "…". */
export function wrap(text: string, max: number, most: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (let word of text.replace(/[\s\p{Cc}]+/gu, " ").trim().split(" ")) {
    const next = line ? `${line} ${word}` : word;
    if (width(next) <= max) {
      line = next;
      continue;
    }
    if (line) lines.push(line);
    // A word longer than a line is cut over several.
    while (width(word) > max) {
      let cut = "";
      for (const ch of word) {
        if (width(cut + ch) > max) break;
        cut += ch;
      }
      if (!cut) break;
      lines.push(cut);
      word = word.slice(cut.length);
    }
    line = word;
  }
  if (line) lines.push(line);
  if (lines.length <= most) return lines;
  const kept = lines.slice(0, most);
  kept[most - 1] = truncate(`${kept[most - 1]} ${lines[most]}`, max);
  return kept;
}

/**
 * Lays toasts out in the bottom-right corner of `area`, the last at the
 * bottom, the ones before above; if they don't all fit, some aren't shown
 * (see dropToast).
 */
export function layoutToasts(toasts: Toast[], area: Rect, margin: number, hovered: Toast | null = null): ToastBox[] {
  const maxCols = Math.min(TOAST_MAX_COLS, area.cols - margin);
  if (maxCols < 12 || area.rows < 2) return [];
  const right = area.col + area.cols - margin; // one past the last column
  let boxes = toasts.map((t): ToastBox => {
    // The label gets at most half the room, the text the rest.
    const action = t.action ? ` ${truncate(t.action.label, Math.floor((maxCols - 1 - width(CLOSE)) / 2) - 2)} ` : "";
    const tail = action + CLOSE;
    const wrapped = wrap(t.text, Math.max(4, maxCols - 1 - width(tail)), TOAST_MAX_LINES);
    const lines = wrapped.length ? wrapped : [""]; // blank text: still a toast (its action, its close mark)
    const cols = Math.min(maxCols, 1 + Math.max(...lines.map(width)) + width(tail));
    const actionStart = right - width(tail);
    return {
      toast: t,
      row: 0,
      col: right - cols,
      cols,
      rows: lines.length + 1,
      lines,
      action,
      close: CLOSE,
      actionHit: action ? [actionStart, actionStart + width(action)] : null,
    };
  });
  // (A blank row between toasts.)
  while (boxes.reduce((n, b) => n + b.rows + 1, -1) > area.rows) {
    const drop = dropToast(boxes.map((b) => b.toast), hovered);
    boxes = boxes.filter((b) => b.toast !== drop);
  }
  let bottom = area.row + area.rows; // one past the last row free for a toast
  for (const b of boxes.reverse()) {
    b.row = bottom - b.rows;
    bottom = b.row - 1;
  }
  return boxes;
}

/** Both cover the same cells. */
export function sameBox(a: ToastBox, b: ToastBox): boolean {
  return a.row === b.row && a.col === b.col && a.rows === b.rows && a.cols === b.cols;
}

/**
 * The timer line: a thin line `fraction` of `cols` columns long, padded
 * with spaces. A full-height bar in eighths of a column would shrink more
 * finely, but it's a block, not a line; a toast is at most 60 columns
 * across, so a column at a time still goes smoothly.
 */
export function timerBar(fraction: number, cols: number): string {
  const n = Math.ceil(Math.max(0, Math.min(1, fraction)) * cols);
  return "▂".repeat(n) + " ".repeat(cols - n);
}
