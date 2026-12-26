#!/usr/bin/env python3
"""The element picker against the real stack (termium + Helium).

A person's terminal (a PTY that answers like Ghostty) picks elements with
Ctrl+B g and real SGR mouse events; another process, with no terminal,
reads them with `termium ctl picked` / `pick` and acts on them with
`ctl click` / `type`. Checks the click never reaches the page, Esc and a
click outside cancel, the clipboard (OSC 52, captured by the PTY: no real
clipboard is touched), stale ids, and `pick` timing out.

Usage: python3 tests/pick.py
"""
import base64, json, os, re, shutil, socket, subprocess, sys, tempfile, time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "scripts"))
from drive import Term

failures = []
def check(name, cond, detail=""):
    print(("PASS " if cond else "FAIL ") + name + (f"  [{detail}]" if detail and not cond else ""))
    if not cond:
        failures.append(name)

main = os.path.join(ROOT, "src", "main.ts")
tmp = tempfile.mkdtemp(prefix="pr2-pick-")
rt = os.path.join(tmp, "run"); os.makedirs(rt)
TMPD = os.path.join(tmp, "t"); os.makedirs(TMPD)
ENV = {"XDG_RUNTIME_DIR": rt, "TMPDIR": TMPD, "TERMIUM_NO_UPDATE_CHECK": "1",
       "XDG_DATA_HOME": os.path.join(tmp, "data"), "XDG_STATE_HOME": os.path.join(tmp, "state")}
S = "pr2-pick"

with socket.socket() as so:
    so.bind(("127.0.0.1", 0)); PORT = so.getsockname()[1]
