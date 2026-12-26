#!/usr/bin/env python3
"""Reader mode end to end: real termium + real headless browser in a PTY.

Blog, docs and news-like fixture articles are shown as text; scrolling,
links (click, Tab/Enter), select mode, toggling back and `termium ctl
reader` are checked, and a page that isn't an article offers no reader.
Then, in a light terminal: find, the scrollbar, menus, the command
palette, split panes, chromeless mode, re-attaching and a hostile page.

Usage: python3 tests/reader.py [outdir]
"""
import json, os, re, shutil, socket, subprocess, sys, tempfile, time
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "scripts"))
from drive import Term

OUT = sys.argv[1] if len(sys.argv) > 1 else tempfile.mkdtemp(prefix="termium-reader-")
os.makedirs(OUT, exist_ok=True)
profile = tempfile.mkdtemp(prefix="termium-reader-profile-")
SESSION = "pr27-reader"

with socket.socket() as sock:
    sock.bind(("127.0.0.1", 0)); PORT = sock.getsockname()[1]
PY = shutil.which("python3") or sys.executable
# The fixtures, served from a separate process; ?delay=SEC answers late (a slow page).
SERVER = r"""
import http.server, sys, time, urllib.parse
class H(http.server.SimpleHTTPRequestHandler):
    def do_GET(self):
        d = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query).get("delay")
        if d: time.sleep(float(d[0]))
        super().do_GET()
    def log_message(self, *a): pass
http.server.ThreadingHTTPServer(("127.0.0.1", int(sys.argv[1])),
    lambda *a, **k: H(*a, directory=sys.argv[2], **k)).serve_forever()
"""
srv = subprocess.Popen([PY, "-c", SERVER, str(PORT), os.path.join(ROOT, "tests", "fixtures")],
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
time.sleep(0.5)
BASE = f"http://127.0.0.1:{PORT}"

failures = []
def check(name, cond, detail=""):
    print(("PASS " if cond else "FAIL ") + name + (f"  [{detail}]" if detail and not cond else ""), flush=True)
    if not cond: failures.append(name)

MAIN = ["bun", os.path.join(ROOT, "src/main.ts")]
t = Term(MAIN + ["-s", SESSION, "--profile", profile, f"{BASE}/article-blog.html"], cols=140, rows=40, cwd=ROOT)

def ctl(*args):
    env = dict(os.environ, XDG_RUNTIME_DIR=t.runtime_dir, TERMIUM_NO_UPDATE_CHECK="1")
    r = subprocess.run(MAIN + ["ctl", "-s", SESSION, "--json", *args], capture_output=True, text=True, env=env, timeout=60)
    return json.loads(r.stdout) if r.returncode == 0 and r.stdout.strip() else {"error": r.stderr.strip(), "code": r.returncode}

def url():
    tabs = ctl("tabs")
    return next((x["url"] for x in tabs if x.get("active")), "") if isinstance(tabs, list) else ""

def pane():
    return "\n".join(t.line(r) for r in range(3, t.rows + 1))

def leader(key):
    t.key("ctrl+b"); time.sleep(0.1); t.key(key); time.sleep(0.1)

def images_since(mark):
    with t.lock:
        return [i for i in t.placements if i not in mark]

try:
    check("blog loads", t.wait_text("Why I read the web", 25))
    check("an article offers reader mode in the address bar", t.wait_for(lambda: "¶ Reader" in t.line(2), 15), t.line(2))
    t.wait_idle(0.8, 10)
    t.shot(f"{OUT}/01-blog-page.png")

    # Toggle on with the key: the article as text.
    mark = set(t.placements)
    leader("shift+r")
    check("reader shows the article text", t.wait_text("The problem with pages", 15), pane()[:300])
    text = pane()
    check("title, byline and body", "Why I read the web in a terminal" in text and "Ada Byron" in text and "The terminal has outlived" in text)
    check("site navigation is left out", "Privacy" not in text and "RSS" not in text, text[:400])
    check("list bullets and quote gutter", "• Short lines are easier to read." in text and "│ The best interface" in text, text)
    check("nested list indented", "  ◦ A nested point" in text, text)
    check("address bar shows the way back", "¶ Page" in t.line(2), t.line(2))
    check("status line lists the keys", "^B R: page" in t.line(t.rows), t.line(t.rows))
    lines = [t.line(r)[22:t.cols - 1] for r in range(3, t.rows)]  # (between the sidebar and the scrollbar)
    longest = max(len(l.rstrip()) - (len(l) - len(l.lstrip())) for l in lines if l.strip())
    check("a readable column (≤ 80 cells)", longest <= 80, longest)
    t.shot(f"{OUT}/02-blog-reader.png")

    # Scrolling: keys and wheel.
    first = t.line(3)
    t.key("j"); time.sleep(0.2)
    check("j scrolls a line", t.wait_for(lambda: t.line(3) != first, 3))
    t.key("space"); time.sleep(0.2)
    check("space pages down", "Closing thoughts" in pane() or "Numbered steps" in pane(), pane()[:200])
    before = pane()
    t.scroll(600, 400, down=True, n=3); time.sleep(0.3)
    check("wheel scrolls", pane() != before)
    t.key("g"); time.sleep(0.2)
    check("g goes back to the top", "Why I read the web in a terminal" in t.line(3), t.line(3))
    t.key("shift+g"); time.sleep(0.2)
    check("G goes to the end", "Read the news next" in pane() and "100%" in t.line(t.rows), t.line(t.rows))

    # Select mode: the terminal selects (mouse reporting off), any key returns.
    mark_raw = len(t.raw)
    t.key("s"); time.sleep(0.3)
    check("s turns mouse reporting off for the terminal to select", b"\x1b[?1003l" in bytes(t.raw[mark_raw:]))
    check("select mode is shown", "SELECT" in t.line(t.rows), t.line(t.rows))
    mark_raw = len(t.raw)
    t.key("escape"); time.sleep(0.3)
    check("Esc turns it back on", b"\x1b[?1003h" in bytes(t.raw[mark_raw:]) and "SELECT" not in t.line(t.rows))

    # Copy as Markdown.
    mark_raw = len(t.raw)
    t.key("y"); time.sleep(0.4)
    check("y copies the article (OSC 52)", b"\x1b]52;c;" in bytes(t.raw[mark_raw:]))

    # Links: Tab focuses, Enter follows (reader mode stays on for the next page).
    t.key("g"); time.sleep(0.2)
    t.key("tab"); time.sleep(0.2)
    t.key("enter")
    check("Enter on a link follows it, still in reader mode", t.wait_text("Configuring the widget server", 20), pane()[:300])
    check("...to the docs page", t.wait_for(lambda: "article-docs.html" in url(), 10), url())
    text = pane()
    check("code blocks keep their lines", "▏ port = 8080" in text and "▏ [server]" in text, text)
    check("code language label", "▏ toml" in text, text)
    check("docs sidebar is left out", "Deploy" not in text, text[:500])
    t.shot(f"{OUT}/03-docs-reader.png")

    # Clicking a link: find the row with it.
    t.key("shift+g"); time.sleep(0.3)
    check("table columns line up", any("port         │ 3000    │ Where it listens" in t.line(r) for r in range(3, t.rows)), pane())
    row = next((r for r in range(3, t.rows) if "the blog post" in t.line(r)), None)
    check("the docs page links to the blog", row is not None, pane())
    if row is not None:
        c = t.line(row).index("the blog post")
        t.click_cell(c + 3, row)
        check("clicking a link follows it", t.wait_for(lambda: "article-blog.html" in url(), 10), url())
        check("...and reads the next article", t.wait_text("The problem with pages", 15), pane()[:300])

    # Toggle back: the picture returns.
    mark = set(t.placements)
    t.key("escape")
    check("Esc shows the page again", t.wait_for(lambda: len(images_since(mark)) > 0, 10))
    check("address bar offers reader again", t.wait_for(lambda: "¶ Reader" in t.line(2), 5), t.line(2))
    check("reader text is gone", t.wait_for(lambda: "^B R: page" not in t.line(t.rows), 5))

    # ctl reader, on a news page with clutter.
    r = ctl("open", f"{BASE}/article-news.html")
    t.wait_idle(0.8, 10)
    check("news page offers reader", t.wait_for(lambda: "¶ Reader" in t.line(2), 15), t.line(2))
    t.shot(f"{OUT}/04-news-page.png")
    r = ctl("reader", "on")
    check("ctl reader on", r.get("on") is True and r.get("readable") is True, r)
    check("news article shown", t.wait_text("A tram depot that stood empty", 10), pane()[:300])
    text = pane()
    check("ads, trending, comments and cookie banner left out",
          not any(x in text for x in ("ADVERTISEMENT", "Trending", "first!", "We use cookies")), text)
    check("image alt text shown", "[image: The depot's new reading room]" in text, text)
    t.shot(f"{OUT}/05-news-reader.png")
    # Clicking the address-bar button turns it off.
    c = t.line(2).index("¶ Page")
    mark = set(t.placements)
    t.click_cell(c + 3, 2)
    check("the address-bar button shows the page again", t.wait_for(lambda: len(images_since(mark)) > 0 and "¶ Reader" in t.line(2), 10), t.line(2))
    r = ctl("reader")
    check("ctl reader toggles on", r.get("on") is True, r)
    r = ctl("reader", "off")
    check("ctl reader off", r.get("on") is False, r)

    # Not an article: no button, and asking anyway says so.
    ctl("open", f"{BASE}/not-article.html")
    t.wait_idle(0.8, 10)
    time.sleep(1.5)
    check("a sign-in form offers no reader", "¶ Reader" not in t.line(2), t.line(2))
    t.shot(f"{OUT}/06-not-article.png")
    mark_raw = len(t.raw)
    r = ctl("reader", "on")
    check("ctl reader on a non-article stays off", r.get("on") is False and r.get("readable") is False, r)
    check("and says why", t.wait_text("no article found in tab", 5), t.line(2))
    check("the page itself is shown again", "¶" not in t.line(2) and "^B R: page" not in t.line(t.rows), t.line(t.rows))

    # A #fragment link scrolls the reader to its target.
    ctl("open", f"{BASE}/article-blog.html")
    r = ctl("reader", "on")
    check("reader on the blog again", r.get("on") is True and t.wait_text("The problem with pages", 10), r)
    row = next((r for r in range(3, t.rows) if "Skip to the closing thoughts" in t.line(r)), None)
    check("the skip link is on screen", row is not None, pane())
    if row is not None:
        t.click_cell(t.line(row).index("Skip to the closing") + 3, row)
        # (Near the end, it can only come as far up as the end of the article allows.)
        check("a #fragment link scrolls to its target", t.wait_for(lambda: "Closing thoughts" in pane() and "100%" in t.line(t.rows), 5), pane())
        check("...and the address has the fragment", url().endswith("#closing"), url())

    # A list item's id is a target too.
    t.key("g"); time.sleep(0.3)
    row = next((r for r in range(3, t.rows) if "the last step" in t.line(r)), None)
    if row is not None:
        t.click_cell(t.line(row).index("the last step") + 3, row)
        check("a #fragment to a list item scrolls to it", t.wait_for(lambda: "3. Read." in t.line(3), 5), t.line(3))
    else:
        check("the last-step link is on screen", False, pane())

    # The reading position is kept inside a paragraph (not just the paragraph).
    t.key("g"); time.sleep(0.2)
    for _ in range(20):
        t.key("j"); time.sleep(0.08)
        top = t.line(3)[22:].strip()  # (past the sidebar)
        if top and top[0].islower():
            break
    time.sleep(0.3)
    top = t.line(3)
    check("scrolled to the middle of a paragraph", top[22:].strip()[:1].islower(), top)
    mark = set(t.placements)
    t.key("escape")
    t.wait_for(lambda: len(images_since(mark)) > 0, 10)
    leader("shift+r")
    check("toggling back returns to the same line", t.wait_for(lambda: t.line(3) == top, 10), (t.line(3), top))

    # A row hidden under the status line can't be clicked.
    t.key("g"); time.sleep(0.3)
    row = next((r for r in range(3, t.rows) if "an outside page" in t.line(r)), None)
    if row is not None:
        col = t.line(row).index("an outside page") + 3
        t.resize(140, row); time.sleep(1.0)
        check("after a resize the link sits under the status line", "^B R: page" in t.line(row) and "an outside page" not in t.line(row), t.line(row))
        before_url = url()
        t.click_cell(col, row); time.sleep(1.5)
        check("clicking the status line follows no hidden link", url() == before_url, url())
        t.resize(140, 40); time.sleep(1.0)
    else:
        check("the outside link is on screen", False, pane())

    # Any key ends select mode (a scroll key too: it then scrolls).
    t.key("g"); time.sleep(0.2)
    t.key("s"); time.sleep(0.3)
    raw_s = len(t.raw)
    t.key("down"); time.sleep(0.3)
    check("a scroll key ends select mode", b"\x1b[?1003h" in bytes(t.raw[raw_s:]) and "SELECT" not in t.line(t.rows), t.line(t.rows))

    # Back to an address with a #fragment returns to where you were, not to the fragment.
    t.key("g"); time.sleep(0.2)
    row = next((r for r in range(3, t.rows) if "the last step" in t.line(r)), None)
    if row is not None:
        t.click_cell(t.line(row).index("the last step") + 3, row)
        t.wait_for(lambda: "3. Read." in t.line(3), 5)
        t.key("j"); t.key("j"); t.key("j"); time.sleep(0.4)
        mid = t.line(3)
        ctl("open", f"{BASE}/article-docs.html")
        t.wait_text("Configuring the widget server", 15)
        ctl("eval", "history.back()")
        check("Back returns to the reading position, not the #fragment", t.wait_for(lambda: t.line(3) == mid, 15), (t.line(3), mid))
    else:
        check("the last-step link is on screen (for Back)", False, pane())

    # Select mode in a pane that closes: mouse reporting comes back.
    leader("v"); time.sleep(1.5)
    t.key("escape"); time.sleep(0.3)
    leader("h"); time.sleep(0.3)
    t.key("s"); time.sleep(0.3)
    raw_off = len(t.raw)
    check("select mode in the left pane", "SELECT" in t.text(), t.line(t.rows))
    tabs = ctl("tabs")
    left = next((x["id"] for x in tabs if "article-blog" in x["url"]), None) if isinstance(tabs, list) else None
    ctl("close", str(left), "--force")
    check("closing it turns mouse reporting back on", t.wait_for(lambda: b"\x1b[?1003h" in bytes(t.raw[raw_off:]), 5))

    # An article filled in after the page loaded is still offered.
    ctl("open", f"{BASE}/article-late.html")
    check("a late article gets the reader button", t.wait_for(lambda: "¶ Reader" in t.line(2), 15), t.line(2))

    # Reader mode asked for while a slow page is still on its way reads that page.
    ctl("eval", f"location.href = '{BASE}/article-news.html?delay=3'")
    time.sleep(0.3)
    r = ctl("reader", "on")
    check("ctl reader on during a slow navigation reads the new page", r.get("on") is True, r)
    check("...its article", t.wait_text("A tram depot that stood empty", 10), pane()[:300])

    # Following a link (here: ctl open) to an address with a #fragment opens there.
    ctl("open", f"{BASE}/article-docs.html#from-code")
    # (The docs article is short: the section comes as far up as the end allows.)
    ok = t.wait_for(lambda: "From code" in pane() and "Configuring the widget" not in pane() and "100%" in t.line(t.rows), 15)
    check("a new page's #fragment opens the reader there", ok, pane()[:600])

    # Resizing back and forth keeps the same line on top.
    t.key("j"); t.key("j"); time.sleep(0.3)
    top = t.line(3)[22:].strip()
    for _ in range(3):
        t.resize(88, 40); time.sleep(0.6)
        t.resize(140, 40); time.sleep(0.6)
    check("resizing back and forth doesn't move the text", t.line(3)[22:].strip() == top, (t.line(3), top))

    # In reader mode, a page whose article comes late is read once it's there.
    ctl("open", f"{BASE}/article-late.html")
    check("a late article is read (reader mode stays on)", t.wait_text("An article that arrives late", 15) and "^B R: page" in t.line(t.rows), pane()[:300])

    # While a late article is still coming, ctl reader keeps to a short --timeout (exit 4, left off).
    ctl("reader", "off")
    ctl("open", f"{BASE}/article-late.html?n=1")
    t0 = time.time()
    r = ctl("--timeout", "0.25", "reader", "on")
    took = time.time() - t0
    check("ctl --timeout 0.25 during a late read exits 4 in time", r.get("code") == 4 and took < 1.5, (r, round(took, 2)))
    time.sleep(2.5)
    check("...and reader mode stays off", "^B R: page" not in t.line(t.rows), t.line(t.rows))

    # A timed-out ctl reader never turns off reader mode the person turned on again meanwhile.
    ctl("reader", "off")
    ctl("open", f"{BASE}/article-late.html?n=2")
    env = dict(os.environ, XDG_RUNTIME_DIR=t.runtime_dir, TERMIUM_NO_UPDATE_CHECK="1")
    t0 = time.time()
    slow = subprocess.Popen(MAIN + ["ctl", "-s", SESSION, "--json", "--timeout", "0.6", "reader", "on"], env=env,
                            stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    time.sleep(0.3)
    t.key("escape"); time.sleep(0.15)
    leader("shift+r")
    slow.wait(10)
    took = time.time() - t0
    # (Exit 0 if it saw the person's Esc end its request, 4 if its time ran out first: either way, in time.)
    check("ctl --timeout 0.6 during a late read returns in time", slow.returncode in (0, 4) and took < 2.5, (slow.returncode, round(took, 2)))
    check("...and the reader turned on again meanwhile stays on and reads", t.wait_text("An article that arrives late", 10) and "^B R: page" in t.line(t.rows), t.line(t.rows))

    # ctl reader keeps to its --timeout while the page is still on its way.
    r = ctl("reader", "off")
    check("ctl reader off (before the slow page)", r.get("on") is False, r)
    # (Started from the page: `ctl open` itself returns only once the slow page answers.)
    ctl("eval", f"location.href = '{BASE}/article-news.html?delay=4&x=2'")
    time.sleep(0.3)
    t0 = time.time()
    r = ctl("--timeout", "0.5", "reader", "on")
    took = time.time() - t0
    check("ctl reader --timeout 0.5 gives up in time", r.get("code") == 4 and took < 3, (r, round(took, 2)))
    time.sleep(4.5)
    check("...and leaves reader mode off", "^B R: page" not in t.line(t.rows) and "¶ Page" not in t.line(2), t.line(2))
finally:
    t.close()
    shutil.rmtree(profile, ignore_errors=True)

# ---- With the rest of termium's interface, in a light terminal (Solarized Light).
LIGHT = {"fg": "657b83", "bg": "fdf6e3", "ansi": {1: "dc322f", 2: "859900", 3: "b58900", 4: "268bd2",
                                                  9: "cb4b16", 10: "586e75", 11: "657b83", 12: "839496"}}
profile = tempfile.mkdtemp(prefix="termium-reader-profile-")
t = Term(MAIN + ["-s", SESSION, "--profile", profile, f"{BASE}/article-blog.html"], cols=140, rows=40, cwd=ROOT, colors=LIGHT)
BAR = 140

def lum(hexc):
    c = [int(hexc[i:i + 2], 16) / 255 for i in (0, 2, 4)]
    r, g, b = (x / 12.92 if x <= 0.03928 else ((x + 0.055) / 1.055) ** 2.4 for x in c)
    return 0.2126 * r + 0.7152 * g + 0.0722 * b

def contrast(a, b):
    hi, lo = sorted((lum(a), lum(b)), reverse=True)
    return (hi + 0.05) / (lo + 0.05)

def cell(col, row):
    with t.lock:
        return t.screen.buffer[row - 1][col - 1]

def find_text(s, first=3):
    """(column, row) of a text in the panes, or None."""
    for r in range(first, t.rows + 1):
        c = t.line(r).find(s)
        if c >= 0: return c + 1, r
    return None

def bar():
    """The scrollbar's cells, top to bottom: their colours and marks."""
    return [(cell(BAR, r).data, cell(BAR, r).fg, cell(BAR, r).bg) for r in range(3, t.rows + 1)]

def marks():
    return [i for i, c in enumerate(bar()) if c[0] == "━"]

def highlighted():
    """Text drawn on a find colour in the article."""
    with t.lock:
        rows = [[t.screen.buffer[r][c] for c in range(22, BAR - 1)] for r in range(2, t.rows - 1)]
    return "".join(c.data for row in rows for c in row if c.bg != "default")

def value(js):
    r = ctl("eval", js)
    return r.get("value") if isinstance(r, dict) else r

def at_px(col, row):
    return (col - 1) * t.cell_w + t.cell_w // 2, (row - 1) * t.cell_h + t.cell_h // 2

try:
    check("light: the article is offered", t.wait_text("Why I read the web", 40) and t.wait_for(lambda: "¶ Reader" in t.line(2), 15), t.line(2))
    t.wait_idle(0.8, 10)

    # From the command palette.
    t.key("ctrl+l"); time.sleep(0.4)
    t.type(">reader"); time.sleep(0.4)
    check("the command palette lists reader mode with its key", "Reader mode" in t.text() and "Ctrl+B R" in t.text(), t.text())
    t.key("down"); t.key("enter")
    check("...and turns it on", t.wait_text("The problem with pages", 15) and "^B R: page" in t.line(t.rows), pane()[:400])
    time.sleep(0.4)
    t.shot(f"{OUT}/07-light-reader.png")
    for what, s in (("code", "code. Here is"), ("a link", "a link to")):
        at = find_text(s)
        ink = at and cell(*at).fg
        check(f"light: {what} reads on the terminal's background", bool(ink) and ink != "default" and contrast(ink, LIGHT["bg"]) >= 2.9, (at, ink))
    at = find_text("The terminal has outlived")
    check("the text is in the terminal's own colours", bool(at) and (cell(*at).fg, cell(*at).bg) == ("default", "default"), at)

    # The pane's scrollbar is the article's.
    top = bar()
    t.scroll(*at_px(60, 20), down=True, n=4)
    check("the scrollbar follows the article", t.wait_for(lambda: bar() != top, 5))
    t.key("g"); t.wait_for(lambda: bar() == top, 5)
    t.click_cell(BAR, t.rows - 1)
    check("a click below the thumb scrolls a page", t.wait_for(lambda: "Numbered steps" in pane() and "Why I read the web in a terminal" not in pane(), 5), pane()[:200])
    t.scroll(*at_px(BAR, 20), down=False, n=30)
    check("the wheel scrolls on it too", t.wait_for(lambda: bar() == top and "Why I read the web in a terminal" in t.line(3), 5), t.line(3))
    x, y = at_px(BAR, 4)
    t.mouse(x, y, 0, "press"); time.sleep(0.1)
    for r in range(6, t.rows + 1, 4):
        t.mouse(x, at_px(BAR, r)[1], 0, "drag"); time.sleep(0.05)
    t.mouse(x, at_px(BAR, t.rows)[1], 0, "drag"); time.sleep(0.1)
    t.mouse(x, at_px(BAR, t.rows)[1], 0, "release")
    check("dragging the thumb to the end shows the end", t.wait_for(lambda: "Read the news next" in pane() and "100%" in t.line(t.rows), 5), t.line(t.rows))
    check("the page underneath didn't scroll", value("scrollY") == 0)

    # Find looks in the article (a match can run over a line's end).
    t.key("g"); time.sleep(0.3)
    t.key("ctrl+f")
    check("Ctrl+F opens the find bar", t.wait_for(lambda: "Find:" in t.line(2), 5), t.line(2))
    t.type("the constraints are old friends")
    check("it counts the article's matches", t.wait_for(lambda: "1/6" in t.line(2), 5), t.line(2))
    check("...marks them on the scrollbar", t.wait_for(lambda: len(marks()) >= 5, 5), marks())
    check("...and highlights them, across a line's end", t.wait_for(lambda: "the constraints are oldfriends" in highlighted(), 5), highlighted())
    t.shot(f"{OUT}/08-find.png")
    for _ in range(5): t.key("enter")
    check("Enter goes on to the last match, in view", t.wait_for(lambda: "6/6" in t.line(2) and "Closing thoughts" in pane(), 5), (t.line(2), pane()[:300]))
    t.resize(110, 40); time.sleep(1.0); BAR = 110
    check("a resize keeps the matches and marks", "6/6" in t.line(2) and "the constraints are" in highlighted() and len(marks()) >= 5, (t.line(2), highlighted(), marks()))
    t.resize(140, 40); time.sleep(1.0); BAR = 140
    t.key("escape")
    check("closing find clears them", t.wait_for(lambda: not marks() and not highlighted(), 5), (marks(), highlighted()))
    check("...and stays in reader mode", "^B R: page" in t.line(t.rows))

    # Find stays open as the pane goes back to the page, and looks there.
    t.key("ctrl+f"); time.sleep(0.2); t.type("RSS")
    check("what only the page has isn't found in the article", t.wait_for(lambda: "No matches" in t.line(2), 5), t.line(2))
    leader("shift+r")
    check("...but is once the page shows", t.wait_for(lambda: "1/1" in t.line(2), 10), t.line(2))
    leader("shift+r")
    check("...and not in the article again", t.wait_for(lambda: "No matches" in t.line(2) and "^B R: page" in t.line(t.rows), 10), t.line(2))
    t.key("escape"); time.sleep(0.3)

    # Right-click: a menu for the article, with the link under the pointer.
    t.key("g"); time.sleep(0.3)
    col, row = find_text("the docs page")
    before = pane()
    t.click_cell(col + 2, row, 2)
    check("right-click on a link lists what to do with it", t.wait_text("Open link in new tab", 5) and all(
        x in t.text() for x in ("Copy link address", "Copy article", "Select text", "Show the page", "Copy page address")), t.text())
    t.shot(f"{OUT}/09-menu.png")
    ctl("eval", "location.hash = 'closing'")
    check("the menu stays on top as the article scrolls under it", t.wait_for(lambda: "Closing thoughts" in pane(), 5) and "Open link in new tab" in t.text(), pane())
    t.key("escape"); time.sleep(0.4)
    check("closing it leaves the article whole", "Open link" not in t.text() and "Closing thoughts" in pane(), pane())
    t.key("g"); time.sleep(0.3)
    check("...all of it", pane() == before, pane())
    t.click_cell(col + 2, row, 2); t.wait_text("Open link in new tab", 5)
    t.click_cell(*find_text("Open link in new tab"))
    check("Open link in new tab opens it", t.wait_for(lambda: "article-docs.html" in url(), 15), url())
    ctl("close", str(next(x["id"] for x in ctl("tabs") if x.get("active"))), "--force")
    check("the article is there again", t.wait_text("The problem with pages", 10), pane()[:300])

    # The ≡ menu.
    t.click_cell(t.line(2).rindex("≡") + 1, 2)
    check("the ≡ menu lists reader mode, and copying the article", t.wait_text("Reader mode", 5) and "Copy article" in t.text() and "Copy selection" not in t.text(), t.text())
    t.key("escape"); time.sleep(0.3)
    leader("question")
    check("the key help lists it", t.wait_text("reader mode: the article as text", 5), t.text())
    t.key("escape"); time.sleep(0.4)

    # Beside another pane: a picture there, the text here.
    leader("v"); t.wait_text("Enter", 10); time.sleep(0.5)
    t.type(f"{BASE}/article-docs.html"); t.key("enter")
    ok = t.wait_for(lambda: len(t.placements) == 1, 20)
    t.wait_idle(0.8, 10)
    left = "\n".join(t.line(r)[22:78] for r in range(4, 41))
    check("split: the article reflows beside a page's picture", ok and "Why I read the web in a terminal" in left and "^B R" in left, left)
    pic = next(iter(t.placements.values()), None)
    check("...the picture keeps to its own pane", bool(pic) and pic[1] > 78, pic)
    t.scroll(*at_px(50, 20), down=True, n=3)
    check("...the wheel scrolls the article, focused or not", t.wait_for(lambda: "Why I read the web in a terminal" not in "\n".join(t.line(r)[22:78] for r in range(4, 41)), 5))
    t.shot(f"{OUT}/10-split.png")
    # Pointing at a split arrow previews the divider over the article.
    r0 = 3
    c0 = t.line(r0).index("⊞") + 1
    t.mouse(*at_px(c0, r0), 0, "move"); time.sleep(0.4)
    c1 = t.line(r0).index("→", 22) + 1
    t.mouse(*at_px(c1, r0), 0, "move")
    check("...a split preview is drawn over the article", t.wait_for(lambda: "┊" in t.line(20)[22:78], 5), t.line(20))
    t.mouse(*at_px(50, 20), 0, "move")
    check("...and goes again", t.wait_for(lambda: "┊" not in t.text(), 5), t.line(20))
    leader("shift+r")
    check("...both panes can read", t.wait_text("Configuring the widget server", 15) and t.wait_for(lambda: not t.placements, 5), t.text())
    leader("x")
    check("...and closing one leaves the other", t.wait_for(lambda: "Configuring the widget" not in t.text() and "^B R: page" in t.line(t.rows), 10), t.text())

    # Chromeless: the article has every row; the line that shows for a moment gives its row back.
    t.key("g"); time.sleep(0.3)
    leader("shift+f")
    check("chromeless: the article fills the terminal", t.wait_for(lambda: "Why I read the web in a terminal" in t.line(1), 10), t.line(1))
    check("...with no bars or scrollbar", "←" not in t.text() and not any(c.data == "▲" for c in [cell(140, 1)]), t.text()[:300])
    t.key("ctrl+b")
    check("...the leader's line covers the top row", t.wait_for(lambda: "Why I read the web in a terminal" not in t.line(1) and "←" in t.line(1), 5), t.line(1))
    check("...with the way back to the page on it", "¶ Page" in t.line(1), t.line(1))
    t.key("escape")
    check("...which comes back", t.wait_for(lambda: t.line(1).strip() == "Why I read the web in a terminal", 5), t.line(1))
    t.click_cell(70, 20, 2)
    check("...right-click offers the bars", t.wait_text("Show the bars", 5), t.text())
    t.shot(f"{OUT}/11-chromeless.png")
    t.key("escape"); time.sleep(0.3)
    mark = set(t.placements)
    t.key("escape")
    check("...Esc shows the page, over the whole terminal", t.wait_for(lambda: any(p == (1, 1, 140, 40) for p in t.placements.values()), 15), t.placements)
    check("...and nothing of the article is left", "Why I read" not in t.text(), t.text()[:300])
    leader("shift+f"); time.sleep(0.5)

    # What a page writes can't reach the terminal, nor can what's typed reach the page under its article.
    ctl("open", f"{BASE}/article-hostile.html"); t.wait_idle(0.8, 10)
    raw_h = len(t.raw)
    r = ctl("reader", "on")
    check("hostile page: read", r.get("on") is True and t.wait_text("Controls:", 10), r)
    time.sleep(0.5)
    out = bytes(t.raw[raw_h:])
    got = [x for x in (b"\x1b]0;pwned", b"\x07", b"\x1b_Ga=d\x1b", b"\xc2\x9b", "\u202e".encode(), "\U0010eeee".encode(), b"\x1b]52;c;cHdu") if x in out]
    check("...no escape of its own gets out", not got, [(x, out[max(0, out.index(x) - 60):out.index(x) + 40]) for x in got])
    text = pane()
    check("...its text does, harmless", "]0;pwned" in text and "31m" in text and "code: " in text, text)
    links = set(re.findall(rb"\x1b\]8;;([^\x1b]+)\x1b", out))
    check("...only web links are links", links and all(l.startswith(b"http://127.0.0.1") and re.fullmatch(rb"[!-~]+", l) for l in links), links)
    col, row = find_text("a local file")
    was = url()
    t.click_cell(col + 2, row); time.sleep(1.0)
    check("...a link to a local file goes nowhere", url() == was, url())
    t.type("xq"); leader("ctrl+b"); t.click_cell(60, 30); time.sleep(0.5)
    check("no key or click reaches the page underneath", value("window.keys") == 0, value("window.keys"))
    mark = set(t.placements)
    t.key("escape")
    check("back on the page", t.wait_for(lambda: len(images_since(mark)) > 0, 10))
    t.type("x")
    check("...keys reach it again", t.wait_for(lambda: value("window.keys") > 0, 5), value("window.keys"))

    # Detached and attached again, at another size: still reading.
    ctl("reader", "on"); t.wait_text("Controls:", 10)
    leader("d"); t.wait_for(lambda: not t.alive, 10)
    env = {k: v for k, v in dict(XDG_RUNTIME_DIR=t.runtime_dir, XDG_DATA_HOME=os.path.join(t.own_root, "data"),
                                 XDG_STATE_HOME=os.path.join(t.own_root, "state")).items()}
    first = t
    t = Term(MAIN + ["attach", SESSION], cols=100, rows=30, cwd=ROOT, env=env)
    try:
        check("re-attached: the article is still there", t.wait_text("Controls:", 20) and "^B R: page" in t.line(t.rows), t.text())
        t.key("escape")
        check("...and Esc shows the page", t.wait_for(lambda: len(t.placements) == 1, 15), t.placements)
    finally:
        t.close()
        t = first
finally:
    t.close()
    srv.terminate()
    shutil.rmtree(profile, ignore_errors=True)

print(f"\n{len(failures)} failure(s)" + (": " + ", ".join(failures) if failures else ""), f"(screens in {OUT})")
sys.exit(1 if failures else 0)
