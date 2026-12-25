import { describe, expect, test } from "bun:test";
import { LineEdit, fit, splitPaths, toUrl, truncate } from "../src/text";
import type { KeyEvent } from "../src/input";

const key = (k: string, mods: Partial<KeyEvent["mods"]> = {}, text = ""): KeyEvent => ({
  type: "key", key: k, code: "", vk: 0, text, event: "press", location: 0, legacy: false,
  mods: { shift: false, alt: false, ctrl: false, meta: false, ...mods },
});

describe("toUrl", () => {
  test.each([
    ["example.com", "https://example.com"],
    ["example.com/a?b=c", "https://example.com/a?b=c"],
    ["localhost:3000", "http://localhost:3000"],
    ["127.0.0.1:8080/x", "http://127.0.0.1:8080/x"],
    ["http://foo", "http://foo"],
    ["about:blank", "about:blank"],
    ["hello world", "https://duckduckgo.com/?q=hello%20world"],
    ["what is 2+2", "https://duckduckgo.com/?q=what%20is%202%2B2"],
    ["  ", null],
  ])("%p", (input, expected) => {
    expect(toUrl(input)).toBe(expected);
  });
});

describe("truncate / fit", () => {
  test("cuts by display width with an ellipsis", () => {
    expect(truncate("hello world", 6)).toBe("hello…");
    expect(truncate("日本語テキスト", 5)).toBe("日本…");
    expect(fit("ab", 4)).toBe("ab  ");
  });
});

describe("LineEdit", () => {
  test("typing replaces a selected-all value", () => {
    const e = new LineEdit("https://old.example", true);
    e.key(key("n", {}, "n"));
    expect(e.text).toBe("n");
  });
  test("Delete after pasting a joiner between two emoji removes one character", () => {
    const e = new LineEdit("👩👩Z", false);
    e.key(key("Home"));
    e.key(key("ArrowRight"));
    e.paste("\u200d");
    e.key(key("Delete"));
    expect(e.text).toBe("👩\u200d👩");
  });
  test("Delete removes no more than the character the cursor is in or before", () => {
    for (const [text, rest] of [["abc", "bc"], ["👩‍👩‍👧Z", "Z"], ["🇫🇷Z", "Z"]] as const) {
      const e = new LineEdit(text, false);
      e.key(key("Home"));
      e.key(key("Delete"));
      expect(e.text).toBe(rest);
    }
    // Ctrl+Left stops after the slash, inside "/" + accent.
    const e = new LineEdit("a/\u0301bc", false);
    e.key(key("ArrowLeft", { ctrl: true }));
    e.key(key("Delete"));
    expect(e.text).toBe("a/bc");
    e.insert("\u0301");
    e.key(key("ArrowLeft", { ctrl: true }));
    e.key(key("ArrowRight"));
    expect(e.cursor).toBe(3);
  });
  test.each([["कत", "स्व"], ["🇫🇷", "🇺🇸"], ["👩", "👩‍👧"]])("typing before %s a code point at a time keeps the order", (text, typed) => {
    const e = new LineEdit(text, false);
    e.key(key("Home"));
    if (text === "कत") e.key(key("ArrowRight"));
    const at = e.cursor;
    for (const ch of typed) e.key(key(ch, {}, ch));
    expect(e.text).toBe(text.slice(0, at) + typed + text.slice(at));
  });
  test("cursor movement, word delete and submit", () => {
    const e = new LineEdit("", false);
    e.insert("foo bar");
    e.key(key("Backspace", { ctrl: true }));
    expect(e.text).toBe("foo ");
    e.key(key("Home"));
    e.key(key("x", {}, "x"));
    expect(e.text).toBe("xfoo ");
    expect(e.key(key("Enter"))).toBe("submit");
    expect(e.key(key("Escape"))).toBe("cancel");
  });
  test("paste strips newlines", () => {
    const e = new LineEdit("", false);
    e.insert("a\nb\tc");
    expect(e.text).toBe("a b c");
  });
});

describe("splitPaths", () => {
  test("quotes and escapes", () => {
    expect(splitPaths(`a.txt "my file.pdf" b\\ c.png  'd e'`)).toEqual(["a.txt", "my file.pdf", "b c.png", "d e"]);
    expect(splitPaths("   ")).toEqual([]);
  });
});

describe("control characters never reach the terminal", () => {
  test("C0 and C1 controls are replaced", () => {
    expect(fit("evil\x1b]52;c;AAAA\x07title\x9b2J", 30)).not.toMatch(/[\x00-\x1f\x7f-\x9f]/);
    expect(truncate("a\x1b[31mb", 10)).toBe("a [31mb");
  });
});
