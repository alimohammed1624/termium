import { expect, test } from "bun:test";
import { helpLines } from "../src/app";
import { width } from "../src/text";

const KEYS: [string, string][] = [
  ["Alt+= / Alt+- / Alt+0", "zoom in / out / reset"],
  ["", ""],
  ["Ctrl+B then…", ""],
  ["h j k l", "focus pane left/down/up/right"],
  ["v / -", "split right / down"],
  ["d", "detach (termium attach resumes)"],
];
const words = (lines: [string, string][]) => lines.flat().join(" ").split(/\s+/).filter(Boolean).sort();
/** Every character but spaces (a word longer than its column is broken). */
const letters = (lines: [string, string][]) => [...lines.flat().join("").replaceAll(" ", "")].sort().join("");

test("the key reference is one row an entry where descriptions fit", () => {
  expect(helpLines(KEYS, 56, 40)).toEqual({ keyW: 21, lines: KEYS });
});

test("narrower, it wraps to the width without losing a word", () => {
  for (let w = 55; w >= 28; w--) {
    const { keyW, lines } = helpLines(KEYS, w, 40);
    expect(lines.length).toBeGreaterThan(KEYS.length);
    for (const [key, desc] of lines) {
      if (desc) expect(width(key)).toBeLessThanOrEqual(keyW);
      expect(2 + (desc ? keyW + 2 + width(desc) : width(key))).toBeLessThanOrEqual(w);
    }
    expect(words(lines)).toEqual(words(KEYS));
  }
});

test("with too few rows for all of it, it wraps what it can and cuts no key", () => {
  for (let w = 55; w >= 12; w--) {
    let cut = Infinity;
    for (let rows = KEYS.length; rows <= 60; rows++) {
      const { keyW, lines } = helpLines(KEYS, w, rows);
      expect(lines.length).toBeLessThanOrEqual(rows);
      for (const [key, desc] of lines) if (desc) expect(width(key)).toBeLessThanOrEqual(keyW);
      expect(letters(lines)).toEqual(letters(KEYS));
      const now = lines.filter(([, desc]) => width(desc) > w - 4 - keyW).length;
      expect(now).toBeLessThanOrEqual(cut); // more rows never cut more
      cut = now;
    }
    expect(cut).toBe(0);
  }
});

test("no spare rows, or hardly any columns: one row an entry", () => {
  expect(helpLines(KEYS, 40, KEYS.length - 2)).toEqual({ keyW: 21, lines: KEYS });
  for (let w = 1; w < 10; w++) expect(helpLines(KEYS, w, 40).lines).toEqual(KEYS);
  expect(helpLines(KEYS, 24, 40).lines.length).toBeGreaterThan(KEYS.length);
});
