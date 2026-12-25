import { describe, expect, test } from "bun:test";
import { LineEdit, fade, fadeFit, fit, splitPaths, toUrl, truncate, width } from "../src/text";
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

describe("fade", () => {
  const sgr = (r: number, g: number, b: number) => `\x1b[38;2;${r};${g};${b}m`;
  test("text that fits is unchanged", () => {
    expect(fade("hello", 5, "ffffff", "000000")).toBe("hello");
  });
  test("cut-off text ends in 3 cells shading toward the background", () => {
    // The cut lands on the blank after "hello": the fade covers letters, not the blank.
    const out = fade("hello world", 6, "ffffff", "000000");
    expect(out).toBe(`he${sgr(191, 191, 191)}l${sgr(128, 128, 128)}l${sgr(64, 64, 64)}o${sgr(255, 255, 255)}`);
    expect(width(out)).toBe(5);
    expect(out).not.toContain("…");
  });
  test("fills the full width when the cut lands on a letter", () => {
    const out = fade("abcdefghij", 6, "ffffff", "000000");
    expect(out).toBe(`abc${sgr(191, 191, 191)}d${sgr(128, 128, 128)}e${sgr(64, 64, 64)}f${sgr(255, 255, 255)}`);
    expect(width(out)).toBe(6);
  });
  test("wide characters and short fields", () => {
    expect(width(fade("日本語テキスト", 5, "ffffff", "000000"))).toBe(4);
    // Wide letters: the fade covers about 3 columns, not 3 letters.
    expect(fade("日本語テキスト", 8, "ffffff", "000000")).toBe(`日本${sgr(170, 170, 170)}語${sgr(85, 85, 85)}テ${sgr(255, 255, 255)}`);
    expect(fade("abc", 2, "ffffff", "000000")).toBe(`a${sgr(128, 128, 128)}b${sgr(255, 255, 255)}`);
    expect(fade("abc", 0, "ffffff", "000000")).toBe("");
  });
  test("a cut that leaves nothing to fade keeps the ellipsis", () => {
    expect(fade("all day 🔥🔥🔥🔥", 11, "ffffff", "000000")).toBe("all day 🔥…");
    expect(fade("I ❤️❤️❤️", 5, "ffffff", "000000")).toBe("I ❤️…");
    expect(fade("日本語", 1, "ffffff", "000000")).toBe("…");
    expect(fade(" is available", 1, "ffffff", "000000")).toBe("…");
    expect(fade("x          y", 5, "ffffff", "000000")).toBe("x   …");
    expect(fade("🔥🔥 all day long", 7, "ffffff", "000000")).not.toContain("…");
  });
  test("losing only trailing blanks is no cut", () => {
    expect(fade(" showing tab 1  ", 14, "ffffff", "000000")).toBe(" showing tab 1");
    expect(fade("ab    ", 4, "ffffff", "000000")).toBe("ab  ");
  });
  test("controls are blanked and fadeFit pads to the width", () => {
    expect(fade("a\x1bb", 5, "ffffff", "000000")).toBe("a b");
    const out = fadeFit("hello world", 6, "ffffff", "000000");
    expect(width(out)).toBe(6);
    expect(out.endsWith(" ")).toBe(true);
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
  test.each([
    ["emoji", "😀".repeat(25)],
    ["mixed", "abc" + "😀x".repeat(30)],
    ["joined emoji", "👩‍👩‍👧".repeat(20)],
    ["combining marks", "e\u0301".repeat(60)],
    ["flags", "🇫🇷🇩🇪".repeat(15)],
    ["wide", "漢字".repeat(30)],
  ])("scrolls by whole characters: %s", (_name, text) => {
    const whole = [...new Intl.Segmenter().segment(text)].map((s) => s.segment);
    const e = new LineEdit(text, false);
    for (let at = whole.length; at >= 0; at--) {
      for (const n of [1, 2, 3, 20, 41]) {
        const v = e.view(n);
        const shown = [...new Intl.Segmenter().segment(v.text.replace(/…$/, ""))].map((s) => s.segment);
        // A run of the text's own characters, with the cursor inside the field.
        expect(whole.some((_, i) => shown.every((c, j) => c === whole[i + j]))).toBe(true);
        expect(Bun.stringWidth(v.text)).toBeLessThanOrEqual(n);
        expect(v.cursorCol).toBeLessThan(n);
        // What is left of the cursor is the end of what comes before it.
        const before = whole.slice(0, at);
        while (Bun.stringWidth(before.join("")) > v.cursorCol) before.shift();
        expect(Bun.stringWidth(before.join(""))).toBe(v.cursorCol);
        expect(v.text.startsWith(before.join(""))).toBe(true);
        if (n >= 20) expect(before.length > 0).toBe(at > 0);
      }
      e.key(key("ArrowLeft"));
    }
  });
});

describe("splitPaths", () => {
  test("quotes and escapes", () => {
    expect(splitPaths(`a.txt "my file.pdf" b\\ c.png  'd e'`)).toEqual(["a.txt", "my file.pdf", "b c.png", "d e"]);
    expect(splitPaths("   ")).toEqual([]);
  });
  test.each([
    [`/x/O'Brien.txt`, [`/x/O'Brien.txt`]],
    [`O'Brien.txt D'Arcy.txt 'my file.txt'`, [`O'Brien.txt`, `D'Arcy.txt`, `my file.txt`]],
    [`O'Brien's.txt a.txt`, [`O'Brien's.txt`, `a.txt`]],
    [`/x/'Tis.txt /x/'Twas.txt 5".txt 7".txt`, [`/x/'Tis.txt`, `/x/'Twas.txt`, `5".txt`, `7".txt`]],
    [`'Twas.txt O'Brien.txt`, [`'Twas.txt`, `O'Brien.txt`]],
    [`/x/'n'.txt "Heroes".txt`, [`/x/'n'.txt`, `"Heroes".txt`]],
    // Escaped or quoted elsewhere in the path.
    [`/x/Pat\\ O'Brien's\\ notes.txt b.txt`, [`/x/Pat O'Brien's notes.txt`, `b.txt`]],
    [`'/x/My Docs'/O'Brien's.txt`, [`/x/My Docs/O'Brien's.txt`]],
    // What shells and terminals write for a name with an apostrophe.
    [`'/x/O'\\''Brien.txt' '/x/O'"'"'Brien.txt' /x/O\\'Brien.txt "/x/O'Brien.txt"`, Array(4).fill(`/x/O'Brien.txt`)],
    [`~/'my file.txt' "/x/my dir"/a.txt ''`, [`~/my file.txt`, `/x/my dir/a.txt`, ``]],
  ])("quotes that are part of a name stay: %s", (text, paths) => {
    expect(splitPaths(text)).toEqual(paths);
  });
  test("a word that is a file as typed is not unquoted", () => {
    const files = [`/x/'dir'/a.txt`, `'n'`, `b\\c.txt`];
    expect(splitPaths(`/x/'dir'/a.txt 'n' b\\c.txt 'n o'`, (f) => files.includes(f))).toEqual([...files, "n o"]);
    expect(splitPaths(`O\\'Brien.txt 'O'\\''Brien.txt'`, (f) => f === "O'Brien.txt")).toEqual(["O'Brien.txt", "O'Brien.txt"]);
    // Only the spaces escaped, as some terminals paste a dropped file.
    const album = `/David Bowie/"Heroes"/01.mp3`;
    expect(splitPaths(`/David\\ Bowie/"Heroes"/01.mp3 /David\\ Bowie/"Low"/02.mp3`, (f) => f === album)).toEqual([album, "/David Bowie/Low/02.mp3"]);
  });
});

describe("control characters never reach the terminal", () => {
  test("C0 and C1 controls are replaced", () => {
    expect(fit("evil\x1b]52;c;AAAA\x07title\x9b2J", 30)).not.toMatch(/[\x00-\x1f\x7f-\x9f]/);
    expect(truncate("a\x1b[31mb", 10)).toBe("a [31mb");
  });
});
