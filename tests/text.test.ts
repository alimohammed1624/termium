import { describe, expect, test } from "bun:test";
import { LineEdit, distinctTitles, fade, fadeFit, fit, splitPaths, toUrl, truncate, width } from "../src/text";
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

describe("distinctTitles", () => {
  const tab = (title: string, url: string) => ({ title, url });

  test("unique titles stay unchanged", () => {
    expect(distinctTitles([tab("A", "https://a.com/"), tab("B", "https://a.com/")], 22)).toEqual(["A", "B"]);
  });

  test("adds the shortest part that differs", () => {
    expect(
      distinctTitles(
        [
          tab("Pull requests", "https://github.com/me/termium/pulls"),
          tab("Pull requests", "https://github.com/me/herdr/pulls"),
          tab("Other", "https://github.com/me/x"),
        ],
        30,
      ),
    ).toEqual(["Pull requests · termium", "Pull requests · herdr", "Other"]);
  });

  test("hosts and ports", () => {
    expect(distinctTitles([tab("T", "http://127.0.0.1:8000/"), tab("T", "http://localhost:8000/")], 22)).toEqual([
      "T · 127.0.0.1",
      "T · localhost",
    ]);
    expect(distinctTitles([tab("T", "http://localhost:3000/"), tab("T", "http://localhost:3001/")], 22)).toEqual([
      "T · :3000",
      "T · :3001",
    ]);
  });

  test("query and fragment", () => {
    expect(distinctTitles([tab("S", "https://a.com/?q=1"), tab("S", "https://a.com/?q=2")], 22)).toEqual([
      "S · ?q=1",
      "S · ?q=2",
    ]);
  });

  test("titles that only differ past the cut count as the same", () => {
    const out = distinctTitles(
      [tab("A very long page title one", "https://a.com/x"), tab("A very long page title two", "https://a.com/y")],
      22,
    );
    expect(out).toEqual(["A very long page… · x", "A very long page… · y"]);
    for (const s of out) expect(width(s)).toBeLessThanOrEqual(22);
  });

  test("the title gives way to the part, which is cut only past a minimum title", () => {
    expect(
      distinctTitles([tab("Dashboard overview", "https://one.example.com/"), tab("Dashboard overview", "https://two.example.com/")], 22),
    ).toEqual(["Dashboard overv… · one", "Dashboard overv… · two"]);
    const out = distinctTitles(
      [tab("Dashboard overview", "https://a.com/production-west"), tab("Dashboard overview", "https://a.com/staging-north")],
      22,
    );
    expect(out).toEqual(["Dashboa… · production…", "Dashboa… · staging-no…"]);
  });

  test("hosts that differ in a label", () => {
    expect(
      distinctTitles([tab("G", "https://metrics-production-eu.example.com/"), tab("G", "https://metrics-production-us.example.com/")], 22),
    ).toEqual(["G · …ics-production-eu", "G · …ics-production-us"]);
  });

  test("same parts in another order fall back to the whole URL, keeping its end", () => {
    const out = distinctTitles([tab("T", "https://a.com/x/y"), tab("T", "https://a.com/y/x")], 12);
    expect(out).toEqual(["T · …com/x/y", "T · …com/y/x"]);
  });

  test("a part cut short that no longer differs shows its end instead", () => {
    const a = "a".repeat(30);
    const out = distinctTitles([tab("Docs", `http://h/docs${a}1`), tab("Docs", `http://h/docs${a}2`)], 22);
    expect(out).toEqual([`Docs · …${"a".repeat(13)}1`, `Docs · …${"a".repeat(13)}2`]);
  });

  test("a label never copies another tab's title", () => {
    const out = distinctTitles(
      [tab("Docs", "http://h:1/docs/a"), tab("Docs", "http://h:1/docs/b"), tab("Docs · a", "http://h:1/literal")],
      22,
    );
    expect(out[2]).toBe("Docs · a");
    expect(new Set(out).size).toBe(3);
  });

  test("prefers host and path over query and fragment", () => {
    expect(
      distinctTitles([tab("Docs", "https://a.com/project-alpha?a"), tab("Docs", "https://a.com/project-bravo?b")], 22),
    ).toEqual(["Docs · project-alpha", "Docs · project-bravo"]);
  });

  test("www and bare host are different URLs", () => {
    expect(distinctTitles([tab("D", "https://www.x.com/d"), tab("D", "https://x.com/d")], 22)).toEqual([
      "D · www.x.com",
      "D · x.com/d",
    ]);
  });

  test("labels that still look alike keep moving until they differ, whatever the tab order", () => {
    const y = "y".repeat(24), t = "t".repeat(24);
    const tabs = [
      tab("Chain", `http://h/chain/a/${y}A${t}`),
      tab("Chain", `http://h/chain/${y}B${t}b`),
      tab("Chain", `http://h/chain/${y}C${t}c`),
      tab("Chain · a", "http://h/l1"),
      tab("Chain · …ttttttttttttt", "http://h/l2"),
    ];
    for (const order of [[0, 1, 2, 3, 4], [1, 2, 0, 3, 4], [3, 4, 2, 1, 0]]) {
      const out = distinctTitles(order.map((i) => tabs[i]!), 22);
      expect(new Set(out).size).toBe(5);
      for (const s of out) expect(width(s)).toBeLessThanOrEqual(22);
    }
  });

  test("tabs with fewer labels left choose first", () => {
    const p = "p".repeat(24), y = "y".repeat(24), q = "q".repeat(35);
    const out = distinctTitles(
      [tab("Lock", `http://h/lock/${p}X${y}z/${q}D${y}`), tab("Lock", `http://h/lock/${p}Y${y}y/${q}E${y}`), tab("Lock", `http://h/lock/${p}Z${y}y`)],
      22,
    );
    expect(new Set(out).size).toBe(3);
  });

  test("a literal title on the same URL as a labelled tab stays its own", () => {
    const out = distinctTitles([tab("Docs", "http://h/same/a"), tab("Docs", "http://h/same/b"), tab("Docs · a", "http://h/same/a")], 22);
    expect(out[2]).toBe("Docs · a");
    expect(new Set(out).size).toBe(3);
  });

  test("the scheme tells URLs apart when nothing else does", () => {
    expect(distinctTitles([tab("D", "http://h/a"), tab("D", "https://h/a")], 22)).toEqual(["D · http:", "D · https:"]);
  });

  test("where no single part is one tab's own, a few together are shown", () => {
    const grid = (title: string, urls: string[]) => distinctTitles(urls.map((u) => tab(title, u)), 22);
    expect(grid("Reference", ["v1/users", "v1/orders", "v2/users", "v2/orders"].map((p) => `https://docs.example.com/${p}/reference`))).toEqual([
      "Reference · v1/users",
      "Reference · v1/orders",
      "Reference · v2/users",
      "Reference · v2/orders",
    ]);
    // Owners and repositories, short and longer than fits.
    for (const [a, b] of [["me", "upstream"], ["alimohammed1624", "someorganisation"]]) {
      const urls = [`${a}/termium`, `${a}/herdr`, `${b}/termium`, `${b}/herdr`].map((p) => `https://github.com/${p}/pulls`);
      const out = grid("Pull requests", urls);
      expect(new Set(out).size).toBe(4);
      for (const l of out) expect(width(l)).toBeLessThanOrEqual(22);
    }
    expect(new Set(grid("Admin", ["staging", "prod"].flatMap((h) => ["billing", "reports"].map((p) => `https://${h}.example.com/${p}`)))).size).toBe(4);
    // Only the scheme and the host together.
    expect(new Set(grid("Issues", ["http://a.com/", "https://a.com/", "http://b.org/", "https://c.org/"])).size).toBe(4);
    // Twins, with twin pages under them.
    expect(new Set(grid("Home", ["http://[::1]:4391/", "https://[::1]:4391/", "http://[::1]:4391/a", "https://[::1]:4391/a"])).size).toBe(4);
  });

  test("URLs that differ only in the middle of a long part show that place", () => {
    const names = ["web1", "web2", "web3", "web4", "web5", "web6"];
    for (const url of [
      (n: string) => `https://g.com/d/abc/node?orgId=1&var-instance=${n}&from=now-6h&to=now`,
      (n: string) => `https://github.com/o/r/pulls?q=is:pr+is:open+label:${n}+sort:updated-desc`,
      (n: string) => `https://app.com/#/workspaces/${n}/settings/members`,
      (n: string) => `https://a.com/release-notes-for-${n}-edition-of-product`,
    ]) {
      const out = distinctTitles(names.map((n) => tab("Node metrics", url(n))), 22);
      out.forEach((l, i) => {
        expect(l).toContain(names[i]!);
        expect(width(l)).toBeLessThanOrEqual(22);
      });
      expect(distinctTitles(names.slice(0, 2).map((n) => tab("Node metrics", url(n))), 22)).toEqual(out.slice(0, 2));
    }
  });

  test("a bare # or ? isn't another URL", () => {
    expect(distinctTitles([tab("T", "https://a.com/x"), tab("T", "https://a.com/x#")], 22)).toEqual(["T", "T"]);
    expect(distinctTitles([tab("T", "https://a.com/#a"), tab("T", "https://a.com/?#a")], 22)).toEqual(["T", "T"]);
  });

  test("a huge URL is quick to label", () => {
    const big = "x".repeat(1_000_000);
    const t0 = performance.now();
    const out = distinctTitles([tab("T", `https://a.com/one#${big}`), tab("T", `https://a.com/two#${big}1`)], 22);
    expect(out).toEqual(["T · one", "T · two"]);
    expect(performance.now() - t0).toBeLessThan(200);
    // A data: URL's base64 has thousands of "/" in it.
    const base64 = "abcdefghijklmnopqrstuvwxyz0123456789/".repeat(30_000);
    const t1 = performance.now();
    const data = distinctTitles([tab("T", `data:text/html;base64,${base64}one`), tab("T", `data:text/html;base64,${base64}two`)], 22);
    expect(new Set(data).size).toBe(2);
    expect(performance.now() - t1).toBeLessThan(200);
  });

  test("a trailing slash tells URLs apart", () => {
    expect(new Set(distinctTitles([tab("R", "http://h/slash"), tab("R", "http://h/slash/")], 22)).size).toBe(2);
  });

  test("tabs on the same URL, or with no URL, are left alone", () => {
    expect(distinctTitles([tab("T", "https://a.com/"), tab("T", "https://a.com/")], 22)).toEqual(["T", "T"]);
    expect(distinctTitles([tab("New Tab", ""), tab("New Tab", "")], 22)).toEqual(["New Tab", "New Tab"]);
    // Two on one URL and a third elsewhere: the third still stands out.
    expect(
      distinctTitles([tab("T", "https://a.com/"), tab("T", "https://a.com/"), tab("T", "https://b.com/")], 22),
    ).toEqual(["T · a", "T · a", "T · b"]);
  });

  test("decodes the part and strips controls", () => {
    expect(distinctTitles([tab("T", "https://a.com/caf%C3%A9"), tab("T", "https://a.com/x%07y")], 22)).toEqual([
      "T · café",
      "T · xy",
    ]);
  });
});
