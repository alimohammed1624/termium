import { describe, expect, test } from "bun:test";
import { KEEP_ENTRIES, countLeaves, isBlank, keepAround, moveTo, posAt, stepKept, withKept } from "../src/reopen";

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
    expect(at(0, [e(10, "about:blank#y")])).toEqual([[2, 3, 0, 5], 0]);
  });

  test("on the way to a kept entry, that one is where the page is", () => {
    const h = withKept({ currentIndex: 1, entries: [e(10, "about:blank#y"), e(11)] }, { back: [e(2)], forward: [e(11), e(5)] }, blank, e(0), e(3));
    expect([ids(h.entries), h.entries[h.currentIndex]!.id]).toEqual([[10, 2, 3, 11, 5], 3]);
  });

  test("moves along as the person goes through it", () => {
    const kept = { back: [e(2), e(3)], forward: [e(5)] };
    const back = stepKept(kept, 3, e(11))!;
    expect([back.entry.id, ids(back.kept.back), ids(back.kept.forward)]).toEqual([3, [2], [11, 5]]);
    const far = stepKept(kept, 2, e(11))!;
    expect([far.entry.id, ids(far.kept.back), ids(far.kept.forward)]).toEqual([2, [], [3, 11, 5]]);
    const on = stepKept(kept, 5, e(11))!;
    expect([on.entry.id, ids(on.kept.back), ids(on.kept.forward)]).toEqual([5, [2, 3, 11], []]);
    expect(stepKept(kept, 11, e(11))).toBeNull();
    expect(stepKept(kept, 99, e(11))).toBeNull();
  });
});

test("leaves are counted", () => {
  expect(countLeaves({ dir: "h", ratio: 0.5, a: { url: "a" }, b: { dir: "v", ratio: 0.3, a: { url: "b" }, b: { url: "c" } } })).toBe(3);
});

test("order keys: new ones go between, and moving keeps the places", () => {
  const list = [{ n: "a", pos: 0 }, { n: "b", pos: 1 }, { n: "c", pos: 2.5 }];
  expect([posAt(list, 0), posAt(list, 1), posAt(list, 3), posAt([], 0)]).toEqual([-1, 0.5, 3.5, 0]);
  moveTo(list, 2, 0);
  expect(list).toEqual([{ n: "c", pos: 0 }, { n: "a", pos: 1 }, { n: "b", pos: 2.5 }]);
});

test("blank tabs", () => {
  expect(isBlank({ url: "" })).toBe(true);
  expect(isBlank({ dir: "h", ratio: 0.5, a: { url: "" }, b: { url: "x" } })).toBe(false);
});
