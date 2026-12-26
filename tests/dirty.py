#!/usr/bin/env python3
"""Only changed regions of a frame are sent (issue #5), against the real
termium and headless browser: small changes go as patches over the last full
picture, never over what covers it (a menu, a split preview, the popup
address bar, the chromeless address line), and what is on screen always
equals a full repaint.

    python3 tests/dirty.py [OUT_DIR]
"""
import json, os, re, shutil, socket, subprocess, sys, tempfile, time
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "scripts"))
from drive import ICON_Z, PATCH_Z, Term
from PIL import Image, ImageChops

OUT = sys.argv[1] if len(sys.argv) > 1 else tempfile.mkdtemp(prefix="termium-dirty-")
os.makedirs(OUT, exist_ok=True)
www = tempfile.mkdtemp(prefix="termium-dirty-www-")
# Boxes that change colour 10 times a second while `go` is stored (every pane
# showing them follows it): in the top-left corner, and in the middle (where menus and split previews are).
with open(os.path.join(www, "boxes.html"), "w") as f:
    f.write("""<!doctype html><meta charset=utf-8><title>boxes</title>
<style>body{margin:0;background:#fff;font:16px sans-serif}
div{position:absolute;width:70px;height:50px}#a{left:4px;top:2px}#b{left:45%;top:45%}</style>
<div id=a></div><div id=b></div><p style="margin:120px 20px">Text that never changes.</p>
<script>let n = 0;
const paint = () => { a.style.background = `rgb(${n * 37 % 256},80,160)`; b.style.background = `rgb(60,${n * 53 % 256},90)`; };
paint(); setInterval(() => { if (localStorage.go === 'true') { n++; paint(); } }, 100);</script>""")
with socket.socket() as sock:
    sock.bind(("127.0.0.1", 0)); PORT = sock.getsockname()[1]
