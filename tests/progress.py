#!/usr/bin/env python3
"""The loading bar and the stop button, against the real termium and headless
browser with a local server that takes its time: slow and fast loads, ✕,
navigations that never load, menus and the popup address bar over a load,
split tabs, chromeless mode, a light theme.

    python3 tests/progress.py
"""
import http.server, json, os, re, shutil, subprocess, sys, tempfile, threading, time
from urllib.parse import parse_qs, quote, urlparse
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "scripts"))
from drive import Term

COLS, ROWS = 140, 40
SESSION = "progress"
MOCHA = {"accent": "203:166:247"}
LATTE = {"accent": "136:57:239"}

class Handler(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        u = urlparse(self.path)
        q = {k: v[0] for k, v in parse_qs(u.query).items()}
        if u.path == "/204":
            self.send_response(204); self.end_headers(); return
        if u.path == "/img":
            time.sleep(float(q["s"]))
            body, kind = b"<svg xmlns='http://www.w3.org/2000/svg' width='9' height='9'/>", "image/svg+xml"
        else:
            time.sleep(float(q.get("late", 0)))
            n = q.get("n", "page")
            imgs = "".join(f"<img src='/img?s={float(q['slow']) * i / 5}&{n}{i}'>" for i in range(1, 6)) if "slow" in q else ""
            guard = "<script>addEventListener('beforeunload', e => e.preventDefault())</script>" if "guard" in q else ""
            link = f"<a href='{q['link']}' style='position:fixed;inset:0'>link</a>" if "link" in q else ""
            body, kind = f"<title>{n} title</title>{guard}<h1>{n}</h1>{link}{imgs}<p id=end>end".encode(), "text/html"
        try:
            self.send_response(200)
            self.send_header("Content-Type", kind); self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(body))); self.end_headers()
            self.wfile.write(body)
        except OSError:
            pass  # (the load was stopped)
    def log_message(self, *a):
        pass

srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
threading.Thread(target=srv.serve_forever, daemon=True).start()
BASE = f"http://127.0.0.1:{srv.server_port}"

failures = []
def check(name, cond, detail=""):
    print(("PASS " if cond else "FAIL ") + name + ("" if cond else f"  -- {detail!r}"), flush=True)
    if not cond:
        failures.append(name)

root = tempfile.mkdtemp(prefix="tpg-")
main = ["bun", os.path.join(ROOT, "src/main.ts")]

def start(session, *args):
    return Term([*main, "-s", session, "--profile", os.path.join(root, session), *args], cols=COLS, rows=ROWS, cwd=ROOT)

def env_of(t):
    e = dict(os.environ, XDG_RUNTIME_DIR=t.runtime_dir, XDG_DATA_HOME=os.path.join(t.own_root, "data"),
             XDG_STATE_HOME=os.path.join(t.own_root, "state"), TERMIUM_NO_UPDATE_CHECK="1")
    e.pop("TERM", None)
    return e

def ctl(t, session, *args):
    r = subprocess.run([*main, "ctl", "-s", session, *args, "--json"], cwd=ROOT, env=env_of(t), capture_output=True, text=True, timeout=60)
    return json.loads(r.stdout) if r.stdout.strip() else {"stderr": r.stderr}

def look(t, row):
    """A row's bar and text (just that row: t.line() works out the whole screen,
    which this often leaves the driver behind on reading what termium draws)."""
    with t.lock:
        cells = [t.screen.buffer[row - 1][x] for x in range(t.cols)]
    xs = [x + 1 for x, c in enumerate(cells) if c.underscore]
    return ((xs[0], len(xs), xs[-1] - xs[0] + 1 == len(xs)) if xs else None), "".join(c.data for c in cells)

def bar(t, row=2):
    """(first underlined column, how many, all in one piece) on a row; None: no bar."""
    return look(t, row)[0]

def goto(t, url):
    """Through the popup address bar, as a person does."""
    t.key("ctrl+l")
    t.wait_for(lambda: "Go to an address" in t.text(), 5, 0.02)
    t.paste(url)
    t.wait_for(lambda: url[-20:] in t.text(), 5, 0.02)
    t.key("enter")

