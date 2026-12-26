#!/usr/bin/env python3
"""SSH mode (--ssh), against the real termium, headless browser and OpenSSH:
a private sshd on 127.0.0.1 with throwaway keys and its own config is the
remote host (~/.ssh is never read). Every request goes through it (loopback
and WebRTC included), the host shows in the chrome (a light theme, a split,
the Ctrl+L box, chromeless), a dropped or frozen tunnel fails pages at once
and comes back, a restart keeps it, and no ssh outlives its session.

    python3 tests/ssh.py [OUT_DIR]

Needs OpenSSH's client and server (sshd needn't be running).
"""
import getpass, http.server, json, os, re, shutil, signal, socket, subprocess, sys, tempfile, threading, time
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "scripts"))
from drive import Term

SSH = shutil.which("ssh")
SSHD = shutil.which("sshd", path=os.environ.get("PATH", "") + ":/usr/sbin:/usr/local/sbin:/sbin")
if not SSH or not SSHD:
    sys.exit("tests/ssh.py needs OpenSSH's ssh and sshd")
OUT = sys.argv[1] if len(sys.argv) > 1 else tempfile.mkdtemp(prefix="termium-ssh-")
os.makedirs(OUT, exist_ok=True)
tmp = tempfile.mkdtemp(prefix="tssh-")
at = lambda *p: os.path.join(tmp, *p)
MAIN = ["bun", os.path.join(ROOT, "src/main.ts")]
SESSION = "far"
COLS, ROWS = 150, 42
# Solarized Light, as a terminal would report it.
LIGHT = {"fg": "657b83", "bg": "fdf6e3", "ansi": {1: "dc322f", 2: "859900", 3: "b58900", 4: "268bd2",
                                                  9: "cb4b16", 10: "586e75", 11: "657b83", 12: "839496"}}

failures = []
def check(name, cond, detail=""):
    print(("PASS " if cond else "FAIL ") + name + ("" if cond else f"  -- {detail!r}"), flush=True)
    if not cond:
        failures.append(name)

def free_port(kind=socket.SOCK_STREAM):
    with socket.socket(socket.AF_INET, kind) as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]

# ------------------------------------------------------------ the web server and the "remote"

class Pages(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def do_GET(self):
        name = self.path.strip("/") or "home"
        body = f"<title>far {name}</title><h1>far {name}</h1>".encode()
        self.send_response(200); self.send_header("Content-Type", "text/html")
        self.send_header("Content-Length", str(len(body))); self.end_headers(); self.wfile.write(body)
web = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Pages)
threading.Thread(target=web.serve_forever, daemon=True).start()
WEB = web.server_port
BASE = f"http://localhost:{WEB}"

for key in ("hostkey", "id", "stranger"):
    subprocess.run(["ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-C", "termium test", "-f", at(key)], check=True)
SSH_PORT = free_port()
shutil.copy(at("id.pub"), at("authorized"))
with open(at("hostkey.pub")) as f:
    HOSTKEY = " ".join(f.read().split()[:2])
with open(at("known"), "w") as f:
    f.write(f"far {HOSTKEY}\n")
with open(at("sshd.conf"), "w") as f:
    f.write(f"""Port {SSH_PORT}
ListenAddress 127.0.0.1
AddressFamily inet
HostKey {at("hostkey")}
AuthorizedKeysFile {at("authorized")}
PidFile none
StrictModes no
UsePAM no
UseDNS no
PasswordAuthentication no
KbdInteractiveAuthentication no
LogLevel DEBUG1
""")
with open(at("ssh.conf"), "w") as f:
    for host, key in (("far", "id"), ("refused", "stranger")):
        f.write(f"""Host {host}
  HostName 127.0.0.1
  Port {SSH_PORT}
  User {getpass.getuser()}
  IdentityFile {at(key)}
  IdentitiesOnly yes
  IdentityAgent none
  UserKnownHostsFile {at("known")}
  GlobalKnownHostsFile /dev/null
  HostKeyAlias far
""")
# (With -F, ssh reads neither ~/.ssh/config nor /etc/ssh/ssh_config.)
with open(at("ssh"), "w") as f:
    f.write(f'#!/bin/sh\nexec "{SSH}" -F "{at("ssh.conf")}" "$@"\n')
