// Stands in for ssh in tests/tunnel.test.ts: takes ssh's -D 127.0.0.1:PORT
// and listens there (no proxying). Destination "denied" fails as a refused
// login, "noisy" with escape sequences in what it says, "banner" says something at login; "noforward" runs without opening the port; with FAKE_SSH_EXIT_MS it exits on its own after that long (a drop).
// FAKE_SSH_PIDFILE: where to write its pid.
import { writeFileSync } from "node:fs";
import { createServer } from "node:net";

const argv = process.argv.slice(2);
const d = argv[argv.indexOf("-D") + 1]!;
const dest = argv[argv.length - 1]!;
if (dest === "denied") {
  console.error("me@denied: Permission denied (publickey).");
  process.exit(255);
}
if (dest === "noisy") {
  console.error("\x1b[31mred\x1b[0m \x07alert");
  process.exit(255);
}
if (dest === "banner") console.error("Welcome to the far side");
if (process.env.FAKE_SSH_PIDFILE) writeFileSync(process.env.FAKE_SSH_PIDFILE, String(process.pid));
const port = Number(d.split(":").pop());
if (dest === "noforward") setInterval(() => {}, 1000); // connected, but no proxy (ClearAllForwardings)
// "plain": something listens there, but it isn't a SOCKS proxy.
else if (dest === "plain") createServer((s) => s.end()).listen(port, "127.0.0.1");
else createServer((s) => s.once("data", () => s.end(Buffer.from([5, 0])))).listen(port, "127.0.0.1"); // SOCKS5: no auth
const ms = Number(process.env.FAKE_SSH_EXIT_MS);
if (ms > 0) setTimeout(() => process.exit(255), ms);
