#!/usr/bin/env python3
"""Tab audio against the real stack (termium + Helium): the ♪ / 🔇 icon on
tabs and spaces, muting by clicking it, by Ctrl+B m and by `termium ctl
mute/unmute`, for an <audio> element, a Web Audio oscillator and audio in a
cross-site iframe; mute surviving tab switches; the icon clearing once the
sound stops.

Real silence is checked where the sound goes: the browser plays into a null
sink of a private PipeWire started here (no devices of its own, nothing
reaches the speakers) and the sink's monitor is measured. The page is checked
too: a muted tab still plays (not paused or suspended), it is just silent.

Needs pipewire, wireplumber, pipewire-pulse, pactl and parec; skipped
without them. Usage: python3 tests/audio.py
"""
import array, json, math, os, re, shutil, signal, socket, subprocess, sys, tempfile, time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "scripts"))
from drive import Term

TOOLS = ("pipewire", "wireplumber", "pipewire-pulse", "pactl", "parec")
if not all(shutil.which(t) for t in TOOLS):
    print("SKIP tests/audio.py: needs " + ", ".join(TOOLS))
    sys.exit(0)

failures = []
def check(name, cond, detail=""):
    print(("PASS " if cond else "FAIL ") + name + (f"  [{detail}]" if detail and not cond else ""))
    if not cond:
        failures.append(name)

SESSION = os.environ.get("TERMIUM_TEST_SESSION", "audio")
main = os.path.join(ROOT, "src", "main.ts")
tmp = tempfile.mkdtemp(prefix="taudio-")
procs = []

# ---- a private PipeWire with one null sink, and no devices (alsa, bluez... off)
art = os.path.join(tmp, "audio"); os.makedirs(os.path.join(art, "cfg", "wireplumber", "wireplumber.conf.d"))
os.chmod(art, 0o700)
with open(os.path.join(art, "cfg", "wireplumber", "wireplumber.conf.d", "90-test.conf"), "w") as f:
    f.write("wireplumber.profiles = { main = {\n" + "".join(f"  {k} = disabled\n" for k in (
        "monitor.alsa", "monitor.alsa-midi", "monitor.bluez", "monitor.bluez-midi", "monitor.v4l2", "monitor.libcamera",
        "support.dbus", "support.reserve-device", "support.portal-permissionstore", "monitor.bluez.seat-monitoring")) + "} }\n")
PULSE = f"unix:{art}/pulse/native"
AENV = dict(os.environ, XDG_RUNTIME_DIR=art, PIPEWIRE_RUNTIME_DIR=art, PULSE_RUNTIME_PATH=f"{art}/pulse", PULSE_SERVER=PULSE,
            XDG_CONFIG_HOME=f"{art}/cfg", XDG_STATE_HOME=f"{art}/state", DBUS_SESSION_BUS_ADDRESS="unix:path=/nonexistent")
AENV.pop("PIPEWIRE_REMOTE", None)
for prog in ("pipewire", "wireplumber", "pipewire-pulse"):
    procs.append(subprocess.Popen([prog], env=AENV, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL))
    time.sleep(1)
for _ in range(50):
    if subprocess.run(["pactl", "info"], env=AENV, capture_output=True).returncode == 0:
        break
    time.sleep(0.2)
subprocess.run(["pactl", "load-module", "module-null-sink", "sink_name=termiumtest"], env=AENV, capture_output=True)
subprocess.run(["pactl", "set-default-sink", "termiumtest"], env=AENV, capture_output=True)