srv = subprocess.Popen([shutil.which("python3") or sys.executable, "-m", "http.server", str(PORT), "--bind", "127.0.0.1",
                        "--directory", www], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
time.sleep(0.5)

PATCH = b",z=%d," % PATCH_Z

failures = []
def check(name, cond, detail=""):
    print(("PASS " if cond else "FAIL ") + name + ("" if cond else f"  -- {detail!r}"), flush=True)
    if not cond:
        failures.append(name)


class Run:
    """termium showing the boxes, in a terminal of some size."""
    def __init__(self, label, **size):
        self.label = label
        self.t = t = Term(["bun", os.path.join(ROOT, "src/main.ts"), "-s", "dirty", "--profile", os.path.join(www, "profile-" + label),
                           f"http://127.0.0.1:{PORT}/boxes.html"], cwd=ROOT, **size)
        self.env = dict(os.environ, XDG_RUNTIME_DIR=t.runtime_dir, XDG_DATA_HOME=os.path.join(t.own_root, "data"),
                        XDG_STATE_HOME=os.path.join(t.own_root, "state"), TERMIUM_NO_UPDATE_CHECK="1")
        self.check("page loads", t.wait_text("boxes", 40) and t.wait_for(lambda: bool(t.placements), 20))
        t.wait_idle(1.0, 15)

    def check(self, name, cond, detail=""):
        check(f"{self.label}: {name}", cond, detail)

    def ctl(self, *args):
        r = subprocess.run(["bun", os.path.join(ROOT, "src/main.ts"), "ctl", "-s", "dirty", *args, "--json"],
                           cwd=ROOT, env=self.env, capture_output=True, text=True, timeout=60)
        return json.loads(r.stdout) if r.stdout.strip() else r.stderr

    def go(self, on):
        self.ctl("eval", f"localStorage.go = {str(on).lower()}")

    def sent(self, seconds):
        """(full pictures, patches) sent in the next seconds."""
        mark = len(self.t.raw)
        time.sleep(seconds)
        cmds = re.findall(rb"\x1b_G(a=[Tt][^;\x1b]*)", bytes(self.t.raw[mark:]))
        patches = sum(PATCH in c for c in cmds)
        return len(cmds) - patches, patches

    def patches_come(self, name):
        """Changes settle into patches alone, below the text (the first frames after a redraw go whole)."""
        got = []
        ok = self.t.wait_for(lambda: got.append(self.sent(1.0)) or (got[-1][0] == 0 and got[-1][1] >= 3), 8)
        with self.t.lock:
            high = [z for z in self.t.zindex.values() if z > PATCH_Z and z != ICON_Z]
        self.check(name, ok and not high, (got, high))

    def over(self, rect):
        """Pictures (patches too) over any cell of rect (row, col, cols, rows)."""
        r, c, w, h = rect
        with self.t.lock:
            return [(i, p) for i, ps in self.t.pieces.items() for p, _ in ps.values()
                    if p[0] < r + h and r < p[0] + p[3] and p[1] < c + w and c < p[1] + p[2]]

    def stays_clear(self, name, rect, seconds=2.0):
        """Nothing is drawn over rect while the boxes change (twice in a row: a look may fall in the middle of an update)."""
        mark = len(self.t.raw)
        end = time.time() + seconds
        bad = None
        while time.time() < end and not bad:
            if self.over(rect):
                time.sleep(0.1)
                bad = self.over(rect)
            time.sleep(0.05)
        self.check(name, not bad and len(self.t.raw) > mark, (rect, bad, len(self.t.raw) - mark))

    def same_as_repaint(self, name):
        """With the boxes still, the screen equals a full repaint."""
        t = self.t
        self.go(False)
        time.sleep(1.0); t.wait_idle(1.5, 10)  # (with big cells, the last picture can take a second)
        a, b = (os.path.join(OUT, f"{self.label}-{re.sub('[^a-z]+', '-', name)}-{x}.png") for x in ("shown", "repaint"))
        t.shot(a)
        t.resize(t.cols - 1, t.rows); time.sleep(0.4); t.wait_idle(0.8, 10)
        mark = len(t.raw)
        t.resize(t.cols + 1, t.rows); time.sleep(0.4); t.wait_idle(1.0, 10)
        full = [c for c in re.findall(rb"\x1b_G(a=T[^;\x1b]*)", bytes(t.raw[mark:])) if PATCH not in c]
        t.shot(b)
        diff = ImageChops.difference(Image.open(a), Image.open(b)).getbbox()
        self.check(name, diff is None and bool(full), (diff, len(full), a, b))
        self.go(True)

    def cell(self, text):
        """1-based (row, col) of text on screen."""
        for i, line in enumerate(self.t.text().split("\n")):
            if text in line:
                return i + 1, line.index(text) + 1
        return None


def bars(run):
    t = run.t
    run.go(True)
    run.patches_come("small changes go as patches")
    run.same_as_repaint("the patched picture equals a full repaint")

    # A menu over the box in the middle.
    run.patches_come("patches again after a repaint")
    g = next(iter(t.frame_placements().values()))
    mid = (g[1] + int(g[2] * 0.45) + 2, g[0] + int(g[3] * 0.45) + 1)
    t.click_cell(*mid, button=2)
    run.check("a right-click opens the page menu", t.wait_for(lambda: run.cell("Reload"), 5), t.text()[:600])
    row, col = run.cell("Reload") or (1, 1)
    menu = (row, col, 12, 3)
    run.stays_clear("patches stay off an open menu", menu)
    run.check("...which still shows", run.cell("Reload") == (row, col))
    t.key("escape")
    run.check("closing it brings the page back there", t.wait_for(lambda: run.over(menu), 5))
    run.patches_come("patches again after the menu")
    run.same_as_repaint("the picture is right after the menu")

    # The popup address bar takes the pages away, patches too.
    run.patches_come("patches before the popup")
    t.key("ctrl+l")
    run.check("the popup address bar takes every picture away", t.wait_for(lambda: not t.placements, 5), t.placements)
    time.sleep(1.0)
    run.check("...and none comes back while it's open", not t.placements, t.placements)
    t.key("escape")
    run.patches_come("patches again after the popup")

    # Two panes: the split preview is a hole as well, and each pane has its own patches.
    t.key("ctrl+b"); t.key("v"); t.wait_for(lambda: run.cell("Go to an address"), 5)
    t.type(f"http://127.0.0.1:{PORT}/boxes.html"); t.key("enter")
    run.check("a second pane shows the page", t.wait_for(lambda: len(t.frame_placements()) == 2, 20), t.frame_placements())
    time.sleep(1.0); run.go(True)
    run.patches_come("patches with two panes")
    # The first pane's header: pointing at its ⊞ shows the four split arrows there.
    r, line = next(((i + 1, x) for i, x in enumerate(t.text().split("\n")) if i > 1 and "⊞" in x), (3, ""))
    c = line.find("⊞") + 1
    point = lambda col: t.mouse((col - 1) * t.cell_w + t.cell_w // 2, (r - 1) * t.cell_h + t.cell_h // 2, action="move")
    point(c)
    run.check("pointing at a pane's ⊞ shows the split arrows", c > 0 and t.wait_for(lambda: "→" in t.line(r), 4), t.line(r))
    point(t.line(r).find("→") + 1)
    run.check("pointing at one shows the new divider", t.wait_for(lambda: run.cell("┊"), 5), t.line(r))
    if at := run.cell("┊"):
        run.stays_clear("patches stay off the split preview", (at[0], at[1], 1, 5))
    t.mouse((g[1] + 3) * t.cell_w, (g[0] + 20) * t.cell_h, action="move")
    run.check("...which goes with the pointer", t.wait_for(lambda: not run.cell("┊"), 5))
    run.same_as_repaint("two panes equal a full repaint")


def zoomed(run):
    """Zoomed out: the browser scales frames down to the pane."""
    for step in (1, 2):
        run.t.key("alt+minus"); time.sleep(1.0)
        run.go(True)
        run.patches_come(f"zoomed out {step}x: small changes go as patches")
        run.same_as_repaint(f"zoomed out {step}x the picture equals a full repaint")


def hidpi(run):
    """Pictures come from screenshots; a page that can't give one isn't asked over and over."""
    run.go(True)
    run.patches_come("small changes go as patches")
    run.same_as_repaint("the patched picture equals a full repaint")
    log = os.path.join(run.t.own_root, "state", "termium", "termium.log")
    errors = lambda: open(log).read().count("captureScreenshot") if os.path.exists(log) else -1
    ps = subprocess.run(["ps", "-eo", "pid=,args="], capture_output=True, text=True).stdout.splitlines()
    pids = [int(p.split()[0]) for p in ps if "--type=renderer" in p and os.path.join(www, "profile-" + run.label) in p]
    for pid in pids:
        os.kill(pid, 9)
    run.check("the page's crash shows", bool(pids) and run.t.wait_for(lambda: "crashed" in run.t.text(), 8), (pids, run.t.line(2)))
    time.sleep(2)
    before = errors(); time.sleep(3)
    run.check("a crashed page isn't captured again and again", before >= 0 and errors() - before <= 1, (before, errors()))


def chromeless(run):
    t = run.t
    run.ctl("chromeless", "on")
    run.check("the page fills the terminal", t.wait_for(lambda: list(t.frame_placements().values()) == [(1, 1, t.cols, t.rows)], 12), t.frame_placements())
    run.go(True)
    run.patches_come("small changes go as patches")
    top = (1, 1, t.cols, 1)
    run.check("a patch is on the top row", t.wait_for(lambda: any(t.zindex.get(i) == PATCH_Z for i, _ in run.over(top)), 5))
    for name, still in (("changing", False), ("still", True)):
        if still:
            run.go(False); t.wait_idle(0.8, 8)
        mark = len(t.raw)
        t.key("ctrl+b")
        run.check(f"{name}: the address line shows for Ctrl+B", t.wait_for(lambda: "^B" in t.line(1), 4), t.line(1))
        t.wait_for(lambda: not run.over(top), 2)
        if still:
            time.sleep(0.5)
            run.check("still: no picture is over it, and none was sent again", not run.over(top) and not re.search(rb"\x1b_Ga=[Tt]", bytes(t.raw[mark:])), run.over(top))
        else:
            run.stays_clear("changing: patches stay off it", top)
        t.key("escape")
        run.check(f"{name}: the page is back there after", t.wait_for(lambda: run.over(top), 5))
        run.same_as_repaint(f"{name} the picture is right after it")
        run.patches_come(f"{name}: patches again after it")


SIZES = {
    "bars": (bars, dict(cols=120, rows=36, cell_w=10, cell_h=20)),
    "chromeless": (chromeless, dict(cols=100, rows=30, cell_w=10, cell_h=20)),
    "hidpi": (hidpi, dict(cols=80, rows=24, cell_w=20, cell_h=40)),
    "zoomed": (zoomed, dict(cols=121, rows=37, cell_w=10, cell_h=20)),
    # Fractional scale factors (1.25, 1.75): frames are a pixel or two bigger than the pane.
    "scale125": (bars, dict(cols=120, rows=36, cell_w=11, cell_h=24)),
    "scale175": (chromeless, dict(cols=101, rows=31, cell_w=15, cell_h=33)),
    # Cells so tall that a patch is one row: under the address line nothing of it is left.
    "tall": (chromeless, dict(cols=60, rows=14, cell_w=38, cell_h=76)),
}
runs = []
try:
    for label, (steps, size) in SIZES.items():
        runs.append(Run(label, **size))
        steps(runs[-1])
        runs[-1].t.close()
finally:
    for r in runs:
        r.t.close()
    srv.terminate()
    shutil.rmtree(www, ignore_errors=True)

print(f"\n{'ALL PASS' if not failures else str(len(failures)) + ' FAILURES: ' + ', '.join(failures)}")
sys.exit(1 if failures else 0)
