import { describe, expect, test } from "bun:test";
import { KEEP_ENTRIES, baseOf, countLeaves, isBlank, keepAround, moveTo, posAt, withKept } from "../src/reopen";

const blank = (u: string) => u.startsWith("about:blank");
const e = (id: number, url = `u${id}`) => ({ id, url, title: "" });
const ids = (list: { id: number }[]) => list.map((x) => x.id);

describe("a closed page's history", () => {
  test("is what's either side of its entry, without blank pages", () => {
    const k = keepAround({ currentIndex: 3, entries: [e(1, "about:blank#x"), e(2), e(3), e(4), e(5)] }, blank);
    expect([ids(k.back), ids(k.forward)]).toEqual([[2, 3], [5]]);
    const many = keepAround({ currentIndex: 40, entries: Array.from({ length: 80 }, (_, i) => e(i)) }, blank);
    expect([many.back[0]!.id, many.back.length, many.forward.length]).toEqual([40 - KEEP_ENTRIES, KEEP_ENTRIES, KEEP_ENTRIES]);
  });

  test("goes around the first real entry of the reopened page's own", () => {
    const kept = { back: [e(2), e(3)], forward: [e(5)] };
    const at = (currentIndex: number, entries: ReturnType<typeof e>[]) => {
      const h = withKept({ currentIndex, entries }, kept, blank, e(0, "going"));
      return [ids(h.entries), h.entries[h.currentIndex]!.id];
    };
    expect(at(1, [e(10, "about:blank#y"), e(11)])).toEqual([[10, 2, 3, 11, 5], 11]);
    expect(at(2, [e(10, "about:blank#y"), e(11), e(12)])).toEqual([[10, 2, 3, 11, 5, 12], 12]);
    expect(at(0, [e(10, "about:blank#y"), e(11)])).toEqual([[10, 2, 3, 11, 5], 10]);
    // Still on its way there.
    expect(at(0, [e(10, "about:blank#y")])).toEqual([[10, 2, 3, 0, 5], 0]);
  });

  test("goes around the entry it was taken to; the browser's own before that isn't shown twice", () => {
    // Closed on 11, reopened (11 again), then Back to 3: 12 in the browser's list, after 11.
    const kept = { back: [e(2)], forward: [e(11), e(5)], base: { id: 12, index: 2 } };
    const own = [e(10, "about:blank#y"), e(11), e(12, "u3")];
    const h = withKept({ currentIndex: 2, entries: own }, kept, blank, e(0));
    expect([ids(h.entries), h.entries[h.currentIndex]!.id]).toEqual([[10, 2, 12, 11, 5], 12]);
    // The page went on from there, to 13.
    const on = withKept({ currentIndex: 3, entries: [...own, e(13)] }, { ...kept, forward: [] }, blank, e(0));
    expect([ids(on.entries), on.entries[on.currentIndex]!.id]).toEqual([[10, 2, 12, 13], 13]);
    // It replaced its entry: still there.
    expect(baseOf({ currentIndex: 2, entries: [own[0]!, own[1]!, e(14)] }, kept, blank)).toBe(2);
  });

  test("on the way to a kept entry, that one is where the page is", () => {
    const h = withKept({ currentIndex: 1, entries: [e(10, "about:blank#y"), e(11), e(12)] }, { back: [e(2)], forward: [e(11), e(12)] }, blank, e(3), true);
    expect([ids(h.entries), h.entries[h.currentIndex]!.id]).toEqual([[10, 2, 3, 11, 12], 3]);
  });
});

test("leaves are counted", () => {
  expect(countLeaves({ dir: "h", ratio: 0.5, a: { url: "a" }, b: { dir: "v", ratio: 0.3, a: { url: "b" }, b: { url: "c" } } })).toBe(3);
});

test("order keys: new ones go between, and moving keeps the places", () => {
  const list = [{ n: "a", pos: 0 }, { n: "b", pos: 1 }, { n: "c", pos: 2.5 }];
  expect([posAt(list, 0), posAt(list, 1), posAt(list, 3), posAt([], 0)]).toEqual([-1, 0.5, 3.5, 0]);
  // Not the key of one closed there: past it, so both have a place.
  const gone = (...keys: number[]) => keys.map((pos) => ({ pos }));
  expect([posAt(list, 3, gone(3.5, 7)), posAt(list, 1, gone(0.5, 9)), posAt([], 0, gone(4))]).toEqual([8, 0.75, 5]);
  // However many go in the same place, each has a key of its own.
  const [left, right, closed] = [{ pos: 0 }, { pos: 1 }, { pos: 0.5 }];
  const many = [left, right];
  for (let i = 0; i < 200; i++) many.splice(1, 0, { pos: posAt(many, 1, [closed]) });
  expect(many.every((t, i) => i === 0 || t.pos > many[i - 1]!.pos)).toBe(true);
  expect([closed.pos > left.pos, closed.pos < many[1]!.pos]).toEqual([true, true]);
  moveTo(list, 2, 0);
  expect(list).toEqual([{ n: "c", pos: 0 }, { n: "a", pos: 1 }, { n: "b", pos: 2.5 }]);
});

test("blank tabs", () => {
  expect(isBlank({ url: "" })).toBe(true);
  expect(isBlank({ dir: "h", ratio: 0.5, a: { url: "" }, b: { url: "x" } })).toBe(false);
});
