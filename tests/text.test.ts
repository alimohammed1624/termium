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
