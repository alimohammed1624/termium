#!/usr/bin/env python3
"""End-to-end check of mouse-only use (issue #14): real termium + real headless
Helium in a Ghostty-like PTY, driven only by clicks, right-clicks, the wheel
and drags.

Usage: python3 tests/mouse.py [outdir [part...]]    parts: main, tabs, narrow, overlap, bars, chromeless, placeholders, leader, update (default: all)
"""
import json, os, re, shutil, socket, subprocess, sys, tempfile, time
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "scripts"))
from drive import Term

OUT = sys.argv[1] if len(sys.argv) > 1 else tempfile.mkdtemp(prefix="termium-mouse-")
os.makedirs(OUT, exist_ok=True)
PARTS = sys.argv[2:] or ["main", "tabs", "narrow", "overlap", "bars", "chromeless", "placeholders", "leader", "update"]
profile = tempfile.mkdtemp(prefix="termium-mouse-profile-")
with socket.socket() as sock:
    sock.bind(("127.0.0.1", 0)); PORT = sock.getsockname()[1]
PY = shutil.which("python3") or sys.executable
srv = subprocess.Popen([PY, "-m", "http.server", str(PORT), "--bind", "127.0.0.1",
                        "--directory", os.path.join(ROOT, "tests", "fixtures")],
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
time.sleep(0.5)
BASE = f"http://127.0.0.1:{PORT}"

failures = []
def check(name, cond, detail=""):
    print(("PASS " if cond else "FAIL ") + name + (f"  [{detail}]" if detail and not cond else ""))
    if not cond: failures.append(name)

def evaluate(expr, match="menu.html"):
    r = subprocess.run(["bun", os.path.join(ROOT, "tests/support/cdp-eval.ts"), profile, expr], capture_output=True, text=True, timeout=20)
    return [p["value"] for p in json.loads(r.stdout or "[]") if match in p["url"]]

def find(text, row=None):
    """1-based (col, row) of the first cell showing `text` (on `row`, or anywhere)."""
    rows = [row] if row else range(1, t.rows + 1)
    for r in rows:
        i = t.line(r).find(text)
        if i >= 0:
            return i + 1, r
    return None

def click_text(text, row=None, button=0):
    at = find(text, row)
    assert at, f"{text!r} not on screen"
    t.click_cell(at[0], at[1], button)
    return at

def ctl(*args):  # the tabs part's session
    return subprocess.run(["bun", os.path.join(ROOT, "src/main.ts"), "ctl", "-s", "pr14-mouse-tabs", *args], cwd=ROOT, capture_output=True, text=True, timeout=30,
                          env=dict(os.environ, XDG_RUNTIME_DIR=t.runtime_dir)).stdout

try:
    if "main" in PARTS:
        t = Term(["bun", os.path.join(ROOT, "src/main.ts"), "-s", "pr14-mouse", "--profile", profile, f"{BASE}/menu.html"],
                 cols=160, rows=47, cwd=ROOT)
        try:
            t.wait_text("menu test", 25); t.wait_idle(0.8, 10); time.sleep(1)
            check("the active tab shows a close button", "×" in t.line(1), t.line(1))
            check("the address line ends with the ≡ button", t.line(2).rstrip().endswith("≡"), t.line(2))

            # The ≡ menu lists every action with its keys.
            t.click_cell(159, 2); time.sleep(0.6)
            check("≡ opens the menu", t.wait_text("Split right", 5))
            check("menu shows keybinds", find("^B v") is not None and find("Ctrl+T") is not None)
            t.shot(f"{OUT}/01-main-menu.png")
            # (Longer than the terminal, it scrolls: its last action is there too.)
            at = find("Split right")
            for down, seen in ((True, "Ctrl+Q"), (False, "Edit address")):
                for _ in range(20):
                    if find(seen) is not None:
                        break
                    t.scroll(at[0] * 10, at[1] * 20, down=down); time.sleep(0.15)
                check(f"menu {'scrolls down to Quit' if down else 'scrolls back up'}, with its keys", find(seen) is not None, t.text())
            click_text("Split right"); time.sleep(1.5)
            check("menu closed after choosing", find("Toggle sidebar") is None)
            t.key("escape"); time.sleep(0.3)  # (the new pane's address popup)
            check("Split right made a second pane (with a ×)", t.wait_for(lambda: t.line(3).count("×") == 2, 8), t.line(3))
            # The second pane's ×: the rightmost one in the header row.
            row3 = t.line(3)
            t.click_cell(row3.rfind("×") + 1, 3); time.sleep(1.5)
            check("the pane header × closes the pane", t.wait_for(lambda: "×" not in t.line(3), 8), t.line(3))

            # Right-click a tab: its menu; Duplicate.
            click_text("menu test", row=1, button=2); time.sleep(0.6)
            check("right-click on a tab opens its menu", t.wait_text("Duplicate", 5))
            check("tab menu shows keys", find("Close other tabs") is not None and find("^B X") is not None)
            t.shot(f"{OUT}/02-tab-menu.png")
            click_text("Duplicate"); time.sleep(2)
            check("Duplicate opens a second tab", t.wait_for(lambda: t.line(1).count("menu test") == 2, 10), t.line(1))

            # Drag the second tab onto the first: they swap.
            first, second = [i for i in range(len(t.line(1))) if t.line(1).startswith(" 1 ", i) or t.line(1).startswith(" 2 ", i)][:2]
            check("before the drag, the second tab is the active one", t.screen.buffer[0][second + 2].bold and not t.screen.buffer[0][first + 2].bold)
            t.mouse((second + 3) * 10 + 5, 10, 0, "press"); time.sleep(0.3)
            for x in range(second + 3, first + 1, -2):
                t.mouse(x * 10 + 5, 10, 0, "drag"); time.sleep(0.05)
            t.mouse((first + 2) * 10 + 5, 10, 0, "release"); time.sleep(0.8)
            bold = lambda col: t.screen.buffer[0][col + 2].bold
            check("dragging a tab reorders it (the dragged, active tab is first now)", bold(first) and not bold(second), t.line(1))

            # Right-click on a tab's ×: the tab's menu.
            click_text("×", row=1, button=2); time.sleep(0.6)
            check("right-click on a tab's × opens the tab menu", t.wait_text("Duplicate", 5))
            t.key("escape"); time.sleep(0.6)

            # The tab's ×.
            click_text("×", row=1); time.sleep(2)
            check("the tab × closes the tab", t.wait_for(lambda: t.line(1).count("menu test") == 1, 10), t.line(1))

            # Right-click on the page: termium's page menu, unless the page has its own.
            t.wait_idle(0.5, 5)
            t.click(220 + 400, 40 + 300, button=2); time.sleep(1)
            check("right-click on the page opens termium's page menu", t.wait_text("Copy page address", 5))
            t.shot(f"{OUT}/03-page-menu.png")
            click_text("Reload"); time.sleep(2); t.wait_idle(0.5, 5)
            t.click(220 + 400, 40 + 300, button=2); time.sleep(1)
            check("after Reload from the page menu, the next right-click opens it again", t.wait_text("Copy page address", 5))
            t.key("escape"); time.sleep(0.6)
            check("Escape closes the menu", find("Copy page address") is None)
            t.click(220 + 500, 40 + 100, button=2); time.sleep(1)
            check("right-click inside an iframe opens the page menu", t.wait_text("Copy page address", 5))
            t.key("escape"); time.sleep(0.6)
            t.click(220 + 60, 40 + 100, button=2); time.sleep(1.2)
            check("a page with its own context menu gets it (termium shows none)", find("Copy page address") is None and evaluate("window.own") == [1],
                  evaluate("window.own"))
            t.click(220 + 30, 40 + 28, button=2); time.sleep(1)
            check("right-click on a link offers to open it", t.wait_text("Open link in new tab", 5))
            t.click_cell(1 + 22 + 140, 40); time.sleep(0.6)  # outside the menu
            check("a click outside closes the menu", find("Open link in new tab") is None)

            # Closing it with a right-click: the page gets neither that click nor its release, and the old menu stays gone.
            evaluate("(() => { window.ups = 0; addEventListener('mouseup', () => window.ups++, true); return 1; })()")
            t.click(220 + 30, 40 + 28, button=2); time.sleep(1)
            t.click(220 + 900, 40 + 600, button=2); time.sleep(1.2)
            check("a right-click outside closes the menu, for good", find("Open link in new tab") is None and evaluate("window.ups") == [1],
                  evaluate("window.ups"))

            # A double-click on a menu's item: its second click isn't the page's.
            evaluate("(() => { window.downs = 0; addEventListener('mousedown', () => window.downs++, true); return 1; })()")
            t.click(220 + 400, 40 + 300, button=2); t.wait_text("Copy page address", 5)
            at = click_text("Copy page address"); time.sleep(0.08); t.click_cell(*at); time.sleep(1)
            check("a double-click on a menu's item doesn't click the page under it", evaluate("window.downs") == [1], evaluate("window.downs"))

            # A page's confirm(): clickable answers.
            t.click(220 + 35, 40 + 210); time.sleep(1)
            check("dialog shows its buttons", t.wait_text("Cancel  Esc", 5), t.line(2))
            t.shot(f"{OUT}/04-dialog.png")
            click_text("Cancel  Esc", row=2); time.sleep(1)
            check("clicking Cancel answers the dialog", evaluate("window.answer") == [False], evaluate("window.answer"))
            t.click(220 + 35, 40 + 210); time.sleep(1); t.wait_text("OK  Enter", 5)
            at = click_text("OK  Enter", row=2); time.sleep(0.08); t.click_cell(*at); time.sleep(1)
            check("clicking OK answers the dialog", evaluate("window.answer") == [True], evaluate("window.answer"))
            check("...and a double-click there doesn't open the address popup", find("Go to an address") is None)

        finally:
            t.close()

    if "tabs" in PARTS:
        shutil.rmtree(profile, ignore_errors=True); os.makedirs(profile)
        t = Term(["bun", os.path.join(ROOT, "src/main.ts"), "-s", "pr14-mouse-tabs", "--profile", profile, f"{BASE}/menu.html"],
                 cols=160, rows=45, cwd=ROOT)
        try:
            t.wait_text("menu test", 25); t.wait_idle(0.8, 10); time.sleep(1)
            # Many tabs: the wheel and the ‹ › arrows scroll the tab bar.
            for _ in range(10):
                click_text(" + ", row=1); time.sleep(0.4); t.key("escape"); time.sleep(0.2)
            time.sleep(1)
            before = t.line(1)
            check("tabs overflow (‹ shown)", "‹" in before, before)
            t.scroll(400, 10, down=False, n=3); time.sleep(0.6)
            check("the wheel scrolls the tab bar", t.line(1) != before and " 1 " in t.line(1), t.line(1))
            click_text("›", row=1); time.sleep(0.6)
            check("› scrolls the tab bar", " 1 " not in t.line(1)[:30], t.line(1))
            click_text("‹", row=1); time.sleep(0.6)
            check("‹ scrolls the tab bar back", " 1 " in t.line(1), t.line(1))

            # A tab closed while it's being dragged: the drag ends, termium carries on.
            at = find(" 2 ", row=1)
            t.mouse(at[0] * 10 + 15, 10, 0, "press"); time.sleep(0.4)
            t.key("ctrl+w"); time.sleep(1.5)
            for x in range(at[0] + 2, 24, -3):
                t.mouse(x * 10, 10, 0, "drag"); time.sleep(0.05)
            t.mouse(250, 10, 0, "release"); time.sleep(0.8)
            check("closing the dragged tab mid-drag doesn't end termium", os.waitpid(t.pid, os.WNOHANG)[0] == 0 and "New Tab" in t.line(1), t.line(1))

            # Spaces: right-click menu; rename.
            click_text("space 1", button=2); time.sleep(0.6)
            check("right-click on a space opens its menu", t.wait_text("Rename space", 5))
            click_text("Rename space"); time.sleep(0.6)
            check("Rename space opens the rename prompt", t.wait_text("Rename space:", 5), t.line(2))
            t.key("escape"); time.sleep(0.4)

            # The sidebar's « hides it; the ≡ menu shows it again; the hint opens the keys.
            t.click_cell(21, 1); time.sleep(0.8)
            check("« hides the sidebar", t.wait_for(lambda: not t.line(1).startswith(" termium"), 5), t.line(1))
            t.click_cell(159, 2); time.sleep(0.6); click_text("Toggle sidebar"); time.sleep(0.8)
            check("≡ → Toggle sidebar shows it", t.wait_for(lambda: t.line(1).startswith(" termium"), 5), t.line(1))
            click_text("^B ? for keys", row=t.rows); time.sleep(0.8)
            check("the ^B ? hint opens the keys", t.wait_text("termium keys", 5))
            t.click_cell(80, 20); time.sleep(0.6)

            # A click on a tab in an overflowing bar only selects it: the bar stays put under the held button.
            for _ in range(4):
                click_text(" + ", row=1); time.sleep(0.4); t.key("escape"); time.sleep(0.2)
            time.sleep(0.8)
            order = lambda: [x["id"] for x in json.loads(ctl("tabs", "--json"))]
            before = order()
            at = re.search(r" (\d+) New Tab", t.line(1))
            x = (at.start() + 4) * 10
            t.mouse(x, 10, 0, "press"); time.sleep(0.6)
            t.mouse(x + 2, 10, 0, "drag"); time.sleep(0.2); t.mouse(x + 2, 10, 0, "release"); time.sleep(0.8)
            check("a click on a tab with a slight move doesn't reorder the tabs", len(before) > 8 and order() == before, (before, order()))
            # A press whose release never came: plain motion doesn't drag.
            at = [m.start() for m in re.finditer(r" \d+ New Tab", t.line(1))]
            t.mouse((at[1] + 4) * 10, 10, 0, "press"); time.sleep(0.5)
            before = order()
            t.mouse((at[0] + 4) * 10, 10, 3, "drag"); time.sleep(0.2); t.mouse((at[0] + 2) * 10, 10, 3, "drag"); time.sleep(0.6)
            check("motion with no button down doesn't drag a tab", order() == before, (before, order()))
            # An open menu: the person is busy, an agent's new tab opens in the background.
            time.sleep(2)
            t.click_cell(159, 2); time.sleep(2.5)
            ctl("open", "--new-tab", f"{BASE}/page.html"); time.sleep(0.8)
            check("an agent's new tab leaves an open menu alone", find("Reload, bypassing the cache") is not None)
        finally:
            t.close()

    if "narrow" in PARTS:
        shutil.rmtree(profile, ignore_errors=True); os.makedirs(profile)
        t = Term(["bun", os.path.join(ROOT, "src/main.ts"), "-s", "pr14-mouse-nr", "--profile", profile, f"{BASE}/menu.html"],
                 cols=80, rows=24, cwd=ROOT)
        try:
            t.wait_text("menu test", 25); t.wait_idle(0.8, 10); time.sleep(1)
            # An SVG link (its href isn't a string) opens like any other.
            t.click(220 + 320, 40 + 40, button=2); time.sleep(1)
            check("right-click on an SVG link offers to open it", t.wait_text("Open link in new tab", 5))
            click_text("Open link in new tab"); time.sleep(1.5)
            check("...and opens it", t.wait_for(lambda: evaluate("1", "svg=1") == [1], 10) and "2" in t.line(1))
            t.key("ctrl+w"); time.sleep(1.5)
            # prompt(): question, answer and buttons share the line; OK is OK at any width.
            t.click(220 + 120, 40 + 210); time.sleep(1)
            check("prompt(): the question and the answer show beside the buttons", "your name" in t.line(2) and "bob" in t.line(2) and "Cancel" in t.line(2), t.line(2))
            click_text(" OK", row=2); time.sleep(0.8)
            check("prompt(): clicking OK answers with the text", evaluate("window.answer") == ["bob"], evaluate("window.answer"))
            t.click(220 + 120, 40 + 210); time.sleep(0.8)
            t.resize(24, 20); time.sleep(1.2)
            check("prompt() in 24 columns: question and answer still show", "bob" in t.line(2) and "Wh" in t.line(2), t.line(2))
            t.key("enter"); time.sleep(0.6)
            t.resize(80, 24); time.sleep(1.2)
            # The file prompt.
            t.click(220 + 50, 40 + 270); time.sleep(1.2)
            check("the file prompt has buttons", t.wait_text("Upload file", 5) and "Cancel" in t.line(2), t.line(2))
            click_text("Cancel", row=2); time.sleep(0.8)
            check("clicking Cancel cancels the file prompt", "Upload" not in t.line(2) and evaluate("window.cancelled") == [True], evaluate("window.cancelled"))
            # Rename a space with the mouse finishing it.
            t.click_cell(79, 2); time.sleep(0.6); t.scroll(700, 200, down=True, n=18); time.sleep(0.5)
            click_text("Rename space"); time.sleep(0.6); t.type("work"); time.sleep(0.3); click_text(" OK", row=2); time.sleep(0.6)
            check("clicking OK renames the space", find("work", 3) is not None, t.line(3))
            # A menu's items take only the left button (Back/Forward and the middle one don't choose).
            click_text("menu test", row=1, button=2); time.sleep(0.6)
            at = click_text("Duplicate", button=1); t.click_cell(at[0], at[1], 128); time.sleep(0.8)
            check("the middle and Back buttons don't choose from a menu", find("Duplicate") is not None and " 2 " not in t.line(1), t.line(1))
            t.key("escape"); time.sleep(0.4)
            # A password field's text isn't offered for copying.
            t.click(220 + 340, 40 + 270); t.mouse(220 + 340, 40 + 270, 0); time.sleep(0.6)
            t.click(220 + 340, 40 + 270, button=2); time.sleep(1)
            check("no Copy for a password", t.wait_text("Copy page address", 5) and not any("Ctrl+C" in t.line(r) for r in range(1, 25)))
            t.key("escape"); time.sleep(0.4)
            # A page blocked on a dialog isn't reloaded from its tab's menu (Ctrl+R doesn't either).
            evaluate("(() => { window.kept = 1; return 1; })()")
            t.click(220 + 200, 40 + 210); time.sleep(0.8)
            click_text("menu test", row=1, button=2); time.sleep(0.6); click_text("Reload"); time.sleep(0.8)
            t.key("escape"); time.sleep(0.4); click_text(" OK", row=2); time.sleep(0.8)
            check("a page blocked on a dialog isn't reloaded from the tab menu", evaluate("window.kept") == [1], evaluate("window.kept"))
            # Very narrow: the buttons stay on their line.
            t.click(220 + 35, 40 + 210); time.sleep(0.8); t.resize(12, 20); time.sleep(1.2)
            check("confirm() in 12 columns: the buttons stay on their line", "OK" in t.line(2) and not t.line(3).strip(), (t.line(2), t.line(3)))
            click_text("OK", row=2); time.sleep(0.6); t.resize(80, 24); time.sleep(1.2)
            check("...and OK answers", evaluate("window.answer") == [True], evaluate("window.answer"))
            # Unsaved changes: the question itself always shows.
            t.click(220 + 300, 40 + 300); t.key("a"); time.sleep(0.3)
            evaluate("(() => { addEventListener('beforeunload', (e) => e.preventDefault()); return 1; })()")
            t.click(220 + 300, 40 + 300); time.sleep(0.3); t.key("ctrl+q"); time.sleep(1.2)
            check("the quit question shows whole beside its buttons", "Quit anyway?" in t.line(2) and "Yes" in t.line(2) and "No" in t.line(2), t.line(2))
            click_text(" No", row=2); time.sleep(0.5)
            check("clicking No stays", "Quit anyway?" not in t.line(2) and t.alive)
        finally:
            t.close()

    if "overlap" in PARTS:
        shutil.rmtree(profile, ignore_errors=True); os.makedirs(profile)
        t = Term(["bun", os.path.join(ROOT, "src/main.ts"), "-s", "pr14-mouse-ov", "--profile", profile, f"{BASE}/menu.html"],
                 cols=120, rows=40, cwd=ROOT)
        try:
            t.wait_text("menu test", 25); t.wait_idle(0.8, 10); time.sleep(1)
            # A dialog that comes up while a menu is open: the menu makes way for it.
            evaluate("(() => { setTimeout(() => { window.answer = confirm('Came late?'); }, 2000); return 1; })()")
            click_text("menu test", row=1, button=2)
            check("the tab menu opens", t.wait_text("Duplicate", 5))
            check("a dialog coming up closes the menu over it", t.wait_text("Came late?", 5) and find("Duplicate") is None, t.line(2))
            t.key("enter"); time.sleep(0.6)
            check("...and Enter answers it", evaluate("window.answer") == [True], evaluate("window.answer"))
            # Quitting with a menu open, unsaved changes: the question is what shows and answers.
            t.click(220 + 300, 40 + 340); t.key("a"); time.sleep(0.3)
            evaluate("(() => { window.guard = (e) => e.preventDefault(); addEventListener('beforeunload', guard); return 1; })()")
            click_text("menu test", row=1, button=2); time.sleep(0.6); t.key("ctrl+q"); time.sleep(1.2)
            check("Ctrl+Q with a menu open: the question shows, not the menu", "may have unsaved" in t.line(2) and find("Duplicate") is None, t.line(2))
            click_text("No", row=2); time.sleep(0.6)
            check("...and one click answers it", "Quit anyway?" not in t.line(2) and t.alive, t.line(2))
            # Enter held down on ≡ → Quit: its repeats don't answer the question.
            t.click_cell(119, 2); time.sleep(0.6); t.key("up")
            t.write("\x1b[13u"); time.sleep(0.4)
            for _ in range(6): t.write("\x1b[13;1:2u"); time.sleep(0.05)
            time.sleep(0.8)
            check("Enter held on ≡ → Quit doesn't answer its question", t.alive and "Quit anyway?" in t.line(2), t.line(2))
            t.write("\x1b[13;1:3u"); t.key("escape"); time.sleep(0.4)
            # A button held on the page when a menu opens: the page is told it's up.
            evaluate("(() => { removeEventListener('beforeunload', guard); window.log = []; for (const k of ['mousedown', 'mouseup']) addEventListener(k, (e) => log.push(k + e.button), true); return 1; })()")
            t.mouse(220 + 300, 40 + 340, 0, "press"); time.sleep(0.4)
            click_text("menu test", row=1, button=2); time.sleep(0.6)
            t.mouse(220 + 300, 40 + 340, 0, "release"); time.sleep(0.3); t.key("escape"); time.sleep(0.5)
            check("a button held as a menu opens is let go on the page", evaluate("log.join()") == ["mousedown0,mouseup0"], evaluate("log.join()"))
            t.click(220 + 300, 40 + 340, button=2)
            check("...and the page menu still opens", t.wait_text("Copy page address", 5))
            t.key("escape"); time.sleep(0.5)
            # A slow page: no menu once the person has gone on.
            evaluate("(() => { addEventListener('contextmenu', () => { const end = Date.now() + 1500; while (Date.now() < end); }, { once: true }); return 1; })()")
            t.click(220 + 300, 40 + 340, button=2); time.sleep(0.4); t.key("x"); time.sleep(3)
            check("a slow page's menu doesn't open over what the person does next", find("Copy page address") is None)
            # A document written anew (document.open drops every listener).
            evaluate("(() => { document.open(); document.write('<title>written</title><a href=/page.html style=position:absolute;left:20px;top:20px>a link</a>'); document.close(); return 1; })()")
            time.sleep(1)
            t.click(220 + 30, 40 + 28, button=2)
            check("a document written with document.write has the page menu", t.wait_text("Open link in new tab", 5))
        finally:
            t.close()

    if "bars" in PARTS:
        # The find bar and the scrollbar beside menus and buttons, in a light theme.
        shutil.rmtree(profile, ignore_errors=True); os.makedirs(profile)
        t = Term(["bun", os.path.join(ROOT, "src/main.ts"), "-s", "pr14-mouse-bars", "--profile", profile, "--theme", "catppuccin-latte", f"{BASE}/find.html"],
                 cols=120, rows=40, cwd=ROOT)
        cell = lambda col, row: t.screen.buffer[row - 1][col - 1]
        try:
            t.wait_text("find page", 25); t.wait_idle(0.8, 10); time.sleep(1)
            t.click_cell(119, 2); time.sleep(0.6)
            check("≡ lists Find in page", find("Find in page") is not None)
            # (A tab closed first: "Reopen closed tab or space" is there only when there's one.)
            check("nothing closed: nothing to reopen", find("Reopen closed tab") is None)
            t.key("escape"); t.key("ctrl+t"); time.sleep(0.6); t.type(f"{BASE}/menu.html"); t.key("enter"); t.wait_text("menu test", 10); time.sleep(0.5)
            t.key("ctrl+w"); t.wait_text("Undo", 5)
            t.resize(120, 60); time.sleep(1.2); t.click_cell(119, 2); time.sleep(0.8)
            with open(os.path.join(ROOT, "src/app.ts")) as f:
                actions = re.findall(r'\{\s*label: "([^"]+)", keys: ', f.read())
            missing = [a for a in actions if find(a) is None]
            check("≡ lists every action of the command palette", len(actions) > 30 and not missing, (len(actions), missing))
            # From the command palette, a click on ≡ closes it and opens the menu.
            t.key("escape"); t.key("ctrl+l"); t.wait_text("Go to an address", 5); t.click_cell(119, 2); time.sleep(0.8)
            check("a click on ≡ with the address popup up: the menu instead", find("Go to an address") is None and find("Toggle sidebar") is not None)
            t.key("escape"); t.resize(120, 40); time.sleep(1.2); t.click_cell(119, 2); time.sleep(0.6)
            at = find("Find in page")
            check("the menu is in the light theme's colors", cell(at[0], at[1]).bg == "ccd0da" and cell(at[0], at[1]).fg == "4c4f69", (cell(*at).fg, cell(*at).bg))
            # The scrollbar's column is under the menu: scrolling redraws it, but not over the menu.
            menu_cells = lambda: [(cell(120, r).data, cell(120, r).bg) for r in range(3, at[1] + 3)]
            shown = menu_cells()
            for y in (400, 900, 1500):
                evaluate(f"scrollTo(0, {y}), 1", "find.html"); time.sleep(0.5)
            check("a page scrolling under an open menu doesn't draw its scrollbar over it", menu_cells() == shown, menu_cells())
            evaluate("scrollTo(0, 0), 1", "find.html"); time.sleep(0.4)
            click_text("Find in page"); time.sleep(0.6)
            check("the find bar opens, with its buttons", t.wait_text("Find:", 5) and all(x in t.line(2) for x in ("↑", "↓", "×")), t.line(2))
            t.type("e"); t.wait_for(lambda: "1/" in t.line(2), 5)
            click_text(" ↓ ", row=2)
            check("clicking ↓ goes to the next match", t.wait_for(lambda: " 2/" in t.line(2), 5), t.line(2))
            click_text(" ↑ ", row=2)
            check("clicking ↑ goes to the previous one", t.wait_for(lambda: " 1/" in t.line(2), 5), t.line(2))
            # A menu opened over the find bar and put away leaves it as it was.
            t.click_cell(119, 2); time.sleep(0.6); t.key("escape"); time.sleep(0.5)
            check("≡ over the find bar, then Escape: the find bar is still there", " 1/" in t.line(2), t.line(2))
            click_text(" × ", row=2); time.sleep(0.5)
            check("clicking × closes the find bar", "Find:" not in t.line(2), t.line(2))
            # The scrollbar takes its own clicks and drags: no page menu on it, and a drag scrolls.
            t.click_cell(120, 30, 2); time.sleep(1)
            check("a right-click on the scrollbar opens no page menu", find("Copy page address") is None)
            t.mouse(1195, 45, 0, "press"); time.sleep(0.2)
            for y in range(60, 400, 40):
                t.mouse(1195, y, 0, "drag"); time.sleep(0.04)
            t.mouse(1195, 400, 0, "release"); time.sleep(0.8)
            y = evaluate("scrollY", "find.html")
            check("dragging the scrollbar scrolls the page", y and y[0] > 200, y)
            t.click(600, 400, button=2)
            check("...and the page menu still opens after it", t.wait_text("Copy page address", 5))
            t.key("escape"); time.sleep(0.4)
        finally:
            t.close()

    if "chromeless" in PARTS:
        # No bars: the page's and panes' menus still work, a question's buttons and ≡ are on the line over the top row.
        shutil.rmtree(profile, ignore_errors=True); os.makedirs(profile)
        t = Term(["bun", os.path.join(ROOT, "src/main.ts"), "-s", "pr14-mouse-cl", "--chromeless", "--profile", profile, f"{BASE}/menu.html"],
                 cols=120, rows=40, cwd=ROOT)
        top_clear = lambda: t.wait_for(lambda: not t.line(1).strip(), 10)
        try:
            t.wait_frames(1, 30); t.wait_text("menu test", 25); top_clear(); time.sleep(0.5)
            t.click(400, 300, button=2)
            check("chromeless: a right-click on the page opens its menu, with a way to the bars", t.wait_text("Copy page address", 5) and find("Show the bars") is not None)
            t.key("escape"); time.sleep(0.5)
            t.click(35, 210)
            check("chromeless: a confirm()'s buttons are on the top row", t.wait_for(lambda: "Cancel  Esc" in t.line(1), 5), t.line(1))
            click_text("OK  Enter", row=1); time.sleep(0.8)
            check("chromeless: clicking OK answers it", evaluate("window.answer") == [True], evaluate("window.answer"))
            top_clear()
            # Two panes: their titles are on the top row, under that line while it shows.
            t.key("ctrl+b"); t.key("v"); time.sleep(1); t.wait_text("Go to an address", 5)
            t.type(f"{BASE}/find.html"); t.key("enter"); time.sleep(1.5); t.wait_for(lambda: t.line(1).count("×") == 2, 10)
            check("chromeless: pane titles have their ×", t.line(1).count("×") == 2, t.line(1))
            t.key("ctrl+b"); time.sleep(0.5)
            check("chromeless: Ctrl+B shows the line with ≡", "≡" in t.line(1) and "^B" in t.line(1), t.line(1))
            t.click_cell(119, 1); time.sleep(0.8)
            check("chromeless: a click on that ≡ opens its menu (not the × under it)", find("Edit address") is not None and find("Next tab") is not None)
            t.key("escape"); time.sleep(0.8)
            check("chromeless: ...and both panes are still there", t.wait_for(lambda: t.line(1).count("×") == 2, 8), t.line(1))
            t.click_cell(t.line(1).rfind("×") + 1, 1); time.sleep(1.2)
            check("chromeless: a pane's × closes it", len(json.loads(subprocess.run(["bun", os.path.join(ROOT, "src/main.ts"), "ctl", "-s", "pr14-mouse-cl", "tabs", "--json"],
                  cwd=ROOT, capture_output=True, text=True, timeout=30, env=dict(os.environ, XDG_RUNTIME_DIR=t.runtime_dir)).stdout or "[]")) == 1)
            top_clear()
            # The top row is the page's: the wheel there scrolls it.
            evaluate("(() => { document.body.style.height = '4000px'; return 1; })()"); time.sleep(0.5)
            t.scroll(600, 10, down=True, n=5); time.sleep(0.8)
            check("chromeless: the wheel on the top row scrolls the page", (evaluate("scrollY") or [0])[0] > 100, evaluate("scrollY"))
            t.click(600, 300, button=2); t.wait_text("Show the bars", 5)
            click_text("Show the bars"); time.sleep(1.2)
            check("chromeless: Show the bars brings them back", "SPACES" in t.text() and t.line(2).rstrip().endswith("≡"), t.line(2))
        finally:
            t.close()

    if "placeholders" in PARTS:
        # Unicode placeholders (as inside tmux): the menu stays on top of the page's cells.
        shutil.rmtree(profile, ignore_errors=True); os.makedirs(profile)
        t = Term(["bun", os.path.join(ROOT, "src/main.ts"), "-s", "pr14-mouse-ph", "--profile", profile, f"{BASE}/menu.html"],
                 cols=160, rows=45, cwd=ROOT, env={"TERMIUM_GRAPHICS": "placeholders"})
        try:
            t.wait_text("menu test", 25); t.wait_idle(0.8, 10); time.sleep(1)
            t.click(220 + 400, 40 + 300, button=2); time.sleep(1.5)
            check("placeholders: the page menu shows over the page", t.wait_text("Copy page address", 5))
            t.key("escape"); time.sleep(0.8)
            t.click_cell(159, 2); time.sleep(1)
            check("placeholders: the ≡ menu shows over the page", t.wait_text("Split right", 5) and find("Reload, bypassing the cache") is not None)
        finally:
            t.close()

    if "leader" in PARTS:
        # Another leader (as inside tmux): every menu names it, and its own entry sends it.
        shutil.rmtree(profile, ignore_errors=True); os.makedirs(profile)
        t = Term(["bun", os.path.join(ROOT, "src/main.ts"), "-s", "pr14-mouse-leader", "--profile", profile, "--leader", "ctrl-space", f"{BASE}/menu.html"],
                 cols=160, rows=50, cwd=ROOT)
        stale = lambda: [l.strip() for l in t.screen.display if "^B" in l or "Ctrl+B" in l]
        def menu(name, *shown):
            check(f"leader: {name} names Ctrl+Space, never Ctrl+B", t.wait_for(lambda: all(find(x) for x in shown), 5) and not stale(), (shown, stale(), t.text()[-1500:]))
            t.key("escape"); time.sleep(0.4)
        try:
            t.wait_text("menu test", 25); t.wait_idle(0.8, 10); time.sleep(1)
            evaluate("window.__k = []; addEventListener('keydown', (e) => __k.push([e.ctrlKey, e.code]), true); 1")
            t.click_cell(159, 2); menu("the ≡ menu", "^Space v", "^Space X", "Send Ctrl+Space to the page")
            t.click_cell(159, 2); t.wait_text("Send Ctrl+Space to the page", 5); click_text("Send Ctrl+Space to the page"); time.sleep(0.8)
            check("leader: 'Send Ctrl+Space to the page' does", evaluate("__k") == [[[True, "Space"]]], evaluate("__k"))
            click_text("menu test", row=1, button=2); menu("a tab's menu", "^Space v", "^Space X")
            t.click_cell(4, next(i for i in range(3, 12) if "space 1" in t.line(i)[:22]), 2); menu("a space's menu", "^Space W", "^Space D", "^Space N")
            t.click_cell(159, 2); t.wait_text("Split right", 5); click_text("Split right"); time.sleep(1.5); t.key("escape"); time.sleep(0.5)
            t.click_cell(30, 3, 2); menu("a pane's menu", "^Space v", "^Space -", "^Space z")
            t.key("ctrl+w"); time.sleep(1)
            t.click_cell(159, 2); t.wait_text("Toggle chromeless", 5); click_text("Toggle chromeless"); time.sleep(3)
            t.click_cell(120, 40, 2); menu("the page's menu, chromeless", "Show the bars", "^Space F")
        finally:
            t.close()

    if "update" in PARTS:
        # The update box answers clicks: a newer release (a fake one), its offer opened from ≡, "skip" clicked.
        rel = tempfile.mkdtemp(prefix="termium-mouse-rel-")
        with open(os.path.join(rel, "latest"), "w") as f:
            f.write('{"tag_name": "v99.0.0"}')
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0)); RPORT = sock.getsockname()[1]
        rsrv = subprocess.Popen([PY, "-m", "http.server", str(RPORT), "--bind", "127.0.0.1", "--directory", rel],
                                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        time.sleep(0.5)
        shutil.rmtree(profile, ignore_errors=True); os.makedirs(profile)
        t = Term(["bun", os.path.join(ROOT, "src/main.ts"), "-s", "pr14-mouse-up", "--profile", profile, f"{BASE}/menu.html"],
                 cols=160, rows=45, cwd=ROOT, env={"TERMIUM_NO_UPDATE_CHECK": "", "CI": "", "TERMIUM_UPDATE_URL": f"http://127.0.0.1:{RPORT}/latest"})
        try:
            t.wait_text("menu test", 25); t.wait_idle(0.8, 10)
            check("a newer release is announced", t.wait_text("99.0.0", 20))
            t.click_cell(159, 2); time.sleep(0.6)
            t.scroll(1500, 400, down=True, n=18); time.sleep(0.5)  # (its last entries can be below a 45-row screen)
            click_text("Update termium"); time.sleep(1)
            check("≡ → Update termium opens the update box", t.wait_text("skip this version", 5))
            tabs_before = t.line(1).count("menu test")
            t.click_cell(t.line(1).find("×") + 1, 1); time.sleep(1)
            check("with the update box open, the tab bar's × doesn't act (the click only puts the box away)",
                  t.line(1).count("menu test") == tabs_before and find("skip this version") is None, t.line(1))
            # A short terminal cuts the choice lines: the footer's keys click instead.
            t.resize(160, 11); time.sleep(1.5)
            t.key("ctrl+b"); t.key("shift+u"); time.sleep(1)  # (opening it isn't what's tested here)
            check("short terminal: the update box footer shows its keys", t.wait_text("s skip", 5))
            click_text("s skip"); time.sleep(1.5)
            check("clicking a key in the update box footer answers it", find("s skip") is None and t.wait_text("skipped", 5))
        finally:
            t.close()
            rsrv.terminate()
            shutil.rmtree(rel, ignore_errors=True)
finally:
    srv.terminate()
    shutil.rmtree(profile, ignore_errors=True)

print(f"\nscreenshots: {OUT}")
print("FAILED: " + ", ".join(failures) if failures else "ALL PASSED")
sys.exit(1 if failures else 0)
