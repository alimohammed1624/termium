import { describe, expect, test } from "bun:test";
import { Hover, POINTER_HAND, POINTER_RESET, type Zone } from "../src/hover";

const styles = () => ({ hover: "<H>", press: "<P>" });

function setup(pressMs = 20) {
  const writes: string[] = [];
  let attached = true;
  const h = new Hover((s) => (attached ? (writes.push(s), true) : false), styles, pressMs);
  const draw = () => {
    h.begin();
    h.add({ id: "tab:0", row: 1, col: 1, text: " 1 one ", style: "<tab>" });
    h.add({ id: "tab:1", row: 1, col: 9, text: " 2 \x1b[1mtwo ", style: "<tab>" });
    h.add({ id: "pane", row: 3, col: 1, text: " focused", style: "<lit>", over: "<L>" });
    return h.end();
  };
  return { h, writes, draw, detach: () => (attached = false) };
}

describe("Hover", () => {
  test("finds the zone under a cell", () => {
    const { h, draw } = setup();
    draw();
    expect(h.at(1, 1)?.id).toBe("tab:0");
    expect(h.at(7, 1)?.id).toBe("tab:0");
    expect(h.at(8, 1)).toBeUndefined();
    expect(h.at(9, 1)?.id).toBe("tab:1");
    expect(h.at(1, 2)).toBeUndefined();
  });

  test("lights the hovered span, sets a hand, and clears both on leaving", () => {
    const { h, writes, draw } = setup();
    draw();
    h.move(2, 1);
    expect(writes).toEqual(["\x1b[1;1H<tab><H> 1 one \x1b[0m" + POINTER_HAND]);
    h.move(8, 1);
    expect(writes[1]).toBe("\x1b[1;1H<tab> 1 one \x1b[0m" + POINTER_RESET);
  });

  test("a move within a span, or over nothing clickable, writes nothing", () => {
    const { h, writes, draw } = setup();
    draw();
    h.move(20, 10);
    h.move(21, 10);
    expect(writes).toEqual([]);
    h.move(2, 1);
    h.move(3, 1);
    h.move(6, 1);
    expect(writes.length).toBe(1);
  });

  test("moving between spans repaints only those two", () => {
    const { h, writes, draw } = setup();
    draw();
    h.move(2, 1);
    h.move(10, 1);
    expect(writes[1]).toBe("\x1b[1;1H<tab> 1 one \x1b[0m\x1b[1;9H<tab><H> 2 \x1b[1mtwo \x1b[0m");
  });

  test("a span with its own hover color uses that", () => {
    const { h, writes, draw } = setup();
    draw();
    h.move(1, 3);
    expect(writes[0]).toStartWith("\x1b[3;1H<lit><L> focused");
  });

  test("a click flashes the span, without its inner colors, then goes back to hover", async () => {
    const { h, writes, draw } = setup();
    draw();
    h.move(10, 1);
    h.press(h.at(10, 1));
    expect(writes[1]).toBe("\x1b[1;9H<tab><P> 2 two \x1b[0m");
    await Bun.sleep(40);
    expect(writes[2]).toBe("\x1b[1;9H<tab><H> 2 \x1b[1mtwo \x1b[0m");
  });

  test("a redraw puts the hover and the flash back on the fresh spans", () => {
    const { h, draw } = setup(1000);
    draw();
    h.move(2, 1);
    h.press(h.at(10, 1));
    const s = draw();
    expect(s).toContain("\x1b[1;1H<tab><H> 1 one ");
    expect(s).toContain("\x1b[1;9H<tab><P> 2 two ");
    expect(s).not.toContain(POINTER_HAND); // the hand is already up
    h.reset();
  });

  test("a span may show another text when hovered (a fade into the hover's background)", () => {
    const { h, writes, draw } = setup();
    draw();
    h.begin();
    h.add({ id: "tab:9", row: 1, col: 1, text: " lo", hovered: " LO", style: "<tab>" });
    h.end();
    h.move(2, 1);
    expect(writes.at(-1)).toContain("<tab><H> LO\x1b[0m");
    h.move(30, 30);
    expect(writes.at(-1)).toContain("<tab> lo\x1b[0m");
  });

  test("a button on a longer span lights alone", () => {
    const { h, writes, draw } = setup();
    draw();
    h.begin();
    h.add({ id: "tab", row: 1, col: 1, text: " 1 one x", style: "<tab>" });
    h.add({ id: "close", row: 1, col: 8, text: "x", style: "<tab>" });
    h.end();
    h.move(2, 1);
    expect(writes.at(-1)).toContain("\x1b[1;1H<tab><H> 1 one x");
    h.move(8, 1);
    expect(writes.at(-1)).toBe("\x1b[1;1H<tab> 1 one x\x1b[0m\x1b[1;8H<tab><H>x\x1b[0m");
    h.move(2, 1);
    expect(writes.at(-1)).toBe("\x1b[1;8H<tab>x\x1b[0m\x1b[1;1H<tab><H> 1 one x\x1b[0m");
  });

  test("a span that lights by itself only gets the hand", () => {
    const { h, writes } = setup();
    h.begin();
    h.add({ id: "arrow", row: 1, col: 1, text: "<", style: "<tab>", own: true });
    h.end();
    h.move(1, 1);
    h.press(h.at(1, 1));
    expect(writes).toEqual([POINTER_HAND]);
    h.reset();
  });

  test("text drawn over a span stays on it, lit or not", () => {
    const { h, writes } = setup();
    h.begin();
    h.add({ id: "pane", row: 1, col: 1, text: "title     ", style: "<tab>" });
    h.overlay(1, 7, "==", "##");
    h.end();
    h.move(1, 1);
    expect(writes.at(-1)).toContain("<tab><H>title ##  \x1b[0m");
    h.move(1, 5);
    expect(writes.at(-1)).toContain("<tab>title ==  \x1b[0m");
  });

  test("text drawn over wide characters keeps the span's width", () => {
    for (const title of ["日本語のタイトルです", "a日本語のタイトルで "]) {
      const { h, writes } = setup();
      h.begin();
      h.add({ id: "pane", row: 1, col: 1, text: title, style: "<tab>" });
      h.overlay(1, 6, "===", "===");
      h.end();
      h.move(1, 1);
      const shown = writes.at(-1)!.split("<H>")[1]!.split("\x1b[0m")[0]!;
      expect([shown.length > 0, Bun.stringWidth(shown), Bun.stringWidth(shown.split("===")[0]!)]).toEqual([true, 20, 5]);
    }
  });

  test("a lit button on a flashing span stays lit when the flash ends", async () => {
    const { h, writes } = setup();
    h.begin();
    h.add({ id: "tab", row: 1, col: 1, text: " 1 one x", style: "<tab>" });
    h.add({ id: "close", row: 1, col: 8, text: "x", style: "<tab>" });
    h.end();
    h.press(h.at(2, 1));
    h.move(8, 1);
    await Bun.sleep(40);
    expect(writes.at(-1)).toBe("\x1b[1;1H<tab> 1 one x\x1b[0m\x1b[1;8H<tab><H>x\x1b[0m");
  });

  test("a flash pinned to the clicked cell stays there when the button moves", () => {
    const { h, draw } = setup(1000);
    draw();
    h.press(h.at(10, 1), { col: 10, row: 1 });
    h.begin();
    h.add({ id: "new", row: 1, col: 9, text: " new ", style: "<tab>" });
    h.add({ id: "tab:1", row: 1, col: 14, text: " 2 two ", style: "<tab>" });
    expect(h.end()).toBe("\x1b[1;9H<tab><P> new \x1b[0m");
    h.reset();
  });

  test("a redraw with nothing clickable (an overlay) drops the hover", () => {
    const { h, writes, draw } = setup();
    draw();
    h.move(2, 1);
    h.begin();
    h.add({ id: "tab:0", row: 1, col: 1, text: " 1 one ", style: "<tab>" });
    expect(h.end(false)).toBe(POINTER_RESET);
    expect(h.current).toBeNull();
    expect(writes.length).toBe(1);
  });

  test("tells listeners which zone the pointer is over", () => {
    const { h, draw } = setup();
    draw();
    const seen: (string | null)[] = [];
    h.onChange((z: Zone | null) => seen.push(z?.id ?? null));
    h.move(2, 1);
    h.move(3, 1);
    h.move(10, 1);
    h.move(30, 30);
    h.leave();
    expect(seen).toEqual(["tab:0", "tab:1", null]);
  });

  test("an update dropped while detached is redrawn in full by the next redraw", () => {
    const { h, writes, draw, detach } = setup();
    draw();
    detach();
    h.move(2, 1);
    expect(writes).toEqual([]);
    expect(draw()).toBe("\x1b[1;1H<tab><H> 1 one \x1b[0m" + POINTER_HAND);
  });
});
