#!/usr/bin/env python3
"""Undo close: a closed tab or space comes back where it was, with its
address and history, from the toast's Undo or from Ctrl+Shift+T / Ctrl+B u.
Real termium + real headless Helium in a Ghostty-like PTY.

Usage: python3 tests/reopen.py
"""
import functools, http.server, json, os, shutil, socket, subprocess, sys, tempfile, threading, time
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "scripts"))
from drive import Term

tmp = tempfile.mkdtemp(prefix="termium-reopen-")
profile = os.path.join(tmp, "profile")
# The fixtures, and: every address asked for (HITS), one with "nocontent" in it answers 204
# (No Content: the page stays) while NOCONTENT is set, and "login" sends itself on to "inbox".
HITS = []
SENT = []  # how pages with "x=A" were asked for: (Sec-Fetch-Site, Referer)
NOCONTENT = False
class Handler(http.server.SimpleHTTPRequestHandler):
    def do_GET(self):
        if "x=A" in self.path: SENT.append((self.headers.get("Sec-Fetch-Site"), self.headers.get("Referer")))
        if "favicon" not in self.path: HITS.append(self.path.split("?", 1)[-1])
        if "login" in self.path:
            self.send_response(200); self.send_header("Content-Type", "text/html"); self.end_headers()
            self.wfile.write(b"<title>login</title><script>setTimeout(() => { if (window.sent !== 1) { window.sent = 1; location.href = 'page.html?inbox'; } }, 300)</script>"); return
        if "slow" in self.path: time.sleep(6)
        if "nocontent" in self.path and NOCONTENT:
            self.send_response(204); self.end_headers(); return
        super().do_GET()
    def end_headers(self):
        self.send_header("Cache-Control", "no-store"); super().end_headers()  # (every load asks here)
    def log_message(self, *a):
        pass
srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Handler, directory=os.path.join(ROOT, "tests", "fixtures")))
srv.daemon_threads = True
PORT = srv.server_address[1]
threading.Thread(target=srv.serve_forever, daemon=True).start()
BASE = f"http://127.0.0.1:{PORT}/page.html"
SESSION = "pr22-reopen"

failures = []
def check(name, cond, detail=""):
    print(("PASS " if cond else "FAIL ") + name + (f"  [{detail}]" if detail and not cond else ""))
    if not cond: failures.append(name)

COLS, ROWS = 120, 36
main = os.path.join(ROOT, "src/main.ts")
t = Term(["bun", main, "-s", SESSION, "--profile", profile, f"{BASE}?t=1"], cols=COLS, rows=ROWS, cwd=ROOT)
ENV = dict(os.environ, XDG_RUNTIME_DIR=t.runtime_dir, XDG_DATA_HOME=os.path.join(t.own_root, "data"),
           XDG_STATE_HOME=os.path.join(t.own_root, "state"), TERMIUM_NO_UPDATE_CHECK="1")

def ctl(*args):
    r = subprocess.run(["bun", main, "ctl", "-s", SESSION, *args, "--json"], cwd=ROOT, env=ENV, stdin=subprocess.DEVNULL,
                       capture_output=True, text=True, timeout=60, start_new_session=True)
    try:
        return json.loads(r.stdout)
    except ValueError:
        return {"_error": (r.returncode, r.stdout, r.stderr)}

def tabs():
    ts = ctl("tabs")
    return [(x["spaceName"], x["tab"], x["url"].split("?", 1)[-1]) for x in ts] if isinstance(ts, list) else ts

def active():
    """The active tab, with the address its page has loaded ("..." until it has)."""
    ts = ctl("tabs")
    a = [x for x in ts if x.get("active")] if isinstance(ts, list) else []
    if not a: return ts
    v = ctl("eval", "document.readyState === 'complete' ? location.href : ''")
    v = v.get("value") if isinstance(v, dict) else None
    return (a[0]["spaceName"], a[0]["tab"], v.split("?", 1)[-1] if v else "...")

def go(url):
    t.key("ctrl+l"); time.sleep(0.2); t.type(url); t.key("enter")

def wait(pred, timeout=15):
    end = time.time() + timeout
    while time.time() < end:
        try:
            if pred(): return True
        except Exception:
            pass
        time.sleep(0.3)
    return False

def toast_cell(s):
    for i, l in enumerate(t.screen.display):
        if s in l:
            return l.index(s) + 1, i + 1
    return None

