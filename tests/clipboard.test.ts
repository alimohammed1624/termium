import { expect, test } from "bun:test";
import { setClipboard, takeCopies, throughTmux } from "../src/terminal";

test("copies are taken out of the output, and nothing else is", () => {
  const picture = "\x1b_Ga=d,d=I,i=7,q=2\x1b\\";
  const title = "\x1b]2;title\x07";
  const bell = "\x1b]52;c;eA==\x07";
  expect(takeCopies(picture + setClipboard("hé") + title + bell + "text\x1b[0m")).toEqual({
    data: picture + title + "text\x1b[0m",
    copies: [setClipboard("hé"), bell],
  });
  expect(takeCopies(picture)).toEqual({ data: picture, copies: [] });
});

test("one passthrough sequence holds all it's given, every ESC doubled", () => {
  expect(throughTmux("\x1b]52;c;eA==\x1b\\\x1b_Gi=1,a=q;AAAA\x1b\\")).toBe(
    "\x1bPtmux;\x1b\x1b]52;c;eA==\x1b\x1b\\\x1b\x1b_Gi=1,a=q;AAAA\x1b\x1b\\\x1b\\",
  );
});