os.chmod(at("ssh"), 0o755)

def processes():
    """pid -> (ppid, command line)"""
    out = subprocess.run(["ps", "-A", "-ww", "-o", "pid=,ppid=,args="], capture_output=True, text=True).stdout
    return {int(p): (int(pp), a) for p, pp, a in (l.split(None, 2) for l in out.splitlines() if len(l.split(None, 2)) == 3)}

def ssh_left():
    """This test's ssh processes (and their watchers)."""
    return [a[:90] for _, (_, a) in processes().items() if at("ssh.conf") in a or at("ssh") + " -N" in a]

sshd = None
def sshd_up():
    global sshd
    sshd = subprocess.Popen([SSHD, "-D", "-e", "-f", at("sshd.conf")], stdin=subprocess.DEVNULL,
                            stdout=subprocess.DEVNULL, stderr=open(at("sshd.log"), "a"))
    for _ in range(50):
        with socket.socket() as s:
            if s.connect_ex(("127.0.0.1", SSH_PORT)) == 0:
                return
        time.sleep(0.1)
def sshd_tree(sig):
    """Signals sshd and the processes of its connections."""
    if not sshd or sshd.poll() is not None:
        return
    all_, tree = processes(), [sshd.pid]
    for p in tree:
        tree += [c for c, (pp, _) in all_.items() if pp == p]
    for p in tree:
        try:
            os.kill(p, sig)
        except ProcessLookupError:
            pass
    if sig == signal.SIGKILL:
        sshd.wait()
def forwarded():
    """The destinations sshd was asked to connect to."""
    with open(at("sshd.log"), errors="replace") as f:
        return re.findall(r"direct_tcpip: originator \S+ port \d+, target (\S+) port (\d+)", f.read())

# ------------------------------------------------------------ termium

ENV = {"TERMIUM_SSH": at("ssh"), "TERMIUM_NO_UPDATE_CHECK": "1", "XDG_CONFIG_HOME": at("config")}
for var, sub in (("XDG_RUNTIME_DIR", "run"), ("XDG_DATA_HOME", "data"), ("XDG_STATE_HOME", "state")):
    ENV[var] = at(sub)
    os.makedirs(ENV[var], mode=0o700)
main = MAIN  # (the newer termium's, after the restart)

def cli(*args, timeout=90):
    return subprocess.run([*main, *args], cwd=ROOT, env=dict(os.environ, **ENV), stdin=subprocess.DEVNULL,
                          capture_output=True, text=True, timeout=timeout)
def ctl(*args):
    r = cli("ctl", "-s", SESSION, *args, "--json")
    try:
        return json.loads(r.stdout)
    except ValueError:
        return {"error": r.stderr}
def ev(js):
    return ctl("eval", js).get("value")

def tag_ink(t, row):
    """The color the ⇄ on that row is drawn in, and what it's drawn on."""
    with t.lock:
        cell = next((c for c in (t.screen.buffer[row - 1][x] for x in range(t.cols)) if c.data == "⇄"), None)
    return (cell.fg, cell.bg) if cell else None
def reddish(c):
    r, g, b = (int(c[i:i + 2], 16) for i in (0, 2, 4))
    return r > g + 60 and r > b + 60

