// Test helper: another DevTools client on a session's endpoint (as an
// agent's Puppeteer or Playwright would be), speaking raw CDP.
// Usage:
//   bun tests/support/cdp-ext.ts create <browserURL> <url>          prints the new target's id
//   bun tests/support/cdp-ext.ts create-isolated <browserURL> <url> <seconds>   in a new browser context, kept that long
//   bun tests/support/cdp-ext.ts close <browserURL> <targetId>
//   bun tests/support/cdp-ext.ts popup <browserURL> <url-part> <url>
//       window.open(<url>) from that page, as if on a click (Puppeteer's and Playwright's evaluate do that)
//   bun tests/support/cdp-ext.ts viewport <browserURL> <url-part> <w> <h> <seconds> [<w2> <h2> <ms>]
//       sets the page's viewport from this client, prints what the page reports,
//       (changes it to w2 x h2 <ms> later,) stays connected for <seconds>, then
//       disconnects (its override goes with it)
//   bun tests/support/cdp-ext.ts crash <browserURL> <url-part>      crashes the page's renderer
//   bun tests/support/cdp-ext.ts kill-busy <browserURL>             kills the renderer now using the most CPU (one stuck in a
//       script never handles "crash")
import { CDP } from "../../src/cdp";

const [cmd, browserURL, ...rest] = process.argv.slice(2);
const version = await (await fetch(`${browserURL}/json/version`)).json();
const cdp = await CDP.connect(version.webSocketDebuggerUrl);
async function attach(part: string): Promise<string> {
  const { targetInfos } = await cdp.send("Target.getTargets");
  const t = targetInfos.find((t: any) => t.type === "page" && t.url.includes(part));
  if (!t) throw new Error(`no page with ${part}`);
  const { sessionId } = await cdp.send("Target.attachToTarget", { targetId: t.targetId, flatten: true });
  return sessionId;
}
if (cmd === "create") {
  const { targetId } = await cdp.send("Target.createTarget", { url: rest[0] });
  console.log(targetId);
} else if (cmd === "create-isolated") {
  // A tab in a new browser context (Playwright's newContext()), kept for <seconds> while connected.
  const [url, secs] = rest;
  const { browserContextId } = await cdp.send("Target.createBrowserContext", {});
  const { targetId } = await cdp.send("Target.createTarget", { url, browserContextId });
  console.log(targetId);
  await Bun.sleep(Number(secs) * 1000);
} else if (cmd === "close") {
  await cdp.send("Target.closeTarget", { targetId: rest[0] });
  console.log("closed");
} else if (cmd === "popup") {
  const sessionId = await attach(rest[0]!);
  await cdp.send("Runtime.evaluate", { expression: `window.open(${JSON.stringify(rest[1])}); 1`, userGesture: true }, sessionId);
} else if (cmd === "crash") {
  const { targetInfos } = await cdp.send("Target.getTargets");
  const t = targetInfos.find((t: any) => t.type === "page" && t.url.includes(rest[0]));
  if (!t) throw new Error(`no page with ${rest[0]}`);
  const { sessionId } = await cdp.send("Target.attachToTarget", { targetId: t.targetId, flatten: true });
  const gone = new Promise((r) => cdp.on("Target.targetCrashed", r));
  await cdp.send("Target.setDiscoverTargets", { discover: true });
  cdp.send("Page.crash", {}, sessionId).catch(() => {});
  await Promise.race([gone, Bun.sleep(5000).then(() => Promise.reject(new Error("didn't crash")))]);
  console.log("crashed");
} else if (cmd === "kill-busy") {
  const renderers = async () => (await cdp.send("SystemInfo.getProcessInfo")).processInfo.filter((p: any) => p.type === "renderer");
  const before = new Map<number, number>((await renderers()).map((p: any) => [p.id, p.cpuTime]));
  await Bun.sleep(700);
  const used = (await renderers()).filter((p: any) => before.has(p.id)).map((p: any) => ({ id: p.id, cpu: p.cpuTime - before.get(p.id)! }));
  const busy = used.sort((a: any, b: any) => b.cpu - a.cpu)[0];
  if (!busy || busy.cpu < 0.2) throw new Error(`no busy renderer: ${JSON.stringify(used)}`);
  process.kill(busy.id, "SIGKILL");
  console.log("crashed");
} else if (cmd === "viewport") {
  const [part, w, h, secs, w2, h2, ms] = rest;
  const sessionId = await attach(part!);
  const size = (w?: string, h?: string) =>
    cdp.send("Emulation.setDeviceMetricsOverride", { width: Number(w), height: Number(h), deviceScaleFactor: 1, mobile: false }, sessionId);
  await size(w, h);
  const r = await cdp.send("Runtime.evaluate", { expression: "[innerWidth, innerHeight]", returnByValue: true }, sessionId);
  console.log(JSON.stringify(r.result.value));
  if (w2) {
    await Bun.sleep(Number(ms));
    await size(w2, h2);
  }
  await Bun.sleep(Number(secs) * 1000);
} else {
  throw new Error(`unknown command ${cmd}`);
}
cdp.close();
process.exit(0);
