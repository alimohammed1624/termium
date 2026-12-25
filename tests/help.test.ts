import { expect, test } from "bun:test";
import { helpLines } from "../src/app";
import { width } from "../src/text";

const KEYS: [string, string][] = [
  ["Alt+= / Alt+- / Alt+0", "zoom in / out / reset"],
  ["", ""],
  ["Ctrl+B then…", ""],
  ["h j k l", "focus pane left/down/up/right"],
  ["d", "detach (termium attach resumes)"],
];
const words = (lines: [string, string][]) => lines.flat().join(" ").split(/\s+/).filter(Boolean).sort();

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

test("without rows to wrap in (or columns for the longest word), it stays one row an entry", () => {
  expect(helpLines(KEYS, 40, KEYS.length).lines).toEqual(KEYS);
  expect(helpLines(KEYS, 20, 40).lines).toEqual(KEYS);
});