t = None
try:
    # ------------------------------------------------------------ what isn't a destination, and a refused login
    for bad in (f"-oProxyCommand=touch {at('pwned')}", f"-oProxyCommand=touch${{IFS}}{at('pwned')}", f"me@-oProxyCommand=touch", f"ssh://-oProxyCommand=x",
                f"$(touch${{IFS}}{at('pwned')})@far", f"far;touch", "a b", ""):
        r = cli("start", "-s", "bad", "--ssh", bad)
        check(f"--ssh {bad!r:.40}: refused as a usage error", r.returncode == 2 and "--ssh" in r.stderr, (r.returncode, r.stderr))
    check("...and nothing ran", not os.path.exists(at("pwned")) and not ssh_left(), ssh_left())
    sshd_up()
    r = cli("start", "-s", "bad", "--ssh", "refused", BASE)
    check("a refused login: the session doesn't start, and says why and what to do",
          r.returncode != 0 and "Permission denied" in r.stderr and "without a prompt" in r.stderr, (r.returncode, r.stderr))
    check("...and leaves no ssh and no session", not ssh_left() and "bad" not in cli("ls").stdout, ssh_left())

    # ------------------------------------------------------------ everything goes through the host
    t = Term([*MAIN, "-s", SESSION, "--ssh", "far", f"{BASE}/home"], cols=COLS, rows=ROWS, cwd=ROOT, env=ENV, colors=LIGHT)
    check("a page of the remote's localhost loads", t.wait_for(lambda: "far home" in t.line(1), 60) and t.wait_for(lambda: t.frames > 0), t.text()[:400])
    check("...through ssh", ("localhost", str(WEB)) in forwarded(), forwarded())
    check("the address bar shows the host", t.wait_for(lambda: f"⇄ far   {BASE}/home" in t.line(2), 5), t.line(2))
    ink = tag_ink(t, 2)
    check("...in a light terminal: on its light field, not in red", ink and int(ink[1][:2], 16) > 0xc0 and not reddish(ink[0]), ink)
    t.shot(os.path.join(OUT, "light.png"))
    check("ls says so", "via ssh far" in cli("ls").stdout and "tunnel down" not in cli("ls").stdout, cli("ls").stdout)
    # (Helium reloads the first page by itself moments after it starts, --ssh or not, which can undo an open right then: ask again.)
    for _ in range(3):
        r = cli("ctl", "-s", SESSION, "open", f"http://127.0.0.1:{WEB}/ip")
        if ev("document.title") == "far ip":
            break
    check("127.0.0.1 goes through it too", ("127.0.0.1", str(WEB)) in forwarded() and ev("document.title") == "far ip", (forwarded(), r.stdout, r.stderr, ev("document.title")))
    r = cli("ctl", "-s", SESSION, "open", "http://name.invalid/")
    check("names are looked up on the far side", ("name.invalid", "80") in forwarded(), (forwarded()[-3:], r.stderr))
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as udp:
        udp.bind(("127.0.0.1", 0)); udp.settimeout(4)
        ctl("open", f"{BASE}/rtc")
        ev(f"""(async () => {{ window.__c = []; const p = new RTCPeerConnection({{iceServers: [{{urls: 'stun:127.0.0.1:{udp.getsockname()[1]}'}}]}});
               p.onicecandidate = (e) => e.candidate && __c.push(e.candidate.candidate); p.createDataChannel('x');
               await p.setLocalDescription(await p.createOffer()); return 1; }})()""")
        try:
            got = udp.recvfrom(2000)
        except socket.timeout:
            got = None
        check("WebRTC sends nothing around it, and gives no address away", got is None and ev("window.__c") == [], (got, ev("window.__c")))
    r = cli("start", "-s", SESSION, "--ssh", "elsewhere")
    check("--ssh for a session that's running: an error, not ignored", r.returncode != 0 and "--ssh" in r.stderr, (r.returncode, r.stdout, r.stderr))

    # ------------------------------------------------------------ with a split, menus, the palette, chromeless
    t.key("ctrl+b"); t.key("v")
    check("a split: the new pane's address box shows it", t.wait_for(lambda: re.search(r"run a command +⇄ far", t.text()), 15), t.text()[:600])
    t.key("escape")
    check("...and so does its bar", t.wait_for(lambda: "⇄ far" in t.line(2) and "│" in t.line(20), 15), t.line(2))
    ctl("open", f"{BASE}/second")
    check("...and its pages go through it", t.wait_for(lambda: "far second" in t.text(), 20) and f"⇄ far   {BASE}/second" in t.line(2), t.line(2))
    t.shot(os.path.join(OUT, "split.png"))
    t.click_cell(COLS - 1, 2)
    check("the ≡ menu opens beside it", t.wait_for(lambda: "Edit address" in t.text(), 5) and "⇄ far" in t.line(2), t.text()[:600])
    t.key("escape"); time.sleep(0.3)
    t.click_cell(t.line(2).index("⇄") + 1, 2)
    check("a click on the host edits the address, as beside it", t.wait_for(lambda: "run a command" in t.text(), 5), t.text()[:600])
    t.key("escape"); time.sleep(0.3)
    t.key("ctrl+b"); t.key("shift+f")
    check("chromeless: no bars", t.wait_for(lambda: "≡" not in t.text() and "⇄" not in t.text(), 10), t.text()[:300])
    t.key("ctrl+l")
    check("...the Ctrl+L box shows the host", t.wait_for(lambda: re.search(r"run a command +⇄ far", t.text()), 5), t.text())
    t.shot(os.path.join(OUT, "palette.png"))
    t.key("escape"); time.sleep(0.5)

    # ------------------------------------------------------------ the tunnel drops
    sshd_tree(signal.SIGKILL)
    check("the tunnel drops: a toast says so and what it means", t.wait_for(lambda: "SSH tunnel to far dropped, reconnecting; pages won't load" in t.line(1), 10), t.line(1))
    began = time.time()
    r = cli("ctl", "-s", SESSION, "open", f"{BASE}/down")
    took = time.time() - began
    check("...a page fails at once, and ctl says why", r.returncode != 0 and "the SSH tunnel to far is down" in r.stderr and took < 8, (r.stdout, r.stderr, took))
    check("...with the browser's proxy error on it", "ERR_PROXY_CONNECTION_FAILED" in str(ev("document.body.innerText")), ev("document.body.innerText"))
    check("...ls says it's down", "via ssh far (tunnel down)" in cli("ls").stdout, cli("ls").stdout)
    t.click_cell(COLS // 2, 1)
    check("...chromeless: the address line stays, the host in red", t.wait_for(lambda: "⇄ far ✖" in t.line(1), 14) and reddish(tag_ink(t, 1)[0]), (t.line(1), tag_ink(t, 1)))
    t.shot(os.path.join(OUT, "down.png"))
    t.key("ctrl+b"); t.key("shift+f")
    check("...with the bars: in red too", t.wait_for(lambda: "⇄ far ✖" in t.line(2), 5) and reddish(tag_ink(t, 2)[0]), t.line(2))
    sshd_up()
    check("the host is back: so is the tunnel, by itself", t.wait_for(lambda: "SSH tunnel to far is back" in t.line(2), 45), t.line(2))
    check("...the host isn't red any more", t.wait_for(lambda: "⇄ far " in t.line(2) and "✖" not in t.line(2), 10) and not reddish(tag_ink(t, 2)[0]), t.line(2))
    ctl("open", f"{BASE}/again")
    check("...and pages load", ev("document.title") == "far again", ev("document.title"))

    # A link that goes silent (a network gone, not a connection closed).
    sshd_tree(signal.SIGSTOP)
    began = time.time()
    r = cli("ctl", "-s", SESSION, "--timeout", "60", "open", f"{BASE}/frozen")
    check("a frozen link: pages fail within half a minute, not hang", "couldn't load" in r.stderr and time.time() - began < 35, (r.stdout, r.stderr, time.time() - began))
    check("...and the bar says why", t.wait_for(lambda: "⇄ far ✖" in t.line(2), 10), t.line(2))
    sshd_tree(signal.SIGCONT)
    check("...back once the link is", t.wait_for(lambda: "⇄ far " in t.line(2) and "✖" not in t.line(2), 60), t.line(2))
    ctl("open", f"{BASE}/kept")

    # ------------------------------------------------------------ a restart into a newer termium keeps it
    newer = at("newer")
    shutil.copytree(os.path.join(ROOT, "src"), os.path.join(newer, "src"))
    with open(os.path.join(ROOT, "package.json")) as f:
        pkg = json.load(f)
    major, minor, patch = pkg["version"].split(".")
    pkg["version"] = f"{major}.{minor}.{int(patch) + 1}"
    with open(os.path.join(newer, "package.json"), "w") as f:
        json.dump(pkg, f)
    t.key("ctrl+b"); t.key("d"); time.sleep(1.5)
    t.close()
    main = ["bun", os.path.join(newer, "src/main.ts")]
    t = Term([*main, "attach", SESSION], cols=COLS, rows=ROWS, cwd=ROOT, env=ENV, colors=LIGHT)
    check("attached again, from a newer termium: the host still shows", t.wait_for(lambda: "⇄ far" in t.line(2), 20), t.line(2))
    old = t.server_pid(SESSION)
    t.key("ctrl+b"); t.key("shift+u")
    check("the restart is offered", t.wait_for(lambda: "r restart" in t.text(), 10), t.text()[:600])
    t.key("r")
    check("the session restarts", t.wait_for(lambda: t.server_pid(SESSION) not in (None, old), 40))
    check("...still through the host, with its pages", t.wait_for(lambda: f"⇄ far   {BASE}/kept" in t.line(2), 40) and "via ssh far" in cli("ls").stdout, (t.line(2), cli("ls").stdout))
    ctl("open", f"{BASE}/restarted")
    check("...and they load", ev("document.title") == "far restarted", ev("document.title"))
    check("...the old session's ssh is gone", len([a for a in ssh_left() if a.startswith(SSH)]) == 1, ssh_left())

    # ------------------------------------------------------------ no ssh left behind
    t.kill9(SESSION)
    end = time.time() + 5
    while ssh_left() and time.time() < end:
        time.sleep(0.1)
    check("kill -9 of the session: its ssh goes too", not ssh_left(), ssh_left())
    t.close()
    r = cli("start", "-s", SESSION, "--ssh", "far", f"{BASE}/after")
    check("the session starts again after that", r.returncode == 0 and ctl("open", f"{BASE}/after") is not None and ev("document.title") == "far after", (r.stderr, ev("document.title")))
    cli("kill", SESSION)
    check("termium kill: no ssh left", not ssh_left(), ssh_left())
    # Ended while ssh is still connecting: at once, and it goes too.
    sshd_tree(signal.SIGSTOP)
    starter = subprocess.Popen([*main, "start", "-s", SESSION, "--ssh", "far", BASE], cwd=ROOT, env=dict(os.environ, **ENV),
                               stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, text=True)
    end = time.time() + 15
    while not ssh_left() and time.time() < end:
        time.sleep(0.1)
    time.sleep(0.5)
    began = time.time()
    cli("kill", SESSION)
    check("killed while connecting: ends at once, no ssh left", time.time() - began < 4 and not ssh_left(), (time.time() - began, ssh_left()))
    starter.wait(20)
finally:
    if t:
        t.close()
    cli("kill", SESSION)
    cli("kill", "bad")
    sshd_tree(signal.SIGCONT)
    sshd_tree(signal.SIGKILL)
    web.shutdown()
    shutil.rmtree(tmp, ignore_errors=True)

print(f"\n{len(failures)} failure(s)" + (f": {failures}" if failures else ""), f"\nshots in {OUT}")
sys.exit(1 if failures else 0)
