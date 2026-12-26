// Loading the tab audio extension, against a pretend browser.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TabAudio } from "../src/audio";
import type { CDP } from "../src/cdp";

const dir = mkdtempSync(join(tmpdir(), "termium-audio-test-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** A browser whose nth Extensions.loadUnpacked does what `load(n)` does; then its worker works. */
function browser(load: (n: number) => Promise<unknown>) {
  let loads = 0;
  const muted: string[] = [];
  const value = (v: unknown) => ({ result: { value: v } });
  const cdp = {
    closed: false,
    failSession() {},
    async send(method: string, params: any = {}) {
      if (method === "Extensions.loadUnpacked") return load(++loads);
      if (method === "Target.getTargets") return { targetInfos: [{ targetId: "w", url: "chrome-extension://ext/worker.js" }] };
      if (method === "Target.attachToTarget") return { sessionId: "s" };
      if (method !== "Runtime.evaluate") return {};
      const e: string = params.expression;
      if (e.startsWith("typeof")) return value("object");
      if (e.includes(".mute(")) return muted.push(e), value(true);
      await Bun.sleep(20);
      return value({ ver: 1, tabs: [] });
    },
  };
  return { cdp: cdp as unknown as CDP, muted, loads: () => loads };
}

describe("loading the extension", () => {
  test("a browser too busy to answer is asked again", async () => {
    const b = browser((n) => (n === 1 ? new Promise(() => {}) : Promise.resolve({ id: "ext" })));
    const audio = new TabAudio(b.cdp, dir, () => {}, () => {}, undefined, 50);
    void audio.run();
    expect(await audio.setMuted("t", true)).toBe(true);
    expect(b.loads()).toBe(2);
    expect(b.muted.length).toBe(1);
    audio.stop();
  });

  test("one that refuses it isn't, and muting says so", async () => {
    const b = browser(() => Promise.reject(new Error("Method not available")));
    const audio = new TabAudio(b.cdp, dir, () => {}, () => {}, undefined, 50);
    await audio.run();
    expect(b.loads()).toBe(1);
    expect(audio.setMuted("t", true)).rejects.toThrow("isn't available with this browser");
  });

  test("asked for before it's ready: done in the order asked", async () => {
    for (let k = 0; k < 6; k++) {
      const b = browser(() => Bun.sleep(150).then(() => ({ id: "ext" })));
      const audio = new TabAudio(b.cdp, dir, () => {}, () => {});
      void audio.run();
      const first = audio.setMuted("t", true);
      await Bun.sleep(15 * k + 5);
      await Promise.all([first, audio.setMuted("t", false)]);
      expect(b.muted.map((e) => e.includes("true"))).toEqual([true, false]);
      audio.stop();
    }
  });
});
