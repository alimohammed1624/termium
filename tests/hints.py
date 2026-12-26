#!/usr/bin/env python3
"""Link hints against the real stack (termium + Helium).

A terminal (a PTY that answers like Ghostty) shows tests/fixtures/hints.html;
Ctrl+B o labels its links and buttons. Checks, at 100% zoom, at another
zoom and on a HiDPI terminal (2x cells), that every label is drawn where
its element is (the label's top-left pixel, and its cell, against the
element's box mapped to the pane), that typing a label clicks that element
(a capital: a link opens in a background tab), that Esc and a click put
the labels away, and that `termium ctl hints` gives the same labels and
`ctl click LABEL` clicks by them. Then the same in a light theme, under
another leader key, from the command palette and the ≡ menu, over the find
bar, in one pane of a split and with no bars (chromeless). Last,
tests/fixtures/hints-more.html: controls inside other clickable things or
with no box of their own, another site, another tab's labels, shortcuts.

Usage: python3 tests/hints.py [--shots DIR]
"""
import json, os, shutil, socket, subprocess, sys, tempfile, time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "scripts"))
from drive import Term

SHOTS = sys.argv[sys.argv.index("--shots") + 1] if "--shots" in sys.argv else None
failures = []
def check(name, cond, detail=""):
    print(("PASS " if cond else "FAIL ") + name + (f"  [{detail}]" if detail and not cond else ""))
    if not cond:
        failures.append(name)

main = os.path.join(ROOT, "src", "main.ts")
tmp = tempfile.mkdtemp(prefix="pr18-hints-")
rt = os.path.join(tmp, "run"); os.makedirs(rt)
ENV = {"XDG_RUNTIME_DIR": rt, "TMPDIR": tmp, "TERMIUM_NO_UPDATE_CHECK": "1",
       "XDG_DATA_HOME": os.path.join(tmp, "data"), "XDG_STATE_HOME": os.path.join(tmp, "state")}
with socket.socket() as so:
    so.bind(("127.0.0.1", 0)); PORT = so.getsockname()[1]
