import { expect, test } from "bun:test";
import { clipboardViaTmux, setClipboard } from "../src/terminal";

const tmux = { setClipboard: "external", passthrough: "on", maxBytes: 1024 * 1024 };
const copy = setClipboard("hé");
const wrapped = `\x1bPtmux;${copy.replaceAll("\x1b", "\x1b\x1b")}\x1b\\`;

test("a copy goes through tmux's passthrough, unless tmux takes it itself", () => {
  expect(clipboardViaTmux(copy, tmux)).toEqual({ data: wrapped, failed: null });
  expect(clipboardViaTmux(copy, { ...tmux, setClipboard: "off" }).data).toBe(wrapped);
  expect(clipboardViaTmux(copy, { ...tmux, setClipboard: "on" }).data).toBe(copy);
  // tmux doesn't say (before 3.3 it has no such option, and always passes it on).
  expect(clipboardViaTmux(copy, { ...tmux, setClipboard: "", passthrough: "" }).data).toBe(wrapped);
});

test("only the clipboard escapes change", () => {
  const picture = "\x1b_Ga=d,d=I,i=7,q=2\x1b\\";
  const other = "\x1b]2;title\x07text\x1b[0m";
  expect(clipboardViaTmux(picture + copy + other, tmux).data).toBe(picture + wrapped + other);
});

test("a copy tmux would drop is left out, with the reason", () => {
  expect(clipboardViaTmux(`a${copy}b`, { ...tmux, passthrough: "off" })).toEqual({ data: "ab", failed: "tmux has allow-passthrough off" });
  expect(clipboardViaTmux(copy, { ...tmux, passthrough: "off", setClipboard: "on" }).failed).toBeNull();
  const long = setClipboard("x".repeat(1_000_000));
  for (const setting of ["external", "on"]) {
    expect(clipboardViaTmux(long, { ...tmux, setClipboard: setting })).toEqual({ data: "", failed: "too long for tmux" });
  }
});