def rms(secs=1.0):
    """Loudness of what reaches the sink, over `secs` (16-bit: a tone is thousands, silence 0)."""
    r = subprocess.run(["timeout", "-s", "INT", str(secs), "parec", "--latency-msec=20", "-d", "termiumtest.monitor",
                        "--format=s16le", "--channels=1", "--rate=8000", "--raw"], env=AENV, capture_output=True)
    a = array.array("h", r.stdout[: len(r.stdout) // 2 * 2])
    # Nothing captured (parec failed) is no measurement: -1, never "silent".
    return math.sqrt(sum(x * x for x in a) / len(a)) if len(a) > 1000 else -1

# ---- fixtures on two sites (127.0.0.1 and localhost: the iframe is cross-site, its own process)
with socket.socket() as so:
    so.bind(("127.0.0.1", 0)); PORT = so.getsockname()[1]
srv = subprocess.Popen([shutil.which("python3") or sys.executable, "-m", "http.server", str(PORT), "--bind", "127.0.0.1",
                        "--directory", os.path.join(ROOT, "tests", "fixtures")], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
procs.append(srv)
time.sleep(0.5)
BASE = f"http://127.0.0.1:{PORT}/audio.html"
FRAME = f"{BASE}?mode=frame&src=" + f"http://localhost:{PORT}/audio.html%3Fmode%3Dmedia%26auto%3D1"

# Only this sink: no audio device, and no ALSA fallback either.
alsa = os.path.join(tmp, "asound.conf")
with open(alsa, "w") as f:
    f.write("pcm.!default { type null }\n")
ENV = {"PULSE_SERVER": PULSE, "ALSA_CONFIG_PATH": alsa, "DBUS_SESSION_BUS_ADDRESS": "unix:path=/nonexistent"}
t = Term(["bun", main, "-s", SESSION, "--profile", os.path.join(tmp, "profile"), f"{BASE}?mode=none"], cwd=ROOT, env=ENV)
CENV = dict(os.environ, PULSE_SERVER=PULSE, XDG_RUNTIME_DIR=t.runtime_dir, TERMIUM_NO_UPDATE_CHECK="1")

def ctl(*args):
    return subprocess.run(["bun", main, "ctl", "-s", SESSION, *args], cwd=ROOT, env=CENV, stdin=subprocess.DEVNULL,
                          capture_output=True, text=True, timeout=60)

def ctl_json(*args):
    r = ctl(*args, "--json")
    try:
        return json.loads(r.stdout)
    except ValueError:
        return {"_error": (r.returncode, r.stdout, r.stderr)}

def tab(id_):
    tabs = ctl_json("tabs")
    return next((x for x in tabs if isinstance(x, dict) and x.get("id") == id_), {}) if isinstance(tabs, list) else {}

def cell_of(row, ch):
    """1-based column of `ch` on a screen row (wide characters take two cells), or None."""
    with t.lock:
        line = t.screen.buffer[row - 1]
        for x in range(t.cols):
            if line[x].data == ch:
                return x + 1
    return None

def tabbar():
    return t.line(1)

def seg(n):
    """Tab n's text on the tab bar ("" if not shown)."""
    line = tabbar()
    i = line.find(f" {n} ")
    return line[i:].split("│")[0] if i >= 0 else ""

def is_silent(q):
    return 0 <= q < 50

def prefix(k):
    t.key("ctrl+b"); t.key(k)
    time.sleep(0.3)

try:
    check("termium starts", t.wait_for(lambda: "audio" in t.line(1), 40), t.text()[:400])
    # (Not in the first tab: a fresh profile's reloads by itself in its first seconds.)
    first = ctl_json("tabs")[0]["id"]
    for u in (f"{BASE}?mode=media", f"{BASE}?mode=osc", FRAME):
        ctl("open", u, "--new-tab")
    ctl("close", str(first))
    tabs = ctl_json("tabs")
    ids = {m: next(x["id"] for x in tabs if f"mode={m}" in x["url"]) for m in ("media", "osc", "frame")}
    check("nothing plays yet: no icon", "♪" not in tabbar() and "🔇" not in tabbar(), tabbar())

    pos = {"media": 1, "osc": 2, "frame": 3}

    def play(mode):
        ctl("eval", "start()", "--tab", str(ids[mode]))
        ok = t.wait_for(lambda: tab(ids[mode]).get("audible") is True, 15, 0.3)
        check(f"{mode}: ctl tabs says it plays", ok, json.dumps(tab(ids[mode])))
        check(f"{mode}: ♪ on its tab", t.wait_for(lambda: "♪" in seg(pos[mode]), 5), tabbar())
        check(f"{mode}: ♪ on its space in the sidebar", "♪" in t.line(3), t.line(3))
        q = rms()
        check(f"{mode}: sound reaches the sink", q > 1000, f"rms {q:.0f}")

    def silent(mode, how):
        check(f"{mode}: muted ({how}) per ctl tabs", t.wait_for(lambda: tab(ids[mode]).get("muted") is True, 5, 0.3), json.dumps(tab(ids[mode])))
        check(f"{mode}: 🔇 on its tab ({how})", t.wait_for(lambda: "🔇" in seg(pos[mode]), 5), tabbar())
        q = rms()
        check(f"{mode}: silent at the sink ({how})", is_silent(q), f"rms {q:.0f}")

    def loud(mode, how):
        check(f"{mode}: unmuted ({how}) per ctl tabs", t.wait_for(lambda: tab(ids[mode]).get("muted") is False, 5, 0.3), json.dumps(tab(ids[mode])))
        check(f"{mode}: back to ♪ ({how})", t.wait_for(lambda: "♪" in seg(pos[mode]) and "🔇" not in tabbar(), 5), tabbar())
        q = rms()
        check(f"{mode}: sound again ({how})", q > 1000, f"rms {q:.0f}")

    def stop(mode):
        ctl("eval", "stop()", "--tab", str(ids[mode]))
        check(f"{mode}: icon clears once it stops", t.wait_for(lambda: "♪" not in tabbar() and "🔇" not in tabbar(), 15), tabbar())
        check(f"{mode}: ctl tabs: no longer playing", not tab(ids[mode]).get("audible"), json.dumps(tab(ids[mode])))
        check(f"{mode}: and the sidebar", "♪" not in t.line(3), t.line(3))

    # 1. <audio>, in a background tab (the frame tab is in front): click its icon.
    play("media")
    t.click_cell(cell_of(1, "♪"), 1)
    silent("media", "click")
    st = ctl_json("eval", "state()", "--tab", str(ids["media"])).get("value") or {}
    time.sleep(0.5)
    st2 = ctl_json("eval", "state()", "--tab", str(ids["media"])).get("value") or {}
    check("media: the page still plays, unaware (not paused, not el.muted, time runs)",
          st.get("paused") is False and st.get("muted") is False and st2.get("time") not in (None, st.get("time")), f"{st} {st2}")  # (it loops: the time can start over)
    check("media: clicking the icon didn't switch tabs", tab(ids["frame"]).get("active") is True, json.dumps(ctl_json("tabs")))
    # Survives switching to it and away.
    for n in ("1", "3"):
        prefix(n)
        check(f"media: still muted after switching to tab {n}", tab(ids["media"]).get("muted") is True and "🔇" in seg(1), tabbar())
    q = rms()
    check("media: still silent after the switches", is_silent(q), f"rms {q:.0f}")
    t.click_cell(cell_of(1, "🔇"), 1)
    loud("media", "click")
    stop("media")

    # 2. Web Audio: ctl mute / unmute.
    play("osc")
    r = ctl("mute", str(ids["osc"]))
    check("osc: ctl mute answers", r.returncode == 0 and r.stdout.startswith(f"muted {ids['osc']}"), r.stdout + r.stderr)
    silent("osc", "ctl")
    st = ctl_json("eval", "state()", "--tab", str(ids["osc"])).get("value") or {}
    check("osc: the AudioContext still runs (the page can't tell)", st.get("ctx") == "running", str(st))
    ctl("select", str(ids["osc"]))
    ctl("select", str(ids["frame"]))
    check("osc: still muted after ctl select to it and away", tab(ids["osc"]).get("muted") is True, json.dumps(tab(ids["osc"])))
    r = ctl("unmute", str(ids["osc"]))
    check("osc: ctl unmute answers", r.returncode == 0, r.stdout + r.stderr)
    loud("osc", "ctl")
    stop("osc")

    # 3. A cross-site iframe playing (its own renderer): Ctrl+B m on its tab.
    play("frame")
    prefix("m")
    silent("frame", "Ctrl+B m")
    prefix("1")
    prefix("3")
    check("frame: still muted after switching away and back", tab(ids["frame"]).get("muted") is True, json.dumps(tab(ids["frame"])))
    prefix("m")
    loud("frame", "Ctrl+B m")
    stop("frame")

    # 4. A split tab: one pane muted, sound from the other. The tab shows ♪
    # (sound comes out of it) and one toggle silences it; the next unmutes both.
    prefix("2")
    r = ctl("mute", str(ids["osc"]))
    prefix("v")
    t.key("escape")
    time.sleep(0.5)
    split = next((x["id"] for x in ctl_json("tabs") if x.get("tab") == 2 and x.get("pane") == 2), None)
    ctl("open", f"{BASE}?mode=osc", "--tab", str(split))
    ctl("eval", "start()", "--tab", str(split))
    ok = t.wait_for(lambda: tab(split).get("audible") is True, 15, 0.3)
    check("split: the unmuted pane plays, the tab shows ♪", ok and t.wait_for(lambda: "♪" in seg(2) and "🔇" not in seg(2), 5), tabbar())
    q = rms()
    check("split: sound reaches the sink", q > 1000, f"rms {q:.0f}")
    prefix("m")
    check("split: one Ctrl+B m mutes both panes", t.wait_for(lambda: tab(split).get("muted") is True and tab(ids["osc"]).get("muted") is True, 5, 0.3),
          json.dumps([tab(split), tab(ids["osc"])]))
    check("split: 🔇 on the tab", t.wait_for(lambda: "🔇" in seg(2), 5), tabbar())
    q = rms()
    check("split: silent", is_silent(q), f"rms {q:.0f}")
    prefix("m")
    check("split: the next one unmutes both", t.wait_for(lambda: tab(split).get("muted") is False and tab(ids["osc"]).get("muted") is False, 5, 0.3),
          json.dumps([tab(split), tab(ids["osc"])]))
    q = rms()
    check("split: sound again", q > 1000, f"rms {q:.0f}")
    prefix("m")
    check("split: muted again", t.wait_for(lambda: tab(split).get("muted") is True, 5, 0.3), json.dumps(tab(split)))

    # 5. Its extension's worker goes (closed by another DevTools client), twice, while a
    # muted tab plays: it never makes a sound meanwhile, and muting works again after.
    port = ctl_json("devtools").get("port")

    def close_worker():
        workers = [x for x in json.loads(subprocess.run(["curl", "-s", f"http://127.0.0.1:{port}/json/list"], capture_output=True, text=True).stdout)
                   if x.get("type") == "service_worker" and x.get("url", "").endswith("/worker.js")]
        for w in workers:
            subprocess.run(["bun", os.path.join(ROOT, "tests/support/cdp-ext.ts"), "close", f"http://127.0.0.1:{port}", w["id"]],
                           cwd=ROOT, capture_output=True, timeout=30)
        return len(workers)

    check("worker: the split tab is muted and playing", tab(split).get("muted") is True and tab(split).get("audible") is True, json.dumps(tab(split)))
    # (Into a file: a pipe nobody reads meanwhile fills up, and sound is lost.)
    raw_path = os.path.join(tmp, "worker.raw")
    rec = subprocess.Popen(["timeout", "-s", "INT", "45", "parec", "--latency-msec=20", "-d", "termiumtest.monitor",
                            "--format=s16le", "--channels=1", "--rate=8000", "--raw"], env=AENV, stdout=open(raw_path, "wb"))
    check("worker: found and closed", close_worker() == 1)
    t0 = time.time()
    r = ctl("mute", str(ids["media"]), "--timeout", "40")
    check("worker: ctl mute (in flight as it goes) works once it's back", r.returncode == 0, f"{r.returncode} {r.stderr} after {time.time() - t0:.1f}s")
    check("worker: closed again", close_worker() == 1)
    r = ctl("unmute", str(split), "--timeout", "0.1")
    check("worker: a timed-out unmute says so", r.returncode == 4, f"{r.returncode} {r.stderr}")
    time.sleep(20)
    check("worker: ... and never unmutes later", tab(split).get("muted") is True, json.dumps(tab(split)))
    check("worker: mutes kept", tab(ids["media"]).get("muted") is True, json.dumps(tab(ids["media"])))
    rec.send_signal(signal.SIGINT)
    rec.wait()
    with open(raw_path, "rb") as f:
        raw = f.read()
    a = array.array("h", raw[: len(raw) // 2 * 2])
    loud = [i for i in range(len(a) // 400) if math.sqrt(sum(x * x for x in a[i * 400:(i + 1) * 400]) / 400) > 200]
    check("worker: not a sound from the muted tab throughout (50 ms windows)", len(a) > 8000 * 20 and not loud, f"{len(a)} samples, loud windows {loud[:5]}")
    r = ctl("unmute", str(split))
    check("worker: unmute works", r.returncode == 0, f"{r.returncode} {r.stderr}")
    q = rms()
    check("worker: sound again", q > 1000, f"rms {q:.0f}")
    ctl("unmute", str(ids["media"]))

    # The tab's right-click menu mutes it, and unmutes it.
    for label, want in (("Mute", True), ("Unmute", False)):
        t.click_cell(t.line(1).find(" 1 ") + 2, 1, 2)
        at = lambda: next((r for r in range(1, t.rows + 1) if re.search(rf"\b{label}\b +\^B m", t.line(r))), 0)
        t.wait_for(at, 5)
        row = at()
        if row:
            t.click_cell(t.line(row).find(label) + 1, row)
        check(f"tab menu: {label}", row > 0 and t.wait_for(lambda: tab(ids["media"]).get("muted") is want, 5), t.text()[:1500])
        time.sleep(0.6)  # (a second click on that cell sooner would be a double-click)
    # Pressed twice before the browser has answered the first: muted, then not.
    for k in ("ctrl+b", "m", "ctrl+b", "m"):
        t.key(k)
    time.sleep(2)
    check("Ctrl+B m twice, fast: not muted in the end", tab(ids["media"]).get("muted") is False and "🔇" not in seg(1), tabbar())
    prefix("2")

    # 6. A tab bar too narrow for the icon: clicking what's left of the tab never mutes.
    prefix("b")  # no sidebar
    t.resize(8, t.rows)
    time.sleep(1.5)
    line = tabbar()
    cut = list(range(line.find("‹") + 2, line.find("›") + 1))
    check("narrow: the tab is cut before its icon", "♪" not in line and "2" in line and cut, line)
    for x in cut:
        t.click_cell(x, 1)
    time.sleep(1)
    check("narrow: clicking the cut tab doesn't mute", tab(split).get("muted") is False, line + " | " + json.dumps(tab(split)))
    t.resize(160, t.rows)
    prefix("b")
    ctl("eval", "stop()", "--tab", str(split))

    r = ctl("mute", "99")
    check("ctl mute of no such tab fails", r.returncode == 1 and "no tab 99" in r.stderr, r.stderr)
    check("terminal still attached", t.alive and "audio" in t.line(1), t.text()[:300])
finally:
    try:
        t.close()
    finally:
        for p in reversed(procs):
            p.send_signal(signal.SIGTERM)
        for p in procs:
            try:
                p.wait(5)
            except subprocess.TimeoutExpired:
                p.kill()
        shutil.rmtree(tmp, ignore_errors=True)

print(f"\n{len(failures)} failure(s)" + (": " + ", ".join(failures) if failures else ""))
sys.exit(1 if failures else 0)
