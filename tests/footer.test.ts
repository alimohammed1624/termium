import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { comboOf } from "../src/app";
import { SEPARATOR, chipText, footerActions, footerToast, keyOf, layoutFooter, loadFooterMode, saveFooterMode } from "../src/footer";
import { width } from "../src/text";

const FOOTER_ACTIONS = footerActions("ctrl+b");
const EVERYTHING = { panes: true, tabs: true, spaces: true, sideBySide: true, stacked: true, bars: true, chromeless: true, update: true };

describe("hint footer", () => {
  test("every action's keys read back as the combos the keybinds match", () => {
    for (const actions of Object.values(FOOTER_ACTIONS)) {
      for (const a of actions) {
        for (const combo of a.combo.split(" ")) expect(comboOf(keyOf(combo))).toBe(combo);
      }
    }
  });

  test("Enter and Escape are the named keys prompts look for", () => {
    expect(keyOf("enter")).toMatchObject({ key: "Enter", code: "Enter", vk: 13 });
    expect(keyOf("escape")).toMatchObject({ key: "Escape", vk: 27 });
    expect(keyOf("shift+n")).toMatchObject({ key: "N", code: "KeyN", mods: { shift: true } });
    expect(keyOf("ctrl+b")).toMatchObject({ key: "b", text: "", mods: { ctrl: true } });
  });

  test("lays out only the actions that fit, separated", () => {
    const actions = FOOTER_ACTIONS.normal;
    const all = layoutFooter(actions, 1000, EVERYTHING);
    expect(all.length).toBe(actions.length);
    for (let i = 1; i < all.length; i++) expect(all[i]!.start).toBe(all[i - 1]!.end + width(SEPARATOR));
    const plain = actions.filter((a) => !a.pin);
    const first = width(chipText(plain[0]!));
    expect(layoutFooter(plain, first, EVERYTHING).length).toBe(1);
    expect(layoutFooter(plain, first - 1, EVERYTHING).length).toBe(0);
  });

  test("the footer toggles with ^B i; ^B f is left to find in page", () => {
    const toggles = [...FOOTER_ACTIONS.normal, ...FOOTER_ACTIONS.prefix].filter((a) => a.label === "Hide" || a.label === "Footer");
    expect(toggles.map((a) => [a.key, a.combo])).toEqual([["^B i", "ctrl+b i"], ["i", "i"]]);
    const find = [...FOOTER_ACTIONS.normal, ...FOOTER_ACTIONS.prefix].filter((a) => a.combo === "f" || a.combo === "ctrl+f");
    expect(find.map((a) => a.label)).toEqual(["Find", "Find"]);
  });

  test("names and presses the leader in use", () => {
    const { normal } = footerActions("ctrl+space");
    expect(normal.find((a) => a.label === "Split")).toMatchObject({ key: "^Space v", combo: "ctrl+space v" });
    expect(JSON.stringify(footerActions("ctrl+space"))).not.toMatch(/\^B|ctrl\+b/);
    for (const mode of ["on", "auto", "off"] as const) {
      expect(footerToast(mode, "ctrl+space")).toContain("^Space i");
      expect(footerToast(mode, "ctrl+space")).not.toContain("^B");
    }
  });

  test("short of room, pinned actions stay and unpinned ones go from the end", () => {
    const prefix = FOOTER_ACTIONS.prefix;
    const pinned = prefix.filter((a) => a.pin);
    const w = pinned.reduce((n, a) => n + width(chipText(a)) + width(SEPARATOR), 0) - width(SEPARATOR);
    expect(layoutFooter(prefix, w, EVERYTHING).map((l) => l.action)).toEqual(pinned);
    expect(layoutFooter(prefix, w + 50, EVERYTHING).map((l) => l.action.label)).toContain("Keys");
  });

  test("actions only show where they do something", () => {
    const labels = (ctx: keyof typeof FOOTER_ACTIONS, state: Partial<typeof EVERYTHING>) =>
      layoutFooter(FOOTER_ACTIONS[ctx], 1000, state).map((l) => l.action.label);
    expect(labels("prefix", {})).not.toContain("Zoom");
    expect(labels("prefix", {})).not.toContain("Next");
    expect(labels("prefix", { panes: true })).toContain("Resize");
    expect(labels("prefix", { tabs: true })).toContain("Prev");
    expect(labels("prefix", { bars: true })).toEqual(expect.arrayContaining(["Sidebar", "Chromeless"]));
    expect(labels("prefix", { bars: true })).not.toContain("Show bars");
    expect(labels("prefix", { chromeless: true })).toContain("Show bars");
    expect(labels("prefix", { chromeless: true })).not.toContain("Sidebar");
    expect(labels("prefix", {})).not.toContain("Update");
    expect(labels("prefix", { update: true })).toContain("Update");
    expect(labels("resize", { sideBySide: true })).toEqual(["Left", "Right", "Done"]);
    expect(labels("resize", { stacked: true })).toEqual(["Down", "Up", "Done"]);
    expect(labels("spaces", {})).toEqual(["Open", "New", "Cancel"]);
    expect(labels("spaces", { spaces: true })).toEqual(["Open", "New", "Down", "Up", "Cancel"]);
  });

  test("on for someone who never chose; the choice is kept; the environment wins", () => {
    const dir = mkdtempSync(join(tmpdir(), "footer-test-"));
    try {
      const file = join(dir, "state", "footer.json");
      expect(loadFooterMode(file, {})).toBe("on");
      expect(saveFooterMode(file, "auto")).toBe(true);
      expect(loadFooterMode(file, {})).toBe("auto");
      expect(loadFooterMode(file, { TERMIUM_FOOTER: "off" })).toBe("off");
      writeFileSync(file, "{not json");
      expect(loadFooterMode(file, {})).toBe("on");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