srv = subprocess.Popen([sys.executable, "-m", "http.server", str(PORT), "--bind", "127.0.0.1",
                        "--directory", os.path.join(ROOT, "tests", "fixtures")], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
time.sleep(0.5)
URL = f"http://127.0.0.1:{PORT}/pick.html"

def ctl_argv(*args):
    return ["bun", main, "ctl", "-s", S, *args]

def ctl(*args, timeout=60):
    return subprocess.run(ctl_argv(*args), cwd=ROOT, env=dict(os.environ, **ENV), stdin=subprocess.DEVNULL,
                          capture_output=True, text=True, timeout=timeout, start_new_session=True)

def ctl_bg(*args):
    return subprocess.Popen(ctl_argv(*args), cwd=ROOT, env=dict(os.environ, **ENV), stdin=subprocess.DEVNULL,
                            stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, start_new_session=True)

def js(expr):
    r = ctl("eval", expr, "--json")
    try:
        return json.loads(r.stdout).get("value")
    except ValueError:
        return ("error", r.returncode, r.stderr)

# The pane's content starts at col 23, row 3: pixel (220, 40) at 10x20 cells, 1 CSS px per pixel.
def at(css_x, css_y):
    return 220 + css_x, 40 + css_y

def pick_on(t):
    t.key("ctrl+b"); t.key("g")
    return t.wait_text("PICK", 5)

def clipboards(t, since):
    return [base64.b64decode(m).decode() for m in re.findall(rb"\x1b\]52;c;([A-Za-z0-9+/=]*)(?:\x1b\\|\x07)", bytes(t.raw[since:]))]

t = None
try:
    t = Term(["bun", main, "-s", S, "--incognito", URL], cwd=ROOT, env=ENV)
    check("page loaded", t.wait_text("Pick fixture", 30), t.text()[:400])
    # Now and then the browser loads its first page again 2-3 s after starting, which rightly makes ids stale: past that.
    seen, since = None, time.time()
    while time.time() - since < 4:
        ctl("wait", "load")
        doc = js("performance.timeOrigin")
        if doc != seen:
            seen, since = doc, time.time()
        time.sleep(0.3)
    t.wait_idle()

    r = ctl("picked")
    check("nothing picked yet: exit 1", r.returncode == 1 and "nothing picked" in r.stderr, r.stderr)

    # 1. Ctrl+B g, hover, click the button: picked, the page never sees the click.
    check("Ctrl+B g turns pick mode on", pick_on(t), t.text()[:300])
    x, y = at(260, 85)
    t.mouse(x - 40, y, action="move"); time.sleep(0.2)
    t.mouse(x, y, action="move"); time.sleep(0.6)
    since = len(t.raw)
    t.click(x, y); time.sleep(1.0)
    check("pick mode ends after the click", t.wait_for(lambda: "PICK" not in t.text(), 5), t.text()[:300])
    check("the click didn't reach the page", js("window.clicks || 0") == 0, js("window.clicks"))
    r = ctl("picked", "--json")
    p = json.loads(r.stdout) if r.returncode == 0 else {}
    check("picked --json: the button", p.get("tag") == "button" and p.get("selector") == "#big" and p.get("role") == "button"
          and p.get("name") == "Big button" and p.get("text") == "Big button" and p.get("url") == URL
          and p.get("html", "").startswith("<button id=\"big\"") and re.fullmatch(r"\d+:\d+@\d+", p.get("ref", "")), p or r.stderr)
    clip = clipboards(t, since)
    check("description on the clipboard (OSC 52)", any(c.startswith('Picked in termium: button "Big button" [') and p.get("ref", "?") in c
                                                     and f"-s {S} click" in c for c in clip), clip)
    r = ctl("picked")
    check("picked (text) says how to act on it", r.returncode == 0 and f"termium ctl -s {S} click {p.get('ref')}" in r.stdout
          and "selector: #big" in r.stdout, r.stdout + r.stderr)
    check("toast names the pick", "Picked button" in t.text(), t.text()[:400])

    # 2. The id works with ctl click.
    r = ctl("click", p.get("ref", "x"))
    check("ctl click PICKED_ID", r.returncode == 0 and js("window.clicks || 0") == 1, (r.returncode, r.stderr, js("window.clicks")))

    # 3. ctl picked --wait, then the person picks the field: its value stays out; ctl type works on it.
    w = ctl_bg("picked", "--wait", "--json", "--timeout", "20"); time.sleep(0.8)
    check("picked --wait waits", w.poll() is None)
    pick_on(t)
    t.click(*at(100, 225)); time.sleep(0.3)
    out, err = w.communicate(timeout=30)
    q = json.loads(out) if w.returncode == 0 else {}
    check("picked --wait returns the next pick", q.get("tag") == "input" and q.get("selector") == 'input[data-testid="email"]'
          and q.get("role") == "textbox", (w.returncode, out, err))
    check("a field's value never in the pick", "typed-secret" not in out and q.get("text") == "", out)
    r = ctl("type", q.get("ref", "x"), "ada@example.com")
    check("ctl type PICKED_ID", r.returncode == 0 and js("document.querySelector('input').value") == "ada@example.com", r.stderr)

    # 4. Text inside an element: the element is picked (a text node stands for its parent).
    pick_on(t)
    t.click(*at(70, 345)); time.sleep(0.8)
    q = json.loads(ctl("picked", "--json").stdout or "{}")
    check("text picks its element", q.get("tag") in ("p", "b") and "bold" in q.get("text", ""), q)
    check("pick click didn't reach the page", js("window.pclicks || 0") == 0)

    # 5. Esc cancels; so does a click outside the pages; keys don't reach the page.
    pick_on(t)
    t.key("a")
    t.key("escape")
    check("Esc cancels pick mode", t.wait_for(lambda: "PICK" not in t.text(), 5), t.text()[:300])
    check("keys in pick mode don't reach the page", js("document.querySelector('input').value") == "ada@example.com",
          js("document.querySelector('input').value"))
    look = lambda: [(c.data, c.fg, c.bg) for c in (t.screen.buffer[1][x] for x in range(t.cols))]
    t.mouse(*at(600, 400), action="move"); time.sleep(0.3); plain = look()
    t.mouse(24 * 10 - 5, 30, action="move"); time.sleep(0.4)
    check("(the back button lights up under the pointer)", look() != plain)
    pick_on(t); t.mouse(*at(600, 400), action="move"); time.sleep(0.4); plain = look()
    t.mouse(24 * 10 - 5, 30, action="move"); time.sleep(0.4)
    check("...not in pick mode, where a click there only cancels", look() == plain, (look()[:32], plain[:32]))
    t.click(50, 300)  # the sidebar
    check("a click outside the pages cancels", t.wait_for(lambda: "PICK" not in t.text(), 5), t.text()[:300])
    q = json.loads(ctl("picked", "--json").stdout or "{}")
    check("cancelling keeps the last pick", q.get("tag") in ("p", "b"), q)

    # 6. ctl pick: turns pick mode on for the person; their pick answers it; Esc is exit 1.
    w = ctl_bg("pick", "--timeout", "20")
    check("ctl pick turns pick mode on", t.wait_text("PICK", 10), t.text()[:300])
    t.click(*at(260, 85)); time.sleep(0.3)
    out, err = w.communicate(timeout=30)
    check("ctl pick returns the pick", w.returncode == 0 and 'Picked in termium: button "Big button"' in out, (w.returncode, out, err))
    w = ctl_bg("pick")
    t.wait_text("PICK", 10)
    t.key("escape")
    out, err = w.communicate(timeout=30)
    check("ctl pick: Esc is exit 1", w.returncode == 1 and "cancelled" in err, (w.returncode, err))
    r = ctl("pick", "--timeout", "2")
    check("ctl pick --timeout: exit 4, pick mode off", r.returncode == 4 and t.wait_for(lambda: "PICK" not in t.text(), 3),
          (r.returncode, r.stderr, t.text()[:200]))

    # 7. What a pick returns is what a click there would hit, and acting on it works.
    pick_on(t)
    t.click(*at(260, 465)); time.sleep(0.8)
    q = json.loads(ctl("picked", "--json").stdout or "{}")
    check("pointer-events:none overlay: the element under it is picked", q.get("selector") == "#under", q)
    r = ctl("click", q.get("ref", "x"))
    check("...and ctl click on it works", r.returncode == 0 and js("window.underClicks || 0") == 1, (r.returncode, r.stderr))

    # 8. Nothing typed into a field leaves the page, also from inside a picked container.
    js("document.getElementById('ed').textContent = 'typed-token'; document.querySelector('textarea').value = 'area-typed'")
    since = len(t.raw)
    pick_on(t)
    c = js("(() => { const r = document.createRange(); r.selectNodeContents(document.getElementById('form-card').firstChild); const b = r.getBoundingClientRect(); return [b.x + b.width / 2, b.y + b.height / 2]; })()")
    t.click(*at(int(c[0]), int(c[1]))); time.sleep(0.8)
    r = ctl("picked", "--json")
    q = json.loads(r.stdout or "{}")
    secrets = ["nested-secret", "area-secret", "area-typed", "ed-secret", "typed-token", "typed-secret"]
    clip = "\n".join(clipboards(t, since))
    check("container picked", q.get("selector") == "#form-card" and "Card" in q.get("text", "") and "label" in q.get("text", ""), q)
    check("no field content in a container's pick or clipboard", clip and not [x for x in secrets if x in r.stdout or x in clip], (r.stdout, clip))
    pick_on(t)
    c = js("(() => { const b = document.getElementById('ed').getBoundingClientRect(); return [b.x + b.width / 2, b.y + b.height / 2]; })()")
    t.click(*at(int(c[0]), int(c[1]))); time.sleep(0.8)
    r = ctl("picked", "--json")
    q = json.loads(r.stdout or "{}")
    check("an editable picked: no content", q.get("selector") == "#ed" and q.get("text") == "" and "typed-token" not in r.stdout, r.stdout)

    # 9. A cross-site frame can't be picked into: said so, pick mode stays on.
    w = ctl_bg("pick", "--timeout", "15")
    t.wait_text("PICK", 10)
    t.click(*at(260, 705)); time.sleep(1.0)
    check("cross-site frame: refused, pick mode stays on", "cross-site frame" in t.text() and "PICK" in t.text() and w.poll() is None, t.text()[:300])
    t.key("escape")
    out, err = w.communicate(timeout=30)
    check("...then Esc ends ctl pick", w.returncode == 1, (w.returncode, err))

    # 10. A button held on the page before pick mode: its release still reaches the page.
    hx, hy = at(260, 800)
    t.mouse(hx, hy, action="press"); time.sleep(0.3)
    pick_on(t)
    t.mouse(hx, hy, action="release"); time.sleep(0.3)
    t.key("escape"); time.sleep(0.5)
    check("held button released on the page", (js("window.downs || 0"), js("window.ups || 0")) == (1, 1), (js("window.downs"), js("window.ups")))

    # 11. Two ctl pick at once: the first timing out leaves pick mode on for the other.
    a = ctl_bg("pick", "--timeout", "3")
    t.wait_text("PICK", 10)
    b = ctl_bg("pick", "--timeout", "20")
    a.communicate(timeout=30)
    time.sleep(0.5)
    check("first ctl pick times out (exit 4), pick mode stays on for the second", a.returncode == 4 and "PICK" in t.text() and b.poll() is None,
          (a.returncode, b.poll(), t.text()[:200]))
    t.click(*at(260, 85)); time.sleep(0.3)
    out, err = b.communicate(timeout=30)
    check("...and the second gets the pick", b.returncode == 0 and '"Big button"' in out, (b.returncode, out, err))

    # 12. Inside an editable, all is typed; a name made of field contents is left out.
    js("document.getElementById('inner').textContent = 'inner-typed'")
    def center(sel):
        c = js(f"(() => {{ const b = document.querySelector({json.dumps(sel)}).getBoundingClientRect(); return [b.x + b.width / 2, b.y + b.height / 2]; }})()")
        return at(int(c[0]), int(c[1]))
    since = len(t.raw)
    pick_on(t); t.click(*center("#inner")); time.sleep(0.8)
    r = ctl("picked", "--json")
    check("element inside an editable: no content", "inner-typed" not in r.stdout and "Write" not in r.stdout and json.loads(r.stdout).get("tag") == "span", r.stdout)
    pick_on(t); t.click(*center("#labelled")); time.sleep(0.8)
    r = ctl("picked", "--json")
    clip = "\n".join(clipboards(t, since))
    check("name made of field contents left out", json.loads(r.stdout).get("selector") == "#labelled" and json.loads(r.stdout).get("name") == ""
          and not [x for x in ("label-secret", "lbl-value", "inner-typed") if x in r.stdout or x in clip], (r.stdout, clip))

    # 13. The selector names exactly the picked element (CSS escaping, not JSON).
    pick_on(t); t.click(*center("#nl-target")); time.sleep(0.8)
    q = json.loads(ctl("picked", "--json").stdout or "{}")
    hit = js(f"(() => {{ const all = document.querySelectorAll({json.dumps(q.get('selector', ''))}); return all.length === 1 ? all[0].id : all.length; }})()")
    check("selector with a newline in an attribute names the element", hit == "nl-target", (q.get("selector"), hit))

    # 14. Releases of buttons held before pick mode, with another pressed in it, go where they belong.
    js("window.downs = 0; window.ups = 0")
    t.mouse(hx, hy, action="press"); time.sleep(0.3)  # left held on the page
    pick_on(t)
    t.mouse(*center("#big"), button=2, action="press"); time.sleep(0.3)  # right: cancels pick mode
    t.mouse(hx, hy, action="release"); time.sleep(0.2)  # left released first
    t.mouse(*center("#big"), button=2, action="release"); time.sleep(0.5)
    check("held left released on the page, the right click swallowed", (js("window.downs"), js("window.ups")) == (1, 1) and "PICK" not in t.text(),
          (js("window.downs"), js("window.ups")))

    # 15. Esc, then pick mode again and a pick at once: ctl pick (of the first) says cancelled.
    w = ctl_bg("pick", "--timeout", "20")
    t.wait_text("PICK", 10)
    t.key("escape"); t.key("ctrl+b"); t.key("g"); t.click(*center("#big"))
    out, err = w.communicate(timeout=30)
    check("cancelled ctl pick isn't answered by a later pick", w.returncode == 1 and "cancelled" in err, (w.returncode, out, err))

    # 15b. A non-editable widget inside a rich-text editor: as typed (nothing of it handed out).
    since = len(t.raw)
    pick_on(t); t.click(*center("#widget")); time.sleep(0.8)
    r = ctl("picked", "--json")
    clip = "\n".join(clipboards(t, since))
    check("widget inside an editable: no content", json.loads(r.stdout).get("tag") == "span" and "widget-secret" not in r.stdout
          and "widget-secret" not in clip, (r.stdout, clip))

    # 15c. A scrolled page: what's under the pointer is picked (and outlined).
    js("document.getElementById('far').scrollIntoView({block: 'center'})"); time.sleep(0.5)
    pick_on(t); t.click(*center("#far")); time.sleep(0.8)
    q = json.loads(ctl("picked", "--json").stdout or "{}")
    check("pick on a scrolled page", q.get("selector") == "#far", q)
    r = ctl("click", q.get("ref", "x"))
    check("...and ctl click on it", r.returncode == 0 and js("window.farClicks") == 1, r.stderr)
    js("scrollTo(0, 0)"); time.sleep(0.3)

    # 15e. Its double-click's second click isn't for the page.
    js("window.clicks = 0")
    pick_on(t); t.click(*center("#big")); t.click(*center("#big")); time.sleep(1.0)
    check("a double-click picks, and doesn't click the page", js("window.clicks") == 0 and "PICK" not in t.text(), js("window.clicks"))
    t.click(*center("#big")); time.sleep(0.5)
    check("...a click after it does", js("window.clicks") == 1, js("window.clicks"))

    # 15e2. A toast over the page takes its click: what's hidden under it isn't picked.
    seq = json.loads(ctl("picked", "--json").stdout)["at"]
    pick_on(t)
    rows = lambda: next(((r, l.find("Click an element")) for r, l in enumerate(t.screen.display) if "Click an element" in l), None)
    t.wait_for(rows, 3); cell = rows()
    check("pick mode's toast shows", cell is not None, t.text()[-600:])
    if cell:
        t.click(cell[1] * 10 + 5, cell[0] * 20 + 10); time.sleep(0.8)
    check("a click on it puts it away, and picks nothing", rows() is None and "PICK" in t.text()
          and json.loads(ctl("picked", "--json").stdout)["at"] == seq, t.text()[-600:])
    t.key("escape"); time.sleep(0.3)

    # 15f. The scrollbar still scrolls in pick mode; the wheel over it too.
    pick_on(t)
    bar_x = t.cols * 10 - 5
    t.click(bar_x, 43 * 20); time.sleep(0.8)
    down = js("scrollY")
    t.scroll(bar_x, 43 * 20, down=False); time.sleep(0.5)
    check("scrollbar works in pick mode, which stays on", down > 0 and js("scrollY") < down and "PICK" in t.text(), (down, js("scrollY")))
    t.key("escape"); js("scrollTo(0, 0)"); time.sleep(0.3)

    # 15g. From the command palette and with the find bar open; chromeless, the mode shows on the top row.
    t.key("ctrl+l"); time.sleep(0.4); t.type(">pick an el"); time.sleep(0.3); t.key("enter")
    check("command palette turns pick mode on", t.wait_text("PICK", 5), t.text()[:300])
    t.key("escape"); time.sleep(0.3)
    t.key("ctrl+b"); t.key("f"); t.wait_text("Find:", 5)
    check("Ctrl+B g with the find bar open", pick_on(t) and "Find:" not in t.text(), t.text()[:300])
    t.key("escape"); time.sleep(0.3)
    ctl("chromeless", "on"); time.sleep(1.0)
    pick_on(t); time.sleep(4.5)  # (the toast is gone by then)
    check("chromeless: the top row says pick mode is on", "PICK" in t.screen.display[0], t.screen.display[0])
    c = js("(() => { const b = document.querySelector('#under').getBoundingClientRect(); return [b.x + b.width / 2, b.y + b.height / 2]; })()")
    t.click(int(c[0]), int(c[1])); time.sleep(0.8)
    q = json.loads(ctl("picked", "--json").stdout or "{}")
    check("chromeless: a click picks", q.get("selector") == "#under", q)
    ctl("chromeless", "off"); time.sleep(1.0)

    # 15h. Fields in shadow roots (open or closed) stay out of a name; control characters stay out of everything.
    since = len(t.raw)
    c = js("(() => { const r = document.createRange(); r.selectNode(document.getElementById('shadowed').firstChild); const b = r.getBoundingClientRect(); return [b.x + 5, b.y + b.height / 2]; })()")
    pick_on(t); t.click(*at(int(c[0]), int(c[1]))); time.sleep(0.8)
    r = ctl("picked", "--json")
    check("fields in shadow roots: not in the name", json.loads(r.stdout).get("selector") == "#shadowed" and "-secret" not in r.stdout
          and "-secret" not in "\n".join(clipboards(t, since)), r.stdout)
    since = len(t.raw)
    pick_on(t); t.click(*center("button[data-testid^=e]")); time.sleep(0.8)
    q = json.loads(ctl("picked", "--json").stdout)
    check("control characters stay out of the pick", "now" in q["text"] and not re.search(r"[\x00-\x1f\x7f-\x9f]", "".join(str(v) for v in q.values()))
          and "\x1b" not in "".join(clipboards(t, since)), q)
    check("...and its selector still names it", js(f"document.querySelectorAll({json.dumps(q['selector'])}).length") == 1, q["selector"])
    # In a shadow root, the selector names that element only.
    c = js("(() => { const b = [...document.getElementById('shadow-host').shadowRoot.querySelectorAll('i')].pop().getBoundingClientRect(); return [b.x + 8, b.y + b.height / 2]; })()")
    pick_on(t); t.click(*at(int(c[0]), int(c[1]))); time.sleep(0.8)
    q = json.loads(ctl("picked", "--json").stdout)
    hit = js(f"[...document.getElementById('shadow-host').shadowRoot.querySelectorAll({json.dumps(q['selector'])})].map((e) => e.textContent).join()")
    check("shadow root: the selector matches only the element", q.get("shadow") is True and hit == "target", (q.get("selector"), hit))

    # What ::before draws stands for its element.
    pick_on(t); t.click(*center("#icon")); time.sleep(0.8)
    q = json.loads(ctl("picked", "--json").stdout)
    check("an icon drawn by ::before picks its element", q.get("selector") == "#icon", q)
    # A form's fields hide its own properties (name=children, name=labels): its buttons still pick, and say which.
    pick_on(t); t.click(*center("form button:last-of-type")); time.sleep(0.8)
    q = json.loads(ctl("picked", "--json").stdout)
    hit = js(f"[...document.querySelectorAll({json.dumps(q['selector'])})].map((e) => e.textContent).join()")
    check("a button in a form with fields called children and labels", q.get("text") == "BBB" and hit == "BBB", (q, hit))
    # The text of something with a field in it is what's shown of it.
    c = js("(() => { const r = document.createRange(); r.selectNode(document.getElementById('mixed').firstChild); const b = r.getBoundingClientRect(); return [b.x + 5, b.y + b.height / 2]; })()")
    pick_on(t); t.click(*at(int(c[0]), int(c[1]))); time.sleep(0.8)
    r = ctl("picked", "--json")
    check("hidden text and field contents stay out of a container's text", json.loads(r.stdout).get("text") == "shown words" and "mixed-secret" not in r.stdout, r.stdout)
    pick_on(t); t.click(*center("#self")); time.sleep(0.8)
    r = ctl("picked", "--json")
    check("a field labelled by itself: no name", json.loads(r.stdout).get("selector") == "#self" and "self-secret" not in r.stdout, r.stdout)

    # What a page can do to its elements doesn't get in the way of picking them.
    def picked_at(where):
        since = len(t.raw)
        pick_on(t); t.click(*where); time.sleep(0.8)
        r = ctl("picked", "--json")
        return json.loads(r.stdout or "{}"), r.stdout + "\n".join(clipboards(t, since))
    def corner(sel, dx=6, dy=10):
        c = js(f"(() => {{ const b = document.querySelector({json.dumps(sel)}).getBoundingClientRect(); return [b.x, b.y]; }})()")
        return at(int(c[0]) + dx, int(c[1]) + dy)
    q, _ = picked_at(center("#moved"))
    check("a button made in another frame's document picks", q.get("selector") == "#moved" and q.get("text") == "Moved here" and "frame" not in q, q)
    where = center("#labelled")
    js("document.body.insertAdjacentHTML('beforeend', ['getElementById', 'defaultView', 'querySelectorAll'].map((n) => `<form name=${n} class=clobber></form>`).join('')); 1")
    q, _ = picked_at(where)
    js("for (const f of document.body.querySelectorAll('.clobber')) f.remove()")
    check("forms named like the document's own properties change nothing", q.get("selector") == "#labelled" and "frame" not in q, q)
    q, _ = picked_at(center("#chart"))
    check("a custom element with labels of its own picks", q.get("selector") == "#chart", q)
    q, said = picked_at(corner("#cell"))
    check("a field in a slot stays out of the name", q.get("role") == "button" and "-secret" not in said, said)
    q, said = picked_at(center("#owner"))
    check("so does one an element owns", q.get("selector") == "#owner" and "-secret" not in said, said)
    q, said = picked_at(corner("#login", 5, 50))
    check("a form's own name is kept, its fields' contents not", q.get("name") == "Login form" and "-secret" not in said, said)
    q, said = picked_at(corner("#soft"))
    check("text made editable by CSS counts as typed", q.get("selector") == "#soft" and q.get("text") == "Soft" and "-secret" not in said, said)
    before = js("window.errors")
    q, _ = picked_at(corner("#loads"))
    check("picking doesn't load the element's images again", q.get("selector") == "#loads" and before == 1 and js("window.errors") == 1, (q, before, js("window.errors")))

    # 15i. A question that comes up ends pick mode, and gets the keys; the agent is told.
    w = ctl_bg("pick", "--timeout", "20")
    t.wait_text("PICK", 10)
    ctl("eval", "setTimeout(() => { window.asked = confirm('sure?') }, 300); 1")
    check("a page's question ends pick mode", t.wait_text("sure?", 8) and t.wait_for(lambda: "PICK" not in t.text(), 3), t.text()[:300])
    out, err = w.communicate(timeout=30)
    check("...ctl pick says so", w.returncode == 1 and "needs an answer" in err, (w.returncode, err))
    t.key("enter"); time.sleep(0.5)
    check("...and Enter answers it", js("window.asked") is True, js("window.asked"))

    # 15j. An agent that hangs up leaves no pick mode behind.
    w = ctl_bg("pick", "--timeout", "30")
    check("ctl pick started", t.wait_text("PICK", 10))
    os.killpg(w.pid, 9); w.communicate()
    check("ctl pick killed: pick mode ends", t.wait_for(lambda: "PICK" not in t.text(), 5), t.text()[:300])

    # ...nor asks the person after all, if it was still waiting for them.
    t.key("ctrl+l"); time.sleep(0.3)
    w = ctl_bg("pick", "--timeout", "30"); time.sleep(1.0)
    os.killpg(w.pid, 9); w.communicate(); time.sleep(0.3)
    t.key("escape"); time.sleep(2.5)
    check("ctl pick killed while the person was busy: they aren't asked", "PICK" not in t.text() and "click an element" not in t.text(), t.text()[:300])

    # 15k. In a narrow terminal the address line keeps to its row.
    t.resize(80, 24); time.sleep(1.0)
    row3 = t.screen.display[2]
    pick_on(t); time.sleep(0.5)
    check("80 columns: the address line doesn't wrap", t.screen.display[2] == row3 and t.screen.display[1].rstrip().endswith("≡"), t.screen.display[1:3])
    t.key("escape"); t.resize(160, 45); time.sleep(1.5)

    # 15d. ctl pick waiting for a busy person joins the pick mode they turn on.
    t.key("ctrl+l"); time.sleep(0.3)
    w = ctl_bg("pick", "--timeout", "20"); time.sleep(1.0)
    t.key("escape"); t.key("ctrl+b"); t.key("g"); time.sleep(0.3)
    t.click(*center("#big"))
    out, err = w.communicate(timeout=30)
    check("ctl pick joins pick mode the person turned on while it waited", w.returncode == 0 and '"Big button"' in out, (w.returncode, out, err))

    # 16. A new document: picked says stale, and the id is refused.
    ref = json.loads(ctl("picked", "--json").stdout)["ref"]
    ctl("open", URL)
    q = json.loads(ctl("picked", "--json").stdout or "{}")
    check("picked after a new document: stale", q.get("stale") is True, q)
    r = ctl("click", ref)
    check("stale picked id refused", r.returncode == 1 and "stale" in r.stderr, r.stderr)

    # 16b. The page changes as the click is read: the agent is told that, not that the person cancelled.
    w = ctl_bg("pick", "--timeout", "20")
    t.wait_text("PICK", 10)
    ctl("eval", "setTimeout(() => { location.reload(); const end = Date.now() + 800; while (Date.now() < end); }, 200); 1")
    time.sleep(0.4); t.click(*at(260, 85))
    out, err = w.communicate(timeout=30)
    check("a page that changes under the click: said so, or picked anew", ("page changed" in err or "nothing to pick" in err) if w.returncode else "Big button" in out, (w.returncode, out, err))
    t.wait_idle(0.8, 10)

    # 17. A divider held before pick mode: its release ends the drag.
    t.key("ctrl+b"); t.key("v"); time.sleep(1.5); t.key("escape"); time.sleep(1.0)
    w0 = js("innerWidth")
    sep = next((c for c in range(30, t.cols) if t.screen.display[20][c] in "│┃|"), None) if hasattr(t, "screen") else None
    if sep is None:
        check("found the divider", False, t.text()[:400])
    else:
        sx, sy = sep * 10 + 5, 20 * 20 + 10
        t.mouse(sx, sy, action="press"); time.sleep(0.2)
        pick_on(t)
        t.mouse(sx, sy, action="release"); time.sleep(0.2)
        t.key("escape"); time.sleep(0.3)
        t.mouse(sx + 150, sy, action="move"); time.sleep(1.0)
        check("divider let go after its release in pick mode", js("innerWidth") == w0, (w0, js("innerWidth")))
finally:
    if t:
        t.close()
    srv.terminate()
    shutil.rmtree(tmp, ignore_errors=True)

print(f"\n{len(failures)} failed" if failures else "\nall passed")
sys.exit(1 if failures else 0)
