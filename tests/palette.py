#!/usr/bin/env python3
"""The popup address bar and command palette (Ctrl+L), against the real
termium and headless browser.

    python3 tests/palette.py [OUT_DIR]
"""
import json, os, shutil, socket, subprocess, sys, tempfile, time
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "scripts"))
from drive import Term

OUT = sys.argv[1] if len(sys.argv) > 1 else tempfile.mkdtemp(prefix="termium-palette-")
os.makedirs(OUT, exist_ok=True)
profile = tempfile.mkdtemp(prefix="termium-palette-profile-")
with socket.socket() as sock:
    sock.bind(("127.0.0.1", 0)); PORT = sock.getsockname()[1]
PY = shutil.which("python3") or sys.executable
srv = subprocess.Popen([PY, "-m", "http.server", str(PORT), "--bind", "127.0.0.1",
                        "--directory", os.path.join(ROOT, "tests", "fixtures")],
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
time.sleep(0.5)
BASE = f"http://127.0.0.1:{PORT}"
SESSION = "pr8-palette"

failures = []
def check(name, cond, detail=""):
    print(("PASS " if cond else "FAIL ") + name + ("" if cond else f"  -- {detail!r}"), flush=True)
    if not cond:
        failures.append(name)

t = Term(["bun", os.path.join(ROOT, "src/main.ts"), "-s", SESSION, "--profile", profile, f"{BASE}/page.html"], cwd=ROOT)

def ctl(*args):
    env = dict(os.environ, XDG_RUNTIME_DIR=t.runtime_dir)
    r = subprocess.run(["bun", os.path.join(ROOT, "src/main.ts"), "ctl", "-s", SESSION, *args, "--json"],
                       cwd=ROOT, env=env, capture_output=True, text=True, timeout=60)
    return json.loads(r.stdout) if r.stdout.strip() else None

def row_with(s):
    """The (1-based) screen row showing `s`, or 0."""
    for i in range(1, t.rows + 1):
        if s in t.line(i):
            return i
    return 0

def popup_open():
    return "Go to an address, search, or run a command" in t.text()

u = None
try:
    # --- the box, its list and the mouse
    check("page loads", t.wait_text("termium test page", 40)); t.wait_idle(1.0, 15)
    check("page picture shown", len(t.placements) > 0)

    # Ctrl+L: the box opens with the current address selected, and Enter's row first.
    t.key("ctrl+l")
    check("Ctrl+L opens the popup", t.wait_for(popup_open, 5), t.text())
    t.wait_idle(0.5, 5)
    check("page pictures are taken away under it", t.wait_for(lambda: not t.placements, 3), t.placements)
    check("Enter's row: go to the current address", row_with(f"Go to {BASE}/page.html") > 0, t.text())
    r = row_with("› ")
    check("the address shows selected in the box", r > 0 and BASE in t.line(r), t.text())
    check("actions are listed with their shortcuts", row_with("New tab") and "Ctrl+T" in t.line(row_with("New tab")), t.text())
    check("the list counts every action", "/41 " in t.text(), t.text())
    t.shot(os.path.join(OUT, "palette-open.png"))

    # Typing filters; Enter on the default row searches/goes, never runs an action by surprise.
    t.type("split")
    check("typing filters to matching actions", t.wait_for(lambda: row_with("Split down") and not row_with("Reload"), 3), t.text())
    check("search row first", row_with("Search for split") and row_with("Search for split") < row_with("Split right"), t.text())
    t.shot(os.path.join(OUT, "palette-filter.png"))
    # Down, Enter: split right.
    t.key("down"); t.key("enter")
    check("Down + Enter runs the action (split right; new pane asks for its address)",
          t.wait_for(lambda: popup_open() and t.line(row_with("› ")).strip() == "›" and "⊞2" in t.line(1), 8), t.text())
    t.type(f"{BASE}/page.html?second=1"); t.key("enter")
    check("Enter navigates the new pane", t.wait_for(lambda: not popup_open(), 5), t.text())
    time.sleep(2)
    tabs = ctl("tabs") or []
    check("the split made a second pane in the tab", len(tabs) == 2 and any("second=1" in x.get("url", "") for x in tabs), tabs)
    check("pages painted again after the popup closes", t.wait_for(lambda: len(t.frame_placements()) >= 2, 8), t.placements)

    # Esc closes, nothing done.
    t.key("ctrl+l"); t.wait_for(popup_open, 3)
    t.key("escape")
    check("Esc closes", t.wait_for(lambda: not popup_open(), 3))
    check("pages come back after Esc", t.wait_for(lambda: len(t.frame_placements()) >= 2, 8), t.placements)

    # ">" lists actions only; Enter runs the first.
    t.key("ctrl+l"); t.wait_for(popup_open, 3); t.type(">zoom in")
    check("'>' lists actions only, no search row", t.wait_for(lambda: row_with("Zoom in") and not row_with("Search for"), 3), t.text())
    t.key("enter")
    check("Enter runs 'Zoom in'", t.wait_for(lambda: "110%" in t.line(2), 5), t.line(2))
    t.key("alt+0"); time.sleep(0.5)

    # Mouse: a click on a row runs it.
    t.key("ctrl+l"); t.wait_for(popup_open, 3); t.type(">sidebar"); time.sleep(0.4)
    r = row_with("Toggle sidebar")
    col = t.line(r).find("Toggle sidebar") + 3
    had_sidebar = t.line(1).startswith(" termium")
    t.click_cell(col, r)
    check("a click on a row runs it (sidebar toggled)",
          t.wait_for(lambda: not popup_open() and t.line(1).startswith(" termium") != had_sidebar, 5), (t.line(1), t.text()))
    # A click outside the box closes it.
    t.key("ctrl+l"); t.wait_for(popup_open, 3); time.sleep(0.3)
    t.click_cell(2, t.rows - 1)
    check("a click outside closes it", t.wait_for(lambda: not popup_open(), 3))

    # Typed address, history and tabs.
    t.key("ctrl+l"); t.wait_for(popup_open, 3); t.type(f"{BASE}/page.html?third=1"); t.key("enter")
    check("typed address + Enter navigates", t.wait_for(lambda: "third=1" in t.line(2), 8), t.line(2))
    time.sleep(1.5)
    t.key("ctrl+l"); t.wait_for(popup_open, 3); t.type("page.html")
    check("a page seen before (and gone) is offered from history",
          t.wait_for(lambda: any("↺" in t.line(i) for i in range(1, t.rows + 1)), 3), t.text())
    t.key("escape"); time.sleep(0.3)
    t.key("ctrl+t"); t.wait_for(popup_open, 5); t.type(f"{BASE}/anim.html"); t.key("enter")
    time.sleep(2)
    t.key("ctrl+l"); t.wait_for(popup_open, 3); t.type("third")
    check("another tab is offered, with its shortcut", t.wait_for(lambda: row_with("Ctrl+B 1") > 0, 3), t.text())
    t.shot(os.path.join(OUT, "palette-tab.png"))
    t.key("down"); t.key("enter"); time.sleep(1)
    check("choosing it switches to that tab", t.wait_for(lambda: "third=1" in t.line(2), 5), t.line(2))

    # A click runs the row as drawn, even if keys just changed the list.
    t.key("ctrl+l"); t.wait_for(popup_open, 3); t.type(">zoom"); t.wait_idle(0.4, 5)
    r = row_with("Zoom in"); col = t.line(r).find("Zoom in") + 3
    x, y = (col - 1) * t.cell_w + 5, (r - 1) * t.cell_h + 5
    t.write(f"\x1b[200~ out\x1b[201~\x1b[<0;{x + 1};{y + 1}M\x1b[<0;{x + 1};{y + 1}m")
    check("a click runs the row it landed on (Zoom in), not what the list became", t.wait_for(lambda: "110%" in t.line(2), 5), t.line(2))
    t.key("alt+0"); time.sleep(0.5)

    # The exact shortcut of an action picks it first.
    t.key("ctrl+l"); t.wait_for(popup_open, 3); t.type(">Ctrl+B X"); t.wait_idle(0.4, 5)
    check("'Ctrl+B X' lists Close tab first", t.wait_for(lambda: row_with("Close tab") and (not row_with("Close pane") or row_with("Close tab") < row_with("Close pane")), 3), t.text())
    t.key("escape"); time.sleep(0.3)
    t.key("ctrl+l"); t.wait_for(popup_open, 3); t.type(">^b X"); t.wait_idle(0.4, 5)
    check("...so does '^b X', the short form", t.wait_for(lambda: row_with("Close tab") and "Ctrl+B X" in t.line(row_with("Close tab")) and (not row_with("Close pane") or row_with("Close tab") < row_with("Close pane")), 3), t.text())
    t.key("escape"); time.sleep(0.3)

    t.key("ctrl+l"); t.wait_for(popup_open, 3); t.type(">^b ^b"); t.wait_idle(0.4, 5)
    check("...and '^b ^b'", t.wait_for(lambda: row_with("Send Ctrl+B to the page"), 3), t.text())
    t.key("escape"); time.sleep(0.3)

    # A click on another tab while the box is open switches at once; a click on the address keeps the draft.
    t.key("ctrl+l"); t.wait_for(popup_open, 3); t.type("draft here"); t.wait_idle(0.4, 5)
    t.click_cell(t.line(2).find("draft here") + 2, 2)
    check("a click on the address keeps the box and its draft", t.wait_for(lambda: popup_open() and "draft here" in t.text(), 2), t.text())
    t.click_cell(t.line(1).find(" 2 ") + 2, 1)
    check("a click on another tab switches to it in one click", t.wait_for(lambda: not popup_open() and "anim" in t.line(2), 5), (t.line(1), t.line(2)))

    # Mouse input the popup takes never reaches the page under it.
    ctl("eval", "window.__ev = []; for (const k of ['pointerdown','mousedown','pointerup','mouseup','click']) addEventListener(k, () => __ev.push(k), true); 1")
    t.key("ctrl+l"); t.wait_for(popup_open, 3); t.wait_idle(0.4, 5)
    t.click_cell(t.cols - 3, t.rows - 2)
    check("a click outside closes the box", t.wait_for(lambda: not popup_open(), 3))
    time.sleep(0.8)
    ev = ctl("eval", "__ev")
    check("...and none of it reaches the page", ev == [] or (isinstance(ev, dict) and ev.get("value") == []), ev)
    t.key("ctrl+l"); t.wait_for(popup_open, 3); t.type(">zoom"); t.wait_idle(0.4, 5)
    r = row_with("Zoom in"); x, y = (t.line(r).find("Zoom in") + 2) * t.cell_w, (r - 1) * t.cell_h + 5
    t.write(f"\x1b[27u\x1b[<0;{x + 1};{y + 1}M\x1b[<0;{x + 1};{y + 1}m")
    time.sleep(1.0)
    ev = ctl("eval", "__ev")
    check("Esc and a click at once: the click doesn't reach the page either", ev == [] or (isinstance(ev, dict) and ev.get("value") == []), ev)
    check("...nor runs the row", "110%" not in t.line(2), t.line(2))

    # A button pressed just as the box closes (Esc and a press at once) keeps its release from the page.
    t.key("ctrl+l"); t.wait_for(popup_open, 3); t.wait_idle(0.4, 5)
    ctl("eval", "__ev.length = 0")
    x, y = (t.cols - 4) * t.cell_w, (t.rows - 3) * t.cell_h
    t.write(f"\x1b[27u\x1b[<0;{x + 1};{y + 1}M"); time.sleep(0.8); t.write(f"\x1b[<0;{x + 1};{y + 1}m"); time.sleep(0.8)
    ev = ctl("eval", "__ev")
    check("a press as it closes: its release doesn't reach the page", ev == [] or (isinstance(ev, dict) and ev.get("value") == []), ev)
    # A click that opens help: after Esc, the first click on the page works.
    t.key("ctrl+l"); t.wait_for(popup_open, 3); t.type(">keyboard"); t.wait_idle(0.4, 5)
    r = row_with("Keyboard shortcuts"); t.click_cell(t.line(r).find("Keyboard") + 2, r)
    check("a click on 'Keyboard shortcuts' opens help", t.wait_text("termium keys", 5), t.text())
    t.key("escape"); time.sleep(1.0)
    ctl("eval", "__ev.length = 0")
    t.click_cell(t.cols - 4, t.rows - 3); time.sleep(0.8)
    ev = ctl("eval", "__ev")
    got = ev if isinstance(ev, list) else (ev or {}).get("value")
    check("after help closes, the first click reaches the page", isinstance(got, list) and "click" in got, ev)

    # '>' lists tabs too (Ctrl+B 1-9).
    t.key("ctrl+l"); t.wait_for(popup_open, 3); t.type(">Ctrl+B 1"); t.wait_idle(0.4, 5)
    r = row_with("▣ ")
    check("'>Ctrl+B 1' offers tab 1", r > 0 and "Ctrl+B 1" in t.line(r), t.text())
    t.key("escape"); time.sleep(0.3)

    # Paste goes into the box.
    t.key("ctrl+l"); t.wait_for(popup_open, 3); t.paste(">reset zoom")
    check("a paste lands in the box", t.wait_for(lambda: row_with("Reset zoom") and not row_with("Split right"), 3), t.text())
    t.key("escape")

    # --- pages changing while the box is open, panes, resizing, held keys and buttons
    u = Term(["bun", os.path.join(ROOT, "src/main.ts"), "-s", "pr8-more", "--incognito", f"{BASE}/page.html?one"], cwd=ROOT)
    def uctl(*args):
        r = subprocess.run(["bun", os.path.join(ROOT, "src/main.ts"), "ctl", "-s", "pr8-more", *args, "--json"], cwd=ROOT,
                           env=dict(os.environ, XDG_RUNTIME_DIR=u.runtime_dir), capture_output=True, text=True, timeout=60)
        return json.loads(r.stdout) if r.stdout.strip() else None
    def value(expr):
        v = uctl("eval", expr)
        return v.get("value") if isinstance(v, dict) else v
    uopen = lambda: "Go to an address, search, or run a command" in u.text()
    def box(text=""):
        u.key("ctrl+l"); u.wait_for(uopen, 5); u.type(text); u.wait_idle(0.3, 5)
    def go(q):
        box(f"{BASE}/{q}"); u.key("enter"); u.wait_for(lambda: q in u.line(2) and not uopen(), 10); time.sleep(1)
    def row_of(s):
        return next(i for i in range(1, u.rows + 1) if s in u.line(i))
    def rows(icon):
        return [l for l in u.screen.display if f" {icon} " in l]
    check("second session loads", u.wait_text("termium test page", 40)); u.wait_idle(0.8, 10)

    # Find, from the palette: its bar takes the keys, and Ctrl+L from it opens the box again.
    box(">find in"); u.key("enter")
    check("'Find in page' opens the find bar", u.wait_for(lambda: not uopen() and "Find" in u.line(2), 4), u.line(2))
    u.type("test"); time.sleep(0.5); box()
    check("Ctrl+L from the find bar opens the box", uopen(), u.text())
    u.key("escape"); time.sleep(0.4)

    # A page that changes its #fragment is one page in the history; a route is its own.
    value("for (let i = 0; i < 12; i++) location.hash = 'part' + i; 1"); time.sleep(0.5)
    go("page.html?two"); go("page.html?three")
    box("page.html")
    check("history: one row per page, not per #fragment", len(rows("↺")) == 2 and "#part11" in u.text(), rows("↺"))
    u.key("escape"); time.sleep(0.3)
    value("location.hash = 'inbox/1'; setTimeout(() => location.hash = 'sent/1', 300); 1"); time.sleep(1); go("anim.html")
    box("page.html?three")
    check("...but fragments that are routes are pages of their own", len(rows("↺")) == 3, rows("↺"))
    u.key("escape"); time.sleep(0.3)
    go("page.html?three")

    # The highlight stays on its entry when the list changes under it: Enter opens what's shown picked.
    # (The page goes elsewhere by itself, so "?three" joins the history above the others.)
    value(f"setTimeout(() => {{ location.href = '{BASE}/page.html?four'; }}, 2500); 1")
    box("page.html?"); n = len(rows("↺")); u.key("down"); time.sleep(0.4)
    check("Down picks the latest page seen", f"2/{n + 1} " in u.text() and "sent/1" in rows("↺")[0], u.text())
    check("...another joins above it", u.wait_for(lambda: len(rows("↺")) == n + 1, 10), rows("↺"))
    u.key("enter")
    check("...and Enter opens the one picked", u.wait_for(lambda: "sent/1" in u.line(2), 6), u.line(2))
    go("page.html?two")
    time.sleep(1)

    # Another pane of this tab is offered; choosing it focuses it.
    u.key("ctrl+b"); u.key("v"); u.wait_for(lambda: "⊞2" in u.line(1) and uopen(), 8)
    u.type(f"{BASE}/anim.html"); u.key("enter"); u.wait_for(lambda: "anim.html" in u.line(2), 8); time.sleep(1)
    box("?two")
    check("the other pane of this tab is offered", any("in this tab" in l for l in rows("▣")), u.text())
    u.key("down"); u.key("enter")
    check("choosing it focuses that pane", u.wait_for(lambda: "?two" in u.line(2) and not uopen(), 5), u.line(2))

    # Resizing with the box open shows the panes; the box comes back after.
    u.wait_for(lambda: len(u.frame_placements()) >= 2, 5)
    box("a draft"); u.key("ctrl+b"); u.key("r")
    check("Ctrl+B r with the box open shows the panes", u.wait_for(lambda: len(u.frame_placements()) >= 2 and not uopen(), 5), u.placements)
    before = sorted(p[2] for p in u.frame_placements().values())
    u.key("l"); u.key("l")
    check("...resizing them", u.wait_for(lambda: len(u.frame_placements()) >= 2 and sorted(p[2] for p in u.frame_placements().values()) != before, 5), u.placements)
    u.key("escape")
    check("...and the box is back after, draft intact", u.wait_for(lambda: uopen() and "a draft" in u.text(), 5), u.text())
    picking = lambda: u.line(2).rstrip(" ≡").endswith("SPACES")  # the mode's label, at the end of the line (before ≡)
    u.key("ctrl+b"); u.key("w")
    check("Ctrl+B w with the box open picks a space", u.wait_for(picking, 3), u.line(2))
    u.click_cell(u.cols - 3, u.rows - 2)
    check("a click on the page area closes the box and ends the mode", u.wait_for(lambda: not uopen() and not picking(), 3), u.line(2))

    # A button held on the page when the box opens is released on that page, whatever else is pressed.
    value("window.__b = []; for (const k of ['mousedown', 'mouseup', 'mousemove']) addEventListener(k, (e) => __b.push([k, e.button, e.buttons]), true); 1")
    x, y = 300, 700
    seq = lambda b, up: u.write(f"\x1b[<{b};{x + 1};{y + 1}{'m' if up else 'M'}")
    seq(0, False); time.sleep(0.3); u.key("ctrl+l"); u.wait_for(uopen, 5); u.wait_idle(0.3, 5)
    seq(2, False); time.sleep(0.2); seq(0, True); time.sleep(0.2); seq(2, True); time.sleep(0.5)
    got = [e[:2] for e in value("__b") or [] if e[0] != "mousemove"]
    check("a page's button is let go though another closed the box meanwhile", got == [["mousedown", 0], ["mouseup", 0]], got)
    # A release that never came doesn't leave the mouse dead.
    box(); seq(0, False); time.sleep(0.5); value("__b.length = 0; 1")
    seq(35, False); u.click(x, y); time.sleep(0.6)
    got = [e[:2] for e in value("__b") or [] if e[0] != "mousemove"]
    check("after a lost release, the next click works", got == [["mousedown", 0], ["mouseup", 0]], got)

    # Enter held down on "New tab" doesn't close the new tab's own box.
    box(">new tab"); u.write("\x1b[13;1:1u"); time.sleep(1.5); u.write("\x1b[13;1:2u\x1b[13;1:2u\x1b[13;1:3u"); time.sleep(0.6)
    check("Enter held on 'New tab' leaves the new tab's box open", uopen() and " 2 " in u.line(1), u.text())
    # ...nor answers "Leave this page?", nor presses Enter on the page.
    go("page.html?guarded")
    held = lambda: (u.write("\x1b[13;1:1u"), time.sleep(0.8), u.write("\x1b[13;1:2u\x1b[13;1:2u\x1b[13;1:3u"), time.sleep(0.8))
    value("document.getElementById('btn').focus(); window.__k = []; addEventListener('keydown', (e) => __k.push(e.key), true); 1")
    box(">zoom in"); held()
    check("Enter held on 'Zoom in' doesn't reach the page", "110%" in u.line(2) and value("__k") == [], (u.line(2), value("__k")))
    u.key("enter"); time.sleep(0.5)
    check("...the next Enter does", value("__k") == ["Enter"], value("__k"))
    inp = value("(() => { const r = document.getElementById('guard').getBoundingClientRect(); return [r.x + 10, r.y + r.height / 2]; })()")
    u.click(220 + int(inp[0] * 1.1), 40 + int(inp[1] * 1.1)); time.sleep(0.3); u.type("draft"); time.sleep(0.5)
    box(">close pane"); held()
    check("Enter held on 'Close pane' leaves \"Leave this page?\" to be answered", "Leave this page?" in u.line(2) and " 2 " in u.line(1), (u.line(1), u.line(2)))
    u.key("escape"); time.sleep(0.5)
    # (tmux and older terminals send a held key as so many presses.)
    box(">close pane"); u.write("\r"); time.sleep(0.5)
    for _ in range(8): u.write("\r"); time.sleep(0.04)
    time.sleep(0.5)
    check("...nor in a terminal that doesn't tell repeats apart", "Leave this page?" in u.line(2) and " 2 " in u.line(1), (u.line(1), u.line(2)))
    u.write("\r")
    check("...and a new Enter answers it", u.wait_for(lambda: " 2 " not in u.line(1), 6), u.line(1))
    # An Enter held since before the box came back doesn't submit its draft.
    box("a draft"); u.key("ctrl+b"); u.key("r"); time.sleep(0.4)
    u.write("\x1b[13;1:1u"); time.sleep(0.6); u.write("\x1b[13;1:2u\x1b[13;1:2u\x1b[13;1:3u"); time.sleep(0.5)
    check("Enter held to end resizing keeps the box and its draft", uopen() and "a draft" in u.text(), u.text())
    u.key("escape"); time.sleep(0.3)
    # A double-click runs one row, though the first click opens another box in its place.
    box(">split"); r = row_of("Split right"); c = u.line(r).find("Split right") + 3; tabs = len(uctl("tabs"))
    u.click_cell(c, r); time.sleep(0.12); u.click_cell(c, r); time.sleep(1.5)
    check("a double-click on 'Split right' splits once and does nothing else", len(uctl("tabs")) == tabs + 1 and uopen(), (len(uctl("tabs")), tabs, u.text()))
    u.key("escape"); time.sleep(0.3)
    # No room for the box at all: the address line takes the text.
    u.resize(60, 2); time.sleep(0.6); box("tiny")
    check("two rows: the address line shows the text", "tiny" in u.line(2) and "›" not in u.text(), u.text())
    u.key("escape")
finally:
    t.close()
    if u:
        u.close()
    srv.terminate()
    shutil.rmtree(profile, ignore_errors=True)

print(f"\n{len(failures)} failure(s)" + (f": {failures}" if failures else ""), f"\nshots in {OUT}")
sys.exit(1 if failures else 0)
