#!/usr/bin/env python3
"""The address row as a status line (#15): where a hovered link goes, and a
chrome control's action and keybind after a pause. Real termium + real
headless Helium in a PTY, driven with SGR mouse motion.

Usage: python3 tests/status.py [outdir]
"""
import os, shutil, socket, subprocess, sys, tempfile, time
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "scripts"))
from drive import Term

OUT = sys.argv[1] if len(sys.argv) > 1 else tempfile.mkdtemp(prefix="termium-status-")
os.makedirs(OUT, exist_ok=True)
root = tempfile.mkdtemp(prefix="termium-status-run-")
profile = os.path.join(root, "profile")
ENV = {k: os.path.join(root, k.lower()) for k in ("XDG_RUNTIME_DIR", "XDG_DATA_HOME", "XDG_STATE_HOME")}
for d in ENV.values():
    os.makedirs(d, mode=0o700)
MAIN = ["bun", os.path.join(ROOT, "src/main.ts")]
SESSION = os.environ.get("STATUS_SESSION", "pr15-status")

with socket.socket() as sock:
    sock.bind(("127.0.0.1", 0)); PORT = sock.getsockname()[1]
PY = shutil.which("python3") or sys.executable
srv = subprocess.Popen([PY, "-m", "http.server", str(PORT), "--bind", "127.0.0.1",
                        "--directory", os.path.join(ROOT, "tests", "fixtures")],
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
# A second port: a same-site frame of another origin (same process, out of the page's reach).
with socket.socket() as sock:
    sock.bind(("127.0.0.1", 0)); ALT = sock.getsockname()[1]
srv2 = subprocess.Popen([PY, "-m", "http.server", str(ALT), "--bind", "127.0.0.1",
                         "--directory", os.path.join(ROOT, "tests", "fixtures")],
                        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
time.sleep(0.5)
URL = f"http://127.0.0.1:{PORT}/links.html?alt={ALT}"
HOST = f"127.0.0.1:{PORT}"
TEXT = "cdd6f4"  # Catppuccin Mocha text (bright)

failures = []
def check(name, cond, detail=""):
    print(("PASS " if cond else "FAIL ") + name + (f"  [{detail}]" if detail and not cond else ""))
    if not cond:
        failures.append(name)

def fg(t, col, row):
    with t.lock:
        return t.screen.buffer[row - 1][col - 1].fg

def move(t, col, row, settle=0.3):
    t.mouse((col - 1) * t.cell_w + t.cell_w // 2, (row - 1) * t.cell_h + t.cell_h // 2, action="move")
    time.sleep(settle)

try:
    t = Term(MAIN + ["-s", SESSION, "--profile", profile, URL], cols=140, rows=40, cwd=ROOT, env=ENV)
    check("page loads", t.wait_text("termium links", 40))
    t.wait_frames(1, 30); t.wait_idle(1.5)
    addr = t.line(2)
    check("address shows the page", f"{HOST}/links.html" in addr, addr)

    # The page: rows 3..40 (one pane, no header), each band 20% of it.
    top, bottom = 3, t.rows
    def band(frac):
        return top + int((bottom - top + 1) * frac)
    col = 80

    # A plain link: its target, host bright, path dim.
    move(t, col, band(0.1), 0.6)
    line = t.line(2)
    check("plain link shows its target", f"{HOST}/page.html?from=links" in line, line)
    h = line.find(HOST) + 1
    p = line.find("/page.html") + 1
    check("host bright", fg(t, h, 2) == TEXT, fg(t, h, 2))
    check("path dim", fg(t, p + 1, 2) not in (TEXT, "default"), fg(t, p + 1, 2))
    check("current address not shown meanwhile", "/links.html" not in line, line)
    t.shot(f"{OUT}/1-link-plain.png")

    # Off the link (onto plain text): the address comes back.
    move(t, col, band(0.5), 0.6)
    check("address restored off a link", f"{HOST}/links.html" in t.line(2), t.line(2))

    # A long link: cut at its end, the host stays in view.
    move(t, col, band(0.3), 0.6)
    line = t.line(2)
    check("long link: host shown", f"{HOST}/a/very/long/path" in line, line)
    check("long link: cut at its end (it fades out)", "/address/row" in line and "/row/end" not in line and fg(t, line.rindex("≡") - 3, 2) != fg(t, line.find("/a/very") + 2, 2), line)
    t.shot(f"{OUT}/2-link-long.png")
    time.sleep(2.5)  # its href changes (nothing repaints): the new one shows
    check("href changed under a still pointer", f"{HOST}/changed-href" in t.line(2), t.line(2))

    # A link inside an out-of-process (cross-site) iframe, then a same-site one.
    move(t, col, band(0.7), 0.8)
    check("link in a cross-site iframe", "example.org/inside/a/frame?x=1" in t.line(2), t.line(2))
    move(t, col, band(0.5), 0.6)
    check("restored after the iframe", f"{HOST}/links.html" in t.line(2), t.line(2))
    move(t, col, band(0.9), 0.8)
    check("link in a same-site iframe", "example.org/inside/a/frame?x=1" in t.line(2), t.line(2))

    # Straight from a link onto the chrome: the address comes back.
    move(t, col, band(0.1), 0.6)
    check("link again", "page.html?from=links" in t.line(2), t.line(2))
    move(t, 120, 1, 0.6)
    check("restored when the pointer leaves the page", f"{HOST}/links.html" in t.line(2), t.line(2))

    # A drag over the page that ends over a link: shown once the button is up.
    move(t, col, band(0.5), 0.4)
    y0, y1 = (band(0.5) - 1) * t.cell_h + 5, (band(0.1) - 1) * t.cell_h + 5
    t.mouse((col - 1) * t.cell_w, y0, action="press")
    for y in range(y0, y1, -40):
        t.mouse((col - 1) * t.cell_w, y, action="drag"); time.sleep(0.01)
    t.mouse((col - 1) * t.cell_w, y1, action="drag"); time.sleep(0.4)
    check("no lookup while a button is held", "from=links" not in t.line(2), t.line(2))
    t.mouse((col - 1) * t.cell_w, y1, action="release"); time.sleep(0.6)
    check("link under the pointer after the release", "page.html?from=links" in t.line(2), t.line(2))

    # A drag starting on a link: the link goes while the button is held.
    t.mouse((col - 1) * t.cell_w, y1, action="press")
    for y in range(y1, y0, 40):
        t.mouse((col - 1) * t.cell_w, y, action="drag"); time.sleep(0.01)
    time.sleep(0.4)
    check("link gone during a drag off it", "from=links" not in t.line(2), t.line(2))
    t.mouse((col - 1) * t.cell_w, y0, action="release"); time.sleep(0.4)
    move(t, col, band(0.1), 0.6)

    # Help opens over a hovered link; the pointer moves under it: no link once it closes.
    t.key("ctrl+b"); t.key("question"); time.sleep(0.5)
    check("no link under help", "from=links" not in t.line(2), t.line(2))
    move(t, col, band(0.5), 0.4)
    t.key("escape"); time.sleep(0.6)
    check("no stale link after help", "from=links" not in t.line(2) and f"{HOST}/links.html" in t.line(2), t.line(2))

    # The page scrolls under a still pointer (End): what's under it now is shown.
    move(t, col, band(0.1), 0.6)
    check("plain link before scrolling", "page.html?from=links" in t.line(2), t.line(2))
    t.key("end"); time.sleep(1.0)
    check("scrolled under a still pointer: the new link", "example.org/inside/a/frame?x=1" in t.line(2), t.line(2))
    # (Now, top to bottom: cross-site frame, same-site frame, other-port frame, scaled frame, vanishing link.)
    move(t, col, band(0.5), 0.8)
    check("link in a same-site frame of another origin", "example.org/inside/a/frame?x=1" in t.line(2), t.line(2))
    move(t, col, band(0.62), 0.8)
    check("scaled frame: its top link", "example.org/top" in t.line(2), t.line(2))
    move(t, col, band(0.77), 0.8)
    check("scaled frame: its bottom link", "example.org/bottom" in t.line(2), t.line(2))
    move(t, col, band(0.9), 0.5)
    check("link that will go away", "/vanish-target" in t.line(2), t.line(2))
    time.sleep(1.2)
    check("gone from under a still pointer: address back", "vanish" not in t.line(2) and f"{HOST}/links.html" in t.line(2), t.line(2))
    t.key("home"); time.sleep(0.8)

    # Chrome controls: nothing at first, the action and keybind after the pause.
    def hint_after(col_, row_, want, name):
        move(t, 120, 1, 0.8)  # over nothing; the hint goes and the warm-up ends
        move(t, col_, row_, 0.15)
        early = want in t.line(2)
        time.sleep(0.6)
        line = t.line(2)
        check(f"{name}: no hint before the pause", not early, line)
        check(f"{name}: '{want}' after it", want in line, line)
        check(f"{name}: address still shown", "http://127.0.0.1" in line, line)
        return line

    back = t.line(2).find("←") + 1
    hint_after(back, 2, "Back · right-click for history  Alt+←", "back")
    t.shot(f"{OUT}/3-hint-back.png")
    hint_after(back + 3, 2, "Forward · right-click for history  Alt+→", "forward")
    hint_after(back + 6, 2, "Reload page  ^R", "reload")
    hint_after(back + 20, 2, "Edit address  ^L", "address")
    tab = t.line(1).find(" 1 ") + 1
    hint_after(tab + 2, 1, "Go to tab 1 · middle-click closes  ^B 1", "tab")
    t.shot(f"{OUT}/4-hint-tab.png")
    plus = t.line(1).find(" + ") + 1
    hint_after(plus + 1, 1, "New tab  ^T", "new tab")
    hint_after(5, 3, "Go to space 1  ^B w 1", "sidebar space")
    newspace = next((r for r in range(3, t.rows) if "+ new space" in t.line(r)), -1)
    hint_after(5, newspace, "New space  ^B N", "new space")

    hint_after(t.line(1).find("×") + 1, 1, "Close tab  ^B X", "a tab's ×")
    hint_after(t.line(1).find("«") + 1, 1, "Hide sidebar  ^B b", "sidebar «")
    hint_after(5, t.rows, "Show all keys  ^B ?", "keys row")
    hint_after(t.line(2).find("≡") + 1, 2, "Menu of every action and its keys", "≡")

    # A menu opened over a control: its hint goes, and nothing under the menu gives one.
    t.click_cell(t.line(2).find("≡") + 1, 2); time.sleep(0.6)
    check("≡ menu open", "Edit address" in t.text())
    check("no hint under a menu", "Menu of every" not in t.line(2), t.line(2))
    move(t, back + 6, 2, 0.8)
    check("no hint for a control while a menu is open", "Reload page" not in t.line(2), t.line(2))
    t.key("escape"); time.sleep(0.4)
    # A link's right-click menu, likewise.
    move(t, col, band(0.1), 0.6)
    t.click((col - 1) * t.cell_w + 5, (band(0.1) - 1) * t.cell_h + 5, button=2)
    check("right-click menu on a link", t.wait_text("Copy link address", 5))
    check("no link under a menu", "from=links" not in t.line(2), t.line(2))
    t.key("escape"); time.sleep(0.4)
    # The popup address bar over a link.
    move(t, col, band(0.5), 0.3); move(t, col, band(0.1), 0.6)
    t.key("ctrl+l"); time.sleep(0.6)
    move(t, col, band(0.5), 0.3)
    t.key("escape"); time.sleep(0.8)
    check("no stale link after the popup", "from=links" not in t.line(2) and f"{HOST}/links.html" in t.line(2), t.line(2))

    # Moving along the tabs once a hint shows: the next one's comes at once.
    move(t, tab + 2, 1, 0.8)
    with t.lock:
        n = len(t.raw)
    move(t, plus + 1, 1, 0.15)
    check("next control's hint at once", "New tab  ^T" in t.line(2), t.line(2))
    with t.lock:
        w = bytes(t.raw[n:])
    check("a hint draws the address row, not the rest of the chrome", b"SPACES" not in w and len(w) < 1500, f"{len(w)} bytes")
    print(f"  bytes for the next hint: {len(w)}")
    # The row drawn on its own still takes clicks, and the sidebar beside it too.
    t.click_cell(t.line(2).find("≡") + 1, 2); time.sleep(0.5)
    check("≡ works after a hint", "Edit address" in t.text())
    t.key("escape"); time.sleep(0.4)

    # Off the chrome: the hint goes.
    move(t, col, band(0.5), 0.6)
    check("hint gone off the chrome", "^T" not in t.line(2) and f"{HOST}/links.html" in t.line(2), t.line(2))

    # A split: pane titles get theirs. The pointer rests over a link where the new pane comes.
    move(t, 120, band(0.1), 0.6)
    t.key("ctrl+b"); t.key("v"); time.sleep(0.5); t.type(URL); t.key("enter")
    t.wait_idle(1.5)
    check("new pane under a still pointer: its link", t.wait_for(lambda: "page.html?from=links" in t.line(2), 5), t.line(2))
    header = next((r for r in range(3, 6) if "termium links" in t.line(r)), -1)
    check("pane headers", header > 0, t.line(3))
    hint_after(60, header, "Focus pane · middle-click closes  ^B h", "pane title")

    hint_after(t.line(header).find("⊞") + 1, header, "Split pane  ^B v", "⊞")
    for arrow, want in (("←", "Split left"), ("↓", "Split down  ^B -"), ("→", "Split right  ^B v")):
        move(t, t.line(header).find(arrow) + 1, header, 0.6)
        check(f"split arrow {arrow}: '{want}'", want in t.line(2), t.line(2))
    hint_after(t.line(header).find("×") + 1, header, "Close pane  ^W", "pane ×")
    sep = t.line(20).find("│") + 1
    hint_after(sep, 10, "Drag to resize · double-click for 50/50  ^B r", "divider")
    move(t, sep, header + (t.rows - header + 1) // 2, 0.6)
    check("divider's =", "Make the panes equal" in t.line(2), t.line(2))
    move(t, col, band(0.5), 0.6)
    check("divider's hint gone off it", "Drag to resize" not in t.line(2) and "equal" not in t.line(2), t.line(2))

    # Stacked panes: the lower one's title is the divider.
    t.key("ctrl+b"); t.key("minus"); time.sleep(0.5); t.type(URL); t.key("enter"); t.wait_idle(1.5)
    low = next((r for r in range(header + 3, t.rows) if "termium links" in t.line(r)), -1)
    check("a stacked pane's title", low > 0)
    hint_after(t.line(low).rfind("termium links") + 3, low, "Focus pane · drag to resize  ^B h", "stacked pane's title")
    t.key("ctrl+w"); time.sleep(0.5); t.wait_idle(1.0)

    # Chromeless: no address row, so a bubble on the panes' last row, away from the pointer.
    t.key("ctrl+b"); t.key("shift+f"); time.sleep(3.2); t.wait_idle(0.8)  # (its hint covers the top row for 2.5 s)
    blank = t.line(t.rows)
    check("chromeless: nothing on the last row", "→" not in blank and HOST not in blank, blank)
    def crow(frac):  # the panes' content: row 2 to the last
        return 2 + int((t.rows - 1) * frac)
    move(t, 100, crow(0.1), 0.7)
    last = t.line(t.rows)
    check("chromeless: the link in a bubble", last.lstrip().startswith(f"→ http://{HOST}/page.html?from=links"), last)
    check("...that takes half the row at most", "│" in last and last.index("│") >= len(f" → http://{HOST}/page.html?from=links"), last)
    check("...and not the top row", HOST + "/page.html" not in t.line(1), t.line(1))
    t.shot(f"{OUT}/6-chromeless-link.png")
    move(t, 100, crow(0.5), 0.7)
    check("chromeless: gone off the link", "page.html" not in t.line(t.rows), t.line(t.rows))
    move(t, 100, 1, 0.8)
    check("chromeless: a pane title's hint", "Focus pane · middle-click closes  ^B h" in t.line(t.rows), t.line(t.rows))
    move(t, 100, crow(0.5), 0.7)
    move(t, 10, t.rows, 0.8)  # the last band's link, where the bubble would be
    last = t.line(t.rows)
    check("chromeless: on the right when the pointer is on the left of its row", last.find("→") >= t.cols // 2 and "example.org/inside" in last, last)
    move(t, 100, crow(0.5), 0.7)
    t.key("ctrl+b"); t.key("shift+f"); time.sleep(1.0); t.wait_idle(0.8)

    # Narrow: the keybind stays when the hint is cut.
    t.resize(70, 30); time.sleep(1.0); t.wait_idle(1.0)
    move(t, 60, 20, 0.6)
    back = t.line(2).find("←") + 1
    hint_after(back + 6, 2, "^R", "reload (narrow)")
    t.shot(f"{OUT}/5-hint-narrow.png")
    t.close()

    # Another leader, in the terminal's own light colors: the hints name it.
    LIGHT = {"fg": "4c4f69", "bg": "eff1f5", "ansi": {1: "d20f39", 2: "40a02b", 3: "df8e1d", 4: "1e66f5", 9: "fe640b", 10: "40a02b", 11: "4c4f69", 12: "7c7f93"}}
    subprocess.run(MAIN + ["kill", SESSION], env={**os.environ, **ENV}, capture_output=True)
    t = Term(MAIN + ["-s", SESSION, "--leader", "ctrl-space", "--profile", profile + "2", URL], cols=140, rows=40, cwd=ROOT, env=ENV, colors=LIGHT)
    check("light: page loads", t.wait_text("termium links", 40)); t.wait_frames(1, 30); t.wait_idle(1.5)
    move(t, t.line(1).find(" 1 ") + 3, 1, 0.8)
    check("light, other leader: a tab's hint", "Go to tab 1 · middle-click closes  ^Space 1" in t.line(2), t.line(2))
    move(t, col, band(0.1), 0.7)
    line = t.line(2)
    check("light: the link", f"{HOST}/page.html?from=links" in line, line)
    check("light: host in the text color, path not", fg(t, line.find(HOST) + 1, 2) == "4c4f69" != fg(t, line.find("/page.html") + 2, 2), line)
    t.shot(f"{OUT}/7-light.png")
    t.close()
finally:
    srv.terminate(); srv2.terminate()
    subprocess.run(MAIN + ["kill", SESSION], env={**os.environ, **ENV}, capture_output=True)
    shutil.rmtree(root, ignore_errors=True)

print(f"\nscreenshots: {OUT}")
if failures:
    print(f"{len(failures)} FAILED: {failures}")
    sys.exit(1)
print("all passed")