class Watch:
    """Samples a row's bar, and whether ✕ shows, every 15 ms or so."""
    def __init__(self, t, row=2):
        self.t, self.row, self.seen, self.on, self.t0 = t, row, [], True, time.time()
        self.th = threading.Thread(target=self._run); self.th.start()
    def _run(self):
        while self.on:
            b, line = look(self.t, self.row)
            self.seen.append((time.time() - self.t0, b, "✕" in line, line))
            time.sleep(0.015)
    def stop(self):
        self.on = False; self.th.join()
        return self.seen

def stretches(values):
    """How many separate runs of true there are."""
    return sum(1 for a, b in zip([False, *values], values) if b and not a)

def quiet(t, row=2):
    def still():
        b, line = look(t, row)
        return b is None and "✕" not in line
    return t.wait_for(still, 15, 0.05)

clients = []
try:
    t = start(SESSION, f"{BASE}/?n=first"); clients.append(t)
    check("first page loads", t.wait_for(lambda: "n=first" in t.line(2), 40) and quiet(t), t.line(2))
    t.wait_idle(1.0, 15)
    left = t.line(2).index("←")  # the address line starts one column before its first button
    full = COLS - left + 1

    # ---------------------------------------------------- a slow load
    mark = len(t.raw)
    w = Watch(t); goto(t, f"{BASE}/?n=slow&slow=3")
    t.wait_for(lambda: bar(t) is not None, 5, 0.02); quiet(t); time.sleep(0.3)
    seen = w.stop()
    print(f"     (the bar showed for {sum(1 for _, b, _, _ in seen if b)} of {len(seen)} samples in {seen[-1][0]:.1f} s)")
    bars = [b for _, b, _, _ in seen if b]
    sizes = [b[1] for b in bars]
    loading = sizes[:sizes.index(full)] if full in sizes else sizes
    check("a slow load: the bar starts at the line's left end, in one piece", bars and all(b[0] == left and b[2] for b in bars), (left, bars[:3]))
    # (The driver can show an update half-way, a terminal doesn't: a dip counts if it lasts two samples.)
    back = [(i, sizes[i:i + 2]) for i in range(1, len(sizes) - 1) if max(sizes[i:i + 2]) < max(sizes[:i])]
    check("...grows in small steps, never back", not back and len(set(sizes)) > 25, (back, sorted(set(sizes))))
    check("...stays short of the end while loading, then fills", full in sizes and len(loading) > 100, (full, sizes[-1:], len(loading)))
    check("...and is gone after, having shown once", bar(t) is None and stretches([b is not None for _, b, _, _ in seen]) == 1)
    check("...with ✕ up in one stretch meanwhile", stretches([s for _, _, s, _ in seen]) == 1 and any(s for _, _, s, _ in seen))
    check("...and the address readable under it", all("n=slow" in line for _, b, _, line in seen if b and b[1] > 40))
    colours = [c.decode() for c in re.findall(rb"\x1b\[58:2::([0-9:]+)m", bytes(t.raw[mark:]))]
    steps = list(dict.fromkeys(colours))
    check("the bar is in the accent color and fades toward the background", steps and steps[0] == MOCHA["accent"] and 4 <= len(steps) <= 7
          and [int(c.split(":")[0]) for c in steps] == sorted((int(c.split(":")[0]) for c in steps), reverse=True), steps)

    # ---------------------------------------------------- fast loads
    w = Watch(t); goto(t, f"{BASE}/?n=fast"); time.sleep(2.0); seen = w.stop()
    stops = [at for at, _, s, _ in seen if s]
    shown = [at for at, b, _, _ in seen if b]
    check("a fast load: ✕ shows once, for a moment", stretches([s for _, _, s, _ in seen]) == 1 and 0.2 <= stops[-1] - stops[0] <= 1.0, (len(stops), stops[:1], stops[-1:]))
    check("...the bar shows once, fills and goes", stretches([b is not None for _, b, _, _ in seen]) == 1 and max(b[1] for _, b, _, _ in seen if b) == full
          and shown[-1] - shown[0] < 1.5, (shown[:1], shown[-1:]))

    # ---------------------------------------------------- the stop button
    goto(t, f"{BASE}/?n=stopped&slow=12")
    t.wait_for(lambda: (bar(t) or (0, 0))[1] > 30, 8, 0.02)
    at = t.line(2).index("✕") + 1
    t.click_cell(at, 2); clicked = time.time()
    check("a click on ✕ stops the load, and the bar goes", quiet(t) and time.time() - clicked < 4 and "⟳" in t.line(2), (time.time() - clicked, t.line(2)))

    # ---------------------------------------------------- another page over a load
    late = "/?n=over&late=3"
    for name, first, go in (("another address", f"{BASE}/?n=under&slow=12", lambda: goto(t, BASE + late)),
                            ("a link", f"{BASE}/?n=under&slow=12&link={quote(late)}", lambda: t.click_cell(left + 40, 20))):
        goto(t, first)
        t.wait_for(lambda: (bar(t) or (0, 0))[1] > full * 0.85, 10, 0.02)
        w = Watch(t); go()
        came = t.wait_for(lambda: "n=over" in t.line(2) and bar(t) is None and "⟳" in t.line(2), 12, 0.05); seen = w.stop()
        sizes = [b[1] if b else 0 for _, b, _, _ in seen]
        low = min(range(len(sizes)), key=lambda i: sizes[i] if seen[i][2] else full)  # (✕: still loading)
        after = [n for n, (at, *_) in zip(sizes, seen) if 0 <= at - seen[low][0] < 2.5]  # (the page takes 3 s)
        check(f"{name} over a running load: its bar starts from empty", came and sizes[low] < full * 0.15, (came, sizes[low]))
        check("...and grows in small steps, still well short of the end after 2.5 s", after == sorted(after) and len(set(after)) > 25
              and after[-1] < full * 0.8, sorted(set(after)))

    # ---------------------------------------------------- navigations that load nothing
    for name, url in (("an answer without a page (204)", f"{BASE}/204"), ("another place in the same page", f"{BASE}/?n=stopped&slow=12#end")):
        goto(t, url); time.sleep(0.5)
        check(f"{name}: the bar and ✕ don't stay", quiet(t) and not ctl(t, SESSION, "tabs")[0].get("loading"), (bar(t), t.line(2)))
    goto(t, f"{BASE}/?n=guarded&guard=1"); time.sleep(0.5); quiet(t)
    t.click_cell(left + 40, 20); time.sleep(0.3)  # (a page must be used before it may ask)
    goto(t, f"{BASE}/?n=away")
    asked = t.wait_for(lambda: "Leave this page?" in t.line(2), 8)
    t.key("escape")
    check("\"Stay\" on \"Leave this page?\": they don't stay either", asked and quiet(t), (asked, bar(t), t.line(2)))
    goto(t, f"{BASE}/?n=away"); t.wait_for(lambda: "Leave this page?" in t.line(2), 8); t.key("enter")
    check("...and \"Leave\" loads the page", t.wait_for(lambda: "n=away" in t.line(2) and "Leave" not in t.line(2), 8) and quiet(t), t.line(2))

    # ---------------------------------------------------- the pointer on a button of the line
    def shade(col, row=2):
        with t.lock:
            return t.screen.buffer[row - 1][col - 1].bg
    goto(t, f"{BASE}/?n=hover&slow=6")
    t.wait_for(lambda: (bar(t) or (0, 0))[1] > 10, 8, 0.02)
    plain = shade(left + 7); t.mouse((left + 6) * t.cell_w + 4, t.cell_h + 8, action="move")
    lit = t.wait_for(lambda: shade(left + 7) != plain, 2, 0.02) and shade(left + 7)
    before = bar(t); shades = []
    for _ in range(40):
        shades.append((shade(left + 7), bar(t))); time.sleep(0.02)
    after = bar(t)
    # (The driver shows an update half-way, a terminal doesn't: only two samples in a row count.)
    twice = lambda bad: any(bad(a) and bad(b) for a, b in zip(shades, shades[1:]))
    check("a button under the pointer stays lit while the bar moves past", lit and not twice(lambda x: x[0] != lit) and before and after and after[1] > before[1], (plain, lit, before, after))
    check("...with the bar in one piece under it", not twice(lambda x: not x[1] or not x[1][2]), [b for _, b in shades][-5:])
    t.mouse((left + 40) * t.cell_w, t.cell_h + 8, action="move"); time.sleep(0.3); on = bar(t)
    check("the pointer on the address: the bar stays whole", on and on[0] == left and on[2] and on[1] >= after[1], (after, on))
    t.mouse(80 * t.cell_w, 20 * t.cell_h, action="move"); time.sleep(0.3); off = bar(t)
    check("...and once it leaves", off and off[0] == left and off[2] and off[1] >= on[1], (on, off))
    check("...and goes back once it leaves", t.wait_for(lambda: shade(left + 7) == plain, 2, 0.02), (plain, shade(left + 7)))
    quiet(t)

    # ---------------------------------------------------- under a menu and the popup address bar
    goto(t, f"{BASE}/?n=menu&slow=7")
    t.wait_for(lambda: (bar(t) or (0, 0))[1] > 10, 8, 0.02)
    t.click_cell(COLS - 1, 2)
    check("the ≡ menu opens over a load", t.wait_for(lambda: "Toggle chromeless" in t.text() or "New tab" in t.text(), 5, 0.02), t.text()[:300])
    menu = "\n".join(l[-40:] for l in t.text().split("\n")[2:20])
    before = bar(t); time.sleep(0.7); after = bar(t)
    check("...the bar goes on above it, the menu unharmed", before and after and after[1] > before[1]
          and "\n".join(l[-40:] for l in t.text().split("\n")[2:20]) == menu, (before, after))
    t.key("escape"); time.sleep(0.2)
    t.click_cell(left + 5, 1, button=2)  # a tab's menu hangs over the address line itself
    title = lambda: look(t, 2)[1][left + 4:left + 24]  # (its first row, from the pointer on)
    over = t.wait_for(lambda: "Close tab" in t.text(), 5, 0.02) and title()
    before = bar(t); time.sleep(0.7); after = bar(t)
    check("...a tab's menu, over the address line, stays on top of the bar", over and over.startswith(" menu title") and "✕" not in over and title() == over
          and before and after and after[1] > before[1], (over, title(), before, after))
    t.key("escape"); time.sleep(0.2)
    t.key("ctrl+l"); t.wait_for(lambda: "Go to an address" in t.text(), 5, 0.02)
    t.type("abc"); time.sleep(0.3)
    row = next((i for i, l in enumerate(t.text().split("\n")) if "› abc" in l), -1)
    before = bar(t); spots = set()
    for _ in range(25):
        with t.lock:
            spots.add((t.screen.cursor.y, t.screen.cursor.hidden))
        time.sleep(0.02)
    after = bar(t)
    check("the popup address bar over a load: the bar moves, the text cursor stays in the box", before and after and after[1] > before[1]
          and spots == {(row, False)}, (row, spots, before, after))
    t.key("escape"); t.key("ctrl+b"); t.key("question"); time.sleep(0.6)
    check("the key help over a load is left whole", "termium keys" in t.text() and "any key closes" in t.text())
    t.key("escape"); quiet(t)

    # ---------------------------------------------------- a split tab
    t.key("ctrl+b"); t.key("v"); time.sleep(1.5); t.key("escape"); time.sleep(0.3)
    goto(t, f"{BASE}/?n=right&slow=5")
    t.wait_for(lambda: (bar(t) or (0, 0))[1] > 10, 8, 0.02)
    check("a split tab: the focused pane's load has the bar", bar(t) is not None and "n=right" in t.line(2), t.line(2))
    t.key("ctrl+b"); t.key("left")
    check("...the other pane, idle, has none and ⟳", t.wait_for(lambda: "n=menu" in t.line(2) and bar(t) is None and "⟳" in t.line(2), 3, 0.02), (bar(t), t.line(2)))
    t.key("ctrl+b"); t.key("right")
    check("...and back on the loading one it's there, further on", t.wait_for(lambda: "n=right" in t.line(2) and (bar(t) or (0, 0))[1] > 20 and "✕" in t.line(2), 3, 0.02), (bar(t), t.line(2)))
    check("...until it's done", quiet(t), bar(t))
    t.key("ctrl+b"); t.key("x"); time.sleep(0.8)

    # ---------------------------------------------------- chromeless
    FULL = [(1, 1, COLS, ROWS)]
    placed = lambda: sorted(t.frame_placements().values())
    ctl(t, SESSION, "chromeless", "on")
    check("chromeless: the page fills the terminal", t.wait_for(lambda: placed() == FULL, 10), placed())
    w = Watch(t, 1); goto(t, f"{BASE}/?n=bare&slow=4")
    t.wait_for(lambda: bar(t, 1) is not None, 5, 0.02); time.sleep(3)
    check("chromeless: the bar is on the top row for the whole load, which says so", (bar(t, 1) or (0, 0))[0] == 1 and "Loading" in t.line(1), (bar(t, 1), t.line(1)))
    t.wait_for(lambda: bar(t, 1) is None, 10, 0.02); seen = w.stop()
    sizes = [b[1] for _, b, _, _ in seen if b]
    check("...grows, fills the row and goes, in one stretch", sizes == sorted(sizes) and sizes[-1] == COLS
          and stretches([b is not None for _, b, _, _ in seen]) == 1, sorted(set(sizes)))
    check("...then the title, then the page has every row again", any("bare title" in line for *_, line in seen) and t.wait_for(lambda: placed() == FULL, 8), placed())
    goto(t, f"{BASE}/?n=again&slow=5")
    t.wait_for(lambda: (bar(t, 1) or (0, 0))[1] > 10, 8, 0.02)
    t.click_cell(50, 1)
    check("a click on the line puts it away for that load", t.wait_for(lambda: placed() == FULL, 3) and (time.sleep(0.5) or placed() == FULL)
          and ctl(t, SESSION, "tabs")[0].get("loading"), (placed(), t.line(1)))
    w = Watch(t, 1); titled = t.wait_for(lambda: "again title" in t.line(1), 10, 0.02); time.sleep(0.8); seen = w.stop()
    check("...to its end: the title comes without it", titled and not any(b for _, b, _, _ in seen), [b for _, b, _, _ in seen if b][:3])
    goto(t, f"{BASE}/?n=long&slow=40"); began = time.time()
    t.wait_for(lambda: (bar(t, 1) or (0, 0))[1] > 100, 8, 0.02)
    t.key("ctrl+b"); t.key("w")
    shut = t.wait_for(lambda: "«" in t.line(1), 5) and (time.sleep(0.5) or t.line(1).index("«") + 1)
    if shut:
        t.click_cell(shut, 1)
    check("the sidebar's « works during a load", shut and t.wait_for(lambda: "«" not in t.line(1), 3), (shut, t.line(1)))
    t.key("escape")
    check("a load that goes on and on gives the row back by itself", t.wait_for(lambda: placed() == FULL, 20) and time.time() - began > 12
          and ctl(t, SESSION, "tabs")[0].get("loading"), (time.time() - began, placed(), t.line(1)))
    goto(t, f"{BASE}/?n=last&slow=2")
    check("...and the next one shows it", t.wait_for(lambda: bar(t, 1) is not None, 5, 0.02) and t.wait_for(lambda: placed() == FULL, 12), placed())
    t.key("ctrl+b"); t.key("v"); time.sleep(1.5); t.key("escape")
    goto(t, f"{BASE}/?n=half&slow=3")
    check("chromeless and split: the bar takes the whole top row, over both panes' titles",
          t.wait_for(lambda: (bar(t, 1) or (0, 0))[1] > COLS // 2 + 5 and "Loading" in t.line(1), 8, 0.02), (bar(t, 1), t.line(1)))
    check("...which come back after", t.wait_for(lambda: bar(t, 1) is None and "last title" in t.line(1) and "half title" in t.line(1), 12), t.line(1))
    t.key("ctrl+b"); t.key("x"); time.sleep(0.8)
    ctl(t, SESSION, "chromeless", "off")
    check("with the bars back, nothing is left of it", t.wait_for(lambda: "n=last" in t.line(2) and bar(t) is None, 5), t.line(2))

    # ---------------------------------------------------- a light theme
    light = start("light", "--theme", "catppuccin-latte", f"{BASE}/?n=light&slow=2"); clients.append(light)
    light.wait_for(lambda: "n=light" in light.line(2), 40); quiet(light)
    colours = [c.decode() for c in re.findall(rb"\x1b\[58:2::([0-9:]+)m", bytes(light.raw))]
    steps = list(dict.fromkeys(colours))
    check("a light theme: its accent, fading into its light background", steps and steps[0] == LATTE["accent"]
          and int(steps[-1].split(":")[1]) > 180, steps)
finally:
    for c, name in zip(clients, (SESSION, "light")):
        try:
            subprocess.run([*main, "kill", name], cwd=ROOT, env=env_of(c), capture_output=True, timeout=30)
        except Exception:
            pass
        c.close()
    srv.shutdown()
    shutil.rmtree(root, ignore_errors=True)

print(f"\n{len(failures)} failed" if failures else "\nall passed")
sys.exit(1 if failures else 0)