srv = subprocess.Popen([shutil.which("python3") or sys.executable, "-m", "http.server", str(PORT), "--bind", "127.0.0.1",
                        "--directory", os.path.join(ROOT, "tests", "fixtures")], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
time.sleep(0.5)
URL = f"http://127.0.0.1:{PORT}/hints.html"
YELLOW = (0xf9, 0xe2, 0xaf)
LATTE_YELLOW = (0xa5, 0x66, 0x0a)

def ctl(session, *args):
    return subprocess.run(["bun", main, "ctl", "-s", session, *args], cwd=ROOT, env=dict(os.environ, **ENV),
                          stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=60)

def ctl_json(session, *args):
    r = ctl(session, *args, "--json")
    try:
        return json.loads(r.stdout)
    except ValueError:
        return {"_error": (r.returncode, r.stdout, r.stderr)}

def page(session, expr):
    return ctl_json(session, "eval", expr).get("value")

def near(c, want, tol=24):
    return all(abs(a - b) <= tol for a, b in zip(c, want))

def overlay_count(session):
    # The labels' host element (its shadow root is closed: only the host shows).
    return page(session, "document.querySelectorAll('termium-hints').length")

def hints_up(t, session, leader="ctrl+b"):
    t.key(leader); t.key("o")
    return t.wait_for(lambda: overlay_count(session) == 1, 10)

def panes(t):
    """Where the pages' pictures are: (row, col, cols, rows), left to right."""
    with t.lock:
        return sorted(t.placements.values(), key=lambda p: (p[1], p[0]))

def labels_line_up(t, session, what, color=YELLOW, leader="ctrl+b", least=60):
    """Hints up: each label's top-left is on its element's top-left, in pixels and cells (in the rightmost pane)."""
    hints = ctl_json(session, "hints").get("hints") or []
    css = page(session, "[innerWidth, innerHeight]") or [1, 1]
    t.key(leader); t.key("o")
    ok = t.wait_for(lambda: overlay_count(session) == 1, 10)
    t.wait_frames(2, 10); t.wait_idle(0.8, 10)
    path = os.path.join(tmp, f"{session}-{what}.png")
    t.shot(path)
    if SHOTS:
        shutil.copy(path, os.path.join(SHOTS, f"{session}-{what}.png"))
    from PIL import Image
    img = Image.open(path).convert("RGB")
    row0, col0, pane_cols, pane_rows = panes(t)[-1]
    sx = pane_cols * t.cell_w / css[0]
    sy = pane_rows * t.cell_h / css[1]
    ox, oy = (col0 - 1) * t.cell_w, (row0 - 1) * t.cell_h
    # Labels whose element starts inside another labelled element may be covered by that one's label: skipped.
    def covered(h):
        return any(o is not h and o["rect"]["x"] <= h["rect"]["x"] < o["rect"]["x"] + 40 and o["rect"]["y"] <= h["rect"]["y"] < o["rect"]["y"] + 20
                   for o in hints if hints.index(o) > hints.index(h))
    # (One that would run over the right or bottom edge is moved to stay whole: checked below, with buttons put there.)
    size = max(8, round(t.cell_h / sx * 0.7))
    def at_edge(h):
        return h["rect"]["x"] + len(h["label"]) * size * 0.62 + 8 > css[0] or h["rect"]["y"] + size + 4 > css[1]
    bad, checked = [], 0
    for h in hints:
        if covered(h) or at_edge(h):
            continue
        r = h["rect"]
        # Where the element's top-left is on the terminal, in pixels.
        ex, ey = ox + r["x"] * sx, oy + r["y"] * sy
        # The label's top-left: its first yellow pixel going in diagonally from
        # 3 CSS px up-left of the element's corner (inside its 1px dark border).
        found = None
        for k in range(0, int(9 * max(sx, sy)) + 1):
            x, y = int(ex - 3 * sx + k * sx / max(sx, sy)), int(ey - 3 * sy + k * sy / max(sx, sy))
            if near(img.getpixel((max(0, x), max(0, y))), color):
                found = (x - sx, y - sy)  # back over the border
                break
        checked += 1
        if not found:
            bad.append((h["label"], h["text"], "no label"))
            continue
        # Within a CSS pixel (and so in the same cell) of the element's corner.
        lab_cell = (int(found[0] // t.cell_w) + 1, int(found[1] // t.cell_h) + 1)
        el_cell = (int(ex // t.cell_w) + 1, int(ey // t.cell_h) + 1)
        if abs(found[0] - ex) > 2.2 * sx or abs(found[1] - ey) > 2.2 * sy or (lab_cell != el_cell and
                (int((ex + sx) // t.cell_w) + 1, int((ey + sy) // t.cell_h) + 1) != lab_cell and
                (int((ex - sx) // t.cell_w) + 1, int((ey - sy) // t.cell_h) + 1) != lab_cell):
            bad.append((h["label"], h["text"], found, (ex, ey), lab_cell, el_cell))
    check(f"{what}: labels drawn ({len(hints)} hints)", ok and len(hints) > least, (ok, len(hints)))
    check(f"{what}: every label sits on its element (pixel and cell; {checked} checked)", checked > least * 0.8 and not bad, bad[:5])
    return hints

def by_id(hints, text):
    return next((h for h in hints if h["text"] == text), None)

sessions = []
try:
    # --- 100%, then zoomed
    s = "pr18-hints"; sessions.append(s)
    t = Term(["bun", main, "-s", s, "--profile", os.path.join(tmp, "p1"), URL], cols=160, rows=45, cwd=ROOT, env=ENV)
    check("the page shows", t.wait_frames(1, 40) and t.wait_text("Hints fixture", 30))
    t.wait_idle(1, 10)
    hints = labels_line_up(t, s, "zoom100")
    texts = [h["text"] for h in hints]
    check("covered, disabled and off-screen elements get no label",
          not any(x in texts for x in ("covered", "disabled", "below the fold")), texts)
    check("a button in an open shadow root, a role=button, fields and a select get labels",
          all(x in texts for x in ("shadow button", "role button", "A field")) and any(h["tag"] == "select" for h in hints), texts)
    check("a focusable span inside a link doesn't get a second label",
          sum(1 for h in hints if "nested span" in h["text"]) == 1, [h for h in hints if "nested" in h["text"]])
    check("a button in a same-origin frame gets a label", "frame button" in texts, texts)
    check("a button covered at its centre but not at its edge gets a label", "half covered" in texts, texts)
    check("the mode shows in the address line", "HINTS" in t.line(2), t.line(2))

    # Typing a label clicks its element (the label from ctl hints: the person's and the agent's agree).
    b7 = by_id(hints, "button 7")
    page(s, "window.clicks = []")
    for ch in b7["label"]:
        t.key(ch)
    clicked = t.wait_for(lambda: (page(s, "window.clicks") or [{}])[-1:] == [{"id": "b7", "ctrl": False, "meta": False, "trusted": True}], 10)
    check(f"typing {b7['label'].upper()} clicks button 7 (a trusted click)", clicked, page(s, "window.clicks"))
    check("...and the labels are gone", t.wait_for(lambda: overlay_count(s) == 0, 5) and "HINTS" not in t.line(2), t.line(2))

    # Typing the label of a button in a frame (one scaled by a transform too) clicks it (their labels line up: checked above).
    for name, fid in (("frame button", "fb"), ("scaled frame button", "fb2")):
        fb = by_id(hints, name)
        t.key("ctrl+b"); t.key("o"); t.wait_for(lambda: overlay_count(s) == 1, 10)
        page(s, "window.clicks = []")
        for ch in fb["label"]:
            t.key(ch)
        check(f"typing {fb['label'].upper()} clicks the {name}",
              t.wait_for(lambda: [c.get("id") for c in page(s, "window.clicks") or []] == [fid], 10), page(s, "window.clicks"))

    # A dialog coming up while the labels are up takes the keys (they don't go to the labels).
    t.key("ctrl+b"); t.key("o"); t.wait_for(lambda: overlay_count(s) == 1, 10)
    page(s, "setTimeout(() => { window.answer = prompt('pr18 question', 'base'); }, 300)")
    shown = t.wait_for(lambda: "pr18 question" in t.line(2), 10)
    check("a prompt() opening puts the labels away", shown and "HINTS" not in t.line(2), t.line(2))
    t.type("xy"); t.key("enter")
    check("...and what's typed then answers it", t.wait_for(lambda: page(s, "window.answer") == "xy", 10), page(s, "window.answer"))
    check("...with the labels gone from the page", overlay_count(s) == 0)

    # Narrowing: the first letter of a two-letter label leaves the labels open, Backspace takes it back, Esc ends.
    two = next(h for h in hints if len(h["label"]) == 2)
    t.key("ctrl+b"); t.key("o"); t.wait_for(lambda: overlay_count(s) == 1, 10)
    time.sleep(0.5)
    t.key(two["label"][0])
    check("one letter of a two-letter label narrows (still in hint mode, typed letter shown)",
          t.wait_for(lambda: f"HINTS {two['label'][0].upper()}" in t.line(2), 5), t.line(2))
    t.key("backspace")
    check("Backspace takes it back", t.wait_for(lambda: "HINTS " in t.line(2) and f"HINTS {two['label'][0].upper()}" not in t.line(2), 5), t.line(2))
    page(s, "window.clicks = []")
    t.key("escape")
    check("Esc puts the labels away, clicking nothing",
          t.wait_for(lambda: overlay_count(s) == 0, 5) and "HINTS" not in t.line(2) and page(s, "window.clicks.length") == 0)

    # A click on the page puts them away too (and goes through).
    t.key("ctrl+b"); t.key("o"); t.wait_for(lambda: overlay_count(s) == 1, 10)
    t.scroll(600, 600)
    check("scrolling puts the labels away", t.wait_for(lambda: overlay_count(s) == 0, 5) and "HINTS" not in t.line(2))
    page(s, "scrollTo(0, 0)")

    # A capital: the link opens in a background tab; this tab stays in front.
    real = by_id(hints, "a real link")
    t.key("ctrl+b"); t.key("o"); t.wait_for(lambda: overlay_count(s) == 1, 10)
    time.sleep(0.4)
    for i, ch in enumerate(real["label"]):
        t.key(f"shift+{ch}" if i == len(real["label"]) - 1 else ch)
    tabs = []
    check("a capital opens the link in a new tab", t.wait_for(lambda: len(tabs := ctl_json(s, "tabs")) == 2 and tabs, 10), ctl_json(s, "tabs"))
    tabs = ctl_json(s, "tabs")
    newt = [x for x in tabs if "page.html?from=hints" in x.get("url", "")]
    front = [x for x in tabs if x.get("active")]
    check("...in the background (the hinted page keeps the focus)", newt and front and "hints.html" in front[0]["url"], tabs)
    check("...and the hinted page itself didn't navigate", page(s, "location.pathname") == "/hints.html")
    if newt:
        ctl(s, "close", str(newt[0]["id"]))

    # ctl click by label.
    page(s, "window.clicks = []")
    hints = ctl_json(s, "hints").get("hints") or []
    l3 = by_id(hints, "link 3")
    r = ctl(s, "click", l3["label"].upper())
    check(f"ctl click {l3['label'].upper()} clicks link 3", r.returncode == 0 and (page(s, "window.clicks") or [{}])[-1].get("id") == "l3",
          (r.returncode, r.stdout, r.stderr, page(s, "window.clicks")))
    check("ctl hints gives ids that click works with",
          ctl(s, "click", by_id(hints, "button 2")["id"]).returncode == 0 and (page(s, "window.clicks") or [{}])[-1].get("id") == "b2")
    page(s, "window.clicks = []")
    half = by_id(hints, "half covered")
    r = ctl(s, "click", half["label"])
    check("ctl click LABEL clicks where the hint was found (an element covered at its centre)",
          r.returncode == 0 and [c.get("id") for c in page(s, "window.clicks") or []] == ["half"], (r.returncode, r.stderr, page(s, "window.clicks")))
    # Something new over a listed element (here inside the scaled frame): nothing clicked, exit 1.
    sf = by_id(hints, "scaled frame button")
    page(s, "(() => { const d = document.getElementById('frame2').contentDocument; const o = d.createElement('div'); o.id = 'fover';"
            " o.style.cssText = 'position:fixed;inset:0;background:#fff'; d.body.appendChild(o); })()")
    page(s, "window.clicks = []")
    r = ctl(s, "click", sf["label"])
    check("ctl click LABEL refuses an element covered since it was listed (in a scaled frame)",
          r.returncode == 1 and "isn't where it was listed" in r.stderr and page(s, "window.clicks") == [], (r.returncode, r.stderr, page(s, "window.clicks")))
    page(s, "document.getElementById('frame2').contentDocument.getElementById('fover').remove()")
    # Several agents listing at once: each gets the whole, consistent list.
    procs = [subprocess.Popen(["bun", main, "ctl", "-s", s, "hints", "--json"], cwd=ROOT, env=dict(os.environ, **ENV), stdin=subprocess.DEVNULL,
                              stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True) for _ in range(4)]
    outs = [json.loads(p.communicate(timeout=60)[0] or "{}").get("hints") for p in procs]
    check("ctl hints run at once give the same list", all(o == outs[0] for o in outs) and len(outs[0] or []) > 60
          and all(h.get("id") for h in outs[0]), [len(o or []) for o in outs])
    r = ctl(s, "click", "zzz")
    check("an unknown label is exit 1, saying where labels come from", r.returncode == 1 and "ctl hints" in r.stderr, (r.returncode, r.stderr))
    human = ctl(s, "hints").stdout
    check("ctl hints prints one line per label", f'{l3["label"].upper()}' in human and '"link 3"' in human and "[" in human, human[:300])

    # Zoomed in: other CSS sizes, the same lining up.
    t.key("alt+equal"); t.key("alt+equal")
    t.wait_for(lambda: "121%" in t.line(2), 10)
    t.wait_frames(2, 10); t.wait_idle(1, 10)
    labels_line_up(t, s, "zoom121")
    t.key("escape")
    t.key("alt+0"); t.wait_for(lambda: "121%" not in t.line(2), 10); t.wait_idle(1, 10)
    # The page's own CSS zoom, on body and on html, isn't the labels'.
    for where, z in (("body", 1.5), ("documentElement", 0.8)):
        page(s, f"document.{where}.style.zoom = '{z}'; 1"); t.wait_idle(0.8, 10)
        labels_line_up(t, s, f"css-zoom-{where}", least=30)
        t.key("escape"); t.wait_for(lambda: overlay_count(s) == 0, 5)
        page(s, f"document.{where}.style.zoom = ''; 1")
    # Labels at the right and bottom edges are whole.
    page(s, "document.body.insertAdjacentHTML('beforeend', '<div id=edges style=\"position: fixed; inset: 0; background: #fff\">' + "
            "'<button style=\"position: absolute; right: 0; top: 200px; width: 14px; height: 30px; padding: 0\"></button>' + "
            "'<button style=\"position: absolute; left: 600px; bottom: -24px; width: 80px; height: 30px\"></button></div>'); 1")
    t.wait_idle(0.8, 10); hints_up(t, s); t.wait_frames(1, 10); t.wait_idle(0.8, 10)
    edge = os.path.join(tmp, "edges.png"); t.shot(edge)
    from PIL import Image
    img = Image.open(edge).convert("RGB")
    def yellow(x0, y0, x1, y1):
        at = [(x, y) for x in range(x0, x1) for y in range(y0, y1) if near(img.getpixel((x, y)), YELLOW)]
        return (max(x for x, _ in at) - min(x for x, _ in at) + 1, max(y for _, y in at) - min(y for _, y in at) + 1) if at else (0, 0)
    right, bottom = yellow(img.width - 80, 200, img.width, 300), yellow(780, img.height - 60, 900, img.height)
    check("labels at the right and bottom edges are whole", right[0] >= 10 and abs(right[0] - bottom[0]) <= 2 and abs(right[1] - bottom[1]) <= 2 and bottom[1] >= 12, (right, bottom))
    t.key("escape")
    # Documents of other kinds, and a form with a field called like something hints read.
    for kind in ("hints.xhtml", "hints.svg"):
        ctl(s, "open", URL.replace("hints.html", kind)); t.wait_idle(1, 10)
        hints = ctl_json(s, "hints").get("hints") or []
        want = {"hints.xhtml": ["in a form", "email", "Send it", "in a frame"], "hints.svg": ["svg link"]}[kind]
        check(f"{kind}: its controls are listed", [h["text"] for h in hints] == want, hints)
        if kind == "hints.xhtml":
            r = ctl(s, "click", by_id(hints, "Send it")["label"]) if by_id(hints, "Send it") else None
            check(f"{kind}: a label in that form clicks", r and r.returncode == 0 and page(s, "window.sent") is True, r and r.stderr)
        up = hints_up(t, s); t.wait_frames(1, 10); t.wait_idle(0.8, 10); t.shot(edge); img = Image.open(edge).convert("RGB")
        check(f"{kind}: its labels show", up and yellow(220, 40, 900, 500) != (0, 0), (up, t.text()[-400:]))
        t.key("escape")
    t.close()

    # --- HiDPI: 2x cells (devicePixelRatio 2).
    s2 = "pr18-hints-hidpi"; sessions.append(s2)
    t = Term(["bun", main, "-s", s2, "--profile", os.path.join(tmp, "p2"), URL], cols=120, rows=36, cell_w=20, cell_h=40, cwd=ROOT, env=ENV)
    check("HiDPI: the page shows", t.wait_frames(1, 40) and t.wait_text("Hints fixture", 30))
    t.wait_idle(1, 10)
    check("HiDPI: devicePixelRatio is 2", page(s2, "devicePixelRatio") == 2, page(s2, "devicePixelRatio"))
    hints = labels_line_up(t, s2, "hidpi")
    t.key("escape")
    # Something always moving: termium keeps taking screenshots of the page (as at HiDPI it does on every change).
    page(s2, "(() => { const d = document.createElement('div'); d.id = 'spinner'; d.style.cssText = 'position:fixed;right:4px;bottom:4px;width:30px;height:30px;background:red';"
             " d.animate([{ transform: 'rotate(0)' }, { transform: 'rotate(360deg)' }], { duration: 400, iterations: Infinity }); document.body.appendChild(d); })()")
    time.sleep(0.5)
    hints = ctl_json(s2, "hints").get("hints") or []
    bad = []
    for want in ("button 1", "button 5", "link 12", "button 24", "frame button", "scaled frame button"):
        h = by_id(hints, want)
        page(s2, "window.clicks = []")
        r = ctl(s2, "click", h["label"])
        got = [c.get("id") for c in page(s2, "window.clicks") or []]
        if r.returncode != 0 or got != [{"frame button": "fb", "scaled frame button": "fb2"}.get(want, want.replace("button ", "b").replace("link ", "l"))]:
            bad.append((want, r.returncode, r.stderr.strip(), got))
    check("HiDPI, while the page keeps changing: ctl click LABEL clicks the right element every time", not bad, bad)
    hints = ctl_json(s2, "hints").get("hints") or []
    # Typed labels too, each click right after its labels go (a new frame, and a screenshot of it, under way).
    for want in ("button 3", "link 21", "button 20"):
        h = by_id(hints, want)
        t.key("ctrl+b"); t.key("o"); t.wait_for(lambda: overlay_count(s2) == 1, 10)
        page(s2, "window.clicks = []")
        for ch in h["label"]:
            t.key(ch)
        check(f"HiDPI: typing {h['label'].upper()} clicks {want}",
              t.wait_for(lambda: [c.get("id") for c in page(s2, "window.clicks") or []] == [want.replace("button ", "b").replace("link ", "l")], 10),
              page(s2, "window.clicks"))
    t.close()

    # --- A light theme and another leader; the palette, the ≡ menu and find; a split; no bars.
    s3 = "pr18-hints-light"; sessions.append(s3)
    t = Term(["bun", main, "-s", s3, "--theme", "catppuccin-latte", "--leader", "ctrl-a", "--profile", os.path.join(tmp, "p3"), URL],
             cols=160, rows=45, cwd=ROOT, env=ENV)
    check("light: the page shows", t.wait_frames(1, 40) and t.wait_text("Hints fixture", 30))
    t.wait_idle(1, 10)
    hints = labels_line_up(t, s3, "light", color=LATTE_YELLOW, leader="ctrl+a")
    # The leader works over the labels: they go, and it waits for its key.
    t.key("ctrl+a")
    check("the leader puts the labels away and waits for its key",
          t.wait_for(lambda: overlay_count(s3) == 0 and "^A" in t.line(2) and "HINTS" not in t.line(2), 5), t.line(2))
    t.key("?")
    check("the key help lists link hints", t.wait_text("link hints", 5))
    t.key("escape"); t.wait_idle(0.5, 5)
    t.key("ctrl+l"); time.sleep(0.4); t.type(">link hints")
    check("the command palette lists them, with their keys", t.wait_text("Link hints", 5) and "Ctrl+A o" in t.text(), t.text())
    t.key("down"); t.key("enter")
    if not t.wait_for(lambda: overlay_count(s3) == 1, 5):
        check("...and starts them", False, t.text())
    b9 = by_id(hints, "button 9")
    page(s3, "window.clicks = []")
    for ch in b9["label"]:
        t.key(ch)
    check("...and starts them: typing a label clicks", t.wait_for(lambda: [c.get("id") for c in page(s3, "window.clicks") or []] == ["b9"], 10), page(s3, "window.clicks"))
    # The find bar open: hints take over from it, from the keys and from the ≡ menu.
    t.key("ctrl+f"); t.wait_text("Find", 5); t.type("link")
    check("hints from the find bar: it closes", hints_up(t, s3, "ctrl+a") and t.wait_for(lambda: "HINTS" in t.line(2), 5), t.line(2))
    t.key("escape"); t.wait_for(lambda: overlay_count(s3) == 0, 5)
    t.click_cell(159, 2)
    listed = t.wait_text("Link hints", 5)
    row = next((r for r in range(1, 46) if "Link hints" in t.line(r)), 0)
    t.click_cell(t.line(row).find("Link hints") + 3, row)
    check("the ≡ menu starts them", listed and t.wait_for(lambda: overlay_count(s3) == 1, 5), t.line(row))
    # A menu opened by mouse puts them away.
    t.click_cell(159, 2)
    check("opening a menu puts the labels away", t.wait_for(lambda: overlay_count(s3) == 0, 5) and "HINTS" not in t.line(2) and t.wait_text("Edit address", 5))
    t.key("escape")

    # A split: the labels are the focused pane's.
    t.key("ctrl+a"); t.key("v"); time.sleep(1)
    t.type(URL + "?right"); t.key("enter")
    check("split: the second pane shows the page", t.wait_for(lambda: page(s3, "location.search") == "?right" and len(panes(t)) == 2, 15), panes(t))
    t.wait_idle(1, 10)
    left, right = [x["id"] for x in sorted(ctl_json(s3, "tabs"), key=lambda x: "?right" in x["url"])]
    labels_line_up(t, s3, "split", color=LATTE_YELLOW, leader="ctrl+a", least=30)
    count = lambda tab: ctl_json(s3, "eval", "document.querySelectorAll('termium-hints').length", "--tab", str(tab)).get("value")
    check("split: only the focused pane is labelled", count(right) == 1 and count(left) == 0, (count(left), count(right)))
    b2 = by_id(ctl_json(s3, "hints", str(right)).get("hints") or [], "button 2")
    page(s3, "window.clicks = []")
    for ch in b2["label"]:
        t.key(ch)
    check("split: typing a label clicks in that pane", t.wait_for(lambda: [c.get("id") for c in page(s3, "window.clicks") or []] == ["b2"], 10), page(s3, "window.clicks"))
    hints_up(t, s3, "ctrl+a")
    t.key("ctrl+a"); t.key("h")
    check("split: moving to the other pane leaves no labels", t.wait_for(lambda: count(right) == 0 and count(left) == 0, 5) and "HINTS" not in t.line(2))
    t.key("ctrl+a"); t.key("l"); t.key("ctrl+w")
    t.wait_for(lambda: len(panes(t)) == 1, 10); t.wait_idle(1, 10)

    # Chromeless: the page has every row; no line over its labels.
    t.key("ctrl+a"); t.key("shift+f")
    check("chromeless: the page fills the terminal", t.wait_for(lambda: panes(t) == [(1, 1, 160, 45)], 10), panes(t))
    hints = labels_line_up(t, s3, "chromeless", color=LATTE_YELLOW, leader="ctrl+a")
    check("chromeless: nothing covers the labels on the top row", not t.line(1).strip(), t.line(1))
    b4 = by_id(hints, "button 4")
    page(s3, "window.clicks = []")
    for ch in b4["label"]:
        t.key(ch)
    check("chromeless: typing a label clicks", t.wait_for(lambda: [c.get("id") for c in page(s3, "window.clicks") or []] == ["b4"], 10), page(s3, "window.clicks"))
    t.close()

    # --- Controls inside other clickable things, ones with no box of their own, other tabs' labels, other sites.
    s4 = "pr18-hints-more"; sessions.append(s4)
    MORE = f"http://localhost:{PORT}/hints-more.html"
    SMALL = f"http://127.0.0.1:{PORT}/page.html"
    t = Term(["bun", main, "-s", s4, "--profile", os.path.join(tmp, "p4"), SMALL], cols=160, rows=45, cwd=ROOT, env=ENV)
    check("more: the first page shows", t.wait_frames(1, 40) and t.wait_text("termium test page", 30))
    t.wait_idle(1, 10)
    # From a small page, hinted, to another site with frames: another renderer, where the
    # number of the first one's isolated world is a frame's (or the page's own) world.
    for who in ("ctl hints", "the person's"):
        ctl(s4, "open", SMALL); t.wait_idle(1, 10)
        first = ctl_json(s4, "hints").get("hints") or []
        ctl(s4, "open", URL.replace("127.0.0.1", "localhost")); t.wait_idle(1, 10)
        if who == "ctl hints":
            n = len(ctl_json(s4, "hints").get("hints") or [])
            check("hints work on another site, after a listing on the one before", len(first) > 5 and n > 60, (len(first), n))
        else:
            check("...the person's too", hints_up(t, s4), t.text()[-200:])
            t.key("escape"); t.wait_for(lambda: overlay_count(s4) == 0, 5)
    ctl(s4, "open", MORE); t.wait_idle(1, 10)
    # Each is listed once, and clicking its label clicks it, not something in or around it.
    want = {"body span": "body-span", "body button": "body-button", "pane button": "pane-button", "pane link": "pane-link", "the pane": "pane",
            "first item": "item1", "second item": "item2", "the menu": "menu", "parent item": "parent-item", "child item": "child-item",
            "card menu": "card-menu", "the card": "card", "left area": "area1", "round area": "area2", "slanted area": "area3", "floated child": "floated",
            "absolute child": "absolute", "contents link": "contents", "hidden check": "hidden-label", "clear check": "clear-label",
            "agree to the long terms of use now": "terms-label", "the long terms of use": "terms", "padded frame button": "pb",
            "slotted text": "slot-text", "slotted span": "slot-span", "slotted button": "slot-button", "save card": "save", "card link save card": "card-link", "svg link": "svg-link"}
    for name, eid in want.items():
        hints = ctl_json(s4, "hints").get("hints") or []
        n = sum(1 for h in hints if h["text"] == name)
        h = by_id(hints, name)
        if not h:
            check(f"more: {name} gets a label and it clicks it", False, "no label")
            continue
        page(s4, "window.clicks = []")
        r = ctl(s4, "click", h["label"])
        got = page(s4, "window.clicks") or []
        # (A click on a label clicks its checkbox too.)
        check(f"more: {name} gets a label and it clicks it", n == 1 and r.returncode == 0 and got[:1] == [eid], (n, r.returncode, r.stderr.strip(), got, h["rect"]))
    # The ids of ones with no box of their own click too.
    for name in ("left area", "slanted area", "contents link", "absolute child"):
        h = by_id(ctl_json(s4, "hints").get("hints") or [], name)
        page(s4, "window.clicks = []")
        r = ctl(s4, "click", h["id"]) if h else None
        check(f"more: {name}'s id clicks it", r and r.returncode == 0 and page(s4, "window.clicks") == [want[name]], (h, r and r.stderr, page(s4, "window.clicks")))
    h = by_id(ctl_json(s4, "hints").get("hints") or [], "svg link")
    check("more: an SVG link says where it goes", h and h.get("href", "").endswith("hints-more.html#svg-link"), h)
    checked = page(s4, "['hidden-check', 'clear-check', 'terms-check'].map((i) => document.getElementById(i).checked)")
    check("more: labels of hidden checkboxes tick them", checked == [True, True, True], checked)
    check("more: nothing for the body itself", not any(h["tag"] == "body" for h in ctl_json(s4, "hints").get("hints") or []))
    frame = page(s4, "(() => { const f = document.getElementById('padded'), b = f.getBoundingClientRect(); return [Math.round(b.left + 61), Math.round(b.top + 31)]; })()")
    h = by_id(ctl_json(s4, "hints").get("hints") or [], "padded frame button")
    check("more: the padded frame's button is listed where it is", h and frame and abs(h["rect"]["x"] - frame[0]) <= 1 and abs(h["rect"]["y"] - frame[1]) <= 1, (h, frame))

    # Three-letter labels: a capital taken back doesn't count, a letter held is typed once.
    page(s4, "document.body.insertAdjacentHTML('beforeend', '<div id=grid style=\"position: fixed; inset: 0; background: #fff\">' + "
             "Array.from({ length: 230 }, (_, i) => `<a id=g${i} href=#g${i} style=\"display: inline-block; width: 60px; height: 24px\">g${i}</a>`).join('') + '</div>'); 1")
    long = [h for h in ctl_json(s4, "hints").get("hints") or [] if len(h["label"]) == 3]
    check("more: 230 links get labels of up to three letters", len(long) > 0, len(long))
    if long:
        a, b, c = long[-1]["label"]
        tabs = len(ctl_json(s4, "tabs")); page(s4, "window.clicks = []"); hints_up(t, s4)
        t.key(a)
        for _ in range(3):
            t.write(f"\x1b[{ord(a)};1:2u"); time.sleep(0.05)
        check("more: a letter held counts once", t.wait_for(lambda: f"HINTS {a.upper()} " in t.line(2), 3), t.line(2))
        t.key("shift+" + b); t.key("backspace"); t.key(b); t.key(c)
        check("more: a capital taken back doesn't open a new tab", t.wait_for(lambda: page(s4, "window.clicks") == [long[-1]["text"]], 8)
              and len(ctl_json(s4, "tabs")) == tabs, (page(s4, "window.clicks"), long[-1]))
    page(s4, "document.getElementById('grid').remove()")

    # A page that goes elsewhere with its labels up, and is come back to, doesn't have them any more.
    page(s4, "window.mark = 1; setTimeout(() => { location.href = 'page.html' }, 2500); 1")
    hints_up(t, s4); up = overlay_count(s4)
    t.wait_for(lambda: "page.html" in str(page(s4, "location.href")), 10); time.sleep(0.5)
    t.key("alt+left"); t.wait_for(lambda: "hints-more" in str(page(s4, "location.href")), 10); time.sleep(0.5)
    check("more: labels don't come back with a page left while they were up", up == 1 and overlay_count(s4) == 0, (up, overlay_count(s4), page(s4, "window.mark")))
    ctl(s4, "open", MORE); t.wait_idle(1, 10)

    # Two tabs: a label is its own tab's.
    ctl(s4, "open", MORE + "?two", "--new-tab"); t.wait_idle(1, 10)
    tabs = ctl_json(s4, "tabs")
    back, front = [x["id"] for x in sorted(tabs, key=lambda x: "?two" in x["url"])]
    field = lambda tab: ctl_json(s4, "eval", "document.getElementById('more-field').value", "--tab", str(tab)).get("value")
    clicks = lambda tab: ctl_json(s4, "eval", "window.clicks", "--tab", str(tab)).get("value")
    ctl_json(s4, "hints", str(front))
    hints = ctl_json(s4, "hints", str(back)).get("hints") or []
    f = by_id(hints, "More field")
    r = ctl(s4, "type", f["label"], "to the back", "--tab", str(back))
    check("ctl type LABEL --tab types in that tab", r.returncode == 0 and (field(back), field(front)) == ("to the back", ""), (r.returncode, r.stderr, field(back), field(front)))
    for tab in (back, front):
        ctl(s4, "eval", "window.clicks = []", "--tab", str(tab))
    b = by_id(hints, "body button")
    r = ctl(s4, "click", b["label"])
    check("ctl click LABEL of another tab's listing, without --tab, clicks nothing and says so",
          r.returncode == 1 and "--tab" in r.stderr and (clicks(back), clicks(front)) == ([], []), (r.returncode, r.stderr, clicks(back), clicks(front)))
    r = ctl(s4, "click", b["label"], "--tab", str(back))
    check("...and with --tab clicks there", r.returncode == 0 and (clicks(back), clicks(front)) == (["body-button"], []), (r.returncode, r.stderr, clicks(back), clicks(front)))

    # Shortcuts work over the labels, also with a letter that's in one.
    hints_up(t, s4)
    t.key("ctrl+t")
    check("Ctrl+T over the labels opens a tab", t.wait_for(lambda: len(ctl_json(s4, "tabs")) == 3, 10) and "HINTS" not in t.line(2), t.line(2))
    t.key("escape"); t.key("ctrl+w")
    t.wait_for(lambda: len(ctl_json(s4, "tabs")) == 2, 10)
    ctl(s4, "select", str(front)); t.wait_idle(1, 10)
    hints_up(t, s4)
    t.key("ctrl+w")
    check("Ctrl+W over the labels closes the tab", t.wait_for(lambda: [x["id"] for x in ctl_json(s4, "tabs")] == [back], 10), ctl_json(s4, "tabs"))
    t.close()
finally:
    for s in sessions:
        subprocess.run(["bun", main, "kill", s], cwd=ROOT, env=dict(os.environ, **ENV), capture_output=True, timeout=30)
    srv.terminate()
    shutil.rmtree(tmp, ignore_errors=True)

print(f"\n{len(failures)} failed" if failures else "\nall passed")
sys.exit(1 if failures else 0)