try:
    t.wait_text("termium test page", 40); t.wait_idle(0.8, 10)
    # Three tabs; the middle one with a history: t=2 -> t=2b -> t=2c, back to t=2b.
    t.key("ctrl+t"); time.sleep(0.5); t.type(f"{BASE}?t=2"); t.key("enter")
    check("second tab", wait(lambda: active()[2] == "t=2"), active())
    go(f"{BASE}?t=2b"); wait(lambda: active()[2] == "t=2b")
    go(f"{BASE}?t=2c"); wait(lambda: active()[2] == "t=2c")
    t.key("alt+left"); wait(lambda: active()[2] == "t=2b")
    t.key("ctrl+t"); time.sleep(0.5); t.type(f"{BASE}?t=3"); t.key("enter")
    check("three tabs", wait(lambda: len(tabs()) == 3 and active()[2] == "t=3"), tabs())
    t.key("ctrl+b"); t.key("2")
    check("middle tab is on t=2b", wait(lambda: active()[2] == "t=2b"), active())
    before = tabs()

    # 1. Close it; Undo on the toast brings it back, in its place.
    t.key("ctrl+b"); t.key("shift+x")
    check("closed", wait(lambda: len(tabs()) == 2), tabs())
    check("toast says what closed, with Undo", t.wait_text("Undo", 5) and "Closed" in t.text(), t.text()[-500:])
    HITS.clear()
    col, row = toast_cell("Undo")
    t.click((col) * t.cell_w + 3, (row - 1) * t.cell_h + 8)
    check("Undo reopens it in its old place, focused", wait(lambda: tabs() == before and active()[1] == before[1][1]), (tabs(), before))
    check("...on the address it was on", wait(lambda: active()[2] == "t=2b", 20), active())
    time.sleep(1.5)
    check("...asking for that one only, none of its history", [h for h in HITS if h.startswith("t=")] == ["t=2b"], HITS)
    check("...and the toast is gone", wait(lambda: "Undo" not in t.text(), 3))
    t.key("alt+left")
    check("back goes to t=2", wait(lambda: active()[2] == "t=2"), active())
    t.key("alt+right"); wait(lambda: active()[2] == "t=2b")
    t.key("alt+right")
    check("forward goes to t=2c", wait(lambda: active()[2] == "t=2c"), active())
    t.key("alt+left"); wait(lambda: active()[2] == "t=2b")

    # 2. Close it with Ctrl+W; once the toast is gone, Ctrl+Shift+T reopens it.
    t.mouse(5, 5, action="move")  # (a toast under the pointer waits)
    t.key("ctrl+w")
    check("closed again", wait(lambda: len(tabs()) == 2), tabs())
    check("toast shows", t.wait_text("Undo", 5))
    check("...and goes by itself", t.wait_for(lambda: "Undo" not in t.text(), 10))
    t.key("ctrl+shift+t")
    check("Ctrl+Shift+T reopens it in its place", wait(lambda: tabs() == before, 20), (tabs(), before))
    # The ← menu lists what's behind it, though none of that is loaded.
    t.wait_text("⟳", 5); time.sleep(0.5)
    t.click_cell(t.line(2).index("←") + 1, 2, 2)
    check("...with its history in the ← menu", t.wait_text("127.0.0.1", 5) and "New Tab" in t.text(), t.text()[:900])
    t.key("escape"); time.sleep(0.3)
    t.key("alt+left"); check("...and behind Back", wait(lambda: active()[2] == "t=2"), active())
    t.key("alt+right"); check("...and Forward", wait(lambda: active()[2] == "t=2b"), active())

    # 3. A space: two tabs in a second space, closed with Ctrl+B D, back with Ctrl+B u.
    t.key("ctrl+b"); t.key("shift+n"); time.sleep(0.6); t.type(f"{BASE}?s=1"); t.key("enter")
    check("second space", wait(lambda: active()[2] == "s=1"), active())
    t.key("ctrl+t"); time.sleep(0.5); t.type(f"{BASE}?s=2"); t.key("enter")
    wait(lambda: active()[2] == "s=2")
    t.key("ctrl+b"); t.key("1")
    wait(lambda: active()[2] == "s=1")
    space_before = tabs()
    name = active()[0]
    check("two tabs in it", [x for x in space_before if x[0] == name] == [(name, 1, "s=1"), (name, 2, "s=2")], space_before)
    t.key("ctrl+b"); t.key("shift+d")
    check("the space closed", wait(lambda: all(x[0] != name for x in tabs())), tabs())
    check("toast names the space", t.wait_text("Closed space", 5), t.text()[-500:])
    t.key("ctrl+b"); t.key("u")
    check("Ctrl+B u reopens the space with its tabs, in order", wait(lambda: tabs() == space_before, 20), (tabs(), space_before))
    check("...on the tab that was shown", wait(lambda: active() == (name, 1, "s=1")), active())

    # 4. Nothing left: says so.
    t.key("ctrl+shift+t")
    check("nothing to reopen says so", t.wait_text("Nothing closed to reopen", 5), t.text()[-400:])

    def new_tab(url):
        t.key("ctrl+t"); time.sleep(0.6); t.type(url); t.key("enter")
        return wait(lambda: active()[2] == url.split("?", 1)[-1])

    # 5. Closed again while it's coming back, and reopened: it still has its address and history.
    new_tab(f"{BASE}?f=1"); go(f"{BASE}?f=2"); wait(lambda: active()[2] == "f=2")
    go(f"{BASE}?f=cur"); wait(lambda: active()[2] == "f=cur")
    for _ in range(2):
        n = len(tabs())
        t.key("ctrl+w"); wait(lambda: len(tabs()) == n - 1)
        t.key("ctrl+shift+t"); wait(lambda: len(tabs()) == n)
    check("closed again as it comes back, reopened: on its address", wait(lambda: active()[2] == "f=cur"), active())
    t.key("alt+left"); wait(lambda: active()[2] == "f=2"); t.key("alt+left")
    check("...with its history", wait(lambda: active()[2] == "f=1"), active())

    # (Two quick presses count as two.)
    t.write("\x1b[1;3C\x1b[1;3C"); check("two quick Forwards go two on", wait(lambda: active()[2] == "f=cur"), active())
    t.write("\x1b[1;3D\x1b[1;3D"); check("...and two quick Backs back", wait(lambda: active()[2] == "f=1"), active())

    # 5b. Following a link from there drops what was ahead, as in any browser; Back still works.
    ctl("eval", "location.href = '?person'; 1")
    check("a link followed", wait(lambda: active()[2] == "person"), active())
    t.key("alt+right"); time.sleep(1)
    check("...leaves nothing ahead", active()[2] == "person", active())
    t.key("alt+left"); check("...and Back goes to where it was", wait(lambda: active()[2] == "f=1"), active())
    t.key("alt+right"); check("...and Forward to the link again", wait(lambda: active()[2] == "person"), active())

    # 6. A page in its history that sends itself on: the closed address isn't lost to it.
    new_tab(f"{BASE}?login"); wait(lambda: active()[2] == "inbox"); go(f"{BASE}?doc"); wait(lambda: active()[2] == "doc")
    t.key("ctrl+w"); wait(lambda: all(x[2] != "doc" for x in tabs()))
    t.key("ctrl+shift+t")
    check("behind it a page that redirects: it's on its address", wait(lambda: active()[2] == "doc"), active())
    time.sleep(1.5); check("...and stays", active()[2] == "doc", active())

    # 6b. An entry that differs by its #fragment only.
    new_tab(f"{BASE}?fr=1"); go(f"{BASE}?fr=1#one"); wait(lambda: active()[2] == "fr=1#one")
    t.key("ctrl+w"); wait(lambda: all("fr=1" not in x[2] for x in tabs()))
    t.key("ctrl+shift+t"); wait(lambda: active()[2] == "fr=1#one"); time.sleep(0.8)
    t.key("alt+left"); a = wait(lambda: active()[2] == "fr=1"); time.sleep(0.5)
    t.key("alt+right")
    check("back and forward between #fragments", a and wait(lambda: active()[2] == "fr=1#one"), (a, active()))

    # 6c. An entry that no longer loads (204 No Content): the page stays, and its history too.
    new_tab(f"{BASE}?nocontent=1"); go(f"{BASE}?n=cur"); wait(lambda: active()[2] == "n=cur")
    t.key("ctrl+w"); wait(lambda: all(x[2] != "n=cur" for x in tabs()))
    t.key("ctrl+shift+t"); wait(lambda: active()[2] == "n=cur"); time.sleep(0.8)
    NOCONTENT = True
    t.key("alt+left"); time.sleep(1.5)
    check("an entry that doesn't load: the page stays", active()[2] == "n=cur", active())
    NOCONTENT = False
    t.key("alt+left"); check("...and it's still there to go to", wait(lambda: active()[2] == "nocontent=1"), active())

    # 6c-. Across sites and kinds of address: asked for as from the address bar, and in the right order.
    local = os.path.join(tmp, "local.html"); open(local, "w").write("<title>local</title>local")
    new_tab(BASE.replace("127.0.0.1", "localhost") + "?x=A"); go(f"file://{local}?x=file"); wait(lambda: active()[2] == "x=file")
    go(f"{BASE}?x=B"); wait(lambda: active()[2] == "x=B")
    t.key("ctrl+w"); wait(lambda: all(x[2] != "x=B" for x in tabs()))
    t.key("ctrl+shift+t"); wait(lambda: active()[2] == "x=B"); SENT.clear()
    went = []
    for key, want in (("left", "x=file"), ("left", "x=A"), ("right", "x=file"), ("right", "x=B"), ("left", "x=file"), ("right", "x=B")):
        t.key("alt+" + key); went.append(wait(lambda: active()[2] == want, 8))
    check("back and forward across http: and file:", all(went), (went, active()))
    check("a page gone back to isn't told where from", SENT == [("none", None)], SENT)

    # 6c+. Closed while a new address is loading: the page it was on is behind that one.
    new_tab(f"{BASE}?l=1"); go(f"{BASE}?l=2"); wait(lambda: active()[2] == "l=2")
    n = len(tabs()); go(f"{BASE}?slow=l"); time.sleep(1); t.key("ctrl+w"); wait(lambda: len(tabs()) == n - 1)
    t.key("ctrl+shift+t"); a = wait(lambda: active()[2] == "slow=l", 20); t.key("alt+left")
    check("closed while a new address loads: the page before it is behind it", a and wait(lambda: active()[2] == "l=2"), (a, active()))
    # Back to the blank page it starts with, and a new address from there: nothing is ahead of that.
    for want in ("l=1", None):
        t.key("alt+left"); wait(lambda: active()[2] == want) if want else wait(lambda: "about:blank" in active()[2])
    time.sleep(0.5); go(f"{BASE}?l=new"); wait(lambda: active()[2] == "l=new"); t.key("alt+right"); time.sleep(1)
    check("a new address from the start: nothing ahead of it", active()[2] == "l=new", active())

    # 6c'. "Leave this page?" answered with Stay: that close is off the books.
    new_tab(f"{BASE}?stay=1")
    ctl("eval", "onbeforeunload = (e) => e.preventDefault(); 1")
    t.mouse(600, 700, 0, "press"); t.mouse(600, 700, 0, "release"); time.sleep(0.3)
    t.key("ctrl+w"); asked = t.wait_text("Leave this page?", 5); t.key("escape"); time.sleep(0.5)
    ctl("eval", "onbeforeunload = null; 1")
    n = len(tabs()); t.mouse(5, 5, action="move"); t.wait_for(lambda: "Undo" not in t.text(), 12)
    t.key("ctrl+w"); wait(lambda: len(tabs()) == n - 1); time.sleep(0.5)
    check("stayed, then closed: one thing to undo", asked and t.text().count("Undo") == 1, (asked, t.notes()))
    t.key("ctrl+shift+t"); wait(lambda: active()[2] == "stay=1"); t.key("ctrl+w"); wait(lambda: len(tabs()) == n - 1)

    # 6c''. A space whose close is confirmed while an agent adds a tab to it: what closed can still be undone.
    t.key("ctrl+b"); t.key("shift+n"); time.sleep(0.6); t.type(f"{BASE}?w=1"); t.key("enter"); wait(lambda: active()[2] == "w=1")
    new_tab(f"{BASE}?w=2")
    ctl("eval", "onbeforeunload = (e) => e.preventDefault(); 1")
    t.mouse(600, 600, 0, "press"); t.mouse(600, 600, 0, "release"); time.sleep(0.3)
    wspace = active()[0]
    t.key("ctrl+b"); t.key("shift+d"); asked = t.wait_text("anyway?", 6)
    ctl("open", f"{BASE}?w=agent", "--new-tab", "--background"); t.key("enter")
    left = wait(lambda: [x[2] for x in tabs() if x[0] == wspace] == ["w=agent"])
    check("a space closed as a tab arrives in it", asked and left and t.wait_text("Closed space", 4), (asked, tabs(), t.notes()))
    t.key("ctrl+shift+t")
    check("...its tabs come back beside that one", wait(lambda: sorted(x[2] for x in tabs() if x[0] == wspace) == ["w=1", "w=2", "w=agent"], 20), tabs())
    t.key("ctrl+b"); t.key("shift+d"); wait(lambda: all(x[0] != wspace for x in tabs()), 6)

    # 6d. Undo on an older toast, then the newer: both back in their order.
    for r in ("o=a", "o=b", "o=c"):
        new_tab(f"{BASE}?{r}")
    t.mouse(5, 5, action="move"); t.wait_for(lambda: "Undo" not in t.text(), 12)  # (those above)
    order = tabs()
    num = {x[2]: x[1] for x in order}
    t.key("ctrl+b"); t.key(str(num["o=a"])); wait(lambda: active()[2] == "o=a")
    t.key("ctrl+w"); wait(lambda: all(x[2] != "o=a" for x in tabs()))
    t.key("ctrl+b"); t.key(str(num["o=b"] - 1)); wait(lambda: active()[2] == "o=b")
    t.mouse(5, 5, action="move")
    t.key("ctrl+w"); wait(lambda: all(x[2] != "o=b" for x in tabs()))
    t.wait_for(lambda: t.text().count("Undo") == 2, 3)
    col, row = toast_cell("Undo")  # the older toast is the upper one
    t.click(col * t.cell_w + 3, (row - 1) * t.cell_h + 8)
    wait(lambda: any(x[2] == "o=a" for x in tabs()))
    t.key("ctrl+shift+t")
    check("older Undo, then the newer: both back in their order", wait(lambda: tabs() == order, 20), (tabs(), order))

    def click_older_undo(n):
        t.wait_for(lambda: t.text().count("Undo") == n, 3)
        col, row = toast_cell("Undo")  # the older toast is the upper one
        t.click(col * t.cell_w + 3, (row - 1) * t.cell_h + 8)

    # 6e. ...the other way round: close the right one, then the left; Undo the right one first.
    t.key("ctrl+b"); t.key(str(num["o=b"])); wait(lambda: active()[2] == "o=b")
    t.key("ctrl+w"); wait(lambda: all(x[2] != "o=b" for x in tabs()))
    t.key("ctrl+b"); t.key(str(num["o=a"])); wait(lambda: active()[2] == "o=a")
    t.mouse(5, 5, action="move")
    t.key("ctrl+w"); wait(lambda: all(x[2] != "o=a" for x in tabs()))
    click_older_undo(2)
    wait(lambda: any(x[2] == "o=b" for x in tabs()))
    t.key("ctrl+shift+t")
    check("closed right then left, older Undo first: both back in their order", wait(lambda: tabs() == order, 20), (tabs(), order))

    # 6f. A tab whose space was closed after it: its Undo brings the space back, then the space's
    # Undo brings the rest into it, in order.
    t.key("ctrl+b"); t.key("shift+n"); time.sleep(0.6); t.type(f"{BASE}?q=1"); t.key("enter")
    wait(lambda: active()[2] == "q=1")
    new_tab(f"{BASE}?q=2")
    spaceq = active()[0]
    before_q = tabs()
    t.mouse(5, 5, action="move")
    t.key("ctrl+w"); wait(lambda: all(x[2] != "q=2" for x in tabs()))
    t.key("ctrl+b"); t.key("shift+d"); wait(lambda: all(x[0] != spaceq for x in tabs()))
    click_older_undo(2)
    check("the tab's Undo brings its space back with it", wait(lambda: (spaceq, 1, "q=2") in tabs(), 20), tabs())
    t.key("ctrl+shift+t")
    check("...and the space's Undo the rest, in order", wait(lambda: tabs() == before_q, 20), (tabs(), before_q))

    # 6g. The same address twice in its history: it goes back to the right one.
    new_tab(f"{BASE}?h=A"); go(f"{BASE}?h=B"); wait(lambda: active()[2] == "h=B")
    go(f"{BASE}?h=A"); wait(lambda: active()[2] == "h=A"); time.sleep(0.5)
    go(f"{BASE}?h=C"); wait(lambda: active()[2] == "h=C")
    for want in ("h=A", "h=B", "h=A"):
        t.key("alt+left"); wait(lambda: active()[2] == want); time.sleep(0.3)
    t.key("ctrl+w"); wait(lambda: all(not x[2].startswith("h=") for x in tabs()))
    t.key("ctrl+shift+t")
    wait(lambda: active()[2] == "h=A"); time.sleep(1)
    t.key("alt+right")
    check("an address twice in its history: forward goes to the entry after the right one", wait(lambda: active()[2] == "h=B", 10), active())

    # 7. A tab closed from a space that was then closed and reopened goes back into that space.
    t.key("ctrl+b"); t.key("shift+n"); time.sleep(0.6); t.type(f"{BASE}?y=1"); t.key("enter")
    wait(lambda: active()[2] == "y=1")
    new_tab(f"{BASE}?y=2")
    space2 = active()[0]
    t.key("ctrl+w"); wait(lambda: all(x[2] != "y=2" for x in tabs()))
    t.key("ctrl+b"); t.key("shift+d"); wait(lambda: all(x[0] != space2 for x in tabs()))
    t.key("ctrl+b"); t.key("u"); wait(lambda: (space2, 1, "y=1") in tabs())
    t.key("ctrl+b"); t.key("w"); time.sleep(0.3); t.key("1"); wait(lambda: active()[0] != space2)
    t.key("ctrl+shift+t")
    check("...the tab goes back into its reopened space, in its place", wait(lambda: (space2, 2, "y=2") in tabs()), tabs())

    # 8. Ctrl+Shift+T works with the address bar open (closing the last tab opens a blank one, editing its address).
    for _ in range(5):
        names = {x[0] for x in tabs()}
        if len(names) == 1: break
        t.key("ctrl+b"); t.key("shift+d"); wait(lambda: len({x[0] for x in tabs()}) < len(names))
    last = tabs()
    t.key("ctrl+b"); t.key("shift+d")
    check("closing the only space leaves a blank tab", wait(lambda: len(tabs()) == 1), tabs())
    t.key("ctrl+shift+t")
    check("Ctrl+Shift+T from the blank tab's address bar reopens the space", wait(lambda: len(tabs()) == len(last) + 1, 30), (tabs(), last))

    # 9. A split tab: its pane sizes, focus and zoom come back.
    new_tab(f"{BASE}?z=a")
    t.key("ctrl+b"); t.key("v"); time.sleep(0.6); t.type(f"{BASE}?z=b"); t.key("enter"); wait(lambda: active()[2] == "z=b")
    t.key("ctrl+b"); t.key("r")
    for _ in range(4): t.key("l"); time.sleep(0.1)
    t.key("escape"); time.sleep(0.8)
    width = lambda: ctl("eval", "innerWidth").get("value")
    w1 = width()
    t.key("ctrl+b"); t.key("z"); time.sleep(0.5)
    t.key("ctrl+b"); t.key("shift+x"); wait(lambda: all(x[2] != "z=b" for x in tabs()))
    t.key("ctrl+shift+t")
    zoomed = lambda: sorted((x["url"].split("?")[-1], x["visible"]) for x in ctl("tabs") if "z=" in x["url"])
    check("split: both panes back, zoomed on the focused one", wait(lambda: zoomed() == [("z=a", False), ("z=b", True)], 20), zoomed())
    t.key("ctrl+b"); t.key("z"); time.sleep(0.8)
    check("...with the pane sizes it had", wait(lambda: active()[2] == "z=b" and abs(width() - w1) <= 12, 5), (w1, width()))

    # 10. Several reopened at once (keys in one burst) each go back to their own place.
    for r in ("r=1", "r=2", "r=3"):
        new_tab(f"{BASE}?{r}")
    order = tabs()
    for r in ("r=3", "r=2", "r=1"):
        t.key("ctrl+w"); wait(lambda: all(x[2] != r for x in tabs()))
    t.write("\x1b[116;6u\x1b[116;6u\x1b[116;6u")
    check("three at once come back in their order", wait(lambda: tabs() == order, 30), (tabs(), order))

    # 11. Tabs put in another order by dragging: a closed one goes back to where it was then.
    t.key("ctrl+b"); t.key("shift+n"); time.sleep(0.6); t.type(f"{BASE}?m=1"); t.key("enter"); wait(lambda: active()[2] == "m=1")
    for r in ("m=2", "m=3"):
        new_tab(f"{BASE}?{r}")
    mspace = active()[0]
    mine = lambda: [x[2] for x in tabs() if x[0] == mspace]
    def tab_x(i):
        """Pixel x in the middle of the i-th tab on the tab bar."""
        l = t.line(1); at = 22
        for _ in range(i - 1): at = l.index("│", at) + 1
        return (at + l.index("│", at)) * t.cell_w // 2
    x3, x1 = tab_x(3), tab_x(1)
    t.mouse(x3, 8, 0, "press")
    for x in range(x3, x1 - 60, -10): t.mouse(x, 8, 0, "drag"); time.sleep(0.02)
    t.mouse(x1 - 60, 8, 0, "release")
    check("dragged the last tab to the front", wait(lambda: mine() == ["m=3", "m=1", "m=2"], 5), mine())
    t.key("ctrl+b"); t.key("2"); wait(lambda: active()[2] == "m=1")
    t.key("ctrl+w"); wait(lambda: mine() == ["m=3", "m=2"])
    t.key("ctrl+shift+t")
    check("...a tab closed then goes back between the same two", wait(lambda: mine() == ["m=3", "m=1", "m=2"], 15), mine())

    # 11b. A tab opened after another closed has a place of its own beside it.
    t.key("ctrl+b"); t.key("3"); wait(lambda: active()[2] == "m=2")
    t.key("ctrl+w"); wait(lambda: mine() == ["m=3", "m=1"])
    t.key("ctrl+b"); t.key("2"); wait(lambda: active()[2] == "m=1"); new_tab(f"{BASE}?m=n")
    t.key("ctrl+shift+t"); a = wait(lambda: mine() == ["m=3", "m=1", "m=2", "m=n"], 15)
    t.key("ctrl+b"); t.key("4"); wait(lambda: active()[2] == "m=n"); t.key("ctrl+w"); wait(lambda: "m=n" not in mine())
    t.key("ctrl+shift+t"); b = wait(lambda: mine() == ["m=3", "m=1", "m=2", "m=n"], 15)
    check("a new tab and a closed one keep apart", a and b, (a, b, mine()))
    t.key("ctrl+w"); wait(lambda: mine() == ["m=3", "m=1", "m=2"]); t.key("ctrl+b"); t.key("2"); wait(lambda: active()[2] == "m=1")

    # 12. "Close other tabs": one Undo brings them all back, in order.
    t.wait_for(lambda: "Undo" not in t.text(), 10); time.sleep(1)
    t.click(tab_x(2), 8, button=2)
    t.wait_text("Close other tabs", 5)
    col, row = toast_cell("Close other tabs")
    t.click_cell(col + 3, row)
    check("the others close, as one thing to undo", wait(lambda: mine() == ["m=1"]) and t.wait_text("Closed 2 tabs", 5) and t.text().count("Undo") == 1, (mine(), t.notes()))
    col, row = toast_cell("Undo")
    t.click(col * t.cell_w + 3, (row - 1) * t.cell_h + 8)
    check("...and all come back in their places", wait(lambda: mine() == ["m=3", "m=1", "m=2"], 20) and active()[2] == "m=1", (mine(), active()))

    # 13. A blank tab isn't worth keeping; the palette has the command too.
    t.mouse(5, 5, action="move")  # (a toast under the pointer waits)
    t.key("ctrl+w"); wait(lambda: mine() == ["m=3", "m=2"])
    t.wait_for(lambda: "Undo" not in t.text(), 10)
    t.key("ctrl+t"); wait(lambda: len(mine()) == 3); t.key("escape"); time.sleep(0.3)
    t.key("ctrl+w"); wait(lambda: len(mine()) == 2); time.sleep(0.5)
    check("closing a blank tab offers nothing", "Undo" not in t.text(), t.notes())
    t.key("ctrl+l"); t.wait_text("Go to an address", 5); t.type("reopen"); time.sleep(0.5); t.key("down"); t.key("enter")
    check("the palette's 'Reopen closed tab or space' brings back the one before it", wait(lambda: mine() == ["m=3", "m=1", "m=2"], 15), (mine(), t.text()[:900]))
finally:
    t.close()
    srv.shutdown()
    shutil.rmtree(tmp, ignore_errors=True)

print(f"\n{len(failures)} failure(s)" if failures else "\nall passed")
sys.exit(1 if failures else 0)
